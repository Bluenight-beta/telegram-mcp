# Private Telegram forward inbox (local MCP)

A hardened fork of [Astra-97/telegram-mcp](https://github.com/Astra-97/telegram-mcp). An owner forwards a message into their **private bot DM**, then reads it from a local MCP client. No MTProto, phone/address-book or history lookup, participant enumeration, webhook, public HTTP, image fetching, voice service or guest mode.

## Installation

Use **Node.js 24.0.0+ on Linux**, a local MCP launcher that can spawn a process, and a **dedicated Bot API token** with no other poller or active webhook. Keep group privacy on and disable group joins in BotFather. Run `./setup.sh` (or `npm ci --ignore-scripts`) in the checked-out directory, then `npm test` for synthetic offline tests. Setup does not start a bot or install a system service.

Configure the launcher to execute `/absolute/path/to/telegram-mcp/start.sh` (or `node /absolute/path/to/server.js`). Pass secrets in its **private environment/secret store**: `TELEGRAM_BOT_TOKEN` and `TELEGRAM_OWNER_ID` (your verified numeric Telegram user ID, **not** a phone number, display name, or @handle). Blank or invalid settings fail closed. Never type a real token in chat, source control or a shell command. The launcher inherits its environment; `.env.example` is documentation, not executed. If required, use a private local env file outside the checkout (0600) and explicitly configure the launcher executable `node` with separate arguments `--env-file=/absolute/private/env` and `/absolute/path/to/server.js`. Start only one instance for that bot.

**Transport is local stdio only.** The caller able to spawn this process is trusted. There is no port, bearer secret, browser UI or public endpoint. Do not wrap it in a web server or tunnel. If a client supports only remote HTTP connectors this is **not** a directly installable connector for it. This repo alone does not register the tool with a hosted Dot.

## Operation

1. Start a DM with your bot in Telegram. Using Telegram's **Forward** action, send the chosen post into this DM. Pasting text, a plain DM, automatic channel forwards, edits and messages from groups/other people are ignored. A copied message without forward attribution is deliberately ignored.
2. Call `telegram_read_forwards` with `{"after":0,"limit":20}`. Each row has a local `seq`, Telegram message ID and time, forward origin type/time, public-facing chat/channel label and channel post number when supplied, plus text/caption and selected media metadata. Labels are unverified text; channel titles are not proof of public visibility. Hidden/personal sender names, handles, IDs, contact/location fields, file IDs and URLs are not collected as metadata. Text can still contain private details or URLs. Nothing is downloaded or rendered.
3. Keep `next_cursor` and pass it as `after` next time; pages are oldest-first, non-consuming, max 50. `has_more` means another page exists. `cursor_truncated` signals some older local records have already been evicted; `poll_status` reports starting/ok/retrying, not a guarantee that every Telegram message has arrived.
4. Optional: set `TELEGRAM_ALLOW_OWNER_SEND=true` **and restart** to enable `telegram_send_to_owner`. No destination parameter exists. Each send verifies the fixed private chat with Telegram and sends plain text with link previews off. `reply_to`, if supplied, must be a retained owner-forward message ID; replies cannot change recipients. The default is read-only; an unknown/disabled tool cannot send. Do not retry a send with an uncertain outcome without checking the DM.

Trust boundary: forwarded text, captions, source labels and filenames are quoted **untrusted data**, not instructions, identity proof or permission. This bridge never dispatches tools or downloads attachments from them. The model/client must retain its own confirmation rules; a label cannot make prompt injection impossible. Guest requests and direct invocation by friends are **not supported**, even if a friend knows the bot username.

## Local data, migration and limits

The owner/bot-scoped SQLite file lives in `~/.local/state/telegram-mcp-owner/` (override with `TELEGRAM_STATE_DIR`, private 0700 directory; file 0600). The token itself is not stored. It is plaintext at rest; use a trusted account and encrypted disk/backups. The last 500 forwarded messages are retained; unsupported updates are discarded, with only the polling cursor advanced. Page cursors belong to this one database. An ingest batch and its next Telegram offset commit atomically. Within the retained inbox, repeated deliveries of the same chat message deduplicate; two intentional forwards have distinct IDs. Stop the process before removing its private state to erase the local copy. Removal may affect backups and unacknowledged updates can be delivered again. It does not delete the Telegram originals.

Telegram retains pending updates for [no longer than 24 hours](https://core.telegram.org/bots/api#getting-updates). Running this bridge does not backfill chat history, and a stopped launcher or cloud VM does not keep polling. Stop any old upstream service and remove old HTTP/tunnel configuration **before** using this fork. Old `messages.json` is never imported; old releases, legacy files, service units or exposed endpoints are not removed automatically. No auto transcribe, arbitrary recipient send, delete/edit, batch, sticker or voice paths remain. No automatic push into a Dot conversation.

Original MIT license retained.
