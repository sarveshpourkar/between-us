import { useEffect, useRef, useState } from 'react'
import { socket } from './socket'
import Home from './components/Home'
import Chat from './components/Chat'

const SESSION_STORAGE_KEY = 'between-us:session'
const RESTORE_TIMEOUT_MS = 10_000

// Only what's needed to ask the server "am I still in this room?" — no
// messages, no peer info. sessionStorage, like the clientId, is per-tab and
// survives a refresh. Storage may be unavailable, so every access is guarded.
function loadSavedSession() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(SESSION_STORAGE_KEY))
    return typeof saved?.roomCode === 'string' && saved.roomCode ? saved : null
  } catch {
    return null
  }
}

function saveSession({ roomCode, name }) {
  try {
    sessionStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify({ roomCode, name }))
  } catch {
    // Non-critical: we just lose refresh restore.
  }
}

function clearSavedSession() {
  try {
    sessionStorage.removeItem(SESSION_STORAGE_KEY)
  } catch {
    // Nothing to clear if storage is unavailable.
  }
}

function App() {
  const [session, setSession] = useState(null)
  // True while a saved session is being validated with the server on startup.
  const [restoring, setRestoring] = useState(() => loadSavedSession() !== null)
  const [restoreNotice, setRestoreNotice] = useState('')
  // Guards against a second attempt (StrictMode's double effect, re-renders).
  const restoreStartedRef = useRef(false)

  useEffect(() => {
    if (restoreStartedRef.current) return
    restoreStartedRef.current = true

    const saved = loadSavedSession()
    if (!saved) return

    // Goes through the server's normal validation: it only succeeds if this
    // clientId still holds a seat in that room (inside the reconnect grace
    // window or still connected). Emits are buffered until the socket connects.
    socket.timeout(RESTORE_TIMEOUT_MS).emit('room:restore', { roomCode: saved.roomCode }, (err, res) => {
      if (err || !res?.ok) {
        clearSavedSession()
        setRestoreNotice(res?.error || 'Could not restore your previous room.')
        setRestoring(false)
        return
      }
      setSession({
        roomCode: res.roomCode,
        peerName: res.peerName ?? null,
        peerPresence: res.peerPresence ?? null,
        peerLastReadMessageId: res.peerLastReadMessageId ?? null,
        messages: res.messages ?? [],
        restored: true,
      })
      setRestoring(false)
    })
  }, [])

  const handleJoined = (joined) => {
    saveSession(joined)
    setSession(joined)
  }

  const handleLeave = () => {
    // An intentional leave must not be undone by a later refresh.
    clearSavedSession()
    // Explicit leave: tell the server right away so it doesn't hold this
    // seat open for the reconnect grace period it uses for ordinary
    // (unintentional) disconnects. Then reset the transport so the next
    // room starts from a clean connection.
    socket.emit('room:leave')
    socket.disconnect()
    socket.connect()
    setSession(null)
  }

  if (restoring) {
    return (
      <div className="h-svh flex items-center justify-center bg-base text-sm text-ink-muted">
        Restoring your chat…
      </div>
    )
  }

  if (session) {
    return <Chat {...session} onLeave={handleLeave} />
  }

  return <Home onJoined={handleJoined} notice={restoreNotice} />
}

export default App
