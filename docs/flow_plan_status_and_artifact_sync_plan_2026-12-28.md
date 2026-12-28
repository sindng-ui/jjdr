# Flow 계획 상태(`계획?`) 오표시 및 계획서 미생성 좌/우 불일치 근본 해결 구현 계획

- **작성일**: 2026-12-28
- **대상 문제**:
  1. 계획 작성 중인데 Radar 워크트리 상태 칩이 `'계획?'`으로 이상하게 표시되는 문제
  2. 우측 터미널 AI는 계획을 세웠는데 좌측에 계획서(`01-plan.md`)가 표시되지 않아 좌/우 상태가 영구적으로 어긋나는 문제
- **포함 아이디어**:
  - **아이디어 A**: 워크트리 내 최근 마크다운 계획서/산출물 0-Git FS 자동 감지 & 1클릭 가져오기
  - **아이디어 B**: `FlowStepperHeader` 전진 이동 시 `[완료로 맞추고 이동]` vs `[스킵으로 이동]` 선택지
  - **아이디어 C**: AI 턴 종료 후 800ms flush 유예 + 보수적 질문 제외 판별 기반 1회 자동 넛지(Auto-Nudge)

---

## 1. 근본 원인 요약

1. **`'계획?'` 오표시 3중 원인**:
   - `resolveFlowChipSummary`의 모호한 단축 라벨(`"${desc.shortLabel}?"` → `"계획?"`).
   - `FlowState::apply_stage_doc_check`가 AI 실행 여부와 무관하게 `plan` 시작 3초 후 빈 문서 체크만으로 `waiting_for_answer = true`를 영구 기록(`Alt+W` 오픈, 패널 마운트, `[문서 확인]`, 안전 폴링 등에서 AI 작성 도중 오염).
   - AI가 다시 `working`/`running`으로 돌아가도 `waiting_for_answer`가 해제되지 않고 `FlowStageChip`/`zenChillFlows`도 `isAiRunning`을 반영하지 않음.
2. **계획서 미생성 & 좌/우 불일치 4중 원인**:
   - 1줄 디스패치에 산출물 경로(`.jjdr-flow/<doc>`)가 직접 명시되지 않고, `read-only` 문구로 인해 AI가 채팅창/자체 Plan 경로/`docs/`에만 출력하고 `.jjdr-flow/01-plan.md` 작성을 누락하는 경우 발생.
   - `waiting_for_answer = true` 전환 즉시 `paneMode`가 `decision_hero`로 바뀌며 2.5초 안전 폴링이 중단되고, NTFS flush 지연 시 즉시 오판.
   - 좌측 복구 카드에 재분석 없는 1클릭 "터미널 계획 → `01-plan.md` 저장 요청", "직접 작성/붙여넣기", "후보 마크다운 가져오기" 부재.
   - 우측 터미널에서 코드 수정(`dirty_count > 0`)이 시작돼도 좌측 불일치 감지 및 1클릭 단계 동기화 수단 부재.

---

## 2. 구현 범위

### Backend (`src-tauri/src/flow/`, `src-tauri/src/commands/`)
- `src-tauri/src/flow/prompts_tests.rs` (신규): `prompts.rs` 테스트 분리(900줄 상한 여유 확보) + 신규 프롬프트 테스트.
- `src-tauri/src/flow/prompts.rs`: `FlowPromptKind::SyncStageDoc`, `build_short_dispatch_instruction_with_doc`, `build_sync_stage_doc_dispatch_instruction`, Plan/SelfReview/PrDraft/CustomStage/Skill-First 산출물 필수 규칙 하드닝.
- `src-tauri/src/flow/machine.rs`: `apply_stage_doc_check(..., allow_mark_waiting, ai_running)`, `jump_to_stage(..., intermediate_status)`, `apply_prompt_dispatch`의 `SyncStageDoc` 처리.
- `src-tauri/src/flow/doc_recovery.rs` (신규): 0-Git 유계 후보 마크다운 탐색(`find_candidate_stage_docs`, 최대 5건/256엔트리) 및 경로 탈출 차단 가져오기(`import_candidate_doc_to_stage`).
- `src-tauri/src/commands/flow_recovery.rs` (신규): `flow_find_candidate_docs`, `flow_import_stage_doc` IPC (`commands/flow.rs` 900줄 상한 보호).
- `src-tauri/src/commands/flow.rs`, `commands/worktrees.rs`, `commands/mod.rs`, `lib.rs`: `flow_check_stage_doc` optional 옵션(`mark_waiting_if_missing`, `ai_running`), `flow_skip_to_stage` optional `mark_intermediate`, 디스패치 경로 명시, 신규 커맨드 등록.

### Frontend (`src/`)
- `src/types/flow.ts`, `src/services/tauriFlowBridge.ts`: `"sync_stage_doc"`, `FlowCandidateDoc`, 옵션 분리 캐시 키, 신규 IPC 브릿지.
- `src/utils/flowMachine.ts`, `FlowStageChip.tsx`, `FlowHeaderPill.tsx`, `RadarWorktreeRow.tsx`, `zenChillFlows.ts`: `isAiRunning` 우선 가드 + `"계획?"` → `"계획 확인"` / `"계획 확인 필요"`.
- `src/utils/flowSyncHelpers.ts`, `src/utils/flowArtifactRecovery.ts` (신규): 에지 `waiting_for_answer` 판별, stale 해제 판별, 보수적 Auto-Nudge 판별기.
- `src/hooks/useFlowSync.ts`, `src/hooks/useFlowStageDocSync.ts`, `src/utils/flowWorkspace.ts`: 읽기 전용 체크 `markWaitingIfMissing: false`, `running` 복귀 시 stale `waiting_for_answer` 소거, 800ms NTFS flush 유예 재확인 + 1회 Auto-Nudge, `decision_hero` 4초 포그라운드 안전 폴링.
- `src/components/flow/stageViewRegistry.ts`, `useFlowPaneActions.ts`, `FlowStepperHeader.tsx`, `FlowDecisionHeroCard.tsx`, `FlowLeftPaneShell.tsx`: 1클릭 `SyncStageDoc`, 직접 작성/붙여넣기, 후보 마크다운 가져오기, `dirty_count > 0` 좌/우 불일치 감지 스트립, 스테퍼 `[완료로 맞추고 이동]`/`[스킵으로 이동]`.

---

## 3. 검증 계획
- `npm run check:flow` (FE Flow 전체 + `flowArtifactRecovery.test.ts` + Rust `flow::` 전체)
- `cargo check --manifest-path src-tauri/Cargo.toml`
- `npm run check:perf` (Zero-Blur, 900줄 상한, `strictDirs` O(1) 구독)
- `npm run check:map` (`APP_MAP.md` / `docs/app_map/flow.md`)
- `npm run build`
