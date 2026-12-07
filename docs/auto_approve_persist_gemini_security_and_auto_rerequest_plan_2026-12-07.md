# 구현 계획서: 자동승인 로컬 영속화·구멍 보완·Gemini 보안경고 승인 + AI 코멘트 반영 Push 후 자동 재리뷰 요청 (2026-12-07)

> 형님 요청 4건 구현 및 자동승인 누락 구멍 5건 보완 내역 정리 (4번은 **방안 A** 채택, 900줄 이하 기존 파일 리팩토링 제외).

## 1. 자동승인 ON/OFF 로컬 영속화 및 재실행 복원
- **저장 파일**: `%APPDATA%/jjdr/auto_approve.json` (`{ "enabled": bool }`, `.tmp` → `rename` atomic write).
- **부팅 복원 (`src-tauri/src/lib.rs`)**: `PersistenceStore::new()` 직후 `load_persisted_auto_approve_enabled(store.local_dir())`를 읽어 `true`면 `hub.set_auto_approve_enabled(true)` 즉시 활성화 (`SystemSleepGuard` 포함).
- **토글 저장 (`src-tauri/src/commands/terminals.rs`)**: `set_auto_approve_mode` 호출 시 `spawn_blocking`으로 로컬 파일에 영속 저장.
- **종료 처리 (`lib.rs`, `auto_approve.rs`)**: `RunEvent::Exit`에서 `release_auto_approve_on_exit()`로 메모리 상태·절전 가드만 해제하고 디스크 저장값은 유지.

## 2. 자동승인 ON 후 풀림 & 누락 구멍 5건 해결
1. **부트스트랩 덮어쓰기 레이스**: `useHerdrSync.ts`에서 `getAutoApproveStatus()`를 느린 `listAllWorktrees()` `Promise.all`에서 분리해 즉시 독립 로드 + `AutoApproveStatus.revision` 단조 증가 가드(`useUiStore.ts`)로 구버전 스냅샷 차단.
2. **2.5초 쿨다운 내 연쇄 프롬프트 영구 스킵**: `auto_approve.rs` `collect_due_batch`가 `next_wakeup_ms`를 반환하고 `supervisor.rs`가 중복 없는 원샷 지연 웨이크업 예약 + 주기 동기화 시 pending candidate 재트리거.
3. **TUI 렌더링 타이밍 미스(키 씹힘) 영구 포기**: `ApprovalRecord.attempts` 도입, 동일 스탬프에 대해 `5초` 후 최대 1회(`AUTO_APPROVE_MAX_ATTEMPTS_PER_STAMP = 2`) 안전 재시도 허용.
4. **Gemini 승인 실패 후 화면 해시 스킵 고착**: `events.rs`에서 승인 전송 후 `mark_preview_force_recheck(&addr)` + `schedule_delayed_preview(addr, 1200)` 호출, `preview.rs`에서 1회 `should_skip_unchanged_screen` 우회.
5. **Gemini CLI 박스형 보안 경고(`│ ● 1. No (esc) │`) & Neutral 커서 & Ink 동시 키 레이스**: `smart_approve.rs`에서 박스 테두리(`│`)·미선택 라디오(`○`, `[ ]`) 제거 후 파싱, `selected_opt.polarity != Affirmative` 시 가장 가까운 긍정 옵션 이동, 이동 키와 `enter` 사이 60ms 분리 전송.

## 3. Gemini CLI Security Warning 자동승인
- `src-tauri/src/gemini/screen.rs`: `tail` `28→36`줄, `perm_window` `22→30`줄 확장 및 `"yes, proceed"`, `"yes, run"`, `"proceed anyway"`, `"confirm execution"`, `"potentially dangerous"`, `"potentially unsafe"`, `"high risk"`, `"no, cancel"` 키워드 보강.
- `src-tauri/src/herdr/smart_approve.rs`: `SMART_APPROVE_READ_LINES` `24→32`줄, `tail` `20→26`줄 확장, 박스형 보안 경고 단위 테스트 추가.

## 4. 'AI 코멘트 반영' 모달 Push 후 자동 리뷰 요청 (방안 A)
- **체크박스 UI (`GlobalQuickDispatchPopover.tsx`)**: `reviewFixContext`가 있을 때만 `[ ] 해당 수정 push 완료 후, 자동 리뷰 요청` 체크박스 표시(**기본값 unchecked**). 체크 시 안내 문구 + `[끝에 추가될 숨겨진 지시문 보기]` 토글 제공, 전송 시 프롬프트 끝에 commit/push 지시문 자동 첨부.
- **2-트랙 Push 감지 (`src/hooks/useAutoRerequestWatcher.ts`)**:
  - `useAppStore.subscribe` + `useUiStore.subscribe` 기반 0-리렌더 구독 (예약 0건 시 0-cost 즉시 스킵).
  - 트랙 1 (Fast Path): 대상 AI 세션이 `working → done/finished` 전환 시 `inspect_worktree_push_status`로 로컬 git + 원격 PR `head_sha` 검사.
  - 트랙 2 (Poller Path): 기존 GitHub ETag 폴링(`authoredReviews`)에서 `head_sha` 변경 감지 시 즉시 `rerequestAuthoredTeamReview` 호출 (사용자가 직접 push해도 자동 동작).
- **Push 미완료 대응 (방안 A)**: AI 턴 종료 후 미push 상태면 토스트로 `미커밋 N건 · 미push 커밋 M건` 등을 고지하고 Outgoing PR 카드(`ZenOutgoingReviewCard.tsx`)에 상태 배지 + **`[Push 재요청]`** + **`[예약 취소]`** 버튼 제공.
