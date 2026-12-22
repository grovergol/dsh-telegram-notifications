/** Same-origin HTTP routes that back the per-chat settings dropdown. */
import { resolveToken, saveAccount } from './setup.js'

/** Path the client half reads and writes settings on. */
export const SETTINGS_PATH = '/telegram-files/settings'

/** Path that triggers one immediate delivery. */
export const SEND_PATH = '/telegram-files/send'

/** Path the Settings dialog reads and writes the bot account on. */
export const ACCOUNT_PATH = '/telegram-files/account'

/** Path that sends a sample report from the Settings dialog. */
export const TEST_PATH = '/telegram-files/test'

/** Largest accepted request body. */
const BODY_LIMIT = 64 * 1024

/**
 * Delays before retrying registration. A plugin reload can activate the new
 * instance before the previous one has released its routes, and the manifest
 * throws on a duplicate path; the old routes then disappear with the old
 * instance, which would leave the page talking to nothing.
 */
const RETRY_DELAYS = [120, 400, 1200, 3000]

/**
 * Write a JSON response.
 * @param res - the server response.
 * @param status - HTTP status.
 * @param body - serializable body.
 */
function sendJson(res, status, body) {
  const text = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
    'cache-control': 'no-store',
  })
  res.end(text)
}

/**
 * Read a non-empty session id from an untrusted value.
 * @param value - candidate value.
 * @returns the id, or undefined.
 */
function sessionOf(value) {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined
}

/**
 * Read and parse a bounded JSON request body.
 * @param req - the incoming request.
 * @returns the parsed body.
 */
async function readJsonBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > BODY_LIMIT) throw new Error('body too large')
    chunks.push(chunk)
  }
  if (size === 0) return undefined
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

/**
 * Register the settings and send-now routes when this profile serves a web page.
 *
 * The web server is mounted by a later entry than this one during a cold boot,
 * so the routes are claimed through `ctx.inject`, which runs when the service
 * appears (and again if it is replaced). Reading `ctx.get('webServer')` once in
 * `apply` would silently skip registration on every cold start.
 * @param options - context, configuration, logger, settings store, and the immediate-send callback.
 * @returns a mutable record whose `status` reports the registration outcome.
 */
export function registerSettingsRoute(options) {
  const { ctx, config, log, store, sendNow, client, target, sender } = options
  const state = { status: 'waiting for the web server' }

  const settingsHandler = async (req, res) => {
    try {
      const method = req.method ?? 'GET'
      const url = new URL(req.url ?? SETTINGS_PATH, 'http://localhost')
      if (method === 'GET' || method === 'HEAD') {
        const sessionId = sessionOf(url.searchParams.get('session'))
        if (sessionId === undefined) {
          sendJson(res, 400, { error: 'session query parameter is required' })
          return
        }
        const settings = await store.read(sessionId)
        sendJson(res, 200, { configured: config.chatId.length > 0, settings })
        return
      }
      if (method === 'POST') {
        let body
        try {
          body = await readJsonBody(req)
        } catch {
          sendJson(res, 400, { error: 'body must be JSON' })
          return
        }
        const sessionId = sessionOf(body?.session)
        if (sessionId === undefined) {
          sendJson(res, 400, { error: 'session is required' })
          return
        }
        const settings = await store.write(sessionId, body?.settings)
        log.info(`settings for ${sessionId}: ${JSON.stringify(settings)}`)
        sendJson(res, 200, { configured: config.chatId.length > 0, settings })
        return
      }
      sendJson(res, 405, { error: 'method not allowed' })
    } catch (error) {
      log.warn(`settings route failed: ${error instanceof Error ? error.message : String(error)}`)
      try {
        sendJson(res, 500, { error: 'internal error' })
      } catch {
        // The response may already be closed.
      }
    }
  }

  const sendHandler = async (req, res) => {
    try {
      if ((req.method ?? 'GET') !== 'POST') {
        sendJson(res, 405, { error: 'method not allowed' })
        return
      }
      let body
      try {
        body = await readJsonBody(req)
      } catch {
        sendJson(res, 400, { error: 'body must be JSON' })
        return
      }
      const sessionId = sessionOf(body?.session)
      if (sessionId === undefined) {
        sendJson(res, 400, { error: 'session is required' })
        return
      }
      const result = await sendNow(sessionId)
      sendJson(res, result.ok ? 200 : 409, result)
    } catch (error) {
      log.warn(`send-now route failed: ${error instanceof Error ? error.message : String(error)}`)
      try {
        sendJson(res, 500, { error: 'internal error' })
      } catch {
        // The response may already be closed.
      }
    }
  }

  const accountHandler = async (req, res) => {
    try {
      const method = req.method ?? 'GET'
      if (method === 'GET' || method === 'HEAD') {
        const token = await resolveToken(ctx, config.tokenEnv)
        const targetState = target !== undefined ? await target.read() : { chatId: '' }
        const chatId = config.chatId || targetState.chatId || ''
        sendJson(res, 200, {
          tokenConfigured: token !== undefined,
          chatId,
          configured: token !== undefined && chatId.length > 0,
        })
        return
      }
      if (method === 'POST') {
        let body
        try {
          body = await readJsonBody(req)
        } catch {
          sendJson(res, 400, { error: 'body must be JSON' })
          return
        }
        if (typeof client?.getMe !== 'function') {
          sendJson(res, 500, { error: 'Telegram client is unavailable' })
          return
        }
        const result = await saveAccount({
          ctx,
          config,
          log,
          client,
          target,
          token: typeof body?.token === 'string' ? body.token : undefined,
          chatId: typeof body?.chatId === 'string' ? body.chatId : undefined,
        })
        sendJson(res, result.ok ? 200 : 400, result)
        return
      }
      sendJson(res, 405, { error: 'method not allowed' })
    } catch (error) {
      log.warn(`account route failed: ${error instanceof Error ? error.message : String(error)}`)
      try {
        sendJson(res, 500, { error: 'internal error' })
      } catch {
        // The response may already be closed.
      }
    }
  }

  const testHandler = async (req, res) => {
    try {
      if ((req.method ?? 'GET') !== 'POST') {
        sendJson(res, 405, { error: 'method not allowed' })
        return
      }
      if (!sender || typeof sender.sendReport !== 'function') {
        sendJson(res, 500, { error: 'Telegram sender is unavailable' })
        return
      }
      const sample = [
        '# Telegram settings',
        '*DeepSeek Harness*',
        '',
        '**Delivery works.** This is how a report will look.',
        '',
        '| File | Size |',
        '|:-----|-----:|',
        '| `app-release.apk` | 12.4 MB |',
        '',
        '> Quotes, **bold**, and `code` keep their formatting.',
      ].join('\n')
      await sender.sendReport(sample)
      sendJson(res, 200, { ok: true, message: 'Test report sent to the configured chat.' })
    } catch (error) {
      log.warn(`test route failed: ${error instanceof Error ? error.message : String(error)}`)
      try {
        sendJson(res, 409, { ok: false, message: error instanceof Error ? error.message : String(error) })
      } catch {
        // The response may already be closed.
      }
    }
  }

  /**
   * Claim all paths inside the injected context.
   * @param scoped - context that owns the web server.
   */
  const mount = (scoped) => {
    const webServer = scoped.webServer
    if (!webServer || typeof webServer.register !== 'function') {
      state.status = 'unavailable: the web server exposes no route registry'
      return
    }
    const disposers = []
    let timer

    /**
     * Release whatever this attempt managed to register.
     */
    const release = () => {
      for (const dispose of disposers.splice(0)) {
        try {
          dispose()
        } catch {
          // A stale registration is harmless.
        }
      }
    }

    /**
     * Try to claim all paths, retrying while a reloaded instance settles.
     * @param attemptIndex - index into the retry schedule.
     */
    const attempt = (attemptIndex) => {
      timer = undefined
      try {
        disposers.push(webServer.register({ kind: 'exact', path: SETTINGS_PATH, handler: settingsHandler }))
        disposers.push(webServer.register({ kind: 'exact', path: SEND_PATH, handler: sendHandler }))
        disposers.push(webServer.register({ kind: 'exact', path: ACCOUNT_PATH, handler: accountHandler }))
        disposers.push(webServer.register({ kind: 'exact', path: TEST_PATH, handler: testHandler }))
        state.status = 'registered'
      } catch (error) {
        release()
        const message = error instanceof Error ? error.message : String(error)
        const delay = RETRY_DELAYS[attemptIndex]
        if (delay === undefined) {
          state.status = `failed: ${message}`
          log.warn(`could not register the settings routes: ${message}`)
          return
        }
        state.status = `retrying after: ${message}`
        log.info(`settings routes not available yet (${message}); retrying in ${delay} ms`)
        timer = setTimeout(() => attempt(attemptIndex + 1), delay)
      }
    }

    attempt(0)
    scoped.effect(() => () => {
      if (timer !== undefined) clearTimeout(timer)
      release()
    })
  }

  if (typeof ctx.inject !== 'function') {
    state.status = 'unavailable: this context cannot wait for a service'
    log.warn('the per-chat settings routes were not registered: ctx.inject is unavailable')
    return state
  }
  ctx.inject(['webServer'], (scoped) => {
    mount(scoped)
  })
  return state
}
