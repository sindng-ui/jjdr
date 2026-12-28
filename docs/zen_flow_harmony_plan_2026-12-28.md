# Flow × Zen 조화 구현 계획서 (2026-12-28)

> **목표**: Flow Worktree가 생성 시점부터 삭제·종료될 때까지 Zen 모드에서 상시 표시되도록 하고, AI 작업 진행선과 PR 리뷰 상태를 **중복 0%**로 통합하며, Zen **Default(Quiet Lounge)** 와 **Scenic(Backdrop 선택 — Compact / Ambient)** 각 테마에 네이티브하게 적용합니다. 또한 Zen 내 모든 Flow 진입점(`Time to chill`, `Ctrl+N`, `Dispatch`, 리뷰 팝오버)에서 **항상 `Alt+W` Flow Workspace로 열리도록** 일원화합니다.

## 1. 확정 범위 (유저 승인 반영)
- **흐름 소유권 일원화 (1 Worktree/PR = 1 Row)**:
  - 모든 활성 Flow Worktree는 `Flows` 한 자리에 고정 표시(생성 → 계획 → 구현 → 자체리뷰 → PR → 코드리뷰 → 정리 → 삭제/종료).
  - Flow에 연결된 Outgoing PR 리뷰(`@리뷰어` 칩 + `ZenOutgoingPrPopover`)와 AI 작업 진행선(`LiveDigestLine` + 2px GPU `scaleX`)을 Flow 행/카드 내부에 통합.
  - `요청한 리뷰`와 `Working`에서는 Flow가 소유한 PR/워크트리를 자동 제외해 중복 0% 달성(비-Flow 항목만 남김; Flow 종료·Worktree 유지 시 즉시 복귀).
- **테마별 네이티브 UI**:
  - **Default Quiet Lounge**: `Flows` → 비-Flow `요청한 리뷰`(`· 외 Flow N건` 미세 표시) → 비-Flow `Working` 단일 축 헤어라인 스택, 2단 Whisper 그룹(`액션 필요` / `진행 · 대기`), 비작업 1줄 슬림 행, 작업 중 2줄 Live Digest + 2px `scaleX` 진행선, 유휴 행 1분 틱 격리.
  - **Scenic Backdrop**: 중앙 수평선 55%(Compact)/85%(Ambient)+ 보존. 상단 `ZenChillOutgoingStrip`은 비-Flow PR 전용, 하단 12-col 통합 글래스 덱(`ZenChillWorkingBoard` + `ZenScenicFlowCard`)에 `Flows` 1순위 레인 배치, Viewport-Safe Portal `ZenOutgoingPrPopover`(`anchorRect`)로 스크롤 클리핑 0%, Ambient 1줄 `🧭 Flows N` 칩 + 확장 트레이.
- **항상 `Alt+W` Flow 오픈 & 기존 `Ctrl+N` 유지**:
  - `ZenChillClassicFlowRow` / `ZenScenicFlowCard` 클릭, `ZenOutgoingPrPopover`의 `Flow 열기`·스피너 클릭, `useZenInboxShortcuts` `Ctrl+N` 순환, `ZenModeView` Hero Card `Ctrl+N` 스킵 복귀(`clearZenAutoOpened`), `useZenDispatchDrawerSync` Dispatch 클릭/`Enter` 시 Flow 워크트리는 무조건 `openFlowWorkspace`(`Alt+W`)로 오픈.
- **제안 C 수용**: Zen Dispatch 포멀 리스트(`ZenDispatchFormalRow`) 및 우주 행성(`ZenDispatchPlanetNode`)에 `<FlowStageChip />` 표시.
- **제안 A / B 기각**: Zen `[+ Flow]` 생성 버튼 및 `ZenModeTopBar` Flow 드롭다운 미도입.

## 2. 핵심 모듈
- 신규: `src/utils/zenChillFlows.ts`, `src/utils/zenChillFlows.test.ts`, `src/hooks/useZenChillFlows.ts`, `src/components/zen/FlowPipelineMiniDots.tsx`, `src/components/zen/ZenChillClassicFlows.tsx`, `src/components/zen/ZenChillClassicFlowRow.tsx`, `src/components/zen/ZenScenicFlowCard.tsx`
- 수정: `src/store/useFlowStore.ts`, `src/hooks/useZenInboxShortcuts.ts`, `src/hooks/useZenDispatchDrawerSync.ts`, `src/components/zen/ZenModeView.tsx`, `src/components/zen/ZenEmptyBriefing.tsx`, `src/components/zen/ZenChillClassicReviews.tsx`, `src/components/zen/ZenScenicEmptyHud.tsx`, `src/components/zen/ZenChillWorkingBoard.tsx`, `src/components/zen/ZenOutgoingPrPopover.tsx`, `src/components/zen/ZenDispatchFormalRow.tsx`, `src/components/zen/ZenDispatchPlanetNode.tsx`, `src/utils/zenChillOutgoing.ts`, `src/utils/zenChillOverview.ts`

## 3. 검증 게이트
- `npm run check:flow` · `npm run check:review` · `npm run check:perf` · `npm run check:map` · `npm run test` · `npm run build`
