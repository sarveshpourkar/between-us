// The database abstraction the rest of the server talks to. Two backends
// implement the same async contract:
//
//   ./db/postgres.js  Supabase Postgres — durable; used when both
//                     SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are set.
//   ./db/sqlite.js    Local SQLite file — the fallback when they are not.
//
// Only the chosen backend is loaded, so a Supabase deployment never opens a
// SQLite file (and local runs never need Supabase credentials).
//
// Contract (all async):
//   messages   saveMessage, getMessageHistory, getMessage, updateMessageText,
//              softDeleteMessage
//   rooms      createRoom, loadRooms, upsertParticipant, removeParticipant,
//              updateParticipantPresence, updateParticipantRead,
//              markAllDisconnected
const usePostgres = Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY)

const backend = await import(usePostgres ? './db/postgres.js' : './db/sqlite.js')

export const backendName = backend.name
export const {
  saveMessage,
  getMessageHistory,
  getMessage,
  updateMessageText,
  softDeleteMessage,
  createRoom,
  loadRooms,
  upsertParticipant,
  removeParticipant,
  updateParticipantPresence,
  updateParticipantRead,
  markAllDisconnected,
} = backend
