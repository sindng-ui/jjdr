# 리뷰어 지정 모달(`ReviewerPickerModal`) 즐겨찾기 칩 복구 및 즐겨찾기 집중 모드 구현 계획서

- **작성일**: 2026-12-30
- **대상 시나리오**: `S6-5` (리뷰어 선택 & 3-Tier 모델 피커 모달)

## 1. 배경 및 원인 진단
1. **즐겨찾기 칩 미표시 회귀 (`be83c78`, v0.9.3-beta.2)**:
   - `ReviewerPickerModal.tsx`의 `favoriteQuickPicks`에 `!alreadyRequestedSet.has(norm)` 필터가 추가되면서, 이미 요청이 걸려 있는 PR(기존 요청 PR, CODEOWNERS 자동 배정, 등급 변경 재요청 등)을 열었을 때 `★ 즐겨찾기` 오른쪽의 즐겨찾기 칩이 사라지는 문제가 발생했습니다.
2. **평소 불필요한 전체 리뷰어 목록 노출**:
   - 즐겨찾기를 등록해 둔 이후에는 대부분 즐겨찾기 인물들에게만 리뷰를 요청하지만, 모달을 열 때마다 수십 명의 전체 리뷰어 목록이 기본 노출되고 매번 `listRepoReviewers` API를 호출했습니다.

## 2. 구현 내용
1. **순수 로직 모듈 분리 (`src/utils/reviewerPicker.ts`)**:
   - `resolveFavoriteQuickPicks`: 본인(`myGithubId`)과 PR 작성자(`prAuthorId`)만 제외하고 정규화·중복 제거(`already_requested`는 절대 제외하지 않음).
   - `resolveInitialAllReviewersExpanded`: 즐겨찾기 0명일 때만 `true`, 1명 이상일 때 `false`.
   - `shouldShowAllReviewersPanel`: 즐겨찾기 0명 / 명시적 펼침 / 검색어 입력 시에만 `true`.
   - `shouldLazyFetchRepoReviewers`: 전체 리뷰어 목록이 열렸고 미로드·비로딩 상태일 때만 `true`.
2. **즐겨찾기 칩 바 분리 (`src/components/team/FavoriteReviewersStrip.tsx`, `React.memo`, Zero-Blur)**:
   - `★ 즐겨찾기` 텍스트 오른쪽에 등록된 즐겨찾기 인물 칩을 상시 노출.
   - 이미 요청된 인물은 `요청됨` 배지, 현재 커밋 완료 인물은 `완료` 배지를 표시하고 클릭 재선택(등급 변경·재요청)을 허용.
   - 우측 `[편집]` / `[완료]` 미니 토글로 전체 목록을 펼치지 않고도 안전하게 즐겨찾기 해제 가능.
   - 즐겨찾기 0명 시 1줄 온보딩 안내 문구 표시.
3. **`ReviewerPickerModal.tsx` 통합 및 성능 개선**:
   - 즐겨찾기 1명 이상인 레포에서 전체 리뷰어 목록(`ReviewerCandidateList`)을 기본 접힘(0-DOM 미마운트) 및 `listRepoReviewers` Lazy Fetch(0-API, 0ms 오픈)로 전환.
   - 하단 1줄 토글 바(`▸ 전체 리뷰어 보기 · 즐겨찾기 추가` ↔ `▾ 전체 리뷰어 접기`) 및 검색어 입력 시 자동 펼침/지움 시 자동 접힘 구현.
   - `repoFetchGenRef` 세대 가드로 빠른 PR 전환 시 stale 응답 차단, `selectedIdsRef`로 `toggleReviewer` 중첩 `setState` 제거, Header/Body/Footer 스크롤 레이아웃 안전화.
4. **회귀 테스트 및 문서 동기화**:
   - `src/utils/reviewerPicker.test.ts` 신설 및 `package.json` `check:review` 등록.
   - `src/utils/__tests__/reviewHardening.test.ts`에 즐겨찾기 칩 숨김 재발 방지 정적 가드 추가.
   - `docs/app_map/frontend_team.md`, `docs/UI_SCENARIOS.md`(`S6-5`), `docs/TEST_COVERAGE_MATRIX.md` 동기화.

## 3. 검증 게이트
- `npm run check:review`
- `npm run check:perf`
- `npm run check:map`
- `npm run check:flow`
- `npm run build`
