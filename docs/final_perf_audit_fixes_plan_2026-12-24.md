# 최종 성능 감사 일괄 수정 계획서 (패키지 A + B)

> **작성일**: 2026-12-24  
> **범위**: 미커밋 변경분(`S1`~`S18`), 최근 커밋(`v0.8.13`~`v0.8.15`), 및 전체 코드베이스 4축 감사 발견 이슈 일괄 수정  
> **검증 결과**: [docs/final_perf_audit_fixes_test_results_2026-12-24.txt](final_perf_audit_fixes_test_results_2026-12-24.txt)

---

## 1. 패키지 A — 실제 버그 수정 · React 19 순수성 · Rust 하드닝
1. **10분 Auto-Ack `nowMs` 전달 복구 & `last_poll_ms` 음수 방지** (`src/components/zen/ZenReviewsView.tsx`):
   - `ZenIncomingReviewsColumn`의 `nowMs` 전달 조건에 `autoAckEnabled && isAutoAckCandidate(j)` 추가.
   - 상단 `last_poll_ms` 경과 표시에 `effectiveNowMs` 적용 (`nowMs === 0` 시 `"0s ago"` 고정 해결).
2. **React 19 StrictMode 업데이터 순수성 복구 (6개 파일, 12곳)**:
   - `SettingsModal.tsx`(7곳), `BatchTeardownModal.tsx`(2곳), `ZenReviewsView.tsx`, `ZenIncomingReviewsColumn.tsx`, `ZenEmptyBriefing.tsx`, `ZenModeView.tsx`에서 `setState(prev => ...)` 내부의 IPC/`localStorage`/타 스토어 호출을 모두 `ref` 기반 업데이터 외부 실행으로 분리.
3. **메모이제이션 & 구독 스코핑 정리**:
   - `ReviewOnlyOutgoingRow.tsx`: `ReviewOnlyOutgoingPopover` `onClose` 콜백을 `useCallback`으로 안정화.
   - `ReviewOnlyIncomingRow.tsx`: `!isReviewing` 상태에서 `s.previews[addr]` 불필요 구독 차단.
   - `ZenOutgoingPrPopover.tsx`: 렌더 루프 내 `assignments.find(...)` 선형 탐색 제거.
4. **Rust 서브프로세스·CPU·I/O 하드닝**:
   - `src-tauri/src/update/win_http.rs`: `powershell.exe` 2곳에 `.stdin(Stdio::null()).kill_on_drop(true)` 및 다운로드 스트림 총 타임아웃 추가.
   - `src-tauri/src/git/sparse_checkout.rs`: 재사용 소문자 스크래치 버퍼 + `tokio::task::spawn_blocking` 오프로드 + 재사용 워크트리 제외 목록 복원(`read_applied_sparse_excludes`).
   - `src-tauri/src/team/poller_authored.rs`: 동일 틱 `fetch_pr_detail` 중복 호출 가드(`if refreshed_pr.is_none()`).
   - `src-tauri/src/team/launcher.rs`: 재사용 워크트리 sparse 제외 안내 복원 + `tokio::fs::remove_file().await` 비동기 통일.

## 2. 패키지 B — Layer-2 0-HTTP 사전 필터 & 900줄 선제 분리
1. **Layer-2 폴러 사전 필터 (`src-tauri/src/team/reject.rs`, `poller.rs`)**:
   - `evaluate_poller_layer2_reject` 추가 및 `poller.rs`의 `/reviews`·`/issues/comments` 조회 이전 배치로 제외 라벨/브랜치/작성자/Draft/비활성 프로젝트 Incoming PR의 매 60초 HTTP 호출 2회를 0회로 절감.
2. **900줄 상한 임박 3대 파일 선제 모듈 분리 (100% 하위 호환 re-export)**:
   - `src/services/tauriBridge.ts` (900줄 → 709줄): 팀 IPC 26종을 `src/services/tauriTeamBridge.ts`로 이관·re-export(순환 참조 제거).
   - `src/store/useUiStore.ts` (896줄 → 822줄): 8개 맵/알림 리듀서 헬퍼를 `src/store/uiStoreHelpers.ts`로 추출.
   - `src/utils/teamReviews.ts` (893줄 → 622줄): 경과시간·카운트다운·PR 신호등 요약을 `src/utils/teamReviewStatus.ts`로 분리·re-export.
3. **문서 & APP_MAP 동기화**:
   - `docs/app_map/frontend_core.md`, `docs/app_map/frontend_team.md`, `important/performance_guidelines.md` 업데이트.
