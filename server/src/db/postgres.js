import { createClient } from '@supabase/supabase-js'

// Durable backend: Supabase Postgres, reached through the PostgREST API with
// the service-role key. That key bypasses row-level security and must only
// ever exist in the backend's environment. Every query here goes through
// supabase-js, which sends values as parameters — nothing is built from
// strings. Schema: server/migrations/001_init_postgres.sql.
export const name = 'postgres'

const HISTORY_LIMIT = 500
// PostgREST returns at most this many rows per request by default.
const PAGE_SIZE = 1000

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
})

// Errors carry the operation and PostgREST's message only — never the
// request headers or the key.
function check(result, operation) {
  if (result.error) {
    const err = new Error(`${operation} failed: ${result.error.message}`)
    err.code = result.error.code
    throw err
  }
  return result.data
}

// ---- messages ----

export async function saveMessage({ roomCode, senderClientId, message }) {
  check(
    await supabase.from('messages').insert({
      id: message.id,
      room_code: roomCode,
      sender_client_id: senderClientId,
      sender_name: message.senderName,
      text: message.text,
      timestamp: message.timestamp,
      reply_to_message_id: message.replyTo?.messageId ?? null,
      reply_to_sender_name: message.replyTo?.senderName ?? null,
      reply_to_text: message.replyTo?.text ?? null,
    }),
    'saveMessage'
  )
}

// Newest HISTORY_LIMIT messages, returned oldest-first. `seq` breaks ties
// between messages sharing a millisecond, keeping insertion order.
export async function getMessageHistory(roomCode) {
  const rows = check(
    await supabase
      .from('messages')
      .select(
        'id, text, sender_client_id, sender_name, timestamp, seq, edited, deleted, reply_to_message_id, reply_to_sender_name, reply_to_text'
      )
      .eq('room_code', roomCode)
      .order('timestamp', { ascending: false })
      .order('seq', { ascending: false })
      .limit(HISTORY_LIMIT),
    'getMessageHistory'
  )

  return rows
    .sort((a, b) => a.timestamp - b.timestamp || a.seq - b.seq)
    .map((row) => ({
      id: row.id,
      text: row.deleted ? '' : row.text,
      senderClientId: row.sender_client_id,
      senderName: row.sender_name,
      timestamp: row.timestamp,
      edited: row.edited,
      deleted: row.deleted,
      replyTo: row.reply_to_message_id
        ? { messageId: row.reply_to_message_id, senderName: row.reply_to_sender_name, text: row.reply_to_text }
        : null,
    }))
}

export async function getMessage(id) {
  const row = check(
    await supabase
      .from('messages')
      .select('id, room_code, sender_client_id, text, deleted')
      .eq('id', id)
      .maybeSingle(),
    'getMessage'
  )
  if (!row) return null
  return {
    id: row.id,
    roomCode: row.room_code,
    senderClientId: row.sender_client_id,
    text: row.text,
    deleted: row.deleted,
  }
}

// Returns true if a row was changed (false for a missing or deleted message).
export async function updateMessageText(id, text) {
  const rows = check(
    await supabase
      .from('messages')
      .update({ text, edited: true })
      .eq('id', id)
      .eq('deleted', false)
      .select('id'),
    'updateMessageText'
  )
  return rows.length > 0
}

// Atomic (two updates in one SQL function): clears the message and blanks
// quotes of it elsewhere in the room.
export async function softDeleteMessage(id, roomCode) {
  check(await supabase.rpc('soft_delete_message', { p_id: id, p_room: roomCode }), 'softDeleteMessage')
}

// ---- rooms and seats ----

// Returns false if the code is already taken (unique violation).
export async function createRoom(code) {
  const { error } = await supabase.from('rooms').insert({ code })
  if (!error) return true
  if (error.code === '23505') return false
  check({ error }, 'createRoom')
}

// Every persisted seat, grouped by room, oldest first (so when one client
// somehow holds seats in several rooms, the newest is seen last).
export async function loadRooms() {
  const byRoom = new Map()
  for (let from = 0; ; from += PAGE_SIZE) {
    const rows = check(
      await supabase
        .from('participants')
        .select('room_code, client_id, name, last_read_message_id, connected, last_seen')
        .order('joined_at', { ascending: true })
        .order('room_code', { ascending: true })
        .range(from, from + PAGE_SIZE - 1),
      'loadRooms'
    )
    for (const row of rows) {
      if (!byRoom.has(row.room_code)) byRoom.set(row.room_code, [])
      byRoom.get(row.room_code).push({
        clientId: row.client_id,
        name: row.name,
        lastReadMessageId: row.last_read_message_id,
        connected: row.connected,
        lastSeen: row.last_seen,
      })
    }
    if (rows.length < PAGE_SIZE) break
  }
  return [...byRoom].map(([code, participants]) => ({ code, participants }))
}

export async function upsertParticipant(roomCode, p) {
  check(
    await supabase.from('participants').upsert(
      {
        room_code: roomCode,
        client_id: p.clientId,
        name: p.name,
        last_read_message_id: p.lastReadMessageId ?? null,
        connected: p.connected,
        last_seen: p.lastSeen ?? null,
      },
      { onConflict: 'room_code,client_id' }
    ),
    'upsertParticipant'
  )
}

export async function removeParticipant(roomCode, clientId) {
  check(
    await supabase.from('participants').delete().eq('room_code', roomCode).eq('client_id', clientId),
    'removeParticipant'
  )
}

export async function updateParticipantPresence(roomCode, clientId, { connected, lastSeen }) {
  check(
    await supabase
      .from('participants')
      .update({ connected, last_seen: lastSeen ?? null })
      .eq('room_code', roomCode)
      .eq('client_id', clientId),
    'updateParticipantPresence'
  )
}

export async function updateParticipantRead(roomCode, clientId, messageId) {
  check(
    await supabase
      .from('participants')
      .update({ last_read_message_id: messageId })
      .eq('room_code', roomCode)
      .eq('client_id', clientId),
    'updateParticipantRead'
  )
}

// After a restart nobody is connected, whatever the last write said. Seats
// that were still marked connected get `lastSeen` as their drop time.
export async function markAllDisconnected(lastSeen) {
  check(
    await supabase
      .from('participants')
      .update({ connected: false, last_seen: lastSeen })
      .eq('connected', true),
    'markAllDisconnected'
  )
}
