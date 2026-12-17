# 4대 핵심 이슈 통합 수정 계획서 (2026-12-11)

## 1. 내가 생성하여 리뷰 받고 있던 PR이 Reviews에서 가끔 사라지는 이슈
- **원인**:
  1. `fetch_open_pulls_with_etag` 기본 `per_page=30`으로 대형 레포에서 31번째 이후 PR 누락.
  2. `fetch_pr_issue_comments_with_etag` 1페이지 초과 코멘트 미조회 및 ETag 캐시 미스 처리 미흡.
  3. 앱 재시작/백그라운드 진입/일시적 네트워크·`git remote -v` 오류 시 이전 Outgoing PR 목록 증발.
  4. `dismissedAuthoredReviewIds`로 숨긴 PR을 UI에서 복구할 수 있는 경로 부재.
- **해결**:
  - `src-tauri/src/team/authored_tracker.rs` 신설 (`%APPDATA%/jjdr/authored_prs.json`, `MAX_TRACKED_AUTHORED_PRS=64`, 비동기 FIFO atomic write)로 Outgoing PR 영속 추적 및 감시 레포 유지.
  - `github_api.rs` `per_page=100` 상향 + 이슈 코멘트 최대 3페이지 페이지네이션, `remotes.rs` TTL 만료 오류 시 stale fallback 유지.
  - `poller.rs` / `poller_reconcile.rs`에서 304 캐시 미스 self-heal, `/reviews` 오류·백그라운드 진입 시 기존 Outgoing PR 보존, 포그라운드 누락 PR 단건 검증 후 확정 closed/404/410일 때만 해제.
  - **추가 개선**: `ZenOutgoingReviewsColumn.tsx` 헤더에 숨긴 PR이 있을 때만 `숨김 N건 복구` 버튼 표시 (`clearDismissedAuthoredReviews`).

## 2. 한글 IME 자모 분리 및 입력 누락/순서 꼬임 이슈
- **원인**:
  1. 프론트엔드 `onData`가 각 키 입력마다 비동기 `invoke("write_terminal_input")`를 fire-and-forget으로 동시 발송해 IPC 도착 순서가 뒤바뀜.
  2. 백엔드 `write_terminal_input`에 직렬화 락이 없어 동시 호출이 인터리빙됨.
  3. `xtermInteraction.ts` / `useGlobalShortcuts.ts`에 `isComposing`/`keyCode===229` 가드 누락 및 조합 중 `fitNow()`/`focusNow()` 호출이 Windows WebView2 IME 조합을 강제 취소.
  4. Windows WebView2 Chromium `ImeThread` 회귀 이슈.
- **해결**:
  - `src/utils/xtermInputQueue.ts` 신설: 채널별 FIFO 직렬화 큐 + 일반 텍스트 최대 512자 안전 병합(제어문자·Paste 경계 보존).
  - `attach_mgr.rs` / `commands/attach.rs`: `input_write_lock`으로 백엔드 입력 전송 직렬화.
  - `xtermInteraction.ts` / `useXtermSession.ts` / `useGlobalShortcuts.ts`: `isComposing || keyCode === 229` 가드, 조합 중 `fitNow()` 지연 및 `focusNow()` 스킵, xterm 내부 `Escape` blur 차단.
  - `src-tauri/tauri.conf.json`: 메인 윈도우 `additionalBrowserArgs: "--disable-features=ImeThread"` 추가.

## 3. Gemini 자동 리뷰 자동승인 간헐적 미동작 이슈
- **원인**:
  1. `gemini/bridge.rs`가 일부 확인 알림(`confirm`/`approv`/`action_required`/`tool`)을 `question`으로 분류하고, `gemini/state.rs`가 `blocked(question)` → `blocked(permission)` 승격을 차단.
  2. `gemini/screen.rs`에서 하단 입력바와 공존하는 확인 다이얼로그가 `input_supersedes_perm`에 의해 무시됨.
  3. `smart_approve.rs`의 짧은 읽기 범위(32줄)·짧은 settle 시간(60ms)·번호형 메뉴 아래 멀티라인 설명줄 오분류·루프 감지 다이얼로그 미지원.
  4. `supervisor.rs`가 승인 직후 즉시 force-recheck을 실행해 Ink TUI 반영 전 재확인 발생.
- **해결**:
  - `gemini/bridge.rs`, `gemini/state.rs`, `gemini/screen.rs`: 확인 프롬프트 분류 확장, `blocked(question)` → `blocked(permission)` 승격 허용, 입력바 위 확인 다이얼로그 보호.
  - `smart_approve.rs`: 40줄 읽기, 140ms nav settle, 번호형 메뉴 하위 설명줄 필터링, 루프 감지 다이얼로그 지원, `auto_approve.rs` 최대 재시도 3회 상향, `monitor.rs` Folder Trust도 `execute_smart_approve` 사용.
  - `supervisor.rs` / `lib.rs`: 1500ms 지연 `mark_preview_force_recheck` + `request_preview_urgent`, **추가 개선**: 자동 리뷰 터미널 승인 키 시퀀스를 `TeamDiagnosticLog`에 기록.

## 4. Zen 모드 'Time to chill' 우측 `idle`/`standby` 표시 개선
- **해결**:
  - `src/utils/zenChillOverview.ts`: `buildChillHeaderHighlights` 순수 함수 신설 — `idle`/`standby` 대신 `working`, `PR changes req`, `PR waiting`, `review queued`, `cleared` 중 최대 3개 고가치 지표 표시.
  - `ZenScenicEmptyHud.tsx` / `ZenEmptyBriefing.tsx`: `idle`/`standby` 제거, **추가 개선**: PR 칩 클릭 시 Reviews 열기, `cleared` 칩 클릭 시 Daily Recap 열기 연동.
