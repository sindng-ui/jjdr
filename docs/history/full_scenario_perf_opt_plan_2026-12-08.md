# JJDR 전수 UI 시나리오 성능 최적화 & 성능 HUD 구현 계획서 (2026-12-08)

> **목표**: 앱 전체 37개 UI 시나리오 전수 감사로 확인된 **4개 Batch(FE 핫패스 · 60fps 조작/XTerm · Zen Chill/뷰어 · Rust 백엔드 RAM/Lock)** 최적화, **치명적 정확성 버그 2건** 수정, **추가 아이디어 2건(경량 성능 HUD + 7일 경과 플랜 자동 정리)**을 **Batch 1개씩 순차 적용 → 매 Batch 검증·리그레션 확인 → 최종 회귀/성능 검증**으로 완료합니다.

---

## 0. 전수 감사 대상 UI 시나리오 마스터 체크리스트 (37개)

- **Phase 0 (부팅/복구/업데이트)**: `S0-1` 엔트리 분기 & 부팅 스플래시, `S0-2` herdr-core 연결 장애 배너, `S0-3` 자동/수동 앱 업데이트(`UpdateModal`)
- **Phase 1 (글로벌 크롬/단축키/출동)**: `S1-1` 프레임리스 상단바 & Status Capsule, `S1-2` 퇴근 자동승인 토글, `S1-3` 좌측 슬림 레일 & 전역 단축키, `S1-4` 전역 Quick Dispatch 팝오버
- **Phase 2 (Radar v2 & Glance)**: `S2-1` 빈 상태/필터 0건, `S2-2` Project Pulse Dock, `S2-3` Project Nest/Solo/ROOT, `S2-4` PR Auto-Review Nest, `S2-5` Worktree Row 탐색/승인/완료/교환, `S2-6` 다중 정리(Bulk Select), `S2-7` 좌우 패인 리사이즈 & 0ms Glance Stage, `S2-8` 독립 Shell Tray & 컨텍스트 메뉴
- **Phase 3 (Attention Queue)**: `S3-1` 4-Tier 우선순위 할 일 인박스 (`AttentionBoard`/`SessionCard`)
- **Phase 4 (터미널 드로어)**: `S4-1` 드로어 열기/빈 상태/리사이즈, `S4-2` 워크스페이스 탭 & 프리셋 바, `S4-3` 세로/가로 배타적 Shell 분할, `S4-4` XTerm 스트리밍/Reveal Gate/IME/WebGL
- **Phase 5 (Zen 모드)**: `S5-1` Zen 상단바, `S5-2` Zen Inbox Hero Card 결재, `S5-3` Zen Dispatch 3-Step 고용·배정, `S5-4` All Clear / Time to Chill(Classic & Scenic), `S5-5` 2D 픽셀/사진 배경 & Chill 사운드, `S5-6` Daily Work Recap 모달
- **Phase 6 (팀 자동 PR 리뷰)**: `S6-1` Zen Reviews 대시보드, `S6-2` Outgoing PR & Push 후 자동 재리뷰, `S6-3` Incoming 자동 리뷰, `S6-4` 수동 요청 & Track B 감지 바, `S6-5` 리뷰어 선택 & 3-Tier 모달, `S6-6` 풀-폭 세부 설정 워크스페이스, `S6-7` 최상위 리뷰/타임아웃 알림 모달
- **Phase 7 (모달/검색/뷰어/설정)**: `S7-1` Command Palette, `S7-2` Quick File Search(`Ctrl+P`), `S7-3` Workspace Search(`Ctrl+Shift+F`), `S7-4` Code Viewer & AST 심볼 점프, `S7-5` Markdown Viewer & Mermaid, `S7-6` Diff/Project/Worktree/Session/Shell 모달군, `S7-7` 4-탭 Settings 모달
- **Phase 8 (Companion Rail)**: `S8-1` Full↔Companion 모핑 & 30초 드로어 유예, `S8-2` NOW/ACTIVE/REVIEWS/Quick Dispatch
- **Phase 9 (백그라운드/절전/Living Pill)**: `S9-1` 백그라운드/모니터 OFF/5분 AFK 절전, `S9-2` Living Pill 오버레이(`?overlay=1`), `S9-3` 백그라운드 감시 훅 5종

---

## 1. 핵심 실행 원칙 & 검증 게이트

- **엄격한 1-Batch 1-검증 규칙**: 각 Batch 완료 직후 아래 명령을 전부 통과해야 다음 Batch로 진입합니다.
  1. `npm run test`
  2. `npm run check:perf`
  3. `npm run check:map`
  4. `npm run build`
  5. `cargo check` & `cargo test` (`src-tauri/`, Rust 변경 포함 Batch 및 최종 검증)
- **900줄 상한 & Zero-Blur 준수**: 모든 신규·수정 파일은 900줄 이하, `blur`/`drop-shadow` 0건 유지.

---

## 2. 추가 아이디어 2건 상세 설계

### A. 내장 경량 성능 HUD / Dev 프로파일러 (`Ctrl+Shift+Alt+P` + Settings 토글)
- `useUiStore.perfHudOpen` (기본 `false`, 메모리 전용) → `false`일 때 DOM·타이머·구독·IPC 0-cost (`React.lazy`).
- `src/utils/perfMetrics.ts`: 활성 시에만 Worker `compute_delta`/`patch_previews` 왕복 지연(ms) 링버퍼(30샘플), `applyBatch` Hz, 스토어 맵 크기, JS Heap, XTerm 활성 수/백로그 기록.
- `src-tauri/src/commands/system.rs` (`get_runtime_perf_stats`) + `src-tauri/src/lib.rs` + `src/services/tauriBridge.ts`: HUD 오픈 시 2초마다 `TerminalStateHub`, `FileIndexStore`, `SymbolIndexStore`, `AttachManager`, `AutoReviewJobStore` 경량 통계 조회.
- `src/components/shared/PerfProfilerHud.tsx` (`React.lazy`, Zero-Blur): 우하단 미니 오버레이 + `[Reset]`/`[Copy Snapshot]` + `PerformanceSettingsSection.tsx` 토글 + `useGlobalShortcuts.ts` `Ctrl+Shift+Alt+P`.

### B. `docs/` 7일 경과 플랜 문서 자동 정리 (`scripts/archive-old-plans.mjs`)
- 오늘(`2026-12-08`) 기준 7일 초과(`<= 2026-12-01`) `*plan*.md`는 이미 `docs/history/`에 정리되어 0건이며, `2026-12-02` 플랜 문서 7건이 내일(`2026-12-09`) 7일에 도달합니다.
- `scripts/archive-old-plans.mjs` + `package.json` `"docs:archive"` 추가(`--dry-run` 지원) 및 `APP_MAP.md` 섹션 4 등록.

---

## 3. Batch별 작업 범위

### Batch 1 — 핫패스 즉시 체감 팩 + 치명 버그 2건
- [x] `src-tauri/src/commands/worktrees.rs`: `teardown_worktrees_batch` `force`/`delete_branch` 인자 반전 버그 수정 + 회귀 UT
- [x] `src-tauri/src/team/monitor.rs`: `idle_with_report` `gh_ok == false` 시 지수 백오프(`15s→30s→60s`) + `tokio::fs::metadata` 비동기화
- [x] `src/store/useAppStore.ts`, `RadarProjectDock.tsx`, `useDrawerWorkspaceSlots.ts`, `ZenModeView.tsx`, `terminalSplit.ts`: `computedStructureToken` 도입으로 `WeakMap` 3곳 100% 히트 복원 + `buildWorkspaceTabSlots` 중복 제거
- [x] `RadarWorktreeRow.tsx`, `TopBarStatusCapsule.tsx`, `CompanionActiveList.tsx`, `bgOverlay.ts`: `liveDigest !== undefined` 수정 (4곳)
- [x] `src/store/useAppStore.ts`, `src/store/useUiStore.ts`, `AttachedTerminalDrawer.tsx`: 무변경 `applyBatch` 조기 반환, 프리뷰 미션 정규식 1,500ms 스로틀 + `full_sync` 캐시 정리, 팀 스냅샷 무변경 가드, `rememberCardSession`/`setAlwaysOnTop` 동등성 가드
- [x] `useDashboardWorkerSync.ts`, `dashboardIncremental.ts`, `dashboardLogic.ts`, `reconcileDashboard.ts`: 30초 `tick_elapsed` 경량 분리, 빈 검색 `searchBlob` 생략, `.sort()` 중복 `normalizePath` 제거, `reconciledByAddr` O(1) 재사용
- [x] `ZenEmptyBriefing.tsx`, `zenChillOverview.ts`, `useAutoRerequestWatcher.ts`, `useTrackBPrDetector.ts`: `WeakMap` 캐시로 `ZenRunningMissionCard` `React.memo` 복구 + 0-alloc 유휴 조기 리턴

### Batch 2 — 60fps 조작감 · XTerm 백프레셔 · 구독 격리 · 성능 HUD & 아카이브 스크립트
- [x] `src/utils/shortcutActions.ts`: `readBoardCardNodes()` 분리로 Radar 1D `↑↓`/단축키 `getBoundingClientRect()` 레이아웃 스래싱 제거
- [x] `useXtermSession.ts`, `xtermInteraction.ts`: O(1) 헤드 커서 dequeue, `inFlightWritesRef >= 2` 백프레셔 게이트, 크기 불변 `fit` 생략 + 타이머 통합 + Alt+Tab `clearTextureAtlas` 제거 + 드래그 `onSelectionChange` 억제
- [x] `RadarBoardView.tsx`, `AttachedTerminalDrawer.tsx`, `SplitShellPane.tsx`, `useResizableModalWidth.ts`, `usePointerReorder.ts`: 리사이즈 드래그 DOM 직접 제어 + `pointerup` 1회 커밋 + `window` capture scroll 리스너
- [x] `App.tsx`, `useFileIndexWarmup.ts`, `useUpdateChecker.ts`, `useGlobalShortcuts.ts`: `AppSyncControllers` 0-rerender + AFK 5초 스로틀 + 알림 모달 2종 조건부 마운트 + 일반 입력 조기 리턴
- [x] `RadarGlanceStage.tsx`, `RadarBoardView.tsx`, `RadarProjectNest.tsx`, `radarAutoReview.ts`, `SessionCard.tsx`, `AttentionBoard.tsx`, `TopStatusBar.tsx`, `TopBarStatusCapsule.tsx`, `CompanionActiveList.tsx`, `CompanionNowCard.tsx`, `CompanionQuickDispatchBar.tsx`, `useLivingPillSync.ts`, `BgOverlayToast.tsx`, `themes.ts`, `useHerdrSync.ts`: 구독 격리 + `pruneTabSplits` + `listAllWorktrees` 구조적 비교
- [x] `PerfProfilerHud.tsx`, `perfMetrics.ts`, `get_runtime_perf_stats`, `PerformanceSettingsSection.tsx`, `scripts/archive-old-plans.mjs` 구현

### Batch 3 — Zen Chill(픽셀·사진·사운드) · 뷰어/검색/모달 · Team UI 최적화
- [x] `zenPixelResortCoast.ts`, `zenPixelCommon.ts`, `zenPixelScenes.ts`, `ZenChillBackdropCanvas.tsx`, `ZenHeroCard.tsx`, `ZenTactileControl.tsx`: 오프스크린 캔버스 해제, `{ alpha: false }`, 60s BG 가드, 정지 모션 800ms 타이머 생략
- [x] `zenPhotoStore.ts`, `ZenChillBackdropPicker.tsx`, `zenChillAudio.ts`: 8.3MB 임시 캔버스 해제, `setThumbUrl(null)` 정리, `resort_beach` WebAudio hold 제외
- [x] `ZenModeView.tsx`, `ZenDispatchView.tsx`, `ZenWorkerSearchBar.tsx`, `ZenWorkerCard.tsx`, `ZenRecapModal.tsx`, `zenRecap.ts`: `worktreeMeta` 구독 제거, 닫힌 검색바 스킵 + 30건 상한, Recap 스냅샷 + 일일 200건 상한
- [x] `CodeViewerBody.tsx`, `CodeViewerModal.tsx`, `codeHighlighter.ts`, `MermaidBlock.tsx`, `MarkdownViewerModal.tsx`, `markdownRenderer.ts`, `markdownFind.ts`: LRU 2,000줄 캐시, SVG 32건+4MB 바이트 상한, `TreeWalker` `FILTER_REJECT` + O(1) 토글
- [x] `QuickFileModal.tsx`, `CommandPalette.tsx`, `DiffPreviewModal.tsx`, `LaunchSessionModal.tsx`, `EditWorktreeModal.tsx`, `CreateWorktreeModal.tsx`, `ProjectModal.tsx`, `SettingsModal.tsx`, `performanceContracts.test.ts`: `LaunchSessionModal` 원시 `liveShellCount` 셀렉터 + 라쳇 강화, `SettingsModal` 원시 `teamState` 구독
- [x] `ZenOutgoingReviewsColumn.tsx`, `ZenReviewSettingsWorkspace.tsx`, `ZenReviewPromptsPanel.tsx`, `ZenReviewModelsPanel.tsx`, `ReviewerPickerModal.tsx`: 카드별 `cardBusyKey` 격리

### Batch 4 — Rust 백엔드 RAM · Lock · IPC 다이어트 팩
- [ ] `file_index.rs`, `file_matcher.rs`: `AtomicU64` `read()` 락, `Arc<WorktreeDelta>`, O(N) 투-포인터 델타, ASCII 0-alloc 매칭
- [ ] `symbols/{interner,indexer,store,cache}.rs`: `from_strings` reverse map 생략, 증분 `interner` in-place append, `AtomicU64` `read()` 락, `tokio::fs::metadata`, dirty 500파일 상한
- [ ] `herdr/{protocol,events,types,client}.rs`, `commands/{attach,files}.rs`: 프리뷰 역순 16줄 추출, `write_frame` 4KB 스택 버퍼, `attach.rs` capacity 유지 + 스캔 상한, `events.rs` dirty boolean + `Terminal.screen` 제외, `client.rs` 16MB 캡, `files.rs` 제로카피 UTF-8 + untracked 10s 캐시 + `FileIndexStore` PCRE 재사용
- [ ] `team/{poller,poller_cache,github_api,author}.rs`: PR `body` 트림 + `Arc<Vec>`, `Semaphore(4)` 병렬 폴링, `len_of()`, ETag 절반 LRU eviction, `PromptedPrStore` 비동기 atomic write

---

## 4. 최종 검증 & 문서 동기화
- `npm run test`, `npm run check:perf`, `npm run check:map`, `npm run build`, `cargo test`, `cargo check`, `node scripts/archive-old-plans.mjs --dry-run`
- 결과 저장: `docs/test_results_2026-12-08_full_scenario_perf_opt.txt`
- 문서 동기화: `important/performance_guidelines.md`, `docs/PERFORMANCE_GUIDELINES.md`, `APP_MAP.md`, `docs/app_map/*.md`
