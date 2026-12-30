# 터미널 AI 탭 일시 증발 & 의도치 않은 중복 AI 탭 생성 근본 해결 계획서

- **작성일**: 2026-12-30
- **목표**:
  1. `herdr-core` (`hc 0.1.17`) 실시간 이벤트(`events.subscribe`)와 주기적 `terminal.list` 동기화(`sync_terminals_now`) 간 레이스 컨디션 및 키 충돌을 원천 봉쇄해 **살아있는 AI 터미널 탭이 UI에서 사라졌다가 8초 뒤 재등장하는 현상**을 영구 차단합니다.
  2. 프론트엔드 모든 자동 AI 실행 경로에 **원시 `terminals` 맵 0ms live 재확인 가드**와 **워크트리 최근 AI(`lastAgentByWorktree`) 우선 정책**을 도입해, 살아있는 세션이 있을 때 중복 AI 탭이 생성되거나 `codex`/`agy` 워크트리에 엉뚱한 프로젝트 기본 AI(`gemini`)가 실행되는 문제를 원천 차단합니다.
  3. 900줄 파일 상한(`events.rs` 890줄, `useHerdrSync.ts` 899줄, `RadarWorktreeRow.tsx` 890줄, `RadarGlanceStage.tsx` 887줄) 및 Zero-Blur·O(1) 구독·유계 메모리 성능 규칙을 100% 준수합니다.

---

## 1. 해결 대상 (잔존 4대 원인)

| # | 원인 | 영향 파일 | 해결 방향 |
| :---: | :--- | :--- | :--- |
| **1** | **`sync_terminals_now` vs `created`/`restarted` 레이스 컨디션**: `terminal.list` 응답 대기 중 새로 생성된 터미널이 구식 응답 목록에 없다는 이유로 `evict_expired_from_sync_maps`가 `"finished"`로 강등 → UI 탭 증발 후 8초 뒤 재등장 | `src-tauri/src/herdr/events.rs`, `src-tauri/src/herdr/state_gc.rs` | `sync_terminals_lock` 직렬화 + 유계 `RecentLiveTracker`(256캡, 2초 유예)로 `sync_started_ms` 이후 생성/재시작 터미널 강등 금지 |
| **2** | **`unwrap_herdr_event` `kind` vs `type` 키 가로채기 & `created` 빈 `state` 방어 미흡**: 외곽 `params.type`이 있는데 `data.kind`가 있으면 `events.rs`가 `kind`를 우선 읽어 이벤트 타입 오인; `created`에 `state` 누락 시 `""`로 들어감 | `src-tauri/src/herdr/event_envelope.rs`, `src-tauri/src/herdr/events.rs` | 외곽 이벤트 타입 존재 시 `data.{type,event,kind}` 삽입 차단 + `extract_event_kind` 일원화 + `created` 기본 `state = "live"` 및 `address` 보정 |
| **3** | **자동 실행 전 원시 `terminals` live 재확인 누락**: 80ms~1s Web Worker 지연 또는 stale DOM 속성(`data-jjdr-session-addr`) 찰나에 더블클릭/`Enter`/`Ctrl+\``/시작 버튼 클릭 시 이미 살아있는 세션이 있는데도 중복 `launchSession` 호출 | `src/utils/worktreeLaunchGuard.ts` (신설), `RadarWorktreeRow.tsx`, `RadarProjectNest.tsx`, `RadarGlanceStage.tsx`, `AttachedTerminalDrawer.tsx`, `WorktreeContextMenu.tsx`, `shortcutActions.ts`, `useZenDispatchActions.ts`, `GlobalQuickDispatchPopover.tsx` | `findLiveTerminalForWorktree()`로 `useAppStore.getState().terminals` 원시 맵을 0ms 재확인해 살아있으면 즉시 기존 탭에 attach |
| **4** | **`useHerdrSync` 과민 detach & `lastAgentByWorktree` 무시**: `updated.state !== "live"`이기만 하면(명시적 `"finished"`/`removed`가 아니어도) 즉시 detach하고 stale `computed.allSessions`만 탐색; 워크트리 최근 AI(`codex` 등) 대신 무조건 `project.default_agent`(`gemini`) 실행 | `src/utils/worktreeLaunchGuard.ts`, `src/hooks/useHerdrSync.ts`, `src/utils/flowWorkspace.ts`, 위 자동 실행 호출처 | `resolveAttachedDetachOutcome()` 분리(`wasRemoved \|\| updated.state === "finished"`만 detach + 원시 `terminals` 형제 탐색) 및 `resolveWorktreeLaunchArgv()`로 `lastAgentByWorktree` 우선 적용 |

---

## 2. 세부 구현 계획

### Phase 1: Rust `herdr` 이벤트 언래핑 & 동기화 레이스 완전 봉쇄

1. **`src-tauri/src/herdr/event_envelope.rs`**:
   - `extract_event_kind(val: &Value) -> &str` 신설 (`type` → `event` → `kind` 순 조회 일원화).
   - `unwrap_herdr_event`: 외곽 `params`에 `"type"`/`"event"`/`"kind"` 중 하나라도 있으면(`has_outer_event_type`), `data` 내부의 `"type"`/`"event"`/`"kind"` 삽입을 차단해 `data.kind`가 외곽 `params.type`을 가로채지 못하게 방어.
   - `parse_terminal_lifecycle_state`: `"created" | "restarted" => Some("live")` 명시.
   - `extract_created_or_full_terminal`: `kind == "created"`일 때 `address` 누락 시 외곽 `terminal` 문자열로 보정하고, `term.state`가 비어 있거나 `"live"`/`"finished"` 외의 값이면 `"live"`로 안전 보정.
2. **`src-tauri/src/herdr/state_gc.rs`**:
   - `RECENT_LIVE_SYNC_GRACE_MS = 2_000`, `MAX_TRACKED_RECENT_LIVE = 256`, 유계 `RecentLiveTracker` 구조체 추가(`mark_live_event`, `is_protected`, `remove`, `retain_addresses`, `prune_older_than`).
   - `evict_expired_from_sync_maps_with_grace`(및 `evict_expired_from_sync_maps` 위임)로 `sync_started_ms` 이후 또는 2초 유예 내 생성/재시작된 터미널을 구식 `terminal.list` 응답에서 `"finished"`로 강등하지 않도록 보호.
3. **`src-tauri/src/herdr/events.rs`** *(현재 890줄 → 900줄 이하 엄수)*:
   - `TerminalStateHub`에 `sync_terminals_lock: tokio::sync::Mutex<()>` (RPC 직렬화, `terminals` 락 미점유) 및 `recent_live_tracker: std::sync::Mutex<RecentLiveTracker>` 추가.
   - `sync_terminals_now`: `sync_terminals_lock` 획득 후 `sync_started_ms = now_ms()` 캡처 → `terminal.list` 호출 → `evict_expired_from_sync_maps_with_grace` 전달 + 만료 엔트리 정리.
   - `apply_event`: `extract_event_kind(raw)` 적용, `created`/`restarted` 시 `recent_live_tracker.mark_live_event`, `removed`/`apply_full_snapshot` 시 동시 정리.

### Phase 2: 프론트엔드 공용 런치 가드 & `useHerdrSync` 하드닝

1. **신설 경량 순수 모듈 `src/utils/worktreeLaunchGuard.ts` (+ `src/utils/worktreeLaunchGuard.test.ts`)**:
   - `findLiveTerminalForWorktree(terminals, worktreePath, opts?)`: 원시 `terminals` 맵에서 `state === "live"` & 비-`standalone_shell` 매칭 세션 조회(`preferredAddress` > live AI > live Shell, `aiOnly` 옵션 지원).
   - `resolveWorktreeLaunchArgv({ worktreePath, projectDefaultAgent, lastAgentByWorktree, customAgent, fallback })`: `customAgent` > `lastAgentByWorktree[normWt]`(비-쉘) > `projectDefaultAgent` > `fallback("agy")`.
   - `resolveWorktreeLaunchLabel(...)`: UI 버튼/메뉴 라벨과 실제 실행 AI 1:1 일치.
   - `resolveAttachedDetachOutcome({ batch, curAttached, terminals, allSessions, removingWorktreePaths })`: 명시적 종료/삭제(`wasRemoved || updated?.state === "finished"`)에서만 detach 또는 원시 `terminals`+`allSessions` 기반 형제 탭 전환.
2. **호출처 연동 (전 파일 900줄 이하 · O(1) 구독 격리 준수)**:
   - `src/hooks/useHerdrSync.ts` *(899줄 → ~882줄)*: `resolveAttachedDetachOutcome` 위임.
   - `src/components/board/RadarWorktreeRow.tsx` *(890줄 유지)*: `openOrLaunch`에 원시 live 재확인 + `resolveWorktreeLaunchArgv`.
   - `src/components/board/RadarProjectNest.tsx`: `handleDoubleClickRootChip`에 동일 가드 적용.
   - `src/components/board/RadarGlanceStage.tsx` *(887줄 유지)*: `handleLaunchDefaultAi` + 단건 O(1) `lastAgentByWorktree[normPath]` 셀렉터 라벨 동기화.
   - `src/components/terminal/AttachedTerminalDrawer.tsx`: `handleLaunchDefaultAi` + `TerminalEmptyState` 단건 O(1) `lastAgentByWorktree[activeNormWtPath]` 라벨 동기화.
   - `src/components/board/WorktreeContextMenu.tsx`: `handleOpenOrStartAi` + 메뉴 라벨 동기화.
   - `src/utils/shortcutActions.ts`: `openOrLaunchCard` 원시 live 재확인 + `resolveWorktreeLaunchArgv`.
   - `src/utils/flowWorkspace.ts`: `dispatchFlowPromptToSession`에 `resolveWorktreeLaunchArgv` 적용.
   - `src/hooks/useZenDispatchActions.ts`: `handleWakeWorker` 원시 live AI 재확인 + `resolveWorktreeLaunchArgv`.
   - `src/components/layout/GlobalQuickDispatchPopover.tsx`: 기존 워크트리 전송 전 원시 live AI 재확인 + `resolveWorktreeLaunchArgv`.

### Phase 3: 회귀 테스트 · 문서/가드레일 동기화 · 전체 검증 게이트

- **Rust 단위 테스트**: `event_envelope.rs` (`data.kind` 보호, `created` 빈 `state`/문자열 `terminal` 복원), `state_gc.rs` (`RecentLiveTracker` 2초 유예 보호·만료 전환·256캡).
- **Frontend 단위 테스트**: `worktreeLaunchGuard.test.ts`, `shortcutActions.test.ts`, `flowWorkspace.test.ts` 회귀 케이스 추가.
- **문서·맵·가드레일 동기화**:
  - `docs/app_map/backend_core.md`, `docs/app_map/frontend_core.md`
  - `important/performance_guidelines.md`, `docs/FAILURE_MODES_AND_RECOVERY.md`, `docs/UI_SCENARIOS.md`, `docs/TEST_COVERAGE_MATRIX.md`
  - `docs/terminal_tab_disappear_and_duplicate_ai_test_results_2026-12-30.txt`
- **검증 게이트 ALL PASS**:
  - `cargo test --manifest-path src-tauri/Cargo.toml -- herdr::`
  - `npm run test`
  - `npm run check:perf`
  - `npm run check:map`
  - `npm run check:flow`
  - `npm run check:review`
  - `npm run build`

---

## 3. 성능 & 하위 호환 체크포인트

- **900줄 상한**: `events.rs`, `useHerdrSync.ts`, `RadarWorktreeRow.tsx`, `RadarGlanceStage.tsx` 모두 900줄 이하 유지.
- **구독 격리**: `lastAgentByWorktree`는 단건 O(1) 키 조회 또는 이벤트 핸들러 내부 `useAppStore.getState()`만 사용(0 추가 리렌더).
- **의도적 다중 탭 보존**: `+ AI 탭`(`LaunchSessionModal`)을 통한 명시적 AI 탭 추가 동작은 전혀 제한하지 않습니다.
