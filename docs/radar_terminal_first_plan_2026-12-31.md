# Terminal-First Radar 구현 계획서 (추천안 1)

- **작성일**: 2026-12-31
- **목표**:
  1. Radar 우측 패널을 **Terminal-First(`Live = 즉시 터미널`, `Standby = Glance`)** 정책으로 전환해, 살아있는 세션이 있는 워크트리는 **Radar 진입 · 1클릭 · `↑↓`/`jk` 이동**만으로 즉시 우측 실시간 터미널을 표시합니다.
  2. 실행 중인 세션이 없는 Standby 워크트리 선택 시에는 빈 `TerminalEmptyState` 대신 정보가 풍부한 `RadarGlanceStage`(Git 변경량·Flow 단계·`[AI 시작]`/`[AI + Shell 분할]` CTA)를 자동 표시해 두 화면의 역할 중복을 해소합니다.
  3. **터미널 강제 닫힘(Glance 튕김) 원천 차단**:
     - AI 턴 완료(`'완료'` 배지) 시 절대 터미널이 닫히지 않도록 기존 `v0.9.6` 가드를 유지합니다.
     - 프로세스가 실제 종료(`state === "finished"`)된 경우 형제 Live 탭이 없어도 Glance로 튕기지 않고 **종료 직전 XTerm 출력 화면을 그대로 유지 + 상단에 얇은 `<FinishedSessionBanner />`**(exit code · `[다시 시작]` · `[PowerShell]` · `[브리핑]`)를 표시합니다.
     - 워크트리/PR 자동 리뷰가 삭제(`teardown`/`removed`)될 때는 다른 살아있는 워크트리가 있으면 그쪽 터미널로 부드럽게 전환하고, 살아있는 세션이 하나도 없을 때만 Fleet Overview Glance를 표시합니다.
  4. **Opt-in Glance (`radarGlancePinned`)**: 사용자가 `[← Glance]`, `Ctrl+\``, `Ctrl+\`, `Alt+Esc`, 터미널 밖 `Esc`로 **직접** 접었을 때만 일시적으로 Glance를 유지하고, 다른 Live 워크트리를 클릭하거나 `[터미널 열기]`/`Enter`/`Ctrl+\``/`Ctrl+Arrow`를 누르면 즉시 터미널로 복귀합니다.
  5. **성능 & 가드레일 100% 준수**: 전 파일 **900줄 이하**, Zero-Blur, O(1) 단건 구독, 기존 단일 Primary XTerm WebGL 재사용 + 30초 `drawerGraceKeepAlive` 유지, Flow `F-INV-10`(더블클릭/`Enter`/`<FlowStageChip hideSpinner />` Flow 진입) 100% 보존.

---

## 1. 변경 대상 & 단계

1. **UI 스토어 원자 프리미티브 (`uiStoreTypes.ts`, `uiStoreHelpers.ts`, `useUiStore.ts`)**:
   - 메모리 전용 `radarGlancePinned: boolean`(기본 `false`) 추가 및 `BoardFocusSnapshot` 왕복 보존.
   - `SelectCardAndAttachPatch`에 `closeDrawer?: boolean` 추가(단일 원자 패치로 Standby Glance 전환).
   - `closeTerminalDrawer(opts?: { pinRadarGlance?: boolean })`: Radar 수동 닫기에서만 `radarGlancePinned: true`, Zen All Clear/Teardown 등은 `false` 유지.
2. **순수 정책 모듈 신설 (`src/utils/radarTerminalPolicy.ts` + 테스트)**:
   - `resolveRadarCardLiveAddress`, `buildRadarSelectionPatch`, `pickInitialRadarCard`, `resolveRadarEntrySyncPatch`, `findFallbackLiveRadarTarget`, `applyAttachedDetachOutcome`.
3. **종료/삭제 detach & Teardown 폴백 (`worktreeLaunchGuard.ts`, `useHerdrSync.ts`, `teardownUiCleanup.ts`)**:
   - Radar 모드에서 명시적 `finished`(형제 없음) 시 `{ action: "keep_finished" }` 반환.
   - Radar 모드에서 워크트리/자동리뷰 삭제 또는 만료 제거 시 다른 Live 워크트리로 자동 폴백(0-Live 시에만 unpinned Glance).
4. **Radar 진입·클릭·키보드 탐색 (`RadarBoardView.tsx`, `RadarWorktreeRow.tsx`, `RadarProjectNest.tsx`, `ExternalShellTray.tsx`, `WorktreeContextMenu.tsx`, `shortcutActions.ts`, `useGlobalShortcuts.ts`, `escapeCascade.ts`)**:
   - Live 1클릭 즉시 터미널, Standby 1클릭 즉시 Glance, `↑↓`/`jk` `!radarGlancePinned` 동기화, 수동 닫기만 `pinRadarGlance: true`.
5. **종료 세션 화면 유지 UI (`useDrawerWorkspaceSlots.ts`, `FinishedSessionBanner.tsx`, `AttachedTerminalDrawer.tsx`, `TerminalDrawerHeader.tsx`, `useXtermSession.ts`)**:
   - O(1) 단건 `s.terminals[attachedAddress]` 구독으로 `isAttachedFinished`/`attachedExitCode` 파생, 종료 상태에서도 `selectedWorktreeInfo` 및 헤더 메타 유지.
   - Zero-Blur `React.memo` `<FinishedSessionBanner />` 신설.
   - `useXtermSession.ts`에서 `finished` 세션에 대한 `hiddenGrace` 복귀/재접속 차단.
6. **회귀 테스트 · 문서 · APP_MAP · 가드레일 동기화**:
   - `radarTerminalPolicy.test.ts`, `worktreeLaunchGuard.test.ts`, `useUiStore.test.ts`.
   - `docs/app_map/{frontend_core,frontend_views}.md`, `docs/UI_SCENARIOS.md` (`S2-5`, `S2-7`, `S4-1`, `S4-2`), `docs/INTERACTION_AND_SHORTCUT_SPEC.md`, `docs/TEST_COVERAGE_MATRIX.md`, `important/{flow_guardrails,performance_guidelines}.md`.

---

## 2. 검증 게이트 (ALL PASS)

- `npm run test`
- `npm run check:perf`
- `npm run check:map`
- `npm run check:flow`
- `npm run check:review`
- `npm run build`
