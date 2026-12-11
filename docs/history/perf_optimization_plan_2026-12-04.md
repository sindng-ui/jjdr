# jjdr 성능 최적화 및 절전/스크롤백 설정 구현 계획서 (2026-12-04)

> **목표**: 다중 AI 동시 실행 및 장시간 사용 시 발생하는 **불필요한 리렌더링, 백엔드/프론트엔드 CPU 스파이크, 터미널/맵 메모리 누적**을 근본적으로 해소하고, **백그라운드 절전 · 사용자 조절 가능한 성능 설정 · Web Worker 증분 패치/previews 분리**를 안전하게 도입합니다.

---

## 1. 핵심 설계 원칙 & 가드레일

1. **900줄 상한 엄수 및 모듈 분리**
   - 현재 800줄대 파일([useXtermSession.ts](file:///k:/Antigravity_Projects/gitbase/jjdr/src/hooks/useXtermSession.ts), [AttachedTerminalDrawer.tsx](file:///k:/Antigravity_Projects/gitbase/jjdr/src/components/terminal/AttachedTerminalDrawer.tsx), [ZenModeView.tsx](file:///k:/Antigravity_Projects/gitbase/jjdr/src/components/zen/ZenModeView.tsx), [useHerdrSync.ts](file:///k:/Antigravity_Projects/gitbase/jjdr/src/hooks/useHerdrSync.ts))은 수정 전/중에 헬퍼·훅·UI 섹션으로 분리해 어떤 파일도 900줄을 넘기지 않습니다.
2. **Zero-Blur 유지 & 리그레션 방지**
   - `backdrop-blur`/`filter: blur()`를 추가하지 않으며, 기존 Gemini Hook/Layer-2 상태 머신, Auto-Review 안전장치, XTerm DEC-2026 전환, `reconcileDashboardResult` 참조 보존 동작을 깨뜨리지 않습니다.
3. **안전한 상한 제한(Clamping)**
   - 성능 설정(`scrollback`, `attach history`)은 기본값에서 `+/-` 조절을 제공하되, 프론트/백엔드 양쪽에서 안전한 Min/Max 상한으로 클램핑해 과도한 RAM/지연을 원천 차단합니다.

---

## 2. Phase별 상세 구현 계획

### Phase 1: 터미널 Scrollback · Attach History 상한 개선 & 성능 설정 (`+ / -` 조절)

1. **기본값 & 안전 상한 스펙 (`performanceSettings.ts` 신규 유틸 + Rust 정합)**
   - `terminal_scrollback_lines` (XTerm 프론트엔드 스크롤백):
     - **Default**: `20,000`줄 (기존 `100,000`줄에서 80% 축소)
     - **Range**: Min `5,000` ~ Max `50,000`줄 (`+/- 5,000` 스텝 조절)
     - Split Shell 슬롯은 `Math.min(10_000, Math.round(terminal_scrollback_lines * 0.5))`로 자동 스케일링 (최소 `5,000`줄)
   - `terminal_attach_history_lines` (Rust `terminal.attach` 히스토리 요청):
     - **Default**: `10,000`줄 (기존 `20,000`줄에서 50% 축소)
     - **Range**: Min `2,000` ~ Max `20,000`줄 (`+/- 2,000` 스텝 조절)
   - `bg_power_save_enabled` (백그라운드 절전 모드):
     - **Default**: `true`
   - `low_power_animations` (상시 애니메이션 절전):
     - **Default**: `false`
2. **스키마 및 영속화 동기화**
   - [domain.ts](file:///k:/Antigravity_Projects/gitbase/jjdr/src/types/domain.ts): `AppSettings`에 위 4개 필드 추가.
   - [useAppStore.ts](file:///k:/Antigravity_Projects/gitbase/jjdr/src/store/useAppStore.ts): `DEFAULT_SETTINGS` 및 `setSettings`/`setHydratedData` 정규화(클램핑) 반영.
   - [projects.rs](file:///k:/Antigravity_Projects/gitbase/jjdr/src-tauri/src/store/projects.rs): `AppSettings`에 `#[serde(default = ...)]`로 하위 호환 기본값 추가 및 저장 시 클램핑 적용.
3. **터미널 훅 & 백엔드 반영**
   - [useXtermSession.ts](file:///k:/Antigravity_Projects/gitbase/jjdr/src/hooks/useXtermSession.ts): 하드코딩된 `100_000`/`15_000` 대신 `useAppStore`의 `terminal_scrollback_lines`를 읽어 반영. (참고: 라인 수 초과 방지를 위해 키/복사/포커스 유틸은 `xtermInputHandlers.ts` 등으로 분리)
   - [attach.rs](file:///k:/Antigravity_Projects/gitbase/jjdr/src-tauri/src/commands/attach.rs): `ATTACH_HISTORY_LINES` 상수를 기본값(`10_000`)으로 변경하고 `store.get_settings().await`에서 `terminal_attach_history_lines`를 읽어 클램핑(`2_000..=20_000`) 후 `terminal.attach`에 전달.
   - **채널 누수 수정**([attach.rs](file:///k:/Antigravity_Projects/gitbase/jjdr/src-tauri/src/commands/attach.rs#L360)): 스트림 루프 종료 시 `credit_txs`뿐만 아니라 `active_channels`, `last_sizes`, `last_focus`, `typed_prompt_chars`에서도 해당 채널을 정리.
4. **성능 설정 UI (`PerformanceSettingsSection.tsx`)**
   - [src/components/modals/settings/PerformanceSettingsSection.tsx](file:///k:/Antigravity_Projects/gitbase/jjdr/src/components/modals/settings/PerformanceSettingsSection.tsx) 신규 생성 → [GeneralSettingsTab.tsx](file:///k:/Antigravity_Projects/gitbase/jjdr/src/components/modals/settings/GeneralSettingsTab.tsx)에 통합.
   - `-` / `+` 스텝 버튼, 현재값 vs 기본값 표시, "기본값 복원" 버튼, 최대치 상한 안내, 백그라운드 절전·애니메이션 절전 토글 제공.

---

### Phase 2: 백엔드 CPU/메모리 최적화 & 백그라운드(BG) 절전

1. **백그라운드 상태 Rust 공유 & 8초 폴링 완화**
   - [lib.rs](file:///k:/Antigravity_Projects/gitbase/jjdr/src-tauri/src/lib.rs): `AppState` / `TerminalStateHub`에 `main_in_background: AtomicBool` 및 `Notify` 추가. `WindowEvent::Focused(focused)` 이벤트 발생 시 즉시 갱신.
   - [events.rs](file:///k:/Antigravity_Projects/gitbase/jjdr/src-tauri/src/herdr/events.rs):
     - `bg_power_save_enabled == true`이고 `main_in_background == true`일 때 `sync_terminals_now` 주기를 `8초` → `30초`로 자동 완화.
     - 포커스가 복귀(`Focused(true)`)하면 `Notify`로 즉시 1회 `sync_terminals_now` 동기화.
2. **프리뷰 워커(`preview.rs`) 중복 파싱 & 과다 읽기 제거**
   - [preview.rs](file:///k:/Antigravity_Projects/gitbase/jjdr/src-tauri/src/herdr/preview.rs):
     - `terminal.read` 요청 시 `"lines": 0` 대신 `"lines": 120`으로 제한(최신 화면 120줄만 읽어 전송/파싱량 축소).
     - `is_urgent`라도 `last_raw_sig` 해시가 직전과 동일하면 `apply_gemini_screen_fallback`과 `extract_smart_preview_lines` 재실행을 스킵 (`last_raw_sig`에 저장된 이전 해시가 있을 때 동일 시그니처면 0-work 리턴; 단, 첫 요청이나 변경 시에는 정상 처리).
3. **장시간 `finished` 터미널 GC & 폴러 캐시 최적화**
   - [events.rs](file:///k:/Antigravity_Projects/gitbase/jjdr/src-tauri/src/herdr/events.rs): `sync_terminals_now`에서 `finished` 상태로 전환된 후 일정 시간(예: 5분)이 지난 세션은 `terminals`, `previews`, `gemini_state`에서 자동 제거(evict)하고 `removed_terminals`에 추가.
   - [poller.rs](file:///k:/Antigravity_Projects/gitbase/jjdr/src-tauri/src/team/poller.rs):
     - `issue_comments_cache`가 128건을 초과할 때 전체 `clear()` 대신 절반 LRU eviction 적용(관련 ETag도 동시 정리).
     - `jjdr:team-authored-changed` emit 조건을 `if authored_changed`로 좁혀(`any_repo_changed`만으로 무의미한 authored 재인덱싱 방지).
4. **프론트엔드 BG 절전 & CSS 애니메이션 제어**
   - [App.tsx](file:///k:/Antigravity_Projects/gitbase/jjdr/src/App.tsx) / [useHerdrSync.ts](file:///k:/Antigravity_Projects/gitbase/jjdr/src/hooks/useHerdrSync.ts) / [index.css](file:///k:/Antigravity_Projects/gitbase/jjdr/src/index.css):
     - `bg_power_save_enabled && isMainInBackground` 또는 `low_power_animations` 활성 시 `document.documentElement.dataset.jjdrIdle = "true"` 적용 → `.jjdr-dot-pulse`, `.jjdr-run-spinner`, `.zen-orbit-spin` 무한 애니메이션 일시정지.
   - [ZenChillBackdropCanvas.tsx](file:///k:/Antigravity_Projects/gitbase/jjdr/src/components/zen/ZenChillBackdropCanvas.tsx): `isMainInBackground`이거나 모달이 열려 있거나 `low_power_animations`가 켜진 경우 12fps 캔버스 루프 일시정지(정지 프레임 1회만 유지).

---

### Phase 3: Web Worker 증분 Diff / `previews` 분리 (`dashboardWorker.ts` & `useHerdrSync.ts`)

1. **Worker 상태 보유 및 메시지 프로토콜 분리**
   - [dashboardWorker.ts](file:///k:/Antigravity_Projects/gitbase/jjdr/src/workers/dashboardWorker.ts) & [dashboardLogic.ts](file:///k:/Antigravity_Projects/gitbase/jjdr/src/workers/dashboardLogic.ts):
     - Worker 내부에 직전 입력 슬라이스(`terminals`, `previews`, `projects`, `worktreesByProject`, `ackTurns`, `ackedSnapshots`, `queuedPrompts`, `worktreeMeta`, `worktreeOrderByProject`, `stuckMinutesThreshold`, `searchQuery`, `activeGroup`, `selectedProjectId`) 및 직전 계산 결과(`lastResult`)를 캐시.
     - **메시지 1 (`compute_delta`)**: 변경된 키/필드만 전달해 Structured Clone 비용 절감.
     - **메시지 2 (`patch_previews`)**: 오직 `previews`만 바뀐 경우(터미널 상태/워크트리/필터 불변), 전체 `matchProjectAndWorktree`·정렬·그룹핑을 다시 돌리지 않고 `lastResult`의 해당 주소 세션들만 **O(변경된 프리뷰 수)**로 `previewLines`·`digest`·`bucket`(auto_review trust 판정 포함)만 증분 패치!
       - 단, `previewLines` 변경만으로 `bucket`이 실제로 바뀌는 극소수 케이스(예: Auto-Review Trust 해제)가 감지되면 즉시 full `computeDashboard`로 폴백해 100% 정합성 보장.
2. **프론트엔드 디스패치 2단 스로틀 (`useDashboardWorkerSync.ts` 분리)**
   - [useHerdrSync.ts](file:///k:/Antigravity_Projects/gitbase/jjdr/src/hooks/useHerdrSync.ts)에서 Worker 동기화·영속화 로직을 [useDashboardWorkerSync.ts](file:///k:/Antigravity_Projects/gitbase/jjdr/src/hooks/useDashboardWorkerSync.ts)로 분리해 900줄 미만 유지.
   - 구조/상태 변화(`terminals`, `projects`, `worktreesByProject` 등)는 기존 80ms 스로틀(`compute_delta`) 유지, **단순 `previews` 변화는 280ms 스로틀(`patch_previews`)로 분리**해 다중 AI 폭주 시 CPU와 리렌더를 획기적으로 감소.
   - `working → done` 전환 시 실행되는 `scheduleWorktreesRefresh`: 최소 12초 쿨다운 및 직전 호출과 같은 프로젝트/상태일 때 중복 git 스캔 억제.

---

### Phase 4: 불필요한 Re-rendering 차단 & 장시간 메모리/I/O 누수 정리

1. **구독 격리 및 컴포넌트 분리 (리렌더 제거)**
   - [AttachedTerminalDrawer.tsx](file:///k:/Antigravity_Projects/gitbase/jjdr/src/components/terminal/AttachedTerminalDrawer.tsx):
     - 워크스페이스 탭/슬롯 파생 로직을 [useDrawerWorkspaceSlots.ts](file:///k:/Antigravity_Projects/gitbase/jjdr/src/hooks/useDrawerWorkspaceSlots.ts)로 분리(900줄 미만 유지).
     - `allSessions`, `matrixLanes` 전체 구독 대신 `useShallow` 기반의 **현재 attached worktree에 속한 세션·슬롯 정보만** 선별 구독해 다른 워크트리 AI 출력 시 터미널 드로어가 절대 리렌더되지 않게 개선.
     - `TerminalDrawerHeader`와 `TerminalSessionTabs`로 넘기는 `onOpenDiff`, `onPopout`, `onOpenSettings`, `onCloseTab`, `onToggleSplit`, `onOpenFolder`, `onSelectTab`을 모두 `useCallback`으로 안정화.
   - [RadarProjectDock.tsx](file:///k:/Antigravity_Projects/gitbase/jjdr/src/components/board/RadarProjectDock.tsx): `allSessions` 전체 대신 프로젝트별 활성 카운트만 `useShallow`로 비교해 불필요한 리렌더 차단.
   - [RadarGlanceStage.tsx](file:///k:/Antigravity_Projects/gitbase/jjdr/src/components/board/RadarGlanceStage.tsx): `allSessions` 전체 구독 제거 및 선택된 카드가 없을 때(Overview)와 있을 때(Glance) 필요한 데이터만 구독하도록 분리.
   - [SessionCard.tsx](file:///k:/Antigravity_Projects/gitbase/jjdr/src/components/attention/SessionCard.tsx): `attached` boolean selector에서 `allSessions.find()` 순회 제거 (워크트리 매칭 또는 `attachedCardKey` O(1) 비교).
   - [useTrackBPrDetector.ts](file:///k:/Antigravity_Projects/gitbase/jjdr/src/hooks/useTrackBPrDetector.ts): `useAppStore((s) => s.computed.allSessions)` React 구독 제거 → `useAppStore.subscribe` 기반으로 전환해 `AppSyncControllers` 리렌더 0회 달성.
   - [ZenModeView.tsx](file:///k:/Antigravity_Projects/gitbase/jjdr/src/components/zen/ZenModeView.tsx): `pullRatio` state 업데이트로 인한 전체 트리 리렌더 제거(ref/콜백 기반) + 900줄 초과 방지를 위해 액션/애니메이션 훅 분리.
2. **장시간 누적 맵 상한(Pruning) & `saveUiState` 경량화**
   - [useAppStore.ts](file:///k:/Antigravity_Projects/gitbase/jjdr/src/store/useAppStore.ts):
     - `applyBatch`에서 `removed_addresses` 수신 시 `ackTurns`에서도 해당 주소 제거 (`ackTurns` 300개 상한).
     - `autoMissionByWorktree` 상한(최근 150개) 관리.
   - [useUiStore.ts](file:///k:/Antigravity_Projects/gitbase/jjdr/src/store/useUiStore.ts):
     - `zenDismissedStamps`, `zenRecentAckedAt`, `lastSessionByCardKey`에 상한 cap(각 200개) 적용해 오래된 항목 자동 정리.
   - `saveUiState`([useDashboardWorkerSync.ts](file:///k:/Antigravity_Projects/gitbase/jjdr/src/hooks/useDashboardWorkerSync.ts) & [projects.rs](file:///k:/Antigravity_Projects/gitbase/jjdr/src-tauri/src/store/projects.rs)):
     - 프론트에서 직전 저장 payload JSON 문자열과 비교해 동일 시 IPC 호출 생략, 디바운스 `800ms → 2,000ms`로 완화하여 카드/탭 탐색 중 불필요한 디스크/RPC I/O 제거.

---

### Phase 5: 문서/테스트/맵 검증

1. **신규/수정 단위 테스트 작성 및 전체 테스트 실행**
   - 프론트엔드 (`npm run test` - Vitest):
     - `performanceSettings.test.ts`: scrollback/attach history 클램핑, +/- 스텝, default 검증.
     - `dashboardLogic.test.ts`: Worker `patch_previews` 증분 패치 vs full `computeDashboard` 결과 100% 일치 검증.
     - `useAppStore.test.ts` / `useUiStore.test.ts`: `ackTurns` 제거 및 맵 cap pruning 검증.
   - 백엔드 (`cargo test` - `src-tauri`):
     - `preview.rs` 해시 중복 스킵 테스트, `poller_cache` LRU/eviction, `projects.rs` settings 클램핑, `events.rs` finished 터미널 정리 테스트.
   - 빌드 및 타입체크: `npm run build` (`tsc && vite build`), `cargo check`.
   - 테스트 결과를 `docs/test_results_2026-12-04_perf_optimization.txt`에 기록.
2. **APP_MAP 및 docs 정리**
   - 신규/변경된 파일과 인터페이스를 `docs/app_map/*.md`에 반영하고 `npm run check:map` 통과 확인.
   - 7일 경과된 `docs/` 내 과거 plan 문서(`2026-11-26` 이전)를 `docs/history/`로 이동 확인.
