import { useState } from 'react'
import { socket } from '../socket'
import wallpaperUrl from '../assets/home-wallpaper.svg'

const NAME_MAX_LENGTH = 30

function Home({ onJoined, notice = '' }) {
  const [name, setName] = useState('')
  const [joinCode, setJoinCode] = useState('')
  const [error, setError] = useState(notice)
  const [loading, setLoading] = useState(false)

  const trimmedName = name.trim()
  const hasName = trimmedName.length > 0

  const createRoom = () => {
    if (!hasName) return
    setError('')
    setLoading(true)
    socket.emit('room:create', trimmedName, (res) => {
      setLoading(false)
      if (res.ok) {
        onJoined({ roomCode: res.roomCode, name: trimmedName, peerName: null })
      } else {
        setError(res.error || 'Could not create room.')
      }
    })
  }

  const joinRoom = (e) => {
    e.preventDefault()
    if (!hasName || !joinCode.trim()) return
    setError('')
    setLoading(true)
    socket.emit('room:join', { roomCode: joinCode.trim(), name: trimmedName }, (res) => {
      setLoading(false)
      if (res.ok) {
        onJoined({ roomCode: res.roomCode, name: trimmedName, peerName: res.peerName ?? null, peerPresence: res.peerPresence ?? null, peerLastReadMessageId: res.peerLastReadMessageId ?? null, messages: res.messages ?? [] })
      } else {
        setError(res.error || 'Could not join room.')
      }
    })
  }

  return (
    <div className="relative min-h-svh overflow-hidden bg-base flex flex-col px-4">
      {/* Seamless, slowly-drifting pattern — same visual language as the chat
          wallpaper, spaced out further for an airier, atmospheric feel. */}
      <div
        aria-hidden="true"
        className="animate-wallpaper pointer-events-none absolute inset-0"
        style={{
          '--tile-size': 'clamp(280px, 34vw, 520px)',
          backgroundImage: `url(${wallpaperUrl})`,
          backgroundRepeat: 'repeat',
          backgroundSize: 'var(--tile-size) var(--tile-size)',
        }}
      />

      {/* Subtle depth glows — no imagery, just soft color for premium depth */}
      <div className="pointer-events-none absolute -top-32 -left-24 h-80 w-80 rounded-full bg-accent/20 blur-[110px]" />
      <div className="pointer-events-none absolute -bottom-32 -right-24 h-80 w-80 rounded-full bg-indigo-500/10 blur-[110px]" />

      <div className="relative flex-1 flex items-center justify-center">
        <div className="w-full max-w-sm">
          <div className="text-center mb-10">
            <h1 className="font-display text-5xl font-medium tracking-tight leading-none text-ink">
              Between Us
            </h1>
            <p className="text-ink-muted mt-3 text-sm">Private conversations, made simple.</p>
          </div>

          <div className="rounded-2xl border border-border bg-surface/70 backdrop-blur-xl shadow-[0_8px_40px_-12px_rgba(0,0,0,0.6)] p-6 space-y-6">
            <div>
              <label htmlFor="name" className="block text-[11px] uppercase tracking-widest text-ink-subtle mb-2">
                What's your name?
              </label>
              <input
                id="name"
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Enter your name"
                maxLength={NAME_MAX_LENGTH}
                className="w-full py-3 px-4 rounded-xl bg-surface-elevated border border-border text-ink placeholder:text-ink-subtle focus:outline-none focus:ring-2 focus:ring-accent/50 focus:border-accent transition"
              />
            </div>

            <div className="space-y-3">
              <p className="text-[11px] uppercase tracking-widest text-ink-subtle">Create a room</p>
              <button
                onClick={createRoom}
                disabled={loading || !hasName}
                className="w-full py-3 rounded-xl bg-accent text-white font-medium shadow-[0_4px_20px_-6px_var(--color-accent)] hover:bg-accent-hover active:scale-[0.98] transition disabled:opacity-50 disabled:active:scale-100 cursor-pointer disabled:cursor-not-allowed"
              >
                Create Room
              </button>
            </div>

            <div className="flex items-center gap-3">
              <div className="h-px flex-1 bg-border" />
              <span className="text-[11px] uppercase tracking-widest text-ink-subtle">or</span>
              <div className="h-px flex-1 bg-border" />
            </div>

            <form onSubmit={joinRoom} className="space-y-3">
              <p className="text-[11px] uppercase tracking-widest text-ink-subtle">Join a room</p>
              <input
                type="text"
                value={joinCode}
                onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
                placeholder="ROOM CODE"
                maxLength={6}
                className="w-full text-center tracking-[0.35em] uppercase font-medium py-3 px-4 rounded-xl bg-surface-elevated border border-border text-ink placeholder:text-ink-subtle placeholder:tracking-[0.2em] focus:outline-none focus:ring-2 focus:ring-accent/50 focus:border-accent transition"
              />
              <button
                type="submit"
                disabled={loading || !hasName || !joinCode.trim()}
                className="w-full py-3 rounded-xl bg-surface-elevated border border-border text-ink font-medium hover:border-border-strong hover:bg-white/[0.04] active:scale-[0.98] transition disabled:opacity-40 disabled:active:scale-100 cursor-pointer disabled:cursor-not-allowed"
              >
                Join Room
              </button>
            </form>

            {error && (
              <p className="text-sm text-red-400 text-center animate-message-in">{error}</p>
            )}
          </div>
        </div>
      </div>

      <footer className="relative py-6 text-center text-xs text-ink-subtle">
        Crafted with <span className="text-accent">♥</span> by Sarvesh Pourkar
      </footer>
    </div>
  )
}

export default Home
