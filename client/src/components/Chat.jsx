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
// How long to wait after the last keystroke before announcing "stopped typing".
const TYPING_INACTIVITY_MS = 1500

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

function ReplyIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-3.5 w-3.5">
      <path d="M9 17 4 12l5-5" />
      <path d="M4 12h11a5 5 0 0 1 5 5v2" />
    </svg>
  )
}

function CloseIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-3.5 w-3.5">
      <path d="M18 6 6 18" />
      <path d="M6 6l12 12" />
    </svg>
  )
}

function truncateText(text, maxLength = 140) {
  const trimmed = text.trim()
  if (trimmed.length <= maxLength) return trimmed
  return `${trimmed.slice(0, maxLength - 1).trimEnd()}…`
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
  // The id of the most recent own message the peer has read, per the
  // server's `message:seen` / `room:synced` — drives the "Seen" indicator.
  const [peerReadMessageId, setPeerReadMessageId] = useState(null)
  // Whether the peer currently has a `typing:start` in flight (no matching
  // `typing:stop` yet).
  const [peerTyping, setPeerTyping] = useState(false)
  // The message currently being replied to (composer state), or null.
  // { messageId, senderName, displayName, text }
  const [replyingTo, setReplyingTo] = useState(null)
  // Briefly highlights a message bubble after scrolling to it (see
  // scrollToMessage), so jumping to the original of a reply is visible.
  const [highlightedMessageId, setHighlightedMessageId] = useState(null)
  const bottomRef = useRef(null)
  const inputRef = useRef(null)
  const emojiWrapperRef = useRef(null)
  // The most recent peer (non-own) message id seen in this session, and the
  // last one we've already told the server we've read — used to mark
  // messages read as they're viewed, without re-sending for the same id.
  const latestPeerMessageIdRef = useRef(null)
  const lastReadSentRef = useRef(null)
  // Our own typing state: whether we've told the server we're typing
  // (without a matching stop yet), and the pending inactivity timer that
  // will announce "stopped" if no more keystrokes arrive in time.
  const isTypingRef = useRef(false)
  const typingTimeoutRef = useRef(null)
  const highlightTimeoutRef = useRef(null)

  useEffect(() => {
    const handleConnect = () => {
      setConnected(true)
      setReconnecting(false)
      // We can't know the peer's typing state across a gap in our own
      // connection (we'd have missed any typing:stop sent while we were
      // down) — default to "not typing" rather than risk a stuck indicator.
      setPeerTyping(false)
    }
    const handleDisconnect = () => {
      setConnected(false)
    }
    const handleReconnectAttempt = () => setReconnecting(true)
    const handleReconnectFailed = () => setReconnecting(false)

    // Tells the server this client has seen `messageId`, at most once per id.
    const markRead = (messageId) => {
      if (!messageId || lastReadSentRef.current === messageId) return
      lastReadSentRef.current = messageId
      socket.emit('message:read', { messageId })
    }

    const handleReceive = (message) => {
      setMessages((prev) => [...prev, { ...message, kind: 'message' }])
      latestPeerMessageIdRef.current = message.id
      // Only counts as "seen" if the chat is actually the visible tab right
      // now; otherwise the visibilitychange listener below catches up once
      // it becomes visible again.
      if (document.visibilityState === 'visible') {
        markRead(message.id)
      }
    }

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        markRead(latestPeerMessageIdRef.current)
      }
    }

    const handleParticipantJoined = ({ name }) => {
      setPeerName(name)
      setMessages((prev) => [...prev, systemMessage(`${name} joined the room.`)])
    }

    const handleParticipantLeft = ({ name }) => {
      setPeerName(null)
      setPeerTyping(false)
      setMessages((prev) => [...prev, systemMessage(`${name} left the room.`)])
    }

    // The peer has read one of our messages — move the "Seen" indicator.
    const handleSeen = ({ messageId }) => {
      setPeerReadMessageId(messageId)
    }

    const handleTypingStart = () => setPeerTyping(true)
    const handleTypingStop = () => setPeerTyping(false)

    // Fired only after a genuine reconnect where the server reattached us
    // to our existing room seat (see server's `room:synced`). Never fires
    // on the very first connection, since no room session exists yet then.
    const handleSynced = ({ peerName: syncedPeerName, peerLastReadMessageId }) => {
      setPeerName(syncedPeerName)
      if (peerLastReadMessageId) setPeerReadMessageId(peerLastReadMessageId)
      setMessages((prev) => [...prev, systemMessage('Reconnected.')])
    }

    socket.on('connect', handleConnect)
    socket.on('disconnect', handleDisconnect)
    socket.io.on('reconnect_attempt', handleReconnectAttempt)
    socket.io.on('reconnect_failed', handleReconnectFailed)
    socket.on('message:receive', handleReceive)
    socket.on('message:seen', handleSeen)
    socket.on('typing:start', handleTypingStart)
    socket.on('typing:stop', handleTypingStop)
    socket.on('room:participant-joined', handleParticipantJoined)
    socket.on('room:participant-left', handleParticipantLeft)
    socket.on('room:synced', handleSynced)
    document.addEventListener('visibilitychange', handleVisibilityChange)

    return () => {
      socket.off('connect', handleConnect)
      socket.off('disconnect', handleDisconnect)
      socket.io.off('reconnect_attempt', handleReconnectAttempt)
      socket.io.off('reconnect_failed', handleReconnectFailed)
      socket.off('message:receive', handleReceive)
      socket.off('message:seen', handleSeen)
      socket.off('typing:start', handleTypingStart)
      socket.off('typing:stop', handleTypingStop)
      socket.off('room:participant-joined', handleParticipantJoined)
      socket.off('room:participant-left', handleParticipantLeft)
      socket.off('room:synced', handleSynced)
      document.removeEventListener('visibilitychange', handleVisibilityChange)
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

  // Clears the pending inactivity timer and, if we'd told the server we
  // were typing, tells it we've stopped. Safe to call redundantly.
  const stopTyping = () => {
    if (typingTimeoutRef.current) {
      clearTimeout(typingTimeoutRef.current)
      typingTimeoutRef.current = null
    }
    if (isTypingRef.current) {
      isTypingRef.current = false
      socket.emit('typing:stop')
    }
  }

  // Cleans up the typing timer/state on unmount (e.g. navigating away
  // mid-keystroke) so we don't leave the peer's indicator stuck.
  useEffect(() => {
    return () => {
      stopTyping()
      if (highlightTimeoutRef.current) clearTimeout(highlightTimeoutRef.current)
    }
  }, [])

  // Sets the composer's active reply target. System messages can't be
  // replied to (callers only pass real chat messages, but this guards
  // against a stray click anyway).
  const startReply = (message) => {
    if (message.kind !== 'message') return
    setReplyingTo({
      messageId: message.id,
      senderName: message.senderName,
      // Shown above the composer while composing; the persisted/broadcast
      // metadata always keeps the real sender name (see sendMessage).
      displayName: message.mine ? 'You' : message.senderName,
      text: truncateText(message.text),
    })
    inputRef.current?.focus()
  }

  const cancelReply = () => setReplyingTo(null)

  // Scrolls to a message still present in the current session's list and
  // briefly highlights it. No-ops (never throws) if it isn't there —
  // e.g. it arrived in an earlier session, or the client just hasn't
  // rendered it for some other reason.
  const scrollToMessage = (messageId) => {
    const el = document.getElementById(`message-${messageId}`)
    if (!el) return

    el.scrollIntoView({ behavior: 'smooth', block: 'center' })
    setHighlightedMessageId(messageId)
    if (highlightTimeoutRef.current) clearTimeout(highlightTimeoutRef.current)
    highlightTimeoutRef.current = setTimeout(() => setHighlightedMessageId(null), 1200)
  }

  const handleTextChange = (value) => {
    setText(value)
    if (sendError) setSendError('')

    if (!value.trim()) {
      // Cleared input — stop immediately rather than waiting out the timer.
      stopTyping()
      return
    }

    if (!isTypingRef.current) {
      isTypingRef.current = true
      socket.emit('typing:start')
    }
    // Every keystroke pushes the inactivity deadline back, but we only
    // emit `typing:start` once per typing "burst" above.
    if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current)
    typingTimeoutRef.current = setTimeout(stopTyping, TYPING_INACTIVITY_MS)
  }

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

    // Sending counts as "done typing" immediately, regardless of the
    // inactivity timer still pending.
    stopTyping()

    // Sending clears the active reply state right away, regardless of
    // whether the send itself succeeds.
    const replyTo = replyingTo
      ? { messageId: replyingTo.messageId, senderName: replyingTo.senderName, text: replyingTo.text }
      : null
    setReplyingTo(null)

    if (!socket.connected) {
      setSendError("You're offline — reconnecting…")
      return
    }

    setSending(true)
    setSendError('')

    // `.timeout()` makes the ack callback fire with an error if the server
    // never responds (e.g. the connection drops mid-send) instead of
    // waiting forever — this is what used to make Send silently hang.
    socket.timeout(8000).emit('message:send', { text: trimmed, replyTo }, (err, res) => {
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
        {/* Wallpaper: sits behind the scrolling messages only, never behind
            header/composer. Deliberately bright against the app's dark
            chrome — a premium "canvas" for the conversation — but bubbles
            are fully opaque, so their own contrast is unaffected. */}
        <div
          aria-hidden="true"
          className="absolute inset-0 pointer-events-none"
          style={{
            backgroundColor: 'var(--color-chat-canvas)',
            backgroundImage: `radial-gradient(ellipse 55% 45% at 22% 12%, rgba(109,106,248,0.10), transparent 65%), url(${wallpaperUrl})`,
            backgroundRepeat: 'no-repeat, repeat',
            backgroundPosition: 'top left, top left',
            backgroundSize: 'cover, clamp(220px, 32vw, 380px)',
          }}
        />

        <div className="absolute inset-0 overflow-y-auto px-3 sm:px-4 py-4 space-y-1.5">
          {messages.length === 0 && !peerName && (
            <div className="h-full flex items-center justify-center text-center px-6">
              <p className="text-sm text-slate-600">
                You're in the room.
                <br />
                Waiting for someone to join…
              </p>
            </div>
          )}

          {messages.map((m, i) => {
            if (m.kind === 'system') {
              return (
                <div key={m.id} className="text-center text-xs text-slate-500 my-3 animate-message-in">
                  {m.text}
                </div>
              )
            }

            const prev = messages[i - 1]
            const showSenderLabel = !m.mine && (!prev || prev.kind !== 'message' || prev.mine)

            // These reply buttons sit directly on the bright chat canvas
            // (not inside an opaque bubble), so — unlike the rest of the
            // app's icon buttons — they need light-background-appropriate
            // colors rather than the dark-theme `text-ink`/`white/5` hover.
            const replyButtonClasses =
              'p-1.5 rounded-lg text-slate-500 opacity-60 sm:opacity-0 sm:group-hover:opacity-100 sm:focus-visible:opacity-100 hover:text-slate-800 hover:bg-black/5 transition cursor-pointer shrink-0'

            return (
              <div key={m.id} id={`message-${m.id}`} className="animate-message-in">
                {showSenderLabel && (
                  <div className="flex items-center gap-1.5 mb-1 mt-2">
                    <Avatar name={m.senderName} size="h-5 w-5 text-[9px]" />
                    <span className="text-xs text-slate-600">{m.senderName}</span>
                  </div>
                )}
                <div className={`group flex items-end gap-1 ${m.mine ? 'justify-end' : 'justify-start'}`}>
                  {!m.mine && (
                    <button type="button" onClick={() => startReply(m)} aria-label="Reply" className={replyButtonClasses}>
                      <ReplyIcon />
                    </button>
                  )}
                  <div
                    className={`max-w-[78%] sm:max-w-[65%] px-3.5 py-2 rounded-2xl text-sm leading-relaxed break-words whitespace-pre-wrap transition-shadow ${
                      m.mine
                        ? 'bg-accent text-white rounded-br-md'
                        : 'bg-surface-elevated border border-border text-ink rounded-bl-md'
                    } ${m.id === highlightedMessageId ? 'ring-2 ring-accent/70' : ''}`}
                  >
                    {m.replyTo && (
                      <button
                        type="button"
                        onClick={() => scrollToMessage(m.replyTo.messageId)}
                        className={`block w-full text-left mb-1.5 px-2 py-1 rounded-lg border-l-2 cursor-pointer transition ${
                          m.mine
                            ? 'bg-white/10 border-l-white/40 hover:bg-white/15'
                            : 'bg-white/5 border-l-accent/50 hover:bg-white/10'
                        }`}
                      >
                        <p className={`text-[10px] font-medium ${m.mine ? 'text-white/80' : 'text-accent'}`}>
                          {m.replyTo.senderName}
                        </p>
                        <p className={`text-xs truncate ${m.mine ? 'text-white/70' : 'text-ink-muted'}`}>
                          {m.replyTo.text}
                        </p>
                      </button>
                    )}
                    <p>{m.text}</p>
                    <p className={`flex items-center gap-1 text-[10px] mt-1 ${m.mine ? 'text-white/60' : 'text-ink-subtle'}`}>
                      <span>{new Date(m.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                      {m.mine && m.id === peerReadMessageId && <span aria-label="Seen">· Seen</span>}
                    </p>
                  </div>
                  {m.mine && (
                    <button type="button" onClick={() => startReply(m)} aria-label="Reply" className={replyButtonClasses}>
                      <ReplyIcon />
                    </button>
                  )}
                </div>
              </div>
            )
          })}
          <div ref={bottomRef} />
        </div>
      </div>

      {peerTyping && (
        <p className="px-3 sm:px-4 pt-2 text-xs text-ink-subtle italic shrink-0">
          {peerName ? `${peerName} is typing…` : 'Typing…'}
        </p>
      )}

      {sendError && (
        <p className="px-3 sm:px-4 pt-2 text-xs text-red-400 text-center shrink-0">{sendError}</p>
      )}

      {replyingTo && (
        <div className="flex items-center gap-2 px-3 sm:px-4 pt-2 shrink-0">
          <div className="flex-1 min-w-0 pl-2.5 pr-2 py-1.5 rounded-lg bg-surface-elevated border border-border border-l-2 border-l-accent">
            <p className="text-[11px] font-medium text-accent">{replyingTo.displayName}</p>
            <p className="text-xs text-ink-muted truncate">{replyingTo.text}</p>
          </div>
          <button
            type="button"
            onClick={cancelReply}
            aria-label="Cancel reply"
            className="p-1.5 rounded-lg text-ink-muted hover:text-ink hover:bg-white/5 transition cursor-pointer shrink-0"
          >
            <CloseIcon />
          </button>
        </div>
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
          onChange={(e) => handleTextChange(e.target.value)}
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
