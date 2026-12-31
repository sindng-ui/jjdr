# Flow 스마트 자동 오픈 · Zen Flow 전용 확인 · Radar 좁은 폭 카드 이름 보호 구현 계획 (2026-12-31)

## 1. 배경 및 해결 목표
1. **Flow 워크트리 생성 시 타 작업 덮어쓰기 방지**: 연속으로 Flow 워크트리 1, 2를 생성하고 1번 계획을 작성하는 도중 2번 생성이 완료되면 2번이 1번 화면을 강제 덮어쓰는 문제를 차단하고, 방해 없이 `[Flow 열기]` 액션 토스트로 안내.
2. **Zen에서 Flow는 도장(Pebble Slip) 없이 Flow 모드만 오픈 & 이중 확인 제거**: Flow 워크트리는 어떤 상황에서도 `ZenHeroCard`(확인 도장 카드)가 뜨지 않고 실제 확인 필요 시 Flow 모드만 직접 열리며, Flow 내 모든 진행·리뷰·정리·Autopilot 조치에서 해당 워크트리 AI 세션을 일괄 ack해 이중 확인을 원천 제거.
3. **Radar 좁은 좌측 패인에서 중앙 LiveDigest 최우선 수축 & 카드 이름 끝까지 유지**: 좌측 패인을 좁힐 때 중앙 희미한 진행 텍스트(`LiveDigestLine`)가 카드 이름보다 100% 먼저 수축하고, 좁은 폭에서 보조 메타를 순차 양보해 최소 폭(`280px`)까지 워크트리 카드 이름을 끝까지 보존.

## 2. 구현 내용
- **Toast 액션 버튼 (`uiStoreTypes.ts`, `useUiStore.ts`, `App.tsx`)**: `ToastAction` 선택 지원 추가(기존 호출처 100% 하위 호환, Zero-Blur).
- **이슈 1 (`flowCreateAutoOpen.ts`, `CreateWorktreeModal.tsx`)**: 생성 시점 컨텍스트 스냅샷 + 10종 비침투 가드(`docTerminalSplitMode`, 블로킹 모달, 컴패니언, Reviews/타 뷰 이동, Zen 탭/Quick 카드, Radar 카드 전환, 터미널 제출, 일반 텍스트 입력) + 보류 시 `[Flow 열기]` 토스트(7초) + `zenHiringState` 정밀 매칭 정리.
- **이슈 2 (`zenFlowRouting.ts`, `FlowPermissionBanner.tsx`, `flowLiveness.ts`, `flowWorkspace.ts`, `docSplitWorkspace.ts`, `ZenModeView.tsx`, `FlowLeftPaneShell.tsx`, `useFlowPaneActions.ts`, `FlowPrReviewPanel.tsx`, `ReviewerPickerModal.tsx`, `FlowCleanupWorkspace.tsx`, `FlowPromoteModal.tsx`, `useFlowAutopilot.ts`)**:
  - `partitionZenInboxSessions`로 Zen 도장 풀에서 Flow 원천 분리.
  - `shouldFlowSessionAutoOpenInZen`으로 권한 승인 포함 확인 필요 Flow만 `Alt+W` 직행, `autopilot(running)`·6초 디스패치 유예·`plan(pending)`·`code_review(waiting_review)`·`cleanup(done)` 억제.
  - `<FlowPermissionBanner />` O(1) 슬림 권한 승인 스트립(평소 0-DOM).
  - `closeDocTerminalSplitMode`/`handleDocSplitEscape`에서 `cleanupFlowWorkspaceOnDocSplitExit(..., { suppressOtherPendingFlows: true })` 선행 호출로 `Esc` 루프·연쇄 팝업 차단.
  - Flow 전 조치 경로(`close_flow_only` 직전 포함)에서 `acknowledgeWorktreeFlowSessions` + `markFlowDispatched` 호출.
- **이슈 3 (`RadarBoardView.tsx`, `RadarProjectNest.tsx`, `RadarWorktreeRow.tsx`, `RadarRowRightSlot.tsx`, `RadarCreatingWorktreeRow.tsx`, `FlowStageChip.tsx`)**:
  - `@container/radar-nav` + `@container/wt-row` 순수 CSS 컨테이너 쿼리(JS 리스너 0개, 60fps).
  - 워크트리 이름 `flex-[0_1_auto] min-w-0 truncate`, 중앙 `LiveDigest` `flex-[1_1_0%] min-w-0 max-w-[200px] overflow-hidden` + `< 290px` 숨김.
  - 좁은 폭에서 패딩/인덴트, 유휴 `⋯`, `#PR` 서브라벨, `FlowStageChip` 3px 마이크로바, `agentLabel · elapsed` 순차 양보(`승인`/`확인`/`완료` CTA는 항상 유지).

## 3. 검증 계획
- `npm run check:flow`
- `npm run check:perf`
- `npm run check:map`
- `npm run test`
- `npm run build`
