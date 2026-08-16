import { useState } from 'react'
import { socket } from './socket'
import Home from './components/Home'
import Chat from './components/Chat'

function App() {
  const [session, setSession] = useState(null)

  const handleLeave = () => {
    // Explicit leave: tell the server right away so it doesn't hold this
    // seat open for the reconnect grace period it uses for ordinary
    // (unintentional) disconnects. Then reset the transport so the next
    // room starts from a clean connection.
    socket.emit('room:leave')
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
