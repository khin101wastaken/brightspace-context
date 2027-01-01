use crate::production::AppMode;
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
const PROD_TRAY: &str = "brightspace-context";

fn active_tray_id(mode: AppMode) -> Option<&'static str> {
    match mode {
        AppMode::Isolated => Some(TRAY),
        AppMode::Production => Some(PROD_TRAY),
        AppMode::Fixture => None,
    }
}

pub fn restore_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        if window.show().is_err() {
            eprintln!("Tray could not show the window");
            return;
        }
        let _ = window.unminimize();
        let _ = window.set_focus();
    } else {
        eprintln!("Tray could not find the main window");
    }
}

pub fn setup(app: &mut App) -> Result<(), Box<dyn std::error::Error>> {
    let mode = app.state::<Bridge>().mode();
    let Some(tray_id) = active_tray_id(mode) else {
        return Ok(());
    };
    let icon = app.default_window_icon().ok_or("Missing tray icon")?.clone();
    let menu = if mode == AppMode::Production {
        let open = MenuItem::with_id(app, "open", "Open Brightspace Context", true, None::<&str>)?;
        let guide = MenuItem::with_id(app, "guide", "Setup guide", true, None::<&str>)?;
        let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
        Menu::with_items(app, &[&open, &guide, &quit])?
    } else {
        let open = MenuItem::with_id(app, "open", "Open preview", true, None::<&str>)?;
        let quit = MenuItem::with_id(app, "quit", "Quit preview", true, None::<&str>)?;
        Menu::with_items(app, &[&open, &quit])?
    };
    let tooltip = if mode == AppMode::Production {
        "Brightspace Context"
    } else {
        "Brightspace Context · Isolated preview"
    };
    let tray = TrayIconBuilder::with_id(tray_id)
        .icon(icon)
        .menu(&menu)
        .tooltip(tooltip)
        .on_menu_event(move |app, event| match event.id().as_ref() {
            "open" => {
                if mode == AppMode::Isolated {
                    eprintln!("Tray selected: Open preview");
                }
                restore_main_window(app);
            }
            "guide" => {
                #[cfg(windows)]
                {
                    let _ = crate::production::win32::open_setup_guide_in_browser();
                }
            }
            "quit" => {
                if mode == AppMode::Isolated {
                    eprintln!("Tray selected: Quit preview");
                }
                app.exit(0);
            }
            _ => {}
        })
        .build(app)?;
    let state = app.state::<Background>();
    let initial = app.state::<Bridge>().background(None);
    let enabled = initial == Ok(true);
    tray.set_visible(mode == AppMode::Production || enabled)?;
    state.enabled.store(enabled, Ordering::SeqCst);
    state.ready.store(initial.is_ok(), Ordering::SeqCst);
    if mode == AppMode::Production
        && enabled
        && std::env::args_os().any(|arg| arg == "--background")
    {
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.hide();
        }
    }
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
        let mode = app.state::<Bridge>().mode();
        let tray_id = active_tray_id(mode).ok_or("unavailable")?;
        let state = app.state::<Background>();
        let _guard = state.update.try_lock().map_err(|_| "unavailable")?;
        let previous = background_state(app.state())?;
        if previous == enabled {
            return Ok(());
        }
        let tray = app.tray_by_id(tray_id).ok_or("unavailable")?;
        if mode == AppMode::Isolated {
            tray.set_visible(enabled).map_err(|_| "unavailable")?;
        }
        if app.state::<Bridge>().background(Some(enabled)).is_err() {
            if mode == AppMode::Isolated && tray.set_visible(previous).is_err() {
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
    if bridge.mode() == AppMode::Fixture {
        return Err("unavailable");
    }
    app.exit(0);
    Ok(())
}
