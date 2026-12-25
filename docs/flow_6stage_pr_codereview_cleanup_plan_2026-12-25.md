# Flow 6단계 재설계 구현 계획서 (2026-12-25)

## 1. 배경 및 해결 목표
1. **4단계 `PR` 오표시 버그 수정**: `gh pr create` 실행 중 0-API 터미널 파서가 PR URL을 먼저 감지해 `flow.pr_number`를 채울 때 AI가 아직 마무리 응답을 쓰고 있음에도 `FlowWorkingHero`가 `"PR 피드백을 반영하고 있습니다"`를 출력하던 문제를 근본 해결한다.
2. **6단계 파이프라인 역할 분리 (`계획 → 구현 → 자체리뷰 → PR → 코드리뷰 → 정리`)**:
   - **4단계 `PR` (`pr`)**: 오직 PR 생성(`gh pr create` / 선택적 `03-pr-draft.md`)까지만 담당. 리뷰어 지정·피드백 UI 완전 제외.
   - **5단계 `코드리뷰` (`code_review`)**: 장기 진행 및 반복 루프(리뷰어 자동 제안·지정 → 리뷰 요청 → 피드백 수신 → AI 수정 반영 → 재요청)를 라운드/카운터/콤팩트 타임라인으로 복잡하지 않게 추적하는 전용 워크스페이스(`FlowCodeReviewWorkspace`).
   - **6단계 `정리` (`cleanup`)**: GitHub에서 직접 머지한 뒤 돌아오는 흐름에 맞춘 맞춤형 마무리 허브(`FlowCleanupWorkspace`) — 메인 프로젝트 레포 `docs/pr-archive/<PR폴더>/` 번들 저장(`README.md` 자동 요약 포함), JJDR 영구 아카이브, Worktree/브랜치/Flow 정리 방식 3-Way 선택, PR 완료 요약 클립보드 복사, 선택적 AI 회고 요약(`05-summary.md`).

## 2. 하위 호환성
- Rust `FlowStageId`에 `#[serde(alias = "pr_fix")] CodeReview`, `#[serde(alias = "merge")] Cleanup` 적용.
- 직전 5단계 `flow.json`(`current_stage == pr && pr_number.is_some()`이고 `code_review` 누락)은 `ensure_all_stages()`에서 자동으로 `pr(Done)` → `code_review(Active)`로 무손실 승격.
- `FlowState.review_tracker`는 `#[serde(default)]` 적용 및 50건 FIFO 유계 상한 유지.

## 3. 모듈 분할 (900줄 상한 · Zero-Blur · O(1) 구독 준수)
- Rust 신규: `src-tauri/src/flow/review_tracker.rs`, `src-tauri/src/flow/cleanup.rs`
- Rust 수정: `src-tauri/src/flow/{mod,storage,prompts}.rs`, `src-tauri/src/commands/flow.rs`, `src-tauri/src/lib.rs`
- FE 신규: `src/components/flow/FlowCodeReviewWorkspace.tsx`, `src/components/flow/FlowCleanupWorkspace.tsx`, `src/utils/flowCleanupSummary.ts`, `src/utils/flowCleanupSummary.test.ts`
- FE 수정: `src/types/flow.ts`, `src/services/tauriFlowBridge.ts`, `src/store/useFlowStore.ts`, `src/utils/{flowMachine,flowViewState,flowWorkspace}.ts`, `src/hooks/{useFlowSync,useFlowPaneActions}.ts`, `src/components/flow/{FlowWorkingHero,FlowLeftPaneShell,FlowDecisionHeroCard,FlowPrReviewPanel,FlowQuickReviewerBanner,FlowGateActionBar,FlowStepperHeader,FlowGlanceStrip}.tsx`

## 4. 검증 게이트
- `npm run check:map`, `npm run check:perf`, `npm run check:flow`, `npm run check:review`, `npm run test`, `cargo test --manifest-path src-tauri/Cargo.toml`, `npm run build` ALL PASS.
