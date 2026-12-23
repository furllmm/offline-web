//! Offline Web — Core Rust Backend Library for Tauri 2

pub mod commands;
pub mod importer;
pub mod nearby;
pub mod security;
pub mod services;
pub mod storage;
pub mod youtube;

use commands::AppState;
use importer::CancelRegistry;
use nearby::NearbyRuntimeState;
use std::sync::{Arc, Mutex};
use storage::DesktopStorage;
use tauri::http::{header, Response};
use tauri::{Manager, RunEvent};

#[tauri::command]
fn check_system_storage(state: tauri::State<'_, AppState>) -> serde_json::Value {
    let guard = state.storage.lock();
    match guard {
        Ok(storage) => serde_json::json!({
            "status": "ready",
            "storagePath": storage.root_dir.to_string_lossy(),
            "dbPath": storage.db_path.to_string_lossy(),
            "fts5Enabled": true
        }),
        Err(err) => serde_json::json!({
            "status": "error",
            "error": err.to_string()
        }),
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .register_uri_scheme_protocol("owasset", |ctx, request| {
            let state = ctx.app_handle().state::<AppState>();
            let (status, mime, csp, body) = match state.storage.lock() {
                Ok(storage) => services::serve_game_asset(&storage, request.uri().path()),
                Err(_) => (
                    500,
                    "text/plain; charset=utf-8",
                    "default-src 'none';".to_string(),
                    b"Storage lock error".to_vec(),
                ),
            };
            Response::builder()
                .status(status)
                .header(header::CONTENT_TYPE, mime)
                .header(header::CACHE_CONTROL, "no-store")
                .header("X-Content-Type-Options", "nosniff")
                .header("Content-Security-Policy", csp)
                .body(body)
                .unwrap_or_else(|_| {
                    Response::builder()
                        .status(500)
                        .body(b"Protocol response error".to_vec())
                        .expect("static error response")
                })
        })
        .setup(|app| {
            // Strictly require OS app data directory — never silently fall back to cwd.
            let base_dir = app
                .path()
                .app_data_dir()
                .map_err(|e| Box::<dyn std::error::Error>::from(format!(
                    "Unable to resolve application data directory: {}",
                    e
                )))?
                .join("OfflineWeb");

            let desktop_storage = DesktopStorage::new(base_dir)
                .map_err(|e| Box::<dyn std::error::Error>::from(e.to_string()))?;

            // Recovery: clean orphaned temp files and convert interrupted running jobs to paused.
            let _ = desktop_storage.cleanup_incomplete_imports();
            let _ = importer::recover_interrupted_jobs(&desktop_storage);

            app.manage(AppState {
                storage: Arc::new(Mutex::new(desktop_storage)),
                cancels: Arc::new(CancelRegistry::default()),
                nearby: Arc::new(Mutex::new(NearbyRuntimeState::default())),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            check_system_storage,
            // Storage
            commands::storage_list_items,
            commands::storage_get_item,
            commands::storage_save_item,
            commands::storage_toggle_favorite,
            commands::storage_update_metadata,
            commands::storage_get_stats,
            commands::storage_search_with_snippets,
            commands::storage_export_portable,
            commands::storage_list_item_versions,
            commands::storage_cleanup_incomplete_imports,
            commands::storage_delete_item,
            commands::storage_check_integrity,
            commands::storage_rebuild_catalog,
            commands::storage_find_duplicates,
            // Importer & Queue
            commands::importer_inspect_url,
            commands::importer_fetch_url,
            commands::importer_import_url,
            commands::importer_import_file,
            commands::importer_inspect_wiki,
            commands::importer_import_wiki,
            commands::queue_list_jobs,
            commands::queue_pause_job,
            commands::queue_resume_job,
            commands::queue_cancel_job,
            commands::queue_retry_job,
            // YouTube
            commands::youtube_detect_ytdlp,
            commands::youtube_update_ytdlp,
            commands::youtube_archive,
            commands::youtube_cancel_archive,
            commands::youtube_get_comments,
            // Nearby LAN
            commands::nearby_get_status,
            commands::nearby_set_mode,
            commands::nearby_rotate_pin,
            commands::nearby_pair_device,
            commands::nearby_rotate_token,
            commands::nearby_revoke_device,
            commands::nearby_list_transfers,
            commands::nearby_request_transfer,
            commands::nearby_approve_transfer,
            commands::nearby_reject_transfer,
            commands::nearby_cancel_transfer,
            commands::nearby_pull_transfer,
            // Media Providers
            commands::media_list_providers,
            commands::media_search_stock,
            commands::media_set_provider_key,
            commands::media_clear_provider_key,
            // Update Watcher
            commands::updates_check_all,
            commands::updates_check_item,
            commands::updates_set_tracking,
            commands::updates_remove_tracking,
            commands::updates_list_tracking,
            commands::updates_list_history,
            // Web Game Player
            commands::player_ruffle_status,
            commands::player_dispose_session,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Offline Web tauri application");

    let shutdown_done = std::sync::atomic::AtomicBool::new(false);
    app.run(move |handle, event| {
        if matches!(event, RunEvent::ExitRequested { .. } | RunEvent::Exit) {
            if shutdown_done.swap(true, std::sync::atomic::Ordering::SeqCst) {
                return;
            }
            let state = handle.state::<AppState>();
            state.cancels.cancel_all();
            if let Ok(mut nb) = state.nearby.lock() {
                nb.stop_server();
            }
            if let Ok(storage) = state.storage.lock() {
                let _ = storage.cleanup_incomplete_imports();
                let _ = importer::recover_interrupted_jobs(&storage);
            }
        }
    });
}
