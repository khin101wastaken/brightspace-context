use serde::{Deserialize, Serialize};
use std::{
    io::{self, BufRead, Read, Write},
    sync::{mpsc, Arc, Mutex},
    time::Duration,
};

// Only an explicitly launched, bundled debug preview can use the inherited pipes.
// No filesystem path, credential, port or URL is accepted from the WebView.
type Channel = Arc<Mutex<Option<mpsc::Receiver<String>>>>;
pub struct Bridge(Option<Channel>);

impl Bridge {
    pub fn background(&self, change: Option<bool>) -> Result<bool, &'static str> {
        let channel = self.0.as_ref().ok_or("unavailable")?;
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

    pub fn isolated(&self) -> bool {
        self.0.is_some()
    }

    pub fn new() -> Self {
        if !cfg!(all(debug_assertions, feature = "custom-protocol"))
            || !std::env::args_os().any(|arg| arg == "--isolated-status")
        {
            return Self(None);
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
        Self(Some(Arc::new(Mutex::new(Some(receive)))))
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
pub async fn companion_status(bridge: tauri::State<'_, Bridge>) -> Result<Option<Status>, &'static str> {
    let Some(input) = &bridge.0 else {
        return Ok(None);
    };
    let input = Arc::clone(input);
    tauri::async_runtime::spawn_blocking(move || parse(&request(&input, b"status\n")?))
        .await
        .map_err(|_| "unavailable")?
        .map(Some)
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
pub async fn demo_registration(bridge: tauri::State<'_, Bridge>, register: bool) -> Result<&'static str, &'static str> {
    let input = Arc::clone(bridge.0.as_ref().ok_or("unavailable")?);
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
    let input = Arc::clone(bridge.0.as_ref().ok_or("unavailable")?);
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

fn parse_retrieval_state(line: &str, requested: Option<bool>) -> Result<Option<bool>, &'static str> {
    match line.trim_end_matches(['\r', '\n']) {
        "unknown" if requested.is_none() => Ok(None),
        _ => parse_retrieval(line, requested).map(Some),
    }
}

#[tauri::command]
pub async fn demo_retrieval(bridge: tauri::State<'_, Bridge>, paused: Option<bool>) -> Result<bool, &'static str> {
    let input = Arc::clone(bridge.0.as_ref().ok_or("unavailable")?);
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
    let input = Arc::clone(bridge.0.as_ref().ok_or("unavailable")?);
    tauri::async_runtime::spawn_blocking(move || {
        let line = request(&input, if sync { b"sync\n" } else { b"catalog\n" })?;
        serde_json::from_str(&line).map_err(|_| "invalid")
    }).await.map_err(|_| "unavailable")?
}

fn request(input: &Channel, command: &[u8]) -> Result<String, &'static str> {
    // Serialize reads. On transport loss retire this channel so a late reply can
    // never be attributed to a later request.
    let mut slot = input.lock().map_err(|_| "unavailable")?;
    let receiver = slot.take().ok_or("unavailable")?;
    let mut output = io::stdout().lock();
    output.write_all(command)
        .and_then(|_| output.flush())
        .map_err(|_| "unavailable")?;
    drop(output);
    let line = receiver.recv_timeout(Duration::from_secs(6)).map_err(|_| "unavailable")?;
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
