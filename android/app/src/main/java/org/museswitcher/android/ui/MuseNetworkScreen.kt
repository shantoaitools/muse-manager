package org.museswitcher.android.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.AutoAwesome
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.filled.ExpandLess
import androidx.compose.material.icons.filled.ExpandMore
import androidx.compose.material.icons.filled.Hub
import androidx.compose.material.icons.filled.Pause
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Stop
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import org.museswitcher.android.data.AccountRecord
import org.museswitcher.android.data.MAX_SKILL_ATTACH
import org.museswitcher.android.data.NETWORK_PROJECT_BLOCKED
import org.museswitcher.android.data.NETWORK_PROJECT_CANCELLED
import org.museswitcher.android.data.NETWORK_PROJECT_COMPLETED
import org.museswitcher.android.data.NETWORK_PROJECT_DRAFT
import org.museswitcher.android.data.NETWORK_PROJECT_FAILED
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
import org.museswitcher.android.data.SkillRecord
import org.museswitcher.android.data.integratorMember
import org.museswitcher.android.data.memberByAccount
import org.museswitcher.android.data.networkProgress
import org.museswitcher.android.data.validateNetworkProject
import org.museswitcher.android.ui.theme.AtelierDanger
import org.museswitcher.android.ui.theme.AtelierOnline
import org.museswitcher.android.ui.theme.AtelierWarn
import java.util.UUID

/**
 * Muse Network: named projects that connect several Muse account profiles
 * as a team. Members carry a responsibility and a role (worker / integrator
 * / coordinator); work is tracked on a task board with dependencies, and
 * the integrator combines everyone's outputs into the final result.
 *
 * Structural edits (project, members, tasks) are disabled while that
 * project is running/planning; pause, cancel, retry, and reassign stay
 * available. Board state always renders from the live persisted project.
 */
@Composable
fun MuseNetworkScreen(
    snackbarHostState: SnackbarHostState,
    accounts: List<AccountRecord>,
    skills: List<SkillRecord>,
    projects: List<NetworkProject>,
    busyProjectId: String?,
    planningProjectId: String?,
    onBack: () -> Unit,
    onCreateProject: () -> String,
    onUpdateProject: (NetworkProject) -> Unit,
    onDeleteProject: (String) -> Unit,
    onRun: (String) -> Unit,
    onPause: (String) -> Unit,
    onCancel: (String) -> Unit,
    onAutoPlan: (String) -> Unit,
    onRetryTask: (String, String) -> Unit,
    onReassignTask: (String, String, String) -> Unit,
) {
    var selectedId by remember { mutableStateOf<String?>(null) }
    val selected = projects.firstOrNull { it.id == selectedId }

    BackHandler {
        if (selected != null) selectedId = null else onBack()
    }

    Scaffold(
        snackbarHost = { SnackbarHost(snackbarHostState) },
        containerColor = MaterialTheme.colorScheme.background,
        topBar = {
            Surface(color = MaterialTheme.colorScheme.background, tonalElevation = 1.dp) {
                Column(modifier = Modifier.statusBarsPadding()) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(54.dp)
                            .padding(horizontal = 4.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        IconButton(
                            onClick = { if (selected != null) selectedId = null else onBack() },
                            modifier = Modifier.size(36.dp),
                        ) {
                            Icon(
                                Icons.AutoMirrored.Filled.ArrowBack,
                                contentDescription = "Back",
                            )
                        }
                        Icon(
                            Icons.Default.Hub,
                            contentDescription = null,
                            tint = MaterialTheme.colorScheme.primary,
                            modifier = Modifier.size(20.dp),
                        )
                        Spacer(Modifier.width(7.dp))
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = selected?.name?.ifBlank { "Muse Network" } ?: "Muse Network",
                                style = MaterialTheme.typography.titleSmall,
                                fontWeight = FontWeight.Bold,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            Text(
                                text = if (selected == null) {
                                    "Account teams working on shared projects"
                                } else {
                                    "Project team and task board"
                                },
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }
                    HorizontalDivider(thickness = 0.5.dp)
                }
            }
        },
    ) { innerPadding ->
        Box(
            modifier = Modifier
                .fillMaxSize()
                .padding(innerPadding),
        ) {
            if (selected == null) {
                ProjectList(
                    accounts = accounts,
                    projects = projects,
                    busyProjectId = busyProjectId,
                    onOpen = { selectedId = it },
                    onCreate = { selectedId = onCreateProject() },
                )
            } else {
                ProjectDetail(
                    accounts = accounts,
                    skills = skills,
                    project = selected,
                    isBusy = busyProjectId == selected.id,
                    isPlanning = planningProjectId == selected.id,
                    anotherBusy = busyProjectId != null && busyProjectId != selected.id,
                    onUpdateProject = onUpdateProject,
                    onDeleteProject = {
                        onDeleteProject(selected.id)
                        selectedId = null
                    },
                    onRun = { onRun(selected.id) },
                    onPause = { onPause(selected.id) },
                    onCancel = { onCancel(selected.id) },
                    onAutoPlan = { onAutoPlan(selected.id) },
                    onRetryTask = { taskId -> onRetryTask(selected.id, taskId) },
                    onReassignTask = { taskId, accountId ->
                        onReassignTask(selected.id, taskId, accountId)
                    },
                )
            }
        }
    }
}

@Composable
private fun ProjectList(
    accounts: List<AccountRecord>,
    projects: List<NetworkProject>,
    busyProjectId: String?,
    onOpen: (String) -> Unit,
    onCreate: () -> Unit,
) {
    Column(
        modifier = Modifier
            .fillMaxSize()
            .navigationBarsPadding()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 16.dp, vertical = 14.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Text(
            text = "Connect multiple Muse accounts as an organized project team. " +
                "Each member gets a responsibility; tasks run in parallel in dedicated " +
                "project chats, and the integrator combines everyone's work into the final result.",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        NetworkOpsSection(accounts = accounts, projects = projects)
        if (accounts.size < 2) {
            Surface(
                color = AtelierWarn.copy(alpha = 0.14f),
                shape = RoundedCornerShape(10.dp),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Text(
                    text = "Muse Network needs at least two Muse account profiles " +
                        "(currently ${accounts.size}). Add accounts from the account drawer first.",
                    style = MaterialTheme.typography.bodySmall,
                    color = AtelierWarn,
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
                )
            }
        }
        Button(
            onClick = onCreate,
            shape = RoundedCornerShape(12.dp),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Icon(Icons.Default.Add, contentDescription = null, modifier = Modifier.size(18.dp))
            Spacer(Modifier.width(6.dp))
            Text("New Project")
        }
        if (projects.isEmpty()) {
            Text(
                text = "No projects yet. Create one, pick the member accounts and roles, " +
                    "then add tasks yourself or let a coordinator draft them with Auto-plan.",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(vertical = 12.dp),
            )
        }
        projects.sortedByDescending { it.updatedAtMs }.forEach { project ->
            val progress = networkProgress(project)
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(14.dp))
                    .background(MaterialTheme.colorScheme.surface)
                    .border(1.dp, MaterialTheme.colorScheme.outline, RoundedCornerShape(14.dp))
                    .clickable { onOpen(project.id) }
                    .padding(14.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        text = project.name.ifBlank { "Untitled project" },
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.Bold,
                        modifier = Modifier.weight(1f),
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    StatusChip(project.status)
                }
                if (project.goal.isNotBlank()) {
                    Text(
                        text = project.goal,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                Text(
                    text = "${project.members.size} member(s) · " +
                        "${progress.done}/${progress.total} task(s) done" +
                        if (busyProjectId == project.id) " · running now" else "",
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
        Spacer(Modifier.height(16.dp))
    }
}

@Composable
private fun StatusChip(status: String) {
    val (label, color) = when (status) {
        NETWORK_PROJECT_RUNNING, NETWORK_TASK_RUNNING -> "Running" to MaterialTheme.colorScheme.primary
        NETWORK_PROJECT_PLANNING -> "Planning" to MaterialTheme.colorScheme.primary
        NETWORK_PROJECT_PAUSED -> "Paused" to AtelierWarn
        NETWORK_PROJECT_BLOCKED, NETWORK_TASK_BLOCKED -> "Blocked" to AtelierWarn
        NETWORK_PROJECT_FAILED, NETWORK_TASK_FAILED -> "Failed" to AtelierDanger
        NETWORK_PROJECT_COMPLETED, NETWORK_TASK_DONE -> "Done" to AtelierOnline
        NETWORK_PROJECT_CANCELLED -> "Cancelled" to AtelierDanger
        NETWORK_TASK_PENDING -> "Pending" to MaterialTheme.colorScheme.onSurfaceVariant
        else -> "Draft" to MaterialTheme.colorScheme.onSurfaceVariant
    }
    Box(
        modifier = Modifier
            .clip(RoundedCornerShape(99.dp))
            .background(color.copy(alpha = 0.14f))
            .padding(horizontal = 8.dp, vertical = 2.dp),
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.labelSmall,
            fontWeight = FontWeight.SemiBold,
            color = color,
        )
    }
}

@Composable
private fun ProjectDetail(
    accounts: List<AccountRecord>,
    skills: List<SkillRecord>,
    project: NetworkProject,
    isBusy: Boolean,
    isPlanning: Boolean,
    anotherBusy: Boolean,
    onUpdateProject: (NetworkProject) -> Unit,
    onDeleteProject: () -> Unit,
    onRun: () -> Unit,
    onPause: () -> Unit,
    onCancel: () -> Unit,
    onAutoPlan: () -> Unit,
    onRetryTask: (String) -> Unit,
    onReassignTask: (String, String) -> Unit,
) {
    var draft by remember(project.id) { mutableStateOf<NetworkProject?>(null) }
    var confirmDelete by remember(project.id) { mutableStateOf(false) }
    var confirmPlan by remember(project.id) { mutableStateOf(false) }
    var confirmRun by remember(project.id) { mutableStateOf(false) }
    var editingTask by remember(project.id) { mutableStateOf<NetworkTask?>(null) }
    var creatingTask by remember(project.id) { mutableStateOf(false) }
    var showLog by remember(project.id) { mutableStateOf(false) }
    var showFinal by remember(project.id) { mutableStateOf(true) }

    val errors = validateNetworkProject(project, accounts.map { it.id }.toSet())
    val progress = networkProgress(project)
    val isRunning = project.status == NETWORK_PROJECT_RUNNING
    val canResume = project.status == NETWORK_PROJECT_PAUSED ||
        project.status == NETWORK_PROJECT_BLOCKED ||
        project.status == NETWORK_PROJECT_CANCELLED ||
        project.status == NETWORK_PROJECT_DRAFT

    Column(
        modifier = Modifier
            .fillMaxSize()
            .navigationBarsPadding()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 16.dp, vertical = 14.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = project.name.ifBlank { "Untitled project" },
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.Bold,
                )
                Text(
                    text = "${progress.done}/${progress.total} done · ${progress.running} running · " +
                        "${progress.pending} pending · ${progress.failed} failed · ${progress.blocked} blocked",
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            StatusChip(if (isPlanning) NETWORK_PROJECT_PLANNING else project.status)
        }
        if (project.goal.isNotBlank()) {
            Text(
                text = project.goal,
                style = MaterialTheme.typography.bodyMedium,
            )
        }
        if (anotherBusy) {
            Text(
                text = "Another Muse Network project is running. One project runs at a time on Android.",
                style = MaterialTheme.typography.bodySmall,
                color = AtelierWarn,
            )
        }
        if (errors.isNotEmpty() && draft == null) {
            Surface(
                color = AtelierWarn.copy(alpha = 0.12f),
                shape = RoundedCornerShape(10.dp),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column(modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp)) {
                    errors.forEach { error ->
                        Text(
                            text = "• $error",
                            style = MaterialTheme.typography.bodySmall,
                            color = AtelierWarn,
                        )
                    }
                }
            }
        }

        // Controls
        Row(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            modifier = Modifier.fillMaxWidth(),
        ) {
            if (isBusy && !isPlanning) {
                if (isRunning) {
                    OutlinedButton(
                        onClick = onPause,
                        shape = RoundedCornerShape(12.dp),
                        modifier = Modifier.weight(1f),
                    ) {
                        Icon(Icons.Default.Pause, contentDescription = null, modifier = Modifier.size(16.dp))
                        Spacer(Modifier.width(4.dp))
                        Text("Pause")
                    }
                } else {
                    // Paused but still draining running tasks: Resume
                    // re-enables dispatch without restarting the run.
                    Button(
                        onClick = onRun,
                        shape = RoundedCornerShape(12.dp),
                        modifier = Modifier.weight(1f),
                    ) {
                        Icon(Icons.Default.PlayArrow, contentDescription = null, modifier = Modifier.size(16.dp))
                        Spacer(Modifier.width(4.dp))
                        Text("Resume")
                    }
                }
                OutlinedButton(
                    onClick = onCancel,
                    shape = RoundedCornerShape(12.dp),
                    modifier = Modifier.weight(1f),
                ) {
                    Icon(Icons.Default.Stop, contentDescription = null, modifier = Modifier.size(16.dp))
                    Spacer(Modifier.width(4.dp))
                    Text("Cancel")
                }
            } else {
                Button(
                    onClick = { confirmRun = true },
                    enabled = !isBusy && !anotherBusy && canResume,
                    shape = RoundedCornerShape(12.dp),
                    modifier = Modifier.weight(1f),
                ) {
                    Icon(Icons.Default.PlayArrow, contentDescription = null, modifier = Modifier.size(16.dp))
                    Spacer(Modifier.width(4.dp))
                    Text(if (project.status == NETWORK_PROJECT_DRAFT) "Run" else "Resume")
                }
                OutlinedButton(
                    onClick = {
                        if (project.tasks.isNotEmpty()) confirmPlan = true else onAutoPlan()
                    },
                    enabled = !isBusy && !anotherBusy,
                    shape = RoundedCornerShape(12.dp),
                    modifier = Modifier.weight(1f),
                ) {
                    Icon(Icons.Default.AutoAwesome, contentDescription = null, modifier = Modifier.size(16.dp))
                    Spacer(Modifier.width(4.dp))
                    Text("Auto-plan")
                }
            }
        }
        if (isPlanning) {
            Row(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Text(
                    text = "Coordinator is drafting tasks…",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.weight(1f),
                )
                OutlinedButton(onClick = onCancel, shape = RoundedCornerShape(12.dp)) {
                    Text("Cancel plan")
                }
            }
        }

        if (project.finalResult.isNotBlank()) {
            SectionCard(
                title = "Final result (integrator)",
                trailing = {
                    IconButton(onClick = { showFinal = !showFinal }, modifier = Modifier.size(32.dp)) {
                        Icon(
                            if (showFinal) Icons.Default.ExpandLess else Icons.Default.ExpandMore,
                            contentDescription = if (showFinal) "Collapse" else "Expand",
                            modifier = Modifier.size(18.dp),
                        )
                    }
                },
            ) {
                if (showFinal) {
                    SelectionContainer {
                        Text(
                            text = project.finalResult,
                            style = MaterialTheme.typography.bodySmall,
                        )
                    }
                }
            }
        }

        // Team
        SectionCard(
            title = "Team",
            trailing = {
                if (draft == null) {
                    OutlinedButton(
                        onClick = { draft = project },
                        enabled = !isBusy,
                        shape = RoundedCornerShape(10.dp),
                    ) {
                        Icon(Icons.Default.Edit, contentDescription = null, modifier = Modifier.size(14.dp))
                        Spacer(Modifier.width(4.dp))
                        Text("Edit")
                    }
                }
            },
        ) {
            if (draft == null) {
                if (project.members.isEmpty()) {
                    Text(
                        text = "No members yet. Tap Edit to pick accounts, roles, and responsibilities.",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                project.members.forEach { member ->
                    val account = accounts.firstOrNull { it.id == member.accountId }
                    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(
                                text = member.alias,
                                style = MaterialTheme.typography.bodyMedium,
                                fontWeight = FontWeight.SemiBold,
                                modifier = Modifier.weight(1f),
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            Text(
                                text = member.role.replaceFirstChar { it.uppercase() },
                                style = MaterialTheme.typography.labelSmall,
                                fontWeight = FontWeight.SemiBold,
                                color = MaterialTheme.colorScheme.primary,
                            )
                        }
                        val sub = listOfNotNull(
                            member.responsibility.takeIf { it.isNotBlank() },
                            when {
                                account == null -> "account profile missing"
                                account.authState == "logged_out" -> "signed out"
                                account.botState == "working" -> "working now"
                                else -> null
                            },
                            member.skillIds.size.takeIf { it > 0 }?.let { "$it skill(s)" },
                        ).joinToString(" · ")
                        if (sub.isNotEmpty()) {
                            Text(
                                text = sub,
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    }
                }
            } else {
                ProjectEditor(
                    accounts = accounts,
                    skills = skills,
                    draft = draft!!,
                    onDraftChange = { draft = it },
                    onCancel = { draft = null },
                    onSave = {
                        val edited = draft!!
                        // Merge into the live project so board state, log,
                        // final result, and recorded chat URLs are preserved.
                        val liveChatUrls = project.members.associate { it.accountId to it.chatUrl }
                        onUpdateProject(
                            project.copy(
                                name = edited.name,
                                goal = edited.goal,
                                members = edited.members.map { member ->
                                    member.copy(chatUrl = liveChatUrls[member.accountId] ?: member.chatUrl)
                                },
                                updatedAtMs = System.currentTimeMillis(),
                            )
                        )
                        draft = null
                    },
                )
            }
        }

        // Task board
        SectionCard(
            title = "Task board",
            trailing = {
                OutlinedButton(
                    onClick = { creatingTask = true },
                    enabled = !isBusy && project.members.isNotEmpty(),
                    shape = RoundedCornerShape(10.dp),
                ) {
                    Icon(Icons.Default.Add, contentDescription = null, modifier = Modifier.size(14.dp))
                    Spacer(Modifier.width(4.dp))
                    Text("Task")
                }
            },
        ) {
            if (project.tasks.isEmpty()) {
                Text(
                    text = "No tasks yet. Add tasks manually, or assign a coordinator and " +
                        "use Auto-plan to draft a breakdown for your review.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            project.tasks.forEach { task ->
                TaskCard(
                    project = project,
                    task = task,
                    skills = skills,
                    canEdit = !isBusy,
                    onEdit = { editingTask = task },
                    onRetry = { onRetryTask(task.id) },
                    onReassign = { accountId -> onReassignTask(task.id, accountId) },
                )
            }
        }

        // Activity log
        SectionCard(
            title = "Activity log",
            trailing = {
                IconButton(onClick = { showLog = !showLog }, modifier = Modifier.size(32.dp)) {
                    Icon(
                        if (showLog) Icons.Default.ExpandLess else Icons.Default.ExpandMore,
                        contentDescription = if (showLog) "Collapse log" else "Expand log",
                        modifier = Modifier.size(18.dp),
                    )
                }
            },
        ) {
            if (showLog) {
                if (project.activityLog.isEmpty()) {
                    Text(
                        text = "Nothing yet.",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                } else {
                    project.activityLog.takeLast(60).reversed().forEach { entry ->
                        Text(
                            text = entry,
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            } else {
                Text(
                    text = project.activityLog.lastOrNull() ?: "Nothing yet.",
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }

        OutlinedButton(
            onClick = { confirmDelete = true },
            enabled = !isBusy,
            shape = RoundedCornerShape(12.dp),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Icon(
                Icons.Default.Delete,
                contentDescription = null,
                tint = AtelierDanger,
                modifier = Modifier.size(16.dp),
            )
            Spacer(Modifier.width(6.dp))
            Text("Delete project", color = AtelierDanger)
        }
        Spacer(Modifier.height(16.dp))
    }

    if (confirmRun) {
        AlertDialog(
            onDismissRequest = { confirmRun = false },
            title = { Text("Run \"${project.name.ifBlank { "project" }}\"?") },
            text = {
                Text(
                    "Ready tasks are sent into each member's dedicated project chat " +
                        "(that account's view switches to the project chat) and run in " +
                        "parallel as far as the warm WebView limit allows — one task per " +
                        "account. Members with a different proxy than the active account " +
                        "run one at a time in the foreground. When all worker tasks finish, " +
                        "the integrator receives every output and produces the final result.\n\n" +
                        "Signed-out, quota, approval, and stuck states are reported on the " +
                        "board; nothing is marked done without a captured reply."
                )
            },
            confirmButton = {
                TextButton(onClick = {
                    confirmRun = false
                    onRun()
                }) { Text("Run") }
            },
            dismissButton = {
                TextButton(onClick = { confirmRun = false }) { Text("Cancel") }
            },
        )
    }
    if (confirmPlan) {
        AlertDialog(
            onDismissRequest = { confirmPlan = false },
            title = { Text("Replace tasks with an auto-plan draft?") },
            text = {
                Text(
                    "The coordinator will propose a new breakdown. If it succeeds, the " +
                        "current ${project.tasks.size} task(s) are replaced by draft tasks " +
                        "for your review — nothing runs automatically. If planning fails, " +
                        "the current tasks are kept."
                )
            },
            confirmButton = {
                TextButton(onClick = {
                    confirmPlan = false
                    onAutoPlan()
                }) { Text("Auto-plan") }
            },
            dismissButton = {
                TextButton(onClick = { confirmPlan = false }) { Text("Cancel") }
            },
        )
    }
    if (confirmDelete) {
        AlertDialog(
            onDismissRequest = { confirmDelete = false },
            title = { Text("Delete project?") },
            text = {
                Text(
                    "Delete \"${project.name.ifBlank { "Untitled project" }}\" with its task " +
                        "board, results, and activity log? Member accounts and their project " +
                        "chats are not deleted."
                )
            },
            confirmButton = {
                TextButton(onClick = {
                    confirmDelete = false
                    onDeleteProject()
                }) { Text("Delete") }
            },
            dismissButton = {
                TextButton(onClick = { confirmDelete = false }) { Text("Cancel") }
            },
        )
    }
    val taskToEdit = editingTask
    if (creatingTask || taskToEdit != null) {
        TaskEditorDialog(
            project = project,
            skills = skills,
            initial = taskToEdit,
            onDismiss = {
                creatingTask = false
                editingTask = null
            },
            onSave = { saved ->
                val nextTasks = if (project.tasks.any { it.id == saved.id }) {
                    project.tasks.map { if (it.id == saved.id) saved else it }
                } else {
                    project.tasks + saved
                }
                onUpdateProject(
                    project.copy(tasks = nextTasks, updatedAtMs = System.currentTimeMillis())
                )
                creatingTask = false
                editingTask = null
            },
            onDelete = taskToEdit?.let { task ->
                {
                    onUpdateProject(
                        project.copy(
                            tasks = project.tasks
                                .filterNot { it.id == task.id }
                                .map { it.copy(dependsOn = it.dependsOn.filterNot { dep -> dep == task.id }) },
                            updatedAtMs = System.currentTimeMillis(),
                        )
                    )
                    editingTask = null
                }
            },
        )
    }
}

@Composable
private fun SectionCard(
    title: String,
    trailing: @Composable () -> Unit = {},
    content: @Composable () -> Unit,
) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(14.dp))
            .background(MaterialTheme.colorScheme.surface)
            .border(1.dp, MaterialTheme.colorScheme.outline, RoundedCornerShape(14.dp))
            .padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                text = title,
                style = MaterialTheme.typography.titleSmall,
                fontWeight = FontWeight.Bold,
                modifier = Modifier.weight(1f),
            )
            trailing()
        }
        content()
    }
}

@Composable
private fun TaskCard(
    project: NetworkProject,
    task: NetworkTask,
    skills: List<SkillRecord>,
    canEdit: Boolean,
    onEdit: () -> Unit,
    onRetry: () -> Unit,
    onReassign: (String) -> Unit,
) {
    var showResult by remember(task.id) { mutableStateOf(false) }
    var reassignExpanded by remember(task.id) { mutableStateOf(false) }
    val assignee = project.memberByAccount(task.assigneeAccountId)
    val depTitles = task.dependsOn.mapNotNull { depId ->
        project.tasks.firstOrNull { it.id == depId }?.title
    }
    val skillNames = task.skillIds.mapNotNull { id -> skills.firstOrNull { it.id == id }?.name }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .background(MaterialTheme.colorScheme.background)
            .border(1.dp, MaterialTheme.colorScheme.outline, RoundedCornerShape(12.dp))
            .padding(12.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                text = task.title.ifBlank { "Untitled task" } +
                    if (task.integration) " (integration)" else "",
                style = MaterialTheme.typography.bodyMedium,
                fontWeight = FontWeight.SemiBold,
                modifier = Modifier.weight(1f),
            )
            StatusChip(task.status)
        }
        val meta = listOfNotNull(
            assignee?.let { "Assignee: ${it.alias} (${it.role})" } ?: "Assignee missing",
            depTitles.takeIf { it.isNotEmpty() }?.let { "Depends on: ${it.joinToString(", ")}" },
            skillNames.takeIf { it.isNotEmpty() }?.let { "Skills: ${it.joinToString(", ")}" },
            task.attempts.takeIf { it > 1 }?.let { "Attempts: $it" },
        ).joinToString(" · ")
        Text(
            text = meta,
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        if (task.instructions.isNotBlank()) {
            Text(
                text = task.instructions,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 3,
                overflow = TextOverflow.Ellipsis,
            )
        }
        if (task.error.isNotBlank() &&
            (task.status == NETWORK_TASK_FAILED || task.status == NETWORK_TASK_BLOCKED)
        ) {
            Text(
                text = task.error,
                style = MaterialTheme.typography.bodySmall,
                color = if (task.status == NETWORK_TASK_FAILED) AtelierDanger else AtelierWarn,
            )
        }
        if (task.result.isNotBlank()) {
            TextButton(onClick = { showResult = !showResult }) {
                Text(if (showResult) "Hide result" else "Show result (${task.result.length} chars)")
            }
            if (showResult) {
                SelectionContainer {
                    Text(
                        text = task.result,
                        style = MaterialTheme.typography.bodySmall,
                        modifier = Modifier
                            .heightIn(max = 320.dp)
                            .verticalScroll(rememberScrollState()),
                    )
                }
            }
        }
        Row(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (task.status == NETWORK_TASK_FAILED || task.status == NETWORK_TASK_BLOCKED) {
                OutlinedButton(onClick = onRetry, shape = RoundedCornerShape(10.dp)) {
                    Icon(Icons.Default.Refresh, contentDescription = null, modifier = Modifier.size(14.dp))
                    Spacer(Modifier.width(4.dp))
                    Text("Retry")
                }
            }
            if (task.status != NETWORK_TASK_RUNNING && task.status != NETWORK_TASK_DONE) {
                Box {
                    OutlinedButton(
                        onClick = { reassignExpanded = true },
                        shape = RoundedCornerShape(10.dp),
                    ) {
                        Text("Reassign")
                    }
                    DropdownMenu(
                        expanded = reassignExpanded,
                        onDismissRequest = { reassignExpanded = false },
                    ) {
                        project.members.forEach { member ->
                            DropdownMenuItem(
                                text = { Text("${member.alias} (${member.role})") },
                                onClick = {
                                    reassignExpanded = false
                                    onReassign(member.accountId)
                                },
                            )
                        }
                    }
                }
            }
            if (canEdit && task.status != NETWORK_TASK_RUNNING) {
                OutlinedButton(onClick = onEdit, shape = RoundedCornerShape(10.dp)) {
                    Icon(Icons.Default.Edit, contentDescription = null, modifier = Modifier.size(14.dp))
                    Spacer(Modifier.width(4.dp))
                    Text("Edit")
                }
            }
        }
    }
}

@Composable
private fun ProjectEditor(
    accounts: List<AccountRecord>,
    skills: List<SkillRecord>,
    draft: NetworkProject,
    onDraftChange: (NetworkProject) -> Unit,
    onCancel: () -> Unit,
    onSave: () -> Unit,
) {
    val errors = validateNetworkProject(draft, accounts.map { it.id }.toSet())
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        OutlinedTextField(
            value = draft.name,
            onValueChange = { onDraftChange(draft.copy(name = it)) },
            label = { Text("Project name") },
            singleLine = true,
            shape = RoundedCornerShape(12.dp),
            modifier = Modifier.fillMaxWidth(),
        )
        OutlinedTextField(
            value = draft.goal,
            onValueChange = { onDraftChange(draft.copy(goal = it)) },
            label = { Text("Goal / brief for the whole team") },
            minLines = 3,
            maxLines = 8,
            shape = RoundedCornerShape(12.dp),
            modifier = Modifier.fillMaxWidth(),
        )
        Text(
            text = "Members — exactly one integrator, at most one coordinator. " +
                "The integrator combines everyone's outputs at the end; the coordinator " +
                "can draft the task breakdown with Auto-plan.",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        accounts.forEach { account ->
            val member = draft.memberByAccount(account.id)
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(12.dp))
                    .background(MaterialTheme.colorScheme.background)
                    .border(1.dp, MaterialTheme.colorScheme.outline, RoundedCornerShape(12.dp))
                    .padding(horizontal = 8.dp, vertical = 6.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Checkbox(
                        checked = member != null,
                        onCheckedChange = { checked ->
                            val nextMembers = if (checked) {
                                draft.members + NetworkMember(
                                    accountId = account.id,
                                    alias = account.alias,
                                    role = if (draft.integratorMember() == null &&
                                        draft.members.isNotEmpty()
                                    ) {
                                        NETWORK_ROLE_INTEGRATOR
                                    } else {
                                        NETWORK_ROLE_WORKER
                                    },
                                )
                            } else {
                                draft.members.filterNot { it.accountId == account.id }
                            }
                            onDraftChange(draft.copy(members = nextMembers))
                        },
                    )
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = account.alias,
                            style = MaterialTheme.typography.bodyMedium,
                            fontWeight = FontWeight.SemiBold,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        Text(
                            text = when {
                                account.authState == "logged_out" -> "Signed out"
                                !account.proxyUrl.isNullOrBlank() -> "Has per-account proxy (foreground dispatch)"
                                else -> account.email ?: "Signed in / unknown"
                            },
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    if (member != null) {
                        RolePicker(
                            role = member.role,
                            onPick = { role ->
                                onDraftChange(
                                    draft.copy(
                                        members = draft.members.map {
                                            if (it.accountId == account.id) it.copy(role = role) else it
                                        }
                                    )
                                )
                            },
                        )
                    }
                }
                if (member != null) {
                    OutlinedTextField(
                        value = member.responsibility,
                        onValueChange = { value ->
                            onDraftChange(
                                draft.copy(
                                    members = draft.members.map {
                                        if (it.accountId == account.id) {
                                            it.copy(responsibility = value)
                                        } else {
                                            it
                                        }
                                    }
                                )
                            )
                        },
                        label = { Text("Responsibility") },
                        singleLine = true,
                        shape = RoundedCornerShape(10.dp),
                        modifier = Modifier.fillMaxWidth(),
                    )
                    SkillPicker(
                        skills = skills,
                        selectedIds = member.skillIds,
                        onChange = { ids ->
                            onDraftChange(
                                draft.copy(
                                    members = draft.members.map {
                                        if (it.accountId == account.id) it.copy(skillIds = ids) else it
                                    }
                                )
                            )
                        },
                    )
                }
            }
        }
        // Members whose account profile was deleted stay visible so the
        // user can remove them instead of silently losing the assignment.
        draft.members.filter { member -> accounts.none { it.id == member.accountId } }
            .forEach { member ->
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        text = "${member.alias} (${member.role}) — account profile missing",
                        style = MaterialTheme.typography.bodySmall,
                        color = AtelierDanger,
                        modifier = Modifier.weight(1f),
                    )
                    TextButton(onClick = {
                        onDraftChange(
                            draft.copy(members = draft.members.filterNot { it.accountId == member.accountId })
                        )
                    }) { Text("Remove") }
                }
            }
        if (errors.isNotEmpty()) {
            errors.forEach { error ->
                Text(
                    text = "• $error",
                    style = MaterialTheme.typography.bodySmall,
                    color = AtelierWarn,
                )
            }
            Text(
                text = "You can save the draft anyway; Run and Auto-plan stay blocked until fixed.",
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        Row(
            horizontalArrangement = Arrangement.spacedBy(10.dp),
            modifier = Modifier.fillMaxWidth(),
        ) {
            OutlinedButton(
                onClick = onCancel,
                shape = RoundedCornerShape(12.dp),
                modifier = Modifier.weight(1f),
            ) { Text("Cancel") }
            Button(
                onClick = onSave,
                shape = RoundedCornerShape(12.dp),
                modifier = Modifier.weight(1.4f),
            ) { Text("Save project") }
        }
    }
}

@Composable
private fun RolePicker(role: String, onPick: (String) -> Unit) {
    var expanded by remember { mutableStateOf(false) }
    Box {
        OutlinedButton(onClick = { expanded = true }, shape = RoundedCornerShape(10.dp)) {
            Text(role.replaceFirstChar { it.uppercase() })
        }
        DropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }) {
            listOf(NETWORK_ROLE_WORKER, NETWORK_ROLE_INTEGRATOR, NETWORK_ROLE_COORDINATOR)
                .forEach { option ->
                    DropdownMenuItem(
                        text = { Text(option.replaceFirstChar { it.uppercase() }) },
                        onClick = {
                            expanded = false
                            onPick(option)
                        },
                    )
                }
        }
    }
}

@Composable
private fun SkillPicker(
    skills: List<SkillRecord>,
    selectedIds: List<String>,
    onChange: (List<String>) -> Unit,
) {
    if (skills.isEmpty()) {
        Text(
            text = "No skills in the library yet (add them from Skills in the main menu).",
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        return
    }
    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text(
            text = "Skills (attached to this member's tasks, max $MAX_SKILL_ATTACH)",
            style = MaterialTheme.typography.labelMedium,
            fontWeight = FontWeight.SemiBold,
        )
        skills.forEach { skill ->
            val checked = skill.id in selectedIds
            Row(
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier
                    .fillMaxWidth()
                    .clickable(enabled = skill.enabled) {
                        onChange(toggleSkillSelection(selectedIds, skill.id))
                    },
            ) {
                Checkbox(
                    checked = checked,
                    enabled = skill.enabled,
                    onCheckedChange = { onChange(toggleSkillSelection(selectedIds, skill.id)) },
                )
                Text(
                    text = if (skill.enabled) skill.name else "${skill.name} (disabled)",
                    style = MaterialTheme.typography.bodySmall,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}

private fun toggleSkillSelection(selectedIds: List<String>, skillId: String): List<String> =
    if (skillId in selectedIds) {
        selectedIds.filterNot { it == skillId }
    } else if (selectedIds.size >= MAX_SKILL_ATTACH) {
        selectedIds
    } else {
        selectedIds + skillId
    }

@Composable
private fun TaskEditorDialog(
    project: NetworkProject,
    skills: List<SkillRecord>,
    initial: NetworkTask?,
    onDismiss: () -> Unit,
    onSave: (NetworkTask) -> Unit,
    onDelete: (() -> Unit)?,
) {
    var title by remember(initial?.id) { mutableStateOf(initial?.title ?: "") }
    var instructions by remember(initial?.id) { mutableStateOf(initial?.instructions ?: "") }
    var assigneeId by remember(initial?.id) {
        mutableStateOf(
            initial?.assigneeAccountId
                ?: project.members.firstOrNull { it.role == NETWORK_ROLE_WORKER }?.accountId
                ?: project.members.firstOrNull()?.accountId
                ?: ""
        )
    }
    var dependsOn by remember(initial?.id) {
        mutableStateOf(initial?.dependsOn ?: emptyList())
    }
    var skillIds by remember(initial?.id) { mutableStateOf(initial?.skillIds ?: emptyList()) }
    var assigneeExpanded by remember { mutableStateOf(false) }
    val assignee = project.memberByAccount(assigneeId)

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(if (initial == null) "New task" else "Edit task") },
        text = {
            Column(
                modifier = Modifier
                    .heightIn(max = 520.dp)
                    .verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                OutlinedTextField(
                    value = title,
                    onValueChange = { title = it },
                    label = { Text("Task title") },
                    singleLine = true,
                    shape = RoundedCornerShape(12.dp),
                    modifier = Modifier.fillMaxWidth(),
                )
                OutlinedTextField(
                    value = instructions,
                    onValueChange = { instructions = it },
                    label = { Text("Instructions") },
                    minLines = 3,
                    maxLines = 8,
                    shape = RoundedCornerShape(12.dp),
                    modifier = Modifier.fillMaxWidth(),
                )
                Text(
                    text = "Assignee",
                    style = MaterialTheme.typography.labelMedium,
                    fontWeight = FontWeight.SemiBold,
                )
                Box {
                    OutlinedButton(
                        onClick = { assigneeExpanded = true },
                        shape = RoundedCornerShape(10.dp),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Text(
                            assignee?.let { "${it.alias} (${it.role})" } ?: "Choose member",
                            modifier = Modifier.weight(1f),
                        )
                    }
                    DropdownMenu(
                        expanded = assigneeExpanded,
                        onDismissRequest = { assigneeExpanded = false },
                    ) {
                        project.members.forEach { member ->
                            DropdownMenuItem(
                                text = { Text("${member.alias} (${member.role})") },
                                onClick = {
                                    assigneeExpanded = false
                                    assigneeId = member.accountId
                                },
                            )
                        }
                    }
                }
                val otherTasks = project.tasks.filter { it.id != initial?.id }
                if (otherTasks.isNotEmpty()) {
                    Text(
                        text = "Depends on (outputs are passed to this task)",
                        style = MaterialTheme.typography.labelMedium,
                        fontWeight = FontWeight.SemiBold,
                    )
                    otherTasks.forEach { other ->
                        val checked = other.id in dependsOn
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable {
                                    dependsOn = if (checked) {
                                        dependsOn.filterNot { it == other.id }
                                    } else {
                                        dependsOn + other.id
                                    }
                                },
                        ) {
                            Checkbox(
                                checked = checked,
                                onCheckedChange = {
                                    dependsOn = if (checked) {
                                        dependsOn.filterNot { dep -> dep == other.id }
                                    } else {
                                        dependsOn + other.id
                                    }
                                },
                            )
                            Text(
                                text = other.title,
                                style = MaterialTheme.typography.bodySmall,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }
                }
                SkillPicker(
                    skills = skills,
                    selectedIds = skillIds,
                    onChange = { skillIds = it },
                )
                if (onDelete != null) {
                    TextButton(onClick = onDelete) {
                        Text("Delete task", color = AtelierDanger)
                    }
                }
            }
        },
        confirmButton = {
            TextButton(
                enabled = title.trim().isNotEmpty() && assigneeId.isNotEmpty(),
                onClick = {
                    onSave(
                        (initial ?: NetworkTask(
                            id = "net-task-${UUID.randomUUID()}",
                            title = "",
                            assigneeAccountId = assigneeId,
                        )).copy(
                            title = title.trim().take(160),
                            instructions = instructions.trim(),
                            assigneeAccountId = assigneeId,
                            dependsOn = dependsOn,
                            skillIds = skillIds,
                        )
                    )
                },
            ) { Text("Save") }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) { Text("Cancel") }
        },
    )
}
