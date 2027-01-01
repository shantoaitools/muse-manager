use crate::crypto_backup::{
  decrypt_backup_envelope, encrypt_backup_payload, extract_email_hint_from_cookies,
  format_cookies_export, is_muse_allowed_cookie_domain, normalize_account_proxy,
  parse_cookie_input, parse_legacy_chrome_export, pull_encrypted_webdav, push_encrypted_webdav,
  summarize_cookie_expiry, test_proxy_connection, test_webdav_connection,
};
use crate::group_engine::{
  build_commander_stage_instruction, build_discussion_round_instruction, build_group_member_prompt,
  build_review_stage_instruction, evaluate_account_quota, execute_local_cli_turn,
  execute_openai_api_turn, execute_plugin_webhook, is_valid_group_image_data_url,
  parse_at_mentions, parse_skill_markdown, scan_local_skills_directory, serialize_skill_markdown,
  slugify_skill_name, summarize_latest_round, validate_custom_plugin_manifest, AccountQuotaEval,
  EligibleMember,
};
use crate::models::{
  ensure_builtin_plugins, generate_random_hex, migrate_legacy_default_skills,
  migrate_legacy_quick_prompts, generate_relay_e2ee_key, load_store,
  merge_site_adapters, now_ms, resolve_adapter_for_host, save_store_atomic, AccountBotState,
  AccountPageError, BackupPayload, CookieSpec, DownloadItemRecord, ExternalAgentRecord,
  GroupChatAttachment, GroupChatMessage, GroupChatRecord, GroupMemberRole, GroupQuoteRef,
  GroupSharedSkill, ManagerSnapshot, MemberKey, MuseAccountRecord, MuseCodeProviderRecord,
  NetworkActivityEntry, NetworkMember, NetworkProject, NetworkTask,
  MuseStoreFile, PluginSlashCommand, QuickPromptRecord, QuotaDetail, RelayState,
  RelayVaultAccountProfile, RelayVaultConfig, RelayVaultEmergencyTask, RelayVaultStatus,
  SiteAdapterConfig, SiteAdaptersSnapshot, SkillRecord, SyncImportSummary, UpdateState,
  WebDavConfig, WindowBounds,
};
use crate::muse_code;
use crate::muse_scripts;
use crate::proxy_relay::{parse_authenticated_upstream, ProxyRelay};
use crate::relay_vault;
use crate::updater::{download_and_launch_windows_installer, fetch_latest_github_release};
use tauri_plugin_notification::NotificationExt;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet, VecDeque};
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tauri::webview::cookie::{time::OffsetDateTime, Cookie as WebCookie, Expiration, SameSite};
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager};
use tokio::sync::{Mutex, Notify};
use url::Url;

const SIDEBAR_WIDTH: f64 = 284.0;
const TOP_BAR_HEIGHT: f64 = 44.0;
const ACCOUNT_SUBBAR_HEIGHT: f64 = 78.0;
const SPLIT_HEADER_HEIGHT: f64 = 32.0;
const SPLIT_DIVIDER_WIDTH: f64 = 6.0;
const MAX_WARM_VIEWS: usize = 8;
/// Largest file the Transfer import will attach in the target account.
/// Matches the 20 MB cap used by the local-bridge file upload.
const MAX_UPLOAD_BYTES: usize = 20 * 1024 * 1024;
/// Most skills one "attachSkillsToActiveChat" call may attach at once.
const MAX_SKILLS_PER_ATTACH: usize = 8;

/// Exact prompt Transfer sends in the current chat to make Muse produce one
/// complete export file of only that chat.
const TRANSFER_EXPORT_PROMPT: &str = r#"[Muse Manager Transfer] Please create ONE complete export/backup file of ONLY this specific chat and attach it to your reply as a downloadable file.

Requirements:
- Cover this chat from the very beginning to now: the full transcript (every user and assistant message), all decisions, files/attachments shared or produced, current progress, pending items, blockers, and the exact next step. Do not include any other chat or account-wide data.
- Prefer a single .zip named muse-chat-transfer-<short-topic>.zip containing chat-export.md (progress summary, decisions, pending items, and the exact next step at the top, then the full transcript), manifest.md, and attachments/ with copies of every file/attachment you can include. If a .zip is not possible, attach one .md file using the same name pattern, containing everything and explicitly listing anything you could not include and why.
- Attach the file to this reply and add only a one-line confirmation naming the file. Do not ask follow-up questions."#;

/// Exact prompt Transfer sends with the export file attached in a new chat in
/// the target account.
const TRANSFER_IMPORT_PROMPT: &str = "[Muse Manager Transfer] Import and read the attached complete chat export file. It contains the full previous chat, its files/attachments, decisions, progress, pending items, and the exact next step. Understand what was being worked on and how far it progressed, briefly confirm what you understood and the next step, then continue from exactly where the previous chat left off. Do not restart work that is already done.";

/// Reports whether the target account page has loaded far enough (composer
/// present, not still loading) for the Transfer import attach step.
const TRANSFER_PAGE_READY_JS: &str = r#"(() => {
  try {
    const comp = Array.from(document.querySelectorAll('textarea, [contenteditable="true"], [role="textbox"]'))
      .find((el) => {
        const r = el.getBoundingClientRect();
        return r.width >= 80 && r.height >= 14 && !el.closest('header, nav');
      });
    return JSON.stringify({
      href: location.href,
      readyState: document.readyState,
      hasComposer: Boolean(comp)
    });
  } catch (_) {
    return JSON.stringify({ href: location.href, readyState: document.readyState, hasComposer: false });
  }
})();"#;

/// Reports the page's own current URL (the native WebView2 URL can stay on
/// the root during SPA navigation).
const CURRENT_HREF_JS: &str =
  "JSON.stringify({ href: location.href, readyState: document.readyState });";

/// Stage insets measured by the manager webview, in CSS pixels, together
/// with the CSS viewport they were measured in. WebView2 scales the manager
/// UI for the Windows text-size setting (and page zoom), which shrinks the
/// CSS viewport without changing the window's logical size, so CSS values
/// convert back with window_size / viewport_size.
#[derive(Debug, Clone, Copy)]
struct MeasuredStageLayout {
  sidebar_width: Option<f64>,
  stage_top: Option<f64>,
  top_bar_height: Option<f64>,
  viewport_width: f64,
  viewport_height: f64,
}
const AUTO_ROUTE_COOLDOWN_MS: i64 = 45_000;
/// How long a warm account view must have been in the background before a
/// switch back to it triggers a wake + health check. Matches the idle
/// threshold after which background views are reclaimed, so a view that
/// survived eviction (pause setting off, working, split pane) still gets
/// checked once it has been away just as long.
const RESTORE_IDLE_THRESHOLD_MS: i64 = 4 * 60 * 1000;
/// Minimum gap between restore checks for one account, so rapid switching
/// or a persistently failing page can never turn into a reload loop.
const RESTORE_COOLDOWN_MS: i64 = 90_000;
/// Waits after each restore reload attempt before re-checking health.
const RESTORE_BACKOFF_MS: [u64; 3] = [2_000, 5_000, 12_000];
/// Foreground watchdog grace: the exact error-boundary page must still be
/// showing this long after first detection (the fast watchdog probes
/// every 1s, so at least two sightings) before it reloads. Switch-back
/// detection is immediate instead: the page was already settled while away.
const ERROR_BOUNDARY_GRACE_MS: i64 = 800;
/// How long a working / needs-auth flag may veto recovery of the exact
/// error-boundary page. That page has no composer and no chat, so a real
/// generation or approval prompt cannot be on it: the flag is necessarily
/// stale (a leftover aria-busy shell, stop button, or approval helper
/// matching dead DOM) and must not block recovery forever. The probe
/// already clears these flags on the exact page; this is the native
/// backstop for a stuck bot-state / older probe result.
const ERROR_BOUNDARY_STUCK_WORKING_MS: i64 = 2_500;
/// Same backstop for native busy flags (Transfer / Skills / Muse Network /
/// group turn / sync): a flow still claiming the account this long after
/// the page crashed to the error boundary cannot be making progress in a
/// page with no composer, so recovery may proceed (still bounded).
const ERROR_BOUNDARY_STUCK_BUSY_MS: i64 = 10_000;
/// Consecutive watchdog probe failures (eval timeout / dead JS) on the
/// shown account before the bounded restore sequence is started anyway:
/// a page that cannot even answer the health probe is not healthy.
const ERROR_BOUNDARY_PROBE_FAILURE_LIMIT: u32 = 3;
/// A restore sequence runs bounded sleeps/evals only; one still marked
/// in-progress after this long is wedged and must not suppress recovery
/// for the rest of the session.
const RESTORE_IN_PROGRESS_STALE_MS: i64 = 180_000;

/// What the error-boundary watchdog/switch-back check should do with one
/// health-probe result.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ErrorBoundaryDecision {
  /// Not the error-boundary page (healthy chat, still loading, other page).
  Ignore,
  /// Error page, but working / needs-auth / draft / busy with Transfer,
  /// Skills attach, Muse Network, or a group turn: never reload.
  Protected,
  /// Error page seen; waiting out the foreground grace period.
  Wait,
  /// A bounded recovery sequence already exhausted recently; cooling down.
  Cooldown,
  Reload,
}

/// Pure decision for the exact "Something went wrong" / "Application Error"
/// error-boundary page (short page, heading line, no composer, no chat).
/// Reload when the exhausted-cooldown has passed and either this is a
/// switch-back (immediate) or the foreground grace period has elapsed
/// since first sighting of this episode.
///
/// Protection is split in two:
/// - Hard protection never expires: a typed draft, a sign-in/blocked page,
///   or a page that still has a composer/chat (a real working chat that
///   merely contains the phrase is never reloaded).
/// - Soft protection expires: working / needs-auth / native busy flags on
///   a page with no composer and no chat cannot describe real work in
///   that page, so after a bounded age (measured from the episode's
///   first sighting, which the caller keeps across Protected sightings)
///   they stop vetoing recovery instead of blocking it forever.
fn error_boundary_decision(
  health: &Value,
  busy: bool,
  first_seen_ms: Option<i64>,
  exhausted_until_ms: i64,
  now_ms: i64,
  immediate: bool,
) -> ErrorBoundaryDecision {
  let flag = |key: &str| health.get(key).and_then(|v| v.as_bool()).unwrap_or(false);
  if !flag("errorBoundary") {
    return ErrorBoundaryDecision::Ignore;
  }
  let state = health.get("state").and_then(|v| v.as_str()).unwrap_or("");
  let reason = health.get("reason").and_then(|v| v.as_str()).unwrap_or("");
  // Hard protection: never reload a draft, a sign-in/blocked page, or a
  // page whose composer/chat is still alive.
  if flag("draft")
    || reason == "draft"
    || reason == "blocked"
    || reason == "sign_in"
    || flag("hasComposer")
    || flag("hasChat")
  {
    return ErrorBoundaryDecision::Protected;
  }
  let episode_age_ms = first_seen_ms.map(|first| now_ms - first);
  // Soft protection with a bounded lifetime (see above).
  let soft_protected = flag("protected") || flag("working") || flag("needsAuth");
  if soft_protected || busy {
    let limit = if busy {
      ERROR_BOUNDARY_STUCK_BUSY_MS
    } else {
      ERROR_BOUNDARY_STUCK_WORKING_MS
    };
    match episode_age_ms {
      Some(age) if age >= limit => {}
      _ => return ErrorBoundaryDecision::Protected,
    }
  }
  if health.get("readyState").and_then(|v| v.as_str()) == Some("loading") {
    // Still loading after a load/switch: wait out the grace period with
    // the episode clock running, so a document stuck in "loading" on the
    // error page is reloaded instead of ignored forever.
    match episode_age_ms {
      Some(age) if age >= ERROR_BOUNDARY_GRACE_MS => {}
      _ => return ErrorBoundaryDecision::Wait,
    }
  }
  let reloadable = (state == "unhealthy" && reason == "error_page")
    || (state == "protected" && (reason == "working" || reason == "needs_auth"));
  if !reloadable {
    // Sign-in page or some other classification a reload cannot fix.
    return ErrorBoundaryDecision::Ignore;
  }
  if exhausted_until_ms > now_ms {
    return ErrorBoundaryDecision::Cooldown;
  }
  if immediate {
    return ErrorBoundaryDecision::Reload;
  }
  match episode_age_ms {
    Some(age) if age >= ERROR_BOUNDARY_GRACE_MS => ErrorBoundaryDecision::Reload,
    _ => ErrorBoundaryDecision::Wait,
  }
}

struct WarmEntry {
  account_id: String,
  webview_label: String,
  ready: bool,
  is_foreground: bool,
  last_used_ms: i64,
  /// When this view last went to the background (hidden/suspended), or
  /// None while it is in the foreground. Idle eviction and the switch-back
  /// health check both measure from here, not from when the account was
  /// selected, so a long session is not evicted seconds after switching
  /// away from it.
  background_since_ms: Option<i64>,
}

/// Snapshot of the latest chat Transfer job, reported to the mobile relay
/// via relay.transferStatus. Status is "running", "succeeded", or "failed";
/// the absence of a job is reported as "idle".
#[derive(Clone)]
struct TransferJobState {
  id: String,
  status: String,
  message: String,
  source_account_id: Option<String>,
  target_account_id: Option<String>,
  target_alias: Option<String>,
  export_path: Option<String>,
  export_filename: Option<String>,
  started_at_ms: i64,
  updated_at_ms: i64,
  finished_at_ms: Option<i64>,
}

enum NetworkDispatchOutcome {
  Done(String),
  Blocked(String),
  Failed(String, String),
  Cancelled,
}

struct InnerState {
  user_data_dir: PathBuf,
  store_path: PathBuf,
  skills_dir: PathBuf,
  store: MuseStoreFile,
  active_section: String,
  active_account_id: Option<String>,
  active_group_id: Option<String>,
  modal_open: bool,
  sidebar_collapsed: bool,
  mini_mode: bool,
  measured_layout: Option<MeasuredStageLayout>,
  pre_mini_size: Option<(f64, f64)>,
  split_secondary_account_id: Option<String>,
  split_ratio: f64,
  active_zoom: HashMap<String, f64>,
  notice: Option<String>,
  update_state: UpdateState,
  warm_pool: HashMap<String, WarmEntry>,
  /// Last known muse.ai URL per account (in-memory), captured while the
  /// account is probed and before its view is evicted/closed, so a cold
  /// recreate returns to the chat the user was in instead of home.
  last_account_urls: HashMap<String, String>,
  /// Accounts whose view became foreground after a long background stay
  /// outside ensure_account_view (modal close, layout recompute); the
  /// probe loop drains this and starts their restore check.
  pending_restore_checks: HashSet<String>,
  /// Accounts that returned to the foreground after a short absence; the
  /// probe loop checks them for the exact error-boundary page, which is
  /// recovered on switch-back regardless of how long they were away.
  pending_error_page_checks: HashSet<String>,
  restore_in_progress: HashSet<String>,
  /// When each in-progress restore sequence started, so a wedged sequence
  /// can be recognised as stale and stopped from suppressing recovery.
  restore_started_ms: HashMap<String, i64>,
  restore_cooldown_until_ms: HashMap<String, i64>,
  /// Foreground watchdog episode state: when the error-boundary page was
  /// first seen on the shown account (kept across Protected/Cooldown
  /// sightings so stuck soft-protection flags age out), until when a
  /// just-exhausted recovery sequence suppresses another one (same
  /// cooldown as restore checks), and how many consecutive watchdog
  /// probes went unanswered.
  error_boundary_first_seen_ms: HashMap<String, i64>,
  error_boundary_exhausted_until_ms: HashMap<String, i64>,
  error_boundary_probe_failures: HashMap<String, u32>,
  account_errors: HashMap<String, String>,
  account_bot_states: HashMap<String, String>,
  account_auto_approve_counts: HashMap<String, u32>,
  account_video_limit_hits: HashSet<String>,
  last_notified_at_ms: HashMap<String, i64>,
  syncing_account_ids: HashSet<String>,
  typed_email_hints: HashMap<String, String>,
  busy_members: HashSet<String>,
  in_flight_group_counts: HashMap<String, usize>,
  active_member_turns: HashSet<String>,
  group_run_gen: HashMap<String, u64>,
  group_cancel_flags: HashMap<String, (Arc<AtomicBool>, Arc<Notify>)>,
  cooldown_until_ms: HashMap<String, i64>,
  video_cooldown_until_ms: HashMap<String, i64>,
  message_turn_gen: HashMap<String, u64>,
  last_assigned_ms: HashMap<String, i64>,
  sticky_channel_account: HashMap<String, MemberKey>,
  group_context_synced: HashMap<String, String>,
  downloads: Vec<DownloadItemRecord>,
  /// True while a Transfer (export this chat, import it into another
  /// account) is running; rejects concurrent transfers.
  transfer_in_progress: bool,
  /// Latest Transfer job (desktop- or mobile-relay-initiated), kept after
  /// it finishes so relay.transferStatus can report the final result to a
  /// phone that reconnects or reloads mid-transfer. In-memory only.
  transfer_job: Option<TransferJobState>,
  /// True while skills are being attached to the active chat; rejects a
  /// second concurrent attach (and a Transfer, which also drives the
  /// composer) so the two flows cannot interleave in one chat.
  attach_skills_in_progress: bool,
  /// Muse Network engine guards: one run loop and one planning job per
  /// project, plus the accounts a network dispatch is currently driving
  /// (Transfer/Skills attach refuse those accounts).
  network_running_projects: HashSet<String>,
  network_planning_projects: HashSet<String>,
  network_active_accounts: HashSet<String>,
  relay_state: RelayState,
  relay_vault_status: RelayVaultStatus,
  relay_vault_cooldowns: HashMap<String, i64>,
  relay_vault_latched_accounts: HashSet<String>,
  dispatched_emergency_files: VecDeque<String>,
  relay_vault_last_scan_ms: i64,
  proxy_relays: HashMap<String, ProxyRelay>,
  window_bounds_save_seq: u64,
  window_bounds_dirty: bool,
  sidebar_anim_gen: Arc<std::sync::atomic::AtomicU64>,
  sidebar_left_x10: Arc<std::sync::atomic::AtomicU64>,
}

struct PendingDownloadEntry {
  id: String,
  url: String,
  dest: PathBuf,
}

#[derive(Default)]
struct DownloadTracker {
  pending: VecDeque<PendingDownloadEntry>,
  finished: HashMap<String, (PathBuf, bool)>,
}

pub struct AppManager {
  inner: Mutex<InnerState>,
  relay_vault_sem: Arc<tokio::sync::Semaphore>,
  usage_tracker: Arc<crate::usage::UsageTracker>,
  muse_code_proxy: Arc<crate::muse_code_proxy::MuseCodeProxyServer>,
  mcp_gateway: Arc<crate::mcp_gateway::McpGatewayServer>,
  minimize_to_tray_flag: AtomicBool,
  download_dir_cache: std::sync::RwLock<String>,
  download_tracker: std::sync::Mutex<DownloadTracker>,
  relay_media_cache: std::sync::Mutex<HashMap<String, String>>,
  layout_watchdog_seq: std::sync::atomic::AtomicU64,
}

fn is_safe_account_id(id: &str) -> bool {
  !id.is_empty()
    && id.len() <= 64
    && id
      .bytes()
      .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn remap_member_key_account_id(mk: &mut MemberKey, remapped: &HashMap<String, String>) {
  if mk.kind == "muse" {
    if let Some(new_id) = remapped.get(&mk.id) {
      mk.id = new_id.clone();
    }
  }
}

fn remap_group_chat_account_ids(g: &mut GroupChatRecord, remapped: &HashMap<String, String>) {
  if remapped.is_empty() {
    return;
  }
  for m in &mut g.members {
    remap_member_key_account_id(m, remapped);
  }
  for r in &mut g.member_roles {
    remap_member_key_account_id(&mut r.member, remapped);
  }
  for msg in &mut g.messages {
    if let Some(ref mut sender) = msg.sender {
      remap_member_key_account_id(sender, remapped);
    }
    for t in &mut msg.targets {
      remap_member_key_account_id(t, remapped);
    }
  }
  if !g.thread_bindings.is_empty() {
    let old_bindings = std::mem::take(&mut g.thread_bindings);
    for (k, v) in old_bindings {
      if let Some(old_id) = k.strip_prefix("muse:") {
        if let Some(new_id) = remapped.get(old_id) {
          g.thread_bindings.insert(format!("muse:{new_id}"), v);
          continue;
        }
      }
      g.thread_bindings.insert(k, v);
    }
  }
}

fn safe_profile_dir(user_data_dir: &std::path::Path, account_id: &str) -> Result<PathBuf, String> {
  if !is_safe_account_id(account_id) {
    return Err("Invalid account ID".into());
  }
  let profiles_root = user_data_dir.join("profiles");
  let _ = fs::create_dir_all(&profiles_root);
  let target = profiles_root.join(account_id);
  if target.parent() != Some(profiles_root.as_path()) {
    return Err("Account data directory path is out of bounds".into());
  }
  Ok(target)
}

fn is_safe_external_http_url(raw: &str) -> bool {
  url::Url::parse(raw.trim())
    .ok()
    .map(|u| matches!(u.scheme(), "http" | "https") && u.host_str().map(|h| !h.is_empty()).unwrap_or(false))
    .unwrap_or(false)
}

impl AppManager {
  pub fn new(app_version: &str) -> Self {
    let base = dirs::data_dir()
      .unwrap_or_else(|| PathBuf::from("."))
      .join("MuseSwitcher");
    let skills_dir = base.join("skills");
    let _ = fs::create_dir_all(&skills_dir);
    let store_path = base.join("muse-switcher-store.json");
    let mut store = load_store(&store_path);
    // Muse Network: a run cannot survive an app restart. Park interrupted
    // runs as paused and reset in-flight tasks to pending so Resume
    // re-dispatches them honestly instead of faking completion.
    {
      let mut recovered = false;
      for project in store.network_projects.iter_mut() {
        if project.status == "running" {
          project.status = "paused".into();
          for task in project.tasks.iter_mut() {
            if task.status == "running" {
              task.status = "pending".into();
              task.error = String::new();
            }
          }
          project.activity_log.push(NetworkActivityEntry {
            at_ms: now_ms(),
            message: "Run interrupted by an app restart; it is paused. Resume to continue — in-flight tasks were reset to pending."
              .into(),
          });
          recovered = true;
        }
      }
      if recovered {
        save_store_atomic(&store, &store_path);
      }
    }
    let usage_tracker = Arc::new(crate::usage::UsageTracker::new(&base));
    let muse_code_proxy = Arc::new(crate::muse_code_proxy::MuseCodeProxyServer::new(
      Arc::clone(&usage_tracker),
    ));
    let mcp_gateway = Arc::new(crate::mcp_gateway::McpGatewayServer::new());
    let active_account_id = store
      .last_active_account_id
      .clone()
      .filter(|id| store.accounts.iter().any(|a| &a.id == id))
      .or_else(|| store.accounts.first().map(|a| a.id.clone()));
    let active_group_id = store.group_chats.first().map(|g| g.id.clone());

    let minimize_to_tray_flag = AtomicBool::new(store.settings.minimize_to_tray);
    let download_dir_cache = std::sync::RwLock::new(store.settings.download_dir.clone());
    Self {
      relay_vault_sem: Arc::new(tokio::sync::Semaphore::new(1)),
      usage_tracker,
      muse_code_proxy,
      mcp_gateway,
      minimize_to_tray_flag,
      download_dir_cache,
      download_tracker: std::sync::Mutex::new(DownloadTracker::default()),
      relay_media_cache: std::sync::Mutex::new(HashMap::new()),
      layout_watchdog_seq: std::sync::atomic::AtomicU64::new(0),
      inner: Mutex::new(InnerState {
        user_data_dir: base,
        store_path,
        skills_dir,
        store,
        active_section: "accounts".into(),
        active_account_id,
        active_group_id,
        modal_open: false,
        sidebar_collapsed: false,
        mini_mode: false,
        measured_layout: None,
        pre_mini_size: None,
        split_secondary_account_id: None,
        split_ratio: 0.5,
        active_zoom: HashMap::new(),
        notice: None,
        update_state: UpdateState::initial(app_version),
        warm_pool: HashMap::new(),
        last_account_urls: HashMap::new(),
        pending_restore_checks: HashSet::new(),
        pending_error_page_checks: HashSet::new(),
        restore_in_progress: HashSet::new(),
        restore_started_ms: HashMap::new(),
        restore_cooldown_until_ms: HashMap::new(),
        error_boundary_first_seen_ms: HashMap::new(),
        error_boundary_exhausted_until_ms: HashMap::new(),
        error_boundary_probe_failures: HashMap::new(),
        account_errors: HashMap::new(),
        account_bot_states: HashMap::new(),
        account_auto_approve_counts: HashMap::new(),
        account_video_limit_hits: HashSet::new(),
        last_notified_at_ms: HashMap::new(),
        syncing_account_ids: HashSet::new(),
        typed_email_hints: HashMap::new(),
        busy_members: HashSet::new(),
        in_flight_group_counts: HashMap::new(),
        active_member_turns: HashSet::new(),
        group_run_gen: HashMap::new(),
        group_cancel_flags: HashMap::new(),
        cooldown_until_ms: HashMap::new(),
        video_cooldown_until_ms: HashMap::new(),
        message_turn_gen: HashMap::new(),
        last_assigned_ms: HashMap::new(),
        sticky_channel_account: HashMap::new(),
        group_context_synced: HashMap::new(),
        downloads: Vec::new(),
        transfer_in_progress: false,
        transfer_job: None,
        attach_skills_in_progress: false,
        network_running_projects: HashSet::new(),
        network_planning_projects: HashSet::new(),
        network_active_accounts: HashSet::new(),
        relay_state: RelayState::idle(17420),
        relay_vault_status: RelayVaultStatus::default(),
        relay_vault_cooldowns: HashMap::new(),
        relay_vault_latched_accounts: HashSet::new(),
        dispatched_emergency_files: VecDeque::new(),
        relay_vault_last_scan_ms: 0,
        proxy_relays: HashMap::new(),
        window_bounds_save_seq: 0,
        window_bounds_dirty: false,
        sidebar_anim_gen: Arc::new(std::sync::atomic::AtomicU64::new(0)),
        sidebar_left_x10: Arc::new(std::sync::atomic::AtomicU64::new(u64::MAX)),
      }),
    }
  }

  pub fn minimize_to_tray_enabled_fast(&self) -> bool {
    self.minimize_to_tray_flag.load(Ordering::Relaxed)
  }

  pub fn saved_window_bounds_sync(&self) -> Option<WindowBounds> {
    self
      .inner
      .try_lock()
      .ok()
      .and_then(|st| st.store.settings.window_bounds.clone())
  }

  pub fn flush_window_bounds_sync(&self, app: &AppHandle) {
    let Ok(mut st) = self.inner.try_lock() else {
      return;
    };
    if !st.mini_mode {
      if let Some(win) = app.get_window("main") {
        if !win.is_minimized().unwrap_or(false) && win.is_visible().unwrap_or(true) {
          let maximized = win.is_maximized().unwrap_or(false);
          let next_opt = if maximized {
            Some(if let Some(mut existing) = st.store.settings.window_bounds.clone() {
              existing.maximized = true;
              existing
            } else {
              WindowBounds {
                x: 100,
                y: 80,
                width: 1360,
                height: 880,
                maximized: true,
              }
            })
          } else if let (Ok(pos), Ok(size)) = (win.outer_position(), win.inner_size()) {
            if size.width >= 980 && size.height >= 640 && pos.x > -10000 && pos.y > -10000 {
              Some(WindowBounds {
                x: pos.x,
                y: pos.y,
                width: size.width,
                height: size.height,
                maximized: false,
              })
            } else {
              None
            }
          } else {
            None
          };
          if let Some(next) = next_opt {
            if st.store.settings.window_bounds.as_ref() != Some(&next) {
              st.store.settings.window_bounds = Some(next);
              st.window_bounds_dirty = true;
            }
          }
        }
      }
    }
    if st.window_bounds_dirty {
      st.window_bounds_save_seq = st.window_bounds_save_seq.wrapping_add(1);
      save_store_atomic(&st.store, &st.store_path);
      st.window_bounds_dirty = false;
    }
  }

  pub async fn save_window_bounds_from_window(&self, app: &AppHandle, flush_now: bool) {
    let Some(win) = app.get_window("main") else {
      return;
    };
    if win.is_minimized().unwrap_or(false) || !win.is_visible().unwrap_or(true) {
      return;
    }
    let maximized = win.is_maximized().unwrap_or(false);
    let (next_bounds, seq) = {
      let mut st = self.inner.lock().await;
      if st.mini_mode {
        return;
      }
      let next = if maximized {
        if let Some(mut existing) = st.store.settings.window_bounds.clone() {
          existing.maximized = true;
          existing
        } else {
          WindowBounds {
            x: 100,
            y: 80,
            width: 1360,
            height: 880,
            maximized: true,
          }
        }
      } else {
        let Ok(pos) = win.outer_position() else {
          return;
        };
        let Ok(size) = win.inner_size() else {
          return;
        };
        if size.width < 980 || size.height < 640 || pos.x <= -10000 || pos.y <= -10000 {
          return;
        }
        WindowBounds {
          x: pos.x,
          y: pos.y,
          width: size.width,
          height: size.height,
          maximized: false,
        }
      };
      let unchanged = st.store.settings.window_bounds.as_ref() == Some(&next);
      if unchanged && (!flush_now || !st.window_bounds_dirty) {
        return;
      }
      st.store.settings.window_bounds = Some(next.clone());
      st.window_bounds_dirty = true;
      st.window_bounds_save_seq = st.window_bounds_save_seq.wrapping_add(1);
      (next, st.window_bounds_save_seq)
    };
    if !flush_now {
      tokio::time::sleep(Duration::from_millis(600)).await;
    }
    let mut st = self.inner.lock().await;
    if st.window_bounds_dirty
      && st.window_bounds_save_seq == seq
      && st.store.settings.window_bounds.as_ref() == Some(&next_bounds)
    {
      save_store_atomic(&st.store, &st.store_path);
      st.window_bounds_dirty = false;
    }
  }

  fn make_snapshot_locked(
    &self,
    st: &InnerState,
  ) -> ManagerSnapshot {
    let adapters = merge_site_adapters(&st.store.site_adapter_overrides);
    let ov_json = if st.store.site_adapter_overrides.is_empty() {
      String::new()
    } else {
      serde_json::to_string_pretty(&st.store.site_adapter_overrides).unwrap_or_default()
    };
    ManagerSnapshot {
      platform: if cfg!(windows) {
        "win32"
      } else if cfg!(target_os = "linux") {
        "linux"
      } else {
        "darwin"
      }
      .into(),
      app_version: st.update_state.current_version.clone(),
      active_section: st.active_section.clone(),
      accounts: st.store.accounts.clone(),
      active_account_id: st.active_account_id.clone(),
      warm_account_ids: st
        .warm_pool
        .iter()
        .filter(|(k, e)| e.ready || Some((*k).clone()) == st.active_account_id)
        .map(|(k, _)| k.clone())
        .collect(),
      account_errors: st
        .account_errors
        .iter()
        .map(|(k, v)| AccountPageError {
          account_id: k.clone(),
          message: v.clone(),
        })
        .collect(),
      account_bot_states: {
        let mut all_ids: HashSet<String> = st.account_bot_states.keys().cloned().collect();
        for k in st.account_auto_approve_counts.keys() {
          all_ids.insert(k.clone());
        }
        for k in &st.account_video_limit_hits {
          all_ids.insert(k.clone());
        }
        all_ids
          .into_iter()
          .map(|k| AccountBotState {
            status: st.account_bot_states.get(&k).cloned().unwrap_or_else(|| "idle".into()),
            auto_approve_count: st.account_auto_approve_counts.get(&k).copied(),
            video_limit_hit: if st.account_video_limit_hits.contains(&k) { Some(true) } else { None },
            account_id: k,
          })
          .collect()
      },
      syncing_account_ids: st.syncing_account_ids.iter().cloned().collect(),
      group_chats: st.store.group_chats.clone(),
      active_group_id: st.active_group_id.clone(),
      network_projects: st.store.network_projects.clone(),
      external_agents: st.store.external_agents.clone(),
      muse_code_providers: st.store.muse_code_providers.clone(),
      muse_code_status: Some(muse_code::read_status(
        &st.store.muse_code_providers,
        st.store.active_muse_code_provider_id.as_deref(),
        Some(self.muse_code_proxy.status()),
      )),
      usage_ledger: Some(self.usage_tracker.snapshot()),
      skills: st.store.skills.clone(),
      plugins: st.store.plugins.clone(),
      quick_prompts: st.store.quick_prompts.clone(),
      site_adapters: SiteAdaptersSnapshot {
        adapters,
        has_overrides: !st.store.site_adapter_overrides.is_empty(),
        override_json: ov_json,
      },
      settings: st.store.settings.clone(),
      global_shortcut_active: false,
      global_shortcut_error: None,
      notice: st.notice.clone(),
      user_data_dir: st.user_data_dir.to_string_lossy().to_string(),
      skills_dir: st.skills_dir.to_string_lossy().to_string(),
      update_state: st.update_state.clone(),
      downloads: st.downloads.clone(),
      relay_state: st.relay_state.clone(),
      relay_vault_status: Some(st.relay_vault_status.clone()),
    }
  }

  fn emit_snapshot_value(app: &AppHandle, snap: &ManagerSnapshot) {
    if let Some(mgr_wv) = app.get_webview("manager") {
      if let Ok(json) = serde_json::to_string(snap) {
        let js = format!("window.__museOnSnapshot && window.__museOnSnapshot({json});");
        let _ = mgr_wv.eval(&js);
      }
    }
  }

  async fn emit_snapshot(&self, app: &AppHandle) -> ManagerSnapshot {
    let snap = {
      let st = self.inner.lock().await;
      self.make_snapshot_locked(&st)
    };
    Self::emit_snapshot_value(app, &snap);
    snap
  }

  async fn persist_and_emit(&self, app: &AppHandle) -> ManagerSnapshot {
    let snap = {
      let st = self.inner.lock().await;
      save_store_atomic(&st.store, &st.store_path);
      self.make_snapshot_locked(&st)
    };
    Self::emit_snapshot_value(app, &snap);
    snap
  }

  fn stage_bounds_for_window(
    app: &AppHandle,
    sidebar_collapsed: bool,
    mini_mode: bool,
    measured: Option<MeasuredStageLayout>,
  ) -> (f64, f64, f64, f64) {
    let (win_w, win_h) = app
      .get_window("main")
      .and_then(|w| {
        let sz = w.inner_size().ok()?;
        let sf = w.scale_factor().ok().unwrap_or(1.0).max(0.5);
        Some(((sz.width as f64) / sf, (sz.height as f64) / sf))
      })
      .unwrap_or((1360.0, 880.0));
    // Prefer what the manager UI actually rendered; the constants are only
    // right at 100% text size with no page zoom. Measured CSS values convert
    // through the viewport they came from, clamped so a bogus report can't
    // push the stage off-window.
    let (fx, fy) = measured
      .map(|m| {
        (
          (win_w / m.viewport_width).clamp(0.5, 2.5),
          (win_h / m.viewport_height).clamp(0.5, 2.5),
        )
      })
      .unwrap_or((1.0, 1.0));
    let left_w = if sidebar_collapsed || mini_mode {
      0.0
    } else {
      measured
        .and_then(|m| m.sidebar_width)
        .map(|v| (v * fx).clamp(56.0, (win_w - 200.0).max(56.0)))
        .unwrap_or(SIDEBAR_WIDTH)
    };
    let top_inset = if mini_mode {
      measured
        .and_then(|m| m.top_bar_height)
        .map(|v| (v * fy).clamp(20.0, 160.0))
        .unwrap_or(TOP_BAR_HEIGHT)
    } else {
      measured
        .and_then(|m| m.stage_top)
        .map(|v| (v * fy).clamp(40.0, (win_h - 200.0).max(40.0)))
        .unwrap_or(TOP_BAR_HEIGHT + ACCOUNT_SUBBAR_HEIGHT)
    };
    let w = (win_w - left_w).max(200.0);
    let h = (win_h - top_inset).max(200.0);
    (left_w, top_inset, w, h)
  }

  fn apply_layout_locked(app: &AppHandle, st: &mut InnerState) {
    let Some(main_win) = app.get_window("main") else {
      return;
    };
    if main_win.is_minimized().unwrap_or(false) {
      return;
    }
    let (win_w, win_h) = main_win
      .inner_size()
      .ok()
      .map(|sz| {
        let sf = main_win.scale_factor().ok().unwrap_or(1.0).max(0.5);
        ((sz.width as f64) / sf, (sz.height as f64) / sf)
      })
      .unwrap_or((1360.0, 880.0));
    if win_w < 100.0 || win_h < 100.0 {
      return;
    }

    if let Some(mgr_wv) = app.get_webview("manager") {
      let _ = mgr_wv.set_bounds(tauri::Rect {
        position: LogicalPosition::new(0.0, 0.0).into(),
        size: LogicalSize::new(win_w, win_h).into(),
      });
    }

    let show_stage =
      st.active_section == "accounts" && !st.modal_open && st.active_account_id.is_some();
    let (left_w, top_inset, stage_w, stage_h) =
      Self::stage_bounds_for_window(app, st.sidebar_collapsed, st.mini_mode, st.measured_layout);
    st.sidebar_anim_gen.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    st.sidebar_left_x10.store(
      (left_w * 10.0).round().max(0.0) as u64,
      std::sync::atomic::Ordering::Relaxed,
    );
    let split_active = show_stage
      && !st.mini_mode
      && st.split_secondary_account_id.as_deref().is_some_and(|sid| {
        st.active_account_id.as_deref() != Some(sid)
          && st.store.accounts.iter().any(|a| a.id == sid)
      });

    let (pane_top, pane_h, left_pane_w, right_pane_x, right_pane_w) = if split_active {
      // The split header renders in the same scaled UI; scale its height by
      // the same factor the measured top inset implies.
      let split_header_h =
        SPLIT_HEADER_HEIGHT * (top_inset / (TOP_BAR_HEIGHT + ACCOUNT_SUBBAR_HEIGHT)).clamp(0.5, 2.5);
      let pt = top_inset + split_header_h;
      let ph = (stage_h - split_header_h).max(160.0);
      let usable_w = (stage_w - SPLIT_DIVIDER_WIDTH).max(240.0);
      let lw = (usable_w * st.split_ratio.clamp(0.28, 0.72)).round();
      let rw = (usable_w - lw).max(120.0);
      (pt, ph, lw, left_w + lw + SPLIT_DIVIDER_WIDTH, rw)
    } else {
      (top_inset, stage_h, stage_w, left_w, stage_w)
    };

    let layout_now_ms = now_ms();
    for (acc_id, entry) in st.warm_pool.iter_mut() {
      let is_primary = show_stage && st.active_account_id.as_deref() == Some(acc_id.as_str());
      let is_secondary =
        split_active && st.split_secondary_account_id.as_deref() == Some(acc_id.as_str());
      let should_show = is_primary || is_secondary;
      let Some(wv) = app.get_webview(&entry.webview_label) else {
        continue;
      };
      if should_show {
        let became_fg = !entry.is_foreground;
        let (bx, bw) = if is_secondary {
          (right_pane_x, right_pane_w)
        } else {
          (left_w, left_pane_w)
        };
        let _ = wv.set_bounds(tauri::Rect {
          position: LogicalPosition::new(bx, pane_top).into(),
          size: LogicalSize::new(bw, pane_h).into(),
        });
        let _ = wv.show();
        entry.is_foreground = true;
        if became_fg {
          // Back after a long background stay: queue a wake + health
          // check. ensure_account_view also starts one immediately on the
          // select path; the restore guard/cooldown dedupes the two.
          let background_ms = entry
            .background_since_ms
            .map(|since| layout_now_ms - since)
            .unwrap_or(0);
          // No entry.ready gate: a view whose PageLoad Finished never
          // fired must still be health-checked on return (the checks
          // themselves wait out loading pages).
          if background_ms >= RESTORE_IDLE_THRESHOLD_MS {
            st.pending_restore_checks.insert(acc_id.clone());
          } else {
            // Short absence: no full restore check, but the exact
            // error-boundary page is still recovered on switch-back.
            st.pending_error_page_checks.insert(acc_id.clone());
          }
          entry.background_since_ms = None;
          entry.last_used_ms = layout_now_ms;
        }
        let _ = wv.eval("window.__museSetBgSuspended && window.__museSetBgSuspended(false);");
        if became_fg && entry.ready {
          let _ = wv.eval(muse_scripts::FOREGROUND_RESUME_REFLOW_JS);
        }
      } else {
        let was_foreground = entry.is_foreground;
        entry.is_foreground = false;
        let is_group_working = st.busy_members.contains(&format!("muse:{acc_id}"));
        if is_group_working {
          // Keep WebView2 visible offscreen at full stage dimensions so Chromium
          // does not throttle React rendering, timers, or DOM events for background
          // group-chat workers (including Commander sub-tasks).
          let offscreen_w = stage_w.max(800.0);
          let offscreen_h = pane_h.max(600.0);
          let _ = wv.set_bounds(tauri::Rect {
            position: LogicalPosition::new(-(offscreen_w + 100.0), pane_top).into(),
            size: LogicalSize::new(offscreen_w, offscreen_h).into(),
          });
          let _ = wv.show();
          // Offscreen but actively working: not idle, not suspended.
          entry.background_since_ms = None;
          if was_foreground {
            entry.last_used_ms = layout_now_ms;
          }
          let _ = wv.eval("window.__museSetBgSuspended && window.__museSetBgSuspended(false);");
        } else {
          let _ = wv.hide();
          if was_foreground {
            // Idle time counts from leaving the foreground, so a long
            // session is not reclaimed seconds after switching away.
            entry.background_since_ms = Some(layout_now_ms);
            entry.last_used_ms = layout_now_ms;
          } else if entry.background_since_ms.is_none() {
            entry.background_since_ms = Some(entry.last_used_ms);
          }
          if st.store.settings.pause_background_connections {
            let _ = wv.eval("window.__museSetBgSuspended && window.__museSetBgSuspended(true);");
          }
        }
      }
    }
  }

  fn apply_sidebar_layout_smooth(app: &AppHandle, st: &mut InnerState) {
    let Some(main_win) = app.get_window("main") else {
      return;
    };
    if main_win.is_minimized().unwrap_or(false) {
      return;
    }
    let show_stage =
      st.active_section == "accounts" && !st.modal_open && st.active_account_id.is_some();
    let prev_x10 = st.sidebar_left_x10.load(std::sync::atomic::Ordering::Relaxed);
    let (target_left, top_inset, stage_w, stage_h) =
      Self::stage_bounds_for_window(app, st.sidebar_collapsed, st.mini_mode, st.measured_layout);
    if !show_stage || st.mini_mode || prev_x10 == u64::MAX {
      Self::apply_layout_locked(app, st);
      return;
    }
    let start_left = (prev_x10 as f64) / 10.0;
    if (start_left - target_left).abs() < 2.0 {
      Self::apply_layout_locked(app, st);
      return;
    }
    let split_active = st.split_secondary_account_id.as_deref().is_some_and(|sid| {
      st.active_account_id.as_deref() != Some(sid)
        && st.store.accounts.iter().any(|a| a.id == sid)
    });
    let primary_label = st
      .active_account_id
      .as_deref()
      .and_then(|id| st.warm_pool.get(id))
      .filter(|e| e.is_foreground)
      .map(|e| e.webview_label.clone());
    let secondary_label = if split_active {
      st.split_secondary_account_id
        .as_deref()
        .and_then(|id| st.warm_pool.get(id))
        .filter(|e| e.is_foreground)
        .map(|e| e.webview_label.clone())
    } else {
      None
    };
    let Some(primary_label) = primary_label else {
      Self::apply_layout_locked(app, st);
      return;
    };
    let win_w = target_left + stage_w;
    let split_ratio = st.split_ratio.clamp(0.28, 0.72);
    let (pane_top, pane_h) = if split_active {
      let split_header_h =
        SPLIT_HEADER_HEIGHT * (top_inset / (TOP_BAR_HEIGHT + ACCOUNT_SUBBAR_HEIGHT)).clamp(0.5, 2.5);
      (top_inset + split_header_h, (stage_h - split_header_h).max(160.0))
    } else {
      (top_inset, stage_h)
    };
    let my_gen = st
      .sidebar_anim_gen
      .fetch_add(1, std::sync::atomic::Ordering::SeqCst)
      + 1;
    let anim_gen = Arc::clone(&st.sidebar_anim_gen);
    let left_x10 = Arc::clone(&st.sidebar_left_x10);
    let app_handle = app.clone();

    // 60fps cubic ease-out interpolation (~192ms, matching CSS 0.2s cubic-bezier(0.22, 1, 0.36, 1))
    // so WebView2 glides in lockstep with the sidebar without blank gaps or clipping.
    tokio::spawn(async move {
      const STEPS: u32 = 12;
      const FRAME_MS: u64 = 16;
      for step in 1..=STEPS {
        let t = (step as f64) / (STEPS as f64);
        let ease = 1.0 - (1.0 - t).powi(3);
        let cur_left = if step == STEPS {
          target_left
        } else {
          start_left + (target_left - start_left) * ease
        };
        {
          let mgr = app_handle.state::<Arc<AppManager>>();
          let _guard = mgr.inner.lock().await;
          if anim_gen.load(std::sync::atomic::Ordering::SeqCst) != my_gen {
            break;
          }
          left_x10.store(
            (cur_left * 10.0).round().max(0.0) as u64,
            std::sync::atomic::Ordering::Relaxed,
          );
          let cur_stage_w = (win_w - cur_left).max(200.0);
          if split_active {
            let usable_w = (cur_stage_w - SPLIT_DIVIDER_WIDTH).max(240.0);
            let lw = (usable_w * split_ratio).round();
            let rw = (usable_w - lw).max(120.0);
            let rx = cur_left + lw + SPLIT_DIVIDER_WIDTH;
            if let Some(pwv) = app_handle.get_webview(&primary_label) {
              let _ = pwv.set_bounds(tauri::Rect {
                position: LogicalPosition::new(cur_left, pane_top).into(),
                size: LogicalSize::new(lw, pane_h).into(),
              });
            }
            if let Some(ref sl) = secondary_label {
              if let Some(swv) = app_handle.get_webview(sl) {
                let _ = swv.set_bounds(tauri::Rect {
                  position: LogicalPosition::new(rx, pane_top).into(),
                  size: LogicalSize::new(rw, pane_h).into(),
                });
              }
            }
          } else if let Some(pwv) = app_handle.get_webview(&primary_label) {
            let _ = pwv.set_bounds(tauri::Rect {
              position: LogicalPosition::new(cur_left, pane_top).into(),
              size: LogicalSize::new(cur_stage_w, pane_h).into(),
            });
          }
        }
        if step < STEPS {
          tokio::time::sleep(Duration::from_millis(FRAME_MS)).await;
        }
      }
    });
  }

  pub async fn recompute_bounds(&self, app: &AppHandle) {
    let mut st = self.inner.lock().await;
    Self::apply_layout_locked(app, &mut st);
  }

  async fn eval_json(wv: &tauri::Webview, js: &str) -> Option<Value> {
    Self::eval_json_timeout(wv, js, 5000).await
  }

  async fn eval_json_timeout(wv: &tauri::Webview, js: &str, timeout_ms: u64) -> Option<Value> {
    let (tx, rx) = tokio::sync::oneshot::channel::<String>();
    let cell = Arc::new(std::sync::Mutex::new(Some(tx)));
    let inner = Arc::clone(&cell);
    wv.eval_with_callback(js, move |raw| {
      if let Some(sender) = inner.lock().unwrap().take() {
        let _ = sender.send(raw);
      }
    })
    .ok()?;
    let raw = tokio::time::timeout(Duration::from_millis(timeout_ms), rx)
      .await
      .ok()?
      .ok()?;
    if let Ok(inner_str) = serde_json::from_str::<String>(&raw) {
      if let Ok(v) = serde_json::from_str::<Value>(&inner_str) {
        return Some(v);
      }
    }
    serde_json::from_str::<Value>(&raw).ok()
  }

  /// A remembered/restore target must be an https muse.ai page the user
  /// can meaningfully return to. Sign-in, blocked, and API URLs are
  /// rejected so restoring falls back to home, which redirects correctly
  /// for the account's current sign-in state.
  fn validated_muse_url(raw: &str) -> Option<String> {
    let raw = raw.trim();
    if raw.is_empty() || raw.len() > 2048 {
      return None;
    }
    let mut url = Url::parse(raw).ok()?;
    if url.scheme() != "https" {
      return None;
    }
    let host = url.host_str()?.to_lowercase();
    if host != "muse.ai" && !host.ends_with(".muse.ai") {
      return None;
    }
    if !url.username().is_empty() || url.password().is_some() {
      return None;
    }
    let path = url.path().to_lowercase();
    for prefix in ["/login", "/signin", "/signup", "/auth", "/blocked", "/api"] {
      if path == prefix || path.starts_with(&format!("{prefix}/")) {
        return None;
      }
    }
    url.set_fragment(None);
    Some(url.to_string())
  }

  fn muse_url_is_home(raw: &str) -> bool {
    Url::parse(raw)
      .map(|u| (u.path() == "/" || u.path().is_empty()) && u.query().is_none())
      .unwrap_or(false)
  }

  fn remember_account_url_locked(st: &mut InnerState, account_id: &str, raw: &str) {
    let Some(next) = Self::validated_muse_url(raw) else {
      return;
    };
    // WebView2's native URL can stay on the root for SPA navigation, so a
    // home URL must never overwrite a deeper chat URL captured from the
    // page itself.
    if Self::muse_url_is_home(&next) {
      if let Some(existing) = st.last_account_urls.get(account_id) {
        if !Self::muse_url_is_home(existing) {
          return;
        }
      }
    }
    st.last_account_urls.insert(account_id.to_string(), next);
  }

  /// Capture a view's current URL, then remove and close it. Used by every
  /// eviction/recreate path so the account can later reopen where it was.
  fn close_warm_entry_locked(app: &AppHandle, st: &mut InnerState, account_id: &str) {
    if let Some(rem) = st.warm_pool.remove(account_id) {
      if let Some(wv) = app.get_webview(&rem.webview_label) {
        if let Ok(url) = wv.url() {
          Self::remember_account_url_locked(st, account_id, url.as_str());
        }
        let _ = wv.close();
      }
    }
  }

  /// True while another flow is driving this account's page (group turn,
  /// Muse Network dispatch, sync, or a Transfer / Skills attach involving
  /// it). Restore/watchdog reloads must never interrupt those.
  fn account_busy_locked(st: &InnerState, account_id: &str) -> bool {
    if st.busy_members.contains(&format!("muse:{account_id}"))
      || st.network_active_accounts.contains(account_id)
      || st.syncing_account_ids.contains(account_id)
    {
      return true;
    }
    if st.attach_skills_in_progress && st.active_account_id.as_deref() == Some(account_id) {
      return true;
    }
    if st.transfer_in_progress {
      if st.active_account_id.as_deref() == Some(account_id) {
        return true;
      }
      if let Some(job) = &st.transfer_job {
        if job.status == "running"
          && (job.source_account_id.as_deref() == Some(account_id)
            || job.target_account_id.as_deref() == Some(account_id))
        {
          return true;
        }
      }
    }
    false
  }

  /// True while a restore sequence for the account is genuinely running.
  /// A sequence still marked in-progress past the stale bound is wedged
  /// (its task died or an await never resolved): clear the flag so it
  /// cannot suppress error-page recovery for the rest of the session.
  fn restore_running_locked(st: &mut InnerState, account_id: &str) -> bool {
    if !st.restore_in_progress.contains(account_id) {
      return false;
    }
    let started = st.restore_started_ms.get(account_id).copied().unwrap_or(0);
    if started > 0 && now_ms() - started < RESTORE_IN_PROGRESS_STALE_MS {
      return true;
    }
    st.restore_in_progress.remove(account_id);
    st.restore_started_ms.remove(account_id);
    false
  }

  /// Whether native busy flags veto a restore reload right now. For an
  /// error-boundary episode older than the stuck-busy bound they no
  /// longer do: the watchdog decision already aged them out, and the
  /// restore sequence must not re-veto the recovery it was started for.
  fn busy_vetoes_restore_locked(st: &InnerState, account_id: &str, error_boundary: bool) -> bool {
    if !Self::account_busy_locked(st, account_id) {
      return false;
    }
    if error_boundary {
      if let Some(first) = st.error_boundary_first_seen_ms.get(account_id) {
        if now_ms() - first >= ERROR_BOUNDARY_STUCK_BUSY_MS {
          return false;
        }
      }
    }
    true
  }

  fn spawn_restore_check(
    self: &Arc<Self>,
    app: &AppHandle,
    account_id: &str,
    cold_start: bool,
    error_boundary: bool,
  ) {
    let mgr = Arc::clone(self);
    let app_c = app.clone();
    let account_id = account_id.to_string();
    tauri::async_runtime::spawn(async move {
      mgr
        .restore_account_view_if_stale(app_c, account_id, cold_start, error_boundary)
        .await;
    });
  }

  fn spawn_error_boundary_check(self: &Arc<Self>, app: &AppHandle, account_id: &str) {
    let mgr = Arc::clone(self);
    let app_c = app.clone();
    let account_id = account_id.to_string();
    tauri::async_runtime::spawn(async move {
      mgr
        .check_foreground_error_boundary(&app_c, &account_id, true)
        .await;
    });
  }

  /// Probe a shown account for the exact error-boundary page and, when the
  /// decision says so, start the bounded restore sequence for it.
  /// `immediate` is the switch-back path (no grace); the foreground
  /// watchdog passes false and requires the grace period of repeated
  /// sightings first.
  async fn check_foreground_error_boundary(
    self: &Arc<Self>,
    app: &AppHandle,
    account_id: &str,
    immediate: bool,
  ) {
    let label = {
      let mut st = self.inner.lock().await;
      if Self::restore_running_locked(&mut st, account_id) {
        return;
      }
      // Note: no entry.ready gate. `ready` is only set by a PageLoad
      // Finished event, so a view whose load never finished (or crashed
      // before it) would otherwise be invisible to the watchdog forever;
      // the probe + grace period judge loading pages themselves. Busy
      // accounts are probed too (read-only): the decision ages stuck
      // busy flags out instead of the episode clock being reset here.
      match st.warm_pool.get(account_id) {
        Some(entry) if entry.is_foreground => entry.webview_label.clone(),
        _ => return,
      }
    };
    if !self.restore_target_still_foreground(account_id).await {
      return;
    }
    let Some(wv) = app.get_webview(&label) else {
      return;
    };
    let health =
      Self::eval_json_timeout(&wv, muse_scripts::RESTORE_HEALTH_PROBE_JS, 3_000).await;
    let Some(health) = health else {
      // The page did not answer the probe at all. A few consecutive
      // failures on the shown account mean dead JS / a hung renderer,
      // not a healthy page: start the bounded restore sequence (which
      // re-probes and only reloads if it stays unresponsive/unhealthy).
      let escalate = {
        let mut st = self.inner.lock().await;
        if Self::restore_running_locked(&mut st, account_id)
          || Self::account_busy_locked(&st, account_id)
        {
          false
        } else {
          let failures = st
            .error_boundary_probe_failures
            .entry(account_id.to_string())
            .or_insert(0);
          *failures += 1;
          if *failures >= ERROR_BOUNDARY_PROBE_FAILURE_LIMIT {
            *failures = 0;
            true
          } else {
            false
          }
        }
      };
      if escalate && self.restore_target_still_foreground(account_id).await {
        self.spawn_restore_check(app, account_id, false, true);
      }
      return;
    };
    let now = now_ms();
    let decision = {
      let mut st = self.inner.lock().await;
      st.error_boundary_probe_failures.remove(account_id);
      if Self::restore_running_locked(&mut st, account_id) {
        return;
      }
      let busy = Self::account_busy_locked(&st, account_id);
      let first_seen = st.error_boundary_first_seen_ms.get(account_id).copied();
      let exhausted_until = st
        .error_boundary_exhausted_until_ms
        .get(account_id)
        .copied()
        .unwrap_or(0);
      let decision =
        error_boundary_decision(&health, busy, first_seen, exhausted_until, now, immediate);
      match decision {
        ErrorBoundaryDecision::Wait
        | ErrorBoundaryDecision::Protected
        | ErrorBoundaryDecision::Cooldown
        | ErrorBoundaryDecision::Reload => {
          // Keep the episode clock running across protected/cooldown
          // sightings: stuck soft-protection flags age out against it,
          // a page still on the error boundary when a cooldown ends is
          // reloaded promptly instead of earning a fresh grace, and the
          // restore sequence can tell an expired stuck-busy episode from
          // a fresh busy flow. It clears on recovery below.
          st.error_boundary_first_seen_ms
            .entry(account_id.to_string())
            .or_insert(now);
        }
        ErrorBoundaryDecision::Ignore => {
          // Healthy/other-page sightings end the episode, so a later one
          // always earns a fresh grace period.
          st.error_boundary_first_seen_ms.remove(account_id);
        }
      }
      decision
    };
    if decision == ErrorBoundaryDecision::Reload
      && self.restore_target_still_foreground(account_id).await
    {
      self.spawn_restore_check(app, account_id, false, true);
    }
  }

  async fn restore_target_still_foreground(&self, account_id: &str) -> bool {
    let st = self.inner.lock().await;
    let is_shown_account = st.active_account_id.as_deref() == Some(account_id)
      || st.split_secondary_account_id.as_deref() == Some(account_id);
    is_shown_account
      && st
        .warm_pool
        .get(account_id)
        .map(|e| e.is_foreground)
        .unwrap_or(false)
  }

  /// Wake a foreground account view that was away for a long time (or was
  /// just cold-created after eviction), health-check it, and only if it is
  /// genuinely stale (offline/reconnecting banner, browser error page,
  /// blank shell) reload the remembered/current chat URL with bounded
  /// retries. A healthy page, a typed draft, and a running generation are
  /// never reloaded. Runs fully async; the inner lock is never held across
  /// an eval or a sleep.
  async fn restore_account_view_if_stale(
    self: Arc<Self>,
    app: AppHandle,
    account_id: String,
    cold_start: bool,
    error_boundary: bool,
  ) {
    let mut restore_started_at_ms = 0i64;
    let previous_error = {
      let mut st = self.inner.lock().await;
      if Self::restore_running_locked(&mut st, &account_id) {
        return;
      }
      if Self::busy_vetoes_restore_locked(&st, &account_id, error_boundary) {
        // Transfer / Skills / Network / group work owns the page right now.
        return;
      }
      // The exact error-boundary page bypasses the generic restore
      // cooldown (a healthy check minutes ago must not leave it stuck),
      // but a just-exhausted error-boundary sequence still cools down.
      if error_boundary {
        if st
          .error_boundary_exhausted_until_ms
          .get(&account_id)
          .map(|until| *until > now_ms())
          .unwrap_or(false)
        {
          return;
        }
      } else if st
        .restore_cooldown_until_ms
        .get(&account_id)
        .map(|until| *until > now_ms())
        .unwrap_or(false)
      {
        return;
      }
      if !st.warm_pool.contains_key(&account_id) {
        return;
      }
      st.restore_in_progress.insert(account_id.clone());
      restore_started_at_ms = now_ms();
      st.restore_started_ms
        .insert(account_id.clone(), restore_started_at_ms);
      st.pending_restore_checks.remove(&account_id);
      // A stale error from before the account went away must not keep
      // showing while we check; a genuine failure re-surfaces below.
      st.account_errors.remove(&account_id)
    };
    if previous_error.is_some() {
      self.emit_snapshot(&app).await;
    }

    // Let a cold load get going, or a warm page run its own reconnect
    // logic after the wake events, before judging it.
    tokio::time::sleep(Duration::from_millis(if cold_start { 3_500 } else { 1_200 })).await;

    let mut reload_attempts = 0usize;
    let mut pending_checks = 0usize;
    let mut eval_failures = 0usize;
    let mut last_error_boundary = error_boundary;
    let mut last_href = String::new();
    let outcome: &'static str = loop {
      {
        // Superseded by a newer sequence after this one was declared
        // stale: stop instead of interleaving reloads with it.
        let st = self.inner.lock().await;
        if st.restore_started_ms.get(&account_id).copied() != Some(restore_started_at_ms) {
          break "aborted";
        }
      }
      if !self.restore_target_still_foreground(&account_id).await {
        break "aborted";
      }
      let label = {
        let st = self.inner.lock().await;
        match st.warm_pool.get(&account_id) {
          Some(entry) => entry.webview_label.clone(),
          None => break "aborted",
        }
      };
      let Some(wv) = app.get_webview(&label) else {
        break "aborted";
      };
      let _ = Self::eval_json_timeout(&wv, muse_scripts::WAKE_ACCOUNT_VIEW_JS, 3_000).await;
      let health =
        Self::eval_json_timeout(&wv, muse_scripts::RESTORE_HEALTH_PROBE_JS, 3_000).await;

      let state = match &health {
        Some(obj) => {
          if let Some(href) = obj.get("href").and_then(|v| v.as_str()) {
            last_href = href.to_string();
            let mut st = self.inner.lock().await;
            Self::remember_account_url_locked(&mut st, &account_id, href);
          }
          let flag = |key: &str| obj.get(key).and_then(|v| v.as_bool()).unwrap_or(false);
          let reason = obj.get("reason").and_then(|v| v.as_str()).unwrap_or("");
          last_error_boundary = flag("errorBoundary")
            && matches!(reason, "error_page" | "working" | "needs_auth");
          let state = obj
            .get("state")
            .and_then(|v| v.as_str())
            .unwrap_or("unhealthy");
          // Soft protection only (working / needs-auth) on the exact
          // error-boundary page is a stale flag, not real work: the page
          // has no composer or chat to work in. A draft, sign-in, or
          // blocked page stays protected and is never reloaded.
          if state == "protected"
            && flag("errorBoundary")
            && !flag("draft")
            && !flag("hasComposer")
            && !flag("hasChat")
            && matches!(reason, "working" | "needs_auth")
          {
            "unhealthy".to_string()
          } else {
            state.to_string()
          }
        }
        None => {
          // No answer at all: the page may still be navigating, or it may
          // be a browser error page that cannot run our script. Give it a
          // few short chances before treating it as unhealthy.
          eval_failures += 1;
          if eval_failures <= 3 {
            tokio::time::sleep(Duration::from_millis(1_500)).await;
            continue;
          }
          "unhealthy".to_string()
        }
      };

      match state.as_str() {
        "healthy" => break "healthy",
        "protected" => break "protected",
        "pending" => {
          pending_checks += 1;
          if pending_checks <= 8 {
            tokio::time::sleep(Duration::from_millis(2_000)).await;
            continue;
          }
          // Still not loaded after the pending budget: fall through to a
          // bounded reload of the remembered URL.
        }
        _ => {}
      }

      if reload_attempts >= RESTORE_BACKOFF_MS.len() {
        break "exhausted";
      }
      {
        let st = self.inner.lock().await;
        if Self::busy_vetoes_restore_locked(&st, &account_id, last_error_boundary) {
          break "protected";
        }
      }
      if !self.restore_target_still_foreground(&account_id).await {
        break "aborted";
      }
      let target = {
        let st = self.inner.lock().await;
        st.last_account_urls
          .get(&account_id)
          .cloned()
          .unwrap_or_else(|| "https://muse.ai/".to_string())
      };
      let Some(wv) = app.get_webview(&label) else {
        break "aborted";
      };
      // Navigating to the URL the error page is already on can be a
      // same-document no-op in WebView2, leaving the crashed SPA mounted;
      // location.reload() unambiguously tears it down. A different
      // remembered chat URL is navigated to explicitly.
      let same_url = !last_href.is_empty()
        && last_href.trim_end_matches('/') == target.trim_end_matches('/');
      if same_url {
        if wv.eval("location.reload();").is_err() {
          if let Ok(url) = Url::parse(&target) {
            let _ = wv.navigate(url);
          }
        }
      } else {
        match Url::parse(&target) {
          Ok(url) => {
            if wv.navigate(url).is_err() {
              let js = format!(
                "location.href = {};",
                serde_json::to_string(&target).unwrap_or_else(|_| "\"https://muse.ai/\"".into())
              );
              let _ = wv.eval(&js);
            }
          }
          Err(_) => {
            let _ = wv.eval("location.href = 'https://muse.ai/';");
          }
        }
      }
      reload_attempts += 1;
      pending_checks = 0;
      eval_failures = 0;
      tokio::time::sleep(Duration::from_millis(RESTORE_BACKOFF_MS[reload_attempts - 1])).await;
    };

    {
      let mut st = self.inner.lock().await;
      if st.restore_started_ms.get(&account_id).copied() == Some(restore_started_at_ms) {
        st.restore_in_progress.remove(&account_id);
        st.restore_started_ms.remove(&account_id);
      }
      st.error_boundary_probe_failures.remove(&account_id);
      match outcome {
        "healthy" | "protected" => {
          // Recovered (or never needed recovery): clear any stale error
          // and the watchdog's episode state.
          st.account_errors.remove(&account_id);
          st.error_boundary_first_seen_ms.remove(&account_id);
          if outcome == "healthy" {
            st.error_boundary_exhausted_until_ms.remove(&account_id);
          }
          st.restore_cooldown_until_ms
            .insert(account_id.clone(), now_ms() + RESTORE_COOLDOWN_MS);
        }
        "exhausted" => {
          let message = if last_error_boundary {
            "This account's page showed \"Something went wrong\" and could not recover after several tries. Check your connection, then switch away and back or reload the page.".to_string()
          } else {
            "This account's page could not reconnect after several tries. Check your connection, then switch away and back or reload the page.".to_string()
          };
          st.account_errors.insert(account_id.clone(), message.clone());
          if st.active_account_id.as_deref() == Some(account_id.as_str()) {
            st.notice = Some(message);
          }
          // Keep the episode clock: the budget resets when the cooldown
          // below expires, and a page still showing the error boundary
          // then starts a fresh bounded sequence without re-earning
          // grace / stuck-flag age. Recovery clears it above.
          if last_error_boundary {
            st.error_boundary_exhausted_until_ms
              .insert(account_id.clone(), now_ms() + RESTORE_COOLDOWN_MS);
          }
          st.restore_cooldown_until_ms
            .insert(account_id.clone(), now_ms() + RESTORE_COOLDOWN_MS);
        }
        _ => {
          if let Some(prev) = previous_error {
            st.account_errors.insert(account_id.clone(), prev);
          }
        }
      }
    }
    self.emit_snapshot(&app).await;
  }

  fn is_valid_absolute_or_unc_download_path(p: &str) -> bool {
    let bytes = p.as_bytes();
    // Windows drive-rooted path: e.g. D:\Downloads or D:/Downloads (rejects drive-relative "D:foo")
    if bytes.len() >= 3
      && bytes[0].is_ascii_alphabetic()
      && bytes[1] == b':'
      && (bytes[2] == b'\\' || bytes[2] == b'/')
    {
      return true;
    }
    // Windows UNC path: \\server\share or \\server\share\dir
    if let Some(rest) = p.strip_prefix("\\\\") {
      let mut parts = rest.split('\\').filter(|s| !s.is_empty());
      return parts.next().is_some() && parts.next().is_some();
    }
    // POSIX absolute path (for non-Windows hosts / tests)
    #[cfg(not(windows))]
    if p.starts_with('/') {
      return true;
    }
    false
  }

  fn validate_download_dir(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
      return Ok(String::new());
    }
    if trimmed.bytes().any(|b| b < 0x20 || b == 0x7f) {
      return Err("Download directory path contains illegal control characters".into());
    }
    if !Self::is_valid_absolute_or_unc_download_path(trimmed) {
      return Err("Download directory must be an absolute path (e.g. D:\\Downloads) or a UNC path (e.g. \\\\server\\share)".into());
    }
    let pb = PathBuf::from(trimmed);
    if pb.exists() {
      if !pb.is_dir() {
        return Err("That path is a file, not a folder".into());
      }
    } else if let Err(e) = fs::create_dir_all(&pb) {
      return Err(format!("Could not create or access the download directory: {e}"));
    }
    Ok(trimmed.to_string())
  }

  fn effective_downloads_dir(custom: &str) -> PathBuf {
    let trimmed = custom.trim();
    if !trimmed.is_empty() && Self::is_valid_absolute_or_unc_download_path(trimmed) {
      let pb = PathBuf::from(trimmed);
      if pb.is_dir() || (!pb.exists() && fs::create_dir_all(&pb).is_ok()) {
        return pb;
      }
    }
    dirs::download_dir().unwrap_or_else(|| std::env::temp_dir())
  }

  fn unique_downloads_dest(suggested: &str, custom_dir: &str) -> PathBuf {
    let dl_dir = Self::effective_downloads_dir(custom_dir);
    let _ = fs::create_dir_all(&dl_dir);
    let base_name = std::path::Path::new(suggested.trim())
      .file_name()
      .and_then(|s| s.to_str())
      .unwrap_or("");
    let raw_clean: String = base_name
      .chars()
      .filter(|c| !c.is_control())
      .map(|c| match c {
        '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '_',
        _ => c,
      })
      .collect();
    let clean = raw_clean.trim_start_matches('.').trim().to_string();
    let safe = if clean.is_empty() || clean == "." || clean == ".." {
      format!("muse-file-{}", now_ms())
    } else {
      clean
    };
    let mut candidate = dl_dir.join(&safe);
    if !candidate.exists() {
      return candidate;
    }
    let stem = candidate
      .file_stem()
      .and_then(|s| s.to_str())
      .unwrap_or("muse-file")
      .to_string();
    let ext = candidate
      .extension()
      .and_then(|s| s.to_str())
      .map(|s| s.to_string());
    for n in 1..999 {
      let name = match &ext {
        Some(e) => format!("{stem} ({n}).{e}"),
        None => format!("{stem} ({n})"),
      };
      candidate = dl_dir.join(name);
      if !candidate.exists() {
        return candidate;
      }
    }
    let ts_name = match &ext {
      Some(e) => format!("{stem}-{}.{e}", now_ms()),
      None => format!("{stem}-{}", now_ms()),
    };
    dl_dir.join(ts_name)
  }

  fn normalized_proxy_key(acc: &MuseAccountRecord) -> String {
    acc
      .proxy_url
      .as_deref()
      .unwrap_or("")
      .trim()
      .to_lowercase()
  }

  fn effective_warm_limit(st: &InnerState) -> usize {
    if st.store.settings.isolate_same_proxy_keep_alive {
      return 1;
    }
    st.store.settings.same_proxy_warm_limit.clamp(1, MAX_WARM_VIEWS as i32) as usize
  }

  fn reclaim_idle_background_views_locked(
    app: &AppHandle,
    st: &mut InnerState,
    force_all: bool,
  ) -> usize {
    if !force_all && !st.store.settings.pause_background_connections {
      return 0;
    }
    let now = now_ms();
    let threshold_ms: i64 = if force_all { 0 } else { 4 * 60 * 1000 };
    let to_evict: Vec<String> = st
      .warm_pool
      .iter()
      .filter(|(acc_id, entry)| {
        if st.active_account_id.as_deref() == Some(acc_id.as_str()) {
          return false;
        }
        if st.split_secondary_account_id.as_deref() == Some(acc_id.as_str()) {
          return false;
        }
        if entry.is_foreground {
          return false;
        }
        if st.busy_members.contains(&format!("muse:{acc_id}")) {
          return false;
        }
        if st.syncing_account_ids.contains(*acc_id) {
          return false;
        }
        if st.restore_in_progress.contains(*acc_id) {
          return false;
        }
        if !force_all {
          if let Some(bot) = st.account_bot_states.get(*acc_id) {
            if bot == "working" || bot == "needs_auth" {
              return false;
            }
          }
        }
        // Idle counts from when the view went to the background, not from
        // when the account was selected.
        let idle_since_ms = entry.background_since_ms.unwrap_or(entry.last_used_ms);
        force_all || (now - idle_since_ms >= threshold_ms)
      })
      .map(|(k, _)| k.clone())
      .collect();
    let count = to_evict.len();
    for id in to_evict {
      Self::close_warm_entry_locked(app, st, &id);
    }
    count
  }

  fn release_same_proxy_peers_locked(
    app: &AppHandle,
    st: &mut InnerState,
    target_id: &str,
    reserving: bool,
  ) {
    let Some(target) = st.store.accounts.iter().find(|a| a.id == target_id).cloned() else {
      return;
    };
    let limit = Self::effective_warm_limit(st);
    let tp = Self::normalized_proxy_key(&target);
    let extra = if reserving && !st.warm_pool.contains_key(target_id) {
      1
    } else {
      0
    };
    loop {
      let same_group: Vec<String> = st
        .warm_pool
        .keys()
        .filter(|id| {
          st.store
            .accounts
            .iter()
            .find(|a| &a.id == *id)
            .map(Self::normalized_proxy_key)
            .unwrap_or_default()
            == tp
        })
        .cloned()
        .collect();
      if same_group.len() + extra <= limit {
        break;
      }
      let victim = same_group
        .into_iter()
        .filter(|id| {
          id != target_id
            && st.active_account_id.as_deref() != Some(id.as_str())
            && !st.busy_members.contains(&format!("muse:{id}"))
        })
        .min_by_key(|id| st.warm_pool.get(id).map(|e| e.last_used_ms).unwrap_or(0));
      let Some(vid) = victim else { break };
      Self::close_warm_entry_locked(app, st, &vid);
    }
  }

  /// Build the WebView2 `--proxy-server` argument so `additional_browser_args` does not override wry's `proxy_url` handling
  fn format_webview2_proxy_server_arg(proxy: &Url) -> Option<String> {
    let (scheme, default_port) = match proxy.scheme() {
      "socks5" | "socks5h" => ("socks5", 1080u16),
      "http" => ("http", 8080u16),
      "https" => ("https", 443u16),
      _ => return None,
    };
    let host = proxy.host_str()?.trim();
    if host.is_empty()
      || !host
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b':' | b'[' | b']'))
    {
      return None;
    }
    let port = proxy.port_or_known_default().unwrap_or(default_port);
    Some(format!("--proxy-server={scheme}://{host}:{port}"))
  }

  /// Resolve the effective Windows WebView2 GPU mode (CLI/env override the saved setting)
  pub fn resolve_effective_gpu_mode(saved_mode: &str) -> &'static str {
    let cli_disable_gpu = std::env::args().any(|a| a == "--disable-gpu" || a == "--software-gpu");
    if cli_disable_gpu
      || matches!(
        std::env::var("MUSE_DISABLE_GPU").ok().as_deref(),
        Some("1" | "true" | "TRUE" | "yes")
      )
    {
      return "software";
    }
    if let Ok(env_mode) = std::env::var("MUSE_GPU_MODE") {
      match env_mode.trim().to_ascii_lowercase().as_str() {
        "software" | "disable" | "cpu" => return "software",
        "hardware" | "d3d11" | "force" => return "hardware",
        "auto" => return "auto",
        _ => {}
      }
    }
    match saved_mode.trim() {
      "software" => "software",
      "hardware" => "hardware",
      _ => "auto",
    }
  }

  /// WebView2 startup args for a GPU mode (shared by the manager and account webviews)
  pub fn gpu_browser_args_for_mode(mode: &str) -> &'static str {
    match mode {
      "software" => "--disable-gpu --disable-gpu-compositing",
      "hardware" => "--ignore-gpu-blocklist --use-angle=d3d11",
      _ => "",
    }
  }

  pub fn effective_gpu_mode_sync(&self) -> &'static str {
    let saved = self
      .inner
      .try_lock()
      .map(|st| st.store.settings.windows_gpu_mode.clone())
      .unwrap_or_else(|_| "auto".to_string());
    Self::resolve_effective_gpu_mode(&saved)
  }

  /// Whether `window.open` / `target="_blank"` stays in an in-app WebView2 popup (Muse domains and OAuth flows only);
  /// all other external links (GitHub, docs, file downloads) open in the system default browser.
  fn is_in_app_popup_url(url: &Url) -> bool {
    let scheme = url.scheme();
    if scheme == "about" {
      return true;
    }
    if scheme != "https" && scheme != "http" {
      return false;
    }
    let host = url.host_str().unwrap_or("").to_ascii_lowercase();
    if host == "muse.ai" || host.ends_with(".muse.ai") {
      return true;
    }
    let sso_hosts = [
      "accounts.google.com",
      "login.microsoftonline.com",
      "login.live.com",
      "appleid.apple.com",
      "idmsa.apple.com",
      "meta.com",
      "www.meta.com",
      "facebook.com",
      "www.facebook.com",
    ];
    if sso_hosts.iter().any(|h| host == *h || host.ends_with(&format!(".{h}"))) {
      return true;
    }
    let full = url.as_str().to_ascii_lowercase();
    let path = url.path().to_ascii_lowercase();
    path.starts_with("/oauth")
      || path.contains("/oauth/")
      || path.starts_with("/authorize")
      || path.starts_with("/auth/")
      || path.starts_with("/login")
      || path.starts_with("/signin")
      || path.starts_with("/connect")
      || full.contains("client_id=")
      || full.contains("redirect_uri=")
      || full.contains("response_type=")
      || full.contains("oauth_token=")
  }

  /// Compose account WebView2 startup args so proxy, GPU mode and the default disables all apply
  fn build_account_browser_args_with_gpu(proxy: Option<&Url>, gpu_mode: &str) -> String {
    let mut args = String::from(
      "--disable-popup-blocking --disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection",
    );
    let gpu_args = Self::gpu_browser_args_for_mode(gpu_mode);
    if !gpu_args.is_empty() {
      args.push(' ');
      args.push_str(gpu_args);
    }
    if let Some(proxy_arg) = proxy.and_then(Self::format_webview2_proxy_server_arg) {
      args.push(' ');
      args.push_str(&proxy_arg);
      args.push_str(" --force-webrtc-ip-handling-policy=disable_non_proxied_udp");
    }
    args
  }

  #[cfg_attr(not(test), allow(dead_code))]
  fn build_account_browser_args(proxy: Option<&Url>) -> String {
    Self::build_account_browser_args_with_gpu(proxy, "auto")
  }

  async fn ensure_account_view(
    self: &Arc<Self>,
    app: &AppHandle,
    account_id: &str,
    foreground: bool,
  ) -> Result<String, String> {
    let (existing_label, acc, profile_dir, sidebar_collapsed, mini_mode, measured_layout, remembered_url, saved_gpu_mode) = {
      let mut st = self.inner.lock().await;
      let acc = st
        .store
        .accounts
        .iter()
        .find(|a| a.id == account_id)
        .cloned()
        .ok_or_else(|| "Account does not exist".to_string())?;
      if st.warm_pool.contains_key(account_id) {
        let now = now_ms();
        let (lbl, was_foreground, background_ms, idle_ms) = {
          let entry = st.warm_pool.get_mut(account_id).unwrap();
          let background_ms = entry
            .background_since_ms
            .map(|since| now - since)
            .unwrap_or(0);
          let idle_ms = now - entry.last_used_ms;
          let was_foreground = entry.is_foreground;
          entry.last_used_ms = now;
          (
            entry.webview_label.clone(),
            was_foreground,
            background_ms,
            idle_ms,
          )
        };
        // Opportunistically refresh the remembered URL (a home URL never
        // overwrites a deeper chat URL; see remember_account_url_locked).
        if let Some(wv) = app.get_webview(&lbl) {
          if let Ok(url) = wv.url() {
            Self::remember_account_url_locked(&mut st, account_id, url.as_str());
          }
        }
        let is_shown_account = st.active_account_id.as_deref() == Some(account_id)
          || st.split_secondary_account_id.as_deref() == Some(account_id);
        if foreground {
          Self::apply_layout_locked(app, &mut st);
          // Switching back to a view that was away for a long time: wake
          // and health-check it, reloading the remembered chat only if it
          // is genuinely stale.
          if is_shown_account && !was_foreground {
            if background_ms >= RESTORE_IDLE_THRESHOLD_MS
              || idle_ms >= RESTORE_IDLE_THRESHOLD_MS
            {
              self.spawn_restore_check(app, account_id, false, false);
            } else {
              // Switch-back after any shorter absence: still recover the
              // exact error-boundary page if that is what is showing.
              self.spawn_error_boundary_check(app, account_id);
            }
          }
        }
        return Ok(lbl);
      }
      Self::release_same_proxy_peers_locked(app, &mut st, account_id, true);
      while st.warm_pool.len() >= MAX_WARM_VIEWS {
        let victim = st
          .warm_pool
          .iter()
          .filter(|(k, _)| {
            k.as_str() != account_id
              && st.active_account_id.as_deref() != Some(k.as_str())
              && st.split_secondary_account_id.as_deref() != Some(k.as_str())
              && !st.busy_members.contains(&format!("muse:{k}"))
              && !st.restore_in_progress.contains(k.as_str())
          })
          .min_by_key(|(_, e)| e.last_used_ms)
          .map(|(k, _)| k.clone());
        let Some(vid) = victim else { break };
        Self::close_warm_entry_locked(app, &mut st, &vid);
      }
      let prof = safe_profile_dir(&st.user_data_dir, &acc.id)?;
      let _ = fs::create_dir_all(&prof);
      let remembered_url = st.last_account_urls.get(account_id).cloned();
      (
        None::<String>,
        acc,
        prof,
        st.sidebar_collapsed,
        st.mini_mode,
        st.measured_layout,
        remembered_url,
        st.store.settings.windows_gpu_mode.clone(),
      )
    };
    let _ = existing_label;

    let label = format!("acc-{}", acc.id);
    let main_win = app
      .get_window("main")
      .ok_or_else(|| "Main window does not exist".to_string())?;
    let (left_w, top_inset, stage_w, stage_h) =
      Self::stage_bounds_for_window(app, sidebar_collapsed, mini_mode, measured_layout);

    // Resolve and start/reuse the local proxy relay before creating the
    // WebviewBuilder: wry v0.58 skips its automatic --proxy-server (from
    // proxy_url) when additional_browser_args is passed explicitly, so the
    // proxy is folded into the browser args below instead.
    let resolved_proxy: Option<Url> = if let Some(px) =
      acc.proxy_url.as_deref().filter(|s| !s.trim().is_empty())
    {
      // Authenticated SOCKS5/HTTP proxies cannot be used by WebView2
      // directly; route them through a loopback no-auth relay that
      // performs upstream authentication (see proxy_relay.rs).
      let effective = match parse_authenticated_upstream(px) {
        Some(upstream) => {
          let key = px.trim().to_string();
          // Reuse the account's relay port across proxy changes:
          // swapping the upstream in place keeps the WebView2 proxy
          // URL identical, so the saved change applies on webview
          // recreate without restarting the app.
          let existing = {
            let mut st = self.inner.lock().await;
            match st.proxy_relays.get_mut(&acc.id) {
              Some(relay) => {
                if relay.key != key {
                  relay.swap_upstream(upstream.clone(), key.clone());
                }
                Some(relay.port)
              }
              None => None,
            }
          };
          match existing {
            Some(port) => format!("socks5://127.0.0.1:{port}"),
            None => match ProxyRelay::start(upstream, key).await {
              Ok(relay) => {
                let port = relay.port;
                let mut st = self.inner.lock().await;
                if let Some(old) = st.proxy_relays.insert(acc.id.clone(), relay) {
                  old.stop();
                }
                format!("socks5://127.0.0.1:{port}")
              }
              Err(err) => {
                return Err(format!(
                  "Proxy relay failed to start (direct connection blocked)：{:?}",
                  err.kind()
                ));
              }
            },
          }
        }
        None => px.trim().to_string(),
      };
      let parsed = Url::parse(&effective).map_err(|_| {
        "Invalid account proxy configuration (direct connection blocked): could not parse proxy address".to_string()
      })?;
      if Self::format_webview2_proxy_server_arg(&parsed).is_none() {
        return Err(
          "Account proxy protocol is not supported by WebView2 (direct connection blocked)".to_string(),
        );
      }
      Some(parsed)
    } else {
      None
    };

    let gpu_mode = Self::resolve_effective_gpu_mode(&saved_gpu_mode);
    let browser_args = Self::build_account_browser_args_with_gpu(resolved_proxy.as_ref(), gpu_mode);

    // Cold recreate (after idle eviction, warm-cap eviction, or a settings
    // recreate) returns to the chat the user was in, not home.
    let url = remembered_url
      .as_deref()
      .and_then(Self::validated_muse_url)
      .and_then(|u| Url::parse(&u).ok())
      .unwrap_or_else(|| Url::parse("https://muse.ai/").unwrap());
    let mut builder = tauri::webview::WebviewBuilder::new(
      label.clone(),
      tauri::WebviewUrl::External(url),
    )
    .disable_drag_drop_handler()
    .data_directory(profile_dir)
    .focused(foreground)
    .additional_browser_args(&browser_args)
    .on_new_window(|url, _features| {
      if Self::is_in_app_popup_url(&url) {
        tauri::webview::NewWindowResponse::Allow
      } else {
        if is_safe_external_http_url(url.as_str()) {
          let _ = open::that(url.as_str());
        }
        tauri::webview::NewWindowResponse::Deny
      }
    })
    .initialization_script(muse_scripts::BACKGROUND_RAF_INIT_JS)
    .initialization_script(muse_scripts::BACKGROUND_SUSPEND_INIT_JS)
    .initialization_script(muse_scripts::NET_HOOK_INIT_JS)
    .initialization_script(muse_scripts::RUNTIME_INIT_JS);

    if let Some(tz) = acc.timezone.as_deref().filter(|s| !s.trim().is_empty()) {
      builder = builder.initialization_script(&muse_scripts::timezone_override_js(tz));
    }

    let mgr_dl = Arc::clone(self);
    let app_dl = app.clone();
    builder = builder.on_download(move |_wv, event| {
      mgr_dl.handle_download_event(&app_dl, event)
    });

    let mgr_load = Arc::clone(self);
    let app_load = app.clone();
    let acc_id_load = acc.id.clone();
    builder = builder.on_page_load(move |wv, payload| {
      if matches!(payload.event(), tauri::webview::PageLoadEvent::Finished) {
        let loaded_url = wv.url().ok().map(|u| u.to_string());
        let mgr_c = Arc::clone(&mgr_load);
        let app_c = app_load.clone();
        let aid = acc_id_load.clone();
        tauri::async_runtime::spawn(async move {
          {
            let mut st = mgr_c.inner.lock().await;
            if let Some(e) = st.warm_pool.get_mut(&aid) {
              e.ready = true;
            }
            if let Some(url) = loaded_url.as_deref() {
              Self::remember_account_url_locked(&mut st, &aid, url);
            }
          }
          mgr_c.sync_plugins_to_account(&app_c, &aid).await;
          mgr_c.probe_account_view(&app_c, &aid).await;
        });
      }
    });

    let wv = main_win
      .add_child(
        builder,
        LogicalPosition::new(left_w, top_inset),
        LogicalSize::new(stage_w, stage_h),
      )
      .map_err(|e| format!("Failed to create the account view: {e}"))?;

    // Windows WebView2: Chromium's DownloadRequestLimiter silently blocks the 2nd+
    // programmatic download in the same session when the MultipleAutomaticDownloads
    // permission prompt is suppressed. Explicitly allow only that permission kind.
    #[cfg(windows)]
    {
      let _ = wv.with_webview(|platform_wv| unsafe {
        use webview2_com::Microsoft::Web::WebView2::Win32::{
          COREWEBVIEW2_PERMISSION_KIND_MULTIPLE_AUTOMATIC_DOWNLOADS,
          COREWEBVIEW2_PERMISSION_KIND_UNKNOWN_PERMISSION,
          COREWEBVIEW2_PERMISSION_STATE_ALLOW,
        };
        use webview2_com::PermissionRequestedEventHandler;
        if let Ok(core) = platform_wv.controller().CoreWebView2() {
          let handler = PermissionRequestedEventHandler::create(Box::new(|_, args| {
            if let Some(args) = args {
              let mut kind = COREWEBVIEW2_PERMISSION_KIND_UNKNOWN_PERMISSION;
              if args.PermissionKind(&mut kind).is_ok()
                && kind == COREWEBVIEW2_PERMISSION_KIND_MULTIPLE_AUTOMATIC_DOWNLOADS
              {
                let _ = args.SetState(COREWEBVIEW2_PERMISSION_STATE_ALLOW);
              }
            }
            Ok(())
          }));
          let mut token: i64 = 0;
          let _ = core.add_PermissionRequested(&handler, &mut token);
        }
      });
    }

    if !foreground {
      let _ = wv.hide();
    }

    let cold_is_shown = {
      let mut st = self.inner.lock().await;
      let created_ms = now_ms();
      st.warm_pool.insert(
        acc.id.clone(),
        WarmEntry {
          account_id: acc.id.clone(),
          webview_label: label.clone(),
          ready: false,
          is_foreground: foreground,
          last_used_ms: created_ms,
          background_since_ms: if foreground { None } else { Some(created_ms) },
        },
      );
      Self::apply_layout_locked(app, &mut st);
      foreground
        && (st.active_account_id.as_deref() == Some(acc.id.as_str())
          || st.split_secondary_account_id.as_deref() == Some(acc.id.as_str()))
    };
    if cold_is_shown {
      // A cold load can land on a network error page with no retry of its
      // own; health-check it and reload the remembered chat if needed.
      self.spawn_restore_check(app, &acc.id, true, false);
    }
    self.emit_snapshot(app).await;
    Ok(label)
  }

  fn handle_download_event(
    self: &Arc<Self>,
    app: &AppHandle,
    event: tauri::webview::DownloadEvent<'_>,
  ) -> bool {
    match event {
      tauri::webview::DownloadEvent::Requested { url, destination } => {
        let suggested = destination
          .file_name()
          .and_then(|n| n.to_str())
          .map(|s| s.to_string())
          .or_else(|| {
            url
              .path_segments()
              .and_then(|s| s.last())
              .filter(|s| !s.is_empty())
              .map(|s| s.to_string())
          })
          .unwrap_or_else(|| format!("muse-file-{}", now_ms()));
        let custom_dir = self
          .download_dir_cache
          .read()
          .ok()
          .map(|g| g.clone())
          .unwrap_or_default();
        let dest = Self::unique_downloads_dest(&suggested, &custom_dir);
        *destination = dest.clone();
        let dl_id = uuid::Uuid::new_v4().to_string();
        let url_key = url.as_str().to_string();
        let fname = dest
          .file_name()
          .and_then(|n| n.to_str())
          .unwrap_or("file")
          .to_string();
        let path_str = dest.to_string_lossy().to_string();

        // Register synchronously BEFORE returning so fast/small files cannot race Finished ahead of Requested.
        if let Ok(mut tracker) = self.download_tracker.lock() {
          tracker.pending.push_back(PendingDownloadEntry {
            id: dl_id.clone(),
            url: url_key,
            dest: dest.clone(),
          });
          while tracker.pending.len() > 64 {
            tracker.pending.pop_front();
          }
          if tracker.finished.len() > 64 {
            tracker.finished.clear();
          }
        }

        let mgr = Arc::clone(self);
        let app_c = app.clone();
        tauri::async_runtime::spawn(async move {
          let early_finished = mgr
            .download_tracker
            .lock()
            .ok()
            .and_then(|mut t| t.finished.remove(&dl_id));

          let initial_done = {
            let mut st = mgr.inner.lock().await;
            let (status, final_path_str, recv, tot, err) =
              if let Some((final_path, success)) = early_finished {
                let sz = fs::metadata(&final_path).map(|m| m.len() as i64).unwrap_or(0);
                if success {
                  ("done".to_string(), final_path.to_string_lossy().to_string(), sz, sz, None)
                } else {
                  (
                    "error".to_string(),
                    final_path.to_string_lossy().to_string(),
                    sz,
                    0,
                    Some("Download did not complete".to_string()),
                  )
                }
              } else {
                ("downloading".to_string(), path_str, 0, 0, None)
              };
            let is_done = status != "downloading";
            st.downloads.insert(
              0,
              DownloadItemRecord {
                id: dl_id.clone(),
                filename: fname,
                path: final_path_str,
                received_bytes: recv,
                total_bytes: tot,
                status,
                error: err,
                updated_at_ms: now_ms(),
              },
            );
            if st.downloads.len() > 12 {
              st.downloads.truncate(12);
            }
            is_done
          };
          mgr.emit_snapshot(&app_c).await;
          if initial_done {
            return;
          }

          // Poll on-disk file growth every 180ms while downloading.
          // Also acts as a completion fallback for WebView2 dangerous-extension files (e.g. .js/.bat/.ps1)
          // where the final file is already written and renamed on disk (no .crdownload) but WebView2's
          // suppressed SmartScreen prompt prevents StateChanged from firing COMPLETED.
          let mut last_size: i64 = 0;
          let mut last_mtime: Option<std::time::SystemTime> = None;
          let mut stable_ticks: u32 = 0;
          let mut total_ticks: u32 = 0;
          loop {
            tokio::time::sleep(Duration::from_millis(180)).await;
            total_ticks = total_ticks.saturating_add(1);
            let late_finished = mgr
              .download_tracker
              .lock()
              .ok()
              .and_then(|mut t| t.finished.remove(&dl_id));
            let mut changed = false;
            let still_active = {
              let mut st = mgr.inner.lock().await;
              if let Some(item) = st.downloads.iter_mut().find(|d| d.id == dl_id) {
                if item.status != "downloading" {
                  false
                } else if total_ticks >= 1500 {
                  // Safety cap (~4.5 min) so abandoned/unnotified downloads do not poll forever
                  if let Ok(mut tracker) = mgr.download_tracker.lock() {
                    tracker.pending.retain(|e| e.id != dl_id);
                  }
                  false
                } else if let Some((final_path, success)) = late_finished {
                  let final_size = fs::metadata(&final_path).map(|m| m.len() as i64).unwrap_or(0);
                  item.path = final_path.to_string_lossy().to_string();
                  if success {
                    item.status = "done".into();
                    item.received_bytes = final_size.max(item.received_bytes);
                    item.total_bytes = final_size.max(item.total_bytes);
                    item.error = None;
                  } else if item.status != "canceled" {
                    item.status = "error".into();
                    item.error = Some("Download did not complete".into());
                  }
                  item.updated_at_ms = now_ms();
                  changed = true;
                  false
                } else {
                  if let Ok(meta) = fs::metadata(&item.path) {
                    let sz = meta.len() as i64;
                    let mt = meta.modified().ok();
                    if sz != item.received_bytes {
                      item.received_bytes = sz;
                      item.updated_at_ms = now_ms();
                      changed = true;
                    }
                    let crdl = PathBuf::from(format!("{}.crdownload", item.path));
                    if sz > 0 && !crdl.exists() {
                      if sz == last_size && mt == last_mtime {
                        stable_ticks = stable_ticks.saturating_add(1);
                      } else {
                        last_size = sz;
                        last_mtime = mt;
                        stable_ticks = 0;
                      }
                      // ~2.5s of unchanged finalized file with no .crdownload sibling and readable handle
                      if stable_ticks >= 14 && fs::File::open(&item.path).is_ok() {
                        item.status = "done".into();
                        item.received_bytes = sz;
                        item.total_bytes = sz;
                        item.error = None;
                        item.updated_at_ms = now_ms();
                        changed = true;
                        if let Ok(mut tracker) = mgr.download_tracker.lock() {
                          tracker.pending.retain(|e| e.id != dl_id);
                        }
                        false
                      } else {
                        true
                      }
                    } else {
                      stable_ticks = 0;
                      true
                    }
                  } else {
                    stable_ticks = 0;
                    true
                  }
                }
              } else {
                false
              }
            };
            if changed {
              mgr.emit_snapshot(&app_c).await;
            }
            if !still_active {
              break;
            }
          }
        });
        true
      }
      tauri::webview::DownloadEvent::Finished { url, path, success } => {
        let url_key = url.as_str().to_string();
        let matched = self.download_tracker.lock().ok().and_then(|mut tracker| {
          let idx = path
            .as_ref()
            .and_then(|p| tracker.pending.iter().position(|e| &e.dest == p))
            .or_else(|| tracker.pending.iter().position(|e| e.url == url_key))
            .or_else(|| {
              let target_name = path.as_ref().and_then(|p| p.file_name())?;
              tracker
                .pending
                .iter()
                .position(|e| e.dest.file_name() == Some(target_name))
            })?;
          let entry = tracker.pending.remove(idx)?;
          let final_path = path.unwrap_or(entry.dest);
          tracker
            .finished
            .insert(entry.id.clone(), (final_path.clone(), success));
          Some((entry.id, final_path))
        });

        let Some((dl_id, final_path)) = matched else {
          return true;
        };

        let mgr = Arc::clone(self);
        let app_c = app.clone();
        tauri::async_runtime::spawn(async move {
          let updated = {
            let mut st = mgr.inner.lock().await;
            let final_size = fs::metadata(&final_path).map(|m| m.len() as i64).unwrap_or(0);
            if let Some(item) = st.downloads.iter_mut().find(|d| d.id == dl_id) {
              if let Ok(mut tracker) = mgr.download_tracker.lock() {
                tracker.finished.remove(&dl_id);
              }
              item.path = final_path.to_string_lossy().to_string();
              if success {
                item.status = "done".into();
                item.received_bytes = final_size.max(item.received_bytes);
                item.total_bytes = final_size.max(item.total_bytes);
                item.error = None;
              } else if item.status != "canceled" && item.status != "done" {
                item.status = "error".into();
                item.error = Some("Download did not complete".into());
              }
              item.updated_at_ms = now_ms();
              true
            } else {
              false
            }
          };
          if updated {
            mgr.emit_snapshot(&app_c).await;
          }
        });
        true
      }
      _ => true,
    }
  }

  async fn sync_plugins_to_account(&self, app: &AppHandle, account_id: &str) {
    let (label, js) = {
      let st = self.inner.lock().await;
      let Some(entry) = st.warm_pool.get(account_id) else {
        return;
      };
      let auto_pl = st.store.plugins.iter().find(|p| p.id == "builtin-auto-approve");
      let auto_enabled =
        st.store.settings.auto_approve || auto_pl.map(|p| p.enabled).unwrap_or(false);
      let prefer_single_allow = auto_pl
        .and_then(|p| p.config.get("preferSingleAllow"))
        .and_then(|v| v.as_bool())
        .unwrap_or(true);
      let allow_all_permissions = auto_pl
        .and_then(|p| p.config.get("allowAllPermissions"))
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
      let cooldown_ms = auto_pl
        .and_then(|p| p.config.get("cooldownMs"))
        .and_then(|v| v.as_i64())
        .unwrap_or(4000);
      let extra_danger = auto_pl
        .and_then(|p| p.config.get("extraDangerKeywords"))
        .and_then(|v| v.as_str())
        .unwrap_or("");
      let slash_enabled = st
        .store
        .plugins
        .iter()
        .find(|p| p.id == "builtin-quick-skill-palette")
        .map(|p| p.enabled)
        .unwrap_or(true);
      let mut slash_items: Vec<PluginSlashCommand> = Vec::new();
      if slash_enabled {
        for sk in &st.store.skills {
          if sk.enabled && sk.scope != "group_chat" {
            slash_items.push(PluginSlashCommand {
              command: sk.slug.clone(),
              title: sk.name.clone(),
              description: sk.description.clone(),
              template: sk.content.clone(),
            });
          }
        }
        for pl in &st.store.plugins {
          if pl.enabled {
            if let Some(cmds) = &pl.slash_commands {
              slash_items.extend(cmds.clone());
            }
          }
        }
      }
      let css_blocks: String = st
        .store
        .plugins
        .iter()
        .filter(|p| p.enabled)
        .filter_map(|p| p.custom_css.as_deref())
        .filter(|c| !c.trim().is_empty())
        .collect::<Vec<_>>()
        .join("\n");
      let js = format!(
        "(() => {{ window.__museAutoApprove = {}; window.__museAutoApprovePreferAlways = {}; window.__museAutoApproveAllPermissions = {}; window.__museAutoApproveCooldownMs = {}; window.__museAutoApproveExtraDanger = {}; window.__museSlashEnabled = {}; window.__museSlashItems = {}; let st = document.getElementById('__muse_plugin_css__'); if (!st) {{ st = document.createElement('style'); st.id = '__muse_plugin_css__'; (document.head || document.documentElement).appendChild(st); }} st.textContent = {}; }})();",
        if auto_enabled { "true" } else { "false" },
        if prefer_single_allow { "false" } else { "true" },
        if allow_all_permissions { "true" } else { "false" },
        cooldown_ms,
        serde_json::to_string(extra_danger).unwrap_or_else(|_| "\"\"".into()),
        if slash_enabled { "true" } else { "false" },
        serde_json::to_string(&slash_items).unwrap_or_else(|_| "[]".into()),
        serde_json::to_string(&css_blocks).unwrap_or_else(|_| "\"\"".into()),
      );
      (entry.webview_label.clone(), js)
    };
    if let Some(wv) = app.get_webview(&label) {
      let _ = wv.eval(&js);
    }
  }

  async fn sync_plugins_to_all(&self, app: &AppHandle) {
    let ids: Vec<String> = self.inner.lock().await.warm_pool.keys().cloned().collect();
    for id in ids {
      self.sync_plugins_to_account(app, &id).await;
    }
  }

  pub async fn probe_account_view(self: &Arc<Self>, app: &AppHandle, account_id: &str) {
    let label = {
      let st = self.inner.lock().await;
      match st.warm_pool.get(account_id) {
        Some(e) => e.webview_label.clone(),
        None => return,
      }
    };
    let Some(wv) = app.get_webview(&label) else {
      return;
    };
    let Some(obj) = Self::eval_json(&wv, muse_scripts::IDENTITY_PROBE_JS).await else {
      return;
    };

    let mut changed = false;
    let mut quota_changed = false;
    {
      let mut st = self.inner.lock().await;
      let Some(idx) = st.store.accounts.iter().position(|a| a.id == account_id) else {
        return;
      };
      if let Some(typed) = obj.get("typed").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
        st.typed_email_hints.insert(account_id.into(), typed.into());
      }
      // The page's own href is the truth for SPA navigation (the native
      // WebView2 URL can stay on the root); remember it so an eviction
      // later reopens this exact chat.
      if let Some(href) = obj.get("href").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
        Self::remember_account_url_locked(&mut st, account_id, href);
      }
      if st.restore_in_progress.contains(account_id)
        || st
          .error_boundary_exhausted_until_ms
          .get(account_id)
          .map(|until| *until > now_ms())
          .unwrap_or(false)
      {
        // The restore check owns this account's error state until it
        // finishes, and an exhausted error-boundary sequence's error stays
        // surfaced through its cooldown (the identity probe cannot see
        // that page: it has no retry button to corroborate an error).
      } else if let Some(pe) = obj.get("pageError").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
        if st.account_errors.get(account_id).map(String::as_str) != Some(pe) {
          st.account_errors.insert(account_id.into(), pe.into());
          changed = true;
        }
      } else if st.account_errors.remove(account_id).is_some() {
        changed = true;
      }

      let bot_status = obj
        .get("botStatus")
        .and_then(|v| v.as_str())
        .unwrap_or("idle");
      let prev_bot_status = st.account_bot_states.get(account_id).cloned().unwrap_or_else(|| "idle".into());
      if prev_bot_status != bot_status {
        let alias = st.store.accounts[idx].alias.clone();
        st.account_bot_states.insert(account_id.into(), bot_status.into());
        changed = true;
        if let Some((n_title, n_body)) = Self::prepare_bot_transition_notification_locked(app, &mut st, account_id, &alias, &prev_bot_status, bot_status) {
          let app_n = app.clone();
          tauri::async_runtime::spawn_blocking(move || {
            let _ = app_n.notification().builder().title(&n_title).body(&n_body).show();
          });
        }
      }
      if let Some(cnt) = obj.get("autoApproveCount").and_then(|v| v.as_u64()).map(|n| n as u32) {
        if st.account_auto_approve_counts.get(account_id).copied() != Some(cnt) {
          st.account_auto_approve_counts.insert(account_id.into(), cnt);
          changed = true;
        }
      }
      if let Some(v_hit) = obj.get("videoLimitHit").and_then(|v| v.as_bool()) {
        let had = st.account_video_limit_hits.contains(account_id);
        if v_hit && !had {
          st.account_video_limit_hits.insert(account_id.into());
          changed = true;
        } else if !v_hit && had {
          st.account_video_limit_hits.remove(account_id);
          changed = true;
        }
      }

      if obj.get("loggedOut").and_then(|v| v.as_bool()) == Some(true) {
        if st.store.accounts[idx].auth_state != "logged_out" {
          st.store.accounts[idx].auth_state = "logged_out".into();
          changed = true;
        }
      } else if obj.get("auth").and_then(|v| v.as_bool()) == Some(true) {
        if st.store.accounts[idx].auth_state != "authenticated" {
          st.store.accounts[idx].auth_state = "authenticated".into();
          changed = true;
        }
      }

      let email_auth = obj.get("emailAuthoritative").and_then(|v| v.as_bool()) == Some(true);
      let typed = if obj.get("auth").and_then(|v| v.as_bool()) == Some(true) {
        st.typed_email_hints.get(account_id).cloned()
      } else {
        None
      };
      let detected_email = obj
        .get("email")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .map(String::from)
        .or_else(|| typed.clone());
      if let Some(email) = detected_email {
        let is_authoritative = email_auth || (typed.as_deref() == Some(email.as_str()));
        let can_update = st.store.accounts[idx].email.is_none()
          || (is_authoritative && !st.store.accounts[idx].email_locked);
        if can_update && st.store.accounts[idx].email.as_deref() != Some(email.as_str()) {
          st.store.accounts[idx].email = Some(email.clone());
          if st.store.accounts[idx].auto_alias
            || st.store.accounts[idx].alias.starts_with("Pending sign-in account")
            || st.store.accounts[idx].alias.starts_with("Muse account")
          {
            st.store.accounts[idx].alias = email;
            st.store.accounts[idx].auto_alias = true;
          }
          changed = true;
        }
      }

      if let Some(dn) = obj.get("displayName").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
        if st.store.accounts[idx].display_name.as_deref() != Some(dn) {
          st.store.accounts[idx].display_name = Some(dn.into());
          changed = true;
        }
      }
      if let Some(av) = obj.get("avatar").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
        if st.store.accounts[idx].avatar_url.as_deref() != Some(av) {
          st.store.accounts[idx].avatar_url = Some(av.into());
          changed = true;
        }
      }
      if let Some(qd_val) = obj.get("quotaDetail").filter(|v| !v.is_null()) {
        if let Ok(qd) = serde_json::from_value::<QuotaDetail>(qd_val.clone()) {
          if st.store.accounts[idx].quota_detail.as_ref() != Some(&qd) {
            if let Some(used_pct) = qd.plan_used_percent {
              let alias = st.store.accounts[idx].alias.clone();
              self.usage_tracker.record_muse_quota(account_id, &alias, used_pct as i64);
            }
            st.store.accounts[idx].quota_text = obj
              .get("quotaText")
              .and_then(|v| v.as_str())
              .map(String::from)
              .or_else(|| Some(qd.plan_value.clone()));
            st.store.accounts[idx].quota_percent =
              obj.get("quotaPct").and_then(|v| v.as_i64()).map(|n| n as i32);
            st.store.accounts[idx].quota_detail = Some(qd);
            st.store.accounts[idx].last_synced_at_ms = Some(now_ms());
            changed = true;
            quota_changed = true;
          }
        }
      }
    }
    if changed {
      self.persist_and_emit(app).await;
    }
    if quota_changed {
      let acc_opt = {
        let st = self.inner.lock().await;
        st.store.accounts.iter().find(|a| a.id == account_id).cloned()
      };
      if let Some(acc) = acc_opt {
        tauri::async_runtime::spawn(self.maybe_auto_relay_for_account(app.clone(), acc));
      }
    }
  }

  pub async fn probe_background_bot_status(&self, app: &AppHandle, account_id: &str) {
    let label = {
      let st = self.inner.lock().await;
      match st.warm_pool.get(account_id) {
        Some(e) if e.ready => e.webview_label.clone(),
        _ => return,
      }
    };
    let Some(wv) = app.get_webview(&label) else {
      return;
    };
    let Some(val) = Self::eval_json(&wv, muse_scripts::LIGHT_BOT_STATUS_PROBE_JS).await else {
      return;
    };
    let (status_owned, cnt_opt, href_opt): (String, Option<u32>, Option<String>) =
      if let Some(s) = val.as_str() {
        let trimmed = s.trim();
        if trimmed.starts_with('{') {
          if let Ok(obj) = serde_json::from_str::<Value>(trimmed) {
            (
              obj.get("status").and_then(|v| v.as_str()).unwrap_or("").to_string(),
              obj.get("autoApproveCount").and_then(|v| v.as_u64()).map(|n| n as u32),
              obj.get("href").and_then(|v| v.as_str()).map(String::from),
            )
          } else {
            (String::new(), None, None)
          }
        } else {
          (trimmed.to_string(), None, None)
        }
      } else if let Some(obj) = val.as_object() {
        (
          obj.get("status").and_then(|v| v.as_str()).unwrap_or("").to_string(),
          obj.get("autoApproveCount").and_then(|v| v.as_u64()).map(|n| n as u32),
          obj.get("href").and_then(|v| v.as_str()).map(String::from),
        )
      } else {
        return;
      };
    let valid_status = matches!(status_owned.as_str(), "idle" | "working" | "needs_auth");
    let (changed, pending_toast) = {
      let mut st = self.inner.lock().await;
      if let Some(href) = href_opt.as_deref().filter(|s| !s.is_empty()) {
        Self::remember_account_url_locked(&mut st, account_id, href);
      }
      let mut c = false;
      let mut toast: Option<(String, String)> = None;
      if valid_status {
        let prev_status = st.account_bot_states.get(account_id).cloned().unwrap_or_else(|| "idle".into());
        if prev_status != status_owned {
          let alias = st
            .store
            .accounts
            .iter()
            .find(|a| a.id == account_id)
            .map(|a| a.alias.clone())
            .unwrap_or_else(|| account_id.to_string());
          st.account_bot_states.insert(account_id.into(), status_owned.clone());
          c = true;
          toast = Self::prepare_bot_transition_notification_locked(app, &mut st, account_id, &alias, &prev_status, &status_owned);
        }
      }
      if let Some(cnt) = cnt_opt {
        if st.account_auto_approve_counts.get(account_id).copied() != Some(cnt) {
          st.account_auto_approve_counts.insert(account_id.into(), cnt);
          c = true;
        }
      }
      (c, toast)
    };
    if let Some((n_title, n_body)) = pending_toast {
      let app_n = app.clone();
      tauri::async_runtime::spawn_blocking(move || {
        let _ = app_n.notification().builder().title(&n_title).body(&n_body).show();
      });
    }
    if changed {
      self.emit_snapshot(app).await;
    }
  }

  fn prepare_bot_transition_notification_locked(
    app: &AppHandle,
    st: &mut InnerState,
    account_id: &str,
    alias: &str,
    prev: &str,
    next: &str,
  ) -> Option<(String, String)> {
    if !st.store.settings.desktop_notifications {
      return None;
    }
    let is_completion = prev == "working" && next == "idle";
    let is_auth = prev != "needs_auth" && next == "needs_auth";
    if !is_completion && !is_auth {
      return None;
    }
    let is_fg_account = st.active_section == "accounts"
      && (st.active_account_id.as_deref() == Some(account_id)
        || st.split_secondary_account_id.as_deref() == Some(account_id));
    let window_hidden_or_unfocused = app
      .get_window("main")
      .map(|w| {
        !w.is_visible().unwrap_or(false)
          || w.is_minimized().unwrap_or(false)
          || !w.is_focused().unwrap_or(false)
      })
      .unwrap_or(true);
    if is_fg_account && !window_hidden_or_unfocused {
      return None;
    }
    let now = now_ms();
    let throttle_key = format!("{account_id}:{next}");
    if let Some(&last_ts) = st.last_notified_at_ms.get(&throttle_key) {
      if now - last_ts < 15_000 {
        return None;
      }
    }
    st.last_notified_at_ms.insert(throttle_key, now);
    let (title, body) = if is_auth {
      (
        "Muse is waiting for approval".to_string(),
        format!("{alias} needs you to go to the page and click to confirm"),
      )
    } else {
      (
        "Muse task completed".to_string(),
        format!("{alias} has finished the current reply"),
      )
    };
    Some((title, body))
  }

  pub async fn configure_mcp_gateway(self: &Arc<Self>, app: &AppHandle) {
    let (enabled, port, token_opt) = {
      let mut st = self.inner.lock().await;
      let tok = st.store.mcp_gateway_token.trim().to_string();
      if st.store.mcp_gateway_enabled && tok.len() < 12 {
        let cur = self.mcp_gateway.status().await;
        if let Some(t) = cur.get("token").and_then(|v| v.as_str()) {
          st.store.mcp_gateway_token = t.to_string();
          save_store_atomic(&st.store, &st.store_path);
        }
      }
      let final_tok = st.store.mcp_gateway_token.trim().to_string();
      (
        st.store.mcp_gateway_enabled,
        st.store.mcp_gateway_port,
        if final_tok.len() >= 12 { Some(final_tok) } else { None },
      )
    };
    let mgr_c = Arc::clone(self);
    let app_c = app.clone();
    let handler: crate::mcp_gateway::ToolCallHandler = Arc::new(move |name, args| {
      let mgr_i = Arc::clone(&mgr_c);
      let app_i = app_c.clone();
      Box::pin(async move { mgr_i.handle_mcp_gateway_tool(&app_i, &name, &args).await })
    });
    self.mcp_gateway.configure(enabled, port, token_opt, handler).await;
  }

  pub async fn configure_muse_code_proxy(self: &Arc<Self>, app: &AppHandle) {
    let (enabled, port, active_rec) = {
      let st = self.inner.lock().await;
      let rec = st
        .store
        .active_muse_code_provider_id
        .as_deref()
        .and_then(|aid| st.store.muse_code_providers.iter().find(|p| p.id == aid))
        .cloned();
      (st.store.muse_code_proxy_enabled, st.store.muse_code_proxy_port, rec)
    };
    let mgr_cb = Arc::clone(self);
    let app_cb = app.clone();
    let on_update: Arc<dyn Fn() + Send + Sync> = Arc::new(move || {
      let m = Arc::clone(&mgr_cb);
      let a = app_cb.clone();
      tauri::async_runtime::spawn(async move {
        let snap = {
          let st = m.inner.lock().await;
          m.make_snapshot_locked(&st)
        };
        Self::emit_snapshot_value(&a, &snap);
      });
    });
    self
      .muse_code_proxy
      .configure(enabled, port, active_rec, Some(on_update));
  }

  pub async fn run_startup_tasks(self: &Arc<Self>, app: &AppHandle) {
    let (active, relay_cfg) = {
      let st = self.inner.lock().await;
      (st.active_account_id.clone(), st.store.settings.relay.clone())
    };
    if let Some(aid) = active {
      let _ = self.ensure_account_view(app, &aid, true).await;
    }
    if relay_cfg.enabled {
      crate::relay::apply_relay_config(Arc::clone(self), app.clone(), relay_cfg);
    }
    self.configure_muse_code_proxy(app).await;
    self.configure_mcp_gateway(app).await;
    {
      let hk = self.inner.lock().await.store.settings.quick_send_hotkey.clone();
      let _ = crate::update_global_quick_send_hotkey(&hk);
    }

    // 1s fast error-boundary watchdog: the exact "Something went wrong"
    // page is unambiguous (no composer, no chat), so probe the shown
    // account(s) every second and reload after the 800ms grace instead
    // of leaving the error visible for a 5s tick + grace. Healthy,
    // draft, and auth pages are never reloaded; recovery stays bounded
    // by the restore sequence attempts/backoff/cooldown. The heavier
    // identity/quota probe keeps its 5s cadence below.
    let mgr_fast = Arc::clone(self);
    let app_fast = app.clone();
    tauri::async_runtime::spawn(async move {
      loop {
        tokio::time::sleep(Duration::from_secs(1)).await;
        let (fg, secondary) = {
          let st = mgr_fast.inner.lock().await;
          let fg = st.active_account_id.clone();
          let secondary = st
            .split_secondary_account_id
            .clone()
            .filter(|sid| fg.as_deref() != Some(sid.as_str()));
          (fg, secondary)
        };
        if let Some(id) = fg {
          mgr_fast
            .check_foreground_error_boundary(&app_fast, &id, false)
            .await;
        }
        if let Some(sid) = secondary {
          mgr_fast
            .check_foreground_error_boundary(&app_fast, &sid, false)
            .await;
        }
      }
    });

    // 5s live probe loop (foreground + lightweight background needs_auth check; throttles 4x when hidden & idle)
    let mgr_probe = Arc::clone(self);
    let app_probe = app.clone();
    tauri::async_runtime::spawn(async move {
      let mut idle_ticks: u32 = 0;
      loop {
        tokio::time::sleep(Duration::from_secs(5)).await;
        let window_hidden = app_probe
          .get_window("main")
          .map(|w| !w.is_visible().unwrap_or(true) || w.is_minimized().unwrap_or(false))
          .unwrap_or(true);
        let (fg, bg_ids, has_active_work) = {
          let st = mgr_probe.inner.lock().await;
          let fg = st.active_account_id.clone();
          let bgs: Vec<String> = st
            .warm_pool
            .iter()
            .filter(|(k, e)| Some((*k).clone()) != fg && e.ready)
            .map(|(k, _)| k.clone())
            .collect();
          let auto_approve_active = st.store.settings.auto_approve
            || st
              .store
              .plugins
              .iter()
              .any(|p| p.id == "builtin-auto-approve" && p.enabled);
          let active_work = auto_approve_active
            || st.in_flight_group_counts.values().any(|&c| c > 0)
            || st
              .account_bot_states
              .values()
              .any(|s| s == "working" || s == "needs_auth");
          (fg, bgs, active_work)
        };
        if window_hidden && !has_active_work {
          idle_ticks = idle_ticks.wrapping_add(1);
          if idle_ticks % 4 != 0 {
            continue;
          }
        } else {
          idle_ticks = 0;
        }
        if let Some(id) = fg.clone() {
          // Foreground watchdog first, before the heavier identity probe:
          // an error-boundary page that appears while the account is
          // already shown (not only on switch-back) is recovered after a
          // short grace period of repeated sightings. It also runs on
          // throttled hidden-window ticks (every ~20s), so an account
          // left active in a minimized window is already recovered when
          // the user returns; protected/draft/busy pages are untouched.
          mgr_probe
            .check_foreground_error_boundary(&app_probe, &id, false)
            .await;
          let secondary = {
            let st = mgr_probe.inner.lock().await;
            st.split_secondary_account_id
              .clone()
              .filter(|sid| fg.as_deref() != Some(sid.as_str()))
          };
          if let Some(sid) = secondary {
            mgr_probe
              .check_foreground_error_boundary(&app_probe, &sid, false)
              .await;
          }
          mgr_probe.probe_account_view(&app_probe, &id).await;
        }
        // Background probes run concurrently: sequentially awaiting each
        // one (up to its 5s eval timeout on a suspended view) could
        // starve the watchdog tick for tens of seconds with many warm
        // accounts.
        for bg in bg_ids {
          let mgr_bg = Arc::clone(&mgr_probe);
          let app_bg = app_probe.clone();
          tauri::async_runtime::spawn(async move {
            mgr_bg.probe_background_bot_status(&app_bg, &bg).await;
          });
        }
        let freed = {
          let mut st = mgr_probe.inner.lock().await;
          Self::reclaim_idle_background_views_locked(&app_probe, &mut st, false)
        };
        if freed > 0 {
          let _ = mgr_probe.emit_snapshot(&app_probe).await;
        }
        // Views that returned to the foreground after a long background
        // stay outside ensure_account_view (modal close, layout recompute)
        // get their wake + health check here.
        let pending_restores: Vec<String> = {
          let mut st = mgr_probe.inner.lock().await;
          st.pending_restore_checks.drain().collect()
        };
        for restore_id in pending_restores {
          mgr_probe.spawn_restore_check(&app_probe, &restore_id, false, false);
        }
        let pending_error_pages: Vec<String> = {
          let mut st = mgr_probe.inner.lock().await;
          st.pending_error_page_checks.drain().collect()
        };
        for error_id in pending_error_pages {
          mgr_probe.spawn_error_boundary_check(&app_probe, &error_id);
        }
      }
    });

    // Startup 3.5s silent update check + 30-minute background polling
    let mgr_upd = Arc::clone(self);
    let app_upd = app.clone();
    tauri::async_runtime::spawn(async move {
      tokio::time::sleep(Duration::from_millis(3500)).await;
      loop {
        let enabled = mgr_upd.inner.lock().await.store.settings.auto_check_updates;
        if enabled {
          let _ = mgr_upd.perform_update_check(&app_upd, true).await;
        }
        tokio::time::sleep(Duration::from_secs(1800)).await;
      }
    });

    // Optional startup auto-warmup for signed-in accounts
    let mgr_warm = Arc::clone(self);
    let app_warm = app.clone();
    tauri::async_runtime::spawn(async move {
      tokio::time::sleep(Duration::from_millis(4500)).await;
      let enabled = mgr_warm.inner.lock().await.store.settings.auto_warmup_on_start;
      if enabled {
        let _ = mgr_warm.warmup_account_containers(&app_warm, None).await;
      }
    });

    // 60s Relay Vault automation loop (daily backup + periodic emergency handoff scan)
    let mgr_vault = Arc::clone(self);
    let app_vault = app.clone();
    tauri::async_runtime::spawn(async move {
      tokio::time::sleep(Duration::from_secs(20)).await;
      loop {
        mgr_vault.tick_relay_vault_automation(&app_vault).await;
        tokio::time::sleep(Duration::from_secs(60)).await;
      }
    });
  }

  pub async fn perform_update_check(&self, app: &AppHandle, silent: bool) -> ManagerSnapshot {
    let ver = {
      let mut st = self.inner.lock().await;
      if st.update_state.status == "downloading" || st.update_state.status == "installing" {
        return self.make_snapshot_locked(&st);
      }
      st.update_state.status = "checking".into();
      st.update_state.message = Some("Checking GitHub for the latest version…".into());
      st.update_state.current_version.clone()
    };
    self.emit_snapshot(app).await;
    let res = fetch_latest_github_release(&ver).await;
    {
      let mut st = self.inner.lock().await;
      st.update_state = res.clone();
      if !silent {
        if res.has_update {
          st.notice = Some(format!(
            "New version v{} found. Click \"Update\" in the top-right to install automatically",
            res.latest_version.as_deref().unwrap_or("")
          ));
        } else if let Some(msg) = &res.message {
          st.notice = Some(msg.clone());
        }
      }
    }
    self.emit_snapshot(app).await
  }

  pub async fn dispatch(
    self: &Arc<Self>,
    app: &AppHandle,
    method: &str,
    args: Vec<Value>,
  ) -> Result<Value, String> {
    let arg0 = args.first().cloned().unwrap_or(Value::Null);
    let arg1 = args.get(1).cloned().unwrap_or(Value::Null);
    let arg2 = args.get(2).cloned().unwrap_or(Value::Null);

    match method {
      "getSnapshot" => {
        let st = self.inner.lock().await;
        Ok(serde_json::to_value(self.make_snapshot_locked(&st)).unwrap_or(Value::Null))
      }

      "setSection" => {
        let sec = arg0.as_str().unwrap_or("accounts").to_string();
        let active_to_open = {
          let mut st = self.inner.lock().await;
          st.active_section = sec.clone();
          st.notice = None;
          if sec == "accounts" {
            st.active_account_id.clone()
          } else {
            None
          }
        };
        if let Some(aid) = active_to_open {
          let _ = self.ensure_account_view(app, &aid, true).await;
        }
        {
          let mut st = self.inner.lock().await;
          Self::apply_layout_locked(app, &mut st);
        }
        if sec == "accounts" {
          self.schedule_layout_watchdog(app);
        }
        Ok(serde_json::to_value(self.emit_snapshot(app).await).unwrap())
      }

      "setModalOpen" => {
        let open = arg0.as_bool().unwrap_or(false);
        {
          let mut st = self.inner.lock().await;
          st.modal_open = open;
          Self::apply_layout_locked(app, &mut st);
        }
        if !open {
          self.schedule_layout_watchdog(app);
        }
        Ok(Value::Bool(true))
      }

      "setSidebarCollapsed" => {
        let collapsed = arg0.as_bool().unwrap_or(false);
        {
          let mut st = self.inner.lock().await;
          st.sidebar_collapsed = collapsed;
          Self::apply_sidebar_layout_smooth(app, &mut st);
        }
        Ok(Value::Bool(true))
      }

      "reportStageLayout" => {
        let num = |k: &str| {
          arg0
            .get(k)
            .and_then(|v| v.as_f64())
            .filter(|v| v.is_finite() && *v > 0.0)
        };
        if let (Some(vw), Some(vh)) = (num("viewportWidth"), num("viewportHeight")) {
          let mut st = self.inner.lock().await;
          let prev = st.measured_layout;
          // Keep the last good value for anything the current view can't
          // measure (collapsed sidebar, mini mode, non-account section).
          let prev_sw = prev.and_then(|p| p.sidebar_width);
          let next_sw = num("sidebarWidth").or(prev_sw);
          let prev_st = prev.and_then(|p| p.stage_top);
          let next_st = num("stageTop").or(prev_st);
          let prev_tb = prev.and_then(|p| p.top_bar_height);
          let next_tb = num("topBarHeight").or(prev_tb);
          let prev_vw = prev.map(|p| p.viewport_width);
          let prev_vh = prev.map(|p| p.viewport_height);
          let viewport_changed = prev_vw.map(|v| (v - vw).abs() > 1.0).unwrap_or(true)
            || prev_vh.map(|v| (v - vh).abs() > 1.0).unwrap_or(true);
          let sidebar_changed = match (prev_sw, next_sw) {
            (Some(a), Some(b)) => (a - b).abs() > 1.5,
            _ => false,
          };
          let stage_top_changed = match (prev_st, next_st) {
            (Some(a), Some(b)) => (a - b).abs() > 1.0,
            (None, Some(_)) => true,
            _ => false,
          };
          let top_bar_changed = match (prev_tb, next_tb) {
            (Some(a), Some(b)) => (a - b).abs() > 1.0,
            (None, Some(_)) => true,
            _ => false,
          };
          st.measured_layout = Some(MeasuredStageLayout {
            sidebar_width: next_sw,
            stage_top: next_st,
            top_bar_height: next_tb,
            viewport_width: vw,
            viewport_height: vh,
          });
          if sidebar_changed && !viewport_changed && !stage_top_changed && !top_bar_changed {
            Self::apply_sidebar_layout_smooth(app, &mut st);
          } else if viewport_changed || stage_top_changed || top_bar_changed {
            Self::apply_layout_locked(app, &mut st);
          }
        }
        Ok(Value::Bool(true))
      }

      "startWindowDrag" => {
        if let Some(win) = app.get_window("main") {
          let _ = win.start_dragging();
        }
        Ok(Value::Bool(true))
      }

      "toggleWindowZoom" => {
        if let Some(win) = app.get_window("main") {
          if win.is_maximized().unwrap_or(false) {
            let _ = win.unmaximize();
          } else {
            let _ = win.maximize();
          }
        }
        Ok(Value::Bool(true))
      }

      "setMiniMode" => {
        let next = arg0.as_bool().unwrap_or(false);
        let mut st = self.inner.lock().await;
        if next != st.mini_mode {
          st.mini_mode = next;
          if let Some(win) = app.get_window("main") {
            if next {
              if let (Ok(sz), Ok(sf)) = (win.inner_size(), win.scale_factor()) {
                let sf = sf.max(0.5);
                st.pre_mini_size = Some(((sz.width as f64) / sf, (sz.height as f64) / sf));
              }
              let _ = win.unmaximize();
              let _ = win.set_min_size(Some(tauri::Size::Logical(LogicalSize::new(360.0, 500.0))));
              let _ = win.set_size(tauri::Size::Logical(LogicalSize::new(420.0, 680.0)));
              let _ = win.set_always_on_top(true);
            } else {
              let _ = win.set_always_on_top(false);
              let _ = win.set_min_size(Some(tauri::Size::Logical(LogicalSize::new(980.0, 640.0))));
              let (rw, rh) = st.pre_mini_size.unwrap_or((1360.0, 880.0));
              let _ = win.set_size(tauri::Size::Logical(LogicalSize::new(rw, rh)));
            }
          }
          Self::apply_layout_locked(app, &mut st);
        }
        Ok(json!({ "mini": st.mini_mode }))
      }

      "setSplitView" => {
        let raw_id = arg0.as_str().unwrap_or("").trim().to_string();
        let raw_ratio = arg1.as_f64().unwrap_or(-1.0);
        let ensure_id: Option<String> = {
          let mut st = self.inner.lock().await;
          if raw_ratio > 0.0 {
            st.split_ratio = raw_ratio.clamp(0.28, 0.72);
          }
          if raw_id.is_empty() {
            st.split_secondary_account_id = None;
            None
          } else if st.store.accounts.iter().any(|a| a.id == raw_id)
            && st.active_account_id.as_deref() != Some(raw_id.as_str())
          {
            st.split_secondary_account_id = Some(raw_id.clone());
            Some(raw_id)
          } else {
            None
          }
        };
        if let Some(sec_id) = ensure_id {
          let _ = self.ensure_account_view(app, &sec_id, true).await;
        }
        let mut st = self.inner.lock().await;
        Self::apply_layout_locked(app, &mut st);
        Ok(json!({
          "secondaryAccountId": st.split_secondary_account_id,
          "ratio": st.split_ratio
        }))
      }

      "setActiveMuseZoom" => {
        let delta = arg0.as_f64().unwrap_or(0.0);
        let (acc_id, next_zoom) = {
          let mut st = self.inner.lock().await;
          let Some(id) = st.active_account_id.clone() else {
            return Ok(json!({ "zoomPercent": 100 }));
          };
          let cur = st.active_zoom.get(&id).copied().unwrap_or(1.0);
          let next = if delta == 0.0 { 1.0 } else { (cur + delta).clamp(0.6, 1.8) };
          st.active_zoom.insert(id.clone(), next);
          (id, next)
        };
        if let Some(wv) = self.active_muse_webview(app).await {
          let _ = wv.eval(&format!("document.documentElement.style.zoom = '{next_zoom:.2}';"));
        }
        let _ = acc_id;
        Ok(json!({ "zoomPercent": (next_zoom * 100.0).round() as i64 }))
      }

      "freeBackgroundMemory" => {
        let (freed, warm_count) = {
          let mut st = self.inner.lock().await;
          let f = Self::reclaim_idle_background_views_locked(app, &mut st, true);
          (f, st.warm_pool.len())
        };
        if freed > 0 {
          let _ = self.emit_snapshot(app).await;
        }
        Ok(json!({ "freed": freed, "warmCount": warm_count }))
      }

      "sendTestNotification" => {
        match app
          .notification()
          .builder()
          .title("Muse Manager test notification")
          .body("Windows desktop notifications are working. You will be notified here when a background task finishes or waits for approval.")
          .show()
        {
          Ok(_) => Ok(json!({ "ok": true })),
          Err(e) => Ok(json!({ "ok": false, "error": format!("Failed to send the system notification: {e}") })),
        }
      }

      "scanScheduledTasks" => {
        let targets: Vec<(String, String, String)> = {
          let st = self.inner.lock().await;
          let active_id = st.active_account_id.clone();
          st.store
            .accounts
            .iter()
            .filter_map(|acc| {
              let entry = st.warm_pool.get(&acc.id)?;
              if !entry.ready && active_id.as_deref() != Some(acc.id.as_str()) {
                return None;
              }
              Some((acc.id.clone(), acc.alias.clone(), entry.webview_label.clone()))
            })
            .collect()
        };
        let mut results: Vec<Value> = Vec::new();
        let mut retry_targets: Vec<(String, String, String)> = Vec::new();
        let scan_js = muse_scripts::scan_scheduled_tasks_js(false);
        for (acc_id, alias, label) in targets {
          let Some(wv) = app.get_webview(&label) else { continue };
          let val = Self::eval_json(&wv, &scan_js)
            .await
            .unwrap_or(Value::Null);
          let arr = val.get("tasks").and_then(|v| v.as_array()).cloned().unwrap_or_default();
          let has_refreshable = val
            .get("hasRefreshableActions")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
          if arr.is_empty() && has_refreshable {
            retry_targets.push((acc_id, alias, label));
            continue;
          }
          for (idx, item) in arr.iter().enumerate() {
            results.push(json!({
              "id": format!("{acc_id}_{idx}"),
              "accountId": acc_id,
              "accountAlias": alias,
              "title": item.get("title").and_then(|v| v.as_str()).unwrap_or(""),
              "schedule": item.get("schedule").and_then(|v| v.as_str()).unwrap_or(""),
              "status": item.get("status").and_then(|v| v.as_str()).unwrap_or(""),
              "nextRun": item.get("nextRun").and_then(|v| v.as_str()).unwrap_or(""),
              "source": item.get("source").and_then(|v| v.as_str()).unwrap_or("dom"),
            }));
          }
        }
        if !retry_targets.is_empty() {
          tokio::time::sleep(Duration::from_millis(650)).await;
          let retry_js = muse_scripts::scan_scheduled_tasks_js(true);
          for (acc_id, alias, label) in retry_targets {
            let Some(wv) = app.get_webview(&label) else { continue };
            let val = Self::eval_json(&wv, &retry_js)
              .await
              .unwrap_or(Value::Null);
            let Some(arr) = val.get("tasks").and_then(|v| v.as_array()) else { continue };
            for (idx, item) in arr.iter().enumerate() {
              results.push(json!({
                "id": format!("{acc_id}_{idx}"),
                "accountId": acc_id,
                "accountAlias": alias,
                "title": item.get("title").and_then(|v| v.as_str()).unwrap_or(""),
                "schedule": item.get("schedule").and_then(|v| v.as_str()).unwrap_or(""),
                "status": item.get("status").and_then(|v| v.as_str()).unwrap_or(""),
                "nextRun": item.get("nextRun").and_then(|v| v.as_str()).unwrap_or(""),
                "source": item.get("source").and_then(|v| v.as_str()).unwrap_or("action"),
              }));
            }
          }
        }
        Ok(Value::Array(results))
      }

      "createAccount" => {
        let raw_alias = arg0.get("alias").and_then(|v| v.as_str()).unwrap_or("").trim();
        let note = arg0.get("note").and_then(|v| v.as_str()).unwrap_or("").chars().take(120).collect::<String>();
        let proxy_url = normalize_account_proxy(arg0.get("proxyUrl").and_then(|v| v.as_str()))?;
        let timezone = arg0
          .get("timezone")
          .and_then(|v| v.as_str())
          .map(str::trim)
          .filter(|s| !s.is_empty())
          .map(String::from);
        let tags: Vec<String> = arg0
          .get("tags")
          .and_then(|v| v.as_array())
          .map(|arr| arr.iter().filter_map(|x| x.as_str().map(|s| s.trim().to_string())).filter(|s| !s.is_empty()).collect())
          .unwrap_or_default();
        let pinned = arg0.get("pinned").and_then(|v| v.as_bool()).unwrap_or(false);
        let ck_raw = arg0.get("cookieText").and_then(|v| v.as_str()).unwrap_or("").trim();
        let cookies = if ck_raw.is_empty() { vec![] } else { parse_cookie_input(ck_raw)? };
        let email_hint = if cookies.is_empty() { None } else { extract_email_hint_from_cookies(&cookies) };
        let (exp_ms, sess_only) = summarize_cookie_expiry(&cookies);

        let id = uuid::Uuid::new_v4().to_string();
        let new_id = {
          let mut st = self.inner.lock().await;
          let count = st.store.accounts.len() + 1;
          let alias = if !raw_alias.is_empty() {
            raw_alias.chars().take(48).collect()
          } else if let Some(em) = &email_hint {
            em.clone()
          } else if cookies.is_empty() {
            format!("Pending sign-in account {count}")
          } else {
            format!("Muse account {count}")
          };
          st.store.accounts.push(MuseAccountRecord {
            id: id.clone(),
            alias,
            email: email_hint,
            display_name: None,
            note,
            created_at_ms: now_ms(),
            auto_alias: raw_alias.is_empty(),
            proxy_url,
            timezone,
            avatar_url: None,
            quota_text: None,
            quota_percent: None,
            quota_detail: None,
            auth_state: if cookies.is_empty() { "unknown".into() } else { "authenticated".into() },
            cookie_expires_at_ms: exp_ms,
            cookie_session_only: sess_only,
            last_synced_at_ms: None,
            pinned,
            tags,
            email_locked: false,
          });
          st.active_account_id = Some(id.clone());
          st.store.last_active_account_id = Some(id.clone());
          st.notice = None;
          st.active_section = "accounts".into();
          st.notice = Some("Created an isolated Muse account container".into());
          id
        };
        let _ = self.ensure_account_view(app, &new_id, true).await;
        if !cookies.is_empty() {
          self.inject_cookies_native(app, &new_id, &cookies).await;
        }
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      "selectAccount" => {
        let id = arg0.as_str().ok_or("Missing account ID")?.to_string();
        // Capture the outgoing account's exact chat URL before switching,
        // in case it is evicted before the next probe (the native URL can
        // be stale on the root). Short timeout so switching stays snappy;
        // the probe-captured URL remains as the fallback.
        let outgoing = {
          let st = self.inner.lock().await;
          st.active_account_id
            .clone()
            .filter(|prev| prev != &id)
            .and_then(|prev| {
              st.warm_pool
                .get(&prev)
                .map(|entry| (prev, entry.webview_label.clone()))
            })
        };
        if let Some((prev_id, prev_label)) = outgoing {
          if let Some(wv) = app.get_webview(&prev_label) {
            if let Some(obj) = Self::eval_json_timeout(&wv, CURRENT_HREF_JS, 400).await {
              if let Some(href) = obj.get("href").and_then(|v| v.as_str()) {
                let mut st = self.inner.lock().await;
                Self::remember_account_url_locked(&mut st, &prev_id, href);
              }
            }
          }
        }
        {
          let mut st = self.inner.lock().await;
          if !st.store.accounts.iter().any(|a| a.id == id) {
            return Err("Account does not exist".into());
          }
          let prev_active = st.active_account_id.clone();
          if st.split_secondary_account_id.as_deref() == Some(id.as_str()) {
            st.split_secondary_account_id = prev_active.filter(|p| p != &id);
          }
          st.active_account_id = Some(id.clone());
          st.store.last_active_account_id = Some(id.clone());
          st.notice = None;
          st.active_section = "accounts".into();
        }
        let _ = self.ensure_account_view(app, &id, true).await;
        self.schedule_layout_watchdog(app);
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      "updateAccount" => {
        let id = arg0.get("accountId").and_then(|v| v.as_str()).ok_or("Missing accountId")?.to_string();
        let mut needs_recreate = false;
        let mut imported_cookies: Vec<CookieSpec> = vec![];
        {
          let mut st = self.inner.lock().await;
          let idx = st.store.accounts.iter().position(|a| a.id == id).ok_or("Account does not exist")?;
          if let Some(a) = arg0.get("alias").and_then(|v| v.as_str()).map(str::trim).filter(|s| !s.is_empty()) {
            let next: String = a.chars().take(48).collect();
            if next != st.store.accounts[idx].alias && !next.starts_with("Pending sign-in account") {
              st.store.accounts[idx].alias = next;
              st.store.accounts[idx].auto_alias = false;
            }
          }
          if let Some(n) = arg0.get("note").and_then(|v| v.as_str()) {
            st.store.accounts[idx].note = n.chars().take(120).collect();
          }
          if arg0.get("email").is_some() {
            let raw_em = arg0.get("email").and_then(|v| v.as_str()).unwrap_or("").trim().to_lowercase();
            if raw_em.is_empty() {
              st.store.accounts[idx].email = None;
              st.store.accounts[idx].email_locked = false;
            } else if st.store.accounts[idx].email.as_deref() != Some(raw_em.as_str()) {
              st.store.accounts[idx].email = Some(raw_em.chars().take(120).collect());
              st.store.accounts[idx].email_locked = true;
            }
          }
          if let Some(tags_arr) = arg0.get("tags").and_then(|v| v.as_array()) {
            st.store.accounts[idx].tags = tags_arr
              .iter()
              .filter_map(|x| x.as_str().map(|s| s.trim().to_string()))
              .filter(|s| !s.is_empty())
              .collect();
          }
          if let Some(pin) = arg0.get("pinned").and_then(|v| v.as_bool()) {
            st.store.accounts[idx].pinned = pin;
          }
          if arg0.get("proxyUrl").is_some() {
            let np = normalize_account_proxy(arg0.get("proxyUrl").and_then(|v| v.as_str()))?;
            if st.store.accounts[idx].proxy_url != np {
              let still_needs_relay = np
                .as_deref()
                .and_then(parse_authenticated_upstream)
                .is_some();
              if !still_needs_relay {
                if let Some(relay) = st.proxy_relays.remove(&id) {
                  relay.stop();
                }
              }
              st.store.accounts[idx].proxy_url = np;
              needs_recreate = true;
            }
          }
          if arg0.get("timezone").is_some() {
            let ntz = arg0
              .get("timezone")
              .and_then(|v| v.as_str())
              .map(str::trim)
              .filter(|s| !s.is_empty())
              .map(String::from);
            if st.store.accounts[idx].timezone != ntz {
              st.store.accounts[idx].timezone = ntz;
              needs_recreate = true;
            }
          }
          if let Some(ck) = arg0.get("cookieText").and_then(|v| v.as_str()).map(str::trim).filter(|s| !s.is_empty()) {
            let parsed = parse_cookie_input(ck)?;
            let (exp, sess) = summarize_cookie_expiry(&parsed);
            st.store.accounts[idx].cookie_expires_at_ms = exp;
            st.store.accounts[idx].cookie_session_only = sess;
            st.store.accounts[idx].auth_state = "authenticated".into();
            if st.store.accounts[idx].email.is_none() {
              st.store.accounts[idx].email = extract_email_hint_from_cookies(&parsed);
            }
            imported_cookies = parsed;
          }
          if needs_recreate {
            // Capture the current chat URL so the recreated view reopens
            // where the user was, not at home.
            Self::close_warm_entry_locked(app, &mut st, &id);
          }
          st.notice = Some("Account settings saved".into());
        }
        if needs_recreate || !imported_cookies.is_empty() {
          let is_fg = self.inner.lock().await.active_account_id.as_deref() == Some(id.as_str());
          let _ = self.ensure_account_view(app, &id, is_fg).await;
          if !imported_cookies.is_empty() {
            self.inject_cookies_native(app, &id, &imported_cookies).await;
          }
        }
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      "togglePinAccount" => {
        let id = arg0.as_str().ok_or("Missing account ID")?;
        {
          let mut st = self.inner.lock().await;
          if let Some(a) = st.store.accounts.iter_mut().find(|a| a.id == id) {
            a.pinned = !a.pinned;
          }
        }
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      "deleteAccount" => {
        let id = arg0.as_str().ok_or("Missing account ID")?.to_string();
        if !is_safe_account_id(&id) {
          return Err("Invalid account ID".into());
        }
        let prof_dir = {
          let mut st = self.inner.lock().await;
          let existed = st.store.accounts.iter().any(|a| a.id == id);
          if !existed {
            return Err("Account does not exist".into());
          }
          if let Some(rem) = st.warm_pool.remove(&id) {
            if let Some(wv) = app.get_webview(&rem.webview_label) {
              let _ = wv.close();
            }
          }
          st.store.accounts.retain(|a| a.id != id);
          st.account_auto_approve_counts.remove(&id);
          st.video_cooldown_until_ms.remove(&id);
          for g in &mut st.store.group_chats {
            g.members.retain(|m| !(m.kind == "muse" && m.id == id));
          }
          st.store.settings.relay_vault.relay_chain_account_ids.retain(|cid| cid != &id);
          st.store
            .settings
            .relay_vault
            .peer_rules
            .retain(|r| r.reader_account_id != id && r.source_account_id != id);
          st.store
            .settings
            .relay_vault
            .account_profiles
            .retain(|p| p.account_id != id);
          st.relay_vault_cooldowns.remove(&id);
          st.relay_vault_latched_accounts.remove(&id);
          if st.split_secondary_account_id.as_deref() == Some(id.as_str()) {
            st.split_secondary_account_id = None;
          }
          if st.active_account_id.as_deref() == Some(id.as_str()) {
            st.active_account_id = st.store.accounts.first().map(|a| a.id.clone());
            st.store.last_active_account_id = st.active_account_id.clone();
          }
          st.account_errors.remove(&id);
          st.account_bot_states.remove(&id);
          st.last_account_urls.remove(&id);
          st.pending_restore_checks.remove(&id);
          st.pending_error_page_checks.remove(&id);
          st.restore_cooldown_until_ms.remove(&id);
          st.error_boundary_first_seen_ms.remove(&id);
          st.error_boundary_exhausted_until_ms.remove(&id);
          st.error_boundary_probe_failures.remove(&id);
          st.restore_started_ms.remove(&id);
          if let Some(relay) = st.proxy_relays.remove(&id) {
            relay.stop();
          }
          st.notice = Some("Deleted the account and its isolated data directory".into());
          safe_profile_dir(&st.user_data_dir, &id)?
        };
        if prof_dir.exists() {
          let _ = fs::remove_dir_all(prof_dir);
        }
        {
          let mut st = self.inner.lock().await;
          Self::apply_layout_locked(app, &mut st);
        }
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      "reorderAccounts" => {
        if let Some(ids) = arg0.as_array() {
          let order: Vec<String> = ids.iter().filter_map(|v| v.as_str().map(String::from)).collect();
          let mut st = self.inner.lock().await;
          let mut map: HashMap<String, MuseAccountRecord> = st
            .store
            .accounts
            .drain(..)
            .map(|a| (a.id.clone(), a))
            .collect();
          for id in order {
            if let Some(a) = map.remove(&id) {
              st.store.accounts.push(a);
            }
          }
          for (_, rem) in map {
            st.store.accounts.push(rem);
          }
        }
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      "clearAccountSession" => {
        let id = arg0.as_str().ok_or("Missing account ID")?.to_string();
        if !is_safe_account_id(&id) {
          return Err("Invalid account ID".into());
        }
        let prof_dir = {
          let mut st = self.inner.lock().await;
          if !st.store.accounts.iter().any(|a| a.id == id) {
            return Err("Account does not exist".into());
          }
          if let Some(rem) = st.warm_pool.remove(&id) {
            if let Some(wv) = app.get_webview(&rem.webview_label) {
              let _ = wv.close();
            }
          }
          if let Some(a) = st.store.accounts.iter_mut().find(|a| a.id == id) {
            a.email = None;
            a.email_locked = false;
            a.avatar_url = None;
            a.quota_text = None;
            a.quota_percent = None;
            a.quota_detail = None;
            a.auth_state = "logged_out".into();
            a.cookie_expires_at_ms = None;
            a.cookie_session_only = false;
          }
          st.account_auto_approve_counts.remove(&id);
          // Fresh sign-in starts at home, not at the previous session's chat.
          st.last_account_urls.remove(&id);
          st.pending_restore_checks.remove(&id);
          st.pending_error_page_checks.remove(&id);
          st.restore_cooldown_until_ms.remove(&id);
          st.error_boundary_first_seen_ms.remove(&id);
          st.error_boundary_exhausted_until_ms.remove(&id);
          st.error_boundary_probe_failures.remove(&id);
          st.restore_started_ms.remove(&id);
          st.account_errors.remove(&id);
          st.notice = Some("Cleared this account's session; please sign in again".into());
          safe_profile_dir(&st.user_data_dir, &id)?
        };
        if prof_dir.exists() {
          let _ = fs::remove_dir_all(&prof_dir);
        }
        let is_fg = self.inner.lock().await.active_account_id.as_deref() == Some(id.as_str());
        let _ = self.ensure_account_view(app, &id, is_fg).await;
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      "refreshAccountQuota" => {
        let target_id = arg0.as_str().filter(|s| !s.is_empty()).map(String::from);
        let ids: Vec<String> = {
          let st = self.inner.lock().await;
          if let Some(t) = target_id {
            vec![t]
          } else {
            st.warm_pool.keys().cloned().collect()
          }
        };
        for id in ids {
          if let Some(lbl) = self.inner.lock().await.warm_pool.get(&id).map(|e| e.webview_label.clone()) {
            if let Some(wv) = app.get_webview(&lbl) {
              let _ = wv.eval("window.__museRefreshBackendQuota && window.__museRefreshBackendQuota(true);");
            }
          }
          tokio::time::sleep(Duration::from_millis(400)).await;
          self.probe_account_view(app, &id).await;
        }
        Ok(serde_json::to_value(self.emit_snapshot(app).await).unwrap())
      }

      "copyAccountCookies" => {
        let id = arg0.as_str().ok_or("Missing account ID")?;
        let fmt = arg1.as_str().unwrap_or("netscape");
        let _ = self.ensure_account_view(app, id, false).await?;
        let specs = self.export_cookies_native(app, id).await;
        let formatted = format_cookies_export(&specs, fmt);
        if let Ok(mut cb) = arboard::Clipboard::new() {
          let _ = cb.set_text(formatted);
        }
        {
          let mut st = self.inner.lock().await;
          st.notice = Some(format!("Copied {} cookies ({fmt})", specs.len()));
        }
        self.emit_snapshot(app).await;
        Ok(json!({ "count": specs.len(), "format": fmt }))
      }

      "testProxy" => {
        let raw = arg0.as_str().unwrap_or("");
        let res = test_proxy_connection(raw).await;
        Ok(serde_json::to_value(res).unwrap())
      }

      "reloadActiveMuse" => {
        if let Some(wv) = self.active_muse_webview(app).await {
          let _ = wv.eval("location.reload();");
        }
        Ok(Value::Bool(true))
      }

      "navigateActiveMuse" => {
        let action = arg0.as_str().unwrap_or("home");
        if let Some(wv) = self.active_muse_webview(app).await {
          match action {
            "back" => { let _ = wv.eval("history.back();"); }
            "forward" => { let _ = wv.eval("history.forward();"); }
            _ => { let _ = wv.eval("location.href = 'https://muse.ai/';"); }
          }
        }
        Ok(Value::Bool(true))
      }

      "copyActiveMuseUrl" => {
        let url_str = self
          .active_muse_webview(app)
          .await
          .and_then(|wv| wv.url().ok())
          .map(|u| u.to_string())
          .unwrap_or_else(|| "https://muse.ai/".into());
        let write_clipboard = arg0.as_bool().unwrap_or(true);
        if write_clipboard {
          if let Ok(mut cb) = arboard::Clipboard::new() {
            let _ = cb.set_text(url_str.clone());
          }
          {
            let mut st = self.inner.lock().await;
            st.notice = Some("Copied the current Muse page link".into());
          }
          self.emit_snapshot(app).await;
        }
        Ok(json!({ "url": url_str }))
      }

      "switchToBestQuotaAccount" => {
        let best_id = {
          let st = self.inner.lock().await;
          self.pick_best_quota_locked(&st, st.active_account_id.as_deref())
        };
        let Some(target) = best_id else {
          return Err("No other account is available".into());
        };
        {
          let mut st = self.inner.lock().await;
          st.active_account_id = Some(target.clone());
          st.store.last_active_account_id = Some(target.clone());
          st.active_section = "accounts".into();
          st.notice = Some("Switched automatically to the account with the most quota remaining".into());
        }
        let _ = self.ensure_account_view(app, &target, true).await;
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      "continueConversationOnBestAccount" => {
        let mut excerpt = String::new();
        if let Some(wv) = self.active_muse_webview(app).await {
          let mut msgs: Vec<Value> = Self::eval_json(&wv, muse_scripts::RELAY_READ_CHAT_JS)
            .await
            .and_then(|v| v.get("messages").and_then(|m| m.as_array()).cloned())
            .unwrap_or_default();
          if msgs.is_empty() {
            msgs = Self::eval_json(&wv, muse_scripts::EXPORT_CONVERSATION_JS)
              .await
              .and_then(|v| v.get("messages").and_then(|m| m.as_array()).cloned())
              .unwrap_or_default();
          }
          let recent: Vec<String> = msgs
            .iter()
            .rev()
            .take(8)
            .rev()
            .filter_map(|m| {
              let role_raw = m.get("role").and_then(|r| r.as_str()).unwrap_or("message");
              let role = match role_raw {
                "user" => "User",
                "assistant" => "Muse",
                other => other,
              };
              let txt = m
                .get("content")
                .or_else(|| m.get("text"))
                .and_then(|t| t.as_str())
                .unwrap_or("")
                .trim();
              if txt.is_empty() {
                None
              } else {
                Some(format!("[{role}] {}", txt.chars().take(900).collect::<String>()))
              }
            })
            .collect();
          excerpt = recent.join("\n\n").chars().take(3600).collect();
        }
        if excerpt.trim().is_empty() {
          return Err("No conversation history could be extracted from the current page. Use continue-chat from a conversation page first".into());
        }
        let best_id = {
          let st = self.inner.lock().await;
          self.pick_best_quota_locked(&st, st.active_account_id.as_deref())
        }
        .ok_or("No other account is available to hand off the conversation to")?;
        let handoff = format!(
          "Please pick up the conversation below and continue helping me (this context was just handed off from another Muse account):\n\n{excerpt}\n\nBriefly confirm that you understand the context, then wait for my next instruction."
        );
        if let Ok(mut cb) = arboard::Clipboard::new() {
          let _ = cb.set_text(handoff.clone());
        }
        {
          let mut st = self.inner.lock().await;
          st.active_account_id = Some(best_id.clone());
          st.store.last_active_account_id = Some(best_id.clone());
          st.active_section = "accounts".into();
          st.notice = Some("Switched to the account with the most quota and filled in the handoff context (also backed up to the clipboard)".into());
        }
        let lbl = self.ensure_account_view(app, &best_id, true).await?;
        for _ in 0..24 {
          let is_ready = {
            let st = self.inner.lock().await;
            st.warm_pool.get(&best_id).map(|e| e.ready).unwrap_or(false)
          };
          if is_ready {
            break;
          }
          tokio::time::sleep(Duration::from_millis(250)).await;
        }
        tokio::time::sleep(Duration::from_millis(350)).await;
        if let Some(wv) = app.get_webview(&lbl) {
          let inject_js = muse_scripts::build_inject_composer_js(&handoff, false);
          for _ in 0..8 {
            if let Some(res) = Self::eval_json(&wv, &inject_js).await {
              if res.get("ok").and_then(|v| v.as_bool()) == Some(true) {
                break;
              }
            }
            tokio::time::sleep(Duration::from_millis(350)).await;
          }
        }
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      "transferChatToAccount" => {
        let target_id = arg0.as_str().ok_or("Missing account ID")?.to_string();
        self.transfer_chat_to_account(app, &target_id, false).await
      }

      "upsertQuickPrompt" => {
        let id = arg0.get("id").and_then(|v| v.as_str()).filter(|s| !s.is_empty()).map(String::from);
        let label = arg0.get("label").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
        let content = arg0.get("content").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
        if label.is_empty() || content.is_empty() {
          return Err("Title and content must not be empty".into());
        }
        {
          let mut st = self.inner.lock().await;
          if let Some(eid) = id {
            if let Some(p) = st.store.quick_prompts.iter_mut().find(|x| x.id == eid) {
              p.label = label;
              p.content = content;
            }
          } else {
            st.store.quick_prompts.push(QuickPromptRecord {
              id: uuid::Uuid::new_v4().to_string(),
              label,
              content,
            });
          }
          st.notice = Some("Saved the quick prompt".into());
        }
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      "deleteQuickPrompt" => {
        let id = arg0.as_str().ok_or("Missing prompt ID")?;
        {
          let mut st = self.inner.lock().await;
          st.store.quick_prompts.retain(|p| p.id != id);
          st.notice = Some("Deleted the quick prompt".into());
        }
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      "openMetaAccountCenter" => {
        let id = arg0.as_str().ok_or("Missing account ID")?.to_string();
        {
          let mut st = self.inner.lock().await;
          if let Some(a) = st.store.accounts.iter_mut().find(|a| a.id == id) {
            a.email_locked = false;
          }
          st.active_account_id = Some(id.clone());
          st.active_section = "accounts".into();
          st.notice = Some("Opened the Meta Accounts Center (the real sign-in email will sync automatically)".into());
        }
        let lbl = self.ensure_account_view(app, &id, true).await?;
        if let Some(wv) = app.get_webview(&lbl) {
          let _ = wv.eval("location.href = 'https://accountscenter.meta.com/';");
        }
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      "openMuseSpaces" => {
        let id = arg0.as_str().ok_or("Missing account ID")?.to_string();
        {
          let mut st = self.inner.lock().await;
          st.active_account_id = Some(id.clone());
          st.active_section = "accounts".into();
        }
        let lbl = self.ensure_account_view(app, &id, true).await?;
        if let Some(wv) = app.get_webview(&lbl) {
          let _ = wv.eval("location.href = 'https://muse.ai/spaces';");
        }
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      "openAccountUrl" => {
        let id = arg0.as_str().ok_or("Missing account ID")?.to_string();
        let raw_url = arg1.as_str().unwrap_or("").trim().to_string();
        let parsed = url::Url::parse(&raw_url)
          .map_err(|_| "Invalid link format".to_string())?;
        let host = parsed.host_str().unwrap_or("").to_ascii_lowercase();
        if parsed.scheme() != "https" || (host != "muse.ai" && !host.ends_with(".muse.ai")) {
          return Err("Only Shared Space or page links on the https://muse.ai domain can be opened inside an account container".into());
        }
        {
          let mut st = self.inner.lock().await;
          st.active_account_id = Some(id.clone());
          st.active_section = "accounts".into();
        }
        let lbl = self.ensure_account_view(app, &id, true).await?;
        if let Some(wv) = app.get_webview(&lbl) {
          let _ = wv.navigate(parsed);
        }
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      "openExternalUrl" => {
        if let Some(u) = arg0.as_str().filter(|s| is_safe_external_http_url(s)) {
          let _ = open::that(u.trim());
        }
        Ok(Value::Bool(true))
      }

      "revealDownload" => {
        let p = arg0.as_str().unwrap_or("").trim();
        if !p.is_empty() && PathBuf::from(p).exists() {
          #[cfg(windows)]
          {
            use std::os::windows::process::CommandExt;
            let norm = PathBuf::from(p)
              .canonicalize()
              .ok()
              .map(|cp| {
                let s = cp.to_string_lossy().into_owned();
                if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
                  format!(r"\\{rest}")
                } else {
                  s.strip_prefix(r"\\?\").unwrap_or(&s).to_string()
                }
              })
              .unwrap_or_else(|| p.replace('/', "\\"));
            let safe = norm.replace('"', "");
            let _ = std::process::Command::new("explorer")
              .raw_arg(format!("/select,\"{safe}\""))
              .spawn();
          }
          #[cfg(not(windows))]
          {
            let _ = open::that(PathBuf::from(p).parent().unwrap_or(std::path::Path::new(".")));
          }
        } else {
          let custom_dir = self
            .download_dir_cache
            .read()
            .ok()
            .map(|g| g.clone())
            .unwrap_or_default();
          let dl = Self::effective_downloads_dir(&custom_dir);
          let _ = open::that(dl);
        }
        Ok(Value::Bool(true))
      }

      "openDataDir" => {
        let dir = {
          let st = self.inner.lock().await;
          st.user_data_dir.clone()
        };
        let _ = open::that(dir);
        Ok(Value::Bool(true))
      }

      "pickDownloadDir" => {
        let cur_dir = self
          .download_dir_cache
          .read()
          .ok()
          .map(|g| g.clone())
          .unwrap_or_default();
        let start_dir = Self::effective_downloads_dir(&cur_dir);
        let picked = tokio::task::spawn_blocking(move || {
          rfd::FileDialog::new()
            .set_directory(&start_dir)
            .pick_folder()
            .map(|p| p.to_string_lossy().to_string())
        })
        .await
        .ok()
        .flatten();
        Ok(picked.map(Value::String).unwrap_or(Value::Null))
      }

      "cancelDownload" => {
        let id = arg0.as_str().unwrap_or("");
        {
          let mut st = self.inner.lock().await;
          if let Some(d) = st.downloads.iter_mut().find(|x| x.id == id) {
            d.status = "canceled".into();
            d.updated_at_ms = now_ms();
          }
        }
        Ok(serde_json::to_value(self.emit_snapshot(app).await).unwrap())
      }

      "clearFinishedDownloads" => {
        {
          let mut st = self.inner.lock().await;
          st.downloads.retain(|d| d.status == "downloading");
        }
        Ok(serde_json::to_value(self.emit_snapshot(app).await).unwrap())
      }

      "updateRelayConfig" => {
        let cfg = {
          let mut st = self.inner.lock().await;
          if let Some(en) = arg0.get("enabled").and_then(|v| v.as_bool()) {
            st.store.settings.relay.enabled = en;
          }
          if let Some(p) = arg0.get("port").and_then(|v| v.as_u64()) {
            if (1024..=65535).contains(&p) {
              st.store.settings.relay.port = p as u16;
            }
          }
          if let Some(u) = arg0.get("relayUrl").and_then(|v| v.as_str()) {
            let trimmed = u.trim();
            if trimmed.is_empty() {
              st.store.settings.relay.relay_url.clear();
            } else if let Some((ws_base, _)) = crate::relay::normalize_relay_base_url(trimmed) {
              st.store.settings.relay.relay_url = ws_base;
            } else {
              st.store.settings.relay.relay_url = trimmed.to_string();
            }
          }
          if let Some(m) = arg0.get("mobileBaseUrl").and_then(|v| v.as_str()) {
            let trimmed = m.trim();
            st.store.settings.relay.mobile_base_url = if trimmed.is_empty() {
              "https://museswitcher.org/mobile/".into()
            } else {
              trimmed.to_string()
            };
          }
          st.notice = Some(if st.store.settings.relay.enabled {
            "Phone link enabled (Muse Relay)".into()
          } else {
            "Phone link disabled".into()
          });
          st.store.settings.relay.clone()
        };
        crate::relay::apply_relay_config(Arc::clone(self), app.clone(), cfg);
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      "testRelayEndpoint" => {
        let raw_url = arg0
          .as_str()
          .map(|s| s.trim().to_string())
          .filter(|s| !s.is_empty())
          .unwrap_or_else(|| {
            // fallback handled below if empty
            String::new()
          });
        let target = if raw_url.is_empty() {
          self.inner.lock().await.store.settings.relay.relay_url.clone()
        } else {
          raw_url
        };
        Ok(crate::relay::test_relay_endpoint(&target).await)
      }

      "resetRelaySecrets" => {
        let cfg = {
          let mut st = self.inner.lock().await;
          st.store.settings.relay.token = generate_random_hex(16);
          st.store.settings.relay.room_id = generate_random_hex(12);
          st.store.settings.relay.e2ee_key = generate_relay_e2ee_key();
          st.notice = Some("Pairing key reset; old devices must scan the code to pair again".into());
          st.store.settings.relay.clone()
        };
        crate::relay::apply_relay_config(Arc::clone(self), app.clone(), cfg);
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      "saveRelayVaultConfig" => {
        let mut cfg: RelayVaultConfig =
          serde_json::from_value(arg0.clone()).map_err(|e| format!("Invalid shared handoff vault configuration: {e}"))?;
        cfg.normalize();
        {
          let mut st = self.inner.lock().await;
          let prev = st.store.settings.relay_vault.clone();
          let prev_key = Self::relay_vault_storage_key(&prev, &st.store.settings.webdav);
          let next_key = Self::relay_vault_storage_key(&cfg, &st.store.settings.webdav);
          cfg.last_daily_backup_date = if prev_key == next_key {
            prev.last_daily_backup_date
          } else {
            String::new()
          };
          let prev_ts: HashMap<String, i64> = prev
            .account_profiles
            .into_iter()
            .filter_map(|p| p.last_backup_at_ms.map(|ts| (p.account_id, ts)))
            .collect();
          for prof in &mut cfg.account_profiles {
            if let Some(&old_ts) = prev_ts.get(&prof.account_id) {
              let cur = prof.last_backup_at_ms.unwrap_or(0);
              prof.last_backup_at_ms = Some(old_ts.max(cur));
            }
          }
          if prev_key != next_key
            || prev.relay_threshold_remaining_pct != cfg.relay_threshold_remaining_pct
          {
            st.relay_vault_latched_accounts.clear();
          }
          let enabled = cfg.enabled;
          st.store.settings.relay_vault = cfg;
          st.notice = Some(if enabled {
            "Saved the shared memory vault and automatic handoff settings".into()
          } else {
            "Saved the shared memory vault settings (automatic tasks are not enabled)".into()
          });
        }
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      "pickRelayVaultFolder" => {
        let picked = tokio::task::spawn_blocking(move || {
          rfd::FileDialog::new()
            .set_title("Select the shared memory vault sync directory")
            .pick_folder()
            .map(|p| p.to_string_lossy().to_string())
        })
        .await
        .map_err(|e| format!("Failed to open the folder picker: {e}"))?;
        if let Some(ref dir) = picked {
          let _ = relay_vault::resolve_safe_local_vault_root(dir, false)?;
        }
        Ok(json!({ "path": picked }))
      }

      "backupRelayVaultNow" => {
        let _permit = self
          .relay_vault_sem
          .clone()
          .try_acquire_owned()
          .map_err(|_| "The shared handoff vault is busy; please retry later".to_string())?;
        let only_id = arg0.as_str().map(str::trim).filter(|s| !s.is_empty());
        let (count, target_label, msg) = self.run_relay_vault_backup(app, only_id).await?;
        let snap = self.persist_and_emit(app).await;
        Ok(json!({
          "snapshot": snap,
          "backedUpCount": count,
          "targetLabel": target_label,
          "message": msg,
        }))
      }

      "readPeerVaultAndInject" => {
        let rule_id = arg0.as_str().unwrap_or("").trim().to_string();
        let auto_sub = arg1.as_bool().unwrap_or(false);
        let (cfg, webdav, rule, reader, source) = {
          let st = self.inner.lock().await;
          let rule = st
            .store
            .settings
            .relay_vault
            .peer_rules
            .iter()
            .find(|r| r.id == rule_id)
            .cloned()
            .ok_or_else(|| "No matching account cross-read rule found".to_string())?;
          let reader = st
            .store
            .accounts
            .iter()
            .find(|a| a.id == rule.reader_account_id)
            .cloned()
            .ok_or_else(|| "The receiving account in the cross-read rule no longer exists".to_string())?;
          let source = st
            .store
            .accounts
            .iter()
            .find(|a| a.id == rule.source_account_id)
            .cloned()
            .ok_or_else(|| "The source account in the cross-read rule no longer exists".to_string())?;
          (
            st.store.settings.relay_vault.clone(),
            st.store.settings.webdav.clone(),
            rule,
            reader,
            source,
          )
        };
        let slug = relay_vault::sanitize_vault_slug(&source.alias, &source.id);
        let (soul, skills, agents, tasks) =
          relay_vault::read_account_documents(&slug, &cfg, &webdav).await?;
        if soul.is_none() && skills.is_none() && agents.is_none() && tasks.is_none() {
          return Err(format!(
            "No backup profile for \"{}\" was found in the shared vault yet. Run an immediate backup first",
            source.alias
          ));
        }
        let prompt = relay_vault::build_peer_share_prompt(
          &source.alias,
          &rule,
          soul.as_deref(),
          skills.as_deref(),
          agents.as_deref(),
          tasks.as_deref(),
        );
        {
          let mut st = self.inner.lock().await;
          st.active_account_id = Some(reader.id.clone());
          st.store.last_active_account_id = Some(reader.id.clone());
          st.active_section = "accounts".into();
        }
        let _ = self.ensure_account_view(app, &reader.id, true).await;
        self.recompute_bounds(app).await;
        let ok = self
          .inject_text_with_wait(app, &reader.id, true, &prompt, auto_sub, 12_000)
          .await;
        let msg = if ok {
          format!(
            "Injected the shared memory of \"{}\" into \"{}\"{}",
            source.alias,
            reader.alias,
            if auto_sub { " and sent it automatically" } else { " (in the composer)" }
          )
        } else {
          format!("Switched to \"{}\", but timed out waiting for the page to be ready. Make sure you are signed in, then retry", reader.alias)
        };
        {
          let mut st = self.inner.lock().await;
          st.relay_vault_status.last_message = Some(msg.clone());
          st.notice = Some(msg.clone());
        }
        let snap = self.persist_and_emit(app).await;
        Ok(json!({
          "snapshot": snap,
          "injected": ok,
          "message": msg,
        }))
      }

      "triggerEmergencyRelay" => {
        let _permit = self
          .relay_vault_sem
          .clone()
          .try_acquire_owned()
          .map_err(|_| "The shared handoff vault is busy; please retry later".to_string())?;
        let source_id = arg0.as_str().unwrap_or("").trim().to_string();
        let explicit_target = arg1.as_str().map(str::trim).filter(|s| !s.is_empty());
        let reason = arg2
          .as_str()
          .map(str::trim)
          .filter(|s| !s.is_empty())
          .unwrap_or("Manually triggered task handoff");
        let (dispatched, target_alias, file_name, msg) = self
          .run_emergency_handoff(app, &source_id, explicit_target, reason)
          .await?;
        let snap = self.persist_and_emit(app).await;
        Ok(json!({
          "snapshot": snap,
          "dispatched": dispatched,
          "targetAlias": target_alias,
          "fileName": file_name,
          "message": msg,
        }))
      }

      "scanEmergencyHandoffNow" => {
        let _permit = self
          .relay_vault_sem
          .clone()
          .try_acquire_owned()
          .map_err(|_| "The shared handoff vault is busy; please retry later".to_string())?;
        let auto_dispatch = arg0.as_bool().unwrap_or(true);
        let (pending_count, dispatched_count, msg) = self.run_emergency_scan(app, auto_dispatch).await?;
        let status = self.inner.lock().await.relay_vault_status.clone();
        let snap = self.persist_and_emit(app).await;
        Ok(json!({
          "snapshot": snap,
          "pendingCount": pending_count,
          "dispatchedCount": dispatched_count,
          "status": status,
          "message": msg,
        }))
      }

      "injectTextToActiveMuse" => {
        let text = arg0.as_str().unwrap_or("");
        let auto_sub = arg1.as_bool().unwrap_or(false);
        let pinned_aid = { self.inner.lock().await.active_account_id.clone() };
        let Some(wv) = self.active_muse_webview(app).await else {
          return Ok(json!({ "ok": false, "error": "No Muse account is currently selected" }));
        };
        let js = muse_scripts::build_inject_composer_js(text, false);
        let mut res = Self::eval_json(&wv, &js)
          .await
          .unwrap_or_else(|| json!({ "ok": false, "error": "Injection failed" }));
        let mut ok = res.get("ok").and_then(|v| v.as_bool()).unwrap_or(false);
        if ok && auto_sub {
          let injected_url = res
            .get("pageUrl")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(String::from)
            .unwrap_or_else(|| wv.url().ok().map(|u| u.to_string()).unwrap_or_default());
          tokio::time::sleep(std::time::Duration::from_millis(120)).await;
          let sub_js = muse_scripts::build_submit_composer_js(&injected_url);
          res = Self::eval_json(&wv, &sub_js)
            .await
            .unwrap_or_else(|| json!({ "ok": false, "error": "Submission failed" }));
          ok = res.get("ok").and_then(|v| v.as_bool()).unwrap_or(false);
        }
        if ok && auto_sub && !text.trim().is_empty() {
          let st = self.inner.lock().await;
          if let Some(aid) = &pinned_aid {
            if let Some(acc) = st.store.accounts.iter().find(|a| &a.id == aid) {
              self.usage_tracker.record_muse_turn(&acc.id, &acc.alias, text, "");
            }
          }
        }
        Ok(res)
      }

      "injectTextToAccount" => {
        let target_id = arg0.as_str().unwrap_or("").trim().to_string();
        let text = arg1.as_str().unwrap_or("");
        let auto_sub = arg2.as_bool().unwrap_or(false);
        let expected_url = args
          .get(3)
          .and_then(|v| v.as_str())
          .unwrap_or("")
          .trim()
          .to_string();
        if target_id.is_empty() {
          return Ok(json!({ "ok": false, "error": "Missing target account ID" }));
        }
        let is_fg = {
          let st = self.inner.lock().await;
          st.active_account_id.as_deref() == Some(target_id.as_str())
            || st.split_secondary_account_id.as_deref() == Some(target_id.as_str())
        };
        let _ = self.ensure_account_view(app, &target_id, is_fg).await;
        let label_opt = {
          let st = self.inner.lock().await;
          st.warm_pool.get(&target_id).map(|e| e.webview_label.clone())
        };
        let Some(label) = label_opt else {
          return Ok(json!({ "ok": false, "error": "Account container is not ready" }));
        };
        if let Some(wv) = app.get_webview(&label) {
          let _ = wv.eval("window.__museSetBgSuspended && window.__museSetBgSuspended(false);");
        }
        let Some(wv) = app.get_webview(&label) else {
          return Ok(json!({ "ok": false, "error": "Account view is unavailable" }));
        };
        let current_url = wv
          .url()
          .ok()
          .map(|u| u.to_string())
          .unwrap_or_default();
        if !expected_url.is_empty() {
          let norm = |s: &str| {
            s.split('#').next().unwrap_or(s).trim_end_matches('/').to_lowercase()
          };
          if current_url.is_empty() || norm(&expected_url) != norm(&current_url) {
            return Ok(json!({
              "ok": false,
              "error": "SESSION_MISMATCH",
              "currentUrl": current_url
            }));
          }
        }
        let pre_val = Self::eval_json(&wv, muse_scripts::RELAY_READ_CHAT_JS)
          .await
          .unwrap_or(Value::Null);
        let pre_user_count = pre_val
          .get("totalUserMessages")
          .and_then(|v| v.as_u64())
          .map(|n| n as usize)
          .unwrap_or_else(|| {
            pre_val
              .get("messages")
              .and_then(|v| v.as_array())
              .map(|arr| {
                arr
                  .iter()
                  .filter(|m| m.get("role").and_then(|v| v.as_str()) == Some("user"))
                  .count()
              })
              .unwrap_or(0)
          });
        let js = muse_scripts::build_inject_composer_js_with_url(text, false, &expected_url);
        let mut res = Self::eval_json(&wv, &js)
          .await
          .unwrap_or_else(|| json!({ "ok": false, "error": "Injection failed" }));
        let mut inject_ok = res.get("ok").and_then(|v| v.as_bool()).unwrap_or(false);
        if inject_ok && auto_sub {
          tokio::time::sleep(std::time::Duration::from_millis(120)).await;
          let sub_js = muse_scripts::build_submit_composer_js(&expected_url);
          res = Self::eval_json(&wv, &sub_js)
            .await
            .unwrap_or_else(|| json!({ "ok": false, "error": "Submission failed" }));
          inject_ok = res.get("ok").and_then(|v| v.as_bool()).unwrap_or(false);
          if inject_ok {
            let is_generic = |raw: &str| -> bool {
              let path = url::Url::parse(raw)
                .map(|u| u.path().trim_matches('/').to_lowercase())
                .unwrap_or_default();
              path.is_empty() || path == "chat" || path == "new" || path == "thread/new"
            };
            let cur_res_url = res
              .get("pageUrl")
              .and_then(|v| v.as_str())
              .unwrap_or(&current_url)
              .to_string();
            if is_generic(&cur_res_url) {
              for _ in 0..12 {
                tokio::time::sleep(std::time::Duration::from_millis(200)).await;
                let live_url = wv.url().ok().map(|u| u.to_string()).unwrap_or_default();
                if !live_url.is_empty() && !is_generic(&live_url) {
                  if let Some(obj) = res.as_object_mut() {
                    obj.insert("pageUrl".into(), Value::String(live_url));
                  }
                  break;
                }
              }
            }
          }
        }
        if let Some(obj) = res.as_object_mut() {
          if inject_ok {
            obj.insert("userTurnIndex".into(), Value::Number(pre_user_count.into()));
          }
          if !current_url.is_empty() {
            let has_url = obj.get("pageUrl").and_then(|v| v.as_str()).map(|s| !s.is_empty()).unwrap_or(false);
            if !has_url {
              obj.insert("pageUrl".into(), Value::String(current_url));
            }
          }
        }
        if inject_ok && auto_sub && !text.trim().is_empty() {
          let st = self.inner.lock().await;
          if let Some(acc) = st.store.accounts.iter().find(|a| a.id == target_id) {
            self.usage_tracker.record_muse_turn(&acc.id, &acc.alias, text, "");
          }
        }
        Ok(res)
      }

      "readActiveMuseLatestReply" => {
        let active_id = { self.inner.lock().await.active_account_id.clone() };
        let Some(wv) = self.active_muse_webview(app).await else {
          return Ok(json!({ "ok": false, "text": "", "error": "No Muse account is currently selected" }));
        };
        let val = Self::eval_json(&wv, muse_scripts::RELAY_READ_CHAT_JS)
          .await
          .unwrap_or(Value::Null);
        let msgs = val.get("messages").and_then(|v| v.as_array()).cloned().unwrap_or_default();
        let latest = msgs
          .iter()
          .rev()
          .find(|m| m.get("role").and_then(|v| v.as_str()) == Some("assistant"))
          .or_else(|| msgs.last());
        let text = latest
          .and_then(|m| m.get("content").and_then(|v| v.as_str()))
          .unwrap_or("")
          .trim()
          .to_string();
        Ok(json!({ "ok": !text.is_empty(), "text": text, "accountId": active_id }))
      }

      "readAccountLatestMedia" => {
        let target_id = arg0.as_str().unwrap_or("").trim().to_string();
        let match_prompt = arg1.as_str().unwrap_or("").trim().to_string();
        let req_turn_idx = arg2.as_i64().unwrap_or(-1);
        if target_id.is_empty() {
          return Ok(json!({ "ok": false, "error": "Missing target account ID" }));
        }
        let label_opt = {
          let st = self.inner.lock().await;
          st.warm_pool.get(&target_id).map(|e| e.webview_label.clone())
        };
        let Some(label) = label_opt else {
          return Ok(json!({ "ok": false, "error": "Account container has not started yet" }));
        };
        let Some(wv) = app.get_webview(&label) else {
          return Ok(json!({ "ok": false, "error": "Account view is unavailable" }));
        };
        let val = Self::eval_json(&wv, muse_scripts::RELAY_READ_CHAT_JS)
          .await
          .unwrap_or(Value::Null);
        let page_url = val
          .get("url")
          .and_then(|v| v.as_str())
          .unwrap_or("")
          .trim()
          .to_string();
        let msgs = val.get("messages").and_then(|v| v.as_array()).cloned().unwrap_or_default();
        let user_indices: Vec<usize> = msgs
          .iter()
          .enumerate()
          .filter_map(|(i, m)| {
            if m.get("role").and_then(|v| v.as_str()) == Some("user") {
              Some(i)
            } else {
              None
            }
          })
          .collect();
        let norm_ws = |s: &str| -> String {
          s.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase()
        };
        let mut start_idx = 0usize;
        let mut end_idx = msgs.len();
        let mut matched_turn = true;
        if req_turn_idx >= 0 {
          let target_ord = req_turn_idx as u64;
          let has_ordinals = user_indices
            .iter()
            .any(|&idx| msgs[idx].get("userOrdinal").and_then(|v| v.as_u64()).is_some());
          let resolved_hit = if has_ordinals {
            user_indices
              .iter()
              .copied()
              .find(|&idx| msgs[idx].get("userOrdinal").and_then(|v| v.as_u64()) == Some(target_ord))
          } else {
            user_indices.get(req_turn_idx as usize).copied()
          };
          if let Some(hit_idx) = resolved_hit {
            let ok_prompt = if !match_prompt.is_empty() {
              let exp_norm = norm_ws(&match_prompt);
              let exp_head: String = exp_norm.chars().take(60).collect();
              let act_norm = norm_ws(msgs[hit_idx].get("content").and_then(|v| v.as_str()).unwrap_or(""));
              let act_head: String = act_norm.chars().take(60).collect();
              act_norm == exp_norm
                || (!exp_head.is_empty() && act_norm.contains(&exp_head))
                || (!act_head.is_empty() && exp_norm.contains(&act_head))
            } else {
              true
            };
            if ok_prompt {
              start_idx = hit_idx + 1;
              if let Some(&next_u) = user_indices.iter().find(|&&idx| idx > hit_idx) {
                end_idx = next_u;
              }
            } else {
              matched_turn = false;
              start_idx = msgs.len();
            }
          } else {
            matched_turn = false;
            start_idx = msgs.len();
          }
        } else if !match_prompt.is_empty() {
          let needle_full = norm_ws(&match_prompt);
          let needle: String = needle_full.chars().take(60).collect();
          if let Some(&hit_idx) = user_indices.iter().rev().find(|&&idx| {
            let c = msgs[idx].get("content").and_then(|v| v.as_str()).unwrap_or("");
            let norm = norm_ws(c);
            let norm_head: String = norm.chars().take(60).collect();
            !needle.is_empty() && (norm.contains(&needle) || (!norm_head.is_empty() && needle.contains(&norm_head)))
          }) {
            start_idx = hit_idx + 1;
            if let Some(&next_u) = user_indices.iter().find(|&&idx| idx > hit_idx) {
              end_idx = next_u;
            }
          } else {
            matched_turn = false;
            start_idx = msgs.len();
          }
        } else if let Some(&last_u) = user_indices.last() {
          start_idx = last_u + 1;
        } else {
          start_idx = msgs
            .iter()
            .rposition(|m| m.get("role").and_then(|v| v.as_str()) == Some("assistant"))
            .unwrap_or(0);
        }
        let mut text_parts: Vec<String> = Vec::new();
        let mut images: Vec<String> = Vec::new();
        let mut videos: Vec<Value> = Vec::new();
        if start_idx < end_idx {
          for msg in &msgs[start_idx..end_idx] {
            if let Some(c) = msg.get("content").and_then(|v| v.as_str()) {
              let t = c.trim();
              if !t.is_empty() {
                text_parts.push(t.to_string());
              }
            }
            if let Some(arr) = msg.get("images").and_then(|v| v.as_array()) {
              for item in arr {
                if let Some(s) = item.as_str() {
                  if !s.is_empty() && !images.iter().any(|x| x == s) {
                    images.push(s.to_string());
                    if images.len() >= 6 {
                      break;
                    }
                  }
                }
              }
            }
            if let Some(arr) = msg.get("videos").and_then(|v| v.as_array()) {
              for item in arr {
                if item.is_object() {
                  videos.push(item.clone());
                  if videos.len() >= 4 {
                    break;
                  }
                }
              }
            }
          }
        }
        Ok(json!({
          "ok": true,
          "accountId": target_id,
          "pageUrl": page_url,
          "matchedTurn": matched_turn,
          "text": text_parts.join("\n"),
          "images": images,
          "videos": videos
        }))
      }

      "triggerAccountMediaDownload" => {
        let target_id = arg0.as_str().unwrap_or("").trim().to_string();
        let media_url = arg1.as_str().unwrap_or("").trim().to_string();
        let suggested_name = arg2.as_str().unwrap_or("muse-output").trim();
        let safe_name = if suggested_name.is_empty() { "muse-output" } else { suggested_name };
        if target_id.is_empty() {
          return Ok(json!({ "ok": false, "error": "Missing target account ID" }));
        }
        let lower = media_url.to_ascii_lowercase();
        if !(lower.starts_with("https://") || lower.starts_with("http://") || lower.starts_with("data:image/")) {
          return Ok(json!({ "ok": false, "error": "Unsupported media link protocol" }));
        }
        let label_opt = {
          let st = self.inner.lock().await;
          st.warm_pool.get(&target_id).map(|e| e.webview_label.clone())
        };
        let Some(label) = label_opt else {
          return Ok(json!({ "ok": false, "error": "Account container has not started yet" }));
        };
        let Some(wv) = app.get_webview(&label) else {
          return Ok(json!({ "ok": false, "error": "Account view is unavailable" }));
        };
        let url_json = serde_json::to_string(&media_url).unwrap_or_else(|_| "\"\"".into());
        let name_json = serde_json::to_string(safe_name).unwrap_or_else(|_| "\"muse-output\"".into());
        let js = format!(
          r#"(() => {{
            try {{
              const url = {url_json};
              const name = {name_json};
              if (!url) return JSON.stringify({{ ok: false, error: 'empty url' }});
              const a = document.createElement('a');
              a.href = url;
              a.download = name;
              a.rel = 'noopener';
              a.style.display = 'none';
              document.body.appendChild(a);
              a.click();
              setTimeout(() => a.remove(), 1200);
              return JSON.stringify({{ ok: true }});
            }} catch (err) {{
              return JSON.stringify({{ ok: false, error: String(err && (err.message || err)) }});
            }}
          }})()"#
        );
        let res = Self::eval_json(&wv, &js)
          .await
          .unwrap_or_else(|| json!({ "ok": false, "error": "Failed to trigger the download" }));
        Ok(res)
      }

      "getMcpGatewayStatus" => Ok(self.mcp_gateway.status().await),

      "updateMcpGatewayConfig" => {
        let enabled_opt = arg0.get("enabled").and_then(|v| v.as_bool());
        let port_opt = arg0
          .get("port")
          .and_then(|v| v.as_u64())
          .and_then(|n| u16::try_from(n).ok());
        {
          let mut st = self.inner.lock().await;
          if let Some(en) = enabled_opt {
            st.store.mcp_gateway_enabled = en;
          }
          if let Some(pt) = port_opt {
            if pt >= 1024 {
              st.store.mcp_gateway_port = pt;
            }
          }
          if st.store.mcp_gateway_token.trim().len() < 12 {
            let cur = self.mcp_gateway.status().await;
            if let Some(t) = cur.get("token").and_then(|v| v.as_str()) {
              st.store.mcp_gateway_token = t.to_string();
            }
          }
        }
        self.configure_mcp_gateway(app).await;
        let _ = self.persist_and_emit(app).await;
        Ok(self.mcp_gateway.status().await)
      }

      "rotateMcpGatewayToken" => {
        let next_tok = self.mcp_gateway.rotate_token().await;
        {
          let mut st = self.inner.lock().await;
          st.store.mcp_gateway_token = next_tok;
        }
        let _ = self.persist_and_emit(app).await;
        Ok(self.mcp_gateway.status().await)
      }

      "warmupAccounts" => {
        let ids_opt: Option<Vec<String>> = arg0.as_array().map(|arr| {
          arr
            .iter()
            .filter_map(|v| v.as_str().map(|s| s.trim().to_string()))
            .filter(|s| !s.is_empty())
            .collect()
        });
        Ok(self.warmup_account_containers(app, ids_opt).await)
      }

      "detectMuseLink" => Ok(Self::detect_muselink_status().await),

      "captureScreenRegion" => {
        let _ = std::process::Command::new("cmd")
          .args(["/C", "start", "", "ms-screenclip:"])
          .spawn();
        Ok(json!({ "ok": true, "clipboardHint": true }))
      }

      "pickLocalBridgeDir" => {
        let picked = tokio::task::spawn_blocking(move || {
          rfd::FileDialog::new()
            .set_title("Select an allowlist directory that the Muse Local Computer Bridge may access")
            .pick_folder()
            .map(|p| p.to_string_lossy().to_string())
        })
        .await
        .ok()
        .flatten();
        Ok(json!({ "path": picked }))
      }

      "executeLocalBridgeTool" => {
        let tool = arg0.as_str().unwrap_or("").trim().to_string();
        let cfg = { self.inner.lock().await.store.settings.local_bridge.clone() };
        Ok(crate::local_bridge::execute_local_tool(&tool, &arg1, &cfg).await)
      }

      "exportActiveConversation" => {
        let Some(wv) = self.active_muse_webview(app).await else {
          return Err("Open a Muse account session first".into());
        };
        let mut val = Self::eval_json(&wv, muse_scripts::RELAY_READ_CHAT_JS)
          .await
          .unwrap_or(Value::Null);
        let mut msgs = val.get("messages").and_then(|v| v.as_array()).cloned().unwrap_or_default();
        if msgs.is_empty() {
          val = Self::eval_json(&wv, muse_scripts::EXPORT_CONVERSATION_JS)
            .await
            .unwrap_or(Value::Null);
          msgs = val.get("messages").and_then(|v| v.as_array()).cloned().unwrap_or_default();
        }
        let clean_msgs: Vec<(String, String)> = msgs
          .iter()
          .filter_map(|m| {
            let role = m.get("role").and_then(|v| v.as_str()).unwrap_or("MESSAGE").to_uppercase();
            let txt = m
              .get("content")
              .or_else(|| m.get("text"))
              .and_then(|v| v.as_str())
              .unwrap_or("")
              .trim()
              .to_string();
            if txt.is_empty() { None } else { Some((role, txt)) }
          })
          .collect();
        if clean_msgs.is_empty() {
          return Err("No exportable conversation messages were detected on the current page".into());
        }
        let title = val
          .get("title")
          .and_then(|v| v.as_str())
          .filter(|s| !s.trim().is_empty())
          .unwrap_or("Muse conversation export");
        let url = val
          .get("url")
          .and_then(|v| v.as_str())
          .filter(|s| !s.trim().is_empty())
          .unwrap_or("https://muse.ai/");
        let mut md = format!("# {title}\n\n- Page: {url}\n\n---\n\n");
        for (role, txt) in &clean_msgs {
          md.push_str(&format!("### {role}\n\n{txt}\n\n"));
        }
        if let Some(save_path) = rfd::FileDialog::new()
          .set_file_name("muse-conversation.md")
          .add_filter("Markdown", &["md"])
          .save_file()
        {
          fs::write(&save_path, md).map_err(|e| format!("Save failed: {e}"))?;
          {
            let mut st = self.inner.lock().await;
            st.notice = Some(format!("Exported {} messages", clean_msgs.len()));
          }
          self.emit_snapshot(app).await;
          return Ok(json!({ "savedPath": save_path.to_string_lossy(), "messageCount": clean_msgs.len() }));
        }
        Ok(json!({ "savedPath": Value::Null, "messageCount": clean_msgs.len() }))
      }

      // ---- Group Chat ----
      "selectGroupChat" => {
        let gid = arg0.as_str().map(String::from);
        {
          let mut st = self.inner.lock().await;
          st.active_group_id = gid;
          st.active_section = "groups".into();
          Self::apply_layout_locked(app, &mut st);
        }
        Ok(serde_json::to_value(self.emit_snapshot(app).await).unwrap())
      }

      "createGroupChat" => {
        let name = arg0.as_str().unwrap_or("").trim().to_string();
        let members: Vec<MemberKey> = serde_json::from_value(arg1).unwrap_or_default();
        if name.is_empty() || members.is_empty() {
          return Err("Group chat name and members must not be empty".into());
        }
        {
          let mut st = self.inner.lock().await;
          let gid = uuid::Uuid::new_v4().to_string();
          st.store.group_chats.insert(
            0,
            GroupChatRecord {
              id: gid.clone(),
              name,
              members,
              created_at_ms: now_ms(),
              messages: vec![],
              shared_context: String::new(),
              shared_skills: vec![],
              member_roles: vec![],
              workflow_mode: "commander".into(),
              max_relay_hops: 2,
              thread_bindings: HashMap::new(),
            },
          );
          st.active_group_id = Some(gid);
          st.active_section = "groups".into();
          Self::apply_layout_locked(app, &mut st);
        }
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      "updateGroupChat" => {
        let gid = arg0.as_str().ok_or("Missing group chat ID")?;
        let name = arg1.as_str().unwrap_or("").trim().to_string();
        let members: Vec<MemberKey> = serde_json::from_value(arg2).unwrap_or_default();
        {
          let mut st = self.inner.lock().await;
          let g = st.store.group_chats.iter_mut().find(|x| x.id == gid).ok_or("Group chat does not exist")?;
          if !name.is_empty() { g.name = name; }
          if !members.is_empty() { g.members = members; }
        }
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      "deleteGroupChat" => {
        let gid = arg0.as_str().ok_or("Missing group chat ID")?;
        let stop_targets = {
          let mut st = self.inner.lock().await;
          let targets = Self::cancel_group_tasks_locked(&mut st, gid);
          if let Some(g) = st.store.group_chats.iter().find(|g| g.id == gid) {
            let ids: Vec<String> = g.messages.iter().map(|m| m.id.clone()).collect();
            for mid in ids {
              st.message_turn_gen.remove(&mid);
            }
          }
          st.store.group_chats.retain(|g| g.id != gid);
          if st.active_group_id.as_deref() == Some(gid) {
            st.active_group_id = st.store.group_chats.first().map(|g| g.id.clone());
          }
          targets
        };
        Self::dispatch_stop_to_webviews(app, stop_targets);
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      "updateGroupKnowledge" => {
        let gid = arg0.get("groupId").and_then(|v| v.as_str()).ok_or("Missing groupId")?;
        let ctx = arg0.get("sharedContext").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let skills: Vec<GroupSharedSkill> = serde_json::from_value(arg0.get("sharedSkills").cloned().unwrap_or(json!([]))).unwrap_or_default();
        let roles: Vec<GroupMemberRole> = serde_json::from_value(arg0.get("memberRoles").cloned().unwrap_or(json!([]))).unwrap_or_default();
        {
          let mut st = self.inner.lock().await;
          let g = st.store.group_chats.iter_mut().find(|x| x.id == gid).ok_or("Group chat does not exist")?;
          g.shared_context = ctx;
          g.shared_skills = skills;
          g.member_roles = roles;
        }
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      "appendGroupSharedContext" => {
        let gid = arg0.as_str().ok_or("Missing group chat ID")?;
        let snippet = arg1.as_str().unwrap_or("").trim();
        if !snippet.is_empty() {
          let mut st = self.inner.lock().await;
          if let Some(g) = st.store.group_chats.iter_mut().find(|x| x.id == gid) {
            if !g.shared_context.trim().is_empty() {
              g.shared_context.push_str("\n\n");
            }
            g.shared_context.push_str(snippet);
          }
        }
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      "pinLatestRoundConclusion" => {
        let gid = arg0.as_str().ok_or("Missing group chat ID")?;
        {
          let mut st = self.inner.lock().await;
          let g = st.store.group_chats.iter_mut().find(|x| x.id == gid).ok_or("Group chat does not exist")?;
          let summary = summarize_latest_round(g).ok_or("There is no complete reply to distill right now")?;
          if !g.shared_context.trim().is_empty() {
            g.shared_context.push_str("\n\n");
          }
          g.shared_context.push_str(&summary);
          st.notice = Some("Distilled this round's conclusions into the group chat shared context".into());
        }
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      "updateGroupWorkflow" => {
        let gid = arg0.as_str().ok_or("Missing group chat ID")?;
        let raw_mode = arg1.as_str().unwrap_or("parallel");
        let mode = match raw_mode {
          "parallel" | "review" | "a2a_relay" | "commander" => raw_mode.to_string(),
          _ => "parallel".to_string(),
        };
        let hops = arg2.as_i64().unwrap_or(2).clamp(1, 5) as i32;
        {
          let mut st = self.inner.lock().await;
          let g = st.store.group_chats.iter_mut().find(|x| x.id == gid).ok_or("Group chat does not exist")?;
          g.workflow_mode = mode;
          g.max_relay_hops = hops;
        }
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      "startGroupNewTopic" => {
        let gid = arg0.as_str().ok_or("Missing group chat ID")?;
        let keep_ctx = arg1.as_bool().unwrap_or(true);
        let stop_targets = {
          let mut st = self.inner.lock().await;
          let targets = Self::cancel_group_tasks_locked(&mut st, gid);
          let g = st.store.group_chats.iter_mut().find(|x| x.id == gid).ok_or("Group chat does not exist")?;
          let cleared_ids: Vec<String> = g.messages.iter().map(|m| m.id.clone()).collect();
          g.messages.clear();
          g.thread_bindings.clear();
          if !keep_ctx {
            g.shared_context.clear();
          }
          for mid in cleared_ids {
            st.message_turn_gen.remove(&mid);
          }
          st.group_context_synced.retain(|k, _| !k.starts_with(&format!("{gid}|")));
          targets
        };
        Self::dispatch_stop_to_webviews(app, stop_targets);
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      "sendGroupMessage" => {
        let gid = arg0.get("groupId").and_then(|v| v.as_str()).ok_or("Missing groupId")?.to_string();
        let content = arg0.get("content").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
        let targets: Option<Vec<MemberKey>> = arg0.get("targetMembers").and_then(|v| serde_json::from_value(v.clone()).ok());
        let auto_ch: Option<Vec<String>> = arg0.get("autoChannels").and_then(|v| serde_json::from_value(v.clone()).ok());
        let attachments: Vec<GroupChatAttachment> = arg0
          .get("attachments")
          .and_then(|v| serde_json::from_value(v.clone()).ok())
          .unwrap_or_default();
        let quote: Option<GroupQuoteRef> = arg0
          .get("quote")
          .and_then(|v| serde_json::from_value(v.clone()).ok());
        let discussion_rounds = arg0
          .get("discussionRounds")
          .and_then(|v| v.as_u64())
          .unwrap_or(1)
          .clamp(1, 5) as usize;
        if let Some(arr) = arg0.get("cooldownAccountIds").and_then(|v| v.as_array()) {
          let mut st = self.inner.lock().await;
          let now = now_ms();
          let ttl: i64 = 15 * 60 * 1000;
          st.video_cooldown_until_ms.clear();
          for item in arr {
            if let Some(id) = item.as_str() {
              st.video_cooldown_until_ms.insert(id.to_string(), now + ttl);
            }
          }
        }
        let snap = self
          .send_group_message(app, gid, content, targets, auto_ch, attachments, quote, discussion_rounds)
          .await?;
        Ok(serde_json::to_value(snap).unwrap())
      }

      "stopGroupGeneration" => {
        let gid = arg0.as_str().ok_or("Missing groupId")?.to_string();
        let snap = self.stop_group_generation(app, &gid).await;
        Ok(serde_json::to_value(snap).unwrap())
      }

      "saveGroupShareImage" => {
        let data_url = arg0.as_str().ok_or("Missing image data")?;
        let suggested = arg1.as_str().unwrap_or("muse-group-share.png");
        self.save_group_share_image(app, data_url, suggested).await
      }

      "saveGroupMarkdown" => {
        let md_content = arg0.as_str().ok_or("Missing Markdown content")?;
        let suggested = arg1.as_str().unwrap_or("muse-group-chat.md");
        self.save_group_markdown(app, md_content, suggested).await
      }

      "retryGroupMessage" => {
        let gid = arg0.as_str().ok_or("Missing groupId")?.to_string();
        let mid = arg1.as_str().ok_or("Missing messageId")?.to_string();
        let snap = self.retry_group_message(app, gid, mid).await?;
        Ok(serde_json::to_value(snap).unwrap())
      }

      "skipGroupMessage" => {
        let gid = arg0.as_str().ok_or("Missing groupId")?.to_string();
        let mid = arg1.as_str().ok_or("Missing messageId")?.to_string();
        let snap = self.skip_group_message(app, gid, mid).await?;
        Ok(serde_json::to_value(snap).unwrap())
      }

      "rerouteGroupMessage" => {
        let gid = arg0.as_str().ok_or("Missing groupId")?.to_string();
        let mid = arg1.as_str().ok_or("Missing messageId")?.to_string();
        let target_acc_id = arg2.as_str().ok_or("Missing targetAccountId")?.to_string();
        let snap = self.reroute_group_message(app, gid, mid, target_acc_id).await?;
        Ok(serde_json::to_value(snap).unwrap())
      }

      // ---- Muse Network ----
      "saveNetworkProject" => {
        let project: NetworkProject = serde_json::from_value(arg0.clone())
          .map_err(|e| format!("Invalid project payload: {e}"))?;
        self.save_network_project(app, project).await?;
        Ok(serde_json::to_value(self.emit_snapshot(app).await).unwrap())
      }

      "deleteNetworkProject" => {
        let pid = arg0.as_str().ok_or("Missing projectId")?.to_string();
        self.delete_network_project(app, &pid).await?;
        Ok(serde_json::to_value(self.emit_snapshot(app).await).unwrap())
      }

      "runNetworkProject" => {
        let pid = arg0.as_str().ok_or("Missing projectId")?.to_string();
        self.start_network_run(app, &pid).await?;
        Ok(serde_json::to_value(self.emit_snapshot(app).await).unwrap())
      }

      "planNetworkProject" => {
        let pid = arg0.as_str().ok_or("Missing projectId")?.to_string();
        self.start_network_plan(app, &pid).await?;
        Ok(serde_json::to_value(self.emit_snapshot(app).await).unwrap())
      }

      "controlNetworkProject" => {
        let pid = arg0.as_str().ok_or("Missing projectId")?.to_string();
        let action = arg1.as_str().ok_or("Missing action")?.to_string();
        let task_id = arg2.as_str().unwrap_or("").to_string();
        let account_id = args
          .get(3)
          .and_then(|v| v.as_str())
          .unwrap_or("")
          .to_string();
        self
          .control_network_project(app, &pid, &action, &task_id, &account_id)
          .await?;
        Ok(serde_json::to_value(self.emit_snapshot(app).await).unwrap())
      }

      // ---- External Agents ----
      "upsertExternalAgent" => {
        let id = arg0.get("id").and_then(|v| v.as_str()).filter(|s| !s.is_empty()).map(String::from);
        let kind = arg0.get("kind").and_then(|v| v.as_str()).unwrap_or("openai_api").to_string();
        let name = arg0.get("name").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
        if name.is_empty() { return Err("Name must not be empty".into()); }
        let rec = ExternalAgentRecord {
          id: id.clone().unwrap_or_else(|| uuid::Uuid::new_v4().to_string()),
          kind,
          name,
          created_at_ms: now_ms(),
          base_url: arg0.get("baseUrl").and_then(|v| v.as_str()).map(String::from),
          api_key: arg0.get("apiKey").and_then(|v| v.as_str()).map(String::from),
          model: arg0.get("model").and_then(|v| v.as_str()).map(String::from),
          command: arg0.get("command").and_then(|v| v.as_str()).map(String::from),
          args: arg0.get("args").and_then(|v| serde_json::from_value(v.clone()).ok()).unwrap_or_default(),
          workdir: arg0.get("workdir").and_then(|v| v.as_str()).map(String::from),
        };
        {
          let mut st = self.inner.lock().await;
          if let Some(idx) = st.store.external_agents.iter().position(|e| e.id == rec.id) {
            st.store.external_agents[idx] = rec;
          } else {
            st.store.external_agents.insert(0, rec);
          }
        }
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      "deleteExternalAgent" => {
        let id = arg0.as_str().ok_or("Missing external member ID")?;
        {
          let mut st = self.inner.lock().await;
          st.store.external_agents.retain(|e| e.id != id);
          for g in &mut st.store.group_chats {
            g.members.retain(|m| m.id != id);
          }
        }
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      // ---- Muse Code Providers ----
      "getMuseCodeStatus" => {
        let st = self.inner.lock().await;
        let status = muse_code::read_status(
          &st.store.muse_code_providers,
          st.store.active_muse_code_provider_id.as_deref(),
          Some(self.muse_code_proxy.status()),
        );
        Ok(serde_json::to_value(status).unwrap())
      }

      "upsertMuseCodeProvider" => {
        let name = arg0
          .get("name")
          .and_then(|v| v.as_str())
          .unwrap_or("")
          .trim()
          .to_string();
        let base_url = muse_code::normalize_base_url(
          arg0.get("baseUrl").and_then(|v| v.as_str()).unwrap_or(""),
        );
        if name.is_empty() {
          return Err("Provider name must not be empty".into());
        }
        if base_url.is_empty() {
          return Err("Base URL must not be empty".into());
        }
        let id = arg0
          .get("id")
          .and_then(|v| v.as_str())
          .map(str::trim)
          .filter(|s| !s.is_empty())
          .map(String::from)
          .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
        let preset = arg0
          .get("preset")
          .and_then(|v| v.as_str())
          .unwrap_or("custom")
          .to_string();
        let api_key = arg0
          .get("apiKey")
          .and_then(|v| v.as_str())
          .unwrap_or("")
          .to_string();
        let model = arg0
          .get("model")
          .and_then(|v| v.as_str())
          .unwrap_or("")
          .trim()
          .to_string();
        let auth_mode = if arg0.get("authMode").and_then(|v| v.as_str()) == Some("none") {
          "none".to_string()
        } else {
          "bearer".to_string()
        };
        let latency = arg0.get("lastLatencyMs").and_then(|v| v.as_i64());
        let models: Vec<String> = arg0
          .get("availableModels")
          .and_then(|v| v.as_array())
          .map(|arr| {
            arr
              .iter()
              .filter_map(|x| x.as_str().map(String::from))
              .collect()
          })
          .unwrap_or_default();

        {
          let mut st = self.inner.lock().await;
          let existing = st
            .store
            .muse_code_providers
            .iter()
            .find(|p| p.id == id)
            .cloned();
          let rec = MuseCodeProviderRecord {
            id: id.clone(),
            name: name.chars().take(48).collect(),
            preset,
            base_url,
            api_key,
            model,
            auth_mode,
            last_latency_ms: latency.or_else(|| existing.as_ref().and_then(|e| e.last_latency_ms)),
            available_models: if models.is_empty() {
              existing
                .as_ref()
                .map(|e| e.available_models.clone())
                .unwrap_or_default()
            } else {
              models
            },
            updated_at_ms: now_ms(),
          };
          if let Some(pos) = st.store.muse_code_providers.iter().position(|p| p.id == id) {
            st.store.muse_code_providers[pos] = rec.clone();
          } else {
            st.store.muse_code_providers.push(rec.clone());
          }
          if st.store.active_muse_code_provider_id.as_deref() == Some(id.as_str()) {
            self.muse_code_proxy.set_active_provider(Some(rec.clone()));
            let p_url = if st.store.muse_code_proxy_enabled {
              Some(self.muse_code_proxy.status().base_url)
            } else {
              None
            };
            let _ = muse_code::apply_provider(Some(&rec), p_url.as_deref());
          }
        }
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      "deleteMuseCodeProvider" => {
        let id = arg0.as_str().ok_or("Missing provider ID")?;
        {
          let mut st = self.inner.lock().await;
          let before = st.store.muse_code_providers.len();
          st.store.muse_code_providers.retain(|p| p.id != id);
          if st.store.muse_code_providers.len() == before {
            return Err("Provider does not exist".into());
          }
          if st.store.active_muse_code_provider_id.as_deref() == Some(id) {
            st.store.active_muse_code_provider_id = Some("official".to_string());
            self.muse_code_proxy.set_active_provider(None);
            let _ = muse_code::apply_provider(None, None);
          }
        }
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      "applyMuseCodeProvider" => {
        let id = arg0.as_str().unwrap_or("official").trim().to_string();
        let need_proxy_reconfig = {
          let mut st = self.inner.lock().await;
          if id.is_empty() || id == "official" {
            muse_code::apply_provider(None, None)?;
            st.store.active_muse_code_provider_id = Some("official".to_string());
            self.muse_code_proxy.set_active_provider(None);
            st.notice = Some("Switched back to the official Muse Code default mode".to_string());
            false
          } else {
            let rec = st
              .store
              .muse_code_providers
              .iter()
              .find(|p| p.id == id)
              .cloned()
              .ok_or("Provider does not exist")?;
            self.muse_code_proxy.set_active_provider(Some(rec.clone()));
            if st.store.muse_code_proxy_enabled {
              let p_url = self.muse_code_proxy.status().base_url;
              muse_code::apply_provider(Some(&rec), Some(&p_url))?;
              st.notice = Some(format!("Muse Code hot-switched via local loopback to {} (key not stored on disk + precise usage tracking)", rec.name));
            } else {
              muse_code::apply_provider(Some(&rec), None)?;
              st.notice = Some(format!("Muse Code switched directly to {}", rec.name));
            }
            st.store.active_muse_code_provider_id = Some(rec.id.clone());
            st.store.muse_code_proxy_enabled
          }
        };
        if need_proxy_reconfig {
          self.configure_muse_code_proxy(app).await;
        }
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      "setMuseCodeProxyConfig" => {
        let enabled_opt = arg0.get("enabled").and_then(|v| v.as_bool());
        let port_opt = arg0.get("port").and_then(|v| v.as_u64()).map(|n| n as u16);
        {
          let mut st = self.inner.lock().await;
          if let Some(en) = enabled_opt {
            st.store.muse_code_proxy_enabled = en;
          }
          if let Some(pt) = port_opt {
            if pt >= 1024 {
              st.store.muse_code_proxy_port = pt;
            }
          }
          let enabled_now = st.store.muse_code_proxy_enabled;
          let port_now = st.store.muse_code_proxy_port;
          if let Some(active_id) = st.store.active_muse_code_provider_id.clone() {
            if let Some(rec) = st.store.muse_code_providers.iter().find(|p| p.id == active_id).cloned() {
              let p_url = if enabled_now {
                Some(format!("http://127.0.0.1:{}/v1", port_now))
              } else {
                None
              };
              let _ = muse_code::apply_provider(Some(&rec), p_url.as_deref());
            }
          }
          st.notice = Some(if enabled_now {
            format!("Enabled Muse Code local loopback forwarding (127.0.0.1:{})", port_now)
          } else {
            "Disabled local loopback forwarding; switched back to direct configuration mode".to_string()
          });
        }
        self.configure_muse_code_proxy(app).await;
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      "resetUsageStats" => {
        let scope = arg0.as_str().unwrap_or("all");
        self.usage_tracker.reset(scope);
        {
          let mut st = self.inner.lock().await;
          st.notice = Some(match scope {
            "muse" => "Cleared Muse account statistics".to_string(),
            "byok" => "Cleared external BYOK statistics".to_string(),
            _ => "Cleared all usage statistics".to_string(),
          });
        }
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      "testMuseCodeProvider" => {
        let base_url = arg0
          .get("baseUrl")
          .and_then(|v| v.as_str())
          .unwrap_or("")
          .to_string();
        let api_key = arg0
          .get("apiKey")
          .and_then(|v| v.as_str())
          .unwrap_or("")
          .to_string();
        let auth_mode = if arg0.get("authMode").and_then(|v| v.as_str()) == Some("none") {
          "none"
        } else {
          "bearer"
        };
        let pid = arg0
          .get("id")
          .and_then(|v| v.as_str())
          .map(String::from);
        let res = muse_code::test_provider(&base_url, &api_key, auth_mode).await;
        if let Some(pid) = pid {
          if res.ok {
            let mut updated = false;
            {
              let mut st = self.inner.lock().await;
              if let Some(p) = st.store.muse_code_providers.iter_mut().find(|x| x.id == pid) {
                p.last_latency_ms = Some(res.latency_ms);
                if !res.models.is_empty() {
                  p.available_models = res.models.clone();
                }
                p.updated_at_ms = now_ms();
                updated = true;
              }
            }
            if updated {
              let _ = self.persist_and_emit(app).await;
            }
          }
        }
        Ok(serde_json::to_value(res).unwrap())
      }

      "restoreMuseCodeBackup" => {
        muse_code::restore_backup()?;
        {
          let mut st = self.inner.lock().await;
          st.store.active_muse_code_provider_id = None;
          st.notice = Some("Restored the original Muse Code settings.json from the automatic backup".to_string());
        }
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      "openMuseCodeSettingsFile" => {
        let path = muse_code::open_settings_file()?;
        Ok(json!({ "ok": true, "path": path }))
      }

      // ---- Skills & Plugins ----
      "upsertSkill" => {
        let id = arg0.get("id").and_then(|v| v.as_str()).filter(|s| !s.is_empty()).map(String::from);
        let name = arg0.get("name").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
        if name.is_empty() { return Err("Skill name must not be empty".into()); }
        let raw_slug = arg0.get("slug").and_then(|v| v.as_str()).unwrap_or("").trim();
        let slug = if raw_slug.is_empty() { slugify_skill_name(&name) } else { slugify_skill_name(raw_slug) };
        let rec = SkillRecord {
          id: id.unwrap_or_else(|| uuid::Uuid::new_v4().to_string()),
          name,
          slug,
          description: arg0.get("description").and_then(|v| v.as_str()).unwrap_or("").to_string(),
          category: arg0.get("category").and_then(|v| v.as_str()).unwrap_or("Custom").to_string(),
          content: arg0.get("content").and_then(|v| v.as_str()).unwrap_or("").to_string(),
          enabled: arg0.get("enabled").and_then(|v| v.as_bool()).unwrap_or(true),
          scope: arg0.get("scope").and_then(|v| v.as_str()).unwrap_or("global").to_string(),
          source_path: None,
          plugin_id: None,
          updated_at_ms: now_ms(),
        };
        {
          let mut st = self.inner.lock().await;
          if let Some(idx) = st.store.skills.iter().position(|s| s.id == rec.id) {
            st.store.skills[idx] = rec;
          } else {
            st.store.skills.insert(0, rec);
          }
        }
        self.sync_plugins_to_all(app).await;
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      "toggleSkill" => {
        let id = arg0.as_str().ok_or("Missing Skill ID")?;
        let en = arg1.as_bool().unwrap_or(true);
        {
          let mut st = self.inner.lock().await;
          if let Some(s) = st.store.skills.iter_mut().find(|x| x.id == id) {
            s.enabled = en;
          }
        }
        self.sync_plugins_to_all(app).await;
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      "deleteSkill" => {
        let id = arg0.as_str().ok_or("Missing Skill ID")?;
        {
          let mut st = self.inner.lock().await;
          st.store.skills.retain(|s| s.id != id);
        }
        self.sync_plugins_to_all(app).await;
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      "importSkillMarkdownFiles" => {
        let mut imported = 0usize;
        if let Some(files) = rfd::FileDialog::new()
          .add_filter("Markdown", &["md", "markdown"])
          .pick_files()
        {
          let mut st = self.inner.lock().await;
          for f in files {
            if let Ok(raw) = fs::read_to_string(&f) {
              let fb = f.file_stem().and_then(|s| s.to_str()).unwrap_or("skill");
              let rec = parse_skill_markdown(&raw, fb, Some(f.to_string_lossy().to_string()));
              if let Some(idx) = st.store.skills.iter().position(|s| s.slug == rec.slug) {
                st.store.skills[idx] = rec;
              } else {
                st.store.skills.insert(0, rec);
              }
              imported += 1;
            }
          }
          st.notice = Some(format!("Imported {imported} SKILL.md files"));
        }
        self.sync_plugins_to_all(app).await;
        let snap = self.persist_and_emit(app).await;
        Ok(json!({ "snapshot": snap, "imported": imported }))
      }

      "scanLocalSkillsFolder" => {
        let target_dir = arg0
          .as_str()
          .filter(|s| !s.is_empty())
          .map(PathBuf::from)
          .or_else(|| rfd::FileDialog::new().pick_folder());
        let Some(dir) = target_dir else {
          let snap = self.emit_snapshot(app).await;
          return Ok(json!({ "snapshot": snap, "imported": 0, "dirPath": Value::Null }));
        };
        let found = scan_local_skills_directory(&dir);
        let count = found.len();
        {
          let mut st = self.inner.lock().await;
          for rec in found {
            if let Some(idx) = st.store.skills.iter().position(|s| s.slug == rec.slug) {
              st.store.skills[idx] = rec;
            } else {
              st.store.skills.insert(0, rec);
            }
          }
          st.store.settings.skills_watch_dir = dir.to_string_lossy().to_string();
          st.notice = Some(format!("Scanned the directory and imported {count} Skills"));
        }
        self.sync_plugins_to_all(app).await;
        let snap = self.persist_and_emit(app).await;
        Ok(json!({ "snapshot": snap, "imported": count, "dirPath": dir.to_string_lossy() }))
      }

      "exportSkillMarkdown" => {
        let id = arg0.as_str().ok_or("Missing Skill ID")?;
        let sk = self
          .inner
          .lock()
          .await
          .store
          .skills
          .iter()
          .find(|s| s.id == id)
          .cloned()
          .ok_or("Skill does not exist")?;
        if let Some(path) = rfd::FileDialog::new()
          .set_file_name(&format!("{}-SKILL.md", sk.slug))
          .save_file()
        {
          fs::write(&path, serialize_skill_markdown(&sk)).map_err(|e| e.to_string())?;
          return Ok(json!({ "savedPath": path.to_string_lossy() }));
        }
        Ok(json!({ "savedPath": Value::Null }))
      }

      "attachSkillToGroup" => {
        let sid = arg0.as_str().ok_or("Missing skillId")?;
        let gid = arg1.as_str().ok_or("Missing groupId")?;
        {
          let mut st = self.inner.lock().await;
          let sk = st.store.skills.iter().find(|s| s.id == sid).cloned().ok_or("Skill does not exist")?;
          let g = st.store.group_chats.iter_mut().find(|x| x.id == gid).ok_or("Group chat does not exist")?;
          if let Some(existing) = g.shared_skills.iter_mut().find(|x| x.name == sk.name) {
            existing.content = sk.content;
            existing.enabled = true;
          } else {
            g.shared_skills.push(GroupSharedSkill {
              id: uuid::Uuid::new_v4().to_string(),
              name: sk.name.clone(),
              description: sk.description,
              content: sk.content,
              enabled: true,
              global_skill_id: Some(sk.id),
            });
          }
          st.notice = Some(format!("Attached \"{}\" to the group chat", sk.name));
        }
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      // Attach selected library skills to the active chat: arg0 is an
      // array of skill id strings. Returns
      // { ok, method: "file" | "content", skillNames: [...] }.
      // Importing new skill files stays with "importSkillMarkdownFiles"
      // above, which persists them in the app-level store.skills library.
      "attachSkillsToActiveChat" => self.attach_skills_to_active_chat(app, &arg0).await,

      "togglePlugin" => {
        let pid = arg0.as_str().ok_or("Missing pluginId")?;
        let en = arg1.as_bool().unwrap_or(true);
        {
          let mut st = self.inner.lock().await;
          let pl = st.store.plugins.iter_mut().find(|p| p.id == pid).ok_or("Plugin does not exist")?;
          pl.enabled = en;
          if pid == "builtin-auto-approve" {
            st.store.settings.auto_approve = en;
          }
          for sk in &mut st.store.skills {
            if sk.plugin_id.as_deref() == Some(pid) {
              sk.enabled = en;
            }
          }
        }
        self.sync_plugins_to_all(app).await;
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      "updatePluginConfig" => {
        let pid = arg0.as_str().ok_or("Missing pluginId")?;
        {
          let mut st = self.inner.lock().await;
          let pl = st.store.plugins.iter_mut().find(|p| p.id == pid).ok_or("Plugin does not exist")?;
          if let Some(obj) = arg1.as_object() {
            for (k, v) in obj {
              pl.config.insert(k.clone(), v.clone());
            }
          }
          if let Some(css) = arg2.as_str() {
            pl.custom_css = Some(css.to_string());
          }
          if pid == "builtin-quota-keepalive" {
            if let Some(iv) = pl.config.get("intervalMins").and_then(|v| v.as_i64()) {
              st.store.settings.silent_sync_interval_mins = iv.clamp(0, 120) as i32;
            }
          }
        }
        self.sync_plugins_to_all(app).await;
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      "installCustomPlugin" => {
        let raw = arg0.as_str().unwrap_or("");
        let pl = validate_custom_plugin_manifest(raw)?;
        {
          let mut st = self.inner.lock().await;
          if let Some(idx) = st.store.plugins.iter().position(|p| p.id == pl.id) {
            st.store.plugins[idx] = pl.clone();
          } else {
            st.store.plugins.push(pl.clone());
          }
          if let Some(bundled) = &pl.bundled_skills {
            st.store.skills.retain(|s| s.plugin_id.as_deref() != Some(pl.id.as_str()));
            for bs in bundled {
              st.store.skills.insert(
                0,
                SkillRecord {
                  id: uuid::Uuid::new_v4().to_string(),
                  name: bs.name.clone(),
                  slug: bs.slug.clone().unwrap_or_else(|| slugify_skill_name(&bs.name)),
                  description: bs.description.clone(),
                  category: bs.category.clone().unwrap_or_else(|| pl.name.clone()),
                  content: bs.content.clone(),
                  enabled: pl.enabled,
                  scope: "global".into(),
                  source_path: None,
                  plugin_id: Some(pl.id.clone()),
                  updated_at_ms: now_ms(),
                },
              );
            }
          }
          st.notice = Some(format!("Installed plugin \"{}\"", pl.name));
        }
        self.sync_plugins_to_all(app).await;
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      "importPluginJsonFile" => {
        if let Some(path) = rfd::FileDialog::new().add_filter("JSON", &["json"]).pick_file() {
          let raw = fs::read_to_string(&path).map_err(|e| e.to_string())?;
          let pl = validate_custom_plugin_manifest(&raw)?;
          let snap = Box::pin(self.dispatch(app, "installCustomPlugin", vec![Value::String(raw)])).await?;
          return Ok(json!({ "snapshot": snap, "pluginName": pl.name }));
        }
        let snap = self.emit_snapshot(app).await;
        Ok(json!({ "snapshot": snap, "pluginName": Value::Null }))
      }

      "exportPluginJson" => {
        let pid = arg0.as_str().ok_or("Missing pluginId")?;
        let pl = self.inner.lock().await.store.plugins.iter().find(|p| p.id == pid).cloned().ok_or("Plugin does not exist")?;
        if let Some(path) = rfd::FileDialog::new().set_file_name(&format!("{}.muse-plugin.json", pl.id)).save_file() {
          fs::write(&path, serde_json::to_string_pretty(&pl).unwrap()).map_err(|e| e.to_string())?;
          return Ok(json!({ "savedPath": path.to_string_lossy() }));
        }
        Ok(json!({ "savedPath": Value::Null }))
      }

      "deletePlugin" => {
        let pid = arg0.as_str().ok_or("Missing pluginId")?;
        {
          let mut st = self.inner.lock().await;
          let idx = st.store.plugins.iter().position(|p| p.id == pid).ok_or("Plugin does not exist")?;
          if st.store.plugins[idx].builtin {
            return Err("Built-in plugins cannot be deleted".into());
          }
          st.store.plugins.remove(idx);
          st.store.skills.retain(|s| s.plugin_id.as_deref() != Some(pid));
        }
        self.sync_plugins_to_all(app).await;
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      "runPluginWebhook" => {
        let pid = arg0.as_str().ok_or("Missing pluginId")?;
        let wid = arg1.as_str().ok_or("Missing webhookId")?;
        let input = arg2.as_str().unwrap_or("");
        let (action, acc_name) = {
          let st = self.inner.lock().await;
          let pl = st.store.plugins.iter().find(|p| p.id == pid && p.enabled).ok_or("Plugin is not enabled")?;
          let act = pl
            .webhooks
            .as_ref()
            .and_then(|w| w.iter().find(|x| x.id == wid))
            .cloned()
            .ok_or("Webhook does not exist")?;
          let acc = st
            .store
            .accounts
            .iter()
            .find(|a| Some(a.id.as_str()) == st.active_account_id.as_deref())
            .map(|a| a.alias.clone())
            .unwrap_or_default();
          (act, acc)
        };
        let out = execute_plugin_webhook(&action, input, &acc_name, "https://muse.ai/").await?;
        if action.insert_mode.as_deref() == Some("copy") {
          if let Ok(mut cb) = arboard::Clipboard::new() {
            let _ = cb.set_text(out.clone());
          }
        }
        Ok(json!({ "output": out }))
      }

      // ---- Settings & Adapters ----
      "saveSiteAdapterOverrides" => {
        let raw = arg0.as_str().unwrap_or("").trim();
        let arr: Vec<SiteAdapterConfig> = if raw.is_empty() {
          vec![]
        } else {
          serde_json::from_str(raw).map_err(|_| "Invalid site adapter JSON format".to_string())?
        };
        {
          let mut st = self.inner.lock().await;
          st.store.site_adapter_overrides = arr;
          st.notice = Some("Updated the site adapter rules".into());
        }
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      "resetSiteAdapterOverrides" => {
        {
          let mut st = self.inner.lock().await;
          st.store.site_adapter_overrides.clear();
          st.notice = Some("Restored the default Muse site adapter rules".into());
        }
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      "updateSettings" => {
        {
          let mut st = self.inner.lock().await;
          if let Some(t) = arg0.get("theme").and_then(|v| v.as_str()) {
            st.store.settings.theme = t.into();
          }
          if let Some(gm) = arg0.get("windowsGpuMode").and_then(|v| v.as_str()) {
            if matches!(gm, "auto" | "software" | "hardware") {
              st.store.settings.windows_gpu_mode = gm.to_string();
            }
          }
          if let Some(m) = arg0.get("minimizeToTray").and_then(|v| v.as_bool()) {
            st.store.settings.minimize_to_tray = m;
            self.minimize_to_tray_flag.store(m, Ordering::Relaxed);
          }
          if let Some(qh) = arg0.get("quickSendHotkey").and_then(|v| v.as_str()) {
            let trimmed = qh.trim();
            if !trimmed.is_empty() && trimmed != st.store.settings.quick_send_hotkey {
              crate::update_global_quick_send_hotkey(trimmed)?;
              st.store.settings.quick_send_hotkey = trimmed.to_string();
            }
          }
          if let Some(lb) = arg0.get("localBridge").and_then(|v| v.as_object()) {
            if let Some(en) = lb.get("enabled").and_then(|v| v.as_bool()) {
              st.store.settings.local_bridge.enabled = en;
            }
            if let Some(arr) = lb.get("allowedDirs").and_then(|v| v.as_array()) {
              let mut dirs: Vec<String> = Vec::new();
              for item in arr {
                if let Some(s) = item.as_str().map(str::trim).filter(|s| !s.is_empty()) {
                  if !dirs.iter().any(|x| x == s) {
                    dirs.push(s.to_string());
                  }
                }
              }
              st.store.settings.local_bridge.allowed_dirs = dirs;
            }
            if let Some(ar) = lb.get("autoApproveReads").and_then(|v| v.as_bool()) {
              st.store.settings.local_bridge.auto_approve_reads = ar;
            }
            if let Some(sh) = lb.get("allowShell").and_then(|v| v.as_bool()) {
              st.store.settings.local_bridge.allow_shell = sh;
            }
          }
          if let Some(a) = arg0.get("autoApprove").and_then(|v| v.as_bool()) {
            st.store.settings.auto_approve = a;
            if let Some(p) = st.store.plugins.iter_mut().find(|p| p.id == "builtin-auto-approve") {
              p.enabled = a;
            }
          }
          if let Some(lim) = arg0.get("sameProxyWarmLimit").and_then(|v| v.as_i64()) {
            let c = lim.clamp(1, MAX_WARM_VIEWS as i64) as i32;
            st.store.settings.same_proxy_warm_limit = c;
            st.store.settings.isolate_same_proxy_keep_alive = c <= 1;
          } else if let Some(iso) = arg0.get("isolateSameProxyKeepAlive").and_then(|v| v.as_bool()) {
            st.store.settings.isolate_same_proxy_keep_alive = iso;
            st.store.settings.same_proxy_warm_limit = if iso { 1 } else { st.store.settings.same_proxy_warm_limit.max(2) };
          }
          if let Some(pcam) = arg0.get("proxyConflictAlertMode").and_then(|v| v.as_str()) {
            if matches!(pcam, "soft" | "strict" | "off") {
              st.store.settings.proxy_conflict_alert_mode = pcam.to_string();
            }
          }
          if let Some(pbg) = arg0.get("pauseBackgroundConnections").and_then(|v| v.as_bool()) {
            st.store.settings.pause_background_connections = pbg;
          }
          if let Some(dn) = arg0.get("desktopNotifications").and_then(|v| v.as_bool()) {
            st.store.settings.desktop_notifications = dn;
          }
          if let Some(iv) = arg0.get("silentSyncIntervalMins").and_then(|v| v.as_i64()) {
            st.store.settings.silent_sync_interval_mins = iv.clamp(0, 120) as i32;
          }
          if let Some(dl_raw) = arg0.get("downloadDir").and_then(|v| v.as_str()) {
            let validated = Self::validate_download_dir(dl_raw)?;
            st.store.settings.download_dir = validated.clone();
            if let Ok(mut guard) = self.download_dir_cache.write() {
              *guard = validated;
            }
          }
          if let Some(acu) = arg0.get("autoCheckUpdates").and_then(|v| v.as_bool()) {
            st.store.settings.auto_check_updates = acu;
          }
          if let Some(aw) = arg0.get("autoWarmupOnStart").and_then(|v| v.as_bool()) {
            st.store.settings.auto_warmup_on_start = aw;
          }
        }
        self.sync_plugins_to_all(app).await;
        Ok(serde_json::to_value(self.persist_and_emit(app).await).unwrap())
      }

      "checkForUpdates" => {
        let silent = arg0.as_bool().unwrap_or(false);
        Ok(serde_json::to_value(self.perform_update_check(app, silent).await).unwrap())
      }

      "installUpdate" => {
        let (dl_url, exp_size, exp_sha) = {
          let mut st = self.inner.lock().await;
          let url = st
            .update_state
            .download_url
            .clone()
            .filter(|u| !u.is_empty())
            .ok_or("The current release does not include a Windows installer yet. Click \"Go to GitHub\" to download manually")?;
          let sz = st.update_state.asset_size;
          let sha = st.update_state.asset_sha256.clone();
          st.update_state.status = "downloading".into();
          st.update_state.progress = 0.05;
          st.update_state.message = Some("Downloading the Windows installer…".into());
          (url, sz, sha)
        };
        self.emit_snapshot(app).await;
        let mgr_prog = Arc::clone(self);
        let app_prog = app.clone();
        let res = download_and_launch_windows_installer(&dl_url, exp_size, exp_sha.as_deref(), move |prog, msg| {
          let m = Arc::clone(&mgr_prog);
          let a = app_prog.clone();
          tauri::async_runtime::spawn(async move {
            {
              let mut st = m.inner.lock().await;
              st.update_state.status = if prog >= 1.0 { "installing".into() } else { "downloading".into() };
              st.update_state.progress = prog;
              st.update_state.message = Some(msg);
            }
            m.emit_snapshot(&a).await;
          });
        })
        .await;
        match res {
          Ok(_) => {
            let snap = self.emit_snapshot(app).await;
            let app_exit = app.clone();
            tauri::async_runtime::spawn(async move {
              tokio::time::sleep(Duration::from_millis(800)).await;
              app_exit.exit(0);
            });
            Ok(serde_json::to_value(snap).unwrap())
          }
          Err(e) => {
            {
              let mut st = self.inner.lock().await;
              st.update_state.status = "error".into();
              st.update_state.message = Some(e.clone());
            }
            self.emit_snapshot(app).await;
            Err(e)
          }
        }
      }

      // ---- Backup & WebDAV ----
      "exportEncryptedBackup" => {
        let pass = arg0.as_str().unwrap_or("");
        let payload = self.build_backup_payload(app).await;
        let env = encrypt_backup_payload(&payload, pass)?;
        if let Some(path) = rfd::FileDialog::new()
          .set_file_name("muse-manager-backup.musebackup")
          .save_file()
        {
          fs::write(&path, serde_json::to_string_pretty(&env).unwrap()).map_err(|e| e.to_string())?;
          {
            let mut st = self.inner.lock().await;
            st.notice = Some(format!("Exported {} accounts with encryption", env.summary.account_count));
          }
          self.emit_snapshot(app).await;
          return Ok(json!({
            "savedPath": path.to_string_lossy(),
            "accountCount": env.summary.account_count,
            "cookieAccountCount": env.summary.cookie_account_count
          }));
        }
        Ok(json!({ "savedPath": Value::Null, "accountCount": env.summary.account_count, "cookieAccountCount": env.summary.cookie_account_count }))
      }

      "importEncryptedBackup" => {
        let pass = arg0.as_str().unwrap_or("");
        if let Some(path) = rfd::FileDialog::new().pick_file() {
          let raw = fs::read(&path).map_err(|e| e.to_string())?;
          let payload = decrypt_backup_envelope(&raw, pass)?;
          let summary = self.merge_backup_payload(app, payload).await;
          let snap = self.persist_and_emit(app).await;
          return Ok(json!({ "snapshot": snap, "summary": summary }));
        }
        let snap = self.emit_snapshot(app).await;
        Ok(json!({ "snapshot": snap, "summary": Value::Null }))
      }

      "importLegacyChromeExport" => {
        if let Some(path) = rfd::FileDialog::new().add_filter("JSON", &["json"]).pick_file() {
          let raw = fs::read_to_string(&path).map_err(|e| e.to_string())?;
          let accounts = parse_legacy_chrome_export(&raw)?;
          let count = accounts.len();
          let mut pending_cookies: Vec<(String, Vec<CookieSpec>)> = Vec::new();
          {
            let mut st = self.inner.lock().await;
            for item in accounts {
              let (exp, sess) = summarize_cookie_expiry(&item.cookies);
              let new_id = uuid::Uuid::new_v4().to_string();
              if !item.cookies.is_empty() {
                pending_cookies.push((new_id.clone(), item.cookies.clone()));
              }
              st.store.accounts.push(MuseAccountRecord {
                id: new_id,
                alias: item.alias,
                email: extract_email_hint_from_cookies(&item.cookies),
                display_name: None,
                note: item.note,
                created_at_ms: item.saved_at,
                auto_alias: false,
                proxy_url: None,
                timezone: None,
                avatar_url: None,
                quota_text: None,
                quota_percent: None,
                quota_detail: None,
                auth_state: if item.cookies.is_empty() { "unknown".into() } else { "authenticated".into() },
                cookie_expires_at_ms: exp,
                cookie_session_only: sess,
                last_synced_at_ms: None,
                pinned: false,
                tags: vec![],
                email_locked: false,
              });
            }
            if st.active_account_id.is_none() {
              st.active_account_id = st.store.accounts.first().map(|a| a.id.clone());
            }
            st.notice = Some(format!("Imported {count} legacy accounts"));
          }
          let active_id = self.inner.lock().await.active_account_id.clone();
          for (acc_id, cookies) in pending_cookies {
            let is_fg = active_id.as_deref() == Some(acc_id.as_str());
            if self.ensure_account_view(app, &acc_id, is_fg).await.is_ok() {
              self.inject_cookies_native(app, &acc_id, &cookies).await;
            }
          }
          let snap = self.persist_and_emit(app).await;
          return Ok(json!({ "snapshot": snap, "imported": count }));
        }
        let snap = self.emit_snapshot(app).await;
        Ok(json!({ "snapshot": snap, "imported": 0 }))
      }

      "testWebDav" => {
        let cfg: WebDavConfig = serde_json::from_value(arg0).map_err(|_| "Invalid WebDAV configuration")?;
        {
          let mut st = self.inner.lock().await;
          st.store.settings.webdav = cfg.clone();
          save_store_atomic(&st.store, &st.store_path);
        }
        self.emit_snapshot(app).await;
        Ok(serde_json::to_value(test_webdav_connection(&cfg).await?).unwrap())
      }

      "pushWebDav" => {
        let cfg: WebDavConfig = serde_json::from_value(arg0).map_err(|_| "Invalid WebDAV configuration")?;
        let pass = arg1.as_str().unwrap_or("");
        {
          let mut st = self.inner.lock().await;
          st.store.settings.webdav = cfg.clone();
          save_store_atomic(&st.store, &st.store_path);
        }
        self.emit_snapshot(app).await;
        let payload = self.build_backup_payload(app).await;
        let res = push_encrypted_webdav(&cfg, &payload, pass).await?;
        {
          let mut st = self.inner.lock().await;
          st.notice = Some(format!("Uploaded {} accounts to WebDAV with encryption", res.account_count));
        }
        self.emit_snapshot(app).await;
        Ok(serde_json::to_value(res).unwrap())
      }

      "pullWebDav" => {
        let cfg: WebDavConfig = serde_json::from_value(arg0).map_err(|_| "Invalid WebDAV configuration")?;
        let pass = arg1.as_str().unwrap_or("");
        {
          let mut st = self.inner.lock().await;
          st.store.settings.webdav = cfg.clone();
          save_store_atomic(&st.store, &st.store_path);
        }
        self.emit_snapshot(app).await;
        let payload = pull_encrypted_webdav(&cfg, pass).await?;
        let summary = self.merge_backup_payload(app, payload).await;
        let snap = self.persist_and_emit(app).await;
        Ok(json!({ "snapshot": snap, "summary": summary }))
      }

      _ => Err(format!("Unknown method: {method}")),
    }
  }

  /// Starts (or reuses) the Transfer job record reported to the mobile
  /// relay. The relay start handler creates the job before spawning its
  /// background task so relay.transferStatus is meaningful immediately;
  /// transfer_chat_to_account then reuses that same running job instead of
  /// minting a second id. A desktop-initiated transfer creates a fresh job.
  fn begin_transfer_job_locked(
    st: &mut InnerState,
    source_id: Option<String>,
    target_id: &str,
    target_alias: Option<String>,
  ) {
    if let Some(job) = st.transfer_job.as_mut() {
      if job.status == "running" && job.target_account_id.as_deref() == Some(target_id) {
        if job.source_account_id.is_none() {
          job.source_account_id = source_id;
        }
        if job.target_alias.is_none() {
          job.target_alias = target_alias;
        }
        job.updated_at_ms = now_ms();
        return;
      }
    }
    st.transfer_job = Some(TransferJobState {
      id: uuid::Uuid::new_v4().to_string(),
      status: "running".into(),
      message: "Transfer: starting…".into(),
      source_account_id: source_id,
      target_account_id: Some(target_id.to_string()),
      target_alias,
      export_path: None,
      export_filename: None,
      started_at_ms: now_ms(),
      updated_at_ms: now_ms(),
      finished_at_ms: None,
    });
  }

  fn finish_transfer_job_locked(st: &mut InnerState, status: &str, message: &str) {
    if let Some(job) = st.transfer_job.as_mut() {
      if job.status == "running" {
        job.status = status.to_string();
        job.message = message.to_string();
        job.updated_at_ms = now_ms();
        job.finished_at_ms = Some(now_ms());
      }
    }
  }

  /// relay.transferStatus / relay.transferChat payload. Keys are always
  /// present (null when unknown) so the phone sees a stable shape.
  fn transfer_job_json(job: &Option<TransferJobState>) -> Value {
    match job {
      None => json!({
        "transferId": "",
        "status": "idle",
        "message": "",
        "sourceAccountId": Value::Null,
        "targetAccountId": Value::Null,
        "targetAlias": Value::Null,
        "exportPath": Value::Null,
        "exportFilename": Value::Null,
        "startedAtMs": Value::Null,
        "updatedAtMs": Value::Null,
        "finishedAtMs": Value::Null,
      }),
      Some(job) => json!({
        "transferId": job.id,
        "status": job.status,
        "message": job.message,
        "sourceAccountId": job.source_account_id,
        "targetAccountId": job.target_account_id,
        "targetAlias": job.target_alias,
        "exportPath": job.export_path,
        "exportFilename": job.export_filename,
        "startedAtMs": job.started_at_ms,
        "updatedAtMs": job.updated_at_ms,
        "finishedAtMs": job.finished_at_ms,
      }),
    }
  }

  /// Set the stage notice for a running Transfer and push a fresh snapshot
  /// so the renderer can show progress. The inner lock is only held while
  /// writing the notice, never across the snapshot emit. The same stage
  /// text is recorded on the Transfer job for relay.transferStatus.
  async fn set_transfer_notice(&self, app: &AppHandle, message: String) {
    {
      let mut st = self.inner.lock().await;
      if let Some(job) = st.transfer_job.as_mut() {
        if job.status == "running" {
          job.message = message.clone();
          job.updated_at_ms = now_ms();
        }
      }
      st.notice = Some(message);
    }
    self.emit_snapshot(app).await;
  }

  /// Extract (isGenerating, hasPendingApproval, transfer-marker user
  /// messages, total user messages) from a RELAY_READ_CHAT_JS result.
  fn transfer_chat_state(val: &Value) -> (bool, bool, usize, usize) {
    let is_generating = val
      .get("isGenerating")
      .and_then(|v| v.as_bool())
      .unwrap_or(false);
    let has_pending_approval = val
      .get("hasPendingApproval")
      .and_then(|v| v.as_bool())
      .unwrap_or(false);
    let messages = val
      .get("messages")
      .and_then(|v| v.as_array())
      .cloned()
      .unwrap_or_default();
    let marker_count = messages
      .iter()
      .filter(|m| {
        m.get("role").and_then(|r| r.as_str()) == Some("user")
          && m.get("content")
            .or_else(|| m.get("text"))
            .and_then(|t| t.as_str())
            .map(|t| t.contains("[Muse Manager Transfer]"))
            .unwrap_or(false)
      })
      .count();
    let total_user = val
      .get("totalUserMessages")
      .and_then(|v| v.as_u64())
      .map(|n| n as usize)
      .unwrap_or_else(|| {
        messages
          .iter()
          .filter(|m| m.get("role").and_then(|r| r.as_str()) == Some("user"))
          .count()
      });
    (is_generating, has_pending_approval, marker_count, total_user)
  }

  fn is_transfer_export_filename(filename: &str) -> bool {
    let lower = filename.trim().to_ascii_lowercase();
    lower.starts_with("muse-chat-transfer-")
      && (lower.ends_with(".zip") || lower.ends_with(".md"))
  }

  /// Pick the download record that belongs to the Transfer export out of the
  /// records created since the baseline. Prefers a
  /// `muse-chat-transfer-*.zip` / `.md` name, then the exact name that was
  /// clicked in the chat (allowing the " (1)" style suffix the download
  /// handler adds to avoid overwriting), then any new `.zip` / `.md`.
  /// `fresh` is newest-first, matching how download records are stored.
  fn pick_transfer_download(
    fresh: &[DownloadItemRecord],
    clicked_name: &str,
  ) -> Option<DownloadItemRecord> {
    if let Some(rec) = fresh
      .iter()
      .find(|d| Self::is_transfer_export_filename(&d.filename))
    {
      return Some(rec.clone());
    }
    let clicked = clicked_name.trim().to_ascii_lowercase();
    if !clicked.is_empty() {
      let clicked_stem = clicked
        .rsplit_once('.')
        .map(|(stem, _)| stem.to_string())
        .unwrap_or_else(|| clicked.clone());
      if let Some(rec) = fresh.iter().find(|d| {
        let name = d.filename.trim().to_ascii_lowercase();
        name == clicked
          || name
            .strip_prefix(&clicked_stem)
            .map(|rest| rest.starts_with(" ("))
            .unwrap_or(false)
      }) {
        return Some(rec.clone());
      }
    }
    fresh
      .iter()
      .find(|d| {
        let name = d.filename.trim().to_ascii_lowercase();
        name.ends_with(".zip") || name.ends_with(".md")
      })
      .cloned()
  }

  /// Transfer entry point: validate, claim the single-transfer guard, run
  /// the export/download/import flow, and always release the guard (success
  /// or failure) before returning. Returns the snapshot JSON on success.
  /// `preclaimed` is set by the mobile-relay start handler, which claims
  /// transfer_in_progress synchronously (before spawning its background
  /// task) so a desktop Transfer/Skills action cannot slip in during relay
  /// preparation; this function still releases the guard on every exit
  /// once validation has passed, and the relay wrapper releases it if
  /// validation itself fails.
  async fn transfer_chat_to_account(
    self: &Arc<Self>,
    app: &AppHandle,
    target_id: &str,
    preclaimed: bool,
  ) -> Result<Value, String> {
    let (source_label, target_alias, baseline_download_ids) = {
      let mut st = self.inner.lock().await;
      if !preclaimed && st.transfer_in_progress {
        return Err(
          "A chat transfer is already in progress. Wait for it to finish before starting another transfer."
            .into(),
        );
      }
      if st.attach_skills_in_progress {
        return Err(
          "Skills are being attached to the current chat. Wait for that to finish before starting a transfer."
            .into(),
        );
      }
      if let Some(source_id) = st.active_account_id.as_deref() {
        if st.network_active_accounts.contains(source_id) {
          return Err(
            "A Muse Network task is running in the current account's project chat. Wait for it to finish before starting a transfer."
              .into(),
          );
        }
      }
      if st.network_active_accounts.contains(target_id) {
        return Err(
          "A Muse Network task is running in the target account's project chat. Wait for it to finish before starting a transfer."
            .into(),
        );
      }
      let source_id = st.active_account_id.clone().ok_or_else(|| {
        "No Muse account is currently selected. Open the chat you want to transfer first."
          .to_string()
      })?;
      if target_id == source_id {
        return Err(
          "Choose a different target account: the transfer target cannot be the current account."
            .into(),
        );
      }
      let target = st
        .store
        .accounts
        .iter()
        .find(|a| a.id == target_id)
        .cloned()
        .ok_or_else(|| "The target account does not exist.".to_string())?;
      if target.auth_state == "logged_out" {
        return Err(format!(
          "The target account \"{}\" is signed out. Sign in to it first, then retry the transfer.",
          target.alias
        ));
      }
      let source_label = st
        .warm_pool
        .get(&source_id)
        .map(|e| e.webview_label.clone())
        .ok_or_else(|| {
          "The current account view is not open. Open the chat you want to transfer first."
            .to_string()
        })?;
      let baseline_download_ids: HashSet<String> =
        st.downloads.iter().map(|d| d.id.clone()).collect();
      st.transfer_in_progress = true;
      Self::begin_transfer_job_locked(
        &mut st,
        Some(source_id.clone()),
        target_id,
        Some(target.alias.clone()),
      );
      (source_label, target.alias.clone(), baseline_download_ids)
    };

    let result = self
      .transfer_chat_to_account_inner(
        app,
        &source_label,
        target_id,
        &target_alias,
        &baseline_download_ids,
      )
      .await;

    match result {
      Ok(value) => {
        let mut st = self.inner.lock().await;
        st.transfer_in_progress = false;
        let done_message = st
          .notice
          .clone()
          .unwrap_or_else(|| "Transfer complete.".to_string());
        Self::finish_transfer_job_locked(&mut st, "succeeded", &done_message);
        Ok(value)
      }
      Err(message) => {
        {
          let mut st = self.inner.lock().await;
          st.transfer_in_progress = false;
          Self::finish_transfer_job_locked(&mut st, "failed", &message);
          st.notice = Some(message.clone());
        }
        self.emit_snapshot(app).await;
        Err(message)
      }
    }
  }

  /// The Transfer flow itself. The account switch happens only after the
  /// export file has been downloaded and verified, so every failure before
  /// that point leaves the user in the source chat. Failures after the
  /// switch name the saved export file so it can be attached manually.
  async fn transfer_chat_to_account_inner(
    self: &Arc<Self>,
    app: &AppHandle,
    source_label: &str,
    target_id: &str,
    target_alias: &str,
    baseline_download_ids: &HashSet<String>,
  ) -> Result<Value, String> {
    let source_wv = app.get_webview(source_label).ok_or_else(|| {
      "The current account view is unavailable. Open the chat you want to transfer first."
        .to_string()
    })?;

    // Baseline before sending anything: downloadable attachments already in
    // the page and the current user-message counts, so the new export file
    // and the submitted export prompt can be told apart from older content.
    let baseline_scan = Self::eval_json(
      &source_wv,
      &muse_scripts::build_transfer_attachment_js(&[], false),
    )
    .await
    .filter(|v| v.get("ok").and_then(|ok| ok.as_bool()) == Some(true))
    .ok_or_else(|| {
      "Transfer failed: could not scan the current chat for existing downloadable files, so the export request was not sent."
        .to_string()
    })?;
    let baseline_keys: Vec<String> = baseline_scan
      .get("candidates")
      .and_then(|v| v.as_array())
      .map(|arr| {
        arr.iter()
          .filter_map(|c| c.get("key").and_then(|k| k.as_str()).map(String::from))
          .collect()
      })
      .unwrap_or_default();
    let baseline_chat = Self::eval_json(&source_wv, muse_scripts::RELAY_READ_CHAT_JS)
      .await
      .unwrap_or(Value::Null);
    let baseline_chat_ok =
      baseline_chat.get("ok").and_then(|v| v.as_bool()) == Some(true);
    let (baseline_is_generating, _, baseline_marker_count, baseline_total_user) =
      Self::transfer_chat_state(&baseline_chat);
    // Generation only counts as submission evidence when the chat was not
    // already generating a previous reply before the export prompt was sent.
    let prompt_submitted = |is_generating: bool, marker_count: usize, total_user: usize| {
      (is_generating && !baseline_is_generating)
        || marker_count > baseline_marker_count
        || (baseline_chat_ok && total_user > baseline_total_user)
    };

    // Ask Muse in the current chat to create the complete export file.
    self
      .set_transfer_notice(
        app,
        "Transfer: asking Muse to create the complete export file for this chat…".into(),
      )
      .await;
    let inject_js =
      muse_scripts::build_inject_composer_js(TRANSFER_EXPORT_PROMPT, true);
    let mut injected = false;
    let mut last_inject_error = String::new();
    for attempt in 0..5 {
      if attempt > 0 {
        tokio::time::sleep(Duration::from_millis(700)).await;
        // A previous attempt may have submitted even though its result was
        // lost; check for evidence before injecting again so the export
        // prompt is not sent twice.
        if let Some(val) =
          Self::eval_json(&source_wv, muse_scripts::RELAY_READ_CHAT_JS).await
        {
          let (is_generating, _, marker_count, total_user) =
            Self::transfer_chat_state(&val);
          if prompt_submitted(is_generating, marker_count, total_user) {
            injected = true;
            break;
          }
        }
      }
      match Self::eval_json(&source_wv, &inject_js).await {
        Some(res) if res.get("ok").and_then(|v| v.as_bool()) == Some(true) => {
          injected = true;
          break;
        }
        Some(res) => {
          last_inject_error = res
            .get("error")
            .and_then(|v| v.as_str())
            .unwrap_or_default()
            .to_string();
        }
        None => {
          last_inject_error = "the current chat page did not respond".into();
        }
      }
    }
    if !injected {
      let detail = if last_inject_error.is_empty() {
        String::new()
      } else {
        format!(" ({last_inject_error})")
      };
      return Err(format!(
        "Transfer failed: could not send the export request in the current chat{detail}. No account switch was made."
      ));
    }

    // Wait for Muse to finish creating the export file. Require evidence
    // the prompt was submitted, then two consecutive non-generating polls.
    // A pending approval keeps the transfer waiting with a notice instead of
    // failing, so the user can approve it in the current chat.
    self
      .set_transfer_notice(
        app,
        "Transfer: waiting for Muse to finish creating the export file…".into(),
      )
      .await;
    let generation_started = std::time::Instant::now();
    let generation_deadline = generation_started + Duration::from_secs(600);
    let mut evidence_seen = false;
    let mut idle_streak: u32 = 0;
    let mut approval_notice_shown = false;
    let mut submit_nudge_count: u32 = 0;
    let mut last_submit_nudge = generation_started;
    loop {
      if std::time::Instant::now() >= generation_deadline {
        return Err(if evidence_seen {
          "Transfer timed out after 10 minutes waiting for Muse to finish creating the export file. No account switch was made; check the current chat and retry if needed."
            .into()
        } else {
          "Transfer failed: the export request does not appear to have been submitted in the current chat (no new message or generation was detected within 10 minutes). No account switch was made."
            .into()
        });
      }
      tokio::time::sleep(Duration::from_secs(2)).await;
      let Some(val) = Self::eval_json(&source_wv, muse_scripts::RELAY_READ_CHAT_JS).await
      else {
        continue;
      };
      if val.get("ok").and_then(|v| v.as_bool()) != Some(true) {
        continue;
      }
      let (is_generating, has_pending_approval, marker_count, total_user) =
        Self::transfer_chat_state(&val);
      if prompt_submitted(is_generating, marker_count, total_user) {
        evidence_seen = true;
      }
      if has_pending_approval {
        idle_streak = 0;
        if !approval_notice_shown {
          approval_notice_shown = true;
          self
            .set_transfer_notice(
              app,
              "Transfer: Muse is waiting for your approval in the current chat. Approve it there to continue the transfer…"
                .into(),
            )
            .await;
        }
        continue;
      }
      if approval_notice_shown {
        approval_notice_shown = false;
        self
          .set_transfer_notice(
            app,
            "Transfer: waiting for Muse to finish creating the export file…".into(),
          )
          .await;
      }
      if !evidence_seen
        && !is_generating
        && submit_nudge_count < 3
        && generation_started.elapsed() >= Duration::from_secs(20)
        && last_submit_nudge.elapsed() >= Duration::from_secs(20)
      {
        // The prompt may be sitting in the composer because the send button
        // was not ready when the injection auto-submit fired (or a previous
        // reply was still generating); nudge the send button a few times.
        submit_nudge_count += 1;
        last_submit_nudge = std::time::Instant::now();
        let _ = Self::eval_json(
          &source_wv,
          &muse_scripts::build_submit_composer_js(""),
        )
        .await;
        continue;
      }
      if evidence_seen && !is_generating {
        idle_streak += 1;
        if idle_streak >= 2 {
          break;
        }
      } else {
        idle_streak = 0;
      }
    }

    // Find and click the new export attachment in Muse's reply.
    self
      .set_transfer_notice(
        app,
        "Transfer: looking for the export file in Muse's reply…".into(),
      )
      .await;
    let attachment_deadline = std::time::Instant::now() + Duration::from_secs(60);
    let mut clicked_name = String::new();
    loop {
      let download_already_started = {
        let st = self.inner.lock().await;
        st.downloads.iter().any(|d| {
          !baseline_download_ids.contains(&d.id)
            && Self::is_transfer_export_filename(&d.filename)
        })
      };
      if download_already_started {
        break;
      }
      let scan_js = muse_scripts::build_transfer_attachment_js(&baseline_keys, true);
      if let Some(res) = Self::eval_json(&source_wv, &scan_js).await {
        if res.get("clicked").and_then(|v| v.as_bool()) == Some(true) {
          clicked_name = res
            .get("clickedName")
            .and_then(|v| v.as_str())
            .unwrap_or_default()
            .to_string();
          break;
        }
      }
      if std::time::Instant::now() >= attachment_deadline {
        return Err(
          "Transfer failed: Muse finished replying, but no new downloadable export file (muse-chat-transfer-*.zip or .md) was found in the reply within 60 seconds. No account switch was made. Check the current chat: if Muse attached the file, download it manually and attach it in the target account."
            .into(),
        );
      }
      tokio::time::sleep(Duration::from_secs(2)).await;
    }

    // Capture the download through the existing download records.
    self
      .set_transfer_notice(app, "Transfer: downloading the export file…".into())
      .await;
    let download_deadline = std::time::Instant::now() + Duration::from_secs(180);
    let mut last_rescan = std::time::Instant::now();
    let mut rescan_count: u32 = 0;
    let export_record = loop {
      let chosen = {
        let st = self.inner.lock().await;
        let fresh: Vec<DownloadItemRecord> = st
          .downloads
          .iter()
          .filter(|d| !baseline_download_ids.contains(&d.id))
          .cloned()
          .collect();
        Self::pick_transfer_download(&fresh, &clicked_name)
      };
      if let Some(record) = chosen {
        match record.status.as_str() {
          "done" => break record,
          "error" | "canceled" => {
            let detail = record
              .error
              .as_deref()
              .filter(|e| !e.is_empty())
              .map(|e| format!(" ({e})"))
              .unwrap_or_default();
            return Err(format!(
              "Transfer failed: downloading the export file \"{}\" did not complete{detail}. No account switch was made.",
              record.filename
            ));
          }
          _ => {}
        }
      } else if rescan_count < 6
        && last_rescan.elapsed() >= Duration::from_secs(10)
      {
        // The first click may have opened a file preview instead of
        // downloading; scan again for the preview's download control.
        rescan_count += 1;
        last_rescan = std::time::Instant::now();
        let scan_js = muse_scripts::build_transfer_attachment_js(&baseline_keys, true);
        if let Some(res) = Self::eval_json(&source_wv, &scan_js).await {
          if res.get("clicked").and_then(|v| v.as_bool()) == Some(true) {
            let name = res
              .get("clickedName")
              .and_then(|v| v.as_str())
              .unwrap_or_default();
            if !name.is_empty() {
              clicked_name = name.to_string();
            }
          }
        }
      }
      if std::time::Instant::now() >= download_deadline {
        return Err(
          "Transfer timed out after 3 minutes waiting for the export file download to finish. No account switch was made; check Downloads and the current chat, then retry."
            .into(),
        );
      }
      tokio::time::sleep(Duration::from_millis(500)).await;
    };

    let export_path = PathBuf::from(&export_record.path);
    // Record the saved export on the job now, so even a later failure
    // reports its exact path to the phone via relay.transferStatus.
    {
      let mut st = self.inner.lock().await;
      if let Some(job) = st.transfer_job.as_mut() {
        if job.status == "running" {
          job.export_path = Some(export_record.path.clone());
          job.export_filename = Some(export_record.filename.clone());
          job.updated_at_ms = now_ms();
        }
      }
    }
    let export_meta = fs::metadata(&export_path).map_err(|e| {
      format!(
        "Transfer failed: the downloaded export file could not be found at {} ({e}). No account switch was made.",
        export_path.display()
      )
    })?;
    if !export_meta.is_file() || export_meta.len() == 0 {
      return Err(format!(
        "Transfer failed: the downloaded export file at {} is empty. No account switch was made.",
        export_path.display()
      ));
    }
    if export_meta.len() > MAX_UPLOAD_BYTES as u64 {
      return Err(format!(
        "Transfer stopped: the export file is larger than the 20 MB upload limit, so it was not imported and no account switch was made. The file was saved at {}.",
        export_path.display()
      ));
    }
    let export_file_name = export_path
      .file_name()
      .and_then(|n| n.to_str())
      .unwrap_or(&export_record.filename)
      .to_string();

    // Only now switch to the target account and open a new chat there.
    self
      .set_transfer_notice(
        app,
        format!(
          "Transfer: switching to \"{target_alias}\" and importing the export file into a new chat…"
        ),
      )
      .await;
    {
      let mut st = self.inner.lock().await;
      st.active_account_id = Some(target_id.to_string());
      st.store.last_active_account_id = Some(target_id.to_string());
      st.active_section = "accounts".into();
    }
    let target_label = self
      .ensure_account_view(app, target_id, true)
      .await
      .map_err(|e| {
        format!(
          "Transfer failed after downloading the export file: could not open the target account view ({e}). The export file was saved at {}; attach it manually in a new chat in \"{target_alias}\".",
          export_path.display()
        )
      })?;
    self.schedule_layout_watchdog(app);
    let _ = self.persist_and_emit(app).await;
    let target_wv = app.get_webview(&target_label).ok_or_else(|| {
      format!(
        "Transfer failed after downloading the export file: the target account view is unavailable. The export file was saved at {}; attach it manually in a new chat in \"{target_alias}\".",
        export_path.display()
      )
    })?;

    let pre_nav_url = target_wv
      .url()
      .ok()
      .map(|u| u.to_string())
      .unwrap_or_default();
    let pre_nav_is_home = Url::parse(&pre_nav_url)
      .map(|u| u.path().is_empty() || u.path() == "/")
      .unwrap_or(false);
    let mut navigated = false;
    for _ in 0..20 {
      if target_wv.eval("location.href = 'https://muse.ai/';").is_ok() {
        navigated = true;
        break;
      }
      tokio::time::sleep(Duration::from_millis(500)).await;
    }
    if !navigated {
      return Err(format!(
        "Transfer failed: switched to \"{target_alias}\", but a new chat could not be opened there. The export file was saved at {}; attach it manually in a new chat in \"{target_alias}\".",
        export_path.display()
      ));
    }

    // Wait for the new chat page to be ready. The warm-pool ready flag stays
    // set across navigations, so poll the page itself: composer present, not
    // still loading, and (when the target was in an existing chat) the URL
    // actually changed away from that chat.
    let nav_started = std::time::Instant::now();
    let ready_deadline = nav_started + Duration::from_secs(30);
    let mut last_href = String::new();
    loop {
      tokio::time::sleep(Duration::from_millis(500)).await;
      if let Some(val) = Self::eval_json(&target_wv, TRANSFER_PAGE_READY_JS).await {
        last_href = val
          .get("href")
          .and_then(|v| v.as_str())
          .unwrap_or_default()
          .to_string();
        let ready_state = val
          .get("readyState")
          .and_then(|v| v.as_str())
          .unwrap_or_default();
        let has_composer = val
          .get("hasComposer")
          .and_then(|v| v.as_bool())
          .unwrap_or(false);
        let url_changed = pre_nav_is_home || last_href != pre_nav_url;
        if has_composer
          && ready_state != "loading"
          && url_changed
          && last_href.starts_with("https://muse.ai/")
          && nav_started.elapsed() >= Duration::from_millis(1500)
        {
          break;
        }
      }
      if std::time::Instant::now() >= ready_deadline {
        if !pre_nav_is_home && last_href == pre_nav_url {
          return Err(format!(
            "Transfer failed: switched to \"{target_alias}\", but its page did not move to a new chat, so the export file was not attached to the existing chat. The export file was saved at {}; attach it manually in a new chat in \"{target_alias}\".",
            export_path.display()
          ));
        }
        break;
      }
    }

    // Read the export file (respecting the upload cap) and attach it with
    // the import prompt, auto-submitted, in the target new chat.
    let read_path = export_path.clone();
    let read_res: Result<String, String> = tokio::task::spawn_blocking(move || {
      use base64::Engine;
      use std::io::Read;
      let meta = std::fs::metadata(&read_path)
        .map_err(|e| format!("failed to read file information: {e}"))?;
      if !meta.is_file() {
        return Err("the export path is not a regular file".into());
      }
      if meta.len() == 0 {
        return Err("the export file is empty".into());
      }
      if meta.len() > MAX_UPLOAD_BYTES as u64 {
        return Err("the export file exceeds the 20 MB upload limit".into());
      }
      let file = std::fs::File::open(&read_path)
        .map_err(|e| format!("failed to open the export file: {e}"))?;
      let mut buf = Vec::with_capacity((meta.len() as usize).min(MAX_UPLOAD_BYTES));
      file
        .take((MAX_UPLOAD_BYTES + 1) as u64)
        .read_to_end(&mut buf)
        .map_err(|e| format!("failed to read the export file: {e}"))?;
      if buf.is_empty() {
        return Err("the export file is empty".into());
      }
      if buf.len() > MAX_UPLOAD_BYTES {
        return Err("the export file exceeds the 20 MB upload limit".into());
      }
      Ok(base64::engine::general_purpose::STANDARD.encode(&buf))
    })
    .await
    .unwrap_or_else(|_| Err("the background file-read task failed".into()));
    let export_b64 = read_res.map_err(|e| {
      format!(
        "Transfer failed: switched to \"{target_alias}\", but the export file could not be read ({e}). The export file was saved at {}; attach it manually in the new chat and ask Muse to import it and continue.",
        export_path.display()
      )
    })?;

    let export_ext = export_path
      .extension()
      .and_then(|s| s.to_str())
      .unwrap_or_default();
    let export_mime = Self::guess_mime_type(export_ext);
    let upload_js = muse_scripts::build_upload_local_file_js(
      &export_file_name,
      export_mime,
      &export_b64,
      TRANSFER_IMPORT_PROMPT,
      true,
    );
    let mut attached = false;
    let mut last_attach_error = String::new();
    for attempt in 0..6 {
      if attempt > 0 {
        tokio::time::sleep(Duration::from_millis(900)).await;
        // A previous attempt may have attached and submitted even though
        // its result was lost; check for the import message or generation
        // before attaching again so the file is not sent twice.
        if let Some(val) =
          Self::eval_json(&target_wv, muse_scripts::RELAY_READ_CHAT_JS).await
        {
          let (is_generating, _, marker_count, _) = Self::transfer_chat_state(&val);
          if is_generating || marker_count > 0 {
            attached = true;
            break;
          }
        }
      }
      match Self::eval_json(&target_wv, &upload_js).await {
        Some(res) if res.get("ok").and_then(|v| v.as_bool()) == Some(true) => {
          attached = true;
          break;
        }
        Some(res) => {
          last_attach_error = res
            .get("error")
            .and_then(|v| v.as_str())
            .unwrap_or_default()
            .to_string();
          if res
            .get("attachmentRejected")
            .and_then(|v| v.as_bool())
            == Some(true)
          {
            break;
          }
        }
        None => {
          last_attach_error = "the target chat page did not respond".into();
        }
      }
    }
    if !attached {
      let detail = if last_attach_error.is_empty() {
        String::new()
      } else {
        format!(" ({last_attach_error})")
      };
      return Err(format!(
        "Transfer failed: switched to \"{target_alias}\", but the export file could not be attached automatically{detail}. The export file was saved at {}; attach it manually in the new chat and ask Muse to import it and continue.",
        export_path.display()
      ));
    }

    {
      let mut st = self.inner.lock().await;
      st.notice = Some(format!(
        "Transfer complete: imported \"{export_file_name}\" into a new chat in \"{target_alias}\" and asked Muse to continue from where the previous chat left off."
      ));
    }
    Ok(
      serde_json::to_value(self.persist_and_emit(app).await)
        .unwrap_or(Value::Null),
    )
  }

  /// Attach selected library skills to the active chat
  /// ("attachSkillsToActiveChat", arg = array of skill id strings).
  ///
  /// The skills are read (cloned) from the app-level `store.skills`
  /// library, which "importSkillMarkdownFiles" persists; this command
  /// never mutates or re-persists the store, so import/edit/delete/export
  /// behaviour is unchanged. Returns
  /// `{ ok, method: "file" | "content", skillNames: [...] }`.
  async fn attach_skills_to_active_chat(
    self: &Arc<Self>,
    app: &AppHandle,
    arg: &Value,
  ) -> Result<Value, String> {
    let raw_ids = arg.as_array().ok_or(
      "Select at least one skill to attach: expected an array of skill IDs.",
    )?;
    // Dedupe order-preserving, so the prompt lists skills as selected.
    let mut ids: Vec<String> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    for value in raw_ids {
      let id = value
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or("Skill IDs must be non-empty strings.")?;
      if seen.insert(id.to_string()) {
        ids.push(id.to_string());
      }
    }
    if ids.is_empty() {
      return Err("Select at least one skill to attach.".into());
    }
    if ids.len() > MAX_SKILLS_PER_ATTACH {
      return Err(format!(
        "Attach at most {MAX_SKILLS_PER_ATTACH} skills at a time ({} selected).",
        ids.len()
      ));
    }

    // Validate everything and claim the guard in one lock hold; the lock
    // is released before any page work. The guard is set last, so every
    // validation return above/below leaves it unclaimed.
    let (label, skills) = {
      let mut st = self.inner.lock().await;
      if st.attach_skills_in_progress {
        return Err(
          "Skills are already being attached to the current chat. Wait for that to finish first."
            .into(),
        );
      }
      if st.transfer_in_progress {
        return Err(
          "A chat transfer is in progress. Wait for it to finish before attaching skills."
            .into(),
        );
      }
      if let Some(active_id) = st.active_account_id.as_deref() {
        if st.network_active_accounts.contains(active_id) {
          return Err(
            "A Muse Network task is running in this account's project chat. Wait for it to finish before attaching skills."
              .into(),
          );
        }
      }
      let active_id = st.active_account_id.clone().ok_or_else(|| {
        "No Muse account is currently selected. Open the chat you want to attach skills to first."
          .to_string()
      })?;
      if !st.store.accounts.iter().any(|a| a.id == active_id) {
        return Err(
          "The selected account no longer exists. Open a chat and try again.".into(),
        );
      }
      let label = st
        .warm_pool
        .get(&active_id)
        .map(|e| e.webview_label.clone())
        .ok_or_else(|| {
          "The current account view is not open. Open the chat you want to attach skills to first."
            .to_string()
        })?;
      let mut skills: Vec<SkillRecord> = Vec::new();
      for id in &ids {
        match st.store.skills.iter().find(|s| &s.id == id) {
          Some(sk) => skills.push(sk.clone()),
          None => {
            return Err(format!(
              "Skill not found: {id}. Refresh Skills & Plugins and try again."
            ));
          }
        }
      }
      let disabled_names: Vec<String> = skills
        .iter()
        .filter(|sk| !sk.enabled)
        .map(|sk| sk.name.clone())
        .collect();
      if !disabled_names.is_empty() {
        return Err(format!(
          "Skill(s) {} are disabled in the library. Enable them in Skills & Plugins first, then attach again.",
          disabled_names.join(", ")
        ));
      }
      st.attach_skills_in_progress = true;
      (label, skills)
    };

    let result = self.attach_skills_inner(app, &label, &skills).await;

    match result {
      Ok(value) => {
        let mut st = self.inner.lock().await;
        st.attach_skills_in_progress = false;
        Ok(value)
      }
      Err(message) => {
        {
          let mut st = self.inner.lock().await;
          st.attach_skills_in_progress = false;
          st.notice = Some(message.clone());
        }
        self.emit_snapshot(app).await;
        Err(message)
      }
    }
  }

  /// Owns the temp directory for the skill files and always removes it,
  /// whether the attach succeeds, falls back, or fails.
  async fn attach_skills_inner(
    self: &Arc<Self>,
    app: &AppHandle,
    label: &str,
    skills: &[SkillRecord],
  ) -> Result<Value, String> {
    let wv = app.get_webview(label).ok_or_else(|| {
      "The current account view is unavailable. Open the chat you want to attach skills to first."
        .to_string()
    })?;
    let temp_dir = std::env::temp_dir().join(format!(
      "muse-manager-skills-{}",
      uuid::Uuid::new_v4()
    ));
    let result = self
      .attach_skills_flow(app, &wv, &temp_dir, skills)
      .await;
    let _ = fs::remove_dir_all(&temp_dir);
    result
  }

  /// Count user messages already carrying the skills marker, so an
  /// ambiguous (lost-result) final attach can be told apart from an
  /// earlier skills attach in the same chat.
  async fn skills_marker_count(wv: &tauri::Webview) -> usize {
    let Some(val) = Self::eval_json(wv, muse_scripts::RELAY_READ_CHAT_JS).await else {
      return 0;
    };
    val
      .get("messages")
      .and_then(|m| m.as_array())
      .map(|messages| {
        messages
          .iter()
          .filter(|m| {
            m.get("role").and_then(|r| r.as_str()) == Some("user")
              && m.get("content")
                .or_else(|| m.get("text"))
                .and_then(|t| t.as_str())
                .map(|t| t.contains("[Muse Manager Skills]"))
                .unwrap_or(false)
          })
          .count()
      })
      .unwrap_or(0)
  }

  async fn attach_skills_flow(
    self: &Arc<Self>,
    app: &AppHandle,
    wv: &tauri::Webview,
    temp_dir: &PathBuf,
    skills: &[SkillRecord],
  ) -> Result<Value, String> {
    use base64::Engine;
    let names: Vec<String> = skills.iter().map(|s| s.name.clone()).collect();
    let joined_names = names
      .iter()
      .map(|n| format!("\"{}\"", n.replace('"', "'")))
      .collect::<Vec<_>>()
      .join(", ");
    let training_prompt = format!(
      "[Muse Manager Skills] I have attached the following skill file(s): {joined_names}. Read and learn each attached skill, then follow its instructions for my upcoming task and keep applying them until I tell you otherwise. Briefly confirm which skill(s) you understood and how you will apply them, then wait for my task (or continue the current task applying them)."
    );

    // Baseline before sending anything (see skills_marker_count).
    let baseline_markers = Self::skills_marker_count(wv).await;

    // Write one "<slug>-SKILL.md" temp file per skill, using the same
    // serializer as "exportSkillMarkdown", and read it back as base64
    // for the upload injection. Any failure here is a file-attach
    // failure and falls through to the content fallback below.
    let prepared: Result<Vec<(String, String)>, String> = (|| {
      fs::create_dir_all(temp_dir)
        .map_err(|e| format!("could not create a temporary folder ({e})"))?;
      let mut used_names: HashSet<String> = HashSet::new();
      let mut files: Vec<(String, String)> = Vec::new();
      for sk in skills {
        let raw_slug = if sk.slug.trim().is_empty() {
          sk.name.as_str()
        } else {
          sk.slug.as_str()
        };
        // Re-slugify so a hand-edited store can never smuggle a path
        // separator into the temp file name; cap the length for Windows.
        let slug: String = slugify_skill_name(raw_slug)
          .chars()
          .take(80)
          .collect::<String>()
          .trim_matches('-')
          .to_string();
        let slug = if slug.is_empty() { "skill".to_string() } else { slug };
        let mut file_name = format!("{slug}-SKILL.md");
        let mut suffix = 2usize;
        while !used_names.insert(file_name.clone()) {
          file_name = format!("{slug}-{suffix}-SKILL.md");
          suffix += 1;
        }
        let markdown = serialize_skill_markdown(sk);
        if markdown.len() > MAX_UPLOAD_BYTES {
          return Err(format!(
            "skill \"{}\" is larger than the 20 MB upload limit",
            sk.name
          ));
        }
        let path = temp_dir.join(&file_name);
        fs::write(&path, &markdown)
          .map_err(|e| format!("could not write {file_name} ({e})"))?;
        let bytes = fs::read(&path)
          .map_err(|e| format!("could not read {file_name} back ({e})"))?;
        files.push((
          file_name,
          base64::engine::general_purpose::STANDARD.encode(&bytes),
        ));
      }
      Ok(files)
    })();

    // Attach sequentially: earlier files with an empty prompt and no
    // auto-submit, the last file with the training prompt auto-submitted,
    // so all skills land in one message.
    let mut file_error: Option<String> = None;
    let mut ambiguous_submit = false;
    match prepared {
      Err(e) => file_error = Some(e),
      Ok(files) => {
        let last_idx = files.len().saturating_sub(1);
        for (idx, (file_name, b64)) in files.iter().enumerate() {
          let is_last = idx == last_idx;
          let js = muse_scripts::build_upload_local_file_js(
            file_name,
            "text/markdown",
            b64,
            if is_last { training_prompt.as_str() } else { "" },
            is_last,
          );
          match Self::eval_json(wv, &js).await {
            Some(res) if res.get("ok").and_then(|v| v.as_bool()) == Some(true) => {
              if is_last
                && (res.get("promptInjected").and_then(|v| v.as_bool()) != Some(true)
                  || res.get("submitScheduled").and_then(|v| v.as_bool()) != Some(true))
              {
                file_error = Some(
                  "the training prompt could not be placed in the composer".into(),
                );
                break;
              }
            }
            Some(res) => {
              let detail = res
                .get("error")
                .and_then(|v| v.as_str())
                .unwrap_or("unknown error")
                .to_string();
              // An explicit rejection (or any explicit failure) stops the
              // file path at once; retrying would not change the outcome.
              file_error = Some(if res
                .get("attachmentRejected")
                .and_then(|v| v.as_bool())
                == Some(true)
              {
                format!("{file_name} was rejected by Muse ({detail})")
              } else {
                format!("attaching {file_name} failed ({detail})")
              });
              break;
            }
            None => {
              // No answer from the page. Only the last file can have
              // submitted, so only that case is ambiguous.
              ambiguous_submit = is_last;
              file_error = Some(format!(
                "the chat page did not respond while attaching {file_name}"
              ));
              break;
            }
          }
          if !is_last {
            // Let the page register the attachment before the next file.
            tokio::time::sleep(Duration::from_millis(600)).await;
          }
        }
      }
    }

    if file_error.is_none() {
      // The upload script schedules the send ~700 ms out; wait for it so
      // success means the message was actually submitted.
      tokio::time::sleep(Duration::from_millis(900)).await;
      {
        let mut st = self.inner.lock().await;
        st.notice = Some(format!(
          "Attached skill(s) {joined_names} to the current chat as file(s) and asked Muse to learn them."
        ));
      }
      self.emit_snapshot(app).await;
      return Ok(json!({ "ok": true, "method": "file", "skillNames": names }));
    }
    let file_error = file_error.unwrap_or_else(|| "unknown error".into());

    if ambiguous_submit {
      // The final attach may have submitted even though its result was
      // lost. If the training message is now in the chat, treat it as a
      // file success instead of sending the content fallback as well.
      tokio::time::sleep(Duration::from_millis(900)).await;
      if Self::skills_marker_count(wv).await > baseline_markers {
        {
          let mut st = self.inner.lock().await;
          st.notice = Some(format!(
            "Attached skill(s) {joined_names} to the current chat as file(s) and asked Muse to learn them."
          ));
        }
        self.emit_snapshot(app).await;
        return Ok(json!({ "ok": true, "method": "file", "skillNames": names }));
      }
    }

    // Content fallback: send the full skill text in the message itself.
    // Partial-attach duplication note: files attached before the failure
    // are still sitting unsubmitted in the composer (only the last file
    // auto-submits), and the composer injection appends to any text
    // already there, so those files ride along with this content message
    // and the skill text may arrive twice (file + inline). That is
    // harmless duplication, never loss; there is no reliable way to
    // remove a composer attachment from here.
    let mut content_prompt = format!(
      "[Muse Manager Skills] Learn the following skill(s): {joined_names}. The full skill content is included below because file attachment was not available. Read and learn each attached skill, then follow its instructions for my upcoming task and keep applying them until I tell you otherwise. Briefly confirm which skill(s) you understood and how you will apply them, then wait for my task (or continue the current task applying them)."
    );
    for sk in skills {
      content_prompt.push_str(&format!(
        "\n\n---\n\n## Skill: {}\n\n{}",
        sk.name,
        serialize_skill_markdown(sk).trim_end()
      ));
    }
    content_prompt.push('\n');
    let inject_js = muse_scripts::build_inject_composer_js(&content_prompt, true);
    match Self::eval_json(wv, &inject_js).await {
      Some(res) if res.get("ok").and_then(|v| v.as_bool()) == Some(true) => {
        {
          let mut st = self.inner.lock().await;
          st.notice = Some(format!(
            "Sent skill(s) {joined_names} to the current chat as message content because file attachment was not available ({file_error})."
          ));
        }
        self.emit_snapshot(app).await;
        Ok(json!({ "ok": true, "method": "content", "skillNames": names }))
      }
      Some(res) => {
        let detail = res
          .get("error")
          .and_then(|v| v.as_str())
          .unwrap_or("unknown error");
        Err(format!(
          "Could not attach skill(s) {joined_names}: file attachment failed ({file_error}) and sending the skill content also failed ({detail}). Open the chat, check the composer, and try again."
        ))
      }
      None => Err(format!(
        "Could not attach skill(s) {joined_names}: file attachment failed ({file_error}) and the chat page did not respond to the content fallback, so it is unclear whether the skills were sent. Check the current chat before retrying to avoid sending them twice."
      )),
    }
  }

  async fn active_muse_webview(&self, app: &AppHandle) -> Option<tauri::Webview> {
    let label = {
      let st = self.inner.lock().await;
      let id = st.active_account_id.as_ref()?;
      st.warm_pool.get(id)?.webview_label.clone()
    };
    app.get_webview(&label)
  }

  async fn inject_cookies_native(&self, app: &AppHandle, account_id: &str, cookies: &[CookieSpec]) -> usize {
    let label = {
      let st = self.inner.lock().await;
      match st.warm_pool.get(account_id) {
        Some(e) => e.webview_label.clone(),
        None => return 0,
      }
    };
    let Some(wv) = app.get_webview(&label) else {
      return 0;
    };
    let allowed: Vec<CookieSpec> = cookies
      .iter()
      .filter(|c| !c.name.trim().is_empty() && is_muse_allowed_cookie_domain(&c.domain))
      .cloned()
      .collect();
    if allowed.is_empty() {
      return 0;
    }

    let wv_native = wv.clone();
    let (injected_count, fallback_js) = tokio::task::spawn_blocking(move || {
      let mut ok_count = 0usize;
      let mut js_fallback = String::new();
      for c in allowed {
        let mut ck = WebCookie::new(c.name.clone(), c.value.clone());
        let dom = c.domain.trim();
        ck.set_domain(if dom.is_empty() { "muse.ai".to_string() } else { dom.to_string() });
        let path = c.path.trim();
        ck.set_path(if path.is_empty() { "/".to_string() } else { path.to_string() });
        let mut secure = c.secure;
        if let Some(ss) = c.same_site.as_deref() {
          match ss.trim().to_ascii_lowercase().as_str() {
            "strict" => ck.set_same_site(Some(SameSite::Strict)),
            "lax" => ck.set_same_site(Some(SameSite::Lax)),
            "none" | "no_restriction" => {
              ck.set_same_site(Some(SameSite::None));
              secure = true;
            }
            _ => {}
          }
        }
        ck.set_secure(secure);
        ck.set_http_only(c.http_only);
        if let Some(exp) = c.expiration_date {
          if exp.is_finite() && exp > 0.0 {
            let secs = if exp > 10_000_000_000.0 { (exp / 1000.0) as i64 } else { exp as i64 };
            if let Ok(dt) = OffsetDateTime::from_unix_timestamp(secs) {
              ck.set_expires(Expiration::DateTime(dt));
            }
          }
        }
        if wv_native.set_cookie(ck).is_ok() {
          ok_count += 1;
        } else if !c.http_only {
          let mut line = format!("{}={}; path={}", c.name, c.value, if path.is_empty() { "/" } else { path });
          if !dom.is_empty() {
            line.push_str(&format!("; domain={dom}"));
          }
          if secure {
            line.push_str("; secure");
          }
          if let Ok(js_str) = serde_json::to_string(&line) {
            js_fallback.push_str(&format!("try{{document.cookie={js_str};}}catch(_){{}}"));
          }
        }
      }
      (ok_count, js_fallback)
    })
    .await
    .unwrap_or((0, String::new()));

    if !fallback_js.is_empty() {
      let _ = wv.eval(&format!("(() => {{{fallback_js}}})();"));
    }
    if injected_count > 0 {
      let on_muse = wv
        .url()
        .ok()
        .and_then(|u| u.host_str().map(|h| h.eq_ignore_ascii_case("muse.ai") || h.to_ascii_lowercase().ends_with(".muse.ai")))
        .unwrap_or(false);
      if on_muse {
        let _ = wv.eval("location.reload();");
      } else {
        let _ = wv.navigate(Url::parse("https://muse.ai/").unwrap());
      }
    }
    injected_count
  }

  async fn export_cookies_native(&self, app: &AppHandle, account_id: &str) -> Vec<CookieSpec> {
    let label = {
      let st = self.inner.lock().await;
      match st.warm_pool.get(account_id) {
        Some(e) => e.webview_label.clone(),
        None => return vec![],
      }
    };
    let Some(wv) = app.get_webview(&label) else {
      return vec![];
    };
    let wv_native = wv.clone();
    let native_specs: Vec<CookieSpec> = tokio::task::spawn_blocking(move || {
      let Ok(list) = wv_native.cookies() else {
        return vec![];
      };
      let mut out = Vec::new();
      for c in list {
        let domain = c.domain().unwrap_or("muse.ai").to_string();
        if !is_muse_allowed_cookie_domain(&domain) {
          continue;
        }
        let exp_secs = c.expires_datetime().map(|dt| dt.unix_timestamp() as f64);
        let same_site = c.same_site().map(|s| match s {
          SameSite::Strict => "strict".to_string(),
          SameSite::Lax => "lax".to_string(),
          SameSite::None => "none".to_string(),
        });
        out.push(CookieSpec {
          name: c.name().to_string(),
          value: c.value().to_string(),
          domain: domain.clone(),
          path: c.path().unwrap_or("/").to_string(),
          secure: c.secure().unwrap_or(false),
          http_only: c.http_only().unwrap_or(false),
          same_site,
          expiration_date: exp_secs,
          host_only: Some(!domain.starts_with('.')),
          session: Some(exp_secs.is_none()),
        });
      }
      out
    })
    .await
    .unwrap_or_default();

    if !native_specs.is_empty() {
      return native_specs;
    }
    if let Some(val) = Self::eval_json(&wv, "JSON.stringify(document.cookie || '')").await {
      if let Some(raw) = val.as_str() {
        if let Ok(parsed) = parse_cookie_input(raw) {
          return parsed;
        }
      }
    }
    vec![]
  }

  fn pick_best_quota_locked(&self, st: &InnerState, excluding: Option<&str>) -> Option<String> {
    let mut cands: Vec<(MuseAccountRecord, AccountQuotaEval)> = st
      .store
      .accounts
      .iter()
      .filter(|a| {
        Some(a.id.as_str()) != excluding
          && a.auth_state != "logged_out"
          && !st.account_errors.contains_key(&a.id)
      })
      .map(|a| (a.clone(), evaluate_account_quota(a)))
      .collect();
    cands.sort_by_key(|(_, e)| (e.tier, e.effective_used_percent));
    cands.first().map(|(a, _)| a.id.clone())
  }

  async fn build_backup_payload(self: &Arc<Self>, app: &AppHandle) -> BackupPayload {
    let accounts = {
      let st = self.inner.lock().await;
      st.store.accounts.clone()
    };
    let mut account_cookies: HashMap<String, Vec<CookieSpec>> = HashMap::new();
    for acc in &accounts {
      let already_warm = {
        let st = self.inner.lock().await;
        st.warm_pool.contains_key(&acc.id)
      };
      if !already_warm {
        let _ = self.ensure_account_view(app, &acc.id, false).await;
      }
      let specs = self.export_cookies_native(app, &acc.id).await;
      if !specs.is_empty() {
        account_cookies.insert(acc.id.clone(), specs);
      }
    }
    let st = self.inner.lock().await;
    BackupPayload {
      version: 1,
      exported_at_ms: now_ms(),
      accounts: st.store.accounts.clone(),
      account_cookies,
      group_chats: st.store.group_chats.clone(),
      external_agents: st.store.external_agents.clone(),
      muse_code_providers: st.store.muse_code_providers.clone(),
      quick_prompts: st.store.quick_prompts.clone(),
      skills: st.store.skills.clone(),
      plugins: st.store.plugins.clone(),
      site_adapter_overrides: st.store.site_adapter_overrides.clone(),
    }
  }

  async fn merge_backup_payload(self: &Arc<Self>, app: &AppHandle, payload: BackupPayload) -> SyncImportSummary {
    let mut s = SyncImportSummary {
      added_accounts: 0,
      updated_accounts: 0,
      imported_cookie_accounts: 0,
      merged_groups: 0,
      merged_external_agents: 0,
      merged_skills: 0,
      merged_plugins: 0,
    };
    let remapped_ids = {
      let mut st = self.inner.lock().await;
      let mut remapped_ids: HashMap<String, String> = HashMap::new();
      for mut acc in payload.accounts {
        if !is_safe_account_id(&acc.id) {
          let old_id = acc.id.clone();
          let new_id = uuid::Uuid::new_v4().to_string();
          remapped_ids.insert(old_id, new_id.clone());
          acc.id = new_id;
        }
        if let Some(ex) = st.store.accounts.iter_mut().find(|a| a.id == acc.id) {
          if ex.email.is_none() { ex.email = acc.email; }
          if ex.proxy_url.is_none() { ex.proxy_url = acc.proxy_url; }
          if ex.timezone.is_none() { ex.timezone = acc.timezone; }
          s.updated_accounts += 1;
        } else {
          st.store.accounts.push(acc);
          s.added_accounts += 1;
        }
      }
      for e in payload.external_agents {
        if !st.store.external_agents.iter().any(|x| x.id == e.id) {
          st.store.external_agents.push(e);
          s.merged_external_agents += 1;
        }
      }
      for mp in payload.muse_code_providers {
        if !st.store.muse_code_providers.iter().any(|x| x.id == mp.id) {
          st.store.muse_code_providers.push(mp);
        }
      }
      for qp in payload.quick_prompts {
        if !st.store.quick_prompts.iter().any(|x| x.id == qp.id) {
          st.store.quick_prompts.push(qp);
        }
      }
      for mut g in payload.group_chats {
        remap_group_chat_account_ids(&mut g, &remapped_ids);
        if !st.store.group_chats.iter().any(|x| x.id == g.id) {
          st.store.group_chats.push(g);
          s.merged_groups += 1;
        }
      }
      for sk in payload.skills {
        if !st.store.skills.iter().any(|x| x.slug == sk.slug) {
          st.store.skills.push(sk);
          s.merged_skills += 1;
        }
      }
      for pl in payload.plugins {
        if !pl.builtin && !st.store.plugins.iter().any(|x| x.id == pl.id) {
          st.store.plugins.push(pl);
          s.merged_plugins += 1;
        }
      }
      st.store.plugins = ensure_builtin_plugins(st.store.plugins.clone());
      st.store.skills = migrate_legacy_default_skills(st.store.skills.clone());
      st.store.quick_prompts = migrate_legacy_quick_prompts(st.store.quick_prompts.clone());
      if st.active_account_id.is_none() {
        st.active_account_id = st.store.accounts.first().map(|a| a.id.clone());
      }
      remapped_ids
    };
    let active_id = self.inner.lock().await.active_account_id.clone();
    for (raw_acc_id, cookies) in payload.account_cookies {
      if cookies.is_empty() {
        continue;
      }
      let acc_id = remapped_ids.get(&raw_acc_id).cloned().unwrap_or(raw_acc_id);
      if !is_safe_account_id(&acc_id) {
        continue;
      }
      let exists = {
        let st = self.inner.lock().await;
        st.store.accounts.iter().any(|a| a.id == acc_id)
      };
      if !exists {
        continue;
      }
      let is_fg = active_id.as_deref() == Some(acc_id.as_str());
      if self.ensure_account_view(app, &acc_id, is_fg).await.is_ok() {
        if self.inject_cookies_native(app, &acc_id, &cookies).await > 0 {
          s.imported_cookie_accounts += 1;
        }
      }
    }
    self.sync_plugins_to_all(app).await;
    s
  }

  // ---- Group Chat Engine ----
  fn eligible_members_locked(st: &InnerState, group: &GroupChatRecord) -> Vec<EligibleMember> {
    let mut out = Vec::new();
    for m in &group.members {
      if m.kind == "muse" {
        if let Some(acc) = st.store.accounts.iter().find(|a| a.id == m.id) {
          if acc.auth_state != "logged_out" && !st.account_errors.contains_key(&acc.id) {
            out.push(EligibleMember {
              key: m.clone(),
              alias: acc.alias.clone(),
            });
          }
        }
      } else if let Some(ext) = st.store.external_agents.iter().find(|e| e.id == m.id) {
        out.push(EligibleMember {
          key: m.clone(),
          alias: ext.name.clone(),
        });
      }
    }
    out
  }

  fn pick_auto_channel_locked(
    st: &InnerState,
    group: &GroupChatRecord,
    channel: &str,
    eligible: &[EligibleMember],
    excluded: &[MemberKey],
  ) -> Result<EligibleMember, String> {
    let now = now_ms();
    let mut usable: Vec<(EligibleMember, bool, bool, AccountQuotaEval, i64)> = Vec::new();
    for m in eligible.iter().filter(|m| m.key.kind == channel && !excluded.contains(&m.key)) {
      let ev = if m.key.kind == "muse" {
        let Some(acc) = st.store.accounts.iter().find(|a| a.id == m.key.id) else { continue };
        evaluate_account_quota(acc)
      } else {
        AccountQuotaEval { depleted: false, sticky_ok: true, tier: 3, effective_used_percent: 50 }
      };
      if ev.depleted { continue; }
      let k = m.key.key_id();
      let in_cd = st.cooldown_until_ms.get(&k).copied().unwrap_or(0) > now
        || (m.key.kind == "muse" && st.video_cooldown_until_ms.get(&m.key.id).copied().unwrap_or(0) > now);
      usable.push((
        m.clone(),
        in_cd,
        st.busy_members.contains(&k),
        ev,
        st.last_assigned_ms.get(&k).copied().unwrap_or(0),
      ));
    }
    if usable.is_empty() {
      return Err(format!("No available members in channel \"{channel}\""));
    }
    let sticky_k = format!("{}:{channel}", group.id);
    if let Some(sk) = st.sticky_channel_account.get(&sticky_k) {
      if let Some(hit) = usable.iter().find(|u| &u.0.key == sk && !u.1 && !u.2 && u.3.sticky_ok) {
        return Ok(hit.0.clone());
      }
    }
    usable.sort_by_key(|u| (u.1, u.2, u.3.tier, u.3.effective_used_percent, u.4));
    Ok(usable[0].0.clone())
  }

  fn validate_group_attachments(raw: Vec<GroupChatAttachment>) -> Vec<GroupChatAttachment> {
    let mut out = Vec::new();
    for item in raw.into_iter().take(4) {
      if !is_valid_group_image_data_url(&item.data_url) {
        continue;
      }
      let mime_lc = item.mime_type.trim().to_ascii_lowercase();
      let safe_mime = match mime_lc.as_str() {
        "image/png" | "image/jpeg" | "image/jpg" | "image/webp" | "image/gif" => mime_lc,
        _ => "image/png".to_string(),
      };
      let safe_name: String = item.name.trim().chars().take(80).collect();
      let safe_id: String = if item.id.trim().is_empty() {
        uuid::Uuid::new_v4().to_string()
      } else {
        item.id.trim().chars().take(64).collect()
      };
      out.push(GroupChatAttachment {
        id: safe_id,
        name: if safe_name.is_empty() {
          format!("image-{}.png", out.len() + 1)
        } else {
          safe_name
        },
        mime_type: safe_mime,
        data_url: item.data_url.trim().to_string(),
        size_bytes: item.size_bytes,
      });
    }
    out
  }

  fn effective_group_prompt(
    content: &str,
    quote: Option<&GroupQuoteRef>,
    has_attachments: bool,
  ) -> String {
    let base = content.trim();
    let text = if base.is_empty() && has_attachments {
      "Please view and analyze the attached image."
    } else {
      base
    };
    if let Some(q) = quote {
      let snip: String = q.snippet.trim().chars().take(320).collect();
      if !snip.is_empty() {
        let who = q.sender_name.trim();
        let label = if who.is_empty() { "History message" } else { who };
        return format!("[Quoting \"{label}\"]\n{snip}\n\n{text}");
      }
    }
    text.to_string()
  }

  fn get_group_cancel_token_locked(
    st: &mut InnerState,
    group_id: &str,
  ) -> (u64, Arc<AtomicBool>, Arc<Notify>) {
    let gen = *st.group_run_gen.entry(group_id.to_string()).or_insert(0);
    let (flag, notify) = st
      .group_cancel_flags
      .entry(group_id.to_string())
      .or_insert_with(|| (Arc::new(AtomicBool::new(false)), Arc::new(Notify::new())))
      .clone();
    (gen, flag, notify)
  }

  fn retain_group_members_locked(app: &AppHandle, st: &mut InnerState, keys: &[String]) {
    if keys.is_empty() {
      return;
    }
    for k in keys {
      *st.in_flight_group_counts.entry(k.clone()).or_insert(0) += 1;
      st.busy_members.insert(k.clone());
    }
    Self::apply_layout_locked(app, st);
  }

  fn release_group_members_locked(app: &AppHandle, st: &mut InnerState, keys: &[String]) {
    for k in keys {
      if let Some(c) = st.in_flight_group_counts.get_mut(k) {
        *c = c.saturating_sub(1);
        if *c == 0 {
          st.in_flight_group_counts.remove(k);
          st.busy_members.remove(k);
        }
      }
    }
    Self::apply_layout_locked(app, st);
  }

  fn cancel_group_tasks_locked(
    st: &mut InnerState,
    group_id: &str,
  ) -> Vec<(String, Vec<SiteAdapterConfig>)> {
    let next_gen = st.group_run_gen.entry(group_id.to_string()).or_insert(0);
    *next_gen = next_gen.wrapping_add(1);
    if let Some((old_flag, old_notify)) = st.group_cancel_flags.insert(
      group_id.to_string(),
      (Arc::new(AtomicBool::new(false)), Arc::new(Notify::new())),
    ) {
      old_flag.store(true, Ordering::SeqCst);
      old_notify.notify_waiters();
    }
    let overrides = st.store.site_adapter_overrides.clone();
    let mut stop_labels = Vec::new();
    if let Some(g) = st.store.group_chats.iter().find(|g| g.id == group_id) {
      let mut seen = HashSet::new();
      for m in &g.messages {
        if m.role == "assistant"
          && matches!(m.status.as_str(), "sending" | "streaming")
        {
          if let Some(sender) = &m.sender {
            if sender.kind == "muse" && seen.insert(sender.id.clone()) {
              if let Some(entry) = st.warm_pool.get(&sender.id) {
                stop_labels.push((entry.webview_label.clone(), overrides.clone()));
              }
            }
          }
        }
      }
    }
    stop_labels
  }

  fn dispatch_stop_to_webviews(app: &AppHandle, targets: Vec<(String, Vec<SiteAdapterConfig>)>) {
    for (label, overrides) in targets {
      if let Some(wv) = app.get_webview(&label) {
        let host = wv
          .url()
          .ok()
          .and_then(|u| u.host_str().map(String::from))
          .unwrap_or_else(|| "muse.ai".into());
        let adapter = resolve_adapter_for_host(&overrides, &host);
        let js = muse_scripts::build_stop_group_webview_js(&adapter);
        let _ = wv.eval(&js);
      }
    }
  }

  async fn is_group_run_cancelled(&self, group_id: &str, expected_gen: u64, cancel: &Arc<AtomicBool>) -> bool {
    if cancel.load(Ordering::SeqCst) {
      return true;
    }
    let st = self.inner.lock().await;
    st.group_run_gen.get(group_id).copied().unwrap_or(0) != expected_gen
  }

  async fn is_message_turn_cancelled(
    &self,
    group_id: &str,
    msg_id: &str,
    expected_gen: u64,
    expected_msg_gen: u64,
    cancel: &Arc<AtomicBool>,
  ) -> bool {
    if cancel.load(Ordering::SeqCst) {
      return true;
    }
    let st = self.inner.lock().await;
    st.group_run_gen.get(group_id).copied().unwrap_or(0) != expected_gen
      || st.message_turn_gen.get(msg_id).copied().unwrap_or(0) != expected_msg_gen
  }

  async fn stop_group_generation(
    self: &Arc<Self>,
    app: &AppHandle,
    group_id: &str,
  ) -> ManagerSnapshot {
    let stop_targets = {
      let mut st = self.inner.lock().await;
      let targets = Self::cancel_group_tasks_locked(&mut st, group_id);
      if let Some(g) = st.store.group_chats.iter_mut().find(|g| g.id == group_id) {
        for m in &mut g.messages {
          if m.role == "assistant"
            && matches!(m.status.as_str(), "queued" | "sending" | "streaming")
          {
            m.status = "stopped".into();
            m.error = None;
          }
        }
      }
      st.notice = Some("Stopped this round of group chat generation".into());
      targets
    };
    Self::dispatch_stop_to_webviews(app, stop_targets);
    self.persist_and_emit(app).await
  }

  async fn save_group_share_image(
    &self,
    app: &AppHandle,
    data_url: &str,
    suggested_name: &str,
  ) -> Result<Value, String> {
    use base64::Engine;
    let trimmed = data_url.trim();
    let lower_prefix = trimmed.get(..22).unwrap_or("").to_ascii_lowercase();
    if lower_prefix != "data:image/png;base64," {
      return Err("Only PNG images can be saved".into());
    }
    let b64 = &trimmed[22..];
    if b64.len() > 34_000_000 {
      return Err("Image data exceeds the size limit".into());
    }
    let png_bytes = base64::engine::general_purpose::STANDARD
      .decode(b64)
      .map_err(|_| "Invalid image Base64 data".to_string())?;
    if png_bytes.len() < 8 || !png_bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
      return Err("Image data is invalid or not a valid PNG file".into());
    }
    let clean_raw: String = suggested_name
      .chars()
      .map(|c| {
        if c.is_alphanumeric() || c == '-' || c == '_' || c == '.' {
          c
        } else {
          '-'
        }
      })
      .collect();
    let mut clean_name = clean_raw
      .trim_matches(|c| c == '.' || c == '-')
      .chars()
      .take(80)
      .collect::<String>();
    while clean_name.contains("..") {
      clean_name = clean_name.replace("..", ".");
    }
    let stem_upper = clean_name
      .strip_suffix(".png")
      .or_else(|| clean_name.strip_suffix(".PNG"))
      .unwrap_or(&clean_name)
      .to_ascii_uppercase();
    let is_win_reserved = matches!(
      stem_upper.as_str(),
      "CON" | "PRN" | "AUX" | "NUL"
        | "COM1" | "COM2" | "COM3" | "COM4" | "COM5" | "COM6" | "COM7" | "COM8" | "COM9"
        | "LPT1" | "LPT2" | "LPT3" | "LPT4" | "LPT5" | "LPT6" | "LPT7" | "LPT8" | "LPT9"
    );
    let file_name = if clean_name.is_empty() || is_win_reserved {
      "muse-group-share.png".to_string()
    } else if clean_name.to_ascii_lowercase().ends_with(".png") {
      clean_name
    } else {
      format!("{clean_name}.png")
    };
    let saved: Option<PathBuf> = tokio::task::spawn_blocking(move || -> Result<Option<PathBuf>, String> {
      let path = rfd::FileDialog::new()
        .add_filter("PNG Image", &["png"])
        .set_file_name(&file_name)
        .save_file();
      if let Some(p) = path {
        fs::write(&p, &png_bytes).map_err(|e| format!("Failed to save the image: {e}"))?;
        Ok(Some(p))
      } else {
        Ok(None)
      }
    })
    .await
    .map_err(|e| format!("Failed to open the save dialog: {e}"))??;
    if let Some(path) = saved {
      let fname = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("muse-group-share.png")
        .to_string();
      {
        self.inner.lock().await.notice = Some(format!("Long image saved to {fname}"));
      }
      self.emit_snapshot(app).await;
      Ok(json!({ "savedPath": path.to_string_lossy().to_string() }))
    } else {
      Ok(json!({ "canceled": true }))
    }
  }

  async fn save_group_markdown(
    &self,
    app: &AppHandle,
    content: &str,
    suggested_name: &str,
  ) -> Result<Value, String> {
    let clean_raw: String = suggested_name
      .chars()
      .map(|c| {
        if c.is_alphanumeric() || c == '-' || c == '_' || c == '.' {
          c
        } else {
          '-'
        }
      })
      .collect();
    let mut clean_name = clean_raw
      .trim_matches(|c| c == '.' || c == '-')
      .chars()
      .take(80)
      .collect::<String>();
    while clean_name.contains("..") {
      clean_name = clean_name.replace("..", ".");
    }
    let stem_upper = clean_name
      .strip_suffix(".md")
      .or_else(|| clean_name.strip_suffix(".MD"))
      .unwrap_or(&clean_name)
      .to_ascii_uppercase();
    let is_win_reserved = matches!(
      stem_upper.as_str(),
      "CON" | "PRN" | "AUX" | "NUL"
        | "COM1" | "COM2" | "COM3" | "COM4" | "COM5" | "COM6" | "COM7" | "COM8" | "COM9"
        | "LPT1" | "LPT2" | "LPT3" | "LPT4" | "LPT5" | "LPT6" | "LPT7" | "LPT8" | "LPT9"
    );
    let file_name = if clean_name.is_empty() || is_win_reserved {
      "muse-group-chat.md".to_string()
    } else if clean_name.to_ascii_lowercase().ends_with(".md") {
      clean_name
    } else {
      format!("{clean_name}.md")
    };
    let md_bytes = content.as_bytes().to_vec();
    let saved: Option<PathBuf> = tokio::task::spawn_blocking(move || -> Result<Option<PathBuf>, String> {
      let path = rfd::FileDialog::new()
        .add_filter("Markdown", &["md"])
        .set_file_name(&file_name)
        .save_file();
      if let Some(p) = path {
        fs::write(&p, &md_bytes).map_err(|e| format!("Failed to save the Markdown: {e}"))?;
        Ok(Some(p))
      } else {
        Ok(None)
      }
    })
    .await
    .map_err(|e| format!("Failed to open the save dialog: {e}"))??;
    if let Some(path) = saved {
      let fname = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("muse-group-chat.md")
        .to_string();
      {
        self.inner.lock().await.notice = Some(format!("Markdown saved to {fname}"));
      }
      self.emit_snapshot(app).await;
      Ok(json!({ "savedPath": path.to_string_lossy().to_string() }))
    } else {
      Ok(json!({ "canceled": true }))
    }
  }

  #[allow(clippy::too_many_arguments)]
  async fn send_group_message(
    self: &Arc<Self>,
    app: &AppHandle,
    group_id: String,
    content: String,
    target_members: Option<Vec<MemberKey>>,
    auto_channels: Option<Vec<String>>,
    raw_attachments: Vec<GroupChatAttachment>,
    raw_quote: Option<GroupQuoteRef>,
    discussion_rounds: usize,
  ) -> Result<ManagerSnapshot, String> {
    let attachments = Self::validate_group_attachments(raw_attachments);
    if content.is_empty() && attachments.is_empty() {
      return Err("Message content must not be empty".into());
    }
    let total_rounds = discussion_rounds.clamp(1, 5);
    let clean_quote = raw_quote.and_then(|q| {
      let snip: String = q.snippet.trim().chars().take(320).collect();
      if snip.is_empty() {
        None
      } else {
        Some(GroupQuoteRef {
          message_id: q.message_id.chars().take(64).collect(),
          sender_name: q.sender_name.trim().chars().take(48).collect(),
          snippet: snip,
        })
      }
    });
    let prompt_text = Self::effective_group_prompt(&content, clean_quote.as_ref(), !attachments.is_empty());

    let (workflow_mode, jobs, run_gen, cancel_flag, cancel_notify, total_rounds, reserved_muse_keys) = {
      let mut st = self.inner.lock().await;
      let g_idx = st.store.group_chats.iter().position(|g| g.id == group_id).ok_or("Group chat not found")?;
      let g_clone = st.store.group_chats[g_idx].clone();
      let eff_rounds = if g_clone.workflow_mode == "a2a_relay" {
        1
      } else {
        total_rounds
      };
      let eligible = Self::eligible_members_locked(&st, &g_clone);
      if eligible.is_empty() {
        return Err("The current group chat has no available online members".into());
      }
      let parsed = parse_at_mentions(&content, &eligible);
      let mut dispatch_list: Vec<(EligibleMember, Option<String>)> = Vec::new();
      if parsed.mention_all {
        dispatch_list = eligible.iter().cloned().map(|m| (m, None)).collect();
      } else {
        let explicit = if !parsed.keys.is_empty() { parsed.keys } else { target_members.unwrap_or_default() };
        for k in explicit {
          if let Some(hit) = eligible.iter().find(|m| m.key == k) {
            if !dispatch_list.iter().any(|(d, _)| d.key == k) {
              dispatch_list.push((hit.clone(), None));
            }
          }
        }
        let mut all_ch = auto_channels.unwrap_or_default();
        for ch in parsed.channels {
          if !all_ch.contains(&ch) { all_ch.push(ch); }
        }
        for ch in all_ch {
          if !dispatch_list.iter().any(|(d, _)| d.key.kind == ch) {
            let excl: Vec<MemberKey> = dispatch_list.iter().map(|(d, _)| d.key.clone()).collect();
            let picked = Self::pick_auto_channel_locked(&st, &g_clone, &ch, &eligible, &excl)?;
            st.last_assigned_ms.insert(picked.key.key_id(), now_ms());
            dispatch_list.push((picked, Some(ch)));
          }
        }
        if dispatch_list.is_empty() {
          dispatch_list = eligible.iter().cloned().map(|m| (m, None)).collect();
        }
      }

      let ts = now_ms();
      let targets: Vec<MemberKey> = dispatch_list.iter().map(|(m, _)| m.key.clone()).collect();
      st.store.group_chats[g_idx].messages.push(GroupChatMessage {
        id: uuid::Uuid::new_v4().to_string(),
        role: "user".into(),
        sender: None,
        sender_name: "Me".into(),
        content: content.clone(),
        created_at_ms: ts,
        status: "done".into(),
        targets,
        error: None,
        stage_label: if eff_rounds >= 2 { Some(format!("Moderated discussion, {eff_rounds} rounds")) } else { None },
        hop_depth: 0,
        auto_routed_channel: None,
        attachments: attachments.clone(),
        quote: clean_quote.clone(),
      });

      let total = dispatch_list.len();
      let mut jobs: Vec<(EligibleMember, String, Option<String>)> = Vec::new();
      for (idx, (m, auto_ch)) in dispatch_list.into_iter().enumerate() {
        let stage = if g_clone.workflow_mode == "commander" && total >= 2 {
          if idx == 0 { Some("Commander assignment".into()) } else { Some("Expert execution".into()) }
        } else if g_clone.workflow_mode == "review" && total >= 2 {
          if idx == 0 { Some("Draft proposal".into()) }
          else if idx == total - 1 && total >= 3 { Some("Final synthesis".into()) }
          else { Some("Cross-review".into()) }
        } else if eff_rounds >= 2 {
          Some(format!("Moderated discussion 1/{eff_rounds}"))
        } else {
          None
        };
        let mid = uuid::Uuid::new_v4().to_string();
        st.store.group_chats[g_idx].messages.push(GroupChatMessage {
          id: mid.clone(),
          role: "assistant".into(),
          sender: Some(m.key.clone()),
          sender_name: m.alias.clone(),
          content: String::new(),
          created_at_ms: ts + (idx as i64) + 1,
          status: "queued".into(),
          targets: vec![],
          error: None,
          stage_label: stage,
          hop_depth: 0,
          auto_routed_channel: auto_ch.clone(),
          attachments: vec![],
          quote: None,
        });
        jobs.push((m, mid, auto_ch));
      }
      // Reserve parallel / a2a Muse members upfront so same_proxy_warm_limit cannot evict a peer before it marks itself busy
      let reserved: Vec<String> = if g_clone.workflow_mode != "review" && g_clone.workflow_mode != "commander" {
        let ks: Vec<String> = jobs
          .iter()
          .filter(|(m, _, _)| m.key.kind == "muse")
          .map(|(m, _, _)| m.key.key_id())
          .collect();
        Self::retain_group_members_locked(app, &mut st, &ks);
        ks
      } else {
        Vec::new()
      };
      let (gen, flag, notify) = Self::get_group_cancel_token_locked(&mut st, &group_id);
      (g_clone.workflow_mode, jobs, gen, flag, notify, eff_rounds, reserved)
    };
    let snap = self.persist_and_emit(app).await;

    let mgr = Arc::clone(self);
    let app_c = app.clone();
    if workflow_mode == "commander" && jobs.len() >= 2 {
      tauri::async_runtime::spawn(async move {
        let participants: Vec<(EligibleMember, Option<String>)> = jobs.iter().map(|(m, _, ch)| (m.clone(), ch.clone())).collect();
        let round1 = mgr.run_commander_pipeline(&app_c, &group_id, &prompt_text, jobs, &attachments, run_gen, &cancel_flag, &cancel_notify).await;
        if total_rounds >= 2 && !round1.is_empty() && !mgr.is_group_run_cancelled(&group_id, run_gen, &cancel_flag).await {
          mgr.run_extra_discussion_rounds(&app_c, &group_id, &prompt_text, participants, round1, total_rounds, run_gen, &cancel_flag, &cancel_notify).await;
        }
      });
    } else if workflow_mode == "review" && jobs.len() >= 2 {
      tauri::async_runtime::spawn(async move {
        let participants: Vec<(EligibleMember, Option<String>)> = jobs.iter().map(|(m, _, ch)| (m.clone(), ch.clone())).collect();
        let round1 = mgr.run_review_pipeline(&app_c, &group_id, &prompt_text, jobs, &attachments, run_gen, &cancel_flag, &cancel_notify).await;
        if total_rounds >= 2 && !round1.is_empty() && !mgr.is_group_run_cancelled(&group_id, run_gen, &cancel_flag).await {
          mgr.run_extra_discussion_rounds(&app_c, &group_id, &prompt_text, participants, round1, total_rounds, run_gen, &cancel_flag, &cancel_notify).await;
        }
      });
    } else if workflow_mode == "a2a_relay" {
      let visited: Vec<MemberKey> = jobs.iter().map(|(m, _, _)| m.key.clone()).collect();
      tauri::async_runtime::spawn(async move {
        let mut handles = Vec::new();
        for (member, msg_id, auto_ch) in jobs {
          let m_c = Arc::clone(&mgr);
          let a_c = app_c.clone();
          let gid_c = group_id.clone();
          let raw_c = prompt_text.clone();
          let att_c = attachments.clone();
          let vis_c = visited.clone();
          let flag_c = Arc::clone(&cancel_flag);
          let notify_c = Arc::clone(&cancel_notify);
          handles.push(tauri::async_runtime::spawn(async move {
            m_c.run_a2a_chain(&a_c, &gid_c, member, &msg_id, &raw_c, 0, vis_c, auto_ch, &att_c, run_gen, &flag_c, &notify_c).await;
          }));
        }
        for h in handles {
          let _ = h.await;
        }
        if !reserved_muse_keys.is_empty() {
          let mut st = mgr.inner.lock().await;
          Self::release_group_members_locked(&app_c, &mut st, &reserved_muse_keys);
        }
      });
    } else {
      tauri::async_runtime::spawn(async move {
        let participants: Vec<(EligibleMember, Option<String>)> = jobs.iter().map(|(m, _, ch)| (m.clone(), ch.clone())).collect();
        let warm_ready_ids: HashSet<String> = {
          let st = mgr.inner.lock().await;
          st.warm_pool
            .iter()
            .filter(|(_, e)| e.ready)
            .map(|(k, _)| k.clone())
            .collect()
        };
        let mut cold_idx: u64 = 0;
        let mut handles = Vec::new();
        for (member, msg_id, auto_ch) in jobs {
          let is_cold_muse = member.key.kind == "muse" && !warm_ready_ids.contains(&member.key.id);
          let stagger_ms = if is_cold_muse {
            let d = (cold_idx * 450).min(4500);
            cold_idx += 1;
            d
          } else {
            0
          };
          let m_c = Arc::clone(&mgr);
          let a_c = app_c.clone();
          let gid_c = group_id.clone();
          let raw_c = prompt_text.clone();
          let att_c = attachments.clone();
          let flag_c = Arc::clone(&cancel_flag);
          let notify_c = Arc::clone(&cancel_notify);
          handles.push(tauri::async_runtime::spawn(async move {
            if stagger_ms > 0 {
              tokio::select! {
                _ = tokio::time::sleep(Duration::from_millis(stagger_ms)) => {}
                _ = notify_c.notified() => {}
              }
              if m_c.is_group_run_cancelled(&gid_c, run_gen, &flag_c).await {
                return None;
              }
            }
            m_c
              .run_member_turn_with_failover(&a_c, &gid_c, member, &msg_id, &raw_c, None, 0, auto_ch, &att_c, run_gen, &flag_c, &notify_c)
              .await
              .map(|(m, r)| (m.alias, r))
          }));
        }
        let mut round1 = Vec::new();
        for h in handles {
          if let Ok(Some(pair)) = h.await {
            round1.push(pair);
          }
        }
        if !reserved_muse_keys.is_empty() {
          let mut st = mgr.inner.lock().await;
          Self::release_group_members_locked(&app_c, &mut st, &reserved_muse_keys);
        }
        if total_rounds >= 2 && !round1.is_empty() && !mgr.is_group_run_cancelled(&group_id, run_gen, &cancel_flag).await {
          mgr.run_extra_discussion_rounds(&app_c, &group_id, &prompt_text, participants, round1, total_rounds, run_gen, &cancel_flag, &cancel_notify).await;
        }
      });
    }
    Ok(snap)
  }

  async fn retry_group_message(
    self: &Arc<Self>,
    app: &AppHandle,
    group_id: String,
    message_id: String,
  ) -> Result<ManagerSnapshot, String> {
    let (member, raw_content, auto_ch, attachments, run_gen, next_msg_gen, cancel_flag, cancel_notify) = {
      let mut st = self.inner.lock().await;
      let g_idx = st.store.group_chats.iter().position(|g| g.id == group_id).ok_or("Group chat not found")?;
      let m_idx = st.store.group_chats[g_idx]
        .messages
        .iter()
        .position(|m| m.id == message_id && m.role == "assistant")
        .ok_or("No retryable message found")?;
      let sender = st.store.group_chats[g_idx].messages[m_idx].sender.clone().ok_or("Missing sender")?;
      let alias = st.store.group_chats[g_idx].messages[m_idx].sender_name.clone();
      let auto_ch = st.store.group_chats[g_idx].messages[m_idx].auto_routed_channel.clone();
      let orig_user = st.store.group_chats[g_idx].messages[..m_idx]
        .iter()
        .rev()
        .find(|m| m.role == "user")
        .cloned();
      let user_content = orig_user.as_ref().map(|m| m.content.clone()).unwrap_or_default();
      let user_atts = orig_user.as_ref().map(|m| m.attachments.clone()).unwrap_or_default();
      let user_quote = orig_user.as_ref().and_then(|m| m.quote.clone());
      if user_content.is_empty() && user_atts.is_empty() {
        return Err("Missing the original question".into());
      }
      let prompt_text = Self::effective_group_prompt(&user_content, user_quote.as_ref(), !user_atts.is_empty());
      let next_msg_gen = st.message_turn_gen.get(&message_id).copied().unwrap_or(0).saturating_add(1);
      st.message_turn_gen.insert(message_id.clone(), next_msg_gen);
      st.store.group_chats[g_idx].messages[m_idx].status = "queued".into();
      st.store.group_chats[g_idx].messages[m_idx].content.clear();
      st.store.group_chats[g_idx].messages[m_idx].error = None;
      let (gen, flag, notify) = Self::get_group_cancel_token_locked(&mut st, &group_id);
      (EligibleMember { key: sender, alias }, prompt_text, auto_ch, user_atts, gen, next_msg_gen, flag, notify)
    };
    let snap = self.persist_and_emit(app).await;
    let mgr = Arc::clone(self);
    let app_c = app.clone();
    tauri::async_runtime::spawn(async move {
      let _ = mgr
        .run_member_turn_with_failover_gen(&app_c, &group_id, member, &message_id, &raw_content, None, 0, auto_ch, &attachments, run_gen, next_msg_gen, &cancel_flag, &cancel_notify)
        .await;
    });
    Ok(snap)
  }

  async fn skip_group_message(
    &self,
    app: &AppHandle,
    group_id: String,
    message_id: String,
  ) -> Result<ManagerSnapshot, String> {
    let stop_targets = {
      let mut st = self.inner.lock().await;
      let g_idx = st.store.group_chats.iter().position(|g| g.id == group_id).ok_or("Group chat not found")?;
      let m_idx = st.store.group_chats[g_idx]
        .messages
        .iter()
        .position(|m| m.id == message_id && m.role == "assistant")
        .ok_or("Message not found")?;
      let next_msg_gen = st.message_turn_gen.get(&message_id).copied().unwrap_or(0).saturating_add(1);
      st.message_turn_gen.insert(message_id.clone(), next_msg_gen);
      let mut targets = Vec::new();
      if let Some(sender) = st.store.group_chats[g_idx].messages[m_idx].sender.as_ref() {
        if sender.kind == "muse" {
          if let Some(entry) = st.warm_pool.get(&sender.id) {
            targets.push((entry.webview_label.clone(), st.store.site_adapter_overrides.clone()));
          }
        }
      }
      st.store.group_chats[g_idx].messages[m_idx].status = "stopped".into();
      st.store.group_chats[g_idx].messages[m_idx].error = Some("Skipped this member".into());
      targets
    };
    Self::dispatch_stop_to_webviews(app, stop_targets);
    Ok(self.persist_and_emit(app).await)
  }

  async fn reroute_group_message(
    self: &Arc<Self>,
    app: &AppHandle,
    group_id: String,
    message_id: String,
    target_account_id: String,
  ) -> Result<ManagerSnapshot, String> {
    let (member, raw_content, attachments, run_gen, next_msg_gen, cancel_flag, cancel_notify, stop_targets) = {
      let mut st = self.inner.lock().await;
      let g_idx = st.store.group_chats.iter().position(|g| g.id == group_id).ok_or("Group chat not found")?;
      let m_idx = st.store.group_chats[g_idx]
        .messages
        .iter()
        .position(|m| m.id == message_id && m.role == "assistant")
        .ok_or("No message found that can be resent from another account")?;
      let target_alias = st
        .store
        .accounts
        .iter()
        .find(|a| a.id == target_account_id)
        .map(|a| a.alias.clone())
        .ok_or("Target Muse account does not exist")?;
      let orig_user = st.store.group_chats[g_idx].messages[..m_idx]
        .iter()
        .rev()
        .find(|m| m.role == "user")
        .cloned();
      let user_content = orig_user.as_ref().map(|m| m.content.clone()).unwrap_or_default();
      let user_atts = orig_user.as_ref().map(|m| m.attachments.clone()).unwrap_or_default();
      let user_quote = orig_user.as_ref().and_then(|m| m.quote.clone());
      if user_content.is_empty() && user_atts.is_empty() {
        return Err("Missing the original question".into());
      }
      let prompt_text = Self::effective_group_prompt(&user_content, user_quote.as_ref(), !user_atts.is_empty());
      let next_msg_gen = st.message_turn_gen.get(&message_id).copied().unwrap_or(0).saturating_add(1);
      st.message_turn_gen.insert(message_id.clone(), next_msg_gen);
      let mut stop_targets = Vec::new();
      if let Some(prev_sender) = st.store.group_chats[g_idx].messages[m_idx].sender.as_ref() {
        if prev_sender.kind == "muse" {
          if let Some(entry) = st.warm_pool.get(&prev_sender.id) {
            stop_targets.push((entry.webview_label.clone(), st.store.site_adapter_overrides.clone()));
          }
        }
      }
      let new_key = MemberKey { kind: "muse".into(), id: target_account_id };
      st.store.group_chats[g_idx].messages[m_idx].sender = Some(new_key.clone());
      st.store.group_chats[g_idx].messages[m_idx].sender_name = target_alias.clone();
      st.store.group_chats[g_idx].messages[m_idx].status = "queued".into();
      st.store.group_chats[g_idx].messages[m_idx].content.clear();
      st.store.group_chats[g_idx].messages[m_idx].error = None;
      let (gen, flag, notify) = Self::get_group_cancel_token_locked(&mut st, &group_id);
      (EligibleMember { key: new_key, alias: target_alias }, prompt_text, user_atts, gen, next_msg_gen, flag, notify, stop_targets)
    };
    Self::dispatch_stop_to_webviews(app, stop_targets);
    let snap = self.persist_and_emit(app).await;
    let mgr = Arc::clone(self);
    let app_c = app.clone();
    tauri::async_runtime::spawn(async move {
      let _ = mgr
        .run_member_turn_with_failover_gen(&app_c, &group_id, member, &message_id, &raw_content, None, 0, Some("muse".into()), &attachments, run_gen, next_msg_gen, &cancel_flag, &cancel_notify)
        .await;
    });
    Ok(snap)
  }

  #[allow(clippy::too_many_arguments)]
  async fn update_msg(
    &self,
    app: &AppHandle,
    group_id: &str,
    msg_id: &str,
    status: Option<&str>,
    content: Option<String>,
    error: Option<Option<String>>,
    persist: bool,
  ) {
    let cur_gen = self.inner.lock().await.message_turn_gen.get(msg_id).copied().unwrap_or(0);
    self.update_msg_checked(app, group_id, msg_id, cur_gen, status, content, error, persist).await;
  }

  #[allow(clippy::too_many_arguments)]
  async fn update_msg_checked(
    &self,
    app: &AppHandle,
    group_id: &str,
    msg_id: &str,
    expected_msg_gen: u64,
    status: Option<&str>,
    content: Option<String>,
    error: Option<Option<String>>,
    persist: bool,
  ) {
    {
      let mut st = self.inner.lock().await;
      if st.message_turn_gen.get(msg_id).copied().unwrap_or(0) != expected_msg_gen {
        return;
      }
      if let Some(g) = st.store.group_chats.iter_mut().find(|g| g.id == group_id) {
        if let Some(m) = g.messages.iter_mut().find(|m| m.id == msg_id) {
          if let Some(s) = status { m.status = s.into(); }
          if let Some(c) = content { m.content = c; }
          if let Some(e) = error { m.error = e; }
        }
      }
    }
    if persist {
      self.persist_and_emit(app).await;
    } else {
      self.emit_snapshot(app).await;
    }
  }

  #[allow(clippy::too_many_arguments)]
  async fn run_commander_pipeline(
    self: &Arc<Self>,
    app: &AppHandle,
    group_id: &str,
    raw_content: &str,
    jobs: Vec<(EligibleMember, String, Option<String>)>,
    attachments: &[GroupChatAttachment],
    run_gen: u64,
    cancel: &Arc<AtomicBool>,
    cancel_notify: &Arc<Notify>,
  ) -> Vec<(String, String)> {
    let commander_job = &jobs[0];
    let worker_jobs = &jobs[1..];
    let roles_map: HashMap<String, String> = {
      let st = self.inner.lock().await;
      st.store
        .group_chats
        .iter()
        .find(|g| g.id == group_id)
        .map(|g| {
          g.member_roles
            .iter()
            .map(|r| (r.member.key_id(), r.role.trim().to_string()))
            .collect()
        })
        .unwrap_or_default()
    };
    let peers: Vec<(String, String)> = worker_jobs
      .iter()
      .map(|(m, _, _)| (m.alias.clone(), roles_map.get(&m.key.key_id()).cloned().unwrap_or_default()))
      .collect();
    let dispatch_instr = build_commander_stage_instruction(
      "dispatch",
      &commander_job.0.alias,
      &peers,
      "",
      "",
      "",
      &[],
    );
    let Some((cmd_m, plan_reply)) = self
      .run_member_turn_with_failover(
        app,
        group_id,
        commander_job.0.clone(),
        &commander_job.1,
        raw_content,
        Some(&dispatch_instr),
        0,
        commander_job.2.clone(),
        attachments,
        run_gen,
        cancel,
        cancel_notify,
      )
      .await
    else {
      if !self.is_group_run_cancelled(group_id, run_gen, cancel).await {
        for rest in worker_jobs {
          self.update_msg(app, group_id, &rest.1, Some("error"), None, Some(Some("Commander assignment failed; expert tasks were skipped".into())), true).await;
        }
      }
      return vec![];
    };
    if self.is_group_run_cancelled(group_id, run_gen, cancel).await {
      return vec![(cmd_m.alias, plan_reply)];
    }

    let worker_muse_keys: Vec<String> = worker_jobs
      .iter()
      .filter(|(m, _, _)| m.key.kind == "muse")
      .map(|(m, _, _)| m.key.key_id())
      .collect();
    if !worker_muse_keys.is_empty() {
      let mut st = self.inner.lock().await;
      Self::retain_group_members_locked(app, &mut st, &worker_muse_keys);
    }

    let cmd_media = self.capture_relay_attachments(app, &cmd_m).await;
    let mut worker_attachments = attachments.to_vec();
    for att in cmd_media {
      if worker_attachments.len() >= 4 {
        break;
      }
      worker_attachments.push(att);
    }
    let warm_ready_ids: HashSet<String> = {
      let st = self.inner.lock().await;
      st.warm_pool
        .iter()
        .filter(|(_, e)| e.ready)
        .map(|(k, _)| k.clone())
        .collect()
    };
    let mut cold_idx: u64 = 0;
    let mut handles = Vec::new();
    for (wm, w_mid, w_ch) in worker_jobs.iter().cloned() {
      let w_role = roles_map.get(&wm.key.key_id()).cloned().unwrap_or_default();
      let exec_instr = build_commander_stage_instruction(
        "execute",
        &cmd_m.alias,
        &peers,
        &plan_reply,
        &wm.alias,
        &w_role,
        &[],
      );
      let is_cold_muse = wm.key.kind == "muse" && !warm_ready_ids.contains(&wm.key.id);
      let stagger_ms = if is_cold_muse {
        let d = (cold_idx * 450).min(4500);
        cold_idx += 1;
        d
      } else {
        0
      };
      let m_c = Arc::clone(self);
      let a_c = app.clone();
      let gid_c = group_id.to_string();
      let raw_c = raw_content.to_string();
      let att_c = worker_attachments.clone();
      let flag_c = Arc::clone(cancel);
      let notify_c = Arc::clone(cancel_notify);
      handles.push(tauri::async_runtime::spawn(async move {
        if stagger_ms > 0 {
          tokio::time::sleep(Duration::from_millis(stagger_ms)).await;
          if m_c.is_group_run_cancelled(&gid_c, run_gen, &flag_c).await {
            return None;
          }
        }
        let (res_m, res_r) = m_c
          .run_member_turn_with_failover(&a_c, &gid_c, wm, &w_mid, &raw_c, Some(&exec_instr), 0, w_ch, &att_c, run_gen, &flag_c, &notify_c)
          .await?;
        let gen_media = m_c.capture_relay_attachments(&a_c, &res_m).await;
        Some((res_m.alias, res_r, gen_media))
      }));
    }
    let mut worker_results = Vec::new();
    let mut synth_attachments: Vec<GroupChatAttachment> = Vec::new();
    for h in handles {
      if let Ok(Some((alias, reply, gen_media))) = h.await {
        worker_results.push((alias, reply));
        for att in gen_media {
          if synth_attachments.len() < 4 {
            synth_attachments.push(att);
          }
        }
      }
    }
    if !worker_muse_keys.is_empty() {
      let mut st = self.inner.lock().await;
      Self::release_group_members_locked(app, &mut st, &worker_muse_keys);
    }

    let mut all_replies = vec![(cmd_m.alias.clone(), plan_reply.clone())];
    all_replies.extend(worker_results.iter().cloned());
    if worker_results.is_empty() {
      return all_replies;
    }

    let synth_mid = uuid::Uuid::new_v4().to_string();
    let pushed = {
      let mut st = self.inner.lock().await;
      if cancel.load(Ordering::SeqCst)
        || st.group_run_gen.get(group_id).copied().unwrap_or(0) != run_gen
      {
        false
      } else if let Some(g) = st.store.group_chats.iter_mut().find(|g| g.id == group_id) {
        g.messages.push(GroupChatMessage {
          id: synth_mid.clone(),
          role: "assistant".into(),
          sender: Some(cmd_m.key.clone()),
          sender_name: cmd_m.alias.clone(),
          content: String::new(),
          created_at_ms: now_ms(),
          status: "queued".into(),
          targets: vec![],
          error: None,
          stage_label: Some("Commander decision".into()),
          hop_depth: 0,
          auto_routed_channel: commander_job.2.clone(),
          attachments: vec![],
          quote: None,
        });
        true
      } else {
        false
      }
    };
    if !pushed {
      return all_replies;
    }
    self.persist_and_emit(app).await;
    let synth_instr = build_commander_stage_instruction(
      "synthesize",
      &cmd_m.alias,
      &peers,
      &plan_reply,
      "",
      "",
      &worker_results,
    );
    if let Some((sm, sr)) = self
      .run_member_turn_with_failover(app, group_id, cmd_m, &synth_mid, raw_content, Some(&synth_instr), 0, commander_job.2.clone(), &synth_attachments, run_gen, cancel, cancel_notify)
      .await
    {
      all_replies.push((sm.alias, sr));
    }
    all_replies
  }

  #[allow(clippy::too_many_arguments)]
  async fn run_extra_discussion_rounds(
    self: &Arc<Self>,
    app: &AppHandle,
    group_id: &str,
    raw_content: &str,
    participants: Vec<(EligibleMember, Option<String>)>,
    initial_replies: Vec<(String, String)>,
    total_rounds: usize,
    run_gen: u64,
    cancel: &Arc<AtomicBool>,
    cancel_notify: &Arc<Notify>,
  ) {
    let mut prev_replies = initial_replies;
    if total_rounds < 2 || participants.is_empty() {
      return;
    }
    for round_idx in 2..=total_rounds {
      if prev_replies.is_empty() {
        break;
      }
      let (round_jobs, round_muse_keys) = {
        let mut st = self.inner.lock().await;
        if cancel.load(Ordering::SeqCst)
          || st.group_run_gen.get(group_id).copied().unwrap_or(0) != run_gen
        {
          break;
        }
        let Some(g) = st.store.group_chats.iter_mut().find(|g| g.id == group_id) else {
          break;
        };
        let ts = now_ms();
        let mut rj = Vec::new();
        for (i, (m, ch)) in participants.iter().enumerate() {
          let mid = uuid::Uuid::new_v4().to_string();
          g.messages.push(GroupChatMessage {
            id: mid.clone(),
            role: "assistant".into(),
            sender: Some(m.key.clone()),
            sender_name: m.alias.clone(),
            content: String::new(),
            created_at_ms: ts + (i as i64),
            status: "queued".into(),
            targets: vec![],
            error: None,
            stage_label: Some(format!("Moderated discussion {round_idx}/{total_rounds}")),
            hop_depth: 0,
            auto_routed_channel: ch.clone(),
            attachments: vec![],
            quote: None,
          });
          rj.push((m.clone(), mid, ch.clone()));
        }
        let mkeys: Vec<String> = rj
          .iter()
          .filter(|(m, _, _)| m.key.kind == "muse")
          .map(|(m, _, _)| m.key.key_id())
          .collect();
        Self::retain_group_members_locked(app, &mut st, &mkeys);
        (rj, mkeys)
      };
      self.persist_and_emit(app).await;

      let mut handles = Vec::new();
      for (m, mid, ch) in round_jobs {
        let instr = build_discussion_round_instruction(round_idx, total_rounds, &m.alias, &prev_replies);
        let m_c = Arc::clone(self);
        let a_c = app.clone();
        let gid_c = group_id.to_string();
        let raw_c = raw_content.to_string();
        let flag_c = Arc::clone(cancel);
        let notify_c = Arc::clone(cancel_notify);
        handles.push(tauri::async_runtime::spawn(async move {
          m_c
            .run_member_turn_with_failover(&a_c, &gid_c, m, &mid, &raw_c, Some(&instr), 0, ch, &[], run_gen, &flag_c, &notify_c)
            .await
            .map(|(rm, rr)| (rm.alias, rr))
        }));
      }
      let mut next_replies = Vec::new();
      for h in handles {
        if let Ok(Some(pair)) = h.await {
          next_replies.push(pair);
        }
      }
      if !round_muse_keys.is_empty() {
        let mut st = self.inner.lock().await;
        Self::release_group_members_locked(app, &mut st, &round_muse_keys);
      }
      prev_replies = next_replies;
    }
  }

  #[allow(clippy::too_many_arguments)]
  async fn run_review_pipeline(
    self: &Arc<Self>,
    app: &AppHandle,
    group_id: &str,
    raw_content: &str,
    jobs: Vec<(EligibleMember, String, Option<String>)>,
    attachments: &[GroupChatAttachment],
    run_gen: u64,
    cancel: &Arc<AtomicBool>,
    cancel_notify: &Arc<Notify>,
  ) -> Vec<(String, String)> {
    let draft_job = &jobs[0];
    let draft_instr = build_review_stage_instruction("draft", "", &draft_job.0.alias, &[]);
    let Some((draft_m, draft_reply)) = self
      .run_member_turn_with_failover(
        app,
        group_id,
        draft_job.0.clone(),
        &draft_job.1,
        raw_content,
        Some(&draft_instr),
        0,
        draft_job.2.clone(),
        attachments,
        run_gen,
        cancel,
        cancel_notify,
      )
      .await
    else {
      if !self.is_group_run_cancelled(group_id, run_gen, cancel).await {
        for rest in jobs.iter().skip(1) {
          self.update_msg(app, group_id, &rest.1, Some("error"), None, Some(Some("Draft failed; review was skipped".into())), true).await;
        }
      }
      return vec![];
    };
    let mut collected = vec![(draft_m.alias.clone(), draft_reply.clone())];
    if self.is_group_run_cancelled(group_id, run_gen, cancel).await {
      return collected;
    }
    let has_synth = jobs.len() >= 3;
    let crit_slice = if has_synth { &jobs[1..jobs.len() - 1] } else { &jobs[1..] };
    let crit_instr = build_review_stage_instruction("critique", &draft_reply, &draft_m.alias, &[]);
    let mut critiques = Vec::new();
    for cj in crit_slice {
      if self.is_group_run_cancelled(group_id, run_gen, cancel).await {
        return collected;
      }
      if let Some((cm, cr)) = self
        .run_member_turn_with_failover(app, group_id, cj.0.clone(), &cj.1, raw_content, Some(&crit_instr), 0, cj.2.clone(), attachments, run_gen, cancel, cancel_notify)
        .await
      {
        critiques.push((cm.alias.clone(), cr.clone()));
        collected.push((cm.alias, cr));
      }
    }
    if has_synth && !self.is_group_run_cancelled(group_id, run_gen, cancel).await {
      if let Some(synth_job) = jobs.last() {
        let synth_instr = build_review_stage_instruction("synthesis", &draft_reply, &draft_m.alias, &critiques);
        if let Some((sm, sr)) = self
          .run_member_turn_with_failover(app, group_id, synth_job.0.clone(), &synth_job.1, raw_content, Some(&synth_instr), 0, synth_job.2.clone(), &[], run_gen, cancel, cancel_notify)
          .await
        {
          collected.push((sm.alias, sr));
        }
      }
    }
    collected
  }

  pub(crate) fn schedule_layout_watchdog(self: &Arc<Self>, app: &AppHandle) {
    let seq = self
      .layout_watchdog_seq
      .fetch_add(1, Ordering::SeqCst)
      .wrapping_add(1);
    let mgr = Arc::clone(self);
    let app_c = app.clone();
    tauri::async_runtime::spawn(async move {
      for delay_ms in [300u64, 700u64, 2000u64] {
        tokio::time::sleep(Duration::from_millis(delay_ms)).await;
        if mgr.layout_watchdog_seq.load(Ordering::SeqCst) != seq {
          return;
        }
        mgr.recompute_bounds(&app_c).await;
      }
    });
  }

  async fn capture_relay_attachments(
    &self,
    app: &AppHandle,
    member: &EligibleMember,
  ) -> Vec<GroupChatAttachment> {
    if member.key.kind != "muse" {
      return vec![];
    }
    let label = {
      let st = self.inner.lock().await;
      st.warm_pool
        .get(&member.key.id)
        .map(|e| e.webview_label.clone())
    };
    let Some(label) = label else {
      return vec![];
    };
    let Some(wv) = app.get_webview(&label) else {
      return vec![];
    };
    let Some(val) =
      Self::eval_json(&wv, muse_scripts::EXTRACT_LATEST_ASSISTANT_IMAGES_DATA_URLS_JS).await
    else {
      return vec![];
    };
    if val.get("ok").and_then(|v| v.as_bool()) != Some(true) {
      return vec![];
    }
    let Some(arr) = val.get("images").and_then(|v| v.as_array()) else {
      return vec![];
    };
    let mut out = Vec::new();
    for item in arr.iter().take(4) {
      let data_url = item
        .get("dataUrl")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
      if !data_url.starts_with("data:image/") {
        continue;
      }
      let name = item
        .get("name")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .unwrap_or_else(|| format!("relay-output-{}.jpg", out.len() + 1));
      let mime_type = item
        .get("mimeType")
        .and_then(|v| v.as_str())
        .unwrap_or("image/jpeg")
        .to_string();
      let size_bytes = item.get("size").and_then(|v| v.as_u64());
      out.push(GroupChatAttachment {
        id: uuid::Uuid::new_v4().to_string(),
        name,
        mime_type,
        data_url,
        size_bytes,
      });
    }
    out
  }

  #[allow(clippy::too_many_arguments)]
  fn run_a2a_chain<'a>(
    self: &'a Arc<Self>,
    app: &'a AppHandle,
    group_id: &'a str,
    member: EligibleMember,
    msg_id: &'a str,
    raw_content: &'a str,
    hop_depth: i32,
    visited: Vec<MemberKey>,
    auto_ch: Option<String>,
    attachments: &'a [GroupChatAttachment],
    run_gen: u64,
    cancel: &'a Arc<AtomicBool>,
    cancel_notify: &'a Arc<Notify>,
  ) -> std::pin::Pin<Box<dyn std::future::Future<Output = ()> + Send + 'a>> {
    Box::pin(async move {
      if self.is_group_run_cancelled(group_id, run_gen, cancel).await {
        return;
      }
      let Some((res_m, res_reply)) = self
        .run_member_turn_with_failover(app, group_id, member, msg_id, raw_content, None, hop_depth, auto_ch, attachments, run_gen, cancel, cancel_notify)
        .await
      else {
        return;
      };
      if self.is_group_run_cancelled(group_id, run_gen, cancel).await {
        return;
      }
      let (eligible, max_hops) = {
        let st = self.inner.lock().await;
        let Some(g) = st.store.group_chats.iter().find(|g| g.id == group_id) else {
          return;
        };
        (Self::eligible_members_locked(&st, g), g.max_relay_hops)
      };
      if hop_depth >= max_hops {
        return;
      }
      let parsed = parse_at_mentions(&res_reply, &eligible);
      let next_keys: Vec<MemberKey> = parsed
        .keys
        .into_iter()
        .filter(|k| !visited.contains(k))
        .take(2)
        .collect();
      if next_keys.is_empty() {
        return;
      }
      let relayed_media = self.capture_relay_attachments(app, &res_m).await;
      for nk in next_keys {
        let Some(next_m) = eligible.iter().find(|e| e.key == nk).cloned() else {
          continue;
        };
        let next_mid = uuid::Uuid::new_v4().to_string();
        let pushed = {
          let mut st = self.inner.lock().await;
          if cancel.load(Ordering::SeqCst)
            || st.group_run_gen.get(group_id).copied().unwrap_or(0) != run_gen
          {
            false
          } else if let Some(g) = st.store.group_chats.iter_mut().find(|g| g.id == group_id) {
            g.messages.push(GroupChatMessage {
              id: next_mid.clone(),
              role: "assistant".into(),
              sender: Some(next_m.key.clone()),
              sender_name: next_m.alias.clone(),
              content: String::new(),
              created_at_ms: now_ms(),
              status: "queued".into(),
              targets: vec![],
              error: None,
              stage_label: Some(if relayed_media.is_empty() {
                format!("A2A handoff #{}", hop_depth + 1)
              } else {
                format!("A2A media handoff #{}", hop_depth + 1)
              }),
              hop_depth: hop_depth + 1,
              auto_routed_channel: None,
              attachments: vec![],
              quote: None,
            });
            true
          } else {
            false
          }
        };
        if !pushed {
          return;
        }
        self.persist_and_emit(app).await;
        let media_note = if relayed_media.is_empty() {
          String::new()
        } else {
          format!("\n[Automatically attached {} images generated by previous members]", relayed_media.len())
        };
        let handoff = format!(
          "Previous member \"{}\" is handing off to you: {}\n---\n{}\n---\nOriginal question: {}",
          res_m.alias,
          media_note,
          res_reply.chars().take(3200).collect::<String>(),
          raw_content
        );
        let mut next_visited = visited.clone();
        next_visited.push(nk);
        self
          .run_a2a_chain(app, group_id, next_m, &next_mid, &handoff, hop_depth + 1, next_visited, None, &relayed_media, run_gen, cancel, cancel_notify)
          .await;
      }
    })
  }

  #[allow(clippy::too_many_arguments)]
  async fn run_member_turn_with_failover(
    self: &Arc<Self>,
    app: &AppHandle,
    group_id: &str,
    member: EligibleMember,
    msg_id: &str,
    raw_content: &str,
    stage_instr: Option<&str>,
    hop_depth: i32,
    auto_ch: Option<String>,
    attachments: &[GroupChatAttachment],
    run_gen: u64,
    cancel: &Arc<AtomicBool>,
    cancel_notify: &Arc<Notify>,
  ) -> Option<(EligibleMember, String)> {
    self
      .run_member_turn_with_failover_gen(
        app,
        group_id,
        member,
        msg_id,
        raw_content,
        stage_instr,
        hop_depth,
        auto_ch,
        attachments,
        run_gen,
        0,
        cancel,
        cancel_notify,
      )
      .await
  }

  #[allow(clippy::too_many_arguments)]
  async fn run_member_turn_with_failover_gen(
    self: &Arc<Self>,
    app: &AppHandle,
    group_id: &str,
    member: EligibleMember,
    msg_id: &str,
    raw_content: &str,
    stage_instr: Option<&str>,
    hop_depth: i32,
    auto_ch: Option<String>,
    attachments: &[GroupChatAttachment],
    run_gen: u64,
    expected_msg_gen: u64,
    cancel: &Arc<AtomicBool>,
    cancel_notify: &Arc<Notify>,
  ) -> Option<(EligibleMember, String)> {
    if self.is_message_turn_cancelled(group_id, msg_id, run_gen, expected_msg_gen, cancel).await {
      return None;
    }
    if let Some(reply) = self
      .run_single_member_turn(app, group_id, &member, msg_id, raw_content, stage_instr, hop_depth, attachments, run_gen, expected_msg_gen, cancel, cancel_notify)
      .await
    {
      if self.is_message_turn_cancelled(group_id, msg_id, run_gen, expected_msg_gen, cancel).await {
        return None;
      }
      let mut st = self.inner.lock().await;
      st.sticky_channel_account.insert(format!("{group_id}:{}", member.key.kind), member.key.clone());
      st.cooldown_until_ms.remove(&member.key.key_id());
      return Some((member, reply));
    }
    if self.is_message_turn_cancelled(group_id, msg_id, run_gen, expected_msg_gen, cancel).await {
      return None;
    }
    {
      let mut st = self.inner.lock().await;
      st.cooldown_until_ms.insert(member.key.key_id(), now_ms() + AUTO_ROUTE_COOLDOWN_MS);
    }
    let ch = auto_ch?;
    let next_m = {
      let mut st = self.inner.lock().await;
      if cancel.load(Ordering::SeqCst)
        || st.group_run_gen.get(group_id).copied().unwrap_or(0) != run_gen
        || st.message_turn_gen.get(msg_id).copied().unwrap_or(0) != expected_msg_gen
      {
        return None;
      }
      let g = st.store.group_chats.iter().find(|g| g.id == group_id)?.clone();
      let eligible = Self::eligible_members_locked(&st, &g);
      let picked = Self::pick_auto_channel_locked(&st, &g, &ch, &eligible, &[member.key.clone()]).ok()?;
      st.last_assigned_ms.insert(picked.key.key_id(), now_ms());
      if let Some(gr) = st.store.group_chats.iter_mut().find(|g| g.id == group_id) {
        if let Some(m) = gr.messages.iter_mut().find(|m| m.id == msg_id) {
          m.sender = Some(picked.key.clone());
          m.sender_name = picked.alias.clone();
          m.status = "queued".into();
          m.content.clear();
          m.error = None;
        }
      }
      picked
    };
    self.persist_and_emit(app).await;
    if let Some(reply2) = self
      .run_single_member_turn(app, group_id, &next_m, msg_id, raw_content, stage_instr, hop_depth, attachments, run_gen, expected_msg_gen, cancel, cancel_notify)
      .await
    {
      if self.is_message_turn_cancelled(group_id, msg_id, run_gen, expected_msg_gen, cancel).await {
        return None;
      }
      return Some((next_m, reply2));
    }
    None
  }

  #[allow(clippy::too_many_arguments)]
  async fn run_single_member_turn(
    self: &Arc<Self>,
    app: &AppHandle,
    group_id: &str,
    member: &EligibleMember,
    msg_id: &str,
    raw_content: &str,
    stage_instr: Option<&str>,
    hop_depth: i32,
    attachments: &[GroupChatAttachment],
    run_gen: u64,
    expected_msg_gen: u64,
    cancel: &Arc<AtomicBool>,
    cancel_notify: &Arc<Notify>,
  ) -> Option<String> {
    if self.is_message_turn_cancelled(group_id, msg_id, run_gen, expected_msg_gen, cancel).await {
      return None;
    }
    let busy_key = member.key.key_id();
    {
      let mut st = self.inner.lock().await;
      *st.in_flight_group_counts.entry(busy_key.clone()).or_insert(0) += 1;
      st.busy_members.insert(busy_key.clone());
      Self::apply_layout_locked(app, &mut st);
    }
    let mut acquired_active = false;
    loop {
      if self.is_message_turn_cancelled(group_id, msg_id, run_gen, expected_msg_gen, cancel).await {
        break;
      }
      let acquired = {
        let mut st = self.inner.lock().await;
        if !st.active_member_turns.contains(&busy_key) {
          st.active_member_turns.insert(busy_key.clone());
          true
        } else {
          false
        }
      };
      if acquired {
        acquired_active = true;
        break;
      }
      tokio::select! {
        _ = cancel_notify.notified() => break,
        _ = tokio::time::sleep(Duration::from_millis(250)) => {}
      }
    }

    let result = if acquired_active && !self.is_message_turn_cancelled(group_id, msg_id, run_gen, expected_msg_gen, cancel).await {
      self
        .execute_member_turn_inner(app, group_id, member, msg_id, raw_content, stage_instr, hop_depth, attachments, run_gen, expected_msg_gen, cancel, cancel_notify)
        .await
    } else {
      None
    };

    {
      let mut st = self.inner.lock().await;
      if acquired_active {
        st.active_member_turns.remove(&busy_key);
      }
      if let Some(c) = st.in_flight_group_counts.get_mut(&busy_key) {
        *c = c.saturating_sub(1);
        if *c == 0 {
          st.in_flight_group_counts.remove(&busy_key);
          st.busy_members.remove(&busy_key);
        }
      }
      Self::apply_layout_locked(app, &mut st);
    }
    result
  }

  #[allow(clippy::too_many_arguments)]
  async fn execute_member_turn_inner(
    self: &Arc<Self>,
    app: &AppHandle,
    group_id: &str,
    member: &EligibleMember,
    msg_id: &str,
    raw_content: &str,
    stage_instr: Option<&str>,
    hop_depth: i32,
    attachments: &[GroupChatAttachment],
    run_gen: u64,
    expected_msg_gen: u64,
    cancel: &Arc<AtomicBool>,
    cancel_notify: &Arc<Notify>,
  ) -> Option<String> {
    if self.is_message_turn_cancelled(group_id, msg_id, run_gen, expected_msg_gen, cancel).await {
      return None;
    }
    let (prompts, fp, sync_key, ext_agent, adapter_overrides) = {
      let st = self.inner.lock().await;
      let g = st.store.group_chats.iter().find(|g| g.id == group_id)?.clone();
      let eligible = Self::eligible_members_locked(&st, &g);
      let role = g.member_roles.iter().find(|r| r.member == member.key).map(|r| r.role.as_str()).unwrap_or("");
      let skills_fp = g.shared_skills.iter().filter(|s| s.enabled).map(|s| s.name.as_str()).collect::<Vec<_>>().join(",");
      let fp = format!("{}|{skills_fp}|{role}", g.shared_context);
      let sync_key = format!("{group_id}|{}", member.key.key_id());
      let include_k = member.key.kind != "muse" || st.group_context_synced.get(&sync_key).map(String::as_str) != Some(fp.as_str());
      let prompts = build_group_member_prompt(&g, &member.key, &member.alias, &eligible, raw_content, stage_instr, include_k, hop_depth);
      let ext = st.store.external_agents.iter().find(|e| e.id == member.key.id).cloned();
      (prompts, fp, sync_key, ext, st.store.site_adapter_overrides.clone())
    };

    self.update_msg_checked(app, group_id, msg_id, expected_msg_gen, Some("sending"), None, Some(None), false).await;

    if member.key.kind == "api" || member.key.kind == "cli" {
      let Some(ext) = ext_agent else {
        self.update_msg_checked(app, group_id, msg_id, expected_msg_gen, Some("error"), None, Some(Some("The external member has been deleted".into())), true).await;
        return None;
      };
      let (tx_partial, mut rx_partial) = tokio::sync::mpsc::unbounded_channel::<String>();
      let mgr_stream = Arc::clone(self);
      let app_stream = app.clone();
      let gid_stream = group_id.to_string();
      let mid_stream = msg_id.to_string();
      let cancel_stream = Arc::clone(cancel);
      let stream_emitter = tauri::async_runtime::spawn(async move {
        let mut last_sent = std::time::Instant::now() - Duration::from_millis(200);
        while let Some(mut latest) = rx_partial.recv().await {
          while let Ok(newer) = rx_partial.try_recv() {
            latest = newer;
          }
          if cancel_stream.load(Ordering::SeqCst) {
            break;
          }
          if last_sent.elapsed() >= Duration::from_millis(160) {
            last_sent = std::time::Instant::now();
            mgr_stream
              .update_msg_checked(&app_stream, &gid_stream, &mid_stream, expected_msg_gen, Some("streaming"), Some(latest), None, false)
              .await;
          }
        }
      });

      let mut last_partial = String::new();
      let res = if ext.kind == "openai_api" {
        match execute_openai_api_turn(&ext, &prompts.system_prompt, &prompts.user_prompt, attachments, cancel, cancel_notify, |partial| {
          last_partial = partial.clone();
          let _ = tx_partial.send(partial);
        }).await {
          Ok((reply, api_usage)) => {
            let model_name = ext.model.as_deref().unwrap_or("default");
            self.usage_tracker.record_byok(
              "group_chat",
              &ext.id,
              &ext.name,
              model_name,
              api_usage,
            );
            Ok(reply)
          }
          Err(e) => Err(e),
        }
      } else {
        execute_local_cli_turn(&ext, &prompts.combined_web_prompt, cancel, cancel_notify, |partial| {
          last_partial = partial.clone();
          let _ = tx_partial.send(partial);
        }).await
      };
      drop(tx_partial);
      let _ = stream_emitter.await;

      if self.is_message_turn_cancelled(group_id, msg_id, run_gen, expected_msg_gen, cancel).await {
        if !last_partial.trim().is_empty() {
          self.update_msg_checked(app, group_id, msg_id, expected_msg_gen, Some("stopped"), Some(last_partial), Some(None), true).await;
        }
        return None;
      }
      match res {
        Ok(reply) => {
          self.update_msg_checked(app, group_id, msg_id, expected_msg_gen, Some("done"), Some(reply.clone()), Some(None), true).await;
          return Some(reply);
        }
        Err(e) if e == "__CANCELLED__" => {
          if !last_partial.trim().is_empty() {
            self.update_msg_checked(app, group_id, msg_id, expected_msg_gen, Some("stopped"), Some(last_partial), Some(None), true).await;
          }
          return None;
        }
        Err(e) => {
          self.update_msg_checked(app, group_id, msg_id, expected_msg_gen, Some("error"), None, Some(Some(e)), true).await;
          return None;
        }
      }
    }

    let label = match self.ensure_account_view(app, &member.key.id, false).await {
      Ok(l) => l,
      Err(e) => {
        if !self.is_message_turn_cancelled(group_id, msg_id, run_gen, expected_msg_gen, cancel).await {
          self.update_msg_checked(app, group_id, msg_id, expected_msg_gen, Some("error"), None, Some(Some(e)), true).await;
        }
        return None;
      }
    };
    self.recompute_bounds(app).await;
    let Some(wv) = app.get_webview(&label) else { return None };
    let _ = wv.eval("window.__museSetBgSuspended && window.__museSetBgSuspended(false);");
    for _ in 0..40 {
      if self.is_message_turn_cancelled(group_id, msg_id, run_gen, expected_msg_gen, cancel).await {
        return None;
      }
      if self.inner.lock().await.warm_pool.get(&member.key.id).map(|e| e.ready).unwrap_or(false) {
        break;
      }
      tokio::time::sleep(Duration::from_millis(350)).await;
    }
    if self.is_message_turn_cancelled(group_id, msg_id, run_gen, expected_msg_gen, cancel).await {
      return None;
    }

    let _ = Self::eval_json(&wv, muse_scripts::WAKE_GROUP_WEBVIEW_JS).await;
    tokio::time::sleep(Duration::from_millis(380)).await;
    if self.is_message_turn_cancelled(group_id, msg_id, run_gen, expected_msg_gen, cancel).await {
      return None;
    }
    let host = wv.url().ok().and_then(|u| u.host_str().map(String::from)).unwrap_or_else(|| "muse.ai".into());
    let adapter = resolve_adapter_for_host(&adapter_overrides, &host);
    let member_key_id = member.key.key_id();

    // Prepare dedicated sub-thread via thread_bindings (reuse existing bound URL,
    // adopt a manually-parked empty formal thread, or click "New side chat").
    let mut bound_thread_url: Option<String> = {
      let st = self.inner.lock().await;
      st.store
        .group_chats
        .iter()
        .find(|g| g.id == group_id)
        .and_then(|g| g.thread_bindings.get(&member_key_id))
        .and_then(|raw| crate::group_thread::normalize_group_thread_url(raw, &adapter.thread_url_patterns))
    };
    let mut expected_new_thread = false;
    let is_muse_target = crate::group_thread::is_muse_host(&host);
    let mut side_chat_confirmed = !is_muse_target;
    let mut side_chat_fail_reason = String::new();
    let probe_js = muse_scripts::build_group_thread_probe_js(&adapter);
    if let Some(existing_bound) = bound_thread_url.clone() {
      let probe = Self::eval_json(&wv, &probe_js).await.unwrap_or(Value::Null);
      let cur_url = crate::group_thread::group_capture_thread_url(
        &wv.url().map(|u| u.to_string()).unwrap_or_default(),
        probe.get("url").and_then(|v| v.as_str()),
        true,
        &adapter.thread_url_patterns,
      )
      .or_else(|| crate::group_thread::group_probe_thread_url(&probe, &adapter.thread_url_patterns))
      .or_else(|| probe.get("url").and_then(|v| v.as_str()).map(String::from))
      .unwrap_or_else(|| wv.url().map(|u| u.to_string()).unwrap_or_default());
      if !crate::group_thread::group_bound_thread_url_mismatch(&cur_url, Some(&existing_bound)) {
        side_chat_confirmed = true;
      } else {
        let ret_js = muse_scripts::build_group_return_to_thread_js(&existing_bound);
        let mut arrived = false;
        for _ in 0..2 {
          if self.is_message_turn_cancelled(group_id, msg_id, run_gen, expected_msg_gen, cancel).await {
            return None;
          }
          let _ = Self::eval_json(&wv, &ret_js).await;
          tokio::time::sleep(Duration::from_millis(650)).await;
          let p2 = Self::eval_json(&wv, &probe_js).await.unwrap_or(Value::Null);
          let u2 = crate::group_thread::group_capture_thread_url(
            &wv.url().map(|u| u.to_string()).unwrap_or_default(),
            p2.get("url").and_then(|v| v.as_str()),
            true,
            &adapter.thread_url_patterns,
          )
          .or_else(|| crate::group_thread::group_probe_thread_url(&p2, &adapter.thread_url_patterns))
          .or_else(|| p2.get("url").and_then(|v| v.as_str()).map(String::from))
          .unwrap_or_default();
          if !crate::group_thread::group_bound_thread_url_mismatch(&u2, Some(&existing_bound)) {
            arrived = true;
            break;
          }
        }
        if !arrived {
          if let Ok(u) = Url::parse(&existing_bound) {
            if let Some(entry) = self.inner.lock().await.warm_pool.get_mut(&member.key.id) {
              entry.ready = false;
            }
            let _ = wv.navigate(u);
            for _ in 0..35 {
              if self.is_message_turn_cancelled(group_id, msg_id, run_gen, expected_msg_gen, cancel).await {
                return None;
              }
              if self.inner.lock().await.warm_pool.get(&member.key.id).map(|e| e.ready).unwrap_or(false) {
                break;
              }
              tokio::time::sleep(Duration::from_millis(350)).await;
            }
            if self.is_message_turn_cancelled(group_id, msg_id, run_gen, expected_msg_gen, cancel).await {
              return None;
            }
            tokio::time::sleep(Duration::from_millis(400)).await;
            let p_final = Self::eval_json(&wv, &probe_js).await.unwrap_or(Value::Null);
            let u_final = crate::group_thread::group_capture_thread_url(
              &wv.url().map(|u| u.to_string()).unwrap_or_default(),
              p_final.get("url").and_then(|v| v.as_str()),
              true,
              &adapter.thread_url_patterns,
            )
            .or_else(|| crate::group_thread::group_probe_thread_url(&p_final, &adapter.thread_url_patterns))
            .or_else(|| p_final.get("url").and_then(|v| v.as_str()).map(String::from))
            .unwrap_or_default();
            if !crate::group_thread::group_bound_thread_url_mismatch(&u_final, Some(&existing_bound)) {
              arrived = true;
            }
          }
        }
        if arrived {
          side_chat_confirmed = true;
        } else {
          side_chat_fail_reason = "Could not switch back to the bound dedicated side chat; sending was blocked to avoid polluting the main chat".into();
        }
      }
    } else if is_muse_target {
      // Wait for React SPA hydration during concurrent cold starts before locating side-chat controls.
      let mut probe = Value::Null;
      for _ in 0..20 {
        if self.is_message_turn_cancelled(group_id, msg_id, run_gen, expected_msg_gen, cancel).await {
          return None;
        }
        probe = Self::eval_json(&wv, &probe_js).await.unwrap_or(Value::Null);
        if probe.get("loggedOut").and_then(|b| b.as_bool()) == Some(true) {
          side_chat_fail_reason = "This account's sign-in session has expired. Go to the workspace and sign in again".into();
          break;
        }
        if probe.get("hasComposer").and_then(|b| b.as_bool()) == Some(true) {
          break;
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
      }
      if self.is_message_turn_cancelled(group_id, msg_id, run_gen, expected_msg_gen, cancel).await {
        return None;
      }
      if side_chat_fail_reason.is_empty() {
        if let Some(adopted) = crate::group_thread::can_adopt_current_empty_thread(&probe, &adapter.thread_url_patterns) {
          bound_thread_url = Some(adopted.clone());
          {
            let mut st = self.inner.lock().await;
            if let Some(g) = st.store.group_chats.iter_mut().find(|g| g.id == group_id) {
              g.thread_bindings.insert(member_key_id.clone(), adopted);
            }
          }
          let _ = self.persist_and_emit(app).await;
          side_chat_confirmed = true;
        } else {
          let before_formal = crate::group_thread::group_probe_thread_url(&probe, &adapter.thread_url_patterns);
          let new_click_js = muse_scripts::build_group_new_thread_click_js(&adapter);
          for attempt in 0..4 {
            if self.is_message_turn_cancelled(group_id, msg_id, run_gen, expected_msg_gen, cancel).await {
              return None;
            }
            if attempt > 0 {
              let _ = Self::eval_json(&wv, muse_scripts::RELAY_OPEN_SIDE_CHATS_JS).await;
              tokio::time::sleep(Duration::from_millis(650)).await;
            }
            let mut click_res = Self::eval_json(&wv, &new_click_js).await.unwrap_or(Value::Null);
            if click_res.get("clicked").and_then(|b| b.as_bool()) != Some(true) {
              let _ = Self::eval_json(&wv, muse_scripts::RELAY_OPEN_SIDE_CHATS_JS).await;
              tokio::time::sleep(Duration::from_millis(550)).await;
              click_res = Self::eval_json(&wv, &new_click_js).await.unwrap_or(Value::Null);
            }
            if click_res.get("clicked").and_then(|b| b.as_bool()) == Some(true) {
              expected_new_thread = true;
              for _ in 0..10 {
                if self.is_message_turn_cancelled(group_id, msg_id, run_gen, expected_msg_gen, cancel).await {
                  return None;
                }
                tokio::time::sleep(Duration::from_millis(350)).await;
                let p2 = Self::eval_json(&wv, &probe_js).await.unwrap_or(Value::Null);
                let after_formal = crate::group_thread::group_probe_thread_url(&p2, &adapter.thread_url_patterns);
                let has_comp = p2.get("hasComposer").and_then(|b| b.as_bool()).unwrap_or(false);
                if let Some(new_u) = after_formal {
                  if Some(&new_u) != before_formal.as_ref() {
                    bound_thread_url = Some(new_u.clone());
                    {
                      let mut st = self.inner.lock().await;
                      if let Some(g) = st.store.group_chats.iter_mut().find(|g| g.id == group_id) {
                        g.thread_bindings.insert(member_key_id.clone(), new_u);
                      }
                    }
                    let _ = self.persist_and_emit(app).await;
                    side_chat_confirmed = true;
                    break;
                  }
                }
                let cur_path = p2.get("pathname").and_then(|s| s.as_str()).unwrap_or("").to_lowercase();
                if has_comp && (cur_path.contains("/new") || cur_path.contains("/draft")) {
                  side_chat_confirmed = true;
                  break;
                }
              }
            }
            if side_chat_confirmed {
              break;
            }
            tokio::time::sleep(Duration::from_millis(700)).await;
          }
          if !side_chat_confirmed {
            side_chat_fail_reason = "Dedicated side chat creation was not confirmed (the page may not have finished loading during a concurrent cold start); sending was blocked to avoid polluting the main chat. Warm up first or click retry".into();
          }
        }
      }
    }

    if self.is_message_turn_cancelled(group_id, msg_id, run_gen, expected_msg_gen, cancel).await {
      return None;
    }
    if is_muse_target && !side_chat_confirmed {
      let err_text = if side_chat_fail_reason.is_empty() {
        "Dedicated side chat isolation check failed; sending was blocked to avoid polluting the main chat".to_string()
      } else {
        side_chat_fail_reason
      };
      let fail_status = if err_text.contains("sign-in session has expired") { "needs_auth" } else { "error" };
      self.update_msg_checked(app, group_id, msg_id, expected_msg_gen, Some(fail_status), None, Some(Some(err_text)), true).await;
      return None;
    }

    let job_id = format!("job_{}", &uuid::Uuid::new_v4().to_string()[..8]);
    // Rebuilt per attempt: the binding is captured while polling, so a retry must use the current thread.
    let build_group_send_js = |recover_only: bool, recover_last_text: &str, bound_url: Option<&str>| -> String {
      let req_tid = if is_muse_target {
        Some(
          bound_url
            .and_then(crate::group_thread::group_thread_id_from_url)
            .unwrap_or_default(),
        )
      } else {
        None
      };
      muse_scripts::build_group_send_js_with_recovery(
        &adapter,
        &job_id,
        &prompts.combined_web_prompt,
        attachments,
        recover_only,
        recover_last_text,
        req_tid.as_deref(),
      )
    };

    let mut send_obj = Value::Null;
    for attempt in 0..20 {
      if self.is_message_turn_cancelled(group_id, msg_id, run_gen, expected_msg_gen, cancel).await {
        return None;
      }
      let attempt_send_js = build_group_send_js(false, "", bound_thread_url.as_deref());
      if let Some(v) = Self::eval_json(&wv, &attempt_send_js).await {
        let ok = v.get("ok").and_then(|b| b.as_bool()).unwrap_or(false);
        let st = v.get("status").and_then(|s| s.as_str()).unwrap_or("error").to_string();
        send_obj = v;
        if ok || (st != "no_composer" && st != "retry_soon") || attempt == 19 {
          break;
        }
      }
      tokio::time::sleep(Duration::from_millis(500)).await;
    }

    if self.is_message_turn_cancelled(group_id, msg_id, run_gen, expected_msg_gen, cancel).await {
      return None;
    }
    if send_obj.get("ok").and_then(|b| b.as_bool()) != Some(true) {
      let st = send_obj.get("status").and_then(|s| s.as_str()).unwrap_or("error");
      let final_st = if st == "needs_auth" || st == "logged_out" { "needs_auth" } else { "error" };
      let err = send_obj.get("error").and_then(|s| s.as_str()).unwrap_or("Send failed").to_string();
      self.update_msg_checked(app, group_id, msg_id, expected_msg_gen, Some(final_st), None, Some(Some(err)), true).await;
      return None;
    }

    {
      self.inner.lock().await.group_context_synced.insert(sync_key, fp);
    }
    self.update_msg_checked(app, group_id, msg_id, expected_msg_gen, Some("streaming"), Some(String::new()), Some(None), false).await;

    let mut last_real = String::new();
    let mut last_disp = String::new();
    let mut bound_locked_or_sampled = false;
    let mut mismatch_since: Option<std::time::Instant> = None;
    let mut return_attempts: u32 = 0;
    let mut last_return_attempt_at: Option<std::time::Instant> = None;
    let mut navigate_recovery_done = false;
    let mut send_retries: u32 = 0;
    let mut sending_stall_reconcile_done = false;

    for _ in 0..700 {
      tokio::time::sleep(Duration::from_millis(450)).await;
      if self.is_message_turn_cancelled(group_id, msg_id, run_gen, expected_msg_gen, cancel).await {
        if !last_real.is_empty() {
          self.update_msg_checked(app, group_id, msg_id, expected_msg_gen, Some("stopped"), Some(last_real), Some(None), true).await;
        }
        return None;
      }
      let poll_js = muse_scripts::build_group_poll_js(
        &adapter,
        &job_id,
        &member.alias,
        bound_thread_url.as_deref(),
        expected_new_thread,
      );
      let Some(p) = Self::eval_json(&wv, &poll_js).await else { continue };
      if self.is_message_turn_cancelled(group_id, msg_id, run_gen, expected_msg_gen, cancel).await {
        return None;
      }
      let state = p.get("state").and_then(|s| s.as_str()).unwrap_or("streaming");
      let transient = p.get("transient").and_then(|b| b.as_bool()).unwrap_or(false);
      let txt = p.get("text").and_then(|s| s.as_str()).unwrap_or("").trim().to_string();
      let diag = p.get("diag");
      let js_location_href = diag.and_then(|d| d.get("locationHref")).and_then(|v| v.as_str());
      let js_thread_id = diag
        .and_then(|d| d.get("jsThreadId"))
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty());
      let anchor_confirmed = diag.and_then(|d| d.get("anchorConfirmed")).and_then(|v| v.as_bool()).unwrap_or(false);
      let anchor_evidence = diag.and_then(|d| d.get("anchorEvidence")).and_then(|v| v.as_str());
      let js_url_mismatch = diag.and_then(|d| d.get("jsUrlMismatch")).and_then(|v| v.as_bool()).unwrap_or(false);
      let js_url_match = diag.and_then(|d| d.get("urlMatch")).and_then(|v| v.as_bool()) == Some(true);
      let delivery_ev = diag.and_then(|d| d.get("deliveryEvidence")).and_then(|v| v.as_str()).unwrap_or("");
      let strong_delivery = delivery_ev == "user_turn_formal_thread" || delivery_ev == "strong_placeholder";
      let status_sending = diag.and_then(|d| d.get("statusTextKind")).and_then(|v| v.as_str()) == Some("sending");
      let sending_status_ms = diag.and_then(|d| d.get("sendingStatusMs")).and_then(|v| v.as_u64()).unwrap_or(0);
      let candidate_length = diag.and_then(|d| d.get("candidateLength")).and_then(|v| v.as_u64()).unwrap_or(0);
      let assistant_turn_present = diag.and_then(|d| d.get("assistantTurnPresent")).and_then(|v| v.as_bool()).unwrap_or(false);
      let still_unsent = diag.and_then(|d| d.get("stillUnsent")).and_then(|v| v.as_bool());
      let composer_has_prompt = diag.and_then(|d| d.get("composerHasPrompt")).and_then(|v| v.as_bool());
      let new_thread_created = diag.and_then(|d| d.get("newThreadCreated")).and_then(|v| v.as_bool()).unwrap_or(false);
      let signals: Vec<&str> = diag
        .and_then(|d| d.get("signals"))
        .and_then(|v| v.as_array())
        .map(|arr| arr.iter().filter_map(|x| x.as_str()).collect())
        .unwrap_or_default();
      let strong_generating = signals.iter().any(|s| matches!(*s, "stop_selector" | "stop_label" | "composer_stop_icon"));
      let network_active = signals.iter().any(|s| *s == "network");

      let wv_url = wv.url().map(|u| u.to_string()).unwrap_or_default();
      let bound_id = bound_thread_url.as_deref().and_then(crate::group_thread::group_thread_id_from_url);
      let stale_recovery = crate::group_thread::group_stale_bound_recovery(
        expected_new_thread,
        bound_id.as_deref(),
        js_thread_id,
        anchor_confirmed,
        anchor_evidence,
        bound_locked_or_sampled,
      );

      // Capture formal dedicated thread URL (JS location.href fallback avoids stale wv.url())
      if bound_thread_url.is_none() || stale_recovery {
        if let Some(captured) = crate::group_thread::group_capture_thread_url(
          &wv_url,
          js_location_href,
          anchor_confirmed || stale_recovery,
          &adapter.thread_url_patterns,
        ) {
          if bound_thread_url.as_deref() != Some(captured.as_str()) {
            bound_thread_url = Some(captured.clone());
            {
              let mut st = self.inner.lock().await;
              if let Some(g) = st.store.group_chats.iter_mut().find(|g| g.id == group_id) {
                g.thread_bindings.insert(member_key_id.clone(), captured);
              }
            }
            let _ = self.persist_and_emit(app).await;
          }
        }
      }

      let bound_id_now = bound_thread_url.as_deref().and_then(crate::group_thread::group_thread_id_from_url);
      let manager_mismatch = crate::group_thread::group_bound_thread_url_mismatch(&wv_url, bound_thread_url.as_deref());
      let manager_match = bound_thread_url.is_some() && !manager_mismatch;
      let diff_formal = bound_id_now.is_some() && js_thread_id.is_some() && bound_id_now.as_deref() != js_thread_id;
      let anchor_trusted = anchor_confirmed && !diff_formal;
      if anchor_trusted && bound_id_now.is_some() {
        bound_locked_or_sampled = true;
      }

      let mismatch_blocked = crate::group_thread::group_url_mismatch_blocked(
        manager_mismatch,
        manager_match,
        js_url_mismatch,
        js_url_match,
        anchor_trusted,
        bound_id_now.as_deref(),
        js_thread_id,
        stale_recovery,
      );

      if mismatch_blocked && state != "done" {
        let since = *mismatch_since.get_or_insert_with(std::time::Instant::now);
        let mismatch_ms = since.elapsed().as_millis();
        if crate::group_thread::group_mismatch_preserved_done(mismatch_ms, last_real.len()) {
          self.usage_tracker.record_muse_turn(&member.key.id, &member.alias, &prompts.combined_web_prompt, &last_real);
          self.update_msg_checked(app, group_id, msg_id, expected_msg_gen, Some("done"), Some(last_real.clone()), Some(None), true).await;
          return Some(last_real);
        }
        let is_fg = self.inner.lock().await.warm_pool.get(&member.key.id).map(|e| e.is_foreground).unwrap_or(false);
        let action = crate::group_thread::group_mismatch_action(
          is_fg,
          mismatch_ms,
          return_attempts,
          navigate_recovery_done,
          !last_real.is_empty(),
        );
        match action {
          "return" => {
            let cooldown_ok = last_return_attempt_at
              .map(|t| t.elapsed().as_millis() >= 5_000)
              .unwrap_or(true);
            if cooldown_ok {
              if let Some(ref bu) = bound_thread_url {
                return_attempts += 1;
                last_return_attempt_at = Some(std::time::Instant::now());
                let ret_js = muse_scripts::build_group_return_to_thread_js(bu);
                let _ = Self::eval_json(&wv, &ret_js).await;
              }
            }
          }
          "navigate_recover" => {
            if let Some(ref bu) = bound_thread_url {
              navigate_recovery_done = true;
              if let Ok(u) = Url::parse(bu) {
                if let Some(entry) = self.inner.lock().await.warm_pool.get_mut(&member.key.id) {
                  entry.ready = false;
                }
                let _ = wv.navigate(u);
                for _ in 0..35 {
                  if self.is_message_turn_cancelled(group_id, msg_id, run_gen, expected_msg_gen, cancel).await {
                    return None;
                  }
                  if self.inner.lock().await.warm_pool.get(&member.key.id).map(|e| e.ready).unwrap_or(false) {
                    break;
                  }
                  tokio::time::sleep(Duration::from_millis(350)).await;
                }
                let rec_js = build_group_send_js(true, &last_real, bound_thread_url.as_deref());
                let _ = Self::eval_json(&wv, &rec_js).await;
              }
            }
          }
          "error_foreground" | "error_background" => {
            self.update_msg_checked(
              app,
              group_id,
              msg_id,
              expected_msg_gen,
              Some("error"),
              Some(last_real),
              Some(Some("The member page has navigated away from the dedicated side chat. Switch back to the original chat and retry".into())),
              true,
            )
            .await;
            return None;
          }
          _ => {}
        }
        continue;
      } else {
        mismatch_since = None;
      }

      if state == "sending_stall_reconcile"
        || crate::group_thread::group_sending_stall_action(
          strong_delivery,
          status_sending,
          sending_status_ms,
          candidate_length,
          assistant_turn_present,
          network_active,
          sending_stall_reconcile_done,
        ) != "wait_generating"
      {
        let stall_act = crate::group_thread::group_sending_stall_action(
          strong_delivery,
          status_sending,
          sending_status_ms,
          candidate_length,
          assistant_turn_present,
          network_active,
          sending_stall_reconcile_done,
        );
        if stall_act == "reconcile_reload" {
          sending_stall_reconcile_done = true;
          self.update_msg_checked(app, group_id, msg_id, expected_msg_gen, Some("streaming"), Some("Possibly stuck sending; reloading to confirm…".into()), None, false).await;
          let target_url = bound_thread_url.clone().or_else(|| Some(wv_url.clone()));
          if let Some(u) = target_url.and_then(|s| Url::parse(&s).ok()) {
            if let Some(entry) = self.inner.lock().await.warm_pool.get_mut(&member.key.id) {
              entry.ready = false;
            }
            let _ = wv.navigate(u);
            for _ in 0..35 {
              if self.is_message_turn_cancelled(group_id, msg_id, run_gen, expected_msg_gen, cancel).await {
                return None;
              }
              if self.inner.lock().await.warm_pool.get(&member.key.id).map(|e| e.ready).unwrap_or(false) {
                break;
              }
              tokio::time::sleep(Duration::from_millis(350)).await;
            }
            tokio::time::sleep(Duration::from_millis(500)).await;
            let rec_js = build_group_send_js(true, &last_real, bound_thread_url.as_deref());
            let rec_res = Self::eval_json(&wv, &rec_js).await.unwrap_or(Value::Null);
            if rec_res.get("status").and_then(|s| s.as_str()) == Some("recover_anchor_not_found") {
              let retry_js = build_group_send_js(false, "", bound_thread_url.as_deref());
              let _ = Self::eval_json(&wv, &retry_js).await;
            }
          }
          continue;
        } else if stall_act == "error_sending_stall" {
          self.update_msg_checked(
            app,
            group_id,
            msg_id,
            expected_msg_gen,
            Some("error"),
            Some(last_real),
            Some(Some("The message remains stuck in \"still sending\" (sending_stall_confirmed). Go to that account's page, check the network, and retry".into())),
            true,
          )
          .await;
          return None;
        } else if state == "sending_stall_reconcile" {
          continue;
        }
      }

      if state == "stalled_retry" {
        let retry_act = crate::group_thread::group_stalled_retry_action(
          strong_delivery,
          anchor_confirmed,
          strong_generating,
          still_unsent,
          composer_has_prompt,
          candidate_length,
          send_retries,
          expected_new_thread,
          new_thread_created,
          status_sending,
        );
        if retry_act == "retry_send" {
          send_retries += 1;
          let retry_js = build_group_send_js(false, "", bound_thread_url.as_deref());
          let _ = Self::eval_json(&wv, &retry_js).await;
          continue;
        } else if retry_act == "error_still_unsent" {
          self.update_msg_checked(
            app,
            group_id,
            msg_id,
            expected_msg_gen,
            Some("error"),
            Some(last_real),
            Some(Some("The message could not be sent automatically. Go to that account's page and check the composer or network, then retry".into())),
            true,
          )
          .await;
          return None;
        }
        continue;
      }

      if state == "streaming" {
        if !transient && !txt.is_empty() {
          bound_locked_or_sampled = true;
          last_real = txt.clone();
          if txt != last_disp {
            last_disp = txt.clone();
            self.update_msg_checked(app, group_id, msg_id, expected_msg_gen, Some("streaming"), Some(txt), None, false).await;
          }
        } else if transient && last_real.is_empty() && !txt.is_empty() && txt != last_disp {
          last_disp = txt.clone();
          self.update_msg_checked(app, group_id, msg_id, expected_msg_gen, Some("streaming"), Some(txt), None, false).await;
        }
      } else if state == "done" {
        let final_txt = if !txt.is_empty() { txt } else { last_real };
        self.usage_tracker.record_muse_turn(
          &member.key.id,
          &member.alias,
          &prompts.combined_web_prompt,
          &final_txt,
        );
        self.update_msg_checked(app, group_id, msg_id, expected_msg_gen, Some("done"), Some(final_txt.clone()), Some(None), true).await;
        return Some(final_txt);
      } else {
        let final_st = if state == "needs_auth" { "needs_auth" } else { "error" };
        let err = p.get("error").and_then(|s| s.as_str()).unwrap_or("Reply error").to_string();
        self.update_msg_checked(app, group_id, msg_id, expected_msg_gen, Some(final_st), Some(last_real), Some(Some(err)), true).await;
        return None;
      }
    }
    if self.is_message_turn_cancelled(group_id, msg_id, run_gen, expected_msg_gen, cancel).await {
      return None;
    }
    if !last_real.is_empty() {
      self.update_msg_checked(app, group_id, msg_id, expected_msg_gen, Some("done"), Some(last_real.clone()), Some(None), true).await;
      return Some(last_real);
    }
    self.update_msg_checked(app, group_id, msg_id, expected_msg_gen, Some("error"), Some(String::new()), Some(Some("Timed out waiting for a reply".into())), true).await;
    None
  }

  pub async fn set_relay_state(&self, app: &AppHandle, next: RelayState) {
    {
      let mut st = self.inner.lock().await;
      st.relay_state = next;
    }
    self.emit_snapshot(app).await;
  }

  pub async fn update_relay_state<F>(&self, app: &AppHandle, f: F)
  where
    F: FnOnce(&mut RelayState),
  {
    {
      let mut st = self.inner.lock().await;
      f(&mut st.relay_state);
    }
    self.emit_snapshot(app).await;
  }

  // ---- Mobile Relay Transfer & Skills ----

  /// Validates and starts a mobile-initiated chat Transfer as a background
  /// job, returning immediately with the job payload. The phone polls
  /// relay.transferStatus for stage/final updates, because the desktop
  /// flow (export generation, download, import) runs far longer than one
  /// RPC timeout. The shared transfer_in_progress guard is claimed here,
  /// synchronously, so desktop Transfer/Skills cannot interleave.
  async fn start_relay_transfer(
    self: &Arc<Self>,
    app: &AppHandle,
    params: &Value,
  ) -> Result<Value, String> {
    let source_id = params
      .get("sourceAccountId")
      .and_then(|v| v.as_str())
      .unwrap_or("")
      .trim()
      .to_string();
    let target_id = params
      .get("targetAccountId")
      .and_then(|v| v.as_str())
      .unwrap_or("")
      .trim()
      .to_string();
    let payload = {
      let mut st = self.inner.lock().await;
      let source = st
        .store
        .accounts
        .iter()
        .find(|a| a.id == source_id)
        .cloned()
        .ok_or_else(|| {
          "Transfer failed: the source account was not found on your computer. Nothing was switched."
            .to_string()
        })?;
      let target = st
        .store
        .accounts
        .iter()
        .find(|a| a.id == target_id)
        .cloned()
        .ok_or_else(|| {
          "Transfer failed: the target account was not found on your computer. Nothing was switched."
            .to_string()
        })?;
      if target.id == source.id {
        return Err(
          "Transfer failed: choose a different account to transfer this chat to. Nothing was switched."
            .into(),
        );
      }
      if source.auth_state == "logged_out" {
        return Err(format!(
          "Transfer failed: account \"{}\" is signed out on your computer. Sign in to it first; nothing was switched.",
          source.alias
        ));
      }
      if target.auth_state == "logged_out" {
        return Err(format!(
          "Transfer failed: target account \"{}\" is signed out on your computer. Sign in to it first; nothing was switched.",
          target.alias
        ));
      }
      if st.transfer_in_progress {
        return Err(
          "A chat transfer is already in progress on your computer; wait for it to finish before starting another."
            .into(),
        );
      }
      if st.attach_skills_in_progress {
        return Err(
          "Skills are being attached to a chat on your computer; wait for that to finish before starting a transfer."
            .into(),
        );
      }
      st.transfer_in_progress = true;
      Self::begin_transfer_job_locked(
        &mut st,
        Some(source.id.clone()),
        &target.id,
        Some(target.alias.clone()),
      );
      Self::transfer_job_json(&st.transfer_job)
    };
    let mgr = Arc::clone(self);
    let app_c = app.clone();
    tauri::async_runtime::spawn(async move {
      mgr.run_relay_transfer(app_c, source_id, target_id).await;
    });
    Ok(payload)
  }

  /// Background body of a relay Transfer: bring the source account to the
  /// desktop foreground first (the desktop flow operates on the active
  /// account's current chat, which is the chat the phone is showing), then
  /// run the exact desktop transfer flow with the guard already claimed.
  async fn run_relay_transfer(
    self: Arc<Self>,
    app: AppHandle,
    source_id: String,
    target_id: String,
  ) {
    let result: Result<Value, String> = async {
      let (source_alias, needs_select) = {
        let st = self.inner.lock().await;
        let alias = st
          .store
          .accounts
          .iter()
          .find(|a| a.id == source_id)
          .map(|a| a.alias.clone())
          .unwrap_or_else(|| "the source account".to_string());
        let needs = st.active_account_id.as_deref() != Some(source_id.as_str())
          || !st.warm_pool.contains_key(&source_id);
        (alias, needs)
      };
      if needs_select {
        Box::pin(self.dispatch(&app, "selectAccount", vec![json!(source_id.clone())])).await?;
      }
      self
        .set_transfer_notice(
          &app,
          format!("Transfer: preparing \"{source_alias}\" on your computer…"),
        )
        .await;
      // Give a cold/woken view a bounded chance to finish loading before
      // the export prompt is injected; the desktop flow's own retries and
      // errors take over after that.
      for _ in 0..40 {
        let ready = self
          .inner
          .lock()
          .await
          .warm_pool
          .get(&source_id)
          .map(|e| e.ready)
          .unwrap_or(false);
        if ready {
          break;
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
      }
      let source_open = {
        let st = self.inner.lock().await;
        st.active_account_id.as_deref() == Some(source_id.as_str())
          && st.warm_pool.contains_key(&source_id)
      };
      if !source_open {
        Err(
          "Transfer failed: the source account view could not be opened on your computer. Nothing was switched."
            .to_string(),
        )
      } else {
        self
          .transfer_chat_to_account(&app, &target_id, true)
          .await
      }
    }
    .await;
    if let Err(message) = result {
      // transfer_chat_to_account releases the guard and records failures
      // once validation has passed; preparation/validation failures land
      // here with the guard still claimed and the job still running.
      let mut st = self.inner.lock().await;
      if st
        .transfer_job
        .as_ref()
        .map(|job| job.status == "running")
        .unwrap_or(false)
      {
        Self::finish_transfer_job_locked(&mut st, "failed", &message);
        st.notice = Some(message);
      }
      st.transfer_in_progress = false;
      drop(st);
      self.emit_snapshot(&app).await;
    }
  }

  /// Skill Library summary for the phone picker. Content is deliberately
  /// not sent: attaching happens on the desktop, which already has it.
  fn relay_skill_summary(sk: &SkillRecord) -> Value {
    json!({
      "id": sk.id,
      "name": sk.name,
      "slug": sk.slug,
      "description": sk.description,
      "category": sk.category,
      "enabled": sk.enabled,
      "scope": sk.scope,
    })
  }

  async fn relay_skills_payload(&self) -> Value {
    let st = self.inner.lock().await;
    json!({
      "skills": st.store.skills.iter().map(Self::relay_skill_summary).collect::<Vec<_>>(),
    })
  }

  /// Imports one skill file picked on the phone into the desktop Skill
  /// Library, using the same parser and slug-upsert as the desktop
  /// "Import SKILL.md" action, then returns the refreshed library.
  async fn import_relay_skill(
    self: &Arc<Self>,
    app: &AppHandle,
    params: &Value,
  ) -> Result<Value, String> {
    let filename = params
      .get("filename")
      .and_then(|v| v.as_str())
      .unwrap_or("")
      .trim()
      .to_string();
    let content = params
      .get("content")
      .and_then(|v| v.as_str())
      .unwrap_or("")
      .to_string();
    let lower = filename.to_ascii_lowercase();
    if !(lower.ends_with(".md") || lower.ends_with(".markdown") || lower.ends_with(".txt")) {
      return Err("Choose a SKILL.md (or .md / .markdown / .txt) skill file to import.".into());
    }
    if content.trim().is_empty() {
      return Err("That skill file is empty.".into());
    }
    if content.chars().count() > 256 * 1024 {
      return Err("That skill file is larger than 256 KB; trim it before importing.".into());
    }
    let base = filename
      .rsplit(['/', '\\'])
      .next()
      .unwrap_or("")
      .to_string();
    let stem = base
      .rsplit_once('.')
      .map(|(stem, _)| stem.to_string())
      .unwrap_or_else(|| base.clone());
    let fallback_name = if stem.is_empty() || stem.eq_ignore_ascii_case("skill") {
      "Imported skill".to_string()
    } else {
      stem
    };
    let rec = parse_skill_markdown(&content, &fallback_name, None);
    if rec.content.trim().is_empty() {
      return Err(format!(
        "Skill \"{}\" is missing its instruction body.",
        rec.name
      ));
    }
    let skill_json = Self::relay_skill_summary(&rec);
    let rec_name = rec.name.clone();
    {
      let mut st = self.inner.lock().await;
      if let Some(idx) = st.store.skills.iter().position(|s| s.slug == rec.slug) {
        st.store.skills[idx] = rec;
      } else {
        st.store.skills.insert(0, rec);
      }
      st.notice = Some(format!(
        "Imported SKILL.md file from mobile: \"{rec_name}\""
      ));
    }
    self.sync_plugins_to_all(app).await;
    let _ = self.persist_and_emit(app).await;
    let mut payload = self.relay_skills_payload().await;
    if let Some(obj) = payload.as_object_mut() {
      obj.insert("ok".into(), json!(true));
      obj.insert("imported".into(), json!(1));
      obj.insert("skill".into(), skill_json);
    }
    Ok(payload)
  }

  /// Attaches library skills to the chat the phone is showing. The desktop
  /// attach flow operates on the active account, so the requested account
  /// is brought to the desktop foreground first when needed.
  async fn attach_relay_skills(
    self: &Arc<Self>,
    app: &AppHandle,
    params: &Value,
  ) -> Result<Value, String> {
    let account_id = params
      .get("accountId")
      .and_then(|v| v.as_str())
      .unwrap_or("")
      .trim()
      .to_string();
    let raw_ids = params
      .get("skillIds")
      .and_then(|v| v.as_array())
      .cloned()
      .unwrap_or_default();
    let mut ids: Vec<String> = Vec::new();
    for raw in &raw_ids {
      let id = raw
        .as_str()
        .ok_or_else(|| "Skill IDs must be strings.".to_string())?
        .trim()
        .to_string();
      if !id.is_empty() && !ids.contains(&id) {
        ids.push(id);
      }
    }
    if ids.is_empty() {
      return Err("Select at least one skill to attach.".into());
    }
    if ids.len() > MAX_SKILLS_PER_ATTACH {
      return Err(format!(
        "Attach at most {MAX_SKILLS_PER_ATTACH} skills at a time (you selected {}).",
        ids.len()
      ));
    }
    let needs_select = {
      let st = self.inner.lock().await;
      let account = st
        .store
        .accounts
        .iter()
        .find(|a| a.id == account_id)
        .ok_or_else(|| "Account not found on your computer. Refresh and try again.".to_string())?;
      if account.auth_state == "logged_out" {
        return Err(format!(
          "Account \"{}\" is signed out on your computer. Sign in to it first, then attach skills.",
          account.alias
        ));
      }
      if st.transfer_in_progress {
        return Err(
          "A chat transfer is in progress on your computer; wait for it to finish before attaching skills."
            .into(),
        );
      }
      if st.attach_skills_in_progress {
        return Err(
          "Skills are already being attached on your computer; wait for that to finish first."
            .into(),
        );
      }
      st.active_account_id.as_deref() != Some(account_id.as_str())
        || !st.warm_pool.contains_key(&account_id)
    };
    if needs_select {
      Box::pin(self.dispatch(app, "selectAccount", vec![json!(account_id.clone())])).await?;
    }
    for _ in 0..40 {
      let ready = self
        .inner
        .lock()
        .await
        .warm_pool
        .get(&account_id)
        .map(|e| e.ready)
        .unwrap_or(false);
      if ready {
        break;
      }
      tokio::time::sleep(Duration::from_millis(250)).await;
    }
    let mut result = self
      .attach_skills_to_active_chat(app, &json!(ids))
      .await?;
    if let Some(obj) = result.as_object_mut() {
      obj.insert("accountId".into(), json!(account_id));
    }
    Ok(result)
  }

  fn is_private_or_reserved_ip_host(raw_host: &str) -> bool {
    let trimmed = raw_host.trim_matches(|c| c == '[' || c == ']');
    if let Ok(ip) = trimmed.parse::<std::net::IpAddr>() {
      return match ip {
        std::net::IpAddr::V4(v4) => {
          let o = v4.octets();
          v4.is_private()
            || v4.is_loopback()
            || v4.is_link_local()
            || v4.is_broadcast()
            || v4.is_documentation()
            || v4.is_unspecified()
            || v4.is_multicast()
            || o[0] == 0
            || (o[0] == 100 && (64..=127).contains(&o[1]))
            || o[0] >= 224
        }
        std::net::IpAddr::V6(v6) => {
          let segs = v6.segments();
          let is_ula = (segs[0] & 0xfe00) == 0xfc00;
          let is_link_local = (segs[0] & 0xffc0) == 0xfe80;
          v6.is_loopback()
            || v6.is_unspecified()
            || v6.is_multicast()
            || is_ula
            || is_link_local
            || v6.to_ipv4_mapped().is_some()
        }
      };
    }
    false
  }

  fn shared_relay_media_client() -> Option<&'static reqwest::Client> {
    static CLIENT: std::sync::OnceLock<Option<reqwest::Client>> = std::sync::OnceLock::new();
    CLIENT
      .get_or_init(|| {
        reqwest::Client::builder()
          .timeout(Duration::from_millis(3000))
          .redirect(reqwest::redirect::Policy::none())
          .build()
          .ok()
      })
      .as_ref()
  }

  async fn fetch_relay_image_as_data_url(&self, raw_url: &str) -> Option<String> {
    if let Ok(cache) = self.relay_media_cache.lock() {
      if let Some(hit) = cache.get(raw_url) {
        return Some(hit.clone());
      }
    }
    if !raw_url.starts_with("https://") {
      return None;
    }
    let parsed = reqwest::Url::parse(raw_url).ok()?;
    let host = parsed.host_str()?.to_ascii_lowercase();
    if host.is_empty()
      || host == "localhost"
      || host.ends_with(".localhost")
      || host.ends_with(".local")
      || Self::is_private_or_reserved_ip_host(&host)
    {
      return None;
    }
    let client = Self::shared_relay_media_client()?;
    let mut resp = client
      .get(parsed)
      .header("Referer", "https://muse.ai/")
      .send()
      .await
      .ok()?;
    if !resp.status().is_success() {
      return None;
    }
    let mime = resp
      .headers()
      .get(reqwest::header::CONTENT_TYPE)
      .and_then(|v| v.to_str().ok())
      .unwrap_or("")
      .split(';')
      .next()
      .unwrap_or("")
      .trim()
      .to_ascii_lowercase();
    if !matches!(
      mime.as_str(),
      "image/jpeg" | "image/png" | "image/webp" | "image/gif"
    ) {
      return None;
    }
    const MAX_BYTES: usize = 260_000;
    if let Some(cl) = resp.content_length() {
      if cl > MAX_BYTES as u64 {
        return None;
      }
    }
    let mut bytes = Vec::with_capacity(64 * 1024);
    while let Some(chunk) = resp.chunk().await.ok()? {
      if bytes.len().saturating_add(chunk.len()) > MAX_BYTES {
        return None;
      }
      bytes.extend_from_slice(&chunk);
    }
    if bytes.is_empty() {
      return None;
    }
    use base64::Engine;
    let data_url = format!(
      "data:{mime};base64,{}",
      base64::engine::general_purpose::STANDARD.encode(&bytes)
    );
    if let Ok(mut cache) = self.relay_media_cache.lock() {
      if cache.len() >= 60 {
        cache.clear();
      }
      cache.insert(raw_url.to_string(), data_url.clone());
    }
    Some(data_url)
  }

  async fn inline_relay_media_images(&self, messages_val: &mut Value) {
    let Some(msgs) = messages_val.as_array_mut() else {
      return;
    };
    let start = msgs.len().saturating_sub(12);
    let mut fetched = 0usize;
    for msg in msgs[start..].iter_mut().rev() {
      if let Some(imgs) = msg.get_mut("images").and_then(|v| v.as_array_mut()) {
        for slot in imgs.iter_mut() {
          if let Some(u) = slot.as_str().map(String::from) {
            if u.starts_with("https://") {
              let cached = self
                .relay_media_cache
                .lock()
                .ok()
                .and_then(|c| c.get(&u).cloned());
              if let Some(hit) = cached {
                *slot = Value::String(hit);
              } else if fetched < 6 {
                fetched += 1;
                if let Some(inlined) = self.fetch_relay_image_as_data_url(&u).await {
                  *slot = Value::String(inlined);
                }
              }
            }
          }
        }
      }
      if let Some(vids) = msg.get_mut("videos").and_then(|v| v.as_array_mut()) {
        for v in vids.iter_mut() {
          if let Some(poster) = v.get("poster").and_then(|p| p.as_str()).map(String::from) {
            if poster.starts_with("https://") {
              let cached = self
                .relay_media_cache
                .lock()
                .ok()
                .and_then(|c| c.get(&poster).cloned());
              if let Some(hit) = cached {
                v["poster"] = Value::String(hit);
              } else if fetched < 6 {
                fetched += 1;
                if let Some(inlined) = self.fetch_relay_image_as_data_url(&poster).await {
                  v["poster"] = Value::String(inlined);
                }
              }
            }
          }
        }
      }
    }
  }

  pub async fn handle_relay_rpc(
    self: &Arc<Self>,
    app: &AppHandle,
    method: &str,
    params: Value,
  ) -> Result<Value, String> {
    match method {
      "relay.snapshot" => {
        let st = self.inner.lock().await;
        let acc_list: Vec<Value> = st
          .store
          .accounts
          .iter()
          .map(|acc| {
            json!({
              "id": acc.id,
              "alias": acc.alias,
              "email": acc.email,
              "avatarUrl": acc.avatar_url,
              "authState": acc.auth_state,
              "botState": st.account_bot_states.get(&acc.id).cloned().unwrap_or_else(|| "idle".into()),
              "quotaText": acc.quota_text,
              "quotaPercent": acc.quota_percent,
              "quotaDetail": acc.quota_detail,
              "pinned": acc.pinned,
              "tags": acc.tags,
              "warm": st.warm_pool.get(&acc.id).map(|w| w.ready).unwrap_or(false),
            })
          })
          .collect();
        let grp_list: Vec<Value> = st
          .store
          .group_chats
          .iter()
          .map(|g| {
            let members: Vec<Value> = g
              .members
              .iter()
              .map(|m| {
                let name = if m.kind == "muse" {
                  st.store.accounts.iter().find(|a| a.id == m.id).map(|a| a.alias.clone()).unwrap_or_else(|| "Muse".into())
                } else {
                  st.store.external_agents.iter().find(|e| e.id == m.id).map(|e| e.name.clone()).unwrap_or_else(|| m.id.clone())
                };
                json!({ "kind": m.kind, "id": m.id, "name": name })
              })
              .collect();
            let last_preview: String = g
              .messages
              .last()
              .map(|m| m.content.trim().chars().take(80).collect())
              .unwrap_or_default();
            json!({
              "id": g.id,
              "name": g.name,
              "workflowMode": g.workflow_mode,
              "members": members,
              "messageCount": g.messages.len(),
              "lastPreview": last_preview,
            })
          })
          .collect();
        let qp_list: Vec<Value> = st
          .store
          .quick_prompts
          .iter()
          .map(|qp| json!({ "id": qp.id, "label": qp.label, "content": qp.content }))
          .collect();
        let host_name = std::env::var("COMPUTERNAME")
          .or_else(|_| std::env::var("HOSTNAME"))
          .unwrap_or_else(|_| "Windows PC".into());
        Ok(json!({
          "hostName": host_name,
          "platform": "win32",
          "appVersion": st.update_state.current_version,
          "activeAccountId": st.active_account_id,
          "accounts": acc_list,
          "groups": grp_list,
          "quickPrompts": qp_list,
          "ts": now_ms(),
        }))
      }

      "relay.getChat" => {
        let acc_id = params.get("accountId").and_then(|v| v.as_str()).ok_or("Missing accountId")?;
        let label = self.ensure_account_view(app, acc_id, false).await?;
        for _ in 0..24 {
          let ready = self.inner.lock().await.warm_pool.get(acc_id).map(|e| e.ready).unwrap_or(false);
          if ready {
            break;
          }
          tokio::time::sleep(Duration::from_millis(250)).await;
        }
        let wv = app.get_webview(&label).ok_or("Account view is unavailable")?;
        let _ = wv.eval(muse_scripts::WAKE_GROUP_WEBVIEW_JS);
        let mut obj = json!({});
        for attempt in 0..6 {
          obj = Self::eval_json(&wv, muse_scripts::RELAY_READ_CHAT_JS)
            .await
            .unwrap_or_else(|| json!({}));
          let has_msgs = obj.get("messages").and_then(|v| v.as_array()).map(|a| !a.is_empty()).unwrap_or(false);
          let has_comp = obj.get("hasComposer").and_then(|v| v.as_bool()).unwrap_or(false);
          let body_len = obj.get("bodyLen").and_then(|v| v.as_u64()).unwrap_or(0);
          if has_msgs || (has_comp && body_len >= 80 && attempt >= 2) {
            break;
          }
          if attempt < 5 {
            tokio::time::sleep(Duration::from_millis(450)).await;
          }
        }
        let bot_state = self
          .inner
          .lock()
          .await
          .account_bot_states
          .get(acc_id)
          .cloned()
          .unwrap_or_else(|| "idle".into());
        let url_str = wv.url().ok().map(|u| u.to_string()).unwrap_or_else(|| "https://muse.ai/".into());
        let mut messages_val = obj.get("messages").cloned().unwrap_or_else(|| json!([]));
        self.inline_relay_media_images(&mut messages_val).await;
        Ok(json!({
          "accountId": acc_id,
          "title": obj.get("title").and_then(|v| v.as_str()).unwrap_or("Muse"),
          "url": obj.get("url").and_then(|v| v.as_str()).unwrap_or(&url_str),
          "isGenerating": obj.get("isGenerating").and_then(|v| v.as_bool()).unwrap_or(bot_state == "working"),
          "hasPendingApproval": obj.get("hasPendingApproval").and_then(|v| v.as_bool()).unwrap_or(bot_state == "needs_auth"),
          "approvalDetail": obj.get("approvalDetail").and_then(|v| v.as_str()).unwrap_or(""),
          "messages": messages_val,
        }))
      }

      "relay.loadEarlierChat" => {
        let acc_id = params.get("accountId").and_then(|v| v.as_str()).ok_or("Missing accountId")?;
        let label = self.ensure_account_view(app, acc_id, false).await?;
        let wv = app.get_webview(&label).ok_or("Account view is unavailable")?;
        let _ = wv.eval(muse_scripts::WAKE_GROUP_WEBVIEW_JS);
        let _ = Self::eval_json(&wv, muse_scripts::RELAY_SCROLL_EARLIER_JS).await;
        tokio::time::sleep(Duration::from_millis(700)).await;
        let obj = Self::eval_json(&wv, muse_scripts::RELAY_READ_CHAT_JS)
          .await
          .unwrap_or_else(|| json!({}));
        let bot_state = self
          .inner
          .lock()
          .await
          .account_bot_states
          .get(acc_id)
          .cloned()
          .unwrap_or_else(|| "idle".into());
        let url_str = wv.url().ok().map(|u| u.to_string()).unwrap_or_else(|| "https://muse.ai/".into());
        let mut messages_val = obj.get("messages").cloned().unwrap_or_else(|| json!([]));
        self.inline_relay_media_images(&mut messages_val).await;
        Ok(json!({
          "accountId": acc_id,
          "title": obj.get("title").and_then(|v| v.as_str()).unwrap_or("Muse"),
          "url": obj.get("url").and_then(|v| v.as_str()).unwrap_or(&url_str),
          "isGenerating": obj.get("isGenerating").and_then(|v| v.as_bool()).unwrap_or(bot_state == "working"),
          "hasPendingApproval": obj.get("hasPendingApproval").and_then(|v| v.as_bool()).unwrap_or(bot_state == "needs_auth"),
          "approvalDetail": obj.get("approvalDetail").and_then(|v| v.as_str()).unwrap_or(""),
          "messages": messages_val,
        }))
      }

      "relay.sendChat" => {
        let acc_id = params.get("accountId").and_then(|v| v.as_str()).ok_or("Missing accountId")?;
        let text = params.get("text").and_then(|v| v.as_str()).unwrap_or("").trim();
        let raw_atts: Vec<GroupChatAttachment> = params
          .get("attachments")
          .and_then(|v| serde_json::from_value(v.clone()).ok())
          .unwrap_or_default();
        let attachments = Self::validate_group_attachments(raw_atts);
        if text.is_empty() && attachments.is_empty() {
          return Err("Message content must not be empty".into());
        }
        let label = self.ensure_account_view(app, acc_id, false).await?;
        let wv = app.get_webview(&label).ok_or("Account view is unavailable")?;
        let _ = wv.eval(muse_scripts::WAKE_GROUP_WEBVIEW_JS);
        let overrides = self.inner.lock().await.store.site_adapter_overrides.clone();
        let host = wv.url().ok().and_then(|u| u.host_str().map(String::from)).unwrap_or_else(|| "muse.ai".into());
        let adapter = resolve_adapter_for_host(&overrides, &host);
        let job_id = format!("relay_{}", &uuid::Uuid::new_v4().to_string()[..8]);
        let prompt_to_send = if text.is_empty() { "Please view this image." } else { text };
        let send_js = muse_scripts::build_group_send_js(&adapter, &job_id, prompt_to_send, &attachments);
        let mut ok_sent = false;
        let mut last_err = "Send failed. Make sure the account is signed in and the page has finished loading".to_string();
        for attempt in 0..8 {
          if let Some(v) = Self::eval_json(&wv, &send_js).await {
            if v.get("ok").and_then(|b| b.as_bool()) == Some(true) {
              ok_sent = true;
              break;
            }
            let st = v.get("status").and_then(|s| s.as_str()).unwrap_or("");
            if let Some(e) = v.get("error").and_then(|s| s.as_str()) {
              last_err = e.to_string();
            }
            if st != "no_composer" && st != "retry_soon" {
              break;
            }
          }
          if attempt < 7 {
            tokio::time::sleep(Duration::from_millis(450)).await;
          }
        }
        if !ok_sent {
          return Err(last_err);
        }
        {
          self.inner.lock().await.account_bot_states.insert(acc_id.to_string(), "working".into());
        }
        self.emit_snapshot(app).await;
        Ok(json!({ "sent": true, "accountId": acc_id }))
      }

      "relay.newChat" => {
        let acc_id = params.get("accountId").and_then(|v| v.as_str()).ok_or("Missing accountId")?;
        let label = self.ensure_account_view(app, acc_id, false).await?;
        if let Some(wv) = app.get_webview(&label) {
          let _ = wv.navigate(Url::parse("https://muse.ai/").unwrap());
        }
        Ok(json!({ "ok": true }))
      }

      "relay.listThreads" => {
        let acc_id = params.get("accountId").and_then(|v| v.as_str()).ok_or("Missing accountId")?;
        let label = self.ensure_account_view(app, acc_id, false).await?;
        let wv = app.get_webview(&label).ok_or("Account view is unavailable")?;
        let mut obj = Self::eval_json(&wv, muse_scripts::RELAY_LIST_THREADS_JS)
          .await
          .unwrap_or_else(|| json!({}));
        let need_open = obj
          .get("threads")
          .and_then(|v| v.as_array())
          .map(|a| a.is_empty() || (a.len() == 1 && a[0].get("isSideChat").and_then(|b| b.as_bool()) != Some(true)))
          .unwrap_or(true);
        if need_open {
          if let Some(op) = Self::eval_json(&wv, muse_scripts::RELAY_OPEN_SIDE_CHATS_JS).await {
            if op.get("clicked").and_then(|v| v.as_bool()) == Some(true) {
              tokio::time::sleep(Duration::from_millis(550)).await;
              if let Some(o2) = Self::eval_json(&wv, muse_scripts::RELAY_LIST_THREADS_JS).await {
                obj = o2;
              }
              if obj.get("threads").and_then(|v| v.as_array()).map(|a| a.is_empty()).unwrap_or(true) {
                tokio::time::sleep(Duration::from_millis(500)).await;
                if let Some(o3) = Self::eval_json(&wv, muse_scripts::RELAY_LIST_THREADS_JS).await {
                  obj = o3;
                }
              }
            }
          }
        }
        let url_str = wv.url().ok().map(|u| u.to_string()).unwrap_or_else(|| "https://muse.ai/".into());
        Ok(json!({
          "accountId": acc_id,
          "url": obj.get("url").and_then(|v| v.as_str()).unwrap_or(&url_str),
          "title": obj.get("title").and_then(|v| v.as_str()).unwrap_or("Muse"),
          "threads": obj.get("threads").cloned().unwrap_or_else(|| json!([])),
          "sideChats": obj.get("sideChats").cloned().unwrap_or_else(|| json!([])),
          "spaces": obj.get("spaces").cloned().unwrap_or_else(|| json!([])),
          "navTabs": obj.get("navTabs").cloned().unwrap_or_else(|| json!([])),
          "newSideChatLabel": obj.get("newSideChatLabel").and_then(|v| v.as_str()).unwrap_or(""),
          "newSpaceLabel": obj.get("newSpaceLabel").and_then(|v| v.as_str()).unwrap_or(""),
        }))
      }

      "relay.listSpaces" => {
        let acc_id = params.get("accountId").and_then(|v| v.as_str()).ok_or("Missing accountId")?;
        let wv_label = self.ensure_account_view(app, acc_id, false).await?;
        let wv = app.get_webview(&wv_label).ok_or("Account view is unavailable")?;
        let mut obj = Self::eval_json(&wv, muse_scripts::RELAY_LIST_THREADS_JS)
          .await
          .unwrap_or_else(|| json!({}));
        let mut empty_spaces = obj.get("spaces").and_then(|v| v.as_array()).map(|a| a.is_empty()).unwrap_or(true);
        if empty_spaces {
          let clicked_sp = Self::eval_json(&wv, muse_scripts::RELAY_OPEN_SPACES_JS)
            .await
            .and_then(|v| v.get("clicked").and_then(|b| b.as_bool()))
            .unwrap_or(false);
          if clicked_sp {
            tokio::time::sleep(Duration::from_millis(550)).await;
            if let Some(o2) = Self::eval_json(&wv, muse_scripts::RELAY_LIST_THREADS_JS).await {
              obj = o2;
              empty_spaces = obj.get("spaces").and_then(|v| v.as_array()).map(|a| a.is_empty()).unwrap_or(true);
            }
          }
        }
        if empty_spaces {
          let clicked_side = Self::eval_json(&wv, muse_scripts::RELAY_OPEN_SIDE_CHATS_JS)
            .await
            .and_then(|v| v.get("clicked").and_then(|b| b.as_bool()))
            .unwrap_or(false);
          if clicked_side {
            tokio::time::sleep(Duration::from_millis(550)).await;
            if let Some(o3) = Self::eval_json(&wv, muse_scripts::RELAY_LIST_THREADS_JS).await {
              obj = o3;
            }
          }
        }
        let view_obj = Self::eval_json(&wv, muse_scripts::RELAY_READ_SECTION_VIEW_JS)
          .await
          .unwrap_or_else(|| json!({}));
        let url_str = wv.url().ok().map(|u| u.to_string()).unwrap_or_else(|| "https://muse.ai/".into());
        Ok(json!({
          "accountId": acc_id,
          "title": obj.get("title").and_then(|v| v.as_str()).unwrap_or("Space"),
          "url": obj.get("url").and_then(|v| v.as_str()).unwrap_or(&url_str),
          "spaces": obj.get("spaces").cloned().unwrap_or_else(|| json!([])),
          "items": view_obj.get("items").cloned().unwrap_or_else(|| json!([])),
          "actions": view_obj.get("actions").cloned().unwrap_or_else(|| json!([])),
          "navTabs": obj.get("navTabs").cloned().or_else(|| view_obj.get("navTabs").cloned()).unwrap_or_else(|| json!([])),
          "newSpaceLabel": obj.get("newSpaceLabel").and_then(|v| v.as_str()).unwrap_or(""),
          "summaryText": view_obj.get("summaryText").and_then(|v| v.as_str()).unwrap_or(""),
          "hasIframe": view_obj.get("hasIframe").and_then(|v| v.as_bool()).unwrap_or(false),
        }))
      }

      "relay.openSpace" => {
        let acc_id = params.get("accountId").and_then(|v| v.as_str()).ok_or("Missing accountId")?;
        let href = params.get("href").and_then(|v| v.as_str()).map(|s| s.trim()).filter(|s| !s.is_empty());
        let label_txt = params.get("label").and_then(|v| v.as_str()).map(|s| s.trim()).filter(|s| !s.is_empty());
        let wv_label = self.ensure_account_view(app, acc_id, false).await?;
        let wv = app.get_webview(&wv_label).ok_or("Account view is unavailable")?;
        if href.is_some() || label_txt.is_some() {
          let click_js = muse_scripts::build_relay_click_item_js(href, label_txt);
          let mut ok_click = Self::eval_json(&wv, &click_js)
            .await
            .and_then(|v| v.get("ok").and_then(|b| b.as_bool()))
            .unwrap_or(false);
          if !ok_click {
            let clicked_sp = Self::eval_json(&wv, muse_scripts::RELAY_OPEN_SPACES_JS)
              .await
              .and_then(|v| v.get("clicked").and_then(|b| b.as_bool()))
              .unwrap_or(false);
            if !clicked_sp {
              let _ = Self::eval_json(&wv, muse_scripts::RELAY_OPEN_SIDE_CHATS_JS).await;
            }
            tokio::time::sleep(Duration::from_millis(500)).await;
            ok_click = Self::eval_json(&wv, &click_js)
              .await
              .and_then(|v| v.get("ok").and_then(|b| b.as_bool()))
              .unwrap_or(false);
          }
          if !ok_click {
            if let Some(h) = href {
              if let Ok(u) = Url::parse(h) {
                if let Some(host) = u.host_str() {
                  if host == "muse.ai" || host.ends_with(".muse.ai") {
                    let _ = wv.navigate(u);
                  }
                }
              }
            }
          }
          tokio::time::sleep(Duration::from_millis(700)).await;
        } else {
          tokio::time::sleep(Duration::from_millis(200)).await;
        }
        let mut html_obj = json!({});
        for attempt in 0..8 {
          if let Some(o) = Self::eval_json(&wv, muse_scripts::RELAY_CAPTURE_SPACE_HTML_JS).await {
            html_obj = o;
            let tlen = html_obj.get("textLen").and_then(|v| v.as_u64()).unwrap_or(0);
            if tlen >= 25 && attempt >= 1 {
              break;
            }
          }
          if attempt < 7 {
            tokio::time::sleep(Duration::from_millis(450)).await;
          }
        }
        let view_obj = Self::eval_json(&wv, muse_scripts::RELAY_READ_SECTION_VIEW_JS)
          .await
          .unwrap_or_else(|| json!({}));
        let chat_obj = Self::eval_json(&wv, muse_scripts::RELAY_READ_CHAT_JS)
          .await
          .unwrap_or_else(|| json!({}));
        let url_str = wv.url().ok().map(|u| u.to_string()).unwrap_or_else(|| "https://muse.ai/".into());
        let title_str = label_txt
          .or_else(|| view_obj.get("title").and_then(|v| v.as_str()))
          .unwrap_or("Space");
        let summary_str = html_obj
          .get("summaryText")
          .and_then(|v| v.as_str())
          .filter(|s| !s.is_empty())
          .or_else(|| view_obj.get("summaryText").and_then(|v| v.as_str()))
          .unwrap_or("");
        Ok(json!({
          "accountId": acc_id,
          "title": title_str,
          "url": view_obj.get("url").and_then(|v| v.as_str()).unwrap_or(&url_str),
          "tabs": view_obj.get("tabs").cloned().unwrap_or_else(|| json!([])),
          "items": view_obj.get("items").cloned().unwrap_or_else(|| json!([])),
          "actions": view_obj.get("actions").cloned().unwrap_or_else(|| json!([])),
          "summaryText": summary_str,
          "spaceHtml": html_obj.get("html").and_then(|v| v.as_str()).unwrap_or(""),
          "spaceCss": html_obj.get("css").and_then(|v| v.as_str()).unwrap_or(""),
          "spaceLinks": html_obj.get("links").cloned().unwrap_or_else(|| json!([])),
          "spaceBaseUrl": html_obj.get("baseUrl").and_then(|v| v.as_str()).unwrap_or(&url_str),
          "spaceHtmlClass": html_obj.get("htmlClass").and_then(|v| v.as_str()).unwrap_or(""),
          "spaceHtmlTheme": html_obj.get("htmlTheme").and_then(|v| v.as_str()).unwrap_or(""),
          "spaceHtmlStyle": html_obj.get("htmlStyle").and_then(|v| v.as_str()).unwrap_or(""),
          "spaceIsFullDoc": html_obj.get("isFullDoc").and_then(|v| v.as_bool()).unwrap_or(false),
          "visibleTextLen": html_obj.get("visibleTextLen").and_then(|v| v.as_u64()).unwrap_or(0),
          "spaceBg": html_obj.get("bodyBg").and_then(|v| v.as_str()).unwrap_or(""),
          "spaceColor": html_obj.get("bodyColor").and_then(|v| v.as_str()).unwrap_or(""),
          "spaceSource": html_obj.get("sourceKind").and_then(|v| v.as_str()).unwrap_or("main"),
          "hasIframe": view_obj.get("hasIframe").and_then(|v| v.as_bool()).unwrap_or(false),
          "hasCrossOriginIframe": view_obj.get("hasCrossOriginIframe").and_then(|v| v.as_bool()).unwrap_or(false),
          "cropRect": view_obj.get("cropRect").cloned().unwrap_or(serde_json::Value::Null),
          "hasComposer": chat_obj.get("hasComposer").and_then(|v| v.as_bool()).unwrap_or(false),
          "isGenerating": chat_obj.get("isGenerating").and_then(|v| v.as_bool()).unwrap_or(false),
          "messages": chat_obj.get("messages").cloned().unwrap_or_else(|| json!([])),
        }))
      }

      "relay.interactSpace" => {
        let acc_id = params.get("accountId").and_then(|v| v.as_str()).ok_or("Missing accountId")?;
        let action = params.get("action").and_then(|v| v.as_str()).unwrap_or("refresh").to_lowercase();
        let wv_label = self.ensure_account_view(app, acc_id, false).await?;
        let wv = app.get_webview(&wv_label).ok_or("Account view is unavailable")?;
        let crop = params.get("cropRect");
        let cx = crop.and_then(|c| c.get("x")).and_then(|v| v.as_f64()).unwrap_or(0.0);
        let cy = crop.and_then(|c| c.get("y")).and_then(|v| v.as_f64()).unwrap_or(0.0);
        let cw = crop.and_then(|c| c.get("w")).and_then(|v| v.as_f64()).unwrap_or(900.0);
        let ch = crop.and_then(|c| c.get("h")).and_then(|v| v.as_f64()).unwrap_or(700.0);
        if action == "clickact" {
          let act_id = params.get("actId").and_then(|v| v.as_str()).unwrap_or("");
          let act_lbl = params.get("label").and_then(|v| v.as_str()).unwrap_or("");
          let js = muse_scripts::build_relay_click_act_js(act_id, act_lbl);
          let _ = Self::eval_json(&wv, &js).await;
          tokio::time::sleep(Duration::from_millis(600)).await;
        } else if action == "tap" {
          let rx = params.get("rx").and_then(|v| v.as_f64()).unwrap_or(0.5).clamp(0.0, 1.0);
          let ry = params.get("ry").and_then(|v| v.as_f64()).unwrap_or(0.5).clamp(0.0, 1.0);
          let js = muse_scripts::build_relay_tap_point_js(cx + rx * cw, cy + ry * ch);
          let _ = Self::eval_json(&wv, &js).await;
          tokio::time::sleep(Duration::from_millis(550)).await;
        } else if action == "scroll" {
          let dy = params.get("deltaY").and_then(|v| v.as_f64()).unwrap_or(420.0);
          let js = muse_scripts::build_relay_scroll_space_js(cx + cw * 0.5, cy + ch * 0.5, dy);
          let _ = Self::eval_json(&wv, &js).await;
          tokio::time::sleep(Duration::from_millis(350)).await;
        } else {
          tokio::time::sleep(Duration::from_millis(250)).await;
        }
        let html_obj = Self::eval_json(&wv, muse_scripts::RELAY_CAPTURE_SPACE_HTML_JS)
          .await
          .unwrap_or_else(|| json!({}));
        let view_obj = Self::eval_json(&wv, muse_scripts::RELAY_READ_SECTION_VIEW_JS)
          .await
          .unwrap_or_else(|| json!({}));
        let chat_obj = Self::eval_json(&wv, muse_scripts::RELAY_READ_CHAT_JS)
          .await
          .unwrap_or_else(|| json!({}));
        let url_str = wv.url().ok().map(|u| u.to_string()).unwrap_or_else(|| "https://muse.ai/".into());
        let title_str = params
          .get("title")
          .and_then(|v| v.as_str())
          .filter(|s| !s.trim().is_empty())
          .or_else(|| view_obj.get("title").and_then(|v| v.as_str()))
          .unwrap_or("Space");
        let summary_str = html_obj
          .get("summaryText")
          .and_then(|v| v.as_str())
          .filter(|s| !s.is_empty())
          .or_else(|| view_obj.get("summaryText").and_then(|v| v.as_str()))
          .unwrap_or("");
        Ok(json!({
          "accountId": acc_id,
          "title": title_str,
          "url": view_obj.get("url").and_then(|v| v.as_str()).unwrap_or(&url_str),
          "tabs": view_obj.get("tabs").cloned().unwrap_or_else(|| json!([])),
          "items": view_obj.get("items").cloned().unwrap_or_else(|| json!([])),
          "actions": view_obj.get("actions").cloned().unwrap_or_else(|| json!([])),
          "summaryText": summary_str,
          "spaceHtml": html_obj.get("html").and_then(|v| v.as_str()).unwrap_or(""),
          "spaceCss": html_obj.get("css").and_then(|v| v.as_str()).unwrap_or(""),
          "spaceLinks": html_obj.get("links").cloned().unwrap_or_else(|| json!([])),
          "spaceBaseUrl": html_obj.get("baseUrl").and_then(|v| v.as_str()).unwrap_or(&url_str),
          "spaceHtmlClass": html_obj.get("htmlClass").and_then(|v| v.as_str()).unwrap_or(""),
          "spaceHtmlTheme": html_obj.get("htmlTheme").and_then(|v| v.as_str()).unwrap_or(""),
          "spaceHtmlStyle": html_obj.get("htmlStyle").and_then(|v| v.as_str()).unwrap_or(""),
          "spaceIsFullDoc": html_obj.get("isFullDoc").and_then(|v| v.as_bool()).unwrap_or(false),
          "visibleTextLen": html_obj.get("visibleTextLen").and_then(|v| v.as_u64()).unwrap_or(0),
          "spaceBg": html_obj.get("bodyBg").and_then(|v| v.as_str()).unwrap_or(""),
          "spaceColor": html_obj.get("bodyColor").and_then(|v| v.as_str()).unwrap_or(""),
          "spaceSource": html_obj.get("sourceKind").and_then(|v| v.as_str()).unwrap_or("main"),
          "hasIframe": view_obj.get("hasIframe").and_then(|v| v.as_bool()).unwrap_or(false),
          "hasCrossOriginIframe": view_obj.get("hasCrossOriginIframe").and_then(|v| v.as_bool()).unwrap_or(false),
          "cropRect": view_obj.get("cropRect").cloned().unwrap_or(serde_json::Value::Null),
          "hasComposer": chat_obj.get("hasComposer").and_then(|v| v.as_bool()).unwrap_or(false),
          "isGenerating": chat_obj.get("isGenerating").and_then(|v| v.as_bool()).unwrap_or(false),
          "messages": chat_obj.get("messages").cloned().unwrap_or_else(|| json!([])),
        }))
      }

      "relay.selectThread" => {
        let acc_id = params.get("accountId").and_then(|v| v.as_str()).ok_or("Missing accountId")?;
        let href = params.get("href").and_then(|v| v.as_str()).map(|s| s.trim()).filter(|s| !s.is_empty());
        let label_txt = params.get("label").and_then(|v| v.as_str()).map(|s| s.trim()).filter(|s| !s.is_empty());
        let wv_label = self.ensure_account_view(app, acc_id, false).await?;
        let wv = app.get_webview(&wv_label).ok_or("Account view is unavailable")?;
        let prev_url = wv.url().ok().map(|u| u.to_string()).unwrap_or_default();
        let click_js = muse_scripts::build_relay_click_item_js(href, label_txt);
        let mut ok_click = Self::eval_json(&wv, &click_js)
          .await
          .and_then(|v| v.get("ok").and_then(|b| b.as_bool()))
          .unwrap_or(false);
        if !ok_click {
          if let Some(op) = Self::eval_json(&wv, muse_scripts::RELAY_OPEN_SIDE_CHATS_JS).await {
            if op.get("clicked").and_then(|v| v.as_bool()) == Some(true) {
              tokio::time::sleep(Duration::from_millis(220)).await;
              ok_click = Self::eval_json(&wv, &click_js)
                .await
                .and_then(|v| v.get("ok").and_then(|b| b.as_bool()))
                .unwrap_or(false);
            }
          }
        }
        if !ok_click {
          if let Some(h) = href {
            if let Ok(u) = Url::parse(h) {
              if let Some(host) = u.host_str() {
                if host == "muse.ai" || host.ends_with(".muse.ai") {
                  let _ = wv.navigate(u);
                }
              }
            }
          }
        }
        tokio::time::sleep(Duration::from_millis(180)).await;
        for _ in 0..5 {
          let cur_url = wv.url().ok().map(|u| u.to_string()).unwrap_or_default();
          if !cur_url.is_empty() && cur_url != prev_url {
            break;
          }
          tokio::time::sleep(Duration::from_millis(120)).await;
        }
        let obj = Self::eval_json(&wv, muse_scripts::RELAY_READ_CHAT_JS)
          .await
          .unwrap_or_else(|| json!({}));
        let url_str = wv.url().ok().map(|u| u.to_string()).unwrap_or_else(|| "https://muse.ai/".into());
        let bot_state = self.inner.lock().await.account_bot_states.get(acc_id).cloned().unwrap_or_else(|| "idle".into());
        let mut messages_val = obj.get("messages").cloned().unwrap_or_else(|| json!([]));
        self.inline_relay_media_images(&mut messages_val).await;
        Ok(json!({
          "accountId": acc_id,
          "title": obj.get("title").and_then(|v| v.as_str()).unwrap_or("Muse"),
          "url": obj.get("url").and_then(|v| v.as_str()).unwrap_or(&url_str),
          "isGenerating": obj.get("isGenerating").and_then(|v| v.as_bool()).unwrap_or(bot_state == "working"),
          "hasPendingApproval": obj.get("hasPendingApproval").and_then(|v| v.as_bool()).unwrap_or(bot_state == "needs_auth"),
          "approvalDetail": obj.get("approvalDetail").and_then(|v| v.as_str()).unwrap_or(""),
          "messages": messages_val,
        }))
      }

      "relay.navigateSection" => {
        let acc_id = params.get("accountId").and_then(|v| v.as_str()).ok_or("Missing accountId")?;
        let section = params.get("section").and_then(|v| v.as_str()).unwrap_or("spaces").to_lowercase();
        let custom_url = params.get("url").and_then(|v| v.as_str()).map(|s| s.trim()).filter(|s| !s.is_empty());
        let click_label = params.get("clickLabel").and_then(|v| v.as_str()).map(|s| s.trim()).filter(|s| !s.is_empty());

        if section == "focusdesktop" {
          {
            let mut st = self.inner.lock().await;
            st.active_account_id = Some(acc_id.to_string());
            st.store.last_active_account_id = Some(acc_id.to_string());
            st.active_section = "accounts".into();
          }
          let _ = self.ensure_account_view(app, acc_id, true).await;
          let _ = self.persist_and_emit(app).await;
          return Ok(json!({ "ok": true, "section": section }));
        }

        let wv_label = self.ensure_account_view(app, acc_id, false).await?;
        let wv = app.get_webview(&wv_label).ok_or("Account view is unavailable")?;
        let cur_url = wv.url().ok().map(|u| u.to_string()).unwrap_or_default();
        match section.as_str() {
          "reload" => {
            let _ = wv.eval("location.reload();");
            tokio::time::sleep(Duration::from_millis(900)).await;
          }
          "chat" => {
            let _ = Self::eval_json(&wv, muse_scripts::RELAY_CLOSE_OVERLAY_JS).await;
            if cur_url.contains("/spaces") || cur_url.contains("/settings") {
              let _ = wv.navigate(Url::parse("https://muse.ai/").unwrap());
              tokio::time::sleep(Duration::from_millis(850)).await;
            }
          }
          "spaces" => {
            let _ = Self::eval_json(&wv, muse_scripts::RELAY_CLOSE_OVERLAY_JS).await;
            if !cur_url.contains("/spaces") {
              let js = muse_scripts::build_relay_click_item_js(Some("https://muse.ai/spaces"), Some("Spaces"));
              let _ = Self::eval_json(&wv, &js).await;
              tokio::time::sleep(Duration::from_millis(900)).await;
            }
          }
          "settings" => {
            if let Some(op) = Self::eval_json(&wv, muse_scripts::RELAY_OPEN_MUSE_SETTINGS_JS).await {
              if op.get("needsSecondClick").and_then(|v| v.as_bool()) == Some(true) {
                tokio::time::sleep(Duration::from_millis(420)).await;
                let ok1 = Self::eval_json(&wv, &muse_scripts::build_relay_click_item_js(None, Some("Settings")))
                  .await
                  .and_then(|v| v.get("ok").and_then(|b| b.as_bool()))
                  .unwrap_or(false);
                if !ok1 {
                  let _ = Self::eval_json(&wv, &muse_scripts::build_relay_click_item_js(None, Some("Settings"))).await;
                }
              }
            }
            tokio::time::sleep(Duration::from_millis(750)).await;
          }
          "openitem" => {
            let js = muse_scripts::build_relay_click_item_js(custom_url, click_label);
            let _ = Self::eval_json(&wv, &js).await;
            tokio::time::sleep(Duration::from_millis(700)).await;
          }
          _ => {
            if let Some(u_str) = custom_url {
              if let Ok(u) = Url::parse(u_str) {
                if let Some(host) = u.host_str() {
                  if host == "muse.ai" || host.ends_with(".muse.ai") {
                    let _ = wv.navigate(u);
                    tokio::time::sleep(Duration::from_millis(850)).await;
                  }
                }
              }
            }
          }
        }
        let view_obj = Self::eval_json(&wv, muse_scripts::RELAY_READ_SECTION_VIEW_JS)
          .await
          .unwrap_or_else(|| json!({}));
        let url_str = wv.url().ok().map(|u| u.to_string()).unwrap_or_else(|| "https://muse.ai/".into());
        Ok(json!({
          "accountId": acc_id,
          "section": section,
          "isDialog": view_obj.get("isDialog").and_then(|v| v.as_bool()).unwrap_or(false),
          "title": view_obj.get("title").and_then(|v| v.as_str()).unwrap_or("Muse"),
          "url": view_obj.get("url").and_then(|v| v.as_str()).unwrap_or(&url_str),
          "tabs": view_obj.get("tabs").cloned().unwrap_or_else(|| json!([])),
          "items": view_obj.get("items").cloned().unwrap_or_else(|| json!([])),
          "actions": view_obj.get("actions").cloned().unwrap_or_else(|| json!([])),
          "navTabs": view_obj.get("navTabs").cloned().unwrap_or_else(|| json!([])),
          "summaryText": view_obj.get("summaryText").and_then(|v| v.as_str()).unwrap_or(""),
        }))
      }

      "relay.clickOption" => {
        let acc_id = params.get("accountId").and_then(|v| v.as_str()).ok_or("Missing accountId")?;
        let label = params.get("label").and_then(|v| v.as_str()).unwrap_or("").trim();
        if label.is_empty() {
          return Err("Missing option label".into());
        }
        let wv_label = self.ensure_account_view(app, acc_id, false).await?;
        let wv = app.get_webview(&wv_label).ok_or("Account view unavailable")?;
        let _ = wv.eval(muse_scripts::WAKE_GROUP_WEBVIEW_JS);
        let js = muse_scripts::build_relay_click_option_js(label);
        let obj = Self::eval_json(&wv, &js)
          .await
          .unwrap_or_else(|| json!({ "ok": true, "clicked": false }));
        if obj.get("clicked").and_then(|v| v.as_bool()) == Some(true) {
          self.inner.lock().await.account_bot_states.insert(acc_id.to_string(), "working".into());
          self.emit_snapshot(app).await;
          return Ok(json!({ "clicked": true, "accountId": acc_id }));
        }
        let sent = self
          .inject_text_to_account_internal(app, acc_id, label, true)
          .await;
        if sent {
          self.inner.lock().await.account_bot_states.insert(acc_id.to_string(), "working".into());
          self.emit_snapshot(app).await;
          return Ok(json!({ "clicked": false, "sent": true, "accountId": acc_id }));
        }
        Err("Option click failed".into())
      }

      "relay.approvePending" => {
        let acc_id = params.get("accountId").and_then(|v| v.as_str()).ok_or("Missing accountId")?;
        let decision = params
          .get("decision")
          .and_then(|v| v.as_str())
          .map(|s| if s.eq_ignore_ascii_case("deny") { "deny" } else { "allow" })
          .unwrap_or("allow");
        let label = self.ensure_account_view(app, acc_id, false).await?;
        let wv = app.get_webview(&label).ok_or("Account view is unavailable")?;
        let _ = wv.eval(muse_scripts::WAKE_GROUP_WEBVIEW_JS);
        let js = muse_scripts::build_relay_approve_pending_js(decision);
        let obj = Self::eval_json(&wv, &js)
          .await
          .unwrap_or_else(|| json!({ "ok": true, "approved": false, "denied": false, "decision": decision }));
        if obj.get("approved").and_then(|v| v.as_bool()) == Some(true) {
          self.inner.lock().await.account_bot_states.insert(acc_id.to_string(), "working".into());
          self.emit_snapshot(app).await;
        } else if obj.get("denied").and_then(|v| v.as_bool()) == Some(true) {
          self.inner.lock().await.account_bot_states.insert(acc_id.to_string(), "idle".into());
          self.emit_snapshot(app).await;
        }
        Ok(obj)
      }

      "relay.stopGeneration" => {
        let acc_id = params.get("accountId").and_then(|v| v.as_str()).ok_or("Missing accountId")?;
        let label = self
          .inner
          .lock()
          .await
          .warm_pool
          .get(acc_id)
          .map(|e| e.webview_label.clone());
        if let Some(lbl) = label {
          if let Some(wv) = app.get_webview(&lbl) {
            let overrides = self.inner.lock().await.store.site_adapter_overrides.clone();
            let host = wv.url().ok().and_then(|u| u.host_str().map(String::from)).unwrap_or_else(|| "muse.ai".into());
            let adapter = resolve_adapter_for_host(&overrides, &host);
            let stop_js = muse_scripts::build_stop_group_webview_js(&adapter);
            let _ = Self::eval_json(&wv, &stop_js).await;
          }
        }
        {
          self.inner.lock().await.account_bot_states.insert(acc_id.to_string(), "idle".into());
        }
        self.emit_snapshot(app).await;
        Ok(json!({ "stopped": true, "accountId": acc_id }))
      }

      "relay.switchBest" => {
        let current_id = params.get("currentAccountId").and_then(|v| v.as_str()).map(String::from);
        let handoff = params.get("handoff").and_then(|v| v.as_bool()).unwrap_or(false);
        let best = {
          let st = self.inner.lock().await;
          let mut cands: Vec<MuseAccountRecord> = st
            .store
            .accounts
            .iter()
            .filter(|a| a.auth_state != "logged_out" && (!handoff || Some(a.id.as_str()) != current_id.as_deref()))
            .cloned()
            .collect();
          cands.sort_by(|a, b| {
            let qa = evaluate_account_quota(a);
            let qb = evaluate_account_quota(b);
            qa.depleted
              .cmp(&qb.depleted)
              .then(qa.tier.cmp(&qb.tier))
              .then(qa.effective_used_percent.cmp(&qb.effective_used_percent))
          });
          cands.into_iter().next().or_else(|| st.store.accounts.first().cloned())
        }
        .ok_or("No account is available")?;

        if handoff {
          if let Some(src_id) = current_id {
            let src_label = self.inner.lock().await.warm_pool.get(&src_id).map(|e| e.webview_label.clone());
            if let Some(lbl) = src_label {
              if let Some(src_wv) = app.get_webview(&lbl) {
                if let Some(obj) = Self::eval_json(&src_wv, muse_scripts::RELAY_READ_CHAT_JS).await {
                  if let Some(arr) = obj.get("messages").and_then(|v| v.as_array()) {
                    let start = arr.len().saturating_sub(6);
                    let tail: Vec<String> = arr[start..]
                      .iter()
                      .map(|m| {
                        let role = if m.get("role").and_then(|v| v.as_str()) == Some("user") { "User" } else { "Muse" };
                        let txt: String = m.get("content").and_then(|v| v.as_str()).unwrap_or("").chars().take(600).collect();
                        format!("[{role}] {txt}")
                      })
                      .collect();
                    if !tail.is_empty() {
                      let prompt = format!(
                        "Below is the conversation background I was in the middle of on the previous account. Please pick it up and continue directly:\n\n{}\n\nFirst confirm that you understand the context and are ready for the next step.",
                        tail.join("\n")
                      );
                      if let Ok(dest_lbl) = self.ensure_account_view(app, &best.id, false).await {
                        if let Some(dest_wv) = app.get_webview(&dest_lbl) {
                          let js = muse_scripts::build_inject_composer_js(&prompt, false);
                          let _ = Self::eval_json(&dest_wv, &js).await;
                        }
                      }
                    }
                  }
                }
              }
            }
          }
        } else {
          let _ = self.ensure_account_view(app, &best.id, false).await;
        }
        Ok(json!({ "accountId": best.id, "alias": best.alias }))
      }

      "relay.getGroup" => {
        let gid = params.get("groupId").and_then(|v| v.as_str()).ok_or("Missing groupId")?;
        let st = self.inner.lock().await;
        let g = st.store.group_chats.iter().find(|x| x.id == gid).ok_or("Group chat does not exist")?;
        let members: Vec<Value> = g
          .members
          .iter()
          .map(|m| {
            let name = if m.kind == "muse" {
              st.store.accounts.iter().find(|a| a.id == m.id).map(|a| a.alias.clone()).unwrap_or_else(|| "Muse".into())
            } else {
              st.store.external_agents.iter().find(|e| e.id == m.id).map(|e| e.name.clone()).unwrap_or_else(|| m.id.clone())
            };
            json!({ "kind": m.kind, "id": m.id, "name": name })
          })
          .collect();
        let start = g.messages.len().saturating_sub(80);
        let msgs: Vec<Value> = g.messages[start..]
          .iter()
          .map(|m| {
            json!({
              "id": m.id,
              "role": m.role,
              "senderName": m.sender_name,
              "content": m.content,
              "status": m.status,
              "error": m.error,
              "createdAtMs": m.created_at_ms,
            })
          })
          .collect();
        Ok(json!({
          "id": g.id,
          "name": g.name,
          "workflowMode": g.workflow_mode,
          "members": members,
          "messageCount": g.messages.len(),
          "lastPreview": "",
          "messages": msgs,
        }))
      }

      "relay.sendGroup" => {
        let gid = params.get("groupId").and_then(|v| v.as_str()).ok_or("Missing groupId")?;
        let text = params.get("text").and_then(|v| v.as_str()).unwrap_or("").trim();
        if text.is_empty() {
          return Err("Message content must not be empty".into());
        }
        let payload = json!({ "groupId": gid, "content": text });
        let _ = Box::pin(self.dispatch(app, "sendGroupMessage", vec![payload])).await?;
        Ok(json!({ "ok": true }))
      }

      "relay.refreshQuota" => {
        let ids: Vec<String> = self.inner.lock().await.warm_pool.keys().cloned().collect();
        for id in ids {
          self.probe_account_view(app, &id).await;
        }
        Ok(json!({ "ok": true }))
      }

      "relay.transferChat" => {
        // Starts the transfer as a background job and returns at once;
        // the phone polls relay.transferStatus (see start_relay_transfer).
        self.start_relay_transfer(app, &params).await
      }

      "relay.transferStatus" => {
        let st = self.inner.lock().await;
        Ok(Self::transfer_job_json(&st.transfer_job))
      }

      "relay.listSkills" => Ok(self.relay_skills_payload().await),

      "relay.importSkill" => self.import_relay_skill(app, &params).await,

      "relay.attachSkills" => self.attach_relay_skills(app, &params).await,

      "relay.networkList" => {
        let st = self.inner.lock().await;
        Ok(json!({
          "projects": st
            .store
            .network_projects
            .iter()
            .map(Self::network_summary_json)
            .collect::<Vec<_>>()
        }))
      }

      "relay.networkGet" => {
        let pid = params
          .get("projectId")
          .and_then(|v| v.as_str())
          .ok_or("Missing projectId.")?;
        let project = self
          .network_project_clone(pid)
          .await
          .ok_or("Project not found on your computer. Refresh and try again.")?;
        Ok(json!({ "project": serde_json::to_value(project).unwrap_or(Value::Null) }))
      }

      "relay.networkSave" => {
        let raw = params.get("project").cloned().ok_or("Missing project payload.")?;
        let project: NetworkProject = serde_json::from_value(raw)
          .map_err(|e| format!("Invalid project payload: {e}"))?;
        let saved = self.save_network_project(app, project).await?;
        Ok(json!({ "project": serde_json::to_value(saved).unwrap_or(Value::Null) }))
      }

      "relay.networkDelete" => {
        let pid = params
          .get("projectId")
          .and_then(|v| v.as_str())
          .ok_or("Missing projectId.")?
          .to_string();
        self.delete_network_project(app, &pid).await?;
        Ok(json!({ "ok": true }))
      }

      "relay.networkRun" => {
        let pid = params
          .get("projectId")
          .and_then(|v| v.as_str())
          .ok_or("Missing projectId.")?
          .to_string();
        let project = self.start_network_run(app, &pid).await?;
        Ok(json!({ "project": serde_json::to_value(project).unwrap_or(Value::Null) }))
      }

      "relay.networkPlan" => {
        let pid = params
          .get("projectId")
          .and_then(|v| v.as_str())
          .ok_or("Missing projectId.")?
          .to_string();
        let project = self.start_network_plan(app, &pid).await?;
        Ok(json!({ "project": serde_json::to_value(project).unwrap_or(Value::Null) }))
      }

      "relay.networkControl" => {
        let pid = params
          .get("projectId")
          .and_then(|v| v.as_str())
          .ok_or("Missing projectId.")?
          .to_string();
        let action = params
          .get("action")
          .and_then(|v| v.as_str())
          .ok_or("Missing action.")?
          .to_string();
        let task_id = params
          .get("taskId")
          .and_then(|v| v.as_str())
          .unwrap_or("")
          .to_string();
        let account_id = params
          .get("accountId")
          .and_then(|v| v.as_str())
          .unwrap_or("")
          .to_string();
        let project = self
          .control_network_project(app, &pid, &action, &task_id, &account_id)
          .await?;
        Ok(json!({ "project": serde_json::to_value(project).unwrap_or(Value::Null) }))
      }

      _ => Err(format!("Unknown Relay command: {method}")),
    }
  }

  // ---- Muse Network (multi-account project teams) ----
  //
  // One engine serves both the desktop renderer bridge and the mobile
  // relay RPCs (relay.network*). It reuses the group-chat machinery:
  // busy-member retention + per-account turn serialization
  // (in_flight_group_counts / active_member_turns), the dedicated
  // side-chat thread probe/new/return scripts and group_thread binding
  // rules, quota evaluation, the skill-file upload injection with content
  // fallback, and RELAY_READ_CHAT_JS working detection + reply capture.
  // Prompt wording and validation mirror src/shared/network.ts and the
  // macOS engine; keep in sync. Result capture is text only.

  fn network_log_locked(st: &mut InnerState, project_id: &str, message: &str) {
    if let Some(p) = st.store.network_projects.iter_mut().find(|p| p.id == project_id) {
      p.activity_log.push(NetworkActivityEntry {
        at_ms: now_ms(),
        message: message.chars().take(1000).collect(),
      });
      if p.activity_log.len() > 200 {
        let excess = p.activity_log.len() - 200;
        p.activity_log.drain(0..excess);
      }
      p.updated_at_ms = now_ms();
    }
  }

  async fn network_project_clone(&self, project_id: &str) -> Option<NetworkProject> {
    let st = self.inner.lock().await;
    st.store
      .network_projects
      .iter()
      .find(|p| p.id == project_id)
      .cloned()
  }

  /// Sanitizes a project payload the same way normalizeNetworkProject in
  /// src/shared/network.ts does (caps, dedupe, dangling deps pruned).
  fn normalize_network_project_locked(st: &InnerState, raw: NetworkProject) -> NetworkProject {
    let mut p = raw;
    p.id = p.id.trim().to_string();
    if p.id.is_empty() {
      p.id = uuid::Uuid::new_v4().to_string();
    }
    p.name = p.name.trim().chars().take(200).collect();
    if p.name.is_empty() {
      p.name = "Untitled project".into();
    }
    p.goal = p.goal.trim().chars().take(20000).collect();
    if !["draft", "ready", "running", "paused", "done", "failed", "cancelled"]
      .contains(&p.status.as_str())
    {
      p.status = "draft".into();
    }
    let mut seen_accounts: HashSet<String> = HashSet::new();
    p.members.retain_mut(|m| {
      m.account_id = m.account_id.trim().to_string();
      if m.account_id.is_empty() || !seen_accounts.insert(m.account_id.clone()) {
        return false;
      }
      m.alias = m.alias.trim().chars().take(120).collect();
      if m.alias.is_empty() {
        m.alias = st
          .store
          .accounts
          .iter()
          .find(|a| a.id == m.account_id)
          .map(|a| a.alias.clone())
          .unwrap_or_else(|| m.account_id.clone());
      }
      m.responsibility = m.responsibility.trim().chars().take(2000).collect();
      if !["worker", "integrator", "coordinator"].contains(&m.role.as_str()) {
        m.role = "worker".into();
      }
      let mut seen: HashSet<String> = HashSet::new();
      m.skill_ids.retain(|sid| !sid.is_empty() && seen.insert(sid.clone()));
      m.skill_ids.truncate(8);
      true
    });
    p.members.truncate(12);
    let task_ids: HashSet<String> = p.tasks.iter().map(|t| t.id.clone()).collect();
    let mut seen_tasks: HashSet<String> = HashSet::new();
    p.tasks.retain_mut(|t| {
      t.id = t.id.trim().to_string();
      if t.id.is_empty() {
        t.id = uuid::Uuid::new_v4().to_string();
      }
      if !seen_tasks.insert(t.id.clone()) {
        return false;
      }
      t.title = t.title.trim().chars().take(300).collect();
      t.instructions = t.instructions.trim().chars().take(20000).collect();
      let own_id = t.id.clone();
      t.depends_on
        .retain(|dep| dep != &own_id && task_ids.contains(dep));
      if !["pending", "running", "done", "failed", "blocked"].contains(&t.status.as_str()) {
        t.status = "pending".into();
      }
      let mut seen: HashSet<String> = HashSet::new();
      t.skill_ids.retain(|sid| !sid.is_empty() && seen.insert(sid.clone()));
      t.skill_ids.truncate(8);
      true
    });
    p.tasks.truncate(60);
    if p.activity_log.len() > 200 {
      let excess = p.activity_log.len() - 200;
      p.activity_log.drain(0..excess);
    }
    p
  }

  fn network_dependency_cycle(tasks: &[NetworkTask]) -> Vec<String> {
    fn visit(
      id: &str,
      by_id: &HashMap<String, &NetworkTask>,
      state: &mut HashMap<String, &'static str>,
      stack: &mut Vec<String>,
    ) -> Vec<String> {
      match state.get(id).copied() {
        Some("done") => return Vec::new(),
        Some("visiting") => {
          if let Some(start) = stack.iter().position(|x| x == id) {
            let mut cycle = stack[start..].to_vec();
            cycle.push(id.to_string());
            return cycle;
          }
          return vec![id.to_string()];
        }
        _ => {}
      }
      let Some(task) = by_id.get(id) else {
        return Vec::new();
      };
      state.insert(id.to_string(), "visiting");
      stack.push(id.to_string());
      for dep in &task.depends_on {
        let found = visit(dep, by_id, state, stack);
        if !found.is_empty() {
          return found;
        }
      }
      stack.pop();
      state.insert(id.to_string(), "done");
      Vec::new()
    }
    let by_id: HashMap<String, &NetworkTask> =
      tasks.iter().map(|t| (t.id.clone(), t)).collect();
    let mut state: HashMap<String, &'static str> = HashMap::new();
    let mut stack: Vec<String> = Vec::new();
    for task in tasks {
      let found = visit(&task.id, &by_id, &mut state, &mut stack);
      if !found.is_empty() {
        return found;
      }
    }
    Vec::new()
  }

  /// Mirrors validateNetworkProject in src/shared/network.ts.
  fn validate_network_project_locked(
    st: &InnerState,
    p: &NetworkProject,
    for_run: bool,
    for_plan: bool,
  ) -> Vec<String> {
    let mut errors: Vec<String> = Vec::new();
    if p.name.trim().is_empty() {
      errors.push("Give the project a name.".into());
    }
    if (for_run || for_plan) && p.goal.trim().is_empty() {
      errors.push("Describe the project goal/brief first.".into());
    }
    if (for_run || for_plan) && p.members.is_empty() {
      errors.push("Add at least one member account to the team.".into());
    }
    let integrators = p.members.iter().filter(|m| m.role == "integrator").count();
    let coordinators = p.members.iter().filter(|m| m.role == "coordinator").count();
    if integrators > 1 {
      errors.push(
        "Choose exactly one integrator; the others should be workers or the coordinator.".into(),
      );
    }
    if coordinators > 1 {
      errors.push("Choose at most one coordinator.".into());
    }
    if for_run && integrators != 1 {
      errors.push(
        "Choose one integrator member to combine everyone's work before running.".into(),
      );
    }
    if for_plan && coordinators != 1 {
      errors.push("Choose one coordinator member to propose the task breakdown first.".into());
    }
    for member in &p.members {
      if !st.store.accounts.iter().any(|a| a.id == member.account_id) {
        errors.push(format!(
          "Member account {} no longer exists.",
          if member.alias.is_empty() {
            &member.account_id
          } else {
            &member.alias
          }
        ));
      }
    }
    let member_ids: HashSet<&str> = p.members.iter().map(|m| m.account_id.as_str()).collect();
    if for_run && p.tasks.is_empty() {
      errors.push("Add at least one task (or use Auto-plan) before running.".into());
    }
    for task in &p.tasks {
      let label = if task.title.is_empty() {
        "Untitled task"
      } else {
        &task.title
      };
      if task.title.is_empty() {
        errors.push("Every task needs a title.".into());
      }
      if for_run && task.instructions.is_empty() {
        errors.push(format!("Task \"{label}\" needs instructions."));
      }
      if !member_ids.contains(task.assignee_account_id.as_str()) {
        errors.push(format!("Task \"{label}\" is not assigned to a team member."));
      }
    }
    let cycle = Self::network_dependency_cycle(&p.tasks);
    if !cycle.is_empty() {
      let titles: Vec<String> = cycle
        .iter()
        .map(|id| {
          p.tasks
            .iter()
            .find(|t| &t.id == id)
            .map(|t| t.title.clone())
            .unwrap_or_else(|| id.clone())
        })
        .collect();
      errors.push(format!(
        "Task dependencies form a cycle: {}. Remove one dependency.",
        titles.join(" -> ")
      ));
    }
    errors
  }

  fn network_quota_warning_locked(
    st: &InnerState,
    member: &NetworkMember,
  ) -> Option<(bool, String)> {
    let Some(acc) = st.store.accounts.iter().find(|a| a.id == member.account_id) else {
      return Some((true, format!("{}: account no longer exists.", member.alias)));
    };
    if acc.auth_state == "logged_out" {
      return Some((
        true,
        format!(
          "{} is signed out. Sign in to that account, then retry its tasks.",
          member.alias
        ),
      ));
    }
    let quota = evaluate_account_quota(acc);
    if quota.depleted {
      return Some((
        true,
        format!(
          "{} is out of quota. Reassign its tasks or wait for quota to reset, then retry.",
          member.alias
        ),
      ));
    }
    if !quota.sticky_ok || quota.effective_used_percent >= 85 {
      return Some((
        false,
        format!(
          "{} is low on quota ({}% used); long tasks may not finish.",
          member.alias, quota.effective_used_percent
        ),
      ));
    }
    None
  }

  /// Create/update a project. While a run is active (running/paused) the
  /// engine owns status/finalResult/activity and each existing task's
  /// status/result/error, so a stale editor save can never overwrite
  /// captured results; structural edits still apply to pending work.
  async fn save_network_project(
    self: &Arc<Self>,
    app: &AppHandle,
    raw: NetworkProject,
  ) -> Result<NetworkProject, String> {
    let saved = {
      let mut st = self.inner.lock().await;
      let mut p = Self::normalize_network_project_locked(&st, raw);
      let errors = Self::validate_network_project_locked(&st, &p, false, false);
      if !errors.is_empty() {
        return Err(errors.join(" "));
      }
      if let Some(idx) = st.store.network_projects.iter().position(|x| x.id == p.id) {
        let existing = st.store.network_projects[idx].clone();
        p.created_at_ms = existing.created_at_ms;
        if existing.status == "running" || existing.status == "paused" {
          p.status = existing.status.clone();
          p.final_result = existing.final_result.clone();
          p.activity_log = existing.activity_log.clone();
          for task in p.tasks.iter_mut() {
            if let Some(old) = existing.tasks.iter().find(|t| t.id == task.id) {
              task.status = old.status.clone();
              task.result = old.result.clone();
              task.error = old.error.clone();
            } else {
              task.status = "pending".into();
              task.result = String::new();
              task.error = String::new();
            }
          }
        }
        p.updated_at_ms = now_ms();
        st.store.network_projects[idx] = p.clone();
      } else {
        if p.created_at_ms <= 0 {
          p.created_at_ms = now_ms();
        }
        p.updated_at_ms = now_ms();
        if p.activity_log.is_empty() {
          p.activity_log.push(NetworkActivityEntry {
            at_ms: now_ms(),
            message: "Project created.".into(),
          });
        }
        st.store.network_projects.push(p.clone());
      }
      p
    };
    self.persist_and_emit(app).await;
    Ok(saved)
  }

  async fn delete_network_project(
    self: &Arc<Self>,
    app: &AppHandle,
    project_id: &str,
  ) -> Result<(), String> {
    {
      let mut st = self.inner.lock().await;
      let Some(idx) = st
        .store
        .network_projects
        .iter()
        .position(|p| p.id == project_id)
      else {
        return Err("Project not found.".into());
      };
      if st.network_running_projects.contains(project_id)
        || st.store.network_projects[idx].status == "running"
      {
        return Err("Cancel the run before deleting this project.".into());
      }
      st.store.network_projects.remove(idx);
      st.store.network_thread_bindings.remove(project_id);
      st.store.network_integration_task_ids.remove(project_id);
    }
    self.persist_and_emit(app).await;
    Ok(())
  }

  /// Ensures the synthetic integration task exists, is assigned to the
  /// integrator, and depends on every other task. It is a real board task
  /// so retry/reassign work on it; its result becomes finalResult.
  fn ensure_network_integration_task_locked(st: &mut InnerState, project_id: &str) {
    let Some(idx) = st
      .store
      .network_projects
      .iter()
      .position(|p| p.id == project_id)
    else {
      return;
    };
    let Some(integrator_id) = st.store.network_projects[idx]
      .members
      .iter()
      .find(|m| m.role == "integrator")
      .map(|m| m.account_id.clone())
    else {
      return;
    };
    let integration_id = st
      .store
      .network_integration_task_ids
      .get(project_id)
      .cloned();
    let worker_ids: Vec<String> = st.store.network_projects[idx]
      .tasks
      .iter()
      .filter(|t| Some(&t.id) != integration_id.as_ref())
      .map(|t| t.id.clone())
      .collect();
    if let Some(existing_id) = integration_id {
      let mut completed_result: Option<String> = None;
      if let Some(task) = st.store.network_projects[idx]
        .tasks
        .iter_mut()
        .find(|t| t.id == existing_id)
      {
        task.assignee_account_id = integrator_id.clone();
        task.depends_on = worker_ids.clone();
        if task.status == "done" {
          completed_result = Some(task.result.clone());
        }
      }
      if let Some(result) = completed_result {
        if st.store.network_projects[idx].final_result.is_empty() {
          st.store.network_projects[idx].final_result = result;
        }
        return;
      }
      if st.store.network_projects[idx]
        .tasks
        .iter()
        .any(|t| t.id == existing_id)
      {
        return;
      }
    }
    let task_id = uuid::Uuid::new_v4().to_string();
    st.store.network_projects[idx].tasks.push(NetworkTask {
      id: task_id.clone(),
      title: "Integration: combine team outputs".into(),
      instructions:
        "Integrate all team outputs into one final, complete result that fulfills the project goal."
          .into(),
      assignee_account_id: integrator_id,
      depends_on: worker_ids,
      status: "pending".into(),
      result: String::new(),
      error: String::new(),
      skill_ids: Vec::new(),
    });
    st.store
      .network_integration_task_ids
      .insert(project_id.to_string(), task_id);
  }

  async fn start_network_run(
    self: &Arc<Self>,
    app: &AppHandle,
    project_id: &str,
  ) -> Result<NetworkProject, String> {
    let (project, spawn_engine) = {
      let mut st = self.inner.lock().await;
      let Some(p) = st
        .store
        .network_projects
        .iter()
        .find(|p| p.id == project_id)
        .cloned()
      else {
        return Err("Project not found.".into());
      };
      let errors = Self::validate_network_project_locked(&st, &p, true, false);
      if !errors.is_empty() {
        return Err(errors.join(" "));
      }
      if st.network_running_projects.contains(project_id) {
        if p.status == "paused" {
          if let Some(proj) = st
            .store
            .network_projects
            .iter_mut()
            .find(|x| x.id == project_id)
          {
            proj.status = "running".into();
          }
          Self::network_log_locked(&mut st, project_id, "Run resumed.");
        }
        let current = st
          .store
          .network_projects
          .iter()
          .find(|x| x.id == project_id)
          .cloned()
          .unwrap_or(p);
        (current, false)
      } else {
        Self::ensure_network_integration_task_locked(&mut st, project_id);
        let Some(idx) = st
          .store
          .network_projects
          .iter()
          .position(|x| x.id == project_id)
        else {
          return Err("Project not found.".into());
        };
        let p = st.store.network_projects[idx].clone();
        if p.tasks.iter().all(|t| t.status == "done") && !p.final_result.is_empty() {
          st.store.network_projects[idx].status = "done".into();
          (st.store.network_projects[idx].clone(), false)
        } else {
          st.store.network_projects[idx].status = "running".into();
          Self::network_log_locked(
            &mut st,
            project_id,
            "Run started. Ready tasks dispatch in parallel to each member's dedicated project chat; results are captured as text.",
          );
          for member in &p.members {
            if let Some((_, message)) = Self::network_quota_warning_locked(&st, member) {
              Self::network_log_locked(
                &mut st,
                project_id,
                &format!("Quota warning: {message}"),
              );
            }
          }
          st.network_running_projects.insert(project_id.to_string());
          (st.store.network_projects[idx].clone(), true)
        }
      }
    };
    self.persist_and_emit(app).await;
    if spawn_engine {
      let mgr = Arc::clone(self);
      let app2 = app.clone();
      let pid = project_id.to_string();
      tauri::async_runtime::spawn(async move {
        mgr.run_network_engine(&app2, &pid).await;
      });
    }
    Ok(project)
  }

  async fn run_network_engine(self: &Arc<Self>, app: &AppHandle, project_id: &str) {
    let mut transfer_wait_logged = false;
    loop {
      let ready_ids: Vec<String> = {
        let mut st = self.inner.lock().await;
        let Some(idx) = st
          .store
          .network_projects
          .iter()
          .position(|p| p.id == project_id)
        else {
          break;
        };
        if st.store.network_projects[idx].status != "running" {
          break;
        }
        // Mark pending tasks whose dependency failed/blocked as blocked
        // (transitively), with the reason.
        let mut changed = true;
        while changed {
          changed = false;
          let snapshot: HashMap<String, (String, String)> = st.store.network_projects[idx]
            .tasks
            .iter()
            .map(|t| (t.id.clone(), (t.status.clone(), t.title.clone())))
            .collect();
          for task in st.store.network_projects[idx].tasks.iter_mut() {
            if task.status != "pending" {
              continue;
            }
            for dep_id in task.depends_on.clone() {
              if let Some((dep_status, dep_title)) = snapshot.get(&dep_id) {
                if dep_status == "failed" || dep_status == "blocked" {
                  task.status = "blocked".into();
                  task.error = format!(
                    "Waiting on \"{}\" which is {}. Retry or reassign that task, then retry this one.",
                    if dep_title.is_empty() {
                      "a dependency"
                    } else {
                      dep_title
                    },
                    dep_status
                  );
                  changed = true;
                  break;
                }
              }
            }
          }
        }
        let p = &st.store.network_projects[idx];
        let by_id: HashMap<&str, &NetworkTask> =
          p.tasks.iter().map(|t| (t.id.as_str(), t)).collect();
        p.tasks
          .iter()
          .filter(|task| {
            task.status == "pending"
              && task
                .depends_on
                .iter()
                .all(|dep| by_id.get(dep.as_str()).map(|d| d.status.as_str()) == Some("done"))
          })
          .map(|t| t.id.clone())
          .collect()
      };
      if ready_ids.is_empty() {
        self.settle_network_project(app, project_id).await;
        break;
      }
      // Never dispatch into a webview a Transfer/Skills attach is driving.
      let transfer_busy = {
        let st = self.inner.lock().await;
        st.transfer_in_progress || st.attach_skills_in_progress
      };
      if transfer_busy {
        if !transfer_wait_logged {
          transfer_wait_logged = true;
          {
            let mut st = self.inner.lock().await;
            Self::network_log_locked(
              &mut st,
              project_id,
              "Waiting: a chat Transfer or Skills attach is using an account chat; dispatch resumes when it finishes.",
            );
          }
          self.persist_and_emit(app).await;
        }
        tokio::time::sleep(Duration::from_millis(2000)).await;
        continue;
      }
      transfer_wait_logged = false;
      {
        let st = self.inner.lock().await;
        let still_running = st
          .store
          .network_projects
          .iter()
          .find(|p| p.id == project_id)
          .map(|p| p.status.as_str())
          == Some("running");
        if !still_running {
          break;
        }
      }

      // One wave: ready tasks in parallel (same-account tasks serialize
      // inside dispatch_network_task on the group turn lock).
      let mut handles = Vec::new();
      for task_id in ready_ids {
        let mgr = Arc::clone(self);
        let app2 = app.clone();
        let pid = project_id.to_string();
        handles.push(tauri::async_runtime::spawn(async move {
          mgr.dispatch_network_task(&app2, &pid, &task_id).await;
        }));
      }
      for handle in handles {
        let _ = handle.await;
      }
    }
    {
      let mut st = self.inner.lock().await;
      st.network_running_projects.remove(project_id);
    }
    self.persist_and_emit(app).await;
  }

  async fn settle_network_project(self: &Arc<Self>, app: &AppHandle, project_id: &str) {
    {
      let mut st = self.inner.lock().await;
      let Some(idx) = st
        .store
        .network_projects
        .iter()
        .position(|p| p.id == project_id)
      else {
        return;
      };
      let status = st.store.network_projects[idx].status.clone();
      if status == "paused" || status == "cancelled" {
        return;
      }
      if let Some(integration_id) = st
        .store
        .network_integration_task_ids
        .get(project_id)
        .cloned()
      {
        if let Some(integration) = st.store.network_projects[idx]
          .tasks
          .iter()
          .find(|t| t.id == integration_id)
          .cloned()
        {
          if integration.status == "done"
            && st.store.network_projects[idx].final_result.is_empty()
          {
            st.store.network_projects[idx].final_result = integration.result.clone();
          }
        }
      }
      let p = st.store.network_projects[idx].clone();
      if !p.tasks.is_empty() && p.tasks.iter().all(|t| t.status == "done") {
        if p.final_result.trim().is_empty() {
          st.store.network_projects[idx].status = "failed".into();
          Self::network_log_locked(
            &mut st,
            project_id,
            "All tasks finished but integration produced no final result. Retry the integration task.",
          );
        } else {
          st.store.network_projects[idx].status = "done".into();
          Self::network_log_locked(
            &mut st,
            project_id,
            "Project done. The integrator's reply is saved as the final result.",
          );
        }
      } else if p
        .tasks
        .iter()
        .any(|t| t.status == "failed" || t.status == "blocked")
      {
        st.store.network_projects[idx].status = "failed".into();
        Self::network_log_locked(
          &mut st,
          project_id,
          "Run stopped: some tasks failed or are blocked. Retry or reassign them, then run again.",
        );
      } else {
        st.store.network_projects[idx].status = if p.tasks.is_empty() {
          "draft".into()
        } else {
          "ready".into()
        };
      }
    }
    self.persist_and_emit(app).await;
  }

  async fn network_task_outcome(
    self: &Arc<Self>,
    app: &AppHandle,
    project_id: &str,
    task_id: &str,
    status: &str,
    result: &str,
    error: &str,
  ) {
    {
      let mut st = self.inner.lock().await;
      let integration_id = st
        .store
        .network_integration_task_ids
        .get(project_id)
        .cloned();
      let Some(idx) = st
        .store
        .network_projects
        .iter()
        .position(|p| p.id == project_id)
      else {
        return;
      };
      // A cancel already marked running tasks blocked; do not overwrite.
      if st.store.network_projects[idx].status == "cancelled" && status != "blocked" {
        return;
      }
      let is_integration = integration_id.as_deref() == Some(task_id);
      {
        let Some(task) = st.store.network_projects[idx]
          .tasks
          .iter_mut()
          .find(|t| t.id == task_id)
        else {
          return;
        };
        task.status = status.to_string();
        if status == "done" {
          task.result = result.to_string();
          task.error = String::new();
        } else {
          if !result.is_empty() {
            task.result = result.to_string();
          }
          task.error = error.to_string();
        }
      }
      if status == "done" && is_integration {
        st.store.network_projects[idx].final_result = result.to_string();
      }
      st.store.network_projects[idx].updated_at_ms = now_ms();
    }
    self.persist_and_emit(app).await;
  }

  fn network_dep_outputs_locked(
    st: &InnerState,
    project: &NetworkProject,
    task: &NetworkTask,
  ) -> Vec<(String, String)> {
    let is_integration = st
      .store
      .network_integration_task_ids
      .get(&project.id)
      .map(|id| id == &task.id)
      .unwrap_or(false);
    if is_integration {
      project
        .tasks
        .iter()
        .filter(|t| t.id != task.id && t.status == "done")
        .map(|t| (t.title.clone(), t.result.clone()))
        .collect()
    } else {
      task
        .depends_on
        .iter()
        .filter_map(|dep_id| project.tasks.iter().find(|t| &t.id == dep_id))
        .map(|t| (t.title.clone(), t.result.clone()))
        .collect()
    }
  }

  fn network_dep_text(outputs: &[(String, String)]) -> String {
    outputs
      .iter()
      .map(|(title, result)| {
        format!(
          "### Output of \"{}\"\n\n{}",
          if title.is_empty() { "dependency" } else { title },
          result.trim()
        )
      })
      .collect::<Vec<_>>()
      .join("\n\n")
  }

  /// Prompt builders mirror buildNetworkTaskPrompt /
  /// buildNetworkIntegrationPrompt / buildNetworkPlanPrompt in
  /// src/shared/network.ts. Keep wording in sync.
  #[allow(clippy::too_many_arguments)]
  fn build_network_prompt(
    is_integration: bool,
    project: &NetworkProject,
    member: &NetworkMember,
    task: &NetworkTask,
    dep_outputs: &[(String, String)],
    dep_file_name: Option<&str>,
    attached_skill_names: &[String],
    inline_skills: &[(String, String)],
  ) -> String {
    let mut sections: Vec<String> = Vec::new();
    if is_integration {
      sections.push(format!(
        "[Muse Network] You are \"{}\", the integrator on the project team \"{}\". Every worker task is done; combine everyone's work into the final result. This chat is your dedicated project chat.",
        member.alias, project.name
      ));
    } else {
      sections.push(format!(
        "[Muse Network] You are \"{}\", the {} on the project team \"{}\". This chat is your dedicated project chat; other members are working in their own chats in parallel.",
        member.alias, member.role, project.name
      ));
    }
    sections.push(format!("[Project goal / brief]\n{}", project.goal));
    if !member.responsibility.is_empty() {
      sections.push(format!("[Your responsibility]\n{}", member.responsibility));
    }
    if !attached_skill_names.is_empty() {
      let names = attached_skill_names
        .iter()
        .map(|n| format!("\"{}\"", n.replace('"', "'")))
        .collect::<Vec<_>>()
        .join(", ");
      sections.push(format!(
        "[Attached skills] The attached skill file(s) {names} contain instructions for this work. Read and follow them."
      ));
    }
    for (name, content) in inline_skills {
      if !content.trim().is_empty() {
        sections.push(format!("[Skill: \"{name}\"]\n{}", content.trim()));
      }
    }
    if !dep_outputs.is_empty() {
      if let Some(dep_file_name) = dep_file_name {
        if is_integration {
          sections.push(format!(
            "[Team outputs] Every member's task output is in the attached file \"{dep_file_name}\". Read that file before integrating."
          ));
        } else {
          sections.push(format!(
            "[Dependency outputs] The outputs of the tasks you depend on are in the attached file \"{dep_file_name}\". Read that file before starting; build on those outputs instead of redoing them."
          ));
        }
      } else if is_integration {
        sections.push(format!(
          "[Team outputs]\n\n{}",
          Self::network_dep_text(dep_outputs)
        ));
      } else {
        sections.push(format!(
          "[Dependency outputs] Build on these completed outputs instead of redoing them:\n\n{}",
          Self::network_dep_text(dep_outputs)
        ));
      }
    }
    if is_integration {
      sections.push("[Integration task]\nIntegrate all team outputs into one final, complete result that fulfills the project goal. Resolve disagreements and inconsistencies, fill gaps, remove duplication, and keep the concrete deliverables (text, code, plans, data) rather than summarizing them away. Reply with the final result as self-contained text; your reply is captured as the project's final result. Do not ask follow-up questions; state any assumption you had to make.".into());
    } else {
      sections.push(format!("[Your task: {}]\n{}", task.title, task.instructions));
      sections.push("Reply with the complete result of this task as text. Your reply text is captured back to the project board and handed to the integrator and to tasks that depend on you, so make it self-contained: include the actual deliverable, key decisions, and anything the next member must know. Do not ask follow-up questions; if something is ambiguous, state your assumption and continue.".into());
    }
    sections.join("\n\n")
  }

  fn build_network_plan_prompt(project: &NetworkProject) -> String {
    let roster = project
      .members
      .iter()
      .map(|m| {
        format!(
          "- accountId \"{}\" — {} ({}){}",
          m.account_id,
          m.alias,
          m.role,
          if m.responsibility.is_empty() {
            String::new()
          } else {
            format!(": {}", m.responsibility)
          }
        )
      })
      .collect::<Vec<_>>()
      .join("\n");
    [
      format!(
        "[Muse Network] You are the coordinator of the project team \"{}\". Break the project goal into a task board for the team below. Do not do the work yourself; only propose the breakdown. A human will review and edit your proposal before anything runs.",
        project.name
      ),
      format!("[Project goal / brief]\n{}", project.goal),
      format!("[Team members]\n{roster}"),
      [
        "Reply with ONE fenced JSON code block and nothing else, in exactly this shape:",
        "```json",
        "{\"tasks\":[{\"key\":\"t1\",\"title\":\"Short task title\",\"instructions\":\"Complete, self-contained instructions for the assignee\",\"assigneeAccountId\":\"<accountId from the roster>\",\"dependsOnKeys\":[],\"skillIds\":[]}]}",
        "```",
        "Rules:",
        "- Assign each task to the member whose responsibility fits best. The integrator's own work is added automatically afterwards, so do not create an integration task; you may still assign the integrator or coordinator a normal task when they are the right owner.",
        "- Use dependsOnKeys only when a task truly needs another task's output; independent tasks run in parallel.",
        "- Keep the board small and executable (usually 3-10 tasks). Instructions must be self-contained because each member works in a separate chat and only receives the goal, their responsibility, their task, and their dependencies' outputs.",
        "- Leave skillIds empty unless you were given skill ids in the brief.",
      ]
      .join("\n"),
    ]
    .join("\n\n")
  }

  /// Parses a coordinator reply into draft tasks; mirrors
  /// parseNetworkPlanReply in src/shared/network.ts (JSON block first,
  /// "- Title | Assignee | instructions" lines as fallback).
  fn parse_network_plan_reply(
    text: &str,
    project: &NetworkProject,
  ) -> (Vec<NetworkTask>, String) {
    let fallback_assignee = project
      .members
      .iter()
      .find(|m| m.role == "worker")
      .or_else(|| project.members.iter().find(|m| m.role == "integrator"))
      .or_else(|| project.members.first())
      .map(|m| m.account_id.clone())
      .unwrap_or_default();
    let resolve_assignee = |raw: &str| -> String {
      let value = raw.trim();
      if value.is_empty() {
        return fallback_assignee.clone();
      }
      if let Some(m) = project.members.iter().find(|m| m.account_id == value) {
        return m.account_id.clone();
      }
      if let Some(m) = project
        .members
        .iter()
        .find(|m| m.alias.trim().to_lowercase() == value.to_lowercase())
      {
        return m.account_id.clone();
      }
      fallback_assignee.clone()
    };
    struct RawPlan {
      key: String,
      title: String,
      instructions: String,
      assignee: String,
      depends_on_keys: Vec<String>,
      skill_ids: Vec<String>,
    }
    let mut raw_tasks: Vec<RawPlan> = Vec::new();

    let mut json_text: Option<String> = None;
    if let Some(fence) = text.find("```") {
      let rest = &text[fence + 3..];
      if let Some(end) = rest.find("```") {
        let mut block = rest[..end].trim().to_string();
        if block.to_lowercase().starts_with("json") {
          block = block[4..].trim().to_string();
        }
        json_text = Some(block);
      }
    }
    if json_text.is_none() {
      if let (Some(start), Some(end)) = (
        text.find(|c| c == '{' || c == '['),
        text.rfind(|c| c == '}' || c == ']'),
      ) {
        if start < end {
          json_text = Some(text[start..=end].to_string());
        }
      }
    }
    if let Some(json_text) = json_text {
      if let Ok(parsed) = serde_json::from_str::<Value>(&json_text) {
        let list: Vec<Value> = if let Some(arr) = parsed.as_array() {
          arr.clone()
        } else if let Some(arr) = parsed.get("tasks").and_then(|v| v.as_array()) {
          arr.clone()
        } else {
          Vec::new()
        };
        for (idx, item) in list.iter().enumerate() {
          let title = item
            .get("title")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
          let instructions = item
            .get("instructions")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
          if title.is_empty() && instructions.is_empty() {
            continue;
          }
          let key = item
            .get("key")
            .and_then(|v| v.as_str())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| format!("t{}", idx + 1));
          let str_array = |v: Option<&Value>| -> Vec<String> {
            v.and_then(|x| x.as_array())
              .map(|arr| {
                arr.iter()
                  .filter_map(|x| x.as_str().map(String::from))
                  .collect()
              })
              .unwrap_or_default()
          };
          raw_tasks.push(RawPlan {
            key,
            title: if title.is_empty() {
              instructions.chars().take(80).collect()
            } else {
              title.clone()
            },
            instructions: if instructions.is_empty() {
              title
            } else {
              instructions
            },
            assignee: resolve_assignee(
              item.get("assigneeAccountId")
                .and_then(|v| v.as_str())
                .or_else(|| item.get("assignee").and_then(|v| v.as_str()))
                .unwrap_or(""),
            ),
            depends_on_keys: str_array(
              item.get("dependsOnKeys").or_else(|| item.get("dependsOn")),
            ),
            skill_ids: str_array(item.get("skillIds")),
          });
        }
      }
    }
    if raw_tasks.is_empty() {
      for line in text.lines() {
        let trimmed = line.trim();
        let Some(body) = trimmed
          .strip_prefix("- ")
          .or_else(|| trimmed.strip_prefix("* "))
        else {
          continue;
        };
        let parts: Vec<String> = body
          .split('|')
          .map(|p| p.trim().to_string())
          .collect();
        if parts.len() < 2 || parts[0].is_empty() {
          continue;
        }
        let second = parts[1].clone();
        let assignee_known = project.members.iter().any(|m| {
          m.account_id == second || m.alias.to_lowercase() == second.to_lowercase()
        });
        let instructions = if assignee_known {
          parts[2..].join(" | ")
        } else {
          parts[1..].join(" | ")
        };
        raw_tasks.push(RawPlan {
          key: format!("t{}", raw_tasks.len() + 1),
          title: parts[0].chars().take(300).collect(),
          instructions: if instructions.is_empty() {
            parts[0].clone()
          } else {
            instructions
          },
          assignee: if assignee_known {
            resolve_assignee(&second)
          } else {
            fallback_assignee.clone()
          },
          depends_on_keys: Vec::new(),
          skill_ids: Vec::new(),
        });
        if raw_tasks.len() >= 60 {
          break;
        }
      }
    }
    if raw_tasks.is_empty() {
      return (
        Vec::new(),
        "The coordinator reply did not contain a usable task breakdown (no JSON task block or task list was found). Nothing was added; try Auto-plan again or add tasks manually."
          .into(),
      );
    }
    let mut id_by_key: HashMap<String, String> = HashMap::new();
    for raw in raw_tasks.iter().take(60) {
      id_by_key
        .entry(raw.key.clone())
        .or_insert_with(|| uuid::Uuid::new_v4().to_string());
    }
    let mut tasks: Vec<NetworkTask> = raw_tasks
      .iter()
      .take(60)
      .map(|raw| NetworkTask {
        id: id_by_key
          .get(&raw.key)
          .cloned()
          .unwrap_or_else(|| uuid::Uuid::new_v4().to_string()),
        title: raw.title.clone(),
        instructions: raw.instructions.clone(),
        assignee_account_id: raw.assignee.clone(),
        depends_on: raw
          .depends_on_keys
          .iter()
          .filter_map(|key| id_by_key.get(key).cloned())
          .collect(),
        status: "pending".into(),
        result: String::new(),
        error: String::new(),
        skill_ids: raw.skill_ids.iter().take(8).cloned().collect(),
      })
      .collect();
    for task in tasks.iter_mut() {
      let own = task.id.clone();
      task.depends_on.retain(|dep| dep != &own);
    }
    let mut guard = 0;
    while !Self::network_dependency_cycle(&tasks).is_empty() && guard < 120 {
      guard += 1;
      let cycle = Self::network_dependency_cycle(&tasks);
      if cycle.len() < 2 {
        break;
      }
      let last_id = cycle[cycle.len() - 2].clone();
      let first_id = cycle[0].clone();
      if let Some(task) = tasks.iter_mut().find(|t| t.id == last_id) {
        task.depends_on.retain(|dep| dep != &first_id);
      } else {
        break;
      }
    }
    (tasks, String::new())
  }

  /// Starts async coordinator planning; proposed tasks land as pending
  /// drafts for human review and are never auto-run.
  async fn start_network_plan(
    self: &Arc<Self>,
    app: &AppHandle,
    project_id: &str,
  ) -> Result<NetworkProject, String> {
    let project = {
      let mut st = self.inner.lock().await;
      let Some(p) = st
        .store
        .network_projects
        .iter()
        .find(|p| p.id == project_id)
        .cloned()
      else {
        return Err("Project not found.".into());
      };
      let errors = Self::validate_network_project_locked(&st, &p, false, true);
      if !errors.is_empty() {
        return Err(errors.join(" "));
      }
      if st.network_planning_projects.contains(project_id) {
        return Err(
          "Auto-plan is already running for this project; wait for the coordinator's proposal."
            .into(),
        );
      }
      if st.network_running_projects.contains(project_id) {
        return Err("Wait for the current run to finish before auto-planning.".into());
      }
      st.network_planning_projects.insert(project_id.to_string());
      Self::network_log_locked(
        &mut st,
        project_id,
        "Auto-plan started: asking the coordinator for a task breakdown. Proposed tasks will land as drafts for your review; nothing runs automatically.",
      );
      st.store
        .network_projects
        .iter()
        .find(|x| x.id == project_id)
        .cloned()
        .unwrap_or(p)
    };
    self.persist_and_emit(app).await;
    let mgr = Arc::clone(self);
    let app2 = app.clone();
    let pid = project_id.to_string();
    tauri::async_runtime::spawn(async move {
      mgr.run_network_plan(&app2, &pid).await;
    });
    Ok(project)
  }

  async fn run_network_plan(self: &Arc<Self>, app: &AppHandle, project_id: &str) {
    let Some(p) = self.network_project_clone(project_id).await else {
      let mut st = self.inner.lock().await;
      st.network_planning_projects.remove(project_id);
      return;
    };
    let Some(coordinator) = p
      .members
      .iter()
      .find(|m| m.role == "coordinator")
      .cloned()
    else {
      let mut st = self.inner.lock().await;
      st.network_planning_projects.remove(project_id);
      return;
    };
    // Planning is dispatched like a task but never lands on the board.
    let plan_task = NetworkTask {
      id: format!("plan-{}", uuid::Uuid::new_v4()),
      title: "Auto-plan".into(),
      instructions: String::new(),
      assignee_account_id: coordinator.account_id.clone(),
      depends_on: Vec::new(),
      status: "running".into(),
      result: String::new(),
      error: String::new(),
      skill_ids: Vec::new(),
    };
    let prompt = Self::build_network_plan_prompt(&p);
    let outcome = self
      .dispatch_network_prompt(app, &p, &coordinator, &plan_task, Some(&prompt))
      .await;
    {
      let mut st = self.inner.lock().await;
      st.network_planning_projects.remove(project_id);
      let Some(idx) = st
        .store
        .network_projects
        .iter()
        .position(|x| x.id == project_id)
      else {
        return;
      };
      match outcome {
        NetworkDispatchOutcome::Done(reply) => {
          let current = st.store.network_projects[idx].clone();
          let (parsed, error) = Self::parse_network_plan_reply(&reply, &current);
          if parsed.is_empty() {
            Self::network_log_locked(
              &mut st,
              project_id,
              &format!("Auto-plan failed: {error}"),
            );
            st.notice = Some(format!("Auto-plan failed: {error}"));
          } else {
            let room = 60usize.saturating_sub(st.store.network_projects[idx].tasks.len());
            let added: Vec<NetworkTask> = parsed.into_iter().take(room).collect();
            let added_count = added.len();
            st.store.network_projects[idx].tasks.extend(added);
            if st.store.network_projects[idx].status != "running" {
              st.store.network_projects[idx].status = "draft".into();
            }
            Self::network_log_locked(
              &mut st,
              project_id,
              &format!(
                "Auto-plan proposed {added_count} draft task(s). Review, edit, and assign them, then press Run."
              ),
            );
            let name = st.store.network_projects[idx].name.clone();
            st.notice = Some(format!(
              "Auto-plan proposed {added_count} draft task(s) for \"{name}\"; review them before running."
            ));
          }
        }
        NetworkDispatchOutcome::Blocked(reason)
        | NetworkDispatchOutcome::Failed(reason, _) => {
          Self::network_log_locked(
            &mut st,
            project_id,
            &format!("Auto-plan failed: {reason}"),
          );
          st.notice = Some(format!("Auto-plan failed: {reason}"));
        }
        NetworkDispatchOutcome::Cancelled => {
          Self::network_log_locked(&mut st, project_id, "Auto-plan cancelled.");
        }
      }
    }
    self.persist_and_emit(app).await;
  }

  /// Pause/resume/cancel/retry/reassign; mirrors applyNetworkControl in
  /// src/shared/network.ts. Returns the updated project.
  async fn control_network_project(
    self: &Arc<Self>,
    app: &AppHandle,
    project_id: &str,
    action: &str,
    task_id: &str,
    account_id: &str,
  ) -> Result<NetworkProject, String> {
    let mut stop_accounts: Vec<String> = Vec::new();
    let should_run = {
      let mut st = self.inner.lock().await;
      let Some(idx) = st
        .store
        .network_projects
        .iter()
        .position(|p| p.id == project_id)
      else {
        return Err("Project not found.".into());
      };
      let mut should_run = false;
      match action {
        "pause" => {
          if st.store.network_projects[idx].status != "running" {
            return Err("Only a running project can be paused.".into());
          }
          st.store.network_projects[idx].status = "paused".into();
          Self::network_log_locked(
            &mut st,
            project_id,
            "Run paused. Tasks already running will finish; no new tasks will start.",
          );
        }
        "resume" => {
          if st.store.network_projects[idx].status != "paused" {
            return Err("Only a paused project can be resumed.".into());
          }
          st.store.network_projects[idx].status = "running".into();
          Self::network_log_locked(&mut st, project_id, "Run resumed.");
          should_run = true;
        }
        "cancel" => {
          if !["running", "paused"].contains(&st.store.network_projects[idx].status.as_str()) {
            return Err("Only a running or paused project can be cancelled.".into());
          }
          st.store.network_projects[idx].status = "cancelled".into();
          for task in st.store.network_projects[idx].tasks.iter_mut() {
            if task.status == "running" {
              task.status = "blocked".into();
              task.error =
                "Run cancelled by the user before this task finished. Retry to run it again."
                  .into();
            }
          }
          Self::network_log_locked(
            &mut st,
            project_id,
            "Run cancelled. Unfinished tasks can be retried.",
          );
          stop_accounts = st.network_active_accounts.iter().cloned().collect();
        }
        "retryTask" => {
          let Some(t_idx) = st.store.network_projects[idx]
            .tasks
            .iter()
            .position(|t| t.id == task_id)
          else {
            return Err("Task not found.".into());
          };
          if st.store.network_projects[idx].tasks[t_idx].status == "running" {
            return Err("That task is already running.".into());
          }
          if st.store.network_projects[idx].tasks[t_idx].status == "done"
            && st.store.network_projects[idx].status == "running"
          {
            return Err(
              "Wait for the current run to finish before retrying a completed task.".into(),
            );
          }
          let title = st.store.network_projects[idx].tasks[t_idx].title.clone();
          st.store.network_projects[idx].tasks[t_idx].status = "pending".into();
          st.store.network_projects[idx].tasks[t_idx].result = String::new();
          st.store.network_projects[idx].tasks[t_idx].error = String::new();
          for task in st.store.network_projects[idx].tasks.iter_mut() {
            if task.status == "blocked" && task.depends_on.iter().any(|d| d == task_id) {
              task.status = "pending".into();
              task.error = String::new();
            }
          }
          // Retrying a worker after integration invalidates the final
          // result; integration re-runs when dependencies are done again.
          let integration_id = st
            .store
            .network_integration_task_ids
            .get(project_id)
            .cloned();
          if integration_id.as_deref() != Some(task_id)
            && !st.store.network_projects[idx].final_result.is_empty()
          {
            st.store.network_projects[idx].final_result = String::new();
            if let Some(integration_id) = integration_id {
              if let Some(task) = st.store.network_projects[idx]
                .tasks
                .iter_mut()
                .find(|t| t.id == integration_id)
              {
                if task.status == "done" {
                  task.status = "pending".into();
                  task.result = String::new();
                  task.error = String::new();
                }
              }
            }
            Self::network_log_locked(
              &mut st,
              project_id,
              "Final result cleared because a task is being retried; integration will run again.",
            );
          }
          st.store.network_projects[idx].status = "running".into();
          Self::network_log_locked(
            &mut st,
            project_id,
            &format!(
              "Retrying task \"{}\".",
              if title.is_empty() { "Untitled task" } else { &title }
            ),
          );
          should_run = true;
        }
        "reassignTask" => {
          let Some(member) = st.store.network_projects[idx]
            .members
            .iter()
            .find(|m| m.account_id == account_id)
            .cloned()
          else {
            return Err("Choose a team member to reassign the task to.".into());
          };
          let Some(task) = st.store.network_projects[idx]
            .tasks
            .iter_mut()
            .find(|t| t.id == task_id)
          else {
            return Err("Task not found.".into());
          };
          if task.status == "running" {
            return Err(
              "That task is running; pause or cancel the run before reassigning it.".into(),
            );
          }
          let title = task.title.clone();
          task.assignee_account_id = member.account_id.clone();
          if task.status == "failed" || task.status == "blocked" {
            task.status = "pending".into();
            task.error = String::new();
          }
          Self::network_log_locked(
            &mut st,
            project_id,
            &format!(
              "Task \"{}\" reassigned to {}.",
              if title.is_empty() { "Untitled task" } else { &title },
              member.alias
            ),
          );
          should_run = st.store.network_projects[idx].status == "running";
        }
        other => return Err(format!("Unknown control action: {other}")),
      }
      should_run
    };
    self.persist_and_emit(app).await;
    // Best effort: stop generation in the member chats we dispatched to.
    if !stop_accounts.is_empty() {
      let (labels, overrides) = {
        let st = self.inner.lock().await;
        let labels: Vec<String> = stop_accounts
          .iter()
          .filter_map(|id| st.warm_pool.get(id).map(|e| e.webview_label.clone()))
          .collect();
        (labels, st.store.site_adapter_overrides.clone())
      };
      for label in labels {
        if let Some(wv) = app.get_webview(&label) {
          let host = wv
            .url()
            .ok()
            .and_then(|u| u.host_str().map(String::from))
            .unwrap_or_else(|| "muse.ai".into());
          let adapter = resolve_adapter_for_host(&overrides, &host);
          let _ = wv.eval(&muse_scripts::build_stop_group_webview_js(&adapter));
        }
      }
    }
    if should_run {
      // Reuse the run starter for validation + integration-task upkeep;
      // it is a no-op spawn when the engine is already active.
      return self.start_network_run(app, project_id).await;
    }
    self.network_project_clone(project_id)
      .await
      .ok_or_else(|| "Project not found.".to_string())
  }

  async fn dispatch_network_task(
    self: &Arc<Self>,
    app: &AppHandle,
    project_id: &str,
    task_id: &str,
  ) {
    let Some(p) = self.network_project_clone(project_id).await else {
      return;
    };
    let Some(task) = p.tasks.iter().find(|t| t.id == task_id).cloned() else {
      return;
    };
    let Some(member) = p
      .members
      .iter()
      .find(|m| m.account_id == task.assignee_account_id)
      .cloned()
    else {
      self
        .network_task_outcome(
          app,
          project_id,
          task_id,
          "blocked",
          "",
          "The assignee is no longer a team member. Reassign this task, then retry.",
        )
        .await;
      return;
    };
    {
      let mut st = self.inner.lock().await;
      if let Some(proj) = st
        .store
        .network_projects
        .iter_mut()
        .find(|x| x.id == project_id)
      {
        if let Some(t) = proj.tasks.iter_mut().find(|t| t.id == task_id) {
          t.status = "running".into();
          t.error = String::new();
        }
      }
      Self::network_log_locked(
        &mut st,
        project_id,
        &format!(
          "Dispatching \"{}\" to {} ({}).",
          task.title, member.alias, member.role
        ),
      );
    }
    self.persist_and_emit(app).await;

    let outcome = self
      .dispatch_network_prompt(app, &p, &member, &task, None)
      .await;
    match outcome {
      NetworkDispatchOutcome::Done(reply) => {
        {
          let mut st = self.inner.lock().await;
          Self::network_log_locked(
            &mut st,
            project_id,
            &format!(
              "\"{}\" done ({}); reply text captured to the board.",
              task.title, member.alias
            ),
          );
        }
        self
          .network_task_outcome(app, project_id, task_id, "done", &reply, "")
          .await;
      }
      NetworkDispatchOutcome::Blocked(reason) => {
        {
          let mut st = self.inner.lock().await;
          Self::network_log_locked(
            &mut st,
            project_id,
            &format!("\"{}\" blocked: {reason}", task.title),
          );
        }
        self
          .network_task_outcome(app, project_id, task_id, "blocked", "", &reason)
          .await;
      }
      NetworkDispatchOutcome::Failed(reason, partial) => {
        {
          let mut st = self.inner.lock().await;
          Self::network_log_locked(
            &mut st,
            project_id,
            &format!("\"{}\" failed: {reason}", task.title),
          );
        }
        self
          .network_task_outcome(app, project_id, task_id, "failed", &partial, &reason)
          .await;
      }
      NetworkDispatchOutcome::Cancelled => {
        self
          .network_task_outcome(
            app,
            project_id,
            task_id,
            "blocked",
            "",
            "Run cancelled by the user before this task finished. Retry to run it again.",
          )
          .await;
      }
    }
  }

  /// Sends one prompt into the member's dedicated project chat and waits
  /// for the reply text. Shared by task dispatch and coordinator planning.
  async fn dispatch_network_prompt(
    self: &Arc<Self>,
    app: &AppHandle,
    project: &NetworkProject,
    member: &NetworkMember,
    task: &NetworkTask,
    prompt_override: Option<&str>,
  ) -> NetworkDispatchOutcome {
    let project_id = project.id.clone();
    let (account, skills, dep_outputs, is_integration, adapter_overrides) = {
      let mut st = self.inner.lock().await;
      let account = st
        .store
        .accounts
        .iter()
        .find(|a| a.id == member.account_id)
        .cloned();
      let mut skill_ids: Vec<String> = Vec::new();
      for sid in member.skill_ids.iter().chain(task.skill_ids.iter()) {
        if !skill_ids.contains(sid) {
          skill_ids.push(sid.clone());
          if skill_ids.len() >= 8 {
            break;
          }
        }
      }
      let mut skills: Vec<SkillRecord> = Vec::new();
      for sid in &skill_ids {
        match st.store.skills.iter().find(|s| &s.id == sid) {
          Some(sk) if sk.enabled => skills.push(sk.clone()),
          _ => Self::network_log_locked(
            &mut st,
            &project_id,
            &format!(
              "Skill {sid} attached to \"{}\" is missing or disabled in the library; dispatching without it.",
              task.title
            ),
          ),
        }
      }
      let dep_outputs = if prompt_override.is_none() {
        Self::network_dep_outputs_locked(&st, project, task)
      } else {
        Vec::new()
      };
      let is_integration = st
        .store
        .network_integration_task_ids
        .get(&project_id)
        .map(|id| id == &task.id)
        .unwrap_or(false);
      (
        account,
        skills,
        dep_outputs,
        is_integration,
        st.store.site_adapter_overrides.clone(),
      )
    };
    let Some(account) = account else {
      return NetworkDispatchOutcome::Blocked(format!(
        "{}: account no longer exists. Reassign this task to another member.",
        member.alias
      ));
    };
    if account.auth_state == "logged_out" {
      return NetworkDispatchOutcome::Blocked(format!(
        "{} is signed out. Sign in to that account, then retry this task.",
        member.alias
      ));
    }
    if evaluate_account_quota(&account).depleted {
      return NetworkDispatchOutcome::Blocked(format!(
        "{} is out of quota. Reassign this task or wait for quota to reset, then retry.",
        member.alias
      ));
    }
    {
      let st = self.inner.lock().await;
      if st.transfer_in_progress || st.attach_skills_in_progress {
        return NetworkDispatchOutcome::Blocked(
          "A chat Transfer or Skills attach is using an account chat. Retry this task when it finishes."
            .into(),
        );
      }
    }

    // Serialize with group-chat turns on the same account so two prompts
    // never collide in one webview (same lock group dispatch uses).
    let busy_key = format!("muse:{}", member.account_id);
    {
      let mut st = self.inner.lock().await;
      *st.in_flight_group_counts.entry(busy_key.clone()).or_insert(0) += 1;
      st.busy_members.insert(busy_key.clone());
      Self::apply_layout_locked(app, &mut st);
    }
    let outcome = self
      .dispatch_network_prompt_inner(
        app,
        project,
        member,
        task,
        prompt_override,
        &skills,
        &dep_outputs,
        is_integration,
        &adapter_overrides,
        &busy_key,
      )
      .await;
    {
      let mut st = self.inner.lock().await;
      st.active_member_turns.remove(&busy_key);
      st.network_active_accounts.remove(&member.account_id);
      if let Some(count) = st.in_flight_group_counts.get_mut(&busy_key) {
        *count = count.saturating_sub(1);
        if *count == 0 {
          st.in_flight_group_counts.remove(&busy_key);
          st.busy_members.remove(&busy_key);
        }
      }
      Self::apply_layout_locked(app, &mut st);
    }
    outcome
  }

  #[allow(clippy::too_many_arguments)]
  async fn dispatch_network_prompt_inner(
    self: &Arc<Self>,
    app: &AppHandle,
    project: &NetworkProject,
    member: &NetworkMember,
    task: &NetworkTask,
    prompt_override: Option<&str>,
    skills: &[SkillRecord],
    dep_outputs: &[(String, String)],
    is_integration: bool,
    adapter_overrides: &[SiteAdapterConfig],
    busy_key: &str,
  ) -> NetworkDispatchOutcome {
    use base64::Engine;
    let project_id = &project.id;
    let is_cancelled = |p: &Option<NetworkProject>| {
      p.as_ref().map(|x| x.status.as_str()) == Some("cancelled")
    };
    let lock_deadline = now_ms() + 20 * 60 * 1000;
    loop {
      let acquired = {
        let mut st = self.inner.lock().await;
        if !st.active_member_turns.contains(busy_key) {
          st.active_member_turns.insert(busy_key.to_string());
          st.network_active_accounts.insert(member.account_id.clone());
          true
        } else {
          false
        }
      };
      if acquired {
        break;
      }
      if is_cancelled(&self.network_project_clone(project_id).await) {
        return NetworkDispatchOutcome::Cancelled;
      }
      if now_ms() > lock_deadline {
        return NetworkDispatchOutcome::Blocked(format!(
          "{} stayed busy with another chat turn for 20 minutes. Retry this task.",
          member.alias
        ));
      }
      tokio::time::sleep(Duration::from_millis(250)).await;
    }
    if is_cancelled(&self.network_project_clone(project_id).await) {
      return NetworkDispatchOutcome::Cancelled;
    }

    let label = match self.ensure_account_view(app, &member.account_id, false).await {
      Ok(label) => label,
      Err(e) => {
        return NetworkDispatchOutcome::Blocked(format!(
          "Could not open {}'s account view: {e}. Retry this task.",
          member.alias
        ));
      }
    };
    self.recompute_bounds(app).await;
    let Some(wv) = app.get_webview(&label) else {
      return NetworkDispatchOutcome::Blocked(format!(
        "Could not open {}'s account view. Retry this task.",
        member.alias
      ));
    };
    let _ = wv.eval("window.__museSetBgSuspended && window.__museSetBgSuspended(false);");
    for _ in 0..60 {
      let ready = {
        let st = self.inner.lock().await;
        st.warm_pool
          .get(&member.account_id)
          .map(|e| e.ready)
          .unwrap_or(false)
      };
      if ready {
        break;
      }
      if is_cancelled(&self.network_project_clone(project_id).await) {
        return NetworkDispatchOutcome::Cancelled;
      }
      tokio::time::sleep(Duration::from_millis(350)).await;
    }
    let _ = Self::eval_json(&wv, muse_scripts::WAKE_GROUP_WEBVIEW_JS).await;
    tokio::time::sleep(Duration::from_millis(380)).await;
    if is_cancelled(&self.network_project_clone(project_id).await) {
      return NetworkDispatchOutcome::Cancelled;
    }
    let host = wv
      .url()
      .ok()
      .and_then(|u| u.host_str().map(String::from))
      .unwrap_or_else(|| "muse.ai".into());
    let adapter = resolve_adapter_for_host(adapter_overrides, &host);

    // Dedicated project chat for this member (group side-chat machinery).
    if let Some(reason) = self
      .ensure_network_thread(app, &wv, &adapter, project_id, &member.account_id)
      .await
    {
      return NetworkDispatchOutcome::Blocked(reason);
    }
    if is_cancelled(&self.network_project_clone(project_id).await) {
      return NetworkDispatchOutcome::Cancelled;
    }

    let dep_text = Self::network_dep_text(dep_outputs);
    let attach_dep_file = dep_text.len() > 12000;
    let dep_file_name: Option<String> = if attach_dep_file {
      let slug: String = format!("{}-{}", project.name, task.title)
        .to_lowercase()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect::<String>()
        .trim_matches('-')
        .chars()
        .take(60)
        .collect();
      Some(format!(
        "muse-network-inputs-{}.md",
        if slug.is_empty() { "task" } else { &slug }
      ))
    } else {
      None
    };

    let make_prompt = |attached_skill_names: &[String],
                       inline_skills: &[(String, String)],
                       use_dep_file: bool,
                       dep_outputs_override: &[(String, String)]|
     -> String {
      if let Some(prompt_override) = prompt_override {
        if inline_skills.is_empty() && attached_skill_names.is_empty() {
          return prompt_override.to_string();
        }
        let mut head = prompt_override.to_string();
        if !attached_skill_names.is_empty() {
          let names = attached_skill_names
            .iter()
            .map(|n| format!("\"{}\"", n.replace('"', "'")))
            .collect::<Vec<_>>()
            .join(", ");
          head.push_str(&format!(
            "\n\n[Attached skills] The attached skill file(s) {names} contain instructions for this work. Read and follow them."
          ));
        }
        for (name, content) in inline_skills {
          head.push_str(&format!("\n\n[Skill: \"{name}\"]\n{content}"));
        }
        return head;
      }
      Self::build_network_prompt(
        is_integration,
        project,
        member,
        task,
        dep_outputs_override,
        if use_dep_file {
          dep_file_name.as_deref()
        } else {
          None
        },
        attached_skill_names,
        inline_skills,
      )
    };

    // Baseline chat state, captured before anything is submitted, so the
    // new reply can be told apart from earlier project-chat turns.
    let baseline = Self::eval_json(&wv, muse_scripts::RELAY_READ_CHAT_JS)
      .await
      .unwrap_or(Value::Null);
    let baseline_user_total = baseline
      .get("totalUserMessages")
      .and_then(|v| v.as_i64())
      .unwrap_or(0);
    let baseline_messages: Vec<Value> = baseline
      .get("messages")
      .and_then(|v| v.as_array())
      .cloned()
      .unwrap_or_default();
    let baseline_assistant_count = baseline_messages
      .iter()
      .filter(|m| m.get("role").and_then(|r| r.as_str()) == Some("assistant"))
      .count();
    let baseline_last_assistant = baseline_messages
      .iter()
      .rev()
      .find(|m| m.get("role").and_then(|r| r.as_str()) == Some("assistant"))
      .and_then(|m| {
        m.get("content")
          .or_else(|| m.get("text"))
          .and_then(|t| t.as_str())
          .map(String::from)
      })
      .unwrap_or_default();

    // Attach skill files (+ dependency file when large) with the prompt on
    // the last file, exactly like Skills attach; fall back to inlining
    // skill contents and dependency outputs in the message.
    let mut files: Vec<(String, String)> = Vec::new();
    let mut used_names: HashSet<String> = HashSet::new();
    for sk in skills {
      let raw_slug = if sk.slug.trim().is_empty() {
        sk.name.as_str()
      } else {
        sk.slug.as_str()
      };
      let slug = slugify_skill_name(raw_slug);
      let mut file_name = format!("{slug}-SKILL.md");
      let mut suffix = 2usize;
      while !used_names.insert(file_name.clone()) {
        file_name = format!("{slug}-{suffix}-SKILL.md");
        suffix += 1;
      }
      files.push((
        file_name,
        base64::engine::general_purpose::STANDARD
          .encode(serialize_skill_markdown(sk).as_bytes()),
      ));
    }
    if attach_dep_file {
      if let Some(dep_file_name) = &dep_file_name {
        let content = format!(
          "# Muse Network inputs for \"{}\"\n\nProject: {}\n\nThese are the completed outputs of the tasks this task depends on. Read them before starting.\n\n{dep_text}\n",
          task.title, project.name
        );
        files.push((
          dep_file_name.clone(),
          base64::engine::general_purpose::STANDARD.encode(content.as_bytes()),
        ));
      }
    }

    let mut submitted = false;
    let mut file_error = String::new();
    if !files.is_empty() {
      let skill_names: Vec<String> = skills.iter().map(|s| s.name.clone()).collect();
      let prompt = make_prompt(&skill_names, &[], attach_dep_file, dep_outputs);
      let last_idx = files.len() - 1;
      for (index, (file_name, b64)) in files.iter().enumerate() {
        if index > 0 {
          tokio::time::sleep(Duration::from_millis(450)).await;
        }
        if is_cancelled(&self.network_project_clone(project_id).await) {
          return NetworkDispatchOutcome::Cancelled;
        }
        let is_last = index == last_idx;
        let js = muse_scripts::build_upload_local_file_js(
          file_name,
          "text/markdown",
          b64,
          if is_last { prompt.as_str() } else { "" },
          is_last,
        );
        match Self::eval_json(&wv, &js).await {
          Some(res) if res.get("ok").and_then(|v| v.as_bool()) == Some(true) => {
            if is_last {
              submitted = true;
            }
          }
          Some(res) => {
            file_error = res
              .get("error")
              .and_then(|v| v.as_str())
              .filter(|s| !s.is_empty())
              .unwrap_or("the file could not be attached")
              .to_string();
            break;
          }
          None => {
            file_error = "the chat page did not respond while attaching a file".into();
            break;
          }
        }
      }
    }
    if !submitted {
      if !file_error.is_empty() {
        {
          let mut st = self.inner.lock().await;
          Self::network_log_locked(
            &mut st,
            project_id,
            &format!(
              "File attachment failed for \"{}\" ({file_error}); sending skill/dependency content inline instead.",
              task.title
            ),
          );
        }
        self.persist_and_emit(app).await;
      }
      // Inline fallback caps dependency text so one huge output cannot
      // blow up the composer; truncation is stated in the prompt itself.
      let truncated: Vec<(String, String)>;
      let inline_deps: &[(String, String)] = if dep_text.len() > 60000 {
        truncated = vec![(
          "Dependency outputs (truncated)".to_string(),
          format!(
            "{}\n\n[Truncated: dependency outputs exceeded 60000 characters and file attachment was unavailable.]",
            dep_text.chars().take(60000).collect::<String>()
          ),
        )];
        &truncated
      } else {
        dep_outputs
      };
      let inline_skills: Vec<(String, String)> = skills
        .iter()
        .map(|sk| (sk.name.clone(), serialize_skill_markdown(sk)))
        .collect();
      let prompt = make_prompt(&[], &inline_skills, false, inline_deps);
      let inject_js = muse_scripts::build_inject_composer_js(&prompt, true);
      let mut last_error = String::new();
      for attempt in 0..5 {
        if attempt > 0 {
          tokio::time::sleep(Duration::from_millis(600)).await;
        }
        if is_cancelled(&self.network_project_clone(project_id).await) {
          return NetworkDispatchOutcome::Cancelled;
        }
        match Self::eval_json(&wv, &inject_js).await {
          Some(res) if res.get("ok").and_then(|v| v.as_bool()) == Some(true) => {
            submitted = true;
            break;
          }
          Some(res) => {
            if let Some(err) = res.get("error").and_then(|v| v.as_str()) {
              if !err.is_empty() {
                last_error = err.to_string();
              }
            }
          }
          None => {}
        }
      }
      if !submitted {
        let detail = if last_error.is_empty() {
          String::new()
        } else {
          format!(" ({last_error})")
        };
        return NetworkDispatchOutcome::Failed(
          format!(
            "The task prompt could not be sent in {}'s project chat{detail}. Check that chat, then retry.",
            member.alias
          ),
          String::new(),
        );
      }
    }

    // Wait for the reply: require submission evidence, then a settled
    // (not generating) chat with a new assistant message. A pending
    // approval keeps the wait going and is surfaced in the activity log.
    let deadline = now_ms() + 15 * 60 * 1000;
    let wait_started = now_ms();
    let mut saw_submitted = false;
    let mut idle_polls = 0;
    let mut approval_logged = false;
    let mut nudge_sent = false;
    let mut latest_assistant = String::new();
    while now_ms() < deadline {
      tokio::time::sleep(Duration::from_millis(2000)).await;
      if is_cancelled(&self.network_project_clone(project_id).await) {
        return NetworkDispatchOutcome::Cancelled;
      }
      let state = Self::eval_json(&wv, muse_scripts::RELAY_READ_CHAT_JS)
        .await
        .unwrap_or(Value::Null);
      // Capture the dedicated chat URL once the thread exists so later
      // tasks return to this same chat.
      if let Some(url) = state.get("url").and_then(|v| v.as_str()) {
        if let Some(captured) =
          crate::group_thread::normalize_group_thread_url(url, &adapter.thread_url_patterns)
        {
          self
            .save_network_thread_binding(project_id, &member.account_id, &captured)
            .await;
        }
      }
      let messages: Vec<Value> = state
        .get("messages")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
      let assistant_messages: Vec<&Value> = messages
        .iter()
        .filter(|m| m.get("role").and_then(|r| r.as_str()) == Some("assistant"))
        .collect();
      if let Some(last) = assistant_messages.last() {
        if let Some(text) = last
          .get("content")
          .or_else(|| last.get("text"))
          .and_then(|t| t.as_str())
        {
          if assistant_messages.len() > baseline_assistant_count
            || text != baseline_last_assistant
          {
            latest_assistant = text.trim().to_string();
          }
        }
      }
      let user_total = state
        .get("totalUserMessages")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
      let is_generating = state
        .get("isGenerating")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
      let has_pending_approval = state
        .get("hasPendingApproval")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
      if is_generating || has_pending_approval || user_total > baseline_user_total {
        saw_submitted = true;
      }
      if has_pending_approval {
        idle_polls = 0;
        if !approval_logged {
          approval_logged = true;
          {
            let mut st = self.inner.lock().await;
            Self::network_log_locked(
              &mut st,
              project_id,
              &format!(
                "\"{}\" is waiting on an approval in {}'s project chat.",
                task.title, member.alias
              ),
            );
          }
          self.persist_and_emit(app).await;
        }
        continue;
      }
      if is_generating {
        idle_polls = 0;
        continue;
      }
      if saw_submitted {
        idle_polls += 1;
        if idle_polls >= 2 {
          if latest_assistant.is_empty() {
            return NetworkDispatchOutcome::Failed(
              format!(
                "{} finished without a readable text reply in the project chat. Open that chat to see what happened, then retry.",
                member.alias
              ),
              String::new(),
            );
          }
          return NetworkDispatchOutcome::Done(latest_assistant);
        }
        continue;
      }
      if !nudge_sent && now_ms() - wait_started >= 20_000 {
        nudge_sent = true;
        let _ = Self::eval_json(&wv, &muse_scripts::build_submit_composer_js("")).await;
      }
    }
    if saw_submitted {
      return NetworkDispatchOutcome::Failed(
        format!(
          "Timed out after 15 minutes waiting for {} to finish \"{}\" (an approval may still be pending in the project chat). Any partial reply text is kept on the task; retry to run it again.",
          member.alias, task.title
        ),
        latest_assistant,
      );
    }
    NetworkDispatchOutcome::Failed(
      format!(
        "The task prompt did not appear to be submitted in {}'s project chat. Check that chat, then retry.",
        member.alias
      ),
      String::new(),
    )
  }

  async fn save_network_thread_binding(
    self: &Arc<Self>,
    project_id: &str,
    account_id: &str,
    url: &str,
  ) {
    let mut st = self.inner.lock().await;
    if st
      .store
      .network_thread_bindings
      .get(project_id)
      .and_then(|by_account| by_account.get(account_id))
      .map(|existing| existing.as_str())
      == Some(url)
    {
      return;
    }
    st.store
      .network_thread_bindings
      .entry(project_id.to_string())
      .or_default()
      .insert(account_id.to_string(), url.to_string());
    save_store_atomic(&st.store, &st.store_path);
  }

  /// Opens (or returns to) the member's dedicated project chat, reusing
  /// the group side-chat probe/new/return scripts. Returns an error
  /// reason when isolation cannot be confirmed; sending is then blocked
  /// rather than polluting the member's main chat.
  async fn ensure_network_thread(
    self: &Arc<Self>,
    app: &AppHandle,
    wv: &tauri::Webview,
    adapter: &SiteAdapterConfig,
    project_id: &str,
    account_id: &str,
  ) -> Option<String> {
    let host = wv
      .url()
      .ok()
      .and_then(|u| u.host_str().map(String::from))
      .unwrap_or_else(|| "muse.ai".into());
    if !crate::group_thread::is_muse_host(&host) {
      return None;
    }
    let probe_js = muse_scripts::build_group_thread_probe_js(adapter);
    let bound: Option<String> = {
      let st = self.inner.lock().await;
      st.store
        .network_thread_bindings
        .get(project_id)
        .and_then(|by_account| by_account.get(account_id))
        .and_then(|raw| {
          crate::group_thread::normalize_group_thread_url(raw, &adapter.thread_url_patterns)
        })
    };
    let current_url = |probe: &Value| -> String {
      crate::group_thread::group_capture_thread_url(
        &wv.url().map(|u| u.to_string()).unwrap_or_default(),
        probe.get("url").and_then(|v| v.as_str()),
        true,
        &adapter.thread_url_patterns,
      )
      .or_else(|| crate::group_thread::group_probe_thread_url(probe, &adapter.thread_url_patterns))
      .or_else(|| {
        probe
          .get("url")
          .and_then(|v| v.as_str())
          .map(String::from)
      })
      .unwrap_or_else(|| wv.url().map(|u| u.to_string()).unwrap_or_default())
    };

    if let Some(bound) = bound {
      let mut probe = Self::eval_json(wv, &probe_js).await.unwrap_or(Value::Null);
      if probe.get("loggedOut").and_then(|v| v.as_bool()) == Some(true) {
        return Some(
          "This account's login session has expired. Sign in again in the workspace, then retry this task."
            .into(),
        );
      }
      if !crate::group_thread::group_bound_thread_url_mismatch(
        &current_url(&probe),
        Some(&bound),
      ) {
        return None;
      }
      let return_js = muse_scripts::build_group_return_to_thread_js(&bound);
      for _ in 0..2 {
        let _ = Self::eval_json(wv, &return_js).await;
        tokio::time::sleep(Duration::from_millis(650)).await;
        probe = Self::eval_json(wv, &probe_js).await.unwrap_or(Value::Null);
        if !crate::group_thread::group_bound_thread_url_mismatch(
          &current_url(&probe),
          Some(&bound),
        ) {
          return None;
        }
      }
      if let Ok(url) = Url::parse(&bound) {
        {
          let mut st = self.inner.lock().await;
          if let Some(entry) = st.warm_pool.get_mut(account_id) {
            entry.ready = false;
          }
        }
        let _ = wv.navigate(url);
        for _ in 0..35 {
          let ready = {
            let st = self.inner.lock().await;
            st.warm_pool
              .get(account_id)
              .map(|e| e.ready)
              .unwrap_or(false)
          };
          if ready {
            break;
          }
          tokio::time::sleep(Duration::from_millis(350)).await;
        }
        tokio::time::sleep(Duration::from_millis(400)).await;
        probe = Self::eval_json(wv, &probe_js).await.unwrap_or(Value::Null);
        if !crate::group_thread::group_bound_thread_url_mismatch(
          &current_url(&probe),
          Some(&bound),
        ) {
          return None;
        }
      }
      let _ = app;
      return Some(
        "Could not switch back to the member's dedicated project chat; sending was blocked to avoid polluting the main chat. Open the account, then retry this task."
          .into(),
      );
    }

    // No binding yet: wait for hydration, adopt an empty thread when the
    // account is parked on one, otherwise click "New chat" (side chat).
    let mut probe = Value::Null;
    for _ in 0..20 {
      probe = Self::eval_json(wv, &probe_js).await.unwrap_or(Value::Null);
      if probe.get("loggedOut").and_then(|v| v.as_bool()) == Some(true) {
        return Some(
          "This account's login session has expired. Sign in again in the workspace, then retry this task."
            .into(),
        );
      }
      if probe.get("hasComposer").and_then(|v| v.as_bool()) == Some(true) {
        break;
      }
      tokio::time::sleep(Duration::from_millis(500)).await;
    }
    if let Some(adopted) =
      crate::group_thread::can_adopt_current_empty_thread(&probe, &adapter.thread_url_patterns)
    {
      self
        .save_network_thread_binding(project_id, account_id, &adopted)
        .await;
      return None;
    }
    let before =
      crate::group_thread::group_probe_thread_url(&probe, &adapter.thread_url_patterns);
    let new_click_js = muse_scripts::build_group_new_thread_click_js(adapter);
    for attempt in 0..4 {
      if attempt > 0 {
        let _ = Self::eval_json(wv, muse_scripts::RELAY_OPEN_SIDE_CHATS_JS).await;
        tokio::time::sleep(Duration::from_millis(650)).await;
      }
      let mut click_res = Self::eval_json(wv, &new_click_js)
        .await
        .unwrap_or(Value::Null);
      if click_res.get("clicked").and_then(|v| v.as_bool()) != Some(true) {
        let _ = Self::eval_json(wv, muse_scripts::RELAY_OPEN_SIDE_CHATS_JS).await;
        tokio::time::sleep(Duration::from_millis(550)).await;
        click_res = Self::eval_json(wv, &new_click_js)
          .await
          .unwrap_or(Value::Null);
      }
      if click_res.get("clicked").and_then(|v| v.as_bool()) == Some(true) {
        for _ in 0..10 {
          tokio::time::sleep(Duration::from_millis(350)).await;
          let p2 = Self::eval_json(wv, &probe_js).await.unwrap_or(Value::Null);
          if let Some(new_url) =
            crate::group_thread::group_probe_thread_url(&p2, &adapter.thread_url_patterns)
          {
            if Some(&new_url) != before.as_ref() {
              self
                .save_network_thread_binding(project_id, account_id, &new_url)
                .await;
              return None;
            }
          }
          let path = p2
            .get("pathname")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_lowercase();
          if p2.get("hasComposer").and_then(|v| v.as_bool()) == Some(true)
            && (path.contains("/new") || path.contains("/draft"))
          {
            return None;
          }
        }
      }
      tokio::time::sleep(Duration::from_millis(700)).await;
    }
    Some(
      "Dedicated project chat creation was not confirmed (the page may not have finished loading); sending was blocked to avoid polluting the main chat. Warm up the account, then retry this task."
        .into(),
    )
  }

  // ---- Muse Network relay RPC payloads ----

  fn network_summary_json(p: &NetworkProject) -> Value {
    let mut counts = serde_json::Map::new();
    for status in ["pending", "running", "done", "failed", "blocked"] {
      counts.insert(
        status.to_string(),
        json!(p.tasks.iter().filter(|t| t.status == status).count()),
      );
    }
    json!({
      "id": p.id,
      "name": p.name,
      "goal": p.goal,
      "status": p.status,
      "memberCount": p.members.len(),
      "taskCounts": Value::Object(counts),
      "updatedAtMs": p.updated_at_ms,
    })
  }

  // MARK: - Multi-Account Shared Relay Vault & Auto-Handoff

  fn relay_vault_storage_key(cfg: &RelayVaultConfig, webdav: &WebDavConfig) -> String {
    match cfg.storage_mode.as_str() {
      "webdav" => format!("webdav:{}:{}", webdav.url, cfg.webdav_subdir),
      "google_drive" => format!("gdrive:{}:{}", cfg.google_drive_folder_id, cfg.google_drive_folder_name),
      _ => format!("local:{}", cfg.local_folder_path),
    }
  }

  async fn mark_emergency_dispatched(&self, file_name: &str) {
    let mut st = self.inner.lock().await;
    if !st.dispatched_emergency_files.iter().any(|f| f == file_name) {
      st.dispatched_emergency_files.push_back(file_name.to_string());
      while st.dispatched_emergency_files.len() > 200 {
        st.dispatched_emergency_files.pop_front();
      }
    }
  }

  async fn inject_text_with_wait(
    self: &Arc<Self>,
    app: &AppHandle,
    account_id: &str,
    foreground: bool,
    text: &str,
    auto_submit: bool,
    max_wait_ms: i64,
  ) -> bool {
    let _ = self.ensure_account_view(app, account_id, foreground).await;
    let deadline = now_ms() + max_wait_ms;
    while now_ms() <= deadline {
      let (logged_out, ready) = {
        let st = self.inner.lock().await;
        let lo = st
          .store
          .accounts
          .iter()
          .find(|a| a.id == account_id)
          .map(|a| a.auth_state == "logged_out")
          .unwrap_or(false);
        let r = st.warm_pool.get(account_id).map(|e| e.ready).unwrap_or(false);
        (lo, r)
      };
      if logged_out {
        return false;
      }
      if ready && self.inject_text_to_account_internal(app, account_id, text, auto_submit).await {
        return true;
      }
      tokio::time::sleep(Duration::from_millis(400)).await;
    }
    false
  }

  async fn inject_text_to_account_internal(
    &self,
    app: &AppHandle,
    account_id: &str,
    text: &str,
    auto_submit: bool,
  ) -> bool {
    let label_opt = {
      let st = self.inner.lock().await;
      st.warm_pool.get(account_id).map(|e| e.webview_label.clone())
    };
    let Some(label) = label_opt else {
      return false;
    };
    let Some(wv) = app.get_webview(&label) else {
      return false;
    };
    let js = muse_scripts::build_inject_composer_js(text, auto_submit);
    Self::eval_json(&wv, &js)
      .await
      .and_then(|v| v.get("ok").and_then(|b| b.as_bool()))
      .unwrap_or(false)
  }

  async fn extract_conversation_summary_for_account(&self, app: &AppHandle, account_id: &str) -> String {
    let label_opt = {
      let st = self.inner.lock().await;
      st.warm_pool.get(account_id).map(|e| e.webview_label.clone())
    };
    let Some(label) = label_opt else {
      return String::new();
    };
    let Some(wv) = app.get_webview(&label) else {
      return String::new();
    };
    let mut obj = Self::eval_json(&wv, muse_scripts::RELAY_READ_CHAT_JS)
      .await
      .unwrap_or(Value::Null);
    let mut msgs = obj
      .get("messages")
      .and_then(|v| v.as_array())
      .cloned()
      .unwrap_or_default();
    if msgs.is_empty() {
      obj = Self::eval_json(&wv, muse_scripts::EXPORT_CONVERSATION_JS)
        .await
        .unwrap_or(Value::Null);
      msgs = obj
        .get("messages")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    }
    if msgs.is_empty() {
      return String::new();
    }
    let start = msgs.len().saturating_sub(12);
    let mut lines = Vec::new();
    if let Some(title) = obj.get("title").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
      lines.push(format!("## {title}"));
    }
    if let Some(url) = obj.get("url").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
      lines.push(format!("> URL: {url}"));
    }
    lines.push(String::new());
    for m in &msgs[start..] {
      let role = m
        .get("role")
        .and_then(|v| v.as_str())
        .unwrap_or("msg")
        .to_uppercase();
      let content = m
        .get("content")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim();
      if content.is_empty() {
        continue;
      }
      let short: String = content.chars().take(1200).collect();
      lines.push(format!("**{role}**: {short}"));
      lines.push(String::new());
    }
    lines.join("\n")
  }

  async fn run_relay_vault_backup(
    &self,
    app: &AppHandle,
    only_account_id: Option<&str>,
  ) -> Result<(usize, String, String), String> {
    let (cfg, webdav, accounts, skills, agents, quick_prompts) = {
      let st = self.inner.lock().await;
      let accs: Vec<MuseAccountRecord> = match only_account_id {
        Some(oid) => {
          let found: Vec<_> = st.store.accounts.iter().filter(|a| a.id == oid).cloned().collect();
          if found.is_empty() {
            return Err("Specified account not found".into());
          }
          found
        }
        None => st.store.accounts.clone(),
      };
      (
        st.store.settings.relay_vault.clone(),
        st.store.settings.webdav.clone(),
        accs,
        st.store.skills.clone(),
        st.store.external_agents.clone(),
        st.store.quick_prompts.clone(),
      )
    };
    if accounts.is_empty() {
      return Err("There is no Muse account available to back up yet".into());
    }
    let ts = now_ms();
    let mut last_target = String::new();
    for acc in &accounts {
      let soul = cfg
        .account_profiles
        .iter()
        .find(|p| p.account_id == acc.id)
        .map(|p| p.soul_md.as_str())
        .unwrap_or("");
      let conv = self.extract_conversation_summary_for_account(app, &acc.id).await;
      let docs = relay_vault::build_account_vault_documents(
        acc,
        soul,
        &skills,
        &agents,
        &quick_prompts,
        &conv,
      );
      last_target = relay_vault::write_account_documents(&docs, &cfg, &webdav).await?;
    }
    let msg = format!(
      "Backed up the memory and task profiles of {} accounts to the shared vault ({})",
      accounts.len(),
      last_target
    );
    {
      let mut st = self.inner.lock().await;
      for acc in &accounts {
        if let Some(prof) = st
          .store
          .settings
          .relay_vault
          .account_profiles
          .iter_mut()
          .find(|p| p.account_id == acc.id)
        {
          prof.last_backup_at_ms = Some(ts);
        } else {
          st.store
            .settings
            .relay_vault
            .account_profiles
            .push(RelayVaultAccountProfile {
              account_id: acc.id.clone(),
              soul_md: String::new(),
              last_backup_at_ms: Some(ts),
            });
        }
      }
      st.relay_vault_status.last_backup_at_ms = Some(ts);
      st.relay_vault_status.last_message = Some(msg.clone());
      st.notice = Some(msg.clone());
    }
    Ok((accounts.len(), last_target, msg))
  }

  async fn run_emergency_handoff(
    self: &Arc<Self>,
    app: &AppHandle,
    source_account_id: &str,
    explicit_target_id: Option<&str>,
    reason: &str,
  ) -> Result<(bool, Option<String>, Option<String>, String), String> {
    let (cfg, webdav, source, next_acc, soul_md, skills_summary) = {
      let st = self.inner.lock().await;
      let source = st
        .store
        .accounts
        .iter()
        .find(|a| a.id == source_account_id)
        .cloned()
        .ok_or_else(|| "Source account not found".to_string())?;
      let cfg = st.store.settings.relay_vault.clone();
      let valid_chain: Vec<String> = cfg
        .relay_chain_account_ids
        .iter()
        .filter(|cid| st.store.accounts.iter().any(|a| &a.id == *cid))
        .cloned()
        .collect();
      let chain: Vec<String> = if valid_chain.is_empty() {
        st.store.accounts.iter().map(|a| a.id.clone()).collect()
      } else {
        valid_chain
      };
      let next_acc = explicit_target_id
        .and_then(|tid| {
          st.store
            .accounts
            .iter()
            .find(|a| a.id == tid && a.id != source.id && a.auth_state != "logged_out")
            .cloned()
        })
        .or_else(|| {
          relay_vault::pick_next_relay_account(
            &chain,
            Some(&source.id),
            &[],
            &st.store.accounts,
            cfg.relay_threshold_remaining_pct,
          )
          .cloned()
        });
      let soul = cfg
        .account_profiles
        .iter()
        .find(|p| p.account_id == source.id)
        .map(|p| p.soul_md.clone())
        .unwrap_or_default();
      let skills_sum = st
        .store
        .skills
        .iter()
        .filter(|s| s.enabled)
        .take(12)
        .map(|s| format!("- {}: {}", s.name, s.description))
        .collect::<Vec<_>>()
        .join("\n");
      (cfg, st.store.settings.webdav.clone(), source, next_acc, soul, skills_sum)
    };

    let conv = self
      .extract_conversation_summary_for_account(app, &source.id)
      .await;
    let ts = now_ms();
    let short_id: String = uuid::Uuid::new_v4().simple().to_string().chars().take(8).collect();
    let slug = relay_vault::sanitize_vault_slug(&source.alias, &source.id);
    let file_name = format!("handoff-{ts}-{slug}-{short_id}.md");
    let md = relay_vault::build_emergency_handoff_markdown(
      &short_id,
      &source.id,
      &source.alias,
      next_acc.as_ref().map(|a| a.id.as_str()),
      reason,
      &soul_md,
      &skills_summary,
      &conv,
      ts,
    );
    relay_vault::write_emergency_task(&file_name, &md, &cfg, &webdav).await?;

    let Some(target) = next_acc else {
      let msg = format!(
        "Wrote the task handoff package for \"{}\" to emergency-handoff/pending/{file_name}; no healthy receiving account is available yet, so a later scan will claim it automatically",
        source.alias
      );
      let mut st = self.inner.lock().await;
      st.relay_vault_status.last_message = Some(msg.clone());
      st.notice = Some(msg.clone());
      return Ok((false, None, Some(file_name), msg));
    };

    {
      let mut st = self.inner.lock().await;
      st.active_account_id = Some(target.id.clone());
      st.store.last_active_account_id = Some(target.id.clone());
      st.active_section = "accounts".into();
    }
    let _ = self.ensure_account_view(app, &target.id, true).await;
    self.recompute_bounds(app).await;
    let ok = self
      .inject_text_with_wait(app, &target.id, true, &md, true, 12_000)
      .await;
    if ok {
      self.mark_emergency_dispatched(&file_name).await;
      let archive_warn = match relay_vault::archive_emergency_task(&file_name, &md, &cfg, &webdav).await {
        Ok(()) => String::new(),
        Err(e) => format!("(archiving to done/ will be retried later: {e})"),
      };
      let msg = format!(
        "Automatically handed off the task from \"{}\" to \"{}\"{}",
        source.alias,
        target.alias,
        if archive_warn.is_empty() { " and archived it to done/" } else { &archive_warn }
      );
      let mut st = self.inner.lock().await;
      st.relay_vault_status.last_relay_at_ms = Some(ts);
      st.relay_vault_status.last_message = Some(msg.clone());
      st.notice = Some(msg.clone());
      Ok((true, Some(target.alias), Some(file_name), msg))
    } else {
      let msg = format!(
        "Wrote the emergency handoff package {file_name} and switched to \"{}\"; the page is not ready yet, so the next scan will continue claiming it",
        target.alias
      );
      let mut st = self.inner.lock().await;
      st.relay_vault_status.last_message = Some(msg.clone());
      st.notice = Some(msg.clone());
      Ok((false, Some(target.alias), Some(file_name), msg))
    }
  }

  async fn run_emergency_scan(
    self: &Arc<Self>,
    app: &AppHandle,
    auto_dispatch: bool,
  ) -> Result<(usize, usize, String), String> {
    let ts = now_ms();
    let (cfg, webdav, accounts, dispatched_snapshot) = {
      let mut st = self.inner.lock().await;
      st.relay_vault_last_scan_ms = ts;
      (
        st.store.settings.relay_vault.clone(),
        st.store.settings.webdav.clone(),
        st.store.accounts.clone(),
        st.dispatched_emergency_files.iter().cloned().collect::<HashSet<_>>(),
      )
    };
    let tasks = relay_vault::list_pending_emergency_tasks(&cfg, &webdav).await?;
    let valid_chain: Vec<String> = cfg
      .relay_chain_account_ids
      .iter()
      .filter(|cid| accounts.iter().any(|a| &a.id == *cid))
      .cloned()
      .collect();
    let chain: Vec<String> = if valid_chain.is_empty() {
      accounts.iter().map(|a| a.id.clone()).collect()
    } else {
      valid_chain
    };

    let mut remaining: Vec<RelayVaultEmergencyTask> = Vec::new();
    let mut dispatched_count = 0usize;

    for item in tasks {
      if dispatched_snapshot.contains(&item.meta.file_name) {
        if relay_vault::archive_emergency_task(
          &item.meta.file_name,
          &item.raw_markdown,
          &cfg,
          &webdav,
        )
        .await
        .is_err()
        {
          remaining.push(item.meta);
        }
        continue;
      }
      if !auto_dispatch {
        remaining.push(item.meta);
        continue;
      }
      let exclude_vec: Vec<&str> = if item.meta.source_account_id.is_empty() {
        vec![]
      } else {
        vec![item.meta.source_account_id.as_str()]
      };
      let target: Option<MuseAccountRecord> = if let Some(ref tid) = item.meta.target_account_id {
        if let Some(explicit) = accounts
          .iter()
          .find(|a| &a.id == tid && a.auth_state != "logged_out")
        {
          if relay_vault::remaining_quota_percent(explicit)
            .map(|r| r <= cfg.relay_threshold_remaining_pct)
            .unwrap_or(false)
          {
            relay_vault::pick_next_relay_account(
              &chain,
              Some(&explicit.id),
              &exclude_vec,
              &accounts,
              cfg.relay_threshold_remaining_pct,
            )
            .cloned()
          } else {
            Some(explicit.clone())
          }
        } else {
          relay_vault::pick_next_relay_account(
            &chain,
            if item.meta.source_account_id.is_empty() {
              None
            } else {
              Some(item.meta.source_account_id.as_str())
            },
            &exclude_vec,
            &accounts,
            cfg.relay_threshold_remaining_pct,
          )
          .cloned()
        }
      } else {
        relay_vault::pick_next_relay_account(
          &chain,
          if item.meta.source_account_id.is_empty() {
            None
          } else {
            Some(item.meta.source_account_id.as_str())
          },
          &exclude_vec,
          &accounts,
          cfg.relay_threshold_remaining_pct,
        )
        .cloned()
      };

      let Some(dest) = target else {
        remaining.push(item.meta);
        continue;
      };
      // Switch target to foreground on Windows so WebView2 renders composer cleanly (width >= 80)
      {
        let mut st = self.inner.lock().await;
        st.active_account_id = Some(dest.id.clone());
        st.store.last_active_account_id = Some(dest.id.clone());
        st.active_section = "accounts".into();
      }
      let _ = self.ensure_account_view(app, &dest.id, true).await;
      self.recompute_bounds(app).await;
      let ok = self
        .inject_text_with_wait(app, &dest.id, true, &item.raw_markdown, true, 12_000)
        .await;
      if ok {
        self.mark_emergency_dispatched(&item.meta.file_name).await;
        if relay_vault::archive_emergency_task(
          &item.meta.file_name,
          &item.raw_markdown,
          &cfg,
          &webdav,
        )
        .await
        .is_err()
        {
          remaining.push(item.meta);
        }
        dispatched_count += 1;
      } else {
        remaining.push(item.meta);
      }
    }

    let msg = if dispatched_count > 0 {
      format!(
        "Emergency folder scan complete: automatically claimed and handed off {dispatched_count} tasks, {} remaining",
        remaining.len()
      )
    } else if remaining.is_empty() {
      "Emergency folder scan complete: no pending handoff tasks".into()
    } else {
      format!("Found {} pending handoff tasks", remaining.len())
    };
    let rem_len = remaining.len();
    {
      let mut st = self.inner.lock().await;
      st.relay_vault_status.last_scan_at_ms = Some(ts);
      if dispatched_count > 0 {
        st.relay_vault_status.last_relay_at_ms = Some(now_ms());
      }
      st.relay_vault_status.pending_emergency_count = rem_len;
      st.relay_vault_status.pending_tasks = remaining;
      st.relay_vault_status.last_message = Some(msg.clone());
      st.notice = Some(msg.clone());
    }
    Ok((rem_len, dispatched_count, msg))
  }

  fn maybe_auto_relay_for_account(
    self: &Arc<Self>,
    app: AppHandle,
    acc: MuseAccountRecord,
  ) -> std::pin::Pin<Box<dyn std::future::Future<Output = ()> + Send + 'static>> {
    let this = Arc::clone(self);
    Box::pin(async move {
      let now = now_ms();
      let threshold = {
        let mut st = this.inner.lock().await;
        let thr = st.store.settings.relay_vault.relay_threshold_remaining_pct;
        if let Some(rem) = relay_vault::remaining_quota_percent(&acc) {
          if rem > thr + 5 {
            st.relay_vault_latched_accounts.remove(&acc.id);
          }
        }
        thr
      };
      let Ok(_permit) = this.relay_vault_sem.clone().try_acquire_owned() else {
        return;
      };
      let should_run = {
        let mut st = this.inner.lock().await;
        let cfg = &st.store.settings.relay_vault;
        if !cfg.enabled
          || !cfg.auto_relay_enabled
          || st.relay_vault_latched_accounts.contains(&acc.id)
        {
          false
        } else if relay_vault::should_trigger_auto_relay(
          &acc,
          &cfg.relay_chain_account_ids,
          cfg.relay_threshold_remaining_pct,
          st.relay_vault_cooldowns.get(&acc.id).copied(),
          now,
        ) {
          st.relay_vault_cooldowns.insert(acc.id.clone(), now);
          st.relay_vault_latched_accounts.insert(acc.id.clone());
          true
        } else {
          false
        }
      };
      if !should_run {
        return;
      }
      let rem = relay_vault::remaining_quota_percent(&acc).unwrap_or(0);
      let reason = format!("Automatic quota monitoring: remaining quota {rem}% ≤ threshold {threshold}%");
      if this
        .run_emergency_handoff(&app, &acc.id, None, &reason)
        .await
        .is_err()
      {
        this.inner.lock().await.relay_vault_latched_accounts.remove(&acc.id);
      }
      let _ = this.persist_and_emit(&app).await;
    })
  }

  async fn tick_relay_vault_automation(self: &Arc<Self>, app: &AppHandle) {
    let Ok(_permit) = self.relay_vault_sem.clone().try_acquire_owned() else {
      return;
    };
    let (cfg, webdav, last_scan) = {
      let st = self.inner.lock().await;
      if !st.store.settings.relay_vault.enabled {
        return;
      }
      (
        st.store.settings.relay_vault.clone(),
        st.store.settings.webdav.clone(),
        st.relay_vault_last_scan_ms,
      )
    };

    let mut dirty = false;
    if cfg.daily_backup_enabled {
      let (today, hour) = relay_vault::local_date_and_hour_now();
      let before_key = Self::relay_vault_storage_key(&cfg, &webdav);
      if cfg.last_daily_backup_date != today && hour >= cfg.daily_backup_hour {
        if self.run_relay_vault_backup(app, None).await.is_ok() {
          let mut st = self.inner.lock().await;
          let after_key = Self::relay_vault_storage_key(
            &st.store.settings.relay_vault,
            &st.store.settings.webdav,
          );
          if after_key == before_key {
            st.store.settings.relay_vault.last_daily_backup_date = today;
          }
          dirty = true;
        }
      }
    }

    let interval_ms = (cfg.emergency_scan_interval_mins.max(5) as i64) * 60 * 1000;
    if cfg.auto_relay_enabled && now_ms() - last_scan >= interval_ms {
      let _ = self.run_emergency_scan(app, true).await;
      dirty = true;
    }

    if dirty {
      let _ = self.persist_and_emit(app).await;
    }
  }

  pub async fn handle_mcp_gateway_tool(
    self: &Arc<Self>,
    app: &AppHandle,
    name: &str,
    arguments: &Value,
  ) -> Value {
    match name {
      "muse_list_accounts" => {
        let st = self.inner.lock().await;
        let list: Vec<Value> = st
          .store
          .accounts
          .iter()
          .map(|acc| {
            let rem = acc.quota_percent.map(|u| (100 - u).clamp(0, 100));
            json!({
              "id": acc.id,
              "alias": acc.alias,
              "authState": acc.auth_state,
              "remainingPercent": rem,
              "botState": st.account_bot_states.get(&acc.id).cloned().unwrap_or_else(|| "idle".into()),
              "isActive": st.active_account_id.as_deref() == Some(acc.id.as_str())
            })
          })
          .collect();
        json!({ "ok": true, "accounts": list })
      }

      "muse_send_prompt" => {
        let prompt = arguments
          .get("prompt")
          .and_then(|v| v.as_str())
          .unwrap_or("")
          .trim()
          .to_string();
        if prompt.is_empty() {
          return json!({ "ok": false, "error": "prompt is required" });
        }
        let auto_submit = arguments
          .get("autoSubmit")
          .and_then(|v| v.as_bool())
          .unwrap_or(true);
        let requested_id = arguments
          .get("accountId")
          .and_then(|v| v.as_str())
          .unwrap_or("")
          .trim()
          .to_string();
        let target_opt = {
          let st = self.inner.lock().await;
          if !requested_id.is_empty() {
            st.store
              .accounts
              .iter()
              .find(|a| a.id == requested_id)
              .map(|a| (a.id.clone(), a.alias.clone()))
          } else {
            st.store
              .accounts
              .iter()
              .filter(|a| a.auth_state != "logged_out")
              .max_by_key(|a| a.quota_percent.map(|u| 100 - u).unwrap_or(50))
              .map(|a| (a.id.clone(), a.alias.clone()))
          }
        };
        let Some((target_id, alias)) = target_opt else {
          return json!({ "ok": false, "error": "No eligible Muse account found" });
        };
        let is_fg = {
          let st = self.inner.lock().await;
          st.active_account_id.as_deref() == Some(target_id.as_str())
            || st.split_secondary_account_id.as_deref() == Some(target_id.as_str())
        };
        let _ = self.ensure_account_view(app, &target_id, is_fg).await;
        let label_opt = {
          let st = self.inner.lock().await;
          st.warm_pool.get(&target_id).map(|e| e.webview_label.clone())
        };
        let Some(wv) = label_opt.and_then(|l| app.get_webview(&l)) else {
          return json!({ "ok": false, "error": "Account container unavailable" });
        };
        let _ = wv.eval("window.__museSetBgSuspended && window.__museSetBgSuspended(false);");
        let js = muse_scripts::build_inject_composer_js(&prompt, auto_submit);
        let mut res = Self::eval_json(&wv, &js)
          .await
          .unwrap_or_else(|| json!({ "ok": false, "error": "Injection failed" }));
        if res.get("ok").and_then(|v| v.as_bool()) == Some(true) && auto_submit {
          self.usage_tracker.record_muse_turn(&target_id, &alias, &prompt, "");
        }
        if let Some(obj) = res.as_object_mut() {
          obj.insert("accountId".into(), json!(target_id));
          obj.insert("accountAlias".into(), json!(alias));
        }
        res
      }

      "muse_read_latest_output" => {
        let requested_id = arguments
          .get("accountId")
          .and_then(|v| v.as_str())
          .unwrap_or("")
          .trim()
          .to_string();
        let (target_id, label_opt, bot_state) = {
          let st = self.inner.lock().await;
          let tid = if requested_id.is_empty() {
            st.active_account_id.clone().unwrap_or_default()
          } else {
            requested_id
          };
          let lbl = st.warm_pool.get(&tid).map(|e| e.webview_label.clone());
          let bs = st
            .account_bot_states
            .get(&tid)
            .cloned()
            .unwrap_or_else(|| "idle".into());
          (tid, lbl, bs)
        };
        let Some(wv) = label_opt.and_then(|l| app.get_webview(&l)) else {
          return json!({ "ok": false, "error": "Account container is not warm" });
        };
        let val = Self::eval_json(&wv, muse_scripts::RELAY_READ_CHAT_JS)
          .await
          .unwrap_or(Value::Null);
        let msgs = val
          .get("messages")
          .and_then(|v| v.as_array())
          .cloned()
          .unwrap_or_default();
        let start_idx = msgs
          .iter()
          .rposition(|m| m.get("role").and_then(|v| v.as_str()) == Some("user"))
          .map(|i| i + 1)
          .or_else(|| msgs.iter().rposition(|m| m.get("role").and_then(|v| v.as_str()) == Some("assistant")))
          .unwrap_or(0);
        let mut text_parts: Vec<String> = Vec::new();
        let mut images: Vec<String> = Vec::new();
        let mut videos: Vec<Value> = Vec::new();
        if start_idx < msgs.len() {
          for msg in &msgs[start_idx..] {
            if let Some(c) = msg.get("content").and_then(|v| v.as_str()) {
              let t = c.trim();
              if !t.is_empty() {
                text_parts.push(t.to_string());
              }
            }
            if let Some(arr) = msg.get("images").and_then(|v| v.as_array()) {
              for item in arr {
                if let Some(s) = item.as_str() {
                  if !s.is_empty() && !images.iter().any(|x| x == s) && images.len() < 4 {
                    images.push(s.to_string());
                  }
                }
              }
            }
            if let Some(arr) = msg.get("videos").and_then(|v| v.as_array()) {
              for item in arr {
                if item.is_object() && videos.len() < 2 {
                  videos.push(item.clone());
                }
              }
            }
          }
        }
        json!({
          "ok": true,
          "accountId": target_id,
          "botState": bot_state,
          "text": text_parts.join("\n"),
          "images": images,
          "videos": videos
        })
      }

      "muse_switch_account" => {
        let target_id = arguments
          .get("accountId")
          .and_then(|v| v.as_str())
          .unwrap_or("")
          .trim()
          .to_string();
        if target_id.is_empty() {
          return json!({ "ok": false, "error": "accountId is required" });
        }
        {
          let mut st = self.inner.lock().await;
          if !st.store.accounts.iter().any(|a| a.id == target_id) {
            return json!({ "ok": false, "error": "Account not found" });
          }
          let prev_active = st.active_account_id.clone();
          if st.split_secondary_account_id.as_deref() == Some(target_id.as_str()) {
            st.split_secondary_account_id = prev_active.filter(|p| p != &target_id);
          }
          st.active_account_id = Some(target_id.clone());
          st.store.last_active_account_id = Some(target_id.clone());
          st.notice = None;
          st.active_section = "accounts".into();
        }
        let _ = self.ensure_account_view(app, &target_id, true).await;
        let _ = self.persist_and_emit(app).await;
        json!({ "ok": true, "activeAccountId": target_id })
      }

      "muse_upload_file" => {
        let raw_path = arguments
          .get("filePath")
          .and_then(|v| v.as_str())
          .unwrap_or("")
          .trim()
          .to_string();
        if raw_path.is_empty() {
          return json!({ "ok": false, "error": "filePath is required" });
        }
        let prompt = arguments
          .get("prompt")
          .and_then(|v| v.as_str())
          .unwrap_or("")
          .trim()
          .to_string();
        let auto_submit = arguments
          .get("autoSubmit")
          .and_then(|v| v.as_bool())
          .unwrap_or(!prompt.is_empty());
        let requested_id = arguments
          .get("accountId")
          .and_then(|v| v.as_str())
          .unwrap_or("")
          .trim()
          .to_string();

        let (bridge_enabled, allowed_dirs, target_opt) = {
          let st = self.inner.lock().await;
          let enabled = st.store.settings.local_bridge.enabled;
          let dirs = st.store.settings.local_bridge.allowed_dirs.clone();
          let tgt = if !requested_id.is_empty() {
            st.store
              .accounts
              .iter()
              .find(|a| a.id == requested_id)
              .map(|a| (a.id.clone(), a.alias.clone()))
          } else if let Some(active) = st.active_account_id.as_deref() {
            st.store
              .accounts
              .iter()
              .find(|a| a.id == active && a.auth_state != "logged_out")
              .map(|a| (a.id.clone(), a.alias.clone()))
              .or_else(|| {
                st.store
                  .accounts
                  .iter()
                  .filter(|a| a.auth_state != "logged_out")
                  .max_by_key(|a| a.quota_percent.map(|u| 100 - u).unwrap_or(50))
                  .map(|a| (a.id.clone(), a.alias.clone()))
              })
          } else {
            st.store
              .accounts
              .iter()
              .filter(|a| a.auth_state != "logged_out")
              .max_by_key(|a| a.quota_percent.map(|u| 100 - u).unwrap_or(50))
              .map(|a| (a.id.clone(), a.alias.clone()))
          };
          (enabled, dirs, tgt)
        };

        if !bridge_enabled {
          return json!({ "ok": false, "error": "Enable \"Local Computer Bridge\" and configure allowlist directories under \"Muse Code → External connections & automation\" first" });
        }
        if allowed_dirs.is_empty() {
          return json!({ "ok": false, "error": "Add at least one allowlist directory under \"Local Computer Bridge\" first to protect local files" });
        }
        let resolved = match crate::local_bridge::resolve_whitelisted_path(&raw_path, &allowed_dirs, false) {
          Ok(p) => p,
          Err(e) => return json!({ "ok": false, "error": e }),
        };
        const MAX_UPLOAD_BYTES: usize = 20 * 1024 * 1024;
        let resolved_clone = resolved.clone();
        let read_res: Result<String, String> = tokio::task::spawn_blocking(move || {
          use base64::Engine;
          use std::io::Read;
          let meta = std::fs::metadata(&resolved_clone)
            .map_err(|e| format!("Failed to read file information: {e}"))?;
          if !meta.is_file() {
            return Err("Target path is not a regular file".into());
          }
          if meta.len() == 0 {
            return Err("Target file is empty".into());
          }
          if meta.len() > MAX_UPLOAD_BYTES as u64 {
            return Err("File size exceeds the 20 MB limit".into());
          }
          let file = std::fs::File::open(&resolved_clone)
            .map_err(|e| format!("Failed to open the file: {e}"))?;
          let mut buf = Vec::with_capacity((meta.len() as usize).min(MAX_UPLOAD_BYTES));
          file
            .take((MAX_UPLOAD_BYTES + 1) as u64)
            .read_to_end(&mut buf)
            .map_err(|e| format!("Failed to read the file: {e}"))?;
          if buf.is_empty() {
            return Err("Target file is empty".into());
          }
          if buf.len() > MAX_UPLOAD_BYTES {
            return Err("File size exceeds the 20 MB limit".into());
          }
          Ok(base64::engine::general_purpose::STANDARD.encode(&buf))
        })
        .await
        .unwrap_or_else(|_| Err("Background file-read task failed".into()));
        let b64 = match read_res {
          Ok(s) => s,
          Err(e) => return json!({ "ok": false, "error": e }),
        };
        let Some((target_id, alias)) = target_opt else {
          return json!({ "ok": false, "error": "No eligible Muse account found" });
        };
        let is_fg = {
          let st = self.inner.lock().await;
          st.active_account_id.as_deref() == Some(target_id.as_str())
            || st.split_secondary_account_id.as_deref() == Some(target_id.as_str())
        };
        let _ = self.ensure_account_view(app, &target_id, is_fg).await;
        for _ in 0..15 {
          let is_ready = {
            let st = self.inner.lock().await;
            st.warm_pool.get(&target_id).map(|e| e.ready).unwrap_or(false)
          };
          if is_ready {
            break;
          }
          tokio::time::sleep(Duration::from_millis(400)).await;
        }
        let label_opt = {
          let st = self.inner.lock().await;
          st.warm_pool.get(&target_id).map(|e| e.webview_label.clone())
        };
        let Some(wv) = label_opt.and_then(|l| app.get_webview(&l)) else {
          return json!({ "ok": false, "error": "Account container unavailable" });
        };
        let _ = wv.eval("window.__museSetBgSuspended && window.__museSetBgSuspended(false);");
        let file_name = resolved
          .file_name()
          .and_then(|s| s.to_str())
          .unwrap_or("upload.bin")
          .to_string();
        let ext = resolved
          .extension()
          .and_then(|s| s.to_str())
          .unwrap_or("");
        let mime = Self::guess_mime_type(ext);
        let js = muse_scripts::build_upload_local_file_js(&file_name, mime, &b64, &prompt, auto_submit);
        let mut res = Self::eval_json(&wv, &js)
          .await
          .unwrap_or_else(|| json!({ "ok": false, "error": "Upload injection failed" }));
        if let Some(obj) = res.as_object_mut() {
          obj.insert("accountId".into(), json!(target_id));
          obj.insert("accountAlias".into(), json!(alias));
        }
        res
      }

      "muse_download_media" => {
        let requested_id = arguments
          .get("accountId")
          .and_then(|v| v.as_str())
          .unwrap_or("")
          .trim()
          .to_string();
        let trigger_download = arguments
          .get("triggerDownload")
          .and_then(|v| v.as_bool())
          .unwrap_or(true);
        let prefer_original = arguments
          .get("preferOriginal")
          .and_then(|v| v.as_bool())
          .unwrap_or(true);
        let wait_seconds = arguments
          .get("waitSeconds")
          .and_then(|v| v.as_i64())
          .map(|n| n.clamp(1, 30) as u64)
          .unwrap_or(12);
        let max_items = arguments
          .get("maxItems")
          .and_then(|v| v.as_i64())
          .map(|n| n.clamp(1, 8) as usize)
          .unwrap_or(4);
        let (target_id, label_opt, before_download_ids) = {
          let st = self.inner.lock().await;
          let tid = if requested_id.is_empty() {
            st.active_account_id.clone().unwrap_or_default()
          } else {
            requested_id
          };
          let lbl = st.warm_pool.get(&tid).map(|e| e.webview_label.clone());
          let before_ids: HashSet<String> = st.downloads.iter().map(|d| d.id.clone()).collect();
          (tid, lbl, before_ids)
        };
        let Some(wv) = label_opt.and_then(|l| app.get_webview(&l)) else {
          return json!({ "ok": false, "error": "Account container is not warm" });
        };
        let started_at_ms = now_ms();
        let val = Self::eval_json(&wv, muse_scripts::RELAY_READ_CHAT_JS)
          .await
          .unwrap_or(Value::Null);
        let msgs = val
          .get("messages")
          .and_then(|v| v.as_array())
          .cloned()
          .unwrap_or_default();
        let start_idx = msgs
          .iter()
          .rposition(|m| m.get("role").and_then(|v| v.as_str()) == Some("user"))
          .map(|i| i + 1)
          .or_else(|| msgs.iter().rposition(|m| m.get("role").and_then(|v| v.as_str()) == Some("assistant")))
          .unwrap_or(0);
        let mut images: Vec<String> = Vec::new();
        let mut videos: Vec<Value> = Vec::new();
        let mut candidates: Vec<String> = Vec::new();
        if start_idx < msgs.len() {
          for msg in &msgs[start_idx..] {
            if let Some(arr) = msg.get("images").and_then(|v| v.as_array()) {
              for item in arr {
                if let Some(s) = item.as_str() {
                  if Self::is_safe_media_download_url(s) && !images.iter().any(|x| x == s) && images.len() < max_items {
                    images.push(s.to_string());
                    if !candidates.iter().any(|x| x == s) {
                      candidates.push(s.to_string());
                    }
                  }
                }
              }
            }
            if let Some(arr) = msg.get("videos").and_then(|v| v.as_array()) {
              for item in arr {
                if item.is_object() && videos.len() < max_items {
                  if let Some(u) = item
                    .get("url")
                    .or_else(|| item.get("src"))
                    .and_then(|v| v.as_str())
                  {
                    if Self::is_safe_media_download_url(u) {
                      videos.push(item.clone());
                      if !candidates.iter().any(|x| x == u) {
                        candidates.push(u.to_string());
                      }
                    }
                  }
                }
              }
            }
          }
        }
        let mut native_triggered_count: usize = 0;
        let mut native_actions: Vec<Value> = Vec::new();
        let mut detected_card_count: usize = 0;
        if trigger_download && prefer_original {
          for card_idx in 0..max_items {
            let open_js = muse_scripts::build_mcp_media_card_action_js(card_idx, "open_or_direct");
            let open_val = Self::eval_json(&wv, &open_js).await.unwrap_or(Value::Null);
            if let Some(tc) = open_val.get("totalCards").and_then(|v| v.as_u64()) {
              detected_card_count = tc as usize;
            }
            if open_val.get("hasCard").and_then(|v| v.as_bool()) != Some(true) {
              break;
            }
            let kind = open_val
              .get("kind")
              .and_then(|v| v.as_str())
              .unwrap_or("image")
              .to_string();
            if let Some(v_src) = open_val.get("videoSrc").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
              if Self::is_safe_media_download_url(v_src) {
                let already = videos.iter().any(|v| {
                  v.get("url").or_else(|| v.get("src")).and_then(|x| x.as_str()) == Some(v_src)
                });
                if !already && videos.len() < max_items {
                  videos.push(json!({ "url": v_src, "kind": "video" }));
                }
                if !candidates.iter().any(|x| x == v_src) {
                  candidates.push(v_src.to_string());
                }
              }
            }
            if let Some(i_src) = open_val.get("imageSrc").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
              if Self::is_safe_media_download_url(i_src) {
                if !images.iter().any(|x| x == i_src) && images.len() < max_items {
                  images.push(i_src.to_string());
                }
                if !candidates.iter().any(|x| x == i_src) {
                  candidates.push(i_src.to_string());
                }
              }
            }
            if open_val.get("directClicked").and_then(|v| v.as_bool()) == Some(true) {
              native_triggered_count += 1;
              native_actions.push(json!({
                "cardIndex": card_idx,
                "kind": kind,
                "method": "direct_save_button"
              }));
              tokio::time::sleep(Duration::from_millis(250)).await;
            } else if open_val.get("menuOpened").and_then(|v| v.as_bool()) == Some(true) {
              tokio::time::sleep(Duration::from_millis(320)).await;
              let save_js = muse_scripts::build_mcp_media_card_action_js(card_idx, "click_menu_save");
              let save_val = Self::eval_json(&wv, &save_js).await.unwrap_or(Value::Null);
              if save_val.get("clicked").and_then(|v| v.as_bool()) == Some(true) {
                native_triggered_count += 1;
                native_actions.push(json!({
                  "cardIndex": card_idx,
                  "kind": kind,
                  "method": "more_options_save",
                  "label": save_val.get("label").and_then(|v| v.as_str()).unwrap_or("")
                }));
                tokio::time::sleep(Duration::from_millis(250)).await;
              }
            }
          }
        }
        let mut triggered_urls: Vec<String> = Vec::new();
        if trigger_download && native_triggered_count == 0 {
          for (idx, media_url) in candidates.iter().take(max_items).enumerate() {
            let ext = Self::infer_media_extension(media_url);
            let url_json = serde_json::to_string(&media_url).unwrap_or_else(|_| "\"\"".into());
            let name_json = serde_json::to_string(&format!("muse-output-{}.{ext}", idx + 1))
              .unwrap_or_else(|_| "\"muse-output.bin\"".into());
            let dl_js = format!(
              r#"(() => {{
                try {{
                  const url = {url_json};
                  const name = {name_json};
                  if (!url) return JSON.stringify({{ ok: false }});
                  const a = document.createElement('a');
                  a.href = url;
                  a.download = name;
                  a.target = '_blank';
                  a.rel = 'noopener noreferrer';
                  a.style.display = 'none';
                  document.body.appendChild(a);
                  a.click();
                  setTimeout(() => a.remove(), 1200);
                  return JSON.stringify({{ ok: true }});
                }} catch (_) {{ return JSON.stringify({{ ok: false }}); }}
              }})()"#
            );
            if let Some(res) = Self::eval_json(&wv, &dl_js).await {
              if res.get("ok").and_then(|v| v.as_bool()) == Some(true) {
                triggered_urls.push(media_url.clone());
              }
            }
          }
        }
        let expected_downloads = native_triggered_count + triggered_urls.len();
        let mut saved_files: Vec<Value> = Vec::new();
        if trigger_download && expected_downloads > 0 {
          let deadline = std::time::Instant::now() + Duration::from_secs(wait_seconds);
          let no_start_cutoff = std::time::Instant::now() + Duration::from_millis(3500);
          let mut last_count: usize = 0;
          let mut last_arrival = std::time::Instant::now();
          while std::time::Instant::now() < deadline {
            tokio::time::sleep(Duration::from_millis(350)).await;
            let (fresh_count, any_downloading) = {
              let st = self.inner.lock().await;
              let fresh: Vec<&DownloadItemRecord> = st
                .downloads
                .iter()
                .filter(|d| !before_download_ids.contains(&d.id))
                .collect();
              (
                fresh.len(),
                fresh.iter().any(|d| d.status == "downloading"),
              )
            };
            if fresh_count > last_count {
              last_count = fresh_count;
              last_arrival = std::time::Instant::now();
            }
            if fresh_count >= expected_downloads && !any_downloading {
              tokio::time::sleep(Duration::from_millis(250)).await;
              break;
            }
            if fresh_count > 0 && !any_downloading && last_arrival.elapsed() >= Duration::from_millis(2200) {
              break;
            }
            if fresh_count == 0 && std::time::Instant::now() >= no_start_cutoff {
              break;
            }
          }
          let st = self.inner.lock().await;
          let _ = started_at_ms;
          saved_files = st
            .downloads
            .iter()
            .filter(|d| !before_download_ids.contains(&d.id))
            .map(|d| {
              json!({
                "id": d.id,
                "fileName": d.filename,
                "savedPath": d.path,
                "receivedBytes": d.received_bytes,
                "totalBytes": d.total_bytes,
                "status": d.status
              })
            })
            .collect();
        }
        let mode = if !trigger_download {
          "inspect_only"
        } else if native_triggered_count > 0 {
          "native_save_menu"
        } else {
          "direct_url_fallback"
        };
        json!({
          "ok": true,
          "accountId": target_id,
          "mode": mode,
          "detectedCardCount": detected_card_count,
          "nativeTriggeredCount": native_triggered_count,
          "nativeActions": native_actions,
          "savedFiles": saved_files,
          "images": images,
          "videos": videos,
          "triggeredCount": native_triggered_count + triggered_urls.len(),
          "downloadedUrls": triggered_urls
        })
      }

      "muse_warmup_account" => {
        let requested_id = arguments
          .get("accountId")
          .and_then(|v| v.as_str())
          .unwrap_or("")
          .trim()
          .to_string();
        let warm_all = arguments
          .get("all")
          .and_then(|v| v.as_bool())
          .unwrap_or(requested_id.is_empty());
        let ids_opt = if !requested_id.is_empty() && !warm_all {
          Some(vec![requested_id])
        } else {
          None
        };
        self.warmup_account_containers(app, ids_opt).await
      }

      _ => json!({ "ok": false, "error": format!("Unknown tool: {name}") }),
    }
  }

  fn is_safe_media_download_url(raw: &str) -> bool {
    let lower = raw.trim().to_ascii_lowercase();
    if lower.starts_with("data:image/png;base64,")
      || lower.starts_with("data:image/jpeg;base64,")
      || lower.starts_with("data:image/jpg;base64,")
      || lower.starts_with("data:image/webp;base64,")
      || lower.starts_with("data:image/gif;base64,")
    {
      return true;
    }
    if !lower.starts_with("https://") {
      return false;
    }
    let Ok(u) = url::Url::parse(raw.trim()) else {
      return false;
    };
    let Some(raw_host) = u.host_str().map(|s| s.to_ascii_lowercase()) else {
      return false;
    };
    let host = raw_host.trim_matches(|c| c == '[' || c == ']');
    if host.is_empty()
      || host == "localhost"
      || host.ends_with(".localhost")
      || host.ends_with(".local")
      || host == "0.0.0.0"
      || host == "::1"
      || host == "::"
      || host.starts_with("127.")
      || host.starts_with("10.")
      || host.starts_with("192.168.")
      || host.starts_with("169.254.")
      || host.starts_with("fc")
      || host.starts_with("fd")
      || host.starts_with("fe80:")
    {
      return false;
    }
    if let Some(rest) = host.strip_prefix("172.") {
      if let Some(oct2_str) = rest.split('.').next() {
        if let Ok(oct2) = oct2_str.parse::<u8>() {
          if (16..=31).contains(&oct2) {
            return false;
          }
        }
      }
    }
    true
  }

  fn infer_media_extension(raw: &str) -> &'static str {
    let lower = raw.to_ascii_lowercase();
    if lower.starts_with("data:image/png") {
      return "png";
    }
    if lower.starts_with("data:image/jpeg") || lower.starts_with("data:image/jpg") {
      return "jpg";
    }
    if lower.starts_with("data:image/webp") {
      return "webp";
    }
    if lower.starts_with("data:image/gif") {
      return "gif";
    }
    if let Ok(u) = url::Url::parse(raw.trim()) {
      let path = u.path().to_ascii_lowercase();
      for ext in ["mp4", "webm", "mov", "png", "jpg", "jpeg", "webp", "gif"] {
        if path.ends_with(&format!(".{ext}")) {
          return if ext == "jpeg" { "jpg" } else { ext };
        }
      }
    }
    "png"
  }

  fn guess_mime_type(ext: &str) -> &'static str {
    match ext.to_ascii_lowercase().as_str() {
      "png" => "image/png",
      "jpg" | "jpeg" => "image/jpeg",
      "webp" => "image/webp",
      "gif" => "image/gif",
      "mp4" => "video/mp4",
      "mov" => "video/quicktime",
      "webm" => "video/webm",
      "mp3" => "audio/mpeg",
      "wav" => "audio/wav",
      "pdf" => "application/pdf",
      "json" => "application/json",
      "md" | "markdown" => "text/markdown",
      "csv" => "text/csv",
      "txt" | "log" => "text/plain",
      "zip" => "application/zip",
      _ => "application/octet-stream",
    }
  }

  pub async fn warmup_account_containers(
    self: &Arc<Self>,
    app: &AppHandle,
    requested_ids: Option<Vec<String>>,
  ) -> Value {
    use std::sync::atomic::{AtomicBool, Ordering};
    static WARMUP_INFLIGHT: AtomicBool = AtomicBool::new(false);
    struct WarmupGuard;
    impl Drop for WarmupGuard {
      fn drop(&mut self) {
        WARMUP_INFLIGHT.store(false, Ordering::SeqCst);
      }
    }
    if WARMUP_INFLIGHT
      .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
      .is_err()
    {
      let warm_cnt = self.inner.lock().await.warm_pool.len();
      return json!({
        "ok": true,
        "warmedCount": warm_cnt,
        "accounts": [],
        "inProgress": true
      });
    }
    let _guard = WarmupGuard;

    let targets: Vec<(String, String)> = {
      let st = self.inner.lock().await;
      if let Some(ids) = requested_ids.filter(|v| !v.is_empty()) {
        let set: HashSet<String> = ids.into_iter().collect();
        st.store
          .accounts
          .iter()
          .filter(|a| set.contains(&a.id))
          .map(|a| (a.id.clone(), a.alias.clone()))
          .collect()
      } else {
        st.store
          .accounts
          .iter()
          .filter(|a| a.auth_state != "logged_out")
          .take(MAX_WARM_VIEWS)
          .map(|a| (a.id.clone(), a.alias.clone()))
          .collect()
      }
    };
    let mut skipped_same_proxy: Vec<String> = Vec::new();
    for (idx, (id, alias)) in targets.iter().enumerate() {
      let (should_skip_already, should_skip_limit, should_skip_proxy, is_fg) = {
        let st = self.inner.lock().await;
        if st.warm_pool.contains_key(id) {
          (true, false, false, false)
        } else if st.warm_pool.len() >= MAX_WARM_VIEWS {
          (false, true, false, false)
        } else {
          let limit = Self::effective_warm_limit(&st);
          let tp = st
            .store
            .accounts
            .iter()
            .find(|a| a.id == *id)
            .map(Self::normalized_proxy_key)
            .unwrap_or_default();
          let same_cnt = st
            .warm_pool
            .keys()
            .filter(|k| {
              *k != id
                && st
                  .store
                  .accounts
                  .iter()
                  .find(|a| a.id == **k)
                  .map(Self::normalized_proxy_key)
                  .unwrap_or_default()
                  == tp
            })
            .count();
          let fg = st.active_account_id.as_deref() == Some(id.as_str())
            || st.split_secondary_account_id.as_deref() == Some(id.as_str());
          (false, false, same_cnt >= limit, fg)
        }
      };
      if should_skip_already {
        continue;
      }
      if should_skip_limit {
        break;
      }
      if should_skip_proxy {
        skipped_same_proxy.push(alias.clone());
        continue;
      }
      let _ = self.ensure_account_view(app, id, is_fg).await;
      let label_opt = {
        let st = self.inner.lock().await;
        st.warm_pool.get(id).map(|x| x.webview_label.clone())
      };
      if let Some(wv) = label_opt.and_then(|l| app.get_webview(&l)) {
        let _ = wv.eval("window.__museSetBgSuspended && window.__museSetBgSuspended(false);");
      }
      if idx + 1 < targets.len() {
        tokio::time::sleep(Duration::from_millis(650)).await;
      }
    }
    let warmed: Vec<Value> = {
      let st = self.inner.lock().await;
      targets
        .iter()
        .filter_map(|(id, alias)| {
          let e = st.warm_pool.get(id)?;
          Some(json!({
            "id": id,
            "alias": alias,
            "ready": e.ready,
            "botState": st.account_bot_states.get(id).cloned().unwrap_or_else(|| "idle".into())
          }))
        })
        .collect()
    };
    let _ = self.emit_snapshot(app).await;
    json!({
      "ok": true,
      "warmedCount": warmed.len(),
      "accounts": warmed,
      "skippedSameProxy": skipped_same_proxy
    })
  }

  async fn detect_muselink_status() -> Value {
    tokio::task::spawn_blocking(|| {
      let mut app_path: Option<String> = None;
      let mut candidates: Vec<std::path::PathBuf> = Vec::new();
      if let Ok(local_app) = std::env::var("LOCALAPPDATA") {
        candidates.push(std::path::PathBuf::from(&local_app).join("MuseLink").join("MuseLink.exe"));
        candidates.push(std::path::PathBuf::from(&local_app).join("MuseLink").join("muse-connector.exe"));
        candidates.push(std::path::PathBuf::from(&local_app).join("Programs").join("MuseLink").join("MuseLink.exe"));
        candidates.push(std::path::PathBuf::from(&local_app).join("Programs").join("MuseLink").join("muse-connector.exe"));
      }
      if let Ok(pf) = std::env::var("ProgramFiles") {
        candidates.push(std::path::PathBuf::from(&pf).join("MuseLink").join("MuseLink.exe"));
        candidates.push(std::path::PathBuf::from(pf).join("MuseLink").join("muse-connector.exe"));
      }
      for p in candidates {
        if p.exists() {
          app_path = Some(p.to_string_lossy().to_string());
          break;
        }
      }
      let mut running = false;
      #[cfg(target_os = "windows")]
      {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        for exe in ["MuseLink.exe", "muse-connector.exe"] {
          if let Ok(out) = std::process::Command::new("tasklist")
            .args(["/FI", &format!("IMAGENAME eq {exe}"), "/NH"])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
          {
            let txt = String::from_utf8_lossy(&out.stdout).to_ascii_lowercase();
            if txt.contains(&exe.to_ascii_lowercase()) {
              running = true;
              break;
            }
          }
        }
      }
      let mut obj = json!({
        "installed": app_path.is_some() || running,
        "running": running,
        "repoUrl": "https://github.com/Aenvo/MuseLink"
      });
      if let Some(p) = app_path {
        if let Some(m) = obj.as_object_mut() {
          m.insert("appPath".into(), json!(p));
        }
      }
      obj
    })
    .await
    .unwrap_or_else(|_| {
      json!({
        "installed": false,
        "running": false,
        "repoUrl": "https://github.com/Aenvo/MuseLink"
      })
    })
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn validates_safe_account_ids() {
    assert!(is_safe_account_id("a1b2c3d4-e5f6-4789-abcd-0123456789ef"));
    assert!(is_safe_account_id("legacy_acc_1"));
    assert!(!is_safe_account_id(""));
    assert!(!is_safe_account_id("../evil"));
    assert!(!is_safe_account_id("foo/bar"));
    assert!(!is_safe_account_id("foo\\bar"));
    assert!(!is_safe_account_id("acc.with.dots"));
  }

  #[test]
  fn remaps_all_group_chat_references_on_account_id_migration() {
    let mut remapped = HashMap::new();
    remapped.insert("../bad-id".to_string(), "safe-uuid-1".to_string());

    let mut thread_bindings = HashMap::new();
    thread_bindings.insert("muse:../bad-id".to_string(), "https://muse.ai/t/1".to_string());
    thread_bindings.insert("api:ext-1".to_string(), "https://muse.ai/t/2".to_string());

    let mut g = GroupChatRecord {
      id: "g1".into(),
      name: "Test Group".into(),
      members: vec![
        MemberKey { kind: "muse".into(), id: "../bad-id".into() },
        MemberKey { kind: "api".into(), id: "../bad-id".into() },
      ],
      created_at_ms: 1,
      messages: vec![GroupChatMessage {
        id: "m1".into(),
        role: "assistant".into(),
        sender: Some(MemberKey { kind: "muse".into(), id: "../bad-id".into() }),
        sender_name: "A".into(),
        content: "hi".into(),
        created_at_ms: 2,
        status: "done".into(),
        targets: vec![
          MemberKey { kind: "muse".into(), id: "../bad-id".into() },
          MemberKey { kind: "api".into(), id: "ext-1".into() },
        ],
        error: None,
        stage_label: None,
        hop_depth: 0,
        auto_routed_channel: None,
        attachments: vec![],
        quote: None,
      }],
      shared_context: String::new(),
      shared_skills: vec![],
      member_roles: vec![GroupMemberRole {
        member: MemberKey { kind: "muse".into(), id: "../bad-id".into() },
        role: "reviewer".into(),
      }],
      workflow_mode: "parallel".into(),
      max_relay_hops: 2,
      thread_bindings,
    };

    remap_group_chat_account_ids(&mut g, &remapped);

    assert_eq!(g.members[0].id, "safe-uuid-1");
    assert_eq!(g.members[1].id, "../bad-id"); // non-muse api member untouched
    assert_eq!(g.member_roles[0].member.id, "safe-uuid-1");
    assert_eq!(g.messages[0].sender.as_ref().unwrap().id, "safe-uuid-1");
    assert_eq!(g.messages[0].targets[0].id, "safe-uuid-1");
    assert_eq!(g.messages[0].targets[1].id, "ext-1");
    assert_eq!(g.thread_bindings.get("muse:safe-uuid-1").map(String::as_str), Some("https://muse.ai/t/1"));
    assert!(!g.thread_bindings.contains_key("muse:../bad-id"));
    assert_eq!(g.thread_bindings.get("api:ext-1").map(String::as_str), Some("https://muse.ai/t/2"));
  }

  #[test]
  fn download_dir_path_validation_accepts_absolute_and_unc_only() {
    assert!(AppManager::is_valid_absolute_or_unc_download_path("D:\\Downloads"));
    assert!(AppManager::is_valid_absolute_or_unc_download_path("D:/MuseFiles/out"));
    assert!(AppManager::is_valid_absolute_or_unc_download_path("\\\\nas01\\share\\muse"));
    assert!(AppManager::is_valid_absolute_or_unc_download_path("\\\\192.168.1.10\\public"));
    assert!(!AppManager::is_valid_absolute_or_unc_download_path("D:relative\\path"));
    assert!(!AppManager::is_valid_absolute_or_unc_download_path("downloads\\muse"));
    assert!(!AppManager::is_valid_absolute_or_unc_download_path("\\\\onlyserver"));
    assert!(!AppManager::is_valid_absolute_or_unc_download_path("\\\\"));
    assert!(AppManager::validate_download_dir("   ").unwrap().is_empty());
    assert!(AppManager::validate_download_dir("D:\\bad\npath").is_err());
    assert!(AppManager::validate_download_dir("relative/dir").is_err());
  }

  #[test]
  fn error_boundary_decision_reloads_screenshot_page() {
    // Screenshot DOM: body is exactly "Something went wrong", no composer.
    let health = serde_json::json!({
      "state": "unhealthy", "reason": "error_page", "errorBoundary": true,
      "errorPage": true, "hasComposer": false, "hasChat": false,
      "protected": false, "working": false, "needsAuth": false, "draft": false
    });
    // Switch-back: immediate regardless of background duration.
    assert_eq!(
      error_boundary_decision(&health, false, None, 0, 100_000, true),
      ErrorBoundaryDecision::Reload
    );
    // Foreground watchdog: first sighting waits out the grace period.
    assert_eq!(
      error_boundary_decision(&health, false, None, 0, 100_000, false),
      ErrorBoundaryDecision::Wait
    );
    assert_eq!(
      error_boundary_decision(&health, false, Some(100_000), 0, 100_000 + ERROR_BOUNDARY_GRACE_MS - 1, false),
      ErrorBoundaryDecision::Wait
    );
    assert_eq!(
      error_boundary_decision(&health, false, Some(100_000), 0, 100_000 + ERROR_BOUNDARY_GRACE_MS, false),
      ErrorBoundaryDecision::Reload
    );
    // Exhausted recently: cooldown wins even on switch-back.
    assert_eq!(
      error_boundary_decision(&health, false, None, 200_000, 100_000, true),
      ErrorBoundaryDecision::Cooldown
    );
    // Busy with Transfer/Skills/Network/group work: protected while the
    // busy flow is fresh.
    assert_eq!(
      error_boundary_decision(&health, true, None, 0, 100_000, true),
      ErrorBoundaryDecision::Protected
    );
  }

  #[test]
  fn error_boundary_decision_ignores_healthy_chat_with_phrase() {
    // A chat merely containing the phrase keeps its composer: the probe
    // reports healthy and errorBoundary=false.
    let healthy = serde_json::json!({
      "state": "healthy", "reason": "ok", "errorBoundary": false,
      "hasComposer": true, "hasChat": true, "protected": false
    });
    assert_eq!(
      error_boundary_decision(&healthy, false, None, 0, 100_000, true),
      ErrorBoundaryDecision::Ignore
    );
    // Working / needs-auth / draft pages are protected even if flagged.
    for key in ["working", "needsAuth", "draft", "protected"] {
      let mut h = serde_json::json!({
        "state": "protected", "reason": "working", "errorBoundary": true
      });
      h[key] = serde_json::json!(true);
      assert_eq!(
        error_boundary_decision(&h, false, None, 0, 100_000, true),
        ErrorBoundaryDecision::Protected,
        "{key}"
      );
    }
    // Still loading after a load/switch: wait out the grace period with
    // the episode clock running (never race a fresh load)...
    let loading = serde_json::json!({
      "state": "unhealthy", "reason": "error_page", "errorBoundary": true,
      "readyState": "loading"
    });
    assert_eq!(
      error_boundary_decision(&loading, false, None, 0, 100_000, true),
      ErrorBoundaryDecision::Wait
    );
    assert_eq!(
      error_boundary_decision(&loading, false, Some(100_000), 0, 100_000 + ERROR_BOUNDARY_GRACE_MS - 1, false),
      ErrorBoundaryDecision::Wait
    );
    // ...but a document stuck in "loading" on the error page reloads
    // once the grace period has elapsed instead of being ignored forever.
    assert_eq!(
      error_boundary_decision(&loading, false, Some(100_000), 0, 100_000 + ERROR_BOUNDARY_GRACE_MS, false),
      ErrorBoundaryDecision::Reload
    );
    // Sign-in page carrying the phrase is not reload-worthy.
    let sign_in = serde_json::json!({
      "state": "healthy", "reason": "sign_in", "errorBoundary": true,
      "protected": true
    });
    assert_eq!(
      error_boundary_decision(&sign_in, false, None, 0, 100_000, true),
      ErrorBoundaryDecision::Protected
    );
  }

  #[test]
  fn error_boundary_decision_stuck_flags_age_out_but_draft_never_does() {
    // The reported failure: ACTIVE account on the exact error page, but a
    // stuck working flag vetoed every watchdog tick forever. Soft flags
    // (working / needs-auth / protected) expire against the episode age.
    for (key, reason) in [("working", "working"), ("needsAuth", "needs_auth")] {
      let mut h = serde_json::json!({
        "state": "protected", "reason": reason, "errorBoundary": true,
        "hasComposer": false, "hasChat": false, "draft": false
      });
      h[key] = serde_json::json!(true);
      h["protected"] = serde_json::json!(true);
      // Fresh episode: still protected.
      assert_eq!(
        error_boundary_decision(&h, false, Some(100_000), 0, 100_000 + ERROR_BOUNDARY_STUCK_WORKING_MS - 1, false),
        ErrorBoundaryDecision::Protected,
        "{key} fresh"
      );
      // Stuck past the bound: reload (watchdog and switch-back alike).
      assert_eq!(
        error_boundary_decision(&h, false, Some(100_000), 0, 100_000 + ERROR_BOUNDARY_STUCK_WORKING_MS, false),
        ErrorBoundaryDecision::Reload,
        "{key} stuck"
      );
      assert_eq!(
        error_boundary_decision(&h, false, Some(100_000), 0, 100_000 + ERROR_BOUNDARY_STUCK_WORKING_MS, true),
        ErrorBoundaryDecision::Reload,
        "{key} stuck switch-back"
      );
      // Cooldown still bounds the retry budget after expiry.
      assert_eq!(
        error_boundary_decision(&h, false, Some(100_000), 900_000, 100_000 + ERROR_BOUNDARY_STUCK_WORKING_MS, false),
        ErrorBoundaryDecision::Cooldown,
        "{key} stuck cooldown"
      );
    }
    // Stuck native busy flags age out on the longer bound.
    let health = serde_json::json!({
      "state": "unhealthy", "reason": "error_page", "errorBoundary": true,
      "hasComposer": false, "hasChat": false
    });
    assert_eq!(
      error_boundary_decision(&health, true, Some(100_000), 0, 100_000 + ERROR_BOUNDARY_STUCK_BUSY_MS - 1, false),
      ErrorBoundaryDecision::Protected
    );
    assert_eq!(
      error_boundary_decision(&health, true, Some(100_000), 0, 100_000 + ERROR_BOUNDARY_STUCK_BUSY_MS, false),
      ErrorBoundaryDecision::Reload
    );
    // A draft is hard protection: it never ages out.
    let draft = serde_json::json!({
      "state": "protected", "reason": "draft", "errorBoundary": true,
      "hasComposer": false, "hasChat": false, "draft": true, "protected": true
    });
    assert_eq!(
      error_boundary_decision(&draft, false, Some(0), 0, 10_000_000, true),
      ErrorBoundaryDecision::Protected
    );
    // A real working page (composer/chat alive) never ages out either,
    // even if some probe variant flags the error boundary on it.
    let working_chat = serde_json::json!({
      "state": "protected", "reason": "working", "errorBoundary": true,
      "hasComposer": true, "hasChat": true, "working": true, "protected": true
    });
    assert_eq!(
      error_boundary_decision(&working_chat, false, Some(0), 0, 10_000_000, true),
      ErrorBoundaryDecision::Protected
    );
  }

  #[test]
  fn account_browser_args_includes_proxy_server_when_configured() {
    let base = "--disable-popup-blocking --disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection";
    assert_eq!(AppManager::build_account_browser_args(None), base);

    let webrtc_flag = "--force-webrtc-ip-handling-policy=disable_non_proxied_udp";
    let socks = Url::parse("socks5://127.0.0.1:12321").unwrap();
    assert_eq!(
      AppManager::build_account_browser_args(Some(&socks)),
      format!("{base} --proxy-server=socks5://127.0.0.1:12321 {webrtc_flag}")
    );

    let socks5h = Url::parse("socks5h://127.0.0.1:10808").unwrap();
    assert_eq!(
      AppManager::build_account_browser_args(Some(&socks5h)),
      format!("{base} --proxy-server=socks5://127.0.0.1:10808 {webrtc_flag}")
    );

    let http = Url::parse("http://127.0.0.1:7890").unwrap();
    assert_eq!(
      AppManager::build_account_browser_args(Some(&http)),
      format!("{base} --proxy-server=http://127.0.0.1:7890 {webrtc_flag}")
    );

    let http_default = Url::parse("http://proxy.example.com:80").unwrap();
    assert_eq!(
      AppManager::build_account_browser_args(Some(&http_default)),
      format!("{base} --proxy-server=http://proxy.example.com:80 {webrtc_flag}")
    );

    let https = Url::parse("https://proxy.example.com:8443").unwrap();
    assert_eq!(
      AppManager::build_account_browser_args(Some(&https)),
      format!("{base} --proxy-server=https://proxy.example.com:8443 {webrtc_flag}")
    );

    let ipv6 = Url::parse("socks5://[::1]:1080").unwrap();
    assert_eq!(
      AppManager::build_account_browser_args(Some(&ipv6)),
      format!("{base} --proxy-server=socks5://[::1]:1080 {webrtc_flag}")
    );

    let ftp = Url::parse("ftp://127.0.0.1:21").unwrap();
    assert_eq!(AppManager::build_account_browser_args(Some(&ftp)), base);
  }
}
