# 내 오픈 PR "수정 중" 워크트리 스피너 표시 구현 계획

> **목표**: Reviews의 내 PR(`My Open PRs`), Time to Chill(Classic & Scenic), 미니모드(Companion Rail)에서(**리뷰 전용 모드 제외**) 내가 Open한 PR과 연결된 로컬 워크트리가 현재 작업 중(`bucket === "running"`)일 때 **스피너 + "수정 중"** 상태를 한눈에 파악하고, 클릭 1회로 해당 터미널로 바로 이동/Peek할 수 있도록 구현합니다.

---

## 1. 적용 범위 & 제외 대상

| 화면 | 세부 위치 | 표시 방식 | 클릭 동작 |
| :--- | :--- | :--- | :--- |
| **Reviews → My Open PRs** | `요청한 PR` 탭 (`ZenOutgoingReviewCard`) | `PR #N` 배지 바로 옆에 `[⟳ 수정 중]` 알약 | 필터 자동 해제 + Radar 전환 + 해당 터미널 열기 |
| **Reviews → My Open PRs** | `전체` 탭 (`ZenOutgoingReviewCard` + 미요청 `ZenMyOpenPrCard`) | 동일 `[⟳ 수정 중]` 알약 | 동일 (터미널 바로 열기) |
| **Reviews → My Open PRs** | `전체` 탭 Repo 아코디언 헤더 (`ZenOutgoingRepoGroup`) | 레포 내 수정 중인 PR이 1건+이면 `[⟳ 수정중 N]` 미니 배지 (접혀 있을 때도 즉시 인지) | 아코디언 펼침(헤더 클릭 유지) |
| **Time to Chill (Classic)** | Quiet Lounge `요청한 리뷰` 행 (`ZenChillClassicReviews`) | 행 좌측 `#N` 옆에 `[⟳ 수정 중]` 콤팩트 배지 | `e.stopPropagation()` → 우측 드로어 터미널 Peek |
| **Time to Chill (Scenic)** | 상단/Ambient 트레이 알약 (`ZenChillOutgoingStrip`) | `#N` 알약 좌측에 스카이 스피너(`.jjdr-run-spinner-xs`) + 스카이 보더 강조 | 스피너 클릭 시 터미널 Peek, 알약 나머지 클릭 시 팝오버 |
| **Time to Chill (공용 팝오버)** | `ZenOutgoingPrPopover` | 헤더 `PR #N` 옆에 `[⟳ 수정 중]` 배지 + 기존 `[터미널 Peek]` 버튼과 동일 매칭 기준 통일 | 터미널 Peek |
| **미니모드 (Companion Rail)** | `보낸 요청` 행 (`CompanionReviewsStrip` → `CompanionOutgoingReviewRow` 분리) | 1줄 `#PR` + 상태 배지 옆에 `[⟳ 수정중]` 콤팩트 배지 (기본 / `expanded` 모드 모두) | `e.stopPropagation()` → Full 확장 + Radar 해당 터미널 열기 |
| **리뷰 전용 (`review_only`)** | `src/components/reviewOnly/*` | **완전 제외 (변경 없음)** | — |

---

## 2. 핵심 아키텍처 & Zero Re-Render 설계

### 2.1 신규 공용 순수 매칭 엔진: `src/utils/prWorkingStatus.ts`

1. **실행 중 세션 수집 대상 (필터 무관 전역 기준)**
   - 전역 `state.computed.allSessions` 중 `s.terminal.state === "live" && s.bucket === "running" && !isPlainShellSession(s)`인 세션만 추출합니다.
   - `matrixLanes` / `byBucket.running`은 검색어·프로젝트 필터가 적용되므로 사용하지 않으며, 순수 셀렉터 내부에서 `WeakMap` 캐시와 함께 처리해 필터 적용 중이거나 한 워크트리에 `ready` + `running` 탭이 공존하는 경우에도 누락 없이 감지합니다.
   - **자동 리뷰 임시 워크트리 완전 제외**: `isAutoReviewWorktreePath(s.worktreePath)` 또는 `autoReviewJobsByWorktree[normWt]` 또는 `s.terminal.labels["jjdr.role"] === "auto_review"`인 세션은 무조건 제외합니다.

2. **워크트리 ↔ PR 매칭 우선순위 (`worktreePrBadge.ts`와 1:1 정합)**
   - **1순위 — 수동 PR 지정 (`worktreeMeta[normWt].pr_number`)**: `#PR` 뱃지 팝오버나 카드 편집 모달에서 수동 지정한 번호 최우선 (`source: "manual"`).
   - **2순위 — 명시적 숨김 (`worktreeMeta[normWt].pr_badge_hidden === true`)**: 수동 번호가 없고 숨김 처리된 워크트리는 자동 매칭에서 제외.
   - **3순위 — 브랜치/프로젝트 자동 감지 (`myOpenPrByProjectBranch[`${projectId}::${branch}`]`)**: `!isMain` 워크트리에서 브랜치가 내 오픈 PR과 자동 매칭된 경우 (`source: "auto_branch"`).
   - **4순위 — 프롬프트 기반 PR 감지 (`autoMissionByWorktree[normWt]`)**: `source === "prompt" && kind !== "review" && prNumber !== null`인 경우 (`[AI 코멘트 반영]` 실행 직후 등, `source: "auto_prompt"`).
   - **5순위 — Authored PR `head_branch` 폴백**: 동일 프로젝트 내 `!isMain && !prBadgeHidden && prNumber === null` 조건에서 `head_branch` 대소문자 무시 일치 시 (`source: "branch_only"`).

3. **다중 레포(멀티 프로젝트) 동일 PR 번호 충돌 차단**
   - `findRunningWorkerForPr(index, query)`는 `{ repoUrl, prNumber, headBranch?, projectIds? }` 기준으로 조회합니다.
   - 워커에 `repoKey`(`prUrl` 또는 `autoOpenPr.repo_url`에서 추출)가 있으면 대상 `repoUrl`의 `targetRepoKey`와 반드시 일치해야 하며, 대상 PR이 매핑되는 로컬 `projectIds` 집합이 존재하면 워커의 `projectId`가 그 집합에 포함될 때만 매칭합니다.
   - 동일 PR에 2개 이상 워크트리가 동시에 작업 중이면 우선순위(`manual` > `auto_branch` > `auto_prompt` > `branch_only`) 최상위 대표 워커와 총 개수(`count`)를 함께 반환합니다.

4. **0-Re-Render `WeakMap` 캐시 & 커스텀 훅 (`src/hooks/useRunningPrWorkers.ts`)**
   - `WeakMap<object, CachedRunningPrIndex>`를 `state.computedStructureToken`에 키잉하고, `worktreeMeta`, `myOpenPrByProjectBranch`, `myOpenPrs`, `autoMissionByWorktree`, `autoReviewJobsByWorktree`, `projects` 참조가 동일하면 **O(1) 캐시 히트**로 원시 시그니처 문자열 `sig`를 반환합니다.
   - 30ms `applyBatch` 및 280ms `preview_delta` / `elapsed_delta` 틱에서는 `computedStructureToken`이 유지되므로 **리렌더 0회**를 보장합니다.
   - `useRunningPrWorkers(enabled: boolean)` 훅은 `enabled === false`일 때 빈 상수 `EMPTY_RUNNING_PR_WORKER_INDEX`를 즉시 반환합니다(0-cost).

### 2.2 공용 UI & CSS

- **`src/index.css`**:
  - 기존 `.jjdr-run-spinner` 아래에 Tailwind v4 캐스케이드에 안전한 소형 사이즈 모디파이어 `.jjdr-run-spinner-sm`(11px) / `.jjdr-run-spinner-xs`(10px)를 추가합니다.
  - 기존 `:root[data-jjdr-idle="true"] .jjdr-run-spinner` 및 `@media (prefers-reduced-motion: reduce)` 정지 규칙을 그대로 상속받아 **BG/모니터 OFF 절전 100% 준수**를 유지합니다.
- **`src/components/shared/PrWorkingSpinnerBadge.tsx`** (`React.memo`, Zero-Blur):
  - `variant`: `"pill"` | `"compact"` | `"scenic"` | `"repo_group"`
  - 호버 툴팁에 워크트리 표시명, AI 이름(`Claude`/`Codex`/`Gemini` 등), 다중 워커 수, `"클릭하여 터미널 열기"` 안내를 포함합니다.
  - `onClick` 제공 시 `<button type="button">`으로 렌더링하고 `e.stopPropagation()`을 호출해 부모 행/카드의 GitHub 열기나 팝오버 토글과 충돌을 차단합니다.

### 2.3 화면별 클릭 동작 & 500줄/900줄 리팩토링

- **Reviews 탭 (`ZenOutgoingReviewsColumn`)**:
  - `App.tsx`에서 `viewMode === "reviews"`일 때 드로어가 숨겨지므로, 스피너 클릭 시 검색/프로젝트/그룹 필터 자동 해제 + `setViewMode("radar")` + `selectCardAndAttach({ cardKey, address, attach: true, remember: true, focusTerminal: true })`로 즉시 해당 터미널을 엽니다.
- **Time to Chill (`ZenEmptyBriefing`, `ZenChillClassicReviews`, `ZenChillOutgoingStrip`, `ZenOutgoingPrPopover`)**:
  - `ZenEmptyBriefing.tsx`에서 `useRunningPrWorkers(teamEnabled)`를 `buildChillOutgoingSummary`에 전달해 `linkedWorkingSession`과 `workingInfo`를 일원화합니다(`ZenModeView.tsx` 870줄은 수정하지 않음).
  - `ZenChillClassicReviews` / `ZenChillOutgoingStrip`에서 `<button>` 중첩 경고를 피하기 위해 상위 행/알약은 `div[role="button"]`으로 안전하게 정리하고, 스피너 버튼 클릭 시 `onPeekSession`을 호출합니다.
- **Companion Rail (`CompanionRailView`, `CompanionReviewsStrip` → `CompanionOutgoingReviewRow` 분리)**:
  - `CompanionReviewsStrip.tsx`(현재 713줄)에서 Outgoing PR 행을 `src/components/rail/CompanionOutgoingReviewRow.tsx` (`React.memo`)로 분리해 ~520줄 수준으로 경량화하고 900줄 상한 여유를 확보합니다.
  - `CompanionRailView.tsx`의 `handleOpenTerminal`을 전달해 스피너 클릭 시 1클릭 Full 확장 + Radar 해당 터미널 이동을 지원합니다.

---

## 3. 변경 파일 목록

### 신규 생성
1. `src/utils/prWorkingStatus.ts` — PR↔실행중 워크트리 매칭 순수 엔진 + `computedStructureToken` `WeakMap` O(1) 시그니처 셀렉터
2. `src/utils/prWorkingStatus.test.ts` — 단위 테스트(수동 `#PR`, `pr_badge_hidden`, 자동 브랜치, 프롬프트 매칭, 멀티 레포 동일 PR# 충돌 방지, 자동 리뷰 워크트리 제외, `WeakMap` 캐시 안정성 등)
3. `src/hooks/useRunningPrWorkers.ts` — `useRunningPrWorkers(enabled)` 0-리렌더 훅
4. `src/components/shared/PrWorkingSpinnerBadge.tsx` — Zero-Blur 공용 수정 중 스피너 배지
5. `src/components/rail/CompanionOutgoingReviewRow.tsx` — `CompanionReviewsStrip.tsx`에서 분리한 Outgoing PR 행 컴포넌트
6. `docs/pr_working_spinner_plan_2026-12-18.md` — `docs/` 폴더 영속 구현 계획서
7. `docs/pr_working_spinner_test_results_2026-12-18.txt` — 구현 완료 후 테스트 결과 기록

### 수정
1. `src/index.css` — `.jjdr-run-spinner-sm`, `.jjdr-run-spinner-xs` 추가
2. `src/utils/zenChillOverview.ts` — `buildChillOutgoingSummary`에 `runningPrWorkers` 교차 매칭 연동 (`workingInfo` + `linkedWorkingSession` 일원화)
3. `src/utils/zenChillOverview.test.ts` — `runningPrWorkers` 연동 테스트 케이스 추가
4. `src/components/zen/ZenOutgoingReviewsColumn.tsx` — `useRunningPrWorkers(true)` 조회 + `handleOpenWorkingTerminal` 콜백 전달
5. `src/components/zen/ZenOutgoingReviewCard.tsx` — `workingMatch` prop으로 `PR #N` 옆 `[⟳ 수정 중]` 스피너 배지 표시
6. `src/components/zen/ZenOutgoingAllPrsPanel.tsx` — `runningPrWorkers` + `onOpenWorkingTerminal` 전달
7. `src/components/zen/ZenOutgoingRepoGroup.tsx` — 헤더 `[⟳ 수정중 N]` 요약 + 내부 `ZenOutgoingReviewCard` / `ZenMyOpenPrCard`에 `workingMatch` 전달
8. `src/components/zen/ZenMyOpenPrCard.tsx` — 미요청 오픈 PR에도 `[⟳ 수정 중]` 스피너 배지 표시
9. `src/components/zen/ZenEmptyBriefing.tsx` — `useRunningPrWorkers(teamEnabled)` 호출 후 `buildChillOutgoingSummary` 전달
10. `src/components/zen/ZenChillClassicReviews.tsx` — 행 좌측 `[⟳ 수정 중]` 스피너 배지 표시 + 클릭 시 `onPeekSession` (버튼 중첩 방지 `role="button"` 정리)
11. `src/components/zen/ZenChillOutgoingStrip.tsx` — Scenic 알약 내 스피너 표시 + 스피너 클릭 시 `onPeekSession` (버튼 중첩 방지 `role="button"` 정리)
12. `src/components/zen/ZenOutgoingPrPopover.tsx` — 팝오버 헤더에 `[⟳ 수정 중]` 배지 표시
13. `src/components/rail/CompanionRailView.tsx` — `CompanionReviewsStrip`에 `onOpenTerminal={handleOpenTerminal}` 전달
14. `src/components/rail/CompanionReviewsStrip.tsx` — `useRunningPrWorkers(teamEnabled)` 연동 + `CompanionOutgoingReviewRow` 위임

### 문서 3축 동기화
1. `docs/app_map/frontend_core.md`, `docs/app_map/frontend_team.md`, `docs/app_map/frontend_views.md`, `docs/app_map/frontend_zen.md` — 신규/변경 파일·Export 반영
2. `docs/UI_SCENARIOS.md` (`S5-4`, `S6-2`, `S8-2`) 및 `docs/TEST_COVERAGE_MATRIX.md` 업데이트

---

## 4. 검증 계획

1. `npm run test` — 신규 `prWorkingStatus.test.ts` 포함 전체 Vitest 스위트 PASS
2. `npm run check:perf` — Zero-Blur, 900줄 상한, `strictDirs` 전체 맵 구독 금지 가드레일 PASS
3. `npm run check:map` — `APP_MAP.md` 및 `docs/app_map/*.md` 링크·커버리지·용량 PASS
4. `npm run build` — TypeScript 타입체크 + Vite 프로덕션 번들 무경고 PASS
5. 테스트 결과 `docs/pr_working_spinner_test_results_2026-12-18.txt` 기록 및 최종 성능/리그레션 자가 점검
