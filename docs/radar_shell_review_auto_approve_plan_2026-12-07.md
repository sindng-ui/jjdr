# jjdr v0.7.6 구현 계획서 (2026-12-07)

> Radar Worktree 완료 도장 · 독립 Shell 즐겨찾기 · 리뷰 승인 문구 & 중복 팝업 근본 수정 · 백그라운드 자동 승인 퇴근 모드

## 1. 구현 항목 요약

1. **Radar `완료` 버튼 Zen 도장 동작 연동**
   - `src/utils/sessionAck.ts` 공용 헬퍼(`computeSessionReadyStamp`, `acknowledgeReadySession`) 추출.
   - `RadarWorktreeRow.tsx`, `RadarGlanceStage.tsx`, `ExternalShellTray.tsx`의 `완료` 버튼 클릭 시 `ZenModeView`와 동일한 결재/도장 처리(`acknowledgeSession`, Gemini ack, Auto-Review ack, Zen 스탬프/일지/카운터/SFX) 실행.
2. **Radar 독립 Shell 즐겨찾기 경로 등록 및 선택 모달**
   - `AppSettings.shell_favorites` (`ShellFavoritePath[]`, 최대 50개) 추가 및 `projects.rs` / `appStoreHelpers.ts` 양방향 영속화.
   - `LaunchSessionInput.standalone` → `jjdr.role = "standalone_shell"` 주입으로 등록된 프로젝트 하위 경로를 즐겨찾기해도 프로젝트 카드로 흡수되지 않도록 격리.
   - `StandaloneShellFavoriteModal.tsx`: 즐겨찾기 0개면 즉시 등록 화면, 1개 이상이면 선택 목록(숫자 `1~9`·`↑↓`+`Enter` 즉시 실행) 제공.
   - `ExternalShellTray.tsx`: 0개일 때도 컴팩트 헤더 유지해 언제든 즐겨찾기 등록/실행 가능.
3. **리뷰 승인(`Approved`) 전용 문구 & UI 개선**
   - `ReviewCommentAlertModal.tsx`, `useReviewCommentNotifier.ts`(`formatReviewAlertNotification`), `CompanionNowCard.tsx`에서 `approved` 시 `"리뷰를 승인했습니다"` 문구 및 `[PR 열기]` 메인 CTA 강조 적용.
4. **리뷰 코멘트 팝업 중복 발생 5대 원인 근본 수정**
   - `useAppStore.authoredReviewsLoaded` 플래그로 부팅 레이스 차단.
   - `useReviewCommentNotifier.ts`에 `localStorage` 영속 `notifiedHighWater` (`MAX=400`) 적용 및 `requested` 전이 시 덮어쓰기 차단.
   - `useUiStore.enqueueReviewCommentAlerts` 동일 리뷰어 큐 항목 인플레이스 병합.
   - `poller_classifier.rs` 이슈 코멘트 `created_at` 우선 사용 및 `requested_reviewers` 잔류 시 `Commented` 플랩 차단.
   - `poller.rs` + `team_author.rs` Optimistic Upsert 시 캐시된 기존 리뷰어 상태 보존.
5. **백그라운드 자동 승인 퇴근 모드 (`Auto-Approve`)**
   - `src-tauri/src/herdr/auto_approve.rs` (`AutoApproveState`, 기본 OFF, 스탬프 중복 차단 + 2.5초 쿨다운 + 최대 200건 상한).
   - `TerminalStateHub` / `supervisor.rs`에서 OS 잠금·백그라운드 상태에서도 `terminal.keys(["enter"])` 즉시 전송 및 `jjdr:auto-approve-status` 이벤트 발행.
   - `TopStatusBar.tsx`의 `TopBarStatusCapsule` 우측에 `AutoApproveTogglePill.tsx` 배치.
