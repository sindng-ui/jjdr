# Frontend Core Map (`src/` Entry, Stores, Workers, Core Hooks & Utils)

> [← 전체 지도 (`APP_MAP.md`)](../../APP_MAP.md) · 관련 맵: [Backend Core](backend_core.md) · [Frontend Views](frontend_views.md) · [Frontend Zen](frontend_zen.md) · [Frontend Modals & Viewers](frontend_modals_viewers.md) · [Frontend Team](frontend_team.md)

프론트엔드 진입점, 도메인 타입, Tauri IPC 브릿지, Web Worker & Zustand 스토어, 공용 훅/유틸리티, 전역 레이아웃·배지·백그라운드 오버레이 HUD를 정의합니다.

---

## 1. Entry, Types, IPC Bridge & Global Styles

| 파일 | 역할 | 주요 인터페이스 / Export |
| :--- | :--- | :--- |
| `src/main.tsx` | 앱 엔트리 포인트 (`?overlay=1` 쿼리 시 초경량 `<BgOverlayToast />`만 단독 마운트, 일반 실행 시 `React.lazy(() => import("./App"))`로 오버레이 RAM 격리) | `main` |
| `src/App.tsx` | 외곽 쉘+플로팅 캔버스, `<AppSyncControllers />`, `review_only` 단독 분기, Radar/Queue Keep-Alive(Companion 60s 언마운트), 드로어 30s 유예, 지연 모달 `<Suspense>`, `<AppToast />` | `App` |
| `src/index.css` | 7-Theme Floating Canvas & Squircle Zero-Blur CSS 변수(`--stage-solid`), BG/저전력 애니메이션 정지(`data-jjdr-idle`), `themesExtra.css` 임포트 | `:root[data-theme=*]`, `--stage-solid`, `:root[data-jjdr-idle="true"]`, Tailwind v4 entry |
| `src/styles/themesExtra.css` | 3종 추가 테마(`velvet_plum`/`espresso_noir`/`kyoto_paper`) 변수 및 Zero-Blur GPU 마이크로 피드백 키프레임 | `:root[data-theme=velvet_plum/espresso_noir/kyoto_paper]`, `.jjdr-ack-sweep`, `.jjdr-all-clear-breath`, `.jjdr-auto-approve-burst`, `.jjdr-wt-exit`, `.jjdr-wt-new-enter` |
| `src/types/domain.ts` | 도메인·앱 모드·성능·자동승인·Codex YOLO·Worktree 루트/HDD 설정·오버레이·Worktree 메타·업데이트·Gemini·팀 리뷰·Worker 결과 타입 | `AppMode`, `AppSettings`, `CodexYoloMode`, `AutoApproveScope`, `TerminalInfo`, `ProjectConfig`, `WorktreeInfo`, `WorktreeCardMeta`, `BgOverlayPayload`, `PersistedUiState`, `UpdateCheckResult`, `GeminiBridgeStatus`, `TeamOrchestrationSettings`, `TeamStatusSnapshot`, `AutoReviewJob`, `ReviewRequestWithAssignments`, `MyAuthoredOpenPr`, `EnrichedSession`, `DashboardWorkerResult` |
| `src/types/worktreeStorage.ts` | Worktree 루트 모드·드라이브 미디어·볼륨 용량·검증·미리보기·청소 DTO 타입 | `WorktreeRootMode`, `DriveMediaKind`, `VolumeStorageInfo`, `WorktreeRootValidation`, `WorktreeTargetPreview`, `ProjectsStorageSnapshot`, `WorktreeTrashCleanupResult` |
| `src/services/tauriBridge.ts` | Tauri `invoke`/`Channel`/`listen` 래퍼 (`readTerminalScreenTail`, `submitAiTerminalEnter`, `attachWorktreeBranch`, `checkForUpdate`, `checkStableRollback` + `tauriTeamBridge` re-export) | 코어 IPC (`readTerminalScreenTail`, `submitAiTerminalEnter`, `checkForUpdate`, `checkStableRollback`, `attachWorktreeBranch` 등) |
| `src/services/tauriWorktreeStorageBridge.ts` | Worktree 저장 경로 검증·O(1) 프로브·미리보기·임시 폴더 청소 IPC 브릿지 | `inspectPathStorage`, `validateWorktreeRoot`, `previewWorktreeTarget`, `inspectProjectsStorage`, `cleanupWorktreeTrashDirs` |
| `src/services/tauriAutoApproveBridge.ts` | 자동승인 대상 범위 변경(`setAutoApproveScope`) IPC 브릿지 | `setAutoApproveScope` |
| `src/services/tauriMaintenanceBridge.ts` | 전체 세션 종료 및 Radar 다중 Worktree 배치 삭제 IPC 브릿지 | `killAllTerminals`, `teardownWorktreesBatch`, `listenWorktreeBatchTeardownResult`, `WorktreeBatchTeardownItemResult`, `WorktreeBatchTeardownResultEvent` |
| `src/services/tauriCompanionBridge.ts` | Companion Rail ↔ Full 창 전환, 항상 위, Living Pill 오버레이 IPC 브릿지 | `WindowBoundsSnapshot`, `windowSetAlwaysOnTop`, `windowGetLogicalSize`, `windowToggleCompanionSize`, `toggleCompanionWindowMode`, `resizeOverlayWindow`, `setOverlayInteractiveFocus`, `overlayQuickReply`, `dismissLivingPillSession`, `listenOverlayActionSent`, `listenLivingPillHidden` |
| `src/services/tauriTeamBridge.ts` | 팀 자동 리뷰·GitHub 폴링·리뷰어/재요청·`getWorktreeMeta`·이벤트 구독 IPC 브릿지 | `getTeamStatus`, `pollGithubReviewsNow`, `listAutoReviewJobs`, `listAuthoredTeamReviews`, `rerequestAuthoredTeamReviews`, `retryAutoReviewNow`, `getWorktreeMeta`, `listenTeamWorktreeRemoved`, `listenTeamWorktreeMetaUpdated`, `TeamWorktreeMetaUpdatedEvent` 등 |

---

## 2. Web Worker & Zustand Stores

| 파일 | 역할 | 주요 인터페이스 / Export |
| :--- | :--- | :--- |
| `src/workers/dashboardLogic.ts` | 순수 함수: live 세션 필터, OS 경로 고아·독립 Shell 격리, 일반 Shell 오분류 방지, 자동 리뷰 Folder Trust `running` 유지, Queue Worktree 단위 중복 제거, `permission` 범위별 승인 판별, 장시간 `working` 유지(`isStuck` 뱃지 전용), 라벨+CWD 재매핑, 커스텀 정렬 | `classifyBucket`, `computeDashboard`, `normalizePath`, `isSystemPath`, `isPlainShellTerminal`, `isPermissionApprovalPending`, `isAutoReviewTerminal`, `isPermissionApprovalPendingForScope`, `isAutoReviewFolderTrustPending` |
| `src/workers/dashboardIncremental.ts` | `dashboardWorker` 증분 처리기(`preview_delta`+`liveDigest`/`liveDigestStage`, 6초 홀드 `digestHoldByAddr` 200캡, `compute_delta` + UT) | `PreviewDeltaEntry`, `DashboardWorkerMessage`, `DashboardWorkerResponse`, `patchDashboardPreviews`, `createDashboardWorkerDispatcher`, `createDashboardWorkerSession` |
| `src/workers/dashboardWorker.ts` | 전용 Web Worker 엔트리 (`createDashboardWorkerDispatcher` 호스트) | `onmessage` → `dispatchMessage` → `postMessage` |
| `src/utils/reconcileDashboard.ts` | `DashboardWorkerResult` 구조적 공유 리컨실러(미변경 참조 유지 + `reconcileDashboard.test.ts`) | `reconcileDashboardResult` |
| `src/store/appStoreHelpers.ts` | `useAppStore` 순수 헬퍼(상한 캡, 리뷰/잡 인덱서, `isSameAuthoredReviews`, `isSameWorktreeMetaEntry`, 설정 정규화, `EMPTY_COMPUTED`, O(변경 수) `applyPreviewDeltaToComputed`) | `capRecordEntries`, `omitRecordKey`, `isSameHealth`, `isSameAuthoredReviews`, `isSameWorktreeMetaEntry`, `normalizeWorktreeMetaEntry`, `indexAuthoredReviews`, `indexAutoReviewJobsByWorktree`, `isSameAutoReviewJobs`, `normalizePromptPresets`, `normalizeAppSettings`, `applyPreviewDeltaToComputed`, `DEFAULT_PROMPT_PRESETS`, `DEFAULT_SETTINGS`, `EMPTY_COMPUTED` |
| `src/store/useAppStore.ts` | 도메인 상태 Atomic Zustand 스토어(경량 델타 패치, 무변경 0-notify, `myOpenPrs`/`ackingAutoReviewPaths`, 삭제 동시 정리, 유계 상한 + `useAppStore.test.ts`) | `terminals`, `previews`, `projects`, `worktreesByProject`, `removingWorktreePaths`, `ackingAutoReviewPaths`, `ackedSnapshots`, `worktreeMeta`, `autoMissionByWorktree`, `worktreeOrderByProject`, `teamSnapshot`, `autoReviewJobs`, `authoredReviews`, `myOpenPrs`, `myOpenPrByProjectBranch`, `computed`, `DEFAULT_PROMPT_PRESETS` |
| `src/store/uiStoreTypes.ts` | `useUiStore` 도메인 타입 정의(`UiStoreState`, `ViewMode`, `ZenModeTab`, 자동승인, `pendingAutoRerequests`, `BoardFocusSnapshot`, 모달/드로어 타겟) | `UiStoreState`, `ViewMode`, `ZenModeTab`, `ZenDispatchStep`, `ZenHiredSoloState`, `ZenHiringState`, `StandaloneShellModalMode`, `QuickDispatchTarget`, `BoardFocusSnapshot`, `ReviewPickerTarget`, `DiffModalTarget`, `TeardownModalTarget`, `LaunchModalTarget`, `EditWorktreeTarget`, `WorktreeContextMenuTarget`, `MarkdownViewerTarget`, `CodeViewerTarget`, `CardGrabState` |
| `src/store/uiStoreHelpers.ts` | `useUiStore` 순수 헬퍼(상한 캡, 맵 리듀서, 보드 포커스 전이, `Alt+W` 분할 해제 패치) | `capRecordEntries`, `readDismissedAuthoredIds`, `writeDismissedAuthoredIds`, `mergeDismissedAuthoredIds`, `removeDismissedAuthoredByPr`, `mergeReviewCommentAlerts`, `pruneTabSplitsMap`, `markExitingPathsMap`, `clearExitingPathsMap`, `markRecentlyAddedMap`, `pruneExpiredRecentMap`, `transitionBoardFocus`, `buildExitDocSplitPatch`, `buildSelectCardAndAttachPatch` |
| `src/store/useUiStore.ts` | UI/모달/선택/`mainInBackground`·`selectCardAndAttach`·뷰 전환 시 `Alt+W` 자동 해제·`collapsedProjects`(100캡)·`savedBoardFocus`·알림·자동승인 스토어 | `useUiStore`, `selectCardAndAttach`, `mainInBackground`, `terminalFontSize`, `savedBoardFocus`, `setTabSplit`, `openStandaloneShellModal`, `autoApproveScope`, `setAutoApproveStatus`, `upsertPendingAutoRerequest`, `openZenReviews`, `openZenDispatch`, `setSettingsOpen`, `openUpdateModal` (+ `uiStoreTypes.ts` re-export) |
| `src/store/prBadgePopoverStore.ts` | Worktree `#PR` 뱃지 팝오버 초경량 스토어 | `usePrBadgePopoverStore`, `WorktreePrPopoverTarget` |
| `src/store/pendingWorktreeCreateStore.ts` | Radar Optimistic 생성 중 카드 스토어(프로젝트별 O(1)·20건 캡·`jjdr:worktree-create-progress` 리스너·실패 자동 퇴장 + `pendingWorktreeCreateStore.test.ts`) | `WorktreeCreatePhase`, `PendingWorktreeCreation`, `StartPendingWorktreeCreationInput`, `WORKTREE_CREATE_PHASE_LABEL`, `EMPTY_PENDING_CREATIONS`, `usePendingWorktreeCreateStore` |

---

## 3. Core Hooks (`src/hooks/`)

> 도메인 전용 훅은 [Frontend Zen](frontend_zen.md), [Frontend Modals & Viewers](frontend_modals_viewers.md), [Frontend Team](frontend_team.md) 참조.

| 파일 | 역할 | 주요 인터페이스 / Export |
| :--- | :--- | :--- |
| `src/hooks/useDashboardWorkerSync.ts` | Worker 증분 동기화·UI 영속화(`compute_delta` 80ms/1s, `patch_previews` 280ms, in-flight 백프레셔·5s 워치독, Ack 250ms/일반 2s 저장) | `useDashboardWorkerSync` |
| `src/hooks/useHerdrSync.ts` | `useDashboardWorkerSync` 위임, HUD/트레이, Hydration, 팀 메타/삭제 리스너, 적응형 45s/90s/120s Worktree 폴링·Post-Scan 쿨다운·경량 시그니처, `mainInBackground` 동기화 | `useHerdrSync` |
| `src/hooks/useGlobalShortcuts.ts` | 전역 단축키(`UpdateModal` 차단, `review_only` 격리, `escapeCascade`, `e.repeat` 가드, 줌/폰트, `Ctrl+1..4`/`N/F/K/P/M`, `Alt+0..9`, `Ctrl+Shift+*`) | `useGlobalShortcuts`, `jumpToNextActionable` |
| `src/hooks/useActiveStoreValue.ts` | Keep-Alive 비활성 뷰 구독 동결(비활성 시 0-리렌더, 재활성 시 즉시 동기화) | `useActiveAppStore`, `useActiveAppStoreShallow`, `useActiveUiStore`, `useActiveUiStoreShallow` |
| `src/hooks/usePointerReorder.ts` | Pointer Events 드래그 순서 변경(`insert`/`swap`, 6px 임계, `itemAttribute`/`ids` 필터, DOM Rect 캐시+rAF) | `usePointerReorder`, `reorderIds`, `swapIds` |
| `src/hooks/useResizableModalWidth.ts` | Markdown/Code 뷰어 드래그 폭 리사이즈 + `localStorage` 영속화 + 더블클릭 복원 | `useResizableModalWidth` |
| `src/hooks/useFileIndexWarmup.ts` | 포커스 카드 프로젝트만 1200ms 디바운스 후 파일 인덱스 워밍 (`review_only` 스킵) | `useFileIndexWarmup` |
| `src/hooks/useUpdateChecker.ts` | `appVersion` 1회 캐싱, 요청 시퀀스 가드, 부팅/수동 Stable·Beta 체크, 채널 전환·정식 롤백·Skip 영속화 | `useUpdateChecker`, `runManualUpdateCheck`, `setUpdateChannelPreference`, `persistStableChannelOnRollback`, `runStableRollbackCheck`, `skipUpdateVersion`, `clearSkippedUpdateVersion` |
| `src/hooks/useCompanionWindowMode.ts` | 창 폭 rAF 감시 기반 Full↔Companion Rail 히스테리시스 자동 모핑 및 Full 창 크기 영속화 훅 (`review_only` 모드 자동 비활성 가드) | `useCompanionWindowMode` |
| `src/hooks/useLivingPillSync.ts` | 명령형 `subscribe` 기반 0-리렌더 백그라운드 Living Pill 동기화 및 오버레이 직접 답장 턴 동기화 훅 (`review_only` 모드 오버레이 숨김 가드) | `useLivingPillSync` |
| `src/hooks/useRelativeTimeTick.ts` | 포그라운드 전용 60초 상대 경과시간(`7m`) 틱 훅 (`DISABLED_SNAPSHOT = () => 0` 티어링 차단, 비활성 시 타이머 0개, 숨김/BG 시 즉시 스킵 + `useRelativeTimeTick.test.ts`) | `useRelativeTimeTick`, `subscribeTicker` |
| `src/hooks/useRunningPrWorkers.ts` | 내 PC에서 실행 중인 PR 수정 워크트리 인덱스를 `computedStructureToken` `WeakMap` 원시 시그니처로 0-리렌더 구독하는 훅 (`enabled === false` 시 0-cost) | `useRunningPrWorkers` |
| `src/hooks/useForceRerequestOffers.ts` | 동일 커밋 중복 가드로 스킵된 리뷰어에 대해 15초 TTL(상한 32건, 언마운트 타이머 자동 정리) 1클릭 `강제 재요청` 오퍼 상태를 관리하는 훅 | `useForceRerequestOffers` |

---

## 4. Core Pure Utils (`src/utils/`)

| 파일 | 역할 | 주요 인터페이스 / Export |
| :--- | :--- | :--- |
| `src/utils/bgOverlay.ts` | 백그라운드 최우선 카드·1H+ 리뷰 HUD 선정, 표시 시간 정규화, 페이로드/위치 프리셋 | `BG_OVERLAY_POSITION_PRESETS`, `BG_OVERLAY_DURATION_QUICK_PRESETS`, `DEFAULT_BG_OVERLAY_DURATION_SECS`, `normalizeBgOverlayDurationSecs`, `normalizeBgOverlayPosition`, `selectTopBgOverlayCandidate`, `buildBgOverlayPayload`, `buildAutoReviewTimeoutBgOverlayPayload`, `buildPreviewBgOverlayPayload` |
| `src/utils/uiZoom.ts` | Tauri `set_zoom` 전역 UI 확대/축소(`70%~150%`, 10% step) 및 `localStorage` 영속화 (+ UT) | `DEFAULT_UI_ZOOM`, `MIN_UI_ZOOM`, `MAX_UI_ZOOM`, `UI_ZOOM_STEP`, `clampUiZoom`, `stepUiZoom`, `formatUiZoomPercent`, `readStoredUiZoom`, `writeStoredUiZoom` |
| `src/utils/terminalFont.ts` | AI 터미널 폰트 크기(`9~24px`, 1px step) 및 `localStorage` 영속화 (+ UT) | `DEFAULT_TERMINAL_FONT_SIZE`, `MIN_TERMINAL_FONT_SIZE`, `MAX_TERMINAL_FONT_SIZE`, `TERMINAL_FONT_STEP`, `clampTerminalFontSize`, `stepTerminalFontSize`, `readStoredTerminalFontSize`, `writeStoredTerminalFontSize` |
| `src/utils/shortcutActions.ts` | 활성 뷰 DOM 카드 조회, Radar 이동/독 순환/`Enter` Flow 워크트리 직접 진입, 탭 분할/포커스, `Ctrl+N` 점프, Shell/AI 실행 (`keyboardCardGrab` 위임) | `readBoardCards`, `openOrLaunchCard`, `toggleSelectedTerminal`, `selectRadarProjectByIndex`, `moveRadarSpatial`, `buildActionableCardList`, `jumpToNextActionable`, `moveQueueSelection`, `stepKeyboardCardGrab`, `commitKeyboardCardGrab`, `cancelKeyboardCardGrab`, `cycleCurrentWorktreeTab`, `toggleActiveTabSplit`, `switchSplitTerminalFocus`, `spawnShellTabInAttachedWorktree`, `openAiLauncherForAttachedWorktree` |
| `src/utils/keyboardCardGrab.ts` | 키보드 그랩-교환(`Ctrl+Shift+Alt+화살표`) 상태 머신 유틸 | `stepKeyboardCardGrab`, `commitKeyboardCardGrab`, `cancelKeyboardCardGrab` |
| `src/utils/escapeCascade.ts` | `Esc` 단계적 닫기 캐스케이드(모달/Flow/검색/좌문서 분할/드로어) | `handleGlobalEscapeKey` |
| `src/utils/performanceSettings.ts` | 터미널 Scrollback/Attach History/Split 스케일/BG 절전/저전력 모션 정규화 (+ UT) | `DEFAULT_TERMINAL_SCROLLBACK_LINES`, `DEFAULT_ATTACH_HISTORY_LINES`, `normalizeScrollbackLines`, `computeSplitScrollbackLines`, `normalizeAttachHistoryLines`, `stepScrollbackLines`, `stepAttachHistoryLines`, `normalizePerformanceSettings` |
| `src/utils/docSplitWorkspace.ts` | `Alt+W` 일반 좌문서\|우터미널 자동 바인딩(**열린 문서 `rootPath` 워크트리 live 터미널 최우선 부착** · Companion 자동 해제 · Flow 화면에서는 일반 좌문서로 인플레이스 전환)·`returnToFlowFromBrowseFiles`(열린 코드/마크다운 뷰어 정리 후 Flow 복귀)·`Alt+Shift+W` Flow 스플릿 토글(`toggleFlowWorkspaceSplitMode`)·공용 종료(`closeDocTerminalSplitMode`) 및 단계별 `Esc` 복귀 | `ActiveWorktreeScope`, `DocSplitEscapeOutcome`, `resolveSmartActiveWorktreeScope`, `closeDocTerminalSplitMode`, `returnToFlowFromBrowseFiles`, `toggleDocTerminalSplitMode`, `toggleFlowWorkspaceSplitMode`, `handleDocSplitEscape` |
| `src/utils/openWorktreeVscode.ts` | 활성/선택 Worktree 경로 해석 및 VS Code 실행 헬퍼 | `resolveActiveWorktreePath`, `openWorktreeInVscode` |
| `src/utils/teardownUiCleanup.ts` | 단건/일괄 Worktree 삭제 시 UI/선택/분할/그랩 원자 정리 헬퍼 | `cleanupUiForRemovedWorktrees`, `RemovedWorktreeTarget` |
| `src/utils/radarAutoReview.ts` | Radar 자동 리뷰 Worktree 식별·PR 추출·상태 배지·파티셔닝 (+ UT) | `AUTO_REVIEW_NEST_ID`, `isAutoReviewWorktreePath`, `extractAutoReviewPrNumberFromPath`, `resolveAutoReviewRowStatus`, `partitionRadarLanesForAutoReview`, `RadarAutoReviewItem`, `AutoReviewRowStatus` |
| `src/utils/worktreeDisplay.ts` | 공용 Worktree 표시·세션명·리베이스/분리 HEAD 복구 브랜치 제안 (+ UT) | `shortCommitSha`, `extractWorktreeFolderSlug`, `suggestRecoveryBranchName`, `isUnexpectedDetachedWorktree`, `resolveWorktreeDisplay`, `ResolveWorktreeDisplayInput`, `ResolvedWorktreeDisplay` |
| `src/utils/modalGuard.ts` | 블로킹 모달/메뉴 열림 판별 공용 가드 (+ UT) | `BlockingModalState`, `hasBlockingModalOpen` |
| `src/utils/updatePolicy.ts` | 업데이트 팝업/채널/프리릴리즈/포맷/What's New/DEV Mock (+ UT) | `normalizeVersion`, `isPrereleaseVersion`, `normalizeUpdateChannel`, `shouldShowUpdatePopup`, `formatBytes`, `formatReleaseDate`, `resolveReleaseNotesMarkdown`, `buildMockUpdateResult` |
| `src/utils/htmlEscape.ts` | 0-dep HTML 엔티티 이스케이프 유틸 | `escapeHtml` |
| `src/utils/fileTypes.ts` | 0-dep 파일 확장자 판별 유틸 | `isMarkdownFile` |
| `src/utils/format.ts` | 경과 시간/경로 포맷터, 프로젝트 컬러 팔레트 (+ UT) | `formatElapsed`, `formatCompactElapsed`, `shortPath`, `PROJECT_COLORS` |
| `src/utils/themes.ts` | 내장 테마·밀도 프리셋 및 xterm 팔레트 동기화 | `THEME_PRESETS`, `RADAR_DENSITY_PRESETS`, `getThemePreset`, `getRadarDensityPreset`, `applyThemeToDom`, `readStoredTheme` |
| `src/utils/terminalSplit.ts` | Radar 네비 폭·분할 비율·탭별 짝궁 Shell 영속화·탭 그룹화 (+ UT) | `TerminalSlot`, `SplitDirection`, `TabSplitEntry`, `WorkspaceTabSlot`, `clampRadarNavWidthPx`, `clampSplitPaneRatio`, `clampSplitHorizontalRatio`, `readStoredTabSplits`, `writeStoredTabSplits`, `buildWorkspaceTabSlots`, `resolvePrimaryAddressForTab`, `getCycledWorkspaceTab` |
| `src/utils/spatialNav.ts` | Board 뷰 2D 화면 좌표 기반 카드 탐색 | `findNextCardInDirection`, `CardRect`, `NavDirection` |
| `src/utils/worktreeSessions.ts` | Worktree 내 live 세션 정렬·Shell 6개 제한·탭 순환/선택 헬퍼 | `MAX_SHELLS_PER_WORKTREE`, `isPlainShellSession`, `countWorktreeLiveShells`, `cardKeyForSession`, `getWorktreeLiveSessions`, `pickPreferredWorktreeSession`, `getCycledSession` |
| `src/utils/worktreeLaunchGuard.ts` | 원시 `terminals` 0ms live 재확인 가드(중복 AI 스폰 차단), 워크트리 `lastAgentByWorktree` 우선 실행/라벨 해석, 명시적 `finished`/`removed` 한정 detach·원시 형제 탭 전환 순수 헬퍼 (+ UT) | `FindLiveTerminalOptions`, `ResolveWorktreeLaunchOptions`, `AttachedDetachOutcome`, `ResolveAttachedDetachInput`, `findLiveTerminalForWorktree`, `resolveWorktreeLaunchArgv`, `resolveWorktreeLaunchLabel`, `resolveAttachedDetachOutcome` |
| `src/utils/worktreePrBadge.ts` | Worktree `#PR` 뱃지 3상태(`auto`/`manual`/`hidden`) 해석/패치 (+ UT) | `WorktreePrBadgeMode`, `ResolvedWorktreePrBadge`, `getCanonicalWorktreeBranch`, `shouldShowWorktreePrPrefix`, `resolveWorktreePrBadge`, `getWorktreePrBadgeMode`, `buildWorktreeMetaWithPrOverride`, `selectWorktreeMatchedOpenPr` |
| `src/utils/worktreeReviewStatus.ts` | 공용 Outgoing 리뷰 O(1) 셀렉터·단일 PR 해석·팔레트 (+ UT) | `WorktreeReviewStatusKind`, `WorktreeReviewTone`, `WorktreeReviewTonePalette`, `WorktreeOutgoingReviewSummary`, `SelectCanonicalWorktreeAuthoredReviewOptions`, `ResolveCanonicalWorktreePrInput`, `CanonicalWorktreePr`, `TerminalHeaderPrBadge`, `getWorktreeReviewTonePalette`, `selectWorktreeAuthoredReview`, `selectCanonicalWorktreeAuthoredReview`, `resolveCanonicalWorktreePr`, `resolveWorktreeOutgoingReviewStatus`, `resolveTerminalHeaderPrBadge` |
| `src/utils/prWorkingStatus.ts` | 내 오픈 PR ↔ 로컬 실행 중 워크트리 매칭 순수 엔진(256 캐시 + UT) | `RunningPrMatchSource`, `RunningPrWorkerEntry`, `RunningPrWorktreeMatch`, `RunningPrWorkerIndex`, `RunningPrQuery`, `EMPTY_RUNNING_PR_WORKER_INDEX`, `extractRepoKeyFromPrUrl`, `buildRunningPrWorkerIndex`, `findRunningWorkerForPr` (+ `prWorkingStatusCache.ts` re-export) |
| `src/utils/prWorkingStatusCache.ts` | `computedStructureToken` `WeakMap` O(1) 시그니처 캐시·툴팁 | `getCachedRunningPrWorkerIndex`, `selectRunningPrWorkersSig`, `formatPrWorkingTooltip` |
| `src/utils/agents.ts` | AI CLI 프리셋(Codex Inline `--no-daemon --no-alt-screen --approve-for-me`·안전모드 `--no-daemon --no-alt-screen`), `parseAgentArgv`, YOLO 프리뷰, 재개/그룹/브랜치 prefix | `AGENT_OPTIONS`, `RESUME_AGENT_OPTIONS`, `CodexYoloMode`, `normalizeCodexYoloMode`, `parseAgentArgv`, `formatEffectiveCommand`, `DEFAULT_PROJECT_GROUPS`, `BRANCH_PREFIXES` |
| `src/utils/worktreeRefreshScheduler.ts` | 적응형 Post-Scan 쿨다운·45s/90s/120s 백오프·시그니처·삭제 필터 (+ UT) | `DEFAULT_PERIODIC_WORKTREE_POLL_MS`, `SLOW_SCAN_THRESHOLD_MS`, `VERY_SLOW_SCAN_THRESHOLD_MS`, `MAX_POST_SCAN_COOLDOWN_MS`, `computePostScanCooldownMs`, `computeNextPeriodicWorktreePollMs`, `computeWorktreesMapSignature`, `filterRecentlyRemovedWorktreesMap` |
| `src/utils/worktreeStorage.ts` | Worktree 루트 모드 정규화, 용량 포맷/사용률, 15/3 GiB 가드, 미디어 뱃지 및 C++/C# 팁 (+ UT) | `WORKTREE_LOW_SPACE_WARN_BYTES`, `WORKTREE_CRITICAL_SPACE_BLOCK_BYTES`, `DriveMediaBadgeMeta`, `normalizeWorktreeRootMode`, `formatStorageBytes`, `computeVolumeUsedPercent`, `isLowDiskSpace`, `isCriticalDiskSpace`, `getDriveMediaBadgeMeta`, `getDriveMediaBadgeStyle`, `DEV_DRIVE_CPP_CSHARP_TIPS` |
| `src/utils/missionDetector.ts` | Zero-Input 자동 미션 감지기(프롬프트·출력·브랜치에서 `Dev`/`Review`/`Fix`/`Refactor` 및 PR 번호·URL 추출) | `MISSION_KINDS`, `MISSION_KIND_META`, `parseMissionFromText`, `parseMissionFromBranch`, `mergeAutoMission`, `resolveEffectiveMission`, `normalizeMissionKind`, `normalizePrNumber`, `normalizePrUrl` |
| `src/utils/liveDigest.ts` | Worker 안전 0-dep Live Digest·단계 분류·가로선/크롬 차단·툴 우선·6초 홀드 (`liveDigest.test.ts`) | `LiveActivityStage`, `LIVE_ACTIVITY_STAGE_META`, `stripAnsiFast`, `isDecorativeOrRuleLine`, `isNoiseActivityLine`, `sanitizeActivityLine`, `detectLiveActivityStage`, `formatLiveDigestForStage`, `pickCleanPreviewTail`, `extractLiveActivityDetail`, `extractLiveActivityDigest`, `resolveHeldLiveDigest` |
| `src/utils/smartReplyChips.ts` | 스토어 비의존 순수 Smart Reply Chips 추출기(`quickReply.ts` re-export) | `SmartReplyChipKind`, `SmartReplyChipTone`, `SmartReplyChip`, `extractSmartReplyChips` |
| `src/utils/aiSubmitGuard.ts` | **범용 AI CLI(Codex/Gemini/Claude/Agy 등) 조건부 엔터 제출 보증 엔진** — `readTerminalScreenTail` 실시간 원본 화면 우선 조회 + `codex-cli 0.180.0` 모델/에이전트 푸터 스킵 + 전송 직전 stale 프리뷰 조기 중단 차단 + 50% 스플릿 줄바꿈 래핑 입력창 감지 + `submitAiTerminalEnter(address, isCodex)` 부착 스트림 직접 구제(Codex `Right→Enter` / 타 AI 단독 `\r`)를 최대 2회 안전 전송(일반 Shell·실행 중·턴 증가·빈 입력창·권한/보안/Trust 프롬프트는 절대 미발송, + `aiSubmitGuard.test.ts`) | `CODEX_SUBMIT_SETTLE_MS`, `DEFAULT_AI_SUBMIT_SETTLE_MS`, `SECOND_SUBMIT_CHECK_DELAY_MS`, `AiSubmitFollowupInput`, `hasActiveAiWorkingPreview`, `hasExplicitlyEmptyComposer`, `isPromptLikelyStillInComposer`, `shouldSendAiSubmitFollowup`, `ensureAiPromptSubmitted` |
| `src/utils/quickReply.ts` | Zero-Terminal 퀵 답장 엔진(XTerm 0개 직접 전송 + 전송 직전 프리뷰 스냅샷 캡처·`aiSubmitGuard` 범용 AI CLI 엔터 제출 보증 연동 + `liveDigest` re-export + UT) | `SmartReplyChip`, `extractLiveActivityDetail`, `extractLiveActivityDigest`, `extractSmartReplyChips`, `dispatchQuickReply` |
| `src/utils/companionLayout.ts` | Companion 창 폭 히스테리시스·양방향 창 위치/크기·`alwaysOnTop` 영속화 (+ `companionLayout.test.ts`) | `COMPANION_ENTER_WIDTH_PX`, `COMPANION_EXIT_WIDTH_PX`, `SavedWindowBounds`, `resolveCompanionMode`, `clampFullWindowSize`, `clampCompanionWindowBounds`, `readSavedFullWindowBounds`, `writeSavedFullWindowBounds`, `readSavedCompanionWindowBounds`, `writeSavedCompanionWindowBounds`, `readSavedAlwaysOnTop`, `writeSavedAlwaysOnTop` |
| `src/utils/sessionAck.ts` | Zen/Radar/Companion 공용 `완료 확인` 헬퍼(Gemini/Auto-Review ack·낙관적 롤백·Recap·SFX + `sessionAck.test.ts`) | `computeSessionReadyStamp`, `acknowledgeReadySession`, `AcknowledgeReadySessionOptions`, `AcknowledgeReadySessionResult` |
| `src/utils/shellFavorites.ts` | 독립 Shell 즐겨찾기 정규화·중복 방지·50개 상한 CRUD (+ `shellFavorites.test.ts`) | `MAX_SHELL_FAVORITES`, `normalizeFavoritePathKey`, `deriveDefaultFavoriteLabel`, `normalizeShellFavorites`, `isSameFavoritePath`, `addShellFavorite`, `updateShellFavorite`, `removeShellFavorite` |
| `src/utils/perfMetrics.ts` | 비활성 0-cost 성능 지표 수집기(Worker·INP·Long-Frame·`applyBatch` Hz·XTerm·JS Heap·Git 스캔·백프레셔·즉시 에코 + UT) | `isPerfHudActive`, `setPerfHudActive`, `recordApplyBatch`, `recordWorkerRoundTrip`, `recordXtermMetrics`, `recordShortcutInputToPaint`, `recordLongFrame`, `recordWorktreeScanDuration`, `recordWorkerBackpressureCoalesced`, `recordXtermImmediateEcho`, `getPerfMetricsSnapshot`, `resetPerfMetrics` |
| `src/utils/perfHudProbes.ts` | `PerfProfilerHud` 오픈 시에만 동작하는 패시브 `keydown`→이중 rAF Input→Paint 프로브 및 `>50ms` Long-Frame rAF 탐지기 (`document.hidden` 자동 일시정지) | `LONG_FRAME_THRESHOLD_MS`, `startPerfHudProbes` |

---

## 5. Layout, Shared & Overlay HUD Components

| 파일 | 역할 | 주요 인터페이스 / Export |
| :--- | :--- | :--- |
| `src/components/overlay/BgOverlayToast.tsx` | Living Pill 오버레이 오케스트레이터(`?overlay=1`): `pill`/`alert`/`expanded` 3모드 전환 및 설정 미리보기 타이머 제어 | `BgOverlayToast` |
| `src/components/overlay/LivingPillCompact.tsx` | `308×44px` Zero-Blur 백그라운드 다이나믹 아일랜드 상시 캡슐(진행·대기·PR 펄스, 클릭 펼침, 더블클릭 본창 복귀) | `LivingPillCompact` |
| `src/components/overlay/LivingPillAlertCard.tsx` | `488×176px` 확장 액션 배너(Smart Chips 원클릭 무포커스 전송 + 선택적 키보드 포커스 1줄 Quick Reply) | `LivingPillAlertCard` |
| `src/components/overlay/LivingPillExpandedDrawer.tsx` | `390×360px` Living Pill 미니 드롭다운(실행 중 워커 최대 5건 Live Digest + Reviews 최대 4건 + 본창 열기) | `LivingPillExpandedDrawer` |
| `src/components/shared/QuickReplyBar.tsx` | Full/Rail/Zen 공용 Zero-Terminal 퀵 답장 바(Smart Reply Chips + 1줄 Enter 즉시 전송, `variant="default"\|"zen_pill"`, `React.memo`, Zero-Blur) | `QuickReplyBar` |
| `src/components/shared/SlidingPillTabs.tsx` | Zero-Blur GPU 슬라이딩 Pill 스위처(`value: T \| null` 미선택 지원, 저전력 스냅, `React.memo`) | `SlidingPillTabs`, `SlidingPillOption` |
| `src/components/layout/LeftNavRail.tsx` | 좌측 `48px` 네비게이션 레일(`Radar`/`Queue`/`Zen`/`Reviews`·`Alt+W` 활성 해제/클릭 이탈·Quick Dispatch·Recap·Settings, `React.memo`) | `LeftNavRail` |
| `src/components/layout/TopBarStatusCapsule.tsx` | `TopStatusBar` 상태 캡슐(`All clear ▾`/`Action`/`Ready`/`Run ▾`·`Next →`·`Alt+W` 자동 해제 점프, `React.memo`) | `TopBarStatusCapsule` |
| `src/components/layout/AutoApproveTogglePill.tsx` | `TopBarStatusCapsule` 우측 자동승인 토글(`자동승인 ON · 리뷰/전체`·누적 오도미터·절전 방지, `React.memo`) | `AutoApproveTogglePill` |
| `src/components/layout/GlobalQuickDispatchPopover.tsx` | 전역 Zero-Blur Quick Dispatch 팝오버(신규 Worktree 0ms 닫힘+Radar 생성 중 카드·live AI 전달·코멘트 반영 자동 재리뷰 예약) | `GlobalQuickDispatchPopover` |
| `src/components/shared/MissionBadges.tsx` | 초슬림 미션 배지(`MissionBadges`: 작업 유형 + 선택적 PR# 원클릭 브라우저 열기·`hidePr` 지원), 1줄 공용 태그 피커(`MissionTagPicker`), Hire 모달용 접이식 1줄 바(`MissionOptionalTagBar`) | `MissionBadges`, `MissionTagPicker`, `MissionOptionalTagBar` |
| `src/components/shared/StatusBadge.tsx` | 상태 알약 뱃지 (`React.memo`) | `StatusBadge` |
| `src/components/shared/LiveDigestLine.tsx` | 전 뷰 공용 Zero-Blur·0-구독 1줄 AI 활동 요약 + 단계 마이크로 뱃지 (`React.memo`) | `LiveDigestLine` |
| `src/components/shared/PrWorkingSpinnerBadge.tsx` | Reviews 내 PR·Time to Chill·Companion Rail 공용 Zero-Blur 수정 중 워크트리 스피너 배지(`pill`/`compact`/`scenic`/`repo_group`, `.jjdr-run-spinner` BG 절전 상속, 1클릭 터미널 열기/Peek, `React.memo`) | `PrWorkingSpinnerBadge`, `PrWorkingSpinnerVariant`, `PrWorkingSpinnerBadgeProps` |
| `src/components/shared/HerdrHealthBanner.tsx` | `herdr-core` 연결 장애 안내 & 재연결 배너 | `HerdrHealthBanner` |
| `src/components/shared/AppErrorBoundary.tsx` | 루트/터미널 드로어 이중 격리 Zero-Blur React ErrorBoundary (`[진단 복사]`·`[화면 복구]`·`[앱 새로고침]`) | `AppErrorBoundary` |
| `src/components/shared/StartupSplash.tsx` | 초기 Hydration + `herdr-core` 첫 스냅샷 판정 완료 전 표시되는 초경량 Zero-Blur 시작 스플래시 및 공용 Zen 마스코트 브랜드 아이콘(`BrandMascotIcon`) | `StartupSplash`, `BrandMascotIcon` |
| `src/components/shared/PerfProfilerHud.tsx` | `React.lazy` Zero-Blur 성능 HUD (`Ctrl+Shift+Alt+P`, INP·Long Frames·Git Scan·Echo/Backpressure·Worker·Heap·Rust 통계) | `PerfProfilerHud` |
| `src/components/layout/TopStatusBar.tsx` | `48px` 프레임리스 타이틀바(베타 실행 시 `BETA` 배지·업데이트 필 베타 구분·`TopBarStatusCapsule`·`AutoApproveTogglePill`·통합 캡슐) | `TopStatusBar` |
