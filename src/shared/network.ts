import { evaluateAccountQuota } from "./quota";
import type {
  MuseAccountRecord,
  NetworkActivityEntry,
  NetworkMember,
  NetworkProject,
  NetworkProjectStatus,
  NetworkTask,
  NetworkTaskStatus,
} from "./types";

export type {
  NetworkActivityEntry,
  NetworkMember,
  NetworkMemberRole,
  NetworkProject,
  NetworkProjectStatus,
  NetworkTask,
  NetworkTaskStatus,
} from "./types";

/**
 * Muse Network: named projects that connect several signed-in Muse
 * accounts as an organized team. Each member account has a responsibility
 * and a role (worker / integrator / coordinator); work is a task board with
 * dependencies. The desktop native engine (macOS + Windows, mirrored)
 * dispatches ready tasks in parallel into a dedicated chat per member for
 * the project, waits for each reply, captures the reply text back onto the
 * board, and finally dispatches an integration task to the integrator whose
 * reply becomes `finalResult`. Result capture is text only: files or media
 * a member produces in its chat are not carried back to the board.
 *
 * This module is the shared model/logic/prompt contract. The native
 * implementations duplicate the prompt wording and validation (the same
 * pattern as group-chat prompts in group-engine.ts / GroupEngine.swift /
 * group_engine.rs); keep all copies in sync.
 *
 * Relay RPC contract consumed by mobile/Android (desktop is the host):
 *   relay.networkList    {} -> { projects: [summary] }
 *   relay.networkGet     { projectId } -> { project }
 *   relay.networkSave    { project } -> { project }
 *   relay.networkDelete  { projectId } -> { ok }
 *   relay.networkRun     { projectId } -> { project }  (async run starts)
 *   relay.networkPlan    { projectId } -> { project }  (async planning)
 *   relay.networkControl { projectId, action, taskId?, accountId? }
 *                        -> { project }
 * where action is "pause" | "resume" | "cancel" | "retryTask" |
 * "reassignTask", and a project summary is
 * { id, name, goal, status, memberCount, taskCounts, updatedAtMs }.
 */

/** Dependency outputs longer than this (total chars) are attached as a file. */
export const NETWORK_INLINE_DEP_LIMIT = 12_000;
export const NETWORK_MAX_MEMBERS = 12;
export const NETWORK_MAX_TASKS = 60;
export const NETWORK_MAX_ACTIVITY = 200;
export const NETWORK_MAX_SKILLS_PER_DISPATCH = 8;

export const NETWORK_PROJECT_STATUSES: NetworkProjectStatus[] = [
  "draft",
  "ready",
  "running",
  "paused",
  "done",
  "failed",
  "cancelled",
];
export const NETWORK_TASK_STATUSES: NetworkTaskStatus[] = [
  "pending",
  "running",
  "done",
  "failed",
  "blocked",
];

let fallbackIdCounter = 0;
export function newNetworkId(prefix = "net"): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c?.randomUUID) return `${prefix}-${c.randomUUID()}`;
  fallbackIdCounter += 1;
  return `${prefix}-${Date.now().toString(36)}-${fallbackIdCounter.toString(36)}-${Math.floor(
    Math.random() * 1e9
  ).toString(36)}`;
}

export function createNetworkProject(
  name: string,
  goal: string,
  nowMs = Date.now(),
  id = newNetworkId("project")
): NetworkProject {
  return {
    id,
    name: name.trim() || "Untitled project",
    goal: goal.trim(),
    status: "draft",
    members: [],
    tasks: [],
    finalResult: "",
    activityLog: [{ atMs: nowMs, message: "Project created." }],
    createdAtMs: nowMs,
    updatedAtMs: nowMs,
  };
}

function asRecord(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === "object" && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
}
function asString(raw: unknown, max = 100_000): string {
  return typeof raw === "string" ? raw.slice(0, max) : "";
}
function asStringArray(raw: unknown, maxItems = 64): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    const s = typeof item === "string" ? item.trim() : "";
    if (s && !out.includes(s)) out.push(s);
    if (out.length >= maxItems) break;
  }
  return out;
}
function asMs(raw: unknown, fallback: number): number {
  return typeof raw === "number" && Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : fallback;
}

/**
 * Sanitizes an untrusted project payload (relay save, persisted store,
 * renderer draft) into the exact contract shape. Unknown fields are
 * dropped, invalid enum values fall back, duplicate members/tasks/deps are
 * removed, and dangling dependency ids are pruned. Structural problems
 * that need a human decision (two integrators, a dependency cycle, a task
 * assigned to a non-member) are left in place for validateNetworkProject
 * to report instead of being silently "fixed".
 */
export function normalizeNetworkProject(raw: unknown, nowMs = Date.now()): NetworkProject {
  const obj = asRecord(raw);
  const id = asString(obj.id, 128).trim() || newNetworkId("project");
  const status = NETWORK_PROJECT_STATUSES.includes(obj.status as NetworkProjectStatus)
    ? (obj.status as NetworkProjectStatus)
    : "draft";

  const members: NetworkMember[] = [];
  const seenAccounts = new Set<string>();
  for (const rawMember of Array.isArray(obj.members) ? obj.members : []) {
    const m = asRecord(rawMember);
    const accountId = asString(m.accountId, 128).trim();
    if (!accountId || seenAccounts.has(accountId)) continue;
    seenAccounts.add(accountId);
    const role =
      m.role === "integrator" || m.role === "coordinator" ? m.role : "worker";
    members.push({
      accountId,
      alias: asString(m.alias, 120).trim(),
      responsibility: asString(m.responsibility, 2_000).trim(),
      role,
      skillIds: asStringArray(m.skillIds, NETWORK_MAX_SKILLS_PER_DISPATCH),
    });
    if (members.length >= NETWORK_MAX_MEMBERS) break;
  }

  const rawTasks = Array.isArray(obj.tasks) ? obj.tasks : [];
  const taskIds = new Set<string>();
  for (const rawTask of rawTasks) {
    const t = asRecord(rawTask);
    const tid = asString(t.id, 128).trim();
    if (tid) taskIds.add(tid);
  }
  const tasks: NetworkTask[] = [];
  const seenTasks = new Set<string>();
  for (const rawTask of rawTasks) {
    const t = asRecord(rawTask);
    const tid = asString(t.id, 128).trim() || newNetworkId("task");
    if (seenTasks.has(tid)) continue;
    seenTasks.add(tid);
    tasks.push({
      id: tid,
      title: asString(t.title, 300).trim(),
      instructions: asString(t.instructions, 20_000).trim(),
      assigneeAccountId: asString(t.assigneeAccountId, 128).trim(),
      dependsOn: asStringArray(t.dependsOn, NETWORK_MAX_TASKS).filter(
        (dep) => dep !== tid && taskIds.has(dep)
      ),
      status: NETWORK_TASK_STATUSES.includes(t.status as NetworkTaskStatus)
        ? (t.status as NetworkTaskStatus)
        : "pending",
      result: asString(t.result, 200_000),
      error: asString(t.error, 4_000),
      skillIds: asStringArray(t.skillIds, NETWORK_MAX_SKILLS_PER_DISPATCH),
    });
    if (tasks.length >= NETWORK_MAX_TASKS) break;
  }

  const activityLog: NetworkActivityEntry[] = [];
  for (const rawEntry of Array.isArray(obj.activityLog) ? obj.activityLog : []) {
    const e = asRecord(rawEntry);
    const message = asString(e.message, 1_000).trim();
    if (!message) continue;
    activityLog.push({ atMs: asMs(e.atMs, nowMs), message });
  }

  const createdAtMs = asMs(obj.createdAtMs, nowMs);
  return {
    id,
    name: asString(obj.name, 200).trim() || "Untitled project",
    goal: asString(obj.goal, 20_000).trim(),
    status,
    members,
    tasks,
    finalResult: asString(obj.finalResult, 200_000),
    activityLog: activityLog.slice(-NETWORK_MAX_ACTIVITY),
    createdAtMs,
    updatedAtMs: asMs(obj.updatedAtMs, createdAtMs),
  };
}

export interface NetworkValidationOptions {
  /** Stricter checks required before a run may start. */
  forRun?: boolean;
  /** Stricter checks required before coordinator planning may start. */
  forPlan?: boolean;
  /** When given, member accounts must exist in this set. */
  accountIds?: ReadonlySet<string> | readonly string[];
  /** When given, referenced skill ids must exist in this set. */
  skillIds?: ReadonlySet<string> | readonly string[];
}

function toSet(v: ReadonlySet<string> | readonly string[] | undefined): Set<string> | null {
  if (!v) return null;
  return v instanceof Set ? new Set(v) : new Set(v);
}

/** Returns human-readable validation errors; empty means valid. */
export function validateNetworkProject(
  project: NetworkProject,
  options: NetworkValidationOptions = {}
): string[] {
  const errors: string[] = [];
  const accountIds = toSet(options.accountIds);
  const skillIds = toSet(options.skillIds);

  if (!project.name.trim()) errors.push("Give the project a name.");
  if ((options.forRun || options.forPlan) && !project.goal.trim()) {
    errors.push("Describe the project goal/brief first.");
  }
  if (project.members.length === 0) {
    errors.push("Add at least one member account to the team.");
  }
  const integrators = project.members.filter((m) => m.role === "integrator");
  const coordinators = project.members.filter((m) => m.role === "coordinator");
  if (integrators.length > 1) {
    errors.push("Choose exactly one integrator; the others should be workers or the coordinator.");
  }
  if (coordinators.length > 1) {
    errors.push("Choose at most one coordinator.");
  }
  if (options.forRun && integrators.length !== 1) {
    errors.push("Choose one integrator member to combine everyone's work before running.");
  }
  if (options.forPlan && coordinators.length !== 1) {
    errors.push("Choose one coordinator member to propose the task breakdown first.");
  }
  for (const member of project.members) {
    if (accountIds && !accountIds.has(member.accountId)) {
      errors.push(`Member account ${member.alias || member.accountId} no longer exists.`);
    }
    if (skillIds) {
      for (const sid of member.skillIds) {
        if (!skillIds.has(sid)) errors.push(`A skill attached to ${member.alias || member.accountId} no longer exists.`);
      }
    }
  }

  const memberIds = new Set(project.members.map((m) => m.accountId));
  const taskIds = new Set(project.tasks.map((t) => t.id));
  if (options.forRun && project.tasks.length === 0) {
    errors.push("Add at least one task (or use Auto-plan) before running.");
  }
  for (const task of project.tasks) {
    const label = task.title.trim() || "Untitled task";
    if (!task.title.trim()) errors.push("Every task needs a title.");
    if ((options.forRun || task.status !== "pending") && !task.instructions.trim()) {
      errors.push(`Task "${label}" needs instructions.`);
    }
    if (!task.assigneeAccountId || !memberIds.has(task.assigneeAccountId)) {
      errors.push(`Task "${label}" is not assigned to a team member.`);
    }
    for (const dep of task.dependsOn) {
      if (!taskIds.has(dep)) errors.push(`Task "${label}" depends on a task that no longer exists.`);
      if (dep === task.id) errors.push(`Task "${label}" cannot depend on itself.`);
    }
    if (skillIds) {
      for (const sid of task.skillIds) {
        if (!skillIds.has(sid)) errors.push(`A skill attached to task "${label}" no longer exists.`);
      }
    }
  }
  const cycle = findDependencyCycle(project.tasks);
  if (cycle.length > 0) {
    const titles = cycle.map(
      (id) => project.tasks.find((t) => t.id === id)?.title.trim() || id
    );
    errors.push(`Task dependencies form a cycle: ${titles.join(" -> ")}. Remove one dependency.`);
  }
  return errors;
}

/** Returns one dependency cycle as task ids, or [] when acyclic. */
export function findDependencyCycle(tasks: readonly NetworkTask[]): string[] {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const state = new Map<string, "visiting" | "done">();
  const stack: string[] = [];
  const visit = (id: string): string[] => {
    const s = state.get(id);
    if (s === "done") return [];
    if (s === "visiting") return stack.slice(stack.indexOf(id)).concat(id);
    const task = byId.get(id);
    if (!task) return [];
    state.set(id, "visiting");
    stack.push(id);
    for (const dep of task.dependsOn) {
      const found = visit(dep);
      if (found.length > 0) return found;
    }
    stack.pop();
    state.set(id, "done");
    return [];
  };
  for (const task of tasks) {
    const found = visit(task.id);
    if (found.length > 0) return found;
  }
  return [];
}

export function networkTaskCounts(project: NetworkProject): Record<NetworkTaskStatus, number> {
  const counts: Record<NetworkTaskStatus, number> = {
    pending: 0,
    running: 0,
    done: 0,
    failed: 0,
    blocked: 0,
  };
  for (const task of project.tasks) counts[task.status] += 1;
  return counts;
}

export interface NetworkProjectSummary {
  id: string;
  name: string;
  goal: string;
  status: NetworkProjectStatus;
  memberCount: number;
  taskCounts: Record<NetworkTaskStatus, number>;
  updatedAtMs: number;
}

export function summarizeNetworkProject(project: NetworkProject): NetworkProjectSummary {
  return {
    id: project.id,
    name: project.name,
    goal: project.goal,
    status: project.status,
    memberCount: project.members.length,
    taskCounts: networkTaskCounts(project),
    updatedAtMs: project.updatedAtMs,
  };
}

/** Pending tasks whose dependencies are all done; safe to dispatch now. */
export function readyNetworkTasks(project: NetworkProject): NetworkTask[] {
  const byId = new Map(project.tasks.map((t) => [t.id, t]));
  return project.tasks.filter(
    (task) =>
      task.status === "pending" &&
      task.dependsOn.every((dep) => byId.get(dep)?.status === "done")
  );
}

/**
 * Pending tasks that can never run until a human intervenes, mapped to the
 * reason: a dependency failed/blocked (directly or transitively) or is
 * missing. The engine marks these blocked with this reason.
 */
export function dependencyBlockers(project: NetworkProject): Map<string, string> {
  const byId = new Map(project.tasks.map((t) => [t.id, t]));
  const blockers = new Map<string, string>();
  let changed = true;
  while (changed) {
    changed = false;
    for (const task of project.tasks) {
      if (task.status !== "pending" || blockers.has(task.id)) continue;
      for (const depId of task.dependsOn) {
        const dep = byId.get(depId);
        if (!dep) {
          blockers.set(task.id, "A dependency task no longer exists.");
          changed = true;
          break;
        }
        if (dep.status === "failed" || dep.status === "blocked") {
          blockers.set(
            task.id,
            `Waiting on "${dep.title.trim() || "a dependency"}" which is ${dep.status}. Retry or reassign that task, then retry this one.`
          );
          changed = true;
          break;
        }
        if (dep.status === "pending" && blockers.has(depId)) {
          blockers.set(
            task.id,
            `Waiting on "${dep.title.trim() || "a dependency"}" which is itself blocked.`
          );
          changed = true;
          break;
        }
      }
    }
  }
  return blockers;
}

export function appendNetworkActivity(
  project: NetworkProject,
  message: string,
  nowMs = Date.now()
): NetworkProject {
  const entry = { atMs: nowMs, message: message.trim().slice(0, 1_000) };
  return {
    ...project,
    activityLog: [...project.activityLog, entry].slice(-NETWORK_MAX_ACTIVITY),
    updatedAtMs: nowMs,
  };
}

/** Skill ids for one dispatch: member skills + task skills, deduped, capped. */
export function dispatchSkillIds(member: NetworkMember, task: NetworkTask): string[] {
  const out: string[] = [];
  for (const sid of [...member.skillIds, ...task.skillIds]) {
    if (sid && !out.includes(sid)) out.push(sid);
    if (out.length >= NETWORK_MAX_SKILLS_PER_DISPATCH) break;
  }
  return out;
}

export interface NetworkQuotaWarning {
  accountId: string;
  alias: string;
  level: "blocked" | "warn";
  message: string;
}

/**
 * Quota/sign-in warnings for the team, from the same account quota data
 * group-chat auto-routing uses. "blocked" members cannot be dispatched to;
 * the engine marks their tasks blocked with this reason.
 */
export function networkQuotaWarnings(
  project: NetworkProject,
  accounts: readonly MuseAccountRecord[]
): NetworkQuotaWarning[] {
  const warnings: NetworkQuotaWarning[] = [];
  for (const member of project.members) {
    const acc = accounts.find((a) => a.id === member.accountId);
    const alias = member.alias || acc?.alias || member.accountId;
    if (!acc) {
      warnings.push({
        accountId: member.accountId,
        alias,
        level: "blocked",
        message: `${alias}: account no longer exists.`,
      });
      continue;
    }
    if (acc.authState === "logged_out") {
      warnings.push({
        accountId: member.accountId,
        alias,
        level: "blocked",
        message: `${alias} is signed out. Sign in to that account, then retry its tasks.`,
      });
      continue;
    }
    const quota = evaluateAccountQuota(acc);
    if (quota.depleted) {
      warnings.push({
        accountId: member.accountId,
        alias,
        level: "blocked",
        message: `${alias} is out of quota. Reassign its tasks or wait for quota to reset, then retry.`,
      });
    } else if (!quota.stickyOk || quota.effectiveUsedPercent >= 85) {
      warnings.push({
        accountId: member.accountId,
        alias,
        level: "warn",
        message: `${alias} is low on quota (${quota.effectiveUsedPercent}% used); long tasks may not finish.`,
      });
    }
  }
  return warnings;
}

// ------------------------------------------------------------------ Prompts
// Canonical wording; the macOS/Windows native builders duplicate these
// templates. Keep all copies in sync.

export interface NetworkDepOutput {
  title: string;
  result: string;
}

export function depOutputsText(outputs: readonly NetworkDepOutput[]): string {
  return outputs
    .map((o) => `### Output of "${o.title.trim() || "dependency"}"\n\n${o.result.trim()}`)
    .join("\n\n");
}

/** True when dependency outputs are too large to inline into the prompt. */
export function shouldAttachDepFile(outputs: readonly NetworkDepOutput[]): boolean {
  return depOutputsText(outputs).length > NETWORK_INLINE_DEP_LIMIT;
}

export function networkDepFileName(project: NetworkProject, task: NetworkTask): string {
  const slug = `${project.name}-${task.title}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return `muse-network-inputs-${slug || "task"}.md`;
}

export function buildDepOutputsFile(
  project: NetworkProject,
  task: NetworkTask,
  outputs: readonly NetworkDepOutput[]
): string {
  return [
    `# Muse Network inputs for "${task.title.trim()}"`,
    "",
    `Project: ${project.name}`,
    "",
    "These are the completed outputs of the tasks this task depends on. Read them before starting.",
    "",
    depOutputsText(outputs),
    "",
  ].join("\n");
}

function memberLine(member: NetworkMember): string {
  const alias = member.alias.trim() || member.accountId;
  const resp = member.responsibility.trim();
  return resp ? `${alias} (${member.role}): ${resp}` : `${alias} (${member.role})`;
}

export function buildNetworkTaskPrompt(params: {
  project: NetworkProject;
  member: NetworkMember;
  task: NetworkTask;
  depOutputs: readonly NetworkDepOutput[];
  /** Set when dep outputs were attached as this file instead of inlined. */
  depFileName?: string | null;
  /** Names of skill files attached with this message. */
  attachedSkillNames?: readonly string[];
  /** Skill contents inlined because file attachment was unavailable. */
  inlineSkills?: ReadonlyArray<{ name: string; content: string }>;
}): string {
  const { project, member, task, depOutputs } = params;
  const sections: string[] = [
    `[Muse Network] You are "${member.alias.trim() || member.accountId}", the ${member.role} on the project team "${project.name}". This chat is your dedicated project chat; other members are working in their own chats in parallel.`,
    `[Project goal / brief]\n${project.goal.trim()}`,
  ];
  if (member.responsibility.trim()) {
    sections.push(`[Your responsibility]\n${member.responsibility.trim()}`);
  }
  const skillNames = (params.attachedSkillNames ?? []).filter((n) => n.trim());
  if (skillNames.length > 0) {
    sections.push(
      `[Attached skills] The attached skill file(s) ${skillNames
        .map((n) => `"${n.replace(/"/g, "'")}"`)
        .join(", ")} contain instructions for this work. Read and follow them.`
    );
  }
  for (const skill of params.inlineSkills ?? []) {
    if (skill.content.trim()) {
      sections.push(`[Skill: "${skill.name.trim()}"]\n${skill.content.trim()}`);
    }
  }
  if (depOutputs.length > 0) {
    if (params.depFileName) {
      sections.push(
        `[Dependency outputs] The outputs of the tasks you depend on are in the attached file "${params.depFileName}". Read that file before starting; build on those outputs instead of redoing them.`
      );
    } else {
      sections.push(
        `[Dependency outputs] Build on these completed outputs instead of redoing them:\n\n${depOutputsText(depOutputs)}`
      );
    }
  }
  sections.push(`[Your task: ${task.title.trim()}]\n${task.instructions.trim()}`);
  sections.push(
    "Reply with the complete result of this task as text. Your reply text is captured back to the project board and handed to the integrator and to tasks that depend on you, so make it self-contained: include the actual deliverable, key decisions, and anything the next member must know. Do not ask follow-up questions; if something is ambiguous, state your assumption and continue."
  );
  return sections.join("\n\n");
}

export function buildNetworkIntegrationPrompt(params: {
  project: NetworkProject;
  member: NetworkMember;
  outputs: readonly NetworkDepOutput[];
  depFileName?: string | null;
  attachedSkillNames?: readonly string[];
  inlineSkills?: ReadonlyArray<{ name: string; content: string }>;
}): string {
  const { project, member, outputs } = params;
  const sections: string[] = [
    `[Muse Network] You are "${member.alias.trim() || member.accountId}", the integrator on the project team "${project.name}". Every worker task is done; combine everyone's work into the final result. This chat is your dedicated project chat.`,
    `[Project goal / brief]\n${project.goal.trim()}`,
  ];
  if (member.responsibility.trim()) {
    sections.push(`[Your responsibility]\n${member.responsibility.trim()}`);
  }
  const skillNames = (params.attachedSkillNames ?? []).filter((n) => n.trim());
  if (skillNames.length > 0) {
    sections.push(
      `[Attached skills] The attached skill file(s) ${skillNames
        .map((n) => `"${n.replace(/"/g, "'")}"`)
        .join(", ")} contain instructions for this work. Read and follow them.`
    );
  }
  for (const skill of params.inlineSkills ?? []) {
    if (skill.content.trim()) {
      sections.push(`[Skill: "${skill.name.trim()}"]\n${skill.content.trim()}`);
    }
  }
  if (outputs.length > 0) {
    if (params.depFileName) {
      sections.push(
        `[Team outputs] Every member's task output is in the attached file "${params.depFileName}". Read that file before integrating.`
      );
    } else {
      sections.push(`[Team outputs]\n\n${depOutputsText(outputs)}`);
    }
  }
  sections.push(
    "[Integration task]\nIntegrate all team outputs into one final, complete result that fulfills the project goal. Resolve disagreements and inconsistencies, fill gaps, remove duplication, and keep the concrete deliverables (text, code, plans, data) rather than summarizing them away. Reply with the final result as self-contained text; your reply is captured as the project's final result. Do not ask follow-up questions; state any assumption you had to make."
  );
  return sections.join("\n\n");
}

export function buildNetworkPlanPrompt(project: NetworkProject): string {
  const roster = project.members
    .map((m) => `- accountId "${m.accountId}" — ${memberLine(m)}`)
    .join("\n");
  return [
    `[Muse Network] You are the coordinator of the project team "${project.name}". Break the project goal into a task board for the team below. Do not do the work yourself; only propose the breakdown. A human will review and edit your proposal before anything runs.`,
    `[Project goal / brief]\n${project.goal.trim()}`,
    `[Team members]\n${roster}`,
    [
      "Reply with ONE fenced JSON code block and nothing else, in exactly this shape:",
      "```json",
      '{"tasks":[{"key":"t1","title":"Short task title","instructions":"Complete, self-contained instructions for the assignee","assigneeAccountId":"<accountId from the roster>","dependsOnKeys":[],"skillIds":[]}]}',
      "```",
      "Rules:",
      "- Assign each task to the member whose responsibility fits best. The integrator's own work is added automatically afterwards, so do not create an integration task; you may still assign the integrator or coordinator a normal task when they are the right owner.",
      "- Use dependsOnKeys only when a task truly needs another task's output; independent tasks run in parallel.",
      "- Keep the board small and executable (usually 3-10 tasks). Instructions must be self-contained because each member works in a separate chat and only receives the goal, their responsibility, their task, and their dependencies' outputs.",
      "- Leave skillIds empty unless you were given skill ids in the brief.",
    ].join("\n"),
  ].join("\n\n");
}

export interface ParsedNetworkPlan {
  tasks: NetworkTask[];
  /** Set when nothing usable could be parsed. */
  error: string;
}

/**
 * Parses a coordinator reply into draft tasks. Primary format is the JSON
 * block buildNetworkPlanPrompt asks for; the fallback accepts one task per
 * line as "- Title | Assignee alias | instructions". Unknown assignees
 * fall back to the first worker (or integrator/coordinator), dependency
 * keys that don't resolve are dropped, and dependency cycles are broken
 * by dropping the edge that closes the cycle. Parsed tasks are always
 * pending drafts; planning never runs anything.
 */
export function parseNetworkPlanReply(
  text: string,
  project: NetworkProject,
  idFactory: () => string = () => newNetworkId("task")
): ParsedNetworkPlan {
  const fallbackAssignee =
    project.members.find((m) => m.role === "worker")?.accountId ??
    project.members.find((m) => m.role === "integrator")?.accountId ??
    project.members[0]?.accountId ??
    "";
  const resolveAssignee = (raw: unknown): string => {
    const value = typeof raw === "string" ? raw.trim() : "";
    if (!value) return fallbackAssignee;
    const byId = project.members.find((m) => m.accountId === value);
    if (byId) return byId.accountId;
    const byAlias = project.members.find(
      (m) => m.alias.trim().toLowerCase() === value.toLowerCase()
    );
    return byAlias?.accountId ?? fallbackAssignee;
  };

  interface RawPlanTask {
    key: string;
    title: string;
    instructions: string;
    assignee: string;
    dependsOnKeys: string[];
    skillIds: string[];
  }
  const rawTasks: RawPlanTask[] = [];

  const jsonText = extractJsonBlock(text);
  if (jsonText) {
    try {
      const parsed = JSON.parse(jsonText) as unknown;
      const list = Array.isArray(parsed)
        ? parsed
        : Array.isArray(asRecord(parsed).tasks)
          ? (asRecord(parsed).tasks as unknown[])
          : [];
      list.forEach((item, idx) => {
        const t = asRecord(item);
        const title = asString(t.title, 300).trim();
        const instructions = asString(t.instructions, 20_000).trim();
        if (!title && !instructions) return;
        rawTasks.push({
          key: asString(t.key, 64).trim() || `t${idx + 1}`,
          title: title || instructions.slice(0, 80),
          instructions: instructions || title,
          assignee: resolveAssignee(t.assigneeAccountId ?? t.assignee),
          dependsOnKeys: asStringArray(t.dependsOnKeys ?? t.dependsOn, NETWORK_MAX_TASKS),
          skillIds: asStringArray(t.skillIds, NETWORK_MAX_SKILLS_PER_DISPATCH),
        });
      });
    } catch {
      // Fall through to the line format below.
    }
  }

  if (rawTasks.length === 0) {
    for (const line of text.split(/\r?\n/)) {
      const m = line.match(/^\s*(?:[-*•]|\d+[.)])\s+(.+)$/);
      if (!m) continue;
      const parts = m[1].split("|").map((p) => p.trim());
      if (parts.length < 2 || !parts[0]) continue;
      const [title, second, ...rest] = parts;
      const assigneeKnown = project.members.some(
        (member) =>
          member.accountId === second ||
          member.alias.trim().toLowerCase() === second.toLowerCase()
      );
      rawTasks.push({
        key: `t${rawTasks.length + 1}`,
        title: title.slice(0, 300),
        instructions: (assigneeKnown ? rest.join(" | ") : [second, ...rest].join(" | ")) || title,
        assignee: assigneeKnown ? resolveAssignee(second) : fallbackAssignee,
        dependsOnKeys: [],
        skillIds: [],
      });
      if (rawTasks.length >= NETWORK_MAX_TASKS) break;
    }
  }

  if (rawTasks.length === 0) {
    return {
      tasks: [],
      error:
        "The coordinator reply did not contain a usable task breakdown (no JSON task block or task list was found). Nothing was added; try Auto-plan again or add tasks manually.",
    };
  }

  const idByKey = new Map<string, string>();
  for (const raw of rawTasks.slice(0, NETWORK_MAX_TASKS)) {
    if (!idByKey.has(raw.key)) idByKey.set(raw.key, idFactory());
  }
  const tasks: NetworkTask[] = rawTasks.slice(0, NETWORK_MAX_TASKS).map((raw) => ({
    id: idByKey.get(raw.key) as string,
    title: raw.title,
    instructions: raw.instructions,
    assigneeAccountId: raw.assignee,
    dependsOn: raw.dependsOnKeys
      .map((key) => idByKey.get(key))
      .filter((id): id is string => Boolean(id)),
    status: "pending",
    result: "",
    error: "",
    skillIds: raw.skillIds,
  }));
  // Drop self-deps and break cycles edge by edge.
  for (const task of tasks) {
    task.dependsOn = task.dependsOn.filter((dep) => dep !== task.id);
  }
  let guard = 0;
  while (findDependencyCycle(tasks).length > 0 && guard < NETWORK_MAX_TASKS * 2) {
    guard += 1;
    const cycle = findDependencyCycle(tasks);
    const last = tasks.find((t) => t.id === cycle[cycle.length - 2]);
    const first = cycle[0];
    if (!last) break;
    last.dependsOn = last.dependsOn.filter((dep) => dep !== first);
  }
  return { tasks, error: "" };
}

function extractJsonBlock(text: string): string | null {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced && /[[{]/.test(fenced[1])) return fenced[1].trim();
  const start = text.search(/[[{]/);
  if (start < 0) return null;
  const end = Math.max(text.lastIndexOf("}"), text.lastIndexOf("]"));
  if (end <= start) return null;
  return text.slice(start, end + 1);
}

// ------------------------------------------------------------------ Controls

export type NetworkControlAction =
  | "pause"
  | "resume"
  | "cancel"
  | "retryTask"
  | "reassignTask";

export interface NetworkControlResult {
  project: NetworkProject;
  /** True when the engine should be (re)started after this transition. */
  shouldRun: boolean;
  error: string;
}

/**
 * Pure status transitions for run controls, shared by the desktop UI
 * logic/tests; the native engine applies the same rules and owns the
 * actual dispatch loop. Pause only stops new dispatches (running tasks
 * finish); cancel marks running tasks blocked so they can be retried;
 * retry/reassign reset a failed/blocked task to pending, and retrying a
 * worker after integration clears finalResult so integration re-runs.
 */
export function applyNetworkControl(
  project: NetworkProject,
  action: NetworkControlAction,
  opts: { taskId?: string; accountId?: string; nowMs?: number } = {}
): NetworkControlResult {
  const nowMs = opts.nowMs ?? Date.now();
  const fail = (error: string): NetworkControlResult => ({ project, shouldRun: false, error });
  const next: NetworkProject = {
    ...project,
    members: project.members.map((m) => ({ ...m, skillIds: [...m.skillIds] })),
    tasks: project.tasks.map((t) => ({ ...t, dependsOn: [...t.dependsOn], skillIds: [...t.skillIds] })),
    activityLog: [...project.activityLog],
  };
  const note = (message: string) => {
    next.activityLog = [...next.activityLog, { atMs: nowMs, message }].slice(
      -NETWORK_MAX_ACTIVITY
    );
    next.updatedAtMs = nowMs;
  };

  switch (action) {
    case "pause": {
      if (next.status !== "running") return fail("Only a running project can be paused.");
      next.status = "paused";
      note("Run paused. Tasks already running will finish; no new tasks will start.");
      return { project: next, shouldRun: false, error: "" };
    }
    case "resume": {
      if (next.status !== "paused") return fail("Only a paused project can be resumed.");
      next.status = "running";
      note("Run resumed.");
      return { project: next, shouldRun: true, error: "" };
    }
    case "cancel": {
      if (next.status !== "running" && next.status !== "paused") {
        return fail("Only a running or paused project can be cancelled.");
      }
      next.status = "cancelled";
      for (const task of next.tasks) {
        if (task.status === "running") {
          task.status = "blocked";
          task.error = "Run cancelled by the user before this task finished. Retry to run it again.";
        }
      }
      note("Run cancelled. Unfinished tasks can be retried.");
      return { project: next, shouldRun: false, error: "" };
    }
    case "retryTask": {
      const task = next.tasks.find((t) => t.id === opts.taskId);
      if (!task) return fail("Task not found.");
      if (task.status === "running") return fail("That task is already running.");
      if (task.status === "done" && next.status === "running") {
        return fail("Wait for the current run to finish before retrying a completed task.");
      }
      task.status = "pending";
      task.result = "";
      task.error = "";
      // Downstream blocked tasks become retryable once their dependency is
      // pending again; reset them so the engine can dispatch them in order.
      for (const other of next.tasks) {
        if (other.status === "blocked" && other.dependsOn.includes(task.id)) {
          other.status = "pending";
          other.error = "";
        }
      }
      if (next.finalResult) {
        next.finalResult = "";
        note("Final result cleared because a task is being retried; integration will run again.");
      }
      next.status = "running";
      note(`Retrying task "${task.title.trim() || "Untitled task"}".`);
      return { project: next, shouldRun: true, error: "" };
    }
    case "reassignTask": {
      const task = next.tasks.find((t) => t.id === opts.taskId);
      if (!task) return fail("Task not found.");
      if (task.status === "running") {
        return fail("That task is running; pause or cancel the run before reassigning it.");
      }
      const member = next.members.find((m) => m.accountId === opts.accountId);
      if (!member) return fail("Choose a team member to reassign the task to.");
      task.assigneeAccountId = member.accountId;
      if (task.status === "failed" || task.status === "blocked") {
        task.status = "pending";
        task.error = "";
      }
      note(
        `Task "${task.title.trim() || "Untitled task"}" reassigned to ${member.alias.trim() || member.accountId}.`
      );
      return { project: next, shouldRun: next.status === "running", error: "" };
    }
    default:
      return fail(`Unknown control action: ${String(action)}`);
  }
}

/**
 * Status the engine settles on when no task is running and none is ready:
 * done only when every task is done and a final result was captured;
 * failed when anything failed/blocked or integration produced no result.
 */
export function settleNetworkStatus(project: NetworkProject): NetworkProjectStatus {
  if (project.status === "paused" || project.status === "cancelled") return project.status;
  const counts = networkTaskCounts(project);
  if (counts.running > 0 || readyNetworkTasks(project).length > 0) return "running";
  if (project.tasks.length > 0 && counts.done === project.tasks.length) {
    return project.finalResult.trim() ? "done" : "failed";
  }
  if (counts.failed > 0 || counts.blocked > 0) return "failed";
  return project.tasks.length === 0 ? "draft" : "ready";
}
