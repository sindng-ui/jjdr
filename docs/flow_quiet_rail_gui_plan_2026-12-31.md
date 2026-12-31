# Flow Quiet Architectural Rail GUI/UX 개선 구현 계획서 (2026-12-31)

> **기준 시안**: [flow-ui-preview.html](file:///C:/Users/simja/.gemini/antigravity/brain/14bb276b-b996-4fa7-99a4-d5e17b0fa089/flow-ui-preview.html)  
> **범위**: Phase 1 (상단 연결형 레일 · 문서 결재 바 에디토리얼 통일 · 외부 Flow 카드 5종) + Phase 2 (Plan · Working · Build · Cleanup 카드 디테일 & 정보 밀도 정돈)

---

## 1. 목표 & 설계 원칙 (`Quiet Architectural Rail`)

화려한 효과나 무지개색 장식 없이, **"차분하고 우아하면서 뇌를 쓰지 않아도 현재 단계와 다음 흐름이 한눈에 파악되는 Flow GUI"**를 완성합니다.

- **단일 시각 언어 통일**: 연결된 세그먼트 레일 언어를 `FlowStepperHeader` → `FlowGlanceStrip` → Zen `FlowPipelineMiniDots` → Radar `FlowStageChip` → 터미널 `FlowHeaderPill`까지 스케일만 다르게 일관 적용합니다.
- **절대 불변 제약**:
  - **Zero-Blur 전면 준수** (`backdrop-filter`, `filter: blur()`, `drop-shadow` 0건).
  - **7-Theme 시맨틱 4톤 유지** (`--ready-fg` 완료 · `--run-fg` AI 진행 · `--action-fg` 내 확인/결재 · `--accent`/`--divider` 활성/미도달).
  - **`F-INV-10` 준수**: Zen 외부 Flow 카드의 전 상태 1-Line 고정 및 고정폭 레일(`w-[154px]`, `w-[40px]`, `w-[30px]`) 100% 보존.
  - **`F-INV-14` 준수**: `FlowWorkingHero` / `FlowGateActionBar`에 `jjdr-run-spinner`·`LIVE TELEMETRY`·마스코트 절대 미도입.
  - **성능 · 메모리 · 900줄 상한**: `strictDirs` O(1) Zustand 구독 격리, GPU 합성 전용 애니메이션(`transform: scaleX`/`translateX`, `width` 애니메이션 금지), `:root[data-jjdr-idle="true"]` 절전 자동 상속, 전 소스 파일 `<= 900줄` 유지.

---

## 2. 신규 공용 컴포넌트 신설 (작은 파일 분리 & 900줄 여유 확보)

| 신규 파일 | 예상 규모 | 역할 & 핵심 설계 |
| :--- | :---: | :--- |
| `src/components/flow/FlowStepRail.tsx` | ~170줄 | `FlowStepperHeader`와 `FlowGlanceStrip`이 공유하는 **Connected Architectural Rail** (`variant: "header" \| "glance"`, `React.memo`, Zero-Blur).<br>- `getEffectiveFlowPipeline(flow)` 균등 그리드, 7단계 이상 커스텀 파이프라인에서 자동 컴팩트 축약.<br>- 상태 표현: 완료(`2.5px` `--ready-fg` 실선+`Check`), AI 실행 중(`3px` `.jjdr-flow-beam` 스윕+`jjdr-dot-pulse`), 결재 대기(`3px` `--action-fg` 실선+도트+`결재` 태그), 활성(`3px` `--accent`), 스킵(`1.5px dashed`+취소선), 미도달(`2px` `--divider`).<br>- **본진(`current_stage`) vs 과거 열람(`viewingStage`) 분리**: `viewingStage !== current_stage`인 과거 단계 칸에만 `--accent-soft` 배경 + `inset 0 -2px 0 var(--accent)` 표시(실제 본진 바·도트는 그대로 유지). |
| `src/components/flow/FlowPresetLiveRail.tsx` | ~95줄 | `FlowPlanGoalCard`용 초슬림 **라이브 프리셋 레일** (`React.memo`, Zero-Blur).<br>- 프리셋(`Full`/`Hotfix`/`문서·리팩토링`) 선택 시 `getFlowPresetDescriptor(preset).skippedStages`와 커스텀 단계의 `skip_in_hotfix`를 실시간 계산해 점선+취소선으로 반영하고 실행 단계 수(`N/M`) 및 `단계·스킬 설정` 진입 버튼을 함께 제공. |

---

## 3. Phase 1 변경 계획 — 상단 스테퍼 · 문서 결재 바 · 외부 5종 카드

### 3.1 상단 스테퍼 & Glance 공용화
- **`src/components/flow/FlowStepperHeader.tsx`** (`416줄 → ~260줄`):
  - Row 1 크롬 다이어트: 우측 유틸 4종(`단계·스킬`, `docs/ 내보내기`, `파일`, `Esc`)의 무거운 `jjdr-pill` 테두리를 제거하고 차분한 `jjdr-ghost-btn` 아이콘/컴팩트 버튼으로 정돈. `FlowAutopilotToggle variant="pill"`만 강조 유지.
  - Row 2를 `<FlowStepRail variant="header" ... />`로 교체.
  - 기존 인라인 점프 확인 바(`pendingJumpStage`: `완료로 맞추고 이동` / `스킵으로 이동`) 및 `Esc` 해제 로직 100% 보존.
- **`src/components/flow/FlowGlanceStrip.tsx`** (`178줄 → ~120줄`):
  - 기존 알약 나열을 `<FlowStepRail variant="glance" ... />`로 교체해 내부 Flow 헤더와 100% 시각 통일.
  - O(1) `selectWorktreeAiLivenessMask`, `resolveFlowChipSummary`, 클릭 시 `openFlowWorkspace` 계약 100% 유지.

### 3.2 문서 결재 바 에디토리얼 통일
- **`src/utils/flowRegistry.ts`**:
  - `FLOW_STAGE_REGISTRY` 및 커스텀 단계 `topBannerHeadline`의 이모지(`📋`, `📘`, `🔍`, `🚀`, `💬`, `✨`, `📄`)를 제거하고 에디토리얼 문구로 정리 (Rust↔TS 레지스트리 계약 무영향).
- **`src/components/flow/FlowGateActionBar.tsx`**:
  - 상단 `2px` 그라데이션 헤어라인 + 미세 좌상단 라디얼 틴트 + 모노스페이스 `STAGE 0N` 태그(`getStageNumberCode`) + `rev N` 표시로 중앙 카드들과 톤 통일.
  - Primary 전환 CTA만 `jjdr-primary-btn`(`rounded-xl`)으로 강조하고, 보조 버튼(`수정 요청`, `직접 편집`, `로컬 검증`, `스킵`)은 `jjdr-ghost-btn` 텍스트 버튼으로 위계 분리.
  - `viewingStage` prop을 추가해 과거 단계 열람 배너를 `[STAGE 0N 열람] <파일명> · 현재 진행: 0M <현재단계명>` + `[<현재단계>로 ↩]`로 고도화.
  - `F-INV-14` 준수: `jjdr-dot-pulse` 유지, `jjdr-run-spinner` 미사용.

### 3.3 외부 Flow 카드 5종
- **`src/components/zen/FlowPipelineMiniDots.tsx`**:
  - `flowHardening.test.ts` 정적 계약(`formatFlowPipelineDotsTooltip`, `resolveDotDensityClasses`, `CLASSIC_DOT_STYLES`, `SCENIC_DOT_STYLES`)을 100% 보존하면서, **Segmented Micro-Track**(현재 단계 `flex-grow: 2.2`·높이 `4.5px` 캡슐 바, 완료/대기 `flex-grow: 1`·높이 `3px`, 스킵은 점선)으로 업그레이드.
- **`src/components/zen/ZenChillClassicFlowRow.tsx`** & **`src/components/zen/ZenScenicFlowCard.tsx`**:
  - `F-INV-10` 1-Line 고정 및 고정폭 슬롯(`w-[154px]`, `w-[40px]`, `w-[30px]`) 100% 보존.
  - Autopilot 활성/일시정지 상태(`enabled && status !== "off" && status !== "completed"`)일 때 단계 배지 앞에 초소형 `<Zap className="w-2.5 h-2.5 shrink-0" />` 아이콘 표시.
- **`src/components/flow/FlowStageChip.tsx`**:
  - 기존 `hideSpinner`, `isAiRunning`, `selectWorktreeAiLivenessMask`, `resolveFlowChipSummary` 계약 100% 유지.
  - 스피너가 표시되지 않는 상태(Radar `hideSpinner` 및 비실행 상태)의 고정 나침반 아이콘을 **초미니 3px 마이크로 바**(현재 단계 강조)로 업그레이드하고, Autopilot 활성/정지 시 초소형 `<Zap>` 병기.
- **`src/components/flow/FlowHeaderPill.tsx`**:
  - 우측 터미널 헤더 칩에 현재 단계 순번(`2/6`) + Autopilot `<Zap>` + 하단 `1.5px` GPU `transform: scaleX()` 미세 진행 헤어라인 추가.

---

## 4. Phase 2 변경 계획 — 카드 디테일 & 정보 밀도 최적화

- **`src/components/flow/FlowPlanGoalCard.tsx`** & **`src/components/flow/FlowAutopilotToggle.tsx`**:
  - `FlowPlanGoalCard`: `max-w-[520px]`, **`rows={5}` 멀티라인 `GOAL` textarea**(리사이즈 가능), `FlowAutopilotToggle`, 하단 스킵 푸터 모두 유지하고 기존 회색 파이프라인 문자열을 `<FlowPresetLiveRail />`로 교체.
  - `FlowAutopilotToggle` (`variant="card"`): Default OFF 상태에서는 세로 공간을 절약하는 **컴팩트 1줄 스트립**, ON 상태일 때 리뷰어 자동 지정 프리뷰 1줄이 펼쳐지도록 슬림화 (`FlowPromoteModal`에도 자연스럽게 일관 적용).
- **`src/components/flow/FlowWorkingHero.tsx`**:
  - 상단 코드에 전체 단계 분수(`STAGE 02 / 06 · BUILD`) 병기.
  - 유효한 실행 터미널(`attachedAddress`) 연결 시 기존 O(1) 리프 `<ZenSessionLiveDigest />`를 차분한 1줄 모노스페이스 바로 표시 (`jjdr-dot-pulse` 사용, `EMPTY_PREVIEW_LINES` 상수 전달로 전체 `previews` 맵 미구독, `jjdr-run-spinner`·`LIVE TELEMETRY` 절대 금지).
- **`src/components/flow/FlowBuildArtifactCard.tsx`** & **`src/components/flow/FlowDecisionHeroCard.tsx`**:
  - `FlowBuildArtifactCard`: 파일별 `+add/-del` 옆에 초박형 `3px` 초록/주황 diff 비율 바 추가.
  - `FlowDecisionHeroCard`: Build 산출물 카드가 함께 표시될 때 중복 `GOAL` 블록을 생략해 핵심 산출물과 Primary CTA가 스크롤 없이 한눈에 들어오게 정리하고, 상단 우측에 다음 단계 도착지 미니 힌트(`다음: 자체 리뷰`) 표기.
- **`src/components/flow/FlowCleanupWorkspace.tsx`** & **`src/components/flow/FlowCleanupOptionsCard.tsx`**:
  - 카드 폭 `max-w-[500px]`로 타 카드와 통일 + 상단에 여정 요약 1줄 스트립(`PR #N · 리뷰 RN · 산출물 N건`) 추가.
  - `FlowCleanupOptionsCard`: 3-Way 정리 방식을 깔끔한 3단 세그먼트 컨트롤(`Worktree 삭제` / `Flow만 종료` / `보관만`)로 정리하고, PR 폴더명·파일 체크박스·영구 아카이브 세부 옵션은 **1줄 보관 요약 + `[세부 설정 ▾]` 토글**(기본 접힘, `dirtyCount > 0` 강제 삭제 경고 필요 시 자동 펼침으로 안전 보장)로 점진적 공개.
- **`src/components/flow/FlowLeftPaneShell.tsx`** (`899줄 → 890줄 이하 경량화`):
  - `pipelinePreviewLabels` `useMemo`를 제거해 `flow`를 `FlowPlanGoalCard`에 직접 전달하고 `FlowGateActionBar`에 `viewingStage={viewingStage}`를 전달해 **900줄 상한 안전 마진**을 확보.

---

## 5. 성능 체크 · 회귀 테스트 · 문서 동기화 계획

1. **성능 자가 점검**:
   - `strictDirs` O(1) Zustand 구독 격리, Zero-Blur, GPU 합성 전용 애니메이션(`scaleX`/`translateX`), `:root[data-jjdr-idle="true"]` 절전 정지, 전 파일 `<= 900줄` 재확인.
2. **회귀 테스트 보강 (`src/utils/__tests__/flowHardening.test.ts`)**:
   - `FlowStepRail` 공용화(`FlowStepperHeader`·`FlowGlanceStrip`), `current` vs `viewing` 분리, `FlowPresetLiveRail` 연동 검증.
   - `FlowGateActionBar` 이모지 제거 & `jjdr-dot-pulse` 유지, `FlowWorkingHero` `F-INV-14` 비퇴행, `FlowPipelineMiniDots` 마이크로 세그먼트 트랙, `FlowCleanupOptionsCard` 접이식 토글 계약 추가.
3. **문서 동기화**:
   - [docs/app_map/flow.md](file:///k:/Antigravity_Projects/gitbase/jjdr/docs/app_map/flow.md) (신규 `FlowStepRail.tsx`·`FlowPresetLiveRail.tsx` 등록, 150줄 상한 준수)
   - [important/flow_guardrails.md](file:///k:/Antigravity_Projects/gitbase/jjdr/important/flow_guardrails.md)
   - [docs/FLOW_DEVELOPMENT_MODE_SPEC.md](file:///k:/Antigravity_Projects/gitbase/jjdr/docs/FLOW_DEVELOPMENT_MODE_SPEC.md)
   - [docs/UI_SCENARIOS.md](file:///k:/Antigravity_Projects/gitbase/jjdr/docs/UI_SCENARIOS.md)
   - 테스트 결과: `docs/flow_quiet_rail_gui_test_results_2026-12-31.txt`
4. **최종 검증 게이트 (ALL PASS)**:
   - `npm run check:flow`
   - `npm run check:perf`
   - `npm run check:map`
   - `npm run build`
