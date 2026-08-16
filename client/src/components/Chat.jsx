import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { socket } from '../socket'
import wallpaperUrl from '../assets/chat-wallpaper.svg'

// The picker's emoji dataset is the bulk of its weight (~300KB) — load it
// only when someone actually opens the picker, not on initial page load.
const EmojiPicker = lazy(() => import('emoji-picker-react'))

// Matches emoji-picker-react's dark-mode CSS variables to the app's own
// theme tokens, so the picker looks like part of the product, not a
// bolted-on widget. (See node_modules/emoji-picker-react's exported vars.)
const emojiPickerThemeVars = {
  '--epr-dark-bg-color': 'var(--color-surface-elevated)',
  '--epr-dark-category-label-bg-color': 'var(--color-surface-elevated)',
  '--epr-dark-text-color': 'var(--color-ink)',
  '--epr-dark-search-input-bg-color': 'var(--color-surface)',
  '--epr-dark-picker-border-color': 'var(--color-border)',
  '--epr-dark-category-icon-active-color': 'var(--color-accent)',
  '--epr-dark-highlight-color': 'var(--color-accent)',
  '--epr-dark-hover-bg-color': 'var(--color-accent-soft)',
  '--epr-dark-focus-bg-color': 'var(--color-accent-soft)',
}

const MAX_MESSAGE_LENGTH = 2000

function systemMessage(text) {
  return { id: crypto.randomUUID(), kind: 'system', text, timestamp: Date.now() }
}

function initials(name) {
  const parts = name.trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return '?'
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase()
  return (parts[0][0] + parts[1][0]).toUpperCase()
}

function Avatar({ name, size = 'h-9 w-9 text-xs' }) {
  if (!name) {
    return (
      <div className={`flex items-center justify-center rounded-full border border-dashed border-border text-ink-subtle shrink-0 ${size}`}>
        ?
      </div>
    )
  }
  return (
    <div className={`flex items-center justify-center rounded-full bg-accent-soft border border-accent/30 text-accent font-semibold shrink-0 ${size}`}>
      {initials(name)}
    </div>
  )
}

function BackIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4">
      <path d="M15 18l-6-6 6-6" />
    </svg>
  )
}

function CopyIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-3.5 w-3.5">
      <rect x="9" y="9" width="11" height="11" rx="2" />
      <path d="M5 15V6a2 2 0 0 1 2-2h9" />
    </svg>
  )
}

function CheckIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-3.5 w-3.5">
      <path d="M20 6 9 17l-5-5" />
    </svg>
  )
}

function EmojiIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-4.5 w-4.5">
      <circle cx="12" cy="12" r="10" />
      <path d="M8 14s1.5 2 4 2 4-2 4-2" />
      <line x1="9" y1="9" x2="9.01" y2="9" />
      <line x1="15" y1="9" x2="15.01" y2="9" />
    </svg>
  )
}

function SendIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4">
      <path d="M22 2 11 13" />
      <path d="M22 2 15 22l-4-9-9-4 20-7Z" />
    </svg>
  )
}

function Chat({ roomCode, peerName: initialPeerName, onLeave }) {
  const [messages, setMessages] = useState(() =>
    initialPeerName ? [systemMessage('You joined the room.')] : []
  )
  const [peerName, setPeerName] = useState(initialPeerName)
  const [text, setText] = useState('')
  const [connected, setConnected] = useState(socket.connected)
  const [reconnecting, setReconnecting] = useState(false)
  const [sending, setSending] = useState(false)
  const [sendError, setSendError] = useState('')
  const [copied, setCopied] = useState(false)
  const [showEmojiPicker, setShowEmojiPicker] = useState(false)
  const bottomRef = useRef(null)
  const inputRef = useRef(null)
  const emojiWrapperRef = useRef(null)

  useEffect(() => {
    const handleConnect = () => {
      setConnected(true)
      setReconnecting(false)
    }
    const handleDisconnect = () => {
      setConnected(false)
    }
    const handleReconnectAttempt = () => setReconnecting(true)
    const handleReconnectFailed = () => setReconnecting(false)

    const handleReceive = (message) => {
      setMessages((prev) => [...prev, { ...message, kind: 'message' }])
    }

    const handleParticipantJoined = ({ name }) => {
      setPeerName(name)
      setMessages((prev) => [...prev, systemMessage(`${name} joined the room.`)])
    }

    const handleParticipantLeft = ({ name }) => {
      setPeerName(null)
      setMessages((prev) => [...prev, systemMessage(`${name} left the room.`)])
    }

    // Fired only after a genuine reconnect where the server reattached us
    // to our existing room seat (see server's `room:synced`). Never fires
    // on the very first connection, since no room session exists yet then.
    const handleSynced = ({ peerName: syncedPeerName }) => {
      setPeerName(syncedPeerName)
      setMessages((prev) => [...prev, systemMessage('Reconnected.')])
    }

    socket.on('connect', handleConnect)
    socket.on('disconnect', handleDisconnect)
    socket.io.on('reconnect_attempt', handleReconnectAttempt)
    socket.io.on('reconnect_failed', handleReconnectFailed)
    socket.on('message:receive', handleReceive)
    socket.on('room:participant-joined', handleParticipantJoined)
    socket.on('room:participant-left', handleParticipantLeft)
    socket.on('room:synced', handleSynced)

    return () => {
      socket.off('connect', handleConnect)
      socket.off('disconnect', handleDisconnect)
      socket.io.off('reconnect_attempt', handleReconnectAttempt)
      socket.io.off('reconnect_failed', handleReconnectFailed)
      socket.off('message:receive', handleReceive)
      socket.off('room:participant-joined', handleParticipantJoined)
      socket.off('room:participant-left', handleParticipantLeft)
      socket.off('room:synced', handleSynced)
    }
  }, [])

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages])

  useEffect(() => {
    if (!showEmojiPicker) return

    const handleClickOutside = (e) => {
      if (emojiWrapperRef.current && !emojiWrapperRef.current.contains(e.target)) {
        setShowEmojiPicker(false)
      }
    }
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') setShowEmojiPicker(false)
    }

    document.addEventListener('mousedown', handleClickOutside)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('mousedown', handleClickOutside)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [showEmojiPicker])

  const insertEmoji = (emojiData) => {
    const input = inputRef.current
    const start = input?.selectionStart ?? text.length
    const end = input?.selectionEnd ?? text.length
    const next = (text.slice(0, start) + emojiData.emoji + text.slice(end)).slice(0, MAX_MESSAGE_LENGTH)

    setText(next)
    setShowEmojiPicker(false)

    // Restore focus and cursor position right after the inserted emoji.
    requestAnimationFrame(() => {
      const cursor = Math.min(start + emojiData.emoji.length, MAX_MESSAGE_LENGTH)
      input?.focus()
      input?.setSelectionRange(cursor, cursor)
    })
  }

  const sendMessage = (e) => {
    e.preventDefault()
    const trimmed = text.trim()
    if (!trimmed || sending) return

    if (!socket.connected) {
      setSendError("You're offline — reconnecting…")
      return
    }

    setSending(true)
    setSendError('')

    // `.timeout()` makes the ack callback fire with an error if the server
    // never responds (e.g. the connection drops mid-send) instead of
    // waiting forever — this is what used to make Send silently hang.
    socket.timeout(8000).emit('message:send', trimmed, (err, res) => {
      setSending(false)

      if (err) {
        setSendError('Message failed to send. Check your connection and try again.')
        return
      }
      if (res.ok) {
        setMessages((prev) => [...prev, { ...res.message, kind: 'message', mine: true }])
        setText('')
      } else {
        setSendError(res.error || 'Message failed to send.')
      }
    })
  }

  const copyRoomCode = async () => {
    try {
      await navigator.clipboard.writeText(roomCode)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      // Clipboard access can fail (e.g. insecure context) — non-critical, ignore.
    }
  }

  return (
    <div className="h-svh flex flex-col bg-base">
      <header className="flex items-center gap-2.5 px-3 sm:px-4 py-2.5 bg-surface/80 backdrop-blur-xl border-b border-border shrink-0">
        <button
          onClick={onLeave}
          aria-label="Leave room"
          className="p-2 -ml-1 rounded-lg text-ink-muted hover:text-ink hover:bg-white/5 transition cursor-pointer shrink-0"
        >
          <BackIcon />
        </button>

        <div className="flex items-center gap-2.5 min-w-0 flex-1">
          <Avatar name={peerName} />
          <div className="min-w-0">
            {peerName ? (
              <>
                <p className="font-medium text-ink text-sm truncate">{peerName}</p>
                <p className="flex items-center gap-1 text-[11px] text-ink-muted">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                  Online
                </p>
              </>
            ) : (
              <p className="text-sm text-ink-muted italic truncate">Waiting for someone to join…</p>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            onClick={copyRoomCode}
            className="flex items-center gap-1.5 pl-2.5 pr-2 py-1 rounded-lg bg-surface-elevated border border-border hover:border-border-strong transition cursor-pointer"
          >
            <span className="font-mono text-xs tracking-wider text-ink">{roomCode}</span>
            {copied ? <CheckIcon /> : <CopyIcon />}
          </button>
          <span
            className={`h-1.5 w-1.5 rounded-full ${
              connected ? 'bg-emerald-400' : reconnecting ? 'bg-amber-400' : 'bg-red-400'
            }`}
            title={connected ? 'Connected' : reconnecting ? 'Reconnecting…' : 'Disconnected'}
          />
        </div>
      </header>

      <div className="relative flex-1 min-h-0">
        {/* Wallpaper: sits behind the scrolling messages only, never behind header/composer */}
        <div
          aria-hidden="true"
          className="absolute inset-0 pointer-events-none"
          style={{
            backgroundColor: 'var(--color-base)',
            backgroundImage: `radial-gradient(ellipse 55% 45% at 22% 12%, rgba(109,106,248,0.07), transparent 65%), url(${wallpaperUrl})`,
            backgroundRepeat: 'no-repeat, repeat',
            backgroundPosition: 'top left, top left',
            backgroundSize: 'cover, clamp(220px, 32vw, 380px)',
          }}
        />

        <div className="absolute inset-0 overflow-y-auto px-3 sm:px-4 py-4 space-y-1.5">
          {messages.length === 0 && !peerName && (
            <div className="h-full flex items-center justify-center text-center px-6">
              <p className="text-sm text-ink-muted">
                You're in the room.
                <br />
                Waiting for someone to join…
              </p>
            </div>
          )}

          {messages.map((m, i) => {
            if (m.kind === 'system') {
              return (
                <div key={m.id} className="text-center text-xs text-ink-subtle my-3 animate-message-in">
                  {m.text}
                </div>
              )
            }

            const prev = messages[i - 1]
            const showSenderLabel = !m.mine && (!prev || prev.kind !== 'message' || prev.mine)

            return (
              <div key={m.id} className="animate-message-in">
                {showSenderLabel && (
                  <div className="flex items-center gap-1.5 mb-1 mt-2">
                    <Avatar name={m.senderName} size="h-5 w-5 text-[9px]" />
                    <span className="text-xs text-ink-muted">{m.senderName}</span>
                  </div>
                )}
                <div className={`flex ${m.mine ? 'justify-end' : 'justify-start'}`}>
                  <div
                    className={`max-w-[78%] sm:max-w-[65%] px-3.5 py-2 rounded-2xl text-sm leading-relaxed break-words whitespace-pre-wrap ${
                      m.mine
                        ? 'bg-accent text-white rounded-br-md'
                        : 'bg-surface-elevated border border-border text-ink rounded-bl-md'
                    }`}
                  >
                    <p>{m.text}</p>
                    <p className={`text-[10px] mt-1 ${m.mine ? 'text-white/60' : 'text-ink-subtle'}`}>
                      {new Date(m.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                    </p>
                  </div>
                </div>
              </div>
            )
          })}
          <div ref={bottomRef} />
        </div>
      </div>

      {sendError && (
        <p className="px-3 sm:px-4 pt-2 text-xs text-red-400 text-center shrink-0">{sendError}</p>
      )}

      <form
        onSubmit={sendMessage}
        className="relative flex items-center gap-2 p-3 bg-surface/80 backdrop-blur-xl border-t border-border shrink-0 pb-[max(0.75rem,env(safe-area-inset-bottom))]"
      >
        <div ref={emojiWrapperRef} className="relative shrink-0">
          {showEmojiPicker && (
            <div className="absolute bottom-full left-0 mb-2 w-[min(320px,88vw)] h-[360px] rounded-2xl border border-border bg-surface-elevated shadow-[0_12px_40px_-8px_rgba(0,0,0,0.6)] overflow-hidden">
              <Suspense
                fallback={
                  <div className="flex h-full w-full items-center justify-center text-xs text-ink-subtle">
                    Loading…
                  </div>
                }
              >
                <EmojiPicker
                  theme="dark"
                  emojiStyle="native"
                  onEmojiClick={insertEmoji}
                  width="100%"
                  height={360}
                  previewConfig={{ showPreview: false }}
                  skinTonesDisabled
                  style={emojiPickerThemeVars}
                />
              </Suspense>
            </div>
          )}
          <button
            type="button"
            onClick={() => setShowEmojiPicker((v) => !v)}
            aria-label="Add emoji"
            aria-expanded={showEmojiPicker}
            className="p-2.5 rounded-xl text-ink-muted hover:text-ink hover:bg-white/5 transition cursor-pointer"
          >
            <EmojiIcon />
          </button>
        </div>

        <input
          ref={inputRef}
          type="text"
          value={text}
          onChange={(e) => {
            setText(e.target.value)
            if (sendError) setSendError('')
          }}
          maxLength={MAX_MESSAGE_LENGTH}
          placeholder="Message..."
          className="flex-1 min-w-0 px-4 py-2.5 rounded-xl bg-surface-elevated border border-border text-ink text-sm placeholder:text-ink-subtle focus:outline-none focus:ring-2 focus:ring-accent/50 focus:border-accent transition"
        />
        <button
          type="submit"
          disabled={!text.trim() || !connected || sending}
          aria-label="Send message"
          className="p-2.5 rounded-xl bg-accent text-white hover:bg-accent-hover active:scale-95 transition disabled:opacity-40 disabled:active:scale-100 cursor-pointer disabled:cursor-not-allowed shrink-0"
        >
          <SendIcon />
        </button>
      </form>
    </div>
  )
}

export default Chat
