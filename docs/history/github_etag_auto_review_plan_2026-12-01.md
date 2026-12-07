# GitHub ETag 기반 팀 PR 자동 리뷰 전면 개편 구현 계획

> **작성일**: 2026-12-01  
> **배경**: 기존 공용 PC Relay 서버 중계 방식은 사내 **개발망 ↔ 업무망 분리 환경**에서 팀원 간 리뷰가 불가능한 치명적 한계가 있어 전면 폐기합니다.  
> **목표**: Relay를 완전히 제거하고, **GitHub/GHE REST API + ETag(`If-None-Match` → `304 Not Modified`) 조건부 폴링(기본 60초)** 구조로 전환하여 서버·Rate Limit 부담 없이 개발망/업무망 어디서든 자동 리뷰가 동작하도록 개편합니다.

---

## 1. 핵심 요구사항 매핑

| # | 요구사항 | 해결 전략 | 담당 배치 |
|---|---|---|---|
| **핵심** | GitHub ETag Polling (기본 1분, 서버 부담 최소화, 개발망/업무망 호환) | `gh auth token` 재사용 + 인프로세스 `reqwest` Keep-Alive + 레포별 `If-None-Match` ETag 캐시 (`304 Not Modified` 시 Rate Limit 0 차감) | Batch 2 |
| **1** | Relay 관련 문구·로직·UI·서버 코드 완전 제거 | `relay/`, `crates/relay-protocol/`, `jjdr-relay.db`, `client.rs`/`http.rs`/`outbox.rs`, WebSocket 크레이트, UI 배너·설정·문구 전면 삭제 | Batch 1, 4 |
| **2** | Team Orchestration은 GitHub 자동 리뷰만 남기고, Enable 시 바로 Reviews 메뉴 노출·동작 | Relay 연결 여부 체크 삭제, `team.enabled === true` 즉시 Zen `Reviews` 탭 활성화 및 리뷰 요청/수신 가능 | Batch 4 |
| **3** | 지정 가능 리뷰어 목록 선택 + 검색 지원 (**주관식 불가**) | `collaborators` → `assignees` 자동 폴백 캐시 목록 + 300ms 디바운스 `GET /search/users` 실시간 검색. 검증된 GitHub 사용자 항목 클릭으로만 선택 가능(자유 텍스트 제출 원천 차단) | Batch 3, 4 |
| **4** | PC 전체 동시 상한 기본값 `3`, 프로젝트당 동시 상한 기본값 `3` | Rust `team_settings.rs` & Frontend `teamSettings.ts` 기본값 `3 / 3`으로 상향 | Batch 1 |
| **5** | Gemini CLI + `1순위 모델 플래그: gemini-3.1-pro-preview` 입력 시 `gemini-2.5-pro`로 실행되는 버그 수정 | `--model` 표준 플래그 통일 + `GEMINI_MODEL` 환경변수 명시 오버라이드 + 플래그 입력 정제(`-m`/`--model` 중복 방지) + `.exe/.cmd` 확장자 처리 + 실행 명령 미리보기/로깅 | Batch 1, 4 |
| **6** | Forked repo 유저와도 PR 자동 리뷰 지원 유지 | 기존 `team/remotes.rs`(다중 원격 + `upstream` + 캐시된 fork parent 자동 해석) 및 `create_detached_pr_worktree(fetch_remote)` 100% 연동 | Batch 2, 3 |

---

## 2. 왜 `gemini-3.1-pro-preview`가 `gemini-2.5-pro`로 실행되었는가? (원인 분석 & 다중 방어)

코드 점검 결과, 기존 구현(`reject.rs`, `orchestrator.rs`, `TeamOrchestrationSettingsTab.tsx`)에서 아래 복합 원인이 확인되었습니다:

1. **사내 환경변수(`GEMINI_MODEL`) 미오버라이드**: `orchestrator.rs`가 Gemini 세션 실행 시 `env`에 `JJDR_GEMINI_ADDR`만 넣고 `GEMINI_MODEL`을 주입하지 않아, 사내 PC 환경변수나 래퍼 스크립트에 `GEMINI_MODEL=gemini-2.5-pro`가 잡혀 있거나 기본 모델로 떨어지는 경우를 막지 못함.
2. **Gemini에만 단축 플래그 `-m` 강제**: UI 라벨은 `--model`로 안내하면서 `reject.rs`는 `gemini`에 대해서만 `-m`을 전달. 사내 커스텀 `gemini` 래퍼나 일부 버전에서 `-m` 대신 `--model`만 파싱하는 경우 무시될 수 있음.
3. **입력값 정제 및 확장자 정규화 누락**:
   - 사용자가 라벨(`--model`)을 보고 `--model gemini-3.1-pro-preview`나 `-m gemini-3.1-pro-preview`를 입력하면 `["gemini", "-m", "--model gemini-3.1-pro-preview"]`로 깨져 기본 모델(`gemini-2.5-pro`)로 폴백.
   - `base_bin` 비교 시 `.cmd`/`.exe`/`.bat` 확장자를 제거하지 않음.
4. **대기 중(Queued) 잡의 모델 스냅샷 고정 & 진단 불투명**: 큐 진입 시점의 `job.model`만 사용하고 실제 실행된 `argv`/`env`가 로그나 UI에 드러나지 않아 추적 불가.

→ **Batch 1에서 위 4가지를 한꺼번에 원천 봉쇄**하고, Batch 4 설정 화면에 **실제 실행 명령 미리보기**까지 노출합니다.

---

## 3. 개발 우선순위별 순차 실행 계획 (5개 Batch)

각 Batch는 **독립적으로 빌드·테스트가 통과하는 단위**로 묶어 리그레션을 원천 차단합니다.

### Batch 1 [P0 · 최우선]: 기반 정리(Relay 백엔드 제거) + 동시 상한 3/3 + Gemini 모델 버그 수정
> **선행 이유**: 새 폴링 엔진을 올리기 전에 `relay-protocol` 의존성을 걷어내고, 회사 테스트 블로커였던 모델 버그(#5)와 동시 상한 기본값(#4)을 먼저 해결해야 이후 모든 테스트가 정상 조건으로 돌아갑니다.

- **1-1. Relay 서버·프로토콜·WebSocket 완전 제거**
  - 삭제: `relay/` 디렉터리 전체, `crates/relay-protocol/` 전체, 루트 `jjdr-relay.db`
  - 삭제: `src-tauri/src/team/client.rs`, `src-tauri/src/team/http.rs`, `src-tauri/src/team/outbox.rs`
  - 수정: `src-tauri/Cargo.toml`에서 `relay-protocol`, `tokio-tungstenite`, `futures-util` 제거
  - 신설: `src-tauri/src/team/types.rs` (~220줄)
    - `normalize_github_id`, `normalize_repo_url`, `normalize_repo_list` 이관
    - GitHub 전용 도메인 모델 정의: `ReviewRequestPayload`, `GithubReviewVerdict`, `AuthorPrReviewItem`, `GithubReviewerCandidate`, `AutoReviewStatusSnapshot`
- **1-2. 설정 스키마 정리 & 동시 상한 기본값 `3 / 3` 적용 (#4)**
  - `src-tauri/src/store/team_settings.rs`:
    - `relay_url`, `team_key`, `bypass_proxy`, `display_name` 제거 (기존 `settings.json`에 필드가 남아있어도 serde가 오류 없이 무시하도록 하위 호환 보장)
    - `poll_interval_secs: u32` (기본 `60`, 허용 `30..=300`) 추가
    - `initial_lookback_hours: u32` (기본 `24`, 허용 `1..=168`) 추가
    - `default_global_max_workers()` → **`3`**, `default_per_project_max_workers()` → **`3`**
  - `src/utils/teamSettings.ts`: 기본값 `3 / 3`, `poll_interval_secs: 60`, `initial_lookback_hours: 24` 반영, Relay 검증 로직 제거
- **1-3. Gemini CLI 모델 플래그 버그 수정 (#5)**
  - `src-tauri/src/team/reject.rs`:
    - `normalize_model_flag_value(raw: &str)` 신설 (`--model`, `-m`, `=`, 따옴표 자동 제거)
    - `base_bin`에서 `.exe`/`.cmd`/`.bat` 제거
    - `gemini` 포함 모든 CLI에 표준 `--model <model>` 전달
  - `src-tauri/src/team/orchestrator.rs`:
    - `is_gemini && !clean_model.is_empty()`일 때 `params["env"]`에 **`GEMINI_MODEL: clean_model`** 명시 주입
    - `!job.fallback_used` 실행 시 최신 `team.primary_model` 반영 + 실행 `argv` / `GEMINI_MODEL` `tracing::info!` 로그 기록
  - 단위 테스트 보강: `gemini-3.1-pro-preview`, `--model gemini-3.1-pro-preview`, `gemini.cmd` 등 케이스 검증

---

### Batch 2 [P1 · 핵심 엔진]: GitHub REST + ETag Polling 엔진 & Fork 지원 연동 (#핵심, #6)
> **핵심 아키텍처**: Relay WebSocket을 완전히 대체하는 저부하 GitHub/GHE 조건부 폴링 엔진을 구축합니다.

```mermaid
flowchart LR
  P["GithubReviewPoller\n(기본 60초 + Jitter)"] -->|"1. remotes.rs 스캔\n(origin + upstream + fork parent)"| R["유니크 감시 레포 목록"]
  R -->|"2. GET /repos/{o}/{r}/pulls?state=open\nIf-None-Match: <ETag>"| GH["GitHub / 사내 GHE"]
  GH -->|"304 Not Modified\n(Rate Limit 0 · 파싱 스킵)"| P
  GH -->|"200 OK (변경 발생 시)"| SPLIT{"PR 분류"}
  SPLIT -->|"requested_reviewers에 내 ID\n& author != me"| INC["AutoReviewOrchestrator\n(Layer-2 필터 · SHA 중복/갱신 · 큐 실행)"]
  SPLIT -->|"author == me"| OUT["Outgoing 상태 갱신\n(pulls/{n}/reviews ETag 조회)"]
  OUT -->|"jjdr:team-authored-changed"| UI["Zen Reviews / 카드 상태바"]
  INC -->|"jjdr:auto-review-jobs-changed"| UI
```

- **2-1. `src-tauri/src/team/github_api.rs` (~320줄, 신규)**
  - **무설정 인증**: 호스트별 `gh auth token --hostname <host>` 1회 실행 후 인메모리 캐시 (`401` 수신 시 1회 자동 재발급)
  - **GHE / GitHub 자동 분기**: `github.com` → `https://api.github.com`, 사내 GHE → `https://<host>/api/v3`
  - **인프로세스 `reqwest` 클라이언트**: `native-tls` + `system-proxy` + Keep-Alive 커넥션 풀 (매 폴링마다 `gh.exe` 스폰 **0회** → AV/EDR 부하 제로)
  - **ETag 조건부 요청**: 엔드포인트별 `ETag` 캐시 보관 → `If-None-Match` 전송 → `304 Not Modified` 시 즉시 스킵(Rate Limit 0 차감)
  - **Rate Limit 보호**: `X-RateLimit-Remaining`, `X-RateLimit-Reset`, `Retry-After` 파싱 → 잔여량 저하 시 자동 감속(backoff)
  - **연결 테스트 API**: `test_github_connection()` (`GET /user` + 등록 레포 중 대표 1개 접근 확인 + Rate Limit 잔량 반환)
- **2-2. `src-tauri/src/team/poller.rs` (~350줄, 신규)**
  - `TeamRelayRuntime`을 완전 대체하는 `GithubReviewPoller` 런타임
  - **Fork 지원(#6)**: 기존 `remotes::scan_project_remotes` + `urls_from_scanned_remotes_with_forks` 재사용 → 개인 Fork(`origin`)만 클론해 둔 개발자도 자동으로 `upstream` / `parent` 원본 레포의 PR을 감시하고, 중복 레포는 1회로 병합해 불필요한 호출 제거
  - **Incoming 처리**:
    - `requested_reviewers`에 내 ID가 있고 `author != me`인 오픈 PR 감지
    - 동일 `(repo_url, pr_number, head_sha)`로 이미 완료(`Acked`)·진행 중·거절/스킵된 건은 재트리거 금지
    - 이미 내가 해당 `head_sha`에 리뷰를 제출한 경우(GitHub `reviews` 확인) 중복 AI 리뷰 자동 스킵
    - **최초 활성화 폭주 방지**: `updated_at`이 `initial_lookback_hours`(기본 24h) 이전인 오래된 요청은 자동 실행 대신 `skipped/manual_available` 후보로만 표시 가능
    - **자동 Supersede & 취소**: `head_sha` 변경 시 구 작업 중단 후 새 커밋 재리뷰; PR 종료/머지 또는 내 리뷰어 지정 해제 시 대기/진행 작업 자동 정리
  - **Outgoing 처리**:
    - `author == me`인 오픈 PR 추출 → 변경(`200 OK`) 시 해당 PR의 `reviews` API(ETag 캐시)를 조회해 리뷰어별 실제 상태(`Requested` / `Approved` / `Changes Requested` / `Commented`) 산출 → `jjdr:team-authored-changed` 이벤트 발행
  - **즉시 동기화**: `poll_now()` 메서드로 설정 변경·수동 Refresh·리뷰 요청 직후 즉시 1회 폴링 지원 (ETag 적용되어 부담 없음)
- **2-3. `orchestrator.rs` / `lifecycle.rs` / `recovery.rs` / `jobs.rs` Relay 잔재 정리**
  - `report_status` 및 Relay `sync-active` 호출 제거
  - `reconcile_on_startup`: 로컬 저널 + `herdr-core` 라이브 세션 + 디스크 리포트만으로 깔끔하게 재부팅 복구 (오프라인 1시간 초과 컷오프·고아 워크트리 안전 정리 유지)
  - `src-tauri/src/lib.rs`, `commands/projects.rs`, `commands/system.rs`를 `GithubReviewPoller`로 연결

---

### Batch 3 [P1 · 리뷰어 선택/검색 & 리뷰 요청]: GitHub 지정 가능 리뷰어 Picker 백엔드 (#3, #6)
> **목표**: Relay Peer 목록 없이도 실제 GitHub에서 지정 가능한 리뷰어만 정확히 선택·검색하고, 주관식(임의 텍스트) 입력은 원천 차단합니다.

- **3-1. `src-tauri/src/team/reviewers.rs` (~260줄, 신규)**
  - **지정 가능 리뷰어 목록 조회 (`list_assignable_reviewers`)**:
    1. 1순위: `GET /repos/{owner}/{repo}/collaborators?affiliation=all&per_page=100` (ETag + 5분 메모리 캐시)
    2. 2순위(403 권한 부족 시 자동 폴백): `GET /repos/{owner}/{repo}/assignees?per_page=100` (일반 읽기 권한만으로 동작!)
    3. 본인(`my_github_id`) 자동 제외, 이름/로그인/아바타 URL 포함, 이미 해당 PR에 지정된 리뷰어 태그 표시
  - **실시간 검색 (`search_github_reviewers`)**:
    - 목록 100명 외의 사내 동료를 찾을 때 `GET /search/users?q={query}+type:user&per_page=20` (GHE/GitHub 모두 지원, 필요시 레포 소속 org 우선)
  - **Forked repo 대응(#6)**:
    - 기존 `remotes::resolve_author_candidate_repos` (`pr_url_hint` → `upstream` → cached fork parent → `origin`) 그대로 사용하여, 포크 프로젝트에서도 **upstream 대상 레포의 지정 가능 리뷰어**를 조회!
- **3-2. GitHub 직접 리뷰 요청 / 취소 / 교체 (`commands/team.rs`, `author.rs`)**
  - 요청: `POST /repos/{owner}/{repo}/pulls/{pr_number}/requested_reviewers` (실패 시 `gh pr edit --add-reviewer` 폴백)
  - 취소/교체: `DELETE /repos/{owner}/{repo}/pulls/{pr_number}/requested_reviewers` 후 교체 대상 `POST`
  - **주관식 차단 검증**: 선택된 로그인 ID가 GitHub 검증 목록(또는 검색 결과)에 속한 정규화 핸들인지 체크 + 본인 제외 + 최대 인원 제한
  - 요청/취소 성공 즉시 `poller.poll_now()` 트리거 → Outgoing 화면 즉시 반영
  - Tauri 커맨드 최종 정리:
    - 제거: `test_team_relay_connection`, `reconnect_team_relay`, `list_team_peers`, `flush_team_outbox`
    - 신규/개편: `get_team_status`, `test_github_auto_review_connection`, `poll_github_reviews_now`, `detect_team_github_id`, `list_repo_reviewers`, `search_github_reviewers`, `submit_team_review_request`, `cancel_authored_team_review`, `list_authored_team_reviews`, `list_my_open_prs`, `inspect_pr_for_review_request`, `list_auto_review_jobs`, `ack_auto_review_job`, `cancel_auto_review_job`

---

### Batch 4 [P2 · UI 전면 개편]: Relay UI 제거 + Settings·Reviews·ReviewerPicker 개편 (#1, #2, #3, #4, #5)
> **원칙**: Zero-Blur UI 준수, 컴포넌트당 책임 분리(900줄 이하 유지), 불필요한 리렌더링 방지(메모이제이션).

- **4-1. Frontend 도메인 타입 · 브리지 · 스토어 · 훅 정리**
  - `src/types/domain.ts`, `src/services/tauriBridge.ts`, `src/store/useAppStore.ts`, `src/hooks/useHerdrSync.ts`:
    - Relay 전용 타입/커맨드/리스너 전면 제거
    - `teamSnapshot`을 `GithubAutoReviewSnapshot` (`enabled`, `state`: `"disabled" | "active" | "paused" | "error"`, `github_id`, `watched_repos`, `poll_interval_secs`, `last_poll_ms`, `etag_hit_count`, `rate_limit_remaining`, `last_error`)으로 교체
    - `jjdr:team-authored-changed` 이벤트 구독으로 Outgoing 목록 실시간 반영
  - `src/hooks/useTrackBPrDetector.ts`: `relayConnected` 조건 제거 → `teamEnabled`만으로 `gh pr create` 감지 후 즉시 리뷰어 선택 바 노출
  - `src/utils/teamReviews.ts`, `src/utils/zenReviews.ts`: Peer 온라인/오프라인 판정 제거, GitHub 리뷰 상태(`requested`, `approved`, `changes_requested`, `commented`) 기반 칩/정렬로 개편
- **4-2. Settings → Team Orchestration 탭 재설계 (`TeamOrchestrationSettingsTab.tsx` 슬림화 ~450줄)**
  - **완전 삭제**: Relay Server URL, Team Shared Key, HTTP 프록시 우회 체크박스, Display Name, Outbox 버튼, Reconnect 버튼, Online Peer 카운터
  - **상단 상태 배너**: `GitHub PR Auto-Review` 토글 (`Enabled` / `Disabled`), 상태 배지, 내 GitHub ID(`@login`), 감시 레포 수, 마지막 동기화·ETag 304 적중 정보, `[연결 테스트]` / `[지금 동기화]` 버튼
  - **Section 1 (GitHub 인증 & ETag 폴링)**:
    - GHE/GitHub ID (`gh` 자동 감지 버튼 유지)
    - 폴링 주기 설정 (기본 `60초`, 30~300초) & 최초 활성화 안전 윈도우(기본 `24시간`)
    - 수신 일시정지(`Active` / `Paused`) 토글
  - **Section 2 (리뷰 일꾼 AI / Fallback / 동시 상한)**:
    - `PC 전체 동시 상한` 기본값 `3`, `프로젝트당 동시 상한` 기본값 `3`
    - `1순위 모델명` 입력 안내 개선 (`플래그 없이 모델명만 입력 · 예: gemini-3.1-pro-preview`)
    - **실제 실행 예정 명령어 미리보기** 박스 추가 (`gemini --model gemini-3.1-pro-preview -y ...` + `GEMINI_MODEL=...`)
  - **Section 3 (프롬프트 템플릿)** & **Section 4 (로컬 제외 규칙)** 깔끔히 유지
  - `SettingsModal.tsx` 좌측 탭 설명 `"Relay · 자동 리뷰 · Reject"` → `"GitHub 자동 리뷰 · 폴링"` 변경
- **4-3. Zen Reviews 메뉴 & 대시보드 (#2)**
  - `ZenModeTopBar.tsx` & `ZenModeView.tsx`: `team.enabled === true`면 즉시 **Reviews** 탭 표시 및 진입 가능
  - `ZenReviewsView.tsx`:
    - `Relay Offline` / `Online Peers` 제거 → **GitHub ETag Sync 상태 필** (`ETag 60s · N repos · 마지막 동기화`) + `[Request Review]`(Enabled 시 항상 활성화!) + `[Refresh]`(즉시 폴링) + `[Receiving ON / Paused]`
  - `ZenOutgoingReviewsColumn.tsx` & `AuthorReviewStatusBar.tsx` & `RadarTile.tsx` & `ZenHeroCard.tsx`:
    - Relay 상태 대신 GitHub 실상태 칩(`Requested`, `Approved`, `Changes Requested`, `Commented`) 표시
    - `[Add]` / `[Replace]` / `[Cancel]` 모두 GitHub API 직접 연동
- **4-4. `ReviewerPickerModal.tsx` 전면 개편 (#3 · 주관식 불가)**
  - 모달 열림 즉시 `listRepoReviewers(projectId, repoUrl)` 호출하여 **지정 가능 리뷰어 목록** 렌더링 (로딩/에러 상태 명확화)
  - 최근 선택한 리뷰어 상단 고정(레포별 로컬 저장, 현재 검증 목록에 존재하는 항목 우선)
  - 검색창 입력 시:
    1. 이미 로드된 지정 가능 목록 즉시 로컬 필터링
    2. 300ms 디바운스로 `searchGithubReviewers(repoUrl, query)` 호출하여 추가 검색 결과 표시
  - **주관식 차단**: 자유 입력 문자열을 그대로 추가/전송하는 경로 없음. 반드시 조회·검색 결과 리스트의 사용자 항목을 클릭해서 선택해야 `[Request Review]` 버튼 활성화!
  - `Also assign on GitHub` 체크박스 제거 (이제 GitHub 요청 자체가 기본 동작!)

---

### Batch 5 [P3 · 검증 · 성능 감사 · 문서 정리]: 테스트 · 성능 점검 · APP_MAP & Docs 정비

- **5-1. 자동화 테스트 (Rust + Frontend)**
  - Rust (`cargo test --manifest-path src-tauri/Cargo.toml --lib` & `cargo check`):
    - Mock HTTP 서버 기반 ETag `200` → `304 Not Modified` 캐시 적중 & Rate-Limit 헤더 파싱 테스트
    - `poller` 단위 테스트: Incoming 감지, 동일 SHA 중복 방지, 새 SHA Supersede, PR 종료/리뷰어 해제 시 자동 취소, Outgoing 리뷰 상태 매핑, Lookback 컷오프
    - `reviewers` 단위 테스트: `collaborators` → `403` 시 `assignees` 폴백, 본인 제외, 검색 결과 정규화
    - `reject` 단위 테스트: Gemini `--model` 통일, `--model gemini-3.1-pro-preview` 입력 정제, `gemini.cmd` 처리, `GEMINI_MODEL` env 생성
    - `remotes` 기존 Fork 테스트 7종 100% 통과 확인
  - Frontend (`npm run test` & `npm run build`):
    - `teamSettings.test.ts`, `teamReviews.test.ts`, `zenReviews.test.ts` 전면 업데이트
- **5-2. 성능 & 품질 체크**
  - 60초 ETag 폴링 시 `304` 응답 CPU/메모리/Rate-Limit 부담 확인 (프로세스 스폰 0회)
  - 모든 수정·신규 파일 900줄 미만 확인, Zero-Blur 유지, React `useMemo`/`React.memo` 점검
- **5-3. 문서 & 맵 동기화**
  - `APP_MAP.md` 전면 업데이트 (삭제된 Relay 파일·커맨드 제거, 신규 GitHub 폴링 모듈·커맨드·UI 인터페이스 반영)
  - `README.md` 및 `docs/` 가이드에서 Relay 설명 제거
  - `docs/test_results_2026-12-01_github_etag_review.txt` 테스트 리포트 작성
  - 7일 경과한 `docs/` plan 문서 5개(2026-11-24일자) `docs/history/`로 이동

---

## 4. 구현 전 더 좋은 아이디어 & 추가 제안 (검토 요청)

진행 전에 형님께서 함께 넣으면 좋을 만한 개선 포인트를 몇 가지 제안드립니다:

1. **최초 활성화 시 오래된 PR 폭주 방지 (Lookback 24h + 수동 시작 버튼)**
   - 자동 리뷰를 처음 켠 순간 몇 주 전에 요청된 PR 10개가 한꺼번에 워커를 띄우지 않도록, 기본 최근 24시간 내 업데이트된 요청만 자동 실행하고, 그 이전 요청은 Reviews 탭에 "수동 실행 대기"로만 표시해 원할 때 1클릭 시작할 수 있게 넣으면 안전합니다. *(계획에 기본 포함해 두었습니다 — 원치 않으시면 조정 가능합니다!)*
2. **최근 선택한 리뷰어 상단 고정 (레포별 즐겨찾기)**
   - 사내 레포에 Collaborator가 수십~수백 명일 때 매번 검색하지 않도록, 레포별로 최근 요청했던 팀원을 Reviewer Picker 최상단에 고정해 두면 2클릭으로 바로 리뷰 요청할 수 있습니다.
3. **웹/타 PC 중복 리뷰 자동 스킵**
   - 내가 이미 GitHub 웹에서 해당 커밋(`head_sha`)에 리뷰를 남겼다면 폴러가 이를 감지해 불필요한 AI 토큰 소비를 자동으로 건너뜁니다.
4. **PR 생성/리뷰 요청 직후 스마트 단축 폴링 (선택)**
   - 평소엔 60초 주기를 유지하되, 내가 리뷰 요청을 보낸 직후 3~5분간만 20초 간격으로 확인해 피드백 반영 속도를 높이고 이후 자동으로 60초로 복귀하는 옵션도 추가할 수 있습니다.
5. **설정 화면 "실제 실행 CLI 미리보기"**
   - `1순위 리뷰 AI CLI` + `모델명`을 입력하면 하단에 `gemini --model gemini-3.1-pro-preview -y ... (ENV: GEMINI_MODEL=gemini-3.1-pro-preview)` 형태로 실제 실행 커맨드를 바로 보여줘, 회사 환경에서 모델 적용 여부를 즉시 검증할 수 있습니다.

---

## 5. 검토 포인트 (Proceed 전 확인)

- **폴링 주기 기본값**: `60초` (설정에서 `30초~300초` 조절 가능)로 진행할까요?
- **리뷰어 최대 선택 인원**: 기존처럼 PR당 최대 2명 유지할까요, 아니면 제한 완화(예: 3~5명)가 좋을까요?
- **오래된 PR Lookback 안전장치(기본 24시간)**: 포함해서 진행해도 괜찮을까요?
- **Batch 1 → 5 순차 진행**: 승인(Proceed)해 주시면 **Batch 1부터 순서대로** 구현·검증하면서 단계별로 보고드리겠습니다!
