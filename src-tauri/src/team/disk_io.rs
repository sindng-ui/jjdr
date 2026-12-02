use std::fs;
use std::path::{Path, PathBuf};

/// Crash-safe atomic JSON write (`<file>.json.tmp` -> `rename`, with fallback write on Windows
/// if a transient file handle blocks rename).
pub fn write_text_atomic_sync(path: &Path, content: &str) {
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let tmp_path = path.with_extension("json.tmp");
    if fs::write(&tmp_path, content).is_ok() {
        if fs::rename(&tmp_path, path).is_err() {
            let _ = fs::write(path, content);
            let _ = fs::remove_file(&tmp_path);
        }
    } else {
        let _ = fs::write(path, content);
    }
}

/// Persist a serialized JSON snapshot without blocking in-memory Mutex holders on disk I/O
/// or Windows Defender realtime scans.
///
/// - In production (`not(test)`): enqueues `(path, json)` onto a single dedicated FIFO writer
///   thread, guaranteeing strict write ordering while keeping Mutex hold times < 50us.
/// - In unit tests (`cfg(test)`): writes synchronously so immediate reload assertions are deterministic.
#[cfg(not(test))]
pub fn schedule_atomic_json_write(path: PathBuf, json: String) {
    use std::sync::mpsc::{self, Sender};
    use std::sync::OnceLock;

    static WRITER_TX: OnceLock<Sender<(PathBuf, String)>> = OnceLock::new();
    let tx = WRITER_TX.get_or_init(|| {
        let (tx, rx) = mpsc::channel::<(PathBuf, String)>();
        let _ = std::thread::Builder::new()
            .name("jjdr-team-persist".to_string())
            .spawn(move || {
                while let Ok((target, body)) = rx.recv() {
                    write_text_atomic_sync(&target, &body);
                }
            });
        tx
    });
    if let Err(err) = tx.send((path, json)) {
        let (target, body) = err.0;
        write_text_atomic_sync(&target, &body);
    }
}

#[cfg(test)]
pub fn schedule_atomic_json_write(path: PathBuf, json: String) {
    write_text_atomic_sync(&path, &json);
}

#[cfg(test)]
mod tests {
    use super::*;
    use uuid::Uuid;

    #[test]
    fn writes_and_overwrites_json_atomically_without_leaving_tmp_files() {
        let dir = std::env::temp_dir().join(format!("jjdr_disk_io_{}", Uuid::new_v4()));
        let target = dir.join("state.json");
        schedule_atomic_json_write(target.clone(), r#"{"v":1}"#.to_string());
        assert_eq!(fs::read_to_string(&target).unwrap(), r#"{"v":1}"#);
        assert!(!target.with_extension("json.tmp").exists());

        schedule_atomic_json_write(target.clone(), r#"{"v":2}"#.to_string());
        assert_eq!(fs::read_to_string(&target).unwrap(), r#"{"v":2}"#);
        let _ = fs::remove_dir_all(&dir);
    }
}
