# JJDR 테스트 커버리지 매트릭스 & 릴리즈 스모크 체크리스트 (`TEST_COVERAGE_MATRIX.md`)

> **기준 시나리오**: [UI_SCENARIOS.md](UI_SCENARIOS.md) (`S0-1` ~ `S10-5`) · **유지보수 지침**: [important/ui_scenarios_guidelines.md](../important/ui_scenarios_guidelines.md)
>
> **자동 검증 스위트 현황 (기준일 2026-12-29)**:
> - `npm run test` (Vitest): **111 files / 612 passed** (`flowCodeReviewLoop.test.ts` 2건 · `worktreeStorage.test.ts` 4건 · `agents.test.ts` 6건 · `perfMetrics.test.ts` 5건 · `xtermImeBridge.test.ts` 9건 · `xtermRecovery.test.ts` 8건 · `useXtermWriteQueue.test.ts` 2건 · `worktreeRefreshScheduler.test.ts` 3건 · `zenBucketSelectors.test.ts` 2건 · `zenChillFlows.test.ts` 7건 · `flowArtifactRecovery.test.ts` 3건 · `updatePolicy.test.ts` 9건 · `releaseScripts.test.ts` 4건 · `flowRegistry.test.ts` 5건 · `flowCustomPipeline.test.ts` 5건 · `flowMachine.test.ts` 6건 · `flowSyncHelpers.test.ts` 3건 · `flowViewState.test.ts` 10건 · `flowWorkspace.test.ts` 9건 · `flowCleanupSummary.test.ts` 3건 · `flowQuickReviewers.test.ts` 7건 · `useFlowStore.test.ts` 5건 · `flowHardening.test.ts` 13건 · `modalGuard.test.ts` 5건 · `liveDigest.test.ts` 13건 · `dashboardIncremental.test.ts` 7건 · `zenHeroBriefing.test.ts` 9건 · `worktreeDisplay.test.ts` 7건 · `reconcileDashboard.test.ts` 3건 · `teamReviews.test.ts` 17건 · `zenReviews.test.ts` 6건 · `teamSettings.test.ts` 11건 · `useReviewCommentNotifier.test.ts` 4건 · `pendingWorktreeCreateStore.test.ts` 4건 · `worktreeReviewStatus.test.ts` 3건 · `zenChillOutgoing.test.ts` 5건 · `useUiStore.test.ts` 14건 · `zenDispatchCosmos.test.ts` 13건 · `zenDispatchFormal.test.ts` 10건 포함)
> - `npm run check:flow` (Flow 회귀 가드레일): **FE 12 files / 71 passed + Rust `flow::` 41 passed**
> - `npm run check:perf` (성능 계약 가드레일): **6 files / 50 passed**
> - `npm run check:review` (리뷰 회귀 가드레일): **FE 18 files / 108 passed + Rust 179 passed**
> - `npm run check:map` (`APP_MAP` 무결성): **PASS** (551 entries)
> - `npm run build` (`tsc && vite build`): **PASS**
> - `cargo test` (Rust 백엔드): **445 passed** (`git::process_tree` 4건·`git::storage_probe` 4건·`git::worktree_paths` 4건·`git::worktree` 6건·`store::projects` 8건·`store::team_settings` Codex 마이그레이션 포함·`commands::terminals` 9건·`herdr::client` 3건·`herdr::codex_screen` 8건·`herdr::preview` 3건·`herdr::smart_approve` 13건·`update::` 22건·`flow::` 41건·`team::*` 179건 포함)

---

## 1. 시나리오별 테스트 커버리지 매트릭스 (`S0-1` ~ `S10-5`)

| ID | 시나리오 | FE UT (Vitest) | Rust UT (Cargo) | 성능 계약 (`check:perf`) | 등급 | 실기 확인 포인트 |
| :---: | :--- | :--- | :--- | :--- | :---: | :--- |
| `S0-1` | 엔트리 분기 & 부팅 스플래시 | `useAppStore.test.ts`, `useUiStore.test.ts` | `store::*` | `performanceContracts.test.ts` | **Partial** | `?overlay=1` 분기, 첫 모달 lazy 청크 지연 |
| `S0-2` | `herdr-core` 장애 배너 & 재연결 | `useAppStore.test.ts` | `herdr::*` | — | **Partial** | `hc` 강제 종료 후 `[Reconnect]` 복구 |
| `S0-3` | 자동/수동 앱 업데이트 · 베타 채널 & 정식 복귀 | `updatePolicy.test.ts`, `releaseScripts.test.ts` | `update::{github,web_fallback,installer,win_http,semver}::tests`, `store::projects::tests` | — | **Full** | `npm run test:update-mock` (`--prerelease`) 로컬 E2E |
| `S1-1` | 프레임리스 상단바 & Status Capsule | `themes.test.ts`, `uiZoom.test.ts` | — | `performanceContracts.test.ts` | **Partial** | 멀티모니터 최대화 클램핑 (`F11`) |
| `S1-2` | 퇴근 자동승인 모드 토글 | — | `herdr::auto_approve` | — | **Partial** | 재실행 후 `auto_approve.json` 복원 |
| `S1-3` | 좌측 레일 & 전역 단축키 & 성능 HUD | `shortcutActions.test.ts`, `useUiStore.test.ts`, `perfMetrics.test.ts`, `modalGuard.test.ts` | — | `performanceContracts.test.ts` | **Full** | `Alt+W` 중 `Ctrl+1..4`/`Ctrl+Shift+D`/`R`/`Ctrl+M`/레일 클릭 자동 해제 + `Ctrl+Shift+Alt+P` HUD 2초 통계 갱신 |
| `S1-4` | 전역 Quick Dispatch 팝오버 | `agents.test.ts` | — | — | **Partial** | 팝오버 열기/ESC 닫기/세션 기동 |
| `S2-1` | Radar 빈 상태 & 필터 0건 | `dashboardLogic.test.ts` | — | `dashboardIncremental.test.ts` | **Full** | 검색 0건 후 `Esc` 복귀 |
| `S2-2` | Project Pulse Dock | `dashboardLogic.test.ts` | — | `useAppStore.test.ts` (`computedStructureToken`) | **Full** | `Alt+0..9` 즉시 필터 전환 |
| `S2-3` | Project Nest / Solo / ROOT & 생성 중 카드 | `dashboardLogic.test.ts`, `useUiStore.test.ts`, `pendingWorktreeCreateStore.test.ts` | `commands::worktrees::tests`, `git::{process_tree,worktree,worktree_recovery}::tests`, `commands::terminals::tests` | `reconcileDashboard.test.ts` | **Full** | 프로젝트 접기/펼치기, 새 Worktree 0ms 생성 중 카드·30초 경과 안내·120초 타임아웃/프로세스 트리 강제 정리/자동 롤백·`locked initializing` UI 필터 |
| `S2-4` | PR Auto-Review 전용 Nest | `radarAutoReview.test.ts`, `worktreeDisplay.test.ts`, `sessionAck.test.ts` | `git::worktree::tests`, `store::projects::tests`, `team::jobs::tests` | `performanceContracts.test.ts` | **Full** | 자동 리뷰 Nest 분리, `save_ui_state` 메타 보존·즉시 이벤트 동기화·`(detached)` 제거(`PR #N` 표기)·3분 고아 청소·원클릭 `[정리]` |
| `S2-5` | Worktree Row 탐색 · 교환 · `#PR` 리뷰 상태 뱃지 · HEAD 분리/리베이스 · 1줄 Live Digest | `shortcutActions.test.ts`, `spatialNav.test.ts`, `usePointerReorder.test.ts`, `worktreeSessions.test.ts`, `worktreePrBadge.test.ts`, `worktreeReviewStatus.test.ts`, `worktreeDisplay.test.ts`, `liveDigest.test.ts` | `herdr::protocol::tests`, `store::projects::tests`, `git::worktree_recovery::tests` | `performanceContracts.test.ts`, `dashboardIncremental.test.ts` | **Full** | 포인터 드래그, `Ctrl+Shift+Alt+Arrow` 교환, `#PR` 상태 뱃지, `rebase` 원브랜치 복원, 비정상 detached `HEAD 분리` 복구 알약, 가로선/크롬 무노출 + 툴 단계 마이크로 뱃지 |
| `S2-6` | 다중 정리 (Batch Teardown) | `useUiStore.test.ts` | `commands::worktrees`, `git::worktree_recovery::tests` | — | **Partial** | `force`/`delete_branch` 옵션별 일괄 삭제·`locked` 워크트리 자동 `unlock` + `--force --force` 정리 |
| `S2-7` | 좌우 패인 리사이즈 & Glance Stage · HEAD 분리 복구 배너 | `worktreeDisplay.test.ts` | `git::worktree_recovery::tests` | `performanceContracts.test.ts` | **Partial** | 분할선 60fps 드래그, 0ms Glance 전환, `DetachedWorktreeBanner` 원클릭 새 브랜치 생성/기존 브랜치 연결 |
| `S2-8` | 독립 Shell Tray & 컨텍스트 메뉴 | `shellFavorites.test.ts`, `modalGuard.test.ts`, `worktreeDisplay.test.ts` | `git::worktree_recovery::tests` | — | **Partial** | `Alt+Enter` 메뉴 키보드 탐색, detached 시 `브랜치 복구 / 새 브랜치 연결…` 메뉴 및 `EditWorktreeModal` 2모드 복구 |
| `S3-1` | Attention Queue 4-Tier 인박스 | `dashboardLogic.test.ts`, `quickReply.test.ts` | — | `dashboardIncremental.test.ts`, `reconcileDashboard.test.ts` | **Full** | 4-Tier 정렬 및 `Ctrl+N` 점프 |
| `S4-1` | 터미널 드로어 열기/리사이즈 · 상단 `#PR` 배지 | `useUiStore.test.ts`, `worktreeReviewStatus.test.ts` | — | `performanceContracts.test.ts` | **Partial** | 경계 드래그, 상단 `#PR` 고시인성 알약 배지 클릭 편집/열기 & 30초 유예 언마운트 |
| `S4-2` | 워크스페이스 탭 & 프리셋 바 | `worktreeSessions.test.ts`, `quickReply.test.ts` | — | `useAppStore.test.ts` | **Full** | `Ctrl+Tab` 탭 순환 & `+Shell`/`+AI` |
| `S4-3` | 세로/가로 배타적 Shell 분할 | `terminalSplit.test.ts`, `useUiStore.test.ts` | — | `performanceContracts.test.ts` | **Full** | `Ctrl+Shift+S`/`H` 분할 & `Alt+Arrow` 포커스 |
| `S4-4` | XTerm 스트리밍 · Reveal · IME · WebGL | `xtermImeBridge.test.ts`, `xtermRecovery.test.ts`, `useXtermWriteQueue.test.ts`, `xtermRevealGate.test.ts`, `xtermImeShiftEnter.test.ts`, `xtermInputQueue.test.ts`, `xtermPaste.test.ts`, `xtermHelpers.test.ts` | `herdr::{client,protocol,attach_mgr}`, `commands::attach` | `performanceContracts.test.ts` | **Full** | 한글 IME 캐싱·단발 엔터/중복 방지 + Leading-Edge 즉시 에코 + WebGL 3-Strike 복구 |
| `S5-1` | Zen 상단바 & 탭 전환 | `useUiStore.test.ts` | — | `performanceContracts.test.ts` | **Full** | Inbox ↔ Dispatch 전환 |
| `S5-2` | Zen Inbox Hero Card 결재 (`Z1 · Zen Pebble Slip`) | `zenHeroBriefing.test.ts`, `zenQueue.test.ts`, `zenSimulation.test.ts`, `zenSound.test.ts` | — | `performanceContracts.test.ts` | **Full** | 조약돌 스쿼클·대형 `#PR`·일체형 절취선 도장 찢어 넘기기, `Ctrl+Enter` 결재 / `Ctrl+N` 스킵, 좁은 폭 하단 스텁 전환 |
| `S5-3` | Zen Dispatch 1-Screen 스위치보드 (우주 기본 · 포멀 리스트 스위칭 · 고용/PR 배정) | `zenDispatchFormal.test.ts`, `zenDispatchCosmos.test.ts`, `zenDispatch.test.ts`, `zenDispatchSearch.test.ts`, `useUiStore.test.ts`, `workerPersona.test.ts` | — | `performanceContracts.test.ts` | **Full** | 기본 우주 모드 + `ZenModeTopBar` `[우주 \| 리스트]` 1클릭 전환(`localStorage` `viewMode`/`drawerOpen` 영속화·이전 터미널 열림 유지), 포멀 리스트 시안 A-P2 3-Tier 좁은 폭 적응, PR `'코멘트'` 초록 통일, `↑/↓`+`Enter`·노클릭 숫자 다이얼러, `연속배정`, `Esc` 1회 Inbox 복귀 |
| `S5-4` | All Clear / Time to Chill (Persistent Flows + 무중복 Reviews/Working) | `zenBucketSelectors.test.ts`, `zenChillFlows.test.ts`, `zenChillOverview.test.ts`, `zenChillWorkingPr.test.ts`, `zenChillOutgoing.test.ts`, `prWorkingStatus.test.ts`, `liveDigest.test.ts` | `herdr::protocol::tests` | `performanceContracts.test.ts`, `dashboardIncremental.test.ts` | **Full** | Default Quiet Lounge `Flows` 최상단 상시 노출+2단 Whisper+유휴 1분 틱 격리, 280ms `ZenModeView` 리렌더 0회, Scenic 12-col 통합 덱/Ambient `Flows` 칩+Portal `ZenOutgoingPrPopover`, Flow↔Outgoing/Working 중복 0%·다중 레포 격리, `Ctrl+N`/Dispatch/Time to Chill Flow 무조건 `Alt+W` 오픈 |
| `S5-5` | 2D 픽셀/사진 배경 & Chill 사운드 | `zenChillBackdrop.test.ts`, `zenChillAudio.test.ts`, `zenPhotoStore.test.ts`, `zenSound.test.ts` | — | `performanceContracts.test.ts` | **Full** | 리조트 해변 야자수 흔들림 & 사운드 BG 정지 |
| `S5-6` | Daily Work Recap 모달 | `zenRecap.test.ts` | — | — | **Full** | 일일 200건 상한 및 스냅샷 표시 |
| `S6-1` | Zen Reviews 대시보드 | `zenReviews.test.ts`, `teamReviews.test.ts`, `teamSettings.test.ts`, `incomingCompletedFilter.test.ts` | `team::{poller_classifier,poller_authored,poller_status_tests,poller_discovery,authored_tracker,github_api,rate_limit,remotes,types}::tests`, `store::team_settings::tests` | — | **Full** | ETag 유지 Sync(`Shift+클릭` ETag 우회 강제 동기화)·3-Way PC 역할 전환(`양방향/요청 전용/수신 전용`)·Rate Limit 적응형 폴링·Outgoing 보존·Completed 검색/그룹핑 |
| `S6-2` | Outgoing PR 3순위 묶음 · 상태 정확도 · 자동 재리뷰 · 중복 요청 방지 · 강제 재요청 · 전체 Repo별 보기 | `autoRerequest.test.ts`, `prWorktreeActions.test.ts`, `prWorkingStatus.test.ts`, `teamReviews.test.ts`, `zenReviews.test.ts`, `outgoingOpenPrs.test.ts`, `__tests__/reviewHardening.test.ts` | `team::{authored_tracker,author_assign,duplicate_guard,marker,comment_footer,poller_authored,poller_authored_helpers,poller_classifier,poller_status_tests,rereview,review_regression_tests}::tests`, `commands::team_author_helpers::tests` | — | **Full** | `리뷰 받는 중`(전 표면 최우선) → `확인 · 수정 필요`(`dismissed` 포함) → `승인 완료 · 기타`, 상태 인식 경과시간+소요시간 툴팁, 인라인/GHE `COMMENTED`·`review-sha`·15s 푸터/무태그 유예·유계 3회 자가 치유, 새 커밋 재요청 CTA, `__all__` 격리 15초 `강제 재요청`, Push 자동 재리뷰 |
| `S6-3` | Incoming 자동 리뷰 오케스트레이션 | `teamSettings.test.ts`, `teamReviews.test.ts`, `__tests__/reviewHardening.test.ts` | `git::pr_worktree::tests`, `team::{auto_ack,orchestrator,monitor,retry,rate_limit,pr_context,stuck_guard,reject,report_archive,jobs,dismissed,completion,comment_footer,preflight,review_regression_tests}::tests` | — | **Full** | REST/GraphQL 격리·`fetch_pr_reviews_uncached_strict` 완료 검증·10분 자동 확인(`auto_ack`)·검증 base-diff 로컬 컨텍스트(`gh` 폴백 허용)·ETag 검증 베이스라인·403/429 리셋 인지 재시도(기존 터미널 정리)·PENDING 드래프트 Nudge |
| `S6-4` | 수동 요청 & Track B 감지 바 | — | `team::author::tests` | — | **Full** | PR Push 후 1회성 바 노출 & 중복 차단 |
| `S6-5` | 리뷰어 선택 & 3-Tier 피커 모달 | `teamSettings.test.ts` | `team::reviewers::tests` | — | **Full** | 리뷰어별 모델 등급 지정 후 마커 v2 전송 |
| `S6-6` | 풀-폭 팀 리뷰 세부 설정 & 진단 | `teamSettings.test.ts`, `reviewDiagnosticsHint.test.ts` | `identity_probe.rs` (6), `identity_tests.rs`, `sparse_checkout.rs` (3), `pr_worktree.rs` (5) | `performanceContracts.test.ts` | **Good** | 프롬프트/모델/감시 레포/Sparse Checkout 제외 설정 저장·`Esc` 복귀, 진단 실시간 요약·`Copy Diagnostics`·멀티 호스트 원클릭 선택 |
| `S6-7` | 최상위 리뷰/타임아웃 알림 모달 | `useReviewCommentNotifier.test.ts`, `autoReviewTimeout.test.ts` | — | — | **Full** | `z-[100]`/`z-[105]` 노출·`수신 전용` 0-cost 차단 및 복귀 시 조용한 재베이스라인·워크트리 수정 전송 |
| `S7-1` | Command Palette | `modalGuard.test.ts` | — | — | **Partial** | `Ctrl+K` 열기/실행/ESC |
| `S7-2` | Quick File Search (`Ctrl+P`) | — | `store::file_index` | — | **Partial** | 대형 레포 Fuzzy/Glob 검색 속도 |
| `S7-3` | Workspace 전체 텍스트 검색 | `workspaceSearch.test.ts` | `commands::workspace_search::tests` | — | **Partial** | `Ctrl+Shift+F` 가상 스크롤, 하이라이트 & 줄 점프 |
| `S7-4` | Code Viewer & AST 심볼 점프 | `codeHighlighter.test.ts`, `symbolClickTarget.test.ts`, `useCodeNavigationHistory.test.ts` | `symbols::tests` (20k C#/10k C++ 스트레스 포함) | — | **Full** | `Ctrl+Click` 정의 점프 & 뒤로/앞으로 |
| `S7-5` | Markdown Viewer · 내부 링크 & Mermaid | `markdownRenderer.test.ts`, `markdownFind.test.ts`, `markdownLinkResolver.test.ts` | `commands::files` | — | **Full** | 로컬 `.md` 링크 뷰어 내 전환(40건 히스토리)·코드 파일 점프·로컬 이미지·KaTeX·Mermaid 줌 |
| `S7-6` | 관리 모달군 (Diff/Project/WT 등) | `agents.test.ts`, `shellFavorites.test.ts`, `worktreeStorage.test.ts`, `flowCodeReviewLoop.test.ts` | `commands::{projects,worktrees,storage}`, `git::{storage_probe,worktree_paths,worktree,process_tree}::tests` | `performanceContracts.test.ts` | **Full** | 프로젝트별 Worktree 위치 3-Way, 생성 모달 경로/드라이브/여유공간 미리보기 및 `<3 GiB` 가드, `ProjectAdvancedSection` 3번째 빠른 `코드 리뷰 지적사항 수정` 스킬 입력칸 동기화 |
| `S7-7` | 4-탭 Settings 모달 | `performanceSettings.test.ts`, `worktreeStorage.test.ts`, `themes.test.ts`, `agents.test.ts`, `teamSettings.test.ts` | `commands::terminals::tests`, `store::{projects,team_settings}::tests`, `team::reject::tests`, `git::{storage_probe,worktree_paths}::tests` | `performanceSettings.test.ts` | **Full** | 7-Theme 전환, Worktree 저장 경로(Dev Drive ReFS/SSD)·HDD 자동 감지·잔여 정리, Codex 자율 `--no-daemon --approve-for-me`(안전 모드 `--no-daemon`)·Reviews 3-Tier 자동 치환, 성능 수치 저장 |
| `S8-1` | Full ↔ Companion 모핑 & 30초 유예 | `companionLayout.test.ts` | `commands::window_bounds` | `performanceContracts.test.ts` | **Full** | `Ctrl+Shift+M` 왕복 0ms 복귀 & 30초 후 RAM 회수 |
| `S8-2` | Companion NOW/ACTIVE/REVIEWS/Dispatch | `companionLayout.test.ts`, `prWorkingStatus.test.ts` | — | `performanceContracts.test.ts` | **Partial** | Companion `보낸 요청` 수정 중 스피너 클릭·`Ctrl+N` 시 Full 자동 확장 |
| `S9-1` | 백그라운드/모니터 OFF/AFK 절전 | `performanceSettings.test.ts` | — | `performanceContracts.test.ts` | **Partial** | 모니터 OFF/잠금 후 복귀 시 UI 정상 갱신 |
| `S9-2` | Living Pill 오버레이 (`?overlay=1`) | `bgOverlay.test.ts`, `__tests__/bgOverlay.test.ts` | — | `performanceContracts.test.ts` | **Partial** | 최소화 시 Pill 노출·직접 답장·5분 후 파괴 |
| `S9-3` | 백그라운드 감시 훅 5종 | `worktreeRefreshScheduler.test.ts`, `missionDetector.test.ts`, `geminiSimulation.test.ts` | `herdr::{codex_screen,preview,smart_approve}::tests`, `gemini::{bridge,title,done_gate_tests,fingerprint,installer,screen,state}::tests` | `useAppStore.test.ts`, `performanceContracts.test.ts` | **Full** | Slow PC 적응형 Worktree 쿨다운/백오프·Worker 백프레셔, 장시간 유휴 시 메모리/CPU 증가 0, Gemini 쉘·툴 실행 중 조기 완료 0 |
| `S9-4` | 리뷰 전용 Partial 모드 · Zero-Project · Dock-Aware 터미널 | `reviewOnlyLayout.test.ts`, `commentFixCopy.test.ts`, `teamSettings.test.ts` | `poller_discovery::tests`, `repoless_worktree::tests`, `review_window::tests`, `projects::tests`, `team_settings::tests` | `performanceContracts.test.ts` | **Partial** | `Full ↔ Review-Only` 창 전환·상단 3-Way 역할 전환·`수신 전용` 무인 상태 1줄 요약·`+580px` Dock-Aware 확장/복귀·0-프로젝트 PR URL 리뷰 요청 |

---

## 2. 식별된 커버리지 공백 (우선 보강 백로그)

1. **`S2-7` (Radar 패인 리사이즈 & Glance Stage)**: DOM 직접 리사이즈 및 Glance 전환은 현재 수동 확인 의존 → 추후 jsdom 통합 테스트 후보.
2. **`S1-2` (자동승인 토글 UI)**: Rust 영속화 로직은 검증되나 상단바 토글 ↔ 백엔드 상태 동기화는 실기 확인 필요.
3. **`S7-2` / `S7-3` (Quick File / Workspace Search UI)**: Rust 인덱서/검색기는 강하나 모달 키보드 탐색·포커스 복원은 실기 확인 필요.
4. **`S9-1` / `S9-2` (Win32 모니터 OFF / Living Pill 보조 WebView2)**: OS 이벤트·멀티모니터 환경 특성상 아래 5분 수동 스모크로 보완.

---

## 3. 릴리즈 전 5분 수동 스모크 체크리스트

자동 검증(`npm run test && npm run check:perf && npm run check:map && npm run build && cargo test`) **ALL PASS** 이후, 릴리즈 직전 실기에서 아래 6가지만 빠르게 확인합니다:

- [ ] **1. 부팅 & Lazy 청크 (`S0-1`, `S7-7`, `S6-1`)**: 앱 실행 직후 `Settings`, `Reviews`, `QuickFile(Ctrl+P)`, `WorkspaceSearch(Ctrl+Shift+F)` 최초 1회 오픈 시 지체·에러 없이 뜨는지
- [ ] **2. XTerm 폭주 · IME · 분할 (`S4-3`, `S4-4`)**: 대량 출력 스트리밍 중 스크롤/드래그 복사, 한글 입력 + `Shift+Enter`, `Ctrl+Shift+S` 세로 분할 및 `Alt+Arrow` 포커스 이동
- [ ] **3. Radar 리사이즈 & 카드 교환 (`S2-5`, `S2-7`)**: 중앙 분할선 60fps 드래그, 포인터 드래그 및 `Ctrl+Shift+Alt+Arrow` 카드 교환
- [ ] **4. Zen Chill & 사운드 (`S5-5`)**: 리조트 해변 씬 야자수 흔들림 정상 렌더, 창 숨김 시 오디오/애니메이션 자동 일시정지
- [ ] **5. Companion & Living Pill (`S8-1`, `S9-2`)**: `Ctrl+Shift+M` 왕복 시 창 크기·위치 클램핑 및 30초 내 드로어 0ms 복귀, 최소화 중 알림 시 Living Pill 정상 표시
- [ ] **6. 성능 HUD 점검 (`S1-3`)**: `Ctrl+Shift+Alt+P`로 HUD 열어 Worker 지연(ms), `applyBatch` Hz, JS Heap, Rust 활성 스트림 수가 정상 범위인지 확인 후 닫기


---

## Development Flow (`S10-1` ~ `S10-5`) 자동 테스트 커버리지 (`npm run check:flow`)

- **마스터 불변식 & 자동 가드레일**: [FLOW_DEVELOPMENT_MODE_SPEC.md](FLOW_DEVELOPMENT_MODE_SPEC.md) · [important/flow_guardrails.md](../important/flow_guardrails.md) (`F-INV-01`~`F-INV-18`)
- **Frontend Vitest (`npm run check:flow` — 12 files + `modalGuard.test.ts`)**:
  - `src/utils/flowRegistry.test.ts` — Rust `flow/registry.rs` ↔ TS `flowRegistry.ts` 1:1 계약(단계 순서·문서명·`docRole`·`supportsWaitingForAnswer`·`passiveMergeEligible`·`hotfix` 스킵 목록), 동적 `pipeline` 순서/번호(`getStageNumberCode`)/전이(`getNextActiveStage`/`getSkipTargetStage`)/번들 후보, `inspectFlowStageDoc`, `stageViewRegistry`(`F-INV-03` Build·Stage 4/5), Capability 기반 `shouldCheckFlowStageDoc`·`shouldMarkWaitingForAnswerOnEdge`·`shouldClearStaleWaitingForAnswer` 검증
  - `src/utils/flowCustomPipeline.test.ts` — 프로젝트별 커스텀 단계(`c_*` `doc_gate`/`action_gate`) Descriptor 해석·알 수 없는 커스텀 ID 안전 폴백·내장↔커스텀 전 경계 게이트 액션(`plan→custom`, `build→custom`/Hotfix `skip_in_hotfix`, `self_review→custom`, `custom→pr`+본문 미리 작성 보조, `code_review→custom`)·앵커(`plan` 시작·`cleanup` 종료·`pr < code_review`) 강제·순서 이동/선택 내장 토글·레포 스킬→커스텀 단계 변환·Direct Slash 토큰 포맷 검증 (`S10-5`, `F-INV-18`)
  - `src/utils/flowCodeReviewLoop.test.ts` — Stage 5 코드 리뷰 3단계 반복 루프(`request_review` / `waiting_review` / `needs_fix` / `fixing` / `ready_rerequest` / `approved` / `merged`), 동적 `Ctrl+Enter` 기본 CTA 승격, 리뷰어 지적사항 수정 스킬 오등록 경고(`detectPossiblyMisconfiguredCodeReviewSkill`), 프로젝트별 `code_review` 수정 스킬 해석(`resolveCodeReviewFixSkill`) 검증 (`S10-2`, `S10-5`)
  - `src/utils/flowMachine.test.ts` — 실행 중 `isAiRunning` 최우선(stale `awaiting_approval`/`waiting_for_answer` 마스킹) · 중단 `hasLiveAiSession=false` `"warn"` 톤(`구현 중단`, `code_review`/`cleanup` 제외) · `omitPrPrefix` `#PR` 중복 억제 · 툴팁 Goal 요약 · `ci_only` 로컬 검증 숨김 · 6단계 게이트 · Self-Review 판정 · 브랜치명 제안 검증
  - `src/utils/flowSyncHelpers.test.ts` — `shouldSyncRunningFlowStage`(실행 중 stale `waiting_for_answer`/ActionGate `awaiting_approval` 자동 치유) 및 `shouldCheckFlowStageDoc`(ActionGate `needs_you → idle` 권한 승인 조기 완료 차단, `running → idle/ready` 및 `doc_gate` 보존) 검증 (`S10-3`, `F-INV-09`)
  - `src/utils/flowViewState.test.ts` — 6단계 전환 `dispatchPending` 낙관적 핸드오프(중간 상태 깜빡임 0), `loading_doc`, Build 계획서 잠깐 보기, Stage 5(`code_review`)/Stage 6(`cleanup`) `explicitDocPreview` 워크스페이스 보호
  - `src/utils/flowWorkspace.test.ts` — 신규 `address` 즉시 부착, `Trust Folder` 감지(명시적 보안 경고·산문 비오탐 차단), 빈 경로 가드, `withFlowPaneDispatchGuard` 중첩/예외 해제, Zen Inbox 자동 `Alt+W` 오픈/루프 차단/복귀, `cleanupFlowWorkspaceOnDocSplitExit` 뷰 전환 이탈 시 Zen Inbox 자동 재오픈 억제 및 Flow 정리, 일반 `Alt+W` `activeFlowWorkspace` 자동 시딩
  - `src/utils/flowArtifactRecovery.test.ts` — 보수적 1회 자동 넛지(Auto-Nudge) 판별기: 구조화 계획 출력 감지, URL `?` 비오탐, 한/영 질문·권한·Trust·`dirtyCount > 0`·5초 미만·1회 잠금 차단 검증 (`S10-2`, `F-INV-09`)
  - `src/utils/flowCleanupSummary.test.ts` — Stage 6 PR 단위 폴더명(`PR-N_slug`/날짜 폴백) 생성, 클립보드 완료 요약 마크다운(리뷰 메트릭 포함), Stage 5 장기 경과 일수(`방금 시작`/`분`/`시간`/`N일차`) 포맷
  - `src/utils/flowQuickReviewers.test.ts` — Stage 5 추천·즐겨찾기 리뷰어 다중 선택 토글(4명 상한)·전체 선택/해제·즐겨찾기 5~8명 노출 한도·목록 변경 시 고아 정리·전송 후 프루닝·마지막 모델 등급 `localStorage` 영속화·재리뷰 후보(기존 지정+미지정 즐겨찾기/최근/이력)/기본 선택/초기 등급 해석 검증 (`S10-2`, `F-INV-16`)
  - `src/store/useFlowStore.test.ts` — 동등성 리렌더 방지(`review_tracker`·`custom_stages` 포함), 단조 `updated_ms` 역행 방지, `preset` 변경 감지, `pipelineConfigTarget` 모달 상태, `removeFlows` 일괄 제거 및 고아 `activeFlowWorkspace`/`promoteFlowTarget` 정리, `MAX_TRACKED_FLOWS(300)` 유계 상한 및 Worktree 삭제 프루닝
  - `src/utils/__tests__/flowHardening.test.ts` — 유계 PR URL 마지막 매치·오버플로우 거부, `isEligibleForPassiveFlowMerge` 미커밋·비양수 PR 차단(`pr`/`code_review`/`cleanup`), `Hotfix`/`RefactorDocs` 프리셋 게이트, 중단된 `active` Flow 감지/복구(`code_review`/`cleanup` 장기 체류 오탐 차단), `code_review → cleanup` 구 피드백 스냅백 방지, `peekPlanDuringBuild`+`docSyncResolved` 로딩 루프 방지, `handleDocSplitEscape` 4단 우선순위, Teardown `cleanupUiForRemovedWorktrees` 비활성 Flow 일괄 제거+Zen 복귀, `zenAutoOpenedStamps(200)` 상한, `F-INV-09` 읽기 전용 `markWaitingIfMissing: false`·복구/동기화 CTA·스테퍼 `완료로 맞추고 이동` 정적 계약 & 문서 상호 링크 계약
  - `src/utils/modalGuard.test.ts` — `useFlowStore` `flowArchiveModalOpen`/`promoteFlowTarget`/`pipelineConfigTarget` 모달 차단 계약
  - `src/utils/performanceContracts.test.ts` — `src/components/flow`·`src/hooks`(`useFlowPaneActions.ts` 포함) `strictDirs` O(1) 구독 격리 · Zero-Blur · 900줄 상한 · `.jjdr-flow-beam` 절전 자동 검증
- **Backend Rust (`cargo test -- flow::` — 41 passed)**:
  - `flow::custom_tests` — `c_*`/`c-*.md` ID·파일명 화이트리스트 및 경로 탈출(`..`/예약 ID) 차단, 앵커 강제 및 커스텀 단계 포함 전체 수명주기 전이, `Hotfix` 프리셋 `skip_in_hotfix` 및 `apply_project_flow_config` 진행 중 안전성, PR 생성/머지 후 포스트 커스텀 단계(`code_review` ON/OFF) `Pending` 안전 진입, 전 단계 `stage_skills` + Skill-First 슬림 래퍼 + Stage Boundary Guard + `prompt`/`direct_slash` 2-Way 1줄 지시문, 0-Git 레포 스킬 자동 탐색(`discover_repo_skills`, 공백 포함 frontmatter `name` 디렉토리 슬래시 토큰 폴백·중복 제거·64개 상한), 커스텀 산출물 `docs/pr-archive/` 번들 및 영구 아카이브 E2E (`S10-5`, `F-INV-18`)
  - `flow::registry_tests` — `FLOW_STAGE_SPECS` ↔ `ALLOWED_FLOW_DOC_FILES` 정합성, 커스텀 `FlowState.pipeline` 전이/스킵 및 `pipeline` 누락 레거시 JSON 호환, `apply_prompt_dispatch`/`apply_manual_doc_save`(`OptionalDraft` 비게이트 가드 포함)/`mark_cleanup_done` 순수 전이, 커스텀 `pipeline` `sync_pr_and_merge`, `PromptContext::resolve_stage_skill`(`stage_skills` 우선 + 레거시 폴백) 검증
  - `flow::regression_tests` — 6단계 초기화·전이·`skip_to_stage`/`jump_to_stage(Done)` 완료 보존·`SyncStageDoc` 전이·`sync_pr_and_merge`(`creating_pr` 비게이트 가드·PR 감지 시 `Pr(Done)→CodeReview(Active)`·`all_approved` Stage 5 유지·머지 시 `CodeReview(Done)→Cleanup(AwaitingApproval)`+`Merged` 이벤트)·구 6단계(`pr_fix`/`merge`) 및 5단계(`pr`+`pr_number`) JSON/아카이브 무손실 6단계 정규화·`FlowReviewTracker` 라운드/ID 중복 차단/50건 FIFO 상한·`cleanup.rs` PR 단위 `<repo>/docs/pr-archive/` 번들 내보내기+0-AI `README.md`+경로 탈출/프롬프트 파일 차단+symlink-safe `.jjdr-flow/` 삭제·0-커밋/미커밋 `is_merged` 오탐 차단·`apply_stage_doc_check` 읽기 전용 비오염 & `ai_running` stale 소거 & 3초 부팅 유예 & 1.5초 NTFS mtime 관용 & 빠른 재수정 stale mtime 차단·`FlowPresetId` 하위 호환 & Hotfix/RefactorDocs 프롬프트·`mark_current_revise` & 후진 스킵 메타 보존·1 MiB/경로 탈출(`escapes archive root`)/`prompt-latest.md` export 차단·한글 멀티바이트 UTF-8 `append_pr_log` 1MiB 안전 절삭·비-UTF-8 `info/exclude` 바이트 보존·`prune_flow_archives` FIFO 상한
  - `flow::storage::tests` — 실제 `git init` + `git worktree add` `.git/info/exclude` `git status --porcelain` 무오염 검증, `docs/` 내보내기, 영구 아카이브 스냅샷·조회·보안 화이트리스트 검증
  - `flow::prompts_tests` — `ci_only` 로컬 전체 빌드 금지 가드레일, `flow_context_docs`, 프로젝트/레포 Plan·Self-Review·`code_review` 지적사항 수정 스킬 자동 주입, `PrCreate` `--draft`/`-d` 금지 일반 PR 강제(스킬/기본 경로), `CodeReviewFix` Skill-First 슬림 래퍼 + Stage Boundary Guard + 순수 ASCII `#revN` 1줄 디스패치(다회차 재실행 보장), 1줄 디스패치 산출물 경로 명시·`MANDATORY ARTIFACT RULE`·`SyncStageDoc` 슬래시 비주입·`build_dispatch_instruction_for_prompt_kind` Revise/Fix(`SelfReviewFix`/`PlanRevise`/`CustomStageRevise` `NEW TASK #revN` 슬래시 비주입, `pr_draft`≠`pr_create`) 비중복 및 `SelfReviewFix` 코드 수정 허용 검증
  - `flow::doc_recovery::tests` — 0-Git 워크트리 후보 마크다운 탐색(정적 문서·아카이브 제외, 키워드 우선순위), 경로 탈출·비-`.md`·`.jjdr-flow/` 차단, 안전한 1클릭 임포트 및 `AwaitingApproval` 승격 검증
