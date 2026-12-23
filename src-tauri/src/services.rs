//! Desktop Media Providers, Update Watcher, and Web Game Player Asset Services (Tauri 2 Rust).

use crate::importer::safe_fetch_bytes;
use crate::security::{safe_join_within, validate_archive_entry_path, validate_safe_id};
use crate::storage::DesktopStorage;
use rusqlite::params;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;

// --- Media Providers (Unsplash, Pexels, Pixabay) ---

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StockProviderStatus {
    pub provider: String,
    pub configured: bool,
    pub license_policy: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StockPhotoResult {
    pub provider: String,
    pub id: String,
    pub title: String,
    pub author: String,
    pub source_url: String,
    pub download_url: String,
    pub thumbnail_url: String,
    pub license: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StockSearchResponse {
    pub configured: bool,
    pub results: Vec<StockPhotoResult>,
    pub message: Option<String>,
}

fn provider_setting_key(provider: &str) -> Result<&'static str, String> {
    match provider {
        "unsplash" => Ok("media_api_key.unsplash"),
        "pexels" => Ok("media_api_key.pexels"),
        "pixabay" => Ok("media_api_key.pixabay"),
        other => Err(format!("Unsupported stock media provider: {}", other)),
    }
}

fn provider_license(provider: &str) -> &'static str {
    match provider {
        "unsplash" => "Unsplash License (atribution encouraged)",
        "pexels" => "Pexels License (free to use)",
        "pixabay" => "Pixabay Content License",
        _ => "Unknown",
    }
}

fn get_provider_key(storage: &DesktopStorage, provider: &str) -> Option<String> {
    let key_name = provider_setting_key(provider).ok()?;
    if let Ok(Some(v)) = storage.get_setting(key_name) {
        if !v.trim().is_empty() {
            return Some(v);
        }
    }
    let env_name = match provider {
        "unsplash" => "UNSPLASH_ACCESS_KEY",
        "pexels" => "PEXELS_API_KEY",
        "pixabay" => "PIXABAY_API_KEY",
        _ => return None,
    };
    std::env::var(env_name).ok().filter(|s| !s.trim().is_empty())
}

pub fn list_media_providers(storage: &DesktopStorage) -> Vec<StockProviderStatus> {
    ["unsplash", "pexels", "pixabay"]
        .iter()
        .map(|prov| StockProviderStatus {
            provider: prov.to_string(),
            configured: get_provider_key(storage, prov).is_some(),
            license_policy: provider_license(prov).to_string(),
        })
        .collect()
}

pub fn set_media_provider_key(
    storage: &DesktopStorage,
    provider: &str,
    api_key: &str,
) -> Result<StockProviderStatus, String> {
    let key_name = provider_setting_key(provider)?;
    let trimmed = api_key.trim();
    if trimmed.is_empty() {
        return Err("API key cannot be empty.".into());
    }
    storage
        .set_setting(key_name, trimmed)
        .map_err(|e| e.to_string())?;
    Ok(StockProviderStatus {
        provider: provider.to_string(),
        configured: true,
        license_policy: provider_license(provider).to_string(),
    })
}

pub fn clear_media_provider_key(
    storage: &DesktopStorage,
    provider: &str,
) -> Result<StockProviderStatus, String> {
    let key_name = provider_setting_key(provider)?;
    storage.delete_setting(key_name).map_err(|e| e.to_string())?;
    Ok(StockProviderStatus {
        provider: provider.to_string(),
        configured: false,
        license_policy: provider_license(provider).to_string(),
    })
}

pub async fn search_stock_media(
    provider: &str,
    query: &str,
    api_key: Option<String>,
) -> Result<StockSearchResponse, String> {
    let _ = provider_setting_key(provider)?;
    let Some(key) = api_key else {
        return Ok(StockSearchResponse {
            configured: false,
            results: Vec::new(),
            message: Some(format!(
                "{} API anahtarı yapılandırılmamış. Sahte veri döndürülmez; masaüstü ayarlarından anahtar ekleyin.",
                provider
            )),
        });
    };
    let encoded_q = percent_encode(query.trim());
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .map_err(|e| e.to_string())?;

    let mut results = Vec::new();
    match provider {
        "unsplash" => {
            let url = format!(
                "https://api.unsplash.com/search/photos?query={}&per_page=12",
                encoded_q
            );
            let resp = client
                .get(&url)
                .header("Authorization", format!("Client-ID {}", key))
                .send()
                .await
                .map_err(|e| e.to_string())?;
            if !resp.status().is_success() {
                return Err(format!("Unsplash API HTTP {}", resp.status().as_u16()));
            }
            let json: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
            if let Some(arr) = json.get("results").and_then(|v| v.as_array()) {
                for it in arr {
                    results.push(StockPhotoResult {
                        provider: "unsplash".to_string(),
                        id: it.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                        title: it
                            .get("alt_description")
                            .or_else(|| it.get("description"))
                            .and_then(|v| v.as_str())
                            .unwrap_or("Unsplash Photo")
                            .to_string(),
                        author: it
                            .pointer("/user/name")
                            .and_then(|v| v.as_str())
                            .unwrap_or("Unknown")
                            .to_string(),
                        source_url: it
                            .pointer("/links/html")
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .to_string(),
                        download_url: it
                            .pointer("/urls/regular")
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .to_string(),
                        thumbnail_url: it
                            .pointer("/urls/small")
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .to_string(),
                        license: provider_license("unsplash").to_string(),
                    });
                }
            }
        }
        "pexels" => {
            let url = format!(
                "https://api.pexels.com/v1/search?query={}&per_page=12",
                encoded_q
            );
            let resp = client
                .get(&url)
                .header("Authorization", key)
                .send()
                .await
                .map_err(|e| e.to_string())?;
            if !resp.status().is_success() {
                return Err(format!("Pexels API HTTP {}", resp.status().as_u16()));
            }
            let json: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
            if let Some(arr) = json.get("photos").and_then(|v| v.as_array()) {
                for it in arr {
                    results.push(StockPhotoResult {
                        provider: "pexels".to_string(),
                        id: it.get("id").map(|v| v.to_string()).unwrap_or_default(),
                        title: it
                            .get("alt")
                            .and_then(|v| v.as_str())
                            .unwrap_or("Pexels Photo")
                            .to_string(),
                        author: it
                            .get("photographer")
                            .and_then(|v| v.as_str())
                            .unwrap_or("Unknown")
                            .to_string(),
                        source_url: it.get("url").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                        download_url: it
                            .pointer("/src/large")
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .to_string(),
                        thumbnail_url: it
                            .pointer("/src/medium")
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .to_string(),
                        license: provider_license("pexels").to_string(),
                    });
                }
            }
        }
        "pixabay" => {
            let url = format!(
                "https://pixabay.com/api/?key={}&q={}&image_type=photo&per_page=12",
                percent_encode(&key),
                encoded_q
            );
            let resp = client
                .get(&url)
                .send()
                .await
                .map_err(|e| redact_secret(&e.to_string(), &key))?;
            if !resp.status().is_success() {
                return Err(format!("Pixabay API HTTP {}", resp.status().as_u16()));
            }
            let json: serde_json::Value = resp
                .json()
                .await
                .map_err(|e| redact_secret(&e.to_string(), &key))?;
            if let Some(arr) = json.get("hits").and_then(|v| v.as_array()) {
                for it in arr {
                    results.push(StockPhotoResult {
                        provider: "pixabay".to_string(),
                        id: it.get("id").map(|v| v.to_string()).unwrap_or_default(),
                        title: it
                            .get("tags")
                            .and_then(|v| v.as_str())
                            .unwrap_or("Pixabay Photo")
                            .to_string(),
                        author: it
                            .get("user")
                            .and_then(|v| v.as_str())
                            .unwrap_or("Unknown")
                            .to_string(),
                        source_url: it
                            .get("pageURL")
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .to_string(),
                        download_url: it
                            .get("largeImageURL")
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .to_string(),
                        thumbnail_url: it
                            .get("webformatURL")
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .to_string(),
                        license: provider_license("pixabay").to_string(),
                    });
                }
            }
        }
        _ => return Err("Unsupported provider".into()),
    }

    Ok(StockSearchResponse {
        configured: true,
        results,
        message: None,
    })
}

pub fn read_provider_key_for_search(storage: &DesktopStorage, provider: &str) -> Option<String> {
    get_provider_key(storage, provider)
}

// --- Software Update Watcher ---

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateTrackingConfig {
    pub item_id: String,
    pub upstream_url: String,
    pub enabled: bool,
    pub interval_minutes: i64,
    pub last_checked_at: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckResult {
    pub item_id: String,
    pub title: String,
    pub current_version: String,
    pub status: String,
    pub latest_version: Option<String>,
    pub release_url: Option<String>,
    pub source_type: Option<String>,
    pub retry_after_seconds: Option<i64>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckHistoryRecord {
    pub id: String,
    pub item_id: String,
    pub status: String,
    pub latest_version: Option<String>,
    pub checked_at: String,
    pub error: Option<String>,
}

pub fn set_update_tracking(
    storage: &DesktopStorage,
    item_id: &str,
    upstream_url: &str,
    enabled: bool,
    interval_minutes: i64,
) -> Result<UpdateTrackingConfig, String> {
    validate_safe_id(item_id).map_err(|e| e.to_string())?;
    let trimmed = upstream_url.trim();
    if !trimmed.is_empty() {
        let parsed = reqwest::Url::parse(trimmed)
            .map_err(|e| format!("Invalid upstream URL: {}", e))?;
        if !matches!(parsed.scheme(), "http" | "https") {
            return Err("Upstream tracking URL must use http:// or https://.".into());
        }
    }
    let conn = storage.open_db().map_err(|e| e.to_string())?;
    conn.execute(
        "INSERT INTO update_tracking (item_id, upstream_url, enabled, interval_minutes) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(item_id) DO UPDATE SET upstream_url=excluded.upstream_url, enabled=excluded.enabled, interval_minutes=excluded.interval_minutes",
        params![item_id, trimmed, enabled as i64, interval_minutes.max(1)],
    )
    .map_err(|e| e.to_string())?;
    drop(conn);

    let patch = crate::storage::MetadataPatch {
        upstream_url: Some(trimmed.to_string()),
        ..Default::default()
    };
    let _ = storage.update_metadata(item_id, &patch);

    Ok(UpdateTrackingConfig {
        item_id: item_id.to_string(),
        upstream_url: trimmed.to_string(),
        enabled,
        interval_minutes: interval_minutes.max(1),
        last_checked_at: None,
    })
}

pub fn remove_update_tracking(storage: &DesktopStorage, item_id: &str) -> Result<bool, String> {
    validate_safe_id(item_id).map_err(|e| e.to_string())?;
    let conn = storage.open_db().map_err(|e| e.to_string())?;
    let n = conn
        .execute(
            "DELETE FROM update_tracking WHERE item_id = ?1",
            params![item_id],
        )
        .map_err(|e| e.to_string())?;
    Ok(n > 0)
}

pub fn list_update_tracking(storage: &DesktopStorage) -> Result<Vec<UpdateTrackingConfig>, String> {
    let conn = storage.open_db().map_err(|e| e.to_string())?;
    let mut stmt = conn
        .prepare("SELECT item_id, upstream_url, enabled, interval_minutes, last_checked_at FROM update_tracking")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            Ok(UpdateTrackingConfig {
                item_id: r.get(0)?,
                upstream_url: r.get(1)?,
                enabled: r.get::<_, i64>(2)? != 0,
                interval_minutes: r.get(3)?,
                last_checked_at: r.get(4)?,
            })
        })
        .map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r.map_err(|e| e.to_string())?);
    }
    Ok(out)
}

pub fn list_update_history(
    storage: &DesktopStorage,
    item_id: Option<&str>,
) -> Result<Vec<UpdateCheckHistoryRecord>, String> {
    let conn = storage.open_db().map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    if let Some(id) = item_id {
        let mut stmt = conn
            .prepare("SELECT id, item_id, status, latest_version, checked_at, error FROM update_checks WHERE item_id = ?1 ORDER BY checked_at DESC LIMIT 100")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![id], |r| {
                Ok(UpdateCheckHistoryRecord {
                    id: r.get(0)?,
                    item_id: r.get(1)?,
                    status: r.get(2)?,
                    latest_version: r.get(3)?,
                    checked_at: r.get(4)?,
                    error: r.get(5)?,
                })
            })
            .map_err(|e| e.to_string())?;
        for r in rows {
            out.push(r.map_err(|e| e.to_string())?);
        }
    } else {
        let mut stmt = conn
            .prepare("SELECT id, item_id, status, latest_version, checked_at, error FROM update_checks ORDER BY checked_at DESC LIMIT 100")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok(UpdateCheckHistoryRecord {
                    id: r.get(0)?,
                    item_id: r.get(1)?,
                    status: r.get(2)?,
                    latest_version: r.get(3)?,
                    checked_at: r.get(4)?,
                    error: r.get(5)?,
                })
            })
            .map_err(|e| e.to_string())?;
        for r in rows {
            out.push(r.map_err(|e| e.to_string())?);
        }
    }
    Ok(out)
}

fn record_update_check(
    storage: &DesktopStorage,
    result: &UpdateCheckResult,
    upstream_url: &str,
) {
    if let Ok(conn) = storage.open_db() {
        let now = chrono::Utc::now().to_rfc3339();
        let _ = conn.execute(
            "INSERT INTO update_checks (id, item_id, status, latest_version, error, checked_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                format!("uc_{}", uuid::Uuid::new_v4().simple()),
                result.item_id,
                result.status,
                result.latest_version,
                result.error,
                now
            ],
        );
        let _ = conn.execute(
            "INSERT INTO update_tracking (item_id, upstream_url, enabled, interval_minutes, last_checked_at) VALUES (?1, ?2, 1, 60, ?3) ON CONFLICT(item_id) DO UPDATE SET last_checked_at=excluded.last_checked_at",
            params![result.item_id, upstream_url, now],
        );
    }
}

fn extract_github_repo(url: &str) -> Option<(String, String)> {
    let parsed = reqwest::Url::parse(url).ok()?;
    let host = parsed.host_str()?.to_ascii_lowercase();
    if host != "github.com" && host != "www.github.com" {
        return None;
    }
    let segs: Vec<&str> = parsed.path_segments()?.collect();
    if segs.len() >= 2 {
        Some((segs[0].to_string(), segs[1].trim_end_matches(".git").to_string()))
    } else {
        None
    }
}

fn compare_semver(a: &str, b: &str) -> std::cmp::Ordering {
    let parse = |s: &str| -> Vec<u64> {
        s.trim_start_matches(['v', 'V'])
            .split(['.', '-', '+'])
            .filter_map(|p| p.parse::<u64>().ok())
            .collect()
    };
    let va = parse(a);
    let vb = parse(b);
    for i in 0..va.len().max(vb.len()) {
        let xa = *va.get(i).unwrap_or(&0);
        let xb = *vb.get(i).unwrap_or(&0);
        if xa != xb {
            return xa.cmp(&xb);
        }
    }
    std::cmp::Ordering::Equal
}

pub async fn check_single_update(
    item_id: String,
    title: String,
    current_version: String,
    upstream_url: String,
    last_checked_at: Option<String>,
    force: bool,
) -> (UpdateCheckResult, bool) {
    if upstream_url.trim().is_empty() {
        return (
            UpdateCheckResult {
                item_id,
                title,
                current_version,
                status: "no_source".to_string(),
                latest_version: None,
                release_url: None,
                source_type: None,
                retry_after_seconds: None,
                error: None,
            },
            false,
        );
    }

    if !force {
        if let Some(last) = last_checked_at {
            if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(&last) {
                let elapsed = (chrono::Utc::now() - dt.with_timezone(&chrono::Utc)).num_seconds();
                if elapsed >= 0 && elapsed < 60 {
                    return (
                        UpdateCheckResult {
                            item_id,
                            title,
                            current_version,
                            status: "rate_limited".to_string(),
                            latest_version: None,
                            release_url: None,
                            source_type: None,
                            retry_after_seconds: Some(60 - elapsed),
                            error: None,
                        },
                        false,
                    );
                }
            }
        }
    }

    if let Some((owner, repo)) = extract_github_repo(&upstream_url) {
        let api_url = format!(
            "https://api.github.com/repos/{}/{}/releases/latest",
            owner, repo
        );
        match safe_fetch_bytes(&api_url, 2 * 1024 * 1024).await {
            Ok((bytes, _, _)) => {
                if let Ok(json) = serde_json::from_slice::<serde_json::Value>(&bytes) {
                    let tag = json
                        .get("tag_name")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .trim_start_matches(['v', 'V'])
                        .to_string();
                    let status = if !tag.is_empty()
                        && compare_semver(&tag, &current_version) == std::cmp::Ordering::Greater
                    {
                        "update_available"
                    } else {
                        "up_to_date"
                    };
                    return (
                        UpdateCheckResult {
                            item_id,
                            title,
                            current_version,
                            status: status.to_string(),
                            latest_version: if tag.is_empty() { None } else { Some(tag) },
                            release_url: json
                                .get("html_url")
                                .and_then(|v| v.as_str())
                                .map(|s| s.to_string())
                                .or(Some(upstream_url)),
                            source_type: Some("github_release".to_string()),
                            retry_after_seconds: None,
                            error: None,
                        },
                        true,
                    );
                }
            }
            Err(err) => {
                return (
                    UpdateCheckResult {
                        item_id,
                        title,
                        current_version,
                        status: "error".to_string(),
                        latest_version: None,
                        release_url: None,
                        source_type: Some("github_release".to_string()),
                        retry_after_seconds: None,
                        error: Some(err),
                    },
                    true,
                );
            }
        }
    }

    match safe_fetch_bytes(&upstream_url, 2 * 1024 * 1024).await {
        Ok((bytes, _, final_url)) => {
            let text = String::from_utf8_lossy(&bytes);
            let latest = extract_first_semver(&text);
            let status = match &latest {
                Some(lv) if compare_semver(lv, &current_version) == std::cmp::Ordering::Greater => {
                    "update_available"
                }
                _ => "up_to_date",
            };
            (
                UpdateCheckResult {
                    item_id,
                    title,
                    current_version,
                    status: status.to_string(),
                    latest_version: latest,
                    release_url: Some(final_url),
                    source_type: Some("web_check".to_string()),
                    retry_after_seconds: None,
                    error: None,
                },
                true,
            )
        }
        Err(err) => (
            UpdateCheckResult {
                item_id,
                title,
                current_version,
                status: "error".to_string(),
                latest_version: None,
                release_url: None,
                source_type: Some("web_check".to_string()),
                retry_after_seconds: None,
                error: Some(err),
            },
            true,
        ),
    }
}

pub fn persist_update_result(storage: &DesktopStorage, result: &UpdateCheckResult, upstream_url: &str) {
    record_update_check(storage, result, upstream_url);
}

fn extract_first_semver(text: &str) -> Option<String> {
    for tok in text.split(|c: char| !c.is_ascii_alphanumeric() && c != '.') {
        let trimmed = tok.trim_start_matches(['v', 'V']);
        let parts: Vec<&str> = trimmed.split('.').collect();
        if parts.len() == 3 && parts.iter().all(|p| !p.is_empty() && p.chars().all(|c| c.is_ascii_digit())) {
            return Some(trimmed.to_string());
        }
    }
    None
}

// --- Web Game Player Ruffle Check & `owasset://` Protocol Handler ---

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuffleStatus {
    pub available: bool,
    pub expected_path: String,
    pub note: String,
}

pub fn check_ruffle_status(storage: &DesktopStorage) -> RuffleStatus {
    let ruffle_js = storage
        .root_dir
        .join(".offlineweb")
        .join("runtimes")
        .join("ruffle")
        .join("ruffle.js");
    if ruffle_js.exists() && ruffle_js.is_file() {
        RuffleStatus {
            available: true,
            expected_path: ".offlineweb/runtimes/ruffle/ruffle.js".to_string(),
            note: "Yerel Ruffle çalışma zamanı dosyası doğrulandı.".to_string(),
        }
    } else {
        RuffleStatus {
            available: false,
            expected_path: ".offlineweb/runtimes/ruffle/ruffle.js".to_string(),
            note: "Yerel Ruffle dosyaları henüz eklenmemiş. SWF oyunları için ruffle.js ve .wasm dosyalarını .offlineweb/runtimes/ruffle/ klasörüne yerleştirin.".to_string(),
        }
    }
}

pub fn guess_mime_type(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .as_deref()
    {
        Some("html" | "htm") => "text/html; charset=utf-8",
        Some("js" | "mjs") => "application/javascript; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("json") => "application/json; charset=utf-8",
        Some("wasm") => "application/wasm",
        Some("svg") => "image/svg+xml",
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        Some("mp3") => "audio/mpeg",
        Some("ogg") => "audio/ogg",
        Some("wav") => "audio/wav",
        Some("woff2") => "font/woff2",
        Some("ttf") => "font/ttf",
        Some("swf") => "application/x-shockwave-flash",
        Some("txt") => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

pub fn percent_decode(input: &str) -> Result<String, String> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hi = hex_val(bytes[i + 1]).ok_or_else(|| "Invalid percent escape".to_string())?;
            let lo = hex_val(bytes[i + 2]).ok_or_else(|| "Invalid percent escape".to_string())?;
            out.push((hi << 4) | lo);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).map_err(|_| "Invalid UTF-8 in URI path".to_string())
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

fn percent_encode(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for b in input.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{:02X}", b));
        }
    }
    out
}

fn redact_secret(msg: &str, secret: &str) -> String {
    if secret.is_empty() {
        return msg.to_string();
    }
    msg.replace(secret, "[REDACTED]")
        .replace(&percent_encode(secret), "[REDACTED]")
}

const MAX_GAME_ASSET_BYTES: u64 = 100 * 1024 * 1024;

/// Resolves and serves an isolated game asset for the `owasset://` custom URI scheme.
/// Returns `(status_code, content_type, csp_header, body_bytes)`.
pub fn serve_game_asset(
    storage: &DesktopStorage,
    raw_uri_path: &str,
) -> (u16, &'static str, String, Vec<u8>) {
    let trimmed = raw_uri_path.trim_start_matches('/');
    let Some(slash_idx) = trimmed.find('/') else {
        return (400, "text/plain; charset=utf-8", "default-src 'none';".into(), b"Invalid asset URL".to_vec());
    };
    let Ok(item_id) = percent_decode(&trimmed[..slash_idx]) else {
        return (400, "text/plain; charset=utf-8", "default-src 'none';".into(), b"Malformed item ID".to_vec());
    };
    let Ok(rel_raw) = percent_decode(&trimmed[slash_idx + 1..]) else {
        return (400, "text/plain; charset=utf-8", "default-src 'none';".into(), b"Malformed relative path".to_vec());
    };
    if validate_safe_id(&item_id).is_err() {
        return (400, "text/plain; charset=utf-8", "default-src 'none';".into(), b"Unsafe item ID".to_vec());
    }
    let Ok(clean_rel) = validate_archive_entry_path(&rel_raw, 16) else {
        return (403, "text/plain; charset=utf-8", "default-src 'none';".into(), b"Path traversal blocked".to_vec());
    };
    if clean_rel.eq_ignore_ascii_case("manifest.json") || clean_rel.to_ascii_lowercase().starts_with("manifest.json/") {
        return (403, "text/plain; charset=utf-8", "default-src 'none';".into(), b"Manifest access disallowed".to_vec());
    }
    let Ok(Some(item_dir)) = storage.resolve_item_dir(&item_id) else {
        return (404, "text/plain; charset=utf-8", "default-src 'none';".into(), b"Item not found".to_vec());
    };
    let Ok(target) = safe_join_within(&item_dir, &clean_rel) else {
        return (403, "text/plain; charset=utf-8", "default-src 'none';".into(), b"Asset escape blocked".to_vec());
    };
    let Ok(meta) = fs::symlink_metadata(&target) else {
        return (404, "text/plain; charset=utf-8", "default-src 'none';".into(), b"Asset not found".to_vec());
    };
    if meta.file_type().is_symlink() || !meta.is_file() {
        return (403, "text/plain; charset=utf-8", "default-src 'none';".into(), b"Symlink or non-file blocked".to_vec());
    }
    if meta.len() > MAX_GAME_ASSET_BYTES {
        return (413, "text/plain; charset=utf-8", "default-src 'none';".into(), b"Asset exceeds 100 MiB protocol limit".to_vec());
    }
    let Ok(bytes) = fs::read(&target) else {
        return (500, "text/plain; charset=utf-8", "default-src 'none';".into(), b"Asset read error".to_vec());
    };

    let needs_wasm = target
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| matches!(s.to_ascii_lowercase().as_str(), "wasm" | "swf"))
        .unwrap_or(false)
        || storage
            .get_item(&item_id)
            .ok()
            .flatten()
            .and_then(|it| {
                it.content
                    .get("gameTechnology")
                    .and_then(|v| v.as_str())
                    .map(|t| t == "wasm" || t == "flash")
            })
            .unwrap_or(false);

    let script_src = if needs_wasm {
        "'self' 'unsafe-inline' 'wasm-unsafe-eval' owasset: http://owasset.localhost blob:"
    } else {
        "'self' 'unsafe-inline' owasset: http://owasset.localhost blob:"
    };

    let csp = format!(
        "default-src 'self' owasset: http://owasset.localhost blob: data:; script-src {}; style-src 'self' 'unsafe-inline' owasset: http://owasset.localhost; img-src 'self' owasset: http://owasset.localhost blob: data:; media-src 'self' owasset: http://owasset.localhost blob: data:; connect-src 'none'; object-src 'none'; base-uri 'self';",
        script_src
    );

    (200, guess_mime_type(&target), csp, bytes)
}
