# Backend Core Map (`src-tauri/src/`)

> [← 전체 지도 (`APP_MAP.md`)](../../APP_MAP.md) · 관련 맵: [Gemini Bridge](backend_gemini.md) · [Symbols Engine](backend_symbols.md) · [Team Auto-Review](backend_team.md) · [Frontend Core](frontend_core.md)

앱 진입점, `herdr-core` 프로토콜/이벤트 허브, Git Worktree, 영속 스토어/파일 인덱스/오버레이/창 경계, 앱 업데이트, 핵심 IPC 커맨드를 정의합니다.

---

## 1. Entry & App Bootstrap

| 파일 | 역할 | 주요 인터페이스 / Export |
| :--- | :--- | :--- |
| `src-tauri/src/main.rs` | 데스크톱 엔트리 포인트 | `jjdr_lib::run()` |
| `src-tauri/src/lib.rs` | Tauri v2 앱 초기화, 듀얼 파이프(`herdr` 제어용 + `stream_herdr` 터미널 스트림 전용), 시스템 트레이(`jjdr-tray`), 메인 윈도우 `WM_GETMINMAXINFO` Work-Area 클램프 가드 & 포커스 상실 시 `ReleaseCapture()` 연동·`jjdr:main-bg-changed` + 오버레이 자동 숨김/정리, 커맨드 등록(`ack_terminal_bytes` 포함), Exit 시 양쪽 파이프 무손실 Disconnect | `AppState`, `run()` |

---

## 2. `herdr-core` Bridge (`src-tauri/src/herdr/`)

| 파일 | 역할 | 주요 인터페이스 / Export |
| :--- | :--- | :--- |
| `src-tauri/src/herdr/types.rs` | `herdr-core` OpenRPC 1.3.2 도메인 타입 | `Terminal`, `Status`, `HelloResult`, `SubscribeResult`, `AttachResult`, `StateBatchPayload`, `HerdrHealth` |
| `src-tauri/src/herdr/naming.rs` | `herdr-core` 세션 이름 정규화(영문 시작/허용 문자 보정) 및 `-32602`/중복 이름 오류 판별 | `sanitize_herdr_name`, `is_recoverable_name_error` |
| `src-tauri/src/herdr/protocol.rs` | 바이너리 Framed 코덱, 1-Pass 벌크 슬라이스 ANSI 제거(`strip_ansi`), 제로-중복할당 AI TUI 크롬 필터링 스마트 프리뷰 추출 | `Frame`, `FrameKind`, `read_frame`, `write_frame`, `strip_ansi`, `extract_smart_preview_lines` |
| `src-tauri/src/herdr/client.rs` | `hc connect` 브리지(`connect` / 데몬 검증 생략 고속 `connect_fast`), JSON-RPC 호출, 다중 채널 라우터, 원자적 `register_channel` + `closed_channels` 기반 `early_frames` 버퍼 | `HerdrClient::{ensure_daemon, connect, connect_fast, call, send_frame, register_channel, disconnect}` |
| `src-tauri/src/herdr/preview.rs` | 긴급/일반 2-큐 우선순위(`biased; select!`) + FNV-1a 64-bit Raw 화면 해시 스킵 캐시 + 3초 타임아웃 보호 라이브 프리뷰 수집 워커 + Gemini CLI Layer-2 무훅 화면 상태 폴백 연동 | `spawn_preview_worker`, `extract_preview_lines`, `fnv1a_64` |
| `src-tauri/src/herdr/events.rs` | `events.subscribe` 구독, `sync_terminals_now`(8초 폴백·변경/작업중/프리뷰 미보유만 일반 프리뷰 요청·Hook 영구 권한 존중), 실시간 상태 전환 긴급 프리뷰(`request_preview_urgent`), `"doc"` 이벤트/재연결 시 `PersistenceStore` 문서 버전 캐시 무효화, Gemini 브릿지 상태 오버레이·사용자 Ack/프롬프트 제출 추적(`notify_gemini_user_acked`, `notify_gemini_user_prompt_submitted`), 이벤트 주도 `dirty_notify` + 30ms 코얼레싱(`main` 창 전용 `emit_to`, 유휴 0Hz), `get_terminal_and_preview` 단건 조회, `reconnect_herdr` 통합 재연결 supervisor(영구 오류 60초 백오프) | `TerminalStateHub::{new, request_reconnect, subscribe_reconnect_seq, start_preview_worker, sync_terminals_now, request_preview, request_preview_urgent, get_terminal_and_preview, apply_gemini_event, notify_gemini_user_acked, notify_gemini_user_prompt_submitted, gemini_session_diagnostics, apply_gemini_screen_fallback}`, `spawn_herdr_supervisor`, `now_ms`, Tauri events: `jjdr:state-batch`, `jjdr:doc-changed` |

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
| `src-tauri/src/store/overlay.rs` | 백그라운드 최우선 카드 HUD 페이로드·위치 정규화(`top_center`/`bottom_center`/`bottom_right`)·모니터 Work Area 좌표 계산(작업표시줄 회피)·창 Z-order 가려짐 기하 판별(`is_window_obscured_by_occluders`) | `BgOverlayPayload`, `OverlayOpenCardEvent`, `ScreenRect`, `normalize_overlay_position`, `compute_overlay_position`, `is_window_obscured_by_occluders` |
| `src-tauri/src/store/window_bounds.rs` | Windows 프레임리스 최대화(`WM_GETMINMAXINFO`) Work-Area 클램핑 및 멀티모니터 경계 초과 판별 순수 기하 모듈 (+ 단위 테스트) | `MaxBounds`, `clamp_max_rect_to_work_area`, `rect_overflows_work_area` |
| `src-tauri/src/store/projects.rs` | `herdr-core` `doc.get/set` (`jjdr.projects.v1`, `jjdr.ui_state.v1`, `jjdr.settings.v1`, `tokio::join!` 병렬 로드 + `doc_versions` 낙관적 버전 캐시로 1-RPC 저장 & 충돌 시 1회 재시도) + 로컬 `%APPDATA%/jjdr` 비동기(`tokio::fs::write`) 이중 저장, 프로젝트 순서·`root_card_mode`·`bg_overlay_enabled`/`bg_overlay_position`·`symbol_index_enabled`(기본 `false`)·터미널 너비·Worktree 메타(`display_name`/`note`/`mission_kind`/`pr_number`/`pr_url`, O(1) `update_worktree_meta`)/순서·Skip 업데이트 버전·`team` 설정 영속화 | `ProjectConfig`, `WorktreeCardMeta`, `PersistedUiState`, `AppSettings`, `PersistenceStore::{load_bundle, local_dir, get_settings, invalidate_doc_version, clear_doc_versions, upsert_project, delete_project, reorder_projects, save_ui_state, update_worktree_meta, save_settings}`, `apply_project_order` |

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
| `src-tauri/src/commands/overlay.rs` | 비동기(`async fn`) 네이티브 Tauri v2 투명·포커스 미탈취(`WS_EX_NOACTIVATE`) 항상 위 오버레이 창(`bg-overlay`) 직렬 생성(`bg_overlay_op_lock`)·7초 세대 자동 숨김(`bg_overlay_gen`)·Windows Win32 Z-order 가시성 판별(`is_main_visible_to_user`)·숨김 시 `set_ignore_cursor_events(true)` 클릭 통과 보장 커맨드 | `show_bg_overlay`, `hide_bg_overlay`, `dismiss_bg_overlay`, `get_bg_overlay_payload`, `focus_main_from_overlay`, `is_main_visible_on_screen`, `is_main_visible_to_user`, `hide_overlay_window`, `destroy_overlay_window` |
| `src-tauri/src/commands/window_bounds.rs` | Windows 프레임리스(`decorations: false`) 메인 창 `WM_GETMINMAXINFO` 서브클래스 가드·Work-Area 안전 최대화(`toggle_maximize_safe`)·포커스 상실 시 `ReleaseCapture()` 마우스 캡처 해제·드래그 시 좌클릭 눌림 검증 | `install_main_window_guards`, `release_stuck_mouse_capture`, `is_primary_mouse_button_down`, `clamp_maximized_bounds_if_overflowing`, `toggle_maximize_safe` |
| `src-tauri/src/commands/files.rs` | 프로젝트 파일 백그라운드 캐시 워밍·Fuzzy/Glob/Regex 검색·2MB 스트리밍 캡 & 바이너리 감지 텍스트 읽기·**MD 로컬 상대 경로 이미지 안전 Data URL 변환(`read_local_image_data_url`, 8MB 제한)**·비동기(`spawn_blocking`) 기본 앱/VS Code(`-g path:line` 줄번호 이동) 실행·비동기 `tokio::process::Command` `git grep --threads=4 --column` + `watch` 즉시 중단(`kill_on_drop`) 기반 워크스페이스 전체 텍스트/정규식 고속 검색(`Ctrl+Shift+F`) 커맨드 | `warm_project_file_index`, `search_project_files`, `read_text_file`, `read_local_image_data_url`, `open_with_default_app`, `open_in_vscode`, `search_workspace_text`, `TextFileContent`, `WorkspaceTextMatch`, `WorkspaceTextSearchResult` |
| `src-tauri/src/commands/system.rs` | 시스템/상태/템플릿/트레이, 안전 프레임리스 윈도우 제어(`toggle_maximize_safe`·드래그 눌림 검증) 및 비동기(`spawn_blocking`) 탐색기 폴더 열기 커맨드 | `get_initial_state`, `get_herdr_health`, `reconnect_herdr`, `list_templates`, `load_persisted_bundle`, `save_ui_state`, `save_settings`, `update_tray_summary`, `request_preview_refresh`, `window_minimize`, `window_toggle_maximize`, `window_close`, `window_start_dragging`, `open_in_explorer` |
| `src-tauri/src/commands/projects.rs` | 레포 자동 분석 및 프로젝트 CRUD(추가/수정/삭제 시 `file_index`/`symbol_index` Evict 및 `invalidate_project_remotes_cache` 호출)·순서 변경 커맨드 | `inspect_git_repo`, `list_projects`, `upsert_project`, `delete_project`, `reorder_projects` |
| `src-tauri/src/commands/worktrees.rs` | Worktree 조회/생성+AI기동(Gemini 세션 `jjdr.gemini_tag` + `JJDR_GEMINI_ADDR` 자동 주입)/완전 비동기 백그라운드 삭제(`tokio::spawn` + 병렬 세션 종료 + `file_index`/`symbol_index` Evict + `jjdr:worktree-teardown-result` 완료 이벤트)/브랜치 개명/Diff 커맨드 | `list_all_worktrees`, `list_project_worktrees`, `create_worktree_and_launch`, `teardown_worktree`, `WorktreeTeardownResultEvent`, `rename_worktree_branch`, `fetch_worktree_diff` |
| `src-tauri/src/commands/attach.rs` | 방식 C+ `AttachManager`(전용 `stream_herdr` 듀얼 파이프 지연 연결·세대 취소·비동기 Detach·`ATTACH_HISTORY_LINES=1000` 히스토리 복원·초기 버스트 `128KB` 코얼레싱·Tauri 바이너리 `Channel<InvokeResponseBody>` Base64/JSON 제로 스트리밍·`xterm.js` 소비 기반 End-to-End `Frame::credit` 백프레셔 `ack_terminal_bytes`·조건부 `flush_deadline` 유휴 0Hz·중복 `resize`/`focus` 프레임 차단·**실질 프롬프트 입력 후 Enter 감지 시 `notify_gemini_user_prompt_submitted` 연동**) 및 스트림 제어 커맨드 | `AttachManager`, `ATTACH_HISTORY_LINES`, `attach_terminal`, `ack_terminal_bytes`, `detach_terminal`, `write_terminal_input`, `resize_terminal`, `focus_terminal` |
| `src-tauri/src/commands/terminals.rs` | 세션 실행/제어 + 안전 이름 정규화/재시도(`call_terminal_run_safe`) + 자율성(YOLO) 플래그 정규화(`normalize_agent_argv`, Auto-Review 전용 Claude `--permission-mode auto` 정규화 `normalize_auto_review_agent_argv`, Windows `.CMD` 줄바꿈 방어 `sanitize_argv_prompt`, 일반 세션 Claude `--dangerously-skip-permissions --permission-mode bypassPermissions`) + Gemini 세션 `jjdr.gemini_tag`/`JJDR_GEMINI_ADDR` 주입(`.cmd`/`.bat` 포함) + `send_terminal_text` 시 `notify_gemini_user_prompt_submitted` 연동 + 외부 터미널 팝아웃 | `sanitize_argv_prompt`, `normalize_agent_argv`, `normalize_auto_review_agent_argv`, `call_terminal_run_safe`, `launch_session`, `send_terminal_text`, `send_terminal_keys`, `interrupt_terminal`, `kill_terminal`, `popout_external_terminal` |
