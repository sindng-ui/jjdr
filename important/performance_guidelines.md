# Important: JJDR Performance Guardrails (필수 숙지 성능 규칙)

> **자동 검증 강제**: 아래 규칙을 어기면 `npm run check:perf` / `npm run test` / `cargo test`가 즉시 실패합니다. 상세 배경·정량 SLO는 [docs/PERFORMANCE_GUIDELINES.md](../docs/PERFORMANCE_GUIDELINES.md)를 참조하세요.
> **영구 업데이트 원칙**: 앞으로도 성능 감사·최적화·버그 수정 과정에서 새로운 성능 교훈을 얻을 때마다 **반드시 이 파일과 `docs/PERFORMANCE_GUIDELINES.md`를 함께 업데이트**하세요.

1. **구독 격리·`useShallow`·Lazy Loading (Zero Re-Render)**
   - `src/components/{board,attention,terminal,layout,shared,zen,rail,reviewOnly,overlay,flow}/**/*.tsx`, `src/hooks/**/*.ts`, `src/App.tsx`에서 `useAppStore`로 `computed.allSessions`, `terminals`, `previews` 전체 맵을 직접 구독하지 마세요 (`useShallow` 원자 셀렉터 / `terminals[addr]` O(1) 조회 / 원시 시그니처 문자열 사용). 새 UI 폴더를 만들면 `performanceContracts.test.ts`의 `strictDirs`에 반드시 추가하세요.
   - `useShallow` 콜백 내부에서 매번 새 `{}` 객체를 할당하지 말고, `computed`를 스캔하는 셀렉터(`RadarProjectDock`, `useDrawerWorkspaceSlots`, `ZenModeView`/`ZenDispatchView`, `RadarGlanceStage`)는 `WeakMap<object, T>`를 `computedStructureToken`(구조 변경 시에만 교체, `preview_delta`/`elapsed_delta`에서는 유지)으로 캐시해 30ms/280ms 틱에서 100% O(1)로 반환하세요. `liveDigest` 소비 시에는 반드시 `session.liveDigest !== undefined`로 검사해 Worker `null` 결과의 메인 스레드 정규식 재실행을 방지하세요. `partitionRadarLanesForAutoReview` 등 파티셔너는 변경 없는 원본 `lane` 참조를 그대로 보존하세요.
   - 비-UI 백그라운드 훅(`useDashboardWorkerSync`, `useHerdrSync`, `useTrackBPrDetector`, `useLivingPillSync`, `useReviewCommentNotifier`, `useAutoReviewTimeoutNotifier`)은 모두 `useAppStore.subscribe`를 사용하고, 비활성 기능(`!enabled`)은 `subscribe` 초입에서 0-cost 즉시 스킵하며 `true → false` 전환 시에만 1회 정리 IPC를 호출하세요.
   - `React.memo` 자식에게 인라인 화살표 함수·객체 props를 넘기지 말고 `useCallback`/`useMemo`로 안정화하세요. `useCallback` deps에 스트리밍 컬렉션(`matrixLanes` 등)을 넣지 말고 `useAppStore.getState()`로 읽으며, 반복 리스트 행(`CompanionActiveRow` 등)과 대용량 검색 결과(`WorkspaceSearchModal` `@tanstack/react-virtual`)는 메모이제이션/가상화를 적용하세요.
   - 스트리밍 배열(`byBucket.running`) 파생값은 원시 시그니처로 1차 고정하고, 저빈도 계산(자정 경계 등)은 틱 타이머(`nowMs`)와 분리하며, 60fps 드래그·레버·틸트는 `ref` + 직접 DOM `style.transform`을 사용하고 언마운트 시 `window` 드래그 리스너를 반드시 정리하세요.
   - 무거운 뷰어/모달(`xterm`, `CodeViewer`, `MarkdownViewer`, `DiffPreview`, `ZenChillBackdropCanvas`)은 `React.lazy` + 닫힘 시 언마운트를 유지하되, Full ↔ Companion 전환 시 `AttachedTerminalDrawer`는 30초 CSS-hidden 유예 후 언마운트해 빠른 왕복 0ms 복귀와 장기 RAM 회수를 동시에 달성하세요.

2. **메모리·버퍼 상한 & Rust 비동기 I/O 격리 (Bounded Memory & IPC)**
   - XTerm Scrollback 기본 `20,000` (`5,000~50,000`), Split `5,000~10,000`, Attach History 기본 `10,000` (`2,000~20,000`), `0` 이하는 기본값 복원. FE(`performanceSettings.ts`) ↔ BE(`projects.rs`) 상수를 1:1 일치시키세요.
   - 모든 장기 맵(`ackTurns` 300, `ackedSnapshots` 300, `lastAgentByWorktree` 200, `autoMissionByWorktree` 150, `worktreeMeta` 400, `worktreeOrderByProject` 100, `queuedPrompts` 200세션/20개, `zen*` 200, `digestHoldByAddr` 200, `seenRef` 400, `inspectedRef` 500, `lastWarmedRef` 200, `localImgCacheRef` 40, `PrReviewCache` 256, `PrIssueCommentCache` 128, `AutoReviewJobStore` Acked 100 / Failed 50, `extra_watched_repos` 32)의 상한·삭제 경로(단건·일괄 삭제 양쪽 `&norm_wt` 동일 + `tabSplitsByPrimary` prune)를 유지하세요.
   - `finished` 터미널(5분) GC·`"removed"`·`apply_full_snapshot` 시 `terminals`, `previews`, `gemini_state`, `codex_state`, `force_recheck_previews`를 동시 정리하고 `AttachManager::cleanup_channel_maps` 5종 맵을 해제하세요. `bg-overlay` 보조 WebView2는 모든 조작을 `bg_overlay_op_lock`으로 직렬화하고 모든 숨김 경로(생성 직후 중단·미리보기 종료 포함)에서 `5분` 유휴 `destroy`를 예약하세요.
   - PTY 등 고빈도 스트림은 바이너리 `tauri::ipc::Channel` + 백프레셔 + 프레임당 128KB 청크 분할 파싱을 쓰고, `git`(프로젝트/워크트리 전체 `Semaphore(4)` 공유)·파일/심볼 파싱은 `spawn_blocking`/세마포어 + 쿨다운으로 격리하며, `auto_approve`는 `flush_batch`와 분리된 전용 태스크(`Semaphore(4)`)로 실행하고, `preview.rs`는 락 밖 단일 `strip_ansi` + 인라인 `sleep` 금지 + 중복 지연 예약 억제를 유지하세요.

3. **핫 패스·백그라운드(BG)/모니터 OFF 절전 & Zero-Blur**
   - `preview.rs` 읽기 `<= 150`줄(현재 `120`) + `fnv1a_64` 해시 스킵(`is_urgent` 포함)을 유지하고, Worker는 `compute_delta`(FG 80ms / BG 1000ms, 변경 `previews` 델타 전달)와 `patch_previews`(280ms, 경량 `preview_delta` 응답 + `liveDigest` 사전 계산)로 분리하며, `setComputed` 무변경 시 기존 `state`를 반환하세요.
   - 오버레이(`overlay.rs`)는 rect 교차 선검사 + 500ms TTL 가시성 캐시 + 동일 `(visible, mode, position)` Win32/DWM 스킵을 유지하고, `bgOverlay.ts` `stamp`에는 변동 프리뷰 텍스트를 넣지 않으며, `window_toggle_companion_size`는 `window_mode_lock` + 단일 `SetWindowPos` 원자 배치를 유지하세요.
   - BG/모니터 OFF 절전(`window_bounds.rs` Win32 `GUID_CONSOLE_DISPLAY_STATE` + `WTS_SESSION_LOCK` 감지 + 5분 AFK 안전망 + 백엔드 폴링 `8s → 30s` + 포커스 복귀 쿨다운 `3s` + `scheduleWorktreesRefresh` 백그라운드 지연 + `useXtermSession` `bgPaused` 시 `cursorBlink` 정지/300ms 저빈도 플러시/`rAF` 200ms 워치독 + `ChillSoundscapeEngine` `paused` 선행 가드 + `:root[data-jjdr-idle="true"]` CSS/Tailwind 무한 애니메이션 일시정지 및 `will-change: auto`)을 유지하세요.
   - `backdrop-blur`, `backdrop-filter`/`backdropFilter`, `filter: blur()`/`drop-shadow()`, Tailwind `blur-*`/`drop-shadow*` 사용을 전면 금지하며 모든 소스 파일은 `900`줄 이하로 유지하세요.
   - 코드·심볼 고도화 엔진은 **2-Tier Hybrid 원칙**을 유지하세요: 상주 RAM(`CompactSymbol` 20B, 최대 2프로젝트 LRU)에 참조/호출 그래프를 절대 적재하지 말고, 참조·호출계층·로컬 타입추론(16파일 mtime LRU)·Hover·프리뷰(16건 LRU)·Diff 거터는 요청 시점 `spawn_blocking` + 단조 세대 취소 토큰 + 최대 4스레드로만 실행하며, CodeViewer 멀티 탭(12탭/6파일·3MB 캐시)과 `ShortcutGuideModal`은 `React.lazy`·닫힘 시 즉시 해제를 유지하세요.


---

## ADE-Zero-Impact & Code-Intel/Team 가드레일 (2026-12-10 추가)

1. **ADE-Zero-Impact 격리**: `zen`/`board`/`attention`/`rail`/`terminal` 상시 뷰는 코드뷰어·검색·심볼 브릿지 정적 `import` 금지 (`performanceContracts.test.ts` 검증).
2. **심볼 인덱스 15분 유휴 RAM 해제**: `SymbolIndexStore::evict_idle_projects(15m)`를 5분 주기 청소기로 실행 (미사용 시 0-cost).
3. **공유 Foreground 타이머**: `useRelativeTimeTick`은 단일 ref-counted 60초 타이머로 통합, 비활성 시 상수 `DISABLED_SNAPSHOT = () => 0` 반환(티어링 차단) 및 백그라운드 시 자동 정지.
4. **Rust 동기 `git` 금지**: `src-tauri/src/commands/`, `src-tauri/src/symbols/`에서 `std::process::Command::new("git")` 금지 → `run_git_with_semaphore` 사용. `git/inspect.rs::run_git`은 20초 타임아웃 + `kill_on_drop(true)` 유지.
5. **`.liveDigest !== undefined`**: `??` 폴백으로 인한 메인 스레드 중복 파싱 방지.

---

## 전 시나리오 성능 하드닝 가드레일 (2026-12-14 추가)

1. **2-Stage 즉시 터미널 전환 (Idea #1)**: 단독/동일 워크트리 탭 전환 0ms·고속 연타 55ms 적응형 디바운스 + Stage 1 350줄 단일 IPC(`prev_channel` 동기 detach+attach, `12ms` 초기 버스트) + 슬롯별(`primary`/`split`) 독립 세대 토큰 + 스크롤 상단 도달 시(일반 버퍼 전용) 자동 Stage 2 전체 히스토리 업그레이드. 모든 드로어 닫힘 경로 30초 CSS-hidden 유예 유지.
2. **Radar/Queue Keep-Alive & 비활성 구독 동결 (Idea #3)**: 최초 방문 이후 `display: contents`/`hidden` + `data-jjdr-view-active="true"`로 DOM을 보존하고 `useActiveStoreValue`로 비활성 뷰의 리렌더를 동결. Companion 전환 60초 후 자동 언마운트로 RAM 회수.
3. **원자적 스토어 배치 · 키보드 연타 방어 · 독립 `<Suspense>`**: 한 번의 키 입력에 여러 `set()` 호출 금지(단일 원자 배치 `selectCardAndAttach` 사용), 연속 키 이동 시 `scrollIntoView({ behavior: "auto" })` + `[data-jjdr-view-active="true"]` 활성 뷰 DOM 스코핑 + `e.repeat` 가드 적용. 지연 모달은 모달별 독립 `<Suspense>`로 격리해 타 모달 로딩 시 기존 모달 깜빡임을 차단.
4. **대용량 Markdown(`>=32KB`) Web Worker 오프로드 (Idea #4)**: `markdownCompileCore.ts` + `markdownWorker.ts`(60초 유휴 자동 종료)로 메인 스레드 파싱 블로킹 제거, 메인 스레드 `DOMPurify` 사후 정화 + Mermaid/로컬 이미지 `IntersectionObserver` 지연 로드.
5. **반복 리스트 · 뷰어 캐시 · 강제 리플로우 금지**: 가상 리스트 행마다 `new RegExp` 생성 금지(리스트 레벨 1회 컴파일 공유), `CodeViewer` `lines`/`outline`/`gutter` 통합 캐시 & Dirty 목록 12초 TTL 캐시(`dirtyFilesCache.ts`) 재사용, 완료 이력 30건 페이지네이션 + 배치 동시성(4) 제한. 280ms 주기 `scrollHeight` 강제 읽기 및 `width` 애니메이션 금지 → GPU `transform: scaleX()` 사용, 언마운트 시 모든 `setTimeout`/`rAF` 정리 및 1회성 훅(`useUpdateChecker`) 완료 후 즉시 `unsubscribe`.
6. **모니터 OFF · 오버레이 RAM · Rust 락/동시성/메모리 하드닝**: `main.tsx`는 `./App`을 `React.lazy`로 분리(`?overlay=1` 번들 격리), `overlay.rs`는 `is_display_off_or_locked()`로 모니터 OFF/잠금 시 오버레이 차단. `preview.rs`는 `Semaphore(3)`·1.5초 타임아웃·`>8KB` `spawn_blocking`, `run_git`(20초)/`ensure_daemon`(10초)/`file_matcher`(15초)는 타임아웃+`kill_on_drop(true)`. `events.rs` write 락 최소화, `supervisor.rs` 재연결 시 `line_buf.shrink_to(16KB)`, `file_index.rs` 프로젝트별 `base_locks`+`Arc` 델타, `projects.rs` `ui_save_lock`+원자 저장, `update.rs` `OnceLock<reqwest::Client>`+`emit_to("main")`, `team/monitor.rs` 보조 맵 128건 상한+상태 선검사 유지.
7. **PerfProfilerHud INP & Long-Frame 계측 (Idea #2)**: `Ctrl+Shift+Alt+P` HUD 오픈 시에만 `perfHudProbes.ts` 패시브 `keydown`→이중 rAF INP(p50/p95/last) 및 `>50ms` Long-Frame 프로브 활성화(닫힘 시 0-cost).

---

## 자동 리뷰 복원력 & 비대화형 Git 하드닝 가드레일 (2026-12-15 추가)

1. **비대화형 Git + 작업별 타임아웃 분리 (`inspect.rs`, `pr_worktree.rs`, `remotes.rs`)**: 모든 git 서브프로세스는 `stdin(null)` + `GIT_TERMINAL_PROMPT=0` + `GCM_INTERACTIVE=never` + `kill_on_drop(true)`를 유지하고, 로컬 git(`20s`)·원격 목록(`10s`)·네트워크 `PR fetch`(`90s`, 로컬 `cat-file -e` fast-path + `gc.auto=0`)·`worktree add`(`180s`, `filter.lfs.*` 스킵 + `checkout.workers=0` 병렬 체크아웃 + `submodule.recurse=false`) 타임아웃을 분리하며 timeout/network/auth/lock 실패 시 중복 `<sha>` fallback fetch를 실행하지 않는다.
2. **비동기 `launch_job` + 이벤트 기반 백오프 슬립 + 128 상한 (`orchestrator.rs`, `retry.rs`, `stuck_guard.rs`)**: `handle_incoming_review`는 `launch_job`을 `tauri::async_runtime::spawn`으로 격리해 단일 PR fetch 지연이 이벤트 루프를 막지 않게 하고, 대기 중인 백오프 재시도가 없으면 모니터 루프는 0% CPU로 대기(일시정지 중에는 30초 슬립), `StuckPreviewTracker`는 최대 `128`건 상한을 유지한다.
3. **공유 60초 틱 조건부 전달 (`ZenReviewsView.tsx`, `ZenIncomingReviewsColumn.tsx`)**: `nowMs`는 실제 백오프 재시도 대기 카드(`phase === "queued" && next_retry_ms != null`)가 있을 때만 전달하고 나머지 카드에는 `undefined`를 넘겨 불필요한 60초 주기 리렌더를 차단한다(`effectiveNowMs = nowMs && nowMs > 0 ? nowMs : Date.now()`).

---

## GitHub API Rate-Limit 절감 · 링크 탐색 · 고아 청소 가드레일 (2026-12-18 추가)

1. **GitHub API 0-Waste 폴링 & Circuit Breaker (`rate_limit.rs`, `github_api.rs`, `poller*.rs`, `monitor.rs`)**:
   - 수동 `[Sync]` 버튼은 전체 ETag를 초기화하지 말고 `pollGithubReviewsNow(false)`로 304 Not Modified를 유지한다.
   - Primary/Search 별도 Circuit Breaker(`403/429`) 발동 시 즉시 단락하고, 이미 처리 완료된 Incoming PR은 `handled_incoming_checker`로 `/reviews` 호출을 0회로 스킵한다.
   - `/pulls` 304 미변경 PR의 서브 리소스(`/reviews`, `/issues/comments`)는 `should_poll_unchanged_pr_subresources`(FG 3~10분 / BG 5~15분)로 쓰로틀하고, `last_outgoing_sub_check`(256)·`last_missing_reconcile`(128, 5분 쿨다운·사이클당 5건) 상한을 유지하며, `poller_discovery.rs`는 실패 시에도 `last_run_ms`를 갱신해 `/search/issues` 60초 연타를 차단한다.
   - `monitor.rs`의 8초 `CommentMissing` 유예 기간에는 `idle_gh_check_backoff`에 잔여 유예 시간을 설정해 2초 간격 4연타를 1회 확인으로 줄인다.
2. **Markdown 링크 탐색 및 삭제 보호 유계 상한 (`markdownLinkResolver.ts`, `useHerdrSync.ts`)**:
   - 모든 Markdown 내 `<a href>` 클릭은 무조건 `preventDefault`로 WebView2 재탐색을 차단하고, Back/Forward 히스토리는 `MAX_MD_NAV_HISTORY = 40` 상한을 유지한다.
   - `useHerdrSync.ts`의 방금 삭제된 자동 리뷰 워크트리 보호 맵 `recentlyRemovedTeamWtRef`는 5초 TTL·최대 64건 상한을 유지한다.
   - 3분 주기 고아 자동 리뷰 워크트리 청소 워커(`orchestrator.rs`/`recovery.rs`)는 `team.enabled || !jobs.is_empty()`일 때만 실행하며 `min_age_secs = 120`으로 생성 직후 워크트리 레이스를 차단한다.
   - **GitHub API 동시 부하 · Rate Limit 절약 & 리뷰 정확도 가드 (`github_api.rs`, `poller*.rs`, `pr_context.rs`, `monitor.rs`, `retry.rs`, `lifecycle.rs`)**: `GithubApiClient`는 `Semaphore(3)` 동시 제한·`connect=10s`/`timeout=30s`·REST `core_remaining` 페이싱과 0-quota `GET /rate_limit` 5분 프로브(`limit == 0` GHE 버킷 무시, REST/GraphQL 차단 완전 분리)를 유지한다. 실제 작업 중(`working`/`running`) AI 워커 4개 이상 시에만 폴링 주기를 `>=120s`로 양보하고, Outgoing PR은 `is_outgoing_pr_snapshot_changed`(`head_sha`/`updated_at`/`requested_reviewers` 변동) 감지 시 즉시 서브 리소스를 갱신하며, 완료 검증(`check_github_review_evidence`)은 반드시 `fetch_pr_reviews_uncached_strict`로 ETag·stale 캐시를 우회한다. 자동 리뷰 런칭 시 ETag 검증 베이스라인과 검증된 base-diff 기반 `.jjdr-review/pr-<N>-context.md`(48KB 상한, `gh` 폴백 허용)를 사전 생성하고 다중 런치를 6초 스태거링하며, 실행 중 Rate Limit 재시도 전환 시 기존 터미널을 반드시 종료·정리한다.
   - **Radar 리뷰 상태 · 터미널 `#PR` 뱃지 O(1) 구독 격리 (`worktreeReviewStatus.ts`, `RadarWorktreeRow.tsx`, `useDrawerWorkspaceSlots.ts`)**: `selectWorktreeAuthoredReview`는 팀 OFF/ROOT/자동리뷰에서 즉시 `null`을 반환(0-cost)하며 `authoredReviewsByPr`/`authoredReviewsByBranch` 해시맵에서 단건 O(1) 참조만 구독해 타 PR 변화 시 불필요한 리렌더를 차단한다.

---

## 장기 가동 · 대량 자동 리뷰 10분 자동 확인 & 메모리/I/O 하드닝 가드레일 (2026-12-22 추가)

1. **완료 자동 리뷰 10분 자동 확인 0-CPU 이벤트 루프 (`team/auto_ack.rs`, `orchestrator.rs`, `ZenIncomingReviewsColumn.tsx`)**: GitHub 코멘트 검증 완료(`gh_and_md`/`gh_only`) `ReadyForAck` 잡은 기본(`on_ack`) 10분 경과 시 자동 확인·세션 종료·리포트 아카이브·Worktree 삭제를 비블로킹 `AtomicBool` 가드로 수행하며(터미널 열람·`working` 중에는 10분 자동 유예), 대기 대상 없을 시 0% CPU 슬립을 유지하고 프론트 60초 `nowMs` 틱은 재시도 대기 또는 10분 자동 확인 대기 카드에만 조건부 전달한다.
2. **`team-worktrees-dirty` 무증폭 갱신 & Git/디스크 폭풍 차단 (`useHerdrSync.ts`, `commands/system.rs`, `projects.rs`, `events.rs`, `git/worktree.rs`, `useAppStore.ts`)**: `runTeamDirtyRefresh`는 `loadPersistedBundle()` 대신 순수 RAM `get_worktree_meta`를 사용하고 백그라운드 지연·`worktreeRefreshInFlightRef`·시그니처 비교·`isSameWorktreeMetaEntry` 동등성 비교를 적용한다. `events.rs`는 `invalidate_doc_version_if_newer`로 자기 자신의 `doc.set` 에코 캐시 무효화를 차단하고, `list_worktrees_with_status`는 임시 `-rev-pr*` 워크트리 `inspect_worktree_changes`를 스킵하며, `remove_dir_in_background`는 `Semaphore(1)` 직렬화 + `rd /s /q` 60초 타임아웃/`kill_on_drop(true)`를 유지한다.
3. **`EarlyFrameBuffer` 8MiB/10s 상한 · RAII `PendingRpcGuard` · `keep: true` `terminal.rm` 회수 · XTerm WebGL/채널 누수 차단 (`herdr/client.rs`, `herdr/state_gc.rs`, `herdr/events.rs`, `xtermRecovery.ts`, `useXtermSession.ts`)**: `early_frames`는 전역 8MiB·10초 TTL로 제한하고 `HerdrClient::call`은 RAII `PendingRpcGuard`로 외부 타임아웃 취소 시 `pending`을 동기 정리하며 `hc connect`에 `.kill_on_drop(true)` + reader 종료 시 `child` 종료를 적용한다. `sync_terminals_now`는 만료된 `keep: true` 종료 터미널을 재삽입·중복 IPC 발행 없이 `terminal.rm`(동기화당 최대 4건)으로 실제 회수한다. `recoverXtermSurface`는 `zero_size` 시 `fitNow()`를 선행해 WebGL→DOM 오탐 강등을 막고, `useXtermSession`은 `prevChHandedOff` cleanup으로 빠른 전환 시 `prevChannel` 고아 스트림 누수를 차단한다.

---

## Outgoing 리뷰 상태 정확도 · 0-할당량 Sync 가드레일 (2026-12-23 추가)

1. **ETag 304 기본 유지 + 명시적 `Shift+클릭` 강제 탈출구 (`ZenReviewsView.tsx`, `ReviewOnly{TopBar,AppShell,StatusHero}.tsx`, `poller_reconcile.rs`)**: 일반 `[Sync]` 클릭과 자동 새로고침은 항상 `pollGithubReviewsNow(false)`로 ETag 304(0 할당량)를 유지하고, 캐시/리플리카 불일치 비상 시에만 사용자가 `Shift+클릭`으로 ETag 우회(`true`)를 호출하며 `reset_manual_sync_cooldowns`가 `last_review_detail_fetch`/`last_authored_force_refresh`까지 일괄 초기화한다.
2. **Outgoing 단건 자가 치유 0-낭비 원칙 (`poller_authored.rs`, `poller_classifier.rs`)**: `has_formal_review_still_in_requested` 기반 단건 `fetch_pr_detail` 자가 치유는 정식 판정(`APPROVED`/`CHANGES_REQUESTED`)이 `requested_reviewers`에 잔존할 때만 발동해 인라인 `COMMENTED` 리뷰에 대한 불필요한 API 연타를 0으로 유지하며, `last_review_detail_fetch`(`MAX=128`)는 `Ok(fresh_pr)` 성공 시에만 기록해 일시 오류 시 다음 틱 자동 재시도를 보장한다.
3. **최종 성능 감사 하드닝 (2026-12-24 추가)**: `poller.rs`는 `evaluate_poller_layer2_reject`로 제외 라벨·브랜치·작성자·Draft·비활성 프로젝트 PR을 `/reviews`·`/issues/comments` 호출 전 0-HTTP 스킵하고, `sparse_checkout.rs`는 재사용 소문자 버퍼 + `spawn_blocking`으로 대형 레포 스캔 부하를 격리한다. `win_http.rs` `powershell.exe`는 `stdin(null)`+`kill_on_drop(true)`+스트림 총 타임아웃을 유지하며, 모든 React `setState(prev => ...)` 업데이터 내부에 IPC/`localStorage`/타 스토어 호출을 금지한다.

---

## 저지연 터미널 타이핑 · Slow PC 백프레셔 · Zen/Flow 핫패스 경량화 가드레일 (2026-12-28 추가)

1. **저지연 터미널 키 입력 & Leading-Edge 즉시 에코 (`client.rs`, `attach.rs`, `useXtermWriteQueue.ts`, `xtermImeBridge.ts`)**: `<=512B` 인터랙티브 키 입력은 `client.rs` 최우선 `tx` 채널로 승격(`>512B` 대용량 붙여넣기만 `data_tx`), `attach.rs` Enter/Esc/Ctrl+C 후처리 `hub.notify_*`는 `tokio::spawn`으로 키 입력 IPC 핫패스에서 분리한다. 출력 에코는 Rust(`attach.rs`) + FE(`useXtermWriteQueue.ts`) 모두 유휴 소형 청크(`<=4KB`, `>=12ms`)를 즉시 플러시하고 연속 버스트에서만 기존 16ms/rAF·128KB 배치를 유지한다. `xtermImeBridge.ts`는 `.composition-view` DOM 참조(`isConnected`) 및 6종 스타일 값을 캐싱해 자모당 중복 DOM 조회·쓰기를 제거한다.
2. **Slow PC 백프레셔 & 연쇄 폭주 차단 (`useDashboardWorkerSync.ts`, `worktreeRefreshScheduler.ts`, `useHerdrSync.ts`, `inspect.rs`, `xtermRecovery.ts`, `useXtermSession.ts`, `preview.rs`)**: Dashboard Worker는 in-flight 백프레셔(5초 stale 워치독)로 동시 `postMessage` 적체를 1건 병합으로 차단한다. Worktree 스캔은 스캔 시간 비례 Post-Scan 쿨다운(`max(base, min(2*dur, 60s))`)·적응형 폴링(45s→90s/120s)·O(N) 경량 시그니처(`JSON.stringify` 제거)·`tokio::fs::try_exists`를 유지한다. XTerm 빈 화면 체크는 `1800ms`/`2500ms` 및 바이트 수신/가시성 가드를 적용하고, WebGL `context_lost`는 3-Strike(`WEBGL_MAX_CONSECUTIVE_FAILURES=3`) 전까지 영구 DOM 강등을 막으며 WebGL `"ok"` 복구 시 `clearTextureAtlas()`를 생략한다. `preview.rs`는 2.5초 타임아웃 + 연속 타임아웃 백오프(`3s→8s→15s`)를 유지한다.
3. **Zen 280ms 리렌더 0회화 · 2.5fps 배경 · Flow O(1) 인덱스 (`zenBucketSelectors.ts`, `ZenSessionLiveDigest.tsx`, `ZenModeView.tsx`, `ZenChillBackdropCanvas.tsx`, `FlowLeftPaneShell.tsx`)**: `ZenModeView`는 `selectStructuralBucket`(`computedStructureToken` `WeakMap`)으로 280ms `preview_delta` 리렌더를 0회로 차단하고, 개별 실행 행은 `<ZenSessionLiveDigest>` 원시 리프만 갱신하며, 터미널 드로어 오픈 중 픽셀 배경은 `400ms`(2.5fps) 저속 감속한다. `FlowLeftPaneShell`은 `terminals` `WeakMap` 인덱스로 30ms 생존 마스크를 O(1) 조회한다.

---

## DEC-2026 동기화 프레임 원자 조립 · XTerm v6 · Credit 무누수 · 자동응답 격리 가드레일 (2026-12-29 추가)

1. **DEC-2026 동기화 프레임 원자 조립 & `@xterm/xterm@6.0` (`sync_frame.rs`, `attach.rs`, `xtermRecovery.ts`)**: `attach.rs`는 `SyncFrameTracker`로 `\x1b[?2026h`..`\x1b[?2026l` 경계를 추적해 미닫힘 동기화 프레임 중에는 `leading_edge_echo` 및 16KB 분할을 금지하고 256KB/48ms 상한 내에서 1회 원자 전송한다(일반 타이핑 0ms 에코는 유지). `@xterm/xterm@6.0` 네이티브 DEC-2026 및 `xtermFit.ts` 14px 기본 스크롤바(`XTERM_V6_DEFAULT_SCROLLBAR_PX`)를 유지한다.
2. **XTerm 1-in-flight 256KB 병합 & Credit 무누수 (`useXtermWriteQueue.ts`, `attach.rs`)**: `MAX_IN_FLIGHT_XTERM_WRITES = 1`, `MAX_XTERM_FRAME_BYTES = 262_144`, ack `16ms`/`8KB`(Rust `credit_deadline` 16ms)를 유지하며, 4MB 큐 드롭 및 `term.write` 예외 경로에서도 반드시 `reportConsumedBytes`를 호출해 `herdr-core` 256KB credit window 영구 누수를 차단한다.
3. **자동응답 `FrameKind::AutomaticInput` 라우팅 & 순수 ASCII 디스패치 (`xtermAutoReplyFilter.ts`, `xtermInteraction.ts`, `protocol.rs`, `attach.rs`, `prompts_dispatch.rs`, `quickReply.ts`)**: 중복 Focus(`\x1b[I`/`\x1b[O`)는 0-IPC 드랍하고 CPR/DSR/DA/DECRQM/OSC10~12/XTWINOPS/DECRQSS는 `Frame::automatic_input`으로 전송해 `HC_QUIET_MS`(3초) 리셋을 방지한다. Flow 1줄 디스패치 지시문은 순수 ASCII(Em-dash/백틱/한글 금지)를 유지하며 `terminal.send`(`sendTerminalText`) 뒤 중복 `terminal.keys(["enter"])` 호출을 금지한다.
4. **HDD 자동 감지 Git 직렬화 · `--no-optional-locks` · O(1) 볼륨 스토리지 프로브 (`storage_probe.rs`, `worktree_paths.rs`, `worktree.rs`, `inspect.rs`)**: Win32 `CreateFileW(access=0)` + `IOCTL_STORAGE_QUERY_PROPERTY`/`GetVolumeInformationW`(ReFS Dev Drive 식별) 결과는 드라이브별 최대 32건 프로세스 캐싱하고, HDD 볼륨 Git 스캔은 `hdd_git_inspect_semaphore(1)`로 직렬화(SSD/Dev Drive는 `Semaphore(4)` 유지)하며 읽기 전용 `status`/`diff`에는 `--no-optional-locks`를 강제한다. 디스크 여유 공간 조회는 재귀 폴더 순회 없이 O(1) `GetDiskFreeSpaceExW`만 사용하고 `.jjdr-trash-*` 스캔은 depth-1로 제한한다.
5. **Worktree 180s(3분) 타임아웃 · Windows Job Object 프로세스 트리 정리 · HDD `checkout.workers=1` (`process_tree.rs`, `inspect.rs`, `worktree.rs`, `pr_worktree.rs`, `sparse_checkout.rs`, `repoless_worktree.rs`, `bootstrap.rs`, `terminals.rs`)**: Worktree 생성·보조·Sparse·복구·`terminal.run` RPC 타임아웃을 **`180s`(3분)**(`PR_WORKTREE_ADD=180s`, `PR_FETCH=90s`, `bootstrap=300s`, 백그라운드 폴링 `20s` 유지)로 통일하고, 모든 git/sparse/repoless/bootstrap 서브프로세스에 `ProcessTreeJob`(`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`) + `taskkill /F /T /PID` 폴백을 부착해 타임아웃 시 좀비 하위 프로세스 및 `.git/index.lock` 잔류를 원천 차단한다. 동일 레포 mutating git은 공유 `repo_git_mutation_lock`(`remove_worktree` 미획득으로 데드락 방지)으로 직렬화하고 HDD 볼륨 체크아웃에는 `checkout.workers=1`을 적용한다.
6. **Build 산출물 온디맨드 조회 · 0-IPC 진행 카운터 · PR 팝업 단일 타이머 (`build_summary.rs`, `FlowWorkingHero.tsx`, `PrReviewPromptBar.tsx`)**: `flow_get_build_summary`는 Build Decision 화면 가시 시에만 1회 실행(`run_git_with_semaphore` + `--no-optional-locks` + 100파일 캡, 백그라운드 폴링 0%), `FlowWorkingHero` 진행 카운터는 기존 `worktreesByProject` O(1) `useShallow` 재사용(추가 IPC 0), `PrReviewPromptBar` 10분 자동 닫힘은 단일 `setTimeout`(0% CPU, 후보 전환·언마운트 시 `clearTimeout`)만 사용한다.
7. **Codex 부착 Bracketed Paste `Right → Enter` 분리 제출 · 부착 스트림 구제 엔터 · 온디맨드 원본 화면 프로브 · Zen Flow O(1) 실행 감지 (`codex_submit.rs`, `terminals.rs`, `system.rs`, `aiSubmitGuard.ts`, `useZenChillFlows.ts`, `zenBucketSelectors.ts`)**: `send_codex_attached_prompt_with_enter`는 `220ms`·`120ms` 대기 전 `input_write_lock`을 반드시 해제해 키 입력 블로킹을 0으로 유지하고, `submit_ai_terminal_enter`도 `90ms` 대기 전 락을 해제하며 부착 스트림(`Frame::data`) 직접 전송으로 `HC_QUIET_MS`(3s) 대기 지연을 제거한다. `read_terminal_screen_tail`은 하단 빈 줄 제거 후 전송 직후 최대 1~2회 온디맨드(1.2s 타임아웃, 유휴 시 0% CPU)로만 호출한다. Zen Flow 실행 스피너(`.jjdr-run-spinner-xs`)는 `:root[data-jjdr-idle="true"]`/저전력 정지 및 Zero-Blur를 상속하며, `ZenSessionLiveDigest`는 `selectSessionLiveDigestFromState` 원시 구독(O(1))으로 280ms 부모 리렌더 0회를 유지한다.

---

## Codex Inline 기본화 · `?1003h` 호버 차단 · DEC-2026 초기 페인트 & 이벤트 언래핑 가드레일 (2026-12-30 추가)

1. **전 경로 Codex Inline(`--no-alt-screen`) 기본 실행 (`terminals.rs`, `reject.rs`, `team_settings.rs`, `agents.ts`, `teamSettings.ts`)**: 모든 Codex 실행(워크트리·세션·Flow·자동리뷰 3-Tier)은 `--no-daemon --no-alt-screen`(중복 제거)을 기본 보장해 `?1049h`/`?1003h` 풀스크린 재드로우와 마우스 호버 스톰을 원천 차단한다.
2. **`?1003h` 마우스 호버 0-IPC 이중 차단 & 단타 Enter 0ms (`xtermAutoReplyFilter.ts`, `xtermInteraction.ts`, `attach.rs`)**: SGR/X10 비클릭 마우스 호버 시퀀스(`(cb & 96) == 32 && (cb & 3) == 3`)는 FE `onData`에서 0-IPC 폐기하고 Rust `classify_terminal_input_kind`에서도 이중 차단한다(클릭·릴리스·드래그·휠·키 입력은 100% 보존). `computeCodexSubmitGapMs`는 붙여넣기·다중문자·고속 버스트(`>=3`)에만 55ms 갭을 적용하고 일반 단타 Enter는 0ms로 유지한다.
3. **DEC-2026 초기 페인트 즉시 플러시 · FE 64KB 첫 페인트/커서 프레임 비소모 · Standby→Live 1-rAF (`sync_frame.rs`, `attach.rs`, `xtermRecovery.ts`, `useXtermWriteQueue.ts`, `xtermStageSwitch.ts`, `useXtermSession.ts`, `AttachedTerminalDrawer.tsx`)**: `attach.rs`는 완료된 초기 DEC-2026 프레임(`>=512B`)을 즉시 플러시하고 비동기 전환 시 잔여 48ms 데드라인을 반드시 `normal_deadline`으로 클램핑한다. FE 쓰기 큐는 reset 직후 `<=64KB` 첫 페인트를 0ms 즉시 쓰기하고 `isCursorOnlyControlChunk`(`<=64B` 순수 제어 프레임)는 12ms 쿨다운을 소모하지 않으며, 소형 잔여 청크는 최대 2회 `queueMicrotask` 드레인 후 rAF로 양보한다. Standby→Live 전환은 1-rAF 후 attach하고 `AttachedTerminalDrawer` 80ms `fitNow`에서 `attachedAddress`를 제외한다.
4. **JSON-RPC `params` 언래핑 · `herdr` 동기화 레이스 봉쇄 · 원시 `terminals` 중복 스폰 가드 · Terminal-First Radar O(1) 구독 (`event_envelope.rs`, `state_gc.rs`, `events.rs`, `worktreeLaunchGuard.ts`, `radarTerminalPolicy.ts`, `useDrawerWorkspaceSlots.ts`, `useHerdrSync.ts`)**: `unwrap_herdr_event`는 외곽 `params.{type,event,kind}` 존재 시 `data.{type,event,kind}` 가로채기를 차단하고 `extract_event_kind`로 `type`을 최우선 조회하며, `created` 이벤트의 누락 `state`/문자열 `terminal`을 `"live"`로 보정한다. `sync_terminals_now`는 `sync_terminals_lock` 직렬화(`self.terminals` 락 미점유)와 유계 `RecentLiveTracker`(256캡·`RECENT_LIVE_SYNC_GRACE_MS=2s`) + `should_ignore_stale_non_live_in_sync`로 생성/재시작 직후 구식 `terminal.list` 응답에 의한 `"finished"` 오탐 강등·덮어쓰기를 모두 차단한다. 프론트엔드 자동 AI 실행 경로는 모두 `findLiveTerminalForWorktree`로 원시 `terminals`를 0ms 재확인·`tryAcquireWorktreeLaunch` 중복 스폰 락·`resolveWorktreeLaunchArgv`로 `lastAgentByWorktree`를 우선 적용(UI 라벨은 단건 O(1) `lastAgentByWorktree[normPath]` 셀렉터 격리)하며, `resolveAttachedDetachOutcome`은 명시적 `removed`/`state === "finished"` 또는 연결된 `full_sync` 누락에서만 detach(Radar에서는 `keep_finished`로 마지막 출력+Zero-Blur `FinishedSessionBanner` 유지)한다. `useDrawerWorkspaceSlots`는 `s.terminals[attachedAddress]` 단건 O(1) 조회만 구독하고, Standby Glance 전환 시에도 기존 30초 `drawerGraceKeepAlive`로 단일 XTerm+WebGL 인스턴스를 0ms 재사용한다. 비-Gemini 터미널의 점자(`U+2800..=U+28FF`) 스피너 타이틀 스톰 억제도 유지한다.
