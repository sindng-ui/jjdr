# Backend Gemini CLI Bridge Map (`src-tauri/src/gemini/`)

> [← 전체 지도 (`APP_MAP.md`)](../../APP_MAP.md) · 관련 맵: [Backend Core](backend_core.md) · [Frontend Modals & Settings](frontend_modals_viewers.md)

내장 Gemini CLI UDP 상태 브릿지, 3-이벤트 훅 인스톨러, Layer-2 화면 파서, 안정화 지문 및 상태 머신 모듈을 정의합니다.

---

## 1. Gemini Bridge Core & State Engine (`src-tauri/src/gemini/`)

| 파일 | 역할 | 주요 인터페이스 / Export |
| :--- | :--- | :--- |
| `src-tauri/src/gemini/mod.rs` | 내장 Gemini CLI 상태 브릿지 도메인 타입(`GeminiHookPacket`, `GeminiStatusSource`, `GeminiStatusOverride`, `GeminiTransitionEntry`, `GeminiSessionDiagnostic`(OSC 0 `title_signal`·`pending_done_verify` 포함), `GeminiBridgeStatus`) 및 `argv[0..4]` 포함 Gemini 터미널 판별 | `GeminiHookPacket`, `GeminiStatusSource`, `GeminiStatusOverride`, `GeminiTransitionEntry`, `GeminiSessionDiagnostic`, `GeminiBridgeStatus`, `is_gemini_terminal` |
| `src-tauri/src/gemini/title.rs` | O(1) 무할당 Gemini CLI OSC 0 터미널 타이틀 분류기 (`✦`/`⏲`→`Working`, `✋`→`ActionRequired`, `◇`→`Ready`, 기타→`Unknown`) (+ 단위 테스트 3 TC) | `GeminiTitleSignal::{Working, ActionRequired, Ready, Unknown}`, `parse_gemini_title` |
| `src-tauri/src/gemini/done_gate.rs` | Gemini 조기 `done` 방지 공용 정적 확인 게이트: `AfterAgent` 보류 검증(`PendingAfterAgent`, 기본 2.5s / 백그라운드 프로세스 6s / busy 15s 취소), 다중 샘플 정적 창 추적기(`QuietWindowTracker`, Hook 45s+20s/3샘플, OSC 0 `Ready` 단축 8s+4s / Screen 3s) | `PendingAfterAgent`, `QuietWindowTracker`, `QuietStepDecision`, `AfterAgentCheck`, `advance_quiet_window`, `evaluate_pending_after_agent`, `AFTER_AGENT_QUIET_CONFIRM_MS`, `AFTER_AGENT_BG_QUIET_CONFIRM_MS`, `HOOK_DONE_FALLBACK_MIN_SILENCE_MS`, `HOOK_DONE_FALLBACK_CONFIRM_MS`, `HOOK_DONE_FALLBACK_MIN_SAMPLES`, `SCREEN_DONE_CONFIRM_MS`, `SCREEN_DONE_MIN_SAMPLES` |
| `src-tauri/src/gemini/fingerprint.rs` | O(1) 역순 스캔 노이즈 저항 FNV-1a 64-bit 안정화 콘텐츠 지문(`compute_stable_screen_fingerprint`, post-ack 잠금용) 및 48줄 테일 스피너·타이머·로그 민감 활동 해시(`compute_raw_activity_hash_clean`, 작업 중 완료 오탐 차단용) 모듈 | `trim_box_borders`, `is_box_or_divider_line`, `is_volatile_tui_chrome`, `compute_stable_screen_fingerprint`, `compute_raw_activity_hash`, `compute_raw_activity_hash_clean` |
| `src-tauri/src/gemini/resolver.rs` | Gemini 이벤트 3단계 타깃 주소 매칭(`HC_TERMINAL_ID`>`JJDR_GEMINI_ADDR`>`cwd`), 세션당 최대 12건 경량 상태 전이 Ring Buffer(`TransitionRingLog`), OSC 0 `title_signal`·`pending_done_verify` 포함 세션별 진단 빌더(`build_session_diagnostics`) | `resolve_target_address`, `TransitionRingLog::{record, remove, snapshot, last_note}`, `build_session_diagnostics` |
| `src-tauri/src/gemini/state.rs` | 순수 테스트 가능 Gemini 상태 머신 코어(`GeminiStateEngine`): `apply_hook_event`(`AfterAgent` 정적 확인 보류 + 재확인 스케줄 반환 `ApplyEventOutcome`), 사용자 승인/취소/도장 Ack(4초 Re-anchor + 안정화 지문 잠금), `is_tracked_gemini`/`has_pending_done`, 영구 Hook Authority (`state_screen.rs`/`state_native.rs` 연동) | `ApplyEventOutcome`, `GeminiStateEngine::{new, resolve_target_address, apply_hook_event, apply_event, apply_user_prompt_submitted, apply_user_approval, apply_user_ack, apply_user_interrupt, is_tracked_gemini, has_pending_done, has_hook_authority, has_recent_hook, diagnostics_for_terminals, remove_terminal, retain_addresses}`, `DONE_TO_WORKING_GRACE_MS`, `DONE_TO_WORKING_CONFIRM_MS` |
| `src-tauri/src/gemini/state_screen.rs` | `GeminiStateEngine` Layer-2 화면 폴백 & 정적 완료 검증 구현 (`apply_screen_fallback*`): `pending_after_agent` 검증 확정/취소, OSC 0 `title_sig` 보류·단축, `QuietWindowTracker` 3샘플 정적 창(`pending_hook_done`/`pending_screen_done`), `fast_turn_done` 정적 검증 경유, 미확인 `done→working` 자가 복구, `blocked(question)→blocked(permission)` 승격 | `GeminiStateEngine::{apply_screen_fallback, apply_screen_fallback_preparsed, apply_screen_fallback_preparsed_with_activity}` |
| `src-tauri/src/gemini/state_native.rs` | `GeminiStateEngine` 네이티브 `herdr-core` 관측/오버레이 모듈: `is_tracked_gemini` 기반 쉘 호스팅 Gemini 보호, 실시간 OSC 0 `title_sig` 처리(`Working` 시 `done` 취소·자가 복구·`idle→working` 전이, `ActionRequired` 시 `done`만 보류), 유령 native `done`/`idle`·`turn++` 차단 (`overlay_terminal`, `observe_native_terminal`) | `GeminiStateEngine::{overlay_terminal, observe_native_terminal}` |
| `src-tauri/src/gemini/bridge.rs` | 로컬 루프백(`127.0.0.1:0`) 초경량 비동기 UDP 리스너, 랜덤 UUID 토큰 검증, `endpoint.json` 자동 관리, `hooks_disabled.flag` 옵트아웃 준수, 비대화형 `Notification` 필터링 및 이벤트→`Status` 매핑(`BeforeAgent`→`working`, `Notification(ToolPermission/confirm/approv/action_required/tool)`→`blocked(permission)`, `AfterAgent`→`done`+턴 증가), 세션별 진단 포함 | `GeminiBridgeRuntime::{new, start, handle_packet, status, install_hooks, uninstall_hooks}`, `verify_packet_token`, `map_hook_packet_to_status`, `build_override` |
| `src-tauri/src/gemini/installer.rs` | `~/.gemini/settings.json` 비파괴 3-이벤트 초경량 훅(`BeforeAgent`, `Notification`, `AfterAgent`, `timeout: 5000ms`) 자동 병합/복구/제거 (Windows: `pwsh`/`powershell 5.1` 공용 UTF-8 `StreamReader` + 이모지 서로게이트 안전 절단 + 인라인 `.NET UdpClient` fire-and-forget, stdout `{}` 고정) | `GEMINI_BRIDGE_EVENTS`, `build_hook_command`, `install_hooks_at`, `uninstall_hooks_at`, `check_hooks_installed` |
| `src-tauri/src/gemini/screen.rs` | Zero-Config Layer-2 Gemini CLI TUI 화면 파서 (`⊶`/`⊷` 토글 실행 스피너, `! Shell awaiting input`/`(tab to focus)`/`running subagent`/`rate limit` 등 포그라운드 쉘·에이전트 실행 및 `N background processes` 감지, `!has_live_cancel_hint && !has_active_foreground_shell` + 확인 옵션 동반 `blocked(permission)` 오탐 차단, 하단 10줄 활성 입력창 및 `working→done` 감지) | `GeminiScreenAnalysis`, `analyze_gemini_screen_detailed`, `analyze_gemini_screen` |

---

## 2. IPC Commands & Tests

| 파일 | 역할 | 주요 인터페이스 / Export |
| :--- | :--- | :--- |
| `src-tauri/src/commands/gemini_bridge.rs` | Gemini CLI 상태 브릿지 진단·3-이벤트 훅 활성화/복구·Screen-Only 모드 전환(훅 제거)·루프백 자가 테스트·도장 Ack(`acknowledge_gemini_session`) 커맨드 | `get_gemini_bridge_status`, `install_gemini_bridge_hooks`, `uninstall_gemini_bridge_hooks`, `test_gemini_bridge_event`, `acknowledge_gemini_session` |
| `src-tauri/src/gemini/state_tests.rs` | `GeminiStateEngine` 핵심 라이프사이클·Hook 권한·적대적·절망 테스트 Suite (15 TC) | `#[cfg(test)]` module |
| `src-tauri/src/gemini/state_loop_tests.rs` | 도장 후 우측 pane 닫힘 리드로우·4초 Re-anchor·단일 틱 스피너 오탐·외부 터미널 2-Tick 작업·jjdr 프롬프트 즉시 해제·전이 Ring Buffer·네이티브 `done` 경합 회귀 테스트 Suite (6 TC) | `#[cfg(test)]` module |
| `src-tauri/src/gemini/done_gate_tests.rs` | Gemini 조기 `done` 방지·OSC 0 타이틀·쉘/서브에이전트/백그라운드 프로세스·`AfterAgent` 정적 검증·`fast_turn_done`·진단 필드 회귀 테스트 Suite (12 TC) | `#[cfg(test)]` module |
| `src-tauri/src/gemini/bridge_tests.rs` | `bridge.rs` 분리 단위 테스트 Suite (4 TC) | `#[cfg(test)]` module |
| `src-tauri/src/gemini/screen_tests.rs` | `screen.rs` 분리 단위·적대적·긴 박스형 Critical Security Warning 테스트 Suite (17 TC) | `#[cfg(test)]` module |
