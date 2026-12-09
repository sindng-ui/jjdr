# 자동 PR 리뷰 UX & 상태 정확도 개선 구현 계획 (2026-12-10)

## 개요
자동 PR 리뷰 기능의 실사용 편의성과 상태 판정 정확도를 높이기 위해 5가지 핵심 개선사항과 3가지 정신력 절감 UX를 일괄 구현합니다.

## 주요 구현 항목
1. **`[AI 코멘트 반영]` 모달 다중 리뷰어 선택 + 원자적 배치 재요청**
   - `GlobalQuickDispatchPopover`에서 PR의 전체 요청 리뷰어별 체크박스 + 전체 선택/해제 제공.
   - `rerequest_authored_team_reviews` (Rust) + `tauriTeamBridge.ts` + `useAutoRerequestWatcher` PR 단위 그룹핑으로 다중 리뷰어 동시 재요청 시 GitHub 마커 덮어쓰기 레이스 원천 차단.
2. **Companion Rail 2줄 컴팩트 신호등 카드**
   - `CompanionReviewsStrip`에서 `#PR` 오른쪽에 PR 요약 상태(`수정요청` / `대기 1/2` / `대기중` / `완료` / `승인`) + 제목 + `7m` + 1클릭 `[AI반영]` + 아래줄 `@리뷰어` 칩 표시.
3. **Zen 상단 & Reviews 좌측 `'완료'`/`'Reviewed'` 접힘 삭제**
   - 머지/클로즈 전 모든 오픈 PR을 `ZenChillOutgoingStrip`과 `ZenOutgoingReviewsColumn`에 상시 표시.
4. **`changes_requested` → 재요청 → `commented` 상태 고착 수정**
   - `poller_classifier.rs`에서 이전 라운드(`prev.ts < marker_ts`) 또는 구 커밋의 `CHANGES_REQUESTED`/`APPROVED` 이후 새 `COMMENTED` PR 리뷰 및 `gh pr comment` 이슈 코멘트가 즉시 `Commented`로 전환되도록 교정.
5. **전 화면 요청 경과 시간(`7m`) 일관 표시**
   - `ReviewAssignmentView.requested_at_ms` / `ReviewRequestPayload.requested_at_ms` 전달 + `formatCompactElapsed` + BG 절전 `useRelativeTimeTick` 훅을 Zen, Reviews, Companion, `AuthorReviewStatusBar`, Living Pill에 일관 적용.
6. **정신력 절감 UX 3종**
   - Companion · Zen 상단 팝오버 1클릭 `[AI 코멘트 반영]` 추가.
   - 다중 리뷰어 코멘트 프롬프트 전원 자동 포함 + `[↻ 전원 재요청]` 버튼 추가.
   - `ReviewCommentAlertModal` 어느 화면에서든 Quick Dispatch 모달로 통일.
