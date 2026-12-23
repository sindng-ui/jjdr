# GitHub ID 감지 안정화 · 멀티 호스트 자동 폴백 · 진단 UX 강화 구현 계획서 (2026-12-23)

## 배경
신규 설치 팀원 PC에서 `ecodesamsung`과 `github.sec.samsung.net`이 동시 로그인된 환경에서 `Test GitHub Auth`는 초록색 성공했으나, 백그라운드 폴러가 별도 `gh api user` CLI(6초 타임아웃, 비대화형 가드 누락)를 실행하다 `github_id_detect_failed [poller] gh api user timed out(6s)`에 빠지는 문제 및 진단 화면에서 원인 파악이 어려운 문제를 근본 해결합니다.

## 구현 범위
1. **Backend ID 감지 일원화 & 멀티 호스트 자동 폴백**
   - `src-tauri/src/team/identity.rs`, `github_api.rs`: `gh auth status`(6s) / `gh auth token`(12s) / `gh api user`(12s)에 `GH_PROMPT_DISABLED=1` + `stdin(Stdio::null())` 적용 및 에러 메시지에 시도 호스트명 포함. `read_authenticated_gh_hosts_fast()`(0ms `hosts.yml` 직독) 추가.
   - `src-tauri/src/team/github_api_mutations.rs`: `GithubApiClient::fetch_authenticated_user_login(&self, host)` (`GET /user`, `reqwest` 30s) 추가.
   - `src-tauri/src/team/identity_probe.rs` (신규): `GithubApiClient` 1차 → `gh api user` 2차(401/Rate Limit 시 중복 스킵), `host_override` 미지정 시 타 인증 호스트 자동 폴백(`build_candidate_hosts`), 구조화 진단 상세(`host`/`tried`/`gh_hosts`/`invalid_id_override`/`cause`) 및 `github_host_fallback`·`github_id_recovered` 기록.
   - `src-tauri/src/team/poller_reconcile.rs`, `poller.rs`: 신규 프로브 연결 + ID 감지 Rate Limit 시 최소 120s 백오프.
   - `src-tauri/src/team/types.rs`, `preflight.rs`: `GithubTestResult.authenticated_hosts` 추가.
2. **Frontend 진단 패널 · 프리플라이트 UX 강화**
   - `src/utils/reviewDiagnosticsHint.ts` (신규): 원인별 한국어 가이드(`resolveDiagnosticHint`, `resolveLiveErrorHint`), 다중 감시 호스트 추출(`extractDistinctWatchedHosts`), 1클릭 클립보드 진단 번들(`formatDiagnosticsClipboardText`).
   - `src/components/zen/settings/ZenReviewDiagnosticsPanel.tsx`: 상단 실시간 연결·ID·대표/다중 감시 호스트·Rate Limit 요약 카드, 과거 실패 이력 구분 배너, 이벤트별 한국어 가이드, `[Copy Diagnostics]` 버튼 추가 (`useShallow` 원자 구독, Zero-Blur).
   - `src/components/team/GithubPreflightResultBox.tsx`, `TeamOrchestrationSettingsTab.tsx`, `ReviewOnlyConnectionTab.tsx`: 2개 이상 `gh` 호스트 감지 시 원클릭 대표 Host 선택 칩 및 양쪽 프로젝트 동시 리뷰 안내 표시.
3. **제외 범위**
   - `repoless`/`review_only` 모드의 멀티 호스트 `/search/issues` 동시 검색은 Rate Limit 절감을 위해 제외(로컬 프로젝트 등록 레포는 기존대로 레포별 호스트 동시 리뷰 유지).
