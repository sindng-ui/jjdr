# Outgoing PR 리뷰 상태 정확도 하드닝 (`Requested` 고착 근본 해결) 구현 계획서

> **작성일**: 2026-12-23  
> **관련 시나리오**: `S6-1` (Zen Reviews 대시보드), `S6-2` (Outgoing PR 상태 추적·재요청), `S6-7` (리뷰 코멘트 알림), `F3` (GitHub API ETag/리플리카 지연 복구)  
> **목표**: GitHub PR에 리뷰/인라인 코멘트/일반 코멘트가 실제로 등록되었는데도 Outgoing 리뷰 상태가 `Requested`로 영구 고착되는 구조적 결함을 **리그레션 0건·추가 API 낭비 0건**으로 근본 해결

---

## 1. 문제 요약 & 근본 원인 5종

| ID | 결함 요약 | 위치 | 영향 |
| :--- | :--- | :--- | :--- |
| **B1** | `/reviews` 기반 `COMMENTED`(인라인 `Add single comment`·스레드 답글·`POST /pulls/{n}/comments`·일부 GHE `COMMENT`)가 `requested_reviewers`에 남아 있으면 Step 2에서 **무조건 `Requested`로 덮어쓰기** | `src-tauri/src/team/poller_classifier.rs` (`L385-L433`) | **영구 `Requested` 고착** |
| **B2** | 요청(`sha_v1`) 후 추가 커밋(`sha_v2`) Push된 PR에서 `gh pr comment`(이슈 코멘트)로 리뷰가 달려도, `sticky_issue_comment`가 본문의 `<!-- jjdr:review-sha sha_v2 -->`를 무시하고 `marker.effective_sha_for == pr.head.sha`만 비교 | `src-tauri/src/team/poller_classifier.rs` (`L402-L409`) | **영구 `Requested` 고착** + `duplicate_guard.rs`는 "이미 완료"로 스킵하는 모순 |
| **B3** | `stale_pr_snapshot`의 엄격 `prev.ts > updated_ms`(1초 RFC3339 동일 초·푸터 편집 시 실패), `CLOCK_SKEW_GRACE_MS` 미적용(Step 2·Step 3), `marker_ts == 0` 레거시 실패 | `src-tauri/src/team/poller_classifier.rs` (`L395-L405`, `L460-L464`) | 1초 경계·푸터 첨부 직후 `Requested` 오판 / 3분간 역전 |
| **B4** | `last_review_detail_fetch`를 `fetch_pr_detail` 실행 **전에** 선기록 → 일시 실패 시 재시도 영구 차단. 또한 `!pulls_fresh` 조건으로 같은 레포 타 PR 변동 시 리플리카 지연 보정 스킵. Page 2+ `NotModified` 경로가 `pulls_fresh = true`를 잘못 전달 + 대소문자 민감 `.get()` | `src-tauri/src/team/poller_authored.rs` (`L676-L694`), `src-tauri/src/team/poller_reconcile.rs` (`L759-L788`) | 단건 PR 상세 보정 영구 누락 |
| **B5** | 수동 `[Sync]` 시 `reset_manual_sync_cooldowns()`가 `last_review_detail_fetch` / `last_authored_force_refresh`를 초기화하지 않음 + ETag 강제 우회 탈출구(`Shift+Click`) 부재 | `src-tauri/src/team/poller_reconcile.rs` (`L167-L180`), `src/components/zen/ZenReviewsView.tsx` (`L123`) | 장애/ETag 꼬임 시 사용자 수동 복구 불가 |

---

## 2. 설계 원칙 & Zero-Regression 진리표

### 2.1 `ReviewerVerdictState` 보강 (`src-tauri/src/team/poller_classifier.rs`)

- `commit_explicitly_matched: bool` — GitHub `commit_id` 또는 `<!-- jjdr:review-sha -->`가 명시적으로 `pr.head.sha`와 일치할 때만 `true`
- `has_head_sha_evidence: bool` — 현재 요청 라운드(`ts >= marker_ts - 5s`) 내에서 해당 리뷰어가 `pr.head.sha` 대상 non-dismissed 리뷰 또는 `<!-- jjdr:review-sha <pr.head.sha> -->` 이슈 코멘트를 1건 이상 등록했다는 단조 증거
- Step 1 (`/reviews`): `DISMISSED` 승리 시 `has_head_sha_evidence = false` 리셋, 그 외 같은 라운드 증거 보존
- Step 1b (`/issues/comments`): `extract_reviewed_sha_from_comment` 추출, 후속 무태그 댓글이 `has_head_sha_evidence`를 덮어쓰지 않도록 단조 계승, `prev_is_prior_round`에 `comment_commit_matches` 가드 추가
- Step 2 (`pr.requested_reviewers`):
  - `2a` (`stale_pr_snapshot`): `prev.ts >= updated_ms && after_marker_req && (prev.commit_matches || prev.has_head_sha_evidence)`
  - `2b` (`sticky_issue_comment`): `prev.is_issue_comment && after_marker_req && (prev.has_head_sha_evidence || (prev.commit_matches && marker_sha_matches_head))`
  - `2c` (`sticky_commented_review`): `prev.status == Commented && !prev.is_issue_comment && after_marker_req && (prev.commit_explicitly_matched || prev.has_head_sha_evidence || (prev.commit_matches && marker_sha_matches_head))`
- Step 3 (180초 유예): `prev.ts < marker_ts.saturating_sub(CLOCK_SKEW_GRACE_MS)`로 시계 오차 기준 통일

### 2.2 12개 핵심 시나리오 Zero-Regression 진리표

| # | 시나리오 | `requested_reviewers` 포함 | 기대 결과 |
| :---: | :--- | :---: | :---: |
| 1 | `sha_v1` 요청 → 인라인 단일 코멘트 / `gh api /pulls/{n}/comments` / GHE `COMMENT` (`commit_id = sha_v1`) | O | **`Commented`** |
| 2 | #1 이후 작성자가 `sha_v2` Push (미재요청) | O | **`Requested`** |
| 3 | #1 이후 작성자가 동일 `sha_v1`에서 jjdr `[Re-req]` 클릭 | O | **`Requested`** |
| 4 | `sha_v1` 요청 → 추가 Push(`sha_v2`, 미재요청) → 리뷰어가 `gh pr comment` + `<!-- jjdr:review-sha sha_v2 -->` 등록 | O | **`Commented`** |
| 5 | #4 직후 리뷰어가 태그 없는 짧은 후속 댓글 작성 | O | **`Commented`** |
| 6 | `sha_v1`에서 `gh pr comment`(무태그 또는 `review-sha sha_v1`) → 이후 `sha_v2` Push (신규 코멘트 없음) | O | **`Requested`** |
| 7 | `sha_v1`에서 `gh pr comment` → jjdr `[Re-req]` (`marker_ts` 전진) | O | **`Requested`** |
| 8 | `APPROVED` / `CHANGES_REQUESTED` 제출 직후 `/pulls` 리플리카 지연(`submitted_at == pr.updated_at`, 동일 초) | O | **`Approved` / `ChangesRequested`** |
| 9 | `APPROVED` / `CHANGES_REQUESTED` 완료 후 작성자가 GitHub 웹에서 수동 Re-request(🔄) 클릭 (`pr.updated_at > prev.ts`) | O | **`Requested`** |
| 10 | `CHANGES_REQUESTED` → jjdr `[Re-req]` → `COMMENTED` 리뷰 (동일 커밋, `requested_reviewers` 잔존) | O | **`Commented`** |
| 11 | jjdr 요청 이전의 수동 `COMMENTED` 리뷰 + 이후 jjdr 최초 요청 | O | **`Requested`** |
| 12 | `DISMISSED` 리뷰 이후 `requested_reviewers` 복귀 | O | **`Requested`** |

---

## 3. 상세 파일별 변경 계획

1. **`src-tauri/src/team/poller_classifier.rs`** (752줄 → ~810줄): B1·B2·B3 수정
2. **`src-tauri/src/team/poller_authored.rs`** (792줄 → ~845줄): `has_formal_review_still_in_requested` 추가, `last_review_detail_fetch` 성공 시에만 기록(실패 시 재시도 허용), SHA 불일치 코멘트 진단 기록
3. **`src-tauri/src/team/poller_reconcile.rs`** (859줄 → ~872줄): Page 2+ `NotModified` 경로 `pulls_fresh = false` 수정 + case-insensitive 조회, `reset_manual_sync_cooldowns()`에서 `last_review_detail_fetch` / `last_authored_force_refresh` 초기화
4. **`src-tauri/src/team/poller_status_tests.rs` (신규)** + **`src-tauri/src/team/mod.rs`**: 기존 테스트 파일(867줄/850줄) 900줄 상한 초과 방지를 위해 전용 테스트 모듈 신설 (진리표 12개 + 리플리카 헬퍼 + `duplicate_guard` 일관성 검증)
5. **`src/components/zen/ZenReviewsView.tsx`**, **`src/components/reviewOnly/{ReviewOnlyTopBar,ReviewOnlyAppShell,ReviewOnlyStatusHero}.tsx`**: 일반 클릭 ETag 304 유지 + `Shift+Click` 강제 동기화(`pollGithubReviewsNow(true)`) 및 툴팁/토스트
6. **3축 문서 동기화 + 7일 경과 계획서 아카이브**:
   - `docs/app_map/{backend_team,frontend_team}.md`
   - `docs/{UI_SCENARIOS,FAILURE_MODES_AND_RECOVERY,TEST_COVERAGE_MATRIX}.md`
   - `important/performance_guidelines.md`, `docs/PERFORMANCE_GUIDELINES.md`
   - `npm run docs:archive`

---

## 4. 검증 계획

1. `cargo test --manifest-path src-tauri/Cargo.toml`
2. `npm run test` & `npm run check:perf`
3. `npm run check:map`
4. `npm run build`
5. 수정/신규 파일 900줄 이하 확인 및 결과 저장 (`docs/outgoing_review_status_accuracy_test_results_2026-12-23.txt`)
