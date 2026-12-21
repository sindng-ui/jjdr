# Frontend Core Map (`src/` Entry, Stores, Workers, Core Hooks & Utils)

> [← 전체 지도 (`APP_MAP.md`)](../../APP_MAP.md) · 관련 맵: [Backend Core](backend_core.md) · [Frontend Views](frontend_views.md) · [Frontend Zen](frontend_zen.md) · [Frontend Modals & Viewers](frontend_modals_viewers.md) · [Frontend Team](frontend_team.md)

프론트엔드 진입점, 도메인 타입, Tauri IPC 브릿지, Web Worker & Zustand 스토어, 공용 훅/유틸리티, 전역 레이아웃·배지·백그라운드 오버레이 HUD를 정의합니다.

---

## 1. Entry, Types, IPC Bridge & Global Styles

| 파일 | 역할 | 주요 인터페이스 / Export |
| :--- | :--- | :--- |
| `src/main.tsx` | 앱 엔트리 포인트 (`?overlay=1` 쿼리 시 초경량 `<BgOverlayToast />`만 단독 마운트, 일반 실행 시 `React.lazy(() => import("./App"))`로 오버레이 RAM 격리) | `main` |
| `src/App.tsx` | 외곽 쉘(`h-full overflow-hidden`) + 22px 플로팅 라운드 캔버스, `<AppSyncControllers />`, **`app_mode === "review_only"` 시 `React.lazy(<ReviewOnlyAppShell />)` 단독 분기(Full 레이아웃/드로어/오버레이 미마운트)**, **Radar/Queue Keep-Alive(`display: contents`/`hidden` + Companion 60초 자동 언마운트)**, 모든 드로어 닫힘 경로 30초 CSS-hidden 유예, 지연 모달별 독립 `<Suspense>`, `<AppToast />` | `App` |
| `src/index.css` | 7-Theme(`aurora`: Midnight Slate / `lounge` / `nordic` / `botanical` / `velvet_plum` / `espresso_noir` / `kyoto_paper` Light) Floating Canvas & Squircle Zero-Blur 디자인 시스템 전역 CSS 변수, 포커스/스크롤바 및 `[data-jjdr-idle="true"]` BG/저전력 애니메이션 일시정지 스타일시트 (`themesExtra.css` 임포트) | `:root[data-theme=*]`, `:root[data-jjdr-idle="true"]`, Tailwind v4 entry |
| `src/styles/themesExtra.css` | 신규 3종 테마(`velvet_plum`/`espresso_noir`/`kyoto_paper`) CSS 변수 및 Radar/자동승인/Worktree 수축·도착 1회성 GPU 마이크로 피드백 키프레임(Zero-Blur) | `:root[data-theme=velvet_plum/espresso_noir/kyoto_paper]`, `.jjdr-ack-sweep`, `.jjdr-all-clear-breath`, `.jjdr-auto-approve-burst`, `.jjdr-wt-exit`, `.jjdr-wt-new-enter` |
| `src/types/domain.ts` | 프론트엔드 도메인/앱 모드(`AppMode`/`RepolessCheckoutMode`/`RepolessCacheStats`)/성능 설정/자동승인(`AutoApproveScope`/`AutoApproveStatus`)/오버레이/Worktree 메타/업데이트/Gemini(`GeminiSessionDiagnostic` `title_signal`·`pending_done_verify` 포함)/팀 자동 리뷰/Worker 결과 타입 | `AppMode`, `RepolessCheckoutMode`, `RepolessCacheStats`, `AppSettings`, `ShellFavoritePath`, `AutoApproveScope`, `AutoApproveStatus`, `WorktreePushStatus`, `TerminalInfo`, `ProjectConfig`, `WorktreeInfo`, `WorktreeCardMeta`, `RootCardMode`, `BgOverlayPosition`, `BgOverlayPayload`, `PersistedUiState`, `UpdateCheckResult`, `GeminiSessionDiagnostic`, `GeminiBridgeStatus`, `TeamOrchestrationSettings`, `TeamStatusSnapshot`, `AutoReviewJob`, `PrReviewCandidate`, `ReviewRequestWithAssignments`, `MyAuthoredOpenPr`, `EnrichedSession`, `DashboardWorkerResult` |
| `src/services/tauriBridge.ts` | Tauri `invoke` / `Channel<ArrayBuffer>` / `listen` 타입 안전 래퍼 | 모든 백엔드 커맨드 |
| `src/services/tauriAutoApproveBridge.ts` | 자동승인 대상 범위 변경(`setAutoApproveScope`) 전용 IPC 브릿지 (`tauriBridge.ts` 900줄 상한 분리) | `setAutoApproveScope` |
| `src/services/tauriMaintenanceBridge.ts` | 전체 세션 일괄 종료(`killAllTerminals`) 및 Radar 다중 Worktree 배치 삭제(`teardownWorktreesBatch`, `listenWorktreeBatchTeardownResult`) IPC 브릿지 | `killAllTerminals`, `teardownWorktreesBatch`, `listenWorktreeBatchTeardownResult`, `WorktreeBatchTeardownItemResult`, `WorktreeBatchTeardownResultEvent` |
| `src/services/tauriCompanionBridge.ts` | Companion Rail ↔ Full App 양방향 위치·크기·최대화 복원 전환, 항상 위 제어 및 Living Pill 오버레이 IPC 브릿지 | `WindowBoundsSnapshot`, `windowSetAlwaysOnTop`, `windowGetLogicalSize`, `windowToggleCompanionSize`, `toggleCompanionWindowMode`, `resizeOverlayWindow`, `setOverlayInteractiveFocus`, `overlayQuickReply`, `dismissLivingPillSession`, `listenOverlayActionSent`, `listenLivingPillHidden` |
| `src/services/tauriTeamBridge.ts` | 동일 PR 다중 리뷰어 원자적 일괄 재요청(`rerequestAuthoredTeamReviews`), 백오프 대기 자동 리뷰 즉시 재시도(`retryAutoReviewNow`), 순수 RAM `getWorktreeMeta`, 자동 리뷰 Worktree 즉시 삭제 완료 이벤트 구독(`listenTeamWorktreeRemoved`) 팀 전용 IPC 브릿지 (`tauriBridge.ts` 900줄 상한 분리) | `rerequestAuthoredTeamReviews`, `retryAutoReviewNow`, `getWorktreeMeta`, `TeamWorktreeRemovedEvent`, `listenTeamWorktreeRemoved` |

---

## 2. Web Worker & Zustand Stores

| 파일 | 역할 | 주요 인터페이스 / Export |
| :--- | :--- | :--- |
| `src/workers/dashboardLogic.ts` | 순수 함수: live 세션 필터, OS 경로 고아·독립 Shell 격리, 일반 Shell 오분류 방지, 자동 리뷰 Folder Trust `running` 유지, Queue Worktree 단위 중복 제거, `permission` 범위별 승인 판별, 장시간 `working` 유지(`isStuck` 뱃지 전용), 라벨+CWD 재매핑, 커스텀 정렬 | `classifyBucket`, `computeDashboard`, `normalizePath`, `isSystemPath`, `isPlainShellTerminal`, `isPermissionApprovalPending`, `isAutoReviewTerminal`, `isPermissionApprovalPendingForScope`, `isAutoReviewFolderTrustPending` |
| `src/workers/dashboardIncremental.ts` | `dashboardWorker` 증분 처리기(`preview_delta` + `liveDigest` 사전 계산, `compute_delta` 병합, 버킷 변화 시 full 폴백 + `dashboardIncremental.test.ts`) | `PreviewDeltaEntry`, `DashboardWorkerMessage`, `DashboardWorkerResponse`, `patchDashboardPreviews`, `createDashboardWorkerDispatcher`, `createDashboardWorkerSession` |
| `src/workers/dashboardWorker.ts` | 전용 Web Worker 엔트리 (`createDashboardWorkerDispatcher` 호스트) | `onmessage` → `dispatchMessage` → `postMessage` |
| `src/utils/reconcileDashboard.ts` | `DashboardWorkerResult` 구조적 공유 리컨실러(미변경 참조 유지 + `reconcileDashboard.test.ts`) | `reconcileDashboardResult` |
| `src/store/appStoreHelpers.ts` | `useAppStore` 순수 헬퍼(상한 캡, 리뷰/잡 인덱서, `isSameAuthoredReviews`, `isSameWorktreeMetaEntry`, 설정 정규화, `EMPTY_COMPUTED`, O(변경 수) `applyPreviewDeltaToComputed`) | `capRecordEntries`, `omitRecordKey`, `isSameHealth`, `isSameAuthoredReviews`, `isSameWorktreeMetaEntry`, `normalizeWorktreeMetaEntry`, `indexAuthoredReviews`, `indexAutoReviewJobsByWorktree`, `isSameAutoReviewJobs`, `normalizePromptPresets`, `normalizeAppSettings`, `applyPreviewDeltaToComputed`, `DEFAULT_PROMPT_PRESETS`, `DEFAULT_SETTINGS`, `EMPTY_COMPUTED` |
| `src/store/useAppStore.ts` | 도메인 상태 Atomic Zustand 스토어(경량 델타 패치, 무변경 0-notify, `myOpenPrs`/`ackingAutoReviewPaths`, 삭제 동시 정리, 유계 상한 + `useAppStore.test.ts`) | `terminals`, `previews`, `projects`, `worktreesByProject`, `removingWorktreePaths`, `ackingAutoReviewPaths`, `ackedSnapshots`, `worktreeMeta`, `autoMissionByWorktree`, `worktreeOrderByProject`, `teamSnapshot`, `autoReviewJobs`, `authoredReviews`, `myOpenPrs`, `myOpenPrByProjectBranch`, `computed`, `DEFAULT_PROMPT_PRESETS` |
| `src/store/uiStoreTypes.ts` | `useUiStore` 도메인 타입 정의(`UiStoreState`, `ViewMode`, `ZenModeTab`, 자동승인, `pendingAutoRerequests`, `BoardFocusSnapshot`, 모달/드로어 타겟) | `UiStoreState`, `ViewMode`, `ZenModeTab`, `ZenDispatchStep`, `ZenHiredSoloState`, `ZenHiringState`, `StandaloneShellModalMode`, `QuickDispatchTarget`, `BoardFocusSnapshot`, `ReviewPickerTarget`, `DiffModalTarget`, `TeardownModalTarget`, `LaunchModalTarget`, `EditWorktreeTarget`, `WorktreeContextMenuTarget`, `MarkdownViewerTarget`, `CodeViewerTarget`, `CardGrabState` |
| `src/store/uiStoreHelpers.ts` | `useUiStore` 순수 헬퍼(상한 캡, 숨긴 리뷰 영속화, 보드 포커스 전이) | `capRecordEntries`, `readDismissedAuthoredIds`, `writeDismissedAuthoredIds`, `pickBoardFocus`, `isBoardView`, `transitionBoardFocus` |
| `src/store/useUiStore.ts` | UI/모달/선택/`mainInBackground`·원자적 `selectCardAndAttach`·`collapsedProjects`(100캡)·폰트 크기·`savedBoardFocus`·리뷰 알림·자동승인 스토어 | `useUiStore`, `selectCardAndAttach`, `mainInBackground`, `terminalFontSize`, `savedBoardFocus`, `setTabSplit`, `openStandaloneShellModal`, `autoApproveScope`, `setAutoApproveStatus`, `upsertPendingAutoRerequest`, `openZenReviews`, `openZenDispatch`, `setSettingsOpen`, `openUpdateModal` (+ `uiStoreTypes.ts` re-export) |
| `src/store/prBadgePopoverStore.ts` | Worktree `#PR` 뱃지 팝오버 초경량 스토어 | `usePrBadgePopoverStore`, `WorktreePrPopoverTarget` |

---

## 3. Core Hooks (`src/hooks/`)

> 도메인 전용 훅은 [Frontend Zen](frontend_zen.md), [Frontend Modals & Viewers](frontend_modals_viewers.md), [Frontend Team](frontend_team.md) 참조.

| 파일 | 역할 | 주요 인터페이스 / Export |
| :--- | :--- | :--- |
| `src/hooks/useDashboardWorkerSync.ts` | Worker 증분 동기화·UI 영속화 훅(0-리렌더 `subscribe`, `compute_delta` FG 80ms/BG 1000ms, `patch_previews` 280ms, Ack 250ms/일반 2000ms 분리 저장) | `useDashboardWorkerSync` |
| `src/hooks/useHerdrSync.ts` | `useDashboardWorkerSync` 위임, HUD/트레이(500ms) 동기화, 초기 Hydration, `listenTeamWorktreeRemoved` 퇴장·제거, 완료 Git 리프레시 쿨다운, `tabSplitsByPrimary` 프루닝, 자동승인 알림 억제, `mainInBackground` 동기화 | `useHerdrSync` |
| `src/hooks/useGlobalShortcuts.ts` | 전역 단축키(`UpdateModal` 차단, `review_only` 최소 단축키 격리, `escapeCascade`, `e.repeat` 가드, UI 줌 vs 터미널 폰트 분리, `Ctrl+1..4`/`N/F/K/P/M`, `Alt+0..9`, `Ctrl+Shift+S/H/T/A/D/F/R`) | `useGlobalShortcuts`, `jumpToNextActionable` |
| `src/hooks/useActiveStoreValue.ts` | Keep-Alive 비활성 뷰 구독 동결 훅(비활성 시 직전 스냅샷 유지·0 리렌더, 재활성화 시 최신 스토어 스냅샷 즉시 동기화) | `useActiveAppStore`, `useActiveAppStoreShallow`, `useActiveUiStore`, `useActiveUiStoreShallow` |
| `src/hooks/usePointerReorder.ts` | Tauri v2 Windows WebView2 호환 Pointer Events 기반 드래그 순서 변경 공용 훅 (`insert`/`swap`, 6px 임계값, 중첩 충돌 방지 `itemAttribute` + `ids` 화이트리스트 필터, `<button>` 자체 드래그 허용 `allowSelfButton`, DOM Rect 캐시 + `rAF` 쓰로틀) | `usePointerReorder`, `reorderIds`, `swapIds` |
| `src/hooks/useResizableModalWidth.ts` | 내장 Markdown/Code 뷰어 공용 좌·우 드래그 폭 리사이즈 + `localStorage`(`jjdr.viewer_width_px`) 영속화 + 더블클릭 기본 폭 복원 훅 | `useResizableModalWidth` |
| `src/hooks/useFileIndexWarmup.ts` | 포커스된 카드의 프로젝트만 450ms 디바운스 후 백그라운드 파일 인덱스 워밍 트리거 (미포커스 프로젝트·`review_only` 모드 스캔 0) | `useFileIndexWarmup` |
| `src/hooks/useUpdateChecker.ts` | 초기 Hydration + 시작 라우팅(`startupReady`) 완료 2.5초 후 비동기 GitHub 릴리즈 체크, 수동 업데이트 확인 및 Skip 버전 영속화/초기화 훅 | `useUpdateChecker`, `runManualUpdateCheck`, `skipUpdateVersion`, `clearSkippedUpdateVersion` |
| `src/hooks/useCompanionWindowMode.ts` | 창 폭 rAF 감시 기반 Full↔Companion Rail 히스테리시스 자동 모핑 및 Full 창 크기 영속화 훅 (`review_only` 모드 자동 비활성 가드) | `useCompanionWindowMode` |
| `src/hooks/useLivingPillSync.ts` | 명령형 `subscribe` 기반 0-리렌더 백그라운드 Living Pill 동기화 및 오버레이 직접 답장 턴 동기화 훅 (`review_only` 모드 오버레이 숨김 가드) | `useLivingPillSync` |
| `src/hooks/useRelativeTimeTick.ts` | 포그라운드 전용 60초 상대 경과시간(`7m`) 틱 훅 (`DISABLED_SNAPSHOT = () => 0` 티어링 차단, 비활성 시 타이머 0개, 숨김/BG 시 즉시 스킵 + `useRelativeTimeTick.test.ts`) | `useRelativeTimeTick`, `subscribeTicker` |
| `src/hooks/useRunningPrWorkers.ts` | 내 PC에서 실행 중인 PR 수정 워크트리 인덱스를 `computedStructureToken` `WeakMap` 원시 시그니처로 0-리렌더 구독하는 훅 (`enabled === false` 시 0-cost) | `useRunningPrWorkers` |
| `src/hooks/useForceRerequestOffers.ts` | 동일 커밋 중복 가드로 스킵된 리뷰어에 대해 15초 TTL(상한 32건, 언마운트 타이머 자동 정리) 1클릭 `강제 재요청` 오퍼 상태를 관리하는 훅 | `useForceRerequestOffers` |

---

## 4. Core Pure Utils (`src/utils/`)

| 파일 | 역할 | 주요 인터페이스 / Export |
| :--- | :--- | :--- |
| `src/utils/bgOverlay.ts` | 백그라운드 최우선 카드·자동 리뷰 1시간 초과 미완료(`REVIEW 1H+`) HUD 후보 선정(`needs_you` > `ready`), 표시 시간 정규화(`5~3600초`, 기본 `10초`, 빠른 프리셋), 페이로드/미리보기 빌더, 위치 프리셋 | `BG_OVERLAY_POSITION_PRESETS`, `BG_OVERLAY_DURATION_QUICK_PRESETS`, `DEFAULT_BG_OVERLAY_DURATION_SECS`, `normalizeBgOverlayDurationSecs`, `normalizeBgOverlayPosition`, `selectTopBgOverlayCandidate`, `buildBgOverlayPayload`, `buildAutoReviewTimeoutBgOverlayPayload`, `buildPreviewBgOverlayPayload` |
| `src/utils/uiZoom.ts` | Tauri v2 네이티브 `set_zoom` 기반 전역 UI 확대/축소(`70%~150%`, 10% step, `Ctrl+`/`-`/`0`, Shift 없음) 클램프·스텝·포맷 및 `localStorage` 영속화 순수 유틸 (+ `uiZoom.test.ts`) | `DEFAULT_UI_ZOOM`, `MIN_UI_ZOOM`, `MAX_UI_ZOOM`, `UI_ZOOM_STEP`, `clampUiZoom`, `stepUiZoom`, `formatUiZoomPercent`, `readStoredUiZoom`, `writeStoredUiZoom` |
| `src/utils/terminalFont.ts` | AI 터미널 전용 폰트 크기(`9~24px`, 기본 `13px`, 1px step, `Ctrl+Shift+`/`-`/`0`) 클램프·스텝 및 `localStorage` 영속화 순수 유틸 (+ `terminalFont.test.ts`) | `DEFAULT_TERMINAL_FONT_SIZE`, `MIN_TERMINAL_FONT_SIZE`, `MAX_TERMINAL_FONT_SIZE`, `TERMINAL_FONT_STEP`, `clampTerminalFontSize`, `stepTerminalFontSize`, `readStoredTerminalFontSize`, `writeStoredTerminalFontSize` |
| `src/utils/shortcutActions.ts` | 활성 뷰 스코프 DOM 카드 조회(`readBoardCardNodes`), `selectCardAndAttach` 배치 선택, Radar v2 선형 `↑↓` 이동 + `←→`/`Alt+0..9` 프로젝트 독 순환, 탭 분할 토글(`toggleActiveTabSplit`)/포커스 전환, 카드 단위 `Ctrl+N` 점프, 페어 탭 순환, Shell/AI 단축 실행 (`keyboardCardGrab.ts` 위임) | `readBoardCards`, `openOrLaunchCard`, `toggleSelectedTerminal`, `selectRadarProjectByIndex`, `moveRadarSpatial`, `buildActionableCardList`, `jumpToNextActionable`, `moveQueueSelection`, `stepKeyboardCardGrab`, `commitKeyboardCardGrab`, `cancelKeyboardCardGrab`, `cycleCurrentWorktreeTab`, `toggleActiveTabSplit`, `switchSplitTerminalFocus`, `spawnShellTabInAttachedWorktree`, `openAiLauncherForAttachedWorktree` |
| `src/utils/keyboardCardGrab.ts` | `shortcutActions.ts` 분리 키보드 그랩-교환(`Ctrl+Shift+Alt+↑↓←→`) 상태 머신 유틸 (활성 뷰 DOM 스코핑 + `behavior: "auto"`) | `stepKeyboardCardGrab`, `commitKeyboardCardGrab`, `cancelKeyboardCardGrab` |
| `src/utils/escapeCascade.ts` | `useGlobalShortcuts.ts` 분리 `Esc` 단계적 닫기 캐스케이드(`BatchTeardownModal`/모달/검색/좌문서 분할/드로어 우선순위 해소) | `handleEscapeCascade` |
| `src/utils/performanceSettings.ts` | 터미널 Scrollback(`기본 20,000`, `5,000~50,000`), Attach History(`기본 10,000`, `2,000~20,000`), Split Scrollback 스케일, BG 절전/저전력 모션 정규화 (+ `performanceSettings.test.ts`, `performanceContracts.test.ts`) | `DEFAULT_TERMINAL_SCROLLBACK_LINES`, `DEFAULT_ATTACH_HISTORY_LINES`, `normalizeScrollbackLines`, `computeSplitScrollbackLines`, `normalizeAttachHistoryLines`, `stepScrollbackLines`, `stepAttachHistoryLines`, `normalizePerformanceSettings` |
| `src/utils/docSplitWorkspace.ts` | `Alt+W` 좌문서\|우터미널 모드 0-Step 자동 바인딩·항상 워크스페이스 홈 진입 토글 및 단계별 `Esc` 복귀/해제 | `ActiveWorktreeScope`, `DocSplitEscapeOutcome`, `resolveSmartActiveWorktreeScope`, `toggleDocTerminalSplitMode`, `handleDocSplitEscape` |
| `src/utils/openWorktreeVscode.ts` | 현재 활성/선택 Worktree(또는 Root) 경로 해석 및 VS Code 실행 헬퍼(`Ctrl+Shift+P`·커맨드 팔레트·단축키 가이드 공용) | `resolveActiveWorktreePath`, `openWorktreeInVscode` |
| `src/utils/teardownUiCleanup.ts` | 단건/일괄 Worktree 삭제 시 드로어·선택 카드·분할 탭(단일 `pruneTabSplits`)·그랩 상태 원자적 정리 헬퍼 | `cleanupUiForRemovedWorktrees`, `RemovedWorktreeTarget` |
| `src/utils/radarAutoReview.ts` | Radar 모드 자동 리뷰 Worktree 식별(`-rev-pr<N>-`)·PR 번호 추출(`extractAutoReviewPrNumberFromPath`), 정리·삭제 중 연속 표시 유지, 단계별 한국어 상태 배지 해석 및 참조 보존 메모이즈 최상단 그룹 파티셔닝 (+ `radarAutoReview.test.ts`) | `AUTO_REVIEW_NEST_ID`, `isAutoReviewWorktreePath`, `extractAutoReviewPrNumberFromPath`, `resolveAutoReviewRowStatus`, `partitionRadarLanesForAutoReview`, `RadarAutoReviewItem`, `AutoReviewRowStatus` |
| `src/utils/modalGuard.ts` | 블로킹 모달·컨텍스트 메뉴 열림 여부를 판별하는 공용 순수 가드 (`UpdateModal`/`ReviewerPickerModal` 포함, 단축키 누수·xterm 포커스 탈취 차단 + `modalGuard.test.ts`) | `BlockingModalState`, `hasBlockingModalOpen` |
| `src/utils/updatePolicy.ts` | 업데이트 팝업 표시 정책(`Skip` 반영), 바이트/날짜 포맷, What's New 폴백 및 DEV Mock 빌더 순수 함수 | `normalizeVersion`, `shouldShowUpdatePopup`, `formatBytes`, `formatReleaseDate`, `resolveReleaseNotesMarkdown`, `buildMockUpdateResult` |
| `src/utils/htmlEscape.ts` | 0-dependency HTML 엔티티 이스케이프 공용 유틸 (`codeHighlighter`·`markdownRenderer` 번들 순환 참조 분리) | `escapeHtml` |
| `src/utils/fileTypes.ts` | 0-dependency 파일 확장자 판별 유틸 (`QuickFileModal` 초기 번들 경량화 분리) | `isMarkdownFile` |
| `src/utils/format.ts` | 경과 시간(`formatElapsed`·초간략 `formatCompactElapsed` 음수 클램핑 + `format.test.ts`)/경로 포맷터, 프로젝트 컬러 팔레트 | `formatElapsed`, `formatCompactElapsed`, `shortPath`, `PROJECT_COLORS` |
| `src/utils/themes.ts` | 4종 내장 테마(`aurora`: Aurora Dusk / `lounge`: Obsidian Copper / `nordic`: Titanium Studio / `botanical`: Celadon Ink) 및 레이더 한 줄 카드 밀도 프리셋, xterm 팔레트 동기화 | `THEME_PRESETS`, `RADAR_DENSITY_PRESETS`, `getThemePreset`, `getRadarDensityPreset`, `applyThemeToDom`, `readStoredTheme` |
| `src/utils/terminalSplit.ts` | Radar v2 좌측 네비게이터 폭(`280~840px` + 우측 최소 `380px` 동적 상한)·Quiet Standby·우측 터미널 세로(`0.25~0.80`)/가로(`0.25~0.75`) 분할 비율·탭별 짝궁 Shell(`direction`: `vertical`/`horizontal`) `localStorage` 영속화 및 워크스페이스 탭 그룹화 (+ `terminalSplit.test.ts`) | `TerminalSlot`, `SplitDirection`, `TabSplitEntry`, `WorkspaceTabSlot`, `DEFAULT_RADAR_NAV_WIDTH_PX`, `MIN_RADAR_NAV_WIDTH_PX`, `MAX_RADAR_NAV_WIDTH_PX`, `MIN_RADAR_RIGHT_STAGE_PX`, `DEFAULT_SPLIT_PANE_RATIO`, `DEFAULT_SPLIT_HORIZONTAL_RATIO`, `normalizeSplitDirection`, `clampRadarNavWidthPx`, `computeEffectiveMaxRadarNavWidthPx`, `clampSplitPaneRatio`, `clampSplitHorizontalRatio`, `readStoredSplitRatio`, `writeStoredSplitRatioDebounced`, `readStoredSplitHorizontalRatio`, `writeStoredSplitHorizontalRatioDebounced`, `readStoredTabSplits`, `writeStoredTabSplits`, `buildWorkspaceTabSlots`, `resolvePrimaryAddressForTab`, `getCycledWorkspaceTab` |
| `src/utils/spatialNav.ts` | Board 뷰 2D 화면 좌표 기반 상/하/좌/우 카드 탐색 로직 | `findNextCardInDirection`, `CardRect`, `NavDirection` |
| `src/utils/worktreeSessions.ts` | 같은 Worktree 내 다중 live 세션 안정 정렬(`created_ms`), Worktree당 PowerShell 최대 6개 카운트(`countWorktreeLiveShells`), 탭 순환, AI/마지막 탭 우선 선택 헬퍼 | `MAX_SHELLS_PER_WORKTREE`, `isPlainShellSession`, `countWorktreeLiveShells`, `cardKeyForSession`, `getWorktreeLiveSessions`, `pickPreferredWorktreeSession`, `getCycledSession` |
| `src/utils/worktreePrBadge.ts` | Worktree 왼쪽 `#PR` 뱃지 3상태(`auto`/`manual`/`hidden`) 해석기·셀렉터·패치 빌더 (+ `worktreePrBadge.test.ts`) | `WorktreePrBadgeMode`, `ResolvedWorktreePrBadge`, `resolveWorktreePrBadge`, `getWorktreePrBadgeMode`, `buildWorktreeMetaWithPrOverride`, `selectWorktreeMatchedOpenPr` |
| `src/utils/worktreeReviewStatus.ts` | Radar Worktree 행·PR 팝오버·우측 터미널 헤더용 Outgoing PR 리뷰 상태 O(1) 셀렉터(`selectWorktreeAuthoredReview`, 팀 OFF/ROOT/자동리뷰 0-cost)·콤팩트 상태 요약(`resolveWorktreeOutgoingReviewStatus`)·터미널 헤더 `#PR` 뱃지 해석기(`resolveTerminalHeaderPrBadge`) (+ `worktreeReviewStatus.test.ts`) | `WorktreeReviewStatusKind`, `WorktreeReviewTone`, `WorktreeOutgoingReviewSummary`, `TerminalHeaderPrBadge`, `selectWorktreeAuthoredReview`, `resolveWorktreeOutgoingReviewStatus`, `resolveTerminalHeaderPrBadge` |
| `src/utils/prWorkingStatus.ts` | 내 오픈 PR ↔ 로컬 실행 중 워크트리 매칭 순수 엔진(수동 `#PR` > `pr_badge_hidden` > 자동 브랜치 > 프롬프트 > `head_branch`, main/hidden 조기 스킵, `projectIdsByRepoKey` 다중 레포 Guard B, `matchCache` 256 상한 + `prWorkingStatus.test.ts`) | `RunningPrMatchSource`, `RunningPrWorkerEntry`, `RunningPrWorktreeMatch`, `RunningPrWorkerIndex`, `RunningPrQuery`, `EMPTY_RUNNING_PR_WORKER_INDEX`, `extractRepoKeyFromPrUrl`, `buildRunningPrWorkerIndex`, `findRunningWorkerForPr` (+ `prWorkingStatusCache.ts` re-export) |
| `src/utils/prWorkingStatusCache.ts` | `prWorkingStatus.ts` 분리 `computedStructureToken` `WeakMap` O(1) 시그니처 캐시 및 툴팁 포맷터 | `getCachedRunningPrWorkerIndex`, `selectRunningPrWorkersSig`, `formatPrWorkingTooltip` |
| `src/utils/agents.ts` | AI CLI 객관식 프리셋, 자율성(YOLO) 플래그 프리뷰, 재개 옵션, 기본 그룹, 브랜치 prefix | `AGENT_OPTIONS`, `RESUME_AGENT_OPTIONS`, `formatEffectiveCommand`, `DEFAULT_PROJECT_GROUPS`, `BRANCH_PREFIXES` |
| `src/utils/missionDetector.ts` | Zero-Input 자동 미션 감지기 (프롬프트·AI 터미널 출력·브랜치에서 `Dev`/`Review`/`Fix`/`Refactor` 작업 유형 및 GitHub/GitLab PR 번호·URL 추출, 수동 오버라이드 우선 합성) | `MISSION_KINDS`, `MISSION_KIND_META`, `parseMissionFromText`, `parseMissionFromBranch`, `mergeAutoMission`, `resolveEffectiveMission`, `normalizeMissionKind`, `normalizePrNumber`, `normalizePrUrl` |
| `src/utils/liveDigest.ts` | Web Worker 안전 0-dependency Live 1-Line Activity Digest 추출기 (`dashboardLogic`/`dashboardIncremental`에서 사전 계산, `quickReply.ts`에서 re-export) | `extractLiveActivityDigest` |
| `src/utils/smartReplyChips.ts` | 스토어 비의존 순수 Smart Reply Chips 추출기 (`bgOverlay.ts` 순환 참조 및 `?overlay=1` 스토어 누수 차단, `quickReply.ts`에서 re-export) | `SmartReplyChipKind`, `SmartReplyChipTone`, `SmartReplyChip`, `extractSmartReplyChips` |
| `src/utils/quickReply.ts` | Zero-Terminal 퀵 답장 엔진: `liveDigest.ts`/`smartReplyChips.ts` re-export 및 XTerm 0개 직접 전송(Codex/200자 초과 시 140ms·일반 90ms 지연 Enter + `quickReply.test.ts`) | `SmartReplyChip`, `extractLiveActivityDigest`, `extractSmartReplyChips`, `dispatchQuickReply` |
| `src/utils/companionLayout.ts` | Companion Rail 창 폭 히스테리시스 판정, Companion/Full 양방향 창 위치·크기·최대화 스냅샷 및 모드별 항상 위(`alwaysOnTop`) 영속화 순수 유틸 (+ `companionLayout.test.ts`) | `COMPANION_ENTER_WIDTH_PX`, `COMPANION_EXIT_WIDTH_PX`, `SavedWindowBounds`, `resolveCompanionMode`, `clampFullWindowSize`, `clampCompanionWindowBounds`, `readSavedFullWindowBounds`, `writeSavedFullWindowBounds`, `readSavedCompanionWindowBounds`, `writeSavedCompanionWindowBounds`, `readSavedAlwaysOnTop`, `writeSavedAlwaysOnTop` |
| `src/utils/sessionAck.ts` | Zen/Radar/Companion 공용 `완료 확인(도장 찍기)` 헬퍼 (`acknowledgeSession`, Gemini/Auto-Review 3단 폴백 ack + 0ms 낙관적 `markAutoReviewAcking`·GH 미등록 차단 시 롤백 및 에러 토스트, Zen 스탬프·Recap·카운터·SFX 통합 처리 + `sessionAck.test.ts`) | `computeSessionReadyStamp`, `acknowledgeReadySession`, `AcknowledgeReadySessionOptions`, `AcknowledgeReadySessionResult` |
| `src/utils/shellFavorites.ts` | 독립 Shell 즐겨찾기 경로 정규화, 중복 방지, 기본 별칭 추출 및 50개 상한 CRUD 순수 유틸 (+ `shellFavorites.test.ts`) | `MAX_SHELL_FAVORITES`, `normalizeFavoritePathKey`, `deriveDefaultFavoriteLabel`, `normalizeShellFavorites`, `isSameFavoritePath`, `addShellFavorite`, `updateShellFavorite`, `removeShellFavorite` |
| `src/utils/perfMetrics.ts` | 비활성 시 0-cost 런타임 성능 지표 수집기(30샘플 Worker·64샘플 INP p50/p95/last·`>50ms` Long-Frame·`applyBatch` Hz·XTerm 백로그·JS Heap + `perfMetrics.test.ts`) | `isPerfHudActive`, `setPerfHudActive`, `recordApplyBatch`, `recordWorkerRoundTrip`, `recordXtermMetrics`, `recordShortcutInputToPaint`, `recordLongFrame`, `getPerfMetricsSnapshot`, `resetPerfMetrics` |
| `src/utils/perfHudProbes.ts` | `PerfProfilerHud` 오픈 시에만 동작하는 패시브 `keydown`→이중 rAF Input→Paint 프로브 및 `>50ms` Long-Frame rAF 탐지기 (`document.hidden` 자동 일시정지) | `LONG_FRAME_THRESHOLD_MS`, `startPerfHudProbes` |

---

## 5. Layout, Shared & Overlay HUD Components

| 파일 | 역할 | 주요 인터페이스 / Export |
| :--- | :--- | :--- |
| `src/components/overlay/BgOverlayToast.tsx` | Living Pill 오버레이 오케스트레이터(`?overlay=1`): `pill`/`alert`/`expanded` 3모드 전환 및 설정 미리보기 타이머 제어 | `BgOverlayToast` |
| `src/components/overlay/LivingPillCompact.tsx` | `308×44px` Zero-Blur 백그라운드 다이나믹 아일랜드 상시 캡슐(진행·대기·PR 펄스, 클릭 펼침, 더블클릭 본창 복귀) | `LivingPillCompact` |
| `src/components/overlay/LivingPillAlertCard.tsx` | `488×176px` 확장 액션 배너(Smart Chips 원클릭 무포커스 전송 + 선택적 키보드 포커스 1줄 Quick Reply) | `LivingPillAlertCard` |
| `src/components/overlay/LivingPillExpandedDrawer.tsx` | `390×360px` Living Pill 미니 드롭다운(실행 중 워커 최대 5건 Live Digest + Reviews 최대 4건 + 본창 열기) | `LivingPillExpandedDrawer` |
| `src/components/shared/QuickReplyBar.tsx` | Full/Rail 공용 Zero-Terminal 퀵 답장 바(Smart Reply Chips + 1줄 Enter 즉시 전송, `React.memo`, Zero-Blur) | `QuickReplyBar` |
| `src/components/shared/SlidingPillTabs.tsx` | 공용 Zero-Blur GPU `transform: translateX()` 슬라이딩 활성 Pill 세그먼트 스위처(`TopStatusBar`/`ZenModeTopBar`/`AppearanceSettingsTab` 공용, `low_power_animations` 즉시 스냅, `React.memo`) | `SlidingPillTabs`, `SlidingPillOption` |
| `src/components/layout/LeftNavRail.tsx` | Full 모드 좌측 `48px` 초슬림 아이콘 전용 네비게이션 레일(Zero-Blur, `React.memo`, `Ctrl+1~4` 순서의 `Radar`/`Queue`/`Zen`/`PR Reviews`(팀 OFF 시에도 항상 표시) 1클릭 전환 + `+` Quick Dispatch + `일지` Daily Recap + `Settings` + 메모리 전용 접기 토글) | `LeftNavRail` |
| `src/components/layout/TopBarStatusCapsule.tsx` | `TopStatusBar` 좌측 Zero-Free 스마트 상태 캡슐(평화 시 `All clear ▾`, 활성 시 0 제외 `Action`/`Ready`/`Run ▾` + 인라인 `Next →` 점프 + 지연 마운트 `globalRunning` 워커 팝오버, `React.memo`, Zero-Blur) | `TopBarStatusCapsule` |
| `src/components/layout/AutoApproveTogglePill.tsx` | `TopBarStatusCapsule` 우측 자동승인 토글(OFF 시 투명 고스트, ON 시 앰버 필 `자동승인 ON · 리뷰/전체`·누적 건수 오도미터 & 절전 방지, `React.memo`, Zero-Blur) | `AutoApproveTogglePill` |
| `src/components/layout/GlobalQuickDispatchPopover.tsx` | 전역 Zero-Blur Quick Dispatch 모달/팝오버(프로젝트·Worktree 신규/기존 선택 + live AI 세션 직접 전달 + Outgoing PR `[AI 코멘트 반영]` Pre-fill 및 **전체 요청 리뷰어 다중 체크박스·전체 선택/해제** 기반 Push 후 자동 재리뷰 예약 지원, 터미널 미오픈) | `GlobalQuickDispatchPopover` |
| `src/components/shared/MissionBadges.tsx` | 초슬림 미션 배지(`MissionBadges`: 작업 유형 + PR# 원클릭 브라우저 열기), 1줄 공용 태그 피커(`MissionTagPicker`), Hire 모달용 접이식 1줄 바(`MissionOptionalTagBar`) | `MissionBadges`, `MissionTagPicker`, `MissionOptionalTagBar` |
| `src/components/shared/StatusBadge.tsx` | 상태 알약 뱃지 (`React.memo`) | `StatusBadge` |
| `src/components/shared/PrWorkingSpinnerBadge.tsx` | Reviews 내 PR·Time to Chill·Companion Rail 공용 Zero-Blur 수정 중 워크트리 스피너 배지(`pill`/`compact`/`scenic`/`repo_group`, `.jjdr-run-spinner` BG 절전 상속, 1클릭 터미널 열기/Peek, `React.memo`) | `PrWorkingSpinnerBadge`, `PrWorkingSpinnerVariant`, `PrWorkingSpinnerBadgeProps` |
| `src/components/shared/HerdrHealthBanner.tsx` | `herdr-core` 연결 장애 안내 & 재연결 배너 | `HerdrHealthBanner` |
| `src/components/shared/AppErrorBoundary.tsx` | 루트/터미널 드로어 이중 격리 Zero-Blur React ErrorBoundary (`[진단 복사]`·`[화면 복구]`·`[앱 새로고침]`) | `AppErrorBoundary` |
| `src/components/shared/StartupSplash.tsx` | 초기 Hydration + `herdr-core` 첫 스냅샷 판정 완료 전 표시되는 초경량 Zero-Blur 시작 스플래시 및 공용 Zen 마스코트 브랜드 아이콘(`BrandMascotIcon`) | `StartupSplash`, `BrandMascotIcon` |
| `src/components/shared/PerfProfilerHud.tsx` | `React.lazy` Zero-Blur 우하단 실시간 성능 프로파일러 HUD (`Ctrl+Shift+Alt+P`, 닫힘 시 0-cost, Input→Paint p50/p95·Long Frames·Worker·스토어·JS Heap·Rust `RuntimePerfStats` 표시 및 JSON 복사) | `PerfProfilerHud` |
| `src/components/layout/TopStatusBar.tsx` | `48px` Quiet Luxury 프레임리스 타이틀바(단일 라인 `jjdr`+상태 점, `TopBarStatusCapsule`+`AutoApproveTogglePill`, 중앙 통합 커맨드 캡슐 `Search`+`Files`/`Grep`/`⌘K`, 고스트 유틸/창 제어, Full 모드 `globalCounts` 무구독 격리) | `TopStatusBar` |
