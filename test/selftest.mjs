/**
 * Offline self-test: exercises turn detection, filtering, deduplication, the
 * tool actions, and the multipart upload path against a stubbed Bot API.
 * Run with: node test/selftest.mjs
 */
import { promises as fsp } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { apply } from '../index.js'
import { stripHtml, toTelegramHtml } from '../src/markdown.js'
import { buildReport } from '../src/summaries.js'
import { resolveAppVersion } from '../src/version.js'

const failures = []
function check(name, condition, detail) {
  if (condition) {
    console.log(`ok   ${name}`)
  } else {
    failures.push(`${name}${detail === undefined ? '' : `: ${detail}`}`)
    console.log(`FAIL ${name}${detail === undefined ? '' : `: ${detail}`}`)
  }
}

function waitFor(predicate, label, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const started = Date.now()
    const timer = setInterval(() => {
      if (predicate()) {
        clearInterval(timer)
        resolve()
        return
      }
      if (Date.now() - started > timeoutMs) {
        clearInterval(timer)
        reject(new Error(`timed out waiting for ${label}`))
      }
    }, 20)
  })
}

const workspace = await fsp.mkdtemp(path.join(os.tmpdir(), 'tg-selftest-'))
process.env.DSH_HOME = path.join(workspace, '.dsh-home')
const apkDirectory = path.join(workspace, 'app', 'build', 'outputs', 'apk', 'debug')
await fsp.mkdir(apkDirectory, { recursive: true })
await fsp.mkdir(path.join(workspace, 'node_modules', 'junk'), { recursive: true })
await fsp.writeFile(path.join(workspace, '.env'), 'SECRET=1')
await fsp.writeFile(path.join(workspace, 'notes.txt'), 'hello')
await fsp.writeFile(path.join(workspace, 'node_modules', 'junk', 'ignored.apk'), 'x')
const oldApk = path.join(workspace, 'old.apk')
await fsp.writeFile(oldApk, 'old build')
const old = new Date(Date.now() - 10 * 60_000)
await fsp.utimes(oldApk, old, old)

const requests = []
let mode = 'success'
globalThis.fetch = async (url, init) => {
  const method = String(url).split('/').pop()
  const entry = { method, body: init?.body, at: Date.now() }
  requests.push(entry)
  if (mode === 'unauthorized') {
    return { status: 401, ok: false, text: async () => JSON.stringify({ ok: false, description: 'Unauthorized' }) }
  }
  if (mode === 'entity-error') {
    const body = init?.body
    const carriesMarkup = typeof body === 'string'
      ? body.includes('"parse_mode"') || body.includes('"rich_message"')
      : body !== undefined && typeof body.get === 'function' && body.get('parse_mode') !== null
    if (carriesMarkup) {
      return { status: 400, ok: false, text: async () => JSON.stringify({ ok: false, description: "Bad Request: can't parse entities: unsupported start tag" }) }
    }
  }
  if (method === 'getMe') {
    return { status: 200, ok: true, text: async () => JSON.stringify({ ok: true, result: { id: 1, username: 'selftest_bot' } }) }
  }
  if (method === 'getUpdates') {
    return {
      status: 200,
      ok: true,
      text: async () => JSON.stringify({ ok: true, result: [{ update_id: 1, message: { chat: { id: 424242, first_name: 'Tester' } } }] }),
    }
  }
  return { status: 200, ok: true, text: async () => JSON.stringify({ ok: true, result: { message_id: 7 } }) }
}

/**
 * Build a fake Host context that records registrations and saved state.
 * @param options - initial chat id and stored token.
 * @returns the harness handle.
 */
function createHarness(options) {
  const handlers = new Map()
  const routes = new Map()
  const liveAgents = new Map()
  const summaries = new Map()
  const saved = { config: undefined, credentials: new Map() }
  const state = { registered: undefined, token: options.token }
  const webServer = {
    register: (route) => {
      routes.set(route.path, route)
      return () => routes.delete(route.path)
    },
  }
  const ctx = {
    logger: () => ({ info: () => {}, warn: () => {}, error: () => {} }),
    webServer,
    inject: (_dependencies, callback) => {
      callback(ctx)
    },
    on: (event, listener) => {
      handlers.set(event, listener)
      return () => handlers.delete(event)
    },
    effect: (factory) => {
      const dispose = factory()
      return () => dispose?.()
    },
    tools: {
      register: (definition) => {
        state.registered = definition
        return () => {}
      },
    },
    workingDirectory: { get: () => workspace },
    fiber: { entry: { id: 'telegram-files' } },
    get: (serviceName) => {
      if (serviceName === 'webServer') return webServer
      if (serviceName === 'workspaceChanges') {
        return { summary: (sessionId, seq) => summaries.get(`${String(sessionId)}:${seq}`) }
      }
      if (serviceName === 'agents') {
        return {
          get: (id) => {
            const found = liveAgents.get(String(id))
            return found === undefined ? undefined : { session: found }
          },
          list: () => [...liveAgents.values()].map(session => ({ session })),
        }
      }
      if (serviceName === 'sessionTitle') {
        return {
          get: (session) => typeof session?.title === 'string' ? { title: session.title } : undefined,
        }
      }
      if (serviceName === 'attachments') {
        return {
          imageHostPath: (ref) => typeof ref?.name === 'string' ? path.join(workspace, 'images', ref.name) : undefined,
          readImage: async (ref) => ({ ref, data: Buffer.from('raw-image') }),
        }
      }
      if (serviceName === 'credentials') {
        return {
          resolve: async () => state.token === undefined ? undefined : { value: state.token, source: 'stored' },
          describe: async () => ({ configured: state.token !== undefined, source: 'stored', writable: true }),
          set: async (ref, value) => {
            saved.credentials.set(ref, value)
            state.token = value
          },
        }
      }
      if (serviceName === 'configEditor') {
        return {
          edit: async (_entry, change) => {
            saved.config = change({ chatId: options.chatId })
          },
        }
      }
      return undefined
    },
  }
  apply(ctx, { chatId: options.chatId, fileTypes: ['apk', 'aab', 'xapk'], ...(options.config ?? {}) })
  return { ctx, handlers, routes, liveAgents, summaries, saved, state }
}

/**
 * Announce one round's file changes, the way the harness does, so the artifact
 * index attributes them to that chat.
 * @param harness - the harness under test.
 * @param sessionId - the chat id.
 * @param absolutePaths - files the round produced.
 * @param seq - a distinct event sequence.
 */
async function recordFiles(harness, sessionId, absolutePaths, seq) {
  harness.summaries.set(`${sessionId}:${seq}`, {
    turn: 1,
    cwd: workspace,
    files: absolutePaths.map(entry => ({ path: entry, display: entry, added: 1, deleted: 0 })),
    total: absolutePaths.length,
    added: 1,
    deleted: 0,
  })
  harness.handlers.get('session/event')(
    { id: sessionId, header: { cwd: workspace } },
    { type: 'workspace/changes', data: { turn: 1 }, seq, time: Date.now() },
  )
  await new Promise(resolve => setTimeout(resolve, 120))
}

// === delivery harness ========================================================
const harness = createHarness({ chatId: '424242', token: '123:selftest-token', config: { defaultNotifications: true, defaultSummary: true, defaultApk: true } })
check('plugin registers a session/event listener', harness.handlers.has('session/event'))
check('plugin registers the telegram tool', harness.state.registered?.name === 'telegram')
check(
  'tool exposes the four actions',
  JSON.stringify(harness.state.registered?.parameters?.properties?.action?.enum) === JSON.stringify(['status', 'setup', 'send', 'test']),
)

const session = { id: 'session-1', title: 'Delivery chat', header: { cwd: workspace } }
const emit = (type, data, time = Date.now()) => harness.handlers.get('session/event')(session, { type, data, time, seq: 1 })

// --- turn with a new APK -----------------------------------------------------
const apkPath = path.join(apkDirectory, 'app-debug.apk')
emit('turn/start', { turn: 1 }, Date.now())
await fsp.writeFile(apkPath, 'PK-fake-apk-bytes')
emit('turn/end', { turn: 1, reason: { kind: 'completed' } }, Date.now())

try {
  await waitFor(() => requests.some(entry => entry.method === 'sendDocument'), 'document upload')
} catch (error) {
  failures.push(String(error.message))
}
const upload = requests.find(entry => entry.method === 'sendDocument')
/** Reports are rich messages; this reads the Markdown they carry. */
const reportMarkdown = (entry) => {
  const body = JSON.parse(entry.body)
  return String(body?.rich_message?.markdown ?? '')
}
const reports = () => requests.filter(entry => entry.method === 'sendRichMessage')
const summary = reports()[0]
check('a summary message is sent', summary !== undefined)
if (summary !== undefined) {
  const body = JSON.parse(summary.body)
  check('summary targets the configured chat', body.chat_id === '424242', body.chat_id)
  check(
    'every notification starts with the workspace and then the chat',
    reportMarkdown(summary).startsWith(`# ${path.basename(workspace)}\n*Delivery chat*`),
    reportMarkdown(summary).slice(0, 120),
  )
}
check('the built APK is uploaded', upload !== undefined)
if (upload !== undefined) {
  const form = upload.body
  check('upload is multipart FormData', typeof form?.get === 'function')
  check('upload targets the configured chat', form.get('chat_id') === '424242')
  const document = form.get('document')
  check('upload carries the document bytes', document instanceof Blob && document.name === 'app-debug.apk', document?.name)
  check('upload carries a caption', typeof form.get('caption') === 'string' && form.get('caption').includes('app-debug.apk'))
}
const uploadedNames = () => requests
  .filter(entry => entry.method === 'sendDocument')
  .map(entry => String(entry.body?.get?.('document')?.name))
check('.env is never uploaded', !uploadedNames().includes('.env'))
check('notes.txt is filtered out', !uploadedNames().includes('notes.txt'))
check('node_modules is skipped', !uploadedNames().includes('ignored.apk'))
check('a pre-turn APK is skipped', !uploadedNames().includes('old.apk'))

// --- a turn with nothing new reports the round, but sends no file -------------
const before = requests.length
emit('turn/start', { turn: 2 }, Date.now())
emit('turn/end', { turn: 2, reason: { kind: 'completed' } }, Date.now())
await new Promise(resolve => setTimeout(resolve, 400))
const idleCalls = requests.slice(before)
check(
  'a turn without new files reports the round',
  idleCalls.filter(entry => entry.method === 'sendRichMessage').length === 1,
  `${idleCalls.length} call(s)`,
)
check(
  'a turn without new files attaches nothing',
  idleCalls.filter(entry => entry.method === 'sendDocument').length === 0,
  JSON.stringify(idleCalls.map(entry => entry.method)),
)

// --- aborted turn is ignored -------------------------------------------------
await fsp.writeFile(path.join(apkDirectory, 'other.apk'), 'PK-other')
emit('turn/start', { turn: 3 }, Date.now())
emit('turn/end', { turn: 3, reason: { kind: 'aborted', reason: { kind: 'user' } } }, Date.now())
await new Promise(resolve => setTimeout(resolve, 300))
check('an aborted turn sends nothing', !uploadedNames().includes('other.apk'))

// --- modified APK is re-sent -------------------------------------------------
emit('turn/start', { turn: 4 }, Date.now())
await new Promise(resolve => setTimeout(resolve, 30))
await fsp.writeFile(apkPath, 'PK-fake-apk-bytes-v2')
emit('turn/end', { turn: 4, reason: { kind: 'completed' } }, Date.now())
try {
  await waitFor(() => uploadedNames().filter(entry => entry === 'app-debug.apk').length === 2, 'second upload')
  check('a modified APK is uploaded again', true)
} catch (error) {
  check('a modified APK is uploaded again', false, error.message)
}

// --- tool: status ------------------------------------------------------------
const exec = { agent: { session }, signal: undefined }
const status = await harness.state.registered.execute({ action: 'status' }, exec)
check('status reports the chat', String(status).includes('424242'), String(status).slice(0, 120))
check('status reports the file types', String(status).includes('apk'), String(status).slice(0, 200))

// --- tool: explicit send -----------------------------------------------------
// Let the previous turn's delivery settle so the count delta isolates this call.
await new Promise(resolve => setTimeout(resolve, 400))
const explicitBefore = uploadedNames().length
const sendReport = await harness.state.registered.execute({ action: 'send', files: ['notes.txt'] }, exec)
check('explicit send uploads a non-configured type', uploadedNames().length === explicitBefore + 1, JSON.stringify(uploadedNames()))
check('explicit send reports success', String(sendReport).includes('Sent 1 file'), String(sendReport))
await harness.state.registered.execute({ action: 'send', files: ['missing.apk'] }, exec).then(
  () => check('missing file is reported', false),
  error => check('missing file is reported', /No file could be sent/.test(error.message), error.message),
)

// --- tool: test --------------------------------------------------------------
const testBefore = reports().length
await harness.state.registered.execute({ action: 'test' }, exec)
check('test sends a report', reports().length === testBefore + 1, `${reports().length - testBefore} report(s)`)
check('the test report contains a table', reportMarkdown(reports()[reports().length - 1]).includes('| File | Size |'))

// --- tool: setup -------------------------------------------------------------
mode = 'unauthorized'
const badSetup = await harness.state.registered.execute({ action: 'setup', token: '999:bad' }, exec)
check('setup reports a bad token', /could not be verified/i.test(String(badSetup)), String(badSetup))
mode = 'success'
const setupReport = await harness.state.registered.execute({ action: 'setup', token: '555:new-token', chatId: '777' }, exec)
check('setup stores the token', harness.saved.credentials.get('TELEGRAM_BOT_TOKEN') === '555:new-token')
check('setup saves an explicit chat id', harness.saved.config?.chatId === '777', JSON.stringify(harness.saved.config))
check('setup explains what it did', /verified/i.test(String(setupReport)) && /saved/i.test(String(setupReport)), String(setupReport))

// === setup harness with no chat id yet ======================================
// Earlier setup calls stored a durable target; drop it to test the unconfigured state.
await fsp.rm(path.join(workspace, '.dsh-home', 'telegram-files', 'target.json'), { force: true })
const fresh = createHarness({ chatId: '', token: undefined })
// The durable target is loaded asynchronously at activation; let it settle so this
// harness is genuinely unconfigured before setup runs.
await new Promise(resolve => setTimeout(resolve, 50))
const freshSetup = await fresh.state.registered.execute({ action: 'setup', token: '123:detected-token' }, exec)
check('setup detects the chat from recent updates', fresh.saved.config?.chatId === '424242', `${JSON.stringify(fresh.saved.config)} | ${freshSetup}`)
check('detection is reported to the model', /detected/i.test(String(freshSetup)), String(freshSetup))

const unconfigured = await fresh.state.registered.execute({ action: 'test' }, exec).then(
  () => check('sending without configuration is refused', false),
  error => check('sending without configuration is refused', /No Telegram chat id/.test(error.message), error.message),
)

// === oversized files are split ==============================================
const hasReassemblyNote = () => requests.some(entry => entry.method === 'sendMessage'
  && String(JSON.parse(entry.body).text).includes('Split delivery')
  && String(JSON.parse(entry.body).text).includes('cat '))
const splitBefore = uploadedNames().length
await fsp.writeFile(path.join(workspace, 'huge.apk'), 'x'.repeat(250))
const splitHarness = createHarness({ chatId: '424242', token: '123:selftest-token', config: { maxFileBytes: 100, splitPartBytes: 100 } })
const splitReport = await splitHarness.state.registered.execute({ action: 'send', files: ['huge.apk'] }, exec)
const splitUploads = uploadedNames().slice(splitBefore)
check('an oversized file is split into parts', splitUploads.length === 3, splitUploads.join(', '))
check(
  'parts are ordered and named for lexicographic joining',
  JSON.stringify(splitUploads) === JSON.stringify(['huge.apk.part1', 'huge.apk.part2', 'huge.apk.part3']),
  JSON.stringify(splitUploads),
)
check('the report states the part count', /3 parts/.test(String(splitReport)), String(splitReport))
check(
  'the explicit send also explains how to rebuild',
  /reassembly note was sent/i.test(String(splitReport)) && hasReassemblyNote(),
  String(splitReport),
)
const leftovers = (await fsp.readdir(os.tmpdir())).filter(name => name.startsWith('dsh-telegram-split-'))
check('temporary split parts are cleaned up', leftovers.length === 0, leftovers.join(', '))

// The split parts must rejoin to a byte-identical file.
const partBodies = requests
  .filter(entry => entry.method === 'sendDocument' && String(entry.body?.get?.('document')?.name ?? '').startsWith('huge.apk.part'))
  .map(entry => entry.body.get('document'))
const rejoined = Buffer.concat(await Promise.all(partBodies.map(async blob => Buffer.from(await blob.arrayBuffer()))))
check('rejoined parts equal the original bytes', rejoined.length === 250 && rejoined.every(byte => byte === 0x78), `${rejoined.length} bytes`)

// === turn-end delivery of an oversized file also splits =====================
const autoSplitBefore = uploadedNames().length
const autoSplitHarness = createHarness({ chatId: '424242', token: '123:selftest-token', config: { defaultNotifications: true, defaultApk: true, maxFileBytes: 100, splitPartBytes: 100, sendSummary: true } })
const autoSplitSession = { id: 'session-split', header: { cwd: workspace } }
const autoEmit = (type, data, time = Date.now()) => autoSplitHarness.handlers.get('session/event')(autoSplitSession, { type, data, time, seq: 1 })
autoEmit('turn/start', { turn: 1 }, Date.now())
autoEmit('turn/end', { turn: 1, reason: { kind: 'completed' } }, Date.now())
try {
  await waitFor(() => (uploadedNames().length - autoSplitBefore) >= 3, 'automatic split upload')
  check('turn-end delivery splits an oversized file', true)
} catch (error) {
  check('turn-end delivery splits an oversized file', false, error.message)
}
const hasReassemblyNoteLater = hasReassemblyNote
try {
  await waitFor(hasReassemblyNoteLater, 'reassembly note')
  check('a reassembly note is sent after the parts', true)
} catch (error) {
  check('a reassembly note is sent after the parts', false, error.message)
}
const splitStatus = await splitHarness.state.registered.execute({ action: 'status' }, exec)
check('status names the API root', String(splitStatus).includes('https://api.telegram.org/bot'), String(splitStatus).slice(0, 200))

// === a local Bot API server replaces the API root ===========================
const customHarness = createHarness({ chatId: '424242', token: '123:selftest-token', config: { apiBase: 'http://127.0.0.1:8081/bot' } })
const customStatus = await customHarness.state.registered.execute({ action: 'status' }, exec)
check('apiBase is normalized and reported', String(customStatus).includes('http://127.0.0.1:8081/bot'), String(customStatus).slice(0, 200))

// === identical copies are collapsed =========================================
await fsp.mkdir(path.join(workspace, 'dup1'), { recursive: true })
await fsp.mkdir(path.join(workspace, 'dup2'), { recursive: true })
await fsp.writeFile(path.join(workspace, 'dup1', 'app.apk'), 'same-bytes')
await fsp.writeFile(path.join(workspace, 'dup2', 'app.apk'), 'same-bytes')
await fsp.writeFile(path.join(workspace, 'dup2', 'other.apk'), 'different-bytes')
const dedupeBefore = uploadedNames().length
const dedupeReport = await harness.state.registered.execute({ action: 'send', files: ['dup1/app.apk', 'dup2/app.apk'] }, exec)
const dedupeUploads = uploadedNames().slice(dedupeBefore)
check('identical copies are uploaded once', dedupeUploads.length === 1, JSON.stringify(dedupeUploads))
check('the duplicate copy is not reported as a second file', /Sent 1 file/.test(String(dedupeReport)), String(dedupeReport))
const distinctBefore = uploadedNames().length
await harness.state.registered.execute({ action: 'send', files: ['dup1/app.apk', 'dup2/other.apk'] }, exec)
check('same-named files with different bytes are both uploaded', uploadedNames().length === distinctBefore + 2, JSON.stringify(uploadedNames().slice(distinctBefore)))

function fakeRequest(method, url, body) {
  const chunks = body === undefined ? [] : [Buffer.from(JSON.stringify(body))]
  return {
    method,
    url,
    async *[Symbol.asyncIterator]() {
      for (const chunk of chunks) yield chunk
    },
  }
}

/**
 * Invoke a registered web route with a fake request and response pair.
 * @param route - the registered handler route.
 * @param method - HTTP method.
 * @param url - request URL.
 * @param body - optional JSON body.
 * @returns the parsed response.
 */
async function callRoute(route, method, url, body) {
  const captured = { status: 0, text: '' }
  const res = {
    writeHead(status) { captured.status = status },
    end(text) { captured.text = text ?? '' },
  }
  await route.handler(fakeRequest(method, url, body), res)
  return { status: captured.status, json: captured.text.length > 0 ? JSON.parse(captured.text) : undefined }
}

// === per-chat settings route and delivery gating ============================
const prefsHarness = createHarness({ chatId: '424242', token: '123:selftest-token' })
const settingsRoute = prefsHarness.routes.get('/telegram-files/settings')
check('the settings route is registered', settingsRoute !== undefined)
const accountRoute = prefsHarness.routes.get('/telegram-files/account')
const testRoute = prefsHarness.routes.get('/telegram-files/test')
check('the account route is registered', accountRoute !== undefined)
check('the settings test route is registered', testRoute !== undefined)
const accountBefore = await callRoute(accountRoute, 'GET', '/telegram-files/account')
check(
  'the settings page reports the chat without exposing the token',
  accountBefore.json?.configured === true && accountBefore.json?.tokenConfigured === true && accountBefore.json?.token === undefined,
  JSON.stringify(accountBefore.json),
)
const accountSaved = await callRoute(accountRoute, 'POST', '/telegram-files/account', { token: '555:new-token', chatId: '424242' })
check(
  'the settings page saves the bot token',
  accountSaved.status === 200 && accountSaved.json?.ok === true && prefsHarness.saved.credentials.get('TELEGRAM_BOT_TOKEN') === '555:new-token',
  JSON.stringify(accountSaved.json),
)
const accountTest = await callRoute(testRoute, 'POST', '/telegram-files/test')
check('the settings page sends a test report', accountTest.status === 200 && accountTest.json?.ok === true, JSON.stringify(accountTest.json))
const prefSession = { id: 'session-prefs', title: 'Build the mobile app', header: { cwd: workspace } }
const prefEmit = (type, data, time = Date.now()) => prefsHarness.handlers.get('session/event')(prefSession, { type, data, time, seq: 1 })
const getSettings = async (session) => (await callRoute(settingsRoute, 'GET', `/telegram-files/settings?session=${session}`)).json
const postSettings = async (session, settings) => (await callRoute(settingsRoute, 'POST', '/telegram-files/settings', { session, settings })).json

const defaults = await getSettings('session-prefs')
check(
  'a new chat starts with notifications and APK delivery off',
  defaults.settings.notifications === false && defaults.settings.apk === false && defaults.settings.summary === false,
  JSON.stringify(defaults),
)
check('the route reports whether the bot is connected', defaults.configured === true)

// out of the box a chat is silent
const defaultSilenceBefore = requests.length
prefEmit('turn/start', { turn: 0 }, Date.now())
await fsp.writeFile(path.join(workspace, 'default.apk'), 'd'.repeat(48))
prefEmit('turn/end', { turn: 0, reason: { kind: 'completed' } }, Date.now())
await new Promise(resolve => setTimeout(resolve, 400))
check('an unconfigured chat sends nothing', requests.length === defaultSilenceBefore, `${requests.length - defaultSilenceBefore} call(s)`)

const stored = await postSettings('session-prefs', { notifications: true, summary: true, apk: false })
check('a posted choice is stored', stored.settings.summary === true && stored.settings.apk === false, JSON.stringify(stored))
const reread = await getSettings('session-prefs')
check('the choice survives a re-read', reread.settings.summary === true, JSON.stringify(reread))
check('another chat keeps its own defaults', (await getSettings('session-other')).settings.summary === false)

// long summary carries the assistant's closing text, apk false suppresses the upload
const longBefore = requests.length
prefEmit('turn/start', { turn: 1 }, Date.now())
prefEmit('assistant/message', {
  turn: 1,
  step: 1,
  message: { role: 'assistant', content: [{ type: 'text', text: 'The app is rebuilt and ready to install.' }] },
  stream: [],
}, Date.now())
await fsp.writeFile(path.join(workspace, 'pref.apk'), 'p'.repeat(64))
prefEmit('turn/end', { turn: 1, reason: { kind: 'completed' } }, Date.now())
try {
  await waitFor(() => requests.slice(longBefore).some(entry => entry.method === 'sendRichMessage'), 'long summary')
} catch (error) {
  failures.push(error.message)
}
await new Promise(resolve => setTimeout(resolve, 300))
const longMessage = requests.slice(longBefore).find(entry => entry.method === 'sendRichMessage')
const longText = longMessage === undefined ? '' : reportMarkdown(longMessage)
check(
  'the long summary starts with workspace and chat',
  longText.startsWith(`# ${path.basename(workspace)}\n*Build the mobile app*`),
  longText.slice(0, 120),
)
check('the long summary includes the final answer', longText.includes('## Answer') && longText.includes('rebuilt and ready'), longText.slice(0, 200))
check('apk disabled suppresses the upload', !uploadedNames().includes('pref.apk'))

// notifications off silences the chat entirely
await postSettings('session-prefs', { notifications: false })
const silentBefore = requests.length
prefEmit('turn/start', { turn: 2 }, Date.now())
await fsp.writeFile(path.join(workspace, 'pref2.apk'), 'q'.repeat(64))
prefEmit('turn/end', { turn: 2, reason: { kind: 'completed' } }, Date.now())
await new Promise(resolve => setTimeout(resolve, 400))
check('notifications off sends nothing', requests.length === silentBefore, `${requests.length - silentBefore} call(s)`)

// turning it back on restores delivery with the previous choices
await postSettings('session-prefs', { notifications: true, summary: true, apk: true })
const resumedBefore = requests.length
prefEmit('turn/start', { turn: 3 }, Date.now())
await fsp.writeFile(path.join(workspace, 'pref3.apk'), 'r'.repeat(64))
prefEmit('turn/end', { turn: 3, reason: { kind: 'completed' } }, Date.now())
try {
  await waitFor(() => uploadedNames().includes('pref3.apk'), 'resumed delivery')
  check('re-enabling notifications resumes delivery', true)
} catch (error) {
  check('re-enabling notifications resumes delivery', false, error.message)
}

const invalid = await callRoute(settingsRoute, 'GET', '/telegram-files/settings')
check('a request without a session is rejected', invalid.status === 400, String(invalid.status))

// === send now ==============================================================
const sendRoute = prefsHarness.routes.get('/telegram-files/send')
check('the send-now route is registered', sendRoute !== undefined)
prefsHarness.liveAgents.set('session-prefs', prefSession)
await postSettings('session-prefs', { notifications: true, summary: true, apk: true })

const notOpen = await callRoute(sendRoute, 'POST', '/telegram-files/send', { session: 'session-nowhere' })
check('send now refuses a chat that is not open', notOpen.status === 409 && notOpen.json.ok === false, JSON.stringify(notOpen.json))

await fsp.writeFile(path.join(workspace, 'now.apk'), 'n'.repeat(80))
await recordFiles(prefsHarness, 'session-prefs', [path.join(workspace, 'now.apk')], 101)
const uploadsBefore = uploadedNames().length
const nowBefore = requests.length
const nowResult = await callRoute(sendRoute, 'POST', '/telegram-files/send', { session: 'session-prefs' })
check('send now reports success', nowResult.status === 200 && nowResult.json.ok === true, JSON.stringify(nowResult.json))
check('send now says what it sent', /Sent .*summary/.test(String(nowResult.json.message)), String(nowResult.json.message))
const nowMessages = requests.slice(nowBefore).filter(entry => entry.method === 'sendRichMessage')
const nowText = nowMessages.length === 0 ? '' : reportMarkdown(nowMessages[0])
check('send now uses the workspace and chat header', nowText.startsWith(`# ${path.basename(workspace)}\n*Build the mobile app*`), nowText.slice(0, 120))
check('send now attaches the matching APK', uploadedNames().slice(uploadsBefore).includes('now.apk'), JSON.stringify(uploadedNames().slice(uploadsBefore)))

const uploadsAfterFirst = uploadedNames().length
const nowAgain = await callRoute(sendRoute, 'POST', '/telegram-files/send', { session: 'session-prefs' })
check(
  'a second send now does not re-upload the same file',
  uploadedNames().slice(uploadsAfterFirst).every(name => name !== 'now.apk'),
  JSON.stringify(uploadedNames().slice(uploadsAfterFirst)),
)
check('the second send now still reports success', nowAgain.json.ok === true, JSON.stringify(nowAgain.json))

// send now ignores the master switch, which is the point of a manual push
await postSettings('session-prefs', { notifications: false })
const manual = await callRoute(sendRoute, 'POST', '/telegram-files/send', { session: 'session-prefs' })
check('send now works with notifications switched off', manual.status === 200 && manual.json.ok === true, JSON.stringify(manual.json))

// === send now reaches a build older than the old time window ================
const staleHarness = createHarness({ chatId: '424242', token: '123:selftest-token', config: { fileTypes: ['stale'] } })
staleHarness.liveAgents.set('session-prefs', prefSession)
const staleRoute = staleHarness.routes.get('/telegram-files/send')
const staleFile = path.join(workspace, 'demo-app.stale')
await fsp.writeFile(staleFile, 's'.repeat(64))
const longAgo = new Date(Date.now() - 48 * 60 * 60_000)
await fsp.utimes(staleFile, longAgo, longAgo)
await recordFiles(staleHarness, 'session-prefs', [staleFile], 102)
const staleBefore = uploadedNames().length
const staleResult = await callRoute(staleRoute, 'POST', '/telegram-files/send', { session: 'session-prefs' })
check(
  'send now reaches a build from two days ago',
  uploadedNames().slice(staleBefore).includes('demo-app.stale'),
  JSON.stringify(uploadedNames().slice(staleBefore)),
)
check('the old build is reported as sent', staleResult.json.ok === true, JSON.stringify(staleResult.json))

// === a shell-built artifact is attributed by its round window ==============
// Build outputs never appear in `workspace/changes`; the chat's turn span covers them.
await fsp.writeFile(path.join(workspace, 'shell-built.apk'), 'b'.repeat(48))
const windowStart = Date.now()
prefEmit('turn/start', { turn: 9 }, windowStart)
await new Promise(resolve => setTimeout(resolve, 60))
const builtAt = new Date(windowStart + 20)
await fsp.utimes(path.join(workspace, 'shell-built.apk'), builtAt, builtAt)
prefEmit('turn/end', { turn: 9, reason: { kind: 'completed' } }, Date.now())
await new Promise(resolve => setTimeout(resolve, 400))
const shellBefore = uploadedNames().length
const shellResult = await callRoute(sendRoute, 'POST', '/telegram-files/send', { session: 'session-prefs' })
check(
  'send now attributes a shell-built file by its round window',
  uploadedNames().slice(shellBefore).includes('shell-built.apk'),
  JSON.stringify(uploadedNames().slice(shellBefore)),
)
check('the shell-built file is reported as sent', shellResult.json.ok === true, JSON.stringify(shellResult.json))

// a file that belongs to another chat is never offered by send now
await fsp.writeFile(path.join(workspace, 'other-chat-build.stale'), 'o'.repeat(64))
const foreignBefore = uploadedNames().length
await callRoute(staleRoute, 'POST', '/telegram-files/send', { session: 'session-prefs' })
check(
  'send now ignores a file another chat produced',
  !uploadedNames().slice(foreignBefore).includes('other-chat-build.stale'),
  JSON.stringify(uploadedNames().slice(foreignBefore)),
)

// === markdown → Telegram HTML ==============================================
const md = (text) => toTelegramHtml(text).html
check('bold converts', md('**bold**') === '<b>bold</b>', md('**bold**'))
check('italic converts', md('*italic*') === '<i>italic</i>', md('*italic*'))
check('strikethrough converts', md('~~gone~~') === '<s>gone</s>', md('~~gone~~'))
check('a heading becomes bold', md('# Title') === '<b>Title</b>', md('# Title'))
check('inline code stays verbatim and escaped', md('`a < b & c`') === '<code>a &lt; b &amp; c</code>', md('`a < b & c`'))
check(
  'a fenced block keeps its language',
  md('```python\nprint(1)\n```') === '<pre><code class="language-python">print(1)</code></pre>',
  md('```python\nprint(1)\n```'),
)
check('links convert', md('[docs](https://example.com)') === '<a href="https://example.com">docs</a>', md('[docs](https://example.com)'))
check('quotes convert', md('> quoted') === '<blockquote>quoted</blockquote>', md('> quoted'))
check('bullets convert', md('- one\n- two') === '• one\n• two', md('- one\n- two'))
check('raw html is escaped', md('<script>x</script>') === '&lt;script&gt;x&lt;/script&gt;', md('<script>x</script>'))
check('stripHtml recovers readable text', stripHtml(md('**a** `b`')) === 'a b', stripHtml(md('**a** `b`')))

const truncatedBlocks = toTelegramHtml(Array.from({ length: 400 }, () => '**line**').join('\n'), { limit: 300 })
check('a long report respects the limit', truncatedBlocks.html.length <= 300, String(truncatedBlocks.html.length))
check(
  'a long report keeps its tags balanced',
  (truncatedBlocks.html.match(/<b>/g) ?? []).length === (truncatedBlocks.html.match(/<\/b>/g) ?? []).length,
)
check('a long report is marked truncated', truncatedBlocks.truncated === true)

const oversizedLine = toTelegramHtml('**bold** '.repeat(400), { limit: 200 })
check('an oversized single line stays within the limit', oversizedLine.html.length <= 200, String(oversizedLine.html.length))
check(
  'an oversized single line carries no open tag',
  (oversizedLine.html.match(/<b>/g) ?? []).length === (oversizedLine.html.match(/<\/b>/g) ?? []).length,
)

// === markup rejection falls back to plain text =============================
mode = 'entity-error'
const fallbackBefore = requests.length
const fallbackReport = await harness.state.registered.execute({ action: 'test' }, exec)
const fallbackCalls = requests.slice(fallbackBefore)
check('a rejected report degrades rich → flat → plain', fallbackCalls.length === 3, `${fallbackCalls.length} call(s)`)
if (fallbackCalls.length === 3) {
  const rich = JSON.parse(fallbackCalls[0].body)
  const flat = JSON.parse(fallbackCalls[1].body)
  const plain = JSON.parse(fallbackCalls[2].body)
  check('the first attempt is a rich message', rich.rich_message !== undefined, JSON.stringify(Object.keys(rich)))
  check('the second attempt is flat HTML', flat.parse_mode === 'HTML', String(flat.parse_mode))
  check('the last attempt drops parse_mode', plain.parse_mode === undefined, String(plain.parse_mode))
}
check('the plain-text retry still reports success', /plain-text version was sent/i.test(String(fallbackReport)), String(fallbackReport))
mode = 'success'

// === a report without files keeps quiet about files ========================
const noFilesReport = buildReport({ root: workspace, chat: 'Build the mobile app', turn: 2, files: [], answer: undefined, found: 0 })
const answeredReport = buildReport({ root: workspace, chat: 'Build the mobile app', turn: 2, files: [], answer: 'All done.', found: 0 })
check('a report without files never says "no files"', !/no files/i.test(noFilesReport), noFilesReport)
check(
  'a report without files keeps the header and the round',
  noFilesReport.startsWith(`# ${path.basename(workspace)}`) && noFilesReport.includes('**Task finished**'),
  noFilesReport,
)
check('a report without files has no file section', !/Files\b/i.test(answeredReport) && !/no files/i.test(answeredReport), answeredReport)
check('a report without files still carries the answer', answeredReport.includes('## Answer') && answeredReport.includes('All done.'), answeredReport)

// === tables ================================================================
const tableAnswer = '| Metric | Value |\n|:-------|------:|\n| Speed  | 42 ms |\n| Status | ready |'
const tableReport = buildReport({ root: workspace, chat: 'Chat', turn: 1, files: [], answer: tableAnswer, found: 0 })
check('a table in the answer stays a Markdown table', tableReport.includes('| Metric | Value |'), tableReport.slice(-120))
const tableFallback = toTelegramHtml(tableReport, { limit: 3000 }).html
check('the flat fallback turns a table into monospace', tableFallback.includes('<pre>| Metric | Value |'), tableFallback.slice(-160))
check('the flat fallback keeps the rows inside one block', (tableFallback.match(/<pre>/g) ?? []).length === 1, tableFallback.slice(-160))

// === app version in the app's own message ==================================
const versionRoot = path.join(workspace, 'version-proj')
await fsp.mkdir(path.join(versionRoot, 'app', 'build', 'outputs'), { recursive: true })
await fsp.writeFile(path.join(versionRoot, 'pubspec.yaml'), 'name: demo\nversion: 1.4.2+9\n')
const versionApk = path.join(versionRoot, 'app', 'build', 'outputs', 'app-release.apk')
await fsp.writeFile(versionApk, 'v'.repeat(40))
check('a version in the file name is used', (await resolveAppVersion(path.join(workspace, 'Demo-0.9.1.apk'), workspace)) === '0.9.1')
check('a pubspec version is used next to the build', (await resolveAppVersion(versionApk, workspace)) === '1.4.2')

const gradleRoot = path.join(workspace, 'gradle-proj')
await fsp.mkdir(path.join(gradleRoot, 'app'), { recursive: true })
await fsp.writeFile(path.join(gradleRoot, 'app', 'build.gradle'), 'android {\n  defaultConfig {\n    versionName "2.7.0"\n  }\n}\n')
const gradleApk = path.join(gradleRoot, 'app', 'app-release.apk')
await fsp.writeFile(gradleApk, 'g'.repeat(40))
check('a Gradle versionName is used', (await resolveAppVersion(gradleApk, workspace)) === '2.7.0')

const bareApk = path.join(workspace, 'bare.apk')
await fsp.writeFile(bareApk, 'b'.repeat(40))
check('no manifest and no name version yields nothing', (await resolveAppVersion(bareApk, path.join(workspace, 'version-proj'))) === undefined)

// the caption of the app's own message carries it
await fsp.writeFile(path.join(workspace, 'Demo-3.1.4.apk'), 'c'.repeat(40))
const captionBefore = requests.length
await harness.state.registered.execute({ action: 'send', files: ['Demo-3.1.4.apk'] }, exec)
const captionEntry = requests.slice(captionBefore).find(entry => entry.method === 'sendDocument')
const captionText = captionEntry === undefined ? '' : String(captionEntry.body.get('caption'))
check('the app message names the version', captionText.includes('version 3.1.4'), captionText)

// === images from the reply =================================================
await fsp.mkdir(path.join(workspace, 'images'), { recursive: true })
await fsp.writeFile(path.join(workspace, 'images', 'shot.png'), 'p'.repeat(32))
await postSettings('session-prefs', { notifications: true, summary: false, apk: false, images: true })
const photoBefore = requests.length
prefEmit('turn/start', { turn: 11 }, Date.now())
prefEmit('tool/result', {
  turn: 11,
  step: 1,
  message: {
    role: 'tool',
    content: [{
      type: 'image',
      attachment: { attachmentId: 'img-1', mediaType: 'image/png', bytes: 32, width: 320, height: 640, name: 'shot.png' },
    }],
  },
}, Date.now())
prefEmit('turn/end', { turn: 11, reason: { kind: 'completed' } }, Date.now())
try {
  await waitFor(() => requests.slice(photoBefore).some(entry => entry.method === 'sendPhoto'), 'photo upload')
} catch (error) {
  failures.push(error.message)
}
const photoEntry = requests.slice(photoBefore).find(entry => entry.method === 'sendPhoto')
check('an image in the reply is attached as a photo', photoEntry !== undefined)
if (photoEntry !== undefined) {
  const photo = photoEntry.body.get('photo')
  check('the photo keeps its name', photo?.name === 'shot.png', String(photo?.name))
  check('the photo caption names the chat', String(photoEntry.body.get('caption')).includes('Build the mobile app'))
}
await postSettings('session-prefs', { images: false })
const noPhotoBefore = requests.length
prefEmit('turn/start', { turn: 12 }, Date.now())
prefEmit('tool/result', {
  turn: 12,
  step: 1,
  message: {
    role: 'tool',
    content: [{
      type: 'image',
      attachment: { attachmentId: 'img-2', mediaType: 'image/png', bytes: 32, width: 320, height: 640, name: 'shot.png' },
    }],
  },
}, Date.now())
prefEmit('turn/end', { turn: 12, reason: { kind: 'completed' } }, Date.now())
await new Promise(resolve => setTimeout(resolve, 400))
check('images stay home when the switch is off', !requests.slice(noPhotoBefore).some(entry => entry.method === 'sendPhoto'))

// === send now recovers the last round from the log after a restart =========
const loggedSession = {
  id: 'session-log',
  title: 'Example chat',
  header: { cwd: workspace },
  snapshotEvents: () => [
    { type: 'turn/start', seq: 1, time: Date.now() - 60_000, data: { turn: 1 } },
    {
      type: 'assistant/message',
      seq: 2,
      time: Date.now() - 50_000,
      data: { message: { content: [{ type: 'text', text: 'Here is the example app screen.' }] } },
    },
    {
      type: 'tool/result',
      seq: 3,
      time: Date.now() - 40_000,
      data: { message: { content: [{ type: 'image', attachment: { attachmentId: 'img-log', mediaType: 'image/png', bytes: 32, width: 320, height: 640, name: 'shot.png' } }] } },
    },
    { type: 'turn/end', seq: 4, time: Date.now() - 30_000, data: { turn: 1, reason: { kind: 'completed' } } },
  ],
}
// A brand-new instance knows nothing in memory: this is the post-reload case.
const restartHarness = createHarness({ chatId: '424242', token: '123:selftest-token' })
restartHarness.liveAgents.set('session-log', loggedSession)
await postSettings('session-log', { notifications: true, summary: true, apk: false, images: true })
const restartRoute = restartHarness.routes.get('/telegram-files/send')
const restartBefore = requests.length
const restartResult = await callRoute(restartRoute, 'POST', '/telegram-files/send', { session: 'session-log' })
const restartCalls = requests.slice(restartBefore)
check('send now reports the images it recovered', /image/i.test(String(restartResult.json.message)), JSON.stringify(restartResult.json))
check(
  'send now finds the image in the session log',
  restartCalls.some(entry => entry.method === 'sendPhoto'),
  JSON.stringify(restartCalls.map(entry => entry.method)),
)
const restartReport = restartCalls.find(entry => entry.method === 'sendRichMessage')
check(
  'the recovered summary carries the old answer',
  restartReport !== undefined && reportMarkdown(restartReport).includes('example app screen'),
  restartReport === undefined ? 'no report' : reportMarkdown(restartReport).slice(-160),
)

await fsp.rm(workspace, { recursive: true, force: true })
console.log('')
if (failures.length > 0) {
  console.log(`${failures.length} check(s) failed:`)
  for (const failure of failures) console.log(` - ${failure}`)
  process.exitCode = 1
} else {
  console.log('all checks passed')
}
