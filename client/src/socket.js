import { io } from 'socket.io-client'

const SERVER_URL = import.meta.env.VITE_SERVER_URL || 'http://localhost:3001'

const CLIENT_ID_STORAGE_KEY = 'between-us:clientId'

// Reuses this tab's id saved by an earlier page load, or mints and saves a new one.
// Storage can be unavailable or throw (private mode, blocked site data); in
// that case we fall back to an in-memory id, which only loses refresh
// continuity. Runs once at module load, so a tab never has two ids.
function getOrCreateClientId() {
  try {
    const stored = sessionStorage.getItem(CLIENT_ID_STORAGE_KEY)
    if (stored) return stored
    const created = crypto.randomUUID()
    sessionStorage.setItem(CLIENT_ID_STORAGE_KEY, created)
    return created
  } catch {
    return crypto.randomUUID()
  }
}

// A stable identity for this browser tab, independent of the transport-level
// socket.id (which Socket.IO mints fresh on every reconnect) and of page
// reloads. sessionStorage is per-tab, so two tabs never share an id. The
// server uses this to reattach a reconnecting client to the room it was
// already in, instead of treating it as a brand-new stranger.
const clientId = getOrCreateClientId()

export const socket = io(SERVER_URL, {
  auth: { clientId },
  // Defaults are reconnection: true with sensible backoff already, but
  // spelled out here so the intent (keep retrying, don't give up) is explicit.
  reconnection: true,
  reconnectionDelay: 1000,
  reconnectionDelayMax: 5000,
  reconnectionAttempts: Infinity,
})
