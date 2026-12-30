# Flow Autopilot 엣지 케이스 11건 일괄 보강 및 성능 최적화 계획

- **작성일**: 2026-12-30
- **대상 커밋**: `30e7e86` (`feat(flow): add per-Flow Autopilot mode ...`) + 미커밋 터미널 탭 보강분 상호작용 검증
- **목표**: push 전 발견된 Flow Autopilot 치명적/높음/중간 엣지 케이스 11건과 30Hz 유휴 스캔 성능 누수를 일괄 해소하고 회귀 테스트·`APP_MAP`·가드레일 문서를 동기화한다.

---

## 1. 해결 대상 11건 요약

### Critical (무한 루프 · 영구 고착 · 조기 실패)
1. **`self_review_fix` 문서 미갱신 무한 넛지 루프**: `SyncStageDoc`가 기존 `doc_updated_ms` 보유 시 `started_ms`를 매번 갱신해 `started_ms` 기반 1회 넛지 키가 매번 무효화되던 결함 → `buildAutopilotSelfReviewNudgeKey` (`doc_revision` + `self_review_fix_attempts`)로 고정.
2. **`[이어서 진행]`(Resume) 영구 고착 / 무한 재정지 3종**:
   - `pr_is_draft` / `no_favorite_reviewers` 시 `"retryable_error"` 반환 + 수동 Resume 시그널(`markAutopilotManualResume`)로 `reviewRequestAttemptKey`/`prDetectAttempt`/`selfReviewNudgedKey` 자동 리셋.
   - `DOC_POST_POLITE_CLOSING_RE` 정중 마무리 필터 및 `isLikelySummaryOrTestLine` 테스트 불릿 필터 적용 + 수동 Resume 시 동일 `(stage, doc_revision, terminal.turn)` 스냅샷 1회 Human-Decision 우회.
3. **`pr_create` 지시 직후 0.3~3초 `herdr` working 지연 중 조기 `detect_pr` 발사**: `rt.activeDispatch && !rt.activeDispatch.sawRunning` 또는 `isFlowAutopilotDispatchBarrierActive(normWt)` 동안 다음 단계/PR 탐지 보류 + `dispatchAutopilotStagePrompt`에 `withFlowPaneDispatchGuard` 적용.
4. **Rust `complete_autopilot`의 `.or(self.pr_number)` 허위 기록**: `if let Some(num) = pr_number`로 변경해 리뷰 0건 완료 시 `review_requested_pr`를 절대 조작하지 않도록 보강.

### High (비동기 레이스 · 부팅/승격 오작동)
5. **부팅 Hydration 미대기 & `bootHold` 무음 고착**: `app.hydrated` 가드/구독 추가, `bootHoldUpdatedMsByWt` 무음 대기 대신 명시적 `app_restarted` 일시정지로 전환.
6. **비동기 `resolveVerifiedAutopilotStep` 및 5초 카운트다운 `executeNow` 재검증 누락**: `await` 직후 및 카운트다운 실행 시점 모두 최신 `stage`/`status`/`!isAiRunning`/`!isEditingDoc`/`!isFlowPaneDispatchActive()` 재검증.
7. **`useFlowSync` 800ms DocGate 재검사 ↔ Autopilot 충돌 & `self_review` 1회차 Auto-Nudge 차단**: `doc_gate` 분기에 `!isFlowAutopilotDispatchBarrierActive(normWt)` 추가, `willAutoNudge` 시 transient `waiting_for_answer: true` 선-`upsertFlow` 생략, `flowArtifactRecovery.ts`의 `dirtyCount > 0` 차단을 `build` 이전 읽기전용 단계로 정밀화.
8. **`FlowPromoteModal` 승격 시 Dispatch Guard 누락**: `withFlowPaneDispatchGuard` + `markFlowAutopilotDispatchBarrier` 적용.

### Medium & Performance
9. **`pr` 단계 `pr_number != null && next === "code_review"` `wait` 고착 방지**: `transition_stage(code_review)` 직접 반환.
10. **리뷰어 422 부분 실패 토스트 알림 · 핸들 정규화 룩업 · `dispatchedAddr` 반영 · `FlowPlanGoalCard` `계획 스킵` 시 Autopilot 토글 보존**.
11. **0-cost Fast-Path (`isFlowAutopilotWatchable`)**: `completed` / 비-자동복귀 `paused` Flow 잔존 시 매 30Hz `terminals` 틱 스캔 비용 0으로 절감.

---

## 2. 검증 게이트
- 모든 수정 파일 `<= 900`줄 확인
- `cargo test --manifest-path src-tauri/Cargo.toml -- flow::` & `herdr::`
- `npm run check:flow`, `npm run check:review`, `npm run check:perf`, `npm run check:map`, `npm run test`, `npm run build`
