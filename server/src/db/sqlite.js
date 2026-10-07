import Database from 'better-sqlite3'
import { mkdirSync } from 'fs'
import { dirname, resolve } from 'path'
import { fileURLToPath } from 'url'

// Local fallback backend, used when the Supabase variables are absent. It
// implements the same async contract as postgres.js (see db.js) so the
// server has a single code path. The database lives outside the source tree
// (server/data/, gitignored) by default; DATABASE_PATH overrides it
// (':memory:' for throwaway runs).
export const name = 'sqlite'

const DEFAULT_DB_PATH = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'data', 'between-us.db')
const DB_PATH = process.env.DATABASE_PATH || DEFAULT_DB_PATH

// Upper bound on how much history one room join/restore sends. The newest
// messages win; older ones stay in the database.
const HISTORY_LIMIT = 500

if (DB_PATH !== ':memory:') mkdirSync(dirname(DB_PATH), { recursive: true })

const db = new Database(DB_PATH)
db.pragma('journal_mode = WAL')

// `sender_client_id` is the server-derived identity of the sender and must
// never be sent to other clients (it's the credential that reclaims a seat).
// Reply metadata is denormalised — a snapshot of the quoted message.
db.exec(`
  CREATE TABLE IF NOT EXISTS messages (
    id                    TEXT PRIMARY KEY,
    room_code             TEXT NOT NULL,
    sender_client_id      TEXT NOT NULL,
    sender_name           TEXT NOT NULL,
    text                  TEXT NOT NULL,
    timestamp             INTEGER NOT NULL,
    reply_to_message_id   TEXT,
    reply_to_sender_name  TEXT,
    reply_to_text         TEXT,
    edited                INTEGER NOT NULL DEFAULT 0,
    deleted               INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS idx_messages_room_timestamp
    ON messages (room_code, timestamp);

  CREATE TABLE IF NOT EXISTS rooms (
    code        TEXT PRIMARY KEY,
    created_at  INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS participants (
    room_code             TEXT NOT NULL,
    client_id             TEXT NOT NULL,
    name                  TEXT NOT NULL,
    last_read_message_id  TEXT,
    connected             INTEGER NOT NULL DEFAULT 1,
    last_seen             INTEGER,
    joined_at             INTEGER NOT NULL,
    PRIMARY KEY (room_code, client_id)
  );
`)

// Databases created before edit/delete existed lack these columns. CREATE
// TABLE IF NOT EXISTS won't add them, so add whatever is missing; existing
// rows pick up the defaults (not edited, not deleted) and keep working.
const existingColumns = new Set(db.prepare('PRAGMA table_info(messages)').all().map((c) => c.name))
for (const [colName, ddl] of [
  ['edited', 'edited INTEGER NOT NULL DEFAULT 0'],
  ['deleted', 'deleted INTEGER NOT NULL DEFAULT 0'],
]) {
  if (!existingColumns.has(colName)) db.exec(`ALTER TABLE messages ADD COLUMN ${ddl}`)
}

const insertMessage = db.prepare(`
  INSERT INTO messages (
    id, room_code, sender_client_id, sender_name, text, timestamp,
    reply_to_message_id, reply_to_sender_name, reply_to_text
  ) VALUES (
    @id, @roomCode, @senderClientId, @senderName, @text, @timestamp,
    @replyToMessageId, @replyToSenderName, @replyToText
  )
`)

// Newest HISTORY_LIMIT messages, returned oldest-first. rowid breaks ties
// between messages sharing a millisecond, keeping insertion order.
const selectHistory = db.prepare(`
  SELECT * FROM (
    SELECT rowid AS seq, * FROM messages
    WHERE room_code = ?
    ORDER BY timestamp DESC, rowid DESC
    LIMIT ?
  ) ORDER BY timestamp ASC, seq ASC
`)

const selectMessage = db.prepare(
  'SELECT id, room_code, sender_client_id, text, deleted FROM messages WHERE id = ?'
)
const updateText = db.prepare('UPDATE messages SET text = ?, edited = 1 WHERE id = ? AND deleted = 0')
// Soft delete: the row stays (id, timestamp, sender, position) but its
// content is cleared so the old text can't be read back out of the database.
const markRowDeleted = db.prepare(`
  UPDATE messages
  SET deleted = 1, text = '', reply_to_message_id = NULL, reply_to_sender_name = NULL, reply_to_text = NULL
  WHERE id = ?
`)
// Replies elsewhere in the room quote the deleted message; blank those
// snapshots so the old text doesn't survive in their previews either.
const blankQuotesOf = db.prepare(
  "UPDATE messages SET reply_to_text = '' WHERE reply_to_message_id = ? AND room_code = ?"
)
const softDelete = db.transaction((id, roomCode) => {
  markRowDeleted.run(id)
  blankQuotesOf.run(id, roomCode)
})

const insertRoom = db.prepare('INSERT OR IGNORE INTO rooms (code, created_at) VALUES (?, ?)')
// Codes from before rooms were stored may still have messages under them; a
// new room must not inherit that history.
const selectRoomHasMessages = db.prepare('SELECT 1 FROM messages WHERE room_code = ? LIMIT 1')
const selectParticipants = db.prepare('SELECT * FROM participants ORDER BY joined_at ASC, rowid ASC')
const upsertSeat = db.prepare(`
  INSERT INTO participants (room_code, client_id, name, last_read_message_id, connected, last_seen, joined_at)
  VALUES (@roomCode, @clientId, @name, @lastReadMessageId, @connected, @lastSeen, @joinedAt)
  ON CONFLICT (room_code, client_id) DO UPDATE SET
    name = excluded.name,
    last_read_message_id = excluded.last_read_message_id,
    connected = excluded.connected,
    last_seen = excluded.last_seen
`)
const deleteSeat = db.prepare('DELETE FROM participants WHERE room_code = ? AND client_id = ?')
const updateSeatPresence = db.prepare(
  'UPDATE participants SET connected = ?, last_seen = ? WHERE room_code = ? AND client_id = ?'
)
const updateSeatRead = db.prepare(
  'UPDATE participants SET last_read_message_id = ? WHERE room_code = ? AND client_id = ?'
)
const disconnectAllSeats = db.prepare(
  'UPDATE participants SET connected = 0, last_seen = COALESCE(last_seen, ?) WHERE connected = 1'
)

// ---- messages ----

export async function saveMessage({ roomCode, senderClientId, message }) {
  insertMessage.run({
    id: message.id,
    roomCode,
    senderClientId,
    senderName: message.senderName,
    text: message.text,
    timestamp: message.timestamp,
    replyToMessageId: message.replyTo?.messageId ?? null,
    replyToSenderName: message.replyTo?.senderName ?? null,
    replyToText: message.replyTo?.text ?? null,
  })
}

// Rows are returned in the shape the rest of the server works with;
// deciding what may be exposed to a given viewer is index.js's job.
export async function getMessageHistory(roomCode) {
  return selectHistory.all(roomCode, HISTORY_LIMIT).map((row) => ({
    id: row.id,
    text: row.deleted === 1 ? '' : row.text,
    senderClientId: row.sender_client_id,
    senderName: row.sender_name,
    timestamp: row.timestamp,
    edited: row.edited === 1,
    deleted: row.deleted === 1,
    replyTo: row.reply_to_message_id
      ? { messageId: row.reply_to_message_id, senderName: row.reply_to_sender_name, text: row.reply_to_text }
      : null,
  }))
}

export async function getMessage(id) {
  const row = selectMessage.get(id)
  if (!row) return null
  return {
    id: row.id,
    roomCode: row.room_code,
    senderClientId: row.sender_client_id,
    text: row.text,
    deleted: row.deleted === 1,
  }
}

// Returns true if a row was changed (false for a missing or deleted message).
export async function updateMessageText(id, text) {
  return updateText.run(text, id).changes > 0
}

export async function softDeleteMessage(id, roomCode) {
  softDelete(id, roomCode)
}

// ---- rooms and seats ----

// Returns false if the code is already taken.
export async function createRoom(code) {
  if (selectRoomHasMessages.get(code)) return false
  return insertRoom.run(code, Date.now()).changes > 0
}

// Every persisted seat, grouped by room, oldest first (so when one client
// somehow holds seats in several rooms, the newest is seen last).
export async function loadRooms() {
  const byRoom = new Map()
  for (const row of selectParticipants.all()) {
    if (!byRoom.has(row.room_code)) byRoom.set(row.room_code, [])
    byRoom.get(row.room_code).push({
      clientId: row.client_id,
      name: row.name,
      lastReadMessageId: row.last_read_message_id,
      connected: row.connected === 1,
      lastSeen: row.last_seen,
    })
  }
  return [...byRoom].map(([code, participants]) => ({ code, participants }))
}

export async function upsertParticipant(roomCode, p) {
  upsertSeat.run({
    roomCode,
    clientId: p.clientId,
    name: p.name,
    lastReadMessageId: p.lastReadMessageId ?? null,
    connected: p.connected ? 1 : 0,
    lastSeen: p.lastSeen ?? null,
    joinedAt: Date.now(),
  })
}

export async function removeParticipant(roomCode, clientId) {
  deleteSeat.run(roomCode, clientId)
}

export async function updateParticipantPresence(roomCode, clientId, { connected, lastSeen }) {
  updateSeatPresence.run(connected ? 1 : 0, lastSeen ?? null, roomCode, clientId)
}

export async function updateParticipantRead(roomCode, clientId, messageId) {
  updateSeatRead.run(messageId, roomCode, clientId)
}

// After a restart nobody is connected, whatever the last write said.
export async function markAllDisconnected(lastSeen) {
  disconnectAllSeats.run(lastSeen)
}
