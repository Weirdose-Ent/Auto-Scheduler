mod caldav;
mod feed;
mod commands;
mod edit;
mod groups;
mod hosted;
mod invite;
mod metrics;
mod planner;
mod policy;
mod postiz;
mod platform_data;
mod publish;
mod push;
mod snapshot;
mod reauth;
mod reminders;
mod research;
mod retention;
mod shorts;
mod team;

use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, WindowEvent};

/// Brings the main window to the front (from the tray, the shortcut or a second launch).
fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

/// Syncs every group's To-Do list and Timeline with the shared calendar every few minutes.
fn start_calendar_sync(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(60)).await;
            let state = app.state::<commands::AppState>();
            let mut changed = false;
            for g in state.store.list() {
                if caldav::collection_url(&g, "todo").is_some() && caldav::sync_group(&state.store, &g).await.is_ok() {
                    changed = true;
                }
            }
            if changed {
                let _ = app.emit("planner-synced", ());
            }
        }
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec!["--hidden"]),
        ))
        .setup(|app| {
            let root = app.path().app_data_dir()?;
            app.manage(commands::AppState { store: groups::GroupStore::new(root) });
            metrics::start_background_refresh(app.handle().clone());
            start_calendar_sync(app.handle().clone());
            publish::start_background_publish(app.handle().clone());
            reminders::start(app.handle().clone());

            // Menu bar (macOS) / system tray (Windows) icon: one click opens the app.
            let open = MenuItem::with_id(app, "open", "Open Daily Dose", true, None::<&str>)?;
            let new_post = MenuItem::with_id(app, "new-post", "New post…", true, None::<&str>)?;
            let todos = MenuItem::with_id(app, "todos", "Today's To-Dos", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&open, &new_post, &todos, &quit])?;
            TrayIconBuilder::with_id("main")
                .icon(app.default_window_icon().cloned().expect("app icon"))
                .tooltip("Daily Dose")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id().as_ref() {
                    "quit" => app.exit(0),
                    "new-post" => {
                        show_main(app);
                        let _ = app.emit("navigate", "new-post");
                    }
                    "todos" => {
                        show_main(app);
                        let _ = app.emit("navigate", "todo");
                    }
                    _ => show_main(app),
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                        show_main(tray.app_handle());
                    }
                })
                .build(app)?;

            // Started at login: stay in the tray until someone opens it.
            if std::env::args().any(|a| a == "--hidden") {
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.hide();
                }
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            // Closing the window keeps the app in the tray so reminders and refreshes keep running.
            if let WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "main" {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::list_groups,
            commands::get_group,
            commands::save_group,
            commands::delete_group,
            commands::test_connection,
            commands::list_accounts,
            commands::list_posts,
            commands::create_post,
            commands::delete_post,
            commands::edit_post,
            commands::post_media,
            commands::upload_media,
            commands::export_phone_site,
            publish::phone_site_settings,
            publish::save_phone_site_settings,
            publish::publish_phone_site,
            commands::retry_post,
            commands::retried_posts,
            commands::account_analytics,
            commands::post_analytics,
            commands::show_window,
            planner::list_todos,
            planner::save_todo,
            planner::link_post,
            team::get_team,
            team::save_team,
            team::set_post_project,
            team::team_file,
            team::calendar_link,
            planner::delete_todo,
            planner::list_timeline,
            planner::save_timeline_item,
            planner::delete_timeline_item,
            metrics::refresh_analytics,
            metrics::post_metrics_table,
            metrics::account_history,
            metrics::analytics_overview,
            metrics::export_posts_csv,
            platform_data::delete_platform_data,
            reauth::reauth_status,
            reauth::mark_reconnected,
            caldav::sync_planner,
            research::research_saved,
            research::research_refresh,
            shorts::shorts_settings,
            shorts::save_shorts_settings,
            shorts::check_shorts,
            shorts::run_shorts,
            shorts::caption_styles,
            shorts::caption_style_json,
            shorts::caption_fonts,
            shorts::preview_caption_style,
            shorts::save_caption_style,
            shorts::delete_caption_style,
            shorts::install_pillow,
            policy::policy_status,
            invite::create_invite,
            invite::accept_invite,
            hosted::hosted_url,
            hosted::hosted_host,
            hosted::hosted_join,
            hosted::hosted_group,
            hosted::hosted_invite,
            hosted::hosted_remove_person,
            hosted::hosted_connect,
            policy::accept_policy,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
