# Backend Gemini CLI Bridge Map (`src-tauri/src/gemini/`)

> [← 전체 지도 (`APP_MAP.md`)](../../APP_MAP.md) · 관련 맵: [Backend Core](backend_core.md) · [Frontend Modals & Settings](frontend_modals_viewers.md)

내장 Gemini CLI UDP 상태 브릿지, 3-이벤트 훅 인스톨러, Layer-2 화면 파서, 안정화 지문 및 상태 머신 모듈을 정의합니다.

---

## 1. Gemini Bridge Core & State Engine (`src-tauri/src/gemini/`)

| 파일 | 역할 | 주요 인터페이스 / Export |
| :--- | :--- | :--- |
| `src-tauri/src/gemini/mod.rs` | 내장 Gemini CLI 상태 브릿지 도메인 타입(`GeminiHookPacket`, `GeminiStatusSource`, `GeminiStatusOverride`, `GeminiTransitionEntry`, `GeminiSessionDiagnostic`, `GeminiBridgeStatus`) 및 Gemini 터미널 판별 | `GeminiHookPacket`, `GeminiStatusSource`, `GeminiStatusOverride`, `GeminiTransitionEntry`, `GeminiSessionDiagnostic`, `GeminiBridgeStatus`, `is_gemini_terminal` |
| `src-tauri/src/gemini/fingerprint.rs` | O(1) 역순 스캔 노이즈 저항 FNV-1a 64-bit 안정화 콘텐츠 지문 모듈 (박스 테두리·하단 상태바/컨텍스트%/타이머/스피너/리사이즈 공백 무시, 실질 대화 본문 tail 10줄 해싱 + 단위 테스트) | `trim_box_borders`, `is_box_or_divider_line`, `is_volatile_tui_chrome`, `compute_stable_screen_fingerprint` |
| `src-tauri/src/gemini/resolver.rs` | Gemini 이벤트 3단계 타깃 주소 매칭(`HC_TERMINAL_ID`>`JJDR_GEMINI_ADDR`>`cwd`), 세션당 최대 12건 경량 상태 전이 Ring Buffer(`TransitionRingLog`), 세션별 진단 빌더(`build_session_diagnostics`) | `resolve_target_address`, `TransitionRingLog::{record, remove, snapshot, last_note}`, `build_session_diagnostics` |
| `src-tauri/src/gemini/state.rs` | 순수 테스트 가능 Gemini 상태 머신(`GeminiStateEngine`): 사용자 Enter 승인 시 `blocked→working` 즉시 해제, `Ctrl+C`/Stop/단독 `Esc` 취소 시 `idle` 복귀, `apply_user_ack` + 4초 Re-anchor 윈도우 + 안정화 지문 잠금, `apply_user_prompt_submitted` 사용자 입력 타임스탬프 추적(`user_input_since_ack`) + `BeforeAgent` 누락 시 `AfterAgent` 허용·`AfterAgent` 누락 시 2-Tick(`12s` 무음/`10s` 동일 지문 정지 확인, 화면 변화 시 `screen_done_reset` 리셋) 화면 완료 안전망(`pending_hook_done`) + Screen-Only 2-Tick(`2.5s` 동일 지문) 완료 안정화(`pending_screen_done`) + 고속 턴(`1.2s`) 완료 인식, 미입력 시 2-Tick(`1.5s`) `working` 히스테리시스 게이트, `worked_since_done` 중복 `AfterAgent` 방어, 세션 영구 Hook Authority(`has_hook_authority`) | `GeminiStateEngine::{new, resolve_target_address, apply_event, apply_user_prompt_submitted, apply_user_approval, apply_user_ack, apply_user_interrupt, apply_screen_fallback, has_hook_authority, has_recent_hook, diagnostics_for_terminals, remove_terminal}`, `compute_screen_tail_hash`, `HOOK_AUTHORITY_WINDOW_MS`, `ACK_REANCHOR_WINDOW_MS`, `SCREEN_WORKING_CONFIRM_MS`, `SCREEN_DONE_CONFIRM_MS`, `NATIVE_ACK_GRACE_MS`, `HOOK_DONE_FALLBACK_CONFIRM_MS`, `HOOK_DONE_FALLBACK_MIN_SILENCE_MS`, `FAST_TURN_MIN_ELAPSED_MS` |
| `src-tauri/src/gemini/state_native.rs` | `GeminiStateEngine` 네이티브 `herdr-core` 관측/오버레이 모듈: Hook `working` 보호(`native_working_protected` 진단 기록 및 유령 native `done`/`idle`·`turn++` 차단, `blocked`/`error`만 통과), 미확인 `done` 오버라이드를 최신 native `idle`이 덮어쓰는 회귀 차단 및 `synthetic_turn` 단조 증가 보존, `user_acked`/`user_interrupted` 잠금 중 유령 native `working→done (turn++)` 완전 차단 및 `turn` 핀(`overlay_terminal`), 사용자 프롬프트 제출 후 진짜 native `working` 감지 시 잠금 자동 해제·중복 제거 진단 기록(`observe_native_terminal`) | `GeminiStateEngine::{overlay_terminal, observe_native_terminal}` |
| `src-tauri/src/gemini/bridge.rs` | 로컬 루프백(`127.0.0.1:0`) 초경량 비동기 UDP 리스너, 랜덤 UUID 토큰 검증, `endpoint.json` 자동 관리, `hooks_disabled.flag` 옵트아웃 준수, 비대화형 `Notification` 필터링 및 이벤트→`Status` 매핑(`BeforeAgent`→`working`, `Notification(ToolPermission)`→`blocked(permission)`, `AfterAgent`→`done`+턴 증가), 세션별 진단 포함 | `GeminiBridgeRuntime::{new, start, handle_packet, status, install_hooks, uninstall_hooks}`, `verify_packet_token`, `map_hook_packet_to_status`, `build_override` |
| `src-tauri/src/gemini/installer.rs` | `~/.gemini/settings.json` 비파괴 3-이벤트 초경량 훅(`BeforeAgent`, `Notification`, `AfterAgent`, `timeout: 5000ms`) 자동 병합/복구/제거 (Windows: `pwsh`/`powershell 5.1` 공용 UTF-8 `StreamReader` + 이모지 서로게이트 안전 절단 + 인라인 `.NET UdpClient` fire-and-forget, stdout `{}` 고정) | `GEMINI_BRIDGE_EVENTS`, `build_hook_command`, `install_hooks_at`, `uninstall_hooks_at`, `check_hooks_installed` |
| `src-tauri/src/gemini/screen.rs` | Zero-Config Layer-2 Gemini CLI TUI 화면 파서 (하단 10줄 활성 입력창 정밀 인식·`*` 프롬프트 변형 포함, 하단 16줄 스피너/취소 힌트 + `working` 중 입력창 직전 비-MCP Braille 스피너 유지, 36줄/30줄 보안 경고·확인 대화상자 인식, 유휴 화면 백그라운드 MCP/정적 Braille/장문 산문 `esc to cancel` 오탐 차단, `working→done` 완료 전환 감지) | `GeminiScreenAnalysis`, `analyze_gemini_screen_detailed`, `analyze_gemini_screen` |

---

## 2. IPC Commands & Tests

| 파일 | 역할 | 주요 인터페이스 / Export |
| :--- | :--- | :--- |
| `src-tauri/src/commands/gemini_bridge.rs` | Gemini CLI 상태 브릿지 진단·3-이벤트 훅 활성화/복구·Screen-Only 모드 전환(훅 제거)·루프백 자가 테스트·도장 Ack(`acknowledge_gemini_session`) 커맨드 | `get_gemini_bridge_status`, `install_gemini_bridge_hooks`, `uninstall_gemini_bridge_hooks`, `test_gemini_bridge_event`, `acknowledge_gemini_session` |
| `src-tauri/src/gemini/state_tests.rs` | `GeminiStateEngine` 핵심 라이프사이클·Hook 권한·적대적·절망 테스트 Suite (15 TC) | `#[cfg(test)]` module |
| `src-tauri/src/gemini/state_loop_tests.rs` | 도장 후 우측 pane 닫힘 리드로우·4초 Re-anchor·단일 틱 스피너 오탐·외부 터미널 2-Tick 작업·jjdr 프롬프트 즉시 해제·전이 Ring Buffer·네이티브 `done` 경합 회귀 테스트 Suite (6 TC) | `#[cfg(test)]` module |
| `src-tauri/src/gemini/bridge_tests.rs` | `bridge.rs` 분리 단위 테스트 Suite (4 TC) | `#[cfg(test)]` module |
| `src-tauri/src/gemini/screen_tests.rs` | `screen.rs` 분리 단위·적대적·긴 박스형 Critical Security Warning 테스트 Suite (17 TC) | `#[cfg(test)]` module |
