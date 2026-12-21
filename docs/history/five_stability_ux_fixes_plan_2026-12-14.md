# JJDR 5대 안정성·UX 통합 수정 계획서 (2026-12-14)

## 요약
사용자 요청 5개 항목을 공유 코드 경로 및 의존성 기준으로 4개 구현 그룹과 1개 동기화·검증 그룹으로 정렬해 구현한다.
5번 항목(자동리뷰 GitHub 코멘트 미등록 시 완료 전이·Worktree 삭제 방지)은 형님 승인에 따라 **추가 제안 1(1회 자동 넛지)**과 **추가 제안 3(`PENDING` 드래프트 경고 안내)**를 포함하고, **추가 제안 2(사후 폴러 자동 승격)는 제외**한다.

---

## 그룹 1. AI 터미널 한글 IME 정상화 & Codex 단발 Enter 제출 (`#2`, `#1`)
- **원인**:
  1. `@xterm/xterm@5.5.0` `CompositionHelper._handleAnyTextareaChanges()`가 한국어 도깨비불 현상 및 `textarea.value` 누적 시 전체 문장을 중복 전송하는 버그.
  2. Windows WebView2 한국어 IME 조합 중 Enter 입력 시 `keydown(keyCode=229)` → `compositionend`만 발생하고 별도 `keydown(13)`이 누락되어 `\r`이 미전송되는 현상.
  3. Codex CLI(`codex-rs/tui`)의 `PasteBurst` 휴리스틱이 raw 단문 붙여넣기 또는 앞 청크와 0ms 밀착 도착한 `\r`을 제출이 아닌 줄바꿈으로 소비하는 현상.
- **수정**:
  - `src/utils/xtermImeBridge.ts`(+ UT) 신설: capture-phase IME 소유권 정규화, `.composition-view` 커서 동기 렌더링, `compositionend` 확정 텍스트 1회 전송 + `textarea.value` 즉시 초기화, `keydown(229)` 직후 `insertText` 공백/구두점 1회 전달, 한글 조합 중 Enter 1회 자동 보강(더블 엔터 방지 및 한자/중·일 IME 보호).
  - `src/utils/xtermPaste.ts`(+ UT): `isAiCli` 시 `lineCount > 1 || normalized.length >= 2` Bracketed Paste 적용.
  - `src/utils/xtermInputQueue.ts`(+ UT) & `src/utils/xtermInteraction.ts`: Codex 터미널 대상 `getSubmitGapMs` 훅(붙여넣기·멀티문자/IME·65ms 이내 버스트 직후 단독 `\r`만 `55ms` 간격 분리).
  - `src/components/terminal/TerminalPresetBar.tsx` & `src/utils/quickReply.ts`: Codex 또는 200자 초과 전송 시 `\r` 간격 `140ms`.

---

## 그룹 2. AI 터미널 무음 빈 화면 원천 제거 & 자동 자가 복구 (`#3`)
- **원인**:
  1. `attach.rs` 구 채널 task 종료 시 무조건 `cleanup_channel_maps(ch)` + `unregister_channel(ch)`를 실행해 `herdr-core`가 재할당한 동일 채널 번호의 새 스트림을 파괴하는 레이스 컨디션.
  2. `hiddenGrace`(30초 `display: none`)·최소화·모니터 OFF 복귀 시 WebGL 무음 아틀라스/백버퍼 손실.
  3. `xtermRevealGate.ts`의 rAF 단독 의존(`opacity: 0` 고착 가능성) 및 `useXtermWriteQueue.ts` `term.write` 예외 데드락 가능성.
  4. `TERM_CLOSED_EVENT` 2차 재시도 시 `resetStream` 미적용 및 무음 0바이트 attach 방치.
- **수정**:
  - `src-tauri/src/herdr/{client,attach_mgr}.rs`, `src-tauri/src/commands/attach.rs`, `src-tauri/src/lib.rs`: 채널 소유권 세대 토큰(`my_gen`) 도입(`cleanup_channel_maps_if_token` / `unregister_channel_if_token`), `nudge_terminal_redraw` 커맨드 추가.
  - `src/utils/xtermRecovery.ts`(+ UT) 신설: WebGL 캔버스 건강 점검(`0×0`/`isContextLost` → DOM 안전모드 자동 폴백, 정상 시 `clearTextureAtlas` + `refresh` + `fitNow`), 0바이트 빈 화면 세션당 1회 자동 nudge → 필요 시 1회 `resetStream` 자가 복구.
  - `src/utils/xtermRevealGate.ts`, `src/hooks/useXtermWriteQueue.ts`, `src/hooks/useXtermSession.ts`, `src/services/tauriAttachBridge.ts` 보강.

---

## 그룹 3. 자동리뷰 GitHub 코멘트 필수 검증 & Worktree 보존 (`#5` + 제안 #1, #3)
- **원인**: `completion.rs`가 `(github_posted=false, report_substantive=true)`일 때도 `VerifiedComplete("md_only", allow_immediate_ack=true)`로 완료 처리하여 Worktree 삭제 및 요청자 영구 `Requested` 불일치 발생.
- **수정**:
  - `src-tauri/src/team/github_api.rs`: `fetch_pr_issue_comments_since` 추가로 300개 초과 대형 PR 코멘트도 단 1회 요청으로 탐지.
  - `src-tauri/src/team/completion.rs`(+ UT): `TerminalCompletionOutcome::CommentMissing` 추가(`github_posted == true`일 때만 `VerifiedComplete`), `has_pending_draft_review` 추가.
  - `src-tauri/src/team/{orchestrator,monitor,jobs,lifecycle,recovery}.rs`:
    - `Result<GhEvidenceProbe, String>` 반환으로 API 일시 오류 시 실패 오판 차단(지수 백오프).
    - 8초 전파 유예 → `live` 터미널 + 로컬 리포트 존재 시 **1회 자동 넛지(제안 #1)** → 미등록 확정 시 **`Failed` + `completion_evidence = "gh_missing"`** 전이(워커 슬롯 즉시 해방 + Worktree/터미널/리포트 보존).
    - `PENDING` 드래프트 리뷰 발견 시 경고·진단 안내**(제안 #3)**.
    - `select_worktree_eviction_targets` 우선순위 조정(`ReadyForAck` 우선 정리, `gh_missing` 최후순위 보호), 재부팅 `recovery.rs` 및 원격 취소 `lifecycle.rs` 정합성 강화.
  - `src/utils/teamReviews.ts`, `src/components/zen/ZenIncomingReviewCard.tsx`, `src/components/zen/ZenIncomingReviewsColumn.tsx`: `GH 미등록` 경고 배지 및 `[터미널 보기]` 액션 제공.

---

## 그룹 4. Radar 자동리뷰 완료 카드 연속성 & 실시간 처리 상태 표시 (`#4`)
- **원인**: 완료 클릭 시 `cleaning_up`에서 카드를 즉시 숨긴 뒤, 백엔드가 `Acked` + `worktree_path: None`을 발행하면 5초 쿨다운/Windows 삭제 재시도 동안 `job === null`인 Standby 카드로 유령 재등장.
- **수정**:
  - `src-tauri/src/team/{jobs,lifecycle}.rs`: `cleanup_stage` (`stopping_session`/`deleting_worktree`/`retrying_delete`/`delete_failed`) 및 `cleanup_worktree_path` 필드 추가, 삭제 완료 즉시 `jjdr:team-worktree-removed` 단건 이벤트 발행(5초 쿨다운 우회).
  - `src/utils/radarAutoReview.ts`(+ UT), `src/store/{appStoreHelpers,useAppStore,uiStoreTypes,useUiStore}.ts`, `src/utils/sessionAck.ts`, `src/services/tauriTeamBridge.ts`, `src/hooks/useHerdrSync.ts`, `src/components/board/{RadarAutoReviewNest,RadarWorktreeRow}.tsx`:
    - 정리 중인 카드를 숨기지 않고 연속 유지 + 0ms 낙관적 상태 전환 + 단계별 한글 상태 배지/스피너(`세션 종료 중`, `Worktree 삭제 중`, `삭제 재시도 중`, `삭제 실패`, `GH 미등록`, `정리 동기화 중`, `워크트리 준비 중`, `리뷰 대기 중`, `정리 대기 중`).
    - `jjdr:team-worktree-removed` 수신 시 퇴장 애니메이션 후 1회 깔끔하게 제거.

---

## 그룹 5. 3축 동기화 & 전수 검증
- `APP_MAP` 하위 맵 5종, `docs/UI_SCENARIOS.md` (`S2-4`, `S4-4`, `S6-1`, `S6-3`, `S6-7`) 및 연계 4종 문서 동기화.
- `npm run test`, `npm run check:perf`, `npm run check:map`, `npm run build`, `cargo test` 전수 통과 및 `docs/five_stability_ux_fixes_test_results_2026-12-14.txt` 저장.
