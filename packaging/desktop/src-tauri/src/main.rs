#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod status;
mod lifecycle;

fn main() {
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
}
