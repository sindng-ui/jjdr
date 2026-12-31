# JJDR 전체 UI 시나리오 마스터 명세서 (`UI_SCENARIOS.md`)

> **단일 진실 원천 (SSOT)**: 이 문서는 JJDR 앱의 처음부터 끝까지 모든 사용자 시나리오(**11개 Phase · 56개 시나리오, `S0-1` ~ `S10-5`**)를 정의합니다.
>
> **필수 유지보수 지침**: [important/ui_scenarios_guidelines.md](../important/ui_scenarios_guidelines.md) — UI 흐름·뷰·모달·단축키·오버레이가 추가/삭제/수정될 때마다 반드시 이 문서를 동기화하세요.
>
> **연계 문서**: [APP_MAP.md](../APP_MAP.md) · [PERFORMANCE_GUIDELINES.md](PERFORMANCE_GUIDELINES.md) · [TEST_COVERAGE_MATRIX.md](TEST_COVERAGE_MATRIX.md) · [INTERACTION_AND_SHORTCUT_SPEC.md](INTERACTION_AND_SHORTCUT_SPEC.md) · [FAILURE_MODES_AND_RECOVERY.md](FAILURE_MODES_AND_RECOVERY.md) · [STATE_AND_PERSISTENCE_SCHEMA.md](STATE_AND_PERSISTENCE_SCHEMA.md)

---

## 빠른 목차 (Phase Index)

| Phase | 영역 | 시나리오 ID | 건수 |
| :---: | :--- | :--- | :---: |
| **Phase 0** | [부팅 · 복구 · 자동 업데이트](#phase-0-부팅--복구--자동-업데이트) | `S0-1` ~ `S0-3` | 3 |
| **Phase 1** | [글로벌 크롬 · 자동승인 · 단축키 · 출동](#phase-1-글로벌-크롬--자동승인--단축키--출동) | `S1-1` ~ `S1-4` | 4 |
| **Phase 2** | [Radar v2 2-Pane 보드 & Glance Stage](#phase-2-radar-v2-2-pane-보드--glance-stage) | `S2-1` ~ `S2-8` | 8 |
| **Phase 3** | [Attention Queue 4-Tier 인박스](#phase-3-attention-queue-4-tier-인박스) | `S3-1` | 1 |
| **Phase 4** | [하이브리드 터미널 드로어 & Split Shell](#phase-4-하이브리드-터미널-드로어--split-shell) | `S4-1` ~ `S4-4` | 4 |
| **Phase 5** | [Zen(놈팽이) 모드 · Time to Chill · Recap](#phase-5-zen놈팽이-모드--time-to-chill--recap) | `S5-1` ~ `S5-6` | 6 |
| **Phase 6** | [팀 자동 PR 리뷰 · Track B · 최상위 알림](#phase-6-팀-자동-pr-리뷰--track-b--최상위-알림) | `S6-1` ~ `S6-7` | 7 |
| **Phase 7** | [팔레트 · 검색 · 내장 뷰어 · 관리 모달 · Settings](#phase-7-팔레트--검색--내장-뷰어--관리-모달--settings) | `S7-1` ~ `S7-12` | 12 |
| **Phase 8** | [Companion Rail 모핑 & 30초 드로어 유예](#phase-8-companion-rail-모핑--30초-드로어-유예) | `S8-1` ~ `S8-2` | 2 |
| **Phase 9** | [백그라운드/모니터 OFF 절전 · Living Pill · 감시 훅 · Review-Only](#phase-9-백그라운드모니터-off-절전--living-pill--감시-훅) | `S9-1` ~ `S9-4` | 4 |
| **Phase 10** | [Development Flow (AIDLC)](#phase-10-development-flow-aidlc-s10-1--s10-5) | `S10-1` ~ `S10-5` | 5 |

---

## Phase 0: 부팅 · 복구 · 자동 업데이트

### `S0-1` 엔트리 분기 & 부팅 스플래시
- **진입 트리거**: 앱 최초 실행 (`src/main.tsx` → `?overlay=1` 분기 또는 메인 `App`)
- **핵심 흐름**: URL 쿼리가 `?overlay=1`이면 경량 `BgOverlayToast`만 마운트. 메인 창은 `StartupSplash` 표시 중 `get_initial_state`로 프로젝트/UI상태/설정을 수화하고 `useHerdrSync`로 `herdr-core` 초기 스냅샷을 수신한 뒤 `startupReady = true`로 전환. 초기 뷰(`radar`/`queue`/`zen`) 복원.
- **연관 핵심 파일**: `src/main.tsx`, `src/App.tsx`, `src/components/shared/StartupSplash.tsx`, `src/hooks/useHerdrSync.ts`, `src-tauri/src/commands/system.rs` (`get_initial_state`)
- **성능·UX 불변식**: 비초기 뷰/모달 13종은 `React.lazy` 코드 스플리팅 유지(`index.js` 초기 파싱 최소화). Zero-Blur 유지.

### `S0-2` `herdr-core` 연결 장애 배너 & 재연결
- **진입 트리거**: `hc connect` 프로세스 단절, 파이프 에러, 헬스 상태 `disconnected` / `reconnecting`
- **핵심 흐름**: 상단 `HerdrHealthBanner`가 자동 노출되어 연결 상태와 `[Reconnect]` 버튼 제공. 클릭 시 `reconnect_herdr` 호출로 스트림 재수립 및 풀 스냅샷 동기화.
- **연관 핵심 파일**: `src/components/shared/HerdrHealthBanner.tsx`, `src-tauri/src/herdr/client.rs`, `src-tauri/src/commands/system.rs` (`get_herdr_health`, `reconnect_herdr`)
- **성능·UX 불변식**: 백그라운드 AI 세션은 `outlive_parent: true`로 생존하며 재연결 시 `labels`/`cwd`로 무손실 복원.

### `S0-3` 자동/수동 앱 업데이트 · 베타 테스트 채널 & 정식 복귀 (`UpdateModal`)
- **진입 트리거**: 부팅 완료 2.5초 후 자동 체크(`useUpdateChecker`), Settings 채널 전환(`setUpdateChannelPreference`), 수동 체크(`runManualUpdateCheck`), 또는 베타 실행 중 정식 복귀(`runStableRollbackCheck`)
- **핵심 흐름**: `Stable` 채널은 `latest.json` CDN → 웹 리다이렉트 → GitHub API 순으로 정식 릴리즈만 조회. `Beta` 채널은 `beta-channel/beta.json` CDN(API 폴백 포함, 비-SemVer 포인터 제외)과 `latest.json`을 `tokio::join!`으로 병렬 조회해 더 높은 SemVer를 선택하므로 정식 버전 승격 시 자동으로 정식 전환. 베타 빌드 실행 중에는 헤더(`TopStatusBar`/`ReviewOnlyTopBar`)·설정·모달에 `BETA` 배지가 표시되며, 설정에서 1클릭 `[최신 정식 버전으로 복귀]` 설치 시 업데이트 채널도 자동으로 `Stable`로 전환(무한 재알림 방지). 설치 시 진행률(`jjdr:update-progress`) 표시 후 NSIS `/P /R` 패시브 업그레이드 및 자동 재실행.
- **연관 핵심 파일**: `src/hooks/useUpdateChecker.ts`, `src/components/modals/UpdateModal.tsx`, `src/components/modals/UpdateSettingsSection.tsx`, `src-tauri/src/update/{github,web_fallback,installer,win_http,semver}.rs`, `src-tauri/src/commands/update.rs`
- **성능·UX 불변식**: `useUpdateChecker`는 명령형 `subscribe`로 `AppSyncControllers` 0-rerender 유지, `appVersion`은 `useUiStore`에 1회 캐싱(중복 IPC 0). `UpdateModal` 오픈 중 전역 단축키 전면 차단. Zero-Blur 유지.

---

## Phase 1: 글로벌 크롬 · 자동승인 · 단축키 · 출동

### `S1-1` 프레임리스 상단바 & Status Capsule
- **진입 트리거**: 메인 창 상시 노출 (`TopStatusBar`, `TopBarStatusCapsule`)
- **핵심 흐름**: `48px` Quiet Luxury 프레임리스 타이틀바(창 드래그·최소화/안전 최대화 `toggle_maximize_safe`/닫기, 투명 고스트 유틸리티 아이콘), 중앙 **단일 통합 커맨드 캡슐**(`Ctrl+F` 인라인 검색 + 우측 내부 `Files Ctrl+P` · `Grep Ctrl+Shift+F` · `⌘K` 원클릭 트리거), 좌측 **Zero-Free 스마트 상태 캡슐**(평화 시 `All clear ▾`, 활성 시 0 제외 `Action`/`Ready`/`Run ▾` 및 인라인 `Next →` 점프). `Run ▾`/`All clear ▾` 팝오버는 필터 미적용 전체 Running 목록(`globalRunning`)을 표시하고 클릭 시 가려진 필터를 자동 해제해 해당 터미널로 이동.
- **연관 핵심 파일**: `src/components/layout/TopStatusBar.tsx`, `src/components/layout/TopBarStatusCapsule.tsx`, `src-tauri/src/commands/window_bounds.rs`
- **성능·UX 불변식**: Full 모드 `TopStatusBar`는 `globalCounts`를 구독하지 않고 `TopBarStatusCapsule`로 격리, `liveDigest !== undefined` 검사로 메인 스레드 정규식 재실행 차단, Zero-Blur 및 멀티모니터 Work-Area 안전 클램핑.

### `S1-2` 퇴근 자동승인 모드 토글 (`Auto-Approve`) 및 대상 범위 설정
- **진입 트리거**: 상단바 자동승인 토글 버튼(`AutoApproveTogglePill`) 클릭 또는 설정(일반 탭) → `자동승인 대상 범위` 선택
- **핵심 흐름**: 활성화 시 `set_auto_approve_mode`로 백엔드 상태 영속화(`auto_approve.json`). 대기 중인 권한 확인 프롬프트를 전용 비동기 태스크(`Semaphore(4)`)가 자동 승인. 설정(일반 탭)에서 대상 범위(`set_auto_approve_scope`)를 **자동 리뷰만 자동승인(기본값 `auto_review_only`)** 또는 **모든 세션 자동승인(`all`)**으로 즉시 전환 가능하며, ON 상태의 상단바 알약에 `자동승인 ON · 리뷰` / `자동승인 ON · 전체`로 활성 범위가 표시되고 `auto_review_only` 시 개발 워크트리의 OS 알림은 억제되지 않음. 설정(일반 탭)에서 별도로 **Codex 보안 필터(Daybreak) 자동 계속 진행**을 켜면(`set_codex_daybreak_auto_continue`), Codex CLI가 OpenAI 사이버보안 필터(`apply for Daybreak`)로 중단될 때 후속 계속 진행 프롬프트를 세션당 최대 2회까지 자동 전송.
- **연관 핵심 파일**: `src/components/layout/AutoApproveTogglePill.tsx`, `src/components/modals/settings/GeneralSettingsTab.tsx`, `src/services/tauriAutoApproveBridge.ts`, `src/hooks/useHerdrSync.ts`, `src-tauri/src/herdr/auto_approve.rs`, `src-tauri/src/herdr/codex_screen.rs`, `src-tauri/src/commands/terminals.rs`
- **성능·UX 불변식**: `flush_batch` 핫패스와 분리된 전용 태스크로 실행해 이벤트 루프 지연 0ms 유지. Zero-Blur 및 atomic selector 유지.

### `S1-3` 좌측 슬림 네비게이션 레일 & 전역 단축키
- **진입 트리거**: 좌측 48px `LeftNavRail` 클릭 또는 `Ctrl+1`(Radar) / `Ctrl+2`(Queue) / `Ctrl+3`(Zen) / `Ctrl+4`(Reviews) / `Ctrl+M`(토글) / `Ctrl+=/-/0`(UI 줌) / `Ctrl+Shift+Alt+P`(성능 HUD)
- **핵심 흐름**: 뷰 전환 시 보드 포커스(`savedBoardFocus`) 스냅샷·복원, Companion 모드에서 전체 뷰 단축키 입력 시 자동 Full 확장. `Alt+W` 분할 모드 활성 중에는 좌측 레일·접힘 상단 탭의 활성 하이라이트를 해제해 4개 뷰가 모두 클릭 가능한 이동 대상임을 명확히 표시하고, `Ctrl+1~4`/`Ctrl+M`/`Ctrl+Shift+D`/`Ctrl+Shift+R`/`Ctrl+N` 또는 레일·상단 탭·상태 캡슐 클릭 시 `Alt+W`와 인라인 뷰어·`activeFlowWorkspace`를 원자 해제하고 목적지 뷰로 즉시 이동.
- **연관 핵심 파일**: `src/components/layout/LeftNavRail.tsx`, `src/hooks/useGlobalShortcuts.ts`, `src/utils/shortcutActions.ts`, `src/components/shared/PerfProfilerHud.tsx`
- **성능·UX 불변식**: 일반 입력(`INPUT`/`TEXTAREA`) 시 비수정키 조기 리턴. `PerfProfilerHud`는 닫힘 시 `React.lazy` 0-cost.

### `S1-4` 전역 Quick Dispatch 팝오버
- **진입 트리거**: 상단바/레일 빠른 출동 버튼 클릭
- **핵심 흐름**: 현재 뷰를 떠나지 않고 프로젝트·워크트리·에이전트를 선택해 즉시 AI 세션 기동(`launch_session`). `✨ 새 Worktree 생성` 선택 시 0ms로 팝오버를 즉시 닫고 Radar 해당 프로젝트 최상단에 Optimistic "생성 중..." 카드(`RadarCreatingWorktreeRow`)를 표시하며 백그라운드 생성·AI 출동·자동 재리뷰 예약을 완료.
- **연관 핵심 파일**: `src/components/layout/GlobalQuickDispatchPopover.tsx`, `src/store/pendingWorktreeCreateStore.ts`, `src/App.tsx`
- **성능·UX 불변식**: `React.lazy` 지연 로드, `Escape` 1회로 즉시 닫힘, 신규 워크트리 생성 시 팝오버 블로킹 0ms.

---

## Phase 2: Radar v2 2-Pane 보드 & Glance Stage

### `S2-1` Radar 빈 상태 & 검색/필터 0건 상태
- **진입 트리거**: 등록 프로젝트 0개 또는 검색어/프로젝트 필터 결과 0건
- **핵심 흐름**: 프로젝트 추가 유도 CTA 또는 `[필터 초기화]`(`Escape`) 안내 표시.
- **연관 핵심 파일**: `src/components/board/RadarBoardView.tsx`
- **성능·UX 불변식**: 불필요한 카드 DOM 0개.

### `S2-2` Project Pulse Dock
- **진입 트리거**: Radar 모드 상단 도크 클릭 또는 `Alt+0..9`
- **핵심 흐름**: 프로젝트별 실행 중/대기/완료 펄스 카운트 표시 및 클릭·단축키로 단일 프로젝트 필터링(`Esc`로 전체 복귀).
- **연관 핵심 파일**: `src/components/board/RadarProjectDock.tsx`
- **성능·UX 불변식**: `computedStructureToken` 기반 `WeakMap` 캐시로 280ms 프리뷰 틱에서 O(1) 히트.

### `S2-3` Project Nest / Solo / ROOT 카드 그룹 & Optimistic 생성 중 카드
- **진입 트리거**: Radar 좌측 네비게이션 패인, `+ Worktree` 또는 Quick Dispatch 신규 Worktree 생성
- **핵심 흐름**: 프로젝트별 접기/펼치기(`collapsedProjects`), 메인 ROOT 워크트리 및 파생 워크트리 계층 표시. 새 Worktree 생성 시 접힌 프로젝트를 자동 펼치고 리스트 최상단에 `RadarCreatingWorktreeRow`를 0ms 즉시 표시해 백엔드 3단계 실시간 진행(`Worktree 생성 중` → `환경 초기화 중` → `AI 실행 중` → `목록 반영 중`)과 경과 초(30초 경과 시 `1~3분` 안내 힌트)를 안내하며, 완료 시 실제 워크트리 행으로 무깜빡임 교체·실패 시 1.8초 빨간 `생성 실패`(+ `×` 즉시 닫기) 후 축소 퇴장. 백엔드 `create_worktree_with_root`는 전역/프로젝트별 Worktree 루트(Dev Drive/SSD) 해석·크로스 드라이브 `-c worktree.useRelativePaths=false`·`<3 GiB` 여유 공간 가드·**`180s`(3분) 타임아웃**·`checkout.workers=0`·실패 시 `unlock` 포함 즉시 롤백을 수행하고, `list_worktrees_with_status_opts`는 HDD 감지 볼륨을 `Semaphore(1)`로 직렬화하며 `parse_worktree_porcelain`은 초기화 중인 `locked initializing`+null OID 임시 항목을 필터링해 중복 `(detached)` 잔상을 차단.
- **연관 핵심 파일**: `src/components/board/RadarProjectNest.tsx`, `src/components/board/RadarCreatingWorktreeRow.tsx`, `src/components/board/RadarBoardView.tsx`, `src/store/pendingWorktreeCreateStore.ts`, `src-tauri/src/commands/worktrees.rs`
- **성능·UX 불변식**: 프로젝트별 독립 `React.memo` 격리, `pendingWorktreeCreateStore` 프로젝트별 O(1) 구독(유휴 시 0 리렌더·0 리스너), `mainInBackground` 시 1초 타이머 정지, 전역 20건 상한.

### `S2-4` PR Auto-Review 전용 Nest
- **진입 트리거**: 진행 중·완료된 팀 자동 PR 리뷰 세션 존재 시 자동 분리 표시
- **핵심 흐름**: 일반 개발 워크트리와 자동 PR 리뷰 워크트리를 `partitionRadarLanesForAutoReview`로 분리해 혼선 방지. 워크트리 생성 직후 `create_worktree_for_job`에서 `WorktreeCardMeta`와 잡(`worktree_path`)을 즉시 발행(`jjdr:team-worktree-meta-updated` 0-git 0ms 동기화 + `projects.rs::merge_ui_state_preserving_auto_review_meta`로 프론트 `save_ui_state` 덮어쓰기 차단)·`isSameAutoReviewJobs` `worktree_path` 비교 반영, 삭제 실패/재시도 중에는 `worktree_meta`를 유지하고 성공 시에만 제거, 부분 생성 실패 시 즉시 롤백·`worktree unlock`/`--force --force`/`worktree prune`, 저널 FIFO 축출 시 `worktree_path`/`cleanup_worktree_path` 보유 잡 보호, `resolveWorktreeDisplay` 기반 Radar 행/Glance/컨텍스트 메뉴 전 영역 `PR #N (임시 리뷰)`/`@sha` 폴백 타이틀 및 고아/`delete_failed` 행 원클릭 `[정리]` CTA로 `(detached)` + `'정리 대기 중'` 고착을 다중 차단. 주기 고아 청소도 3분(`180s`, `min_age_secs=120`, `include_initializing=true`)으로 단축하고 로컬 고아 제거 시 `jjdr:team-worktree-removed`를 즉시 발행해 220ms 퇴장 애니메이션 후 제거. GitHub 코멘트 미등록(`gh_missing`) 항목은 `GH 미등록` 경고 배지를 표시하고 워크트리를 보존.
- **연관 핵심 파일**: `src/utils/radarAutoReview.ts`, `src/components/board/RadarAutoReviewNest.tsx`, `src/components/board/RadarWorktreeRow.tsx`, `src/store/appStoreHelpers.ts`, `src/hooks/useHerdrSync.ts`, `src/utils/sessionAck.ts`, `src-tauri/src/team/{lifecycle,recovery,launcher,orchestrator,jobs}.rs`, `src-tauri/src/git/{pr_worktree,worktree}.rs`
- **성능·UX 불변식**: 변경 없는 원본 `lane` 참조 보존, 빈 상태 `EMPTY_AUTO_REVIEW_ITEMS` 상수 재사용, `ackingAutoReviewPaths[normWtPath]` 원자적 boolean 구독 및 64건 캡.

### `S2-5` Worktree Row 탐색 · 승인 · 완료 · 키보드 카드 교환 · `#PR` 뱃지 & 리뷰 상태 표시
- **진입 트리거**: `↑↓`/`jk` 이동, `Enter` 터미널 열기/기동, `Ctrl+Arrow` 카드+터미널 동기 전환, `Ctrl+Shift+Alt+Arrow` 키보드 그랩 교환, 포인터 드래그 순서 변경, 카드 왼쪽 `#PR` 뱃지(또는 리뷰 상태 칩) 클릭
- **핵심 흐름**: **Terminal-First Radar 정책(`radarTerminalPolicy.ts`)**에 따라 Live 세션 보유 행은 **1클릭·`↑↓`/`jk` 이동·Radar 진입**만으로 즉시 우측 실시간 터미널을 표시하고, 실행 중인 세션이 없는 Standby 행은 빈 터미널 대신 정보가 풍부한 `RadarGlanceStage`를 표시. 좌측 패인을 좁게 당겨 쓸 때도(`@container/radar-nav` · `@container/wt-row`) 중앙 희미한 진행 텍스트(`LiveDigestLine`, `flex-[1_1_0%]`)가 카드 이름(`flex-[0_1_auto]`)보다 100% 먼저 0px까지 수축하고, 좁은 폭에서는 패딩·유휴 `⋯`·`#PR` 서브라벨·`FlowStageChip` 마이크로바·에이전트/경과시간이 순차 양보해 최소 폭 `280px`까지 워크트리 카드 이름이 끝까지 인식 가능(`승인`/`확인`/`완료` CTA는 항상 유지). 선택 카드 강조, 실시간 상태 배지/경과 시간/프리뷰 1줄 요약 표시, 1:1 카드 순서 교환 시 `worktreeOrderByProject` 저장. 워크트리 열기·재시작(`Enter`/더블클릭/Glance/우클릭) 시 `findLiveTerminalForWorktree`로 원시 `terminals`를 0ms 재확인해 살아있는 세션이 있으면 중복 AI를 띄우지 않고 즉시 기존 탭에 부착하며, 실제로 세션이 없을 때만 `resolveWorktreeLaunchArgv`로 워크트리 최근 AI(`lastAgentByWorktree`)를 프로젝트 기본 AI보다 우선 실행. 일반 Worktree가 `git rebase` 진행 중일 때는 `rebase-merge/head-name`을 복원해 원래 브랜치명 + `rebase` 미니 칩으로 표시하고, 실제 분리 HEAD 상태가 되면 경고 칩 `HEAD 분리`(클릭 시 `EditWorktreeModal` 브랜치 복구 섹션 바로 이동)를 노출. 팀 모드 활성 시 각 Worktree 행은 `selectWorktreeAuthoredReview` + `resolveWorktreeOutgoingReviewStatus`로 Outgoing PR 리뷰 상태를 `#PR` 뱃지 내부에 결합(`#123 · 수정` / `리뷰중` / `코멘트` / `✓`, `#PR` 접두어 생략 시 단독 미니 칩, `pr_badge_hidden` 존중)해 1줄 공간에서 즉시 판별 가능하며, `'코멘트'`(`commented`) 색상은 Reviews·터미널 헤더·Zen Dispatch와 동일하게 초록(`ready` / `--ready-fg`)으로 통일. Flow Worktree는 `<FlowStageChip hideSpinner />`(카드 자체 스피너와의 중복 회전을 차단하고 실행 톤·라벨·`Compass` 아이콘 유지) 1클릭 외에도 **단일 클릭은 우측 터미널(또는 Standby Glance) 선택을 유지하고 행 어디서나 더블클릭 또는 키보드 `Enter`로 즉시 Flow 모드에 진입**하며(`flowLiveness.ts` O(1) 생존 마스크·`omitPrPrefix`·호버 툴팁 Goal 요약 유지), `#PR` 뱃지 클릭 시 `WorktreePrBadgePopover`를 제공한다.
- **연관 핵심 파일**: `src/components/board/RadarWorktreeRow.tsx`, `src/components/board/RadarRowRightSlot.tsx`, `src/components/board/WorktreePrBadgePopover.tsx`, `src/components/shared/LiveDigestLine.tsx`, `src/utils/{liveDigest,worktreePrBadge,worktreeReviewStatus,worktreeLaunchGuard}.ts`, `src/store/prBadgePopoverStore.ts`, `src/hooks/usePointerReorder.ts`, `src/utils/shortcutActions.ts`
- **성능·UX 불변식**: `readBoardCardNodes()`로 `getBoundingClientRect()` 레이아웃 스래싱 제거. `liveDigest !== undefined` 가드, `LiveDigestLine` 0-구독·Zero-Blur(가로선/TUI 크롬 차단·툴 우선·단계 뱃지·같은 턴 6초 홀드). 팝오버 닫힘 시 0-cost·Zero-Blur, `selectWorktreeMatchedOpenPr`·`selectWorktreeAuthoredReview` O(1) 단일 참조 구독(팀 OFF/ROOT/자동리뷰 0-cost).

### `S2-6` 다중 정리 (Bulk Select & Batch Teardown)
- **진입 트리거**: Radar 다중 선택 모드 진입 → 워크트리 체크 → `[일괄 삭제]`
- **핵심 흐름**: `BatchTeardownModal`에서 `force`/`delete_branch` 옵션 선택 후 `teardown_worktrees_batch`로 병렬 비동기 삭제.
- **연관 핵심 파일**: `src/components/modals/BatchTeardownModal.tsx`, `src-tauri/src/commands/worktrees.rs`
- **성능·UX 불변식**: 삭제 시 `file_index`/`symbol_index` Evict 및 단일 `pruneTabSplits` 동시 정리. `BatchTeardownModal` 오픈 시 `Esc`로 닫히며 전역 보드 단축키·터미널 포커스를 안전하게 차단(`hasBlockingModalOpen`).

### `S2-7` 좌우 패인 리사이즈 & Standby / Opt-in 0ms Glance Stage
- **진입 트리거**: Radar 중앙 분할선 드래그 / Standby(세션 없음) 워크트리 선택 / 사용자가 `[← Glance]`·`Ctrl+\``·`Esc`로 직접 Glance 고정(`radarGlancePinned`)
- **핵심 흐름**: Standby 워크트리 선택 시 빈 터미널 대신 우측에 `RadarGlanceStage`가 Git 변경량·최근 프리뷰·Flow 상태·빠른 시작 액션을 0ms로 표시(기존 30초 `drawerGraceKeepAlive`로 XTerm+WebGL 인스턴스를 보존해 다음 Live 클릭 시 0ms 복귀). 사용자가 직접 `[← Glance]`/`Ctrl+\``/`Esc`로 접은 경우에만 `radarGlancePinned: true`로 Glance를 유지하며, 다른 Live 워크트리 1클릭 또는 `[터미널 열기]`/`Enter`/`Ctrl+\``/`Ctrl+Arrow`로 즉시 터미널로 복귀. `resolveWorktreeDisplay`로 자동 리뷰 `(detached)` 노이즈를 제거하고, 일반 Worktree 리베이스 중·실제 분리 HEAD 시 `<DetachedWorktreeBanner />`로 안내 또는 원클릭 `[새 브랜치로 복구]`(`attachWorktreeBranch`)/`[기존 브랜치 선택…]` 제공. 분할선 드래그 시 `navPaneRef` DOM 직접 조작 후 `pointerup` 1회 커밋.
- **연관 핵심 파일**: `src/components/board/RadarBoardView.tsx`, `src/components/board/RadarGlanceStage.tsx`, `src/components/board/DetachedWorktreeBanner.tsx`, `src/utils/radarTerminalPolicy.ts`, `src/utils/worktreeDisplay.ts`
- **성능·UX 불변식**: 60fps 드래그 중 React 리렌더 0회. `WeakMap` + 좁은 셀렉터 구독.

### `S2-8` 독립 Shell Tray & 컨텍스트 메뉴
- **진입 트리거**: 독립 Shell 트레이 클릭 / 카드 우클릭 또는 `Alt+Enter`
- **핵심 흐름**: 워크트리 소속 없는 독립 Shell 즐겨찾기 실행/관리, 카드 컨텍스트 메뉴(터미널 열기, 분리 HEAD 시 `브랜치 복구 / 새 브랜치 연결…`, 카드 편집, PR 번호 설정/숨김 팝오버, VS Code에서 프로젝트 열기, 탐색기, Diff, 브랜치 수정, 삭제) 키보드 탐색 및 전역 `Ctrl+Shift+P`로 현재 Worktree(또는 Root) VS Code 바로 열기.
- **연관 핵심 파일**: `src/components/board/WorktreeContextMenu.tsx`, `src/components/modals/StandaloneShellFavoriteModal.tsx`
- **성능·UX 불변식**: `Escape` 최상위 우선순위로 닫힘.

---

## Phase 3: Attention Queue 4-Tier 인박스

### `S3-1` 4-Tier 우선순위 할 일 인박스 (`AttentionBoard` / `SessionCard`)
- **진입 트리거**: `Ctrl+2` 또는 좌측 레일 Queue 아이콘
- **핵심 흐름**: 전체 세션을 `Needs Attention`(권한/질문/에러) → `Done`(완료) → `Running`(진행 중) → `Idle`(유휴, 접기 가능) 4단계 버킷으로 정렬. `↑↓`/`jk`/`Enter`로 즉시 터미널 부착 및 빠른 답장.
- **연관 핵심 파일**: `src/components/attention/AttentionBoard.tsx`, `src/components/attention/SessionCard.tsx`, `src/workers/dashboardLogic.ts`
- **성능·UX 불변식**: `AttentionBoard`는 개별 버킷 셀렉터 + 메모이제이션 `IdleSection` + Keep-Alive(`display: contents`/`hidden`, `useActiveStoreValue` 비활성 동결, Companion 60초 회수). `SessionCard` 1-entry `resolveAttachedTarget` 캐시.

---

## Phase 4: 하이브리드 터미널 드로어 & Split Shell

### `S4-1` 터미널 드로어 열기 · 헤더 `#PR` 뱃지 · 빈 상태 · 리사이즈
- **진입 트리거**: 카드 클릭/`Enter`, `Ctrl+\`` 토글, `Ctrl+\` 또는 `Alt+Esc` 분리
- **핵심 흐름**: 우측 `AttachedTerminalDrawer`가 열리며 마지막 선택 세션 자동 부착(Radar에서는 Live 워크트리 1클릭·진입 시 자동 오픈). 프로세스가 실제 종료(`state === "finished"`)된 경우 Radar 모드에서는 형제 탭이 없어도 Glance로 튕기지 않고 종료 직전 XTerm 출력 화면을 유지하며 상단에 Zero-Blur `<FinishedSessionBanner />`(`exit code`·`[다시 시작]`·`[PowerShell]`·`[브리핑]`)를 표시. 워크트리/PR 자동 리뷰가 삭제될 때는 `findFallbackLiveRadarTarget`으로 다른 살아있는 워크트리 터미널로 부드럽게 전환하고, 살아있는 세션이 없을 때만 Fleet Overview Glance를 표시. `TerminalDrawerHeader`는 `useDrawerWorkspaceSlots`의 `resolveTerminalHeaderPrBadge`로 태깅된 `#PR` 번호(및 Outgoing 리뷰 상태 칩 또는 자동 리뷰 `AUTO` 배지)를 `shrink-0` 고시인성 알약으로 상단 표시하며, 클릭 시 일반 워크트리는 `WorktreePrBadgePopover`, 자동 리뷰는 GitHub PR을 바로 연다. 경계 드래그로 너비 조절.
- **연관 핵심 파일**: `src/components/terminal/{AttachedTerminalDrawer,TerminalDrawerHeader,FinishedSessionBanner}.tsx`, `src/hooks/useDrawerWorkspaceSlots.ts`, `src/utils/{radarTerminalPolicy,worktreeReviewStatus}.ts`, `src/App.tsx`
- **성능·UX 불변식**: `React.lazy` 단일 XTerm+WebGL 인스턴스 재사용 + **2-Stage 즉시 전환**(단독 0ms/연타 55ms 적응형 디바운스, Stage 1 350줄 단일 IPC detach+attach, 스크롤 상단·버튼 Stage 2 전체 히스토리 업그레이드, `primary`/`split` 독립 세대 토큰). 모든 드로어 닫힘 경로 30초 CSS-hidden 유예 후 언마운트.

### `S4-2` 워크스페이스 탭 & 프리셋 바
- **진입 트리거**: 드로어 상단 탭 클릭, `Ctrl+Tab`/`Ctrl+Shift+Tab`, `Ctrl+Shift+T`(+Shell), `Ctrl+Shift+A`(+AI 세션)
- **핵심 흐름**: 동일 워크트리 내 여러 AI/Shell 세션을 탭으로 전환하고, 원클릭 빠른 프롬프트/프리셋 전송. `herdr` `sync_terminals_now` 직렬화·`RecentLiveTracker`(2초 유예)·`unwrap_herdr_event` 외곽 `type` 보호 및 `resolveAttachedDetachOutcome`(명시적 `removed`/`finished` 한정 detach · Radar `keep_finished` 화면 보존 · 원시 `terminals` 형제 탭 탐색 · 삭제 시 타 Live 워크트리 폴백)으로 살아있는 AI 탭의 일시 증발·강제 분리를 원천 차단하며, 빈 드로어 및 종료 배너 시작 버튼도 워크트리 최근 AI(`lastAgentByWorktree`)를 우선 표시·실행.
- **연관 핵심 파일**: `src/hooks/useDrawerWorkspaceSlots.ts`, `src/components/terminal/{AttachedTerminalDrawer,FinishedSessionBanner}.tsx`, `src/utils/{worktreeLaunchGuard,radarTerminalPolicy}.ts`, `src-tauri/src/herdr/{event_envelope,state_gc,events}.rs`
- **성능·UX 불변식**: `computedStructureToken` 기반 `WeakMap` 캐시로 중복 `buildWorkspaceTabSlots` 호출 제거.

### `S4-3` 세로/가로 배타적 Shell 분할 (`SplitShellPane`)
- **진입 트리거**: `Ctrl+Shift+S`(세로 분할) / `Ctrl+Shift+H`(가로 분할) / `Alt+Arrow`(Primary↔Split 포커스 전환)
- **핵심 흐름**: 주 AI 세션 옆/아래에 보조 Shell 터미널을 배타적으로 분할하고 분할 비율을 `localStorage`에 영속화.
- **연관 핵심 파일**: `src/components/terminal/SplitShellPane.tsx`, `src/utils/terminalSplit.ts`
- **성능·UX 불변식**: Split Scrollback `5,000~10,000` 제한, 워크트리 삭제 시 `pruneTabSplits` 자동 정리.

### `S4-4` XTerm 스트리밍 · Reveal Gate · IME · WebGL
- **진입 트리거**: 세션 부착 시 바이너리 `tauri::ipc::Channel` 스트리밍 시작
- **핵심 흐름**: 초기 256KB 버스트 + `Reveal Gate`(120ms rAF 스로틀링 폴백 워치독 포함)로 깜빡임·투명 고착 없는 화면 표시. Windows 한국어 IME는 캡처 단계 `createXtermImeBridge`가 `@xterm/xterm@5.5.0`의 중복 누적 버그를 우회하고 `keydown(229, Enter)` 단발 제출(22ms 관측 창)·비한글 후보 엔터 보호·정상 키다운 중복 방어를 처리하며, Codex 터미널은 단·다줄 자동 Bracketed Paste 및 55ms 제출 간격(`getSubmitGapMs`)으로 `PasteBurst` 오인식을 방지. 채널 소유권 토큰(`register_channel_with_token`/`cleanup_channel_maps_if_token`)으로 재사용 채널 오삭제를 차단하고, 가시성 복귀 시 WebGL 컨텍스트 소실·0×0 캔버스 감지(`recoverXtermSurface`) 및 850ms 무바이트 빈 화면 1회 자동 자가복구(`nudge_terminal_redraw` → `reset_stream`) 수행.
- **연관 핵심 파일**: `src/hooks/useXtermSession.ts`, `src/hooks/useXtermWriteQueue.ts`, `src/utils/xtermImeBridge.ts`, `src/utils/xtermRecovery.ts`, `src/utils/xtermInteraction.ts`, `src/utils/xtermInputQueue.ts`, `src/utils/xtermPaste.ts`, `src/utils/xtermRevealGate.ts`, `src/utils/xtermImeShiftEnter.ts`, `src-tauri/src/commands/attach.rs`, `src-tauri/src/herdr/{client,attach_mgr}.rs`
- **성능·UX 불변식**: O(1) 헤드 커서 dequeue(`writeQueueHeadRef`), `inFlightWritesRef < 2` 백프레셔 게이트(`term.write` 예외 데드락 방어), 프레임당 128KB 청크 캡, 200ms 워치독, 자가복구 주소 캐시 64건 상한.

---

## Phase 5: Zen(놈팽이) 모드 · Time to Chill · Recap

### `S5-1` Zen 상단바 & 탭 전환
- **진입 트리거**: `Ctrl+3` 또는 좌측 레일 Zen 아이콘
- **핵심 흐름**: `Inbox`(결재) / `Dispatch`(출동) 전환, 완료 건수 배지 및 Daily Recap 버튼 제공.
- **연관 핵심 파일**: `src/components/zen/ZenModeView.tsx`
- **성능·UX 불변식**: `worktreeMeta` 불필요 구독 제거, `computedStructureToken` 캐시 활용.

### `S5-2` Zen Inbox Hero Card 결재 (`Z1 · Zen Pebble Slip`)
- **진입 트리거**: Zen `Inbox` 탭 (대기 결재 항목 존재 시)
- **핵심 흐름**: 일반(Quick) 워크트리 중 가장 시급한 세션 1건을 `32px` 조약돌 스쿼클 일체형 티켓(`ZenHeroCard` + `ZenPebbleStampStub`)으로 집중 표시(**Flow 워크트리는 `partitionZenInboxSessions`로 도장 풀에서 100% 제외되어 도장 카드가 절대 뜨지 않으며, 확인 필요 시 Flow 모드만 직접 오픈**). 좌측 상단 `32px` 특대 `#PR` 앵커(Radar 동일 `selectWorktreeMatchedOpenPr`·`selectCanonicalWorktreeAuthoredReview` 해석, 클릭 시 브라우저 오픈, 무PR 시 원형 상태 오르브), `buildZenHeroBriefing` 기반 비중복 타이틀·브리핑, 조건부 실무 칩(`Review MD`·`Diff`·`Request Review`·`AuthorReviewStatusBar`·`MERGED Dismiss`), 소프트 캡슐 `QuickReplyBar`를 제공. 우측 절취선 도장 클릭/0.2초 홀드 또는 `Ctrl+Enter` 시 회전 펀치 → 중앙 빨간 둥근 이중 인장 `✓ CLEARED`/`✓ APPROVED` + 충격파/잉크 스파크 → 절취선 스텁 찢어짐 → 위로 플릭 퇴장 연출과 함께 즉시 결재 영속화. `Ctrl+N`/`Ctrl+Right` 또는 스텁 `Skip` 필로 다음 카드 스킵.
- **연관 핵심 파일**: `src/components/zen/ZenHeroCard.tsx`, `src/components/zen/ZenPebbleStampStub.tsx`, `src/utils/zenHeroBriefing.ts`, `src/utils/zenQueue.ts`, `src/utils/zenSound.ts`
- **성능·UX 불변식**: Zero-Blur·평소 0% CPU(무한 애니메이션 0개), 200ms 홀드 압력 링·펀치 반동은 `ref`+`rAF` 직접 DOM 제어(0-rerender), `ResizeObserver` `contentRect.width < 560` 0-reflow 하단 절취 바 전환, `session.liveDigest !== undefined` 준수, 7개 전 테마 `--stage-solid` 반원 노치 정합.

### `S5-3` Zen Dispatch 1-Screen 스위치보드 (우주 모드 기본 · 포멀 리스트 스위칭 · 고용/PR 배정)
- **진입 트리거**: `Ctrl+Shift+D` 또는 Zen `Dispatch` 탭 (프로젝트 지정 시 해당 프로젝트로 직행). `ZenModeTopBar` 컨텍스트 슬롯에서 **`[우주 | 리스트]`** 1클릭 전환 (`localStorage` 영속화, 기본값 `우주`).
- **핵심 흐름**:
  - **차분한 우주 스위치보드 (`cosmos`, 기본)**: Active 프로젝트 1개 중앙 코어 + 겹침 0% 3중 궤도 + 아래로 볼록(∪) 지평선 하단 다른 프로젝트 아크(미니 `#PR` 직행, 300ms 성간 전환) 및 하단 플로팅 검색 독. 각 행성 카드의 호버 액션 바(`⚡`/`AI 깨우기`/편집/Diff/`정리`)는 카드 상단 바깥쪽 투명 호버 브릿지(`bottom-full pb-1.5`, 상단 경계 `layout.y < 18` 시 하단 자동 플립)에 배치되어 카드 이름을 절대 가리지 않음.
  - **포멀 스위치보드 리스트 (`list`, 선택 — 시안 A-P2)**: 좁은 좌측 폭(터미널 65~78% 확대)에 최적화한 **`ResizeObserver` 3-Tier 컨테이너 반응형**(`compact <480px` / `medium 480~719px` / `wide >=720px`) 및 공유 좌측 프로젝트 컬럼 폭 계산(`computeFormalProjectColWidthPx`: wide `184~228px` / medium `148~180px` / compact `118~140px`)으로 긴 프로젝트명 가독성 확보. 상단 `전체` 통합 탭 + 프로젝트별 탭, 인라인 검색(`[data-jjdr-dispatch-search="true"]`)·필터(`전체`/`PR`/`수정`/`AI대기`/`작업중`), 어두운 리세스 트레이 위 **독립 플로팅 섹션 카드 3종**(**리뷰 대응 필요 → 바로 투입 가능 → 빈 슬롯·정리 대기**, 바깥 시맨틱 아이콘 배지 헤더·`정리 가능 N · 빈 슬롯 M` 요약 힌트·전 섹션 접기/펼치기 및 선택 행 자동 펼침). 각 행은 **2축 컬러 분리 A-P2 3열 구조**로 1열 풀하이트 프로젝트 틴트 존(`프로젝트명 + 세로 PR#`, 단일 프로젝트 스코프 시 컴팩트 유형 슬롯 `#PR`/`ROOT`/`BRANCH`/`MERGED`/`EMPTY` 자동 축소), 2열 `14px Bold` 워크트리명·`ROOT`·중복 제거 서브타이틀(`formatFormalRowSubtitle`), 3열 상태 필·상시 1차 CTA(`⚡`/`▶`/`🗑`)·`바로 투입 가능` 고스트 `지시 ↵` + 호버 플로팅 보조 액션(`편집`/`Diff`/`정리`) 제공. `↑/↓` 커서 이동 + `Enter` 터미널 Attach, 노클릭 `0-9`/`#` PR 다이얼러, `전체`/`프로젝트` 스코프 `연속배정(rapidFire)` 지원.
  - **공통 보존**: 이전에 터미널이 열려 있던 경우(`openZenDispatch` 직전 열림 또는 `jjdr.zen_dispatch_cosmos.v1` `drawerOpen: true`) 우주·리스트 모드 진입 및 상호 전환 시 터미널 열림 상태를 유지(초기 복원 시 포커스 비강탈로 `↑/↓`·`0-9/#` PR 다이얼러·`Esc` 보호, `×`/`Ctrl+\``/`Alt+Esc` 명시적 닫기 시 `drawerOpen: false` 저장), `Esc` 검색 지우기 → 1회 Inbox 복귀, 신규 고용(`ZenHiringStage` → `ZenDispatchSoloReveal` `HIRED!`) 및 0-프로젝트 빈 상태 100% 보존. PR `'코멘트'` 색상은 Reviews/Radar와 동일하게 초록(`--ready-fg`)으로 통일. **Flow Worktree는 우주 행성(`ZenDispatchPlanetNode`)·포멀 행(`ZenDispatchFormalRow`) 양쪽에 O(1) `<FlowStageChip />`를 표시하며, 클릭/`Enter` 선택 시 항상 `Alt+W` Flow Workspace로 진입(`Esc` 시 Dispatch 복귀).**
- **연관 핵심 파일**: `src/components/zen/{ZenModeTopBar,ZenDispatchView,ZenDispatchFormalStage,ZenDispatchFormalHeader,ZenDispatchFormalRow,ZenDispatchCosmosStage,ZenDispatchCosmosCanvas,ZenDispatchCosmosSvgLayer,ZenDispatchPlanetNode,ZenDispatchHorizonDock,ZenDispatchCosmosBars,ZenDispatchSoloReveal}.tsx`, `src/hooks/{useZenDispatchShortcuts,useZenDispatchDrawerSync,useZenDispatchActions,useZenDispatchMonitor,useZenDispatchCelebration,useCosmosStageMotion}.ts`, `src/utils/{zenDispatchFormal,zenDispatchCosmos,zenDispatchCosmosLayout,zenDispatch,zenSound}.ts`
- **성능·UX 불변식**: Zero-Blur 전면 준수, 비활성 스테이지 완전 미마운트(`list` 모드 시 우주 `<canvas>`·60fps rAF 0-CPU/0-DOM), `computeDispatchLanesSig` `WeakMap`·`teamEnabled` 조건부 PR/리뷰 구독, 포멀 `ResizeObserver` `contentRect.width` 이산 티어 갱신(0-reflow)·`scrollIntoView({ behavior: "auto" })`, 우주 행성 호버 0-rerender(`ref`)·Active 14개 상한·`:root[data-jjdr-idle="true"]`/`low_power_animations`/`mainInBackground`/`prefers-reduced-motion` 0-CPU 정지, `localStorage`(`jjdr.zen_dispatch_cosmos.v1`) 영속화.

### `S5-4` All Clear / Time to Chill (Classic & Scenic)
- **진입 트리거**: Zen Inbox 처리 대기 0건 도달
- **핵심 흐름**: 기본(`none`) Backdrop은 외곽 박스·중복 카운터·Dispatch 프로젝트 칩을 제거한 **Quiet Lounge 노-박스 오픈 캔버스**(`Flows` 존재 시 `max-w-[760px]`)로 표시: Zero-Blur 방사형 오라 + 숨쉬는 Zen 링 히어로 + `buildChillQuietSubtitle` 1줄 상태 문구(Flow 액션/진행 수·리뷰 상태 연동, 이중 카운트 방지) 아래 **① `Flows` 최상단**(`ZenChillClassicFlows` + `ZenChillClassicFlowRow`: 생성부터 삭제·종료까지 모든 활성 Flow Worktree를 **전 상태 1-Line 고정**으로 상시 노출, 헤더 `Flows N · [⟳] 작업 중 M`(`· 액션 N` 비표시), **그룹 분할 없는 단일 플랫 헤어라인 리스트(우선순위 정렬 유지 · 기본 8건 상한 · 대기 행 톤 다운 없이 상태 칩 배지로 구분)**, **좌측 단일 상태 점(중복 `projectColor` 점 제거)** + **Worktree 이름(`display_name`/브랜치) 우선 + 남는 공간에 비실행 Goal 일부(`goalPreview`)/작업 중 인라인 `<ZenSessionLiveDigest />` 표시**, **우측 고정 진행 레일(`data-flow-stage-col`, `w-[154px]` 도트+`shortLabel` 배지) + 고정 경과시간(`w-[40px]`)**으로 전 행 세로 정렬 고정, 머지된 `cleanup` 녹색 `cleanup_ready`(`머지됨 · 정리`) 우선 분류, 배지 중복 `actionHint` 생략, `teamEnabled` OFF 시 오탐 `리뷰어 지정` 억제, 인접 `#PR` 중복 표기 제거, 실행 중 빨간 도트 마스킹·단계 수 자동 밀도 조절 `FlowPipelineMiniDots`, **전 6단계+커스텀 실제 AI CLI 작업 중(`isAiRunning === true`)에는 좌측 `var(--run-fg)` 강조 바·은은한 좌측 틴트·고정 레일 배지 내 `.jjdr-run-spinner-xs`+`~중` 라벨·인라인 `<ZenSessionLiveDigest />`+단계별 `workingFallbackText`·`overflow-hidden isolate` 라운드 클리핑 50분 스케일 GPU `scaleX` 진행선 표시**, 리뷰 연결 Flow는 인라인 `@리뷰어` 칩+`ZenOutgoingPrPopover`(`Flow 열기` 버튼) 통합, 클릭 시 무조건 `Alt+W` Flow 진입, 비-Flow 리뷰 0건 시 `+ 요청 · Reviews ›` 헤더 통합) → **② 비-Flow `요청한 리뷰`**(`ZenChillClassicReviews`: Flow가 소유한 PR은 자동 제외해 중복 0% · `· 외 Flow N건` 미세 표시, 단일 시트 내 `확인 · 액션`/`리뷰 받는 중` 2단계 Whisper 구분, 3-신호+무채색 리뷰어 문법, `PrWorkingSpinnerBadge`·`ZenOutgoingPrPopover`) → **③ 비-Flow `Working`**(`ZenChillClassicWorking`: Flow가 소유한 실행 세션은 자동 제외해 중복 0%, Incoming Auto-Review 및 Quick 작업만 표시, 50분 스케일 진행선, 기본 6건 상한) → **④ 하단 중앙 `[Dispatch Ctrl+Shift+D]` · `[Radar]` 2버튼**으로 정돈. Scenic 배경 선택 시 `ZenScenicEmptyHud`는 상단 1줄 캡슐(Flow 액션/수 포함) + 비-Flow 전용 `ZenChillOutgoingStrip`(중앙 수평선 55%~85%+ 개방감 유지) + 하단 **Compact 12-col 통합 글래스 덱**(`ZenChillWorkingBoard` `computeScenicDeckLayout`: `Flows` 1순위 레인 `ZenScenicFlowCard` — **전 상태 1-Line 고정(`@container` + `overflow-hidden isolate`) · 좌측 단일 상태 점 · 우측 고정 진행 레일(작업 중 포함 도트+배지) & 고정 경과시간(`w-[30px]`) · Worktree명 우선+작업 중 인라인 `<ZenSessionLiveDigest />`+하단 2px `scaleX` + 콤팩트 클릭형 `@리뷰어`→Viewport-Safe Portal `ZenOutgoingPrPopover` 클리핑 0%** + 비-Flow Working 나란히 배치) 및 **Ambient `🧭 Flows N · [⟳] M` 최우선 요약 칩 + 확장 트레이**를 제공. `Ctrl+N` 순환으로 Flow 세션/카드에 도달하면 항상 `Alt+W` Flow Workspace로 오픈.
- **연관 핵심 파일**: `src/components/zen/ZenEmptyBriefing.tsx`, `src/components/zen/ZenChillClassicFlows.tsx`, `src/components/zen/ZenChillClassicFlowRow.tsx`, `src/components/zen/ZenScenicFlowCard.tsx`, `src/components/zen/FlowPipelineMiniDots.tsx`, `src/components/zen/ZenChillClassicReviews.tsx`, `src/components/zen/ZenChillClassicReviewRow.tsx`, `src/components/zen/ZenChillClassicWorking.tsx`, `src/components/zen/ZenRunningMissionCard.tsx`, `src/components/zen/ZenOutgoingPrPopover.tsx`, `src/components/zen/ZenChillOutgoingStrip.tsx`, `src/components/shared/{PrWorkingSpinnerBadge,LiveDigestLine}.tsx`, `src/hooks/{useRunningPrWorkers,useZenChillFlows}.ts`, `src/utils/{liveDigest,zenChillFlows,zenChillOverview,zenChillOutgoing,prWorkingStatus,worktreePrBadge,worktreeReviewStatus}.ts`
- **성능·UX 불변식**: 비-Flow 0-cost(`EMPTY_ZEN_CHILL_FLOWS_SUMMARY` 상수·원본 참조 보존), `useZenChillFlows` `WeakMap`+`computedStructureToken` O(1) 시그니처 캐시, 유휴 Flow 행 1분 틱(`reviewMinuteNowMs`) 격리, `WeakMap` 캐시로 변경 없는 미션 카드 참조 보존(`React.memo` 100% 히트), `splitChillOutgoingStages` `useMemo` 격리(1분 경과 틱 재정렬 0회), `liveDigest !== undefined` + `LiveDigestLine` 가로선·크롬 차단/툴 단계 뱃지/6초 Anti-Flicker 홀드 준수, `:root[data-jjdr-idle="true"]`에서 `.zen-chill-breath`/`.zen-chill-orbit-slow` 정지.

### `S5-5` 2D 픽셀/사진 배경 & Chill 사운드
- **진입 트리거**: Scenic 배경 선택(`ZenChillBackdropPicker`) 및 사운드 토글
- **핵심 흐름**: 240×135 픽셀 씬(리조트 해변 등) 또는 사용자 업로드 커스텀 사진(`IndexedDB`) 렌더링 + WebAudio 환경음 재생.
- **연관 핵심 파일**: `src/components/zen/ZenChillBackdropCanvas.tsx`, `src/utils/zenPixelResortCoast.ts`, `src/utils/zenPixelScenes.ts`, `src/utils/zenPhotoStore.ts`, `src/utils/zenChillAudio.ts`
- **성능·UX 불변식**: `{ alpha: false }`, 야자수 5-상태 오프스크린 캔버스 캐시(1 `drawImage`), 모드 전환 시 이전 캔버스 즉시 해제, BG/정지 모션 시 타이머·오디오 중단.

### `S5-6` Daily Work Recap 모달
- **진입 트리거**: Zen 상단 Recap 버튼 클릭
- **핵심 흐름**: 오늘 완료한 작업 이력과 통계를 스냅샷으로 요약 표시.
- **연관 핵심 파일**: `src/components/zen/ZenRecapModal.tsx`, `src/utils/zenRecap.ts`
- **성능·UX 불변식**: `React.lazy` 로드, 모달 오픈 시 `matrixLanes` 1회 스냅샷, 일일 200건 저장 상한.

---

## Phase 6: 팀 자동 PR 리뷰 · Track B · 최상위 알림

### `S6-1` Zen Reviews 대시보드
- **진입 트리거**: `Ctrl+4` / `Ctrl+Shift+R` 또는 좌측 레일 Reviews 아이콘
- **핵심 흐름**: Outgoing(내가 올린 PR) / Incoming(내가 리뷰할 PR) 2-컬럼 대시보드 표시 및 **ETag 유지 수동 `[Sync]`(일반 클릭 HTTP 304 0-할당량 유지 · `Shift+클릭` 시 ETag 우회 강제 동기화 및 폴러 쿨다운 전체 초기화, 30초 자동 새로고침 쿨다운, 0-quota `/rate_limit` REST+GraphQL 통합 잔여량 `<1000` 절약 모드 경고 및 초기화 카운트다운 표시)**. 상단 바에서 **3-Way PC 역할 세그먼트(`[양방향 | 요청 전용 | 수신 전용]`, `TeamReviewRoleControl`)**로 1클릭 전환하며, **`수신 전용`(`track_outgoing_prs=false`)** 시 Outgoing 컬럼·`[+ Request Review]`·내 PR 폴링/Search `author:@me`를 0-cost 격리하고 Incoming 1-컬럼으로 풀확장한다. GitHub 코멘트가 미등록된 리뷰(`gh_missing`)는 `Completed`가 아닌 Active/Failed 영역에 `GH 미등록` 배지·보존된 Worktree·`[터미널 보기]` 버튼과 함께 표시. Incoming `Completed` 섹션은 PR `#번호`/텍스트 다중 토큰 검색, 묶어보기(`시간순`/`PR별`/`등급별`/`작성자별`/`프로젝트별`, PR별 `최신순`/`많이 온 순` 및 `Hot ×3+`·평균 소요시간 표시), 기간(`전체`/`오늘`/`7일`)·속성(`Fallback 동작` 패턴 분석·`재리뷰 2회+`·`로컬 MD만`) 퀵 필터, `[Copy MD]` 마크다운 요약 복사, `[Clear Filtered]`를 지원.
- **연관 핵심 파일**: `src/components/zen/ZenReviewsView.tsx`, `src/components/team/TeamReviewRoleControl.tsx`, `src/components/zen/ZenIncomingReviewsColumn.tsx`, `src/components/zen/ZenIncomingReviewCard.tsx`, `src/components/zen/ZenIncomingCompletedToolbar.tsx`, `src/components/zen/ZenIncomingCompletedGroups.tsx`, `src/utils/{zenReviews,teamReviews,teamSettings,incomingCompletedFilter}.ts`, `src/hooks/useHerdrSync.ts`, `src-tauri/src/team/{poller,poller_authored,poller_discovery,poller_reconcile,rate_limit,github_api,pr_context}.rs`
- **성능·UX 불변식**: `React.lazy` 지연 로드, `Semaphore(3)` API 동시 제한 + 저잔여량 페이싱, 0-quota `/rate_limit` 5분 프로브, 동시 AI 워커 4+ 시 폴링 양보(`>=120s`), PR 개별 변경 감지(`is_outgoing_pr_snapshot_changed`)·미변경 PR 서브 리소스 쓰로틀(FG 3~12분/BG 6~20분)·처리 완료 Incoming PR 0-API 스킵·Primary/Search 403/429 Circuit Breaker, `Completed` 접힘 시 0-cost 스킵.

### `S6-2` Outgoing PR 3순위 그룹핑 & Push 후 자동 재리뷰 · 동일 커밋 중복 요청 방지
- **진입 트리거**: Outgoing 컬럼에서 PR 상태 확인 / `[AI 코멘트 반영]` 다중 리뷰어 선택 / 새 커밋 Push 감지(`useAutoRerequestWatcher`) / `[Re-req]`·`[전원 재요청]` 클릭
- **핵심 흐름**: 머지 전 모든 오픈 PR을 상시 표시하고 **상태 인식 경과 시간(대기는 요청 시각, 완료/코멘트는 응답 시각 + 툴팁에 응답·요청·소요시간 동시 표기)** 및 **1시간 이상 미응답 시 지연 경고(`1시간 이상 응답 지연 중`)**를 일관 노출. 좌측 `My Open PRs` 헤더의 `SlidingPillTabs`로 기본 **`요청한 PR`** 뷰와 **`전체`(Repo별)** 뷰를 1클릭 전환하며, 기본 `요청한 PR` 탭은 `groupOutgoingReviewsByStage`로 **① `리뷰 받는 중`(미응답 `requested` 포함 — 전 표면 최우선) → ② `확인 · 수정 필요`(전 리뷰어 응답 완료 + `changes_requested`/`dismissed`/`commented` 포함) → ③ `승인 완료 · 기타`** 3순위 접이식 시맨틱 존 카드(`space-y-5` 간격·단계별 시맨틱 외곽선/틴트 헤더·아이콘 배지, `jjdr.zen_outgoing_groups_collapsed.v1` 영속화, 접힘 시 0-cost)로 명확히 구분 표시. 새 커밋 Push 후 미요청 상태(`has_unrequested_new_commit`)이면 추가 배너 없이 상단 재요청 버튼만 은은한 `새 커밋 재요청`으로 전환한다. **Outgoing 상태 판정 정확도 보장**: 인라인/GHE `COMMENTED`(`sticky_commented_review`), 현재 `head.sha` `<!-- jjdr:review-sha -->` 코멘트, Push 직후 15s 동기 무태그 댓글을 `Commented`로 유지(짧은 댓글 잡담 필터링 금지)하며, 정식 판정(`APPROVED`/`CHANGES_REQUESTED`)은 15s 푸터 편집 유예·동일 라운드 후속 댓글 시 상태 보존+`updated_ms` 갱신·구 SHA 무태그 이슈 댓글 비덮어쓰기·유계 3회 `fetch_pr_detail` 자가 치유로 보호한다. `전체` 뷰에서는 `authoredReviews`와 `myOpenPrs`를 중복 제거 병합해 Repo별로 묶어 표시하고 6종 Repo 정렬·드래그 순서 변경·접기/펼치기를 지원(`jjdr.outgoing_prs_view.v1` 영속화). 내 PC에서 해당 PR 워크트리가 실행 중이면 `수정 중` 스피너 배지(`PrWorkingSpinnerBadge`)를 표시하며 클릭 1회로 Radar 터미널로 이동. `authored_prs.json` 180초 단조 보호(타 PC 취소 비부활 · 만료 후 구 판정 비부활) 및 동일 커밋 중복 요청 1차 차단 + 15초 TTL `[강제 재요청]`(`__all__` 전용 격리) 지원.
- **연관 핵심 파일**: `src/components/zen/{ZenOutgoingReviewsColumn,ZenOutgoingReviewCard,ZenOutgoingAllPrsPanel,ZenOutgoingRepoGroup,ZenMyOpenPrCard,ZenOutgoingPrPopover}.tsx`, `src/components/shared/PrWorkingSpinnerBadge.tsx`, `src/hooks/{useRunningPrWorkers,useForceRerequestOffers}.ts`, `src/utils/{zenReviews,outgoingOpenPrs,prWorkingStatus,prWorkingStatusCache}.ts`, `src/components/reviewOnly/ReviewOnlyOutgoingPopover.tsx`, `src/components/rail/{CompanionReviewsStrip,CompanionOutgoingReviewRow}.tsx`, `src/hooks/{useAutoRerequestWatcher,useHerdrSync}.ts`, `src-tauri/src/team/{authored_tracker,duplicate_guard,marker,comment_footer,poller,poller_authored,poller_authored_helpers,poller_reconcile,poller_classifier,author_assign,github_api_mutations}.rs`, `src-tauri/src/commands/{team_author,team_author_helpers}.rs`
- **성능·UX 불변식**: 카드별 `cardBusyKey` 격리, 접힌 그룹·접힌 Repo 0-cost, `list_my_open_prs` 폴러 90초 캐시 재사용으로 중복 `gh pr list` 호출 제거, 기본 `요청한 PR` 모드에서 `ZenOutgoingAllPrsPanel` 미마운트(0-cost).

### `S6-3` Incoming 자동 리뷰 오케스트레이션 & Rate Limit 5단계 방어
- **진입 트리거**: GitHub 폴러가 `jjdr` 마커가 포함된 리뷰 요청 감지
- **핵심 흐름**: Rate Limit 차단 시 대기 큐 점유를 멈추고 해제 시 자동 재개하며, 잔여량 `<500` 시 동시 실행 상한을 1개로 자동 축소, 다중 런치 시 6초 스태거링으로 `gh` 버스트를 분산. 로컬 체크아웃 시 공유 폴러 캐시와 로컬 `git diff --stat`으로 `.jjdr-review/pr-<N>-context.md`(48KB 상한, 0 API)를 사전 생성하고 AI 프롬프트에 로컬 git 우선·최종 제출 1회만 `gh` 사용하도록 안내. `detect_quota_exhausted`에서 GitHub REST/GraphQL/`gh` Rate Limit 에러를 제외해 AI LLM 하급 Fallback 오발동을 차단하고, `monitor.rs`에서 `detect_github_rate_limit_in_terminal` 감지 시 리셋 시각을 인지한 자동 재시도(`compute_rate_limit_aware_retry_delay_secs`)로 전환. 베이스라인/완료 검증도 공유 ETag 캐시(`fetch_pr_reviews_with_cache`)를 재사용하며, 완료 시 메타 푸터 첨부·미등록 시 8초 유예 → 1회 넛지 → `Failed(gh_missing)` 워크트리 보존. **GitHub 코멘트 등록이 검증된 완료 대기(`ReadyForAck`: `gh_and_md`/`gh_only`) 잡은 기본(`on_ack`) 설정에서 10분 경과 시 자동 확인(Ack) 및 리포트 아카이브·AI 세션 종료·임시 Worktree 삭제를 수행하며(터미널 열람·후속 `working` 중에는 10분 자동 유예, `manual` 옵션 선택 시 수동 유지), 카드에 `약 N분 후 자동 확인` 카운트다운 칩을 표시.**
- **연관 핵심 파일**: `src-tauri/src/git/{inspect,pr_worktree,worktree}.rs`, `src-tauri/src/team/{auto_ack,orchestrator,launcher,pr_context,retry,stuck_guard,monitor,lifecycle,recovery,github_api,poller_cache,rate_limit,reject,report_archive,completion,comment_footer,jobs}.rs`, `src/components/zen/{ZenIncomingReviewCard,ZenOutgoingReviewCard,settings/ZenReviewDiagnosticsPanel}.tsx`
- **성능·UX 불변식**: `idle_with_report`·API 일시 오류·런치 재시도 지수 백오프 및 10분 자동 확인(유휴 0% CPU 이벤트 루프, 비블로킹 `AtomicBool` 가드, 조건부 60초 틱 전달), `Semaphore(3)` + 30s HTTP 타임아웃, `?since=` 1회 요청, 보조 맵 128건 상한, `tokio::fs::metadata` 비동기화, Acked 100 / Failed 50 상한(`worktree_path`/`cleanup_worktree_path` 보유 잡 축출 보호).

### `S6-4` 수동 PR 리뷰 요청 & Track B 감지 바
- **진입 트리거**: `[수동 리뷰 요청]` 버튼(`ManualPrReviewModal`) 또는 내 PR Push 감지 시 하단 `PrReviewPromptBar`
- **핵심 흐름**: `ManualPrReviewModal`은 내 오픈 PR 목록에서 GitHub PR 생성 기본/CODEOWNERS 리뷰어(`already_requested_reviewers`)를 무시하고 실제 jjdr에서 요청 중인 리뷰어(`authoredReviews` `status === "requested"`)만 영문 `Requested:`로 표시해 리뷰어 피커 모달로 연결한다. Track B 3단계 검증 게이트 통과 시 1회성 리뷰 요청 바 노출(`prompted_pr_keys.json` 최대 500건 영속화로 중복 방지). **`PrReviewPromptBar`는 별도 조작이 없으면 단일 `setTimeout`(`PR_REVIEW_PROMPT_AUTO_DISMISS_MS = 10분`, 0% CPU) 경과 후 자동 닫힘과 동시에 `dismissPrReviewPrompt`를 영속 기록해 동일 커밋 재표시를 방지한다.**
- **연관 핵심 파일**: `src/components/team/PrReviewPromptBar.tsx`, `src/components/team/ManualPrReviewModal.tsx`, `src/hooks/useTrackBPrDetector.ts`, `src-tauri/src/team/author.rs`
- **성능·UX 불변식**: `PromptedPrStore::persist`는 `spawn_blocking` 원자적 쓰기.

### `S6-5` 리뷰어 선택 & 3-Tier 모델 피커 모달
- **진입 트리거**: PR 리뷰 요청 또는 리뷰어 교체 클릭
- **핵심 흐름**: 팀원 목록 조회(본인·PR 작성자·봇 제외) 및 리뷰어별 모델 등급(고급/중급/하급) 지정 후 `jjdr` 마커 v2로 요청 전송. 상단 `★ 즐겨찾기` 오른쪽에 등록된 즐겨찾기 인물이 칩으로 상시 노출되며(`[편집]` 미니 토글로 즉시 해제 가능), GitHub PR 생성 시 CODEOWNERS/기본 지정(`already_requested_reviewers`)으로 자동 배정된 리뷰어는 혼동 방지를 위해 요청 배지를 표시하지 않고 **실제 jjdr에서 요청 중인 리뷰어(`authoredReviews` `status === "requested"`)만 즐겨찾기 칩과 전체 목록 행 모두에 영문 `Requested` 배지로 표시**(클릭 재선택해 모델 등급 변경·재요청 지원)한다. 즐겨찾기가 1명 이상인 레포에서는 평소 전체 리뷰어 목록(`ReviewerCandidateList`)을 기본 접힘(0-DOM)으로 숨기고 하단 `[전체 리뷰어 보기 · 즐겨찾기 추가]` 클릭 또는 검색어 입력 시 자동 펼침한다(0명인 레포는 자동 펼침 및 첫 별표 등록 세션 유지). 현재 PR 커밋에 이미 리뷰를 완료한 리뷰어는 `"현재 커밋 완료"`/`"완료"` 배지로 표시되며, 동일 커밋·동일 등급 중복 요청 시 자동 스킵 안내 토스트를 노출하고 모달을 유지(새 커밋 push 또는 모델 등급 변경 시 정상 전송).
- **연관 핵심 파일**: `src/components/team/{ReviewerPickerModal,FavoriteReviewersStrip,ReviewerCandidateList,ReviewerCandidateRow}.tsx`, `src/utils/reviewerPicker.ts`, `src-tauri/src/team/{reviewers,duplicate_guard}.rs`
- **성능·UX 불변식**: `React.lazy` 로드, 즐겨찾기 집중 모드 접힘 시 전체 리뷰어 DOM 미마운트(0-cost) 및 `listRepoReviewers` Lazy Fetch(0-API, 펼침/검색 시 최초 1회 조회 + `repoFetchGenRef` 세대 가드).

### `S6-6` 풀-폭 팀 리뷰 세부 설정 워크스페이스 & 진단 로그
- **진입 트리거**: `ZenReviewsView` 내 `[세부 설정]` 클릭 (`Diagnostics` 탭 포함) / 설정 모달·Review-Only `[Test GitHub Auth]`
- **핵심 흐름**: 프롬프트 템플릿, 3-Tier 모델 매핑, **동시 실행 상한(PC 전체 `1~6` · 프로젝트당 `1~6`, 기본 `3/3`)**, 임시 Worktree 정리 시점(`on_ack` 10분 후 자동 확인·삭제 / `immediate` 완료 즉시 삭제 / `manual` 수동 유지), 감시 레포(`extra_watched_repos` 최대 32개), **대형 레포·서브트리 Sparse Checkout(거대 미변경 폴더 2,500+ 자동 제외 토글 + 수동 제외 경로 입력, 임시 리뷰 워크트리만 격리 적용)** 편집 및 저장. `Escape`로 대시보드 복귀. **`Diagnostics` 탭은 상단에 실시간 연결 상태·GitHub ID(수동/자동)·대표/다중 감시 호스트·Rate Limit 요약 카드와 과거 실패 이력 구분 배너, 이벤트별 한국어 원인/조치 가이드, 원클릭 `[Copy Diagnostics]` 클립보드 복사를 제공하며, `[Test GitHub Auth]` 프리플라이트 박스는 2개 이상 로그인된 `gh` 호스트를 칩으로 노출해 원클릭 대표 Host 지정을 지원한다.**
- **연관 핵심 파일**: `src/components/zen/settings/{ZenReviewSettingsWorkspace,ZenReviewDiagnosticsPanel,ReviewDiagnosticsLiveSummary}.tsx`, `src/components/team/GithubPreflightResultBox.tsx`, `src/utils/reviewDiagnosticsHint.ts`, `src-tauri/src/store/team_settings.rs`, `src-tauri/src/team/{identity,identity_probe,preflight}.rs`
- **성능·UX 불변식**: 설정 변경 시에만 저장 활성화, `ReviewDiagnosticsLiveSummary`는 `useShallow` 원시 `watchedReposSig` 구독으로 60초 폴링 무변경 리렌더 0회, `ZenReviewDiagnosticsPanel`은 탭 마운트 시에만 진단 IPC 조회, `authenticated_hosts`는 `hosts.yml` 0ms 직독.

### `S6-7` 최상위 리뷰 코멘트 / 1시간 타임아웃 알림 모달
- **진입 트리거**: `useReviewCommentNotifier` / `useAutoReviewTimeoutNotifier` 이벤트 감지
- **핵심 흐름**: 현재 뷰와 무관하게 최상위(`z-[100]` / `z-[105]`) 팝업 표시. 신규 코멘트/판정 감지 시 숨김(`×`) 처리된 Outgoing PR 카드도 `undismissAuthoredReviewByPr`로 목록에 자동 복귀한다. **`수신 전용`(`track_outgoing_prs=false`) 역할에서는 `useReviewCommentNotifier`가 0-cost로 스킵되고 대기 중인 코멘트 팝업을 즉시 비우며, `양방향`/`요청 전용` 복귀 시 첫 유효 폴링 스냅샷을 조용히 재베이스라인해 과거 코멘트 중복 팝업을 차단한다.** `[AI에게 수정 지시 전달]`은 어느 화면에서나 `GlobalQuickDispatchPopover`(전체 리뷰어 다중 자동 재리뷰 체크박스 포함, 터미널 미오픈)로 통일 실행. 1시간 타임아웃 알림은 GitHub 코멘트가 실제로 등록되지 않은 진행 중 리뷰에만 발생하며, 미등록 종료 시 `gh_missing` 상태로 보존되어 알림·카드에서 보존된 터미널을 바로 열어 확인할 수 있음.
- **연관 핵심 파일**: `src/components/team/ReviewCommentAlertModal.tsx`, `src/components/team/AutoReviewTimeoutAlertModal.tsx`, `src/App.tsx` (`AppAlerts`)
- **성능·UX 불변식**: 알림 0건 시 `AppAlerts` 조건부 언마운트(훅 0개).

---

## Phase 7: 팔레트 · 검색 · 내장 뷰어 · 관리 모달 · Settings

### `S7-1` Command Palette
- **진입 트리거**: `Ctrl+K`
- **핵심 흐름**: 모든 주요 액션(뷰 전환, 프로젝트 추가, 설정, 터미널 제어 등)을 퍼지 검색으로 즉시 실행.
- **연관 핵심 파일**: `src/components/modals/CommandPalette.tsx`
- **성능·UX 불변식**: 닫힘 시 언마운트.

### `S7-2` Quick File Search (`Ctrl+P`)
- **진입 트리거**: `Ctrl+P`
- **핵심 흐름**: 포커스된 프로젝트/워크트리의 Rust `FileIndexStore`에서 Fuzzy/Glob/Regex 파일 검색 → 선택 시 Code/Markdown 뷰어 오픈.
- **연관 핵심 파일**: `src/components/modals/QuickFileModal.tsx`, `src/hooks/useFileIndexWarmup.ts`, `src-tauri/src/store/file_index.rs`
- **성능·UX 불변식**: `React.lazy`, `FileIndexStore` `AtomicU64` + 공유 `read()` 락, `QuickFileModal` 원시 `useEffect` 의존성.

### `S7-3` Workspace 전체 텍스트/정규식 검색 (`Ctrl+Shift+F`)
- **진입 트리거**: `Ctrl+Shift+F`
- **핵심 흐름**: Rust 비동기 `git grep --threads=4 --column`(`-c grep.heading=false -c grep.break=false` + 비-ASCII/PCRE 폴백, 단조 세대 가드, `kill_on_drop`)으로 초고속 검색 후 확정 높이(`h-[min(76vh,680px)]`) `@tanstack/react-virtual` 가상 리스트 + 매치 키워드 하이라이트 표시 → 클릭 시 해당 파일·줄로 Code Viewer 점프.
- **연관 핵심 파일**: `src/components/modals/WorkspaceSearchModal.tsx`, `src/components/modals/workspaceSearch/WorkspaceSearchRow.tsx`, `src/utils/workspaceSearch.ts`, `src-tauri/src/commands/workspace_search.rs`
- **성능·UX 불변식**: `React.lazy`, `z-[60]`, 가상 스크롤로 수천 건 결과도 60fps 유지, 0px 뷰포트 붕괴 차단.

### `S7-4` Code Viewer & AST 심볼 점프
- **진입 트리거**: Quick File / Workspace Search / Diff에서 코드 파일 선택
- **핵심 흐름**: 구문 강조 코드 뷰어 + `Ctrl+Click` `tree-sitter` AST 심볼 정의 점프 + 탐색 히스토리 뒤로/앞으로 + 문서 내 검색(`Ctrl+F`) + 모달 헤더 **`[우측 터미널]`(`Alt+W` 전환 버튼, `review_only` 숨김 · 열린 문서 워크트리 터미널 우선 연결)**.
- **연관 핵심 파일**: `src/components/modals/CodeViewerModal.tsx`, `src/components/modals/codeViewer/CodeViewerBody.tsx`, `src/utils/codeHighlighter.ts`, `src-tauri/src/symbols/{store,indexer,ranking}.rs`
- **성능·UX 불변식**: `React.lazy`, LRU 2,000줄 하이라이트 캐시, `charCodeAt` 토크나이저, Rust `SymbolIndexStore` `AtomicU64` 공유 `read()` 락 + `tokio::fs::metadata` + dirty 500파일 상한 + RAM 최대 2프로젝트 LRU.

### `S7-5` Markdown Viewer · 내부 링크 탐색 & Mermaid 다이어그램
- **진입 트리거**: `.md` 파일 선택 또는 Markdown 본문 내 상대/로컬 파일 링크 클릭
- **핵심 흐름**: GFM 마크다운 + KaTeX 수식 + 로컬 상대 이미지 안전 Data URL(8MB 제한) + Mermaid 다이어그램 렌더링/라이트박스 줌 + 문서 내 검색(`Ctrl+F`) + 모달 헤더 **`[우측 터미널]`(`Alt+W` 좌문서|우터미널 즉시 전환 버튼, `review_only` 숨김 · 열린 문서 워크트리 터미널 우선 연결)**. 모든 `a[href]` 클릭(`onClick`/`onAuxClick`)에서 WebView2 최상위 페이지 이동을 무조건 차단하고, 상대/루트상대/`file://` `.md` 링크는 뷰어 내에서 즉시 전환(`#heading` 스크롤 및 최대 40건 `←/→` · `Alt+←/→` 탐색 히스토리 지원), 비-마크다운 코드 링크는 `CodeViewerModal`(`#L줄번호` 포함)로 열리며 위험 스킴이나 미존재 파일은 현재 문서를 유지한 채 경고 토스트 표시.
- **연관 핵심 파일**: `src/components/modals/MarkdownViewerModal.tsx`, `src/hooks/useMarkdownViewerNav.ts`, `src/utils/markdownLinkResolver.ts`, `src/components/modals/markdownViewer/MermaidBlock.tsx`, `src/utils/markdownFind.ts`
- **성능·UX 불변식**: `React.lazy`, `>=32KB` 대용량 문서 Web Worker 오프로드(`markdownWorkerClient.ts`, 60초 유휴 자동 종료) + 메인 스레드 `DOMPurify`, 히스토리 40건 상한, Mermaid/로컬 이미지 `IntersectionObserver` 지연 로드(동시 4건 상한), Mermaid SVG 캐시 32건/4MB 상한, `TreeWalker` `FILTER_REJECT` 서브트리 스킵 + O(1) 활성 마크 토글.

### `S7-6` Diff · Project · Worktree · Session · Shell 관리 모달군
- **진입 트리거**: 컨텍스트 메뉴 / 버튼 / 단축키
- **핵심 흐름**: `DiffPreviewModal`, `ProjectModal`(고급 섹션 내 프로젝트별 Worktree 생성 위치 3-Way `전역 따름`/`원본 레포 옆 유지`/`전용 경로 지정`, 원본 레포 HDD/SSD 뱃지, 및 `Plan`/`Self-Review`/`Code Review 지적사항 수정 스킬`(`flow_stage_skills.code_review` 양방향 동기화·리뷰 수행 스킬 오설정 비차단 경고) 포함), `CreateWorktreeModal`(하단 최종 생성 경로·드라이브 뱃지·O(1) 여유 공간 1줄 미리보기·`<3 GiB` 확인 가드·120초 생성/보조/런치 타임아웃·`RadarCreatingWorktreeRow` 30초 경과 안내 힌트), `EditWorktreeModal`, `LaunchSessionModal`, `TeardownModal`, `StandaloneShellFavoriteModal`을 통한 CRUD 및 세션 기동.
- **연관 핵심 파일**: `src/components/modals/{DiffPreview,Project,CreateWorktree,EditWorktree,LaunchSession,Teardown,StandaloneShellFavorite}Modal.tsx`, `src/components/modals/ProjectWorktreeRootField.tsx`, `src/components/board/RadarCreatingWorktreeRow.tsx`, `src-tauri/src/commands/storage.rs`, `src-tauri/src/git/{process_tree,worktree}.rs`
- **성능·UX 불변식**: 비빈도 모달 `React.lazy`, `LaunchSessionModal` 원시 `liveShellCount` 셀렉터, O(1) `GetDiskFreeSpaceExW` 용량 조회(재귀 폴더 순회 0), `RadarCreatingWorktreeRow` 기존 1초 타이머 재사용(추가 타이머 0).

### `S7-7` 3-그룹 8-탭 Settings 모달 (사이드바 검색 · 미저장 도트 · 온디맨드 탭)
- **진입 트리거**: 좌측 레일/상단바 설정 아이콘, 또는 딥링크(`QuickFileModal`/`ShortcutGuideModal` → `performance#settings-symbol-index`, `AttachedTerminalDrawer` → `ai#settings-prompt-presets`, `ZenReviewsView` → `team`)
- **핵심 흐름**: 좌측 사이드바 실시간 한/영 설정 검색(클릭 시 해당 탭 이동 + 앵커 스크롤 + 1.4s Zero-Blur 외곽선 강조, `Esc` 시 검색어 우선 초기화)과 미저장 변경 탭 앰버 도트/하단 배지를 제공하며 3개 대분류 8개 탭으로 분산: ① **Appearance**(7-Theme, Radar 트리 너비, ROOT 카드 방식, Merge Overlap 뱃지), ② **General & HUD**(Full/Review-Only 앱 모드, 백그라운드 HUD, Stuck/OS 알림), ③ **AI & Terminal**(원클릭 프롬프트 프리셋, 자동승인 범위, Codex YOLO `bypass` Inline vs `workspace_write` 회사 정책 호환, Daybreak 자동 계속), ④ **CLI Bridges**(Gemini 3-Event 훅·Screen Fallback·진단), ⑤ **Team Reviews**(GitHub/GHE 연결·ETag 폴링·3-Way PC 역할·Zen Reviews 브릿지), ⑥ **Worktree Storage**(Dev Drive ReFS/SSD 루트 검증·O(1) 용량 바·자동 리뷰 연동·HDD 저부하 Git 직렬화·`.jjdr-trash-*` 정리·Dev Drive 팁), ⑦ **Performance & Index**(Scrollback/Attach History·BG 절전·Low-Power UI·성능 프로파일러 HUD·AST 심볼 인덱싱), ⑧ **System & Updates**(Stable/Beta 업데이트·정식 복귀·전체 AI·Shell 세션 일괄 정리).
- **연관 핵심 파일**: `src/components/modals/SettingsModal.tsx`, `src/components/modals/settings/{settingsCatalog,SettingsSidebar,AppearanceSettingsTab,GeneralSettingsTab,BgOverlaySettingsSection,PromptPresetsSettingsSection,AiAutomationSettingsTab,CliBridgesSettingsTab,WorktreeStorageSettingsTab,WorktreeStorageSettingsSection,PerformanceIndexSettingsTab,PerformanceSettingsSection,SymbolIndexSettingsSection,SystemUpdatesSettingsTab,SessionMaintenanceSection}.tsx`, `src/components/shared/PerfProfilerHud.tsx`, `src-tauri/src/git/{storage_probe,worktree_paths}.rs`
- **성능·UX 불변식**: `React.lazy`, 활성 탭만 온디맨드 마운트(미진입 탭의 저장소/심볼/브릿지 IPC 0회), 탭 전환 시 `scrollTop` 자동 초기화, 원시 `teamState` 구독, FE↔BE 성능 상수 1:1 일치, Zero-Blur.

---

## Phase 8: Companion Rail 모핑 & 30초 드로어 유예

### `S8-1` Full ↔ Companion 창 모핑 & 30초 드로어 유예
- **진입 트리거**: `Ctrl+Shift+M` 또는 상단바 Companion 토글
- **핵심 흐름**: `window_toggle_companion_size`가 `window_mode_lock` + 단일 `SetWindowPos`로 좁은 사이드 레일 창으로 원자적 전환. 전환 시 열려 있던 `AttachedTerminalDrawer`는 30초간 CSS-hidden 유지(빠른 복귀 0ms) 후 언마운트(RAM 100% 회수).
- **연관 핵심 파일**: `src/hooks/useCompanionWindowMode.ts`, `src/App.tsx`, `src/utils/companionLayout.ts`, `src-tauri/src/commands/system.rs`
- **성능·UX 불변식**: `CompanionRailView` `React.lazy`, 멀티모니터 경계 안전 클램핑.

### `S8-2` Companion NOW / ACTIVE / REVIEWS / Quick Dispatch
- **진입 트리거**: Companion 모드 활성 시
- **핵심 흐름**: 최우선 처리 카드(`NOW`, `acknowledgeReadySession` 통합 완료 확인), 실행 중 미니 리스트(`ACTIVE`), 2줄 컴팩트 신호등 리뷰 카드(`REVIEWS`: `#PR` + 로컬 수정 중 워크트리 스피너 `수정중` 배지 1클릭 Full 확장·터미널 열기 + `waiting` 최우선·`dismissed` `"해제됨"` 상태 요약 + 상태 인식 활동 경과 `10m` + 1클릭 `[AI반영]` + 아래줄 `@리뷰어` 칩), 빠른 출동 바 제공. 진행 중 AI가 0개이고 팀 모드 활성 시 `ACTIVE`를 1줄 초슬림 상태바로 축소하고 `REVIEWS`를 위로 확장(잘림 해제·브랜치명·원클릭 재요청·받은 리뷰 2줄 카드 및 `ready_for_ack` 원클릭 `[확인]`). `Ctrl+N`이나 뷰 단축키 시 Full 모드로 자동 확장.
- **연관 핵심 파일**: `src/components/rail/{CompanionRailView,CompanionNowCard,CompanionActiveList,CompanionReviewsStrip,CompanionOutgoingReviewRow,CompanionQuickDispatchBar}.tsx`, `src/components/shared/PrWorkingSpinnerBadge.tsx`, `src/hooks/useRunningPrWorkers.ts`, `src/utils/prWorkingStatus.ts`
- **성능·UX 불변식**: `liveDigest !== undefined` 가드, 리스트 행 `React.memo`, BG 절전 60초 상대시간 틱(`useRelativeTimeTick`).

---

## Phase 9: 백그라운드/모니터 OFF 절전 · Living Pill · 감시 훅

### `S9-1` 백그라운드 · 모니터 OFF · 5분 AFK 절전 및 잠금/복귀 회복
- **진입 트리거**: 창 숨김/최소화, Win32 `GUID_CONSOLE_DISPLAY_STATE`(모니터 OFF/ON), `WTS_SESSION_LOCK`/`UNLOCK`, `PBT_APMRESUMEAUTOMATIC`/`PBT_APMRESUMESUSPEND`, 5분 무입력 AFK
- **핵심 흐름**: `:root[data-jjdr-idle="true"]` 적용(CSS 무한 애니메이션 정지), 백엔드 폴링 `8s → 30s`, XTerm `cursorBlink` 정지 및 300ms 저빈도 플러시, Chill 오디오/캔버스 일시정지. 잠금 해제·모니터 ON·절전 복귀 시 5초 쿨다운 가드로 `team_poller.notify_system_resumed()` 즉시 폴링 및 백오프 대기 중 자동 리뷰 3초 후 재시도 앞당김 + 진단 로그(`System`) 기록. 복귀 시 3초 쿨다운으로 스파이크 방지.
- **연관 핵심 파일**: `src/App.tsx` (`AppSyncControllers`), `src/hooks/useXtermSession.ts`, `src-tauri/src/commands/window_bounds.rs`, `src-tauri/src/team/{poller,retry}.rs`
- **성능·UX 불변식**: AFK 리스너 5초 스로틀, 절전 중 CPU 사용률 최소화.

### `S9-2` Living Pill 항상 위 오버레이 (`?overlay=1`)
- **진입 트리거**: 메인 창이 가려지거나 최소화된 상태에서 긴급/완료 이벤트 발생 (`useLivingPillSync`)
- **핵심 흐름**: 투명 항상 위 보조 WebView2(`bg-overlay`)가 우하단 등에 `pill` 형태로 등장, 클릭 시 메인 창 포커스 또는 직접 답장(`overlay_quick_reply`). 숨김 후 5분 유휴 시 보조 WebView2 자동 파괴(`schedule_overlay_idle_destroy`).
- **연관 핵심 파일**: `src/components/overlay/BgOverlayToast.tsx`, `src/hooks/useLivingPillSync.ts`, `src/utils/bgOverlay.ts`, `src-tauri/src/commands/overlay.rs`
- **성능·UX 불변식**: `bg_overlay_op_lock` 직렬화, `is_display_off_or_locked()` 모니터 OFF/잠금 차단 가드, `main.tsx` `React.lazy("./App")` 오버레이 번들 격리, rect 교차 선검사 + 500ms TTL 가시성 캐시, Zero-Blur.

### `S9-3` 백그라운드 감시 훅 5종 (`AppSyncControllers`)
- **진입 트리거**: 앱 실행 중 상시 백그라운드 동작
- **핵심 흐름**: `useHerdrSync`(실시간 이벤트 배치 + Slow PC 적응형 45s/90s/120s Worktree 폴링 및 스캔 시간 비례 Post-Scan 쿨다운), `useDashboardWorkerSync`(Web Worker `compute_delta` / `patch_previews` / 30초 `tick_elapsed` + in-flight 백프레셔·5초 워치독 병합), `useFileIndexWarmup`(포커스 1200ms 디바운스 워밍), `useTrackBPrDetector`, `useAutoRerequestWatcher` + 알림 훅 2종이 `App` 리렌더 없이 동작.
- **연관 핵심 파일**: `src/App.tsx`, `src/utils/worktreeRefreshScheduler.ts`, `src/hooks/{useHerdrSync,useDashboardWorkerSync,useFileIndexWarmup,useTrackBPrDetector,useAutoRerequestWatcher,useReviewCommentNotifier,useAutoReviewTimeoutNotifier}.ts`
- **성능·UX 불변식**: 모두 명령형 `useAppStore.subscribe` 사용(비활성 기능 0-cost 스킵), `AppSyncControllers` 리렌더 0회.

### `S9-4` 리뷰 전용 Partial 모드 · Zero-Project 자동 리뷰 · Dock-Aware 터미널 인스펙터
- **진입 트리거**: Settings `General & HUD → 앱 동작 모드`에서 `Review-Only Mode` 전환 및 영속 재실행 (`app_mode: "review_only"`), 또는 리뷰 전용 `⚙ → 모드·외관`에서 `Full Mode` 복귀
- **핵심 흐름**:
  - **Partial 전용 창 & 단일 축 대시보드**: Radar/Queue/Zen/Companion/Living Pill을 완전히 비마운트하고 `460×760`(폭 `380~700px` 제약, 최대화 버튼 제거, 항상 위 Pin 지원) 컴팩트 창으로 전환. 상단바(**3-Way 역할 드롭다운 필 `양방향/요청 전용/수신 전용`**, `Auto-Approve`, `[+ 요청]`(`수신 전용` 시 숨김), ETag 유지 `Sync`(`Ctrl+R` ETag 304 · `Shift+클릭`/`Ctrl+Shift+R` ETag 우회 강제 동기화) + API 잔여량 `<1000` 경고, `Pin`, `⚙`) + 상태 히어로(**`수신 전용` 시 Outgoing 섹션 미마운트·무인 자동리뷰 상태 1줄 요약 스트립 `수신 전용 · 자동승인 ON/OFF · 완료 10분 자동정리` 표시**, 그 외 3-Way 필터 칩) + 내가 요청한 Outgoing PR(1시간+ 미응답 경고, 중복 요청 가드 안내, 클립보드 코멘트 프롬프트 복사 지원) + 내 `jjdr`에서 돌고 있는 활성 Incoming 자동 리뷰(행별 Live Digest, 인라인 승인, `[터미널]`) + 기본 접힘 Completed 이력을 한 화면에 표시. `⚙ → 연결·레포`에서 PC 리뷰 역할 3-카드 선택, `30~600초` 폴링 주기 및 1클릭 프리셋(`60s/90s 권장/120s 5인+/180s 절약`), `⚙ → AI 모델`에서 동시 워커 상한(글로벌 `1~6` · 레포별 `1~6`)을 즉시 선택 가능.
  - **Zero-Project 자동 리뷰**: 로컬 루트 프로젝트 0개 상태에서도 GitHub/GHE Search 자동 발견(**역할별 방향 선택 쿼리 — `수신 전용`은 `review-requested:@me`만, `요청 전용`은 `author:@me`만 호출해 Search API 50% 절감**, Rate-Limit 단락·실패 시에도 쿨다운 갱신·FG 3~10분/BG 20분+ETag) 및 명시적 `watched_repo_urls`(`owner/repo`), `ManualPrReviewModal` `"__remote__"` 내 오픈 PR 목록/URL 직접 입력으로 리뷰 요청·수신 가능. 수신 시 로컬 프로젝트가 우선이며, 미매칭 시 `%APPDATA%/jjdr/review_repos` 관리형 Shallow Bare Clone 캐시(`"shallow_clone"` 기본, 환경변수 `GIT_CONFIG_COUNT=1` 임시 인증 헤더) 또는 `"gh_only"` 모드로 즉시 AI 리뷰 실행. 고아 `review_worktrees/` 폴더는 부팅 및 10분 주기 청소 워커(`min_age_secs=120`)로 자동 회수.
  - **Dock-Aware 터미널 인스펙터**: 자동 리뷰 카드에서 `[터미널]` 클릭 시 창이 모니터 여유 방향으로 `+580px` 임시 확장되어 `React.lazy` `<ReviewTerminalInspector />`(`xterm.js` + `[✓ 승인]`/`[💬 코멘트 넛지]`/`[Ctrl+C]`/`[↻]`/`[↗ Popout]`/`[📁 폴더]` + 1줄 Quick Reply)를 표시하고, 닫기(`Esc`/`×`) 시 원래 Partial 경계로 깔끔히 스냅 복귀(30초 CSS-hidden 유예로 재오픈 0ms).
- **연관 핵심 파일**: `src/components/reviewOnly/*.tsx`, `src/store/reviewOnlyUiStore.ts`, `src/services/tauriReviewOnlyBridge.ts`, `src/utils/{reviewOnlyLayout,commentFixCopy}.ts`, `src/components/modals/settings/AppModeSettingsSection.tsx`, `src-tauri/src/commands/review_window.rs`, `src-tauri/src/git/repoless_worktree.rs`, `src-tauri/src/team/poller_discovery.rs`
- **성능·UX 불변식**: Zero-Blur 전면 준수(`performanceContracts.test.ts` `strictDirs` 강제), `ReviewOnlyIncomingRow` 행별 O(1) 터미널/프리뷰 구독, Completed 접힘 시 0-cost, Full 모드 파일인덱스/TrackB/Companion/LivingPill 훅 비활성 격리.

---

## Deprecated Scenarios (폐기된 시나리오 이력)

> 삭제된 시나리오의 ID는 절대 재사용하지 않고 아래 표로 이관하여 과거 테스트 결과·커밋 이력과의 참조 무결성을 유지합니다.

| 폐기 ID | 기존 시나리오명 | 폐기일 | 사유 / 대체 ID |
| :---: | :--- | :---: | :--- |
| *(현재 없음)* | — | — | — |


---

### 추가 시나리오 (`S7-8` ~ `S7-11`: 코드·심볼 검색 및 분석 고도화 v2.0)
- **`S7-8` 옴니 Quick Open (`Ctrl+P` / `Ctrl+T`)**: `Ctrl+T` 또는 `Ctrl+P` `#심볼` 입력으로 C#/C++/TS/Rust/Python 워크스페이스 전체 심볼 퍼지 검색(`Scope::Name`, 종류 필터), `file:line:col` / `:line` 이동, 빈 입력 시 Dirty + MRU 최근 파일 상단 표시.
- **`S7-9` Workspace Search 2.0 (`Ctrl+Shift+F` & `F4`/`Shift+F4`)**: `rg` 자동 감지 + 4스레드 병렬 폴백, Include/Exclude Glob·`Git Diff만`·`코드만` 필터, 파일별 접이식 그룹 가상 트리, 우측 ±8줄 컨텍스트 프리뷰, 닫힌 뒤 `F4`/`Shift+F4` 연속 순회.
- **`S7-10` 온디맨드 정밀 심볼 분석 (`Shift+F12` / `Alt+F12` / `Ctrl+F12` / `Ctrl+Hover`)**: 로컬 변수 타입 추론(`player.TakeDamage()` → `Player`), AST 검증 참조 찾기(주석/문자열 제외 + 역할 분류), Call Hierarchy(Incoming/Outgoing), 구현체 점프, `Ctrl+Hover` 시그니처/Doc 주석 프리뷰, 다국어 Import/Include 점프.
- **`S7-11` CodeViewer 경량 IDE & 단축키 가이드 (`Alt+D` / `Alt+O` / `Ctrl+G` / `Ctrl+/`)**: 멀티 탭(최대 12탭 LRU), `Alt+D` 좌측 도킹(우측 AI 터미널 나란히 동시 조작), Breadcrumbs & 아웃라인 사이드바, `Ctrl+F`(`Aa`/`ab`/`.*` + 뷰포트 단어 하이라이트), Git Diff 거터, `[AI 전송]` 컨텍스트 주입, `Ctrl+/`·5곳 `?` 진입점 `ShortcutGuideModal`.
- **`S7-12` `Alt+W` 일반 좌문서|우터미널 · `Alt+Shift+W` Flow 스플릿 분리 · 키보드 탐색 · 단계별 `Esc` · 뷰 전환 자동 해제**: **`Alt+W`는 Flow Worktree에서도 항상 일반 `'좌문서 | 우터미널 워크스페이스'`(Dirty / 최근 열어본 파일 리스트) 홈으로 진입하며(Flow 화면에서 `Alt+W`를 누르면 일반 좌문서로 즉시 인플레이스 전환, `useFlowSync` 비납치)**, `Ctrl+P` 등으로 모달 문서를 열람 중에도 헤더의 **`[우측 터미널]` 버튼**으로 현재 문서를 좌측에 유지한 채 해당 워크트리의 live 터미널을 우측에 즉시 부착할 수 있다. Flow 단계·결재 화면은 **`Alt+Shift+W`**(XTerm 포커스 중 포함) 또는 상단 `[Flow 문서·결재로 전환]` 버튼으로 토글한다. `↑`/`↓` + `Enter`, 클릭, `Ctrl+P`, `Ctrl+Shift+F`(`recordRecentFile` 자동 기록)로 문서를 열 수 있고, XTerm 외부에서 `Esc` 입력 시 ① 문서 내부 서브오버레이 닫기 → ② `'좌문서 | 우터미널 워크스페이스'`로 복귀 → ③ 분할 모드 해제 순으로 동작(XTerm 포커스 중에는 AI CLI/Vim으로 `Esc` 정상 전달). 또한 분할 상태에서 `Ctrl+1/2/3/4`·`Ctrl+Shift+D`·`Ctrl+Shift+R`·`Ctrl+M`·`Ctrl+N` 또는 `LeftNavRail`/`TopStatusBar`/`TopBarStatusCapsule` 클릭으로 다른 뷰로 이동하면 분할과 인라인 뷰어를 원자 해제하고 목적지 뷰로 즉시 전환(`lastDocTarget` 보존).

---

### Phase 10: Development Flow (AIDLC) (`S10-1` ~ `S10-5`)

- **`S10-1` Worktree Flow 생성 · Step 1 목표 입력 · 중간 승격 · CI 의존 빌드 정책**:
  - `CreateWorktreeModal` 상단 2단 토글(`Quick (단발성)` | `Flow (개발 절차)`)에서 `Flow` 선택 시 브랜치명과 AI만 고르고 즉시 생성(목표 사전 입력 불필요, 0ms 모달 닫힘). Rust가 `.git/info/exclude`에 `.jjdr-flow/`를 멱등 등록하고 `plan(pending)` 상태로 초기화한 뒤, `shouldAutoOpenCreatedFlowWorkspace`가 다른 Flow/좌문서 스플릿·모달·타 뷰/타 카드/터미널 제출·텍스트 입력이 없음을 확인한 경우에만 `Alt+W` Flow 스플릿 좌측 **Step 1 · 계획 수립(`FlowPlanGoalCard`)** 화면으로 자동 진입(다른 작업 중이면 화면을 방해하지 않고 `[Flow 열기]` 클릭 액션 토스트 7초 제공).
  - 좌측 넓은 멀티라인 입력창(`rows={5}`, 리사이즈 가능)에서 작업 성격별 **Flow 프리셋(`Full 6단계` / `Hotfix 경량(리뷰 스킵→바로 PR)` / `문서·리팩토링`)**과 실시간 적용 여정 프리뷰(`FlowPresetLiveRail`, 스킵 단계 점선+취소선·실행 단계 수 `N/M`)·슬림 1줄 `Autopilot` 토글·개발 목표(Goal)를 입력하고 `[▶ 계획서 작성 시작 (Ctrl+Enter)]`(`flow_start_plan`)를 누르면 우측 대기 중인 AI 터미널에 계획서 작성 지시가 전달되어 `01-plan.md` 작성 시작. 0-커밋 신규 브랜치의 `is_merged` 오탐을 백엔드·프론트엔드 이중 가드로 차단해 절대로 `정리` 단계로 오인 전이되지 않음.
  - 기존 단발성 Worktree는 우클릭 메뉴(`WorktreeContextMenu`) 또는 `Ctrl+K` Command Palette의 `Flow 모드로 전환`(`FlowPromoteModal`)으로 언제든 중간 승격 가능.
  - `ProjectModal` 고급 옵션에서 `로컬 검증 (기본)` vs `CI 의존 (로컬 전체 빌드 금지)` 정책(`build_policy: "ci_only"`), `Flow 필독 규칙 문서`(`flow_context_docs`), 및 선택적 `Plan 스킬 / Self-Review 스킬 / Code Review 지적사항 수정 스킬`(`flow_plan_skill`/`flow_review_skill`/`flow_stage_skills.code_review`)을 설정 가능하며, 미설정 시에도 레포 내 스킬(`.agents/skills/`, `.claude/skills/`, `CLAUDE.md`, `AGENTS.md`)을 우선 존중하도록 프롬프트에 자동 안내.
- **`S10-2` Flow 6단계 좌문서 워크스페이스 · Build 3중 완료 게이트 & 구현 산출물 · 일반 PR 생성 전용(4단계) · 반복 코드리뷰 루프(5단계) · 커스터마이징 정리(6단계)**:
  - Flow Worktree가 Flow 모드(`Alt+Shift+W`·Radar 더블클릭/`Enter`·`FlowStageChip`·Zen 1클릭)로 열리면 `DocTerminalLeftPane`이 `<FlowLeftPaneShell>`을 렌더링하며, 상단 `<FlowStepperHeader>`는 고스트 유틸 행 + 공용 `<FlowStepRail>`(완료 실선·실행 중 `.jjdr-flow-beam`·결재 빨간 바·스킵 점선·본진 `current` vs 과거 열람 `viewing` 분리)으로 단계 위치를 즉각 시각화한다. **전 단계에서 우측 AI가 실행 중(`isAiRunning`)이거나 프롬프트 발송 직후 6초 낙관적 핸드오프(`useFlowDispatchHandoff`) 중이면 `<FlowWorkingHero>`(단계 분수 + O(1) 1줄 `<ZenSessionLiveDigest>` + Build 0-IPC 변경 카운터)를 즉시 표시하고 승인 버튼을 잠금**. 프롬프트 전송(`dispatchQuickReply`/`TerminalPresetBar`)은 `aiSubmitGuard.ts`가 Codex/Gemini/Claude/Agy 등 AI CLI의 페이스트 버퍼 엔터 유실을 조건부 확인 후속 Enter(최대 2회)로 보증.
  - **2단계 `Build` 3중 완료 게이트 & 구현 산출물 (`FlowBuildArtifactCard`)**: AI 턴 종료 시 ① `requestPreviewRefresh`+650ms 유예 `evaluateActionGateTurnOutcome`이 질문·선택지·차단/Daybreak/Trust를 감지하거나(정중 마무리 문구·코드/URL `?` 배제), ② Rust `has_worktree_code_changes`가 `.jjdr-flow/` 제외 실코드 변경·선행 커밋 0건을 확인하면 `"구현이 완료되었습니다"` 대신 `STAGE 02 · BUILD CHECK`(`"AI가 확인을 요청하며 멈춰 있습니다"` / `"아직 코드 변경이 감지되지 않았습니다"`)로 보류하고 AI 재개 시 즉시 해제. Decision 카드에는 온디맨드 `flow_get_build_summary`(100파일 캡) 기반 `<FlowBuildArtifactCard />`(파일 수·`+add/-del`·커밋/미커밋 배지·기본 6행 접이식 파일 목록·`[전체 Diff]`·`[↻]`)를 표시하며, 파일 행 클릭 시 좌측 `CodeViewerModal`(삭제 파일은 `DiffPreviewModal`)을 열고 `Esc`로 Build 카드로 복귀.
  - **4단계 `PR` (일반 PR 생성 전용 · 즉각 PR 3-Tier 감지)**: Draft PR 토글 없이 항상 일반(Ready for Review) GitHub PR 생성(`gh pr create`, `--draft`/`-d` 금지)만 담당하며, 선택적 로컬 본문 미리보기 버튼(`PR 본문 미리 작성 (03-pr-draft.md)`)을 분리 제공. 리뷰어 지정이나 `"PR 피드백을 반영하고 있습니다"` 문구를 절대 표시하지 않음. PR 생성 직후 ① `extractPrUrlFromPreviewLines`(전체 120줄·줄바꿈/박스 테두리 복원) 0-API 패스트패스 + ② `useFlowPrDetection` + `flow_detect_branch_pr` 3-Tier(폴러 캐시→REST `head=`→`gh pr view`) 자동 2-shot 감지(진행 중 `STAGE 04 · DETECTING PR` · `"생성된 PR 정보를 가져오고 있습니다"` 로딩 히어로)로 즉시 `pr(Done) → code_review(Active)`로 자동 전이하며, 미감지 시 `[생성된 PR 다시 확인 (GitHub 조회)]` 수동 조회를 제공.
  - **5단계 `Code Review` (`<FlowCodeReviewWorkspace>` · `<FlowPrReviewPanel>` — Quiet Luxury 미니멀 카드 & `ReviewerPickerModal`/`FlowRerequestPanel` 개별 등급 지정)**: `max-w-[480px]` 중첩 박스 0개 단일 카드로 인지 부하를 최소화. 상단 슬림 1줄 텔레메트리(`PR #N · R{N} · 경과 · 수정 스킬 링크`), 1줄 상태 헤드라인·보조 문구, 인라인 리뷰어 칩(상태 + 현재 모델 등급 `고급/중급/하급` 표기) + `+` 버튼으로 구성되며, 리뷰어 추가·지정은 검증된 `ReviewerPickerModal`(리뷰어별 개별 `고급/중급/하급` 지정 + 상단 `★ 즐겨찾기` 칩 + `Ctrl+Enter` 제출 + Flow `flowRecordReviewEvent` 동기화)로 단일화. `[재리뷰 요청하기]` 인라인 `FlowRerequestPanel` 역시 이전 라운드 리뷰어별 등급을 자동 복원하고 상단 일괄 변경 및 선택 리뷰어별 개별 `고급/중급/하급` 지정을 지원하며, 강제 재요청(`forceOffer`)·타임라인 이력·`04-pr-log.md` 전 구간에서 개별 등급을 유지. `waiting_review` 중에는 Loud CTA 0개로 고요하게 대기하고, 액션이 필요한 상태(`request_review`/`needs_fix`/`ready_rerequest`/`approved`/`merged`)에만 단일 `Ctrl+Enter` 기본 CTA를 노출. 수정 실행 시 정식 `FlowPromptKind::CodeReviewFix`(Skill-First 슬림 래퍼 + Stage Boundary Guard + `ci_only` + 접이식 1줄 추가 메모 + 순수 ASCII `#revN`)로 다회차 스킬 실행을 보장하며, 하단 단일 헤어라인 유틸리티 행(`AI 수정 · 재리뷰 · 이력 N ∨ · 04-pr-log.md` / 우측 `정리 단계로 →`)으로 모든 기능을 손실 없이 정갈하게 제공. 장기 체류 시 오탐 중단 경고를 표시하지 않음.
  - **6단계 `Cleanup` (`<FlowCleanupWorkspace>`)**: GitHub 직접 머지 또는 수동 진입 후 상단 여정 요약 1줄 스트립(`PR #N · 리뷰 RN · 산출물 N건`), 3-Way 세그먼트 정리(`Worktree 삭제`+상시 Dirty 안전 경고 / `Flow만 종료` / `보관만`), 1줄 보관 요약 + 접이식 `[세부 설정 ▾]`(`docs/pr-archive/<PR-N_slug>/` 폴더·파일 체크·영구 아카이브·로컬 브랜치 삭제), `[PR 완료 요약 복사]` · 선택적 `[AI 회고 요약 생성 (05-summary.md)]` · `[+ 새 Flow Worktree]`를 한 곳에서 선택 실행.
  - 상단 결재 배너(`<FlowGateActionBar>`)·중앙 선택지 카드(`<FlowDecisionHeroCard>`) 모두 `Ctrl+Enter` 도장 결재(`[같은 세션 ▾]` 피커), `[💬 수정 요청]`, `[✏️ 직접 편집]`, 즉석 1클릭 스킵, 스테퍼 전진 이동 시 `[완료로 맞추고 이동]`/`[스킵으로 이동]` 선택지를 지원하며 `Esc`는 4단 우선순위로 동작. `SelfReviewFix`(`지적 사항 반영하기`)·`PlanRevise`·`CustomStageRevise` 발송 시에는 `NEW TASK (... #revN)` 비중복 재독 지시문(스킬 슬래시 비주입)으로 같은 세션 AI의 중복 오인을 원천 차단하며, 수정 요청 후 구 문서가 갱신되지 않은 채 잔존하면 `<FlowGateActionBar>`가 `"수정 반영 대기 중 — 이전 {문서} 표시 중"` 경고와 `[↻ 문서 다시 확인]`을 표시. 문서 게이트 단계에서 AI가 채팅이나 외부 `.md`에만 출력하고 `.jjdr-flow/<doc>` 저장을 누락한 경우 800ms flush 유예 후 보수적 1회 자동 저장 넛지(`SyncStageDoc`)·1클릭 `[터미널 계획을 01-plan.md로 저장 요청]`·`[직접 작성/붙여넣기]`·0-Git 워크트리 후보 마크다운 1클릭 가져오기·`dirty_count > 0` 좌/우 불일치 감지(`[구현 단계로 동기화]`)를 제공.
- **`S10-3` 전 뷰 Flow 진입(Radar 더블클릭/`Enter` vs Zen 1클릭) · `Alt+Shift+W` 토글 · Zen Time to Chill 상시 Flow 통합 · 기존 PR/리뷰/머지 자동 연동**:
  - `RadarWorktreeRow`(단일 클릭은 우측 터미널/Standby Glance 선택 유지 · **행 어디서나 더블클릭 또는 `Enter` + 3px 마이크로 바 `<FlowStageChip>` 1클릭으로 Flow 진입**), `RadarGlanceStage`(공용 `FlowStepRail` 기반 `FlowGlanceStrip`), `ZenHeroCard`(`FlowZenGateBanner`), `ZenChillClassicFlows`/`ZenScenicFlowCard`(1-Line 고정 + 2.2x 확장 세그먼트 `FlowPipelineMiniDots` + Autopilot `<Zap>` · 1클릭 Flow 오픈), `ZenDispatchFormalRow`/`ZenDispatchPlanetNode`(`FlowStageChip`), `TerminalDrawerHeader`(`N/M` 분수+GPU `scaleX` 헤어라인+Autopilot `<Zap>` `FlowHeaderPill`), 전역 **`Alt+Shift+W`** 어디서든 `openFlowWorkspace` 호출(비-Flow Worktree는 O(1) `null` 0-cost). 전 Flow 카드·칩은 실제 AI CLI가 작업 중인 `~중` 상태(`isAiRunning === true`)에서만 `.jjdr-run-spinner-xs`를 회전시켜 실행 상태를 즉시 체감할 수 있게 한다(Radar는 카드 자체 스피너와 중복 방지). Flow 화면에서 `Alt+W`를 누르면 일반 좌문서 파일 탐색기로 인플레이스 전환되어 원본 코드·문서 탐색과 Flow 결재를 자유롭게 오갈 수 있음.
  - **Zen Mode 자동 연동 & 도장 0% Flow 전용 진입**: Zen Inbox에서 Flow 워크트리는 `partitionZenInboxSessions`로 도장 카드(`ZenHeroCard`) 풀에서 원천 제외되며, 실제 유저 확인이 필요한 상태(`needs_you` 권한 승인·질문·오류 포함 및 유효 결재 `ready`, 단 `autopilot(running)`·6초 디스패치 유예·`plan(pending)`·`code_review(waiting_review)`·`cleanup(done)` 제외)가 되면 `tryAutoOpenZenFlowCard`가 도장 없이 `Alt+W` Flow 모드만 직접 오픈하고 권한 승인 시 좌측 상단 `<FlowPermissionBanner />`로 원클릭 승인을 지원(`zenAutoOpenedStamps`·`cleanupFlowWorkspaceOnDocSplitExit(..., { suppressOtherPendingFlows: true })`로 이탈 시 무한 재오픈·연쇄 팝업 차단, `Ctrl+N` 명시 순환 시 `clearZenAutoOpened`로 재오픈 보장). Time to Chill·Dispatch·`Ctrl+N` 순환·`ZenOutgoingPrPopover` 어디서든 Flow Worktree를 열면 무조건 `Alt+W` Flow Workspace로 진입하며, Flow 내 모든 진행·전이·리뷰·정리(`close_flow_only` 직전 포함)·승격·Autopilot 조치에서 `acknowledgeWorktreeFlowSessions`+`markFlowDispatched`로 이중 확인을 원천 차단하고 Zen 출발 시 `completeZenFlowAndReturnToInbox`로 복귀.
  - `useFlowSync`(0-리렌더 `subscribe`)가 `authoredReviews`/`myOpenPrByProjectBranch`/`worktree.is_merged`를 읽기 전용으로 관찰해 `pr → code_review → cleanup` 전환 및 `flowRecordReviewEvent` 자동 트래킹을 수행하며(구 6단계 `pr_fix`/`merge` 및 5단계 `pr`+`pr_number` 무손실 정규화), 미커밋 0-커밋 브랜치의 `is_merged` 오탐을 완전 차단.
- **`S10-4` Git Clean 격리 · PR 단위 폴더 번들 · Teardown 영구 아카이브 · `FlowArchiveModal` 열람**:
  - `.jjdr-flow/`는 `<common-git-dir>/info/exclude`에만 등록되어 `.gitignore`를 수정하지 않고 `git status`를 100% 깨끗하게 유지하며, 필요시 `[docs/ 내보내기]` 또는 Stage 6 PR 단위 `<repo>/docs/pr-archive/<PR-N_slug>/` 번들 저장으로 메인 레포에 영구 보관 가능.
  - 단건(`teardown_worktree`)·일괄(`teardown_worktrees_batch`) Worktree 삭제 직전 `.jjdr-flow/` 문서와 메타를 `%APPDATA%/jjdr/flow-archive/`(프로젝트당 100건·전체 400건 FIFO 상한)로 자동 영구 보관하며, `Ctrl+K` Command Palette 및 `ZenRecapModal`의 `[Flow 아카이브]`에서 `React.lazy` `<FlowArchiveModal>`로 언제든 검색·열람 가능.
- **`S10-5` 프로젝트별 Flow 커스텀 단계 동적 추가 & 사내 스킬 체인(Skill Chain) 설정·연계 실행**:
  - **진입점 3곳**: `ProjectModal` 고급 옵션(`ProjectAdvancedSection`의 `[파이프라인 & 스킬 설정]`), `RadarProjectNest` 프로젝트 헤더의 `[⚙ Flow]` 아이콘 버튼, `FlowStepperHeader`의 `[⚙]` 아이콘 버튼에서 `React.lazy` `z-[60]` Zero-Blur `<FlowPipelineConfigModal>`을 즉시 오픈(`Esc` 닫기 · `modalGuard` 단축키 차단).
  - **동적 커스텀 단계 & 파이프라인 편집**: 기본 6단계 사이 임의 위치에 커스텀 단계(최대 8개, `c_*` ID / `c-*.md` 화이트리스트)를 4종 원클릭 템플릿(`설계 검토`, `테스트/QA 검증`, `보안·규정 체크`, `직접 추가`) 또는 레포 스킬 1클릭 변환으로 추가하고, `문서 결재(doc_gate)` / `작업 실행(action_gate)` 모드·추가 지시·Hotfix 스킵 여부를 지정. `↑`/`↓` 순서 변경 및 선택적 내장 단계(`self_review`/`code_review`, `pr`은 필수 앵커) ON/OFF 시에도 앵커(`plan` 시작 · `cleanup` 종료 · `pr < code_review`)가 자동 보장됨.
  - **레포 스킬 자동 탐색 & 전 단계 스킬 체인(제안 A·B·C)**: 모달 오픈 시 `flow_discover_repo_skills`가 Git 호출 없이 레포 내 `.agents/skills`, `.claude/skills`, `.claude/commands`, `.codex/skills`, `.gemini/skills`, `.cursor/skills`의 스킬(최대 64개)을 자동 탐지해 모든 내장 6단계 및 커스텀 단계의 스킬 입력란에 자동완성으로 제공. 특히 `code_review` 행에는 `"내 PR 리뷰 지적사항 수정 시 실행"` 역할 부제·전용 placeholder(`지적사항 수정 스킬 (예: /pr-fix)`) 및 리뷰 수행 스킬(`/pr-review`, `code-review` 등) 입력 시 비차단 친절 경고 힌트를 표시하고, 외부 코멘트 수정 Quick Dispatch(`prWorktreeActions.ts`)에서도 `flow_stage_skills.code_review`를 일관 적용. 호출 방식(`프롬프트 지시(범용)` 기본 vs `직접 슬래시 호출 /skill(옵트인)`)을 선택해 저장(`flow_save_project_config`)하면, 신규 Flow 및 현재 열린 `plan(pending)` Flow에 즉시 반영되고, 스킬이 지정된 단계 실행 시 **Skill-First 슬림 래퍼 + Stage Boundary Guard**(사내 스킬이 JJDR 결재 게이트를 뛰어넘어 자동 진행하지 못하도록 차단)로 기존 기본 단계들과 자연스럽게 맞물려 동작.
- **`S10-6` Flow별 자동 진행(Autopilot · Default OFF · 5초 카운트다운 · Human Decision 자동 복귀 · 즐겨찾기 리뷰 요청)**:
  - **Flow 단위 ON/OFF & 즐겨찾기 사전 프리뷰**: 기본값은 OFF이며 `FlowPlanGoalCard`·`FlowPromoteModal`(ON 시 현재 레포 즐겨찾기 상위 2명 `@A(고급) · @B(중급)` 사전 프리뷰/경고 표시) 및 `FlowStepperHeader` 상단 알약에서 Flow별로 언제든 토글 가능.
  - **전 단계 자동 진행(Custom 포함) & 5초 브레이크**: `Plan → (Custom) → Build → (Custom) → Self-Review / Self-Review Fix(최대 2회) → (Custom) → PR Create(3-shot 감지) → (PR 직후 Custom) → Code Review 자동 리뷰 요청`까지 백그라운드 0-리렌더 훅(`useFlowAutopilot`, 타 화면 포커스 비납치)이 진행하며, 단계 전환 직전 `FlowAutopilotBanner`에서 **5초 카운트다운**(`[지금 진행]` / `[멈추기]`)을 제공.
  - **Human Decision 안전 정지 & 자동/수동 복귀**: AI가 질문/선택지/권한 승인/보안경고/0-변경으로 멈추면 즉시 `paused` 정지 + 사유 표시(정중 마무리 문구·테스트 불릿 오탐 배제), 사용자가 터미널에서 답변/승인해 AI가 작업을 재개하면 자동으로 Autopilot 복귀, 재시작 직후 대기 중 Flow는 `app_restarted`로 안전 정지, 수동 `[이어서 진행]` 클릭 시 PR/리뷰어 재시도 키 리셋 및 동일 화면 1회 우회 진행. `code_review` 도달 시 즐겨찾기 1순위 `고급` · 2순위 `중급` 자동 지정(1명뿐이면 고급 1명+안내, 0명/팀 OFF/Draft PR은 정지 후 재시도 가능, 422 실패 시 3순위 백업 1회 보충+미해결 실패 안내) 후 `completed`로 종결(Track B/Zen 중복 팝업 억제; 미요청 완료 시 `review_requested_pr` 미기록).
