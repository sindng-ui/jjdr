# 최종 점검 이슈 수정 + Flow PR 즉각 감지 · 리뷰 모달 통합 · Quiet Luxury 리빌딩 & `v0.9.3-beta.2` 릴리즈 계획

- **작성일**: 2026-12-29
- **대상 버전**: `0.9.3-beta.1` → `0.9.3-beta.2` (`main` push 시 `.github/workflows/release.yml` 자동 프리릴리즈)
- **목적**: 미푸시 워킹트리 최종 점검에서 발견된 9건의 성능·안정성·회귀 이슈와 형님 추가 요청 3건(총 12건)을 일괄 수정하고 전 자동 검증 게이트 통과 후 `v0.9.3-beta.2` 배포

---

## 1. 최종 점검 발견 이슈 수정 (9건)

1. **`FlowWorkingHero` / `FlowLeftPaneShell` `useShallow` 객체 할당 제거**: 원시 문자열 셀렉터(`"${d}:${a}:${del}"`)로 전환해 워크트리 틱 불필요 리렌더 0건 보장.
2. **`FlowLeftPaneShell` `buildSummaryLoading` 고착 해제**: `!shouldLoadBuildSummary` 및 `normWt` 전환 시 즉시 `false` 리셋.
3. **`aiSubmitGuard` UI 비블로킹 + 빈 입력창/권한/Trust 가드**: `dispatchQuickReply`·`TerminalPresetBar`에서 `ensureAiPromptSubmitted` 비동기화(930ms 대기 제거), `hasExplicitlyEmptyComposer`·`PERMISSION_PREVIEW_RE`·`isTrustFolderPromptVisible` 안전 가드 추가.
4. **`flow/build_summary.rs` Git 엣지케이스 보강**: `-c core.quotepath=false`, `status --porcelain -uall`, `resolve_numstat_rename` rename 중복 제거, `is_char_boundary` 안전 슬라이싱, 빈 `default_branch` `"main"` 폴백 + 통합 테스트.
5. **`Alt+W` 파일 탐색 → Flow 복귀 정리 (`returnToFlowFromBrowseFiles`)**: 열린 코드/마크다운 뷰어 타깃을 원자 정리하고 `docVersionTick` 증가로 Flow 카드 즉시 복귀.
6. **커스텀 `ActionGate` 산출물 카드 일반화**: `isCodeEditActionGate`로 `build`뿐 아니라 커스텀 `ActionGate`에도 `FlowBuildArtifactCard` 제공.
7. **`package.json` 회귀 게이트 등록**: `check:flow`에 `flowBuildCompletion.test.ts`·`aiSubmitGuard.test.ts`, `check:review`에 `PrReviewPromptBar.test.ts` 포함.
8. **`PrReviewPromptBar` 타이머 종료 시 타 후보 영속 해제 차단**: `dismissPrReviewPrompt`를 일치 `candidateKey` 내부로 이동.
9. **`MarkdownViewerModal` 인라인 종료 안전화**: `toggleDocTerminalSplitMode()` 대신 `closeDocTerminalSplitMode()` 호출.

---

## 2. 추가 UX 개선 (3건)

10. **Stage 4 PR 생성 직후 즉각 감지 & `DETECTING PR` 로딩 UX**:
    - `flowViewState.ts`: 120줄 전체 스캔 + 1~3줄 줄바꿈/ANSI/박스 테두리 복원 + `/pull|pulls/`.
    - `flow/pr_detect.rs` + `github_api.rs::fetch_open_pull_for_branch` + `commands/flow_recovery.rs::flow_detect_branch_pr`: Tier 0 폴러 캐시 → Tier 1 REST `head=` 단건 → Tier 2 `gh pr view`.
    - `useFlowPrDetection.ts` + `stageViewRegistry.ts` (`"detecting"`): 턴 종료 직후 `STAGE 04 · DETECTING PR` 로딩 히어로 표시 및 2-shot(250ms·2.5s) 자동 감지 → 즉시 Stage 5 `code_review` 전이 + 수동 `[생성된 PR 다시 확인 (GitHub 조회)]` 폴백.
11. **Stage 5 리뷰어 선택 `ReviewerPickerModal` 단일화**:
    - `FlowQuickReviewerBanner.tsx` 삭제.
    - `ReviewerPickerModal.tsx`: 이미 요청된 리뷰어 즐겨찾기 중복 제외, `Ctrl+Enter` 제출 단축키, Flow `flowRecordReviewEvent("requested", ...)` 자동 동기화.
12. **Stage 5 `FlowCodeReviewWorkspace` · `FlowPrReviewPanel` Quiet Luxury 미니멀 리빌딩**:
    - `max-w-[480px]` 중첩 박스 0개 단일 카드, 슬림 1줄 텔레메트리, 1줄 상태 헤드라인·부제, 인라인 리뷰어 칩 + `+` 버튼, `waiting_review` 시 Loud 버튼 0개, 단일 헤어라인 유틸리티 행(`AI 수정 · 재리뷰 · 이력 N ∨ · 04-pr-log.md` / 우측 `정리 단계로 →`)으로 인지 부하 최소화 및 기능 0% 손실.

---

## 3. 검증 및 릴리즈 절차

- `npm run check:perf`, `npm run check:map`, `npm run check:flow`, `npm run check:review`, `npm run test`, `cargo test --manifest-path src-tauri/Cargo.toml`, `npm run build` 전부 0 failure 확인.
- 수정·신규 `.ts`/`.tsx`/`.rs` 전 파일 `<= 900`줄 확인.
- 결과를 `docs/final_check_v0_9_3_beta_2_test_results_2026-12-29.txt`에 저장 후 커밋 → `npm run version:beta` (`0.9.3-beta.2`) → 릴리즈 커밋 → `git push origin main`.
