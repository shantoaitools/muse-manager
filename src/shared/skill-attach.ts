/**
 * Skill Attach: attach stored Skill Library skills to the current chat.
 *
 * The renderer picker lists every stored skill; disabled skills are shown
 * (marked as disabled) but are not selectable, because the library toggle
 * means the skill is off. Only enabled skills can be attached, at most
 * MAX_SKILL_ATTACH at a time.
 *
 * The native side (macOS / Windows) writes each selected skill to a temp
 * `<slug>-SKILL.md` file, attaches the files to the active chat, and sends
 * the training prompt below with the final attachment (auto-submit). If
 * file attachment is unavailable it falls back to inserting the
 * content-variant prompt plus the full skill contents into the composer
 * and submitting that instead.
 *
 * The two prompt texts below are the canonical wording. The native
 * implementations duplicate them verbatim; keep all copies in sync.
 */

export const MAX_SKILL_ATTACH = 8;

/** Minimal stored-skill shape needed by the picker and prompt builders. */
export interface SkillAttachCandidate {
  id: string;
  name: string;
  slug: string;
  description: string;
  category: string;
  enabled: boolean;
  content?: string;
}

/** A skill can be attached only while it is enabled in the library. */
export function isSkillAttachSelectable(
  skill: Pick<SkillAttachCandidate, "id" | "enabled"> | null | undefined
): boolean {
  return Boolean(skill && skill.id && skill.enabled);
}

/**
 * Lists stored skills for the picker, filtered by a free-text query matched
 * (case-insensitively) against name, description, category, and slug.
 * Disabled skills stay in the list so users can see why a skill is missing
 * from the selectable set; library order is preserved.
 */
export function filterSkillsForAttach<T extends SkillAttachCandidate>(
  skills: readonly T[] | null | undefined,
  query: string | null | undefined
): T[] {
  if (!skills) return [];
  const q = (query ?? "").trim().toLowerCase();
  if (!q) return [...skills];
  return skills.filter((skill) =>
    [skill.name, skill.description, skill.category, skill.slug].some((field) =>
      (field ?? "").toLowerCase().includes(q)
    )
  );
}

/**
 * Normalizes a picker selection against the stored skills: drops unknown
 * or disabled ids and duplicates, preserves selection order, and caps the
 * result at MAX_SKILL_ATTACH.
 */
export function normalizeSkillAttachSelection(
  skills: readonly SkillAttachCandidate[] | null | undefined,
  selectedIds: readonly string[] | null | undefined
): string[] {
  if (!skills || !selectedIds) return [];
  const selectable = new Set(
    skills.filter(isSkillAttachSelectable).map((skill) => skill.id)
  );
  const result: string[] = [];
  for (const id of selectedIds) {
    if (!selectable.has(id) || result.includes(id)) continue;
    result.push(id);
    if (result.length >= MAX_SKILL_ATTACH) break;
  }
  return result;
}

/**
 * Toggles one skill in the selection. Selecting a disabled skill, or
 * selecting beyond MAX_SKILL_ATTACH, leaves the selection unchanged.
 */
export function toggleSkillAttachSelection(
  selectedIds: readonly string[],
  skill: Pick<SkillAttachCandidate, "id" | "enabled"> | null | undefined
): string[] {
  if (!skill || !skill.id) return [...selectedIds];
  if (selectedIds.includes(skill.id)) {
    return selectedIds.filter((id) => id !== skill.id);
  }
  if (!isSkillAttachSelectable(skill)) return [...selectedIds];
  if (selectedIds.length >= MAX_SKILL_ATTACH) return [...selectedIds];
  return [...selectedIds, skill.id];
}

/** Joins skill names for the training prompt: `"Name One", "Name Two"`. */
export function joinSkillNames(names: readonly string[] | null | undefined): string {
  const cleaned = (names ?? [])
    .map((name) => (name ?? "").trim())
    .filter(Boolean)
    .map((name) => `"${name.replace(/"/g, "'")}"`);
  return cleaned.length > 0 ? cleaned.join(", ") : "the selected skill(s)";
}

const SKILL_ATTACH_TRAINING_TAIL =
  "Read and learn each attached skill, then follow its instructions for my upcoming task and keep applying them until I tell you otherwise. Briefly confirm which skill(s) you understood and how you will apply them, then wait for my task (or continue the current task applying them).";

/** Training prompt sent with the attached SKILL.md file(s). */
export function buildSkillAttachPrompt(names: readonly string[]): string {
  return `[Muse Manager Skills] I have attached the following skill file(s): ${joinSkillNames(names)}. ${SKILL_ATTACH_TRAINING_TAIL}`;
}

/**
 * Content-fallback variant: replaces the first sentence of the training
 * prompt and appends each skill's full content below it.
 */
export function buildSkillAttachContentPrompt(
  skills: ReadonlyArray<Pick<SkillAttachCandidate, "name" | "content">>
): string {
  const names = skills.map((skill) => skill.name);
  const head = `[Muse Manager Skills] Learn the following skill(s): ${joinSkillNames(names)}. The full skill content is included below because file attachment was not available. ${SKILL_ATTACH_TRAINING_TAIL}`;
  const sections = skills
    .map((skill) => {
      const content = (skill.content ?? "").trim();
      return content ? `---\nSkill: "${skill.name.trim()}"\n\n${content}` : "";
    })
    .filter(Boolean);
  return sections.length > 0 ? `${head}\n\n${sections.join("\n\n")}` : head;
}
