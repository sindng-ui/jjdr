# JJDR 전 시나리오 성능 하드닝 구현 계획서 (2026-12-14)

> **목표**: 단축키 입력·화면 전환 체감 지연(150~600ms+) 해소, 리렌더 폭풍 제거, 백그라운드/모니터 OFF 절전 3중 버그 수정, Rust 파이프/Git/파일 인덱스 안정화 및 4대 고도화 아이디어(2-Stage Instant Terminal Switch, Perf HUD INP/Long-Frame 계측, 주력 뷰 Keep-Alive + 비활성 구독 정지, 대형 Markdown Web Worker 파싱)를 **기존 기능 리그레션 없이** 안전하게 구현합니다.
>
> **필수 가드레일**: 모든 소스 파일 `<= 900`줄 유지, Zero-Blur 절대 유지, `npm run check:perf` / `vitest` / `tsc` / `vite build` / `cargo test` / `cargo check` / `check:map` 전수 통과.

---

## 단계별 실행 계획

### Step 1 (Phase A-1): 단축키 · 스토어 배치 · 리플로우/CSS 즉시화 · 엣지 케이스 수정
- `src/store/uiStoreTypes.ts`, `src/store/useUiStore.ts`: 핫 세터 동일값 조기 리턴, `selectCardAndAttach(...)` 원자 배치 액션 도입, `collapsedProjects` 100건 상한.
- `src/utils/shortcutActions.ts`: `readBoardCardNodes()` 활성 뷰 스코핑(`[data-jjdr-view-active='true']`), `readBoardCards()` 잔존 4곳 교체, 키보드/클릭 `scrollIntoView` → `behavior: "auto"`, Queue 탐색 스크롤 연동, `openOrLaunchCard` in-flight 실행 락 도입.
- `src/hooks/useGlobalShortcuts.ts`, `src/utils/codeShortcutHelpers.ts`, `src/utils/modalGuard.ts`: 비탐색 단축키 `e.repeat` 가드, `Ctrl+Shift+D` 단일 호출, `WorkspaceSearchModal` 내 `Alt+W` 충돌 해제, `BatchTeardownModal` `Esc`/`modalGuard` 등록.
- CSS/리플로우/드래그: `RadarWorktreeRow`/`ExternalShellTray` 보더 폭 `1.5px` 고정 및 비퇴장 시 CSS Grid 래퍼 제거, `transition-all`/`box-shadow` 160ms/`SlidingPillTabs` `width` 애니메이션/`will-change: transform` 제거, `jjdrWtNewGlow` 경량화 및 `data-jjdr-idle="true"` 일시정지, `teardownUiCleanup.ts` `pruneTabSplits` 단일 호출, `usePointerReorder.ts` `scroll` 무효화 범위 한정.

### Step 2 (Phase A-2 + 아이디어 #1): 2-Stage Instant Terminal Switch · 30초 드로어 유예 확대 · 0-Rerender 리사이즈
- Rust (`src-tauri/src/herdr/attach_mgr.rs`, `src-tauri/src/commands/attach.rs`): Primary/Split 슬롯별 독립 세대 취소 토큰(`keep_existing`에서도 구버전 즉시 드롭), `prev_channel` 단일 IPC 결합 detach+attach, `history_lines_override` 지원, 초기 버스트 대기 `32ms → 12ms` 단축.
- Frontend (`src/utils/xtermStageSwitch.ts`, `src/services/tauriAttachBridge.ts`, `src/hooks/useXtermSession.ts`, `src/utils/xtermInteraction.ts`, `src/hooks/useDrawerResize.ts`, `src/components/terminal/AttachedTerminalDrawer.tsx`, `SplitShellPane.tsx`, `useDrawerWorkspaceSlots.ts`, `src/App.tsx`):
  - 적응형 디바운스(첫 전환 0ms, 140ms 이내 연타만 55ms), Stage 1 빠른 350줄 부착 → 정상 버퍼 상단 스크롤 도달 또는 헤더 버튼 클릭 시 Stage 2 전체 히스토리 자동 승격, Reveal Gate `16ms/110ms/50ms` 튜닝.
  - `inFlightWritesRef` 세대 가드, `writeQueueRef` 4MB 안전 상한, IME 타이머·포인터 선택 `blur` 정리.
  - `useDrawerResize.ts` 분리(직접 DOM 폭/비율 조작 + `pointerup` 1회 커밋), `SplitShellPane` `ratioKey` 제거, `App.tsx` 30초 드로어 유예를 일반 닫기/`Ctrl+4`까지 확대(숨김 시 PTY 즉시 detach, WebGL 30초 보존).

### Step 3 (Phase B + 아이디어 #3): Re-render 제거 · `useRelativeTimeTick` 수정 · 주력 뷰 Keep-Alive · 워커 동기화
- `src/hooks/useRelativeTimeTick.ts`: `enabled === false` 시 고정 상수 `0` 반환(tearing 원천 차단).
- `src/hooks/useActiveStoreValue.ts` + `src/App.tsx`: `Radar`/`Queue` Keep-Alive(방문 후 `hidden` 유지 + 비활성 시 구독 정지, Companion 60초 체류 시 해제), `AppModals` 모달별 독립 `<Suspense>`.
- Radar/Queue: `RadarFilterBanner`/`RadarBulkActionBar` 분리, `RadarBoardView`/`RadarWorktreeRow`/`RadarProjectNest`/`ExternalShellTray`/`SessionCard` 액션 구독 제거 + `useShallow` 통합, `RadarGlanceStage` `computedStructureToken` `WeakMap` O(1) 조회 + `globalCounts` 격리, `radarAutoReview.ts` 캐시 보존, `QuickReplyBar` 안정 메모, `AttentionBoard` 개별 버킷 구독.
- Zen/Reviews/Companion: `ZenDispatchView` `computedStructureToken` 전달 + 570ms 타이머 언마운트 정리 + 80ms 검색 디바운스, `useZenDispatchMonitor` 할당 제거, `ZenModeView`/`zenChillOverview` 280ms 정규식 재실행 차단, `ZenReviewsView` 5초 캐시·원시 셀렉터·완료 목록 30건 단계 표시 & `Clear Filtered` 동시성 4 제한, `CompanionActiveList` `scrollHeight` 리플로우 & `width` 애니메이션 제거, `useCompanionWindowMode` 타이머 취소, `useTrackBPrDetector`/`useAutoRerequestWatcher`/`useAutoReviewTimeoutNotifier` 최적화.
- `useDashboardWorkerSync.ts` + `useAppStore.ts`: 사용자 필터 80ms 우회, `tick_elapsed`↔`compute_delta` `reqId` 침묵 드롭 방지, `manualAckSeq` 분리(자동 `working` 정리 2초 디바운스, 수동 ack 250ms 디바운스).

### Step 4 (Phase C + 아이디어 #4): 모니터 OFF/Living Pill 3중 버그 · Rust 하드닝 · 대형 Markdown Worker · 뷰어 최적화
- `src/main.tsx`: `App` `React.lazy` 분리(`?overlay=1` 20~40MB 절감).
- `useHerdrSync.ts` (`forceFromNative` + 트레이 스로틀 + dirty 쿨다운), `window_bounds.rs` (`team_poller` BG 통보 + 비동기 emit), `overlay.rs` (모니터 OFF/잠금 차단 + 중복 hide 스킵), `useLivingPillSync.ts` (듀얼모니터 2.5초 백오프).
- Rust: `preview.rs` 제한 병렬(Semaphore 3 + 1.5s 타임아웃 + 대용량 `spawn_blocking`), `events.rs` 락 분리, `supervisor.rs` 오프라인 `notify_dirty()` + `line_buf.shrink_to`, `client.rs` `ensure_daemon` 10s 타임아웃, `projects.rs` `ui_save_lock` + atomic rename, `git/inspect.rs` `run_git` 20s 타임아웃/`kill_on_drop`, `file_matcher.rs`/`file_index.rs` 세마포어·`Arc` 델타·base inflight 분리, `orchestrator.rs`/`monitor.rs` 맵 상한/정리 & idle 선검사, `commands/update.rs` `emit_to("main")` + 클라이언트 재사용, `useUpdateChecker.ts` 체크 후 구독 해제.
- `zenChillAudio.ts` `AudioContext` 홀드 리크 수정.
- **대형 Markdown Web Worker**: `markdownCompileCore.ts` + `markdownWorker.ts` + `markdownWorkerClient.ts` (>= 32KB Worker 오프로드, 60초 유휴 자동 종료) + `MarkdownViewerModal.tsx` 취소 가드·`IntersectionObserver` 이미지 동시성 4 + `MermaidBlock.tsx` 지연 렌더·ref 직접 `transform` 팬/줌.
- `dirtyFilesCache.ts` + `DocTerminalLeftPane.tsx` 홈 픽커 CSS-hidden 유지, `CodeViewerModal`/`useCodeViewerFind`/`useCodeViewerTabs`/`useResizableModalWidth`, `WorkspaceSearchModal`/`Row`, `QuickFileModal`, `CommandPalette`, `SettingsModal`, `StandaloneShellFavoriteModal` 최적화.

### Step 5 (아이디어 #2): `PerfProfilerHud` 실시간 INP & Long-Frame(>50ms) 계측
- `src/utils/perfMetrics.ts`, `src/utils/perfHudProbes.ts`, `src/components/shared/PerfProfilerHud.tsx`: HUD 닫힘 시 0-cost, 오픈 시 `keydown → double-rAF` Input-to-Paint(p50/p95/last) 및 >50ms Long Frame 카운터 표시·JSON 스냅샷 포함.

### Step 6 (Phase D): 성능 계약 · 단위 테스트 · 문서/APP_MAP 동기화 · 구 계획 아카이브 · 전수 검증
- `performanceContracts.test.ts` `adeDirs` 경로 수정 + 신규 계약 추가, 신규 UT 4종 + Rust UT 추가.
- `docs/app_map/*.md`, `important/performance_guidelines.md`, `docs/PERFORMANCE_GUIDELINES.md`, `docs/UI_SCENARIOS.md`, `docs/INTERACTION_AND_SHORTCUT_SPEC.md` 동기화 + `scripts/archive-old-plans.mjs` 실행.
- 전체 테스트·빌드·Rust 체크·맵 검증 결과를 `docs/full_scenario_perf_hardening_test_results_2026-12-14.txt`에 저장.
