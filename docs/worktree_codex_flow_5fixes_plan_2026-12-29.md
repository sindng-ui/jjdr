# 워크트리 120초 타임아웃 보강 · Codex `--approve-for-me` · Flow 일반 PR & 코드 리뷰 반복 루프 구현 계획

- 작성일: 2026-12-29
- 대상 버전: `v0.9.2` (후속 패치)
- 승인 조건 반영:
  - 워크트리 생성 관련 타임아웃 **120초** 통일 (사용자 추가 요청 반영)
  - 제안 1(30초 경과 안내 힌트) 수용
  - 제안 2(Codex 안전모드 `autonomous: false` 시 `--no-daemon` 단독 유지) 수용
  - 제안 3(`03-pr-draft.md` 로컬 본문 미리 작성 유지 및 용어 명확화) 수용

---

## 1. 워크트리 생성 타임아웃 120초 상향 + 근본 원인 보강 + 제안 1

### 목표
- 워크트리 생성 중 남아 있던 20초 타임아웃 지점(`show-ref`, `rev-parse`, rollback `unlock`/`prune`, `sparse_checkout`, `worktree_recovery`, `herdr/client.rs` `terminal.run`)을 모두 **120초**로 통일 (`USER_WORKTREE_ADD_TIMEOUT = 120s`, `PR_WORKTREE_ADD_TIMEOUT = 180s`, `PR_FETCH_TIMEOUT = 90s` 유지, 백그라운드 폴링 `run_git`은 20초 유지).
- 타임아웃을 유발하는 구조적 문제 6건 해결:
  1. Windows Job Object(`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`) + `taskkill /F /T /PID` fallback 프로세스 트리 정리 (`src-tauri/src/git/process_tree.rs`)로 타임아웃 시 좀비 git/필터 프로세스 및 `.git/index.lock` 잔존 방지.
  2. `git/pr_worktree.rs`의 `repo_git_mutation_lock`을 `pub(crate)`로 공유해 `worktree.rs` 사용자 워크트리 생성과 동시 git 작업 간 lock 경합 해소(데드락 방지를 위해 `remove_worktree`는 lock 미획득).
  3. HDD 감지(`is_path_on_hdd_async` 또는 `hdd_low_io_mode`) 시 `checkout.workers=1` 적용 (`worktree.rs`, `pr_worktree.rs`).
  4. `run_git_status_with_timeout` 추가하여 `show-ref`의 exit 1(브랜치 없음)과 timeout/spawn 실패를 명확히 구분.
  5. 진단 정보 포함 타임아웃 에러 메시지(서브커맨드, 경과 시간 `({secs}s)`, 잠금/HDD/백신 힌트 포함; 기존 `"timed out"` 키워드 호환 유지).
  6. `bootstrap.rs` setup command에 `stdin(Stdio::null())`, `kill_on_drop(true)`, 300초 타임아웃(`run_command_with_tree_timeout`) 적용.
- **제안 1**: `RadarCreatingWorktreeRow.tsx`에서 경과 시간 `>= 30s` 시 2번째 줄 안내 힌트 표시 (기존 1초 타이머 재사용, 추가 구독/타이머 없음).

### 대상 파일
- 신규: `src-tauri/src/git/process_tree.rs`
- 수정: `src-tauri/src/git/{mod,inspect,worktree,pr_worktree,sparse_checkout,worktree_recovery,bootstrap}.rs`, `src-tauri/src/commands/worktrees.rs`, `src-tauri/src/herdr/client.rs`, `src-tauri/src/commands/terminals.rs`, `src/components/board/RadarCreatingWorktreeRow.tsx`

---

## 2. Codex CLI `--no-daemon --approve-for-me` 통일 + Reviews 3-Tier 강제 교체 + 제안 2

### 목표
- Codex CLI 세션 생성 시 기본 자율 모드(`autonomous: true`)에서 `codex --no-daemon --approve-for-me` 사용.
- **제안 2**: 사용자가 명시적으로 자율 모드를 끈 안전모드(`autonomous: false`)에서는 `--approve-for-me` 및 `--dangerously-*`를 제거하고 `codex --no-daemon` 유지.
- Reviews 설정의 고급/중급/하급(`model_tier_high`, `model_tier_medium`, `model_tier_low`)에서 `codex` 에이전트의 `--dangerously-bypass-approvals-and-sandbox` 등 `--dangerously-*` 옵션을 `--approve-for-me`로 강제 교체하고 `--no-daemon` 유지 (기존 `settings.json` 로드/저장 시 마이그레이션 + 프론트 정규화 + `assemble_auto_review_argv` 최종 방어선).
- 비-Codex 에이전트(Claude/Agy 등)의 `--dangerously-skip-permissions`는 절대 건드리지 않음.

### 대상 파일
- 수정: `src-tauri/src/commands/terminals.rs`, `src-tauri/src/store/{team_settings,projects}.rs`, `src-tauri/src/team/reject.rs`, `src/utils/{agents,agents.test,teamSettings,teamSettings.test}.ts`, `src/components/modals/settings/GeneralSettingsTab.tsx`, `src/components/reviewOnly/ReviewOnlyModelsTab.tsx`

---

## 3. Flow PR 생성 단계: 일반 PR 생성(Draft 금지) + 제안 3

### 목표
- `FlowPromptKind::PrCreate` (스킬 사용/미사용 경로 모두)에서 `--draft`/`-d` 플래그 사용을 명시적으로 금지하고 일반 PR(Ready for Review)로 생성.
- Flow UI(`flowGateResolver.ts`, `FlowDecisionHeroCard.tsx`, `FlowGateActionBar.tsx`, `useFlowPaneActions.ts`)에서 `Draft PR` 토글 제거 및 항상 `is_draft_pr: false` 전달.
- **제안 3**: 로컬 PR 본문 미리보기 파일(`03-pr-draft.md`) 작성 액션은 유지하되 버튼 문구를 `"PR 본문 미리 작성"` / `"PR 본문 미리 작성 (03-pr-draft.md)"`로 명확화하여 GitHub Draft PR과 혼동 방지.

### 대상 파일
- 수정: `src-tauri/src/flow/{prompts,prompts_tests}.rs`, `src/utils/{flowGateResolver,flowRegistry}.ts`, `src/components/flow/{FlowDecisionHeroCard,FlowGateActionBar,stageViewRegistry}.tsx`, `src/hooks/useFlowPaneActions.ts`

---

## 4. Flow '코드 리뷰' 단계 반복 루프 UX + 5. 지적사항 수정 스킬 명확화 및 실행 보장

### 목표
- `FlowCodeReviewWorkspace.tsx` + `FlowPrReviewPanel.tsx`를 직관적인 3단계 반복 루프(`① 리뷰 요청 → ② 지적사항 수정 → ③ 재리뷰 요청 ↻`)로 구성.
- 현재 루프 상태에 따라 단일 핵심 액션을 `Ctrl+Enter` 기본 CTA로 승격:
  - `needs_fix` → `[지적사항 AI 수정 시작]`
  - `ready_rerequest` → `[재리뷰 요청하기]`
  - `approved` → `[정리 단계로 이동]`
  - 진행 중인 라운드 동안 `[리뷰 마무리 · 정리 단계로 이동]`은 하단 보조 버튼으로 낮춤.
- 접이식 1줄 추가 메모 입력(반복 수정 시 보강 지시) + 통합 접이식 라운드 요약 바 제공.
- `FlowPromptKind::CodeReviewFix`를 정식 도입하여 `[지적사항 AI 수정]` 클릭 시 `.jjdr-flow/prompt-latest.md` 작성(Skill-First 슬림 래퍼 + Stage Boundary Guard + `ci_only` + PR/라운드/리뷰어/추가메모 컨텍스트) 후 순수 ASCII 1줄 디스패치(`#revN` 증가)로 Codex `PasteBurst` 깨짐 및 동일 세션 중복 프롬프트 스킵 방지.
- `code_review` 단계 스킬 역할을 UI 전반에서 `"내 PR 리뷰 지적사항 수정 시 실행"`으로 명확히 안내:
  - `FlowPipelineStageRow.tsx`: 역할 부제, 전용 placeholder(`지적사항 수정 스킬 (예: /pr-fix)`), 리뷰 수행 스킬(`pr-review`/`code-review` 등) 입력 시 비차단 친절 경고 힌트.
  - `FlowCodeReviewWorkspace`/`FlowPrReviewPanel`: 현재 적용된 지적사항 수정 스킬 배지 + 1클릭 설정 단축 버튼.
  - `ProjectAdvancedSection.tsx` / `ProjectModal.tsx`: `flow_stage_skills.code_review`와 양방향 동기화되는 3번째 빠른 스킬 입력 칸 추가.
  - `prWorktreeActions.ts`: 외부 코멘트 수정 프롬프트에서도 `project.flow_stage_skills.code_review` 반영.

### 대상 파일
- 신규: `src/utils/flowCodeReviewLoop.ts`, `src/utils/flowCodeReviewLoop.test.ts`
- 수정(Backend): `src-tauri/src/flow/{prompts,prompts_dispatch,machine,prompts_tests,regression_tests}.rs`, `src-tauri/src/commands/{flow,flow_recovery}.rs`
- 수정(Frontend): `src/types/flow.ts`, `src/services/tauriFlowBridge.ts`, `src/hooks/useFlowPaneActions.ts`, `src/components/flow/{FlowLeftPaneShell,FlowCodeReviewWorkspace,FlowPrReviewPanel,FlowPipelineStageRow}.tsx`, `src/components/modals/{ProjectAdvancedSection,ProjectModal}.tsx`, `src/utils/prWorktreeActions.ts`

---

## 6. 문서 동기화 및 검증 계획
- `docs/app_map/{backend_core,backend_team,flow,frontend_core,frontend_views,frontend_team,frontend_modals_viewers}.md`
- `docs/FLOW_DEVELOPMENT_MODE_SPEC.md`, `important/flow_guardrails.md`, `docs/REVIEW_SYSTEM_INVARIANTS.md`, `important/review_guardrails.md`, `docs/UI_SCENARIOS.md`, `docs/FAILURE_MODES_AND_RECOVERY.md`, `docs/TEST_COVERAGE_MATRIX.md`
- 검증 명령: `cargo test --manifest-path src-tauri/Cargo.toml`, `npm run check:flow`, `npm run check:review`, `npm run check:perf`, `npm run check:map`, `npm run test`, `npm run build`
- 결과 저장: `docs/worktree_codex_flow_5fixes_test_results_2026-12-29.txt`
