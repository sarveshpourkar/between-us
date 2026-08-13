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
// Uppercase letters/digits, excluding easily-confused characters (0/O, 1/I).
const ROOM_CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const ROOM_CODE_LENGTH = 6

// roomCode -> Map<socket.id, name>
const rooms = new Map()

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

function leaveCurrentRoom(socket) {
  const roomCode = socket.data.roomCode
  if (!roomCode) return

  const name = socket.data.name
  socket.leave(roomCode)
  socket.data.roomCode = undefined

  const participants = rooms.get(roomCode)
  if (!participants) return

  participants.delete(socket.id)
  if (participants.size === 0) {
    rooms.delete(roomCode)
  } else {
    socket.to(roomCode).emit('room:participant-left', { name })
  }
}

io.on('connection', (socket) => {
  socket.on('room:create', (name, callback) => {
    const validName = sanitizeName(name)
    if (!validName) {
      callback({ ok: false, error: 'Please enter a name.' })
      return
    }

    const roomCode = generateRoomCode()
    rooms.set(roomCode, new Map([[socket.id, validName]]))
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
    if (participants.size >= MAX_PARTICIPANTS) {
      callback({ ok: false, error: 'This room is already full.' })
      return
    }

    const peerName = participants.values().next().value ?? null

    participants.set(socket.id, validName)
    socket.join(code)
    socket.data.roomCode = code
    socket.data.name = validName
    socket.to(code).emit('room:participant-joined', { name: validName })
    callback({ ok: true, roomCode: code, peerName })
  })

  socket.on('message:send', (text, callback) => {
    const roomCode = socket.data.roomCode
    if (!roomCode) {
      callback?.({ ok: false, error: 'You are not in a room.' })
      return
    }

    const trimmed = String(text ?? '').trim()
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
    }

    socket.to(roomCode).emit('message:receive', message)
    callback?.({ ok: true, message })
  })

  socket.on('disconnect', () => {
    leaveCurrentRoom(socket)
  })
})

const PORT = process.env.PORT || 3001
httpServer.listen(PORT, () => {
  console.log(`Server listening on port ${PORT}`)
})
