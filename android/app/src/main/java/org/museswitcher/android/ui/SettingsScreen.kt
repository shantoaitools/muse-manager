package org.museswitcher.android.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.CloudDownload
import androidx.compose.material.icons.filled.CloudUpload
import androidx.compose.material.icons.filled.Download
import androidx.compose.material.icons.filled.Info
import androidx.compose.material.icons.filled.Notifications
import androidx.compose.material.icons.filled.Palette
import androidx.compose.material.icons.filled.Shield
import androidx.compose.material.icons.filled.Sync
import androidx.compose.material.icons.filled.Upload
import androidx.compose.material3.Button
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import org.museswitcher.android.BuildConfig
import org.museswitcher.android.data.AppSettings
import org.museswitcher.android.data.ReleaseUpdateInfo
import org.museswitcher.android.data.WebDavConfig
import org.museswitcher.android.ui.theme.AtelierOnline
import org.museswitcher.android.ui.theme.AtelierWarn

@Composable
fun SettingsScreen(
    snackbarHostState: SnackbarHostState,
    settings: AppSettings,
    locale: UiLocale,
    notificationsActive: Boolean,
    multiProfileSupported: Boolean,
    systemWebViewVersion: String,
    busyText: String?,
    updateInfo: ReleaseUpdateInfo?,
    updateDownloadProgress: Float?,
    onBack: () -> Unit,
    onUpdateSettings: (AppSettings) -> Unit,
    onToggleNotifications: (Boolean) -> Unit,
    onTestWebDav: (WebDavConfig) -> Unit,
    onPullWebDav: (WebDavConfig, String) -> Unit,
    onPushWebDav: (WebDavConfig, String) -> Unit,
    onPickImportBackup: () -> Unit,
    onPickExportBackup: () -> Unit,
    onCheckUpdate: () -> Unit,
    onInstallUpdate: (ReleaseUpdateInfo) -> Unit,
    onOpenUrl: (String) -> Unit,
) {
    var davUrl by remember(settings.webDav.url) { mutableStateOf(settings.webDav.url) }
    var davUser by remember(settings.webDav.username) { mutableStateOf(settings.webDav.username) }
    var davPass by remember(settings.webDav.password) { mutableStateOf(settings.webDav.password) }
    var davFile by remember(settings.webDav.filename) { mutableStateOf(settings.webDav.filename) }
    var syncPassphrase by remember { mutableStateOf("") }

    fun currentDav() = WebDavConfig(
        url = davUrl.trim(),
        username = davUser.trim(),
        password = davPass,
        filename = davFile.trim().ifEmpty { "muse-switcher-sync.musebackup" },
    )

    BackHandler {
        onUpdateSettings(settings.copy(webDav = currentDav()))
        onBack()
    }

    Scaffold(
        snackbarHost = { SnackbarHost(snackbarHostState) },
        containerColor = MaterialTheme.colorScheme.background,
        topBar = {
            Surface(color = MaterialTheme.colorScheme.background) {
                Column(modifier = Modifier.statusBarsPadding()) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(54.dp)
                            .padding(horizontal = 6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        IconButton(onClick = {
                            onUpdateSettings(settings.copy(webDav = currentDav()))
                            onBack()
                        }) {
                            Icon(
                                Icons.AutoMirrored.Filled.ArrowBack,
                                contentDescription = "Back",
                            )
                        }
                        Text(
                            text = "Settings & Sync",
                            style = MaterialTheme.typography.titleMedium,
                            fontWeight = FontWeight.Bold,
                        )
                    }
                    if (busyText != null || updateDownloadProgress != null) {
                        if (updateDownloadProgress != null) {
                            LinearProgressIndicator(
                                progress = { updateDownloadProgress.coerceIn(0f, 1f) },
                                modifier = Modifier.fillMaxWidth().height(2.dp),
                            )
                        } else {
                            LinearProgressIndicator(modifier = Modifier.fillMaxWidth().height(2.dp))
                        }
                    } else {
                        HorizontalDivider(thickness = 0.5.dp)
                    }
                }
            }
        },
    ) { innerPadding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(innerPadding)
                .navigationBarsPadding()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 16.dp, vertical = 14.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            if (busyText != null) {
                Surface(
                    color = MaterialTheme.colorScheme.primaryContainer,
                    shape = RoundedCornerShape(12.dp),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Text(
                        text = busyText,
                        style = MaterialTheme.typography.labelLarge,
                        color = MaterialTheme.colorScheme.onPrimaryContainer,
                        modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
                    )
                }
            }

            // 1. Auto-approve Card
            SettingsSectionCard(
                icon = Icons.Default.Shield,
                title = "Tool Auto-Approval",
                subtitle = "Auto-approve safe tool prompts while always protecting logout & billing.",
            ) {
                SettingsToggleRow(
                    title = "Auto-approve Muse tool requests",
                    subtitle = "Clicks Allow automatically when safe prompts appear",
                    checked = settings.autoApproveEnabled,
                    onCheckedChange = { onUpdateSettings(settings.copy(autoApproveEnabled = it)) },
                )
                if (settings.autoApproveEnabled) {
                    HorizontalDivider(modifier = Modifier.padding(vertical = 8.dp), thickness = 0.5.dp)
                    SettingsToggleRow(
                        title = "Prefer \"Always Allow\"",
                        subtitle = "Turn off to prefer \"Allow Once\"",
                        checked = settings.autoApprovePreferAlways,
                        onCheckedChange = { onUpdateSettings(settings.copy(autoApprovePreferAlways = it)) },
                    )
                    HorizontalDivider(modifier = Modifier.padding(vertical = 8.dp), thickness = 0.5.dp)
                    SettingsToggleRow(
                        title = "Allow all tool & network requests",
                        subtitle = "Includes direct connection & external network prompts",
                        checked = settings.autoApproveAllTools,
                        onCheckedChange = { onUpdateSettings(settings.copy(autoApproveAllTools = it)) },
                    )
                }
            }

            // 2. Notifications & Updates Card
            SettingsSectionCard(
                icon = Icons.Default.Notifications,
                title = "Alerts & Auto-Update",
                subtitle = "Get notified when background replies finish; verify SHA-256 on in-app updates.",
            ) {
                SettingsToggleRow(
                    title = "Background reply & approval alerts",
                    subtitle = "Notify when a background account finishes replying or needs approval",
                    checked = notificationsActive,
                    onCheckedChange = onToggleNotifications,
                )
                HorizontalDivider(modifier = Modifier.padding(vertical = 8.dp), thickness = 0.5.dp)
                SettingsToggleRow(
                    title = "Check for updates on launch",
                    subtitle = "Prompt when a new GitHub Release is available for in-app install",
                    checked = settings.autoCheckUpdates,
                    onCheckedChange = { onUpdateSettings(settings.copy(autoCheckUpdates = it)) },
                )
            }

            // 3. Local .musebackup & WebDAV Sync Card
            SettingsSectionCard(
                icon = Icons.Default.Sync,
                title = "Encrypted Sync (Mac / Win)",
                subtitle = "AES-256-GCM E2EE backup compatible with macOS & Windows clients.",
            ) {
                Row(
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    ActionTileButton(
                        icon = Icons.Default.Download,
                        title = "Import .musebackup",
                        subtitle = "Restore from file",
                        primary = true,
                        onClick = onPickImportBackup,
                        modifier = Modifier.weight(1f),
                    )
                    ActionTileButton(
                        icon = Icons.Default.Upload,
                        title = "Export .musebackup",
                        subtitle = "Save encrypted file",
                        primary = false,
                        onClick = onPickExportBackup,
                        modifier = Modifier.weight(1f),
                    )
                }

                HorizontalDivider(modifier = Modifier.padding(vertical = 12.dp), thickness = 0.5.dp)

                Text(
                    text = "WebDAV Cloud Sync",
                    style = MaterialTheme.typography.labelLarge,
                    fontWeight = FontWeight.SemiBold,
                )
                Spacer(Modifier.height(8.dp))
                OutlinedTextField(
                    value = davUrl,
                    onValueChange = { davUrl = it },
                    label = { Text("Server URL") },
                    placeholder = { Text("https://dav.example.com/dav/muse/") },
                    singleLine = true,
                    shape = RoundedCornerShape(12.dp),
                    modifier = Modifier.fillMaxWidth(),
                )
                Spacer(Modifier.height(8.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(
                        value = davUser,
                        onValueChange = { davUser = it },
                        label = { Text("Username") },
                        singleLine = true,
                        shape = RoundedCornerShape(12.dp),
                        modifier = Modifier.weight(1f),
                    )
                    OutlinedTextField(
                        value = davPass,
                        onValueChange = { davPass = it },
                        label = { Text("App Password") },
                        visualTransformation = PasswordVisualTransformation(),
                        singleLine = true,
                        shape = RoundedCornerShape(12.dp),
                        modifier = Modifier.weight(1f),
                    )
                }
                Spacer(Modifier.height(8.dp))
                OutlinedTextField(
                    value = syncPassphrase,
                    onValueChange = { syncPassphrase = it },
                    label = {
                        Text(
                            "Sync Passphrase (min 4 chars, same as Desktop)"
                        )
                    },
                    visualTransformation = PasswordVisualTransformation(),
                    singleLine = true,
                    shape = RoundedCornerShape(12.dp),
                    modifier = Modifier.fillMaxWidth(),
                )
                Spacer(Modifier.height(10.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
                    OutlinedButton(
                        enabled = busyText == null && davUrl.isNotBlank(),
                        onClick = {
                            val d = currentDav()
                            onUpdateSettings(settings.copy(webDav = d))
                            onTestWebDav(d)
                        },
                        shape = RoundedCornerShape(10.dp),
                    ) { Text("Test") }
                    Button(
                        enabled = busyText == null && syncPassphrase.trim().length >= 4 && davUrl.isNotBlank(),
                        onClick = {
                            val d = currentDav()
                            onUpdateSettings(settings.copy(webDav = d))
                            onPullWebDav(d, syncPassphrase.trim())
                        },
                        shape = RoundedCornerShape(10.dp),
                        modifier = Modifier.weight(1f),
                    ) {
                        Icon(Icons.Default.CloudDownload, contentDescription = null, modifier = Modifier.size(16.dp))
                        Spacer(Modifier.width(5.dp))
                        Text("Pull")
                    }
                    OutlinedButton(
                        enabled = busyText == null && syncPassphrase.trim().length >= 4 && davUrl.isNotBlank(),
                        onClick = {
                            val d = currentDav()
                            onUpdateSettings(settings.copy(webDav = d))
                            onPushWebDav(d, syncPassphrase.trim())
                        },
                        shape = RoundedCornerShape(10.dp),
                        modifier = Modifier.weight(1f),
                    ) {
                        Icon(Icons.Default.CloudUpload, contentDescription = null, modifier = Modifier.size(16.dp))
                        Spacer(Modifier.width(5.dp))
                        Text("Push")
                    }
                }
            }

            // 4. Appearance & WebView Engine Card
            SettingsSectionCard(
                icon = Icons.Default.Palette,
                title = "Appearance & Engine",
                subtitle = "Theme, warm pool & WebView mode",
            ) {
                Text("Theme", style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.Medium)
                Spacer(Modifier.height(8.dp))
                PillSelectorRow(
                    options = listOf(
                        "system" to "System",
                        "light" to "Light",
                        "dark" to "Dark",
                    ),
                    selectedKey = settings.darkMode,
                    onSelect = { onUpdateSettings(settings.copy(darkMode = it)) },
                )

                Spacer(Modifier.height(12.dp))
                Text("Warm WebView Pool Size", style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.Medium)
                Spacer(Modifier.height(8.dp))
                PillSelectorRow(
                    options = listOf(
                        "2" to "2 (Light)",
                        "4" to "4 (Balanced)",
                        "6" to "6 (Fast)",
                    ),
                    selectedKey = settings.maxWarmWebViews.toString(),
                    onSelect = { onUpdateSettings(settings.copy(maxWarmWebViews = it.toIntOrNull() ?: 4)) },
                )

                HorizontalDivider(modifier = Modifier.padding(vertical = 10.dp), thickness = 0.5.dp)

                SettingsToggleRow(
                    title = "Desktop Browser User-Agent",
                    subtitle = "Useful on tablets or large screens",
                    checked = settings.desktopUserAgent,
                    onCheckedChange = { onUpdateSettings(settings.copy(desktopUserAgent = it)) },
                )

                HorizontalDivider(modifier = Modifier.padding(vertical = 10.dp), thickness = 0.5.dp)

                SettingsToggleRow(
                    title = "Show Bottom Account Switcher Bar",
                    subtitle = "Keep a compact one-thumb account strip at the bottom; turn off to switch via the topbar drawer",
                    checked = settings.showBottomAccountBar,
                    onCheckedChange = { onUpdateSettings(settings.copy(showBottomAccountBar = it)) },
                )

                HorizontalDivider(modifier = Modifier.padding(vertical = 10.dp), thickness = 0.5.dp)

                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            "System WebView Version",
                            style = MaterialTheme.typography.bodyMedium,
                            fontWeight = FontWeight.Medium,
                        )
                        Text(
                            text = if (multiProfileSupported) {
                                "v$systemWebViewVersion · Native Multi-Profile Active"
                            } else {
                                "v$systemWebViewVersion · Update Android System WebView to 119+"
                            },
                            style = MaterialTheme.typography.bodySmall,
                            color = if (multiProfileSupported) AtelierOnline else AtelierWarn,
                        )
                    }
                    Box(
                        modifier = Modifier
                            .size(10.dp)
                            .clip(CircleShape)
                            .background(if (multiProfileSupported) AtelierOnline else AtelierWarn)
                    )
                }
            }

            // 5. About & In-App Update Card
            SettingsSectionCard(
                icon = Icons.Default.Info,
                title = "Muse Manager Android",
                subtitle = "Version v${BuildConfig.VERSION_NAME} · Open Source (MIT)",
            ) {
                Row(
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Button(
                        enabled = busyText == null && updateDownloadProgress == null,
                        onClick = onCheckUpdate,
                        shape = RoundedCornerShape(10.dp),
                        modifier = Modifier.weight(1f),
                    ) { Text("Check Updates") }
                    OutlinedButton(
                        onClick = { onOpenUrl("https://github.com/shantoaitools/muse-manager") },
                        shape = RoundedCornerShape(10.dp),
                        modifier = Modifier.weight(1f),
                    ) { Text("GitHub") }
                }
                if (updateInfo != null) {
                    Spacer(Modifier.height(10.dp))
                    Surface(
                        color = MaterialTheme.colorScheme.surfaceVariant,
                        shape = RoundedCornerShape(10.dp),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Column(modifier = Modifier.padding(12.dp)) {
                            Text(
                                text = if (updateInfo.hasUpdate) {
                                    "New version ${updateInfo.tagName} available"
                                } else {
                                    "Up to date (${updateInfo.tagName})"
                                },
                                style = MaterialTheme.typography.labelLarge,
                                fontWeight = FontWeight.SemiBold,
                            )
                            val notes = updateInfo.notes()
                            if (notes.isNotBlank()) {
                                Spacer(Modifier.height(4.dp))
                                Text(notes, style = MaterialTheme.typography.bodySmall)
                            }
                            if (updateDownloadProgress != null) {
                                Spacer(Modifier.height(8.dp))
                                val pct = (updateDownloadProgress * 100f).toInt().coerceIn(0, 100)
                                Text(
                                    text = "Downloading & verifying ($pct%)…",
                                    style = MaterialTheme.typography.labelSmall,
                                    color = MaterialTheme.colorScheme.primary,
                                )
                                Spacer(Modifier.height(4.dp))
                                LinearProgressIndicator(
                                    progress = { updateDownloadProgress.coerceIn(0f, 1f) },
                                    modifier = Modifier.fillMaxWidth(),
                                )
                            } else if (updateInfo.hasUpdate) {
                                Spacer(Modifier.height(8.dp))
                                Button(
                                    onClick = {
                                        if (updateInfo.apkDownloadUrl != null) {
                                            onInstallUpdate(updateInfo)
                                        } else {
                                            onOpenUrl(updateInfo.htmlUrl)
                                        }
                                    },
                                    shape = RoundedCornerShape(10.dp),
                                    modifier = Modifier.fillMaxWidth(),
                                ) {
                                    Text(
                                        if (updateInfo.apkDownloadUrl != null) {
                                            "Update Now (In-App Install)"
                                        } else {
                                            "Open Release Page"
                                        }
                                    )
                                }
                            }
                        }
                    }
                }
            }

            Spacer(Modifier.height(16.dp))
        }
    }
}

@Composable
private fun SettingsSectionCard(
    icon: ImageVector,
    title: String,
    subtitle: String,
    content: @Composable ColumnScope.() -> Unit,
) {
    Surface(
        color = MaterialTheme.colorScheme.surface,
        shape = RoundedCornerShape(16.dp),
        modifier = Modifier
            .fillMaxWidth()
            .border(1.dp, MaterialTheme.colorScheme.outline, RoundedCornerShape(16.dp)),
    ) {
        Column(modifier = Modifier.padding(16.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Box(
                    modifier = Modifier
                        .size(34.dp)
                        .clip(RoundedCornerShape(10.dp))
                        .background(MaterialTheme.colorScheme.primaryContainer),
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(
                        imageVector = icon,
                        contentDescription = null,
                        tint = MaterialTheme.colorScheme.primary,
                        modifier = Modifier.size(18.dp),
                    )
                }
                Spacer(Modifier.width(10.dp))
                Column(modifier = Modifier.weight(1f)) {
                    Text(title, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold)
                    Text(
                        subtitle,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
            Spacer(Modifier.height(14.dp))
            content()
        }
    }
}

@Composable
private fun SettingsToggleRow(
    title: String,
    subtitle: String,
    checked: Boolean,
    onCheckedChange: (Boolean) -> Unit,
) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(modifier = Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium)
            Text(
                subtitle,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        Spacer(Modifier.width(10.dp))
        Switch(checked = checked, onCheckedChange = onCheckedChange)
    }
}

@Composable
private fun ActionTileButton(
    icon: ImageVector,
    title: String,
    subtitle: String,
    primary: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val bg = if (primary) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.surfaceVariant
    val borderColor = if (primary) MaterialTheme.colorScheme.primary.copy(alpha = 0.35f) else MaterialTheme.colorScheme.outline
    val fg = if (primary) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface

    Column(
        modifier = modifier
            .clip(RoundedCornerShape(12.dp))
            .background(bg)
            .border(1.dp, borderColor, RoundedCornerShape(12.dp))
            .clickable { onClick() }
            .padding(12.dp),
    ) {
        Icon(icon, contentDescription = null, tint = fg, modifier = Modifier.size(20.dp))
        Spacer(Modifier.height(6.dp))
        Text(title, style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.SemiBold, color = fg)
        Text(
            subtitle,
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

@Composable
private fun PillSelectorRow(
    options: List<Pair<String, String>>,
    selectedKey: String,
    onSelect: (String) -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(11.dp))
            .background(MaterialTheme.colorScheme.surfaceVariant)
            .padding(3.dp),
        horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        options.forEach { (key, label) ->
            val selected = key == selectedKey
            Box(
                modifier = Modifier
                    .weight(1f)
                    .clip(RoundedCornerShape(9.dp))
                    .background(if (selected) MaterialTheme.colorScheme.surface else Color.Transparent)
                    .then(
                        if (selected) Modifier.border(
                            0.5.dp,
                            MaterialTheme.colorScheme.outline,
                            RoundedCornerShape(9.dp),
                        ) else Modifier
                    )
                    .clickable { onSelect(key) }
                    .padding(vertical = 8.dp),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    text = label,
                    style = MaterialTheme.typography.labelMedium,
                    fontWeight = if (selected) FontWeight.Bold else FontWeight.Medium,
                    color = if (selected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
    }
}
