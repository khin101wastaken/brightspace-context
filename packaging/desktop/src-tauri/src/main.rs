#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod status;
mod lifecycle;
mod legacy;
mod production;

use std::sync::{atomic::{AtomicBool, Ordering}, Arc, Mutex};
use std::thread::JoinHandle;
use tauri::{Manager, RunEvent};

fn main() -> std::process::ExitCode {
    let production_flag = std::env::args_os().any(|arg| arg == "--production-guard");
    let debug_profile = cfg!(all(debug_assertions, brightspace_debug_profile));
    let production_mode = legacy::legacy_guard_required(production_flag, debug_profile);
    let stop_activation = Arc::new(AtomicBool::new(false));
    #[cfg(windows)]
    let (bridge, single_instance) = if production_mode {
        use production::win32::{self, CompanionOwner, SingleInstanceOutcome};
        let background_arg = std::env::args_os().any(|arg| arg == "--background");
        let instance = match win32::acquire_single_instance(background_arg) {
            SingleInstanceOutcome::Primary(guard) => guard,
            SingleInstanceOutcome::ActivatedExisting => return std::process::ExitCode::SUCCESS,
            SingleInstanceOutcome::Failed => {
                win32::show_error_dialog("Brightspace Context could not initialize its desktop instance guard.");
                return std::process::ExitCode::from(1);
            }
        };
        let status = legacy::check_production_legacy();
        if status.blocked {
            legacy::show_blocked_dialog(&status);
            return std::process::ExitCode::from(2);
        }
        let exe_dir = match std::env::current_exe().ok().and_then(|p| p.parent().map(std::path::Path::to_path_buf)) {
            Some(dir) => dir,
            None => {
                win32::show_error_dialog("Brightspace Context could not locate its installation directory.");
                return std::process::ExitCode::from(3);
            }
        };
        let prefs_dir = match win32::default_prefs_dir() {
            Ok(dir) => dir,
            Err(_) => {
                win32::show_error_dialog("Brightspace Context could not resolve the desktop preferences directory.");
                return std::process::ExitCode::from(3);
            }
        };
        let owner = match CompanionOwner::start(&exe_dir, prefs_dir) {
            Ok(owner) => Arc::new(owner),
            Err("missing_runtime") => {
                win32::show_error_dialog("Brightspace Context could not find its bundled companion runtime. Reinstall the app and try again.");
                return std::process::ExitCode::from(3);
            }
            Err(_) => {
                win32::show_error_dialog("Brightspace Context could not start its local companion.");
                return std::process::ExitCode::from(3);
            }
        };
        (status::Bridge::new_production(owner), Some(instance))
    } else {
        (status::Bridge::new_non_production(), None)
    };
    #[cfg(not(windows))]
    let bridge = {
        let _ = production_mode;
        status::Bridge::new_non_production()
    };
    let stop_for_setup = Arc::clone(&stop_activation);
    let activation_thread: Arc<Mutex<Option<JoinHandle<()>>>> = Arc::new(Mutex::new(None));
    let activation_slot = Arc::clone(&activation_thread);
    #[cfg(windows)]
    let waiter = single_instance.as_ref().map(production::win32::SingleInstance::waiter);
    let app = tauri::Builder::default()
        .manage(bridge)
        .manage(lifecycle::Background::default())
        .setup(move |app| {
            lifecycle::setup(app)?;
            #[cfg(windows)]
            if let Some(waiter) = waiter {
                let handle = app.handle().clone();
                let join = std::thread::spawn(move || {
                    while !stop_for_setup.load(Ordering::SeqCst) {
                        if waiter.wait(250) && !stop_for_setup.load(Ordering::SeqCst) {
                            lifecycle::restore_main_window(&handle);
                        }
                    }
                });
                if let Ok(mut slot) = activation_slot.lock() {
                    *slot = Some(join);
                }
            }
            #[cfg(not(windows))]
            let _ = (stop_for_setup, activation_slot);
            Ok(())
        })
        .on_window_event(lifecycle::window_event)
        .invoke_handler(tauri::generate_handler![
            status::app_mode, status::companion_status, status::demo_catalog, status::demo_registration,
            status::demo_retrieval, status::retrieval_state, status::controls_state,
            status::set_analytics, status::set_exports, status::set_sync_schedule, status::check_update,
            status::startup_state, status::set_startup, status::open_setup_guide,
            status::pairing_code, status::codex_registration,
            status::workspace_snapshot, status::workspace_sync,
            status::workspace_request_action, status::workspace_cancel_request,
            status::workspace_preview,
            lifecycle::background_state, lifecycle::set_background, lifecycle::quit_preview
        ])
        .build(tauri::generate_context!())
        .expect("Could not launch desktop app");
    let stop_for_exit = Arc::clone(&stop_activation);
    app.run(move |handle, event| {
        if let RunEvent::Exit = event {
            stop_for_exit.store(true, Ordering::SeqCst);
            handle.state::<status::Bridge>().shutdown();
        }
    });
    stop_activation.store(true, Ordering::SeqCst);
    if let Ok(mut slot) = activation_thread.lock() {
        if let Some(join) = slot.take() {
            let _ = join.join();
        }
    }
    #[cfg(windows)]
    drop(single_instance);
    std::process::ExitCode::SUCCESS
}
