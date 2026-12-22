# Default 테마 `Time to chill` Quiet Lounge 리디자인 구현 계획서 (2026-12-15)

## 1. 배경 및 목표
- Default(`scene === "none"`) `Time to chill` 화면의 4중 중첩 박스·알약 피로감, 상단바/좌측 레일과 중복되는 카운터 및 `Dispatch` 프로젝트 칩 노이즈, `요청한 리뷰` + `Working` 동시 표시 시 3열 카드 파편화를 해소한다.
- 평화로운 대기 상태(요청한 리뷰 1건)와 `요청한 리뷰` + `Working` 동시 표시 상태 모두 한눈에 차분하게 들어오는 **Quiet Lounge 노-박스 단일 세로 축** 브리핑으로 재구성한다.
- Scenic 모드(`ZenScenicEmptyHud`), `ZenChillWorkingBoard`, `ZenRunningMissionCard`, `ZenModeView`는 무회귀로 보존한다.

## 2. 확정 설계 원칙
1. **노-박스 오픈 캔버스**: 외곽 모달 카드(`--card-bg` + 그림자), 헤더 중복 카운터(`0 Working`, `0 Cleared · Recap`) 제거. 적응형 폭(`max-w-md` / `max-w-[580px]` / `max-w-[700px]`) 적용.
2. **우선순위 순서**: `요청한 리뷰`를 최상단(1순위), `Working`을 하단(2순위)에 배치해 리뷰 현황이 항상 첫 시선에 고정되도록 구성.
3. **리뷰 진입 일원화**: `요청한 리뷰` 섹션 헤더 우측에 `+ 요청`과 `Reviews →`(받은 리뷰 진행/대기 시 은은한 카운트 포함)를 함께 배치.
4. **하단 액션 간소화**: `Dispatch: jjdr / happytext / ...` 프로젝트 칩 줄과 하단 `Reviews` 버튼을 삭제하고, 중앙 정렬 2버튼(`[Dispatch Ctrl+Shift+D]`, `[Radar]`)만 유지.
5. **통일된 헤어라인 리스트 문법**: `요청한 리뷰`와 `Working` 모두 `--card-idle-bg` + `1px solid var(--divider)` 헤어라인 리스트로 통일. 평화로운 `대기`는 테두리 없는 차분한 텍스트, `수정요청`만 선택적 하이라이트.
6. **Zero-Blur & 7개 테마 호환 & BG 절전**: CSS `radial-gradient` 오라와 GPU `transform`/`opacity` 전용 애니메이션(`.zen-chill-breath`, `.zen-chill-orbit-slow`)만 사용하며 `:root[data-jjdr-idle="true"]` 및 `prefers-reduced-motion`에서 정지.

## 3. 변경 파일 목록
- `src/utils/zenChillOverview.ts`, `src/utils/zenChillOverview.test.ts`: `buildChillQuietSubtitle` 순수 헬퍼 및 단위 테스트
- `src/styles/zenMode.css`: `.zen-chill-breath`, `.zen-chill-orbit-slow`, `.zen-chill-row` + idle/reduced-motion 정지 규칙
- `src/components/zen/ZenOutgoingPrPopover.tsx` (신규): Scenic/Default 공용 Outgoing PR 상세·액션 팝오버
- `src/components/zen/ZenChillOutgoingStrip.tsx`: Scenic 전용 스트립 유지 + 팝오버를 `ZenOutgoingPrPopover`로 위임
- `src/components/zen/ZenChillClassicReviews.tsx` (신규): Default 전용 `요청한 리뷰` 헤어라인 리스트
- `src/components/zen/ZenChillClassicWorking.tsx` (신규): Default 전용 `Working` 단일 축 헤어라인 리스트 + `ZenChillClassicWorkingRow`
- `src/components/zen/ZenEmptyBriefing.tsx`: Default(`!scenicMode`) 분기를 Quiet Lounge 오픈 캔버스로 재구성
- `docs/app_map/frontend_zen.md`, `docs/UI_SCENARIOS.md` (`S5-4`): 3축 동기화

## 4. 검증 계획
1. `npm run test`
2. `npm run check:perf`
3. `npm run check:map`
4. `npm run build`
