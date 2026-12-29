# Codex CLI `Right (\x1b[C) → Enter (\r)` 제출 수정 & 범용 AI 부착 스트림 구제 계획 (2026-12-29)

## 1. 근본 원인 (실제 `codex-cli 0.180.0` 재현 및 소스 검증 완료)
- Windows ConPTY가 Codex CLI의 `ReadConsoleInputW` 모드에서 Bracketed Paste 마커(`\x1b[200~`/`\x1b[201~`)를 벗겨내고 88개의 빠른 `KEY_EVENT_RECORD`로 전달함.
- Codex의 Windows `PasteBurst` 휴리스틱이 활성화되어 `280ms` 대기(`v0.9.3-beta.3`)나 `herdr-core` `terminal.send`(`200ms`) 직후의 단독 `\r`도 개행으로 삼키면서 버스트 윈도우를 유지함.
- 반면 비문자 커서 키 **`Right` (`\x1b[C` → `VK_RIGHT`)**를 먼저 보내면 Codex `chat_composer`가 타이밍과 무관하게 `flush_before_modified_input()` + `clear_window_after_non_char()`를 호출해 `PasteBurst`를 즉시 완전 초기화하며, 줄 끝에서는 무해한 no-op으로 동작하고 사람의 `Ctrl+V` 멀티라인 붙여넣기도 100% 보존함.
- 기존 Layer 2(`aiSubmitGuard.ts`)가 `sendTerminalKeys(address, ["enter"])`(`terminal.keys` RPC)를 호출하던 경로는 `HC_QUIET_MS`(3s) 대기 지연 및 Kitty flag-8 `\x1b[13u` 깨짐 문제가 있었고, Codex에 `Right` 선행 전송도 없었음.

## 2. 실제 `codex-cli 0.180.0` 라이브 검증 매트릭스 (격리 `HC_SESSION`)
| 시나리오 | 시퀀스 | 결과 |
|---|---|---|
| 기존 `v0.9.3-beta.3` 재현 | `BP(88자)` → `280ms` → `\r` | ❌ 실패 (`idle`, 개행만 삽입) |
| 미부착 `hc send --force` 재현 | `terminal.send` (`200ms` + `\r`) | ❌ 실패 (`started: false, idle`) |
| 비포커스 Flow 계획 프롬프트 | `FocusOut` → `BP` → `220ms` → `\x1b[C` → `120ms` → `\r` | ✅ 1타 즉시 제출 (`working`) |
| 극한 짧은 타이밍 | `BP` → `50ms` → `\x1b[C` → `50ms` → `\r` | ✅ 1타 즉시 제출 (`working`) |
| 긴 수정 프롬프트 (240자) / 스킬 프롬프트 | `BP` → `220ms` → `\x1b[C` → `120ms` → `\r` | ✅ 1타 즉시 제출 (`working`) |
| 미부착 구제 | `hc send` 실패 후 `keys(["right"])` → `90ms` → `keys(["enter"])` | ✅ 즉시 구제 (`working`) |

## 3. 비-Codex AI CLI 보호 원칙 (`flush_paste_burst = false`)
- 실제 `@google/gemini-cli` 소스(`KeypressContext.tsx`) 확인 결과 `Right` 화살표가 `suggest.expand`(고스트 자동완성 수락)에 바인딩되어 있으며 Claude Code도 동일하게 자동완성을 수락할 수 있음.
- 따라서 **`Right (\x1b[C)`는 오직 Codex(`flush_paste_burst = true`)에만** 적용하고, Gemini/Claude/Agy 등 타 AI CLI에는 `flush_paste_burst = false`로 부착 스트림(`Frame::data`) 단독 `\r`만 전송해 자동완성 오수락 0 + `HC_QUIET_MS`/Kitty 깨짐 동시 해소.
- Codex 판별(`is_codex_terminal` / `isCodexTerminalInfo`)은 `foreground.argv`·`argv` 명령 토큰만 추가 검사하고 `title`/`cwd`는 의도적으로 배제해 `*codex*` 브랜치/폴더에서 실행 중인 Claude/Gemini 오분류를 차단.

## 4. 수정 범위
1. **Rust Layer 1 & 부착 구제 엔진 (`src-tauri/src/herdr/codex_submit.rs`)**:
   - `send_codex_attached_prompt_with_enter`: `BP` → lock 해제 `220ms` → `Right (\x1b[C)` → lock 해제 `120ms` → `Enter (\r)` (+ detach 시 `terminal.keys` 폴백).
   - `submit_ai_terminal_enter`: 부착 시 `Frame::data` 직접 전송(`flush_paste_burst=true`이면 `Right → 90ms → \r`, `false`이면 `\r`), 미부착 시 `terminal.keys` 폴백.
2. **신규 Tauri IPC (`src-tauri/src/commands/terminals.rs`, `src-tauri/src/lib.rs`, `src/services/tauriBridge.ts`)**:
   - `submit_ai_terminal_enter(address, flush_paste_burst)` 추가 및 등록 (`send_terminal_keys`는 기존 승인/Trust/오버레이 무회귀를 위해 무수정).
3. **Codex 판별 보강 & 화면 꼬리 정리 (`src-tauri/src/herdr/codex_screen.rs`, `src/utils/xtermImeBridge.ts`, `src-tauri/src/commands/system.rs`)**:
   - `is_codex_command_token` / `isCodexCommandToken` 도입 및 `extract_raw_screen_tail_lines` 하단 빈 줄 제거.
4. **프론트 제출 가드 & 프리셋 바 (`src/utils/aiSubmitGuard.ts`, `src/utils/aiSubmitGuard.test.ts`, `src/components/terminal/TerminalPresetBar.tsx`)**:
   - `submitAiTerminalEnter(address, isCodex)` 연동(`sendTerminalKeys` 레거시 목 폴백 보존), `CODEX_SUBMIT_SETTLE_MS = 520`, `SECOND_SUBMIT_CHECK_DELAY_MS = 700`.
   - `codex-cli 0.180.0` 하단 상태줄(`GPT-6.1 ... · ...`, `← for agents`, `approve-for-me`, `workspace-write`, `full access`) 스킵 로직 및 실기 스냅샷 단위 테스트 추가.
   - `TerminalPresetBar.tsx` 부착 Codex 경로에도 `220ms → \x1b[C → 120ms → \r` 적용.
   - 선택 아이디어(토스트)는 형님 요청으로 제외.
5. **문서 & 가드레일 동기화**: `docs/app_map/{backend_core,frontend_core,frontend_views}.md`, `important/{flow_guardrails,performance_guidelines}.md`, `docs/FLOW_DEVELOPMENT_MODE_SPEC.md`.

## 5. 검증 계획
- `npm run test`, `cargo test --manifest-path src-tauri/Cargo.toml`, `npm run check:flow`, `npm run check:perf`, `npm run check:map`, `npm run build`
- 전 수정 파일 `<= 900`줄, Zero-Blur, `input_write_lock` 비점유 sleep 최종 점검.
