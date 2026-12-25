//! Nearby LAN Sharing Service for Tauri 2 Rust Backend.
//!
//! Security model:
//! - Serves LAN requests over TLS 1.2/1.3 using a persistent per-device ECDSA P-256 certificate
//!   stored under `app_data_dir()/.offlineweb/nearby_tls/` (0600 key permissions on Unix).
//! - Clients MUST connect via `https://` and provide the peer's expected SHA-256 DER certificate
//!   fingerprint; TLS handshakes fail closed on any missing or mismatched fingerprint.
//! - Stores only SHA-256 hashes of Bearer tokens (constant-time verified) with expiry & revocation.
//! - Enforces 6-digit single-use pairing PINs with brute-force lockout (5 failures -> 5m lock + rotate).
//! - Bounds concurrent connections, request header size, socket timeouts, and streams files in 64 KiB
//!   chunks with strict RFC 9110 Range parsing and incremental SHA-256 verification.

use crate::security::{
    is_lan_or_loopback_ip, is_safe_header_value, safe_join_within, validate_archive_entry_path,
    validate_safe_id,
};
use crate::services::percent_decode;
use crate::storage::{ArchiveItem, DesktopStorage};
use rusqlite::params;
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::crypto::{verify_tls12_signature, verify_tls13_signature, CryptoProvider};
use rustls::pki_types::{CertificateDer, PrivateKeyDer, PrivatePkcs8KeyDer, ServerName, UnixTime};
use rustls::{ClientConfig, DigitallySignedStruct, ServerConfig, ServerConnection, SignatureScheme, StreamOwned};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::net::{IpAddr, TcpListener, TcpStream, UdpSocket};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::Duration;

const DEFAULT_NEARBY_PORT: u16 = 47891;
const MAX_CONCURRENT_CONNS: usize = 16;
const MAX_REQUEST_HEADERS_BYTES: usize = 8192;
const STREAM_CHUNK_BYTES: usize = 64 * 1024;
const MAX_PIN_FAILURES: u32 = 5;
const PIN_LOCKOUT_SECONDS: i64 = 300;
const PIN_TTL_MINUTES: i64 = 5;
const TOKEN_TTL_DAYS: i64 = 30;
const MAX_PULL_ASSETS: usize = 500;
const MAX_PULL_SINGLE_FILE_BYTES: u64 = 512 * 1024 * 1024; // 512 MiB
const MAX_PULL_TOTAL_BYTES: u64 = 2 * 1024 * 1024 * 1024; // 2 GiB
const READ_TIMEOUT: Duration = Duration::from_secs(10);
const WRITE_TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairedDeviceInfo {
    pub device_id: String,
    pub device_name: String,
    pub paired_at: String,
    pub permissions: String,
    #[serde(default)]
    pub token_expires_at: Option<String>,
    #[serde(default)]
    pub revoked_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NearbyTransferRecord {
    pub transfer_id: String,
    pub direction: String,
    pub peer_name: String,
    pub item_id: String,
    pub item_title: String,
    pub conflict_policy: String,
    pub status: String,
    pub progress_percent: i64,
    pub transferred_bytes: i64,
    pub total_bytes: i64,
    pub speed_bytes_per_sec: f64,
    pub verified_sha256: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NearbyStatus {
    pub mode: String,
    pub device_name: String,
    pub lan_urls: Vec<String>,
    pub tls_enabled: bool,
    pub cert_fingerprint_sha256: Option<String>,
    pub pairing_pin: Option<String>,
    pub pairing_expires_at: Option<String>,
    pub pairing_locked_until: Option<String>,
    pub failed_pin_attempts: u32,
    pub paired_devices: Vec<PairedDeviceInfo>,
    pub transfers: Vec<NearbyTransferRecord>,
    pub transports: serde_json::Value,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NearbyPairRequest {
    pub pin: String,
    pub device_name: String,
    pub permissions: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NearbyPairResponse {
    pub device_id: String,
    pub token: String,
    pub token_expires_at: String,
    pub cert_fingerprint_sha256: Option<String>,
    pub permissions: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NearbyTokenRotationResponse {
    pub device_id: String,
    pub token: String,
    pub token_expires_at: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NearbyTransferRequestInput {
    pub peer_name: String,
    pub item_id: String,
    pub item_title: String,
    pub direction: Option<String>,
    pub conflict_policy: Option<String>,
}

struct NearbyTlsIdentity {
    cert_der: CertificateDer<'static>,
    key_der: Vec<u8>,
    fingerprint_sha256: String,
}

struct ConnGuard {
    counter: Arc<AtomicUsize>,
}

impl Drop for ConnGuard {
    fn drop(&mut self) {
        self.counter.fetch_sub(1, Ordering::SeqCst);
    }
}

pub struct NearbyRuntimeState {
    pub mode: String,
    pub pairing_pin: Option<String>,
    pub pairing_expires_at: Option<chrono::DateTime<chrono::Utc>>,
    pub failed_pin_attempts: u32,
    pub pin_locked_until: Option<chrono::DateTime<chrono::Utc>>,
    pub port: u16,
    pub cert_fingerprint_sha256: Option<String>,
    stop_flag: Option<Arc<AtomicBool>>,
    listener_thread: Option<JoinHandle<()>>,
    active_conns: Arc<AtomicUsize>,
    active_transfer_cancels: Mutex<HashMap<String, Arc<AtomicBool>>>,
}

impl Default for NearbyRuntimeState {
    fn default() -> Self {
        Self {
            mode: "off".to_string(),
            pairing_pin: None,
            pairing_expires_at: None,
            failed_pin_attempts: 0,
            pin_locked_until: None,
            port: DEFAULT_NEARBY_PORT,
            cert_fingerprint_sha256: None,
            stop_flag: None,
            listener_thread: None,
            active_conns: Arc::new(AtomicUsize::new(0)),
            active_transfer_cancels: Mutex::new(HashMap::new()),
        }
    }
}

impl NearbyRuntimeState {
    pub fn register_transfer_cancel(&self, transfer_id: &str) -> Arc<AtomicBool> {
        let flag = Arc::new(AtomicBool::new(false));
        if let Ok(mut map) = self.active_transfer_cancels.lock() {
            map.insert(transfer_id.to_string(), flag.clone());
        }
        flag
    }

    pub fn cancel_active_transfer(&self, transfer_id: &str) -> bool {
        if let Ok(map) = self.active_transfer_cancels.lock() {
            if let Some(flag) = map.get(transfer_id) {
                flag.store(true, Ordering::SeqCst);
                return true;
            }
        }
        false
    }

    pub fn remove_transfer_cancel(&self, transfer_id: &str) {
        if let Ok(mut map) = self.active_transfer_cancels.lock() {
            map.remove(transfer_id);
        }
    }

    pub fn stop_server(&mut self) {
        if let Ok(map) = self.active_transfer_cancels.lock() {
            for flag in map.values() {
                flag.store(true, Ordering::SeqCst);
            }
        }
        if let Some(flag) = self.stop_flag.take() {
            flag.store(true, Ordering::SeqCst);
        }
        if let Some(handle) = self.listener_thread.take() {
            let _ = handle.join();
        }
        self.mode = "off".to_string();
    }
}

#[derive(Debug, Clone)]
struct AuthenticatedPeer {
    device_id: String,
    permissions: String,
}

#[derive(Debug, PartialEq, Eq)]
pub enum ByteRangeResult {
    Full,
    Partial { start: u64, end: u64 },
    Unsatisfiable,
}

/// Strict RFC 9110 single byte-range parser.
/// Rejects malformed syntax, multi-range requests, overflowing integers, and unsatisfiable bounds.
pub fn parse_byte_range(header: &str, total: u64) -> ByteRangeResult {
    let trimmed = header.trim();
    let Some(spec) = trimmed.strip_prefix("bytes=") else {
        return ByteRangeResult::Unsatisfiable;
    };
    if spec.contains(',') || spec.is_empty() {
        return ByteRangeResult::Unsatisfiable;
    }
    if total == 0 {
        return ByteRangeResult::Unsatisfiable;
    }
    let Some((start_str, end_str)) = spec.split_once('-') else {
        return ByteRangeResult::Unsatisfiable;
    };
    let start_str = start_str.trim();
    let end_str = end_str.trim();

    if start_str.is_empty() && end_str.is_empty() {
        return ByteRangeResult::Unsatisfiable;
    }

    // Suffix range: bytes=-N
    if start_str.is_empty() {
        if !end_str.bytes().all(|b| b.is_ascii_digit()) {
            return ByteRangeResult::Unsatisfiable;
        }
        let Ok(suffix) = end_str.parse::<u64>() else {
            return ByteRangeResult::Unsatisfiable;
        };
        if suffix == 0 {
            return ByteRangeResult::Unsatisfiable;
        }
        let len = suffix.min(total);
        return ByteRangeResult::Partial {
            start: total - len,
            end: total - 1,
        };
    }

    if !start_str.bytes().all(|b| b.is_ascii_digit()) {
        return ByteRangeResult::Unsatisfiable;
    }
    let Ok(start) = start_str.parse::<u64>() else {
        return ByteRangeResult::Unsatisfiable;
    };
    if start >= total {
        return ByteRangeResult::Unsatisfiable;
    }

    // Open-ended range: bytes=start-
    if end_str.is_empty() {
        return ByteRangeResult::Partial {
            start,
            end: total - 1,
        };
    }

    if !end_str.bytes().all(|b| b.is_ascii_digit()) {
        return ByteRangeResult::Unsatisfiable;
    }
    let Ok(raw_end) = end_str.parse::<u64>() else {
        return ByteRangeResult::Unsatisfiable;
    };
    if raw_end < start {
        return ByteRangeResult::Unsatisfiable;
    }
    let end = raw_end.min(total - 1);
    ByteRangeResult::Partial { start, end }
}

pub fn constant_time_eq(a: &str, b: &str) -> bool {
    let ab = a.as_bytes();
    let bb = b.as_bytes();
    if ab.len() != bb.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in ab.iter().zip(bb.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn normalize_fingerprint(fp: &str) -> Result<String, String> {
    let cleaned: String = fp
        .trim()
        .chars()
        .filter(|c| *c != ':' && *c != ' ' && *c != '-')
        .collect::<String>()
        .to_ascii_lowercase();
    if cleaned.len() != 64 || !cleaned.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("Invalid SHA-256 certificate fingerprint (expected 64 hex characters).".into());
    }
    Ok(cleaned)
}

fn compute_cert_fingerprint_hex(der: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(der);
    format!("{:x}", hasher.finalize())
}

/// Custom rustls verifier that ONLY trusts a peer certificate whose DER SHA-256 matches
/// the user-paired pinned fingerprint (constant-time comparison). Fails closed on mismatch.
#[derive(Debug)]
struct PinnedFingerprintVerifier {
    expected_sha256_hex: String,
    provider: Arc<CryptoProvider>,
}

impl ServerCertVerifier for PinnedFingerprintVerifier {
    fn verify_server_cert(
        &self,
        end_entity: &CertificateDer<'_>,
        _intermediates: &[CertificateDer<'_>],
        _server_name: &ServerName<'_>,
        _ocsp_response: &[u8],
        _now: UnixTime,
    ) -> Result<ServerCertVerified, rustls::Error> {
        let actual = compute_cert_fingerprint_hex(end_entity.as_ref());
        if constant_time_eq(&actual, &self.expected_sha256_hex) {
            Ok(ServerCertVerified::assertion())
        } else {
            Err(rustls::Error::General(
                "Peer TLS certificate SHA-256 fingerprint mismatch".into(),
            ))
        }
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        verify_tls12_signature(
            message,
            cert,
            dss,
            &self.provider.signature_verification_algorithms,
        )
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        verify_tls13_signature(
            message,
            cert,
            dss,
            &self.provider.signature_verification_algorithms,
        )
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.provider
            .signature_verification_algorithms
            .supported_schemes()
    }
}

fn load_or_create_tls_identity(storage: &DesktopStorage) -> Result<NearbyTlsIdentity, String> {
    let tls_dir = storage.root_dir.join(".offlineweb").join("nearby_tls");
    fs::create_dir_all(&tls_dir).map_err(|e| format!("Failed to create TLS dir: {}", e))?;
    let cert_path = tls_dir.join("server_cert.der");
    let key_path = tls_dir.join("server_key.der");

    if cert_path.exists() && key_path.exists() {
        let cert_bytes = fs::read(&cert_path).map_err(|e| format!("TLS cert read failed: {}", e))?;
        let key_bytes = fs::read(&key_path).map_err(|e| format!("TLS key read failed: {}", e))?;
        if !cert_bytes.is_empty() && !key_bytes.is_empty() {
            let fingerprint_sha256 = compute_cert_fingerprint_hex(&cert_bytes);
            return Ok(NearbyTlsIdentity {
                cert_der: CertificateDer::from(cert_bytes),
                key_der: key_bytes,
                fingerprint_sha256,
            });
        }
    }

    let mut san = vec!["localhost".to_string(), "127.0.0.1".to_string()];
    if let Some(ip) = detect_primary_lan_ipv4() {
        san.push(ip.to_string());
    }
    let certified = rcgen::generate_simple_self_signed(san)
        .map_err(|e| format!("Failed to generate Nearby TLS certificate: {}", e))?;
    let cert_bytes = certified.cert.der().to_vec();
    let key_bytes = certified.key_pair.serialize_der();

    DesktopStorage::atomic_write_bytes(&cert_path, &cert_bytes).map_err(|e| e.to_string())?;
    DesktopStorage::atomic_write_bytes(&key_path, &key_bytes).map_err(|e| e.to_string())?;

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&key_path, fs::Permissions::from_mode(0o600));
        let _ = fs::set_permissions(&tls_dir, fs::Permissions::from_mode(0o700));
    }

    let fingerprint_sha256 = compute_cert_fingerprint_hex(&cert_bytes);
    Ok(NearbyTlsIdentity {
        cert_der: CertificateDer::from(cert_bytes),
        key_der: key_bytes,
        fingerprint_sha256,
    })
}

fn build_server_tls_config(identity: &NearbyTlsIdentity) -> Result<Arc<ServerConfig>, String> {
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let key = PrivateKeyDer::Pkcs8(PrivatePkcs8KeyDer::from(identity.key_der.clone()));
    let mut config = ServerConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .map_err(|e| format!("TLS protocol version setup failed: {}", e))?
        .with_no_client_auth()
        .with_single_cert(vec![identity.cert_der.clone()], key)
        .map_err(|e| format!("TLS server config failed: {}", e))?;
    config.alpn_protocols = vec![b"http/1.1".to_vec()];
    Ok(Arc::new(config))
}

fn build_pinned_http_client(expected_fingerprint_hex: &str) -> Result<reqwest::Client, String> {
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let verifier = Arc::new(PinnedFingerprintVerifier {
        expected_sha256_hex: expected_fingerprint_hex.to_string(),
        provider: provider.clone(),
    });
    let mut tls_cfg = ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .map_err(|e| format!("TLS client version config failed: {}", e))?
        .dangerous()
        .with_custom_certificate_verifier(verifier)
        .with_no_client_auth();
    tls_cfg.alpn_protocols = vec![b"http/1.1".to_vec()];

    reqwest::Client::builder()
        .use_preconfigured_tls(tls_cfg)
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(120))
        .build()
        .map_err(|e| format!("Failed to construct pinned TLS client: {}", e))
}

fn detect_primary_lan_ipv4() -> Option<std::net::Ipv4Addr> {
    let sock = UdpSocket::bind("0.0.0.0:0").ok()?;
    sock.connect("192.0.2.1:80").ok()?;
    let local = sock.local_addr().ok()?;
    if let IpAddr::V4(ip) = local.ip() {
        if !ip.is_loopback() && !ip.is_unspecified() {
            return Some(ip);
        }
    }
    None
}

fn detect_lan_https_urls(port: u16) -> Vec<String> {
    detect_primary_lan_ipv4()
        .map(|ip| vec![format!("https://{}:{}", ip, port)])
        .unwrap_or_default()
}

fn local_device_name() -> String {
    std::env::var("HOSTNAME")
        .or_else(|_| std::env::var("COMPUTERNAME"))
        .unwrap_or_else(|_| "OfflineWeb-Desktop".to_string())
}

pub fn generate_pin() -> String {
    let bytes = uuid::Uuid::new_v4().into_bytes();
    let num = u32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) % 1_000_000;
    format!("{:06}", num)
}

fn generate_device_token() -> String {
    format!(
        "owt_{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    )
}

pub fn list_paired_devices(storage: &DesktopStorage) -> Result<Vec<PairedDeviceInfo>, String> {
    let conn = storage.open_db().map_err(|e| e.to_string())?;
    let mut stmt = conn
        .prepare(
            "SELECT device_id, device_name, paired_at, permissions, token_expires_at, revoked_at FROM nearby_devices ORDER BY paired_at DESC",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| {
            Ok(PairedDeviceInfo {
                device_id: row.get(0)?,
                device_name: row.get(1)?,
                paired_at: row.get(2)?,
                permissions: row.get(3)?,
                token_expires_at: row.get(4)?,
                revoked_at: row.get(5)?,
            })
        })
        .map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r.map_err(|e| e.to_string())?);
    }
    Ok(out)
}

pub fn list_transfers(storage: &DesktopStorage) -> Result<Vec<NearbyTransferRecord>, String> {
    let conn = storage.open_db().map_err(|e| e.to_string())?;
    let mut stmt = conn
        .prepare(
            "SELECT transfer_id, direction, peer_name, item_id, item_title, conflict_policy, status, progress_percent, transferred_bytes, total_bytes, speed_bytes_per_sec, verified_sha256, error FROM nearby_transfers ORDER BY created_at DESC LIMIT 100",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| {
            Ok(NearbyTransferRecord {
                transfer_id: row.get(0)?,
                direction: row.get(1)?,
                peer_name: row.get(2)?,
                item_id: row.get(3)?,
                item_title: row.get(4)?,
                conflict_policy: row.get(5)?,
                status: row.get(6)?,
                progress_percent: row.get(7)?,
                transferred_bytes: row.get(8)?,
                total_bytes: row.get(9)?,
                speed_bytes_per_sec: row.get(10)?,
                verified_sha256: row.get(11)?,
                error: row.get(12)?,
            })
        })
        .map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r.map_err(|e| e.to_string())?);
    }
    Ok(out)
}

fn get_transfer_record(storage: &DesktopStorage, transfer_id: &str) -> Result<Option<NearbyTransferRecord>, String> {
    let conn = storage.open_db().map_err(|e| e.to_string())?;
    let row = conn
        .query_row(
            "SELECT transfer_id, direction, peer_name, item_id, item_title, conflict_policy, status, progress_percent, transferred_bytes, total_bytes, speed_bytes_per_sec, verified_sha256, error FROM nearby_transfers WHERE transfer_id = ?1",
            params![transfer_id],
            |row| {
                Ok(NearbyTransferRecord {
                    transfer_id: row.get(0)?,
                    direction: row.get(1)?,
                    peer_name: row.get(2)?,
                    item_id: row.get(3)?,
                    item_title: row.get(4)?,
                    conflict_policy: row.get(5)?,
                    status: row.get(6)?,
                    progress_percent: row.get(7)?,
                    transferred_bytes: row.get(8)?,
                    total_bytes: row.get(9)?,
                    speed_bytes_per_sec: row.get(10)?,
                    verified_sha256: row.get(11)?,
                    error: row.get(12)?,
                })
            },
        )
        .ok();
    Ok(row)
}

pub fn build_status(storage: &DesktopStorage, state: &NearbyRuntimeState) -> Result<NearbyStatus, String> {
    let active = state.mode != "off";
    let lan_urls = if active {
        detect_lan_https_urls(state.port)
    } else {
        Vec::new()
    };
    let paired_devices = list_paired_devices(storage)?;
    let transfers = list_transfers(storage)?;
    let now = chrono::Utc::now();
    let pin_valid = state
        .pairing_expires_at
        .map(|exp| exp > now)
        .unwrap_or(false);
    let locked_until = state
        .pin_locked_until
        .filter(|exp| *exp > now)
        .map(|d| d.to_rfc3339());

    Ok(NearbyStatus {
        mode: state.mode.clone(),
        device_name: local_device_name(),
        lan_urls,
        tls_enabled: true,
        cert_fingerprint_sha256: state.cert_fingerprint_sha256.clone(),
        pairing_pin: if pin_valid { state.pairing_pin.clone() } else { None },
        pairing_expires_at: if pin_valid {
            state.pairing_expires_at.map(|d| d.to_rfc3339())
        } else {
            None
        },
        pairing_locked_until: locked_until,
        failed_pin_attempts: state.failed_pin_attempts,
        paired_devices,
        transfers,
        // Preserve `lanHttp` key for backward compatibility with existing UI components.
        transports: serde_json::json!({
            "lanHttp": {
                "supported": true,
                "active": active,
                "tls": true,
                "certFingerprintSha256": state.cert_fingerprint_sha256,
                "note": if active {
                    format!(
                        "LAN TLS 1.2/1.3 sunucusu 0.0.0.0:{} üzerinde aktif (sertifika parmak izi doğrulamalı; gerçek cihazlar arası doğrulama gerekir).",
                        state.port
                    )
                } else {
                    "LAN TLS sunucu modu kapalı.".to_string()
                }
            },
            "wifiDirect": {
                "supported": false,
                "note": "Wi-Fi Direct platforma bağlı işletim sistemi P2P API gerektirir (henüz uygulanmadı)."
            },
            "bluetooth": {
                "supported": false,
                "note": "Bluetooth keşif/aktarım yerel donanım adaptörü ve platform eklentisi gerektirir (henüz uygulanmadı)."
            }
        }),
    })
}

fn should_restart_listener(is_running: bool, current_mode: &str, requested_mode: &str) -> bool {
    is_running && current_mode != requested_mode
}

pub fn set_mode(
    storage_arc: Arc<Mutex<DesktopStorage>>,
    state: &mut NearbyRuntimeState,
    mode: &str,
) -> Result<(), String> {
    match mode {
        "off" => {
            state.stop_server();
            Ok(())
        }
        "server" | "read_only" | "sync" => {
            // The listener captures its mode when its thread starts. Restart it when the
            // requested mode changes; otherwise the UI could report read_only/sync while
            // the live listener continues enforcing the previous mode.
            if should_restart_listener(state.stop_flag.is_some(), &state.mode, mode) {
                state.stop_server();
            }
            if state.stop_flag.is_none() {
                let identity = {
                    let storage = storage_arc.lock().map_err(|e| e.to_string())?;
                    load_or_create_tls_identity(&storage)?
                };
                let tls_config = build_server_tls_config(&identity)?;
                let listener = TcpListener::bind(("0.0.0.0", state.port)).map_err(|e| {
                    format!(
                        "Failed to bind Nearby LAN TLS listener on port {}: {}",
                        state.port, e
                    )
                })?;
                listener.set_nonblocking(true).map_err(|e| e.to_string())?;

                let stop_flag = Arc::new(AtomicBool::new(false));
                let stop_clone = stop_flag.clone();
                let active_conns = state.active_conns.clone();
                let required_mode = mode.to_string();

                state.cert_fingerprint_sha256 = Some(identity.fingerprint_sha256);
                state.stop_flag = Some(stop_flag);

                let handle = std::thread::spawn(move || {
                    while !stop_clone.load(Ordering::SeqCst) {
                        match listener.accept() {
                            Ok((stream, _addr)) => {
                                let current = active_conns.fetch_add(1, Ordering::SeqCst);
                                if current >= MAX_CONCURRENT_CONNS {
                                    active_conns.fetch_sub(1, Ordering::SeqCst);
                                    drop(stream);
                                    continue;
                                }
                                let guard = ConnGuard {
                                    counter: active_conns.clone(),
                                };
                                let store_clone = storage_arc.clone();
                                let cfg_clone = tls_config.clone();
                                let mode_clone = required_mode.clone();
                                std::thread::spawn(move || {
                                    let _keep_guard = guard;
                                    let _ = handle_lan_tls_connection(
                                        stream,
                                        cfg_clone,
                                        store_clone,
                                        &mode_clone,
                                    );
                                });
                            }
                            Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                                std::thread::sleep(Duration::from_millis(60));
                            }
                            Err(_) => {
                                std::thread::sleep(Duration::from_millis(120));
                            }
                        }
                    }
                });
                state.listener_thread = Some(handle);
            }
            state.mode = mode.to_string();
            Ok(())
        }
        other => Err(format!("Unsupported Nearby mode: {}", other)),
    }
}

pub fn rotate_pin(state: &mut NearbyRuntimeState) {
    let now = chrono::Utc::now();
    if let Some(lock_until) = state.pin_locked_until {
        if lock_until > now {
            return;
        }
        state.pin_locked_until = None;
        state.failed_pin_attempts = 0;
    }
    state.pairing_pin = Some(generate_pin());
    state.pairing_expires_at = Some(now + chrono::Duration::minutes(PIN_TTL_MINUTES));
    state.failed_pin_attempts = 0;
}

pub fn pair_device(
    storage: &DesktopStorage,
    state: &mut NearbyRuntimeState,
    req: &NearbyPairRequest,
) -> Result<NearbyPairResponse, String> {
    let now = chrono::Utc::now();
    if let Some(lock_until) = state.pin_locked_until {
        if lock_until > now {
            let secs = (lock_until - now).num_seconds().max(1);
            return Err(format!(
                "Pairing temporarily locked due to repeated invalid PIN attempts. Retry in {} seconds.",
                secs
            ));
        }
        state.pin_locked_until = None;
        state.failed_pin_attempts = 0;
    }

    let expected = state
        .pairing_pin
        .clone()
        .ok_or_else(|| "No active pairing PIN. Generate a PIN first.".to_string())?;
    let exp = state
        .pairing_expires_at
        .ok_or_else(|| "Pairing PIN expired.".to_string())?;
    if exp < now {
        state.pairing_pin = None;
        state.pairing_expires_at = None;
        return Err("Pairing PIN expired.".to_string());
    }

    let candidate = req.pin.trim();
    let valid_format = candidate.len() == 6 && candidate.bytes().all(|b| b.is_ascii_digit());
    if !valid_format || !constant_time_eq(candidate, &expected) {
        state.failed_pin_attempts = state.failed_pin_attempts.saturating_add(1);
        if state.failed_pin_attempts >= MAX_PIN_FAILURES {
            state.pin_locked_until = Some(now + chrono::Duration::seconds(PIN_LOCKOUT_SECONDS));
            state.pairing_pin = None;
            state.pairing_expires_at = None;
            return Err(
                "Too many invalid PIN attempts. Pairing locked for 5 minutes and PIN invalidated."
                    .to_string(),
            );
        }
        let remaining = MAX_PIN_FAILURES - state.failed_pin_attempts;
        return Err(format!(
            "Invalid pairing PIN ({} attempt(s) remaining before lockout).",
            remaining
        ));
    }

    // Consume single-use PIN and reset failure counter.
    state.pairing_pin = None;
    state.pairing_expires_at = None;
    state.failed_pin_attempts = 0;
    state.pin_locked_until = None;

    let device_name = req.device_name.trim();
    if device_name.is_empty() || device_name.len() > 120 {
        return Err("Device name must be between 1 and 120 characters.".to_string());
    }

    let device_id = format!("dev_{}", uuid::Uuid::new_v4().simple());
    let token = generate_device_token();
    let token_hash = DesktopStorage::sha256_bytes(token.as_bytes());
    let token_expires_at = (now + chrono::Duration::days(TOKEN_TTL_DAYS)).to_rfc3339();
    let perms = match req.permissions.as_deref() {
        Some("sync") => "sync",
        _ => "read_only",
    };
    let conn = storage.open_db().map_err(|e| e.to_string())?;
    conn.execute(
        "INSERT INTO nearby_devices (device_id, device_name, token_hash, permissions, paired_at, token_expires_at, revoked_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, NULL)",
        params![
            device_id,
            device_name,
            token_hash,
            perms,
            now.to_rfc3339(),
            token_expires_at
        ],
    )
    .map_err(|e| e.to_string())?;

    Ok(NearbyPairResponse {
        device_id,
        token,
        token_expires_at,
        cert_fingerprint_sha256: state.cert_fingerprint_sha256.clone(),
        permissions: perms.to_string(),
    })
}

pub fn rotate_device_token(
    storage: &DesktopStorage,
    device_id: &str,
) -> Result<NearbyTokenRotationResponse, String> {
    validate_safe_id(device_id).map_err(|e| e.to_string())?;
    let token = generate_device_token();
    let token_hash = DesktopStorage::sha256_bytes(token.as_bytes());
    let token_expires_at =
        (chrono::Utc::now() + chrono::Duration::days(TOKEN_TTL_DAYS)).to_rfc3339();
    let conn = storage.open_db().map_err(|e| e.to_string())?;
    let affected = conn
        .execute(
            "UPDATE nearby_devices SET token_hash = ?1, token_expires_at = ?2, revoked_at = NULL WHERE device_id = ?3",
            params![token_hash, token_expires_at, device_id],
        )
        .map_err(|e| e.to_string())?;
    if affected == 0 {
        return Err(format!("Paired device not found: {}", device_id));
    }
    Ok(NearbyTokenRotationResponse {
        device_id: device_id.to_string(),
        token,
        token_expires_at,
    })
}

pub fn revoke_device(storage: &DesktopStorage, device_id: &str) -> Result<(), String> {
    validate_safe_id(device_id).map_err(|e| e.to_string())?;
    let conn = storage.open_db().map_err(|e| e.to_string())?;
    let revoked_marker = format!("revoked_{}", uuid::Uuid::new_v4().simple());
    let now = chrono::Utc::now().to_rfc3339();
    let affected = conn
        .execute(
            "UPDATE nearby_devices SET token_hash = ?1, revoked_at = ?2 WHERE device_id = ?3",
            params![revoked_marker, now, device_id],
        )
        .map_err(|e| e.to_string())?;
    if affected == 0 {
        return Err(format!("Paired device not found: {}", device_id));
    }
    Ok(())
}

pub fn request_transfer(
    storage: &DesktopStorage,
    input: &NearbyTransferRequestInput,
) -> Result<NearbyTransferRecord, String> {
    validate_safe_id(&input.item_id).map_err(|e| e.to_string())?;
    let transfer_id = format!("tr_{}", uuid::Uuid::new_v4().simple());
    let direction = match input.direction.as_deref() {
        Some("outgoing") => "outgoing",
        _ => "incoming",
    };
    let policy = match input.conflict_policy.as_deref() {
        Some("skip") => "skip",
        Some("overwrite_approved") => "overwrite_approved",
        _ => "keep_both",
    };
    let now = chrono::Utc::now().to_rfc3339();
    let conn = storage.open_db().map_err(|e| e.to_string())?;
    conn.execute(
        r#"INSERT INTO nearby_transfers
           (transfer_id, direction, peer_name, item_id, item_title, conflict_policy, status, progress_percent, transferred_bytes, total_bytes, speed_bytes_per_sec, verified_sha256, error, created_at, updated_at)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'awaiting_approval', 0, 0, 0, 0, NULL, NULL, ?7, ?8)"#,
        params![
            transfer_id,
            direction,
            input.peer_name.trim(),
            input.item_id,
            input.item_title.trim(),
            policy,
            now,
            now
        ],
    )
    .map_err(|e| e.to_string())?;

    Ok(NearbyTransferRecord {
        transfer_id,
        direction: direction.to_string(),
        peer_name: input.peer_name.trim().to_string(),
        item_id: input.item_id.clone(),
        item_title: input.item_title.trim().to_string(),
        conflict_policy: policy.to_string(),
        status: "awaiting_approval".to_string(),
        progress_percent: 0,
        transferred_bytes: 0,
        total_bytes: 0,
        speed_bytes_per_sec: 0.0,
        verified_sha256: None,
        error: None,
    })
}

pub fn update_transfer_decision(
    storage: &DesktopStorage,
    transfer_id: &str,
    status: &str,
    conflict_policy: Option<&str>,
    error: Option<&str>,
) -> Result<(), String> {
    let conn = storage.open_db().map_err(|e| e.to_string())?;
    let now = chrono::Utc::now().to_rfc3339();
    let affected = if let Some(policy) = conflict_policy {
        let safe_policy = match policy {
            "skip" => "skip",
            "overwrite_approved" => "overwrite_approved",
            _ => "keep_both",
        };
        conn.execute(
            "UPDATE nearby_transfers SET status = ?1, conflict_policy = ?2, error = ?3, updated_at = ?4 WHERE transfer_id = ?5",
            params![status, safe_policy, error, now, transfer_id],
        )
        .map_err(|e| e.to_string())?
    } else {
        conn.execute(
            "UPDATE nearby_transfers SET status = ?1, error = ?2, updated_at = ?3 WHERE transfer_id = ?4",
            params![status, error, now, transfer_id],
        )
        .map_err(|e| e.to_string())?
    };
    if affected == 0 {
        return Err(format!("Transfer not found: {}", transfer_id));
    }
    Ok(())
}

pub fn cleanup_transfer_temp_dir(storage: &DesktopStorage, transfer_id: &str) {
    if validate_safe_id(transfer_id).is_err() {
        return;
    }
    let cache_root = storage.root_dir.join(".offlineweb").join("cache");
    let dir_name = format!("nearby_{}", transfer_id);
    if let Ok(path) = safe_join_within(&cache_root, &dir_name) {
        if path.exists() {
            let _ = fs::remove_dir_all(&path);
        }
    }
}

fn validate_peer_url(peer_url: &str) -> Result<reqwest::Url, String> {
    let parsed =
        reqwest::Url::parse(peer_url.trim()).map_err(|e| format!("Invalid peer URL: {}", e))?;
    if parsed.scheme() != "https" {
        return Err(
            "Insecure HTTP peer URL blocked. Nearby transfers require https:// with pinned certificate fingerprint."
                .into(),
        );
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("Credentials inside peer URL are disallowed.".into());
    }
    let host = parsed
        .host_str()
        .ok_or_else(|| "Peer URL missing host.".to_string())?;
    let clean_host = host.trim_matches(|c| c == '[' || c == ']');
    if let Ok(ip) = clean_host.parse::<IpAddr>() {
        if !is_lan_or_loopback_ip(ip) {
            return Err(format!(
                "Peer IP {} is outside private/LAN/loopback ranges.",
                ip
            ));
        }
    }
    Ok(parsed)
}

fn ensure_transfer_still_authorized(
    storage_arc: &Arc<Mutex<DesktopStorage>>,
    transfer_id: &str,
    cancel_flag: &AtomicBool,
) -> Result<(), String> {
    if cancel_flag.load(Ordering::SeqCst) {
        return Err("Transfer cancelled by user.".into());
    }
    let storage = storage_arc.lock().map_err(|e| e.to_string())?;
    let rec = get_transfer_record(&storage, transfer_id)?
        .ok_or_else(|| format!("Transfer {} no longer exists.", transfer_id))?;
    if rec.status == "cancelled" || rec.status == "rejected" {
        return Err(format!("Transfer {} is {} and was aborted.", transfer_id, rec.status));
    }
    Ok(())
}

/// Streaming HTTPS Range-resumable transfer pull from a fingerprint-pinned LAN peer.
/// Never sends Bearer tokens over plaintext HTTP, never buffers whole files in RAM,
/// verifies SHA-256 incrementally, re-checks authorization per asset/chunk, and cleans up `.part` files.
pub async fn pull_transfer_from_peer(
    storage_arc: Arc<Mutex<DesktopStorage>>,
    nearby_arc: Arc<Mutex<NearbyRuntimeState>>,
    transfer_id: &str,
    peer_url: &str,
    token: &str,
    expected_cert_fingerprint: Option<&str>,
) -> Result<NearbyTransferRecord, String> {
    validate_safe_id(transfer_id).map_err(|e| e.to_string())?;
    if token.trim().is_empty() || !is_safe_header_value(token) {
        return Err("Invalid peer Bearer token.".into());
    }

    let base_url = validate_peer_url(peer_url)?;
    let fp_raw = expected_cert_fingerprint.ok_or_else(|| {
        "Missing expected TLS certificate SHA-256 fingerprint. Unverified HTTPS peers are rejected."
            .to_string()
    })?;
    let fp_hex = normalize_fingerprint(fp_raw)?;

    let (record, staging_root) = {
        let storage = storage_arc.lock().map_err(|e| e.to_string())?;
        let rec = get_transfer_record(&storage, transfer_id)?
            .ok_or_else(|| format!("Transfer not found: {}", transfer_id))?;
        let cache_root = storage.root_dir.join(".offlineweb").join("cache");
        let dir = safe_join_within(&cache_root, &format!("nearby_{}", transfer_id))
            .map_err(|e| e.to_string())?;
        (rec, dir)
    };

    if record.status != "approved" && record.status != "transferring" {
        return Err(format!(
            "Transfer {} must be approved before pulling (current: {}).",
            transfer_id, record.status
        ));
    }
    validate_safe_id(&record.item_id).map_err(|e| e.to_string())?;

    let cancel_flag = {
        let nb = nearby_arc.lock().map_err(|e| e.to_string())?;
        nb.register_transfer_cancel(transfer_id)
    };

    let result = pull_transfer_inner(
        &storage_arc,
        transfer_id,
        &record,
        &base_url,
        token.trim(),
        &fp_hex,
        &staging_root,
        &cancel_flag,
    )
    .await;

    if let Ok(nb) = nearby_arc.lock() {
        nb.remove_transfer_cancel(transfer_id);
    }

    if let Err(ref err_msg) = result {
        if let Ok(storage) = storage_arc.lock() {
            let next_status = if cancel_flag.load(Ordering::SeqCst)
                || err_msg.to_ascii_lowercase().contains("cancel")
            {
                "cancelled"
            } else {
                "failed"
            };
            let _ = update_transfer_decision(&storage, transfer_id, next_status, None, Some(err_msg));
            cleanup_transfer_temp_dir(&storage, transfer_id);
        }
    }

    result
}

#[allow(clippy::too_many_arguments)]
async fn pull_transfer_inner(
    storage_arc: &Arc<Mutex<DesktopStorage>>,
    transfer_id: &str,
    record: &NearbyTransferRecord,
    base_url: &reqwest::Url,
    token: &str,
    fp_hex: &str,
    staging_root: &Path,
    cancel_flag: &AtomicBool,
) -> Result<NearbyTransferRecord, String> {
    ensure_transfer_still_authorized(storage_arc, transfer_id, cancel_flag)?;
    let client = build_pinned_http_client(fp_hex)?;
    let base = base_url.as_str().trim_end_matches('/');

    let manifest_url = format!("{}/api/nearby/items/{}/manifest", base, record.item_id);
    let resp = client
        .get(&manifest_url)
        .header("Authorization", format!("Bearer {}", token))
        .send()
        .await
        .map_err(|e| format!("Peer manifest request failed: {}", e))?;
    if !resp.status().is_success() {
        return Err(format!(
            "Peer manifest request failed: HTTP {}",
            resp.status().as_u16()
        ));
    }
    let manifest_bytes = resp.bytes().await.map_err(|e| e.to_string())?;
    if manifest_bytes.len() > 16 * 1024 * 1024 {
        return Err("Peer manifest exceeds 16 MiB limit.".into());
    }
    let manifest_val: serde_json::Value =
        serde_json::from_slice(&manifest_bytes).map_err(|e| e.to_string())?;
    let mut item: ArchiveItem = serde_json::from_value(
        manifest_val
            .get("item")
            .cloned()
            .ok_or_else(|| "Peer manifest missing item object".to_string())?,
    )
    .map_err(|e| e.to_string())?;

    validate_safe_id(&item.id).map_err(|e| format!("Invalid peer item ID: {}", e))?;
    if item.id != record.item_id {
        return Err("Peer manifest item ID does not match approved transfer item ID.".into());
    }

    // Apply conflict policy while preserving existing data.
    {
        let storage = storage_arc.lock().map_err(|e| e.to_string())?;
        if storage.get_item(&item.id).map_err(|e| e.to_string())?.is_some() {
            match record.conflict_policy.as_str() {
                "skip" => {
                    update_transfer_decision(&storage, transfer_id, "completed", None, None)?;
                    let mut skipped = record.clone();
                    skipped.status = "completed".to_string();
                    skipped.progress_percent = 100;
                    return Ok(skipped);
                }
                "overwrite_approved" => {
                    storage
                        .preserve_version(&item.id, "nearby_overwrite_approved")
                        .map_err(|e| e.to_string())?;
                }
                _ => {
                    item.id = format!(
                        "{}_copy_{}",
                        item.id,
                        &uuid::Uuid::new_v4().simple().to_string()[..6]
                    );
                }
            }
        }
        update_transfer_decision(&storage, transfer_id, "transferring", None, None)?;
    }

    fs::create_dir_all(staging_root).map_err(|e| e.to_string())?;

    let assets = item
        .content
        .get("assets")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    if assets.len() > MAX_PULL_ASSETS {
        return Err(format!(
            "Peer manifest exceeds maximum asset count ({}).",
            MAX_PULL_ASSETS
        ));
    }

    let mut staged_files: Vec<(String, PathBuf, String)> = Vec::new();
    let mut total_bytes: u64 = 0;
    let mut last_sha: Option<String> = None;

    for (idx, asset) in assets.iter().enumerate() {
        ensure_transfer_still_authorized(storage_arc, transfer_id, cancel_flag)?;
        let Some(rel) = asset.get("relativePath").and_then(|v| v.as_str()) else {
            continue;
        };
        let clean_rel = validate_archive_entry_path(rel, 12).map_err(|e| e.to_string())?;
        if clean_rel.eq_ignore_ascii_case("manifest.json") {
            return Err("Peer asset list attempted to overwrite manifest.json.".into());
        }

        let part_path = safe_join_within(staging_root, &format!("{}.part", clean_rel))
            .map_err(|e| e.to_string())?;
        if let Some(parent) = part_path.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }

        let existing_len = fs::metadata(&part_path).map(|m| m.len()).unwrap_or(0);
        let file_url = format!("{}/api/nearby/items/{}/files/{}", base, record.item_id, clean_rel);
        let mut req_builder = client
            .get(&file_url)
            .header("Authorization", format!("Bearer {}", token));
        if existing_len > 0 {
            req_builder = req_builder.header("Range", format!("bytes={}-", existing_len));
        }

        let mut f_resp = req_builder
            .send()
            .await
            .map_err(|e| format!("Peer asset download failed ({}): {}", clean_rel, e))?;

        let status_code = f_resp.status().as_u16();
        let expected_range_prefix = format!("bytes {}-", existing_len);
        let content_range_matches = f_resp
            .headers()
            .get(reqwest::header::CONTENT_RANGE)
            .and_then(|v| v.to_str().ok())
            .map(|s| s.trim().starts_with(&expected_range_prefix))
            .unwrap_or(false);
        let append = status_code == 206 && existing_len > 0 && content_range_matches;
        if !(status_code == 200 || status_code == 206) {
            return Err(format!(
                "Peer asset download failed ({}): HTTP {}",
                clean_rel, status_code
            ));
        }
        if status_code == 206 && existing_len > 0 && !content_range_matches {
            return Err(format!(
                "Peer returned mismatched Content-Range for resumed asset {}",
                clean_rel
            ));
        }

        let mut out_file = if append {
            OpenOptions::new()
                .create(true)
                .append(true)
                .open(&part_path)
                .map_err(|e| e.to_string())?
        } else {
            File::create(&part_path).map_err(|e| e.to_string())?
        };
        let mut file_written: u64 = if append { existing_len } else { 0 };

        while let Some(chunk) = f_resp.chunk().await.map_err(|e| e.to_string())? {
            if cancel_flag.load(Ordering::SeqCst) {
                return Err("Transfer cancelled by user.".into());
            }
            file_written = file_written
                .checked_add(chunk.len() as u64)
                .ok_or_else(|| "Transferred file size overflow.".to_string())?;
            if file_written > MAX_PULL_SINGLE_FILE_BYTES {
                return Err(format!(
                    "Asset {} exceeds maximum single-file transfer size.",
                    clean_rel
                ));
            }
            if total_bytes.saturating_add(file_written) > MAX_PULL_TOTAL_BYTES {
                return Err("Total Nearby transfer size exceeds 2 GiB safety limit.".into());
            }
            out_file.write_all(&chunk).map_err(|e| e.to_string())?;
        }
        out_file.sync_all().map_err(|e| e.to_string())?;
        drop(out_file);

        let actual_sha = DesktopStorage::sha256_file(&part_path).map_err(|e| e.to_string())?;
        if let Some(expected_sha) = asset.get("sha256").and_then(|v| v.as_str()) {
            if expected_sha.len() == 64 && !actual_sha.eq_ignore_ascii_case(expected_sha) {
                return Err(format!(
                    "SHA-256 verification failed for transferred asset {}",
                    clean_rel
                ));
            }
        }

        total_bytes = total_bytes.saturating_add(file_written);
        last_sha = Some(actual_sha.clone());
        staged_files.push((clean_rel, part_path, actual_sha));

        let pct = (((idx + 1) as f64 / assets.len().max(1) as f64) * 95.0) as i64;
        if let Ok(storage) = storage_arc.lock() {
            let conn = storage.open_db().map_err(|e| e.to_string())?;
            let now = chrono::Utc::now().to_rfc3339();
            conn.execute(
                "UPDATE nearby_transfers SET progress_percent = ?1, transferred_bytes = ?2, updated_at = ?3 WHERE transfer_id = ?4 AND status = 'transferring'",
                params![pct, total_bytes as i64, now, transfer_id],
            )
            .map_err(|e| e.to_string())?;
        }
    }

    ensure_transfer_still_authorized(storage_arc, transfer_id, cancel_flag)?;

    // Commit staged files atomically by moving/renaming without loading them into RAM.
    let mut done = record.clone();
    {
        let storage = storage_arc.lock().map_err(|e| e.to_string())?;
        let folder = DesktopStorage::category_folder(&item.category, &item.sub_category);
        let item_dir =
            safe_join_within(&storage.root_dir.join(folder), &item.id).map_err(|e| e.to_string())?;
        fs::create_dir_all(&item_dir).map_err(|e| e.to_string())?;

        for (clean_rel, part_path, _sha) in &staged_files {
            let target = safe_join_within(&item_dir, clean_rel).map_err(|e| e.to_string())?;
            if let Some(parent) = target.parent() {
                fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            }
            if let Err(_) = fs::rename(part_path, &target) {
                fs::copy(part_path, &target).map_err(|e| e.to_string())?;
                let _ = fs::remove_file(part_path);
            }
        }
        storage.save_item(&item).map_err(|e| e.to_string())?;
        cleanup_transfer_temp_dir(&storage, transfer_id);

        let conn = storage.open_db().map_err(|e| e.to_string())?;
        let now = chrono::Utc::now().to_rfc3339();
        conn.execute(
            "UPDATE nearby_transfers SET status = 'completed', progress_percent = 100, transferred_bytes = ?1, total_bytes = ?1, verified_sha256 = ?2, error = NULL, updated_at = ?3 WHERE transfer_id = ?4",
            params![total_bytes as i64, last_sha, now, transfer_id],
        )
        .map_err(|e| e.to_string())?;
    }

    done.status = "completed".to_string();
    done.progress_percent = 100;
    done.transferred_bytes = total_bytes as i64;
    done.total_bytes = total_bytes as i64;
    done.verified_sha256 = last_sha;
    Ok(done)
}

fn verify_bearer_token(storage: &DesktopStorage, auth_header: Option<&str>) -> Option<AuthenticatedPeer> {
    let hdr = auth_header?;
    let token = hdr.strip_prefix("Bearer ").map(str::trim)?;
    if token.is_empty() || token.len() > 256 || !is_safe_header_value(token) {
        return None;
    }
    let incoming_hash = DesktopStorage::sha256_bytes(token.as_bytes());
    let now = chrono::Utc::now();
    let conn = storage.open_db().ok()?;
    let mut stmt = conn
        .prepare("SELECT device_id, token_hash, permissions, token_expires_at, revoked_at FROM nearby_devices")
        .ok()?;
    let rows = stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, Option<String>>(3)?,
                r.get::<_, Option<String>>(4)?,
            ))
        })
        .ok()?;
    for row in rows.flatten() {
        let (device_id, stored_hash, permissions, expires_opt, revoked_opt) = row;
        if revoked_opt.is_some() {
            continue;
        }
        if let Some(exp_str) = expires_opt {
            if let Ok(exp_dt) = chrono::DateTime::parse_from_rfc3339(&exp_str) {
                if exp_dt.with_timezone(&chrono::Utc) <= now {
                    continue;
                }
            }
        }
        if constant_time_eq(&incoming_hash, &stored_hash) {
            return Some(AuthenticatedPeer {
                device_id,
                permissions,
            });
        }
    }
    None
}

fn send_http_response<W: Write>(
    stream: &mut W,
    status: &str,
    content_type: &str,
    extra_headers: &[(&str, String)],
    body: &[u8],
) -> Result<(), String> {
    if !is_safe_header_value(status) || !is_safe_header_value(content_type) {
        return Err("Unsafe response header value".into());
    }
    let mut head = format!(
        "HTTP/1.1 {}\r\nContent-Type: {}\r\nContent-Length: {}\r\nConnection: close\r\nX-Content-Type-Options: nosniff\r\nCache-Control: no-store\r\n",
        status,
        content_type,
        body.len()
    );
    for (k, v) in extra_headers {
        if is_safe_header_value(k) && is_safe_header_value(v) {
            head.push_str(&format!("{}: {}\r\n", k, v));
        }
    }
    head.push_str("\r\n");
    stream.write_all(head.as_bytes()).map_err(|e| e.to_string())?;
    stream.write_all(body).map_err(|e| e.to_string())?;
    stream.flush().map_err(|e| e.to_string())?;
    Ok(())
}

fn stream_file_range<W: Write>(
    stream: &mut W,
    file: &mut File,
    status: &str,
    extra_headers: &[(&str, String)],
    start: u64,
    len: u64,
) -> Result<(), String> {
    if !is_safe_header_value(status) {
        return Err("Unsafe response status".into());
    }
    let mut head = format!(
        "HTTP/1.1 {}\r\nContent-Type: application/octet-stream\r\nContent-Length: {}\r\nConnection: close\r\nX-Content-Type-Options: nosniff\r\nCache-Control: no-store\r\nAccept-Ranges: bytes\r\n",
        status, len
    );
    for (k, v) in extra_headers {
        if is_safe_header_value(k) && is_safe_header_value(v) {
            head.push_str(&format!("{}: {}\r\n", k, v));
        }
    }
    head.push_str("\r\n");

    file.seek(SeekFrom::Start(start))
        .map_err(|e| format!("Seek failed: {}", e))?;
    stream.write_all(head.as_bytes()).map_err(|e| e.to_string())?;

    let mut remaining = len;
    let mut buf = [0u8; STREAM_CHUNK_BYTES];
    while remaining > 0 {
        let to_read = (remaining.min(STREAM_CHUNK_BYTES as u64)) as usize;
        let n = file
            .read(&mut buf[..to_read])
            .map_err(|e| format!("File read failed: {}", e))?;
        if n == 0 {
            return Err("Unexpected EOF while streaming file".into());
        }
        stream.write_all(&buf[..n]).map_err(|e| e.to_string())?;
        remaining -= n as u64;
    }
    stream.flush().map_err(|e| e.to_string())?;
    Ok(())
}

fn read_http_headers<R: Read>(stream: &mut R) -> Result<Option<String>, String> {
    let mut raw = Vec::with_capacity(1024);
    let mut chunk = [0u8; 1024];
    loop {
        let n = stream.read(&mut chunk).map_err(|e| e.to_string())?;
        if n == 0 {
            if raw.is_empty() {
                return Ok(None);
            }
            break;
        }
        if raw.len() + n > MAX_REQUEST_HEADERS_BYTES {
            return Err("HEADERS_TOO_LARGE".into());
        }
        raw.extend_from_slice(&chunk[..n]);
        if raw.windows(4).any(|w| w == b"\r\n\r\n") {
            break;
        }
    }
    Ok(Some(String::from_utf8_lossy(&raw).to_string()))
}

fn handle_lan_tls_connection(
    tcp_stream: TcpStream,
    tls_config: Arc<ServerConfig>,
    storage_arc: Arc<Mutex<DesktopStorage>>,
    server_mode: &str,
) -> Result<(), String> {
    tcp_stream.set_nonblocking(false).map_err(|e| e.to_string())?;
    tcp_stream
        .set_read_timeout(Some(READ_TIMEOUT))
        .map_err(|e| e.to_string())?;
    tcp_stream
        .set_write_timeout(Some(WRITE_TIMEOUT))
        .map_err(|e| e.to_string())?;

    let conn = ServerConnection::new(tls_config).map_err(|e| e.to_string())?;
    let mut stream = StreamOwned::new(conn, tcp_stream);

    let req_text = match read_http_headers(&mut stream) {
        Ok(Some(t)) => t,
        Ok(None) => return Ok(()),
        Err(ref e) if e == "HEADERS_TOO_LARGE" => {
            let _ = send_http_response(
                &mut stream,
                "431 Request Header Fields Too Large",
                "application/json",
                &[],
                br#"{"error":"Headers exceed 8192 bytes"}"#,
            );
            return Ok(());
        }
        Err(e) => return Err(e),
    };

    let mut lines = req_text.lines();
    let Some(req_line) = lines.next() else {
        return Ok(());
    };
    let mut parts = req_line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let raw_target = parts.next().unwrap_or("");
    let raw_path = raw_target.split('?').next().unwrap_or("");
    if method != "GET" {
        return send_http_response(
            &mut stream,
            "405 Method Not Allowed",
            "application/json",
            &[],
            br#"{"error":"GET only"}"#,
        );
    }

    let mut auth_header = None;
    let mut range_header = None;
    for line in lines {
        if line.is_empty() {
            break;
        }
        if let Some((name, val)) = line.split_once(':') {
            match name.trim().to_ascii_lowercase().as_str() {
                "authorization" => auth_header = Some(val.trim().to_string()),
                "range" => range_header = Some(val.trim().to_string()),
                _ => {}
            }
        }
    }

    // Acquire storage lock briefly for auth + metadata/path lookup ONLY — release before streaming.
    enum ResolvedResponse {
        Json(String, Vec<u8>),
        FileStream { target: PathBuf, total: u64 },
    }

    let resolved = {
        let storage = storage_arc.lock().map_err(|e| e.to_string())?;
        let Some(peer) = verify_bearer_token(&storage, auth_header.as_deref()) else {
            return send_http_response(
                &mut stream,
                "401 Unauthorized",
                "application/json",
                &[],
                br#"{"error":"Invalid, expired, or revoked bearer token"}"#,
            );
        };
        // Explicit permission check per request (server mode must allow read_only or sync).
        if !matches!(peer.permissions.as_str(), "read_only" | "sync")
            || !matches!(server_mode, "server" | "read_only" | "sync")
        {
            return send_http_response(
                &mut stream,
                "403 Forbidden",
                "application/json",
                &[],
                br#"{"error":"Insufficient device permission"}"#,
            );
        }
        let _ = peer.device_id;

        if raw_path == "/api/nearby/catalog" {
            let items = storage.list_items(None).unwrap_or_default();
            let body = serde_json::to_vec(&serde_json::json!({ "items": items })).unwrap_or_default();
            ResolvedResponse::Json("200 OK".to_string(), body)
        } else if let Some(rest) = raw_path.strip_prefix("/api/nearby/items/") {
            if let Some(item_id_raw) = rest.strip_suffix("/manifest") {
                let Ok(item_id) = percent_decode(item_id_raw) else {
                    return send_http_response(
                        &mut stream,
                        "400 Bad Request",
                        "application/json",
                        &[],
                        br#"{"error":"Malformed ID"}"#,
                    );
                };
                if validate_safe_id(&item_id).is_err() {
                    return send_http_response(
                        &mut stream,
                        "400 Bad Request",
                        "application/json",
                        &[],
                        br#"{"error":"Invalid ID"}"#,
                    );
                }
                match storage.resolve_item_dir(&item_id) {
                    Ok(Some(item_dir)) => {
                        let Ok(m_path) = safe_join_within(&item_dir, "manifest.json") else {
                            return send_http_response(
                                &mut stream,
                                "403 Forbidden",
                                "application/json",
                                &[],
                                br#"{"error":"Manifest path rejected"}"#,
                            );
                        };
                        match fs::read(&m_path) {
                            Ok(bytes) => ResolvedResponse::Json("200 OK".to_string(), bytes),
                            Err(_) => ResolvedResponse::Json(
                                "404 Not Found".to_string(),
                                br#"{"error":"Manifest not found"}"#.to_vec(),
                            ),
                        }
                    }
                    _ => ResolvedResponse::Json(
                        "404 Not Found".to_string(),
                        br#"{"error":"Manifest not found"}"#.to_vec(),
                    ),
                }
            } else if let Some(idx) = rest.find("/files/") {
                let item_id_raw = &rest[..idx];
                let rel_raw = &rest[idx + 7..];
                let (Ok(item_id), Ok(rel_decoded)) =
                    (percent_decode(item_id_raw), percent_decode(rel_raw))
                else {
                    return send_http_response(
                        &mut stream,
                        "400 Bad Request",
                        "application/json",
                        &[],
                        br#"{"error":"Malformed URL encoding"}"#,
                    );
                };
                if validate_safe_id(&item_id).is_err() {
                    return send_http_response(
                        &mut stream,
                        "400 Bad Request",
                        "application/json",
                        &[],
                        br#"{"error":"Invalid ID"}"#,
                    );
                }
                let Ok(clean_rel) = validate_archive_entry_path(&rel_decoded, 12) else {
                    return send_http_response(
                        &mut stream,
                        "403 Forbidden",
                        "application/json",
                        &[],
                        br#"{"error":"Invalid file path"}"#,
                    );
                };
                if clean_rel.eq_ignore_ascii_case("manifest.json") {
                    return send_http_response(
                        &mut stream,
                        "403 Forbidden",
                        "application/json",
                        &[],
                        br#"{"error":"Direct manifest download via /files/ is blocked"}"#,
                    );
                }
                let Ok(Some(item_dir)) = storage.resolve_item_dir(&item_id) else {
                    return send_http_response(
                        &mut stream,
                        "404 Not Found",
                        "application/json",
                        &[],
                        br#"{"error":"Item not found"}"#,
                    );
                };
                let Ok(target) = safe_join_within(&item_dir, &clean_rel) else {
                    return send_http_response(
                        &mut stream,
                        "403 Forbidden",
                        "application/json",
                        &[],
                        br#"{"error":"Path escape blocked"}"#,
                    );
                };
                let Ok(meta) = fs::symlink_metadata(&target) else {
                    return send_http_response(
                        &mut stream,
                        "404 Not Found",
                        "application/json",
                        &[],
                        br#"{"error":"File not found"}"#,
                    );
                };
                if meta.file_type().is_symlink() || !meta.is_file() {
                    return send_http_response(
                        &mut stream,
                        "403 Forbidden",
                        "application/json",
                        &[],
                        br#"{"error":"Only regular files may be transferred"}"#,
                    );
                }
                ResolvedResponse::FileStream {
                    target,
                    total: meta.len(),
                }
            } else {
                ResolvedResponse::Json(
                    "404 Not Found".to_string(),
                    br#"{"error":"Not found"}"#.to_vec(),
                )
            }
        } else {
            ResolvedResponse::Json(
                "404 Not Found".to_string(),
                br#"{"error":"Not found"}"#.to_vec(),
            )
        }
    };

    match resolved {
        ResolvedResponse::Json(status, body) => {
            send_http_response(&mut stream, &status, "application/json", &[], &body)
        }
        ResolvedResponse::FileStream { target, total } => {
            let mut file = match File::open(&target) {
                Ok(f) => f,
                Err(_) => {
                    return send_http_response(
                        &mut stream,
                        "404 Not Found",
                        "application/json",
                        &[],
                        br#"{"error":"File open failed"}"#,
                    );
                }
            };
            if let Some(ref rng) = range_header {
                match parse_byte_range(rng, total) {
                    ByteRangeResult::Partial { start, end } => {
                        let len = end - start + 1;
                        stream_file_range(
                            &mut stream,
                            &mut file,
                            "206 Partial Content",
                            &[("Content-Range", format!("bytes {}-{}/{}", start, end, total))],
                            start,
                            len,
                        )
                    }
                    ByteRangeResult::Unsatisfiable => send_http_response(
                        &mut stream,
                        "416 Range Not Satisfiable",
                        "application/json",
                        &[("Content-Range", format!("bytes */{}", total))],
                        br#"{"error":"Requested range not satisfiable"}"#,
                    ),
                    ByteRangeResult::Full => {
                        stream_file_range(&mut stream, &mut file, "200 OK", &[], 0, total)
                    }
                }
            } else {
                stream_file_range(&mut stream, &mut file, "200 OK", &[], 0, total)
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn listener_restarts_only_when_running_mode_changes() {
        assert!(!should_restart_listener(false, "off", "server"));
        assert!(!should_restart_listener(true, "server", "server"));
        assert!(should_restart_listener(true, "server", "read_only"));
        assert!(should_restart_listener(true, "read_only", "sync"));
    }

    #[test]
    fn range_parser_handles_edge_cases_strictly() {
        assert_eq!(parse_byte_range("bytes=0-9", 100), ByteRangeResult::Partial { start: 0, end: 9 });
        assert_eq!(parse_byte_range("bytes=50-", 100), ByteRangeResult::Partial { start: 50, end: 99 });
        assert_eq!(parse_byte_range("bytes=-10", 100), ByteRangeResult::Partial { start: 90, end: 99 });
        assert_eq!(parse_byte_range("bytes=-500", 100), ByteRangeResult::Partial { start: 0, end: 99 });
        assert_eq!(parse_byte_range("bytes=100-120", 100), ByteRangeResult::Unsatisfiable);
        assert_eq!(parse_byte_range("bytes=20-10", 100), ByteRangeResult::Unsatisfiable);
        assert_eq!(parse_byte_range("bytes=0-1, 2-3", 100), ByteRangeResult::Unsatisfiable);
        assert_eq!(parse_byte_range("bytes=abc-def", 100), ByteRangeResult::Unsatisfiable);
        assert_eq!(parse_byte_range("bytes=0-0", 0), ByteRangeResult::Unsatisfiable);
        assert_eq!(parse_byte_range("bytes=-0", 100), ByteRangeResult::Unsatisfiable);
    }

    #[test]
    fn validates_fingerprint_and_rejects_plaintext_peer_url() {
        let valid_fp = "aa:bb:".repeat(10) + "cc:dd:ee:ff";
        assert!(normalize_fingerprint(&valid_fp).is_err()); // 24 bytes, too short
        let full_fp = "a".repeat(64);
        assert!(normalize_fingerprint(&full_fp).is_ok());
        assert!(normalize_fingerprint("not-hex").is_err());

        assert!(validate_peer_url("http://192.168.1.5:47891").is_err());
        assert!(validate_peer_url("https://8.8.8.8:47891").is_err());
        assert!(validate_peer_url("https://192.168.1.5:47891").is_ok());
        assert!(validate_peer_url("https://127.0.0.1:47891").is_ok());
    }

    #[test]
    fn constant_time_eq_works() {
        assert!(constant_time_eq("abcdef", "abcdef"));
        assert!(!constant_time_eq("abcdef", "abcdeg"));
        assert!(!constant_time_eq("abc", "abcd"));
    }

    #[test]
    fn pin_lockout_triggers_after_five_failures() {
        let tmp = std::env::temp_dir().join(format!("ow_pin_test_{}", uuid::Uuid::new_v4().simple()));
        let storage = DesktopStorage::new(tmp.clone()).expect("temp storage");
        let mut state = NearbyRuntimeState::default();
        rotate_pin(&mut state);
        assert!(state.pairing_pin.is_some());

        for _ in 0..MAX_PIN_FAILURES {
            let res = pair_device(
                &storage,
                &mut state,
                &NearbyPairRequest {
                    pin: "999999".into(),
                    device_name: "Test".into(),
                    permissions: None,
                },
            );
            assert!(res.is_err());
        }
        assert!(state.pin_locked_until.is_some());
        assert!(state.pairing_pin.is_none());
        let _ = std::fs::remove_dir_all(&tmp);
    }
}

