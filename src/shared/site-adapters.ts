import type { SiteAdapterConfig } from "./types";

// NOTE: Selectors/status strings below match muse.ai's English page labels
// (composer placeholders, send/stop/new-chat buttons, transient status text).
// Detection assumes an English muse.ai UI, matching the native clients.

export function builtinSiteAdapters(): SiteAdapterConfig[] {
  return [
    {
      id: "muse",
      name: "Muse · Meta",
      hostPatterns: ["muse.ai", "*.muse.ai"],
      composerSelectors: ['textarea[placeholder*="Message" i]', "textarea"],
      sendButtonSelectors: [
        'button[aria-label*="Send" i]',
        'button[title*="Send" i]',
        'button[type="submit"]',
      ],
      stopButtonSelectors: [
        'button[aria-label*="Stop" i]',
        'button[data-testid*="stop" i]',
      ],
      messageListSelectors: ['[data-testid="message-list"]'],
      assistantMessageSelectors: [
        '[data-message-author-role="assistant"]',
        '[data-testid*="assistant" i]',
      ],
      newChatSelectors: [
        'button[aria-label*="New side chat" i]',
        'button[aria-label*="New chat" i]',
        'a[aria-label*="New chat" i]',
      ],
      newChatUrl: "https://muse.ai/",
      threadUrlPatterns: ["/c/", "/chat/", "/thread/", "/s/"],
      transientStatusWords: [
        "Warming up",
        "Idle",
        "Connected",
        "Connecting",
        "Reconnecting",
        "Still sending",
        "Sending",
        "Working",
        "Thinking",
        "Retrieving",
        "Replying",
        "Analyzing",
        "Querying",
        "Processing",
        "Generating",
        "Preparing",
        "Searching the web",
        "Searching online",
        "Researching channels",
        "Researching",
        "Searching",
        "Loading",
        "Standby",
      ],
      chatApiPatterns: ["/api/", "/events", "/chat", "/view"],
      preferEnterSubmit: false,
      asyncAgent: true,
    },
    {
      id: "generic",
      name: "Generic Fallback Adapter",
      hostPatterns: ["*"],
      composerSelectors: ["textarea", '[contenteditable="true"]', '[role="textbox"]'],
      sendButtonSelectors: [
        'button[data-testid*="send" i]',
        'button[aria-label*="Send" i]',
        'button[type="submit"]',
      ],
      stopButtonSelectors: [
        'button[aria-label*="Stop" i]',
        'button[data-testid*="stop" i]',
        '[aria-busy="true"]',
      ],
      messageListSelectors: [
        '[data-testid="message-list"]',
        '[data-testid*="chat-messages" i]',
        '[data-testid*="message-feed" i]',
      ],
      assistantMessageSelectors: [
        '[data-message-author-role="assistant"]',
        '[data-role="assistant"]',
        '[data-testid*="assistant" i]',
      ],
      newChatSelectors: [
        'button[aria-label*="New chat" i]',
        'button[aria-label*="New side chat" i]',
      ],
      newChatUrl: null,
      threadUrlPatterns: ["/c/", "/chat/", "/app/", "/s/", "cid="],
      transientStatusWords: [],
      chatApiPatterns: ["/api/", "/chat", "/conversation", "/completion", "/generate", "/stream"],
      preferEnterSubmit: false,
      asyncAgent: false,
    },
  ];
}

export function hostMatchesPattern(host: string, pattern: string): boolean {
  const h = host.trim().toLowerCase();
  const p = pattern.trim().toLowerCase();
  if (!p) return false;
  if (p === "*") return true;
  if (p.startsWith("*.")) {
    const suffix = p.slice(2);
    return h === suffix || h.endsWith(`.${suffix}`);
  }
  return h === p;
}

export function parseSiteAdapterOverrides(rawJson: string): SiteAdapterConfig[] {
  const trimmed = rawJson.trim();
  if (!trimmed) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    throw new Error(`Invalid site adapter JSON syntax: ${err instanceof Error ? err.message : String(err)}`);
  }
  const arr = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === "object" && Array.isArray((parsed as Record<string, unknown>).adapters)
      ? ((parsed as Record<string, unknown>).adapters as unknown[])
      : null;
  if (!arr) {
    throw new Error("Site adapter JSON must be an array or an object containing an adapters array");
  }

  const out: SiteAdapterConfig[] = [];
  for (const item of arr) {
    if (!item || typeof item !== "object") {
      throw new Error("Each site adapter rule entry must be an object");
    }
    const obj = item as Record<string, unknown>;
    const id = typeof obj.id === "string" ? obj.id.trim() : "";
    const name = typeof obj.name === "string" ? obj.name.trim() : "";
    const hostPatterns = Array.isArray(obj.hostPatterns)
      ? obj.hostPatterns.map((s) => String(s).trim()).filter(Boolean)
      : [];
    if (!id || !name) {
      throw new Error("Each site adapter rule must include a non-empty id and name");
    }
    if (hostPatterns.length === 0) {
      throw new Error(`Site rule "${id}" needs at least one hostPatterns entry`);
    }
    const strList = (v: unknown) =>
      Array.isArray(v) ? v.map((s) => String(s).trim()).filter(Boolean) : [];
    out.push({
      id,
      name,
      hostPatterns,
      composerSelectors: strList(obj.composerSelectors),
      sendButtonSelectors: strList(obj.sendButtonSelectors),
      stopButtonSelectors: strList(obj.stopButtonSelectors),
      messageListSelectors: strList(obj.messageListSelectors),
      assistantMessageSelectors: strList(obj.assistantMessageSelectors),
      newChatSelectors: strList(obj.newChatSelectors),
      newChatUrl: typeof obj.newChatUrl === "string" && obj.newChatUrl.trim() ? obj.newChatUrl.trim() : null,
      threadUrlPatterns: strList(obj.threadUrlPatterns),
      transientStatusWords: strList(obj.transientStatusWords),
      chatApiPatterns: strList(obj.chatApiPatterns),
      preferEnterSubmit: Boolean(obj.preferEnterSubmit),
      asyncAgent: Boolean(obj.asyncAgent),
    });
  }
  return out;
}

export function mergeSiteAdapters(overrides: SiteAdapterConfig[]): SiteAdapterConfig[] {
  const result = builtinSiteAdapters();
  for (const ov of overrides) {
    const idx = result.findIndex((b) => b.id === ov.id);
    if (idx >= 0) {
      result[idx] = ov;
    } else {
      const genericIdx = result.findIndex((b) => b.id === "generic");
      if (genericIdx >= 0) result.splice(genericIdx, 0, ov);
      else result.push(ov);
    }
  }
  return result;
}

export function resolveAdapterForHost(
  overrides: SiteAdapterConfig[],
  host: string
): SiteAdapterConfig {
  const adapters = mergeSiteAdapters(overrides);
  for (const adapter of adapters) {
    if (adapter.id === "generic") continue;
    if (adapter.hostPatterns.some((pat) => hostMatchesPattern(host, pat))) {
      return adapter;
    }
  }
  return adapters.find((a) => a.id === "generic") || builtinSiteAdapters()[1];
}
