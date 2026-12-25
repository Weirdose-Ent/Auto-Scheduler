//! Living in the tray (Windows) / menu bar (Mac): opening and resting the window,
//! the keyboard shortcut, and starting with the computer.
//!
//! Almost all the memory and processor time the app uses belongs to its window (it's a
//! web page). So the window only exists when someone wants it: starting at login doesn't
//! make one, and a closed window is let go after a while. Notifications, sync and
//! refreshes run without it.

use crate::commands::AppState;
use serde::Serialize;
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{App, AppHandle, Emitter, Manager, State, WebviewWindowBuilder};
use tauri_plugin_autostart::ManagerExt;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};
use tauri_plugin_notification::NotificationExt;

pub const HIDDEN_ARG: &str = "--hidden";
const WINDOW: &str = "main";
const SHORTCUT: &str = "CommandOrControl+Shift+Space";
const SHORTCUT_FILE: &str = "shortcut.json";
const AUTOSTART_FILE: &str = "autostart-offered.json";
/// How long a closed window is kept ready before its memory is given back.
const REST_AFTER: Duration = Duration::from_secs(10 * 60);

/// A screen to open, and in which group (None: the one already picked).
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Destination {
    pub to: String,
    pub group_id: Option<String>,
}

#[derive(Default)]
pub struct Background {
    /// Where a window that is still loading should go once it's ready.
    pending: Mutex<Option<Destination>>,
    /// Goes up each time the window is opened or closed, so an old rest timer knows to stop.
    turn: AtomicU64,
}

/// Brings the window to the front, making it if there isn't one.
pub fn show_main(app: &AppHandle) {
    app.state::<Background>().turn.fetch_add(1, Ordering::SeqCst);
    #[cfg(target_os = "macos")]
    let _ = app.set_activation_policy(tauri::ActivationPolicy::Regular);
    if let Some(w) = app.get_webview_window(WINDOW) {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
        return;
    }
    // Making a window from inside an event handler can lock up on Windows, so do it on another thread.
    let app = app.clone();
    std::thread::spawn(move || {
        if let Err(e) = create_window(&app) {
            eprintln!("open window: {e}");
        }
    });
}

/// Opens the window on a given screen.
pub fn open_at(app: &AppHandle, to: &str, group_id: Option<String>) {
    let dest = Destination { to: to.into(), group_id };
    // A window that's still loading picks this up with `take_destination`; a loaded one hears the event.
    *app.state::<Background>().pending.lock().unwrap() = Some(dest.clone());
    show_main(app);
    let _ = app.emit("navigate", dest);
}

/// The screen the window was opened for, once.
#[tauri::command]
pub fn take_destination(background: State<Background>) -> Option<Destination> {
    background.pending.lock().unwrap().take()
}

fn create_window(app: &AppHandle) -> tauri::Result<()> {
    if app.get_webview_window(WINDOW).is_some() {
        return Ok(());
    }
    let config = app.config().app.windows.iter().find(|w| w.label == WINDOW).cloned().expect("main window config");
    let w = WebviewWindowBuilder::from_config(app, &config)?.build()?;
    let _ = w.set_focus();
    Ok(())
}

/// The window's close button: tuck it away, and let it go if it isn't opened again soon.
pub fn closed(window: &tauri::Window) {
    if window.label() != WINDOW {
        return;
    }
    let _ = window.hide();
    let app = window.app_handle().clone();
    #[cfg(target_os = "macos")]
    let _ = app.set_activation_policy(tauri::ActivationPolicy::Accessory);
    let turn = app.state::<Background>().turn.fetch_add(1, Ordering::SeqCst) + 1;
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(REST_AFTER).await;
            if app.state::<Background>().turn.load(Ordering::SeqCst) != turn || app.get_webview_window(WINDOW).is_none() {
                return;
            }
            // The page answers with `rest_window` unless something is unfinished; if so, ask again later.
            let _ = app.emit("may-rest", turn);
        }
    });
}

/// The page has nothing unfinished: give its memory back.
#[tauri::command]
pub fn rest_window(app: AppHandle, background: State<Background>, turn: u64) {
    if background.turn.load(Ordering::SeqCst) != turn {
        return; // opened again in the meantime
    }
    if let Some(w) = app.get_webview_window(WINDOW) {
        let _ = w.destroy();
    }
}

/// Is someone looking at the app? Used to do less while they aren't.
pub fn in_view(app: &AppHandle) -> bool {
    app.get_webview_window(WINDOW).is_some_and(|w| w.is_visible().unwrap_or(true))
}

fn use_shortcut(app: &AppHandle, on: bool) -> Result<(), String> {
    let keys = app.global_shortcut();
    let registered = keys.is_registered(SHORTCUT);
    if on && !registered {
        keys.on_shortcut(SHORTCUT, |app, _, e| {
            if e.state == ShortcutState::Pressed {
                show_main(app);
            }
        })
        .map_err(|e| e.to_string())?;
    } else if !on && registered {
        keys.unregister(SHORTCUT).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Turns "open from anywhere" on or off. It works without the window, so it lives here.
#[tauri::command(async)]
pub fn set_shortcut(app: AppHandle, enabled: bool) -> Result<(), String> {
    app.state::<AppState>().store.write_app_file(SHORTCUT_FILE, &enabled)?;
    use_shortcut(&app, enabled)
}

/// Turns "open at login" on the first time this version runs: without it, notifications stop
/// at every restart until someone opens the app. Only once, so switching it off in Settings sticks.
fn offer_autostart(app: &AppHandle) {
    let store = &app.state::<AppState>().store;
    if cfg!(debug_assertions) || store.read_app_file::<bool>(AUTOSTART_FILE).is_some() {
        return;
    }
    if app.autolaunch().enable().is_ok() {
        let _ = store.write_app_file(AUTOSTART_FILE, &true);
    }
}

pub fn setup(app: &mut App) -> tauri::Result<()> {
    let handle = app.handle().clone();
    let open = MenuItem::with_id(app, "open", "Open Daily Dose", true, None::<&str>)?;
    let new_post = MenuItem::with_id(app, "new-post", "New post…", true, None::<&str>)?;
    let todos = MenuItem::with_id(app, "todos", "Today's To-Dos", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit (stops notifications)", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &new_post, &todos, &quit])?;
    TrayIconBuilder::with_id("main")
        .icon(app.default_window_icon().cloned().expect("app icon"))
        .tooltip("Daily Dose")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "quit" => app.exit(0),
            "new-post" => open_at(app, "new-post", None),
            "todos" => open_at(app, "todo", None),
            _ => show_main(app),
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                show_main(tray.app_handle());
            }
        })
        .build(app)?;

    // Clicking a notification opens the screen it's about.
    let for_clicks = handle.clone();
    let _ = app.notification().on_action(move |a| {
        let text = |k: &str| a.notification()?.extra().get(k)?.as_str().map(String::from);
        open_at(&for_clicks, &text("to").unwrap_or_else(|| "schedule".into()), text("group"));
    });

    if let Err(e) = use_shortcut(&handle, handle.state::<AppState>().store.read_app_file(SHORTCUT_FILE).unwrap_or(true)) {
        eprintln!("shortcut: {e}"); // another app has it; Settings says so when it's switched on
    }
    offer_autostart(&handle);

    // Started at login: just the icon, no window, until someone opens it.
    if std::env::args().any(|a| a == HIDDEN_ARG) {
        #[cfg(target_os = "macos")]
        app.set_activation_policy(tauri::ActivationPolicy::Accessory);
        Ok(())
    } else {
        create_window(&handle)
    }
}
