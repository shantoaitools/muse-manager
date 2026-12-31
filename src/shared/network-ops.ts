import type { NetworkMemberRole, NetworkProject } from "./types";

/**
 * Muse Network "expert team" operations model.
 *
 * This is a pure, platform-neutral state model: callers persist the whole
 * {@link NetworkOpsState} as JSON (desktop store, mobile relay, export file)
 * and must run untrusted/persisted payloads through
 * {@link normalizeNetworkOpsState} before use. Nothing here dispatches work,
 * sends messages, or approves anything; schedules/decisions are data that a
 * caller-side engine acts on, and permission approval always stays with the
 * user in the host app.
 *
 * All user-visible strings in this module are English only.
 */

export type OpsExpertRole = NetworkMemberRole; // "worker" | "integrator" | "coordinator"
export type OpsScheduleCadence = "daily" | "weekly" | "once";
export type OpsMissedPolicy = "run" | "skip";
export type OpsDecisionStatus = "pending" | "approved" | "rejected";
export type OpsTaskStatus =
  | "pending"
  | "running"
  | "done"
  | "failed"
  | "blocked"
  | "cancelled";
export type OpsTaskPriority = "low" | "normal" | "high" | "urgent";
export type OpsAutonomy = "off" | "manual" | "autopilot";

export interface OpsBusiness {
  id: string;
  name: string;
  /** Emoji, short label, image URL, or data URL chosen by the caller. */
  logo: string;
  createdAtMs: number;
}

export interface OpsExpert {
  id: string;
  name: string;
  title: string;
  /** Emoji or short icon label. */
  icon: string;
  /** Muse account this expert runs as; "" when unassigned. */
  accountId: string;
  responsibility: string;
  skillIds: string[];
  department: string;
  /** Businesses this expert belongs to; ignored (all businesses) when shared. */
  businessIds: string[];
  /** Shared experts are available to every business. */
  shared: boolean;
  paused: boolean;
  pauseReason: string;
  pausedAtMs: number | null;
  /** Free-form long-term notes the caller feeds back into prompts. */
  memory: string;
  /** Caller-defined permission labels, e.g. "send-email". Never self-granting. */
  permissions: string[];
  role: OpsExpertRole;
  createdAtMs: number;
}

export interface OpsSchedule {
  id: string;
  title: string;
  instructions: string;
  expertId: string;
  businessId: string;
  cadence: OpsScheduleCadence;
  /** Local wall-clock time in `timezone`, "HH:MM" (24-hour). */
  time: string;
  /** 0 = Sunday .. 6 = Saturday; only meaningful for weekly, else null. */
  weekday: number | null;
  /** IANA timezone name; "" means the device-local timezone. */
  timezone: string;
  enabled: boolean;
  lastRunMs: number | null;
  nextRunMs: number | null;
  lastResult: string;
  /** What to do when a run was missed while the app was closed. */
  missedPolicy: OpsMissedPolicy;
}

export interface OpsDecision {
  id: string;
  title: string;
  detail: string;
  options: string[];
  recommendation: string;
  expertId: string;
  businessId: string;
  status: OpsDecisionStatus;
  /** Exact text/action preview the user approves; never paraphrased later. */
  exactPreview: string;
  createdAtMs: number;
  decidedAtMs: number | null;
  expiresAtMs: number | null;
}

export interface OpsTaskRecord {
  id: string;
  /** Originating network task id, "" when not tied to a project task. */
  taskId: string;
  projectId: string;
  title: string;
  expertId: string;
  accountId: string;
  businessId: string;
  status: OpsTaskStatus;
  createdAtMs: number;
  completedAtMs: number | null;
  priority: OpsTaskPriority;
  dueAtMs: number | null;
  /** Acceptance criteria for calling the task done. */
  acceptance: string;
  attachments: string[];
  /** Name/path of the result file, "" when the result is inline text only. */
  resultFile: string;
}

export interface OpsKpi {
  id: string;
  name: string;
  target: number;
  current: number;
  unit: string;
  businessId: string;
}

export interface OpsUpdate {
  id: string;
  title: string;
  body: string;
  atMs: number;
}

export interface OpsWorkflow {
  id: string;
  name: string;
  description: string;
  steps: string[];
}

export interface OpsTrigger {
  id: string;
  name: string;
  event: string;
  action: string;
  enabled: boolean;
}

export interface OpsAudit {
  id: string;
  atMs: number;
  actor: string;
  action: string;
  detail: string;
}

export interface OpsSettings {
  autonomy: OpsAutonomy;
  /** Hard stop: no automated dispatch while on. */
  killSwitch: boolean;
  notifications: boolean;
  /** IANA timezone name; "" means the device-local timezone. */
  timezone: string;
  missedPolicy: OpsMissedPolicy;
  heartbeatMinutes: number;
  /** Max automatic rework rounds before a human is asked. */
  qualityMaxRework: number;
}

export interface NetworkOpsState {
  version: 1;
  businesses: OpsBusiness[];
  experts: OpsExpert[];
  schedules: OpsSchedule[];
  decisions: OpsDecision[];
  records: OpsTaskRecord[];
  kpis: OpsKpi[];
  updates: OpsUpdate[];
  workflows: OpsWorkflow[];
  triggers: OpsTrigger[];
  audit: OpsAudit[];
  settings: OpsSettings;
}

/** Hard caps applied by normalize; oldest audit/record entries drop first. */
export const NETWORK_OPS_CAPS = {
  businesses: 50,
  experts: 200,
  schedules: 200,
  decisions: 500,
  records: 2_000,
  kpis: 200,
  updates: 500,
  workflows: 200,
  triggers: 200,
  audit: 1_000,
} as const;

let fallbackIdCounter = 0;
export function newOpsId(prefix = "ops"): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c?.randomUUID) return `${prefix}-${c.randomUUID()}`;
  fallbackIdCounter += 1;
  return `${prefix}-${Date.now().toString(36)}-${fallbackIdCounter.toString(36)}-${Math.floor(
    Math.random() * 1e9
  ).toString(36)}`;
}

function localTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "";
  } catch {
    return "";
  }
}

export function defaultOpsSettings(): OpsSettings {
  return {
    autonomy: "manual",
    killSwitch: false,
    notifications: true,
    timezone: localTimezone(),
    missedPolicy: "skip",
    heartbeatMinutes: 30,
    qualityMaxRework: 2,
  };
}

/** Empty ops state. `now` is accepted for symmetry/future seeding. */
export function createNetworkOpsState(now: number = Date.now()): NetworkOpsState {
  void now;
  return {
    version: 1,
    businesses: [],
    experts: [],
    schedules: [],
    decisions: [],
    records: [],
    kpis: [],
    updates: [],
    workflows: [],
    triggers: [],
    audit: [],
    settings: defaultOpsSettings(),
  };
}

// ------------------------------------------------------------- normalize

function asRecord(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === "object" && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
}
function asArray(raw: unknown): unknown[] {
  return Array.isArray(raw) ? raw : [];
}
function asString(raw: unknown, max: number): string {
  return typeof raw === "string" ? raw.slice(0, max) : "";
}
function asTrimmed(raw: unknown, max: number): string {
  return asString(raw, max).trim();
}
function asBool(raw: unknown, fallback: boolean): boolean {
  return typeof raw === "boolean" ? raw : fallback;
}
function asMs(raw: unknown, fallback: number): number {
  return typeof raw === "number" && Number.isFinite(raw) && raw > 0
    ? Math.floor(raw)
    : fallback;
}
function asMsOrNull(raw: unknown): number | null {
  return typeof raw === "number" && Number.isFinite(raw) && raw > 0
    ? Math.floor(raw)
    : null;
}
function asFinite(raw: unknown, fallback: number): number {
  return typeof raw === "number" && Number.isFinite(raw) ? raw : fallback;
}
function asStringArray(raw: unknown, maxItems: number, maxLen = 512): string[] {
  const out: string[] = [];
  for (const item of asArray(raw)) {
    const s = asTrimmed(item, maxLen);
    if (s && !out.includes(s)) out.push(s);
    if (out.length >= maxItems) break;
  }
  return out;
}
function asId(raw: unknown, prefix: string): string {
  return asTrimmed(raw, 128) || newOpsId(prefix);
}
function dedupeById<T extends { id: string }>(items: T[], cap: number, keepLatest = false): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const item of items) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
  }
  return keepLatest ? out.slice(-cap) : out.slice(0, cap);
}
function validTimezone(raw: unknown): string {
  const tz = asTrimmed(raw, 64);
  if (!tz) return "";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return tz;
  } catch {
    return "";
  }
}
function validTime(raw: unknown): string {
  const m = asTrimmed(raw, 8).match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return "09:00";
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return "09:00";
  return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
}
function asMissedPolicy(raw: unknown, fallback: OpsMissedPolicy): OpsMissedPolicy {
  return raw === "run" || raw === "skip" ? raw : fallback;
}
function asTaskStatus(raw: unknown): OpsTaskStatus {
  switch (raw) {
    case "pending":
    case "running":
    case "done":
    case "failed":
    case "blocked":
    case "cancelled":
      return raw;
    case "completed":
    case "complete":
    case "success":
      return "done";
    case "canceled":
      return "cancelled";
    default:
      return "pending";
  }
}
function asPriority(raw: unknown): OpsTaskPriority {
  switch (raw) {
    case "low":
    case "normal":
    case "high":
    case "urgent":
      return raw;
    case "medium":
      return "normal";
    case "critical":
      return "urgent";
    default:
      return "normal";
  }
}

/**
 * Sanitizes an untrusted persisted/imported payload into the exact contract
 * shape: unknown fields are dropped, enums fall back, strings and lists are
 * capped, duplicate ids keep the first entry, and timezones/times are
 * validated. Dangling references (expert -> business, schedule -> expert)
 * are kept as ids so callers can surface them instead of losing data.
 */
export function normalizeNetworkOpsState(
  raw: unknown,
  now: number = Date.now()
): NetworkOpsState {
  const obj = asRecord(raw);
  const nowMs = asMs(now, Date.now());
  const rawSettings = asRecord(obj.settings);
  const defaults = defaultOpsSettings();
  const settings: OpsSettings = {
    autonomy:
      rawSettings.autonomy === "off" ||
      rawSettings.autonomy === "manual" ||
      rawSettings.autonomy === "autopilot"
        ? rawSettings.autonomy
        : defaults.autonomy,
    killSwitch: asBool(rawSettings.killSwitch, defaults.killSwitch),
    notifications: asBool(rawSettings.notifications, defaults.notifications),
    timezone: validTimezone(rawSettings.timezone) || defaults.timezone,
    missedPolicy: asMissedPolicy(rawSettings.missedPolicy, defaults.missedPolicy),
    heartbeatMinutes: Math.min(
      1_440,
      Math.max(5, Math.round(asFinite(rawSettings.heartbeatMinutes, defaults.heartbeatMinutes)))
    ),
    qualityMaxRework: Math.min(
      10,
      Math.max(0, Math.round(asFinite(rawSettings.qualityMaxRework, defaults.qualityMaxRework)))
    ),
  };

  const businesses = dedupeById(
    asArray(obj.businesses).map((item) => {
      const b = asRecord(item);
      return {
        id: asId(b.id, "business"),
        name: asTrimmed(b.name, 200) || "Untitled business",
        logo: asString(b.logo, 100_000),
        createdAtMs: asMs(b.createdAtMs, nowMs),
      } satisfies OpsBusiness;
    }),
    NETWORK_OPS_CAPS.businesses
  );

  const experts = dedupeById(
    asArray(obj.experts).map((item) => {
      const e = asRecord(item);
      const paused = asBool(e.paused, false);
      const title = asTrimmed(e.title, 200);
      return {
        id: asId(e.id, "expert"),
        name: asTrimmed(e.name, 200) || title || "Untitled expert",
        title,
        icon: asTrimmed(e.icon, 32),
        accountId: asTrimmed(e.accountId, 128),
        responsibility: asTrimmed(e.responsibility, 2_000),
        skillIds: asStringArray(e.skillIds, 32, 128),
        department: asTrimmed(e.department, 120),
        businessIds: asStringArray(e.businessIds, NETWORK_OPS_CAPS.businesses, 128),
        shared: asBool(e.shared, false),
        paused,
        pauseReason: paused ? asTrimmed(e.pauseReason, 1_000) : "",
        pausedAtMs: paused ? asMs(e.pausedAtMs, nowMs) : null,
        memory: asString(e.memory, 20_000),
        permissions: asStringArray(e.permissions, 32, 128),
        role:
          e.role === "integrator" || e.role === "coordinator" ? e.role : "worker",
        createdAtMs: asMs(e.createdAtMs, nowMs),
      } satisfies OpsExpert;
    }),
    NETWORK_OPS_CAPS.experts
  );

  const schedules = dedupeById(
    asArray(obj.schedules).map((item) => {
      const s = asRecord(item);
      const cadence: OpsScheduleCadence =
        s.cadence === "weekly" || s.cadence === "once" ? s.cadence : "daily";
      const weekdayRaw = asFinite(s.weekday, -1);
      return {
        id: asId(s.id, "schedule"),
        title: asTrimmed(s.title, 300) || "Untitled schedule",
        instructions: asTrimmed(s.instructions, 20_000),
        expertId: asTrimmed(s.expertId, 128),
        businessId: asTrimmed(s.businessId, 128),
        cadence,
        time: validTime(s.time),
        weekday:
          cadence === "weekly" && weekdayRaw >= 0 && weekdayRaw <= 6
            ? Math.floor(weekdayRaw)
            : null,
        timezone: validTimezone(s.timezone),
        enabled: asBool(s.enabled, true),
        lastRunMs: asMsOrNull(s.lastRunMs),
        nextRunMs: asMsOrNull(s.nextRunMs),
        lastResult: asString(s.lastResult, 4_000),
        missedPolicy: asMissedPolicy(s.missedPolicy, settings.missedPolicy),
      } satisfies OpsSchedule;
    }),
    NETWORK_OPS_CAPS.schedules
  );

  const decisions = dedupeById(
    asArray(obj.decisions).map((item) => {
      const d = asRecord(item);
      const status: OpsDecisionStatus =
        d.status === "approved" || d.status === "rejected" ? d.status : "pending";
      return {
        id: asId(d.id, "decision"),
        title: asTrimmed(d.title, 300) || "Untitled decision",
        detail: asTrimmed(d.detail, 10_000),
        options: asStringArray(d.options, 12, 1_000),
        recommendation: asTrimmed(d.recommendation, 2_000),
        expertId: asTrimmed(d.expertId, 128),
        businessId: asTrimmed(d.businessId, 128),
        status,
        exactPreview: asString(d.exactPreview, 20_000),
        createdAtMs: asMs(d.createdAtMs, nowMs),
        decidedAtMs: status === "pending" ? null : asMsOrNull(d.decidedAtMs),
        expiresAtMs: asMsOrNull(d.expiresAtMs),
      } satisfies OpsDecision;
    }),
    NETWORK_OPS_CAPS.decisions,
    true
  );

  const records = dedupeById(
    asArray(obj.records).map((item) => {
      const r = asRecord(item);
      const status = asTaskStatus(r.status);
      return {
        id: asId(r.id, "record"),
        taskId: asTrimmed(r.taskId, 128),
        projectId: asTrimmed(r.projectId, 128),
        title: asTrimmed(r.title, 300) || "Untitled task",
        expertId: asTrimmed(r.expertId, 128),
        accountId: asTrimmed(r.accountId, 128),
        businessId: asTrimmed(r.businessId, 128),
        status,
        createdAtMs: asMs(r.createdAtMs, nowMs),
        completedAtMs: asMsOrNull(r.completedAtMs),
        priority: asPriority(r.priority),
        dueAtMs: asMsOrNull(r.dueAtMs),
        acceptance: asTrimmed(r.acceptance, 4_000),
        attachments: asStringArray(r.attachments, 32, 1_000),
        resultFile: asTrimmed(r.resultFile, 1_000),
      } satisfies OpsTaskRecord;
    }),
    NETWORK_OPS_CAPS.records,
    true
  );

  const kpis = dedupeById(
    asArray(obj.kpis).map((item) => {
      const k = asRecord(item);
      return {
        id: asId(k.id, "kpi"),
        name: asTrimmed(k.name, 200) || "Untitled KPI",
        target: asFinite(k.target, 0),
        current: asFinite(k.current, 0),
        unit: asTrimmed(k.unit, 32),
        businessId: asTrimmed(k.businessId, 128),
      } satisfies OpsKpi;
    }),
    NETWORK_OPS_CAPS.kpis
  );

  const updates = dedupeById(
    asArray(obj.updates).map((item) => {
      const u = asRecord(item);
      return {
        id: asId(u.id, "update"),
        title: asTrimmed(u.title, 300) || "Untitled update",
        body: asTrimmed(u.body, 20_000),
        atMs: asMs(u.atMs, nowMs),
      } satisfies OpsUpdate;
    }),
    NETWORK_OPS_CAPS.updates,
    true
  );

  const workflows = dedupeById(
    asArray(obj.workflows).map((item) => {
      const w = asRecord(item);
      return {
        id: asId(w.id, "workflow"),
        name: asTrimmed(w.name, 200) || "Untitled workflow",
        description: asTrimmed(w.description, 2_000),
        steps: asStringArray(w.steps, 50, 1_000),
      } satisfies OpsWorkflow;
    }),
    NETWORK_OPS_CAPS.workflows
  );

  const triggers = dedupeById(
    asArray(obj.triggers).map((item) => {
      const t = asRecord(item);
      return {
        id: asId(t.id, "trigger"),
        name: asTrimmed(t.name, 200) || "Untitled trigger",
        event: asTrimmed(t.event, 200),
        action: asTrimmed(t.action, 2_000),
        enabled: asBool(t.enabled, true),
      } satisfies OpsTrigger;
    }),
    NETWORK_OPS_CAPS.triggers
  );

  const audit = dedupeById(
    asArray(obj.audit)
      .map((item) => {
        const a = asRecord(item);
        const action = asTrimmed(a.action, 200);
        if (!action) return null;
        return {
          id: asId(a.id, "audit"),
          atMs: asMs(a.atMs, nowMs),
          actor: asTrimmed(a.actor, 200) || "system",
          action,
          detail: asTrimmed(a.detail, 2_000),
        } satisfies OpsAudit;
      })
      .filter((a): a is OpsAudit => a !== null),
    NETWORK_OPS_CAPS.audit,
    true
  );

  return {
    version: 1,
    businesses,
    experts,
    schedules,
    decisions,
    records,
    kpis,
    updates,
    workflows,
    triggers,
    audit,
    settings,
  };
}

// ------------------------------------------------------------- templates

export interface OpsExpertTemplate {
  id: string;
  /** Display name; defaults to the title when an expert is created from it. */
  name: string;
  title: string;
  responsibility: string;
  department: string;
  icon: string;
  role: OpsExpertRole;
}

/** The 15 ready-made experts offered when building a team. */
export const EXPERT_TEMPLATES: OpsExpertTemplate[] = [
  {
    id: "chief-of-staff",
    name: "Chief of Staff",
    title: "Chief of Staff",
    responsibility:
      "Coordinates the expert team, breaks goals into tasks, tracks progress, and integrates everyone's work into one final result.",
    department: "Leadership",
    icon: "🧭",
    role: "coordinator",
  },
  {
    id: "operations-manager",
    name: "Operations Manager",
    title: "Operations Manager",
    responsibility:
      "Runs day-to-day operations: schedules, checklists, follow-ups, and making sure nothing falls through the cracks.",
    department: "Operations",
    icon: "⚙️",
    role: "worker",
  },
  {
    id: "marketing-strategist",
    name: "Marketing Strategist",
    title: "Marketing Strategist",
    responsibility:
      "Plans campaigns and positioning, chooses channels, and turns business goals into measurable marketing actions.",
    department: "Marketing",
    icon: "📣",
    role: "worker",
  },
  {
    id: "content-writer",
    name: "Content Writer",
    title: "Content Writer",
    responsibility:
      "Writes posts, scripts, emails, and landing-page copy in the brand voice, ready to publish.",
    department: "Marketing",
    icon: "✍️",
    role: "worker",
  },
  {
    id: "social-media-manager",
    name: "Social Media Manager",
    title: "Social Media Manager",
    responsibility:
      "Plans the content calendar, drafts captions and hooks, and reports what is working on each platform.",
    department: "Marketing",
    icon: "📱",
    role: "worker",
  },
  {
    id: "seo-specialist",
    name: "SEO Specialist",
    title: "SEO Specialist",
    responsibility:
      "Researches keywords, audits pages, and improves titles, structure, and internal links for search visibility.",
    department: "Marketing",
    icon: "🔍",
    role: "worker",
  },
  {
    id: "sales-lead",
    name: "Sales Lead",
    title: "Sales Lead",
    responsibility:
      "Qualifies leads, drafts outreach and follow-ups, prepares proposals, and keeps the pipeline moving.",
    department: "Sales",
    icon: "💼",
    role: "worker",
  },
  {
    id: "customer-support-lead",
    name: "Customer Support Lead",
    title: "Customer Support Lead",
    responsibility:
      "Drafts replies to customer questions, spots recurring issues, and keeps help content up to date.",
    department: "Support",
    icon: "🎧",
    role: "worker",
  },
  {
    id: "finance-analyst",
    name: "Finance Analyst",
    title: "Finance Analyst",
    responsibility:
      "Tracks income, expenses, and KPIs, flags unusual numbers, and prepares clear financial summaries.",
    department: "Finance",
    icon: "📊",
    role: "worker",
  },
  {
    id: "product-manager",
    name: "Product Manager",
    title: "Product Manager",
    responsibility:
      "Turns user needs into prioritized features, writes specs, and checks releases against acceptance criteria.",
    department: "Product",
    icon: "🧩",
    role: "worker",
  },
  {
    id: "research-analyst",
    name: "Research Analyst",
    title: "Research Analyst",
    responsibility:
      "Researches markets, competitors, and topics, then returns sourced summaries with clear conclusions.",
    department: "Research",
    icon: "🔬",
    role: "worker",
  },
  {
    id: "data-analyst",
    name: "Data Analyst",
    title: "Data Analyst",
    responsibility:
      "Analyzes numbers and trends, builds simple reports, and explains what the data means for decisions.",
    department: "Data",
    icon: "📈",
    role: "worker",
  },
  {
    id: "designer",
    name: "Designer",
    title: "Designer",
    responsibility:
      "Creates visual concepts, layouts, and brand assets, and reviews designs for consistency and clarity.",
    department: "Design",
    icon: "🎨",
    role: "worker",
  },
  {
    id: "engineering-lead",
    name: "Engineering Lead",
    title: "Engineering Lead",
    responsibility:
      "Plans technical work, reviews code and architecture, and breaks builds into safe, testable steps.",
    department: "Engineering",
    icon: "🛠️",
    role: "worker",
  },
  {
    id: "quality-reviewer",
    name: "Quality Reviewer",
    title: "Quality Reviewer",
    responsibility:
      "Checks finished work against the brief and acceptance criteria, and sends back specific fixes when it falls short.",
    department: "Operations",
    icon: "✅",
    role: "integrator",
  },
];

/**
 * The 15-expert business team (e-commerce operations), offered as a
 * one-click team creation. Names match the reference Team Directory layout.
 */
export const BUSINESS_TEAM_TEMPLATES: OpsExpertTemplate[] = [
  { id: "sales-offer-expert", name: "Sales & Offer Expert", title: "Sales & Offer Expert", department: "Sales", icon: "🏷️", role: "worker",
    responsibility: "Owns offers, pricing promotions and sales pushes: plans campaigns, checks margins, and reports what each offer actually sold." },
  { id: "pa-personal-assistant", name: "PA (Personal Assistant)", title: "PA (Personal Assistant)", department: "Leadership", icon: "🗂️", role: "coordinator",
    responsibility: "Personal assistant to the owner: daily briefings, reminders, inbox and calendar follow-ups, and chasing open items until they close." },
  { id: "pos-expert", name: "POS Expert", title: "POS Expert", department: "Operations", icon: "🧾", role: "worker",
    responsibility: "Keeps point-of-sale data clean: checks orders, payments and stock entries for mismatches and reports fixes needed." },
  { id: "seo-expert", name: "SEO Expert", title: "SEO Expert", department: "Marketing", icon: "🔍", role: "worker",
    responsibility: "Owns search visibility: keyword research, product and collection page optimisation, titles, structure and internal links." },
  { id: "ads-expert", name: "Ads Expert", title: "Ads Expert", department: "Marketing", icon: "📣", role: "worker",
    responsibility: "Runs paid ads: campaign setup, budgets, creative testing, and reporting cost per result with clear next actions." },
  { id: "tracking-expert", name: "Tracking Expert", title: "Tracking Expert", department: "Data", icon: "🎯", role: "worker",
    responsibility: "Owns analytics and conversion tracking: pixels, events and server-side tracking, verifying every key event fires correctly." },
  { id: "daily-audit-expert", name: "Daily Audit Expert", title: "Daily Audit Expert", department: "Operations", icon: "✅", role: "integrator",
    responsibility: "Runs the daily audit: yesterday's sales, orders, ads and issues in one short report with anything abnormal flagged first." },
  { id: "customer-care-expert", name: "Customer Care Expert", title: "Customer Care Expert", department: "Support", icon: "🎧", role: "worker",
    responsibility: "Handles customer questions and comments: drafts replies, spots recurring complaints, and escalates urgent cases fast." },
  { id: "hr-expert", name: "HR Expert", title: "HR Expert", department: "People", icon: "👥", role: "worker",
    responsibility: "Supports hiring and people operations: job posts, candidate screening summaries, attendance and team follow-ups." },
  { id: "shopify-store-expert", name: "Shopify Store Expert", title: "Shopify Store Expert", department: "Store", icon: "🛍️", role: "worker",
    responsibility: "Owns the Shopify store: product uploads, stock and price checks, collections, and keeping listings complete and accurate." },
  { id: "creative-expert", name: "Creative Expert", title: "Creative Expert", department: "Design", icon: "🎨", role: "worker",
    responsibility: "Produces ad and product creative: concepts, copy, image briefs and variations, then reviews what performs best." },
  { id: "ui-ux-expert", name: "UI/UX Expert", title: "UI/UX Expert", department: "Design", icon: "🧩", role: "worker",
    responsibility: "Improves store and page experience: layout, clarity, mobile usability and checkout friction, with concrete fix lists." },
  { id: "automation-expert", name: "Automation Expert", title: "Automation Expert", department: "Engineering", icon: "🤖", role: "worker",
    responsibility: "Builds and maintains automations: order flows, notifications, reports and repetitive tasks turned into reliable systems." },
  { id: "website-hosting-expert", name: "Website & Hosting Expert", title: "Website & Hosting Expert", department: "Engineering", icon: "🌐", role: "worker",
    responsibility: "Keeps websites and hosting healthy: uptime, speed, domains, SSL and backups, with issues reported before customers notice." },
  { id: "cro-expert", name: "CRO Expert", title: "CRO Expert", department: "Marketing", icon: "📈", role: "integrator",
    responsibility: "Owns conversion rate optimisation: funnel analysis, A/B test ideas, landing page improvements and measured results." },
];

/**
 * Business-team templates not already represented among existing experts
 * (matched by name or title, case-insensitive), so one-click team creation
 * never duplicates an expert the user already has.
 */
export function missingBusinessTeamTemplates(
  existing: readonly Pick<OpsExpert, "name" | "title">[]
): OpsExpertTemplate[] {
  const have = new Set<string>();
  for (const e of existing) {
    if (e.name?.trim()) have.add(e.name.trim().toLowerCase());
    if (e.title?.trim()) have.add(e.title.trim().toLowerCase());
  }
  return BUSINESS_TEAM_TEMPLATES.filter(
    (t) => !have.has(t.name.toLowerCase()) && !have.has(t.title.toLowerCase())
  );
}

export interface OpsWorkflowTemplate {
  id: string;
  name: string;
  description: string;
  steps: string[];
}

export const WORKFLOW_TEMPLATES: OpsWorkflowTemplate[] = [
  {
    id: "daily-operations-brief",
    name: "Daily operations brief",
    description: "Start the day with priorities, blockers, and yesterday's results in one brief.",
    steps: [
      "Collect yesterday's completed and failed task records",
      "List today's due tasks and pending decisions",
      "Flag overdue items and paused experts",
      "Summarize into one short brief with the top 3 priorities",
    ],
  },
  {
    id: "content-production",
    name: "Content production",
    description: "Take one content idea from research to a publish-ready draft.",
    steps: [
      "Research the topic and competing content",
      "Draft an outline and get it approved",
      "Write the full draft in the brand voice",
      "Review for quality, facts, and SEO",
      "Prepare the publish pack: title, description, and tags",
    ],
  },
  {
    id: "lead-follow-up",
    name: "Lead follow-up",
    description: "Keep every new lead answered and moving through the pipeline.",
    steps: [
      "Qualify the lead and note their need and budget signals",
      "Draft a personalized first reply for approval",
      "Schedule follow-ups until they reply or opt out",
      "Summarize the outcome and next step in the record",
    ],
  },
  {
    id: "product-launch",
    name: "Product launch",
    description: "Coordinate marketing, content, and support around a launch date.",
    steps: [
      "Define the launch goal, audience, and date",
      "Prepare announcement copy and visuals",
      "Draft support answers for expected questions",
      "Publish and monitor responses on launch day",
      "Report results against the launch KPIs",
    ],
  },
  {
    id: "weekly-review",
    name: "Weekly review",
    description: "Review the week: completion, KPIs, decisions, and next week's plan.",
    steps: [
      "Compute task completion per expert for the week",
      "Compare KPIs against their targets",
      "List decisions still pending and why",
      "Propose next week's priorities and schedule changes",
    ],
  },
  {
    id: "customer-support-triage",
    name: "Customer support triage",
    description: "Sort incoming questions and draft replies for approval.",
    steps: [
      "Group new questions by topic and urgency",
      "Draft a reply for each group using past answers",
      "Escalate anything sensitive as a pending decision",
      "Note recurring issues for the product team",
    ],
  },
];

// ------------------------------------------------------------- completion

export interface OpsCompletion {
  done: number;
  total: number;
  /** Rounded 0-100, or null when there is nothing to measure yet. */
  percent: number | null;
}

function inRange(ms: number, fromMs?: number, toMs?: number): boolean {
  if (fromMs !== undefined && ms < fromMs) return false;
  if (toMs !== undefined && ms > toMs) return false;
  return true;
}

/**
 * Completion for one expert from task records, optionally plus live project
 * tasks assigned to the expert's account. Project tasks carry no timestamps,
 * so they are counted in full (deduplicated against records by taskId);
 * pass projects only for all-time figures or pre-filtered boards. Records
 * are placed in the range by completion time, falling back to creation.
 * `percent` is null (not 0) when total is 0, so UIs can show "no data".
 */
export function completionForExpert(
  state: NetworkOpsState,
  expert: OpsExpert | string,
  projects?: readonly NetworkProject[] | null,
  fromMs?: number,
  toMs?: number
): OpsCompletion;
export function completionForExpert(
  state: NetworkOpsState,
  expert: OpsExpert | string,
  fromMs?: number,
  toMs?: number
): OpsCompletion;
export function completionForExpert(
  state: NetworkOpsState,
  expert: OpsExpert | string,
  projectsOrFrom?: readonly NetworkProject[] | number | null,
  fromOrTo?: number,
  maybeTo?: number
): OpsCompletion {
  let projects: readonly NetworkProject[] | null | undefined;
  let fromMs: number | undefined;
  let toMs: number | undefined;
  if (typeof projectsOrFrom === "number") {
    fromMs = projectsOrFrom;
    toMs = fromOrTo;
  } else {
    projects = projectsOrFrom;
    fromMs = fromOrTo;
    toMs = maybeTo;
  }

  const expertId = typeof expert === "string" ? expert : expert.id;
  const accountId =
    typeof expert === "string"
      ? (state.experts.find((e) => e.id === expertId)?.accountId ?? "")
      : expert.accountId;

  let done = 0;
  let total = 0;
  const recordedTaskIds = new Set<string>();
  for (const record of state.records) {
    const mine =
      record.expertId === expertId ||
      (!record.expertId && accountId !== "" && record.accountId === accountId);
    if (!mine) continue;
    if (record.taskId) recordedTaskIds.add(record.taskId);
    if (!inRange(record.completedAtMs ?? record.createdAtMs, fromMs, toMs)) continue;
    total += 1;
    if (record.status === "done") done += 1;
  }

  if (projects && accountId) {
    for (const project of projects) {
      for (const task of project.tasks) {
        if (task.assigneeAccountId !== accountId) continue;
        if (recordedTaskIds.has(task.id)) continue;
        total += 1;
        if (task.status === "done") done += 1;
      }
    }
  }

  return {
    done,
    total,
    percent: total === 0 ? null : Math.round((done / total) * 100),
  };
}

export interface OpsCurrentTask {
  title: string;
  status: "running" | "pending";
}

/**
 * The expert's current task for directory cards: the most recent running
 * task, else the most recent pending one, from task records and live
 * project tasks assigned to the expert's account. Null when the expert has
 * nothing running or pending ("No pending task on record").
 */
export function currentTaskForExpert(
  state: NetworkOpsState,
  expert: OpsExpert | string,
  projects?: readonly NetworkProject[] | null
): OpsCurrentTask | null {
  const expertId = typeof expert === "string" ? expert : expert.id;
  const accountId =
    typeof expert === "string"
      ? (state.experts.find((e) => e.id === expertId)?.accountId ?? "")
      : expert.accountId;
  const candidates: Array<OpsCurrentTask & { atMs: number }> = [];
  const recordedTaskIds = new Set<string>();
  for (const record of state.records) {
    const mine =
      record.expertId === expertId ||
      (!record.expertId && accountId !== "" && record.accountId === accountId);
    if (!mine) continue;
    if (record.taskId) recordedTaskIds.add(record.taskId);
    if (record.status === "running" || record.status === "pending") {
      candidates.push({
        title: record.title || "Untitled task",
        status: record.status,
        atMs: record.createdAtMs,
      });
    }
  }
  if (projects && accountId) {
    for (const project of projects) {
      for (const task of project.tasks) {
        if (task.assigneeAccountId !== accountId) continue;
        if (recordedTaskIds.has(task.id)) continue;
        if (task.status === "running" || task.status === "pending") {
          candidates.push({
            title: task.title || "Untitled task",
            status: task.status,
            atMs: project.updatedAtMs ?? project.createdAtMs ?? 0,
          });
        }
      }
    }
  }
  if (!candidates.length) return null;
  candidates.sort((a, b) =>
    a.status === b.status ? b.atMs - a.atMs : a.status === "running" ? -1 : 1
  );
  const { title, status } = candidates[0];
  return { title, status };
}

// ------------------------------------------------------------- date ranges

export type OpsDateRangePreset =
  | "today"
  | "yesterday"
  | "last7"
  | "last30"
  | "last90"
  | "thisWeek"
  | "thisMonth"
  | "thisYear"
  | "all"
  // Aliases accepted for convenience.
  | "7d"
  | "30d"
  | "90d"
  | "week"
  | "month";

export interface OpsDateRange {
  fromMs: number;
  toMs: number;
  label: string;
}

/** Device-local calendar ranges ending at `now` (yesterday is a full day). */
export function dateRangePreset(
  preset: OpsDateRangePreset,
  now: number = Date.now()
): OpsDateRange {
  const d = new Date(now);
  const startOfDay = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const dayMs = 24 * 60 * 60 * 1_000;
  switch (preset) {
    case "today":
      return { fromMs: startOfDay, toMs: now, label: "Today" };
    case "yesterday":
      return { fromMs: startOfDay - dayMs, toMs: startOfDay - 1, label: "Yesterday" };
    case "last7":
    case "7d":
      return { fromMs: now - 7 * dayMs, toMs: now, label: "Last 7 days" };
    case "last30":
    case "30d":
      return { fromMs: now - 30 * dayMs, toMs: now, label: "Last 30 days" };
    case "last90":
    case "90d":
      return { fromMs: now - 90 * dayMs, toMs: now, label: "Last 90 days" };
    case "thisWeek":
    case "week": {
      const mondayOffset = (d.getDay() + 6) % 7;
      return { fromMs: startOfDay - mondayOffset * dayMs, toMs: now, label: "This week" };
    }
    case "thisMonth":
    case "month":
      return {
        fromMs: new Date(d.getFullYear(), d.getMonth(), 1).getTime(),
        toMs: now,
        label: "This month",
      };
    case "thisYear":
      return {
        fromMs: new Date(d.getFullYear(), 0, 1).getTime(),
        toMs: now,
        label: "This year",
      };
    case "all":
    default:
      return { fromMs: 0, toMs: now, label: "All time" };
  }
}

// ------------------------------------------------------------- scheduling

interface ZonedParts {
  year: number;
  month: number; // 1-12
  day: number;
  hour: number;
  minute: number;
  second: number;
  weekday: number; // 0 = Sunday
}

function zonedParts(ms: number, timeZone: string): ZonedParts {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(ms));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const year = get("year");
  const month = get("month");
  const day = get("day");
  return {
    year,
    month,
    day,
    hour: get("hour") % 24,
    minute: get("minute"),
    second: get("second"),
    weekday: new Date(Date.UTC(year, month - 1, day)).getUTCDay(),
  };
}

/** Offset of `timeZone` from UTC at instant `ms` (zoned wall clock minus UTC). */
function timezoneOffsetMs(ms: number, timeZone: string): number {
  const p = zonedParts(ms, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(ms / 1_000) * 1_000;
}

/** UTC instant for a wall-clock date/time in `timeZone` (DST-aware, iterated). */
function zonedTimeToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timeZone: string
): number {
  const guess = Date.UTC(year, month - 1, day, hour, minute);
  let utc = guess - timezoneOffsetMs(guess, timeZone);
  const refined = guess - timezoneOffsetMs(utc, timeZone);
  if (refined !== utc) utc = refined;
  return utc;
}

function addDays(year: number, month: number, day: number, days: number) {
  const d = new Date(Date.UTC(year, month - 1, day + days));
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

export type OpsScheduleTiming = Pick<
  OpsSchedule,
  "cadence" | "time" | "weekday" | "timezone" | "nextRunMs"
>;

/**
 * Next run instant strictly after `fromMs`, interpreting `schedule.time`
 * (and weekly `weekday`) as wall-clock time in `schedule.timezone`
 * (device-local when ""). Returns null for a one-time schedule whose moment
 * has passed; a stored future `nextRunMs` is kept for one-time schedules.
 */
export function computeNextRun(
  schedule: OpsScheduleTiming,
  fromMs: number = Date.now()
): number | null {
  if (
    schedule.cadence === "once" &&
    schedule.nextRunMs !== null &&
    schedule.nextRunMs !== undefined &&
    schedule.nextRunMs > fromMs
  ) {
    return schedule.nextRunMs;
  }
  const timeZone = validTimezone(schedule.timezone) || localTimezone() || "UTC";
  const [hour, minute] = validTime(schedule.time).split(":").map(Number);
  const start = zonedParts(fromMs, timeZone);

  if (schedule.cadence === "weekly") {
    const target =
      schedule.weekday !== null &&
      schedule.weekday !== undefined &&
      schedule.weekday >= 0 &&
      schedule.weekday <= 6
        ? Math.floor(schedule.weekday)
        : start.weekday;
    for (let offset = 0; offset <= 7; offset += 1) {
      if ((start.weekday + offset) % 7 !== target) continue;
      const date = addDays(start.year, start.month, start.day, offset);
      const candidate = zonedTimeToUtc(date.year, date.month, date.day, hour, minute, timeZone);
      if (candidate > fromMs) return candidate;
    }
    return null; // Unreachable: offset 7 always lands a week ahead.
  }

  const today = zonedTimeToUtc(start.year, start.month, start.day, hour, minute, timeZone);
  if (today > fromMs) return today;
  if (schedule.cadence === "once") return null;
  const tomorrow = addDays(start.year, start.month, start.day, 1);
  return zonedTimeToUtc(tomorrow.year, tomorrow.month, tomorrow.day, hour, minute, timeZone);
}

/**
 * Enabled schedules whose stored `nextRunMs` has arrived. Pure time check:
 * the caller applies kill-switch / paused-expert / missed-run policy before
 * dispatching. Schedules with no stored next run are not due; callers set
 * `nextRunMs = computeNextRun(...)` when creating/enabling/running one.
 */
export function dueSchedules(state: NetworkOpsState, now: number = Date.now()): OpsSchedule[] {
  return state.schedules
    .filter((s) => s.enabled && s.nextRunMs !== null && s.nextRunMs <= now)
    .sort((a, b) => (a.nextRunMs ?? 0) - (b.nextRunMs ?? 0));
}

// ------------------------------------------------------------- audit

/** Returns a new state with the audit entry appended (capped, latest kept). */
export function addAudit(
  state: NetworkOpsState,
  actor: string,
  action: string,
  detail: string,
  now: number = Date.now()
): NetworkOpsState {
  const entry: OpsAudit = {
    id: newOpsId("audit"),
    atMs: asMs(now, Date.now()),
    actor: actor.trim().slice(0, 200) || "system",
    action: action.trim().slice(0, 200) || "event",
    detail: detail.trim().slice(0, 2_000),
  };
  return { ...state, audit: [...state.audit, entry].slice(-NETWORK_OPS_CAPS.audit) };
}

// ------------------------------------------------------------- filtering

export type OpsExpertStatusFilter = "all" | "active" | "paused" | "shared";
export type OpsExpertSort = "name" | "title" | "department" | "newest" | "oldest";

export interface OpsExpertFilter {
  /** Shared experts match every business. */
  businessId?: string;
  query?: string;
  status?: OpsExpertStatusFilter;
  department?: string;
  sort?: OpsExpertSort;
}

export function filterExperts(
  state: NetworkOpsState,
  filter: OpsExpertFilter = {}
): OpsExpert[] {
  const query = (filter.query ?? "").trim().toLowerCase();
  const department = (filter.department ?? "").trim().toLowerCase();
  const out = state.experts.filter((expert) => {
    if (
      filter.businessId &&
      !expert.shared &&
      !expert.businessIds.includes(filter.businessId)
    ) {
      return false;
    }
    if (filter.status === "active" && expert.paused) return false;
    if (filter.status === "paused" && !expert.paused) return false;
    if (filter.status === "shared" && !expert.shared) return false;
    if (department && expert.department.toLowerCase() !== department) return false;
    if (query) {
      const haystack =
        `${expert.name} ${expert.title} ${expert.department} ${expert.responsibility}`.toLowerCase();
      if (!haystack.includes(query)) return false;
    }
    return true;
  });
  const byText = (a: string, b: string) => a.localeCompare(b, "en");
  switch (filter.sort ?? "name") {
    case "title":
      out.sort((a, b) => byText(a.title || a.name, b.title || b.name));
      break;
    case "department":
      out.sort(
        (a, b) => byText(a.department, b.department) || byText(a.name, b.name)
      );
      break;
    case "newest":
      out.sort((a, b) => b.createdAtMs - a.createdAtMs);
      break;
    case "oldest":
      out.sort((a, b) => a.createdAtMs - b.createdAtMs);
      break;
    case "name":
    default:
      out.sort((a, b) => byText(a.name, b.name));
      break;
  }
  return out;
}

// ------------------------------------------------------------- health

export interface OpsHealth {
  level: "healthy" | "warning" | "critical";
  label: string;
  reasons: string[];
}

export interface OpsAccountLike {
  id: string;
  alias?: string;
  authState?: string;
}

/**
 * Overall ops health. Critical: kill switch on, or an active expert whose
 * account no longer exists. Warning: paused/unassigned/signed-out experts,
 * pending or expired decisions, overdue tasks/schedules, failed tasks.
 * Pass `accounts` to enable account checks; pass `{ accounts, nowMs }` to
 * pin the clock (tests).
 */
export function opsHealth(
  state: NetworkOpsState,
  accounts?: readonly OpsAccountLike[] | { accounts?: readonly OpsAccountLike[]; nowMs?: number }
): OpsHealth {
  const opts =
    accounts && !Array.isArray(accounts)
      ? (accounts as { accounts?: readonly OpsAccountLike[]; nowMs?: number })
      : undefined;
  const accountList: readonly OpsAccountLike[] | undefined = Array.isArray(accounts)
    ? (accounts as readonly OpsAccountLike[])
    : opts?.accounts;
  const now = opts?.nowMs ?? Date.now();
  const critical: string[] = [];
  const warnings: string[] = [];

  if (state.settings.killSwitch) {
    critical.push("Kill switch is on; automated work is stopped.");
  }
  if (state.experts.length === 0) {
    warnings.push("No experts yet. Add an expert to start delegating work.");
  }

  const byId = accountList ? new Map(accountList.map((a) => [a.id, a])) : null;
  for (const expert of state.experts) {
    if (expert.paused) {
      warnings.push(
        `${expert.name} is paused${expert.pauseReason ? `: ${expert.pauseReason}` : "."}`
      );
      continue;
    }
    if (!expert.accountId) {
      warnings.push(`${expert.name} has no account assigned.`);
      continue;
    }
    if (byId) {
      const account = byId.get(expert.accountId);
      if (!account) {
        critical.push(`${expert.name}'s account no longer exists.`);
      } else if (account.authState === "logged_out") {
        warnings.push(`${expert.name}'s account is signed out.`);
      }
    }
  }

  const pending = state.decisions.filter((d) => d.status === "pending");
  if (pending.length > 0) {
    warnings.push(
      `${pending.length} decision${pending.length === 1 ? "" : "s"} waiting for approval.`
    );
  }
  const expired = pending.filter((d) => d.expiresAtMs !== null && d.expiresAtMs < now);
  if (expired.length > 0) {
    warnings.push(`${expired.length} pending decision(s) have expired.`);
  }

  const overdue = state.records.filter(
    (r) =>
      r.dueAtMs !== null &&
      r.dueAtMs < now &&
      r.status !== "done" &&
      r.status !== "cancelled"
  );
  if (overdue.length > 0) {
    warnings.push(`${overdue.length} task(s) are overdue.`);
  }
  const failed = state.records.filter((r) => r.status === "failed");
  if (failed.length > 0) {
    warnings.push(`${failed.length} task(s) failed and may need a retry.`);
  }
  const overdueSchedules = dueSchedules(state, now).filter(
    (s) => s.nextRunMs !== null && s.nextRunMs < now - 60_000
  );
  if (overdueSchedules.length > 0 && !state.settings.killSwitch) {
    warnings.push(`${overdueSchedules.length} schedule(s) are due to run.`);
  }

  if (critical.length > 0) {
    return {
      level: "critical",
      label: state.settings.killSwitch ? "Paused by kill switch" : "Critical",
      reasons: [...critical, ...warnings],
    };
  }
  if (warnings.length > 0) {
    return { level: "warning", label: "Needs attention", reasons: warnings };
  }
  return { level: "healthy", label: "Healthy", reasons: [] };
}

// ------------------------------------------------------------- report export

function iso(ms: number | null): string {
  return ms === null ? "" : new Date(ms).toISOString();
}
function mdCell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\r?\n/g, " ").trim();
}
function csvCell(text: string): string {
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/**
 * Human-readable operations report for a range. Markdown includes summary,
 * per-expert completion, records, decisions, KPIs, schedules, and updates;
 * CSV is one row per task record in the range (header always present).
 */
export function exportOpsReport(
  state: NetworkOpsState,
  fromMs: number,
  toMs: number,
  format: "md" | "csv" = "md"
): string {
  const expertName = (id: string) =>
    state.experts.find((e) => e.id === id)?.name ?? id;
  const businessName = (id: string) =>
    state.businesses.find((b) => b.id === id)?.name ?? id;
  const records = state.records
    .filter((r) => inRange(r.completedAtMs ?? r.createdAtMs, fromMs, toMs))
    .sort((a, b) => a.createdAtMs - b.createdAtMs);

  if (format === "csv") {
    const header = [
      "created_at",
      "completed_at",
      "title",
      "expert",
      "business",
      "status",
      "priority",
      "due_at",
      "result_file",
    ];
    const rows = records.map((r) =>
      [
        iso(r.createdAtMs),
        iso(r.completedAtMs),
        r.title,
        r.expertId ? expertName(r.expertId) : r.accountId,
        r.businessId ? businessName(r.businessId) : "",
        r.status,
        r.priority,
        iso(r.dueAtMs),
        r.resultFile,
      ]
        .map(csvCell)
        .join(",")
    );
    return [header.join(","), ...rows].join("\n") + "\n";
  }

  const done = records.filter((r) => r.status === "done").length;
  const failed = records.filter((r) => r.status === "failed").length;
  const decisions = state.decisions.filter((d) => inRange(d.createdAtMs, fromMs, toMs));
  const pending = state.decisions.filter((d) => d.status === "pending").length;
  const updates = state.updates
    .filter((u) => inRange(u.atMs, fromMs, toMs))
    .sort((a, b) => b.atMs - a.atMs);

  const lines: string[] = [
    "# Muse Network operations report",
    "",
    `Range: ${iso(fromMs)} to ${iso(toMs)}`,
    "",
    "## Summary",
    "",
    `- Businesses: ${state.businesses.length}`,
    `- Experts: ${state.experts.length} (${state.experts.filter((e) => e.paused).length} paused)`,
    `- Tasks in range: ${records.length} (${done} done, ${failed} failed)`,
    `- Decisions in range: ${decisions.length} (${pending} pending overall)`,
    `- Autonomy: ${state.settings.autonomy}${state.settings.killSwitch ? " (kill switch ON)" : ""}`,
    "",
    "## Expert completion",
    "",
  ];

  if (state.experts.length === 0) {
    lines.push("No experts yet.", "");
  } else {
    lines.push("| Expert | Department | Done | Total | Completion |", "| --- | --- | ---: | ---: | ---: |");
    for (const expert of state.experts) {
      const c = completionForExpert(state, expert, null, fromMs, toMs);
      lines.push(
        `| ${mdCell(expert.name)} | ${mdCell(expert.department)} | ${c.done} | ${c.total} | ${
          c.percent === null ? "No data" : `${c.percent}%`
        } |`
      );
    }
    lines.push("");
  }

  lines.push("## Tasks", "");
  if (records.length === 0) {
    lines.push("No tasks in this range.", "");
  } else {
    lines.push(
      "| Created | Title | Expert | Business | Status | Priority |",
      "| --- | --- | --- | --- | --- | --- |"
    );
    for (const r of records) {
      lines.push(
        `| ${iso(r.createdAtMs)} | ${mdCell(r.title)} | ${mdCell(
          r.expertId ? expertName(r.expertId) : r.accountId
        )} | ${mdCell(r.businessId ? businessName(r.businessId) : "")} | ${r.status} | ${r.priority} |`
      );
    }
    lines.push("");
  }

  lines.push("## Decisions", "");
  if (decisions.length === 0) {
    lines.push("No decisions in this range.", "");
  } else {
    for (const d of decisions) {
      lines.push(`- [${d.status}] ${mdCell(d.title)}${d.recommendation ? ` — recommended: ${mdCell(d.recommendation)}` : ""}`);
    }
    lines.push("");
  }

  lines.push("## KPIs", "");
  if (state.kpis.length === 0) {
    lines.push("No KPIs yet.", "");
  } else {
    lines.push("| KPI | Business | Current | Target | Unit |", "| --- | --- | ---: | ---: | --- |");
    for (const k of state.kpis) {
      lines.push(
        `| ${mdCell(k.name)} | ${mdCell(k.businessId ? businessName(k.businessId) : "")} | ${k.current} | ${k.target} | ${mdCell(k.unit)} |`
      );
    }
    lines.push("");
  }

  lines.push("## Schedules", "");
  if (state.schedules.length === 0) {
    lines.push("No schedules yet.", "");
  } else {
    for (const s of state.schedules) {
      lines.push(
        `- ${mdCell(s.title)}: ${s.cadence} at ${s.time}${s.timezone ? ` (${s.timezone})` : ""}, ${
          s.enabled ? "enabled" : "disabled"
        }, next run ${iso(s.nextRunMs) || "not set"}`
      );
    }
    lines.push("");
  }

  lines.push("## Updates", "");
  if (updates.length === 0) {
    lines.push("No updates in this range.", "");
  } else {
    for (const u of updates) {
      lines.push(`### ${mdCell(u.title)}`, "", u.body, "");
    }
  }

  return lines.join("\n");
}
