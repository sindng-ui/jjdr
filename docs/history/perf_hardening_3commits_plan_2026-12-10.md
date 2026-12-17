# 3개 미푸시 커밋 성능 감사 및 전면 개선 계획/완료 보고서 (2026-12-10)

대상 커밋: `ce911b9`, `be653dc`, `f68d07e` (`main` 미푸시 3개 커밋)
핵심 원칙: **ADE-Zero-Impact** — 기본 ADE(`Radar`, `Queue`, `Zen`, `Reviews`, `Companion`, `Terminal`)만 사용할 때 심볼/코드뷰어/검색 기능이 CPU·RAM·리렌더·디스크 I/O에 0% 영향.

## 1. Phase 1 — Frontend Code-Intel, Modals & Store
- **CodeViewerModal 무한 리렌더 루프 차단**: `useCodeViewerTabs`/`useCodeNavigationHistory` 안정 콜백 분해, `fileReqGenRef` 레이스 가드, `CodeViewerBody` 내부로 `useVirtualizer` 캡슐화(`forwardRef`), 진정한 LRU 구문 강조 캐시, `CodeViewerOverlays.tsx`·`useCodeViewerFind.ts` 분리(900줄 계약 준수).
- **WorkspaceSearchModal / QuickFileModal**: `activeScopeRef` 분리로 불필요 재검색 제거, 가상 리스트(`WorkspaceSearchResultsList.tsx`·`QuickOpenFileList.tsx`) 분리, 키보드 전용 `scrollIntoView`, `QuickFileModal` 심볼 모드 시 `listDirtyWorktreeFiles` 스킵 및 80ms 디바운스.
- **CommandPalette / useUiStore**: `computed.allSessions` → `computedStructureToken` 구독 전환, `pendingAutoRerequests` 배치 Upsert/Update/Remove 도입, `setCodeViewerTarget(null)` 시 `codeViewerDocked` 리셋.

## 2. Phase 2 — Frontend Zen, Companion, Ticker & Auto-Rerequest
- **공유 Foreground 전용 타이머**: `useRelativeTimeTick`을 `useSyncExternalStore` 기반 단일 ref-counted 60초 타이머로 통합(`mainInBackground`/`visibilitychange` 시 자동 정지).
- **Zen/Companion 메모이제이션**: `assignDistinctWorkerPersonas` 원시 시그니처/`WeakMap` 캐시, `ZenRunningMissionCard` `.liveDigest !== undefined` 수정, `ZenEmptyBriefing`/`ZenScenicEmptyHud` 백그라운드·비활성 타이머 정지, `CompanionReviewsStrip` 중복 필터 제거.
- **useAutoRerequestWatcher**: `prevTermStates` 전체 맵 정리, 마운트 시 `prevTermObjects` 시드, 배치 스토어 액션 사용.

## 3. Phase 3 — Rust Symbols & Search Engine
- **Git 비동기 세마포어 통합**: `git_inspect_semaphore` + `run_git_with_semaphore` 도입으로 동기 `git.exe` 스폰 제거.
- **Workspace Search Engine**: 비동기 `has_ripgrep_async`, 64KB 라인 캡 `read_line_capped_async`, O(220) 프리뷰 트렁케이션, 0-할당 `is_line_match_code_only`, `DIFF_GUTTER_GEN` + 16-entry LRU, 데드 코드 `run_fallback_text_search` 삭제.
- **Symbol Indexer / Store / Analysis**: `Arc<ProjectSymbolIndex>` 공유, 15분 유휴 RAM 자동 해제(`evict_idle_projects` + `lib.rs` 5분 청소기), 16파일/256MB 디스크 캐시 정리, `BinaryHeap` Top-K, `analysis_calls.rs` 분리, `HOVER_GEN`/`ANALYSIS_GEN` 세대 가드.

## 4. Phase 4 — Rust Team, 10-Worktree Cap & Gemini
- **10-Worktree Cap & Failed 정리**: `CreatingWt` 슬롯 카운트 포함, `worktree_cap_lock` 직렬화, `Failed` 워크트리 원자적 정리, `jobs.rs` 컴팩트 JSON 영속화, `launcher.rs`/`recovery.rs` `tokio::fs` 비동기화 및 `hub.snapshot()` 제거.
- **Gemini 2-Tick ↔ Hash-Skip 보완**: `ScreenFallbackOutcome { transition, recheck_after_ms }` 도입으로 1st tick 시 `mark_preview_force_recheck` + 지연 프리뷰 예약, `TransitionRingLog::retain_addresses` 메모리 누수 차단, `events.rs` 락 해제 후 프리뷰 디스패치, `screen.rs`/`state_native.rs` 불필요 할당/클론 제거.
- **Team Author & Poller 절전**: `team_author_helpers.rs` PR별 `pr_marker_lock`, `clear_etags_for_pr` 단건 무효화, 병합 지연 재조회(`schedule_delayed_verify_poll`), `last_review_detail_fetch`(128) 상한, 백그라운드(`main_in_background`) 시 폴링 300초+ 백오프 및 비필수 API 스킵.

## 5. Phase 5 — 계약·회귀 테스트 & 문서 동기화
- `performanceContracts.test.ts` 3종 계약 추가: ADE-Zero-Impact, `.liveDigest ??` 금지, Rust `commands/`·`symbols/` 동기 `git` 금지.
- 회귀 테스트 추가: `useRelativeTimeTick.test.ts`, `autoRerequest.test.ts`, `symbols/tests.rs`, `team/jobs_tests.rs`, `gemini/state_loop_tests.rs`.
- `docs/app_map/*.md`, `docs/PERFORMANCE_GUIDELINES.md`, `important/performance_guidelines.md` 동기화 완료.
