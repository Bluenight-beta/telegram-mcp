import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { Bot, InputFile } from "grammy";
import express from "express";
import { z } from "zod";
import { readFileSync, writeFileSync, existsSync } from "fs";

// --- Config ---
const TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const PORT = process.env.PORT || 9532;
const MSG_FILE = new URL("./messages.json", import.meta.url).pathname;
const MAX_MESSAGES = Number(process.env.MAX_MESSAGES) || 500;
const TZ_OFFSET = Number(process.env.TZ_OFFSET_HOURS) || 0; // e.g. 8 for UTC+8
const TTS_ENDPOINT = process.env.TTS_ENDPOINT || ""; // optional TTS API endpoint
const OPENROUTER_KEY = process.env.OPENROUTER_KEY || ""; // optional, for voice transcription

if (!TOKEN) {
  console.error("TELEGRAM_BOT_TOKEN is required. Set it in .env or environment.");
  process.exit(1);
}

// Convert ISO timestamp to local time string
function toLocalTime(isoStr) {
  if (!isoStr || TZ_OFFSET === 0) return isoStr;
  const d = new Date(isoStr);
  return new Date(d.getTime() + TZ_OFFSET * 3600000).toISOString().replace("T", " ").replace(/\.\d+Z$/, "");
}

// --- Message store ---
let messages = [];
try {
  if (existsSync(MSG_FILE)) messages = JSON.parse(readFileSync(MSG_FILE, "utf8"));
} catch { messages = []; }

function saveMessages() {
  if (messages.length > MAX_MESSAGES) messages = messages.slice(-MAX_MESSAGES);
  writeFileSync(MSG_FILE, JSON.stringify(messages, null, 2));
}

function storeMessage(msg) {
  messages.push(msg);
  saveMessages();
}

// --- Telegram Bot ---
const bot = new Bot(TOKEN);
let botInfo = null;

// Optional: auto-transcribe voice messages via OpenRouter
async function transcribeVoice(fileId) {
  if (!OPENROUTER_KEY) return null;
  try {
    const file = await bot.api.getFile(fileId);
    if (!file.file_path) return null;
    const url = `https://api.telegram.org/file/bot${TOKEN}/${file.file_path}`;
    const audioRes = await fetch(url);
    if (!audioRes.ok) return null;
    const audioBuffer = Buffer.from(await audioRes.arrayBuffer());
    const audioB64 = audioBuffer.toString("base64");
    const resp = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: { "Authorization": "Bearer " + OPENROUTER_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "google/gemini-2.0-flash-001",
        messages: [{
          role: "user",
          content: [
            { type: "input_audio", input_audio: { data: audioB64, format: "ogg" } },
            { type: "text", text: "Transcribe this audio. Output only the text content, no explanations." }
          ]
        }]
      })
    });
    const data = await resp.json();
    return data?.choices?.[0]?.message?.content?.trim() || null;
  } catch (e) {
    console.error("Transcribe error:", e.message);
    return null;
  }
}

bot.on("message", async (ctx) => {
  const m = ctx.message;
  const entry = {
    message_id: String(m.message_id),
    chat_id: String(m.chat.id),
    chat_title: m.chat.title || m.chat.first_name || String(m.chat.id),
    chat_type: m.chat.type,
    from_id: String(m.from?.id || ""),
    from_username: m.from?.username || m.from?.first_name || "unknown",
    text: m.text || m.caption || "",
    date: new Date(m.date * 1000).toISOString(),
    reply_to: m.reply_to_message ? String(m.reply_to_message.message_id) : undefined,
    has_photo: !!(m.photo && m.photo.length),
    has_document: !!m.document,
    has_voice: !!m.voice,
    voice_file_id: m.voice?.file_id,
    voice_duration: m.voice?.duration,
    has_sticker: !!m.sticker,
    sticker_emoji: m.sticker?.emoji,
    is_bot: !!(m.from?.is_bot),
  };
  // Auto-transcribe voice messages if OPENROUTER_KEY is set
  if (m.voice && m.voice.file_id && OPENROUTER_KEY) {
    transcribeVoice(m.voice.file_id).then(text => {
      if (text) {
        entry.text = "[transcribed] " + text;
        const idx = messages.findIndex(msg => msg.message_id === entry.message_id && msg.chat_id === entry.chat_id);
        if (idx >= 0) messages[idx] = entry;
        saveMessages();
      }
    });
  }
  storeMessage(entry);
});

bot.api.getMe().then(me => {
  botInfo = me;
  console.log(`Telegram bot ready: @${me.username}`);
});
bot.start({ onStart: () => console.log("Polling started") });
bot.catch(err => console.error("Bot error:", err.message));

// --- MCP Server ---
const server = new McpServer({ name: "telegram-mcp-server", version: "1.0.0" });

server.tool("telegram_send_message", "Send a message to a Telegram chat",
  {
    chat_id: z.string().describe("Chat ID to send to"),
    text: z.string().describe("Message text"),
    reply_to: z.string().optional().describe("Message ID to reply to"),
  },
  async ({ chat_id, text, reply_to }) => {
    try {
      const opts = {};
      if (reply_to) opts.reply_parameters = { message_id: Number(reply_to) };
      const sent = await bot.api.sendMessage(chat_id, text, opts);
      storeMessage({
        message_id: String(sent.message_id),
        chat_id: String(sent.chat.id),
        chat_title: sent.chat.title || sent.chat.first_name || String(sent.chat.id),
        chat_type: sent.chat.type,
        from_id: String(botInfo?.id || ""),
        from_username: botInfo?.username || "bot",
        text: text,
        date: new Date(sent.date * 1000).toISOString(),
        is_bot: true,
      });
      return { content: [{ type: "text", text: `Sent (id: ${sent.message_id})` }] };
    } catch (e) { return { content: [{ type: "text", text: "Error: " + e.message }] }; }
  }
);

server.tool("telegram_send_batch", "Send multiple messages to a Telegram chat in sequence (appears as separate messages)",
  {
    chat_id: z.string().describe("Chat ID to send to"),
    messages: z.array(z.string()).describe("Array of message texts, each sent as a separate message"),
    reply_to: z.string().optional().describe("Message ID to reply the first message to"),
  },
  async ({ chat_id, messages: msgs, reply_to }) => {
    try {
      const sentIds = [];
      for (let i = 0; i < msgs.length; i++) {
        const opts = {};
        if (i === 0 && reply_to) opts.reply_parameters = { message_id: Number(reply_to) };
        const sent = await bot.api.sendMessage(chat_id, msgs[i], opts);
        sentIds.push(sent.message_id);
        storeMessage({
          message_id: String(sent.message_id),
          chat_id: String(sent.chat.id),
          chat_title: sent.chat.title || sent.chat.first_name || String(sent.chat.id),
          chat_type: sent.chat.type,
          from_id: String(botInfo?.id || ""),
          from_username: botInfo?.username || "bot",
          text: msgs[i],
          date: new Date(sent.date * 1000).toISOString(),
          is_bot: true,
        });
        if (i < msgs.length - 1) await new Promise(r => setTimeout(r, 300));
      }
      return { content: [{ type: "text", text: "Sent " + sentIds.length + " messages (ids: " + sentIds.join(", ") + ")" }] };
    } catch (e) { return { content: [{ type: "text", text: "Error: " + e.message }] }; }
  }
);

server.tool("telegram_read_messages", "Read recent messages from a chat (stored locally since Telegram Bot API has no history endpoint)",
  {
    chat_id: z.string().optional().describe("Filter by chat ID (omit for all chats)"),
    limit: z.number().optional().describe("Max messages to return (default 20, max 100)"),
  },
  async ({ chat_id, limit }) => {
    try {
      let filtered = chat_id ? messages.filter(m => m.chat_id === chat_id) : messages;
      const n = Math.min(limit || 20, 100);
      const result = filtered.slice(-n).map(m => ({ ...m, date: toLocalTime(m.date) }));
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    } catch (e) { return { content: [{ type: "text", text: "Error: " + e.message }] }; }
  }
);

server.tool("telegram_search_messages", "Search stored messages by keyword",
  {
    query: z.string().describe("Keyword to search (case-insensitive)"),
    chat_id: z.string().optional().describe("Filter by chat ID"),
    limit: z.number().optional().describe("Max results (default 20)"),
  },
  async ({ query, chat_id, limit }) => {
    try {
      const q = query.toLowerCase();
      let filtered = messages.filter(m =>
        (m.text && m.text.toLowerCase().includes(q)) ||
        (m.from_username && m.from_username.toLowerCase().includes(q))
      );
      if (chat_id) filtered = filtered.filter(m => m.chat_id === chat_id);
      const n = Math.min(limit || 20, 50);
      return {
        content: [{ type: "text", text: JSON.stringify({
          query, found: filtered.length,
          results: filtered.slice(-n).map(m => ({ ...m, date: toLocalTime(m.date) }))
        }, null, 2) }]
      };
    } catch (e) { return { content: [{ type: "text", text: "Error: " + e.message }] }; }
  }
);

server.tool("telegram_react", "Add an emoji reaction to a message (Telegram whitelist only: 👍 👎 ❤ 🔥 👀 🎉 etc)",
  {
    chat_id: z.string().describe("Chat ID"),
    message_id: z.string().describe("Message ID"),
    emoji: z.string().describe("Emoji to react with"),
  },
  async ({ chat_id, message_id, emoji }) => {
    try {
      await bot.api.setMessageReaction(chat_id, Number(message_id), [{ type: "emoji", emoji }]);
      return { content: [{ type: "text", text: "Reacted: " + emoji }] };
    } catch (e) { return { content: [{ type: "text", text: "Error: " + e.message }] }; }
  }
);

server.tool("telegram_edit_message", "Edit a message the bot sent",
  {
    chat_id: z.string().describe("Chat ID"),
    message_id: z.string().describe("Message ID to edit"),
    text: z.string().describe("New text"),
  },
  async ({ chat_id, message_id, text }) => {
    try {
      await bot.api.editMessageText(chat_id, Number(message_id), text);
      return { content: [{ type: "text", text: "Edited: " + message_id }] };
    } catch (e) { return { content: [{ type: "text", text: "Error: " + e.message }] }; }
  }
);

server.tool("telegram_delete_message", "Delete a message (bot's own messages only in most cases)",
  {
    chat_id: z.string().describe("Chat ID"),
    message_id: z.string().describe("Message ID to delete"),
  },
  async ({ chat_id, message_id }) => {
    try {
      await bot.api.deleteMessage(chat_id, Number(message_id));
      messages = messages.filter(m => !(m.chat_id === chat_id && m.message_id === message_id));
      saveMessages();
      return { content: [{ type: "text", text: "Deleted: " + message_id }] };
    } catch (e) { return { content: [{ type: "text", text: "Error: " + e.message }] }; }
  }
);

server.tool("telegram_get_chats", "List all known chats the bot has received messages from",
  {},
  async () => {
    try {
      const chatMap = new Map();
      for (const m of messages) {
        if (!chatMap.has(m.chat_id)) {
          chatMap.set(m.chat_id, {
            chat_id: m.chat_id,
            chat_title: m.chat_title,
            chat_type: m.chat_type,
            last_message: m.date,
            message_count: 0,
          });
        }
        const c = chatMap.get(m.chat_id);
        c.message_count++;
        c.last_message = m.date;
        c.chat_title = m.chat_title;
      }
      return { content: [{ type: "text", text: JSON.stringify([...chatMap.values()], null, 2) }] };
    } catch (e) { return { content: [{ type: "text", text: "Error: " + e.message }] }; }
  }
);

// --- Sticker support ---
let stickers = {};
try {
  const stickerFile = new URL("./stickers.json", import.meta.url).pathname;
  if (existsSync(stickerFile)) stickers = JSON.parse(readFileSync(stickerFile, "utf8"));
} catch { stickers = {}; }

server.tool("telegram_send_sticker", "Send a sticker/image to a Telegram chat by name",
  {
    chat_id: z.string().describe("Chat ID to send to"),
    name: z.string().describe("Sticker name. Use telegram_list_stickers to see all options."),
    reply_to: z.string().optional().describe("Message ID to reply to"),
  },
  async ({ chat_id, name, reply_to }) => {
    try {
      const key = stickers[name] ? name : Object.keys(stickers).find(k => k.includes(name) || name.includes(k));
      if (!key) return { content: [{ type: "text", text: "Sticker not found: " + name + ". Use telegram_list_stickers to see options." }] };
      const opts = {};
      if (reply_to) opts.reply_parameters = { message_id: Number(reply_to) };
      const sent = await bot.api.sendPhoto(chat_id, stickers[key], opts);
      return { content: [{ type: "text", text: "Sent sticker: " + key + " (id: " + sent.message_id + ")" }] };
    } catch (e) { return { content: [{ type: "text", text: "Error: " + e.message }] }; }
  }
);

server.tool("telegram_list_stickers", "List all available stickers/emoji images",
  {},
  async () => {
    const list = Object.entries(stickers).map(([name, url]) => ({ name, url }));
    return { content: [{ type: "text", text: JSON.stringify(list, null, 2) }] };
  }
);

server.tool("telegram_get_sticker_url", "Get the image URL of a sticker by name",
  {
    name: z.string().describe("Sticker name or keyword"),
  },
  async ({ name }) => {
    const url = stickers[name];
    if (url) return { content: [{ type: "text", text: JSON.stringify({ name, url }) }] };
    const match = Object.keys(stickers).find(k => k.includes(name) || name.includes(k));
    if (match) return { content: [{ type: "text", text: JSON.stringify({ name: match, url: stickers[match] }) }] };
    return { content: [{ type: "text", text: "Sticker not found: " + name }] };
  }
);

// --- TTS voice message (optional, requires TTS_ENDPOINT) ---
server.tool("telegram_send_voice", "Send a voice message via TTS to a Telegram chat (requires TTS_ENDPOINT)",
  {
    chat_id: z.string().describe("Chat ID to send to"),
    text: z.string().describe("Text to convert to speech"),
    voice_id: z.string().optional().describe("Voice ID for TTS provider"),
    speed: z.number().optional().describe("Speech speed (default: 1.0)"),
    reply_to: z.string().optional().describe("Message ID to reply to"),
  },
  async ({ chat_id, text, voice_id, speed, reply_to }) => {
    if (!TTS_ENDPOINT) return { content: [{ type: "text", text: "TTS not configured. Set TTS_ENDPOINT in .env" }] };
    try {
      const ttsRes = await fetch(TTS_ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text, voice_id: voice_id || "default", speed: speed || 1.0 }),
      });
      if (!ttsRes.ok) return { content: [{ type: "text", text: "TTS failed: " + await ttsRes.text() }] };
      const audioBuffer = Buffer.from(await ttsRes.arrayBuffer());
      const opts = {};
      if (reply_to) opts.reply_parameters = { message_id: Number(reply_to) };
      const sent = await bot.api.sendVoice(chat_id, new InputFile(audioBuffer, "voice.mp3"), opts);
      storeMessage({
        message_id: String(sent.message_id),
        chat_id: String(sent.chat.id),
        chat_title: sent.chat.title || sent.chat.first_name || String(sent.chat.id),
        chat_type: sent.chat.type,
        from_id: String(botInfo?.id || ""),
        from_username: botInfo?.username || "bot",
        text: "[voice] " + text,
        date: new Date(sent.date * 1000).toISOString(),
        is_bot: true,
        has_voice: true,
      });
      return { content: [{ type: "text", text: "Voice sent (id: " + sent.message_id + ")" }] };
    } catch (e) { return { content: [{ type: "text", text: "Error: " + e.message }] }; }
  }
);

// --- Express + MCP HTTP ---
const app = express();
app.use(express.json());

app.post("/mcp", async (req, res) => {
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on("close", () => transport.close());
  await server.connect(transport);
  await transport.handleRequest(req, res, req.body);
});

app.get("/health", (req, res) => res.json({
  ok: true,
  bot: botInfo ? `@${botInfo.username}` : "starting...",
  stored_messages: messages.length,
}));

// Sticker browser page
if (Object.keys(stickers).length > 0) {
  app.get("/stickers", (req, res) => {
    const html = `<!DOCTYPE html>
<html><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Sticker Picker</title>
<style>
*{margin:0;padding:0;box-sizing:border-box}
body{background:#1a1a2e;color:#eee;font-family:system-ui;padding:16px}
h1{text-align:center;margin-bottom:16px;font-size:1.4em}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(120px,1fr));gap:10px}
.item{background:#16213e;border-radius:10px;padding:8px;text-align:center;cursor:pointer;transition:transform .15s}
.item:hover{transform:scale(1.05);background:#0f3460}
.item img{width:100%;border-radius:6px;aspect-ratio:1;object-fit:contain;background:#111}
.item .name{font-size:11px;margin-top:6px;color:#aaa;word-break:break-all}
.toast{position:fixed;bottom:20px;left:50%;transform:translateX(-50%);background:#e94560;padding:8px 20px;border-radius:20px;display:none;font-size:14px;z-index:99}
.count{text-align:center;color:#666;margin-bottom:12px;font-size:13px}
</style></head><body>
<h1>Sticker Picker</h1>
<div class="count">${Object.keys(stickers).length} stickers · click to copy name</div>
<div class="grid">
${Object.entries(stickers).map(([name, url]) =>
  `<div class="item" onclick="copy('${name.replace(/'/g, "\\'")}')"><img src="${url}" loading="lazy" alt="${name}"><div class="name">${name}</div></div>`
).join("")}
</div>
<div class="toast" id="toast">Copied</div>
<script>
function copy(t){navigator.clipboard.writeText(t);const e=document.getElementById("toast");e.textContent="Copied: "+t;e.style.display="block";setTimeout(()=>e.style.display="none",1200)}
</script></body></html>`;
    res.type("html").send(html);
  });
}

app.listen(PORT, () => console.log(`Telegram MCP on port ${PORT}`));
