# Frontend Views & Terminal Drawer Map

> [← 전체 지도 (`APP_MAP.md`)](../../APP_MAP.md) · 관련 맵: [Frontend Core](frontend_core.md) · [Frontend Zen Mode](frontend_zen.md) · [Frontend Modals & Viewers](frontend_modals_viewers.md)

Radar v2 보드(`Ctrl+1`), Attention Queue 인박스(`Ctrl+2`), 우측 하이브리드·탭별 AI+Shell 상하 분할 XTerm 터미널 드로어 컴포넌트를 정의합니다.

---

## 1. Radar v2 Board (`src/components/board/`)

| 파일 | 역할 | 주요 인터페이스 / Export |
| :--- | :--- | :--- |
| `src/components/board/RadarProjectDock.tsx` | Radar v2 상단 1줄 프로젝트 펄스 독(`useShallow` `pulseSignatures` 문자열 구독으로 타 프로젝트 프리뷰 변화 시 무-리렌더 격리): `전체`/`Alt+0..9` 필터, 프로젝트별 미니 상태 펄스 점, 드래그 프로젝트 순서 변경(`reorderProjects`), `+` 버튼, `Active 집중` 토글 | `RadarProjectDock` |
| `src/components/board/RadarBoardView.tsx` | Radar v2 2-Pane 오케스트레이터(`Ctrl+1`): 고정·드래그 리사이즈 가능한 좌측 통합 네비게이터(`radarNavWidthPx` 280~840px + 우측 최소 `380px` 동적 상한, 단일 세로 스크롤, 프로젝트 헤더 더블클릭 Solo 포커스) + Terminal-First 진입 자동 터미널 부착(`pickInitialRadarCard`/`resolveRadarEntrySyncPatch`, Opt-in `radarGlancePinned` 존중) + Standby/Opt-in 시 우측 0ms `<RadarGlanceStage />` 호스팅 | `RadarBoardView` |
| `src/components/board/RadarProjectNest.tsx` | 프로젝트-Worktree 통합 둥지 컨테이너: 프로젝트 컬러 링 도트 + 15px 굵은 프로젝트 헤더·상태 펄스 요약(`생성 N` 스피너 배지 포함)·호버 수정/삭제·`ROOT` 칩·`+ Worktree`, 최상단 Optimistic 생성 중 행(`RadarCreatingWorktreeRow`, O(1) `pendingWorktreeCreateStore` 구독), 마지막 행에서 `└─`로 끝나는 아웃라이너 인덴트 커넥터, Quiet Standby 자동 접힘, 마우스 1:1 자리 교환(`usePointerReorder` swap) | `RadarProjectNest` |
| `src/components/board/RadarCreatingWorktreeRow.tsx` | Radar Worktree 생성 직후 0ms 표시되는 Optimistic 행(Zero-Blur, 점선 액센트 테두리·스피너·실시간 단계 배지·BG 정지 1초 경과 카운터·**30초 경과 시 2줄 안내 힌트(`1~3분`)**·실패 시 1.8초 빨간 `생성 실패`+즉시 `×` 닫기→250ms `.jjdr-wt-exit-wrap` 축소 퇴장, `React.memo`) | `RadarCreatingWorktreeRow` |
| `src/components/board/RadarAutoReviewNest.tsx` | Radar 최상단 전용 PR 자동 리뷰 Worktree 그룹 컨테이너 (활성 0개 시 완전 숨김, 1개+ 시 최상단 표시·소속 프로젝트 배지 및 `autoReviewJob` 전달) | `RadarAutoReviewNest` |
| `src/components/board/RadarFilterBanner.tsx` | `RadarBoardView` 분리 검색/그룹/프로젝트 필터 활성 상태 요약 및 원클릭 초기화 배너 (`React.memo`) | `RadarFilterBanner` |
| `src/components/board/RadarBulkActionBar.tsx` | `RadarBoardView` 분리 다중 정리(Bulk Select) 하단 일괄 삭제/취소 액션 바 (`React.memo`) | `RadarBulkActionBar` |
| `src/utils/radarRowHelpers.ts` | `RadarWorktreeRow` 분리 자동 리뷰 상태 필 팔레트 순수 헬퍼 (`RadarWorktreeRow.tsx` 900줄 상한 여유 확보) | `AutoReviewPillStyle`, `getAutoReviewPillStyle` |
| `src/components/board/RadarWorktreeRow.tsx` | 고시인성 컴팩트 1줄 Worktree 행: Atomic Boolean Selector 단일 포커스/그랩 링·`ackingAutoReviewPaths`·O(1) `selectCanonicalWorktreeAuthoredReview` 구독, Terminal-First 1클릭(Live 즉시 터미널·Standby 즉시 Glance), `resolveWorktreePrBadge`+`resolveWorktreeOutgoingReviewStatus` 결합 `#PR · 수정/리뷰중/코멘트/✓` 뱃지·`<FlowStageChip hideSpinner />` 1클릭 Flow 진입 + **Flow 행 어디서나 더블클릭 Flow 진입(단일 클릭은 우측 터미널/Standby Glance 유지)**, `resolveWorktreeDisplay` 기반 14px 작업명 + 리베이스 `rebase`/분리 HEAD `HEAD 분리` 복구 칩 + 상태 링 도트 + Running 스피너, 자동 리뷰 정리 배지·고아 `[정리]`, `permission` `승인`, `ready` `완료`, `⋯` 메뉴/우클릭 | `RadarWorktreeRow` |
| `src/components/board/RadarGlanceStage.tsx` | 우측 0ms 경량 글랜스 브리핑 스테이지(`xterm.js` 0개, 선택된 Worktree/외부 세션/원시 시그니처 `mergedWorktreeSigs`·단건 메타·`selectWorktreeMatchedOpenPr`+`selectCanonicalWorktreeAuthoredReview` Radar 동일 리뷰 조회로 타 카드 변화 시 무-리렌더 격리): `resolveWorktreeDisplay` 큰 작업명·상태 배지, `<DetachedWorktreeBanner />` 분리 HEAD 복구/리베이스 안내 배너, 원클릭 `완료 확인` 도장 CTA, 최근 출력 8줄 프리뷰, 머지 완료 Worktree 정리 배너, 조건부 메모/Overlap/PR 리뷰/열린 세션 표시 | `RadarGlanceStage` |
| `src/components/board/DetachedWorktreeBanner.tsx` | `RadarGlanceStage` 분리 Zero-Blur `React.memo` 배너: 일반 Worktree 리베이스 진행 중 안내(`git rebase --continue/--abort`·터미널 열기) 및 실제 분리 HEAD 경고(`@sha`·커밋 유실 주의) + 원클릭 `[새 브랜치로 복구]`(`attachWorktreeBranch`)·`[기존 브랜치 선택…]` 제공 | `DetachedWorktreeBanner` |
| `src/components/board/RadarFleetGlance.tsx` | `RadarGlanceStage` 분리 보조 뷰: 독립 Shell 글랜스(`RadarExternalGlance`) 및 미선택 시 전체 함대 상태·머지 완료 정리 브리핑(`RadarFleetOverview`) | `RadarExternalGlance`, `RadarFleetOverview`, `MergedWorktreeCandidate` |
| `src/components/board/ExternalShellTray.tsx` | 외부 `hc` / 독립 PowerShell 세션 통합 둥지(0개일 때도 컴팩트 헤더 유지, 즐겨찾기 선택/관리 모달 연결, `ExternalShellRow` Atomic Boolean Selector 및 `완료` 도장 버튼 분리) | `ExternalShellTray` |
| `src/components/board/WorktreeContextMenu.tsx` | Worktree 카드 우클릭 및 `Alt+Enter` 키보드 풀 제어 컨텍스트 메뉴 (`↑↓/j/k/Home/End/Enter/Esc` 지원, `resolveWorktreeDisplay` 헤더, 분리 HEAD 전용 `브랜치 복구 / 새 브랜치 연결…`, 터미널/AI 시작, 새 세션 추가, PowerShell 열기, 카드 편집, PR 번호 설정/숨김 팝오버 열기, Diff, 탐색기 폴더 열기, VS Code에서 프로젝트 열기, 경로 복사, 삭제/세션 종료) | `WorktreeContextMenu` |
| `src/components/board/WorktreePrBadgePopover.tsx` | Worktree 카드 `#PR` 뱃지 클릭·우클릭 메뉴·터미널 헤더 `#PR` 클릭 연동 Zero-Blur 인라인 편집 팝오버 (상단 Outgoing PR 리뷰 상태·리뷰어별 1줄 요약 스트립, 수동 PR 번호 입력, 현재 프로젝트 내 오픈 PR 원클릭 선택, GitHub PR 열기, 자동 감지 복원/숨김, 닫힘 시 0-cost) | `WorktreePrBadgePopover` |

---

## 2. Attention Queue (`src/components/attention/`)

| 파일 | 역할 | 주요 인터페이스 / Export |
| :--- | :--- | :--- |
| `src/components/attention/SessionCard.tsx` | Queue 뷰 전용 Worktree 단위 상태 카드 (내부 Atomic Boolean Selector 및 `terminals[addr]` O(1) 매칭으로 선택/Attach 변경 시 영향받는 2장만 리렌더, `resolveWorktreePrBadge` 기반 클릭 편집 가능 `#PR` 배지, `ROOT` 배지, 커스텀 이름, 다중 탭 `+N` 배지, `permission` 전용 '승인' 버튼, 다중 세션 안전 Teardown) | `SessionCard` |
| `src/components/attention/AttentionBoard.tsx` | 4-Tier 우선순위 할 일 인박스 (`Ctrl+2`, Worktree 카드 단위 중복 제거, 선택/Attach 구독 분리) | `AttentionBoard` |

---

## 3. Hybrid & Split Terminal Drawer (`src/components/terminal/`, `useXterm*`, `xterm*`)

| 파일 | 역할 | 주요 인터페이스 / Export |
| :--- | :--- | :--- |
| `src/services/tauriAttachBridge.ts` | 2-Stage 터미널 Attach 전용 IPC 브릿지(`slot`/`prevChannel`/`historyLinesOverride` 단일 IPC detach+attach, `detachTerminal`, `writeTerminalInput`, `resizeTerminal`, `ackTerminalBytes`, `nudgeTerminalRedraw` SIGWINCH 강제 리드로우) | `attachTerminal`, `detachTerminal`, `writeTerminalInput`, `resizeTerminal`, `ackTerminalBytes`, `nudgeTerminalRedraw`, `AttachTerminalOptions`, `AttachSlot` |
| `src/hooks/useDrawerResize.ts` | 터미널 드로어 폭 및 분할 팬 비율 드래그 리사이즈 훅(직접 DOM/rAF 갱신 + `pointerup` 1회 커밋) | `useDrawerResize` |
| `src/hooks/useXtermWriteQueue.ts` | `useXtermSession` 분리 바이너리 출력 청크 큐·**1-in-flight 256KB 원자 병합 백프레셔**·첫 페인트 64KB/유휴 소형 에코(`<=4KB`/`>=12ms`, 커서 제어 프레임 쿨다운 비소모, 미닫힘 DEC-2026 가드) Leading-Edge 동기 즉시 쓰기·소형 잔여 청크 bounded `queueMicrotask`(최대 2회) 드레인·**4MB 상한 드롭 및 `term.write` 예외 시 무손실 크레딧 반환**·16ms/8KB 백프레셔 크레딧 반환 훅 (+ `useXtermWriteQueue.test.ts`) | `useXtermWriteQueue`, `MAX_IN_FLIGHT_XTERM_WRITES`, `MAX_XTERM_FRAME_BYTES`, `hasUnclosedSyncUpdate`, `INITIAL_PAINT_FAST_MAX_BYTES`, `INITIAL_PAINT_FAST_WINDOW_MS`, `isCursorOnlyControlChunk`, `LEADING_EDGE_MAX_BYTES`, `LEADING_EDGE_IDLE_MS`, `MAX_CONSECUTIVE_MICROTASK_DRAINS`, `shouldFlushLeadingEdgeWrite` |
| `src/hooks/useXtermSession.ts` | **`@xterm/xterm@6.0.0`(네이티브 DEC-2026) + `@xterm/addon-webgl@0.19.0`** 3-Strike 자동 복구 + 2-Stage 즉시 전환(Standby→Live 1-rAF 레이아웃 동기화·적응형 0ms/55ms 디바운스·`emptyMs: 90`·Stage 1 350줄·스크롤 상단 자동 Stage 2 업그레이드·단일 IPC 스왑·`bgPaused` 절전·`hiddenGrace` 중 신규 attach 지연·복귀 시 `recoverXtermSurface` 자동 복구·1800ms/2500ms Slow PC 안전 빈 화면 자가복구) | `useXtermSession`, `UseXtermSessionOptions` |
| `src/utils/xtermRecovery.ts` | XTerm 빈 화면 자동 감지·복구·Leading-Edge/64KB 첫 페인트 에코 판정·**커서 전용 제어 프레임 판별(`isCursorOnlyControlChunk`)**·**미닫힘 DEC-2026 감지(`hasUnclosedSyncUpdate`)** 순수 유틸(WebGL 3-Strike 실패 추적, WebGL `"ok"` 시 불필요한 `clearTextureAtlas` 생략, Slow PC 안전 `blankCheck` 1800ms/2500ms + `xtermRecovery.test.ts`) | `BLANK_CHECK_NUDGE_DELAY_MS`, `BLANK_CHECK_VERIFY_DELAY_MS`, `WEBGL_MAX_CONSECUTIVE_FAILURES`, `LEADING_EDGE_MAX_BYTES`, `LEADING_EDGE_IDLE_MS`, `INITIAL_PAINT_FAST_MAX_BYTES`, `INITIAL_PAINT_FAST_WINDOW_MS`, `MAX_CONSECUTIVE_MICROTASK_DRAINS`, `hasUnclosedSyncUpdate`, `isCursorOnlyControlChunk`, `shouldFlushLeadingEdgeWrite`, `recordWebglFailure`, `shouldClearTextureAtlasOnRecover`, `shouldTriggerBlankStreamReset`, `isXtermViewportBlank`, `inspectWebglCanvasHealth`, `recoverXtermSurface`, `shouldAttemptBlankSelfHeal`, `WebglCanvasHealth`, `RecoverXtermSurfaceOptions`, `BlankSelfHealCheckInput` |
| `src/utils/xtermStageSwitch.ts` | 2-Stage 즉시 터미널 전환 순수 정책(`STAGE1_FAST_HISTORY_LINES=350`, 적응형 디바운스, Standby→Live 1-rAF 연결 스케줄러 `scheduleTerminalConnect`, 스크롤 상단 자동 업그레이드 판정 + `xtermStageSwitch.test.ts`) | `STAGE1_FAST_HISTORY_LINES`, `RAPID_SWITCH_WINDOW_MS`, `RAPID_SWITCH_DEBOUNCE_MS`, `MAX_XTERM_WRITE_QUEUE_BYTES`, `computeSwitchDebounceMs`, `resolveStage1HistoryLines`, `shouldAutoUpgradeFullHistory`, `scheduleTerminalConnect` |
| `src/utils/xtermHelpers.ts` | `useXtermSession` 분리 헬퍼 (DEC-2026, `Shift+Enter` Kitty CSI-u, WebGL DOM 폴백, 클립보드/OSC 52, `Alt+W`·`Alt+Shift+W` 포함 전역 단축키 보호) | `SYNC_START`, `SYNC_END`, `SHIFT_ENTER_SEQUENCE`, `isReservedGlobalShortcut`, `isShiftEnterInput`, `attachWebglWithRecovery` |
| `src/utils/xtermFit.ts` | XTerm 우측 클리핑 방지 안전 치수 계산 (`@xterm/xterm@6.x` 기본 14px 스크롤바 `XTERM_V6_DEFAULT_SCROLLBAR_PX` / `overviewRuler.width` 대응 `computeSafeTerminalDimensions`, `fitXtermSafely`) | `MIN_SCROLLBAR_RESERVE_PX`, `XTERM_V6_DEFAULT_SCROLLBAR_PX`, `RIGHT_SAFETY_MARGIN_PX`, `computeSafeTerminalDimensions`, `fitXtermSafely` |
| `src/utils/xtermAutoReplyFilter.ts` | `term.onData` 자동 터미널 응답 및 호버 분류기(중복 `?1004h` Focus `\x1b[I`/`\x1b[O` 및 비클릭 `?1003h` SGR/X10 마우스 호버 0-IPC 드랍, CPR/DSR/DA1~3/DECRQM/OSC10~12/XTWINOPS/DECRQSS `Frame::AutomaticInput` 분기 + `xtermAutoReplyFilter.test.ts`) | `XtermDataClassification`, `isUnpressedMouseHoverSequence`, `classifyXtermOnData` |
| `src/utils/xtermImeBridge.ts` | Windows 한국어 IME 전용 캡처 단계 조합 브릿지(`@xterm/xterm` `CompositionHelper` 누적 중복 버그 대체, `.composition-view` DOM 참조·스타일 캐싱으로 자모당 재조회/스타일 대입 제거, `keydown(229, Enter)` 단발 엔터 제출 22ms 관측 완성, 비한글 후보 엔터·정상 키다운 중복 방어, `foreground.argv`/`argv` 명령 토큰 기반 `isCodexTerminalInfo` 정밀 판별 + `xtermImeBridge.test.ts`) | `SHIFT_ENTER_SEQUENCE`, `containsHangul`, `isCodexTerminalInfo`, `createXtermImeBridge`, `XtermImeBridge`, `XtermImeBridgeOptions` |
| `src/utils/xtermImeShiftEnter.ts` | IME 조합 직후 `Shift+Enter` 순차 플러시 코디네이터 (+ `xtermImeShiftEnter.test.ts`) | `createImeShiftEnterCoordinator`, `ImeShiftEnterCoordinator`, `ImeShiftEnterOptions` |
| `src/utils/xtermInputQueue.ts` | 채널별 FIFO 터미널 입력 직렬화 큐(최대 512자 병합, 제어문자·Paste 경계 보존, Codex `PasteBurst` 회피용 제출 간격 훅 `getSubmitGapMs` + `xtermInputQueue.test.ts`) | `createTerminalInputQueue`, `TerminalInputQueue`, `TerminalInputQueueOptions` |
| `src/utils/xtermInteraction.ts` | `useXtermSession` 분리 XTerm 키보드/IME 브릿지/`classifyXtermOnData` 자동응답·중복 Focus·`?1003h` 마우스 호버 0-IPC 차단/채널 격리 Codex 버스트·붙여넣기 제출 추적기(`createCodexSubmitTracker`·`computeCodexSubmitGapMs`, 단타 Enter 0ms)/포커스/우클릭 복사/붙여넣기/프롬프트 제출 추적 바인딩 (+ `xtermInteraction.test.ts`) | `CodexSubmitGapParams`, `CodexSubmitTracker`, `computeCodexSubmitGapMs`, `createCodexSubmitTracker`, `attachXtermInteractionHandlers` |
| `src/utils/xtermPaste.ts` | AI CLI 단·다줄(2자 이상 또는 멀티라인) 자동 Bracketed Paste 래핑 및 인젝션 방어 순수 유틸 (+ `xtermPaste.test.ts`) | `BRACKETED_PASTE_START`, `BRACKETED_PASTE_END`, `isAiCliTerminal`, `buildTerminalPastePayload` |
| `src/utils/xtermRevealGate.ts` | XTerm 전환 시 즉시 숨김 + 초기 리플레이 안정화 후 1프레임 스왑(`capTimer`·`hardTimeoutMs`·120ms `revealFallbackTimer` rAF 스로틀링 워치독 + `xtermRevealGate.test.ts`) | `createXtermRevealGate`, `XtermRevealGate`, `XtermRevealGateOptions` |
| `src/hooks/useDrawerWorkspaceSlots.ts` | 현재 활성 Worktree의 탭/분할 슬롯·쉘 개수·표시 이름·`resolveTerminalHeaderPrBadge` PR 뱃지/리뷰 상태만 `previewLines` 제외 원시 시그니처 + O(1) 좁은 셀렉터로 구독하는 드로어 전용 훅 | `useDrawerWorkspaceSlots` |
| `src/components/terminal/TerminalSessionTabs.tsx` | 워크스페이스 탭 바(`WorkspaceTabSlot`: 페어 탭 `AI sh` 통합 칩) + 세로(`Ctrl+Shift+S`)·가로(`Ctrl+Shift+H`) 배타적 Shell 분할 세그먼트 토글 + 탐색기 폴더 열기 / `+ AI 탭` / 개별 종료(`×`) UI | `TerminalSessionTabs` |
| `src/components/terminal/TerminalDrawerHeader.tsx` | 우측 터미널 드로어 헤더(고시인성 `shrink-0` `#PR` 뱃지 + 리뷰 상태/`AUTO` 칩 클릭 팝오버·GitHub 열기, 14px 굵은 프로젝트/작업명, 폰트 크기 칩 `Npx`, 비상 `화면 복구` 버튼, Diff, Popout, Radar `← Glance` 복귀) | `TerminalDrawerHeader` |
| `src/components/terminal/TerminalPresetBar.tsx` | 터미널 드로어 상단 사용자 정의 프롬프트 원클릭 프리셋 바(활성 PTY 채널 `buildTerminalPastePayload` 직접 전송 + Codex `220ms → Right(\x1b[C) → 120ms → \r`·대기 중 detach 시 `submitAiTerminalEnter` 안전 폴백 / 타 AI `160ms` / 일반 `90ms` 지연 `\r` 제출 & `ensureAiPromptSubmitted` 보증, `useMemo` 필터링, 설정 바로가기 `Edit`) | `TerminalPresetBar` |
| `src/components/terminal/TerminalEmptyState.tsx` | 빈 Worktree 카드 포커스 시 0ms로 표시되는 경량 대기 화면 (원클릭 기본 AI / PowerShell / 세션 선택) | `TerminalEmptyState` |
| `src/components/terminal/FinishedSessionBanner.tsx` | 종료(`state === "finished"`) 터미널 마지막 XTerm 출력 상단 Zero-Blur `React.memo` 인라인 배너(`exit code`·`[다시 시작]`·`[PowerShell]`·`[브리핑]`) | `FinishedSessionBanner` |
| `src/components/terminal/SplitShellPane.tsx` | 활성 탭의 세로(하단) 또는 가로(우측) 분할이 열렸을 때만 마운트되는 짝궁 PowerShell XTerm 호스트 (`keepExisting: true`, `direction`별 포커스선/`Alt+↑↓`·`Alt+←→` 힌트/접기 아이콘) | `SplitShellPane` |
| `src/components/terminal/AttachedTerminalDrawer.tsx` | `React.lazy` 우측 터미널 드로어(`useDrawerWorkspaceSlots` 구독 격리 + `useCallback` 핸들러 안정화): Radar 좌측 트리 공유 리사이즈 및 Queue/Zen 폭 리사이즈, 종료 세션 마지막 화면+`<FinishedSessionBanner />` 유지, Opt-in `← Glance` 핀, 탭별 세로·가로 배타적 분할, 원클릭 프리셋 바, 단일 Primary WebGL 재사용(`useXtermSession`) | `AttachedTerminalDrawer` |

---

## 4. Companion Rail (`src/components/rail/`)

| 파일 | 역할 | 주요 인터페이스 / Export |
| :--- | :--- | :--- |
| `src/components/rail/CompanionRailView.tsx` | 창 폭 `<= 560px` 자동 모핑 세로 1열 컴패니언 오케스트레이터(`NOW → ACTIVE → REVIEWS → Quick Dispatch`, 진행 중 AI 0개 + 팀 ON 시 Active 1줄 축소 & Reviews 위로 확장, 터미널 열기 시 Full 폭 자동 확장) | `CompanionRailView` |
| `src/components/rail/CompanionNowCard.tsx` | Companion Rail 최상단 1장 결재 카드(액션/리뷰 승인·수정요청·코멘트 분기 노출 + `acknowledgeReadySession` 통합 확인 완료 + 리뷰 알림 `[PR 열기]`/`[AI 코멘트 반영]` 프리필 버튼 + 온디맨드 프리뷰 갱신·자동 하단 스크롤 + `<QuickReplyBar compact />` + 0건 시 `All Clear` 1줄 축소) | `CompanionNowCard` |
| `src/components/rail/CompanionActiveList.tsx` | Companion Rail 중단 `Working` 워커 리스트(몬스터·진행률·Live 1-Line Activity Digest + 클릭 인라인 아코디언 펼침 + `collapsedEmpty` 시 1줄 초슬림 축소) | `CompanionActiveList` |
| `src/components/rail/CompanionReviewsStrip.tsx` | Companion Rail 하단 Reviews 스트립(헤더 우측 큰 앱 `Reviews(전체)` 탭 확장 진입 버튼 + `보낸 요청`(Outgoing, `CompanionOutgoingReviewRow` 위임·`useRunningPrWorkers` 수정 중 스피너 연동) vs `받은 리뷰`(Incoming) 분리 + `expanded` 시 높이 확장·잘림 해제·브랜치명·원클릭 재요청·받은 리뷰 2줄 카드/원클릭 `[확인]` 지원) | `CompanionReviewsStrip` |
| `src/components/rail/CompanionOutgoingReviewRow.tsx` | `CompanionReviewsStrip` 분리 개별 Outgoing PR 행 (`React.memo`, `#PR` + 로컬 수정 중 워크트리 스피너 `PrWorkingSpinnerBadge` 1클릭 Full 확장·터미널 열기 + 신호등 상태·경과·`AI반영`·`재요청`·리뷰어 칩) | `CompanionOutgoingReviewRow`, `CompanionOutgoingReviewRowProps` |
| `src/components/rail/CompanionQuickDispatchBar.tsx` | Companion Rail 하단 1줄 `[+ AI에게 새 일 시키기]` 인라인 팝오버 출동 바 (프로젝트 및 새 워크트리 / 기존 워크트리·root 선택 후 `createWorktreeAndLaunch` 또는 `launchSession` 실행) | `CompanionQuickDispatchBar` |
