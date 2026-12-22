/** Credential and configuration persistence for the Telegram files bundle. */
import { withRetry } from './telegram.js'

const TOKEN_ENV_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/

/**
 * Reject a token variable name the credential store cannot address.
 * @param tokenEnv - configured variable name.
 * @returns the validated name.
 */
export function assertTokenEnv(tokenEnv) {
  if (!TOKEN_ENV_PATTERN.test(tokenEnv)) {
    throw new Error(`tokenEnv "${tokenEnv}" is not a valid credential key; use letters, digits, and underscores, starting with a letter or underscore.`)
  }
  return tokenEnv
}

/**
 * Read the bot token from the credential store, a `.env` file, or the launch environment.
 * @param ctx - plugin context.
 * @param tokenEnv - credential key holding the token.
 * @returns the token, or undefined when none is configured.
 */
export async function resolveToken(ctx, tokenEnv) {
  try {
    const credentials = typeof ctx.get === 'function' ? ctx.get('credentials') : undefined
    if (credentials && typeof credentials.resolve === 'function') {
      const hit = await credentials.resolve(tokenEnv)
      if (hit && typeof hit.value === 'string' && hit.value.length > 0) return hit.value
    }
  } catch {
    // Fall through to the process environment.
  }
  const fromEnvironment = process.env[tokenEnv]
  return typeof fromEnvironment === 'string' && fromEnvironment.trim().length > 0
    ? fromEnvironment.trim()
    : undefined
}

/**
 * Whether the token exists, and where it comes from, without revealing it.
 * @param ctx - plugin context.
 * @param tokenEnv - credential key holding the token.
 * @returns a describe-shaped record.
 */
export async function describeToken(ctx, tokenEnv) {
  try {
    const credentials = typeof ctx.get === 'function' ? ctx.get('credentials') : undefined
    if (credentials && typeof credentials.describe === 'function') {
      const info = await credentials.describe(tokenEnv)
      if (info && typeof info === 'object') return info
    }
  } catch {
    // Fall through to the process environment.
  }
  const configured = (process.env[tokenEnv] ?? '').length > 0
  return { configured, source: configured ? 'process environment' : undefined, writable: false }
}

/**
 * Store the bot token in the harness credential store.
 * @param ctx - plugin context.
 * @param tokenEnv - credential key holding the token.
 * @param token - the bot token.
 * @returns whether the value was persisted.
 */
export async function storeToken(ctx, tokenEnv, token) {
  const credentials = typeof ctx.get === 'function' ? ctx.get('credentials') : undefined
  if (!credentials || typeof credentials.set !== 'function') return false
  await credentials.set(tokenEnv, token)
  return true
}

/**
 * Persist the target chat id into this plugin row's configuration.
 * @param ctx - plugin context.
 * @param chatId - the chat id to save.
 * @returns whether the value was written to the profile configuration.
 */
export async function saveChatId(ctx, chatId) {
  const entry = ctx.fiber?.entry
  const editor = typeof ctx.get === 'function' ? ctx.get('configEditor') : undefined
  if (entry === undefined || !editor || typeof editor.edit !== 'function') return false
  await editor.edit(entry, current => ({ ...(current ?? {}), chatId }))
  return true
}

/**
 * Find the chat that most recently talked to the bot.
 * @param client - Bot API client.
 * @param token - bot token.
 * @returns the chat, or undefined when no update carried one.
 */
async function findLatestChat(client, token) {
  let updates
  try {
    updates = await client.getUpdates(token)
  } catch {
    return undefined
  }
  if (!Array.isArray(updates)) return undefined
  for (let index = updates.length - 1; index >= 0; index -= 1) {
    const update = updates[index]
    const chat = update?.message?.chat
      ?? update?.edited_message?.chat
      ?? update?.channel_post?.chat
      ?? update?.my_chat_member?.chat
      ?? update?.callback_query?.message?.chat
    if (chat && chat.id !== undefined) {
      const title = typeof chat.title === 'string' && chat.title.length > 0
        ? chat.title
        : [chat.first_name, chat.last_name].filter(part => typeof part === 'string' && part.length > 0).join(' ')
      return { id: String(chat.id), title: title.length > 0 ? title : String(chat.id) }
    }
  }
  return undefined
}

/**
 * Save the bot token and chat id from the Settings page.
 *
 * Unlike {@link runSetup}, this stores the token as soon as it is verified even
 * when no chat has talked to the bot yet, so the Settings form does not lose the
 * token while the user presses Start in Telegram.
 * @param options - context, configuration, logger, Bot API client, target store, and form values.
 * @returns a structured result for the Settings page.
 */
export async function saveAccount(options) {
  const { ctx, config, log, client, target, token: suppliedToken, chatId: suppliedChatId } = options
  const tokenEnv = assertTokenEnv(config.tokenEnv)
  const supplied = typeof suppliedToken === 'string' ? suppliedToken.trim() : ''
  const token = supplied.length > 0 ? supplied : await resolveToken(ctx, tokenEnv)
  if (token === undefined) {
    return { ok: false, message: 'Enter a bot token from @BotFather.', tokenConfigured: false, chatId: config.chatId }
  }

  let me
  try {
    me = await withRetry(() => client.getMe(token), { attempts: 2 })
  } catch (error) {
    return {
      ok: false,
      message: `The token could not be verified (${error instanceof Error ? error.message : String(error)}). Check that it was copied completely from @BotFather.`,
      tokenConfigured: false,
      chatId: config.chatId,
    }
  }
  const username = typeof me?.username === 'string' ? me.username : undefined

  const notes = []
  if (supplied.length > 0) {
    try {
      const stored = await storeToken(ctx, tokenEnv, token)
      if (!stored) {
        return {
          ok: false,
          message: 'No credential store is available, so the token could not be saved.',
          tokenConfigured: false,
          chatId: config.chatId,
        }
      }
      notes.push('Token saved in the harness credential store.')
    } catch (error) {
      return {
        ok: false,
        message: `The token could not be saved (${error instanceof Error ? error.message : String(error)}).`,
        tokenConfigured: false,
        chatId: config.chatId,
      }
    }
  } else {
    notes.push('Token already configured.')
  }

  const targetState = target !== undefined ? await target.read() : { chatId: '' }
  let chatId = typeof suppliedChatId === 'string' ? suppliedChatId.trim() : ''
  let detected = false
  if (chatId.length === 0) chatId = config.chatId || targetState.chatId || ''
  if (chatId.length === 0) {
    const chat = await findLatestChat(client, token)
    if (chat !== undefined) {
      chatId = chat.id
      detected = true
    }
  }
  if (chatId.length === 0) {
    const link = username === undefined ? 'the bot' : `https://t.me/${username}`
    return {
      ok: true,
      message: `Bot ${username === undefined ? '' : `@${username} `}verified and token saved. Open ${link}, press Start, then save again (or enter the chat id).`.replace(/\s+/g, ' ').trim(),
      tokenConfigured: true,
      chatId: '',
      botUsername: username,
    }
  }

  let confirmationNote = 'The confirmation message was sent.'
  try {
    await withRetry(() => client.sendMessage(token, {
      chatId,
      text: 'DeepSeek Harness connected. Finished tasks will deliver their files to this chat.',
      threadId: config.messageThreadId,
    }), { attempts: 2 })
  } catch (error) {
    confirmationNote = `The confirmation message failed (${error instanceof Error ? error.message : String(error)}), so the chat id is probably wrong.`
  }

  if (detected) notes.push(`Chat ${chatId} was detected from the bot's recent updates.`)
  if (target !== undefined) {
    try {
      await target.write({ chatId })
      notes.push('Chat id saved in the plugin state.')
    } catch (error) {
      notes.push(`Chat id could not be stored locally (${error instanceof Error ? error.message : String(error)}).`)
    }
  }
  if (chatId !== config.chatId) {
    try {
      const saved = await saveChatId(ctx, chatId)
      notes.push(saved
        ? 'Chat id saved to the plugin configuration.'
        : 'Chat id could not be saved to the plugin configuration.')
    } catch (error) {
      notes.push(`Chat id could not be saved (${error instanceof Error ? error.message : String(error)}); set chatId in the plugin configuration.`)
    }
  }
  // Keep this running instance usable immediately, even before any reload.
  config.chatId = chatId

  log.info(`settings verified bot ${username ?? 'unknown'} for chat ${chatId}`)
  return {
    ok: true,
    message: [`Bot ${username === undefined ? 'verified' : `@${username} verified`} for chat ${chatId}.`, confirmationNote, ...notes].join(' '),
    tokenConfigured: true,
    chatId,
    botUsername: username,
  }
}

/**
 * Verify a bot token and chat, store both, and confirm delivery in the chat.
 * @param options - context, configuration, logger, and raw tool arguments.
 * @returns a model-facing report of what was verified and saved.
 */
export async function runSetup(options) {
  const { ctx, config, log, client, target, token: suppliedToken, chatId: suppliedChatId } = options
  const tokenEnv = assertTokenEnv(config.tokenEnv)
  const token = typeof suppliedToken === 'string' && suppliedToken.trim().length > 0
    ? suppliedToken.trim()
    : await resolveToken(ctx, tokenEnv)
  if (token === undefined) {
    return [
      `No bot token found for ${tokenEnv}.`,
      'Create a bot with @BotFather in Telegram, copy the token, then call setup again with it.',
    ].join(' ')
  }

  let me
  try {
    me = await withRetry(() => client.getMe(token), { attempts: 2 })
  } catch (error) {
    return `The token could not be verified (${error instanceof Error ? error.message : String(error)}). Check that it was copied completely from @BotFather.`
  }
  const username = typeof me?.username === 'string' ? me.username : undefined

  let chatId = typeof suppliedChatId === 'string' ? suppliedChatId.trim() : ''
  let detected = false
  if (chatId.length === 0) chatId = config.chatId
  if (chatId.length === 0) {
    const chat = await findLatestChat(client, token)
    if (chat !== undefined) {
      chatId = chat.id
      detected = true
    }
  }
  if (chatId.length === 0) {
    const link = username === undefined ? 'the bot' : `https://t.me/${username}`
    return `The bot ${username === undefined ? '' : `@${username} `}is reachable, but no chat has talked to it yet. Open ${link}, press Start (or send any message), then run setup again.`.replace(/\s+/g, ' ').trim()
  }

  let confirmationNote = 'The confirmation message was sent.'
  try {
    await withRetry(() => client.sendMessage(token, {
      chatId,
      text: 'DeepSeek Harness connected. Finished tasks will deliver their files to this chat.',
      threadId: config.messageThreadId,
    }), { attempts: 2 })
  } catch (error) {
    confirmationNote = `The confirmation message failed (${error instanceof Error ? error.message : String(error)}), so the chat id is probably wrong.`
  }

  const notes = []
  if (typeof suppliedToken === 'string' && suppliedToken.trim().length > 0) {
    try {
      const stored = await storeToken(ctx, tokenEnv, token.trim())
      notes.push(stored
        ? `Token saved as ${tokenEnv} in the credential store.`
        : `No credential store is available, so the token was not saved; set ${tokenEnv} in your environment instead.`)
    } catch (error) {
      notes.push(`The token could not be saved (${error instanceof Error ? error.message : String(error)}).`)
    }
  } else {
    notes.push(`${tokenEnv} is already configured.`)
  }

  if (detected) notes.push(`Chat ${chatId} was detected from the bot's recent updates.`)
  // The plugin's own state is the durable copy: a profile patch can be rewritten
  // by installing unrelated plugins, and this plugin must not disconnect then.
  if (target !== undefined) {
    try {
      await target.write({ chatId })
      notes.push(`Chat id ${chatId} is stored in the plugin's own state.`)
    } catch (error) {
      notes.push(`Chat id ${chatId} could not be stored locally (${error instanceof Error ? error.message : String(error)}).`)
    }
  }
  if (chatId !== config.chatId) {
    try {
      const saved = await saveChatId(ctx, chatId)
      notes.push(saved
        ? `Chat id ${chatId} saved to this plugin's configuration. The plugin reloads to apply it.`
        : `Chat id ${chatId} could not be saved automatically; set chatId in the plugin configuration.`)
    } catch (error) {
      notes.push(`Chat id ${chatId} could not be saved (${error instanceof Error ? error.message : String(error)}); set chatId in the plugin configuration.`)
    }
  } else {
    notes.push(`Chat id ${chatId} is unchanged.`)
  }

  log.info(`setup verified bot ${username ?? 'unknown'} for chat ${chatId}`)
  return [`Bot ${username === undefined ? 'verified' : `@${username} verified`} for chat ${chatId}.`, confirmationNote, ...notes].join(' ')
}
