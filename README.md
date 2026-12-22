# Telegram notifications for DeepSeek Harness

Deliver a finished DeepSeek Harness task to Telegram: a formatted summary, APK build outputs, and screenshots or other images from the reply. Each chat decides for itself from a small dropdown in the composer.

- **Per-chat controls**: enable notifications, send the round summary, send APKs, attach images, and a manual **Send now**.
- **Safe defaults**: every switch starts off in a new chat. Turn notifications on only where you want them.
- **Rich reports**: the workspace is a heading, the chat an italic line, and Markdown tables render as real tables in Telegram.
- **Per-chat files**: automatic delivery and **Send now** only consider files produced by that chat, so a shared workspace does not leak another chat's build.
- **APK versions** appear in each app's own message when they can be found in the file name or project manifest.
- **Images from the reply** (including screenshots read by the assistant) are sent as inline photos.
- **Large files** over Telegram's 50 MB bot limit are split into ordered parts, with a rebuild command in the message.
- **No receiver**: the plugin only sends to Telegram. It does not read Telegram messages or accept commands from the bot.

## Requirements

- A DeepSeek Harness installation with the Web UI and plugin manager (the plugin targets the DSH 0.2.x plugin APIs).
- Outbound HTTPS to `https://api.telegram.org`.
- A Telegram bot token and the numeric id of the chat that should receive notifications.
- A Telegram client that supports rich messages for headings and tables; older clients may render a simpler version.

No dependencies and no build step: the package is plain ESM.

## Install

The repository is `dsh-telegram-notifications`; the package name is `dsh-telegram-files`.

### From GitHub

1. Open **Plugins** in the DeepSeek Harness sidebar.
2. Choose **Add plugin** and paste:

   ```
   https://github.com/grovergol/dsh-telegram-notifications
   ```

   You can also open the arrow beside **Add plugin** and choose **Install a third-party plugin**.
3. Select **Install**, then enable **Telegram notifications** if it is not already on.
4. Reload the DeepSeek Harness page if the new controls do not appear immediately.

You can ask the assistant instead:

> Install the plugin bundle from https://github.com/grovergol/dsh-telegram-notifications

The CLI equivalent is:

```sh
dsh plugin --profile <profile> add github:grovergol/dsh-telegram-notifications
```

### From a local checkout

Clone the repository, then install the absolute folder path from **Plugins → Add plugin**, or ask the assistant to install the local bundle directory. This is also the path to use while developing; no package build is needed.

## Set up Telegram

1. Open **@BotFather** in Telegram, send `/newbot`, choose a name and username, and copy the token it returns.
2. Open the new bot's chat and press **Start** (or send any message). A bot cannot message you until you start the chat.
3. Ask the assistant:

   > Set up Telegram delivery for my bot: `<your-bot-token>`

   The assistant calls the `telegram` tool with `action: "setup"`. It verifies the token with `getMe`, finds the most recent chat from the bot's updates, sends a confirmation message, stores the token, and stores the chat id.
4. Alternatively call the tool directly with `action: "setup"` and the token (and `chatId` if needed). The token is stored in the harness credential store; see **Privacy and security** below.
5. Ask *"telegram status"* or use `telegram` with `action: "status"` to check the chat id, token presence, allowed types, and limits.

Telegram keeps `getUpdates` results for about 24 hours. If your `/start` is older than that, detection finds no chat; pass `chatId` explicitly. You can find your numeric chat id by sending `/start` to `@userinfobot`.

To use a group or topic, add the bot to the group, send a message there, and re-run setup or pass the group's negative chat id. Set `messageThreadId` in the plugin configuration for a forum topic.

## Using the per-chat button

In the Web UI, each chat has a paper-plane button in the composer's left tool row. It opens a menu with four switches and one action:

![Telegram per-chat menu in the chat composer](docs/telegram-menu.png)

| Control | What it does |
| --- | --- |
| **Enable notifications** | Master switch. Off means this chat sends nothing automatically. |
| **Send summary** | Sends the round summary and the assistant's closing answer after a completed round. |
| **Send APK** | Uploads matching build outputs (`.apk`, `.aab`, `.xapk` by default). |
| **Attach images** | Sends images from the round's tool results and assistant message as inline photos. |
| **Send now** | Pushes this chat's notification immediately. It ignores the master switch but still respects the summary, APK, and image switches. |

A new chat starts with all switches off. Settings are applied to the next completed turn; **Send now** uses them immediately.

**Every notification starts with the workspace and then the chat name**, so you can tell where it came from:

```
my-workspace · My chat
Task finished · turn 4

Files (1)
• app-release.apk · 12.4 MB · version 1.4.2

Answer
The build is ready to install.
```

### Settings dialog

Open **Settings** from the sidebar and choose **Telegram**. The page is also available with the paper-plane icon in the Settings navigation.

- Paste your bot token from **@BotFather** and press **Save**. The token is saved directly in the harness credential store; it is never written to a file you have to edit.
- The **Chat id** field is optional. Leave it empty and the plugin detects the most recent chat that messaged the bot. You can also enter a numeric id (negative for a group).
- If no chat has talked to the bot yet, the token is saved and the page tells you to press **Start** in the bot chat, then save again.
- **Send test report** sends a formatted sample, including a table, to the configured chat.
- Saving replaces the stored token if you enter a new one. After saving, the page reports the connected chat and bot username.
- The existing chat id is shown in the field; changing it stores the new target in the plugin state and profile configuration.

This is the no-file-editing alternative to asking the assistant to set up Telegram.

### Send now

**Send now** is a manual push for a live chat. It reads the chat's last round from the session log, so it works after a plugin reload:

- the summary uses the last round's assistant answer;
- images use the image blocks in that round's tool results and assistant message;
- files come from this chat's own artifact record and its own turn windows — no files from other chats in the same workspace, and no time window that would hide an older build.

A second click does not re-upload the same file. The menu reports what happened, for example `Sent the summary and 1 file.` or `Sent the summary and 1 image.`

### Images

With **Attach images** on, the plugin watches each round for `image` blocks in tool results and in the assistant's final message — screenshots from `read_image`, browser captures, and other images the reply contains. They are deduplicated, limited to `maxImages` (6 by default), and sent as inline photos after the files. Each photo caption contains the workspace, chat, and image name. If Telegram rejects a photo (too large or an unsupported format), it is sent as a plain document instead.

Images attached to *your own* message are not re-sent.

### Summary formatting

Reports use Telegram **rich messages** (`sendRichMessage`) with Markdown. Headings, lists, quotes, links, and Markdown tables render as real structures; answers can be up to 12,000 characters. If the Bot API server refuses rich messages, the report falls back to flat HTML (`sendMessage`) and finally to plain text. In the flat form a table becomes a monospace block.

### App version

Each app's own message includes its version when it can be found:

- from the file name, such as `my-app-1.2.3.apk` → `1.2.3`;
- otherwise from the project manifest above the build: `pubspec.yaml` (`version:`), Gradle `versionName`, `package.json`, or `AndroidManifest.xml`.

APKs are not parsed as binaries. If no version is found, the caption omits it.

## Large files

The cloud Bot API accepts documents up to **50 MB** per message. The plugin splits larger files at `maxFileBytes` (49 MB) into parts of `splitPartBytes` (45 MB) and uploads every part, followed by a message with a rebuild command:

```sh
cat my-app-1.2.3.apk.part* > my-app-1.2.3.apk
```

Run that in Termux on the phone (install `coreutils` first if needed) or on a computer, then install the rebuilt file. The parts are byte-identical chunks. This is not a one-tap install for files over the limit.

Two alternatives avoid splitting:

- **Local Bot API server**: run the official `telegram-bot-api --local` (built from source or from a Docker image). It accepts uploads up to 2 GB. Set `apiBase` to `http://127.0.0.1:8081` in the plugin configuration. You need an `api_id` and `api_hash` from <https://my.telegram.org>.
- **Per-ABI APKs**: rebuild with ABI splits (`splits { abi { ... } }` in Gradle, or an `.aab` with `bundletool`). A universal APK often shrinks below the limit when split by architecture.

Set `splitOversizeFiles: false` to skip oversized files instead.

## Configuration

Configuration is the plugin row in the profile's `cordis.patch.yml`:

```yaml
- id: telegram-files
  name: dsh-telegram-files
  config:
    chatId: "123456789"
    fileTypes: [apk, aab, xapk]
    maxFileBytes: 49000000
    workspaces:
      - /path/to/your/workspace
```

Most users do not need to edit this: the setup flow stores the chat id, and the per-chat switches control delivery.

| Field | Default | Meaning |
| --- | --- | --- |
| `enabled` | `true` | Master switch for the plugin's automatic work. `false` stops automatic delivery; the tool still works. |
| `chatId` | `""` | Target chat id. Stored by `setup`; also kept in `$DSH_HOME/telegram-files/target.json`. |
| `tokenEnv` | `TELEGRAM_BOT_TOKEN` | Credential key and environment variable name for the bot token. |
| `fileTypes` | `[apk, aab, xapk]` | Extensions considered for APK/image/file delivery. `*` means every extension. Explicit `send` bypasses this list. |
| `onlyCompleted` | `true` | Only report completed turns. `false` also reports aborted, failed, and interrupted turns. |
| `defaultNotifications` | `false` | Initial notifications switch for a chat with no stored choice. |
| `defaultSummary` | `false` | Initial summary switch for an unconfigured chat. The older `sendSummary` boolean is accepted as a fallback. |
| `defaultApk` | `false` | Initial APK switch for an unconfigured chat. |
| `defaultImages` | `false` | Initial image switch for an unconfigured chat. |
| `maxImages` | `6` | Images attached per round. |
| `includeSubagents` | `false` | Also report subagent sessions. Leave off: the parent turn already covers their files. |
| `allowSensitive` | `false` | Permit `.env`, keys, keystores, and similar names. Only enable deliberately. |
| `dryRun` | `false` | Log what would be sent instead of uploading. |
| `maxFiles` | `10` | Files uploaded per turn; the rest are counted in the summary. |
| `maxFileBytes` | `49000000` | Largest file uploaded whole. Larger files are split, or skipped when `splitOversizeFiles` is false. |
| `splitOversizeFiles` | `true` | Split files above `maxFileBytes` into numbered parts. |
| `splitPartBytes` | `45000000` | Bytes per part; keep it under Telegram's 50 MB bot upload limit. |
| `apiBase` | `https://api.telegram.org` | Bot API root. Point at a local Bot API server to raise the upload limit. |
| `maxDepth` | `14` | Directory levels walked from a workspace root. |
| `maxScannedEntries` | `60000` | Directory entries examined before a scan stops. |
| `fallbackWindowMs` | `1800000` | Window used when the plugin never saw a turn's start event. |
| `workspaces` | `[]` | If set, only sessions inside these directories are reported. |
| `excludeDirectories` | `[]` | Extra directory names to skip on top of the built-in cache and VCS list. |
| `messageThreadId` | `0` | Forum topic id for group chats with topics. |

Built-in skipped directories include `.git`, `.hg`, `.svn`, `.idea`, `.vscode`, `node_modules`, `.gradle`, `.dart_tool`, `.venv`, `__pycache__`, `.cache`, `.next`, and `.turbo`. Build output directories such as `build/`, `dist/`, and `target/` are walked because that is where APKs live.

## The `telegram` tool

| Action | Arguments | Effect |
| --- | --- | --- |
| `status` | — | Reports chat id, token presence, allowed types, limits, and the web settings route. |
| `setup` | `token?`, `chatId?` | Verifies the bot, detects or accepts the chat, sends a confirmation, stores the token and chat id. |
| `send` | `files` (required), `caption?` | Uploads the named files, resolved against the session working directory. |
| `test` | — | Sends a formatted sample report containing a table. |

The tool only sends; it does not receive Telegram messages.

## Privacy and security

- **The repository contains no bot tokens, chat ids, session ids, screenshots, or personal paths.** Configuration examples are placeholders.
- **The token is a secret.** `setup` stores it in the harness credential store under `TELEGRAM_BOT_TOKEN`; it is not written to the repository or plugin YAML. Treat your `$DSH_HOME/.credentials.yaml` as private and revoke the bot in @BotFather if it is exposed.
- The chat id is stored in `$DSH_HOME/telegram-files/target.json` and in the plugin configuration row.
- Per-chat switches live in `$DSH_HOME/telegram-files/sessions.json`. The artifact index (`artifacts.json`) stores paths of files a chat produced. Nothing from these files is uploaded until you enable the relevant switch or press **Send now**.
- Uploaded files and images leave this machine and are stored on Telegram's servers. The plugin does not upload anything while all switches are off.
- `.env`, credential files, private keys, keystores, `.npmrc`, and `.netrc` names are skipped by default, even with `fileTypes: "*"`. `allowSensitive: true` overrides that; use it only deliberately.
- The settings routes (`/telegram-files/settings`, `/telegram-files/send`) are served by the local DeepSeek Harness web server. Do not expose the DSH web port to an untrusted network.
- The plugin contacts the configured `apiBase` only for the Bot API. It does not use analytics or third-party services.

## Requirements and limitations

- The dropdown requires the Web UI; the Host plugin and the `telegram` tool work without it.
- The button and settings are per profile, not per Telegram account. A chat you never configure starts silent.
- Automatic file delivery is per chat: files are attributed from `workspace/changes` and from the chat's own turn windows. If two chats run turns simultaneously in the same workspace, a file modified in the overlap can be attributed to both.
- Automatic delivery only reports artifacts captured while the plugin is running. **Send now** recovers the last round from a live session's log; files must still exist on disk.
- Images are limited to `maxImages` per round and come from image blocks in the reply/tool results; images you attach to your own message are not re-sent.
- Rich messages need a Telegram client with rich-message support. Older clients or a Bot API server without `sendRichMessage` get the flat HTML/plain-text fallback.
- No message receiving, bot commands, or interactive replies are implemented.

## Development

The plugin is a single Host entry (`index.js`), a browser entry (`client.js`), and small modules under `src/`. There are no dependencies and no build step.

Run the offline self-test:

```sh
node test/selftest.mjs
```

The self-test uses temporary directories and a fake Bot API/credential harness; it makes no network calls and includes no real secrets. It covers turn delivery, per-chat switches, `Send now`, file attribution, APK versions, rich/HTML/plain formatting, images, and split files.

## Licence

MIT — see [LICENSE](LICENSE).
