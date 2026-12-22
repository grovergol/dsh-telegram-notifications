/**
 * Client half: a compact per-chat Telegram button with a dropdown of delivery
 * settings. Registered into the composer's left tool row, which is
 * session-scoped, so every chat keeps its own choices.
 */
window.__ModuleLoader__.load({
  id: 'dsh-telegram-files',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    // The menu must escape the composer's clipping and any transformed ancestor,
    // so it goes to the document body when portals are available.
    let createPortal
    try {
      const reactDom = require('react-dom')
      createPortal = typeof reactDom?.createPortal === 'function' ? reactDom.createPortal : undefined
    } catch {
      createPortal = undefined
    }
    const HOST = typeof document === 'undefined' ? undefined : document.body
    const ENDPOINT = '/telegram-files/settings'
    const MENU_WIDTH = 288

    const css = `
      .dsh-tg-root { display: inline-flex; position: relative; }
      .dsh-tg-button {
        position: relative;
        display: inline-flex; align-items: center; justify-content: center;
        width: 28px; height: 28px; padding: 0; border-radius: 999px;
        border: 0; background: transparent; color: inherit;
        font: inherit; line-height: 1; cursor: pointer;
        transition: background-color 120ms ease, opacity 120ms ease;
      }
      .dsh-tg-button:hover, .dsh-tg-button:focus-visible {
        background: var(--dsw-alias-bg-layer-2);
        outline: none;
      }
      .dsh-tg-button[data-open="true"] { background: var(--dsw-alias-bg-layer-2); }
      .dsh-tg-button[data-on="false"] { opacity: 0.5; }
      .dsh-tg-button[data-on="false"]:hover, .dsh-tg-button[data-on="false"]:focus-visible { opacity: 0.85; }
      .dsh-tg-mark { width: 22px; height: 22px; display: block; }
      .dsh-tg-dot {
        position: absolute; top: 2px; right: 2px; width: 6px; height: 6px; border-radius: 50%;
        background: var(--dsw-alias-state-warn-primary);
        box-shadow: 0 0 0 2px var(--dsw-alias-bg-base);
      }
      .dsh-tg-menu {
        position: fixed; z-index: 60; width: ${MENU_WIDTH}px;
        padding: 4px;
        background: var(--dsw-alias-bg-layer-1);
        border: 1px solid var(--dsw-alias-border-l1);
        border-radius: 12px;
        box-shadow: 0 12px 32px rgba(0, 0, 0, 0.22);
        color: var(--dsw-alias-label-primary);
        font-size: 13px; line-height: 18px;
      }
      .dsh-tg-title { padding: 8px 8px 2px; font-size: 13px; font-weight: 600; }
      .dsh-tg-sub { padding: 0 8px 6px; font-size: 11px; line-height: 16px; color: var(--dsw-alias-label-secondary); }
      .dsh-tg-row {
        display: flex; align-items: center; justify-content: space-between; gap: 12px;
        width: 100%; min-height: 32px; padding: 6px 8px;
        border: 0; border-radius: 8px; background: transparent;
        color: inherit; font: inherit; font-size: 13px; line-height: 18px; text-align: left; cursor: pointer;
      }
      .dsh-tg-row:hover:not(:disabled), .dsh-tg-row:focus-visible:not(:disabled) {
        background: var(--dsw-alias-bg-layer-2); outline: none;
      }
      .dsh-tg-row:disabled { opacity: 0.45; cursor: default; }
      .dsh-tg-label { flex: 1; min-width: 0; }
      .dsh-tg-switch {
        flex: none; position: relative; width: 34px; height: 20px; border-radius: 999px;
        background: var(--dsw-alias-state-idle-primary);
        transition: background-color 160ms ease;
      }
      .dsh-tg-switch[data-on="true"] { background: var(--dsw-alias-label-primary); }
      .dsh-tg-knob {
        position: absolute; top: 3px; left: 3px; width: 14px; height: 14px;
        border-radius: 999px; overflow: hidden;
        background: var(--dsw-alias-label-primary);
        box-shadow: 0 1px 2px rgba(0, 0, 0, 0.25);
        transition: transform 160ms ease, background-color 160ms ease;
      }
      .dsh-tg-switch[data-on="true"] .dsh-tg-knob {
        background: var(--dsw-alias-bg-base);
        transform: translateX(14px);
      }
      .dsh-tg-note {
        margin: 4px 2px 2px; padding: 6px 8px; border-radius: 8px;
        font-size: 11px; line-height: 16px;
        background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-secondary);
      }
      .dsh-tg-error { color: var(--dsw-alias-state-error-primary); }
      .dsh-tg-sep { height: 1px; margin: 4px; background: var(--dsw-alias-border-l1); }
      .dsh-tg-send {
        display: flex; align-items: center; gap: 8px; width: 100%;
        min-height: 32px; padding: 6px 8px;
        border: 0; border-radius: 8px; background: transparent;
        color: inherit; font: inherit; font-size: 13px; line-height: 18px; text-align: left; cursor: pointer;
      }
      .dsh-tg-send:hover:not(:disabled), .dsh-tg-send:focus-visible:not(:disabled) {
        background: var(--dsw-alias-bg-layer-2); outline: none;
      }
      .dsh-tg-send:disabled { opacity: 0.45; cursor: default; }
      .dsh-tg-send-glyph {
        flex: none; width: 16px; text-align: center;
        color: var(--dsw-alias-brand-primary);
      }
    `

    /**
     * The Telegram mark: a white paper plane on the brand-blue disc.
     * @returns the icon element.
     */
    function TelegramMark() {
      return h('svg', {
        className: 'dsh-tg-mark', viewBox: '0 0 32 32', fill: 'none',
        'aria-hidden': true, focusable: 'false',
      },
      h('circle', { cx: 16, cy: 16, r: 15.5, fill: '#29A9EB' }),
      h('g', { transform: 'translate(16 16) scale(0.66) translate(-18 -18)' },
        h('path', { d: 'M30.5 5.5 L5.5 17.2 L15.2 20.6 Z', fill: '#FFFFFF' }),
        h('path', { d: 'M30.5 5.5 L15.2 20.6 L18.4 29.5 L22.2 21.9 Z', fill: '#FFFFFF', opacity: 0.82 })))
    }

    // Geometry and radius are inline as well as in the stylesheet: a host rule
    // with higher specificity must not be able to square the knob off.
    function Switch(props) {
      return h('span', {
        className: 'dsh-tg-switch',
        'data-on': props.checked ? 'true' : 'false',
        'aria-hidden': true,
        style: { width: '34px', height: '20px', borderRadius: '999px' },
      }, h('span', {
        className: 'dsh-tg-knob',
        style: { width: '14px', height: '14px', borderRadius: '999px' },
      }))
    }

    function Row(props) {
      return h('button', {
        type: 'button',
        role: 'switch',
        'aria-checked': props.checked ? 'true' : 'false',
        disabled: props.disabled === true,
        className: 'dsh-tg-row',
        onClick: props.onSelect,
      },
      h('span', { className: 'dsh-tg-label' }, props.label),
      h(Switch, { checked: props.checked }))
    }

    function TelegramButton(props) {
      const sessionId = props !== null && props !== undefined && props.sessionId !== undefined
        ? String(props.sessionId)
        : ''
      const [open, setOpen] = React.useState(false)
      const [anchor, setAnchor] = React.useState(null)
      const [state, setState] = React.useState({ loading: true, configured: false, settings: null })
      const [failure, setFailure] = React.useState('')
      const [sending, setSending] = React.useState(false)
      const [notice, setNotice] = React.useState(null)
      const buttonRef = React.useRef(null)
      const menuRef = React.useRef(null)

      const load = React.useCallback(() => {
        if (sessionId === '') return undefined
        let cancelled = false
        fetch(`${ENDPOINT}?session=${encodeURIComponent(sessionId)}`, { headers: { accept: 'application/json' } })
          .then((response) => {
            if (!response.ok) throw new Error(`HTTP ${response.status}`)
            return response.json()
          })
          .then((payload) => {
            if (cancelled) return
            setState({
              loading: false,
              configured: payload !== null && payload !== undefined && payload.configured === true,
              settings: payload?.settings ?? null,
            })
            setFailure('')
          })
          .catch((error) => {
            if (cancelled) return
            setState(previous => ({ ...previous, loading: false }))
            setFailure(error instanceof Error ? error.message : String(error))
          })
        return () => { cancelled = true }
      }, [sessionId])

      React.useEffect(load, [load])

      const close = React.useCallback(() => setOpen(false), [])

      React.useEffect(() => {
        if (!open) return undefined
        const onPointer = (event) => {
          const target = event.target
          if (buttonRef.current !== null && buttonRef.current.contains(target)) return
          if (menuRef.current !== null && menuRef.current.contains(target)) return
          close()
        }
        const onKey = (event) => {
          if (event.key === 'Escape') close()
        }
        document.addEventListener('pointerdown', onPointer, true)
        document.addEventListener('keydown', onKey)
        return () => {
          document.removeEventListener('pointerdown', onPointer, true)
          document.removeEventListener('keydown', onKey)
        }
      }, [open, close])

      if (sessionId === '') return null

      const settings = state.settings
      const notifications = settings !== null && settings !== undefined ? settings.notifications === true : false
      const summary = settings !== null && settings !== undefined ? settings.summary === true : false
      const apk = settings?.apk === true
      const images = settings?.images === true
      const disabled = settings === null || settings === undefined

      const commit = (patch) => {
        if (settings === null || settings === undefined) return
        const next = { ...settings, ...patch }
        setState(previous => ({ ...previous, settings: next }))
        fetch(ENDPOINT, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ session: sessionId, settings: next }),
        })
          .then((response) => {
            if (!response.ok) throw new Error(`HTTP ${response.status}`)
            return response.json()
          })
          .then((payload) => {
            if (payload?.settings) {
              setState(previous => ({ ...previous, settings: payload.settings, configured: payload.configured === true }))
            }
            setFailure('')
          })
          .catch((error) => {
            setFailure(error instanceof Error ? error.message : String(error))
            load()
          })
      }

      const fireSend = () => {
        if (sending) return
        setSending(true)
        setNotice(null)
        fetch('/telegram-files/send', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ session: sessionId }),
        })
          .then((response) => response.json()
            .catch(() => undefined)
            .then(payload => setNotice({
              ok: response.ok && payload !== undefined && payload.ok === true,
              text: payload !== undefined && typeof payload.message === 'string'
                ? payload.message
                : `HTTP ${response.status}`,
            })))
          .catch((error) => setNotice({ ok: false, text: error instanceof Error ? error.message : String(error) }))
          .finally(() => setSending(false))
      }

      /**
       * Place the menu directly above the button, kept inside the viewport.
       */
      const measure = () => {
        const node = buttonRef.current
        if (node === null) return
        const rect = node.getBoundingClientRect()
        const left = Math.max(8, Math.min(rect.left, window.innerWidth - MENU_WIDTH - 8))
        const bottom = Math.max(8, window.innerHeight - rect.top + 8)
        setAnchor(previous => (
          previous !== null && previous.left === left && previous.bottom === bottom
            ? previous
            : { left, bottom }
        ))
      }

      // Keep the menu pinned to the button while the page moves.
      React.useEffect(() => {
        if (!open) return undefined
        const update = () => measure()
        window.addEventListener('scroll', update, true)
        window.addEventListener('resize', update)
        return () => {
          window.removeEventListener('scroll', update, true)
          window.removeEventListener('resize', update)
        }
      }, [open])

      const toggleOpen = () => {
        if (open) {
          close()
          return
        }
        measure()
        setNotice(null)
        setOpen(true)
        load()
      }

      const menu = open && anchor !== null
        ? h('div', {
          className: 'dsh-tg-menu',
          role: 'menu',
          'aria-label': 'Telegram notifications for this chat',
          ref: menuRef,
          style: { left: `${anchor.left}px`, bottom: `${anchor.bottom}px`, maxHeight: `${Math.max(180, window.innerHeight - 80)}px`, overflowY: 'auto' },
        },
        h('div', { className: 'dsh-tg-title' }, 'Telegram notifications'),
        h('div', { className: 'dsh-tg-sub' }, 'Only for this chat'),
        state.loading
          ? h('div', { className: 'dsh-tg-note' }, 'Loading…')
          : h('div', { role: 'group' },
            h(Row, {
              label: 'Enable notifications',
              checked: notifications,
              onSelect: () => commit({ notifications: !notifications }),
            }),
            h(Row, {
              label: 'Send summary',
              checked: summary,
              disabled: disabled || !notifications,
              onSelect: () => commit({ summary: !summary }),
            }),
            h(Row, {
              label: 'Send APK',
              checked: apk,
              disabled: disabled || !notifications,
              onSelect: () => commit({ apk: !apk }),
            }),
            h(Row, {
              label: 'Attach images',
              checked: images,
              disabled: disabled || !notifications,
              onSelect: () => commit({ images: !images }),
            })),
        state.configured
          ? null
          : h('div', { className: 'dsh-tg-note' },
            failure !== ''
              ? `Settings unavailable: ${failure}`
              : 'Not connected yet. Ask the assistant to set up Telegram with your bot token.'),
        h('div', { className: 'dsh-tg-sep', role: 'separator' }),
        h('button', {
          type: 'button',
          className: 'dsh-tg-send',
          disabled: sending || disabled,
          onClick: fireSend,
        },
        h('span', { className: 'dsh-tg-send-glyph', 'aria-hidden': true }, '↗'),
        h('span', null, sending ? 'Sending…' : 'Send now')),
        notice !== null
          ? h('div', { className: notice.ok ? 'dsh-tg-note' : 'dsh-tg-note dsh-tg-error' }, notice.text)
          : null,
        failure !== ''
          ? h('div', { className: 'dsh-tg-note dsh-tg-error' }, `Could not save: ${failure}`)
          : null)
        : null

      const placedMenu = menu !== null && createPortal !== undefined && HOST !== undefined
        ? createPortal(menu, HOST)
        : menu

      return h('div', { className: 'dsh-tg-root' },
        h('style', null, css),
        h('button', {
          type: 'button',
          ref: buttonRef,
          className: 'dsh-tg-button',
          'data-on': notifications ? 'true' : 'false',
          'data-open': open ? 'true' : 'false',
          'aria-haspopup': 'menu',
          'aria-expanded': open ? 'true' : 'false',
          'aria-label': 'Telegram notifications for this chat',
          title: notifications
            ? 'Telegram notifications: on for this chat'
            : 'Telegram notifications: off for this chat',
          onClick: toggleOpen,
        },
        h(TelegramMark),
        state.configured || state.loading ? null : h('span', { className: 'dsh-tg-dot', 'aria-hidden': true })),
        placedMenu)
    }

    const settingsCss = `
      .dsh-tgn-root { color: var(--dsw-alias-label-primary); font-size: 13px; line-height: 20px; max-width: 640px; padding: 4px 0 24px; }
      .dsh-tgn-title { font-size: 20px; font-weight: 600; margin: 0 0 6px; }
      .dsh-tgn-desc { color: var(--dsw-alias-label-secondary); margin: 0 0 20px; }
      .dsh-tgn-card { background: var(--dsw-alias-bg-layer-1); border: 1px solid var(--dsw-alias-border-l1); border-radius: 12px; padding: 16px; }
      .dsh-tgn-status { display: flex; align-items: center; gap: 8px; padding-bottom: 14px; margin-bottom: 14px; border-bottom: 1px solid var(--dsw-alias-border-l1); color: var(--dsw-alias-label-secondary); }
      .dsh-tgn-status-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--dsw-alias-state-idle-primary); flex: none; }
      .dsh-tgn-status[data-state="ok"] { color: var(--dsw-alias-label-primary); }
      .dsh-tgn-status[data-state="ok"] .dsh-tgn-status-dot { background: var(--dsw-alias-state-success-primary); }
      .dsh-tgn-status[data-state="partial"] .dsh-tgn-status-dot { background: var(--dsw-alias-state-warn-primary); }
      .dsh-tgn-field { display: flex; flex-direction: column; gap: 6px; margin-bottom: 14px; }
      .dsh-tgn-label { font-weight: 600; }
      .dsh-tgn-input { width: 100%; box-sizing: border-box; height: 36px; padding: 0 10px; border-radius: 8px; border: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); font: inherit; outline: none; }
      .dsh-tgn-input::placeholder { color: var(--dsw-alias-label-secondary); opacity: 0.8; }
      .dsh-tgn-input:focus { border-color: var(--dsw-alias-brand-primary); }
      .dsh-tgn-help { color: var(--dsw-alias-label-secondary); font-size: 11px; line-height: 16px; }
      .dsh-tgn-actions { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
      .dsh-tgn-button { height: 34px; padding: 0 14px; border-radius: 8px; border: 1px solid var(--dsw-alias-border-l2); background: transparent; color: inherit; font: inherit; cursor: pointer; }
      .dsh-tgn-button[data-primary="true"] { background: var(--dsw-alias-brand-primary); border-color: var(--dsw-alias-brand-primary); color: var(--dsw-alias-bg-base); }
      .dsh-tgn-button:hover:not(:disabled), .dsh-tgn-button:focus-visible:not(:disabled) { filter: brightness(1.08); outline: none; }
      .dsh-tgn-button:disabled { opacity: 0.5; cursor: default; }
      .dsh-tgn-note { border-radius: 8px; padding: 8px 10px; background: var(--dsw-alias-bg-layer-2); font-size: 12px; line-height: 18px; margin-top: 12px; white-space: pre-wrap; overflow-wrap: anywhere; }
      .dsh-tgn-error { color: var(--dsw-alias-state-error-primary); }
    `

    /**
     * A compact paper-plane glyph for the Settings navigation.
     * @param props - size and active state from the slot owner.
     * @returns the icon element.
     */
    function TelegramSettingsIcon(props) {
      const size = typeof props?.size === 'number' ? props.size : 16
      return h('svg', {
        width: size, height: size, viewBox: '0 0 36 36', fill: 'none',
        'aria-hidden': true,
        style: { display: 'block', color: props?.active ? 'var(--dsw-alias-brand-primary)' : 'currentColor' },
      },
      h('path', { d: 'M30.5 5.5 L5.5 17.2 L15.2 20.6 Z', fill: 'currentColor' }),
      h('path', { d: 'M30.5 5.5 L15.2 20.6 L18.4 29.5 L22.2 21.9 Z', fill: 'currentColor', opacity: 0.68 }))
    }

    /**
     * Settings page where the bot token and chat id are entered without editing files.
     * @returns the section element.
     */
    function TelegramSettingsSection() {
      const [state, setState] = React.useState({ loading: true, tokenConfigured: false, chatId: '', configured: false })
      const [token, setToken] = React.useState('')
      const [chatId, setChatId] = React.useState('')
      const [busy, setBusy] = React.useState('')
      const [notice, setNotice] = React.useState(null)

      const load = React.useCallback(() => {
        let cancelled = false
        fetch('/telegram-files/account', { headers: { accept: 'application/json' } })
          .then((response) => {
            if (!response.ok) throw new Error(`HTTP ${response.status}`)
            return response.json()
          })
          .then((payload) => {
            if (cancelled) return
            const nextChatId = typeof payload?.chatId === 'string' ? payload.chatId : ''
            setState({
              loading: false,
              tokenConfigured: payload?.tokenConfigured === true,
              chatId: nextChatId,
              configured: payload?.configured === true,
            })
            setChatId(nextChatId)
          })
          .catch((error) => {
            if (cancelled) return
            setState(previous => ({ ...previous, loading: false }))
            setNotice({ ok: false, text: `Could not load Telegram settings: ${error instanceof Error ? error.message : String(error)}` })
          })
        return () => { cancelled = true }
      }, [])

      React.useEffect(load, [load])

      const save = () => {
        if (busy !== '') return
        setBusy('save')
        setNotice(null)
        fetch('/telegram-files/account', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ token: token.trim(), chatId: chatId.trim() }),
        })
          .then(async (response) => {
            const payload = await response.json().catch(() => undefined)
            if (!response.ok || payload === undefined || payload?.ok !== true) {
              throw new Error(payload?.message ?? (payload?.error ?? `HTTP ${response.status}`))
            }
            return payload
          })
          .then((payload) => {
            const nextChatId = typeof payload.chatId === 'string' ? payload.chatId : chatId
            setToken('')
            setChatId(nextChatId)
            setState({
              loading: false,
              tokenConfigured: payload.tokenConfigured !== false,
              chatId: nextChatId,
              configured: payload.tokenConfigured !== false && nextChatId.length > 0,
            })
            setNotice({ ok: true, text: payload.message ?? 'Saved.' })
          })
          .catch((error) => setNotice({ ok: false, text: error instanceof Error ? error.message : String(error) }))
          .finally(() => setBusy(''))
      }

      const test = () => {
        if (busy !== '' || !state.configured) return
        setBusy('test')
        setNotice(null)
        fetch('/telegram-files/test', { method: 'POST' })
          .then(async (response) => {
            const payload = await response.json().catch(() => undefined)
            if (!response.ok || payload === undefined || payload?.ok !== true) {
              throw new Error(payload?.message ?? (payload?.error ?? `HTTP ${response.status}`))
            }
            return payload
          })
          .then((payload) => setNotice({ ok: true, text: payload.message ?? 'Test report sent.' }))
          .catch((error) => setNotice({ ok: false, text: error instanceof Error ? error.message : String(error) }))
          .finally(() => setBusy(''))
      }

      const stateName = state.loading ? 'loading' : state.configured ? 'ok' : state.tokenConfigured ? 'partial' : 'off'
      const statusText = state.loading
        ? 'Loading…'
        : state.configured
          ? `Connected to chat ${state.chatId}.`
          : state.tokenConfigured
            ? 'Token saved. Press Start in the bot chat, then save again to detect the chat.'
            : 'Not connected yet.'

      return h('div', { className: 'dsh-tgn-root' },
        h('style', null, settingsCss),
        h('h2', { className: 'dsh-tgn-title' }, 'Telegram'),
        h('p', { className: 'dsh-tgn-desc' }, 'Send task summaries, Android builds, and screenshots to a Telegram chat.'),
        h('div', { className: 'dsh-tgn-card' },
          h('div', { className: 'dsh-tgn-status', 'data-state': stateName },
            h('span', { className: 'dsh-tgn-status-dot', 'aria-hidden': true }),
            h('span', null, statusText)),
          h('div', { className: 'dsh-tgn-field' },
            h('label', { className: 'dsh-tgn-label', htmlFor: 'dsh-tgn-token' }, 'Bot token'),
            h('input', {
              id: 'dsh-tgn-token',
              className: 'dsh-tgn-input',
              type: 'password',
              autoComplete: 'off',
              spellCheck: false,
              value: token,
              placeholder: state.tokenConfigured ? 'Token saved — enter a new token to replace it' : 'Paste the token from @BotFather',
              onChange: event => setToken(event.target.value),
            }),
            h('div', { className: 'dsh-tgn-help' }, 'Create a bot with @BotFather, press Start in its chat, then paste the token here. It is stored in the harness credential store.')),
          h('div', { className: 'dsh-tgn-field' },
            h('label', { className: 'dsh-tgn-label', htmlFor: 'dsh-tgn-chat' }, 'Chat id'),
            h('input', {
              id: 'dsh-tgn-chat',
              className: 'dsh-tgn-input',
              type: 'text',
              autoComplete: 'off',
              spellCheck: false,
              value: chatId,
              placeholder: 'Detected automatically after pressing Start',
              onChange: event => setChatId(event.target.value),
            }),
            h('div', { className: 'dsh-tgn-help' }, 'Leave empty to detect the chat from recent bot messages, or enter a numeric id (negative for groups).')),
          h('div', { className: 'dsh-tgn-actions' },
            h('button', {
              type: 'button',
              className: 'dsh-tgn-button',
              'data-primary': 'true',
              disabled: busy !== '' || state.loading,
              onClick: save,
            }, busy === 'save' ? 'Saving…' : 'Save'),
            h('button', {
              type: 'button',
              className: 'dsh-tgn-button',
              disabled: busy !== '' || !state.configured,
              onClick: test,
            }, busy === 'test' ? 'Sending…' : 'Send test report')),
          notice !== null
            ? h('div', { className: notice.ok ? 'dsh-tgn-note' : 'dsh-tgn-note dsh-tgn-error' }, notice.text)
            : null))
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('conversation.input.left', () => ctx.slots.register({
          name: 'conversation.input.left',
          id: 'telegram-files',
          order: 20,
          label: () => 'Telegram',
        }, TelegramButton))
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'telegram',
          order: 30,
          label: () => 'Telegram',
        }, TelegramSettingsSection))
        ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
          name: 'settings.section.icon',
          id: 'telegram',
        }, TelegramSettingsIcon))
      },
    }
  },
})
