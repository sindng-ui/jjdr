# Zen Flow 카드 1-Line 고정 · 진행 상태 고정 정렬 & 좌측 단일 점 개편 계획

> **작성일**: 2026-12-30  
> **대상 영역**: Zen Time to Chill — Default Quiet Lounge (`ZenChillClassicFlowRow`) 및 Scenic Backdrop (`ZenScenicFlowCard`)  
> **연관 시나리오**: `docs/UI_SCENARIOS.md` `S5-4` · `docs/FLOW_DEVELOPMENT_MODE_SPEC.md` `F-INV-10`

---

## 1. 배경 및 해결 과제
1. **단계 진행 상태(텍스트 + 점 여러 개) 가변 위치 문제**: 기존 Zen Flow 카드에서 단계 배지와 `FlowPipelineMiniDots`가 가변 길이 `worktreeName + goalPreview` 바로 뒤에 배치되어 카드마다 X좌표가 흔들려 세로 스캔이 어려웠음.
2. **제일 왼쪽 점 두 개(`● ●`) 중복 문제**: `Flow` 상태 인디케이터 옆에 소속 프로젝트 컬러 점(`item.projectColor`)이 나란히 붙어 단일 프로젝트에서는 무의미한 노이즈, 멀티 프로젝트에서는 상태 색과 혼동 발생.
3. **2-Line 카드 비대화 문제**: Classic 실행 중 행과 Scenic 카드가 2줄로 확장되어 행 높이가 뚱뚱해 보임.

---

## 2. 구현 내용

### 2-1. `src/components/zen/FlowPipelineMiniDots.tsx`
- `formatFlowPipelineDotsTooltip(dots)` 순수 헬퍼 export 추가 (고정 진행 레일 컨테이너 호버 툴팁 공유).
- `compact?: boolean` 및 `resolveDotDensityClasses(count, compact)`로 6단계 / 7~8단계 / 9~10단계 / 11+단계 도트 크기·간격을 자동 미세 조절해 커스텀 파이프라인이 섞여도 고정폭 슬롯(`w-[50px]` / `w-[40px]`) 안에서 X좌표 흔들림을 원천 차단.

### 2-2. `src/components/zen/ZenChillClassicFlowRow.tsx`
- 좌측 중복 `item.projectColor` 점 완전 제거 → 단일 상태 인디케이터(`w-3`)만 유지 (`ZenChillClassicReviewRow`와 좌측 축 일치).
- 기존 Line 2 블록(`pl-[20px]`) 완전 삭제 → **전 상태 엄격 1-Line(`px-4 py-2`) 고정**.
- 실행 중(`running`)일 때 `worktreeName` 옆의 남는 공간에 `<ZenSessionLiveDigest />`를 인라인 표시(280ms 실시간 갱신 · 부모 리렌더 0회) + 하단 `2px` GPU `scaleX` 진행선(`overflow-hidden isolate` 라운드 클리핑) 유지.
- 우측 끝 고정 레일:
  - `data-flow-stage-col="true"` (`w-[154px] pl-2.5`, 좌측 `1px solid var(--divider)` 미세 헤어라인): `w-[50px]` 도트 슬롯 + `flex-1` 단계 배지(`shortLabel`, 실행 중 `.jjdr-run-spinner-xs`) + 전체 파이프라인 요약 툴팁.
  - 고정 경과시간 슬롯 (`w-[40px]`, 빈 값이어도 항상 렌더해 전 행 정렬 고정).
- 배지와 중복되는 `actionHint`(`목표 입력`, `이어서 진행`, `다음 단계`) UI 생략(필수 `머지됨 · 정리`, `리뷰어 지정`만 노출), `ExternalLink`는 호버/포커스 전용(`hidden group-hover:inline-flex`), 정적 스타일 상수 모듈 호이스팅.

### 2-3. `src/components/zen/ZenScenicFlowCard.tsx`
- 좌측 중복 `item.projectColor` 점 완전 제거 → 단일 상태 인디케이터만 유지.
- 카드 루트 `@container relative overflow-hidden isolate`로 **전 상태 엄격 1-Line 고정**.
- 우측 끝 고정 레일(`data-flow-stage-col="true"`): `hidden @[280px]:flex w-[40px]` 콤팩트 도트(**실행 중 포함 상시 노출**) + `w-[68px]` 단계 배지 + `w-[30px]` 고정 경과시간 슬롯.
- 실행 중 인라인 `<ZenSessionLiveDigest />` + 하단 `2px` GPU `scaleX` 진행선, 콤팩트 클릭형 리뷰어 칩 → 기존 Viewport-Safe Portal `ZenOutgoingPrPopover` 유지.

### 2-4. `src/components/zen/ZenEmptyBriefing.tsx`
- `hasFlowsSection`일 때 Quiet Lounge 컨테이너 폭을 `max-w-[700px]` → `max-w-[760px]`로 소폭 확장해 1-Line 고정 레일과 제목·리뷰어 영역의 균형 확보.

### 2-5. 회귀 테스트 & 문서 4축 동기화
- `src/utils/__tests__/flowHardening.test.ts`: `F-INV-10` Zen Flow 1-Line 고정 레일·단일 좌측 점·`formatFlowPipelineDotsTooltip` 회귀 계약 추가.
- `docs/app_map/frontend_zen.md`, `docs/FLOW_DEVELOPMENT_MODE_SPEC.md`, `important/flow_guardrails.md`, `docs/UI_SCENARIOS.md`(`S5-4`) 동기화.

---

## 3. 검증 게이트
- `npm run check:flow`
- `npm run check:perf`
- `npm run check:map`
- `npm run test`
- `npm run build`
- 수정 파일 줄 수(<= 900줄), Zero-Blur, `React.memo`/정적 스타일 호이스팅 성능 점검 및 결과 `docs/zen_flow_card_fixed_progress_test_results_2026-12-30.txt` 기록.
