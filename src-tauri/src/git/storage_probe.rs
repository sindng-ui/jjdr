use std::collections::HashMap;
use std::path::Path;
use std::sync::{Mutex, OnceLock};

use serde::{Deserialize, Serialize};

/// Detected underlying storage media classification for a drive volume.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DriveMediaKind {
    DevDrive,
    Ssd,
    Hdd,
    Network,
    Unknown,
}

/// Instant O(1) volume metadata & space snapshot (zero recursive directory walking).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VolumeStorageInfo {
    pub drive_root: String,
    pub filesystem: String,
    pub media_kind: DriveMediaKind,
    pub is_dev_drive: bool,
    pub is_hdd: bool,
    pub free_bytes: u64,
    pub total_bytes: u64,
    pub trash_dir_count: usize,
}

#[derive(Debug, Clone)]
struct CachedDriveMedia {
    filesystem: String,
    media_kind: DriveMediaKind,
    is_dev_drive: bool,
    is_hdd: bool,
}

const MAX_CACHED_DRIVES: usize = 32;

/// Extract uppercase Windows drive letter and canonical volume root (`"X:\\"`) from a path.
/// Strips Windows `\\?\` verbatim prefixes and rejects UNC paths (`\\server\share`).
pub fn extract_windows_drive_root(raw: &str) -> Option<(char, String)> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let without_verbatim = if let Some(rest) = trimmed.strip_prefix(r"\\?\UNC\") {
        let _ = rest;
        return None;
    } else if let Some(rest) = trimmed.strip_prefix(r"\\?\") {
        rest
    } else {
        trimmed
    };
    let bytes = without_verbatim.as_bytes();
    if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        let letter = (bytes[0] as char).to_ascii_uppercase();
        return Some((letter, format!("{}:\\", letter)));
    }
    None
}

/// Returns true when two paths resolve to distinct Windows drive letters (e.g. `D:\repo` vs `V:\wt`).
pub fn is_cross_drive(a: &Path, b: &Path) -> bool {
    let a_str = a.to_string_lossy();
    let b_str = b.to_string_lossy();
    match (
        extract_windows_drive_root(&a_str),
        extract_windows_drive_root(&b_str),
    ) {
        (Some((da, _)), Some((db, _))) => da != db,
        _ => false,
    }
}

/// Count lingering `.*.jjdr-trash-*` directories at depth 1 (O(children), never recursive).
pub fn count_top_level_trash_dirs(dir: &Path) -> usize {
    let Ok(rd) = std::fs::read_dir(dir) else {
        return 0;
    };
    let mut count = 0usize;
    for entry in rd.flatten() {
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        if name_str.starts_with('.') && name_str.contains(".jjdr-trash-") {
            if let Ok(ft) = entry.file_type() {
                if ft.is_dir() {
                    count += 1;
                }
            }
        }
    }
    count
}

#[cfg(windows)]
mod win_storage {
    use std::ffi::c_void;
    use std::path::Path;

    use super::{CachedDriveMedia, DriveMediaKind};

    const DRIVE_UNKNOWN: u32 = 0;
    const DRIVE_NO_ROOT_DIR: u32 = 1;
    const DRIVE_FIXED: u32 = 3;
    const DRIVE_REMOTE: u32 = 4;

    const FILE_SHARE_READ: u32 = 0x0000_0001;
    const FILE_SHARE_WRITE: u32 = 0x0000_0002;
    const OPEN_EXISTING: u32 = 3;
    const IOCTL_STORAGE_QUERY_PROPERTY: u32 = 0x002D_1400;
    const STORAGE_DEVICE_SEEK_PENALTY_PROPERTY: u32 = 7;
    const PROPERTY_STANDARD_QUERY: u32 = 0;

    type Handle = *mut c_void;
    const INVALID_HANDLE_VALUE: Handle = (-1isize) as Handle;

    #[repr(C)]
    struct StoragePropertyQuery {
        property_id: u32,
        query_type: u32,
        additional_parameters: [u8; 1],
    }

    #[repr(C)]
    struct DeviceSeekPenaltyDescriptor {
        version: u32,
        size: u32,
        incurs_seek_penalty: u8,
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn GetDriveTypeW(lp_root_path_name: *const u16) -> u32;
        fn GetVolumeInformationW(
            lp_root_path_name: *const u16,
            lp_volume_name_buffer: *mut u16,
            n_volume_name_size: u32,
            lp_volume_serial_number: *mut u32,
            lp_maximum_component_length: *mut u32,
            lp_file_system_flags: *mut u32,
            lp_file_system_name_buffer: *mut u16,
            n_file_system_name_size: u32,
        ) -> i32;
        fn GetDiskFreeSpaceExW(
            lp_directory_name: *const u16,
            lp_free_bytes_available_to_caller: *mut u64,
            lp_total_number_of_bytes: *mut u64,
            lp_total_number_of_free_bytes: *mut u64,
        ) -> i32;
        fn CreateFileW(
            lp_file_name: *const u16,
            dw_desired_access: u32,
            dw_share_mode: u32,
            lp_security_attributes: *mut c_void,
            dw_creation_disposition: u32,
            dw_flags_and_attributes: u32,
            h_template_file: *mut c_void,
        ) -> Handle;
        fn DeviceIoControl(
            h_device: Handle,
            dw_io_control_code: u32,
            lp_in_buffer: *const c_void,
            n_in_buffer_size: u32,
            lp_out_buffer: *mut c_void,
            n_out_buffer_size: u32,
            lp_bytes_returned: *mut u32,
            lp_overlapped: *mut c_void,
        ) -> i32;
        fn CloseHandle(h_object: Handle) -> i32;
    }

    fn to_wide_null(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    pub fn drive_type(drive_root: &str) -> u32 {
        let wide = to_wide_null(drive_root);
        unsafe { GetDriveTypeW(wide.as_ptr()) }
    }

    pub fn volume_root_is_mounted(drive_root: &str) -> bool {
        let dt = drive_type(drive_root);
        dt != DRIVE_UNKNOWN && dt != DRIVE_NO_ROOT_DIR
    }

    fn query_filesystem_name(drive_root: &str) -> String {
        let wide = to_wide_null(drive_root);
        let mut fs_buf = [0u16; 64];
        let ok = unsafe {
            GetVolumeInformationW(
                wide.as_ptr(),
                std::ptr::null_mut(),
                0,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                fs_buf.as_mut_ptr(),
                fs_buf.len() as u32,
            )
        };
        if ok == 0 {
            return String::new();
        }
        let len = fs_buf.iter().position(|&c| c == 0).unwrap_or(fs_buf.len());
        String::from_utf16_lossy(&fs_buf[..len])
    }

    /// Query `StorageDeviceSeekPenaltyProperty` using `dwDesiredAccess = 0` so non-admin
    /// standard corporate users never encounter `ERROR_ACCESS_DENIED`.
    fn query_seek_penalty(drive_letter: char) -> Option<bool> {
        let dev_path = format!(r"\\.\{}:", drive_letter);
        let wide = to_wide_null(&dev_path);
        let handle = unsafe {
            CreateFileW(
                wide.as_ptr(),
                0,
                FILE_SHARE_READ | FILE_SHARE_WRITE,
                std::ptr::null_mut(),
                OPEN_EXISTING,
                0,
                std::ptr::null_mut(),
            )
        };
        if handle.is_null() || handle == INVALID_HANDLE_VALUE {
            return None;
        }
        let query = StoragePropertyQuery {
            property_id: STORAGE_DEVICE_SEEK_PENALTY_PROPERTY,
            query_type: PROPERTY_STANDARD_QUERY,
            additional_parameters: [0],
        };
        let mut desc = DeviceSeekPenaltyDescriptor {
            version: 0,
            size: 0,
            incurs_seek_penalty: 0,
        };
        let mut bytes_returned: u32 = 0;
        let ok = unsafe {
            DeviceIoControl(
                handle,
                IOCTL_STORAGE_QUERY_PROPERTY,
                (&query as *const StoragePropertyQuery).cast::<c_void>(),
                std::mem::size_of::<StoragePropertyQuery>() as u32,
                (&mut desc as *mut DeviceSeekPenaltyDescriptor).cast::<c_void>(),
                std::mem::size_of::<DeviceSeekPenaltyDescriptor>() as u32,
                &mut bytes_returned,
                std::ptr::null_mut(),
            )
        };
        unsafe {
            CloseHandle(handle);
        }
        if ok != 0 && bytes_returned as usize >= std::mem::size_of::<DeviceSeekPenaltyDescriptor>() {
            Some(desc.incurs_seek_penalty != 0)
        } else {
            None
        }
    }

    pub fn probe_drive_media_uncached(
        drive_letter: char,
        drive_root: &str,
    ) -> Option<CachedDriveMedia> {
        let dt = drive_type(drive_root);
        if dt == DRIVE_UNKNOWN || dt == DRIVE_NO_ROOT_DIR {
            return None;
        }
        let filesystem = query_filesystem_name(drive_root);
        if dt == DRIVE_REMOTE {
            return Some(CachedDriveMedia {
                filesystem,
                media_kind: DriveMediaKind::Network,
                is_dev_drive: false,
                is_hdd: false,
            });
        }
        // Windows 11 Dev Drive is always a fixed local ReFS volume (often VHDX);
        // classify it directly as DevDrive and never misclassify as HDD if VHDX lacks seek-penalty ioctl.
        if dt == DRIVE_FIXED && filesystem.eq_ignore_ascii_case("ReFS") {
            return Some(CachedDriveMedia {
                filesystem,
                media_kind: DriveMediaKind::DevDrive,
                is_dev_drive: true,
                is_hdd: false,
            });
        }
        if dt == DRIVE_FIXED {
            return Some(match query_seek_penalty(drive_letter) {
                Some(true) => CachedDriveMedia {
                    filesystem,
                    media_kind: DriveMediaKind::Hdd,
                    is_dev_drive: false,
                    is_hdd: true,
                },
                Some(false) => CachedDriveMedia {
                    filesystem,
                    media_kind: DriveMediaKind::Ssd,
                    is_dev_drive: false,
                    is_hdd: false,
                },
                None => CachedDriveMedia {
                    filesystem,
                    media_kind: DriveMediaKind::Unknown,
                    is_dev_drive: false,
                    is_hdd: false,
                },
            });
        }
        Some(CachedDriveMedia {
            filesystem,
            media_kind: DriveMediaKind::Unknown,
            is_dev_drive: false,
            is_hdd: false,
        })
    }

    pub fn query_disk_space(path: &Path, drive_root: &str) -> (u64, u64) {
        // Walk up to nearest existing ancestor so mount points & non-existent target folders both work.
        let mut cur: Option<&Path> = Some(path);
        let target_str = loop {
            match cur {
                Some(p) if p.exists() => break p.to_string_lossy().to_string(),
                Some(p) => cur = p.parent(),
                None => break drive_root.to_string(),
            }
        };
        let wide = to_wide_null(&target_str);
        let mut free_avail: u64 = 0;
        let mut total_bytes: u64 = 0;
        let mut total_free: u64 = 0;
        let ok = unsafe {
            GetDiskFreeSpaceExW(
                wide.as_ptr(),
                &mut free_avail,
                &mut total_bytes,
                &mut total_free,
            )
        };
        if ok != 0 {
            (free_avail, total_bytes)
        } else {
            (0, 0)
        }
    }
}

fn drive_media_cache() -> &'static Mutex<HashMap<char, CachedDriveMedia>> {
    static CACHE: OnceLock<Mutex<HashMap<char, CachedDriveMedia>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Returns true if the target path's Windows volume root is currently mounted.
pub fn volume_root_exists(path: &Path) -> bool {
    #[cfg(windows)]
    {
        let raw = path.to_string_lossy();
        let Some((_, root)) = extract_windows_drive_root(&raw) else {
            return path.exists();
        };
        win_storage::volume_root_is_mounted(&root)
    }
    #[cfg(not(windows))]
    {
        let _ = path;
        true
    }
}

fn probe_drive_media_cached(drive_letter: char, drive_root: &str) -> Option<CachedDriveMedia> {
    if let Ok(guard) = drive_media_cache().lock() {
        if let Some(hit) = guard.get(&drive_letter) {
            return Some(hit.clone());
        }
    }

    #[cfg(windows)]
    let probed = win_storage::probe_drive_media_uncached(drive_letter, drive_root);
    #[cfg(not(windows))]
    let probed: Option<CachedDriveMedia> = {
        let _ = (drive_letter, drive_root);
        None
    };

    if let Some(ref info) = probed {
        if let Ok(mut guard) = drive_media_cache().lock() {
            if guard.len() >= MAX_CACHED_DRIVES && !guard.contains_key(&drive_letter) {
                guard.clear();
            }
            guard.insert(drive_letter, info.clone());
        }
    }
    probed
}

/// Fast O(1) cached check returning true when `path` resides on a spinning HDD volume.
pub fn is_path_on_hdd(path: &Path) -> bool {
    #[cfg(windows)]
    {
        let raw = path.to_string_lossy();
        let Some((letter, root)) = extract_windows_drive_root(&raw) else {
            return false;
        };
        probe_drive_media_cached(letter, &root)
            .map(|m| m.is_hdd)
            .unwrap_or(false)
    }
    #[cfg(not(windows))]
    {
        let _ = path;
        false
    }
}

/// Async-safe O(1) cached check returning true when `path` resides on a spinning HDD volume.
/// Checks the in-memory cache synchronously (zero overhead on hit) and only offloads cold-cache
/// Win32 device probes to `spawn_blocking` so Tokio worker threads never block on spun-down drives.
pub async fn is_path_on_hdd_async(path: std::path::PathBuf) -> bool {
    #[cfg(windows)]
    {
        let raw = path.to_string_lossy();
        let Some((letter, root)) = extract_windows_drive_root(&raw) else {
            return false;
        };
        if let Ok(guard) = drive_media_cache().lock() {
            if let Some(hit) = guard.get(&letter) {
                return hit.is_hdd;
            }
        }
        tokio::task::spawn_blocking(move || {
            probe_drive_media_cached(letter, &root)
                .map(|m| m.is_hdd)
                .unwrap_or(false)
        })
        .await
        .unwrap_or(false)
    }
    #[cfg(not(windows))]
    {
        let _ = path;
        false
    }
}

/// Inspect drive media classification (cached) + fresh O(1) free/total bytes,
/// optionally counting depth-1 `.jjdr-trash-*` directories inside `path`.
pub fn inspect_volume_storage_opts(path: &Path, count_trash: bool) -> Option<VolumeStorageInfo> {
    #[cfg(windows)]
    {
        let raw = path.to_string_lossy();
        let (letter, drive_root) = extract_windows_drive_root(&raw)?;
        let media = probe_drive_media_cached(letter, &drive_root)?;
        let (free_bytes, total_bytes) = win_storage::query_disk_space(path, &drive_root);
        let trash_dir_count = if count_trash && path.is_dir() {
            count_top_level_trash_dirs(path)
        } else {
            0
        };
        Some(VolumeStorageInfo {
            drive_root,
            filesystem: media.filesystem,
            media_kind: media.media_kind,
            is_dev_drive: media.is_dev_drive,
            is_hdd: media.is_hdd,
            free_bytes,
            total_bytes,
            trash_dir_count,
        })
    }
    #[cfg(not(windows))]
    {
        let _ = (path, count_trash);
        None
    }
}

/// Inspect drive media classification (cached) + fresh O(1) free/total bytes + depth-1 trash dir count.
pub fn inspect_volume_storage(path: &Path) -> Option<VolumeStorageInfo> {
    inspect_volume_storage_opts(path, true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_windows_drive_roots_and_rejects_unc_or_relative() {
        assert_eq!(
            extract_windows_drive_root(r"v:\wt\myproj"),
            Some(('V', "V:\\".to_string()))
        );
        assert_eq!(
            extract_windows_drive_root(r"\\?\C:\Dev\worktrees"),
            Some(('C', "C:\\".to_string()))
        );
        assert_eq!(
            extract_windows_drive_root("d:/workspace/app"),
            Some(('D', "D:\\".to_string()))
        );
        assert_eq!(extract_windows_drive_root(r"\\server\share\wt"), None);
        assert_eq!(extract_windows_drive_root(r"\\?\UNC\server\share"), None);
        assert_eq!(extract_windows_drive_root("relative/path"), None);
    }

    #[test]
    fn detects_cross_drive_paths_case_insensitively() {
        assert!(is_cross_drive(Path::new(r"D:\repo\app"), Path::new(r"v:\wt\app")));
        assert!(!is_cross_drive(Path::new(r"d:\repo\app"), Path::new(r"D:\wt\app")));
        assert!(!is_cross_drive(Path::new("/tmp/a"), Path::new("/var/b")));
    }

    #[test]
    fn counts_only_top_level_trash_directories() {
        let root = std::env::temp_dir().join(format!(
            "jjdr_storage_probe_trash_{}",
            uuid::Uuid::new_v4()
        ));
        std::fs::create_dir_all(root.join(".app-wt-a.jjdr-trash-111")).unwrap();
        std::fs::create_dir_all(root.join(".app-wt-b.jjdr-trash-222")).unwrap();
        std::fs::create_dir_all(root.join("normal-wt/.nested.jjdr-trash-333")).unwrap();
        std::fs::write(root.join(".file.jjdr-trash-444"), "not a dir").unwrap();

        assert_eq!(count_top_level_trash_dirs(&root), 2);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[cfg(windows)]
    #[test]
    fn probes_temp_dir_volume_storage_in_o1() {
        let tmp = std::env::temp_dir();
        let info = inspect_volume_storage(&tmp).expect("temp_dir volume should be inspectable");
        assert!(info.total_bytes > 0);
        assert!(!info.drive_root.is_empty());
        assert!(!info.filesystem.is_empty());
        assert!(volume_root_exists(&tmp));
    }
}
