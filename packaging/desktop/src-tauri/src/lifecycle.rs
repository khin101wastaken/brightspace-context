use crate::status::Bridge;
use std::sync::{atomic::{AtomicBool, Ordering}, Mutex};
use tauri::{
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
    App, AppHandle, Manager, State, Window, WindowEvent,
};

#[derive(Default)]
pub struct Background {
    enabled: AtomicBool,
    ready: AtomicBool,
    update: Mutex<()>,
}

const TRAY: &str = "isolated-preview";

pub fn setup(app: &mut App) -> Result<(), Box<dyn std::error::Error>> {
    if !app.state::<Bridge>().isolated() {
        return Ok(());
    }
    let open = MenuItem::with_id(app, "open", "Open preview", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit preview", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &quit])?;
    let icon = app.default_window_icon().ok_or("Missing preview icon")?.clone();
    let tray = TrayIconBuilder::with_id(TRAY)
        .icon(icon)
        .menu(&menu)
        .tooltip("Brightspace Context · Isolated preview")
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open" => {
                eprintln!("Tray selected: Open preview");
                if let Some(window) = app.get_webview_window("main") {
                    if window.show().is_err() {
                        eprintln!("Tray could not show the preview window");
                        return;
                    }
                    let _ = window.unminimize();
                    let _ = window.set_focus();
                } else {
                    eprintln!("Tray could not find the preview window");
                }
            }
            "quit" => {
                eprintln!("Tray selected: Quit preview");
                app.exit(0);
            }
            _ => {}
        })
        .build(app)?;
    let state = app.state::<Background>();
    let initial = app.state::<Bridge>().background(None);
    let enabled = initial == Ok(true);
    tray.set_visible(enabled)?;
    state.enabled.store(enabled, Ordering::SeqCst);
    state.ready.store(initial.is_ok(), Ordering::SeqCst);
    Ok(())
}

#[tauri::command]
pub fn background_state(state: State<'_, Background>) -> Result<bool, &'static str> {
    if !state.ready.load(Ordering::SeqCst) {
        return Err("unavailable");
    }
    Ok(state.enabled.load(Ordering::SeqCst))
}

#[tauri::command]
pub async fn set_background(app: AppHandle, enabled: bool) -> Result<(), &'static str> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<Background>();
        let _guard = state.update.try_lock().map_err(|_| "unavailable")?;
        let previous = background_state(app.state())?;
        if previous == enabled {
            return Ok(());
        }
        let tray = app.tray_by_id(TRAY).ok_or("unavailable")?;
        tray.set_visible(enabled).map_err(|_| "unavailable")?;
        if app.state::<Bridge>().background(Some(enabled)).is_err() {
            if tray.set_visible(previous).is_err() {
                state.enabled.store(false, Ordering::SeqCst);
                state.ready.store(false, Ordering::SeqCst);
            }
            return Err("unavailable");
        }
        state.enabled.store(enabled, Ordering::SeqCst);
        Ok(())
    }).await.map_err(|_| "unavailable")?
}

pub fn window_event(window: &Window, event: &WindowEvent) {
    if let WindowEvent::CloseRequested { api, .. } = event {
        if window.state::<Background>().enabled.load(Ordering::SeqCst) && window.hide().is_ok() {
            api.prevent_close();
        }
    }
}

#[tauri::command]
pub fn quit_preview(app: AppHandle, bridge: State<'_, Bridge>) -> Result<(), &'static str> {
    if !bridge.isolated() {
        return Err("unavailable");
    }
    app.exit(0);
    Ok(())
}
