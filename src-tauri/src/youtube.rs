//! Safe YouTube (`yt-dlp`) Archiver for Tauri 2 Rust Backend.
//!
//! Safeguards:
//! - Executes the resolved `yt-dlp` binary directly with explicit argument arrays (zero shell).
//! - Passes `--no-config`, `--no-exec`, `--no-playlist`, `--restrict-filenames`, and `--windows-filenames`.
//! - Downloads into an isolated staging directory under `.offlineweb/cache/yt_<item_id>` first.
//! - Drains stdout and stderr concurrently with bounded memory (64 KiB tail buffers) to prevent
//!   pipe deadlocks and unbounded memory growth.
//! - Polls `try_wait()` for immediate child process cancellation and timeout enforcement without
//!   holding the global storage Mutex.
//! - Rejects symlinks and unsafe paths before committing outputs into `Library/YouTube/<item_id>`.

use crate::importer::CancelRegistry;
use crate::security::{safe_join_within, validate_archive_entry_path};
use crate::storage::{ArchiveItem, DesktopStorage};
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const MAX_OUTPUT_TAIL_BYTES: usize = 64 * 1024;
const DETECT_TIMEOUT: Duration = Duration::from_secs(10);
const UPDATE_TIMEOUT: Duration = Duration::from_secs(60);
const ARCHIVE_TIMEOUT: Duration = Duration::from_secs(30 * 60);
const POLL_INTERVAL: Duration = Duration::from_millis(150);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct YtDlpStatus {
    pub installed: bool,
    pub version: Option<String>,
    pub binary_path: Option<String>,
    pub guidance: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct YtDlpUpdateResult {
    pub updated: bool,
    pub output: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct YtDlpProgressInfo {
    pub percent: f64,
    pub downloaded_bytes: Option<u64>,
    pub total_bytes: Option<u64>,
    pub speed_bytes_per_sec: Option<f64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct YouTubeArchiveRequest {
    pub url: String,
    pub mode: String, // video | audio | metadata_only | comments_only
    pub format: Option<String>,
    pub download_thumbnail: bool,
    pub download_subtitles: bool,
    pub include_auto_subtitles: bool,
    pub download_comments: bool,
    pub include_replies: bool,
    pub comment_limit: usize,
    #[serde(default)]
    pub tags: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct YouTubeArchiveResponse {
    pub item: ArchiveItem,
    pub warnings: Vec<String>,
}

pub fn validate_youtube_url(url_str: &str) -> Result<String, String> {
    let trimmed = url_str.trim();
    if trimmed.is_empty() || trimmed.len() > 2048 {
        return Err("YouTube URL is empty or too long.".into());
    }
    if trimmed.starts_with('-') {
        return Err("YouTube URL cannot start with '-'.".into());
    }
    let parsed = reqwest::Url::parse(trimmed).map_err(|e| format!("Invalid URL: {}", e))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("Only http/https YouTube URLs are allowed.".into());
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("Credentials in YouTube URL are disallowed.".into());
    }
    let host = parsed
        .host_str()
        .unwrap_or("")
        .trim_end_matches('.')
        .to_ascii_lowercase();
    let allowed = matches!(
        host.as_str(),
        "youtube.com"
            | "www.youtube.com"
            | "m.youtube.com"
            | "music.youtube.com"
            | "youtu.be"
    );
    if !allowed {
        return Err(format!("Unsupported YouTube host: {}", host));
    }
    Ok(parsed.to_string())
}

fn apply_no_window(cmd: &mut Command) -> &mut Command {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    cmd
}

fn find_ytdlp_binary() -> Option<PathBuf> {
    let cmd_name = if cfg!(windows) { "where" } else { "which" };
    let mut cmd = Command::new(cmd_name);
    cmd.arg("yt-dlp");
    let out = apply_no_window(&mut cmd).output().ok()?;
    if !out.status.success() {
        return None;
    }
    let line = String::from_utf8_lossy(&out.stdout)
        .lines()
        .next()?
        .trim()
        .to_string();
    if line.is_empty() {
        return None;
    }
    let pb = PathBuf::from(&line);
    if pb.is_file() {
        Some(pb)
    } else {
        None
    }
}

fn append_bounded_tail(buf: &mut Vec<u8>, chunk: &[u8]) {
    if chunk.len() >= MAX_OUTPUT_TAIL_BYTES {
        buf.clear();
        buf.extend_from_slice(&chunk[chunk.len() - MAX_OUTPUT_TAIL_BYTES..]);
        return;
    }
    let overflow = (buf.len() + chunk.len()).saturating_sub(MAX_OUTPUT_TAIL_BYTES);
    if overflow > 0 {
        buf.drain(0..overflow);
    }
    buf.extend_from_slice(chunk);
}

fn read_stream_bounded<R: Read>(mut reader: R) -> String {
    let mut tail = Vec::with_capacity(4096);
    let mut chunk = [0u8; 4096];
    loop {
        match reader.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => append_bounded_tail(&mut tail, &chunk[..n]),
            Err(_) => break,
        }
    }
    String::from_utf8_lossy(&tail).to_string()
}

fn wait_with_timeout(
    child: &mut Child,
    timeout: Duration,
) -> Result<std::process::ExitStatus, String> {
    let deadline = Instant::now() + timeout;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return Ok(status),
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err("Process timed out and was terminated.".into());
                }
                std::thread::sleep(POLL_INTERVAL);
            }
            Err(e) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(e.to_string());
            }
        }
    }
}

pub fn detect_ytdlp() -> YtDlpStatus {
    let Some(binary_path) = find_ytdlp_binary() else {
        return YtDlpStatus {
            installed: false,
            version: None,
            binary_path: None,
            guidance: "yt-dlp sistem PATH içinde bulunamadı. Kurulum için: Linux/macOS 'pipx install yt-dlp' veya 'brew install yt-dlp', Windows 'winget install yt-dlp.yt-dlp'.".to_string(),
        };
    };

    let mut cmd = Command::new(&binary_path);
    cmd.args(["--no-config", "--version"])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = match apply_no_window(&mut cmd).spawn() {
        Ok(c) => c,
        Err(e) => {
            return YtDlpStatus {
                installed: false,
                version: None,
                binary_path: Some(binary_path.to_string_lossy().to_string()),
                guidance: format!("yt-dlp bulundu ancak çalıştırılamadı: {}", e),
            };
        }
    };

    let stdout_handle = child
        .stdout
        .take()
        .map(|s| std::thread::spawn(move || read_stream_bounded(s)));
    let stderr_handle = child
        .stderr
        .take()
        .map(|s| std::thread::spawn(move || read_stream_bounded(s)));

    match wait_with_timeout(&mut child, DETECT_TIMEOUT) {
        Ok(status) if status.success() => {
            let ver = stdout_handle
                .and_then(|h| h.join().ok())
                .unwrap_or_default()
                .trim()
                .to_string();
            if let Some(h) = stderr_handle {
                let _ = h.join();
            }
            YtDlpStatus {
                installed: true,
                version: if ver.is_empty() { None } else { Some(ver) },
                binary_path: Some(binary_path.to_string_lossy().to_string()),
                guidance: "yt-dlp kurulu ve çevrimdışı YouTube arşivlemeye hazır.".to_string(),
            }
        }
        Ok(_) | Err(_) => {
            if let Some(h) = stdout_handle {
                let _ = h.join();
            }
            let err_txt = stderr_handle
                .and_then(|h| h.join().ok())
                .unwrap_or_default();
            YtDlpStatus {
                installed: false,
                version: None,
                binary_path: Some(binary_path.to_string_lossy().to_string()),
                guidance: format!(
                    "yt-dlp sürüm doğrulaması başarısız oldu: {}",
                    err_txt.trim()
                ),
            }
        }
    }
}

pub fn update_ytdlp() -> YtDlpUpdateResult {
    let Some(binary_path) = find_ytdlp_binary() else {
        return YtDlpUpdateResult {
            updated: false,
            output: "yt-dlp sistem PATH içinde bulunamadı. Önce yt-dlp kurulumu yapılmalıdır."
                .to_string(),
        };
    };

    let mut cmd = Command::new(&binary_path);
    cmd.args(["--no-config", "-U"])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = match apply_no_window(&mut cmd).spawn() {
        Ok(c) => c,
        Err(err) => {
            return YtDlpUpdateResult {
                updated: false,
                output: format!("yt-dlp çalıştırılamadı: {}", err),
            };
        }
    };

    let stdout_handle = child
        .stdout
        .take()
        .map(|s| std::thread::spawn(move || read_stream_bounded(s)));
    let stderr_handle = child
        .stderr
        .take()
        .map(|s| std::thread::spawn(move || read_stream_bounded(s)));

    match wait_with_timeout(&mut child, UPDATE_TIMEOUT) {
        Ok(status) => {
            let stdout = stdout_handle
                .and_then(|h| h.join().ok())
                .unwrap_or_default();
            let stderr = stderr_handle
                .and_then(|h| h.join().ok())
                .unwrap_or_default();
            let combined = format!("{}\n{}", stdout.trim(), stderr.trim())
                .trim()
                .to_string();
            YtDlpUpdateResult {
                updated: status.success(),
                output: if combined.is_empty() {
                    "yt-dlp güncelleme tamamlandı.".to_string()
                } else {
                    combined
                },
            }
        }
        Err(err) => {
            if let Some(h) = stdout_handle {
                let _ = h.join();
            }
            if let Some(h) = stderr_handle {
                let _ = h.join();
            }
            YtDlpUpdateResult {
                updated: false,
                output: format!("yt-dlp güncellemesi zaman aşımına uğradı: {}", err),
            }
        }
    }
}

fn parse_unit_bytes(num_str: &str, unit: &str) -> Option<u64> {
    let n: f64 = num_str.parse().ok()?;
    let mult = match unit.to_ascii_lowercase().as_str() {
        "b" => 1.0,
        "kib" => 1024.0,
        "kb" => 1000.0,
        "mib" => 1024.0 * 1024.0,
        "mb" => 1_000_000.0,
        "gib" => 1024.0 * 1024.0 * 1024.0,
        "gb" => 1_000_000_000.0,
        _ => return None,
    };
    Some((n * mult) as u64)
}

/// Parses a `yt-dlp --newline` stdout progress line without regex crate overhead.
pub fn parse_ytdlp_progress_line(line: &str) -> Option<YtDlpProgressInfo> {
    let trimmed = line.trim();
    if !trimmed.starts_with("[download]") {
        return None;
    }
    let after = trimmed.trim_start_matches("[download]").trim();
    let pct_idx = after.find('%')?;
    let pct_str = after[..pct_idx].split_whitespace().last()?;
    let percent: f64 = pct_str.parse().ok()?;
    if !percent.is_finite() {
        return None;
    }
    let tokens: Vec<&str> = after.split_whitespace().collect();
    let mut total_bytes = None;
    let mut speed_bytes_per_sec = None;

    for i in 0..tokens.len() {
        if tokens[i] == "of" && i + 1 < tokens.len() {
            let size_tok = tokens[i + 1].trim_start_matches('~');
            let split = size_tok
                .find(|c: char| !c.is_ascii_digit() && c != '.')
                .unwrap_or(size_tok.len());
            if split > 0 && split < size_tok.len() {
                total_bytes = parse_unit_bytes(&size_tok[..split], &size_tok[split..]);
            }
        }
        if tokens[i] == "at" && i + 1 < tokens.len() {
            let spd_tok = tokens[i + 1].trim_end_matches("/s");
            let split = spd_tok
                .find(|c: char| !c.is_ascii_digit() && c != '.')
                .unwrap_or(spd_tok.len());
            if split > 0 && split < spd_tok.len() {
                speed_bytes_per_sec =
                    parse_unit_bytes(&spd_tok[..split], &spd_tok[split..]).map(|b| b as f64);
            }
        }
    }

    let downloaded_bytes = total_bytes.map(|t| ((t as f64) * (percent / 100.0)) as u64);
    Some(YtDlpProgressInfo {
        percent: percent.clamp(0.0, 100.0),
        downloaded_bytes,
        total_bytes,
        speed_bytes_per_sec,
    })
}

pub fn build_ytdlp_args(req: &YouTubeArchiveRequest, safe_url: &str, out_dir: &str) -> Vec<String> {
    let mut args = vec![
        "--no-config".to_string(),
        "--no-exec".to_string(),
        "--no-playlist".to_string(),
        "--restrict-filenames".to_string(),
        "--windows-filenames".to_string(),
        "--newline".to_string(),
        "--write-info-json".to_string(),
        "--paths".to_string(),
        out_dir.to_string(),
        "-o".to_string(),
        "video.%(ext)s".to_string(),
    ];

    match req.mode.as_str() {
        "metadata_only" | "comments_only" => {
            args.push("--skip-download".to_string());
        }
        "audio" => {
            args.push("-x".to_string());
            if let Some(fmt) = req
                .format
                .as_deref()
                .filter(|f| *f == "mp3" || *f == "m4a" || *f == "opus")
            {
                args.push("--audio-format".to_string());
                args.push(fmt.to_string());
            }
        }
        _ => {
            if req.format.as_deref() == Some("mp4") {
                args.push("-f".to_string());
                args.push("bestvideo[ext=mp4]+bestaudio[ext=m4a]/best[ext=mp4]/best".to_string());
            }
        }
    }

    if req.download_thumbnail {
        args.push("--write-thumbnail".to_string());
    }
    if req.download_subtitles {
        args.push("--write-subs".to_string());
        if req.include_auto_subtitles {
            args.push("--write-auto-subs".to_string());
        }
        args.push("--sub-format".to_string());
        args.push("vtt".to_string());
    }
    if req.download_comments || req.mode == "comments_only" {
        args.push("--write-comments".to_string());
        let limit = req.comment_limit.clamp(1, 2000);
        let max_replies = if req.include_replies { limit } else { 0 };
        args.push("--extractor-args".to_string());
        args.push(format!(
            "youtube:max_comments={},{},{},{}",
            limit, limit, max_replies, limit
        ));
    }

    args.push("--".to_string());
    args.push(safe_url.to_string());
    args
}

fn copy_dir_regular_files(src: &Path, dst: &Path) -> Result<(), String> {
    fs::create_dir_all(dst).map_err(|e| e.to_string())?;
    for entry in walkdir::WalkDir::new(src).into_iter().filter_map(Result::ok) {
        if entry.path_is_symlink() {
            return Err(format!(
                "Refusing to commit symlink produced by yt-dlp: {}",
                entry.path().display()
            ));
        }
        if !entry.file_type().is_file() {
            continue;
        }
        let rel = entry
            .path()
            .strip_prefix(src)
            .map_err(|e| e.to_string())?
            .to_string_lossy()
            .replace('\\', "/");
        let clean_rel = validate_archive_entry_path(&rel, 8).map_err(|e| e.to_string())?;
        if clean_rel.eq_ignore_ascii_case("manifest.json") {
            continue;
        }
        let target = safe_join_within(dst, &clean_rel).map_err(|e| e.to_string())?;
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        if fs::rename(entry.path(), &target).is_err() {
            fs::copy(entry.path(), &target).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

/// Runs `yt-dlp` safely without holding the storage lock during download execution.
pub fn archive_youtube(
    storage_arc: Arc<Mutex<DesktopStorage>>,
    cancels: &CancelRegistry,
    req: &YouTubeArchiveRequest,
    job_id: &str,
) -> Result<YouTubeArchiveResponse, String> {
    let safe_url = validate_youtube_url(&req.url)?;
    let status = detect_ytdlp();
    let Some(binary_str) = status.binary_path.filter(|_| status.installed) else {
        return Err(status.guidance);
    };

    let item_id = format!("yt_{}", uuid::Uuid::new_v4().simple());
    let (staging_dir, final_dir) = {
        let storage = storage_arc.lock().map_err(|e| e.to_string())?;
        let stage = safe_join_within(&storage.root_dir.join(".offlineweb/cache"), &item_id)
            .map_err(|e| e.to_string())?;
        let final_p = safe_join_within(&storage.root_dir.join("Library/YouTube"), &item_id)
            .map_err(|e| e.to_string())?;
        (stage, final_p)
    };
    fs::create_dir_all(&staging_dir).map_err(|e| e.to_string())?;

    let Some(cancel_flag) = cancels.try_register(job_id) else {
        let _ = fs::remove_dir_all(&staging_dir);
        return Err("Archive job is already running.".to_string());
    };

    let result = run_ytdlp_staged(
        &storage_arc,
        &binary_str,
        req,
        &safe_url,
        &item_id,
        &staging_dir,
        &final_dir,
        job_id,
        &cancel_flag,
    );

    cancels.remove(job_id);
    if staging_dir.exists() {
        let _ = fs::remove_dir_all(&staging_dir);
    }
    result
}

#[allow(clippy::too_many_arguments)]
fn run_ytdlp_staged(
    storage_arc: &Arc<Mutex<DesktopStorage>>,
    binary_str: &str,
    req: &YouTubeArchiveRequest,
    safe_url: &str,
    item_id: &str,
    staging_dir: &Path,
    final_dir: &Path,
    job_id: &str,
    cancel_flag: &Arc<std::sync::atomic::AtomicBool>,
) -> Result<YouTubeArchiveResponse, String> {
    let args = build_ytdlp_args(req, safe_url, &staging_dir.to_string_lossy());
    let mut cmd = Command::new(binary_str);
    cmd.args(&args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = apply_no_window(&mut cmd)
        .spawn()
        .map_err(|e| format!("Failed to launch yt-dlp: {}", e))?;

    let storage_for_stdout = storage_arc.clone();
    let job_id_owned = job_id.to_string();
    let stdout_handle = child.stdout.take().map(|stdout| {
        std::thread::spawn(move || {
            let mut reader = BufReader::new(stdout);
            let mut line_buf = String::new();
            let mut tail = Vec::with_capacity(2048);
            loop {
                line_buf.clear();
                match reader.read_line(&mut line_buf) {
                    Ok(0) => break,
                    Ok(_) => {
                        if line_buf.len() > 8192 {
                            line_buf.truncate(8192);
                        }
                        append_bounded_tail(&mut tail, line_buf.as_bytes());
                        if let Some(progress) = parse_ytdlp_progress_line(&line_buf) {
                            if let Ok(storage) = storage_for_stdout.lock() {
                                let _ = crate::importer::update_queue_job(
                                    &storage,
                                    &job_id_owned,
                                    "running",
                                    progress.percent as i64,
                                    progress.downloaded_bytes.unwrap_or(0) as i64,
                                    progress.total_bytes.map(|b| b as i64),
                                    progress.speed_bytes_per_sec.unwrap_or(0.0),
                                    "Downloading via yt-dlp",
                                    None,
                                    &[],
                                );
                            }
                        }
                    }
                    Err(_) => break,
                }
            }
            String::from_utf8_lossy(&tail).to_string()
        })
    });

    let stderr_handle = child
        .stderr
        .take()
        .map(|stderr| std::thread::spawn(move || read_stream_bounded(stderr)));

    let deadline = Instant::now() + ARCHIVE_TIMEOUT;
    let exit_status = loop {
        if cancel_flag.load(Ordering::SeqCst) {
            let _ = child.kill();
            let _ = child.wait();
            if let Some(h) = stdout_handle {
                let _ = h.join();
            }
            if let Some(h) = stderr_handle {
                let _ = h.join();
            }
            return Err("YouTube archiving cancelled by user.".to_string());
        }
        if Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            if let Some(h) = stdout_handle {
                let _ = h.join();
            }
            if let Some(h) = stderr_handle {
                let _ = h.join();
            }
            return Err("yt-dlp process timed out after 30 minutes and was terminated.".to_string());
        }
        match child.try_wait() {
            Ok(Some(st)) => break st,
            Ok(None) => std::thread::sleep(POLL_INTERVAL),
            Err(e) => {
                let _ = child.kill();
                let _ = child.wait();
                if let Some(h) = stdout_handle {
                    let _ = h.join();
                }
                if let Some(h) = stderr_handle {
                    let _ = h.join();
                }
                return Err(format!("Failed waiting on yt-dlp process: {}", e));
            }
        }
    };

    if let Some(h) = stdout_handle {
        let _ = h.join();
    }
    let stderr_msg = stderr_handle
        .and_then(|h| h.join().ok())
        .unwrap_or_default();

    if !exit_status.success() {
        return Err(format!(
            "yt-dlp exited with code {:?}: {}",
            exit_status.code(),
            stderr_msg.trim()
        ));
    }

    let info_path = staging_dir.join("video.info.json");
    let info_json: serde_json::Value = if info_path.exists() {
        let meta = fs::symlink_metadata(&info_path).map_err(|e| e.to_string())?;
        if meta.file_type().is_symlink() || meta.len() > 32 * 1024 * 1024 {
            return Err("video.info.json is a symlink or exceeds 32 MiB limit.".into());
        }
        let raw = fs::read_to_string(&info_path).map_err(|e| e.to_string())?;
        serde_json::from_str(&raw).unwrap_or_else(|_| serde_json::json!({}))
    } else {
        serde_json::json!({})
    };

    let title = info_json
        .get("title")
        .and_then(|v| v.as_str())
        .unwrap_or(safe_url)
        .to_string();
    let description = info_json
        .get("description")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let uploader = info_json
        .get("uploader")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());

    // Normalize and persist comments separately for FTS5 indexing & drawer inspection.
    let mut normalized_comments = Vec::new();
    let mut comments_text_parts = Vec::new();
    if let Some(raw_comments) = info_json.get("comments").and_then(|v| v.as_array()) {
        for c in raw_comments.iter().take(req.comment_limit.clamp(1, 2000)) {
            let text = c
                .get("text")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            if text.is_empty() {
                continue;
            }
            comments_text_parts.push(text.clone());
            normalized_comments.push(serde_json::json!({
                "id": c.get("id").and_then(|v| v.as_str()).unwrap_or(""),
                "author": c.get("author").and_then(|v| v.as_str()).unwrap_or("Anonim"),
                "text": text,
                "likes": c.get("like_count").and_then(|v| v.as_i64()).unwrap_or(0),
                "parentId": c.get("parent").and_then(|v| v.as_str()).unwrap_or("root"),
                "publishedAt": c.get("timestamp").and_then(|v| v.as_i64()).map(|ts| ts.to_string()),
            }));
        }
    }

    if !normalized_comments.is_empty() {
        let comments_dir = staging_dir.join("comments");
        fs::create_dir_all(&comments_dir).map_err(|e| e.to_string())?;
        let comments_bytes =
            serde_json::to_vec_pretty(&normalized_comments).map_err(|e| e.to_string())?;
        DesktopStorage::atomic_write_bytes(&comments_dir.join("comments.json"), &comments_bytes)
            .map_err(|e| e.to_string())?;
    }

    if cancel_flag.load(Ordering::SeqCst) {
        return Err("YouTube archiving cancelled by user.".to_string());
    }

    // Move validated regular files from staging to final Library/YouTube/<item_id>.
    copy_dir_regular_files(staging_dir, final_dir)?;

    let mut total_size: u64 = 0;
    let mut assets = Vec::new();
    for entry in walkdir::WalkDir::new(final_dir).into_iter().filter_map(Result::ok) {
        if entry.path_is_symlink() || !entry.file_type().is_file() {
            continue;
        }
        let meta = entry.metadata().map_err(|e| e.to_string())?;
        let rel = entry
            .path()
            .strip_prefix(final_dir)
            .map_err(|e| e.to_string())?
            .to_string_lossy()
            .replace('\\', "/");
        if rel != "manifest.json" {
            let sha = DesktopStorage::sha256_file(entry.path()).map_err(|e| e.to_string())?;
            total_size += meta.len();
            assets.push(serde_json::json!({
                "relativePath": rel,
                "sizeBytes": meta.len(),
                "sha256": sha,
            }));
        }
    }

    let final_info = final_dir.join("video.info.json");
    let manifest_sha = if final_info.exists() {
        DesktopStorage::sha256_file(&final_info).map_err(|e| e.to_string())?
    } else {
        DesktopStorage::sha256_bytes(safe_url.as_bytes())
    };
    let now = chrono::Utc::now().to_rfc3339();
    let mut tags = vec!["youtube".to_string()];
    for t in &req.tags {
        tags.push(t.clone());
    }

    let item = ArchiveItem {
        id: item_id.to_string(),
        title,
        category: "media".to_string(),
        sub_category: "video".to_string(),
        summary: Some(description.chars().take(240).collect::<String>()),
        source: serde_json::json!({
            "sourceType": "youtube",
            "originalUrl": safe_url,
            "domain": "youtube.com",
            "author": uploader,
        }),
        content: serde_json::json!({
            "entrypoint": "video.info.json",
            "sizeBytes": total_size,
            "sha256": manifest_sha,
            "rawText": description,
            "commentsText": comments_text_parts.join(" "),
            "assets": assets,
        }),
        metadata: serde_json::json!({
            "tags": tags,
            "isFavorite": false,
        }),
        relations: Vec::new(),
        created_at: now.clone(),
        updated_at: now,
    };

    let storage = storage_arc.lock().map_err(|e| e.to_string())?;
    storage.save_item(&item).map_err(|e| e.to_string())?;

    let mut warnings = Vec::new();
    if req.download_comments && normalized_comments.is_empty() {
        warnings.push(
            "Video arşivlendi ancak yorum bulunamadı veya yorum indirme kısıtlandı.".to_string(),
        );
    }

    Ok(YouTubeArchiveResponse { item, warnings })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_non_youtube_and_option_injection_urls() {
        assert!(validate_youtube_url("https://www.youtube.com/watch?v=dQw4w9WgXcQ").is_ok());
        assert!(validate_youtube_url("--exec=whoami").is_err());
        assert!(validate_youtube_url("https://evil.example/watch?v=1").is_err());
        assert!(validate_youtube_url("file:///etc/passwd").is_err());
    }

    #[test]
    fn builds_safe_explicit_args_without_shell() {
        let req = YouTubeArchiveRequest {
            url: "https://youtu.be/abc123".into(),
            mode: "video".into(),
            format: Some("mp4".into()),
            download_thumbnail: true,
            download_subtitles: false,
            include_auto_subtitles: false,
            download_comments: false,
            include_replies: false,
            comment_limit: 50,
            tags: vec![],
        };
        let args = build_ytdlp_args(&req, "https://youtu.be/abc123", "/tmp/stage");
        assert!(args.contains(&"--no-config".to_string()));
        assert!(args.contains(&"--no-exec".to_string()));
        assert!(args.contains(&"--restrict-filenames".to_string()));
        assert!(args.contains(&"--windows-filenames".to_string()));
        let sep_pos = args.iter().position(|a| a == "--").expect("missing -- separator");
        assert_eq!(args[sep_pos + 1], "https://youtu.be/abc123");
    }

    #[test]
    fn bounded_tail_caps_memory() {
        let mut buf = Vec::new();
        let big = vec![b'x'; MAX_OUTPUT_TAIL_BYTES + 1024];
        append_bounded_tail(&mut buf, &big);
        assert_eq!(buf.len(), MAX_OUTPUT_TAIL_BYTES);
    }
}

