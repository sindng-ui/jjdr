# Flow 프로젝트별 동적 커스텀 단계 & 사내 스킬 체인 연계 구현 계획서 (2026-12-28)

> **목표**: 프로젝트별로 유저가 직접 커스텀 단계를 동적 추가·배치하고, 사내 **Skill Chain Full Set**을 기본 6단계 및 커스텀 단계 전체에 매핑해 단계 경계마다 자연스럽게 발동·결재되도록 확장합니다.
>
> **확정 범위**:
> - 핵심 1: 프로젝트별 동적 커스텀 단계 추가/배치(기본 6단계와 자연스럽게 연동)
> - 핵심 2: 기본 6단계 + 커스텀 단계 전체 스킬명 설정 및 단계별 스킬 자동 발동
> - **채택 제안**: A(레포 스킬 자동 감지 & 원클릭 단계 추가), B(2-Way 스킬 호출 방식 + 단계 경계 정지 가드), C(Skill-First 슬림 래퍼 프롬프트)
> - **제외 항목**: D(다른 프로젝트 설정 복사 / 진행 카드 스킬 배지), E(`.jjdr-flow-config.json` 파일 임포트)

---

## 1. 아키텍처 & 핵심 불변식 (`F-INV-18`)

1. **확장형 `FlowStageId` & 하위 호환**:
   - Rust `FlowStageId::Custom(String)` + 커스텀 `Serialize`/`Deserialize`로 기존 6단계 및 레거시 별칭(`pr_fix`, `merge`)과 100% 호환.
   - `FlowState.custom_stages` 및 `FlowArchiveSummary.custom_stages` 스냅샷(`#[serde(default, skip_serializing_if = "Vec::is_empty")]`)으로 Worktree/영구 아카이브 자립 복원 보장.
2. **보안 화이트리스트 (`F-INV-01` 유지)**:
   - 커스텀 단계 ID는 `c_` 접두사 기반 소문자 ASCII (`[a-z0-9_-]`, 2~40자), 문서 파일명은 `^c-[a-z0-9][a-z0-9_-]{0,40}\.md$`(6~48자)만 허용해 경로 탈출·`prompt-latest.md` 충돌을 원천 차단.
   - 프로젝트당 커스텀 단계 최대 `8`개(`MAX_CUSTOM_FLOW_STAGES = 8`), 레포 스킬 스캔 최대 `64`개(`MAX_DISCOVERED_REPO_SKILLS = 64`).
3. **안전 앵커 파이프라인**:
   - `plan`(목표 진입) 첫 단계·`cleanup`(정리/아카이브) 마지막 단계 고정, `build`·`pr` 순서 보장, `self_review`·`code_review`는 선택 ON/OFF 가능(기본 ON).
   - 커스텀 단계는 `plan` 이후 ~ `cleanup` 이전 어디든 자유롭게 삽입·순서 이동 가능.
4. **Skill-First 슬림 래퍼 + 단계 경계 정지 가드**:
   - 명시적 스킬이 설정된 단계는 회사 스킬의 자체 템플릿/체크리스트를 최우선 실행하되, `ci_only` 금지·코드 수정 권한·**"이번 단계 스킬만 실행하고 다음 체인으로 자동 진행하지 말고 JJDR 결재선에서 정지"**·`.jjdr-flow/<doc>.md` 산출물 저장만 보장.
   - 스킬 호출 방식 2-Way: `prompt`(기본, 모든 AI 호환) / `direct_slash`(`/skill Read .jjdr-flow/prompt-latest.md ...`).
   - 스킬 미지정 기본 단계는 기존 프롬프트 100% 동일 유지.

---

## 2. 단계별 구현 내역

### Phase 1 · Backend (`src-tauri/src/`)
- `flow/custom.rs` 신설: `CustomStageMode`, `FlowCustomStageSpec`, `FlowSkillChainMode`, ID/문서명/파이프라인/스킬 정규화·검증.
- `flow/skills.rs` 신설: `.agents/skills`, `.claude/skills`, `.claude/commands`, `.codex/skills`, `.gemini/skills`, `.cursor/skills` 얕은 스캔(최대 64개, 2KB frontmatter 파싱).
- `flow/{mod,registry,machine,prompts,storage,cleanup,archive}.rs` 확장: `FlowStageId::Custom(String)`, `resolve_stage_meta`, `apply_project_flow_config`, `FlowPromptKind::CustomStage`/`CustomStageRevise`, 전 6단계+커스텀 스킬 발동.
- `store/projects.rs`, `commands/{projects,flow,worktrees}.rs`, `lib.rs`: `ProjectConfig` 4종 필드 추가 + `flow_discover_repo_skills` / `flow_save_project_config` IPC 등록.

### Phase 2 · Frontend Core (`src/types/`, `src/utils/`, `src/store/`, `src/services/`)
- `types/{flow,domain}.ts`, `services/{tauriBridge,tauriFlowBridge}.ts` 확장.
- `utils/flowRegistry.ts` O(1) `WeakMap` 커스텀 Descriptor 캐시 + 안전 폴백.
- `utils/{flowGateResolver,flowMachine,flowViewState,flowSyncHelpers,flowWorkspace}.ts`, `components/flow/stageViewRegistry.ts` 커스텀 단계 전 경계 대응.
- `utils/flowPipelineConfig.ts` 신설: 템플릿·ID/문서명 생성·앵커 보호 이동·스킬→단계 변환·요약 포매터.
- `store/useFlowStore.ts`, `utils/{modalGuard,escapeCascade}.ts`: `custom_stages` 동등성 비교 및 `pipelineConfigTarget` 모달 상태.

### Phase 3 · Frontend UI (`src/components/flow/`, `src/components/modals/`, `src/components/board/`, `src/hooks/`)
- 기존 `FLOW_STAGE_META[stage]` 직접 접근 6개 파일 전수 `getFlowStageDescriptor(stage, flow)` 교체.
- `FlowPipelineConfigModal.tsx`(`React.lazy`, `z-[60]`, Zero-Blur), `FlowPipelineStageRow.tsx`, `FlowCustomStageEditorCard.tsx` 신설.
- 진입점 4곳 연결: `FlowStepperHeader`, `FlowPlanGoalCard`, `ProjectModal`/`ProjectAdvancedSection`(클로버링 방지 병합), `RadarProjectNest`.
- `FlowPrReviewPanel`: `code_review` 스킬 설정 시 리뷰 코멘트 반영 프롬프트 자동 결합.

### Phase 4 · 검증 및 4축 문서 동기화
- Rust `flow/custom_tests.rs` & FE `src/utils/flowCustomPipeline.test.ts` (`check:flow` 편입) + `useFlowStore.test.ts` / `modalGuard.test.ts` 확장.
- 6대 게이트: `npm run check:flow`, `npm run check:perf`, `npm run check:map`, `npm run test`, `npm run build`, `cargo check --manifest-path src-tauri/Cargo.toml`.
- 4축 문서 동기화: `docs/app_map/{flow,frontend_modals_viewers,backend_core}.md`, `docs/FLOW_DEVELOPMENT_MODE_SPEC.md`, `important/flow_guardrails.md`, `docs/UI_SCENARIOS.md`(`S10-5`), `docs/STATE_AND_PERSISTENCE_SCHEMA.md`, `docs/TEST_COVERAGE_MATRIX.md`.
