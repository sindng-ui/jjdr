# Flow 개발 모드 확장형 아키텍처 리팩토링 구현 계획서 (2026-12-27)

> **목표**: 6단계 하드코딩 분산형 Flow 구조를 **Capability 기반 Stage Registry + 동적 파이프라인 전이 + UI/도메인 모듈 분할 구조**로 전환하여, 향후 어떤 성격의 중간 단계도 최소 변경으로 안전하게 삽입·확장할 수 있도록 기반을 다집니다.
>
> **핵심 불변 보장**: 기존 6단계 동작·`.jjdr-flow/flow.json`·`%APPDATA%/jjdr/flow-archive/` 100% 하위 호환, 16대 불변식(`F-INV-01`~`F-INV-16`) 비퇴행, Zero-Blur, O(1) Zustand 구독 격리, 전 소스 파일 900줄 이하 여유 확보(목표 500줄대 이하).

---

## 1. 구조 개선 비교

| 항목 | 변경 전 | 변경 후 |
| :--- | :--- | :--- |
| 문서 체크 · 저장 게이트 · 중단 복구 · 동기화 · Cleanup 번들 | 9개 파일 `if/switch` 수동 수정 | **0줄 수정** (Capability 자동 적용) |
| 단계 번호 (`STAGE 01~06`) | 4개 파일 수동 재번호 | **0줄 수정** (파이프라인 인덱스 동적 계산) |
| 다음 단계 / 스킵 전이 | `flowMachine.ts` 이웃 단계 직접 지목 | **0줄 수정** (`getNextActiveStage` 동적 계산) |
| 새 중간 단계 1개 추가 비용 | 15~18개 파일 수정 + 900줄 초과 | **Registry 1항목 + 프롬프트 1개** (+ 전용 뷰 필요 시 어댑터) |

---

## 2. 5단계 구현 계획

### Phase 1 · Backend 도메인 재정비 (`src-tauri/src/flow/`, `commands/flow.rs`)
1. `src-tauri/src/flow/registry.rs` 신설: `FlowStageKind`, `FlowDocRole`, `FlowStageSpec`, `FlowPresetSpec`, `FLOW_STAGE_SPECS`, `FLOW_PRESET_SPECS`, `STAGE_NOTE_CREATING_PR`/`STAGE_NOTE_DRAFTING_PR`, 파이프라인·화이트리스트 헬퍼.
2. `src-tauri/src/flow/machine.rs` 신설: `FlowState.pipeline: Option<Vec<FlowStageId>>` (`#[serde(default)]`) 지원, `effective_pipeline`, Capability 기반 `apply_preset`/`apply_stage_doc_check`/`sync_pr_and_merge`, `commands/flow.rs` 도메인 누수 회수(`apply_prompt_dispatch`, `apply_manual_doc_save`, `mark_cleanup_done`).
3. `src-tauri/src/flow/archive.rs` 신설: `storage.rs`에서 영구 아카이브 엔진 분리(`storage.rs`에서 `pub use` 재노출).
4. `src-tauri/src/flow/mod.rs` / `prompts.rs` / `commands/flow.rs` 슬림화 및 `PromptContext.stage_skills` 확장 훅 + `resolve_stage_skill` 추가.
5. `src-tauri/src/flow/registry_tests.rs` 신설: 레지스트리 정합성, 커스텀 파이프라인, 레거시 JSON 호환, `stage_skills` 검증.

### Phase 2 · Frontend Stage Registry, 동적 파이프라인 & 확장 훅
1. `src/types/flow.ts` & `src/store/useFlowStore.ts`: `FlowState.pipeline`, Capability/Inspection/Note 타입 및 0-allocation `pipeline` 비교 추가.
2. `src/utils/flowRegistry.ts` 신설: `FlowStageDescriptor` (메타·`capabilities`·`inspectDoc`·`formatStepperLabel`), `FlowPresetDescriptor`, 동적 파이프라인 유틸(`getEffectiveFlowPipeline`, `getStageNumberCode`, `getNextActiveStage`, `getSkipTargetStage`, `getBundleDocCandidates`, `inspectFlowStageDoc`, `formatFlowStepperStageLabel`).
3. `src/utils/flowGateResolver.ts` 신설 & `src/utils/flowMachine.ts` 슬림화 (기존 Export 100% 재노출).
4. `src/utils/flowViewState.ts` Capability 기반 전환.

### Phase 3 · Frontend Hooks & Sync 분할
1. `src/utils/flowSyncHelpers.ts` 신설 & `src/hooks/useFlowSync.ts` 슬림화.
2. `src/utils/flowPaneDispatchHelpers.ts` 신설 & `src/hooks/useFlowPaneActions.ts` 슬림화.

### Phase 4 · UI Stage 어댑터 & 대형 컴포넌트 분할
1. `src/components/flow/stageViewRegistry.ts` 신설 (`resolveWorkingHeroCopy`, `resolveDecisionHeroCopy`).
2. `src/hooks/useFlowStageDocSync.ts` 신설 & `src/components/flow/FlowLeftPaneShell.tsx` 슬림화.
3. `src/components/flow/FlowCleanupOptionsCard.tsx` 신설 & `src/components/flow/FlowCleanupWorkspace.tsx` 슬림화.
4. `FlowDecisionHeroCard`, `FlowWorkingHero`, `FlowGateActionBar`, `FlowStepperHeader`, `FlowGlanceStrip`, `FlowPlanGoalCard`, `FlowArchiveModal`, `FlowZenGateBanner` 레지스트리 연동.

### Phase 5 · 계약 테스트, 4축 문서 동기화 & 검증
1. `src/utils/flowRegistry.test.ts` 신설 및 `package.json` `check:flow` 편입 (Rust `registry.rs` ↔ TS `flowRegistry.ts` 1:1 계약 검증 포함).
2. `docs/app_map/flow.md`, `docs/FLOW_DEVELOPMENT_MODE_SPEC.md`, `important/flow_guardrails.md`, `docs/STATE_AND_PERSISTENCE_SCHEMA.md`, `docs/TEST_COVERAGE_MATRIX.md` 동기화.
3. 5대 게이트 검증: `npm run check:flow`, `npm run check:perf`, `npm run check:map`, `npm run build`, `cargo check --manifest-path src-tauri/Cargo.toml`.
