/**
 * Mobile Relay helpers for chat Transfer and Skills attach.
 *
 * The mobile PWA talks to the desktop host over relay RPCs
 * (relay.transferChat / relay.transferStatus / relay.listSkills /
 * relay.importSkill / relay.attachSkills). A transfer can run for many
 * minutes on the desktop (export generation alone may take up to 10
 * minutes), far beyond one RPC timeout, so the desktop starts it as a
 * background job and the phone polls relay.transferStatus. The pure
 * helpers below keep that polling, the stage/error presentation, and the
 * skill-file import validation testable without a DOM or a desktop host.
 */

export type RelayTransferStatus = "idle" | "running" | "succeeded" | "failed";

export interface RelayTransferJob {
  /** Job id assigned by the desktop host; empty when no job exists yet. */
  transferId: string;
  status: RelayTransferStatus;
  /** Latest human-readable stage / result message from the desktop. */
  message: string;
  sourceAccountId: string | null;
  targetAccountId: string | null;
  targetAlias: string | null;
  /** Saved export file path on the desktop, when one was downloaded. */
  exportPath: string | null;
  /** Export file name, when known. */
  exportFilename: string | null;
  startedAtMs: number | null;
  updatedAtMs: number | null;
  finishedAtMs: number | null;
}

export const RELAY_TRANSFER_POLL_INTERVAL_MS = 2500;
/**
 * How long the phone keeps polling one transfer before telling the user to
 * check the desktop. The desktop flow itself is bounded (10 min export
 * generation + 1 min attachment scan + 3 min download + import), so 20
 * minutes covers a worst-case run with margin; the job keeps running on
 * the desktop either way and its status stays queryable afterwards.
 */
export const RELAY_TRANSFER_POLL_TIMEOUT_MS = 20 * 60 * 1000;

export function isRelayTransferTerminal(
  status: RelayTransferStatus | string | null | undefined
): boolean {
  return status === "succeeded" || status === "failed";
}

/** Normalizes an untrusted relay.transferStatus / transferChat payload. */
export function normalizeRelayTransferJob(raw: unknown): RelayTransferJob {
  const obj = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const str = (v: unknown): string | null =>
    typeof v === "string" && v.trim() ? v.trim() : null;
  const num = (v: unknown): number | null =>
    typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null;
  const rawStatus = typeof obj.status === "string" ? obj.status : "";
  const status: RelayTransferStatus =
    rawStatus === "running" || rawStatus === "succeeded" || rawStatus === "failed"
      ? rawStatus
      : "idle";
  const message = str(obj.message) ?? str(obj.stage) ?? str(obj.error) ?? "";
  return {
    transferId: str(obj.transferId) ?? str(obj.id) ?? "",
    status,
    message,
    sourceAccountId: str(obj.sourceAccountId),
    targetAccountId: str(obj.targetAccountId),
    targetAlias: str(obj.targetAlias),
    exportPath: str(obj.exportPath) ?? extractExportPathFromMessage(message),
    exportFilename: str(obj.exportFilename),
    startedAtMs: num(obj.startedAtMs),
    updatedAtMs: num(obj.updatedAtMs),
    finishedAtMs: num(obj.finishedAtMs),
  };
}

/**
 * Best-effort extraction of the saved export path from a desktop transfer
 * message ("... saved at /path/to/file.zip; attach it manually ..."), used
 * only when the status payload does not carry exportPath explicitly.
 */
export function extractExportPathFromMessage(
  message: string | null | undefined
): string | null {
  const text = String(message ?? "");
  const match = text.match(
    /saved at\s+((?:[A-Za-z]:[\\/]|\/)[^\s;]+?\.(?:zip|md))(?:\s|;|\.|$)/i
  );
  return match ? match[1] : null;
}

/**
 * Whether a polled job update is worth surfacing as a new stage notice:
 * only when the job or its message actually changed.
 */
export function shouldShowRelayTransferStage(
  previous: RelayTransferJob | null | undefined,
  next: RelayTransferJob
): boolean {
  if (!next.message) return false;
  if (!previous) return true;
  return (
    previous.transferId !== next.transferId ||
    previous.status !== next.status ||
    previous.message !== next.message
  );
}

/** True once polling has run past the phone-side budget. */
export function isRelayTransferPollTimedOut(
  startedPollingAtMs: number,
  nowMs: number
): boolean {
  return nowMs - startedPollingAtMs >= RELAY_TRANSFER_POLL_TIMEOUT_MS;
}

/** Largest skill file the phone will send to the desktop library. */
export const MAX_RELAY_SKILL_IMPORT_CHARS = 256 * 1024;

export interface RelaySkillImportValidation {
  ok: boolean;
  error: string;
  /** Name the desktop parser should fall back to (file stem). */
  fallbackName: string;
}

/** Fallback skill name derived from an imported file name. */
export function relaySkillImportFallbackName(filename: string | null | undefined): string {
  const base = String(filename ?? "").split(/[\\/]/).pop()?.trim() ?? "";
  const stem = base.replace(/\.(?:md|markdown|txt)$/i, "").trim();
  if (!stem || /^skill$/i.test(stem)) return "Imported skill";
  return stem.slice(0, 48);
}

/**
 * Validates a skill file picked on the phone before it is sent to the
 * desktop Skill Library. Only the extension, emptiness, and size are
 * checked here; the desktop parser owns frontmatter/body validation.
 */
export function validateRelaySkillImport(
  filename: string | null | undefined,
  content: string | null | undefined
): RelaySkillImportValidation {
  const fallbackName = relaySkillImportFallbackName(filename);
  const name = String(filename ?? "").trim();
  if (!/\.(?:md|markdown|txt)$/i.test(name)) {
    return {
      ok: false,
      error: "Choose a SKILL.md (or .md / .markdown / .txt) skill file to import.",
      fallbackName,
    };
  }
  const text = String(content ?? "");
  if (!text.trim()) {
    return { ok: false, error: "That skill file is empty.", fallbackName };
  }
  if (text.length > MAX_RELAY_SKILL_IMPORT_CHARS) {
    return {
      ok: false,
      error: "That skill file is larger than 256 KB; trim it before importing.",
      fallbackName,
    };
  }
  return { ok: true, error: "", fallbackName };
}
