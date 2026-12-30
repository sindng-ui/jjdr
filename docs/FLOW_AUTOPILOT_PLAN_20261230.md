# Flow 자동 진행(Autopilot) 구현 계획서

- **작성일**: 2026-12-30
- **목표**: `계획(Plan) → (커스텀) → 구현(Build) → (커스텀) → 자체 리뷰 & 자동 수정(Self-Review / Fix) → (커스텀) → PR 생성(PR) → (PR 후 커스텀) → 즐겨찾기 2명(고급 1 · 중급 1) 코드 리뷰 요청`까지 Flow 단위 옵트인(Default OFF)으로 자동 진행하며, Human Decision 발생 시 안전 정지(`Paused`) 및 AI 재개 시 자동 복귀(`auto_resumable`)를 지원.

---

## 1. 확정 정책

1. **Default OFF · Flow별 ON/OFF**: 모든 Flow는 기본 `autopilot.enabled = false`. 시작 시점(`FlowPlanGoalCard`, `FlowPromoteModal`) 및 진행 중 언제든(`FlowStepperHeader`) Flow별로 ON/OFF 토글.
2. **종착점**: `code_review` 단계 자동 리뷰 요청 완료 시 `completed` (파이프라인에 `code_review`가 없으면 `pr` 완료 시 종료; `code_review` 이후 단계는 자동 실행하지 않음).
3. **5초 취소 가능 카운트다운**: 단계 완료 후 `5,000ms` 브레이크 카운트다운 동안 `[지금 진행]` / `[⏸ 멈추기]` 제공.
4. **Human Decision 안전 정지 & 자동 복귀**: 질문·선택지·권한 승인·보안경고·0-변경 시 `paused (auto_resumable: true)`. 사용자가 터미널에서 답변·승인해 AI가 `running`으로 재개하면 자동으로 `running` 복귀. 반면 무한루프(`self_review_max_fixes` 2회 상한)·PR 미감지·Draft PR·즐겨찾기 0명·팀 OFF·세션 중단·수동 일시정지는 `auto_resumable: false` 유지.
5. **자동 리뷰 요청 (즐겨찾기 2명: 1명 고급 + 1명 중급)**: `inspectPrForReviewRequest(..., manual: true)`의 canonical `repo_url`로 `readFavoriteReviewers(repoUrl)` 조회 → 본인·작성자·기요청자 제외 → 1순위 `high`(고급), 2순위 `medium`(중급). 1명뿐이면 1명(고급) 요청 + 안내 토스트. 0명이면 `paused(no_favorite_reviewers)`. 422 부분 실패 시 3순위 이후 즐겨찾기 백업으로 실패 슬롯 티어 최대 1회 보충.
6. **Custom 단계 지원**: 동적 파이프라인(`getEffectiveFlowPipeline` / `getNextActiveStage`)을 따라 모든 `doc_gate` / `action_gate` 커스텀 단계 진행(PR 직후 `pending` 커스텀 자동 시작 포함; `allow_code_edits: false` 커스텀 ActionGate는 0-변경 허용).

---

## 2. 사전 파악한 16가지 장애 요인 & 선제 대비책

1. **형식적 승인 질문 오탐** → `PromptContext.autopilot` 전용 블록(Stage Boundary 유지 + 완료 시 확인 질문 금지 + 진짜 결정 시만 문서 미작성 후 질문).
2. **비-Build 단계 Human Decision 누락** → 전 단계 공용 순수 감지기 `flowHumanDecision.ts` (`terminal.status` + `read_terminal_screen_tail` + 최신 프리뷰 통합 검사).
3. **권한 프롬프트(`needs_you`) 중 강행** → `needs_you`/`isPermissionApprovalPending` 시 전이 차단 + 4초 유예 후 `paused(permission_pending, auto_resumable: true)`.
4. **DocGate 문서 미생성** → 질문 없으면 기존 1회 `SyncStageDoc` 넛지 대기 → 미생성 지속 시 `paused(missing_doc)`.
5. **Self-Review ↔ Fix 무한 루프** → `self_review_fix_attempts` 영속 카운터 + 상한 `2회` 초과 시 `paused(self_review_max_fixes)`.
6. **Self-Review Fix 후 `02-self-review.md` 미갱신 고착** → Fix 턴 종료 후 800ms 유예에도 mtime 미변경이면 1회 `SyncStageDoc` 자동 넛지, 재실패 시 `paused(missing_doc)`.
7. **Build 0-변경 vs 검증 전용 Custom ActionGate 충돌** → `allow_code_edits: true`만 0-변경 정지(`no_changes`), `false`는 정상 전진.
8. **PR 직후 커스텀 단계 `pending` 고착** → `code_review` 이전 `pending` 커스텀 단계 자동 시작, `code_review` 이후 단계 미실행.
9. **Flow 패널 닫힘 시 중단 & 포커스 납치** → `AppSyncControllers` 전역 0-리렌더 훅 `useFlowAutopilot.ts` + 백그라운드 3-shot PR 감지 + `stealFocus: false` 비-납치 전송.
10. **전송 직후 0.3~3초 지연 이중 발송·조기 완료 오판** → 워크트리별 8초 Dispatch Barrier + 실행 관측(`sawRunning`) + 18초 무응답 워치독(`dispatch_no_response`).
11. **PR 생성 실패 / 기존 PR / Draft PR** → 3-shot(`300ms`→`2.5s`→`5.5s`) 3-Tier 감지 + Draft PR `paused(pr_is_draft)`.
12. **즐겨찾기 리뷰어 키 불일치·부족·422 실패·중복 요청** → canonical `candidate.repo_url` + 본인/작성자/기요청자 제외 + 1순위 `high`/2순위 `medium` + 422 1회 백업 보충 + 3중 멱등 가드.
13. **Track B PR 팝업 동시 충돌** → Autopilot running 중 Track B 팝업 억제 + 자동 요청 완료 시 `dismissPrReviewPrompt`.
14. **Zen Inbox 자동 오픈 깜빡임** → `tryAutoOpenZenFlowCard`에서 `autopilot === running` 스킵 (`paused` 시 정상 노출).
15. **수동 개입·편집 중 충돌 & 앱 재시작 폭주** → `editingDoc` 중 보류, 수동 점프 시 `paused(user_manual_jump)`, 부팅 초기 로드 `awaiting_approval` 폭주 차단.
16. **900줄 파일 상한 & Zero-Blur & O(1) 구독 (`F-INV-13`)** → 모든 신규 로직을 전용 소형 모듈로 분리.

---

## 3. 모듈 구성

- **Backend**: `src-tauri/src/flow/autopilot.rs`, `src-tauri/src/flow/prompts_autopilot.rs`, `src-tauri/src/commands/flow_autopilot.rs`, 최소 연동(`mod.rs`, `machine.rs`, `prompts.rs`, `commands/flow.rs`, `commands/flow_recovery.rs`, `commands/mod.rs`, `lib.rs`).
- **Frontend**: `src/utils/flowHumanDecision.ts`, `src/utils/flowAutopilot.ts`, `src/hooks/useFlowAutopilot.ts`, `src/components/flow/FlowAutopilotToggle.tsx`, `src/components/flow/FlowAutopilotBanner.tsx`, 연동(`types/flow.ts`, `tauriFlowBridge.ts`, `useFlowStore.ts`, `flowWorkspace.ts`, `useFlowSync.ts`, `useTrackBPrDetector.ts`, `App.tsx`, `FlowPlanGoalCard.tsx`, `FlowPromoteModal.tsx`, `FlowStepperHeader.tsx`, `FlowLeftPaneShell.tsx`, `useFlowPaneActions.ts`, `flowMachine.ts`).
- **검증 게이트**: `npm run check:flow`, `npm run check:review`, `npm run check:perf`, `npm run check:map`, `npm run build`, `cargo test --manifest-path src-tauri/Cargo.toml flow::`.
