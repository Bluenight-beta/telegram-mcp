# Telegram MCP

A [Model Context Protocol](https://modelcontextprotocol.io/) server for Telegram. Connect it to Claude (or any MCP client) to send messages, read chats, search conversations, send stickers, react to messages, and even send voice messages — all through natural conversation.

## Features

- **12 tools** — send/edit/delete messages, batch send, read/search history, react, stickers, voice
- **Local message store** — persists chat history to disk (Telegram Bot API has no history endpoint)
- **Sticker system** — send custom image stickers by name with fuzzy matching + web browser picker
- **Voice transcription** — auto-transcribe incoming voice messages via OpenRouter (optional)
- **TTS voice messages** — send voice messages via any TTS API (optional)
- **Streamable HTTP** — standard MCP transport, works with Claude.ai MCP connectors
- **Single file** — entire server in one `server.js`

## Quick Start

```bash
git clone https://github.com/Astra-97/telegram-mcp.git
cd telegram-mcp
./setup.sh
```

The setup script will:
1. Check Node.js 20+
2. Install npm dependencies
3. Create `.env` from template
4. Create `stickers.json` from example
5. Optionally install a systemd service

## Manual Setup

```bash
npm install
cp .env.example .env          # fill in your bot token
cp stickers.example.json stickers.json  # add your stickers
./start.sh
```

## Create a Telegram Bot

1. Message [@BotFather](https://t.me/BotFather) on Telegram
2. Send `/newbot` and follow the prompts
3. Copy the bot token (looks like `123456789:ABCdef...`)
4. Send `/mybots` → select your bot → **Bot Settings** → **Group Privacy** → **Turn off** (so the bot can read group messages)
5. Start a chat with your bot and send `/start`

## Configuration

| Variable | Default | Description |
|----------|---------|-------------|
| `TELEGRAM_BOT_TOKEN` | — | Bot token from BotFather (required) |
| `PORT` | `9532` | Server port |
| `TZ_OFFSET_HOURS` | `0` | Timezone offset for timestamps (e.g. `8` for UTC+8) |
| `MAX_MESSAGES` | `500` | Max messages to keep in local store |
| `OPENROUTER_KEY` | — | OpenRouter API key for voice transcription (optional) |
| `TTS_ENDPOINT` | — | TTS API URL for voice messages (optional) |

## MCP Endpoint

| Endpoint | Method | Description |
|----------|--------|-------------|
| `/mcp` | POST | MCP Streamable HTTP endpoint |
| `/health` | GET | Health check (bot status + message count) |
| `/stickers` | GET | Web UI for browsing stickers |

## Tools

| Tool | Description |
|------|-------------|
| `telegram_send_message` | Send a message to a chat |
| `telegram_send_batch` | Send multiple messages in sequence |
| `telegram_read_messages` | Read recent messages (from local store) |
| `telegram_search_messages` | Search messages by keyword |
| `telegram_react` | Add emoji reaction to a message |
| `telegram_edit_message` | Edit a message the bot sent |
| `telegram_delete_message` | Delete a message |
| `telegram_get_chats` | List all known chats |
| `telegram_send_sticker` | Send a sticker by name |
| `telegram_list_stickers` | List available stickers |
| `telegram_get_sticker_url` | Get sticker image URL by name |
| `telegram_send_voice` | Send TTS voice message (requires TTS_ENDPOINT) |

## Stickers

The sticker system lets you send custom images by name. Edit `stickers.json` to add your own:

```json
{
  "thumbs up": "https://example.com/thumbsup.png",
  "celebration": "https://example.com/party.gif"
}
```

Stickers are sent as photos via the Telegram API. Use any public image URL (PNG, JPG, GIF). Browse your stickers at `/stickers` in the web UI.

## Voice Transcription

Set `OPENROUTER_KEY` in `.env` to enable automatic transcription of incoming voice messages. Uses Gemini Flash via OpenRouter (essentially free). Transcribed text is appended to the stored message.

## Use with Claude.ai

Add this MCP server in Claude.ai settings:

```
URL: https://your-domain.com/mcp
```

Or use with [Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/) to expose your local server.

## How Message Storage Works

Telegram's Bot API doesn't provide message history. This server stores messages locally in `messages.json` as they arrive via polling. This means:

- Only messages received **after** the bot starts are stored
- The bot must be running to capture messages
- Default limit is 500 messages (configurable via `MAX_MESSAGES`)
- Messages persist across restarts

## License

MIT
