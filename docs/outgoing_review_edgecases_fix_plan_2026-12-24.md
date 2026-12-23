# 내 PR(Outgoing) 리뷰 상태 · 경과 시간 불일치 전면 수정 계획서 (`S1`~`S18`)

> **작성일**: 2026-12-24  
> **연동 가드레일**: `important/review_guardrails.md` (`R-INV-01`~`R-INV-12`) · `docs/REVIEW_SYSTEM_INVARIANTS.md` (`R-INV-01`~`R-INV-16`) · `important/performance_guidelines.md`  
> **검증 결과**: `docs/outgoing_review_edgecases_test_results_2026-12-24.txt`

---

## 1. 사용자 확정 정책
1. **`S10` (`리뷰 받는 중` 최우선)**: 리뷰어를 1명이라도 기다리고(`requested`) 있다면 다른 리뷰어가 `changes_requested`를 남겼더라도 PR 전체 대표 상태는 항상 `리뷰 받는 중(waiting)`을 우선한다. (전원 응답 완료 후 한 번에 대응)
2. **`S5` (짧은 코멘트 잡담 필터링 금지)**: 짧은 1줄 코멘트도 중요한 리뷰 피드백일 수 있으므로 분류기(`poller_classifier.rs`)에서 필터링하지 않는다. 단 `R-INV-06` 중복 가드의 일상 댓글 비차단 규칙은 보존한다.
3. **UI 디자인 원칙**: 복잡하거나 눈아픈 배너/행 추가를 금지하고, 기존 칩/버튼/툴팁 위에서 깔끔하고 명확하게 표현한다(Zero-Blur 준수).

## 2. 900줄 상한 선제 분리
- `src-tauri/src/team/poller_authored_helpers.rs` 신설: `poller_authored.rs`의 순수 판별 함수 5종, `poller_classifier.rs`의 `has_already_reviewed_sha*`, 신규 `FormalDetailFetchState`·`has_already_commented_sha_since`·`effective_authored_activity_ms`·`pending_verify_prs` 큐 헬퍼를 통합 분리.
- `poller.rs`의 `schedule_delayed_verify_poll`을 `poller_authored.rs`로 이관해 모든 수정 파일을 900줄 미만으로 유지.

## 3. 시나리오별 수정 요약 (`S1`~`S18`)
- **`S1`**: `teamReviews.ts`에 상태 인식 경과 헬퍼(`resolveAssignmentDisplayMs`, `resolvePrDisplayActivityMs`, `formatAssignmentElapsedTooltip`) 추가 및 전 Outgoing UI(9곳) 적용. 10분 전 코멘트가 `10m`으로 즉시 표시되며, 툴팁에 응답 시각·요청 시각·응답 소요시간을 함께 제공(`isRequestedAssignmentStale`는 기존 요청 시각 유지).
- **`S2`**: `poller_classifier.rs` Step 2 `Requested` 할당의 `ts`를 `marker_ts` 기준으로 통일해 형제 리뷰어 활동에 의한 시각 오염 차단.
- **`S3`**: `poller.rs` 정렬·`outgoingOpenPrs.ts` `updatedMs`에 리뷰어 활동 시각 반영 + `ZenOutgoingReviewCard`/`ZenChillOutgoingStrip` `nowMs > 0` 안전 가드.
- **`S4`**: `UNTAGGED_COMMENT_PR_SYNC_GRACE_MS = 15_000` 도입으로 `sha_v2` Push 후 무태그 이슈 코멘트가 15초 이내 `pr.updated_at` 변동에 덮이지 않도록 보호(구 커밋 댓글은 `R-INV-04`대로 계속 `Requested` 복귀).
- **`S5`**: 짧은 댓글 비필터링 유지 및 `REVIEW_SYSTEM_INVARIANTS.md` §4 명문화.
- **`S6`**: 구 SHA `Approved`/`ChangesRequested` 위에 무태그 이슈 코멘트가 달려도 정식 판정을 유지하고 `updated_ms`만 갱신(`<!-- jjdr:review-sha head -->` 또는 명시 `Re-req` 시만 전환).
- **`S7`**: 새 커밋 Push로 자동 `Requested` 복귀 시 `requested_at_ms`를 Push 시각으로 앵커링해 7시간 거짓 지연 오경보 차단.
- **`S8`**: `ReviewerVerdictState.verdict_ts` 분리 + 동일 라운드 정식 판정 후 추가 코멘트 시 상태 유지·`updated_ms` 갱신(경과시간 최신화 및 `useReviewCommentNotifier` 알림 정상 발송).
- **`S9`**: `FORMAL_VERDICT_FOOTER_EDIT_GRACE_MS = 15_000` 적용으로 `monitor.rs` 2~5초 메타 푸터 편집에 의한 `Requested` 튐 차단(GitHub Web 수동 재요청 +60s 감지 유지).
- **`S10`**: `summarizeTeamReviews` 1 PR 2중 배지 카운트 제거 + `summarizeOutgoingPrStatus`·`resolveWorktreeOutgoingReviewStatus`·`resolveChillOutgoingRowKind` 전 표면 `waiting` 최우선 통일.
- **`S11`**: `dismissed`를 4곳 UI 모두에서 확인/재요청 필요(`action_needed`, `"해제됨"`/`"해제"`, `tone: "warn"`)로 통일.
- **`S12`**: `handleRerequestAll` 스킵 시에만 전용 `__all__` 강제 재요청 키 발급 → 단일 리뷰어 스킵으로 `[강제 전원 재요청]` 전환 방지.
- **`S13`**: `is_outgoing_pr_snapshot_changed_with_marker` 마커/잔존 `Commented` 정밀화 + `issue_comments_cache` 워밍 체크 + Page-2+ PR 304 완료 PR 12m/20m 서브 리소스 재확인.
- **`S14`**: `last_review_detail_fetch`를 `FormalDetailFetchState` 유계 재시도(최대 3회 · 60초 쿨다운, 해소 시 영구 종결) + 정식 리뷰 전용 `latest_formal_review_ts` 적용.
- **`S15`**: `compute_effective_request_ts` `+10s → +2s` 축소 + 낙관적 `updated_at` 서버 현재 시각 캡핑 + 현재 라운드 기준 `has_unconfirmed_marker_reviewer` + 180s 유예 만료 후 구 판정 비부활(`Requested` + 미확인 힌트 유지).
- **`S16`**: `schedule_delayed_verify_poll` 다중 PR ETag 일괄 초기화 큐(`pending_verify_prs`, `MAX=32`) + `commit_id: None` 고아 리뷰 `after_marker` 가드.
- **`S17`**: Incoming 중복 체크에 ETag 304 `/issues/comments` `has_already_commented_sha_since` 추가.
- **`S18`**: 새 코멘트 알림 시 `undismissAuthoredReviewByPr` 자동 숨김 해제 + `merge_body_marker_with_recent_tracker_with_pr_state` 타 PC 취소 비부활.
- **깔끔한 새 커밋 CTA**: `ReviewRequestPayload.has_unrequested_new_commit` 추가 + `isSameAuthoredReviews` 동기화 + `ZenOutgoingReviewCard` 상단 재요청 버튼만 은은한 `새 커밋 재요청`으로 전환(요소 증가 0).
