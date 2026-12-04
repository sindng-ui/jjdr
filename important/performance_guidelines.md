# Important: JJDR Performance Guardrails (필수 숙지 성능 규칙)

> **자동 검증 강제**: 아래 규칙을 어기면 `npm run check:perf` / `npm run test` / `cargo test`가 즉시 실패합니다. 상세 배경·정량 SLO는 [docs/PERFORMANCE_GUIDELINES.md](../docs/PERFORMANCE_GUIDELINES.md)를 참조하세요.

1. **구독 격리·`useShallow`·Lazy Loading (Zero Re-Render)**
   - `src/components/{board,attention,terminal,layout,shared,zen}/**/*.tsx`, `src/hooks/**/*.ts`, `src/App.tsx`에서 `useAppStore`로 `computed.allSessions`, `terminals`, `previews` 전체 맵을 직접 구독하지 마세요 (`useShallow` 원자 셀렉터 / `terminals[addr]` O(1) 조회 / 원시 시그니처 문자열 사용).
   - `useShallow` 콜백 내부에서 매번 새 `{}` 객체를 할당하지 마세요(원시 문자열 배열이나 기존 참조 반환). 비-UI 백그라운드 훅(`useDashboardWorkerSync`, `useHerdrSync`, `useTrackBPrDetector`)은 `useAppStore.subscribe`를 사용하세요.
   - `React.memo` 자식에게 인라인 화살표 함수·객체 props를 넘기지 말고 `useCallback`/`useMemo`로 안정화하세요. 스트리밍 배열(`byBucket.running`) 파생값은 원시 시그니처로 1차 고정하고, 저빈도 계산(자정 경계 등)은 틱 타이머(`nowMs`)와 분리하며, 60fps 드래그·레버·틸트는 `ref` + 직접 DOM `style.transform`을 사용하세요.
   - 무거운 뷰어/모달(`xterm`, `CodeViewer`, `MarkdownViewer`, `DiffPreview`, `ZenChillBackdropCanvas`)은 `React.lazy` + 닫힘 시 언마운트(구독/DOM 0개)를 유지하고 대용량 리스트·Diff에는 상한을 두세요.

2. **메모리·버퍼 상한 & Rust 비동기 I/O 격리 (Bounded Memory & IPC)**
   - XTerm Scrollback 기본 `20,000` (`5,000~50,000`), Split `5,000~10,000`, Attach History 기본 `10,000` (`2,000~20,000`), `0` 이하는 기본값 복원. FE(`performanceSettings.ts`) ↔ BE(`projects.rs`) 상수를 1:1 일치시키세요.
   - 모든 장기 맵(`ackTurns` 300, `ackedSnapshots` 300, `lastAgentByWorktree` 200, `autoMissionByWorktree` 150, `zen*` 200, `PrReviewCache` 256, `PrIssueCommentCache` 128)의 상한·삭제 경로를 유지하세요.
   - `finished` 터미널(5분) GC와 `AttachManager::cleanup_channel_maps` 5종 맵(`active_channels`, `credit_txs`, `last_sizes`, `last_focus`, `typed_prompt_chars`) 해제를 유지하세요.
   - PTY 등 고빈도 스트림은 JSON/Base64 대신 바이너리 `tauri::ipc::Channel` + 백프레셔를 쓰고, `git`/파일/심볼 파싱 등 블로킹 I/O는 `tokio::task::spawn_blocking` + 쿨다운/동시성 제한으로 격리하세요.

3. **핫 패스·백그라운드(BG) 절전 & Zero-Blur**
   - `preview.rs` 읽기 `<= 150`줄(현재 `120`) + `fnv1a_64` 해시 스킵(`is_urgent` 포함) 유지, Worker는 `compute_delta`(80ms)와 `patch_previews`(280ms)로 분리하세요.
   - BG 절전(`mainInBackground`: 폴링 `8s → 30s`, 포커스 복귀 쿨다운 `BG_WAKE_MIN_COOLDOWN_MS = 3s`, Canvas/타이머 정지, `:root[data-jjdr-idle="true"]` CSS/Tailwind `.animate-spin/.animate-pulse/.animate-bounce/.animate-ping` 일시정지)을 유지하세요.
   - `backdrop-blur`, `backdrop-filter`/`backdropFilter`, `filter: blur()`, Tailwind `blur-*` 사용을 전면 금지하며 모든 소스 파일은 `900`줄 이하로 유지하세요.
