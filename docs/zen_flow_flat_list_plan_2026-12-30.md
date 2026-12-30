# Zen 기본 테마 Flows 카드 단일 플랫 리스트 개편 계획

> **작성일**: 2026-12-30  
> **대상 영역**: Zen Time to Chill — Default Quiet Lounge (`ZenChillClassicFlows`, `ZenChillClassicFlowRow`)  
> **연관 시나리오 / 불변식**: `docs/UI_SCENARIOS.md` `S5-4` · `docs/FLOW_DEVELOPMENT_MODE_SPEC.md` `F-INV-10`

---

## 1. 배경 및 확정 요구사항
- Zen Flow 카드가 전 상태 1-Line 고정 · 좌측 단일 상태 점 · 우측 고정 진행 레일(도트 + 상태 칩 배지) 구조를 갖추면서, 각 행의 상태 칩만으로 현재 단계와 액션 필요 여부를 바로 파악할 수 있음.
- 따라서 Default Quiet Lounge `Flows` 카드 내부의 `'액션 필요'` / `'진행 · 대기'` 2단 Whisper 그룹 분할과 대기 행 톤 다운(`isQuietWaiting`)을 제거하고 단일 플랫 리스트로 통합.
- **확정 사항**:
  1. `ZenChillClassicFlows`: `'액션 필요'` / `'진행 · 대기'` 서브그룹 분할 완전 제거 → 단일 플랫 헤어라인 리스트.
  2. 외곽 섹션 헤더의 `· 액션 N` 문구 제거 (`Flows N` + 실행 중 있을 때만 `· [⟳] 작업 중 M`).
  3. 리스트 내부 정렬은 `buildZenChillFlowsModel`의 기존 `sortRank` 우선순위 정렬 유지.
  4. 기본 표시 상한 `CHILL_CLASSIC_FLOW_VISIBLE_LIMIT = 8` 유지 (7개 이상 접히지 않음).
  5. `ZenChillClassicFlowRow`: `isQuietWaiting` prop 및 `.zen-chill-row-waiting` 제거 → 모든 Flow 행 제목 `--text-primary` 일관 유지.
  6. 비-Flow `요청한 리뷰`(`ZenChillClassicReviews` / `ZenChillClassicReviewRow` / `zenMode.css`) 및 `zenChillFlows.ts` 엔진은 무수정 격리.

---

## 2. 수정 파일 목록
- `src/components/zen/ZenChillClassicFlows.tsx`
- `src/components/zen/ZenChillClassicFlowRow.tsx`
- `src/utils/__tests__/flowHardening.test.ts`
- `docs/app_map/frontend_zen.md`
- `docs/UI_SCENARIOS.md` (`S5-4`)
- `docs/FLOW_DEVELOPMENT_MODE_SPEC.md` (`F-INV-10`)
- `important/flow_guardrails.md` (`F-INV-10`)
- `docs/TEST_COVERAGE_MATRIX.md` (`S5-4`, `flowHardening.test.ts`)

---

## 3. 검증 게이트
- `npm run check:flow`
- `npm run check:perf`
- `npm run check:map`
- `npm run test`
- `npm run build`
- 수정 파일 줄 수(<= 900줄), Zero-Blur, `React.memo`, `<= 8`건 중간 배열 0-할당, 15초/1분 틱 격리 점검 후 결과를 `docs/zen_flow_flat_list_test_results_2026-12-30.txt`에 기록.
