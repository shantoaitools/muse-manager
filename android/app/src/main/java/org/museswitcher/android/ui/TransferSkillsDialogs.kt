package org.museswitcher.android.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.filled.FileDownload
import androidx.compose.material.icons.filled.FileUpload
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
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
import org.museswitcher.android.data.SkillRecord
import org.museswitcher.android.data.filterSkillsForAttach
import org.museswitcher.android.data.isSkillAttachSelectable
import org.museswitcher.android.data.slugifySkillName
import org.museswitcher.android.data.toggleSkillAttachSelection
import org.museswitcher.android.ui.theme.AtelierDanger
import java.util.UUID

/**
 * Target-account picker for Chat Transfer. [targets] are the other
 * signed-in (or unknown-state) profiles; the current account and known
 * signed-out accounts are already filtered out by the caller.
 */
@Composable
fun TransferTargetPickerDialog(
    sourceAlias: String,
    targets: List<AccountRecord>,
    onDismiss: () -> Unit,
    onPick: (AccountRecord) -> Unit,
) {
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = MaterialTheme.colorScheme.surface,
        shape = RoundedCornerShape(20.dp),
        title = { Text("Transfer Chat", fontWeight = FontWeight.Bold) },
        text = {
            Column(
                modifier = Modifier
                    .heightIn(max = 440.dp)
                    .verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(
                    "Move only this chat from \"$sourceAlias\" to another account. " +
                        "Muse will first create a complete export file of this chat; " +
                        "the account switches only after that file is downloaded, " +
                        "then it is imported into a new chat in the target account.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                if (targets.isEmpty()) {
                    Text(
                        "No other signed-in account is available. Add or sign in to " +
                            "another account first, then retry the transfer.",
                        style = MaterialTheme.typography.bodyMedium,
                    )
                } else {
                    Text(
                        "Choose the target account:",
                        style = MaterialTheme.typography.labelLarge,
                        fontWeight = FontWeight.SemiBold,
                    )
                    targets.forEach { target ->
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(12.dp))
                                .background(MaterialTheme.colorScheme.background)
                                .border(1.dp, MaterialTheme.colorScheme.outline, RoundedCornerShape(12.dp))
                                .clickable { onPick(target) }
                                .padding(horizontal = 12.dp, vertical = 10.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    text = target.alias,
                                    style = MaterialTheme.typography.bodyMedium,
                                    fontWeight = FontWeight.SemiBold,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                val sub = target.email?.takeIf { it.isNotBlank() }
                                    ?: if (target.authState == "unknown") {
                                        "Sign-in state unknown"
                                    } else {
                                        "Signed in"
                                    }
                                Text(
                                    text = sub,
                                    style = MaterialTheme.typography.labelSmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                        }
                    }
                }
            }
        },
        confirmButton = {},
        dismissButton = {
            TextButton(onClick = onDismiss) { Text("Cancel") }
        },
    )
}

/**
 * Skill Library sheet: import SKILL.md files, search, multi-select up to
 * [MAX_SKILL_ATTACH] enabled skills, and attach them to the current chat.
 * Edit/delete/export are per-skill row actions.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SkillsSheet(
    skills: List<SkillRecord>,
    onDismiss: () -> Unit,
    onAttach: (List<String>) -> Unit,
    onImport: () -> Unit,
    onSaveSkill: (SkillRecord) -> Unit,
    onDeleteSkill: (SkillRecord) -> Unit,
    onExportSkill: (SkillRecord) -> Unit,
) {
    var query by remember { mutableStateOf("") }
    var selectedIds by remember { mutableStateOf<List<String>>(emptyList()) }
    var editing by remember { mutableStateOf<SkillRecord?>(null) }
    var creating by remember { mutableStateOf(false) }
    var limitNotice by remember { mutableStateOf(false) }
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    val visible = filterSkillsForAttach(skills, query)

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
        containerColor = MaterialTheme.colorScheme.surface,
        shape = RoundedCornerShape(topStart = 22.dp, topEnd = 22.dp),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 18.dp, vertical = 4.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = "Skills",
                        style = MaterialTheme.typography.titleMedium,
                        fontWeight = FontWeight.Bold,
                    )
                    Text(
                        text = "Stored on this device, shared across accounts, synced via backup",
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                OutlinedButton(
                    onClick = onImport,
                    shape = RoundedCornerShape(10.dp),
                ) {
                    Icon(Icons.Default.FileUpload, contentDescription = null, modifier = Modifier.size(16.dp))
                    Spacer(Modifier.width(4.dp))
                    Text("Import")
                }
                Spacer(Modifier.width(6.dp))
                OutlinedButton(
                    onClick = {
                        creating = !creating
                        editing = null
                    },
                    shape = RoundedCornerShape(10.dp),
                ) {
                    Icon(Icons.Default.Add, contentDescription = null, modifier = Modifier.size(16.dp))
                    Spacer(Modifier.width(4.dp))
                    Text(if (creating) "Close" else "New")
                }
            }

            if (creating || editing != null) {
                SkillEditorForm(
                    initial = editing,
                    onCancel = {
                        creating = false
                        editing = null
                    },
                    onSave = { saved ->
                        onSaveSkill(saved)
                        creating = false
                        editing = null
                    },
                )
            }

            OutlinedTextField(
                value = query,
                onValueChange = { query = it },
                label = { Text("Search skills") },
                singleLine = true,
                shape = RoundedCornerShape(12.dp),
                modifier = Modifier.fillMaxWidth(),
            )

            if (limitNotice) {
                Text(
                    text = "Attach at most $MAX_SKILL_ATTACH skills at a time.",
                    style = MaterialTheme.typography.labelMedium,
                    color = AtelierDanger,
                )
            }

            if (skills.isEmpty()) {
                Text(
                    text = "No skills yet. Import a SKILL.md file or tap New to create one.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(vertical = 12.dp),
                )
            } else if (visible.isEmpty()) {
                Text(
                    text = "No skills match \"$query\".",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(vertical = 12.dp),
                )
            } else {
                LazyColumn(
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                    modifier = Modifier.heightIn(max = 380.dp),
                ) {
                    items(visible, key = { it.id }) { skill ->
                        val selectable = isSkillAttachSelectable(skill)
                        val checked = skill.id in selectedIds
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(12.dp))
                                .background(MaterialTheme.colorScheme.background)
                                .border(1.dp, MaterialTheme.colorScheme.outline, RoundedCornerShape(12.dp))
                                .clickable(enabled = selectable) {
                                    val next = toggleSkillAttachSelection(selectedIds, skill)
                                    limitNotice = !checked && next == selectedIds
                                    selectedIds = next
                                }
                                .padding(horizontal = 6.dp, vertical = 6.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Checkbox(
                                checked = checked,
                                enabled = selectable,
                                onCheckedChange = {
                                    val next = toggleSkillAttachSelection(selectedIds, skill)
                                    limitNotice = !checked && next == selectedIds
                                    selectedIds = next
                                },
                            )
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    text = if (skill.enabled) skill.name else "${skill.name} (disabled)",
                                    style = MaterialTheme.typography.bodyMedium,
                                    fontWeight = FontWeight.SemiBold,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                val sub = listOf(skill.category, skill.description)
                                    .filter { it.isNotBlank() }
                                    .joinToString(" · ")
                                if (sub.isNotEmpty()) {
                                    Text(
                                        text = sub,
                                        style = MaterialTheme.typography.labelSmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        maxLines = 2,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                            }
                            IconButton(
                                onClick = {
                                    editing = skill
                                    creating = false
                                },
                                modifier = Modifier.size(32.dp),
                            ) {
                                Icon(
                                    Icons.Default.Edit,
                                    contentDescription = "Edit skill",
                                    modifier = Modifier.size(16.dp),
                                )
                            }
                            IconButton(
                                onClick = { onExportSkill(skill) },
                                modifier = Modifier.size(32.dp),
                            ) {
                                Icon(
                                    Icons.Default.FileDownload,
                                    contentDescription = "Export skill",
                                    modifier = Modifier.size(16.dp),
                                )
                            }
                            IconButton(
                                onClick = {
                                    selectedIds = selectedIds.filterNot { it == skill.id }
                                    onDeleteSkill(skill)
                                },
                                modifier = Modifier.size(32.dp),
                            ) {
                                Icon(
                                    Icons.Default.Delete,
                                    contentDescription = "Delete skill",
                                    tint = AtelierDanger,
                                    modifier = Modifier.size(16.dp),
                                )
                            }
                        }
                    }
                }
            }

            Button(
                enabled = selectedIds.isNotEmpty(),
                onClick = { onAttach(selectedIds) },
                shape = RoundedCornerShape(12.dp),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Text(
                    if (selectedIds.isEmpty()) {
                        "Select skills to attach"
                    } else {
                        "Attach ${selectedIds.size} skill(s) to current chat"
                    }
                )
            }
            Spacer(Modifier.height(14.dp))
        }
    }
}

@Composable
private fun SkillEditorForm(
    initial: SkillRecord?,
    onCancel: () -> Unit,
    onSave: (SkillRecord) -> Unit,
) {
    var name by remember(initial) { mutableStateOf(initial?.name ?: "") }
    var description by remember(initial) { mutableStateOf(initial?.description ?: "") }
    var category by remember(initial) { mutableStateOf(initial?.category ?: "Custom") }
    var content by remember(initial) { mutableStateOf(initial?.content ?: "") }
    var enabled by remember(initial) { mutableStateOf(initial?.enabled ?: true) }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(max = 420.dp)
            .verticalScroll(rememberScrollState())
            .clip(RoundedCornerShape(12.dp))
            .background(MaterialTheme.colorScheme.surfaceVariant)
            .padding(12.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Text(
            text = if (initial == null) "New Skill" else "Edit Skill",
            style = MaterialTheme.typography.titleSmall,
            fontWeight = FontWeight.Bold,
        )
        OutlinedTextField(
            value = name,
            onValueChange = { name = it },
            label = { Text("Skill Name") },
            singleLine = true,
            shape = RoundedCornerShape(10.dp),
            modifier = Modifier.fillMaxWidth(),
        )
        OutlinedTextField(
            value = description,
            onValueChange = { description = it },
            label = { Text("Description (optional)") },
            singleLine = true,
            shape = RoundedCornerShape(10.dp),
            modifier = Modifier.fillMaxWidth(),
        )
        OutlinedTextField(
            value = category,
            onValueChange = { category = it },
            label = { Text("Category") },
            singleLine = true,
            shape = RoundedCornerShape(10.dp),
            modifier = Modifier.fillMaxWidth(),
        )
        OutlinedTextField(
            value = content,
            onValueChange = { content = it },
            label = { Text("Instructions") },
            minLines = 3,
            maxLines = 8,
            shape = RoundedCornerShape(10.dp),
            modifier = Modifier.fillMaxWidth(),
        )
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text("Enabled", style = MaterialTheme.typography.bodyMedium)
            Switch(checked = enabled, onCheckedChange = { enabled = it })
        }
        Row(
            horizontalArrangement = Arrangement.spacedBy(10.dp),
            modifier = Modifier.fillMaxWidth(),
        ) {
            OutlinedButton(
                onClick = onCancel,
                shape = RoundedCornerShape(10.dp),
                modifier = Modifier.weight(1f),
            ) { Text("Cancel") }
            Button(
                enabled = name.trim().isNotEmpty() && content.trim().isNotEmpty(),
                onClick = {
                    val cleanName = name.trim().take(48)
                    onSave(
                        SkillRecord(
                            id = initial?.id ?: "skill-${UUID.randomUUID()}",
                            name = cleanName,
                            slug = initial?.slug?.takeIf { it.isNotBlank() }
                                ?: slugifySkillName(cleanName),
                            description = description.trim().take(160),
                            category = category.trim().ifEmpty { "Custom" }.take(24),
                            content = content.trim().take(6000),
                            enabled = enabled,
                            scope = initial?.scope ?: "global",
                            sourcePath = initial?.sourcePath,
                            pluginId = initial?.pluginId,
                            updatedAtMs = System.currentTimeMillis(),
                        )
                    )
                },
                shape = RoundedCornerShape(10.dp),
                modifier = Modifier.weight(1.4f),
            ) {
                Text(if (initial == null) "Save Skill" else "Save Changes")
            }
        }
    }
}
