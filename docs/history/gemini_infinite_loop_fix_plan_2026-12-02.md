# Gemini CLI 도장(CLEARED) 후 3~4초 `working → done` 무한 루프 근본 수정 계획서 (2026-12-02)

## 1. 증상 재현 시퀀스
1. Gemini CLI 작업 완료 → Zen 모드 우측 터미널 pane 오픈 + `CLEARED` 도장 대기
2. 사용자가 도장(`CLEARED`) 클릭 → 560ms 뒤 All Clear 화면 전환 + 우측 터미널 pane 닫힘(`detach_terminal` + `focus(false)`)
3. **3~4초 후**: 아무 입력도 하지 않았는데 `working` 카드 재생성
4. **또 3~4초 후**: `done` + `turn` 증가로 우측 터미널 pane 자동 오픈 및 다시 도장 요청 → **무한 반복**

## 2. 근본 원인 분석 (이전 커밋 `257db3b`이 뚫린 4가지 구멍)

### 원인 1: `apply_screen_fallback`이 `user_acked` 상태에서 `working` 전환을 막지 않음 (`src-tauri/src/gemini/state.rs:425-432`)
- `prev_is_user_acked` 가드가 `"done" | "error"`만 차단하고 `"working"`은 그대로 통과시킴.
- Screen Fallback이 단 1회라도 `working`을 오탐하면 `apply_event` (`state.rs:205-208`)가 `acked_screen_hashes`를 즉시 삭제하고 `worked_since_done`을 다시 켬.
- 결과: `working` 카드 등장 → 다음 폴링에서 `prev_state == Some("working") && has_idle_prompt`로 `done` + `turn += 1` 발생 → 프론트 `ackTurns`/`ackedSnapshots`/`zenDismissedStamps` 전부 무효화 → 우측 pane 자동 오픈!

### 원인 2: `compute_screen_tail_hash` 미정규화 + 도장 직후 우측 pane 닫힘 레이스 (`src-tauri/src/gemini/state.rs:16-34, 308-313`)
- 주석과 달리 volatile 노이즈(박스 테두리, 하단 상태바 컨텍스트%/토큰/팁/시간, 커서, 리플로우 공백)를 전혀 제거하지 않고 원문 12줄을 그대로 해싱함.
- 도장 시점에 우측 pane이 **열려 있던 상태의 해시**를 잠그는데, 560ms 뒤 pane이 닫히면서(`detach` / `focus(false)` / 리사이즈 리드로우) 또는 하단 상태바가 1글자만 바뀌어도 잠금이 즉시 풀림.

### 원인 3: `screen.rs`의 유휴 화면 `working` 오탐 및 `working → done` 플리핑 (`src-tauri/src/gemini/screen.rs:71-89, 212-216`)
- `bottom_3_start`가 하단 3줄만 검사하여, Gemini CLI 입력창 아래의 `╰──╯` 테두리 + 상태바(경로/모델/컨텍스트%) + 팁/단축키 바(3~4줄) 때문에 `bottom_has_active_input`이 `false`로 오판됨.
- `│ > │` 같이 박스 테두리로 감싸진 입력창 라인을 `is_strict_input_bar_line`이 인식하지 못함.
- `has_explicit_cancel` (`esc to cancel`, `ctrl+c to cancel`, `waiting for model`, `connecting to mcp servers`)에 `!bottom_has_active_input` 가드가 없어, idle 프롬프트가 활성화된 상태에서도 백그라운드 문구/응답 텍스트만으로 `working` 오탐.
- `has_braille_spinner`가 정적 Braille 문자 또는 1프레임 일시적 표시만으로 즉시 `working`으로 전환.

### 원인 4: 사용자 프롬프트 제출 추적 부재 & 상태 전이 히스토리 진단 불가
- 사용자가 `jjdr` 터미널에서 실제로 새 프롬프트를 입력/전송했는지(`write_terminal_input` / `send_terminal_text`) 백엔드 `GeminiStateEngine`이 알지 못함.
- Settings 진단 UI에 마지막 이벤트 1건만 표시되어, 무한 루프 시 `Hook` / `Screen` / `Native` 중 누가 `working`을 발생시켰는지 사후 추적이 어려움.

## 3. 5중 방어 수정 계획

### Step 1. 안정화 콘텐츠 지문 모듈 분리 (`src-tauri/src/gemini/fingerprint.rs` 신규)
- `compute_stable_screen_fingerprint(raw_text: &str) -> u64` 구현:
  - ANSI 제거 후 박스 테두리, 빈 프롬프트, Gemini TUI 하단 상태바/크롬(`type your message`, `for shortcuts`, `no sandbox`, `context left`, `ctrl+c to exit`, `shift+tab`, `yolo mode` 등), Braille 스피너·숫자·퍼센트·시간 토큰을 정규화/제외하고 **실제 대화 본문 tail 10줄**만 FNV-1a 64-bit 해싱.
- `state.rs` 파일 크기를 500줄 이하로 유지하기 위해 지문/진단 히스토리 헬퍼를 별도 모듈로 분리.

### Step 2. `screen.rs` 정밀화 + 테스트 분리 (`src-tauri/src/gemini/screen.rs`, `screen_tests.rs` 신규)
- `bottom_input_window`를 하단 3줄 → **하단 6줄**로 확장하고, `│ > ... │` 형태 박스 테두리 트림 후 `is_strict_input_bar_line` 판정.
- `bottom_has_active_input == true` (idle 입력창 복귀 완료)이면 `has_explicit_cancel` 및 `has_braille_spinner`로 인한 `working` 오탐을 원천 차단 (단, `prev_state == Some("working")`일 때는 즉시 `done`으로 정리).
- `screen.rs` 단위 테스트를 `src-tauri/src/gemini/screen_tests.rs`로 분리.

### Step 3. `state.rs` 유령 `working` 원천 차단 & Re-anchor 윈도우 + 2-Tick 히스테리시스
- **도장 후 Re-anchor 윈도우 (`ACK_REANCHOR_WINDOW_MS = 4_000`)**:
  - `apply_user_ack` 실행 후 4초간 우측 pane 닫힘/포커스 아웃/리드로우로 화면이 변해도 Screen Fallback은 상태 전이를 금지하고 안정화된 화면 지문을 `acked_screen_hashes`로 재고정.
- **사용자 프롬프트 제출 추적 (`notify_gemini_user_prompt_submitted`)**:
  - `commands/attach.rs` (`write_terminal_input`에서 프롬프트 Enter 전송 시) 및 `commands/terminals.rs` (`send_terminal_text` 호출 시) 백엔드 `GeminiStateEngine`에 `user_input_since_ack` 플래그 기록.
- **`user_acked` / `user_interrupted` 상태에서 Screen Fallback `working` 3중 게이트**:
  - Layer-1 Hook(`BeforeAgent`)은 즉시 `working` 허용.
  - Layer-2 Screen Fallback은 `user_input_since_ack`가 없을 때 아래 3가지를 **모두** 만족해야만 `working` 진입 허용:
    1. 안정화 본문 지문(`stable_fingerprint`)이 ack 시점과 실제로 다름
    2. `bottom_has_active_input == false` (입력창이 사라진 진짜 작업 화면)
    3. **2회 연속 스냅샷(최소 1,500ms 간격)** 에서 모두 `working` 확인 (1프레임 일시적 스피너/MCP 재연결 완전 차단)
- **Hook 재연결/세션 보호**: `overlay_terminal`에서 `user_acked` 직후 1.5초 내 구형/동일 native `done` 덮어쓰기 방어.

### Step 4. 상태 전이 Ring Buffer 진단 추가 & Settings UI 개선 (`mod.rs`, `bridge.rs`, `GeminiBridgeSettingsSection.tsx`)
- 세션당 최근 12건의 상태 전이 이력(`ts_ms`, `source`, `event`, `from_state`, `to_state`, `turn`, `note`)을 경량 `VecDeque`로 기록(메모리 < 1KB/세션).
- Settings → Gemini Bridge 패널에 최근 전이 타임라인 및 `Copy Diagnostics` 버튼 추가, `hooks_installed && events_received == 0` 시 안내 뱃지 표시.

### Step 5. 회귀/적대적 단위 테스트 & 성능 검증 + `APP_MAP.md` 업데이트
- `cargo test` (신규 루프 시나리오 8건 이상: 도장 후 pane 닫힘 리드로우, 하단 4줄 footer 오탐, 백그라운드 MCP/Braille 1프레임 깜빡임, 외부 터미널 진짜 2-tick 작업 시작, Hook 모드 지연 이벤트 등)
- `npm test` & `npm run build`
- 테스트 결과를 `docs/test_results_2026-12-02_gemini_loop_fix.txt`에 저장
- `APP_MAP.md` 신규 파일 및 변경 인터페이스 업데이트

## 4. 500줄 초과 파일 리팩토링 계획 (규칙 준수 안내)
현재 관련 영역에서 500줄을 초과한 기존 파일들:
- `src-tauri/src/gemini/bridge.rs` (514줄) → 테스트를 `bridge_tests.rs`로 분리 예정 (~250줄로 축소)
- `src-tauri/src/herdr/events.rs` (712줄) → 추후 별도 트랙에서 `supervisor.rs` / `batch_flusher.rs` 분리 권장
- `src/components/zen/ZenModeView.tsx` (859줄) → 추후 별도 트랙에서 `useZenInboxController.ts` 훅 분리 권장
