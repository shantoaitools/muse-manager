import test from "node:test";
import assert from "node:assert/strict";
import {
  RELAY_TRANSFER_POLL_TIMEOUT_MS,
  extractExportPathFromMessage,
  isRelayTransferPollTimedOut,
  isRelayTransferTerminal,
  normalizeRelayTransferJob,
  relaySkillImportFallbackName,
  shouldShowRelayTransferStage,
  validateRelaySkillImport,
} from "../shared/mobile-relay";

test("normalizeRelayTransferJob fills defaults for idle and malformed payloads", () => {
  const idle = normalizeRelayTransferJob(null);
  assert.equal(idle.status, "idle");
  assert.equal(idle.transferId, "");
  assert.equal(idle.message, "");
  assert.equal(idle.sourceAccountId, null);
  assert.equal(idle.exportPath, null);

  const weird = normalizeRelayTransferJob({ status: "exploded", message: 42 });
  assert.equal(weird.status, "idle");
  assert.equal(weird.message, "");
});

test("normalizeRelayTransferJob keeps a running job and derives the export path", () => {
  const job = normalizeRelayTransferJob({
    transferId: "t1",
    status: "failed",
    message:
      "Transfer failed after switching. The export file is saved at /Users/test/Downloads/muse-chat-transfer-topic.zip; attach it manually.",
    sourceAccountId: "a",
    targetAccountId: "b",
    targetAlias: "Work",
    startedAtMs: 1000,
    updatedAtMs: 2000,
    finishedAtMs: 2000,
  });
  assert.equal(job.status, "failed");
  assert.equal(job.transferId, "t1");
  assert.equal(job.targetAlias, "Work");
  assert.equal(
    job.exportPath,
    "/Users/test/Downloads/muse-chat-transfer-topic.zip"
  );
  assert.equal(isRelayTransferTerminal(job.status), true);
  assert.equal(isRelayTransferTerminal("running"), false);
  assert.equal(isRelayTransferTerminal("idle"), false);
});

test("extractExportPathFromMessage handles Windows paths and no-path messages", () => {
  assert.equal(
    extractExportPathFromMessage(
      "The file was saved at C:\\Users\\test\\Downloads\\muse-chat-transfer-x.md."
    ),
    "C:\\Users\\test\\Downloads\\muse-chat-transfer-x.md"
  );
  assert.equal(extractExportPathFromMessage("Nothing was switched."), null);
  assert.equal(extractExportPathFromMessage(""), null);
  assert.equal(extractExportPathFromMessage(null), null);
});

test("shouldShowRelayTransferStage only fires on real changes", () => {
  const running = normalizeRelayTransferJob({
    transferId: "t1",
    status: "running",
    message: "Transfer: waiting…",
  });
  const same = normalizeRelayTransferJob({
    transferId: "t1",
    status: "running",
    message: "Transfer: waiting…",
  });
  const nextStage = normalizeRelayTransferJob({
    transferId: "t1",
    status: "running",
    message: "Transfer: downloading…",
  });
  assert.equal(shouldShowRelayTransferStage(null, running), true);
  assert.equal(shouldShowRelayTransferStage(running, same), false);
  assert.equal(shouldShowRelayTransferStage(running, nextStage), true);
  assert.equal(
    shouldShowRelayTransferStage(
      running,
      normalizeRelayTransferJob({ transferId: "t1", status: "running", message: "" })
    ),
    false
  );
});

test("transfer polling timeout is a fixed 20 minute budget", () => {
  assert.equal(RELAY_TRANSFER_POLL_TIMEOUT_MS, 20 * 60 * 1000);
  assert.equal(isRelayTransferPollTimedOut(0, RELAY_TRANSFER_POLL_TIMEOUT_MS - 1), false);
  assert.equal(isRelayTransferPollTimedOut(0, RELAY_TRANSFER_POLL_TIMEOUT_MS), true);
});

test("skill import fallback names come from the file stem", () => {
  assert.equal(relaySkillImportFallbackName("code-review.md"), "code-review");
  assert.equal(relaySkillImportFallbackName("SKILL.md"), "Imported skill");
  assert.equal(relaySkillImportFallbackName(""), "Imported skill");
  assert.equal(
    relaySkillImportFallbackName("C:\\fakepath\\deep-research.markdown"),
    "deep-research"
  );
});

test("validateRelaySkillImport rejects bad extensions, empty and oversized files", () => {
  assert.equal(validateRelaySkillImport("a.md", "# Skill\nDo things.").ok, true);
  assert.equal(validateRelaySkillImport("a.markdown", "x").ok, true);
  assert.equal(validateRelaySkillImport("a.txt", "x").ok, true);
  assert.equal(validateRelaySkillImport("a.pdf", "x").ok, false);
  assert.equal(validateRelaySkillImport("a.md", "   ").ok, false);
  assert.equal(validateRelaySkillImport("a.md", "x".repeat(256 * 1024 + 1)).ok, false);
  assert.equal(validateRelaySkillImport("my-skill.md", "x").fallbackName, "my-skill");
});
