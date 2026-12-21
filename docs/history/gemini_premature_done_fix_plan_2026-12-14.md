# Gemini CLI 작업 중 조기 확인(완료/차단) 오탐 근본 수정 계획서 (2026-12-14)

> **대상**: Gemini CLI 전용 상태 판정 (`src-tauri/src/gemini/`, `src-tauri/src/herdr/events.rs`, `src/components/modals/GeminiBridgeSettingsSection.tsx`)  
> **승인 범위**: 코어 수정 + **제안 A** (Settings → Gemini Bridge 진단 패널에 OSC 0 `title_signal` 및 `verifying-quiet` 배지 노출). **제안 B(`BeforeTool`/`AfterTool` 훅 추가)는 명시적 제외** — 0-spawn 3-이벤트 훅(`BeforeAgent`, `Notification`, `AfterAgent`) 유지.

---

## 1. 실제 `@google/gemini-cli@0.71.1` 번들 기반 근본 원인 분석

1. **작업 중에도 하단 입력창 상시 유지**: `isInputActive`가 `streamingState === "responding"` 중에도 `true`를 유지하므로 `> Type your message` 프롬프트가 쉘/도구 실행 중에도 화면에 항상 남는다.
2. **5초 정적 쉘 실행 시 스피너 언마운트 & 2프레임 토글 스피너 충돌**: 쉘 출력이 5초 이상 멈추면(`SHELL_FOCUS_HINT_DELAY_MS = 5000`) `StatusRow`가 `LoadingIndicator`와 `(esc to cancel, Ns)`를 내리고 `! Shell awaiting input (Tab to focus)`를 표시한다. 실행 중 도구 카드의 스피너도 2프레임 토글(`⊶`/`⊷`, `\u{22B6}`/`\u{22B7}`)만 사용하여 2샘플 폴링에서 50% 확률로 동일 해시 충돌(조기 완료 오탐)이 발생했다.
3. **`BeforeAgent` 1회성 훅 + 45초 폴백 경과**: `BeforeAgent`는 프롬프트당 최초 1회만 발행되므로 긴 멀티툴·쉘 작업은 항상 45초(`HOOK_DONE_FALLBACK_MIN_SILENCE_MS`)를 초과해 화면 폴백 완료 경로를 타게 된다.
4. **`AfterAgent` 조기 발행**: 도구 실행 직후 빈 응답 자동 넛지(auto-nudge) 및 백그라운드 쉘(`N background processes`) 상황에서 `AfterAgent`가 터미널 정적화 전에 먼저 도착한다.
5. **OSC 0 터미널 타이틀 권위 신호 미활용**: Gemini CLI는 실시간 상태를 OSC 0 타이틀에 직접 기록한다(`✦` Working, `⏲` Silent Working, `✋` Action Required — 30초 쉘 무출력 포함, `◇` Ready). `herdr-core`가 이미 `"title"` 이벤트로 스트리밍하고 있었으나 상태 머신이 사용하지 않았다.
6. **보안 경고 문구 0-틱 `blocked(permission)` 오탐**: `screen.rs`가 확인 옵션 동반 여부나 `(esc to cancel)` 여부 없이 `high risk`, `security warning`, `do you want to proceed`, `cancel` 단어만으로 즉시 `blocked(permission)`을 판정했다.
7. **`fast_turn_done` 무검증 즉시 완료**: Enter 직후 1.2초 만에 프롬프트 에코 화면을 완료로 오인해 `pending_screen_done` 정적 검증을 우회했다.

---

## 2. 아키텍처 개선 요약

| 레이어 | 신규/수정 파일 | 핵심 변경 사항 |
| :--- | :--- | :--- |
| **OSC 0 타이틀 파서** | `src-tauri/src/gemini/title.rs` (신규) | O(1) 무할당 `parse_gemini_title` (`✦`/`⏲` → `Working`, `✋` → `ActionRequired`, `◇` → `Ready`, 기타 → `Unknown`) |
| **공용 정적 검증 게이트** | `src-tauri/src/gemini/done_gate.rs` (신규) | `PendingAfterAgent`, `QuietWindowTracker`, `advance_quiet_window`, `evaluate_pending_after_agent`. 모든 `done` 전이(Hook `AfterAgent`, Hook 폴백, Screen 폴백, `fast_turn_done`)가 연속 정적 확인 게이트를 통과하도록 통합 |
| **화면/활동 감지기 보강** | `src-tauri/src/gemini/screen.rs`, `fingerprint.rs` | `⊶`/`⊷` 토글 스피너 인식, `! Shell awaiting input` / `(tab to focus)` / `executing hook(s):` / `running subagent` / `rate limit reached. cooling down` 등 `has_active_foreground_shell` 및 `N background processes` (`has_background_processes`) 감지, 활동 해시 테일 `36 → 48줄` 확장, `has_permission_prompt`에 `!has_live_cancel_hint && !has_active_foreground_shell` 및 확인 옵션 동반 가드 적용 |
| **상태 엔진 & 모듈 분할** | `src-tauri/src/gemini/state.rs`, `state_screen.rs` (신규), `state_native.rs`, `mod.rs`, `resolver.rs` | `state.rs`에서 화면 폴백 로직을 `state_screen.rs`로 분리(900줄 미만 유지). `AfterAgent`를 즉시 `done`으로 올리지 않고 `pending_after_agent` 검증 게이트(2.5초 정적 / 백그라운드 프로세스 6초 정적 / 15초 busy 취소)로 보류. `observe_native_terminal`에서 OSC 0 `Working` 시 `done` 차단 및 미확인 `done→working` 자가 복구, `ActionRequired` 시 `done`만 보류(`blocked` 강제 없음). `is_tracked_gemini`로 쉘 호스팅 Gemini 세션 보호 |
| **이벤트 허브 연동** | `src-tauri/src/herdr/events.rs` | `apply_gemini_event`에서 `verify_done_after_ms` 수신 시 즉시 긴급 프리뷰 + 2.5초 지연 재확인 스케줄링. `"title"` 이벤트에서 Gemini 타이틀 신호 분류가 실제 변경된 경우에만 긴급 프리뷰 발행(스트리밍 사고 문구 변경 시 프리뷰 스팸 0) |
| **제안 A 진단 UI** | `src/types/domain.ts`, `src/components/modals/GeminiBridgeSettingsSection.tsx` | `GeminiSessionDiagnostic`에 `title_signal`·`pending_done_verify` 추가. 설정 모달에 Zero-Blur 뱃지(`✦ working` / `✋ action` / `◇ ready`, `verifying-quiet`) 표시 |
| **테스트 보강** | `src-tauri/src/gemini/done_gate_tests.rs` (신규), `state_tests.rs`, `state_loop_tests.rs` | 12종 신규 단위·적대적 회귀 테스트 추가 및 기존 10개 레거시 타임스탬프 테스트를 새 정적 확인 창에 맞게 갱신 |

---

## 3. 성능 및 안전 불변식

- **0-spawn 훅 유지**: `BeforeTool`/`AfterTool` 훅을 추가하지 않아 툴 호출 시 추가 PowerShell 스폰 0회.
- **O(1) 핫패스**: `parse_gemini_title`은 단순 UTF-8 문자열 스캔이며, `"title"` 이벤트는 `GeminiTitleSignal` 분류가 바뀔 때만 프리뷰를 트리거한다.
- **락 순서 불변식**: `events.rs` 전 구간에서 `terminals -> gemini_state` 락 획득 순서를 엄격히 준수.
- **메모리 유계**: `remove_terminal` 및 `retain_addresses`에서 `pending_after_agent` 포함 모든 보조 맵을 동시 정리.
- **Zero-Blur & 900줄 상한**: UI 배지에 `blur`/`drop-shadow` 미사용, 모든 수정/신규 파일 `<= 900`줄 준수.
