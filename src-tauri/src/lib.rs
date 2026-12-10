mod commands;
mod groups;
mod postiz;

use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let root = app.path().app_data_dir()?;
            app.manage(commands::AppState { store: groups::GroupStore::new(root) });
            Ok(())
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
            commands::upload_media,
            commands::retry_post,
            commands::retried_posts,
            commands::account_analytics,
            commands::post_analytics,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
