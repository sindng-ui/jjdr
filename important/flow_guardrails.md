# Important: JJDR Flow Development Mode Guardrails (필수 숙지 Flow 불변식)

> **마스터 문서 (온디맨드 열람)**: [docs/FLOW_DEVELOPMENT_MODE_SPEC.md](../docs/FLOW_DEVELOPMENT_MODE_SPEC.md)
> **원클릭 회귀 검증**: Flow 도메인 파일 수정 시 반드시 **`npm run check:flow`** (FE 11 스위트 + Rust `flow::` 전체) ALL PASS를 확인하세요.
> **새 중간 단계 추가 레시피**: `docs/FLOW_DEVELOPMENT_MODE_SPEC.md` **섹션 6** (계층 경계 · Capability 매트릭스 · 4-Step 절차) 참조.
> **비-Flow 작업 원칙**: 아래 트리거 경로를 건드리지 않는 작업에서는 마스터 문서를 읽지 않아도 됩니다(컨텍스트 절감).

---

## 1. 수정 전 필수 열람 트리거 (해당 경로 수정 시 지정 섹션만 선독)

| 수정 대상 경로 | 먼저 읽을 섹션 (`FLOW_DEVELOPMENT_MODE_SPEC.md`) |
| :--- | :---: |
| `src-tauri/src/flow/{mod,custom,skills,registry,machine,storage,archive,review_tracker,cleanup}.rs`, `commands/flow.rs` | **섹션 2 · 3 (`F-INV-01`, `06`, `07`, `09`, `11`, `12`, `15`, `17`, `18`)** |
| `src-tauri/src/flow/prompts.rs`, `ProjectAdvancedSection.tsx`, `FlowPipelineConfigModal.tsx` | **섹션 3 (`F-INV-05`, `08`, `15`, `17`, `18`)** |
| `src/utils/{flowRegistry,flowPipelineConfig,flowGateResolver,flowMachine,flowLiveness,flowViewState,flowSyncHelpers,flowPaneDispatchHelpers,flowCleanupSummary}.ts`, `hooks/{useFlowDispatchHandoff,useFlowStageDocSync}.ts` | **섹션 2 · 3 (`F-INV-03`, `06`, `07`, `15`, `16`, `17`, `18`)** |
| `src/utils/{flowWorkspace,docSplitWorkspace,teardownUiCleanup}.ts`, `store/useFlowStore.ts`, `hooks/useFlowSync.ts` | **섹션 2 · 3 (`F-INV-02`, `04`, `05`, `06`, `07`, `10`, `12`, `13`, `18`)** |
| `src/components/flow/*.{ts,tsx}`, `src/hooks/useFlowPaneActions.ts`, `CreateWorktreeModal.tsx`, `ZenModeView.tsx` | **섹션 1 · 2 · 3 · 6 (`F-INV-02`, `03`, `04`, `10`, `13`, `14`, `15`, `16`, `17`, `18`)** |

---

## 2. 절대 깨지면 안 되는 Flow 핵심 불변식 Top 18

1. **`F-INV-01` (Git 0% 무오염 & 원자 락)**: `.jjdr-flow/`는 `<common-git-dir>/info/exclude`에만 raw-bytes 멱등 등록(`.gitignore` 무수정, `git status` 클린), worktree 32-stripe 뮤텍스 + NTFS 안전 `write_atomic` + `ALLOWED_FLOW_DOC_FILES` + `1 MiB` + UTF-8 안전 `append_pr_log` 절삭 + `prompt-latest.md` export/아카이브 차단 + 경로 탈출 거부.
2. **`F-INV-02` (생성/목표 분리 & 즉시 부착)**: `CreateWorktreeModal` Flow 모드는 브랜치/AI만 선택 → `plan(pending)` 생성 후 `Alt+W` `FlowPlanGoalCard` 자동 진입, 신규 `address`/raw `terminals` 폴백으로 우측 터미널 즉시 부착.
3. **`F-INV-03` (중간 상태 깜빡임 0 & Stage 4 피드백 문구 원천 차단)**: 모든 AI 발송 핸들러는 `upsertFlow`/`setViewingFlowStage` 직전 `beginDispatchHandoff()`(6초 래치) 호출, `resolveFlowPaneMode`가 `working_hero`를 최우선 렌더, `build(active)` vs `build(awaiting_approval|done)` 문구 분리; **Stage 4 (`pr`)는 오직 PR 생성/초안 전용으로 `"PR 피드백을 반영하고 있습니다"`를 절대 표시하지 않으며**, PR URL 감지 직후 AI가 마무리 중일 때도 `finishing_create` 모드로 `"PR #N 생성을 마무리하고 있습니다"`를 표시.
4. **`F-INV-04` (AI 실행 중 잠금 & 단조 동기화)**: `isAiRunning || dispatchPending` 시 승인/다음 단계 버튼·`Ctrl+Enter` 잠금, `flowDocSyncGen` 세대 가드, 일반 `Alt+W` 및 `FlowLeftPaneShell` 마운트 시 `activeFlowWorkspace` 자동 시딩.
5. **`F-INV-05` (`Trust Folder` 자동 해제 & 비중복 1줄 참조)**: 프롬프트 본문은 `.jjdr-flow/prompt-latest.md` 원자 저장 + `build_dispatch_instruction_for_prompt_kind`로 단계·작업(`SelfReviewFix`/`PlanRevise`/`CustomStageRevise` `NEW TASK #revN` 재독 강제·스킬 슬래시 비주입, `CodeReviewFix` 순수 ASCII `#revN`+지적사항 수정 스킬 다회차 실행 보장, `pr_draft`/`pr_create` 분리)별 비중복 1줄 참조 전송, 전송 전 `isTrustFolderPromptVisible` 감지 시 `Enter` + 해제 대기 후 전달.
6. **`F-INV-06` (`is_merged` 오탐 이중 차단)**: 0-커밋/미커밋 브랜치에서 `Cleanup` 오인 점프 금지 — Rust(`has_pr && stage >= Pr || stage == Cleanup`) + FE(`dirty_count === 0 && eligibleForMerge`) 이중 가드.
7. **`F-INV-07` (6단계 `PR(일반 PR 생성 전용) → Code Review(반복 루프) → Cleanup(3-Way 정리)` & 0-API URL 파싱)**: 6단계(`plan→build→self_review→pr→code_review→cleanup`) 체계에서 Stage 4 `pr`은 1클릭 일반(Ready for Review) `gh pr create` 생성(`--draft`/`-d` 금지, `note = "creating_pr"` 비게이트 가드 + 선택적 로컬 `PR 본문 미리 작성`)만 담당하고 리뷰어 지정을 섞지 않으며, `extractPrUrlFromPreviewLines`로 PR 감지 시 즉시 `pr(Done) → code_review(Active)`로 자동 전이. Stage 5 `code_review`는 `review_tracker`(라운드·요청·피드백·반영·50건 FIFO)와 3단계 반복 루프(`① 리뷰 요청 → ② 지적사항 수정 → ③ 재리뷰 요청 ↻`)로 반복 리뷰를 트래킹하고, GitHub 머지 감지 또는 1클릭 전환으로 Stage 6 `cleanup`으로 진입; 구 6단계(`pr_fix`/`merge`) 및 5단계(`pr`+`pr_number`) JSON/아카이브는 `normalize_legacy_stage_map`으로 무손실 정규화.
8. **`F-INV-08` (`ci_only` & 스킬 존중)**: `ci_only` 시 로컬 전체 빌드 금지 프롬프트 + `[로컬 검증 실행]` 숨김; `flow_plan_skill`/`flow_review_skill` 및 레포 기본 스킬 우선 존중 + `.jjdr-flow/*.md` 산출물 강제.
9. **`F-INV-09` (실행 중 `waiting_for_answer`/ActionGate 비오염 · 확인 유예 · 누락 복구·좌/우 동기화)**: `apply_stage_doc_check`는 읽기 전용(`allow_mark_waiting=false`)·`ai_running=true`에서 `waiting_for_answer` 및 ActionGate `AwaitingApproval` 오염을 차단하고 `ai_running` 복귀 시 stale `waiting_for_answer`/ActionGate `AwaitingApproval`을 즉시 소거·`Active`로 복귀(3초 부팅 유예·1.5초 NTFS 관용 유지); `resolveFlowChipSummary`는 `isAiRunning` 최우선 + `flowLiveness.ts` 워크트리 전체 O(1) 생존 마스크 + `hasLiveAiSession===false` `"warn"` 중단 표기 + `omitPrPrefix` `#PR` 중복 제거 + `"계획 확인"` 명확화; `useFlowSync`는 ActionGate `needs_you→idle` 차단+확인 유예 타이머 및 `doc_gate` 800ms 재확인 후 보수적 1회 `Auto-Nudge`(`SyncStageDoc`), `decision_hero` 4초 포그라운드 안전 폴링, 1클릭 `SyncStageDoc`/직접작성/0-Git 후보 마크다운 가져오기, `dirty_count>0` 좌/우 불일치 배너 및 스테퍼(Worktree명 우선+Goal 일부·한국어 상태 툴팁) `[완료로 맞추고 이동]` 제공.
10. **`F-INV-10` (Zen ↔ Flow `Alt+W` 왕복 · 상시 무중복 통합 & 무조건 `Alt+W` 진입)**: Zen Inbox 도장 대기 Flow 카드 자동 `Alt+W` 오픈(`permission` 승인은 Pebble Slip 유지), `zenAutoOpenedStamps`(200 상한, `Ctrl+N` 명시 순환 시 `clearZenAutoOpened` 허용) + `cleanupFlowWorkspaceOnDocSplitExit`로 이탈 시 원자 정리 및 재오픈 루프 차단, 좌측 결재/우측 입력·재개 시 자동 결재+Zen 복귀; Zen Time to Chill(Default `ZenChillClassicFlows` · Scenic 12-col 덱/Ambient 칩)은 모든 활성 Flow를 삭제 전까지 상시 표시하며 **Worktree명 우선+남는 공간 Goal 일부(`goalPreview`)** 표기·`cleanup_ready` 녹색 우선·`teamEnabled` 리뷰어 지정 가드·Scenic `<ZenSessionLiveDigest />` 실시간 갱신을 유지하고 리뷰·작업을 Flow 행/카드에 통합(Outgoing/Working 중복 0%), Dispatch(`<FlowStageChip />`)·`Ctrl+N`·Time to Chill·팝오버 어디서든 Flow 선택 시 무조건 `Alt+W` 오픈.
11. **`F-INV-11` (세션 기본값 & 스킵 보존)**: 기본 `same_session` + 선택적 새/타 AI 세션; 스킵 시 `Done` 보존, 후진 이동 시 기존 문서 메타 보존.
12. **`F-INV-12` (Stage 6 PR 폴더 번들 · Teardown 영구 아카이브 & 원자 정리)**: Stage 6 `cleanup`은 `<repo>/docs/pr-archive/<PR-N_slug>/` 선택 산출물+0-AI `README.md` 저장, 영구 아카이브(Worktree 삭제 시 중복 스냅샷 차단), 3-Way 정리(`Worktree 삭제`/`Flow만 종료·Worktree 유지`/`문서만 정리`) 지원; 단건/일괄 Teardown 직전 `%APPDATA%/jjdr/flow-archive/` 보관(100/프로젝트·400/전체 FIFO), `cleanupUiForRemovedWorktrees`가 `Alt+W` 닫힘·`removeFlow`·Zen 복귀 원자 처리.
13. **`F-INV-13` (성능·유계·Zero-Blur·900줄)**: 비-Flow O(1) `null` 0-cost, `MAX_TRACKED_FLOWS=300`·`MAX_TRACKED_BUCKETS=400`·`MAX_FLOW_REVIEW_EVENTS=50`, `strictDirs` O(1) 구독, `.jjdr-flow-beam` 절전, Zero-Blur, 전 파일 `<= 900`줄.
14. **`F-INV-14` (Luxury Minimal 비퇴행 & 4단 `Esc`)**: 마스코트·원형 스피너·중복 단계 트랙·`LIVE TELEMETRY` 재도입 금지, `handleDocSplitEscape` 4단 우선순위 유지.
15. **`F-INV-15` (프리셋·레거시 6/5단계 하위 호환)**: `FlowState.preset` 및 `FlowState.review_tracker` `#[serde(default)]`, 구 6단계(`pr_fix`/`merge`) serde alias 및 5단계(`pr`+`pr_number`) `normalize_legacy_stage_map` 무손실 호환 유지, `hotfix`는 Build 주 CTA를 1클릭 `PR 생성 (Hotfix)`로 승격(+ `PR 본문 미리 작성` 보조)하되 `Done` 리뷰 보존.
16. **`F-INV-16` (중단 복구 · Stage 5 반복 코드리뷰 워크스페이스 & Stage 6 마무리)**: `hasLiveAiSession === false` `active` 단계(Stage 1~4)는 `working_hero` 고착 대신 `[▶ 이어서 진행]` 복구 스트립 제공(장기 체류 Stage 5 `code_review`·Stage 6 `cleanup`은 오탐 중단 경고 비노출 및 `explicitDocPreview` 전까지 `markdown_viewer` 자동 탈취 차단); `FlowCodeReviewWorkspace` + `FlowPrReviewPanel`이 Stage 5에서 O(1) 구독으로 3단계 반복 루프(`resolveCodeReviewLoopPhase`)·활성 다음 단계 `Ctrl+Enter` 승격·적용 중인 지적사항 수정 스킬 배지+1클릭 설정·`FlowPromptKind::CodeReviewFix` 다회차 스킬 실행·접이식 1줄 추가 메모·`FlowQuickReviewerBanner`·`FlowRerequestPanel`·통합 접이식 라운드 요약/이력 바를 완결.
17. **`F-INV-17` (Capability 기반 Stage Registry · 동적 파이프라인 · Rust↔TS 계약)**: 모든 단계 메타·문서 역할(`FlowDocRole`)·행동 성질(`FlowStageKind`/Capabilities)·프리셋 스킵 목록은 Rust `flow/registry.rs`와 TS `utils/flowRegistry.ts` 단일 진실 공급원에서 선언하며 `flowRegistry.test.ts`가 1:1 드리프트를 자동 차단; `FlowState.pipeline` (`#[serde(default)]`)·`inspectFlowStageDoc`·`PromptContext.stage_skills` 확장 훅 및 동적 `STAGE 0N` 순번 계산을 유지해 중간 단계 삽입 시 기존 엔진/UI 하드코딩 누적을 차단.
18. **`F-INV-18` (프로젝트별 동적 커스텀 단계 & 사내 스킬 체인 통합)**: `FlowStageId::Custom` (`c_*`, 최대 8개)·`c-*.md` 화이트리스트·앵커 규칙(`plan` 시작·`cleanup` 종료·`pr < code_review`)을 Rust/TS 양쪽에서 강제하고, `ProjectModal` 부분 편집 시 기존 Flow 설정을 보존; 레포 스킬 자동 탐색(0-Git, 최대 64개·2KB), 명시적 스킬 지정 시 **Skill-First 슬림 래퍼 + Stage Boundary Guard(사람 결재 대기 강제)** + 2-Way 호출(`prompt` 기본 / `direct_slash` 옵트인)을 적용하며, 모든 UI는 `getFlowStageDescriptor(stage, flow)`(`WeakMap` O(1))로 조회하고 `FlowPipelineConfigModal`은 `React.lazy`·`z-[60]`·Zero-Blur를 준수.

---

## 3. Flow 변경 시 필수 검증 & 영구 자동 동기화 규칙
- [ ] **회귀 게이트**: `npm run check:flow` ALL PASS (UI/파일 변경 시 `npm run check:perf`, `npm run check:map`, `npm run build` 병행)
- [ ] **자동 문서 동기화 (필수)**: Flow 시나리오·규칙·엣지케이스·프리셋·UI를 추가하거나 수정할 때마다 **반드시** [docs/FLOW_DEVELOPMENT_MODE_SPEC.md](../docs/FLOW_DEVELOPMENT_MODE_SPEC.md), 본 파일(`important/flow_guardrails.md`), [docs/app_map/flow.md](../docs/app_map/flow.md), [docs/UI_SCENARIOS.md](../docs/UI_SCENARIOS.md), 그리고 회귀 테스트를 함께 갱신하고 형님께 변경 내용을 보고하세요.
