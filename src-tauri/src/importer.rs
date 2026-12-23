//! Universal Importer & Persistent Queue Manager for Tauri 2 Rust Backend.
//! Implements DNS-pinned SSRF-safe URL fetching, HTML sanitization, MediaWiki XML parsing,
//! persistent SQLite import_queue, restart recovery, and active job cancellation.

use crate::security::validate_public_url;
use crate::storage::{ArchiveItem, DesktopStorage, ImportOperationResult};
use rusqlite::params;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

pub struct CancelRegistry {
    flags: Mutex<HashMap<String, Arc<AtomicBool>>>,
}

impl Default for CancelRegistry {
    fn default() -> Self {
        Self {
            flags: Mutex::new(HashMap::new()),
        }
    }
}

impl CancelRegistry {
    pub fn register(&self, job_id: &str) -> Arc<AtomicBool> {
        let flag = Arc::new(AtomicBool::new(false));
        if let Ok(mut map) = self.flags.lock() {
            map.insert(job_id.to_string(), flag.clone());
        }
        flag
    }

    /// Atomically registers a job only if it is not already running.
    pub fn try_register(&self, job_id: &str) -> Option<Arc<AtomicBool>> {
        let mut map = self.flags.lock().ok()?;
        if map.contains_key(job_id) {
            return None;
        }
        let flag = Arc::new(AtomicBool::new(false));
        map.insert(job_id.to_string(), flag.clone());
        Some(flag)
    }

    pub fn is_active(&self, job_id: &str) -> bool {
        self.flags
            .lock()
            .map(|map| map.contains_key(job_id))
            .unwrap_or(false)
    }

    pub fn cancel(&self, job_id: &str) -> bool {
        if let Ok(map) = self.flags.lock() {
            if let Some(flag) = map.get(job_id) {
                flag.store(true, Ordering::SeqCst);
                return true;
            }
        }
        false
    }

    pub fn cancel_all(&self) {
        if let Ok(map) = self.flags.lock() {
            for flag in map.values() {
                flag.store(true, Ordering::SeqCst);
            }
        }
    }

    pub fn remove(&self, job_id: &str) {
        if let Ok(mut map) = self.flags.lock() {
            map.remove(job_id);
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportQueueJob {
    pub job_id: String,
    pub title: String,
    pub kind: String,
    pub source_label: String,
    pub status: String,
    pub progress_percent: i64,
    pub downloaded_bytes: i64,
    pub total_bytes: Option<i64>,
    pub speed_bytes_per_sec: f64,
    pub stage: String,
    pub failed_stage: Option<String>,
    pub error: Option<String>,
    pub warnings: Vec<String>,
    pub imported_item_ids: Vec<String>,
    pub can_resume: bool,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UrlImportRequest {
    pub url: String,
    pub title: Option<String>,
    pub category: Option<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub queued: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UrlInspectionResult {
    pub url: String,
    pub reachable: bool,
    pub content_type: Option<String>,
    pub title: Option<String>,
    pub content_length: Option<u64>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UrlImportResponse {
    pub items: Option<Vec<ArchiveItem>>,
    pub job: Option<ImportQueueJob>,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WikiSiteInfo {
    pub site_name: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WikiPageSummary {
    pub title: String,
    pub categories: Vec<String>,
    pub links_count: usize,
    pub media_count: usize,
    pub revision_id: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WikiInspectResult {
    pub valid: bool,
    pub error: Option<String>,
    pub site_info: Option<WikiSiteInfo>,
    pub page_count: usize,
    pub pages: Vec<WikiPageSummary>,
    pub categories: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WikiImportRequest {
    pub xml_content: String,
    pub mode: String,
    pub selected_titles: Option<Vec<String>>,
    pub target_category: Option<String>,
    pub duplicate_policy: String,
}

struct ParsedWikiPage {
    title: String,
    text: String,
    categories: Vec<String>,
    links: Vec<String>,
    media_refs: Vec<String>,
    revision_id: Option<String>,
}

/// DNS-pinned SSRF-safe streaming HTTP fetch with redirect revalidation (max 5 hops),
/// HTTPS downgrade rejection, cancellation support, and strict byte-count enforcement.
pub async fn safe_fetch_bytes(
    url: &str,
    max_bytes: usize,
) -> Result<(Vec<u8>, Option<String>, String), String> {
    safe_fetch_bytes_cancellable(url, max_bytes, None).await
}

pub async fn safe_fetch_bytes_cancellable(
    url: &str,
    max_bytes: usize,
    cancel_flag: Option<&AtomicBool>,
) -> Result<(Vec<u8>, Option<String>, String), String> {
    let mut current_url = url.to_string();
    let mut saw_https = false;

    for _hop in 0..=5 {
        if cancel_flag.map(|f| f.load(Ordering::SeqCst)).unwrap_or(false) {
            return Err("Import cancelled by user.".to_string());
        }
        let (valid_url, pinned_addrs) =
            validate_public_url(&current_url).map_err(|e| e.to_string())?;
        if saw_https && valid_url.scheme() == "http" {
            return Err("Blocked insecure HTTPS-to-HTTP redirect downgrade.".to_string());
        }
        if valid_url.scheme() == "https" {
            saw_https = true;
        }

        let mut builder = reqwest::Client::builder()
            .connect_timeout(std::time::Duration::from_secs(10))
            .timeout(std::time::Duration::from_secs(30))
            .redirect(reqwest::redirect::Policy::none());

        if let Some(host) = valid_url.host_str() {
            let clean_host = host.trim_end_matches('.').trim_matches(|c| c == '[' || c == ']');
            if !clean_host.is_empty() && !pinned_addrs.is_empty() {
                builder = builder.resolve_to_addrs(clean_host, &pinned_addrs);
            }
        }

        let client = builder.build().map_err(|e| e.to_string())?;
        let mut resp = client
            .get(valid_url.clone())
            .header("User-Agent", "OfflineWeb-Desktop/0.5.0")
            .send()
            .await
            .map_err(|e| e.to_string())?;

        if resp.status().is_redirection() {
            let location = resp
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|v| v.to_str().ok())
                .ok_or_else(|| "Redirect response missing Location header".to_string())?;
            let next_url = valid_url.join(location).map_err(|e| e.to_string())?;
            current_url = next_url.to_string();
            continue;
        }

        if !resp.status().is_success() {
            return Err(format!("Remote server returned HTTP {}", resp.status().as_u16()));
        }

        if let Some(cl) = resp.content_length() {
            if cl > max_bytes as u64 {
                return Err(format!(
                    "Remote Content-Length ({} bytes) exceeds {} byte limit",
                    cl, max_bytes
                ));
            }
        }

        let content_type = resp
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .map(|s| s.to_string());

        let mut buf: Vec<u8> = Vec::with_capacity(
            resp.content_length()
                .map(|c| (c as usize).min(max_bytes).min(256 * 1024))
                .unwrap_or(16 * 1024),
        );
        while let Some(chunk) = resp.chunk().await.map_err(|e| e.to_string())? {
            if cancel_flag.map(|f| f.load(Ordering::SeqCst)).unwrap_or(false) {
                return Err("Import cancelled by user.".to_string());
            }
            if buf.len().saturating_add(chunk.len()) > max_bytes {
                return Err(format!("Response exceeds {} byte limit", max_bytes));
            }
            buf.extend_from_slice(&chunk);
        }

        return Ok((buf, content_type, current_url));
    }
    Err("Too many redirects (max 5)".to_string())
}

pub async fn inspect_url(url: &str) -> UrlInspectionResult {
    match safe_fetch_bytes(url, 2 * 1024 * 1024).await {
        Ok((bytes, content_type, final_url)) => {
            let text = String::from_utf8_lossy(&bytes);
            let title = extract_html_tag(&text, "title");
            UrlInspectionResult {
                url: final_url,
                reachable: true,
                content_type,
                title,
                content_length: Some(bytes.len() as u64),
                error: None,
            }
        }
        Err(err) => UrlInspectionResult {
            url: url.to_string(),
            reachable: false,
            content_type: None,
            title: None,
            content_length: None,
            error: Some(err),
        },
    }
}

/// Strips active/dangerous tags, inline event handlers, and unsafe URI schemes from imported HTML.
pub fn sanitize_imported_html(html: &str) -> String {
    let mut cleaned = html.to_string();
    let blocked_blocks = [
        "script", "iframe", "frame", "frameset", "object", "embed", "applet", "style",
    ];
    for tag in blocked_blocks {
        cleaned = strip_html_block(&cleaned, tag);
    }
    for single in ["base", "form", "meta", "link"] {
        cleaned = strip_html_void_tag(&cleaned, single);
    }
    // Strip inline on* attributes and javascript:/vbscript: schemes conservatively
    let lower = cleaned.to_ascii_lowercase();
    if lower.contains("javascript:") || lower.contains("vbscript:") {
        cleaned = cleaned
            .replace("javascript:", "#blocked:")
            .replace("JAVASCRIPT:", "#blocked:")
            .replace("vbscript:", "#blocked:")
            .replace("VBSCRIPT:", "#blocked:");
    }
    strip_inline_event_handlers(&cleaned)
}

fn strip_html_block(input: &str, tag: &str) -> String {
    let open_needle = format!("<{}", tag);
    let close_needle = format!("</{}>", tag);
    let mut out = String::with_capacity(input.len());
    let lower = input.to_ascii_lowercase();
    let mut cursor = 0usize;
    while let Some(rel_start) = lower[cursor..].find(&open_needle) {
        let start = cursor + rel_start;
        let after_char = lower.as_bytes().get(start + open_needle.len()).copied();
        if !matches!(after_char, Some(b' ' | b'>' | b'/' | b'\n' | b'\r' | b'\t')) {
            out.push_str(&input[cursor..start + open_needle.len()]);
            cursor = start + open_needle.len();
            continue;
        }
        out.push_str(&input[cursor..start]);
        if let Some(rel_end) = lower[start..].find(&close_needle) {
            cursor = start + rel_end + close_needle.len();
        } else if let Some(rel_gt) = lower[start..].find('>') {
            cursor = start + rel_gt + 1;
        } else {
            cursor = input.len();
        }
    }
    out.push_str(&input[cursor..]);
    out
}

fn strip_html_void_tag(input: &str, tag: &str) -> String {
    let open_needle = format!("<{}", tag);
    let mut out = String::with_capacity(input.len());
    let lower = input.to_ascii_lowercase();
    let mut cursor = 0usize;
    while let Some(rel_start) = lower[cursor..].find(&open_needle) {
        let start = cursor + rel_start;
        let after_char = lower.as_bytes().get(start + open_needle.len()).copied();
        if !matches!(after_char, Some(b' ' | b'>' | b'/' | b'\n' | b'\r' | b'\t')) {
            out.push_str(&input[cursor..start + open_needle.len()]);
            cursor = start + open_needle.len();
            continue;
        }
        out.push_str(&input[cursor..start]);
        if let Some(rel_gt) = lower[start..].find('>') {
            cursor = start + rel_gt + 1;
        } else {
            cursor = input.len();
        }
    }
    out.push_str(&input[cursor..]);
    out
}

fn strip_inline_event_handlers(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let bytes = input.as_bytes();
    let mut i = 0;
    let mut in_tag = false;
    while i < bytes.len() {
        if bytes[i] == b'<' {
            in_tag = true;
            out.push('<');
            i += 1;
            continue;
        }
        if bytes[i] == b'>' {
            in_tag = false;
            out.push('>');
            i += 1;
            continue;
        }
        if in_tag && bytes[i].is_ascii_whitespace() {
            let mut j = i + 1;
            while j < bytes.len() && bytes[j].is_ascii_whitespace() {
                j += 1;
            }
            if j + 3 < bytes.len()
                && bytes[j].eq_ignore_ascii_case(&b'o')
                && bytes[j + 1].eq_ignore_ascii_case(&b'n')
                && bytes[j + 2].is_ascii_alphabetic()
            {
                let mut k = j;
                while k < bytes.len() && (bytes[k].is_ascii_alphanumeric() || bytes[k] == b'-') {
                    k += 1;
                }
                let attr_end = k;
                while k < bytes.len() && bytes[k].is_ascii_whitespace() {
                    k += 1;
                }
                if k < bytes.len() && bytes[k] == b'=' {
                    k += 1;
                    while k < bytes.len() && bytes[k].is_ascii_whitespace() {
                        k += 1;
                    }
                    if k < bytes.len() && (bytes[k] == b'"' || bytes[k] == b'\'') {
                        let quote = bytes[k];
                        k += 1;
                        while k < bytes.len() && bytes[k] != quote {
                            k += 1;
                        }
                        if k < bytes.len() {
                            k += 1;
                        }
                    } else {
                        while k < bytes.len()
                            && !bytes[k].is_ascii_whitespace()
                            && bytes[k] != b'>'
                        {
                            k += 1;
                        }
                    }
                    if attr_end > j {
                        i = k;
                        continue;
                    }
                }
            }
        }
        let ch = input[i..].chars().next().unwrap_or(' ');
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

pub fn extract_html_tag(html: &str, tag: &str) -> Option<String> {
    let lower = html.to_ascii_lowercase();
    let open = format!("<{}", tag);
    let close = format!("</{}>", tag);
    let start = lower.find(&open)?;
    let content_start = start + lower[start..].find('>')? + 1;
    let end = content_start + lower[content_start..].find(&close)?;
    let raw = html[content_start..end].trim();
    if raw.is_empty() {
        None
    } else {
        Some(raw.to_string())
    }
}

pub fn strip_html_tags(html: &str) -> String {
    let mut out = String::with_capacity(html.len() / 2);
    let mut in_tag = false;
    for ch in html.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => {
                in_tag = false;
                out.push(' ');
            }
            _ if !in_tag => out.push(ch),
            _ => {}
        }
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

pub fn build_archive_item_from_url(
    storage: &DesktopStorage,
    req: &UrlImportRequest,
    final_url: &str,
    content_type: Option<&str>,
    bytes: &[u8],
) -> Result<ArchiveItem, String> {
    let now = chrono::Utc::now().to_rfc3339();
    let item_id = format!("web_{}", uuid::Uuid::new_v4().simple());
    let sha = storage
        .write_content_object(bytes)
        .map_err(|e| e.to_string())?;
    let is_html = content_type
        .map(|ct| ct.to_ascii_lowercase().contains("html"))
        .unwrap_or_else(|| {
            let sample = String::from_utf8_lossy(&bytes[..bytes.len().min(256)]).to_ascii_lowercase();
            sample.contains("<html") || sample.contains("<!doctype")
        });

    let raw_str = String::from_utf8_lossy(bytes).to_string();
    let sanitized_html = if is_html {
        Some(sanitize_imported_html(&raw_str))
    } else {
        None
    };
    let extracted_title = if is_html {
        extract_html_tag(&raw_str, "title")
    } else {
        None
    };
    let title = req
        .title
        .clone()
        .filter(|s| !s.trim().is_empty())
        .or(extracted_title)
        .unwrap_or_else(|| final_url.to_string());
    let plain_text = if is_html {
        strip_html_tags(sanitized_html.as_deref().unwrap_or(&raw_str))
    } else {
        raw_str.clone()
    };
    let summary = plain_text.chars().take(240).collect::<String>();
    let domain = reqwest::Url::parse(final_url)
        .ok()
        .and_then(|u| u.host_str().map(|s| s.to_string()));
    let category = req.category.clone().unwrap_or_else(|| {
        if is_html {
            "web".to_string()
        } else {
            "documents".to_string()
        }
    });

    let entry_name = if is_html { "index.html" } else { "content.txt" };
    let item = ArchiveItem {
        id: item_id,
        title,
        category,
        sub_category: if is_html { "article" } else { "file" }.to_string(),
        summary: if summary.is_empty() { None } else { Some(summary) },
        source: serde_json::json!({
            "sourceType": "url",
            "originalUrl": final_url,
            "domain": domain,
        }),
        content: serde_json::json!({
            "entrypoint": entry_name,
            "mimeType": content_type,
            "sizeBytes": bytes.len(),
            "sha256": sha,
            "rawText": plain_text,
            "htmlEmbedContent": sanitized_html,
            "assets": [{
                "relativePath": entry_name,
                "sizeBytes": bytes.len(),
                "sha256": sha,
            }],
        }),
        metadata: serde_json::json!({
            "tags": req.tags,
            "isFavorite": false,
        }),
        relations: Vec::new(),
        created_at: now.clone(),
        updated_at: now,
    };

    let stored_bytes = sanitized_html
        .as_ref()
        .map(|h| h.as_bytes().to_vec())
        .unwrap_or_else(|| bytes.to_vec());
    storage
        .save_item_with_files(&item, &[(entry_name.to_string(), stored_bytes)])
        .map_err(|e| e.to_string())?;
    Ok(item)
}

pub fn recover_interrupted_jobs(storage: &DesktopStorage) -> Result<usize, String> {
    let conn = storage.open_db().map_err(|e| e.to_string())?;
    let now = chrono::Utc::now().to_rfc3339();
    let changed = conn
        .execute(
            "UPDATE import_queue SET status = 'paused', stage = 'Recovered after restart', error = 'Interrupted by application shutdown; resume to retry.', updated_at = ?1 WHERE status = 'running'",
            params![now],
        )
        .map_err(|e| e.to_string())?;
    Ok(changed)
}

pub fn enqueue_job(
    storage: &DesktopStorage,
    title: &str,
    kind: &str,
    source_label: &str,
    request_json: Option<&str>,
    can_resume: bool,
) -> Result<ImportQueueJob, String> {
    let now = chrono::Utc::now().to_rfc3339();
    let job = ImportQueueJob {
        job_id: format!("job_{}", uuid::Uuid::new_v4().simple()),
        title: title.to_string(),
        kind: kind.to_string(),
        source_label: source_label.to_string(),
        status: "queued".to_string(),
        progress_percent: 0,
        downloaded_bytes: 0,
        total_bytes: None,
        speed_bytes_per_sec: 0.0,
        stage: "Queued".to_string(),
        failed_stage: None,
        error: None,
        warnings: Vec::new(),
        imported_item_ids: Vec::new(),
        can_resume,
        created_at: now.clone(),
        updated_at: now,
    };
    let conn = storage.open_db().map_err(|e| e.to_string())?;
    conn.execute(
        r#"INSERT INTO import_queue
           (job_id, title, kind, source_label, status, progress_percent, downloaded_bytes, total_bytes, speed_bytes_per_sec, stage, failed_stage, error, warnings_json, imported_item_ids_json, request_json, can_resume, created_at, updated_at)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, NULL, NULL, '[]', '[]', ?11, ?12, ?13, ?14)"#,
        params![
            job.job_id,
            job.title,
            job.kind,
            job.source_label,
            job.status,
            job.progress_percent,
            job.downloaded_bytes,
            job.total_bytes,
            job.speed_bytes_per_sec,
            job.stage,
            request_json,
            can_resume as i64,
            job.created_at,
            job.updated_at,
        ],
    )
    .map_err(|e| e.to_string())?;
    Ok(job)
}

pub fn update_queue_job(
    storage: &DesktopStorage,
    job_id: &str,
    status: &str,
    progress_percent: i64,
    downloaded_bytes: i64,
    total_bytes: Option<i64>,
    speed_bytes_per_sec: f64,
    stage: &str,
    error: Option<&str>,
    imported_item_ids: &[String],
) -> Result<(), String> {
    let conn = storage.open_db().map_err(|e| e.to_string())?;
    let now = chrono::Utc::now().to_rfc3339();
    let failed_stage = if status == "failed" { Some(stage) } else { None };
    let ids_json = serde_json::to_string(imported_item_ids).unwrap_or_else(|_| "[]".to_string());
    conn.execute(
        r#"UPDATE import_queue
           SET status = ?1, progress_percent = ?2, downloaded_bytes = ?3, total_bytes = ?4,
               speed_bytes_per_sec = ?5, stage = ?6, failed_stage = ?7, error = ?8,
               imported_item_ids_json = ?9, updated_at = ?10
           WHERE job_id = ?11"#,
        params![
            status,
            progress_percent,
            downloaded_bytes,
            total_bytes,
            speed_bytes_per_sec,
            stage,
            failed_stage,
            error,
            ids_json,
            now,
            job_id
        ],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn list_queue_jobs(storage: &DesktopStorage) -> Result<Vec<ImportQueueJob>, String> {
    let conn = storage.open_db().map_err(|e| e.to_string())?;
    let mut stmt = conn
        .prepare(
            "SELECT job_id, title, kind, source_label, status, progress_percent, downloaded_bytes, total_bytes, speed_bytes_per_sec, stage, failed_stage, error, warnings_json, imported_item_ids_json, can_resume, created_at, updated_at FROM import_queue ORDER BY created_at DESC LIMIT 200",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| {
            let warnings_raw: String = row.get(12)?;
            let ids_raw: String = row.get(13)?;
            Ok(ImportQueueJob {
                job_id: row.get(0)?,
                title: row.get(1)?,
                kind: row.get(2)?,
                source_label: row.get(3)?,
                status: row.get(4)?,
                progress_percent: row.get(5)?,
                downloaded_bytes: row.get(6)?,
                total_bytes: row.get(7)?,
                speed_bytes_per_sec: row.get(8)?,
                stage: row.get(9)?,
                failed_stage: row.get(10)?,
                error: row.get(11)?,
                warnings: serde_json::from_str(&warnings_raw).unwrap_or_default(),
                imported_item_ids: serde_json::from_str(&ids_raw).unwrap_or_default(),
                can_resume: row.get::<_, i64>(14)? != 0,
                created_at: row.get(15)?,
                updated_at: row.get(16)?,
            })
        })
        .map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r.map_err(|e| e.to_string())?);
    }
    Ok(out)
}

pub fn get_job_request_json(storage: &DesktopStorage, job_id: &str) -> Result<Option<(String, String)>, String> {
    let conn = storage.open_db().map_err(|e| e.to_string())?;
    let row = conn
        .query_row(
            "SELECT kind, COALESCE(request_json, '') FROM import_queue WHERE job_id = ?1",
            params![job_id],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
        )
        .ok();
    Ok(row)
}

pub fn set_job_status(storage: &DesktopStorage, job_id: &str, status: &str, stage: &str) -> Result<(), String> {
    let conn = storage.open_db().map_err(|e| e.to_string())?;
    let now = chrono::Utc::now().to_rfc3339();
    conn.execute(
        "UPDATE import_queue SET status = ?1, stage = ?2, updated_at = ?3 WHERE job_id = ?4",
        params![status, stage, now, job_id],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

// --- MediaWiki XML inspection & import (zero external dependencies) ---

const MAX_WIKI_XML_BYTES: usize = 50 * 1024 * 1024;
const MAX_WIKI_PAGES: usize = 10_000;

fn parse_wiki_dump(xml: &str) -> Result<(String, Vec<ParsedWikiPage>), String> {
    if xml.len() > MAX_WIKI_XML_BYTES {
        return Err("MediaWiki XML dump exceeds 50 MiB limit.".into());
    }
    if !xml.contains("<mediawiki") && !xml.contains("<page>") {
        return Err("Invalid MediaWiki XML dump (missing <mediawiki> or <page> elements).".into());
    }
    let site_name = extract_xml_value(xml, "sitename").unwrap_or_else(|| "MediaWiki".to_string());
    let mut pages = Vec::new();
    let mut cursor = 0usize;
    while let Some(rel_start) = xml[cursor..].find("<page>") {
        if pages.len() >= MAX_WIKI_PAGES {
            return Err(format!(
                "MediaWiki XML dump exceeds maximum page limit ({}).",
                MAX_WIKI_PAGES
            ));
        }
        let start = cursor + rel_start;
        let Some(rel_end) = xml[start..].find("</page>") else {
            break;
        };
        let block = &xml[start..start + rel_end + 7];
        cursor = start + rel_end + 7;

        let Some(title) = extract_xml_value(block, "title") else {
            continue;
        };
        let revision_id = extract_xml_value(block, "revision")
            .and_then(|rev| extract_xml_value(&rev, "id"));
        let text = extract_xml_value(block, "text").unwrap_or_default();
        let (categories, links, media_refs) = extract_wiki_refs(&text);
        pages.push(ParsedWikiPage {
            title,
            text,
            categories,
            links,
            media_refs,
            revision_id,
        });
    }
    Ok((site_name, pages))
}

fn extract_xml_value(input: &str, tag: &str) -> Option<String> {
    let open = format!("<{}", tag);
    let close = format!("</{}>", tag);
    let mut search_from = 0usize;
    let start = loop {
        let rel = input[search_from..].find(&open)?;
        let idx = search_from + rel;
        let next_byte = input.as_bytes().get(idx + open.len()).copied();
        if matches!(
            next_byte,
            Some(b'>' | b' ' | b'/' | b'\n' | b'\r' | b'\t')
        ) {
            break idx;
        }
        search_from = idx + open.len();
    };
    let after_open = start + input[start..].find('>')? + 1;
    let end = after_open + input[after_open..].find(&close)?;
    let raw = input[after_open..end]
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&amp;", "&");
    Some(raw.trim().to_string())
}

fn extract_wiki_refs(text: &str) -> (Vec<String>, Vec<String>, Vec<String>) {
    let mut cats = HashSet::new();
    let mut links = HashSet::new();
    let mut media = HashSet::new();
    let mut cursor = 0usize;
    while let Some(rel_start) = text[cursor..].find("[[") {
        let start = cursor + rel_start + 2;
        let Some(rel_end) = text[start..].find("]]") else {
            break;
        };
        let inner = text[start..start + rel_end].trim();
        cursor = start + rel_end + 2;
        let target = inner.split('|').next().unwrap_or(inner).trim();
        let lower = target.to_ascii_lowercase();
        if lower.starts_with("category:") || lower.starts_with("kategori:") {
            if let Some(c) = target.split(':').nth(1) {
                cats.insert(c.trim().to_string());
            }
        } else if lower.starts_with("file:")
            || lower.starts_with("image:")
            || lower.starts_with("dosya:")
        {
            media.insert(target.to_string());
        } else if !target.is_empty() {
            links.insert(target.to_string());
        }
    }
    (
        cats.into_iter().collect(),
        links.into_iter().collect(),
        media.into_iter().collect(),
    )
}

pub fn inspect_wiki_xml(xml: &str) -> WikiInspectResult {
    match parse_wiki_dump(xml) {
        Ok((site_name, pages)) => {
            let mut cat_set = HashSet::new();
            let mut summaries = Vec::new();
            for p in &pages {
                for c in &p.categories {
                    cat_set.insert(c.clone());
                }
                summaries.push(WikiPageSummary {
                    title: p.title.clone(),
                    categories: p.categories.clone(),
                    links_count: p.links.len(),
                    media_count: p.media_refs.len(),
                    revision_id: p.revision_id.clone(),
                });
            }
            let mut categories: Vec<String> = cat_set.into_iter().collect();
            categories.sort();
            WikiInspectResult {
                valid: true,
                error: None,
                site_info: Some(WikiSiteInfo { site_name }),
                page_count: pages.len(),
                pages: summaries,
                categories,
            }
        }
        Err(err) => WikiInspectResult {
            valid: false,
            error: Some(err),
            site_info: None,
            page_count: 0,
            pages: Vec::new(),
            categories: Vec::new(),
        },
    }
}

pub fn import_wiki_xml(
    storage: &DesktopStorage,
    req: &WikiImportRequest,
) -> Result<ImportOperationResult, String> {
    let (site_name, parsed_pages) = parse_wiki_dump(&req.xml_content)?;
    let selected_set: HashSet<String> = req
        .selected_titles
        .clone()
        .unwrap_or_default()
        .into_iter()
        .collect();
    let existing = storage.list_items(None).map_err(|e| e.to_string())?;
    let mut existing_by_title: HashMap<String, ArchiveItem> = HashMap::new();
    for it in existing {
        if it.sub_category == "wiki" {
            existing_by_title.insert(it.title.to_ascii_lowercase(), it);
        }
    }

    let mut imported = Vec::new();
    let mut warnings = Vec::new();

    for page in parsed_pages {
        if req.mode == "selective" && !selected_set.contains(&page.title) {
            continue;
        }
        if req.mode == "category" {
            if let Some(target_cat) = &req.target_category {
                if !page
                    .categories
                    .iter()
                    .any(|c| c.eq_ignore_ascii_case(target_cat))
                {
                    continue;
                }
            }
        }

        let lower_title = page.title.to_ascii_lowercase();
        let existing_item = existing_by_title.get(&lower_title);
        if existing_item.is_some() && req.duplicate_policy == "skip" {
            continue;
        }

        let item_id = if let Some(prev) = existing_item {
            let _ = storage.preserve_version(&prev.id, "wiki_import_update");
            prev.id.clone()
        } else {
            format!("wiki_{}", uuid::Uuid::new_v4().simple())
        };
        let now = chrono::Utc::now().to_rfc3339();
        let sha = storage
            .write_content_object(page.text.as_bytes())
            .map_err(|e| e.to_string())?;
        let summary = page.text.chars().take(240).collect::<String>();
        let relations: Vec<serde_json::Value> = page
            .links
            .iter()
            .take(50)
            .map(|l| {
                serde_json::json!({
                    "relationType": "wiki_link",
                    "targetTitle": l,
                    "label": "Wiki bağlantısı",
                })
            })
            .collect();
        if !page.media_refs.is_empty() {
            warnings.push(format!(
                "\"{}\": {} eksik medya referansı tespit edildi.",
                page.title,
                page.media_refs.len()
            ));
        }

        let mut tags = vec!["wiki".to_string(), site_name.to_ascii_lowercase()];
        for c in &page.categories {
            tags.push(c.to_ascii_lowercase());
        }

        let item = ArchiveItem {
            id: item_id,
            title: page.title.clone(),
            category: "web".to_string(),
            sub_category: "wiki".to_string(),
            summary: if summary.is_empty() { None } else { Some(summary) },
            source: serde_json::json!({
                "sourceType": "wiki_xml",
                "author": site_name,
            }),
            content: serde_json::json!({
                "entrypoint": "index.html",
                "sizeBytes": page.text.len(),
                "sha256": sha,
                "rawText": page.text,
                "assets": [{
                    "relativePath": "article.txt",
                    "sizeBytes": page.text.len(),
                    "sha256": sha,
                }],
            }),
            metadata: serde_json::json!({
                "tags": tags,
                "isFavorite": false,
                "version": page.revision_id.unwrap_or_else(|| "1".to_string()),
            }),
            relations,
            created_at: now.clone(),
            updated_at: now,
        };

        storage
            .save_item_with_files(&item, &[("article.txt".to_string(), page.text.into_bytes())])
            .map_err(|e| e.to_string())?;
        imported.push(item);
    }

    Ok(ImportOperationResult {
        items: imported,
        warnings,
    })
}
