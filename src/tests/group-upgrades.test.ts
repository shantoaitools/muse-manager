import test from "node:test";
import assert from "node:assert/strict";
import { selectAutoChannelAccount } from "../shared/group-engine";
import {
  groupMessagesIntoTurns,
  pickRerouteMuseAccount,
  extractPromptsFromGroupReply,
  filterGroupMessagesByQuery,
  exportGroupChatToMarkdown,
  buildCompactHistorySummary,
} from "../shared/group-ui-helpers";
import type { GroupChatMessage, GroupChatRecord, MuseAccountRecord } from "../shared/types";

function makeAcc(id: string, alias: string, usedPct: number, authState: "authenticated" | "logged_out" = "authenticated"): MuseAccountRecord {
  return {
    id,
    alias,
    email: null,
    displayName: null,
    note: "",
    createdAtMs: 1000,
    autoAlias: false,
    proxyUrl: null,
    timezone: null,
    avatarUrl: null,
    quotaText: `${usedPct}% used`,
    quotaPercent: Math.max(0, 100 - usedPct),
    quotaDetail: {
      planLabel: "Plan",
      planValue: `${usedPct}% used`,
      planSubtext: null,
      planUsedPercent: usedPct,
      extraLabel: null,
      extraValue: null,
      extraSubtext: null,
      extraUsedPercent: null,
    },
    authState,
    cookieExpiresAtMs: null,
    cookieSessionOnly: false,
    lastSyncedAtMs: 1000,
  };
}

function makeMsg(
  id: string,
  role: "user" | "assistant",
  senderName: string,
  content: string,
  extra?: Partial<GroupChatMessage>
): GroupChatMessage {
  return {
    id,
    role,
    sender: null,
    senderName,
    content,
    createdAtMs: 1700000000000,
    status: "done",
    targets: [],
    error: null,
    ...extra,
  };
}

test("groupMessagesIntoTurns pairs user prompts with parallel replies and handles leading orphans", () => {
  const msgs: GroupChatMessage[] = [
    makeMsg("m0", "assistant", "Muse A", "orphan"),
    makeMsg("m1", "user", "Me", "Q1"),
    makeMsg("m2", "assistant", "Muse A", "A1"),
    makeMsg("m3", "assistant", "Muse B", "B1"),
    makeMsg("m4", "user", "Me", "Q2"),
    makeMsg("m5", "assistant", "Muse C", "C2"),
  ];
  const turns = groupMessagesIntoTurns(msgs);
  assert.equal(turns.length, 3);
  assert.equal(turns[0].userMessage, null);
  assert.equal(turns[0].replies.length, 1);
  assert.equal(turns[1].userMessage?.id, "m1");
  assert.equal(turns[1].replies.map((r) => r.id).join(","), "m2,m3");
  assert.equal(turns[2].userMessage?.id, "m4");
  assert.equal(turns[2].replies.length, 1);
});

test("selectAutoChannelAccount and pickRerouteMuseAccount deprioritize video-cooled accounts", () => {
  const now = 1_700_000_000_000;
  const a1 = makeAcc("a1", "Muse-1", 10);
  const a2 = makeAcc("a2", "Muse-2", 45);
  const a3 = makeAcc("a3", "Muse-3", 100);
  const a4 = makeAcc("a4", "Muse-4", 5, "logged_out");

  const group: GroupChatRecord = {
    id: "g1",
    name: "Test",
    members: [
      { kind: "muse", id: "a1" },
      { kind: "muse", id: "a2" },
      { kind: "muse", id: "a3" },
      { kind: "muse", id: "a4" },
    ],
    messages: [],
    sharedContext: "",
    sharedSkills: [],
    memberRoles: [],
    workflowMode: "parallel",
    maxRelayHops: 2,
    threadBindings: [],
    createdAtMs: now,
  };

  // a1 has lower usage (10%) but is in 7-day video cooldown -> should pick a2 (45%)
  const chosen = selectAutoChannelAccount(
    {
      accounts: [a1, a2, a3, a4],
      externalAgents: [],
      group,
      busyMemberIds: new Set(),
      cooldownUntilMs: new Map(),
      videoCooldownUntilMs: { a1: now + 86_400_000 },
      lastAssignedMs: new Map(),
      stickyChannelAccount: new Map([["g1:muse", { kind: "muse", id: "a1" }]]),
      nowMs: now,
    },
    "muse",
    [
      { key: { kind: "muse", id: "a1" }, alias: "Muse-1" },
      { key: { kind: "muse", id: "a2" }, alias: "Muse-2" },
      { key: { kind: "muse", id: "a3" }, alias: "Muse-3" },
      { key: { kind: "muse", id: "a4" }, alias: "Muse-4" },
    ],
    []
  );
  assert.equal(chosen.key.id, "a2");

  // Rerouting away from a2 skips logged_out (a4), depleted (a3), and falls back to a1 when only a1 remains
  const reroute = pickRerouteMuseAccount({
    accounts: [a1, a2, a3, a4],
    currentAccountId: "a2",
    videoCooldownUntilMs: { a1: now + 86_400_000 },
    nowMs: now,
  });
  assert.equal(reroute?.id, "a1");

  // When an un-cooled account exists alongside a cooled one, reroute picks the un-cooled one
  const a5 = makeAcc("a5", "Muse-5", 60);
  const rerouteHealthy = pickRerouteMuseAccount({
    accounts: [a1, a2, a3, a4, a5],
    currentAccountId: "a2",
    videoCooldownUntilMs: { a1: now + 86_400_000 },
    nowMs: now,
  });
  assert.equal(rerouteHealthy?.id, "a5");
});

test("extractPromptsFromGroupReply parses numbered lists, fenced blocks, and plain fallback", () => {
  const numbered = [
    "Here are 3 storyboard prompts:",
    "1. **Shot One**: Cyberpunk rainy night street, neon reflections",
    "   Slow camera push-in",
    "2. **Shot Two**: Lead turns in close-up, shallow depth of field",
    "3. Drone aerial of the city skyline at golden sunrise",
  ].join("\n");
  const listOut = extractPromptsFromGroupReply(numbered);
  assert.equal(listOut.length, 3);
  assert.ok(listOut[0].includes("Shot One: Cyberpunk rainy night street"));
  assert.ok(listOut[0].includes("Slow camera push-in"));
  assert.equal(listOut[2], "Drone aerial of the city skyline at golden sunrise");

  const fenced = "Plan below:\n```prompt\nShot A neon city\n```\n```text\nShot B ocean waves\n```";
  const fencedOut = extractPromptsFromGroupReply(fenced);
  assert.deepEqual(fencedOut, ["Shot A neon city", "Shot B ocean waves"]);

  const plain = "A single detailed cinematic prompt about autumn mountains.";
  assert.deepEqual(extractPromptsFromGroupReply(plain), [plain]);

  // Bold title with colon inside, full-bold item, headings stopping continuation, and lists inside code fences ignored
  const tricky = [
    "1. **Shot One:** Rainy night street",
    "2. **Neon Reflections**",
    "## Summary",
    "That is all the shots",
  ].join("\n");
  const trickyOut = extractPromptsFromGroupReply(tricky);
  assert.deepEqual(trickyOut, ["Shot One: Rainy night street", "Neon Reflections"]);

  const codeFenceWithList = "Notes:\n```json\n- item 1\n- item 2\n```";
  assert.equal(extractPromptsFromGroupReply(codeFenceWithList).length, 1);
});

test("filterGroupMessagesByQuery, exportGroupChatToMarkdown, and buildCompactHistorySummary work cleanly", () => {
  const msgs: GroupChatMessage[] = [
    makeMsg("u1", "user", "Me", "Design a video storyboard for me"),
    makeMsg("a1", "assistant", "Muse-1", "1. City aerial\nContact user@example.com", {
      stageLabel: "Draft",
      createdAtMs: Number.NaN,
      quote: { messageId: "u1", senderName: "Me", snippet: "First quote line\nSecond quote line" },
    }),
    makeMsg("a2", "assistant", "Muse-2", "Add a backlit shot", { stageLabel: "Review" }),
  ];
  assert.equal(filterGroupMessagesByQuery(msgs, "aerial").length, 1);
  assert.equal(filterGroupMessagesByQuery(msgs, "Review").length, 1);
  assert.equal(filterGroupMessagesByQuery(msgs, "").length, 3);

  const group: GroupChatRecord = {
    id: "g1",
    name: "Video Creation Group",
    members: [{ kind: "muse", id: "a1" }],
    messages: msgs,
    sharedContext: "Target style: cinematic",
    sharedSkills: [],
    memberRoles: [],
    workflowMode: "review",
    maxRelayHops: 2,
    threadBindings: [],
    createdAtMs: 1700000000000,
  };
  const mdRedacted = exportGroupChatToMarkdown(group, { redact: true });
  assert.ok(mdRedacted.includes("# Video Creation Group"));
  assert.ok(mdRedacted.includes("## Shared Context"));
  assert.ok(mdRedacted.includes("(unknown time)"));
  assert.ok(mdRedacted.includes("> Second quote line"));
  assert.ok(!mdRedacted.includes("user@example.com"));

  const summary = buildCompactHistorySummary(msgs, 500);
  assert.ok(summary.includes("Compressed history summary"));
  assert.ok(summary.includes("Q1: Design a video storyboard for me"));
  assert.ok(summary.includes("Muse-1"));
  assert.ok(summary.length <= 500);
});
