# 구현 계획서: 완료 자동 리뷰 10분 자동 확인·삭제 & PC 10초 렉 직결 폭탄 4종 하드닝 (2026-12-22)

## 1. 배경 및 목표
- 동시 10개 워크트리(자동 리뷰 4~5 + 수동 작업 5~6), 50건/일 자동 리뷰, 주말 72시간 연속 가동, 잦은 Radar↔Reviews↔Zen 전환 시 발생하던 OS 전체 버벅임(RAM/페이지파일 압박, `git.exe`/Defender I/O 폭주, WebGL 강등 및 PTY 채널 누수)을 근본 해소한다.
- GitHub PR 코멘트 등록이 검증된 완료 대기(`ReadyForAck`) 자동 리뷰를 **10분 후 자동 확인(Ack) 및 세션·Worktree 삭제**하도록 기본 동작을 업그레이드하고, 핵심 누수/폭주 4종을 함께 봉쇄한다.

## 2. 구현 범위

### Workstream 1 — 완료 확인 대기(`ReadyForAck`) 10분 후 자동 확인·삭제
- **신규 순수 모듈** `src-tauri/src/team/auto_ack.rs`: `READY_FOR_ACK_AUTO_ACK_DELAY_MS = 10 * 60 * 1000`, `is_auto_ack_eligible`(검증 완료 `gh_and_md`/`gh_only` + `ReadyForAck` + `cleanup_stage.is_none()` + `"manual"` 제외), `auto_ack_deadline_ms`, `collect_due_auto_ack_ids`, `next_due_auto_ack_delay_ms` + 단위 테스트.
- **영속 필드 및 설정 3옵션**:
  - `AutoReviewJob.ready_for_ack_since_ms` (`#[serde(default)]`, 레거시 JSON은 `updated_ms` 폴백).
  - `ack_teardown_mode`: `"on_ack"`(기본 · 10분 후 자동 확인·삭제), `"immediate"`(완료 즉시 삭제), `"manual"`(수동 확인 전까지 유지).
- **열람·작업 중 보호 가드 & 0% CPU 이벤트 루프**:
  - `AttachManager::is_address_attached_nonblocking` + `hub` `live && working` 검사로 사용자가 터미널을 열어 보고 있거나 후속 작업 중이면 10분 유예.
  - 기존 `orchestrator.rs` Task 3 이벤트 루프에 통합하여 대기 대상이 없을 때 0% CPU 슬립 유지, 비블로킹 `AtomicBool` 가드로 형제 `Reviewing` 잡 모니터링 무지연 유지.
- **UI**: Zen/Review-Only 설정 3옵션 + `TeamReviewSettingsBridgeCard` 요약 + 검증 완료 `ready_for_ack` 카드 전용 조건부 60초 틱 카운트다운 칩(`약 N분 후 자동 확인`) + Diagnostics `Auto Acked` 배지.

### Workstream 2 (폭탄 #1) — `jjdr:team-worktrees-dirty` 증폭 루프 & `git.exe`/디스크 폭풍 제거
- 순수 인메모리 `get_worktree_meta` IPC 신설 (`projects.rs`, `commands/system.rs`, `tauriTeamBridge.ts`)로 `loadPersistedBundle()` 제거(3 JSON 디스크 재기록 + `team_poller` 강제 기상 차단).
- `useHerdrSync.ts` `runTeamDirtyRefresh`에 백그라운드 지연·`worktreeRefreshInFlightRef` 공유·JSON 시그니처 비교 통합.
- `appStoreHelpers.ts::isSameWorktreeMetaEntry`로 `mergeWorktreeMeta` 무변경 시 참조 유지.
- `events.rs` + `projects.rs::invalidate_doc_version_if_newer`로 자기 자신의 `doc.set` 에코에 의한 `doc_versions` 캐시 자가 무효화 차단, `launcher.rs` 중복 `save_worktree_meta` 제거.
- `git/worktree.rs`: 임시 자동 리뷰 워크트리(`-rev-pr*`)의 `inspect_worktree_changes` 스킵 + `remove_dir_in_background` `Semaphore(1)` 직렬화·비동기 `try_exists`·`rd /s /q` 60초 타임아웃/`kill_on_drop(true)`.

### Workstream 3 (폭탄 #2) — `early_frames` 512MB 누수 · `pending` 타임아웃 누수 · `hc connect` 고아 제거
- `herdr/client.rs` `EarlyFrameBuffer`: 전역 8MiB 상한(`MAX_TOTAL_EARLY_BYTES`), 채널당 4MiB/4096프레임, 10초 TTL 자동 축출(`prune_expired`).
- `PendingRpcGuard` (`std::sync::Mutex` + RAII `Drop`)로 외부 타임아웃(`preview.rs` 1.5s 등) 취소 시 `pending` 엔트리 즉시 동기 제거.
- `connect_inner` `.kill_on_drop(true)` 및 reader 종료 시 `active_r.child` 명시 종료.

### Workstream 4 (폭탄 #3) — `keep: true` 만료 종료 터미널 8초 무한 루프 제거 & `terminal.rm` 회수
- `herdr/state_gc.rs`: `resolve_non_live_finished_ms`, `is_finished_terminal_expired` 추가.
- `herdr/events.rs::sync_terminals_now`: 이미 만료된 비-live 터미널은 재삽입·`removed_terminals` 중복 발행 없이 건너뛰고, 동기화당 최대 4건 `terminal.rm`(800ms 타임아웃)으로 `herdr-core` 메모리 실제 회수.

### Workstream 5 (폭탄 #4) — XTerm WebGL→DOM 영구 강등 & 빠른 전환 `prevChannel` 누수 수정
- `src/utils/xtermRecovery.ts`: `display: none` 복귀 직후 `zero_size` 감지 시 `fitNow()`를 먼저 실행해 캔버스 크기를 복구한 뒤 재검사하여 오탐 DOM 영구 강등 차단.
- `src/hooks/useXtermSession.ts`: `prevChHandedOff` 추적 + effect cleanup에서 미인계 `prevCh` 즉시 `detachTerminal` 호출 및 fire-and-forget IPC `.catch(() => {})` 보강.

## 3. 검증 기준
- `cd src-tauri && cargo test` PASS
- `npm run test` PASS
- `npm run check:perf` PASS (전 파일 900줄 이하 포함)
- `npm run check:map` PASS
- `npm run build` PASS
