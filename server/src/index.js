import express from 'express'
import cors from 'cors'
import { createServer } from 'http'
import { Server } from 'socket.io'
import { randomUUID } from 'crypto'

// Same origin config for both Express and Socket.IO. Falls back to the
// local Vite dev server so local development needs no setup; in
// production, set CORS_ORIGIN to the deployed frontend URL.
const CORS_ORIGIN = process.env.CORS_ORIGIN || 'http://localhost:5173'

const app = express()
app.use(cors({ origin: CORS_ORIGIN }))

app.get('/health', (req, res) => {
  res.json({ status: 'ok' })
})

const httpServer = createServer(app)
const io = new Server(httpServer, {
  cors: { origin: CORS_ORIGIN },
})

const MAX_PARTICIPANTS = 2
const MAX_MESSAGE_LENGTH = 2000
const MAX_NAME_LENGTH = 30
// Reply previews are a short quote of the original, not the whole message.
const MAX_REPLY_PREVIEW_LENGTH = 160
// Uppercase letters/digits, excluding easily-confused characters (0/O, 1/I).
const ROOM_CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const ROOM_CODE_LENGTH = 6

// How long a disconnected participant's seat stays reserved, waiting for
// them to reconnect (brief wifi drop, phone lock, host cold start), before
// we treat it as a genuine departure and tell the peer. Socket.IO mints a
// new socket.id on every reconnect, so without this grace window a single
// transient drop would immediately (and wrongly) evict the participant.
const RECONNECT_GRACE_MS = 20_000

// roomCode -> Map<clientId, { name, socketId, connected, leaveTimer, lastReadMessageId }>
// Keyed by clientId (a stable per-tab id supplied by the client) rather
// than socket.id, so a reconnecting client can be reunited with its seat.
// `lastReadMessageId` is this participant's own read progress — the id of
// the most recent message (sent by the *other* participant) they've seen.
const rooms = new Map()
// clientId -> roomCode, kept in sync with `rooms` for O(1) reconnect lookups.
const clientRooms = new Map()

function generateRoomCode() {
  let code
  do {
    code = Array.from(
      { length: ROOM_CODE_LENGTH },
      () => ROOM_CODE_CHARS[Math.floor(Math.random() * ROOM_CODE_CHARS.length)]
    ).join('')
  } while (rooms.has(code))
  return code
}

function sanitizeName(rawName) {
  const name = String(rawName ?? '').trim().slice(0, MAX_NAME_LENGTH)
  return name || null
}

// A stable identity for this browser tab, independent of the transport-level
// socket.id (which changes on every reconnect). Falls back to socket.id for
// any client that doesn't send one, which just forfeits reconnect continuity
// rather than breaking.
function getClientId(socket) {
  const raw = socket.handshake.auth?.clientId
  return typeof raw === 'string' && raw.trim() ? raw.trim() : socket.id
}

// The server never stores message history, so it can't verify a `replyTo`
// actually points at a real prior message — it just passes through
// whatever shape the client sent, sanitized for type/length safety.
function sanitizeReplyTo(raw) {
  if (!raw || typeof raw !== 'object') return null

  const messageId = typeof raw.messageId === 'string' ? raw.messageId.trim() : ''
  const text = typeof raw.text === 'string' ? raw.text.trim().slice(0, MAX_REPLY_PREVIEW_LENGTH) : ''
  if (!messageId || !text) return null

  const senderName = typeof raw.senderName === 'string' ? raw.senderName.trim().slice(0, MAX_NAME_LENGTH) : ''
  return { messageId, senderName: senderName || 'Unknown', text }
}

function otherParticipant(participants, clientId) {
  for (const [id, participant] of participants) {
    if (id !== clientId) return participant
  }
  return null
}

// Actually removes a participant from a room and notifies whoever is left.
// Used both for explicit leaves and for grace-period expiry after a
// disconnect that was never reclaimed by a reconnect.
function finalizeLeave(roomCode, clientId) {
  const participants = rooms.get(roomCode)
  if (!participants) return
  const participant = participants.get(clientId)
  if (!participant) return

  if (participant.leaveTimer) clearTimeout(participant.leaveTimer)
  participants.delete(clientId)
  clientRooms.delete(clientId)

  if (participants.size === 0) {
    rooms.delete(roomCode)
  } else {
    io.to(roomCode).emit('room:participant-left', { name: participant.name })
  }
}

function leaveCurrentRoomImmediately(socket) {
  const roomCode = socket.data.roomCode
  const clientId = socket.data.clientId
  if (!roomCode || !clientId) return

  socket.leave(roomCode)
  socket.data.roomCode = undefined
  finalizeLeave(roomCode, clientId)
}

io.on('connection', (socket) => {
  const clientId = getClientId(socket)
  socket.data.clientId = clientId

  // Reconnection: if this tab already holds a seat in a room from before
  // the transport dropped, silently reattach this new socket to it instead
  // of treating the visitor as a stranger who was never in the room.
  const existingRoomCode = clientRooms.get(clientId)
  const existingParticipants = existingRoomCode ? rooms.get(existingRoomCode) : null
  const existingParticipant = existingParticipants?.get(clientId)

  if (existingRoomCode && existingParticipant) {
    if (existingParticipant.leaveTimer) {
      clearTimeout(existingParticipant.leaveTimer)
      existingParticipant.leaveTimer = null
    }
    existingParticipant.socketId = socket.id
    existingParticipant.connected = true

    socket.join(existingRoomCode)
    socket.data.roomCode = existingRoomCode
    socket.data.name = existingParticipant.name

    const peer = otherParticipant(existingParticipants, clientId)
    socket.emit('room:synced', {
      roomCode: existingRoomCode,
      peerName: peer?.name ?? null,
      // Lets a reconnecting sender immediately learn whether the peer had
      // already read their messages while they were disconnected, without
      // waiting for a fresh live `message:seen` event.
      peerLastReadMessageId: peer?.lastReadMessageId ?? null,
    })
  }

  socket.on('room:create', (name, callback) => {
    const validName = sanitizeName(name)
    if (!validName) {
      callback({ ok: false, error: 'Please enter a name.' })
      return
    }

    const roomCode = generateRoomCode()
    rooms.set(
      roomCode,
      new Map([
        [
          clientId,
          { name: validName, socketId: socket.id, connected: true, leaveTimer: null, lastReadMessageId: null },
        ],
      ])
    )
    clientRooms.set(clientId, roomCode)
    socket.join(roomCode)
    socket.data.roomCode = roomCode
    socket.data.name = validName
    callback({ ok: true, roomCode })
  })

  socket.on('room:join', (payload, callback) => {
    const validName = sanitizeName(payload?.name)
    if (!validName) {
      callback({ ok: false, error: 'Please enter a name.' })
      return
    }

    const code = String(payload?.roomCode || '').trim().toUpperCase()
    const participants = rooms.get(code)

    if (!participants) {
      callback({ ok: false, error: 'Room not found. Check the code and try again.' })
      return
    }
    if (participants.size >= MAX_PARTICIPANTS && !participants.has(clientId)) {
      callback({ ok: false, error: 'This room is already full.' })
      return
    }

    const peer = otherParticipant(participants, clientId)

    participants.set(clientId, {
      name: validName,
      socketId: socket.id,
      connected: true,
      leaveTimer: null,
      lastReadMessageId: null,
    })
    clientRooms.set(clientId, code)
    socket.join(code)
    socket.data.roomCode = code
    socket.data.name = validName
    socket.to(code).emit('room:participant-joined', { name: validName })
    callback({ ok: true, roomCode: code, peerName: peer?.name ?? null })
  })

  // Explicit "leave room" action — cleans up immediately rather than
  // waiting out the reconnect grace period used for ordinary disconnects.
  socket.on('room:leave', (callback) => {
    leaveCurrentRoomImmediately(socket)
    callback?.({ ok: true })
  })

  // Accepts either a plain string (legacy shape) or `{ text, replyTo }`.
  socket.on('message:send', (payload, callback) => {
    const roomCode = socket.data.roomCode
    if (!roomCode || !rooms.get(roomCode)?.has(clientId)) {
      callback?.({ ok: false, error: 'You are not in a room.' })
      return
    }

    const rawText = typeof payload === 'string' ? payload : payload?.text
    const trimmed = String(rawText ?? '').trim()
    if (!trimmed) {
      callback?.({ ok: false, error: 'Message cannot be empty.' })
      return
    }
    if (trimmed.length > MAX_MESSAGE_LENGTH) {
      callback?.({ ok: false, error: `Message is too long (max ${MAX_MESSAGE_LENGTH} characters).` })
      return
    }

    const message = {
      id: randomUUID(),
      text: trimmed,
      senderId: socket.id,
      senderName: socket.data.name,
      timestamp: Date.now(),
      replyTo: sanitizeReplyTo(payload?.replyTo),
    }

    socket.to(roomCode).emit('message:receive', message)
    callback?.({ ok: true, message })
  })

  // Marks a message (sent by the other participant) as read by this one,
  // and lets the sender know via `message:seen`. The client is responsible
  // for only calling this for messages it didn't send itself.
  socket.on('message:read', (payload) => {
    const roomCode = socket.data.roomCode
    if (!roomCode) return

    const participants = rooms.get(roomCode)
    const participant = participants?.get(clientId)
    if (!participant) return

    const messageId = typeof payload?.messageId === 'string' ? payload.messageId.trim() : ''
    if (!messageId || participant.lastReadMessageId === messageId) return

    participant.lastReadMessageId = messageId
    socket.to(roomCode).emit('message:seen', { messageId })
  })

  // Typing indicator — purely a transient UI signal, so unlike room/message
  // state there is nothing to store: just validate the sender is actually
  // in a room, then relay to whoever else is in it.
  socket.on('typing:start', () => {
    const roomCode = socket.data.roomCode
    if (!roomCode || !rooms.get(roomCode)?.has(clientId)) return
    socket.to(roomCode).emit('typing:start')
  })

  socket.on('typing:stop', () => {
    const roomCode = socket.data.roomCode
    if (!roomCode || !rooms.get(roomCode)?.has(clientId)) return
    socket.to(roomCode).emit('typing:stop')
  })

  socket.on('disconnect', () => {
    const roomCode = socket.data.roomCode
    if (!roomCode) return

    // Whatever else happens (reconnect grace period, etc.), a dropped
    // connection can no longer be "typing" — tell the peer right away so
    // the indicator never gets stuck on a disconnect. `io.to` (not
    // `socket.to`) since this socket has already left the room by the time
    // 'disconnect' fires.
    io.to(roomCode).emit('typing:stop')

    const participants = rooms.get(roomCode)
    const participant = participants?.get(clientId)
    // Only this socket's own (still-current) seat should start a grace
    // timer — if a newer socket for the same clientId already reconnected
    // and took over the seat, socketId won't match and there's nothing to do.
    if (!participant || participant.socketId !== socket.id) return

    participant.connected = false
    participant.leaveTimer = setTimeout(() => {
      finalizeLeave(roomCode, clientId)
    }, RECONNECT_GRACE_MS)
  })
})

const PORT = process.env.PORT || 3001
httpServer.listen(PORT, () => {
  console.log(`Server listening on port ${PORT}`)
})
