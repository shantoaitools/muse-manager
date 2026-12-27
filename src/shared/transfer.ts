import type { AuthState } from "./types";

/**
 * Chat Transfer: move only the current chat to another account.
 *
 * The native side (macOS / Windows) sends TRANSFER_EXPORT_PROMPT into the
 * current chat, waits for Muse to attach the export file, downloads it,
 * switches to the chosen target account, opens a new chat there, attaches
 * the file together with TRANSFER_IMPORT_PROMPT, and auto-submits.
 *
 * The two prompt texts below are the canonical wording. The native
 * implementations duplicate them verbatim; keep all copies in sync.
 */

export const TRANSFER_EXPORT_PROMPT = `[Muse Manager Transfer] Please create ONE complete export/backup file of ONLY this specific chat and attach it to your reply as a downloadable file.

Requirements:
- Cover this chat from the very beginning to now: the full transcript (every user and assistant message), all decisions, files/attachments shared or produced, current progress, pending items, blockers, and the exact next step. Do not include any other chat or account-wide data.
- Prefer a single .zip named muse-chat-transfer-<short-topic>.zip containing chat-export.md (progress summary, decisions, pending items, and the exact next step at the top, then the full transcript), manifest.md, and attachments/ with copies of every file/attachment you can include. If a .zip is not possible, attach one .md file using the same name pattern, containing everything and explicitly listing anything you could not include and why.
- Attach the file to this reply and add only a one-line confirmation naming the file. Do not ask follow-up questions.`;

export const TRANSFER_IMPORT_PROMPT =
  "[Muse Manager Transfer] Import and read the attached complete chat export file. It contains the full previous chat, its files/attachments, decisions, progress, pending items, and the exact next step. Understand what was being worked on and how far it progressed, briefly confirm what you understood and the next step, then continue from exactly where the previous chat left off. Do not restart work that is already done.";

export function buildTransferExportPrompt(): string {
  return TRANSFER_EXPORT_PROMPT;
}

export function buildTransferImportPrompt(): string {
  return TRANSFER_IMPORT_PROMPT;
}

/** Minimal account shape needed to decide Transfer target eligibility. */
export interface TransferTargetCandidate {
  id: string;
  authState: AuthState;
}

/**
 * An account can receive a transferred chat when it is not the account the
 * chat currently lives in and it is not known to be signed out. Accounts
 * whose sign-in state is still "unknown" stay eligible; the native side
 * surfaces a clear error if the target turns out to need sign-in.
 */
export function isTransferTargetEligible(
  account: TransferTargetCandidate,
  activeAccountId: string | null | undefined
): boolean {
  if (!account || !account.id) return false;
  if (activeAccountId && account.id === activeAccountId) return false;
  return account.authState !== "logged_out";
}

export function listTransferTargets<T extends TransferTargetCandidate>(
  accounts: readonly T[] | null | undefined,
  activeAccountId: string | null | undefined
): T[] {
  if (!accounts) return [];
  return accounts.filter((account) => isTransferTargetEligible(account, activeAccountId));
}

export const TRANSFER_EXPORT_FILENAME_PREFIX = "muse-chat-transfer-";

/**
 * Matches the export file name requested by the export prompt:
 * muse-chat-transfer-<short-topic>.zip (preferred) or .md (fallback).
 * Accepts a bare file name or a full path, is case-insensitive, and
 * tolerates the " (1)" suffix browsers add to duplicate downloads.
 */
export function isTransferExportFilename(name: string | null | undefined): boolean {
  if (!name) return false;
  const base = String(name).split(/[\\/]/).pop()?.trim() ?? "";
  return /^muse-chat-transfer-.+?(?: \(\d+\))?\.(?:zip|md)$/i.test(base);
}
