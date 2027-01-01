#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod status;
mod lifecycle;
mod legacy;

fn main() -> std::process::ExitCode {
    #[cfg(windows)]
    {
        let production_flag = std::env::args_os().any(|arg| arg == "--production-guard");
        let debug_profile = cfg!(all(debug_assertions, brightspace_debug_profile));
        if legacy::legacy_guard_required(production_flag, debug_profile) {
            let status = legacy::check_production_legacy();
            if status.blocked {
                legacy::show_blocked_dialog(&status);
                return std::process::ExitCode::from(2);
            }
        }
    }
    tauri::Builder::default()
        .manage(status::Bridge::new())
        .manage(lifecycle::Background::default())
        .setup(lifecycle::setup)
        .on_window_event(lifecycle::window_event)
        .invoke_handler(tauri::generate_handler![
            status::companion_status, status::demo_catalog, status::demo_registration, status::demo_retrieval,
            status::retrieval_state,
            lifecycle::background_state, lifecycle::set_background, lifecycle::quit_preview
        ])
        .run(tauri::generate_context!())
        .expect("Could not launch desktop preview");
    std::process::ExitCode::SUCCESS
}
