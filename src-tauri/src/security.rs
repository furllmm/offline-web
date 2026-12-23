//! Security guards for filesystem paths, archives, and outbound URL requests.

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, ToSocketAddrs};
use std::path::{Component, Path, PathBuf};
use thiserror::Error;

#[derive(Error, Debug)]
pub enum SecurityError {
    #[error("Path traversal detected: {0}")]
    PathTraversal(String),
    #[error("Invalid URL scheme: {0}")]
    InvalidUrlScheme(String),
    #[error("SSRF blocked private/local target: {0}")]
    SsrfBlocked(String),
    #[error("Archive bomb or size limit exceeded: {0}")]
    ArchiveLimitExceeded(String),
    #[error("Invalid identifier: {0}")]
    InvalidIdentifier(String),
}

/// Validates that an item ID or filename segment contains only safe characters.
pub fn validate_safe_id(id: &str) -> Result<(), SecurityError> {
    if id.is_empty() || id.len() > 128 {
        return Err(SecurityError::InvalidIdentifier("Empty or oversized ID".into()));
    }
    if !id
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err(SecurityError::InvalidIdentifier(format!(
            "Unsafe characters in ID: {}",
            id
        )));
    }
    Ok(())
}

/// Resolves a relative path safely within `base_dir`, preventing `..` and symlink escapes
/// even when the final target file does not yet exist.
pub fn safe_join_within(base_dir: &Path, relative: &str) -> Result<PathBuf, SecurityError> {
    if relative.contains('\0') {
        return Err(SecurityError::PathTraversal(
            "Null byte in path is disallowed".into(),
        ));
    }
    let rel_path = Path::new(relative);
    if rel_path.is_absolute() {
        return Err(SecurityError::PathTraversal(
            "Absolute paths are disallowed".into(),
        ));
    }

    let mut clean = PathBuf::new();
    for comp in rel_path.components() {
        match comp {
            Component::Normal(seg) => clean.push(seg),
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err(SecurityError::PathTraversal(format!(
                    "Illegal path component in: {}",
                    relative
                )));
            }
        }
    }

    let candidate = base_dir.join(&clean);
    let canonical_base = base_dir
        .canonicalize()
        .unwrap_or_else(|_| base_dir.to_path_buf());

    if candidate.exists() || candidate.symlink_metadata().is_ok() {
        let meta = candidate
            .symlink_metadata()
            .map_err(|e| SecurityError::PathTraversal(e.to_string()))?;
        if meta.file_type().is_symlink() {
            return Err(SecurityError::PathTraversal(
                "Symlink targets are disallowed".into(),
            ));
        }
        let canonical_target = candidate
            .canonicalize()
            .map_err(|e| SecurityError::PathTraversal(e.to_string()))?;
        if !canonical_target.starts_with(&canonical_base) {
            return Err(SecurityError::PathTraversal(
                "Resolved path escapes base directory".into(),
            ));
        }
    } else {
        // Walk up to the deepest existing ancestor so we never write through a symlinked parent dir.
        let mut probe = candidate.parent();
        while let Some(dir) = probe {
            if dir.exists() || dir.symlink_metadata().is_ok() {
                if let Ok(meta) = dir.symlink_metadata() {
                    if meta.file_type().is_symlink() {
                        return Err(SecurityError::PathTraversal(
                            "Symlinked ancestor directory is disallowed".into(),
                        ));
                    }
                }
                let canonical_ancestor = dir
                    .canonicalize()
                    .map_err(|e| SecurityError::PathTraversal(e.to_string()))?;
                if !canonical_ancestor.starts_with(&canonical_base) {
                    return Err(SecurityError::PathTraversal(
                        "Ancestor path escapes base directory".into(),
                    ));
                }
                break;
            }
            if dir == base_dir {
                break;
            }
            probe = dir.parent();
        }
    }

    Ok(candidate)
}

pub fn is_blocked_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_blocked_ipv4(v4),
        IpAddr::V6(v6) => is_blocked_ipv6(v6),
    }
}

pub fn is_lan_or_loopback_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => v4.is_loopback() || v4.is_private() || v4.is_link_local(),
        IpAddr::V6(v6) => {
            if let Some(mapped) = v6.to_ipv4_mapped() {
                return mapped.is_loopback() || mapped.is_private() || mapped.is_link_local();
            }
            let s = v6.segments();
            v6.is_loopback() || (s[0] & 0xfe00) == 0xfc00 || (s[0] & 0xffc0) == 0xfe80
        }
    }
}

fn is_blocked_ipv4(ip: Ipv4Addr) -> bool {
    let o = ip.octets();
    ip.is_loopback()
        || ip.is_private()
        || ip.is_link_local()
        || ip.is_broadcast()
        || ip.is_documentation()
        || ip.is_unspecified()
        || o[0] == 0 // "This" network 0.0.0.0/8
        || (o[0] == 100 && (o[1] & 0b1100_0000) == 64) // CGNAT 100.64.0.0/10
        || (o[0] == 192 && o[1] == 0 && o[2] == 2) // TEST-NET-1
        || (o[0] == 198 && (o[1] == 18 || o[1] == 19)) // Benchmarking 198.18.0.0/15
        || (o[0] == 198 && o[1] == 51 && o[2] == 100) // TEST-NET-2 198.51.100.0/24
        || (o[0] == 203 && o[1] == 0 && o[2] == 113) // TEST-NET-3 203.0.113.0/24
        || o[0] >= 224 // Multicast / Reserved
        || o == [169, 254, 169, 254] // Cloud metadata
}

fn is_blocked_ipv6(ip: Ipv6Addr) -> bool {
    if let Some(mapped) = ip.to_ipv4_mapped() {
        return is_blocked_ipv4(mapped);
    }
    let s = ip.segments();
    // IPv4-compatible legacy form ::w.x.y.z
    if s[0] == 0 && s[1] == 0 && s[2] == 0 && s[3] == 0 && s[4] == 0 && s[5] == 0 {
        let embedded = Ipv4Addr::from(((s[6] as u32) << 16) | (s[7] as u32));
        return is_blocked_ipv4(embedded) || ip.is_loopback() || ip.is_unspecified();
    }
    ip.is_loopback()
        || ip.is_unspecified()
        || (s[0] & 0xfe00) == 0xfc00 // Unique local fc00::/7
        || (s[0] & 0xffc0) == 0xfe80 // Link-local fe80::/10
        || (s[0] & 0xff00) == 0xff00 // Multicast ff00::/8
        || (s[0] == 0x2001 && s[1] == 0x0db8) // Documentation 2001:db8::/32
        || (s[0] == 0x2001 && s[1] == 0x0000) // Teredo 2001::/32
        || s[0] == 0x2002 // 6to4 2002::/16
        || (s[0] == 0x0064 && s[1] == 0xff9b) // NAT64 64:ff9b::/96
        || (s[0] == 0x0100 && s[1] == 0 && s[2] == 0 && s[3] == 0) // Discard-only 100::/64
}

/// Validates HTTP/HTTPS URL and resolves DNS to block SSRF / localhost / private IPs.
/// Returns the validated URL and resolved socket addresses so callers can pin DNS.
pub fn validate_public_url(url_str: &str) -> Result<(reqwest::Url, Vec<std::net::SocketAddr>), SecurityError> {
    let parsed = reqwest::Url::parse(url_str)
        .map_err(|e| SecurityError::InvalidUrlScheme(e.to_string()))?;

    match parsed.scheme() {
        "http" | "https" => {}
        other => {
            return Err(SecurityError::InvalidUrlScheme(format!(
                "Blocked scheme: {}",
                other
            )))
        }
    }

    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err(SecurityError::InvalidUrlScheme(
            "URLs with embedded credentials are disallowed".into(),
        ));
    }

    let host = parsed
        .host_str()
        .ok_or_else(|| SecurityError::InvalidUrlScheme("Missing host".into()))?;

    if host.contains('%') {
        return Err(SecurityError::SsrfBlocked(
            "IPv6 zone identifiers / percent escapes in host are disallowed".into(),
        ));
    }

    let normalized_host = host.trim_end_matches('.').to_ascii_lowercase();
    if normalized_host.is_empty()
        || normalized_host == "localhost"
        || normalized_host.ends_with(".localhost")
        || normalized_host.ends_with(".local")
        || normalized_host.ends_with(".internal")
        || normalized_host.ends_with(".home.arpa")
    {
        return Err(SecurityError::SsrfBlocked(format!(
            "Blocked local hostname: {}",
            host
        )));
    }

    let port = parsed.port_or_known_default().unwrap_or(80);
    let ip_candidate = normalized_host.trim_matches(|c| c == '[' || c == ']');
    if let Ok(ip) = ip_candidate.parse::<IpAddr>() {
        if is_blocked_ip(ip) {
            return Err(SecurityError::SsrfBlocked(format!(
                "Blocked IP literal: {}",
                ip
            )));
        }
        return Ok((parsed, vec![std::net::SocketAddr::new(ip, port)]));
    }

    let addrs: Vec<std::net::SocketAddr> = format!("{}:{}", normalized_host, port)
        .to_socket_addrs()
        .map_err(|e| SecurityError::SsrfBlocked(format!("DNS resolution failed: {}", e)))?
        .collect();

    if addrs.is_empty() {
        return Err(SecurityError::SsrfBlocked("DNS returned no addresses".into()));
    }

    for addr in &addrs {
        if is_blocked_ip(addr.ip()) {
            return Err(SecurityError::SsrfBlocked(format!(
                "Host {} resolved to blocked IP {}",
                host,
                addr.ip()
            )));
        }
    }

    Ok((parsed, addrs))
}

/// Validates an archive entry path against traversal, reserved Windows names, control chars, and nesting depth.
pub fn validate_archive_entry_path(entry: &str, max_depth: usize) -> Result<String, SecurityError> {
    if entry.is_empty() || entry.bytes().any(|b| b < 0x20 || b == 0x7f) {
        return Err(SecurityError::PathTraversal(
            "Empty or control-character entry".into(),
        ));
    }
    let lower = entry.to_ascii_lowercase();
    if lower.contains("%2e") || lower.contains("%2f") || lower.contains("%5c") {
        return Err(SecurityError::PathTraversal(format!(
            "Percent-encoded navigation sequence rejected: {}",
            entry
        )));
    }
    let normalized = entry.replace('\\', "/");
    if normalized.starts_with('/') || (normalized.len() >= 2 && normalized.as_bytes()[1] == b':') {
        return Err(SecurityError::PathTraversal(format!(
            "Absolute archive entry rejected: {}",
            entry
        )));
    }
    let parts: Vec<&str> = normalized.split('/').filter(|p| !p.is_empty()).collect();
    if parts.is_empty() {
        return Err(SecurityError::PathTraversal("Empty normalized entry".into()));
    }
    if parts.len() > max_depth {
        return Err(SecurityError::ArchiveLimitExceeded(format!(
            "Archive nesting depth exceeds {}: {}",
            max_depth, entry
        )));
    }
    const RESERVED: &[&str] = &[
        "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7",
        "COM8", "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
    ];
    for part in &parts {
        if *part == "." || *part == ".." {
            return Err(SecurityError::PathTraversal(format!(
                "Relative navigation segment rejected: {}",
                entry
            )));
        }
        if part.ends_with('.') || part.ends_with(' ') {
            return Err(SecurityError::PathTraversal(format!(
                "Trailing dot/space rejected: {}",
                entry
            )));
        }
        let stem = part.split('.').next().unwrap_or(part).to_ascii_uppercase();
        if RESERVED.contains(&stem.as_str()) {
            return Err(SecurityError::PathTraversal(format!(
                "Reserved Windows filename rejected: {}",
                entry
            )));
        }
    }
    Ok(parts.join("/"))
}

/// Ensures an HTTP header value cannot inject CRLF headers.
pub fn is_safe_header_value(val: &str) -> bool {
    !val.bytes().any(|b| b == b'\r' || b == b'\n' || b == 0)
}

