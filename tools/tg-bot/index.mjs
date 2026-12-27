#!/usr/bin/env node
/**
 * Muse Manager Telegram Community Bot
 * Zero external dependencies (requires Node.js 20+).
 *
 * Features:
 * - Commands: /start, /download, /faq, /release, /relay, /issue, /rules
 * - Auto welcome message for new members (auto-cleans after 2 minutes)
 * - Lightweight anti-spam / anti-account-seller filter for non-admins
 *
 * Usage:
 *   cp tools/tg-bot/.env.example tools/tg-bot/.env  # set TELEGRAM_BOT_TOKEN
 *   node tools/tg-bot/index.mjs
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const envPath = path.join(__dirname, ".env");

if (fs.existsSync(envPath)) {
  for (const rawLine of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    const val = line.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
    if (!process.env[key]) process.env[key] = val;
  }
}

const TOKEN = (process.env.TELEGRAM_BOT_TOKEN || "").trim();
if (!TOKEN) {
  console.error("[tg-bot] Missing TELEGRAM_BOT_TOKEN (set in env or tools/tg-bot/.env)");
  process.exit(1);
}

const REPO = "shantoaitoolsforsmartwork/muse-manager"; // our repo: release announcements track our releases, not upstream
const REPO_URL = `https://github.com/${REPO}`;
const SITE_URL = "https://shantoaitoolsforsmartwork.github.io/muse-manager/";
const DOCS_URL = "https://shantoaitoolsforsmartwork.github.io/muse-manager/guide.html";
const SPONSOR_URL = "https://shantoaitoolsforsmartwork.github.io/muse-manager/sponsor.html";
const ADMIN_USERNAME = (process.env.TELEGRAM_ADMIN_USERNAME || "autumal").replace(/^@/, "");
const ADMIN_CHAT_ID = (process.env.TELEGRAM_ADMIN_CHAT_ID || "").trim();
const API_BASE = `https://api.telegram.org/bot${TOKEN}`;

// Anti-spam matchers for incoming user messages: non-English alternatives are
// kept because spam posted to the group is user content, not bot UI copy;
// removing them would break detection of that spam.
const SPAM_PATTERNS = [
  /(?:出售|出号|收号|代充|低价.{0,4}(?:账号|会员|独享|api|中转)|成品号|批发.{0,4}号|接码|代实名)/i,
  /(?:全网最低.{0,6}(?:中转|api|额度|代理)|无限额度.{0,6}(?:购买|联系|私聊))/i,
  /(?:兼职日结|刷单|博彩|棋牌|USDT.{0,8}(?:跑分|承兑|搬砖))/i,
];

let botUsername = "";
let cachedRelease = { fetchedAt: 0, text: "" };
const adminCache = new Map(); // chatId -> { fetchedAt, ids: Set<number> }

async function tgCall(method, payload = {}) {
  const res = await fetch(`${API_BASE}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({ ok: false, description: `HTTP ${res.status}` }));
  if (!data.ok) {
    console.warn(`[tg-bot] ${method} failed:`, data.description || data);
  }
  return data;
}

async function isGroupAdmin(chatId, userId) {
  if (!userId) return false;
  const cached = adminCache.get(chatId);
  if (cached && Date.now() - cached.fetchedAt < 5 * 60_000) {
    return cached.ids.has(userId);
  }
  const res = await tgCall("getChatAdministrators", { chat_id: chatId });
  if (!res.ok || !Array.isArray(res.result)) return false;
  const ids = new Set(res.result.map((m) => m.user?.id).filter(Boolean));
  adminCache.set(chatId, { fetchedAt: Date.now(), ids });
  return ids.has(userId);
}

async function fetchLatestReleaseText() {
  if (cachedRelease.text && Date.now() - cachedRelease.fetchedAt < 5 * 60_000) {
    return cachedRelease.text;
  }
  try {
    const res = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
      headers: { Accept: "application/vnd.github+json", "User-Agent": "muse-manager-tg-bot" },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const rel = await res.json();
    const tag = rel.tag_name || "latest";
    const name = rel.name || `Muse Manager ${tag}`;
    const body = String(rel.body || "").trim().slice(0, 900);
    const text =
      `📦 Latest version: ${name}\n\n` +
      `${body}${String(rel.body || "").length > 900 ? "\n…" : ""}\n\n` +
      `🔗 Download & full notes: ${rel.html_url || `${REPO_URL}/releases`}`;
    cachedRelease = { fetchedAt: Date.now(), text };
    return text;
  } catch (err) {
    return `📦 See GitHub Releases for the latest version:\n${REPO_URL}/releases\n(fetch failed: ${err.message})`;
  }
}

const RESPONSES = {
  download:
    `📥 Download the latest Muse Manager (macOS & Windows)\n\n` +
    `• GitHub Releases (recommended): ${REPO_URL}/releases/latest\n` +
    `• Website (install tips & mirrors): ${SITE_URL}\n\n` +
    `💡 If macOS says the app is "damaged" on first launch, run in Terminal:\n` +
    `xattr -cr "/Applications/Muse Manager.app"`,

  faq:
    `❓ Frequently Asked Questions\n\n` +
    `1. Windows authenticated SOCKS5 proxy won't connect?\n` +
    `   Upgrade to v1.8.0+; the built-in loopback auth relay lets you enter socks5://user:pass@host:port directly.\n\n` +
    `2. How do I migrate accounts between Mac and Windows?\n` +
    `   Export an AES-256-GCM encrypted .musebackup file from Cloud Sync / Backup (top right), or configure WebDAV, then import it on the other machine.\n\n` +
    `3. How do I run Muse Code with my own Gemini / GPT / Claude / Magpie quota?\n` +
    `   Open the Muse Code tab in the top bar, apply a preset, and enable the local loopback proxy. Keys never touch disk and exact token usage is tracked automatically.\n\n` +
    `4. Is there an Android/iOS version?\n` +
    `   Use Mobile Companion (Muse Relay) at the top right: scan the QR code and Add to Home Screen for end-to-end encrypted sync.`,

  relay:
    `📱 Mobile Companion (Muse Relay) Pairing Guide\n\n` +
    `1. Click the phone icon at the top right of the desktop app to enable Muse Relay;\n` +
    `2. On the same Wi-Fi, scan the LAN QR code; away from home, switch to the remote E2EE relay or Tailscale;\n` +
    `3. After opening it in your phone browser, tap Add to Home Screen to switch accounts, chat, view Spaces, and approve tools like a native app.`,

  issue:
    `🐛 Report a Bug or Suggest a Feature\n\n` +
    `Please open a GitHub Issue (include your OS version, app version, and a screenshot of any error):\n` +
    `${REPO_URL}/issues/new`,

  docs:
    `📚 Muse Manager Official Documentation\n\n` +
    `• Docs (install tips / per-account proxies / cross-device sync / Muse Relay / Muse Code):\n  ${DOCS_URL}`,

  sponsor:
    `🤝 Muse Manager Ecosystem & Business Partnerships (Media Kit)\n\n` +
    `The core app stays open-source and free. We welcome compliant, stable residential proxy, AI API gateway, and cloud infrastructure partners:\n` +
    `• Built-in partner preset slots in Muse Code (high-conversion placement)\n` +
    `• Ecosystem recommendations on the website and README affiliate partnerships (CPS/CPA)\n` +
    `• Joint demos and Release acknowledgements\n\n` +
    `📊 Live project data & partnership options:\n` +
    `• ${SPONSOR_URL}\n\n` +
    `💬 To discuss a partnership, message the group owner @${ADMIN_USERNAME} directly, or DM this bot with /partner plus your product name and proposed collaboration.`,

  rules:
    `📌 Muse Manager Community Rules\n\n` +
    `1. No account buying/selling, account-seller promotion, relay-service / proxy hard ads, or unrelated referral links (auto-deleted or removed).\n` +
    `2. Include your system (Mac/Win), version number, and reproduction steps when asking questions.\n` +
    `3. Never share anyone's Cookie, API Key, or private backup files.\n` +
    `4. Be friendly; sharing useful Skills, group-chat ideas, and Muse Code practices is welcome!\n` +
    `5. Legitimate ecosystem partnerships/sponsorships go through the official /sponsor channel; do not spam ads in the group.`,
};

async function handleMessage(msg) {
  const chatId = msg.chat?.id;
  if (!chatId) return;
  const isGroup = msg.chat.type === "group" || msg.chat.type === "supergroup";

  // 1. Welcome new members (auto-delete after 2 minutes to keep group tidy)
  if (Array.isArray(msg.new_chat_members) && msg.new_chat_members.length > 0) {
    const humans = msg.new_chat_members.filter((u) => !u.is_bot);
    if (humans.length > 0) {
      const names = humans.map((u) => u.first_name || u.username || "new friend").join(", ");
      const welcomeText =
        `Welcome ${names} to the Muse Manager community!\n\n` +
        `• Latest download: /download\n` +
        `• FAQ: /faq\n` +
        `• Mobile Companion guide: /relay\n` +
        `• Group rules (no account-selling / relay ads): /rules`;
      const sent = await tgCall("sendMessage", {
        chat_id: chatId,
        text: welcomeText,
        disable_web_page_preview: true,
      });
      if (sent.ok && sent.result?.message_id) {
        setTimeout(() => {
          tgCall("deleteMessage", { chat_id: chatId, message_id: sent.result.message_id }).catch(() => {});
        }, 120_000);
      }
    }
    return;
  }

  const text = (msg.text || msg.caption || "").trim();
  if (!text) return;

  // 2. Anti-spam check for non-admin messages in groups
  if (isGroup && !text.startsWith("/")) {
    const senderId = msg.from?.id;
    const hitSpam = SPAM_PATTERNS.some((re) => re.test(text));
    if (hitSpam && !(await isGroupAdmin(chatId, senderId))) {
      await tgCall("deleteMessage", { chat_id: chatId, message_id: msg.message_id });
      const warn = await tgCall("sendMessage", {
        chat_id: chatId,
        text: `⚠️ Suspected ad/trading message removed automatically. Account trading, relay-service ads, and unrelated promotion are prohibited here; please follow /rules.`,
      });
      if (warn.ok && warn.result?.message_id) {
        setTimeout(() => {
          tgCall("deleteMessage", { chat_id: chatId, message_id: warn.result.message_id }).catch(() => {});
        }, 30_000);
      }
      return;
    }
  }

  // 3. Slash commands
  const match = text.match(/^\/([a-z0-9_]+)(?:@([a-z0-9_]+))?/i);
  if (!match) return;
  const cmd = match[1].toLowerCase();
  const targetBot = (match[2] || "").toLowerCase();
  if (targetBot && botUsername && targetBot !== botUsername.toLowerCase()) return;

  let replyText = "";
  if (cmd === "start" || cmd === "help") {
    replyText =
      `👋 Hi! I'm the official Muse Manager assistant.\n\n` +
      `Available commands:\n` +
      `• /download — Download the latest macOS / Windows version\n` +
      `• /release — View the latest GitHub Release notes\n` +
      `• /docs — Official documentation & troubleshooting\n` +
      `• /faq — Frequently asked questions\n` +
      `• /relay — Mobile Companion pairing guide\n` +
      `• /sponsor — Ecosystem, sponsorship & partnerships (Media Kit)\n` +
      `• /issue — Report a bug or suggest a feature\n` +
      `• /rules — View the group rules`;
  } else if (cmd === "release") {
    replyText = await fetchLatestReleaseText();
  } else if (cmd === "partner") {
    const detail = text.replace(/^\/partner(?:@[a-z0-9_]+)?\s*/i, "").trim();
    if (!detail) {
      replyText = RESPONSES.sponsor;
    } else {
      if (ADMIN_CHAT_ID) {
        const fromUser = msg.from?.username ? `@${msg.from.username}` : `${msg.from?.first_name || "user"} (id:${msg.from?.id})`;
        await tgCall("sendMessage", {
          chat_id: ADMIN_CHAT_ID,
          text: `📩 New ecosystem partnership inquiry\nFrom: ${fromUser}\nMessage: ${detail}`,
          disable_web_page_preview: true,
        });
      }
      replyText = `✅ Partnership inquiry received! You can also message the group owner @${ADMIN_USERNAME} directly to speed things up.\n\nLive Media Kit: ${SPONSOR_URL}`;
    }
  } else if (RESPONSES[cmd]) {
    replyText = RESPONSES[cmd];
  } else {
    return;
  }

  await tgCall("sendMessage", {
    chat_id: chatId,
    text: replyText,
    reply_to_message_id: isGroup ? msg.message_id : undefined,
    disable_web_page_preview: true,
  });
}

async function registerCommands() {
  await tgCall("setMyCommands", {
    commands: [
      { command: "download", description: "Download the latest macOS / Windows version" },
      { command: "release", description: "View the latest Release notes" },
      { command: "docs", description: "Official documentation & troubleshooting" },
      { command: "faq", description: "Frequently asked questions" },
      { command: "relay", description: "Mobile Companion pairing guide" },
      { command: "sponsor", description: "Ecosystem & partnerships (Media Kit)" },
      { command: "issue", description: "Report a bug or suggest a feature" },
      { command: "rules", description: "View the group rules" },
    ],
  });
}

async function pinEcosystemNotice(chatId) {
  const text =
    `📌 <b>Muse Manager Official Links &amp; Ecosystem Partnerships</b>\n\n` +
    `• Website & downloads: <a href="${SITE_URL}">Project website</a> | <a href="${DOCS_URL}">Documentation</a> | <a href="${REPO_URL}/releases/latest">GitHub Releases</a>\n` +
    `• Quick commands: send <code>/download</code>, <code>/docs</code>, <code>/faq</code>, <code>/sponsor</code>\n\n` +
    `🤝 <b>Ecosystem & Business Partnerships (early window)</b>\n` +
    `We welcome compliant, stable <b>residential proxy / AI API gateway / cloud infrastructure</b> partners, with built-in <code>Muse Code</code> partner preset slots, website ecosystem recommendations, and affiliate partnerships (CPS/CPA).\n\n` +
    `To discuss sponsorship or ecosystem partnerships, see the live Media Kit, message admin @${ADMIN_USERNAME} directly, or DM this bot with <code>/partner</code>.`;

  const sent = await tgCall("sendMessage", {
    chat_id: chatId,
    text,
    parse_mode: "HTML",
    disable_web_page_preview: true,
    reply_markup: {
      inline_keyboard: [
        [
          { text: "📊 Ecosystem & Media Kit", url: SPONSOR_URL },
          { text: "📚 Documentation", url: DOCS_URL },
        ],
        [
          { text: `💬 Contact admin @${ADMIN_USERNAME} about partnerships`, url: `https://t.me/${ADMIN_USERNAME}` },
        ],
      ],
    },
  });
  if (!sent.ok || !sent.result?.message_id) {
    throw new Error(`sendMessage failed: ${JSON.stringify(sent)}`);
  }
  const pinned = await tgCall("pinChatMessage", {
    chat_id: chatId,
    message_id: sent.result.message_id,
    disable_notification: true,
  });
  console.log(`[tg-bot] Posted message ${sent.result.message_id} and pinned=${pinned.ok} in ${chatId}`);
}

async function main() {
  const me = await tgCall("getMe");
  if (!me.ok) {
    console.error("[tg-bot] Invalid bot token or network error.");
    process.exit(1);
  }
  botUsername = me.result.username || "";
  await registerCommands();

  const pinIdx = process.argv.indexOf("--pin-ecosystem");
  if (pinIdx !== -1) {
    const targetChat = process.argv[pinIdx + 1] || process.env.TELEGRAM_CHAT_ID;
    if (!targetChat) {
      console.error("[tg-bot] Usage: node tools/tg-bot/index.mjs --pin-ecosystem <chat_id>");
      process.exit(1);
    }
    await pinEcosystemNotice(targetChat);
    return;
  }

  console.log(`[tg-bot] Running as @${botUsername} (id=${me.result.id}) — long polling started.`);

  let offset = 0;
  while (true) {
    try {
      const res = await fetch(`${API_BASE}/getUpdates?timeout=30&offset=${offset}`);
      const data = await res.json();
      if (data.ok && Array.isArray(data.result)) {
        for (const upd of data.result) {
          offset = Math.max(offset, upd.update_id + 1);
          if (upd.message) {
            await handleMessage(upd.message);
          }
        }
      }
    } catch (err) {
      console.warn("[tg-bot] Polling error, retrying in 3s:", err.message);
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
}

main();
