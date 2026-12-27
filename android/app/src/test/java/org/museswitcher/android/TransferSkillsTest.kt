package org.museswitcher.android

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.museswitcher.android.data.AccountRecord
import org.museswitcher.android.data.MAX_SKILL_ATTACH
import org.museswitcher.android.data.SkillRecord
import org.museswitcher.android.data.buildSkillAttachContentPrompt
import org.museswitcher.android.data.buildSkillAttachPrompt
import org.museswitcher.android.data.filterSkillsForAttach
import org.museswitcher.android.data.isTransferExportFilename
import org.museswitcher.android.data.isTransferTargetEligible
import org.museswitcher.android.data.listTransferTargets
import org.museswitcher.android.data.normalizeSkillAttachSelection
import org.museswitcher.android.data.parseSkillMarkdown
import org.museswitcher.android.data.serializeSkillMarkdown
import org.museswitcher.android.data.skillAttachFileName
import org.museswitcher.android.data.skillFromJsonElement
import org.museswitcher.android.data.skillsFromBackupJson
import org.museswitcher.android.data.skillsToBackupJson
import org.museswitcher.android.data.slugifySkillName
import org.museswitcher.android.data.toggleSkillAttachSelection
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

class TransferSkillsTest {

    private fun skill(
        id: String,
        name: String = "Skill $id",
        enabled: Boolean = true,
        content: String = "Do the thing.",
    ) = SkillRecord(
        id = id,
        name = name,
        slug = slugifySkillName(name),
        description = "Desc $id",
        category = "Custom",
        content = content,
        enabled = enabled,
        updatedAtMs = 42L,
    )

    @Test
    fun transferTargetEligibilityExcludesSelfAndLoggedOut() {
        val self = AccountRecord(id = "a", alias = "A", authState = "authenticated")
        val ok = AccountRecord(id = "b", alias = "B", authState = "authenticated")
        val unknown = AccountRecord(id = "c", alias = "C", authState = "unknown")
        val out = AccountRecord(id = "d", alias = "D", authState = "logged_out")
        assertFalse(isTransferTargetEligible(self, "a"))
        assertTrue(isTransferTargetEligible(ok, "a"))
        assertTrue(isTransferTargetEligible(unknown, "a"))
        assertFalse(isTransferTargetEligible(out, "a"))
        assertEquals(
            listOf("b", "c"),
            listTransferTargets(listOf(self, ok, unknown, out), "a").map { it.id },
        )
    }

    @Test
    fun transferExportFilenameMatching() {
        assertTrue(isTransferExportFilename("muse-chat-transfer-my-topic.zip"))
        assertTrue(isTransferExportFilename("muse-chat-transfer-my-topic.md"))
        assertTrue(isTransferExportFilename("/tmp/MUSE-CHAT-TRANSFER-Topic (1).ZIP"))
        assertFalse(isTransferExportFilename("muse-chat-transfer-.zip"))
        assertFalse(isTransferExportFilename("other.zip"))
        assertFalse(isTransferExportFilename("muse-chat-transfer-topic.txt"))
        assertFalse(isTransferExportFilename(null))
        assertFalse(isTransferExportFilename(""))
    }

    @Test
    fun skillAttachPromptWording() {
        assertEquals(
            "[Muse Manager Skills] I have attached the following skill file(s): \"One\", \"Two\". " +
                "Read and learn each attached skill, then follow its instructions for my upcoming task " +
                "and keep applying them until I tell you otherwise. Briefly confirm which skill(s) you " +
                "understood and how you will apply them, then wait for my task (or continue the current " +
                "task applying them).",
            buildSkillAttachPrompt(listOf("One", "Two")),
        )
        val content = buildSkillAttachContentPrompt(listOf(skill("1", name = "One", content = "Body.")))
        assertTrue(
            content.startsWith(
                "[Muse Manager Skills] Learn the following skill(s): \"One\". The full skill content " +
                    "is included below because file attachment was not available."
            )
        )
        assertTrue(content.contains("---\nSkill: \"One\"\n\nBody."))
    }

    @Test
    fun skillSelectionRules() {
        val skills = (1..10).map { skill("s$it") } + skill("off", enabled = false)
        assertEquals(
            listOf("s1", "s2"),
            normalizeSkillAttachSelection(skills, listOf("s1", "off", "missing", "s1", "s2")),
        )
        assertEquals(
            MAX_SKILL_ATTACH,
            normalizeSkillAttachSelection(skills, (1..10).map { "s$it" }).size,
        )
        val full = (1..MAX_SKILL_ATTACH).map { "s$it" }
        assertEquals(full, toggleSkillAttachSelection(full, skills[8]))
        assertEquals(full.drop(1), toggleSkillAttachSelection(full, skills[0]))
        assertEquals(full, toggleSkillAttachSelection(full, skill("off", enabled = false)))
        assertEquals(
            listOf("s1", "s10"),
            filterSkillsForAttach(skills, "desc s1").map { it.id },
        )
    }

    @Test
    fun parseAndSerializeSkillMarkdown() {
        val raw = """
            ---
            name: "Code Review"
            slug: code-review
            description: Review PRs carefully
            category: Engineering
            scope: muse_chat
            enabled: false
            ---
            # Instructions
            Be strict.
        """.trimIndent()
        val parsed = parseSkillMarkdown(raw)
        assertEquals("Code Review", parsed.name)
        assertEquals("code-review", parsed.slug)
        assertEquals("Review PRs carefully", parsed.description)
        assertEquals("Engineering", parsed.category)
        assertEquals("muse_chat", parsed.scope)
        assertFalse(parsed.enabled)
        assertTrue(parsed.content.contains("Be strict."))

        val roundTripped = parseSkillMarkdown(serializeSkillMarkdown(parsed.copy(id = "x")))
        assertEquals(parsed.name, roundTripped.name)
        assertEquals(parsed.slug, roundTripped.slug)
        assertEquals(parsed.content, roundTripped.content)

        val noFrontmatter = parseSkillMarkdown("# My Skill\n\nDo it.", fallbackName = "Fallback")
        assertEquals("My Skill", noFrontmatter.name)
        assertEquals("my-skill", noFrontmatter.slug)
        assertEquals("Custom", noFrontmatter.category)
        assertTrue(noFrontmatter.enabled)

        try {
            parseSkillMarkdown("   ")
            fail("empty SKILL.md must throw")
        } catch (e: IllegalArgumentException) {
            assertEquals("SKILL.md content is empty", e.message)
        }
        try {
            parseSkillMarkdown("---\nname: Empty\n---\n")
            fail("missing body must throw")
        } catch (e: IllegalArgumentException) {
            assertTrue(e.message!!.contains("missing its instruction body"))
        }
    }

    @Test
    fun skillAttachFileNameSanitizesSlug() {
        assertEquals("code-review-SKILL.md", skillAttachFileName(skill("1", name = "Code Review")))
        val evil = skill("2").copy(slug = "../../etc/passwd")
        val name = skillAttachFileName(evil)
        assertFalse(name.contains("/"))
        assertTrue(name.endsWith("-SKILL.md"))
    }

    @Test
    fun backupJsonRoundTripPreservesUnknownEntries() {
        val known = skill("s1", name = "Known")
        val unknown = buildJsonObject { put("futureField", JsonPrimitive("keep-me")) }
        val raw = skillsToBackupJson(listOf(known), listOf(unknown))
        assertEquals(2, raw.size)
        val parsed = skillsFromBackupJson(raw)
        assertEquals(listOf("s1"), parsed.map { it.id })
        assertEquals("Known", parsed[0].name)
        assertEquals(42L, parsed[0].updatedAtMs)
        assertNull(skillFromJsonElement(unknown))
        // A deleted typed skill stays deleted: its stale raw copy is dropped.
        val afterDelete = skillsToBackupJson(emptyList(), raw)
        assertEquals(listOf(unknown), afterDelete)
    }
}
