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

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('conversation.input.left', () => ctx.slots.register({
          name: 'conversation.input.left',
          id: 'telegram-files',
          order: 20,
          label: () => 'Telegram',
        }, TelegramButton))
      },
    }
  },
})
