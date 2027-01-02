use crate::production::{
    self, AppMode, ControlsState, UpdateCheckResult,
};
use serde::{Deserialize, Serialize};
use std::{
    io::{self, BufRead, Read, Write},
    sync::{mpsc, Arc, Mutex},
    time::Duration,
};

#[cfg(windows)]
use crate::production::win32::CompanionOwner;

// Only an explicitly launched, bundled debug preview can use the inherited pipes.
// In production mode the Rust owner spawns and talks to the companion directly.
// No filesystem path, credential, port or URL is accepted from the WebView.
type Channel = Arc<Mutex<Option<mpsc::Receiver<String>>>>;
pub struct Bridge {
    mode: AppMode,
    channel: Option<Channel>,
    #[cfg(windows)]
    owner: Option<Arc<CompanionOwner>>,
}

impl Bridge {
    pub fn mode(&self) -> AppMode {
        self.mode
    }

    pub fn background(&self, change: Option<bool>) -> Result<bool, &'static str> {
        match self.mode {
            AppMode::Isolated => {
                let channel = self.channel.as_ref().ok_or("unavailable")?;
                let command: &[u8] = match change {
                    None => b"background\n",
                    Some(true) => b"background-on\n",
                    Some(false) => b"background-off\n",
                };
                let reply = request(channel, command)?;
                match (change, reply.trim_end_matches(['\r', '\n'])) {
                    (None, "on") => Ok(true),
                    (None, "off") => Ok(false),
                    (Some(enabled), "saved") => Ok(enabled),
                    _ => Err("unavailable"),
                }
            }
            #[cfg(windows)]
            AppMode::Production => {
                let owner = self.owner.as_ref().ok_or("unavailable")?;
                match change {
                    None => production::load_background_file(&owner.prefs_dir).map_err(|_| "unavailable"),
                    Some(enabled) => {
                        production::save_background_file(&owner.prefs_dir, enabled).map_err(|_| "unavailable")?;
                        Ok(enabled)
                    }
                }
            }
            _ => Err("unavailable"),
        }
    }

    pub fn production(&self) -> bool {
        self.mode == AppMode::Production
    }

    pub fn shutdown(&self) {
        #[cfg(windows)]
        if let Some(owner) = &self.owner {
            owner.shutdown();
        }
    }

    #[cfg(windows)]
    pub fn new_production(owner: Arc<CompanionOwner>) -> Self {
        Self {
            mode: AppMode::Production,
            channel: None,
            owner: Some(owner),
        }
    }

    pub fn new_non_production() -> Self {
        let isolated = cfg!(all(
            debug_assertions,
            brightspace_debug_profile,
            feature = "custom-protocol"
        )) && std::env::args_os().any(|arg| arg == "--isolated-status");
        if !isolated {
            return Self {
                mode: AppMode::Fixture,
                channel: None,
                #[cfg(windows)]
                owner: None,
            };
        }
        let (send, receive) = mpsc::sync_channel(1);
        std::thread::spawn(move || {
            let mut input = io::stdin().lock();
            loop {
                let mut line = String::new();
                if input.by_ref().take(262144).read_line(&mut line).is_err()
                    || !line.ends_with('\n')
                    || send.send(line).is_err()
                {
                    break;
                }
            }
        });
        Self {
            mode: AppMode::Isolated,
            channel: Some(Arc::new(Mutex::new(Some(receive)))),
            #[cfg(windows)]
            owner: None,
        }
    }
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    version: String,
    connection_state: String,
    ownership: String,
    session: String,
}

fn parse(line: &str) -> Result<Status, &'static str> {
    let line = line.trim_end_matches(['\r','\n']);
    let Some((version, detail)) = line.split_once(' ') else {
        return Err(match line {
            "unauthorized" => "unauthorized",
            "unavailable" => "unavailable",
            _ => "invalid",
        });
    };
    let (state, rest) = detail.split_once(' ').ok_or("invalid")?;
    let (ownership, session) = rest.split_once(' ').ok_or("invalid")?;
    let mut parts = version.split('.');
    if !matches!(state, "connected" | "disconnected" | "unpaired")
        || !matches!(ownership, "existing" | "owned")
        || !matches!(session, "unknown" | "demo" | "demo-ready" | "demo-expired")
        || (session != "unknown" && ownership != "owned")
        || (matches!(session, "demo-ready" | "demo-expired") && state != "connected")
        || !(3..=4).contains(&parts.clone().count())
        || !parts.all(|p| (1..=5).contains(&p.len()) && p.bytes().all(|b| b.is_ascii_digit()))
    {
        return Err("invalid");
    }
    Ok(Status {
        version: version.into(),
        connection_state: state.into(),
        ownership: ownership.into(),
        session: session.into(),
    })
}

#[tauri::command]
pub fn app_mode(bridge: tauri::State<'_, Bridge>) -> &'static str {
    bridge.mode().as_str()
}

#[tauri::command]
pub async fn companion_status(bridge: tauri::State<'_, Bridge>) -> Result<Option<Status>, &'static str> {
    match bridge.mode() {
        AppMode::Fixture => Ok(None),
        AppMode::Isolated => {
            let input = Arc::clone(bridge.channel.as_ref().ok_or("unavailable")?);
            tauri::async_runtime::spawn_blocking(move || parse(&request(&input, b"status\n")?))
                .await
                .map_err(|_| "unavailable")?
                .map(Some)
        }
        #[cfg(windows)]
        AppMode::Production => {
            let owner = Arc::clone(bridge.owner.as_ref().ok_or("unavailable")?);
            tauri::async_runtime::spawn_blocking(move || {
                let (version, connection_state) = owner.health()?;
                Ok(Some(Status {
                    version,
                    connection_state,
                    ownership: "owned".into(),
                    session: "unknown".into(),
                }))
            })
            .await
            .map_err(|_| "unavailable")?
        }
        #[cfg(not(windows))]
        AppMode::Production => Err("unavailable"),
    }
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Catalog {
    state: SyncState,
    saved: Option<Semester>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum SyncState { Idle, Queued, Fetching, Ready, Failed, NeedsLogin }

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Semester {
    semester_id: String,
    title: String,
    updated_at: String,
    complete: usize,
    entry_count: usize,
    courses: Vec<Course>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Course {
    course_id: String,
    title: String,
    status: String,
    entry_count: usize,
    entries: Vec<Entry>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Entry {
    key: String,
    title: String,
    parent_key: Option<String>,
    content_type: String,
}

#[tauri::command]
pub async fn pairing_code(bridge: tauri::State<'_, Bridge>) -> Result<String, &'static str> {
    if !bridge.production() {
        return Err("unavailable");
    }
    #[cfg(windows)]
    {
        let owner = Arc::clone(bridge.owner.as_ref().ok_or("unavailable")?);
        return tauri::async_runtime::spawn_blocking(move || owner.pairing_code())
            .await
            .map_err(|_| "unavailable")?;
    }
    #[cfg(not(windows))]
    Err("unavailable")
}

#[tauri::command]
pub async fn codex_registration(
    bridge: tauri::State<'_, Bridge>,
    register: bool,
) -> Result<&'static str, &'static str> {
    if !bridge.production() {
        return Err("unavailable");
    }
    #[cfg(windows)]
    {
        let owner = Arc::clone(bridge.owner.as_ref().ok_or("unavailable")?);
        return tauri::async_runtime::spawn_blocking(move || owner.codex_registration(register))
            .await
            .map_err(|_| "unavailable")?;
    }
    #[cfg(not(windows))]
    Err("unavailable")
}

#[tauri::command]
pub async fn workspace_snapshot(bridge: tauri::State<'_, Bridge>) -> Result<serde_json::Value, &'static str> {
    if !bridge.production() {
        return Err("unavailable");
    }
    #[cfg(windows)]
    {
        let owner = Arc::clone(bridge.owner.as_ref().ok_or("unavailable")?);
        return tauri::async_runtime::spawn_blocking(move || owner.workspace_snapshot())
            .await
            .map_err(|_| "unavailable")?;
    }
    #[cfg(not(windows))]
    Err("unavailable")
}

#[tauri::command]
pub async fn workspace_sync(
    bridge: tauri::State<'_, Bridge>,
    semester_id: Option<String>,
    retry: bool,
) -> Result<serde_json::Value, String> {
    if !bridge.production() {
        return Err("unavailable".into());
    }
    #[cfg(windows)]
    {
        let owner = Arc::clone(bridge.owner.as_ref().ok_or_else(|| "unavailable".to_string())?);
        return tauri::async_runtime::spawn_blocking(move || {
            owner.workspace_sync(semester_id.as_deref(), retry)
        })
        .await
        .map_err(|_| "unavailable".to_string())?;
    }
    #[cfg(not(windows))]
    Err("unavailable".into())
}

#[tauri::command]
pub async fn workspace_request_action(
    bridge: tauri::State<'_, Bridge>,
    action: String,
    course_id: Option<String>,
    key: Option<String>,
) -> Result<serde_json::Value, String> {
    if !bridge.production() {
        return Err("unavailable".into());
    }
    #[cfg(windows)]
    {
        let owner = Arc::clone(bridge.owner.as_ref().ok_or_else(|| "unavailable".to_string())?);
        return tauri::async_runtime::spawn_blocking(move || {
            owner.workspace_request_action(&action, course_id.as_deref(), key.as_deref())
        })
        .await
        .map_err(|_| "unavailable".to_string())?;
    }
    #[cfg(not(windows))]
    Err("unavailable".into())
}

#[tauri::command]
pub async fn workspace_cancel_request(
    bridge: tauri::State<'_, Bridge>,
    request_id: String,
) -> Result<bool, String> {
    if !bridge.production() {
        return Err("unavailable".into());
    }
    #[cfg(windows)]
    {
        let owner = Arc::clone(bridge.owner.as_ref().ok_or_else(|| "unavailable".to_string())?);
        return tauri::async_runtime::spawn_blocking(move || {
            owner.workspace_cancel_request(&request_id)
        })
        .await
        .map_err(|_| "unavailable".to_string())?;
    }
    #[cfg(not(windows))]
    Err("unavailable".into())
}

#[tauri::command]
pub async fn workspace_preview(
    bridge: tauri::State<'_, Bridge>,
    id: String,
    mode: String,
    page: Option<u32>,
    offset: Option<u32>,
    limit: Option<u32>,
    sha256: Option<String>,
) -> Result<serde_json::Value, String> {
    if !bridge.production() {
        return Err("unavailable".into());
    }
    #[cfg(windows)]
    {
        let owner = Arc::clone(bridge.owner.as_ref().ok_or_else(|| "unavailable".to_string())?);
        return tauri::async_runtime::spawn_blocking(move || {
            owner.workspace_preview(&id, &mode, page, offset, limit, sha256.as_deref())
        })
        .await
        .map_err(|_| "unavailable".to_string())?;
    }
    #[cfg(not(windows))]
    Err("unavailable".into())
}

#[tauri::command]
pub async fn demo_registration(bridge: tauri::State<'_, Bridge>, register: bool) -> Result<&'static str, &'static str> {
    let input = Arc::clone(bridge.channel.as_ref().ok_or("unavailable")?);
    tauri::async_runtime::spawn_blocking(move || {
        let line = request(&input, if register { b"register\n" } else { b"codex\n" })?;
        match line.trim_end_matches(['\r', '\n']) {
            "\"missing\"" => Ok("missing"),
            "\"configured\"" => Ok("configured"),
            "\"conflict\"" => Ok("conflict"),
            _ => Err("unavailable"),
        }
    }).await.map_err(|_| "unavailable")?
}

#[tauri::command]
pub async fn retrieval_state(bridge: tauri::State<'_, Bridge>, paused: Option<bool>) -> Result<Option<bool>, &'static str> {
    match bridge.mode() {
        AppMode::Isolated => {
            let input = Arc::clone(bridge.channel.as_ref().ok_or("unavailable")?);
            tauri::async_runtime::spawn_blocking(move || {
                let command: &[u8] = match paused {
                    None => b"retrieval-state\n",
                    Some(true) => b"retrieval-pause\n",
                    Some(false) => b"retrieval-resume\n",
                };
                let line = request(&input, command)?;
                parse_retrieval_state(&line, paused)
            }).await.map_err(|_| "unavailable")?
        }
        #[cfg(windows)]
        AppMode::Production => {
            let owner = Arc::clone(bridge.owner.as_ref().ok_or("unavailable")?);
            tauri::async_runtime::spawn_blocking(move || owner.retrieval(paused))
                .await
                .map_err(|_| "unavailable")?
        }
        _ => Err("unavailable"),
    }
}

#[tauri::command]
pub async fn controls_state(bridge: tauri::State<'_, Bridge>) -> Result<ControlsState, &'static str> {
    match bridge.mode() {
        AppMode::Isolated => {
            let input = Arc::clone(bridge.channel.as_ref().ok_or("unavailable")?);
            tauri::async_runtime::spawn_blocking(move || {
                let line = request(&input, b"controls\n")?;
                serde_json::from_str::<ControlsState>(&line).map_err(|_| "unavailable")
            })
            .await
            .map_err(|_| "unavailable")?
        }
        #[cfg(windows)]
        AppMode::Production => {
            let owner = Arc::clone(bridge.owner.as_ref().ok_or("unavailable")?);
            tauri::async_runtime::spawn_blocking(move || owner.controls())
                .await
                .map_err(|_| "unavailable")?
        }
        _ => Err("unavailable"),
    }
}

#[tauri::command]
pub async fn set_analytics(bridge: tauri::State<'_, Bridge>, enabled: bool) -> Result<ControlsState, &'static str> {
    match bridge.mode() {
        AppMode::Isolated => {
            let input = Arc::clone(bridge.channel.as_ref().ok_or("unavailable")?);
            let cmd: &[u8] = if enabled { b"analytics-on\n" } else { b"analytics-off\n" };
            tauri::async_runtime::spawn_blocking(move || {
                let line = request(&input, cmd)?;
                let parsed = serde_json::from_str::<ControlsState>(&line).map_err(|_| "unavailable")?;
                if parsed.analytics.as_ref().is_some_and(|a| a.enabled == enabled) {
                    Ok(parsed)
                } else {
                    Err("unavailable")
                }
            })
            .await
            .map_err(|_| "unavailable")?
        }
        #[cfg(windows)]
        AppMode::Production => {
            let owner = Arc::clone(bridge.owner.as_ref().ok_or("unavailable")?);
            tauri::async_runtime::spawn_blocking(move || owner.set_analytics(enabled))
                .await
                .map_err(|_| "unavailable")?
        }
        _ => Err("unavailable"),
    }
}

#[tauri::command]
pub async fn set_exports(bridge: tauri::State<'_, Bridge>, enabled: bool) -> Result<ControlsState, &'static str> {
    match bridge.mode() {
        AppMode::Isolated => {
            let input = Arc::clone(bridge.channel.as_ref().ok_or("unavailable")?);
            let cmd: &[u8] = if enabled { b"exports-on\n" } else { b"exports-off\n" };
            tauri::async_runtime::spawn_blocking(move || {
                let line = request(&input, cmd)?;
                let parsed = serde_json::from_str::<ControlsState>(&line).map_err(|_| "unavailable")?;
                if parsed.allow_temporary_exports == Some(enabled) {
                    Ok(parsed)
                } else {
                    Err("unavailable")
                }
            })
            .await
            .map_err(|_| "unavailable")?
        }
        #[cfg(windows)]
        AppMode::Production => {
            let owner = Arc::clone(bridge.owner.as_ref().ok_or("unavailable")?);
            tauri::async_runtime::spawn_blocking(move || owner.set_exports(enabled))
                .await
                .map_err(|_| "unavailable")?
        }
        _ => Err("unavailable"),
    }
}

#[tauri::command]
pub async fn set_sync_schedule(
    bridge: tauri::State<'_, Bridge>,
    semester_id: Option<String>,
) -> Result<ControlsState, &'static str> {
    if let Some(id) = semester_id.as_deref() {
        if id.is_empty() || id.len() > 64 || !id.bytes().all(|b| b.is_ascii_digit()) {
            return Err("invalid");
        }
    }
    match bridge.mode() {
        AppMode::Isolated => {
            let input = Arc::clone(bridge.channel.as_ref().ok_or("unavailable")?);
            tauri::async_runtime::spawn_blocking(move || {
                let cmd = match semester_id.as_deref() {
                    None => b"sync-schedule-off\n".to_vec(),
                    Some(id) => format!("sync-schedule-set {id}\n").into_bytes(),
                };
                let line = request(&input, &cmd)?;
                let parsed = serde_json::from_str::<ControlsState>(&line).map_err(|_| "unavailable")?;
                if parsed.sync_schedule.as_ref().is_some_and(|s| {
                    s.owner == "companion"
                        && s.handed_over
                        && !s.unsupported
                        && s.semester_id.as_deref() == semester_id.as_deref()
                }) {
                    Ok(parsed)
                } else {
                    Err("unavailable")
                }
            })
            .await
            .map_err(|_| "unavailable")?
        }
        #[cfg(windows)]
        AppMode::Production => {
            let owner = Arc::clone(bridge.owner.as_ref().ok_or("unavailable")?);
            tauri::async_runtime::spawn_blocking(move || owner.set_sync_schedule(semester_id.as_deref()))
                .await
                .map_err(|_| "unavailable")?
        }
        _ => Err("unavailable"),
    }
}

#[tauri::command]
pub async fn check_update(bridge: tauri::State<'_, Bridge>) -> Result<UpdateCheckResult, &'static str> {
    match bridge.mode() {
        AppMode::Isolated => {
            let input = Arc::clone(bridge.channel.as_ref().ok_or("unavailable")?);
            tauri::async_runtime::spawn_blocking(move || {
                let line = request_with_timeout(&input, b"check-update\n", Duration::from_secs(11))?;
                serde_json::from_str::<UpdateCheckResult>(&line).map_err(|_| "unavailable")
            })
            .await
            .map_err(|_| "unavailable")?
        }
        #[cfg(windows)]
        AppMode::Production => {
            let owner = Arc::clone(bridge.owner.as_ref().ok_or("unavailable")?);
            tauri::async_runtime::spawn_blocking(move || owner.check_update())
                .await
                .map_err(|_| "unavailable")?
        }
        _ => Err("unavailable"),
    }
}

#[tauri::command]
pub fn startup_state(bridge: tauri::State<'_, Bridge>) -> Result<bool, &'static str> {
    if !bridge.production() {
        return Err("unavailable");
    }
    #[cfg(windows)]
    return production::win32::startup_enabled();
    #[cfg(not(windows))]
    Err("unavailable")
}

#[tauri::command]
pub fn set_startup(bridge: tauri::State<'_, Bridge>, enabled: bool) -> Result<(), &'static str> {
    if !bridge.production() {
        return Err("unavailable");
    }
    #[cfg(windows)]
    return production::win32::set_startup_enabled(enabled);
    #[cfg(not(windows))]
    Err("unavailable")
}

#[tauri::command]
pub fn open_setup_guide(bridge: tauri::State<'_, Bridge>) -> Result<(), &'static str> {
    if bridge.mode() == AppMode::Fixture {
        return Err("unavailable");
    }
    #[cfg(windows)]
    return production::win32::open_setup_guide_in_browser();
    #[cfg(not(windows))]
    Err("unavailable")
}

fn parse_retrieval_state(line: &str, requested: Option<bool>) -> Result<Option<bool>, &'static str> {
    match line.trim_end_matches(['\r', '\n']) {
        "unknown" if requested.is_none() => Ok(None),
        _ => parse_retrieval(line, requested).map(Some),
    }
}

#[tauri::command]
pub async fn demo_retrieval(bridge: tauri::State<'_, Bridge>, paused: Option<bool>) -> Result<bool, &'static str> {
    let input = Arc::clone(bridge.channel.as_ref().ok_or("unavailable")?);
    tauri::async_runtime::spawn_blocking(move || {
        let command: &[u8] = match paused {
            None => b"retrieval\n",
            Some(true) => b"pause\n",
            Some(false) => b"resume\n",
        };
        let line = request(&input, command)?;
        parse_retrieval(&line, paused)
    }).await.map_err(|_| "unavailable")?
}

fn parse_retrieval(line: &str, requested: Option<bool>) -> Result<bool, &'static str> {
    match line.trim_end_matches(['\r', '\n']) {
        "paused" if requested != Some(false) => Ok(true),
        "enabled" if requested != Some(true) => Ok(false),
        _ => Err("unavailable"),
    }
}

#[tauri::command]
pub async fn demo_catalog(bridge: tauri::State<'_, Bridge>, sync: bool) -> Result<Catalog, &'static str> {
    let input = Arc::clone(bridge.channel.as_ref().ok_or("unavailable")?);
    tauri::async_runtime::spawn_blocking(move || {
        let line = request(&input, if sync { b"sync\n" } else { b"catalog\n" })?;
        serde_json::from_str(&line).map_err(|_| "invalid")
    }).await.map_err(|_| "unavailable")?
}

fn request(input: &Channel, command: &[u8]) -> Result<String, &'static str> {
    request_with_timeout(input, command, Duration::from_secs(6))
}

fn request_with_timeout(input: &Channel, command: &[u8], timeout: Duration) -> Result<String, &'static str> {
    // Serialize reads. On transport loss retire this channel so a late reply can
    // never be attributed to a later request.
    let mut slot = input.lock().map_err(|_| "unavailable")?;
    let receiver = slot.take().ok_or("unavailable")?;
    let mut output = io::stdout().lock();
    output.write_all(command)
        .and_then(|_| output.flush())
        .map_err(|_| "unavailable")?;
    drop(output);
    let line = receiver.recv_timeout(timeout).map_err(|_| "unavailable")?;
    *slot = Some(receiver);
    Ok(line)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn private_retrieval_read_preserves_unknown_and_rejects_extra_data() {
        assert_eq!(parse_retrieval_state("enabled\n", Some(false)), Ok(Some(false)));
        assert_eq!(parse_retrieval_state("paused\r\n", Some(true)), Ok(Some(true)));
        assert_eq!(parse_retrieval_state("unknown\n", None), Ok(None));
        assert!(parse_retrieval_state("unknown", Some(false)).is_err());
        assert!(parse_retrieval_state("enabled", Some(true)).is_err());
        assert!(parse_retrieval_state("paused", Some(false)).is_err());
        assert!(parse_retrieval_state("paused token", None).is_err());
        assert!(parse_retrieval_state("unavailable", None).is_err());
        assert!(parse_retrieval("unknown", None).is_err());
    }

    #[test]
    fn retrieval_accepts_only_confirmed_states() {
        assert_eq!(parse_retrieval("enabled\n", None), Ok(false));
        assert_eq!(parse_retrieval("paused\r\n", Some(true)), Ok(true));
        assert!(parse_retrieval("paused", Some(false)).is_err());
        assert!(parse_retrieval("enabled", Some(true)).is_err());
        assert!(parse_retrieval("paused extra", None).is_err());
        assert!(parse_retrieval("unavailable", None).is_err());
    }

    #[test]
    fn catalog_rejects_unexpected_fields_and_unknown_states() {
        for line in [
            r#"{"state":"idle","saved":null,"token":"secret"}"#,
            r#"{"state":"unknown","saved":null}"#,
            r#"{"state":"ready","saved":{"url":"unexpected"}}"#,
        ] {
            assert!(serde_json::from_str::<Catalog>(line).is_err());
        }
        assert!(serde_json::from_str::<Catalog>(r#"{"state":"idle","saved":null}"#).is_ok());
    }

    #[test]
    fn only_public_fields() {
        for state in ["connected", "disconnected", "unpaired"] {
            for owner in ["owned", "existing"] {
                let status = parse(&format!("0.10.1.8 {state} {owner} unknown\n")).unwrap();
                assert_eq!(status.connection_state, state);
                assert_eq!(status.ownership, owner);
            }
        }
        assert!(parse("0.1.2 connected owned demo-expired").is_ok());
        assert!(parse("0.1.2 connected owned demo-ready").is_ok());
        for bad in ["0.1 connected owned unknown", "0.1.2 paired owned unknown", "0.1.2 connected secret unknown",
                    "123456.0.1 connected existing unknown", "token", "0.1.x connected owned unknown", "0.1.2 connected",
                    "0.1.2 unpaired owned demo-ready", "0.1.2 connected existing demo-expired", "0.1.2 connected owned secret"] {
            assert_eq!(parse(bad), Err("invalid"));
        }
        assert_eq!(parse("unauthorized\n"),Err("unauthorized"));
    }
}
