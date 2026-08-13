import { useState } from 'react'
import { socket } from './socket'
import Home from './components/Home'
import Chat from './components/Chat'

function App() {
  const [session, setSession] = useState(null)

  const handleLeave = () => {
    // Disconnecting (and reconnecting fresh) reuses the server's existing
    // disconnect-cleanup path — no new room-leave protocol needed.
    socket.disconnect()
    socket.connect()
    setSession(null)
  }

  if (session) {
    return <Chat {...session} onLeave={handleLeave} />
  }

  return <Home onJoined={setSession} />
}

export default App
