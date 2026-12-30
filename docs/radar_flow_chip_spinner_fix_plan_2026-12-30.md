# Radar Flow 상태 칩 중복 스피너 제거 구현 계획 (2026-12-30)

## 1. 문제 진단
- `src/components/board/RadarWorktreeRow.tsx`에서 AI 실행 중(`isRunning`)일 때 카드 본문에 이미 `.jjdr-run-spinner`가 렌더링됩니다.
- 동시에 바로 옆의 `FlowStageChip` (`src/components/flow/FlowStageChip.tsx`)도 `effectiveAiRunning`일 때 `.jjdr-run-spinner.jjdr-run-spinner-xs`를 함께 회전시켜 Radar 카드 1줄 안에 스피너 2개가 중복 회전하는 시각 피로가 발생합니다.
- 반면 Zen(`ZenChillClassicWorking`, `ZenRunningMissionCard`, `ZenDispatchFormalRow`, `ZenDispatchPlanetNode`), `FlowGlanceStrip`, `FlowHeaderPill`은 자체 회전 스피너가 없으므로 기존 스피너 표시를 유지해야 합니다.

## 2. 구현 변경
1. **`src/components/flow/FlowStageChip.tsx`**:
   - `FlowStageChipProps`에 `hideSpinner?: boolean` (기본값 `false`) 추가.
   - 아이콘 렌더링 조건을 `effectiveAiRunning && !hideSpinner`로 변경하여 `hideSpinner` 활성 시 회전 스피너 대신 `<Compass />` 아이콘을 유지.
   - `selectWorktreeAiLivenessMask` O(1) 구독 및 `resolveFlowChipSummary(flow, { isAiRunning: effectiveAiRunning, hasLiveAiSession, omitPrPrefix })`는 그대로 유지하여 실행 톤(`--run-*`), 라벨(`"계획 중"`/`"구현 중"` 등), 툴팁 및 `F-INV-09` 보호를 100% 유지.
2. **`src/components/board/RadarWorktreeRow.tsx`**:
   - `<FlowStageChip ... hideSpinner />` 전달 (889줄 → 890줄, 900줄 상한 준수).
   - Zen 사용처는 수정하지 않아 기본 스피너 동작 100% 유지.
3. **`src/utils/__tests__/flowHardening.test.ts`**:
   - `FlowStageChip`의 `hideSpinner` 분기 및 `isAiRunning: effectiveAiRunning` 유지, `RadarWorktreeRow`의 `hideSpinner` 전달, Zen 호출처(`ZenChillClassicWorking`, `ZenRunningMissionCard`)의 스피너 유지 정적 계약 검증 추가.
4. **4축 문서 & 가드레일 동기화**:
   - `docs/app_map/flow.md`, `docs/app_map/frontend_views.md`
   - `docs/UI_SCENARIOS.md` (`S2-5`), `docs/TEST_COVERAGE_MATRIX.md`
   - `docs/FLOW_DEVELOPMENT_MODE_SPEC.md`, `important/flow_guardrails.md`

## 3. 검증 계획
- `npm run check:flow`
- `npm run check:perf`
- `npm run check:map`
- `npm run test`
- `npm run build`
- `final-check` 스킬 절차에 따른 4축(Re-render · Memory · CPU · Regression) 정밀 감사
