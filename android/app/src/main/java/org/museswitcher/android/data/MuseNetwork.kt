package org.museswitcher.android.data

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonObject
import java.time.Instant

/**
 * Muse Network (Change #5) model + pure logic for Android.
 *
 * A project connects several Muse account profiles as a team: each member
 * has a responsibility and a role (worker / integrator / coordinator), work
 * is tracked on a task board with dependencies, and once every worker task
 * is done an integration task sends all outputs to the single integrator.
 *
 * The persisted shape mirrors the desktop contract
 * {id,name,goal,status,members,tasks,finalResult,activityLog,createdAtMs,
 * updatedAtMs}; the few extra fields (member chatUrl, task integration /
 * attempts / timestamps) have defaults so older or desktop-written JSON
 * still decodes. Everything in this file is pure and unit-tested; the
 * WebView dispatch engine lives in network/MuseNetworkEngine.kt.
 */

const val NETWORK_ROLE_WORKER = "worker"
const val NETWORK_ROLE_INTEGRATOR = "integrator"
const val NETWORK_ROLE_COORDINATOR = "coordinator"

const val NETWORK_TASK_PENDING = "pending"
const val NETWORK_TASK_RUNNING = "running"
const val NETWORK_TASK_DONE = "done"
const val NETWORK_TASK_FAILED = "failed"
const val NETWORK_TASK_BLOCKED = "blocked"

const val NETWORK_PROJECT_DRAFT = "draft"
const val NETWORK_PROJECT_PLANNING = "planning"
const val NETWORK_PROJECT_RUNNING = "running"
const val NETWORK_PROJECT_PAUSED = "paused"
const val NETWORK_PROJECT_BLOCKED = "blocked"
const val NETWORK_PROJECT_COMPLETED = "completed"
const val NETWORK_PROJECT_FAILED = "failed"
const val NETWORK_PROJECT_CANCELLED = "cancelled"

/** Marker prefix on every prompt Muse Network sends into a member chat. */
const val NETWORK_PROMPT_MARKER = "[Muse Network]"

/** Dependency outputs larger than this are attached as a file, not inlined. */
const val NETWORK_INLINE_DEP_LIMIT_CHARS = 6_000

/** Stored task results are capped so one huge reply cannot bloat the store. */
const val NETWORK_MAX_RESULT_CHARS = 60_000

const val NETWORK_MAX_PLAN_TASKS = 24
private const val NETWORK_MAX_LOG_ENTRIES = 300
private const val DEPENDENCY_BLOCK_PREFIX = "Dependency "

@Serializable
data class NetworkMember(
    val accountId: String,
    val alias: String,
    val responsibility: String = "",
    val role: String = NETWORK_ROLE_WORKER, // worker | integrator | coordinator
    val skillIds: List<String> = emptyList(),
    /** Dedicated project chat for this member, once one has been opened. */
    val chatUrl: String? = null,
)

@Serializable
data class NetworkTask(
    val id: String,
    val title: String,
    val instructions: String = "",
    val assigneeAccountId: String,
    val dependsOn: List<String> = emptyList(),
    val status: String = NETWORK_TASK_PENDING, // pending|running|done|failed|blocked
    val result: String = "",
    val error: String = "",
    val skillIds: List<String> = emptyList(),
    /** True for the auto-created final integration task. */
    val integration: Boolean = false,
    val attempts: Int = 0,
    val startedAtMs: Long = 0L,
    val finishedAtMs: Long = 0L,
)

@Serializable
data class NetworkProject(
    val id: String,
    val name: String,
    val goal: String = "",
    val status: String = NETWORK_PROJECT_DRAFT,
    val members: List<NetworkMember> = emptyList(),
    val tasks: List<NetworkTask> = emptyList(),
    val finalResult: String = "",
    val activityLog: List<String> = emptyList(),
    val createdAtMs: Long = System.currentTimeMillis(),
    val updatedAtMs: Long = System.currentTimeMillis(),
)

fun NetworkProject.integratorMember(): NetworkMember? =
    members.firstOrNull { it.role == NETWORK_ROLE_INTEGRATOR }

fun NetworkProject.coordinatorMember(): NetworkMember? =
    members.firstOrNull { it.role == NETWORK_ROLE_COORDINATOR }

fun NetworkProject.memberByAccount(accountId: String): NetworkMember? =
    members.firstOrNull { it.accountId == accountId }

fun NetworkProject.taskById(taskId: String): NetworkTask? =
    tasks.firstOrNull { it.id == taskId }

/** Appends a timestamped activity-log entry and stamps updatedAtMs. */
fun NetworkProject.withLog(message: String, nowMs: Long): NetworkProject {
    val stamp = runCatching { Instant.ofEpochMilli(nowMs).toString() }.getOrDefault(nowMs.toString())
    val nextLog = (activityLog + "[$stamp] $message").takeLast(NETWORK_MAX_LOG_ENTRIES)
    return copy(activityLog = nextLog, updatedAtMs = nowMs)
}

fun NetworkProject.withTask(task: NetworkTask, nowMs: Long): NetworkProject =
    copy(tasks = tasks.map { if (it.id == task.id) task else it }, updatedAtMs = nowMs)

/**
 * Structural validation for running or auto-planning a project. Saving a
 * draft is always allowed; these errors are shown in the UI and block Run /
 * Auto-plan until fixed. [knownAccountIds], when given, also flags members
 * whose account profile no longer exists.
 */
fun validateNetworkProject(
    project: NetworkProject,
    knownAccountIds: Set<String>? = null,
): List<String> {
    val errors = mutableListOf<String>()
    if (project.name.isBlank()) errors.add("Project name is empty.")
    if (project.goal.isBlank()) errors.add("Project goal / brief is empty.")
    if (project.members.size < 2) {
        errors.add("Add at least two member accounts (a worker and the integrator).")
    }
    val duplicateAccounts = project.members.groupBy { it.accountId }
        .filterValues { it.size > 1 }.keys
    if (duplicateAccounts.isNotEmpty()) {
        errors.add("Each account can be a member only once.")
    }
    val integrators = project.members.count { it.role == NETWORK_ROLE_INTEGRATOR }
    if (integrators != 1) {
        errors.add("Exactly one member must have the integrator role (currently $integrators).")
    }
    val coordinators = project.members.count { it.role == NETWORK_ROLE_COORDINATOR }
    if (coordinators > 1) {
        errors.add("At most one member can have the coordinator role (currently $coordinators).")
    }
    if (project.members.isNotEmpty() &&
        project.members.none { it.role != NETWORK_ROLE_INTEGRATOR }
    ) {
        errors.add("At least one member besides the integrator is needed to do the work.")
    }
    for (member in project.members) {
        if (member.role !in setOf(NETWORK_ROLE_WORKER, NETWORK_ROLE_INTEGRATOR, NETWORK_ROLE_COORDINATOR)) {
            errors.add("Member \"${member.alias}\" has an unknown role \"${member.role}\".")
        }
        if (knownAccountIds != null && member.accountId !in knownAccountIds) {
            errors.add("Member \"${member.alias}\" no longer exists as an account profile.")
        }
    }
    val memberIds = project.members.map { it.accountId }.toSet()
    val taskIds = project.tasks.map { it.id }.toSet()
    if (taskIds.size != project.tasks.size) errors.add("Task ids must be unique.")
    for (task in project.tasks) {
        if (task.title.isBlank()) errors.add("A task has an empty title.")
        if (task.assigneeAccountId !in memberIds) {
            errors.add("Task \"${task.title}\" is assigned to an account that is not a project member.")
        }
        for (depId in task.dependsOn) {
            if (depId == task.id) {
                errors.add("Task \"${task.title}\" depends on itself.")
            } else if (depId !in taskIds) {
                errors.add("Task \"${task.title}\" depends on a task that no longer exists.")
            }
        }
    }
    findNetworkDependencyCycle(project.tasks)?.let { cycle ->
        errors.add("Task dependencies form a cycle: ${cycle.joinToString(" -> ")}.")
    }
    return errors
}

/** Returns one dependency cycle as task titles, or null when acyclic. */
fun findNetworkDependencyCycle(tasks: List<NetworkTask>): List<String>? {
    val byId = tasks.associateBy { it.id }
    val state = HashMap<String, Int>() // 0 unvisited, 1 in stack, 2 done
    val stack = mutableListOf<String>()

    fun visit(id: String): List<String>? {
        state[id] = 1
        stack.add(id)
        for (depId in byId[id]?.dependsOn.orEmpty()) {
            if (depId !in byId) continue
            when (state[depId] ?: 0) {
                1 -> {
                    val start = stack.indexOf(depId)
                    val cycleIds = stack.subList(start, stack.size).toList() + depId
                    return cycleIds.map { byId[it]?.title ?: it }
                }
                0 -> visit(depId)?.let { return it }
            }
        }
        stack.removeAt(stack.size - 1)
        state[id] = 2
        return null
    }

    for (task in tasks) {
        if ((state[task.id] ?: 0) == 0) visit(task.id)?.let { return it }
    }
    return null
}

/** Pending tasks whose dependencies are all done. */
fun readyNetworkTasks(project: NetworkProject): List<NetworkTask> {
    val byId = project.tasks.associateBy { it.id }
    return project.tasks.filter { task ->
        task.status == NETWORK_TASK_PENDING &&
            task.dependsOn.all { byId[it]?.status == NETWORK_TASK_DONE }
    }
}

/**
 * Keeps blocked state honest: a pending task whose dependency failed or is
 * blocked becomes blocked with the reason, and a task blocked only by a
 * dependency returns to pending once every dependency is done.
 */
fun propagateNetworkBlocked(project: NetworkProject, nowMs: Long): NetworkProject {
    val byId = project.tasks.associateBy { it.id }
    var changed = false
    val nextTasks = project.tasks.map { task ->
        when {
            task.status == NETWORK_TASK_PENDING -> {
                val badDep = task.dependsOn.firstOrNull { depId ->
                    val dep = byId[depId]
                    dep == null || dep.status == NETWORK_TASK_FAILED || dep.status == NETWORK_TASK_BLOCKED
                }
                if (badDep == null) {
                    task
                } else {
                    changed = true
                    val dep = byId[badDep]
                    val reason = when {
                        dep == null -> "${DEPENDENCY_BLOCK_PREFIX}task no longer exists."
                        dep.status == NETWORK_TASK_FAILED ->
                            "${DEPENDENCY_BLOCK_PREFIX}\"${dep.title}\" failed" +
                                if (dep.error.isNotBlank()) ": ${dep.error}" else "."
                        else ->
                            "${DEPENDENCY_BLOCK_PREFIX}\"${dep.title}\" is blocked" +
                                if (dep.error.isNotBlank()) ": ${dep.error}" else "."
                    }
                    task.copy(status = NETWORK_TASK_BLOCKED, error = reason)
                }
            }
            task.status == NETWORK_TASK_BLOCKED &&
                task.error.startsWith(DEPENDENCY_BLOCK_PREFIX) &&
                task.dependsOn.all { byId[it]?.status == NETWORK_TASK_DONE } -> {
                changed = true
                task.copy(status = NETWORK_TASK_PENDING, error = "")
            }
            else -> task
        }
    }
    return if (changed) project.copy(tasks = nextTasks, updatedAtMs = nowMs) else project
}

/**
 * Bounded parallelism for the Android WebView pool: one task per member
 * account (each member has a single dedicated chat), capped by how many
 * warm WebViews the pool keeps. Without native multi-profile support only
 * one account page exists at a time, so dispatch is strictly serial.
 */
fun networkConcurrency(multiProfileSupported: Boolean, maxWarmWebViews: Int): Int =
    if (!multiProfileSupported) 1 else maxWarmWebViews.coerceIn(1, 8)

/**
 * Picks the next tasks to dispatch: ready tasks only, at most one per
 * account, skipping accounts already busy (running a network task, or busy
 * with Transfer / Skills attach), capped at [maxParallel] concurrent tasks
 * including the ones already running. Tasks whose account needs the
 * foreground (its proxy differs from the active account's — Android's
 * WebView proxy override is process-wide — or no multi-profile support)
 * run alone: while one is running ([foregroundBusy]) nothing new is
 * dispatched, and picking one stops the batch, so no other account's
 * traffic is ever sent through the wrong proxy.
 */
fun selectDispatchableNetworkTasks(
    project: NetworkProject,
    busyAccountIds: Set<String>,
    runningCount: Int,
    maxParallel: Int,
    foregroundAccountIds: Set<String> = emptySet(),
    foregroundBusy: Boolean = false,
): List<NetworkTask> {
    if (foregroundBusy) return emptyList()
    val slots = (maxParallel - runningCount).coerceAtLeast(0)
    if (slots == 0) return emptyList()
    val picked = mutableListOf<NetworkTask>()
    val pickedAccounts = HashSet<String>()
    for (task in readyNetworkTasks(project)) {
        if (picked.size >= slots) break
        if (task.assigneeAccountId in busyAccountIds) continue
        if (task.assigneeAccountId in pickedAccounts) continue
        val needsForeground = task.assigneeAccountId in foregroundAccountIds
        if (needsForeground && picked.isNotEmpty()) continue
        picked.add(task)
        pickedAccounts.add(task.assigneeAccountId)
        // A foreground task commits the active page + process-wide proxy;
        // nothing else dispatches alongside it.
        if (needsForeground) break
    }
    return picked
}

/** (dependency title, result) pairs for a task, in dependsOn order. */
fun networkDependencyOutputs(
    project: NetworkProject,
    task: NetworkTask,
): List<Pair<String, String>> =
    task.dependsOn.mapNotNull { depId ->
        project.taskById(depId)?.let { dep -> dep.title to dep.result }
    }

fun networkDependencyOutputsChars(outputs: List<Pair<String, String>>): Int =
    outputs.sumOf { it.first.length + it.second.length }

fun shouldAttachNetworkDependencyFile(outputs: List<Pair<String, String>>): Boolean =
    outputs.isNotEmpty() &&
        networkDependencyOutputsChars(outputs) > NETWORK_INLINE_DEP_LIMIT_CHARS

private fun networkAsciiSlug(raw: String): String {
    val cleaned = raw.trim().lowercase()
        .replace(Regex("[^a-z0-9]+"), "-")
        .trim('-')
    return cleaned.take(48).ifEmpty { "task" }
}

fun networkDependencyFileName(project: NetworkProject, task: NetworkTask): String =
    "muse-network-${networkAsciiSlug(project.name)}-${networkAsciiSlug(task.title)}-inputs.md"

/** Full dependency outputs as one markdown file for attachment. */
fun buildNetworkDependencyFileContent(
    project: NetworkProject,
    task: NetworkTask,
    outputs: List<Pair<String, String>>,
): String = buildString {
    appendLine("# Muse Network inputs")
    appendLine()
    appendLine("Project: ${project.name}")
    appendLine("Task: ${task.title}")
    appendLine()
    appendLine("Outputs from the tasks this task depends on:")
    for ((title, result) in outputs) {
        appendLine()
        appendLine("## $title")
        appendLine()
        appendLine(result.trim())
    }
}

/**
 * The prompt sent into a member's dedicated project chat for one task:
 * project brief + the member's responsibility + task instructions +
 * dependency outputs (inline, or a note naming the attached file) + skills
 * (attached as SKILL.md files, or inlined as a fallback).
 */
fun buildNetworkTaskPrompt(
    project: NetworkProject,
    task: NetworkTask,
    member: NetworkMember,
    dependencyOutputs: List<Pair<String, String>>,
    attachedSkillNames: List<String> = emptyList(),
    inlineSkills: List<SkillRecord> = emptyList(),
    dependencyFileName: String? = null,
): String = buildString {
    appendLine("$NETWORK_PROMPT_MARKER You are part of a Muse Network project team. " +
        "Other Muse accounts are working on other parts of this project in parallel; " +
        "your reply here is captured as this task's result and handed to the integrator.")
    appendLine()
    appendLine("Project: ${project.name}")
    appendLine("Project goal / brief:")
    appendLine(project.goal.trim())
    appendLine()
    appendLine("Your role: ${member.role} (${member.alias})")
    if (member.responsibility.isNotBlank()) {
        appendLine("Your responsibility: ${member.responsibility.trim()}")
    }
    if (attachedSkillNames.isNotEmpty()) {
        appendLine()
        appendLine(
            "I have attached the following skill file(s): ${joinSkillNames(attachedSkillNames)}. " +
                "Read and learn each attached skill and follow its instructions for this task."
        )
    }
    if (inlineSkills.isNotEmpty()) {
        appendLine()
        appendLine(
            "Learn the following skill(s): ${joinSkillNames(inlineSkills.map { it.name })}. " +
                "The full skill content is included below because file attachment was not available; " +
                "follow its instructions for this task."
        )
        for (skill in inlineSkills) {
            val content = skill.content.trim()
            if (content.isNotEmpty()) {
                appendLine()
                appendLine("---")
                appendLine("Skill: \"${skill.name.trim()}\"")
                appendLine()
                appendLine(content)
            }
        }
    }
    appendLine()
    appendLine("Your task: ${task.title}")
    if (task.instructions.isNotBlank()) {
        appendLine(task.instructions.trim())
    }
    if (dependencyOutputs.isNotEmpty()) {
        appendLine()
        if (dependencyFileName != null) {
            appendLine(
                "Inputs from earlier tasks are in the attached file \"$dependencyFileName\" " +
                    "(outputs of: ${dependencyOutputs.joinToString(", ") { "\"${it.first}\"" }}). " +
                    "Read that file first and build on those outputs; do not redo that work."
            )
        } else {
            appendLine("Inputs from earlier tasks (build on these outputs; do not redo that work):")
            for ((title, result) in dependencyOutputs) {
                appendLine()
                appendLine("### Output of \"$title\"")
                appendLine(result.trim())
            }
        }
    }
    appendLine()
    if (task.integration) {
        appendLine(
            "Integrate all of the above outputs into the final result for the project goal. " +
                "Resolve overlaps and contradictions, keep what is correct, and present one complete, " +
                "self-contained final answer. Do not ask follow-up questions."
        )
    } else {
        appendLine(
            "Reply with the complete result of this task only, in a form the integrator can use " +
                "directly. Do not ask follow-up questions; if something is missing, state your " +
                "assumption briefly and continue."
        )
    }
}

/**
 * Adds the integration task once every non-integration task is done.
 * No-op when there are no worker tasks, some are unfinished, an integration
 * task already exists, or a final result is already recorded.
 */
fun ensureNetworkIntegrationTask(
    project: NetworkProject,
    idFactory: () -> String,
    nowMs: Long,
): NetworkProject {
    if (project.finalResult.isNotBlank()) return project
    if (project.tasks.any { it.integration }) return project
    val workerTasks = project.tasks.filter { !it.integration }
    if (workerTasks.isEmpty()) return project
    if (workerTasks.any { it.status != NETWORK_TASK_DONE }) return project
    val integrator = project.integratorMember() ?: return project
    val integration = NetworkTask(
        id = idFactory(),
        title = "Integrate all results",
        instructions = "Combine every task output into the final result for the project goal.",
        assigneeAccountId = integrator.accountId,
        dependsOn = workerTasks.map { it.id },
        skillIds = integrator.skillIds,
        integration = true,
    )
    return project.copy(tasks = project.tasks + integration, updatedAtMs = nowMs)
        .withLog(
            "All worker tasks are done. Integration task created for \"${integrator.alias}\".",
            nowMs,
        )
}

/** Records finalResult + completed status when the integration task is done. */
fun finalizeNetworkProjectIfDone(project: NetworkProject, nowMs: Long): NetworkProject {
    val integration = project.tasks.firstOrNull { it.integration } ?: return project
    if (integration.status != NETWORK_TASK_DONE) return project
    if (project.status == NETWORK_PROJECT_COMPLETED && project.finalResult.isNotBlank()) {
        return project
    }
    return project.copy(
        status = NETWORK_PROJECT_COMPLETED,
        finalResult = integration.result,
        updatedAtMs = nowMs,
    ).withLog("Integration complete. Final result recorded.", nowMs)
}

/**
 * Resets a failed/blocked task to pending for another attempt, and also
 * unblocks downstream tasks that were blocked only because of it. A project
 * that had stopped (blocked/failed/cancelled/completed) returns to paused
 * so the user explicitly resumes it.
 */
fun retryNetworkTask(project: NetworkProject, taskId: String, nowMs: Long): NetworkProject {
    val task = project.taskById(taskId) ?: return project
    if (task.status != NETWORK_TASK_FAILED && task.status != NETWORK_TASK_BLOCKED) return project
    val resetIds = HashSet<String>()
    resetIds.add(taskId)
    var grew = true
    while (grew) {
        grew = false
        for (candidate in project.tasks) {
            if (candidate.id in resetIds) continue
            if (candidate.status == NETWORK_TASK_BLOCKED &&
                candidate.error.startsWith(DEPENDENCY_BLOCK_PREFIX) &&
                candidate.dependsOn.any { it in resetIds }
            ) {
                resetIds.add(candidate.id)
                grew = true
            }
        }
    }
    val nextTasks = project.tasks.map { candidate ->
        if (candidate.id in resetIds) {
            candidate.copy(
                status = NETWORK_TASK_PENDING,
                error = "",
                result = if (candidate.id == taskId) "" else candidate.result,
                finishedAtMs = 0L,
            )
        } else {
            candidate
        }
    }
    val nextStatus = when (project.status) {
        NETWORK_PROJECT_BLOCKED, NETWORK_PROJECT_FAILED,
        NETWORK_PROJECT_CANCELLED, NETWORK_PROJECT_COMPLETED,
        -> NETWORK_PROJECT_PAUSED
        else -> project.status
    }
    val nextFinal = if (task.integration) "" else project.finalResult
    return project.copy(
        tasks = nextTasks,
        status = nextStatus,
        finalResult = nextFinal,
        updatedAtMs = nowMs,
    ).withLog("Task \"${task.title}\" reset for retry.", nowMs)
}

fun reassignNetworkTask(
    project: NetworkProject,
    taskId: String,
    accountId: String,
    nowMs: Long,
): NetworkProject {
    val task = project.taskById(taskId) ?: return project
    if (task.status == NETWORK_TASK_RUNNING || task.status == NETWORK_TASK_DONE) return project
    val member = project.memberByAccount(accountId) ?: return project
    if (task.assigneeAccountId == accountId) return project
    return project.withTask(task.copy(assigneeAccountId = accountId), nowMs)
        .withLog("Task \"${task.title}\" reassigned to \"${member.alias}\".", nowMs)
}

/**
 * Cancels a project run: tasks still marked running become blocked (their
 * chats may keep generating server-side, but nothing is captured), so each
 * can be retried later instead of pretending it finished.
 */
fun cancelNetworkProject(project: NetworkProject, nowMs: Long): NetworkProject {
    val nextTasks = project.tasks.map { task ->
        if (task.status == NETWORK_TASK_RUNNING) {
            task.copy(
                status = NETWORK_TASK_BLOCKED,
                error = "Cancelled by user while running. The member chat may still finish " +
                    "generating, but no result was captured; retry to run it again.",
                finishedAtMs = nowMs,
            )
        } else {
            task
        }
    }
    return project.copy(
        tasks = nextTasks,
        status = NETWORK_PROJECT_CANCELLED,
        updatedAtMs = nowMs,
    ).withLog("Project run cancelled by user.", nowMs)
}

/**
 * Startup recovery: a project left "running"/"planning" by an app restart
 * is not actually running anymore. Running tasks become blocked with the
 * reason (never silently done) and the project waits for the user to resume.
 */
fun recoverInterruptedNetworkProjects(
    projects: List<NetworkProject>,
    nowMs: Long,
): List<NetworkProject> = projects.map { project ->
    when (project.status) {
        NETWORK_PROJECT_RUNNING -> {
            val nextTasks = project.tasks.map { task ->
                if (task.status == NETWORK_TASK_RUNNING) {
                    task.copy(
                        status = NETWORK_TASK_BLOCKED,
                        error = "Interrupted by an app restart while running. " +
                            "No result was captured; retry to run it again.",
                        finishedAtMs = nowMs,
                    )
                } else {
                    task
                }
            }
            project.copy(tasks = nextTasks, status = NETWORK_PROJECT_PAUSED, updatedAtMs = nowMs)
                .withLog(
                    "App restarted during the run. Project paused; interrupted tasks are " +
                        "marked blocked and can be retried.",
                    nowMs,
                )
        }
        NETWORK_PROJECT_PLANNING -> project.copy(
            status = NETWORK_PROJECT_DRAFT,
            updatedAtMs = nowMs,
        ).withLog("App restarted during auto-plan. No draft tasks were created.", nowMs)
        else -> project
    }
}

/** Cleans a captured reply: trims, drops a prompt echo, caps stored length. */
fun cleanNetworkResult(raw: String): String {
    var text = raw.trim()
    if (text.startsWith(NETWORK_PROMPT_MARKER)) {
        // The extractor normally returns only text after our prompt; if the
        // prompt itself leaked in, drop up to the first blank line after it.
        val splitAt = text.indexOf("\n\n")
        if (splitAt >= 0) text = text.substring(splitAt + 2).trim()
    }
    if (text.length > NETWORK_MAX_RESULT_CHARS) {
        text = text.take(NETWORK_MAX_RESULT_CHARS) +
            "\n\n[Result truncated at $NETWORK_MAX_RESULT_CHARS characters for on-device storage; " +
            "the full reply remains in the member's project chat.]"
    }
    return text
}

data class NetworkProgress(
    val total: Int,
    val done: Int,
    val running: Int,
    val pending: Int,
    val failed: Int,
    val blocked: Int,
)

fun networkProgress(project: NetworkProject): NetworkProgress = NetworkProgress(
    total = project.tasks.size,
    done = project.tasks.count { it.status == NETWORK_TASK_DONE },
    running = project.tasks.count { it.status == NETWORK_TASK_RUNNING },
    pending = project.tasks.count { it.status == NETWORK_TASK_PENDING },
    failed = project.tasks.count { it.status == NETWORK_TASK_FAILED },
    blocked = project.tasks.count { it.status == NETWORK_TASK_BLOCKED },
)

/** Prompt asking the coordinator to propose a task breakdown as JSON. */
fun buildNetworkPlanPrompt(project: NetworkProject): String = buildString {
    appendLine("$NETWORK_PROMPT_MARKER You are the coordinator of a Muse Network project team. " +
        "Propose a task breakdown for the project below. The draft tasks will be reviewed and " +
        "edited by the user before anything runs.")
    appendLine()
    appendLine("Project: ${project.name}")
    appendLine("Project goal / brief:")
    appendLine(project.goal.trim())
    appendLine()
    appendLine("Team members:")
    for (member in project.members) {
        val responsibility = member.responsibility.trim()
        appendLine(
            "- ${member.alias} (role: ${member.role})" +
                if (responsibility.isNotEmpty()) " — $responsibility" else ""
        )
    }
    appendLine()
    appendLine(
        "Break the goal into concrete tasks for the worker members (the integrator only " +
            "combines the final outputs, so do not assign regular tasks to the integrator). " +
            "Assign each task to the member whose responsibility fits best, and declare " +
            "dependencies when a task needs another task's output."
    )
    appendLine()
    appendLine("Reply with ONLY one JSON code block in exactly this shape:")
    appendLine("```json")
    appendLine("{")
    appendLine("  \"tasks\": [")
    appendLine("    {")
    appendLine("      \"title\": \"Short task title\",")
    appendLine("      \"instructions\": \"What to do, in enough detail to work independently\",")
    appendLine("      \"assignee\": \"Exact member alias from the list above\",")
    appendLine("      \"dependsOn\": [\"Exact title of an earlier task\"]")
    appendLine("    }")
    appendLine("  ]")
    appendLine("}")
    appendLine("```")
    appendLine("Use at most $NETWORK_MAX_PLAN_TASKS tasks. dependsOn may be an empty array.")
}

data class NetworkPlanResult(
    val tasks: List<NetworkTask>,
    val warnings: List<String>,
    val usedFallback: Boolean,
)

private fun JsonElement?.asString(): String? =
    (this as? JsonPrimitive)?.contentOrNull?.trim()?.takeIf { it.isNotEmpty() }

private fun extractPlanJsonCandidates(text: String): List<String> {
    val candidates = mutableListOf<String>()
    val fenced = Regex("```(?:json)?\\s*([\\s\\S]*?)```", RegexOption.IGNORE_CASE)
    for (match in fenced.findAll(text)) {
        match.groupValues[1].trim().takeIf { it.isNotEmpty() }?.let { candidates.add(it) }
    }
    // Balanced-brace / bracket scans for unfenced JSON.
    for (start in text.indices) {
        val open = text[start]
        if (open != '{' && open != '[') continue
        val close = if (open == '{') '}' else ']'
        var depth = 0
        var inString = false
        var escaped = false
        var end = -1
        for (i in start until text.length) {
            val c = text[i]
            if (inString) {
                if (escaped) escaped = false
                else if (c == '\\') escaped = true
                else if (c == '"') inString = false
                continue
            }
            when (c) {
                '"' -> inString = true
                open -> depth += 1
                close -> {
                    depth -= 1
                    if (depth == 0) {
                        end = i
                        break
                    }
                }
            }
        }
        if (end > start) {
            val slice = text.substring(start, end + 1)
            if (slice.contains("\"tasks\"") || open == '[') candidates.add(slice)
        }
        if (candidates.size >= 8) break
    }
    return candidates
}

private fun planTaskElements(candidate: String): List<JsonObject>? {
    val parsed = runCatching { MuseJson.parseToJsonElement(candidate) }.getOrNull() ?: return null
    val array: JsonArray = when (parsed) {
        is JsonArray -> parsed
        is JsonObject -> (parsed["tasks"] as? JsonArray) ?: return null
        else -> return null
    }
    val objects = array.mapNotNull { runCatching { it.jsonObject }.getOrNull() }
    return objects.takeIf { it.isNotEmpty() }
}

/**
 * Parses the coordinator's reply into draft tasks. Prefers the JSON block
 * the plan prompt asks for; falls back to numbered/bulleted lines. Assignees
 * resolve by account id or alias, otherwise round-robin over workers.
 * Dependencies resolve by exact task title or 1-based index; unknown, self,
 * or cycle-forming dependencies are dropped with a warning. The result is
 * always a draft for user review — this never runs anything.
 */
fun parseNetworkPlan(
    text: String,
    project: NetworkProject,
    idFactory: () -> String,
): NetworkPlanResult {
    val warnings = mutableListOf<String>()
    val workers = project.members.filter { it.role == NETWORK_ROLE_WORKER }
        .ifEmpty { project.members.filter { it.role != NETWORK_ROLE_INTEGRATOR } }
        .ifEmpty { project.members }
    if (workers.isEmpty()) {
        return NetworkPlanResult(emptyList(), listOf("The project has no members to assign tasks to."), false)
    }
    var roundRobin = 0
    fun nextWorker(): NetworkMember = workers[roundRobin++ % workers.size]
    fun resolveAssignee(raw: String?, title: String): NetworkMember {
        if (raw != null) {
            project.members.firstOrNull { it.accountId == raw }?.let { return it }
            project.members.firstOrNull { it.alias.equals(raw, ignoreCase = true) }?.let { return it }
            warnings.add("Task \"$title\": assignee \"$raw\" is not a project member; assigned round-robin instead.")
        }
        return nextWorker()
    }

    // --- JSON path ---
    for (candidate in extractPlanJsonCandidates(text)) {
        val elements = planTaskElements(candidate) ?: continue
        val drafts = mutableListOf<NetworkTask>()
        val rawDeps = mutableListOf<List<String>>()
        for (element in elements.take(NETWORK_MAX_PLAN_TASKS)) {
            val title = element["title"].asString()?.take(120) ?: continue
            val instructions = (element["instructions"].asString()
                ?: element["detail"].asString()
                ?: element["description"].asString()
                ?: "").take(4_000)
            val assigneeRaw = element["assignee"].asString()
                ?: element["assigneeAccountId"].asString()
                ?: element["member"].asString()
            val assignee = resolveAssignee(assigneeRaw, title)
            val deps = (element["dependsOn"] as? JsonArray)?.mapNotNull { dep ->
                val primitive = dep as? JsonPrimitive ?: return@mapNotNull null
                primitive.contentOrNull?.trim()?.takeIf { it.isNotEmpty() }
                    ?: primitive.intOrNull?.toString()
            }.orEmpty()
            drafts.add(
                NetworkTask(
                    id = idFactory(),
                    title = title,
                    instructions = instructions,
                    assigneeAccountId = assignee.accountId,
                    skillIds = assignee.skillIds,
                )
            )
            rawDeps.add(deps)
        }
        if (drafts.isEmpty()) continue
        if (elements.size > NETWORK_MAX_PLAN_TASKS) {
            warnings.add("Plan had ${elements.size} tasks; only the first $NETWORK_MAX_PLAN_TASKS were kept.")
        }
        val byTitle = drafts.associateBy { it.title.lowercase() }
        val resolved = drafts.mapIndexed { index, task ->
            val depIds = mutableListOf<String>()
            for (rawDep in rawDeps[index]) {
                val depTask = byTitle[rawDep.lowercase()]
                    ?: rawDep.toIntOrNull()?.let { n -> drafts.getOrNull(n - 1) }
                when {
                    depTask == null ->
                        warnings.add("Task \"${task.title}\": dependency \"$rawDep\" was not found and was dropped.")
                    depTask.id == task.id ->
                        warnings.add("Task \"${task.title}\": self-dependency was dropped.")
                    depTask.id !in depIds -> depIds.add(depTask.id)
                }
            }
            task.copy(dependsOn = depIds)
        }
        // Drop cycle-forming edges one at a time until acyclic.
        var acyclic = resolved
        while (findNetworkDependencyCycle(acyclic) != null) {
            val cycleTitles = findNetworkDependencyCycle(acyclic).orEmpty()
            val victim = acyclic.lastOrNull { it.title in cycleTitles && it.dependsOn.isNotEmpty() }
                ?: break
            warnings.add("Task \"${victim.title}\": a dependency forming a cycle was dropped.")
            acyclic = acyclic.map {
                if (it.id == victim.id) it.copy(dependsOn = it.dependsOn.dropLast(1)) else it
            }
        }
        return NetworkPlanResult(acyclic, warnings, usedFallback = false)
    }

    // --- Fallback: numbered / bulleted lines ---
    warnings.add("No JSON task block was found in the coordinator's reply; " +
        "draft tasks were built from its list lines instead. Review them carefully.")
    val linePattern = Regex("""^\s*(?:[-*•]|\d{1,2}[.)])\s+(.+)$""")
    val drafts = mutableListOf<NetworkTask>()
    for (line in text.lines()) {
        if (drafts.size >= NETWORK_MAX_PLAN_TASKS) break
        val match = linePattern.find(line) ?: continue
        var content = match.groupValues[1].trim()
            .removePrefix("**").replace("**", "").trim()
        if (content.length < 4) continue
        if (content.lowercase().startsWith("depends")) continue
        val title = content.substringBefore(":").substringBefore(" — ")
            .trim().take(120).ifEmpty { content.take(120) }
        val assignee = nextWorker()
        drafts.add(
            NetworkTask(
                id = idFactory(),
                title = title,
                instructions = content.take(4_000),
                assigneeAccountId = assignee.accountId,
                skillIds = assignee.skillIds,
            )
        )
    }
    if (drafts.isEmpty()) {
        warnings.add("The coordinator's reply contained no recognizable tasks.")
    }
    return NetworkPlanResult(drafts, warnings, usedFallback = true)
}
