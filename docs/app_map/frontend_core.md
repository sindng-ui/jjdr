# Frontend Core Map (`src/` Entry, Stores, Workers, Core Hooks & Utils)

> [← 전체 지도 (`APP_MAP.md`)](../../APP_MAP.md) · 관련 맵: [Backend Core](backend_core.md) · [Frontend Views](frontend_views.md) · [Frontend Zen](frontend_zen.md) · [Frontend Modals & Viewers](frontend_modals_viewers.md) · [Frontend Team](frontend_team.md)

프론트엔드 진입점, 도메인 타입, Tauri IPC 브릿지, Web Worker & Zustand 스토어, 공용 훅/유틸리티, 전역 레이아웃·배지·백그라운드 오버레이 HUD를 정의합니다.

---

## 1. Entry, Types, IPC Bridge & Global Styles

| 파일 | 역할 | 주요 인터페이스 / Export |
| :--- | :--- | :--- |
| `src/main.tsx` | 앱 엔트리 포인트 (`?overlay=1` 쿼리 시 초경량 `<BgOverlayToast />`만 단독 마운트, 일반 실행 시 `<App />`) | `main` |
| `src/App.tsx` | 외곽 쉘(`h-full overflow-hidden`) + 22px 플로팅 라운드 캔버스 레이아웃 (`Radar` 상단 `<RadarProjectDock />` + 고정 2-Pane `<RadarBoardView />` / `<AttachedTerminalDrawer />`, `Queue` `<AttentionBoard />`, `Zen` `<ZenModeView />`), `<AppSyncControllers />`(전역 훅 6종 격리·`useReviewCommentNotifier` 포함)·`<AppModals />`·`<AppToast />`·최상단(`z-[100]`) `<ReviewCommentAlertModal />` 분리 | `App` |
| `src/index.css` | 4-Theme(`aurora`/`lounge`/`nordic`/`botanical`) Floating Canvas & Squircle Zero-Blur 디자인 시스템 전역 CSS 변수, 포커스/스크롤바 및 `[data-jjdr-idle="true"]` BG/저전력 애니메이션 일시정지(CSS + Tailwind `.animate-spin/.animate-pulse/.animate-bounce/.animate-ping`) 스타일시트 | `:root[data-theme=*]`, `:root[data-jjdr-idle="true"]`, Tailwind v4 entry |
| `src/types/domain.ts` | 프론트엔드 전체 도메인, 성능 설정(`terminal_scrollback_lines`, `terminal_attach_history_lines`, `bg_power_save_enabled`, `low_power_animations`), `RootCardMode`, `BgOverlayPosition`/`BgOverlayPayload`, Worktree 카드 메타, UI 영속화, 업데이트 체크/진행률, Gemini CLI 브릿지 상태(`GeminiTransitionEntry`/`GeminiSessionDiagnostic`/`GeminiBridgeStatus`), GitHub ETag 팀 자동 리뷰(`TeamOrchestrationSettings`/`TeamStatusSnapshot`/`TeamDiagnosticEvent`/`GithubTestResult`/`GithubReviewerCandidate`/`AutoReviewJob`(요청 시각 `requested_at_ms`·완료 검증 `review_verified`·증거 `completion_evidence` 포함)/`PrReviewCandidate`/`ReviewRequestWithAssignments`/`SubmitTeamReviewResult`) 및 Worker 결과 타입 | `AppSettings`, `TerminalInfo`, `ProjectConfig`, `WorktreeInfo`, `WorktreeCardMeta`, `RootCardMode`, `BgOverlayPosition`, `BgOverlayPayload`, `OverlayOpenCardEvent`, `PersistedUiState`, `UpdateCheckResult`, `UpdateProgressEvent`, `DownloadOutcome`, `GeminiTransitionEntry`, `GeminiSessionDiagnostic`, `GeminiBridgeStatus`, `TeamOrchestrationSettings`, `TeamStatusSnapshot`, `TeamDiagnosticEvent`, `GithubTestResult`, `GithubReviewerCandidate`, `AutoReviewJob`, `PrReviewCandidate`, `ReviewRequestWithAssignments`, `SubmitTeamReviewResult`, `EnrichedSession`, `DashboardWorkerResult` |
| `src/services/tauriBridge.ts` | Tauri `invoke` / `Channel<ArrayBuffer>` / `listen` 타입 안전 래퍼 | 모든 백엔드 커맨드 |
| `src/services/tauriMaintenanceBridge.ts` | 전체 세션 일괄 종료(`killAllTerminals`) 및 Radar 다중 Worktree 배치 삭제(`teardownWorktreesBatch`, `listenWorktreeBatchTeardownResult`) IPC 브릿지 | `killAllTerminals`, `teardownWorktreesBatch`, `listenWorktreeBatchTeardownResult`, `WorktreeBatchTeardownItemResult`, `WorktreeBatchTeardownResultEvent` |
| `src/services/tauriCompanionBridge.ts` | Companion Rail 창 크기/항상 위 제어 및 Living Pill 오버레이 리사이즈·포커스·직접 답장 IPC 브릿지 | `windowSetAlwaysOnTop`, `windowGetLogicalSize`, `windowToggleCompanionSize`, `resizeOverlayWindow`, `setOverlayInteractiveFocus`, `overlayQuickReply`, `dismissLivingPillSession`, `listenOverlayActionSent`, `listenLivingPillHidden` |

---

## 2. Web Worker & Zustand Stores

| 파일 | 역할 | 주요 인터페이스 / Export |
| :--- | :--- | :--- |
| `src/workers/dashboardLogic.ts` | 순수 함수: live 세션 전용 필터링, OS 시스템 경로 고아 차단, 일반 Shell `Ready` 오분류 방지(`isPlainShellTerminal`), 무인 자동 리뷰 Folder Trust 대기(`isAutoReviewFolderTrustPending`) 시 `running` 버킷 유지(우측 드로어 팝업/포커스 탈취 차단), Queue Worktree 카드 단위 중복 제거(`byBucket`/`sessions`/`counts`), `permission` 전용 승인 판별, 장시간 `working` 세션의 `running` 버킷 유지(Zen/노티 오노출 방지, `isStuck`은 경고 뱃지 전용), 라벨+CWD 재매핑, 커스텀 순서 정렬 | `classifyBucket`, `computeDashboard`, `normalizePath`, `isSystemPath`, `isPlainShellTerminal`, `isPermissionApprovalPending`, `isAutoReviewFolderTrustPending` |
| `src/workers/dashboardIncremental.ts` | `dashboardWorker` 상태 유지형 증분 처리기(`createDashboardWorkerDispatcher` 경량 `preview_delta` 응답 + `liveDigest` 사전 계산·`compute_delta` 변경 프리뷰 델타 병합·`patch_previews` 버킷 변화 시 full 자동 폴백 + `dashboardIncremental.test.ts`) | `PreviewDeltaEntry`, `DashboardWorkerMessage`, `DashboardWorkerResponse`, `patchDashboardPreviews`, `createDashboardWorkerDispatcher`, `createDashboardWorkerSession` |
| `src/workers/dashboardWorker.ts` | 전용 Web Worker 엔트리 (`createDashboardWorkerDispatcher` 경량 델타/증분 세션 호스트) | `onmessage` → `dispatchMessage` → `postMessage` |
| `src/utils/reconcileDashboard.ts` | `DashboardWorkerResult` 구조적 공유 리컨실러 (변화 없는 레인·셀·세션·그룹·카운트 객체 참조 유지로 대시보드 리렌더링 폭주 차단 + `reconcileDashboard.test.ts`) | `reconcileDashboardResult` |
| `src/store/appStoreHelpers.ts` | `useAppStore` 분리 순수 헬퍼(`capRecordEntries`, `isSameHealth`, `normalizeWorktreeMetaEntry`, `indexAuthoredReviews`, `normalizeAppSettings`, `DEFAULT_PROMPT_PRESETS`, `DEFAULT_SETTINGS`, `EMPTY_COMPUTED`, O(변경 수) 경량 델타 적용기 `applyPreviewDeltaToComputed`) | `capRecordEntries`, `isSameHealth`, `normalizeWorktreeMetaEntry`, `indexAuthoredReviews`, `normalizePromptPresets`, `normalizeAppSettings`, `applyPreviewDeltaToComputed`, `DEFAULT_PROMPT_PRESETS`, `DEFAULT_SETTINGS`, `EMPTY_COMPUTED` |
| `src/store/useAppStore.ts` | 도메인 상태 Atomic Zustand 스토어 (`appStoreHelpers` 위임, `applyComputedPreviewDelta` 경량 패치, `setComputed` 무변경 0-notify, 단건/일괄 Worktree 삭제 시 메타/미션/에이전트 동시 정리, 유계 상한 `ackTurns`/`ackedSnapshots` 300·`lastAgentByWorktree` 200·`autoMissionByWorktree` 150·`worktreeMeta` 400·`worktreeOrderByProject` 100·`queuedPrompts` 200세션/20개 + `useAppStore.test.ts`) | `terminals`, `previews`, `projects`, `worktreesByProject`, `removingWorktreePaths`, `markWorktreeRemoving`, `finishWorktreeRemoving`, `finishWorktreesRemovingBatch`, `ackedSnapshots`, `acknowledgeSession`, `clearAckedSnapshot`, `worktreeMeta`, `mergeWorktreeMeta`, `autoMissionByWorktree`, `recordWorktreePromptMission`, `recordTerminalPromptMission`, `worktreeOrderByProject`, `teamSnapshot`, `autoReviewJobs`, `autoReviewJobsByWorktree`, `authoredReviews`, `authoredReviewsByPr`, `authoredReviewsByBranch`, `computed`, `setComputed`, `applyComputedPreviewDelta`, `DEFAULT_PROMPT_PRESETS` |
| `src/store/uiStoreTypes.ts` | `useUiStore` 분리 도메인 타입 정의 (`UiStoreState`, `mainInBackground`, `ViewMode`, `ZenModeTab`, `BoardFocusSnapshot`, 모달/드로어/리뷰 피커 타겟 인터페이스) | `UiStoreState`, `ViewMode`, `ZenModeTab`, `ZenDispatchStep`, `ZenHiredSoloState`, `ZenHiringState`, `BoardFocusSnapshot`, `ReviewPickerTarget`, `DiffModalTarget`, `TeardownModalTarget`, `LaunchModalTarget`, `EditWorktreeTarget`, `WorktreeContextMenuTarget`, `MarkdownViewerTarget`, `CodeViewerTarget`, `CardGrabState` |
| `src/store/useUiStore.ts` | UI/모달/선택/백그라운드 상태(`mainInBackground`/`setMainInBackground`)·장기 맵 상한(`zenRecentAckedAt`/`zenDismissedStamps`/`lastSessionByCardKey` 200건)·3대 뷰 모드(`radar`/`queue`/`zen` 및 `savedBoardFocus` 스냅샷 복원)·Radar v2 폭/Quiet Standby·탭별 상하 분할·Zen 탭·드로어/뷰어/팀 리뷰 Zustand 스토어 | `useUiStore`, `mainInBackground`, `setMainInBackground`, `savedBoardFocus`, `setRadarNavWidthPx`, `toggleRadarQuietStandby`, `setTabSplit`, `clearTabSplit`, `setSplitPaneRatio`, `setFocusedTerminalSlot`, `requestSplitFocus`, `setZenReviewSettingsOpen`, `openZenReviewSettings`, `openZenReviews`, `openZenDispatch`, `returnToZenInbox`, `setSettingsOpen`, `setReviewPickerTarget`, `openUpdateModal` (+ `uiStoreTypes.ts` re-export) |

---

## 3. Core Hooks (`src/hooks/`)

> 도메인 전용 훅은 [Frontend Zen](frontend_zen.md), [Frontend Modals & Viewers](frontend_modals_viewers.md), [Frontend Team](frontend_team.md) 참조.

| 파일 | 역할 | 주요 인터페이스 / Export |
| :--- | :--- | :--- |
| `src/hooks/useDashboardWorkerSync.ts` | `useHerdrSync` 분리 Worker 증분 동기화·UI 영속화 훅(명령형 `subscribe` 기반 0-리렌더, 구조적 변경 80ms `compute_delta`, `previews`-전용 변경 280ms `patch_previews`, Companion Rail 실행 중 BG 유예 예외, 30초 경과 타이머 유휴/백그라운드 스킵, 2,000ms 디바운스 JSON 직렬화 중복 차단 `saveUiState`) | `useDashboardWorkerSync` |
| `src/hooks/useHerdrSync.ts` | `useDashboardWorkerSync` 위임, 명령형 `subscribe` 기반 0-리렌더 HUD/트레이 동기화, 초기 Hydration & Zen 시작 라우팅, 완료 1.5초 디바운스/12초 쿨다운 Git 리프레시, `mergeWorktreeMeta` 배치 동기화, `notifiedBlockedRef` 상한(300), GitHub ETag 팀 이벤트 동기화, 포커스·`mainInBackground` 상태 동기화(`markBg`), 45초 Git 변경분-전용 동기화, 재실행 Attach 복원, Calm 알림 | `useHerdrSync` |
| `src/hooks/useGlobalShortcuts.ts` | 키보드 퍼스트 전역 단축키 바인딩(`UpdateModal` 오픈 시 `Esc` 포함 전체 차단, `Ctrl+N/F/K/P/M/1/2/3/4`·Companion Rail에서 `Ctrl+1~4` 창 자동 확장+탭 이동, `Alt+0..9`, `Ctrl+Shift+S/H/T/A/D/F/R`, `Alt+↑↓←→`, `Ctrl+↑↓←→`, `Ctrl+Shift+Alt+↑↓←→`, `Ctrl+Backquote`, `Ctrl+Tab`, `Alt+Enter`, `Enter`, `Esc`) | `useGlobalShortcuts`, `jumpToNextActionable` |
| `src/hooks/useXtermSession.ts` | `xterm.js`(설정 연동 Scrollback + `options.scrollback` 라이브 갱신) + `attachXtermInteractionHandlers` 위임 + WebGL 컨텍스트 손실 자동 DOM 폴백(`rendererMode`: `"webgl"\|"dom"`), `forceRefresh` 즉시 opacity 복원·DOM 안전모드 전환·`reset_stream` 파이프 재연결, `detachTerminal` 직렬화, `visibilitychange` 복귀 리페인트, 자동 재연결, 백프레셔 `ackTerminalBytes`, `createXtermRevealGate` | `useXtermSession`, `UseXtermSessionOptions` |
| `src/hooks/usePointerReorder.ts` | Tauri v2 Windows WebView2 호환 Pointer Events 기반 드래그 순서 변경 공용 훅 (`insert`/`swap`, 6px 임계값, 중첩 충돌 방지 `itemAttribute` + `ids` 화이트리스트 필터, `<button>` 자체 드래그 허용 `allowSelfButton`, DOM Rect 캐시 + `rAF` 쓰로틀) | `usePointerReorder`, `reorderIds`, `swapIds` |
| `src/hooks/useResizableModalWidth.ts` | 내장 Markdown/Code 뷰어 공용 좌·우 드래그 폭 리사이즈 + `localStorage`(`jjdr.viewer_width_px`) 영속화 + 더블클릭 기본 폭 복원 훅 | `useResizableModalWidth` |
| `src/hooks/useFileIndexWarmup.ts` | 포커스된 카드의 프로젝트만 450ms 디바운스 후 백그라운드 파일 인덱스 워밍 트리거 (미포커스 프로젝트 스캔 0) | `useFileIndexWarmup` |
| `src/hooks/useUpdateChecker.ts` | 초기 Hydration + 시작 라우팅(`startupReady`) 완료 2.5초 후 비동기 GitHub 릴리즈 체크, 수동 업데이트 확인 및 Skip 버전 영속화/초기화 훅 | `useUpdateChecker`, `runManualUpdateCheck`, `skipUpdateVersion`, `clearSkippedUpdateVersion` |
| `src/hooks/useCompanionWindowMode.ts` | 창 폭 rAF 감시 기반 Full↔Companion Rail 히스테리시스 자동 모핑 및 Full 창 크기 영속화 훅 | `useCompanionWindowMode` |
| `src/hooks/useLivingPillSync.ts` | 명령형 `subscribe` 기반 0-리렌더 백그라운드 Living Pill 동기화 및 오버레이 직접 답장 턴 동기화 훅 | `useLivingPillSync` |

---

## 4. Core Pure Utils (`src/utils/`)

| 파일 | 역할 | 주요 인터페이스 / Export |
| :--- | :--- | :--- |
| `src/utils/bgOverlay.ts` | 백그라운드 최우선 카드·자동 리뷰 1시간 초과 미완료(`REVIEW 1H+`) HUD 후보 선정(`needs_you` > `ready`), 표시 시간 정규화(`5~3600초`, 기본 `10초`, 빠른 프리셋), 페이로드/미리보기 빌더, 위치 프리셋 | `BG_OVERLAY_POSITION_PRESETS`, `BG_OVERLAY_DURATION_QUICK_PRESETS`, `DEFAULT_BG_OVERLAY_DURATION_SECS`, `normalizeBgOverlayDurationSecs`, `normalizeBgOverlayPosition`, `selectTopBgOverlayCandidate`, `buildBgOverlayPayload`, `buildAutoReviewTimeoutBgOverlayPayload`, `buildPreviewBgOverlayPayload` |
| `src/utils/uiZoom.ts` | Tauri v2 네이티브 `set_zoom` 기반 전역 UI 확대/축소(`70%~150%`, 10% step, `Ctrl+`/`-`/`0`) 클램프·스텝·포맷 및 `localStorage` 영속화 순수 유틸 (+ `uiZoom.test.ts`) | `DEFAULT_UI_ZOOM`, `MIN_UI_ZOOM`, `MAX_UI_ZOOM`, `UI_ZOOM_STEP`, `clampUiZoom`, `stepUiZoom`, `formatUiZoomPercent`, `readStoredUiZoom`, `writeStoredUiZoom` |
| `src/utils/shortcutActions.ts` | DOM 카드 조회(`ROOT` 헤더 칩 포함, `unreorderable` 스왑 제외), Radar v2 선형 `↑↓` Worktree 이동 + `←→`/`Alt+0..9` 프로젝트 독 순환 + 자동 터미널 포커스, 탭별 상하 분할 토글(`toggleActiveTabSplit`) 및 상하 포커스 전환(`switchSplitTerminalFocus`), 카드 단위 안정 `Ctrl+N` 점프(`buildActionableCardList`), 키보드 그랩-교환(`stepKeyboardCardGrab`/`commitKeyboardCardGrab`), 페어 탭 단위 순환(`cycleCurrentWorktreeTab`), Shell/AI 단축 실행 | `readBoardCards`, `openOrLaunchCard`, `toggleSelectedTerminal`, `selectRadarProjectByIndex`, `moveRadarSpatial`, `buildActionableCardList`, `jumpToNextActionable`, `moveQueueSelection`, `stepKeyboardCardGrab`, `commitKeyboardCardGrab`, `cancelKeyboardCardGrab`, `cycleCurrentWorktreeTab`, `toggleActiveTabSplit`, `switchSplitTerminalFocus`, `spawnShellTabInAttachedWorktree`, `openAiLauncherForAttachedWorktree` |
| `src/utils/performanceSettings.ts` | 터미널 Scrollback(`기본 20,000`, `5,000~50,000`, 스텝 `5,000`), Attach History(`기본 10,000`, `2,000~20,000`, 스텝 `2,000`), Split Scrollback 스케일(`5,000~10,000`), BG 절전/저전력 모션 설정 정규화·스텝 순수 유틸 (+ `performanceSettings.test.ts`, 정적 아키텍처 가드레일 `performanceContracts.test.ts`) | `DEFAULT_TERMINAL_SCROLLBACK_LINES`, `DEFAULT_ATTACH_HISTORY_LINES`, `normalizeScrollbackLines`, `computeSplitScrollbackLines`, `normalizeAttachHistoryLines`, `stepScrollbackLines`, `stepAttachHistoryLines`, `normalizePerformanceSettings` |
| `src/utils/xtermHelpers.ts` | `useXtermSession` 분리 헬퍼 (DEC-2026, `Shift+Enter` Kitty CSI-u + `xtermHelpers.test.ts`, WebGL 손실 DOM 폴백 `attachWebglWithRecovery`(`onContextLost` 콜백), 바이트 결합, 클립보드/OSC 52, 프롬프트 판별, 전역 단축키 보호 `Ctrl+1~4`·`Ctrl+`/`-`/`0`·`Ctrl+Shift+H`·`Alt+Arrow`, 동일 Worktree 전환 판별) | `SYNC_START`, `SYNC_END`, `SHIFT_ENTER_SEQUENCE`, `decodeBase64ToBytes`, `concatBytes`, `copyTextToClipboard`, `decodeOsc52Payload`, `isRealPromptSubmission`, `isReservedGlobalShortcut`, `isShiftEnterInput`, `isSameWorktreeSwitch`, `attachWebglWithRecovery` |
| `src/utils/xtermImeShiftEnter.ts` | 한글 등 Windows WebView2 IME 조합 직후 `Shift+Enter` 입력 시 `compositionend` `setTimeout(0)` 지연 확정 문자보다 `\x1b[13;2u`가 먼저 전송돼 마지막 글자가 다음 줄로 밀리는 현상을 방지하는 순차 코디네이터 (+ `xtermImeShiftEnter.test.ts`) | `createImeShiftEnterCoordinator`, `ImeShiftEnterCoordinator`, `ImeShiftEnterOptions` |
| `src/utils/xtermInteraction.ts` | `useXtermSession` 분리 XTerm 키보드(`Shift+Enter` Kitty CSI-u + IME 조합 순차 플러시 연동)/포커스/우클릭 복사/OSC 52·링크/PTY 리사이즈·붙여넣기 바인딩 헬퍼 | `attachXtermInteractionHandlers` |
| `src/utils/xtermPaste.ts` | AI CLI 멀티라인 자동 Bracketed Paste 래핑 및 인젝션 방어 순수 유틸 (+ `xtermPaste.test.ts`) | `BRACKETED_PASTE_START`, `BRACKETED_PASTE_END`, `isAiCliTerminal`, `buildTerminalPastePayload` |
| `src/utils/teardownUiCleanup.ts` | 단건/일괄 Worktree 삭제 시 드로어·선택 카드·분할 탭·그랩 상태 원자적 정리 헬퍼 | `cleanupUiForRemovedWorktrees`, `RemovedWorktreeTarget` |
| `src/utils/radarAutoReview.ts` | Radar 모드 자동 리뷰 Worktree 식별(`-rev-pr<N>-`) 및 최상단 전용 그룹 파티셔닝 순수 유틸 (+ `radarAutoReview.test.ts`) | `AUTO_REVIEW_NEST_ID`, `isAutoReviewWorktreePath`, `partitionRadarLanesForAutoReview`, `RadarAutoReviewItem` |
| `src/utils/xtermRevealGate.ts` | XTerm 전환 시 즉시 숨김(`onHide`) + 초기 리플레이 안정화 후 1프레임 스왑(`capTimer` 무조건 reveal + `hardTimeoutMs` 1200ms 절대 안전망 + `xtermRevealGate.test.ts`) | `createXtermRevealGate`, `XtermRevealGate`, `XtermRevealGateOptions` |
| `src/utils/modalGuard.ts` | 블로킹 모달·컨텍스트 메뉴 열림 여부를 판별하는 공용 순수 가드 (`UpdateModal`/`ReviewerPickerModal` 포함, 단축키 누수·xterm 포커스 탈취 차단 + `modalGuard.test.ts`) | `BlockingModalState`, `hasBlockingModalOpen` |
| `src/utils/updatePolicy.ts` | 업데이트 팝업 표시 정책(`Skip` 반영), 바이트/날짜 포맷, What's New 폴백 및 DEV Mock 빌더 순수 함수 | `normalizeVersion`, `shouldShowUpdatePopup`, `formatBytes`, `formatReleaseDate`, `resolveReleaseNotesMarkdown`, `buildMockUpdateResult` |
| `src/utils/htmlEscape.ts` | 0-dependency HTML 엔티티 이스케이프 공용 유틸 (`codeHighlighter`·`markdownRenderer` 번들 순환 참조 분리) | `escapeHtml` |
| `src/utils/fileTypes.ts` | 0-dependency 파일 확장자 판별 유틸 (`QuickFileModal` 초기 번들 경량화 분리) | `isMarkdownFile` |
| `src/utils/format.ts` | 경과 시간/경로 포맷터, 프로젝트 컬러 팔레트 | `formatElapsed`, `shortPath`, `PROJECT_COLORS` |
| `src/utils/themes.ts` | 4종 내장 테마(`aurora`: Aurora Dusk / `lounge`: Obsidian Copper / `nordic`: Titanium Studio / `botanical`: Celadon Ink) 및 레이더 한 줄 카드 밀도 프리셋, xterm 팔레트 동기화 | `THEME_PRESETS`, `RADAR_DENSITY_PRESETS`, `getThemePreset`, `getRadarDensityPreset`, `applyThemeToDom`, `readStoredTheme` |
| `src/utils/terminalSplit.ts` | Radar v2 좌측 네비게이터 폭(`280~560px`)·Quiet Standby·우측 터미널 세로(`0.25~0.80`)/가로(`0.25~0.75`) 분할 비율·탭별 짝궁 Shell(`direction`: `vertical`/`horizontal`) `localStorage` 영속화 및 워크스페이스 탭 그룹화 (+ `terminalSplit.test.ts`) | `TerminalSlot`, `SplitDirection`, `TabSplitEntry`, `WorkspaceTabSlot`, `DEFAULT_RADAR_NAV_WIDTH_PX`, `DEFAULT_SPLIT_PANE_RATIO`, `DEFAULT_SPLIT_HORIZONTAL_RATIO`, `normalizeSplitDirection`, `clampRadarNavWidthPx`, `clampSplitPaneRatio`, `clampSplitHorizontalRatio`, `readStoredSplitRatio`, `writeStoredSplitRatioDebounced`, `readStoredSplitHorizontalRatio`, `writeStoredSplitHorizontalRatioDebounced`, `readStoredTabSplits`, `writeStoredTabSplits`, `buildWorkspaceTabSlots`, `resolvePrimaryAddressForTab`, `getCycledWorkspaceTab` |
| `src/utils/spatialNav.ts` | Board 뷰 2D 화면 좌표 기반 상/하/좌/우 카드 탐색 로직 | `findNextCardInDirection`, `CardRect`, `NavDirection` |
| `src/utils/worktreeSessions.ts` | 같은 Worktree 내 다중 live 세션 안정 정렬(`created_ms`), Worktree당 PowerShell 최대 6개 카운트(`countWorktreeLiveShells`), 탭 순환, AI/마지막 탭 우선 선택 헬퍼 | `MAX_SHELLS_PER_WORKTREE`, `isPlainShellSession`, `countWorktreeLiveShells`, `cardKeyForSession`, `getWorktreeLiveSessions`, `pickPreferredWorktreeSession`, `getCycledSession` |
| `src/utils/agents.ts` | AI CLI 객관식 프리셋, 자율성(YOLO) 플래그 프리뷰, 재개 옵션, 기본 그룹, 브랜치 prefix | `AGENT_OPTIONS`, `RESUME_AGENT_OPTIONS`, `formatEffectiveCommand`, `DEFAULT_PROJECT_GROUPS`, `BRANCH_PREFIXES` |
| `src/utils/missionDetector.ts` | Zero-Input 자동 미션 감지기 (프롬프트·AI 터미널 출력·브랜치에서 `Dev`/`Review`/`Fix`/`Refactor` 작업 유형 및 GitHub/GitLab PR 번호·URL 추출, 수동 오버라이드 우선 합성) | `MISSION_KINDS`, `MISSION_KIND_META`, `parseMissionFromText`, `parseMissionFromBranch`, `mergeAutoMission`, `resolveEffectiveMission`, `normalizeMissionKind`, `normalizePrNumber`, `normalizePrUrl` |
| `src/utils/liveDigest.ts` | Web Worker 안전 0-dependency Live 1-Line Activity Digest 추출기 (`dashboardLogic`/`dashboardIncremental`에서 사전 계산, `quickReply.ts`에서 re-export) | `extractLiveActivityDigest` |
| `src/utils/quickReply.ts` | Zero-Terminal 퀵 답장 엔진: 프리뷰 0ms 로컬 파싱 기반 Smart Reply Chips 추출, `liveDigest.ts` re-export 및 XTerm 0개 직접 전송 (+ `quickReply.test.ts`) | `SmartReplyChip`, `extractLiveActivityDigest`, `extractSmartReplyChips`, `dispatchQuickReply` |
| `src/utils/companionLayout.ts` | Companion Rail 창 폭 히스테리시스 판정, Full 창 크기 및 항상 위(`alwaysOnTop`) 상태 영속화 순수 유틸 (+ `companionLayout.test.ts`) | `COMPANION_ENTER_WIDTH_PX`, `COMPANION_EXIT_WIDTH_PX`, `resolveCompanionMode`, `clampFullWindowSize`, `readSavedFullWindowSize`, `writeSavedFullWindowSize`, `readSavedAlwaysOnTop`, `writeSavedAlwaysOnTop` |

---

## 5. Layout, Shared & Overlay HUD Components

| 파일 | 역할 | 주요 인터페이스 / Export |
| :--- | :--- | :--- |
| `src/components/overlay/BgOverlayToast.tsx` | Living Pill 오버레이 오케스트레이터(`?overlay=1`): `pill`/`alert`/`expanded` 3모드 전환 및 설정 미리보기 타이머 제어 | `BgOverlayToast` |
| `src/components/overlay/LivingPillCompact.tsx` | `308×44px` Zero-Blur 백그라운드 다이나믹 아일랜드 상시 캡슐(진행·대기·PR 펄스, 클릭 펼침, 더블클릭 본창 복귀) | `LivingPillCompact` |
| `src/components/overlay/LivingPillAlertCard.tsx` | `488×176px` 확장 액션 배너(Smart Chips 원클릭 무포커스 전송 + 선택적 키보드 포커스 1줄 Quick Reply) | `LivingPillAlertCard` |
| `src/components/overlay/LivingPillExpandedDrawer.tsx` | `390×360px` Living Pill 미니 드롭다운(실행 중 워커 최대 5건 Live Digest + Reviews 최대 4건 + 본창 열기) | `LivingPillExpandedDrawer` |
| `src/components/shared/QuickReplyBar.tsx` | Full/Rail 공용 Zero-Terminal 퀵 답장 바(Smart Reply Chips + 1줄 Enter 즉시 전송, `React.memo`, Zero-Blur) | `QuickReplyBar` |
| `src/components/layout/LeftNavRail.tsx` | Full 모드 좌측 `48px` 초슬림 아이콘 전용 네비게이션 레일(Zero-Blur, `React.memo`, `Ctrl+1~4` 순서의 `Radar`/`Queue`/`Zen`/`PR Reviews`(팀 OFF 시에도 항상 표시) 1클릭 전환 + `+` Quick Dispatch + `일지` Daily Recap + `Settings` + 메모리 전용 접기 토글) | `LeftNavRail` |
| `src/components/layout/TopBarStatusCapsule.tsx` | `TopStatusBar` 좌측 3분할 인터랙티브 상태 캡슐(`Action`/`Ready` 버킷별 즉시 점프 + `Run ▾` 지연 마운트 라이브 워커 다이제스트 팝오버, `React.memo`, Zero-Blur) | `TopBarStatusCapsule` |
| `src/components/layout/GlobalQuickDispatchPopover.tsx` | 전역 Zero-Blur Quick Dispatch 모달/팝오버(프로젝트·Worktree 신규/기존 선택 + live AI 세션 직접 전달 + Outgoing PR `[AI 코멘트 반영]` Pre-fill 지원, 터미널 미오픈) | `GlobalQuickDispatchPopover` |
| `src/components/shared/MissionBadges.tsx` | 초슬림 미션 배지(`MissionBadges`: 작업 유형 + PR# 원클릭 브라우저 열기), 1줄 공용 태그 피커(`MissionTagPicker`), Hire 모달용 접이식 1줄 바(`MissionOptionalTagBar`) | `MissionBadges`, `MissionTagPicker`, `MissionOptionalTagBar` |
| `src/components/shared/StatusBadge.tsx` | 상태 알약 뱃지 (`React.memo`) | `StatusBadge` |
| `src/components/shared/HerdrHealthBanner.tsx` | `herdr-core` 연결 장애 안내 & 재연결 배너 | `HerdrHealthBanner` |
| `src/components/shared/AppErrorBoundary.tsx` | 루트/터미널 드로어 이중 격리 Zero-Blur React ErrorBoundary (`[진단 복사]`·`[화면 복구]`·`[앱 새로고침]`) | `AppErrorBoundary` |
| `src/components/shared/StartupSplash.tsx` | 초기 Hydration + `herdr-core` 첫 스냅샷 판정 완료 전 표시되는 초경량 Zero-Blur 시작 스플래시 및 공용 Zen 마스코트 브랜드 아이콘(`BrandMascotIcon`) | `StartupSplash`, `BrandMascotIcon` |
| `src/components/layout/TopStatusBar.tsx` | 프레임리스 통합 타이틀바 + `BrandMascotIcon`, 글로벌 카운터 캡슐, Next Action, 그룹 필터, `Ctrl+F` 검색창 + 우측 `Files (Ctrl+P)`, 3단 뷰 토글(`Radar`/`Queue`/`Zen`), 100% 아닐 때 UI 배율 리셋 칩(`110%`), 새 버전 배지(`vX.Y.Z`), Palette/Settings | `TopStatusBar` |
