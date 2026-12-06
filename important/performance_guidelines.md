# Important: JJDR Performance Guardrails (필수 숙지 성능 규칙)

> **자동 검증 강제**: 아래 규칙을 어기면 `npm run check:perf` / `npm run test` / `cargo test`가 즉시 실패합니다. 상세 배경·정량 SLO는 [docs/PERFORMANCE_GUIDELINES.md](../docs/PERFORMANCE_GUIDELINES.md)를 참조하세요.
> **영구 업데이트 원칙**: 앞으로도 성능 감사·최적화·버그 수정 과정에서 새로운 성능 교훈을 얻을 때마다 **반드시 이 파일과 `docs/PERFORMANCE_GUIDELINES.md`를 함께 업데이트**하세요.

1. **구독 격리·`useShallow`·Lazy Loading (Zero Re-Render)**
   - `src/components/{board,attention,terminal,layout,shared,zen,rail,overlay}/**/*.tsx`, `src/hooks/**/*.ts`, `src/App.tsx`에서 `useAppStore`로 `computed.allSessions`, `terminals`, `previews` 전체 맵을 직접 구독하지 마세요 (`useShallow` 원자 셀렉터 / `terminals[addr]` O(1) 조회 / 원시 시그니처 문자열 사용). 새 UI 폴더를 만들면 `performanceContracts.test.ts`의 `strictDirs`에 반드시 추가하세요.
   - `useShallow` 콜백 내부에서 매번 새 `{}` 객체를 할당하지 마세요. 비-UI 백그라운드 훅(`useDashboardWorkerSync`, `useHerdrSync`, `useTrackBPrDetector`, `useLivingPillSync`, `useReviewCommentNotifier`, `useAutoReviewTimeoutNotifier`)은 모두 `useAppStore.subscribe`를 사용하고, 비활성 기능(`!enabled`)은 `subscribe` 초입에서 0-cost 즉시 스킵하며 `true → false` 전환 시에만 1회 정리 IPC를 호출하세요.
   - `React.memo` 자식에게 인라인 화살표 함수·객체 props를 넘기지 말고 `useCallback`/`useMemo`로 안정화하세요. `useCallback` deps에 스트리밍 컬렉션(`matrixLanes` 등)을 넣지 말고 `useAppStore.getState()`로 읽으며, 반복 리스트 행(`CompanionActiveRow` 등)은 `React.memo` 컴포넌트로 분리하세요.
   - 스트리밍 배열(`byBucket.running`) 파생값은 원시 시그니처로 1차 고정하고, 저빈도 계산(자정 경계 등)은 틱 타이머(`nowMs`)와 분리하며, 60fps 드래그·레버·틸트는 `ref` + 직접 DOM `style.transform`을 사용하세요.
   - 무거운 뷰어/모달(`xterm`, `CodeViewer`, `MarkdownViewer`, `DiffPreview`, `ZenChillBackdropCanvas`)은 `React.lazy` + 닫힘 시 언마운트(구독/DOM 0개)를 유지하고 대용량 리스트·Diff에는 상한을 두세요.

2. **메모리·버퍼 상한 & Rust 비동기 I/O 격리 (Bounded Memory & IPC)**
   - XTerm Scrollback 기본 `20,000` (`5,000~50,000`), Split `5,000~10,000`, Attach History 기본 `10,000` (`2,000~20,000`), `0` 이하는 기본값 복원. FE(`performanceSettings.ts`) ↔ BE(`projects.rs`) 상수를 1:1 일치시키세요.
   - 모든 장기 맵(`ackTurns` 300, `ackedSnapshots` 300, `lastAgentByWorktree` 200, `autoMissionByWorktree` 150, `worktreeMeta` 400, `worktreeOrderByProject` 100, `queuedPrompts` 200세션/20개, `zen*` 200, `seenRef` 400, `inspectedRef` 500, `PrReviewCache` 256, `PrIssueCommentCache` 128)의 상한·삭제 경로(단건·일괄 삭제 양쪽 동일)를 유지하세요.
   - `finished` 터미널(5분) GC 시 `terminals`, `previews`, `gemini_state`, `codex_state`를 동시 정리하고 `AttachManager::cleanup_channel_maps` 5종 맵을 해제하세요. `bg-overlay` 보조 WebView2는 포그라운드 유휴 `5분` 경과 시 자동 `destroy`해 RAM을 회수하세요.
   - PTY 등 고빈도 스트림은 바이너리 `tauri::ipc::Channel` + 백프레셔를 쓰고, `git`(프로젝트/워크트리 전체 `Semaphore(4)` 공유)·파일/심볼 파싱은 `spawn_blocking`/세마포어 + 쿨다운으로 격리하며, `preview.rs` 대기 큐 중복 억제와 절반 Eviction을 유지하세요.

3. **핫 패스·백그라운드(BG) 절전 & Zero-Blur**
   - `preview.rs` 읽기 `<= 150`줄(현재 `120`) + `fnv1a_64` 해시 스킵(`is_urgent` 포함)을 유지하고, Worker는 `compute_delta`(80ms, 변경 `previews` 델타 전달)와 `patch_previews`(280ms, 경량 `preview_delta` 응답 + `liveDigest` 사전 계산)로 분리하며, `setComputed` 무변경 시 기존 `state`를 반환하세요.
   - 오버레이(`overlay.rs`)는 창 신규 생성 시만 두 번째 Z-order 검사를 수행하고 동일 `(visible, mode, position)`이면 Win32/DWM 호출을 스킵하며, `low_power_animations`를 `bg-overlay` 창에도 전달해 `.jjdr-overlay-beacon`을 일시정지하세요.
   - BG 절전(`mainInBackground`: 백엔드 폴링 `8s → 30s`, 포커스 복귀 쿨다운 `3s`, 오버레이 OFF 시 `patch_previews` 유예, Canvas/WebAudio `slowTimer`/타이머 정지, `:root[data-jjdr-idle="true"]` CSS/Tailwind 무한 애니메이션 일시정지)을 유지하세요.
   - `backdrop-blur`, `backdrop-filter`/`backdropFilter`, `filter: blur()`, Tailwind `blur-*` 사용을 전면 금지하며 모든 소스 파일은 `900`줄 이하로 유지하세요.
