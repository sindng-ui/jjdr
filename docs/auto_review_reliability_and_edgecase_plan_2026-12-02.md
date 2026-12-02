# Auto-Review 안정성·엣지케이스 전면 수정 및 성능 최적화 구현 계획 (2026-12-02)

> **목표**:
> 1. 실제 발생한 **"B의 코멘트 없는 유령 Completed + 같은 SHA 재요청 차단(삭제 후 진행)"** 버그를 근본적으로 해결합니다.
> 2. 전체 Team Auto-Review 파이프라인(요청 → 마커 → 폴링 → 분류 → 오케스트레이션 → 워크트리/터미널 실행 → 완료 검증 → 재시도/취소 → UI)에서 발견된 **13개 엣지케이스**를 모두 안전하게 해소합니다.
> 3. **성능 · CPU · 메모리 · 디스크 I/O · API Rate-Limit** 영향을 함께 최적화하고, 500줄을 초과한 백엔드 핵심 모듈을 역할별 소형 파일로 분할 리팩토링합니다.
> 4. **5개의 독립 Phase**로 나누어 각 단계마다 빌드·단위 테스트·회귀 검증이 가능하도록 구성합니다.

---

## 0. 대형 파일(500줄 초과) 리팩토링 대상 현황

이번 작업 범위 내에서 500줄을 초과한 파일들은 각 Phase 작업과 병행해 책임을 분리하여 500줄 미만으로 유지합니다.

| 파일 | 현재 줄 수 | 분할 리팩토링 계획 | 담당 Phase |
|---|---:|---|---|
| [orchestrator.rs](file:///c:/AntigravityWorkspace/jjdr/src-tauri/src/team/orchestrator.rs) | 814줄 | `orchestrator.rs`(이벤트 수신·런칭) + 신규 `monitor.rs`(활성 잡 폴링·완료 검증·Fallback) + 신규 `dismissed.rs`(영속화) | Phase 1~2 |
| [github_api.rs](file:///c:/AntigravityWorkspace/jjdr/src-tauri/src/team/github_api.rs) | 711줄 | 단위 테스트를 `github_api_tests.rs`로 분리하여 본문 500줄 미만 유지 | Phase 3 |
| [poller.rs](file:///c:/AntigravityWorkspace/jjdr/src-tauri/src/team/poller.rs) | 641줄 | 캐시/ETag 동기화 및 원격 취소 검증 로직을 신규 `poller_cache.rs`로 분리 | Phase 3 |
| [worktree.rs](file:///c:/AntigravityWorkspace/jjdr/src-tauri/src/git/worktree.rs) | 585줄 | Ephemeral PR 리뷰 워크트리 생성/락/정리 로직을 신규 `pr_worktree.rs`로 분리 | Phase 3 |
| [commands/team.rs](file:///c:/AntigravityWorkspace/jjdr/src-tauri/src/commands/team.rs) | 544줄 | Author 측 PR 조회/요청/취소 커맨드를 `commands/team_author.rs`로 분리 | Phase 4 |

*(참고: `author.rs`(628줄), `ReviewerPickerModal.tsx`(679줄)는 이번 버그 수정의 직접 수정 범위가 아니므로 리그레션 방지를 위해 별도 후속 리팩토링 대상으로 유지합니다.)*

---

## 1. 단계별(Phase) 분할 구현 계획

```mermaid
flowchart LR
    P1["Phase 1\n마커 v2 + 재요청 허용\n+ Dismissed 영속화"] --> P2["Phase 2\n완료 검증(유령 완료 차단)\n+ 좀비 복구 + monitor.rs 분할"]
    P2 --> P3["Phase 3\n동시성/FETCH_HEAD/Fork\n+ 30+ PR 폴링 보강"]
    P3 --> P4["Phase 4\nCPU/메모리/IO 최적화\n+ 프론트 UX & Retry 구분"]
    P4 --> P5["Phase 5\n통합 테스트·성능 체크\n+ APP_MAP.md 갱신"]
```

---

### Phase 1: 마커 v2 (`reviewer_ts`) + 같은 SHA 재요청 허용 + `Dismissed` 디스크 영속화
> **해결하는 버그**: 형님이 겪은 재요청 차단 버그(Completed/Failed 잔존 시 무시), `gh pr comment` 방식에서 Clear/Delete 시 재폭주 버그, 옆 사람 추가/취소 시 오래된 PR이 갑자기 트리거되는 버그, Author 측 Stale SHA 마커 기록 버그, PC 간 시계 오차(Clock Skew) 이슈.

1. **PR 본문 마커 v2 확장 ([marker.rs](file:///c:/AntigravityWorkspace/jjdr/src-tauri/src/team/marker.rs))**
   - `JjdrReviewMarker`에 `#[serde(default)] pub reviewer_ts: BTreeMap<String, i64>` 추가 (기존 v1 JSON과 100% 하위 호환).
   - `effective_ts_for(&self, github_id: &str) -> i64`: `reviewer_ts[norm_id]` 우선, 없으면 레거시 `self.ts` 폴백.
   - `upsert_jjdr_review_marker`: **이번 요청의 `add_reviewers`에 대해서만** `reviewer_ts.insert(r, ts)`를 갱신하고 기존 다른 리뷰어의 타임스탬프는 보존.
   - `remove_reviewer_from_jjdr_marker`: 제거된 리뷰어를 `reviewers`와 `reviewer_ts`에서 삭제하되, **남아 있는 리뷰어 보호를 위해 `marker.ts`를 현재 시각으로 덮어쓰지 않음**.

2. **영속 Dismissed 저장소 신설 (`src-tauri/src/team/dismissed.rs`, 신규 ~170줄)**
   - `%APPDATA%/jjdr/auto_review_dismissed.json`에 `(repo_url, pr_number, head_sha) -> dismissed_marker_ts` 매핑 저장 (상한 500건, 오래된 순 자동 정리).
   - `Cancel`(in-flight/ReadyForAck)뿐 아니라 **`Delete`/`Clear`(`Acked`/`Failed`)** 시에도 해당 job의 `requested_at_ms`를 기록 → `gh pr comment` 방식 리뷰어가 `Clear`를 눌러도 완료된 PR이 재폭주하지 않음.
   - Author가 같은 SHA로 다시 `Request Review`하여 `request.requested_at_ms > dismissed_marker_ts`가 되면 자동 해제되어 정상 재시작!

3. **요청 시각 전파 및 중복 판정 개선 ([types.rs](file:///c:/AntigravityWorkspace/jjdr/src-tauri/src/team/types.rs), [jobs.rs](file:///c:/AntigravityWorkspace/jjdr/src-tauri/src/team/jobs.rs), [poller_classifier.rs](file:///c:/AntigravityWorkspace/jjdr/src-tauri/src/team/poller_classifier.rs), [orchestrator.rs](file:///c:/AntigravityWorkspace/jjdr/src-tauri/src/team/orchestrator.rs))**
   - `ReviewRequestPayload` 및 `AutoReviewJob`에 `#[serde(default)] pub requested_at_ms: i64` 추가.
   - `extract_incoming_request_for_me`: 리뷰어별 `effective_ts = marker.effective_ts_for(my_github_id)`로 `cutoff_ms` 및 `baseline_skipped` 판정. 시계 오차 보정을 위해 GitHub 서버 시각 `updated_ms`와 `BASELINE_CLOCK_SKEW_GRACE_MS`를 함께 고려.
   - `has_already_reviewed_sha_since(&reviews, my_id, head_sha, requested_at_ms)`:
     - 내가 현재 `requested_reviewers`에 올라와 있고 `requested_at_ms`가 해당 SHA의 최신 리뷰 `submitted_at`보다 **명확히 이후(예: +2초 이상)**라면, Author의 명시적 재요청으로 간주하여 스킵하지 않음.
   - `handle_incoming_review`의 `already_known` 판정 재설계:
     - 동일 `(repo, pr, head_sha)`에 **활성 상태(`Queued` | `CreatingWt` | `Reviewing` | `ReadyForAck` | `CleaningUp`)** job이 있으면 무조건 스킵.
     - **종료 상태(`Acked` | `Failed`)**만 존재할 때: `request.requested_at_ms > latest_terminal_job_ts`이면 **재요청으로 수락!**
     - 기존 `Acked` 이력/아카이브 MD와 충돌하지 않도록 고유 `request_id` (`gh:<repo>#<pr>@<sha>:req-<ts_suffix>`) 생성 (`jobs.rs` 순수 함수화).

4. **Author 측 최신 SHA 마커 기록 ([commands/team.rs](file:///c:/AntigravityWorkspace/jjdr/src-tauri/src/commands/team.rs))**
   - `submit_team_review_request`에서 `fetch_pr_body` 대신 `fetch_pr_detail` 1회 호출로 `body`와 최신 `pr.head.sha`를 동시 확보(추가 API 호출 0건). `input.head_sha`가 오래됐더라도 최신 `head.sha`로 마커 기록.

- **Phase 1 검증 기준**: `marker`, `dismissed`, `poller_classifier`, `jobs` 단위 테스트 추가 및 `cargo test` 전체 통과.

---

### Phase 2: 완료 검증 강화("유령 완료" 차단) + 좀비 터미널 복구 + `monitor.rs` 분리
> **해결하는 버그**: B PC에서 리뷰 코멘트/리포트 없이 `Completed(Acked)`로 직행한 버그, AI 비정상 종료(`exit_code != 0` / `error`)가 정상 완료로 처리되는 버그, `term == None` 영구 좀비 및 워커 슬롯 누수, 빈 `Acked`로 인한 잘못된 2회차 Re-Review 승격, Fallback 시 잔여 미완성 리포트, Quota 감지 12줄 잘림.

1. **`orchestrator.rs` → `monitor.rs` 분할 리팩토링 (신규 `src-tauri/src/team/monitor.rs`, ~260줄)**
   - `poll_active_jobs`, `trigger_fallback_ai`, 완료/실패/좀비 판정 순수 로직을 `monitor.rs`로 분리해 `orchestrator.rs`를 500줄 미만으로 축소.

2. **순수 완료 판정기 `classify_terminal_outcome` 도입 (`monitor.rs`)**
   - `Terminal`의 `state`, `exit_code`, `signal`, `status.state`, `status.msg`, `preview_lines`, `report_file_is_substantive`를 종합 판정:
     - `status_state == "error"` → **`Failed`** (상태 메시지 + 마지막 preview 에러 라인 저장).
     - `term.state != "live"` && (`exit_code.is_some_and(|c| c != 0)` || `signal.is_some()`) → **`Failed`** (`"AI 프로세스 비정상 종료 (exit_code=...)"` + 최근 출력 스니펫 저장).
     - `status_state == "done"` 또는 정상 종료(`exit_code == Some(0)`) 시:
       - 로컬 리포트(`.jjdr-review/pr-N.md`)가 substantive(≥ 20B)하면 → **`ReadyForAck`** (정상 완료; `immediate` 모드일 때만 `ack_job`).
       - 로컬 리포트가 비어있거나 없으면 → **완료 시점 단 1회만** GitHub 리뷰/코멘트 흔적 확인(또는 `api.fetch_pr_reviews_with_etag` 조회):
         - GitHub 리뷰가 확인되면 → `ReadyForAck` (단, `immediate` 모드에서도 리포트 부재 경고 표시 또는 `Acked` + `review_verified = Some(true)`).
         - 리포트도 없고 GitHub 리뷰도 없으면 → **`Failed`** (`"리뷰 리포트 및 GitHub 리뷰가 생성되지 않아 완료 처리되지 않았습니다"`). **`ack_teardown_mode == "immediate"`여도 절대 자동 `Acked` 삭제하지 않음!**

3. **좀비 터미널(`term == None`) 자동 복구 (`monitor.rs`)**
   - `missing_terminal_since: Mutex<HashMap<String, Instant>>` 추가 (최대 active job 수만큼만 점유, 종료 시 즉시 `remove`).
   - 10초(5틱) 연속 `term == None`이면 리포트 유무에 따라 `ReadyForAck` 또는 `Failed("터미널 세션 연결이 유실되었습니다")`로 전환해 워커 슬롯을 즉시 반환.

4. **빈 완료의 잘못된 2회차 Re-Review 승격 방지 ([rereview.rs](file:///c:/AntigravityWorkspace/jjdr/src-tauri/src/team/rereview.rs), [jobs.rs](file:///c:/AntigravityWorkspace/jjdr/src-tauri/src/team/jobs.rs))**
   - `AutoReviewJob`에 `#[serde(default)] pub review_verified: Option<bool>` 추가 (기존 JSON은 `None` → 하위호환).
   - `merge_local_completed_rereview`에서 `review_verified == Some(false)`인 job은 1회차 완료 카운트에서 제외.

5. **Fallback 잔여 파일 정리 & Quota 감지 라인 확장 ([reject.rs](file:///c:/AntigravityWorkspace/jjdr/src-tauri/src/team/reject.rs), `monitor.rs`)**
   - `trigger_fallback_ai`: `git checkout -- .`에 더해 `.jjdr-review/pr-<N>.md` 미완성 파일도 삭제해 오판 차단.
   - `detect_quota_exhausted`: 최근 검사 범위를 12줄 → 30줄로 확대 (diff 라인 `+`/`-`/`@@` 무시 유지).

- **Phase 2 검증 기준**: `classify_terminal_outcome`, `missing_terminal` 타임아웃, `detect_quota_exhausted`, `merge_local_completed_rereview` 단위 테스트 작성 및 통과.

---

### Phase 3: 동시성 · `FETCH_HEAD` 경합 · 개인 Fork 매칭 · 30+ PR 폴링 안정화
> **해결하는 버그**: 수동 `Re-Review`/큐 디스패치 이중 실행 Race, 동시 PR 리뷰 시 `FETCH_HEAD` 덮어쓰기, 개인 Fork + ID 자동감지 시 upstream PR 전부 드랍, Open PR 30개 초과 시 오인 취소, `reviews_by_pr`↔ETag 캐시 불일치 및 API 에러 시 빈 배열 폴백, `run_poll_cycle` 병렬 충돌, Closed/Merged PR 수동 재리뷰 허용.

1. **원자적 런치 선점(Atomic Claim) ([jobs.rs](file:///c:/AntigravityWorkspace/jjdr/src-tauri/src/team/jobs.rs), [orchestrator.rs](file:///c:/AntigravityWorkspace/jjdr/src-tauri/src/team/orchestrator.rs), [manual_rereview.rs](file:///c:/AntigravityWorkspace/jjdr/src-tauri/src/team/manual_rereview.rs))**
   - `AutoReviewJobStore::try_claim_for_launch(&mut self, request_id, global_cap, per_project_cap) -> Option<AutoReviewJob>`:
     - 단일 Mutex 락 안에서 `phase == Queued` 확인 + 듀얼 슬롯 cap 확인 + 즉시 `phase = CreatingWt` 전이를 원자적으로 수행.
   - `handle_incoming_review`, `rerun_job_as_rereview`, `trigger_dispatch_next_queued` 모두 `try_claim_for_launch`를 통과한 호출자만 `launch_job` 실행 → 이중 런치 및 슬롯 초과 Race 100% 제거!

2. **`FETCH_HEAD` 경합 제거 & `pr_worktree.rs` 분리 (신규 `src-tauri/src/git/pr_worktree.rs`, ~160줄)**
   - `worktree.rs`에서 PR 리뷰 워크트리 관련 함수를 `pr_worktree.rs`로 분리 (`worktree.rs` 500줄 미만화).
   - 레포 경로별 `tokio::sync::Mutex` 맵(`repo_fetch_lock`, `strong_count > 1` 자동 정리)으로 `git fetch` 직렬화.
   - `git fetch --no-tags <remote> pull/<N>/head` 이후 `FETCH_HEAD` 대신 **명확한 `<head_sha>`로 `git worktree add --detach <target> <head_sha>`** 체크아웃 (force-push 등으로 `head_sha`가 객체에 없을 때만 `FETCH_HEAD` 폴백).
   - 대상 디렉토리가 Windows 잠금으로 잔존할 경우 짧은 nonce suffix로 충돌 회피.

3. **개인 Fork 자동감지 매칭 수정 ([lib.rs](file:///c:/AntigravityWorkspace/jjdr/src-tauri/src/lib.rs), [poller.rs](file:///c:/AntigravityWorkspace/jjdr/src-tauri/src/team/poller.rs), [orchestrator.rs](file:///c:/AntigravityWorkspace/jjdr/src-tauri/src/team/orchestrator.rs))**
   - `PollerOrchestratorEvent::ReviewAssigned` 또는 `ReviewRequestPayload`에 폴러가 이미 해석한 `reviewer_id: Option<String>`(또는 `poller`와 공유하는 `Arc<RwLock<Option<String>>>`)를 전달해 `match_local_project`가 자동 감지된 GitHub ID를 항상 사용하도록 수정.

4. **`poller.rs` 분할(`poller_cache.rs`) 및 폴링/취소 정확도 보강**
   - `poll_mutex: tokio::sync::Mutex<()>`로 `run_poll_cycle` 직렬화 (백그라운드 루프 + 수동 Refresh + 요청 직후 트리거 간 상태 경합 차단).
   - **30+ Open PR 오인 취소 방지**: `seen_requested_prs`에서 누락됐는데 `cached_pulls`에 없는 PR은 즉시 취소하지 않고 **`api.fetch_pr_detail(&repo_url, pr_number)` 단건 확인**! 여전히 `open`이고 `requested_reviewers`에 내가 있으면 취소 보류 + `current_requested_prs` 유지. (평소 누락 PR이 없을 때는 추가 API 호출 **0회**!)
   - **`reviews_by_pr` ↔ ETag 동기화 & 에러 전파 (`poller_cache.rs`)**:
     - 캐시 256개 초과 시 전체 `clear()` 대신 오래된 절반(LRU/timestamp 기준 128개)만 제거하고, 제거된 항목의 ETag도 `api.clear_etag_for_url()`로 동시 정리.
     - `fetch_pr_reviews_cached`가 `Result<Vec<GhRestReview>, String>` 반환 → 네트워크/5xx 에러 시 빈 배열로 오판하지 않고 해당 PR은 안전 스킵.
   - **Reviews 100+ 페이지네이션 ([github_api.rs](file:///c:/AntigravityWorkspace/jjdr/src-tauri/src/team/github_api.rs))**:
     - 1페이지 응답이 `len() < 100`이면(대부분의 PR) 1회 호출로 종료, 정확히 `len() == 100`일 때만 최대 3페이지(300건)까지 추가 조회.
     - `github_api.rs` 내 `#[cfg(test)] mod tests`를 `github_api_tests.rs`로 분리해 500줄 미만화.

5. **수동 `Re-Review` 상태 가드 ([manual_rereview.rs](file:///c:/AntigravityWorkspace/jjdr/src-tauri/src/team/manual_rereview.rs))**
   - `fresh_pr`의 `state`가 `"open"`이 아니면(이미 `closed`/`merged`) 명확한 안내 에러 반환.

- **Phase 3 검증 기준**: atomic claim 동시성 테스트, `poller_cache` ETag 동기화 테스트, 30+ PR 취소 방지 테스트, `manual_rereview` closed PR 가드 테스트 통과.

---

### Phase 4: 성능 · CPU · 메모리 최적화 & 프론트엔드 UX 개선
> **목표**: Windows 환경에서의 불필요한 프로세스 스폰/디스크 락 정체 제거 + 프론트엔드 실패 재시도/프로젝트 매칭 UX 정확화 + `commands/team.rs` 500줄 미만 분할.

1. **CPU 최적화: `git remote -v` TTL 캐시 ([remotes.rs](file:///c:/AntigravityWorkspace/jjdr/src-tauri/src/team/remotes.rs))**
   - `project_remotes_cache`: `repo_path -> (Instant, Vec<GitRemoteEntry>)` (TTL 5분, 최대 64개 상한).
   - 프로젝트 추가/수정/삭제 시 `invalidate_project_remotes_cache(repo_path)` 호출.
   - **효과**: 60초 폴링마다 프로젝트 수만큼 `git.exe`를 스폰하던 비용을 **평소 0회**로 절감 (Windows Defender CPU 스파이크 해소).

2. **I/O & 락 경합 최적화: Atomic Persist + Lock-Free Write ([jobs.rs](file:///c:/AntigravityWorkspace/jjdr/src-tauri/src/team/jobs.rs), [baseline.rs](file:///c:/AntigravityWorkspace/jjdr/src-tauri/src/team/baseline.rs), `dismissed.rs`)**
   - `persist()`에서 JSON 직렬화 후 임시 파일(`.tmp`) 쓰기 → `rename` 방식으로 크래시/전원 차단 시 JSON 깨짐 방지.
   - `AutoReviewJobStore` / `DismissedReviewStore` 쓰기 시 파일 I/O 직렬화 전용 경량 writer를 두고, 인메모리 Mutex 점유 시간을 O(1) 메모리 연산(< 50µs)으로 최소화.

3. **`commands/team.rs` 분할 (`src-tauri/src/commands/team_author.rs` 신설)**
   - `inspect_pr_for_review_request`, `submit_team_review_request`, `dismiss_pr_review_prompt`, `list_my_open_prs`, `list_authored_team_reviews`, `cancel_authored_team_review`를 `team_author.rs`로 분리해 양쪽 모두 300줄 내외 유지.
   - `inspect_pr_for_review_request`에서 `project_id`가 불확실할 때 `repo_url` 기반 정확한 프로젝트 자동 매칭 지원.

4. **프론트엔드 UX & 정확도 개선 ([ZenIncomingReviewCard.tsx](file:///c:/AntigravityWorkspace/jjdr/src/components/zen/ZenIncomingReviewCard.tsx), [ZenOutgoingReviewsColumn.tsx](file:///c:/AntigravityWorkspace/jjdr/src/components/zen/ZenOutgoingReviewsColumn.tsx), [domain.ts](file:///c:/AntigravityWorkspace/jjdr/src/types/domain.ts))**
   - `Failed` 상태 1회차 잡에서 버튼 라벨/동작 개선: 실패한 1회차 잡을 다시 돌릴 때 `Re-Review`(2회차 프롬프트)가 아니라 **1회차 `Retry`**로 재실행할 수 있도록 `manual_rereview.rs`의 `compute_manual_rereview_plan`에서 `Failed && review_round == 1 && prior_gh_reviews == 0`이면 `round = 1, is_rereview = false`로 유지하고 UI에도 `Retry` 표시!
   - `ZenOutgoingReviewsColumn.tsx`: `findProjectForReview`가 매칭 실패 시 엉뚱한 `projects[0]`으로 폴백하지 않고 `null` 반환 후 안내 토스트 표시 + `useMemo` 유지로 리렌더링 0 증가.

---

### Phase 5: 통합 검증, 성능/메모리 감사 & 문서(`APP_MAP.md`) 최신화
1. 전체 테스트 실행 및 결과 저장 (`docs/test_results_2026-12-02_auto_review_reliability.txt`):
   - `cargo test --manifest-path src-tauri/Cargo.toml`
   - `npm test` (Vitest)
   - `npx tsc --noEmit`
   - `cargo check --manifest-path src-tauri/Cargo.toml`
2. 모든 수정·신규 파일 줄 수 재검사 (500줄 초과 0건 확인).
3. [APP_MAP.md](file:///c:/AntigravityWorkspace/jjdr/APP_MAP.md)에 신규 모듈(`dismissed.rs`, `monitor.rs`, `poller_cache.rs`, `pr_worktree.rs`, `team_author.rs`), 마커 v2 스키마, 상태 전이 규칙 반영.

---

## 2. 성능 · CPU · 메모리 · API 영향 종합 검토표

| 항목 | 변경 전 | 변경 후 | 비고 / 상한(Cap) |
|---|---|---|---|
| **Idle CPU (리뷰 0건)** | 0% (event-driven `Notify`) | **0% 유지** | 2초 루프는 `Reviewing` 잡 있을 때만 가동 |
| **60초 폴링 `git.exe` 스폰** | 프로젝트 수 `N`회 / 60초 | **0회 / 60초** (5분 TTL 캐시) | 프로젝트 변경 시 즉시 invalidate |
| **GitHub API 호출 수** | 레포당 1회 (ETag 304 = 0 quota) | **동일** (단건 `fetch_pr_detail`은 누락 PR 발생 시에만 1회) | 100+ 리뷰 페이지네이션도 100건 미만 PR엔 0 오버헤드 |
| **`reviews_by_pr` 메모리** | 최대 256건 (초과 시 전체 clear → 304 버그) | **최대 256건** (오래된 128건만 evict + ETag 동시 제거) | ETag 히트율 유지 + 불일치 0% |
| **`dismissed` 메모리/디스크** | 메모리 HashSet 500건 (재시작 시 증발) | **디스크 영속 500건 상한** (~30KB 미만) | JSON atomic write |
| **`missing_terminal_since`** | 없음 (좀비 영구 누수) | **최대 active job 수 (≤ 5개)** | 종료 시 즉시 `remove` |
| **Repo fetch lock 메모리** | 없음 (`FETCH_HEAD` 경합) | **활성 fetch 수만큼** (`strong_count > 1` 자동 prune) | 누수 0 |
| **Frontend 리렌더링** | `React.memo` + primitive key | **추가 리렌더링 0** | 기존 `liveReviewTerminalsKey` 패턴 그대로 유지 |

---

## 3. 추가로 개발하면 좋을 아이디어 제안 (선택 사항)

이번 5개 Phase 완료 후 원하시면 이어서 추가할 수 있는 고가치 아이디어입니다:
1. **Author 화면에 "재요청(Re-request)" 원클릭 버튼**: 현재 Outgoing 카드에서 리뷰가 완료(`Commented`/`Changes`)되거나 멈췄을 때 `+ Add`로 모달을 다시 열지 않고도, 리뷰어 칩 옆 `[↻ Re-request]` 버튼 한 번으로 해당 리뷰어의 `reviewer_ts`를 갱신하고 재리뷰를 트리거.
2. **Reviewer 완료 알림에 GitHub 제출 상태 배지 표시**: `ReadyForAck` / `Completed` 카드에 `GH Posted` vs `Local MD Only` 배지를 붙여 리뷰어가 코멘트가 실제로 GitHub에 올라갔는지 한눈에 확인.
3. **진단 로그 스냅샷 버튼 (Settings → Team)**: "왜 이 PR이 스킵되었는지" 최근 20건의 스킵/취소 사유(baseline / layer-2 / dismissed / already_reviewed)를 UI에서 바로 볼 수 있는 경량 링버퍼 뷰어.

---

## 4. 사용자 확인 요청

위 5개 Phase 계획대로 **Phase 1부터 순차적으로 구현 및 검증**을 진행할까요? (특정 Phase를 제외하거나 우선순위를 바꾸고 싶으시면 말씀해 주세요!)
