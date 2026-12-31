use crate::models::{now_ms, UpdateState};
use futures_util::StreamExt;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::fs::File;
use std::io::Write;
use std::path::PathBuf;
use std::process::Command;
use std::time::Duration;

const GITHUB_RELEASE_API: &str =
  "https://api.github.com/repos/shantoaitools/muse-manager/releases/latest";
// Fallback that does not consume the unauthenticated GitHub REST API quota
// (60 requests/hour per IP; a shared NAT/proxy IP exhausts it and the API
// answers HTTP 403). github.com redirects this to /releases/tag/v<version>,
// which is enough to build the deterministic asset URL.
const GITHUB_LATEST_RELEASE_PAGE: &str =
  "https://github.com/shantoaitools/muse-manager/releases/latest";
const GITHUB_RELEASES_PAGE: &str = "https://github.com/shantoaitools/muse-manager/releases";

fn normalize_proxy_entry(raw: &str) -> Option<String> {
  let trimmed = raw.trim().trim_matches('"');
  if trimmed.is_empty() {
    return None;
  }
  if trimmed.contains("://") {
    return Some(trimmed.to_string());
  }
  // Windows ProxyServer may be "http=127.0.0.1:7890;https=127.0.0.1:7890" or "socks=127.0.0.1:7891" or "127.0.0.1:7890"
  if trimmed.contains('=') {
    let mut https_val: Option<String> = None;
    let mut http_val: Option<String> = None;
    let mut socks_val: Option<String> = None;
    for part in trimmed.split(';') {
      let Some((k, v)) = part.split_once('=') else { continue };
      let key = k.trim().to_ascii_lowercase();
      let val = v.trim();
      if val.is_empty() {
        continue;
      }
      if key == "https" {
        https_val = Some(if val.contains("://") { val.to_string() } else { format!("http://{val}") });
      } else if key == "http" {
        http_val = Some(if val.contains("://") { val.to_string() } else { format!("http://{val}") });
      } else if key == "socks" || key == "socks5" {
        socks_val = Some(if val.contains("://") { val.to_string() } else { format!("socks5h://{val}") });
      }
    }
    return https_val.or(http_val).or(socks_val);
  }
  Some(format!("http://{trimmed}"))
}

fn detect_system_proxy() -> Option<String> {
  for key in ["HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy", "HTTP_PROXY", "http_proxy"] {
    if let Ok(val) = std::env::var(key) {
      if let Some(norm) = normalize_proxy_entry(&val) {
        return Some(norm);
      }
    }
  }
  #[cfg(target_os = "windows")]
  {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let out = Command::new("reg")
      .args([
        "query",
        r"HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings",
      ])
      .creation_flags(CREATE_NO_WINDOW)
      .output()
      .ok()?;
    if !out.status.success() {
      return None;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let mut enabled = false;
    let mut server: Option<String> = None;
    for line in text.lines() {
      let cols: Vec<&str> = line.split_whitespace().collect();
      if cols.len() >= 3 && cols[0].eq_ignore_ascii_case("ProxyEnable") {
        let v = cols[2].trim();
        enabled = v == "0x1" || v == "1";
      } else if cols.len() >= 3 && cols[0].eq_ignore_ascii_case("ProxyServer") {
        server = Some(cols[2..].join(" "));
      }
    }
    if enabled {
      if let Some(srv) = server {
        return normalize_proxy_entry(&srv);
      }
    }
  }
  None
}

fn is_trusted_updater_hop(raw: &str) -> bool {
  let Ok(u) = url::Url::parse(raw) else { return false };
  if u.scheme() != "https" {
    return false;
  }
  match u.host_str() {
    Some("api.github.com") => u.path().starts_with("/repos/shantoaitools/muse-manager/"),
    Some("github.com") => {
      u.path().starts_with("/shantoaitools/muse-manager/releases/download/")
        || u.path() == "/shantoaitools/muse-manager/releases/latest"
        || u.path().starts_with("/shantoaitools/muse-manager/releases/tag/")
    }
    Some("objects.githubusercontent.com" | "release-assets.githubusercontent.com") => true,
    _ => false,
  }
}

fn build_updater_client(timeout_secs: u64, http1_only: bool, proxy_url: Option<&str>) -> Result<reqwest::Client, reqwest::Error> {
  let redirect_policy = reqwest::redirect::Policy::custom(|attempt| {
    if attempt.previous().len() >= 5 {
      return attempt.error("Too many update redirects");
    }
    if !is_trusted_updater_hop(attempt.url().as_str()) {
      return attempt.error("Refusing to redirect to an untrusted domain");
    }
    attempt.follow()
  });
  let mut builder = reqwest::Client::builder()
    .timeout(Duration::from_secs(timeout_secs))
    .connect_timeout(Duration::from_secs(15))
    .redirect(redirect_policy)
    .user_agent("Muse-Manager-Windows");
  if http1_only {
    builder = builder.http1_only();
  }
  if let Some(px) = proxy_url {
    if let Ok(proxy) = reqwest::Proxy::all(px) {
      builder = builder.proxy(proxy);
    }
  }
  builder.build()
}

// Version scheme (see UPDATING.md): "<upstream core>.<n>", e.g. 1.9.11.1, 1.9.11.2,
// then 1.9.12.1 on the next upstream core. Ordering: 1.9.11 < 1.9.11.1 < 1.9.11.2
// < 1.9.12.1. Plain core = revision 0. Legacy "<core>-custom.<n>" still parses.
// Mirrored in macOS Updater.swift, Android WebDavSync.kt and src/shared/version.ts.
fn parse_version_parts(raw: &str) -> (Vec<u32>, u32) {
  let cleaned = raw.trim().trim_start_matches(['v', 'V']);
  let no_build = cleaned.split('+').next().unwrap_or(cleaned);
  let (core_str, suffix) = match no_build.split_once('-') {
    Some((core, suffix)) => (core, Some(suffix)),
    None => (no_build, None),
  };
  let nums: Vec<u32> = core_str
    .split('.')
    .map(|p| p.trim().parse::<u32>().unwrap_or(0))
    .collect();
  let core: Vec<u32> = nums.iter().take(3).copied().collect();
  let legacy = suffix
    .and_then(|s| s.to_ascii_lowercase().strip_prefix("custom.").map(str::to_string))
    .and_then(|n| n.parse::<u32>().ok());
  let revision = legacy.unwrap_or_else(|| nums.get(3).copied().unwrap_or(0));
  (core, revision)
}

fn compare_semver(a: &str, b: &str) -> std::cmp::Ordering {
  let (va, ra) = parse_version_parts(a);
  let (vb, rb) = parse_version_parts(b);
  let len = va.len().max(vb.len());
  for i in 0..len {
    let x = *va.get(i).unwrap_or(&0);
    let y = *vb.get(i).unwrap_or(&0);
    if x != y {
      return x.cmp(&y);
    }
  }
  ra.cmp(&rb)
}

// Accept both pre-rename (Muse-Switcher-*) and post-rename (Muse-Manager-*) asset
// names so the app rename (Change #7) cannot break in-app updates; prefer Manager.
fn update_asset_rank(name: &str) -> u8 {
  let n = name.to_ascii_lowercase();
  if n.starts_with("muse-manager-") {
    0
  } else if n.starts_with("muse-switcher-") {
    1
  } else {
    2
  }
}


fn parse_tag_from_release_url(raw: &str) -> Option<String> {
  let u = url::Url::parse(raw).ok()?;
  if u.scheme() != "https" || u.host_str() != Some("github.com") {
    return None;
  }
  let tag = u.path().strip_prefix("/shantoaitools/muse-manager/releases/tag/")?;
  let tag = tag.trim_matches('/');
  if tag.is_empty() || tag.contains('/') {
    return None;
  }
  Some(tag.to_string())
}

fn fallback_windows_asset(version: &str) -> (String, String) {
  let name = format!("Muse-Manager-{version}-Windows-x64-setup.exe");
  let url = format!(
    "https://github.com/shantoaitools/muse-manager/releases/download/v{version}/{name}"
  );
  (name, url)
}

fn update_check_error_message(api_status: Option<u16>, rate_limited: bool) -> String {
  if rate_limited || matches!(api_status, Some(403) | Some(429)) {
    "GitHub rate-limited the update check (HTTP 403). Please retry in a few minutes, or download the latest version manually from GitHub Releases.".into()
  } else if let Some(code) = api_status {
    format!("Update check returned HTTP {code}. Please retry, or download the latest version manually from GitHub Releases.")
  } else {
    "Could not connect to GitHub Releases. Please check your connection and retry, or download the latest version manually from GitHub Releases.".into()
  }
}

struct ApiFailure {
  status: Option<u16>,
  rate_limited: bool,
}

async fn fetch_release_json(client: &reqwest::Client, current_version: &str) -> Result<Value, ApiFailure> {
  let resp = client
    .get(GITHUB_RELEASE_API)
    .header("Accept", "application/vnd.github+json")
    .header("X-GitHub-Api-Version", "2022-11-28")
    .header(
      "User-Agent",
      format!("MuseManager/{current_version} (+https://github.com/shantoaitools/muse-manager)"),
    )
    .send()
    .await
    .map_err(|_| ApiFailure { status: None, rate_limited: false })?;
  let status = resp.status().as_u16();
  if !resp.status().is_success() {
    let remaining_zero = resp
      .headers()
      .get("x-ratelimit-remaining")
      .and_then(|v| v.to_str().ok())
      == Some("0");
    let rate_limited = remaining_zero
      || resp.headers().contains_key("retry-after")
      || status == 429;
    return Err(ApiFailure { status: Some(status), rate_limited });
  }
  resp
    .json::<Value>()
    .await
    .map_err(|_| ApiFailure { status: Some(status), rate_limited: false })
}

async fn fetch_latest_tag_via_page(client: &reqwest::Client, current_version: &str) -> Option<String> {
  let resp = client
    .get(GITHUB_LATEST_RELEASE_PAGE)
    .header(
      "User-Agent",
      format!("MuseManager/{current_version} (+https://github.com/shantoaitools/muse-manager)"),
    )
    .send()
    .await
    .ok()?;
  if !resp.status().is_success() {
    return None;
  }
  parse_tag_from_release_url(resp.url().as_str())
}

pub async fn fetch_latest_github_release(current_version: &str) -> UpdateState {
  let mut st = UpdateState::initial(current_version);
  st.checked_at_ms = Some(now_ms());
  st.release_url = Some(GITHUB_RELEASES_PAGE.into());
  let sys_proxy = detect_system_proxy();

  // Attempt order: API via system proxy, API direct/HTTP1.1 (a shared proxy
  // IP is the usual rate-limit culprit), then the github.com latest-release
  // redirect, which is not subject to the REST API quota at all.
  let attempts: [(bool, Option<&str>); 2] = [
    (false, sys_proxy.as_deref()),
    (true, None),
  ];
  let mut val: Option<Value> = None;
  let mut failure = ApiFailure { status: None, rate_limited: false };
  for (http1_only, proxy) in attempts {
    let Ok(client) = build_updater_client(15, http1_only, proxy) else { continue };
    match fetch_release_json(&client, current_version).await {
      Ok(v) => {
        val = Some(v);
        break;
      }
      Err(f) => {
        let retryable = f.rate_limited
          || matches!(f.status, None | Some(403) | Some(429) | Some(500..=599));
        failure = f;
        if !retryable {
          break;
        }
      }
    }
  }

  let Some(val) = val else {
    // API unavailable (typically HTTP 403 rate limit): fall back to the
    // latest-release redirect and construct the asset URL deterministically.
    // The .sha256 sidecar is still fetched and verified before install.
    for (http1_only, proxy) in attempts {
      let Ok(client) = build_updater_client(15, http1_only, proxy) else { continue };
      if let Some(tag) = fetch_latest_tag_via_page(&client, current_version).await {
        let latest = tag.trim_start_matches(['v', 'V']).to_string();
        let has_update = !latest.is_empty()
          && compare_semver(&latest, current_version) == std::cmp::Ordering::Greater;
        st.latest_version = if latest.is_empty() { None } else { Some(latest.clone()) };
        st.has_update = has_update;
        st.release_url = Some(format!(
          "https://github.com/shantoaitools/muse-manager/releases/tag/v{latest}"
        ));
        if cfg!(windows) {
          let (name, url) = fallback_windows_asset(&latest);
          st.asset_name = Some(name);
          st.download_url = Some(url);
        }
        st.status = if has_update { "available".into() } else { "up_to_date".into() };
        st.message = Some(if has_update {
          format!("New version v{latest} found")
        } else {
          format!("You are already on the latest version v{current_version}")
        });
        return st;
      }
    }
    st.status = "error".into();
    st.message = Some(update_check_error_message(failure.status, failure.rate_limited));
    return st;
  };
  let tag = val.get("tag_name").and_then(|v| v.as_str()).unwrap_or("");
  let latest = tag.trim_start_matches('v').to_string();
  let has_update = !latest.is_empty()
    && compare_semver(&latest, current_version) == std::cmp::Ordering::Greater;

  let mut dl_url: Option<String> = None;
  let mut asset_name: Option<String> = None;
  let mut asset_size: Option<i64> = None;
  let mut asset_sha256: Option<String> = None;
  // The in-app installer flow only handles the Windows NSIS setup. On Linux the release page
  // is offered instead (download_url stays None), so a .exe is never fetched there.
  let assets_for_installer = if cfg!(windows) { val.get("assets").and_then(|a| a.as_array()) } else { None };
  if let Some(assets) = assets_for_installer {
    fn asset_name_of<'a>(a: &'a Value) -> &'a str {
      a.get("name").and_then(|v| v.as_str()).unwrap_or("")
    }
    let pick = assets
      .iter()
      .filter(|a| {
        let n = asset_name_of(a).to_lowercase();
        n.ends_with(".exe") && (n.contains("windows") || n.contains("setup"))
      })
      .min_by_key(|a| update_asset_rank(asset_name_of(a)))
      .or_else(|| {
        assets
          .iter()
          .filter(|a| asset_name_of(a).to_lowercase().ends_with(".exe"))
          .min_by_key(|a| update_asset_rank(asset_name_of(a)))
      });
    if let Some(a) = pick {
      dl_url = a.get("browser_download_url").and_then(|v| v.as_str()).map(String::from);
      asset_name = a.get("name").and_then(|v| v.as_str()).map(String::from);
      asset_size = a.get("size").and_then(|v| v.as_i64());
      asset_sha256 = a
        .get("digest")
        .and_then(|v| v.as_str())
        .and_then(parse_github_sha256_digest);
    }
  }

  st.latest_version = if latest.is_empty() { None } else { Some(latest.clone()) };
  st.has_update = has_update;
  st.release_title = val.get("name").and_then(|v| v.as_str()).map(String::from);
  st.release_notes = val.get("body").and_then(|v| v.as_str()).map(String::from);
  st.release_url = val.get("html_url").and_then(|v| v.as_str()).map(String::from);
  st.download_url = dl_url;
  st.asset_name = asset_name;
  st.asset_size = asset_size;
  st.asset_sha256 = asset_sha256;
  st.published_at = val.get("published_at").and_then(|v| v.as_str()).map(String::from);
  st.status = if has_update {
    "available".into()
  } else {
    "up_to_date".into()
  };
  st.message = Some(if has_update {
    format!("New version v{latest} found")
  } else {
    format!("You are already on the latest version v{current_version}")
  });
  st
}

fn parse_github_sha256_digest(raw: &str) -> Option<String> {
  let trimmed = raw.trim().to_ascii_lowercase();
  let hex = trimmed.strip_prefix("sha256:").unwrap_or(&trimmed);
  if hex.len() == 64 && hex.chars().all(|c| c.is_ascii_hexdigit()) {
    Some(hex.to_string())
  } else {
    None
  }
}

fn is_trusted_release_url(raw: &str) -> bool {
  let Ok(u) = url::Url::parse(raw) else { return false };
  if u.scheme() != "https" {
    return false;
  }
  match u.host_str() {
    Some("github.com") => {
      u.path().starts_with("/shantoaitools/muse-manager/releases/download/")
        || u.path() == "/shantoaitools/muse-manager/releases/latest"
        || u.path().starts_with("/shantoaitools/muse-manager/releases/tag/")
    }
    Some("objects.githubusercontent.com" | "release-assets.githubusercontent.com") => true,
    _ => false,
  }
}

async fn fetch_expected_sha256(download_url: &str, sys_proxy: Option<&str>) -> Result<String, String> {
  let sha_url = format!("{download_url}.sha256");
  let client = build_updater_client(20, false, sys_proxy)
    .or_else(|_| build_updater_client(20, true, None))
    .map_err(|e| format!("Failed to initialize the verification client: {e}"))?;
  let resp = client
    .get(&sha_url)
    .send()
    .await
    .map_err(|e| format!("Could not fetch the official SHA-256 checksum file: {e}"))?;
  if !resp.status().is_success() {
    return Err(format!(
      "This release is missing the official .sha256 checksum file (HTTP {}). Automatic installation was aborted for safety; please verify and download manually from GitHub",
      resp.status().as_u16()
    ));
  }
  let body = resp
    .text()
    .await
    .map_err(|e| format!("Failed to read the .sha256 checksum file: {e}"))?;
  let first = body
    .split_whitespace()
    .next()
    .unwrap_or("")
    .trim()
    .to_ascii_lowercase();
  if first.len() != 64 || !first.chars().all(|c| c.is_ascii_hexdigit()) {
    return Err("The official .sha256 checksum file has an invalid format; automatic installation was aborted".into());
  }
  Ok(first)
}

pub async fn download_and_launch_windows_installer<F>(
  download_url: &str,
  expected_size: Option<i64>,
  expected_sha256_hint: Option<&str>,
  mut on_progress: F,
) -> Result<PathBuf, String>
where
  F: FnMut(f64, String),
{
  if !is_trusted_release_url(download_url) {
    return Err("The update download URL is not a trusted official GitHub domain and was blocked".into());
  }
  let out_path = std::env::temp_dir().join(format!("Muse-Manager-Update-{}.exe", now_ms()));
  let mut last_err = String::from("Failed to download the update package");
  let mut downloaded_ok = false;
  let mut actual_sha256 = String::new();

  let sys_proxy = detect_system_proxy();
  let expected_sha256 = match expected_sha256_hint.and_then(parse_github_sha256_digest) {
    Some(valid) => valid,
    None => {
      on_progress(0.02, "Fetching the official SHA-256 checksum…".into());
      fetch_expected_sha256(download_url, sys_proxy.as_deref()).await?
    }
  };

  for attempt in 1..=3 {
    if attempt > 1 {
      on_progress(0.05, format!("Network hiccup; retrying the download (attempt {attempt})…"));
      tokio::time::sleep(Duration::from_millis(900)).await;
    }
    let _ = std::fs::remove_file(&out_path);
    // Attempt 1: system proxy + HTTP/2; Attempt 2: system proxy + HTTP/1.1; Attempt 3: direct fallback if proxy failed
    let use_proxy = if attempt <= 2 { sys_proxy.as_deref() } else { None };
    let http1_only = attempt >= 2;
    let client = match build_updater_client(300, http1_only, use_proxy) {
      Ok(c) => c,
      Err(e) => {
        last_err = e.to_string();
        continue;
      }
    };
    let via_proxy = use_proxy.is_some();
    let resp = match client.get(download_url).send().await {
      Ok(r) => r,
      Err(e) => {
        last_err = format!("Failed to download the update package: {e}");
        continue;
      }
    };
    if !resp.status().is_success() {
      last_err = format!("Download returned HTTP {}", resp.status().as_u16());
      continue;
    }
    let total = resp
      .content_length()
      .map(|v| v as i64)
      .or(expected_size)
      .unwrap_or(0);
    let mut file = match File::create(&out_path) {
      Ok(f) => f,
      Err(e) => return Err(format!("Failed to create the temporary installer file: {e}")),
    };
    let mut downloaded: i64 = 0;
    let mut hasher = Sha256::new();
    let mut stream = resp.bytes_stream();
    let mut stream_err: Option<String> = None;
    while let Some(chunk) = stream.next().await {
      match chunk {
        Ok(bytes) => {
          if let Err(e) = file.write_all(&bytes) {
            stream_err = Some(e.to_string());
            break;
          }
          hasher.update(&bytes);
          downloaded += bytes.len() as i64;
          let prog = if total > 0 {
            (downloaded as f64 / total as f64).clamp(0.05, 0.96)
          } else {
            0.5
          };
          let mb = (downloaded as f64) / (1024.0 * 1024.0);
          let label = if via_proxy {
            format!("Downloading the Windows installer via the system proxy ({mb:.1} MB)…")
          } else {
            format!("Downloading the Windows installer ({mb:.1} MB)…")
          };
          on_progress(prog, label);
        }
        Err(e) => {
          stream_err = Some(format!("Download interrupted: {e}"));
          break;
        }
      }
    }
    let _ = file.flush();
    if let Some(e) = stream_err {
      last_err = e;
      continue;
    }
    if downloaded >= 100_000 {
      let digest = hasher.finalize();
      actual_sha256 = digest.iter().map(|b| format!("{b:02x}")).collect::<String>();
      if actual_sha256 == expected_sha256 {
        downloaded_ok = true;
        break;
      }
      last_err = format!(
        "Installer SHA-256 verification failed (expected {}…, got {}…); the file may have been tampered with or corrupted during download",
        &expected_sha256[..12],
        &actual_sha256[..12]
      );
      continue;
    }
    last_err = format!("Downloaded file is incomplete (only {downloaded} bytes)");
  }

  if !downloaded_ok {
    let _ = std::fs::remove_file(&out_path);
    return Err(last_err);
  }
  on_progress(0.99, format!("SHA-256 verified ({}…); silently upgrading in place…", &actual_sha256[..10]));
  // /P = Tauri NSIS passive mode (progress bar only, no Next/Finish clicks);
  // /R = automatically relaunch Muse Manager after upgrade completes.
  Command::new(&out_path)
    .arg("/P")
    .arg("/R")
    .spawn()
    .map_err(|e| format!("Could not launch the installer: {e}"))?;
  Ok(out_path)
}

#[cfg(test)]
mod tests {
  use super::*;
  use std::cmp::Ordering;

  #[test]
  fn custom_revision_sorts_after_plain_core() {
    assert_eq!(compare_semver("1.9.9-custom.1", "1.9.9"), Ordering::Greater);
    assert_eq!(compare_semver("1.9.9", "1.9.9-custom.1"), Ordering::Less);
    assert_eq!(compare_semver("v1.9.9-custom.2", "1.9.9-custom.1"), Ordering::Greater);
    assert_eq!(compare_semver("1.9.9-custom.1", "1.9.9-custom.1"), Ordering::Equal);
    assert_eq!(compare_semver("1.9.10-custom.1", "1.9.9-custom.9"), Ordering::Greater);
    assert_eq!(compare_semver("1.10.0", "1.9.9-custom.9"), Ordering::Greater);
    assert_eq!(compare_semver("1.9.9", "1.9.9"), Ordering::Equal);
    // New style <core>.<n>, and old installs get offered it
    assert_eq!(compare_semver("1.9.11.1", "1.9.11"), Ordering::Greater);
    assert_eq!(compare_semver("1.9.11.2", "1.9.11.1"), Ordering::Greater);
    assert_eq!(compare_semver("1.9.12.1", "1.9.11.2"), Ordering::Greater);
    assert_eq!(compare_semver("1.9.11.1", "1.9.9-custom.8"), Ordering::Greater);
  }

  #[test]
  fn fallback_tag_and_asset_from_latest_redirect() {
    assert_eq!(
      parse_tag_from_release_url(
        "https://github.com/shantoaitools/muse-manager/releases/tag/v1.9.13.2"
      )
      .as_deref(),
      Some("v1.9.13.2")
    );
    assert_eq!(
      parse_tag_from_release_url("https://github.com/shantoaitools/muse-manager/releases/latest"),
      None
    );
    assert_eq!(
      parse_tag_from_release_url("https://github.com/other/repo/releases/tag/v1.0.0"),
      None
    );
    let (name, url) = fallback_windows_asset("1.9.13.2");
    assert_eq!(name, "Muse-Manager-1.9.13.2-Windows-x64-setup.exe");
    assert!(is_trusted_release_url(&url));
    assert!(update_check_error_message(Some(403), true).contains("rate-limited"));
  }

  #[test]
  fn asset_rank_prefers_manager_then_switcher() {
    assert!(update_asset_rank("Muse-Manager-1.9.9-custom.1-Windows-x64-setup.exe")
      < update_asset_rank("Muse-Switcher-1.9.9-Windows-x64-setup.exe"));
    assert!(update_asset_rank("Muse-Switcher-1.9.9-Windows-x64-setup.exe")
      < update_asset_rank("other-setup.exe"));
  }

  #[test]
  fn trusted_urls_are_scoped_to_our_repo() {
    assert!(is_trusted_updater_hop(
      "https://api.github.com/repos/shantoaitools/muse-manager/releases/latest"
    ));
    assert!(is_trusted_release_url(
      "https://github.com/shantoaitools/muse-manager/releases/download/v1.9.9-custom.1/Muse-Switcher-1.9.9-custom.1-Windows-x64-setup.exe"
    ));
    assert!(!is_trusted_release_url(
      "https://github.com/lucaisgrowing/muse-switcher/releases/download/v1.9.9/Muse-Switcher-1.9.9-Windows-x64-setup.exe"
    ));
    assert!(!is_trusted_updater_hop(
      "https://api.github.com/repos/lucaisgrowing/muse-switcher/releases/latest"
    ));
    assert!(is_trusted_updater_hop(GITHUB_LATEST_RELEASE_PAGE));
    assert!(is_trusted_updater_hop(
      "https://github.com/shantoaitools/muse-manager/releases/tag/v1.9.13.2"
    ));
    assert!(!is_trusted_updater_hop(
      "https://github.com/lucaisgrowing/muse-switcher/releases/tag/v1.9.13"
    ));
  }
}
