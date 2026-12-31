package org.museswitcher.android.ui

import android.content.Intent
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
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
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import org.museswitcher.android.data.AccountRecord
import org.museswitcher.android.data.NETWORK_TASK_BLOCKED
import org.museswitcher.android.data.NETWORK_TASK_DONE
import org.museswitcher.android.data.NETWORK_TASK_FAILED
import org.museswitcher.android.data.NETWORK_TASK_PENDING
import org.museswitcher.android.data.NETWORK_TASK_RUNNING
import org.museswitcher.android.data.NetworkOpsState
import org.museswitcher.android.data.NetworkOpsStore
import org.museswitcher.android.data.NetworkProject
import org.museswitcher.android.data.OPS_EXPERT_TEMPLATES
import org.museswitcher.android.data.OpsBusiness
import org.museswitcher.android.data.OpsDecision
import org.museswitcher.android.data.OpsExpert
import org.museswitcher.android.data.OpsSchedule
import org.museswitcher.android.data.missingBusinessTeamTemplates
import org.museswitcher.android.data.opsExpertCompletionPercent
import org.museswitcher.android.data.opsExpertCurrentTask
import org.museswitcher.android.data.opsNextRunMs
import org.museswitcher.android.data.opsTaskCompletionPercent
import org.museswitcher.android.data.withOpsAudit
import org.museswitcher.android.ui.theme.AtelierDanger
import org.museswitcher.android.ui.theme.AtelierOnline
import org.museswitcher.android.ui.theme.AtelierWarn
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * Muse Network operations parity for standalone Android: command summary,
 * expert directory (templates + pause), task board counts, decisions,
 * schedules, reports, status, activity and settings (kill switch / autonomy).
 * State is local to this device (SharedPreferences JSON via NetworkOpsStore);
 * task counts are derived live from the on-device Network projects.
 */
@Composable
fun NetworkOpsSection(
    accounts: List<AccountRecord>,
    projects: List<NetworkProject>,
) {
    val context = LocalContext.current
    val store = remember { NetworkOpsStore(context) }
    var state by remember { mutableStateOf(store.load()) }
    var expanded by remember { mutableStateOf(false) }
    var businessFilter by remember { mutableStateOf("") } // "" = all businesses

    fun update(next: NetworkOpsState, audit: String? = null) {
        val withAudit = if (audit.isNullOrBlank()) next else next.withOpsAudit(audit)
        state = withAudit
        store.save(withAudit)
    }

    val experts = state.experts.filter { businessFilter.isBlank() || it.businessId == businessFilter }
    val decisions = state.decisions.filter { businessFilter.isBlank() || it.businessId == businessFilter }
    val schedules = state.schedules.filter { businessFilter.isBlank() || it.businessId == businessFilter }
    val pendingDecisions = decisions.count { it.status == "pending" }
    val dueSchedules = schedules.count {
        it.enabled && it.nextRunMs in 1..System.currentTimeMillis()
    }
    val completion = opsTaskCompletionPercent(projects)
    val allTasks = projects.flatMap { it.tasks }

    OpsCard(title = "Operations") {
        Text(
            text = "${experts.count { !it.paused }}/${experts.size} experts active · " +
                "$pendingDecisions decision(s) pending · $dueSchedules schedule(s) due · " +
                "$completion% tasks complete" +
                if (state.settings.killSwitch) " · KILL SWITCH ON" else "",
            style = MaterialTheme.typography.bodySmall,
            color = if (state.settings.killSwitch) {
                AtelierDanger
            } else {
                MaterialTheme.colorScheme.onSurfaceVariant
            },
        )
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Button(
                onClick = { expanded = !expanded },
                shape = RoundedCornerShape(10.dp),
                modifier = Modifier.weight(1f),
            ) {
                Text(if (expanded) "Hide operations" else "Open operations")
            }
            OutlinedButton(
                onClick = {
                    update(
                        state.copy(
                            settings = state.settings.copy(
                                killSwitch = !state.settings.killSwitch,
                            ),
                        ),
                        if (state.settings.killSwitch) {
                            "Kill switch turned off"
                        } else {
                            "Kill switch turned ON"
                        },
                    )
                },
                shape = RoundedCornerShape(10.dp),
                modifier = Modifier.weight(1f),
            ) {
                Text(if (state.settings.killSwitch) "Resume all" else "Kill switch")
            }
        }
        if (!expanded) return@OpsCard

        BusinessFilterRow(
            state = state,
            filter = businessFilter,
            onFilter = { businessFilter = it },
            onAddBusiness = { name ->
                val business = OpsBusiness(name = name)
                update(
                    state.copy(businesses = state.businesses + business),
                    "Business added: $name",
                )
                businessFilter = business.id
            },
        )

        // Command
        OpsSubTitle("Command")
        Text(
            text = "Health: $completion% task completion · autonomy: " +
                "${state.settings.autonomy.replaceFirstChar { it.uppercase() }} · " +
                "${projects.count { it.status == "running" }} project(s) running · " +
                "${accounts.count { it.botState == "working" }} account(s) working now.",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )

        // Team / experts
        OpsSubTitle("Team — Experts")
        ExpertsBlock(
            state = state,
            experts = experts,
            accounts = accounts,
            projects = projects,
            businessFilter = businessFilter,
            onUpdate = { next, audit -> update(next, audit) },
        )

        // Tasks
        OpsSubTitle("Tasks")
        Text(
            text = "Pending ${allTasks.count { it.status == NETWORK_TASK_PENDING }} · " +
                "Running ${allTasks.count { it.status == NETWORK_TASK_RUNNING }} · " +
                "Done ${allTasks.count { it.status == NETWORK_TASK_DONE }} · " +
                "Failed ${allTasks.count { it.status == NETWORK_TASK_FAILED }} · " +
                "Blocked ${allTasks.count { it.status == NETWORK_TASK_BLOCKED }} " +
                "across ${projects.size} project(s).",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )

        // Decisions
        OpsSubTitle("Decisions")
        DecisionsBlock(
            state = state,
            decisions = decisions,
            businessFilter = businessFilter,
            onUpdate = { next, audit -> update(next, audit) },
        )

        // Schedules
        OpsSubTitle("Schedules")
        SchedulesBlock(
            state = state,
            schedules = schedules,
            businessFilter = businessFilter,
            onUpdate = { next, audit -> update(next, audit) },
        )

        // Reports
        OpsSubTitle("Reports")
        val decided = decisions.filter { it.status != "pending" }
        val approvalPct = if (decided.isEmpty()) {
            0
        } else {
            decided.count { it.status == "approved" } * 100 / decided.size
        }
        Text(
            text = "Task completion $completion% · decision approval $approvalPct% · " +
                "${experts.size} expert(s) · ${schedules.count { it.enabled }} active schedule(s).",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        OutlinedButton(
            onClick = {
                val report = buildOpsReport(state, projects, completion, approvalPct)
                val intent = Intent(Intent.ACTION_SEND).apply {
                    type = "text/plain"
                    putExtra(Intent.EXTRA_SUBJECT, "Muse Network operations report")
                    putExtra(Intent.EXTRA_TEXT, report)
                }
                context.startActivity(Intent.createChooser(intent, "Share operations report"))
                update(state, "Operations report exported")
            },
            shape = RoundedCornerShape(10.dp),
        ) {
            Text("Export report")
        }

        // Status
        OpsSubTitle("Status")
        Text(
            text = "${accounts.count { it.authState != "logged_out" }}/${accounts.size} " +
                "account(s) signed in · kill switch " +
                (if (state.settings.killSwitch) "ON" else "off") +
                " · data stored on this device.",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )

        // Settings
        OpsSubTitle("Settings")
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(modifier = Modifier.weight(1f)) {
                Text("Kill switch", style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold)
                Text(
                    "Pause all operations work until turned off.",
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            Switch(
                checked = state.settings.killSwitch,
                onCheckedChange = { on ->
                    update(
                        state.copy(settings = state.settings.copy(killSwitch = on)),
                        if (on) "Kill switch turned ON" else "Kill switch turned off",
                    )
                },
            )
        }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            listOf("off", "manual", "autopilot").forEach { level ->
                if (state.settings.autonomy == level) {
                    Button(
                        onClick = {},
                        shape = RoundedCornerShape(10.dp),
                        modifier = Modifier.weight(1f),
                    ) {
                        Text(level.replaceFirstChar { it.uppercase() }, maxLines = 1)
                    }
                } else {
                    OutlinedButton(
                        onClick = {
                            update(
                                state.copy(settings = state.settings.copy(autonomy = level)),
                                "Autonomy set to $level",
                            )
                        },
                        shape = RoundedCornerShape(10.dp),
                        modifier = Modifier.weight(1f),
                    ) {
                        Text(level.replaceFirstChar { it.uppercase() }, maxLines = 1)
                    }
                }
            }
        }

        // Activity
        OpsSubTitle("Activity")
        if (state.audit.isEmpty()) {
            Text(
                "No operations activity yet.",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        state.audit.take(20).forEach { entry ->
            Text(
                text = "${formatOpsTime(entry.atMs)} — ${entry.message}",
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

@Composable
private fun BusinessFilterRow(
    state: NetworkOpsState,
    filter: String,
    onFilter: (String) -> Unit,
    onAddBusiness: (String) -> Unit,
) {
    var menuOpen by remember { mutableStateOf(false) }
    var adding by remember { mutableStateOf(false) }
    var newName by remember { mutableStateOf("") }
    val label = state.businesses.firstOrNull { it.id == filter }?.name ?: "All businesses"
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(modifier = Modifier.weight(1f)) {
            OutlinedButton(
                onClick = { menuOpen = true },
                shape = RoundedCornerShape(10.dp),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Text("Business: $label", maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            DropdownMenu(expanded = menuOpen, onDismissRequest = { menuOpen = false }) {
                DropdownMenuItem(
                    text = { Text("All businesses") },
                    onClick = { onFilter(""); menuOpen = false },
                )
                state.businesses.forEach { business ->
                    DropdownMenuItem(
                        text = { Text(business.name) },
                        onClick = { onFilter(business.id); menuOpen = false },
                    )
                }
            }
        }
        OutlinedButton(onClick = { adding = true }, shape = RoundedCornerShape(10.dp)) {
            Text("+ Business")
        }
    }
    if (adding) {
        AlertDialog(
            onDismissRequest = { adding = false },
            title = { Text("Add business") },
            text = {
                OutlinedTextField(
                    value = newName,
                    onValueChange = { newName = it },
                    label = { Text("Business name") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        if (newName.isNotBlank()) onAddBusiness(newName.trim())
                        newName = ""
                        adding = false
                    },
                ) { Text("Add") }
            },
            dismissButton = {
                TextButton(onClick = { adding = false }) { Text("Cancel") }
            },
        )
    }
}

@Composable
private fun ExpertsBlock(
    state: NetworkOpsState,
    experts: List<OpsExpert>,
    accounts: List<AccountRecord>,
    projects: List<NetworkProject>,
    businessFilter: String,
    onUpdate: (NetworkOpsState, String?) -> Unit,
) {
    var editing by remember { mutableStateOf<OpsExpert?>(null) }
    var creating by remember { mutableStateOf<OpsExpert?>(null) }

    OutlinedButton(
        onClick = {
            val missing = missingBusinessTeamTemplates(state.experts)
            if (missing.isNotEmpty()) {
                val businessId = businessFilter.ifBlank {
                    state.businesses.firstOrNull()?.id ?: ""
                }
                val created = missing.mapIndexed { index, template ->
                    OpsExpert(
                        name = template.name,
                        role = template.role,
                        responsibility = template.responsibility,
                        businessId = businessId,
                        accountId = if (accounts.isEmpty()) "" else accounts[index % accounts.size].id,
                        templateId = template.id,
                    )
                }
                onUpdate(
                    state.copy(experts = state.experts + created),
                    "15-expert team created: ${created.size} expert(s) added",
                )
            }
        },
        shape = RoundedCornerShape(10.dp),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Text("Create 15-expert team")
    }
    Text(
        "Sales & Offer · PA · POS · SEO · Ads · Tracking · Daily Audit · Customer Care · HR · " +
            "Shopify Store · Creative · UI/UX · Automation · Website & Hosting · CRO",
        style = MaterialTheme.typography.labelSmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
    Text(
        "Add from template:",
        style = MaterialTheme.typography.labelSmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
    OPS_EXPERT_TEMPLATES.chunked(2).forEach { pair ->
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            pair.forEach { template ->
                OutlinedButton(
                    onClick = {
                        val expert = OpsExpert(
                            name = template.name,
                            role = template.role,
                            responsibility = template.responsibility,
                            businessId = businessFilter.ifBlank {
                                state.businesses.firstOrNull()?.id ?: ""
                            },
                            templateId = template.id,
                        )
                        onUpdate(
                            state.copy(experts = state.experts + expert),
                            "Expert added: ${template.name}",
                        )
                    },
                    shape = RoundedCornerShape(10.dp),
                    modifier = Modifier.weight(1f),
                ) {
                    Text("+ ${template.role}", maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
            if (pair.size == 1) Spacer(Modifier.weight(1f))
        }
    }
    OutlinedButton(
        onClick = {
            creating = OpsExpert(
                businessId = businessFilter.ifBlank { state.businesses.firstOrNull()?.id ?: "" },
            )
        },
        shape = RoundedCornerShape(10.dp),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Text("+ Custom expert")
    }
    if (experts.isEmpty()) {
        Text(
            "No experts yet for this business filter.",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
    experts.forEach { expert ->
        val account = accounts.firstOrNull { it.id == expert.accountId }
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(12.dp))
                .background(MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.45f))
                .padding(12.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        expert.name.ifBlank { "Unnamed expert" },
                        style = MaterialTheme.typography.bodyMedium,
                        fontWeight = FontWeight.SemiBold,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Text(
                        listOfNotNull(
                            expert.role.takeIf { it.isNotBlank() },
                            account?.alias?.let { "account: $it" } ?: "no account assigned",
                            opsExpertCompletionPercent(expert, projects)
                                ?.let { "Recorded tasks completed $it%" }
                                ?: "No work record",
                            if (expert.paused) "paused" else null,
                        ).joinToString(" · "),
                        style = MaterialTheme.typography.labelSmall,
                        color = if (expert.paused) {
                            AtelierWarn
                        } else {
                            MaterialTheme.colorScheme.onSurfaceVariant
                        },
                    )
                }
                Switch(
                    checked = !expert.paused,
                    onCheckedChange = { active ->
                        onUpdate(
                            state.copy(
                                experts = state.experts.map {
                                    if (it.id == expert.id) it.copy(paused = !active) else it
                                },
                            ),
                            if (active) "Expert resumed: ${expert.name}" else "Expert paused: ${expert.name}",
                        )
                    },
                )
            }
            val currentTask = opsExpertCurrentTask(expert, projects)
            Text(
                text = "Current task: " + (currentTask?.let { "${it.title} (${it.status})" }
                    ?: "No pending task on record"),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            if (expert.responsibility.isNotBlank()) {
                Text(
                    expert.responsibility,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedButton(
                    onClick = { editing = expert },
                    shape = RoundedCornerShape(10.dp),
                    modifier = Modifier.weight(1f),
                ) { Text("Edit") }
                OutlinedButton(
                    onClick = {
                        if (accounts.isEmpty()) return@OutlinedButton
                        val idx = accounts.indexOfFirst { it.id == expert.accountId }
                        val next = accounts[(idx + 1) % accounts.size]
                        onUpdate(
                            state.copy(
                                experts = state.experts.map {
                                    if (it.id == expert.id) it.copy(accountId = next.id) else it
                                },
                            ),
                            "Expert ${expert.name} assigned to ${next.alias}",
                        )
                    },
                    shape = RoundedCornerShape(10.dp),
                    modifier = Modifier.weight(1f),
                ) { Text("Assign account", maxLines = 1) }
                OutlinedButton(
                    onClick = {
                        onUpdate(
                            state.copy(experts = state.experts.filter { it.id != expert.id }),
                            "Expert removed: ${expert.name}",
                        )
                    },
                    shape = RoundedCornerShape(10.dp),
                    modifier = Modifier.weight(1f),
                ) { Text("Delete") }
            }
        }
    }

val draft = editing ?: creating
    if (draft != null) {
        ExpertEditorDialog(
            initial = draft,
            isNew = creating != null,
            onDismiss = { editing = null; creating = null },
            onSave = { saved ->
                val exists = state.experts.any { it.id == saved.id }
                onUpdate(
                    state.copy(
                        experts = if (exists) {
                            state.experts.map { if (it.id == saved.id) saved else it }
                        } else {
                            state.experts + saved
                        },
                    ),
                    if (exists) "Expert updated: ${saved.name}" else "Expert added: ${saved.name}",
                )
                editing = null
                creating = null
            },
        )
    }
}

@Composable
private fun ExpertEditorDialog(
    initial: OpsExpert,
    isNew: Boolean,
    onDismiss: () -> Unit,
    onSave: (OpsExpert) -> Unit,
) {
    var name by remember(initial.id) { mutableStateOf(initial.name) }
    var role by remember(initial.id) { mutableStateOf(initial.role) }
    var responsibility by remember(initial.id) { mutableStateOf(initial.responsibility) }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(if (isNew) "Add expert" else "Edit expert") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                OutlinedTextField(
                    value = name, onValueChange = { name = it },
                    label = { Text("Name") }, singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                OutlinedTextField(
                    value = role, onValueChange = { role = it },
                    label = { Text("Role") }, singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                OutlinedTextField(
                    value = responsibility, onValueChange = { responsibility = it },
                    label = { Text("Responsibility") },
                    modifier = Modifier.fillMaxWidth(),
                )
            }
        },
        confirmButton = {
            TextButton(
                onClick = {
                    if (name.isNotBlank()) {
                        onSave(
                            initial.copy(
                                name = name.trim(),
                                role = role.trim(),
                                responsibility = responsibility.trim(),
                            ),
                        )
                    }
                },
            ) { Text("Save") }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } },
    )
}

@Composable
private fun DecisionsBlock(
    state: NetworkOpsState,
    decisions: List<OpsDecision>,
    businessFilter: String,
    onUpdate: (NetworkOpsState, String?) -> Unit,
) {
    var adding by remember { mutableStateOf(false) }
    var title by remember { mutableStateOf("") }
    var detail by remember { mutableStateOf("") }
    OutlinedButton(
        onClick = { adding = true },
        shape = RoundedCornerShape(10.dp),
        modifier = Modifier.fillMaxWidth(),
    ) { Text("+ New decision") }
    if (decisions.isEmpty()) {
        Text(
            "No decisions recorded for this business filter.",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
    decisions.sortedByDescending { it.createdAtMs }.take(20).forEach { decision ->
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(12.dp))
                .background(MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.45f))
                .padding(12.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    decision.title,
                    style = MaterialTheme.typography.bodyMedium,
                    fontWeight = FontWeight.SemiBold,
                    modifier = Modifier.weight(1f),
                )
                Text(
                    decision.status.replaceFirstChar { it.uppercase() },
                    style = MaterialTheme.typography.labelSmall,
                    fontWeight = FontWeight.SemiBold,
                    color = when (decision.status) {
                        "approved" -> AtelierOnline
                        "rejected" -> AtelierDanger
                        else -> AtelierWarn
                    },
                )
            }
            if (decision.detail.isNotBlank()) {
                Text(
                    decision.detail,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            if (decision.status == "pending") {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(
                        onClick = {
                            onUpdate(
                                state.copy(
                                    decisions = state.decisions.map {
                                        if (it.id == decision.id) {
                                            it.copy(
                                                status = "approved",
                                                decidedAtMs = System.currentTimeMillis(),
                                            )
                                        } else {
                                            it
                                        }
                                    },
                                ),
                                "Decision approved: ${decision.title}",
                            )
                        },
                        shape = RoundedCornerShape(10.dp),
                        modifier = Modifier.weight(1f),
                    ) { Text("Approve") }
                    OutlinedButton(
                        onClick = {
                            onUpdate(
                                state.copy(
                                    decisions = state.decisions.map {
                                        if (it.id == decision.id) {
                                            it.copy(
                                                status = "rejected",
                                                decidedAtMs = System.currentTimeMillis(),
                                            )
                                        } else {
                                            it
                                        }
                                    },
                                ),
                                "Decision rejected: ${decision.title}",
                            )
                        },
                        shape = RoundedCornerShape(10.dp),
                        modifier = Modifier.weight(1f),
                    ) { Text("Reject") }
                }
            }
        }
    }
    if (adding) {
        AlertDialog(
            onDismissRequest = { adding = false },
            title = { Text("New decision") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    OutlinedTextField(
                        value = title, onValueChange = { title = it },
                        label = { Text("Decision title") }, singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                    )
                    OutlinedTextField(
                        value = detail, onValueChange = { detail = it },
                        label = { Text("Detail (optional)") },
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        if (title.isNotBlank()) {
                            val decision = OpsDecision(
                                title = title.trim(),
                                detail = detail.trim(),
                                businessId = businessFilter.ifBlank {
                                    state.businesses.firstOrNull()?.id ?: ""
                                },
                            )
                            onUpdate(
                                state.copy(decisions = state.decisions + decision),
                                "Decision requested: ${decision.title}",
                            )
                        }
                        title = ""
                        detail = ""
                        adding = false
                    },
                ) { Text("Add") }
            },
            dismissButton = { TextButton(onClick = { adding = false }) { Text("Cancel") } },
        )
    }
}

@Composable
private fun SchedulesBlock(
    state: NetworkOpsState,
    schedules: List<OpsSchedule>,
    businessFilter: String,
    onUpdate: (NetworkOpsState, String?) -> Unit,
) {
    var adding by remember { mutableStateOf(false) }
    var title by remember { mutableStateOf("") }
    var cadence by remember { mutableStateOf("weekly") }
    OutlinedButton(
        onClick = { adding = true },
        shape = RoundedCornerShape(10.dp),
        modifier = Modifier.fillMaxWidth(),
    ) { Text("+ New schedule") }
    if (schedules.isEmpty()) {
        Text(
            "No schedules for this business filter.",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
    schedules.sortedBy { it.nextRunMs }.forEach { schedule ->
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(12.dp))
                .background(MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.45f))
                .padding(horizontal = 12.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    schedule.title,
                    style = MaterialTheme.typography.bodyMedium,
                    fontWeight = FontWeight.SemiBold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    "${schedule.cadence.replaceFirstChar { it.uppercase() }} · next " +
                        formatOpsTime(schedule.nextRunMs) +
                        if (schedule.enabled && schedule.nextRunMs in 1..System.currentTimeMillis()) {
                            " · DUE"
                        } else {
                            ""
                        },
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            Switch(
                checked = schedule.enabled,
                onCheckedChange = { enabled ->
                    onUpdate(
                        state.copy(
                            schedules = state.schedules.map {
                                if (it.id == schedule.id) {
                                    it.copy(
                                        enabled = enabled,
                                        nextRunMs = if (enabled) {
                                            opsNextRunMs(it.cadence)
                                        } else {
                                            it.nextRunMs
                                        },
                                    )
                                } else {
                                    it
                                }
                            },
                        ),
                        if (enabled) {
                            "Schedule enabled: ${schedule.title}"
                        } else {
                            "Schedule paused: ${schedule.title}"
                        },
                    )
                },
            )
            Spacer(Modifier.width(4.dp))
            TextButton(
                onClick = {
                    onUpdate(
                        state.copy(schedules = state.schedules.filter { it.id != schedule.id }),
                        "Schedule deleted: ${schedule.title}",
                    )
                },
            ) { Text("Delete") }
        }
    }
    if (adding) {
        AlertDialog(
            onDismissRequest = { adding = false },
            title = { Text("New schedule") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    OutlinedTextField(
                        value = title, onValueChange = { title = it },
                        label = { Text("Schedule title") }, singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                    )
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        listOf("daily", "weekly", "once").forEach { option ->
                            if (cadence == option) {
                                Button(
                                    onClick = {},
                                    shape = RoundedCornerShape(10.dp),
                                    modifier = Modifier.weight(1f),
                                ) { Text(option.replaceFirstChar { it.uppercase() }, maxLines = 1) }
                            } else {
                                OutlinedButton(
                                    onClick = { cadence = option },
                                    shape = RoundedCornerShape(10.dp),
                                    modifier = Modifier.weight(1f),
                                ) { Text(option.replaceFirstChar { it.uppercase() }, maxLines = 1) }
                            }
                        }
                    }
                }
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        if (title.isNotBlank()) {
                            val schedule = OpsSchedule(
                                title = title.trim(),
                                cadence = cadence,
                                businessId = businessFilter.ifBlank {
                                    state.businesses.firstOrNull()?.id ?: ""
                                },
                                nextRunMs = opsNextRunMs(cadence),
                            )
                            onUpdate(
                                state.copy(schedules = state.schedules + schedule),
                                "Schedule added: ${schedule.title} (${schedule.cadence})",
                            )
                        }
                        title = ""
                        adding = false
                    },
                ) { Text("Add") }
            },
            dismissButton = { TextButton(onClick = { adding = false }) { Text("Cancel") } },
        )
    }
}

@Composable
private fun OpsCard(
    title: String,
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
        Text(
            title,
            style = MaterialTheme.typography.titleSmall,
            fontWeight = FontWeight.Bold,
        )
        content()
    }
}

@Composable
private fun OpsSubTitle(text: String) {
    Spacer(Modifier.height(2.dp))
    Text(
        text,
        style = MaterialTheme.typography.titleSmall,
        fontWeight = FontWeight.Bold,
        color = MaterialTheme.colorScheme.primary,
    )
}

private fun formatOpsTime(ms: Long): String {
    if (ms <= 0L) return "not set"
    return try {
        SimpleDateFormat("MMM d, HH:mm", Locale.US).format(Date(ms))
    } catch (_: Exception) {
        ms.toString()
    }
}

private fun buildOpsReport(
    state: NetworkOpsState,
    projects: List<NetworkProject>,
    completion: Int,
    approvalPct: Int,
): String {
    val tasks = projects.flatMap { it.tasks }
    return buildString {
        appendLine("Muse Network operations report")
        appendLine("Generated: ${formatOpsTime(System.currentTimeMillis())}")
        appendLine("Businesses: ${state.businesses.joinToString { it.name }}")
        appendLine(
            "Experts: ${state.experts.size} " +
                "(${state.experts.count { !it.paused }} active, " +
                "${state.experts.count { it.paused }} paused)",
        )
        state.experts.forEach { expert ->
            appendLine(
                "- ${expert.name} (${expert.role})" +
                    if (expert.paused) " [paused]" else "",
            )
        }
        appendLine(
            "Tasks: ${tasks.count { it.status == NETWORK_TASK_DONE }}/${tasks.size} done " +
                "($completion%) · running ${tasks.count { it.status == NETWORK_TASK_RUNNING }} · " +
                "failed ${tasks.count { it.status == NETWORK_TASK_FAILED }} · " +
                "blocked ${tasks.count { it.status == NETWORK_TASK_BLOCKED }}",
        )
        appendLine(
            "Decisions: ${state.decisions.count { it.status == "pending" }} pending · " +
                "${state.decisions.count { it.status == "approved" }} approved · " +
                "${state.decisions.count { it.status == "rejected" }} rejected " +
                "(approval $approvalPct%)",
        )
        appendLine(
            "Schedules: ${state.schedules.count { it.enabled }} active of ${state.schedules.size}",
        )
        state.schedules.forEach { schedule ->
            appendLine(
                "- ${schedule.title} (${schedule.cadence}), next ${formatOpsTime(schedule.nextRunMs)}" +
                    if (schedule.enabled) "" else " [paused]",
            )
        }
        appendLine(
            "Settings: kill switch ${if (state.settings.killSwitch) "ON" else "off"}, " +
                "autonomy ${state.settings.autonomy}",
        )
    }.trim()
}
