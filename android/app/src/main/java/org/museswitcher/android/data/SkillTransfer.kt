package org.museswitcher.android.data

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put

/**
 * Chat Transfer + Skill Attach shared logic for Android.
 *
 * The prompt texts below duplicate src/shared/transfer.ts and
 * src/shared/skill-attach.ts verbatim; keep all copies in sync. The SKILL.md
 * parse/serialize/slugify helpers are faithful ports of
 * src/shared/skills-plugins.ts.
 */

const val TRANSFER_EXPORT_PROMPT: String = """[Muse Manager Transfer] Please create ONE complete export/backup file of ONLY this specific chat and attach it to your reply as a downloadable file.

Requirements:
- Cover this chat from the very beginning to now: the full transcript (every user and assistant message), all decisions, files/attachments shared or produced, current progress, pending items, blockers, and the exact next step. Do not include any other chat or account-wide data.
- Prefer a single .zip named muse-chat-transfer-<short-topic>.zip containing chat-export.md (progress summary, decisions, pending items, and the exact next step at the top, then the full transcript), manifest.md, and attachments/ with copies of every file/attachment you can include. If a .zip is not possible, attach one .md file using the same name pattern, containing everything and explicitly listing anything you could not include and why.
- Attach the file to this reply and add only a one-line confirmation naming the file. Do not ask follow-up questions."""

const val TRANSFER_IMPORT_PROMPT: String =
    "[Muse Manager Transfer] Import and read the attached complete chat export file. It contains the full previous chat, its files/attachments, decisions, progress, pending items, and the exact next step. Understand what was being worked on and how far it progressed, briefly confirm what you understood and the next step, then continue from exactly where the previous chat left off. Do not restart work that is already done."

const val MAX_SKILL_ATTACH: Int = 8

/** Largest file the Transfer import (or a skill attach) will upload: 20 MB. */
const val MAX_TRANSFER_UPLOAD_BYTES: Long = 20L * 1024L * 1024L

private const val SKILL_ATTACH_TRAINING_TAIL: String =
    "Read and learn each attached skill, then follow its instructions for my upcoming task and keep applying them until I tell you otherwise. Briefly confirm which skill(s) you understood and how you will apply them, then wait for my task (or continue the current task applying them)."

/** Joins skill names for the training prompt: `"Name One", "Name Two"`. */
fun joinSkillNames(names: List<String>): String {
    val cleaned = names
        .map { it.trim() }
        .filter { it.isNotEmpty() }
        .map { "\"${it.replace("\"", "'")}\"" }
    return if (cleaned.isNotEmpty()) cleaned.joinToString(", ") else "the selected skill(s)"
}

/** Training prompt sent with the attached SKILL.md file(s). */
fun buildSkillAttachPrompt(names: List<String>): String =
    "[Muse Manager Skills] I have attached the following skill file(s): ${joinSkillNames(names)}. $SKILL_ATTACH_TRAINING_TAIL"

/**
 * Content-fallback variant: replaces the first sentence of the training
 * prompt and appends each skill's full content below it.
 */
fun buildSkillAttachContentPrompt(skills: List<SkillRecord>): String {
    val names = skills.map { it.name }
    val head = "[Muse Manager Skills] Learn the following skill(s): ${joinSkillNames(names)}. " +
        "The full skill content is included below because file attachment was not available. " +
        SKILL_ATTACH_TRAINING_TAIL
    val sections = skills.mapNotNull { skill ->
        val content = skill.content.trim()
        if (content.isEmpty()) null else "---\nSkill: \"${skill.name.trim()}\"\n\n$content"
    }
    return if (sections.isNotEmpty()) "$head\n\n${sections.joinToString("\n\n")}" else head
}

/**
 * An account can receive a transferred chat when it is not the account the
 * chat currently lives in and it is not known to be signed out. Accounts
 * whose sign-in state is still "unknown" stay eligible.
 */
fun isTransferTargetEligible(account: AccountRecord, activeAccountId: String?): Boolean {
    if (account.id.isEmpty()) return false
    if (!activeAccountId.isNullOrEmpty() && account.id == activeAccountId) return false
    return account.authState != "logged_out"
}

fun listTransferTargets(
    accounts: List<AccountRecord>,
    activeAccountId: String?,
): List<AccountRecord> = accounts.filter { isTransferTargetEligible(it, activeAccountId) }

/**
 * Matches the export file name requested by the export prompt:
 * muse-chat-transfer-<short-topic>.zip (preferred) or .md (fallback).
 * Accepts a bare file name or a full path, is case-insensitive, and
 * tolerates the " (1)" suffix browsers add to duplicate downloads.
 */
fun isTransferExportFilename(name: String?): Boolean {
    if (name.isNullOrBlank()) return false
    val base = name.split('/', '\\').lastOrNull()?.trim().orEmpty()
    return Regex("""^muse-chat-transfer-.+?(?: \(\d+\))?\.(?:zip|md)$""", RegexOption.IGNORE_CASE)
        .matches(base)
}

/**
 * One stored skill. Mirrors the desktop SkillRecord shape exactly so the
 * raw-JSON `skills` collection in .musebackup / WebDAV backups round-trips
 * between desktop and Android.
 */
@Serializable
data class SkillRecord(
    val id: String,
    val name: String,
    val slug: String,
    val description: String = "",
    val category: String = "Custom",
    val content: String = "",
    val enabled: Boolean = true,
    val scope: String = "global", // "global" | "muse_chat" | "group_chat"
    val sourcePath: String? = null,
    val pluginId: String? = null,
    val updatedAtMs: Long = System.currentTimeMillis(),
)

/**
 * Migrates legacy Chinese/Korean seeded default skills (desktop `skill-*`
 * and `preset-*` ids, incl. legacy concise-cn/concise-zh) to English.
 * Only known default ids whose stored copy contains Han/Hangul are replaced;
 * user-created skills are never touched. Enabled/scope/links are preserved.
 */
fun migrateLegacyDefaultSkills(skills: List<SkillRecord>): List<SkillRecord> {
    fun rep(id: String, name: String, slug: String, description: String, category: String, content: String) =
        SkillRecord(id, name, slug, description, category, content)
    val replacements = listOf(
        rep("skill-research-brief", "In-depth research brief", "research-brief", "Lead with the conclusion, then present sections on facts, data sources, competitor comparison, risks, and recommendations.", "Research & analysis", "# In-depth research brief guidelines\n- Open with the core conclusion in 3 sentences or fewer.\n- Distinguish [verified facts] from [reasonable inferences], and cite sources or evidence for key conclusions.\n- List at least 2 counterarguments or potential risks.\n- End with an actionable next-steps checklist."),
        rep("skill-code-reviewer", "Strict code review", "code-reviewer", "Locate security vulnerabilities, concurrency races, and edge-case defects by P0/P1/P2 priority and provide minimal fix patches.", "Engineering", "# Strict code review checklist\n- Grade findings as P0 (blocking/security), P1 (logic defects/performance), or P2 (maintainability).\n- Focus on null/empty edge cases, concurrency locks, authorization bypasses, swallowed errors, and resource leaks.\n- For each issue, give the exact code location and the smallest viable fix."),
        rep("skill-concise-cn", "Concise expression", "concise-expression", "Cut filler and pleasantries, get straight to the point, and prefer short sentences and structured lists.", "Writing & formatting", "# Concise expression constraints\n- No opening pleasantries and no restating the question.\n- Prefer numbered lists and Markdown tables for complex information.\n- If a key premise is missing, give the best default answer first, then add 1-2 clarifying questions."),
        rep("preset-concise-en", "Ultra-Concise English", "concise", "Reply with conclusions and key points only; no pleasantries or preamble.", "General", "Always reply in English; lead with the conclusion, key evidence, and actionable plan. No pleasantries or redundant preamble."),
        rep("preset-concise-zh", "Ultra-Concise English", "concise", "Reply with conclusions and key points only; no pleasantries or preamble.", "General", "Always reply in English; lead with the conclusion, key evidence, and actionable plan. No pleasantries or redundant preamble."),
        rep("preset-arch-review", "Architecture & Risk Review", "arch-review", "Review across stability, edge cases, security, and performance.", "Engineering", "When analyzing a technical plan, check edge cases, concurrency races, permission security, and resource usage first; call out trade-offs, potential risks, and actionable fixes."),
        rep("preset-fact-check", "Cross Fact-Check", "fact-check", "Flag flaws in prior statements or premises before adding new conclusions.", "Review", "If the shared context or prior members' statements contain factual errors, logical contradictions, flawed assumptions, or omissions, point them out and correct them one by one before giving your additional judgment."),
        rep("preset-deep-research", "Deep Research Report", "research", "Structured background, multi-dimension comparison table, core conclusions, and sources.", "Research", "Answer as a structured research report: 1) core conclusion summary (max 3); 2) key-dimension comparison table; 3) risks and blind spots; 4) recommended next actions."),
        rep("preset-code-refactor", "Code Refactoring Expert", "refactor", "Focus on readability, modularity, type safety, and minimal-change principles.", "Engineering", "When reviewing or refactoring code, follow minimal-change principles: eliminate hidden bugs, edge-case flaws, and duplicated logic first, keep interfaces backward compatible, and include key change notes and test suggestions."),
    )
    return skills.map { sk ->
        val legacy = containsCjk(sk.name) || containsCjk(sk.description) ||
            containsCjk(sk.category) || containsCjk(sk.content) || containsCjk(sk.slug)
        val replacement = if (legacy) replacements.firstOrNull { it.id == sk.id } else null
        if (replacement == null) {
            sk
        } else {
            sk.copy(
                name = replacement.name,
                slug = replacement.slug,
                description = replacement.description,
                category = replacement.category,
                content = replacement.content,
            )
        }
    }
}

/** A skill can be attached only while it is enabled in the library. */
fun isSkillAttachSelectable(skill: SkillRecord?): Boolean =
    skill != null && skill.id.isNotEmpty() && skill.enabled

/**
 * Lists stored skills for the picker, filtered by a free-text query matched
 * (case-insensitively) against name, description, category, and slug.
 * Disabled skills stay in the list; library order is preserved.
 */
fun filterSkillsForAttach(skills: List<SkillRecord>, query: String?): List<SkillRecord> {
    val q = query?.trim()?.lowercase().orEmpty()
    if (q.isEmpty()) return skills.toList()
    return skills.filter { skill ->
        listOf(skill.name, skill.description, skill.category, skill.slug)
            .any { it.lowercase().contains(q) }
    }
}

/**
 * Normalizes a picker selection against the stored skills: drops unknown
 * or disabled ids and duplicates, preserves selection order, and caps the
 * result at [MAX_SKILL_ATTACH].
 */
fun normalizeSkillAttachSelection(
    skills: List<SkillRecord>,
    selectedIds: List<String>,
): List<String> {
    val selectable = skills.filter { isSkillAttachSelectable(it) }.map { it.id }.toSet()
    val result = mutableListOf<String>()
    for (id in selectedIds) {
        if (id !in selectable || id in result) continue
        result.add(id)
        if (result.size >= MAX_SKILL_ATTACH) break
    }
    return result
}

/**
 * Toggles one skill in the selection. Selecting a disabled skill, or
 * selecting beyond [MAX_SKILL_ATTACH], leaves the selection unchanged.
 */
fun toggleSkillAttachSelection(
    selectedIds: List<String>,
    skill: SkillRecord?,
): List<String> {
    if (skill == null || skill.id.isEmpty()) return selectedIds.toList()
    if (skill.id in selectedIds) return selectedIds.filter { it != skill.id }
    if (!isSkillAttachSelectable(skill)) return selectedIds.toList()
    if (selectedIds.size >= MAX_SKILL_ATTACH) return selectedIds.toList()
    return selectedIds + skill.id
}

fun slugifySkillName(name: String): String {
    val cleaned = name
        .trim()
        .lowercase()
        .replace(Regex("[^a-z0-9\\u4e00-\\u9fa5_-]+"), "-")
        .replace(Regex("^-+|-+$"), "")
    return cleaned.take(32).ifEmpty { "skill" }
}

/**
 * Parses a standard SKILL.md document with optional YAML frontmatter.
 * Faithful port of parseSkillMarkdown in src/shared/skills-plugins.ts;
 * throws IllegalArgumentException with the same messages on empty input or
 * a missing instruction body. The caller assigns id/updatedAtMs.
 */
fun parseSkillMarkdown(
    raw: String,
    fallbackName: String = "Untitled Skill",
    sourcePath: String? = null,
): SkillRecord {
    val text = raw.removePrefix("\uFEFF").trim()
    require(text.isNotEmpty()) { "SKILL.md content is empty" }

    var frontmatter: Map<String, String> = emptyMap()
    var body = text

    val fmMatch = Regex("""^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$""").find(text)
    if (fmMatch != null) {
        val yamlBlock = fmMatch.groupValues[1]
        body = fmMatch.groupValues[2].trim()
        val parsed = LinkedHashMap<String, String>()
        for (line in yamlBlock.split(Regex("\r?\n"))) {
            val m = Regex("""^\s*([a-zA-Z0-9_-]+)\s*:\s*(.*)$""").find(line) ?: continue
            val key = m.groupValues[1].lowercase()
            var value = m.groupValues[2].trim()
            if ((value.startsWith("\"") && value.endsWith("\"") && value.length >= 2) ||
                (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
            ) {
                value = value.substring(1, value.length - 1)
            }
            parsed[key] = value
        }
        frontmatter = parsed
    }

    var name = frontmatter["name"]?.trim().orEmpty()
    if (name.isEmpty()) {
        val h1 = Regex("""^#\s+(.+)$""", RegexOption.MULTILINE).find(body)
        name = h1?.groupValues?.get(1)?.trim() ?: fallbackName
    }
    name = name.take(48)

    val description = frontmatter["description"]?.trim().orEmpty().take(160)
    val category = (frontmatter["category"]?.takeIf { it.isNotEmpty() } ?: "Custom").trim().take(24)
    val rawScope = (frontmatter["scope"]?.takeIf { it.isNotEmpty() } ?: "global").trim().lowercase()
    val scope = if (rawScope == "muse_chat" || rawScope == "group_chat") rawScope else "global"
    val slug = slugifySkillName(frontmatter["slug"]?.takeIf { it.isNotEmpty() } ?: name)
    val content = body.take(6000)
    require(content.isNotEmpty()) { "Skill \"$name\" is missing its instruction body" }

    return SkillRecord(
        id = "",
        name = name,
        slug = slug,
        description = description,
        category = category,
        content = content,
        enabled = frontmatter["enabled"] != "false",
        scope = scope,
        sourcePath = sourcePath,
        pluginId = null,
        updatedAtMs = 0L,
    )
}

/** Faithful port of serializeSkillMarkdown in src/shared/skills-plugins.ts. */
fun serializeSkillMarkdown(skill: SkillRecord): String {
    fun esc(s: String): String = s.replace(Regex("\r?\n"), " ").replace("\"", "\\\"")
    return listOf(
        "---",
        "name: \"${esc(skill.name)}\"",
        "slug: \"${esc(skill.slug)}\"",
        "description: \"${esc(skill.description)}\"",
        "category: \"${esc(skill.category)}\"",
        "scope: \"${skill.scope}\"",
        "enabled: ${if (skill.enabled) "true" else "false"}",
        "---",
        "",
        skill.content.trim(),
        "",
    ).joinToString("\n")
}

/**
 * The `<slug>-SKILL.md` file name a skill is attached/exported as. The slug
 * is re-slugified so a hand-edited store can never smuggle a path separator
 * into the file name.
 */
fun skillAttachFileName(skill: SkillRecord): String {
    val rawSlug = skill.slug.trim().ifEmpty { skill.name }
    val slug = slugifySkillName(rawSlug).take(80).trim('-').ifEmpty { "skill" }
    return "$slug-SKILL.md"
}

/** Serializes a skill to the desktop raw-JSON backup shape. */
fun skillToJsonElement(skill: SkillRecord): JsonElement = buildJsonObject {
    put("id", skill.id)
    put("name", skill.name)
    put("slug", skill.slug)
    put("description", skill.description)
    put("category", skill.category)
    put("content", skill.content)
    put("enabled", skill.enabled)
    put("scope", skill.scope)
    if (skill.sourcePath != null) put("sourcePath", skill.sourcePath) else put("sourcePath", JsonNull)
    if (skill.pluginId != null) put("pluginId", skill.pluginId) else put("pluginId", JsonNull)
    put("updatedAtMs", skill.updatedAtMs)
}

/**
 * Tolerantly parses one raw-JSON backup skill entry. Returns null for
 * entries that are not recognizable skills (no id or no name), so callers
 * can preserve them untouched in the raw backup collection.
 */
fun skillFromJsonElement(element: JsonElement): SkillRecord? {
    val obj = runCatching { element.jsonObject }.getOrNull() ?: return null
    fun str(key: String): String? =
        (obj[key] as? JsonPrimitive)?.contentOrNull
    val id = str("id")?.trim().orEmpty()
    val name = str("name")?.trim().orEmpty()
    if (id.isEmpty() || name.isEmpty()) return null
    val scope = str("scope")?.trim()?.lowercase()
    return SkillRecord(
        id = id,
        name = name.take(48),
        slug = slugifySkillName(str("slug")?.takeIf { it.isNotBlank() } ?: name),
        description = str("description")?.trim().orEmpty().take(160),
        category = str("category")?.trim()?.ifEmpty { "Custom" }?.take(24) ?: "Custom",
        content = str("content").orEmpty().take(6000),
        enabled = (obj["enabled"] as? JsonPrimitive)?.booleanOrNull ?: true,
        scope = if (scope == "muse_chat" || scope == "group_chat") scope else "global",
        sourcePath = str("sourcePath"),
        pluginId = str("pluginId"),
        updatedAtMs = (obj["updatedAtMs"] as? JsonPrimitive)?.longOrNull ?: 0L,
    )
}

/**
 * Builds the raw-JSON `skills` backup collection from the typed library,
 * preserving any raw entries that do not parse as skills (unknown future
 * shapes) so a backup round-trip never drops data Android does not model.
 * Typed skills win over stale raw copies with the same id, and deleted
 * typed skills stay deleted because their raw copy is not re-added.
 */
fun skillsToBackupJson(
    skills: List<SkillRecord>,
    previousRaw: List<JsonElement>,
): List<JsonElement> {
    val unknownRaw = previousRaw.filter { skillFromJsonElement(it) == null }
    return skills.map { skillToJsonElement(it) } + unknownRaw
}

/** Parses the recognizable skills out of a raw-JSON backup collection. */
fun skillsFromBackupJson(raw: List<JsonElement>): List<SkillRecord> {
    val byId = LinkedHashMap<String, SkillRecord>()
    for (element in raw) {
        val skill = skillFromJsonElement(element) ?: continue
        byId[skill.id] = skill
    }
    return byId.values.toList()
}
