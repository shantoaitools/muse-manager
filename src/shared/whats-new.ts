export type WhatsNewActionKind =
  | "open_pipeline"
  | "open_groups"
  | "open_settings"
  | "open_relay"
  | "open_muse_code"
  | "open_quick_send";

export interface WhatsNewItem {
  id: string;
  badge: string;
  title: string;
  desc: string;
  targetSelector?: string;
  fallbackSelector?: string;
  action?: WhatsNewActionKind;
  actionLabel?: string;
}

export interface WhatsNewRelease {
  version: string;
  headline: string;
  items: WhatsNewItem[];
}

/**
 * Append new release entries at the top whenever shipping notable user-facing features.
 * Users upgrading to a matching version see a step-by-step Spotlight Coachmark tour once.
 */
export const WHATS_NEW_RELEASES: readonly WhatsNewRelease[] = [
  {
    version: "1.9.14.1",
    headline: "What's New in v1.9.14.1",
    items: [
      { id: "upstream-1914", badge: "UPDATE", title: "Upstream v1.9.14 Merged", desc: "Fail-closed per-account proxy relay with WebRTC leak protection, hardened OpenAI-compatible external API streaming and usage accounting, Android dark-mode bold-text fixes, and download-toast polish — with all Muse Manager customizations preserved and English only.", actionLabel: "Nice" },
      { id: "business-team-templates", badge: "NEW", title: "One-Click 15-Expert Business Team", desc: "Team Directory can now create the full 15-expert business team in one click: Sales & Offer, PA, POS, SEO, Ads, Tracking, Daily Audit, Customer Care, HR, Shopify Store, Creative, UI/UX, Automation, Website & Hosting and CRO. Experts you already have are skipped, and accounts are assigned round-robin across your signed-in accounts.", actionLabel: "Nice" },
      { id: "expert-current-task", badge: "NEW", title: "Current Task on Expert Cards", desc: "Every expert card now shows its current task (or \"No pending task on record\"), and experts with no finished work yet show \"No work record\" instead of 0%.", actionLabel: "Got it" },
    ],
  },
  {
    version: "1.9.13.3",
    headline: "What's New in v1.9.13.3",
    items: [
      { id: "auto-approve-large-cards", badge: "FIXES", title: "Auto-Approve Handles Large Tool Cards", desc: "Large approval cards such as GitHub file pushes are now judged by the card title and buttons only, so long file contents no longer block auto-approve. Delete, payment, password, sign-out and similar high-risk actions still require your own tap.", actionLabel: "Got it" },
    ],
  },
  {
    version: "1.9.13.2",
    headline: "What's New in v1.9.13.2",
    items: [
      { id: "updater-rate-limit-fallback", badge: "FIXES", title: "Update Check No Longer Fails With HTTP 403", desc: "If GitHub rate-limits the update check (HTTP 403 on shared networks), Muse Manager now falls back to the GitHub latest-release page and still finds and installs the update, with SHA-256 verification unchanged.", actionLabel: "Got it" },
    ],
  },
  {
    version: "1.9.13.1",
    headline: "What's New in v1.9.13.1",
    items: [
      { id: "upstream-1913", badge: "UPDATE", title: "Upstream v1.9.13 Merged", desc: "3-stage login diagnostics (Network/Proxy, Page, Session) in the top bar, single-chat video-limit auto-detect with one-click switching, collapsible topbar module drawer, group member Select All / Clear, download completion toasts, external links opening in your default browser, and a Linux build (.deb + AppImage) — with all Muse Manager customizations preserved and English only.", targetSelector: "#topbar-nav-drawer", fallbackSelector: '[data-nav="accounts"]', actionLabel: "Nice" },
      { id: "drawer-network-toggle", badge: "NEW", title: "Module Drawer Replaces Minimal Mode", desc: "Collapse the topbar module bar with the >< button; choose visible modules — including Muse Network — in Settings → Visible topbar modules.", targetSelector: "#topbar-nav-drawer", fallbackSelector: '[data-nav="accounts"]', action: "open_settings", actionLabel: "Open Settings" },
      { id: "update-quota-approval-fixes", badge: "FIXES", title: "Auto-Update, Quota & Approval Fixes", desc: "Windows in-app auto-update no longer kills its own installer, passive quota sniffing cannot overwrite authoritative quota, and Always Allow auto-approval also checks the Always Allow checkbox.", actionLabel: "Got it" },
    ],
  },
  {
    version: "1.9.11.1",
    headline: "What's New in v1.9.11.1",
    items: [
      { id: "upstream-1911", badge: "UPDATE", title: "Upstream v1.9.11 Merged", desc: "Slim avatar rail, Mobile Relay rich cards and voice dictation, unread reply dots, Android download progress and dark-mode fixes, and Windows GPU compatibility mode — with all Muse Manager customizations preserved and English only.", actionLabel: "Nice" },
      { id: "taskbar-logo-refresh", badge: "BRANDING", title: "New Logo on the Taskbar", desc: "The Windows taskbar, pinned shortcut, Start Menu and Desktop shortcuts refresh to the new Muse Manager logo on update.", actionLabel: "Nice" },
    ],
  },
  {
    version: "1.9.9-custom.9",
    headline: "What's New in v1.9.9-custom.9",
    items: [
      {
        id: "taskbar-logo-refresh",
        badge: "BRANDING",
        title: "New Logo on the Taskbar",
        desc: "The Windows taskbar, pinned shortcut, Start Menu and Desktop shortcuts now refresh to the new Muse Manager logo on update instead of keeping the previous logo cached from an older install.",
        actionLabel: "Nice",
      },
    ],
  },
  {
    version: "1.9.9-custom.8",
    headline: "What's New in v1.9.9-custom.8",
    items: [
      {
        id: "new-logo-no-wordmark",
        badge: "BRANDING",
        title: "Refreshed Muse Manager Logo",
        desc: "The logo has been refreshed: the big blue M now fills the complete rounded frame with no wordmark, showing clearly at every size \u2014 taskbar, tray, shortcuts, installer, Android, macOS and mobile.",
        actionLabel: "Nice",
      },
    ],
  },
  {
    version: "1.9.9-custom.7",
    headline: "What's New in v1.9.9-custom.7",
    items: [
      {
        id: "full-logo-everywhere",
        badge: "BRANDING",
        title: "Complete Logo Everywhere, Never Cropped",
        desc: "The full Muse Manager logo \u2014 rounded blue frame and wordmark \u2014 now shows complete with safe padding at every size: taskbar, tray, shortcuts, installer, Android launcher, macOS and mobile. Nothing is cropped anymore.",
        actionLabel: "Nice",
      },
    ],
  },
  {
    version: "1.9.9-custom.6",
    headline: "What's New in v1.9.9-custom.6",
    items: [
      {
        id: "instant-error-recovery",
        badge: "RELIABILITY",
        title: "Error Pages Now Recover Almost Instantly",
        desc: "If muse.ai shows the \"Something went wrong\" page, Muse Manager now detects it and reloads the account almost instantly, bringing you straight back to your chat instead of leaving you stuck on the error. Healthy chats, drafts and sign-in pages are never reloaded.",
        actionLabel: "Got it",
      },
    ],
  },
  {
    version: "1.9.9-custom.5",
    headline: "What's New in v1.9.9-custom.5",
    items: [
      {
        id: "windows-icon-logo",
        badge: "BRANDING",
        title: "New Logo on Taskbar and Installer",
        desc: "The Windows taskbar, tray, shortcuts and installer now use the new Muse Manager logo everywhere, including the setup wizard images.",
        actionLabel: "Nice",
      },
    ],
  },
  {
    version: "1.9.9-custom.4",
    headline: "What's New in v1.9.9-custom.4",
    items: [
      {
        id: "error-recovery-hardened",
        badge: "RELIABILITY",
        title: "Error Pages Recover Themselves",
        desc: "A stuck \"Something went wrong\" page now reloads itself within seconds, even if the account looked busy or working. Healthy chats, drafts and sign-in pages are never reloaded.",
        actionLabel: "Got it",
      },
      {
        id: "new-logo",
        badge: "BRANDING",
        title: "New Muse Manager Logo",
        desc: "The new blue Muse Manager logo now appears on the app icon, tray, Android launcher, docs and README. Account cards also got a layout fix so status badges never overlap the account name.",
        actionLabel: "Nice",
      },
    ],
  },
  {
    version: "1.9.9-custom.3",
    headline: "What's New in v1.9.9-custom.3",
    items: [
      {
        id: "new-github-home",
        badge: "UPDATES",
        title: "New GitHub Home",
        desc: "Muse Manager now lives at github.com/shantoaitools/muse-manager. In-app updates, download links and docs all point to the new home, and legacy Chinese defaults continue to migrate to English automatically.",
        actionLabel: "Got it",
      },
    ],
  },
  {
    version: "1.9.9-custom.2",
    headline: "What's New in v1.9.9-custom.2",
    items: [
      {
        id: "english-legacy-defaults",
        badge: "ENGLISH ONLY",
        title: "Legacy Defaults Now English",
        desc: "Built-in skills, quick prompts and plugin descriptions saved by older versions in Chinese or Korean are automatically migrated to English on launch. Your own custom skills and prompts are never changed.",
        actionLabel: "Got it",
      },
    ],
  },
  {
    version: "1.9.9-custom.1",
    headline: "What's New in v1.9.9-custom.1",
    items: [
      {
        id: "renamed-muse-manager",
        badge: "NEW NAME",
        title: "Now Called Muse Manager",
        desc: "The app is now Muse Manager everywhere — window, menus, installer, Android, mobile companion and docs. Same accounts, data, settings and updates; only the name changed.",
        actionLabel: "Got it",
      },
      {
        id: "updates-from-our-repo",
        badge: "UPDATES",
        title: "Updates Now Come From Our Repo",
        desc: "In-app updates on Windows, macOS and Android now check shantoaitools/muse-manager on GitHub, so custom builds update in place instead of being overwritten by upstream releases.",
        targetSelector: "#btn-open-update-modal",
        actionLabel: "Got it",
      },
      {
        id: "skill-attach",
        badge: "SKILLS",
        title: "Attach Skills to Chat",
        desc: "Click Skills beside Handoff and Transfer to pick skills from your library (or import a SKILL.md file) and attach them to the current chat with a training prompt, so Muse learns and keeps applying them.",
        targetSelector: "#btn-open-skill-picker",
        fallbackSelector: '[data-nav="accounts"]',
        actionLabel: "Got it",
      },
      {
        id: "chat-transfer",
        badge: "TRANSFER",
        title: "Transfer Chat to Another Account",
        desc: "Click Transfer beside Handoff to export this chat in full (transcript, files, progress, and next step) and automatically import it into a new chat in another signed-in account.",
        targetSelector: "#btn-transfer-chat",
        fallbackSelector: '[data-nav="accounts"]',
        actionLabel: "Got it",
      },
      {
        id: "muse-network-teams",
        badge: "NETWORK",
        title: "Muse Network Project Teams",
        desc: "Open Muse Network beside Workspace and Group Chat to connect several accounts as a project team: give each member a responsibility, split the goal into dependent tasks that run in parallel, and let one integrator combine everyone's work. Pause, resume, retry or reassign tasks anytime — on desktop, mobile and Android.",
        targetSelector: '[data-nav="network"]',
        fallbackSelector: '[data-nav="accounts"]',
        actionLabel: "Got it",
      },
      {
        id: "idle-account-restore",
        badge: "RELIABILITY",
        title: "Idle Accounts Restore Themselves",
        desc: "Accounts left idle no longer greet you with a network error or the muse.ai \"Something went wrong\" page: switching back health-checks the page and automatically reloads it to your last chat if it is stuck.",
        targetSelector: '[data-nav="accounts"]',
        actionLabel: "Got it",
      },
      {
        id: "smoother-motion-and-presentation",
        badge: "POLISH",
        title: "Smoother Motion, New Presentation",
        desc: "Modals, pickers, sheets and toasts now ease in smoothly on desktop, mobile and Android (respecting reduced-motion settings), and the project page has a new animated Muse Manager banner and README.",
        actionLabel: "Got it",
      },
      {
        id: "minimal-mode-and-hygiene",
        badge: "COMPACT",
        title: "Minimal Mode, Hygiene Audit & Same-IP Alerts",
        desc: "Hide unused topbar modules in Minimal Mode, run local read-only account hygiene checks, apply the Safe Low-Freq preset, and tune Same-IP alerts.",
        targetSelector: '[data-nav="settings"]',
        action: "open_settings",
        actionLabel: "Open Settings",
      },
      {
        id: "shortcuts-20-and-markdown-notes",
        badge: "POLISH",
        title: "1–20 Account Shortcuts & Markdown Changelogs",
        desc: "Direct shortcuts now cover accounts 1–20 (⌘1–⌘0 and ⌥⌘1–⌥⌘0), and release notes render cleanly as Markdown.",
        targetSelector: "#btn-open-update-modal",
        actionLabel: "Got it",
      },
    ],
  },
  {
    version: "1.9.11",
    headline: "What's New in v1.9.11",
    items: [
      {
        id: "rail-pulse-and-adaptive-dock",
        badge: "POLISH",
        title: "Warm Pulse Dot, Adaptive Rail & Reading Lock",
        desc: "Pre-warmed accounts gently pulse green, the slim-rail footer adapts to your account count with a circular download ring, and scrolling up stays locked during streaming.",
        targetSelector: "#btn-toggle-rail-mode",
        fallbackSelector: '[data-nav="accounts"]',
        actionLabel: "Got it",
      },
      {
        id: "windows-and-cross-platform-fixes",
        badge: "FIXES",
        title: "Windows GPU Mode & Cross-Platform Fixes",
        desc: "Added a Windows GPU / rendering compatibility mode for dual-GPU black screens, and fixed Windows per-account proxy routing, WebDAV first-sync folder creation, and Android dark-mode avatar colors.",
        targetSelector: '[data-nav="settings"]',
        action: "open_settings",
        actionLabel: "Open Settings",
      },
      {
        id: "unread-dot-and-approval-detection",
        badge: "POLISH",
        title: "Unread Reply Dot & Better Approval Detection",
        desc: "Accounts with an unread background reply now show a dot and badge in the sidebar, and browser-use / review-banner approval cards are detected more reliably.",
        targetSelector: "#btn-toggle-rail-mode",
        fallbackSelector: '[data-nav="accounts"]',
        actionLabel: "Got it",
      },
    ],
  },
  {
    version: "1.9.10",
    headline: "What's New in v1.9.10",
    items: [
      {
        id: "avatar-rail-drawer",
        badge: "NEW",
        title: "Slim Avatar Rail Drawer",
        desc: "Collapse the sidebar into a slim avatar rail with a smooth hover-intent drawer expansion and spotlight focus.",
        targetSelector: "#btn-toggle-rail-mode",
        fallbackSelector: '[data-nav="accounts"]',
        actionLabel: "Got it",
      },
      {
        id: "relay-rich-media-and-voice",
        badge: "RELAY",
        title: "Mobile Relay Rich Media, Audio & Voice Input",
        desc: "View images, audio clips, Space cards, and clickable options on Mobile Relay, with built-in voice dictation.",
        targetSelector: '[data-nav="settings"]',
        action: "open_relay",
        actionLabel: "Open Relay",
      },
    ],
  },
  {
    version: "1.9.8",
    headline: "What's New in v1.9.8",
    items: [
      {
        id: "dedicated-updates-hub",
        badge: "UPDATES",
        title: "Dedicated Topbar Updates Hub",
        desc: "Your version badge now lives right in the top-left header for instant update checks, changelogs, and one-click upgrades.",
        targetSelector: "#btn-open-update-modal",
        actionLabel: "Got it",
      },
      {
        id: "group-media-relay-and-failclosed",
        badge: "GROUPS",
        title: "Group Media Auto-Relay & Fail-Closed Side Threads",
        desc: "Generated images now automatically relay to the next agent in A2A & Commander workflows, backed by fail-closed side-thread verification and cold-start staggering.",
        targetSelector: '[data-nav="groups"]',
        action: "open_groups",
        actionLabel: "Open Groups",
      },
      {
        id: "weekly-video-limit-and-scroll-guard",
        badge: "POLISH",
        title: "Weekly Video Cooldown, 7 MiB Pre-Compression & Scroll Guard",
        desc: "Detects weekly video caps with one-click switching to video-ready accounts, compresses multi-image uploads within Muse's 8 MiB budget, and prevents scroll-jumping while reading history.",
        targetSelector: "#btn-switch-best-quota",
        fallbackSelector: '[data-nav="accounts"]',
        actionLabel: "Awesome",
      },
    ],
  },
  {
    version: "1.9.6",
    headline: "What's New in v1.9.6",
    items: [
      {
        id: "quote-and-space-handoff",
        badge: "CHAT",
        title: "Visual Quote Reply & Shared Spaces Handoff",
        desc: "Select any text in Muse chat for a sleek floating Quote Card above the composer; use Space Handoff in the chat bar to open a Shared Space in another isolated account.",
        targetSelector: "#btn-handoff-space",
        fallbackSelector: '[data-nav="accounts"]',
        actionLabel: "Got it",
      },
      {
        id: "group-telemetry-and-space",
        badge: "GROUPS",
        title: "Live Group Telemetry & Pinned Shared Space",
        desc: "Track every member's warm/queued/working/stalled status live at the top of group chats, one-click warm cold accounts, and pin a Shared Space to the room.",
        targetSelector: '[data-nav="groups"]',
        action: "open_groups",
        actionLabel: "Open Groups",
      },
      {
        id: "tools-drawer-and-backup",
        badge: "UX",
        title: "Tools Drawer & One-Click Backup/Migrate",
        desc: "Secondary tools now live cleanly in the animated Tools menu, and Backup/Migrate is one click away at the bottom-left of the Accounts sidebar.",
        targetSelector: "#btn-topbar-tools-menu",
        fallbackSelector: ".sidebar-foot-link",
        actionLabel: "Nice",
      },
      {
        id: "tray-auto-approve-and-mcp",
        badge: "AUTO",
        title: "Minimized Auto-Approve & 7 MCP Tools / MuseLink",
        desc: "Auto-approve now keeps firing even when minimized or hidden to tray; Local MCP Gateway adds file upload, media download & warmup alongside MuseLink synergy.",
        targetSelector: '[data-nav="muse_code"]',
        action: "open_muse_code",
        actionLabel: "Configure",
      },
    ],
  },
  {
    version: "1.9.5",
    headline: "What's New in v1.9.5",
    items: [
      {
        id: "local-bridge-and-gateway",
        badge: "BRIDGE",
        title: "Local Computer Bridge & Local Gateway",
        desc: "Let Muse safely access whitelisted local folders with explicit approval prompts, and connect Claude Code / Cursor / Codex to your accounts.",
        targetSelector: '[data-nav="muse_code"]',
        action: "open_muse_code",
        actionLabel: "Configure",
      },
      {
        id: "desktop-quick-send-hotkey",
        badge: "QUICK SEND",
        title: "Desktop Quick-Send & Custom Global Hotkey",
        desc: "Summon Quick-Send & region capture from anywhere with a customizable global hotkey (default ⌥⇧M / Alt+Shift+M).",
        targetSelector: "#btn-open-quick-send-subbar",
        action: "open_quick_send",
        actionLabel: "Try Now",
      },
      {
        id: "pipeline-gallery-and-breaker",
        badge: "PIPELINE",
        title: "Media Gallery & Adaptive Video Circuit-Breaker",
        desc: "Browse & batch-download generated media in one gallery; repeated video limits auto-escalate 1h→6h→24h cooldowns and failover cleanly.",
        targetSelector: "#btn-open-pipeline-subbar",
        fallbackSelector: "#btn-open-pipeline",
        action: "open_pipeline",
        actionLabel: "Open Pipeline",
      },
    ],
  },
  {
    version: "1.9.4",
    headline: "What's New in v1.9.4",
    items: [
      {
        id: "pipeline-entry-spotlight",
        badge: "NEW",
        title: "Batch Production Pipeline",
        desc: "Batch-queue prompts with staggered multi-account dispatch and automatic 7-day cooldown failover.",
        targetSelector: "#btn-open-pipeline-subbar",
        fallbackSelector: "#btn-open-pipeline",
        action: "open_pipeline",
        actionLabel: "Open now",
      },
      {
        id: "dedicated-group-threads",
        badge: "GROUPS",
        title: "Dedicated Sub-Threads & Lock",
        desc: "Routes group prompts to dedicated per-member sub-threads with 45s stall recovery.",
        targetSelector: '[data-nav="groups"]',
        action: "open_groups",
        actionLabel: "Open Groups",
      },
      {
        id: "relay-media-approval",
        badge: "RELAY",
        title: "Mobile Relay Media & Approval",
        desc: "View generated images, video previews & links on mobile; send photos, Allow/Deny tools & stop runs.",
        targetSelector: "#btn-open-relay-modal",
        action: "open_relay",
        actionLabel: "Open Relay",
      },
    ],
  },
  {
    version: "1.9.3",
    headline: "What's New in v1.9.3",
    items: [
      {
        id: "batch-pipeline",
        badge: "NEW",
        title: "Batch Production Pipeline & 7-Day Video Cooldown",
        desc: "Queue prompts with staggered multi-account dispatch, automatic cooldown & requeue on limits. Open it anytime from the topbar Pipeline button.",
        action: "open_pipeline",
        actionLabel: "Open Pipeline →",
      },
      {
        id: "group-chat-upgrades",
        badge: "GROUPS",
        title: "Compare View, Skip/Reroute & Send to Pipeline",
        desc: "Compare parallel replies side by side, adopt the best answer, skip/reroute stuck accounts, send prompts to Pipeline, search, and export redacted .md.",
        action: "open_groups",
        actionLabel: "Open Groups →",
      },
      {
        id: "auto-approve-qol",
        badge: "POLISH",
        title: "Auto-Approve v2.1 & Custom Download Folder",
        desc: "Rebuilt auto-approve with instant observer & full click dispatch, plus custom download folder and redacted diagnostics in Settings.",
        action: "open_settings",
        actionLabel: "Open Settings →",
      },
    ],
  },
];

export function normalizeVersionTag(raw: string | null | undefined): string {
  return String(raw || "").trim().replace(/^v/i, "");
}

export function getWhatsNewForVersion(version: string | null | undefined): WhatsNewRelease | null {
  const norm = normalizeVersionTag(version);
  if (!norm) return null;
  return WHATS_NEW_RELEASES.find((r) => normalizeVersionTag(r.version) === norm) ?? null;
}

export function getLatestWhatsNew(): WhatsNewRelease {
  return WHATS_NEW_RELEASES[0];
}

export function shouldAutoShowWhatsNew(
  currentVersion: string | null | undefined,
  lastSeenVersion: string | null | undefined
): boolean {
  const cur = normalizeVersionTag(currentVersion);
  if (!cur) return false;
  if (!getWhatsNewForVersion(cur)) return false;
  return normalizeVersionTag(lastSeenVersion) !== cur;
}
