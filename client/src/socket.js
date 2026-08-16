import { io } from 'socket.io-client'

const SERVER_URL = import.meta.env.VITE_SERVER_URL || 'http://localhost:3001'

// A stable identity for this browser tab, independent of the transport-level
// socket.id (which Socket.IO mints fresh on every reconnect). The server
// uses this to reattach a reconnecting client to the room it was already
// in, instead of treating every reconnect as a brand-new stranger.
const clientId = crypto.randomUUID()

export const socket = io(SERVER_URL, {
  auth: { clientId },
  // Defaults are reconnection: true with sensible backoff already, but
  // spelled out here so the intent (keep retrying, don't give up) is explicit.
  reconnection: true,
  reconnectionDelay: 1000,
  reconnectionDelayMax: 5000,
  reconnectionAttempts: Infinity,
})
