import test from "node:test";
import assert from "node:assert/strict";
import {
  applyNetworkControl,
  buildNetworkIntegrationPrompt,
  buildNetworkPlanPrompt,
  buildNetworkTaskPrompt,
  createNetworkProject,
  dependencyBlockers,
  dispatchSkillIds,
  findDependencyCycle,
  networkQuotaWarnings,
  networkTaskCounts,
  normalizeNetworkProject,
  parseNetworkPlanReply,
  readyNetworkTasks,
  settleNetworkStatus,
  shouldAttachDepFile,
  summarizeNetworkProject,
  validateNetworkProject,
} from "../shared/network";
import type { MuseAccountRecord, NetworkProject, NetworkTask } from "../shared/types";

function task(partial: Partial<NetworkTask> & { id: string }): NetworkTask {
  return {
    title: partial.id,
    instructions: `Do ${partial.id}`,
    assigneeAccountId: "acc-a",
    dependsOn: [],
    status: "pending",
    result: "",
    error: "",
    skillIds: [],
    ...partial,
  };
}

function project(partial: Partial<NetworkProject> = {}): NetworkProject {
  return {
    ...createNetworkProject("Launch", "Ship the launch page", 1000, "project-1"),
    members: [
      { accountId: "acc-a", alias: "Alpha", responsibility: "Research", role: "worker", skillIds: ["s1"] },
      { accountId: "acc-b", alias: "Beta", responsibility: "Copy", role: "worker", skillIds: [] },
      { accountId: "acc-c", alias: "Gamma", responsibility: "Combine", role: "integrator", skillIds: [] },
      { accountId: "acc-d", alias: "Delta", responsibility: "Plan", role: "coordinator", skillIds: [] },
    ],
    tasks: [
      task({ id: "t1", title: "Research", assigneeAccountId: "acc-a" }),
      task({ id: "t2", title: "Draft copy", assigneeAccountId: "acc-b", dependsOn: ["t1"] }),
      task({ id: "t3", title: "Assets", assigneeAccountId: "acc-b" }),
    ],
    ...partial,
  };
}

function account(partial: Partial<MuseAccountRecord> & { id: string }): MuseAccountRecord {
  return {
    alias: partial.id,
    email: null,
    displayName: null,
    note: "",
    createdAtMs: 0,
    autoAlias: false,
    proxyUrl: null,
    timezone: null,
    avatarUrl: null,
    quotaText: null,
    quotaPercent: null,
    quotaDetail: null,
    authState: "authenticated",
    cookieExpiresAtMs: null,
    cookieSessionOnly: false,
    lastSyncedAtMs: null,
    ...partial,
  };
}

test("normalize sanitizes untrusted payloads into the contract shape", () => {
  const p = normalizeNetworkProject(
    {
      id: "p1",
      name: "  Demo ",
      goal: " Goal ",
      status: "bogus",
      members: [
        { accountId: "a", alias: "A", role: "integrator", skillIds: ["s1", "s1", 3] },
        { accountId: "a", alias: "dup", role: "worker" },
        { accountId: "", alias: "none" },
        { accountId: "b", role: "chief" },
      ],
      tasks: [
        { id: "t1", title: "One", assigneeAccountId: "a", dependsOn: ["t1", "ghost"], status: "weird" },
        { id: "t1", title: "dup" },
      ],
      activityLog: [{ atMs: 5, message: "hi" }, { message: "" }],
      extraField: true,
    },
    2000
  );
  assert.equal(p.name, "Demo");
  assert.equal(p.status, "draft");
  assert.deepEqual(p.members.map((m) => [m.accountId, m.role]), [
    ["a", "integrator"],
    ["b", "worker"],
  ]);
  assert.deepEqual(p.members[0].skillIds, ["s1"]);
  assert.equal(p.tasks.length, 1);
  assert.deepEqual(p.tasks[0].dependsOn, []);
  assert.equal(p.tasks[0].status, "pending");
  assert.deepEqual(p.activityLog, [{ atMs: 5, message: "hi" }]);
  assert.equal("extraField" in p, false);
});

test("validation enforces one integrator/coordinator and run requirements", () => {
  assert.deepEqual(validateNetworkProject(project(), { forRun: true }), []);
  const twoIntegrators = project();
  twoIntegrators.members[0].role = "integrator";
  assert.match(validateNetworkProject(twoIntegrators).join(" "), /exactly one integrator/);
  const noIntegrator = project();
  noIntegrator.members[2].role = "worker";
  assert.match(validateNetworkProject(noIntegrator, { forRun: true }).join(" "), /one integrator/);
  assert.deepEqual(validateNetworkProject(noIntegrator), []);
  const unassigned = project({ tasks: [task({ id: "x", assigneeAccountId: "ghost" })] });
  assert.match(validateNetworkProject(unassigned).join(" "), /not assigned to a team member/);
  const cyclic = project({
    tasks: [
      task({ id: "a", dependsOn: ["b"] }),
      task({ id: "b", dependsOn: ["a"] }),
    ],
  });
  assert.ok(findDependencyCycle(cyclic.tasks).length > 0);
  assert.match(validateNetworkProject(cyclic).join(" "), /cycle/);
});

test("ready tasks respect dependencies; failed deps block transitively", () => {
  const p = project();
  assert.deepEqual(readyNetworkTasks(p).map((t) => t.id), ["t1", "t3"]);
  p.tasks[0].status = "done";
  p.tasks[0].result = "research";
  assert.deepEqual(readyNetworkTasks(p).map((t) => t.id), ["t2", "t3"]);

  const failed = project({
    tasks: [
      task({ id: "t1", status: "failed", error: "boom" }),
      task({ id: "t2", dependsOn: ["t1"] }),
      task({ id: "t3", dependsOn: ["t2"] }),
      task({ id: "t4" }),
    ],
  });
  const blockers = dependencyBlockers(failed);
  assert.match(blockers.get("t2") ?? "", /failed/);
  assert.match(blockers.get("t3") ?? "", /itself blocked/);
  assert.equal(blockers.has("t4"), false);
  assert.deepEqual(readyNetworkTasks(failed).map((t) => t.id), ["t4"]);
});

test("task prompt carries brief, responsibility, deps, and skills", () => {
  const p = project();
  const prompt = buildNetworkTaskPrompt({
    project: p,
    member: p.members[1],
    task: p.tasks[1],
    depOutputs: [{ title: "Research", result: "Key finding" }],
    attachedSkillNames: ["Copywriting"],
  });
  assert.match(prompt, /\[Muse Network\] You are "Beta", the worker/);
  assert.match(prompt, /Ship the launch page/);
  assert.match(prompt, /\[Your responsibility\]\nCopy/);
  assert.match(prompt, /"Copywriting"/);
  assert.match(prompt, /Key finding/);
  assert.match(prompt, /\[Your task: Draft copy\]/);
  assert.match(prompt, /captured back to the project board/);

  const filePrompt = buildNetworkTaskPrompt({
    project: p,
    member: p.members[1],
    task: p.tasks[1],
    depOutputs: [{ title: "Research", result: "x".repeat(50) }],
    depFileName: "muse-network-inputs.md",
  });
  assert.match(filePrompt, /attached file "muse-network-inputs\.md"/);
  assert.equal(shouldAttachDepFile([{ title: "a", result: "short" }]), false);
  assert.equal(shouldAttachDepFile([{ title: "a", result: "x".repeat(13_000) }]), true);
});

test("integration prompt asks for one final self-contained result", () => {
  const p = project();
  const prompt = buildNetworkIntegrationPrompt({
    project: p,
    member: p.members[2],
    outputs: [
      { title: "Research", result: "R" },
      { title: "Draft copy", result: "C" },
    ],
  });
  assert.match(prompt, /the integrator/);
  assert.match(prompt, /\[Team outputs\]/);
  assert.match(prompt, /final result/);
});

test("plan prompt lists roster accountIds and demands a JSON block", () => {
  const prompt = buildNetworkPlanPrompt(project());
  assert.match(prompt, /accountId "acc-a" — Alpha \(worker\): Research/);
  assert.match(prompt, /```json/);
  assert.match(prompt, /human will review/);
});

test("plan parsing reads the JSON block and resolves deps/assignees", () => {
  const reply = [
    "Here is the plan:",
    "```json",
    JSON.stringify({
      tasks: [
        { key: "t1", title: "Research", instructions: "Dig", assigneeAccountId: "acc-a", dependsOnKeys: [] },
        { key: "t2", title: "Write", instructions: "Draft", assigneeAccountId: "Beta", dependsOnKeys: ["t1", "ghost"] },
        { key: "t3", title: "Mystery", instructions: "?", assigneeAccountId: "nobody", dependsOnKeys: ["t3"] },
      ],
    }),
    "```",
  ].join("\n");
  let n = 0;
  const parsed = parseNetworkPlanReply(reply, project(), () => `new-${++n}`);
  assert.equal(parsed.error, "");
  assert.equal(parsed.tasks.length, 3);
  assert.equal(parsed.tasks[1].assigneeAccountId, "acc-b");
  assert.deepEqual(parsed.tasks[1].dependsOn, [parsed.tasks[0].id]);
  // Unknown assignee falls back to the first worker; self-dep dropped.
  assert.equal(parsed.tasks[2].assigneeAccountId, "acc-a");
  assert.deepEqual(parsed.tasks[2].dependsOn, []);
  assert.ok(parsed.tasks.every((t) => t.status === "pending" && t.result === ""));
});

test("plan parsing falls back to a line list and reports unusable replies", () => {
  const parsed = parseNetworkPlanReply(
    "- Research | Alpha | Dig into competitors\n- Write copy | Beta | Draft the page\nSome prose",
    project()
  );
  assert.equal(parsed.tasks.length, 2);
  assert.equal(parsed.tasks[0].assigneeAccountId, "acc-a");
  assert.equal(parsed.tasks[1].instructions, "Draft the page");

  const empty = parseNetworkPlanReply("I cannot plan this.", project());
  assert.deepEqual(empty.tasks, []);
  assert.match(empty.error, /did not contain a usable task breakdown/);
});

test("plan parsing breaks dependency cycles instead of keeping them", () => {
  const reply = JSON.stringify({
    tasks: [
      { key: "a", title: "A", instructions: "a", assigneeAccountId: "acc-a", dependsOnKeys: ["b"] },
      { key: "b", title: "B", instructions: "b", assigneeAccountId: "acc-b", dependsOnKeys: ["a"] },
    ],
  });
  const parsed = parseNetworkPlanReply(reply, project());
  assert.equal(parsed.tasks.length, 2);
  assert.deepEqual(findDependencyCycle(parsed.tasks), []);
});

test("controls: pause/resume/cancel transitions", () => {
  const running = project({ status: "running" });
  running.tasks[0].status = "running";
  const paused = applyNetworkControl(running, "pause", { nowMs: 10 });
  assert.equal(paused.project.status, "paused");
  assert.equal(paused.shouldRun, false);
  const resumed = applyNetworkControl(paused.project, "resume", { nowMs: 11 });
  assert.equal(resumed.project.status, "running");
  assert.equal(resumed.shouldRun, true);
  const cancelled = applyNetworkControl(running, "cancel", { nowMs: 12 });
  assert.equal(cancelled.project.status, "cancelled");
  assert.equal(cancelled.project.tasks[0].status, "blocked");
  assert.match(cancelled.project.tasks[0].error, /cancelled/);
  assert.match(applyNetworkControl(project(), "pause").error, /Only a running/);
});

test("controls: retry resets downstream blocked and clears finalResult", () => {
  const p = project({
    status: "failed",
    finalResult: "old final",
    tasks: [
      task({ id: "t1", status: "failed", error: "boom", result: "partial" }),
      task({ id: "t2", dependsOn: ["t1"], status: "blocked", error: "waiting" }),
    ],
  });
  const retried = applyNetworkControl(p, "retryTask", { taskId: "t1", nowMs: 20 });
  assert.equal(retried.error, "");
  assert.equal(retried.shouldRun, true);
  assert.equal(retried.project.status, "running");
  assert.equal(retried.project.finalResult, "");
  assert.deepEqual(
    retried.project.tasks.map((t) => [t.status, t.result, t.error]),
    [
      ["pending", "", ""],
      ["pending", "", ""],
    ]
  );
});

test("controls: reassign validates member and resets failed tasks", () => {
  const p = project({
    status: "failed",
    tasks: [task({ id: "t1", status: "failed", error: "quota", assigneeAccountId: "acc-a" })],
  });
  const moved = applyNetworkControl(p, "reassignTask", { taskId: "t1", accountId: "acc-b" });
  assert.equal(moved.project.tasks[0].assigneeAccountId, "acc-b");
  assert.equal(moved.project.tasks[0].status, "pending");
  assert.equal(moved.shouldRun, false);
  assert.match(
    applyNetworkControl(p, "reassignTask", { taskId: "t1", accountId: "ghost" }).error,
    /team member/
  );
});

test("settle status never fakes done without a final result", () => {
  const allDone = project({
    status: "running",
    tasks: [task({ id: "t1", status: "done", result: "r" })],
  });
  assert.equal(settleNetworkStatus(allDone), "failed");
  allDone.finalResult = "final";
  assert.equal(settleNetworkStatus(allDone), "done");
  const failed = project({ status: "running", tasks: [task({ id: "t1", status: "failed" })] });
  assert.equal(settleNetworkStatus(failed), "failed");
  assert.equal(settleNetworkStatus(project({ status: "paused" })), "paused");
});

test("quota warnings flag signed-out and depleted members as blocked", () => {
  const warnings = networkQuotaWarnings(project(), [
    account({ id: "acc-a", alias: "Alpha", authState: "logged_out" }),
    account({ id: "acc-b", alias: "Beta", quotaPercent: 0 }),
    account({ id: "acc-c", alias: "Gamma", quotaPercent: 10 }),
    // acc-d missing entirely
  ]);
  const byId = new Map(warnings.map((w) => [w.accountId, w]));
  assert.equal(byId.get("acc-a")?.level, "blocked");
  assert.match(byId.get("acc-a")?.message ?? "", /signed out/);
  assert.equal(byId.get("acc-b")?.level, "blocked");
  assert.match(byId.get("acc-b")?.message ?? "", /out of quota/);
  assert.equal(byId.get("acc-c")?.level, "warn");
  assert.equal(byId.get("acc-d")?.level, "blocked");
});

test("summary and counts match the relay list contract", () => {
  const p = project();
  p.tasks[0].status = "done";
  assert.deepEqual(networkTaskCounts(p), {
    pending: 2,
    running: 0,
    done: 1,
    failed: 0,
    blocked: 0,
  });
  const summary = summarizeNetworkProject(p);
  assert.deepEqual(Object.keys(summary).sort(), [
    "goal",
    "id",
    "memberCount",
    "name",
    "status",
    "taskCounts",
    "updatedAtMs",
  ]);
  assert.equal(summary.memberCount, 4);
});

test("dispatch skill ids merge member and task skills with a cap", () => {
  const p = project();
  const t = task({ id: "x", skillIds: ["s1", "s2"] });
  assert.deepEqual(dispatchSkillIds(p.members[0], t), ["s1", "s2"]);
});
