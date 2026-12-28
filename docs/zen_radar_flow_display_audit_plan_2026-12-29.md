# Zen · Radar · Flow 표시 오류 전수 감사 및 수정 구현 계획 (2026-12-29)

> **목표**:
> 1. Zen Flow 카드에서 Worktree 이름이 가려지고 Goal만 표시되는 문제를 해결해 **Worktree 이름을 먼저 표시하고 남는 공간에 Goal 일부를 보조 표시**하도록 개편
> 2. Flow 구현(`build`) 진행 중임에도 Zen·Radar·Header·Glance에서 **`'구현 완료'`**로 오표시되는 4중 근본 원인을 Rust 상태 머신 + 프론트 동기화 + 칩 요약 전 계층에서 차단
> 3. Zen / Radar / Flow / Dispatch / Terminal Header 전수 감사에서 발견한 총 11개 표시·상태 불일치 버그 일괄 수정

---

## 1. 전수 감사 발견 항목 (11건)

1. **Zen Flow 카드 Worktree 이름 누락 (`zenChillFlows.ts`, `ZenChillClassicFlowRow.tsx`, `ZenScenicFlowCard.tsx`)**
   - `display_name` 미지정 시 `flow.goal`이 Worktree 브랜치/이름을 덮어씀 → `worktreeName`(`resolveWorktreeDisplay`) + `goalPreview`(단일 줄 축약, 중복 시 `null`)로 분리해 Worktree명 우선 + 남는 공간 Goal 일부 렌더.
2. **구현(`build`) 진행 중 `'구현 완료'` 오표시 (4중 원인)**
   - (2a) `src-tauri/src/flow/machine.rs`: `ActionGate`가 `allow_mark_waiting=false` 읽기 전용 체크에도 `AwaitingApproval` 전이, `ai_running=true` 복귀 시 stale `AwaitingApproval` 미복원 → `allow_mark_waiting` 강제 + `ai_running=true` 시 `Active` 자동 복귀(`completed_ms = None`).
   - (2b) `src/utils/flowSyncHelpers.ts` & `src/hooks/useFlowSync.ts`: `ActionGate`가 `needs_you → idle`(권한/질문 승인 직후)에도 완료 판정, 즉시 호출로 일시 깜빡임 오판, 실행 중 stale `ActionGate awaiting_approval` 미치유 → `needs_you → idle` 차단 + `isFlowPaneDispatchActive()` 가드 + 확인 유예 타이머(250ms / 1.2~2.5s) + `shouldSyncRunningFlowStage` 자동 치유.
   - (2c) `src/hooks/useFlowStageDocSync.ts`: `prevIsAiRunningRef`가 워크트리/단계 전환 시 리셋되지 않아 bogus `true → false` 에지 발동 + ActionGate에 불필요 체크 → `(worktreePath, viewingStage)` 스코핑 + ActionGate 제외.
   - (2d) `src/utils/flowMachine.ts`: `resolveFlowChipSummary`가 `rec.status === "awaiting_approval"`을 `opts.isAiRunning`보다 먼저 평가 → `opts.isAiRunning` 최우선 분기.
3. **머지된 `cleanup` 카드 빨간 `'결재 대기'` 오분류 (`zenChillFlows.ts`)**
   - `classifyFlowUrgency`가 `awaiting_approval`을 `flow.current_stage === "cleanup"`보다 먼저 평가해 `cleanup_ready`가 데드코드화 → `cleanup` 분기를 선행시켜 녹색 `✓ 머지됨 · 정리` 정상 표시.
4. **중단된 Flow(죽은 AI/빈 슬롯) 파란 `'구현 중'` 오표시 (`flowMachine.ts`, 전 Flow 칩/필/행/카드)**
   - `resolveFlowChipSummary`에 `hasLiveAiSession?: boolean` 및 `"warn"`(호박색) 톤 추가 → Stage 1~4 `active` + `hasLiveAiSession === false` 시 `"구현 중단"` + Zen 힌트 `"이어서 진행"`.
5. **인접 `#PR` 번호 중복 표기 (`flowMachine.ts`, `ZenChillClassicFlowRow`, `ZenScenicFlowCard`, `RadarWorktreeRow`, `TerminalDrawerHeader`, `ZenDispatch*`, `ZenHeroCard`)**
   - `omitPrPrefix?: boolean` 옵션 추가로 `#55` 옆 중복 `PR #55 · R2` → `코드리뷰 · R2` / `코드리뷰` / `리뷰 완료` / `PR 완료`.
6. **Zen Flow 행/카드 중복 상태 라벨 제거 (`zenChillFlows.ts`, `ZenScenicFlowCard.tsx`)**
   - `waiting_for_answer` / `doc_gate awaiting_approval` / 비머지 `cleanup`의 중복 `actionHint` 제거, `action_gate awaiting_approval`은 `"다음 단계"`, `interrupted`는 `"이어서 진행"`, Scenic 2줄 중복 억제.
7. **스테퍼·미니 도트 실행 중 빨간 `awaiting_approval` 잔존 + 영문 enum 툴팁 + stale `flow.branch` (`FlowStepperHeader.tsx`, `FlowGlanceStrip.tsx`, `FlowLeftPaneShell.tsx`, `zenChillFlows.ts`)**
   - `isCurrent && isAiRunning` 시 활성 스타일 마스킹, 한국어 상태 툴팁(`진행 중`/`결재 대기`/`완료`/`건너뜀`/`대기`), `FlowStepperHeader`에 라이브 `worktreeName` 우선 + 잔여 공간 Goal 일부 표시.
8. **멀티 탭·Shell 탭·복수 세션 생존 판별 사각지대 (`src/utils/flowLiveness.ts`)**
   - `FlowLeftPaneShell.tsx`의 O(1) `WeakMap` 인덱스 `selectWorktreeAiLivenessMask`를 `src/utils/flowLiveness.ts`로 추출해 `FlowStageChip`, `FlowHeaderPill`, `FlowGlanceStrip`, `FlowZenGateBanner`, `RadarWorktreeRow` 전 표면 공유(비-Flow 0-cost).
9. **`FlowZenGateBanner` 실행 중 `[리뷰 스킵 → PR]` 노출 및 빈 Goal `<span>` 렌더**
   - `isBuildGate`에 `&& !isAiRunning` 가드 + 클릭 핸들러 워크트리 전체 생존 확인 + 빈 Goal 조건부 렌더.
10. **`ZenScenicFlowCard` 작업 중 280ms `liveDigest` 고정 버그**
    - `ZenModeView`의 `selectStructuralBucket` 구조 하에서 원시 `running.liveDigest`가 갱신되지 않는 문제 → `<ZenSessionLiveDigest />` 리프 컴포넌트로 교체해 부모 리렌더 0회 + 280ms 실시간 갱신.
11. **팀 리뷰 OFF 시 오탐 `'리뷰어 지정'` & `useZenChillFlows` `is_detached` 누락**
    - `needs_reviewer`를 `teamEnabled && trackOutgoingPrs`로 가드, `useZenChillFlows` 구조 시그니처에 `wt.is_detached` 포함.

---

## 2. 검증 계획
- `npm run check:flow` (FE 11 스위트 + Rust `flow::` 전체)
- `npm run check:perf` (900줄 상한, Zero-Blur, O(1) WeakMap 구독, `.liveDigest !== undefined`)
- `npm run check:map` (`APP_MAP.md` 및 `docs/app_map/*.md` 무결성)
- `npm run test` (전체 Vitest 스위트)
- `npm run build` (`tsc && vite build`)
- `npm run docs:archive` (7일 경과 플랜 문서 `docs/history/` 자동 이관)
