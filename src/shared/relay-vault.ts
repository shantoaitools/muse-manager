import type {
  ExternalAgentRecord,
  MuseAccountRecord,
  QuickPromptRecord,
  RelayVaultConfig,
  RelayVaultEmergencyTask,
  RelayVaultPeerRule,
  SkillRecord,
} from "./types";

export const DEFAULT_RELAY_VAULT_CONFIG: RelayVaultConfig = {
  enabled: false,
  storageMode: "local_folder",
  localFolderPath: "",
  webdavSubdir: "Muse-Relay-Vault",
  googleDriveFolderName: "Muse-Relay-Vault",
  googleDriveAccessToken: "",
  googleDriveFolderId: "",
  dailyBackupEnabled: true,
  dailyBackupHour: 23,
  lastDailyBackupDate: "",
  autoRelayEnabled: false,
  relayChainAccountIds: [],
  relayThresholdRemainingPct: 5,
  emergencyScanIntervalMins: 60,
  peerRules: [],
  accountProfiles: [],
};

export function createDefaultRelayVaultConfig(): RelayVaultConfig {
  return {
    ...DEFAULT_RELAY_VAULT_CONFIG,
    relayChainAccountIds: [],
    peerRules: [],
    accountProfiles: [],
  };
}

/**
 * Produces a deterministic, filesystem-safe, collision-resistant folder slug
 * for an account profile (strictly ASCII [a-z0-9_-] + short id suffix).
 */
export function sanitizeVaultSlug(alias: string, accountId: string): string {
  const ascii = (alias || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  const idSuffix = (accountId || "acct")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")
    .slice(0, 8) || "acct";
  return ascii ? `${ascii}-${idSuffix}` : `muse-${idSuffix}`;
}

const RESERVED_WIN_DEVICE_STEMS = new Set([
  "con", "prn", "aux", "nul",
  "com1", "com2", "com3", "com4", "com5", "com6", "com7", "com8", "com9",
  "lpt1", "lpt2", "lpt3", "lpt4", "lpt5", "lpt6", "lpt7", "lpt8", "lpt9",
]);

/**
 * Validates a relative emergency task filename so path traversal and Win32 device names are impossible.
 */
export function isSafeVaultFileName(name: string): boolean {
  if (!name || name.length > 120) return false;
  if (name.includes("..") || name.includes("/") || name.includes("\\") || name.includes("\0")) {
    return false;
  }
  if (!/^[a-zA-Z0-9._-]+\.md$/.test(name)) return false;
  const stem = name.slice(0, -3).toLowerCase();
  const baseStem = stem.split(".")[0] || stem;
  return !RESERVED_WIN_DEVICE_STEMS.has(baseStem);
}

/**
 * Normalizes a safe WebDAV/Drive single-segment or shallow subdirectory name.
 */
export function sanitizeVaultSubdir(raw: string): string {
  const cleaned = (raw || "")
    .trim()
    .replace(/\\/g, "/")
    .split("/")
    .map((seg) => seg.trim())
    .filter((seg) => seg && seg !== "." && seg !== ".." && /^[a-zA-Z0-9._\-\s\u4e00-\u9fff]+$/.test(seg))
    .slice(0, 3)
    .join("/");
  return cleaned || "Muse-Relay-Vault";
}

export interface AccountVaultDocuments {
  slug: string;
  soulMd: string;
  skillsMd: string;
  agentsMd: string;
  tasksMd: string;
}

export function getAccountRemainingPercent(account: MuseAccountRecord): number | null {
  const detail = account.quotaDetail;
  if (detail) {
    const pv = (detail.planValue || "").toLowerCase();
    if (pv.includes("unlimited") || pv.includes("∞")) {
      return 100;
    }
    if (typeof detail.planUsedPercent === "number") {
      if (detail.planUsedPercent < 100) {
        return Math.max(0, Math.min(100, 100 - detail.planUsedPercent));
      }
      if (typeof detail.extraUsedPercent === "number" && detail.extraUsedPercent < 100) {
        return Math.max(0, Math.min(100, 100 - detail.extraUsedPercent));
      }
      return 0;
    }
  }
  if (typeof account.quotaPercent === "number") {
    return Math.max(0, Math.min(100, account.quotaPercent));
  }
  return null;
}

export function buildAccountVaultDocuments(params: {
  account: MuseAccountRecord;
  soulMd: string;
  skills: readonly SkillRecord[];
  agents: readonly ExternalAgentRecord[];
  quickPrompts: readonly QuickPromptRecord[];
  recentConversationMd: string;
  exportedAtIso?: string;
}): AccountVaultDocuments {
  const { account, soulMd, skills, agents, quickPrompts, recentConversationMd } = params;
  const iso = params.exportedAtIso || new Date().toISOString();
  const slug = sanitizeVaultSlug(account.alias, account.id);

  const soulBody = (soulMd || "").trim() ||
    `# Soul · ${account.alias}\n\n- Account alias: ${account.alias}\n- Note: ${account.note || "None"}\n- Role: General-purpose AI collaboration assistant (customize persona and long-term memory in the Muse Manager shared relay vault)\n`;

  const enabledSkills = skills.filter((s) => s.enabled);
  const skillsLines = [
    `# Skills Snapshot · ${account.alias}`,
    `> Updated: ${iso} · Enabled: ${enabledSkills.length}/${skills.length}`,
    "",
  ];
  if (enabledSkills.length === 0) {
    skillsLines.push("_No enabled skills._");
  } else {
    for (const sk of enabledSkills.slice(0, 40)) {
      skillsLines.push(`## ${sk.name} (\`${sk.slug}\`)`);
      if (sk.description) skillsLines.push(sk.description);
      if (sk.content.trim()) {
        skillsLines.push("", sk.content.trim().slice(0, 2000));
      }
      skillsLines.push("");
    }
  }

  const agentsLines = [
    `# Agents & Prompts · ${account.alias}`,
    `> Updated: ${iso}`,
    "",
    "## External Agents",
  ];
  if (agents.length === 0) {
    agentsLines.push("_No external agents configured._");
  } else {
    for (const ag of agents.slice(0, 30)) {
      const desc = ag.kind === "openai_api" ? `API · ${ag.model}` : `CLI · ${ag.command}`;
      agentsLines.push(`- **${ag.name}** (${desc})`);
    }
  }
  agentsLines.push("", "## Quick Prompts");
  if (quickPrompts.length === 0) {
    agentsLines.push("_No quick prompts configured._");
  } else {
    for (const qp of quickPrompts.slice(0, 30)) {
      agentsLines.push(`- **${qp.label}**: ${qp.content.replace(/\s+/g, " ").trim().slice(0, 240)}`);
    }
  }

  const quotaPct = getAccountRemainingPercent(account);
  const tasksLines = [
    `# Tasks & Conversation Snapshot · ${account.alias}`,
    `> Account ID: ${account.id} · Updated: ${iso}${typeof quotaPct === "number" ? ` · Remaining Quota: ${quotaPct}%` : ""}`,
    "",
    (recentConversationMd || "").trim() || "_No recent conversation excerpt yet (open this account page and back up again to capture the latest conversation progress automatically)._",
    "",
  ];

  return {
    slug,
    soulMd: soulBody.endsWith("\n") ? soulBody : `${soulBody}\n`,
    skillsMd: skillsLines.join("\n").trimEnd() + "\n",
    agentsMd: agentsLines.join("\n").trimEnd() + "\n",
    tasksMd: tasksLines.join("\n").trimEnd() + "\n",
  };
}

export function buildPeerSharePrompt(params: {
  sourceAlias: string;
  rule: Pick<RelayVaultPeerRule, "includeSoul" | "includeSkills" | "includeAgents" | "includeTasks">;
  docs: { soulMd?: string; skillsMd?: string; agentsMd?: string; tasksMd?: string };
}): string {
  const { sourceAlias, rule, docs } = params;
  const sections: string[] = [
    `[Cross-Account Shared Memory Sync · Source: ${sourceAlias}]`,
    "First absorb the latest shared profile from the collaborating account below, then continue the task in this conversation:",
    "",
  ];
  if (rule.includeSoul && docs.soulMd?.trim()) {
    sections.push("## 1. Shared Persona & Memory (soul.md)", docs.soulMd.trim().slice(0, 2800), "");
  }
  if (rule.includeSkills && docs.skillsMd?.trim()) {
    sections.push("## 2. Shared Skills (skills.md)", docs.skillsMd.trim().slice(0, 2800), "");
  }
  if (rule.includeAgents && docs.agentsMd?.trim()) {
    sections.push("## 3. Shared Agents & Prompts (agents.md)", docs.agentsMd.trim().slice(0, 1800), "");
  }
  if (rule.includeTasks && docs.tasksMd?.trim()) {
    sections.push("## 4. Latest Task Progress (tasks.md)", docs.tasksMd.trim().slice(0, 4000), "");
  }
  sections.push("Briefly confirm you have received the shared context above and are ready to take over or help advance the next step.");
  return sections.join("\n");
}

export function buildEmergencyHandoffMarkdown(params: {
  taskId: string;
  sourceAccountId: string;
  sourceAccountAlias: string;
  targetAccountId: string | null;
  reason: string;
  soulMd: string;
  skillsSummary: string;
  conversationContext: string;
  createdAtMs?: number;
}): string {
  const ts = params.createdAtMs ?? Date.now();
  const iso = new Date(ts).toISOString();
  return [
    "---",
    `taskId: ${params.taskId}`,
    `sourceAccountId: ${params.sourceAccountId}`,
    `sourceAccountAlias: ${params.sourceAccountAlias.replace(/[\r\n]+/g, " ")}`,
    `targetAccountId: ${params.targetAccountId || ""}`,
    `createdAtMs: ${ts}`,
    `createdAt: ${iso}`,
    `reason: ${params.reason.replace(/[\r\n]+/g, " ")}`,
    "---",
    "",
    `# Emergency Task Handoff · From "${params.sourceAccountAlias}"`,
    "",
    `> Trigger: ${params.reason}`,
    "",
    "## Account Persona & Principles (soul.md)",
    (params.soulMd || "").trim().slice(0, 2400) || "_No custom soul.md configured_",
    "",
    "## Related Skills (skills)",
    (params.skillsSummary || "").trim().slice(0, 2000) || "_No additional skills_",
    "",
    "## Current Task Context & Unfinished Progress",
    (params.conversationContext || "").trim().slice(0, 6000) || "_No content captured; continue based on the prompt_",
    "",
    "---",
    "As the receiving account, seamlessly take over the unfinished task above, continue from the breakpoint, and directly output the next progress.",
    "",
  ].join("\n");
}

export function parseEmergencyTaskMarkdown(
  fileName: string,
  raw: string,
  status: "pending" | "done" = "pending"
): RelayVaultEmergencyTask {
  const meta: Record<string, string> = {};
  let body = raw || "";
  const fm = body.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (fm) {
    for (const line of fm[1].split(/\r?\n/)) {
      const idx = line.indexOf(":");
      if (idx > 0) {
        const k = line.slice(0, idx).trim();
        const v = line.slice(idx + 1).trim();
        meta[k] = v;
      }
    }
    body = fm[2] || "";
  }
  const heading = body.match(/^#\s+(.+)$/m)?.[1]?.trim() || fileName.replace(/\.md$/i, "");
  const cleanPreview = body
    .replace(/^#.*$/gm, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 160);
  return {
    id: meta.taskId || fileName.replace(/\.md$/i, ""),
    fileName,
    sourceAccountId: meta.sourceAccountId || "",
    sourceAccountAlias: meta.sourceAccountAlias || "External Delivery",
    targetAccountId: meta.targetAccountId || null,
    title: heading,
    createdAtMs: Number(meta.createdAtMs) || Date.now(),
    status,
    preview: cleanPreview,
  };
}

/**
 * Picks the next healthy account in the configured relay chain after `sourceAccountId`
 * (wrapping around the ring). Skips logged-out accounts and accounts at or below
 * `thresholdRemainingPct`.
 */
export function pickNextRelayAccount(params: {
  chainIds: readonly string[];
  sourceAccountId: string | null;
  accounts: readonly MuseAccountRecord[];
  thresholdRemainingPct: number;
}): MuseAccountRecord | null {
  const { chainIds, sourceAccountId, accounts, thresholdRemainingPct } = params;
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const ordered = chainIds
    .map((id) => byId.get(id))
    .filter((a): a is MuseAccountRecord => Boolean(a));
  if (ordered.length === 0) return null;

  const startIdx = sourceAccountId ? ordered.findIndex((a) => a.id === sourceAccountId) : -1;
  const threshold = Math.max(0, Math.min(50, thresholdRemainingPct));

  for (let step = 1; step <= ordered.length; step += 1) {
    const candidate = ordered[(startIdx + step) % ordered.length];
    if (sourceAccountId && candidate.id === sourceAccountId) continue;
    if (candidate.authState === "logged_out") continue;
    const rem = getAccountRemainingPercent(candidate);
    if (typeof rem === "number" && rem <= threshold) continue;
    return candidate;
  }
  return null;
}

/**
 * Guard predicate deciding whether an account's quota state should auto-trigger
 * an emergency relay, enforcing a strict per-account cooldown to prevent infinite loops.
 */
export function shouldTriggerAutoRelay(params: {
  account: MuseAccountRecord;
  chainIds: readonly string[];
  thresholdRemainingPct: number;
  lastTriggeredAtMs: number | null;
  nowMs?: number;
  cooldownMs?: number;
}): boolean {
  const {
    account,
    chainIds,
    thresholdRemainingPct,
    lastTriggeredAtMs,
    nowMs = Date.now(),
    cooldownMs = 10 * 60 * 1000,
  } = params;
  if (!chainIds.includes(account.id)) return false;
  if (account.authState === "logged_out") return false;
  if (lastTriggeredAtMs !== null && nowMs - lastTriggeredAtMs < cooldownMs) return false;
  const rem = getAccountRemainingPercent(account);
  if (typeof rem !== "number") return false;
  return rem <= Math.max(0, Math.min(50, thresholdRemainingPct));
}
