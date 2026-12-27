import test from "node:test";
import assert from "node:assert/strict";
import {
  MAX_SKILL_ATTACH,
  buildSkillAttachContentPrompt,
  buildSkillAttachPrompt,
  filterSkillsForAttach,
  isSkillAttachSelectable,
  joinSkillNames,
  normalizeSkillAttachSelection,
  toggleSkillAttachSelection,
  type SkillAttachCandidate,
} from "../shared/skill-attach";

function skill(
  id: string,
  overrides: Partial<SkillAttachCandidate> = {}
): SkillAttachCandidate & { content: string } {
  return {
    id,
    name: `Skill ${id}`,
    slug: `skill-${id}`,
    description: `Description ${id}`,
    category: "General",
    enabled: true,
    content: `Content ${id}`,
    ...overrides,
  };
}

test("skill attach prompts match the exact contract wording", () => {
  assert.equal(
    buildSkillAttachPrompt(["Code Review", "Deep Research"]),
    '[Muse Manager Skills] I have attached the following skill file(s): "Code Review", "Deep Research". Read and learn each attached skill, then follow its instructions for my upcoming task and keep applying them until I tell you otherwise. Briefly confirm which skill(s) you understood and how you will apply them, then wait for my task (or continue the current task applying them).'
  );
  assert.equal(
    buildSkillAttachPrompt(["Code Review"]),
    '[Muse Manager Skills] I have attached the following skill file(s): "Code Review". Read and learn each attached skill, then follow its instructions for my upcoming task and keep applying them until I tell you otherwise. Briefly confirm which skill(s) you understood and how you will apply them, then wait for my task (or continue the current task applying them).'
  );
});

test("content fallback prompt replaces the first sentence and appends skill content", () => {
  const prompt = buildSkillAttachContentPrompt([
    { name: "Code Review", content: "Review carefully." },
    { name: "Deep Research", content: "Cite sources." },
  ]);
  assert.ok(
    prompt.startsWith(
      '[Muse Manager Skills] Learn the following skill(s): "Code Review", "Deep Research". The full skill content is included below because file attachment was not available. Read and learn each attached skill,'
    )
  );
  assert.ok(prompt.includes('---\nSkill: "Code Review"\n\nReview carefully.'));
  assert.ok(prompt.includes('---\nSkill: "Deep Research"\n\nCite sources.'));
  assert.ok(!prompt.includes("I have attached the following skill file(s)"));
});

test("joinSkillNames trims, quotes, and handles empty input", () => {
  assert.equal(joinSkillNames([" A ", "", "B"]), '"A", "B"');
  assert.equal(joinSkillNames([]), "the selected skill(s)");
  assert.equal(joinSkillNames(null), "the selected skill(s)");
  assert.equal(joinSkillNames(undefined), "the selected skill(s)");
});

test("picker lists all stored skills, disabled included but not selectable", () => {
  const skills = [skill("a"), skill("b", { enabled: false }), skill("c")];
  assert.deepEqual(
    filterSkillsForAttach(skills, "").map((s) => s.id),
    ["a", "b", "c"]
  );
  assert.equal(isSkillAttachSelectable(skills[0]), true);
  assert.equal(isSkillAttachSelectable(skills[1]), false);
  assert.equal(isSkillAttachSelectable(null), false);
  assert.equal(isSkillAttachSelectable(undefined), false);
});

test("picker search matches name, description, category, and slug", () => {
  const skills = [
    skill("a", { name: "Code Review", slug: "review", description: "Check PRs", category: "Engineering" }),
    skill("b", { name: "Story Writer", slug: "story", description: "Write tales", category: "Creative" }),
  ];
  assert.deepEqual(filterSkillsForAttach(skills, "code").map((s) => s.id), ["a"]);
  assert.deepEqual(filterSkillsForAttach(skills, "TALES").map((s) => s.id), ["b"]);
  assert.deepEqual(filterSkillsForAttach(skills, "engineering").map((s) => s.id), ["a"]);
  assert.deepEqual(filterSkillsForAttach(skills, "story").map((s) => s.id), ["b"]);
  assert.deepEqual(filterSkillsForAttach(skills, "  review  ").map((s) => s.id), ["a"]);
  assert.deepEqual(filterSkillsForAttach(skills, "nope"), []);
  assert.deepEqual(filterSkillsForAttach(null, "x"), []);
  assert.deepEqual(filterSkillsForAttach(undefined, null), []);
});

test("selection toggle respects disabled skills and the attach cap", () => {
  const skills = Array.from({ length: MAX_SKILL_ATTACH + 2 }, (_, i) => skill(String(i)));
  let selected: string[] = [];
  for (const s of skills) selected = toggleSkillAttachSelection(selected, s);
  assert.equal(selected.length, MAX_SKILL_ATTACH);
  assert.deepEqual(selected, skills.slice(0, MAX_SKILL_ATTACH).map((s) => s.id));

  // Toggling a selected skill removes it, freeing a slot.
  selected = toggleSkillAttachSelection(selected, skills[0]);
  assert.equal(selected.length, MAX_SKILL_ATTACH - 1);
  selected = toggleSkillAttachSelection(selected, skills[MAX_SKILL_ATTACH]);
  assert.equal(selected.length, MAX_SKILL_ATTACH);

  const disabled = skill("off", { enabled: false });
  assert.deepEqual(toggleSkillAttachSelection([], disabled), []);
  assert.deepEqual(toggleSkillAttachSelection(["a"], null), ["a"]);
});

test("normalize selection drops unknown, disabled, and duplicate ids and caps", () => {
  const skills = [
    ...Array.from({ length: MAX_SKILL_ATTACH + 2 }, (_, i) => skill(String(i))),
    skill("off", { enabled: false }),
  ];
  const ids = ["1", "off", "missing", "1", "0", "2", "3", "4", "5", "6", "7", "8", "9"];
  const normalized = normalizeSkillAttachSelection(skills, ids);
  assert.equal(normalized.length, MAX_SKILL_ATTACH);
  assert.deepEqual(normalized.slice(0, 3), ["1", "0", "2"]);
  assert.deepEqual(normalizeSkillAttachSelection(null, ["1"]), []);
  assert.deepEqual(normalizeSkillAttachSelection(skills, null), []);
});
