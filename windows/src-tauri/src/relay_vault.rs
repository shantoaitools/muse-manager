use crate::models::{
  now_ms, ExternalAgentRecord, MuseAccountRecord, QuickPromptRecord, RelayVaultConfig,
  RelayVaultEmergencyTask, RelayVaultPeerRule, SkillRecord, WebDavConfig,
};
use base64::Engine;
use reqwest::Method;
use serde_json::{json, Value};
use std::collections::HashSet;
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::net::Ipv4Addr;
use std::path::{Component, Path, PathBuf, Prefix};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use url::Url;

pub const MAX_FILE_BYTES: usize = 512 * 1024;
pub const MAX_PROPFIND_BYTES: usize = 1024 * 1024;
pub const AUTO_RELAY_COOLDOWN_MS: i64 = 10 * 60 * 1000;
const GOOGLE_DRIVE_API_BASE: &str = "https://www.googleapis.com/drive/v3/files";
const GOOGLE_DRIVE_UPLOAD_BASE: &str = "https://www.googleapis.com/upload/drive/v3/files";

const RESERVED_WIN_DEVICE_STEMS: &[&str] = &[
  "con", "prn", "aux", "nul", "com1", "com2", "com3", "com4", "com5", "com6", "com7", "com8",
  "com9", "lpt1", "lpt2", "lpt3", "lpt4", "lpt5", "lpt6", "lpt7", "lpt8", "lpt9",
];

#[derive(Debug, Clone)]
pub struct AccountVaultDocuments {
  pub slug: String,
  pub soul_md: String,
  pub skills_md: String,
  pub agents_md: String,
  pub tasks_md: String,
}

#[derive(Debug, Clone)]
pub struct EmergencyTaskWithContent {
  pub meta: RelayVaultEmergencyTask,
  pub raw_markdown: String,
}

fn make_http_client(timeout_secs: u64) -> Result<reqwest::Client, String> {
  reqwest::Client::builder()
    .timeout(Duration::from_secs(timeout_secs))
    .redirect(reqwest::redirect::Policy::none())
    .build()
    .map_err(|e| format!("Failed to initialize the HTTP client: {e}"))
}

pub fn redact_secrets(text: &str, secrets: &[&str]) -> String {
  let mut out = text.to_string();
  for secret in secrets {
    let trimmed = secret.trim();
    if trimmed.len() >= 4 {
      out = out.replace(trimmed, "[REDACTED]");
    }
  }
  out
}

pub fn redact_token(text: &str, token: &str) -> String {
  redact_secrets(text, &[token])
}

pub fn is_valid_drive_id(id: &str) -> bool {
  (8..=128).contains(&id.len())
    && id
      .bytes()
      .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

pub fn sanitize_vault_slug(alias: &str, account_id: &str) -> String {
  let mut ascii = String::new();
  let mut last_dash = false;
  for ch in alias.to_lowercase().chars() {
    if ch.is_ascii_alphanumeric() {
      ascii.push(ch);
      last_dash = false;
    } else if !ascii.is_empty() && !last_dash {
      ascii.push('-');
      last_dash = true;
    }
  }
  let trimmed = ascii.trim_matches('-');
  let short_alias: String = trimmed.chars().take(32).collect();

  let id_clean: String = account_id
    .to_lowercase()
    .chars()
    .filter(|c| c.is_ascii_alphanumeric())
    .take(8)
    .collect();
  let suffix = if id_clean.is_empty() {
    "acct".to_string()
  } else {
    id_clean
  };
  if short_alias.is_empty() {
    format!("muse-{suffix}")
  } else {
    format!("{short_alias}-{suffix}")
  }
}

pub fn is_safe_vault_file_name(name: &str) -> bool {
  if name.is_empty() || name.len() > 120 {
    return false;
  }
  if name.contains("..") || name.contains('/') || name.contains('\\') || name.contains('\0') {
    return false;
  }
  let Some(stem) = name.strip_suffix(".md") else {
    return false;
  };
  if stem.is_empty() {
    return false;
  }
  if !name
    .bytes()
    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
  {
    return false;
  }
  let base_stem = stem.split('.').next().unwrap_or(stem).to_ascii_lowercase();
  !RESERVED_WIN_DEVICE_STEMS.contains(&base_stem.as_str())
}

pub fn sanitize_vault_subdir(raw: &str) -> String {
  let normalized = raw.trim().replace('\\', "/");
  let parts: Vec<&str> = normalized
    .split('/')
    .map(|s| s.trim())
    .filter(|seg| {
      !seg.is_empty()
        && *seg != "."
        && *seg != ".."
        && seg.chars().all(|c| {
          c.is_ascii_alphanumeric()
            || matches!(c, '.' | '_' | '-' | ' ')
            || ('\u{4e00}'..='\u{9fff}').contains(&c)
        })
    })
    .take(3)
    .collect();
  if parts.is_empty() {
    "Muse-Relay-Vault".to_string()
  } else {
    parts.join("/")
  }
}

pub fn remaining_quota_percent(acc: &MuseAccountRecord) -> Option<i32> {
  if let Some(d) = &acc.quota_detail {
    let lower = d.plan_value.to_ascii_lowercase();
    if lower.contains("unlimited") || d.plan_value.contains('∞') {
      return Some(100);
    }
    if let Some(used) = d.plan_used_percent {
      if used < 100 {
        return Some((100 - used).clamp(0, 100));
      }
      if let Some(extra) = d.extra_used_percent {
        if extra < 100 {
          return Some((100 - extra).clamp(0, 100));
        }
      }
      return Some(0);
    }
  }
  acc.quota_percent.map(|p| p.clamp(0, 100))
}

pub fn pick_next_relay_account<'a>(
  chain_ids: &[String],
  source_account_id: Option<&str>,
  excluding_ids: &[&str],
  accounts: &'a [MuseAccountRecord],
  threshold_remaining_pct: i32,
) -> Option<&'a MuseAccountRecord> {
  let ordered: Vec<&MuseAccountRecord> = chain_ids
    .iter()
    .filter_map(|id| accounts.iter().find(|a| &a.id == id))
    .collect();
  if ordered.is_empty() {
    return None;
  }
  let start_idx: isize = source_account_id
    .and_then(|sid| ordered.iter().position(|a| a.id == sid))
    .map(|i| i as isize)
    .unwrap_or(-1);
  let threshold = threshold_remaining_pct.clamp(0, 50);

  for step in 1..=ordered.len() {
    let idx = ((start_idx + step as isize).rem_euclid(ordered.len() as isize)) as usize;
    let cand = ordered[idx];
    if source_account_id == Some(cand.id.as_str()) {
      continue;
    }
    if excluding_ids.contains(&cand.id.as_str()) {
      continue;
    }
    if cand.auth_state == "logged_out" {
      continue;
    }
    if let Some(rem) = remaining_quota_percent(cand) {
      if rem <= threshold {
        continue;
      }
    }
    return Some(cand);
  }
  None
}

pub fn should_trigger_auto_relay(
  account: &MuseAccountRecord,
  chain_ids: &[String],
  threshold_remaining_pct: i32,
  last_triggered_at_ms: Option<i64>,
  now: i64,
) -> bool {
  if !chain_ids.iter().any(|id| id == &account.id) {
    return false;
  }
  if account.auth_state == "logged_out" {
    return false;
  }
  if let Some(last) = last_triggered_at_ms {
    if now - last < AUTO_RELAY_COOLDOWN_MS {
      return false;
    }
  }
  let Some(rem) = remaining_quota_percent(account) else {
    return false;
  };
  rem <= threshold_remaining_pct.clamp(0, 50)
}

fn format_utc_iso(ts_ms: i64) -> String {
  let secs = (ts_ms / 1000).max(0);
  let days = secs / 86_400;
  let rem_secs = secs % 86_400;
  let hh = rem_secs / 3600;
  let mm = (rem_secs % 3600) / 60;
  let ss = rem_secs % 60;
  let z = days + 719_468;
  let era = z.div_euclid(146_097);
  let doe = (z - era * 146_097) as u64;
  let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
  let y = (yoe as i64) + era * 400;
  let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
  let mp = (5 * doy + 2) / 153;
  let d = doy - (153 * mp + 2) / 5 + 1;
  let m = if mp < 10 { mp + 3 } else { mp - 9 };
  let year = y + if m <= 2 { 1 } else { 0 };
  format!("{year:04}-{m:02}-{d:02}T{hh:02}:{mm:02}:{ss:02}Z")
}

pub fn local_date_and_hour_now() -> (String, i32) {
  #[cfg(target_os = "windows")]
  {
    #[repr(C)]
    struct SystemTimeWin {
      year: u16,
      month: u16,
      day_of_week: u16,
      day: u16,
      hour: u16,
      minute: u16,
      second: u16,
      milliseconds: u16,
    }
    extern "system" {
      fn GetLocalTime(lp_system_time: *mut SystemTimeWin);
    }
    let mut st = SystemTimeWin {
      year: 0,
      month: 0,
      day_of_week: 0,
      day: 0,
      hour: 0,
      minute: 0,
      second: 0,
      milliseconds: 0,
    };
    unsafe {
      GetLocalTime(&mut st);
    }
    if st.year >= 2020 && (1..=12).contains(&st.month) && (1..=31).contains(&st.day) {
      return (
        format!("{:04}-{:02}-{:02}", st.year, st.month, st.day),
        (st.hour as i32).clamp(0, 23),
      );
    }
  }
  let secs = SystemTime::now()
    .duration_since(UNIX_EPOCH)
    .map(|d| d.as_secs() as i64)
    .unwrap_or(0);
  let iso = format_utc_iso(secs * 1000);
  let date = iso.get(0..10).unwrap_or("1970-01-01").to_string();
  let hour = iso
    .get(11..13)
    .and_then(|s| s.parse::<i32>().ok())
    .unwrap_or(0);
  (date, hour)
}

fn truncate_chars(s: &str, max_chars: usize) -> String {
  s.chars().take(max_chars).collect()
}

pub fn build_account_vault_documents(
  account: &MuseAccountRecord,
  soul_md: &str,
  skills: &[SkillRecord],
  agents: &[ExternalAgentRecord],
  quick_prompts: &[QuickPromptRecord],
  recent_conversation_md: &str,
) -> AccountVaultDocuments {
  let iso = format_utc_iso(now_ms());
  let slug = sanitize_vault_slug(&account.alias, &account.id);

  let trimmed_soul = soul_md.trim();
  let soul_body = if trimmed_soul.is_empty() {
    format!(
      "# Soul · {}\n\n- Account alias: {}\n- Note: {}\n- Role: general-purpose AI collaboration assistant (customize the persona and long-term memory in the Muse Manager shared handoff vault)\n",
      account.alias,
      account.alias,
      if account.note.is_empty() { "None" } else { &account.note }
    )
  } else {
    format!("{trimmed_soul}\n")
  };

  let enabled_skills: Vec<&SkillRecord> = skills.iter().filter(|s| s.enabled).collect();
  let mut skills_lines = vec![
    format!("# Skills Snapshot · {}", account.alias),
    format!("> Updated: {iso} · Enabled: {}/{}", enabled_skills.len(), skills.len()),
    String::new(),
  ];
  if enabled_skills.is_empty() {
    skills_lines.push("_No enabled skills._".into());
  } else {
    for sk in enabled_skills.iter().take(40) {
      skills_lines.push(format!("## {} (`{}`)", sk.name, sk.slug));
      if !sk.description.is_empty() {
        skills_lines.push(sk.description.clone());
      }
      let body = sk.content.trim();
      if !body.is_empty() {
        skills_lines.push(String::new());
        skills_lines.push(truncate_chars(body, 2000));
      }
      skills_lines.push(String::new());
    }
  }

  let mut agents_lines = vec![
    format!("# Agents & Prompts · {}", account.alias),
    format!("> Updated: {iso}"),
    String::new(),
    "## External Agents".into(),
  ];
  if agents.is_empty() {
    agents_lines.push("_No external agents configured._".into());
  } else {
    for ag in agents.iter().take(30) {
      let desc = if ag.kind == "openai_api" {
        format!("API · {}", ag.model.as_deref().unwrap_or(""))
      } else {
        format!("CLI · {}", ag.command.as_deref().unwrap_or(""))
      };
      agents_lines.push(format!("- **{}** ({desc})", ag.name));
    }
  }
  agents_lines.push(String::new());
  agents_lines.push("## Quick Prompts".into());
  if quick_prompts.is_empty() {
    agents_lines.push("_No quick prompts configured._".into());
  } else {
    for qp in quick_prompts.iter().take(30) {
      let one_line: String = qp
        .content
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
      agents_lines.push(format!("- **{}**: {}", qp.label, truncate_chars(&one_line, 240)));
    }
  }

  let rem_part = remaining_quota_percent(account)
    .map(|p| format!(" · Remaining Quota: {p}%"))
    .unwrap_or_default();
  let conv_body = recent_conversation_md.trim();
  let tasks_md = format!(
    "# Tasks & Conversation Snapshot · {}\n> Account ID: {} · Updated: {iso}{rem_part}\n\n{}\n",
    account.alias,
    account.id,
    if conv_body.is_empty() {
      "_No recent conversation excerpt yet (open this account's page and back up again to capture the latest conversation progress automatically)._".to_string()
    } else {
      truncate_chars(conv_body, 8000)
    }
  );

  AccountVaultDocuments {
    slug,
    soul_md: soul_body,
    skills_md: format!("{}\n", skills_lines.join("\n")),
    agents_md: format!("{}\n", agents_lines.join("\n")),
    tasks_md,
  }
}

pub fn build_peer_share_prompt(
  source_alias: &str,
  rule: &RelayVaultPeerRule,
  soul: Option<&str>,
  skills: Option<&str>,
  agents: Option<&str>,
  tasks: Option<&str>,
) -> String {
  let mut sections = vec![
    format!("[Cross-account shared memory sync · Source: {source_alias}]"),
    "First absorb the latest shared profile from the collaborating account below, then continue the task in the current session:".to_string(),
    String::new(),
  ];
  if rule.include_soul {
    if let Some(s) = soul.map(str::trim).filter(|s| !s.is_empty()) {
      sections.push("## 1. Shared persona and memory (soul.md)".into());
      sections.push(truncate_chars(s, 2800));
      sections.push(String::new());
    }
  }
  if rule.include_skills {
    if let Some(s) = skills.map(str::trim).filter(|s| !s.is_empty()) {
      sections.push("## 2. Shared skills list (skills.md)".into());
      sections.push(truncate_chars(s, 2800));
      sections.push(String::new());
    }
  }
  if rule.include_agents {
    if let Some(s) = agents.map(str::trim).filter(|s| !s.is_empty()) {
      sections.push("## 3. Shared agents and instructions (agents.md)".into());
      sections.push(truncate_chars(s, 1800));
      sections.push(String::new());
    }
  }
  if rule.include_tasks {
    if let Some(s) = tasks.map(str::trim).filter(|s| !s.is_empty()) {
      sections.push("## 4. Latest task progress (tasks.md)".into());
      sections.push(truncate_chars(s, 4000));
      sections.push(String::new());
    }
  }
  sections.push("Briefly confirm that you have received the shared context above and are ready to take over or help advance the next step.".into());
  sections.join("\n")
}

pub fn build_emergency_handoff_markdown(
  task_id: &str,
  source_account_id: &str,
  source_account_alias: &str,
  target_account_id: Option<&str>,
  reason: &str,
  soul_md: &str,
  skills_summary: &str,
  conversation_context: &str,
  created_at_ms: i64,
) -> String {
  let safe_alias = source_account_alias.replace(['\r', '\n'], " ");
  let safe_reason = reason.replace(['\r', '\n'], " ");
  let s_soul = soul_md.trim();
  let s_skills = skills_summary.trim();
  let s_conv = conversation_context.trim();
  format!(
    "---\ntaskId: {task_id}\nsourceAccountId: {source_account_id}\nsourceAccountAlias: {safe_alias}\ntargetAccountId: {}\ncreatedAtMs: {created_at_ms}\ncreatedAt: {}\nreason: {safe_reason}\n---\n\n# Emergency task handoff package · From \"{safe_alias}\"\n\n> Trigger reason: {safe_reason}\n\n## Account persona and principles (soul.md)\n{}\n\n## Related skills (skills)\n{}\n\n## Current task context and unfinished progress\n{}\n\n---\nAs the receiving account, seamlessly take over the unfinished task above right away, continue from the breakpoint, and directly output the next progress.\n",
    target_account_id.unwrap_or(""),
    format_utc_iso(created_at_ms),
    if s_soul.is_empty() { "_No custom soul.md configured_".into() } else { truncate_chars(s_soul, 2400) },
    if s_skills.is_empty() { "_No additional skills_".into() } else { truncate_chars(s_skills, 2000) },
    if s_conv.is_empty() { "_No body text captured; continue based on the prompt_".into() } else { truncate_chars(s_conv, 6000) },
  )
}

pub fn parse_emergency_task_markdown(file_name: &str, raw: &str, status: &str) -> RelayVaultEmergencyTask {
  let mut meta = std::collections::HashMap::<String, String>::new();
  let mut body = raw.to_string();
  if raw.starts_with("---\n") || raw.starts_with("---\r\n") {
    let lines: Vec<&str> = raw.lines().collect();
    if let Some(end_idx) = lines.iter().skip(1).position(|l| l.trim() == "---").map(|i| i + 1) {
      for line in &lines[1..end_idx] {
        if let Some((k, v)) = line.split_once(':') {
          let key = k.trim();
          if !key.is_empty() {
            meta.insert(key.to_string(), v.trim().to_string());
          }
        }
      }
      body = lines[(end_idx + 1)..].join("\n");
    }
  }
  let stem = file_name.strip_suffix(".md").unwrap_or(file_name);
  let heading = body
    .lines()
    .map(str::trim)
    .find_map(|l| l.strip_prefix("# ").map(|s| s.trim().to_string()))
    .unwrap_or_else(|| stem.to_string());
  let preview_full: String = body
    .lines()
    .map(str::trim)
    .filter(|l| !l.is_empty() && !l.starts_with('#'))
    .collect::<Vec<_>>()
    .join(" ");
  let target_id = meta
    .get("targetAccountId")
    .map(|s| s.trim().to_string())
    .filter(|s| !s.is_empty());

  RelayVaultEmergencyTask {
    id: meta
      .get("taskId")
      .filter(|s| !s.is_empty())
      .cloned()
      .unwrap_or_else(|| stem.to_string()),
    file_name: file_name.to_string(),
    source_account_id: meta.get("sourceAccountId").cloned().unwrap_or_default(),
    source_account_alias: meta
      .get("sourceAccountAlias")
      .filter(|s| !s.is_empty())
      .cloned()
      .unwrap_or_else(|| "External delivery".into()),
    target_account_id: target_id,
    title: heading,
    created_at_ms: meta
      .get("createdAtMs")
      .and_then(|s| s.parse::<i64>().ok())
      .unwrap_or_else(now_ms),
    status: status.to_string(),
    preview: truncate_chars(&preview_full, 160),
  }
}

// MARK: - Local Folder Storage (Strict Disk-Only, Symlink-Safe, Atomic Rename)

fn normalize_for_compare(p: &Path) -> String {
  let s = p.to_string_lossy().to_ascii_lowercase().replace('/', "\\");
  let stripped = s.strip_prefix("\\\\?\\").unwrap_or(&s);
  stripped.trim_end_matches('\\').to_string()
}

fn is_forbidden_root(p: &Path) -> bool {
  let norm = normalize_for_compare(p);
  if norm.is_empty() || norm.len() <= 2 {
    return true;
  }
  // Block bare drive root like "c:" or "d:"
  if norm.len() == 2 && norm.as_bytes()[1] == b':' {
    return true;
  }
  // Block Windows system directories across any drive letter
  if norm.len() >= 3 && norm.as_bytes()[1] == b':' && norm.as_bytes()[2] == b'\\' {
    let tail = &norm[3..];
    let exact_or_prefix = [
      "windows",
      "program files",
      "program files (x86)",
      "programdata",
      "system volume information",
      "$recycle.bin",
    ];
    for f in exact_or_prefix {
      if tail == f || tail.starts_with(&format!("{f}\\")) {
        return true;
      }
    }
    if tail == "users" {
      return true;
    }
  }
  let unix_exact = [
    "/", "/system", "/library", "/applications", "/usr", "/bin", "/sbin", "/etc", "/var",
    "/private", "/private/etc", "/private/var", "/dev",
  ];
  let unix_norm = p.to_string_lossy().to_ascii_lowercase();
  let unix_trim = unix_norm.trim_end_matches('/');
  if unix_trim.is_empty() || unix_exact.contains(&unix_trim) {
    return true;
  }
  for pref in ["/system/", "/usr/", "/bin/", "/sbin/", "/private/etc/", "/library/", "/applications/", "/dev/"] {
    if unix_norm.starts_with(pref) {
      return true;
    }
  }
  if let Some(home) = dirs::home_dir() {
    let home_norm = fs::canonicalize(&home)
      .map(|c| normalize_for_compare(&c))
      .unwrap_or_else(|_| normalize_for_compare(&home));
    if norm == home_norm {
      return true;
    }
  }
  false
}

fn resolve_deepest_existing_ancestor(p: &Path) -> Result<PathBuf, String> {
  let mut cursor = p.to_path_buf();
  let mut tail: Vec<std::ffi::OsString> = Vec::new();
  while !cursor.exists() {
    let Some(name) = cursor.file_name() else {
      break;
    };
    tail.push(name.to_os_string());
    let Some(parent) = cursor.parent() else {
      break;
    };
    cursor = parent.to_path_buf();
  }
  let mut resolved = fs::canonicalize(&cursor).unwrap_or(cursor);
  for seg in tail.into_iter().rev() {
    resolved.push(seg);
  }
  Ok(resolved)
}

pub fn resolve_safe_local_vault_root(raw_path: &str, create_if_missing: bool) -> Result<PathBuf, String> {
  let trimmed = raw_path.trim();
  if trimmed.is_empty() {
    return Err("Select a local shared directory first (e.g. a Google Drive / OneDrive sync folder)".into());
  }
  // Explicitly block UNC / verbatim / device namespace paths before touching FS (prevents SMB NTLM leak)
  if trimmed.starts_with("\\\\") || trimmed.starts_with("//") {
    return Err("Network-share UNC or device paths cannot be used as the local shared vault directory".into());
  }
  let p = PathBuf::from(trimmed);
  if !p.is_absolute() {
    return Err("Shared directory must be an absolute path".into());
  }
  for comp in p.components() {
    match comp {
      Component::ParentDir => return Err("Shared directory path must not contain ..".into()),
      Component::Prefix(pref) => {
        if !matches!(pref.kind(), Prefix::Disk(_)) {
          return Err("Only local disk paths are supported (UNC / device namespace paths are not allowed)".into());
        }
      }
      _ => {}
    }
  }
  let pre_resolved = resolve_deepest_existing_ancestor(&p)?;
  if is_forbidden_root(&pre_resolved) {
    return Err("System directories, drive roots, or the user home directory cannot be used as the shared vault path; choose a dedicated subdirectory".into());
  }
  if create_if_missing {
    fs::create_dir_all(&p).map_err(|e| format!("Could not create the shared vault directory: {e}"))?;
    let canon = fs::canonicalize(&p).map_err(|e| format!("Could not canonicalize the shared vault directory: {e}"))?;
    if is_forbidden_root(&canon) {
      return Err("The shared directory resolves to a protected path; access denied".into());
    }
    Ok(canon)
  } else if p.exists() {
    let canon = fs::canonicalize(&p).map_err(|e| format!("Could not canonicalize the shared vault directory: {e}"))?;
    if is_forbidden_root(&canon) {
      return Err("The shared directory resolves to a protected path; access denied".into());
    }
    Ok(canon)
  } else {
    Ok(pre_resolved)
  }
}

fn is_symlink_path(p: &Path) -> bool {
  fs::symlink_metadata(p)
    .map(|m| m.file_type().is_symlink())
    .unwrap_or(false)
}

fn ensure_local_child(root: &Path, components: &[&str], create_parents: bool) -> Result<PathBuf, String> {
  let canon_root = fs::canonicalize(root).map_err(|e| format!("Failed to validate the root directory: {e}"))?;
  let mut cur = canon_root.clone();
  for (idx, comp) in components.iter().enumerate() {
    if comp.is_empty()
      || *comp == "."
      || *comp == ".."
      || comp.contains('/')
      || comp.contains('\\')
      || comp.contains('\0')
    {
      return Err(format!("Illegal path segment detected: {comp}"));
    }
    cur.push(comp);
    if is_symlink_path(&cur) {
      return Err(format!("Symbolic link detected (out-of-bounds read/write denied): {comp}"));
    }
    let is_last = idx + 1 == components.len();
    if !is_last {
      if create_parents {
        if let Err(err) = fs::create_dir(&cur) {
          if err.kind() != std::io::ErrorKind::AlreadyExists {
            return Err(format!("Failed to create subdirectory: {err}"));
          }
        }
        if !cur.is_dir() {
          return Err(format!("A file with the same name conflicts in the shared vault path: {comp}"));
        }
      } else if !cur.exists() {
        return Ok(cur);
      }
      let canon = fs::canonicalize(&cur).map_err(|e| format!("Failed to validate the directory: {e}"))?;
      if !canon.starts_with(&canon_root) {
        return Err("Target path is outside the shared vault directory boundary".into());
      }
    }
  }
  let parent = cur.parent().ok_or_else(|| "Invalid target path".to_string())?;
  if parent.exists() {
    let canon_parent = fs::canonicalize(parent).map_err(|e| format!("Failed to validate the directory: {e}"))?;
    if !canon_parent.starts_with(&canon_root) {
      return Err("Target path is outside the shared vault directory boundary".into());
    }
  }
  Ok(cur)
}

fn read_limited_file_no_symlink(root: &Path, path: &Path) -> Result<String, String> {
  let sym_meta = fs::symlink_metadata(path).map_err(|e| format!("Failed to read file attributes: {e}"))?;
  if sym_meta.file_type().is_symlink() || !sym_meta.file_type().is_file() {
    return Err("Symbolic link or non-regular file detected; read denied".into());
  }
  let canon_root = fs::canonicalize(root).map_err(|e| format!("Failed to validate the root directory: {e}"))?;
  let canon_file = fs::canonicalize(path).map_err(|e| format!("Failed to validate the file boundary: {e}"))?;
  if !canon_file.starts_with(&canon_root) {
    return Err("Target file is outside the shared vault directory boundary".into());
  }
  let file = File::open(&canon_file).map_err(|e| format!("Failed to open the shared file: {e}"))?;
  let meta = file.metadata().map_err(|e| format!("Failed to read the file size: {e}"))?;
  if meta.len() as usize > MAX_FILE_BYTES {
    return Err("Shared file exceeds the 512 KB safety limit".into());
  }
  let mut buf = Vec::new();
  file
    .take((MAX_FILE_BYTES + 1) as u64)
    .read_to_end(&mut buf)
    .map_err(|e| format!("Failed to read the shared file: {e}"))?;
  if buf.len() > MAX_FILE_BYTES {
    return Err("Shared file exceeds the 512 KB safety limit".into());
  }
  Ok(String::from_utf8_lossy(&buf).into_owned())
}

fn write_atomic_no_symlink(dest: &Path, content: &str) -> Result<(), String> {
  if is_symlink_path(dest) {
    return Err("Target file is a symbolic link; overwrite denied".into());
  }
  let parent = dest.parent().ok_or_else(|| "Invalid target directory".to_string())?;
  let tmp = parent.join(format!(".muse-vault-tmp-{}", uuid::Uuid::new_v4().simple()));
  {
    let mut f = OpenOptions::new()
      .write(true)
      .create_new(true)
      .open(&tmp)
      .map_err(|e| format!("Failed to create the temporary write file: {e}"))?;
    if let Err(e) = f.write_all(content.as_bytes()).and_then(|_| f.sync_all()) {
      let _ = fs::remove_file(&tmp);
      return Err(format!("Failed to write the temporary file: {e}"));
    }
  }
  if is_symlink_path(dest) {
    let _ = fs::remove_file(&tmp);
    return Err("Target file is a symbolic link; overwrite denied".into());
  }
  // On Windows fs::rename fails if dest exists; remove regular file first then rename
  if dest.exists() {
    let _ = fs::remove_file(dest);
  }
  if let Err(e) = fs::rename(&tmp, dest) {
    let _ = fs::remove_file(&tmp);
    return Err(format!("Failed to save the shared file: {e}"));
  }
  Ok(())
}

// MARK: - Bounded Streaming HTTP Reader

async fn read_response_bounded(
  mut resp: reqwest::Response,
  max_bytes: usize,
  secrets: &[&str],
) -> Result<Vec<u8>, String> {
  if let Some(len) = resp.content_length() {
    if len as usize > max_bytes {
      return Err(format!("Remote response body exceeds the {} KB safety limit", max_bytes / 1024));
    }
  }
  let mut out = Vec::new();
  while let Some(chunk) = resp
    .chunk()
    .await
    .map_err(|e| redact_secrets(&format!("Failed to read the response: {e}"), secrets))?
  {
    if out.len().saturating_add(chunk.len()) > max_bytes {
      return Err(format!("Remote response body exceeds the {} KB safety limit", max_bytes / 1024));
    }
    out.extend_from_slice(&chunk);
  }
  Ok(out)
}

// MARK: - WebDAV Helpers

fn is_strict_lan_host(host: &str) -> bool {
  let h = host.trim_matches(|c| c == '[' || c == ']').to_ascii_lowercase();
  if h == "localhost" || h.ends_with(".local") || h == "::1" {
    return true;
  }
  if let Ok(ip) = h.parse::<Ipv4Addr>() {
    let o = ip.octets();
    return o[0] == 127
      || o[0] == 10
      || (o[0] == 192 && o[1] == 168)
      || (o[0] == 172 && (16..=31).contains(&o[1]))
      || (o[0] == 100 && (64..=127).contains(&o[1]));
  }
  false
}

fn webdav_secret_list(webdav: &WebDavConfig) -> Vec<String> {
  let mut list = Vec::new();
  if !webdav.password.is_empty() {
    list.push(webdav.password.clone());
  }
  if let Ok(u) = Url::parse(webdav.url.trim()) {
    if let Some(p) = u.password() {
      if !p.is_empty() {
        list.push(p.to_string());
      }
    }
  }
  list
}

fn resolve_webdav_base_and_subdir(webdav: &WebDavConfig, subdir: &str) -> Result<(Url, Vec<String>, Url), String> {
  let base_raw = webdav.url.trim();
  let mut parsed =
    Url::parse(base_raw).map_err(|_| "Configure a valid WebDAV address under \"Encrypted backup & cloud sync\" first".to_string())?;
  let host = parsed.host_str().unwrap_or("");
  if host.is_empty() {
    return Err("WebDAV address is missing a hostname".into());
  }
  let scheme = parsed.scheme();
  if !(scheme == "https" || (scheme == "http" && is_strict_lan_host(host))) {
    return Err("Public WebDAV only supports HTTPS (HTTP is allowed for LAN addresses)".into());
  }
  parsed.set_query(None);
  parsed.set_fragment(None);
  let base_clean = parsed.clone();
  let sub_segments: Vec<String> = sanitize_vault_subdir(subdir)
    .split('/')
    .map(String::from)
    .collect();
  let mut root = base_clean.clone();
  {
    let mut segs = root
      .path_segments_mut()
      .map_err(|_| "Invalid WebDAV URL path".to_string())?;
    segs.pop_if_empty();
    for s in &sub_segments {
      segs.push(s);
    }
  }
  Ok((base_clean, sub_segments, root))
}

fn join_url_segments(base: &Url, extra: &[&str]) -> Result<Url, String> {
  let mut out = base.clone();
  {
    let mut segs = out
      .path_segments_mut()
      .map_err(|_| "Failed to build the WebDAV URL".to_string())?;
    segs.pop_if_empty();
    for s in extra {
      segs.push(s);
    }
  }
  Ok(out)
}

fn join_url_dir(base: &Url, extra: &[&str]) -> Result<Url, String> {
  let mut out = join_url_segments(base, extra)?;
  {
    let mut segs = out
      .path_segments_mut()
      .map_err(|_| "Failed to build the WebDAV directory URL".to_string())?;
    segs.pop_if_empty();
    segs.push("");
  }
  Ok(out)
}

fn webdav_auth_header(webdav: &WebDavConfig) -> Option<String> {
  if webdav.username.is_empty() && webdav.password.is_empty() {
    return None;
  }
  let raw = format!("{}:{}", webdav.username, webdav.password);
  Some(format!("Basic {}", base64::engine::general_purpose::STANDARD.encode(raw.as_bytes())))
}

async fn webdav_ensure_dirs(
  client: &reqwest::Client,
  base: &Url,
  segments: &[String],
  webdav: &WebDavConfig,
) {
  let mkcol = Method::from_bytes(b"MKCOL").unwrap();
  let mut cur = base.clone();
  for seg in segments {
    if let Ok(next) = join_url_dir(&cur, &[seg.as_str()]) {
      cur = next;
      let mut req = client.request(mkcol.clone(), cur.clone());
      if let Some(auth) = webdav_auth_header(webdav) {
        req = req.header("Authorization", auth);
      }
      let _ = req.send().await;
    }
  }
}

async fn webdav_put(client: &reqwest::Client, url: &Url, text: &str, webdav: &WebDavConfig) -> Result<(), String> {
  let secrets_owned = webdav_secret_list(webdav);
  let secrets: Vec<&str> = secrets_owned.iter().map(String::as_str).collect();
  let mut req = client
    .put(url.clone())
    .header("Content-Type", "text/markdown; charset=utf-8")
    .body(text.to_string());
  if let Some(auth) = webdav_auth_header(webdav) {
    req = req.header("Authorization", auth);
  }
  let resp = req
    .send()
    .await
    .map_err(|e| redact_secrets(&format!("WebDAV write failed: {e}"), &secrets))?;
  if !resp.status().is_success() {
    return Err(format!("WebDAV write failed (HTTP {})", resp.status().as_u16()));
  }
  Ok(())
}

async fn webdav_get(client: &reqwest::Client, url: &Url, webdav: &WebDavConfig) -> Result<Option<String>, String> {
  let secrets_owned = webdav_secret_list(webdav);
  let secrets: Vec<&str> = secrets_owned.iter().map(String::as_str).collect();
  let mut req = client.get(url.clone());
  if let Some(auth) = webdav_auth_header(webdav) {
    req = req.header("Authorization", auth);
  }
  let resp = req
    .send()
    .await
    .map_err(|e| redact_secrets(&format!("WebDAV read failed: {e}"), &secrets))?;
  if resp.status().as_u16() == 404 {
    return Ok(None);
  }
  if !resp.status().is_success() {
    return Err(format!("WebDAV read failed (HTTP {})", resp.status().as_u16()));
  }
  let bytes = read_response_bounded(resp, MAX_FILE_BYTES, &secrets).await?;
  Ok(Some(String::from_utf8_lossy(&bytes).into_owned()))
}

fn percent_decode_segment(raw: &str) -> String {
  let bytes = raw.as_bytes();
  let mut out = Vec::with_capacity(bytes.len());
  let mut i = 0;
  while i < bytes.len() {
    if bytes[i] == b'%' && i + 2 < bytes.len() {
      let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).unwrap_or("");
      if let Ok(val) = u8::from_str_radix(hex, 16) {
        out.push(val);
        i += 3;
        continue;
      }
    }
    out.push(bytes[i]);
    i += 1;
  }
  String::from_utf8_lossy(&out).into_owned()
}

pub fn extract_webdav_pending_filenames(xml: &str) -> Vec<String> {
  // ASCII-only lowercasing guarantees 1:1 byte offset alignment with `xml` (never panics on non-ASCII UTF-8).
  let lower = xml.to_ascii_lowercase();
  let bytes = lower.as_bytes();
  let mut files = Vec::new();
  let mut seen = HashSet::new();
  let mut cursor = 0usize;

  while let Some(lt_rel) = lower[cursor..].find('<') {
    let tag_start = cursor + lt_rel;
    let Some(gt_rel) = lower[tag_start..].find('>') else {
      break;
    };
    let tag_end = tag_start + gt_rel;
    let tag_inner = lower[tag_start + 1..tag_end].trim();
    cursor = tag_end + 1;
    if tag_inner.starts_with('/') || tag_inner.starts_with('?') || tag_inner.starts_with('!') {
      continue;
    }
    let tag_name = tag_inner.split_whitespace().next().unwrap_or("");
    let local_name = tag_name.rsplit(':').next().unwrap_or(tag_name);
    if local_name != "href" {
      continue;
    }
    let Some(close_rel) = lower[cursor..].find("</") else {
      break;
    };
    let val_end = cursor + close_rel;
    if val_end <= bytes.len() && xml.is_char_boundary(cursor) && xml.is_char_boundary(val_end) {
      let mut href = xml[cursor..val_end].trim();
      if let Some(q) = href.find('?') {
        href = &href[..q];
      }
      if let Some(h) = href.find('#') {
        href = &href[..h];
      }
      let last_raw = href.trim_end_matches('/').rsplit('/').next().unwrap_or("");
      let decoded = percent_decode_segment(last_raw);
      if is_safe_vault_file_name(&decoded) && seen.insert(decoded.clone()) {
        files.push(decoded);
      }
    }
    cursor = val_end + 2;
  }
  files.sort();
  files
}

async fn webdav_list_pending(
  client: &reqwest::Client,
  pending_dir: &Url,
  webdav: &WebDavConfig,
) -> Result<Vec<String>, String> {
  let secrets_owned = webdav_secret_list(webdav);
  let secrets: Vec<&str> = secrets_owned.iter().map(String::as_str).collect();
  let propfind = Method::from_bytes(b"PROPFIND").unwrap();
  let pending_dir_slash = join_url_dir(pending_dir, &[])?;
  let mut req = client
    .request(propfind, pending_dir_slash)
    .header("Depth", "1")
    .header("Content-Type", "application/xml; charset=utf-8")
    .body(r#"<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:displayname/></d:prop></d:propfind>"#);
  if let Some(auth) = webdav_auth_header(webdav) {
    req = req.header("Authorization", auth);
  }
  let resp = req
    .send()
    .await
    .map_err(|e| redact_secrets(&format!("WebDAV listing failed: {e}"), &secrets))?;
  let code = resp.status().as_u16();
  if code == 404 {
    return Ok(Vec::new());
  }
  if !(200..=299).contains(&code) && code != 207 {
    return Err(format!("WebDAV directory listing failed (HTTP {code})"));
  }
  let bytes = read_response_bounded(resp, MAX_PROPFIND_BYTES, &secrets).await?;
  let xml = String::from_utf8_lossy(&bytes);
  Ok(extract_webdav_pending_filenames(&xml))
}

// MARK: - Google Drive Direct API (Strictly pinned to www.googleapis.com)

fn escape_drive_query(val: &str) -> String {
  val.replace('\\', "\\\\").replace('\'', "\\'")
}

fn require_drive_token(cfg: &RelayVaultConfig) -> Result<String, String> {
  let tok = cfg.google_drive_access_token.trim().to_string();
  if tok.len() < 12 {
    return Err("Enter a valid Google Drive OAuth access token first (or use a \"local sync directory\" pointing directly at the Google Drive desktop folder)".into());
  }
  Ok(tok)
}

fn make_drive_url(base: &str, suffix: &str) -> Result<Url, String> {
  let parsed = Url::parse(&format!("{base}{suffix}")).map_err(|_| "Failed to build the Google Drive API URL".to_string())?;
  if parsed.scheme() != "https" || parsed.host_str() != Some("www.googleapis.com") {
    return Err("Google Drive API host validation failed".into());
  }
  Ok(parsed)
}

async fn drive_query_first_id(client: &reqwest::Client, query: &str, token: &str) -> Result<Option<String>, String> {
  let mut url = make_drive_url(GOOGLE_DRIVE_API_BASE, "")?;
  url.query_pairs_mut()
    .append_pair("q", query)
    .append_pair("fields", "files(id,name)")
    .append_pair("pageSize", "1")
    .append_pair("spaces", "drive");
  let resp = client
    .get(url)
    .bearer_auth(token)
    .send()
    .await
    .map_err(|e| redact_token(&format!("Google Drive lookup failed: {e}"), token))?;
  let code = resp.status().as_u16();
  if code == 401 || code == 403 {
    return Err(format!("Google Drive token is invalid or expired (HTTP {code}); update the access token"));
  }
  if !resp.status().is_success() {
    return Err(format!("Google Drive lookup failed (HTTP {code})"));
  }
  let bytes = read_response_bounded(resp, MAX_FILE_BYTES, &[token]).await?;
  let v: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
  let Some(id) = v
    .get("files")
    .and_then(|f| f.as_array())
    .and_then(|arr| arr.first())
    .and_then(|it| it.get("id"))
    .and_then(|s| s.as_str())
  else {
    return Ok(None);
  };
  if !is_valid_drive_id(id) {
    return Err("Google Drive returned an invalid resource ID".into());
  }
  Ok(Some(id.to_string()))
}

async fn drive_find_folder(
  client: &reqwest::Client,
  name: &str,
  parent_id: Option<&str>,
  token: &str,
) -> Result<Option<String>, String> {
  let mut q = format!(
    "name='{}' and mimeType='application/vnd.google-apps.folder' and trashed=false",
    escape_drive_query(name)
  );
  if let Some(p) = parent_id.filter(|s| !s.is_empty()) {
    q.push_str(&format!(" and '{}' in parents", escape_drive_query(p)));
  }
  drive_query_first_id(client, &q, token).await
}

async fn drive_ensure_folder(
  client: &reqwest::Client,
  name: &str,
  parent_id: Option<&str>,
  token: &str,
) -> Result<String, String> {
  if let Some(existing) = drive_find_folder(client, name, parent_id, token).await? {
    return Ok(existing);
  }
  let mut body = json!({
    "name": name,
    "mimeType": "application/vnd.google-apps.folder"
  });
  if let Some(p) = parent_id.filter(|s| !s.is_empty()) {
    body["parents"] = json!([p]);
  }
  let url = make_drive_url(GOOGLE_DRIVE_API_BASE, "")?;
  let resp = client
    .post(url)
    .bearer_auth(token)
    .json(&body)
    .send()
    .await
    .map_err(|e| redact_token(&format!("Google Drive directory creation failed: {e}"), token))?;
  let code = resp.status().as_u16();
  if !resp.status().is_success() {
    return Err(format!("Google Drive directory creation failed (HTTP {code})"));
  }
  let bytes = read_response_bounded(resp, MAX_FILE_BYTES, &[token]).await?;
  let v: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
  let id = v
    .get("id")
    .and_then(|s| s.as_str())
    .ok_or_else(|| "Google Drive returned an empty directory ID".to_string())?;
  if !is_valid_drive_id(id) {
    return Err("Google Drive returned a directory ID with an invalid format".into());
  }
  Ok(id.to_string())
}

async fn drive_resolve_root_id(
  client: &reqwest::Client,
  cfg: &RelayVaultConfig,
  token: &str,
  create_if_missing: bool,
) -> Result<Option<String>, String> {
  let custom = cfg.google_drive_folder_id.trim();
  if !custom.is_empty() {
    if !is_valid_drive_id(custom) {
      return Err("Invalid Google Drive folder ID format".into());
    }
    return Ok(Some(custom.to_string()));
  }
  let name = sanitize_vault_subdir(&cfg.google_drive_folder_name).replace('/', "-");
  if create_if_missing {
    Ok(Some(drive_ensure_folder(client, &name, None, token).await?))
  } else {
    drive_find_folder(client, &name, None, token).await
  }
}

async fn drive_upsert_markdown(
  client: &reqwest::Client,
  name: &str,
  parent_id: &str,
  text: &str,
  token: &str,
) -> Result<(), String> {
  let q = format!(
    "name='{}' and '{}' in parents and trashed=false",
    escape_drive_query(name),
    escape_drive_query(parent_id)
  );
  if let Some(existing_id) = drive_query_first_id(client, &q, token).await? {
    let mut url = make_drive_url(GOOGLE_DRIVE_UPLOAD_BASE, &format!("/{existing_id}"))?;
    url.query_pairs_mut().append_pair("uploadType", "media");
    let resp = client
      .patch(url)
      .bearer_auth(token)
      .header("Content-Type", "text/markdown; charset=utf-8")
      .body(text.to_string())
      .send()
      .await
      .map_err(|e| redact_token(&format!("Google Drive file update failed: {e}"), token))?;
    if !resp.status().is_success() {
      return Err(format!("Google Drive file update failed (HTTP {})", resp.status().as_u16()));
    }
    return Ok(());
  }

  let boundary = format!("muse-vault-{}", uuid::Uuid::new_v4().simple());
  let meta_json = json!({
    "name": name,
    "parents": [parent_id],
    "mimeType": "text/markdown"
  })
  .to_string();
  let body = format!(
    "--{boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n{meta_json}\r\n--{boundary}\r\nContent-Type: text/markdown; charset=UTF-8\r\n\r\n{text}\r\n--{boundary}--\r\n"
  );
  let mut url = make_drive_url(GOOGLE_DRIVE_UPLOAD_BASE, "")?;
  url.query_pairs_mut().append_pair("uploadType", "multipart");
  let resp = client
    .post(url)
    .bearer_auth(token)
    .header("Content-Type", format!("multipart/related; boundary={boundary}"))
    .body(body)
    .send()
    .await
    .map_err(|e| redact_token(&format!("Google Drive file upload failed: {e}"), token))?;
  if !resp.status().is_success() {
    return Err(format!("Google Drive file upload failed (HTTP {})", resp.status().as_u16()));
  }
  Ok(())
}

async fn drive_read_markdown(
  client: &reqwest::Client,
  name: &str,
  parent_id: &str,
  token: &str,
) -> Result<Option<String>, String> {
  let q = format!(
    "name='{}' and '{}' in parents and trashed=false",
    escape_drive_query(name),
    escape_drive_query(parent_id)
  );
  let Some(file_id) = drive_query_first_id(client, &q, token).await? else {
    return Ok(None);
  };
  let mut url = make_drive_url(GOOGLE_DRIVE_API_BASE, &format!("/{file_id}"))?;
  url.query_pairs_mut().append_pair("alt", "media");
  let resp = client
    .get(url)
    .bearer_auth(token)
    .send()
    .await
    .map_err(|e| redact_token(&format!("Google Drive read failed: {e}"), token))?;
  let code = resp.status().as_u16();
  if code == 404 {
    return Ok(None);
  }
  if code == 401 || code == 403 {
    return Err(format!("Google Drive token is invalid or lacks permission (HTTP {code})"));
  }
  if !resp.status().is_success() {
    return Err(format!("Google Drive file read failed (HTTP {code})"));
  }
  let bytes = read_response_bounded(resp, MAX_FILE_BYTES, &[token]).await?;
  Ok(Some(String::from_utf8_lossy(&bytes).into_owned()))
}

// MARK: - Unified Storage Operations

pub async fn write_account_documents(
  docs: &AccountVaultDocuments,
  cfg: &RelayVaultConfig,
  webdav: &WebDavConfig,
) -> Result<String, String> {
  match cfg.storage_mode.as_str() {
    "webdav" => {
      let (base, sub_segments, root) = resolve_webdav_base_and_subdir(webdav, &cfg.webdav_subdir)?;
      let client = make_http_client(20)?;
      let mut all_segs = sub_segments;
      all_segs.push("profiles".into());
      all_segs.push(docs.slug.clone());
      webdav_ensure_dirs(&client, &base, &all_segs, webdav).await;
      let dir = join_url_segments(&root, &["profiles", &docs.slug])?;
      webdav_put(&client, &join_url_segments(&dir, &["soul.md"])?, &docs.soul_md, webdav).await?;
      webdav_put(&client, &join_url_segments(&dir, &["skills.md"])?, &docs.skills_md, webdav).await?;
      webdav_put(&client, &join_url_segments(&dir, &["agents.md"])?, &docs.agents_md, webdav).await?;
      webdav_put(&client, &join_url_segments(&dir, &["tasks.md"])?, &docs.tasks_md, webdav).await?;
      Ok(format!("WebDAV/{}/profiles/{}", sanitize_vault_subdir(&cfg.webdav_subdir), docs.slug))
    }
    "google_drive" => {
      let token = require_drive_token(cfg)?;
      let client = make_http_client(25)?;
      let root_id = drive_resolve_root_id(&client, cfg, &token, true)
        .await?
        .ok_or_else(|| "Could not resolve the Google Drive root directory".to_string())?;
      let profiles_id = drive_ensure_folder(&client, "profiles", Some(&root_id), &token).await?;
      let slug_id = drive_ensure_folder(&client, &docs.slug, Some(&profiles_id), &token).await?;
      drive_upsert_markdown(&client, "soul.md", &slug_id, &docs.soul_md, &token).await?;
      drive_upsert_markdown(&client, "skills.md", &slug_id, &docs.skills_md, &token).await?;
      drive_upsert_markdown(&client, "agents.md", &slug_id, &docs.agents_md, &token).await?;
      drive_upsert_markdown(&client, "tasks.md", &slug_id, &docs.tasks_md, &token).await?;
      Ok(format!("Google Drive/{}/profiles/{}", cfg.google_drive_folder_name, docs.slug))
    }
    _ => {
      let root = resolve_safe_local_vault_root(&cfg.local_folder_path, true)?;
      for (name, content) in [
        ("soul.md", &docs.soul_md),
        ("skills.md", &docs.skills_md),
        ("agents.md", &docs.agents_md),
        ("tasks.md", &docs.tasks_md),
      ] {
        let dest = ensure_local_child(&root, &["profiles", &docs.slug, name], true)?;
        write_atomic_no_symlink(&dest, content)?;
      }
      Ok(root.join("profiles").join(&docs.slug).to_string_lossy().to_string())
    }
  }
}

pub async fn read_account_documents(
  slug: &str,
  cfg: &RelayVaultConfig,
  webdav: &WebDavConfig,
) -> Result<(Option<String>, Option<String>, Option<String>, Option<String>), String> {
  match cfg.storage_mode.as_str() {
    "webdav" => {
      let (_, _, root) = resolve_webdav_base_and_subdir(webdav, &cfg.webdav_subdir)?;
      let client = make_http_client(20)?;
      let dir = join_url_segments(&root, &["profiles", slug])?;
      let soul = webdav_get(&client, &join_url_segments(&dir, &["soul.md"])?, webdav).await?;
      let skills = webdav_get(&client, &join_url_segments(&dir, &["skills.md"])?, webdav).await?;
      let agents = webdav_get(&client, &join_url_segments(&dir, &["agents.md"])?, webdav).await?;
      let tasks = webdav_get(&client, &join_url_segments(&dir, &["tasks.md"])?, webdav).await?;
      Ok((soul, skills, agents, tasks))
    }
    "google_drive" => {
      let token = require_drive_token(cfg)?;
      let client = make_http_client(25)?;
      let Some(root_id) = drive_resolve_root_id(&client, cfg, &token, false).await? else {
        return Ok((None, None, None, None));
      };
      let Some(profiles_id) = drive_find_folder(&client, "profiles", Some(&root_id), &token).await? else {
        return Ok((None, None, None, None));
      };
      let Some(slug_id) = drive_find_folder(&client, slug, Some(&profiles_id), &token).await? else {
        return Ok((None, None, None, None));
      };
      let soul = drive_read_markdown(&client, "soul.md", &slug_id, &token).await?;
      let skills = drive_read_markdown(&client, "skills.md", &slug_id, &token).await?;
      let agents = drive_read_markdown(&client, "agents.md", &slug_id, &token).await?;
      let tasks = drive_read_markdown(&client, "tasks.md", &slug_id, &token).await?;
      Ok((soul, skills, agents, tasks))
    }
    _ => {
      let root = resolve_safe_local_vault_root(&cfg.local_folder_path, false)?;
      if !root.exists() {
        return Ok((None, None, None, None));
      }
      let load = |name: &str| -> Result<Option<String>, String> {
        let p = ensure_local_child(&root, &["profiles", slug, name], false)?;
        if !p.exists() {
          return Ok(None);
        }
        Ok(Some(read_limited_file_no_symlink(&root, &p)?))
      };
      Ok((load("soul.md")?, load("skills.md")?, load("agents.md")?, load("tasks.md")?))
    }
  }
}

pub async fn write_emergency_task(
  file_name: &str,
  markdown: &str,
  cfg: &RelayVaultConfig,
  webdav: &WebDavConfig,
) -> Result<(), String> {
  if !is_safe_vault_file_name(file_name) {
    return Err("Invalid handoff task file name".into());
  }
  match cfg.storage_mode.as_str() {
    "webdav" => {
      let (base, mut sub_segments, root) = resolve_webdav_base_and_subdir(webdav, &cfg.webdav_subdir)?;
      let client = make_http_client(20)?;
      sub_segments.push("emergency-handoff".into());
      sub_segments.push("pending".into());
      webdav_ensure_dirs(&client, &base, &sub_segments, webdav).await;
      let dest = join_url_segments(&root, &["emergency-handoff", "pending", file_name])?;
      webdav_put(&client, &dest, markdown, webdav).await
    }
    "google_drive" => {
      let token = require_drive_token(cfg)?;
      let client = make_http_client(25)?;
      let root_id = drive_resolve_root_id(&client, cfg, &token, true)
        .await?
        .ok_or_else(|| "Could not resolve the Google Drive root directory".to_string())?;
      let handoff_id = drive_ensure_folder(&client, "emergency-handoff", Some(&root_id), &token).await?;
      let pending_id = drive_ensure_folder(&client, "pending", Some(&handoff_id), &token).await?;
      drive_upsert_markdown(&client, file_name, &pending_id, markdown, &token).await
    }
    _ => {
      let root = resolve_safe_local_vault_root(&cfg.local_folder_path, true)?;
      let dest = ensure_local_child(&root, &["emergency-handoff", "pending", file_name], true)?;
      write_atomic_no_symlink(&dest, markdown)
    }
  }
}

pub async fn list_pending_emergency_tasks(
  cfg: &RelayVaultConfig,
  webdav: &WebDavConfig,
) -> Result<Vec<EmergencyTaskWithContent>, String> {
  match cfg.storage_mode.as_str() {
    "webdav" => {
      let (_, _, root) = resolve_webdav_base_and_subdir(webdav, &cfg.webdav_subdir)?;
      let client = make_http_client(20)?;
      let pending_dir = join_url_segments(&root, &["emergency-handoff", "pending"])?;
      let names = webdav_list_pending(&client, &pending_dir, webdav).await?;
      let mut out = Vec::new();
      for name in names.into_iter().take(20) {
        if let Some(raw) = webdav_get(&client, &join_url_segments(&pending_dir, &[&name])?, webdav).await? {
          out.push(EmergencyTaskWithContent {
            meta: parse_emergency_task_markdown(&name, &raw, "pending"),
            raw_markdown: raw,
          });
        }
      }
      Ok(out)
    }
    "google_drive" => {
      let token = require_drive_token(cfg)?;
      let client = make_http_client(25)?;
      let Some(root_id) = drive_resolve_root_id(&client, cfg, &token, false).await? else {
        return Ok(Vec::new());
      };
      let Some(handoff_id) = drive_find_folder(&client, "emergency-handoff", Some(&root_id), &token).await? else {
        return Ok(Vec::new());
      };
      let Some(pending_id) = drive_find_folder(&client, "pending", Some(&handoff_id), &token).await? else {
        return Ok(Vec::new());
      };
      let mut url = make_drive_url(GOOGLE_DRIVE_API_BASE, "")?;
      url.query_pairs_mut()
        .append_pair(
          "q",
          &format!(
            "'{}' in parents and trashed=false and mimeType!='application/vnd.google-apps.folder' and name contains '.md'",
            escape_drive_query(&pending_id)
          ),
        )
        .append_pair("fields", "files(id,name)")
        .append_pair("orderBy", "name")
        .append_pair("pageSize", "30")
        .append_pair("spaces", "drive");
      let resp = client
        .get(url)
        .bearer_auth(&token)
        .send()
        .await
        .map_err(|e| redact_token(&format!("Google Drive task listing failed: {e}"), &token))?;
      let code = resp.status().as_u16();
      if code == 401 || code == 403 {
        return Err(format!("Google Drive token is invalid or expired (HTTP {code})"));
      }
      if !resp.status().is_success() {
        return Err(format!("Google Drive task listing failed (HTTP {code})"));
      }
      let list_bytes = read_response_bounded(resp, MAX_FILE_BYTES, &[&token]).await?;
      let v: Value = serde_json::from_slice(&list_bytes).unwrap_or(Value::Null);
      let mut items: Vec<(String, String)> = v
        .get("files")
        .and_then(|f| f.as_array())
        .into_iter()
        .flatten()
        .filter_map(|it| {
          let id = it.get("id")?.as_str()?.to_string();
          let name = it.get("name")?.as_str()?.to_string();
          if is_valid_drive_id(&id) && is_safe_vault_file_name(&name) {
            Some((id, name))
          } else {
            None
          }
        })
        .collect();
      items.sort_by(|a, b| a.1.cmp(&b.1));
      let mut out = Vec::new();
      for (id, name) in items.into_iter().take(20) {
        let mut dl = make_drive_url(GOOGLE_DRIVE_API_BASE, &format!("/{id}"))?;
        dl.query_pairs_mut().append_pair("alt", "media");
        if let Ok(r) = client.get(dl).bearer_auth(&token).send().await {
          if r.status().is_success() {
            if let Ok(bytes) = read_response_bounded(r, MAX_FILE_BYTES, &[&token]).await {
              let raw = String::from_utf8_lossy(&bytes).into_owned();
              out.push(EmergencyTaskWithContent {
                meta: parse_emergency_task_markdown(&name, &raw, "pending"),
                raw_markdown: raw,
              });
            }
          }
        }
      }
      Ok(out)
    }
    _ => {
      let root = resolve_safe_local_vault_root(&cfg.local_folder_path, false)?;
      if !root.exists() {
        return Ok(Vec::new());
      }
      let pending_dir = ensure_local_child(&root, &["emergency-handoff", "pending"], false)?;
      if !pending_dir.exists() || is_symlink_path(&pending_dir) {
        return Ok(Vec::new());
      }
      let mut names: Vec<String> = fs::read_dir(&pending_dir)
        .ok()
        .into_iter()
        .flatten()
        .filter_map(|e| e.ok())
        .filter_map(|e| e.file_name().into_string().ok())
        .filter(|n| is_safe_vault_file_name(n))
        .collect();
      names.sort();
      let mut out = Vec::new();
      for name in names.into_iter().take(20) {
        if let Ok(safe_p) = ensure_local_child(&root, &["emergency-handoff", "pending", &name], false) {
          if let Ok(raw) = read_limited_file_no_symlink(&root, &safe_p) {
            out.push(EmergencyTaskWithContent {
              meta: parse_emergency_task_markdown(&name, &raw, "pending"),
              raw_markdown: raw,
            });
          }
        }
      }
      Ok(out)
    }
  }
}

pub async fn archive_emergency_task(
  file_name: &str,
  markdown: &str,
  cfg: &RelayVaultConfig,
  webdav: &WebDavConfig,
) -> Result<(), String> {
  if !is_safe_vault_file_name(file_name) {
    return Ok(());
  }
  match cfg.storage_mode.as_str() {
    "webdav" => {
      let (base, mut sub_segments, root) = resolve_webdav_base_and_subdir(webdav, &cfg.webdav_subdir)?;
      let secrets_owned = webdav_secret_list(webdav);
      let secrets: Vec<&str> = secrets_owned.iter().map(String::as_str).collect();
      let client = make_http_client(20)?;
      sub_segments.push("emergency-handoff".into());
      sub_segments.push("done".into());
      webdav_ensure_dirs(&client, &base, &sub_segments, webdav).await;
      let done_url = join_url_segments(&root, &["emergency-handoff", "done", file_name])?;
      let pend_url = join_url_segments(&root, &["emergency-handoff", "pending", file_name])?;
      webdav_put(&client, &done_url, markdown, webdav).await?;
      let mut del = client.delete(pend_url);
      if let Some(auth) = webdav_auth_header(webdav) {
        del = del.header("Authorization", auth);
      }
      let resp = del
        .send()
        .await
        .map_err(|e| redact_secrets(&format!("WebDAV pending cleanup failed: {e}"), &secrets))?;
      let code = resp.status().as_u16();
      if !(200..=299).contains(&code) && code != 404 {
        return Err(format!("WebDAV pending cleanup failed (HTTP {code})"));
      }
      Ok(())
    }
    "google_drive" => {
      let token = require_drive_token(cfg)?;
      let client = make_http_client(25)?;
      let root_id = drive_resolve_root_id(&client, cfg, &token, true)
        .await?
        .ok_or_else(|| "Could not resolve the Google Drive root directory".to_string())?;
      let handoff_id = drive_ensure_folder(&client, "emergency-handoff", Some(&root_id), &token).await?;
      let pending_id = drive_ensure_folder(&client, "pending", Some(&handoff_id), &token).await?;
      let done_id = drive_ensure_folder(&client, "done", Some(&handoff_id), &token).await?;
      let q = format!(
        "name='{}' and '{}' in parents and trashed=false",
        escape_drive_query(file_name),
        escape_drive_query(&pending_id)
      );
      if let Some(file_id) = drive_query_first_id(&client, &q, &token).await? {
        let mut url = make_drive_url(GOOGLE_DRIVE_API_BASE, &format!("/{file_id}"))?;
        url.query_pairs_mut()
          .append_pair("addParents", &done_id)
          .append_pair("removeParents", &pending_id);
        let resp = client
          .patch(url)
          .bearer_auth(&token)
          .header("Content-Type", "application/json; charset=utf-8")
          .body("{}")
          .send()
          .await
          .map_err(|e| redact_token(&format!("Google Drive task archiving failed: {e}"), &token))?;
        if !resp.status().is_success() {
          return Err(format!("Google Drive task archiving failed (HTTP {})", resp.status().as_u16()));
        }
      }
      Ok(())
    }
    _ => {
      let root = resolve_safe_local_vault_root(&cfg.local_folder_path, true)?;
      let src = ensure_local_child(&root, &["emergency-handoff", "pending", file_name], false)?;
      let dst = ensure_local_child(&root, &["emergency-handoff", "done", file_name], true)?;
      if is_symlink_path(&src) || is_symlink_path(&dst) {
        return Err("Symbolic link detected; archive operation denied".into());
      }
      if src.exists() {
        if dst.exists() {
          let _ = fs::remove_file(&dst);
        }
        if fs::rename(&src, &dst).is_err() {
          write_atomic_no_symlink(&dst, markdown)?;
          fs::remove_file(&src).map_err(|e| format!("Failed to delete the pending file: {e}"))?;
        }
      } else {
        write_atomic_no_symlink(&dst, markdown)?;
      }
      Ok(())
    }
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn slug_filename_and_win_device_guards_block_traversal() {
    assert_eq!(sanitize_vault_slug("Main #1", "acc-12345678"), "main-1-acc12345");
    assert_eq!(sanitize_vault_slug("主力中文", "a1b2c3d4"), "muse-a1b2c3d4");
    assert!(is_safe_vault_file_name("handoff-1.md"));
    assert!(!is_safe_vault_file_name("../escape.md"));
    assert!(!is_safe_vault_file_name("a/b.md"));
    assert!(!is_safe_vault_file_name("note.txt"));
    assert!(!is_safe_vault_file_name("CON.md"));
    assert!(!is_safe_vault_file_name("nul.backup.md"));
    assert!(!is_safe_vault_file_name("COM1.md"));
    assert_eq!(sanitize_vault_subdir("../My Vault/../../etc"), "My Vault/etc");
  }

  #[test]
  fn unc_and_system_roots_are_rejected() {
    assert!(resolve_safe_local_vault_root(r"\\attacker\share\vault", false).is_err());
    assert!(resolve_safe_local_vault_root(r"\\?\C:\Windows\Temp", false).is_err());
    assert!(resolve_safe_local_vault_root(r"C:\Windows\System32\vault", false).is_err());
    assert!(resolve_safe_local_vault_root(r"C:\Program Files\MuseVault", false).is_err());
    assert!(resolve_safe_local_vault_root(r"C:\", false).is_err());
  }

  #[test]
  fn webdav_propfind_handles_non_ascii_utf8_and_percent_decoding_without_panic() {
    let xml = r#"<?xml version="1.0"?>
      <D:multistatus xmlns:D="DAV:">
        <D:response>
          <D:displayname>İstanbul Kelvin</D:displayname>
          <D:href xmlns:x="1">/dav/pending/handoff%2D01.md?rev=2#top</D:href>
        </D:response>
        <D:response>
          <D:href>/dav/pending/..%2Fevil.md</D:href>
        </D:response>
        <D:response>
          <D:href>/dav/pending/CON.md</D:href>
        </D:response>
      </D:multistatus>"#;
    assert_eq!(extract_webdav_pending_filenames(xml), vec!["handoff-01.md"]);
  }

  #[test]
  fn drive_id_and_redaction_work() {
    assert!(is_valid_drive_id("1AbCdEfGhIjKlMnOpQrStUvWxYz_09-"));
    assert!(!is_valid_drive_id("../evil?foo=1"));
    assert!(!is_valid_drive_id("short"));
    assert_eq!(
      redact_token("error with ya29.secret_token_12345 failed", "ya29.secret_token_12345"),
      "error with [REDACTED] failed"
    );
  }
}
