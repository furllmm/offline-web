//! Manifest-First Rust Storage Engine with SQLite FTS5 v2 catalog,
//! version preservation, safe archive import, and atomic writes.

use crate::security::{safe_join_within, validate_archive_entry_path, validate_safe_id};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{Cursor, Read, Write};
use std::path::{Path, PathBuf};
use thiserror::Error;
use walkdir::WalkDir;

pub const MAX_ARCHIVE_FILES: usize = 2000;
pub const MAX_ARCHIVE_SINGLE_FILE_BYTES: u64 = 50 * 1024 * 1024;
pub const MAX_ARCHIVE_TOTAL_BYTES: u64 = 200 * 1024 * 1024;
pub const MAX_ARCHIVE_DEPTH: usize = 10;
pub const MAX_ARCHIVE_COMPRESSION_RATIO: u64 = 100;

#[derive(Error, Debug)]
pub enum StorageError {
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),
    #[error("SQLite error: {0}")]
    Sqlite(#[from] rusqlite::Error),
    #[error("JSON serialization error: {0}")]
    Json(#[from] serde_json::Error),
    #[error("Security error: {0}")]
    Security(#[from] crate::security::SecurityError),
    #[error("ZIP error: {0}")]
    Zip(#[from] zip::result::ZipError),
    #[error("Storage error: {0}")]
    Custom(String),
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveItem {
    pub id: String,
    pub title: String,
    pub category: String,
    pub sub_category: String,
    #[serde(default)]
    pub summary: Option<String>,
    pub source: serde_json::Value,
    pub content: serde_json::Value,
    pub metadata: serde_json::Value,
    #[serde(default)]
    pub relations: Vec<serde_json::Value>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManifestFile {
    pub schema_version: String,
    pub item: ArchiveItem,
    pub generated_by: String,
    pub exported_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IntegrityCheckResult {
    pub checked_count: usize,
    pub valid_count: usize,
    pub corrupted_count: usize,
    pub missing_files: Vec<String>,
    #[serde(default)]
    pub orphan_manifests: Vec<String>,
    #[serde(default)]
    pub corrupted_manifests: Vec<String>,
    #[serde(default)]
    pub symlink_warnings: Vec<String>,
    pub duration_ms: u128,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageStats {
    pub total_items: usize,
    pub total_size_bytes: i64,
    pub category_counts: HashMap<String, usize>,
    pub favorite_count: usize,
    pub manifest_count: usize,
    pub catalog_version: String,
    pub is_tauri_desktop: bool,
    pub root_dir: String,
    pub db_path: String,
    pub duplicate_groups_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchSnippetResult {
    pub item: ArchiveItem,
    pub snippet: String,
    pub rank: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct MetadataPatch {
    pub title: Option<String>,
    pub summary: Option<String>,
    pub tags: Option<Vec<String>>,
    pub notes: Option<String>,
    pub upstream_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ItemVersionRecord {
    pub version_id: String,
    pub item_id: String,
    pub reason: String,
    pub sha256: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TempCleanupResult {
    pub removed_count: usize,
    pub removed_paths: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileImportRequest {
    pub file_name: String,
    pub mime_type: Option<String>,
    pub base64_content: String,
    pub title: Option<String>,
    pub category: Option<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    pub license: Option<String>,
    pub author: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportOperationResult {
    pub items: Vec<ArchiveItem>,
    pub warnings: Vec<String>,
}

pub struct DesktopStorage {
    pub root_dir: PathBuf,
    pub db_path: PathBuf,
}

impl DesktopStorage {
    pub fn new(root_dir: PathBuf) -> Result<Self, StorageError> {
        let storage = Self {
            db_path: root_dir.join(".offlineweb").join("catalog.db"),
            root_dir,
        };
        storage.ensure_layout()?;
        storage.init_db()?;
        Ok(storage)
    }

    pub fn ensure_layout(&self) -> Result<(), StorageError> {
        let dirs = [
            "Library/Web",
            "Library/Wiki",
            "Library/Media",
            "Library/Software",
            "Library/Games",
            "Library/YouTube",
            "Library/Documents",
            "Objects",
            "Collections",
            "Exports",
            ".offlineweb/thumbnails",
            ".offlineweb/cache",
            ".offlineweb/logs",
            ".offlineweb/runtimes/ruffle",
        ];
        for rel in dirs {
            fs::create_dir_all(self.root_dir.join(rel))?;
        }
        Ok(())
    }

    pub fn open_db(&self) -> Result<Connection, StorageError> {
        let conn = Connection::open(&self.db_path)?;
        conn.execute_batch(
            "PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;",
        )?;
        Ok(conn)
    }

    pub fn init_db(&self) -> Result<(), StorageError> {
        let conn = self.open_db()?;
        conn.execute_batch(
            r#"
            CREATE TABLE IF NOT EXISTS schema_migrations (
                version INTEGER PRIMARY KEY,
                applied_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS items (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                category TEXT NOT NULL,
                sub_category TEXT NOT NULL,
                summary TEXT,
                sha256 TEXT NOT NULL,
                size_bytes INTEGER NOT NULL DEFAULT 0,
                is_favorite INTEGER NOT NULL DEFAULT 0,
                manifest_path TEXT NOT NULL,
                item_json TEXT NOT NULL,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_items_category ON items(category, sub_category);
            CREATE INDEX IF NOT EXISTS idx_items_sha256 ON items(sha256);

            CREATE VIRTUAL TABLE IF NOT EXISTS items_fts USING fts5(
                id UNINDEXED,
                title,
                summary,
                raw_text,
                tags,
                notes,
                comments_text
            );

            CREATE TABLE IF NOT EXISTS item_versions (
                version_id TEXT PRIMARY KEY,
                item_id TEXT NOT NULL,
                reason TEXT NOT NULL,
                sha256 TEXT NOT NULL,
                manifest_json TEXT NOT NULL,
                created_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_item_versions_item ON item_versions(item_id, created_at DESC);

            CREATE TABLE IF NOT EXISTS import_queue (
                job_id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                kind TEXT NOT NULL,
                source_label TEXT NOT NULL,
                status TEXT NOT NULL,
                progress_percent INTEGER NOT NULL DEFAULT 0,
                downloaded_bytes INTEGER NOT NULL DEFAULT 0,
                total_bytes INTEGER,
                speed_bytes_per_sec REAL NOT NULL DEFAULT 0,
                stage TEXT NOT NULL,
                failed_stage TEXT,
                error TEXT,
                warnings_json TEXT NOT NULL DEFAULT '[]',
                imported_item_ids_json TEXT NOT NULL DEFAULT '[]',
                request_json TEXT,
                can_resume INTEGER NOT NULL DEFAULT 1,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS nearby_devices (
                device_id TEXT PRIMARY KEY,
                device_name TEXT NOT NULL,
                token_hash TEXT NOT NULL UNIQUE,
                permissions TEXT NOT NULL DEFAULT 'read_only',
                paired_at TEXT NOT NULL,
                token_expires_at TEXT,
                revoked_at TEXT
            );

            CREATE TABLE IF NOT EXISTS nearby_transfers (
                transfer_id TEXT PRIMARY KEY,
                direction TEXT NOT NULL,
                peer_name TEXT NOT NULL,
                item_id TEXT NOT NULL,
                item_title TEXT NOT NULL,
                conflict_policy TEXT NOT NULL DEFAULT 'keep_both',
                status TEXT NOT NULL,
                progress_percent INTEGER NOT NULL DEFAULT 0,
                transferred_bytes INTEGER NOT NULL DEFAULT 0,
                total_bytes INTEGER NOT NULL DEFAULT 0,
                speed_bytes_per_sec REAL NOT NULL DEFAULT 0,
                verified_sha256 TEXT,
                error TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS update_tracking (
                item_id TEXT PRIMARY KEY,
                upstream_url TEXT NOT NULL,
                enabled INTEGER NOT NULL DEFAULT 1,
                interval_minutes INTEGER NOT NULL DEFAULT 60,
                last_checked_at TEXT
            );

            CREATE TABLE IF NOT EXISTS update_checks (
                id TEXT PRIMARY KEY,
                item_id TEXT NOT NULL,
                status TEXT NOT NULL,
                latest_version TEXT,
                error TEXT,
                checked_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_update_checks_item ON update_checks(item_id, checked_at DESC);

            CREATE TABLE IF NOT EXISTS app_settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
            "#,
        )?;

        // Idempotent migration for existing v2 DBs missing token_expires_at / revoked_at.
        let existing_cols = {
            let mut stmt = conn.prepare("PRAGMA table_info(nearby_devices)")?;
            let rows = stmt.query_map([], |r| r.get::<_, String>(1))?;
            let mut cols = Vec::new();
            for c in rows {
                cols.push(c?);
            }
            cols
        };
        if !existing_cols.iter().any(|c| c == "token_expires_at") {
            conn.execute("ALTER TABLE nearby_devices ADD COLUMN token_expires_at TEXT", [])?;
        }
        if !existing_cols.iter().any(|c| c == "revoked_at") {
            conn.execute("ALTER TABLE nearby_devices ADD COLUMN revoked_at TEXT", [])?;
        }

        conn.execute(
            "INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (3, ?1)",
            params![chrono::Utc::now().to_rfc3339()],
        )?;
        Ok(())
    }

    pub fn category_folder(category: &str, sub_category: &str) -> &'static str {
        if sub_category == "youtube" {
            return "Library/YouTube";
        }
        if sub_category == "wiki" {
            return "Library/Wiki";
        }
        if sub_category == "web_game" || sub_category == "game" {
            return "Library/Games";
        }
        match category {
            "web" => "Library/Web",
            "media" => "Library/Media",
            "software" => "Library/Software",
            "documents" => "Library/Documents",
            _ => "Library/Web",
        }
    }

    pub fn atomic_write_bytes(target_path: &Path, bytes: &[u8]) -> Result<(), StorageError> {
        let parent = target_path
            .parent()
            .ok_or_else(|| StorageError::Custom("Target path missing parent directory".into()))?;
        fs::create_dir_all(parent)?;
        let temp_name = format!(
            ".tmp_{}_{}",
            std::process::id(),
            uuid::Uuid::new_v4().simple()
        );
        let temp_path = target_path.with_file_name(temp_name);
        let write_res: Result<(), std::io::Error> = (|| {
            let mut file = File::create(&temp_path)?;
            file.write_all(bytes)?;
            file.sync_all()?;
            drop(file);
            fs::rename(&temp_path, target_path)?;
            #[cfg(unix)]
            {
                if let Ok(dir) = File::open(parent) {
                    let _ = dir.sync_all();
                }
            }
            Ok(())
        })();
        if let Err(err) = write_res {
            let _ = fs::remove_file(&temp_path);
            return Err(StorageError::Io(err));
        }
        Ok(())
    }

    pub fn sha256_bytes(bytes: &[u8]) -> String {
        let mut hasher = Sha256::new();
        hasher.update(bytes);
        format!("{:x}", hasher.finalize())
    }

    pub fn sha256_file(path: &Path) -> Result<String, StorageError> {
        let mut file = File::open(path)?;
        let mut hasher = Sha256::new();
        let mut buf = [0u8; 65536];
        loop {
            let n = file.read(&mut buf)?;
            if n == 0 {
                break;
            }
            hasher.update(&buf[..n]);
        }
        Ok(format!("{:x}", hasher.finalize()))
    }

    pub fn write_content_object(&self, bytes: &[u8]) -> Result<String, StorageError> {
        let hash = Self::sha256_bytes(bytes);
        let obj_path = safe_join_within(&self.root_dir.join("Objects"), &hash)?;
        if !obj_path.exists() {
            Self::atomic_write_bytes(&obj_path, bytes)?;
        }
        Ok(hash)
    }

    pub fn resolve_item_dir(&self, id: &str) -> Result<Option<PathBuf>, StorageError> {
        validate_safe_id(id)?;
        let conn = self.open_db()?;
        let rel_manifest: Option<String> = conn
            .query_row(
                "SELECT manifest_path FROM items WHERE id = ?1",
                params![id],
                |row| row.get(0),
            )
            .ok();
        if let Some(rel) = rel_manifest {
            let full_manifest = self.root_dir.join(rel);
            if let Some(parent) = full_manifest.parent() {
                let lib_root = self
                    .root_dir
                    .join("Library")
                    .canonicalize()
                    .unwrap_or_else(|_| self.root_dir.join("Library"));
                if parent.exists() {
                    let canon = parent.canonicalize()?;
                    if canon.starts_with(&lib_root) {
                        return Ok(Some(canon));
                    }
                }
            }
        }
        Ok(None)
    }

    pub fn save_item(&self, item: &ArchiveItem) -> Result<(), StorageError> {
        validate_safe_id(&item.id)?;
        let folder = Self::category_folder(&item.category, &item.sub_category);
        let item_dir = safe_join_within(&self.root_dir.join(folder), &item.id)?;
        fs::create_dir_all(&item_dir)?;

        let manifest = ManifestFile {
            schema_version: "1.0.0".to_string(),
            item: item.clone(),
            generated_by: "Offline Web Rust Core v0.4.0".to_string(),
            exported_at: chrono::Utc::now().to_rfc3339(),
        };

        let manifest_path = item_dir.join("manifest.json");
        let manifest_bytes = serde_json::to_vec_pretty(&manifest)?;
        Self::atomic_write_bytes(&manifest_path, &manifest_bytes)?;

        if let Some(html) = item.content.get("htmlEmbedContent").and_then(|v| v.as_str()) {
            let entry_path = item_dir.join("index.html");
            Self::atomic_write_bytes(&entry_path, html.as_bytes())?;
        }

        self.index_item_in_sqlite(item, &manifest_path)
    }

    pub fn save_item_with_files(
        &self,
        item: &ArchiveItem,
        files: &[(String, Vec<u8>)],
    ) -> Result<(), StorageError> {
        validate_safe_id(&item.id)?;
        let folder = Self::category_folder(&item.category, &item.sub_category);
        let item_dir = safe_join_within(&self.root_dir.join(folder), &item.id)?;
        fs::create_dir_all(&item_dir)?;

        for (rel, data) in files {
            let clean_rel = validate_archive_entry_path(rel, MAX_ARCHIVE_DEPTH)?;
            if clean_rel.eq_ignore_ascii_case("manifest.json") {
                return Err(StorageError::Custom(
                    "Refusing to overwrite authoritative manifest.json via asset payload".into(),
                ));
            }
            let target = safe_join_within(&item_dir, &clean_rel)?;
            Self::atomic_write_bytes(&target, data)?;
        }

        self.save_item(item)
    }

    pub fn preserve_version(&self, id: &str, reason: &str) -> Result<Option<ItemVersionRecord>, StorageError> {
        validate_safe_id(id)?;
        let Some(item_dir) = self.resolve_item_dir(id)? else {
            return Ok(None);
        };
        let manifest_path = item_dir.join("manifest.json");
        if !manifest_path.exists() {
            return Ok(None);
        }
        let raw = fs::read_to_string(&manifest_path)?;
        let sha256 = Self::sha256_bytes(raw.as_bytes());
        let version_id = format!("ver_{}", uuid::Uuid::new_v4().simple());
        let created_at = chrono::Utc::now().to_rfc3339();

        let conn = self.open_db()?;
        conn.execute(
            "INSERT INTO item_versions (version_id, item_id, reason, sha256, manifest_json, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![version_id, id, reason, sha256, raw, created_at],
        )?;
        Ok(Some(ItemVersionRecord {
            version_id,
            item_id: id.to_string(),
            reason: reason.to_string(),
            sha256,
            created_at,
        }))
    }

    pub fn list_item_versions(&self, id: &str) -> Result<Vec<ItemVersionRecord>, StorageError> {
        validate_safe_id(id)?;
        let conn = self.open_db()?;
        let mut stmt = conn.prepare(
            "SELECT version_id, item_id, reason, sha256, created_at FROM item_versions WHERE item_id = ?1 ORDER BY created_at DESC",
        )?;
        let rows = stmt.query_map(params![id], |row| {
            Ok(ItemVersionRecord {
                version_id: row.get(0)?,
                item_id: row.get(1)?,
                reason: row.get(2)?,
                sha256: row.get(3)?,
                created_at: row.get(4)?,
            })
        })?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    }

    pub fn index_item_in_sqlite(
        &self,
        item: &ArchiveItem,
        manifest_path: &Path,
    ) -> Result<(), StorageError> {
        let mut conn = self.open_db()?;
        let tx = conn.transaction()?;

        let sha256 = item
            .content
            .get("sha256")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let size_bytes = item
            .content
            .get("sizeBytes")
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        let is_fav = item
            .metadata
            .get("isFavorite")
            .and_then(|v| v.as_bool())
            .unwrap_or(false) as i64;
        let item_json = serde_json::to_string(item)?;
        let rel_manifest = manifest_path
            .strip_prefix(&self.root_dir)
            .unwrap_or(manifest_path)
            .to_string_lossy()
            .to_string();

        tx.execute(
            r#"
            INSERT INTO items (id, title, category, sub_category, summary, sha256, size_bytes, is_favorite, manifest_path, item_json, created_at, updated_at)
            VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
            ON CONFLICT(id) DO UPDATE SET
                title=excluded.title,
                category=excluded.category,
                sub_category=excluded.sub_category,
                summary=excluded.summary,
                sha256=excluded.sha256,
                size_bytes=excluded.size_bytes,
                is_favorite=excluded.is_favorite,
                manifest_path=excluded.manifest_path,
                item_json=excluded.item_json,
                updated_at=excluded.updated_at
            "#,
            params![
                item.id,
                item.title,
                item.category,
                item.sub_category,
                item.summary,
                sha256,
                size_bytes,
                is_fav,
                rel_manifest,
                item_json,
                item.created_at,
                item.updated_at
            ],
        )?;

        tx.execute("DELETE FROM items_fts WHERE id = ?1", params![item.id])?;

        let raw_text = item
            .content
            .get("rawText")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let tags = item
            .metadata
            .get("tags")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|x| x.as_str())
                    .collect::<Vec<_>>()
                    .join(" ")
            })
            .unwrap_or_default();
        let notes = item
            .metadata
            .get("notes")
            .and_then(|v| v.as_str())
            .unwrap_or("");

        let mut comments_text = item
            .content
            .get("commentsText")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();

        if comments_text.is_empty() {
            if let Some(parent) = manifest_path.parent() {
                let comments_file = parent.join("comments").join("comments.json");
                if comments_file.exists() {
                    if let Ok(raw_c) = fs::read_to_string(&comments_file) {
                        if let Ok(arr) = serde_json::from_str::<Vec<serde_json::Value>>(&raw_c) {
                            comments_text = arr
                                .iter()
                                .filter_map(|c| c.get("text").and_then(|t| t.as_str()))
                                .collect::<Vec<_>>()
                                .join(" ");
                        }
                    }
                }
            }
        }

        tx.execute(
            "INSERT INTO items_fts (id, title, summary, raw_text, tags, notes, comments_text) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                item.id,
                item.title,
                item.summary.as_deref().unwrap_or(""),
                raw_text,
                tags,
                notes,
                comments_text
            ],
        )?;

        tx.commit()?;
        Ok(())
    }

    pub fn list_items(&self, search_query: Option<&str>) -> Result<Vec<ArchiveItem>, StorageError> {
        let conn = self.open_db()?;
        let mut results = Vec::new();

        if let Some(q) = search_query.filter(|s| !s.trim().is_empty()) {
            let mut stmt = conn.prepare(
                "SELECT items.item_json FROM items INNER JOIN items_fts ON items.id = items_fts.id WHERE items_fts MATCH ?1 ORDER BY rank",
            )?;
            let safe_q = q
                .split_whitespace()
                .map(|w| format!("\"{}\"*", w.replace('"', "")))
                .collect::<Vec<_>>()
                .join(" ");
            let rows = stmt.query_map(params![safe_q], |row| row.get::<_, String>(0))?;
            for row in rows {
                if let Ok(item) = serde_json::from_str::<ArchiveItem>(&row?) {
                    results.push(item);
                }
            }
        } else {
            let mut stmt = conn.prepare("SELECT item_json FROM items ORDER BY created_at DESC")?;
            let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
            for row in rows {
                if let Ok(item) = serde_json::from_str::<ArchiveItem>(&row?) {
                    results.push(item);
                }
            }
        }

        Ok(results)
    }

    pub fn get_item(&self, id: &str) -> Result<Option<ArchiveItem>, StorageError> {
        validate_safe_id(id)?;
        let conn = self.open_db()?;
        let mut stmt = conn.prepare("SELECT item_json FROM items WHERE id = ?1")?;
        let mut rows = stmt.query_map(params![id], |row| row.get::<_, String>(0))?;
        if let Some(row) = rows.next() {
            let json_str = row?;
            let item: ArchiveItem = serde_json::from_str(&json_str)?;
            return Ok(Some(item));
        }
        Ok(None)
    }

    pub fn delete_item(&self, id: &str) -> Result<bool, StorageError> {
        validate_safe_id(id)?;
        let item_dir = self.resolve_item_dir(id)?;
        let lib_root = self
            .root_dir
            .join("Library")
            .canonicalize()
            .unwrap_or_else(|_| self.root_dir.join("Library"));

        let mut conn = self.open_db()?;
        let tx = conn.transaction()?;
        let affected = tx.execute("DELETE FROM items WHERE id = ?1", params![id])?;
        tx.execute("DELETE FROM items_fts WHERE id = ?1", params![id])?;
        tx.execute("DELETE FROM update_tracking WHERE item_id = ?1", params![id])?;
        tx.commit()?;

        if let Some(dir) = item_dir {
            if let Ok(meta) = fs::symlink_metadata(&dir) {
                if !meta.file_type().is_symlink() && meta.is_dir() {
                    if let Ok(canon) = dir.canonicalize() {
                        if canon.starts_with(&lib_root) && canon != lib_root {
                            fs::remove_dir_all(canon)?;
                        }
                    }
                }
            }
        }

        Ok(affected > 0)
    }

    /// Rebuilds the SQLite catalog & FTS5 index from on-disk `manifest.json` files.
    /// Parses all manifests first and swaps the DB inside a single transaction so a crash
    /// or corrupted manifest never wipes an otherwise healthy catalog.
    pub fn rebuild_catalog_from_manifests(&self) -> Result<usize, StorageError> {
        let lib_dir = self.root_dir.join("Library");
        if !lib_dir.exists() {
            return Ok(0);
        }

        let mut parsed_manifests: Vec<(ArchiveItem, PathBuf)> = Vec::new();
        for entry in WalkDir::new(&lib_dir).into_iter().filter_map(Result::ok) {
            if entry.path_is_symlink() {
                continue;
            }
            if entry.file_type().is_file() && entry.file_name() == "manifest.json" {
                let Ok(raw) = fs::read_to_string(entry.path()) else {
                    continue;
                };
                if let Ok(manifest) = serde_json::from_str::<ManifestFile>(&raw) {
                    if validate_safe_id(&manifest.item.id).is_ok() {
                        parsed_manifests.push((manifest.item, entry.path().to_path_buf()));
                    }
                }
            }
        }

        let mut conn = self.open_db()?;
        let tx = conn.transaction()?;
        tx.execute("DELETE FROM items", [])?;
        tx.execute("DELETE FROM items_fts", [])?;

        let mut restored = 0usize;
        for (item, manifest_path) in &parsed_manifests {
            let sha256 = item
                .content
                .get("sha256")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let size_bytes = item
                .content
                .get("sizeBytes")
                .and_then(|v| v.as_i64())
                .unwrap_or(0);
            let is_fav = item
                .metadata
                .get("isFavorite")
                .and_then(|v| v.as_bool())
                .unwrap_or(false) as i64;
            let item_json = serde_json::to_string(item)?;
            let rel_manifest = manifest_path
                .strip_prefix(&self.root_dir)
                .unwrap_or(manifest_path)
                .to_string_lossy()
                .to_string();

            tx.execute(
                r#"INSERT INTO items (id, title, category, sub_category, summary, sha256, size_bytes, is_favorite, manifest_path, item_json, created_at, updated_at)
                   VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)"#,
                params![
                    item.id,
                    item.title,
                    item.category,
                    item.sub_category,
                    item.summary,
                    sha256,
                    size_bytes,
                    is_fav,
                    rel_manifest,
                    item_json,
                    item.created_at,
                    item.updated_at
                ],
            )?;

            let raw_text = item.content.get("rawText").and_then(|v| v.as_str()).unwrap_or("");
            let tags = item
                .metadata
                .get("tags")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|x| x.as_str())
                        .collect::<Vec<_>>()
                        .join(" ")
                })
                .unwrap_or_default();
            let notes = item.metadata.get("notes").and_then(|v| v.as_str()).unwrap_or("");
            let mut comments_text = item
                .content
                .get("commentsText")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            if comments_text.is_empty() {
                if let Some(parent) = manifest_path.parent() {
                    let comments_file = parent.join("comments").join("comments.json");
                    if comments_file.exists() {
                        if let Ok(raw_c) = fs::read_to_string(&comments_file) {
                            if let Ok(arr) = serde_json::from_str::<Vec<serde_json::Value>>(&raw_c) {
                                comments_text = arr
                                    .iter()
                                    .filter_map(|c| c.get("text").and_then(|t| t.as_str()))
                                    .collect::<Vec<_>>()
                                    .join(" ");
                            }
                        }
                    }
                }
            }
            tx.execute(
                "INSERT INTO items_fts (id, title, summary, raw_text, tags, notes, comments_text) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![
                    item.id,
                    item.title,
                    item.summary.as_deref().unwrap_or(""),
                    raw_text,
                    tags,
                    notes,
                    comments_text
                ],
            )?;
            restored += 1;
        }
        tx.commit()?;
        Ok(restored)
    }

    pub fn check_integrity(&self) -> Result<IntegrityCheckResult, StorageError> {
        let start = std::time::Instant::now();
        let items = self.list_items(None)?;
        let mut indexed_ids = std::collections::HashSet::new();
        let mut valid_count = 0;
        let mut corrupted_count = 0;
        let mut missing_files = Vec::new();
        let mut orphan_manifests = Vec::new();
        let mut corrupted_manifests = Vec::new();
        let mut symlink_warnings = Vec::new();

        for item in &items {
            indexed_ids.insert(item.id.clone());
            let item_dir = match self.resolve_item_dir(&item.id)? {
                Some(d) => d,
                None => {
                    let folder = Self::category_folder(&item.category, &item.sub_category);
                    self.root_dir.join(folder).join(&item.id)
                }
            };
            let manifest_file = item_dir.join("manifest.json");
            if !manifest_file.exists() {
                corrupted_count += 1;
                missing_files.push(format!("{} (Missing manifest.json)", item.title));
                continue;
            }
            if let Ok(meta) = fs::symlink_metadata(&manifest_file) {
                if meta.file_type().is_symlink() {
                    corrupted_count += 1;
                    symlink_warnings.push(format!("{} (manifest.json is a symlink)", item.title));
                    continue;
                }
            }
            let manifest_raw = match fs::read_to_string(&manifest_file) {
                Ok(s) => s,
                Err(e) => {
                    corrupted_count += 1;
                    corrupted_manifests.push(format!("{} ({})", item.title, e));
                    continue;
                }
            };
            if serde_json::from_str::<ManifestFile>(&manifest_raw).is_err() {
                corrupted_count += 1;
                corrupted_manifests.push(format!("{} (Invalid manifest JSON)", item.title));
                continue;
            }

            let sha = item
                .content
                .get("sha256")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            if sha.len() != 64 || !sha.chars().all(|c| c.is_ascii_hexdigit()) {
                corrupted_count += 1;
                missing_files.push(format!("{} (Invalid SHA-256)", item.title));
                continue;
            }

            let mut item_ok = true;
            if let Some(assets) = item.content.get("assets").and_then(|v| v.as_array()) {
                for asset in assets {
                    let rel = match asset.get("relativePath").and_then(|v| v.as_str()) {
                        Some(p) if !p.is_empty() => p,
                        _ => continue,
                    };
                    let expected_sha = asset
                        .get("sha256")
                        .and_then(|v| v.as_str())
                        .unwrap_or("");
                    match safe_join_within(&item_dir, rel) {
                        Ok(asset_path) if asset_path.exists() => {
                            if let Ok(meta) = fs::symlink_metadata(&asset_path) {
                                if meta.file_type().is_symlink() {
                                    item_ok = false;
                                    symlink_warnings.push(format!("{} (Symlink asset: {})", item.title, rel));
                                    continue;
                                }
                                if !meta.is_file() {
                                    item_ok = false;
                                    missing_files.push(format!("{} (Not a regular file: {})", item.title, rel));
                                    continue;
                                }
                            }
                            if expected_sha.len() == 64 {
                                match Self::sha256_file(&asset_path) {
                                    Ok(actual) if actual.eq_ignore_ascii_case(expected_sha) => {}
                                    Ok(_) => {
                                        item_ok = false;
                                        missing_files.push(format!(
                                            "{} (SHA-256 mismatch: {})",
                                            item.title, rel
                                        ));
                                    }
                                    Err(e) => {
                                        item_ok = false;
                                        missing_files.push(format!(
                                            "{} (Read error {}: {})",
                                            item.title, rel, e
                                        ));
                                    }
                                }
                            }
                        }
                        _ => {
                            item_ok = false;
                            missing_files.push(format!(
                                "{} (Missing or unsafe asset: {})",
                                item.title, rel
                            ));
                        }
                    }
                }
            }

            if item_ok {
                valid_count += 1;
            } else {
                corrupted_count += 1;
            }
        }

        // Non-destructively report orphaned or corrupted manifests on disk missing from SQLite.
        let lib_dir = self.root_dir.join("Library");
        if lib_dir.exists() {
            for entry in WalkDir::new(&lib_dir).into_iter().filter_map(Result::ok) {
                if entry.path_is_symlink() {
                    symlink_warnings.push(
                        entry
                            .path()
                            .strip_prefix(&self.root_dir)
                            .unwrap_or(entry.path())
                            .to_string_lossy()
                            .to_string(),
                    );
                    continue;
                }
                if entry.file_type().is_file() && entry.file_name() == "manifest.json" {
                    let rel = entry
                        .path()
                        .strip_prefix(&self.root_dir)
                        .unwrap_or(entry.path())
                        .to_string_lossy()
                        .to_string();
                    match fs::read_to_string(entry.path())
                        .ok()
                        .and_then(|r| serde_json::from_str::<ManifestFile>(&r).ok())
                    {
                        Some(m) => {
                            if !indexed_ids.contains(&m.item.id) {
                                orphan_manifests.push(rel);
                            }
                        }
                        None => {
                            if !corrupted_manifests.iter().any(|c| c.contains(&rel)) {
                                corrupted_manifests.push(rel);
                            }
                        }
                    }
                }
            }
        }

        Ok(IntegrityCheckResult {
            checked_count: items.len(),
            valid_count,
            corrupted_count,
            missing_files,
            orphan_manifests,
            corrupted_manifests,
            symlink_warnings,
            duration_ms: start.elapsed().as_millis(),
        })
    }

    pub fn toggle_favorite(&self, id: &str) -> Result<bool, StorageError> {
        let mut item = self
            .get_item(id)?
            .ok_or_else(|| StorageError::Custom(format!("Item not found: {}", id)))?;
        let current = item
            .metadata
            .get("isFavorite")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        let next = !current;
        if let Some(obj) = item.metadata.as_object_mut() {
            obj.insert("isFavorite".to_string(), serde_json::Value::Bool(next));
        }
        item.updated_at = chrono::Utc::now().to_rfc3339();
        self.save_item(&item)?;
        Ok(next)
    }

    pub fn update_metadata(
        &self,
        id: &str,
        patch: &MetadataPatch,
    ) -> Result<ArchiveItem, StorageError> {
        let mut item = self
            .get_item(id)?
            .ok_or_else(|| StorageError::Custom(format!("Item not found: {}", id)))?;
        if let Some(title) = &patch.title {
            item.title = title.clone();
        }
        if let Some(summary) = &patch.summary {
            item.summary = Some(summary.clone());
        }
        if let Some(obj) = item.metadata.as_object_mut() {
            if let Some(tags) = &patch.tags {
                obj.insert("tags".to_string(), serde_json::to_value(tags)?);
            }
            if let Some(notes) = &patch.notes {
                obj.insert("notes".to_string(), serde_json::Value::String(notes.clone()));
            }
            if let Some(upstream) = &patch.upstream_url {
                obj.insert(
                    "upstreamUrl".to_string(),
                    serde_json::Value::String(upstream.clone()),
                );
            }
        }
        item.updated_at = chrono::Utc::now().to_rfc3339();
        self.save_item(&item)?;
        Ok(item)
    }

    pub fn get_stats(&self) -> Result<StorageStats, StorageError> {
        let items = self.list_items(None)?;
        let mut category_counts: HashMap<String, usize> = HashMap::new();
        for cat in ["web", "media", "software", "documents", "other"] {
            category_counts.insert(cat.to_string(), 0);
        }
        let mut total_size_bytes: i64 = 0;
        let mut favorite_count: usize = 0;
        for item in &items {
            *category_counts.entry(item.category.clone()).or_insert(0) += 1;
            total_size_bytes += item
                .content
                .get("sizeBytes")
                .and_then(|v| v.as_i64())
                .unwrap_or(0);
            if item
                .metadata
                .get("isFavorite")
                .and_then(|v| v.as_bool())
                .unwrap_or(false)
            {
                favorite_count += 1;
            }
        }
        let duplicate_groups_count = self.find_duplicates()?.len();
        Ok(StorageStats {
            total_items: items.len(),
            total_size_bytes,
            category_counts,
            favorite_count,
            manifest_count: items.len(),
            catalog_version: "2.0.0-rust-sqlite-fts5".to_string(),
            is_tauri_desktop: true,
            root_dir: self.root_dir.to_string_lossy().to_string(),
            db_path: self.db_path.to_string_lossy().to_string(),
            duplicate_groups_count,
        })
    }

    pub fn search_with_snippets(
        &self,
        query: &str,
    ) -> Result<Vec<SearchSnippetResult>, StorageError> {
        let trimmed = query.trim();
        if trimmed.is_empty() {
            return Ok(Vec::new());
        }
        let conn = self.open_db()?;
        let safe_q = trimmed
            .split_whitespace()
            .map(|w| format!("\"{}\"*", w.replace('"', "")))
            .collect::<Vec<_>>()
            .join(" ");
        let mut stmt = conn.prepare(
            "SELECT items.item_json, snippet(items_fts, -1, '[', ']', '...', 18), rank FROM items INNER JOIN items_fts ON items.id = items_fts.id WHERE items_fts MATCH ?1 ORDER BY rank LIMIT 100",
        )?;
        let rows = stmt.query_map(params![safe_q], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1).unwrap_or_default(),
                row.get::<_, f64>(2).unwrap_or(0.0),
            ))
        })?;
        let mut results = Vec::new();
        for row in rows {
            let (json_str, snippet, rank) = row?;
            if let Ok(item) = serde_json::from_str::<ArchiveItem>(&json_str) {
                results.push(SearchSnippetResult {
                    item,
                    snippet,
                    rank,
                });
            }
        }
        Ok(results)
    }

    pub fn export_portable(&self, id: &str) -> Result<serde_json::Value, StorageError> {
        let item_dir = self
            .resolve_item_dir(id)?
            .ok_or_else(|| StorageError::Custom(format!("Item not found: {}", id)))?;
        let manifest_path = item_dir.join("manifest.json");
        let manifest_raw = fs::read_to_string(&manifest_path)?;
        let manifest: serde_json::Value = serde_json::from_str(&manifest_raw)?;
        Ok(serde_json::json!({
            "format": "offlineweb-portable-v1",
            "exportedAt": chrono::Utc::now().to_rfc3339(),
            "manifest": manifest,
        }))
    }

    pub fn cleanup_incomplete_imports(&self) -> Result<TempCleanupResult, StorageError> {
        let mut removed_paths = Vec::new();
        for rel in ["Library", ".offlineweb/cache", "Objects"] {
            let target = self.root_dir.join(rel);
            if !target.exists() {
                continue;
            }
            for entry in WalkDir::new(&target).into_iter().filter_map(Result::ok) {
                if entry.path_is_symlink() || !entry.file_type().is_file() {
                    continue;
                }
                let name = entry.file_name().to_string_lossy();
                if name.starts_with(".tmp_") || name.ends_with(".part") {
                    if fs::remove_file(entry.path()).is_ok() {
                        removed_paths.push(
                            entry
                                .path()
                                .strip_prefix(&self.root_dir)
                                .unwrap_or(entry.path())
                                .to_string_lossy()
                                .to_string(),
                        );
                    }
                }
            }
        }
        Ok(TempCleanupResult {
            removed_count: removed_paths.len(),
            removed_paths,
        })
    }

    pub fn find_duplicates(&self) -> Result<HashMap<String, Vec<String>>, StorageError> {
        let conn = self.open_db()?;
        let mut stmt = conn.prepare("SELECT sha256, id FROM items WHERE sha256 != ''")?;
        let rows = stmt.query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?;
        let mut groups: HashMap<String, Vec<String>> = HashMap::new();
        for row in rows {
            let (hash, id) = row?;
            groups.entry(hash).or_default().push(id);
        }
        groups.retain(|_, ids| ids.len() > 1);
        Ok(groups)
    }

    pub fn get_setting(&self, key: &str) -> Result<Option<String>, StorageError> {
        let conn = self.open_db()?;
        let val = conn
            .query_row(
                "SELECT value FROM app_settings WHERE key = ?1",
                params![key],
                |row| row.get::<_, String>(0),
            )
            .ok();
        Ok(val)
    }

    pub fn set_setting(&self, key: &str, value: &str) -> Result<(), StorageError> {
        let conn = self.open_db()?;
        conn.execute(
            "INSERT INTO app_settings (key, value, updated_at) VALUES (?1, ?2, ?3) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at",
            params![key, value, chrono::Utc::now().to_rfc3339()],
        )?;
        Ok(())
    }

    pub fn delete_setting(&self, key: &str) -> Result<(), StorageError> {
        let conn = self.open_db()?;
        conn.execute("DELETE FROM app_settings WHERE key = ?1", params![key])?;
        Ok(())
    }

    pub fn read_youtube_comments(&self, id: &str) -> Result<Vec<serde_json::Value>, StorageError> {
        let Some(item_dir) = self.resolve_item_dir(id)? else {
            return Ok(Vec::new());
        };
        let path = safe_join_within(&item_dir, "comments/comments.json")?;
        if !path.exists() {
            return Ok(Vec::new());
        }
        let raw = fs::read_to_string(path)?;
        let parsed: Vec<serde_json::Value> = serde_json::from_str(&raw).unwrap_or_default();
        Ok(parsed)
    }

    /// Safely imports a file or ZIP archive uploaded from the desktop UI.
    /// ZIP archives enforce path traversal, symlink, file count, size, and ratio limits.
    pub fn import_file_payload(
        &self,
        req: &FileImportRequest,
    ) -> Result<ImportOperationResult, StorageError> {
        let bytes = decode_base64(&req.base64_content)
            .map_err(|e| StorageError::Custom(format!("Invalid base64 payload: {}", e)))?;
        if bytes.len() as u64 > MAX_ARCHIVE_SINGLE_FILE_BYTES {
            return Err(StorageError::Custom(
                "Uploaded file exceeds 50 MB single-file limit".into(),
            ));
        }

        let lower_name = req.file_name.to_ascii_lowercase();
        let now = chrono::Utc::now().to_rfc3339();
        let item_id = format!("item_{}", uuid::Uuid::new_v4().simple());
        let mut warnings = Vec::new();

        if lower_name.ends_with(".zip") {
            let reader = Cursor::new(&bytes);
            let mut archive = zip::ZipArchive::new(reader)?;
            if archive.len() > MAX_ARCHIVE_FILES {
                return Err(StorageError::Custom(format!(
                    "ZIP archive exceeds {} file limit",
                    MAX_ARCHIVE_FILES
                )));
            }

            let mut extracted: Vec<(String, Vec<u8>)> = Vec::new();
            let mut assets_meta: Vec<serde_json::Value> = Vec::new();
            let mut total_uncompressed: u64 = 0;
            let mut entrypoint = String::new();
            let mut has_wasm = false;
            let mut has_swf = false;

            for i in 0..archive.len() {
                let mut file = archive.by_index(i)?;
                if file.is_dir() {
                    continue;
                }
                // Reject Unix symlinks (mode 0o120000) and special device files
                if let Some(mode) = file.unix_mode() {
                    let ftype = mode & 0o170000;
                    if ftype == 0o120000 || (ftype != 0 && ftype != 0o100000) {
                        return Err(StorageError::Custom(format!(
                            "ZIP archive contains disallowed symlink or special file: {}",
                            file.name()
                        )));
                    }
                }
                let clean_entry = validate_archive_entry_path(file.name(), MAX_ARCHIVE_DEPTH)?;
                if file.size() > MAX_ARCHIVE_SINGLE_FILE_BYTES {
                    return Err(StorageError::Custom(format!(
                        "ZIP entry exceeds 50 MB limit: {}",
                        clean_entry
                    )));
                }
                if file.compressed_size() > 0
                    && file.size() / file.compressed_size() > MAX_ARCHIVE_COMPRESSION_RATIO
                {
                    return Err(StorageError::Custom(format!(
                        "ZIP compression ratio exceeds bomb guard: {}",
                        clean_entry
                    )));
                }
                total_uncompressed = total_uncompressed.saturating_add(file.size());
                if total_uncompressed > MAX_ARCHIVE_TOTAL_BYTES {
                    return Err(StorageError::Custom(
                        "ZIP archive uncompressed size exceeds 200 MB limit".into(),
                    ));
                }

                let mut buf = Vec::with_capacity(file.size().min(1024 * 1024) as usize);
                file.by_ref()
                    .take(MAX_ARCHIVE_SINGLE_FILE_BYTES + 1)
                    .read_to_end(&mut buf)?;
                if buf.len() as u64 > MAX_ARCHIVE_SINGLE_FILE_BYTES {
                    return Err(StorageError::Custom(format!(
                        "ZIP entry expanded beyond 50 MB limit: {}",
                        clean_entry
                    )));
                }

                let rel_path = format!("bundle/{}", clean_entry);
                let sha = Self::sha256_bytes(&buf);
                let lower_entry = clean_entry.to_ascii_lowercase();
                if lower_entry.ends_with(".wasm") {
                    has_wasm = true;
                }
                if lower_entry.ends_with(".swf") {
                    has_swf = true;
                }
                if entrypoint.is_empty()
                    && (lower_entry == "index.html"
                        || lower_entry.ends_with("/index.html")
                        || lower_entry.ends_with(".html")
                        || lower_entry.ends_with(".swf"))
                {
                    entrypoint = rel_path.clone();
                }

                assets_meta.push(serde_json::json!({
                    "relativePath": rel_path,
                    "sizeBytes": buf.len(),
                    "sha256": sha,
                }));
                extracted.push((rel_path, buf));
            }

            let is_game = !entrypoint.is_empty() && (entrypoint.ends_with(".html") || has_wasm || has_swf);
            let category = req
                .category
                .clone()
                .unwrap_or_else(|| if is_game { "software" } else { "documents" }.to_string());
            let sub_category = if is_game { "web_game" } else { "archive" }.to_string();
            let bundle_sha = self.write_content_object(&bytes)?;
            let game_tech = if has_swf {
                "flash"
            } else if has_wasm {
                "wasm"
            } else {
                "html5"
            };

            let item = ArchiveItem {
                id: item_id,
                title: req
                    .title
                    .clone()
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or_else(|| req.file_name.clone()),
                category,
                sub_category,
                summary: Some(format!("Imported ZIP package ({} files)", extracted.len())),
                source: serde_json::json!({
                    "sourceType": "file",
                    "author": req.author,
                    "license": req.license,
                }),
                content: serde_json::json!({
                    "entrypoint": if entrypoint.is_empty() { format!("bundle/{}", req.file_name) } else { entrypoint },
                    "sizeBytes": total_uncompressed,
                    "sha256": bundle_sha,
                    "gameTechnology": if is_game { serde_json::Value::String(game_tech.to_string()) } else { serde_json::Value::Null },
                    "assets": assets_meta,
                }),
                metadata: serde_json::json!({
                    "tags": req.tags,
                    "isFavorite": false,
                }),
                relations: Vec::new(),
                created_at: now.clone(),
                updated_at: now,
            };

            self.save_item_with_files(&item, &extracted)?;
            if extracted.is_empty() {
                warnings.push("ZIP arşivi boş görünüyor.".to_string());
            }
            return Ok(ImportOperationResult {
                items: vec![item],
                warnings,
            });
        }

        let clean_name = validate_archive_entry_path(&req.file_name, 2)
            .unwrap_or_else(|_| "imported_file.bin".to_string());
        let file_sha = self.write_content_object(&bytes)?;
        let is_text = lower_name.ends_with(".txt")
            || lower_name.ends_with(".md")
            || lower_name.ends_with(".json")
            || lower_name.ends_with(".csv")
            || lower_name.ends_with(".html")
            || lower_name.ends_with(".htm");
        let is_html = lower_name.ends_with(".html") || lower_name.ends_with(".htm");
        let raw_text = if is_text {
            Some(String::from_utf8_lossy(&bytes).to_string())
        } else {
            None
        };
        let sanitized_html = if is_html {
            raw_text
                .as_deref()
                .map(crate::importer::sanitize_imported_html)
        } else {
            None
        };

        let category = req.category.clone().unwrap_or_else(|| {
            if is_html {
                "web"
            } else if lower_name.ends_with(".png")
                || lower_name.ends_with(".jpg")
                || lower_name.ends_with(".jpeg")
                || lower_name.ends_with(".webp")
                || lower_name.ends_with(".gif")
                || lower_name.ends_with(".mp4")
                || lower_name.ends_with(".mp3")
            {
                "media"
            } else {
                "documents"
            }
            .to_string()
        });
        let sub_category = if is_html { "article" } else { "file" }.to_string();

        let item = ArchiveItem {
            id: item_id,
            title: req
                .title
                .clone()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| req.file_name.clone()),
            category,
            sub_category,
            summary: Some(format!("Imported local file ({})", clean_name)),
            source: serde_json::json!({
                "sourceType": "file",
                "author": req.author,
                "license": req.license,
            }),
            content: serde_json::json!({
                "entrypoint": clean_name,
                "mimeType": req.mime_type,
                "sizeBytes": bytes.len(),
                "sha256": file_sha,
                "rawText": raw_text,
                "htmlEmbedContent": sanitized_html,
                "assets": [{
                    "relativePath": clean_name,
                    "sizeBytes": bytes.len(),
                    "sha256": file_sha,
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

        self.save_item_with_files(&item, &[(clean_name, bytes)])?;
        Ok(ImportOperationResult {
            items: vec![item],
            warnings,
        })
    }
}

/// Minimal dependency-free base64 decoder supporting standard alphabet and optional whitespace.
pub fn decode_base64(input: &str) -> Result<Vec<u8>, String> {
    let clean: Vec<u8> = input
        .bytes()
        .filter(|b| !matches!(b, b' ' | b'\n' | b'\r' | b'\t'))
        .collect();
    if clean.is_empty() {
        return Ok(Vec::new());
    }
    if clean.len() % 4 != 0 {
        return Err("Invalid base64 length".into());
    }
    let val = |c: u8| -> Result<u8, String> {
        match c {
            b'A'..=b'Z' => Ok(c - b'A'),
            b'a'..=b'z' => Ok(c - b'a' + 26),
            b'0'..=b'9' => Ok(c - b'0' + 52),
            b'+' => Ok(62),
            b'/' => Ok(63),
            _ => Err(format!("Invalid base64 byte: {}", c)),
        }
    };
    let mut out = Vec::with_capacity((clean.len() / 4) * 3);
    for chunk in clean.chunks_exact(4) {
        let a = val(chunk[0])?;
        let b = val(chunk[1])?;
        out.push((a << 2) | (b >> 4));
        if chunk[2] != b'=' {
            let c = val(chunk[2])?;
            out.push(((b & 0x0f) << 4) | (c >> 2));
            if chunk[3] != b'=' {
                let d = val(chunk[3])?;
                out.push(((c & 0x03) << 6) | d);
            }
        }
    }
    Ok(out)
}
