# Frontend Team Auto-Review Map

> [← 전체 지도 (`APP_MAP.md`)](../../APP_MAP.md) · 관련 맵: [Backend Team Auto-Review](backend_team.md) · [Frontend Zen Mode](frontend_zen.md) · [Frontend Modals & Settings](frontend_modals_viewers.md)

GitHub ETag 팀 자동 PR 리뷰의 프론트엔드 훅, 3-Tier 모델 유틸리티, 리뷰어별 등급 지정 UI, Zen `Reviews` 대시보드 및 풀-폭 리뷰 세부 설정 워크스페이스, Settings 연결 탭을 정의합니다.

---

## 1. Hooks & Pure Utils

| 파일 | 역할 | 주요 인터페이스 / Export |
| :--- | :--- | :--- |
| `src/hooks/useTrackBPrDetector.ts` | 팀 모드 활성 시 React 리렌더 없이 `useAppStore.subscribe`로 `allSessions` 변화를 직접 구독·시그니처 캐시 변경분만 스캔해 `gh pr create` 신규 PR을 감지, `mountedRef` 기반 안전 비동기 3단 검증(`inspectPrForReviewRequest`) 후 비방해 퀵 바를 띄우는 훅 (리뷰 임시 Worktree·`review_only` 모드 제외, OFF 시 오버헤드 0%) | `useTrackBPrDetector` |
| `src/hooks/useReviewCommentNotifier.ts` | 작성자 Outgoing PR(`authoredReviews`) 상태·타임스탬프 변화 diff 감지 훅(`authoredReviewsLoaded` 부팅 레이스 가드 + `localStorage` 영속 `notifiedHighWater` 중복/플랩 차단 + 승인/수정요청/코멘트 문구 포맷 + 테스트) → 최상단 팝업 큐 적재 및 백그라운드 시 HUD/OS Noti 연동 | `useReviewCommentNotifier`, `diffAuthoredReviewAlerts`, `formatReviewAlertNotification`, `recordNotifiedHighWater`, `makeAssignmentKey` |
| `src/hooks/useAutoReviewTimeoutNotifier.ts` | 수신 자동 리뷰(`autoReviewJobs`) 1시간 코멘트 미완료 감시 훅 (`useAppStore.subscribe`, 유휴 타이머 0개) → 최상단 팝업(`z-[105]`) 및 백그라운드 HUD/OS Noti 연동 | `useAutoReviewTimeoutNotifier` |
| `src/hooks/useAutoRerequestWatcher.ts` | `[AI 코멘트 반영]` Push 후 자동 재리뷰 요청 0-리렌더 감시 훅 (`useAppStore.subscribe`, 예약 0건 시 0-cost 스킵): AI `done` 시 로컬/원격 Push 상태 검사(`inspectWorktreePushStatus`) + 기존 ETag 폴링 SHA 변화 감지로 자동 재리뷰 요청 및 미Push 안내 | `useAutoRerequestWatcher` |
| `src/utils/autoRerequest.ts` | Push 후 자동 재리뷰 요청 순수 유틸 (`ReviewFixRerequestCandidate`/`ReviewFixDispatchContext`/`PendingAutoRerequest`, 다중 후보 정규화 `normalizeReviewFixCandidates`, PR 단위 그룹핑 `groupPendingAutoRerequestsByPr`, 숨겨진 commit/push 지시문 빌더, SHA 변경 판별, 2시간 TTL & 30건 상한 + `autoRerequest.test.ts`) | `MAX_PENDING_AUTO_REREQUESTS`, `AUTO_REREQUEST_TTL_MS`, `ReviewFixRerequestCandidate`, `ReviewFixDispatchContext`, `PendingAutoRerequest`, `normalizeReviewFixCandidates`, `makeAutoRerequestKey`, `makeAutoRerequestPrKey`, `groupPendingAutoRerequestsByPr`, `buildHiddenPushPromptSuffix`, `appendHiddenPushPrompt`, `buildManualPushFollowupPrompt`, `hasNewPushedCommit`, `formatNotPushedDetail`, `capPendingAutoRerequests` |
| `src/utils/autoReviewTimeout.ts` | 자동 리뷰 1시간 코멘트 미완료 판별 및 다음 체크 지연 계산 순수 유틸 (+ `autoReviewTimeout.test.ts`) | `AUTO_REVIEW_TIMEOUT_MS`, `AutoReviewTimeoutAlert`, `isPendingCommentAutoReview`, `findTimedOutAutoReviewJobs`, `computeNextTimeoutCheckDelayMs` |
| `src/utils/teamSettings.ts` | GitHub 자동 리뷰 설정 기본값(동시 상한 `3/3`, ETag 폴링 `60초`·`30~600초` + **1클릭 프리셋 `POLL_INTERVAL_PRESETS`**, 1차·재-리뷰·AI 코멘트 반영 기본 프롬프트, 3-Tier 정규화 & 레거시 자동 이관), Fallback 경고 분석기, 요약 포맷터, 모델 플래그 정제, 티어별 CLI 옵션 & 실행 미리보기, 유효성 검사 순수 엔진 (+ `teamSettings.test.ts`) | `DEFAULT_AUTO_REVIEW_PROMPT`, `DEFAULT_AUTO_REREVIEW_PROMPT`, `DEFAULT_REVIEW_COMMENT_FIX_PROMPT`, `DEFAULT_POLL_INTERVAL_SECS`, `MAX_POLL_INTERVAL_SECS`, `POLL_INTERVAL_PRESETS`, `DEFAULT_REVIEW_MODEL_TIER`, `REVIEW_PROMPT_VARIABLES`, `REREVIEW_PROMPT_VARIABLES`, `COMMENT_FIX_PROMPT_VARIABLES`, `ModelTierWarning`, `createEmptyTierConfig`, `normalizeTierConfig`, `isTierConfigEmpty`, `createDefaultTeamSettings`, `normalizeTeamSettings`, `analyzeModelTierWarnings`, `formatTierSummaryLabel`, `parseCsvTokens`, `formatCsvTokens`, `normalizeModelFlagValue`, `getDefaultAutoReviewCliOptions`, `splitCliOptionTokens`, `formatAutoReviewCommandPreview`, `validateTeamSettings` |
| `src/utils/teamReviews.ts` | Track B PR 생성 프리뷰 시그널 감지, 3-Tier 메타, 리뷰어별 등급 페이로드 합성, 요청 시각 해석, **Outgoing 1시간 지연 판별(`REQUESTED_STALE_WARN_MS = 60m`/`isRequestedAssignmentStale`)·중복 요청 가드 토스트 포맷터(`formatReviewRequestOutcomeToast`)·현재 커밋 완료 리뷰어 추출(`collectCompletedCurrentShaReviewers`)·수동 PR URL 힌트 정규화(`extractPrUrlHintFromInput`)·백오프 재시도 카운트다운(`formatRetryCountdown`)**, PR 신호등 상태 요약, 레포별 즐겨찾기/최근 리뷰어 영속화, 검증된 리뷰어 후보 병합·정렬, 작성자 카드 PR 매칭, 리뷰 상태 칩 및 완료/미등록(`GH 미등록`) 증거 배지 포맷터 (+ `teamReviews.test.ts`) | `REVIEW_MODEL_TIER_ORDER`, `REVIEW_MODEL_TIER_META`, `REQUESTED_STALE_WARN_MS`, `ReviewRequestOutcomeToast`, `normalizeReviewModelTier`, `resolveReviewerTiersPayload`, `resolveAssignmentRequestedMs`, `resolvePrLatestRequestedMs`, `isRequestedAssignmentStale`, `formatReviewRequestOutcomeToast`, `collectCompletedCurrentShaReviewers`, `extractPrUrlHintFromInput`, `formatRetryCountdown`, `OutgoingPrStatusSummary`, `summarizeOutgoingPrStatus`, `detectPrCreatedSignal`, `readFavoriteReviewers`, `toggleFavoriteReviewer`, `readRecentReviewers`, `recordRecentReviewers`, `mergeAndSortReviewerCandidates`, `findAuthoredReviewForCard`, `formatAssignmentChip`, `formatCompletionEvidenceBadge` |
| `src/utils/prWorktreeActions.ts` | PR(repo URL + head branch) → 로컬 Worktree/live AI 세션 매칭, 전체 액션 가능 코멘트 리뷰어 선별(`findActionableCommentReviewers`), 다중 리뷰어 프롬프트 치환(`buildReviewCommentFixPrompt`) 및 공용 Quick Dispatch 타겟 빌더(`buildReviewFixQuickDispatchTarget`/`buildReviewFixQuickDispatchTargetFromPr`) (+ `prWorktreeActions.test.ts`) | `PrWorktreeMatch`, `ReviewCommentFixPromptOptions`, `BuildReviewFixDispatchInput`, `findWorktreeMatchForPr`, `findActionableCommentReviewers`, `findLatestActionableCommentReviewer`, `buildReviewCommentFixPrompt`, `buildReviewFixQuickDispatchTarget`, `buildReviewFixQuickDispatchTargetFromPr` |
| `src/utils/incomingCompletedFilter.ts` | Incoming `Completed` 이력 다중 토큰 검색(PR `#번호`/제목/`@작성자`/모델/등급/`fallback`), 기간(`전체`/`오늘`/`7일`)·등급·Fallback·재리뷰·로컬MD 필터, PR별(`최신순`/`많이 온 순`, `Hot ×3+`, 평균 소요시간)/등급별/작성자별/프로젝트별 그룹핑, Fallback 전환 패턴 요약, 마크다운 표 1클릭 복사 포맷터, 보기 모드 `localStorage` 영속화 (+ `incomingCompletedFilter.test.ts`) | `CompletedGroupBy`, `CompletedPrSort`, `CompletedPeriodFilter`, `CompletedFilterState`, `CompletedSummaryStats`, `CompletedPrGroup`, `CompletedNamedGroup`, `summarizeCompletedJobs`, `filterCompletedJobs`, `groupCompletedByPr`, `groupCompletedByCategory`, `formatCompletedReviewsMarkdown`, `getJobDurationMs`, `formatReviewDurationShort`, `readCompletedViewPrefs`, `writeCompletedViewPrefs` |
| `src/utils/zenReviews.ts` | Zen `Reviews` 대시보드 순수 유틸: Edge-Triggered 새 승인/완료 태스크 도착 시 자동 `Inbox` 복귀 판정(`shouldAutoReturnFromReviews`), 보낸/받은 리뷰 배지 요약(`summarizeTeamReviews`, `acked` 완료 이력 배지 제외), 상단 진행 중/하단 완료 이력 분리, 접이식 이력 펼침 상태 영속화, 우선순위 정렬, PR 번호/URL 파서 (+ `zenReviews.test.ts`) | `AutoReturnDecision`, `TeamReviewsSummary`, `PartitionedOutgoingReviews`, `PartitionedIncomingReviews`, `ReviewsHistoryOpenState`, `shouldAutoReturnFromReviews`, `summarizeTeamReviews`, `sortOutgoingReviews`, `sortIncomingAutoReviews`, `partitionOutgoingReviews`, `partitionIncomingAutoReviews`, `readReviewsHistoryOpen`, `writeReviewsHistoryOpen`, `parsePrNumberOrUrl` |
| `src/utils/outgoingOpenPrs.ts` | Zen `Reviews` 좌측 `My Open PRs` 전체 오픈 PR(Repo별) 순수 유틸: `authoredReviews`+`myOpenPrs` 중복 제거 병합, 로컬 프로젝트 매칭 기반 Repo 그룹핑, 6종 Repo 정렬(`recent`/`review_first`/`unrequested_first`/`count`/`name`/`custom`), 수동 순서 이동/병합 및 `jjdr.outgoing_prs_view.v1` 유계(100건 캡) `localStorage` 영속화 (+ `outgoingOpenPrs.test.ts`) | `OutgoingPrScope`, `OutgoingRepoSortMode`, `MergedOutgoingPrItem`, `OutgoingRepoGroup`, `OutgoingPrsViewPrefs`, `OUTGOING_PRS_VIEW_PREFS_KEY`, `OUTGOING_REPO_SORT_OPTIONS`, `makeOutgoingPrKey`, `extractOwnerRepoLabel`, `matchProjectForRepo`, `mergeOutgoingAndOpenPrs`, `countMergedAllOpenPrs`, `groupOutgoingPrsByRepo`, `sortOutgoingRepoGroups`, `moveRepoInOrder`, `mergeManualRepoOrder`, `capCollapsedRepos`, `readOutgoingPrsViewPrefs`, `writeOutgoingPrsViewPrefs` |
| `src/utils/reviewOnlyLayout.ts` | 리뷰 전용 Partial 창 크기/위치(`jjdr.review_only_window_bounds`) 및 항상 위(`jjdr.review_only_always_on_top`) 클램핑·`localStorage` 영속화 순수 유틸 (+ `reviewOnlyLayout.test.ts`) | `REVIEW_ONLY_DEFAULT_WIDTH_PX`, `REVIEW_ONLY_DEFAULT_HEIGHT_PX`, `REVIEW_ONLY_MIN_WIDTH_PX`, `REVIEW_ONLY_MAX_WIDTH_PX`, `REVIEW_ONLY_MIN_HEIGHT_PX`, `clampReviewOnlyBounds`, `readSavedReviewOnlyBounds`, `writeSavedReviewOnlyBounds`, `readSavedReviewOnlyAlwaysOnTop`, `writeSavedReviewOnlyAlwaysOnTop` |
| `src/utils/commentFixCopy.ts` | 리뷰 전용 모드(로컬 Worktree 미등록 포함)용 PR 리뷰 코멘트 수정 지시 프롬프트 클립보드 복사 빌더 (+ `commentFixCopy.test.ts`) | `buildReviewFixCopyTextFromPr`, `buildReviewFixCopyTextFromAlert` |
| `src/store/reviewOnlyUiStore.ts` | 리뷰 전용 모드 UI 격리 Zustand 스토어 (`reviewTerminalTarget`, `reviewOnlySettingsOpen`, `dashboardFilter`, `useUiStore.ts` 900줄 상한 준수 분리) | `useReviewOnlyUiStore`, `ReviewTerminalTarget`, `ReviewOnlyDashboardFilter` |
| `src/services/tauriReviewOnlyBridge.ts` | 리뷰 전용 Partial 창 적용/해제(`windowApplyReviewOnlyMode`), Dock-Aware 터미널 확장(`windowSetReviewTerminalExpanded`), Zero-Project 캐시 통계/비우기(`getRepolessCacheStats`/`clearRepolessRepoCache`) IPC 브릿지 | `windowApplyReviewOnlyMode`, `windowSetReviewTerminalExpanded`, `getRepolessCacheStats`, `clearRepolessRepoCache` |

---

## 2. Team PR Request & Status Components (`src/components/team/`)

| 파일 | 역할 | 주요 인터페이스 / Export |
| :--- | :--- | :--- |
| `src/components/team/ManualPrReviewModal.tsx` | 수동 팀 리뷰 요청 Zero-Blur 모달: 프로젝트 선택 또는 **Zero-Project `"__remote__"`(전체 내 오픈 PR·로컬 프로젝트 불필요)** → `list_my_open_prs`/`myOpenPrs` 자동 목록 또는 PR 번호/URL 직접 입력 → `ReviewerPickerModal` 연결 | `ManualPrReviewModal` |
| `src/components/team/PrReviewPromptBar.tsx` | Track B 신규 PR 검증 통과 시 하단 중앙에 뜨는 Zero-Blur 비방해 퀵 바 (`[Select Reviewers]` / `[Dismiss]`, `React.memo`) | `PrReviewPromptBar` |
| `src/components/team/ReviewerPickerModal.tsx` | 검증된 GitHub 리뷰어 선택·검색 + 리뷰어별 3-Tier 지정 Zero-Blur 모달 (`github_id_override` 최우선, Draft PR 사전 차단, PR 작성자 제외, HTTP 422 부분 성공·교체 제거 실패 경고 안내, 현재 커밋 완료 배지, `React.memo`) | `ReviewerPickerModal` |
| `src/components/team/GithubPreflightResultBox.tsx` | `[Test GitHub Auth]` / `[연결 테스트]` 공용 Zero-Blur Pre-flight 자가진단 카드 (인증 상태 + 서버 시계 오차 경고 + 3-Tier AI CLI PATH 설치 칩 + Zero-Project bare repo `origin` 누락 경고, `React.memo`) | `GithubPreflightResultBox` |
| `src/components/team/ReviewerTierSegmentedControl.tsx` | `[고급 \| 중급 \| 하급]` 콤팩트 3단 세그먼트 버튼 (`React.memo`) | `ReviewerTierSegmentedControl` |
| `src/components/team/SelectedReviewersTierPanel.tsx` | `ReviewerPickerModal` 분리 기본 등급 스위처(기본 `중급`) + 선택된 리뷰어별 개별 모델 등급 지정 리스트 (`React.memo`) | `SelectedReviewersTierPanel` |
| `src/components/team/ReviewerCandidateList.tsx` | `ReviewerPickerModal` 분리 로딩/에러/빈 상태/후보 목록 스크롤 컨테이너 (`React.memo`) | `ReviewerCandidateList` |
| `src/components/team/ReviewerCandidateRow.tsx` | `ReviewerCandidateList` 분리 개별 GitHub 리뷰어 후보 행 (`React.memo`) | `ReviewerCandidateRow` |
| `src/components/team/AuthorReviewStatusBar.tsx` | 작성자 PR 카드 하단 GitHub 리뷰 상태바 (`compact`/`full` 모드, `@id [등급] Requested / Approved / Changes / Commented`, 원클릭 `[Replace]` 및 `[×]` GitHub 요청 제거, `React.memo`) | `AuthorReviewStatusBar` |
| `src/components/team/ReviewCommentAlertModal.tsx` | 리뷰어 PR 승인/수정요청/코멘트 등록 시 jjdr 어느 화면/모달 위에든 무조건 최상단(`z-[100]`, Zero-Blur)으로 뜨는 알림 팝업(승인 시 전용 문구·`[PR 열기]` 메인 CTA 강조 + Full 모드 `[AI에게 수정 지시 전달]` / **Review-Only 모드 `[코멘트 프롬프트 복사]`** + `[Reviews 보기]` + 다건 큐 지원) | `ReviewCommentAlertModal` |
| `src/components/team/AutoReviewTimeoutAlertModal.tsx` | 수신 자동 리뷰 1시간 코멘트 미완료 최상단(`z-[105]`, Zero-Blur) 알림 팝업 (`[터미널 보기]`·Review-Only 분기 `[Reviews 보기]` 숨김·`[PR 열기]`) | `AutoReviewTimeoutAlertModal` |

---

## 3. Zen `Reviews` Dashboard & Full-Width Settings (`src/components/zen/`)

| 파일 | 역할 | 주요 인터페이스 / Export |
| :--- | :--- | :--- |
| `src/components/zen/ZenReviewsView.tsx` | Zen 3번째 탭 GitHub 자동 PR 리뷰 대시보드 (`Ctrl+Shift+R` 토글 / `Esc` 복귀): `[+ Request Review]`·**ETag 유지 `[Sync]`(`myOpenPrs` 동시 갱신·30초 자동 새로고침 쿨다운)**·GitHub ETag 상태 배지(**API 잔여량 `<500` 경고 톤/초기화 카운트다운**·`Outgoing only` 구분)·`Receiving ON/OFF` 토글·`[⚙ Settings]` 풀-폭 전환 + 양쪽 컬럼 Active/Completed 파티셔닝 (`React.memo`, Zero-Blur) | `ZenReviewsView` |
| `src/components/zen/ZenOutgoingReviewsColumn.tsx` | Zen `Reviews` 좌측 📤 내 오픈 PR 리뷰 현황 컨테이너 (`SlidingPillTabs` `요청한 PR` ↔ `전체`(Repo별) 전환, `useRunningPrWorkers` 수정 중 스피너·1클릭 Radar 이동, **`useForceRerequestOffers` 15초 TTL 강제 재요청 오퍼·실패/경고 토스트 노출**, `[↻ 전원 재요청]`·다중 리뷰어 `[AI 코멘트 반영]`, `React.memo`) | `ZenOutgoingReviewsColumn` |
| `src/components/zen/ZenOutgoingReviewCard.tsx` | `ZenOutgoingReviewsColumn` 분리 개별 Outgoing PR 카드 (`React.memo`, `PrWorkingSpinnerBadge`·1클릭 터미널 열기, 1시간+ 지연 힌트, `[↻ 전원 재요청]`/`강제 전원 재요청`, 칩별 등급 변경·`Re-req`/`강제 재요청`·`Add`/`Replace`/`Remove`/`Dismiss` + Push 대기/미완료 배지) | `ZenOutgoingReviewCard` |
| `src/components/zen/ZenMyOpenPrCard.tsx` | `ZenOutgoingRepoGroup` 분리 미요청 내 오픈 PR 경량 카드 (`React.memo`, Zero-Blur, `PR #N`·`미요청` 배지·로컬 수정 중 스피너 배지(`PrWorkingSpinnerBadge`)·업데이트 경과·브랜치·GitHub 열기 버튼) | `ZenMyOpenPrCard` |
| `src/components/zen/ZenOutgoingRepoGroup.tsx` | `ZenOutgoingAllPrsPanel` 분리 접기·드래그 가능한 Repo 아코디언 그룹 카드 (`React.memo`, Zero-Blur, 헤더 `수정중 N` 스피너 요약 배지, `data-outgoing-repo-id` 포인터 드래그·`↑↓` 순서 이동·접힘 시 내부 카드 미렌더 0-cost) | `ZenOutgoingRepoGroup` |
| `src/components/zen/ZenOutgoingAllPrsPanel.tsx` | `My Open PRs` `전체` 토글 시 마운트되는 Repo별 전체 내 오픈 PR 패널 (`React.memo`, Zero-Blur, 6종 Repo 정렬 셀렉터·`usePointerReorder` 수동 순서 변경·`[모두 접기/펼치기]`·`jjdr.outgoing_prs_view.v1` 영속화) | `ZenOutgoingAllPrsPanel` |
| `src/components/zen/ZenIncomingReviewsColumn.tsx` | Zen `Reviews` 우측 📥 나에게 온 자동 리뷰 목록 컨테이너 (`receivingOff` 시 요청 전용 안내 배너·빈 상태 문구 전환 + 상단 Active 집중 영역 + 보존된 `gh_missing` 터미널 바로 열기(`handleOpenPreservedTerminal`) + 백오프 재시도 즉시 실행(`handleRetryNow`) + 하단 접이식 `Completed` 검색/그룹핑/필터/Copy MD/`Clear Filtered` 연동, 접힘 시 0-cost) | `ZenIncomingReviewsColumn` |
| `src/components/zen/ZenIncomingCompletedToolbar.tsx` | Incoming `Completed` 전용 툴바: PR/회수/등급 요약 스트립, Fallback 전환 패턴 배지, 검색창, `시간순`/`PR별`/`등급별`/`작성자별`/`프로젝트별` 묶기 & 정렬 토글, 기간(`전체`/`오늘`/`7일`)·속성 퀵 필터 칩, `[Copy MD]` (`React.memo`, Zero-Blur) | `ZenIncomingCompletedToolbar` |
| `src/components/zen/ZenIncomingCompletedGroups.tsx` | Incoming `Completed` 다중 그룹 아코디언 뷰 (`PR별` 회차/Hot PR/평균 소요시간 헤더, `등급별`/`작성자별`/`프로젝트별` 비율/평균 소요시간 헤더 + `ZenIncomingReviewCard` 재사용, `React.memo`) | `ZenIncomingCompletedGroups` |
| `src/components/zen/ZenIncomingReviewCard.tsx` | `ZenIncomingReviewsColumn` 분리 개별 자동 리뷰 카드 (`React.memo`, **일시 장애 백오프 대기 배지(`Retry N/3 · 약 M분 후 자동 재시도`) & `[지금 재시도]` CTA**, **`CleaningUp(delete_failed)` 경고 배지·`[Force Remove]` 강제 해제 CTA**, **요청 등급 배지(`고급`/`중급`/`하급`) & `요청 → 하급 Fallback` 배지**, `GH Posted`/`Local MD`/`GH 미등록` 증거 배지, **`review_duration_ms` 소요시간 표시**, `Re-Review #N`, `gh_missing` 보존 워크트리·`[터미널 보기]` CTA, `Review MD`·`Retry`/`Re-Review`·`Ack & Cleanup`·`Cancel`/`Delete`) | `ZenIncomingReviewCard` |
| `src/components/zen/settings/ZenReviewSettingsWorkspace.tsx` | `Zen → Reviews` 내부 **풀-폭(Full-Width) 자동 리뷰 세부 설정 워크스페이스** (`[← Back to Reviews]`, 4-서브탭 `Models & Workers`/`Prompts`/`Filters`/`Diagnostics`, 미저장 배지, `[Reset]`/`[Save Changes]` 최신 스토어 안전 머지 저장, `React.memo`) | `ZenReviewSettingsWorkspace` |
| `src/components/zen/settings/ZenReviewModelsPanel.tsx` | 풀-폭 3열 가로 카드(`고급`/`중급(기본)`/`하급(Fallback)`) 큼직한 입력부 + **티어별 주관식 CLI 옵션 편집(`TierCliOptionsEditor`)** + 카드별 실시간 CLI/ENV 미리보기 + **Fallback 동일 모델/미설정 경고 배너** + 동시 상한 & Worktree 정리 정책 (`React.memo`) | `ZenReviewModelsPanel` |
| `src/components/zen/settings/TierCliOptionsEditor.tsx` | `ZenReviewModelsPanel` 분리 티어별 주관식 CLI 실행 옵션 다중 입력·삭제·기본값 복원 에디터 (`React.memo`) | `TierCliOptionsEditor` |
| `src/components/zen/settings/ReviewPromptTemplateCard.tsx` | `ZenReviewPromptsPanel` 분리 재사용 Zero-Blur 프롬프트 템플릿 편집 카드(변수 칩 삽입·기본값 복원·폴백 배지·textarea, `React.memo`) | `ReviewPromptTemplateCard`, `PromptTemplateVariableChip` |
| `src/components/zen/settings/ZenReviewPromptsPanel.tsx` | 풀-폭 프롬프트 설정 패널: 상단 2열(`1차 자동 리뷰` \| `재-리뷰 2회차+`) + 하단 `AI 코멘트 반영 프롬프트` 카드 구성 (`ReviewPromptTemplateCard` 위임, `React.memo`) | `ZenReviewPromptsPanel` |
| `src/components/zen/settings/ZenReviewFiltersPanel.tsx` | 풀-폭 2×2 Layer-2 로컬 제외 필터(라벨/브랜치/허용·차단 작성자) + 대기 큐 상한 + 제외 프로젝트 토글 (`React.memo`) | `ZenReviewFiltersPanel` |
| `src/components/zen/settings/ZenReviewDiagnosticsPanel.tsx` | 풀-폭 Auto-Review 진단 로그 뷰어 (탭 마운트 시에만 `getTeamDiagnostics()` 조회, `Auto Retry`/`Stalled`/`System`/`Outgoing Healed`/`Fallback`/`Skipped`/`Re-Requested`/`Verified`/`Failed`/`Cancelled` 필터 칩 + `Refresh`/`Clear`, `React.memo`) | `ZenReviewDiagnosticsPanel` |

---

## 4. Settings → Team Orchestration Tab (`src/components/modals/settings/Team*.tsx`)

| 파일 | 역할 | 주요 인터페이스 / Export |
| :--- | :--- | :--- |
| `src/components/modals/settings/TeamOrchestrationSettingsTab.tsx` | Settings 내 GitHub ETag 자동 리뷰 인프라/연결 전용 탭: 마스터 `Enabled/Disabled`·`[Sync Now]`·`[Test GitHub Auth]`·Host/ID 오버라이드·`gh` ID 자동 감지·**폴링 주기(`30~600초` + 1클릭 프리셋 `60s/90s 권장/120s 5인+/180s 절약`)**·`Receiving ON/OFF` 토글 + `TeamReviewSettingsBridgeCard` 조합 (`React.memo`) | `TeamOrchestrationSettingsTab` |
| `src/components/modals/settings/TeamReviewSettingsBridgeCard.tsx` | Settings 팀 탭 하단 현재 3-Tier 모델·동시 상한 요약 + Fallback 확인 배지 + **`[Zen → Reviews 세부 설정 열기 →]`** 1클릭 점프 카드 (`React.memo`) | `TeamReviewSettingsBridgeCard` |

---

## 5. Review-Only Partial Mode (`src/components/reviewOnly/`)

| 파일 | 역할 | 주요 인터페이스 / Export |
| :--- | :--- | :--- |
| `src/components/reviewOnly/ReviewOnlyAppShell.tsx` | 리뷰 전용 Partial 모드 최상위 쉘: 마운트 시 Partial 창 경계 적용, `resize` 위치 영속화, Dock-Aware `+580px` 터미널 인스펙터 30초 CSS-hidden 유예 마운트, 단일 축 대시보드(`TopBar`/`StatusHero`/`Outgoing`/`Incoming`/`Completed`) 및 `⚙` 인라인 설정 뷰 전환 (`React.memo`, Zero-Blur) | `ReviewOnlyAppShell` |
| `src/components/reviewOnly/ReviewOnlyTopBar.tsx` | `44px` 리뷰 전용 프레임리스 타이틀바 (`jjdr review` 배지, **ETag 유지 `[↻ Sync]` 및 API 잔여량 `<500` 경고 표시**, `[+ 요청]`, Pin 항상 위, `[⚙]`, 최소화·닫기, `React.memo`, Zero-Blur) | `ReviewOnlyTopBar` |
| `src/components/reviewOnly/ReviewOnlyStatusHero.tsx` | Time to Chill 감성 상태 헤더 (진행/승인대기/요청중 카운트 필, `Receiving ON/OFF` 토글, `Auto-Approve` ON/OFF 토글, 필터 칩, Zero-Project 안내, `React.memo`, Zero-Blur) | `ReviewOnlyStatusHero` |
| `src/components/reviewOnly/ReviewOnlyOutgoingSection.tsx` | 내가 리뷰 요청한 Outgoing PR 단일 축 섹션 컨테이너 (`React.memo`) | `ReviewOnlyOutgoingSection` |
| `src/components/reviewOnly/ReviewOnlyOutgoingRow.tsx` | Outgoing PR 콤팩트 행 (상태 점, PR 번호·제목, 리뷰어별 등급/상태 칩·**1시간+ 미응답 경고**, `[↻]` 전원 재요청, `[📋]` 코멘트 프롬프트 복사, 상세 팝오버 트리거, `React.memo`) | `ReviewOnlyOutgoingRow` |
| `src/components/reviewOnly/ReviewOnlyOutgoingPopover.tsx` | Outgoing PR 행 상세 액션 팝오버 (리뷰어 개별/전원 재요청·**15초 TTL `강제 재요청`·중복 가드/경고 토스트**·등급 전환·교체·제거·PR 열기·수정 프롬프트 복사, `React.memo`, Zero-Blur) | `ReviewOnlyOutgoingPopover` |
| `src/components/reviewOnly/ReviewOnlyIncomingSection.tsx` | 내 jjdr에서 돌고 있는 활성 Incoming 자동 리뷰 섹션 (`receivingOff` 안내, 정렬, `React.memo`) | `ReviewOnlyIncomingSection` |
| `src/components/reviewOnly/ReviewOnlyIncomingRow.tsx` | 개별 자동 리뷰 실행 카드 (행별 O(1) 터미널/프리뷰 구독, 몬스터 아바타, 진행 헤어라인, 1줄 Live Digest, 인라인 `[✓ 승인]`, **`[터미널]` 인스펙터 열기**, `[MD]`/`[Ack]`/`[재시도]`/`[중단]`, `React.memo`, Zero-Blur) | `ReviewOnlyIncomingRow` |
| `src/components/reviewOnly/ReviewOnlyCompletedSection.tsx` | 기본 접힘(`0-cost`) 완료/실패 자동 리뷰 이력 섹션 (검색·기간 필터·MD 보기·재리뷰·삭제, `React.memo`) | `ReviewOnlyCompletedSection` |
| `src/components/reviewOnly/ReviewTerminalInspector.tsx` | `React.lazy` Dock-Aware `+580px` 우측 트러블슈팅 터미널 인스펙터 (`useXtermSession` + 상단 트러블슈팅 바 `[✓ 승인]`/`[💬 코멘트 넛지]`/`[Ctrl+C]`/`[↻]`/`[↗ Popout]`/`[📁 폴더]` + 하단 1줄 Quick Reply, `React.memo`, Zero-Blur) | `ReviewTerminalInspector` |
| `src/components/reviewOnly/ReviewOnlySettingsView.tsx` | 리뷰 전용 Partial 폭 최적화 5-탭 인라인 설정 뷰 (`연결·레포`/`모델·동시성`/`프롬프트`/`필터·진단`/`모드·외관`, `React.memo`, Zero-Blur) | `ReviewOnlySettingsView` |
| `src/components/reviewOnly/ReviewOnlyConnectionTab.tsx` | GitHub/GHE 연결·인증 테스트·**폴링 주기(`30~600초` + 1클릭 프리셋)**·Zero-Project 감시 레포(`watched_repo_urls`)·Shallow Clone vs `gh_only` 체크아웃 전략·캐시 용량 조회 및 비우기 탭 (`React.memo`) | `ReviewOnlyConnectionTab` |
| `src/components/reviewOnly/ReviewOnlyModelsTab.tsx` | Partial 폭 세로 스택 3-Tier(`고급`/`중급`/`하급`) AI CLI·모델·주관식 CLI 옵션·동시성 상한·Worktree 정리 정책 편집 탭 (`React.memo`) | `ReviewOnlyModelsTab` |
| `src/components/reviewOnly/ReviewOnlyModeTab.tsx` | **Full 모드로 되돌리기 버튼**, 7종 테마 콤팩트 스와치 선택기, 자동승인 대상 범위, Codex Daybreak 자동 계속, UI 줌 및 앱 업데이트 확인 탭 (`React.memo`) | `ReviewOnlyModeTab` |
