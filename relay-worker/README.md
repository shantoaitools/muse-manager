# Muse Manager — Free Public Encrypted Relay (Cloudflare Worker)

If your phone and computer are **not on the same Wi-Fi** (for example, out on 4G/5G), you can deploy this directory to your own Cloudflare account in about a minute (**free tier: 100,000 requests/day**).

The relay only forwards **AES-256-GCM end-to-end encrypted frames**; the server cannot see any conversations, account information, or cookies.

## One-Click Deployment

> ⚠️ **Note**: You must `cd relay-worker` into this directory first! Running from the repository root makes Wrangler report `Could not detect a directory containing static files`.

1. Open a terminal in this directory and log in to Cloudflare:
   ```bash
   cd relay-worker
   npx wrangler login
   ```
2. Deploy the Worker:
   ```bash
   npx wrangler deploy
   ```
3. When deployment finishes, the terminal prints a domain, for example:
   `https://muse-manager-relay.<your-subdomain>.workers.dev`
4. Paste it into the desktop app under **Mobile Companion → Public Encrypted Relay** (both `https://` and `wss://` are accepted), then click **Save & Connect** to run the automatic 3-step check (URL normalization + `/health` probe + WebSocket encrypted-channel handshake). Once the green check passes, scan the QR code and chat over 4G/5G!

## Troubleshooting

- **`Could not detect a directory containing static files`**: You are not in the `relay-worker` directory. Run `cd relay-worker` first, then `npx wrangler deploy`.
- **Not sure deployment succeeded**: Paste the full terminal output into the desktop app's Mobile Companion deployment troubleshooter for automatic diagnosis and a live connectivity test.
- **Upgrading from a v1 Worker to v2 (recommended)**: The new `worker.js` supports `Authorization: Bearer` header auth (no `token` exposed in the WebSocket URL query), a per-room client cap, and rate limiting. Existing v1 deployments keep working in compatibility mode after upgrading the desktop app; pull the latest code and re-run `npx wrangler deploy` from the `relay-worker` directory to switch seamlessly to v2.
