# jjdr 통합 버그 수정(5건) & 기능/성능 개선(9건) 구현 계획서 (2026-12-04)

> 작성일: 2026-12-04
> 대상: 문제점 5건 + 개선 항목 9건(신규 추가: 자동 리뷰 1시간 미완료 최상단 팝업 고지 포함) + 수용된 설계 아이디어 5건

## 1. 문제점 5건 수정 요약
1. **Settings → General & HUD 클릭 시 Appearance로 튕기는 버그**: `SettingsModal.tsx`의 `useEffect` 의존성 `[open, requestedTab, current]`에서 `current` 분리 + 모달 닫힘 시 `settingsTab` 초기화.
2. **앱 부팅 직후 Zen 도장 오노출**: `PersistedUiState`에 `acked_snapshots` 영속화, `acknowledgeSession`/`beforeunload` 시 즉시 flush, 터미널 직접 제출 시 `acknowledgeTurn` 자동 동기화, `useHerdrSync` 초기 배치 버퍼링 + 부팅 시 `idle` 세션 베이스라인 `ackTurns` 동기화.
3. **Radar Worktree 삭제 시 빈 화면 크래시**: `AppErrorBoundary.tsx`(루트 + 드로어 이중 격리, `[진단 복사]` 포함), `useXtermSession.ts` `dispose`/`fit`/`open`/`reset` `try/catch` 보호, `teardownUiCleanup.ts` 원자적 UI 정리, `useHerdrSync.ts` `removed_addresses` 체크 및 삭제 중 Worktree 형제 재어태치 금지, `EMPTY_PRESETS` 상수 호이스팅 및 널 가드.
4. **Zen Reviews Approved 후 Requested 고정 버그**: `poller_classifier.rs` Step 2 구 `pr.requested_reviewers` 덮어쓰기 차단 + `COMMENTED`의 공식 판정 격하 차단, `poller.rs` 304 시 최신 리뷰 발견 PR 단건 갱신, `github_api.rs`/`poller_cache.rs` 100건+ PR Page 1 ETag 우회, `ZenReviewsView.tsx` `[Sync]` 시 `clear_etags: true`.
5. **Codex CLI 질문/승인 시 Zen 도장 미노출**: 신규 `codex_screen.rs` Layer-2 화면 파서(승인/질문 감지 + 사용자 입력 시 해제), `preview.rs`/`events.rs` 연동 및 `kind`/`msg` 변경 감지, `dashboardLogic.ts` 상태 정규화 확대, `ZenModeView.tsx` `sessionReadyStamp`에 `status_ms` 포함.

## 2. 개선 항목 9건 구현 요약
1. **Zen `Reviews` 우측 Pane 닫기 & 열기 차단**: `useUiStore.ts` 진입 시 닫기 + 열기 차단 가드, `App.tsx` 이중 차단, `Peek` 클릭 시 Radar 전환 후 터미널 열기.
2. **Zen `Reviews`에서 `Ctrl+Shift+D` → `Inbox` 복귀**: `useGlobalShortcuts.ts` 분기 수정.
3. **AI CLI 200줄+ 붙여넣기 성능 해결**: 신규 `xtermPaste.ts` AI CLI 멀티라인 자동 Bracketed Paste 래핑 + `onPasteCapture` `preventDefault()` + `term.onData` Zustand/정규식 폭주 차단 + 터미널 헤더 1.2초 `Pasted N lines` 피드백 + Rust `attach.rs` 2KB 청킹 & `has_enter` 오인 제거 + `client.rs` 제어 프레임 우선순위 채널 분리 + `protocol.rs` 4KB 이하 단일 `write_all`.
4. **Radar 자동 리뷰 Worktree 최상단 별도 그룹 분리**: 신규 `radarAutoReview.ts` + `RadarAutoReviewNest.tsx` (0개면 숨김, 1개+ 시 최상단 `PR Auto-Reviews` 그룹 표시, 프로젝트 펄스 도트 유령 제거).
5. **Gemini CLI Security Warning 감지**: `screen.rs` 탐색 창 확대(`tail 28`, `perm_window 22`) 및 4종 보안 경고/Trust/Policy/Loop 패턴 추가, `state.rs` `entering_blocked` 훅 게이트 우회 허용, `bridge.rs` `Notification` 보안 키워드 추가, `dashboardLogic.ts`/`reject.rs` Security Warning 숨김/자동 Enter 차단.
6. **Zen Backdrop `Pixel Resort Coast` 개선**: 신규 `zenPixelResortCoast.ts` 분리(`zenPixelScenes.ts` 900줄 방어), `foreCanvas` 2-레이어 캐시로 Sunset 태양 산 뒤 가림, 풍성한 2-패스 야자수(깃털 소엽·코코넛·코너 보조 야자수·3톤 팔레트).
7. **Worktree 전체 AI 세션 & Shell 원클릭 일괄 정리**: Rust `kill_all_terminals` + `tauriMaintenanceBridge.ts` + `SessionMaintenanceSection.tsx`(Settings General & HUD 하단 기본 접힘 + 2단계 인라인 확인).
8. **Radar Worktree 다중 삭제**: Rust `teardown_worktrees_batch`(ROOT 차단 + 같은 레포 순차 Git 락 안전 + 다른 레포 병렬 + 1회 요약 이벤트) + Radar `다중 정리` 모드 + `머지됨 선택` 퀵 버튼 + `BatchTeardownModal.tsx`.
9. **자동 리뷰 1시간 미완료 최상단 팝업 고지**: 신규 `autoReviewTimeout.ts` + `useAutoReviewTimeoutNotifier.ts`(유휴 타이머 0개) + `AutoReviewTimeoutAlertModal.tsx`(`z-[105]`, Zero-Blur, 터미널 보기/Reviews 보기/PR 열기).
