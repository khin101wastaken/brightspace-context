use serde::{Deserialize, Serialize};
use std::{
    fs::{self, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};

pub const SETUP_URL: &str = "https://brightspace-context.khin101.chatgpt.site/setup/";
pub const MAX_BODY_BYTES: usize = 262_144;
pub const MAX_WORKSPACE_BYTES: usize = 8 * 1024 * 1024;
pub const MAX_PREVIEW_BYTES: usize = 4 * 1024 * 1024;
pub const STARTUP_WAIT_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(10);
const MAX_BG_BYTES: usize = 256;
const BG_FILE: &str = "background.json";
static TMP_COUNTER: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone, Copy, Default)]
struct ReadyState {
    port: u16,
    exited: bool,
}

pub struct ReadySignal {
    state: std::sync::Mutex<ReadyState>,
    changed: std::sync::Condvar,
}

impl Default for ReadySignal {
    fn default() -> Self {
        Self {
            state: std::sync::Mutex::new(ReadyState::default()),
            changed: std::sync::Condvar::new(),
        }
    }
}

impl ReadySignal {
    pub fn set_port(&self, port: u16) {
        if port < 1024 {
            return;
        }
        if let Ok(mut guard) = self.state.lock() {
            if !guard.exited {
                guard.port = port;
                self.changed.notify_all();
            }
        }
    }

    pub fn mark_exited(&self) {
        if let Ok(mut guard) = self.state.lock() {
            guard.exited = true;
            self.changed.notify_all();
        }
    }

    pub fn wait_port(&self, timeout: std::time::Duration) -> Result<u16, &'static str> {
        let deadline = std::time::Instant::now() + timeout;
        let mut guard = self.state.lock().map_err(|_| "unavailable")?;
        loop {
            if guard.exited {
                return Err("unavailable");
            }
            if guard.port >= 1024 {
                return Ok(guard.port);
            }
            let Some(remaining) = deadline.checked_duration_since(std::time::Instant::now()) else {
                return Err("unavailable");
            };
            if remaining.is_zero() {
                return Err("unavailable");
            }
            let (next, _) = self
                .changed
                .wait_timeout(guard, remaining)
                .map_err(|_| "unavailable")?;
            guard = next;
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AppMode {
    Fixture,
    Isolated,
    Production,
}

impl AppMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Fixture => "fixture",
            Self::Isolated => "isolated",
            Self::Production => "production",
        }
    }
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AnalyticsState {
    pub configured: bool,
    pub enabled: bool,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SyncSemester {
    pub semester_id: String,
    pub title: String,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SyncScheduleState {
    pub owner: String,
    pub handed_over: bool,
    pub semester_id: Option<String>,
    pub enabled_at: Option<f64>,
    pub last_attempt_at: Option<f64>,
    pub unsupported: bool,
    #[serde(default)]
    pub semesters: Vec<SyncSemester>,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ControlsState {
    pub analytics: Option<AnalyticsState>,
    pub allow_temporary_exports: Option<bool>,
    pub sync_schedule: Option<SyncScheduleState>,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UpdateCheckResult {
    pub status: String,
    pub current_version: Option<String>,
    pub latest_version: Option<String>,
    pub update_available: bool,
    pub message: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CompanionEvent {
    Address(u16),
    BrowserPaired(bool),
    PairingCode,
    DesktopUpdate(Option<String>),
    ShowInvitation,
}

pub fn format_startup_command(exe_path: &str) -> Result<String, ()> {
    if exe_path.is_empty()
        || exe_path.trim().is_empty()
        || exe_path.contains('"')
        || exe_path.chars().any(char::is_control)
    {
        return Err(());
    }
    Ok(format!("\"{exe_path}\" --background"))
}

pub fn startup_command_matches(existing: Option<&str>, expected: &str) -> bool {
    existing.is_some_and(|value| value.to_lowercase() == expected.to_lowercase())
}

pub fn format_hex_token(bytes: &[u8; 32]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(64);
    for &b in bytes {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    out
}

pub fn production_preferences_dir(home_dir: &Path) -> PathBuf {
    home_dir.join("BrightspaceContext").join("desktop")
}

pub fn resolve_companion_layout(exe_dir: &Path) -> Result<(PathBuf, PathBuf), &'static str> {
    let node = exe_dir.join("runtime").join("node.exe");
    let script = exe_dir.join("app").join("companion").join("start.js");
    let node_ok = fs::metadata(&node).is_ok_and(|m| m.is_file());
    let script_ok = fs::metadata(&script).is_ok_and(|m| m.is_file());
    if !node_ok || !script_ok {
        return Err("missing_runtime");
    }
    Ok((node, script))
}

pub fn parse_background_json(data: &[u8]) -> Result<(u8, bool), ()> {
    if data.len() > MAX_BG_BYTES || data.starts_with(&[0xEF, 0xBB, 0xBF]) {
        return Err(());
    }
    let text = std::str::from_utf8(data).map_err(|_| ())?;
    let value: serde_json::Value = serde_json::from_str(text).map_err(|_| ())?;
    let obj = value.as_object().ok_or(())?;
    if obj.len() != 2 {
        return Err(());
    }
    let (version, field) = match obj.get("version").and_then(serde_json::Value::as_u64) {
        Some(0) => (0u8, "keepRunning"),
        Some(1) => (1u8, "background"),
        _ => return Err(()),
    };
    // Reject float spellings like 1.0 that match as_u64? serde_json returns None for 1.0.
    // The two allowed keys and scalar values cannot contain colons; catch duplicates.
    if text.split(':').count() != 3 {
        return Err(());
    }
    let enabled = obj.get(field).and_then(serde_json::Value::as_bool).ok_or(())?;
    Ok((version, enabled))
}

fn read_existing_background(target: &Path) -> Result<Option<(u8, bool)>, ()> {
    let meta = match fs::symlink_metadata(target) {
        Ok(m) => m,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err(()),
    };
    if meta.file_type().is_symlink() || !meta.is_file() || meta.len() > MAX_BG_BYTES as u64 {
        return Err(());
    }
    let bytes = fs::read(target).map_err(|_| ())?;
    parse_background_json(&bytes).map(Some)
}

fn write_atomic_background(dir: &Path, target: &Path, enabled: bool) -> Result<(), ()> {
    fs::create_dir_all(dir).map_err(|_| ())?;
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_nanos());
    let seq = TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let temp = dir.join(format!(".background.{}.{nanos}.{seq}.tmp", std::process::id()));
    let payload = format!(r#"{{"version":1,"background":{enabled}}}"#);
    let mut created = false;
    let res = (|| {
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temp)
            .map_err(|_| ())?;
        created = true;
        file.write_all(payload.as_bytes()).map_err(|_| ())?;
        file.sync_all().map_err(|_| ())?;
        drop(file);
        fs::rename(&temp, target).map_err(|_| ())
    })();
    if res.is_err() && created {
        let _ = fs::remove_file(&temp);
    }
    res
}

pub fn load_background_file(dir: &Path) -> Result<bool, ()> {
    let target = dir.join(BG_FILE);
    let Some((version, enabled)) = read_existing_background(&target)? else {
        return Ok(false);
    };
    if version == 0 {
        write_atomic_background(dir, &target, enabled)?;
    }
    Ok(enabled)
}

pub fn save_background_file(dir: &Path, enabled: bool) -> Result<(), ()> {
    let target = dir.join(BG_FILE);
    let _ = read_existing_background(&target)?;
    write_atomic_background(dir, &target, enabled)
}

pub fn is_valid_version(version: &str, max_digits: usize) -> bool {
    let parts: Vec<&str> = version.split('.').collect();
    (3..=4).contains(&parts.len())
        && parts
            .iter()
            .all(|p| !p.is_empty() && p.len() <= max_digits && p.bytes().all(|b| b.is_ascii_digit()))
}

pub fn is_valid_pairing_code(code: &str) -> bool {
    code.len() == 10 && code.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

pub fn parse_companion_line(line: &str) -> Option<CompanionEvent> {
    let line = line.trim_end_matches(['\r', '\n']);
    if line == "Show usage invitation" {
        return Some(CompanionEvent::ShowInvitation);
    }
    if line == "Browser paired: yes" {
        return Some(CompanionEvent::BrowserPaired(true));
    }
    if line == "Browser paired: no" {
        return Some(CompanionEvent::BrowserPaired(false));
    }
    if let Some(port_str) = line.strip_prefix("Address: http://127.0.0.1:") {
        if !port_str.is_empty() && port_str.bytes().all(|b| b.is_ascii_digit()) {
            let port: u16 = port_str.parse().ok()?;
            if port >= 1024 {
                return Some(CompanionEvent::Address(port));
            }
        }
        return None;
    }
    if let Some(code) = line.strip_prefix("Pairing code: ") {
        if is_valid_pairing_code(code) {
            return Some(CompanionEvent::PairingCode);
        }
        return None;
    }
    if let Some(update) = line.strip_prefix("Desktop update: ") {
        if update == "none" {
            return Some(CompanionEvent::DesktopUpdate(None));
        }
        if is_valid_version(update, 9) {
            return Some(CompanionEvent::DesktopUpdate(Some(update.to_string())));
        }
    }
    None
}

pub fn build_management_request(
    method: &str,
    path: &str,
    port: u16,
    token: &str,
    body: Option<&str>,
) -> Result<Vec<u8>, &'static str> {
    if !matches!(method, "GET" | "POST")
        || !path.starts_with("/manage/api/")
        || path.bytes().any(|b| b <= 0x20 || b == 0x7f)
        || port < 1024
        || token.len() != 64
        || !token.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
    {
        return Err("invalid");
    }
    let payload = body.unwrap_or("");
    let mut out = format!(
        "{method} {path} HTTP/1.0\r\nHost: 127.0.0.1:{port}\r\nOrigin: http://127.0.0.1:{port}\r\nAuthorization: Bearer {token}\r\nConnection: close\r\n"
    );
    if body.is_some() {
        out.push_str(&format!(
            "Content-Type: application/json\r\nContent-Length: {}\r\n",
            payload.len()
        ));
    }
    out.push_str("\r\n");
    out.push_str(payload);
    Ok(out.into_bytes())
}

#[cfg(test)]
pub fn parse_http_json_response(raw: &[u8]) -> Result<(u16, Vec<u8>), &'static str> {
    parse_http_json_response_with_limit(raw, MAX_BODY_BYTES, false)
}

pub fn parse_http_json_response_with_limit(
    raw: &[u8],
    max_body_bytes: usize,
    allow_error_status: bool,
) -> Result<(u16, Vec<u8>), &'static str> {
    let split = raw
        .windows(4)
        .position(|w| w == b"\r\n\r\n")
        .ok_or("invalid")?;
    let header_bytes = &raw[..split];
    let body = &raw[split + 4..];
    if body.len() > max_body_bytes {
        return Err("invalid");
    }
    let header_text = std::str::from_utf8(header_bytes).map_err(|_| "invalid")?;
    let mut lines = header_text.split("\r\n");
    let status_line = lines.next().ok_or("invalid")?;
    let mut status_parts = status_line.split_whitespace();
    let version = status_parts.next().ok_or("invalid")?;
    if !matches!(version, "HTTP/1.0" | "HTTP/1.1") {
        return Err("invalid");
    }
    let code_str = status_parts.next().ok_or("invalid")?;
    if code_str.len() != 3 || !code_str.bytes().all(|b| b.is_ascii_digit()) {
        return Err("invalid");
    }
    let status: u16 = code_str.parse().map_err(|_| "invalid")?;
    let mut content_type_ok = false;
    let mut content_length: Option<usize> = None;
    for line in lines {
        let (name, val) = line.split_once(':').ok_or("invalid")?;
        let name = name.trim();
        let val = val.trim();
        if name.eq_ignore_ascii_case("transfer-encoding") {
            return Err("invalid");
        }
        if name.eq_ignore_ascii_case("content-type") {
            let lowered = val.to_ascii_lowercase();
            content_type_ok = lowered == "application/json"
                || lowered == "application/json; charset=utf-8"
                || lowered == "application/json;charset=utf-8"
                || lowered == r#"application/json; charset="utf-8""#
                || lowered == r#"application/json;charset="utf-8""#;
        }
        if name.eq_ignore_ascii_case("content-length") {
            if !val.bytes().all(|b| b.is_ascii_digit()) {
                return Err("invalid");
            }
            let len: usize = val.parse().map_err(|_| "invalid")?;
            if len > max_body_bytes {
                return Err("invalid");
            }
            content_length = Some(len);
        }
    }
    if matches!(status, 401 | 403) {
        return Err("unauthorized");
    }
    if status != 200 && !allow_error_status {
        return Err("unavailable");
    }
    if !content_type_ok {
        return Err("invalid");
    }
    if let Some(len) = content_length {
        if body.len() != len {
            return Err("invalid");
        }
    }
    Ok((status, body.to_vec()))
}

pub fn is_valid_hex64(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

pub fn is_valid_uuid(value: &str) -> bool {
    if value.len() != 36 {
        return false;
    }
    for (idx, b) in value.bytes().enumerate() {
        if matches!(idx, 8 | 13 | 18 | 23) {
            if b != b'-' {
                return false;
            }
        } else if !matches!(b, b'0'..=b'9' | b'a'..=b'f') {
            return false;
        }
    }
    true
}

pub fn is_valid_document_key(value: &str) -> bool {
    value
        .strip_prefix("document:")
        .is_some_and(is_valid_semester_id)
}

pub fn extract_error_message(body: &[u8], fallback: &str) -> String {
    if let Ok(val) = serde_json::from_slice::<serde_json::Value>(body) {
        if let Some(msg) = val.as_object().and_then(|o| o.get("error")).and_then(serde_json::Value::as_str) {
            let cleaned: String = clean_message(msg).chars().take(240).collect();
            if !cleaned.is_empty() {
                return cleaned;
            }
        }
    }
    fallback.to_string()
}

pub fn validate_workspace_snapshot(body: &[u8]) -> Result<serde_json::Value, &'static str> {
    let val: serde_json::Value = serde_json::from_slice(body).map_err(|_| "invalid")?;
    let obj = val.as_object().ok_or("invalid")?;
    if obj.get("provider").and_then(serde_json::Value::as_str) != Some("nyu") {
        return Err("invalid");
    }
    let state = obj.get("connectionState").and_then(serde_json::Value::as_str).ok_or("invalid")?;
    let connected = obj.get("connected").and_then(serde_json::Value::as_bool).ok_or("invalid")?;
    let matches = (state == "connected" && connected)
        || (matches!(state, "disconnected" | "unpaired") && !connected);
    if !matches {
        return Err("invalid");
    }
    for forbidden in ["pairingCode", "managementToken", "token", "credential", "storageKey"] {
        if obj.contains_key(forbidden) {
            return Err("invalid");
        }
    }
    let semesters = obj.get("semesters").and_then(serde_json::Value::as_array).ok_or("invalid")?;
    let cached = obj.get("cachedDocuments").and_then(serde_json::Value::as_array).ok_or("invalid")?;
    let requests = obj.get("requests").and_then(serde_json::Value::as_array).ok_or("invalid")?;
    if semesters.len() > 200 || cached.len() > 5000 || requests.len() > 100 {
        return Err("invalid");
    }
    Ok(val)
}

pub fn validate_workspace_preview(body: &[u8]) -> Result<serde_json::Value, &'static str> {
    let val: serde_json::Value = serde_json::from_slice(body).map_err(|_| "invalid")?;
    let obj = val.as_object().ok_or("invalid")?;
    if obj.get("temporaryFileCreated").and_then(serde_json::Value::as_bool) != Some(false) {
        return Err("invalid");
    }
    match obj.get("kind").and_then(serde_json::Value::as_str) {
        Some("image") => {
            let mime = obj.get("mimeType").and_then(serde_json::Value::as_str);
            let data_url = obj.get("dataUrl").and_then(serde_json::Value::as_str);
            let width = obj.get("width").and_then(serde_json::Value::as_u64).unwrap_or(0);
            let height = obj.get("height").and_then(serde_json::Value::as_u64).unwrap_or(0);
            if mime != Some("image/png")
                || !data_url.is_some_and(|u| u.starts_with("data:image/png;base64,"))
                || width == 0
                || height == 0
            {
                return Err("invalid");
            }
            Ok(val)
        }
        Some("text") => {
            if !obj.get("text").is_some_and(serde_json::Value::is_string)
                || !obj.get("hasMore").is_some_and(serde_json::Value::is_boolean)
            {
                return Err("invalid");
            }
            Ok(val)
        }
        _ => Err("invalid"),
    }
}

pub fn build_workspace_request_body(
    action: &str,
    course_id: Option<&str>,
    key: Option<&str>,
) -> Result<String, &'static str> {
    match action {
        "retry-login" => {
            if course_id.is_some() || key.is_some() {
                return Err("invalid");
            }
            Ok(r#"{"action":"retry-login"}"#.to_string())
        }
        "request" | "retry" => {
            let cid = course_id.filter(|s| is_valid_semester_id(s)).ok_or("invalid")?;
            let dkey = key.filter(|s| is_valid_document_key(s)).ok_or("invalid")?;
            Ok(format!(r#"{{"action":"{action}","courseId":"{cid}","key":"{dkey}"}}"#))
        }
        _ => Err("invalid"),
    }
}

pub fn build_workspace_preview_body(
    id: &str,
    mode: &str,
    page: Option<u32>,
    offset: Option<u32>,
    limit: Option<u32>,
    sha256: Option<&str>,
) -> Result<String, &'static str> {
    if !is_valid_hex64(id) || !matches!(mode, "image" | "text") {
        return Err("invalid");
    }
    if let Some(sha) = sha256 {
        if !is_valid_hex64(sha) {
            return Err("invalid");
        }
    }
    let mut obj = serde_json::Map::new();
    obj.insert("id".into(), serde_json::Value::String(id.into()));
    obj.insert("mode".into(), serde_json::Value::String(mode.into()));
    if let Some(sha) = sha256 {
        obj.insert("sha256".into(), serde_json::Value::String(sha.into()));
    }
    if mode == "image" {
        if offset.is_some() || limit.is_some() {
            return Err("invalid");
        }
        let p = page.unwrap_or(1);
        if !(1..=500).contains(&p) {
            return Err("invalid");
        }
        obj.insert("page".into(), serde_json::Value::Number(p.into()));
    } else {
        if page.is_some() {
            return Err("invalid");
        }
        if let Some(o) = offset {
            if o > 10_000_000 {
                return Err("invalid");
            }
            obj.insert("offset".into(), serde_json::Value::Number(o.into()));
        }
        if let Some(l) = limit {
            if !(1..=12_000).contains(&l) {
                return Err("invalid");
            }
            obj.insert("limit".into(), serde_json::Value::Number(l.into()));
        }
    }
    serde_json::to_string(&serde_json::Value::Object(obj)).map_err(|_| "invalid")
}

fn clean_message(text: &str) -> String {
    text.chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect::<String>()
        .trim()
        .chars()
        .take(300)
        .collect()
}

fn parse_analytics_obj(value: &serde_json::Value) -> Option<AnalyticsState> {
    let obj = value.as_object()?;
    Some(AnalyticsState {
        configured: obj.get("configured")?.as_bool()?,
        enabled: obj.get("enabled")?.as_bool()?,
    })
}

pub fn parse_health_json(body: &[u8]) -> Result<(String, String), &'static str> {
    let val: serde_json::Value = serde_json::from_slice(body).map_err(|_| "invalid")?;
    let obj = val.as_object().ok_or("invalid")?;
    let version = obj.get("version").and_then(serde_json::Value::as_str).ok_or("invalid")?;
    let state = obj
        .get("connectionState")
        .and_then(serde_json::Value::as_str)
        .ok_or("invalid")?;
    let connected = obj.get("connected").and_then(serde_json::Value::as_bool).ok_or("invalid")?;
    let matches = (state == "connected" && connected)
        || (matches!(state, "disconnected" | "unpaired") && !connected);
    if !matches || !is_valid_version(version, 5) {
        return Err("invalid");
    }
    Ok((version.to_string(), state.to_string()))
}

pub fn parse_pairing_code_from_status(body: &[u8]) -> Result<String, &'static str> {
    let val: serde_json::Value = serde_json::from_slice(body).map_err(|_| "invalid")?;
    let obj = val.as_object().ok_or("invalid")?;
    let code = obj
        .get("pairingCode")
        .and_then(serde_json::Value::as_str)
        .ok_or("invalid")?;
    if !is_valid_pairing_code(code) {
        return Err("invalid");
    }
    Ok(code.to_string())
}

pub fn parse_codex_state_json(body: &[u8], allow_added: bool) -> Result<&'static str, &'static str> {
    let val: serde_json::Value = serde_json::from_slice(body).map_err(|_| "invalid")?;
    let obj = val.as_object().ok_or("invalid")?;
    if obj.len() != 1 {
        return Err("invalid");
    }
    let state = obj
        .get("state")
        .and_then(serde_json::Value::as_str)
        .ok_or("invalid")?;
    if allow_added {
        match state {
            "added" => Ok("added"),
            "configured" => Ok("configured"),
            "existing" => Ok("conflict"),
            _ => Err("invalid"),
        }
    } else {
        match state {
            "missing" => Ok("missing"),
            "configured" => Ok("configured"),
            "conflict" => Ok("conflict"),
            _ => Err("invalid"),
        }
    }
}

pub fn parse_retrieval_from_status(body: &[u8]) -> Result<Option<bool>, &'static str> {
    let val: serde_json::Value = serde_json::from_slice(body).map_err(|_| "invalid")?;
    let obj = val.as_object().ok_or("invalid")?;
    let state = obj.get("connectionState").and_then(serde_json::Value::as_str).ok_or("invalid")?;
    if state == "unpaired" {
        return Ok(None);
    }
    // Companion reports `automaticRetrieval` (enabled). Desktop IPC uses `paused` (!enabled).
    Ok(obj
        .get("automaticRetrieval")
        .and_then(serde_json::Value::as_bool)
        .map(|enabled| !enabled))
}

pub fn parse_retrieval_reply(body: &[u8], requested: bool) -> Result<bool, &'static str> {
    let val: serde_json::Value = serde_json::from_slice(body).map_err(|_| "invalid")?;
    let obj = val.as_object().ok_or("invalid")?;
    if obj.len() != 1 {
        return Err("invalid");
    }
    let enabled = obj.get("enabled").and_then(serde_json::Value::as_bool).ok_or("invalid")?;
    if enabled != requested {
        return Err("unavailable");
    }
    Ok(enabled)
}

fn is_valid_semester_id(value: &str) -> bool {
    !value.is_empty() && value.len() <= 64 && value.bytes().all(|b| b.is_ascii_digit())
}

fn parse_sync_schedule_obj(value: &serde_json::Value) -> Option<SyncScheduleState> {
    let obj = value.as_object()?;
    let owner = obj.get("owner")?.as_str()?;
    if !matches!(owner, "companion" | "chrome" | "unsupported") {
        return None;
    }
    let handed_over = obj.get("handedOver")?.as_bool()?;
    let unsupported = obj.get("unsupported")?.as_bool()?;
    let consistent = (owner == "companion" && handed_over && !unsupported)
        || (owner == "chrome" && !handed_over && !unsupported)
        || (owner == "unsupported" && !handed_over && unsupported);
    if !consistent {
        return None;
    }
    let semester_id = match obj.get("semesterId")? {
        serde_json::Value::Null => None,
        serde_json::Value::String(s) if is_valid_semester_id(s) => Some(s.clone()),
        _ => return None,
    };
    let enabled_at = obj
        .get("enabledAt")
        .and_then(serde_json::Value::as_f64)
        .filter(|n| n.is_finite() && *n > 0.0);
    let last_attempt_at = obj
        .get("lastAttemptAt")
        .and_then(serde_json::Value::as_f64)
        .filter(|n| n.is_finite());
    let mut semesters = Vec::new();
    if let Some(arr) = obj.get("semesters").and_then(serde_json::Value::as_array) {
        let mut seen = std::collections::HashSet::new();
        for entry in arr {
            if semesters.len() >= 200 {
                break;
            }
            let Some(item) = entry.as_object() else { continue };
            let Some(id) = item.get("semesterId").and_then(serde_json::Value::as_str) else { continue };
            let Some(raw_title) = item.get("title").and_then(serde_json::Value::as_str) else { continue };
            if !is_valid_semester_id(id) || !seen.insert(id.to_string()) {
                continue;
            }
            let title: String = clean_message(raw_title).chars().take(200).collect();
            if title.is_empty() {
                continue;
            }
            semesters.push(SyncSemester {
                semester_id: id.to_string(),
                title,
            });
        }
    }
    Some(SyncScheduleState {
        owner: owner.to_string(),
        handed_over,
        semester_id,
        enabled_at,
        last_attempt_at,
        unsupported,
        semesters,
    })
}

pub fn parse_controls_json(body: &[u8]) -> Result<ControlsState, &'static str> {
    let val: serde_json::Value = serde_json::from_slice(body).map_err(|_| "invalid")?;
    let obj = val.as_object().ok_or("invalid")?;
    let analytics = obj.get("analytics").and_then(parse_analytics_obj);
    let allow_temporary_exports = obj
        .get("allowTemporaryExports")
        .and_then(serde_json::Value::as_bool);
    let sync_schedule = obj.get("syncSchedule").and_then(parse_sync_schedule_obj);
    Ok(ControlsState {
        analytics,
        allow_temporary_exports,
        sync_schedule,
    })
}

pub fn parse_analytics_reply(body: &[u8], requested: bool) -> Result<ControlsState, &'static str> {
    let val: serde_json::Value = serde_json::from_slice(body).map_err(|_| "invalid")?;
    let analytics = val
        .as_object()
        .and_then(|o| o.get("analytics"))
        .and_then(parse_analytics_obj)
        .ok_or("invalid")?;
    if analytics.enabled != requested {
        return Err("unavailable");
    }
    Ok(ControlsState {
        analytics: Some(analytics),
        allow_temporary_exports: None,
        sync_schedule: None,
    })
}

pub fn parse_exports_reply(body: &[u8], requested: bool) -> Result<ControlsState, &'static str> {
    let val: serde_json::Value = serde_json::from_slice(body).map_err(|_| "invalid")?;
    let enabled = val
        .as_object()
        .and_then(|o| o.get("allowTemporaryExports"))
        .and_then(serde_json::Value::as_bool)
        .ok_or("invalid")?;
    if enabled != requested {
        return Err("unavailable");
    }
    Ok(ControlsState {
        analytics: None,
        allow_temporary_exports: Some(enabled),
        sync_schedule: None,
    })
}

pub fn parse_sync_schedule_reply(
    body: &[u8],
    requested: Option<&str>,
) -> Result<ControlsState, &'static str> {
    let val: serde_json::Value = serde_json::from_slice(body).map_err(|_| "invalid")?;
    let sync_schedule = val
        .as_object()
        .and_then(|o| o.get("syncSchedule"))
        .and_then(parse_sync_schedule_obj)
        .ok_or("invalid")?;
    if sync_schedule.owner != "companion"
        || !sync_schedule.handed_over
        || sync_schedule.unsupported
        || sync_schedule.semester_id.as_deref() != requested
    {
        return Err("unavailable");
    }
    Ok(ControlsState {
        analytics: None,
        allow_temporary_exports: None,
        sync_schedule: Some(sync_schedule),
    })
}

pub fn parse_update_json(body: &[u8]) -> Result<UpdateCheckResult, &'static str> {
    let val: serde_json::Value = serde_json::from_slice(body).map_err(|_| "invalid")?;
    let obj = val.as_object().ok_or("invalid")?;
    let status = obj.get("status").and_then(serde_json::Value::as_str).ok_or("invalid")?;
    if !matches!(
        status,
        "up_to_date" | "update_available" | "ahead" | "unsupported" | "timeout" | "malformed" | "oversized" | "error"
    ) {
        return Err("invalid");
    }
    let update_available = obj
        .get("updateAvailable")
        .and_then(serde_json::Value::as_bool)
        .ok_or("invalid")?;
    let opt_version = |key: &str| {
        obj.get(key)
            .and_then(serde_json::Value::as_str)
            .filter(|v| is_valid_version(v, 9))
            .map(str::to_string)
    };
    let current_version = opt_version("currentVersion");
    let latest_version = opt_version("latestVersion");
    if update_available && (status != "update_available" || latest_version.is_none()) {
        return Err("invalid");
    }
    if !update_available && status == "update_available" {
        return Err("invalid");
    }
    let message = obj
        .get("message")
        .and_then(serde_json::Value::as_str)
        .map(clean_message)
        .unwrap_or_default();
    Ok(UpdateCheckResult {
        status: status.to_string(),
        current_version,
        latest_version,
        update_available,
        message,
    })
}

#[cfg(windows)]
pub mod win32 {
    use super::*;
    use crate::legacy::current_username;
    use std::{
        ffi::c_void,
        io::{BufRead, BufReader, Read, Write},
        net::{SocketAddr, TcpStream},
        os::windows::process::CommandExt,
        process::{Child, ChildStdin, Command, Stdio},
        ptr,
        sync::{Arc, Mutex},
        thread,
        time::{Duration, Instant},
    };

    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    const ERROR_FILE_NOT_FOUND: u32 = 2;
    const ERROR_ALREADY_EXISTS: u32 = 183;
    const EVENT_MODIFY_STATE: u32 = 0x0002;
    const WAIT_OBJECT_0: u32 = 0;
    pub(super) const HKEY_CURRENT_USER: isize = 0x8000_0001u32 as i32 as isize;
    const KEY_QUERY_VALUE: u32 = 0x0001;
    const KEY_SET_VALUE: u32 = 0x0002;
    const REG_SZ: u32 = 1;
    const BCRYPT_USE_SYSTEM_PREFERRED_RNG: u32 = 0x0000_0002;
    const SW_SHOWNORMAL: i32 = 1;
    const MB_OK: u32 = 0;
    const MB_ICONERROR: u32 = 0x0000_0010;
    const MB_SETFOREGROUND: u32 = 0x0001_0000;
    const RUN_KEY: &str = "Software\\Microsoft\\Windows\\CurrentVersion\\Run";
    const RUN_NAME: &str = "BrightspaceContextCompanion";
    const DESKTOP_PREFIX: &str = "Local\\BrightspaceContext.Desktop.";

    #[link(name = "kernel32")]
    extern "system" {
        fn CreateMutexW(attrs: *const c_void, initial_owner: i32, name: *const u16) -> *mut c_void;
        fn ReleaseMutex(handle: *mut c_void) -> i32;
        fn CreateEventW(attrs: *const c_void, manual: i32, initial: i32, name: *const u16) -> *mut c_void;
        fn OpenEventW(access: u32, inherit: i32, name: *const u16) -> *mut c_void;
        fn SetEvent(handle: *mut c_void) -> i32;
        fn WaitForSingleObject(handle: *mut c_void, timeout_ms: u32) -> u32;
        fn CloseHandle(handle: *mut c_void) -> i32;
        fn GetLastError() -> u32;
    }

    #[link(name = "advapi32")]
    extern "system" {
        fn RegOpenKeyExW(hkey: isize, sub_key: *const u16, options: u32, sam: u32, result: *mut isize) -> i32;
        fn RegCreateKeyExW(
            hkey: isize,
            sub_key: *const u16,
            reserved: u32,
            class: *mut u16,
            options: u32,
            sam: u32,
            security: *const c_void,
            result: *mut isize,
            disposition: *mut u32,
        ) -> i32;
        fn RegQueryValueExW(
            hkey: isize,
            name: *const u16,
            reserved: *mut u32,
            value_type: *mut u32,
            data: *mut u8,
            data_len: *mut u32,
        ) -> i32;
        fn RegSetValueExW(
            hkey: isize,
            name: *const u16,
            reserved: u32,
            value_type: u32,
            data: *const u8,
            data_len: u32,
        ) -> i32;
        fn RegDeleteValueW(hkey: isize, name: *const u16) -> i32;
        fn RegCloseKey(hkey: isize) -> i32;
    }

    #[link(name = "bcrypt")]
    extern "system" {
        fn BCryptGenRandom(alg: *mut c_void, buf: *mut u8, len: u32, flags: u32) -> i32;
    }

    #[link(name = "shell32")]
    extern "system" {
        fn ShellExecuteW(
            hwnd: *mut c_void,
            op: *const u16,
            file: *const u16,
            params: *const u16,
            dir: *const u16,
            show: i32,
        ) -> isize;
    }

    #[link(name = "user32")]
    extern "system" {
        fn MessageBoxW(hwnd: *mut c_void, text: *const u16, caption: *const u16, kind: u32) -> i32;
    }

    fn to_wide_nul(text: &str) -> Result<Vec<u16>, ()> {
        if text.contains('\0') {
            return Err(());
        }
        Ok(text.encode_utf16().chain(std::iter::once(0)).collect())
    }

    pub fn show_error_dialog(message: &str) {
        let (Ok(title), Ok(body)) = (to_wide_nul("Brightspace Context"), to_wide_nul(message)) else {
            return;
        };
        unsafe {
            MessageBoxW(ptr::null_mut(), body.as_ptr(), title.as_ptr(), MB_OK | MB_ICONERROR | MB_SETFOREGROUND);
        }
    }

    pub fn open_setup_guide_in_browser() -> Result<(), &'static str> {
        let (Ok(op), Ok(url)) = (to_wide_nul("open"), to_wide_nul(SETUP_URL)) else {
            return Err("unavailable");
        };
        let rc = unsafe { ShellExecuteW(ptr::null_mut(), op.as_ptr(), url.as_ptr(), ptr::null(), ptr::null(), SW_SHOWNORMAL) };
        if rc > 32 { Ok(()) } else { Err("unavailable") }
    }

    fn generate_token() -> Result<String, &'static str> {
        let mut bytes = [0u8; 32];
        let status = unsafe { BCryptGenRandom(ptr::null_mut(), bytes.as_mut_ptr(), 32, BCRYPT_USE_SYSTEM_PREFERRED_RNG) };
        if status != 0 {
            return Err("rng_failed");
        }
        Ok(format_hex_token(&bytes))
    }

    pub fn desktop_instance_names() -> Result<(String, String), ()> {
        let user = current_username()?;
        if user.is_empty()
            || user.trim().is_empty()
            || user.encode_utf16().count() > 256
            || user.chars().any(|c| c == '\\' || c == '/' || c.is_control())
        {
            return Err(());
        }
        let mutex = format!("{DESKTOP_PREFIX}{user}");
        let event = format!("{mutex}.Activate");
        Ok((mutex, event))
    }

    pub struct SingleInstance {
        mutex: isize,
        event: isize,
        owns_mutex: bool,
    }

    pub struct ActivationWaiter(isize);

    impl ActivationWaiter {
        pub fn wait(&self, timeout_ms: u32) -> bool {
            unsafe { WaitForSingleObject(self.0 as *mut c_void, timeout_ms) == WAIT_OBJECT_0 }
        }
    }

    impl SingleInstance {
        pub fn waiter(&self) -> ActivationWaiter {
            ActivationWaiter(self.event)
        }
    }

    impl Drop for SingleInstance {
        fn drop(&mut self) {
            unsafe {
                if self.owns_mutex && self.mutex != 0 {
                    ReleaseMutex(self.mutex as *mut c_void);
                }
                if self.mutex != 0 {
                    CloseHandle(self.mutex as *mut c_void);
                }
                if self.event != 0 {
                    CloseHandle(self.event as *mut c_void);
                }
            }
        }
    }

    pub enum SingleInstanceOutcome {
        Primary(SingleInstance),
        ActivatedExisting,
        Failed,
    }

    pub fn acquire_single_instance(background_arg: bool) -> SingleInstanceOutcome {
        let Ok((mutex_name, event_name)) = desktop_instance_names() else {
            return SingleInstanceOutcome::Failed;
        };
        let (Ok(mutex_w), Ok(event_w)) = (to_wide_nul(&mutex_name), to_wide_nul(&event_name)) else {
            return SingleInstanceOutcome::Failed;
        };
        let mutex = unsafe { CreateMutexW(ptr::null(), 0, mutex_w.as_ptr()) };
        if mutex.is_null() {
            return SingleInstanceOutcome::Failed;
        }
        let already = unsafe { GetLastError() } == ERROR_ALREADY_EXISTS;
        if already {
            unsafe { CloseHandle(mutex) };
            if !background_arg {
                // Retry briefly in case the primary just created the mutex and has
                // not created its activation event yet.
                let mut signaled = false;
                for _ in 0..40 {
                    let evt = unsafe { OpenEventW(EVENT_MODIFY_STATE, 0, event_w.as_ptr()) };
                    if !evt.is_null() {
                        unsafe {
                            signaled = SetEvent(evt) != 0;
                            CloseHandle(evt);
                        }
                        break;
                    }
                    if unsafe { GetLastError() } != ERROR_FILE_NOT_FOUND {
                        break;
                    }
                    thread::sleep(Duration::from_millis(25));
                }
                if !signaled {
                    return SingleInstanceOutcome::Failed;
                }
            }
            return SingleInstanceOutcome::ActivatedExisting;
        }
        let event = unsafe { CreateEventW(ptr::null(), 0, 0, event_w.as_ptr()) };
        if event.is_null() {
            unsafe { CloseHandle(mutex) };
            return SingleInstanceOutcome::Failed;
        }
        SingleInstanceOutcome::Primary(SingleInstance {
            mutex: mutex as isize,
            event: event as isize,
            owns_mutex: false,
        })
    }

    fn current_startup_command() -> Result<String, &'static str> {
        let exe = std::env::current_exe().map_err(|_| "unavailable")?;
        let text = exe.to_str().ok_or("unavailable")?;
        format_startup_command(text).map_err(|_| "unavailable")
    }

    fn read_run_value() -> Result<Option<String>, &'static str> {
        let (Ok(key_w), Ok(name_w)) = (to_wide_nul(RUN_KEY), to_wide_nul(RUN_NAME)) else {
            return Err("unavailable");
        };
        let mut hkey: isize = 0;
        let rc = unsafe { RegOpenKeyExW(HKEY_CURRENT_USER, key_w.as_ptr(), 0, KEY_QUERY_VALUE, &mut hkey) };
        if rc == ERROR_FILE_NOT_FOUND as i32 {
            return Ok(None);
        }
        if rc != 0 {
            return Err("unavailable");
        }
        let res = (|| {
            let mut value_type: u32 = 0;
            let mut len: u32 = 0;
            let q1 = unsafe {
                RegQueryValueExW(hkey, name_w.as_ptr(), ptr::null_mut(), &mut value_type, ptr::null_mut(), &mut len)
            };
            if q1 == ERROR_FILE_NOT_FOUND as i32 {
                return Ok(None);
            }
            if q1 != 0 || value_type != REG_SZ || len == 0 || len > 8192 || len % 2 != 0 {
                return Err("unavailable");
            }
            let mut buf = vec![0u8; len as usize];
            let q2 = unsafe {
                RegQueryValueExW(hkey, name_w.as_ptr(), ptr::null_mut(), &mut value_type, buf.as_mut_ptr(), &mut len)
            };
            if q2 != 0 || value_type != REG_SZ || len as usize > buf.len() || len % 2 != 0 {
                return Err("unavailable");
            }
            let mut units: Vec<u16> = buf[..len as usize]
                .chunks_exact(2)
                .map(|c| u16::from_le_bytes([c[0], c[1]]))
                .collect();
            while units.last() == Some(&0) {
                units.pop();
            }
            String::from_utf16(&units).map(Some).map_err(|_| "unavailable")
        })();
        unsafe { RegCloseKey(hkey) };
        res
    }

    pub fn startup_enabled() -> Result<bool, &'static str> {
        let expected = current_startup_command()?;
        let existing = read_run_value()?;
        Ok(startup_command_matches(existing.as_deref(), &expected))
    }

    pub fn set_startup_enabled(enabled: bool) -> Result<(), &'static str> {
        let expected = current_startup_command()?;
        let (Ok(key_w), Ok(name_w)) = (to_wide_nul(RUN_KEY), to_wide_nul(RUN_NAME)) else {
            return Err("unavailable");
        };
        if !enabled {
            let existing = read_run_value()?;
            if existing.is_none() || !startup_command_matches(existing.as_deref(), &expected) {
                return Ok(());
            }
            let mut hkey: isize = 0;
            let rc = unsafe { RegOpenKeyExW(HKEY_CURRENT_USER, key_w.as_ptr(), 0, KEY_SET_VALUE, &mut hkey) };
            if rc == ERROR_FILE_NOT_FOUND as i32 {
                return Ok(());
            }
            if rc != 0 {
                return Err("unavailable");
            }
            let del = unsafe { RegDeleteValueW(hkey, name_w.as_ptr()) };
            unsafe { RegCloseKey(hkey) };
            return if del == 0 || del == ERROR_FILE_NOT_FOUND as i32 { Ok(()) } else { Err("unavailable") };
        }
        let value_w = to_wide_nul(&expected).map_err(|_| "unavailable")?;
        let bytes: Vec<u8> = value_w.iter().flat_map(|u| u.to_le_bytes()).collect();
        let mut hkey: isize = 0;
        let mut disp: u32 = 0;
        let rc = unsafe {
            RegCreateKeyExW(
                HKEY_CURRENT_USER,
                key_w.as_ptr(),
                0,
                ptr::null_mut(),
                0,
                KEY_SET_VALUE,
                ptr::null(),
                &mut hkey,
                &mut disp,
            )
        };
        if rc != 0 {
            return Err("unavailable");
        }
        let set = unsafe { RegSetValueExW(hkey, name_w.as_ptr(), 0, REG_SZ, bytes.as_ptr(), bytes.len() as u32) };
        unsafe { RegCloseKey(hkey) };
        if set == 0 { Ok(()) } else { Err("unavailable") }
    }

    pub fn default_prefs_dir() -> Result<PathBuf, &'static str> {
        let home = std::env::var_os("USERPROFILE").ok_or("unavailable")?;
        let path = PathBuf::from(home);
        if !path.is_absolute() {
            return Err("unavailable");
        }
        Ok(production_preferences_dir(&path))
    }

    pub struct CompanionOwner {
        token: String,
        ready: Arc<ReadySignal>,
        child: Mutex<Option<Child>>,
        stdin: Mutex<Option<ChildStdin>>,
        pub prefs_dir: PathBuf,
    }

    impl CompanionOwner {
        pub fn start(exe_dir: &Path, prefs_dir: PathBuf) -> Result<Self, &'static str> {
            let (node, script) = resolve_companion_layout(exe_dir)?;
            let token = generate_token()?;
            let mut cmd = Command::new(&node);
            cmd.arg(&script)
                .arg("--tray")
                .current_dir(exe_dir.join("app"))
                .env("BRIGHTSPACE_MANAGEMENT_TOKEN", &token)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .creation_flags(CREATE_NO_WINDOW);
            let mut child = cmd.spawn().map_err(|_| "spawn_failed")?;
            let stdin = child.stdin.take();
            let stdout = child.stdout.take();
            let stderr = child.stderr.take();
            let ready = Arc::new(ReadySignal::default());
            if let Some(out) = stdout {
                let ready_ref = Arc::clone(&ready);
                thread::spawn(move || {
                    for line in BufReader::new(out).lines().map_while(Result::ok) {
                        if let Some(CompanionEvent::Address(p)) = parse_companion_line(&line) {
                            ready_ref.set_port(p);
                        }
                    }
                    ready_ref.mark_exited();
                });
            } else {
                ready.mark_exited();
            }
            if let Some(err) = stderr {
                thread::spawn(move || {
                    let mut sink = [0u8; 4096];
                    let mut reader = err;
                    while matches!(reader.read(&mut sink), Ok(n) if n > 0) {}
                });
            }
            Ok(Self {
                token,
                ready,
                child: Mutex::new(Some(child)),
                stdin: Mutex::new(stdin),
                prefs_dir,
            })
        }

        fn send_json(&self, method: &str, path: &str, body: Option<&str>, timeout: Duration) -> Result<Vec<u8>, &'static str> {
            let (_, payload) = self.send_json_with_limit(method, path, body, timeout, MAX_BODY_BYTES, false)?;
            Ok(payload)
        }

        fn send_json_with_limit(
            &self,
            method: &str,
            path: &str,
            body: Option<&str>,
            timeout: Duration,
            max_body_bytes: usize,
            allow_error_status: bool,
        ) -> Result<(u16, Vec<u8>), &'static str> {
            let port = self.ready.wait_port(STARTUP_WAIT_TIMEOUT)?;
            let req = build_management_request(method, path, port, &self.token, body)?;
            let addr = SocketAddr::from(([127, 0, 0, 1], port));
            let mut stream = TcpStream::connect_timeout(&addr, Duration::from_secs(2)).map_err(|_| "unavailable")?;
            stream.set_read_timeout(Some(timeout)).map_err(|_| "unavailable")?;
            stream.set_write_timeout(Some(Duration::from_secs(2))).map_err(|_| "unavailable")?;
            stream.write_all(&req).map_err(|_| "unavailable")?;
            let mut raw = Vec::new();
            let mut buf = [0u8; 8192];
            let max_total = max_body_bytes + 16_384;
            loop {
                match stream.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        if raw.len() + n > max_total {
                            return Err("invalid");
                        }
                        raw.extend_from_slice(&buf[..n]);
                    }
                    Err(_) => return Err("unavailable"),
                }
            }
            parse_http_json_response_with_limit(&raw, max_body_bytes, allow_error_status)
        }

        pub fn workspace_snapshot(&self) -> Result<serde_json::Value, &'static str> {
            let (_, body) = self.send_json_with_limit(
                "GET",
                "/manage/api/workspace?library=nyu",
                None,
                Duration::from_millis(5000),
                MAX_WORKSPACE_BYTES,
                false,
            )?;
            validate_workspace_snapshot(&body)
        }

        pub fn workspace_sync(&self, semester_id: Option<&str>, retry: bool) -> Result<serde_json::Value, String> {
            let req = match semester_id {
                None => format!(r#"{{"retry":{retry}}}"#),
                Some(id) if is_valid_semester_id(id) => {
                    format!(r#"{{"semesterId":"{id}","retry":{retry}}}"#)
                }
                Some(_) => return Err("invalid".into()),
            };
            let (status, body) = self
                .send_json_with_limit(
                    "POST",
                    "/manage/api/workspace/sync?library=nyu",
                    Some(&req),
                    Duration::from_millis(4500),
                    MAX_BODY_BYTES,
                    true,
                )
                .map_err(str::to_string)?;
            if status != 200 {
                return Err(extract_error_message(&body, "Could not queue catalog sync."));
            }
            serde_json::from_slice(&body).map_err(|_| "invalid".to_string())
        }

        pub fn workspace_request_action(
            &self,
            action: &str,
            course_id: Option<&str>,
            key: Option<&str>,
        ) -> Result<serde_json::Value, String> {
            let req = build_workspace_request_body(action, course_id, key).map_err(str::to_string)?;
            let (status, body) = self
                .send_json_with_limit(
                    "POST",
                    "/manage/api/workspace/requests?library=nyu",
                    Some(&req),
                    Duration::from_millis(4500),
                    MAX_BODY_BYTES,
                    true,
                )
                .map_err(str::to_string)?;
            if status != 200 {
                return Err(extract_error_message(&body, "Could not update request."));
            }
            serde_json::from_slice(&body).map_err(|_| "invalid".to_string())
        }

        pub fn workspace_cancel_request(&self, request_id: &str) -> Result<bool, String> {
            if !is_valid_uuid(request_id) {
                return Err("invalid".into());
            }
            let path = format!("/manage/api/requests/{request_id}/cancel?library=nyu");
            let (status, body) = self
                .send_json_with_limit(
                    "POST",
                    &path,
                    Some("{}"),
                    Duration::from_millis(4500),
                    MAX_BODY_BYTES,
                    true,
                )
                .map_err(str::to_string)?;
            if status != 200 {
                return Err(extract_error_message(&body, "Could not cancel request."));
            }
            let val: serde_json::Value = serde_json::from_slice(&body).map_err(|_| "invalid".to_string())?;
            Ok(val.get("cancelled").and_then(serde_json::Value::as_bool) == Some(true))
        }

        pub fn workspace_preview(
            &self,
            id: &str,
            mode: &str,
            page: Option<u32>,
            offset: Option<u32>,
            limit: Option<u32>,
            sha256: Option<&str>,
        ) -> Result<serde_json::Value, String> {
            let req = build_workspace_preview_body(id, mode, page, offset, limit, sha256)
                .map_err(str::to_string)?;
            let (status, body) = self
                .send_json_with_limit(
                    "POST",
                    "/manage/api/workspace/preview?library=nyu",
                    Some(&req),
                    Duration::from_millis(30_000),
                    MAX_PREVIEW_BYTES,
                    true,
                )
                .map_err(str::to_string)?;
            if status != 200 {
                return Err(extract_error_message(&body, "Preview is unavailable for this file."));
            }
            validate_workspace_preview(&body).map_err(str::to_string)
        }

        pub fn health(&self) -> Result<(String, String), &'static str> {
            let body = self.send_json("GET", "/manage/api/status?library=nyu", None, Duration::from_millis(2500))?;
            parse_health_json(&body)
        }

        pub fn pairing_code(&self) -> Result<String, &'static str> {
            let body = self.send_json("GET", "/manage/api/status?library=nyu", None, Duration::from_millis(2500))?;
            parse_pairing_code_from_status(&body)
        }

        pub fn codex_registration(&self, register: bool) -> Result<&'static str, &'static str> {
            let body = if register {
                self.send_json("POST", "/manage/api/codex?library=nyu", Some("{}"), Duration::from_millis(4500))?
            } else {
                self.send_json("GET", "/manage/api/codex?library=nyu", None, Duration::from_millis(2500))?
            };
            parse_codex_state_json(&body, register)
        }

        pub fn retrieval(&self, paused: Option<bool>) -> Result<Option<bool>, &'static str> {
            match paused {
                None => {
                    let body = self.send_json("GET", "/manage/api/status?library=nyu", None, Duration::from_millis(2500))?;
                    parse_retrieval_from_status(&body)
                }
                Some(pause) => {
                    let target = !pause;
                    let req = format!(r#"{{"enabled":{target}}}"#);
                    let body = self.send_json("POST", "/manage/api/retrieval", Some(&req), Duration::from_millis(4500))?;
                    parse_retrieval_reply(&body, target).map(|enabled| Some(!enabled))
                }
            }
        }

        pub fn controls(&self) -> Result<ControlsState, &'static str> {
            let body = self.send_json("GET", "/manage/api/status?library=nyu", None, Duration::from_millis(2500))?;
            parse_controls_json(&body)
        }

        pub fn set_analytics(&self, enabled: bool) -> Result<ControlsState, &'static str> {
            let req = format!(r#"{{"enabled":{enabled}}}"#);
            let body = self.send_json("POST", "/manage/api/analytics", Some(&req), Duration::from_millis(4500))?;
            parse_analytics_reply(&body, enabled)
        }

        pub fn set_exports(&self, enabled: bool) -> Result<ControlsState, &'static str> {
            let req = format!(r#"{{"allowTemporaryExports":{enabled}}}"#);
            let body = self.send_json("POST", "/manage/api/exports", Some(&req), Duration::from_millis(4500))?;
            parse_exports_reply(&body, enabled)
        }

        pub fn set_sync_schedule(&self, semester_id: Option<&str>) -> Result<ControlsState, &'static str> {
            let req = match semester_id {
                None => r#"{"semesterId":null}"#.to_string(),
                Some(id) if is_valid_semester_id(id) => format!(r#"{{"semesterId":"{id}"}}"#),
                Some(_) => return Err("invalid"),
            };
            let body = self.send_json("POST", "/manage/api/sync-schedule", Some(&req), Duration::from_millis(4500))?;
            parse_sync_schedule_reply(&body, semester_id)
        }

        pub fn check_update(&self) -> Result<UpdateCheckResult, &'static str> {
            let body = self.send_json("POST", "/manage/api/check-update", Some("{}"), Duration::from_millis(9500))?;
            parse_update_json(&body)
        }

        pub fn shutdown(&self) {
            self.ready.mark_exited();
            if let Ok(mut guard) = self.stdin.lock() {
                drop(guard.take());
            }
            if let Ok(mut guard) = self.child.lock() {
                if let Some(mut child) = guard.take() {
                    let deadline = Instant::now() + Duration::from_secs(5);
                    loop {
                        match child.try_wait() {
                            Ok(Some(_)) => return,
                            Ok(None) if Instant::now() < deadline => thread::sleep(Duration::from_millis(50)),
                            _ => {
                                let _ = child.kill();
                                let _ = child.wait();
                                return;
                            }
                        }
                    }
                }
            }
        }
    }

    impl Drop for CompanionOwner {
        fn drop(&mut self) {
            self.shutdown();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::{TcpListener, TcpStream};
    use std::thread;

    #[test]
    fn startup_command_formatting_and_matching() {
        let cmd = format_startup_command(r"C:\Program Files\Brightspace Context\Brightspace Context.exe").unwrap();
        assert_eq!(cmd, r#""C:\Program Files\Brightspace Context\Brightspace Context.exe" --background"#);
        assert!(startup_command_matches(Some(&cmd.to_uppercase()), &cmd));
        assert!(!startup_command_matches(Some(r#""C:\Other.exe" --background"#), &cmd));
        assert!(!startup_command_matches(None, &cmd));
        for bad in ["", "   ", r#"C:\Bad"Quote.exe"#, "C:\\Bad\nPath.exe"] {
            assert!(format_startup_command(bad).is_err());
        }
    }

    #[test]
    fn background_json_migration_and_future_version_protection() {
        let dir = std::env::temp_dir().join(format!(
            "bs-bg-test-{}-{}",
            std::process::id(),
            SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        assert_eq!(load_background_file(&dir), Ok(false));

        let file = dir.join(BG_FILE);
        fs::write(&file, br#"{"version":0,"keepRunning":true}"#).unwrap();
        assert_eq!(load_background_file(&dir), Ok(true));
        assert_eq!(fs::read_to_string(&file).unwrap(), r#"{"version":1,"background":true}"#);

        save_background_file(&dir, false).unwrap();
        assert_eq!(load_background_file(&dir), Ok(false));

        let future = br#"{"version":2,"background":true}"#;
        fs::write(&file, future).unwrap();
        assert!(load_background_file(&dir).is_err());
        assert!(save_background_file(&dir, true).is_err());
        assert_eq!(fs::read(&file).unwrap(), future);

        assert!(parse_background_json(br#"{"version":1,"background":false,"background":true}"#).is_err());
        assert!(parse_background_json(b"\xEF\xBB\xBF{\"version\":1,\"background\":true}").is_err());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn companion_stdout_and_http_response_parsing() {
        assert_eq!(parse_companion_line("Address: http://127.0.0.1:47653\r\n"), Some(CompanionEvent::Address(47653)));
        assert_eq!(parse_companion_line("Address: http://127.0.0.1:80"), None);
        assert_eq!(parse_companion_line("Address: http://example.com:47653"), None);
        assert_eq!(parse_companion_line("Browser paired: yes"), Some(CompanionEvent::BrowserPaired(true)));
        assert_eq!(parse_companion_line("Pairing code: 0123456789"), Some(CompanionEvent::PairingCode));
        assert_eq!(parse_companion_line("Pairing code: bad"), None);
        assert_eq!(parse_companion_line("Desktop update: none"), Some(CompanionEvent::DesktopUpdate(None)));
        assert_eq!(
            parse_companion_line("Desktop update: 0.10.2.1"),
            Some(CompanionEvent::DesktopUpdate(Some("0.10.2.1".into())))
        );
        assert_eq!(parse_companion_line("Show usage invitation"), Some(CompanionEvent::ShowInvitation));

        let token = format_hex_token(&[0xab; 32]);
        let req = build_management_request("POST", "/manage/api/exports", 47653, &token, Some(r#"{"allowTemporaryExports":true}"#)).unwrap();
        let req_text = String::from_utf8(req).unwrap();
        assert!(req_text.starts_with("POST /manage/api/exports HTTP/1.0\r\n"));
        assert!(req_text.contains("Origin: http://127.0.0.1:47653\r\n"));
        assert!(req_text.contains("Content-Type: application/json\r\n"));
        assert!(build_management_request("GET", "/v1/settings", 47653, &token, None).is_err());

        let ok = b"HTTP/1.1 200 OK\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: 2\r\n\r\n{}";
        assert_eq!(parse_http_json_response(ok), Ok((200, b"{}".to_vec())));
        let chunked = b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\n\r\n2\r\n{}\r\n0\r\n\r\n";
        assert_eq!(parse_http_json_response(chunked), Err("invalid"));
        let unauth = b"HTTP/1.1 401 Unauthorized\r\nContent-Type: application/json\r\n\r\n{}";
        assert_eq!(parse_http_json_response(unauth), Err("unauthorized"));
        let truncated = b"HTTP/1.0 200 OK\r\nContent-Type: application/json\r\nContent-Length: 5\r\n\r\n{}";
        assert_eq!(parse_http_json_response(truncated), Err("invalid"));
        let no_ct = b"HTTP/1.0 200 OK\r\n\r\n{}";
        assert_eq!(parse_http_json_response(no_ct), Err("invalid"));
        assert_eq!(parse_retrieval_reply(br#"{"enabled":false}"#, true), Err("unavailable"));
        assert_eq!(
            parse_retrieval_from_status(br#"{"connectionState":"connected","automaticRetrieval":true}"#),
            Ok(Some(false))
        );
        assert_eq!(
            parse_retrieval_from_status(br#"{"connectionState":"connected","automaticRetrieval":false}"#),
            Ok(Some(true))
        );
        assert_eq!(
            parse_retrieval_from_status(br#"{"connectionState":"disconnected","automaticRetrieval":true}"#),
            Ok(Some(false))
        );
        assert_eq!(
            parse_retrieval_from_status(br#"{"connectionState":"connected"}"#),
            Ok(None)
        );
        assert_eq!(
            parse_retrieval_from_status(br#"{"connectionState":"connected","automaticRetrieval":null}"#),
            Ok(None)
        );
        assert_eq!(
            parse_retrieval_from_status(br#"{"connectionState":"unpaired","automaticRetrieval":true}"#),
            Ok(None)
        );
        assert_eq!(
            parse_retrieval_from_status(br#"{"connectionState":"connected","automaticRetrieval":"true"}"#),
            Ok(None)
        );
        // Write path and read path must agree on the paused contract.
        assert_eq!(
            parse_retrieval_reply(br#"{"enabled":true}"#, true).map(|enabled| Some(!enabled)),
            parse_retrieval_from_status(br#"{"connectionState":"connected","automaticRetrieval":true}"#)
        );
        assert_eq!(
            parse_retrieval_reply(br#"{"enabled":false}"#, false).map(|enabled| Some(!enabled)),
            parse_retrieval_from_status(br#"{"connectionState":"connected","automaticRetrieval":false}"#)
        );
        assert_eq!(parse_exports_reply(br#"{"allowTemporaryExports":false}"#, true), Err("unavailable"));
        assert_eq!(
            parse_analytics_reply(br#"{"analytics":{"configured":true,"enabled":false}}"#, true),
            Err("unavailable")
        );

        let update = br#"{"status":"update_available","currentVersion":"0.10.1","latestVersion":"0.10.2","updateAvailable":true,"setupUrl":"https://evil.example","message":"New\nupdate"}"#;
        let parsed = parse_update_json(update).unwrap();
        assert_eq!(parsed.message, "New update");
        assert!(parsed.update_available);
        assert!(parse_update_json(br#"{"status":"update_available","currentVersion":"0.10.1","latestVersion":null,"updateAvailable":true,"message":""}"#).is_err());
    }

    #[test]
    fn http_1_0_request_works_against_loopback_server() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let token = format_hex_token(&[0x12; 32]);
        let req = build_management_request("GET", "/manage/api/status?library=nyu", port, &token, None).unwrap();
        let server = thread::spawn(move || {
            let (mut sock, _) = listener.accept().unwrap();
            let mut buf = [0u8; 1024];
            let n = sock.read(&mut buf).unwrap();
            assert!(String::from_utf8_lossy(&buf[..n]).contains("GET /manage/api/status?library=nyu HTTP/1.0"));
            sock.write_all(b"HTTP/1.0 200 OK\r\nContent-Type: application/json\r\n\r\n{\"version\":\"0.10.1.8\",\"connectionState\":\"unpaired\",\"connected\":false,\"analytics\":{\"configured\":true,\"enabled\":false},\"allowTemporaryExports\":false}").unwrap();
        });
        let mut client = TcpStream::connect(format!("127.0.0.1:{port}")).unwrap();
        client.write_all(&req).unwrap();
        let mut raw = Vec::new();
        client.read_to_end(&mut raw).unwrap();
        server.join().unwrap();
        let (_, body) = parse_http_json_response(&raw).unwrap();
        assert_eq!(parse_health_json(&body), Ok(("0.10.1.8".into(), "unpaired".into())));
        assert_eq!(
            parse_controls_json(&body),
            Ok(ControlsState {
                analytics: Some(AnalyticsState { configured: true, enabled: false }),
                allow_temporary_exports: Some(false),
                sync_schedule: None,
            })
        );
        let sched = br#"{"syncSchedule":{"owner":"companion","handedOver":true,"semesterId":"123","enabledAt":1000,"lastAttemptAt":null,"unsupported":false,"semesters":[{"semesterId":"123","title":"Fall\n2026"},{"semesterId":"bad","title":"Drop"}]}}"#;
        let parsed_sched = parse_sync_schedule_reply(sched, Some("123")).unwrap().sync_schedule.unwrap();
        assert_eq!(parsed_sched.semesters, vec![SyncSemester { semester_id: "123".into(), title: "Fall 2026".into() }]);
        assert_eq!(parse_sync_schedule_reply(sched, None), Err("unavailable"));
        assert!(parse_sync_schedule_reply(br#"{"syncSchedule":{"owner":"chrome","handedOver":false,"semesterId":"123","enabledAt":1000,"lastAttemptAt":null,"unsupported":false}}"#, Some("123")).is_err());
        assert!(parse_sync_schedule_reply(br#"{"syncSchedule":{"owner":"companion","handedOver":false,"semesterId":"123","enabledAt":1000,"lastAttemptAt":null,"unsupported":true}}"#, Some("123")).is_err());
        assert!(parse_sync_schedule_reply(br#"{"syncSchedule":{"owner":"bad","handedOver":false,"semesterId":null,"enabledAt":null,"lastAttemptAt":null,"unsupported":false}}"#, None).is_err());
    }

    #[cfg(windows)]
    #[test]
    fn hkey_current_user_is_sign_extended() {
        assert_eq!(win32::HKEY_CURRENT_USER, -2_147_483_647isize);
        #[cfg(target_pointer_width = "64")]
        assert_eq!(win32::HKEY_CURRENT_USER as u64, 0xFFFF_FFFF_8000_0001u64);
    }

    #[test]
    fn resolve_layout_fails_closed_when_runtime_missing() {
        let dir = std::env::temp_dir().join(format!("bs-layout-test-{}", std::process::id()));
        assert_eq!(resolve_companion_layout(&dir), Err("missing_runtime"));
        assert_eq!(
            production_preferences_dir(Path::new(r"C:\Users\example")),
            PathBuf::from(r"C:\Users\example\BrightspaceContext\desktop")
        );
    }

    #[test]
    fn ready_signal_waits_for_port_and_fails_closed_on_exit_or_timeout() {
        use std::sync::Arc;
        use std::time::{Duration, Instant};

        // Already ready.
        let immediate = ReadySignal::default();
        immediate.set_port(47653);
        assert_eq!(immediate.wait_port(Duration::from_millis(50)), Ok(47653));

        // Delayed readiness succeeds.
        let delayed = Arc::new(ReadySignal::default());
        let delayed_tx = Arc::clone(&delayed);
        let t1 = thread::spawn(move || {
            thread::sleep(Duration::from_millis(120));
            delayed_tx.set_port(49152);
        });
        assert_eq!(delayed.wait_port(Duration::from_secs(2)), Ok(49152));
        t1.join().unwrap();

        // Low/invalid port is ignored and times out.
        let invalid = ReadySignal::default();
        invalid.set_port(80);
        assert_eq!(invalid.wait_port(Duration::from_millis(80)), Err("unavailable"));

        // Early exit wakes waiters immediately well before timeout.
        let exited = Arc::new(ReadySignal::default());
        let exited_tx = Arc::clone(&exited);
        let started = Instant::now();
        let t2 = thread::spawn(move || {
            thread::sleep(Duration::from_millis(60));
            exited_tx.mark_exited();
        });
        assert_eq!(exited.wait_port(Duration::from_secs(3)), Err("unavailable"));
        assert!(started.elapsed() < Duration::from_secs(1));
        t2.join().unwrap();

        // Exit after ready fails closed and ignores later port updates.
        exited.set_port(49153);
        assert_eq!(exited.wait_port(Duration::from_millis(50)), Err("unavailable"));
        immediate.mark_exited();
        assert_eq!(immediate.wait_port(Duration::from_millis(50)), Err("unavailable"));
    }

    #[test]
    fn pairing_code_and_codex_state_parsers_validate_strictly() {
        assert_eq!(
            parse_pairing_code_from_status(br#"{"pairingCode":"0123456789","version":"0.10.1.9"}"#),
            Ok("0123456789".into())
        );
        assert_eq!(
            parse_pairing_code_from_status(br#"{"pairingCode":"abcdef0123"}"#),
            Ok("abcdef0123".into())
        );
        for bad in [
            br#"{}"#.as_slice(),
            br#"{"pairingCode":"ABCDEF0123"}"#.as_slice(),
            br#"{"pairingCode":"012345678"}"#.as_slice(),
            br#"{"pairingCode":"01234567890"}"#.as_slice(),
            br#"{"pairingCode":"012345678g"}"#.as_slice(),
            br#"{"pairingCode":1234567890}"#.as_slice(),
            b"not json".as_slice(),
        ] {
            assert_eq!(parse_pairing_code_from_status(bad), Err("invalid"));
        }

        // GET /manage/api/codex
        assert_eq!(parse_codex_state_json(br#"{"state":"missing"}"#, false), Ok("missing"));
        assert_eq!(parse_codex_state_json(br#"{"state":"configured"}"#, false), Ok("configured"));
        assert_eq!(parse_codex_state_json(br#"{"state":"conflict"}"#, false), Ok("conflict"));
        for bad in [
            br#"{"state":"added"}"#.as_slice(),
            br#"{"state":"existing"}"#.as_slice(),
            br#"{"state":"configured","extra":true}"#.as_slice(),
            br#"{"state":"unknown"}"#.as_slice(),
            br#"{}"#.as_slice(),
            b"[]".as_slice(),
        ] {
            assert_eq!(parse_codex_state_json(bad, false), Err("invalid"));
        }

        // POST /manage/api/codex
        assert_eq!(parse_codex_state_json(br#"{"state":"added"}"#, true), Ok("added"));
        assert_eq!(parse_codex_state_json(br#"{"state":"configured"}"#, true), Ok("configured"));
        assert_eq!(parse_codex_state_json(br#"{"state":"existing"}"#, true), Ok("conflict"));
        for bad in [
            br#"{"state":"missing"}"#.as_slice(),
            br#"{"state":"conflict"}"#.as_slice(),
            br#"{"state":"added","extra":1}"#.as_slice(),
            br#"{"state":null}"#.as_slice(),
        ] {
            assert_eq!(parse_codex_state_json(bad, true), Err("invalid"));
        }
    }

    #[test]
    fn workspace_validators_and_builders_enforce_strict_bounds() {
        let hex = "a".repeat(64);
        assert!(is_valid_hex64(&hex));
        assert!(!is_valid_hex64(&"A".repeat(64)));
        assert!(!is_valid_hex64("short"));
        assert!(is_valid_uuid("01234567-89ab-cdef-0123-456789abcdef"));
        assert!(!is_valid_uuid("01234567-89ab-cdef-0123-456789abcdefg"));
        assert!(!is_valid_uuid("../cancel"));
        assert!(is_valid_document_key("document:123"));
        assert!(!is_valid_document_key("module:123"));
        assert!(!is_valid_document_key("document:abc"));

        let good_ws = br#"{"provider":"nyu","connectionState":"unpaired","connected":false,"semesters":[],"cachedDocuments":[],"requests":[]}"#;
        assert!(validate_workspace_snapshot(good_ws).is_ok());
        assert!(validate_workspace_snapshot(br#"{"provider":"demo","connectionState":"unpaired","connected":false,"semesters":[],"cachedDocuments":[],"requests":[]}"#).is_err());
        assert!(validate_workspace_snapshot(br#"{"provider":"nyu","connectionState":"unpaired","connected":false,"pairingCode":"0123456789","semesters":[],"cachedDocuments":[],"requests":[]}"#).is_err());
        assert!(validate_workspace_snapshot(br#"{"provider":"nyu","connectionState":"connected","connected":false,"semesters":[],"cachedDocuments":[],"requests":[]}"#).is_err());

        assert!(build_workspace_request_body("retry-login", None, None).is_ok());
        assert!(build_workspace_request_body("retry-login", Some("1"), None).is_err());
        assert!(build_workspace_request_body("request", Some("100"), Some("document:42")).is_ok());
        assert!(build_workspace_request_body("request", Some("100"), Some("module:42")).is_err());
        assert!(build_workspace_request_body("delete", Some("100"), Some("document:42")).is_err());

        assert!(build_workspace_preview_body(&hex, "image", Some(1), None, None, Some(&hex)).is_ok());
        assert!(build_workspace_preview_body(&hex, "image", Some(0), None, None, None).is_err());
        assert!(build_workspace_preview_body(&hex, "image", Some(501), None, None, None).is_err());
        assert!(build_workspace_preview_body(&hex, "image", Some(1), Some(0), None, None).is_err());
        assert!(build_workspace_preview_body(&hex, "text", None, Some(0), Some(12000), None).is_ok());
        assert!(build_workspace_preview_body(&hex, "text", Some(1), Some(0), None, None).is_err());
        assert!(build_workspace_preview_body(&hex, "text", None, Some(0), Some(12001), None).is_err());

        let img_ok = br#"{"kind":"image","mimeType":"image/png","dataUrl":"data:image/png;base64,iVBORw==","width":10,"height":10,"temporaryFileCreated":false}"#;
        assert!(validate_workspace_preview(img_ok).is_ok());
        assert!(validate_workspace_preview(br#"{"kind":"image","mimeType":"image/png","dataUrl":"https://evil","width":10,"height":10,"temporaryFileCreated":false}"#).is_err());
        assert!(validate_workspace_preview(br#"{"kind":"text","text":"ok","hasMore":false,"temporaryFileCreated":true}"#).is_err());
        assert_eq!(extract_error_message(br#"{"error":"Line\nbreak"}"#, "fallback"), "Line break");
        assert_eq!(extract_error_message(b"not json", "fallback"), "fallback");

        let large_ok = format!(
            "HTTP/1.0 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{}",
            good_ws.len(),
            String::from_utf8_lossy(good_ws)
        );
        assert!(parse_http_json_response_with_limit(large_ok.as_bytes(), MAX_WORKSPACE_BYTES, false).is_ok());
        let conflict = b"HTTP/1.0 409 Conflict\r\nContent-Type: application/json\r\n\r\n{\"error\":\"Busy\"}";
        assert_eq!(parse_http_json_response_with_limit(conflict, MAX_BODY_BYTES, false), Err("unavailable"));
        assert_eq!(parse_http_json_response_with_limit(conflict, MAX_BODY_BYTES, true).unwrap().0, 409);
    }
}
