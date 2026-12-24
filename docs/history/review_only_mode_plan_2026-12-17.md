# jjdr 내장 리뷰 전용 모드 (Review-Only Mode) & Zero-Project 자동 리뷰 구현 계획서 (2026-12-17)

## 1. 목표
- 별도 앱 분리 대신 `jjdr` 내부에 영속 설정 기반 **리뷰 전용 모드(`app_mode: "review_only"`)**를 추가한다.
- Radar / Queue / Zen / 일 시키기 기능을 완전히 숨기고, 항상 작은 Partial 창(`460×760`, `380~700px` 리사이즈, 최대화 없음, Pin 항상 위)에서 **요청한 리뷰 · 진행 중 자동 리뷰 · 접이식 완료 이력 · 인앱 설정**을 한눈에 관리한다.
- 자동리뷰 문제 발생 시 카드의 `[터미널]` 버튼으로 모니터 좌/우 경계를 감지해 `+580px` 임시 확장 → 내장 `xterm.js` 터미널(`ReviewTerminalInspector` + 트러블슈팅 툴바 + 1줄 Quick Reply) 표시 → 닫으면 원래 Partial 창 크기로 자동 복귀한다.
- **루트 프로젝트(로컬 클론) 없는 사용자(Zero-Project)**도 GitHub Search 자동 발견(`review-requested:@me` / `author:@me`), 감시 레포 URL(`owner/repo`) 지정, PR URL 직접 붙여넣기 리뷰 요청, 자동 얕은 Bare 클론 캐시(`%APPDATA%/jjdr/review_repos`) 또는 `gh_only` 경량 모드로 자동 리뷰를 100% 수행할 수 있게 한다.

## 2. 구현 범위
1. **Rust Backend**: `AppSettings.app_mode`, `TeamOrchestrationSettings.{watched_repo_urls,allow_repoless_auto_review,repoless_checkout_mode}`, `team/poller_discovery.rs`, `git/repoless_worktree.rs`, `orchestrator`/`launcher`/`lifecycle`/`recovery` Zero-Project 지원, `team_author_helpers.rs` 원격 PR 직접 조회, `commands/review_window.rs` Partial 창·Dock-Aware 터미널 확장 IPC, 캐시 통계/정리 커맨드.
2. **Frontend Core & Hooks**: `domain.ts`, `tauriReviewOnlyBridge.ts`, `reviewOnlyLayout.ts`, `commentFixCopy.ts`, `useCompanionWindowMode` / `useGlobalShortcuts` / 백그라운드 훅 `review_only` 0-cost 격리.
3. **Review-Only UI (`src/components/reviewOnly/`, `React.lazy`, Zero-Blur, O(1) 단건 구독)**: `ReviewOnlyAppShell`, `ReviewOnlyTopBar`, `ReviewOnlyStatusHero`, `ReviewOnlyOutgoing*`, `ReviewOnlyIncoming*`, `ReviewOnlyCompletedSection`, `ReviewTerminalInspector`, `ReviewOnlySettingsView` (5탭 + Full 모드 복귀).
4. **Full Mode 연동**: `AppModeSettingsSection` (`GeneralSettingsTab` + `SettingsModal`), `ManualPrReviewModal` Zero-Project 확장, `ReviewCommentAlertModal` / `AutoReviewTimeoutAlertModal` 분기, `App.tsx` 조건부 마운트.
5. **검증 & 3축 문서 동기화**: `performanceContracts.test.ts` (`strictDirs`에 `src/components/reviewOnly` 추가), FE/BE 단위 테스트, `APP_MAP.md` & `docs/app_map/*.md`, `docs/UI_SCENARIOS.md`(`S9-4`) + 연계 대응 문서 4종.
