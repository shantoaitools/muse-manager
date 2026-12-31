import test from "node:test";
import assert from "node:assert/strict";
import {
  BUSINESS_TEAM_TEMPLATES,
  EXPERT_TEMPLATES,
  WORKFLOW_TEMPLATES,
  addAudit,
  completionForExpert,
  currentTaskForExpert,
  computeNextRun,
  createNetworkOpsState,
  dateRangePreset,
  dueSchedules,
  exportOpsReport,
  filterExperts,
  missingBusinessTeamTemplates,
  normalizeNetworkOpsState,
  opsHealth,
} from "../shared/network-ops";
import type { NetworkOpsState, OpsSchedule } from "../shared/network-ops";
import { createNetworkProject } from "../shared/network";
import type { NetworkProject } from "../shared/types";

const NOW = Date.UTC(2026, 0, 15, 12, 0, 0); // 2026-01-15T12:00:00Z (Thursday)

function schedule(partial: Partial<OpsSchedule> = {}): OpsSchedule {
  return {
    id: "sched-1",
    title: "Daily brief",
    instructions: "Summarize yesterday.",
    expertId: "expert-1",
    businessId: "biz-1",
    cadence: "daily",
    time: "09:00",
    weekday: null,
    timezone: "UTC",
    enabled: true,
    lastRunMs: null,
    nextRunMs: null,
    lastResult: "",
    missedPolicy: "skip",
    ...partial,
  };
}

function stateWith(partial: Partial<NetworkOpsState> = {}): NetworkOpsState {
  return { ...createNetworkOpsState(NOW), ...partial };
}

test("createNetworkOpsState returns an empty version-1 state with safe defaults", () => {
  const state = createNetworkOpsState(NOW);
  assert.equal(state.version, 1);
  assert.deepEqual(state.businesses, []);
  assert.deepEqual(state.experts, []);
  assert.deepEqual(state.records, []);
  assert.equal(state.settings.autonomy, "manual");
  assert.equal(state.settings.killSwitch, false);
  assert.equal(state.settings.missedPolicy, "skip");
});

test("normalize sanitizes garbage, caps lists, dedupes ids, and fixes enums", () => {
  const many = Array.from({ length: 300 }, (_, i) => ({
    id: `expert-${i}`,
    name: `Expert ${i}`,
  }));
  const state = normalizeNetworkOpsState(
    {
      version: 99,
      businesses: [
        { id: "biz-1", name: "  Acme  ", logo: "🚀", createdAtMs: NOW, extra: "drop me" },
        { id: "biz-1", name: "Duplicate" },
        "nonsense",
      ],
      experts: [
        {
          id: "expert-1",
          name: "Ada",
          title: "Ops",
          accountId: "acc-1",
          skillIds: ["s1", "s1", " s2 ", 42],
          businessIds: ["biz-1", "biz-1"],
          shared: "yes",
          paused: true,
          role: "boss",
          createdAtMs: "soon",
        },
        ...many,
      ],
      schedules: [
        {
          id: "sched-1",
          title: "Weekly",
          cadence: "weekly",
          time: "25:99",
          weekday: 9,
          timezone: "Not/AZone",
          missedPolicy: "later",
        },
        { id: "sched-2", cadence: "hourly", time: "8:05", timezone: "Asia/Dhaka" },
      ],
      decisions: [{ id: "d1", title: "Ship?", status: "maybe", decidedAtMs: NOW }],
      records: [
        { id: "r1", title: "Done thing", status: "completed", priority: "critical" },
        { id: "r2", title: "Bad", status: "???", priority: "medium" },
      ],
      audit: [{ id: "a1", action: "" }, { id: "a2", action: "created", actor: "" }],
      settings: {
        autonomy: "yolo",
        killSwitch: true,
        heartbeatMinutes: 1,
        qualityMaxRework: 99,
        timezone: "Bogus/Zone",
      },
      unknownTopLevel: true,
    },
    NOW
  );

  assert.equal(state.version, 1);
  assert.equal(state.businesses.length, 2); // duplicate dropped, junk gets a fallback entry
  assert.equal(state.businesses[0].name, "Acme");
  assert.equal("extra" in state.businesses[0], false);

  assert.equal(state.experts.length, 200); // capped
  const ada = state.experts[0];
  assert.deepEqual(ada.skillIds, ["s1", "s2"]);
  assert.deepEqual(ada.businessIds, ["biz-1"]);
  assert.equal(ada.shared, false);
  assert.equal(ada.paused, true);
  assert.equal(ada.pausedAtMs, NOW);
  assert.equal(ada.role, "worker");
  assert.equal(ada.createdAtMs, NOW);

  assert.equal(state.schedules[0].time, "09:00");
  assert.equal(state.schedules[0].weekday, null);
  assert.equal(state.schedules[0].timezone, "");
  assert.equal(state.schedules[0].missedPolicy, "skip");
  assert.equal(state.schedules[1].cadence, "daily");
  assert.equal(state.schedules[1].time, "08:05");
  assert.equal(state.schedules[1].timezone, "Asia/Dhaka");

  assert.equal(state.decisions[0].status, "pending");
  assert.equal(state.decisions[0].decidedAtMs, null);
  assert.equal(state.records[0].status, "done");
  assert.equal(state.records[0].priority, "urgent");
  assert.equal(state.records[1].status, "pending");
  assert.equal(state.records[1].priority, "normal");

  assert.equal(state.audit.length, 1);
  assert.equal(state.audit[0].actor, "system");

  assert.equal(state.settings.autonomy, "manual");
  assert.equal(state.settings.killSwitch, true);
  assert.equal(state.settings.heartbeatMinutes, 5);
  assert.equal(state.settings.qualityMaxRework, 10);
  assert.notEqual(state.settings.timezone, "Bogus/Zone");
});

test("normalize of null/undefined yields a usable empty state", () => {
  for (const raw of [null, undefined, 42, "x", []]) {
    const state = normalizeNetworkOpsState(raw, NOW);
    assert.equal(state.version, 1);
    assert.deepEqual(state.experts, []);
    assert.equal(state.settings.killSwitch, false);
  }
});

test("expert templates: at least 15, unique, fully described", () => {
  assert.ok(EXPERT_TEMPLATES.length >= 15);
  assert.equal(new Set(EXPERT_TEMPLATES.map((t) => t.id)).size, EXPERT_TEMPLATES.length);
  for (const template of EXPERT_TEMPLATES) {
    assert.ok(template.title.trim(), template.id);
    assert.ok(template.responsibility.trim().length > 20, template.id);
    assert.ok(template.department.trim(), template.id);
    assert.ok(template.icon.trim(), template.id);
  }
  assert.ok(WORKFLOW_TEMPLATES.length >= 4);
  for (const workflow of WORKFLOW_TEMPLATES) {
    assert.ok(workflow.name.trim() && workflow.description.trim());
    assert.ok(workflow.steps.length >= 3);
  }
});

test("business team templates: the exact 15 screenshot experts", () => {
  assert.deepEqual(BUSINESS_TEAM_TEMPLATES.map((t) => t.name), [
    "Sales & Offer Expert",
    "PA (Personal Assistant)",
    "POS Expert",
    "SEO Expert",
    "Ads Expert",
    "Tracking Expert",
    "Daily Audit Expert",
    "Customer Care Expert",
    "HR Expert",
    "Shopify Store Expert",
    "Creative Expert",
    "UI/UX Expert",
    "Automation Expert",
    "Website & Hosting Expert",
    "CRO Expert",
  ]);
  assert.equal(new Set(BUSINESS_TEAM_TEMPLATES.map((t) => t.id)).size, 15);
  for (const template of BUSINESS_TEAM_TEMPLATES) {
    assert.ok(template.responsibility.trim().length > 20, template.id);
    assert.ok(template.department.trim() && template.icon.trim(), template.id);
  }
});

test("missingBusinessTeamTemplates skips experts already present by name or title", () => {
  assert.equal(missingBusinessTeamTemplates([]).length, 15);
  const missing = missingBusinessTeamTemplates([
    { name: "seo expert", title: "SEO" },
    { name: "Someone", title: "CRO Expert" },
    { name: "Unrelated", title: "Other" },
  ]);
  assert.equal(missing.length, 13);
  assert.ok(!missing.some((t) => t.id === "seo-expert" || t.id === "cro-expert"));
  const all = BUSINESS_TEAM_TEMPLATES.map((t) => ({ name: t.name, title: t.title }));
  assert.deepEqual(missingBusinessTeamTemplates(all), []);
});

test("currentTaskForExpert prefers running, then newest pending, else null", () => {
  const state = normalizeNetworkOpsState(
    {
      experts: [{ id: "expert-1", name: "Ada", accountId: "acc-1" }],
      records: [
        { id: "r1", expertId: "expert-1", title: "Old pending", status: "pending", createdAtMs: NOW - 5000 },
        { id: "r2", expertId: "expert-1", title: "Running now", status: "running", createdAtMs: NOW - 9000 },
        { id: "r3", expertId: "expert-1", title: "New pending", status: "pending", createdAtMs: NOW - 1000 },
        { id: "r4", expertId: "expert-1", title: "Finished", status: "done", createdAtMs: NOW },
        { id: "r5", expertId: "someone-else", title: "Not mine", status: "running", createdAtMs: NOW },
      ],
    },
    NOW
  );
  assert.deepEqual(currentTaskForExpert(state, "expert-1"), {
    title: "Running now",
    status: "running",
  });
  const pendingOnly = normalizeNetworkOpsState(
    {
      experts: [{ id: "expert-1", name: "Ada", accountId: "acc-1" }],
      records: [
        { id: "r1", expertId: "expert-1", title: "Old pending", status: "pending", createdAtMs: NOW - 5000 },
        { id: "r3", accountId: "acc-1", title: "New pending", status: "pending", createdAtMs: NOW - 1000 },
      ],
    },
    NOW
  );
  assert.deepEqual(currentTaskForExpert(pendingOnly, pendingOnly.experts[0]), {
    title: "New pending",
    status: "pending",
  });
  assert.equal(currentTaskForExpert(stateWith(), "expert-1"), null);
  // Live project task assigned to the expert's account counts too.
  const project: NetworkProject = {
    ...createNetworkProject("Launch", "Ship it", NOW, "project-9"),
    updatedAtMs: NOW,
    tasks: [
      { id: "t1", title: "Project running", instructions: "", assigneeAccountId: "acc-1", dependsOn: [], status: "running", result: "", error: "", skillIds: [] },
      { id: "t2", title: "Other account", instructions: "", assigneeAccountId: "acc-2", dependsOn: [], status: "running", result: "", error: "", skillIds: [] },
    ],
  };
  assert.deepEqual(currentTaskForExpert(pendingOnly, "expert-1", [project]), {
    title: "Project running",
    status: "running",
  });
});

test("completionForExpert: no records means percent null, not zero", () => {
  const state = stateWith();
  const expert = normalizeNetworkOpsState(
    { experts: [{ id: "expert-1", name: "Ada", accountId: "acc-1" }] },
    NOW
  ).experts[0];
  assert.deepEqual(completionForExpert(state, expert), { done: 0, total: 0, percent: null });
  assert.deepEqual(completionForExpert(state, "expert-1", null, 0, NOW), {
    done: 0,
    total: 0,
    percent: null,
  });
});

test("completionForExpert counts records in range and dedupes project tasks", () => {
  const base = normalizeNetworkOpsState(
    {
      experts: [{ id: "expert-1", name: "Ada", accountId: "acc-1" }],
      records: [
        { id: "r1", taskId: "t1", expertId: "expert-1", status: "done", createdAtMs: NOW - 1000, completedAtMs: NOW - 500 },
        { id: "r2", expertId: "expert-1", status: "failed", createdAtMs: NOW - 1000, completedAtMs: NOW - 400 },
        { id: "r3", expertId: "expert-1", status: "done", createdAtMs: NOW - 10 * 86400000, completedAtMs: NOW - 10 * 86400000 },
        { id: "r4", expertId: "someone-else", status: "done", createdAtMs: NOW, completedAtMs: NOW },
        { id: "r5", accountId: "acc-1", status: "done", createdAtMs: NOW, completedAtMs: NOW },
      ],
    },
    NOW
  );
  const expert = base.experts[0];

  // Last 7 days: r1 done, r2 failed, r5 done (matched by account). r3 out of range.
  assert.deepEqual(completionForExpert(base, expert, null, NOW - 7 * 86400000, NOW), {
    done: 2,
    total: 3,
    percent: 67,
  });

  const project: NetworkProject = {
    ...createNetworkProject("Launch", "Ship it", NOW, "project-1"),
    tasks: [
      { id: "t1", title: "Recorded", instructions: "", assigneeAccountId: "acc-1", dependsOn: [], status: "done", result: "", error: "", skillIds: [] },
      { id: "t2", title: "Live done", instructions: "", assigneeAccountId: "acc-1", dependsOn: [], status: "done", result: "", error: "", skillIds: [] },
      { id: "t3", title: "Live pending", instructions: "", assigneeAccountId: "acc-1", dependsOn: [], status: "pending", result: "", error: "", skillIds: [] },
      { id: "t4", title: "Not mine", instructions: "", assigneeAccountId: "acc-2", dependsOn: [], status: "done", result: "", error: "", skillIds: [] },
    ],
  };
  // All records (4 mine, 3 done) + t2/t3 (t1 deduped): 4 done of 6.
  assert.deepEqual(completionForExpert(base, expert, [project]), {
    done: 4,
    total: 6,
    percent: 67,
  });
});

test("computeNextRun: daily in UTC rolls to tomorrow after the time passes", () => {
  const daily = schedule({ time: "09:00", timezone: "UTC" });
  assert.equal(
    computeNextRun(daily, Date.UTC(2026, 0, 15, 8, 0)),
    Date.UTC(2026, 0, 15, 9, 0)
  );
  assert.equal(
    computeNextRun(daily, Date.UTC(2026, 0, 15, 9, 0)),
    Date.UTC(2026, 0, 16, 9, 0)
  );
  assert.equal(
    computeNextRun(daily, Date.UTC(2026, 0, 15, 23, 30)),
    Date.UTC(2026, 0, 16, 9, 0)
  );
});

test("computeNextRun: timezone-aware wall clock (Asia/Dhaka is UTC+6)", () => {
  const daily = schedule({ time: "09:00", timezone: "Asia/Dhaka" });
  // 2026-01-15T00:00Z is 06:00 in Dhaka; next 09:00 Dhaka is 03:00Z same day.
  assert.equal(computeNextRun(daily, Date.UTC(2026, 0, 15, 0, 0)), Date.UTC(2026, 0, 15, 3, 0));
  // 2026-01-15T04:00Z is 10:00 in Dhaka; next is tomorrow 09:00 Dhaka = 03:00Z Jan 16.
  assert.equal(computeNextRun(daily, Date.UTC(2026, 0, 15, 4, 0)), Date.UTC(2026, 0, 16, 3, 0));
});

test("computeNextRun: weekly lands on the weekday; once expires", () => {
  // 2026-01-15 is a Thursday (weekday 4). Weekly Monday (1) 09:00 UTC -> Jan 19.
  const weekly = schedule({ cadence: "weekly", weekday: 1, time: "09:00", timezone: "UTC" });
  assert.equal(computeNextRun(weekly, NOW), Date.UTC(2026, 0, 19, 9, 0));
  // Weekly Thursday before 09:00 stays today; after 09:00 goes to next week.
  const thursday = schedule({ cadence: "weekly", weekday: 4, time: "09:00", timezone: "UTC" });
  assert.equal(computeNextRun(thursday, Date.UTC(2026, 0, 15, 8, 0)), Date.UTC(2026, 0, 15, 9, 0));
  assert.equal(computeNextRun(thursday, NOW), Date.UTC(2026, 0, 22, 9, 0));

  const once = schedule({ cadence: "once", time: "09:00", timezone: "UTC" });
  assert.equal(computeNextRun(once, Date.UTC(2026, 0, 15, 8, 0)), Date.UTC(2026, 0, 15, 9, 0));
  assert.equal(computeNextRun(once, NOW), null);
  const onceStored = schedule({ cadence: "once", nextRunMs: NOW + 60_000 });
  assert.equal(computeNextRun(onceStored, NOW), NOW + 60_000);
});

test("dueSchedules returns enabled, arrived schedules oldest first", () => {
  const state = stateWith({
    schedules: [
      schedule({ id: "later", nextRunMs: NOW + 60_000 }),
      schedule({ id: "due-newer", nextRunMs: NOW - 1_000 }),
      schedule({ id: "due-older", nextRunMs: NOW - 60_000 }),
      schedule({ id: "disabled", nextRunMs: NOW - 120_000, enabled: false }),
      schedule({ id: "unset", nextRunMs: null }),
      schedule({ id: "exact", nextRunMs: NOW }),
    ],
  });
  assert.deepEqual(
    dueSchedules(state, NOW).map((s) => s.id),
    ["due-older", "due-newer", "exact"]
  );
});

test("dateRangePreset produces sane local ranges", () => {
  const today = dateRangePreset("today", NOW);
  assert.equal(today.label, "Today");
  assert.ok(today.fromMs <= NOW && today.toMs === NOW);
  assert.equal(new Date(today.fromMs).getHours(), 0);

  const last7 = dateRangePreset("last7", NOW);
  assert.equal(last7.toMs - last7.fromMs, 7 * 86400000);

  const yesterday = dateRangePreset("yesterday", NOW);
  assert.ok(yesterday.toMs < today.fromMs);

  const all = dateRangePreset("all", NOW);
  assert.deepEqual(all, { fromMs: 0, toMs: NOW, label: "All time" });
});

test("addAudit appends immutably and caps the log", () => {
  const state = stateWith();
  const next = addAudit(state, "user", "expert.paused", "Ada paused", NOW);
  assert.equal(state.audit.length, 0);
  assert.equal(next.audit.length, 1);
  assert.equal(next.audit[0].actor, "user");
  assert.equal(next.audit[0].atMs, NOW);
});

test("filterExperts filters by business (shared matches all), query, status, department", () => {
  const state = normalizeNetworkOpsState(
    {
      businesses: [{ id: "biz-1", name: "Acme" }, { id: "biz-2", name: "Beta" }],
      experts: [
        { id: "e1", name: "Zara", title: "Writer", department: "Marketing", businessIds: ["biz-1"] },
        { id: "e2", name: "Adam", title: "Analyst", department: "Finance", businessIds: ["biz-2"], paused: true },
        { id: "e3", name: "Mia", title: "Chief of Staff", department: "Leadership", shared: true },
      ],
    },
    NOW
  );
  assert.deepEqual(
    filterExperts(state, { businessId: "biz-1" }).map((e) => e.id),
    ["e3", "e1"] // sorted by name: Mia, Zara; shared Mia included
  );
  assert.deepEqual(filterExperts(state, { status: "paused" }).map((e) => e.id), ["e2"]);
  assert.deepEqual(filterExperts(state, { status: "active" }).map((e) => e.id), ["e3", "e1"]);
  assert.deepEqual(filterExperts(state, { query: "writ" }).map((e) => e.id), ["e1"]);
  assert.deepEqual(filterExperts(state, { department: "finance" }).map((e) => e.id), ["e2"]);
  assert.deepEqual(
    filterExperts(state, { sort: "department" }).map((e) => e.id),
    ["e2", "e3", "e1"]
  );
});

test("opsHealth: kill switch is critical; clean state is healthy", () => {
  const killed = stateWith({
    settings: { ...createNetworkOpsState(NOW).settings, killSwitch: true },
  });
  const health = opsHealth(killed, { nowMs: NOW });
  assert.equal(health.level, "critical");
  assert.match(health.label, /kill switch/i);
  assert.ok(health.reasons.some((r) => /kill switch/i.test(r)));

  const clean = normalizeNetworkOpsState(
    { experts: [{ id: "e1", name: "Ada", accountId: "acc-1" }] },
    NOW
  );
  assert.deepEqual(opsHealth(clean, { accounts: [{ id: "acc-1", authState: "authenticated" }], nowMs: NOW }), {
    level: "healthy",
    label: "Healthy",
    reasons: [],
  });

  const missingAccount = opsHealth(clean, { accounts: [], nowMs: NOW });
  assert.equal(missingAccount.level, "critical");

  const pending = normalizeNetworkOpsState(
    {
      experts: [{ id: "e1", name: "Ada", accountId: "acc-1" }],
      decisions: [{ id: "d1", title: "Ship?", status: "pending" }],
    },
    NOW
  );
  const warned = opsHealth(pending, { accounts: [{ id: "acc-1" }], nowMs: NOW });
  assert.equal(warned.level, "warning");
  assert.ok(warned.reasons.some((r) => /decision/i.test(r)));
});

test("exportOpsReport renders markdown and csv for the range", () => {
  const state = normalizeNetworkOpsState(
    {
      businesses: [{ id: "biz-1", name: "Acme" }],
      experts: [{ id: "e1", name: "Ada", title: "Writer", department: "Marketing", accountId: "acc-1" }],
      records: [
        {
          id: "r1",
          title: 'Write "launch" post, draft',
          expertId: "e1",
          businessId: "biz-1",
          status: "done",
          priority: "high",
          createdAtMs: NOW - 1000,
          completedAtMs: NOW,
          resultFile: "launch-post.md",
        },
        { id: "r2", title: "Old task", expertId: "e1", status: "done", createdAtMs: NOW - 90 * 86400000, completedAtMs: NOW - 90 * 86400000 },
      ],
      kpis: [{ id: "k1", name: "Posts", target: 10, current: 4, unit: "posts", businessId: "biz-1" }],
      updates: [{ id: "u1", title: "Weekly note", body: "Shipped the launch post.", atMs: NOW }],
    },
    NOW
  );

  const md = exportOpsReport(state, NOW - 7 * 86400000, NOW, "md");
  assert.match(md, /# Muse Network operations report/);
  assert.match(md, /Ada/);
  assert.match(md, /100%/);
  assert.match(md, /launch/);
  assert.doesNotMatch(md, /Old task/);
  assert.match(md, /Posts/);
  assert.match(md, /Shipped the launch post\./);

  const csv = exportOpsReport(state, NOW - 7 * 86400000, NOW, "csv");
  const lines = csv.trim().split("\n");
  assert.equal(lines.length, 2);
  assert.match(lines[0], /^created_at,completed_at,title,expert,business,status,priority,due_at,result_file$/);
  assert.match(lines[1], /"Write ""launch"" post, draft"/);
  assert.match(lines[1], /Ada,Acme,done,high/);
  assert.match(lines[1], /launch-post\.md$/);

  // Empty range still yields a header-only CSV and a valid markdown report.
  assert.equal(exportOpsReport(state, 0, 1, "csv").trim().split("\n").length, 1);
  assert.match(exportOpsReport(stateWith(), 0, NOW, "md"), /No experts yet/);
});
