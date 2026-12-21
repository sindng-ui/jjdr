# JJDR 8대 UX 개선 · 자동리뷰 고아 정리 · GitHub API Rate Limit 완화 구현 계획서

> **작성일**: 2026-12-21  
> **대상 영역**: Radar v2 · Terminal Drawer · Zen Reviews · Zen Dispatch (우주/리스트) · Time to Chill · Auto-Review 백엔드(고아 정리 & GitHub API 쿼터 방어)  
> **가드레일**: Zero-Blur 전면 준수 · 소스 파일 `900줄` 상한 유지 · `useShallow`/원자 구독 격리 · 3축 문서(`APP_MAP.md` / `docs/UI_SCENARIOS.md` / `important/performance_guidelines.md`) 동시 동기화

---

## 1. 8개 요구사항 및 설계 요약

1. **Radar 좌측 Worktree 리뷰 상태 표시 (`src/utils/worktreeReviewStatus.ts`, `RadarWorktreeRow.tsx`, `WorktreePrBadgePopover.tsx`)**:
   - `teamEnabled` ON 시 단일 O(1) 원자 셀렉터(`authoredReviewsByPr` → `authoredReviewsByBranch`)로 해당 워크트리 PR의 Outgoing 리뷰 상태만 조회.
   - `#PR` 뱃지 색상·인라인 라벨 통합(`#123 · 수정` / `#123 · 리뷰중` / `#123 · 코멘트` / `#123 · ✓`) 및 `#PR` 생략 시 초슬림 단독 필 표시, 호버 툴팁에 리뷰어별 전체 상태 노출.
   - `WorktreePrBadgePopover` 상단에 리뷰어 상태 1줄 요약 추가.

2. **Zen Reviews `My Open PRs` 3순위 그룹 묶기 (`src/utils/zenReviews.ts`, `ZenOutgoingReviewsColumn.tsx`)**:
   - 기본 `요청한 PR` 탭을 3개 접이식 그룹으로 분류(`groupOutgoingReviewsByStage`):
     - 1순위: **리뷰 받는 중** (`requested` 1명 이상 대기)
     - 2순위: **확인 · 수정 필요** (모든 리뷰어 응답 완료 + `changes_requested` 또는 `commented` 존재)
     - 3순위: **승인 완료 · 기타** (전원 `approved`, `dismissed`, 미지정 등 나머지)
   - 접힘 상태는 `jjdr.zen_outgoing_groups_collapsed.v1`(고정 3키)로 영속화하며, 접힘 시 내부 카드 미렌더(0-cost).

3. **우측 터미널 상단 `#PR` 번호 고시인성 표시 (`useDrawerWorkspaceSlots.ts`, `TerminalDrawerHeader.tsx`, `AttachedTerminalDrawer.tsx`)**:
   - 활성 워크트리 한정 O(1) 조회(`resolveTerminalHeaderPrBadge`)로 자동 리뷰 Job PR# / 수동 PR / 자동 감지 PR / 미션 PR을 해소.
   - `StatusBadge` 바로 옆에 `shrink-0` 고대비 `#PR` 알약 배지 상시 표시(리뷰 상태 색상 연동, 클릭 시 일반 워크트리는 `WorktreePrBadgePopover`, 자동 리뷰는 GitHub PR 바로 열기).

4. **Zen Dispatch 우주 모드 카드 이름 가림 수정 (`ZenDispatchPlanetNode.tsx`, `zenMode.css`)**:
   - 3종 노드(PR/MERGED/일반)의 `.zen-dispatch-hover-action`을 `-top-3.5`에서 카드 바깥 위 `bottom-full right-2 pb-1.5` 투명 호버 브릿지 래퍼로 이동(겹침 0px, 호버 끊김 0%).
   - 상단 가장자리(`layout.y < 18`) 노드는 자동으로 카드 아래쪽(`top-full pt-1.5`)으로 플립.

5. **Zen Dispatch 리스트 모드 좌측 프로젝트 컬럼 폭 확장 (`zenDispatchFormal.ts`, `ZenDispatchFormalStage.tsx`, `ZenDispatchFormalRow.tsx`)**:
   - `computeFormalProjectColWidthPx(clusters, widthTier)`로 표시 프로젝트명 최대 길이에 맞춰 티어별 넉넉한 범위(`wide 184~228px`, `medium 148~180px`, `compact 118~140px`)에서 일괄 폭 산출.

6. **Time to Chill Working 기본 표시 개수 `5 → 6` (`ZenChillClassicWorking.tsx`)**:
   - `CHILL_CLASSIC_INITIAL_VISIBLE_LIMIT = 6`으로 상향.

7. **Radar 자동리뷰 `(detached)` + `'정리 대기 중'` 멈춤 근본 해결**:
   - `lifecycle.rs`: 삭제 실패 시 `worktreeMeta` 조기 삭제 금지(즉시 삭제 성공 또는 백그라운드 재시도 성공 시에만 삭제).
   - `launcher.rs`: 워크트리 생성 직후 `save_worktree_meta` + `emit_jobs` 즉시 동기화(네트워크 호출 전).
   - `pr_worktree.rs`: `git worktree add --detach` 실패/타임아웃 시 부분 생성 디렉토리/등록 즉시 best-effort 정리.
   - `jobs.rs`: `Acked`/`Failed` FIFO 상한 퇴출 시 `worktree_path`/`cleanup_worktree_path` 보유 잡 보호.
   - `appStoreHelpers.ts`: `isSameAutoReviewJobs`에 `worktree_path` 비교 추가.
   - `orchestrator.rs` / `recovery.rs`: 고아 청소 주기 `10분 → 3분`(`min_age_secs = 120` 유지), 제거 시 `jjdr:team-worktree-removed` 발행.
   - `radarAutoReview.ts` / `RadarWorktreeRow.tsx`: 경로에서 PR 번호 파싱 폴백(`PR #N (임시 리뷰)`) 및 고아/`delete_failed` 원클릭 `[정리]` 버튼 제공.

8. **다중 동시 실행 시 `gh api` Rate Limit & Timeout 5중 방어**:
   - **Layer 1**: `poller_authored.rs` PR 단위 변경 감지(미변경 PR 304/쓰로틀), `launcher.rs` 캐시 우선·ETag 기반 baseline 수집, `monitor.rs` `fetch_pr_reviews_with_cache` ETag 재사용, `poller_reconcile.rs` 304 중복 상세조회 제거, `poller_discovery.rs` 쿨다운 완화, `team_author.rs` `list_my_open_prs` 신선 캐시 우선 반환.
   - **Layer 2**: `github_api.rs` 타임아웃 `12s → 30s` / connect `6s → 10s`, 전역 `Semaphore(3)` + 잔여량 페이싱(`250ms`/`800ms`), 무료 `GET /rate_limit` 5분 주기 프로브로 REST+GraphQL 통합 잔여량 감시; `rate_limit.rs` 활성 워커 `>= 4` 시 폴링 주기 최소 `120s` 양보 및 다단계 백오프.
   - **Layer 3**: `lifecycle.rs` / `orchestrator.rs` 자동 리뷰 6초 기동 스태거링 + Circuit Breaker 대기 + 저잔여량(`<500`) 동시성 `1` 자동 축소.
   - **Layer 4**: `pr_context.rs` 신설 — 0-API 로컬 `.jjdr-review/pr-<N>-context.md` 프리패치 및 로컬 `git diff` 우선 사용 가이드 첨부.
   - **Layer 5**: `reject.rs` `detect_quota_exhausted`에서 GitHub API rate limit 오탐 제외, `monitor.rs`/`retry.rs`에서 GitHub rate limit/timeout 시 Reset 시각 반영 지수 백오프 자동 재시도, `ZenReviewsView.tsx`/`ReviewOnlyTopBar.tsx` 경고 임계 `<500 → <1000`.

---

## 2. 검증 기준
- 신규/보강 단위 테스트 추가 후 `npm run test`, `npm run check:perf`, `npm run check:map`, `npm run build`, `cargo test` 전부 PASS.
- 모든 수정·신규 소스 파일 900줄 이하 및 Zero-Blur 준수 확인.
- 테스트 결과는 `docs/eight_ux_review_ratelimit_test_results_2026-12-21.txt`로 저장.
