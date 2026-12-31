# JJDR Flow 개발 모드(AIDLC) 시나리오 · 요구사항 · 불변식 마스터 지침 (`FLOW_DEVELOPMENT_MODE_SPEC.md`)

> **Tier 1 상시 요약 (자동 숙지)**: [important/flow_guardrails.md](../important/flow_guardrails.md) · **원클릭 회귀 게이트**: `npm run check:flow`
> **연계 SSOT**: 사용자 UX 시나리오 [UI_SCENARIOS.md](UI_SCENARIOS.md) (`S10-1`~`S10-5`) · 파일/Export 맵 [flow.md](app_map/flow.md) · 테스트 매트릭스 [TEST_COVERAGE_MATRIX.md](TEST_COVERAGE_MATRIX.md) · 성능 규칙 [important/performance_guidelines.md](../important/performance_guidelines.md) · 리뷰 불변식 [REVIEW_SYSTEM_INVARIANTS.md](REVIEW_SYSTEM_INVARIANTS.md)
> **영구 문서 원칙**: 파일명에 `plan`을 넣지 않아 7일 경과 아카이브(`scripts/archive-old-plans.mjs`) 대상에서 영구 제외됩니다. Flow 기능을 확장·수정·버그 픽스할 때마다 **반드시 이 문서의 해당 불변식/시나리오, `important/flow_guardrails.md`, 그리고 자동 회귀 테스트(`npm run check:flow`)를 함께 업데이트**하세요.

---

## 0. 문서 경계 (Anti-Overlap Contract) & 부분 읽기 라우팅

이 문서는 `UI_SCENARIOS.md`나 `docs/app_map/flow.md`와 파일 목록을 중복 나열하지 않고, 오직 **Flow 개발 모드의 철학·End-to-End 시나리오(`F1`~`F9`)·상태 전이 진리표·18대 절대 불변식(`F-INV-01`~`F-INV-18`)·실전 장애 교훈(Pitfalls)·테스트 1:1 매핑·확장형 아키텍처 & 새 단계 추가 가이드**만 관리합니다.

| 수정 대상 경로 | 먼저 읽을 섹션 |
| :--- | :---: |
| `src-tauri/src/flow/{mod,custom,skills,registry,machine,storage,archive,review_tracker,cleanup}.rs`, `commands/flow.rs` | **섹션 2 · 3 (`F-INV-01`, `06`, `07`, `09`, `11`, `12`, `15`, `17`, `18`)** |
| `src-tauri/src/flow/prompts.rs`, `ProjectAdvancedSection.tsx`, `FlowPipelineConfigModal.tsx` | **섹션 3 (`F-INV-05`, `08`, `15`, `17`, `18`)** |
| `src/utils/{flowRegistry,flowPipelineConfig,flowGateResolver,flowMachine,flowViewState,flowSyncHelpers,flowPaneDispatchHelpers,flowCleanupSummary}.ts`, `src/hooks/{useFlowDispatchHandoff,useFlowStageDocSync}.ts` | **섹션 2 · 3 (`F-INV-03`, `06`, `07`, `15`, `16`, `17`, `18`)** |
| `src/utils/{flowWorkspace,docSplitWorkspace,teardownUiCleanup}.ts`, `src/store/useFlowStore.ts`, `src/hooks/useFlowSync.ts` | **섹션 2 · 3 (`F-INV-02`, `04`, `05`, `06`, `07`, `10`, `12`, `13`, `18`)** |
| `src/components/flow/*.{ts,tsx}`, `src/hooks/useFlowPaneActions.ts`, `CreateWorktreeModal.tsx`, `ZenModeView.tsx` | **섹션 1 · 2 · 3 · 6 (`F-INV-02`, `03`, `04`, `10`, `13`, `14`, `15`, `16`, `17`, `18`)** |

---

## 섹션 1 · 설계 철학 & Luxury Minimal UX 규격

JJDR Flow 개발 모드는 단순한 체크리스트 흉내가 아니라 **실제 개발 전 과정을 물 흐르듯(Effortless) 이어 주며 정신력 소모를 최소화**하는 경량 AIDLC 오케스트레이터입니다.

1. **물 흐르듯한 진입과 진행 (Zero Friction)**:
   - Worktree 생성 시점에는 브랜치와 AI만 고르고 즉시 생성(0ms 모달 닫힘) → 생성 직후 자동으로 `Alt+W` 좌측 Step 1 목표 입력 화면이 열려 바로 일을 시작합니다.
   - 각 단계 완료 시 다음 선택지(승인/수정/스킵/편집)가 문서 상단 배너 또는 좌측 중앙 대형 카드로 명료하게 나타나며, `Ctrl+Enter` 1회로 도장 결재 및 다음 단계 지시가 즉시 전달됩니다.
2. **진지하고 고급스러운 미니멀 아키텍처 UI (`Quiet Architectural Rail`, `F-INV-14`)**:
   - **금지 요소**: 캐릭터/몬스터 아바타·페르소나 이름, 깨지거나 촌스러운 원형 회전 스피너(`jjdr-run-spinner`), 카드 내부 중복 단계 진행 트랙, 우측 XTerm과 중복되는 `LIVE TELEMETRY` 미러 박스, 문서 결재 바 이모지(`📋`/`🔍`/`🚀`), 모든 `blur`/`backdrop-filter`/`drop-shadow`.
   - **통일된 Quiet Architectural Rail 언어**: 상단 스테퍼(`FlowStepperHeader`)와 Glance(`FlowGlanceStrip`)가 공용 `FlowStepRail`(연결형 세그먼트 바·AI 실행 중 `.jjdr-flow-beam`·본진 `current` vs 과거 열람 `viewing` 시각 분리)을 공유하고, 문서 결재 바(`FlowGateActionBar`)·중앙 카드(`FlowWorkingHero`+O(1) 1줄 `<ZenSessionLiveDigest>`, `FlowDecisionHeroCard`, `FlowPlanGoalCard`+`FlowPresetLiveRail`, `FlowCleanupWorkspace`+3-Way 세그먼트/접이식 세부 설정)는 2px 상단 그라데이션 헤어라인·미세 좌상단 라디얼 틴트·모노스페이스 단계 코드로 100% 통일하며, 외부 Flow 카드(`FlowPipelineMiniDots` 2.2x 활성 캡슐 세그먼트, `FlowStageChip` 3px 마이크로 바, `FlowHeaderPill` 분수+GPU `scaleX` 헤어라인+Autopilot `<Zap>`)까지 동일한 공간 진행 언어로 연결합니다.
3. **강제 없는 유연함 (Always Skippable)**:
   - 6단계(`Plan → Build → Self-Review → PR → Code Review → Cleanup`)가 기본입니다. Stage 4 `PR`은 **오직 PR 생성(`gh pr create`)까지만** 담당하며, PR URL 감지 즉시 장기 반복 리뷰 전용 Stage 5 `Code Review`로 자동 전환됩니다. 리뷰와 머지(GitHub 직접 머지 포함)가 끝나면 Stage 6 `Cleanup(정리)`에서 PR 단위 문서 폴더 저장·영구 아카이브·Worktree 삭제/유지 등 마무리 작업을 자유롭게 선택합니다. 사내 대형 프로젝트(CI 의존)나 핫픽스 상황을 위해 **모든 단계에서 1클릭 스킵**과 **작업 성격별 프리셋(`Full 6단계` / `Hotfix` / `문서·리팩토링`)**을 제공합니다.

---

## 섹션 2 · End-to-End 시나리오 매트릭스 (`F1` ~ `F9`)

| ID | 시나리오 | 핵심 흐름 | 보장해야 할 UX/시스템 결과 |
| :---: | :--- | :--- | :--- |
| **`F1`** | Worktree Flow 생성 & 프리셋 목표 시작 | `CreateWorktreeModal(Flow)` → 브랜치/AI 선택 → 생성 완료 → `Alt+W` `FlowPlanGoalCard` 자동 진입 → 프리셋(`Full`/`Hotfix`/`문서·리팩토링`) & 목표 입력 → `Ctrl+Enter` | 0ms 모달 닫힘 · `.git/info/exclude` 자동 격리 · 우측 AI 세션 즉시 부착 · `Trust Folder` 자동 해제 후 `01-plan.md` 작성 시작 · 프레임 1부터 `FlowWorkingHero` |
| **`F2`** | 계획서 결재 · 수정 · 직접 편집 · 승인→구현 | AI가 `01-plan.md` 작성 완료 → 자동 마크다운 열람 + 상단 `FlowGateActionBar` → `[승인 → 구현 시작]` (또는 `[수정 요청]`/`[직접 편집]`/`[계획 스킵]`) | 중간 `"구현이 완료되었습니다"` 깜빡임 0 · `[같은 세션 ▾]`(기본 같은 세션 / 새 세션 / 타 AI 교차 실행) 선택 가능 · 수정 요청 즉시 `FlowWorkingHero` 전환 |
| **`F3`** | 구현 & CI 의존(`ci_only`) 정책 / 계획서 잠깐 보기 | Build 진행 중 `FlowWorkingHero` 표시 → `[계획서 보기]`로 승인된 `01-plan.md` 열람 가능(AI 실행 중 상단 승인 잠금) → 완료 시 `FlowDecisionHeroCard` | `ci_only` 프로젝트는 로컬 전체 빌드 금지 프롬프트 주입 + `[로컬 검증 실행]` 숨김 · 수동 스킵으로 들어온 `build(active)`는 `"구현을 진행할 준비가 되었습니다"` 문구 구분 |
| **`F4`** | 자체 리뷰 (`CLEAN` / `NEEDS_FIX`) & 즉석 스킵 | `02-self-review.md` 작성 완료 → `NEEDS_FIX`면 `[지적 사항 반영하기]` 우선 + `[무시하고 바로 PR 생성]`, `CLEAN`이면 1클릭 `[PR 생성]` 우선 + `[PR 초안 먼저 작성]` 보조 | Build 직후 미커밋 0-커밋 브랜치에서 `is_merged` 오탐으로 `Merge` 점프 절대 불가 · 프로젝트/레포 자체 리뷰 스킬 우선 존중 |
| **`F5`** | 4단계 `PR` 1클릭 생성 전용(`gh pr create`) · 선택적 초안 · 0-API URL 감지 | 4단계 `PR`에서 1클릭 `[PR 생성]`(Draft 토글 가능, 필요 시 `[PR 초안 먼저 작성]`으로 `03-pr-draft.md` 선검토) → `STAGE 04 · CREATING PR` 표시 → 터미널 출력 PR URL 즉시 파싱 후 `pr(Done) → code_review(Active)` 자동 전이 | 4단계에는 리뷰어 지정·피드백 문구 0% 노출(`"PR 피드백을 반영하고 있습니다"` 절대 미표시) · PR 생성 직후 AI가 마무리 중이면 Stage 5에서 `"PR #N 생성을 마무리하고 있습니다"`(`finishing_create`)로 정확 표시 · `03-pr-draft.md` 저장 시 초안 게이트 재루프 0 |
| **`F6`** | 5단계 `Code Review` 장기 반복 리뷰 트래킹 (`리뷰어 지정 → 피드백 → AI 수정 → 리뷰어별 등급 지정 재요청`) | `FlowCodeReviewWorkspace`에서 `[리뷰어 지정]`(`ReviewerPickerModal` — 리뷰어별 개별 `고급/중급/하급` 지정 + ★ 즐겨찾기) → 반복 리뷰 라운드(`review_tracker`: 라운드·요청·피드백·반영 카운트 + 접이식 타임라인 + `04-pr-log.md` 토글) → `[지적사항 AI 수정 시작]` → `[재리뷰 요청하기]`(`FlowRerequestPanel`에서 대상 리뷰어 변경·추가, 이전 라운드 개별 등급 자동 복원, 상단 일괄 적용 및 리뷰어별 `고급/중급/하급` 개별 지정 후 요청, 15초 개별 등급 보존 `[강제 재요청]`) → GitHub 머지 또는 `[정리 단계로 이동 →]` | 며칠~몇 주 걸리는 코드 리뷰를 `2일차` 경과 배지와 깔끔한 메트릭/타임라인으로 혼잡 없이 트래킹 · 리뷰어별 개별 모델 등급 지정 · 마지막 모델 등급 자동 기억 · AI 세션 미실행 상태에서도 오탐 중단 경고 0 · `explicitDocPreview` 전까지 `04-pr-log.md`가 워크스페이스를 탈취하지 않음 |
| **`F7`** | 6단계 `Cleanup(정리)` 커스터마이징 마무리 허브 & `FlowArchiveModal` | GitHub 머지 감지(+ `dirty_count === 0`) 또는 수동 진입으로 `FlowCleanupWorkspace` 열림 → 메인 레포 `<repo>/docs/pr-archive/<PR-N_slug>/` 선택 산출물+0-AI `README.md` 내보내기 · 영구 아카이브(Worktree 삭제 시 중복 방지) · 3-Way 정리(`Worktree 삭제`+브랜치/Dirty Force / `Flow만 종료·Worktree 유지` / `문서만 정리`) · `[PR 완료 요약 복사]` · 선택적 `[AI 회고 요약 생성 (05-summary.md)]` | 유저가 GitHub에서 직접 머지해도 자연스럽게 산출물 정리·폴더 보관·워크트리 정리를 선택 완료 · `Ctrl+K`/Recap에서 `React.lazy` `<FlowArchiveModal>` 열람 · 활성 `Alt+W` 원자 정리 |
| **`F8`** | Zen Mode ↔ Flow `Alt+W` 무결점 왕복 & 상시 통합 | Zen Inbox 도장 대기 Flow 카드 `Alt+W` 자동 오픈(`permission`은 Pebble Slip 유지) · Time to Chill(Default/Scenic)에 생성~삭제 전 수명주기 Flow 상시 표시 + 리뷰/작업 무중복 통합 · Dispatch `<FlowStageChip />` · Zen 내 모든 Flow 클릭/`Ctrl+N` 진입 시 무조건 `Alt+W` 오픈 → 좌측 다음 단계 실행 또는 우측 AI 입력/작업 재개 시 자동 결재 + Zen Inbox 복귀 | `zenAutoOpenedStamps`로 `Esc` 이탈 후 무한 재오픈 차단(`Ctrl+N` 명시 순환 시 `clearZenAutoOpened` 허용) · Default `ZenChillClassicFlows` / Scenic 12-col 통합 덱 & Ambient `Flows` 칩에서 리뷰·작업 중복 0% |
| **`F9`** | 단발성 Worktree 중간 승격 · 중단된 `active` Flow 원클릭 복구 | 일반 Worktree 우클릭/`Ctrl+K` `Flow 모드로 전환` → 즉시 Flow 승격; 앱 재실행 등으로 AI 세션이 종료된 `active` 단계 진입 시 `[▶ 이어서 진행]` 복구 스트립 노출 | 죽은 AI 세션에서 `FlowWorkingHero` 영구 무한 대기 0 · 1클릭으로 새 AI 세션 자동 기동 및 현재 단계 이어가기 |

---

## 섹션 3 · 절대 깨지면 안 되는 18대 불변식 (`F-INV-01` ~ `F-INV-18`)

### `F-INV-01` · Git 0% 무오염 격리 & 보안 화이트리스트 (`storage.rs`)
- `.jjdr-flow/`는 순수 파일시스템 `commondir` 파싱과 raw-bytes 읽기로 `<common-git-dir>/info/exclude`에만 멱등 등록합니다(비-UTF-8 기존 항목 무손실 보존).
- **절대 `.gitignore`를 생성·수정하지 않으며**, 메인 레포와 링크드 Worktree 모두 `git status --porcelain`이 100% 클린해야 합니다.
- 모든 쓰기 IPC 커맨드는 worktree별 32-stripe 뮤텍스(`with_worktree_lock`)로 직렬화하고, `write_atomic`은 기존 파일 사전 삭제 없이 NTFS 안전 백오프 `rename`을 수행합니다.
- 문서 저장·내보내기·아카이브 읽기는 `ALLOWED_FLOW_DOC_FILES` 화이트리스트와 `MAX_FLOW_DOC_BYTES = 1 MiB` 상한을 강제하며(`append_pr_log`는 UTF-8 `is_char_boundary` 안전 절삭), `prompt-latest.md`는 `docs/` 내보내기·아카이브 읽기에서 차단하고 `canonicalize` 기반 경로 탈출(`../`)을 거부합니다.

### `F-INV-02` · Worktree 생성과 Step 1 목표 분리 · 비침투 스마트 자동 오픈 & 즉시 우측 부착 (`CreateWorktreeModal.tsx`, `flowCreateAutoOpen.ts`, `flowWorkspace.ts`)
- `CreateWorktreeModal` Flow 모드에서는 브랜치·AI만 선택하고 목표(Goal)를 사전 입력받지 않습니다.
- 생성 직후 `flow.json`은 `plan(pending)`으로 초기화됩니다. 완료 시점에 `shouldAutoOpenCreatedFlowWorkspace`로 현재 유저 컨텍스트(기존 `docTerminalSplitMode` 열림, 블로킹 모달, 컴패니언, 타 뷰/타 카드 이동, 대기 중 터미널 제출, 일반 입력창 타이핑 등)를 검사해 **다른 작업 중이면 절대 화면을 강탈하지 않고 `[Flow 열기]` 클릭형 액션 토스트(7초)로 백그라운드 준비 완료만 안내**합니다.
- 방해 작업 없이 대기 중일 때는 `openFlowWorkspace`로 즉시 진입하며, 80ms `dashboardWorker` 틱이 돌기 전이라도 명시적 `address`와 raw `terminals` 맵 폴백으로 우측 터미널을 **즉시 부착**해야 합니다.

### `F-INV-03` · 전 단계 스무스 전환 & 중간 상태 깜빡임 0 (`flowViewState.ts`, `useFlowDispatchHandoff.ts`, `FlowLeftPaneShell.tsx`)
- 프롬프트 발송 후 `herdr-core`가 `working`으로 전환되기까지의 150ms~2.5초 공백을 막기 위해, **모든 AI 발송 핸들러는 `upsertFlow`/`setViewingFlowStage` 직전에 `beginDispatchHandoff()`(`DISPATCH_HANDOFF_GRACE_MS = 6_000`)를 호출**하고 발송 완료 시 6초를 재무장합니다(`isAiRunning=true`, 탭 전환, 워크트리 변경, 오류, 언마운트 시 즉시 해제).
- `resolveFlowPaneMode`는 `isAiRunning || dispatchPending || waitingForDocCreation`을 기존 마크다운·결정 카드보다 우선시합니다.
- `FlowDecisionHeroCard`의 `build` 단계는 `stages.build.status`가 `awaiting_approval` 또는 `done`일 때만 `"구현이 완료되었습니다"`를 표시하고, `active`일 때는 `"구현을 진행할 준비가 되었습니다"`로 분기합니다.
- `FlowWorkingHero`의 Stage 4 `pr`는 `prWorkingMode === "drafting"`이면 `STAGE 04 · PR DRAFT` `"PR 초안을 작성하고 있습니다"`, 그 외에는 항상 `STAGE 04 · CREATING PR` `"PR을 생성하고 있습니다"`(`[문서 확인]` 숨김)만 표시하며 **절대 `"PR 피드백을 반영하고 있습니다"`를 표시하지 않습니다**.
- Stage 5 `code_review`의 `FlowWorkingHero`는 `prWorkingMode === "finishing_create"`(PR URL 감지 직후 AI가 응답 마무리 중)이면 `"PR #N 생성을 마무리하고 있습니다"`, `"feedback"`이면 `"PR #N 피드백을 반영하고 있습니다"`, `"general"`이면 `"PR #N 작업을 진행하고 있습니다"`로 분기하며, Stage 6 `cleanup`은 `"PR 회고 요약을 작성하고 있습니다"`를 표시합니다.

### `F-INV-04` · AI 실행 중 잠금 · 단조 문서 동기화 · `Alt+W` 자동 시딩 (`FlowLeftPaneShell.tsx`, `docSplitWorkspace.ts`, `flowWorkspace.ts`)
- AI 실행 중(`isAiRunning || dispatchPending`)에는 `FlowGateActionBar`의 다음 단계 승인 버튼과 `Ctrl+Enter`를 전면 잠급니다.
- `syncFlowStageDocInLeftPane`는 단조 세대 카운터(`flowDocSyncGen`)로 느린 이전 비동기 응답이 최신 문서를 덮어쓰지 못하게 방어합니다.
- 일반 `Alt+W` 토글(`toggleDocTerminalSplitMode`)과 `FlowLeftPaneShell` 마운트 양쪽에서 `activeFlowWorkspace`를 자동 시딩하며, 2.5초 안전 폴링은 `paneMode === "working_hero" && !isAiRunning && !dispatchPending && Boolean(currentDocFilename)` 및 포그라운드 상태일 때만 동작합니다.

### `F-INV-05` · `Trust Folder` 자동 해제 · 1줄 참조 전달 · Codex 2중 엔터 제출 보증 (`prompts.rs`, `codex_submit.rs`, `flowWorkspace.ts`, `aiSubmitGuard.ts`)
- 상세 지시문은 `.jjdr-flow/prompt-latest.md`에 원자 저장하고 터미널에는 1줄 참조(`Read .jjdr-flow/prompt-latest.md (<stage>)...`)만 전송합니다.
- 전송 전 `isTrustFolderPromptVisible`로 초기 `Trust this folder?` 대화상자를 감지하면(명시적 보안 경고 `isExplicitSecurityWarning` 및 일반 산문은 제외) `Enter`를 선행 전송하고 `requestPreviewRefresh`와 함께 600ms~2.6s 해제를 확인한 뒤 본 프롬프트를 전달합니다.
- 부착된 live Codex 세션은 `send_terminal_text`가 `codex_submit::send_codex_attached_prompt_with_enter`로 Bracketed Paste 전송 → `input_write_lock` 해제 후 `220ms` → `Right(\x1b[C)` → 락 해제 `120ms` → 단독 `\r` 제출을 수행해 Windows ConPTY `PasteBurst` 개행 흡수를 1차 원천 차단하며, 전 AI CLI 경로(`dispatchQuickReply`/`TerminalPresetBar`)는 `read_terminal_screen_tail`(하단 빈 줄 제거 원본 화면 프로브) + `codex-cli 0.180.0` 푸터 스킵 + stale 프리뷰 차단 + 멀티라인 래핑 입력창 감지를 갖춘 `aiSubmitGuard` → `submit_ai_terminal_enter`(Codex `Right→90ms→\r`, 타 AI 단독 `\r`)로 최대 2회 조건부 후속 Enter를 보증합니다.

### `F-INV-06` · 0-커밋/미커밋 브랜치 `is_merged` 오탐 이중 차단 (`flow/mod.rs`, `flowViewState.ts`, `useFlowSync.ts`)
- `git branch --merged`는 0-커밋 신규 브랜치나 미커밋 수정 상태에서도 `is_merged = true`를 반환합니다.
- **Rust(`sync_pr_and_merge`)**: `(has_pr && current_stage >= Pr) || current_stage == Cleanup`일 때만 머지 승격 허용.
- **Frontend(`isEligibleForPassiveFlowMerge`)**: `isMerged && dirtyCount === 0 && (stage === "cleanup" || (prNumber !== null && (stage === "pr" || stage === "code_review")))`일 때만 `isMerged = true` 전달.

### `F-INV-07` · 6단계 `PR(생성 전용) → Code Review(트래킹) → Cleanup(정리)` · 비게이트 가드 & 0-API PR URL 파싱 (`flow/mod.rs`, `review_tracker.rs`, `flowMachine.ts`, `flowViewState.ts`, `useFlowSync.ts`)
- 6단계(`plan → build → self_review → pr → code_review → cleanup`) 체계에서 Stage 4 `pr`은 오직 1클릭 `create_pr`(`promptKind: "pr_create"`, `targetStage: "pr"`) 및 선택적 `PR 초안 먼저 작성`(`pr_draft`)만 담당하며 리뷰어 지정 UI를 노출하지 않습니다.
- `flow_prepare_stage_prompt`가 `PrCreate` 실행 시 `stages.pr.note = Some("creating_pr")`를 기록하고, `apply_stage_doc_check`는 `Pr(creating_pr | pr_number.is_some())`, `CodeReview`, `Cleanup`에서 `AwaitingApproval` 자동 전이를 억제합니다.
- `useFlowSync`는 `extractPrUrlFromPreviewLines`로 터미널 최근 25줄에서 GitHub/GHE `/pull/<N>` URL을 0-API로 즉시 추출해 `pr_number`/`pr_url`을 반영하고 `Pr(Done) → CodeReview(Active)`로 자동 전이하며, `authoredReviews` 기반 피드백·승인·외부 요청을 `flowRecordReviewEvent`로 유계(50건 FIFO) 기록합니다.
- 구 6단계(`pr_fix`/`merge`) JSON/아카이브는 serde alias로, 최근 5단계(`pr`+`pr_number`, `code_review` 부재) JSON/아카이브는 `normalize_legacy_stage_map`으로 6단계에 무손실 정규화합니다.

### `F-INV-08` · `ci_only` 빌드 정책 & 프로젝트/레포 스킬 우선 존중 (`prompts.rs`, `flowMachine.ts`)
- `build_policy === "ci_only"` 프로젝트는 Build/SelfReview/SelfReviewFix 프롬프트에 로컬 전체 빌드 금지 가드레일을 주입하고 `verify_command` 노출 및 UI `[로컬 검증 실행]` 버튼을 숨깁니다.
- 프로젝트별 `flow_plan_skill`/`flow_review_skill`이 지정되면 최우선 호출하도록 주입하며, 미지정 시에도 `.agents/skills/`, `.claude/skills/`, `CLAUDE.md`, `AGENTS.md`를 우선 따르면서 `.jjdr-flow/*.md` 산출물 생성을 보장합니다.

### `F-INV-09` · 문서 체크 3초 부팅 유예 · ActionGate 조기 완료 차단 & 자동 복귀 · 실행 중 최우선 표시 (`flow/machine.rs`, `flow/doc_recovery.rs`, `flowLiveness.ts`, `flowSyncHelpers.ts`, `flowArtifactRecovery.ts`, `useFlowSync.ts`, `useFlowStageDocSync.ts`, `FlowDecisionHeroCard.tsx`, `FlowStepperHeader.tsx`)
- `FlowState::apply_stage_doc_check`는 **읽기 전용 조회(`allow_mark_waiting=false`)·AI 실행 중(`ai_running=true`)에는 절대 `waiting_for_answer = true`나 ActionGate `AwaitingApproval`을 설정하지 않으며**, `ai_running=true` 감지 시 stale `waiting_for_answer`와 stale ActionGate `AwaitingApproval`을 즉시 소거·`Active`로 자동 복귀합니다. 3초 부팅 유예와 Windows NTFS 1.5초 mtime 관용, `Plan` 외 stale `waiting_for_answer` 소거를 유지합니다.
- `resolveFlowChipSummary(flow, { isAiRunning, hasLiveAiSession, omitPrPrefix })`는 AI 실행 중 stale `awaiting_approval`/`waiting_for_answer`보다 실행 중(`"구현 중"`/`"계획 중"`, `run`)을 최우선 표시하며, `flowLiveness.ts`(`WeakMap` O(1) 워크트리 전체 AI 생존 마스크)를 전 Flow 칩/필/배너/스트립이 공유하고, 인접 `#PR` 배지 존재 시 `omitPrPrefix`로 중복 `#PR` 표기를 억제하며, 실제 대기 시 모호한 `"계획?"` 대신 `"계획 확인"`/`"계획 확인 필요"`를 표시합니다.
- `useFlowSync`는 `shouldSyncRunningFlowStage`로 실행 중 stale 상태를 자동 치유하고, ActionGate(`build`)는 `needs_you → idle` 권한 승인 전이를 무시하며 확인 유예(250ms/1.2~2.5s) 후 재검증 시에만 `markWaitingIfMissing: true`로 완료 처리합니다. `useFlowStageDocSync`의 `isAiRunning` 에지 ref는 `(worktreePath, viewingStage)` 단위로 스코핑하고 ActionGate를 제외합니다. `doc_gate`는 800ms NTFS flush 유예 재확인 후 보수적 1회 `Auto-Nudge`(`SyncStageDoc`)와 `decision_hero` 4초 안전 폴링(`markWaitingIfMissing: false`)을 유지합니다.
- 좌측 `FlowDecisionHeroCard`는 1클릭 `[터미널 계획을 01-plan.md로 저장 요청]`(`SyncStageDoc`)·`[직접 작성/붙여넣기]`·0-Git 후보 마크다운 가져오기(`flow_find_candidate_docs`/`flow_import_stage_doc`)·`dirty_count > 0` 좌/우 불일치 감지(`[구현 단계로 동기화]`)를 제공하고, `FlowStepperHeader`는 Worktree명 우선+Goal 일부 표기·실행 중 빨간 결재 마스킹·한국어 상태 툴팁·`[완료로 맞추고 이동]`(`Done`) / `[스킵으로 이동]`(`Skipped`) 2선택지를 제공합니다.

### `F-INV-10` · Zen Mode Flow 전용 확인(도장 0%) · `Alt+W` 무결점 왕복 · 전 경로 일괄 Ack & 상시 무중복 통합 (`zenFlowRouting.ts`, `flowWorkspace.ts`, `FlowPermissionBanner.tsx`, `useFlowSync.ts`, `ZenModeView.tsx`, `useZenChillFlows.ts`, `zenChillFlows.ts`, `useZenInboxShortcuts.ts`, `useZenDispatchDrawerSync.ts`)
- `ZenModeView`는 `partitionZenInboxSessions`로 **모든 Flow 워크트리 세션을 `ZenHeroCard`(확인 도장 카드) 풀에서 원천 제외**합니다. 어떤 상황(수동 이탈·권한 요청·Autopilot·비-프롬프트 전이)에서도 Flow 워크트리에 기존 도장 카드가 뜨지 않습니다.
- `shouldFlowSessionAutoOpenInZen`이 실제 유저 확인이 필요한 Flow(`needs_you` 권한 승인·질문·오류 포함 및 유효 결재 `ready`, 단 `autopilot(running)`·6초 디스패치 유예·`plan(pending)`·`code_review(waiting_review)`·`cleanup(done)` 제외)만 `tryAutoOpenZenFlowCard`로 `Alt+W` Flow 모드로 바로 엽니다. 권한 승인 시에는 좌측 상단 `<FlowPermissionBanner />`(O(1) `selectWorktreePermissionTarget`, 평소 0-DOM)에서 1클릭 승인 → Zen 복귀가 가능합니다.
- `zenAutoOpenedStamps`(`MAX = 200`)와 `closeDocTerminalSplitMode`/`handleDocSplitEscape`의 선행 `cleanupFlowWorkspaceOnDocSplitExit(..., { suppressOtherPendingFlows: true })`로 `Esc`·`[← Inbox]` 수동 이탈 시 동일 스탬프 무한 재오픈 및 타 대기 Flow 연쇄 팝업을 차단해 Time to Chill `Flows`로 안착시킵니다(`Ctrl+N` 명시 순환 시 `clearZenAutoOpened` 허용).
- Flow 내 모든 조치(좌측 발송/전이/스킵/검증, Stage 5 리뷰어 지정·재리뷰 요청, Stage 6 `close_flow_only` 직전 및 `keep_all`, 승격, Autopilot 자동 진행)에서 `acknowledgeWorktreeFlowSessions` + `markFlowDispatched`를 호출해 Zen/Radar/Queue 이중 확인을 원천 제거합니다.
- 좌측 다음 단계/수정/검증 실행(`withFlowPaneDispatchGuard`로 우측 트리거와 경합 차단) 또는 우측 AI 터미널 프롬프트 입력(`lastTerminalSubmit`)·작업 재개(`non-working → working`, 목표 입력 중·모달 열림 중·파일 탐색/코드 뷰어 중 제외) 시 `completeZenFlowAndReturnToInbox`로 현재 턴을 즉시 결재하고 Zen Inbox로 복귀합니다.
- Zen Time to Chill(Default `ZenChillClassicFlows` · Scenic `ZenChillWorkingBoard`/`ZenScenicFlowCard`·Ambient 칩)은 모든 활성 Flow Worktree를 삭제/종료 시까지 상시 표시하며, Default `ZenChillClassicFlows`는 `'액션 필요'`/`'진행 · 대기'` 서브그룹 분할·헤더 `'액션 N'`·대기 행 톤 다운 없이 **단일 플랫 헤어라인 리스트(우선순위 정렬 유지 · 기본 8건 상한 · 상태 칩 배지로 구분)**로 렌더링합니다. **전 상태 1-Line 고정 · 좌측 단일 상태 점(중복 `projectColor` 점 제거) · 우측 고정 진행 레일(`data-flow-stage-col`: `FlowPipelineMiniDots` + 단계 배지 `shortLabel`) + 고정 폭 경과시간 슬롯**으로 모든 카드의 진행 상태를 픽셀 단위로 세로 정렬합니다. **Worktree 이름(`display_name`/브랜치)을 먼저 표시하고 남는 공간에 비실행 시 Goal 일부(`goalPreview`), AI 작업 중 시 280ms 실시간 `<ZenSessionLiveDigest />`를 인라인 표시**하며 하단 `2px` GPU `scaleX` 진행선을 `overflow-hidden isolate`로 클리핑합니다. `cleanup` 단계는 `awaiting_approval`보다 우선해 녹색 `cleanup_ready`(`머지됨 · 정리`)로 분류하고, `needs_reviewer`는 `teamEnabled && trackOutgoingPrs`에서만 노출합니다. Flow에 연결된 Outgoing PR·실행 세션을 Flow 행/카드에 통합하고 `요청한 리뷰`/`Working`에서 자동 제외해 중복 0%를 보장합니다(비-Flow 0-cost). Zen Time to Chill·`Ctrl+N`·Dispatch 클릭/`Enter`·팝오버 어디서든 Flow를 열면 무조건 `Alt+W` Flow Workspace로 진입합니다.

### `F-INV-11` · 세션 전략 기본값 & 단계 스킵 보존 규칙 (`flow/mod.rs`, `FlowGateActionBar.tsx`)
- 기본 세션 전략은 `same_session`이며, `new_session` 및 타 AI 교차 실행은 선택 옵션으로 제공합니다.
- 전진 스킵(`skip_to_stage`) 시 이미 `Done`인 단계는 절대 덮어쓰지 않고 미완료 중간 단계만 `Skipped` 마킹하며, 후진 이동 시에도 기존 문서 메타(`doc_updated_ms`/`doc_revision`)를 보존합니다.

### `F-INV-12` · Stage 6 PR 번들 내보내기 · Teardown 영구 아카이브 & 원자 UI 정리 (`cleanup.rs`, `storage.rs`, `worktrees.rs`, `teardownUiCleanup.ts`)
- Stage 6 `cleanup`은 메인 레포 `<repo_path>/docs/pr-archive/<PR-N_slug>/`에 선택한 Flow 산출물 + 0-AI 자동 `README.md`를 경로 탈출 차단(`canonicalize`)·화이트리스트·1MiB 상한 아래 안전 저장하고, Worktree 삭제(`delete_worktree`)·Flow만 종료(`close_flow_only`, symlink-safe `.jjdr-flow/` 삭제)·문서만 정리(`keep_all`) 3-Way 마무리를 제공합니다(`delete_worktree` 시 중복 영구 아카이브 생성 방지).
- 단건/일괄 Worktree Teardown 직전 `.jjdr-flow/`를 `%APPDATA%/jjdr/flow-archive/`에 스냅샷 보관하며, 프로젝트당 `100`건·전체 `400`건 FIFO 상한으로 프루닝합니다.
- `cleanupUiForRemovedWorktrees`는 활성 Flow Worktree 삭제 시 `removeFlow`, `Alt+W` 종료, 뷰어 정리, `returnToZenInbox` 복귀를 원자 처리합니다.

### `F-INV-13` · 성능 · 유계 메모리 · Zero-Blur · 900줄 상한 (`performanceContracts.test.ts`, `useFlowStore.ts`, `useFlowSync.ts`)
- 비-Flow Worktree는 모든 뷰(Radar/Glance/Zen/Header)에서 O(1) `null` 0-cost를 유지합니다.
- 유계 상한: `MAX_TRACKED_FLOWS = 300`, `MAX_ZEN_AUTO_OPENED_STAMPS = 200`, `MAX_FLOW_REVIEW_EVENTS = 50`, `useFlowSync` `MAX_TRACKED_BUCKETS = 400`.
- `src/components/flow`와 `src/hooks`는 `strictDirs` O(1) 구독 격리, Zero-Blur, 전 파일 `<= 900`줄, `.jjdr-flow-beam`의 `[data-jjdr-idle="true"]` & `prefers-reduced-motion` 일시정지, `FlowArchiveModal`/`FlowPromoteModal` `React.lazy`를 준수합니다.

### `F-INV-14` · Luxury Minimal 시각 비퇴행 & 4단 `Esc` 우선순위 (`FlowWorkingHero.tsx`, `docSplitWorkspace.ts`)
- `FlowWorkingHero`에 마스코트(`MonsterAvatar`/`workerPersona`), 원형 회전 스피너(`jjdr-run-spinner`), `LIVE TELEMETRY` 박스를 재도입하지 않습니다.
- `handleDocSplitEscape`는 ① `FlowDocEditor`/피드백 입력 닫기 → ② `CodeViewer`에서 Flow 문서 복귀 → ③ 마크다운 서브오버레이 닫기 → ④ `Alt+W` 종료(+ `returnToZenInbox` 복귀) 4단 우선순위를 유지합니다.

### `F-INV-15` · Flow 프리셋 & 레거시 6/5단계 하위 호환 (`flow/mod.rs`, `prompts.rs`, `flowMachine.ts`, `FlowPlanGoalCard.tsx`)
- `FlowState.preset`·`FlowState.review_tracker`는 `#[serde(default)]`로, 구 6단계(`pr_fix`/`merge`) serde alias 및 5단계(`pr`+`pr_number`) `normalize_legacy_stage_map`으로 기존 `flow.json` 및 아카이브와 100% 하위 호환됩니다.
- `hotfix` 프리셋은 `pending` 상태의 `self_review`를 자동 `skipped` 처리하고 Build 주 CTA를 1클릭 `PR 생성 (Hotfix)`로 승격(+ `PR 초안 먼저 작성` 보조)하되, 이미 `done`인 리뷰는 보존하며 스테퍼/보조 버튼으로 언제든 자체 리뷰를 실행할 수 있습니다.
- `refactor_docs` 프리셋은 `Plan`·`SelfReview` 프롬프트에 무동작 변경·인터페이스 호환·문서/APP_MAP 정합성 가이드를 주입합니다.

### `F-INV-16` · 중단된 `active` Flow 감지 복구 · Stage 5 장기 코드리뷰 & Stage 6 정리 (`flowViewState.ts`, `FlowCodeReviewWorkspace.tsx`, `FlowCleanupWorkspace.tsx`, `FlowPrReviewPanel.tsx`)
- `hasLiveAiSession === false`인 상태에서 `active` 단계(Stage 1~4: `plan`~`pr`)를 열면 `resolveFlowPaneMode`는 `working_hero`에 영구 고착하지 않고 `decision_hero`로 폴백하며, `isFlowStageInterrupted`가 `[▶ 이어서 진행]` 복구 스트립을 노출합니다. **장기 체류가 정상인 Stage 5 `code_review`와 Stage 6 `cleanup`은 오탐 중단 경고를 노출하지 않으며 `explicitDocPreview === true`일 때만 마크다운 뷰어로 전환합니다.**
- Stage 5 `FlowCodeReviewWorkspace`는 `FlowPrReviewPanel`(O(1) `selectWorktreeAuthoredReview`, `ReviewerPickerModal` 일원화 리뷰어 지정, 상태+모델 등급 리뷰어 칩, `[지적사항 AI 수정 시작]`, `[재리뷰 요청하기]` 인라인 `FlowRerequestPanel` 대상·리뷰어별 개별 `고급/중급/하급` 지정 + 상단 일괄 적용 + 15초 개별 등급 보존 `[강제 재요청]`), 경과 일수 배지, 접이식 타임라인 + `04-pr-log.md` 토글을 `Alt+W` 내부에서 완결합니다.
- 단발성 Worktree 승격 모달(`FlowPromoteModal`)도 프리셋(`Full`/`Hotfix`/`문서·리팩토링`) 선택과 `Ctrl+Enter` 시작을 지원합니다(메인·자동리뷰 전용 워크트리는 승격 차단).

### `F-INV-17` · Capability 기반 Stage Registry · 동적 파이프라인 & Rust↔TS 계약 (`flow/registry.rs`, `flow/machine.rs`, `flowRegistry.ts`, `flowGateResolver.ts`, `stageViewRegistry.ts`)
- 모든 단계 메타·문서 파일명·문서 역할(`FlowDocRole`)·행동 성질(`FlowStageKind` / `FlowStageCapabilities`)·프리셋 스킵 목록(`skippedStages`)은 Rust `src-tauri/src/flow/registry.rs`와 TS `src/utils/flowRegistry.ts` 단일 진실 공급원에서 선언합니다.
- `FlowState.pipeline` (`#[serde(default, skip_serializing_if = "Option::is_none")]`)이 미지정이면 기본 6단계 파이프라인을 사용하고, 지정 시 Rust `effective_pipeline()`과 TS `getEffectiveFlowPipeline()`·`getNextActiveStage()`·`getStageNumberCode()`·`getBundleDocCandidates()`가 동적 순서/번호/전이를 일관되게 계산합니다.
- `PromptContext.stage_skills` (`resolve_stage_skill` → 레거시 `plan_skill`/`review_skill` 폴백)와 `FlowStageDescriptor.inspectDoc` 훅을 통해 새 단계 추가 시 코어 엔진/UI 하드코딩 없이 확장하며, `src/utils/flowRegistry.test.ts`가 Rust↔TS 레지스트리 1:1 정합성을 `npm run check:flow`에서 자동 강제합니다.

### `F-INV-18` · 프로젝트별 동적 커스텀 단계 & 사내 스킬 체인(Skill Chain) 통합 (`flow/custom.rs`, `flow/skills.rs`, `flow/prompts.rs`, `flowPipelineConfig.ts`, `FlowPipelineConfigModal.tsx`)
- 프로젝트별 커스텀 단계는 `FlowStageId::Custom(String)` (`[a-z0-9][a-z0-9_-]{1,39}`, 2~40자·예약 ID 제외·자동 생성 시 `c_` 접두사, 최대 `MAX_CUSTOM_FLOW_STAGES = 8`) 및 산출물 문서 화이트리스트(`^c-[a-z0-9][a-z0-9_-]{0,40}\.md$`)만 허용하며, 앵커 규칙(`plan` 시작 · `cleanup` 종료 · `pr`은 `code_review` 이전)을 Rust/TS 양쪽에서 강제합니다.
- `ProjectConfig`의 `flow_pipeline`/`flow_custom_stages`/`flow_stage_skills`/`flow_skill_chain_mode`와 `FlowState`/`FlowArchiveSummary`의 `custom_stages`는 모두 `#[serde(default)]`이며, 기본 6단계 미설정 프로젝트에서는 `pipeline`/`custom_stages`가 `None`/빈 배열로 유지되어 기존 동작에 0% 영향입니다. 또한 `ProjectModal` 부분 편집 시 기존 Flow 파이프라인·스킬 체인 필드를 절대 덮어쓰지 않습니다.
- **레포 스킬 자동 탐색(제안 A)**: `flow_discover_repo_skills`는 Git 서브프로세스 0회로 `.agents/skills/*/SKILL.md`·`.claude/skills/*/SKILL.md`·`.claude/commands/**/*.md`·`.codex/skills/*/SKILL.md`·`.gemini/skills/*/SKILL.md`·`.cursor/skills/*/SKILL.md`를 최대 64개·파일당 2KB 유계 읽기하여 자동완성 및 1클릭 커스텀 단계 추가를 제공합니다.
- **Skill-First 슬림 래퍼 & Stage Boundary Guard & 2-Way 호출(제안 B·C)**: 단계에 명시적 스킬이 지정되면 사내 스킬의 자체 템플릿/체크리스트를 존중하는 슬림 래퍼 프롬프트를 생성하되 **Stage Boundary Guard**(현재 단계 종료 후 자동 다음 단계 진행 금지, JJDR 사람 결재 대기 강제)·목표/브랜치/`ci_only`/`.jjdr-flow/<doc>` 미러링은 반드시 유지합니다. `flow_skill_chain_mode`는 기본 `"prompt"`(범용 1줄 참조)와 옵트인 `"direct_slash"`(`/<skill> Read .jjdr-flow/prompt-latest.md ...`)를 지원합니다. 스킬 미지정 내장 단계 프롬프트는 기존과 100% 동일합니다.
- UI는 `FLOW_STAGE_META[stage]` 직접 인덱싱 대신 `getFlowStageDescriptor(stage, flow)`(`WeakMap` O(1) 캐시 + 안전 폴백)를 사용하며, `FlowPipelineConfigModal`은 `React.lazy`·`z-[60]`·Zero-Blur·`modalGuard`/`escapeCascade` 통합을 준수합니다.

---

## 섹션 4 · 실전 장애 교훈 (Pitfalls Catalog)

| # | 실제 발생했던 장애 | 근본 원인 | 영구 방어선 |
| :-: | :--- | :--- | :--- |
| 1 | `Build → Self-Review` 진입 시 `Merge`로 점프 | 0-커밋/미커밋 브랜치에서 `git branch --merged`가 `is_merged = true` 반환 | `F-INV-06` Rust + FE 이중 가드 & UT |
| 2 | `Plan → Build` 승인 시 `"구현이 완료되었습니다"` 2초 깜빡임 | `herdr-core` `isAiRunning` 전환 전 `waitingForDocCreation`이 `build`를 제외 | `F-INV-03` `resolveFlowPaneMode` + 6초 `dispatchPending` 래치 |
| 3 | 4단계 `PR` 생성 마무리 중 `"PR 피드백을 반영하고 있습니다"` 오표시 | `gh pr create` PR URL 감지 직후 AI가 응답을 끝내는 동안 `pr_number != null && isAiRunning`이 피드백 문구로 분기 | `F-INV-03`/`F-INV-07` Stage 4 `PR`(생성 전용)과 Stage 5 `Code Review` 분리 + `FlowPrWorkingMode`(`finishing_create` 래치) |
| 4 | `01-plan.md` 생성됐는데 `"계획서 작성 준비가 되었습니다"` 표시 | 일반 `Alt+W` 진입 시 `activeFlowWorkspace === null`, doc-sync deps 누락 | `F-INV-04` 자동 시딩 + `viewingStatus`/`doc_updated_ms`/`doc_revision` deps + `flowDocSyncGen` |
| 5 | 계획 요청이 `Trust Folder` 대화상자에 먹혀 AI가 멈춤 | `dispatchQuickReply`가 Trust 모달에 텍스트 입력 후 Enter로 모달만 닫음 | `F-INV-05` `dismissTrustFolderPromptIfNeeded` 선행 해제 |
| 6 | 계획 시작 직후 `계획 질문`으로 오판 | 빈 문서 체크가 AI 부팅 직후 즉시 `waiting_for_answer = true` 설정 | `F-INV-09` 3초 부팅 유예 가드 |
| 7 | `FlowWorkingHero` 스피너가 비뚤게 회전 | `.jjdr-run-spinner` 14px 고정 크기를 56px 원에 적용 | `F-INV-14` 원형 스피너 전면 제거 + 2px GPU `.jjdr-flow-beam` |
| 8 | 앱 재실행 후 `active` Flow가 `working_hero`에 영구 멈춤 | 살아있는 AI 세션 없이 `waitingForDocCreation`이 `true` 유지 | `F-INV-16` `hasLiveAiSession` 체크 + `[▶ 이어서 진행]` 복구 스트립 |
| 9 | 계획 작성 중 Radar 칩에 모호한 `'계획?'` 표시 | `Alt+W` 오픈/폴링 등 읽기 전용 체크가 `waiting_for_answer=true`를 오염 + `FlowStageChip`에 `isAiRunning` 미전달 + `"계획?"` 단축 라벨 | `F-INV-09` `allow_mark_waiting`/`ai_running` 분리 + 실행 중 stale 자동 소거 + `"계획 확인"` 명확화 |
| 10 | 우측 터미널 AI는 계획을 세웠는데 좌측에 `01-plan.md`가 안 떠서 좌/우 탈동기화 | Read-only 문구/스킬 체인으로 채팅·외부 경로에만 출력, `decision_hero` 진입 시 안전 폴링 중단, 복구·동기화 CTA 부재 | `F-INV-09` 1줄 디스패치 경로 명시 + 800ms flush 유예 + 1회 Auto-Nudge + `SyncStageDoc`/직접편집/0-Git 후보 가져오기 + `dirty_count` 불일치 배너 + 스테퍼 `완료로 맞추고 이동` |
| 11 | Flow `build` 구현 중인데 Zen/Radar/Header에 `'구현 완료'` 오표시 & Zen Flow 카드 Worktree명 누락 | `machine.rs` ActionGate가 `allow_mark_waiting=false`에도 즉시 `AwaitingApproval` 전이·실행 복귀 시 미복원, `useFlowStageDocSync` 워크트리 전환 시 bogus `true→false`, `flowSyncHelpers` `needs_you→idle` 오판, `resolveFlowChipSummary` `awaiting_approval`이 `isAiRunning`보다 선행, `zenChillFlows` `title`이 `goal`로 브랜치 덮어씀 | `F-INV-09`/`F-INV-10` ActionGate `allow_mark_waiting` 강제 + `ai_running` 자동 `Active` 복귀 + 확인 유예 타이머 + `flowLiveness.ts` O(1) 워크트리 전체 생존 마스크 + 실행 중 최우선 표기 + `worktreeName` 우선/`goalPreview` 보조 분리 |
| 12 | 자체 리뷰 `[지적 사항 반영하기]` 클릭 시 AI가 `"이미 최신 셀프 리뷰 결과가 작성되어 있습니다"` 무한 반복 | `commands/flow.rs`가 `input.kind`(`SelfReviewFix`/`PlanRevise`/`CustomStageRevise`) 대신 `flow.current_stage.label()`(`self_review`)만 넘겨 직전 1차 리뷰와 100% 동일한 1줄 지시문을 재전송 → 같은 세션 AI가 중복으로 오인해 `prompt-latest.md`를 재독하지 않음 | `F-INV-05`/`F-INV-09` `build_dispatch_instruction_for_prompt_kind`로 Revise/Fix별 `NEW TASK (... #revN)` 재독 강제 + 스킬 슬래시 비주입 + `SelfReviewFix` 코드 수정 허용 명시 + `FlowGateActionBar` 구 문서 잔존 경고(`[↻ 문서 다시 확인]`) |
| 13 | Stage 5 코드 리뷰에서 2회차 이상 지적사항 수정 시 Codex `PasteBurst` 깨짐·동일 프롬프트 스킵·스킬 역할 혼동 | 기존 `FlowPrReviewPanel`이 `flowPrepareStagePrompt`를 우회해 한글+백틱 프롬프트를 직접 전송했고, `code_review` 스킬 입력란이 리뷰 수행 스킬인지 수정 스킬인지 불분명 | `F-INV-05`/`F-INV-16` 정식 `FlowPromptKind::CodeReviewFix`(Skill-First 슬림 래퍼 + `ci_only` + 순수 ASCII `#revN` 다회차 디스패치), 3단계 반복 루프(`①→②→③ ↻`) 동적 `Ctrl+Enter` 승격, 활성 수정 스킬 배지·역할 부제·오설정 비차단 경고(`flowCodeReviewLoop.ts`) |
| 14 | Windows `codex-cli 0.180.0`에서 Flow 계획 작성 버튼 클릭 시 `Read .jjdr-flow/prompt-latest.md ...` 아래 개행만 들어가고 미제출 | Windows ConPTY가 `ReadConsoleInputW` 모드에서 `\x1b[200~`/`\x1b[201~`를 벗겨내 88개 키 연타로 전달 → Codex `PasteBurst`가 `280ms` 뒤 단독 `\r`도 개행으로 삼키고 버스트를 유지하며, 기존 구제 `terminal.keys(["enter"])`도 `HC_QUIET_MS`(3s)/Kitty `\x1b[13u` 깨짐에 노출 | `F-INV-05` Layer 1(`codex_submit.rs`·`TerminalPresetBar.tsx`) `BP → 220ms → Right(\x1b[C) → 120ms → \r`로 `PasteBurst` 즉시 초기화 + Layer 2(`submit_ai_terminal_enter`·`aiSubmitGuard.ts`) 부착 스트림 직접 구제(Codex `Right→90ms→\r`, Gemini/Claude/Agy는 `suggest.expand` 오수락 방지를 위해 단독 `\r`) + `codex-cli 0.180.0` 푸터 스킵·`read_terminal_screen_tail` 하단 빈 줄 제거 |
| 15 | Radar Flow 워크트리 카드에서 AI 실행 시 스피너가 2개 나란히 회전 | `RadarWorktreeRow` 본문의 자체 `.jjdr-run-spinner`와 `<FlowStageChip />` 내부의 `.jjdr-run-spinner-xs`가 동시에 회전 | `F-INV-10` `FlowStageChip`에 `hideSpinner` 옵션을 두고 Radar(`RadarWorktreeRow`)에서만 스피너를 억제(`Compass` 아이콘·실행 톤/라벨 유지), 자체 스피너가 없는 Zen 호출처는 기본 유지 + `flowHardening.test.ts` 계약 검증 |
| 16 | Flow 워크트리 2개 연속 생성 시 1번 계획 작성 중 2번이 화면을 강제 덮어씀 | `CreateWorktreeModal` 완료 콜백이 현재 `docTerminalSplitMode`/모달/사용자 컨텍스트를 무시하고 무조건 `openFlowWorkspace` 호출 | `F-INV-02` `shouldAutoOpenCreatedFlowWorkspace` 비침투 가드 + 보류 시 `[Flow 열기]` 클릭형 액션 토스트(7초) + `flowCreateAutoOpen.test.ts` |
| 17 | Zen에서 Flow 진행 후에도 확인 도장(`ZenHeroCard`)이 뜨며 이중 확인 발생 | `ZenModeView`가 Flow 세션을 도장 풀에 함께 넣고, 수동 이탈·권한 승인·Autopilot·리뷰어 지정/`close_flow_only` 비-프롬프트 조치 시 `acknowledgeReadySession`이 누락되거나 `docSplitWorkspace`가 `activeFlowWorkspace`를 먼저 비움 | `F-INV-10` `partitionZenInboxSessions` 도장 풀 원천 분리 + `shouldFlowSessionAutoOpenInZen` + `<FlowPermissionBanner />` + 전 경로 `acknowledgeWorktreeFlowSessions`/`markFlowDispatched` + `cleanupFlowWorkspaceOnDocSplitExit` 선행 호출 + `zenFlowRouting.test.ts` |

---

## 섹션 5 · 불변식 ↔ 자동 회귀 테스트 1:1 매핑 (`npm run check:flow`)

| 불변식 | Frontend 테스트 (Vitest) | Backend 테스트 (Cargo `flow::`) |
| :---: | :--- | :--- |
| `F-INV-01` | `flowHardening.test.ts` (문서 링크) | `storage::tests::git_info_exclude_keeps_main_and_linked_worktree_status_clean`, `regression_tests::storage_enforces_size_cap_path_whitelist_pr_log_and_archive_fifo_pruning` |
| `F-INV-02` | `flowWorkspace.test.ts` (즉시 부착 · raw terminals 폴백), `flowCreateAutoOpen.test.ts` (10종 비침투 가드), `flowHardening.test.ts` | `flow::regression_tests::new_flow_starts_in_plan_with_all_six_stages` |
| `F-INV-03` | `flowViewState.test.ts` (10건), `flowHardening.test.ts` (`dispatchPending`·`build`·Stage 4 `FlowWorkingHero` 문구 정적 계약) | — |
| `F-INV-04` | `flowWorkspace.test.ts` (`toggleDocTerminalSplitMode` 자동 시딩) | — |
| `F-INV-05` | `flowWorkspace.test.ts` (`isTrustFolderPromptVisible`) | `prompts::tests::*` |
| `F-INV-06` | `flowHardening.test.ts` (`isEligibleForPassiveFlowMerge`) | `flow::regression_tests::fresh_worktree_with_is_merged_true_never_jumps_from_plan_to_merge`, `build_done_entering_self_review_with_uncommitted_changes_never_jumps_to_merge` |
| `F-INV-07` | `flowMachine.test.ts` (`create_pr`·`advance_to_code_review`·`complete_code_review`), `flowViewState.test.ts` (`prDetecting`), `flowHardening.test.ts` (`extractPrUrlFromPreviewLines` 줄바꿈·박스 테두리 복원·`useFlowPrDetection`) | `flow::regression_tests::sync_pr_and_merge_advances_pr_to_code_review_and_merge_to_cleanup`, `flow::pr_detect::tests::*`, `legacy_six_stage_and_five_stage_json_normalize_to_canonical_six_stages`, `review_tracker_tracks_rounds_dedupes_ids_and_caps_fifo_at_50` |
| `F-INV-08` | `flowMachine.test.ts` (`ci_only` 검증 숨김) | `prompts::tests::ci_only_policy_*`, `plan_and_review_prompts_respect_repo_skills_by_default`, `explicit_plan_and_review_skills_*` |
| `F-INV-09` | `flowMachine.test.ts` (`계획 확인`·`isAiRunning` 가드), `flowRegistry.test.ts` (`shouldMarkWaitingForAnswerOnEdge`·`shouldClearStaleWaitingForAnswer`), `flowArtifactRecovery.test.ts` (보수적 Auto-Nudge), `zenChillFlows.test.ts`, `flowHardening.test.ts` | `regression_tests::apply_stage_doc_check_respects_3s_boot_grace_and_1500ms_ntfs_mtime_tolerance`, `prompts_tests::*`, `doc_recovery::tests::*` |
| `F-INV-10` | `zenFlowRouting.test.ts` (Flow 도장 0% 분리·권한 승인 Flow 직행·`waiting_review`/Autopilot/디스패치 유예 억제·일괄 Ack), `flowWorkspace.test.ts` (`tryAutoOpenZenFlowCard`, `completeZenFlowAndReturnToInbox`, `Esc` 연쇄 억제), `flowHardening.test.ts` (`zenAutoOpenedStamps` 200 상한 · `FlowPermissionBanner` · `close_flow_only` 선행 Ack), `useFlowStore.test.ts` (`clearZenAutoOpened`), `zenChillFlows.test.ts` (상시 표시·Reviews/Working 무중복·커스텀 도트·Scenic 12-col 레이아웃) | — |
| `F-INV-11` | `flowMachine.test.ts` | `flow::regression_tests::transition_skips_intermediate_stages_cleanly`, `skip_to_stage_preserves_done_and_marks_uncompleted_skipped`, `regression_tests::revise_and_backward_skip_preserve_existing_doc_metadata` |
| `F-INV-12` | `flowCleanupSummary.test.ts`, `flowHardening.test.ts` (`cleanupUiForRemovedWorktrees` Flow/Zen 복귀) | `storage::tests::archive_and_export_and_doc_checks_work_end_to_end`, `regression_tests::storage_enforces_*`, `regression_tests::cleanup_pr_bundle_exports_to_main_repo_with_readme_and_removes_flow_dir` |
| `F-INV-13` | `useFlowStore.test.ts` (300 상한·`review_tracker`), `performanceContracts.test.ts` (Zero-Blur · 900줄 · `strictDirs` · idle 애니메이션) | — |
| `F-INV-14` | `flowHardening.test.ts` (`FlowWorkingHero` 정적 비퇴행 · `handleDocSplitEscape` 4단 우선순위) | — |
| `F-INV-15` | `flowHardening.test.ts` (`hotfix`/`refactor_docs` 게이트 분기) | `regression_tests::preset_backward_compat_hotfix_skip_and_prompt_injection`, `legacy_six_stage_and_five_stage_json_normalize_to_canonical_six_stages` |
| `F-INV-16` | `flowViewState.test.ts` (`explicitDocPreview`), `flowQuickReviewers.test.ts` (다중 선택·등급 영속화·재리뷰 후보/기본 선택·리뷰어별 개별 등급/일괄 적용/혼합 포매팅), `flowCodeReviewLoop.test.ts` (3단계 반복 루프 상태·`code_review` 오설정 경고·역할 힌트), `flowHardening.test.ts` (`isFlowStageInterrupted`, `FlowCodeReviewWorkspace`/`FlowCleanupWorkspace`/`FlowPrReviewPanel`↔`ReviewerPickerModal`/`FlowRerequestPanel` 정적 계약) | `prompts_tests::code_review_fix_prompt_and_dispatch_honor_skill_ci_policy_and_multi_round_revs`, `regression_tests::storage_enforces_*` (`append_pr_log`), `review_tracker_tracks_rounds_*` |
| `F-INV-17` | `flowRegistry.test.ts` (Rust↔TS 1:1 계약 · 동적 `pipeline` · `inspectFlowStageDoc` · `stageViewRegistry` · `shouldCheckFlowStageDoc`) | `flow::registry_tests::*` (Spec↔화이트리스트 정합 · 커스텀 `pipeline` 전이/레거시 JSON 호환 · `apply_prompt_dispatch`/`apply_manual_doc_save` · `stage_skills` 폴백) |
| `F-INV-18` | `flowCustomPipeline.test.ts` (커스텀 단계 Descriptor/게이트 전 경계/Hotfix `skip_in_hotfix`/파이프라인 앵커·순서 이동·템플릿·레포 스킬 변환·Direct Slash 토큰), `useFlowStore.test.ts` (`custom_stages` 비교·`pipelineConfigTarget`), `modalGuard.test.ts` (`pipelineConfigTarget`) | `flow::custom_tests::*` (`c_*`/`c-*.md` 화이트리스트·경로 탈출 차단 · 커스텀 파이프라인 앵커/전이/Hotfix 스킵 · Skill-First 슬림 래퍼 + Stage Boundary Guard · `direct_slash` 1줄 지시문 · 레포 스킬 0-Git 탐색 64개 상한 · `FlowStageId::Custom` JSON 왕복) |

---

## 섹션 6 · 확장형 Flow 아키텍처 & 새 중간 단계 추가 실전 가이드 (`F-INV-17`)

Flow는 6단계 하드코딩 분산 구조를 벗어나 **Capability 기반 Stage Registry + 동적 파이프라인(`FlowState.pipeline`) + Rust↔TS 1:1 계약 검증** 구조로 설계되어 있습니다.

### 6.1 계층 경계 (Single Source of Truth)
| 계층 | Rust (`src-tauri/src/flow/`) | Frontend (`src/`) | 책임 |
| :--- | :--- | :--- | :--- |
| **Stage/Preset SSOT** | `registry.rs` (`FLOW_STAGE_SPECS`, `FLOW_PRESET_SPECS`) | `utils/flowRegistry.ts` (`FLOW_STAGE_REGISTRY`, `FLOW_PRESET_REGISTRY`) | 단계 순서·문서명·`kind`/`docRole`·Capabilities·프리셋 스킵·동적 순번(`STAGE 0N`)·`inspectDoc` 훅 |
| **순수 상태 머신 / 전이** | `machine.rs` (`FlowState` impl, `effective_pipeline`) | `utils/flowGateResolver.ts`, `utils/flowViewState.ts`, `utils/flowSyncHelpers.ts` | 동적 파이프라인 전이·스킵·비게이트 가드·화면 모드·중단 복구·AI Idle 문서 검사 |
| **저장소 / 아카이브 / IPC** | `storage.rs`, `archive.rs`, `cleanup.rs`, `commands/flow.rs` | `services/tauriFlowBridge.ts`, `store/useFlowStore.ts`, `hooks/useFlow*.ts` | Git 무오염 격리·원자 락·PR 번들·영구 아카이브·O(1) 스토어·0-리렌더 동기화 |
| **UI 뷰 어댑터** | `prompts.rs` (`stage_skills` + 의미 기반 헤더) | `components/flow/stageViewRegistry.ts`, `FlowLeftPaneShell.tsx`, `FlowCleanupOptionsCard.tsx` | 단계별 Hero 카피·전용 워크스페이스 라우팅·동적 번들 체크리스트 |
| **자동 계약 테스트** | `registry_tests.rs` | `utils/flowRegistry.test.ts` (`npm run check:flow`) | Rust↔TS 단계 순서·문서명·`docRole`·Capabilities·프리셋 스킵 1:1 드리프트 차단 |

### 6.2 Capability 매트릭스 (선언만으로 자동 활성화되는 동작)
| 속성 | 값 / 플래그 | 자동 반영되는 엔진·UI (추가 수정 0줄) |
| :--- | :--- | :--- |
| `kind` | `doc_gate` / `action_gate` / `external_action` / `workspace` | `apply_stage_doc_check`, `resolveFlowPaneMode`, `flowGateResolver` 범용 폴백 |
| `docRole` | `gate` / `optional_draft` / `append_log` / `summary` / `none` | `is_non_gate_doc_stage`(`apply_stage_doc_check`·`apply_manual_doc_save` 공용), `FlowWorkingHero`/`FlowDecisionHeroCard` 문서 확인 버튼, `shouldCheckFlowStageDoc` |
| `awaitsDocCreationWhileActive` | `boolean` | AI가 문서를 쓰기 전 `working_hero` 유지 (`resolveFlowPaneMode`) |
| `requiresLiveAiForCompletion` | `boolean` | AI 터미널 강제 종료 시 완료 오판 차단 → 중단 복구 트리거 (`shouldCheckFlowStageDoc`) |
| `supportsDocCheckOnAiIdle` / `autoOpenDocOnComplete` | `boolean` | AI 종료 에지 자동 문서 검사 및 좌측 마크다운 자동 오픈 (`useFlowSync`, `useFlowStageDocSync`) |
| `usesDedicatedWorkspace` / `suppressInterruptedWarning` | `boolean` | 장기 체류 전용 뷰 보호(`explicitDocPreview`), 오탐 중단 경고 억제, 복귀 버튼 라벨 자동화 |
| `passiveMergeEligible` | `boolean` | `sync_pr_and_merge` & `isEligibleForPassiveFlowMerge` 머지 자격 이중 가드 |
| `inspectDoc?(md)` | `(md) => { needsFix, ... }` | `useFlowStageDocSync` 마크다운 자동 판정(예: Self-Review `NEEDS_FIX`, 향후 QA 미체크 감지) |
| `stage_skills` | `HashMap<stage_label, skill>` | `PromptContext::resolve_stage_skill`로 단계별 프로젝트 스킬 자동 주입(기존 `plan_skill`/`review_skill` 폴백 유지) |

### 6.3 새 중간 단계 추가 4-Step 레시피 (예: `plan` ↔ `build` 사이 `design` 또는 `build` ↔ `self_review` 사이 `qa_verify`)
1. **Backend SSOT 등록**:
   - `src-tauri/src/flow/mod.rs`: `FlowStageId` enum에 변형 추가 + `ALL` / `ALLOWED_FLOW_DOC_FILES` 갱신 (신규 단계 문서는 순번 없는 의미 기반 파일명 권장, 예: `design.md`, `qa-check.md`).
   - `src-tauri/src/flow/registry.rs`: `FLOW_STAGE_SPECS` 원하는 위치에 `FlowStageSpec` 1항목 선언.
   - `src-tauri/src/flow/prompts.rs`: `FlowPromptKind`와 `build_stage_prompt` 템플릿 추가(필요 시 `ctx.resolve_stage_skill(FlowStageId::NewStage)` 호출).
2. **Frontend SSOT 등록**:
   - `src/types/flow.ts`: `FlowStageId` / `FlowPromptKind` 유니온에 추가.
   - `src/utils/flowRegistry.ts`: `FLOW_STAGE_ORDER`와 `FLOW_STAGE_REGISTRY`에 `FlowStageDescriptor` 1항목 선언 (`docRole`, `kind`, `capabilities`, `workingCopy`, `topBannerHeadline`, 필요 시 `inspectDoc`/`formatStepperLabel`).
   - *(여기까지만 끝내도 `apply_stage_doc_check`, `flow_save_doc`, `resolveFlowPaneMode`, `isFlowStageInterrupted`, `useFlowSync`, `useFlowStageDocSync`, `FlowStepperHeader`, `FlowGlanceStrip`, `FlowCleanupWorkspace`, `FlowGateActionBar`, `STAGE 0N` 순번은 **0줄 수정으로 자동 연동**됩니다.)*
3. **특수 UI·액션 어댑터 (필요한 단계만 선택 적용)**:
   - 기본 `doc_gate`/`action_gate`로 충분하면 `flowGateResolver.ts`와 `stageViewRegistry.ts`의 `default` 폴백이 자동 처리합니다.
   - 도메인 고유 CTA나 전용 워크스페이스가 필요할 때만 `flowGateResolver.ts`, `stageViewRegistry.ts`, `FlowLeftPaneShell.tsx`에 전용 분기/컴포넌트를 등록합니다.
4. **계약 검증 & 4축 동기화**:
   - `npm run check:flow` 실행 → `flowRegistry.test.ts`가 Rust `registry.rs` ↔ TS `flowRegistry.ts` 1:1 정합성을 자동 검증합니다.
   - 스키마 신규 필드에는 반드시 `#[serde(default)]`를 부여해 기존 `.jjdr-flow/flow.json`·영구 아카이브 하위 호환을 보장하고, `docs/app_map/flow.md`(+ `npm run check:map`), 본 문서, `important/flow_guardrails.md`, `docs/TEST_COVERAGE_MATRIX.md`, `npm run check:perf`를 함께 통과시킵니다.

### 6.4 파일 크기 분할 & 향후 고도화 백로그
- 모든 Flow 모듈은 900줄 상한 대비 여유(목표 650줄 이하)를 유지하며, 신규 기능은 `flowRegistry`·`flowSyncHelpers`·`flowPaneDispatchHelpers`·`useFlowStageDocSync`·`stageViewRegistry`·독립 UI 카드(`Flow*Card.tsx`) 단위로 분리합니다.
- **향후 백로그 후보**: 다중 AI 교차 리뷰 자동 병합 리포트, 팀 공용 Flow 템플릿 공유(`docs/flow-templates/`).

### 6.5 2026-12-29 운영 안정화 확장 계약 (Build 3중 게이트 · 구현 산출물 · `Alt+W`/`Alt+Shift+W` 분리 · 범용 AI 엔터 보증)
1. **범용 AI CLI 조건부 엔터 제출 보증 (`codex_submit.rs`, `terminals.rs`, `src/utils/aiSubmitGuard.ts`)**: 부착된 Codex는 `BP → 220ms → Right(\x1b[C) → 120ms → \r`로 `PasteBurst`를 1차 원천 초기화하고, `dispatchQuickReply`·`TerminalPresetBar` 전송 후에도 미제출 시 `read_terminal_screen_tail`(하단 빈 줄 제거) + `shouldSendAiSubmitFollowup` 검증을 거쳐 `submit_ai_terminal_enter`(부착 스트림 직접 전송: Codex `Right→90ms→\r`, 타 AI 단독 `\r`)로 최대 2회 확인 후속 Enter를 전송(일반 Shell·이미 `working`/`running`·턴 증가·권한/보안/Trust 프롬프트에는 절대 미발송).
2. **Build (`ActionGate`) 3중 완료 게이트 (`flowBuildCompletion.ts`, `flow/build_summary.rs`, `commands/flow.rs`)**:
   - **Layer 1**: `running → ready|idle` 에지에서 `requestPreviewRefresh` 후 650ms 유예로 최신 터미널 출력을 읽어 `evaluateActionGateTurnOutcome`이 질문·선택지·차단/Daybreak/Trust를 감지하면 `action_gate_waiting_reason = "waiting_question"` 전달(완료 후 정중 마무리 문구·코드/URL `?` 오탐 배제).
   - **Layer 2**: Rust `flow_check_stage_doc`가 `ActionGate` 완료 승격 직전 `has_worktree_code_changes`로 `.jjdr-flow/` 제외 미커밋 변경 및 `default_branch..HEAD` 선행 커밋이 모두 0건이면 `"no_changes"` 보류.
   - **Layer 3**: `Build`/커스텀 `ActionGate` `supportsWaitingForAnswer: true` (Rust↔TS 1:1 동기화)로 `STAGE 02 · BUILD CHECK`(`"AI가 확인을 요청하며 멈춰 있습니다"` / `"아직 코드 변경이 감지되지 않았습니다"`)를 노출하고, AI 재개(`ai_running=true`) 시 즉시 소거.
3. **Build 구현 산출물 카드 & 실시간 진행 카운터 (`FlowBuildArtifactCard.tsx`, `FlowWorkingHero.tsx`)**: Build Decision 화면에서 온디맨드 `flow_get_build_summary`(최대 100파일 캡·`run_git_with_semaphore`·`--no-optional-locks`)로 파일 수·`+add/-del`·커밋/미커밋 배지·클릭 가능한 파일 목록(기본 6행)을 표시하고, 파일 클릭 시 좌측 `CodeViewerModal`(삭제 파일은 `DiffPreviewModal`)을 열어 `Esc`로 복귀. Build 실행 중에는 `FlowWorkingHero`가 기존 `worktreesByProject` 통계로 0-IPC 실시간 변경 카운터를 표시.
4. **Radar 더블클릭 Flow 진입 & `Alt+W` / `Alt+Shift+W` 역할 분리**:
   - Radar에서 Flow 행 **단일 클릭**은 Glance 선택 유지, 행 어디서나 **더블클릭** 또는 키보드 **`Enter`**(및 `<FlowStageChip hideSpinner />` 1클릭 — 카드 자체 스피너와의 중복 회전을 방지하고 실행 톤·라벨·`Compass` 아이콘만 표시)가 Flow 모드를 오픈(Zen 모드는 기존 1클릭/자동 오픈 및 칩 스피너 유지).
   - Flow 화면에서 일반 좌문서 파일 탐색기로 전환했다가 돌아올 때는 `returnToFlowFromBrowseFiles(worktreePath)`가 열린 코드/마크다운 뷰어 타깃을 원자 정리해 Flow 결재 카드로 깔끔히 복귀.
5. **Stage 4 즉각 PR 감지 & `DETECTING PR` 로딩 UX (`flow/pr_detect.rs`, `useFlowPrDetection.ts`, `flowViewState.ts`)**:
   - `extractPrUrlFromPreviewLines`가 전체 120줄 스캔 + 1~3줄 줄바꿈·ANSI·박스 테두리(`│`) 복원 + `/pull|pulls/` 매칭으로 0-API 패스트패스 성공률을 극대화하고, `useFlowSync`가 `creating_pr` 턴 종료 에지에서 즉시 `requestPreviewRefresh`를 트리거.
   - 터미널에 URL이 없어도 `useFlowPrDetection`이 `STAGE 04 · DETECTING PR`(`"생성된 PR 정보를 가져오고 있습니다"`) 로딩 히어로를 띄운 채 2-shot(250ms · 2.5s) `flow_detect_branch_pr`(Tier 0 폴러 캐시 → Tier 1 REST `GET /pulls?head=` → Tier 2 `gh pr view`)으로 즉시 PR을 감지해 `flowSyncPrStatus`로 Stage 5 `code_review`로 전이하고 Team Reviews 폴러를 논블로킹 갱신. 미감지 시 `[생성된 PR 다시 확인 (GitHub 조회)]` + `"PR 다시 생성하기 (gh pr create)"` 폴백 제공.
6. **Stage 5 `ReviewerPickerModal` 일원화 & Quiet Luxury 미니멀 카드 리빌딩 (`FlowCodeReviewWorkspace.tsx`, `FlowPrReviewPanel.tsx`, `ReviewerPickerModal.tsx`)**:
   - 인라인 `FlowQuickReviewerBanner`를 제거하고 검증된 `ReviewerPickerModal`(리뷰어별 개별 `고급/중급/하급` 지정 + 상단 `★ 즐겨찾기` 칩 + `Ctrl+Enter` 제출 + Flow `flowRecordReviewEvent` 자동 동기화)로 리뷰어 지정 경로를 단일화.
   - Stage 5를 `max-w-[480px]` 중첩 박스 0개 단일 카드로 재구성해 `waiting_review` 상태에서는 Loud 버튼 0개로 시선 부하를 최소화하고, 모든 기존 기능(AI 수정·재리뷰·스킬 배지/설정·강제 재요청·이력·로그·정리 단계 이동)을 단일 헤어라인 유틸리티 행으로 정갈하게 유지.
   - **`Alt+W`**는 Flow 워크트리에서도 항상 일반 **좌문서 | 우터미널**을 열거나(Flow 화면에서 누르면 `browseAllFiles: true`로 인플레이스 전환, `useFlowSync` 비납치), 이미 일반 좌문서면 닫기. **`Alt+Shift+W`**는 Flow 단계·결재 화면을 토글(XTerm 포커스 중에도 동작).
7. **`F-INV-19` Flow별 자동 진행(Autopilot) (`flow/autopilot.rs`, `flow/prompts_autopilot.rs`, `commands/flow_autopilot.rs`, `utils/flowHumanDecision.ts`, `utils/flowAutopilot.ts`, `hooks/useFlowAutopilot.ts`, `FlowAutopilotToggle.tsx`, `FlowAutopilotBanner.tsx`)**:
   - **Default OFF · Flow 단위 토글**: `FlowState.autopilot`은 기본값 `enabled: false, status: "off"`(`skip_serializing_if`로 기존 `flow.json` 무오염). `FlowPlanGoalCard`·`FlowPromoteModal`(ON 시 레포 즐겨찾기 상위 2명 `고급`/`중급` 사전 프리뷰) 및 `FlowStepperHeader` 1클릭 알약으로 Flow별 ON/OFF 제어.
   - **전 파이프라인 자동 진행 & Custom 단계 지원**: `Plan → (Custom) → Build → (Custom) → Self-Review/Fix(최대 2회 상한) → (Custom) → PR Create → (PR 후 pending Custom 자동 시작) → Code Review 자동 리뷰 요청`까지 전역 0-리렌더 훅(`useFlowAutopilot`)이 Flow 패널이 닫혀 있어도 비-납치(`stealFocus: false`)로 자동 진행하며 `code_review` 이후 단계는 건드리지 않음.
   - **5초 취소 가능 브레이크 & 안전 장치**: 단계 완료 후 `5,000ms` 카운트다운(`<FlowAutopilotBanner />`: `[지금 진행]`/`[멈추기]`·비동기 완료 및 실행 직전 `isAutopilotFlowStillEligibleForStage` 재검증)·8초 Dispatch Barrier(`useFlowSync` ActionGate/DocGate 및 `pr_create` 직후 조기 `detect_pr` 차단)·18초 무응답 워치독·`app.hydrated` 대기 및 재시작 직후 명시적 `app_restarted` 정지·`editingDoc` 보류·수동 점프 일시정지·`self_review` `doc_revision+fix` 불변 넛지 키(`SyncStageDoc` 무한 루프 차단)·`isFlowAutopilotWatchable` 0-cost 유휴 차단을 강제.
   - **Human Decision 정지 & 자동/수동 복귀**: `prompts_autopilot.rs`로 형식적 승인 질문을 억제하고 `evaluateFlowHumanDecision`(정중 마무리 문구·테스트 요약 불릿 오탐 배제)이 전 단계에서 보안경고·권한(`needs_you` 4초 유예)·치명 오류·질문/선택지·0-변경을 감지하면 즉시 `paused` 정지; `auto_resumable: true` 사유는 AI `running` 복귀 시 자동 재개하며, 사용자가 `[이어서 진행]`을 클릭하면 `markAutopilotManualResume`이 `reviewRequestAttemptKey`/`prDetectAttempt`/`selfReviewNudgedKey`를 리셋하고 동일 스냅샷에 대해 1회 Human-Decision 우회를 허용.
   - **즐겨찾기 2명(`고급` 1 · `중급` 1) 자동 리뷰 요청**: `inspectPrForReviewRequest(..., manual: true)`의 canonical `repo_url`에서 `readFavoriteReviewers` 조회(본인·작성자·기요청자 제외) → 1순위 `high`, 2순위 `medium` 배정(1명뿐이면 고급 1명+안내, 0명/Draft PR 정지 시 재시도 가능, 422 부분 실패 시 3순위 백업 1회 보충+미해결 실패 안내). 완료 시 `dismissPrReviewPrompt`·`flowRecordReviewEvent`·`flowAppendPrLog`·`completed` 저장 및 Track B/Zen 중복 팝업 억제(Rust `complete_autopilot`은 `pr_number`가 `None`이면 `review_requested_pr` 미기록).
