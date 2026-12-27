# Muse Manager Telegram Community Bot

A zero-dependency (Node.js 20+ only) lightweight group-management script for a Muse Manager Telegram community bot:

- **New-member welcome message** (auto-cleaned after 2 minutes, no spam)
- **Quick commands**: `/download`, `/release` (fetches the latest GitHub Release live), `/faq`, `/relay`, `/issue`, `/rules`
- **Anti-ad / anti-account-seller filter**: automatically removes account-selling, relay-service hard ads, and similar spam from non-admins

## Quick Start

1. Put your Bot Token in `tools/tg-bot/.env` (ignored by `.gitignore`, never committed to Git):

```env
TELEGRAM_BOT_TOKEN=<your-bot-token>
```

2. Run:

```bash
node tools/tg-bot/index.mjs
```

For always-on hosting (macOS / Linux / VPS), use `pm2 start tools/tg-bot/index.mjs --name muse-tg-bot` or a `systemd` service.

## GitHub Release Announcements (zero server cost)

The repository already includes [notify-telegram-release.yml](../../.github/workflows/notify-telegram-release.yml). Configure these GitHub repository Secrets:
- `TELEGRAM_BOT_TOKEN`
- `TELEGRAM_CHAT_ID` (numeric group ID, e.g. `-100xxxxxxxxxx`)

Every new Release then automatically posts an update announcement to the group and tries to pin it.
