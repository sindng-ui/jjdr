# Time to Chill Working Card · ZenHeroCard · RadarGlanceStage PR 번호 로직 Radar 통일 계획 (2026-12-24)

## 1. 배경 및 원인
- **Radar (`RadarWorktreeRow`)**: `selectWorktreeMatchedOpenPr` (`myOpenPrByProjectBranch`) + `resolveWorktreePrBadge` (수동 `cardMeta.pr_number` > `pr_badge_hidden` 숨김 > `myOpenPrByProjectBranch`, ROOT/자동리뷰 제외) + `selectWorktreeAuthoredReview` (프로젝트/레포 격리)로 GitHub 기준 정확한 PR 번호를 표시.
- **기존 Time to Chill Working Card (`zenChillOverview.ts`, `ZenChillClassicWorking.tsx`, `ZenRunningMissionCard.tsx`) / `ZenHeroCard.tsx` / `RadarGlanceStage.tsx`**: `myOpenPrs`/`myOpenPrByProjectBranch`를 참조하지 않고 `resolveEffectiveMission` / `autoMissionByWorktree` (터미널 출력·프롬프트·브랜치명 정규식)에서 추출한 번호를 사용하거나 컴포넌트 레벨에서 `?? mission.prNumber`로 재폴백해 Radar와 다른 PR 번호가 노출되는 불일치 발생.

## 2. 구현 내용
1. **공용 Radar PR 해석 단일 진실화**:
   - `src/utils/worktreePrBadge.ts`: `getCanonicalWorktreeBranch`, `shouldShowWorktreePrPrefix` 추가 및 `resolveWorktreePrBadge`와 공유.
   - `src/utils/worktreeReviewStatus.ts`: `selectCanonicalWorktreeAuthoredReview` (`pr_badge_hidden` 및 `exactPrNumber` 덮어쓰기 방어 포함) 및 `resolveCanonicalWorktreePr` 추가.
2. **Time to Chill Working Card 정합성 통일 + 클릭 팝오버/리뷰 색상 연동**:
   - `src/utils/zenChillOverview.ts`: `ClassifyChillWorkingInput`에 `myOpenPrs`, `myOpenPrByProjectBranch`, `projects`, `teamEnabled`, `trackOutgoingPrs` 지원 추가, `resolveCanonicalWorktreePr` 적용, `mission.prNumber` 폴백 제거, `chillWorkingItemCache` 키에 `prNumber`/`prUrl`/`category` 추가.
   - `src/components/zen/ZenEmptyBriefing.tsx`: `teamEnabled` 가드 하에 `myOpenPrs`/`myOpenPrByProjectBranch`/`trackOutgoingPrs`/`projects`를 구독·전달(팀 OFF 시 0-cost).
   - `src/components/zen/ZenChillClassicWorking.tsx` & `src/components/zen/ZenRunningMissionCard.tsx`: `mission.prNumber`/`mission.prUrl` 폴백 제거, `shouldShowWorktreePrPrefix` 적용, `#PR` 클릭 시 전역 `WorktreePrBadgePopover` 오픈 + `getWorktreeReviewTonePalette` 리뷰 상태 색상 동기화, `MissionBadges`에 `hidePr` 전달.
   - `src/components/shared/MissionBadges.tsx`: 선택 prop `hidePr?: boolean` 추가.
3. **Zen Inbox 결재 카드 & Radar Glance 동시 통일**:
   - `src/utils/zenHeroBriefing.ts` & `src/components/zen/ZenHeroCard.tsx`: `resolvedPr` 도입, `autoMissionByWorktree`/`resolveEffectiveMission` 제거, `selectWorktreeMatchedOpenPr` + `selectCanonicalWorktreeAuthoredReview` 적용.
   - `src/components/board/RadarGlanceStage.tsx`: `autoMission` + `findAuthoredReviewForCard` 제거, `selectWorktreeMatchedOpenPr` + `selectCanonicalWorktreeAuthoredReview` 적용.

## 3. 성능 · 900줄 상한 · 검증
- 신규 회귀 테스트는 `src/utils/zenChillWorkingPr.test.ts`로 분리해 `zenChillOverview.test.ts`(820줄)가 900줄을 넘지 않도록 유지.
- `npm run test`, `npm run check:perf`, `npm run check:map`, `npm run check:review`, `npm run build` 전체 게이트 PASS 확인.
