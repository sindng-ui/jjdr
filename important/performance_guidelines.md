# Important: JJDR Performance Guardrails (필수 숙지 성능 규칙)

> **자동 검증 강제**: 아래 규칙을 어기면 `npm run check:perf` / `npm run test` / `cargo test`가 즉시 실패합니다. 상세 배경·정량 SLO는 [docs/PERFORMANCE_GUIDELINES.md](../docs/PERFORMANCE_GUIDELINES.md)를 참조하세요.
> **영구 업데이트 원칙**: 앞으로도 성능 감사·최적화·버그 수정 과정에서 새로운 성능 교훈을 얻을 때마다 **반드시 이 파일과 `docs/PERFORMANCE_GUIDELINES.md`를 함께 업데이트**하세요.

1. **구독 격리·`useShallow`·Lazy Loading (Zero Re-Render)**
   - `src/components/{board,attention,terminal,layout,shared,zen,rail,overlay}/**/*.tsx`, `src/hooks/**/*.ts`, `src/App.tsx`에서 `useAppStore`로 `computed.allSessions`, `terminals`, `previews` 전체 맵을 직접 구독하지 마세요 (`useShallow` 원자 셀렉터 / `terminals[addr]` O(1) 조회 / 원시 시그니처 문자열 사용). 새 UI 폴더를 만들면 `performanceContracts.test.ts`의 `strictDirs`에 반드시 추가하세요.
   - `useShallow` 콜백 내부에서 매번 새 `{}` 객체를 할당하지 말고, `computed`를 스캔하는 셀렉터(`RadarProjectDock`, `useDrawerWorkspaceSlots`, `ZenModeView`/`ZenDispatchView`, `RadarGlanceStage`)는 `WeakMap<object, T>`를 `computedStructureToken`(구조 변경 시에만 교체, `preview_delta`/`elapsed_delta`에서는 유지)으로 캐시해 30ms/280ms 틱에서 100% O(1)로 반환하세요. `liveDigest` 소비 시에는 반드시 `session.liveDigest !== undefined`로 검사해 Worker `null` 결과의 메인 스레드 정규식 재실행을 방지하세요. `partitionRadarLanesForAutoReview` 등 파티셔너는 변경 없는 원본 `lane` 참조를 그대로 보존하세요.
   - 비-UI 백그라운드 훅(`useDashboardWorkerSync`, `useHerdrSync`, `useTrackBPrDetector`, `useLivingPillSync`, `useReviewCommentNotifier`, `useAutoReviewTimeoutNotifier`)은 모두 `useAppStore.subscribe`를 사용하고, 비활성 기능(`!enabled`)은 `subscribe` 초입에서 0-cost 즉시 스킵하며 `true → false` 전환 시에만 1회 정리 IPC를 호출하세요.
   - `React.memo` 자식에게 인라인 화살표 함수·객체 props를 넘기지 말고 `useCallback`/`useMemo`로 안정화하세요. `useCallback` deps에 스트리밍 컬렉션(`matrixLanes` 등)을 넣지 말고 `useAppStore.getState()`로 읽으며, 반복 리스트 행(`CompanionActiveRow` 등)과 대용량 검색 결과(`WorkspaceSearchModal` `@tanstack/react-virtual`)는 메모이제이션/가상화를 적용하세요.
   - 스트리밍 배열(`byBucket.running`) 파생값은 원시 시그니처로 1차 고정하고, 저빈도 계산(자정 경계 등)은 틱 타이머(`nowMs`)와 분리하며, 60fps 드래그·레버·틸트는 `ref` + 직접 DOM `style.transform`을 사용하고 언마운트 시 `window` 드래그 리스너를 반드시 정리하세요.
   - 무거운 뷰어/모달(`xterm`, `CodeViewer`, `MarkdownViewer`, `DiffPreview`, `ZenChillBackdropCanvas`)은 `React.lazy` + 닫힘 시 언마운트를 유지하되, Full ↔ Companion 전환 시 `AttachedTerminalDrawer`는 30초 CSS-hidden 유예 후 언마운트해 빠른 왕복 0ms 복귀와 장기 RAM 회수를 동시에 달성하세요.

2. **메모리·버퍼 상한 & Rust 비동기 I/O 격리 (Bounded Memory & IPC)**
   - XTerm Scrollback 기본 `20,000` (`5,000~50,000`), Split `5,000~10,000`, Attach History 기본 `10,000` (`2,000~20,000`), `0` 이하는 기본값 복원. FE(`performanceSettings.ts`) ↔ BE(`projects.rs`) 상수를 1:1 일치시키세요.
   - 모든 장기 맵(`ackTurns` 300, `ackedSnapshots` 300, `lastAgentByWorktree` 200, `autoMissionByWorktree` 150, `worktreeMeta` 400, `worktreeOrderByProject` 100, `queuedPrompts` 200세션/20개, `zen*` 200, `seenRef` 400, `inspectedRef` 500, `lastWarmedRef` 200, `localImgCacheRef` 40, `PrReviewCache` 256, `PrIssueCommentCache` 128, `AutoReviewJobStore` Acked 100 / Failed 50, `extra_watched_repos` 32)의 상한·삭제 경로(단건·일괄 삭제 양쪽 `&norm_wt` 동일 + `tabSplitsByPrimary` prune)를 유지하세요.
   - `finished` 터미널(5분) GC·`"removed"`·`apply_full_snapshot` 시 `terminals`, `previews`, `gemini_state`, `codex_state`, `force_recheck_previews`를 동시 정리하고 `AttachManager::cleanup_channel_maps` 5종 맵을 해제하세요. `bg-overlay` 보조 WebView2는 모든 조작을 `bg_overlay_op_lock`으로 직렬화하고 모든 숨김 경로(생성 직후 중단·미리보기 종료 포함)에서 `5분` 유휴 `destroy`를 예약하세요.
   - PTY 등 고빈도 스트림은 바이너리 `tauri::ipc::Channel` + 백프레셔 + 프레임당 128KB 청크 분할 파싱을 쓰고, `git`(프로젝트/워크트리 전체 `Semaphore(4)` 공유)·파일/심볼 파싱은 `spawn_blocking`/세마포어 + 쿨다운으로 격리하며, `auto_approve`는 `flush_batch`와 분리된 전용 태스크(`Semaphore(4)`)로 실행하고, `preview.rs`는 락 밖 단일 `strip_ansi` + 인라인 `sleep` 금지 + 중복 지연 예약 억제를 유지하세요.

3. **핫 패스·백그라운드(BG)/모니터 OFF 절전 & Zero-Blur**
   - `preview.rs` 읽기 `<= 150`줄(현재 `120`) + `fnv1a_64` 해시 스킵(`is_urgent` 포함)을 유지하고, Worker는 `compute_delta`(FG 80ms / BG 1000ms, 변경 `previews` 델타 전달)와 `patch_previews`(280ms, 경량 `preview_delta` 응답 + `liveDigest` 사전 계산)로 분리하며, `setComputed` 무변경 시 기존 `state`를 반환하세요.
   - 오버레이(`overlay.rs`)는 rect 교차 선검사 + 500ms TTL 가시성 캐시 + 동일 `(visible, mode, position)` Win32/DWM 스킵을 유지하고, `bgOverlay.ts` `stamp`에는 변동 프리뷰 텍스트를 넣지 않으며, `window_toggle_companion_size`는 `window_mode_lock` + 단일 `SetWindowPos` 원자 배치를 유지하세요.
   - BG/모니터 OFF 절전(`window_bounds.rs` Win32 `GUID_CONSOLE_DISPLAY_STATE` + `WTS_SESSION_LOCK` 감지 + 5분 AFK 안전망 + 백엔드 폴링 `8s → 30s` + 포커스 복귀 쿨다운 `3s` + `scheduleWorktreesRefresh` 백그라운드 지연 + `useXtermSession` `bgPaused` 시 `cursorBlink` 정지/300ms 저빈도 플러시/`rAF` 200ms 워치독 + `ChillSoundscapeEngine` `paused` 선행 가드 + `:root[data-jjdr-idle="true"]` CSS/Tailwind 무한 애니메이션 일시정지 및 `will-change: auto`)을 유지하세요.
   - `backdrop-blur`, `backdrop-filter`/`backdropFilter`, `filter: blur()`/`drop-shadow()`, Tailwind `blur-*`/`drop-shadow*` 사용을 전면 금지하며 모든 소스 파일은 `900`줄 이하로 유지하세요.
