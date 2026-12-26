mod background;
mod best_times;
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

use tauri::{AppHandle, Emitter, Manager, RunEvent, WindowEvent};

/// Syncs every group's To-Do list and Timeline with the shared calendar every few minutes.
fn start_calendar_sync(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let mut minute = 0u32;
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(60)).await;
            minute += 1;
            // Every minute while someone is looking, every five from the tray.
            if minute % 5 != 0 && !background::in_view(&app) {
                continue;
            }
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
        // First: opening the app again shows the one already in the tray, instead of a second
        // copy that would send every notification twice.
        .plugin(tauri_plugin_single_instance::init(|app, args, _| {
            if !args.iter().any(|a| a == background::HIDDEN_ARG) {
                background::show_main(app);
            }
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec![background::HIDDEN_ARG]),
        ))
        .setup(|app| {
            let root = app.path().app_data_dir()?;
            app.manage(background::Background::default());
            app.manage(commands::AppState { store: groups::GroupStore::new(root) });
            metrics::start_background_refresh(app.handle().clone());
            start_calendar_sync(app.handle().clone());
            publish::start_background_publish(app.handle().clone());
            reminders::start(app.handle().clone());

            background::setup(app)?;
            Ok(())
        })
        .on_window_event(|window, event| {
            // Closing the window keeps the app in the tray so reminders and refreshes keep running.
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                background::closed(window);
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
            background::take_destination,
            background::rest_window,
            background::set_shortcut,
            reminders::notification_settings,
            reminders::save_notification_settings,
            reminders::test_notification,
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
        .build(tauri::generate_context!())
        .expect("error while running tauri application")
        .run(|_app, event| match event {
            // No window left isn't a reason to stop: only Quit (or an update's restart) is.
            RunEvent::ExitRequested { code: None, api, .. } => api.prevent_exit(),
            // Clicking the Dock or Finder icon while it's in the menu bar.
            #[cfg(target_os = "macos")]
            RunEvent::Reopen { .. } => background::show_main(_app),
            _ => {}
        });
}
