import test from "node:test";
import assert from "node:assert/strict";
import {
  TRANSFER_EXPORT_PROMPT,
  TRANSFER_IMPORT_PROMPT,
  buildTransferExportPrompt,
  buildTransferImportPrompt,
  isTransferExportFilename,
  isTransferTargetEligible,
  listTransferTargets,
} from "../shared/transfer";

const EXPECTED_EXPORT_PROMPT = `[Muse Manager Transfer] Please create ONE complete export/backup file of ONLY this specific chat and attach it to your reply as a downloadable file.

Requirements:
- Cover this chat from the very beginning to now: the full transcript (every user and assistant message), all decisions, files/attachments shared or produced, current progress, pending items, blockers, and the exact next step. Do not include any other chat or account-wide data.
- Prefer a single .zip named muse-chat-transfer-<short-topic>.zip containing chat-export.md (progress summary, decisions, pending items, and the exact next step at the top, then the full transcript), manifest.md, and attachments/ with copies of every file/attachment you can include. If a .zip is not possible, attach one .md file using the same name pattern, containing everything and explicitly listing anything you could not include and why.
- Attach the file to this reply and add only a one-line confirmation naming the file. Do not ask follow-up questions.`;

const EXPECTED_IMPORT_PROMPT =
  "[Muse Manager Transfer] Import and read the attached complete chat export file. It contains the full previous chat, its files/attachments, decisions, progress, pending items, and the exact next step. Understand what was being worked on and how far it progressed, briefly confirm what you understood and the next step, then continue from exactly where the previous chat left off. Do not restart work that is already done.";

test("transfer prompts match the exact contract wording", () => {
  assert.equal(TRANSFER_EXPORT_PROMPT, EXPECTED_EXPORT_PROMPT);
  assert.equal(buildTransferExportPrompt(), EXPECTED_EXPORT_PROMPT);
  assert.equal(TRANSFER_IMPORT_PROMPT, EXPECTED_IMPORT_PROMPT);
  assert.equal(buildTransferImportPrompt(), EXPECTED_IMPORT_PROMPT);
});

test("transfer targets exclude the active account and signed-out accounts", () => {
  const accounts = [
    { id: "a", alias: "Active", authState: "authenticated" as const },
    { id: "b", alias: "Ready", authState: "authenticated" as const },
    { id: "c", alias: "Unknown", authState: "unknown" as const },
    { id: "d", alias: "Signed out", authState: "logged_out" as const },
  ];

  assert.deepEqual(
    listTransferTargets(accounts, "a").map((account) => account.id),
    ["b", "c"]
  );
  assert.equal(isTransferTargetEligible(accounts[0], "a"), false);
  assert.equal(isTransferTargetEligible(accounts[1], "a"), true);
  assert.equal(isTransferTargetEligible(accounts[2], "a"), true);
  assert.equal(isTransferTargetEligible(accounts[3], "a"), false);
  assert.deepEqual(listTransferTargets([], "a"), []);
  assert.deepEqual(listTransferTargets(null, "a"), []);
  assert.deepEqual(listTransferTargets(undefined, null), []);
});

test("transfer export filename matcher accepts only the requested pattern", () => {
  assert.equal(isTransferExportFilename("muse-chat-transfer-landing-page.zip"), true);
  assert.equal(isTransferExportFilename("muse-chat-transfer-landing-page.md"), true);
  assert.equal(isTransferExportFilename("MUSE-CHAT-TRANSFER-Topic.ZIP"), true);
  assert.equal(isTransferExportFilename("/Users/test/Downloads/muse-chat-transfer-topic.zip"), true);
  assert.equal(isTransferExportFilename("C:\\Users\\test\\Downloads\\muse-chat-transfer-topic.md"), true);
  assert.equal(isTransferExportFilename("muse-chat-transfer-topic (1).zip"), true);

  assert.equal(isTransferExportFilename("muse-chat-transfer.zip"), false);
  assert.equal(isTransferExportFilename("muse-chat-transfer-.zip"), false);
  assert.equal(isTransferExportFilename("chat-export.md"), false);
  assert.equal(isTransferExportFilename("muse-chat-transfer-topic.pdf"), false);
  assert.equal(isTransferExportFilename("muse-chat-transfer-topic.zip.exe"), false);
  assert.equal(isTransferExportFilename(""), false);
  assert.equal(isTransferExportFilename(null), false);
  assert.equal(isTransferExportFilename(undefined), false);
});
