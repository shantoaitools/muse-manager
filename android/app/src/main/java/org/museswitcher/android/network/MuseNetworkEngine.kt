package org.museswitcher.android.network

import android.util.Base64
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.museswitcher.android.data.AccountRecord
import org.museswitcher.android.data.AccountRouting
import org.museswitcher.android.data.AppSettings
import org.museswitcher.android.data.MAX_TRANSFER_UPLOAD_BYTES
import org.museswitcher.android.data.MuseJson
import org.museswitcher.android.data.NETWORK_PROJECT_BLOCKED
import org.museswitcher.android.data.NETWORK_PROJECT_COMPLETED
import org.museswitcher.android.data.NETWORK_PROJECT_DRAFT
import org.museswitcher.android.data.NETWORK_PROJECT_PAUSED
import org.museswitcher.android.data.NETWORK_PROJECT_PLANNING
import org.museswitcher.android.data.NETWORK_PROJECT_RUNNING
import org.museswitcher.android.data.NETWORK_PROMPT_MARKER
import org.museswitcher.android.data.NETWORK_TASK_BLOCKED
import org.museswitcher.android.data.NETWORK_TASK_DONE
import org.museswitcher.android.data.NETWORK_TASK_FAILED
import org.museswitcher.android.data.NETWORK_TASK_PENDING
import org.museswitcher.android.data.NETWORK_TASK_RUNNING
import org.museswitcher.android.data.NetworkMember
import org.museswitcher.android.data.NetworkProject
import org.museswitcher.android.data.NetworkTask
import org.museswitcher.android.data.SkillRecord
import org.museswitcher.android.data.buildNetworkDependencyFileContent
import org.museswitcher.android.data.buildNetworkPlanPrompt
import org.museswitcher.android.data.buildNetworkTaskPrompt
import org.museswitcher.android.data.cancelNetworkProject
import org.museswitcher.android.data.cleanNetworkResult
import org.museswitcher.android.data.coordinatorMember
import org.museswitcher.android.data.ensureNetworkIntegrationTask
import org.museswitcher.android.data.finalizeNetworkProjectIfDone
import org.museswitcher.android.data.joinSkillNames
import org.museswitcher.android.data.memberByAccount
import org.museswitcher.android.data.networkConcurrency
import org.museswitcher.android.data.networkDependencyFileName
import org.museswitcher.android.data.networkDependencyOutputs
import org.museswitcher.android.data.normalizeSkillAttachSelection
import org.museswitcher.android.data.parseNetworkPlan
import org.museswitcher.android.data.propagateNetworkBlocked
import org.museswitcher.android.data.selectDispatchableNetworkTasks
import org.museswitcher.android.data.serializeSkillMarkdown
import org.museswitcher.android.data.shouldAttachNetworkDependencyFile
import org.museswitcher.android.data.skillAttachFileName
import org.museswitcher.android.data.taskById
import org.museswitcher.android.data.validateNetworkProject
import org.museswitcher.android.data.withLog
import org.museswitcher.android.data.withTask
import org.museswitcher.android.webview.MuseNetworkJs
import org.museswitcher.android.webview.ProfileWebViewPool
import org.museswitcher.android.webview.TransferSkillsJs
import java.util.UUID
import kotlin.coroutines.resume

/**
 * Muse Network dispatch engine for Android.
 *
 * Runs one project (or one auto-plan) at a time. Ready tasks dispatch in
 * parallel across member accounts — one task per account, into that
 * member's dedicated project chat — bounded by the WebView pool's warm-view
 * limit. Background members keep an INVISIBLE, resumed, eviction-pinned
 * WebView; members whose proxy differs from the active account's (Android's
 * proxy override is process-wide), or every member when native
 * multi-profile is unavailable, dispatch in the foreground one at a time.
 *
 * Every state change is persisted through [Host.updateProject] immediately,
 * so the board, results, and activity log survive restarts. Failures are
 * recorded as blocked/failed with the reason; a task is only marked done
 * when reply text was actually captured from its chat.
 *
 * All engine coroutines must run on the main dispatcher (the activity
 * lifecycle scope), matching the rest of the app's state handling.
 */
class MuseNetworkEngine(
    private val scope: CoroutineScope,
    private val pool: ProfileWebViewPool,
    private val host: Host,
) {
    interface Host {
        fun project(projectId: String): NetworkProject?
        fun updateProject(
            projectId: String,
            transform: (NetworkProject) -> NetworkProject,
        ): NetworkProject?
        fun account(accountId: String): AccountRecord?
        fun knownAccountIds(): Set<String>
        fun skills(): List<SkillRecord>
        fun settings(): AppSettings
        fun activeAccountId(): String?
        fun selectAccount(account: AccountRecord)
        /** True while a Chat Transfer or manual Skills attach is in flight. */
        fun isTransferOrSkillsBusy(): Boolean
        fun showMessage(message: String)
    }

    private class TaskFailure(val status: String, message: String) : Exception(message)

    private var activeJob: Job? = null
    private var activeProjectId: String? = null
    private var activeIsPlan: Boolean = false
    private var pauseRequested: Boolean = false
    private var cancelRequested: Boolean = false
    private var foregroundTaskId: String? = null
    private val runningTaskAccounts = LinkedHashMap<String, String>()

    /** Project currently running/planning in the engine, if any. */
    fun busyProjectId(): String? = if (activeJob?.isActive == true) activeProjectId else null

    fun isPlanning(projectId: String): Boolean =
        busyProjectId() == projectId && activeIsPlan

    /** True while a network task is dispatched into [accountId]'s chat. */
    fun isAccountBusy(accountId: String): Boolean =
        runningTaskAccounts.values.contains(accountId)

    fun shutdown() {
        cancelRequested = true
        activeJob?.cancel()
        pool.setNetworkPinnedAccountIds(emptySet())
    }

    // ------------------------------------------------------------------
    // Public controls. Each returns an error message to show, or null.
    // ------------------------------------------------------------------

    fun startRun(projectId: String): String? {
        busyProjectId()?.let { busy ->
            if (busy == projectId && !activeIsPlan) {
                // Resume of a run that is still draining after Pause.
                pauseRequested = false
                mutate(projectId) { it.copy(status = NETWORK_PROJECT_RUNNING) }
                return null
            }
            return "Muse Network is already ${if (activeIsPlan) "planning" else "running"} " +
                "another project. Pause or cancel it before starting this one."
        }
        val project = host.project(projectId) ?: return "Project not found."
        val errors = validateNetworkProject(project, host.knownAccountIds())
        if (errors.isNotEmpty()) {
            return "Fix these project problems first: ${errors.joinToString(" ")}"
        }
        if (project.tasks.isEmpty()) {
            return "Add tasks first, or use Auto-plan with a coordinator to draft them."
        }
        if (project.status == NETWORK_PROJECT_COMPLETED && project.finalResult.isNotBlank()) {
            return "This project is already completed. Retry a task or edit the board to run it again."
        }
        pauseRequested = false
        cancelRequested = false
        activeProjectId = projectId
        activeIsPlan = false
        activeJob = scope.launch { runProject(projectId) }
        return null
    }

    fun pauseRun(projectId: String): String? {
        if (busyProjectId() != projectId || activeIsPlan) {
            return "This project is not running."
        }
        pauseRequested = true
        mutate(projectId) {
            it.copy(status = NETWORK_PROJECT_PAUSED)
                .withLog("Pause requested. Running tasks will finish; no new tasks will dispatch.", now())
        }
        return null
    }

    fun cancelRun(projectId: String): String? {
        if (busyProjectId() == projectId) {
            cancelRequested = true
            activeJob?.cancel()
            return null
        }
        val project = host.project(projectId) ?: return "Project not found."
        if (project.status == NETWORK_PROJECT_RUNNING ||
            project.status == NETWORK_PROJECT_PAUSED ||
            project.status == NETWORK_PROJECT_PLANNING
        ) {
            mutate(projectId) { cancelNetworkProject(it, now()) }
            return null
        }
        return "This project is not running."
    }

    fun autoPlan(projectId: String): String? {
        busyProjectId()?.let {
            return "Muse Network is busy with another project. Wait for it to finish first."
        }
        val project = host.project(projectId) ?: return "Project not found."
        if (project.goal.isBlank()) return "Write the project goal / brief first."
        if (project.members.size < 2) {
            return "Add at least two member accounts before auto-planning."
        }
        val coordinator = project.coordinatorMember()
            ?: return "Assign the coordinator role to one member first; the coordinator proposes the breakdown."
        if (project.tasks.any { it.status == NETWORK_TASK_RUNNING }) {
            return "Tasks are running. Pause or cancel the run before auto-planning."
        }
        cancelRequested = false
        activeProjectId = projectId
        activeIsPlan = true
        activeJob = scope.launch { runPlan(projectId, coordinator.accountId) }
        return null
    }

    // ------------------------------------------------------------------
    // Run loop
    // ------------------------------------------------------------------

    private suspend fun runProject(projectId: String) {
        val maxParallel = networkConcurrency(
            pool.isMultiProfileSupported,
            host.settings().maxWarmWebViews,
        )
        mutate(projectId) { project ->
            val mode = if (!pool.isMultiProfileSupported) {
                "Compatibility mode (no native multi-profile): tasks dispatch one at a time " +
                    "in the foreground account."
            } else {
                "Up to $maxParallel task(s) in parallel across member accounts " +
                    "(one per account, bounded by the warm WebView limit)."
            }
            project.copy(status = NETWORK_PROJECT_RUNNING)
                .withLog("Run started. $mode", now())
        }
        var transferBusyLogged = false
        try {
            coroutineScope {
                val inFlight = LinkedHashMap<String, Deferred<Unit>>()
                while (true) {
                    if (cancelRequested) throw CancellationException("cancelled")
                    var project = host.project(projectId) ?: break
                    project = mutate(projectId) { current ->
                        finalizeNetworkProjectIfDone(
                            ensureNetworkIntegrationTask(
                                propagateNetworkBlocked(current, now()),
                                { newId() },
                                now(),
                            ),
                            now(),
                        )
                    } ?: break
                    if (project.status == NETWORK_PROJECT_COMPLETED) {
                        host.showMessage("Muse Network: \"${project.name}\" completed. Final result is on the board.")
                        break
                    }
                    inFlight.entries.removeAll { it.value.isCompleted }
                    updatePins(project)

                    if (pauseRequested) {
                        if (inFlight.isEmpty()) {
                            mutate(projectId) {
                                it.copy(status = NETWORK_PROJECT_PAUSED)
                                    .withLog("Paused. Resume to continue dispatching ready tasks.", now())
                            }
                            break
                        }
                        delay(500L)
                        continue
                    }

                    if (host.isTransferOrSkillsBusy()) {
                        // Never dispatch into a profile busy with Transfer /
                        // Skills attach; running tasks keep polling.
                        if (!transferBusyLogged) {
                            transferBusyLogged = true
                            mutate(projectId) {
                                it.withLog(
                                    "Dispatch paused while a chat transfer or skills attach is in progress.",
                                    now(),
                                )
                            }
                        }
                        delay(1_000L)
                        continue
                    }
                    transferBusyLogged = false

                    val runningTasks = project.tasks.filter { it.status == NETWORK_TASK_RUNNING }
                    val busyAccounts = runningTasks.map { it.assigneeAccountId }.toSet() +
                        runningTaskAccounts.values.toSet()
                    val foregroundIds = project.members
                        .mapNotNull { member -> host.account(member.accountId) }
                        .filter { needsForeground(it) }
                        .map { it.id }
                        .toSet()
                    val foregroundBusy = foregroundTaskId != null &&
                        inFlight.containsKey(foregroundTaskId)
                    val dispatchable = selectDispatchableNetworkTasks(
                        project = project,
                        busyAccountIds = busyAccounts,
                        runningCount = inFlight.size,
                        maxParallel = maxParallel,
                        foregroundAccountIds = foregroundIds,
                        foregroundBusy = foregroundBusy,
                    )
                    for (task in dispatchable) {
                        val account = host.account(task.assigneeAccountId)
                        if (account != null && needsForeground(account)) {
                            foregroundTaskId = task.id
                        }
                        runningTaskAccounts[task.id] = task.assigneeAccountId
                        inFlight[task.id] = async { runTask(projectId, task.id) }
                    }
                    if (dispatchable.isNotEmpty()) {
                        updatePins(host.project(projectId) ?: project)
                        delay(250L)
                        continue
                    }

                    if (inFlight.isEmpty()) {
                        // Nothing running and nothing dispatchable: settle
                        // the project status honestly and stop.
                        val settled = settleProject(projectId)
                        if (settled) break
                    }
                    delay(700L)
                }
            }
        } catch (_: CancellationException) {
            if (cancelRequested) {
                mutate(projectId) { cancelNetworkProject(it, now()) }
                host.showMessage("Muse Network run cancelled. Running tasks were marked blocked, not done.")
            }
        } finally {
            runningTaskAccounts.clear()
            foregroundTaskId = null
            pool.setNetworkPinnedAccountIds(emptySet())
            // A resume tapped while a paused run was draining must not
            // leave the project claiming to run with no engine behind it.
            val leftover = host.project(projectId)
            if (leftover != null && leftover.status == NETWORK_PROJECT_RUNNING) {
                mutate(projectId) {
                    it.copy(status = NETWORK_PROJECT_PAUSED)
                        .withLog("Run ended. Resume to continue dispatching ready tasks.", now())
                }
            }
            if (activeProjectId == projectId) {
                activeProjectId = null
                activeJob = null
            }
        }
    }

    /**
     * When no task is running or dispatchable, records why the run stopped.
     * Returns true when the run loop should exit.
     */
    private fun settleProject(projectId: String): Boolean {
        val project = host.project(projectId) ?: return true
        if (project.status == NETWORK_PROJECT_COMPLETED) return true
        val progress = project.tasks
        val failed = progress.count { it.status == NETWORK_TASK_FAILED }
        val blocked = progress.count { it.status == NETWORK_TASK_BLOCKED }
        val pending = progress.count { it.status == NETWORK_TASK_PENDING }
        val done = progress.count { it.status == NETWORK_TASK_DONE }
        val running = progress.count { it.status == NETWORK_TASK_RUNNING }
        if (running > 0) return false // a dispatch is still settling; keep waiting
        return when {
            progress.isEmpty() -> {
                mutate(projectId) {
                    it.copy(status = NETWORK_PROJECT_BLOCKED)
                        .withLog("Run stopped: the project has no tasks.", now())
                }
                true
            }
            done == progress.size -> {
                // All done but no integration/final result: the integrator
                // is missing or the integration task could not be created.
                mutate(projectId) {
                    it.copy(status = NETWORK_PROJECT_BLOCKED)
                        .withLog(
                            "All tasks are done, but no final result was recorded " +
                                "(check that exactly one member is the integrator).",
                            now(),
                        )
                }
                true
            }
            failed > 0 || blocked > 0 -> {
                mutate(projectId) {
                    it.copy(status = NETWORK_PROJECT_BLOCKED)
                        .withLog(
                            "Run stopped: $done done, $failed failed, $blocked blocked, " +
                                "$pending pending. Fix the cause, retry failed/blocked tasks, then resume.",
                            now(),
                        )
                }
                host.showMessage(
                    "Muse Network: \"${project.name}\" needs attention — " +
                        "$failed failed, $blocked blocked. See the board for reasons."
                )
                true
            }
            else -> {
                // Pending tasks remain but none are ready and none are
                // running (dependency cycle or missing dependency that
                // validation should have caught).
                mutate(projectId) {
                    it.copy(status = NETWORK_PROJECT_BLOCKED)
                        .withLog(
                            "Run stopped: $pending task(s) are pending but none can start " +
                                "(check task dependencies).",
                            now(),
                        )
                }
                true
            }
        }
    }

    private fun updatePins(project: NetworkProject) {
        val pinned = project.tasks
            .filter { it.status == NETWORK_TASK_RUNNING }
            .map { it.assigneeAccountId }
            .toSet() + runningTaskAccounts.values.toSet()
        pool.setNetworkPinnedAccountIds(pinned)
    }

    // ------------------------------------------------------------------
    // Single task dispatch
    // ------------------------------------------------------------------

    private suspend fun runTask(projectId: String, taskId: String) {
        try {
            val project = host.project(projectId) ?: return
            val task = project.taskById(taskId) ?: return
            if (task.status != NETWORK_TASK_PENDING) return
            val member = project.memberByAccount(task.assigneeAccountId)
            if (member == null) {
                markTask(projectId, taskId, NETWORK_TASK_BLOCKED,
                    error = "Assignee is no longer a project member.")
                return
            }
            val account = host.account(member.accountId)
            if (account == null) {
                markTask(projectId, taskId, NETWORK_TASK_BLOCKED,
                    error = "Account profile \"${member.alias}\" no longer exists.")
                return
            }
            if (account.authState == "logged_out") {
                markTask(projectId, taskId, NETWORK_TASK_BLOCKED,
                    error = "\"${account.alias}\" is signed out. Sign in to that account, then retry.")
                return
            }
            val remaining = AccountRouting.remainingQuotaPercent(account)
            if (remaining != null && remaining <= 0) {
                markTask(projectId, taskId, NETWORK_TASK_BLOCKED,
                    error = "\"${account.alias}\" has no quota remaining (0% left). " +
                        "Wait for its quota to reset or reassign the task, then retry.")
                return
            }
            mutate(projectId) { current ->
                val currentTask = current.taskById(taskId) ?: return@mutate current
                val where = if (needsForeground(account)) {
                    "foreground account (proxy / compatibility mode)"
                } else {
                    "background account"
                }
                current.withTask(
                    currentTask.copy(
                        status = NETWORK_TASK_RUNNING,
                        error = "",
                        attempts = currentTask.attempts + 1,
                        startedAtMs = now(),
                        finishedAtMs = 0L,
                    ),
                    now(),
                ).withLog(
                    "Dispatching \"${task.title}\" to \"${member.alias}\" ($where, " +
                        "attempt ${currentTask.attempts + 1}).",
                    now(),
                )
            }
            val result = dispatchAndCapture(projectId, taskId, isPlan = false)
            mutate(projectId) { current ->
                val currentTask = current.taskById(taskId) ?: return@mutate current
                current.withTask(
                    currentTask.copy(
                        status = NETWORK_TASK_DONE,
                        result = result,
                        error = "",
                        finishedAtMs = now(),
                    ),
                    now(),
                ).withLog(
                    "Task \"${task.title}\" done (${result.length} chars captured from " +
                        "\"${member.alias}\").",
                    now(),
                )
            }
        } catch (failure: TaskFailure) {
            markTask(projectId, taskId, failure.status, error = failure.message ?: "Dispatch failed.")
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            markTask(
                projectId, taskId, NETWORK_TASK_FAILED,
                error = "Unexpected dispatch error: ${error.message ?: error.javaClass.simpleName}. " +
                    "Check the member's project chat before retrying.",
            )
        } finally {
            runningTaskAccounts.remove(taskId)
            if (foregroundTaskId == taskId) foregroundTaskId = null
        }
    }

    private fun markTask(projectId: String, taskId: String, status: String, error: String) {
        mutate(projectId) { current ->
            val task = current.taskById(taskId) ?: return@mutate current
            current.withTask(
                task.copy(status = status, error = error, finishedAtMs = now()),
                now(),
            ).withLog("Task \"${task.title}\" $status: $error", now())
        }
    }

    /**
     * Opens the member's dedicated project chat, sends the task (or plan)
     * prompt with skills / dependency inputs, waits for the reply, and
     * returns the captured reply text. Throws [TaskFailure] with an honest
     * blocked/failed reason instead of ever returning a fabricated result.
     */
    private suspend fun dispatchAndCapture(
        projectId: String,
        taskId: String?,
        isPlan: Boolean,
    ): String {
        val project = host.project(projectId)
            ?: throw TaskFailure(NETWORK_TASK_BLOCKED, "Project was deleted during the run.")
        val task = taskId?.let { project.taskById(it) }
        val member = when {
            isPlan -> project.coordinatorMember()
            task != null -> project.memberByAccount(task.assigneeAccountId)
            else -> null
        } ?: throw TaskFailure(NETWORK_TASK_BLOCKED, "Task assignee is no longer a project member.")
        val account = host.account(member.accountId)
            ?: throw TaskFailure(NETWORK_TASK_BLOCKED, "Account profile \"${member.alias}\" no longer exists.")

        openMemberChat(projectId, member, account)
        waitForComposer(projectId, member, account)

        // A dedicated chat still generating (manual use, or a previous
        // interrupted attempt) must finish before we add another prompt,
        // otherwise replies cannot be attributed to tasks.
        val busyDeadline = System.currentTimeMillis() + 90_000L
        var state = probeState(account.id)
        while (state.boolField("isGenerating")) {
            if (System.currentTimeMillis() >= busyDeadline) {
                throw TaskFailure(
                    NETWORK_TASK_BLOCKED,
                    "\"${member.alias}\"'s project chat is still generating another reply. " +
                        "Wait for it to finish or stop it there, then retry.",
                )
            }
            delay(2_500L)
            state = probeState(account.id)
        }
        if (state.boolField("signedOut") || pageUrlLooksSignedOut(account.id)) {
            throw TaskFailure(
                NETWORK_TASK_BLOCKED,
                "\"${member.alias}\" appears signed out. Sign in to that account, then retry.",
            )
        }
        val baselineMarkers = state.intField("networkMarkers")

        val skills = resolveSkills(projectId, member, task)
        val depOutputs = if (task != null) networkDependencyOutputs(project, task) else emptyList()
        val attachDepFile = task != null && shouldAttachNetworkDependencyFile(depOutputs)
        val depFileName = if (attachDepFile && task != null) {
            networkDependencyFileName(project, task)
        } else {
            null
        }

        val attachedPrompt = buildPrompt(
            project, task, member, isPlan,
            dependencyOutputs = depOutputs,
            attachedSkillNames = skills.map { it.name },
            inlineSkills = emptyList(),
            dependencyFileName = depFileName,
        )
        val files = mutableListOf<Triple<String, String, ByteArray>>()
        val usedNames = HashSet<String>()
        for (skill in skills) {
            var fileName = skillAttachFileName(skill)
            var suffix = 2
            while (!usedNames.add(fileName)) {
                fileName = fileName.removeSuffix("-SKILL.md") + "-$suffix-SKILL.md"
                suffix += 1
            }
            files.add(Triple(fileName, "text/markdown", serializeSkillMarkdown(skill).toByteArray(Charsets.UTF_8)))
        }
        if (depFileName != null && task != null) {
            files.add(
                Triple(
                    depFileName,
                    "text/markdown",
                    buildNetworkDependencyFileContent(project, task, depOutputs)
                        .toByteArray(Charsets.UTF_8),
                )
            )
        }

        var sent = false
        var sendError = ""
        if (files.isEmpty()) {
            val res = evalJson(
                account.id,
                TransferSkillsJs.buildInjectComposerJs(attachedPrompt, autoSubmit = true),
                timeoutMs = 30_000L,
            )
            sent = res.boolField("ok")
            sendError = res.stringField("error")
                .ifEmpty { if (res == null) "the chat page did not respond" else "" }
        } else {
            val attachResult = attachFilesAndSend(account, files, attachedPrompt, baselineMarkers)
            sent = attachResult.first
            sendError = attachResult.second
            if (!sent) {
                // Content fallback: skills and dependency outputs inline.
                // Dependency text is capped here; the full outputs stay on
                // the board and the prompt says so.
                mutate(projectId) {
                    it.withLog(
                        "File attachment failed for \"${member.alias}\" ($sendError). " +
                            "Falling back to inline skill/dependency content.",
                        now(),
                    )
                }
                val inlineDeps = depOutputs.map { (title, result) ->
                    title to if (result.length > 20_000) {
                        result.take(20_000) +
                            "\n\n[Output truncated for inline sending; the full output is on the project board.]"
                    } else {
                        result
                    }
                }
                val fallbackPrompt = buildPrompt(
                    project, task, member, isPlan,
                    dependencyOutputs = inlineDeps,
                    attachedSkillNames = emptyList(),
                    inlineSkills = skills,
                    dependencyFileName = null,
                )
                val res = evalJson(
                    account.id,
                    TransferSkillsJs.buildInjectComposerJs(fallbackPrompt, autoSubmit = true),
                    timeoutMs = 30_000L,
                )
                sent = res.boolField("ok")
                if (!sent) {
                    val fallbackError = res.stringField("error")
                        .ifEmpty { if (res == null) "the chat page did not respond" else "" }
                    throw TaskFailure(
                        NETWORK_TASK_FAILED,
                        "Could not send the prompt to \"${member.alias}\": file attachment failed " +
                            "($sendError) and inline sending also failed ($fallbackError). " +
                            "Open that account's project chat, check the composer, then retry.",
                    )
                }
            }
        }
        if (!sent) {
            throw TaskFailure(
                NETWORK_TASK_FAILED,
                "Could not send the prompt to \"${member.alias}\"" +
                    (if (sendError.isEmpty()) "" else " ($sendError)") +
                    ". Open that account's project chat, check the composer, then retry.",
            )
        }

        val reply = waitForReply(projectId, member, account, baselineMarkers)
        rememberChatUrl(projectId, member.accountId, pool.accountPageUrl(account.id))
        return reply
    }

    private fun buildPrompt(
        project: NetworkProject,
        task: NetworkTask?,
        member: NetworkMember,
        isPlan: Boolean,
        dependencyOutputs: List<Pair<String, String>>,
        attachedSkillNames: List<String>,
        inlineSkills: List<SkillRecord>,
        dependencyFileName: String?,
    ): String {
        if (isPlan || task == null) {
            val plan = buildNetworkPlanPrompt(project)
            return when {
                attachedSkillNames.isNotEmpty() ->
                    plan + "\n\nI have attached the following skill file(s): " +
                        joinSkillNames(attachedSkillNames) +
                        ". Read and learn each attached skill and follow its instructions " +
                        "while planning."
                inlineSkills.isNotEmpty() -> buildString {
                    append(plan)
                    appendLine()
                    appendLine()
                    appendLine(
                        "Learn the following skill(s): " +
                            joinSkillNames(inlineSkills.map { it.name }) +
                            ". The full skill content is included below because file " +
                            "attachment was not available; follow its instructions while planning."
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
                else -> plan
            }
        }
        return buildNetworkTaskPrompt(
            project = project,
            task = task,
            member = member,
            dependencyOutputs = dependencyOutputs,
            attachedSkillNames = attachedSkillNames,
            inlineSkills = inlineSkills,
            dependencyFileName = dependencyFileName,
        )
    }

    private fun resolveSkills(
        projectId: String,
        member: NetworkMember,
        task: NetworkTask?,
    ): List<SkillRecord> {
        val requested = (member.skillIds + task?.skillIds.orEmpty()).distinct()
        if (requested.isEmpty()) return emptyList()
        val library = host.skills()
        val normalized = normalizeSkillAttachSelection(library, requested)
        val missing = requested.filter { it !in normalized }
        if (missing.isNotEmpty()) {
            mutate(projectId) {
                it.withLog(
                    "Some skills selected for \"${member.alias}\" are missing or disabled " +
                        "in the Skill Library and were skipped (${missing.size}).",
                    now(),
                )
            }
        }
        return normalized.mapNotNull { id -> library.firstOrNull { it.id == id } }
    }

    /**
     * Attaches [files] sequentially into the member chat; the last file
     * carries [prompt] auto-submitted, so skills/inputs and the task land
     * in one message. Returns (sent, error).
     */
    private suspend fun attachFilesAndSend(
        account: AccountRecord,
        files: List<Triple<String, String, ByteArray>>,
        prompt: String,
        baselineMarkers: Int,
    ): Pair<Boolean, String> {
        val lastIndex = files.size - 1
        for ((index, file) in files.withIndex()) {
            val (fileName, mimeType, bytes) = file
            if (bytes.size > MAX_TRANSFER_UPLOAD_BYTES) {
                return false to "$fileName is larger than the 20 MB upload limit"
            }
            val isLast = index == lastIndex
            val js = TransferSkillsJs.buildUploadLocalFileJs(
                fileName = fileName,
                mimeType = mimeType,
                base64Data = Base64.encodeToString(bytes, Base64.NO_WRAP),
                prompt = if (isLast) prompt else "",
                autoSubmit = isLast,
            )
            val res = evalJson(account.id, js, timeoutMs = 30_000L)
            when {
                res.boolField("ok") -> {
                    if (isLast && (!res.boolField("promptInjected") || !res.boolField("submitScheduled"))) {
                        return false to "the task prompt could not be placed in the composer"
                    }
                }
                res != null -> {
                    val detail = res.stringField("error").ifEmpty { "unknown error" }
                    return false to if (res.boolField("attachmentRejected")) {
                        "$fileName was rejected by Muse ($detail)"
                    } else {
                        "attaching $fileName failed ($detail)"
                    }
                }
                else -> {
                    // No answer from the page. Only the last file can have
                    // submitted; check for the prompt marker before the
                    // caller falls back to inline content.
                    if (isLast) {
                        delay(1_200L)
                        if (probeState(account.id).intField("networkMarkers") > baselineMarkers) {
                            return true to ""
                        }
                    }
                    return false to "the chat page did not respond while attaching $fileName"
                }
            }
            if (!isLast) delay(600L)
        }
        delay(900L)
        return true to ""
    }

    // ------------------------------------------------------------------
    // Chat opening / waiting / capture
    // ------------------------------------------------------------------

    private fun needsForeground(account: AccountRecord): Boolean {
        if (!pool.isMultiProfileSupported) return true
        val activeId = host.activeAccountId() ?: return false
        if (account.id == activeId) return false
        val activeProxy = host.account(activeId)?.proxyUrl?.trim().orEmpty()
        return account.proxyUrl?.trim().orEmpty() != activeProxy
    }

    private suspend fun openMemberChat(
        projectId: String,
        member: NetworkMember,
        account: AccountRecord,
    ) {
        if (needsForeground(account)) {
            // Foreground dispatch: switch the visible account so its proxy
            // (process-wide) and page are the ones used.
            host.selectAccount(account)
            val deadline = System.currentTimeMillis() + 20_000L
            while (!pool.hasWarmView(account.id)) {
                if (System.currentTimeMillis() >= deadline) {
                    throw TaskFailure(
                        NETWORK_TASK_BLOCKED,
                        "Could not open \"${member.alias}\"'s account page in the foreground. " +
                            "Open that account manually once, then retry.",
                    )
                }
                delay(500L)
            }
        } else if (!pool.ensureBackgroundAccount(account)) {
            throw TaskFailure(
                NETWORK_TASK_BLOCKED,
                "Could not open \"${member.alias}\"'s account page in the background. " +
                    "Open that account manually once, then retry.",
            )
        }
        if (!pool.openNetworkChat(account, member.chatUrl)) {
            throw TaskFailure(
                NETWORK_TASK_BLOCKED,
                "Could not open the dedicated project chat for \"${member.alias}\". " +
                    "Open that account manually once, then retry.",
            )
        }
        if (member.chatUrl == null) {
            mutate(projectId) {
                it.withLog(
                    "Opened a dedicated project chat for \"${member.alias}\" " +
                        "(that account's view now shows the project chat).",
                    now(),
                )
            }
        }
    }

    private suspend fun waitForComposer(
        projectId: String,
        member: NetworkMember,
        account: AccountRecord,
    ) {
        val startedAt = System.currentTimeMillis()
        val deadline = startedAt + 45_000L
        var lastHref = ""
        while (true) {
            val ready = evalJson(account.id, TransferSkillsJs.PAGE_READY_JS, timeoutMs = 8_000L)
            val state = probeState(account.id)
            lastHref = state.stringField("href").ifEmpty { ready.stringField("href") }
            if (state.boolField("signedOut") || pageUrlLooksSignedOut(account.id)) {
                throw TaskFailure(
                    NETWORK_TASK_BLOCKED,
                    "\"${member.alias}\" appears signed out. Sign in to that account, then retry.",
                )
            }
            val quotaBanner = state.stringField("quotaBanner")
            if (quotaBanner.isNotEmpty() && !state.boolField("isGenerating")) {
                throw TaskFailure(
                    NETWORK_TASK_BLOCKED,
                    "\"${member.alias}\" is showing a usage limit: \"$quotaBanner\". " +
                        "Wait for its quota to reset or reassign the task, then retry.",
                )
            }
            val hasComposer = ready.boolField("hasComposer") || state.boolField("hasComposer")
            val onMuse = lastHref.startsWith("https://muse.ai")
            val chatUrl = member.chatUrl
            val arrived = when {
                chatUrl == null -> true
                lastHref.removeSuffix("/") == chatUrl.removeSuffix("/") -> true
                // The recorded chat may have been deleted and redirected
                // home; after a grace period proceed in the fresh chat and
                // say so, instead of waiting forever.
                System.currentTimeMillis() - startedAt >= 12_000L -> true
                else -> false
            }
            if (hasComposer && onMuse && arrived &&
                System.currentTimeMillis() - startedAt >= 1_200L
            ) {
                if (chatUrl != null &&
                    lastHref.removeSuffix("/") != chatUrl.removeSuffix("/") &&
                    lastHref.removeSuffix("/") == ProfileWebViewPool.MUSE_HOME_URL.removeSuffix("/")
                ) {
                    mutate(projectId) { current ->
                        val nextMembers = current.members.map {
                            if (it.accountId == member.accountId) it.copy(chatUrl = null) else it
                        }
                        current.copy(members = nextMembers, updatedAtMs = now())
                            .withLog(
                                "The recorded project chat for \"${member.alias}\" was not " +
                                    "reopened (redirected home); continuing in a fresh chat. " +
                                    "Earlier project context in that chat is not carried over.",
                                now(),
                            )
                    }
                }
                return
            }
            if (System.currentTimeMillis() >= deadline) {
                throw TaskFailure(
                    NETWORK_TASK_BLOCKED,
                    "\"${member.alias}\"'s project chat did not become ready within 45 seconds" +
                        (if (lastHref.isEmpty()) "" else " (page: $lastHref)") +
                        ". Check that account's connection, then retry.",
                )
            }
            delay(700L)
        }
    }

    /**
     * Waits for generation to finish (botState/working detection via the
     * Network state probe), then captures the reply text after our prompt
     * marker. Approval requests keep waiting with a notice; signed-out,
     * quota, stuck, and empty-reply outcomes throw honest failures.
     */
    private suspend fun waitForReply(
        projectId: String,
        member: NetworkMember,
        account: AccountRecord,
        baselineMarkers: Int,
    ): String {
        val startedAt = System.currentTimeMillis()
        var deadline = startedAt + 15 * 60_000L
        val hardDeadline = startedAt + 30 * 60_000L
        var evidenceSeen = false
        var evidenceSeenAt = 0L
        var generatingSeen = false
        var idleStreak = 0
        var approvalNoticeShown = false
        var submitNudgeCount = 0
        var lastSubmitNudgeAt = startedAt
        var lastQuotaBanner = ""
        while (true) {
            val nowMs = System.currentTimeMillis()
            if (nowMs >= deadline) {
                throw TaskFailure(
                    NETWORK_TASK_FAILED,
                    if (evidenceSeen) {
                        "Timed out after 15 minutes waiting for \"${member.alias}\" to finish. " +
                            "The task is marked failed, not done; check its project chat — " +
                            "if the reply finished there, retrying will send the task again."
                    } else {
                        "The prompt does not appear to have been submitted in " +
                            "\"${member.alias}\"'s project chat (no new message or generation " +
                            "detected). Check that chat and the composer, then retry."
                    },
                )
            }
            delay(2_500L)
            if (pageUrlLooksSignedOut(account.id)) {
                throw TaskFailure(
                    NETWORK_TASK_BLOCKED,
                    "\"${member.alias}\" became signed out while the task was running. " +
                        "Sign in to that account, then retry.",
                )
            }
            val state = probeState(account.id) ?: continue
            if (!state.boolField("ok")) continue
            rememberChatUrl(projectId, member.accountId, state.stringField("href"))
            if (state.boolField("signedOut")) {
                throw TaskFailure(
                    NETWORK_TASK_BLOCKED,
                    "\"${member.alias}\" became signed out while the task was running. " +
                        "Sign in to that account, then retry.",
                )
            }
            val quotaBanner = state.stringField("quotaBanner")
            if (quotaBanner.isNotEmpty()) lastQuotaBanner = quotaBanner
            val isGenerating = state.boolField("isGenerating")
            if (isGenerating) generatingSeen = true
            val submitted = isGenerating ||
                state.intField("networkMarkers") > baselineMarkers ||
                (state.boolField("composerEmpty") && nowMs - startedAt >= 10_000L)
            if (submitted && !evidenceSeen) {
                evidenceSeen = true
                evidenceSeenAt = nowMs
            }
            if (state.boolField("hasPendingApproval")) {
                idleStreak = 0
                // Approval waits get more time, up to the hard cap.
                deadline = minOf(hardDeadline, maxOf(deadline, nowMs + 5 * 60_000L))
                if (!approvalNoticeShown) {
                    approvalNoticeShown = true
                    mutate(projectId) {
                        it.withLog(
                            "\"${member.alias}\" is waiting for your approval in its " +
                                "project chat. Approve it there to continue.",
                            now(),
                        )
                    }
                    host.showMessage(
                        "Muse Network: \"${member.alias}\" needs your approval in its project chat."
                    )
                }
                continue
            }
            approvalNoticeShown = false
            if (!evidenceSeen && !isGenerating && submitNudgeCount < 3 &&
                nowMs - startedAt >= 20_000L && nowMs - lastSubmitNudgeAt >= 20_000L
            ) {
                submitNudgeCount += 1
                lastSubmitNudgeAt = nowMs
                evalJson(account.id, TransferSkillsJs.buildSubmitComposerJs(), timeoutMs = 8_000L)
                continue
            }
            if (evidenceSeen && !isGenerating) {
                if (generatingSeen || nowMs - evidenceSeenAt >= 20_000L) {
                    idleStreak += 1
                    if (idleStreak >= 2) break
                }
            } else {
                idleStreak = 0
            }
        }

        val extracted = evalJson(
            account.id,
            MuseNetworkJs.buildExtractLastReplyJs(NETWORK_PROMPT_MARKER),
            timeoutMs = 15_000L,
        )
        if (extracted == null || !extracted.boolField("foundMarker")) {
            throw TaskFailure(
                NETWORK_TASK_FAILED,
                "The reply could not be captured from \"${member.alias}\"'s project chat " +
                    "(the task prompt was not found there — the chat may have been switched). " +
                    "The task is marked failed, not done; check that chat before retrying.",
            )
        }
        val reply = cleanNetworkResult(extracted.stringField("reply"))
        if (reply.isBlank()) {
            if (lastQuotaBanner.isNotEmpty()) {
                throw TaskFailure(
                    NETWORK_TASK_BLOCKED,
                    "\"${member.alias}\" hit a usage limit: \"$lastQuotaBanner\". " +
                        "No reply was captured. Wait for its quota to reset or reassign " +
                        "the task, then retry.",
                )
            }
            throw TaskFailure(
                NETWORK_TASK_FAILED,
                "\"${member.alias}\" finished without a capturable reply (empty result). " +
                    "The task is marked failed, not done; check its project chat before retrying.",
            )
        }
        return if (extracted.boolField("truncated")) {
            reply + "\n\n[Reply was truncated during capture; the full text remains in " +
                "the member's project chat.]"
        } else {
            reply
        }
    }

    private fun rememberChatUrl(projectId: String, accountId: String, href: String?) {
        val url = href?.trim().orEmpty()
        if (!url.startsWith("https://muse.ai")) return
        if (url.removeSuffix("/") == ProfileWebViewPool.MUSE_HOME_URL.removeSuffix("/")) return
        val project = host.project(projectId) ?: return
        val member = project.memberByAccount(accountId) ?: return
        if (member.chatUrl == url) return
        mutate(projectId) { current ->
            current.copy(
                members = current.members.map {
                    if (it.accountId == accountId) it.copy(chatUrl = url) else it
                },
                updatedAtMs = now(),
            )
        }
    }

    // ------------------------------------------------------------------
    // Auto-plan
    // ------------------------------------------------------------------

    private suspend fun runPlan(projectId: String, coordinatorAccountId: String) {
        val project = host.project(projectId)
        val coordinator = project?.coordinatorMember()
        if (project == null || coordinator == null) {
            activeProjectId = null
            activeJob = null
            return
        }
        val account = host.account(coordinatorAccountId)
        if (account == null || account.authState == "logged_out") {
            host.showMessage(
                "Auto-plan failed: coordinator \"${coordinator.alias}\" is " +
                    if (account == null) "no longer an account profile." else "signed out."
            )
            activeProjectId = null
            activeJob = null
            return
        }
        // The coordinator's chat is pinned while planning, like a task.
        runningTaskAccounts[PLAN_TASK_KEY] = coordinatorAccountId
        pool.setNetworkPinnedAccountIds(setOf(coordinatorAccountId))
        mutate(projectId) {
            it.copy(status = NETWORK_PROJECT_PLANNING)
                .withLog(
                    "Auto-plan: asking coordinator \"${coordinator.alias}\" to propose a " +
                        "task breakdown. Draft tasks will need your review before running.",
                    now(),
                )
        }
        try {
            val reply = dispatchAndCapture(projectId, taskId = null, isPlan = true)
            val current = host.project(projectId) ?: return
            val parsed = parseNetworkPlan(reply, current) { newId() }
            if (parsed.tasks.isEmpty()) {
                mutate(projectId) {
                    it.copy(status = NETWORK_PROJECT_DRAFT)
                        .withLog(
                            "Auto-plan produced no usable tasks " +
                                "(${parsed.warnings.joinToString(" ")}). Existing tasks were kept.",
                            now(),
                        )
                }
                host.showMessage("Auto-plan produced no usable tasks. Existing tasks were kept.")
                return
            }
            mutate(projectId) {
                var next = it.copy(
                    tasks = parsed.tasks,
                    status = NETWORK_PROJECT_DRAFT,
                    finalResult = "",
                    updatedAtMs = now(),
                ).withLog(
                    "Auto-plan drafted ${parsed.tasks.size} task(s)" +
                        (if (parsed.usedFallback) " from the coordinator's list (no JSON block found)" else "") +
                        ". Review and edit them, then tap Run — nothing runs automatically.",
                    now(),
                )
                for (warning in parsed.warnings) {
                    next = next.withLog("Auto-plan warning: $warning", now())
                }
                next
            }
            host.showMessage(
                "Auto-plan drafted ${parsed.tasks.size} task(s). Review them before running."
            )
        } catch (failure: TaskFailure) {
            mutate(projectId) {
                it.copy(status = NETWORK_PROJECT_DRAFT)
                    .withLog("Auto-plan failed: ${failure.message}", now())
            }
            host.showMessage("Auto-plan failed: ${failure.message}")
        } catch (_: CancellationException) {
            if (cancelRequested) {
                mutate(projectId) {
                    it.copy(status = NETWORK_PROJECT_DRAFT)
                        .withLog("Auto-plan cancelled. Existing tasks were kept.", now())
                }
                host.showMessage("Auto-plan cancelled. Existing tasks were kept.")
            }
        } catch (error: Exception) {
            mutate(projectId) {
                it.copy(status = NETWORK_PROJECT_DRAFT)
                    .withLog(
                        "Auto-plan failed: ${error.message ?: error.javaClass.simpleName}",
                        now(),
                    )
            }
            host.showMessage("Auto-plan failed: ${error.message ?: "unexpected error"}")
        } finally {
            runningTaskAccounts.remove(PLAN_TASK_KEY)
            pool.setNetworkPinnedAccountIds(emptySet())
            if (activeProjectId == projectId) {
                activeProjectId = null
                activeJob = null
            }
        }
    }

    // ------------------------------------------------------------------
    // Helpers
    // ------------------------------------------------------------------

    private fun now(): Long = System.currentTimeMillis()

    private fun newId(): String = "net-${UUID.randomUUID()}"

    /** Persists a project change only when it actually changed something. */
    private fun mutate(
        projectId: String,
        transform: (NetworkProject) -> NetworkProject,
    ): NetworkProject? {
        val current = host.project(projectId) ?: return null
        val next = transform(current)
        if (next == current) return current
        return host.updateProject(projectId) { next } ?: next
    }

    /** Evaluates JS returning a JSON string; null on timeout/no response. */
    private suspend fun evalJson(accountId: String, js: String, timeoutMs: Long = 15_000L): JsonObject? {
        val raw = withTimeoutOrNull(timeoutMs) {
            suspendCancellableCoroutine<String?> { cont ->
                pool.evaluateJsForAccount(accountId, js) { result ->
                    if (cont.isActive) cont.resume(result)
                }
            }
        } ?: return null
        return runCatching { MuseJson.parseToJsonElement(raw).jsonObject }.getOrNull()
    }

    /**
     * JS evaluation is origin-locked to muse.ai, so a redirect to the auth
     * host makes probes return null instead of a signed-out flag. The page
     * URL itself is the reliable signal in that case.
     */
    private fun pageUrlLooksSignedOut(accountId: String): Boolean {
        val url = pool.accountPageUrl(accountId)?.lowercase() ?: return false
        return url.contains("auth.meta.com") ||
            url.startsWith("https://muse.ai/login") ||
            url.startsWith("https://muse.ai/signin") ||
            url.startsWith("https://muse.ai/signup") ||
            url.startsWith("https://muse.ai/auth")
    }

    private suspend fun probeState(accountId: String): JsonObject? =
        evalJson(accountId, MuseNetworkJs.NETWORK_STATE_JS, timeoutMs = 8_000L)

    private fun JsonObject?.boolField(name: String): Boolean =
        this?.get(name)?.jsonPrimitive?.booleanOrNull == true

    private fun JsonObject?.intField(name: String): Int =
        this?.get(name)?.jsonPrimitive?.intOrNull ?: 0

    private fun JsonObject?.stringField(name: String): String =
        this?.get(name)?.jsonPrimitive?.contentOrNull ?: ""

    private companion object {
        const val PLAN_TASK_KEY = "__network_plan__"
    }
}
