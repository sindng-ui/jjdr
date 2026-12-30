# 리뷰어 지정 모달·수동 PR 모달 jjdr 요청 한정 `Requested` 배지 정비 구현 계획서

- **작성일**: 2026-12-30
- **대상 시나리오**: `S6-4` (수동 PR 리뷰 요청), `S6-5` (리뷰어 선택 & 3-Tier 모델 피커 모달)

## 1. 배경 및 원인 진단
- PR 생성 시 GitHub `CODEOWNERS` 또는 기본 리뷰어 설정으로 자동 배정된 인원이 `candidate.already_requested_reviewers`(`pr.requested_reviewers`)에 포함되어, 실제로 jjdr에서 AI 리뷰 요청을 보내지 않았는데도 리뷰어 지정 모달 즐겨찾기 칩에 한글 `'요청됨'`, 전체 목록 행에 `'Already requested'`, 수동 PR 선택 모달에 `'· 요청됨: @...'`로 표시되어 혼동이 발생했습니다.
- 기존 jjdr 리뷰 상태 체계(`AuthorReviewStatusBar` / `formatAssignmentChip`)처럼 **실제 jjdr `authoredReviews`에서 `status === "requested"`로 추적 중인 리뷰어만 영문 `Requested`로 표시**하도록 기준과 문구를 통일합니다.

## 2. 구현 내용
1. **순수 추출 유틸 추가 (`src/utils/reviewerPicker.ts`)**
   - `collectJjdrRequestedReviewers(authoredReviews, repoUrl, prNumber)`: `authoredReviews`에서 매칭 PR(동일 정규화 repo + PR 번호, 복수 시 최신 `created_ms`)의 `status === "requested"` 리뷰어만 소문자 정규화·중복 제거·정렬 후 콤마 결합 문자열로 반환(Zustand 원시 문자열 `Object.is` 동등성으로 폴링 무변경 리렌더 0회).
   - `buildJjdrRequestedByPrMap(authoredReviews)`: `${normRepo}#${prNumber}` → `string[]` O(1) 조회 맵 생성(최신 `created_ms` 우선, `requested` 없으면 키 삭제).
2. **즐겨찾기 칩 바 (`src/components/team/FavoriteReviewersStrip.tsx`)**
   - `alreadyRequestedSet` prop → `jjdrRequestedSet`으로 교체.
   - 한글 `'요청됨'` 배지 및 `'이미 요청됨'` 툴팁 제거 → 실제 jjdr 요청 중인 경우에만 영문 `Requested` 배지 및 `jjdr Requested` 툴팁 표시(현재 커밋 완료 시 `완료` 배지 유지).
3. **전체 리뷰어 후보 행/목록 (`ReviewerCandidateList.tsx`, `ReviewerCandidateRow.tsx`)**
   - `item.already_requested` 기반 `'Already requested'` 배지 제거 → `jjdrRequestedSet` / `jjdrRequested` prop으로 실제 jjdr 요청 중인 리뷰어만 영문 `Requested` 배지 표시.
4. **리뷰어 피커 모달 (`src/components/team/ReviewerPickerModal.tsx`)**
   - 원시 셀렉터 `jjdrRequestedKey` + `EMPTY_STRING_SET` 재사용 `jjdrRequestedSet`으로 전환하고 기존 `alreadyRequestedSet` `useMemo` 제거.
   - `listRepoReviewers` / `searchGithubReviewers` 호출 시 `alreadyRequested` 인자로 `[]` 전달(Rust IPC 시그니처 하위 호환 유지).
5. **수동 PR 선택 모달 (`src/components/team/ManualPrReviewModal.tsx`)**
   - `pr.already_requested_reviewers` 기반 `'· 요청됨: ...'` 제거 → `buildJjdrRequestedByPrMap(authoredReviews)` 기반 실제 jjdr 요청 리뷰어만 `'· Requested: @...'` 표시(Zero-Project `"__remote__"` 모드 포함 일관 지원).
6. **회귀 테스트 및 문서 3축 동기화**
   - `src/utils/reviewerPicker.test.ts`: `collectJjdrRequestedReviewers` / `buildJjdrRequestedByPrMap` 단위 테스트 추가.
   - `src/utils/__tests__/reviewHardening.test.ts`: 4개 모달/컴포넌트 정적 회귀 가드 추가(`alreadyRequestedSet`/`요청됨`/`item.already_requested`/`Already requested`/`pr.already_requested_reviewers` 재유입 영구 차단).
   - `docs/app_map/frontend_team.md`, `docs/UI_SCENARIOS.md`(`S6-4`, `S6-5`), `docs/TEST_COVERAGE_MATRIX.md`(`S6-5`) 동기화.

## 3. 검증 게이트
- `npm run check:review`
- `npm run check:perf`
- `npm run check:map`
- `npm run build`
- `git grep -n "요청됨\|Already requested" src/` (0건 확인)
