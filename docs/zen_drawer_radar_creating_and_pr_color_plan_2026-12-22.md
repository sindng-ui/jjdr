# 구현 계획서: Zen Dispatch 터미널 유지 · Radar Worktree 생성 중 UI · PR 코멘트 색상 통일 (2026-12-22)

## 1. 목표
1. **Zen → Dispatch (`우주` / `리스트`) 터미널 열림 유지**: 직전 화면에서 열려 있던 터미널 드로어를 `openZenDispatch`가 강제로 닫지 않고, Dispatch 내 열림 상태(`drawerOpen`)를 `localStorage`(`jjdr.zen_dispatch_cosmos.v1`) 및 세션 내 마지막 선택 카드(`lastDispatchCardKey`)로 기억해 재진입 및 `리스트 ↔ 우주` 전환 시에도 끊김 없이 유지.
2. **Radar Worktree 생성 중 Optimistic 카드 (+ 실시간 3단계 진행 · 실패 시 깔끔한 제거)**:
   - 전용 경량 스토어(`pendingWorktreeCreateStore.ts`) + 참조 카운트 `jjdr:worktree-create-progress` 리스너 + Rust 3단계(`git_worktree` → `bootstrap` → `launching_ai`) 진행 이벤트 + 전용 1줄 컴포넌트(`RadarCreatingWorktreeRow.tsx`)로 생성 클릭 0ms에 즉시 카드 표시.
   - `CreateWorktreeModal`, `GlobalQuickDispatchPopover`(0ms 즉시 닫힘), `CompanionQuickDispatchBar` 3곳 모두 연동, 접힌 프로젝트 자동 펼침 및 헤더 `생성 N` 스피너 배지 제공, 실패 시 1.8초 빨간 `생성 실패` 표시(+ 즉시 `×` 닫기) 후 250ms 축소 퇴장 애니메이션으로 깔끔하게 제거.
3. **PR `'코멘트'` 상태 색상 통일 (`warn` 노랑 → `ready` 초록)**:
   - Reviews(`formatAssignmentChip` / `summarizeOutgoingPrStatus`)와 동일하게 `commented` 상태를 `ready`(`--ready-fg`/`--ready-soft`/`--ready-border`) 초록색으로 통일: Radar 워크트리 카드, 터미널 드로어 헤더, `WorktreePrBadgePopover`, 그리고 Zen Dispatch(`우주` / `리스트` / 범례 / SVG 신호점 / 프로젝트 탭 도트)까지 전면 일치.

## 2. 변경 파일 요약
- **신규**: `src/store/pendingWorktreeCreateStore.ts`, `src/store/pendingWorktreeCreateStore.test.ts`, `src/components/board/RadarCreatingWorktreeRow.tsx`
- **수정**: `src-tauri/src/commands/worktrees.rs`, `src/services/tauriBridge.ts`, `src/store/useUiStore.ts`, `src/utils/zenDispatchCosmosLayout.ts`, `src/hooks/useZenDispatchDrawerSync.ts`, `src/components/zen/ZenDispatchView.tsx`, `src/components/board/RadarProjectNest.tsx`, `src/components/modals/CreateWorktreeModal.tsx`, `src/components/layout/GlobalQuickDispatchPopover.tsx`, `src/components/rail/CompanionQuickDispatchBar.tsx`, `src/utils/worktreeReviewStatus.ts`, `src/components/board/RadarWorktreeRow.tsx`, `src/components/terminal/TerminalDrawerHeader.tsx`, `src/components/board/WorktreePrBadgePopover.tsx`, `src/components/zen/{ZenDispatchPlanetNode,ZenDispatchCosmosStage,ZenDispatchCosmosSvgLayer,ZenDispatchFormalHeader}.tsx`
- **테스트 & 문서**: `worktreeReviewStatus.test.ts`, `useUiStore.test.ts`, `zenDispatchCosmos.test.ts`, `pendingWorktreeCreateStore.test.ts`, `docs/app_map/{backend_core,frontend_core,frontend_views,frontend_zen}.md`, `docs/{UI_SCENARIOS,STATE_AND_PERSISTENCE_SCHEMA,FAILURE_MODES_AND_RECOVERY,TEST_COVERAGE_MATRIX}.md`, `npm run docs:archive` (7일 경과 2026-12-15 플랜 2건 이관)

## 3. 검증 기준
- `npm run test` PASS
- `npm run check:perf` PASS (900줄 상한, Zero-Blur, 구독 격리)
- `npm run check:map` PASS
- `npm run build` PASS
- `cargo test --manifest-path src-tauri/Cargo.toml` PASS
