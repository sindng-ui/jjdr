# JJDR v0.7.0 및 전체 성능 최적화 · 엣지 케이스 보강 구현 계획서

> **작성일**: 2026-12-06  
> **대상**: 커밋 `dff1000ddb3f563fd88a3aca980aadf296647842` (v0.7.0 Companion Rail · Quick Reply · Living Pill) + 프로젝트 전체(FE/Rust) + 엣지 케이스 + 추가 제안 3건 통합  
> **목표**: CPU · RAM · Re-render 병목 제거, 백그라운드 `~0% CPU` 절전 복원, 장기 실행 메모리 상한 완결, 900줄 상한 사전 예방, 기존 동작 무회귀(Zero Regression)

---

## 0. 범위 및 설계 원칙

1. **Zero-Regression 원칙**: 기존 UI/UX 동작, 단축키, XTerm 스트리밍, Gemini/Codex 상태 머신, Team Auto-Review 플로우를 100% 보존합니다.
2. **성능 가드레일 준수**: `important/performance_guidelines.md` 및 `docs/PERFORMANCE_GUIDELINES.md`의 모든 계약(Zero-Blur, 900줄 상한, 구독 격리, Bounded Memory, BG 절전)을 만족하고 자동 테스트(`npm run check:perf`)를 확장합니다.
3. **900줄 선제 방어**: 현재 850줄을 넘는 수정 대상 파일(`events.rs` 867줄, `useAppStore.ts` 851줄)은 기능을 덧붙이기 전에 먼저 순수 모듈로 분리하여 여유 공간을 확보합니다.

---

## Phase 1. v0.7.0 (`dff1000d`) P0/P1 핫픽스 · Living Pill 유휴 RAM 회수 · Re-render 격리

### 1-1. `useLivingPillSync.ts` — 오버레이 OFF 시 IPC 폭주 차단 & 프리-시그니처 스킵 `[P0]`
- **수정 파일**: `src/hooks/useLivingPillSync.ts`
- **변경 내용**:
  - `wasEnabledRef`를 추가해 `enabled`가 `true → false`로 전환될 때 **딱 1회만** `hideBgOverlay(true)`를 호출합니다.
  - `useAppStore.subscribe` 초입에서 `!enabled && !prevApp.enabled`이면 `allSessions` 비교 및 `syncNow()` 자체를 즉시 return(0-cost skip)합니다.
  - `enabled && mainInBackground`일 때도 `buildLivingPillPayload`를 바로 호출하지 않고, 1차 경량 프리-시그니처(`globalCounts`, `top` 후보의 `address/bucket/turn/status_ms`, `authoredReviews.length`, `autoReviewJobs` active 수, `timeoutAlerts[0]?.id`, `position`, `theme`)를 먼저 비교해 변동 없을 시 스킵합니다.
  - `pill` 모드에서 단순 `running_items`의 `digest`/`elapsed`만 바뀌는 경우는 과도한 IPC를 막기 위해 최소 1,500ms 스로틀을 적용합니다.

### 1-2. `overlay.rs` & `store/overlay.rs` — 중복 Win32 호출 제거 · 축소 레이스 해결 · 유휴 WebView2 자동 해제(제안 #1) `[P1]`
- **수정 파일**: `src-tauri/src/commands/overlay.rs`, `src-tauri/src/store/overlay.rs`, `src-tauri/src/lib.rs`, `src/components/overlay/BgOverlayToast.tsx`, `src/components/overlay/LivingPillAlertCard.tsx`, `src/types/domain.ts`, `src/index.css`
- **변경 내용**:
  1. **Z-order 판별 중복 제거**: `show_bg_overlay`에서 두 번째 `is_main_visible_to_user(&app)` 호출은 `bg-overlay` 창을 **신규 생성(`None` 분기)했을 때만** 실행합니다.
  2. **Win32/DWM 무변경 스킵**: `AppState`에 직전 적용 상태(`bg_overlay_applied: Mutex<Option<(bool, String, String)>>` — `(visible, mode, position)`)를 유지해, 이미 표시 중이고 `(mode, position)`이 동일하면 `set_size`/`set_position`/`SetWindowLongW`/`set_always_on_top`/`show`를 건너뛰고 `emit_to("jjdr:bg-overlay-update")`만 전송합니다.
  3. **축소 버튼·타이머 만료 레이스/깜빡임 제거**:
     - `LivingPillAlertCard`에서 축소 버튼 클릭 시 창을 숨기는 `dismiss_bg_overlay` 대신, 새 커맨드 또는 파라미터 `collapse_only: Option<bool>`로 창을 숨기지 않고 바로 `pill` 리사이즈 + `jjdr:overlay-dismissed`만 통지합니다.
     - 10초 `alert → pill` 타이머 만료 시 `main`이 불필요한 `show_bg_overlay`를 1회 더 쏘지 않도록 `useLivingPillSync`에서 이미 `pill`로 전환된 `sig`를 동기화합니다.
  4. **`low_power_animations` 연동**: `BgOverlayPayload`에 `low_power_animations: bool` 필드를 추가하고, `BgOverlayToast`가 `document.documentElement.dataset.jjdrIdle = payload.low_power_animations ? "true" : ""`를 반영하며, `src/index.css`에서 `:root[data-jjdr-idle="true"] .jjdr-overlay-beacon`을 일시정지합니다.
  5. **`BgOverlayToast` `expanded` 드로어 보호 & 콜백 안정화**: `applyPayload`에서 새 `mode === "alert"`로 전환된 경우에만 `localModeOverride`를 초기화하고, `pill` 카운트 업데이트 시에는 사용자가 열어둔 `expanded` 드로어를 닫지 않습니다. 자식 콜백은 `useCallback`으로 고정합니다.
  6. **[제안 #1] Living Pill 유휴 보조 WebView2 자동 파괴(RAM ~50~100MB 회수)**:
     - 메인 창이 포그라운드로 복귀해 `hide_overlay_window`가 호출될 때, `bg_overlay_gen` 세대 토큰과 함께 **5분(300초) 유휴 파괴 타이머**를 `tokio::spawn`합니다.
     - 5분 동안 다시 백그라운드로 전환되지 않아 세대 토큰이 그대로이고 창이 숨김 상태면 `destroy_overlay_window`를 호출해 보조 WebView2 렌더러 프로세스 RAM을 자동 회수합니다. (다시 백그라운드로 갈 때 `show_bg_overlay`가 투명하게 재생성)

### 1-3. Companion Rail · Radar · TopBar Re-render 격리 & 가드레일 확장 `[P1/P2]`
- **수정 파일**:
  - `src/components/rail/CompanionActiveList.tsx`
  - `src/components/rail/CompanionNowCard.tsx`
  - `src/components/rail/CompanionReviewsStrip.tsx`
  - `src/components/layout/TopBarPrPulse.tsx`
  - `src/components/board/RadarBoardView.tsx`
  - `src/components/board/RadarGlanceStage.tsx`
  - `src/components/shared/QuickReplyBar.tsx`
  - `src/utils/performanceContracts.test.ts`
- **변경 내용**:
  - `CompanionActiveList`: 행 아이템을 `CompanionActiveRow = React.memo(...)`로 분리해 변경된 1개 세션만 리렌더되게 격리.
  - `RadarBoardView`: `handleSoloToggle` 내부에서 `useAppStore.getState().computed.matrixLanes`를 읽어 `useCallback(..., [])`로 안정화 → 모든 `RadarProjectNest`의 `React.memo` 복원. `usePointerReorder`의 `onReorder`도 `useCallback`으로 고정.
  - `CompanionNowCard` & `RadarGlanceStage`: `<QuickReplyBar onOpenTerminal={...} />`에 넘기는 인라인 화살표 함수를 `useCallback`으로 고정.
  - `QuickReplyBar`: `useEffect(() => { setDraft(""); }, [session.address])` 추가해 카드 전환 시 이전 초안이 남는 엣지 케이스 수정.
  - `TopBarPrPulse` & `CompanionReviewsStrip`: `teamEnabled === false`일 때 고정 모듈 상수(`EMPTY_REVIEWS`, `EMPTY_JOBS`)를 반환해 불필요한 구독 제거(가이드라인 2.8 준수).
  - `performanceContracts.test.ts`: `strictDirs`에 `src/components/rail`, `src/components/overlay` 추가해 향후 v0.7.0 폴더에서도 정적 성능 계약을 자동 강제.

---

## Phase 2. 장기 실행 RAM 누수 차단 · 백그라운드 절전 완결

### 2-1. Rust 백엔드 `CodexScreenState` GC · 락 최적화 · `preview.rs` 큐/캐시 개선 `[P1/P2]`
- **수정 파일**: `src-tauri/src/herdr/state_gc.rs`, `src-tauri/src/herdr/events.rs`, `src-tauri/src/herdr/preview.rs`, `src-tauri/src/git/worktree.rs`, `src-tauri/src/commands/worktrees.rs`
- **변경 내용**:
  - `evict_expired_finished_in_maps`에 `codex: &mut CodexScreenState`를 추가(또는 별도 동기 정리 호출)해 `finished` 5분 경과 터미널 제거 시 `codex.remove_terminal(addr)`를 함께 실행합니다.
  - `events.rs` `sync_terminals_now`에서 `codex_state.read()`와 `previews.read()`를 `for mut t in terms` 루프 바깥에서 **1회만** 획득하도록 정리합니다.
  - `preview.rs`:
    - `last_fetched`/`last_raw_sig`가 `MAX_HASH_CACHE_ENTRIES(200)` 초과 시 전체 `.clear()` 대신 오래된 절반을 제거(Eviction)해 캐시 미스 스파이크를 방지합니다.
    - `TerminalStateHub`의 `request_preview` / `request_preview_urgent`에 경량 `pending` 중복 억제(`Mutex<HashSet<String>>` 또는 `preview.rs` 수신 측 drain dedupe)를 적용해 `herdr-core` 일시 지연 시 동일 주소가 무한 누적되는 엣지 케이스를 차단합니다.
  - `git/worktree.rs`: 프로젝트 초입 `git worktree list` / `git branch --merged`도 `git_inspect_semaphore()`를 공유해 10+ 프로젝트 동시 스폰을 방지합니다.

### 2-2. Frontend Store · Notifier · Canvas 백그라운드 절전 및 상한 완결 `[P2]`
- **수정 파일**: `src/store/useAppStore.ts`, `src/hooks/useReviewCommentNotifier.ts`, `src/hooks/useTrackBPrDetector.ts`, `src/components/zen/ZenChillBackdropCanvas.tsx`
- **변경 내용**:
  - `useAppStore.ts`:
    - `setComputed`: `reconciled === state.computed ? state : { computed: reconciled }`로 무변경 시 Zustand 구독자 0회 알림 보장.
    - `finishWorktreesRemovingBatch`: 단건 삭제(`finishWorktreeRemoving`)와 동일하게 `autoMissionByWorktree`, `lastAgentByWorktree`, `worktreeMeta`에서 삭제된 경로를 정리.
    - `worktreeMeta`(상한 400), `worktreeOrderByProject`(상한 100), `queuedPrompts`(세션당 20개 / 총 200세션) 유계 상한 적용.
  - `useReviewCommentNotifier.ts`:
    - React 훅 구독(`useAppStore((s) => s.authoredReviews)`)을 제거하고 `useAppStore.subscribe` 기반 zero-rerender imperative 훅으로 전환(가이드라인 1.1 준수).
    - `seenRef` `Map`에 상한(`MAX_SEEN_VERDICTS = 400`) 적용.
    - `sendBackgroundNotifications`에서 오버레이 표시 시 `buildLivingPillPayload`와 동일한 공통 필드(`mode: "alert"`, `running_count`, `running_items`, `review_items`, `low_power_animations`)를 채워 Living Pill 상태를 덮어쓰지 않게 정합화.
  - `useTrackBPrDetector.ts`: `inspectedRef` `Set`에 상한(`MAX_INSPECTED_PRS = 500`) 적용.
  - `ZenChillBackdropCanvas.tsx`: `soundActive`일 때 `bgPowerSave && mainInBackground`이면 `engine.setPaused(true)` 및 `slowTimer`(800ms) 중단, 포그라운드 복귀 시 즉시 재개.

---

## Phase 3. 대규모 세션 Worker 파이프라인 고도화 · `liveDigest` 사전 계산(제안 #2)

### 3-1. [제안 #2] Worker-safe `liveDigest` 1회 사전 계산 & UI 전 영역 O(1) 재사용 `[P1]`
- **신규 파일**: `src/utils/liveDigest.ts` (스토어/Tauri 의존성 없는 순수 모듈 — Web Worker에서 안전하게 import 가능)
- **수정 파일**: `src/types/domain.ts`, `src/utils/quickReply.ts` (re-export 호환 유지), `src/workers/dashboardLogic.ts`, `src/workers/dashboardIncremental.ts`, `src/utils/reconcileDashboard.ts`, `src/components/board/RadarWorktreeRow.tsx`, `src/components/zen/ZenRunningMissionCard.tsx`, `src/components/rail/CompanionActiveList.tsx`, `src/utils/bgOverlay.ts`
- **변경 내용**:
  - `EnrichedSession`에 `liveDigest?: string | null` 필드를 추가하고, `dashboardLogic.ts`와 `dashboardIncremental.ts`에서 `previewLines`가 갱신될 때 **Worker 스레드에서 딱 1회만** 계산합니다.
  - UI 4곳(`RadarWorktreeRow`, `ZenRunningMissionCard`, `CompanionActiveList`, `bgOverlay`)은 `session.liveDigest`를 O(1)로 바로 읽어 정규식 중복 실행을 `0회`로 줄입니다(하위 호환용 fallback 유지).

### 3-2. `patch_previews` 경량 델타 프로토콜 & 백그라운드 워커 절전 `[P1]`
- **수정 파일**: `src/workers/dashboardIncremental.ts`, `src/workers/dashboardWorker.ts`, `src/hooks/useDashboardWorkerSync.ts`, `src/utils/reconcileDashboard.ts`, `src/store/useAppStore.ts`
- **변경 내용**:
  - `patch_previews`에서 버킷/상태 변화 없이 `previewLines`만 바뀐 경우, Worker가 4중 복제된 `DashboardWorkerResult` 전체를 Structured Clone하지 않고 **경량 델타 응답**(`{ id, kind: "preview_delta", updates: Record<string, { previewLines: string[]; liveDigest: string | null }> }`)을 반환합니다.
  - 메인 스레드의 `applyPreviewDelta(prevComputed, updates)`가 변경된 주소의 `EnrichedSession`만 O(변경 수)로 교체하고 미변경 lane/cell/bucket 참조를 100% 그대로 보존합니다(30~100세션에서 매 280ms Structured Clone 및 GC 90%+ 절감!).
  - `useDashboardWorkerSync.ts`:
    - `mainInBackground === true && !(settings.bg_overlay_enabled ?? false)` 상태에서는 `patch_previews` 디스패치를 일시 정지(defer)하고, 포그라운드 복귀 시 보류된 최신 프리뷰를 1회 즉시 동기화합니다.
    - `compute_delta`에서 `previews` 변경 시 전체 맵 대신 `changedPreviews` 델타를 전달해 불필요한 전체 프리뷰 복사도 제거합니다.

### 3-3. `ZenModeView.tsx` 구독 분리 `[P1]`
- **수정 파일**: `src/components/zen/ZenModeView.tsx`
- **변경 내용**:
  - `const byBucket = useAppStore((s) => s.computed.byBucket)` 대신 `needsYou` / `ready` / `running`을 필요한 범위에 맞게 세분화하고, `matrixLanes`는 `zenModeTab === "dispatch"` 또는 실제 필요한 요약 시그니처(`useShallow` 원시 문자열 또는 조건부 셀렉터)로 분리해 Inbox/Reviews 탭에서 running AI 출력마다 790줄 `ZenModeView`가 280ms마다 통째로 리렌더되는 현상을 차단합니다.

---

## Phase 4. 900줄 임박 파일 안전 선제 리팩토링(제안 #3) · APP_MAP & 성능 가이드라인 동기화 · 전수 검증

### 4-1. [제안 #3] 수정 대상 850줄+ 파일 무회귀 안전 분리 (Zero-Regression Protocol)
이번 패치에서 수정이 들어가는 두 핵심 파일은 900줄 임계치에 매우 근접하므로 아래 **안전 분리 프로토콜**에 따라 리그레션 없이 먼저 분리합니다:
- **안전 분리 원칙**:
  1. **순수 이동(Pure Extract) 선행**: 로직 수정과 파일 이동을 절대 섞지 않고, 먼저 코드만 그대로 분리한 뒤 기존 모듈에서 `pub use` / `export { ... }` re-export를 100% 유지해 외부 호출부 및 기존 테스트의 import 경로 변경을 0건으로 유지합니다.
  2. **분리 직후 중간 게이트 검증**: 분리 직후 바로 `cargo test` / `npm run test` / `npm run build`를 실행해 기존 테스트 100% 통과를 확인한 다음 기능/성능 패치를 진행합니다.
- **분리 대상 (수정 파일 2건 한정)**:
  1. **`src-tauri/src/herdr/events.rs` (867줄 → ~640줄)**:
     - `spawn_herdr_supervisor`, `run_subscribe_session`, `extract_address`를 **`src-tauri/src/herdr/supervisor.rs`** 로 순수 이동하고 `events.rs`에서 `pub use super::supervisor::spawn_herdr_supervisor;`로 기존 Export 100% 유지.
  2. **`src/store/useAppStore.ts` (851줄 → ~680줄)**:
     - 순수 헬퍼(`capRecordEntries`, `isSameHealth`, `normalizeWorktreeMetaEntry`, `indexAuthoredReviews`, `normalizePromptPresets`, `DEFAULT_PROMPT_PRESETS`, `DEFAULT_SETTINGS`, `EMPTY_COMPUTED`, `applyPreviewDelta`)를 **`src/store/appStoreHelpers.ts`** 로 순수 이동하고 `useAppStore.ts`에서 re-export 유지.
- *(미수정 파일인 `parser.rs` 871줄, `AttachedTerminalDrawer.tsx` 861줄, `tauriBridge.ts` 855줄은 무회귀 안전성을 위해 이번 패치에서 건드리지 않습니다.)*

### 4-2. 성능 가이드라인 문서 업데이트 (교훈 영구화)
구현 및 검증 완료 후 이번 감사·개선에서 얻은 핵심 교훈을 **`important/performance_guidelines.md`** 와 **`docs/PERFORMANCE_GUIDELINES.md`** 에 영구 반영합니다:
- **신규 실전 교훈 등록**:
  1. 비활성 기능(예: `bg_overlay_enabled: false`)은 `subscribe` 초입에서 0-cost 즉시 스킵하고, `true → false` 전환 시에만 1회 정리 IPC 호출.
  2. 보조 WebView2 오버레이는 동일 `(visible, mode, position)` Win32/DWM 호출 스킵, `low_power_animations` 연동, 포그라운드 유휴(5분) 자동 파괴로 RAM 회수.
  3. `useCallback` deps에 스트리밍 컬렉션(`matrixLanes` 등)을 넣지 말고 `getState()`를 사용하며, 리스트 행은 `React.memo` 컴포넌트로 격리.
  4. 신규 UI 폴더 신설 시 `performanceContracts.test.ts`의 `strictDirs`에 필수 등록하고, Worker `patch_previews`는 경량 델타 + 사전 계산(`liveDigest`) 유지.
- **영구 메타 규칙 추가**: 향후에도 성능 감사·최적화·버그 수정 과정에서 새로운 성능 교훈을 얻을 때마다 **반드시 `important/performance_guidelines.md`와 `docs/PERFORMANCE_GUIDELINES.md`를 함께 업데이트**하도록 명시.

### 4-3. APP_MAP 업데이트 & 전수 검증
- 신규 파일(`src/utils/liveDigest.ts`, `src/store/appStoreHelpers.ts`, `src-tauri/src/herdr/supervisor.rs`)과 변경 인터페이스를 아래 하위 맵에 반영합니다:
  - `docs/app_map/backend_core.md`
  - `docs/app_map/frontend_core.md`
  - `docs/app_map/frontend_views.md`
  - `docs/app_map/frontend_zen.md`
- **신규/보강 테스트**:
  - `src/hooks/useLivingPillSync.test.ts` (또는 유틸/계약 테스트): `bg_overlay_enabled: false` 시 `hideBgOverlay` 0회 반복 호출 검증
  - `src/workers/dashboardIncremental.test.ts`: `preview_delta` 경량 패치 + `liveDigest` 사전 계산 + 미변경 참조 100% 보존 검증
  - `src/utils/performanceContracts.test.ts`: `rail`/`overlay` 디렉토리 구독 격리 계약 추가
  - `src-tauri/src/herdr/state_gc.rs`: `CodexScreenState` 동시 GC 단위 테스트
  - `src-tauri/src/store/overlay.rs`: `low_power_animations` 직렬화 및 상태 변화 스킵 로직 테스트
- **최종 전체 검증 명령 & 결과 기록** (`docs/test_results_2026-12-06_perf_v0_7_0_audit.txt`):
  1. `npm run check:perf`
  2. `npm run test`
  3. `npm run build`
  4. `cargo test --manifest-path src-tauri/Cargo.toml`
  5. `npm run check:map`
  6. 900줄 초과 파일 0건 및 변경 코드 성능 재점검
