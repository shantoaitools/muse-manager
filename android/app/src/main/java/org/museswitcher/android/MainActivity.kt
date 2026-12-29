package org.museswitcher.android

import android.Manifest
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.OpenableColumns
import android.util.Base64
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import androidx.core.content.ContextCompat
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DrawerValue
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberDrawerState
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlin.coroutines.resume
import org.museswitcher.android.data.AccountRecord
import org.museswitcher.android.data.AccountRouting
import org.museswitcher.android.data.AccountStore
import org.museswitcher.android.data.AppSettings
import org.museswitcher.android.data.BackupAccountDto
import org.museswitcher.android.data.BackupCrypto
import org.museswitcher.android.data.BackupPayload
import org.museswitcher.android.data.CookieParser
import org.museswitcher.android.data.CookieSpec
import org.museswitcher.android.data.DesktopBackupCollections
import org.museswitcher.android.data.MuseNotificationHelper
import org.museswitcher.android.data.PersistedAppState
import org.museswitcher.android.data.MAX_TRANSFER_UPLOAD_BYTES
import org.museswitcher.android.data.MuseJson
import org.museswitcher.android.data.QuickPromptRecord
import org.museswitcher.android.data.SkillRecord
import org.museswitcher.android.data.TRANSFER_EXPORT_PROMPT
import org.museswitcher.android.data.TRANSFER_IMPORT_PROMPT
import org.museswitcher.android.data.buildSkillAttachContentPrompt
import org.museswitcher.android.data.buildSkillAttachPrompt
import org.museswitcher.android.data.isTransferExportFilename
import org.museswitcher.android.data.isTransferTargetEligible
import org.museswitcher.android.data.joinSkillNames
import org.museswitcher.android.data.listTransferTargets
import org.museswitcher.android.data.normalizeSkillAttachSelection
import org.museswitcher.android.data.parseSkillMarkdown
import org.museswitcher.android.data.serializeSkillMarkdown
import org.museswitcher.android.data.skillAttachFileName
import org.museswitcher.android.data.skillsFromBackupJson
import org.museswitcher.android.data.skillsToBackupJson
import org.museswitcher.android.data.NETWORK_ROLE_INTEGRATOR
import org.museswitcher.android.data.NETWORK_ROLE_WORKER
import org.museswitcher.android.data.NetworkMember
import org.museswitcher.android.data.NetworkProject
import org.museswitcher.android.data.reassignNetworkTask
import org.museswitcher.android.data.recoverInterruptedNetworkProjects
import org.museswitcher.android.data.retryNetworkTask
import org.museswitcher.android.data.withLog
import org.museswitcher.android.network.MuseNetworkEngine
import org.museswitcher.android.data.ReleaseUpdateInfo
import org.museswitcher.android.data.UpdateInstaller
import org.museswitcher.android.data.WebDavConfig
import org.museswitcher.android.data.WebDavSync
import org.museswitcher.android.net.AccountProxyManager
import org.museswitcher.android.ui.AccountEditorSheet
import org.museswitcher.android.ui.AppLang
import org.museswitcher.android.ui.UiLocale
import org.museswitcher.android.ui.MainScreen
import org.museswitcher.android.ui.MuseNetworkScreen
import org.museswitcher.android.ui.PassphraseDialog
import org.museswitcher.android.ui.QuickPromptsSheet
import org.museswitcher.android.ui.SkillsSheet
import org.museswitcher.android.ui.TransferTargetPickerDialog
import org.museswitcher.android.ui.SettingsScreen
import org.museswitcher.android.ui.UpdateAvailableDialog
import org.museswitcher.android.ui.theme.MuseAtelierTheme
import org.museswitcher.android.webview.DownloadProgressState
import org.museswitcher.android.webview.ProfileWebViewPool
import org.museswitcher.android.webview.TransferSkillsJs
import java.io.File
import java.util.UUID

class MainActivity : ComponentActivity() {
    companion object {
        private val AVATAR_PALETTE = listOf(
            "#0064E0", "#0E9F6E", "#7C3AED", "#D97706", "#DC2626", "#0891B2", "#4F46E5",
        )
        private const val MAX_SKILL_IMPORT_BYTES = 256 * 1024
    }

    private lateinit var store: AccountStore
    private lateinit var webViewPool: ProfileWebViewPool
    private lateinit var networkEngine: MuseNetworkEngine

    private var appState by mutableStateOf(PersistedAppState())
    private var pageProgress by mutableIntStateOf(0)
    private var fileDownloadProgress by mutableStateOf<DownloadProgressState?>(null)
    private var toastMessage by mutableStateOf<String?>(null)
    private var busyStatus by mutableStateOf<String?>(null)
    private var updateInfo by mutableStateOf<ReleaseUpdateInfo?>(null)
    private var showUpdateDialog by mutableStateOf(false)
    private var updateDownloadProgress by mutableStateOf<Float?>(null)
    private var pendingInstallApk: File? = null
    private var promptedUnknownSourcesForPending = false
    private var hasNotificationPerm by mutableStateOf(true)

    private var isAppForeground = false

    private var showAccountEditor by mutableStateOf(false)
    private var editingAccount by mutableStateOf<AccountRecord?>(null)
    private var pendingDeleteAccount by mutableStateOf<AccountRecord?>(null)
    private var showSettings by mutableStateOf(false)
    private var showNetwork by mutableStateOf(false)
    private var showQuickPrompts by mutableStateOf(false)
    private var showTransferPicker by mutableStateOf(false)
    private var showSkillsSheet by mutableStateOf(false)
    private var transferInProgress by mutableStateOf(false)
    private var skillsAttachInProgress by mutableStateOf(false)
    private var transferResultMessage by mutableStateOf<String?>(null)
    private var pendingExportSkill: SkillRecord? = null
    private var pendingImportUri by mutableStateOf<Uri?>(null)
    private var pendingExportUri by mutableStateOf<Uri?>(null)

    private var pendingFileCallback: ValueCallback<Array<Uri>>? = null
    private var pendingAudioPermissionRequest: PermissionRequest? = null

    private val audioPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        val req = pendingAudioPermissionRequest
        pendingAudioPermissionRequest = null
        if (req == null) return@registerForActivityResult
        if (granted) {
            runCatching { req.grant(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE)) }
        } else {
            runCatching { req.deny() }
            showMessage(
                "Microphone permission denied. Enable it in System Settings → App Permissions."
            )
        }
    }

    private val webFileChooserLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { res ->
        val cb = pendingFileCallback
        pendingFileCallback = null
        if (cb == null) return@registerForActivityResult
        val uris = WebChromeClient.FileChooserParams.parseResult(res.resultCode, res.data)
            ?: if (res.resultCode == RESULT_OK) {
                val clip = res.data?.clipData
                if (clip != null && clip.itemCount > 0) {
                    (0 until clip.itemCount).mapNotNull { i -> clip.getItemAt(i).uri }.toTypedArray().takeIf { it.isNotEmpty() }
                } else {
                    res.data?.data?.let { arrayOf(it) }
                }
            } else {
                null
            }
        cb.onReceiveValue(uris)
    }

    private val importBackupLauncher = registerForActivityResult(
        ActivityResultContracts.OpenDocument()
    ) { uri ->
        if (uri != null) pendingImportUri = uri
    }

    private val exportBackupLauncher = registerForActivityResult(
        ActivityResultContracts.CreateDocument("application/octet-stream")
    ) { uri ->
        if (uri != null) pendingExportUri = uri
    }

    private val importSkillsLauncher = registerForActivityResult(
        ActivityResultContracts.OpenMultipleDocuments()
    ) { uris ->
        if (uris.isNotEmpty()) importSkillFiles(uris)
    }

    private val exportSkillLauncher = registerForActivityResult(
        ActivityResultContracts.CreateDocument("text/markdown")
    ) { uri ->
        val skill = pendingExportSkill
        pendingExportSkill = null
        if (uri != null && skill != null) exportSkillToUri(skill, uri)
    }

    private val notificationPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        hasNotificationPerm = granted
        val locale = uiLocale()
        if (granted) {
            updateSettings(appState.settings.copy(notificationsEnabled = true))
            showMessage("Background alerts enabled")
        } else {
            updateSettings(appState.settings.copy(notificationsEnabled = false))
            showMessage("Notification permission denied")
        }
    }

    private val unknownSourcesLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) {
        val apk = pendingInstallApk
        pendingInstallApk = null
        if (apk != null && apk.exists()) {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O || packageManager.canRequestPackageInstalls()) {
                try {
                    UpdateInstaller.launchApkInstaller(this, apk)
                    showUpdateDialog = false
                } catch (e: Exception) {
                    showMessage(e.message ?: "Failed to launch installer")
                }
            } else {
                showMessage("Install unknown apps permission not granted")
            }
        }
    }

    private fun uiLocale(): UiLocale = AppLang.resolve(appState.settings.language)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()

        store = AccountStore(applicationContext)
        appState = store.load()
        // Hydrate the typed Skill Library from a backup-imported raw JSON
        // collection (older versions preserved skills without modelling them).
        if (appState.skills.isEmpty() && appState.desktopCollections.skills.isNotEmpty()) {
            val hydrated = skillsFromBackupJson(appState.desktopCollections.skills)
            if (hydrated.isNotEmpty()) {
                appState = appState.copy(skills = hydrated)
                store.save(appState)
            }
        }
        // Muse Network: a project left running/planning by an app restart
        // is not running anymore; pause it and mark interrupted tasks
        // blocked (never silently done) for the user to retry/resume.
        val recoveredProjects = recoverInterruptedNetworkProjects(
            appState.networkProjects,
            System.currentTimeMillis(),
        )
        if (recoveredProjects != appState.networkProjects) {
            appState = appState.copy(networkProjects = recoveredProjects)
            store.save(appState)
        }
        hasNotificationPerm = MuseNotificationHelper.hasNotificationPermission(this)
        MuseNotificationHelper.ensureChannel(applicationContext, uiLocale())

        webViewPool = ProfileWebViewPool(
            context = this,
            getLatestAccount = { id -> appState.accounts.firstOrNull { it.id == id } },
            onFileChooserRequest = { callback, params ->
                pendingFileCallback?.onReceiveValue(null)
                pendingFileCallback = callback
                try {
                    webFileChooserLauncher.launch(params.createIntent())
                } catch (_: Exception) {
                    pendingFileCallback = null
                    callback.onReceiveValue(null)
                    showMessage("Unable to open file picker")
                }
            },
            onAudioPermissionRequest = { req ->
                val hasPerm = ContextCompat.checkSelfPermission(
                    this,
                    Manifest.permission.RECORD_AUDIO,
                ) == PackageManager.PERMISSION_GRANTED
                if (hasPerm) {
                    runCatching { req.grant(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE)) }
                } else {
                    pendingAudioPermissionRequest?.let { runCatching { it.deny() } }
                    pendingAudioPermissionRequest = req
                    try {
                        audioPermissionLauncher.launch(Manifest.permission.RECORD_AUDIO)
                    } catch (_: Exception) {
                        pendingAudioPermissionRequest = null
                        runCatching { req.deny() }
                    }
                }
            },
            onAudioPermissionCanceled = { req ->
                if (pendingAudioPermissionRequest === req) {
                    pendingAudioPermissionRequest = null
                }
            },
            onStatusUpdate = { accId, authState, botState ->
                handleAccountStatusUpdate(accId, authState, botState)
            },
            onQuotaUpdate = { accId, quota ->
                mutateAccount(accId) { it.copy(quota = quota) }
            },
            onAutoApproved = { _, label ->
                showMessage("Auto-approved: $label")
            },
            onPageProgress = { accId, progress ->
                if (accId == appState.activeAccountId) {
                    pageProgress = progress
                }
            },
            onToast = { showMessage(it) },
            isTransferOrSkillsBusy = { transferInProgress || skillsAttachInProgress },
            isAppForeground = { isAppForeground },
            onDownloadProgress = { state ->
                fileDownloadProgress = state
            },
        )
        webViewPool.updateSettings(appState.settings)
        networkEngine = MuseNetworkEngine(
            scope = lifecycleScope,
            pool = webViewPool,
            host = object : MuseNetworkEngine.Host {
                override fun project(projectId: String): NetworkProject? =
                    appState.networkProjects.firstOrNull { it.id == projectId }

                override fun updateProject(
                    projectId: String,
                    transform: (NetworkProject) -> NetworkProject,
                ): NetworkProject? {
                    val current = project(projectId) ?: return null
                    val next = transform(current)
                    if (next != current) {
                        persist(
                            appState.copy(
                                networkProjects = appState.networkProjects.map {
                                    if (it.id == projectId) next else it
                                }
                            )
                        )
                    }
                    return next
                }

                override fun account(accountId: String): AccountRecord? =
                    appState.accounts.firstOrNull { it.id == accountId }

                override fun knownAccountIds(): Set<String> =
                    appState.accounts.map { it.id }.toSet()

                override fun skills(): List<SkillRecord> = appState.skills

                override fun settings(): AppSettings = appState.settings

                override fun activeAccountId(): String? = appState.activeAccountId

                override fun selectAccount(account: AccountRecord) {
                    this@MainActivity.selectAccount(account)
                }

                override fun isTransferOrSkillsBusy(): Boolean =
                    transferInProgress || skillsAttachInProgress

                override fun showMessage(message: String) {
                    this@MainActivity.showMessage(message)
                }
            },
        )

        val notifiedId = intent?.getStringExtra(MuseNotificationHelper.EXTRA_ACCOUNT_ID)
        val initialAccount = notifiedId?.let { id -> appState.accounts.firstOrNull { it.id == id } }
            ?: appState.accounts.firstOrNull { it.id == appState.activeAccountId }
            ?: appState.accounts.firstOrNull()
        if (initialAccount != null) {
            selectAccount(initialAccount)
        }

        // Silent background update check on launch (when enabled)
        if (appState.settings.autoCheckUpdates) {
            runCheckUpdate(silent = true)
        }

        onBackPressedDispatcher.addCallback(
            this,
            object : OnBackPressedCallback(true) {
                override fun handleOnBackPressed() {
                    if (showSettings) {
                        showSettings = false
                        return
                    }
                    if (showNetwork) {
                        showNetwork = false
                        return
                    }
                    if (webViewPool.goBackActive()) return
                    isEnabled = false
                    onBackPressedDispatcher.onBackPressed()
                }
            },
        )

        setContent {
            val locale = AppLang.resolve(appState.settings.language)
            MuseAtelierTheme(darkModePref = appState.settings.darkMode) {
                val drawerState = rememberDrawerState(DrawerValue.Closed)
                val snackbarHostState = remember { SnackbarHostState() }
                val scope = rememberCoroutineScope()

                LaunchedEffect(toastMessage) {
                    val msg = toastMessage ?: return@LaunchedEffect
                    toastMessage = null
                    snackbarHostState.showSnackbar(msg)
                }

                if (showSettings) {
                    SettingsScreen(
                        snackbarHostState = snackbarHostState,
                        settings = appState.settings,
                        locale = locale,
                        notificationsActive = appState.settings.notificationsEnabled && hasNotificationPerm,
                        multiProfileSupported = webViewPool.isMultiProfileSupported,
                        systemWebViewVersion = webViewPool.systemWebViewVersion,
                        busyText = busyStatus,
                        updateInfo = updateInfo,
                        updateDownloadProgress = updateDownloadProgress,
                        onBack = { showSettings = false },
                        onUpdateSettings = { next -> updateSettings(next) },
                        onToggleNotifications = { enabled -> handleToggleNotifications(enabled) },
                        onTestWebDav = { dav -> runTestWebDav(dav) },
                        onPullWebDav = { dav, pass -> runPullWebDav(dav, pass) },
                        onPushWebDav = { dav, pass -> runPushWebDav(dav, pass) },
                        onPickImportBackup = { importBackupLauncher.launch(arrayOf("*/*")) },
                        onPickExportBackup = {
                            exportBackupLauncher.launch("muse-manager-android-${System.currentTimeMillis() / 1000}.musebackup")
                        },
                        onCheckUpdate = { runCheckUpdate(silent = false) },
                        onInstallUpdate = { info -> runInstallUpdate(info) },
                        onOpenUrl = { url -> openExternalTrustedUrl(url) },
                    )
                } else if (showNetwork) {
                    MuseNetworkScreen(
                        snackbarHostState = snackbarHostState,
                        accounts = appState.accounts,
                        skills = appState.skills,
                        projects = appState.networkProjects,
                        busyProjectId = networkEngine.busyProjectId(),
                        planningProjectId = appState.networkProjects
                            .firstOrNull { networkEngine.isPlanning(it.id) }?.id,
                        onBack = { showNetwork = false },
                        onCreateProject = { createNetworkProject() },
                        onUpdateProject = { project -> updateNetworkProject(project) },
                        onDeleteProject = { projectId -> deleteNetworkProject(projectId) },
                        onRun = { projectId ->
                            networkEngine.startRun(projectId)?.let { showMessage(it) }
                        },
                        onPause = { projectId ->
                            networkEngine.pauseRun(projectId)?.let { showMessage(it) }
                        },
                        onCancel = { projectId ->
                            networkEngine.cancelRun(projectId)?.let { showMessage(it) }
                        },
                        onAutoPlan = { projectId ->
                            networkEngine.autoPlan(projectId)?.let { showMessage(it) }
                        },
                        onRetryTask = { projectId, taskId -> retryNetworkTaskFromUi(projectId, taskId) },
                        onReassignTask = { projectId, taskId, accountId ->
                            reassignNetworkTaskFromUi(projectId, taskId, accountId)
                        },
                    )
                } else {
                    MainScreen(
                        drawerState = drawerState,
                        snackbarHostState = snackbarHostState,
                        accounts = appState.accounts,
                        activeAccountId = appState.activeAccountId,
                        pageProgress = pageProgress,
                        multiProfileSupported = webViewPool.isMultiProfileSupported,
                        systemWebViewVersion = webViewPool.systemWebViewVersion,
                        locale = locale,
                        updateInfo = updateInfo,
                        showBottomAccountBar = appState.settings.showBottomAccountBar,
                        downloadProgress = fileDownloadProgress,
                        webViewContainer = webViewPool.containerView(),
                        onOpenDrawer = { scope.launch { drawerState.open() } },
                        onSelectAccount = { acc ->
                            selectAccount(acc)
                            scope.launch { drawerState.close() }
                        },
                        onAddAccount = {
                            editingAccount = null
                            showAccountEditor = true
                            scope.launch { drawerState.close() }
                        },
                        onEditAccount = { acc ->
                            editingAccount = acc
                            showAccountEditor = true
                            scope.launch { drawerState.close() }
                        },
                        onTogglePin = { acc ->
                            mutateAccount(acc.id) { it.copy(pinned = !it.pinned) }
                        },
                        onDeleteAccount = { acc ->
                            pendingDeleteAccount = acc
                        },
                        onSwitchBestQuota = { runSwitchBestQuota() },
                        onContinueHandoff = { runContinueHandoff() },
                        onTransferChat = { openTransferPicker() },
                        onOpenSkills = { showSkillsSheet = true },
                        onOpenNetwork = {
                            showNetwork = true
                            scope.launch { drawerState.close() }
                        },
                        onOpenQuickPrompts = { showQuickPrompts = true },
                        onOpenUpdateDialog = {
                            scope.launch { drawerState.close() }
                            showUpdateDialog = true
                        },
                        onReload = { webViewPool.reloadActive() },
                        onGoHome = { webViewPool.goHomeActive() },
                        onOpenSettings = {
                            showSettings = true
                            scope.launch { drawerState.close() }
                        },
                        onQuickImportBackup = {
                            scope.launch { drawerState.close() }
                            importBackupLauncher.launch(arrayOf("*/*"))
                        },
                    )
                }

                if (showAccountEditor) {
                    AccountEditorSheet(
                        editing = editingAccount,
                        defaultAlias = "Muse Account ${appState.accounts.size + 1}",
                        locale = locale,
                        onDismiss = { showAccountEditor = false },
                        onSave = { alias, note, tz, proxyText, cookieText ->
                            if (saveAccount(editingAccount, alias, note, tz, proxyText, cookieText)) {
                                showAccountEditor = false
                            }
                        },
                    )
                }

                if (showQuickPrompts) {
                    QuickPromptsSheet(
                        prompts = appState.settings.quickPrompts,
                        locale = locale,
                        onDismiss = { showQuickPrompts = false },
                        onInsertPrompt = { prompt ->
                            showQuickPrompts = false
                            insertQuickPrompt(prompt)
                        },
                        onSavePrompts = { nextList ->
                            updateSettings(appState.settings.copy(quickPrompts = nextList))
                        },
                    )
                }

                if (showTransferPicker) {
                    val source = appState.accounts.firstOrNull { it.id == appState.activeAccountId }
                    if (source != null) {
                        TransferTargetPickerDialog(
                            sourceAlias = source.alias,
                            targets = listTransferTargets(appState.accounts, source.id),
                            onDismiss = { showTransferPicker = false },
                            onPick = { target -> runTransfer(target) },
                        )
                    }
                }

                if (showSkillsSheet) {
                    SkillsSheet(
                        skills = appState.skills,
                        onDismiss = { showSkillsSheet = false },
                        onAttach = { selectedIds -> attachSkills(selectedIds) },
                        onImport = {
                            importSkillsLauncher.launch(
                                arrayOf("text/markdown", "text/plain", "text/*", "*/*")
                            )
                        },
                        onSaveSkill = { skill -> saveSkill(skill) },
                        onDeleteSkill = { skill -> deleteSkill(skill) },
                        onExportSkill = { skill ->
                            pendingExportSkill = skill
                            exportSkillLauncher.launch(skillAttachFileName(skill))
                        },
                    )
                }

                val transferResult = transferResultMessage
                if (transferResult != null) {
                    AlertDialog(
                        onDismissRequest = { transferResultMessage = null },
                        title = { Text("Chat Transfer") },
                        text = { Text(transferResult) },
                        confirmButton = {
                            TextButton(onClick = { transferResultMessage = null }) {
                                Text("OK")
                            }
                        },
                    )
                }

                val pendingUpdate = updateInfo
                if (showUpdateDialog && pendingUpdate != null && pendingUpdate.hasUpdate) {
                    UpdateAvailableDialog(
                        info = pendingUpdate,
                        downloadProgress = updateDownloadProgress,
                        locale = locale,
                        onDismiss = { showUpdateDialog = false },
                        onInstallNow = { runInstallUpdate(pendingUpdate) },
                        onOpenInBrowser = {
                            showUpdateDialog = false
                            openExternalTrustedUrl(pendingUpdate.htmlUrl)
                        },
                    )
                }

                val toDelete = pendingDeleteAccount
                if (toDelete != null) {
                    AlertDialog(
                        onDismissRequest = { pendingDeleteAccount = null },
                        title = { Text("Delete Account Container") },
                        text = {
                            Text(
                                "Delete \"${toDelete.alias}\" and its isolated WebView session? This cannot be undone."
                            )
                        },
                        confirmButton = {
                            TextButton(onClick = {
                                pendingDeleteAccount = null
                                deleteAccount(toDelete)
                            }) { Text("Delete") }
                        },
                        dismissButton = {
                            TextButton(onClick = { pendingDeleteAccount = null }) {
                                Text("Cancel")
                            }
                        },
                    )
                }

                val impUri = pendingImportUri
                if (impUri != null) {
                    PassphraseDialog(
                        title = "Import .musebackup",
                        subtitle = "Enter the backup passphrase to restore accounts, sessions, and quick prompts.",
                        confirmLabel = "Import",
                        locale = locale,
                        onDismiss = { pendingImportUri = null },
                        onConfirm = { pass ->
                            pendingImportUri = null
                            importBackupFromUri(impUri, pass)
                        },
                    )
                }

                val expUri = pendingExportUri
                if (expUri != null) {
                    PassphraseDialog(
                        title = "Export .musebackup",
                        subtitle = "Encrypts all accounts and cookies with AES-256-GCM for macOS / Windows sync.",
                        confirmLabel = "Export",
                        locale = locale,
                        onDismiss = { pendingExportUri = null },
                        onConfirm = { pass ->
                            pendingExportUri = null
                            exportBackupToUri(expUri, pass)
                        },
                    )
                }
            }
        }
    }

    override fun onStart() {
        super.onStart()
        isAppForeground = true
        // Returning to the app: recover the exact error-boundary page on
        // the shown account and restart its foreground watchdog.
        if (::webViewPool.isInitialized) {
            webViewPool.onAppForeground()
        }
    }

    override fun onResume() {
        super.onResume()
        // Muse Network: a project left running/planning by an app restart
        // is not running anymore; pause it and mark interrupted tasks
        // blocked (never silently done) for the user to retry/resume.
        val recoveredProjects = recoverInterruptedNetworkProjects(
            appState.networkProjects,
            System.currentTimeMillis(),
        )
        if (recoveredProjects != appState.networkProjects) {
            appState = appState.copy(networkProjects = recoveredProjects)
            store.save(appState)
        }
        hasNotificationPerm = MuseNotificationHelper.hasNotificationPermission(this)
        val apk = pendingInstallApk
        if (apk != null && apk.exists() && isAppForeground) {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O || packageManager.canRequestPackageInstalls()) {
                pendingInstallApk = null
                promptedUnknownSourcesForPending = false
                try {
                    UpdateInstaller.launchApkInstaller(this, apk)
                    showUpdateDialog = false
                } catch (e: Exception) {
                    showMessage(e.message ?: "Failed to launch installer")
                }
            } else if (!promptedUnknownSourcesForPending) {
                promptedUnknownSourcesForPending = true
                showMessage(
                    "Allow installing unknown apps to finish the update"
                )
                try {
                    unknownSourcesLauncher.launch(UpdateInstaller.createUnknownSourcesIntent(this))
                } catch (_: Exception) {
                    pendingInstallApk = null
                    promptedUnknownSourcesForPending = false
                }
            }
        }
    }

    override fun onStop() {
        isAppForeground = false
        super.onStop()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        val targetId = intent.getStringExtra(MuseNotificationHelper.EXTRA_ACCOUNT_ID) ?: return
        val acc = appState.accounts.firstOrNull { it.id == targetId } ?: return
        showSettings = false
        selectAccount(acc)
    }

    override fun onDestroy() {
        pendingAudioPermissionRequest?.let { runCatching { it.deny() } }
        pendingAudioPermissionRequest = null
        if (::networkEngine.isInitialized) networkEngine.shutdown()
        webViewPool.destroyAll()
        super.onDestroy()
    }

    private fun handleAccountStatusUpdate(accId: String, authState: String, botState: String) {
        val prev = appState.accounts.firstOrNull { it.id == accId }
        mutateAccount(accId) { it.copy(authState = authState, botState = botState) }
        if (accId != appState.activeAccountId && botState == "idle") {
            webViewPool.pauseIfBackgroundIdle(accId)
        }
        if (prev == null || !appState.settings.notificationsEnabled) return
        val shouldNotifyBackground = !isAppForeground || accId != appState.activeAccountId
        if (!shouldNotifyBackground) return

        if (prev.botState != "needs_auth" && botState == "needs_auth") {
            MuseNotificationHelper.notifyAccountEvent(
                context = applicationContext,
                accountId = accId,
                alias = prev.alias,
                isApproval = true,
                locale = uiLocale(),
            )
        } else if (prev.botState == "working" && botState == "idle") {
            MuseNotificationHelper.notifyAccountEvent(
                context = applicationContext,
                accountId = accId,
                alias = prev.alias,
                isApproval = false,
                locale = uiLocale(),
            )
        }
    }

    private fun handleToggleNotifications(enabled: Boolean) {
        if (!enabled) {
            updateSettings(appState.settings.copy(notificationsEnabled = false))
            return
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            !MuseNotificationHelper.hasNotificationPermission(this)
        ) {
            notificationPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
        } else {
            MuseNotificationHelper.ensureChannel(applicationContext, uiLocale())
            updateSettings(appState.settings.copy(notificationsEnabled = true))
        }
    }

    private fun runSwitchBestQuota() {
        val best = AccountRouting.pickBestQuotaAccount(appState.accounts, excludeId = null)
        if (best == null) {
            showMessage("No available account to switch to")
            return
        }
        if (best.id == appState.activeAccountId) {
            showMessage("\"${best.alias}\" already has the best quota")
            return
        }
        selectAccount(best)
        val rem = AccountRouting.remainingQuotaPercent(best)
        val suffix = rem?.let { " ($it% left)" } ?: ""
        showMessage("Switched to \"${best.alias}\"$suffix")
    }

    private fun runContinueHandoff() {
        val current = appState.accounts.firstOrNull { it.id == appState.activeAccountId } ?: return
        val target = AccountRouting.pickBestQuotaAccount(appState.accounts, excludeId = current.id)
        if (target == null) {
            showMessage("No other healthy account available for handoff")
            return
        }
        if (::networkEngine.isInitialized && networkEngine.isAccountBusy(target.id)) {
            showMessage("Muse Network is running a task in \"${target.alias}\"'s project chat. Pause or cancel the project before handing off into that account.")
            return
        }
        showMessage("Extracting context for \"${target.alias}\"…")
        webViewPool.extractActiveTranscript { transcript ->
            val prompt = AccountRouting.buildContinueHandoffPrompt(
                rawTranscript = transcript,
                sourceAlias = current.alias,
                locale = uiLocale(),
            )
            selectAccount(target)
            webViewPool.injectTextToAccount(target, prompt) { ok ->
                if (ok) {
                    showMessage(
                        "Context filled into \"${target.alias}\" composer — tap Send to continue"
                    )
                } else {
                    val cm = getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
                    cm?.setPrimaryClip(ClipData.newPlainText("Muse Handoff", prompt))
                    showMessage(
                        "Switched to \"${target.alias}\" and copied context to clipboard — paste once loaded"
                    )
                }
            }
        }
    }

    private fun insertQuickPrompt(prompt: QuickPromptRecord) {
        val current = appState.accounts.firstOrNull { it.id == appState.activeAccountId } ?: return
        if (::networkEngine.isInitialized && networkEngine.isAccountBusy(current.id)) {
            showMessage("Muse Network is running a task in this account's project chat. Pause or cancel the project before inserting prompts here.")
            return
        }
        webViewPool.injectTextToAccount(current, prompt.content) { ok ->
            if (ok) {
                showMessage("Inserted: ${prompt.label}")
            } else {
                showMessage("Composer not found — open a chat first")
            }
        }
    }

    private fun persist(next: PersistedAppState) {
        appState = next
        store.save(next)
    }

    private fun showMessage(msg: String) {
        toastMessage = msg
    }

    private fun updateSettings(next: AppSettings) {
        val previousLocale = uiLocale()
        persist(appState.copy(settings = next))
        webViewPool.updateSettings(next)
        if (previousLocale != uiLocale()) {
            MuseNotificationHelper.ensureChannel(applicationContext, uiLocale())
        }
    }

    private fun selectAccount(account: AccountRecord, reloadIfExisting: Boolean = false) {
        if (appState.activeAccountId != account.id) {
            persist(appState.copy(activeAccountId = account.id))
        }
        webViewPool.showAccount(account, reloadIfExisting = reloadIfExisting)
    }

    private fun mutateAccount(accountId: String, transform: (AccountRecord) -> AccountRecord) {
        val updated = appState.accounts.map { if (it.id == accountId) transform(it) else it }
        persist(appState.copy(accounts = updated))
    }

    private fun saveAccount(
        existing: AccountRecord?,
        alias: String,
        note: String,
        timezone: String?,
        proxyText: String?,
        cookieText: String,
    ): Boolean {
        val normalizedProxy = try {
            AccountProxyManager.normalizeProxyInput(proxyText, uiLocale())
        } catch (e: Exception) {
            showMessage(e.message ?: "Invalid proxy URL")
            return false
        }
        val parsedCookies = if (cookieText.isNotBlank()) {
            try {
                CookieParser.parseCookieInput(cookieText, uiLocale())
            } catch (e: Exception) {
                showMessage(e.message ?: "Invalid cookie format")
                return false
            }
        } else {
            emptyList()
        }
        val emailHint = CookieParser.extractEmailHint(parsedCookies)
        val expiryMs = CookieParser.summarizeExpiryMs(parsedCookies)
        val proxyChanged = existing != null && (existing.proxyUrl ?: "") != (normalizedProxy ?: "")

        val target: AccountRecord
        if (existing == null) {
            val id = UUID.randomUUID().toString()
            val color = AVATAR_PALETTE[appState.accounts.size % AVATAR_PALETTE.size]
            target = AccountRecord(
                id = id,
                alias = alias,
                email = emailHint,
                note = note,
                timezone = timezone,
                proxyUrl = normalizedProxy,
                avatarColor = color,
                cookieExpiryMs = expiryMs,
            )
            persist(
                appState.copy(
                    accounts = appState.accounts + target,
                    activeAccountId = target.id,
                )
            )
        } else {
            target = existing.copy(
                alias = alias,
                note = note,
                timezone = timezone,
                proxyUrl = normalizedProxy,
                email = emailHint ?: existing.email,
                cookieExpiryMs = expiryMs ?: existing.cookieExpiryMs,
            )
            mutateAccount(existing.id) { target }
        }

        if (parsedCookies.isNotEmpty()) {
            val count = webViewPool.importCookiesToProfile(target, parsedCookies)
            showMessage(
                "Imported $count cookies into \"${target.alias}\""
            )
        }
        selectAccount(target, reloadIfExisting = proxyChanged)
        return true
    }

    private fun deleteAccount(account: AccountRecord) {
        if (::networkEngine.isInitialized && networkEngine.isAccountBusy(account.id)) {
            showMessage("Muse Network is running a task in \"${account.alias}\"'s project chat. Pause or cancel the project before deleting this account.")
            return
        }
        webViewPool.deleteAccountProfile(account)
        val remaining = appState.accounts.filterNot { it.id == account.id }
        val nextActive = if (appState.activeAccountId == account.id) {
            remaining.firstOrNull()?.id
        } else {
            appState.activeAccountId
        }
        persist(appState.copy(accounts = remaining, activeAccountId = nextActive))
        remaining.firstOrNull { it.id == nextActive }?.let { webViewPool.showAccount(it) }
        showMessage(
            "Deleted \"${account.alias}\" and its container"
        )
    }

    private fun buildBackupPayload(): BackupPayload {
        val cookiesMap = LinkedHashMap<String, List<CookieSpec>>()
        for (acc in appState.accounts) {
            val list = webViewPool.exportCookiesFromProfile(acc)
            if (list.isNotEmpty()) cookiesMap[acc.id] = list
        }
        val dc = appState.desktopCollections
        return BackupPayload(
            version = 1,
            exportedAtMs = System.currentTimeMillis(),
            accounts = appState.accounts.map {
                BackupAccountDto(
                    id = it.id,
                    alias = it.alias,
                    email = it.email,
                    note = it.note,
                    tags = it.tags,
                    pinned = it.pinned,
                    timezone = it.timezone,
                    proxyUrl = it.proxyUrl,
                    createdAtMs = it.createdAtMs,
                    authState = if (it.authState == "ok") "authenticated" else it.authState,
                )
            },
            accountCookies = cookiesMap,
            quickPrompts = appState.settings.quickPrompts,
            groupChats = dc.groupChats,
            externalAgents = dc.externalAgents,
            museCodeProviders = dc.museCodeProviders,
            skills = skillsToBackupJson(appState.skills, dc.skills),
            plugins = dc.plugins,
            siteAdapterOverrides = dc.siteAdapterOverrides,
        )
    }

    private fun mergeImportedPayload(payload: BackupPayload): String {
        val byId = appState.accounts.associateBy { it.id }.toMutableMap()
        var added = 0
        var updated = 0
        var cookieAccounts = 0

        for (dto in payload.accounts) {
            val normAuth = when (dto.authState) {
                "ok", "authenticated" -> "authenticated"
                "logged_out" -> "logged_out"
                else -> "unknown"
            }
            val existing = byId[dto.id]
            val merged = if (existing == null) {
                added += 1
                AccountRecord(
                    id = dto.id,
                    alias = dto.alias,
                    email = dto.email,
                    note = dto.note,
                    tags = dto.tags,
                    pinned = dto.pinned,
                    timezone = dto.timezone,
                    proxyUrl = dto.proxyUrl,
                    avatarColor = AVATAR_PALETTE[(byId.size) % AVATAR_PALETTE.size],
                    createdAtMs = dto.createdAtMs,
                    authState = normAuth,
                )
            } else {
                updated += 1
                existing.copy(
                    alias = dto.alias,
                    email = dto.email ?: existing.email,
                    note = dto.note.ifBlank { existing.note },
                    tags = dto.tags.ifEmpty { existing.tags },
                    pinned = dto.pinned,
                    timezone = dto.timezone ?: existing.timezone,
                    proxyUrl = dto.proxyUrl ?: existing.proxyUrl,
                    authState = if (normAuth != "unknown") normAuth else existing.authState,
                )
            }
            byId[merged.id] = merged

            val cookies = payload.accountCookies[dto.id].orEmpty()
            if (cookies.isNotEmpty()) {
                val n = webViewPool.importCookiesToProfile(merged, cookies)
                if (n > 0) cookieAccounts += 1
            }
        }

        val mergedPrompts = if (payload.quickPrompts.isNotEmpty()) {
            val map = LinkedHashMap<String, QuickPromptRecord>()
            appState.settings.quickPrompts.forEach { map[it.id] = it }
            payload.quickPrompts.forEach { map[it.id] = it }
            map.values.toList()
        } else {
            appState.settings.quickPrompts
        }

        val prevDc = appState.desktopCollections
        val nextDc = DesktopBackupCollections(
            groupChats = payload.groupChats.ifEmpty { prevDc.groupChats },
            externalAgents = payload.externalAgents.ifEmpty { prevDc.externalAgents },
            museCodeProviders = payload.museCodeProviders.ifEmpty { prevDc.museCodeProviders },
            skills = payload.skills.ifEmpty { prevDc.skills },
            plugins = payload.plugins.ifEmpty { prevDc.plugins },
            siteAdapterOverrides = payload.siteAdapterOverrides.ifEmpty { prevDc.siteAdapterOverrides },
        )

        val nextSkills = if (payload.skills.isNotEmpty()) {
            skillsFromBackupJson(payload.skills)
        } else {
            appState.skills
        }

        val finalList = byId.values.toList()
        val nextActiveId = appState.activeAccountId?.takeIf { id -> finalList.any { it.id == id } }
            ?: finalList.firstOrNull()?.id
        persist(
            appState.copy(
                accounts = finalList,
                activeAccountId = nextActiveId,
                settings = appState.settings.copy(quickPrompts = mergedPrompts),
                desktopCollections = nextDc,
                skills = nextSkills,
            )
        )
        finalList.firstOrNull { it.id == nextActiveId }?.let { webViewPool.showAccount(it) }
        return "Imported: +$added new, $updated updated, $cookieAccounts sessions restored"
    }

    private fun importBackupFromUri(uri: Uri, passphrase: String) {
        lifecycleScope.launch {
            val locale = uiLocale()
            busyStatus = "Decrypting backup…"
            try {
                val raw = withContext(Dispatchers.IO) {
                    contentResolver.openInputStream(uri)?.use { WebDavSync.readBoundedBytes(it, locale = locale) }
                        ?: throw IllegalStateException("Cannot read selected file")
                }
                val payload = withContext(Dispatchers.Default) {
                    BackupCrypto.decryptEnvelopeBytes(raw, passphrase, locale)
                }
                showMessage(mergeImportedPayload(payload))
            } catch (e: Exception) {
                showMessage(e.message ?: "Import failed")
            } finally {
                busyStatus = null
            }
        }
    }

    private fun exportBackupToUri(uri: Uri, passphrase: String) {
        lifecycleScope.launch {
            val locale = uiLocale()
            busyStatus = "Encrypting backup…"
            try {
                val payload = buildBackupPayload()
                val json = withContext(Dispatchers.Default) {
                    BackupCrypto.encryptToJson(payload, passphrase, locale)
                }
                withContext(Dispatchers.IO) {
                    contentResolver.openOutputStream(uri)?.use { out ->
                        out.write(json.toByteArray(Charsets.UTF_8))
                    } ?: throw IllegalStateException("Cannot write target file")
                }
                showMessage(
                    "Exported ${payload.accounts.size} encrypted accounts"
                )
            } catch (e: Exception) {
                showMessage(e.message ?: "Export failed")
            } finally {
                busyStatus = null
            }
        }
    }

    private fun runTestWebDav(cfg: WebDavConfig) {
        lifecycleScope.launch {
            busyStatus = "Testing WebDAV connection…"
            try {
                showMessage(WebDavSync.testConnection(cfg, uiLocale()))
            } catch (e: Exception) {
                showMessage(e.message ?: "Connection failed")
            } finally {
                busyStatus = null
            }
        }
    }

    private fun runPullWebDav(cfg: WebDavConfig, passphrase: String) {
        lifecycleScope.launch {
            val locale = uiLocale()
            busyStatus = "Pulling & decrypting from WebDAV…"
            try {
                val bytes = WebDavSync.pullBackupBytes(cfg, locale)
                val payload = withContext(Dispatchers.Default) {
                    BackupCrypto.decryptEnvelopeBytes(bytes, passphrase, locale)
                }
                showMessage(mergeImportedPayload(payload))
            } catch (e: Exception) {
                showMessage(e.message ?: "Pull failed")
            } finally {
                busyStatus = null
            }
        }
    }

    private fun runPushWebDav(cfg: WebDavConfig, passphrase: String) {
        lifecycleScope.launch {
            val locale = uiLocale()
            busyStatus = "Encrypting & pushing to WebDAV…"
            try {
                val payload = buildBackupPayload()
                val json = withContext(Dispatchers.Default) {
                    BackupCrypto.encryptToJson(payload, passphrase, locale)
                }
                showMessage(WebDavSync.pushBackup(cfg, json, locale))
            } catch (e: Exception) {
                showMessage(e.message ?: "Push failed")
            } finally {
                busyStatus = null
            }
        }
    }

    private fun runCheckUpdate(silent: Boolean) {
        lifecycleScope.launch {
            if (!silent) {
                busyStatus = "Checking GitHub releases…"
            }
            try {
                val info = WebDavSync.fetchLatestRelease(BuildConfig.VERSION_NAME, uiLocale())
                updateInfo = info
                if (info.hasUpdate) {
                    showUpdateDialog = true
                } else if (!silent) {
                    showMessage(
                        "Already up to date (v${BuildConfig.VERSION_NAME})"
                    )
                }
            } catch (e: Exception) {
                if (!silent) {
                    showMessage(e.message ?: "Update check failed")
                }
            } finally {
                if (!silent) busyStatus = null
            }
        }
    }

    private fun runInstallUpdate(info: ReleaseUpdateInfo) {
        if (updateDownloadProgress != null) return
        lifecycleScope.launch {
            updateDownloadProgress = 0.02f
            try {
                val apkFile = UpdateInstaller.downloadAndVerifyApk(
                    context = applicationContext,
                    info = info,
                    locale = uiLocale(),
                    onProgress = { pct ->
                        lifecycleScope.launch(Dispatchers.Main) {
                            updateDownloadProgress = pct
                        }
                    },
                )
                if (!isAppForeground) {
                    promptedUnknownSourcesForPending = false
                    pendingInstallApk = apkFile
                    showMessage(
                        "Verified APK ready — return to app to install"
                    )
                } else {
                    val outcome = UpdateInstaller.launchApkInstaller(this@MainActivity, apkFile)
                    if (outcome == UpdateInstaller.InstallOutcome.PERMISSION_REQUIRED) {
                        promptedUnknownSourcesForPending = true
                        pendingInstallApk = apkFile
                        showMessage(
                            "Enable 'Install unknown apps' — returning will resume installation"
                        )
                        unknownSourcesLauncher.launch(UpdateInstaller.createUnknownSourcesIntent(this@MainActivity))
                    } else {
                        showUpdateDialog = false
                    }
                }
            } catch (e: Exception) {
                showMessage(e.message ?: "In-app update failed")
            } finally {
                updateDownloadProgress = null
            }
        }
    }

    // ------------------------------------------------------------------
    // Chat Transfer + Skill Attach
    // ------------------------------------------------------------------

    private class TransferFailure(message: String) : Exception(message)

    private fun openTransferPicker() {
        val activeId = appState.activeAccountId
        if (activeId != null && ::networkEngine.isInitialized &&
            networkEngine.isAccountBusy(activeId)
        ) {
            showMessage("Muse Network is running a task in this account's project chat. Pause or cancel the project before transferring this chat.")
            return
        }
        if (transferInProgress) {
            showMessage("A chat transfer is already in progress. Wait for it to finish before starting another transfer.")
            return
        }
        if (skillsAttachInProgress) {
            showMessage("Skills are being attached to the current chat. Wait for that to finish before starting a transfer.")
            return
        }
        val current = appState.accounts.firstOrNull { it.id == appState.activeAccountId }
        if (current == null) {
            showMessage("No Muse account is currently selected. Open the chat you want to transfer first.")
            return
        }
        showTransferPicker = true
    }

    private fun runTransfer(target: AccountRecord) {
        showTransferPicker = false
        if (transferInProgress) {
            showMessage("A chat transfer is already in progress. Wait for it to finish before starting another transfer.")
            return
        }
        if (skillsAttachInProgress) {
            showMessage("Skills are being attached to the current chat. Wait for that to finish before starting a transfer.")
            return
        }
        val source = appState.accounts.firstOrNull { it.id == appState.activeAccountId }
        if (source == null) {
            showMessage("No Muse account is currently selected. Open the chat you want to transfer first.")
            return
        }
        if (target.id == source.id) {
            showMessage("Choose a different target account: the transfer target cannot be the current account.")
            return
        }
        if (::networkEngine.isInitialized && networkEngine.isAccountBusy(target.id)) {
            showMessage("Muse Network is running a task in \"${target.alias}\"'s project chat. Pause or cancel the project before transferring a chat into that account.")
            return
        }
        if (!isTransferTargetEligible(target, source.id)) {
            showMessage("The target account \"${target.alias}\" is signed out. Sign in to it first, then retry the transfer.")
            return
        }
        transferInProgress = true
        lifecycleScope.launch {
            try {
                transferResultMessage = transferChatFlow(source, target)
            } catch (e: TransferFailure) {
                transferResultMessage = e.message
            } catch (e: Exception) {
                transferResultMessage =
                    "Transfer failed: ${e.message ?: "unexpected error"}. Check the current chat before retrying."
            } finally {
                webViewPool.disarmTransferCapture()
                transferInProgress = false
            }
        }
    }

    /** Evaluates JS returning a JSON string; null on timeout/no response. */
    private suspend fun evalJson(accountId: String, js: String, timeoutMs: Long = 15_000L): JsonObject? {
        val raw = withTimeoutOrNull(timeoutMs) {
            suspendCancellableCoroutine<String?> { cont ->
                webViewPool.evaluateJsForAccount(accountId, js) { result ->
                    if (cont.isActive) cont.resume(result)
                }
            }
        } ?: return null
        return runCatching { MuseJson.parseToJsonElement(raw).jsonObject }.getOrNull()
    }

    private fun JsonObject?.boolField(name: String): Boolean =
        this?.get(name)?.jsonPrimitive?.booleanOrNull == true

    private fun JsonObject?.intField(name: String): Int =
        this?.get(name)?.jsonPrimitive?.intOrNull ?: 0

    private fun JsonObject?.stringField(name: String): String =
        this?.get(name)?.jsonPrimitive?.contentOrNull ?: ""

    private suspend fun probeChatState(accountId: String): JsonObject? =
        evalJson(accountId, TransferSkillsJs.CHAT_STATE_JS, timeoutMs = 8_000L)

    /**
     * The Transfer flow. The account switch happens only after the export
     * file has been downloaded into app storage and verified non-empty and
     * within the 20 MB upload limit; every earlier failure leaves the user
     * on the source account, and every later failure names the saved export.
     */
    private suspend fun transferChatFlow(source: AccountRecord, target: AccountRecord): String {
        if (!webViewPool.hasWarmView(source.id)) {
            throw TransferFailure("The current account view is not open. Open the chat you want to transfer first.")
        }

        // Baseline before sending anything: downloadable attachments already
        // in the page and the current marker/generation state, so the new
        // export file and the submitted export prompt can be told apart
        // from older content. A stale file is never reused.
        val baselineScan = evalJson(
            source.id,
            TransferSkillsJs.buildTransferAttachmentJs(emptyList(), click = false),
        )
        if (!baselineScan.boolField("ok")) {
            throw TransferFailure(
                "Transfer failed: could not scan the current chat for existing downloadable files, so the export request was not sent."
            )
        }
        val baselineKeys = baselineScan?.get("candidates")
            ?.let { runCatching { it.jsonArray }.getOrNull() }
            ?.mapNotNull { candidate ->
                runCatching { candidate.jsonObject["key"]?.jsonPrimitive?.content }.getOrNull()
            }
            .orEmpty()
        val baselineChat = probeChatState(source.id)
        val baselineGenerating = baselineChat.boolField("isGenerating")
        val baselineMarkers = baselineChat.intField("transferMarkers")

        // Ask Muse in the current chat to create the complete export file.
        showMessage("Transfer: asking Muse to create the complete export file for this chat…")
        val injectJs = TransferSkillsJs.buildInjectComposerJs(TRANSFER_EXPORT_PROMPT, autoSubmit = true)
        var injected = false
        var lastInjectError = ""
        for (attempt in 0 until 5) {
            if (attempt > 0) {
                delay(700L)
                // A previous attempt may have submitted even though its
                // result was lost; check for evidence before injecting again
                // so the export prompt is not sent twice.
                val state = probeChatState(source.id)
                val submitted = (state.boolField("isGenerating") && !baselineGenerating) ||
                    state.intField("transferMarkers") > baselineMarkers
                if (submitted) {
                    injected = true
                    break
                }
            }
            val res = evalJson(source.id, injectJs)
            if (res.boolField("ok")) {
                injected = true
                break
            }
            lastInjectError = res.stringField("error")
                .ifEmpty { if (res == null) "the current chat page did not respond" else "" }
        }
        if (!injected) {
            val detail = if (lastInjectError.isEmpty()) "" else " ($lastInjectError)"
            throw TransferFailure(
                "Transfer failed: could not send the export request in the current chat$detail. No account switch was made."
            )
        }

        // Wait for Muse to finish creating the export file. Require evidence
        // the prompt was submitted, then two consecutive non-generating
        // polls. A pending approval keeps the transfer waiting with a notice
        // instead of failing, so the user can approve it in the current chat.
        showMessage("Transfer: waiting for Muse to finish creating the export file…")
        val generationStartedAt = System.currentTimeMillis()
        val generationDeadline = generationStartedAt + 600_000L
        var evidenceSeen = false
        var evidenceSeenAt = 0L
        var generatingSeen = false
        var idleStreak = 0
        var approvalNoticeShown = false
        var submitNudgeCount = 0
        var lastSubmitNudgeAt = generationStartedAt
        while (true) {
            if (System.currentTimeMillis() >= generationDeadline) {
                throw TransferFailure(
                    if (evidenceSeen) {
                        "Transfer timed out after 10 minutes waiting for Muse to finish creating the export file. No account switch was made; check the current chat and retry if needed."
                    } else {
                        "Transfer failed: the export request does not appear to have been submitted in the current chat (no new message or generation was detected within 10 minutes). No account switch was made."
                    }
                )
            }
            delay(2_000L)
            if (!webViewPool.isAccountActive(source.id)) {
                throw TransferFailure(
                    "Transfer stopped: the account was switched while waiting for the export file. No import was made; return to \"${source.alias}\" and retry if needed."
                )
            }
            val state = probeChatState(source.id) ?: continue
            if (!state.boolField("ok")) continue
            val isGenerating = state.boolField("isGenerating")
            if (isGenerating) generatingSeen = true
            val submitted = (isGenerating && !baselineGenerating) ||
                state.intField("transferMarkers") > baselineMarkers ||
                // The prompt was injected and the composer is now empty:
                // it was submitted even if message-block detection missed it.
                (state.boolField("composerEmpty") &&
                    System.currentTimeMillis() - generationStartedAt >= 10_000L)
            if (submitted && !evidenceSeen) {
                evidenceSeen = true
                evidenceSeenAt = System.currentTimeMillis()
            }
            if (state.boolField("hasPendingApproval")) {
                idleStreak = 0
                if (!approvalNoticeShown) {
                    approvalNoticeShown = true
                    showMessage(
                        "Transfer: Muse is waiting for your approval in the current chat. Approve it there to continue the transfer…"
                    )
                }
                continue
            }
            if (approvalNoticeShown) {
                approvalNoticeShown = false
                showMessage("Transfer: waiting for Muse to finish creating the export file…")
            }
            val now = System.currentTimeMillis()
            if (!evidenceSeen && !isGenerating && submitNudgeCount < 3 &&
                now - generationStartedAt >= 20_000L && now - lastSubmitNudgeAt >= 20_000L
            ) {
                // The prompt may be sitting in the composer because the send
                // button was not ready when auto-submit fired; nudge it.
                submitNudgeCount += 1
                lastSubmitNudgeAt = now
                evalJson(source.id, TransferSkillsJs.buildSubmitComposerJs(), timeoutMs = 8_000L)
                continue
            }
            if (evidenceSeen && !isGenerating) {
                // If generation was never observed, give the reply time to
                // start before treating idle polls as completion.
                if (generatingSeen || now - evidenceSeenAt >= 20_000L) {
                    idleStreak += 1
                    if (idleStreak >= 2) break
                }
            } else {
                idleStreak = 0
            }
        }

        // Find and click the new export attachment in Muse's reply, capturing
        // the download into app storage through the existing download paths
        // (profile cookies/proxy for https, chunked bridge for blob/data).
        showMessage("Transfer: looking for the export file in Muse's reply…")
        val exportDir = File(filesDir, "transfers").apply { mkdirs() }
        var captureDeferred = CompletableDeferred<Pair<File, String>>()
        fun armCapture() {
            val deferred = CompletableDeferred<Pair<File, String>>()
            captureDeferred = deferred
            webViewPool.armTransferCapture(
                accountId = source.id,
                dir = exportDir,
                // Capture above the 20 MB import limit so an oversized export
                // is still saved and can be named in the failure message.
                maxBytes = 64L * 1024L * 1024L,
                onCaptured = { file, mime ->
                    if (!deferred.isCompleted) deferred.complete(file to mime)
                },
                onFailed = { reason ->
                    if (!deferred.isCompleted) {
                        deferred.completeExceptionally(TransferFailure(reason))
                    }
                },
            )
        }
        armCapture()

        var clickedName = ""
        val attachmentDeadline = System.currentTimeMillis() + 60_000L
        while (true) {
            if (!webViewPool.isAccountActive(source.id)) {
                throw TransferFailure(
                    "Transfer stopped: the account was switched before the export file was downloaded. No import was made; return to \"${source.alias}\" and retry if needed."
                )
            }
            if (captureDeferred.isCompleted) break
            val scan = evalJson(
                source.id,
                TransferSkillsJs.buildTransferAttachmentJs(baselineKeys, click = true),
            )
            if (scan.boolField("clicked")) {
                clickedName = scan.stringField("clickedName")
                break
            }
            if (System.currentTimeMillis() >= attachmentDeadline) {
                throw TransferFailure(
                    "Transfer failed: Muse finished replying, but no new downloadable export file (muse-chat-transfer-*.zip or .md) was found in the reply within 60 seconds. No account switch was made. Check the current chat: if Muse attached the file, download it manually and attach it in the target account."
                )
            }
            delay(2_000L)
        }

        // Capture the download, rescanning periodically in case the first
        // click opened a file preview instead of downloading.
        showMessage("Transfer: downloading the export file…")
        val downloadDeadline = System.currentTimeMillis() + 180_000L
        var lastRescanAt = System.currentTimeMillis()
        var rescanCount = 0
        var exportFile: File? = null
        var exportMime = ""
        while (exportFile == null) {
            if (!webViewPool.isAccountActive(source.id)) {
                throw TransferFailure(
                    "Transfer stopped: the account was switched while the export file was downloading. No import was made; return to \"${source.alias}\" and retry if needed."
                )
            }
            val deferred = captureDeferred
            if (deferred.isCompleted) {
                try {
                    val (file, mime) = deferred.await()
                    exportFile = file
                    exportMime = mime
                    break
                } catch (e: TransferFailure) {
                    // The click may have opened a preview whose download
                    // control failed once; rescan a few times before failing.
                    if (rescanCount >= 6) {
                        val namePart = if (clickedName.isEmpty()) "the export file" else "the export file \"$clickedName\""
                        throw TransferFailure(
                            "Transfer failed: downloading $namePart did not complete (${e.message}). No account switch was made."
                        )
                    }
                    rescanCount += 1
                    lastRescanAt = System.currentTimeMillis()
                    armCapture()
                    val scan = evalJson(
                        source.id,
                        TransferSkillsJs.buildTransferAttachmentJs(baselineKeys, click = true),
                    )
                    if (scan.boolField("clicked")) {
                        val name = scan.stringField("clickedName")
                        if (name.isNotEmpty()) clickedName = name
                    }
                    continue
                }
            }
            val now = System.currentTimeMillis()
            if (rescanCount < 6 && now - lastRescanAt >= 15_000L) {
                rescanCount += 1
                lastRescanAt = now
                val scan = evalJson(
                    source.id,
                    TransferSkillsJs.buildTransferAttachmentJs(baselineKeys, click = true),
                )
                if (scan.boolField("clicked")) {
                    val name = scan.stringField("clickedName")
                    if (name.isNotEmpty()) clickedName = name
                }
            }
            if (now >= downloadDeadline) {
                throw TransferFailure(
                    "Transfer timed out after 3 minutes waiting for the export file download to finish. No account switch was made; check the current chat, then retry."
                )
            }
            delay(500L)
        }
        webViewPool.disarmTransferCapture()

        val savedExport = exportFile
            ?: throw TransferFailure("Transfer failed: the export file download did not complete. No account switch was made.")
        if (!savedExport.isFile || savedExport.length() == 0L) {
            throw TransferFailure(
                "Transfer failed: the downloaded export file at ${savedExport.absolutePath} is empty. No account switch was made."
            )
        }
        if (savedExport.length() > MAX_TRANSFER_UPLOAD_BYTES) {
            throw TransferFailure(
                "Transfer stopped: the export file is larger than the 20 MB upload limit, so it was not imported and no account switch was made. The file was saved at ${savedExport.absolutePath}."
            )
        }
        // Prefer the export name Muse used in the chat when the download
        // arrived under a generic server-side name.
        val namedExport = if (clickedName.isNotEmpty() &&
            isTransferExportFilename(clickedName) &&
            savedExport.name != clickedName
        ) {
            val renamed = File(exportDir, clickedName)
            if (!renamed.exists() && savedExport.renameTo(renamed)) renamed else savedExport
        } else {
            savedExport
        }
        val exportFileName = namedExport.name

        // Only now switch to the target account and open a new chat there.
        showMessage("Transfer: switching to \"${target.alias}\" and importing the export file into a new chat…")
        val freshTarget = appState.accounts.firstOrNull { it.id == target.id } ?: target
        val preNavUrl = webViewPool.accountPageUrl(target.id).orEmpty()
        val preNavIsHome = preNavUrl.isEmpty() ||
            preNavUrl == ProfileWebViewPool.MUSE_HOME_URL ||
            preNavUrl.removeSuffix("/") == ProfileWebViewPool.MUSE_HOME_URL.removeSuffix("/")
        selectAccount(freshTarget)

        var navigated = false
        val navStartedAt = System.currentTimeMillis()
        val readyDeadline = navStartedAt + 30_000L
        var lastHref = ""
        while (true) {
            if (!navigated) {
                navigated = webViewPool.openNewChat(freshTarget)
            }
            delay(500L)
            val ready = evalJson(target.id, TransferSkillsJs.PAGE_READY_JS, timeoutMs = 8_000L)
            if (ready != null) {
                lastHref = ready.stringField("href")
                val readyState = ready.stringField("readyState")
                val urlChanged = preNavIsHome || lastHref != preNavUrl
                if (navigated && ready.boolField("hasComposer") && readyState != "loading" &&
                    urlChanged && lastHref.startsWith("https://muse.ai") &&
                    System.currentTimeMillis() - navStartedAt >= 1_500L
                ) {
                    break
                }
            }
            if (System.currentTimeMillis() >= readyDeadline) {
                if (!navigated) {
                    throw TransferFailure(
                        "Transfer failed: switched to \"${target.alias}\", but a new chat could not be opened there. The export file was saved at ${namedExport.absolutePath}; attach it manually in a new chat in \"${target.alias}\"."
                    )
                }
                if (!preNavIsHome && lastHref == preNavUrl) {
                    throw TransferFailure(
                        "Transfer failed: switched to \"${target.alias}\", but its page did not move to a new chat, so the export file was not attached to the existing chat. The export file was saved at ${namedExport.absolutePath}; attach it manually in a new chat in \"${target.alias}\"."
                    )
                }
                break
            }
        }

        // Attach the export file with the import prompt, auto-submitted.
        val exportBase64 = try {
            withContext(Dispatchers.IO) {
                val bytes = namedExport.readBytes()
                if (bytes.isEmpty()) throw IllegalStateException("the export file is empty")
                if (bytes.size > MAX_TRANSFER_UPLOAD_BYTES) {
                    throw IllegalStateException("the export file exceeds the 20 MB upload limit")
                }
                Base64.encodeToString(bytes, Base64.NO_WRAP)
            }
        } catch (e: Exception) {
            throw TransferFailure(
                "Transfer failed: switched to \"${target.alias}\", but the export file could not be read (${e.message ?: "read error"}). The export file was saved at ${namedExport.absolutePath}; attach it manually in the new chat and ask Muse to import it and continue."
            )
        }
        val mime = exportMime.takeIf { it.isNotBlank() }
            ?: if (exportFileName.endsWith(".zip", ignoreCase = true)) {
                "application/zip"
            } else {
                "text/markdown"
            }
        val uploadJs = TransferSkillsJs.buildUploadLocalFileJs(
            fileName = exportFileName,
            mimeType = mime,
            base64Data = exportBase64,
            prompt = TRANSFER_IMPORT_PROMPT,
            autoSubmit = true,
        )
        var attached = false
        var lastAttachError = ""
        for (attempt in 0 until 6) {
            if (attempt > 0) {
                delay(900L)
                // A previous attempt may have attached and submitted even
                // though its result was lost; check before attaching again
                // so the file is not sent twice.
                val state = probeChatState(target.id)
                if (state.boolField("isGenerating") || state.intField("transferMarkers") > 0) {
                    attached = true
                    break
                }
            }
            val res = evalJson(target.id, uploadJs, timeoutMs = 30_000L)
            if (res.boolField("ok")) {
                attached = true
                break
            }
            lastAttachError = res.stringField("error")
                .ifEmpty { if (res == null) "the target chat page did not respond" else "" }
            if (res.boolField("attachmentRejected")) break
        }
        if (!attached) {
            val detail = if (lastAttachError.isEmpty()) "" else " ($lastAttachError)"
            throw TransferFailure(
                "Transfer failed: switched to \"${target.alias}\", but the export file could not be attached automatically$detail. The export file was saved at ${namedExport.absolutePath}; attach it manually in the new chat and ask Muse to import it and continue."
            )
        }

        return "Transfer complete: imported \"$exportFileName\" into a new chat in \"${target.alias}\" and asked Muse to continue from where the previous chat left off."
    }

    // ------------------------------------------------------------------
    // Skill Library
    // ------------------------------------------------------------------

    private fun updateSkills(next: List<SkillRecord>) {
        persist(
            appState.copy(
                skills = next,
                desktopCollections = appState.desktopCollections.copy(
                    skills = skillsToBackupJson(next, appState.desktopCollections.skills)
                ),
            )
        )
    }

    private fun saveSkill(skill: SkillRecord) {
        val existing = appState.skills.any { it.id == skill.id }
        val next = if (existing) {
            appState.skills.map { if (it.id == skill.id) skill else it }
        } else {
            appState.skills + skill
        }
        updateSkills(next)
        showMessage(if (existing) "Skill updated: ${skill.name}" else "Skill saved: ${skill.name}")
    }

    private fun deleteSkill(skill: SkillRecord) {
        updateSkills(appState.skills.filterNot { it.id == skill.id })
        showMessage("Skill deleted: ${skill.name}")
    }

    private fun importSkillFiles(uris: List<Uri>) {
        lifecycleScope.launch {
            var imported = 0
            var updated = 0
            val errors = mutableListOf<String>()
            val next = appState.skills.toMutableList()
            for (uri in uris) {
                try {
                    val displayName = queryDisplayName(uri)
                    val raw = withContext(Dispatchers.IO) {
                        contentResolver.openInputStream(uri)?.use { input ->
                            val bytes = input.readBytesBounded(MAX_SKILL_IMPORT_BYTES)
                            String(bytes, Charsets.UTF_8)
                        } ?: throw IllegalStateException("Cannot read selected file")
                    }
                    val fallbackName = displayName
                        ?.removeSuffix(".md")
                        ?.removeSuffix("-SKILL")
                        ?.replace('-', ' ')
                        ?.trim()
                        ?.takeIf { it.isNotEmpty() }
                        ?: "Untitled Skill"
                    val parsed = parseSkillMarkdown(raw, fallbackName, sourcePath = displayName)
                    val existingIndex = next.indexOfFirst { it.slug == parsed.slug }
                    if (existingIndex >= 0) {
                        next[existingIndex] = parsed.copy(
                            id = next[existingIndex].id,
                            updatedAtMs = System.currentTimeMillis(),
                        )
                        updated += 1
                    } else {
                        next.add(
                            parsed.copy(
                                id = "skill-${UUID.randomUUID()}",
                                updatedAtMs = System.currentTimeMillis(),
                            )
                        )
                        imported += 1
                    }
                } catch (e: Exception) {
                    errors.add(e.message ?: "import failed")
                }
            }
            if (imported > 0 || updated > 0) {
                updateSkills(next)
            }
            val summary = buildString {
                append("Skills imported: $imported new, $updated updated")
                if (errors.isNotEmpty()) {
                    append(". Failed: ${errors.joinToString("; ")}")
                }
            }
            showMessage(summary)
        }
    }

    private fun queryDisplayName(uri: Uri): String? = runCatching {
        contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
            if (cursor.moveToFirst()) {
                val index = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                if (index >= 0) cursor.getString(index) else null
            } else {
                null
            }
        }
    }.getOrNull()

    private fun java.io.InputStream.readBytesBounded(maxBytes: Int): ByteArray {
        val out = java.io.ByteArrayOutputStream()
        val buffer = ByteArray(16 * 1024)
        var total = 0
        while (true) {
            val read = read(buffer)
            if (read <= 0) break
            total += read
            if (total > maxBytes) {
                throw IllegalStateException("SKILL.md file is larger than ${maxBytes / 1024} KB")
            }
            out.write(buffer, 0, read)
        }
        return out.toByteArray()
    }

    private fun exportSkillToUri(skill: SkillRecord, uri: Uri) {
        lifecycleScope.launch {
            try {
                withContext(Dispatchers.IO) {
                    contentResolver.openOutputStream(uri)?.use { out ->
                        out.write(serializeSkillMarkdown(skill).toByteArray(Charsets.UTF_8))
                    } ?: throw IllegalStateException("Cannot write target file")
                }
                showMessage("Skill exported: ${skillAttachFileName(skill)}")
            } catch (e: Exception) {
                showMessage(e.message ?: "Skill export failed")
            }
        }
    }

    private fun attachSkills(selectedIds: List<String>) {
        val activeId = appState.activeAccountId
        if (activeId != null && ::networkEngine.isInitialized &&
            networkEngine.isAccountBusy(activeId)
        ) {
            showMessage("Muse Network is running a task in this account's project chat. Pause or cancel the project before attaching skills here.")
            return
        }
        if (skillsAttachInProgress) {
            showMessage("Skills are already being attached to the current chat. Wait for that to finish first.")
            return
        }
        if (transferInProgress) {
            showMessage("A chat transfer is in progress. Wait for it to finish before attaching skills.")
            return
        }
        val current = appState.accounts.firstOrNull { it.id == appState.activeAccountId }
        if (current == null) {
            showMessage("No Muse account is currently selected. Open the chat you want to attach skills to first.")
            return
        }
        val normalized = normalizeSkillAttachSelection(appState.skills, selectedIds)
        val skills = normalized.mapNotNull { id -> appState.skills.firstOrNull { it.id == id } }
        if (skills.isEmpty()) {
            showMessage("Select at least one enabled skill to attach.")
            return
        }
        showSkillsSheet = false
        skillsAttachInProgress = true
        lifecycleScope.launch {
            try {
                showMessage(attachSkillsFlow(current, skills))
            } catch (e: Exception) {
                showMessage(e.message ?: "Could not attach skills. Open the chat, check the composer, and try again.")
            } finally {
                skillsAttachInProgress = false
            }
        }
    }

    /**
     * Attaches [skills] to the current chat as `<slug>-SKILL.md` file(s)
     * with the exact training prompt auto-submitted; falls back to sending
     * the full skill content as message text when file attachment fails.
     * Returns the notice naming the method used.
     */
    private suspend fun attachSkillsFlow(account: AccountRecord, skills: List<SkillRecord>): String {
        val names = skills.map { it.name }
        val joinedNames = joinSkillNames(names)
        val trainingPrompt = buildSkillAttachPrompt(names)
        val baselineMarkers = probeChatState(account.id).intField("skillsMarkers")

        // Prepare one "<slug>-SKILL.md" payload per skill (same serializer
        // as export). Any failure here is a file-attach failure and falls
        // through to the content fallback below.
        var fileError: String? = null
        var ambiguousSubmit = false
        val prepared: List<Pair<String, String>> = try {
            val usedNames = HashSet<String>()
            skills.map { skill ->
                val markdown = serializeSkillMarkdown(skill)
                val bytes = markdown.toByteArray(Charsets.UTF_8)
                if (bytes.size > MAX_TRANSFER_UPLOAD_BYTES) {
                    throw IllegalStateException("skill \"${skill.name}\" is larger than the 20 MB upload limit")
                }
                var fileName = skillAttachFileName(skill)
                var suffix = 2
                while (!usedNames.add(fileName)) {
                    fileName = fileName.removeSuffix("-SKILL.md") + "-$suffix-SKILL.md"
                    suffix += 1
                }
                fileName to Base64.encodeToString(bytes, Base64.NO_WRAP)
            }
        } catch (e: Exception) {
            fileError = e.message ?: "could not prepare skill files"
            emptyList()
        }

        if (fileError == null) {
            // Attach sequentially: earlier files with an empty prompt and no
            // auto-submit, the last file with the training prompt
            // auto-submitted, so all skills land in one message.
            val lastIndex = prepared.size - 1
            for ((index, file) in prepared.withIndex()) {
                val (fileName, base64) = file
                val isLast = index == lastIndex
                val js = TransferSkillsJs.buildUploadLocalFileJs(
                    fileName = fileName,
                    mimeType = "text/markdown",
                    base64Data = base64,
                    prompt = if (isLast) trainingPrompt else "",
                    autoSubmit = isLast,
                )
                val res = evalJson(account.id, js, timeoutMs = 30_000L)
                when {
                    res.boolField("ok") -> {
                        if (isLast &&
                            (!res.boolField("promptInjected") || !res.boolField("submitScheduled"))
                        ) {
                            fileError = "the training prompt could not be placed in the composer"
                            break
                        }
                    }
                    res != null -> {
                        val detail = res.stringField("error").ifEmpty { "unknown error" }
                        fileError = if (res.boolField("attachmentRejected")) {
                            "$fileName was rejected by Muse ($detail)"
                        } else {
                            "attaching $fileName failed ($detail)"
                        }
                        break
                    }
                    else -> {
                        // No answer from the page. Only the last file can
                        // have submitted, so only that case is ambiguous.
                        ambiguousSubmit = isLast
                        fileError = "the chat page did not respond while attaching $fileName"
                        break
                    }
                }
                if (!isLast) delay(600L)
            }
        }

        if (fileError == null) {
            // The upload script schedules the send ~700 ms out; wait for it
            // so success means the message was actually submitted.
            delay(900L)
            return "Attached skill(s) $joinedNames to the current chat as file(s) and asked Muse to learn them."
        }

        if (ambiguousSubmit) {
            // The final attach may have submitted even though its result was
            // lost. If the training message is now in the chat, treat it as
            // a file success instead of sending the content fallback as well.
            delay(900L)
            if (probeChatState(account.id).intField("skillsMarkers") > baselineMarkers) {
                return "Attached skill(s) $joinedNames to the current chat as file(s) and asked Muse to learn them."
            }
        }

        // Content fallback: send the full skill text in the message itself.
        // Files attached before the failure may still ride along unsubmitted
        // in the composer; that duplication is harmless, never loss.
        val contentPrompt = buildSkillAttachContentPrompt(skills)
        val res = evalJson(
            account.id,
            TransferSkillsJs.buildInjectComposerJs(contentPrompt, autoSubmit = true),
            timeoutMs = 30_000L,
        )
        return when {
            res.boolField("ok") ->
                "Sent skill(s) $joinedNames to the current chat as message content because file attachment was not available ($fileError)."
            res != null -> {
                val detail = res.stringField("error").ifEmpty { "unknown error" }
                throw IllegalStateException(
                    "Could not attach skill(s) $joinedNames: file attachment failed ($fileError) and sending the skill content also failed ($detail). Open the chat, check the composer, and try again."
                )
            }
            else -> throw IllegalStateException(
                "Could not attach skill(s) $joinedNames: file attachment failed ($fileError) and the chat page did not respond to the content fallback, so it is unclear whether the skills were sent. Check the current chat before retrying to avoid sending them twice."
            )
        }
    }

    // ------------------------------------------------------------------
    // Muse Network projects
    // ------------------------------------------------------------------

    private fun createNetworkProject(): String {
        val now = System.currentTimeMillis()
        val members = appState.accounts.take(2).mapIndexed { index, account ->
            NetworkMember(
                accountId = account.id,
                alias = account.alias,
                role = if (index == 1) NETWORK_ROLE_INTEGRATOR else NETWORK_ROLE_WORKER,
            )
        }
        val project = NetworkProject(
            id = "net-project-${UUID.randomUUID()}",
            name = "Project ${appState.networkProjects.size + 1}",
            members = members,
            createdAtMs = now,
            updatedAtMs = now,
        ).withLog("Project created. Edit the team, goal, and tasks, then run it.", now)
        persist(appState.copy(networkProjects = appState.networkProjects + project))
        return project.id
    }

    private fun updateNetworkProject(project: NetworkProject) {
        if (networkEngine.busyProjectId() == project.id) {
            showMessage("This project is running. Pause or cancel it before editing the team or task board.")
            return
        }
        // Refresh member aliases from the live account profiles so renames
        // are reflected on the board and in dispatch prompts.
        val refreshed = project.copy(
            members = project.members.map { member ->
                val account = appState.accounts.firstOrNull { it.id == member.accountId }
                if (account != null) member.copy(alias = account.alias) else member
            }
        )
        persist(
            appState.copy(
                networkProjects = appState.networkProjects.map {
                    if (it.id == project.id) refreshed else it
                }
            )
        )
        showMessage("Project saved")
    }

    private fun deleteNetworkProject(projectId: String) {
        if (networkEngine.busyProjectId() == projectId) {
            showMessage("This project is running. Pause or cancel it before deleting it.")
            return
        }
        val project = appState.networkProjects.firstOrNull { it.id == projectId } ?: return
        persist(
            appState.copy(
                networkProjects = appState.networkProjects.filterNot { it.id == projectId }
            )
        )
        showMessage("Deleted project \"${project.name.ifBlank { "Untitled project" }}\"")
    }

    private fun retryNetworkTaskFromUi(projectId: String, taskId: String) {
        val now = System.currentTimeMillis()
        persist(
            appState.copy(
                networkProjects = appState.networkProjects.map {
                    if (it.id == projectId) retryNetworkTask(it, taskId, now) else it
                }
            )
        )
        if (networkEngine.busyProjectId() != projectId) {
            showMessage("Task reset for retry. Resume the project to run it.")
        }
    }

    private fun reassignNetworkTaskFromUi(projectId: String, taskId: String, accountId: String) {
        val now = System.currentTimeMillis()
        persist(
            appState.copy(
                networkProjects = appState.networkProjects.map {
                    if (it.id == projectId) reassignNetworkTask(it, taskId, accountId, now) else it
                }
            )
        )
    }

    private fun openExternalTrustedUrl(url: String) {
        if (!WebDavSync.isTrustedUrl(url)) {
            showMessage("Blocked untrusted update URL")
            return
        }
        try {
            startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
        } catch (_: Exception) {
            showMessage("No browser app found to open link")
        }
    }
}
