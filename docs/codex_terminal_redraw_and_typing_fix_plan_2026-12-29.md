# Codex CLI 터미널 파동형 재드로우 & Flow 5초/글자 지연 수정 + `@xterm/xterm@6.0.0` 업그레이드 계획 (2026-12-29)

## 개요
Flow 모드에서 Codex CLI 커스텀 단계(`'pr 리뷰 반영'` 등) 실행 시 발생한 **① 옛날 TV 주파수 파동형 위→아래 반복 전체화면 재드로우**와 **② 5초에 1글자씩 타이핑되는 극심한 지연**의 5대 복합 근본 원인을 동시 해결하고 `@xterm/xterm@6.0.0` 생태계로 업그레이드합니다.

## 5대 수정 축
1. **`@xterm/xterm@6.0.0` + `@xterm/addon-webgl@0.19.0` + `@xterm/addon-fit@0.11.0` 업그레이드**
   - 네이티브 DEC Mode 2026 (`\x1b[?2026h`/`?2026l`) 지원 확보.
   - v6 VS Code 커스텀 스크롤바(`overviewRuler?.width || 14`) 대응 `xtermFit.ts` 보정(`XTERM_V6_DEFAULT_SCROLLBAR_PX = 14`), `_core._renderService`/`.composition-view`/`.xterm-screen canvas` 호환성 검증.
2. **Rust DEC-2026 동기화 프레임 원자 조립기 (`sync_frame.rs`, `attach.rs`)**
   - 0-할당 O(N) `SyncFrameTracker`(7바이트 tail overlap)로 청크 경계에 걸친 `?2026h`/`?2026l`까지 추적.
   - `in_sync == true` 동안 `leading_edge_echo` 및 16KB 조기 분할 금지(최대 256KB / 48ms 안전 타임아웃), 닫히는 순간 단 1회 원자 전송, 일반 타이핑 에코 0ms 저지연 보존, `credit_deadline` `32ms → 16ms`.
3. **FE XTerm Write Queue 1-in-flight 병합 & Credit 누수 2건 수정 (`useXtermWriteQueue.ts`, `xtermRecovery.ts`)**
   - 4MB overflow drop 및 `term.write` `catch` 시 즉시 `reportConsumedBytes()` 호출로 `herdr-core` 256KB credit window 영구 누수 제거.
   - `MAX_IN_FLIGHT_XTERM_WRITES = 1`, `MAX_XTERM_FRAME_BYTES = 262_144`, ack `16ms`/`8KB`, `hasUnclosedSyncUpdate` 이중 가드.
4. **`xterm.js` 자동 응답 필터링 & `Frame::AutomaticInput` (kind=6) 라우팅 (`xtermAutoReplyFilter.ts`, `xtermInteraction.ts`, `protocol.rs`, `attach.rs`)**
   - 중복 Focus(`\x1b[I`/`\x1b[O`) 0-IPC 차단(단일 소스 `Frame::focus`), DSR/CPR/DA1/DA2/DECRQM/OSC10~12/XTWINOPS/DECRQSS는 `Frame::automatic_input`으로 분리해 `herdr-core` `HC_QUIET_MS` 3초 리셋 및 ConPTY 중복 주입 차단.
5. **Flow 1줄 디스패치 ASCII-Clean·단축 & `dispatchQuickReply` 중복 Enter 제거 (`prompts_dispatch.rs`, `quickReply.ts`, `TerminalPresetBar.tsx`, `terminals.rs`)**
   - Em-dash `—`(`U+2014`)·백틱·비-ASCII stage label 제거(`sanitize_dispatch_stage_tag`) 및 ~156자 → ~88자 순수 ASCII 단축으로 ConPTY `ReadConsoleInputW` 키 폭격 및 Codex `PasteBurst` 붕괴 방지.
   - `sendTerminalText(..., true)` 뒤 중복 `sendTerminalKeys(["enter"])` 제거, `send_terminal_text`에 `notify_codex_user_input` 보강.
