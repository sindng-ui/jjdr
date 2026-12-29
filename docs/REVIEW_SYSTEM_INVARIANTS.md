# JJDR 리뷰 시스템 내부 아키텍처 · 엣지케이스 · 불변식 마스터 지침 (`REVIEW_SYSTEM_INVARIANTS.md`)

> **Tier 1 상시 요약**: [important/review_guardrails.md](../important/review_guardrails.md) · **회귀 검증 게이트**: `npm run check:review`
> **연계 SSOT**: 사용자 UX 흐름 [UI_SCENARIOS.md](UI_SCENARIOS.md) (`S6-1`~`S6-7`, `S2-4`, `S2-5`, `S4-1`, `S5-4`, `S8-2`, `S9-4`) · 영속 스키마 [STATE_AND_PERSISTENCE_SCHEMA.md](STATE_AND_PERSISTENCE_SCHEMA.md) · 장애 플레이북 [FAILURE_MODES_AND_RECOVERY.md](FAILURE_MODES_AND_RECOVERY.md) · 파일/Export 맵 [backend_team.md](app_map/backend_team.md) / [frontend_team.md](app_map/frontend_team.md) · 성능 규칙 [important/performance_guidelines.md](../important/performance_guidelines.md)
> **영구 문서 원칙**: 파일명에 `plan`을 넣지 않아 7일 아카이브 대상에서 제외됩니다. 리뷰 버그·엣지케이스 수정 시 **이 문서의 해당 불변식과 자동 회귀 테스트를 함께 갱신**하세요.

---

## 문서 경계 (Anti-Overlap Contract) & 부분 읽기 라우팅

이 문서는 기존 문서와 **내용을 중복하지 않고** 오직 **내부 데이터 프로토콜 · 상태 판정 진리표 · 시계/리플리카/레이스 방어 이유(WHY) · 불변식(`R-INV-01`~`R-INV-16`) ↔ 테스트 매핑 · 함정(Pitfalls)**만 다룹니다.

| 작업 영역 (수정할 파일) | 먼저 읽을 섹션 |
| :--- | :---: |
| PC 역할 전환(`both`/`outgoing_only`/`receiving_only`), Review-Only 모드 분기 | **섹션 1** |
| GitHub/GHE 연결, Multi-Host ID 감지, 리모트/Fork 스캔, Search 자동 발견 | **섹션 2** |
| PR 본문 마커 v2, 리뷰 푸터 태그, 중복 요청 가드, 강제 재요청, HTTP 422/201 리뷰어 지정 | **섹션 3** |
| Outgoing PR 상태 판정(`Requested`/`Commented`/`Approved`/`ChangesRequested`), Read-Replica/시계 보정, Track B, Push 자동 재리뷰, 코멘트 알림 | **섹션 4** |
| Incoming 자동 리뷰 수신 필터, 동시성/스태거링, 3-Tier 라우팅/CLI 플래그, 완료 검증 5중 게이트, 10분 Auto-Ack | **섹션 5** |
| GitHub API Rate Limit(REST/GraphQL/Search 3-버킷), ETag 304 폴링, `pr-<N>-context.md`, 백오프 재시도 | **섹션 6** |
| 임시 Worktree 생성/삭제, 대형 레포 LFS/병렬 체크아웃, `sparse_checkout`, Zero-Project, Radar `(detached)` 방어, 재부팅 복구 | **섹션 7** |
| FE 스토어 동등성 비교, O(1) 구독 격리, 조건부 `nowMs` 틱, 상태 색상 통일 규칙 | **섹션 8** |
| 전체 불변식(`R-INV-01`~`R-INV-16`) ↔ 자동 회귀 테스트 1:1 매핑 & 자주 깨지는 함정 | **섹션 9** |

---

## 섹션 1 · 아키텍처 경계 & 3-Way PC 역할 계약 (`R-INV-01`)

### 1.1 `TeamReviewRole` 설정 조합 진리표 (`store/team_settings.rs`, `utils/teamSettings.ts`)

| `enabled` | `auto_review_paused` | `track_outgoing_prs` | 유효 역할 (`TeamReviewRole`) | Outgoing 폴링/Search `author:@me`/코멘트 알림 | Incoming 자동 리뷰 수신 | 수동 재-리뷰(`user_triggered`) |
| :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `false` | * | * | 비활성 (OFF) | 0-cost 스킵 | 중단 | 불가 |
| `true` | `false` | `true` | **`Both` (양방향)** | ON | ON | ON |
| `true` | `true` | `true` | **`OutgoingOnly` (요청 전용)** | ON | OFF (`enabled_since_ms` 재기준화) | **ON (허용)** |
| `true` | `false` | `false` | **`ReceivingOnly` (수신 전용)** | **0-cost 완전 격리** | ON | ON |

### 1.2 `receiving_only` (`track_outgoing_prs = false`) 0-Cost 격리 & 재활성화 규칙
- **왜 필요한가**: 전용 리뷰 머신에서 내 PR 코멘트 알림이 중복 팝업되고 불필요한 `author:@me` Search API + Outgoing 서브 리소스 폴링이 낭비되는 문제를 막기 위함입니다.
- **격리 불변식**:
  1. `poller_discovery.rs`는 `receiving_only` 시 `review-requested:@me`만 조회하고 `author:@me`를 생략해 Search API 호출을 50% 절감합니다(`outgoing_only`는 반대).
  2. UI(`ZenReviewsView`, `ReviewOnlyAppShell`)는 Outgoing 컬럼과 `[+ Request Review]` 버튼을 미마운트합니다.
  3. `useReviewCommentNotifier`는 `subscribe` 초입에서 0-cost 즉시 스킵하고 대기 중인 코멘트 팝업 큐를 즉시 비웁니다.
  4. `receiving_only → both/outgoing_only`로 복귀할 때는 **`shouldCompleteResumeRebaseline`**으로 첫 유효 폴링 스냅샷을 **조용히 재베이스라인**하여 과거 코멘트 알림 폭탄을 차단합니다.

### 1.3 Full Mode vs Review-Only Partial Mode (`app_mode`) 계약
- `app_mode == "review_only"`에서는 Radar/Queue/Zen/Companion/Living Pill/`useTrackBPrDetector`/파일인덱스를 비마운트합니다.
- 로컬 프로젝트가 0개이거나 Review-Only 모드이면 `allow_repoless_auto_review`가 자동 활성화됩니다.
- Review-Only에서 코멘트 수정 지시는 로컬 Worktree Quick Dispatch 대신 **클립보드 프롬프트 복사(`commentFixCopy.ts`)**로 분기되며, 1시간 타임아웃 모달(`AutoReviewTimeoutAlertModal`)은 `[Reviews 보기]` 버튼을 숨깁니다.
- Dock-Aware `+580px` 터미널 인스펙터(`ReviewTerminalInspector`)는 닫힘 시 30초 CSS-hidden 유예를 유지해 빠른 재오픈 0ms와 장기 RAM 회수를 동시에 보장합니다.

---

## 섹션 2 · GitHub/GHE 연결 · Multi-Host Identity · Remotes & Discovery (`R-INV-02`)

### 2.1 2단 Identity 프로브 & 다중 호스트 자동 폴백 (`identity.rs`, `identity_probe.rs`)
- **배경(WHY)**: 사내 GHE(`github.sec.samsung.net`, `ecodesamsung` 등) 멀티 로그인 환경에서 `gh api user` CLI 6초 타임아웃, 비인증 공용 IP 60회/시간 제한, 잘못된 이메일형 `github_id_override` 입력으로 `github_id_detect_failed`에 고착되던 장애를 근본 해결한 경로입니다.
- **불변식**:
  1. **1차 `GithubApiClient::fetch_authenticated_user_login` (`GET /user`, `30s`) → 2차 비대화형 `gh api user` (`12s`, `GH_PROMPT_DISABLED=1`, `stdin(null)`)**: 폴러와 `[Test GitHub Auth]`가 동일한 `reqwest` 경로를 공유합니다.
  2. **확정 오류 시 CLI 폴백 스킵 (`should_skip_cli_fallback`)**: 1차 HTTP 오류가 Rate Limit, `HTTP 401`, `Bad credentials`, `no github auth token found`이면 2차 `gh` CLI 스폰을 건너뛰어 시간·할당량 낭비를 막습니다.
  3. **다중 호스트 자동 순차 폴백 (`build_candidate_hosts`, 최대 4개)**:
     - `github_host_override`가 **명시된 경우** 절대 타 호스트로 폴백하지 않고 사용자 의도를 존중합니다.
     - `github_host_override`가 **비어 있을 때만** `hosts.yml`을 0ms 직독(`read_authenticated_gh_hosts_fast`)해 사내 GHE 호스트 우선 → `github.com` 순으로 폴백하며, 성공 시 진단 로그에 `github_host_fallback`·`github_id_recovered`를 기록합니다.
  4. **ID 감지 Rate Limit 백오프**: Rate Limit 에러로 ID 감지가 실패하면 폴러는 최소 `120s` 백오프를 적용해 `GET /user` 연타를 차단합니다.
  5. **구조화 진단 (`format_id_detect_failure_detail`, `<= 240`자)**: `invalid_id_override`, `host`, `tried`, `gh_hosts`, `host_override`, `cause`를 구조화 기록해 `reviewDiagnosticsHint.ts`가 한국어 해결 가이드를 정확히 매칭합니다.

### 2.2 멀티 리모트 스캔 & Zero-Project 자동 발견 (`remotes.rs`, `poller_discovery.rs`)
- **리모트 스캔**: 프로젝트별 1-pass 병렬 스캔(`10s` 타임아웃, 5분 TTL, 캐시 `MAX=64`), 개인 Fork 원본(`parent`) 캐시(`MAX=256`).
- **자동 발견 (`/search/issues`, 30 req/min 버킷)**:
  - 명시 감시 레포(`MAX_WATCHED_REPO_URLS = 32`) + 자동 발견(`MAX_DISCOVERED_REPOS = 32`).
  - 적응형 쿨다운: 레포 없음 FG `180s` (`DISCOVERY_COOLDOWN_EMPTY_MS`) / 레포 있음 FG `600s` (`DISCOVERY_COOLDOWN_WITH_REPOS_MS`) / BG `1,200s` (`DISCOVERY_COOLDOWN_BG_MS`).
  - **필수 불변식**: Search API 요청이 **실패해도 반드시 `last_run_ms`를 갱신**하여 60초 주기 폴러가 Search 30 req/min 버킷을 연타하지 않게 차단합니다.
  - **정리 불변식 (`merge_discovered_repos`)**: 예상된 모든 Search 쿼리가 HTTP 200 새 응답을 반환하면 `prev_cached`를 깔끔히 교체해 머지·종료된 레포가 영구 누적되지 않게 합니다.

---

## 섹션 3 · Marker v2 · Comment Footer · 중복 가드 & 강제 재요청 (`R-INV-03`, `R-INV-06`)

### 3.1 PR 본문 숨김 마커 v2 (`marker.rs`)
- 형식: `<!-- jjdr:auto-review {"v":2,"reviewers":[...],"sha":"...","ts":...,"reviewer_ts":{...},"reviewer_tiers":{...},"reviewer_sha":{...},"reviewer_force_ts":{...}} -->`
- **불변식**:
  1. 모든 리뷰어 ID는 `normalize_github_id`(소문자·공백/`@` 제거)로 정규화·중복 제거됩니다.
  2. **형제 리뷰어 비간섭**: 리뷰어 B를 추가·재요청·제거해도 리뷰어 A의 `reviewer_ts`, `reviewer_tiers`, `reviewer_sha`는 절대 변경되지 않습니다.
  3. **`fallback_marker` 시드 보존 (`upsert_jjdr_review_marker_full`)**: 작성자가 GitHub Web이나 `gh pr edit --body`로 PR 본문을 수정해 마커를 실수로 지운 경우에도 로컬 `AuthoredPrTracker`의 `fallback_marker`를 시드로 병합해 기존 형제 리뷰어·등급·시각을 잃지 않습니다.
  4. **`is_force_rerequest_for`**: `reviewer_force_ts[id] > 0`이고 `force_ts >= effective_ts_for(id) - 5_000`일 때만 `true`입니다.

### 3.2 리뷰 완료 메타 푸터 (`comment_footer.rs`)
- 완료된 GitHub 리뷰/이슈 코멘트 및 로컬 MD 하단에 `<!-- jjdr:review-meta -->`, `<!-- jjdr:review-sha <sha> -->`, `<!-- jjdr:review-tier <tier> -->`와 소요시간/모델 요약을 **멱등(idempotent)** 첨부합니다.
- 이 `review-sha`·`review-tier` 태그는 아래 **중복 요청 가드(`duplicate_guard.rs`)**와 **Outgoing 상태 판정(`poller_classifier.rs`)** 양쪽이 공통으로 참조하는 **단일 계약**입니다. 한쪽만 포맷을 바꾸면 즉시 불일치가 발생합니다.

### 3.3 중복 요청 가드 진리표 (`duplicate_guard.rs`)

| 조건 | 판정 (`partition_reviewers_for_request`) | 이유 (WHY) |
| :--- | :---: | :--- |
| 현재 `live_head_sha` + 동일 `requested_tier`에 완료된 리뷰/SHA 태그 코멘트 존재 | **스킵 (`skipped_already_reviewed`)** | 동일 커밋·동일 등급 중복 AI 토큰 낭비 차단 |
| 새 커밋 Push (`live_head_sha` 변경) | **허용 (`allowed`)** | 신규 변경분 재-리뷰 필수 |
| 동일 커밋이지만 명시적 등급 변경 (예: `Medium → High`) | **허용 (`allowed`)** | 상위 모델 정밀 재검토 의도 존중 |
| 본문 마커 유실 + 기존 리뷰에 `review-tier` 태그 없음 + 요청이 `Medium` | **스킵** | 레거시 리뷰를 `Medium`으로 간주해 중복 차단 유지 |
| 본문 마커 유실 + 기존 리뷰에 `review-tier` 태그 없음 + 요청이 `High`/`Low` | **허용** | 명시적 티어 승격/변경이 구버전 무태그 리뷰에 막히지 않게 보장 |
| 기존 리뷰/코멘트 시각 `< marker_req_ts - 5_000` (`after_current_marker_req`) | **허용** | 이전 티어 승격/재요청 실행이 실패해 코멘트를 못 남긴 경우 재시도 허용 |
| 리뷰어가 짧은 일상 댓글만 남김 (예: `"잠시 뒤 볼게요!"`, `review-sha` 태그 없음) | **허용** | 비-리뷰 일상 댓글이 정상 요청을 오차단하는 문제 방지 |
| `PENDING` 또는 `DISMISSED` 리뷰만 존재 | **허용** | 미제출 드래프트·기각 리뷰는 완료 증거가 아님 |

### 3.4 15초 TTL 강제 재요청 프로토콜 (1회성 수락 · 무한루프 차단)
1. 중복 가드로 스킵되면 UI(`useForceRerequestOffers`)가 15초 TTL `[강제 재요청]` 오퍼를 노출합니다.
2. 사용자가 클릭하면 `force: true`로 전송 → `upsert_jjdr_review_marker_full(..., force=true)`가 `reviewer_force_ts[id] = req_ts`를 기록합니다.
3. 수신측 `extract_incoming_request_for_me`가 `force_rerequest = true`를 추출하고, `decide_incoming_job_action_with_force`는 **기존 완료 잡의 `requested_at_ms`보다 새로운 `ts`일 때 딱 1회** `AcceptSameShaRerequest`로 수락합니다.
4. 처리 후 잡의 `requested_at_ms`가 해당 `t2`로 갱신되면, 다음 60초 폴링에서 동일 `t2`가 다시 들어와도 **`SkipAlreadyHandled`**로 차단되어 **절대 무한루프가 발생하지 않습니다.**

### 3.5 리뷰어 지정 안전 게이트 (`author_assign.rs`, `github_api_mutations.rs`)
- **Draft/Closed 사전 차단 (`ensure_pr_is_open`)**: 변이 API 호출 전에 `state != "open"` 또는 `draft == true` PR을 거부합니다.
- **본인 및 PR 작성자 제외 (`filter_out_pr_author`)**: 타인 PR에 리뷰 요청 시에도 PR 작성자 본인과 현재 로그인 사용자(`github_id_override` 최우선)를 후보·요청 목록에서 제거합니다.
- **HTTP 422 부분 폴백 (`assign_reviewers_with_partial_fallback`)**: 다중 리뷰어 배치 `POST /requested_reviewers`가 422를 반환하면 1명씩 개별 재시도하여 유효 리뷰어만 지정하고, 실패한 리뷰어를 제거한 마커로 PR 본문을 정합 재기록 + 경고 토스트(`@outsider 지정 실패`)를 노출합니다.
- **HTTP 201 사일런트 미반영 검증 (`request_pr_reviewers_with_verify`)**: GitHub/GHE가 201을 주면서 응답 `requested_reviewers` 배열에서 특정 리뷰어를 조용히 누락한 경우 `unconfirmed` 경고와 진단(`github_reviewer_not_in_requested`)을 기록합니다(단, 빈 `{}` 응답은 하위 호환 유지).

---

## 섹션 4 · Outgoing PR 추적 · 12종 상태 진리표 · Read-Replica/시계 방어 (`R-INV-04`, `R-INV-05`)

### 4.1 Outgoing 상태 판정 진리표 (`poller_classifier.rs`, `poller_status_tests.rs`)

> 핵심 상수: `REREVIEW_SAME_SHA_GRACE_MS = 2_000` · `AUTHORED_REQUEST_LAG_GRACE_MS = 180_000` · `CLOCK_SKEW_GRACE_MS = 5_000` · `FORMAL_VERDICT_FOOTER_EDIT_GRACE_MS = 15_000` · `UNTAGGED_COMMENT_PR_SYNC_GRACE_MS = 15_000`
> **의도적 정책 (`S5` — 짧은 코멘트 잡담 필터링 금지)**: 짧은 1줄 코멘트도 중요한 리뷰 피드백일 수 있으므로 분류기(`poller_classifier.rs`)는 이슈 코멘트를 길이로 필터링하지 않고 전부 `Commented`로 반영합니다. 동시에 `R-INV-06`(`duplicate_guard.rs`)은 짧은 무태그 댓글이 정상 재요청을 오차단하지 않도록 그대로 유지합니다.

| 시나리오 | GitHub 상태 (`requested_reviewers`, `reviews`, `comments`, `pr.updated_at`, `head.sha`) | 기대 판정 | 핵심 방어 메커니즘 |
| :---: | :--- | :---: | :--- |
| **S1** | 인라인/단건/GHE `COMMENTED` 제출 후에도 GitHub가 `bob`을 `requested_reviewers`에 남겨둠 (`sha_v1` 일치) | **`Commented`** | `sticky_commented_review` — `Requested` 덮어쓰기 차단 |
| **S2** | S1 이후 작성자가 새 커밋 `sha_v2` Push (Re-req 미클릭) | **`Requested`** | `commit_id != head.sha` → 새 커밋 대기 복귀 |
| **S3** | S1 이후 작성자가 동일 `sha_v1`에서 jjdr `Re-req` 클릭 (`marker_ts` 상승) | **`Requested`** | `submitted_at < marker_ts - 5s` → 새 라운드 대기 |
| **S4** | 마커는 `sha_v1`, `sha_v2` Push 후 리뷰어가 `<!-- jjdr:review-sha sha_v2 -->` 이슈 코멘트 게시 (`requested_reviewers` 잔존) | **`Commented`** | `duplicate_guard`와 100% 정합 — SHA 태그 일치 인식 |
| **S5** | S4 이후 리뷰어가 1분 뒤 무태그 짧은 댓글(`"추가 확인 완료!"`) 추가 | **`Commented`** | `has_head_sha_evidence` 단조 보존 — 후속 댓글에 깨지지 않음 |
| **S6** | S4 이후 작성자가 `sha_v3` Push (또는 구 `sha_v1` 태그 코멘트가 `sha_v2`에 존재) | **`Requested`** | 구 SHA 태그는 절대 현재 커밋에 sticky 불가 (기존 `ChangesRequested`도 덮지 않음) |
| **S8** | `APPROVED` / `CHANGES_REQUESTED` 제출 직후 `/pulls` 스냅샷이 동일 초 또는 푸터 편집(+15s 이내)이며 `bob`이 아직 `requested_reviewers`에 잔존 / 동일 라운드 정식 판정 후 추가 코멘트 등록 | **`Approved` / `ChangesRequested`** (최신 `updated_ms` 갱신) | `stale_pr_snapshot` `verdict_ts + 15s >= updated_ms` + `verdict_ts` 분리로 상태 유지·경과시간/알림 최신화 |
| **S9** | S8 이후 작성자가 GitHub Web에서 수동 Re-request 클릭 (`pr.updated_at > verdict_ts + 15s`, 마커 `ts` 미변경) | **`Requested`** | `verdict_ts + 15s` 초과 시 Web 수동 재요청 정상 존중 |
| **S10** | `CHANGES_REQUESTED` → jjdr `Re-req` → `COMMENTED` 제출 (`requested_reviewers` 잔존) | **`Commented`** | 재요청 이후 신규 라운드 코멘트 정확 반영 |
| **S11** | 첫 jjdr 요청 이전(`submitted_at < marker_ts - 5s`)의 사전 수동 `COMMENTED` 존재 | **`Requested`** | 요청 전 코멘트를 현재 라운드 완료로 오판 차단 |
| **S12** | `APPROVED` 후 `DISMISSED` 되고 `bob`이 `requested_reviewers`에 재추가됨 | **`Requested`** | 최신 비-PENDING 상태가 `DISMISSED` → 대기 복귀 |
| **Edge (S2/S4/S6/S7/S15/S16)** | 형제 활동 시 대기 `updated_ms` 비오염(`S2`) · Push 후 15s 내 무태그 댓글 유지(`S4`) · 구 SHA 정식 판정 위 무태그 이슈 댓글은 판정 보존+`ts` 갱신(`S6`) · Push 자동 `Requested` 복귀 시 `requested_at_ms = Push 시각`(`S7`) · 180s 만료 후 구 판정 비부활(`S15`) · `commit_id: None` 고아 리뷰 `after_marker` 판별(`S16`) | 각 기대 상태 | 형제 비간섭 · 푸터/동기 유예 · 미확인 힌트 유지 · `has_unrequested_new_commit` 계산 |
| **Legacy/Skew** | 레거시 마커 `ts == 0` + `head_sha` 일치 코멘트 / Step 3 180s 유예 내 리뷰 시각이 `marker_ts`보다 2초 앞섬(5s 시계 오차 내) | **`Commented`** | `ts == 0` 하위 호환 & Step 3 시계 오차 강등 차단 |

### 4.2 Read-Replica 180초 단조 보호 & 정식 판정 단건 자가 치유 (`authored_tracker.rs`, `poller_authored.rs`)
- **왜 필요한가**: GitHub/GHE에서 `PATCH /pulls/{N}` + `POST /requested_reviewers` 직후 `GET /pulls` 목록 엔드포인트가 구버전 Read-Replica 응답을 2~30초간 돌려주어 방금 누른 `Re-req`가 이전 `Commented`로 원복되거나 `Requested`에 고착되는 현상이 발생합니다.
- **불변식**:
  1. `AuthoredPrTracker::sync_from_marker`는 로컬에 더 최신인 `reviewer_ts`/`reviewer_tiers`가 있으면 구 마커로 **절대 역행 덮어쓰기하지 않습니다**(180초 창 단조 보호).
  2. `merge_body_marker_with_recent_tracker_with_pr_state`가 본문 마커 지연을 감지하면 최신 로컬 타임스탬프로 병합하고 단건 `fetch_pr_detail` 자가복구를 트리거합니다(단 `pr.updated_at > tracked_ts + 5s`이고 본문 마커·`requested_reviewers` 모두에서 사라진 리뷰어는 타 PC 취소로 판별해 부활 차단).
  3. 재요청 시 `clear_pr_poll_cooldowns`로 해당 PR의 쿨다운을 즉시 초기화하고, `compute_effective_request_ts`는 `+2s` 마진·낙관적 `updated_at` 서버 현재 시각 캡핑을 적용하며, `schedule_delayed_verify_poll`은 버스트 내 누적된 모든 PR(`pending_verify_prs`, `MAX=32`)의 ETag를 일괄 정리합니다. `authored_mutation_gen` + `merge_concurrent_optimistic_authored`로 폴링 중 낙관적 변경 유실을 차단합니다.
  4. **0-낭비 정식 판정 자가 치유 (`has_formal_review_still_in_requested` · `should_fetch_formal_pr_detail`)**: `APPROVED`/`CHANGES_REQUESTED` 정식 판정(`sub_ts + 15s >= pr_updated_ms`)이 `requested_reviewers`에 잔존할 때만 단건 `fetch_pr_detail`을 호출합니다. 인라인 `COMMENTED`에는 **절대 발동하지 않으며**, `last_review_detail_fetch` (`FormalDetailFetchState`, `MAX=128`)는 1초 리플리카 지연 잔존 시 **60초 쿨다운으로 최대 3회까지 유계 재시도**하고 해소 즉시 영구 종결(`attempts = u8::MAX`)합니다. `has_unconfirmed_marker_reviewer`는 현재 라운드(`ts >= marker_ts - 5s`) 리뷰/코멘트만 인정합니다.
  5. `reconcile_missing_authored_prs`는 `/pulls`가 304 캐시 응답일 때 `pulls_fresh = false`를 전달해 잘못된 삭제를 차단하며, Page-2+ 완료 PR도 12m(FG)/20m(BG) 주기로 ETag 304 서브 리소스를 확인해 후속 코멘트 누락을 막습니다.
  6. `is_outgoing_pr_snapshot_changed_with_marker`는 마커 소속 리뷰어 기준으로 `head_sha`, `updated_at`, `requested_reviewers` 변동만 감지해 비-jjdr 수동 리뷰어·잔존 `Commented` 오탐 API 낭비를 차단하고, `cache_warm`은 `reviews_cache`와 `issue_comments_cache` 워밍을 함께 확인합니다.
  7. **Incoming `gh pr comment` 중복 차단 (`has_already_commented_sha_since`)**: `poller.rs`는 `/reviews` 미일치 & `!force_rerequest` 시 ETag 304 `/issues/comments`에서 현재 `head_sha`의 `<!-- jjdr:review-sha -->` 코멘트를 추가 검사해 타 PC/저널 축출 후 중복 실행을 차단합니다.

### 4.3 Outgoing 클라이언트 훅 경계 조건
- **`useReviewCommentNotifier`**: `authoredReviewsLoaded` 부팅 레이스 가드(초기 로드 전 알림 억제) + `localStorage` 영속 `notifiedHighWater`로 재실행/플랩 중복 팝업 차단 + 신규 코멘트/판정 감지 시 `undismissAuthoredReviewByPr`로 숨김(`×`) 처리된 카드를 목록에 자동 복귀.
- **`useTrackBPrDetector`**: 임시 자동 리뷰 워크트리와 `review_only` 모드는 스킵, `gh pr create` 감지 후 `inspectPrForReviewRequest` 3단 검증(`내 PR`·`OPEN`·`Non-Draft`), `prompted_pr_keys.json` 최대 500건 FIFO 영속화.
- **`useAutoRerequestWatcher`**: 예약 0건 시 0-cost 스킵, 2시간 TTL / 최대 30건 상한(`autoRerequest.ts`), PR 단위 다중 리뷰어 그룹핑, AI `done` 시 로컬 미Push 상태(`inspectWorktreePushStatus`)를 감지해 안내.

---

## 섹션 5 · Incoming 자동 리뷰 파이프라인 · 완료 검증 5중 게이트 · 10분 Auto-Ack (`R-INV-07`, `R-INV-08`)

### 5.1 수신 진입 파이프라인 순서 (`orchestrator.rs`, `jobs.rs`, `reject.rs`)
1. **서버 시계 보정 컷오프 (`enabled_since_ms`)**: `cutoff_server_ms = local_cutoff_ms + server_clock_offset_ms`로 보정해 리뷰어 PC 시계가 GitHub 서버보다 빨라 신규 요청이 드롭되는 버그를 차단합니다.
2. **영속 베이스라인 (`AutoReviewBaselineStore`)**: `BASELINE_CLOCK_SKEW_GRACE_MS = 5_000` 유예로 활성화 이전 구 PR 폭주 차단.
3. **로컬 취소/삭제 (`DismissedReviewStore`, `MAX=500`)**: 사용자가 취소한 PR이라도 **이후 더 최신 시각의 명시 재요청**이 오면 자동 허용합니다.
4. **중복/강제 판정 (`decide_incoming_job_action_with_force`)**: 동일 SHA·동일 티어 완료 건은 `SkipAlreadyReviewedSameSha`, 새 `force_rerequest` 타임스탬프는 1회 `AcceptSameShaRerequest`, 이미 처리된 `ts`는 `SkipAlreadyHandled`.
5. **Layer-2 로컬 필터 (`evaluate_layer2_reject`)**: Closed/Merged/Draft, 제외 라벨, 제외 브랜치 Glob, 허용/차단 작성자, 제외 프로젝트, 큐 상한 검사.
6. **Stale-SHA Supersede (`find_superseded_request_ids`)**: 동일 `(repo_url, pr_number)`에 더 최신 `head_sha`가 도착하면 구 SHA 대기/실행 잡을 중단하고 교체합니다.

### 5.2 동시성 · 스태거링 · 3-Tier 라우팅 & 필수 CLI 플래그 (`launcher.rs`, `lifecycle.rs`, `reject.rs`)
- **동시성 상한**: 글로벌 `1..=6` · 프로젝트당 `1..=6` (기본 `3/3`). REST 잔여량 `<500`이면 동시 실행 상한을 자동으로 **1개**로 축소하고, 다중 런치 시 **6초 스태거링**으로 `gh` 버스트를 분산합니다.
- **수동 우선**: `user_triggered == true` 수동 재-리뷰는 `Receiving OFF` (`auto_review_paused`) 상태에서도 `pick_next_queued_job_filtered(..., user_triggered_only=true)`로 실행을 보장합니다.
- **비동기 런치 & 취소 체크포인트**: `handle_incoming_review`는 `launch_job`을 `spawn`으로 격리해 단일 PR fetch 지연이 이벤트 루프를 막지 않게 하며, 워크트리 생성 전/후·터미널 실행 전 3단계에서 `is_job_still_active_for_launch`를 검사해 취소·대체된 잡의 고아 워크트리를 즉시 회수합니다.
- **절전 방지**: 진행 중인 자동 리뷰가 있으면 `sync_review_keep_awake`로 `SystemSleepGuard`를 자동 유지합니다.
- **필수 CLI 안전 플래그 보존**:
  - Codex CLI 기본 자동 리뷰 및 일반 자율 세션은 Inline 모드 `codex --no-daemon --no-alt-screen --approve-for-me`를 사용합니다(안전모드 `autonomous: false`는 `codex --no-daemon --no-alt-screen` 유지). 3-Tier 설정(`store/team_settings.rs::sanitize_all_model_tiers`, `teamSettings.ts::sanitizeCodexTierCliOptions`)과 실행 최종 방어선(`assemble_auto_review_argv`) 모두에서 `codex`의 `--dangerously-*` 플래그를 `--approve-for-me`로 강제 교체하며 `--no-daemon`과 `--no-alt-screen`을 보존합니다(Claude/Agy의 `--dangerously-skip-permissions`는 절대 변경 금지).
  - 사용자가 `cli_options`를 커스터마이징해도 `assemble_auto_review_argv`가 `codex --no-daemon --no-alt-screen`과 `agy -i <prompt>`를 강제 보존합니다.
  - Zero-Project `gh_only` 비-Git 워크스페이스에서는 `ensure_non_git_workspace_cli_flags`가 `codex --skip-git-repo-check`를 자동 주입합니다.
  - 프롬프트/넛지 전송(`dispatchQuickReply`)은 반드시 `sendTerminalText` 후 `sendTerminalKeys(..., ["enter"])`를 전송합니다.

### 5.3 완료 검증 5중 게이트 (`completion.rs`, `monitor.rs`, `launcher.rs`)
> **절대 원칙**: GitHub PR 리뷰 또는 이슈 코멘트 등록이 실제로 확인되지 않은 자동 리뷰는 **절대 `ReadyForAck`/`Acked`로 전이하거나 임시 Worktree를 삭제하지 않습니다.**

1. **Gate 1 — 런칭 시점 베이스라인 스냅샷 (`baseline_review_ids`, `baseline_comment_ids`)**: `launch_job` 직전에 내가 이미 남긴 리뷰/코멘트 ID 목록을 저장하고, 완료 검증(`find_latest_gh_*_evidence_excluding`)에서 제외합니다. 이를 통해 2차 재-리뷰나 티어 업그레이드가 10초 만에 크래시해도 1차 코멘트를 거짓 성공으로 오판하는 버그를 원천 차단합니다.
2. **Gate 2 — 엄격 무캐시 조회 (`fetch_pr_reviews_uncached_strict`)**: 완료 검증은 ETag/stale 캐시를 우회하며, 오류 시 `resolve_pr_reviews_fetch_error(false, ...)`가 **절대 stale `vec![]`를 반환하지 않고 `Err`를 반환**합니다.
3. **Gate 3 — 조기 완료·좀비·시계 유예**: `MIN_LIVE_DONE_AGE_MS = 4_000` (기동 직후 idle/done 스파이크 무시), `ZOMBIE_MISSING_TERMINAL_SECS = 10`, `EVIDENCE_TIME_MARGIN_MS = 30_000` (`review_started_ms` 기준 앵커링).
4. **Gate 4 — `PENDING` 드래프트 & `CommentMissing` 복구 루프**:
   - 미제출 `PENDING` 드래프트 리뷰(로컬 MD 유무 무관)는 작성자에게 보이지 않으므로 `classify_terminal_outcome_with_draft`가 **`CommentMissing`**으로 분류합니다(하급 LLM Fallback 중복 실행 금지!).
   - `CommentMissing` 감지 시 `COMMENT_MISSING_GRACE_SECS = 8` 유예(`idle_gh_check_backoff`에 잔여 유예를 설정해 2초×4연타 대신 1회 확인) → 라이브 터미널에 **1회 자동 코멘트 제출 넛지**(25초 쿨다운) → 끝내 미등록 확정 시 **`Failed` (`completion_evidence = "gh_missing"`)**로 전환하되 **Worktree를 보존**해 사용자가 `[터미널 보기]`로 직접 확인/제출할 수 있게 합니다.
   - 수동 `ack_job` 호출 시에도 `ReadyForAck`가 아니면 GH 증거를 실시간 재조회해 미등록 시 에러로 삭제를 거부합니다.
5. **Gate 5 — 무인 정체 & 1시간 타임아웃**: `StuckPreviewTracker`(`STUCK_PREVIEW_IDLE_SECS = 600s`, `MAX=128`, 10분 쿨다운)가 FNV-1a 프리뷰 해시 무변화를 감지하면 `mark_preview_force_recheck` + `stalled` 진단을 기록하고, 코멘트 미등록 상태로 1시간 경과 시 최상위 `AutoReviewTimeoutAlertModal`(`z-[105]`)을 띄웁니다.

### 5.4 10분 자동 확인 (`auto_ack.rs`, `orchestrator.rs`)
- **자격 조건 (`is_auto_ack_eligible`) — 5가지 모두 만족 필수**:
  1. `ack_teardown_mode`가 `"on_ack"`(기본) 또는 `"immediate"` (`"manual"`은 **절대 제외**)
  2. `phase == ReadyForAck`
  3. `review_verified == Some(true)`
  4. `completion_evidence`가 `"gh_and_md"` 또는 `"gh_only"` (`"md_only"`, `"gh_missing"`, `None` **절대 제외**)
  5. `cleanup_stage.is_none()`
- **기준 시각**: `ready_for_ack_since_ms.unwrap_or(updated_ms)` + `READY_FOR_ACK_AUTO_ACK_DELAY_MS` (`600,000ms` = 10분).
- **열람/작업 중 자동 유예**: 사용자가 해당 터미널을 드로어/인스펙터에서 보고 있거나(`AttachedTerminalChecker`) 후속 `working` 중이면 자동 확인을 10분 유예합니다.
- **0% CPU 스케줄링**: `next_due_auto_ack_delay_ms`가 대기 대상 없을 시 `None`을 반환해 이벤트 루프가 0% CPU로 대기하며, 실행은 비블로킹 `AtomicBool` 가드로 보호됩니다.

---

## 섹션 6 · GitHub API Rate Limit 5단계 방어 & 0-Waste ETag 폴링 (`R-INV-09`)

### 6.1 3-버킷 완전 격리 (`github_api.rs`, `rate_limit.rs`)
- **동시성·타임아웃**: `GithubApiClient` `Semaphore(3)` 동시 요청 캡, `connect = 10s`, `timeout = 30s`, ETag 캐시 `MAX = 512`.
- **REST / GraphQL / Search 버킷 분리**:
  1. `should_update_primary_rate_limit`로 Search API(30 req/min) 헤더가 Primary REST(5,000 req/hr) 잔여량을 오염시키지 못하게 격리합니다.
  2. 5분마다 0-quota `GET /rate_limit` 프로브로 REST `core` + `graphql` 잔여량을 동시 감시합니다(GHE에서 `limit == 0`으로 내려오는 미사용 버킷은 무시).
  3. **GraphQL 고갈 격리**: GraphQL 버킷이 고갈되어도 신규 AI 워커(`gh` CLI 사용) 런치만 보류하고, **REST 폴링과 완료 검증은 정상 계속 동작**합니다.
- **Circuit Breaker**: HTTP `429` 또는 `403`(잔여량 0 또는 rate-limit 본문) 시 `parse_rate_limit_block`이 `Retry-After` 또는 `X-RateLimit-Reset + 2s`를 `[5s, 15m]`으로 클램핑(헤더 누락 시 `60s`)해 즉시 단락합니다.

### 6.2 적응형 폴링 · 0-Waste Sync · 로컬 컨텍스트 사전 생성
- **적응형 폴링 (`compute_adaptive_poll_interval_with_load_secs`)**:
  - Circuit Breaker 활성 시 최우선 대기(`<= 900s`)
  - BG 모드 `>= 120s`, 실제 작업 중(`working`/`running`) AI 워커 `>= 4`개 시 `>= 120s` 양보
  - REST 잔여량 `<1500 → 120s`, `<500 → 180s`, `<200 → 300s`, `<=50 → reset (180..600s)`
- **미변경 304 PR 서브 리소스 쓰로틀**: 대기 중 FG `3m` / BG `6m`, 완료 PR FG `12m` / BG `20m`. 이미 처리된 Incoming PR은 `handled_incoming_checker`로 `/reviews` 호출 0회 스킵. `list_my_open_prs`는 폴러 캐시(25s/90s 적응 TTL)를 재사용합니다.
- **수동 `[Sync]` 계약**: 일반 클릭 및 `Ctrl+R`은 항상 `pollGithubReviewsNow(false)`로 **ETag 304(0 할당량)**를 유지합니다. 캐시/리플리카 불일치 비상 탈출구로만 **`Shift+클릭`**(`true`)을 제공하며 `reset_manual_sync_cooldowns`가 `last_review_detail_fetch`·`last_authored_force_refresh`까지 일괄 초기화합니다.
- **사전 컨텍스트 생성 (`pr_context.rs`)**: 로컬 체크아웃 시 폴러 캐시 + 검증된 base-SHA/remote diff로 `.jjdr-review/pr-<N>-context.md`(**48KB 상한**, PR 본문 8KB, 리뷰/코멘트 각 20건·1,500자 캡)를 0-API로 미리 작성하고 AI에게 로컬 git 우선·최종 제출 1회만 `gh` 사용하도록 소프트 힌트를 주입합니다(`gh` 폴백 허용).

### 6.3 GitHub Rate Limit vs AI LLM 쿼터 정밀 분리 & 리셋 인지 백오프 (`reject.rs`, `retry.rs`, `monitor.rs`)
- **치명적 함정 방지**: AI 터미널 출력에 GitHub REST/GraphQL/`gh` Rate Limit 에러가 찍혔을 때 이를 AI LLM 쿼터 소진으로 오인하면 **하급 LLM으로 잘못 Fallback되어 같은 GitHub 403/429를 또 때리는 악순환**이 생깁니다.
- **불변식**:
  1. `detect_quota_exhausted`는 `is_github_api_rate_limit_text` 패턴을 명시적으로 제외합니다.
  2. `monitor.rs`가 `detect_github_rate_limit_in_terminal`을 감지하면 하급 Fallback 대신 **기존 터미널을 반드시 종료·정리**한 뒤 `compute_rate_limit_aware_retry_delay_secs`로 리셋 시각(`blocked_until_ms`/`reset_ms` + `5s`, `[60, 900]s` 클램핑)과 지수 백오프(`1분 → 3분 → 10분`, `MAX_TRANSIENT_LAUNCH_RETRIES = 3`) 중 더 안전한 쪽을 택해 자동 재시도합니다.
  3. 영구 오류(401, 404, auth 실패, 잘못된 remote, `hc binary not found`)는 `is_transient_launch_error == false`로 즉시 실패 처리하고, OS 잠금 해제/절전 복귀 시 `expedite_pending_retries_on_system_wake`가 백오프 대기 잡을 `3s` 후로 앞당깁니다.

---

## 섹션 7 · 임시 Worktree · 대형 레포 · Sparse Checkout · Zero-Project & 복구 (`R-INV-10`, `R-INV-11`)

### 7.1 비대화형 Git & 작업별 타임아웃 분리 (`git/process_tree.rs`, `git/inspect.rs`, `git/worktree.rs`, `git/pr_worktree.rs`)
- 모든 git 서브프로세스는 `stdin(null)`, `GIT_TERMINAL_PROMPT=0`, `GCM_INTERACTIVE=never`, `kill_on_drop(true)` + **Windows Job Object(`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`, `taskkill /F /T /PID` 폴백) 프로세스 트리 정리(`process_tree.rs`)**를 강제합니다(자격증명 프롬프트 hang 및 타임아웃 후 좀비 git/필터 프로세스·`.git/index.lock` 잔존 원천 차단).
- 같은 레포의 동시 `fetch`/`worktree add`는 사용자 워크트리 생성과 자동 리뷰가 공유하는 **`repo_git_mutation_lock`**(유휴 32개 초과 시 prune, `remove_worktree` 롤백은 미획득으로 데드락 차단)으로 직렬화해 `.git/FETCH_HEAD`·`index.lock` 경합을 차단합니다.
- **작업별 타임아웃**: 백그라운드 폴링 `run_git = 20s` / 원격 목록 `10s` / `PR_FETCH_TIMEOUT = 90s` / 사용자 워크트리 생성·보조·복구·`terminal.run` RPC = **`180s`** (`USER_WORKTREE_ADD_TIMEOUT`, `WORKTREE_AUX_GIT_TIMEOUT`, `WORKTREE_RECOVERY_CHECKOUT_TIMEOUT`, `TERMINAL_RUN_RPC_TIMEOUT`) / `PR_WORKTREE_ADD_TIMEOUT = 180s` / `BOOTSTRAP_COMMAND_TIMEOUT = 300s`.
- **대형 레포·HDD 최적화**:
  - `cat-file -e <sha>^{commit}` 로컬 fast-path로 이미 있는 커밋은 네트워크 fetch 스킵.
  - `should_try_sha_fallback`: timeout/network/auth/lock 실패 시 중복 `<sha>` fallback fetch 금지(90초×2 낭비 차단).
  - `build_detached_worktree_add_args` / `build_fast_checkout_args`: `gc.auto=0`, `maintenance.auto=0`, `filter.lfs.smudge=`, `filter.lfs.process=`, `filter.lfs.required=false`, SSD `checkout.workers=0` (HDD 감지 시 `checkout.workers=1`), `submodule.recurse=false`를 항상 유지합니다.

### 7.2 워크트리 격리 Sparse Checkout (`git/sparse_checkout.rs`)
- **상수**: `AUTO_SPARSE_DIR_FILE_THRESHOLD = 2_500`, `MAX_SPARSE_EXCLUDE_PATHS = 32`, `TREE_INSPECT_TIMEOUT = 180s`, `SPARSE_CONFIG_TIMEOUT = 180s`.
- **안전 불변식**:
  1. `normalize_sparse_exclude_path`는 `..`, 선행 `-`, 제어문자, 와일드카드(`* ? [ ] ! : " '`), 200자 초과 경로를 거부합니다.
  2. `detect_large_unchanged_dirs`는 **PR diff에서 단 1개 파일이라도 변경된 1·2레벨 디렉터리(및 그 상위 폴더)는 절대 제외하지 않습니다.**
  3. `sparse-checkout` 설정은 오직 **임시 리뷰 워크트리 내부에만 격리 적용**되며 메인/개발 워크트리를 절대 건드리지 않습니다.

### 7.3 Radar `(detached)` 근본 방어 & Worktree 하드닝 (`projects.rs`, `orchestrator.rs`, `launcher.rs`, `lifecycle.rs`, `pr_worktree.rs`, `worktree.rs`, `worktree_recovery.rs`, `jobs.rs`, `recovery.rs`)
1. **삭제 성공 시 메타 제거 & `save_ui_state` 덮어쓰기 차단**: `lifecycle.rs`는 실제 워크트리 디렉터리 삭제가 성공했을 때만 `worktree_meta`를 제거합니다(실패 시 `cleanup_stage = "delete_failed"` + 메타 유지). `projects.rs::merge_ui_state_preserving_auto_review_meta`가 프론트 2초 디바운스 `save_ui_state` 스냅샷에 누락된 백엔드 자동 리뷰 `worktree_meta`를 보존해 메타 증발 레이스를 원천 차단합니다.
2. **생성 직후 0ms 메타+잡 발행**: `orchestrator.rs::save_worktree_meta`가 `update_worktree_meta` 직후 0-git 경량 이벤트 `jjdr:team-worktree-meta-updated`를 즉시 발행해 FE `useHerdrSync.ts`가 0ms 반영하며, 45초 `gitTimer`도 순수 RAM `getWorktreeMeta()`를 함께 동기화합니다. `launcher.rs`는 `create_worktree_for_job` 직후 메타+잡을 즉시 발행하고 FE `isSameAutoReviewJobs`가 `worktree_path` 변화를 감지합니다.
3. **부분 생성 즉시 롤백 & `locked initializing` 해소**: `pr_worktree.rs`·`worktree.rs`(일반 `USER_WORKTREE_ADD_TIMEOUT = 180s` + `checkout.workers=0`)는 실패/타임아웃 시 `git worktree unlock` + `remove_worktree(force=true, --force --force)` + `worktree prune`으로 즉시 롤백합니다. `parse_worktree_porcelain`은 UI 목록에서 `locked initializing` + null OID(`0000...`) 임시 항목을 필터링하되 `list_worktree_paths_only`(`include_initializing=true`)는 유지해 고아 청소기가 크래시 잔존물을 제거할 수 있게 합니다.
4. **저널 FIFO 축출 보호 & 동적 상한**: `jobs.rs`는 `worktree_path` 또는 `cleanup_worktree_path`를 보유한 잡을 `MAX_ACKED_HISTORY(100)`/Failed(50) FIFO 축출에서 보호합니다. 디스크 워크트리 상한은 `effective_auto_review_worktree_cap(global) = (global.clamp(1, 6) + 6).clamp(10, 16)`입니다.
5. **3분 주기 고아 청소 & 통합 표시·분리 HEAD 복구**: `orchestrator.rs`/`recovery.rs`는 `team.enabled || !jobs.is_empty()`일 때만 3분(`180s`) 주기로 `min_age_secs = 120` 이상 고아 워크트리를 정리하고, 로컬 고아 제거 시 `jjdr:team-worktree-removed`를 즉시 발행합니다. FE `resolveWorktreeDisplay`(`worktreeDisplay.ts`)가 Radar 행·Glance Stage·컨텍스트 메뉴 전체에서 자동 리뷰 `(detached)` 노이즈를 제거하고, `worktree_recovery.rs`가 리베이스 중(`rebase-merge`/`rebase-apply`) 브랜치를 복원하며 일반 Worktree의 실제 분리 HEAD에는 원클릭 브랜치 복구(`attach_worktree_branch`)를 제공합니다.

### 7.4 재부팅 복구 & Zero-Project (`recovery.rs`, `git/repoless_worktree.rs`)
- **재부팅 복구**: `reconcile_on_startup`은 먼저 `herdr-core` 연결을 최대 **20초(500ms×40)** 대기한 뒤 라이브 터미널을 동기화합니다(살아있는 `outlive_parent` 세션을 성급히 죽이는 사고 차단). 이후 `enabled && !auto_review_paused` 존중, `MAX_REBOOT_RESUME_AGE_MS = 1h` 초과 중단 잡 정리, GH 증거 선조회로 재부팅 중복 실행 차단, `delete_failed` 재시도, 아카이브 리포트 고아 GC를 수행합니다.
- **Zero-Project**: `%APPDATA%/jjdr/review_repos/<host>/<owner>/<repo>.git`에 관리형 Shallow Bare Repo를 유지하며, **`ensure_bare_origin_remote`가 토큰이 포함되지 않은 순수 HTTPS `origin` 리모트를 자동 설정/복구**합니다(토큰은 git 실행 시 `GIT_CONFIG_COUNT=1` 임시 환경변수 헤더로만 주입해 디스크 `.git/config` 유출 차단). 임시 워크트리는 `%APPDATA%/jjdr/review_worktrees/<owner>-<repo>-rev-pr<N>-<id>` 명명을 엄격히 준수해 `is_auto_review_worktree_dir()`가 100% 인식하도록 합니다.

---

## 섹션 8 · 프론트엔드 상태 · 색상 · 구독 격리 계약 (`R-INV-12`)

### 8.1 스토어 동등성 비교 필수 필드 (`src/store/appStoreHelpers.ts`)
- `setAutoReviewJobs` / `setAuthoredReviews`는 불필요 리렌더 방지를 위해 동등성 비교를 수행합니다. **신규 필드를 Rust DTO에 추가하고 아래 함수에 누락하면 UI가 영원히 갱신되지 않는 침묵 버그가 발생합니다!**
  - **`isSameAutoReviewJobs` 필수 17필드**: `request_id`, `phase`, `updated_ms`, `worktree_path`, `terminal_address`, `report_path`, `last_error`, `resume_attempts`, `completion_evidence`, `fallback_used`, `requested_tier`, `cleanup_stage`, `cleanup_worktree_path`, `retry_count`, `next_retry_ms`, `ready_for_ack_since_ms`, `review_verified`.
  - **`isSameAuthoredReviews` 필수 필드**: `request.{request_id, pr_number, head_sha, updated_ms, requested_at_ms, has_unrequested_new_commit}` 및 `assignments[*].{reviewer_id, status, requested_tier, updated_ms, requested_at_ms, detail}`.

### 8.2 구독 격리 · 틱 스코핑 · 0-Cost 비활성 마운트
- `selectWorktreeAuthoredReview` (`worktreeReviewStatus.ts`): 팀 OFF, `track_outgoing_prs === false`, `isMain(ROOT)`, `isAutoReview` 시 즉시 `null` 반환(0-cost), `authoredReviewsByPr`/`authoredReviewsByBranch` 단건 O(1) 조회.
- `nowMs` 60초 상대시간 틱: `ZenIncomingReviewsColumn`에서는 **백오프 재시도 대기 또는 10분 자동 확인 대기 카드에만** 전달하고 나머지 카드에는 `undefined` 전달.
- 접힌 `Completed`, 접힌 `My Open PRs` 3순위 그룹 및 Repo 아코디언, 기본 탭에서의 `ZenOutgoingAllPrsPanel`은 내부 트리를 미마운트(0-cost)합니다.
- `ReviewDiagnosticsLiveSummary`는 `useShallow` 원시 `watchedReposSig`만 구독해 60초 폴링 무변경 리렌더 0회를 유지합니다.
- **Track B PR 생성 팝업 10분 자동 닫힘 (`PrReviewPromptBar.tsx`)**: `PR_REVIEW_PROMPT_AUTO_DISMISS_MS = 600_000ms` 단일 `setTimeout`(0% CPU, 후보 키 전환·언마운트 시 `clearTimeout`)으로 10분 경과 시 자동 닫힘 + `dismissPrReviewPrompt` 영속 해제를 호출해 동일 커밋 재표시를 방지합니다.

### 8.3 리뷰 상태 우선순위 · 경과 시간 · 색상 문법 계약
- **다중 리뷰어 우선순위 통일 (`S10` · `S11`)**:
  - **`waiting` (`리뷰 받는 중`) 최우선**: 리뷰어가 1명이라도 `requested` 대기 중이면, 다른 리뷰어가 `changes_requested`를 남겼더라도 PR 전체 대표 상태/그룹/배지(`summarizeTeamReviews` 1 PR=1건, `summarizeOutgoingPrStatus`, `resolveWorktreeOutgoingReviewStatus`, `resolveChillOutgoingRowKind`, `classifyOutgoingReviewStage`)는 항상 **`waiting`**을 우선합니다(모든 리뷰어 응답 완료 후 일괄 대응). 개별 리뷰어 칩(`@a 수정요청`)과 `[AI 코멘트 반영]` 액션 메타는 그대로 보존합니다.
  - **`dismissed` 일관성**: `dismissed` 리뷰는 4곳 UI 모두에서 확인/재요청 필요(`action_needed`, `"해제됨"`/`"해제"`, `tone: "warn"`)로 표기하며 절대 `"승인 완료"`나 `null`로 묻지 않습니다.
  - **상태 인식 경과 시간 (`S1`)**: `requested`는 요청 시각(`requested_at_ms`), 응답 완료(`commented`/`approved`/`changes_requested`/`dismissed`)는 응답 시각(`updated_ms`)을 표시하고(`resolveAssignmentDisplayMs`/`resolvePrDisplayActivityMs`), 툴팁에 응답 시각·요청 시각·소요시간을 동시 표기합니다(`isRequestedAssignmentStale` 60분 경고는 요청 시각 기준 유지).
  - **강제 전원 재요청 격리 (`S12`)**: 상단 `[강제 전원 재요청]`은 오직 `rerequestAll` 스킵으로 발급된 전용 `__all__` 키가 활성일 때만 전환되며, 단일 리뷰어 칩 스킵에 연동되지 않습니다.
- **표준 뷰 통일 (Reviews / Radar `#PR` 뱃지 / 터미널 헤더 / Zen Dispatch)**:
  - `changes_requested` → 빨강 (`--action-fg`)
  - `waiting` / `requested` → 노랑 (`--warn-fg`)
  - `commented` → **초록 (`--ready-fg`)**
  - `approved` → 초록 (`--ready-fg`)
- **의도된 디자인 예외 — Zen Quiet Lounge (`S5-4`: `zenChillOutgoing.ts`, `ZenChillClassicReviewRow`, `ZenChillOutgoingStrip`, `ZenOutgoingPrPopover`)**:
  - 3-신호 + 무채색 문법 유지: `수정요청`(빨강) · `대기`(7개 테마 일관 노랑 `--warn-fg`) · `승인`(초록 체크 `✓`) · **`코멘트`(무채색 말풍선 `💬`)**. 이 차이는 버그가 아니라 의도된 Calm UX 규격이므로 임의로 통일하지 마세요.

---

## 섹션 9 · 불변식 ID (`R-INV-01` ~ `R-INV-16`) ↔ 회귀 테스트 매핑 & 함정 체크리스트

> **원클릭 실행**: `npm run check:review` (FE 18 스위트 + Rust 리뷰 전체 ~171 테스트)

| 불변식 ID | 핵심 계약 요약 | 대표 소스 | 잠가둔 자동 회귀 테스트 |
| :---: | :--- | :--- | :--- |
| **`R-INV-01`** | 3-Way 역할(`both`/`outgoing_only`/`receiving_only`) 격리 & 복귀 조용한 재베이스라인 | `team_settings.rs`, `teamSettings.ts`, `useReviewCommentNotifier.ts` | `teamSettings.test.ts`, `useReviewCommentNotifier.test.ts`, `store::team_settings::tests` |
| **`R-INV-02`** | Multi-Host 2단 Identity 프로브(`GET /user`→`gh`), override 없을 때만 폴백, 진단 구조화 | `identity_probe.rs`, `identity.rs`, `reviewDiagnosticsHint.ts` | `team::identity_probe::tests::*` (`builds_multi_host_fallback_candidates_only_when_override_absent`, `skips_cli_fallback_on_rate_limit_or_401_only`), `reviewDiagnosticsHint.test.ts` |
| **`R-INV-03`** | Marker v2 `fallback_marker` 형제 보존 & `reviewer_force_ts` 1회성(루프 차단) | `marker.rs`, `jobs.rs` | `review_regression_tests::r1_force_rerequest_marker_roundtrip_and_one_shot_incoming_acceptance`, `team::marker::tests` |
| **`R-INV-04`** | Outgoing 상태 진리표(`sticky_commented_review`, `review-sha`, 15s 푸터/무태그 유예, `S5` 짧은 댓글 비필터링, `S6`/`S7`/`S8` 보호 vs Web 수동 재요청) | `poller_classifier.rs` | `poller_status_tests::{s1_s2_s3_*, s4_s5_s6_*, s8_s9_*, s10_s11_s12_*, old_sha_tagged_issue_comment_*, s2_s4_s6_s7_s8_s9_s15_s16_and_new_commit_flag_edge_cases}` |
| **`R-INV-05`** | Read-Replica 180s 단조 보호(타 PC 취소 비부활 · 만료 후 구 판정 비부활) & 정식 판정 한정 유계 3회 `fetch_pr_detail` 자가 치유 | `authored_tracker.rs`, `poller_authored.rs`, `poller_authored_helpers.rs` | `review_regression_tests::r2_read_replica_lag_*`, `poller_status_tests::detects_lagging_formal_review_*`, `poller_authored::tests::{s13_*, s14_*, s15_*, s17_*}`, `authored_tracker::tests::s18_*` |
| **`R-INV-06`** | 중복 요청 가드(일상 댓글/티어 승격 허용) & Draft/작성자 차단 · 422 부분 폴백 · 201 `unconfirmed` | `duplicate_guard.rs`, `author_assign.rs`, `github_api_mutations.rs` | `review_regression_tests::{p1_7_and_8_*, p1_9_*, p2_16_*, r1_stripped_marker_*, r3_post_requested_reviewers_*}`, `reviewHardening.test.ts` |
| **`R-INV-07`** | 완료 검증 5중 게이트(`baseline_*_ids`, `fetch_pr_reviews_uncached_strict`, `PENDING`→`CommentMissing`→`gh_missing` 보존) | `completion.rs`, `monitor.rs`, `poller_cache.rs` | `review_regression_tests::{p0_3_strict_reviews_fetch_*, p0_4_rereview_excludes_*, p1_12_pending_draft_*}`, `team::completion::tests` |
| **`R-INV-08`** | 10분 자동 확인(`on_ack`/`gh_and_md|gh_only` 한정, `manual`/`gh_missing` 제외, 0% CPU) | `auto_ack.rs`, `orchestrator.rs` | `team::auto_ack::tests::{allows_only_verified_gh_comment_ready_for_ack_jobs, respects_exact_10m_boundary_*, returns_none_delay_*}`, `teamReviews.test.ts` |
| **`R-INV-09`** | GitHub Rate Limit 3-버킷 분리(REST/GraphQL/Search) · ETag 304 기본 · AI LLM 쿼터와 분리 | `rate_limit.rs`, `github_api.rs`, `reject.rs`, `retry.rs` | `team::rate_limit::tests::*`, `team::retry::tests::*`, `team::reject::tests::*` |
| **`R-INV-10`** | 비대화형 Git · 타임아웃 분리(`20/10/90/180s`) · LFS 스킵 · 워크트리 격리 `sparse_checkout` | `git/pr_worktree.rs`, `git/sparse_checkout.rs`, `git/inspect.rs` | `git::pr_worktree::tests::*`, `git::sparse_checkout::tests::*` |
| **`R-INV-11`** | Radar `(detached)` 근본 방어(`save_ui_state` 메타 보존·0ms 메타 이벤트·`locked initializing` 해소·통합 표시) · 동적 워크트리 상한(`10~16`) · Zero-Project `origin` 무토큰 복구 | `projects.rs`, `orchestrator.rs`, `lifecycle.rs`, `jobs.rs`, `recovery.rs`, `git/{repoless_worktree,worktree,worktree_recovery}.rs`, `worktreeDisplay.ts` | `review_regression_tests::p0_1_repoless_bare_repo_*`, `store::projects::tests::save_ui_state_preserves_*`, `git::worktree::tests::*`, `git::worktree_recovery::tests::*`, `team::jobs::tests::*`, `git::repoless_worktree::tests::*`, `radarAutoReview.test.ts`, `worktreeDisplay.test.ts` |
| **`R-INV-12`** | FE 동등성 비교(`isSame*`), O(1) 구독, `dispatchQuickReply` 텍스트+Enter, Review-Only 클립보드/레이아웃 | `appStoreHelpers.ts`, `worktreeReviewStatus.ts`, `quickReply.ts`, `reviewOnlyLayout.ts` | `reviewHardening.test.ts` (`P0 #5`, `R5`), `worktreeReviewStatus.test.ts`, `reviewOnlyLayout.test.ts`, `commentFixCopy.test.ts` |
| **`R-INV-13`** | 서버 시계 보정 컷오프(`enabled_since_ms` + `clock_offset`) & `now_server_ms` 180s 유예 오탐 차단 | `poller_classifier.rs`, `github_api.rs` | `review_regression_tests::p0_2_clock_skew_alignment_preserves_post_enable_requests_and_grace_window` |
| **`R-INV-14`** | 커스텀 `cli_options` 필수 플래그 보존(`codex --no-daemon --no-alt-screen`, `agy -i`, `gh_only` `--skip-git-repo-check`) | `reject.rs`, `launcher.rs` | `review_regression_tests::p1_10_and_p2_24_preserves_mandatory_cli_flags_for_codex_and_agy` |
| **`R-INV-15`** | `user_triggered` 수동 재-리뷰는 Receiving OFF에서도 큐 드레인 보장 | `jobs.rs`, `manual_rereview.rs` | `review_regression_tests::p2_25_user_triggered_rereview_is_picked_while_receiving_paused`, `team::manual_rereview::tests` |
| **`R-INV-16`** | Push 후 자동 재리뷰(2h TTL/30건 캡) & 1시간 미완료 타임아웃 판정 & 완료 이력 필터 | `autoRerequest.ts`, `autoReviewTimeout.ts`, `incomingCompletedFilter.ts` | `autoRerequest.test.ts`, `autoReviewTimeout.test.ts`, `incomingCompletedFilter.test.ts`, `outgoingOpenPrs.test.ts` |

### 자주 깨지는 함정 (Anti-Regression Pitfalls)
1. **완료 검증에 캐시된 `/reviews` 재사용 금지**: 반드시 `fetch_pr_reviews_uncached_strict`를 쓰고 에러 시 `vec![]`로 폴백하지 마세요(`R-INV-07`).
2. **GitHub 403/429를 `detect_quota_exhausted`로 묶지 말 것**: AI LLM Fallback이 오발동해 하급 모델이 같은 GitHub 429를 다시 때립니다(`R-INV-09`).
3. **`COMMENTED`에 `fetch_pr_detail` 자가 치유 걸지 말 것**: GitHub는 인라인 `COMMENTED` 후 `requested_reviewers`에서 리뷰어를 빼지 않으므로 매 폴링마다 API를 낭비합니다. `has_formal_review_still_in_requested`는 오직 `APPROVED`/`CHANGES_REQUESTED`만 대상으로 유지하세요(`R-INV-05`).
4. **Rust `AutoReviewJob`/`ReviewRequestWithAssignments` 필드 추가 시 `appStoreHelpers.ts` 동기화 필수**: `isSameAutoReviewJobs`/`isSameAuthoredReviews`에 누락하면 프론트 UI가 갱신되지 않습니다(`R-INV-12`).
5. **수동 `[Sync]`에서 ETag 캐시를 기본 초기화하지 말 것**: 일반 클릭은 `false`(304 0-할당량), 비상 시에만 `Shift+클릭`(`true`)으로 우회합니다(`R-INV-09`).
6. **`gh_missing` 또는 `manual` 모드 잡을 `auto_ack` 대상에 넣지 말 것**: GitHub 코멘트 미등록 워크트리가 자동 삭제되어 리뷰 결과가 증발합니다(`R-INV-07`, `R-INV-08`).
