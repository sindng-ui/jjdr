# Radar `(detached)` 근본 수정 · Git Worktree 하드닝 · 원클릭 브랜치 복구 구현 계획서

> **대상 범위**: 핵심 버그 수정 & Git/동기화 하드닝 + **아이디어 1 (일반 Worktree 실제 Detached HEAD 감지 경고 + 원클릭 브랜치 복구/생성)**
> **작성일**: 2026-12-24
> **핵심 원칙**: Zero-Blur 유지 · 전 파일 `900`줄 이하 유지 · O(1) 구독 격리 · 기존 리뷰 불변식(`R-INV-01` ~ `R-INV-16`) 무회귀

---

## 1. 해결할 문제 요약

1. **자동 리뷰 Worktree `worktree_meta` 덮어쓰기 레이스 & UI 폴백 누락**
   - [launcher.rs](file:///k:/Antigravity_Projects/gitbase/jjdr/src-tauri/src/team/launcher.rs#L783-L784)가 `save_worktree_meta`로 `"PR #N · 제목"`을 저장하지만 `jjdr:team-worktrees-dirty`는 터미널 실행 완료([L542](file:///k:/Antigravity_Projects/gitbase/jjdr/src-tauri/src/team/launcher.rs#L542)) 시점에야 발행됨.
   - 그 사이 프론트 [useDashboardWorkerSync.ts](file:///k:/Antigravity_Projects/gitbase/jjdr/src/hooks/useDashboardWorkerSync.ts#L49)의 2초 디바운스 `saveUiState`가 호출되면, [projects.rs](file:///k:/Antigravity_Projects/gitbase/jjdr/src-tauri/src/store/projects.rs#L436-L442)의 `save_ui_state`가 `worktree_meta` 전체를 덮어써 방금 저장된 자동 리뷰 메타가 증발함.
   - [RadarGlanceStage.tsx](file:///k:/Antigravity_Projects/gitbase/jjdr/src/components/board/RadarGlanceStage.tsx#L275-L278), [WorktreeContextMenu.tsx](file:///k:/Antigravity_Projects/gitbase/jjdr/src/components/board/WorktreeContextMenu.tsx#L449), [RadarWorktreeRow.tsx](file:///k:/Antigravity_Projects/gitbase/jjdr/src/components/board/RadarWorktreeRow.tsx#L621-L623) 툴팁에 자동 리뷰 전용 폴백이 빠져 있어 `(detached)`가 노출되며, 45초 주기 `gitTimer`([useHerdrSync.ts](file:///k:/Antigravity_Projects/gitbase/jjdr/src/hooks/useHerdrSync.ts#L451-L473))도 `getWorktreeMeta()`를 동시 갱신하지 않음.
2. **Git Worktree 생성·삭제·파싱 취약점**
   - `parse_worktree_porcelain`([worktree.rs](file:///k:/Antigravity_Projects/gitbase/jjdr/src-tauri/src/git/worktree.rs#L28-L79))이 `locked initializing` + `HEAD 0000...` 초기화 중 항목과 `rebase-merge/head-name` 리베이스 진행 상태를 구분하지 못함.
   - 일반 `create_worktree`([worktree.rs](file:///k:/Antigravity_Projects/gitbase/jjdr/src-tauri/src/git/worktree.rs#L199-L245))가 20초 타임아웃(`run_git`)에 실패 롤백이 없어 대형 레포에서 `locked initializing` detached 좀비가 남을 수 있음.
   - `remove_worktree`([worktree.rs](file:///k:/Antigravity_Projects/gitbase/jjdr/src-tauri/src/git/worktree.rs#L338-L456))가 `git worktree unlock` / `--force --force`를 호출하지 않아 잠긴 워크트리 삭제·롤백이 막힐 수 있음.
3. **일반 Worktree 실제 Detached HEAD 방치 위험 (아이디어 1)**
   - AI 워커가 `git checkout origin/main` 또는 `git checkout <sha>` 후 복귀하지 않으면 커밋 유실 위험이 생기는데, 현재는 `(detached)` 텍스트만 보이고 복구 수단이 없음(`EditWorktreeModal`도 `!target.branch`일 때 브랜치 섹션을 숨김).

---

## 2. 단계별 구현 계획

### Phase A · 백엔드 메타 보호 & 실시간 동기화

| 파일 | 변경 내용 |
| :--- | :--- |
| [projects.rs](file:///k:/Antigravity_Projects/gitbase/jjdr/src-tauri/src/store/projects.rs) | 순수 함수 `merge_ui_state_preserving_auto_review_meta(prev, incoming)` 추가: `save_ui_state` 실행 시 `prev.worktree_meta`에 존재하고 `is_auto_review_worktree_dir(key)`가 참이며 `incoming`에 누락된 자동 리뷰 메타를 자동 보존(일반 워크트리 수정/삭제 및 사용자의 자동 리뷰 직접 편집은 그대로 존중). |
| [orchestrator.rs](file:///k:/Antigravity_Projects/gitbase/jjdr/src-tauri/src/team/orchestrator.rs) | `TeamWorktreeMetaUpdatedEvent { worktree_path, meta }` 정의. `save_worktree_meta(&self, app: &AppHandle, norm_wt, meta)`가 `store.update_worktree_meta` 직후 `"jjdr:team-worktree-meta-updated"` 이벤트를 `"main"` 창으로 즉시 발행(0 git 프로세스 · 0ms 반영). |
| [launcher.rs](file:///k:/Antigravity_Projects/gitbase/jjdr/src-tauri/src/team/launcher.rs), [lifecycle.rs](file:///k:/Antigravity_Projects/gitbase/jjdr/src-tauri/src/team/lifecycle.rs), [recovery.rs](file:///k:/Antigravity_Projects/gitbase/jjdr/src-tauri/src/team/recovery.rs) | 모든 `save_worktree_meta` 호출부에 `app` 전달(기존 8곳 모두 `&AppHandle` 보유). |
| [tauriTeamBridge.ts](file:///k:/Antigravity_Projects/gitbase/jjdr/src/services/tauriTeamBridge.ts), [useHerdrSync.ts](file:///k:/Antigravity_Projects/gitbase/jjdr/src/hooks/useHerdrSync.ts) | `listenTeamWorktreeMetaUpdated` 리스너 추가 → 수신 즉시 `mergeWorktreeMeta` / `setWorktreeMeta(path, null)` 반영. 45초 `gitTimer`도 순수 RAM 조회 `getWorktreeMeta()`를 `listAllWorktrees()`와 병렬 호출(`mergeWorktreeMeta`는 무변경 시 동일 참조 유지). |

---

### Phase B · Git Worktree 파서·생성·삭제 하드닝 & 브랜치 복구 백엔드

> **파일 크기 관리**: [worktree.rs](file:///k:/Antigravity_Projects/gitbase/jjdr/src-tauri/src/git/worktree.rs)(527줄)가 900줄에 가까워지지 않도록 리베이스 감지·브랜치 복구 로직을 전용 신규 모듈 `src-tauri/src/git/worktree_recovery.rs`로 분리합니다.

| 파일 | 변경 내용 |
| :--- | :--- |
| [inspect.rs](file:///k:/Antigravity_Projects/gitbase/jjdr/src-tauri/src/git/inspect.rs), [domain.ts](file:///k:/Antigravity_Projects/gitbase/jjdr/src/types/domain.ts), [reconcileDashboard.ts](file:///k:/Antigravity_Projects/gitbase/jjdr/src/utils/reconcileDashboard.ts) | `WorktreeInfo`에 선택 필드 `rebase_branch: Option<String>` (`#[serde(default, skip_serializing_if = "Option::is_none")]`, TS `rebase_branch?: string \| null`) 추가 및 `worktreeEqual` 비교 항목 반영. |
| **신규** `src-tauri/src/git/worktree_recovery.rs` + [mod.rs](file:///k:/Antigravity_Projects/gitbase/jjdr/src-tauri/src/git/mod.rs) | ① `is_null_oid(head: &str) -> bool`: 40/64자리 `0` 해시 판별.<br>② `resolve_worktree_rebase_branch(wt_path: &Path) -> Option<String>`: 서브프로세스 없이 `wt_path/.git`(`gitdir:` 파일 또는 디렉터리) → `rebase-merge/head-name` 또는 `rebase-apply/head-name`을 직접 읽어 `refs/heads/` 제거 후 반환(`is_detached && !is_bare && !is_auto_review_worktree_dir`일 때만 실행, 평소 0 I/O).<br>③ `attach_worktree_branch(repo_path, worktree_path, branch_name, create_new) -> Result<String, String>`: 입력 검증(`check-ref-format --branch`, 선행 `-` 차단, 소속 워크트리 확인, 자동 리뷰 워크트리 차단, 리베이스 진행 중 차단) 후 `create_new=true`이면 `git checkout -b <branch>`(커밋·수정사항 100% 보존), `create_new=false`이면 기존 로컬 브랜치 존재 확인 후 `git checkout <branch>` 실행(`run_git_with_semaphore`, 20s 타임아웃). |
| [worktree.rs](file:///k:/Antigravity_Projects/gitbase/jjdr/src-tauri/src/git/worktree.rs) | ① `parse_worktree_porcelain_with_options(output, include_initializing)`: `locked` / `locked initializing` 라인 파싱. UI 목록(`list_worktrees_with_status`)은 `locked initializing` + `is_null_oid` 항목 스킵, 고아 청소(`list_worktree_paths_only`)는 `include_initializing=true`로 유지해 크래시 잔존물 청소 보장.<br>② `list_worktrees_with_status`: detached 일반 워크트리에서 `resolve_worktree_rebase_branch` 감지 시 `branch = rebase_branch.clone()`, `rebase_branch = Some(...)` 채우고 `is_merged`에 `!is_detached` 가드 추가.<br>③ `create_worktree`: `USER_WORKTREE_ADD_TIMEOUT = 120s`, `-c gc.auto=0 -c maintenance.auto=0 -c checkout.workers=0` 적용(LFS/서브모듈은 개발자 환경 보호를 위해 유지), 실패/타임아웃 시 기존 미존재 경로에 한해 `unlock` + `remove_worktree(force=true)` + `prune` 즉시 롤백.<br>④ `remove_worktree`: `force` 또는 재시도 시 `git worktree unlock` 선행 및 `git worktree remove --force --force` 지원해 `locked initializing` 좀비 영구 해소. |
| [commands/worktrees.rs](file:///k:/Antigravity_Projects/gitbase/jjdr/src-tauri/src/commands/worktrees.rs), [lib.rs](file:///k:/Antigravity_Projects/gitbase/jjdr/src-tauri/src/lib.rs), [tauriBridge.ts](file:///k:/Antigravity_Projects/gitbase/jjdr/src/services/tauriBridge.ts) | `attach_worktree_branch` Tauri 커맨드 등록 및 FE 브릿지 `attachWorktreeBranch(input)` 추가. |

---

### Phase C · 표시 로직 통합 & 아이디어 1 (Detached 경고 + 원클릭 브랜치 복구 UI)

> **파일 크기 관리**: [RadarWorktreeRow.tsx](file:///k:/Antigravity_Projects/gitbase/jjdr/src/components/board/RadarWorktreeRow.tsx)(813줄)와 [RadarGlanceStage.tsx](file:///k:/Antigravity_Projects/gitbase/jjdr/src/components/board/RadarGlanceStage.tsx)(821줄)가 900줄을 넘지 않도록 순수 표시 유틸 `src/utils/worktreeDisplay.ts`와 전용 배너 컴포넌트 `src/components/board/DetachedWorktreeBanner.tsx`로 분리합니다.

| 파일 | 변경 내용 |
| :--- | :--- |
| **신규** `src/utils/worktreeDisplay.ts` | ① `shortCommitSha(head)`, `extractWorktreeFolderSlug(path)`, `suggestRecoveryBranchName(path, sessionBranchHint, head)`<br>② `isUnexpectedDetachedWorktree(worktree, isAutoReview)`: `!isAutoReview && !worktree.is_bare && worktree.is_detached && !worktree.rebase_branch`<br>③ `resolveWorktreeDisplay(...)`: 일반·리베이스·자동리뷰·분리 HEAD 4가지 상태를 단일 진실 소스로 계산(`titleText`, `branchSubtitle`, `tooltipText`, `sessionNameBranch`, `isRebasing`, `isUnexpectedDetached`, `shortSha`).<br>  - 자동 리뷰: `PR #N · 제목` / `PR #N (임시 리뷰)` / `@sha` 사용 — `(detached)` 완전 제거.<br>  - 리베이스 중: `feat/foo` + `rebase 중` 표시.<br>  - 분리 HEAD(일반): 폴더 슬러그/세션 힌트 + `HEAD 분리 (@sha)` 표시, 새 세션 이름에도 `"main"` 대신 안전한 라벨 사용. |
| **신규** `src/components/board/DetachedWorktreeBanner.tsx` | `React.memo` + Zero-Blur 배너 컴포넌트.<br>- **분리 HEAD 상태**: 경고 배지(`HEAD 분리됨 (@a1b2c3d) · 커밋 유실 주의`) + 기본 제안 브랜치명이 채워진 인라인 입력창 + **원클릭 `[새 브랜치로 복구]`**(`attachWorktreeBranch(..., create_new: true)` → `listProjectWorktrees` 즉시 갱신 + 토스트) + **`[기존 브랜치 선택…]`**(`EditWorktreeModal` 오픈).<br>- **리베이스 진행 중 상태**: 차분한 안내 배지(`Git Rebase 진행 중 (feat/foo)`) + `git rebase --continue / --abort` 가이드 + `[터미널 열기]` 버튼. |
| [RadarWorktreeRow.tsx](file:///k:/Antigravity_Projects/gitbase/jjdr/src/components/board/RadarWorktreeRow.tsx) | `resolveWorktreeDisplay` 적용. 리베이스 중이면 `rebase` 미니 칩, 분리 HEAD(일반)이면 클릭 가능한 경고 칩 **`HEAD 분리`**(클릭 시 `EditWorktreeModal` 브랜치 복구 모드로 즉시 이동) 표시. 툴팁·세션명 폴백 통일. |
| [RadarGlanceStage.tsx](file:///k:/Antigravity_Projects/gitbase/jjdr/src/components/board/RadarGlanceStage.tsx) | O(1) 셀렉터로 `autoReviewJob` 단건 구독 → `resolveWorktreeDisplay` 적용(자동 리뷰 우측 큰 제목/서브타이틀에서 `(detached)` 완전 제거) + `<DetachedWorktreeBanner />` 마운트. |
| [WorktreeContextMenu.tsx](file:///k:/Antigravity_Projects/gitbase/jjdr/src/components/board/WorktreeContextMenu.tsx) | 메뉴 헤더에 `resolveWorktreeDisplay` 적용(자동 리뷰 `(detached)` 제거). 일반 분리 HEAD 워크트리일 때 **`브랜치 복구 / 새 브랜치 연결…`** 항목 노출. |
| [uiStoreTypes.ts](file:///k:/Antigravity_Projects/gitbase/jjdr/src/store/uiStoreTypes.ts), [EditWorktreeModal.tsx](file:///k:/Antigravity_Projects/gitbase/jjdr/src/components/modals/EditWorktreeModal.tsx) | `EditWorktreeTarget`에 선택 필드(`isDetached?`, `headSha?`, `rebaseBranch?`, `sessionBranchHint?`, `focusBranchRecovery?`) 추가 및 호출처(`RadarGlanceStage`, `WorktreeContextMenu`, `RadarWorktreeRow`, `ZenModeView`, `useZenDispatchActions`) 전달.<br>`EditWorktreeModal`에 **분리된 HEAD 브랜치 복구** 섹션 추가: ① **새 브랜치 생성(권장 · 커밋/수정사항 보존)** / ② **기존 로컬 브랜치로 전환**(분리 상태일 때만 `inspectGitRepo`로 로컬 브랜치 지연 로드) 2모드 지원. 리베이스 중에는 `git branch -m` 숨김 및 안내 문구 표시. |
| [TeardownModal.tsx](file:///k:/Antigravity_Projects/gitbase/jjdr/src/components/modals/TeardownModal.tsx) | `target.branch`가 비어 있을 때 빈 라벨/토스트 대신 `extractWorktreeFolderSlug` / `(detached)` 표시 및 `Also delete local Git branch` 체크박스 숨김. |

---

### Phase D · 테스트 · 문서 동기화 · 최종 성능/회귀 점검

1. **자동화 테스트 추가**
   - **Rust 단위/통합 테스트**:
     - `store::projects::tests`: `save_ui_state` 자동 리뷰 `worktree_meta` 보존 / 일반 워크트리 삭제 존중 / 자동 리뷰 직접 편집 존중
     - `git::worktree::tests`: `locked initializing` + null OID 필터링(`include_initializing=false` vs `true`), detached 시 `is_merged=false`
     - `git::worktree_recovery::tests` (실제 Git 임시 레포 통합 테스트): `rebase-merge`/`rebase-apply` `head-name` 복원, `attach_worktree_branch(create_new=true)` 커밋·dirty 보존 검증, `attach_worktree_branch(create_new=false)` 기존 브랜치 전환 검증, 리베이스 중·자동 리뷰·잘못된 브랜치명 거부 검증, `locked initializing` 워크트리 `remove_worktree(force=true)` 해제·삭제 검증
   - **Frontend 단위 테스트**:
     - `src/utils/worktreeDisplay.test.ts`: 4종 상태 표시·자동 리뷰 폴백·제안 브랜치명·`isUnexpectedDetachedWorktree`
     - `src/utils/reconcileDashboard.test.ts`: `rebase_branch` 변경 감지
2. **문서 동기화 (3축 체크리스트)**
   - `docs/worktree_detached_hardening_and_recovery_plan_2026-12-24.md` 저장 및 `npm run docs:archive`로 7일 경과 플랜 정리
   - `docs/app_map/{backend_core,backend_team,frontend_core,frontend_views,frontend_modals_viewers}.md` 업데이트 (`npm run check:map` PASS)
   - [docs/UI_SCENARIOS.md](file:///k:/Antigravity_Projects/gitbase/jjdr/docs/UI_SCENARIOS.md) (`S2-3`, `S2-4`, `S2-5`, `S2-7`, `S2-8`), [docs/FAILURE_MODES_AND_RECOVERY.md](file:///k:/Antigravity_Projects/gitbase/jjdr/docs/FAILURE_MODES_AND_RECOVERY.md) (`F10`), [docs/REVIEW_SYSTEM_INVARIANTS.md](file:///k:/Antigravity_Projects/gitbase/jjdr/docs/REVIEW_SYSTEM_INVARIANTS.md) (섹션 7.3 & `R-INV-11`), [docs/STATE_AND_PERSISTENCE_SCHEMA.md](file:///k:/Antigravity_Projects/gitbase/jjdr/docs/STATE_AND_PERSISTENCE_SCHEMA.md), [docs/TEST_COVERAGE_MATRIX.md](file:///k:/Antigravity_Projects/gitbase/jjdr/docs/TEST_COVERAGE_MATRIX.md) 동기화
3. **검증 커맨드 및 결과 저장 (`docs/worktree_detached_hardening_and_recovery_test_results_2026-12-24.txt`)**
   - `npm run test`
   - `npm run check:perf` (900줄 상한 · Zero-Blur · 구독 격리 계약 포함)
   - `npm run check:review` (FE 18+ 스위트 + Rust 리뷰 전체 테스트)
   - `npm run check:map`
   - `npm run build`
   - `cargo test --manifest-path src-tauri/Cargo.toml`
   - 구현 완료 후 성능·리렌더·메모리·리그레션 재점검

---

> **형님, 위 계획서 검토하시고 마음에 드시면 `Proceed` 버튼을 눌러주세요!** 누르시면 바로 Phase A부터 순서대로 깔끔하게 구현하고 전체 검증까지 마쳐서 보고드리겠습니다.
