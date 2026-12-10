# Backend Core Map (`src-tauri/src/`)

> [← 전체 지도 (`APP_MAP.md`)](../../APP_MAP.md) · 관련 맵: [Gemini Bridge](backend_gemini.md) · [Symbols Engine](backend_symbols.md) · [Team Auto-Review](backend_team.md) · [Frontend Core](frontend_core.md)

앱 진입점, `herdr-core` 프로토콜/이벤트 허브, Git Worktree, 영속 스토어/파일 인덱스/오버레이/창 경계, 앱 업데이트, 핵심 IPC 커맨드를 정의합니다.

---

## 1. Entry & App Bootstrap

| 파일 | 역할 | 주요 인터페이스 / Export |
| :--- | :--- | :--- |
| `src-tauri/src/main.rs` | 데스크톱 엔트리 포인트 | `jjdr_lib::run()` |
| `src-tauri/src/lib.rs` | Tauri v2 앱 초기화, 듀얼 파이프(`herdr` 제어용 + `stream_herdr` 터미널 스트림 전용), 시스템 트레이(`jjdr-tray`), 메인 윈도우 `WM_GETMINMAXINFO` Work-Area 클램프 + Win32 모니터 OFF(`GUID_CONSOLE_DISPLAY_STATE`)/세션 잠금(`WTS_SESSION_LOCK`) 절전 연동·`window_mode_lock`·`main_vis_cache`·직렬화 오버레이 숨김(`hide_overlay_serialized`), Exit Disconnect | `AppState`, `run()` |

---

## 2. `herdr-core` Bridge (`src-tauri/src/herdr/`)

| 파일 | 역할 | 주요 인터페이스 / Export |
| :--- | :--- | :--- |
| `src-tauri/src/herdr/types.rs` | `herdr-core` OpenRPC 1.3.2 도메인 타입 | `Terminal`, `Status`, `HelloResult`, `SubscribeResult`, `AttachResult`, `StateBatchPayload`, `HerdrHealth` |
| `src-tauri/src/herdr/naming.rs` | `herdr-core` 세션 이름 정규화(영문 시작/허용 문자 보정) 및 `-32602`/중복 이름 오류 판별 | `sanitize_herdr_name`, `is_recoverable_name_error` |
| `src-tauri/src/herdr/protocol.rs` | 바이너리 Framed 코덱, 1-Pass 벌크 슬라이스 ANSI 제거(`strip_ansi`), 제로-중복할당 최신 AI CLI TUI 크롬 필터링 스마트 프리뷰 추출(`extract_smart_preview_lines` / 단일 ANSI 제거 재사용 `extract_smart_preview_lines_from_clean`) | `Frame`, `FrameKind`, `read_frame`, `write_frame`, `strip_ansi`, `extract_smart_preview_lines`, `extract_smart_preview_lines_from_clean` |
| `src-tauri/src/herdr/client.rs` | `hc connect` 브리지(`connect` / 데몬 검증 생략 고속 `connect_fast`), JSON-RPC 호출, 제어 프레임(`Credit`/RPC) 우선순위 Writer 루프(`biased` select), 다중 채널 라우터, 원자적 `register_channel` + `closed_channels` 기반 `early_frames` 버퍼 | `HerdrClient::{ensure_daemon, connect, connect_fast, call, send_frame, register_channel, disconnect}` |
| `src-tauri/src/herdr/codex_screen.rs` | OpenAI Codex CLI 전용 Layer-2 화면 파서(승인/질문 오버레이 감지, 단일 ANSI 제거 재사용 `analyze_codex_screen_clean`, 락 밖 분석 `apply_analysis`, `suppress_until_ms` 상한 프루닝·`retain_addresses` + 단위 테스트) | `is_codex_terminal`, `analyze_codex_screen`, `analyze_codex_screen_clean`, `CodexScreenAnalysis`, `CodexScreenState` |
| `src-tauri/src/herdr/preview.rs` | 긴급/일반 2-큐 우선순위(`biased; select!`) + 인라인 슬립 없는 비동기 쿨다운 재예약 + 대기 큐 중복 주소 억제(`mark_preview_dequeued`), `PREVIEW_READ_LINES=120` 캡·`should_skip_unchanged_screen` FNV-1a 64-bit 해시 스킵·상한 초과 절반 Eviction + 단일 `strip_ansi` 후 락 밖 Gemini/Codex 화면 폴백 연동 | `PREVIEW_READ_LINES`, `should_skip_unchanged_screen`, `spawn_preview_worker`, `extract_preview_lines`, `fnv1a_64` |
| `src-tauri/src/herdr/attach_mgr.rs` | 방식 C+ `AttachManager` 채널 상태(5개 맵·백프레셔 크레딧·`cleanup_channel_maps` 양방향 해제·`detach` 동기 close/unregister로 채널 ID 재사용 레이스 차단·지연 파이프 연결 + 단위 테스트) | `AttachManager::{new, ensure_stream_connected, detach, detach_all, detach_all_background, cleanup_channel_maps, acknowledge_bytes, address_for_channel}` |
| `src-tauri/src/herdr/auto_approve.rs` | 백그라운드 자동승인 + Codex 보안 필터(Daybreak) 자동 계속 진행 엔진(`%APPDATA%/jjdr/auto_approve.json` 로컬 영속화·부팅 복원, **대상 범위 `AutoApproveScope`(`auto_review_only` 기본값 / `all`)**, `permission`/`approval`/`confirm` 및 `codex_daybreak` 분리 필터, 단조 증가 `revision` 가드, 스탬프 중복 차단 + Daybreak 세션당 최대 2회 제한/6초 쿨다운 + 최대 200건 상한 + `SystemSleepGuard` 연동) | `AutoApproveScope`, `AutoApproveState`, `AutoApproveStatus`, `AutoApproveAction`, `AutoApproveTarget`, `AutoApproveDueBatch`, `PersistedAutoApprove`, `AUTO_APPROVE_STATUS_EVENT`, `load_persisted_auto_approve_config`, `save_persisted_auto_approve_config`, `is_auto_review_terminal`, `is_terminal_permission_approval_pending`, `is_terminal_permission_approval_pending_for_scope`, `is_terminal_codex_daybreak_blocked`, `build_approval_stamp` |
| `src-tauri/src/herdr/auto_approve_tests.rs` | `auto_approve.rs` 분리 단위 테스트 (`AutoApproveScope` 기본값 `auto_review_only`/전환/영속화 호환, 쿨다운/재시도/상한, Codex Daybreak 2회 캡) | `mod tests` |
| `src-tauri/src/herdr/sleep_guard.rs` | 자동승인 ON 시 Windows `PowerCreateRequest`/`PowerSetRequest(SystemRequired \| ExecutionRequired)` 우선 적용 + `SetThreadExecutionState(ES_CONTINUOUS \| ES_SYSTEM_REQUIRED)` 폴백 전용 OS 스레드 절전 방지 가드(Modern Standby S0ix 대응, 모니터는 정상 꺼짐, 실제 OS 적용 결과 반영 + 단위 테스트) | `SystemSleepGuard` |
| `src-tauri/src/herdr/smart_approve.rs` | 터미널 승인 프롬프트 화면(`terminal.read` 32줄, 800ms) 파싱 후 `terminal.keys`(3초 타임아웃) + 60ms 분리 `enter`로 확실히 `Yes`/`Allow`를 선택하는 스마트 승인 엔진(Gemini 보안 경고 포함 공용 + 단위 테스트) | `resolve_approve_keys`, `execute_smart_approve`, `strip_ansi` |
| `src-tauri/src/herdr/state_gc.rs` | 순수 GC/절전/프리뷰 해시 엔진(`PREVIEW_READ_LINES=120`, `FINISHED_TERMINAL_RETENTION_MS=5m`, `FG 8s`/`BG 30s` 폴백 제어 `BgWakeController` + `BG_WAKE_MIN_COOLDOWN_MS=3s` 포커스 복귀 쿨다운 `should_sync_on_bg_wake`, `evict_expired_finished_in_maps`(Gemini+Codex 동시 GC), `fnv1a_64`, `should_skip_unchanged_screen` + 단위 테스트) | `PREVIEW_READ_LINES`, `FINISHED_TERMINAL_RETENTION_MS`, `FG_SYNC_INTERVAL_SECS`, `BG_SYNC_INTERVAL_SECS`, `BG_WAKE_MIN_COOLDOWN_MS`, `should_sync_on_bg_wake`, `BgWakeController`, `evict_expired_finished_in_maps`, `should_skip_unchanged_screen`, `fnv1a_64` |
| `src-tauri/src/herdr/supervisor.rs` | `events.rs`에서 분리된 백그라운드 연결·커서 기반 `events.subscribe` 스트림 루프·30ms 코얼레싱 발행기(`flush_state_batch`)·**독립 비동기 `auto_approve` 워커(`Semaphore(4)` 병렬 실행·미연결 가드)**·경량 `is_bg_power_save_enabled()` 적응형 FG/BG 주기 동기화 supervisor | `spawn_herdr_supervisor` |
| `src-tauri/src/herdr/events.rs` | `TerminalStateHub` 상태 저장소: `sync_terminals_now`(루프 외부 단일 Read 락·`Value::take` 제로클론·정적 idle Gemini/Codex 백오프·5분 종료 터미널 + `CodexScreenState`/`force_recheck_previews` 동시 정리), `"removed"`/`apply_full_snapshot` 전체 보조 맵 정리, `notify_codex_user_input`(Codex 전용 가드 + `blocked` 즉시 해제), 락 밖 사전 분석 `apply_gemini_screen_fallback_clean`/`apply_codex_screen_fallback_clean`, 주소별 중복 억제 `schedule_delayed_preview` | `TerminalStateHub::{new, set_main_in_background, is_main_in_background, set_auto_approve_enabled, set_auto_approve_scope, release_auto_approve_on_exit, auto_approve_status, is_auto_approve_enabled, has_pending_auto_approve_candidates, mark_preview_force_recheck, take_preview_force_recheck, request_reconnect, subscribe_reconnect_seq, start_preview_worker, sync_terminals_now, request_preview, request_preview_urgent, schedule_delayed_preview, mark_preview_dequeued, get_terminal_and_preview, apply_gemini_event, notify_gemini_user_acked, notify_gemini_user_prompt_submitted, gemini_session_diagnostics, apply_gemini_screen_fallback_clean, apply_codex_screen_fallback_clean, notify_codex_user_input}`, `spawn_herdr_supervisor`, `now_ms`, Tauri events: `jjdr:state-batch`, `jjdr:doc-changed`, `jjdr:auto-approve-status` |

---

## 3. Git & Worktree (`src-tauri/src/git/`)

| 파일 | 역할 | 주요 인터페이스 / Export |
| :--- | :--- | :--- |
| `src-tauri/src/git/inspect.rs` | Git 저장소 검사·로컬 브랜치 목록·`dirty_count > 0` 시에만 `diff --numstat HEAD` 실행·스트리밍 256KB 캡 UTF-8 안전 Diff 조회 유틸 | `WorktreeInfo`, `DiffDetail`, `RepoInspectInfo`, `build_git_command`, `run_git`, `normalize_path`, `validate_git_repo`, `detect_current_branch`, `detect_default_branch`, `list_local_branches`, `inspect_git_repo`, `inspect_worktree_changes`, `get_worktree_diff` |
| `src-tauri/src/git/worktree.rs` | `Semaphore(4)` 동시성 제한 병렬 Git worktree 조회·경량 경로 전용 조회(`list_worktree_paths_only`), Merge Overlap Radar, 일반 Worktree 생성, Windows O(1) Rename-then-Prune + 백그라운드 폴더 삭제(`remove_dir_in_background`, `rd /s /q` fallback) + 지수 백오프 재시도 삭제, 로컬 브랜치 개명 (`pr_worktree.rs` 심볼 re-export) | `parse_worktree_porcelain`, `list_worktree_paths_only`, `list_worktrees_with_status`, `compute_merge_overlaps`, `create_worktree`, `build_trash_dir_path`, `remove_worktree`, `rename_worktree_branch` |
| `src-tauri/src/git/pr_worktree.rs` | `worktree.rs`에서 분리된 Ephemeral Detached PR 리뷰 전용 Worktree 모듈 (+ 단위 테스트): **레포별 `repo_fetch_lock` 직렬화**로 동시 PR 리뷰 간 `.git/FETCH_HEAD`·`index.lock` 경합 제거, 명시적 `head_sha` 직접 체크아웃(`cat-file -e` 검증, `FETCH_HEAD` 폴백), Windows 잔여 폴더 충돌 회피(`resolve_non_colliding_worktree_dir`) | `build_auto_review_worktree_dir`, `is_auto_review_worktree_dir`, `resolve_non_colliding_worktree_dir`, `create_detached_pr_worktree` |
| `src-tauri/src/git/bootstrap.rs` | Worktree 생성 후 `.env` 등 파일 복사 및 초기 명령 실행 | `BootstrapConfig`, `BootstrapResult`, `run_bootstrap` |

---

## 4. Persistence, File Index & Window Store (`src-tauri/src/store/`)

> `src-tauri/src/store/team_settings.rs`는 [Backend Team Map](backend_team.md) 참조.

| 파일 | 역할 | 주요 인터페이스 / Export |
| :--- | :--- | :--- |
| `src-tauri/src/store/file_index.rs` | 포커스된 프로젝트만 백그라운드 캐시하는 LRU(최대 6개) Shared Base(정렬 슬라이스 이진탐색으로 `HashSet` 중복 제거) + Worktree Delta(최대 8개 상한 + 삭제 시 `evict_project`/`evict_worktree`) 파일 인덱스 저장소 (`spawn_blocking` 검색/델타 오프로드) | `FileIndexStore::{new, warm_background, search, evict_project, evict_worktree}`, `WorktreeDelta`, `compute_worktree_delta` |
| `src-tauri/src/store/file_matcher.rs` | `git ls-files` 고속 스캔 및 네이티브 Rust Fuzzy + Glob(`*.cpp`, `src/**/*.ts`) + Regex(`/pat/`, `use_regex`) 제로-할당 파일 검색·`select_nth_unstable_by` Top-K 점수화 엔진 | `scan_directory_files`, `score_and_collect`, `fuzzy_score_path`, `MatchCollection`, `FileSearchResult`, `FileMatchItem` |
| `src-tauri/src/store/overlay.rs` | Living Pill 백그라운드 다이나믹 아일랜드 HUD 페이로드(`mode: pill/alert/expanded`, `low_power_animations`, `OVERLAY_IDLE_DESTROY_SECS=300`, `OverlayAppliedState`, `needs_overlay_window_reconfigure`, `overlay_dimensions_for_mode`)·위치 정규화·Work Area 좌표 계산·Z-order 가려짐 판별 | `BgOverlayPayload`, `OverlayAppliedState`, `OVERLAY_IDLE_DESTROY_SECS`, `needs_overlay_window_reconfigure`, `PillSmartChip`, `PillMiniSession`, `PillMiniReview`, `OverlayActionSentEvent`, `OverlayOpenCardEvent`, `ScreenRect`, `overlay_dimensions_for_mode`, `compute_overlay_position`, `is_window_obscured_by_occluders` |
| `src-tauri/src/store/window_bounds.rs` | Windows 프레임리스 최대화(`WM_GETMINMAXINFO`) Work-Area 클램핑(작업표시줄 없는 모니터 `rcWork == rcMonitor` 시 1px 축소로 DWM Exclusive Fullscreen 승격 트랩 차단) 및 경계 초과 판별 순수 기하 모듈 (+ 단위 테스트) | `MaxBounds`, `clamp_max_rect_to_work_area`, `rect_overflows_work_area`, `rect_needs_maximized_clamp` |
| `src-tauri/src/store/projects.rs` | `herdr-core` `doc.get/set` + 로컬 `%APPDATA%/jjdr` 비동기 이중 저장, 프로젝트 순서·`root_card_mode`·오버레이·`prompt_presets`·`shell_favorites`·`symbol_index_enabled`·성능 설정(`terminal_scrollback_lines` 기본 `20,000` `[5k..50k]`, `terminal_attach_history_lines` 기본 `10,000` `[2k..20k]`, `bg_power_save_enabled`, `low_power_animations`, `normalize_settings_performance`)·Worktree 메타/순서·Skip 버전·`team` 영속화 | `DEFAULT_TERMINAL_SCROLLBACK_LINES`, `DEFAULT_TERMINAL_ATTACH_HISTORY_LINES`, `normalize_settings_performance`, `ProjectConfig`, `PromptPreset`, `ShellFavoritePath`, `WorktreeCardMeta`, `PersistedUiState`, `AppSettings`, `PersistenceStore::{load_bundle, local_dir, get_settings, invalidate_doc_version, clear_doc_versions, upsert_project, delete_project, reorder_projects, save_ui_state, update_worktree_meta, save_settings}`, `apply_project_order` |

---

## 5. Auto-Updater (`src-tauri/src/update/`)

| 파일 | 역할 | 주요 인터페이스 / Export |
| :--- | :--- | :--- |
| `src-tauri/src/update/semver.rs` | SemVer 2.0.0 버전 정규화(`v` 접두사 제거)·파싱·대소 비교 순수 엔진 | `ParsedVersion`, `PrereleaseId`, `normalize_version`, `parse_version`, `is_newer_version` |
| `src-tauri/src/update/github.rs` | 무제한 3단 GitHub Releases 최신 버전 조회(1순위 CDN `latest.json` → 2순위 웹 리다이렉트 폴백 → 3순위 `api.github.com`, `native-tls`+`system-proxy`+Windows PAC 폴백+403 원인 구분), Windows 인스톨러(`.exe`/`.msi`) 선별, 환경변수 오버라이드 | `UpdateCheckResult`, `select_windows_installer_asset`, `check_latest_release`, `check_release_from_url`, `build_check_result` |
| `src-tauri/src/update/web_fallback.rs` | `api.github.com` 60req/hr 제한을 우회하는 GitHub 웹 리다이렉트(`/releases/latest` + `/releases/expanded_assets/<tag>`) 기반 무제한 릴리즈 조회·에셋 파서 | `check_release_via_web_redirect`, `extract_tag_from_release_page`, `extract_assets_from_expanded_html` |
| `src-tauri/src/update/installer.rs` | URL 스킴 검증, 파일명 sanitize, 스로틀 진행률 스트리밍 다운로드(Windows PAC/WinINet 폴백 포함)·NSIS `/P /R` 패시브 무클릭 업그레이드 및 자동 재실행, `JJDR_UPDATE_DRY_RUN` 테스트 모드 | `UpdateProgressEvent`, `DownloadOutcome`, `is_allowed_download_url`, `sanitize_asset_filename`, `download_asset_to_dir`, `launch_installer` |
| `src-tauri/src/update/win_http.rs` | `reqwest` 에러 근본 원인 체인 포맷 및 Windows 사내 PAC·NTLM 프록시/루트 CA 자동 대응 `.NET HttpClient` 폴백(텍스트 조회 + 스트리밍 진행률 다운로드) | `WinHttpTextResponse`, `format_reqwest_error`, `fetch_text_via_windows_proxy`, `download_file_via_windows_proxy`, `parse_progress_tokens` |

---

## 6. Core IPC Commands (`src-tauri/src/commands/`)

> 도메인 전용 커맨드는 [Gemini Bridge](backend_gemini.md), [Symbols Engine](backend_symbols.md), [Team Auto-Review](backend_team.md) 참조.

| 파일 | 역할 | 주요 인터페이스 / Export |
| :--- | :--- | :--- |
| `src-tauri/src/commands/update.rs` | 앱 버전 조회, GitHub 업데이트 확인, 인앱 스트리밍 다운로드·실행(`jjdr:update-progress` 발행, AI 세션 무손실 종료) 및 안전 외부 URL 열기 커맨드 | `get_app_version`, `check_for_update`, `download_and_install_update`, `open_external_url` |
| `src-tauri/src/commands/overlay.rs` | 비동기 네이티브 Tauri v2 투명 항상 위 Living Pill 오버레이 창(`bg-overlay`): 전체 조작 `bg_overlay_op_lock` 직렬화(`hide_overlay_serialized` 포함)·rect 교차 선검사 + 500ms TTL 가시성 캐시·모든 숨김 경로 5분 유휴 WebView2 자동 파괴(`schedule_overlay_idle_destroy`)·`collapse_only` 무깜빡임 `pill` 축소·직접 답장(`overlay_quick_reply`)·세션 숨김 | `show_bg_overlay`, `hide_bg_overlay`, `hide_overlay_serialized`, `dismiss_bg_overlay`, `schedule_overlay_idle_destroy`, `get_bg_overlay_payload`, `focus_main_from_overlay`, `is_main_visible_on_screen`, `set_overlay_interactive_focus`, `resize_overlay_window`, `overlay_quick_reply`, `dismiss_living_pill_session` |
| `src-tauri/src/commands/window_bounds.rs` | Windows 프레임리스 메인 창 `WM_GETMINMAXINFO` 서브클래스 가드 + `GUID_CONSOLE_DISPLAY_STATE`(모니터 OFF/ON)·`WTS_SESSION_LOCK/UNLOCK` 감지·원자적 `SetWindowPos`(`set_window_bounds_atomic`)·Work-Area 안전 최대화(`toggle_maximize_safe`)·마우스 캡처 해제 | `install_main_window_guards`, `uninstall_main_window_guards`, `report_main_window_focused`, `is_display_off_or_locked`, `set_window_bounds_atomic`, `release_stuck_mouse_capture`, `is_primary_mouse_button_down`, `clamp_maximized_bounds_if_overflowing`, `toggle_maximize_safe` |
| `src-tauri/src/commands/files.rs` | 프로젝트 파일 백그라운드 캐시 워밍·Fuzzy/Glob/Regex 검색·2MB 스트리밍 캡 & 바이너리 감지 텍스트 읽기(`looks_binary`)·**MD 로컬 상대 경로 이미지 안전 Data URL 변환(`read_local_image_data_url`, 8MB 제한)**·비동기(`spawn_blocking`) 기본 앱/VS Code(`-g path:line` 줄번호 이동) 실행 | `warm_project_file_index`, `search_project_files`, `read_text_file`, `read_local_image_data_url`, `open_with_default_app`, `open_in_vscode`, `TextFileContent`, `looks_binary` |
| `src-tauri/src/commands/workspace_search.rs` | `Ctrl+Shift+F` 워크스페이스 검색 2.0 커맨드 (`rg` 우선 + `git grep` + 4스레드 병렬 폴백, Glob/Git Diff/`code_only` 필터, 컨텍스트 ±8줄 읽기, Git Diff 거터, Dirty 파일 목록) | `search_workspace_text`, `read_file_context_lines`, `get_file_diff_gutter`, `list_dirty_worktree_files`, `WorkspaceTextMatch`, `WorkspaceTextSearchResult` |
| `src-tauri/src/commands/workspace_search_engine.rs` | `workspace_search.rs` 분리 검색 엔진(`rg` 자동 감지, 4스레드 병렬 Rust 스캐너, Glob/주석 필터, `read_file_context_lines_blocking`, `compute_file_diff_gutter_blocking`) | `has_ripgrep`, `run_ripgrep_search`, `run_parallel_rust_search`, `collect_git_diff_files`, `read_file_context_lines_blocking`, `compute_file_diff_gutter_blocking` |
| `src-tauri/src/commands/system.rs` | 시스템/상태/템플릿/트레이, 안전 프레임리스 윈도우 제어(`toggle_maximize_safe`·`window_set_always_on_top`·`window_get_logical_size`·멀티모니터 안전 클램핑/스마트 도킹/최대화 복원 `window_toggle_companion_size`), UI 줌(`set_ui_zoom`), 런타임 성능 통계(`get_runtime_perf_stats`) 및 비동기 탐색기 열기 커맨드 | `WindowBoundsSnapshot`, `RuntimePerfStats`, `get_initial_state`, `get_herdr_health`, `reconnect_herdr`, `save_ui_state`, `save_settings`, `get_runtime_perf_stats`, `window_minimize`, `window_toggle_maximize`, `window_close`, `window_start_dragging`, `window_set_always_on_top`, `window_get_logical_size`, `window_toggle_companion_size`, `set_ui_zoom`, `open_in_explorer` |
| `src-tauri/src/commands/projects.rs` | 레포 자동 분석 및 프로젝트 CRUD(추가/수정/삭제 시 `file_index`/`symbol_index` Evict 및 `invalidate_project_remotes_cache` 호출)·순서 변경 커맨드 | `inspect_git_repo`, `list_projects`, `upsert_project`, `delete_project`, `reorder_projects` |
| `src-tauri/src/commands/worktrees.rs` | Worktree 조회/생성+AI기동(Gemini 세션 `jjdr.gemini_tag` + `JJDR_GEMINI_ADDR` 자동 주입)/완전 비동기 백그라운드 삭제(`tokio::spawn` + 병렬 세션 종료 + `file_index`/`symbol_index` Evict + `jjdr:worktree-teardown-result` 완료 이벤트)/브랜치 개명/Diff 커맨드 | `list_all_worktrees`, `list_project_worktrees`, `create_worktree_and_launch`, `teardown_worktree`, `WorktreeTeardownResultEvent`, `rename_worktree_branch`, `fetch_worktree_diff` |
| `src-tauri/src/commands/attach.rs` | 방식 C+ `AttachManager`(전용 `stream_herdr` 지연 연결·`reset_stream` 강제 파이프 재연결+SIGWINCH 리사이즈 너지·`cleanup_channel_maps` 맵 해제·설정 연동 `DEFAULT_TERMINAL_ATTACH_HISTORY_LINES=10000`·초기 버스트 `256KB`·Tauri 바이너리 `Channel`·`Frame::credit` 백프레셔 `ack_terminal_bytes`·실질 프롬프트 Enter 감지) | `AttachManager::{cleanup_channel_maps}`, `ATTACH_HISTORY_LINES`, `attach_terminal`, `ack_terminal_bytes`, `detach_terminal`, `write_terminal_input`, `resize_terminal`, `focus_terminal` |
| `src-tauri/src/commands/terminals.rs` | 세션 실행/제어(`standalone` 독립 Shell 라벨 주입) + 자동승인/범위/Codex Daybreak 자동 계속 상태·토글(`get_auto_approve_status`/`set_auto_approve_mode`/`set_auto_approve_scope`/`set_codex_daybreak_auto_continue`) + 안전 이름 정규화/재시도(`call_terminal_run_safe`) + 자율성(YOLO) 플래그 정규화(`normalize_agent_argv`, Auto-Review 전용 Claude `--permission-mode auto` 정규화 `normalize_auto_review_agent_argv`, Windows `.CMD` 줄바꿈 방어 `sanitize_argv_prompt`, 일반 세션 Claude `--dangerously-skip-permissions --permission-mode bypassPermissions`) + Gemini 세션 `jjdr.gemini_tag`/`JJDR_GEMINI_ADDR` 주입(`.cmd`/`.bat` 포함) + `send_terminal_text` 시 `notify_gemini_user_prompt_submitted` 연동 + 외부 터미널 팝아웃 | `sanitize_argv_prompt`, `normalize_agent_argv`, `normalize_auto_review_agent_argv`, `call_terminal_run_safe`, `launch_session`, `send_terminal_text`, `send_terminal_keys`, `get_auto_approve_status`, `set_auto_approve_mode`, `set_auto_approve_scope`, `set_codex_daybreak_auto_continue`, `interrupt_terminal`, `kill_terminal`, `popout_external_terminal` |
