package org.museswitcher.android

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.museswitcher.android.data.MuseJson
import org.museswitcher.android.data.NETWORK_PROJECT_BLOCKED
import org.museswitcher.android.data.NETWORK_PROJECT_COMPLETED
import org.museswitcher.android.data.NETWORK_PROJECT_PAUSED
import org.museswitcher.android.data.NETWORK_PROJECT_PLANNING
import org.museswitcher.android.data.NETWORK_PROJECT_RUNNING
import org.museswitcher.android.data.NETWORK_ROLE_COORDINATOR
import org.museswitcher.android.data.NETWORK_ROLE_INTEGRATOR
import org.museswitcher.android.data.NETWORK_ROLE_WORKER
import org.museswitcher.android.data.NETWORK_TASK_BLOCKED
import org.museswitcher.android.data.NETWORK_TASK_DONE
import org.museswitcher.android.data.NETWORK_TASK_FAILED
import org.museswitcher.android.data.NETWORK_TASK_PENDING
import org.museswitcher.android.data.NETWORK_TASK_RUNNING
import org.museswitcher.android.data.NetworkMember
import org.museswitcher.android.data.NetworkProject
import org.museswitcher.android.data.NetworkTask
import org.museswitcher.android.data.PersistedAppState
import org.museswitcher.android.data.SkillRecord
import org.museswitcher.android.data.buildNetworkDependencyFileContent
import org.museswitcher.android.data.buildNetworkPlanPrompt
import org.museswitcher.android.data.buildNetworkTaskPrompt
import org.museswitcher.android.data.cleanNetworkResult
import org.museswitcher.android.data.ensureNetworkIntegrationTask
import org.museswitcher.android.data.finalizeNetworkProjectIfDone
import org.museswitcher.android.data.networkConcurrency
import org.museswitcher.android.data.networkDependencyFileName
import org.museswitcher.android.data.networkDependencyOutputs
import org.museswitcher.android.data.parseNetworkPlan
import org.museswitcher.android.data.propagateNetworkBlocked
import org.museswitcher.android.data.readyNetworkTasks
import org.museswitcher.android.data.reassignNetworkTask
import org.museswitcher.android.data.recoverInterruptedNetworkProjects
import org.museswitcher.android.data.retryNetworkTask
import org.museswitcher.android.data.selectDispatchableNetworkTasks
import org.museswitcher.android.data.shouldAttachNetworkDependencyFile
import org.museswitcher.android.data.validateNetworkProject

class MuseNetworkTest {

    private fun member(
        id: String,
        role: String = NETWORK_ROLE_WORKER,
        responsibility: String = "Does $id work",
        skillIds: List<String> = emptyList(),
    ) = NetworkMember(
        accountId = id,
        alias = "Alias $id",
        responsibility = responsibility,
        role = role,
        skillIds = skillIds,
    )

    private fun task(
        id: String,
        assignee: String,
        dependsOn: List<String> = emptyList(),
        status: String = NETWORK_TASK_PENDING,
        result: String = "",
        error: String = "",
        integration: Boolean = false,
    ) = NetworkTask(
        id = id,
        title = "Task $id",
        instructions = "Do task $id",
        assigneeAccountId = assignee,
        dependsOn = dependsOn,
        status = status,
        result = result,
        error = error,
        integration = integration,
    )

    private fun project(
        members: List<NetworkMember> = listOf(
            member("a"),
            member("b"),
            member("c", role = NETWORK_ROLE_INTEGRATOR),
            member("d", role = NETWORK_ROLE_COORDINATOR),
        ),
        tasks: List<NetworkTask> = emptyList(),
        status: String = "draft",
    ) = NetworkProject(
        id = "p1",
        name = "Launch",
        goal = "Ship the launch plan",
        status = status,
        members = members,
        tasks = tasks,
        createdAtMs = 1L,
        updatedAtMs = 1L,
    )

    @Test
    fun validationCatchesRoleAndDependencyProblems() {
        assertTrue(validateNetworkProject(project(tasks = listOf(task("t1", "a")))).isEmpty())

        val twoIntegrators = project(
            members = listOf(
                member("a"),
                member("b", role = NETWORK_ROLE_INTEGRATOR),
                member("c", role = NETWORK_ROLE_INTEGRATOR),
            )
        )
        assertTrue(
            validateNetworkProject(twoIntegrators)
                .any { it.contains("Exactly one member must have the integrator role") }
        )

        val cycle = project(
            tasks = listOf(
                task("t1", "a", dependsOn = listOf("t2")),
                task("t2", "b", dependsOn = listOf("t1")),
            )
        )
        assertTrue(validateNetworkProject(cycle).any { it.contains("cycle") })

        val badAssignee = project(tasks = listOf(task("t1", "missing")))
        assertTrue(
            validateNetworkProject(badAssignee, knownAccountIds = setOf("a", "b", "c", "d"))
                .any { it.contains("not a project member") }
        )
        assertTrue(
            validateNetworkProject(project(), knownAccountIds = setOf("a"))
                .any { it.contains("no longer exists") }
        )
    }

    @Test
    fun readinessAndBlockedPropagation() {
        val p = project(
            tasks = listOf(
                task("t1", "a", status = NETWORK_TASK_DONE, result = "one"),
                task("t2", "b", dependsOn = listOf("t1")),
                task("t3", "a", dependsOn = listOf("t2")),
                task("t4", "b", status = NETWORK_TASK_FAILED, error = "quota"),
                task("t5", "a", dependsOn = listOf("t4")),
            )
        )
        assertEquals(listOf("t2"), readyNetworkTasks(p).map { it.id })

        val propagated = propagateNetworkBlocked(p, nowMs = 10L)
        val t5 = propagated.tasks.first { it.id == "t5" }
        assertEquals(NETWORK_TASK_BLOCKED, t5.status)
        assertTrue(t5.error.contains("Task t4"))
        assertTrue(t5.error.contains("quota"))

        // Once the failed dependency is retried and done, the blocked
        // downstream task returns to pending.
        val retried = retryNetworkTask(propagated, "t4", nowMs = 11L)
        assertEquals(
            NETWORK_TASK_PENDING,
            retried.tasks.first { it.id == "t4" }.status,
        )
        assertEquals(
            NETWORK_TASK_PENDING,
            retried.tasks.first { it.id == "t5" }.status,
        )
    }

    @Test
    fun dispatchSelectionRespectsConcurrencyAccountsAndForeground() {
        val p = project(
            tasks = listOf(
                task("t1", "a"),
                task("t2", "a"), // same account as t1: serialized per member
                task("t3", "b"),
                task("t4", "d"),
                task("t5", "b", dependsOn = listOf("t1")), // not ready
            )
        )
        assertEquals(
            listOf("t1", "t3"),
            selectDispatchableNetworkTasks(p, busyAccountIds = emptySet(), runningCount = 0, maxParallel = 2)
                .map { it.id },
        )
        assertEquals(
            listOf("t3", "t4"),
            selectDispatchableNetworkTasks(p, busyAccountIds = setOf("a"), runningCount = 1, maxParallel = 3)
                .map { it.id },
        )
        // A foreground (proxy-mismatched) task runs alone.
        assertEquals(
            listOf("t3"),
            selectDispatchableNetworkTasks(
                p,
                busyAccountIds = setOf("a"),
                runningCount = 0,
                maxParallel = 4,
                foregroundAccountIds = setOf("b"),
            ).map { it.id },
        )
        // While a foreground task runs, nothing new dispatches.
        assertTrue(
            selectDispatchableNetworkTasks(
                p,
                busyAccountIds = emptySet(),
                runningCount = 1,
                maxParallel = 4,
                foregroundAccountIds = setOf("b"),
                foregroundBusy = true,
            ).isEmpty()
        )
        assertEquals(1, networkConcurrency(multiProfileSupported = false, maxWarmWebViews = 4))
        assertEquals(4, networkConcurrency(multiProfileSupported = true, maxWarmWebViews = 4))
        assertEquals(8, networkConcurrency(multiProfileSupported = true, maxWarmWebViews = 99))
    }

    @Test
    fun integrationTaskLifecycle() {
        val running = project(
            tasks = listOf(
                task("t1", "a", status = NETWORK_TASK_DONE, result = "one"),
                task("t2", "b", status = NETWORK_TASK_RUNNING),
            )
        )
        // Not all worker tasks done yet: no integration task.
        assertEquals(
            2,
            ensureNetworkIntegrationTask(running, { "int" }, nowMs = 5L).tasks.size,
        )

        val allDone = project(
            tasks = listOf(
                task("t1", "a", status = NETWORK_TASK_DONE, result = "one"),
                task("t2", "b", status = NETWORK_TASK_DONE, result = "two"),
            )
        )
        val withIntegration = ensureNetworkIntegrationTask(allDone, { "int" }, nowMs = 5L)
        val integration = withIntegration.tasks.first { it.integration }
        assertEquals("c", integration.assigneeAccountId)
        assertEquals(listOf("t1", "t2"), integration.dependsOn)
        assertEquals(listOf("int"), readyNetworkTasks(withIntegration).map { it.id })
        // Idempotent.
        assertEquals(
            3,
            ensureNetworkIntegrationTask(withIntegration, { "int2" }, nowMs = 6L).tasks.size,
        )

        val finished = withIntegration.copy(
            tasks = withIntegration.tasks.map {
                if (it.integration) {
                    it.copy(status = NETWORK_TASK_DONE, result = "final answer")
                } else {
                    it
                }
            }
        )
        val finalized = finalizeNetworkProjectIfDone(finished, nowMs = 7L)
        assertEquals(NETWORK_PROJECT_COMPLETED, finalized.status)
        assertEquals("final answer", finalized.finalResult)
    }

    @Test
    fun promptBuildingInlineAndFileInputs() {
        val dep = task("t1", "a", status = NETWORK_TASK_DONE, result = "research output")
        val work = task("t2", "b", dependsOn = listOf("t1"))
        val p = project(tasks = listOf(dep, work))
        val outputs = networkDependencyOutputs(p, work)
        assertEquals(listOf("Task t1" to "research output"), outputs)
        assertFalse(shouldAttachNetworkDependencyFile(outputs))
        assertTrue(
            shouldAttachNetworkDependencyFile(listOf("Big" to "x".repeat(7_000)))
        )

        val inlinePrompt = buildNetworkTaskPrompt(
            project = p,
            task = work,
            member = member("b", responsibility = "Writes copy"),
            dependencyOutputs = outputs,
            attachedSkillNames = listOf("Copy Skill"),
        )
        assertTrue(inlinePrompt.startsWith("[Muse Network]"))
        assertTrue(inlinePrompt.contains("Ship the launch plan"))
        assertTrue(inlinePrompt.contains("Your responsibility: Writes copy"))
        assertTrue(inlinePrompt.contains("research output"))
        assertTrue(inlinePrompt.contains("\"Copy Skill\""))

        val fileName = networkDependencyFileName(p, work)
        assertEquals("muse-network-launch-task-t2-inputs.md", fileName)
        val filePrompt = buildNetworkTaskPrompt(
            project = p,
            task = work,
            member = member("b"),
            dependencyOutputs = outputs,
            dependencyFileName = fileName,
        )
        assertTrue(filePrompt.contains(fileName))
        assertFalse(filePrompt.contains("research output"))
        assertTrue(
            buildNetworkDependencyFileContent(p, work, outputs).contains("research output")
        )

        val skill = SkillRecord(
            id = "s1",
            name = "Copy Skill",
            slug = "copy-skill",
            content = "Be concise.",
            updatedAtMs = 1L,
        )
        val contentPrompt = buildNetworkTaskPrompt(
            project = p,
            task = work,
            member = member("b"),
            dependencyOutputs = emptyList(),
            inlineSkills = listOf(skill),
        )
        assertTrue(contentPrompt.contains("Be concise."))
    }

    @Test
    fun planPromptAndJsonParsing() {
        val p = project()
        val prompt = buildNetworkPlanPrompt(p)
        assertTrue(prompt.contains("[Muse Network]"))
        assertTrue(prompt.contains("Alias d (role: coordinator)"))
        assertTrue(prompt.contains("```json"))

        var nextId = 0
        val reply = """
            Here is the breakdown:
            ```json
            {"tasks":[
              {"title":"Research","instructions":"Gather facts","assignee":"Alias a","dependsOn":[]},
              {"title":"Draft","instructions":"Write it","assignee":"Alias b","dependsOn":["Research"]},
              {"title":"Review","instructions":"Check it","assignee":"Nobody","dependsOn":[2,"Missing","Review"]}
            ]}
            ```
        """.trimIndent()
        val parsed = parseNetworkPlan(reply, p) { "plan-${nextId++}" }
        assertFalse(parsed.usedFallback)
        assertEquals(listOf("Research", "Draft", "Review"), parsed.tasks.map { it.title })
        assertEquals("a", parsed.tasks[0].assigneeAccountId)
        assertEquals("b", parsed.tasks[1].assigneeAccountId)
        assertEquals(listOf(parsed.tasks[0].id), parsed.tasks[1].dependsOn)
        // Unknown assignee falls back round-robin; index dependency resolves;
        // unknown and self dependencies are dropped with warnings.
        assertEquals(listOf(parsed.tasks[1].id), parsed.tasks[2].dependsOn)
        assertTrue(parsed.warnings.any { it.contains("Nobody") })
        assertTrue(parsed.warnings.any { it.contains("Missing") })
        assertTrue(parsed.tasks.all { it.status == NETWORK_TASK_PENDING })
    }

    @Test
    fun planFallbackListParsingAndEmptyReply() {
        val p = project()
        var nextId = 0
        val reply = """
            Suggested breakdown:
            1. Research the market: gather pricing facts
            2. Draft the announcement
            - Prepare visuals
        """.trimIndent()
        val parsed = parseNetworkPlan(reply, p) { "plan-${nextId++}" }
        assertTrue(parsed.usedFallback)
        assertEquals(3, parsed.tasks.size)
        assertEquals("Research the market", parsed.tasks[0].title)
        // Round-robin over workers only (a, b), never the integrator.
        assertEquals(listOf("a", "b", "a"), parsed.tasks.map { it.assigneeAccountId })

        val empty = parseNetworkPlan("I cannot help with that.", p) { "x" }
        assertTrue(empty.tasks.isEmpty())
        assertTrue(empty.warnings.isNotEmpty())
    }

    @Test
    fun retryReassignAndRecoveryHonesty() {
        val p = project(
            status = NETWORK_PROJECT_RUNNING,
            tasks = listOf(
                task("t1", "a", status = NETWORK_TASK_RUNNING),
                task("t2", "b", status = NETWORK_TASK_FAILED, error = "stuck"),
            ),
        )
        val recovered = recoverInterruptedNetworkProjects(listOf(p), nowMs = 100L).single()
        assertEquals(NETWORK_PROJECT_PAUSED, recovered.status)
        val interrupted = recovered.tasks.first { it.id == "t1" }
        assertEquals(NETWORK_TASK_BLOCKED, interrupted.status)
        assertTrue(interrupted.error.contains("app restart"))

        val planning = project(status = NETWORK_PROJECT_PLANNING)
        assertEquals(
            "draft",
            recoverInterruptedNetworkProjects(listOf(planning), nowMs = 100L).single().status,
        )

        val blocked = project(
            status = NETWORK_PROJECT_BLOCKED,
            tasks = listOf(task("t1", "a", status = NETWORK_TASK_BLOCKED, error = "signed out")),
        )
        val retried = retryNetworkTask(blocked, "t1", nowMs = 101L)
        assertEquals(NETWORK_TASK_PENDING, retried.tasks.single().status)
        assertEquals(NETWORK_PROJECT_PAUSED, retried.status)

        val reassigned = reassignNetworkTask(retried, "t1", "b", nowMs = 102L)
        assertEquals("b", reassigned.tasks.single().assigneeAccountId)
        // Running/done tasks cannot be reassigned.
        val runningTask = project(tasks = listOf(task("t1", "a", status = NETWORK_TASK_RUNNING)))
        assertEquals(
            "a",
            reassignNetworkTask(runningTask, "t1", "b", nowMs = 103L).tasks.single().assigneeAccountId,
        )
    }

    @Test
    fun resultCleaningAndPersistenceRoundTrip() {
        assertEquals("hello", cleanNetworkResult("  hello  "))
        val echoed = "[Muse Network] prompt echo\n\nactual reply"
        assertEquals("actual reply", cleanNetworkResult(echoed))
        val huge = cleanNetworkResult("x".repeat(70_000))
        assertTrue(huge.contains("truncated"))
        assertTrue(huge.length < 61_000)

        val state = PersistedAppState(
            networkProjects = listOf(
                project(
                    tasks = listOf(
                        task("t1", "a", status = NETWORK_TASK_DONE, result = "one"),
                    )
                ).copy(finalResult = "final", activityLog = listOf("[t] created"))
            )
        )
        val encoded = MuseJson.encodeToString(PersistedAppState.serializer(), state)
        val decoded = MuseJson.decodeFromString(PersistedAppState.serializer(), encoded)
        assertEquals(state.networkProjects, decoded.networkProjects)
        // Older persisted state without networkProjects still decodes.
        val legacy = MuseJson.decodeFromString(
            PersistedAppState.serializer(),
            """{"accounts":[],"skills":[]}""",
        )
        assertTrue(legacy.networkProjects.isEmpty())
    }
}
