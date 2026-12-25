# JJDR Development Flow (AIDLC) Phase 1 MVP 구현 계획서

> **작성일**: 2026-12-24  
> **목표**: JJDR에 **"물 흐르듯 쉽고, 정신력 소모를 줄이며, 실제 개발 퀄리티를 높이는"** 경량 AIDLC 개발 플로우(`Plan → Build → Self-Review → PR → PR Fix → Merge`)를 Phase 1 MVP로 도입합니다.

> [!IMPORTANT]
> **핵심 설계 원칙 5가지**
> 1. **Git 오염 0% & 영구 문서 보관**: 작업 중 `<worktree>/.jjdr-flow/` (`.git/info/exclude` 자동 격리) → Worktree 삭제/머지 시 `%APPDATA%/jjdr/flow-archive/` 영구 자동 아카이브 (+ 필요시 `docs/` 내보내기).
> 2. **기본은 같은 세션, 새/다른 AI 세션은 옵션**: 0초 맥락 유지가 기본이며, 게이트 바 `[같은 세션 ▾]`에서 원할 때만 새 세션 또는 다른 AI 교차 실행을 선택.
> 3. **그 순간 1클릭 스킵 & 1시간 빌드(CI 의존) 프로젝트 배려**: 시작 전 복잡한 워크플로우 설정 없이 기본 Flow로 출발하고, 매 게이트에서 1클릭으로 스킵·점프 가능. 프로젝트 설정에 `CI 의존 (AI 로컬 전체 빌드 금지)` 스위치 제공.
> 4. **기존 `Alt+W` 좌문서|우터미널 + Zen 결재 UX 재사용**: 별도의 무거운 대시보드 대신 Radar / Glance / Zen / 터미널 헤더 어디서든 1클릭으로 `Alt+W` Flow 스플릿 진입.
> 5. **성능·리뷰 불변식 100% 준수**: Zero-Blur, 전 소스 파일 900줄 상한, 전용 `useFlowStore` O(1) 구독 격리(비-Flow Worktree 0-cost), 파일 폴링 타이머 0개(이벤트 기반 체크), 기존 `src-tauri/src/team/*` 리뷰 엔진 무침해.

---

## 1. 아키텍처 & 모듈 배치 (900줄 상한 · 구독 격리 설계)

기존 핵심 파일(`RadarWorktreeRow.tsx` 896줄, `useHerdrSync.ts` 889줄, `RadarGlanceStage.tsx` 878줄, `useAppStore.ts` 877줄)이 900줄 상한에 근접해 있으므로, **Flow 도메인을 완전히 독립된 모듈·스토어·훅으로 분리**해 기존 파일 변경을 최소화합니다.

```mermaid
flowchart LR
  subgraph Entry["1-Click 진입점 - O1 구독"]
    R["RadarWorktreeRow - FlowStageChip"]
    G["RadarGlanceStage - FlowGlanceStrip"]
    Z["ZenHeroCard - FlowZenGateBanner"]
    H["TerminalDrawerHeader - FlowHeaderPill"]
    M["WorktreeContextMenu - 전환 및 열기"]
  end

  subgraph Store["격리 상태 계층"]
    FS["useFlowStore - flowsByWorktree"]
    SYNC["useFlowSync - 0-rerender subscribe"]
  end

  subgraph UI["Alt+W 좌문서 우터미널 Flow 워크스페이스"]
    LP["DocTerminalLeftPane -> FlowLeftPaneShell"]
    ST["FlowStepperHeader - 점프 스킵 열람"]
    MD["MarkdownViewerModal / FlowDocEditor"]
    GB["FlowGateActionBar - 승인 수정 세션 스킵"]
  end

  subgraph Rust["Rust Backend - spawn_blocking"]
    CMD["commands/flow.rs"]
    STO["flow/storage.rs - .jjdr-flow 및 archive"]
    PRM["flow/prompts.rs - BuildPolicy 및 Context 주입"]
    WT["commands/worktrees.rs - 삭제 전 자동 아카이브"]
  end

  Entry --> LP
  LP --> ST
  LP --> MD
  LP --> GB
  GB --> CMD
  SYNC --> FS
  SYNC --> CMD
  CMD --> STO
  CMD --> PRM
  WT --> STO
```

---

## 2. 데이터 모델 & 파일 저장 규격

### 2.1 Worktree 내부 `.jjdr-flow/` 구조 (`.git/info/exclude` 자동 격리)

```text
<worktree>/.jjdr-flow/
├── flow.json           # 단계 상태·스킵 이력·목표·세션·PR 메타 (원자적 tmp+rename 저장)
├── prompt-latest.md    # 긴 지시문 전달용 임시 브리지 파일 (Windows CMD/PasteBurst 안전)
├── 01-plan.md          # Plan 단계 산출물
├── 02-self-review.md   # Self-Review 단계 산출물
├── 03-pr-draft.md      # PR 제목(1행 # Title) + 본문 초안
└── 04-pr-log.md        # PR 리뷰/수정 이력 로그 (자동 누적)
```

- **`.git/info/exclude` 격리 안전성**:
  - Linked Worktree의 `<worktree>/.git`은 디렉터리가 아닌 파일(`gitdir: ...`)이므로, `storage.rs`가 `commondir` 또는 메인 `<repo_path>/.git/info/exclude`를 해석해 `.jjdr-flow/`를 멱등 등록합니다.
  - `.gitignore`를 절대 수정하지 않으며, 동기 `std::process::Command::new("git")` 없이 순수 Rust 파일 I/O(`spawn_blocking`)로 처리합니다.

### 2.2 `FlowState` 스키마 (`src-tauri/src/flow/mod.rs` ↔ `src/types/flow.ts`)

| 필드 | 타입 | 설명 |
| :--- | :--- | :--- |
| `version` | `u32` (`1`) | 스키마 버전 |
| `id` | `String` | UUID |
| `project_id` | `String` | 소속 프로젝트 ID |
| `branch` | `String` | Worktree 브랜치명 |
| `goal` | `String` | 개발 아이템 목표 / 이슈 요약 |
| `current_stage` | `"plan" \| "build" \| "self_review" \| "pr" \| "pr_fix" \| "merge"` | 현재 활성 단계 |
| `stages` | `Record<FlowStageId, FlowStageRecord>` | 각 단계별 `status` (`pending`/`active`/`awaiting_approval`/`done`/`skipped`), `started_ms`, `completed_ms`, `doc_file`, `doc_updated_ms`, `doc_revision`, `session_mode` |
| `waiting_for_answer` | `boolean` | AI가 `done`이지만 단계 문서가 미생성된 경우(질문 대기, 헛승인 방지) |
| `pr_number` / `pr_url` | `Option<u32>` / `Option<String>` | 연동된 PR 정보 |
| `created_ms` / `updated_ms` | `u64` | 생성·갱신 시각 |

### 2.3 `ProjectConfig` 확장 (하위 호환 `#[serde(default)]`)

- `build_policy?: "local" | "ci_only"` (기본 `"local"`):
  - `"ci_only"` 설정 시 Plan / Build / Self-Review 프롬프트에 *"이 프로젝트는 로컬 빌드가 매우 무거워 CI에 의존한다. 로컬 전체 빌드를 임의로 실행하지 말고 코드 구현·정적 검토에 집중하라"* 가드레일을 자동 주입하고, UI에서도 로컬 Verify 버튼 대신 `CI 검증` 배지만 표시합니다.
- `flow_context_docs?: string[]` (기본 `[]`):
  - 예: `["important/*.md", "CLAUDE.md"]`. Flow 시작·Plan·Self-Review 프롬프트에 필독 문서로 자동 주입됩니다.

### 2.4 영구 아카이브 (`%APPDATA%/jjdr/flow-archive/`)

- `teardown_worktree` 및 `teardown_worktrees_batch`에서 **Worktree 삭제 직전**에 `.jjdr-flow/`가 존재하면 `%APPDATA%/jjdr/flow-archive/<project_id>/<YYYY-MM-DD>_<branch_slug>_<short_ts>/`로 자동 복사 + `archive-meta.json` 저장.
- **유계 상한**: 프로젝트당 최대 `100`건 · 전체 최대 `400`건 FIFO 자동 정리.

---

## 3. 단계별 동작 & "그 순간 1클릭 스킵" 상태 머신

| 단계 | AI 실행 지시 | 결재 대기(`awaiting_approval`) 조건 | 하단 결재 바 1클릭 액션 |
| :--- | :--- | :--- | :--- |
| **1. `plan`** | 코드 수정 금지, `.jjdr-flow/01-plan.md` 작성 | AI `done` + `01-plan.md` 비어있지 않음 *(미생성 시 `질문 대기` 유지)* | **주 CTA**: `[✓ 승인 → 구현 시작]` (`Ctrl+Enter`) + `[같은 세션 ▾]` · **보조**: `[💬 수정 요청]`, `[✏️ 직접 편집]`, `[⏭ 스킵 → 구현]` |
| **2. `build`** | 승인된 `01-plan.md` 기반 구현 (`ci_only` 시 로컬 전체 빌드 금지) | AI `done` (또는 유저 수동 완료) | **주 CTA**: `[🔍 자체 리뷰 시작]` + `[같은 세션 ▾]` *(다른 AI 교차 리뷰 1클릭)* · **즉석 스킵**: `[⏭ 리뷰 스킵 → 바로 PR]` · **선택**: `[🧪 Verify]` *(로컬 빌드 프로젝트 + `verify_command` 있을 때만)* |
| **3. `self_review`** | `01-plan.md` 대비 `git diff` 누락·버그·회귀 검토 → `.jjdr-flow/02-self-review.md` | AI `done` + `02-self-review.md` 생성/갱신 | **주 CTA**: `[⚡ 지적 반영]` / `[🚀 PR 초안 & 생성]` · **즉석 스킵**: `[⏭ 바로 PR]` 또는 `[⏭ PR 스킵 · 완료]` |
| **4. `pr`** | `01-plan.md` + `02-self-review.md` + diff로 `.jjdr-flow/03-pr-draft.md` 초안 작성 | 초안 확인 후 `[✓ PR 생성]` 실행 → Track B / `authoredReviews` PR 감지 시 자동 `done` | **주 CTA**: `[✓ gh pr create 실행]` *(Draft 옵션)* · **보조**: `[✏️ 직접 편집]`, `[⏭ PR 스킵]` |
| **5. `pr_fix`** | 기존 `authoredReviews` 읽기 전용 연동 (`changes_requested`/코멘트 시 `active`, 코멘트 반영 시 `04-pr-log.md` 기록) | 전원 승인 시 자동 `done` / 수정 없이 승인 시 `skipped` | 기존 `[AI 코멘트 반영]` / `[재요청]` 연결 + `04-pr-log.md` 열람 |
| **6. `merge`** | `worktree.is_merged` 감지 시 자동 `awaiting_approval` | 머지 완료 감지 | **주 CTA**: `[🏁 아카이브 & Worktree 정리]` (`TeardownModal` 연동) |

- **상단 스테퍼 만능 리모컨**: 완료 단계(`✓`) 클릭 → 해당 문서 열람 · 미래 단계(`○`) 클릭 → 중간 단계 자동 `↷ 스킵` 처리 후 즉시 점프 · 스킵 단계(`↷`) 클릭 → 언제든 재실행 가능.

---

## 4. 구현 단계 및 변경 파일 목록

### Step 1: Rust 백엔드 Flow 코어 · 저장소 · 프롬프트 · IPC
- **[신규]** `src-tauri/src/flow/mod.rs` — `FlowState`, `FlowStageId`, `FlowStageStatus`, `FlowStageRecord`, `FlowArchiveSummary`, `BuildPolicy`, 상수/상태 전이 헬퍼 + 단위 테스트.
- **[신규]** `src-tauri/src/flow/storage.rs` — `.git/info/exclude` 멱등 등록(`commondir` 대응), `.jjdr-flow/` 초기화, `flow.json` 원자적 읽기/쓰기, 문서 읽기/저장/mtime 조회, `prompt-latest.md` 기록, `docs/` 내보내기, 영구 아카이브 생성·목록·조회·유계 프루닝(`100`/`400`) + 단위 테스트(`tempfile` + 실제 Git `status` 검증).
- **[신규]** `src-tauri/src/flow/prompts.rs` — `Plan`, `Plan Revise`, `Build`, `Self-Review`, `Self-Review Fix`, `PR Draft` 프롬프트 빌더 (`build_policy == "ci_only"`, `verify_command`, `flow_context_docs` 자동 주입) + 단위 테스트.
- **[신규]** `src-tauri/src/commands/flow.rs` — IPC 커맨드:
  - `flow_init_worktree`, `flow_scan_worktrees`, `flow_get_state`, `flow_check_stage_doc`, `flow_build_stage_prompt`, `flow_transition_stage`, `flow_skip_to_stage`, `flow_save_doc`, `flow_export_doc`, `flow_append_pr_log`, `flow_list_archives`, `flow_read_archive_doc`.
- **[수정]** [projects.rs](file:///k:/Antigravity_Projects/gitbase/jjdr/src-tauri/src/store/projects.rs) — `ProjectConfig`에 `build_policy: Option<String>`, `flow_context_docs: Vec<String>` (`#[serde(default)]`) 추가.
- **[수정]** [worktrees.rs](file:///k:/Antigravity_Projects/gitbase/jjdr/src-tauri/src/commands/worktrees.rs) — `teardown_worktree` 및 `teardown_worktrees_batch`에서 Worktree 삭제 직전 `archive_flow_if_exists(...)` 자동 호출(best-effort, 비블로킹 `spawn_blocking`).
- **[수정]** [lib.rs](file:///k:/Antigravity_Projects/gitbase/jjdr/src-tauri/src/lib.rs) — `pub mod flow;` 및 신규 Flow IPC 커맨드 등록.

### Step 2: 프론트엔드 Flow 타입 · 순수 엔진 · 브릿지 · 격리 스토어 · 0-리렌더 동기화 훅
- **[신규]** `src/types/flow.ts` — FE Flow 타입 및 상수 정의.
- **[신규]** `src/utils/flowMachine.ts` + `src/utils/flowMachine.test.ts` — 순수 상태 해석(단계 라벨·배지 톤·다음 추천 액션·즉석 스킵 타겟·브랜치명 자동 제안·세션 모드 헬퍼) + 단위 테스트.
- **[신규]** `src/services/tauriFlowBridge.ts` — `commands/flow.rs` 타입 안전 IPC 래퍼.
- **[신규]** `src/store/useFlowStore.ts` + `src/store/useFlowStore.test.ts` — 유계(`MAX=300`) `flowsByWorktree`, `activeFlowWorkspace`, `promoteFlowTarget`, `flowArchiveModalOpen` 격리 Zustand 스토어.
- **[신규]** `src/utils/flowWorkspace.ts` — `openFlowWorkspace(...)` (Companion 해제 → 우측 터미널 Attach → `docTerminalSplitMode = true` → 좌측 Flow 문서/패널 0ms 진입), `dispatchFlowPromptToSession(...)` (긴 프롬프트는 `.jjdr-flow/prompt-latest.md` 기록 후 짧은 1줄 참조 지시문 전송; 기본 같은 세션 `sendTerminalText` / 옵션 `launchSession` 새 세션·다른 AI 기동).
- **[신규]** `src/hooks/useFlowSync.ts` — `AppSyncControllers`에 마운트되는 0-리렌더 `useAppStore.subscribe` 훅:
  - Worktree 목록 로드/변경 시 배치 스캔(`flow_scan_worktrees`, 비-Flow 워크트리 캐시로 중복 I/O 차단).
  - Flow 워크트리의 AI 세션이 `running → ready/done` 전이하는 순간에만 `flow_check_stage_doc` 호출 → 문서 있으면 `awaiting_approval`, 없으면 `waiting_for_answer`.
  - 기존 `authoredReviews` / `myOpenPrByProjectBranch` / `worktree.is_merged` 변화를 읽기 전용으로 관찰해 `pr` / `pr_fix` / `merge` 자동 동기화.
  - Worktree 삭제 시 `useFlowStore` 즉시 정리.
- **[수정]** [domain.ts](file:///k:/Antigravity_Projects/gitbase/jjdr/src/types/domain.ts) — `ProjectConfig`에 `build_policy?: "local" | "ci_only" | null`, `flow_context_docs?: string[]` 추가 (+4줄).
- **[수정]** [App.tsx](file:///k:/Antigravity_Projects/gitbase/jjdr/src/App.tsx) — `AppSyncControllers`에 `useFlowSync()` 추가, `AppModals`에 `React.lazy` `<FlowPromoteModal />` · `<FlowArchiveModal />` 독립 `<Suspense>` 마운트.

### Step 3: 생성 / 승격 / 프로젝트 설정 UI
- **[수정]** [CreateWorktreeModal.tsx](file:///k:/Antigravity_Projects/gitbase/jjdr/src/components/modals/CreateWorktreeModal.tsx) — 상단 `⚡ Quick (단발성)` | `🧭 Flow (개발 절차)` 2단 토글 추가. `Flow` 선택 시 목표(Goal) 입력 + 브랜치명 자동 제안 칩 노출. 생성 직후 `flow_init_worktree` + `Plan` 지시 자동 투입.
- **[신규]** `src/components/flow/FlowPromoteModal.tsx` — 기존 단발성 Worktree 1클릭 Flow 승격 모달(목표 입력 → `.jjdr-flow/` 초기화 + 라이브 세션에 `Plan` 지시 전송 + `Alt+W` Flow 스플릿 진입).
- **[수정]** [ProjectAdvancedSection.tsx](file:///k:/Antigravity_Projects/gitbase/jjdr/src/components/modals/ProjectAdvancedSection.tsx) & [ProjectModal.tsx](file:///k:/Antigravity_Projects/gitbase/jjdr/src/components/modals/ProjectModal.tsx) — `빌드 정책 (로컬 검증 / CI 의존·로컬 빌드 금지)` 토글 + `Flow 필독 규칙 문서` 입력란 추가.
- **[수정]** [TeardownModal.tsx](file:///k:/Antigravity_Projects/gitbase/jjdr/src/components/modals/TeardownModal.tsx) — Flow Worktree 정리 시 *"🧭 `.jjdr-flow/` 문서가 영구 아카이브에 자동 보관됩니다"* 안내 배지 표시.

### Step 4: `Alt+W` Flow 좌문서 워크스페이스 (핵심 결재 & 스킵 경험)
- **[신규]** `src/components/flow/FlowStepperHeader.tsx` — 상단 1줄 인터랙티브 스테퍼(`Plan · Build · Review · PR · Fix · Merge`), 완료/활성/결재대기/스킵 표시, 클릭으로 과거 문서 열람 또는 미래 단계 즉석 스킵/점프, `[📁 docs/ 내보내기]`, `[Alt+W 나가기]`.
- **[신규]** `src/components/flow/FlowDocEditor.tsx` — `[✏️ 직접 편집]` 인라인 Markdown 편집기 (`[저장]` / `[저장 & 승인]` / `[취소]`, `Ctrl+S` 지원).
- **[신규]** `src/components/flow/FlowGateActionBar.tsx` — 하단 1줄 결재 바: 단계별 주 CTA + `Ctrl+Enter` 도장 SFX(`playZenTicketStampSfx`), `[같은 세션 ▾]`(기본 같은 세션 / 옵션 새 세션·다른 AI), `[💬 수정 요청]` 인라인 1줄 피드백 입력, 그 순간 1클릭 스킵 버튼.
- **[신규]** `src/components/flow/FlowLeftPaneShell.tsx` — `FlowStepperHeader` + 중앙(`FlowDocEditor` 또는 기존 `MarkdownViewerModal inlineMode` / `CodeViewerModal inlineMode` / 진행·대기 뷰) + `FlowGateActionBar` 조합.
- **[수정]** [DocTerminalLeftPane.tsx](file:///k:/Antigravity_Projects/gitbase/jjdr/src/components/modals/DocTerminalLeftPane.tsx) — Flow Worktree 활성 시 `<FlowLeftPaneShell />` 렌더링, 일반 파일 탐색 모드 전환 또는 비-Flow Worktree에서는 기존 동작(`S7-12`) 100% 보존.
- **[수정]** [escapeCascade.ts](file:///k:/Antigravity_Projects/gitbase/jjdr/src/utils/escapeCascade.ts) & [docSplitWorkspace.ts](file:///k:/Antigravity_Projects/gitbase/jjdr/src/utils/docSplitWorkspace.ts) — Flow 편집기/피드백 닫기 → 코드 파일에서 Flow 문서 복귀 → `Alt+W` 종료 순으로 `Esc` 캐스케이드 연동.

### Step 5: 전 뷰 1클릭 진입점 & 영구 아카이브 브라우저 (물 흐르는 연결)
- **[신규]** `src/components/flow/FlowStageChip.tsx` — `RadarWorktreeRow`용 O(1) 초슬림 단계 알약(비-Flow `null` 0-cost), 클릭 시 `openFlowWorkspace(...)`.
- **[신규]** `src/components/flow/FlowGlanceStrip.tsx` — `RadarGlanceStage`용 미니 스테퍼 + `[📄 문서 보고 결재 (Alt+W)]` 카드.
- **[신규]** `src/components/flow/FlowZenGateBanner.tsx` — `ZenHeroCard`용 Flow 결재 연결 스트립(`[📄 문서 보고 결재 (Alt+W)]` 및 Build 완료 등 즉석 스킵/진행 지원).
- **[신규]** `src/components/flow/FlowHeaderPill.tsx` — `TerminalDrawerHeader` `#PR` 옆 `[🧭 Flow · Plan]` 1클릭 좌문서 토글 칩.
- **[신규]** `src/components/flow/FlowArchiveModal.tsx` — `React.lazy` 영구 아카이브 브라우저(`Ctrl+K` CommandPalette + `ZenRecapModal` 진입, 프로젝트 필터·검색·문서 클릭 시 `MarkdownViewerModal` 열람).
- **[수정]** 기존 뷰 소규모 진입점 연결 (전 파일 900줄 이하 유지):
  - [RadarWorktreeRow.tsx](file:///k:/Antigravity_Projects/gitbase/jjdr/src/components/board/RadarWorktreeRow.tsx) *(현재 896줄 → 인라인 뱃지 헬퍼 ~25줄을 `src/utils/radarRowHelpers.ts`로 선분리해 ~875줄로 여유 확보 후 `<FlowStageChip />` 추가)*
  - [RadarGlanceStage.tsx](file:///k:/Antigravity_Projects/gitbase/jjdr/src/components/board/RadarGlanceStage.tsx) (`<FlowGlanceStrip />`)
  - [WorktreeContextMenu.tsx](file:///k:/Antigravity_Projects/gitbase/jjdr/src/components/board/WorktreeContextMenu.tsx) (`Flow 모드로 전환` / `Flow 문서 열기`)
  - [ZenHeroCard.tsx](file:///k:/Antigravity_Projects/gitbase/jjdr/src/components/zen/ZenHeroCard.tsx) (`<FlowZenGateBanner />`)
  - [TerminalDrawerHeader.tsx](file:///k:/Antigravity_Projects/gitbase/jjdr/src/components/terminal/TerminalDrawerHeader.tsx) & [AttachedTerminalDrawer.tsx](file:///k:/Antigravity_Projects/gitbase/jjdr/src/components/terminal/AttachedTerminalDrawer.tsx) (`<FlowHeaderPill />`)
  - [CommandPalette.tsx](file:///k:/Antigravity_Projects/gitbase/jjdr/src/components/modals/CommandPalette.tsx) & [ZenRecapModal.tsx](file:///k:/Antigravity_Projects/gitbase/jjdr/src/components/zen/ZenRecapModal.tsx) (`Flow 아카이브 열기`)

### Step 6: 성능 계약 · 아키텍처 맵 · UI 시나리오 3축 동기화
- **[수정]** [performanceContracts.test.ts](file:///k:/Antigravity_Projects/gitbase/jjdr/src/utils/performanceContracts.test.ts) — `strictDirs`에 `"src/components/flow"` 추가.
- **[신규]** `docs/app_map/flow.md` + **[수정]** [APP_MAP.md](file:///k:/Antigravity_Projects/gitbase/jjdr/APP_MAP.md) 및 관련 하위 맵.
- **[수정]** [UI_SCENARIOS.md](file:///k:/Antigravity_Projects/gitbase/jjdr/docs/UI_SCENARIOS.md) (`Phase 10: Development Flow (AIDLC)` — `S10-1` ~ `S10-4`), [STATE_AND_PERSISTENCE_SCHEMA.md](file:///k:/Antigravity_Projects/gitbase/jjdr/docs/STATE_AND_PERSISTENCE_SCHEMA.md), [INTERACTION_AND_SHORTCUT_SPEC.md](file:///k:/Antigravity_Projects/gitbase/jjdr/docs/INTERACTION_AND_SHORTCUT_SPEC.md), [TEST_COVERAGE_MATRIX.md](file:///k:/Antigravity_Projects/gitbase/jjdr/docs/TEST_COVERAGE_MATRIX.md), [FAILURE_MODES_AND_RECOVERY.md](file:///k:/Antigravity_Projects/gitbase/jjdr/docs/FAILURE_MODES_AND_RECOVERY.md).

---

## 5. 주요 기술 함정 & 안전장치

1. **900줄 상한 선제 대응**: `RadarWorktreeRow.tsx`(896줄)는 헬퍼 선분리 후 `<FlowStageChip />` 연결, `useHerdrSync.ts`(889줄)와 `useAppStore.ts`(877줄)는 건드리지 않고 `useFlowSync.ts`/`useFlowStore.ts`로 완전 격리합니다.
2. **Linked Worktree `.git/info/exclude` 경로**: `<worktree>/.git`이 파일인 경우 `commondir`를 해석해 메인 `.git/info/exclude`에 기록하며, 실제 Git 저장소 Rust 테스트로 `git status --porcelain`이 완전히 비어 있음을 검증합니다.
3. **긴 프롬프트의 Windows CLI / PasteBurst 안전성**: 긴 멀티라인 지시문을 터미널에 직접 붙여넣지 않고 `.jjdr-flow/prompt-latest.md`에 저장한 뒤, 짧은 1줄 참조 명령(`Read .jjdr-flow/prompt-latest.md and follow the instructions...`)을 전송해 입력 깨짐·줄바꿈 오동작을 원천 차단합니다.
4. **AI 질문 vs 문서 완료 오판 차단**: `flow_check_stage_doc`에서 파일 존재 + 비어있지 않음 + 현재 라운드 시작 시각 이후 갱신을 확인해, AI가 질문을 던지며 멈춘 경우 헛승인 상태가 되지 않도록 방어합니다.
5. **리뷰 불변식 무침해**: `src-tauri/src/team/*`는 일절 수정하지 않으며, PR/리뷰 상태 연동은 기존 스토어의 읽기 전용 관찰로만 수행합니다.

---

## 6. 검증 계획 (Verification Plan)

구현 완료 후 모든 검증을 실행하고 결과를 `docs/aidlc_flow_phase1_test_results_2026-12-24.txt`에 저장합니다:
- `npm run test` — 기존 Vitest + 신규 `flowMachine.test.ts`, `useFlowStore.test.ts` ALL PASS
- `npm run check:perf` — Zero-Blur, 900줄 상한, `strictDirs`(`src/components/flow`), O(1) 구독 격리, ADE-Zero-Impact ALL PASS
- `npm run check:map` — `APP_MAP.md` 및 `docs/app_map/flow.md` 무결성 ALL PASS
- `npm run check:review` — 기존 팀 자동 리뷰 회귀 0건 ALL PASS
- `cargo test` (`src-tauri`) — `flow::storage` (`.git/info/exclude` Git clean 검증, 원자 저장, 영구 아카이브 FIFO) · `flow::prompts` (`ci_only` 빌드 금지 주입 검증) 포함 전체 Rust 테스트 ALL PASS
- `npm run build` — TypeScript + Vite 프로덕션 번들 무오류 확인
