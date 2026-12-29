# JJDR Flow · AI CLI Submit · Radar · Alt+W · Worktree 180s · PR 팝업 자동 닫힘 7대 개선 계획 (2026-12-29)

## 개요
Flow 개발 모드와 전 AI CLI(Codex, Gemini, Claude, Agy 등) 프롬프트 전달 안정성, 구현 단계 완료 판정 정확도 및 산출물 가시성, Radar/Alt+W/Alt+Shift+W 작업 전환성, Worktree 생성 타임아웃, PR 생성 하단 팝업 자동 닫힘까지 총 7대 항목과 3가지 추가 아이디어를 일괄 구현합니다.

## 7대 구현 항목
1. **전 AI CLI 조건부 Enter 제출 보정 (`aiSubmitGuard.ts`, `quickReply.ts`, `TerminalPresetBar.tsx`)**:
   - `terminal.send` 직후 Windows ConPTY / `PasteBurst`(Codex) / Ink `TextBuffer`(Gemini·Claude·Agy)에서 Enter가 줄바꿈으로 소비돼 입력창에 멈추는 문제를 해결합니다.
   - Plain Shell은 제외하고, 비-Shell AI CLI에서 유예 대기(`Codex 380ms` / `기타 280ms`) 후 `working`/`running`/`turn` 증가/프리뷰 실행 신호/`blocked` 권한창이 모두 아닐 때만 1차 Enter 보정, 이후 `550ms` 뒤 프롬프트가 여전히 composer에 남아 있을 때만 최후 1회 추가 보정(최대 2회, 오승인 0%).
2. **구현(Build) 단계 3-Layer 완료 판정 (`flowBuildCompletion.ts`, `machine.rs`, `registry.rs`, `commands/flow.rs`, `useFlowSync.ts`, `stageViewRegistry.ts`)**:
   - Layer 1: `ActionGate`의 `running -> ready|idle` 에지 시 즉시 `requestPreviewRefresh` + 유예(`ready 650ms` / `idle 1200ms`) 후 터미널 출력 질문·확인 요청 감지(완료 마무리 인사 화이트리스트 제외).
   - Layer 2: 질문이 없더라도 Rust에서 `--no-optional-locks status --porcelain` + `rev-list --count <base>..HEAD` 경량 교차 검증으로 변경 0건이면 `"no_changes"` 보수적 보류.
   - Layer 3: `build` 및 커스텀 `action_gate`의 `waiting_for_answer` 지원(Rust↔TS 레지스트리 1:1 동기화), `STAGE 02 · BUILD CHECK` / `"AI가 확인을 요청하며 멈춰 있습니다"` / `"아직 코드 변경이 감지되지 않았습니다"` UI 분기, `Build` 프롬프트 1줄 가이드 추가.
3. **Radar Flow 카드 더블클릭 Flow 진입 & Zen 단일클릭 유지 (`RadarWorktreeRow.tsx`, `shortcutActions.ts`, `flowWorkspace.ts`)**:
   - Radar 카드 단일 클릭은 기존처럼 Glance 선택 유지, 카드 전역 **더블클릭** 및 키보드 `Enter`, `FlowStageChip` 클릭으로 Flow 모드 진입(우측 래퍼 통째 `stopPropagation` 제거, 전용 버튼만 개별 격리).
   - Zen 모드는 기존 단일 클릭 Flow 진입 그대로 유지.
4. **`Alt+W` 스마트 `좌문서 | 우터미널` 복원 + `Alt+Shift+W` Flow 전환 단축키 (`docSplitWorkspace.ts`, `DocTerminalLeftPane.tsx`, `codeShortcutHelpers.ts`, `xtermHelpers.ts`, `useFlowSync.ts`)**:
   - 스플릿 닫힘 → `Alt+W`: Flow 워크트리여도 기존 `좌문서 | 우터미널` 진입.
   - Flow 모드 열림 → `Alt+W`: 즉시 `좌문서 | 우터미널`로 전환 (`browseAllFiles: true`).
   - 좌문서 열림 → `Alt+W`: 스플릿 닫기(`closeDocTerminalSplitMode`).
   - `Alt+Shift+W`: XTerm 포커스 중에도 작동하는 Flow 모드 전용 토글/전환 단축키 추가, 좌문서 상단 `[Flow로 전환]` 칩 제공, 비-Flow 스플릿에서 백그라운드 Flow 문서 덮어쓰기 차단.
5. **Worktree 생성 타임아웃 120s → 180s (3분) 일괄 상향 (`worktree.rs`, `sparse_checkout.rs`, `worktree_recovery.rs`, `terminals.rs`, `RadarCreatingWorktreeRow.tsx`)**:
   - `USER_WORKTREE_ADD_TIMEOUT`, `WORKTREE_AUX_GIT_TIMEOUT`, `TREE_INSPECT_TIMEOUT`, `SPARSE_CONFIG_TIMEOUT`, `WORKTREE_RECOVERY_CHECKOUT_TIMEOUT`, `TERMINAL_RUN_RPC_TIMEOUT` 모두 `180s` 상향 + 30초 경과 안내 `1~3분` 갱신.
6. **구현 단계 경량 Git 산출물 요약 카드 + 파일 클릭 `CodeViewer` 점프 + 진행 중 미니 카운터 (`build_summary.rs`, `FlowBuildArtifactCard.tsx`, `FlowDecisionHeroCard.tsx`, `FlowWorkingHero.tsx`, `FlowLeftPaneShell.tsx`)**:
   - 온디맨드 `flow_get_build_summary` IPC (`merge-base` 기준 커밋+미커밋+untracked 합산, 100파일 캡, `.jjdr-flow/` 제외, `--no-optional-locks`).
   - `FlowBuildArtifactCard`로 수정 파일 수·`+add/-del`·파일 목록 표시, 파일 클릭 시 좌측 `CodeViewer`(삭제 파일은 Diff 모달) 열람 및 `Esc` 복귀.
   - `FlowWorkingHero` 구현 진행 중 기존 스토어 값(0 IPC) 기반 1줄 미니 변경 카운터 표시.
7. **하단 PR 생성 팝업(`PrReviewPromptBar`) 10분 자동 닫힘 (`PrReviewPromptBar.tsx`)**:
   - `PR_REVIEW_PROMPT_AUTO_DISMISS_MS = 600_000` 단일 `setTimeout` 적용(0% CPU, 후보 변경/클릭/언마운트 시 즉시 정리, 만료 시 로컬 해제 및 `dismissPrReviewPrompt` 호출).
