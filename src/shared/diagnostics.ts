import type { AccountPageError, ManagerSnapshot, MuseAccountRecord } from "./types.js";

export interface RedactedProxyShape {
  configured: boolean;
  protocol: string | null;
  host: string | null;
  port: string | null;
  hasAuth: boolean;
  hasFrontChain: boolean;
  frontProtocol: string | null;
  frontHost: string | null;
}

export interface ProxyCheckCacheEntry {
  proxyKey: string;
  ok: boolean;
  exitIp?: string | null;
  exitCountry?: string | null;
  latencyMs?: number | null;
  checkedAtMs: number;
}

export interface DiagnosticsErrorEntry {
  atMs: number;
  source: string;
  message: string;
}

export interface DisplayMetricsInput {
  userAgent?: string;
  platform?: string;
  devicePixelRatio?: number;
  viewportWidth?: number;
  viewportHeight?: number;
  rootFontSizePx?: number;
  language?: string;
}

export const PROXY_CHECK_STALE_MS = 4 * 60 * 60 * 1000;

export function redactSensitiveText(input: string): string {
  return String(input || "")
    .replace(/([a-z][a-z0-9+.-]*:\/\/)([^/\s@:?#]+(?::[^/\s@#]*)?)@/gi, "$1***@")
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{6,}/gi, "$1 ***")
    .replace(/([?&](?:token|key|secret|password|pass|auth|pair|cookie|session)=)[^&\s#]+/gi, "$1***");
}

function parseSingleProxyEndpoint(raw: string): {
  protocol: string | null;
  host: string | null;
  port: string | null;
  hasAuth: boolean;
  frontRaw: string | null;
} {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { protocol: null, host: null, port: null, hasAuth: false, frontRaw: null };
  }
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  try {
    const u = new URL(withScheme);
    const frontRaw = u.searchParams.get("front");
    return {
      protocol: u.protocol.replace(/:$/, "").toLowerCase(),
      host: u.hostname || null,
      port: u.port || null,
      hasAuth: Boolean(u.username || u.password),
      frontRaw: frontRaw ? frontRaw.trim() : null,
    };
  } catch {
    return {
      protocol: null,
      host: "(unparseable)",
      port: null,
      hasAuth: trimmed.includes("@"),
      frontRaw: /[?&]front=/i.test(trimmed) ? "(present)" : null,
    };
  }
}

export function describeProxyShape(rawProxy: string | null | undefined): RedactedProxyShape {
  const trimmed = String(rawProxy || "").trim();
  if (!trimmed) {
    return {
      configured: false,
      protocol: null,
      host: null,
      port: null,
      hasAuth: false,
      hasFrontChain: false,
      frontProtocol: null,
      frontHost: null,
    };
  }
  const main = parseSingleProxyEndpoint(trimmed);
  let hasFrontChain = false;
  let frontProtocol: string | null = null;
  let frontHost: string | null = null;
  if (main.frontRaw) {
    hasFrontChain = true;
    if (main.frontRaw !== "(present)") {
      const front = parseSingleProxyEndpoint(main.frontRaw);
      frontProtocol = front.protocol;
      frontHost = front.host;
    }
  }
  return {
    configured: true,
    protocol: main.protocol,
    host: main.host,
    port: main.port,
    hasAuth: main.hasAuth,
    hasFrontChain,
    frontProtocol,
    frontHost,
  };
}

export type AccountLoginStage = "ready" | "proxy_error" | "page_error" | "loading" | "awaiting_login";

export function inferAccountLoginStage(params: {
  authState: string;
  errorMessage?: string | null;
  proxyCheckOk?: boolean | null;
  hasProxy?: boolean;
  isWarm?: boolean;
}): AccountLoginStage {
  const err = (params.errorMessage || "").trim();
  const isProxyErrMsg =
    /(?:proxy|socks|tunnel|timed?\s*out|econnrefused|enotfound|err_proxy|err_tunnel|err_connection|err_name_not_resolved|tls|ssl|cert)/i.test(err);
  if (isProxyErrMsg || (params.authState !== "authenticated" && params.hasProxy && params.proxyCheckOk === false)) {
    return "proxy_error";
  }
  if (err) return "page_error";
  if (params.authState === "authenticated") return "ready";
  if (params.isWarm === false) return "loading";
  return "awaiting_login";
}

export function buildRedactedDiagnostics(params: {
  snapshot: ManagerSnapshot | null;
  display: DisplayMetricsInput;
  recentErrors: DiagnosticsErrorEntry[];
  nowMs?: number;
}) {
  const now = params.nowMs ?? Date.now();
  const snap = params.snapshot;
  const st = snap?.settings;
  const rootPx = params.display.rootFontSizePx && params.display.rootFontSizePx > 0 ? params.display.rootFontSizePx : 16;
  const textScalePercent = Math.round((rootPx / 16) * 100);

  const errByAcc = new Map((snap?.accountErrors || []).map((e: AccountPageError) => [e.accountId, e.message]));
  const warmSet = new Set(snap?.warmAccountIds || []);
  const accounts = (snap?.accounts || []).map((acc, idx) => ({
    index: idx + 1,
    authState: acc.authState,
    loginStage: inferAccountLoginStage({
      authState: acc.authState,
      errorMessage: errByAcc.get(acc.id),
      hasProxy: Boolean(acc.proxyUrl && acc.proxyUrl.trim()),
      isWarm: warmSet.has(acc.id),
    }),
    pinned: Boolean(acc.pinned),
    timezone: acc.timezone || "system",
    quotaUsedPercent: acc.quotaDetail?.planUsedPercent ?? acc.quotaPercent ?? null,
    extraUsedPercent: acc.quotaDetail?.extraUsedPercent ?? null,
    hasLastSync: Boolean(acc.lastSyncedAtMs),
    proxy: describeProxyShape(acc.proxyUrl),
  }));

  const accountErrors = (snap?.accountErrors || []).map((e: AccountPageError) => ({
    accountIndex: (snap?.accounts || []).findIndex((a) => a.id === e.accountId) + 1,
    message: redactSensitiveText(e.message),
  }));

  const runtimeErrors = (params.recentErrors || []).slice(-20).map((e) => ({
    at: new Date(e.atMs).toISOString(),
    source: e.source,
    message: redactSensitiveText(e.message),
  }));

  return {
    schema: "muse-switcher-diagnostics-v1",
    generatedAt: new Date(now).toISOString(),
    appVersion: snap?.updateState?.currentVersion || "unknown",
    display: {
      platform: params.display.platform || "unknown",
      devicePixelRatio: params.display.devicePixelRatio ?? 1,
      viewport:
        params.display.viewportWidth && params.display.viewportHeight
          ? `${params.display.viewportWidth}x${params.display.viewportHeight}`
          : "unknown",
      rootFontSizePx: Math.round(rootPx * 10) / 10,
      textScalePercent,
      language: params.display.language || "en-US",
    },
    settings: st
      ? {
          theme: st.theme,
          downloadDirConfigured: Boolean(st.downloadDir && st.downloadDir.trim()),
          sameProxyWarmLimit: st.isolateSameProxyKeepAlive ? 1 : (st.sameProxyWarmLimit ?? 2),
          pauseBackgroundConnections: st.pauseBackgroundConnections !== false,
          desktopNotifications: st.desktopNotifications !== false,
          silentSyncIntervalMins: st.silentSyncIntervalMins,
          autoApprove: st.autoApprove,
          webdavConfigured: Boolean(st.webdav?.url && st.webdav.url.trim()),
          relayEnabled: Boolean(st.relay?.enabled),
          relayMode: st.relay?.relayUrl?.trim() ? "remote" : "lan",
        }
      : null,
    counts: {
      accounts: accounts.length,
      warmAccounts: snap?.warmAccountIds?.length ?? 0,
      groupChats: snap?.groupChats?.length ?? 0,
      skills: snap?.skills?.length ?? 0,
      plugins: snap?.plugins?.length ?? 0,
    },
    accounts,
    accountErrors,
    runtimeErrors,
  };
}

export function formatDurationCompact(ms: number): string {
  const totalMins = Math.max(1, Math.round(ms / 60_000));
  const days = Math.floor(totalMins / (24 * 60));
  const hours = Math.floor((totalMins % (24 * 60)) / 60);
  const mins = totalMins % 60;
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${mins}m`;
}

export function extractResetCountdownMs(subtext: string | null | undefined, nowMs: number): number | null {
  const text = String(subtext || "").trim();
  if (!text) return null;

  // Already contains a relative duration like "Resets in 3h 20m", "2d 4h left", or "5 hours"
  if (/\b(in|left|remain|reset)/i.test(text)) {
    let d = 0;
    let h = 0;
    let m = 0;
    for (const tok of text.matchAll(/\b(\d+)\s*(d(?:ays?)?|h(?:ours?|rs?)?|m(?:ins?|inutes?)?)\b/gi)) {
      const val = Number(tok[1] || 0);
      const unit = (tok[2] || "").toLowerCase();
      if (unit.startsWith("d")) d += val;
      else if (unit.startsWith("h")) h += val;
      else if (unit.startsWith("m")) m += val;
    }
    const ms = ((d * 24 + h) * 60 + m) * 60_000;
    if (ms > 0) return ms;
  }
  // ISO or YYYY-MM-DD HH:MM
  const isoMatch = text.match(/(\d{4}-\d{2}-\d{2}[T\s]\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:?\d{2})?)/);
  if (isoMatch) {
    const parsed = Date.parse(isoMatch[1].replace(" ", "T"));
    if (Number.isFinite(parsed) && parsed > nowMs) return parsed - nowMs;
  }

  // Month Day, HH:MM AM/PM (e.g. "Dec 20, 2:00 PM" or "Dec 20 at 14:00")
  const mdMatch = text.match(/([A-Z][a-z]{2,8}\s+\d{1,2}(?:,\s*\d{4})?(?:[,\s]+(?:at\s+)?\d{1,2}:\d{2}(?:\s*[AP]M)?)?)/i);
  if (mdMatch) {
    const raw = mdMatch[1].replace(/\s+at\s+/i, " ");
    const nowYear = new Date(nowMs).getFullYear();
    const candidate = /\d{4}/.test(raw) ? raw : `${raw} ${nowYear}`;
    const parsed = Date.parse(candidate);
    if (Number.isFinite(parsed) && parsed > nowMs) return parsed - nowMs;
  }

  // Time-only like "14:00" or "2:30 PM" (assume today or tomorrow)
  const timeMatch = text.match(/\b(\d{1,2}):(\d{2})(?:\s*([AP]M))?\b/i);
  if (timeMatch) {
    let hh = Number(timeMatch[1]);
    const mm = Number(timeMatch[2]);
    const ampm = timeMatch[3]?.toUpperCase();
    if (ampm === "PM" && hh < 12) hh += 12;
    if (ampm === "AM" && hh === 12) hh = 0;
    if (hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59) {
      const target = new Date(nowMs);
      target.setHours(hh, mm, 0, 0);
      if (target.getTime() <= nowMs) target.setDate(target.getDate() + 1);
      return target.getTime() - nowMs;
    }
  }

  return null;
}

export function buildQuotaHoverTooltip(
  acc: MuseAccountRecord,
  nowMs: number = Date.now()
): string {
  const lines: string[] = [];
  const d = acc.quotaDetail;
  if (d) {
    const pct = typeof d.planUsedPercent === "number" ? Math.max(0, Math.min(100, Math.round(d.planUsedPercent))) : null;
    const rem = pct !== null ? 100 - pct : null;
    const planLabel = d.planLabel || "Base Quota";
    const planValue = d.planValue;
    const planSummary =
      pct !== null
        ? `${planLabel}: ${pct}% used (${rem}% left)${planValue ? ` · ${planValue}` : ""}`
        : `${planLabel}: ${planValue || "-"}`;
    lines.push(planSummary);

    if (d.planSubtext) {
      const countdownMs = extractResetCountdownMs(d.planSubtext, nowMs);
      if (countdownMs !== null && !/\b(in\s+\d+)/i.test(d.planSubtext)) {
        const cd = formatDurationCompact(countdownMs);
        lines.push(`Reset: ${d.planSubtext} (in ${cd})`);
      } else {
        lines.push(`Reset: ${d.planSubtext}`);
      }
    }

    if (d.extraLabel) {
      const extraLabel = d.extraLabel;
      const extraValue = d.extraValue;
      const ePct = typeof d.extraUsedPercent === "number" ? Math.max(0, Math.min(100, Math.round(d.extraUsedPercent))) : null;
      const eRem = ePct !== null ? 100 - ePct : null;
      lines.push(
        ePct !== null
          ? `${extraLabel}: ${ePct}% used (${eRem}% left)${extraValue ? ` · ${extraValue}` : ""}`
          : `${extraLabel}: ${extraValue || "-"}`
      );
      if (d.extraSubtext) {
        lines.push(`Extra note: ${d.extraSubtext}`);
      }
    }
  } else if (acc.quotaText) {
    lines.push(`Quota: ${acc.quotaText}`);
  }

  if (acc.lastSyncedAtMs && acc.lastSyncedAtMs > 0) {
    const ageMs = Math.max(0, nowMs - acc.lastSyncedAtMs);
    const ageLabel =
      ageMs < 60_000 ? "just now" : `${formatDurationCompact(ageMs)} ago`;
    lines.push(`Updated: ${ageLabel}`);
  }

  return lines.join("\n");
}

export function formatProxyCheckBadge(
  entry: ProxyCheckCacheEntry,
  nowMs: number = Date.now()
): { label: string; title: string; stale: boolean } {
  const ageMs = Math.max(0, nowMs - entry.checkedAtMs);
  const stale = ageMs >= PROXY_CHECK_STALE_MS;
  const ageStr =
    ageMs < 60_000 ? "just now" : `${formatDurationCompact(ageMs)} ago`;
  const ipPart = entry.exitIp
    ? `${entry.exitIp}${entry.exitCountry ? ` ${entry.exitCountry}` : ""}`
    : entry.ok
      ? "OK"
      : "Failed";
  const label = `${ipPart} · ${ageStr}`;
  const timeFormatted = new Date(entry.checkedAtMs).toLocaleString("en-US");
  const latStr = typeof entry.latencyMs === "number" ? ` · ${entry.latencyMs}ms` : "";
  const staleNote = stale ? "\n(Measured >4h ago — re-test to refresh)" : "";
  const title = `Last proxy test: ${ipPart}${latStr}\nMeasured at: ${timeFormatted}${staleNote}`;
  return { label, title, stale };
}
