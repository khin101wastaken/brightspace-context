use std::{
    io::ErrorKind,
    net::{SocketAddr, TcpStream},
    time::Duration,
};

#[cfg_attr(not(windows), allow(dead_code))]
pub const LEGACY_COMPANION_PORT: u16 = 47653;
pub const LEGACY_MUTEX_PREFIX: &str = "Local\\BrightspaceContext.";

const MSG_NONE: &str = "";
const MSG_TRAY: &str = "Brightspace Context is already running in the Windows notification area. Right-click its tray icon (check hidden icons) and choose Exit companion, then try again.";
const MSG_TRAY_AND_LISTENER: &str = "Brightspace Context and its local companion are already running. Right-click the tray icon in the Windows notification area (check hidden icons) and choose Exit companion, then try again.";
const MSG_LISTENER: &str = "Port 47653 is already in use by another Brightspace Context companion or local app. Close the process using port 47653, then try again.";
const MSG_CHECK_FAILED: &str = "Could not verify whether the previous Brightspace Context tray or companion is running. Close any running Brightspace Context tray icon (choose Exit companion), then try again.";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProbeState {
    Clear,
    Occupied,
    Unknown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LegacyState {
    Clear,
    Occupied,
    Unavailable,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LegacyReason {
    None,
    Tray,
    Listener,
    TrayAndListener,
    CheckFailed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LegacyStatus {
    pub state: LegacyState,
    pub reason: LegacyReason,
    pub blocked: bool,
    pub message: &'static str,
}

// Non-debug Cargo profiles (and builds without debug_assertions) always enforce
// the legacy guard; debug profile builds only enforce it when opted in so
// isolated and fixture previews can coexist safely with an installed companion.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn legacy_guard_required(production_flag: bool, debug_profile: bool) -> bool {
    !debug_profile || production_flag
}

pub fn format_mutex_name(username: &str) -> Result<String, ()> {
    if username.is_empty()
        || username.trim().is_empty()
        || username.encode_utf16().count() > 256
        || username
            .chars()
            .any(|ch| ch == '\\' || ch == '/' || ch.is_control())
    {
        return Err(());
    }
    Ok(format!("{LEGACY_MUTEX_PREFIX}{username}"))
}

pub fn classify_mutex_error(code: u32) -> ProbeState {
    match code {
        2 => ProbeState::Clear,    // ERROR_FILE_NOT_FOUND
        5 => ProbeState::Occupied, // ERROR_ACCESS_DENIED
        _ => ProbeState::Unknown,
    }
}

pub fn classify_legacy(mutex: ProbeState, listener: ProbeState) -> LegacyStatus {
    match (mutex, listener) {
        (ProbeState::Clear, ProbeState::Clear) => LegacyStatus {
            state: LegacyState::Clear,
            reason: LegacyReason::None,
            blocked: false,
            message: MSG_NONE,
        },
        (ProbeState::Occupied, ProbeState::Clear) => LegacyStatus {
            state: LegacyState::Occupied,
            reason: LegacyReason::Tray,
            blocked: true,
            message: MSG_TRAY,
        },
        (ProbeState::Occupied, ProbeState::Occupied) => LegacyStatus {
            state: LegacyState::Occupied,
            reason: LegacyReason::TrayAndListener,
            blocked: true,
            message: MSG_TRAY_AND_LISTENER,
        },
        (ProbeState::Clear, ProbeState::Occupied) => LegacyStatus {
            state: LegacyState::Occupied,
            reason: LegacyReason::Listener,
            blocked: true,
            message: MSG_LISTENER,
        },
        _ => LegacyStatus {
            state: LegacyState::Unavailable,
            reason: LegacyReason::CheckFailed,
            blocked: true,
            message: MSG_CHECK_FAILED,
        },
    }
}

// Only a refused connection establishes absence. Never send bytes or credentials
// to an unverified listener.
pub fn check_listener(port: u16, timeout: Duration) -> ProbeState {
    if port == 0 {
        return ProbeState::Unknown;
    }
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    match TcpStream::connect_timeout(&addr, timeout) {
        Ok(_stream) => ProbeState::Occupied,
        Err(err) if err.kind() == ErrorKind::ConnectionRefused => ProbeState::Clear,
        Err(_) => ProbeState::Unknown,
    }
}

#[cfg(windows)]
mod win32 {
    use super::*;
    use std::{ffi::c_void, ptr};

    const SYNCHRONIZE: u32 = 0x0010_0000;
    const ERROR_INSUFFICIENT_BUFFER: u32 = 122;
    const MB_OK: u32 = 0x0000_0000;
    const MB_ICONWARNING: u32 = 0x0000_0030;
    const MB_SETFOREGROUND: u32 = 0x0001_0000;

    #[link(name = "advapi32")]
    extern "system" {
        fn GetUserNameW(lp_buffer: *mut u16, pcb_buffer: *mut u32) -> i32;
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn OpenMutexW(
            dw_desired_access: u32,
            b_inherit_handle: i32,
            lp_name: *const u16,
        ) -> *mut c_void;
        fn CloseHandle(h_object: *mut c_void) -> i32;
        fn GetLastError() -> u32;
    }

    #[link(name = "user32")]
    extern "system" {
        fn MessageBoxW(
            hwnd: *mut c_void,
            lp_text: *const u16,
            lp_caption: *const u16,
            u_type: u32,
        ) -> i32;
    }

    fn to_wide_nul(text: &str) -> Result<Vec<u16>, ()> {
        if text.contains('\0') {
            return Err(());
        }
        Ok(text.encode_utf16().chain(std::iter::once(0)).collect())
    }

    pub(crate) fn current_username() -> Result<String, ()> {
        let mut buf = vec![0u16; 257];
        let mut len = buf.len() as u32;
        // SAFETY: `buf` is valid for `len` UTF-16 code units and `len` is initialized.
        let ok = unsafe { GetUserNameW(buf.as_mut_ptr(), &mut len) };
        if ok == 0 {
            // SAFETY: called immediately after a failing GetUserNameW call on the same thread.
            let err = unsafe { GetLastError() };
            if err != ERROR_INSUFFICIENT_BUFFER || len == 0 || len > 4096 || (len as usize) <= buf.len()
            {
                return Err(());
            }
            buf.resize(len as usize, 0);
            // SAFETY: `buf` now holds `len` writable UTF-16 code units.
            if unsafe { GetUserNameW(buf.as_mut_ptr(), &mut len) } == 0 {
                return Err(());
            }
        }
        let count = len as usize;
        if count == 0 || count > buf.len() || buf[count - 1] != 0 {
            return Err(());
        }
        let units = &buf[..count - 1];
        if units.contains(&0) {
            return Err(());
        }
        String::from_utf16(units).map_err(|_| ())
    }

    pub(crate) fn check_mutex(name: &str) -> ProbeState {
        if name.is_empty() || name.encode_utf16().count() > 320 {
            return ProbeState::Unknown;
        }
        let Ok(wide) = to_wide_nul(name) else {
            return ProbeState::Unknown;
        };
        // SAFETY: `wide` is NUL-terminated. We never acquire or wait on the mutex
        // and never open the companion's `.Activate` event handle.
        let handle = unsafe { OpenMutexW(SYNCHRONIZE, 0, wide.as_ptr()) };
        if !handle.is_null() {
            // SAFETY: `handle` was just returned by OpenMutexW.
            unsafe {
                CloseHandle(handle);
            }
            return ProbeState::Occupied;
        }
        // SAFETY: called immediately after OpenMutexW returned NULL on the same thread.
        let code = unsafe { GetLastError() };
        classify_mutex_error(code)
    }

    pub fn check_production_legacy() -> LegacyStatus {
        let mutex = current_username()
            .and_then(|user| format_mutex_name(&user))
            .map(|name| check_mutex(&name))
            .unwrap_or(ProbeState::Unknown);
        let listener = check_listener(LEGACY_COMPANION_PORT, Duration::from_millis(3500));
        classify_legacy(mutex, listener)
    }

    pub fn show_blocked_dialog(status: &LegacyStatus) {
        let Ok(title) = to_wide_nul("Brightspace Context") else {
            return;
        };
        let Ok(body) = to_wide_nul(status.message) else {
            return;
        };
        // SAFETY: both strings are valid NUL-terminated UTF-16 buffers for the call duration.
        unsafe {
            MessageBoxW(
                ptr::null_mut(),
                body.as_ptr(),
                title.as_ptr(),
                MB_OK | MB_ICONWARNING | MB_SETFOREGROUND,
            );
        }
    }
}

#[cfg(windows)]
pub use win32::{check_production_legacy, show_blocked_dialog};
#[cfg(windows)]
pub(crate) use win32::current_username;

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;
    use std::net::TcpListener;
    use std::sync::mpsc;
    use std::thread;

    #[test]
    fn guard_always_runs_in_release_and_only_when_opted_in_for_debug() {
        assert!(legacy_guard_required(false, false));
        assert!(legacy_guard_required(true, false));
        assert!(legacy_guard_required(true, true));
        assert!(!legacy_guard_required(false, true));
    }

    #[test]
    fn formats_valid_mutex_names_and_rejects_unsafe_accounts() {
        assert_eq!(
            format_mutex_name("student"),
            Ok("Local\\BrightspaceContext.student".into())
        );
        assert_eq!(
            format_mutex_name("Jane Doe"),
            Ok("Local\\BrightspaceContext.Jane Doe".into())
        );
        assert_eq!(
            format_mutex_name("a\u{1F600}b"),
            Ok("Local\\BrightspaceContext.a\u{1F600}b".into())
        );
        assert_eq!(
            format_mutex_name(&"x".repeat(256)),
            Ok(format!("Local\\BrightspaceContext.{}", "x".repeat(256)))
        );
        for bad in [
            "",
            "   ",
            "DOMAIN\\student",
            "student/other",
            "student\0extra",
            "student\n",
            "student\u{0085}",
            &"x".repeat(257),
        ] {
            assert!(format_mutex_name(bad).is_err(), "expected error for {bad:?}");
        }
    }

    #[test]
    fn classifies_mutex_errors_and_legacy_states_safely() {
        assert_eq!(classify_mutex_error(2), ProbeState::Clear);
        assert_eq!(classify_mutex_error(5), ProbeState::Occupied);
        assert_eq!(classify_mutex_error(6), ProbeState::Unknown);
        assert_eq!(classify_mutex_error(0), ProbeState::Unknown);

        let clear = classify_legacy(ProbeState::Clear, ProbeState::Clear);
        assert_eq!(clear.state, LegacyState::Clear);
        assert_eq!(clear.reason, LegacyReason::None);
        assert!(!clear.blocked);
        assert_eq!(clear.message, "");

        let tray = classify_legacy(ProbeState::Occupied, ProbeState::Clear);
        assert_eq!(tray.state, LegacyState::Occupied);
        assert_eq!(tray.reason, LegacyReason::Tray);
        assert!(tray.blocked);
        assert!(tray.message.contains("Exit companion"));

        let both = classify_legacy(ProbeState::Occupied, ProbeState::Occupied);
        assert_eq!(both.reason, LegacyReason::TrayAndListener);
        assert!(both.blocked);
        assert!(both.message.contains("Exit companion"));

        let listener = classify_legacy(ProbeState::Clear, ProbeState::Occupied);
        assert_eq!(listener.reason, LegacyReason::Listener);
        assert!(listener.blocked);
        assert!(listener.message.contains("47653"));

        for pair in [
            (ProbeState::Unknown, ProbeState::Clear),
            (ProbeState::Clear, ProbeState::Unknown),
            (ProbeState::Occupied, ProbeState::Unknown),
            (ProbeState::Unknown, ProbeState::Occupied),
            (ProbeState::Unknown, ProbeState::Unknown),
        ] {
            let status = classify_legacy(pair.0, pair.1);
            assert_eq!(status.state, LegacyState::Unavailable);
            assert_eq!(status.reason, LegacyReason::CheckFailed);
            assert!(status.blocked);
            assert!(status.message.contains("Exit companion"));
        }
    }

    #[test]
    fn listener_probe_detects_occupied_without_sending_bytes_and_clear_when_closed() {
        assert_eq!(check_listener(0, Duration::from_millis(200)), ProbeState::Unknown);
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let (tx, rx) = mpsc::channel();
        let server = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(Duration::from_millis(500)))
                .unwrap();
            let mut buf = [0u8; 16];
            let n = stream.read(&mut buf).unwrap_or(0);
            tx.send(n).unwrap();
        });
        assert_eq!(
            check_listener(port, Duration::from_millis(3500)),
            ProbeState::Occupied
        );
        assert_eq!(rx.recv_timeout(Duration::from_secs(2)).unwrap(), 0);
        server.join().unwrap();
        assert_eq!(
            check_listener(port, Duration::from_millis(3500)),
            ProbeState::Clear
        );
    }

    #[cfg(windows)]
    #[test]
    fn win32_mutex_probe_detects_disposable_mutex_without_acquiring_it() {
        use std::{ffi::c_void, ptr, time::SystemTime};
        #[link(name = "kernel32")]
        extern "system" {
            fn CreateMutexW(
                lp_mutex_attributes: *const c_void,
                b_initial_owner: i32,
                lp_name: *const u16,
            ) -> *mut c_void;
            fn CloseHandle(h_object: *mut c_void) -> i32;
        }
        let nanos = SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let name = format!("Local\\BrightspaceContext.Preview.rust-{}-{nanos}", std::process::id());
        assert_eq!(win32::check_mutex(&name), ProbeState::Clear);
        let wide: Vec<u16> = name.encode_utf16().chain(std::iter::once(0)).collect();
        let handle = unsafe { CreateMutexW(ptr::null(), 0, wide.as_ptr()) };
        assert!(!handle.is_null());
        let observed = win32::check_mutex(&name);
        unsafe {
            CloseHandle(handle);
        }
        assert_eq!(observed, ProbeState::Occupied);
        assert_eq!(win32::check_mutex(&name), ProbeState::Clear);
        assert_eq!(win32::check_mutex("bad\0name"), ProbeState::Unknown);
        assert_eq!(win32::check_mutex(""), ProbeState::Unknown);
    }
}
