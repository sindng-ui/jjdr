# Worktree Flow 최종 점검 하드닝 실행 계획서 (`2026-12-25`)

> **요청**: `git status` 전체 Worktree Flow(AIDLC) 구현 4축 최종 점검(`Re-render` / `Memory` / `CPU & I/O` / `Regression & Edge-Case`) 후 도출된 개선 묶음 A·B·C + 보너스 2종 일괄 적용 및 7대 검증 게이트 ALL PASS 달성.

---

## 1. Bundle A · Rust 백엔드 하드닝 (6개 파일)
- **`src-tauri/src/flow/storage.rs`**:
  - Worktree별 32-stripe 뮤텍스(`with_worktree_lock`), `EXCLUDE_LOCK`, `ARCHIVE_LOCK` 도입.
  - `write_atomic`에서 기존 파일 사전 삭제(`remove_file`) 제거 후 `[5, 10, 20, 40]ms` NTFS 백오프 `rename` + 폴백으로 크래시/AV 경합 데이터 유실 차단.
  - `ensure_git_info_exclude` raw-bytes 읽기로 비-UTF-8(CP949 등) 기존 항목 무손실 보존 및 non-`NotFound` 에러 전파.
  - `append_pr_log` UTF-8 `is_char_boundary` + 개행 경계 안전 1MiB 절삭(한글 멀티바이트 패닉 원천 차단).
  - `check_stage_doc` 단일 `metadata` + 4KB 스트리밍 검사, `export_flow_doc_to_project`/`archive_flow_if_exists`/`read_archive_doc` 1MiB 상한·심볼릭 링크 차단·UUID 6자리 아카이브 충돌 방지·`list_archives` 프로젝트 스코프 최적화.
- **`src-tauri/src/flow/mod.rs` & `regression_tests.rs`**:
  - `apply_stage_doc_check`에서 `PrFix` 오승격 차단 및 빠른 재수정(`prev_doc_mtime > 0`) 시 `m > prev_doc_mtime` 필수 조건 강화.
  - `sync_pr_and_merge`에서 `Active | AwaitingApproval` 승인 처리, `Pr → PrFix` 활성화, `has_changes_requested` 시 `Merge(Active)` 복귀, `Plan` 외 stale `waiting_for_answer` 무조건 소거.
  - `mod tests`를 `regression_tests.rs`로 통합(`mod.rs` 819줄 → 676줄) 및 신규 회귀 테스트 3종 추가.
- **`src-tauri/src/flow/prompts.rs`, `commands/flow.rs`, `commands/worktrees.rs`**:
  - `is_ci_only_build_policy` 대소문자 무시, `SelfReviewFix` 프롬프트 상단 `## Verdict: CLEAN` 갱신 지시 추가.
  - `FlowInitInput.preset` 추가, 쓰기 IPC 9종 + worktree 생성 `init_flow` 최상위 `with_worktree_lock` 직렬화, `flow_save_doc` 저장 전 상태 검증 및 `PrFix` 가드, `flow_prepare_stage_prompt` 변경 시에만 `flow.json` 저장.

---

## 2. Bundle B · Frontend Flow Core + 액션 훅 분리 (11개 파일)
- **`src/hooks/useFlowPaneActions.ts` (신규 분리)**:
  - `FlowLeftPaneShell.tsx`의 비동기 전이·저장·로컬 검증·중단 복구·PR 수정 지시 로직 전체를 전용 훅으로 분리(`FlowLeftPaneShell.tsx` 862줄 → 592줄).
  - `busyRef`/`mountedRef`/`activeWorktreeRef`/`viewingStageRef`로 동시 클릭·언마운트·워크트리 전환 레이스 원천 차단.
- **`src/utils/flowWorkspace.ts` & `src/utils/docSplitWorkspace.ts`**:
  - `withFlowPaneDispatchGuard`/`isFlowPaneDispatchActive`로 좌측 Flow 발송 중 Zen 우측 터미널 복귀 트리거 조기 언마운트 차단(`dispatchQuickReply` 3-인자 시그니처 유지).
  - `isTrustFolderPromptVisible`에 `isExplicitSecurityWarning` 차단 및 정규식 정밀화, `dismissTrustFolderPromptIfNeeded`에 `requestPreviewRefresh`·`live` 상태 확인 추가.
  - `syncFlowStageDocInLeftPane` 비동기 완료 시 `docTerminalSplitMode`/편집/파일 탐색/코드 뷰어/활성 워크트리 재검증 및 동일 타깃 스킵, `toggleDocTerminalSplitMode` 종료 시 `returnToZenInbox` 복귀 통일.
- **`src/hooks/useFlowSync.ts`**:
  - `scanGen` 단조 세대 카운터, 실패 시 재시도 허용, 필터 무관 `projects`/`worktreesByProject` + 단일 패스 `sessionsByFlowWt` 순회.
  - O(1) `previews` PR URL 패스트패스, `prSyncInFlight` 중복 차단, `settings.app_mode` 복귀 재스캔, `useFlowStore` 구독, LRU 맵 상한(400), `canAutoReturnFromZenFlow` 모달/파일탐색/코드뷰어 가드.
- **`src/store/useFlowStore.ts`, `tauriFlowBridge.ts`, `teardownUiCleanup.ts`, `modalGuard.ts`, `flowMachine.ts`, `flowViewState.ts`, `useFlowDispatchHandoff.ts`**:
  - `isSameFlowState` 완전 비교 + 단조 `updated_ms` 보호 + `removeFlows` 일괄 제거 + 고아 `activeFlowWorkspace`/`promoteFlowTarget` 정리 + `zenAutoOpenedStamps` LRU.
  - `flowCheckStageDoc` 인플라이트 병합, `cleanupUiForRemovedWorktrees` 비활성 Flow 포함 일괄 제거, `hasBlockingModalOpen` Flow 모달 통합, `detectSelfReviewNeedsFix` 마지막 `Verdict:` 우선·부정 문구 비오탐 차단, `extractPrUrlFromPreviewLines` 유계 `\d{1,9}`·32-bit 검증·마지막 매치, `resolveFlowPaneMode` `docSyncResolved`+`peekPlanDuringBuild` 지원.

---

## 3. Bundle C · Flow UI · 모달 · 기존 뷰 마감 + 보너스 개선 (17개 파일)
- **`FlowLeftPaneShell.tsx`**: `useFlowPaneActions` 위임 + 6개 `React.memo` 자식에 인라인 화살표 0개, `pr_fix` `markdown_viewer`에서도 `FlowPrReviewPanel` 유지, `docSyncResolved` 상태, plain-shell 부착 시 worktree AI 폴백 원시 boolean 셀렉터.
- **`FlowPromoteModal.tsx` (보너스)**: 프리셋(`Full`/`Hotfix`/`문서·리팩토링`) 선택기 + `Ctrl+Enter` 시작 + `busy` 중 닫힘 차단 + `returnToZenInbox` 전달.
- **`FlowGateActionBar.tsx`, `FlowDecisionHeroCard.tsx`, `FlowDocEditor.tsx`, `FlowPlanGoalCard.tsx`**: `.jjdr-run-spinner` → `.jjdr-dot-pulse` 교체, IME(`isComposing`/`229`)·`e.repeat`·`hasBlockingModalOpen`·`SELECT`/`contentEditable` 가드, `Escape`/외부 클릭 팝오버 닫힘, `Hotfix` Build 부제 분기.
- **`FlowArchiveModal.tsx`, `FlowWorkingHero.tsx`, `FlowPrReviewPanel.tsx`, `FlowZenGateBanner.tsx`, `FlowStepperHeader.tsx`, `FlowGlanceStrip.tsx`, `FlowHeaderPill.tsx`, `FlowStageChip.tsx`**: 아카이브 링크/코드 복사 안전 위임 + `Intl.DateTimeFormat` 호이스팅, `FlowWorkingHero` 원시 셀렉터 2종 분리, `FlowPrReviewPanel` `mountedRef`/`applyBusyRef` 보호, `FlowZenGateBanner` Rules of Hooks 준수 + `busyRef` + `acknowledgeReadySession`, `FlowHeaderPill` 불필요 구독 제거, `FlowStageChip` 스타일 호이스팅.
- **기존 뷰 3종**: `ZenModeView.tsx`(`docTerminalSplitMode` 시 터미널 포커스 탈취 방지), `CommandPalette.tsx`(메인·자동리뷰 워크트리 Flow 승격 차단), `radarRowHelpers.ts`(`warn` 톤 전용 변수 매핑 및 상수 호이스팅).

---

## 4. 문서 3축 동기화
- `docs/app_map/flow.md`, `docs/TEST_COVERAGE_MATRIX.md`, `important/ui_scenarios_guidelines.md`, `docs/STATE_AND_PERSISTENCE_SCHEMA.md`, `docs/FLOW_DEVELOPMENT_MODE_SPEC.md`, `important/flow_guardrails.md` 전면 동기화.
