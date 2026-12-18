# Reviews 탭 `My Open PRs` 전체 오픈 PR(Repo별) 전환 구현 계획 (2026-12-18)

## 1. 목표 및 제약 사항
- 대상: `Reviews` 탭 좌측 `My Open PRs` (`ZenReviewsView` / `ZenOutgoingReviewsColumn`)
- 제외 범위: Companion(미니모드) 및 Review-Only(리뷰 전용 모드), Rust 백엔드 스키마 확장, 필터 칩/검색바/미요청 카드 인라인 요청 버튼/페이지네이션은 제외.
- 기본값: 기존과 동일하게 `jjdr`로 리뷰 요청한 내 PR만 표시(`"requested"`).
- 핵심 요구사항:
  1. **쉬운 전환**: `My Open PRs` 헤더의 `<SlidingPillTabs>`로 `요청한 PR` ↔ `전체` 1클릭 전환(각 건수 표시, 세션 내 탭 이동 시 유지, 앱 재시작 시 기본 `"requested"`).
  2. **Repo별 통합 표시 · 다중 정렬 · 수동 순서 변경**:
     - `authoredReviews` + `myOpenPrs`를 정규화 Repo URL + PR 번호로 중복 제거 병합해 리뷰중인 PR(`ZenOutgoingReviewCard`)과 미요청 PR(`ZenMyOpenPrCard`)을 Repo별로 표시.
     - 6종 Repo 정렬: `최근 활동순`, `리뷰중 우선`, `미요청 많은순`, `PR 많은순`, `이름순 (A-Z)`, `수동 순서`.
     - Windows WebView2 안전 `usePointerReorder` 드래그 및 헤더 `↑`/`↓` 버튼으로 수동 Repo 순서 변경(이동 시 자동 `수동 순서` 전환).
  3. **Repo별 접기/펼치기**:
     - 개별 Repo 헤더 클릭 접기/펼치기(접힘 시 내부 카드 미렌더 = 0-cost) + 1클릭 `[모두 접기]`/`[모두 펼치기]`.
     - 정렬·수동 순서(최대 100건)·접힘 상태(최대 100건)는 `localStorage`(`jjdr.outgoing_prs_view.v1`)에 영속 저장.

## 2. 변경 파일
- 신규:
  - `src/utils/outgoingOpenPrs.ts`
  - `src/utils/outgoingOpenPrs.test.ts`
  - `src/components/zen/ZenMyOpenPrCard.tsx`
  - `src/components/zen/ZenOutgoingRepoGroup.tsx`
  - `src/components/zen/ZenOutgoingAllPrsPanel.tsx`
- 수정:
  - `src/components/zen/ZenOutgoingReviewCard.tsx`
  - `src/components/zen/ZenOutgoingReviewsColumn.tsx`
  - `src/components/zen/ZenReviewsView.tsx`
- 문서 동기화:
  - `docs/app_map/frontend_team.md`
  - `docs/UI_SCENARIOS.md` (`S6-2`)
  - `docs/STATE_AND_PERSISTENCE_SCHEMA.md`
  - `docs/TEST_COVERAGE_MATRIX.md`
