use std::process::{Output, Stdio};
use std::time::Duration;

use tokio::io::AsyncWriteExt;
use tokio::process::Command;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Summarize a `git` argument slice into a short human-readable subcommand label
/// (skipping leading `-c key=val`, `-C dir`, and `--no-optional-locks` flags)
/// for diagnostic timeout messages.
pub fn summarize_git_subcommand(args: &[&str]) -> String {
    let mut i = 0usize;
    let mut parts: Vec<&str> = Vec::with_capacity(2);
    while i < args.len() && parts.len() < 2 {
        let tok = args[i];
        if tok == "-c" || tok == "-C" || tok == "--git-dir" || tok == "--work-tree" {
            i += 2;
            continue;
        }
        if tok.starts_with('-') {
            i += 1;
            continue;
        }
        parts.push(tok);
        i += 1;
        // Include a 2nd token only when it looks like a git sub-subcommand (e.g. `worktree add`).
        if parts.len() == 1 && i < args.len() {
            let next = args[i];
            if !next.starts_with('-')
                && !next.contains('/')
                && !next.contains('\\')
                && !next.contains(':')
                && matches!(
                    parts[0],
                    "worktree" | "sparse-checkout" | "fsmonitor--daemon" | "submodule" | "remote"
                )
            {
                parts.push(next);
            }
            break;
        }
    }
    if parts.is_empty() {
        "git".to_string()
    } else {
        format!("git {}", parts.join(" "))
    }
}

/// Format a diagnostic timeout error string that always preserves `"timed out"` and `"({secs}s)"`
/// so existing classifiers (e.g. `should_try_sha_fallback`) and UI parsers continue working.
pub fn format_command_timeout_error(label: &str, timeout: Duration) -> String {
    let secs = timeout.as_secs();
    format!(
        "{} timed out ({}s) — process tree terminated. (대형 레포 체크아웃·HDD I/O·백신/DRM 스캔 또는 .git/index.lock 경합을 확인해 주세요)",
        label, secs
    )
}

#[cfg(windows)]
mod win_job {
    use std::ffi::c_void;

    type Handle = *mut c_void;
    type Bool = i32;

    const JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS: u32 = 9;
    const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE: u32 = 0x0000_2000;
    const PROCESS_TERMINATE: u32 = 0x0001;
    const PROCESS_SET_QUOTA: u32 = 0x0100;

    #[repr(C)]
    #[derive(Default)]
    struct JobObjectBasicLimitInformation {
        per_process_user_time_limit: i64,
        per_job_user_time_limit: i64,
        limit_flags: u32,
        minimum_working_set_size: usize,
        maximum_working_set_size: usize,
        active_process_limit: u32,
        affinity: usize,
        priority_class: u32,
        scheduling_class: u32,
    }

    #[repr(C)]
    #[derive(Default)]
    struct IoCounters {
        read_operation_count: u64,
        write_operation_count: u64,
        other_operation_count: u64,
        read_transfer_count: u64,
        write_transfer_count: u64,
        other_transfer_count: u64,
    }

    #[repr(C)]
    #[derive(Default)]
    struct JobObjectExtendedLimitInformation {
        basic_limit_information: JobObjectBasicLimitInformation,
        io_info: IoCounters,
        process_memory_limit: usize,
        job_memory_limit: usize,
        peak_process_memory_used: usize,
        peak_job_memory_used: usize,
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn CreateJobObjectW(lp_job_attributes: *const c_void, lp_name: *const u16) -> Handle;
        fn SetInformationJobObject(
            h_job: Handle,
            job_object_information_class: u32,
            lp_job_object_information: *const c_void,
            cb_job_object_information_length: u32,
        ) -> Bool;
        fn OpenProcess(
            dw_desired_access: u32,
            b_inherit_handle: Bool,
            dw_process_id: u32,
        ) -> Handle;
        fn AssignProcessToJobObject(h_job: Handle, h_process: Handle) -> Bool;
        fn CloseHandle(h_object: Handle) -> Bool;
    }

    /// RAII Windows Job Object configured with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`.
    /// Dropping this guard synchronously terminates the child and every descendant process
    /// (e.g. `git-lfs`, smudge filters, credential helpers, shell children).
    pub struct ProcessTreeJob {
        handle: Handle,
    }

    // Win32 HANDLE values are process-wide kernel handles safe to transfer across threads.
    unsafe impl Send for ProcessTreeJob {}
    unsafe impl Sync for ProcessTreeJob {}

    impl ProcessTreeJob {
        pub fn attach_pid(pid: u32) -> Option<Self> {
            unsafe {
                let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
                if job.is_null() {
                    return None;
                }
                let mut info = JobObjectExtendedLimitInformation::default();
                info.basic_limit_information.limit_flags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
                let ok = SetInformationJobObject(
                    job,
                    JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS,
                    (&info as *const JobObjectExtendedLimitInformation).cast::<c_void>(),
                    std::mem::size_of::<JobObjectExtendedLimitInformation>() as u32,
                );
                if ok == 0 {
                    CloseHandle(job);
                    return None;
                }
                let proc_handle = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, pid);
                if proc_handle.is_null() {
                    CloseHandle(job);
                    return None;
                }
                let assigned = AssignProcessToJobObject(job, proc_handle);
                CloseHandle(proc_handle);
                if assigned == 0 {
                    CloseHandle(job);
                    return None;
                }
                Some(Self { handle: job })
            }
        }
    }

    impl Drop for ProcessTreeJob {
        fn drop(&mut self) {
            if !self.handle.is_null() {
                unsafe {
                    CloseHandle(self.handle);
                }
                self.handle = std::ptr::null_mut();
            }
        }
    }
}

#[cfg(windows)]
async fn fallback_taskkill_tree(pid: u32) {
    let pid_str = pid.to_string();
    let mut cmd = Command::new("taskkill");
    cmd.args(["/F", "/T", "/PID", &pid_str])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .creation_flags(CREATE_NO_WINDOW);
    let _ = tokio::time::timeout(Duration::from_secs(5), cmd.status()).await;
}

/// Spawn `cmd` with piped stdout/stderr, bind it to a Windows Job Object (when available) so
/// timeout or task cancellation terminates the entire descendant process tree, and wait up to
/// `timeout`. Falls back to `taskkill /F /T /PID` on Windows if Job Object attachment fails.
pub async fn run_command_with_tree_timeout(
    cmd: &mut Command,
    timeout: Duration,
    label: &str,
) -> Result<Output, String> {
    cmd.stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    let child = cmd
        .spawn()
        .map_err(|e| format!("Failed to spawn {}: {}", label, e))?;

    #[cfg(windows)]
    let pid = child.id();
    #[cfg(windows)]
    let job = pid.and_then(win_job::ProcessTreeJob::attach_pid);

    match tokio::time::timeout(timeout, child.wait_with_output()).await {
        Ok(Ok(output)) => {
            #[cfg(windows)]
            drop(job);
            Ok(output)
        }
        Ok(Err(e)) => {
            #[cfg(windows)]
            drop(job);
            Err(format!("Failed waiting for {}: {}", label, e))
        }
        Err(_) => {
            #[cfg(windows)]
            {
                let had_job = job.is_some();
                drop(job);
                if !had_job {
                    if let Some(p) = pid {
                        fallback_taskkill_tree(p).await;
                    }
                }
            }
            Err(format_command_timeout_error(label, timeout))
        }
    }
}

/// Spawn `cmd` with piped stdin/stdout/stderr, bind it to a Windows Job Object (when available),
/// write `stdin_bytes` and close stdin, and wait up to `timeout` for completion.
/// Dropping the Job Object on timeout/cancellation terminates the entire descendant process tree.
pub async fn run_command_with_stdin_and_tree_timeout(
    cmd: &mut Command,
    stdin_bytes: &[u8],
    timeout: Duration,
    label: &str,
) -> Result<Output, String> {
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to spawn {}: {}", label, e))?;

    #[cfg(windows)]
    let pid = child.id();
    #[cfg(windows)]
    let job = pid.and_then(win_job::ProcessTreeJob::attach_pid);

    let fut = async {
        if let Some(mut stdin) = child.stdin.take() {
            stdin
                .write_all(stdin_bytes)
                .await
                .map_err(|e| format!("Failed to write stdin for {}: {}", label, e))?;
            let _ = stdin.shutdown().await;
            drop(stdin);
        }
        child
            .wait_with_output()
            .await
            .map_err(|e| format!("Failed waiting for {}: {}", label, e))
    };

    match tokio::time::timeout(timeout, fut).await {
        Ok(res) => {
            #[cfg(windows)]
            drop(job);
            res
        }
        Err(_) => {
            #[cfg(windows)]
            {
                let had_job = job.is_some();
                drop(job);
                if !had_job {
                    if let Some(p) = pid {
                        fallback_taskkill_tree(p).await;
                    }
                }
            }
            Err(format_command_timeout_error(label, timeout))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn summarizes_git_subcommand_skipping_config_flags() {
        assert_eq!(
            summarize_git_subcommand(&[
                "-c",
                "gc.auto=0",
                "-c",
                "checkout.workers=1",
                "worktree",
                "add",
                "K:/wt",
                "feat/x"
            ]),
            "git worktree add"
        );
        assert_eq!(
            summarize_git_subcommand(&["--no-optional-locks", "status", "--porcelain"]),
            "git status"
        );
        assert_eq!(
            summarize_git_subcommand(&["-c", "gc.auto=0", "fetch", "--no-tags", "origin"]),
            "git fetch"
        );
        assert_eq!(
            summarize_git_subcommand(&["show-ref", "--verify", "--quiet", "refs/heads/main"]),
            "git show-ref"
        );
    }

    #[test]
    fn timeout_error_preserves_classifiers_and_seconds() {
        let msg = format_command_timeout_error("git worktree add", Duration::from_secs(120));
        assert!(msg.contains("timed out"));
        assert!(msg.contains("(120s)"));
        assert!(msg.contains("git worktree add"));
    }

    #[tokio::test]
    async fn terminates_timed_out_child_process_tree() {
        #[cfg(windows)]
        let mut cmd = {
            let mut c = Command::new("cmd");
            // Wait ~14s using localhost ping so we deterministically hit the 150ms timeout
            // without flaking under heavy parallel `cargo test` CPU load.
            c.args(["/C", "ping -n 15 127.0.0.1 >nul"])
                .stdin(Stdio::null())
                .creation_flags(CREATE_NO_WINDOW);
            c
        };
        #[cfg(not(windows))]
        let mut cmd = {
            let mut c = Command::new("sh");
            c.args(["-c", "sleep 14"]).stdin(Stdio::null());
            c
        };

        let start = std::time::Instant::now();
        let err = run_command_with_tree_timeout(
            &mut cmd,
            Duration::from_millis(150),
            "test sleep",
        )
        .await
        .expect_err("command must time out");
        assert!(err.contains("timed out"));
        assert!(start.elapsed() < Duration::from_secs(10));
    }

    #[tokio::test]
    async fn pipes_stdin_with_tree_timeout_and_closes_eof_cleanly() {
        #[cfg(windows)]
        let mut cmd = {
            let mut c = Command::new("cmd");
            c.args(["/C", "findstr .*"])
                .creation_flags(CREATE_NO_WINDOW);
            c
        };
        #[cfg(not(windows))]
        let mut cmd = Command::new("cat");

        let out = run_command_with_stdin_and_tree_timeout(
            &mut cmd,
            b"hello-sparse\n",
            Duration::from_secs(5),
            "test stdin pipe",
        )
        .await
        .expect("stdin pipe command must succeed");
        assert!(out.status.success());
        assert!(String::from_utf8_lossy(&out.stdout).contains("hello-sparse"));
    }
}
