import {
  buildPairingShareUrl,
  clearConnection,
  consumeUrlPairing,
  loadSavedConnection,
  parsePairingInput,
  RelayTransport,
  saveConnection,
  syncUrlHash,
  type ConnectionConfig,
  type TransportStatus,
} from "./transport";
import { listTransferTargets } from "../shared/transfer";
import {
  MAX_SKILL_ATTACH,
  filterSkillsForAttach,
  isSkillAttachSelectable,
  normalizeSkillAttachSelection,
  toggleSkillAttachSelection,
} from "../shared/skill-attach";
import {
  RELAY_TRANSFER_POLL_INTERVAL_MS,
  isRelayTransferPollTimedOut,
  isRelayTransferTerminal,
  normalizeRelayTransferJob,
  shouldShowRelayTransferStage,
  validateRelaySkillImport,
  type RelayTransferJob,
} from "../shared/mobile-relay";
import * as networkOpsApi from "../shared/network-ops";
import { initials } from "./initials";
import { groupBubbleBody } from "./group-bubble";

interface QuotaDetail {
  planLabel: string;
  planValue: string;
  planSubtext: string | null;
  planUsedPercent: number | null;
  extraLabel: string | null;
  extraValue: string | null;
  extraSubtext: string | null;
  extraUsedPercent: number | null;
}

interface MobileAccount {
  id: string;
  alias: string;
  email: string | null;
  avatarUrl: string | null;
  authState: "unknown" | "authenticated" | "logged_out";
  botState: "idle" | "working" | "needs_auth";
  quotaText: string | null;
  quotaPercent: number | null;
  quotaDetail: QuotaDetail | null;
  pinned?: boolean;
  tags?: string[];
  warm?: boolean;
}

interface MobileGroupMember {
  kind: string;
  id: string;
  name: string;
}

interface MobileGroupMessage {
  id: string;
  role: "user" | "member";
  senderName: string;
  content: string;
  status: string;
  error?: string | null;
  createdAtMs: number;
}

interface MobileGroup {
  id: string;
  name: string;
  workflowMode: string;
  members: MobileGroupMember[];
  messageCount: number;
  lastPreview: string;
  messages?: MobileGroupMessage[];
}

interface RelaySkill {
  id: string;
  name: string;
  slug: string;
  description: string;
  category: string;
  enabled: boolean;
  scope?: string;
}

interface RelaySkillsData {
  skills: RelaySkill[];
  imported?: number;
  skill?: RelaySkill;
}

interface RelayAttachSkillsResult {
  ok: boolean;
  method: "file" | "content";
  skillNames: string[];
  accountId?: string;
}

interface QuickPrompt {
  id: string;
  label: string;
  content: string;
}

interface RelaySnapshot {
  hostName: string;
  platform: string;
  appVersion: string;
  activeAccountId: string | null;
  accounts: MobileAccount[];
  groups: MobileGroup[];
  quickPrompts: QuickPrompt[];
  ts: number;
}

interface ChatVideo {
  poster?: string;
  url?: string;
  isBlob?: boolean;
}

interface ChatLink {
  label: string;
  url: string;
}

interface ChatCard {
  kind: "space" | "file" | "card";
  title: string;
  subtitle?: string;
  badge?: string;
  href?: string;
}

interface ChatAudio {
  url?: string;
  durationSec?: number;
  isBlob?: boolean;
}

interface ChatMessage {
  role: "user" | "assistant";
  content: string;
  images?: string[];
  videos?: ChatVideo[];
  audios?: ChatAudio[];
  links?: ChatLink[];
  cards?: ChatCard[];
  options?: string[];
}

interface RelayChatData {
  accountId: string;
  title: string;
  url: string;
  isGenerating: boolean;
  hasPendingApproval: boolean;
  approvalDetail?: string;
  messages: ChatMessage[];
}

interface PendingPhotoAttachment {
  id: string;
  name: string;
  mimeType: string;
  dataUrl: string;
}

interface RelayThreadItem {
  id: string;
  title: string;
  preview?: string;
  href?: string;
  active?: boolean;
  unread?: boolean;
  isSideChat?: boolean;
}

interface RelayNavTab {
  label: string;
  href?: string;
  pathname?: string;
  active?: boolean;
  unread?: boolean;
}

interface RelayThreadsData {
  accountId: string;
  url: string;
  title: string;
  threads: RelayThreadItem[];
  sideChats?: RelayThreadItem[];
  spaces?: RelayThreadItem[];
  navTabs: RelayNavTab[];
  newSideChatLabel?: string;
  newSpaceLabel?: string;
}

interface RelaySpacesListData {
  accountId: string;
  title: string;
  url: string;
  spaces: RelayThreadItem[];
  items?: RelaySectionItem[];
  actions?: { label: string }[];
  navTabs?: RelayNavTab[];
  newSpaceLabel?: string;
  summaryText?: string;
}

interface RelaySpaceDetailData {
  accountId: string;
  title: string;
  url: string;
  tabs?: RelaySectionTab[];
  items: RelaySectionItem[];
  actions: { label: string }[];
  summaryText?: string;
  spaceHtml?: string;
  spaceCss?: string;
  spaceLinks?: string[];
  spaceBaseUrl?: string;
  spaceHtmlClass?: string;
  spaceHtmlTheme?: string;
  spaceHtmlStyle?: string;
  spaceIsFullDoc?: boolean;
  visibleTextLen?: number;
  spaceBg?: string;
  spaceColor?: string;
  spaceSource?: string;
  hasIframe?: boolean;
  hasCrossOriginIframe?: boolean;
  snapshotDataUrl?: string;
  cropRect?: { x: number; y: number; w: number; h: number } | null;
  hasComposer?: boolean;
  isGenerating?: boolean;
  messages?: ChatMessage[];
  diag?: {
    iframeCount?: number;
    childFrames?: number;
    hasSrcdoc?: boolean;
    mainIsChatLike?: boolean;
    source?: string;
  };
}

interface RelaySectionTab {
  label: string;
  href?: string;
  active?: boolean;
}

interface RelaySectionItem {
  title: string;
  subtitle?: string;
  href?: string;
  isToggle?: boolean;
  checked?: boolean;
}

interface RelaySectionData {
  accountId: string;
  section: string;
  isDialog?: boolean;
  title: string;
  url: string;
  tabs?: RelaySectionTab[];
  items: RelaySectionItem[];
  actions: { label: string }[];
  navTabs?: RelayNavTab[];
  summaryText?: string;
}

interface RelayMobileMirrorData {
  accountId: string;
  title: string;
  url: string;
  width: number;
  height: number;
  snapshotDataUrl?: string;
  frameHash?: string;
  unchanged?: boolean;
}

type ViewMode =
  | "account_chat"
  | "spaces"
  | "groups"
  | "group_chat"
  | "network"
  | "network_project"
  | "account_settings"
  | "relay_settings";

// ---- Muse Network (relay.network* project team) ----
type NetworkProjectStatus =
  | "draft"
  | "ready"
  | "running"
  | "paused"
  | "done"
  | "failed"
  | "cancelled";
type NetworkMemberRole = "worker" | "integrator" | "coordinator";
type NetworkTaskStatus = "pending" | "running" | "done" | "failed" | "blocked";

interface NetworkMember {
  accountId: string;
  alias: string;
  responsibility: string;
  role: NetworkMemberRole;
  skillIds: string[];
}

interface NetworkTask {
  id: string;
  title: string;
  instructions: string;
  assigneeAccountId: string;
  dependsOn: string[];
  status: NetworkTaskStatus;
  result: string;
  error: string;
  skillIds: string[];
}

interface NetworkActivityEntry {
  atMs: number;
  message: string;
}

interface NetworkProject {
  id: string;
  name: string;
  goal: string;
  status: NetworkProjectStatus;
  members: NetworkMember[];
  tasks: NetworkTask[];
  finalResult: string;
  activityLog: NetworkActivityEntry[];
  createdAtMs: number;
  updatedAtMs: number;
}

interface NetworkProjectSummary {
  id: string;
  name: string;
  goal: string;
  status: NetworkProjectStatus;
  memberCount: number;
  taskCounts: Record<string, number>;
  updatedAtMs: number;
}

const LAST_ACC_KEY = "muse_mobile_last_account_v1";
const GITHUB_REPO_URL = "https://github.com/shantoaitools/muse-manager";
const GITHUB_SVG = `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 .5C5.65.5.5 5.65.5 12c0 5.08 3.29 9.39 7.86 10.91.57.1.78-.25.78-.55v-1.94c-3.2.7-3.87-1.54-3.87-1.54-.52-1.33-1.28-1.68-1.28-1.68-1.04-.71.08-.7.08-.7 1.15.08 1.76 1.18 1.76 1.18 1.03 1.76 2.69 1.25 3.35.96.1-.74.4-1.25.73-1.54-2.55-.29-5.23-1.28-5.23-5.68 0-1.25.45-2.28 1.18-3.08-.12-.29-.51-1.46.11-3.04 0 0 .97-.31 3.17 1.18a10.9 10.9 0 0 1 5.76 0c2.2-1.49 3.17-1.18 3.17-1.18.62 1.58.23 2.75.11 3.04.74.8 1.18 1.83 1.18 3.08 0 4.41-2.69 5.39-5.25 5.67.41.36.78 1.06.78 2.13v3.16c0 .31.21.66.79.55A11.5 11.5 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5Z"/></svg>`;

let transport: RelayTransport | null = null;
let transportStatus: TransportStatus = { connected: false, hostOnline: false, latencyMs: null, error: null };
let snapshot: RelaySnapshot | null = null;
let viewMode: ViewMode = "account_chat";
let openAccountId: string | null = null;
let openGroupId: string | null = null;
let switcherOpen = false;
let threadsDrawerOpen = false;
let threadsLoading = false;
let sectionLoading = false;
let quickPromptsOpen = false;
let chatCache = new Map<string, RelayChatData>();
let threadsCache = new Map<string, RelayThreadsData>();
let spacesListCache = new Map<string, RelaySpacesListData>();
let mobileMirrorCache = new Map<string, RelayMobileMirrorData>();
let mobileMirrorSupported: boolean | null = null;
let mobileMirrorBusy = false;
let mobileMirrorInFlight = false;
let mobileMirrorSeq = 0;
let mobileMirrorFollowupTimer: number | null = null;
let activeSpaceDetail: RelaySpaceDetailData | null = null;
let spaceViewMode: "native" | "snapshot" = "native";
let spaceInteracting = false;
let spaceOpenSeq = 0;
let spaceInteractSeq = 0;
let spaceBridgeNonce = "";

function resetSpaceUiState(): void {
  spaceOpenSeq += 1;
  spaceInteractSeq += 1;
  activeSpaceDetail = null;
  sectionLoading = false;
  spaceInteracting = false;
}
let sectionCache = new Map<string, RelaySectionData>();
let optimisticUserMsg = new Map<string, { text: string; atMs: number }>();
let groupCache = new Map<string, MobileGroup>();
let sending = false;
let toastMsg: string | null = null;
let toastTimer: number | null = null;
let pollTimer: number | null = null;
let lastRenderedChatFp = "";
let lastRenderedGroupFp = "";
let lastRenderedSnapFp = "";
let pendingPhotos: PendingPhotoAttachment[] = [];
let lightboxImageSrc: string | null = null;
// Mobile Transfer (relay.transferChat + relay.transferStatus polling)
let transferPickerOpen = false;
let transferJob: RelayTransferJob | null = null;
let transferPollTimer: number | null = null;
let transferPollInFlight = false;
let transferPollStartedAtMs = 0;
let transferPollFailures = 0;
let transferBannerDismissedForId = "";
// Mobile Skills picker (relay.listSkills / importSkill / attachSkills)
let skillPickerOpen = false;
let skillPickerLoading = false;
let skillPickerImporting = false;
let skillAttachInFlight = false;
let relaySkills: RelaySkill[] = [];
let skillPickerQuery = "";
let skillPickerSelectedIds: string[] = [];
// Muse Network (relay.networkList/Get/Save/Delete/Run/Plan/Control)
let networkProjects: NetworkProjectSummary[] = [];
let networkListLoading = false;
let networkListLoaded = false;
let networkListError = "";
let networkProject: NetworkProject | null = null;
let networkProjectLoading = false;
let networkBusyAction = "";
let networkPlanning = false;
let networkPlanningStartedAtMs = 0;
let networkPlanningDeadlineMs = 0;
let networkPollTimer: number | null = null;
let networkPollInFlight = false;
let networkPollFailures = 0;
let networkProjectDraft: NetworkProject | null = null;
let networkTaskDraft: NetworkTask | null = null;
let networkReassignTaskId = "";
let networkSkillTarget: { kind: "member" | "task"; accountId?: string } | null = null;
let networkSkillSelectedIds: string[] = [];
let networkSkillQuery = "";
let networkSkillsLoading = false;
// Muse Network operations (localStorage muse.networkOps.v1)
let opsTab: OpsTab = "projects";
let opsState: OpsState | null = null;
let opsBusinessFilter = "";
let opsDatePreset = "all";
let opsExpertQuery = "";
let opsReportText = "";

function esc(s: string): string {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function safeImageDataUrl(raw?: string | null): string {
  const s = String(raw || "").trim();
  return /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(s) ? s : "";
}

function safeChatImageUrl(raw?: string | null): string {
  const s = String(raw || "").trim();
  if (/^https?:\/\/[^\s"'<>]+$/i.test(s)) return s;
  return safeImageDataUrl(s);
}

function sanitizeCssValue(raw?: string | null): string {
  const s = String(raw || "").trim();
  if (!s || /[<>;{}()\\]|url\s*\(|expression\s*\(/i.test(s)) return "";
  return s.slice(0, 64);
}

function sanitizeSpaceHtml(raw: string, isFullDoc: boolean): string {
  const cleaned = String(raw || "").replace(/\[\[hatch_widget:[^\]]+\]\]/gi, "");
  try {
    const parser = new DOMParser();
    const doc = parser.parseFromString(cleaned, "text/html");
    doc.querySelectorAll("script, iframe, object, embed, applet, frame, frameset, meta[http-equiv], base").forEach((el) => el.remove());
    doc.querySelectorAll("*").forEach((el) => {
      for (const attr of Array.from(el.attributes)) {
        const name = attr.name.toLowerCase();
        const val = attr.value.trim();
        if (name.startsWith("on") || name === "srcdoc") {
          el.removeAttribute(attr.name);
        } else if (
          (name === "href" || name === "src" || name === "action" || name === "formaction" || name === "xlink:href") &&
          /^(?:javascript|vbscript|data:text\/html):/i.test(val.replace(/[\s\u0000-\u001f]+/g, ""))
        ) {
          el.removeAttribute(attr.name);
        }
      }
    });
    if (isFullDoc) {
      return `<!doctype html>\n${doc.documentElement.outerHTML}`;
    }
    return doc.body.innerHTML;
  } catch {
    return esc(cleaned);
  }
}

function nextSpaceBridgeNonce(): string {
  const bytes = new Uint8Array(12);
  if (typeof crypto !== "undefined" && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("") || String(Date.now());
}

function renderMarkdownLite(raw: string): string {
  const cleaned = String(raw || "").replace(/\[\[hatch_widget:[^\]]+\]\]/gi, "").trim();
  const placeholders: string[] = [];
  const hold = (snippet: string): string => {
    const idx = placeholders.length;
    placeholders.push(snippet);
    return `\u0000HOLD${idx}\u0000`;
  };
  let html = esc(cleaned);
  html = html.replace(/```([\s\S]*?)```/g, (_m, code) => hold(`<pre><code>${code.trim()}</code></pre>`));
  html = html.replace(/`([^`\n]+)`/g, (_m, code) => hold(`<code>${code}</code>`));
  html = html.replace(/\[([^\]]{1,120})\]\((https?:\/\/[^\s<>"')]+)\)/g, (_m, label, url) =>
    hold(`<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`)
  );
  html = html.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");
  html = html.replace(
    /(https?:\/\/[^\s<>"')]+)/g,
    '<a href="$1" target="_blank" rel="noopener noreferrer">$1</a>'
  );
  return html.replace(/\u0000HOLD(\d+)\u0000/g, (_m, idx) => placeholders[Number(idx)] ?? "");
}

function renderApprovalBannerHtml(needsApproval: boolean, detail?: string): string {
  if (!needsApproval) return "";
  const cleanDetail = String(detail || "").trim().slice(0, 220);
  return `<div class="approval-banner">
    <div class="approval-info">
      <div class="approval-title">⚠️ This account has a tool approval awaiting confirmation</div>
      ${cleanDetail ? `<div class="approval-detail">${esc(cleanDetail)}</div>` : ""}
    </div>
    <div class="approval-actions">
      <button class="btn sm" id="btn-deny-pending">Deny</button>
      <button class="btn sm primary" id="btn-approve-pending">Allow</button>
    </div>
  </div>`;
}

async function compressPhotoFile(file: File): Promise<PendingPhotoAttachment | null> {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onerror = () => resolve(null);
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => resolve(null);
      img.onload = () => {
        try {
          const maxSide = 1200;
          const scale = Math.min(1, maxSide / Math.max(img.width || 1, img.height || 1));
          const cw = Math.max(1, Math.round((img.width || 1) * scale));
          const ch = Math.max(1, Math.round((img.height || 1) * scale));
          const canvas = document.createElement("canvas");
          canvas.width = cw;
          canvas.height = ch;
          const ctx = canvas.getContext("2d");
          if (!ctx) { resolve(null); return; }
          ctx.drawImage(img, 0, 0, cw, ch);
          const dataUrl = canvas.toDataURL("image/jpeg", 0.8);
          if (!dataUrl || !dataUrl.startsWith("data:image/")) { resolve(null); return; }
          resolve({
            id: `mob_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
            name: (file.name || "photo.jpg").replace(/\.[^.]+$/, "") + ".jpg",
            mimeType: "image/jpeg",
            dataUrl,
          });
        } catch {
          resolve(null);
        }
      };
      img.src = String(reader.result || "");
    };
    reader.readAsDataURL(file);
  });
}

function showToast(msg: string, ms = 2200): void {
  toastMsg = msg;
  renderToast();
  if (toastTimer) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    toastMsg = null;
    renderToast();
  }, ms);
}

function renderToast(): void {
  let el = document.getElementById("muse-mobile-toast");
  if (!toastMsg) {
    el?.remove();
    return;
  }
  if (!el) {
    el = document.createElement("div");
    el.id = "muse-mobile-toast";
    el.className = "toast";
    document.body.appendChild(el);
  }
  el.textContent = toastMsg;
}

function saveLastAccountId(id: string): void {
  try {
    localStorage.setItem(LAST_ACC_KEY, id);
  } catch {
    // ignore
  }
}

function loadLastAccountId(): string | null {
  try {
    return localStorage.getItem(LAST_ACC_KEY);
  } catch {
    return null;
  }
}

function getSortedAccounts(): MobileAccount[] {
  const accounts = snapshot?.accounts ?? [];
  return [...accounts].sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)));
}

function ensureActiveAccountSelected(): void {
  const accounts = getSortedAccounts();
  if (accounts.length === 0) {
    openAccountId = null;
    return;
  }
  if (openAccountId && accounts.some((a) => a.id === openAccountId)) return;
  const saved = loadLastAccountId();
  if (saved && accounts.some((a) => a.id === saved)) {
    openAccountId = saved;
    return;
  }
  if (snapshot?.activeAccountId && accounts.some((a) => a.id === snapshot!.activeAccountId)) {
    openAccountId = snapshot.activeAccountId;
    return;
  }
  openAccountId = accounts[0].id;
}

function connDotClass(): string {
  if (!transport) return "";
  if (transportStatus.connected && transportStatus.hostOnline) return "ok";
  if (transportStatus.connected) return "warn";
  return "err";
}

function accountDotClass(acc: MobileAccount): string {
  if (acc.botState === "needs_auth") return "warn";
  if (acc.botState === "working") return "working";
  if (acc.authState === "authenticated") return "ok";
  if (acc.authState === "logged_out") return "err";
  return "";
}

function accountQuotaBrief(acc: MobileAccount): { pct: number; label: string; isExtra: boolean } {
  const q = acc.quotaDetail;
  if (q) {
    const basePct = q.planUsedPercent ?? acc.quotaPercent ?? 0;
    if (basePct >= 99 && q.extraLabel) {
      return {
        pct: q.extraUsedPercent ?? 0,
        label: `Base full · Extra ${q.extraUsedPercent ?? 0}%`,
        isExtra: true,
      };
    }
    return {
      pct: basePct,
      label: `${q.planLabel || "Base"} ${basePct}%`,
      isExtra: false,
    };
  }
  const p = acc.quotaPercent ?? 0;
  return { pct: p, label: acc.quotaText || (acc.quotaPercent != null ? `Used ${p}%` : "Online"), isExtra: false };
}

function autoResizeTextarea(el: HTMLTextAreaElement): void {
  el.style.height = "auto";
  el.style.height = `${Math.min(118, Math.max(32, el.scrollHeight))}px`;
}

function buildAccountMessagesHtml(acc: MobileAccount): { html: string; fp: string; isWorking: boolean; needsApproval: boolean; approvalDetail: string } {
  const chat = chatCache.get(acc.id);
  const opt = optimisticUserMsg.get(acc.id);
  const msgs: ChatMessage[] = [...(chat?.messages ?? [])];
  if (opt && Date.now() - opt.atMs < 45000) {
    const alreadyIn = msgs.some((m) => m.role === "user" && m.content.trim() === opt.text.trim());
    if (!alreadyIn) msgs.push({ role: "user", content: opt.text });
  }
  const isWorking = Boolean(chat?.isGenerating || acc.botState === "working");
  const needsApproval = Boolean(chat?.hasPendingApproval || acc.botState === "needs_auth");
  const approvalDetail = String(chat?.approvalDetail || "").trim();
  const mediaSig = msgs
    .map(
      (m) =>
        `${m.images?.length || 0}:${m.videos?.length || 0}:${m.audios?.length || 0}/${m.audios?.filter((a) => Boolean(a.url)).length || 0}:${m.cards?.length || 0}:${m.options?.length || 0}:${m.links?.length || 0}`
    )
    .join(",");
  const fp = `${acc.id}|${isWorking ? 1 : 0}|${needsApproval ? 1 : 0}|${approvalDetail.slice(0, 40)}|${msgs.length}|${mediaSig}|${msgs[msgs.length - 1]?.content.slice(-80) || ""}|${chat ? 1 : 0}`;

  if (!chat && msgs.length === 0) {
    return {
      fp,
      isWorking,
      needsApproval,
      approvalDetail,
      html: `
        <div class="skeleton-wrap">
          <div class="skel-bubble" style="width:68%;align-self:flex-start"></div>
          <div class="skel-bubble" style="width:52%;align-self:flex-end"></div>
          <div class="skel-bubble" style="width:76%;align-self:flex-start;height:66px"></div>
        </div>
      `,
    };
  }

  const body =
    msgs.length === 0
      ? `<div class="empty-state">
          <div>No messages in this conversation yet; send one to get started</div>
          <button class="btn sm" id="btn-sync-history-empty" style="margin-top:12px">↻ Resync History</button>
        </div>`
      : `<div class="history-top-bar">
            <button class="history-pill-btn" id="btn-load-earlier">↑ Load Earlier History</button>
          </div>` +
        msgs
          .map((m, idx) => {
            const prevRole = idx > 0 ? msgs[idx - 1].role : null;
            const showSender = prevRole !== m.role;
            const imgsHtml =
              Array.isArray(m.images) && m.images.length > 0
                ? `<div class="msg-imgs">${m.images
                    .map((src) => safeChatImageUrl(src))
                    .filter(Boolean)
                    .map((src) => `<img class="msg-img" src="${esc(src)}" alt="" loading="lazy" />`)
                    .join("")}</div>`
                : "";
            const videosHtml =
              Array.isArray(m.videos) && m.videos.length > 0
                ? `<div class="msg-videos">${m.videos
                    .map((v) => {
                      const poster = safeChatImageUrl(v.poster);
                      const vUrl = v.url && /^https?:\/\/[^\s"'<>]+$/i.test(v.url) ? v.url : "";
                      if (vUrl) {
                        return `<div class="msg-video-card"><video class="msg-video" controls playsinline preload="metadata"${poster ? ` poster="${esc(poster)}"` : ""} src="${esc(vUrl)}"></video></div>`;
                      }
                      return `<div class="msg-video-card">${poster ? `<img class="msg-img" src="${esc(poster)}" alt="" loading="lazy" />` : ""}<div class="msg-video-badge">🎬 Video generated · view or download the original on your computer</div></div>`;
                    })
                    .join("")}</div>`
                : "";
            const audiosHtml =
              Array.isArray(m.audios) && m.audios.length > 0
                ? `<div class="msg-audios">${m.audios
                    .map((a) => {
                      const aUrl =
                        a.url &&
                        (/^https?:\/\/[^\s"'<>]+$/i.test(a.url) ||
                          /^data:audio\/[a-z0-9.+-]+(?:;[a-z0-9.=_-]+)*;base64,[A-Za-z0-9+/=]+$/i.test(a.url))
                          ? a.url
                          : "";
                      const durLabel = a.durationSec && a.durationSec > 0 ? `${a.durationSec}"` : "";
                      if (aUrl) {
                        return `<div class="msg-audio-card"><audio class="msg-audio" controls preload="metadata" src="${esc(aUrl)}"></audio></div>`;
                      }
                      return `<div class="msg-audio-card fallback"><span class="msg-audio-wave">${VOICE_WAVE_SVG}</span><span>Voice message${durLabel ? ` · ${durLabel}` : ""} · Listen on desktop</span></div>`;
                    })
                    .join("")}</div>`
                : "";
            const linksHtml =
              Array.isArray(m.links) && m.links.length > 0
                ? `<div class="msg-links">${m.links
                    .filter((l) => l && typeof l.url === "string" && /^https?:\/\/[^\s"'<>]+$/i.test(l.url))
                    .map((l) => `<a class="msg-link-chip" href="${esc(l.url)}" target="_blank" rel="noopener noreferrer">🔗 ${esc(l.label || l.url)}</a>`)
                    .join("")}</div>`
                : "";
            const cardsHtml =
              Array.isArray(m.cards) && m.cards.length > 0
                ? `<div class="msg-cards">${m.cards
                    .map((c) => {
                      const isSpace = c.kind === "space";
                      const badge = esc(c.badge || (isSpace ? "Space" : "FILE"));
                      const safeHref = c.href && /^https?:\/\/[^\s"'<>]+$/i.test(c.href) ? c.href : "";
                      const sub = c.subtitle ? `<div class="msg-card-sub">${esc(c.subtitle)}</div>` : "";
                      if (isSpace) {
                        return `<button type="button" class="msg-rich-card is-space" data-relay-open-space-href="${esc(safeHref)}" data-relay-open-space-title="${esc(c.title)}"><span class="msg-card-badge space">${badge}</span><span class="msg-card-body"><span class="msg-card-title">${esc(c.title)}</span>${sub}</span><span class="msg-card-arrow">›</span></button>`;
                      }
                      return `<div class="msg-rich-card is-file"><span class="msg-card-badge file">${badge}</span><span class="msg-card-body"><span class="msg-card-title">${esc(c.title)}</span>${sub}</span></div>`;
                    })
                    .join("")}</div>`
                : "";
            const optionsHtml =
              m.role === "assistant" && Array.isArray(m.options) && m.options.length > 0
                ? `<div class="msg-options">${m.options
                    .map((opt) => `<button type="button" class="msg-option-pill" data-relay-option="${esc(opt)}">${esc(opt)}</button>`)
                    .join("")}</div>`
                : "";
            const textHtml = m.content ? renderMarkdownLite(m.content) : "";
            const roleCls = m.role === "user" ? "user" : "assistant";
            const senderHtml = showSender
              ? roleCls === "assistant"
                ? `<div class="msg-sender">
                    <span class="msg-mini-av">${acc.avatarUrl ? `<img src="${esc(acc.avatarUrl)}" alt="" />` : esc(initials(acc.alias))}</span>
                    <span>${esc(acc.alias)}</span>
                  </div>`
                : `<div class="msg-sender user-side"><span>Me</span></div>`
              : "";
            return `
            <div class="msg-row ${roleCls}">
              ${senderHtml}
              <div class="bubble">${textHtml}${imgsHtml}${videosHtml}${audiosHtml}${cardsHtml}${linksHtml}${optionsHtml}</div>
            </div>
          `;
          })
          .join("");

  const workingHtml = isWorking
    ? `<div class="msg-row assistant">
        <div class="bubble" style="display:inline-flex;align-items:center;gap:9px;color:var(--text-muted)">
          <span class="typing-dots"><i></i><i></i><i></i></span>
          <span style="font-size:13.5px">Muse is thinking…</span>
          <button class="btn-stop-gen" id="btn-stop-generation" type="button">■ Stop</button>
        </div>
      </div>`
    : "";

  return { fp, isWorking, needsApproval, approvalDetail, html: body + workingHtml };
}

function buildGroupMessagesHtml(grp: MobileGroup | undefined): { html: string; fp: string } {
  const msgs = grp?.messages ?? [];
  const last = msgs[msgs.length - 1];
  const fp = `${grp?.id || ""}|${msgs.length}|${last?.status || ""}|${last?.content.slice(-80) || ""}`;
  if (msgs.length === 0) {
    return { fp, html: `<div class="empty-state">No group messages yet; @mention a member below or just send</div>` };
  }
  const html = msgs
    .map((m) => {
      const isUser = m.role === "user";
      const statusTag =
        m.status === "streaming" || m.status === "pending"
          ? `<span class="badge working"><span class="pulse-dot"></span>Replying</span>`
          : m.status === "error" || m.status === "needs_auth"
            ? `<span class="badge err">${m.status === "needs_auth" ? "Needs Approval" : "Failed"}</span>`
            : "";
      // Member replies keep their original text; Muse Manager's own placeholder / error
      // text is English.
      const body = groupBubbleBody(m);
      return `
        <div class="msg-row ${isUser ? "user" : "assistant"}">
          ${!isUser ? `<div class="msg-sender">${esc(m.senderName)} ${statusTag}</div>` : ""}
          <div class="bubble">${renderMarkdownLite(body.text)}</div>
        </div>
      `;
    })
    .join("");
  return { fp, html };
}

function renderBrandBar(): string {
  const modeTxt = !transport
    ? "Mobile Relay"
    : transportStatus.hostOnline
      ? `${transport.config.mode === "relay" ? "E2EE" : "LAN"}${transportStatus.latencyMs != null ? ` · ${transportStatus.latencyMs}ms` : ""}`
      : transportStatus.error
        ? "Reconnecting"
        : "Connecting";
  return `
    <div class="brand-bar">
      <div class="brand-bar-left">
        <img class="brand-mini-ico" src="./icon-192.png" alt="" />
        <span class="brand-title">Muse Manager</span>
      </div>
      <div class="brand-bar-right">
        ${
          transport
            ? `<button class="brand-status-pill ${viewMode === "relay_settings" ? "active" : ""}" id="btn-open-relay-settings" title="Mobile Relay connection settings" aria-label="Relay connection settings">
                <span class="conn-dot ${connDotClass()}"></span>
                <span id="brand-status-text">${esc(modeTxt)}</span>
              </button>`
            : `<span class="brand-status-pill">
                <span class="conn-dot ${connDotClass()}"></span>
                <span>${esc(modeTxt)}</span>
              </span>`
        }
        <a class="brand-gh-link" href="${GITHUB_REPO_URL}" target="_blank" rel="noopener noreferrer" title="Muse Manager GitHub" aria-label="GitHub open-source repo">
          ${GITHUB_SVG}
        </a>
      </div>
    </div>
  `;
}

function renderBottomTabBar(): string {
  if (!transport) return "";
  const grpCount = snapshot?.groups.length ?? 0;
  const isChat = viewMode === "account_chat";
  const isSpaces = viewMode === "spaces";
  const isGroups = viewMode === "groups" || viewMode === "group_chat";
  const isNetwork = viewMode === "network" || viewMode === "network_project";
  const networkRunning = networkProjects.some((p) => p.status === "running");
  const isAccSettings = viewMode === "account_settings";
  return `
    <nav class="bottom-tabbar" aria-label="Muse navigation">
      <button class="tabbar-btn ${isChat ? "active" : ""}" data-nav-tab="account_chat">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>
        <span>Chat</span>
      </button>
      <button class="tabbar-btn ${isSpaces ? "active" : ""}" data-nav-tab="spaces">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="7" height="7" x="3" y="3" rx="1.5"/><rect width="7" height="7" x="14" y="3" rx="1.5"/><rect width="7" height="7" x="14" y="14" rx="1.5"/><rect width="7" height="7" x="3" y="14" rx="1.5"/></svg>
        <span>Spaces</span>
      </button>
      <button class="tabbar-btn ${isGroups ? "active" : ""}" data-nav-tab="groups">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>
        ${grpCount > 0 ? `<span class="tabbar-badge">${grpCount}</span>` : ""}
        <span>Group Chat</span>
      </button>
      <button class="tabbar-btn ${isNetwork ? "active" : ""}" data-nav-tab="network">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="5" r="2.5"/><circle cx="5" cy="19" r="2.5"/><circle cx="19" cy="19" r="2.5"/><path d="M10.8 7.2 6.4 16.8M13.2 7.2l4.4 9.6M7.5 19h9"/></svg>
        ${networkRunning ? `<span class="tabbar-badge">●</span>` : ""}
        <span>Muse Network</span>
      </button>
      <button class="tabbar-btn ${isAccSettings ? "active" : ""}" data-nav-tab="account_settings">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
        <span>Account Settings</span>
      </button>
    </nav>
  `;
}

function renderThreadsDrawerSheet(): string {
  if (!threadsDrawerOpen) return "";
  const acc = openAccountId ? snapshot?.accounts.find((a) => a.id === openAccountId) : null;
  const tData = openAccountId ? threadsCache.get(openAccountId) : null;
  const threads = tData?.threads ?? [];
  const newLabel = tData?.newSideChatLabel ? `+ ${tData.newSideChatLabel.replace(/^\+\s*/, "")}` : "+ New Chat";

  return `
    <div class="switcher-backdrop" id="threads-backdrop"></div>
    <div class="switcher-sheet" role="dialog" aria-modal="true" aria-label="Side chat list">
      <div class="sheet-grabber-wrap" id="btn-close-threads">
        <div class="sheet-grabber"></div>
      </div>
      <div class="switcher-panel-head">
        <div class="switcher-panel-title">
          <span>Side Chats · ${esc(acc?.alias || "Muse")}</span>
        </div>
        <div style="display:flex;gap:6px;align-items:center">
          <button class="btn sm" id="btn-drawer-new-chat" data-new-side-label="${esc(tData?.newSideChatLabel || "")}">${esc(newLabel)}</button>
          <button class="icon-btn" id="btn-drawer-refresh-threads" style="width:30px;height:30px" title="Refresh side chat list" aria-label="Refresh side chats">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
          </button>
        </div>
      </div>
      <div class="switcher-list">
        ${
          threadsLoading && threads.length === 0
            ? `<div class="empty-state" style="padding:24px 12px">Syncing side chat list from your computer…</div>`
            : threads.length === 0
              ? `<div class="empty-state" style="padding:20px 12px">
                  <div>No side chats for this account yet; use the top-right to create or refresh</div>
                </div>`
              : threads
                  .map(
                    (t, i) => `
                  <button class="thread-item ${t.active ? "active" : ""}" data-select-thread-idx="${i}" data-thread-href="${esc(t.href || "")}" data-thread-label="${esc(t.title)}">
                    <div class="thread-ico">
                      ${
                        t.isSideChat
                          ? `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/></svg>`
                          : `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="m3 9 9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>`
                      }
                      ${t.unread ? `<span class="unread-dot" style="top:-2px;right:-2px"></span>` : ""}
                    </div>
                    <div class="thread-meta">
                      <div class="thread-title">${esc(t.title)}</div>
                      ${t.preview ? `<div class="thread-sub">${esc(t.preview)}</div>` : ""}
                    </div>
                    ${
                      t.active
                        ? `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--primary)" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>`
                        : ""
                    }
                  </button>
                `
                  )
                  .join("")
        }
      </div>
      <div class="switcher-foot">
        <button class="sw-foot-btn" id="btn-drawer-go-main">💬 Main Chat</button>
        <button class="sw-foot-btn" id="btn-drawer-go-spaces">🗂️ Spaces</button>
        <button class="sw-foot-btn" id="btn-drawer-go-acc-settings">⚙️ Account Settings</button>
      </div>
    </div>
  `;
}

function renderPairingScreen(): string {
  return `
    <header class="app-header">
      ${renderBrandBar()}
      <div class="header-main-row">
        <div class="header-left">
          <div class="avatar sm" style="background:transparent"><img src="./icon-192.png" alt="Muse Manager" /></div>
          <div>
            <div class="header-title">Mobile Relay · Pair Computer</div>
            <div class="header-sub">Manage all Muse accounts on your computer from one mobile app</div>
          </div>
        </div>
      </div>
    </header>
    <main class="main-scroll">
      <div class="card">
        <h2>Scan QR Code or Paste Pairing Link</h2>
        <p>In Muse Manager on your computer, open Mobile Relay in the top bar and enable the service, then scan the QR code with your phone camera to connect automatically; or copy the pairing link and paste it below:</p>
        <div class="field">
          <label for="pair-url-input">Full pairing link (click Copy Pairing Link on your computer)</label>
          <textarea id="pair-url-input" rows="3" autocapitalize="none" autocorrect="off" placeholder="Paste the full link copied from your computer (must contain #pair=... or #relay=...&room=...&key=...)"></textarea>
        </div>
        <button id="btn-pair-submit" class="btn primary" style="width:100%">Connect to Computer</button>
      </div>
      <div class="card">
        <h2>Tips</h2>
        <p>• <strong>LAN / Tailscale Direct</strong>: Zero-config direct connection when phone and computer share Wi-Fi (or Tailscale).</p>
        <p>• <strong>Remote 4G/5G Connection</strong>: Configure a free Cloudflare Worker relay URL on your computer; all conversations are transmitted with AES-256-GCM end-to-end encryption.</p>
        <p style="margin-bottom:0">• <strong>Credential Safety</strong>: For home-screen PWA compatibility, the pairing key is stored in this browser's local storage (<code>localStorage</code>); after sharing your device or screen recording, click Reset Pairing Secret on your computer to revoke the old token immediately.</p>
      </div>
    </main>
  `;
}

function renderAccountSwitcherSheet(): string {
  if (!switcherOpen) return "";
  const sorted = getSortedAccounts();

  return `
    <div class="switcher-backdrop" id="switcher-backdrop"></div>
    <div class="switcher-sheet" role="dialog" aria-modal="true" aria-label="Switch Muse Account">
      <div class="sheet-grabber-wrap" id="btn-close-sheet">
        <div class="sheet-grabber"></div>
      </div>
      <div class="switcher-panel-head">
        <div class="switcher-panel-title">
          <span class="conn-dot ${connDotClass()}"></span>
          <span>Switch Muse Account (${sorted.length})</span>
        </div>
        <button class="icon-btn" id="btn-sw-refresh" style="width:30px;height:30px" title="Sync status and quota" aria-label="Sync status">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
        </button>
      </div>
      ${
        sorted.length > 0
          ? `<div class="avatar-rail">
              ${sorted
                .map((acc) => {
                  const isCur = viewMode === "account_chat" && openAccountId === acc.id;
                  return `
                    <button class="avatar-rail-btn ${isCur ? "active" : ""}" data-switch-account="${esc(acc.id)}">
                      <div class="sw-av-wrap">
                        <div class="avatar lg">${
                          acc.avatarUrl ? `<img src="${esc(acc.avatarUrl)}" alt="" />` : esc(initials(acc.alias))
                        }</div>
                        <span class="sw-status-dot ${accountDotClass(acc)}"></span>
                      </div>
                      <span class="avatar-rail-name">${esc(acc.alias)}</span>
                    </button>
                  `;
                })
                .join("")}
            </div>`
          : ""
      }
      <div class="switcher-list">
        ${
          sorted.length === 0
            ? `<div class="empty-state" style="padding:20px 10px">No accounts yet; add one on your computer first</div>`
            : sorted
                .map((acc) => {
                  const isCur = viewMode === "account_chat" && openAccountId === acc.id;
                  const qb = accountQuotaBrief(acc);
                  const statusLabel =
                    acc.botState === "needs_auth"
                      ? `<span class="badge warn">Needs Approval</span>`
                      : acc.botState === "working"
                        ? `<span class="badge working"><span class="pulse-dot"></span>Working</span>`
                        : "";
                  return `
                    <button class="switcher-item ${isCur ? "active" : ""}" data-switch-account="${esc(acc.id)}">
                      <div class="sw-meta">
                        <div class="sw-name-row">
                          <span class="sw-name">${acc.pinned ? "📌 " : ""}${esc(acc.alias)}</span>
                          ${statusLabel}
                        </div>
                        <div class="sw-quota-mini">
                          <div class="quota-bar"><div class="quota-fill ${qb.isExtra ? "extra" : qb.pct >= 98 ? "full" : ""}" style="width:${Math.min(100, Math.max(0, qb.pct))}%"></div></div>
                          <span>${esc(qb.label)}</span>
                        </div>
                      </div>
                      ${
                        isCur
                          ? `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--primary)" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>`
                          : ""
                      }
                    </button>
                  `;
                })
                .join("")
        }
      </div>
      <div class="switcher-foot">
        <button class="sw-foot-btn" id="btn-sw-best">⚡ Best Quota</button>
        <button class="sw-foot-btn ${viewMode === "account_settings" ? "active" : ""}" id="btn-sw-acc-settings">⚙️ Account Settings</button>
        <button class="sw-foot-btn ${viewMode === "relay_settings" ? "active" : ""}" id="btn-sw-relay-conn">🔗 Relay Connection</button>
      </div>
    </div>
  `;
}

function renderComposerAccountBtn(): string {
  const sorted = getSortedAccounts();
  const activeAcc = sorted.find((a) => a.id === openAccountId) || sorted[0] || null;
  const hasAnyNeedsAuth = sorted.some((a) => a.botState === "needs_auth");
  const count = sorted.length;
  return `
    <button class="composer-av-btn" data-open-switcher="1" aria-expanded="${switcherOpen ? "true" : "false"}" aria-label="Switch Muse Account">
      <div class="composer-av-circle">
        ${activeAcc?.avatarUrl ? `<img src="${esc(activeAcc.avatarUrl)}" alt="" />` : esc(initials(activeAcc?.alias || "M"))}
      </div>
      ${
        hasAnyNeedsAuth
          ? `<span class="composer-av-badge warn">!</span>`
          : count > 1
            ? `<span class="composer-av-badge">${count}</span>`
            : ""
      }
    </button>
  `;
}

function renderTransferBannerHtml(): string {
  const job = transferJob;
  if (!job || job.status === "idle" || job.status === "succeeded") return "";
  if (job.status === "failed" && transferBannerDismissedForId === job.transferId) return "";
  const isError = job.status === "failed";
  const message =
    job.message ||
    (isError
      ? "Transfer failed on your computer. Nothing was switched."
      : "Transfer is running on your computer…");
  const exportLine =
    job.exportPath && !message.includes(job.exportPath)
      ? `<div class="transfer-banner-sub">Saved export file: ${esc(job.exportPath)}</div>`
      : "";
  return `
    <div class="transfer-banner ${isError ? "error" : ""}" role="status">
      <div class="transfer-banner-main">
        ${isError ? "" : `<span class="pulse-dot"></span>`}
        <div class="transfer-banner-text">
          <div>${esc(message)}</div>
          ${
            isError
              ? exportLine
              : `<div class="transfer-banner-sub">Keep Muse Manager open on your computer. You can leave this screen; Transfer keeps running there.</div>`
          }
        </div>
      </div>
      ${
        isError
          ? `<button class="btn sm" id="btn-dismiss-transfer-banner">Dismiss</button>`
          : ""
      }
    </div>
  `;
}

function renderTransferPickerSheet(): string {
  if (!transferPickerOpen) return "";
  const source = openAccountId
    ? snapshot?.accounts.find((a) => a.id === openAccountId)
    : null;
  const targets = listTransferTargets(snapshot?.accounts ?? [], openAccountId);
  return `
    <div class="switcher-backdrop" id="transfer-picker-backdrop"></div>
    <div class="switcher-sheet" role="dialog" aria-modal="true" aria-label="Transfer chat to another account">
      <div class="sheet-grabber-wrap" id="btn-close-transfer-picker">
        <div class="sheet-grabber"></div>
      </div>
      <div class="switcher-panel-head">
        <div class="switcher-panel-title"><span>⇄ Transfer Chat to Another Account</span></div>
      </div>
      <div class="picker-hint">
        Choose the target account. Your computer will ask Muse in “${esc(source?.alias || "this account")}”
        to create one complete export file of only this chat, download it, switch to the target
        account, and import the file into a new chat there so work continues from exactly where
        this chat left off. This can take a while; keep Muse Manager open on your computer.
      </div>
      <div class="switcher-list">
        ${
          targets.length === 0
            ? `<div class="empty-state" style="padding:20px 12px">No other signed-in account is available for Transfer. Sign in to another account on your computer first.</div>`
            : targets
                .map((acc) => {
                  const qb = accountQuotaBrief(acc);
                  const sub = [
                    qb.label,
                    acc.authState === "unknown" ? "Sign-in status unknown" : "",
                  ]
                    .filter(Boolean)
                    .join(" · ");
                  return `
                    <button class="switcher-item" data-transfer-target="${esc(acc.id)}">
                      <div class="sw-av-wrap">
                        <div class="avatar sm">${acc.avatarUrl ? `<img src="${esc(acc.avatarUrl)}" alt="" />` : esc(initials(acc.alias))}</div>
                        <span class="sw-status-dot ${accountDotClass(acc)}"></span>
                      </div>
                      <div class="sw-meta">
                        <div class="sw-name-row"><span class="sw-name">${esc(acc.alias)}</span></div>
                        <div class="sw-quota-mini"><span>${esc(sub)}</span></div>
                      </div>
                    </button>
                  `;
                })
                .join("")
        }
      </div>
      <div class="picker-foot">
        <span class="picker-foot-spacer"></span>
        <button class="btn" id="btn-cancel-transfer-picker">Cancel</button>
      </div>
    </div>
  `;
}

function skillPickerListHtml(): string {
  if (skillPickerLoading && relaySkills.length === 0) {
    return `<div class="empty-state" style="padding:24px 12px">Loading skills from your computer…</div>`;
  }
  const visible = filterSkillsForAttach(relaySkills, skillPickerQuery);
  const selectedIds = normalizeSkillAttachSelection(relaySkills, skillPickerSelectedIds);
  if (visible.length === 0) {
    return `<div class="empty-state" style="padding:20px 12px">${
      relaySkills.length === 0
        ? "No skills in your library yet. Import a SKILL.md file to get started."
        : "No skills match your search."
    }</div>`;
  }
  return visible
    .map((sk) => {
      const selectable = isSkillAttachSelectable(sk);
      const checked = selectedIds.includes(sk.id);
      const atMax = !checked && selectedIds.length >= MAX_SKILL_ATTACH;
      const sub = [`/${sk.slug}`, sk.description].filter(Boolean).join(" · ");
      return `
        <label class="switcher-item skill-item ${selectable ? "" : "disabled"}">
          <input type="checkbox" class="skill-check" data-skill-attach-id="${esc(sk.id)}"
            ${checked ? "checked" : ""} ${selectable && !atMax ? "" : "disabled"} />
          <span class="sw-meta">
            <span class="sw-name-row">
              <span class="sw-name">${esc(sk.name)}</span>
              ${sk.category ? `<span class="badge">${esc(sk.category)}</span>` : ""}
              ${selectable ? "" : `<span class="badge warn">Disabled</span>`}
            </span>
            ${sub ? `<span class="skill-sub">${esc(sub)}</span>` : ""}
          </span>
        </label>
      `;
    })
    .join("");
}

function renderSkillPickerSheet(): string {
  if (!skillPickerOpen) return "";
  const selectedCount = normalizeSkillAttachSelection(
    relaySkills,
    skillPickerSelectedIds
  ).length;
  return `
    <div class="switcher-backdrop" id="skill-picker-backdrop"></div>
    <div class="switcher-sheet" role="dialog" aria-modal="true" aria-label="Attach skills to chat">
      <div class="sheet-grabber-wrap" id="btn-close-skill-picker">
        <div class="sheet-grabber"></div>
      </div>
      <div class="switcher-panel-head">
        <div class="switcher-panel-title"><span>✦ Attach Skills to Chat</span></div>
      </div>
      <div class="picker-hint">
        Pick up to ${MAX_SKILL_ATTACH} skills from your library on your computer. Each selected
        skill is attached to this chat as a SKILL.md file with a training prompt, so Muse learns
        it and keeps applying it. Disabled skills are shown but cannot be selected; enable them
        in Skills &amp; Plugins on your computer first.
      </div>
      <div class="picker-search-wrap">
        <input id="skill-picker-search" class="picker-search" type="search"
          placeholder="Search skills by name, description, category, or slug…"
          value="${esc(skillPickerQuery)}" autocapitalize="none" autocorrect="off" />
      </div>
      <div class="switcher-list" id="skill-picker-list">${skillPickerListHtml()}</div>
      <div class="picker-foot">
        <input type="file" id="skill-import-input" accept=".md,.markdown,.txt,text/markdown,text/plain" hidden />
        <button class="btn sm" id="btn-import-skill" ${skillPickerImporting ? "disabled" : ""}>
          ${skillPickerImporting ? "Importing…" : "Import skill file"}
        </button>
        <span class="picker-count" id="skill-picker-count">${selectedCount} selected (max ${MAX_SKILL_ATTACH})</span>
        <span class="picker-foot-spacer"></span>
        <button class="btn sm" id="btn-cancel-skill-picker">Cancel</button>
        <button class="btn sm primary" id="btn-attach-skills"
          ${selectedCount === 0 || skillPickerImporting || skillPickerLoading || skillAttachInFlight ? "disabled" : ""}>
          Attach to Chat
        </button>
      </div>
    </div>
  `;
}

function renderAccountChatScreen(accountId: string | null): string {
  const acc = accountId ? snapshot?.accounts.find((a) => a.id === accountId) : null;
  if (!acc) {
    return `
      <header class="app-header">
        ${renderBrandBar()}
        <div class="header-main-row">
          <div class="header-left">
            <span class="conn-dot ${connDotClass()}"></span>
            <div>
              <div class="header-title">Syncing Accounts</div>
              <div class="header-sub">${esc(transportStatus.error || "Connecting to your computer…")}</div>
            </div>
          </div>
          <div class="header-actions">
            <button class="icon-btn" id="btn-refresh-snapshot" aria-label="Refresh">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
            </button>
          </div>
        </div>
      </header>
      <main class="main-scroll">
        <div class="empty-state">${snapshot ? "No Muse accounts added on your computer yet" : "Connecting to Muse Manager on your computer…"}</div>
      </main>
      ${renderBottomTabBar()}
      ${renderAccountSwitcherSheet()}
    `;
  }

  const built = buildAccountMessagesHtml(acc);
  lastRenderedChatFp = built.fp;
  const quickPrompts = snapshot?.quickPrompts ?? [];
  const qb = accountQuotaBrief(acc);
  const tData = threadsCache.get(acc.id);
  const hasUnreadThread = Boolean(tData?.threads?.some((t) => t.unread));
  const subText = built.isWorking
    ? "Muse is replying…"
    : transportStatus.error
      ? transportStatus.error
      : qb.label;

  return `
    <header class="app-header">
      ${renderBrandBar()}
      <div class="header-main-row">
        <button class="icon-btn hamburger-btn" id="btn-open-threads" title="Side chats and conversations" aria-label="Side chat list">
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="12" x2="16" y2="12"/><line x1="3" y1="18" x2="21" y2="18"/></svg>
          ${hasUnreadThread ? `<span class="unread-dot"></span>` : ""}
        </button>
        <button class="header-account-btn" data-open-switcher="1" aria-label="Switch Muse Account">
          <div class="sw-av-wrap">
            <div class="avatar sm">${acc.avatarUrl ? `<img src="${esc(acc.avatarUrl)}" alt="" />` : esc(initials(acc.alias))}</div>
            <span class="sw-status-dot ${accountDotClass(acc)}"></span>
          </div>
          <div style="min-width:0;text-align:left">
            <div class="header-title-row">
              <span class="header-title">${esc(acc.alias)}</span>
              <svg class="header-chevron ${switcherOpen ? "open" : ""}" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="var(--text-muted)" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>
            </div>
            <div class="header-sub" id="chat-header-sub">${esc(subText)}</div>
          </div>
        </button>
        <div class="header-actions">
          <button class="btn sm" id="btn-handoff-chat" title="Continue on best-quota account with context">↪ Handoff</button>
          <button class="btn sm" id="btn-transfer-chat" ${transferJob?.status === "running" && transferPollTimer !== null ? "disabled" : ""}
            title="${transferJob?.status === "running" ? "Chat transfer in progress on your computer…" : "Transfer this chat to another account: exports this chat in full, then imports it into a new chat in the account you choose"}">⇄ ${transferJob?.status === "running" && transferPollTimer !== null ? "Transferring…" : "Transfer"}</button>
          <button class="icon-btn" id="btn-new-chat" title="New Chat" aria-label="New Chat">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
          </button>
          <button class="icon-btn" id="btn-refresh-chat" title="Refresh messages" aria-label="Refresh messages">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
          </button>
        </div>
      </div>
    </header>
    <div id="approval-banner-slot">
      ${renderApprovalBannerHtml(built.needsApproval, built.approvalDetail)}
    </div>
    <div id="transfer-banner-slot">${renderTransferBannerHtml()}</div>
    <div class="chat-messages" id="chat-messages-scroll">${built.html}</div>
    ${
      quickPromptsOpen && quickPrompts.length
        ? `<div class="quick-chips">
            ${quickPrompts
              .map((qp) => `<button class="chip" data-quick-prompt="${esc(qp.content)}">${esc(qp.label)}</button>`)
              .join("")}
          </div>`
        : ""
    }
    ${
      pendingPhotos.length > 0
        ? `<div class="pending-photos-bar">
            ${pendingPhotos
              .map(
                (ph, idx) => `<div class="pending-photo-item">
                  <img src="${esc(ph.dataUrl)}" alt="" />
                  <button type="button" class="pending-photo-del" data-remove-photo="${idx}" aria-label="Remove image">✕</button>
                </div>`
              )
              .join("")}
          </div>`
        : ""
    }
    <div class="composer-bar">
      ${renderComposerAccountBtn()}
      <div class="composer-pill">
        <input type="file" id="chat-photo-input" accept="image/*" multiple hidden />
        <button class="composer-inline-btn voice-wave-btn ${voiceListeningTarget === "chat-input" ? "listening" : ""}" id="btn-voice-chat" type="button" title="Voice to text" aria-label="Voice input">
          ${VOICE_WAVE_SVG}
        </button>
        <button class="composer-inline-btn" id="btn-pick-photo" type="button" title="Send image" aria-label="Send image">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m21 15-5-5L5 21"/></svg>
        </button>
        <button class="composer-inline-btn composer-skills-btn" id="btn-open-skill-picker" type="button"
          ${skillAttachInFlight ? "disabled" : ""}
          title="Attach skill file(s) from your Skill Library to this chat with a training prompt"
          aria-label="Attach skills to this chat">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>
          <span>${skillAttachInFlight ? "Attaching…" : "Skills"}</span>
        </button>
        ${
          quickPrompts.length
            ? `<button class="composer-inline-btn ${quickPromptsOpen ? "active" : ""}" id="btn-toggle-prompts" title="Quick prompts" aria-label="Quick prompts">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="m12 3-1.9 5.8a2 2 0 0 1-1.3 1.3L3 12l5.8 1.9a2 2 0 0 1 1.3 1.3L12 21l1.9-5.8a2 2 0 0 1 1.3-1.3L21 12l-5.8-1.9a2 2 0 0 1-1.3-1.3L12 3Z"/></svg>
              </button>`
            : ""
        }
        <textarea id="chat-input" class="composer-input" rows="1" enterkeyhint="send" placeholder="Message ${esc(acc.alias)} …"></textarea>
        <button id="btn-send-chat" class="send-btn" ${sending ? "disabled" : ""} aria-label="Send">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="19" x2="12" y2="5"/><polyline points="5 12 12 5 19 12"/></svg>
        </button>
      </div>
    </div>
    ${
      lightboxImageSrc
        ? `<div class="img-lightbox" id="img-lightbox">
            <button type="button" class="img-lightbox-close" id="btn-close-lightbox" aria-label="Close preview">✕</button>
            <img src="${esc(lightboxImageSrc)}" alt="" />
          </div>`
        : ""
    }
    ${renderBottomTabBar()}
    ${renderThreadsDrawerSheet()}
    ${renderAccountSwitcherSheet()}
    ${renderTransferPickerSheet()}
    ${renderSkillPickerSheet()}
  `;
}

function buildSpaceSrcDoc(sp: RelaySpaceDetailData): string {
  spaceBridgeNonce = nextSpaceBridgeNonce();
  const nonceLiteral = JSON.stringify(spaceBridgeNonce);
  const clickBridgeScript = `<script>
(function(){
var __nonce = ${nonceLiteral};
document.addEventListener("click", function(ev) {
  var t = ev.target && ev.target.closest ? ev.target.closest('[data-muse-act-id], a, button, [role="button"], [role="tab"], [role="switch"], input[type="checkbox"]') : null;
  if (!t) return;
  var actId = t.getAttribute("data-muse-act-id") || "";
  var label = ((t.innerText || t.getAttribute("aria-label") || t.getAttribute("title") || "") + "").replace(/\\s+/g, " ").trim().slice(0, 80);
  if (actId || label) {
    ev.preventDefault();
    ev.stopPropagation();
    window.parent.postMessage({ type: "__muse_phone_space_act__", nonce: __nonce, actId: actId, label: label }, "*");
  }
}, true);
})();
</script>`;
  const mobileResponsiveCss = `<style>
  *, *::before, *::after { box-sizing: border-box !important; }
  html, body {
    margin: 0 !important;
    padding: 12px 14px 36px !important;
    width: 100% !important;
    max-width: 100vw !important;
    height: auto !important;
    min-height: 100% !important;
    overflow-x: hidden !important;
    overflow-y: auto !important;
    -webkit-overflow-scrolling: touch !important;
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", sans-serif;
  }
  .sr-only, .visually-hidden, [hidden] { display: none !important; }
  img, video, svg, canvas, table, pre { max-width: 100% !important; height: auto; }
  table { display: block; overflow-x: auto; -webkit-overflow-scrolling: touch; }
  pre { overflow-x: auto; white-space: pre-wrap; word-break: break-word; }
  @media (max-width: 600px) {
    [style*="min-width"] { min-width: 0 !important; }
    [style*="grid-template-columns"] { grid-template-columns: minmax(0, 1fr) !important; }
  }
  a, button, [role="button"], [role="tab"], [data-muse-act-id] {
    cursor: pointer !important;
    -webkit-tap-highlight-color: rgba(0, 100, 224, 0.14);
  }
</style>`;

  // Full srcdoc HTML document from Muse Space iframe: sanitize untrusted scripts/handlers before injecting our nonce-bound click bridge
  if (sp.spaceIsFullDoc && sp.spaceHtml) {
    let doc = sanitizeSpaceHtml(sp.spaceHtml, true);
    const viewportMeta = `<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=yes" />`;
    if (/<head[^>]*>/i.test(doc)) {
      doc = doc.replace(/<head([^>]*)>/i, `<head$1>${viewportMeta}${mobileResponsiveCss}`);
    } else {
      doc = `${viewportMeta}${mobileResponsiveCss}${doc}`;
    }
    if (/<\/body>/i.test(doc)) {
      doc = doc.replace(/<\/body>/i, `${clickBridgeScript}</body>`);
    } else {
      doc += clickBridgeScript;
    }
    return doc;
  }

  const safeCss = (sp.spaceCss || "").replace(/<\/style/gi, "<\\/style");
  const safeHtml = sanitizeSpaceHtml(sp.spaceHtml || "", false);
  const linkTags = (sp.spaceLinks ?? [])
    .filter((u) => /^https?:\/\//i.test(u))
    .slice(0, 16)
    .map((u) => `<link rel="stylesheet" href="${esc(u)}" />`)
    .join("\n");
  const baseHref = /^https?:\/\//i.test(sp.spaceBaseUrl || "")
    ? sp.spaceBaseUrl!
    : /^https?:\/\//i.test(sp.url || "")
      ? sp.url
      : "https://muse.ai/";
  const htmlClassAttr = sp.spaceHtmlClass ? ` class="${esc(sp.spaceHtmlClass)}"` : "";
  const htmlThemeAttr = sp.spaceHtmlTheme ? ` data-theme="${esc(sp.spaceHtmlTheme)}"` : "";
  const htmlStyleAttr = sp.spaceHtmlStyle ? ` style="${esc(sp.spaceHtmlStyle)}"` : "";
  const safeBg = sanitizeCssValue(sp.spaceBg);
  const safeColor = sanitizeCssValue(sp.spaceColor);
  const isTransparent = !safeBg || safeBg === "rgba(0, 0, 0, 0)" || safeBg === "transparent";
  const bgStyle = isTransparent ? "" : `background:${safeBg};`;
  const colorStyle = safeColor ? `color:${safeColor};` : "";
  return `<!doctype html>
<html${htmlClassAttr}${htmlThemeAttr}${htmlStyleAttr}>
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=yes" />
<base href="${esc(baseHref)}" target="_blank" />
${linkTags}
<style>${safeCss}</style>
${mobileResponsiveCss}
<style>
  html, body { ${bgStyle} ${colorStyle} }
  body > div, body > main, body > section {
    max-width: 100% !important;
    height: auto !important;
    min-height: 0 !important;
    position: static !important;
    transform: none !important;
  }
</style>
</head>
<body>
${safeHtml}
${clickBridgeScript}
</body>
</html>`;
}

function renderSpacesScreen(): string {
  const acc = openAccountId ? snapshot?.accounts.find((a) => a.id === openAccountId) : null;

  // Primary mode (macOS v1.7.1+): Real 390px Muse Mobile Web live interactive mirror!
  if (mobileMirrorSupported !== false && openAccountId) {
    const mirror = mobileMirrorCache.get(openAccountId);
    const safeMirrorUrl = safeImageDataUrl(mirror?.snapshotDataUrl);
    const hasImg = Boolean(safeMirrorUrl);
    return `
      <header class="app-header">
        ${renderBrandBar()}
        <div class="header-main-row">
          <button class="header-account-btn" data-open-switcher="1" aria-label="Switch Muse Account">
            <div class="sw-av-wrap">
              <div class="avatar sm">${acc?.avatarUrl ? `<img src="${esc(acc.avatarUrl)}" alt="" />` : esc(initials(acc?.alias || "M"))}</div>
              ${acc ? `<span class="sw-status-dot ${accountDotClass(acc)}"></span>` : ""}
            </div>
            <div style="min-width:0;text-align:left">
              <div class="header-title-row">
                <span class="header-title">Spaces · ${esc(acc?.alias || "Muse")}</span>
                <svg class="header-chevron ${switcherOpen ? "open" : ""}" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="var(--text-muted)" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>
              </div>
              <div class="header-sub">Muse mobile web sync · tap and swipe to control</div>
            </div>
          </button>
          <div class="header-actions">
            <button class="icon-btn" id="btn-mirror-back" title="Back to previous page" aria-label="Back">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>
            </button>
            <button class="icon-btn" id="btn-mirror-refresh" title="Refresh view" aria-label="Refresh view">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
            </button>
          </div>
        </div>
      </header>
      <div class="space-full-wrap" style="background:#f5f7fa;touch-action:none">
        ${
          hasImg
            ? `<div id="mobile-mirror-stage" style="position:relative;width:100%;height:100%;display:flex;align-items:center;justify-content:center;overflow:hidden;touch-action:none;user-select:none;-webkit-user-select:none">
                <img id="mobile-mirror-img" src="${esc(safeMirrorUrl)}" alt="Muse Spaces" draggable="false" style="max-width:100%;max-height:100%;width:auto;height:auto;display:block;pointer-events:none;background:#fff" />
              </div>`
            : `<div class="empty-state" style="padding:36px 20px">
                <div style="font-size:14px;font-weight:600;margin-bottom:6px">Loading ${esc(acc?.alias || "Muse")} mobile Space…</div>
                <div style="font-size:12px;color:var(--text-muted)">First open syncs this account's Muse mobile web page; takes about 2–3 seconds</div>
              </div>`
        }
        <div id="mobile-mirror-busy" class="space-mirror-progress" style="display:${mobileMirrorBusy ? "block" : "none"}">
          <div class="space-mirror-progress-bar"></div>
        </div>
      </div>
      ${renderBottomTabBar()}
      ${renderAccountSwitcherSheet()}
    `;
  }

  // Detail screen when a Space is opened (fallback for hosts without mobileMirror)
  if (activeSpaceDetail && activeSpaceDetail.accountId === openAccountId) {
    const sp = activeSpaceDetail;
    const tabs = sp.tabs ?? [];
    const items = sp.items ?? [];
    const actions = sp.actions ?? [];
    const msgs = sp.messages ?? [];
    const rawHtml = (sp.spaceHtml || "").trim();
    const hasVisualHtml = /<(?:img|svg|table|canvas|h1|h2|h3|article|section|button)/i.test(rawHtml);
    const visLen = typeof sp.visibleTextLen === "number" ? sp.visibleTextLen : rawHtml.replace(/<[^>]+>/g, "").trim().length;
    const hasHtml = rawHtml.length >= 40 && (visLen >= 10 || hasVisualHtml || Boolean(sp.spaceIsFullDoc));
    const safeSpaceSnapUrl = safeImageDataUrl(sp.snapshotDataUrl);
    const hasSnapshot = Boolean(safeSpaceSnapUrl);
    const diagText = sp.diag
      ? `Source: ${sp.diag.source || "main"} · Subframes: ${sp.diag.childFrames ?? 0}/${sp.diag.iframeCount ?? 0}`
      : "";

    return `
      <header class="app-header">
        ${renderBrandBar()}
        <div class="header-main-row">
          <div class="header-left">
            <button class="icon-btn" id="btn-back-spaces-list" aria-label="Back to Spaces list">
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>
            </button>
            <div style="min-width:0">
              <div class="header-title">${esc(sp.title)}</div>
              <div class="header-sub">${esc(acc?.alias || "Muse")} · Spaces</div>
            </div>
          </div>
          <div class="header-actions">
            ${sp.hasComposer || msgs.length > 0 ? `<button class="btn sm primary" id="btn-space-open-chat">💬 Chat</button>` : ""}
            <button class="icon-btn" id="btn-refresh-space-detail" title="Refresh Space" aria-label="Refresh Space">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
            </button>
          </div>
        </div>
      </header>
      ${
        hasHtml
          ? `<div class="space-full-wrap">
              <iframe id="space-live-iframe" class="space-full-iframe" sandbox="allow-scripts"></iframe>
              ${
                spaceInteracting || sectionLoading
                  ? `<div class="space-mirror-busy"><span class="space-mirror-busy-pill">Syncing Space…</span></div>`
                  : ""
              }
            </div>`
          : hasSnapshot
            ? `<div class="space-full-wrap" style="overflow-y:auto;-webkit-overflow-scrolling:touch">
                <div class="space-snap-stage" id="space-mirror-stage" style="width:100%">
                  <img class="space-mirror-img" id="space-mirror-img" src="${esc(safeSpaceSnapUrl)}" alt="${esc(sp.title)}" draggable="false" />
                </div>
                ${
                  spaceInteracting || sectionLoading
                    ? `<div class="space-mirror-busy"><span class="space-mirror-busy-pill">Syncing Space…</span></div>`
                    : ""
                }
              </div>`
            : `<main class="main-scroll">
                ${
                  tabs.length > 0
                    ? `<div class="sub-tabs">
                        ${tabs
                          .map(
                            (t) =>
                              `<button class="sub-tab ${t.active ? "active" : ""}" data-open-space-href="${esc(t.href || "")}" data-open-space-label="${esc(t.label)}">${esc(t.label)}</button>`
                          )
                          .join("")}
                      </div>`
                    : ""
                }
                ${
                  actions.length > 0
                    ? `<div class="action-pills">
                        ${actions
                          .slice(0, 6)
                          .map((a) => `<button class="chip" data-space-action="${esc(a.label)}">${esc(a.label)}</button>`)
                          .join("")}
                      </div>`
                    : ""
                }
                ${
                  items.length > 0
                    ? `<div class="spaces-list" style="margin-bottom:12px">
                        ${items
                          .map(
                            (it) => `
                          <button class="space-card" data-open-space-href="${esc(it.href || "")}" data-open-space-label="${esc(it.title)}">
                            <div class="space-card-meta">
                              <div class="space-card-title">${esc(it.title)}</div>
                              ${it.subtitle ? `<div class="space-card-sub">${esc(it.subtitle)}</div>` : ""}
                            </div>
                            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="var(--text-muted)" stroke-width="2.2"><polyline points="9 18 15 12 9 6"/></svg>
                          </button>
                        `
                          )
                          .join("")}
                      </div>`
                    : ""
                }
                <div class="card">
                  <h2>${esc(sp.title)}</h2>
                  <p style="margin-bottom:10px">Space content is loading on your computer; tap Resync below, or open the Space on your computer first.</p>
                  ${diagText ? `<p style="font-size:11px;color:var(--text-muted);margin-bottom:10px">${esc(diagText)}</p>` : ""}
                  <div style="display:flex;gap:8px">
                    <button class="btn primary sm" id="btn-refresh-space-empty" style="flex:1">↻ Resync</button>
                    <button class="btn sm" id="btn-spaces-focus-desktop" style="flex:1">🖥️ Show on Computer</button>
                  </div>
                </div>
              </main>`
      }
      ${renderBottomTabBar()}
      ${renderAccountSwitcherSheet()}
    `;
  }

  // Spaces list screen
  const spListData = openAccountId ? spacesListCache.get(openAccountId) : null;
  const fallbackSpaces = openAccountId ? threadsCache.get(openAccountId)?.spaces ?? [] : [];
  const itemFallbackSpaces: RelayThreadItem[] =
    spListData?.items && spListData.items.length > 0
      ? spListData.items
          .filter((it) => !it.isToggle && it.title && it.title.length >= 2)
          .slice(0, 24)
          .map((it, i) => ({
            id: it.href || `sp_item_${i}`,
            title: it.title,
            preview: it.subtitle || "",
            href: it.href || "",
          }))
      : [];
  const spaces =
    (spListData?.spaces && spListData.spaces.length > 0
      ? spListData.spaces
      : fallbackSpaces.length > 0
        ? fallbackSpaces
        : itemFallbackSpaces) ?? [];
  const newSpaceLabel = spListData?.newSpaceLabel || "";

  return `
    <header class="app-header">
      ${renderBrandBar()}
      <div class="header-main-row">
        <button class="header-account-btn" data-open-switcher="1" aria-label="Switch Muse Account">
          <div class="sw-av-wrap">
            <div class="avatar sm">${acc?.avatarUrl ? `<img src="${esc(acc.avatarUrl)}" alt="" />` : esc(initials(acc?.alias || "M"))}</div>
            ${acc ? `<span class="sw-status-dot ${accountDotClass(acc)}"></span>` : ""}
          </div>
          <div style="min-width:0;text-align:left">
            <div class="header-title-row">
              <span class="header-title">Spaces · ${esc(acc?.alias || "Muse")}</span>
              <svg class="header-chevron ${switcherOpen ? "open" : ""}" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="var(--text-muted)" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>
            </div>
            <div class="header-sub">${spaces.length > 0 ? `Total ${spaces.length} Spaces · tap to sync web page` : "Sync this account's Muse Spaces"}</div>
          </div>
        </button>
        <div class="header-actions">
          ${newSpaceLabel ? `<button class="btn sm" id="btn-new-space" data-new-space-label="${esc(newSpaceLabel)}">+ New</button>` : ""}
          <button class="icon-btn" id="btn-refresh-spaces" title="Refresh Spaces list" aria-label="Refresh Space">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
          </button>
        </div>
      </div>
    </header>
    <main class="main-scroll">
      ${
        sectionLoading && spaces.length === 0
          ? `<div class="skeleton-wrap">
              <div class="skel-bubble" style="width:100%;height:64px"></div>
              <div class="skel-bubble" style="width:100%;height:64px"></div>
              <div class="skel-bubble" style="width:100%;height:64px"></div>
            </div>`
          : spaces.length > 0
            ? `<div class="spaces-list">
                ${spaces
                  .map(
                    (it) => `
                  <button class="space-card" data-open-space-href="${esc(it.href || "")}" data-open-space-label="${esc(it.title)}">
                    <div class="thread-ico">
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="7" height="7" x="3" y="3" rx="1.5"/><rect width="7" height="7" x="14" y="3" rx="1.5"/><rect width="7" height="7" x="14" y="14" rx="1.5"/><rect width="7" height="7" x="3" y="14" rx="1.5"/></svg>
                      ${it.unread ? `<span class="unread-dot" style="top:-2px;right:-2px"></span>` : ""}
                    </div>
                    <div class="space-card-meta">
                      <div class="space-card-title">${esc(it.title)}</div>
                      ${it.preview ? `<div class="space-card-sub">${esc(it.preview)}</div>` : ""}
                    </div>
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--text-muted)" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>
                  </button>
                `
                  )
                  .join("")}
              </div>`
            : `<div class="card">
                <h2>${esc(acc?.alias || "Current Account")} · Spaces</h2>
                <p>No Spaces list scanned yet; resync, or view the live page currently open on your computer.</p>
                <div style="display:flex;gap:8px;margin-top:12px;flex-wrap:wrap">
                  <button class="btn primary sm" id="btn-spaces-reload" style="flex:1">↻ Resync List</button>
                  <button class="btn sm" id="btn-spaces-live-current" style="flex:1">🖥️ View Live Page</button>
                </div>
                <div style="margin-top:8px">
                  <button class="btn sm" id="btn-spaces-focus-desktop" style="width:100%">Bring this account to the foreground on your computer</button>
                </div>
              </div>`
      }
    </main>
    ${renderBottomTabBar()}
    ${renderAccountSwitcherSheet()}
  `;
}

function networkStatusLabel(status: string): string {
  switch (status) {
    case "draft": return "Draft";
    case "ready": return "Ready";
    case "running": return "Running";
    case "paused": return "Paused";
    case "done": return "Done";
    case "failed": return "Failed";
    case "cancelled": return "Cancelled";
    case "pending": return "Pending";
    case "blocked": return "Blocked";
    default: return status || "Unknown";
  }
}

function networkStatusBadgeClass(status: string): string {
  if (status === "done") return "ok";
  if (status === "running") return "working";
  if (status === "failed" || status === "cancelled") return "err";
  if (status === "paused" || status === "blocked") return "warn";
  return "";
}

function networkStatusChip(status: string): string {
  const pulse = status === "running" ? `<span class="pulse-dot"></span>` : "";
  return `<span class="badge ${networkStatusBadgeClass(status)}">${pulse}${esc(networkStatusLabel(status))}</span>`;
}

function formatNetworkTime(ms: number): string {
  if (!ms || !Number.isFinite(ms)) return "";
  try {
    return new Date(ms).toLocaleString([], {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "";
  }
}

function networkTaskCountsText(counts: Record<string, number>): string {
  const c = counts || {};
  const statusTotal =
    (c.pending || 0) + (c.running || 0) + (c.done || 0) + (c.failed || 0) + (c.blocked || 0);
  const total = typeof c.total === "number" && c.total > 0 ? c.total : statusTotal;
  if (total === 0) return "No tasks yet";
  const parts = [`${c.done || 0}/${total} tasks done`];
  if (c.running) parts.push(`${c.running} running`);
  if (c.failed) parts.push(`${c.failed} failed`);
  if (c.blocked) parts.push(`${c.blocked} blocked`);
  return parts.join(" · ");
}

function networkSkillNames(skillIds: string[]): string {
  return (skillIds || [])
    .map((id) => relaySkills.find((sk) => sk.id === id)?.name || id)
    .filter(Boolean)
    .join(", ");
}

function networkMemberAlias(project: NetworkProject, accountId: string): string {
  if (!accountId) return "Unassigned";
  return (
    project.members.find((m) => m.accountId === accountId)?.alias ||
    snapshot?.accounts.find((a) => a.id === accountId)?.alias ||
    accountId
  );
}

function isNetworkSheetOpen(): boolean {
  return Boolean(
    networkProjectDraft || networkTaskDraft || networkReassignTaskId || networkSkillTarget
  );
}

function renderNetworkListScreen(): string {
  if (opsTab !== "projects") return renderOpsScreen();
  const busy = networkListLoading;
  return `
    <header class="app-header">
      ${renderBrandBar()}
      <div class="header-main-row">
        <div class="header-left">
          <div>
            <div class="header-title">Muse Network</div>
            <div class="header-sub">Your accounts as one project team, integrated by one member</div>
          </div>
        </div>
        <div class="header-actions">
          <button class="btn sm primary" id="btn-network-new">+ New Project</button>
          <button class="icon-btn" id="btn-network-refresh" aria-label="Refresh projects" ${busy ? "disabled" : ""}>
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
          </button>
        </div>
      </div>
    </header>
    <main class="main-scroll">
      ${renderOpsNav()}
      ${
        networkListLoading && !networkListLoaded
          ? `<div class="empty-state">Loading Muse Network projects from your computer…</div>`
          : networkListError && networkProjects.length === 0
            ? `<div class="card">
                <h2>Could not load Muse Network</h2>
                <p>${esc(networkListError)}</p>
                <button class="btn primary sm" id="btn-network-retry-list">Retry</button>
              </div>`
            : networkProjects.length === 0
              ? `<div class="empty-state">
                  <div>No Muse Network projects yet. Create one, give each signed-in account a responsibility, then Auto-plan or add tasks and Run.</div>
                  <button class="btn primary sm" id="btn-network-new-empty" style="margin-top:14px">+ New Project</button>
                </div>`
              : `<div class="section-list">
                  ${networkProjects
                    .map(
                      (p) => `
                    <article class="group-card" data-open-network-project="${esc(p.id)}">
                      <div class="acc-top">
                        <div class="avatar" style="background:linear-gradient(135deg,#0ea5e9,#6366f1)">N</div>
                        <div class="acc-meta">
                          <div class="acc-name-row">
                            <span class="acc-name">${esc(p.name || "Untitled project")}</span>
                            ${networkStatusChip(p.status)}
                          </div>
                          <div class="acc-email">${esc(p.goal || "No goal set")}</div>
                          <div class="network-card-meta">${p.memberCount} member${p.memberCount === 1 ? "" : "s"} · ${esc(networkTaskCountsText(p.taskCounts))}${p.updatedAtMs ? ` · Updated ${esc(formatNetworkTime(p.updatedAtMs))}` : ""}</div>
                        </div>
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--text-muted)" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>
                      </div>
                    </article>
                  `
                    )
                    .join("")}
                </div>`
      }
    </main>
    ${renderBottomTabBar()}
    ${renderAccountSwitcherSheet()}
    ${renderNetworkProjectEditorSheet()}
    ${renderNetworkSkillPickerSheet()}
  `;
}

// ---- Muse Network operations (shared/network-ops + localStorage) ----
// The shared module owns the canonical ops model/helpers; mobile keeps a
// loose record view so older saved state and template shapes still render.
// Every shared helper call is wrapped with a local fallback, so the ops
// sections stay functional even if a helper returns an unexpected shape.
type OpsTab =
  | "projects" | "command" | "team" | "tasks" | "decisions" | "reports"
  | "activity" | "status" | "updates" | "settings" | "chief" | "schedules";
type OpsRecord = Record<string, any>;
type OpsState = Record<string, any>;

const OPS_STORAGE_KEY = "muse.networkOps.v1";
const opsApi = networkOpsApi as unknown as Record<string, any>;
const OPS_TABS: Array<{ id: OpsTab; label: string }> = [
  { id: "projects", label: "Projects" },
  { id: "command", label: "Command" },
  { id: "team", label: "Team" },
  { id: "tasks", label: "Tasks" },
  { id: "decisions", label: "Decisions" },
  { id: "schedules", label: "Schedules" },
  { id: "chief", label: "Chief" },
  { id: "reports", label: "Reports" },
  { id: "updates", label: "Updates" },
  { id: "activity", label: "Activity" },
  { id: "status", label: "Status" },
  { id: "settings", label: "Settings" },
];
const OPS_FALLBACK_EXPERT_TEMPLATES: OpsRecord[] = [
  { id: "chief-of-staff", name: "Chief of Staff", title: "Chief of Staff", department: "Leadership", icon: "", role: "coordinator", responsibility: "Coordinate the team, track priorities, surface blockers and prepare decision briefs." },
  { id: "marketing", name: "Marketing Expert", title: "Marketing Expert", department: "Marketing", icon: "", role: "worker", responsibility: "Plan campaigns, content calendars and growth experiments; report results." },
  { id: "sales", name: "Sales Expert", title: "Sales Expert", department: "Sales", icon: "", role: "worker", responsibility: "Qualify leads, draft outreach and follow-ups, and keep the pipeline moving." },
  { id: "support", name: "Support Expert", title: "Support Expert", department: "Support", icon: "", role: "worker", responsibility: "Draft customer replies, summarise recurring issues and escalate urgent cases." },
  { id: "finance", name: "Finance Expert", title: "Finance Expert", department: "Finance", icon: "", role: "worker", responsibility: "Track income and expenses, flag unusual spend and prepare simple summaries." },
  { id: "operations", name: "Operations Expert", title: "Operations Expert", department: "Operations", icon: "", role: "worker", responsibility: "Keep recurring processes on schedule and document standard operating procedures." },
  { id: "content", name: "Content Expert", title: "Content Expert", department: "Content", icon: "", role: "worker", responsibility: "Research, outline and draft articles, scripts and social posts." },
  { id: "research", name: "Research Expert", title: "Research Expert", department: "Research", icon: "", role: "worker", responsibility: "Gather sources, compare options and produce evidence-backed briefs." },
];

function opsTry<T>(fn: () => T): T | null {
  try {
    const value = fn();
    return value === undefined ? null : value;
  } catch {
    return null;
  }
}

function opsArr(value: unknown): OpsRecord[] {
  if (Array.isArray(value)) {
    return value.filter((v) => v && typeof v === "object") as OpsRecord[];
  }
  if (value && typeof value === "object") {
    return Object.values(value as Record<string, unknown>).filter(
      (v) => v && typeof v === "object"
    ) as OpsRecord[];
  }
  return [];
}

function opsStr(value: unknown): string {
  return value === null || value === undefined ? "" : String(value);
}

function opsMs(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (value instanceof Date) return value.getTime();
  if (typeof value === "string" && value) {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function opsRecordMs(record: OpsRecord): number {
  return (
    opsMs(record.createdAtMs) || opsMs(record.atMs) || opsMs(record.updatedAtMs) ||
    opsMs(record.decidedAtMs) || opsMs(record.createdAt) || opsMs(record.at) || 0
  );
}

function opsDefaultState(): OpsState {
  const created = opsTry(() => opsApi.createNetworkOpsState?.());
  const base: OpsState =
    created && typeof created === "object" ? { ...(created as OpsState) } : {};
  return opsMergeDefaults(base);
}

function opsMergeDefaults(raw: OpsState): OpsState {
  const state: OpsState = { ...raw };
  for (const key of [
    "businesses", "experts", "schedules", "decisions", "records", "kpis",
    "updates", "workflows", "triggers", "audit",
  ]) {
    state[key] = opsArr(state[key]);
  }
  state.settings =
    state.settings && typeof state.settings === "object" ? { ...state.settings } : {};
  if (state.settings.killSwitch === undefined) state.settings.killSwitch = false;
  if (!["off", "manual", "autopilot"].includes(opsStr(state.settings.autonomy))) state.settings.autonomy = "manual";
  if (state.businesses.length === 0) {
    state.businesses = [{ id: "main", name: "Main Business", logo: "", createdAtMs: Date.now() }];
  }
  return state;
}

function ensureOpsState(): OpsState {
  if (opsState) return opsState;
  let parsed: OpsState | null = null;
  try {
    const raw = localStorage.getItem(OPS_STORAGE_KEY);
    if (raw) parsed = JSON.parse(raw) as OpsState;
  } catch {
    parsed = null;
  }
  if (parsed && typeof parsed === "object") {
    const normalized = opsTry(() => opsApi.normalizeNetworkOpsState?.(parsed));
    opsState = opsMergeDefaults(
      normalized && typeof normalized === "object"
        ? { ...parsed, ...(normalized as OpsState) }
        : parsed
    );
  } else {
    opsState = opsDefaultState();
  }
  return opsState;
}

function saveOps(auditMessage?: string, renderAfter = true): void {
  const state = ensureOpsState();
  if (auditMessage) {
    const entry: OpsRecord = {
      id: newNetworkId(),
      atMs: Date.now(),
      actor: "you",
      action: auditMessage,
      detail: "",
    };
    const before = opsArr(state.audit).length;
    const result = opsTry(() =>
      opsApi.addAudit?.(state, "you", auditMessage, "", Date.now())
    );
    if (result && typeof result === "object" && Array.isArray((result as OpsState).audit)) {
      opsState = opsMergeDefaults({ ...state, ...(result as OpsState) });
    } else if (opsArr(ensureOpsState().audit).length <= before) {
      ensureOpsState().audit = [...opsArr(ensureOpsState().audit), entry].slice(-1000);
    }
  }
  try {
    localStorage.setItem(OPS_STORAGE_KEY, JSON.stringify(ensureOpsState()));
  } catch {
    showToast("Could not save operations data on this device.", 5000);
  }
  if (renderAfter && viewMode === "network") renderNetworkPreservingScroll();
}

function opsBusinessName(businessId: string): string {
  const state = ensureOpsState();
  return (
    opsStr(state.businesses.find((b: OpsRecord) => opsStr(b.id) === businessId)?.name) ||
    "Main Business"
  );
}

function opsDefaultBusinessId(): string {
  const state = ensureOpsState();
  return opsBusinessFilter || opsStr(state.businesses[0]?.id) || "main";
}

function opsInBusiness(record: OpsRecord): boolean {
  if (!opsBusinessFilter) return true;
  if (record.shared === true) return true;
  if (Array.isArray(record.businessIds)) {
    const ids = record.businessIds.map((v: unknown) => opsStr(v)).filter(Boolean);
    return ids.length === 0 || ids.includes(opsBusinessFilter);
  }
  const businessId = opsStr(record.businessId);
  return !businessId || businessId === opsBusinessFilter;
}

function opsExpertBusinessLabel(expert: OpsRecord): string {
  if (expert.shared === true) return "All businesses";
  const ids = Array.isArray(expert.businessIds)
    ? expert.businessIds.map((v: unknown) => opsStr(v)).filter(Boolean)
    : [];
  return ids.length ? ids.map(opsBusinessName).join(", ") : "Main Business";
}

function opsDateRange(): { fromMs: number; toMs: number } {
  const now = Date.now();
  const fromApi = opsTry(
    () => opsApi.dateRangePreset?.(opsDatePreset, now) ?? opsApi.dateRangePreset?.(opsDatePreset)
  ) as OpsRecord | null;
  if (fromApi && typeof fromApi === "object") {
    const fromMs =
      opsMs(fromApi.fromMs) || opsMs(fromApi.startMs) || opsMs(fromApi.from) ||
      opsMs(fromApi.start) || opsMs(fromApi.sinceMs);
    const toMs =
      opsMs(fromApi.toMs) || opsMs(fromApi.endMs) || opsMs(fromApi.to) ||
      opsMs(fromApi.end) || opsMs(fromApi.untilMs) || now;
    if (fromMs > 0 && toMs >= fromMs) return { fromMs, toMs };
  }
  const day = 24 * 60 * 60 * 1000;
  switch (opsDatePreset) {
    case "today": {
      const start = new Date();
      start.setHours(0, 0, 0, 0);
      return { fromMs: start.getTime(), toMs: now };
    }
    case "7d": return { fromMs: now - 7 * day, toMs: now };
    case "30d": return { fromMs: now - 30 * day, toMs: now };
    case "90d": return { fromMs: now - 90 * day, toMs: now };
    default: return { fromMs: 0, toMs: now };
  }
}

function opsInDateRange(record: OpsRecord): boolean {
  const ms = opsRecordMs(record);
  if (!ms) return true;
  const { fromMs, toMs } = opsDateRange();
  return ms >= fromMs && ms <= toMs;
}

function opsFiltered(key: string, useDate = true): OpsRecord[] {
  return opsArr(ensureOpsState()[key]).filter(
    (record) => opsInBusiness(record) && (!useDate || opsInDateRange(record))
  );
}

function opsExpertPaused(expert: OpsRecord): boolean {
  return expert.paused === true || opsStr(expert.status) === "paused";
}

function opsExpertsFiltered(): OpsRecord[] {
  const state = ensureOpsState();
  const all = opsArr(state.experts);
  const fromApi = opsTry(
    () =>
      opsApi.filterExperts?.(state, {
        businessId: opsBusinessFilter || undefined,
        query: opsExpertQuery || undefined,
        search: opsExpertQuery || undefined,
      }) ??
      opsApi.filterExperts?.(all, {
        businessId: opsBusinessFilter || undefined,
        query: opsExpertQuery || undefined,
      })
  );
  if (Array.isArray(fromApi) && fromApi.length <= all.length) {
    const ids = new Set(all.map((e) => opsStr(e.id)));
    const records = opsArr(fromApi).filter((e) => ids.has(opsStr(e.id)));
    // Still apply the local business/search filter on top for consistency.
    return records.filter((e) => opsInBusiness(e) && opsExpertMatchesQuery(e));
  }
  return all.filter((e) => opsInBusiness(e) && opsExpertMatchesQuery(e));
}

function opsExpertMatchesQuery(expert: OpsRecord): boolean {
  const query = opsExpertQuery.trim().toLowerCase();
  if (!query) return true;
  return [expert.name, expert.role, expert.responsibility, expert.title, expert.department]
    .map((v) => opsStr(v).toLowerCase())
    .some((v) => v.includes(query));
}

function opsCompletionPercent(expert: OpsRecord): number | null {
  const state = ensureOpsState();
  const { fromMs, toMs } = opsDateRange();
  const fromApi = opsTry(() =>
    opsApi.completionForExpert?.(
      state,
      opsStr(expert.id),
      networkProject ? [networkProject] : null,
      fromMs,
      toMs
    )
  ) as OpsRecord | null;
  if (fromApi && typeof fromApi === "object" && fromApi.percent !== null && fromApi.percent !== undefined) {
    const numeric = Number(fromApi.percent);
    if (Number.isFinite(numeric)) return Math.max(0, Math.min(100, Math.round(numeric)));
  }
  const records = opsArr(state.records).filter(
    (r) => opsStr(r.expertId) === opsStr(expert.id) && opsInDateRange(r)
  );
  if (!records.length) return null;
  const done = records.filter((r) => opsStr(r.status) === "done").length;
  return Math.round((done / records.length) * 100);
}

function opsCurrentTask(expert: OpsRecord): { title: string; status: string } | null {
  const state = ensureOpsState();
  const fromApi = opsTry(() =>
    opsApi.currentTaskForExpert?.(state, opsStr(expert.id), networkProject ? [networkProject] : null)
  ) as OpsRecord | null;
  if (fromApi && typeof fromApi === "object" && opsStr(fromApi.title)) {
    return { title: opsStr(fromApi.title), status: opsStr(fromApi.status || "pending") };
  }
  const mine = opsArr(state.records)
    .filter((r) => (opsStr(r.expertId) === opsStr(expert.id) ||
      (!opsStr(r.expertId) && opsStr(expert.accountId) && opsStr(r.accountId) === opsStr(expert.accountId))) &&
      (opsStr(r.status) === "running" || opsStr(r.status) === "pending"))
    .sort((a, b) => (opsStr(a.status) === opsStr(b.status)
      ? opsRecordMs(b) - opsRecordMs(a)
      : opsStr(a.status) === "running" ? -1 : 1));
  return mine.length
    ? { title: opsStr(mine[0].title || "Untitled task"), status: opsStr(mine[0].status) }
    : null;
}

function opsHealthInfo(): { score: number | null; label: string; reasons: string[] } {
  const state = ensureOpsState();
  const fromApi = opsTry(() =>
    opsApi.opsHealth?.(state, snapshot?.accounts || [])
  ) as OpsRecord | null;
  if (fromApi && typeof fromApi === "object" && opsStr(fromApi.label)) {
    return {
      score: null,
      label: opsStr(fromApi.label),
      reasons: Array.isArray(fromApi.reasons)
        ? fromApi.reasons.map((r: unknown) => opsStr(r)).filter(Boolean)
        : [],
    };
  }
  const pending = opsFiltered("decisions").filter((d) => opsStr(d.status) === "pending").length;
  if (state.settings.killSwitch) {
    return { score: null, label: "Paused by kill switch", reasons: ["Kill switch is on."] };
  }
  return pending
    ? { score: null, label: "Needs attention", reasons: [`${pending} decision(s) waiting.`] }
    : { score: null, label: "Healthy", reasons: [] };
}

function opsProjectTaskTotals(): Record<string, number> {
  const totals: Record<string, number> = {
    total: 0, pending: 0, running: 0, done: 0, failed: 0, blocked: 0,
  };
  for (const project of networkProjects) {
    for (const key of Object.keys(totals)) {
      totals[key] += project.taskCounts[key] || 0;
    }
  }
  if (!totals.total) {
    totals.total =
      totals.pending + totals.running + totals.done + totals.failed + totals.blocked;
  }
  return totals;
}

function opsDueSchedules(): OpsRecord[] {
  const state = ensureOpsState();
  const now = Date.now();
  const fromApi = opsTry(
    () => opsApi.dueSchedules?.(state, now) ?? opsApi.dueSchedules?.(state)
  );
  if (Array.isArray(fromApi)) {
    const ids = new Set(opsArr(fromApi).map((s) => opsStr(s.id)));
    return opsArr(state.schedules).filter((s) => ids.has(opsStr(s.id)) && opsInBusiness(s));
  }
  return opsArr(state.schedules).filter(
    (s) =>
      opsInBusiness(s) &&
      s.enabled !== false &&
      opsMs(s.nextRunMs) > 0 &&
      opsMs(s.nextRunMs) <= now
  );
}

function opsComputeNextRun(schedule: OpsRecord): number {
  const now = Date.now();
  if (typeof opsApi.computeNextRun === "function") {
    const result = opsTry(() =>
      opsApi.computeNextRun(
        {
          cadence: opsStr(schedule.cadence || "weekly"),
          time: opsStr(schedule.time || "09:00"),
          weekday: typeof schedule.weekday === "number" ? schedule.weekday : null,
          timezone: opsStr(schedule.timezone),
          nextRunMs: typeof schedule.nextRunMs === "number" ? schedule.nextRunMs : null,
        },
        now
      )
    );
    return opsMs(result); // 0 when a one-time schedule has passed
  }
  const day = 24 * 60 * 60 * 1000;
  return now + (opsStr(schedule.cadence) === "daily" ? day : 7 * day);
}

function opsTemplates(kind: "expert" | "workflow"): OpsRecord[] {
  const fromApi = opsArr(
    kind === "expert" ? opsApi.EXPERT_TEMPLATES : opsApi.WORKFLOW_TEMPLATES
  );
  if (fromApi.length) return fromApi;
  return kind === "expert" ? OPS_FALLBACK_EXPERT_TEMPLATES : [];
}

function opsTemplateName(template: OpsRecord): string {
  return opsStr(template.name || template.title || template.role || "Template");
}

function opsAsk(label: string, initial = ""): string | null {
  const value = window.prompt(label, initial);
  if (value === null) return null;
  return value.trim();
}

function opsDownload(filename: string, text: string, mime = "text/plain"): void {
  try {
    const blob = new Blob([text], { type: `${mime};charset=utf-8` });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 4000);
  } catch {
    showToast("Download is not available here; use Copy instead.", 5000);
  }
}

async function opsCopy(text: string, label: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    showToast(`${label} copied.`, 4000);
  } catch {
    showToast("Copy failed on this device; use Download instead.", 5000);
  }
}

function opsStat(label: string, value: string, sub = ""): string {
  return `<div class="ops-stat"><div class="ops-stat-value">${esc(value)}</div>
    <div class="ops-stat-label">${esc(label)}</div>
    ${sub ? `<div class="ops-muted">${esc(sub)}</div>` : ""}</div>`;
}

function opsProgressBar(percent: number): string {
  const clamped = Math.max(0, Math.min(100, Math.round(percent)));
  return `<div class="ops-bar" role="progressbar" aria-valuenow="${clamped}" aria-valuemin="0" aria-valuemax="100">
    <div class="ops-bar-fill" style="width:${clamped}%"></div></div>`;
}

function renderOpsNav(): string {
  const state = ensureOpsState();
  const kill = state.settings.killSwitch === true;
  return `
    <div class="ops-nav" role="tablist" aria-label="Muse Network operations">
      ${OPS_TABS.map(
        (tab) => `<button type="button" role="tab" aria-selected="${opsTab === tab.id}"
          class="ops-chip ${opsTab === tab.id ? "active" : ""}" data-ops-tab="${tab.id}">${esc(tab.label)}</button>`
      ).join("")}
    </div>
    ${
      opsTab !== "projects"
        ? `<div class="ops-filters">
            <select id="ops-business-filter" class="network-select ops-filter-select" aria-label="Business filter">
              <option value="" ${opsBusinessFilter === "" ? "selected" : ""}>All businesses</option>
              ${state.businesses
                .map(
                  (b: OpsRecord) => `<option value="${esc(opsStr(b.id))}" ${
                    opsBusinessFilter === opsStr(b.id) ? "selected" : ""
                  }>${esc(opsStr(b.name || "Business"))}</option>`
                )
                .join("")}
            </select>
            <select id="ops-date-preset" class="network-select ops-filter-select" aria-label="Date range">
              ${[
                ["all", "All time"], ["today", "Today"], ["7d", "Last 7 days"],
                ["30d", "Last 30 days"], ["90d", "Last 90 days"],
              ]
                .map(
                  ([value, label]) => `<option value="${value}" ${
                    opsDatePreset === value ? "selected" : ""
                  }>${label}</option>`
                )
                .join("")}
            </select>
            <button type="button" class="btn sm" id="btn-ops-add-business">+ Business</button>
          </div>
          ${kill ? `<div class="ops-kill-banner">Kill switch is ON — new instructions are blocked until you turn it off in Settings.</div>` : ""}`
        : ""
    }`;
}

function renderOpsScreen(): string {
  return `
    <header class="app-header">
      ${renderBrandBar()}
      <div class="header-main-row">
        <div class="header-left">
          <div>
            <div class="header-title">Muse Network</div>
            <div class="header-sub">Operations — ${esc(OPS_TABS.find((t) => t.id === opsTab)?.label || "")}</div>
          </div>
        </div>
        <div class="header-actions">
          <button class="btn sm primary" id="btn-network-new">+ New Project</button>
        </div>
      </div>
    </header>
    <main class="main-scroll">
      ${renderOpsNav()}
      ${renderOpsSection()}
    </main>
    ${renderBottomTabBar()}
    ${renderAccountSwitcherSheet()}
    ${renderNetworkProjectEditorSheet()}
    ${renderNetworkSkillPickerSheet()}
  `;
}

function renderOpsSection(): string {
  switch (opsTab) {
    case "team": return renderOpsTeam();
    case "tasks": return renderOpsTasks();
    case "decisions": return renderOpsDecisions();
    case "schedules": return renderOpsSchedules();
    case "chief": return renderOpsChief();
    case "reports": return renderOpsReports();
    case "updates": return renderOpsUpdates();
    case "activity": return renderOpsActivity();
    case "status": return renderOpsStatus();
    case "settings": return renderOpsSettings();
    default: return renderOpsCommand();
  }
}

function renderOpsCommand(): string {
  const state = ensureOpsState();
  const health = opsHealthInfo();
  const totals = opsProjectTaskTotals();
  const experts = opsExpertsFiltered();
  const pending = opsFiltered("decisions").filter((d) => opsStr(d.status) === "pending");
  const due = opsDueSchedules();
  const recent = [...opsFiltered("audit")].sort((a, b) => opsRecordMs(b) - opsRecordMs(a)).slice(0, 6);
  return `
    <div class="ops-grid">
      ${opsStat("Health", health.label, opsStr(state.settings.autonomy || "manual") + " autonomy")}
      ${opsStat("Experts active", `${experts.filter((e) => !opsExpertPaused(e)).length}/${experts.length}`)}
      ${opsStat("Tasks done", totals.total ? `${totals.done}/${totals.total}` : "0", totals.running ? `${totals.running} running` : "")}
      ${opsStat("Decisions pending", String(pending.length))}
      ${opsStat("Schedules due", String(due.length))}
      ${opsStat("Projects", String(networkProjects.length), networkProjects.some((p) => p.status === "running") ? "one running" : "")}
    </div>
    <div class="card network-section">
      <h2>Command</h2>
      <p>Give an instruction to the Chief of Staff, clear pending decisions, or run due schedules. Operations data is saved on this device; instructions create a real Muse Network project on your computer when it is reachable.</p>
      ${opsHealthInfo().reasons.length ? `<p>${opsHealthInfo().reasons.slice(0, 4).map((r) => esc(r)).join("<br>")}</p>` : ""}
      <div class="ops-actions">
        <button class="btn sm primary" data-ops-goto="chief">Chief of Staff</button>
        <button class="btn sm" data-ops-goto="team">Give Instruction</button>
        <button class="btn sm" data-ops-goto="decisions">Decisions (${pending.length})</button>
        <button class="btn sm" data-ops-goto="schedules">Schedules (${due.length} due)</button>
        <button class="btn sm ${state.settings.killSwitch ? "primary" : "danger"}" id="btn-ops-kill-toggle">
          ${state.settings.killSwitch ? "Turn kill switch off" : "Kill switch"}
        </button>
      </div>
    </div>
    ${
      pending.length
        ? `<div class="card network-section"><h2>Needs your decision</h2>
            ${pending.slice(0, 5).map((d) => renderOpsDecisionCard(d)).join("")}</div>`
        : ""
    }
    ${
      due.length
        ? `<div class="card network-section"><h2>Due schedules</h2>
            ${due.map((s) => renderOpsScheduleCard(s)).join("")}</div>`
        : ""
    }
    <div class="card network-section">
      <h2>Recent activity</h2>
      ${recent.length ? recent.map((a) => renderOpsAuditRow(a)).join("") : `<p style="margin-bottom:0">No operations activity yet.</p>`}
    </div>`;
}

function renderOpsExpertCard(expert: OpsRecord): string {
  const paused = opsExpertPaused(expert);
  const percent = opsCompletionPercent(expert);
  const current = opsCurrentTask(expert);
  const account = snapshot?.accounts.find((a) => a.id === opsStr(expert.accountId));
  return `
    <article class="network-task-card">
      <div class="network-task-head">
        <div class="network-task-title">${esc(opsStr(expert.name || expert.title || "Unnamed expert"))}</div>
        <span class="badge ${paused ? "warn" : "ok"}">${paused ? "Paused" : "Active"}</span>
      </div>
      <div class="network-task-meta">
        <span>${esc(opsStr(expert.title || expert.role || "Expert"))}</span>
        ${expert.department ? `<span>${esc(opsStr(expert.department))}</span>` : ""}
        <span>${esc(opsExpertBusinessLabel(expert))}</span>
        <span>${account ? `Account: ${esc(account.alias)}` : "No account assigned"}</span>
        <span>${percent === null ? "No work record" : `Recorded tasks completed ${percent}%`}</span>
      </div>
      <div class="ops-muted">Current task: ${current ? `${esc(current.title)} (${esc(current.status)})` : "No pending task on record"}</div>
      ${opsProgressBar(percent ?? 0)}
      ${expert.responsibility ? `<div class="network-task-instructions">${esc(opsStr(expert.responsibility))}</div>` : ""}
      ${paused && expert.pauseReason ? `<div class="ops-muted">Pause reason: ${esc(opsStr(expert.pauseReason))}</div>` : ""}
      <div class="ops-actions">
        <button class="btn sm primary" data-ops-instruct="${esc(opsStr(expert.id))}" ${paused ? "disabled" : ""}>Give Instruction</button>
        <button class="btn sm" data-ops-expert-pause="${esc(opsStr(expert.id))}">${paused ? "Resume" : "Pause"}</button>
        <button class="btn sm" data-ops-expert-edit="${esc(opsStr(expert.id))}">Edit</button>
        <button class="btn sm danger" data-ops-expert-delete="${esc(opsStr(expert.id))}">Delete</button>
      </div>
    </article>`;
}

function renderOpsTeam(): string {
  const experts = opsExpertsFiltered();
  const templates = opsTemplates("expert");
  return `
    <div class="card network-section">
      <h2>Team — Experts</h2>
      <p>Add experts from templates or create your own, pause them, and give instructions that become Muse Network projects.</p>
      <input id="ops-expert-search" class="ops-input" type="search" placeholder="Search experts"
        value="${esc(opsExpertQuery)}" aria-label="Search experts" />
      <div class="ops-actions" style="margin-top:10px">
        <button class="btn sm primary" id="btn-ops-expert-new">+ Custom Expert</button>
        <button class="btn sm" id="btn-ops-team-create">Create 15-expert team</button>
      </div>
      <p class="ops-muted" style="margin-top:10px">15-expert business team: Sales &amp; Offer, PA, POS, SEO, Ads, Tracking, Daily Audit, Customer Care, HR, Shopify Store, Creative, UI/UX, Automation, Website &amp; Hosting, CRO.</p>
      <div class="network-editor-label" style="margin-top:12px">Expert templates</div>
      <div class="ops-actions">
        ${templates
          .map(
            (template, index) => `<button class="btn sm" data-ops-expert-template="${index}">+ ${esc(
              opsStr(template.title || opsTemplateName(template))
            )}</button>`
          )
          .join("")}
      </div>
    </div>
    ${
      experts.length
        ? `<div class="network-task-list" style="margin-top:12px">${experts.map(renderOpsExpertCard).join("")}</div>`
        : `<div class="empty-state" style="margin-top:12px">No experts match this business filter or search. Add one from a template above.</div>`
    }`;
}

function renderOpsDecisionCard(decision: OpsRecord): string {
  const status = opsStr(decision.status || "pending");
  return `
    <article class="network-task-card" style="margin-top:10px">
      <div class="network-task-head">
        <div class="network-task-title">${esc(opsStr(decision.title || "Untitled decision"))}</div>
        <span class="badge ${status === "approved" ? "ok" : status === "rejected" ? "err" : "warn"}">${esc(status)}</span>
      </div>
      <div class="network-task-meta">
        <span>${esc(opsBusinessName(opsStr(decision.businessId)))}</span>
        ${opsRecordMs(decision) ? `<span>${esc(formatNetworkTime(opsRecordMs(decision)))}</span>` : ""}
      </div>
      ${decision.detail ? `<div class="network-task-instructions">${esc(opsStr(decision.detail))}</div>` : ""}
      ${decision.recommendation ? `<div class="ops-muted">Recommended: ${esc(opsStr(decision.recommendation))}</div>` : ""}
      ${decision.exactPreview ? `<div class="network-result">${esc(opsStr(decision.exactPreview))}</div>` : ""}
      <div class="ops-actions">
        ${status === "pending" ? `
          <button class="btn sm primary" data-ops-decision-approve="${esc(opsStr(decision.id))}">Approve</button>
          <button class="btn sm danger" data-ops-decision-reject="${esc(opsStr(decision.id))}">Reject</button>` : ""}
        <button class="btn sm" data-ops-decision-delete="${esc(opsStr(decision.id))}">Delete</button>
      </div>
    </article>`;
}

function renderOpsDecisions(): string {
  const decisions = [...opsFiltered("decisions")].sort(
    (a, b) => opsRecordMs(b) - opsRecordMs(a)
  );
  const pending = decisions.filter((d) => opsStr(d.status) === "pending").length;
  return `
    <div class="card network-section">
      <h2>Decisions</h2>
      <p>${pending} pending · ${decisions.filter((d) => opsStr(d.status) === "approved").length} approved ·
        ${decisions.filter((d) => opsStr(d.status) === "rejected").length} rejected in this view.</p>
      <div class="ops-actions"><button class="btn sm primary" id="btn-ops-decision-new">+ New Decision</button></div>
    </div>
    ${decisions.length ? decisions.map(renderOpsDecisionCard).join("") :
      `<div class="empty-state" style="margin-top:12px">No decisions in this business / date view.</div>`}`;
}

function renderOpsScheduleCard(schedule: OpsRecord): string {
  const enabled = schedule.enabled !== false;
  const nextRun = opsMs(schedule.nextRunMs);
  const due = enabled && nextRun > 0 && nextRun <= Date.now();
  const expert = ensureOpsState().experts.find(
    (e: OpsRecord) => opsStr(e.id) === opsStr(schedule.expertId)
  );
  return `
    <article class="network-task-card" style="margin-top:10px">
      <div class="network-task-head">
        <div class="network-task-title">${esc(opsStr(schedule.title || schedule.name || "Untitled schedule"))}</div>
        <span class="badge ${due ? "warn" : enabled ? "ok" : ""}">${due ? "Due" : enabled ? "Active" : "Paused"}</span>
      </div>
      <div class="network-task-meta">
        <span>${esc(opsStr(schedule.cadence || "weekly"))}${schedule.time ? ` at ${esc(opsStr(schedule.time))}` : ""}</span>
        <span>${esc(opsBusinessName(opsStr(schedule.businessId)))}</span>
        ${expert ? `<span>${esc(opsStr(expert.name))}</span>` : ""}
        <span>Next: ${nextRun ? esc(formatNetworkTime(nextRun)) : "not set"}</span>
      </div>
      ${schedule.instructions ? `<div class="network-task-instructions">${esc(opsStr(schedule.instructions))}</div>` : ""}
      <div class="ops-actions">
        <button class="btn sm primary" data-ops-schedule-run="${esc(opsStr(schedule.id))}">Run Now</button>
        <button class="btn sm" data-ops-schedule-toggle="${esc(opsStr(schedule.id))}">${enabled ? "Pause" : "Enable"}</button>
        <button class="btn sm" data-ops-schedule-edit="${esc(opsStr(schedule.id))}">Edit</button>
        <button class="btn sm danger" data-ops-schedule-delete="${esc(opsStr(schedule.id))}">Delete</button>
      </div>
    </article>`;
}

function renderOpsSchedules(): string {
  const schedules = [...opsFiltered("schedules", false)].sort(
    (a, b) => (opsMs(a.nextRunMs) || Infinity) - (opsMs(b.nextRunMs) || Infinity)
  );
  return `
    <div class="card network-section">
      <h2>Schedules</h2>
      <p>Recurring operations work. “Run Now” records a run and advances the next run; schedules do not execute by themselves while the app is closed.</p>
      <div class="ops-actions"><button class="btn sm primary" id="btn-ops-schedule-new">+ New Schedule</button></div>
    </div>
    ${schedules.length ? schedules.map(renderOpsScheduleCard).join("") :
      `<div class="empty-state" style="margin-top:12px">No schedules for this business yet.</div>`}`;
}

function renderOpsTasks(): string {
  const totals = opsProjectTaskTotals();
  const records = [...opsFiltered("records")].sort((a, b) => opsRecordMs(b) - opsRecordMs(a));
  const percent = totals.total ? Math.round((totals.done / totals.total) * 100) : 0;
  return `
    <div class="ops-grid">
      ${opsStat("Pending", String(totals.pending))}
      ${opsStat("Running", String(totals.running))}
      ${opsStat("Done", String(totals.done), `${percent}% complete`)}
      ${opsStat("Failed", String(totals.failed))}
      ${opsStat("Blocked", String(totals.blocked))}
      ${opsStat("Records", String(records.length))}
    </div>
    ${opsProgressBar(percent)}
    <div class="card network-section">
      <h2>Task Board</h2>
      <p>Counts come from your Muse Network projects. Open Projects for the full board, or track standalone operations records here.</p>
      <div class="ops-actions">
        <button class="btn sm primary" data-ops-goto="projects">Open Projects</button>
        <button class="btn sm" id="btn-ops-record-new">+ Add Record</button>
      </div>
      ${networkProjects.length ? networkProjects.map((project) => `
        <div class="ops-row">
          <span class="ops-row-main"><strong>${esc(project.name || "Untitled project")}</strong>
            <span class="ops-muted"> · ${esc(networkTaskCountsText(project.taskCounts))}</span></span>
          ${networkStatusChip(project.status)}
        </div>`).join("") : `<p style="margin-bottom:0">No projects loaded yet. Open Projects and refresh.</p>`}
    </div>
    <div class="card network-section">
      <h2>Operations Records</h2>
      ${records.length ? records.slice(0, 40).map((record) => {
        const status = opsStr(record.status || "open");
        const done = ["done", "completed", "complete"].includes(status.toLowerCase());
        return `<div class="ops-row">
          <span class="ops-row-main"><strong>${esc(opsStr(record.title || record.name || "Record"))}</strong>
            <span class="ops-muted"> · ${esc(status)}${opsRecordMs(record) ? ` · ${esc(formatNetworkTime(opsRecordMs(record)))}` : ""}</span></span>
          ${done ? "" : `<button class="btn sm" data-ops-record-done="${esc(opsStr(record.id))}">Done</button>`}
          <button class="btn sm danger" data-ops-record-delete="${esc(opsStr(record.id))}">Delete</button>
        </div>`;
      }).join("") : `<p style="margin-bottom:0">No records in this view. Instructions and schedule runs are recorded here.</p>`}
    </div>`;
}

function opsChiefExpert(): OpsRecord | null {
  const experts = opsArr(ensureOpsState().experts);
  return (
    experts.find((e) => /chief/i.test(`${opsStr(e.title)} ${opsStr(e.name)}`)) ||
    null
  );
}

function renderOpsChief(): string {
  const chief = opsChiefExpert();
  const pending = opsFiltered("decisions").filter((d) => opsStr(d.status) === "pending");
  const due = opsDueSchedules();
  const workflows = opsFiltered("workflows", false);
  const triggers = opsFiltered("triggers", false);
  const templates = opsTemplates("workflow");
  return `
    <div class="card network-section">
      <h2>Chief of Staff</h2>
      ${chief ? `
        <p><strong>${esc(opsStr(chief.name))}</strong> · ${esc(opsStr(chief.title || "Chief of Staff"))} ·
          ${opsExpertPaused(chief) ? "paused" : "active"} · ${opsCompletionPercent(chief) === null ? "no work record" : `${opsCompletionPercent(chief)}% complete`}</p>
        ${chief.responsibility ? `<p>${esc(opsStr(chief.responsibility))}</p>` : ""}
        <div class="ops-actions">
          <button class="btn sm primary" data-ops-instruct="${esc(opsStr(chief.id))}" ${opsExpertPaused(chief) ? "disabled" : ""}>Give Instruction</button>
          <button class="btn sm" data-ops-expert-pause="${esc(opsStr(chief.id))}">${opsExpertPaused(chief) ? "Resume" : "Pause"}</button>
        </div>` : `
        <p>No Chief of Staff yet. Add one to coordinate the team and prepare decision briefs.</p>
        <div class="ops-actions"><button class="btn sm primary" id="btn-ops-chief-add">+ Add Chief of Staff</button></div>`}
      <p style="margin-top:12px">${pending.length} decision(s) pending · ${due.length} schedule(s) due ·
        health ${esc(opsHealthInfo().label)}.</p>
      <div class="ops-actions">
        <button class="btn sm" data-ops-goto="decisions">Review Decisions</button>
        <button class="btn sm" data-ops-goto="schedules">Review Schedules</button>
        <button class="btn sm" data-ops-goto="reports">Reports</button>
      </div>
    </div>
    <div class="card network-section">
      <h2>Workflows</h2>
      ${templates.length ? `
        <div class="network-editor-label">Workflow templates</div>
        <div class="ops-actions">${templates.map((template, index) =>
          `<button class="btn sm" data-ops-workflow-template="${index}">+ ${esc(opsTemplateName(template))}</button>`
        ).join("")}</div>` : `<p>No workflow templates are available in this build.</p>`}
      <div class="ops-actions" style="margin-top:10px">
        <button class="btn sm" id="btn-ops-workflow-new">+ Custom Workflow</button>
      </div>
      ${workflows.length ? workflows.map((workflow) => `
        <div class="ops-row">
          <span class="ops-row-main"><strong>${esc(opsStr(workflow.name || workflow.title || "Workflow"))}</strong>
            <span class="ops-muted"> · ${Array.isArray(workflow.steps) ? workflow.steps.length : 0} step(s)${workflow.description ? ` · ${esc(opsStr(workflow.description))}` : ""}</span></span>
          <button class="btn sm danger" data-ops-workflow-delete="${esc(opsStr(workflow.id))}">Delete</button>
        </div>`).join("") : `<p style="margin-bottom:0">No workflows saved yet.</p>`}
    </div>
    <div class="card network-section">
      <h2>Triggers</h2>
      <p>Saved trigger rules for operations follow-ups. They are stored on this device and do not fire while the app is closed.</p>
      <div class="ops-actions"><button class="btn sm" id="btn-ops-trigger-new">+ Add Trigger</button></div>
      ${triggers.length ? triggers.map((trigger) => `
        <div class="ops-row">
          <span class="ops-row-main"><strong>${esc(opsStr(trigger.name || trigger.title || "Trigger"))}</strong>
            <span class="ops-muted"> · ${esc(opsStr(trigger.event || ""))}${trigger.action ? ` → ${esc(opsStr(trigger.action))}` : ""} · ${trigger.enabled === false ? "disabled" : "enabled"}</span></span>
          <button class="btn sm danger" data-ops-trigger-delete="${esc(opsStr(trigger.id))}">Delete</button>
        </div>`).join("") : `<p style="margin-bottom:0">No triggers saved yet.</p>`}
    </div>`;
}

function opsBuildLocalReport(): string {
  const state = ensureOpsState();
  const totals = opsProjectTaskTotals();
  const decisions = opsFiltered("decisions");
  const decided = decisions.filter((d) => opsStr(d.status) !== "pending");
  const approval = decided.length
    ? Math.round((decided.filter((d) => opsStr(d.status) === "approved").length / decided.length) * 100)
    : 0;
  const completion = totals.total ? Math.round((totals.done / totals.total) * 100) : 0;
  const lines = [
    "# Muse Network operations report",
    "",
    `Generated: ${new Date().toLocaleString()}`,
    `Business: ${opsBusinessFilter ? opsBusinessName(opsBusinessFilter) : "All businesses"}`,
    `Date range: ${opsDatePreset}`,
    `Health: ${opsHealthInfo().label}`,
    `Kill switch: ${state.settings.killSwitch ? "ON" : "off"} · Autonomy: ${opsStr(state.settings.autonomy)}`,
    "",
    `## Tasks`,
    `${totals.done}/${totals.total} done (${completion}%) · ${totals.running} running · ${totals.failed} failed · ${totals.blocked} blocked`,
    "",
    "## Experts",
    ...opsExpertsFiltered().map((e) =>
      `- ${opsStr(e.name)} (${opsStr(e.role)}) — ${opsCompletionPercent(e) === null ? "no work record" : `${opsCompletionPercent(e)}%`}${opsExpertPaused(e) ? " [paused]" : ""}`
    ),
    "",
    "## Decisions",
    `${decisions.filter((d) => opsStr(d.status) === "pending").length} pending · approval ${approval}%`,
    ...decisions.map((d) => `- [${opsStr(d.status)}] ${opsStr(d.title)}`),
    "",
    "## Schedules",
    ...opsFiltered("schedules", false).map((s) =>
      `- ${opsStr(s.title)} (${opsStr(s.cadence)}), next ${opsMs(s.nextRunMs) ? formatNetworkTime(opsMs(s.nextRunMs)) : "not set"}${s.enabled === false ? " [paused]" : ""}`
    ),
    "",
    "## KPIs",
    ...opsFiltered("kpis", false).map((k) =>
      `- ${opsStr(k.name)}: ${opsStr(k.current)}${k.target !== undefined && k.target !== "" ? ` / ${opsStr(k.target)}` : ""}${k.unit ? ` ${opsStr(k.unit)}` : ""}`
    ),
  ];
  return lines.join("\n");
}

function opsGenerateReport(): string {
  const state = ensureOpsState();
  const { fromMs, toMs } = opsDateRange();
  const fromApi = opsTry(() => opsApi.exportOpsReport?.(state, fromMs, toMs, "md"));
  if (typeof fromApi === "string" && fromApi.trim()) return fromApi;
  return opsBuildLocalReport();
}

function renderOpsReports(): string {
  const totals = opsProjectTaskTotals();
  const completion = totals.total ? Math.round((totals.done / totals.total) * 100) : 0;
  const decisions = opsFiltered("decisions");
  const decided = decisions.filter((d) => opsStr(d.status) !== "pending");
  const approval = decided.length
    ? Math.round((decided.filter((d) => opsStr(d.status) === "approved").length / decided.length) * 100)
    : 0;
  const kpis = opsFiltered("kpis", false);
  const experts = opsExpertsFiltered();
  return `
    <div class="ops-grid">
      ${opsStat("Task completion", `${completion}%`, `${totals.done}/${totals.total} done`)}
      ${opsStat("Decision approval", `${approval}%`, `${decided.length} decided`)}
      ${opsStat("Health", opsHealthInfo().label)}
      ${opsStat("Experts", String(experts.length), `${experts.filter((e) => opsExpertPaused(e)).length} paused`)}
    </div>
    ${opsProgressBar(completion)}
    <div class="card network-section">
      <h2>Reports</h2>
      <p>Generate an operations report for the current business and date view, then download or copy it.</p>
      <div class="ops-actions">
        <button class="btn sm primary" id="btn-ops-report-generate">Generate Report</button>
        <button class="btn sm" id="btn-ops-report-download" ${opsReportText ? "" : "disabled"}>Download</button>
        <button class="btn sm" id="btn-ops-report-copy" ${opsReportText ? "" : "disabled"}>Copy</button>
      </div>
      ${opsReportText ? `<div class="network-result" style="margin-top:12px">${esc(opsReportText)}</div>` : ""}
    </div>
    <div class="card network-section">
      <h2>KPIs</h2>
      <div class="ops-actions"><button class="btn sm" id="btn-ops-kpi-new">+ Add KPI</button></div>
      ${kpis.length ? kpis.map((kpi) => {
        const value = Number(kpi.current) || 0;
        const target = Number(kpi.target) || 0;
        const percent = target > 0 ? Math.round((value / target) * 100) : 0;
        return `<div class="ops-row">
          <span class="ops-row-main"><strong>${esc(opsStr(kpi.name || "KPI"))}</strong>
            <span class="ops-muted"> · ${esc(opsStr(kpi.current))}${target ? ` / ${esc(opsStr(kpi.target))} (${percent}%)` : ""}${kpi.unit ? ` ${esc(opsStr(kpi.unit))}` : ""}</span></span>
          <button class="btn sm danger" data-ops-kpi-delete="${esc(opsStr(kpi.id))}">Delete</button>
        </div>${target ? opsProgressBar(percent) : ""}`;
      }).join("") : `<p style="margin-bottom:0">No KPIs yet for this business.</p>`}
    </div>
    <div class="card network-section">
      <h2>Expert Completion</h2>
      ${experts.length ? experts.map((expert) => `
        <div class="ops-row"><span class="ops-row-main">${esc(opsStr(expert.name))}</span>
          <span>${opsCompletionPercent(expert) === null ? "No work record" : `${opsCompletionPercent(expert)}%`}</span></div>
        ${opsProgressBar(opsCompletionPercent(expert) ?? 0)}`).join("") :
        `<p style="margin-bottom:0">No experts in this view.</p>`}
    </div>`;
}

function renderOpsUpdates(): string {
  const updates = [...opsFiltered("updates")].sort((a, b) => opsRecordMs(b) - opsRecordMs(a));
  return `
    <div class="card network-section">
      <h2>Updates</h2>
      <p>Business updates and announcements for the team.</p>
      <div class="ops-actions"><button class="btn sm primary" id="btn-ops-update-new">+ New Update</button></div>
    </div>
    ${updates.length ? updates.map((update) => `
      <article class="network-task-card" style="margin-top:10px">
        <div class="network-task-head">
          <div class="network-task-title">${esc(opsStr(update.title || update.name || "Update"))}</div>
          <span class="ops-muted">${opsRecordMs(update) ? esc(formatNetworkTime(opsRecordMs(update))) : ""}</span>
        </div>
        ${update.body || update.detail ? `<div class="network-task-instructions">${esc(opsStr(update.body || update.detail))}</div>` : ""}
        <div class="ops-actions">
          <button class="btn sm danger" data-ops-update-delete="${esc(opsStr(update.id))}">Delete</button>
        </div>
      </article>`).join("") :
      `<div class="empty-state" style="margin-top:12px">No updates in this business / date view.</div>`}`;
}

function renderOpsAuditRow(entry: OpsRecord): string {
  return `<div class="network-activity-row">
    <span class="network-activity-time">${opsRecordMs(entry) ? esc(formatNetworkTime(opsRecordMs(entry))) : ""}</span>
    <span>${esc(opsStr(entry.action || entry.message || "Activity"))}${entry.detail ? ` — ${esc(opsStr(entry.detail))}` : ""}${entry.actor ? ` <span class="ops-muted">(${esc(opsStr(entry.actor))})</span>` : ""}</span>
  </div>`;
}

function renderOpsActivity(): string {
  const audit = [...opsFiltered("audit")].sort((a, b) => opsRecordMs(b) - opsRecordMs(a));
  return `
    <div class="card network-section">
      <h2>Activity</h2>
      <p>Operations audit trail on this device, newest first.</p>
      <div class="ops-actions"><button class="btn sm danger" id="btn-ops-audit-clear">Clear Activity</button></div>
      <div class="network-activity-list" style="margin-top:12px">
        ${audit.length ? audit.slice(0, 100).map(renderOpsAuditRow).join("") :
          `<p style="margin-bottom:0">No activity in this date view.</p>`}
      </div>
    </div>`;
}

function renderOpsStatus(): string {
  const state = ensureOpsState();
  const accounts = snapshot?.accounts || [];
  const totals = opsProjectTaskTotals();
  return `
    <div class="ops-grid">
      ${opsStat("Health", opsHealthInfo().label)}
      ${opsStat("Accounts signed in", `${accounts.filter((a) => a.authState === "authenticated").length}/${accounts.length}`)}
      ${opsStat("Accounts working", String(accounts.filter((a) => a.botState === "working").length))}
      ${opsStat("Projects running", String(networkProjects.filter((p) => p.status === "running").length))}
      ${opsStat("Tasks running", String(totals.running))}
      ${opsStat("Kill switch", state.settings.killSwitch ? "ON" : "Off", opsStr(state.settings.autonomy))}
    </div>
    <div class="card network-section">
      <h2>Status</h2>
      <div class="ops-row"><span class="ops-row-main">Computer connection</span>
        <span>${transportStatus.connected ? (transportStatus.hostOnline ? "Online" : "Connected, host offline") : "Not connected"}</span></div>
      <div class="ops-row"><span class="ops-row-main">Desktop</span>
        <span>${esc(snapshot?.hostName || "-")}${snapshot?.appVersion ? ` · v${esc(snapshot.appVersion)}` : ""}</span></div>
      <div class="ops-row"><span class="ops-row-main">Pending decisions</span>
        <span>${opsFiltered("decisions").filter((d) => opsStr(d.status) === "pending").length}</span></div>
      <div class="ops-row"><span class="ops-row-main">Due schedules</span><span>${opsDueSchedules().length}</span></div>
      <div class="ops-row"><span class="ops-row-main">Operations storage</span><span>This device (${esc(OPS_STORAGE_KEY)})</span></div>
      <div class="ops-actions" style="margin-top:12px">
        <button class="btn sm" data-ops-goto="projects">Projects</button>
        <button class="btn sm" data-ops-goto="settings">Settings</button>
      </div>
    </div>`;
}

function renderOpsSettings(): string {
  const state = ensureOpsState();
  const autonomy = opsStr(state.settings.autonomy || "manual");
  return `
    <div class="card network-section">
      <h2>Settings</h2>
      <div class="ops-row">
        <span class="ops-row-main"><strong>Kill switch</strong>
          <span class="ops-muted"> · blocks new instructions</span></span>
        <button class="btn sm ${state.settings.killSwitch ? "primary" : "danger"}" id="btn-ops-kill-toggle">
          ${state.settings.killSwitch ? "Turn Off" : "Turn On"}</button>
      </div>
      <div class="network-editor-label" style="margin-top:14px">Autonomy</div>
      <div class="ops-actions">
        ${["off", "manual", "autopilot"].map((level) => `
          <button class="btn sm ${autonomy === level ? "primary" : ""}" data-ops-autonomy="${level}">
            ${esc(level.charAt(0).toUpperCase() + level.slice(1))}</button>`).join("")}
      </div>
      <p style="margin-top:10px">Off saves instruction projects without running them. Manual asks before running. Autopilot runs them straight away. Permission approvals in Muse still need your tap.</p>
      <div class="ops-row">
        <span class="ops-row-main"><strong>Notifications</strong></span>
        <button class="btn sm" id="btn-ops-notifications">${state.settings.notifications === false ? "Turn On" : "Turn Off"}</button>
      </div>
      <div class="network-editor-label" style="margin-top:14px">Missed schedules</div>
      <div class="ops-actions">
        ${["run", "skip"].map((policy) => `
          <button class="btn sm ${opsStr(state.settings.missedPolicy || "skip") === policy ? "primary" : ""}" data-ops-missed="${policy}">
            ${policy === "run" ? "Run when back" : "Skip missed"}</button>`).join("")}
      </div>
    </div>
    <div class="card network-section">
      <h2>Businesses</h2>
      <div class="ops-actions"><button class="btn sm primary" id="btn-ops-add-business-2">+ Business</button></div>
      ${state.businesses.map((business: OpsRecord) => `
        <div class="ops-row">
          <span class="ops-row-main"><strong>${esc(opsStr(business.name || "Business"))}</strong></span>
          <button class="btn sm" data-ops-business-rename="${esc(opsStr(business.id))}">Rename</button>
          <button class="btn sm danger" data-ops-business-delete="${esc(opsStr(business.id))}"
            ${state.businesses.length <= 1 ? "disabled" : ""}>Delete</button>
        </div>`).join("")}
    </div>
    <div class="card network-section">
      <h2>Backup</h2>
      <p>Export or import all operations data (businesses, experts, schedules, decisions, records, KPIs, updates, workflows, triggers, audit and settings) as JSON.</p>
      <div class="ops-actions">
        <button class="btn sm primary" id="btn-ops-backup-export">Export Backup</button>
        <button class="btn sm" id="btn-ops-backup-copy">Copy Backup</button>
        <button class="btn sm" id="btn-ops-backup-import-file">Import File</button>
        <button class="btn sm" id="btn-ops-backup-import-paste">Import Paste</button>
        <button class="btn sm danger" id="btn-ops-reset">Reset Operations</button>
      </div>
      <input id="ops-backup-file" type="file" accept="application/json,.json" hidden />
    </div>`;
}

// ---- Operations actions ----
function opsFind(key: string, id: string): OpsRecord | null {
  return opsArr(ensureOpsState()[key]).find((r) => opsStr(r.id) === id) || null;
}

function opsRemove(key: string, id: string, audit: string): void {
  const state = ensureOpsState();
  state[key] = opsArr(state[key]).filter((r) => opsStr(r.id) !== id);
  saveOps(audit);
}

function opsAddBusiness(): void {
  const name = opsAsk("Business name");
  if (!name) return;
  const state = ensureOpsState();
  const business: OpsRecord = {
    id: newNetworkId(), name, logo: "", createdAtMs: Date.now(),
  };
  state.businesses = [...state.businesses, business];
  opsBusinessFilter = opsStr(business.id);
  saveOps(`Business added: ${name}`);
  showToast(`Business “${name}” added.`, 4000);
}

function opsSignedInAccounts(): MobileAccount[] {
  return (snapshot?.accounts || []).filter((a) => a.authState === "authenticated");
}

function opsPickAccountId(current: string): string | null {
  const accounts = snapshot?.accounts || [];
  if (!accounts.length) return current;
  const list = accounts
    .map((a, i) => `${i + 1}. ${a.alias}${a.authState === "authenticated" ? "" : " (signed out)"}`)
    .join("\n");
  const answer = opsAsk(
    `Assign account (number, 0 = unassign, blank = keep current):\n${list}`,
    ""
  );
  if (answer === null || answer === "") return current;
  const index = Number(answer);
  if (index === 0) return "";
  if (Number.isInteger(index) && accounts[index - 1]) return accounts[index - 1].id;
  const byAlias = accounts.find(
    (a) => a.alias.toLowerCase() === answer.toLowerCase()
  );
  return byAlias ? byAlias.id : current;
}

function opsCreateExpertFromTemplate(template: OpsRecord): void {
  const state = ensureOpsState();
  const signedIn = opsSignedInAccounts();
  const usedAccountIds = new Set(state.experts.map((e: OpsRecord) => opsStr(e.accountId)));
  const account =
    signedIn.find((a) => !usedAccountIds.has(a.id)) || signedIn[0] || null;
  const expert: OpsRecord = {
    id: newNetworkId(),
    name: opsStr(template.name || template.title || "Expert"),
    title: opsStr(template.title || template.name || "Expert"),
    icon: opsStr(template.icon),
    accountId: account?.id || "",
    responsibility: opsStr(template.responsibility || template.description),
    skillIds: [],
    department: opsStr(template.department),
    businessIds: [opsDefaultBusinessId()],
    shared: false,
    paused: false,
    pauseReason: "",
    pausedAtMs: null,
    memory: "",
    permissions: [],
    role: ["worker", "integrator", "coordinator"].includes(opsStr(template.role))
      ? opsStr(template.role)
      : "worker",
    createdAtMs: Date.now(),
  };
  state.experts = [...state.experts, expert];
  saveOps(`Expert added: ${expert.name}`);
  showToast(
    account
      ? `${expert.name} added and assigned to ${account.alias}.`
      : `${expert.name} added. Assign an account with Edit.`,
    5000
  );
}

function opsCreateBusinessTeam(): void {
  const state = ensureOpsState();
  const templates = opsArr(opsApi.BUSINESS_TEAM_TEMPLATES);
  if (!templates.length) { showToast("Team templates are not available in this build.", 5000); return; }
  const fromApi = opsTry(() => opsApi.missingBusinessTeamTemplates?.(state.experts));
  const missing = Array.isArray(fromApi)
    ? opsArr(fromApi)
    : templates.filter((t) => !state.experts.some((e: OpsRecord) =>
        opsStr(e.name).toLowerCase() === opsStr(t.name).toLowerCase() ||
        opsStr(e.title).toLowerCase() === opsStr(t.title).toLowerCase()));
  if (!missing.length) { showToast("The full 15-expert team already exists."); return; }
  const signedIn = opsSignedInAccounts();
  if (!window.confirm(
    `Create ${missing.length} expert(s) for the 15-expert business team?\n\n` +
    missing.map((t) => opsStr(t.name)).join("\n") +
    (signedIn.length
      ? `\n\nAccounts are assigned round-robin across ${signedIn.length} signed-in account(s); reassign later with Edit.`
      : "\n\nNo signed-in account yet — experts are created unassigned.")
  )) return;
  const now = Date.now();
  const created = missing.map((template, i) => ({
    id: newNetworkId(),
    name: opsStr(template.name || template.title || "Expert"),
    title: opsStr(template.title || template.name || "Expert"),
    icon: opsStr(template.icon),
    accountId: signedIn.length ? signedIn[i % signedIn.length].id : "",
    responsibility: opsStr(template.responsibility),
    skillIds: [],
    department: opsStr(template.department),
    businessIds: [opsDefaultBusinessId()],
    shared: false,
    paused: false,
    pauseReason: "",
    pausedAtMs: null,
    memory: "",
    permissions: [],
    role: ["worker", "integrator", "coordinator"].includes(opsStr(template.role))
      ? opsStr(template.role)
      : "worker",
    createdAtMs: now,
  }));
  state.experts = [...state.experts, ...created];
  saveOps(`15-expert team created: ${created.length} expert(s) added`);
  showToast(`${created.length} expert(s) created — the 15-expert team is ready.`, 5000);
}

function opsCreateCustomExpert(): void {
  const name = opsAsk("Expert name");
  if (!name) return;
  const title = opsAsk("Expert title / job", name);
  if (title === null) return;
  const responsibility = opsAsk("Responsibility", "");
  if (responsibility === null) return;
  const department = opsAsk("Department (optional)", "");
  if (department === null) return;
  opsCreateExpertFromTemplate({
    name, title: title || name, responsibility, department, role: "worker",
  });
}

function opsEditExpert(expertId: string): void {
  const expert = opsFind("experts", expertId);
  if (!expert) return;
  const name = opsAsk("Expert name", opsStr(expert.name));
  if (!name) return;
  const title = opsAsk("Expert title / job", opsStr(expert.title || expert.name));
  if (title === null) return;
  const responsibility = opsAsk("Responsibility", opsStr(expert.responsibility));
  if (responsibility === null) return;
  const department = opsAsk("Department", opsStr(expert.department));
  if (department === null) return;
  const accountId = opsPickAccountId(opsStr(expert.accountId));
  if (accountId === null) return;
  const shared = window.confirm(
    "Make this expert shared across all businesses?\nOK = shared, Cancel = only its current business."
  );
  Object.assign(expert, {
    name, title: title || name, responsibility, department, accountId, shared,
    businessIds: shared ? opsArr(expert.businessIds) : [opsDefaultBusinessId()],
  });
  saveOps(`Expert updated: ${name}`);
}

function opsToggleExpertPause(expertId: string): void {
  const expert = opsFind("experts", expertId);
  if (!expert) return;
  if (opsExpertPaused(expert)) {
    expert.paused = false;
    expert.pauseReason = "";
    expert.pausedAtMs = null;
    saveOps(`Expert resumed: ${opsStr(expert.name)}`);
  } else {
    const reason = opsAsk(`Pause ${opsStr(expert.name)} — reason (optional)`, "");
    if (reason === null) return;
    expert.paused = true;
    expert.pauseReason = reason;
    expert.pausedAtMs = Date.now();
    saveOps(`Expert paused: ${opsStr(expert.name)}${reason ? ` (${reason})` : ""}`);
  }
}

async function opsGiveInstruction(
  expertId: string,
  presetInstruction = ""
): Promise<void> {
  const state = ensureOpsState();
  const expert = opsFind("experts", expertId);
  if (!expert) return;
  if (state.settings.killSwitch) {
    showToast("Kill switch is ON. Turn it off in Settings before giving instructions.", 6000);
    return;
  }
  if (opsExpertPaused(expert)) {
    showToast(`${opsStr(expert.name)} is paused. Resume them first.`, 5000);
    return;
  }
  const instruction =
    presetInstruction || opsAsk(`Instruction for ${opsStr(expert.name)}`);
  if (!instruction) return;
  const defaultTitle = instruction.split("\n")[0].slice(0, 80);
  const title = presetInstruction
    ? defaultTitle
    : opsAsk("Project name", defaultTitle);
  if (!title) return;

  const signedIn = opsSignedInAccounts();
  const expertAccount =
    signedIn.find((a) => a.id === opsStr(expert.accountId)) || signedIn[0] || null;
  const businessId =
    (Array.isArray(expert.businessIds) ? opsStr(expert.businessIds[0]) : "") ||
    opsDefaultBusinessId();
  const record: OpsRecord = {
    id: newNetworkId(),
    taskId: "",
    projectId: "",
    title,
    expertId: opsStr(expert.id),
    accountId: expertAccount?.id || opsStr(expert.accountId),
    businessId,
    status: "pending",
    createdAtMs: Date.now(),
    completedAtMs: null,
    priority: "normal",
    dueAtMs: null,
    acceptance: "",
    attachments: [],
    resultFile: "",
  };
  state.records = [...state.records, record];

  if (!transport || !expertAccount) {
    saveOps(`Instruction queued locally for ${opsStr(expert.name)}: ${title}`);
    showToast(
      !transport
        ? "Saved locally. Connect to your computer to create and run the project."
        : "Saved locally. Sign in an account first, then give the instruction again to run it.",
      7000
    );
    return;
  }
  if (networkBusyAction) {
    saveOps(`Instruction queued locally for ${opsStr(expert.name)}: ${title}`);
    showToast("Another Network action is in progress; instruction saved locally.", 6000);
    return;
  }

  const chief = opsChiefExpert();
  const integratorAccount =
    signedIn.find(
      (a) => a.id !== expertAccount.id && chief && a.id === opsStr(chief.accountId)
    ) ||
    signedIn.find((a) => a.id !== expertAccount.id) ||
    null;
  const now = Date.now();
  const mainTaskId = newNetworkId();
  const members: NetworkMember[] = [
    {
      accountId: expertAccount.id,
      alias: expertAccount.alias,
      responsibility: `${opsStr(expert.name)} (${opsStr(expert.title || "Expert")}): ${opsStr(expert.responsibility)}`,
      role: integratorAccount ? "worker" : "coordinator",
      skillIds: Array.isArray(expert.skillIds) ? expert.skillIds.map(String) : [],
    },
  ];
  const tasks: NetworkTask[] = [
    {
      id: mainTaskId,
      title,
      instructions:
        `You are ${opsStr(expert.name)}, ${opsStr(expert.title || "expert")} for ${opsBusinessName(businessId)}.\n` +
        `Responsibility: ${opsStr(expert.responsibility)}\n\nInstruction:\n${instruction}`,
      assigneeAccountId: expertAccount.id,
      dependsOn: [],
      status: "pending",
      result: "",
      error: "",
      skillIds: [],
    },
  ];
  if (integratorAccount) {
    members.push({
      accountId: integratorAccount.id,
      alias: integratorAccount.alias,
      responsibility: chief && integratorAccount.id === opsStr(chief.accountId)
        ? "Chief of Staff: integrate the expert's work into the final result."
        : "Integrator: combine the expert's work into the final result.",
      role: "integrator",
      skillIds: [],
    });
    tasks.push({
      id: newNetworkId(),
      title: `Integrate: ${title}`,
      instructions:
        "Review the expert's completed work, fix gaps, and produce the final, ready-to-use result.",
      assigneeAccountId: integratorAccount.id,
      dependsOn: [mainTaskId],
      status: "pending",
      result: "",
      error: "",
      skillIds: [],
    });
  }
  const project: NetworkProject = {
    id: newNetworkId(),
    name: title,
    goal: instruction,
    status: "draft",
    members,
    tasks,
    finalResult: "",
    activityLog: [],
    createdAtMs: now,
    updatedAtMs: now,
  };

  networkBusyAction = "save";
  renderNetworkIfVisible();
  try {
    const data = await transport.rpc<unknown>(
      "relay.networkSave",
      { project },
      30000
    );
    const saved = normalizeNetworkProject(data) || project;
    record.projectId = saved.id;
    record.taskId = mainTaskId;
    applyNetworkProject(saved);
    const autonomy = opsStr(state.settings.autonomy || "manual");
    let shouldRun = autonomy === "autopilot";
    if (autonomy === "manual") {
      shouldRun = window.confirm(
        `Project “${saved.name}” saved on your computer. Run it now?`
      );
    }
    if (shouldRun) {
      const runData = await transport.rpc<unknown>(
        "relay.networkRun",
        { projectId: saved.id },
        60000
      );
      const running = normalizeNetworkProject(runData);
      if (running) applyNetworkProject(running);
      record.status = "running";
      showToast(`Instruction sent — “${saved.name}” is running on your computer.`, 6000);
    } else {
      showToast(`Project “${saved.name}” saved. Open it and tap Run when ready.`, 6000);
    }
    saveOps(
      `Instruction given to ${opsStr(expert.name)}: ${title}`,
      false
    );
    viewMode = "network_project";
    render(false);
    syncNetworkPolling();
    void fetchNetworkList(false);
  } catch (e) {
    record.status = "blocked";
    saveOps(`Instruction failed to reach computer for ${opsStr(expert.name)}: ${title}`, false);
    toastNetworkError(e, "Could not create the instruction project on your computer.");
    renderNetworkIfVisible();
  } finally {
    if (networkBusyAction === "save") networkBusyAction = "";
  }
}

function opsNewDecision(): void {
  const title = opsAsk("Decision title");
  if (!title) return;
  const detail = opsAsk("Detail (optional)", "");
  if (detail === null) return;
  const recommendation = opsAsk("Recommendation (optional)", "");
  if (recommendation === null) return;
  const state = ensureOpsState();
  state.decisions = [
    ...state.decisions,
    {
      id: newNetworkId(), title, detail, options: [], recommendation,
      expertId: "", businessId: opsDefaultBusinessId(), status: "pending",
      exactPreview: "", createdAtMs: Date.now(), decidedAtMs: null,
      expiresAtMs: null,
    },
  ];
  saveOps(`Decision requested: ${title}`);
}

function opsDecide(decisionId: string, status: "approved" | "rejected"): void {
  const decision = opsFind("decisions", decisionId);
  if (!decision) return;
  decision.status = status;
  decision.decidedAtMs = Date.now();
  saveOps(`Decision ${status}: ${opsStr(decision.title)}`);
}

function opsAskCadence(current = "weekly"): string | null {
  const answer = opsAsk("Cadence: daily, weekly, or once", current);
  if (answer === null) return null;
  const cadence = answer.toLowerCase();
  return ["daily", "weekly", "once"].includes(cadence) ? cadence : "weekly";
}

function opsNewSchedule(): void {
  const title = opsAsk("Schedule title");
  if (!title) return;
  const instructions = opsAsk("Instructions (optional)", "");
  if (instructions === null) return;
  const cadence = opsAskCadence();
  if (!cadence) return;
  const time = opsAsk("Time of day (HH:MM, 24-hour)", "09:00");
  if (time === null) return;
  let weekday: number | null = null;
  if (cadence === "weekly") {
    const day = opsAsk("Weekday (0=Sunday … 6=Saturday)", String(new Date().getDay()));
    if (day === null) return;
    const parsed = Number(day);
    weekday = Number.isInteger(parsed) && parsed >= 0 && parsed <= 6
      ? parsed
      : new Date().getDay();
  }
  const expertName = opsAsk("Expert name (optional, blank = none)", "");
  if (expertName === null) return;
  const state = ensureOpsState();
  const expert = state.experts.find(
    (e: OpsRecord) => opsStr(e.name).toLowerCase() === expertName.toLowerCase()
  );
  const schedule: OpsRecord = {
    id: newNetworkId(), title, instructions,
    expertId: expert ? opsStr(expert.id) : "",
    businessId: opsDefaultBusinessId(), cadence,
    time: /^\d{1,2}:\d{2}$/.test(time) ? time : "09:00",
    weekday, timezone: "", enabled: true,
    lastRunMs: null, nextRunMs: null, lastResult: "",
    missedPolicy: opsStr(state.settings.missedPolicy || "skip"),
  };
  schedule.nextRunMs = opsComputeNextRun(schedule) || null;
  state.schedules = [...state.schedules, schedule];
  saveOps(`Schedule added: ${title} (${cadence})`);
}

function opsEditSchedule(scheduleId: string): void {
  const schedule = opsFind("schedules", scheduleId);
  if (!schedule) return;
  const title = opsAsk("Schedule title", opsStr(schedule.title));
  if (!title) return;
  const instructions = opsAsk("Instructions", opsStr(schedule.instructions));
  if (instructions === null) return;
  const cadence = opsAskCadence(opsStr(schedule.cadence || "weekly"));
  if (!cadence) return;
  const time = opsAsk("Time of day (HH:MM, 24-hour)", opsStr(schedule.time || "09:00"));
  if (time === null) return;
  Object.assign(schedule, {
    title, instructions, cadence,
    time: /^\d{1,2}:\d{2}$/.test(time) ? time : "09:00",
    weekday: cadence === "weekly"
      ? (typeof schedule.weekday === "number" ? schedule.weekday : new Date().getDay())
      : null,
  });
  if (schedule.enabled !== false) schedule.nextRunMs = opsComputeNextRun(schedule) || null;
  saveOps(`Schedule updated: ${title}`);
}

function opsToggleSchedule(scheduleId: string): void {
  const schedule = opsFind("schedules", scheduleId);
  if (!schedule) return;
  schedule.enabled = schedule.enabled === false;
  if (schedule.enabled) schedule.nextRunMs = opsComputeNextRun(schedule) || null;
  saveOps(
    `Schedule ${schedule.enabled ? "enabled" : "paused"}: ${opsStr(schedule.title)}`
  );
}

function opsRunSchedule(scheduleId: string): void {
  const schedule = opsFind("schedules", scheduleId);
  if (!schedule) return;
  const state = ensureOpsState();
  schedule.lastRunMs = Date.now();
  const next = opsComputeNextRun({ ...schedule, nextRunMs: null });
  schedule.nextRunMs = next > Date.now() ? next : null;
  if (!schedule.nextRunMs) schedule.enabled = false;
  state.records = [
    ...state.records,
    {
      id: newNetworkId(), taskId: "", projectId: "",
      title: opsStr(schedule.title),
      expertId: opsStr(schedule.expertId), accountId: "",
      businessId: opsStr(schedule.businessId) || opsDefaultBusinessId(),
      status: "done", createdAtMs: Date.now(), completedAtMs: Date.now(),
      priority: "normal", dueAtMs: null, acceptance: "",
      attachments: [], resultFile: "",
    },
  ];
  saveOps(`Schedule run recorded: ${opsStr(schedule.title)}`);
  const expertId = opsStr(schedule.expertId);
  const instructions = opsStr(schedule.instructions);
  if (
    expertId && instructions &&
    window.confirm("Also give these schedule instructions to the assigned expert now?")
  ) {
    void opsGiveInstruction(expertId, instructions);
  } else {
    showToast("Schedule run recorded and next run advanced.", 4500);
  }
}

function opsNewRecord(): void {
  const title = opsAsk("Record title");
  if (!title) return;
  const state = ensureOpsState();
  state.records = [
    ...state.records,
    {
      id: newNetworkId(), taskId: "", projectId: "", title,
      expertId: "", accountId: "", businessId: opsDefaultBusinessId(),
      status: "pending", createdAtMs: Date.now(), completedAtMs: null,
      priority: "normal", dueAtMs: null, acceptance: "",
      attachments: [], resultFile: "",
    },
  ];
  saveOps(`Record added: ${title}`);
}

function opsNewKpi(): void {
  const name = opsAsk("KPI name");
  if (!name) return;
  const current = opsAsk("Current value", "0");
  if (current === null) return;
  const target = opsAsk("Target value", "100");
  if (target === null) return;
  const unit = opsAsk("Unit (optional, e.g. %, orders)", "");
  if (unit === null) return;
  const state = ensureOpsState();
  state.kpis = [
    ...state.kpis,
    {
      id: newNetworkId(), name,
      current: Number(current) || 0, target: Number(target) || 0,
      unit, businessId: opsDefaultBusinessId(),
    },
  ];
  saveOps(`KPI added: ${name}`);
}

function opsNewUpdate(): void {
  const title = opsAsk("Update title");
  if (!title) return;
  const body = opsAsk("Update body", "");
  if (body === null) return;
  const state = ensureOpsState();
  state.updates = [
    ...state.updates,
    { id: newNetworkId(), title, body, atMs: Date.now() },
  ];
  saveOps(`Update posted: ${title}`);
}

function opsAddWorkflow(template: OpsRecord | null): void {
  let workflow: OpsRecord;
  if (template) {
    workflow = {
      id: newNetworkId(),
      name: opsTemplateName(template),
      description: opsStr(template.description),
      steps: Array.isArray(template.steps) ? template.steps.map(String) : [],
    };
  } else {
    const name = opsAsk("Workflow name");
    if (!name) return;
    const description = opsAsk("Description (optional)", "");
    if (description === null) return;
    const stepsText = opsAsk("Steps (separate with ; )", "");
    if (stepsText === null) return;
    workflow = {
      id: newNetworkId(), name, description,
      steps: stepsText.split(";").map((s) => s.trim()).filter(Boolean),
    };
  }
  const state = ensureOpsState();
  state.workflows = [...state.workflows, workflow];
  saveOps(`Workflow added: ${opsStr(workflow.name)}`);
}

function opsNewTrigger(): void {
  const name = opsAsk("Trigger name");
  if (!name) return;
  const event = opsAsk("Event (e.g. task failed, decision pending)", "");
  if (event === null) return;
  const action = opsAsk("Action (e.g. notify Chief of Staff)", "");
  if (action === null) return;
  const state = ensureOpsState();
  state.triggers = [
    ...state.triggers,
    { id: newNetworkId(), name, event, action, enabled: true },
  ];
  saveOps(`Trigger added: ${name}`);
}

function opsImportBackupText(text: string): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    showToast("That backup is not valid JSON.", 6000);
    return;
  }
  if (
    !window.confirm(
      "Import this operations backup? It replaces the operations data on this device."
    )
  ) {
    return;
  }
  const normalized = opsTry(() => opsApi.normalizeNetworkOpsState?.(parsed));
  opsState = opsMergeDefaults(
    normalized && typeof normalized === "object"
      ? (normalized as OpsState)
      : (parsed as OpsState)
  );
  opsBusinessFilter = "";
  saveOps("Operations backup imported");
  showToast("Operations backup imported.", 5000);
}

function bindOpsEvents(): void {
  document.querySelectorAll<HTMLElement>("[data-ops-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const tab = btn.dataset.opsTab as OpsTab | undefined;
      if (!tab) return;
      opsTab = tab;
      render(false);
      if (tab === "projects") void fetchNetworkList(false);
    });
  });
  document.querySelectorAll<HTMLElement>("[data-ops-goto]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const tab = btn.dataset.opsGoto as OpsTab | undefined;
      if (!tab) return;
      opsTab = tab;
      render(false);
      if (tab === "projects") void fetchNetworkList(false);
    });
  });
  document
    .getElementById("ops-business-filter")
    ?.addEventListener("change", (ev) => {
      opsBusinessFilter = (ev.target as HTMLSelectElement).value;
      renderNetworkPreservingScroll();
    });
  document
    .getElementById("ops-date-preset")
    ?.addEventListener("change", (ev) => {
      opsDatePreset = (ev.target as HTMLSelectElement).value;
      renderNetworkPreservingScroll();
    });
  document.getElementById("btn-ops-add-business")?.addEventListener("click", opsAddBusiness);
  document.getElementById("btn-ops-add-business-2")?.addEventListener("click", opsAddBusiness);

  const search = document.getElementById("ops-expert-search") as HTMLInputElement | null;
  search?.addEventListener("input", () => {
    opsExpertQuery = search.value;
    renderNetworkPreservingScroll();
    const next = document.getElementById("ops-expert-search") as HTMLInputElement | null;
    if (next) {
      next.focus();
      next.setSelectionRange(next.value.length, next.value.length);
    }
  });

  document.querySelectorAll<HTMLElement>("[data-ops-expert-template]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const template = opsTemplates("expert")[Number(btn.dataset.opsExpertTemplate)];
      if (template) opsCreateExpertFromTemplate(template);
    });
  });
  document.getElementById("btn-ops-expert-new")?.addEventListener("click", opsCreateCustomExpert);
  document.getElementById("btn-ops-team-create")?.addEventListener("click", opsCreateBusinessTeam);
  document.getElementById("btn-ops-chief-add")?.addEventListener("click", () => {
    const template =
      opsTemplates("expert").find((t) => /chief/i.test(opsTemplateName(t))) ||
      OPS_FALLBACK_EXPERT_TEMPLATES[0];
    opsCreateExpertFromTemplate(template);
  });
  document.querySelectorAll<HTMLElement>("[data-ops-instruct]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.opsInstruct;
      if (id) void opsGiveInstruction(id);
    });
  });
  document.querySelectorAll<HTMLElement>("[data-ops-expert-pause]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.opsExpertPause;
      if (id) opsToggleExpertPause(id);
    });
  });
  document.querySelectorAll<HTMLElement>("[data-ops-expert-edit]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.opsExpertEdit;
      if (id) opsEditExpert(id);
    });
  });
  document.querySelectorAll<HTMLElement>("[data-ops-expert-delete]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.opsExpertDelete;
      const expert = id ? opsFind("experts", id) : null;
      if (id && expert && window.confirm(`Delete expert “${opsStr(expert.name)}”?`)) {
        opsRemove("experts", id, `Expert removed: ${opsStr(expert.name)}`);
      }
    });
  });

  document.getElementById("btn-ops-decision-new")?.addEventListener("click", opsNewDecision);
  document.querySelectorAll<HTMLElement>("[data-ops-decision-approve]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.opsDecisionApprove;
      if (id) opsDecide(id, "approved");
    });
  });
  document.querySelectorAll<HTMLElement>("[data-ops-decision-reject]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.opsDecisionReject;
      if (id) opsDecide(id, "rejected");
    });
  });
  document.querySelectorAll<HTMLElement>("[data-ops-decision-delete]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.opsDecisionDelete;
      if (id) opsRemove("decisions", id, "Decision deleted");
    });
  });

  document.getElementById("btn-ops-schedule-new")?.addEventListener("click", opsNewSchedule);
  document.querySelectorAll<HTMLElement>("[data-ops-schedule-run]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.opsScheduleRun;
      if (id) opsRunSchedule(id);
    });
  });
  document.querySelectorAll<HTMLElement>("[data-ops-schedule-toggle]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.opsScheduleToggle;
      if (id) opsToggleSchedule(id);
    });
  });
  document.querySelectorAll<HTMLElement>("[data-ops-schedule-edit]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.opsScheduleEdit;
      if (id) opsEditSchedule(id);
    });
  });
  document.querySelectorAll<HTMLElement>("[data-ops-schedule-delete]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.opsScheduleDelete;
      if (id) opsRemove("schedules", id, "Schedule deleted");
    });
  });

  document.getElementById("btn-ops-record-new")?.addEventListener("click", opsNewRecord);
  document.querySelectorAll<HTMLElement>("[data-ops-record-done]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const record = btn.dataset.opsRecordDone
        ? opsFind("records", btn.dataset.opsRecordDone)
        : null;
      if (record) {
        record.status = "done";
        record.completedAtMs = Date.now();
        saveOps(`Record completed: ${opsStr(record.title)}`);
      }
    });
  });
  document.querySelectorAll<HTMLElement>("[data-ops-record-delete]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.opsRecordDelete;
      if (id) opsRemove("records", id, "Record deleted");
    });
  });

  document.querySelectorAll<HTMLElement>("[data-ops-workflow-template]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const template = opsTemplates("workflow")[Number(btn.dataset.opsWorkflowTemplate)];
      if (template) opsAddWorkflow(template);
    });
  });
  document.getElementById("btn-ops-workflow-new")?.addEventListener("click", () => opsAddWorkflow(null));
  document.querySelectorAll<HTMLElement>("[data-ops-workflow-delete]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.opsWorkflowDelete;
      if (id) opsRemove("workflows", id, "Workflow deleted");
    });
  });
  document.getElementById("btn-ops-trigger-new")?.addEventListener("click", opsNewTrigger);
  document.querySelectorAll<HTMLElement>("[data-ops-trigger-delete]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.opsTriggerDelete;
      if (id) opsRemove("triggers", id, "Trigger deleted");
    });
  });

  document.getElementById("btn-ops-kpi-new")?.addEventListener("click", opsNewKpi);
  document.querySelectorAll<HTMLElement>("[data-ops-kpi-delete]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.opsKpiDelete;
      if (id) opsRemove("kpis", id, "KPI deleted");
    });
  });
  document.getElementById("btn-ops-update-new")?.addEventListener("click", opsNewUpdate);
  document.querySelectorAll<HTMLElement>("[data-ops-update-delete]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.opsUpdateDelete;
      if (id) opsRemove("updates", id, "Update deleted");
    });
  });

  document.getElementById("btn-ops-report-generate")?.addEventListener("click", () => {
    opsReportText = opsGenerateReport();
    saveOps("Operations report generated");
  });
  document.getElementById("btn-ops-report-download")?.addEventListener("click", () => {
    if (opsReportText) opsDownload("muse-network-ops-report.md", opsReportText, "text/markdown");
  });
  document.getElementById("btn-ops-report-copy")?.addEventListener("click", () => {
    if (opsReportText) void opsCopy(opsReportText, "Report");
  });

  document.getElementById("btn-ops-audit-clear")?.addEventListener("click", () => {
    if (!window.confirm("Clear the operations activity trail?")) return;
    ensureOpsState().audit = [];
    saveOps("Activity cleared");
  });

  document.getElementById("btn-ops-kill-toggle")?.addEventListener("click", () => {
    const state = ensureOpsState();
    state.settings.killSwitch = !state.settings.killSwitch;
    saveOps(state.settings.killSwitch ? "Kill switch turned ON" : "Kill switch turned off");
  });
  document.querySelectorAll<HTMLElement>("[data-ops-autonomy]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const level = btn.dataset.opsAutonomy;
      if (!level) return;
      ensureOpsState().settings.autonomy = level;
      saveOps(`Autonomy set to ${level}`);
    });
  });
  document.getElementById("btn-ops-notifications")?.addEventListener("click", () => {
    const state = ensureOpsState();
    state.settings.notifications = state.settings.notifications === false;
    saveOps(`Notifications ${state.settings.notifications ? "on" : "off"}`);
  });
  document.querySelectorAll<HTMLElement>("[data-ops-missed]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const policy = btn.dataset.opsMissed;
      if (!policy) return;
      ensureOpsState().settings.missedPolicy = policy;
      saveOps(`Missed schedule policy set to ${policy}`);
    });
  });

  document.querySelectorAll<HTMLElement>("[data-ops-business-rename]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const business = btn.dataset.opsBusinessRename
        ? opsFind("businesses", btn.dataset.opsBusinessRename)
        : null;
      if (!business) return;
      const name = opsAsk("Business name", opsStr(business.name));
      if (!name) return;
      business.name = name;
      saveOps(`Business renamed: ${name}`);
    });
  });
  document.querySelectorAll<HTMLElement>("[data-ops-business-delete]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.opsBusinessDelete;
      const state = ensureOpsState();
      const business = id ? opsFind("businesses", id) : null;
      if (!id || !business || state.businesses.length <= 1) return;
      if (!window.confirm(`Delete business “${opsStr(business.name)}”? Experts and records are kept.`)) return;
      state.businesses = state.businesses.filter((b: OpsRecord) => opsStr(b.id) !== id);
      for (const expert of state.experts as OpsRecord[]) {
        if (Array.isArray(expert.businessIds)) {
          expert.businessIds = expert.businessIds.filter((b: unknown) => opsStr(b) !== id);
        }
      }
      for (const key of ["schedules", "decisions", "records", "kpis"]) {
        for (const record of opsArr(state[key])) {
          if (opsStr(record.businessId) === id) record.businessId = "";
        }
      }
      if (opsBusinessFilter === id) opsBusinessFilter = "";
      saveOps(`Business deleted: ${opsStr(business.name)}`);
    });
  });

  document.getElementById("btn-ops-backup-export")?.addEventListener("click", () => {
    opsDownload(
      "muse-network-ops-backup.json",
      JSON.stringify(ensureOpsState(), null, 2),
      "application/json"
    );
    saveOps("Operations backup exported");
  });
  document.getElementById("btn-ops-backup-copy")?.addEventListener("click", () => {
    void opsCopy(JSON.stringify(ensureOpsState(), null, 2), "Backup");
  });
  const fileInput = document.getElementById("ops-backup-file") as HTMLInputElement | null;
  document.getElementById("btn-ops-backup-import-file")?.addEventListener("click", () => {
    fileInput?.click();
  });
  fileInput?.addEventListener("change", () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    void file.text().then(opsImportBackupText).catch(() => {
      showToast("Could not read that backup file.", 6000);
    });
    fileInput.value = "";
  });
  document.getElementById("btn-ops-backup-import-paste")?.addEventListener("click", () => {
    const text = opsAsk("Paste operations backup JSON");
    if (text) opsImportBackupText(text);
  });
  document.getElementById("btn-ops-reset")?.addEventListener("click", () => {
    if (!window.confirm("Reset all operations data on this device? This cannot be undone.")) return;
    opsState = opsDefaultState();
    opsBusinessFilter = "";
    opsReportText = "";
    saveOps("Operations data reset");
  });
}

function renderNetworkTaskCard(project: NetworkProject, task: NetworkTask): string {
  const busy = Boolean(networkBusyAction) || networkPlanning;
  const depTitles = task.dependsOn
    .map((id) => project.tasks.find((t) => t.id === id)?.title || id)
    .filter(Boolean);
  const skills = networkSkillNames(task.skillIds);
  const canRetry = task.status === "failed" || task.status === "blocked";
  const canReassign = task.status !== "running" && task.status !== "done";
  const canEdit = project.status !== "running" && !networkPlanning;
  return `
    <article class="network-task-card">
      <div class="network-task-head">
        <div class="network-task-title">${esc(task.title || "Untitled task")}</div>
        ${networkStatusChip(task.status)}
      </div>
      <div class="network-task-meta">
        <span>👤 ${esc(networkMemberAlias(project, task.assigneeAccountId))}</span>
        ${depTitles.length ? `<span>⛓ After: ${esc(depTitles.join(", "))}</span>` : ""}
        ${skills ? `<span>✦ ${esc(skills)}</span>` : ""}
      </div>
      ${task.instructions ? `<div class="network-task-instructions">${esc(task.instructions)}</div>` : ""}
      ${
        task.error
          ? `<details class="network-details" open>
              <summary>Error</summary>
              <div class="network-result error">${renderMarkdownLite(task.error)}</div>
            </details>`
          : ""
      }
      ${
        task.result
          ? `<details class="network-details" ${task.status === "done" ? "" : "open"}>
              <summary>Result</summary>
              <div class="network-result">${renderMarkdownLite(task.result)}</div>
            </details>`
          : ""
      }
      <div class="network-task-actions">
        ${canRetry ? `<button class="btn sm primary" data-network-retry-task="${esc(task.id)}" ${busy ? "disabled" : ""}>↻ Retry</button>` : ""}
        ${canReassign ? `<button class="btn sm" data-network-reassign-task="${esc(task.id)}" ${busy ? "disabled" : ""}>Reassign</button>` : ""}
        <span class="picker-foot-spacer"></span>
        ${canEdit ? `<button class="btn sm" data-network-edit-task="${esc(task.id)}" ${busy ? "disabled" : ""}>Edit</button>` : ""}
        ${canEdit ? `<button class="btn sm danger" data-network-delete-task="${esc(task.id)}" ${busy ? "disabled" : ""}>Delete</button>` : ""}
      </div>
    </article>
  `;
}

function renderNetworkProjectScreen(): string {
  const project = networkProject;
  if (!project) {
    return `
      <header class="app-header">
        ${renderBrandBar()}
        <div class="header-main-row">
          <div class="header-left">
            <button class="icon-btn" id="btn-back-network" aria-label="Back to Muse Network projects">
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>
            </button>
            <div>
              <div class="header-title">Muse Network</div>
              <div class="header-sub">${networkProjectLoading ? "Loading project from your computer…" : "Project unavailable"}</div>
            </div>
          </div>
        </div>
      </header>
      <main class="main-scroll">
        <div class="empty-state">${networkProjectLoading ? "Loading project…" : "This project could not be loaded. Go back and try again."}</div>
      </main>
      ${renderBottomTabBar()}
      ${renderAccountSwitcherSheet()}
    `;
  }

  const busy = Boolean(networkBusyAction);
  const running = project.status === "running";
  const paused = project.status === "paused";
  const canEdit = !running && !networkPlanning;
  const canRun =
    !running && !paused && !networkPlanning && project.tasks.length > 0 && project.members.length > 0;
  const doneCount = project.tasks.filter((t) => t.status === "done").length;

  const controls = `
    <div class="network-controls">
      ${
        networkPlanning
          ? `<button class="btn sm primary" disabled><span class="pulse-dot"></span> Auto-planning…</button>`
          : running
            ? `<button class="btn sm" id="btn-network-pause" ${busy ? "disabled" : ""}>⏸ Pause</button>
               <button class="btn sm danger" id="btn-network-cancel" ${busy ? "disabled" : ""}>Cancel Run</button>`
            : paused
              ? `<button class="btn sm primary" id="btn-network-resume" ${busy ? "disabled" : ""}>▶ Resume</button>
                 <button class="btn sm danger" id="btn-network-cancel" ${busy ? "disabled" : ""}>Cancel Run</button>`
              : `<button class="btn sm" id="btn-network-plan" ${busy || project.members.length === 0 ? "disabled" : ""} title="Ask the coordinator/integrator to propose tasks from the goal and member responsibilities">✦ Auto-plan</button>
                 <button class="btn sm primary" id="btn-network-run" ${busy || !canRun ? "disabled" : ""} title="${project.tasks.length === 0 ? "Add tasks or Auto-plan first" : project.members.length === 0 ? "Add team members first" : "Run this project on your computer"}">▶ ${project.status === "done" || project.status === "failed" || project.status === "cancelled" ? "Run Again" : "Run"}</button>`
      }
      <button class="btn sm" id="btn-network-edit-project" ${busy || !canEdit ? "disabled" : ""} title="${running ? "Pause the run before editing the project" : "Edit name, goal, and team"}">Edit Project</button>
      <button class="btn sm danger" id="btn-network-delete-project" ${busy || running || networkPlanning ? "disabled" : ""}>Delete</button>
    </div>
    ${
      networkPlanning
        ? `<div class="transfer-banner" role="status"><div class="transfer-banner-main"><span class="pulse-dot"></span><div class="transfer-banner-text"><div>Auto-planning on your computer…</div><div class="transfer-banner-sub">Proposed tasks will appear below. Review and edit them before you Run.</div></div></div></div>`
        : running
          ? `<div class="transfer-banner" role="status"><div class="transfer-banner-main"><span class="pulse-dot"></span><div class="transfer-banner-text"><div>Project is running on your computer (${doneCount}/${project.tasks.length} tasks done).</div><div class="transfer-banner-sub">Keep Muse Manager open there. This board refreshes automatically.</div></div></div></div>`
          : ""
    }
  `;

  return `
    <header class="app-header">
      ${renderBrandBar()}
      <div class="header-main-row">
        <div class="header-left">
          <button class="icon-btn" id="btn-back-network" aria-label="Back to Muse Network projects">
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>
          </button>
          <div style="min-width:0">
            <div class="header-title">${esc(project.name || "Untitled project")}</div>
            <div class="header-sub">${esc(networkStatusLabel(project.status))} · ${project.members.length} members · ${doneCount}/${project.tasks.length} tasks done</div>
          </div>
        </div>
        <div class="header-actions">
          ${networkStatusChip(project.status)}
          <button class="icon-btn" id="btn-network-refresh-project" aria-label="Refresh project" ${networkProjectLoading ? "disabled" : ""}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
          </button>
        </div>
      </div>
    </header>
    <main class="main-scroll">
      ${controls}
      <div class="card network-section">
        <h2>Goal</h2>
        <p style="margin-bottom:0">${esc(project.goal || "No goal set. Edit the project to add one.")}</p>
      </div>
      <div class="card network-section">
        <h2>Team</h2>
        ${
          project.members.length === 0
            ? `<p style="margin-bottom:0">No members yet. Edit the project and pick signed-in accounts.</p>`
            : `<div class="network-member-list">
                ${project.members
                  .map((m) => {
                    const acc = snapshot?.accounts.find((a) => a.id === m.accountId);
                    const skills = networkSkillNames(m.skillIds);
                    return `
                    <div class="network-member-row">
                      <div class="sw-av-wrap">
                        <div class="avatar sm">${acc?.avatarUrl ? `<img src="${esc(acc.avatarUrl)}" alt="" />` : esc(initials(m.alias || acc?.alias || "M"))}</div>
                        ${acc ? `<span class="sw-status-dot ${accountDotClass(acc)}"></span>` : ""}
                      </div>
                      <div class="sw-meta">
                        <div class="sw-name-row">
                          <span class="sw-name">${esc(m.alias || acc?.alias || m.accountId)}</span>
                          <span class="badge ${m.role === "integrator" ? "ok" : m.role === "coordinator" ? "working" : ""}">${esc(m.role)}</span>
                        </div>
                        <div class="network-member-sub">${esc(m.responsibility || "No responsibility set")}${skills ? ` · ✦ ${esc(skills)}` : ""}</div>
                      </div>
                    </div>`;
                  })
                  .join("")}
              </div>`
        }
      </div>
      <div class="network-section-head">
        <h2>Task Board</h2>
        <button class="btn sm primary" id="btn-network-add-task" ${busy || !canEdit ? "disabled" : ""} title="${running ? "Pause the run before adding tasks" : "Add a task"}">+ Add Task</button>
      </div>
      ${
        project.tasks.length === 0
          ? `<div class="card"><p style="margin-bottom:0">No tasks yet. Tap <strong>Auto-plan</strong> to have the team propose tasks from the goal, review and edit them here, then Run — or add tasks manually.</p></div>`
          : `<div class="network-task-list">${project.tasks.map((t) => renderNetworkTaskCard(project, t)).join("")}</div>`
      }
      ${
        project.finalResult
          ? `<div class="card network-section">
              <h2>Final Result</h2>
              <div class="network-result">${renderMarkdownLite(project.finalResult)}</div>
            </div>`
          : ""
      }
      <div class="card network-section">
        <h2>Activity</h2>
        ${
          project.activityLog.length === 0
            ? `<p style="margin-bottom:0">No activity yet.</p>`
            : `<div class="network-activity-list">
                ${[...project.activityLog]
                  .reverse()
                  .slice(0, 80)
                  .map(
                    (entry) => `
                  <div class="network-activity-row">
                    <span class="network-activity-time">${esc(formatNetworkTime(entry.atMs))}</span>
                    <span>${esc(entry.message)}</span>
                  </div>`
                  )
                  .join("")}
              </div>`
        }
      </div>
    </main>
    ${renderBottomTabBar()}
    ${renderAccountSwitcherSheet()}
    ${renderNetworkProjectEditorSheet()}
    ${renderNetworkTaskEditorSheet()}
    ${renderNetworkReassignSheet()}
    ${renderNetworkSkillPickerSheet()}
  `;
}

function renderNetworkProjectEditorSheet(): string {
  const draft = networkProjectDraft;
  if (!draft) return "";
  const accounts = getSortedAccounts();
  const memberByAccount = new Map(draft.members.map((m) => [m.accountId, m]));
  const missingMembers = draft.members.filter(
    (m) => !accounts.some((a) => a.id === m.accountId)
  );
  const isNew = !networkProjects.some((p) => p.id === draft.id) && networkProject?.id !== draft.id;
  const busy = networkBusyAction === "save";

  const memberRow = (
    accountId: string,
    alias: string,
    avatarUrl: string | null,
    signedIn: boolean,
    statusNote: string
  ): string => {
    const member = memberByAccount.get(accountId);
    const checked = Boolean(member);
    return `
      <div class="network-editor-member ${checked ? "selected" : ""}">
        <label class="network-editor-member-head">
          <input type="checkbox" class="skill-check" data-network-member-toggle="${esc(accountId)}"
            data-network-member-alias="${esc(alias)}" ${checked ? "checked" : ""} ${signedIn || checked ? "" : "disabled"} />
          <span class="avatar sm">${avatarUrl ? `<img src="${esc(avatarUrl)}" alt="" />` : esc(initials(alias))}</span>
          <span class="sw-meta">
            <span class="sw-name-row"><span class="sw-name">${esc(alias)}</span>${statusNote ? `<span class="badge warn">${esc(statusNote)}</span>` : ""}</span>
          </span>
        </label>
        ${
          member
            ? `<div class="network-editor-member-fields">
                <div class="field">
                  <label>Responsibility</label>
                  <input type="text" data-network-member-responsibility="${esc(accountId)}"
                    placeholder="e.g. Research and draft the outline"
                    value="${esc(member.responsibility)}" />
                </div>
                <div class="network-editor-inline">
                  <div class="field" style="flex:1">
                    <label>Role</label>
                    <select class="network-select" data-network-member-role="${esc(accountId)}">
                      <option value="worker" ${member.role === "worker" ? "selected" : ""}>Worker</option>
                      <option value="integrator" ${member.role === "integrator" ? "selected" : ""}>Integrator (combines everyone's work)</option>
                      <option value="coordinator" ${member.role === "coordinator" ? "selected" : ""}>Coordinator (plans &amp; assigns)</option>
                    </select>
                  </div>
                  <button class="btn sm" data-network-member-skills="${esc(accountId)}" type="button">
                    ✦ Skills${member.skillIds.length ? ` (${member.skillIds.length})` : ""}
                  </button>
                </div>
                ${member.skillIds.length ? `<div class="network-member-sub">✦ ${esc(networkSkillNames(member.skillIds))}</div>` : ""}
              </div>`
            : ""
        }
      </div>
    `;
  };

  return `
    <div class="switcher-backdrop" id="network-editor-backdrop"></div>
    <div class="switcher-sheet network-sheet" role="dialog" aria-modal="true" aria-label="${isNew ? "New Muse Network project" : "Edit Muse Network project"}">
      <div class="sheet-grabber-wrap" id="btn-close-network-editor"><div class="sheet-grabber"></div></div>
      <div class="switcher-panel-head">
        <div class="switcher-panel-title"><span>${isNew ? "New Muse Network Project" : "Edit Project"}</span></div>
      </div>
      <div class="network-sheet-body">
        <div class="field">
          <label for="network-project-name">Project name</label>
          <input id="network-project-name" type="text" placeholder="e.g. Launch landing page"
            value="${esc(draft.name)}" />
        </div>
        <div class="field">
          <label for="network-project-goal">Goal</label>
          <textarea id="network-project-goal" rows="4" placeholder="What should the team deliver together? The coordinator/integrator uses this to plan and combine the work.">${esc(draft.goal)}</textarea>
        </div>
        <div class="network-editor-label">Team members (signed-in accounts)</div>
        <div class="picker-hint" style="padding:0 0 8px">Pick the accounts on the team, give each a responsibility, and mark one as <strong>Integrator</strong> to combine everyone's work into the final result.</div>
        ${
          accounts.length === 0 && missingMembers.length === 0
            ? `<div class="empty-state" style="padding:18px 10px">No accounts yet; add and sign in to accounts on your computer first.</div>`
            : accounts
                .map((acc) =>
                  memberRow(
                    acc.id,
                    acc.alias,
                    acc.avatarUrl,
                    acc.authState !== "logged_out",
                    acc.authState === "logged_out"
                      ? "Signed out"
                      : acc.authState === "unknown"
                        ? "Sign-in unknown"
                        : ""
                  )
                )
                .join("") +
              missingMembers
                .map((m) => memberRow(m.accountId, m.alias || m.accountId, null, false, "Not in account list"))
                .join("")
        }
      </div>
      <div class="picker-foot">
        <span class="picker-count">${draft.members.length} member${draft.members.length === 1 ? "" : "s"} selected</span>
        <span class="picker-foot-spacer"></span>
        <button class="btn sm" id="btn-cancel-network-editor" ${busy ? "disabled" : ""}>Cancel</button>
        <button class="btn sm primary" id="btn-save-network-project" ${busy ? "disabled" : ""}>${busy ? "Saving…" : isNew ? "Create Project" : "Save Project"}</button>
      </div>
    </div>
  `;
}

function renderNetworkTaskEditorSheet(): string {
  const draft = networkTaskDraft;
  const project = networkProject;
  if (!draft || !project) return "";
  const isNew = !project.tasks.some((t) => t.id === draft.id);
  const busy = networkBusyAction === "save";
  const otherTasks = project.tasks.filter((t) => t.id !== draft.id);
  // A dependency on a task that (transitively) depends on this one would
  // deadlock the board; disable those choices instead of saving a cycle.
  const taskById = new Map(project.tasks.map((t) => [t.id, t]));
  const wouldCycle = (taskId: string): boolean => {
    const seen = new Set<string>();
    const stack = [taskId];
    while (stack.length > 0) {
      const current = stack.pop() as string;
      if (current === draft.id) return true;
      if (seen.has(current)) continue;
      seen.add(current);
      for (const dep of taskById.get(current)?.dependsOn ?? []) stack.push(dep);
    }
    return false;
  };
  return `
    <div class="switcher-backdrop" id="network-task-backdrop"></div>
    <div class="switcher-sheet network-sheet" role="dialog" aria-modal="true" aria-label="${isNew ? "Add task" : "Edit task"}">
      <div class="sheet-grabber-wrap" id="btn-close-network-task"><div class="sheet-grabber"></div></div>
      <div class="switcher-panel-head">
        <div class="switcher-panel-title"><span>${isNew ? "Add Task" : "Edit Task"}</span>${networkStatusChip(draft.status)}</div>
      </div>
      <div class="network-sheet-body">
        <div class="field">
          <label for="network-task-title">Title</label>
          <input id="network-task-title" type="text" placeholder="e.g. Draft the outline" value="${esc(draft.title)}" />
        </div>
        <div class="field">
          <label for="network-task-instructions">Instructions</label>
          <textarea id="network-task-instructions" rows="5" placeholder="What exactly should the assignee do, and what should they hand back?">${esc(draft.instructions)}</textarea>
        </div>
        <div class="field">
          <label for="network-task-assignee">Assignee</label>
          <select id="network-task-assignee" class="network-select">
            <option value="" ${draft.assigneeAccountId ? "" : "selected"}>Unassigned</option>
            ${project.members
              .map(
                (m) =>
                  `<option value="${esc(m.accountId)}" ${draft.assigneeAccountId === m.accountId ? "selected" : ""}>${esc(m.alias || m.accountId)} (${esc(m.role)})</option>`
              )
              .join("")}
          </select>
        </div>
        <div class="network-editor-label">Depends on (must finish first)</div>
        ${
          otherTasks.length === 0
            ? `<div class="picker-hint" style="padding:0 0 8px">No other tasks yet.</div>`
            : `<div class="network-dep-list">
                ${otherTasks
                  .map((t) => {
                    const cycle = wouldCycle(t.id) && !draft.dependsOn.includes(t.id);
                    return `
                  <label class="switcher-item skill-item ${cycle ? "disabled" : ""}">
                    <input type="checkbox" class="skill-check" data-network-task-dep="${esc(t.id)}"
                      ${draft.dependsOn.includes(t.id) ? "checked" : ""} ${cycle ? "disabled" : ""} />
                    <span class="sw-meta">
                      <span class="sw-name-row"><span class="sw-name">${esc(t.title || "Untitled task")}</span>${networkStatusChip(t.status)}</span>
                      <span class="skill-sub">${esc(networkMemberAlias(project, t.assigneeAccountId))}${cycle ? " · would create a dependency cycle" : ""}</span>
                    </span>
                  </label>`;
                  })
                  .join("")}
              </div>`
        }
        <div class="network-editor-inline" style="margin-top:10px">
          <button class="btn sm" id="btn-network-task-skills" type="button">✦ Task Skills${draft.skillIds.length ? ` (${draft.skillIds.length})` : ""}</button>
          ${draft.skillIds.length ? `<span class="network-member-sub">✦ ${esc(networkSkillNames(draft.skillIds))}</span>` : ""}
        </div>
        ${draft.error ? `<div class="network-result error" style="margin-top:10px">${renderMarkdownLite(draft.error)}</div>` : ""}
        ${draft.result ? `<details class="network-details"><summary>Current result</summary><div class="network-result">${renderMarkdownLite(draft.result)}</div></details>` : ""}
      </div>
      <div class="picker-foot">
        <span class="picker-foot-spacer"></span>
        <button class="btn sm" id="btn-cancel-network-task" ${busy ? "disabled" : ""}>Cancel</button>
        <button class="btn sm primary" id="btn-save-network-task" ${busy ? "disabled" : ""}>${busy ? "Saving…" : isNew ? "Add Task" : "Save Task"}</button>
      </div>
    </div>
  `;
}

function renderNetworkReassignSheet(): string {
  const project = networkProject;
  if (!project || !networkReassignTaskId) return "";
  const task = project.tasks.find((t) => t.id === networkReassignTaskId);
  if (!task) return "";
  const busy = Boolean(networkBusyAction);
  return `
    <div class="switcher-backdrop" id="network-reassign-backdrop"></div>
    <div class="switcher-sheet" role="dialog" aria-modal="true" aria-label="Reassign task">
      <div class="sheet-grabber-wrap" id="btn-close-network-reassign"><div class="sheet-grabber"></div></div>
      <div class="switcher-panel-head">
        <div class="switcher-panel-title"><span>Reassign Task</span></div>
      </div>
      <div class="picker-hint">Choose who should take over “${esc(task.title || "this task")}” (currently ${esc(networkMemberAlias(project, task.assigneeAccountId))}).</div>
      <div class="switcher-list">
        ${
          project.members.length === 0
            ? `<div class="empty-state" style="padding:20px 12px">No team members yet. Edit the project to add members first.</div>`
            : project.members
                .map((m) => {
                  const acc = snapshot?.accounts.find((a) => a.id === m.accountId);
                  const isCurrent = task.assigneeAccountId === m.accountId;
                  return `
                    <button class="switcher-item ${isCurrent ? "active" : ""}" data-network-reassign-to="${esc(m.accountId)}" ${busy || isCurrent ? "disabled" : ""}>
                      <div class="sw-av-wrap">
                        <div class="avatar sm">${acc?.avatarUrl ? `<img src="${esc(acc.avatarUrl)}" alt="" />` : esc(initials(m.alias || acc?.alias || "M"))}</div>
                        ${acc ? `<span class="sw-status-dot ${accountDotClass(acc)}"></span>` : ""}
                      </div>
                      <div class="sw-meta">
                        <div class="sw-name-row"><span class="sw-name">${esc(m.alias || acc?.alias || m.accountId)}</span><span class="badge">${esc(m.role)}</span>${isCurrent ? `<span class="badge ok">Current</span>` : ""}</div>
                        <div class="sw-quota-mini"><span>${esc(m.responsibility || "No responsibility set")}</span></div>
                      </div>
                    </button>`;
                })
                .join("")
        }
      </div>
      <div class="picker-foot">
        <span class="picker-foot-spacer"></span>
        <button class="btn" id="btn-cancel-network-reassign">Cancel</button>
      </div>
    </div>
  `;
}

function networkSkillPickerListHtml(): string {
  if (networkSkillsLoading && relaySkills.length === 0) {
    return `<div class="empty-state" style="padding:24px 12px">Loading skills from your computer…</div>`;
  }
  const visible = filterSkillsForAttach(relaySkills, networkSkillQuery);
  if (visible.length === 0) {
    return `<div class="empty-state" style="padding:20px 12px">${
      relaySkills.length === 0
        ? "No skills in your library yet. Import a SKILL.md file from a chat's Skills picker or Skills & Plugins on your computer."
        : "No skills match your search."
    }</div>`;
  }
  return visible
    .map((sk) => {
      const selectable = isSkillAttachSelectable(sk);
      const checked = networkSkillSelectedIds.includes(sk.id);
      const sub = [`/${sk.slug}`, sk.description].filter(Boolean).join(" · ");
      return `
        <label class="switcher-item skill-item ${!selectable && !checked ? "disabled" : ""}">
          <input type="checkbox" class="skill-check" data-network-skill-id="${esc(sk.id)}"
            ${checked ? "checked" : ""} ${selectable || checked ? "" : "disabled"} />
          <span class="sw-meta">
            <span class="sw-name-row">
              <span class="sw-name">${esc(sk.name)}</span>
              ${sk.category ? `<span class="badge">${esc(sk.category)}</span>` : ""}
              ${selectable ? "" : `<span class="badge warn">Disabled</span>`}
            </span>
            ${sub ? `<span class="skill-sub">${esc(sub)}</span>` : ""}
          </span>
        </label>
      `;
    })
    .join("");
}

function renderNetworkSkillPickerSheet(): string {
  if (!networkSkillTarget) return "";
  const targetLabel =
    networkSkillTarget.kind === "task"
      ? "this task"
      : (() => {
          const member = networkProjectDraft?.members.find(
            (m) => m.accountId === networkSkillTarget?.accountId
          );
          return member?.alias ? `“${member.alias}”` : "this member";
        })();
  return `
    <div class="switcher-backdrop network-skill-backdrop" id="network-skill-backdrop"></div>
    <div class="switcher-sheet network-skill-sheet" role="dialog" aria-modal="true" aria-label="Pick skills">
      <div class="sheet-grabber-wrap" id="btn-close-network-skills"><div class="sheet-grabber"></div></div>
      <div class="switcher-panel-head">
        <div class="switcher-panel-title"><span>✦ Skills for ${esc(targetLabel)}</span></div>
      </div>
      <div class="picker-hint">Selected skills are attached for ${esc(targetLabel)} when their work runs. Disabled skills can be removed but not newly selected; enable them in Skills &amp; Plugins on your computer first.</div>
      <div class="picker-search-wrap">
        <input id="network-skill-search" class="picker-search" type="search"
          placeholder="Search skills by name, description, category, or slug…"
          value="${esc(networkSkillQuery)}" autocapitalize="none" autocorrect="off" />
      </div>
      <div class="switcher-list" id="network-skill-list">${networkSkillPickerListHtml()}</div>
      <div class="picker-foot">
        <span class="picker-count" id="network-skill-count">${networkSkillSelectedIds.length} selected</span>
        <span class="picker-foot-spacer"></span>
        <button class="btn sm" id="btn-cancel-network-skills">Cancel</button>
        <button class="btn sm primary" id="btn-apply-network-skills">Apply Skills</button>
      </div>
    </div>
  `;
}


function renderGroupsScreen(): string {
  const groups = snapshot?.groups ?? [];
  return `
    <header class="app-header">
      ${renderBrandBar()}
      <div class="header-main-row">
        <div class="header-left">
          <div>
            <div class="header-title">Multi-Account Group Chat</div>
            <div class="header-sub">Supports @members and @Muse auto-routing</div>
          </div>
        </div>
        <div class="header-actions">
          <button class="icon-btn" id="btn-refresh-snapshot" aria-label="Refresh">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
          </button>
        </div>
      </div>
    </header>
    <main class="main-scroll">
      ${
        groups.length === 0
          ? `<div class="empty-state">No group chats created on your computer yet; create one in Group Chat there</div>`
          : `<div class="section-list">
              ${groups
                .map(
                  (g) => `
                  <article class="group-card" data-open-group="${esc(g.id)}">
                    <div class="acc-top">
                      <div class="avatar" style="background:linear-gradient(135deg,#6366f1,#8b5cf6)">G</div>
                      <div class="acc-meta">
                        <div class="acc-name-row">
                          <span class="acc-name">${esc(g.name)}</span>
                          <span class="badge">${g.members.length} members</span>
                        </div>
                        <div class="acc-email">${esc(g.lastPreview || `${g.messageCount} messages`)}</div>
                      </div>
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--text-muted)" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>
                    </div>
                  </article>
                `
                )
                .join("")}
            </div>`
      }
    </main>
    ${renderBottomTabBar()}
    ${renderAccountSwitcherSheet()}
  `;
}

function renderGroupChatScreen(groupId: string): string {
  const grp = groupCache.get(groupId) || snapshot?.groups.find((g) => g.id === groupId);
  const built = buildGroupMessagesHtml(grp);
  lastRenderedGroupFp = built.fp;
  const members = grp?.members ?? [];

  return `
    <header class="app-header">
      ${renderBrandBar()}
      <div class="header-main-row">
        <div class="header-left">
          <button class="icon-btn" id="btn-back-groups" aria-label="Back to group list">
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>
          </button>
          <div style="min-width:0">
            <div class="header-title">${esc(grp?.name || "Group Chat")}</div>
            <div class="header-sub">${members.length} members · ${esc(grp?.workflowMode || "parallel")}</div>
          </div>
        </div>
        <div class="header-actions">
          <button class="icon-btn" id="btn-refresh-group" aria-label="Refresh group chat">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
          </button>
        </div>
      </div>
    </header>
    <div class="chat-messages" id="chat-messages-scroll">${built.html}</div>
    <div class="quick-chips">
      <button class="chip" data-mention="@Muse ">@Muse Auto-Route</button>
      ${members.map((m) => `<button class="chip" data-mention="@${esc(m.name)} ">@${esc(m.name)}</button>`).join("")}
    </div>
    <div class="composer-bar">
      ${renderComposerAccountBtn()}
      <div class="composer-pill">
        <button class="composer-inline-btn voice-wave-btn ${voiceListeningTarget === "group-input" ? "listening" : ""}" id="btn-voice-group" type="button" title="Voice to text" aria-label="Voice input">
          ${VOICE_WAVE_SVG}
        </button>
        <textarea id="group-input" class="composer-input" rows="1" enterkeyhint="send" placeholder="Message the group; @mention members or @Muse…"></textarea>
        <button id="btn-send-group" class="send-btn" ${sending ? "disabled" : ""} aria-label="Send">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="19" x2="12" y2="5"/><polyline points="5 12 12 5 19 12"/></svg>
        </button>
      </div>
    </div>
    ${renderBottomTabBar()}
    ${renderAccountSwitcherSheet()}
  `;
}

function renderAccountSettingsScreen(): string {
  const acc = openAccountId ? snapshot?.accounts.find((a) => a.id === openAccountId) : null;
  const q = acc?.quotaDetail;
  const qb = acc ? accountQuotaBrief(acc) : null;
  const webSettings = sectionCache.get(`${openAccountId || ""}:settings`);
  const tabs = webSettings?.tabs ?? [];
  const items = webSettings?.items ?? [];
  const actions = webSettings?.actions ?? [];

  return `
    <header class="app-header">
      ${renderBrandBar()}
      <div class="header-main-row">
        <button class="header-account-btn" data-open-switcher="1" aria-label="Switch Muse Account">
          <div class="sw-av-wrap">
            <div class="avatar sm">${acc?.avatarUrl ? `<img src="${esc(acc.avatarUrl)}" alt="" />` : esc(initials(acc?.alias || "M"))}</div>
            ${acc ? `<span class="sw-status-dot ${accountDotClass(acc)}"></span>` : ""}
          </div>
          <div style="min-width:0;text-align:left">
            <div class="header-title-row">
              <span class="header-title">${esc(acc?.alias || "Muse")} · Account Settings</span>
              <svg class="header-chevron ${switcherOpen ? "open" : ""}" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="var(--text-muted)" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>
            </div>
            <div class="header-sub">${esc(acc?.email || "Per-account Muse web settings and quota sync")}</div>
          </div>
        </button>
        <div class="header-actions">
          <button class="icon-btn" id="btn-set-open-muse-settings" title="Resync Muse settings" aria-label="Sync settings">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
          </button>
        </div>
      </div>
    </header>
    <main class="main-scroll">
      ${
        acc
          ? `<div class="card">
              <h2>${esc(acc.alias)} · Quota & Quick Controls</h2>
              ${acc.email ? `<div class="kv-row"><span>Linked Email</span><span>${esc(acc.email)}</span></div>` : ""}
              <div class="kv-row"><span>${esc(q?.planLabel || "Base Quota")}</span><span>${esc(q?.planValue || qb?.label || "-")}</span></div>
              ${q?.planSubtext ? `<div class="kv-row"><span>Reset Time</span><span>${esc(q.planSubtext)}</span></div>` : ""}
              ${q?.extraLabel ? `<div class="kv-row"><span>${esc(q.extraLabel)}</span><span>${esc(q.extraValue || `${q.extraUsedPercent ?? 0}%`)}</span></div>` : ""}
              <div class="settings-quick-grid">
                <button class="settings-quick-btn" id="btn-set-refresh-quota">⚡ Sync Quota</button>
                <button class="settings-quick-btn" id="btn-set-reload-web">🔄 Reload Page</button>
                <button class="settings-quick-btn" id="btn-set-focus-desktop">🖥️ Show on Computer</button>
                <button class="settings-quick-btn" id="btn-set-go-chat">💬 Back to Chat</button>
              </div>
            </div>`
          : ""
      }
      <div class="card">
        <h2>${esc(acc?.alias || "Current Account")} · Muse Web Settings</h2>
        <p>${esc(webSettings?.url ? webSettings.url.replace(/^https?:\/\//, "") : "Syncing this account's Muse web settings from your computer…")}</p>
        ${
          tabs.length > 0
            ? `<div class="sub-tabs">
                ${tabs
                  .map(
                    (t) =>
                      `<button class="sub-tab ${t.active ? "active" : ""}" data-open-settings-href="${esc(t.href || "")}" data-open-settings-label="${esc(t.label)}">${esc(t.label)}</button>`
                  )
                  .join("")}
              </div>`
            : ""
        }
        ${
          actions.length > 0
            ? `<div class="action-pills">
                ${actions
                  .slice(0, 6)
                  .map((a) => `<button class="chip" data-open-settings-label="${esc(a.label)}">${esc(a.label)}</button>`)
                  .join("")}
              </div>`
            : ""
        }
        ${
          sectionLoading && !webSettings
            ? `<div class="skeleton-wrap">
                <div class="skel-bubble" style="width:100%;height:54px"></div>
                <div class="skel-bubble" style="width:100%;height:54px"></div>
              </div>`
            : items.length > 0
              ? `<div class="spaces-list">
                  ${items
                    .slice(0, 20)
                    .map(
                      (it) => `
                    <button class="space-card" data-open-settings-href="${esc(it.href || "")}" data-open-settings-label="${esc(it.title)}">
                      <div class="space-card-meta">
                        <div class="space-card-title">${esc(it.title)}</div>
                        ${it.subtitle ? `<div class="space-card-sub">${esc(it.subtitle)}</div>` : ""}
                      </div>
                      ${
                        it.isToggle
                          ? `<span class="badge ${it.checked ? "ok" : ""}">${it.checked ? "On" : "Off"}</span>`
                          : `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="var(--text-muted)" stroke-width="2.2"><polyline points="9 18 15 12 9 6"/></svg>`
                      }
                    </button>
                  `
                    )
                    .join("")}
                </div>`
              : webSettings?.summaryText
                ? `<div class="summary-pre">${esc(webSettings.summaryText)}</div>`
                : `<p style="margin-bottom:0">Could not read this account's web settings yet; tap ↻ at the top-right to retry or Show on Computer above to view directly.</p>`
        }
      </div>
    </main>
    ${renderBottomTabBar()}
    ${renderAccountSwitcherSheet()}
  `;
}

function renderRelaySettingsScreen(): string {
  const cfg = transport?.config;
  return `
    <header class="app-header">
      ${renderBrandBar()}
      <div class="header-main-row">
        <div class="header-left">
          <button class="icon-btn" id="btn-back-from-relay" aria-label="Back">
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>
          </button>
          <div>
            <div class="header-title">Muse Relay Settings</div>
            <div class="header-sub">${esc(transportStatus.hostOnline ? "Computer online" : transportStatus.error || "Waiting to connect")}</div>
          </div>
        </div>
      </div>
    </header>
    <main class="main-scroll">
      <div class="card">
        <h2>Mobile Relay Connection Status</h2>
        <div class="kv-row"><span>Connection Method</span><span>${cfg?.mode === "relay" ? "Public E2EE Relay" : "LAN / Tailscale Direct"}</span></div>
        <div class="kv-row"><span>Target Address</span><span>${esc(cfg?.mode === "relay" ? cfg.relayUrl : cfg?.hostUrl || "-")}</span></div>
        <div class="kv-row"><span>Computer Host</span><span>${esc(snapshot?.hostName || "-")} (${esc(snapshot?.platform || "-")})</span></div>
        <div class="kv-row"><span>Desktop Version</span><span>${snapshot?.appVersion ? `v${esc(snapshot.appVersion)}` : "-"}</span></div>
        <div class="kv-row"><span>Round-Trip Latency</span><span>${transportStatus.latencyMs != null ? `${transportStatus.latencyMs} ms` : "-"}</span></div>
        <div style="display:flex;gap:8px;margin-top:14px;flex-wrap:wrap">
          <button id="btn-copy-pair-url" class="btn" style="flex:1">Copy Pairing Link</button>
          <button id="btn-reconnect" class="btn primary" style="flex:1">Reconnect</button>
          <button id="btn-unpair" class="btn danger" style="flex:1">Unpair</button>
        </div>
      </div>
      <div class="card">
        <h2>About Muse Manager</h2>
        <p style="margin-bottom:0">• <strong>iPhone Safari</strong>: Tap Share at the bottom, then Add to Home Screen, for full-screen instant access with pairing remembered.<br/>• <strong>Open source</strong>: <a href="${GITHUB_REPO_URL}" target="_blank" rel="noopener noreferrer" style="color:var(--primary);font-weight:600">github.com/shantoaitools/muse-manager</a></p>
      </div>
    </main>
    ${renderBottomTabBar()}
    ${renderAccountSwitcherSheet()}
  `;
}

function patchAccountChatInPlace(accountId: string): boolean {
  if (viewMode !== "account_chat" || openAccountId !== accountId) return false;
  const acc = snapshot?.accounts.find((a) => a.id === accountId);
  const scrollBox = document.getElementById("chat-messages-scroll");
  if (!acc || !scrollBox) return false;

  const built = buildAccountMessagesHtml(acc);
  if (built.fp === lastRenderedChatFp) return true;
  // Avoid interrupting an actively playing <audio>/<video> element during background poll refreshes
  const playingMedia = Array.from(scrollBox.querySelectorAll<HTMLMediaElement>("audio, video")).some(
    (el) => !el.paused && !el.ended
  );
  if (playingMedia) return true;
  const nearBottom = scrollBox.scrollHeight - scrollBox.scrollTop - scrollBox.clientHeight < 120;
  lastRenderedChatFp = built.fp;
  scrollBox.innerHTML = built.html;
  bindChatStreamButtons();
  if (nearBottom) scrollBox.scrollTop = scrollBox.scrollHeight;

  const subEl = document.getElementById("chat-header-sub");
  if (subEl) {
    const qb = accountQuotaBrief(acc);
    subEl.textContent = built.isWorking
      ? "Muse is replying…"
      : `${qb.label}${transportStatus.latencyMs != null ? ` · ${transportStatus.latencyMs}ms` : ""}`;
  }

  const slot = document.getElementById("approval-banner-slot");
  if (slot) {
    slot.innerHTML = renderApprovalBannerHtml(built.needsApproval, built.approvalDetail);
    document.getElementById("btn-approve-pending")?.addEventListener("click", () => void approvePendingNow("allow"));
    document.getElementById("btn-deny-pending")?.addEventListener("click", () => void approvePendingNow("deny"));
  }
  document.getElementById("btn-stop-generation")?.addEventListener("click", () => void stopGenerationNow());
  bindChatImageLightbox(scrollBox);
  bindChatRichInteractions(scrollBox);
  return true;
}

function patchGroupChatInPlace(groupId: string): boolean {
  if (viewMode !== "group_chat" || openGroupId !== groupId) return false;
  const scrollBox = document.getElementById("chat-messages-scroll");
  if (!scrollBox) return false;
  const grp = groupCache.get(groupId) || snapshot?.groups.find((g) => g.id === groupId);
  const built = buildGroupMessagesHtml(grp);
  if (built.fp === lastRenderedGroupFp) return true;
  const nearBottom = scrollBox.scrollHeight - scrollBox.scrollTop - scrollBox.clientHeight < 120;
  lastRenderedGroupFp = built.fp;
  scrollBox.innerHTML = built.html;
  if (nearBottom) scrollBox.scrollTop = scrollBox.scrollHeight;
  return true;
}

let lastRenderedMobileHtml = "";

function render(scrollToBottom = false): void {
  const root = document.getElementById("app");
  if (!root) return;

  const activeEl = document.activeElement as HTMLTextAreaElement | HTMLInputElement | null;
  const activeId = activeEl?.id || "";
  const draftIds = ["chat-input", "group-input", "pair-url-input", "skill-picker-search"] as const;
  const savedDrafts = new Map<string, string>();
  for (const did of draftIds) {
    const el = document.getElementById(did) as HTMLTextAreaElement | HTMLInputElement | null;
    if (el && el.value) savedDrafts.set(did, el.value);
  }

  let nextHtml = "";
  if (!transport) {
    nextHtml = renderPairingScreen();
  } else if (viewMode === "group_chat" && openGroupId) {
    nextHtml = renderGroupChatScreen(openGroupId);
  } else if (viewMode === "groups") {
    nextHtml = renderGroupsScreen();
  } else if (viewMode === "network") {
    nextHtml = renderNetworkListScreen();
  } else if (viewMode === "network_project") {
    nextHtml = renderNetworkProjectScreen();
  } else if (viewMode === "spaces") {
    ensureActiveAccountSelected();
    nextHtml = renderSpacesScreen();
  } else if (viewMode === "account_settings") {
    ensureActiveAccountSelected();
    nextHtml = renderAccountSettingsScreen();
  } else if (viewMode === "relay_settings") {
    nextHtml = renderRelaySettingsScreen();
  } else {
    ensureActiveAccountSelected();
    nextHtml = renderAccountChatScreen(openAccountId);
  }

  if (nextHtml === lastRenderedMobileHtml) {
    if (scrollToBottom) {
      const sb = document.getElementById("chat-messages-scroll");
      if (sb) sb.scrollTop = sb.scrollHeight;
    }
    return;
  }
  lastRenderedMobileHtml = nextHtml;
  root.innerHTML = nextHtml;

  for (const [did, val] of savedDrafts) {
    const restored = document.getElementById(did) as HTMLTextAreaElement | HTMLInputElement | null;
    if (restored) {
      restored.value = val;
      if (restored instanceof HTMLTextAreaElement) autoResizeTextarea(restored);
      if (did === activeId) restored.focus();
    }
  }

  const scrollBox = document.getElementById("chat-messages-scroll");
  if (scrollBox && scrollToBottom) {
    scrollBox.scrollTop = scrollBox.scrollHeight;
  }

  bindEvents();
}

async function fetchSnapshot(silent = true): Promise<void> {
  if (!transport) return;
  try {
    const prevId = openAccountId;
    const nextSnap = await transport.rpc<RelaySnapshot>("relay.snapshot");
    const fp = JSON.stringify({
      a: nextSnap.accounts.map((x) => [x.id, x.alias, x.authState, x.botState, x.quotaPercent, x.quotaText]),
      g: nextSnap.groups.map((x) => [x.id, x.messageCount]),
    });
    snapshot = nextSnap;
    ensureActiveAccountSelected();
    const switchedFirstTime = !prevId && Boolean(openAccountId);
    // Muse Network screens refresh from their own relay.network* polling;
    // snapshot quota churn must not re-render them (it would drop editor
    // focus/scroll and could close over an open Network sheet).
    const inNetworkView = viewMode === "network" || viewMode === "network_project";
    if (
      (switchedFirstTime && !inNetworkView && !isNetworkSheetOpen()) ||
      (!switcherOpen && !transferPickerOpen && !skillPickerOpen && !isNetworkSheetOpen() && fp !== lastRenderedSnapFp && viewMode !== "account_chat" && !inNetworkView)
    ) {
      lastRenderedSnapFp = fp;
      render(switchedFirstTime);
    } else if (fp !== lastRenderedSnapFp) {
      lastRenderedSnapFp = fp;
      if (openAccountId && !patchAccountChatInPlace(openAccountId) && !switcherOpen && !transferPickerOpen && !skillPickerOpen && !isNetworkSheetOpen() && !inNetworkView) {
        render(false);
      }
    }
    if (viewMode === "account_chat" && openAccountId && (!chatCache.has(openAccountId) || openAccountId !== prevId)) {
      void fetchAccountChat(openAccountId, true);
    }
  } catch (e) {
    if (!silent) showToast(e instanceof Error ? e.message : "Refresh failed");
  }
}

async function fetchAccountChat(accountId: string, silent = true): Promise<void> {
  if (!transport) return;
  try {
    const hadCache = chatCache.has(accountId);
    const data = await transport.rpc<RelayChatData>("relay.getChat", { accountId });
    chatCache.set(accountId, data);
    if (viewMode === "account_chat" && openAccountId === accountId) {
      if (!patchAccountChatInPlace(accountId)) {
        render(!hadCache);
      } else if (!hadCache) {
        const box = document.getElementById("chat-messages-scroll");
        if (box) box.scrollTop = box.scrollHeight;
      }
    }
  } catch (e) {
    if (!silent) showToast(e instanceof Error ? e.message : "Failed to load conversation");
  }
}

async function fetchGroupDetail(groupId: string, silent = true): Promise<void> {
  if (!transport) return;
  try {
    const hadCache = groupCache.has(groupId);
    const data = await transport.rpc<MobileGroup>("relay.getGroup", { groupId });
    groupCache.set(groupId, data);
    if (viewMode === "group_chat" && openGroupId === groupId) {
      if (!patchGroupChatInPlace(groupId)) render(!hadCache);
    }
  } catch (e) {
    if (!silent) showToast(e instanceof Error ? e.message : "Failed to load group chat");
  }
}

function schedulePolling(): void {
  if (pollTimer) window.clearInterval(pollTimer);
  let tick = 0;
  pollTimer = window.setInterval(() => {
    if (!transport || document.hidden) return;
    tick += 1;
    if (viewMode === "account_chat" && openAccountId) {
      void fetchAccountChat(openAccountId, true);
      if (tick % 4 === 0) void fetchSnapshot(true);
    } else if (viewMode === "spaces" && openAccountId && mobileMirrorSupported !== false && !mobileMirrorBusy && !mobileMirrorInFlight) {
      if (tick % 2 === 0) {
        void runMobileMirror(openAccountId, "refresh", undefined, true);
      }
    } else if (viewMode === "group_chat" && openGroupId) {
      void fetchGroupDetail(openGroupId, true);
    } else if (viewMode === "network" || viewMode === "network_project") {
      // Project state comes from relay.network* (3s poll while running/
      // planning); only refresh account snapshot occasionally for aliases.
      if (tick % 4 === 0) void fetchSnapshot(true);
    } else {
      void fetchSnapshot(true);
    }
  }, 2400);
}

async function initConnection(cfg: ConnectionConfig): Promise<void> {
  syncUrlHash(cfg);
  transport?.destroy();
  transport = new RelayTransport(cfg, (s) => {
    transportStatus = s;
    const txtEl = document.getElementById("brand-status-text");
    const pillBtn = document.getElementById("btn-open-relay-settings");
    if (txtEl && pillBtn) {
      const modeTxt = s.hostOnline
        ? `${cfg.mode === "relay" ? "E2EE" : "LAN"}${s.latencyMs != null ? ` · ${s.latencyMs}ms` : ""}`
        : s.error
          ? "Reconnecting"
          : "Connecting";
      txtEl.textContent = modeTxt;
      const dot = pillBtn.querySelector(".conn-dot");
      if (dot) dot.className = `conn-dot ${connDotClass()}`;
    } else {
      const dot = document.querySelector(".conn-dot");
      if (dot) dot.className = `conn-dot ${connDotClass()}`;
    }
  });
  render(false);
  await transport.connect();
  if (cfg.mode === "relay") {
    window.setTimeout(() => void fetchSnapshot(true), 450);
  } else {
    await fetchSnapshot(false);
  }
  schedulePolling();
}

function switchToAccount(id: string): void {
  stopVoiceDictation();
  openAccountId = id;
  saveLastAccountId(id);
  switcherOpen = false;
  threadsDrawerOpen = false;
  transferPickerOpen = false;
  skillPickerOpen = false;
  stopNetworkPolling();
  closeNetworkSheets();
  quickPromptsOpen = false;
  pendingPhotos = [];
  lightboxImageSrc = null;
  resetSpaceUiState();
  if (viewMode === "spaces") {
    render(false);
    if (mobileMirrorSupported !== false) {
      void runMobileMirror(id, "openSpaces");
    } else {
      void fetchSpacesList(id, false);
    }
    return;
  }
  if (viewMode === "account_settings") {
    render(false);
    void fetchSectionView(id, "settings", false, { targetBucket: "settings" });
    return;
  }
  viewMode = "account_chat";
  lastRenderedChatFp = "";
  render(true);
  void fetchAccountChat(id, false);
}

async function runMobileMirror(
  accountId: string,
  action: "openSpaces" | "tap" | "scroll" | "refresh" | "back" | "reload",
  extra?: { rx?: number; ry?: number; deltaY?: number },
  silent = false
): Promise<void> {
  if (!transport) return;
  if (silent && (mobileMirrorBusy || mobileMirrorInFlight)) return;
  if (mobileMirrorFollowupTimer) {
    window.clearTimeout(mobileMirrorFollowupTimer);
    mobileMirrorFollowupTimer = null;
  }
  const seq = ++mobileMirrorSeq;
  const setBusy = (on: boolean) => {
    mobileMirrorBusy = on;
    const el = document.getElementById("mobile-mirror-busy");
    if (el) el.style.display = on ? "block" : "none";
  };
  mobileMirrorInFlight = true;
  if (!silent) setBusy(true);
  try {
    const prev = mobileMirrorCache.get(accountId);
    const timeoutMs = action === "openSpaces" || action === "reload" ? 18000 : 11000;
    const data = await transport.rpc<RelayMobileMirrorData>(
      "relay.mobileMirror",
      {
        accountId,
        action,
        rx: extra?.rx,
        ry: extra?.ry,
        deltaY: extra?.deltaY,
        lastHash: action === "refresh" ? prev?.frameHash : undefined,
      },
      timeoutMs
    );
    mobileMirrorSupported = true;
    // Ignore stale silent poll if a newer interactive tap/scroll was issued
    if (silent && seq < mobileMirrorSeq) return;
    if (data.unchanged && prev) {
      mobileMirrorCache.set(accountId, { ...prev, title: data.title || prev.title, url: data.url || prev.url });
      return;
    }
    const hadImg = Boolean(prev?.snapshotDataUrl);
    const merged: RelayMobileMirrorData = data.snapshotDataUrl
      ? data
      : { ...data, snapshotDataUrl: prev?.snapshotDataUrl, frameHash: data.frameHash || prev?.frameHash };
    mobileMirrorCache.set(accountId, merged);
    if (!silent && seq === mobileMirrorSeq) setBusy(false);
    if (viewMode === "spaces" && openAccountId === accountId) {
      const img = document.getElementById("mobile-mirror-img") as HTMLImageElement | null;
      const safeNextUrl = safeImageDataUrl(merged.snapshotDataUrl);
      if (img && hadImg && safeNextUrl) {
        img.style.transition = "";
        img.style.transform = "";
        img.src = safeNextUrl;
      } else {
        render(false);
      }
    }
    if (action === "tap" || action === "openSpaces" || action === "back") {
      mobileMirrorFollowupTimer = window.setTimeout(() => {
        mobileMirrorFollowupTimer = null;
        if (viewMode === "spaces" && openAccountId === accountId && !mobileMirrorBusy && !mobileMirrorInFlight) {
          void runMobileMirror(accountId, "refresh", undefined, true);
        }
      }, 950);
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (/Unknown Relay command|unknown/i.test(msg)) {
      mobileMirrorSupported = false;
      if (viewMode === "spaces" && openAccountId === accountId) {
        if (seq === mobileMirrorSeq) setBusy(false);
        render(false);
        void fetchSpacesList(accountId, false);
      }
    } else if (!silent && seq === mobileMirrorSeq) {
      showToast(msg || "Space sync timed out; please retry");
    }
  } finally {
    if (seq === mobileMirrorSeq) {
      mobileMirrorInFlight = false;
      if (!silent) setBusy(false);
    }
  }
}

async function fetchThreads(accountId: string, silent = true): Promise<void> {
  if (!transport) return;
  threadsLoading = true;
  if (threadsDrawerOpen) render(false);
  try {
    const data = await transport.rpc<RelayThreadsData>("relay.listThreads", { accountId }, 18000);
    threadsCache.set(accountId, data);
    if (Array.isArray(data.spaces) && data.spaces.length > 0) {
      spacesListCache.set(accountId, {
        accountId,
        title: "Spaces",
        url: data.url,
        spaces: data.spaces,
        navTabs: data.navTabs,
        newSpaceLabel: data.newSpaceLabel,
      });
    }
  } catch (e) {
    if (!silent) showToast(e instanceof Error ? e.message : "Failed to sync side chat list");
  } finally {
    threadsLoading = false;
    if (threadsDrawerOpen || viewMode === "account_chat") render(false);
  }
}

async function fetchSpacesList(accountId: string, silent = true): Promise<void> {
  if (!transport) return;
  sectionLoading = true;
  if (viewMode === "spaces") render(false);
  try {
    const data = await transport.rpc<RelaySpacesListData>("relay.listSpaces", { accountId }, 20000);
    spacesListCache.set(accountId, data);
  } catch (e) {
    if (!silent) showToast(e instanceof Error ? e.message : "Failed to sync Spaces list");
  } finally {
    sectionLoading = false;
    if (viewMode === "spaces") render(false);
  }
}

async function openSpaceNow(href: string, label: string): Promise<void> {
  if (!transport || !openAccountId) return;
  const targetId = openAccountId;
  const openSeq = ++spaceOpenSeq;
  // Cancel any stale in-flight interaction from a previously viewed Space so spaceInteracting can never stick
  spaceInteractSeq += 1;
  spaceInteracting = false;
  sectionLoading = true;
  spaceViewMode = "native";
  showToast(label ? `Opening "${label}"…` : "Syncing current Space…", 1600);
  if (activeSpaceDetail) render(false);
  try {
    const detail = await transport.rpc<RelaySpaceDetailData>(
      "relay.openSpace",
      { accountId: targetId, href: href || undefined, label: label || undefined, wantSnapshot: false },
      30000
    );
    if (openSeq !== spaceOpenSeq || openAccountId !== targetId || viewMode !== "spaces") return;
    activeSpaceDetail = detail;
    if (detail.messages && detail.messages.length > 0) {
      chatCache.set(targetId, {
        accountId: targetId,
        title: detail.title,
        url: detail.url,
        isGenerating: Boolean(detail.isGenerating),
        hasPendingApproval: false,
        messages: detail.messages,
      });
    }
  } catch (e) {
    if (openSeq === spaceOpenSeq) {
      showToast(e instanceof Error ? e.message : "Failed to open Space");
    }
  } finally {
    if (openSeq === spaceOpenSeq) {
      sectionLoading = false;
      render(false);
    }
  }
}

async function interactSpaceNow(
  action: "tap" | "scroll" | "refresh" | "clickAct" | "snapshot",
  extra?: { rx?: number; ry?: number; deltaY?: number; actId?: string; label?: string; wantSnapshot?: boolean }
): Promise<void> {
  if (!transport || !openAccountId || !activeSpaceDetail || spaceInteracting) return;
  const targetId = openAccountId;
  const interactSeq = ++spaceInteractSeq;
  const prevTitle = activeSpaceDetail.title;
  const cropRect = activeSpaceDetail.cropRect || undefined;
  spaceInteracting = true;
  render(false);
  try {
    const detail = await transport.rpc<RelaySpaceDetailData>(
      "relay.interactSpace",
      {
        accountId: targetId,
        action,
        title: prevTitle,
        cropRect,
        rx: extra?.rx,
        ry: extra?.ry,
        deltaY: extra?.deltaY,
        actId: extra?.actId,
        label: extra?.label,
        wantSnapshot: extra?.wantSnapshot ?? (spaceViewMode === "snapshot" || action === "snapshot"),
      },
      26000
    );
    if (interactSeq !== spaceInteractSeq || openAccountId !== targetId || viewMode !== "spaces") return;
    activeSpaceDetail = detail;
    if (detail.messages && detail.messages.length > 0) {
      chatCache.set(targetId, {
        accountId: targetId,
        title: detail.title,
        url: detail.url,
        isGenerating: Boolean(detail.isGenerating),
        hasPendingApproval: false,
        messages: detail.messages,
      });
    }
  } catch (e) {
    if (interactSeq === spaceInteractSeq) {
      showToast(e instanceof Error ? e.message : "Failed to sync web action");
    }
  } finally {
    if (interactSeq === spaceInteractSeq) {
      spaceInteracting = false;
      render(false);
    }
  }
}

async function selectThreadNow(href: string, label: string): Promise<void> {
  if (!transport || !openAccountId) return;
  const targetId = openAccountId;
  threadsDrawerOpen = false;
  viewMode = "account_chat";
  showToast(`Switching to "${label || "Conversation"}"…`, 1400);
  render(false);
  try {
    const data = await transport.rpc<RelayChatData>(
      "relay.selectThread",
      { accountId: targetId, href: href || undefined, label: label || undefined },
      22000
    );
    chatCache.set(targetId, data);
    lastRenderedChatFp = "";
    if (openAccountId === targetId && viewMode === "account_chat") {
      render(true);
    }
  } catch (e) {
    showToast(e instanceof Error ? e.message : "Failed to switch side chat");
  }
}

async function fetchSectionView(
  accountId: string,
  section: string,
  silent = true,
  extra?: { url?: string; clickLabel?: string; targetBucket?: "spaces" | "settings" }
): Promise<void> {
  if (!transport) return;
  sectionLoading = true;
  if (viewMode === "spaces" || viewMode === "account_settings") render(false);
  try {
    const data = await transport.rpc<RelaySectionData>(
      "relay.navigateSection",
      { accountId, section, url: extra?.url, clickLabel: extra?.clickLabel },
      22000
    );
    const cacheBucket =
      extra?.targetBucket ??
      (section === "settings" || viewMode === "account_settings" ? "settings" : "spaces");
    sectionCache.set(`${accountId}:${cacheBucket}`, data);
  } catch (e) {
    if (!silent) showToast(e instanceof Error ? e.message : "Failed to load page");
  } finally {
    sectionLoading = false;
    render(false);
  }
}

function navigateTab(tab: ViewMode): void {
  stopVoiceDictation();
  switcherOpen = false;
  threadsDrawerOpen = false;
  transferPickerOpen = false;
  skillPickerOpen = false;
  quickPromptsOpen = false;
  lightboxImageSrc = null;
  if (tab !== "network_project") {
    // Leaving the project board stops its polling; the run/planning itself
    // keeps going on the desktop and resumes polling when reopened.
    stopNetworkPolling();
    closeNetworkSheets();
  }
  if (tab === "network") {
    viewMode = "network";
    render(false);
    void fetchNetworkList(true);
    void fetchSnapshot(true);
    return;
  }
  if (tab === "groups") {
    viewMode = "groups";
    openGroupId = null;
    render(false);
    void fetchSnapshot(true);
    return;
  }
  if (tab === "spaces") {
    ensureActiveAccountSelected();
    resetSpaceUiState();
    viewMode = "spaces";
    render(false);
    if (openAccountId) {
      if (mobileMirrorSupported !== false) {
        void runMobileMirror(openAccountId, "openSpaces");
      } else {
        void fetchSpacesList(openAccountId, false);
      }
    }
    return;
  }
  if (tab === "account_settings") {
    ensureActiveAccountSelected();
    viewMode = "account_settings";
    render(false);
    if (openAccountId) void fetchSectionView(openAccountId, "settings", false, { targetBucket: "settings" });
    return;
  }
  if (tab === "relay_settings") {
    viewMode = "relay_settings";
    render(false);
    return;
  }
  ensureActiveAccountSelected();
  viewMode = "account_chat";
  lastRenderedChatFp = "";
  render(true);
  if (openAccountId) {
    const targetId = openAccountId;
    void transport?.rpc("relay.navigateSection", { accountId: targetId, section: "chat" }).catch(() => {});
    void fetchAccountChat(targetId, true);
  }
}

const VOICE_WAVE_SVG = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9.5"/><circle cx="8.2" cy="12" r="0.9" fill="currentColor" stroke="none"/><path d="M11 9.6a3.4 3.4 0 0 1 0 4.8"/><path d="M13.8 7.6a6.2 6.2 0 0 1 0 8.8"/></svg>`;

let voiceRecognition: any = null;
let voiceListeningTarget: string | null = null;

function stopVoiceDictation(): void {
  if (voiceRecognition) {
    const prev = voiceRecognition;
    voiceRecognition = null;
    try {
      prev.onresult = null;
      prev.onerror = null;
      prev.onend = null;
      prev.stop();
    } catch {}
  }
  voiceListeningTarget = null;
  document.querySelectorAll(".voice-wave-btn.listening").forEach((el) => el.classList.remove("listening"));
}

function toggleVoiceDictation(inputId: string, btn: HTMLButtonElement): void {
  if (voiceListeningTarget === inputId) {
    stopVoiceDictation();
    return;
  }
  stopVoiceDictation();
  const SR = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
  if (!SR) {
    showToast("Voice recognition is not supported in this browser — use your keyboard's voice key instead", 2600);
    return;
  }
  const inputEl = document.getElementById(inputId) as HTMLTextAreaElement | null;
  if (!inputEl) return;
  const baseText = inputEl.value;
  try {
    const rec = new SR();
    rec.lang = navigator.language || "en-US";
    rec.interimResults = true;
    rec.continuous = false;
    voiceRecognition = rec;
    voiceListeningTarget = inputId;
    btn.classList.add("listening");
    showToast("Listening — please speak…", 1800);
    rec.onresult = (ev: any) => {
      if (voiceRecognition !== rec) return;
      let transcript = "";
      for (let i = 0; i < ev.results.length; i++) {
        transcript += ev.results[i][0]?.transcript || "";
      }
      const cur = document.getElementById(inputId) as HTMLTextAreaElement | null;
      if (cur && transcript) {
        cur.value = baseText ? `${baseText}${baseText.endsWith(" ") ? "" : " "}${transcript}` : transcript;
        cur.style.height = "auto";
        cur.style.height = `${Math.min(cur.scrollHeight, 118)}px`;
      }
    };
    rec.onerror = (ev: any) => {
      if (voiceRecognition !== rec) return;
      stopVoiceDictation();
      if (ev?.error && ev.error !== "aborted" && ev.error !== "no-speech") {
        showToast("Voice recognition was denied or failed — check microphone permission", 2400);
      }
    };
    rec.onend = () => {
      if (voiceRecognition !== rec) return;
      stopVoiceDictation();
    };
    rec.start();
  } catch {
    stopVoiceDictation();
    showToast("Could not start voice input — check browser microphone permission", 2400);
  }
}

function bindChatRichInteractions(root: ParentNode): void {
  root.querySelectorAll<HTMLButtonElement>("[data-relay-option]").forEach((btn) => {
    if (btn.dataset.optBound === "1") return;
    btn.dataset.optBound = "1";
    btn.addEventListener("click", () => {
      const label = (btn.dataset.relayOption || "").trim();
      if (!label || !openAccountId || !transport) return;
      const groupBtns = Array.from(
        (btn.closest(".msg-options") || btn.parentElement || document).querySelectorAll<HTMLButtonElement>("[data-relay-option]")
      );
      groupBtns.forEach((b) => { b.disabled = true; });
      btn.classList.add("picked");
      const accId = openAccountId;
      void (async () => {
        try {
          await transport.rpc("relay.clickOption", { accountId: accId, label });
          showToast(`Selected: ${label}`);
          window.setTimeout(() => openAccountId === accId && void fetchAccountChat(accId, true), 850);
        } catch (err) {
          groupBtns.forEach((b) => { b.disabled = false; });
          btn.classList.remove("picked");
          showToast(err instanceof Error ? err.message : "Option click failed", 2400);
        }
      })();
    });
  });
  root.querySelectorAll<HTMLButtonElement>("[data-relay-open-space-title]").forEach((btn) => {
    if (btn.dataset.spBound === "1") return;
    btn.dataset.spBound = "1";
    btn.addEventListener("click", () => {
      const href = (btn.dataset.relayOpenSpaceHref || "").trim();
      const title = (btn.dataset.relayOpenSpaceTitle || "Space").trim();
      if (!openAccountId) return;
      viewMode = "spaces";
      render();
      void openSpaceNow(href, title);
    });
  });
}

function bindChatImageLightbox(root: ParentNode): void {
  root.querySelectorAll<HTMLImageElement>(".msg-img").forEach((img) => {
    img.addEventListener("click", () => {
      const src = safeChatImageUrl(img.getAttribute("src"));
      if (!src) return;
      lightboxImageSrc = src;
      render(false);
    });
  });
}

async function approvePendingNow(decision: "allow" | "deny" = "allow"): Promise<void> {
  if (!openAccountId || !transport) return;
  try {
    const res = await transport.rpc<{ approved?: boolean; denied?: boolean }>("relay.approvePending", {
      accountId: openAccountId,
      decision,
    });
    if (decision === "deny") {
      showToast(res?.denied ? "Approval denied" : "Deny command sent");
    } else {
      showToast(res?.approved ? "Approval allowed" : "Allow command sent");
    }
    window.setTimeout(() => openAccountId && void fetchAccountChat(openAccountId, true), 900);
  } catch (e) {
    showToast(e instanceof Error ? e.message : "Approval action failed");
  }
}

async function stopGenerationNow(): Promise<void> {
  if (!openAccountId || !transport) return;
  const targetId = openAccountId;
  try {
    await transport.rpc("relay.stopGeneration", { accountId: targetId });
    showToast("Stop command sent");
    window.setTimeout(() => openAccountId === targetId && void fetchAccountChat(targetId, true), 600);
  } catch (e) {
    showToast(e instanceof Error ? e.message : "Failed to stop");
  }
}

async function loadEarlierChatNow(): Promise<void> {
  if (!openAccountId || !transport) return;
  const targetId = openAccountId;
  const btn = document.getElementById("btn-load-earlier") as HTMLButtonElement | null;
  if (btn) {
    btn.disabled = true;
    btn.textContent = "Loading earlier history…";
  }
  try {
    const data = await transport.rpc<RelayChatData>("relay.loadEarlierChat", { accountId: targetId }, 20000);
    chatCache.set(targetId, data);
    if (viewMode === "account_chat" && openAccountId === targetId) {
      lastRenderedChatFp = "";
      patchAccountChatInPlace(targetId);
    }
  } catch (e) {
    showToast(e instanceof Error ? e.message : "Failed to load earlier history");
    if (btn) {
      btn.disabled = false;
      btn.textContent = "↑ Load Earlier History";
    }
  }
}

function bindChatStreamButtons(): void {
  document.getElementById("btn-load-earlier")?.addEventListener("click", () => void loadEarlierChatNow());
  document.getElementById("btn-sync-history-empty")?.addEventListener("click", () => {
    if (!openAccountId) return;
    showToast("Syncing this account's history…", 1600);
    lastRenderedChatFp = "";
    void fetchAccountChat(openAccountId, false);
  });
}

// ---- Mobile Transfer (relay.transferChat + relay.transferStatus) ----

function patchTransferBanner(): void {
  const slot = document.getElementById("transfer-banner-slot");
  if (slot) {
    slot.innerHTML = renderTransferBannerHtml();
    document
      .getElementById("btn-dismiss-transfer-banner")
      ?.addEventListener("click", () => {
        if (transferJob) transferBannerDismissedForId = transferJob.transferId;
        patchTransferBanner();
      });
  }
  const btn = document.getElementById("btn-transfer-chat") as HTMLButtonElement | null;
  if (btn) {
    const running = transferJob?.status === "running" && transferPollTimer !== null;
    btn.disabled = running;
    btn.textContent = running ? "⇄ Transferring…" : "⇄ Transfer";
  }
}

function stopTransferPolling(): void {
  if (transferPollTimer !== null) {
    window.clearInterval(transferPollTimer);
    transferPollTimer = null;
  }
  transferPollInFlight = false;
  transferPollFailures = 0;
}

function handleTransferJobUpdate(job: RelayTransferJob): void {
  const previous = transferJob;
  transferJob = job;
  if (job.status === "running") {
    if (shouldShowRelayTransferStage(previous, job)) {
      showToast(job.message, 4500);
    }
    patchTransferBanner();
    return;
  }
  if (!isRelayTransferTerminal(job.status)) {
    patchTransferBanner();
    return;
  }
  stopTransferPolling();
  if (job.status === "succeeded") {
    showToast(
      job.message ||
        `Chat transferred${job.targetAlias ? ` to “${job.targetAlias}”` : ""} — the export was imported into a new chat there.`,
      6500
    );
    patchTransferBanner();
    const targetId = job.targetAccountId;
    if (targetId && snapshot?.accounts.some((a) => a.id === targetId)) {
      chatCache.delete(targetId);
      threadsCache.delete(targetId);
      optimisticUserMsg.delete(targetId);
      transferPickerOpen = false;
      viewMode = "account_chat";
      switchToAccount(targetId);
      void fetchSnapshot(true);
    } else {
      render(false);
      void fetchSnapshot(true);
    }
    return;
  }
  // Failed: stay on the source account; the error (and the saved export
  // path, when the desktop downloaded one) stays in the banner until
  // dismissed, and is also toasted so it is seen from any screen.
  const message =
    job.message || "Transfer failed on your computer. Nothing was switched.";
  showToast(
    job.exportPath && !message.includes(job.exportPath)
      ? `${message} Saved export file: ${job.exportPath}`
      : message,
    9000
  );
  patchTransferBanner();
  if (!document.getElementById("transfer-banner-slot")) {
    render(false);
  }
}

function startTransferPolling(): void {
  stopTransferPolling();
  transferPollStartedAtMs = Date.now();
  transferPollTimer = window.setInterval(() => {
    void pollTransferStatusOnce();
  }, RELAY_TRANSFER_POLL_INTERVAL_MS);
  patchTransferBanner();
}

async function pollTransferStatusOnce(): Promise<void> {
  if (!transport || transferPollInFlight) return;
  if (isRelayTransferPollTimedOut(transferPollStartedAtMs, Date.now())) {
    stopTransferPolling();
    patchTransferBanner();
    showToast(
      "Transfer is taking longer than expected; it may still be running on your computer. Tap Transfer to check its status.",
      8000
    );
    return;
  }
  transferPollInFlight = true;
  try {
    const data = await transport.rpc<unknown>("relay.transferStatus", {}, 15000);
    transferPollFailures = 0;
    handleTransferJobUpdate(normalizeRelayTransferJob(data));
  } catch {
    transferPollFailures += 1;
    if (transferPollFailures === 3) {
      showToast(
        "Lost contact with your computer while checking Transfer; it keeps running there and this page will keep checking.",
        6000
      );
    }
  } finally {
    transferPollInFlight = false;
  }
}

/**
 * If a transfer is already running on the desktop (started here earlier,
 * on the desktop, or before a reload), surface its stage and resume
 * polling instead of opening the picker. Returns true when handled.
 */
async function resumeRunningTransferIfAny(): Promise<boolean> {
  if (!transport) return false;
  try {
    const data = await transport.rpc<unknown>("relay.transferStatus", {}, 15000);
    const job = normalizeRelayTransferJob(data);
    if (job.status !== "running") return false;
    transferJob = job;
    transferPickerOpen = false;
    render(false);
    showToast(job.message || "A chat transfer is already in progress on your computer.", 5000);
    startTransferPolling();
    return true;
  } catch (e) {
    const message = e instanceof Error ? e.message : "";
    if (/unknown relay command/i.test(message)) {
      showToast(
        "Update Muse Manager on your computer to use Transfer and Skills from mobile.",
        6000
      );
      return true;
    }
    return false;
  }
}

async function openTransferPicker(): Promise<void> {
  if (!transport || !openAccountId) return;
  if (transferJob?.status === "running" && transferPollTimer !== null) {
    showToast(transferJob.message || "A chat transfer is already in progress.", 4500);
    return;
  }
  if (await resumeRunningTransferIfAny()) return;
  const targets = listTransferTargets(snapshot?.accounts ?? [], openAccountId);
  if (targets.length === 0) {
    showToast(
      "No other signed-in account is available for Transfer. Sign in to another account on your computer first.",
      5500
    );
    return;
  }
  switcherOpen = false;
  threadsDrawerOpen = false;
  skillPickerOpen = false;
  transferPickerOpen = true;
  render(false);
}

async function startTransferToAccount(targetAccountId: string): Promise<void> {
  if (!transport || !openAccountId) return;
  const sourceAccountId = openAccountId;
  const targetAlias =
    snapshot?.accounts.find((a) => a.id === targetAccountId)?.alias || "the target account";
  transferPickerOpen = false;
  render(false);
  showToast(
    `Transferring this chat to “${targetAlias}”: exporting this chat first, then importing it into a new chat there. This can take a while.`,
    5500
  );
  try {
    const data = await transport.rpc<unknown>(
      "relay.transferChat",
      { sourceAccountId, targetAccountId },
      25000
    );
    const job = normalizeRelayTransferJob(data);
    transferJob = job;
    transferBannerDismissedForId = "";
    render(false);
    if (job.status === "running") {
      if (job.message) showToast(job.message, 4500);
      startTransferPolling();
    } else {
      handleTransferJobUpdate(job);
    }
  } catch (e) {
    const message = e instanceof Error ? e.message : "Transfer failed to start.";
    if (/already in progress/i.test(message) && (await resumeRunningTransferIfAny())) {
      return;
    }
    // Stay on the source account; nothing was switched.
    showToast(message, 8000);
    render(false);
  }
}

// ---- Mobile Skills (relay.listSkills / relay.importSkill / relay.attachSkills) ----

function patchSkillPicker(): void {
  const list = document.getElementById("skill-picker-list");
  if (list) list.innerHTML = skillPickerListHtml();
  const selectedCount = normalizeSkillAttachSelection(
    relaySkills,
    skillPickerSelectedIds
  ).length;
  const count = document.getElementById("skill-picker-count");
  if (count) count.textContent = `${selectedCount} selected (max ${MAX_SKILL_ATTACH})`;
  const attachBtn = document.getElementById("btn-attach-skills") as HTMLButtonElement | null;
  if (attachBtn) {
    attachBtn.disabled =
      selectedCount === 0 || skillPickerImporting || skillPickerLoading || skillAttachInFlight;
  }
  const importBtn = document.getElementById("btn-import-skill") as HTMLButtonElement | null;
  if (importBtn) {
    importBtn.disabled = skillPickerImporting;
    importBtn.textContent = skillPickerImporting ? "Importing…" : "Import skill file";
  }
  bindSkillPickerCheckboxes();
}

function bindSkillPickerCheckboxes(): void {
  document
    .querySelectorAll<HTMLInputElement>("[data-skill-attach-id]")
    .forEach((box) => {
      box.addEventListener("change", () => {
        const skill = relaySkills.find((sk) => sk.id === box.dataset.skillAttachId);
        if (!skill) return;
        skillPickerSelectedIds = toggleSkillAttachSelection(
          normalizeSkillAttachSelection(relaySkills, skillPickerSelectedIds),
          skill
        );
        patchSkillPicker();
      });
    });
}

async function openSkillPicker(): Promise<void> {
  if (!transport || !openAccountId) return;
  if (skillAttachInFlight) {
    showToast("Skills are already being attached to the chat. Please wait for it to finish.");
    return;
  }
  switcherOpen = false;
  threadsDrawerOpen = false;
  transferPickerOpen = false;
  skillPickerOpen = true;
  skillPickerQuery = "";
  skillPickerSelectedIds = [];
  skillPickerLoading = true;
  render(false);
  try {
    const data = await transport.rpc<RelaySkillsData>("relay.listSkills", {}, 20000);
    relaySkills = Array.isArray(data?.skills) ? data.skills : [];
    skillPickerSelectedIds = normalizeSkillAttachSelection(
      relaySkills,
      skillPickerSelectedIds
    );
  } catch (e) {
    const message = e instanceof Error ? e.message : "Failed to load skills from your computer.";
    showToast(
      /unknown relay command/i.test(message)
        ? "Update Muse Manager on your computer to use Transfer and Skills from mobile."
        : message,
      6500
    );
  } finally {
    skillPickerLoading = false;
    if (skillPickerOpen) patchSkillPicker();
  }
}

async function importSkillFileFromPicker(file: File): Promise<void> {
  if (!transport || skillPickerImporting) return;
  let content = "";
  try {
    content = await file.text();
  } catch {
    showToast("That skill file could not be read on this device.", 5000);
    return;
  }
  const validation = validateRelaySkillImport(file.name, content);
  if (!validation.ok) {
    showToast(validation.error, 5500);
    return;
  }
  skillPickerImporting = true;
  patchSkillPicker();
  try {
    const data = await transport.rpc<RelaySkillsData>(
      "relay.importSkill",
      { filename: file.name, content },
      60000
    );
    relaySkills = Array.isArray(data?.skills) ? data.skills : relaySkills;
    const imported = data?.skill;
    if (imported && imported.enabled) {
      const current = normalizeSkillAttachSelection(relaySkills, skillPickerSelectedIds);
      if (!current.includes(imported.id) && current.length < MAX_SKILL_ATTACH) {
        skillPickerSelectedIds = [...current, imported.id];
      } else {
        skillPickerSelectedIds = current;
      }
    } else {
      skillPickerSelectedIds = normalizeSkillAttachSelection(
        relaySkills,
        skillPickerSelectedIds
      );
    }
    showToast(
      imported?.name
        ? `Imported skill “${imported.name}” into your library on your computer.`
        : "Imported the skill file into your library on your computer.",
      5000
    );
  } catch (e) {
    showToast(e instanceof Error ? e.message : "Skill import failed.", 7000);
  } finally {
    skillPickerImporting = false;
    if (skillPickerOpen) patchSkillPicker();
  }
}

async function attachSelectedSkillsFromPicker(): Promise<void> {
  if (!transport || !openAccountId || skillAttachInFlight) return;
  const skillIds = normalizeSkillAttachSelection(relaySkills, skillPickerSelectedIds);
  if (skillIds.length === 0) {
    showToast("Select at least one enabled skill to attach.", 4500);
    return;
  }
  const accountId = openAccountId;
  skillAttachInFlight = true;
  skillPickerOpen = false;
  render(false);
  showToast("Attaching skill(s) to this chat on your computer…", 4500);
  try {
    const res = await transport.rpc<RelayAttachSkillsResult>(
      "relay.attachSkills",
      { accountId, skillIds },
      120000
    );
    const names = (res?.skillNames ?? []).filter(Boolean).join(", ");
    if (res?.method === "content") {
      showToast(
        `File attach unavailable — sent skill content into the chat instead${names ? `: ${names}` : ""}.`,
        6500
      );
    } else {
      showToast(
        `Attached skill file(s) to the chat${names ? `: ${names}` : ""}.`,
        6500
      );
    }
    window.setTimeout(() => {
      if (openAccountId === accountId) void fetchAccountChat(accountId, true);
    }, 900);
  } catch (e) {
    const message = e instanceof Error ? e.message : "Could not attach the selected skill(s).";
    showToast(
      /timed out/i.test(message)
        ? "Attaching skills timed out waiting for your computer; check the chat before retrying so skills are not sent twice."
        : message,
      8000
    );
  } finally {
    skillAttachInFlight = false;
    render(false);
  }
}

// ---- Muse Network (relay.networkList/Get/Save/Delete/Run/Plan/Control) ----

const NETWORK_POLL_INTERVAL_MS = 3000;
const NETWORK_PLANNING_MAX_MS = 15 * 60 * 1000;
let networkProjectFetchSeq = 0;
let networkListFetchSeq = 0;
let networkSkillsLoaded = false;

function cloneNetworkProject(project: NetworkProject): NetworkProject {
  return JSON.parse(JSON.stringify(project)) as NetworkProject;
}

function newNetworkId(): string {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return crypto.randomUUID();
    }
  } catch {
    // fall through
  }
  return `net-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function normalizeNetworkStatus(raw: unknown): NetworkProjectStatus {
  const s = String(raw || "draft");
  return (["draft", "ready", "running", "paused", "done", "failed", "cancelled"].includes(s)
    ? s
    : "draft") as NetworkProjectStatus;
}

function normalizeNetworkTaskStatus(raw: unknown): NetworkTaskStatus {
  const s = String(raw || "pending");
  return (["pending", "running", "done", "failed", "blocked"].includes(s)
    ? s
    : "pending") as NetworkTaskStatus;
}

function normalizeNetworkStringArray(raw: unknown): string[] {
  return Array.isArray(raw) ? raw.map((v) => String(v)).filter(Boolean) : [];
}

function normalizeNetworkProject(raw: unknown): NetworkProject | null {
  const p = (raw as { project?: unknown })?.project ?? raw;
  if (!p || typeof p !== "object") return null;
  const o = p as Record<string, unknown>;
  if (!o.id) return null;
  const members = Array.isArray(o.members) ? o.members : [];
  const tasks = Array.isArray(o.tasks) ? o.tasks : [];
  const activity = Array.isArray(o.activityLog) ? o.activityLog : [];
  return {
    id: String(o.id),
    name: String(o.name || ""),
    goal: String(o.goal || ""),
    status: normalizeNetworkStatus(o.status),
    members: members
      .filter((m) => m && typeof m === "object")
      .map((m) => {
        const mm = m as Record<string, unknown>;
        const role = String(mm.role || "worker");
        return {
          accountId: String(mm.accountId || ""),
          alias: String(mm.alias || ""),
          responsibility: String(mm.responsibility || ""),
          role: (["worker", "integrator", "coordinator"].includes(role)
            ? role
            : "worker") as NetworkMemberRole,
          skillIds: normalizeNetworkStringArray(mm.skillIds),
        };
      })
      .filter((m) => m.accountId),
    tasks: tasks
      .filter((t) => t && typeof t === "object")
      .map((t) => {
        const tt = t as Record<string, unknown>;
        return {
          id: String(tt.id || newNetworkId()),
          title: String(tt.title || ""),
          instructions: String(tt.instructions || ""),
          assigneeAccountId: String(tt.assigneeAccountId || ""),
          dependsOn: normalizeNetworkStringArray(tt.dependsOn),
          status: normalizeNetworkTaskStatus(tt.status),
          result: String(tt.result || ""),
          error: String(tt.error || ""),
          skillIds: normalizeNetworkStringArray(tt.skillIds),
        };
      }),
    finalResult: String(o.finalResult || ""),
    activityLog: activity
      .filter((a) => a && typeof a === "object")
      .map((a) => {
        const aa = a as Record<string, unknown>;
        return { atMs: Number(aa.atMs) || 0, message: String(aa.message || "") };
      })
      .filter((a) => a.message),
    createdAtMs: Number(o.createdAtMs) || 0,
    updatedAtMs: Number(o.updatedAtMs) || 0,
  };
}

function normalizeNetworkSummary(raw: unknown): NetworkProjectSummary | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  if (!o.id) return null;
  const counts: Record<string, number> = {};
  if (o.taskCounts && typeof o.taskCounts === "object") {
    for (const [k, v] of Object.entries(o.taskCounts as Record<string, unknown>)) {
      const n = Number(v);
      if (Number.isFinite(n)) counts[k] = n;
    }
  }
  return {
    id: String(o.id),
    name: String(o.name || ""),
    goal: String(o.goal || ""),
    status: normalizeNetworkStatus(o.status),
    memberCount: Number(o.memberCount) || 0,
    taskCounts: counts,
    updatedAtMs: Number(o.updatedAtMs) || 0,
  };
}

function isUnknownNetworkCommand(message: string): boolean {
  return /unknown relay command|unknown command|not implemented|unsupported.*command/i.test(message);
}

function networkErrorMessage(e: unknown, fallback: string): string {
  const message = e instanceof Error ? e.message : String(e || "");
  if (isUnknownNetworkCommand(message)) {
    return "Update Muse Manager on your computer to use Muse Network from mobile. Your desktop version does not support it yet.";
  }
  return message || fallback;
}

function toastNetworkError(e: unknown, fallback: string): void {
  showToast(networkErrorMessage(e, fallback), 7000);
}

function renderNetworkIfVisible(): void {
  if (viewMode === "network" || viewMode === "network_project") render(false);
}

function renderNetworkPreservingScroll(): void {
  const scroller = document.querySelector<HTMLElement>(".main-scroll");
  const top = scroller?.scrollTop ?? 0;
  render(false);
  const next = document.querySelector<HTMLElement>(".main-scroll");
  if (next && top > 0) next.scrollTop = top;
}

function applyNetworkProject(project: NetworkProject): void {
  const previous = networkProject;
  networkProject = project;
  const summary: NetworkProjectSummary = {
    id: project.id,
    name: project.name,
    goal: project.goal,
    status: project.status,
    memberCount: project.members.length,
    taskCounts: {
      total: project.tasks.length,
      pending: project.tasks.filter((t) => t.status === "pending").length,
      running: project.tasks.filter((t) => t.status === "running").length,
      done: project.tasks.filter((t) => t.status === "done").length,
      failed: project.tasks.filter((t) => t.status === "failed").length,
      blocked: project.tasks.filter((t) => t.status === "blocked").length,
    },
    updatedAtMs: project.updatedAtMs,
  };
  const idx = networkProjects.findIndex((p) => p.id === project.id);
  if (idx >= 0) networkProjects[idx] = summary;
  else networkProjects = [summary, ...networkProjects];
  if (
    previous &&
    previous.id === project.id &&
    previous.status === "running" &&
    (project.status === "done" || project.status === "failed" || project.status === "cancelled")
  ) {
    showToast(
      project.status === "done"
        ? `Muse Network project “${project.name}” is done. The final result is on the board.`
        : project.status === "failed"
          ? `Muse Network project “${project.name}” failed. Check the task board for errors and Retry.`
          : `Muse Network project “${project.name}” was cancelled.`,
      7000
    );
  }
  syncNetworkPolling();
}

function stopNetworkPolling(): void {
  if (networkPollTimer !== null) {
    window.clearInterval(networkPollTimer);
    networkPollTimer = null;
  }
  networkPollInFlight = false;
  networkPollFailures = 0;
}

function shouldPollNetwork(): boolean {
  return Boolean(
    viewMode === "network_project" &&
      networkProject &&
      (networkPlanning || networkProject.status === "running")
  );
}

function syncNetworkPolling(): void {
  if (!shouldPollNetwork()) {
    stopNetworkPolling();
    return;
  }
  if (networkPollTimer !== null) return;
  networkPollTimer = window.setInterval(() => {
    void pollNetworkProjectOnce();
  }, NETWORK_POLL_INTERVAL_MS);
}

async function pollNetworkProjectOnce(): Promise<void> {
  if (!transport || networkPollInFlight || document.hidden) return;
  const projectId = networkProject?.id;
  if (!projectId || viewMode !== "network_project") {
    stopNetworkPolling();
    return;
  }
  if (
    networkPlanning &&
    networkPlanningDeadlineMs &&
    Date.now() > networkPlanningDeadlineMs
  ) {
    networkPlanning = false;
    if (networkBusyAction === "plan") networkBusyAction = "";
    showToast(
      "Auto-plan is taking longer than expected; it may still be running on your computer. Refresh the project to check for proposed tasks.",
      8000
    );
    renderNetworkIfVisible();
    syncNetworkPolling();
    if (!shouldPollNetwork()) return;
  }
  networkPollInFlight = true;
  try {
    const data = await transport.rpc<unknown>(
      "relay.networkGet",
      { projectId },
      15000
    );
    networkPollFailures = 0;
    const project = normalizeNetworkProject(data);
    if (!project || project.id !== projectId || viewMode !== "network_project") return;
    applyNetworkProject(project);
    if (
      networkPlanning &&
      networkBusyAction !== "plan" &&
      (project.tasks.length > 0 ||
        project.status === "ready" ||
        project.status === "done" ||
        project.status === "failed" ||
        project.status === "cancelled")
    ) {
      // The plan RPC already returned but planning continued on the
      // desktop; proposed tasks (or a terminal/ready state) have landed.
      networkPlanning = false;
      showToast(
        "Auto-plan is ready. Review and edit the proposed tasks, then tap Run.",
        6500
      );
      syncNetworkPolling();
    }
    // Do not yank an open sheet (e.g. Reassign) out from under the user;
    // the fresh project is already stored and shows when the sheet closes.
    if (!isNetworkSheetOpen()) renderNetworkPreservingScroll();
    syncNetworkPolling();
  } catch (e) {
    const message = e instanceof Error ? e.message : "";
    if (isUnknownNetworkCommand(message)) {
      networkPlanning = false;
      stopNetworkPolling();
      toastNetworkError(e, "Muse Network is unavailable.");
      return;
    }
    // Tolerate transient failures: keep polling, warn once after a few.
    networkPollFailures += 1;
    if (networkPollFailures === 3) {
      showToast(
        "Lost contact with your computer while checking Muse Network; the project keeps running there and this page will keep checking.",
        6000
      );
    }
  } finally {
    networkPollInFlight = false;
  }
}

async function loadNetworkSkills(force = false): Promise<void> {
  if (!transport || networkSkillsLoading) return;
  if (networkSkillsLoaded && !force) return;
  networkSkillsLoading = true;
  try {
    const data = await transport.rpc<RelaySkillsData>("relay.listSkills", {}, 20000);
    relaySkills = Array.isArray(data?.skills) ? data.skills : relaySkills;
    networkSkillsLoaded = true;
  } catch {
    // Skill names fall back to ids; the picker surfaces its own error on open.
  } finally {
    networkSkillsLoading = false;
  }
}

async function fetchNetworkList(showError = true): Promise<void> {
  if (!transport) return;
  const seq = ++networkListFetchSeq;
  networkListLoading = true;
  if (viewMode === "network") render(false);
  try {
    const data = await transport.rpc<{ projects?: unknown[] }>(
      "relay.networkList",
      {},
      20000
    );
    if (seq !== networkListFetchSeq) return;
    networkProjects = (Array.isArray(data?.projects) ? data.projects : [])
      .map(normalizeNetworkSummary)
      .filter((p): p is NetworkProjectSummary => Boolean(p))
      .sort((a, b) => b.updatedAtMs - a.updatedAtMs);
    networkListLoaded = true;
    networkListError = "";
  } catch (e) {
    if (seq !== networkListFetchSeq) return;
    networkListLoaded = true;
    networkListError = networkErrorMessage(e, "Failed to load Muse Network projects.");
    if (showError) showToast(networkListError, 7000);
  } finally {
    if (seq === networkListFetchSeq) {
      networkListLoading = false;
      if (viewMode === "network") render(false);
    }
  }
}

async function fetchNetworkProject(projectId: string, showError = true): Promise<void> {
  if (!transport) return;
  const seq = ++networkProjectFetchSeq;
  networkProjectLoading = true;
  if (viewMode === "network_project" && !networkProject) render(false);
  try {
    const data = await transport.rpc<unknown>(
      "relay.networkGet",
      { projectId },
      20000
    );
    if (seq !== networkProjectFetchSeq) return;
    const project = normalizeNetworkProject(data);
    if (!project) throw new Error("Your computer returned an unreadable Muse Network project.");
    applyNetworkProject(project);
    void loadNetworkSkills(false).then(() => {
      if (viewMode === "network_project" && !isNetworkSheetOpen()) {
        renderNetworkPreservingScroll();
      }
    });
  } catch (e) {
    if (seq !== networkProjectFetchSeq) return;
    if (showError) toastNetworkError(e, "Failed to load the Muse Network project.");
  } finally {
    if (seq === networkProjectFetchSeq) {
      networkProjectLoading = false;
      renderNetworkIfVisible();
      syncNetworkPolling();
    }
  }
}

function openNetworkProject(projectId: string): void {
  switcherOpen = false;
  threadsDrawerOpen = false;
  transferPickerOpen = false;
  skillPickerOpen = false;
  if (networkProject?.id !== projectId) {
    networkProject = null;
    networkPlanning = false;
    stopNetworkPolling();
  }
  networkProjectDraft = null;
  networkTaskDraft = null;
  networkReassignTaskId = "";
  networkSkillTarget = null;
  viewMode = "network_project";
  render(false);
  syncNetworkPolling();
  void fetchNetworkProject(projectId, true);
}

function backToNetworkList(): void {
  stopNetworkPolling();
  networkProjectDraft = null;
  networkTaskDraft = null;
  networkReassignTaskId = "";
  networkSkillTarget = null;
  viewMode = "network";
  render(false);
  void fetchNetworkList(false);
}

function closeNetworkSheets(): void {
  networkProjectDraft = null;
  networkTaskDraft = null;
  networkReassignTaskId = "";
  networkSkillTarget = null;
}

function openNewNetworkProject(): void {
  const now = Date.now();
  networkProjectDraft = {
    id: newNetworkId(),
    name: "",
    goal: "",
    status: "draft",
    members: [],
    tasks: [],
    finalResult: "",
    activityLog: [],
    createdAtMs: now,
    updatedAtMs: now,
  };
  void loadNetworkSkills(false);
  render(false);
}

function openEditNetworkProject(): void {
  if (!networkProject) return;
  networkProjectDraft = cloneNetworkProject(networkProject);
  void loadNetworkSkills(false);
  render(false);
}

function syncNetworkProjectDraftFromDom(): void {
  const draft = networkProjectDraft;
  if (!draft) return;
  const nameEl = document.getElementById("network-project-name") as HTMLInputElement | null;
  if (nameEl) draft.name = nameEl.value;
  const goalEl = document.getElementById("network-project-goal") as HTMLTextAreaElement | null;
  if (goalEl) draft.goal = goalEl.value;
  document
    .querySelectorAll<HTMLInputElement>("[data-network-member-responsibility]")
    .forEach((input) => {
      const member = draft.members.find(
        (m) => m.accountId === input.dataset.networkMemberResponsibility
      );
      if (member) member.responsibility = input.value;
    });
  document
    .querySelectorAll<HTMLSelectElement>("[data-network-member-role]")
    .forEach((select) => {
      const member = draft.members.find(
        (m) => m.accountId === select.dataset.networkMemberRole
      );
      if (member) member.role = select.value as NetworkMemberRole;
    });
}

async function saveNetworkProjectDraft(): Promise<void> {
  if (!transport || !networkProjectDraft || networkBusyAction) return;
  syncNetworkProjectDraftFromDom();
  const draft = cloneNetworkProject(networkProjectDraft);
  draft.name = draft.name.trim();
  draft.goal = draft.goal.trim();
  if (!draft.name) {
    showToast("Give the project a name first.", 4500);
    return;
  }
  if (!draft.goal) {
    showToast("Describe the project goal so the team knows what to deliver.", 4500);
    return;
  }
  if (draft.members.length === 0) {
    showToast("Pick at least one signed-in account for the team.", 4500);
    return;
  }
  draft.members = draft.members.map((m) => ({
    ...m,
    alias: snapshot?.accounts.find((a) => a.id === m.accountId)?.alias || m.alias,
    responsibility: m.responsibility.trim(),
  }));
  const memberIds = new Set(draft.members.map((m) => m.accountId));
  draft.tasks = draft.tasks.map((t) => ({
    ...t,
    assigneeAccountId: memberIds.has(t.assigneeAccountId) ? t.assigneeAccountId : "",
  }));
  draft.updatedAtMs = Date.now();
  networkBusyAction = "save";
  render(false);
  try {
    const data = await transport.rpc<unknown>(
      "relay.networkSave",
      { project: draft },
      30000
    );
    const saved = normalizeNetworkProject(data) || draft;
    networkProjectDraft = null;
    applyNetworkProject(saved);
    viewMode = "network_project";
    showToast(`Saved Muse Network project “${saved.name}”.`, 4500);
    render(false);
    syncNetworkPolling();
    void fetchNetworkList(false);
  } catch (e) {
    toastNetworkError(e, "Failed to save the Muse Network project.");
    renderNetworkIfVisible();
  } finally {
    if (networkBusyAction === "save") networkBusyAction = "";
    renderNetworkIfVisible();
  }
}

async function saveNetworkProjectUpdate(
  updated: NetworkProject,
  successToast: string
): Promise<boolean> {
  if (!transport || networkBusyAction) return false;
  updated.updatedAtMs = Date.now();
  networkBusyAction = "save";
  renderNetworkIfVisible();
  try {
    const data = await transport.rpc<unknown>(
      "relay.networkSave",
      { project: updated },
      30000
    );
    const saved = normalizeNetworkProject(data) || updated;
    applyNetworkProject(saved);
    if (successToast) showToast(successToast, 4500);
    return true;
  } catch (e) {
    toastNetworkError(e, "Failed to save the Muse Network project.");
    return false;
  } finally {
    if (networkBusyAction === "save") networkBusyAction = "";
    renderNetworkIfVisible();
    syncNetworkPolling();
  }
}

function openNewNetworkTask(): void {
  if (!networkProject) return;
  networkTaskDraft = {
    id: newNetworkId(),
    title: "",
    instructions: "",
    assigneeAccountId: networkProject.members[0]?.accountId || "",
    dependsOn: [],
    status: "pending",
    result: "",
    error: "",
    skillIds: [],
  };
  void loadNetworkSkills(false);
  render(false);
}

function openEditNetworkTask(taskId: string): void {
  const task = networkProject?.tasks.find((t) => t.id === taskId);
  if (!task) return;
  networkTaskDraft = JSON.parse(JSON.stringify(task)) as NetworkTask;
  void loadNetworkSkills(false);
  render(false);
}

function syncNetworkTaskDraftFromDom(): void {
  const draft = networkTaskDraft;
  if (!draft) return;
  const titleEl = document.getElementById("network-task-title") as HTMLInputElement | null;
  if (titleEl) draft.title = titleEl.value;
  const instructionsEl = document.getElementById(
    "network-task-instructions"
  ) as HTMLTextAreaElement | null;
  if (instructionsEl) draft.instructions = instructionsEl.value;
  const assigneeEl = document.getElementById(
    "network-task-assignee"
  ) as HTMLSelectElement | null;
  if (assigneeEl) draft.assigneeAccountId = assigneeEl.value;
  const depBoxes = document.querySelectorAll<HTMLInputElement>("[data-network-task-dep]");
  if (depBoxes.length > 0) {
    draft.dependsOn = Array.from(depBoxes)
      .filter((box) => box.checked)
      .map((box) => box.dataset.networkTaskDep || "")
      .filter(Boolean);
  }
}

async function saveNetworkTaskDraft(): Promise<void> {
  if (!networkProject || !networkTaskDraft) return;
  syncNetworkTaskDraftFromDom();
  const task: NetworkTask = {
    ...networkTaskDraft,
    title: networkTaskDraft.title.trim(),
    instructions: networkTaskDraft.instructions.trim(),
    dependsOn: networkTaskDraft.dependsOn.filter((id) => id !== networkTaskDraft?.id),
  };
  if (!task.title) {
    showToast("Give the task a title first.", 4500);
    return;
  }
  const updated = cloneNetworkProject(networkProject);
  const idx = updated.tasks.findIndex((t) => t.id === task.id);
  if (idx >= 0) updated.tasks[idx] = task;
  else updated.tasks.push(task);
  const ok = await saveNetworkProjectUpdate(
    updated,
    idx >= 0 ? `Saved task “${task.title}”.` : `Added task “${task.title}”.`
  );
  if (ok) {
    networkTaskDraft = null;
    renderNetworkIfVisible();
  }
}

async function deleteNetworkTask(taskId: string): Promise<void> {
  if (!networkProject || networkBusyAction) return;
  const task = networkProject.tasks.find((t) => t.id === taskId);
  if (!task) return;
  if (!window.confirm(`Delete task “${task.title || "Untitled task"}”?`)) return;
  const updated = cloneNetworkProject(networkProject);
  updated.tasks = updated.tasks
    .filter((t) => t.id !== taskId)
    .map((t) => ({ ...t, dependsOn: t.dependsOn.filter((id) => id !== taskId) }));
  await saveNetworkProjectUpdate(updated, `Deleted task “${task.title || "Untitled task"}”.`);
}

async function autoPlanNetworkProject(): Promise<void> {
  if (!transport || !networkProject || networkBusyAction || networkPlanning) return;
  const project = networkProject;
  if (
    project.tasks.length > 0 &&
    !window.confirm(
      "Auto-plan will ask the coordinator/integrator on your computer to propose tasks from the goal and member responsibilities. Existing tasks may be replaced. Continue?"
    )
  ) {
    return;
  }
  networkPlanning = true;
  networkPlanningStartedAtMs = Date.now();
  networkPlanningDeadlineMs = networkPlanningStartedAtMs + NETWORK_PLANNING_MAX_MS;
  networkBusyAction = "plan";
  renderNetworkIfVisible();
  syncNetworkPolling();
  showToast("Auto-planning on your computer… proposed tasks will appear on the board.", 5000);
  try {
    const data = await transport.rpc<unknown>(
      "relay.networkPlan",
      { projectId: project.id },
      180000
    );
    if (networkBusyAction === "plan") networkBusyAction = "";
    const planned = normalizeNetworkProject(data);
    if (planned) applyNetworkProject(planned);
    if (planned && planned.tasks.length === 0 && planned.status !== "failed") {
      // Desktop accepted the plan but has not proposed tasks yet; keep
      // polling the board for a couple of minutes (poll handler toasts
      // when tasks land, deadline handler stops it otherwise).
      networkPlanning = true;
      networkPlanningDeadlineMs = Date.now() + 120000;
      showToast(
        "Auto-planning on your computer… proposed tasks will appear on the board.",
        6000
      );
    } else {
      networkPlanning = false;
      showToast(
        "Auto-plan is ready. Review and edit the proposed tasks, then tap Run.",
        6500
      );
    }
    renderNetworkIfVisible();
  } catch (e) {
    const message = e instanceof Error ? e.message : "";
    if (/timed out|timeout|aborted/i.test(message) && !isUnknownNetworkCommand(message)) {
      // Planning may still be running on the desktop; keep polling the board.
      if (networkBusyAction === "plan") networkBusyAction = "";
      showToast(
        "Auto-plan is taking a while; it may still be running on your computer. This board will keep checking for proposed tasks.",
        8000
      );
      renderNetworkIfVisible();
      syncNetworkPolling();
      return;
    }
    networkPlanning = false;
    if (networkBusyAction === "plan") networkBusyAction = "";
    toastNetworkError(e, "Auto-plan failed on your computer.");
    renderNetworkIfVisible();
  } finally {
    syncNetworkPolling();
  }
}

async function runNetworkProject(): Promise<void> {
  if (!transport || !networkProject || networkBusyAction || networkPlanning) return;
  const projectId = networkProject.id;
  networkBusyAction = "run";
  renderNetworkIfVisible();
  try {
    const data = await transport.rpc<unknown>(
      "relay.networkRun",
      { projectId },
      60000
    );
    const project = normalizeNetworkProject(data);
    if (project) applyNetworkProject(project);
    showToast("Muse Network project is running on your computer.", 5000);
    if (project && project.status !== "running") {
      // Desktop may flip to running asynchronously; recheck once so the
      // 3s board polling starts without a manual refresh.
      window.setTimeout(() => {
        if (viewMode === "network_project" && networkProject?.id === projectId) {
          void fetchNetworkProject(projectId, false);
        }
      }, 3000);
    }
  } catch (e) {
    const message = e instanceof Error ? e.message : "";
    if (/timed out|timeout|aborted/i.test(message) && !isUnknownNetworkCommand(message)) {
      showToast(
        "Starting the run timed out waiting for your computer; checking the board for its status.",
        7000
      );
      void fetchNetworkProject(projectId, false);
    } else {
      toastNetworkError(e, "Failed to run the Muse Network project.");
    }
  } finally {
    if (networkBusyAction === "run") networkBusyAction = "";
    renderNetworkIfVisible();
    syncNetworkPolling();
  }
}

async function controlNetworkProject(
  action: "pause" | "resume" | "cancel" | "retryTask" | "reassignTask",
  taskId?: string,
  accountId?: string
): Promise<void> {
  if (!transport || !networkProject || networkBusyAction) return;
  const projectId = networkProject.id;
  if (
    action === "cancel" &&
    !window.confirm("Cancel this Muse Network run? Tasks that already finished keep their results.")
  ) {
    return;
  }
  networkBusyAction = action;
  renderNetworkIfVisible();
  try {
    const params: Record<string, unknown> = { projectId, action };
    if (taskId) params.taskId = taskId;
    if (accountId) params.accountId = accountId;
    const data = await transport.rpc<unknown>("relay.networkControl", params, 60000);
    const project = normalizeNetworkProject(data);
    if (project) applyNetworkProject(project);
    if (action === "reassignTask") networkReassignTaskId = "";
    showToast(
      action === "pause"
        ? "Project paused."
        : action === "resume"
          ? "Project resumed on your computer."
          : action === "cancel"
            ? "Project run cancelled."
            : action === "retryTask"
              ? "Retrying the task on your computer."
              : "Task reassigned.",
      4500
    );
  } catch (e) {
    toastNetworkError(e, "That Muse Network action failed on your computer.");
  } finally {
    if (networkBusyAction === action) networkBusyAction = "";
    renderNetworkIfVisible();
    syncNetworkPolling();
  }
}

async function deleteNetworkProject(): Promise<void> {
  if (!transport || !networkProject || networkBusyAction) return;
  const project = networkProject;
  if (
    !window.confirm(
      `Delete Muse Network project “${project.name || "Untitled project"}”? This cannot be undone.`
    )
  ) {
    return;
  }
  networkBusyAction = "delete";
  renderNetworkIfVisible();
  try {
    await transport.rpc("relay.networkDelete", { projectId: project.id }, 30000);
    stopNetworkPolling();
    networkPlanning = false;
    networkProjects = networkProjects.filter((p) => p.id !== project.id);
    networkProject = null;
    closeNetworkSheets();
    viewMode = "network";
    showToast(`Deleted Muse Network project “${project.name}”.`, 4500);
    render(false);
    void fetchNetworkList(false);
  } catch (e) {
    toastNetworkError(e, "Failed to delete the Muse Network project.");
    renderNetworkIfVisible();
  } finally {
    if (networkBusyAction === "delete") networkBusyAction = "";
    renderNetworkIfVisible();
  }
}

function patchNetworkSkillPicker(): void {
  const list = document.getElementById("network-skill-list");
  if (list) list.innerHTML = networkSkillPickerListHtml();
  const count = document.getElementById("network-skill-count");
  if (count) count.textContent = `${networkSkillSelectedIds.length} selected`;
  bindNetworkSkillCheckboxes();
}

function bindNetworkSkillCheckboxes(): void {
  document
    .querySelectorAll<HTMLInputElement>("[data-network-skill-id]")
    .forEach((box) => {
      box.addEventListener("change", () => {
        const id = box.dataset.networkSkillId;
        if (!id) return;
        networkSkillSelectedIds = box.checked
          ? Array.from(new Set([...networkSkillSelectedIds, id]))
          : networkSkillSelectedIds.filter((v) => v !== id);
        patchNetworkSkillPicker();
      });
    });
}

async function openNetworkSkillPicker(
  target: { kind: "member" | "task"; accountId?: string },
  selectedIds: string[]
): Promise<void> {
  networkSkillTarget = target;
  networkSkillSelectedIds = [...selectedIds];
  networkSkillQuery = "";
  render(false);
  networkSkillsLoading = true;
  patchNetworkSkillPicker();
  try {
    if (!transport) return;
    const data = await transport.rpc<RelaySkillsData>("relay.listSkills", {}, 20000);
    relaySkills = Array.isArray(data?.skills) ? data.skills : relaySkills;
    networkSkillsLoaded = true;
  } catch (e) {
    toastNetworkError(e, "Failed to load skills from your computer.");
  } finally {
    networkSkillsLoading = false;
    if (networkSkillTarget) patchNetworkSkillPicker();
  }
}

function applyNetworkSkillPicker(): void {
  const target = networkSkillTarget;
  if (!target) return;
  if (target.kind === "task" && networkTaskDraft) {
    networkTaskDraft.skillIds = [...networkSkillSelectedIds];
  } else if (target.kind === "member" && networkProjectDraft && target.accountId) {
    const member = networkProjectDraft.members.find(
      (m) => m.accountId === target.accountId
    );
    if (member) member.skillIds = [...networkSkillSelectedIds];
  }
  networkSkillTarget = null;
  render(false);
}

function bindNetworkEvents(): void {
  bindOpsEvents();
  document.getElementById("btn-network-new")?.addEventListener("click", openNewNetworkProject);
  document
    .getElementById("btn-network-new-empty")
    ?.addEventListener("click", openNewNetworkProject);
  document.getElementById("btn-network-refresh")?.addEventListener("click", () => {
    void fetchNetworkList(true);
  });
  document.getElementById("btn-network-retry-list")?.addEventListener("click", () => {
    void fetchNetworkList(true);
  });
  document.querySelectorAll<HTMLElement>("[data-open-network-project]").forEach((card) => {
    card.addEventListener("click", () => {
      const id = card.dataset.openNetworkProject;
      if (id) openNetworkProject(id);
    });
  });
  document.getElementById("btn-back-network")?.addEventListener("click", backToNetworkList);
  document
    .getElementById("btn-network-refresh-project")
    ?.addEventListener("click", () => {
      if (networkProject) void fetchNetworkProject(networkProject.id, true);
    });
  document
    .getElementById("btn-network-edit-project")
    ?.addEventListener("click", openEditNetworkProject);
  document.getElementById("btn-network-plan")?.addEventListener("click", () => {
    void autoPlanNetworkProject();
  });
  document.getElementById("btn-network-run")?.addEventListener("click", () => {
    void runNetworkProject();
  });
  document.getElementById("btn-network-pause")?.addEventListener("click", () => {
    void controlNetworkProject("pause");
  });
  document.getElementById("btn-network-resume")?.addEventListener("click", () => {
    void controlNetworkProject("resume");
  });
  document.getElementById("btn-network-cancel")?.addEventListener("click", () => {
    void controlNetworkProject("cancel");
  });
  document.getElementById("btn-network-delete-project")?.addEventListener("click", () => {
    void deleteNetworkProject();
  });
  document
    .getElementById("btn-network-add-task")
    ?.addEventListener("click", openNewNetworkTask);
  document.querySelectorAll<HTMLElement>("[data-network-edit-task]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.networkEditTask;
      if (id) openEditNetworkTask(id);
    });
  });
  document.querySelectorAll<HTMLElement>("[data-network-delete-task]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.networkDeleteTask;
      if (id) void deleteNetworkTask(id);
    });
  });
  document.querySelectorAll<HTMLElement>("[data-network-retry-task]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.networkRetryTask;
      if (id) void controlNetworkProject("retryTask", id);
    });
  });
  document.querySelectorAll<HTMLElement>("[data-network-reassign-task]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.networkReassignTask;
      if (!id) return;
      networkReassignTaskId = id;
      render(false);
    });
  });
  document.querySelectorAll<HTMLElement>("[data-network-reassign-to]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const accountId = btn.dataset.networkReassignTo;
      if (accountId && networkReassignTaskId) {
        void controlNetworkProject("reassignTask", networkReassignTaskId, accountId);
      }
    });
  });
  const closeReassign = () => {
    networkReassignTaskId = "";
    render(false);
  };
  document
    .getElementById("network-reassign-backdrop")
    ?.addEventListener("click", closeReassign);
  document
    .getElementById("btn-close-network-reassign")
    ?.addEventListener("click", closeReassign);
  document
    .getElementById("btn-cancel-network-reassign")
    ?.addEventListener("click", closeReassign);

  // Project editor sheet
  const closeProjectEditor = () => {
    if (networkBusyAction === "save") return;
    networkProjectDraft = null;
    render(false);
  };
  document
    .getElementById("network-editor-backdrop")
    ?.addEventListener("click", closeProjectEditor);
  document
    .getElementById("btn-close-network-editor")
    ?.addEventListener("click", closeProjectEditor);
  document
    .getElementById("btn-cancel-network-editor")
    ?.addEventListener("click", closeProjectEditor);
  document.getElementById("btn-save-network-project")?.addEventListener("click", () => {
    void saveNetworkProjectDraft();
  });
  document.getElementById("network-project-name")?.addEventListener("input", (ev) => {
    if (networkProjectDraft) {
      networkProjectDraft.name = (ev.target as HTMLInputElement).value;
    }
  });
  document.getElementById("network-project-goal")?.addEventListener("input", (ev) => {
    if (networkProjectDraft) {
      networkProjectDraft.goal = (ev.target as HTMLTextAreaElement).value;
    }
  });
  document
    .querySelectorAll<HTMLInputElement>("[data-network-member-toggle]")
    .forEach((box) => {
      box.addEventListener("change", () => {
        const draft = networkProjectDraft;
        const accountId = box.dataset.networkMemberToggle;
        if (!draft || !accountId) return;
        syncNetworkProjectDraftFromDom();
        if (box.checked) {
          if (!draft.members.some((m) => m.accountId === accountId)) {
            draft.members.push({
              accountId,
              alias: box.dataset.networkMemberAlias || accountId,
              responsibility: "",
              role: draft.members.length === 0 ? "coordinator" : "worker",
              skillIds: [],
            });
          }
        } else {
          draft.members = draft.members.filter((m) => m.accountId !== accountId);
        }
        render(false);
      });
    });
  document
    .querySelectorAll<HTMLInputElement>("[data-network-member-responsibility]")
    .forEach((input) => {
      input.addEventListener("input", () => syncNetworkProjectDraftFromDom());
    });
  document
    .querySelectorAll<HTMLSelectElement>("[data-network-member-role]")
    .forEach((select) => {
      select.addEventListener("change", () => syncNetworkProjectDraftFromDom());
    });
  document.querySelectorAll<HTMLElement>("[data-network-member-skills]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const accountId = btn.dataset.networkMemberSkills;
      if (!accountId || !networkProjectDraft) return;
      syncNetworkProjectDraftFromDom();
      const member = networkProjectDraft.members.find((m) => m.accountId === accountId);
      void openNetworkSkillPicker(
        { kind: "member", accountId },
        member?.skillIds ?? []
      );
    });
  });

  // Task editor sheet
  const closeTaskEditor = () => {
    if (networkBusyAction === "save") return;
    networkTaskDraft = null;
    render(false);
  };
  document
    .getElementById("network-task-backdrop")
    ?.addEventListener("click", closeTaskEditor);
  document
    .getElementById("btn-close-network-task")
    ?.addEventListener("click", closeTaskEditor);
  document
    .getElementById("btn-cancel-network-task")
    ?.addEventListener("click", closeTaskEditor);
  document.getElementById("btn-save-network-task")?.addEventListener("click", () => {
    void saveNetworkTaskDraft();
  });
  document.getElementById("network-task-title")?.addEventListener("input", (ev) => {
    if (networkTaskDraft) networkTaskDraft.title = (ev.target as HTMLInputElement).value;
  });
  document
    .getElementById("network-task-instructions")
    ?.addEventListener("input", (ev) => {
      if (networkTaskDraft) {
        networkTaskDraft.instructions = (ev.target as HTMLTextAreaElement).value;
      }
    });
  document.getElementById("network-task-assignee")?.addEventListener("change", () => {
    syncNetworkTaskDraftFromDom();
  });
  document
    .querySelectorAll<HTMLInputElement>("[data-network-task-dep]")
    .forEach((box) => {
      box.addEventListener("change", () => syncNetworkTaskDraftFromDom());
    });
  document.getElementById("btn-network-task-skills")?.addEventListener("click", () => {
    if (!networkTaskDraft) return;
    syncNetworkTaskDraftFromDom();
    void openNetworkSkillPicker({ kind: "task" }, networkTaskDraft.skillIds);
  });

  // Network skill picker sheet (reuses relay.listSkills + skill list patterns)
  const closeSkillPicker = () => {
    networkSkillTarget = null;
    render(false);
  };
  document
    .getElementById("network-skill-backdrop")
    ?.addEventListener("click", closeSkillPicker);
  document
    .getElementById("btn-close-network-skills")
    ?.addEventListener("click", closeSkillPicker);
  document
    .getElementById("btn-cancel-network-skills")
    ?.addEventListener("click", closeSkillPicker);
  document
    .getElementById("btn-apply-network-skills")
    ?.addEventListener("click", applyNetworkSkillPicker);
  document.getElementById("network-skill-search")?.addEventListener("input", (ev) => {
    networkSkillQuery = (ev.target as HTMLInputElement).value;
    patchNetworkSkillPicker();
  });
  bindNetworkSkillCheckboxes();
}


function bindEvents(): void {
  bindNetworkEvents();
  bindChatStreamButtons();
  document.getElementById("btn-pair-submit")?.addEventListener("click", () => {
    const raw = (document.getElementById("pair-url-input") as HTMLTextAreaElement | null)?.value || "";
    const parsed = parsePairingInput(raw, window.location.origin);
    if (!parsed) {
      if (/^wss?:\/\//i.test(raw.trim()) || raw.includes(".workers.dev")) {
        showToast("This is a bare relay URL; go back to your computer, click Copy Public Pairing Link (includes room and key), then paste it", 4000);
      } else {
        showToast("Could not recognize the pairing link; click Copy Pairing Link on your computer and paste the full link", 3200);
      }
      return;
    }
    saveConnection(parsed);
    void initConnection(parsed);
    showToast("Paired successfully; connecting to your computer…");
  });

  document.querySelectorAll<HTMLElement>("[data-open-switcher]").forEach((btn) => {
    btn.addEventListener("click", () => {
      threadsDrawerOpen = false;
      switcherOpen = !switcherOpen;
      render(false);
    });
  });
  document.getElementById("btn-open-threads")?.addEventListener("click", () => {
    switcherOpen = false;
    threadsDrawerOpen = !threadsDrawerOpen;
    render(false);
    if (threadsDrawerOpen && openAccountId) {
      void fetchThreads(openAccountId, false);
    }
  });
  document.getElementById("threads-backdrop")?.addEventListener("click", () => {
    threadsDrawerOpen = false;
    render(false);
  });
  document.getElementById("btn-close-threads")?.addEventListener("click", () => {
    threadsDrawerOpen = false;
    render(false);
  });
  document.getElementById("btn-drawer-refresh-threads")?.addEventListener("click", () => {
    if (openAccountId) void fetchThreads(openAccountId, false);
  });
  document.getElementById("btn-open-relay-settings")?.addEventListener("click", () => {
    navigateTab("relay_settings");
  });
  document.getElementById("btn-back-from-relay")?.addEventListener("click", () => {
    navigateTab("account_chat");
  });
  document.getElementById("btn-drawer-new-chat")?.addEventListener("click", async (ev) => {
    if (!openAccountId || !transport) return;
    const newSideLabel = (ev.currentTarget as HTMLElement | null)?.dataset.newSideLabel || "";
    threadsDrawerOpen = false;
    try {
      if (newSideLabel) {
        await selectThreadNow("", newSideLabel);
        showToast("New side chat started");
      } else {
        await transport.rpc("relay.newChat", { accountId: openAccountId });
        chatCache.delete(openAccountId);
        optimisticUserMsg.delete(openAccountId);
        lastRenderedChatFp = "";
        showToast("New chat started");
        render(true);
        window.setTimeout(() => openAccountId && void fetchAccountChat(openAccountId, true), 1200);
      }
    } catch (e) {
      showToast(e instanceof Error ? e.message : "Failed to start new chat");
    }
  });
  document.querySelectorAll<HTMLElement>("[data-select-thread-idx]").forEach((btn) => {
    btn.addEventListener("click", () => {
      void selectThreadNow(btn.dataset.threadHref || "", btn.dataset.threadLabel || "");
    });
  });
  document.querySelectorAll<HTMLElement>("[data-open-muse-nav-label]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!openAccountId) return;
      const href = btn.dataset.openMuseNavHref || "";
      const label = btn.dataset.openMuseNavLabel || "";
      threadsDrawerOpen = false;
      if (/spaces/i.test(href + " " + label)) {
        navigateTab("spaces");
      } else if (/settings/i.test(href + " " + label)) {
        navigateTab("account_settings");
      } else {
        viewMode = "spaces";
        render(false);
        await fetchSectionView(openAccountId, "openItem", false, { url: href, clickLabel: label, targetBucket: "spaces" });
      }
    });
  });
  document.getElementById("btn-drawer-go-main")?.addEventListener("click", () => {
    void selectThreadNow("https://muse.ai/", "Main Chat");
  });
  document.getElementById("btn-drawer-go-spaces")?.addEventListener("click", () => navigateTab("spaces"));
  document.getElementById("btn-drawer-go-acc-settings")?.addEventListener("click", () => navigateTab("account_settings"));

  document.querySelectorAll<HTMLElement>("[data-nav-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const tab = btn.dataset.navTab as ViewMode | undefined;
      if (tab) navigateTab(tab);
    });
  });

  document.getElementById("btn-refresh-spaces")?.addEventListener("click", () => {
    if (openAccountId) void fetchSpacesList(openAccountId, false);
  });
  document.getElementById("btn-spaces-reload")?.addEventListener("click", () => {
    if (openAccountId) void fetchSpacesList(openAccountId, false);
  });
  document.getElementById("btn-spaces-live-current")?.addEventListener("click", () => {
    void openSpaceNow("", "");
  });
  document.getElementById("btn-new-space")?.addEventListener("click", (ev) => {
    const lbl = (ev.currentTarget as HTMLElement | null)?.dataset.newSpaceLabel || "New Space";
    void openSpaceNow("", lbl);
  });
  document.getElementById("btn-back-spaces-list")?.addEventListener("click", () => {
    resetSpaceUiState();
    render(false);
  });
  document.getElementById("btn-refresh-space-detail")?.addEventListener("click", () => {
    if (activeSpaceDetail) {
      void interactSpaceNow("refresh");
    }
  });
  document.getElementById("btn-refresh-space-empty")?.addEventListener("click", () => {
    if (activeSpaceDetail) {
      void openSpaceNow(activeSpaceDetail.url || "", activeSpaceDetail.title || "");
    }
  });
  document.getElementById("btn-toggle-space-view")?.addEventListener("click", () => {
    if (!activeSpaceDetail) return;
    if (spaceViewMode === "snapshot") {
      spaceViewMode = "native";
      render(false);
    } else {
      spaceViewMode = "snapshot";
      if (!activeSpaceDetail.snapshotDataUrl) {
        void interactSpaceNow("snapshot", { wantSnapshot: true });
      } else {
        render(false);
      }
    }
  });
  document.getElementById("btn-mirror-back")?.addEventListener("click", () => {
    if (openAccountId) void runMobileMirror(openAccountId, "back");
  });
  document.getElementById("btn-mirror-refresh")?.addEventListener("click", () => {
    if (openAccountId) void runMobileMirror(openAccountId, "reload");
  });
  const mirrorStage = document.getElementById("mobile-mirror-stage");
  if (mirrorStage) {
    let touchStartX = 0;
    let touchStartY = 0;
    let touchActive = false;
    let lastTouchAt = 0;
    const calcRel = (clientX: number, clientY: number) => {
      const img = document.getElementById("mobile-mirror-img");
      const rect = (img || mirrorStage).getBoundingClientRect();
      if (rect.width < 20 || rect.height < 20) return null;
      return {
        rx: Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)),
        ry: Math.max(0, Math.min(1, (clientY - rect.top) / rect.height)),
        rect,
      };
    };
    const showRipple = (clientX: number, clientY: number) => {
      const sRect = mirrorStage.getBoundingClientRect();
      const dot = document.createElement("span");
      dot.className = "space-tap-dot";
      dot.style.left = `${clientX - sRect.left}px`;
      dot.style.top = `${clientY - sRect.top}px`;
      mirrorStage.appendChild(dot);
      window.setTimeout(() => dot.remove(), 420);
    };
    mirrorStage.addEventListener(
      "touchstart",
      (ev) => {
        if (ev.touches.length !== 1) return;
        touchActive = true;
        touchStartX = ev.touches[0].clientX;
        touchStartY = ev.touches[0].clientY;
        const img = document.getElementById("mobile-mirror-img");
        if (img) img.style.transition = "none";
      },
      { passive: true }
    );
    mirrorStage.addEventListener(
      "touchmove",
      (ev) => {
        if (!touchActive || ev.touches.length !== 1) return;
        ev.preventDefault();
        const dy = ev.touches[0].clientY - touchStartY;
        const dx = ev.touches[0].clientX - touchStartX;
        if (Math.abs(dy) > 8 && Math.abs(dy) >= Math.abs(dx)) {
          const img = document.getElementById("mobile-mirror-img");
          if (img) {
            const shift = Math.max(-68, Math.min(68, Math.round(dy * 0.35)));
            img.style.transform = `translateY(${shift}px)`;
          }
        }
      },
      { passive: false }
    );
    mirrorStage.addEventListener("touchend", (ev) => {
      if (!touchActive || !openAccountId) return;
      touchActive = false;
      lastTouchAt = Date.now();
      const img = document.getElementById("mobile-mirror-img");
      const t = ev.changedTouches[0];
      if (!t) {
        if (img) {
          img.style.transition = "transform 160ms ease";
          img.style.transform = "";
        }
        return;
      }
      const dx = t.clientX - touchStartX;
      const dy = t.clientY - touchStartY;
      const rel = calcRel(t.clientX, t.clientY);
      if (!rel) {
        if (img) {
          img.style.transition = "transform 160ms ease";
          img.style.transform = "";
        }
        return;
      }
      if (Math.abs(dy) >= 20 && Math.abs(dy) >= Math.abs(dx)) {
        const scrollDelta = Math.round(-dy * 1.8);
        if (img) {
          img.style.transition = "transform 180ms ease";
          img.style.transform = "";
        }
        void runMobileMirror(openAccountId, "scroll", { rx: rel.rx, ry: rel.ry, deltaY: scrollDelta });
      } else {
        if (img) {
          img.style.transition = "transform 120ms ease";
          img.style.transform = "";
        }
        if (Math.hypot(dx, dy) < 18) {
          showRipple(t.clientX, t.clientY);
          void runMobileMirror(openAccountId, "tap", { rx: rel.rx, ry: rel.ry });
        }
      }
    });
    mirrorStage.addEventListener("click", (ev) => {
      if (Date.now() - lastTouchAt < 500 || !openAccountId) return;
      const rel = calcRel(ev.clientX, ev.clientY);
      if (!rel) return;
      showRipple(ev.clientX, ev.clientY);
      void runMobileMirror(openAccountId, "tap", { rx: rel.rx, ry: rel.ry });
    });
    let wheelTimer: number | null = null;
    let wheelAccum = 0;
    mirrorStage.addEventListener(
      "wheel",
      (ev) => {
        ev.preventDefault();
        if (!openAccountId) return;
        wheelAccum += ev.deltaY;
        const rel = calcRel(ev.clientX, ev.clientY) || { rx: 0.5, ry: 0.5 };
        if (wheelTimer) window.clearTimeout(wheelTimer);
        wheelTimer = window.setTimeout(() => {
          const dy = Math.round(wheelAccum);
          wheelAccum = 0;
          if (openAccountId && Math.abs(dy) >= 10) {
            void runMobileMirror(openAccountId, "scroll", { rx: rel.rx, ry: rel.ry, deltaY: dy });
          }
        }, 120);
      },
      { passive: false }
    );
  }
  const liveSpaceFrame = document.getElementById("space-live-iframe") as HTMLIFrameElement | null;
  if (liveSpaceFrame && activeSpaceDetail && activeSpaceDetail.spaceHtml) {
    liveSpaceFrame.srcdoc = buildSpaceSrcDoc(activeSpaceDetail);
  }
  document.getElementById("btn-space-snap-refresh")?.addEventListener("click", () => {
    void interactSpaceNow("snapshot", { wantSnapshot: true });
  });
  document.getElementById("btn-space-scroll-up")?.addEventListener("click", () => {
    void interactSpaceNow("scroll", { deltaY: -440, wantSnapshot: true });
  });
  document.getElementById("btn-space-scroll-down")?.addEventListener("click", () => {
    void interactSpaceNow("scroll", { deltaY: 440, wantSnapshot: true });
  });
  document.getElementById("space-mirror-stage")?.addEventListener("click", (ev) => {
    if (spaceInteracting) return;
    const stage = ev.currentTarget as HTMLElement | null;
    const img = document.getElementById("space-mirror-img");
    if (!stage || !img) return;
    const rect = img.getBoundingClientRect();
    if (rect.width < 20 || rect.height < 20) return;
    const rx = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
    const ry = Math.max(0, Math.min(1, (ev.clientY - rect.top) / rect.height));
    const dot = document.createElement("span");
    dot.className = "space-tap-dot";
    dot.style.left = `${rx * 100}%`;
    dot.style.top = `${ry * 100}%`;
    stage.appendChild(dot);
    window.setTimeout(() => dot.remove(), 480);
    void interactSpaceNow("tap", { rx, ry, wantSnapshot: true });
  });
  document.getElementById("btn-space-open-chat")?.addEventListener("click", () => {
    viewMode = "account_chat";
    lastRenderedChatFp = "";
    render(true);
    if (openAccountId) void fetchAccountChat(openAccountId, true);
  });
  document.getElementById("btn-spaces-focus-desktop")?.addEventListener("click", async () => {
    if (!openAccountId || !transport) return;
    try {
      await transport.rpc("relay.navigateSection", { accountId: openAccountId, section: "focusDesktop" });
      showToast("Brought this account to the foreground on your computer");
    } catch (e) {
      showToast(e instanceof Error ? e.message : "Failed to bring account to foreground on computer");
    }
  });
  document.querySelectorAll<HTMLElement>("[data-open-space-label]").forEach((btn) => {
    btn.addEventListener("click", () => {
      void openSpaceNow(btn.dataset.openSpaceHref || "", btn.dataset.openSpaceLabel || "");
    });
  });
  document.querySelectorAll<HTMLElement>("[data-space-action]").forEach((btn) => {
    btn.addEventListener("click", () => {
      void openSpaceNow("", btn.dataset.spaceAction || "");
    });
  });
  document.getElementById("btn-set-refresh-quota")?.addEventListener("click", async () => {
    showToast("Syncing quota for all accounts…", 1400);
    try { await transport?.rpc("relay.refreshQuota", {}); } catch { /* ignore */ }
    lastRenderedSnapFp = "";
    await fetchSnapshot(false);
    render(false);
  });
  document.getElementById("btn-set-reload-web")?.addEventListener("click", async () => {
    if (!openAccountId || !transport) return;
    showToast("Refreshing this account's Muse page…", 1500);
    try {
      await transport.rpc("relay.navigateSection", { accountId: openAccountId, section: "reload" });
      showToast("Page refreshed");
    } catch (e) {
      showToast(e instanceof Error ? e.message : "Failed to refresh page");
    }
  });
  document.getElementById("btn-set-open-muse-settings")?.addEventListener("click", () => {
    if (!openAccountId) return;
    showToast("Syncing this account's Muse web settings…", 1500);
    void fetchSectionView(openAccountId, "settings", false, { targetBucket: "settings" });
  });
  document.getElementById("btn-set-focus-desktop")?.addEventListener("click", async () => {
    if (!openAccountId || !transport) return;
    try {
      await transport.rpc("relay.navigateSection", { accountId: openAccountId, section: "focusDesktop" });
      showToast("Brought this account to the foreground on your computer");
    } catch (e) {
      showToast(e instanceof Error ? e.message : "Failed to bring account to foreground on computer");
    }
  });
  document.getElementById("btn-set-go-chat")?.addEventListener("click", () => navigateTab("account_chat"));
  document.querySelectorAll<HTMLElement>("[data-open-settings-label]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!openAccountId) return;
      const href = btn.dataset.openSettingsHref || "";
      const label = btn.dataset.openSettingsLabel || "";
      showToast(`Syncing "${label}"…`, 1400);
      await fetchSectionView(openAccountId, "openItem", false, { url: href, clickLabel: label, targetBucket: "settings" });
    });
  });
  document.getElementById("switcher-backdrop")?.addEventListener("click", () => {
    switcherOpen = false;
    render(false);
  });
  document.getElementById("btn-close-sheet")?.addEventListener("click", () => {
    switcherOpen = false;
    render(false);
  });
  document.querySelectorAll<HTMLElement>("[data-switch-account]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.switchAccount;
      if (id) switchToAccount(id);
    });
  });
  document.getElementById("btn-sw-refresh")?.addEventListener("click", async () => {
    showToast("Syncing status for all accounts…", 1200);
    try {
      await transport?.rpc("relay.refreshQuota", {});
    } catch {
      // ignore
    }
    lastRenderedSnapFp = "";
    await fetchSnapshot(false);
    render(false);
  });
  document.getElementById("btn-sw-best")?.addEventListener("click", async () => {
    if (!transport) return;
    switcherOpen = false;
    render(false);
    try {
      const res = await transport.rpc<{ accountId: string; alias?: string }>("relay.switchBest", { handoff: false });
      if (res?.accountId) {
        showToast(`Switched to best-quota account: ${res.alias || ""}`);
        switchToAccount(res.accountId);
      }
    } catch (e) {
      showToast(e instanceof Error ? e.message : "Failed to switch");
      render(false);
    }
  });
  document.getElementById("btn-sw-acc-settings")?.addEventListener("click", () => navigateTab("account_settings"));
  document.getElementById("btn-sw-relay-conn")?.addEventListener("click", () => navigateTab("relay_settings"));

  document.getElementById("btn-refresh-snapshot")?.addEventListener("click", async () => {
    showToast("Syncing computer status…", 1200);
    lastRenderedSnapFp = "";
    await fetchSnapshot(false);
    render(false);
  });

  document.querySelectorAll<HTMLElement>("[data-open-group]").forEach((card) => {
    card.addEventListener("click", () => {
      const id = card.dataset.openGroup;
      if (!id) return;
      openGroupId = id;
      viewMode = "group_chat";
      lastRenderedGroupFp = "";
      render(true);
      void fetchGroupDetail(id, false);
    });
  });

  document.getElementById("btn-back-groups")?.addEventListener("click", () => {
    openGroupId = null;
    viewMode = "groups";
    render(false);
    void fetchSnapshot(true);
  });

  document.getElementById("btn-refresh-chat")?.addEventListener("click", () => {
    if (openAccountId) {
      lastRenderedChatFp = "";
      void fetchAccountChat(openAccountId, false);
    }
  });

  document.getElementById("btn-refresh-group")?.addEventListener("click", () => {
    if (openGroupId) {
      lastRenderedGroupFp = "";
      void fetchGroupDetail(openGroupId, false);
    }
  });

  document.getElementById("btn-new-chat")?.addEventListener("click", async () => {
    if (!openAccountId || !transport) return;
    try {
      await transport.rpc("relay.newChat", { accountId: openAccountId });
      chatCache.delete(openAccountId);
      optimisticUserMsg.delete(openAccountId);
      lastRenderedChatFp = "";
      showToast("New chat started");
      render(true);
      window.setTimeout(() => openAccountId && void fetchAccountChat(openAccountId, true), 1200);
    } catch (e) {
      showToast(e instanceof Error ? e.message : "Failed to start new chat");
    }
  });

  document.getElementById("btn-handoff-chat")?.addEventListener("click", async () => {
    if (!openAccountId || !transport) return;
    showToast("Extracting context and switching to best-quota account…");
    try {
      const res = await transport.rpc<{ accountId: string; alias?: string }>("relay.switchBest", {
        currentAccountId: openAccountId,
        handoff: true,
      });
      if (res?.accountId) {
        showToast(`Handoff switched to  ${res.alias || "Best-Quota Account"}`);
        switchToAccount(res.accountId);
      }
    } catch (e) {
      showToast(e instanceof Error ? e.message : "Cross-account handoff failed");
    }
  });

  document.getElementById("btn-transfer-chat")?.addEventListener("click", () => {
    void openTransferPicker();
  });
  document.getElementById("transfer-picker-backdrop")?.addEventListener("click", () => {
    transferPickerOpen = false;
    render(false);
  });
  document.getElementById("btn-close-transfer-picker")?.addEventListener("click", () => {
    transferPickerOpen = false;
    render(false);
  });
  document.getElementById("btn-cancel-transfer-picker")?.addEventListener("click", () => {
    transferPickerOpen = false;
    render(false);
  });
  document.querySelectorAll<HTMLElement>("[data-transfer-target]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const targetId = btn.dataset.transferTarget;
      if (targetId) void startTransferToAccount(targetId);
    });
  });
  document.getElementById("btn-dismiss-transfer-banner")?.addEventListener("click", () => {
    if (transferJob) transferBannerDismissedForId = transferJob.transferId;
    patchTransferBanner();
  });

  document.getElementById("btn-open-skill-picker")?.addEventListener("click", () => {
    void openSkillPicker();
  });
  document.getElementById("skill-picker-backdrop")?.addEventListener("click", () => {
    skillPickerOpen = false;
    render(false);
  });
  document.getElementById("btn-close-skill-picker")?.addEventListener("click", () => {
    skillPickerOpen = false;
    render(false);
  });
  document.getElementById("btn-cancel-skill-picker")?.addEventListener("click", () => {
    skillPickerOpen = false;
    render(false);
  });
  document.getElementById("skill-picker-search")?.addEventListener("input", (ev) => {
    skillPickerQuery = (ev.target as HTMLInputElement).value;
    patchSkillPicker();
  });
  bindSkillPickerCheckboxes();
  document.getElementById("btn-import-skill")?.addEventListener("click", () => {
    (document.getElementById("skill-import-input") as HTMLInputElement | null)?.click();
  });
  document.getElementById("skill-import-input")?.addEventListener("change", (ev) => {
    const inp = ev.target as HTMLInputElement;
    const file = inp.files?.[0];
    inp.value = "";
    if (file) void importSkillFileFromPicker(file);
  });
  document.getElementById("btn-attach-skills")?.addEventListener("click", () => {
    void attachSelectedSkillsFromPicker();
  });

  document.getElementById("btn-approve-pending")?.addEventListener("click", () => void approvePendingNow("allow"));
  document.getElementById("btn-deny-pending")?.addEventListener("click", () => void approvePendingNow("deny"));
  document.getElementById("btn-stop-generation")?.addEventListener("click", () => void stopGenerationNow());
  document.getElementById("btn-voice-chat")?.addEventListener("click", (e) => {
    toggleVoiceDictation("chat-input", e.currentTarget as HTMLButtonElement);
  });
  document.getElementById("btn-voice-group")?.addEventListener("click", (e) => {
    toggleVoiceDictation("group-input", e.currentTarget as HTMLButtonElement);
  });
  const msgScrollEl = document.getElementById("chat-messages-scroll");
  if (msgScrollEl) {
    bindChatImageLightbox(msgScrollEl);
    bindChatRichInteractions(msgScrollEl);
  }
  document.getElementById("btn-close-lightbox")?.addEventListener("click", () => {
    lightboxImageSrc = null;
    render(false);
  });
  document.getElementById("img-lightbox")?.addEventListener("click", (ev) => {
    if (ev.target === ev.currentTarget) {
      lightboxImageSrc = null;
      render(false);
    }
  });
  document.getElementById("btn-pick-photo")?.addEventListener("click", () => {
    (document.getElementById("chat-photo-input") as HTMLInputElement | null)?.click();
  });
  document.getElementById("chat-photo-input")?.addEventListener("change", async (ev) => {
    const inp = ev.target as HTMLInputElement;
    const files = Array.from(inp.files || []).slice(0, 2);
    inp.value = "";
    for (const f of files) {
      if (pendingPhotos.length >= 2) break;
      const compressed = await compressPhotoFile(f);
      if (compressed) pendingPhotos.push(compressed);
    }
    render(false);
  });
  document.querySelectorAll<HTMLElement>("[data-remove-photo]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const idx = Number(btn.dataset.removePhoto);
      if (Number.isInteger(idx) && idx >= 0 && idx < pendingPhotos.length) {
        pendingPhotos.splice(idx, 1);
        render(false);
      }
    });
  });

  document.getElementById("btn-toggle-prompts")?.addEventListener("click", () => {
    quickPromptsOpen = !quickPromptsOpen;
    render(false);
  });

  document.querySelectorAll<HTMLElement>("[data-quick-prompt]").forEach((chip) => {
    chip.addEventListener("click", () => {
      const input = document.getElementById("chat-input") as HTMLTextAreaElement | null;
      if (!input) return;
      input.value = chip.dataset.quickPrompt || "";
      autoResizeTextarea(input);
      quickPromptsOpen = false;
      render(false);
      const next = document.getElementById("chat-input") as HTMLTextAreaElement | null;
      if (next) {
        next.value = chip.dataset.quickPrompt || "";
        autoResizeTextarea(next);
        next.focus();
      }
    });
  });

  document.querySelectorAll<HTMLElement>("[data-mention]").forEach((chip) => {
    chip.addEventListener("click", () => {
      const input = document.getElementById("group-input") as HTMLTextAreaElement | null;
      if (!input) return;
      const m = chip.dataset.mention || "";
      input.value = input.value ? `${input.value.trimEnd()} ${m}` : m;
      autoResizeTextarea(input);
      input.focus();
    });
  });

  const chatInput = document.getElementById("chat-input") as HTMLTextAreaElement | null;
  chatInput?.addEventListener("input", () => autoResizeTextarea(chatInput));
  const groupInput = document.getElementById("group-input") as HTMLTextAreaElement | null;
  groupInput?.addEventListener("input", () => autoResizeTextarea(groupInput));
  const appEl = document.getElementById("app");
  const setKb = (open: boolean) => { appEl?.classList.toggle("kb-open", open); };
  chatInput?.addEventListener("focus", () => setKb(true));
  chatInput?.addEventListener("blur", () => window.setTimeout(() => setKb(false), 120));
  groupInput?.addEventListener("focus", () => setKb(true));
  groupInput?.addEventListener("blur", () => window.setTimeout(() => setKb(false), 120));

  const sendChatNow = async () => {
    stopVoiceDictation();
    const input = document.getElementById("chat-input") as HTMLTextAreaElement | null;
    if (!input || !openAccountId || !transport || sending) return;
    const text = input.value.trim();
    const atts = pendingPhotos.slice(0, 2);
    if (!text && atts.length === 0) return;
    const targetId = openAccountId;
    sending = true;
    input.value = "";
    pendingPhotos = [];
    autoResizeTextarea(input);
    optimisticUserMsg.set(targetId, { text: text || "[Image]", atMs: Date.now() });
    render(true);
    const sendBtn = document.getElementById("btn-send-chat") as HTMLButtonElement | null;
    if (sendBtn) sendBtn.disabled = true;
    try {
      await transport.rpc(
        "relay.sendChat",
        atts.length > 0 ? { accountId: targetId, text, attachments: atts } : { accountId: targetId, text },
        35000
      );
      window.setTimeout(() => openAccountId === targetId && void fetchAccountChat(targetId, true), 900);
    } catch (e) {
      showToast(e instanceof Error ? e.message : "Failed to send");
    } finally {
      sending = false;
      const btn = document.getElementById("btn-send-chat") as HTMLButtonElement | null;
      if (btn) btn.disabled = false;
    }
  };

  document.getElementById("btn-send-chat")?.addEventListener("click", () => void sendChatNow());
  chatInput?.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" && !ev.shiftKey && !ev.isComposing) {
      ev.preventDefault();
      void sendChatNow();
    }
  });

  const sendGroupNow = async () => {
    stopVoiceDictation();
    const input = document.getElementById("group-input") as HTMLTextAreaElement | null;
    if (!input || !openGroupId || !transport || sending) return;
    const text = input.value.trim();
    if (!text) return;
    const gid = openGroupId;
    sending = true;
    input.value = "";
    autoResizeTextarea(input);
    const sendBtn = document.getElementById("btn-send-group") as HTMLButtonElement | null;
    if (sendBtn) sendBtn.disabled = true;
    try {
      await transport.rpc("relay.sendGroup", { groupId: gid, text }, 35000);
      await fetchGroupDetail(gid, true);
    } catch (e) {
      showToast(e instanceof Error ? e.message : "Failed to send group message");
    } finally {
      sending = false;
      const btn = document.getElementById("btn-send-group") as HTMLButtonElement | null;
      if (btn) btn.disabled = false;
    }
  };

  document.getElementById("btn-send-group")?.addEventListener("click", () => void sendGroupNow());
  groupInput?.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" && !ev.shiftKey && !ev.isComposing) {
      ev.preventDefault();
      void sendGroupNow();
    }
  });


  document.getElementById("btn-copy-pair-url")?.addEventListener("click", async () => {
    if (!transport) return;
    const url = buildPairingShareUrl(transport.config);
    try {
      await navigator.clipboard.writeText(url);
      showToast("Full pairing link copied; open it directly in Safari");
    } catch {
      showToast("Just copy the link from the browser address bar", 2800);
    }
  });

  document.getElementById("btn-reconnect")?.addEventListener("click", () => {
    if (transport) {
      void initConnection(transport.config);
      showToast("Reconnecting…");
    }
  });

  document.getElementById("btn-unpair")?.addEventListener("click", () => {
    transport?.destroy();
    transport = null;
    snapshot = null;
    chatCache.clear();
    threadsCache.clear();
    spacesListCache.clear();
    resetSpaceUiState();
    sectionCache.clear();
    groupCache.clear();
    openAccountId = null;
    openGroupId = null;
    switcherOpen = false;
    threadsDrawerOpen = false;
    transferPickerOpen = false;
    skillPickerOpen = false;
    stopTransferPolling();
    transferJob = null;
    relaySkills = [];
    skillPickerSelectedIds = [];
    pendingPhotos = [];
    lightboxImageSrc = null;
    clearConnection();
    showToast("Unpaired");
    render(false);
  });
}

window.addEventListener("message", (ev) => {
  const liveFrame = document.getElementById("space-live-iframe") as HTMLIFrameElement | null;
  if (!liveFrame || !liveFrame.contentWindow || ev.source !== liveFrame.contentWindow) return;
  const data = ev.data as { type?: string; nonce?: string; actId?: string; label?: string } | null;
  if (!data || data.type !== "__muse_phone_space_act__") return;
  if (!spaceBridgeNonce || data.nonce !== spaceBridgeNonce) return;
  if (viewMode !== "spaces" || !activeSpaceDetail || spaceInteracting) return;
  void interactSpaceNow("clickAct", {
    actId: typeof data.actId === "string" ? data.actId : "",
    label: typeof data.label === "string" ? data.label : "",
    wantSnapshot: false,
  });
});

if ("serviceWorker" in navigator && window.location.protocol !== "file:") {
  let swReloaded = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (swReloaded) return;
    swReloaded = true;
    window.location.reload();
  });
  window.addEventListener("load", () => {
    navigator.serviceWorker
      .register("./sw.js", { updateViaCache: "none" })
      .then((reg) => {
        void reg.update().catch(() => {});
        document.addEventListener("visibilitychange", () => {
          if (!document.hidden) void reg.update().catch(() => {});
        });
      })
      .catch(() => {});
  });
}


const fromHash = consumeUrlPairing();
const saved = fromHash || loadSavedConnection();
if (saved) {
  void initConnection(saved);
} else {
  render(false);
}
