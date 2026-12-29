# Codex CLI Inline (`--no-alt-screen`) 기본 실행 + 전방위 성능/응답성 개선 계획 (2026-12-30)

## 1. 배경 및 실측 진단 요약
로컬 `codex-cli 0.180.0`과 `hc 0.1.17`을 격리된 `HC_SESSION` 환경에서 실측 비교한 결과, Codex가 Gemini/Agy/Claude 대비 느리고 버벅이던 핵심 원인은 다음 5가지였다.

1. **Fullscreen(`?1049h`) 기본 모드의 `?1003h` 마우스 호버 트래킹 스톰**: Codex 기본 풀스크린은 `?1003h` + `?1006h`를 켜서 클릭 없는 마우스 이동만으로 60~120Hz `\x1b[<35;col;rowM` 시퀀스를 발생시킨다. `xtermInputQueue`의 1-in-flight 직렬 IPC가 호버 패킷에 막혀 키 입력이 밀리고 `HC_QUIET_MS`(3초)가 계속 리셋된다. 반면 Inline(`--no-alt-screen`) 모드는 `?1003h`/`?1049h`를 전혀 켜지 않는다.
2. **`attach.rs` DEC-2026 48ms 데드라인 연장 버그 × `XtermRevealGate` 50ms 경합**: 초기 attach 시 Codex의 단독 14B `\x1b[?2026h\x1b[1;1H` 프레임이 `flush_deadline`을 `+48ms`로 늘린 뒤, `+4~10ms`에 `\x1b[?2026l`로 화면이 닫혀도 데드라인이 단축되지 않아 모든 워크트리 전환이 `53ms` 동안 버퍼에 갇혔고, 50ms `emptyMs` 게이트가 빈 화면을 먼저 노출했다.
3. **Standby ↔ Live 드로어 높이 점프 & 80ms 중복 `fitNow()`**: Standby에서 Live로 전환될 때 `TerminalPresetBar`/`TerminalSessionTabs` 마운트 전 크기로 먼저 attach된 뒤 후속 리사이즈 재드로우가 발생했고, Live 간 전환에서도 `attachedAddress` 의존 80ms `fitNow()`가 불필요하게 재실행되었다.
4. **Codex 이중 에코 프레임 × FE 쓰기 큐 쿨다운 소모 및 단타 Enter 55ms 지연**: 43B 커서 리셋 프레임이 `lastImmediateWriteMs` 12ms 쿨다운을 소모해 뒤이은 실제 글자 프레임이 rAF로 밀렸고, 12KB 첫 페인트도 4KB 상한에 걸려 rAF를 대기했다. 또한 단타 1글자 타이핑 직후 Enter에도 55ms 지연이 적용되었다.
5. **`events.rs` JSON-RPC 2.0 `params` 미언래핑 & 12 Hz Braille 스피너 타이틀 스톰**: `hc 0.1.17`의 `{"jsonrpc":"2.0","method":"event","params":{...,"data":{...}}}` 구조를 `events.rs`가 언래핑하지 못해 실시간 상태 이벤트를 놓치고 있었으며, 언래핑 시 Codex의 12 Hz 점자(`U+2800..U+28FF`) 스피너 타이틀 갱신이 `jjdr:state-batch` 스톰을 유발할 위험이 있었다.

## 2. 구현 트랙
- **Track A (Codex Inline `--no-alt-screen` 기본화)**: 워크트리 실행·세션 실행·Flow·자동리뷰 3-Tier(`terminals.rs`, `reject.rs`, `team_settings.rs`, `agents.ts`, `teamSettings.ts`, `GeneralSettingsTab.tsx`) 전 경로에서 `--no-daemon --no-alt-screen`을 기본 보장(중복 제거 포함).
- **Track B (`?1003h` 마우스 호버 0-IPC 차단 + Enter 갭 정밀화)**: `xtermAutoReplyFilter.ts` 및 `attach.rs`에서 비클릭 호버 시퀀스(SGR/X10)만 0-IPC 차단(클릭·릴리스·드래그·휠·키 입력 100% 보존), `xtermInteraction.ts`에서 단타 입력 후 Enter 지연을 0ms로 단축(붙여넣기·다중문자·고속 버스트만 55ms 유지).
- **Track C (`attach.rs` 마감 클램핑 + FE 첫 페인트/커서 프레임 패스트패스 + 레이아웃 동기화)**: `sync_frame.rs`/`attach.rs`에서 완료된 초기 DEC-2026 화면(`>=512B`) 즉시 플러시 및 비동기 마감 클램핑, `xtermRecovery.ts`/`useXtermWriteQueue.ts`에서 첫 페인트 64KB 즉시 쓰기·커서 전용 제어 프레임 쿨다운 비소모·소형 잔여 청크 bounded `queueMicrotask`(최대 2회) 드레인, `xtermStageSwitch.ts`/`useXtermSession.ts`에서 Standby→Live 1-rAF 레이아웃 동기화 및 `emptyMs: 90`, `AttachedTerminalDrawer.tsx`에서 `attachedAddress` 중복 80ms `fitNow` 제거.
- **Track D (`event_envelope.rs` 신설 & `events.rs` 연동)**: `hc` JSON-RPC `params`+`data` 언래핑 복구(레거시 flat 호환) 및 비-Gemini 터미널의 Braille 스피너 전용 타이틀 변경 0-notify 억제.
- **Track E (문서·가드레일·APP_MAP·전수 검증 & 실측)**: `npm run test`, `cargo check`, `cargo test`, `check:perf`, `check:map`, `check:review`, `check:flow`, `build` 및 격리 `HC_SESSION` `codex-cli 0.180.0` 실측 확인.
