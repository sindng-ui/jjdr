# 5대 이슈 통합 해결 구현 계획서 (2026-12-10)

## 1. 상단 왼쪽 `Action / Ready / Run` — `Run` 팝오버 Worktree 정보 불일치
- `DashboardWorkerResult`에 필터 미적용 전체 Running 카드 배열 `globalRunning` 추가 (`globalCounts.running === globalRunning.length` 1:1 보장).
- `dashboardLogic.ts` 브랜치 우선순위를 `worktree?.branch || t.labels["jjdr.branch"] || "(external)"`로 교정(최신 Git 브랜치 우선, detached 시 라벨 폴백).
- `TopBarStatusCapsule.tsx`에서 `RunningWorkerPopoverRow`(`React.memo`)로 분리해 프로젝트명·커스텀 카드명(`worktreeMeta.display_name`)·실제 브랜치·Auto-Review `#PR`·`liveDigest` 표시 및 클릭 시 가려진 프로젝트/그룹 필터 자동 해제.

## 2. 자동 리뷰 Worktree — 확인 도장 후 물리 삭제 누락
- `CompanionNowCard.tsx`의 `확인 완료` 버튼을 `acknowledgeReadySession()`으로 통합.
- `sessionAck.ts`에서 `labels["jjdr.request_id"]` → `autoReviewJobsByWorktree` → `terminal_address` 3단 폴백 매칭 적용, `appStoreHelpers.ts`에 활성 잡 우선 `indexAutoReviewJobsByWorktree` 추가.
- `src-tauri/src/team/lifecycle.rs`에서 같은 Worktree를 `cwd`/`jjdr.worktree`로 쓰는 모든 터미널 병렬 `kill`/`rm` → `sync_terminals_now` → `350ms` Windows 핸들 해제 대기 → `remove_worktree` 실패 시 진단 로그 + `[5s, 15s, 45s]` 백그라운드 재시도 스폰.
- `src-tauri/src/git/worktree.rs` fallback 루프에 Windows `cmd /C rd /s /q` 강제 정리 추가.

## 3. Gemini CLI — 작업 미완료 중 조기 확인(`Ready`/`done`) 오탐 (+ 진단 로그 강화)
- `src-tauri/src/gemini/state_native.rs`: Hook 권한(`has_hook_authority`) 세션이 `working` 중일 때 `herdr-core`의 유령 native `done`/`idle` 차단 및 `turn` 보호 + 진단 `native_working_protected` 기록.
- `src-tauri/src/gemini/state.rs`: `pending_hook_done` 및 Screen-Only `pending_screen_done`에 `(first_ts, first_tail_hash)` 지문 정지 검증 도입(화면 변화 시 즉시 타이머 리셋 + 진단 `screen_done_reset` 기록), `HOOK_DONE_FALLBACK_MIN_SILENCE_MS=12s` / `HOOK_DONE_FALLBACK_CONFIRM_MS=10s` / `SCREEN_DONE_CONFIRM_MS=2.5s` 보수화.
- `src-tauri/src/gemini/screen.rs`: 하단 스피너/취소 힌트 윈도우 `8줄 → 16줄` 확대 및 `working` 중 입력창 직전 비-MCP Braille 스피너 유지.

## 4. All Clear / Time to Chill — Backdrop 기본(`none`) 화면 정리
- `ZenEmptyBriefing.tsx` 기본(`scenicMode === false`) 분기만 리디자인(다른 Backdrop 테마 100% 보존, Zero-Blur).
- 거대한 3칸 메트릭 타일(`Running`/`Standby`/`Cleared Today · Recap`)을 우측 상단 초슬림 인라인 칩으로 축소하고, 핵심 브리핑(`Outgoing Reviews`, `Working Now`)과 하단 통합 액션 도크로 명확히 정돈.

## 5. Companion Rail — 진행 중 AI 0개일 때 Reviews 위로 확장
- `CompanionRailView.tsx`에서 `expandReviews = !hasRunning && teamEnabled` 계산.
- `CompanionActiveList.tsx`는 빈 상태일 때 `shrink-0` 1줄 초슬림 상태바로 축소, `CompanionReviewsStrip.tsx`는 `flex-1`로 위로 확장 + `max-h-[220px]`/`slice(0, 4)` 해제 + 브랜치명·원클릭 재요청·받은 리뷰 2줄 카드(`@작성자`/`등급`/`[확인]`) 보강.
