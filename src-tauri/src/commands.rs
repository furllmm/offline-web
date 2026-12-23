//! Tauri 2 IPC Commands bridging React frontend service interfaces to Rust core services.

use crate::importer::{
    self, CancelRegistry, ImportQueueJob, UrlImportRequest, UrlImportResponse,
    UrlInspectionResult, WikiImportRequest, WikiInspectResult,
};
use crate::nearby::{
    self, NearbyPairRequest, NearbyPairResponse, NearbyRuntimeState, NearbyStatus,
    NearbyTokenRotationResponse, NearbyTransferRecord, NearbyTransferRequestInput,
};
use crate::services::{
    self, RuffleStatus, StockProviderStatus, StockSearchResponse, UpdateCheckHistoryRecord,
    UpdateCheckResult, UpdateTrackingConfig,
};
use crate::storage::{
    ArchiveItem, DesktopStorage, FileImportRequest, ImportOperationResult, IntegrityCheckResult,
    ItemVersionRecord, MetadataPatch, SearchSnippetResult, StorageStats, TempCleanupResult,
};
use crate::youtube::{self, YouTubeArchiveRequest, YouTubeArchiveResponse, YtDlpStatus, YtDlpUpdateResult};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use tauri::State;

pub struct AppState {
    pub storage: Arc<Mutex<DesktopStorage>>,
    pub cancels: Arc<CancelRegistry>,
    pub nearby: Arc<Mutex<NearbyRuntimeState>>,
}

// --- Storage Commands ---

#[tauri::command]
pub fn storage_list_items(
    state: State<'_, AppState>,
    search_query: Option<String>,
) -> Result<Vec<ArchiveItem>, String> {
    let storage = state.storage.lock().map_err(|e| e.to_string())?;
    storage
        .list_items(search_query.as_deref())
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn storage_get_item(
    state: State<'_, AppState>,
    id: String,
) -> Result<Option<ArchiveItem>, String> {
    let storage = state.storage.lock().map_err(|e| e.to_string())?;
    storage.get_item(&id).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn storage_save_item(state: State<'_, AppState>, item: ArchiveItem) -> Result<(), String> {
    let storage = state.storage.lock().map_err(|e| e.to_string())?;
    storage.save_item(&item).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn storage_toggle_favorite(state: State<'_, AppState>, id: String) -> Result<bool, String> {
    let storage = state.storage.lock().map_err(|e| e.to_string())?;
    storage.toggle_favorite(&id).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn storage_update_metadata(
    state: State<'_, AppState>,
    id: String,
    patch: MetadataPatch,
) -> Result<ArchiveItem, String> {
    let storage = state.storage.lock().map_err(|e| e.to_string())?;
    storage
        .update_metadata(&id, &patch)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn storage_get_stats(state: State<'_, AppState>) -> Result<StorageStats, String> {
    let storage = state.storage.lock().map_err(|e| e.to_string())?;
    storage.get_stats().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn storage_search_with_snippets(
    state: State<'_, AppState>,
    query: String,
) -> Result<Vec<SearchSnippetResult>, String> {
    let storage = state.storage.lock().map_err(|e| e.to_string())?;
    storage
        .search_with_snippets(&query)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn storage_export_portable(
    state: State<'_, AppState>,
    id: String,
) -> Result<serde_json::Value, String> {
    let storage = state.storage.lock().map_err(|e| e.to_string())?;
    storage.export_portable(&id).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn storage_list_item_versions(
    state: State<'_, AppState>,
    id: String,
) -> Result<Vec<ItemVersionRecord>, String> {
    let storage = state.storage.lock().map_err(|e| e.to_string())?;
    storage.list_item_versions(&id).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn storage_cleanup_incomplete_imports(
    state: State<'_, AppState>,
) -> Result<TempCleanupResult, String> {
    let storage = state.storage.lock().map_err(|e| e.to_string())?;
    storage
        .cleanup_incomplete_imports()
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn storage_delete_item(state: State<'_, AppState>, id: String) -> Result<bool, String> {
    let storage = state.storage.lock().map_err(|e| e.to_string())?;
    storage.delete_item(&id).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn storage_check_integrity(
    state: State<'_, AppState>,
) -> Result<IntegrityCheckResult, String> {
    let storage = state.storage.lock().map_err(|e| e.to_string())?;
    storage.check_integrity().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn storage_rebuild_catalog(state: State<'_, AppState>) -> Result<usize, String> {
    let storage = state.storage.lock().map_err(|e| e.to_string())?;
    storage
        .rebuild_catalog_from_manifests()
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn storage_find_duplicates(
    state: State<'_, AppState>,
) -> Result<HashMap<String, Vec<String>>, String> {
    let storage = state.storage.lock().map_err(|e| e.to_string())?;
    storage.find_duplicates().map_err(|e| e.to_string())
}

// --- Universal Importer & Queue Commands ---

#[tauri::command]
pub async fn importer_inspect_url(url: String) -> Result<UrlInspectionResult, String> {
    Ok(importer::inspect_url(&url).await)
}

#[tauri::command]
pub async fn importer_fetch_url(url: String) -> Result<String, String> {
    let (bytes, _, _) = importer::safe_fetch_bytes(&url, 25 * 1024 * 1024).await?;
    Ok(String::from_utf8_lossy(&bytes).to_string())
}

#[tauri::command]
pub async fn importer_import_url(
    state: State<'_, AppState>,
    request: UrlImportRequest,
) -> Result<UrlImportResponse, String> {
    if request.queued {
        let req_json = serde_json::to_string(&request).map_err(|e| e.to_string())?;
        let title = request
            .title
            .clone()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| request.url.clone());
        let job = {
            let storage = state.storage.lock().map_err(|e| e.to_string())?;
            importer::enqueue_job(&storage, &title, "url", &request.url, Some(&req_json), true)?
        };
        let storage_arc = state.storage.clone();
        let cancels = state.cancels.clone();
        let job_id = job.job_id.clone();
        tauri::async_runtime::spawn(async move {
            run_queued_url_job(storage_arc, cancels, job_id, request).await;
        });
        return Ok(UrlImportResponse {
            items: None,
            job: Some(job),
            warnings: Vec::new(),
        });
    }

    let (bytes, content_type, final_url) =
        importer::safe_fetch_bytes(&request.url, 25 * 1024 * 1024).await?;
    let storage = state.storage.lock().map_err(|e| e.to_string())?;
    let item = importer::build_archive_item_from_url(
        &storage,
        &request,
        &final_url,
        content_type.as_deref(),
        &bytes,
    )?;
    Ok(UrlImportResponse {
        items: Some(vec![item]),
        job: None,
        warnings: Vec::new(),
    })
}

async fn run_queued_url_job(
    storage_arc: Arc<Mutex<DesktopStorage>>,
    cancels: Arc<CancelRegistry>,
    job_id: String,
    request: UrlImportRequest,
) {
    let Some(cancel_flag) = cancels.try_register(&job_id) else {
        return;
    };
    if let Ok(storage) = storage_arc.lock() {
        let _ = importer::update_queue_job(
            &storage,
            &job_id,
            "running",
            10,
            0,
            None,
            0.0,
            "Fetching URL",
            None,
            &[],
        );
    }

    match importer::safe_fetch_bytes_cancellable(
        &request.url,
        25 * 1024 * 1024,
        Some(&cancel_flag),
    )
    .await
    {
        Ok((bytes, content_type, final_url)) => {
            if let Ok(storage) = storage_arc.lock() {
                if cancel_flag.load(std::sync::atomic::Ordering::SeqCst) {
                    let _ = importer::set_job_status(&storage, &job_id, "paused", "Paused");
                    cancels.remove(&job_id);
                    return;
                }
                match importer::build_archive_item_from_url(
                    &storage,
                    &request,
                    &final_url,
                    content_type.as_deref(),
                    &bytes,
                ) {
                    Ok(item) => {
                        let _ = importer::update_queue_job(
                            &storage,
                            &job_id,
                            "completed",
                            100,
                            bytes.len() as i64,
                            Some(bytes.len() as i64),
                            0.0,
                            "Completed",
                            None,
                            &[item.id],
                        );
                    }
                    Err(err) => {
                        let _ = importer::update_queue_job(
                            &storage,
                            &job_id,
                            "failed",
                            0,
                            bytes.len() as i64,
                            Some(bytes.len() as i64),
                            0.0,
                            "Saving item",
                            Some(&err),
                            &[],
                        );
                    }
                }
            }
        }
        Err(err) => {
            if let Ok(storage) = storage_arc.lock() {
                if !cancel_flag.load(std::sync::atomic::Ordering::SeqCst) {
                    let _ = importer::update_queue_job(
                        &storage,
                        &job_id,
                        "failed",
                        0,
                        0,
                        None,
                        0.0,
                        "Fetching URL",
                        Some(&err),
                        &[],
                    );
                }
            }
        }
    }
    cancels.remove(&job_id);
}

#[tauri::command]
pub fn importer_import_file(
    state: State<'_, AppState>,
    request: FileImportRequest,
) -> Result<ImportOperationResult, String> {
    let storage = state.storage.lock().map_err(|e| e.to_string())?;
    storage
        .import_file_payload(&request)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn importer_inspect_wiki(xml_content: String) -> WikiInspectResult {
    importer::inspect_wiki_xml(&xml_content)
}

#[tauri::command]
pub fn importer_import_wiki(
    state: State<'_, AppState>,
    request: WikiImportRequest,
) -> Result<ImportOperationResult, String> {
    let storage = state.storage.lock().map_err(|e| e.to_string())?;
    importer::import_wiki_xml(&storage, &request)
}

#[tauri::command]
pub fn queue_list_jobs(state: State<'_, AppState>) -> Result<Vec<ImportQueueJob>, String> {
    let storage = state.storage.lock().map_err(|e| e.to_string())?;
    importer::list_queue_jobs(&storage)
}

#[tauri::command]
pub fn queue_pause_job(state: State<'_, AppState>, job_id: String) -> Result<(), String> {
    state.cancels.cancel(&job_id);
    let storage = state.storage.lock().map_err(|e| e.to_string())?;
    importer::set_job_status(&storage, &job_id, "paused", "Paused")
}

#[tauri::command]
pub fn queue_cancel_job(state: State<'_, AppState>, job_id: String) -> Result<(), String> {
    state.cancels.cancel(&job_id);
    let storage = state.storage.lock().map_err(|e| e.to_string())?;
    importer::set_job_status(&storage, &job_id, "cancelled", "Cancelled")
}

#[tauri::command]
pub async fn queue_resume_job(state: State<'_, AppState>, job_id: String) -> Result<(), String> {
    relaunch_queue_job(state, job_id).await
}

#[tauri::command]
pub async fn queue_retry_job(state: State<'_, AppState>, job_id: String) -> Result<(), String> {
    relaunch_queue_job(state, job_id).await
}

async fn relaunch_queue_job(state: State<'_, AppState>, job_id: String) -> Result<(), String> {
    if state.cancels.is_active(&job_id) {
        return Err(format!("Queue job {} is already running.", job_id));
    }
    let req_info = {
        let storage = state.storage.lock().map_err(|e| e.to_string())?;
        let jobs = importer::list_queue_jobs(&storage)?;
        if let Some(existing) = jobs.iter().find(|j| j.job_id == job_id) {
            if existing.status == "running" {
                return Err(format!("Queue job {} is already marked running.", job_id));
            }
            if existing.status == "completed" {
                return Err(format!("Queue job {} is already completed.", job_id));
            }
        }
        importer::get_job_request_json(&storage, &job_id)?
    };
    let Some((kind, raw_json)) = req_info else {
        return Err(format!("Queue job not found: {}", job_id));
    };
    if raw_json.trim().is_empty() {
        return Err("This job does not contain resumable request metadata; please re-submit it.".into());
    }
    if kind == "url" {
        let req: UrlImportRequest = serde_json::from_str(&raw_json).map_err(|e| e.to_string())?;
        let storage_arc = state.storage.clone();
        let cancels = state.cancels.clone();
        tauri::async_runtime::spawn(async move {
            run_queued_url_job(storage_arc, cancels, job_id, req).await;
        });
        return Ok(());
    }
    Err(format!("Unsupported resumable job kind: {}", kind))
}

// --- YouTube (`yt-dlp`) Commands ---

#[tauri::command]
pub fn youtube_detect_ytdlp() -> YtDlpStatus {
    youtube::detect_ytdlp()
}

#[tauri::command]
pub fn youtube_update_ytdlp() -> YtDlpUpdateResult {
    youtube::update_ytdlp()
}

#[tauri::command]
pub async fn youtube_archive(
    state: State<'_, AppState>,
    request: YouTubeArchiveRequest,
) -> Result<YouTubeArchiveResponse, String> {
    let job = {
        let storage = state.storage.lock().map_err(|e| e.to_string())?;
        importer::enqueue_job(&storage, &request.url, "youtube", &request.url, None, false)?
    };
    let storage_arc = state.storage.clone();
    let cancels = state.cancels.clone();
    let job_id = job.job_id.clone();

    tauri::async_runtime::spawn_blocking(move || {
        // NOTE: Do NOT hold storage Mutex across external yt-dlp execution!
        match youtube::archive_youtube(storage_arc.clone(), &cancels, &request, &job_id) {
            Ok(resp) => {
                if let Ok(storage) = storage_arc.lock() {
                    let _ = importer::update_queue_job(
                        &storage,
                        &job_id,
                        "completed",
                        100,
                        0,
                        None,
                        0.0,
                        "Completed",
                        None,
                        &[resp.item.id.clone()],
                    );
                }
                Ok(resp)
            }
            Err(err) => {
                let is_cancelled = err.to_ascii_lowercase().contains("cancel");
                if let Ok(storage) = storage_arc.lock() {
                    let _ = importer::update_queue_job(
                        &storage,
                        &job_id,
                        if is_cancelled { "cancelled" } else { "failed" },
                        0,
                        0,
                        None,
                        0.0,
                        if is_cancelled { "Cancelled" } else { "yt-dlp archiving" },
                        Some(&err),
                        &[],
                    );
                }
                Err(err)
            }
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn youtube_cancel_archive(state: State<'_, AppState>, job_id: String) -> bool {
    let cancelled = state.cancels.cancel(&job_id);
    if cancelled {
        if let Ok(storage) = state.storage.lock() {
            let _ = importer::set_job_status(&storage, &job_id, "cancelled", "Cancelled");
        }
    }
    cancelled
}

#[tauri::command]
pub fn youtube_get_comments(
    state: State<'_, AppState>,
    item_id: String,
) -> Result<Vec<serde_json::Value>, String> {
    let storage = state.storage.lock().map_err(|e| e.to_string())?;
    storage
        .read_youtube_comments(&item_id)
        .map_err(|e| e.to_string())
}

// --- Nearby LAN Sharing Commands ---

#[tauri::command]
pub fn nearby_get_status(state: State<'_, AppState>) -> Result<NearbyStatus, String> {
    let storage = state.storage.lock().map_err(|e| e.to_string())?;
    let nb = state.nearby.lock().map_err(|e| e.to_string())?;
    nearby::build_status(&storage, &nb)
}

#[tauri::command]
pub fn nearby_set_mode(state: State<'_, AppState>, mode: String) -> Result<NearbyStatus, String> {
    let mut nb = state.nearby.lock().map_err(|e| e.to_string())?;
    nearby::set_mode(state.storage.clone(), &mut nb, &mode)?;
    let storage = state.storage.lock().map_err(|e| e.to_string())?;
    nearby::build_status(&storage, &nb)
}

#[tauri::command]
pub fn nearby_rotate_pin(state: State<'_, AppState>) -> Result<NearbyStatus, String> {
    let mut nb = state.nearby.lock().map_err(|e| e.to_string())?;
    nearby::rotate_pin(&mut nb);
    let storage = state.storage.lock().map_err(|e| e.to_string())?;
    nearby::build_status(&storage, &nb)
}

#[tauri::command]
pub fn nearby_pair_device(
    state: State<'_, AppState>,
    request: NearbyPairRequest,
) -> Result<NearbyPairResponse, String> {
    let storage = state.storage.lock().map_err(|e| e.to_string())?;
    let mut nb = state.nearby.lock().map_err(|e| e.to_string())?;
    nearby::pair_device(&storage, &mut nb, &request)
}

#[tauri::command]
pub fn nearby_rotate_token(
    state: State<'_, AppState>,
    device_id: String,
) -> Result<NearbyTokenRotationResponse, String> {
    let storage = state.storage.lock().map_err(|e| e.to_string())?;
    nearby::rotate_device_token(&storage, &device_id)
}

#[tauri::command]
pub fn nearby_revoke_device(
    state: State<'_, AppState>,
    device_id: String,
) -> Result<NearbyStatus, String> {
    let storage = state.storage.lock().map_err(|e| e.to_string())?;
    nearby::revoke_device(&storage, &device_id)?;
    let nb = state.nearby.lock().map_err(|e| e.to_string())?;
    nearby::build_status(&storage, &nb)
}

#[tauri::command]
pub fn nearby_list_transfers(
    state: State<'_, AppState>,
) -> Result<Vec<NearbyTransferRecord>, String> {
    let storage = state.storage.lock().map_err(|e| e.to_string())?;
    nearby::list_transfers(&storage)
}

#[tauri::command]
pub fn nearby_request_transfer(
    state: State<'_, AppState>,
    request: NearbyTransferRequestInput,
) -> Result<NearbyTransferRecord, String> {
    let storage = state.storage.lock().map_err(|e| e.to_string())?;
    nearby::request_transfer(&storage, &request)
}

#[tauri::command]
pub fn nearby_approve_transfer(
    state: State<'_, AppState>,
    transfer_id: String,
    conflict_policy: Option<String>,
) -> Result<NearbyStatus, String> {
    let storage = state.storage.lock().map_err(|e| e.to_string())?;
    nearby::update_transfer_decision(
        &storage,
        &transfer_id,
        "approved",
        conflict_policy.as_deref(),
        None,
    )?;
    let nb = state.nearby.lock().map_err(|e| e.to_string())?;
    nearby::build_status(&storage, &nb)
}

#[tauri::command]
pub fn nearby_reject_transfer(
    state: State<'_, AppState>,
    transfer_id: String,
) -> Result<NearbyStatus, String> {
    let storage = state.storage.lock().map_err(|e| e.to_string())?;
    nearby::update_transfer_decision(&storage, &transfer_id, "rejected", None, None)?;
    let nb = state.nearby.lock().map_err(|e| e.to_string())?;
    nearby::build_status(&storage, &nb)
}

#[tauri::command]
pub fn nearby_cancel_transfer(
    state: State<'_, AppState>,
    transfer_id: String,
) -> Result<NearbyStatus, String> {
    let nb = state.nearby.lock().map_err(|e| e.to_string())?;
    nb.cancel_active_transfer(&transfer_id);
    let storage = state.storage.lock().map_err(|e| e.to_string())?;
    nearby::update_transfer_decision(&storage, &transfer_id, "cancelled", None, None)?;
    nearby::cleanup_transfer_temp_dir(&storage, &transfer_id);
    nearby::build_status(&storage, &nb)
}

#[tauri::command]
pub async fn nearby_pull_transfer(
    state: State<'_, AppState>,
    transfer_id: String,
    peer_url: String,
    token: String,
    expected_cert_fingerprint: Option<String>,
) -> Result<NearbyTransferRecord, String> {
    nearby::pull_transfer_from_peer(
        state.storage.clone(),
        state.nearby.clone(),
        &transfer_id,
        &peer_url,
        &token,
        expected_cert_fingerprint.as_deref(),
    )
    .await
}

// --- Media Provider Commands ---

#[tauri::command]
pub fn media_list_providers(state: State<'_, AppState>) -> Result<Vec<StockProviderStatus>, String> {
    let storage = state.storage.lock().map_err(|e| e.to_string())?;
    Ok(services::list_media_providers(&storage))
}

#[tauri::command]
pub async fn media_search_stock(
    state: State<'_, AppState>,
    provider: String,
    query: String,
) -> Result<StockSearchResponse, String> {
    let key = {
        let storage = state.storage.lock().map_err(|e| e.to_string())?;
        services::read_provider_key_for_search(&storage, &provider)
    };
    services::search_stock_media(&provider, &query, key).await
}

#[tauri::command]
pub fn media_set_provider_key(
    state: State<'_, AppState>,
    provider: String,
    api_key: String,
) -> Result<StockProviderStatus, String> {
    let storage = state.storage.lock().map_err(|e| e.to_string())?;
    services::set_media_provider_key(&storage, &provider, &api_key)
}

#[tauri::command]
pub fn media_clear_provider_key(
    state: State<'_, AppState>,
    provider: String,
) -> Result<StockProviderStatus, String> {
    let storage = state.storage.lock().map_err(|e| e.to_string())?;
    services::clear_media_provider_key(&storage, &provider)
}

// --- Software Update Watcher Commands ---

#[tauri::command]
pub async fn updates_check_all(
    state: State<'_, AppState>,
    force: bool,
) -> Result<Vec<UpdateCheckResult>, String> {
    let targets = {
        let storage = state.storage.lock().map_err(|e| e.to_string())?;
        let items = storage.list_items(None).map_err(|e| e.to_string())?;
        let tracking = services::list_update_tracking(&storage)?;
        let by_id: HashMap<String, UpdateTrackingConfig> =
            tracking.into_iter().map(|t| (t.item_id.clone(), t)).collect();
        items
            .into_iter()
            .filter(|it| it.category == "software")
            .map(|it| {
                let tr = by_id.get(&it.id);
                let url = tr
                    .map(|t| t.upstream_url.clone())
                    .filter(|u| !u.is_empty())
                    .or_else(|| {
                        it.metadata
                            .get("upstreamUrl")
                            .and_then(|v| v.as_str())
                            .map(|s| s.to_string())
                    })
                    .unwrap_or_default();
                let ver = it
                    .metadata
                    .get("version")
                    .and_then(|v| v.as_str())
                    .unwrap_or("0.0.0")
                    .to_string();
                let last = tr.and_then(|t| t.last_checked_at.clone());
                (it.id, it.title, ver, url, last)
            })
            .collect::<Vec<_>>()
    };

    let mut results = Vec::new();
    for (item_id, title, ver, url, last) in targets {
        let (res, should_record) =
            services::check_single_update(item_id, title, ver, url.clone(), last, force).await;
        if should_record {
            if let Ok(storage) = state.storage.lock() {
                services::persist_update_result(&storage, &res, &url);
            }
        }
        results.push(res);
    }
    Ok(results)
}

#[tauri::command]
pub async fn updates_check_item(
    state: State<'_, AppState>,
    item_id: String,
    force: bool,
) -> Result<UpdateCheckResult, String> {
    let (title, ver, url, last) = {
        let storage = state.storage.lock().map_err(|e| e.to_string())?;
        let item = storage
            .get_item(&item_id)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| format!("Item not found: {}", item_id))?;
        let tracking = services::list_update_tracking(&storage)?;
        let tr = tracking.into_iter().find(|t| t.item_id == item_id);
        let url = tr
            .as_ref()
            .map(|t| t.upstream_url.clone())
            .filter(|u| !u.is_empty())
            .or_else(|| {
                item.metadata
                    .get("upstreamUrl")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string())
            })
            .unwrap_or_default();
        let ver = item
            .metadata
            .get("version")
            .and_then(|v| v.as_str())
            .unwrap_or("0.0.0")
            .to_string();
        (item.title, ver, url, tr.and_then(|t| t.last_checked_at))
    };

    let (res, should_record) =
        services::check_single_update(item_id, title, ver, url.clone(), last, force).await;
    if should_record {
        if let Ok(storage) = state.storage.lock() {
            services::persist_update_result(&storage, &res, &url);
        }
    }
    Ok(res)
}

#[tauri::command]
pub fn updates_set_tracking(
    state: State<'_, AppState>,
    item_id: String,
    upstream_url: String,
    enabled: bool,
    interval_minutes: i64,
) -> Result<UpdateTrackingConfig, String> {
    let storage = state.storage.lock().map_err(|e| e.to_string())?;
    services::set_update_tracking(&storage, &item_id, &upstream_url, enabled, interval_minutes)
}

#[tauri::command]
pub fn updates_remove_tracking(
    state: State<'_, AppState>,
    item_id: String,
) -> Result<bool, String> {
    let storage = state.storage.lock().map_err(|e| e.to_string())?;
    services::remove_update_tracking(&storage, &item_id)
}

#[tauri::command]
pub fn updates_list_tracking(
    state: State<'_, AppState>,
) -> Result<Vec<UpdateTrackingConfig>, String> {
    let storage = state.storage.lock().map_err(|e| e.to_string())?;
    services::list_update_tracking(&storage)
}

#[tauri::command]
pub fn updates_list_history(
    state: State<'_, AppState>,
    item_id: Option<String>,
) -> Result<Vec<UpdateCheckHistoryRecord>, String> {
    let storage = state.storage.lock().map_err(|e| e.to_string())?;
    services::list_update_history(&storage, item_id.as_deref())
}

// --- Web Game Player Commands ---

#[tauri::command]
pub fn player_ruffle_status(state: State<'_, AppState>) -> Result<RuffleStatus, String> {
    let storage = state.storage.lock().map_err(|e| e.to_string())?;
    Ok(services::check_ruffle_status(&storage))
}

#[tauri::command]
pub fn player_dispose_session(_session_id: String) -> Result<(), String> {
    // Desktop game isolation uses stateless custom-scheme responses; no persistent server handle remains.
    Ok(())
}
