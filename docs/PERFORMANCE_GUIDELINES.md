# JJDR Performance Guidelines & Engineering Standards

> **목적**: 이 문서는 대규모 UI/기능 확장 및 다중 AI 장기 실행 성능 최적화에서 얻은 실전 교훈을 바탕으로, 향후 기능 추가·버그 수정 시 **불필요한 리렌더링 · CPU 낭비 · 메모리(RAM) 누적 · I/O 블로킹**이 재발하지 않도록 정한 영구 설계 기준입니다.
> 이 문서의 핵심 규칙은 [src/utils/performanceContracts.test.ts](../src/utils/performanceContracts.test.ts) 및 Rust 단위 테스트로 자동 강제됩니다 (`npm run check:perf`, `npm run test`, `cargo test`).
> **영구 업데이트 원칙**: 앞으로도 성능 감사·최적화·버그 수정 과정에서 새로운 성능 교훈을 얻을 때마다 **반드시 이 문서와 [important/performance_guidelines.md](../important/performance_guidelines.md)를 함께 업데이트**한다.

### 🎯 정량 성능 목표 (Target SLO)
- **유휴 포그라운드 CPU**: `< 1~2%` (메시지/프리뷰 변경 없을 시 리렌더·디스크 저장 0회)
- **백그라운드(BG) 절전 CPU**: `~0%` (폴링 `30s` 완화, Canvas/타이머/CSS 무한 애니메이션 정지, 포커스 복귀 시 `3s` 쿨다운 내 중복 깨움 차단)
- **터미널 탭 전환 지연**: `< 50ms` (XTerm/WebGL 인스턴스 1개 재사용 + DEC-2026 원자 전환)
- **다중 AI 50세션 증분 갱신**: `patch_previews <= 25ms`, 미변경 카드/레인 객체 참조 `100%` 보존

---

## 1. 일반 성능 6대 원칙 (General Performance Principles)

### 1.1 Zero-Re-Render 구독 격리 & `useShallow` 안전 원칙
- **전역 컬렉션 직접 구독 금지**: 뷰/카드/드로어 컴포넌트(`src/components/{board,attention,terminal,layout,shared,zen,rail,overlay}/**/*.tsx`), 훅(`src/hooks/**/*.ts`), `src/App.tsx`에서 `useAppStore`로 `s.computed.allSessions`, `s.terminals`, `s.previews` 전체를 직접 구독하지 않는다. 신규 UI 디렉토리를 추가할 때는 반드시 `performanceContracts.test.ts`의 `strictDirs`에도 등록한다.
  - 한 AI가 매초 로그를 출력할 때마다 다른 모든 카드/뷰가 함께 리렌더되는 연쇄 폭주를 일으킨다.
  - 대신 `useShallow` 원자적 셀렉터, O(1) 단건 조회(`useAppStore((s) => s.terminals[addr])`), 또는 경량 시그니처 문자열(`id|counts`)만 구독한다.
- **`useShallow` 새 객체 할당 금지**: `useShallow` 콜백 안에서 매번 새 `{ ... }` 객체 배열을 생성해 반환하면 얕은 비교(`Object.is`)가 항상 실패하여 매 배치마다 리렌더된다. 반드시 **원시 문자열 시그니처 배열(`string[]`) 또는 기존 store 객체 참조**를 반환한다 (`RadarGlanceStage.tsx`, `RadarProjectDock.tsx`).
- **비-UI 백그라운드 훅 `subscribe` 사용**: UI를 직접 그리지 않는 동기화·감지 훅(`useDashboardWorkerSync.ts`, `useHerdrSync.ts`, `useTrackBPrDetector.ts`)은 React 훅 구독 대신 `useAppStore.subscribe` / `useUiStore.subscribe`를 사용해 `AppSyncControllers` 리렌더를 `0`회로 유지한다.
- **`React.memo` 안정 Props & 60fps DOM 직접 제어**: `React.memo` 자식 컴포넌트에 인라인 화살표 함수나 매 렌더 새로 만드는 객체/배열 props를 넘기지 않는다(`useCallback`/`useMemo` 안정화). 드래그·레버·틸트·리사이즈 중 프레임마다 React `setState`를 호출하지 않고 `ref` + 직접 DOM `style.transform` / `rAF` 배치를 사용한다.

### 1.2 유계 메모리(Bounded Memory) & 명시적 수명주기 원칙
- **생성 시점 상한(Cap) 필수**: 장기 실행 중 엔트리가 쌓이는 모든 맵/캐시(`Record`, `Map`, `HashMap`, 채널, ETag)는 처음부터 `MAX_*` 상한과 Eviction 정책을 둔다.
- **연쇄 정리(Synchronized Cleanup)**: 원본 엔티티(터미널, Worktree, PR)가 종료·제거될 때 보조 맵(`ackTurns`, `ackedSnapshots`, `queuedPrompts`, `ETag`, `AttachManager` 채널 맵)을 같은 사이클에서 즉시 삭제한다.

### 1.3 핫 패스 조기 차단(Early-Exit / Hash Dedupe) 원칙
- 고빈도 경로(`preview.rs`, `events.rs`, `applyBatch`, `saveUiState`, `poller.rs`)는 비용이 큰 파싱·클론·JSON 직렬화·IPC 발행 전에 **FNV-1a 해시 / 직렬화 시그니처 / 참조 비교**로 무변경 시 즉시 종료(0-cost skip)한다. `saveUiState`처럼 직렬화 비용이 있는 체크는 디바운스 타이머 콜백 내부에서 수행한다.

### 1.4 백그라운드(BG) 0-Waste & 유휴 절전 원칙
- 메인 창이 백그라운드(`mainInBackground`)이거나 사용자가 `low_power_animations`를 켠 경우:
  - 백엔드 폴링 간격을 완화하고(`FG 8s → BG 30s`), 포커스 복귀 시 `Notify`(`bg_wake_notify`)로 즉시 재개하되 `BG_WAKE_MIN_COOLDOWN_MS` (`3s`) 내 반복 Alt-Tab 바운스는 억제한다.
  - Canvas/rAF 루프(`ZenChillBackdropCanvas`)와 주기 타이머(`ZenEmptyBriefing` 15s 등), 무한 CSS/Tailwind 애니메이션(`:root[data-jjdr-idle="true"]`)을 완전히 일시정지해 유휴 GPU/CPU 점유율을 0%에 가깝게 유지한다.

### 1.5 워커 오프로드 & 증분 파이프라인(Incremental Pipeline) 원칙
- 다중 세션 분류·정렬·매칭은 Web Worker(`dashboardWorker.ts`)로 오프로드한다.
- 빈번하게 변하는 텍스트 스트림(`previews`, `280ms` 스로틀)과 저빈도 구조 변경(`terminals`/`projects`/`worktrees`, `80ms` 스로틀)은 별도 채널(`patch_previews` vs `compute_delta`)로 분리하고, 리컨실러(`reconcileDashboardResult`)로 미변경 객체 참조를 100% 보존한다.

### 1.6 Tauri IPC · Rust 비동기 격리 & Heavy Viewer Lazy Loading 원칙
- **바이너리 스트림 & 블로킹 I/O 격리**: PTY 같은 고빈도·대용량 출력은 JSON/Base64 이벤트 대신 **바이너리 `tauri::ipc::Channel`** + 크레딧 백프레셔로 전송하고 상태 배치는 30ms 병합(coalescing)한다. `git` CLI 실행, 대용량 파일 읽기, 심볼 파싱 같은 블로킹 I/O는 반드시 `tokio::task::spawn_blocking` + 쿨다운/동시성 제한으로 메인 비동기 런타임을 보호한다.
- **무거운 뷰어 Lazy Loading & 대용량 상한**: `xterm.js`, `CodeViewerModal`, `MarkdownViewerModal`, `DiffPreviewModal`, `ZenChillBackdropCanvas` 같은 무거운 모듈은 `React.lazy`로 지연 로드하고, 닫힐 때는 언마운트해 DOM·구독·WebGL 컨텍스트를 `0`으로 유지한다. 100개 이상 아이템이나 대용량 Diff/파일은 행 수·바이트 상한 컷오프 또는 가상화를 적용한다.

---

## 2. jjdr 실전 교훈 기반 세부 지침 (Hard Lessons & Rules)

1. **터미널 버퍼 및 XTerm/WebGL 인스턴스 엄격 제한**
   - XTerm Scrollback: 기본 `20,000`줄 (허용 범위 `5,000 ~ 50,000`, `<= 0`은 기본값 복원), Split Shell은 Primary의 `50%` (`5,000 ~ 10,000` 캡).
   - Rust Attach History: 기본 `10,000`줄 (허용 범위 `2,000 ~ 20,000`, `<= 0`은 기본값 복원).
   - 프론트([src/utils/performanceSettings.ts](../src/utils/performanceSettings.ts))와 백엔드([src-tauri/src/store/projects.rs](../src-tauri/src/store/projects.rs)) 상수 및 정규화 동작은 반드시 **1:1 동일**해야 하며, `100,000` 등 과대 하드코딩을 금지한다.
   - 관제 보드 DOM에는 `xterm.js`를 `0`개 유지하고, 드로어가 열릴 때만 `1 Primary + 조건부 1 Split`을 재사용한다. `useDrawerWorkspaceSlots`는 `previewLines`를 제외한 시그니처로 구독해 활성 AI 출력 중에도 드로어 리렌더를 막고, 설정 변경 시 XTerm을 재마운트하지 말고 `term.options.scrollback`만 라이브 갱신한다.

2. **백엔드 프리뷰 수집(`preview.rs`) 라인 캡 & 해시 스킵**
   - `terminal.read` 라인 수는 최근 화면/상태 판별용으로 `PREVIEW_READ_LINES <= 150` (현재 `120`)을 유지한다.
   - `fnv1a_64` 원시 화면 해시가 직전과 동일하면 `is_urgent` 요청이라도 프리뷰 파싱 및 Gemini 화면 상태 폴백을 무조건 스킵한다(`should_skip_unchanged_screen`).

3. **종료 세션 & 채널 리소스 GC**
   - `finished` 상태 터미널은 `FINISHED_TERMINAL_RETENTION_MS` (`5분`) 경과 시 `TerminalStateHub`의 `terminals`, `previews`, `gemini_state`에서 제거한다.
   - `AttachManager`의 채널 맵 **5종(`active_channels`, `credit_txs`, `last_sizes`, `last_focus`, `typed_prompt_chars`)**은 `detach`뿐 아니라 스트림 태스크 종료·에러 탈출 경로에서도 `cleanup_channel_maps`로 반드시 일괄 제거한다.

4. **GitHub ETag Poller & Git 리프레시 절제**
   - 리뷰·이슈 코멘트 캐시는 `LruPrListCache`로 상한(`PrReviewCache` 256, `PrIssueCommentCache` 128)을 두고, Eviction 시 매칭 ETag를 `GithubApiClient`에서 동기 제거해 HTTP 304 캐시 미스 루프를 차단한다. `NotModified` 시 캐시 미스가 발생하면 ETag를 지우고 1회 재요청해 복구한다.
   - `jjdr:team-authored-changed` 같은 도메인 이벤트는 실제 변경(`authored_changed`)이 발생했을 때만 발행한다 (`any_repo_changed`로 과잉 발행 금지).
   - `scheduleWorktreesRefresh`는 쿨다운(`12s`)을, `saveUiState`는 디바운스(`2,000ms`) + 타이머 내부 직전 JSON 문자열 중복 스킵을 준수한다.

5. **Zustand 스토어 무변경 스킵 & 장기 맵 상한**
   - `applyBatch`는 변경 없는 경우 `terminals`/`previews`/`health` 기존 참조를 그대로 반환해 불필요한 구독자 알림을 차단한다.
   - 상한 규칙: `ackTurns <= 300`, `ackedSnapshots <= 300`, `lastAgentByWorktree <= 200`, `autoMissionByWorktree <= 150`, `zenRecentAckedAt <= 200`, `zenDismissedStamps <= 200`, `lastSessionByCardKey <= 200` (직접 액션 경로에서도 상한 유지).

6. **Zero-Blur & CSS/Tailwind 애니메이션 절전**
   - `backdrop-blur`, `backdrop-filter`/`backdropFilter`, `filter: blur()`, Tailwind `blur-*` 유틸리티는 WebView2 합성 성능 저하 방지를 위해 전면 금지한다.
   - 모든 무한 반복(`infinite`) CSS 애니메이션 클래스 및 사용 중인 Tailwind 유틸리티(`.animate-spin`, `.animate-pulse`, `.animate-bounce`, `.animate-ping`)는 `src/index.css` 또는 `src/styles/zenMode.css`의 `:root[data-jjdr-idle="true"]` 일시정지 셀렉터에 반드시 등록한다.

7. **소스 파일 크기 상한 (`<= 900`줄)**
   - 단일 파일(`*.ts`, `*.tsx`, `*.css`, `*.rs`)이 `900`줄을 넘기 전에 훅·유틸·서브 컴포넌트로 분리한다.

8. **파생 상태·틱 타이머·정규식 중복 차단 (Zen / Time to Chill 교훈)**
   - **원시 시그니처 1차 메모이제이션**: `byBucket.running`처럼 프리뷰 스트리밍(`280ms`)마다 배열 참조가 새로 만들어지는 컬렉션에서 경로/ID 집합만 필요할 때(`workingBackdropMonsters` 등)는 원시 문자열 시그니처(`runningWorktreeSig`)로 1차 `useMemo`를 걸어 하위 Canvas/컴포넌트 리렌더를 `0`회로 차단한다.
   - **틱 타이머와 저빈도 계산 분리**: 오늘 완료 건수 등 날짜 단위 계산(`outgoingSummary`)은 15초 프로그레스 틱(`nowMs`)에 직접 의존하지 않고 로컬 자정 타임스탬프(`localDayAnchorMs`)로 분리하며, 카드가 화면에 보이지 않는 모드(Scenic `ambient` 트레이 닫힘)에서는 틱 `setInterval` 자체를 중단한다.
   - **비활성 기능 조건부 구독 & 정규식 결과 재사용**: 기능 플래그 OFF(`!teamEnabled`) 시 고정 모듈 상수(`EMPTY_*`)를 반환해 구독을 격리하고, 상위 분류 엔진에서 이미 계산한 정규식 파싱 결과(`resolveEffectiveMission` → `missionOverride`)는 하위 카드에 그대로 전달해 2중 연산을 막는다.

9. **Companion Rail · Living Pill · 대규모 세션 교훈 (2026-12-06 감사 교훈)**
   - **비활성 기능 `subscribe` 0-Cost 가드**: `bg_overlay_enabled === false`처럼 꺼져 있는 기능의 명령형 `subscribe` 훅(`useLivingPillSync`)은 초입에서 즉시 return하고, `true → false` 전환 시에만 정리 IPC(`hideBgOverlay(true)`)를 1회 호출한다.
   - **보조 WebView2 유휴 RAM 회수 & Win32/DWM 절제**: `bg-overlay` 보조 WebView2는 포그라운드 복귀 후 유휴 `5분`(`OVERLAY_IDLE_DESTROY_SECS = 300`) 경과 시 자동 파괴해 ~50~100MB RAM을 회수한다. `show_bg_overlay`는 창 신규 생성 시에만 2차 Z-order 검사를 수행하고, 직전 `(visible, mode, position)`과 동일하면 Win32 리사이즈/스타일/show 호출을 생략한다. `low_power_animations`를 페이로드로 전달해 오버레이 창의 `.jjdr-overlay-beacon`도 일시정지한다.
   - **스트리밍 deps 금지 & 반복 행 `React.memo` 분리**: `useCallback` deps에 `matrixLanes` 같은 스트리밍 배열을 넣으면 자식 전체의 `React.memo`가 매 280ms마다 파괴된다(`useAppStore.getState()`로 읽고 deps `[]` 고정). `CompanionActiveList` 같은 반복 리스트 행은 `React.memo` 컴포넌트로 분리한다.
   - **Worker 경량 `preview_delta` & `liveDigest` 사전 계산**: `patch_previews`는 버킷/상태 변화가 없을 때 전체 4중 트리 Structured Clone 대신 경량 `preview_delta`(`{ previewLines, liveDigest }`)만 반환해 메인 스레드에서 O(변경 세션 수) 패치하며, `mainInBackground && !bg_overlay_enabled` 백그라운드 중에는 프리뷰 패치를 유예했다가 포그라운드 복귀 시 1회 catch-up한다. `extractLiveActivityDigest`는 Worker에서 `EnrichedSession.liveDigest`로 1회 사전 계산해 모든 뷰에서 O(1) 재사용한다.
   - **종료·일괄 삭제 전수 GC 일치**: Rust `finished` 5분 GC는 `CodexScreenState`까지 함께 정리하고, 프론트 일괄 삭제(`finishWorktreesRemovingBatch`)도 단건 삭제와 동일하게 `autoMissionByWorktree`/`lastAgentByWorktree`/`worktreeMeta`를 정리한다. `ZenChillBackdropCanvas`의 `slowTimer`(800ms)도 `bgPowerSave && mainInBackground`에서 중단한다.

10. **야간 Auto-Approve · 모니터 OFF · Companion ↔ Full 심층 감사 교훈 (2026-12-08 감사 교훈)**
    - **모니터 OFF / 세션 잠금 네이티브 절전 + Modern Standby**: Windows에서 창이 포커스된 상태로 모니터만 꺼지면 `WindowEvent::Focused`/`document.hidden`이 발화하지 않으므로 `window_bounds.rs`의 `RegisterPowerSettingNotification(GUID_CONSOLE_DISPLAY_STATE)` + `WTSRegisterSessionNotification(WTS_SESSION_LOCK)`으로 `main_in_background = true`를 즉시 동기화하고, 프론트엔드 5분 무입력 AFK 타이머를 보조 안전망으로 둔다. `SystemSleepGuard`는 Modern Standby(S0ix) 대응을 위해 `PowerCreateRequest` + `PowerSetRequest(SystemRequired | ExecutionRequired)`를 우선 적용하고 `SetThreadExecutionState`로 폴백한다.
    - **XTerm 백그라운드/모니터 OFF 데드락 및 60Hz 소비 방지**: `useXtermSession`은 `bgPaused`(`(bgPowerSave && mainInBackground) || companionMode`) 시 `cursorBlink = false`로 530ms 리페인트 루프를 끄고 300ms 저빈도 플러시로 전환하며, 포그라운드 `rAF`에는 200ms 워치독 타이머를 병행해 DWM VSync 정지 시 PTY 크레딧 데드락을 원천 차단하고, 프레임당 최대 128KB 청크로 분할 파싱한다.
    - **일시정지 오디오 선행 가드 & `drop-shadow` 금지**: `ChillSoundscapeEngine.syncFrame()`은 반드시 `ensureProfile()` 이전에 `if (this.paused) return;`을 검사한다. Tailwind `drop-shadow`도 Gaussian blur 필터이므로 `performanceContracts.test.ts`에서 전면 차단한다.
    - **자동승인·프리뷰 파이프라인 비동기 분리 & 락 밖 단일 ANSI 제거**: `process_auto_approve_batch`는 `flush_state_batch`와 분리된 전용 Tokio 태스크(`Semaphore(4)` + `terminal.keys` 3초 타임아웃 + 미연결 조기 리턴)로 실행한다. `notify_codex_user_input`은 `hub.terminals`의 `blocked` 상태까지 즉시 해제해 5초 중복 Enter를 막는다. `preview.rs`는 락 밖에서 `strip_ansi`를 1회만 수행하고 단일 루프 내 인라인 `sleep`을 금지한다.
    - **Companion ↔ Full 원자 전환 & 30초 XTerm 유예 & `WeakMap` 셀렉터 캐시**: `window_toggle_companion_size`는 `window_mode_lock` + 단일 `SetWindowPos`로 크로스-DPI 오차와 다중 `WM_SIZE`를 제거하고, `App.tsx`는 Companion 전환 시 `AttachedTerminalDrawer`를 30초간 CSS-hidden(`display: none`) 유예 후 언마운트한다. `partitionRadarLanesForAutoReview`는 변경 없는 원본 `lane` 참조를 그대로 반환하며, `computed` 스캔 셀렉터(`RadarProjectDock`, `useDrawerWorkspaceSlots`, `ZenModeView`/`ZenDispatchView`)는 `WeakMap<DashboardWorkerResult, T>`로 캐시해 30ms `applyBatch`를 O(1)로 통과한다. `bgOverlay.ts` `stamp`에는 변동 프리뷰 텍스트를 넣지 않고, `bg-overlay`의 모든 창 조작은 `bg_overlay_op_lock`으로 직렬화한다.

11. **성능 교훈 영구 기록 메타 규칙 (Continuous Learning Rule)**
    - 향후 모든 성능 감사·최적화·버그 수정 완료 시, 새롭게 발견된 CPU/RAM/Re-render/IPC 병목 패턴과 방어 원칙을 **반드시 이 문서와 `important/performance_guidelines.md`에 반영**하고 가능하면 `performanceContracts.test.ts` 또는 단위 테스트로 회귀를 영구 차단한다.

---

## 3. 기능 수정 전·후 셀프 체크리스트

- [ ] 새로 추가한 `useAppStore(...)` 셀렉터가 `allSessions`, `terminals`, `previews` 전체를 통째로 반환하지 않으며, `useShallow` 안에서 새 객체를 생성하지 않는가?
- [ ] 비-UI 백그라운드 훅(`src/hooks/`)은 React 구독 대신 `useAppStore.subscribe`를 사용하는가?
- [ ] 장기 실행 중 계속 추가되는 `Record`/`Map`/`HashMap`/이벤트 리스너에 상한(Cap)과 삭제 경로가 있는가?
- [ ] `setInterval` / `rAF` / 폴링 루프가 백그라운드(`mainInBackground`) 및 언마운트 시 멈추고 정리되는가?
- [ ] 틱 타이머(`nowMs`)나 스트리밍 배열(`byBucket.running`)이 무관한 `useMemo`/Canvas/하위 `React.memo`를 주기적으로 깨우지 않으며, 상위 파싱 결과를 하위 카드에서 중복 계산하지 않는가?
- [ ] `backdrop-blur` / `backdrop-filter` / `filter: blur()` / Tailwind `blur-*`가 없는가?
- [ ] 무한 CSS/Tailwind 애니메이션이 `data-jjdr-idle="true"` 일시정지 규칙에 포함되었는가?
- [ ] 무거운 뷰어는 `React.lazy`로 분리됐고 지연 모달별 독립 `<Suspense>` 경계를 두었으며, Rust 블로킹 I/O는 `spawn_blocking`·타임아웃·`kill_on_drop(true)`로 격리됐는가?
- [ ] 한 번의 키 입력/클릭에서 여러 Zustand `set()`을 연달아 호출하지 않고 단일 원자 배치(`selectCardAndAttach` 등)로 처리하며, Keep-Alive 숨김 DOM을 피하기 위해 `[data-jjdr-view-active="true"]` 스코핑과 `behavior: "auto"`를 사용하는가?
- [ ] `useSyncExternalStore` 비활성 분기가 매 호출 새 값(`Date.now()` 등) 대신 상수 스냅샷(`() => 0`)을 반환하며, 1회성 훅과 언마운트 경로에서 모든 타이머·`rAF`·구독을 해제하는가?
- [ ] 수정 후 `npm run check:perf`, `npm run test`, `npm run build`, `cargo test --manifest-path src-tauri/Cargo.toml`, `npm run check:map`이 모두 통과하는가?


---

## 2026-12-10 ADE-Zero-Impact & Code-Intel/Team Hardening Rules

- **ADE-Zero-Impact 격리 불변식**: 상시 활성 ADE 표면(`src/components/{zen,board,attention,rail,terminal}/`)은 `tauriSymbolSearchBridge`, `CodeViewerModal`, `QuickFileModal`, `WorkspaceSearchModal`, `ShortcutGuideModal`을 정적 `import`할 수 없다(`performanceContracts.test.ts` 자동 검증).
- **심볼 인덱스 유휴 자동 해제**: `SymbolIndexStore`는 5분 주기 백그라운드 청소기(`lib.rs`)로 15분 미사용 프로젝트 인덱스를 RAM에서 자동 evict한다(비어 있을 시 0-cost 즉시 반환).
- **공유 Foreground 전용 타이머**: `useRelativeTimeTick`은 컴포넌트별 `setInterval` 대신 참조 카운팅 단일 60초 타이머(`useSyncExternalStore`)를 공유하며 `mainInBackground`/`document.hidden` 시 자동 정지한다.
- **Rust Git 비동기 세마포어 강제**: `src-tauri/src/commands/` 및 `src-tauri/src/symbols/` 내 동기 `std::process::Command::new("git")` 호출을 금지하고 `run_git_with_semaphore`를 사용한다(`performanceContracts.test.ts` 자동 검증).
- **`.liveDigest` 엄격 판별**: 빈 문자열(`""`) 다이제스트 보존 및 워커 사전 계산 재사용을 위해 `.liveDigest ??` 대신 `!== undefined`를 사용한다(`performanceContracts.test.ts` 자동 검증).

---

## 2026-12-14 전 시나리오 성능 하드닝 교훈 (Full-Scenario Hardening)

- **2-Stage 즉시 터미널 전환 (`xtermStageSwitch.ts`, `attach_mgr.rs`, `commands/attach.rs`)**: 단독/동일 워크트리 탭 전환은 0ms, 140ms 내 고속 카드 연타 시에만 55ms 디바운스를 적용한다. Stage 1은 350줄 히스토리를 단일 IPC(`prev_channel` 동기 detach+attach, `12ms` 초기 버스트)로 즉시 표시하며, 일반 버퍼 상단 스크롤 또는 헤더 `[전체 히스토리]` 클릭 시 Stage 2 전체 히스토리로 업그레이드한다. `primary`/`split` 슬롯은 독립 세대 토큰으로 상호 취소를 방지한다.
- **Radar / Queue Keep-Alive (`App.tsx`, `useActiveStoreValue.ts`)**: 최초 방문 후 `display: contents` / `hidden` + `data-jjdr-view-active="true"`로 DOM을 유지해 `Ctrl+1/2` 뷰 전환 시 0ms 복귀를 보장하고, 비활성 뷰는 `useActiveStoreValue` 훅으로 스토어 구독을 동결한다. Companion 모드 60초 지속 시 비활성 Keep-Alive 뷰를 언마운트해 RAM을 회수한다.
- **원자적 스토어 배치 · 키보드 연타 방어 · 독립 `<Suspense>` (`useUiStore.ts`, `shortcutActions.ts`, `App.tsx`)**: 카드 선택 + 터미널 Attach + 포커스처럼 한 번의 입력에 여러 `set()`을 연달아 호출하면 중간 렌더가 다중 발생하므로 `selectCardAndAttach` 단일 원자 배치로 합친다. 연속 키 이동 시 `scrollIntoView({ behavior: "smooth" })` 대신 `behavior: "auto"` + `[data-jjdr-view-active="true"]` 활성 뷰 스코핑 + `e.repeat` 가드를 적용하고, 지연 모달은 모달별 독립 `<Suspense>` 경계로 격리해 타 모달 로딩 시 기존 모달이 깜빡이지 않도록 한다.
- **대용량 Markdown Web Worker 오프로드 (`markdownCompileCore.ts`, `markdownWorker.ts`, `markdownWorkerClient.ts`)**: `>= 32KB` 문서는 지연 생성 Web Worker(60초 유휴 자동 종료)에서 `Marked` + 구문 강조를 실행하고 메인 스레드에서 `DOMPurify`만 수행한다. Mermaid 블록과 로컬 이미지는 `IntersectionObserver`로 뷰포트 진입 시에만 로드한다.
- **반복 리스트 · 뷰어 캐시 · 강제 리플로우 금지 (`WorkspaceSearchResultsList.tsx`, `CodeViewerModal.tsx`, `dirtyFilesCache.ts`, `CompanionNowCard.tsx`)**: 가상 리스트 행마다 `new RegExp`를 생성하지 않고 리스트 레벨에서 1회 컴파일해 prop으로 공유한다. `CodeViewerModal`은 탭 캐시(`useCodeViewerTabs.ts`)에 사전 분할된 `lines[]`, `outline`, `gutter`를 함께 보관해 재방문 시 중복 split·IPC를 0으로 줄이고, Dirty 파일 목록은 12초 TTL 공유 캐시(`dirtyFilesCache.ts`)로 중복 `git status`를 차단한다. 완료 이력(`ZenIncomingCompletedGroups`)은 30건 페이지네이션과 배치 동시성(4) 상한을 적용하며, 280ms 주기 `scrollHeight` 강제 읽기·`width` 애니메이션 대신 GPU `transform: scaleX()`를 사용한다.
- **타이머 · 1회성 구독 해제 (`ZenDispatchView.tsx`, `useCompanionWindowMode.ts`, `useUpdateChecker.ts`)**: 언마운트 시 모든 `setTimeout`/`rAF` 핸들을 추적·취소하고, 1회성 체크 완료 후 더 이상 필요 없는 스토어 구독(`useUpdateChecker`)은 즉시 `unsubscribe`한다.
- **모니터 OFF · 오버레이 격리 · Rust 락/타임아웃/메모리 하드닝**: `src/main.tsx`는 `./App`을 `React.lazy`로 분리해 `?overlay=1` 보조 창이 메인 번들을 평가하지 않도록 격리하고, `commands/overlay.rs`는 `is_display_off_or_locked()`로 모니터 OFF/잠금 중 오버레이 재노출을 원천 차단한다. `git/inspect.rs::run_git`(20초), `herdr/client.rs::ensure_daemon`(10초), `store/file_matcher.rs`(15초)는 모두 타임아웃 + `kill_on_drop(true)`를 적용하며, `herdr/preview.rs`는 `Semaphore(3)`·1.5초 타임아웃·`>8KB` `spawn_blocking`으로 Tokio 코어를 보호한다. 또한 `events.rs` write 락 범위 축소, `supervisor.rs` 재연결 시 `line_buf.shrink_to(16KB)`, `file_index.rs` 프로젝트별 `base_locks` + `Arc` 델타 보존, `projects.rs` `ui_save_lock` + 원자 저장, `commands/update.rs` `OnceLock<reqwest::Client>` 재사용 + `emit_to("main")`, `team/monitor.rs` 보조 맵 128건 상한 + 상태 선검사 후 디스크 리포트 확인을 유지한다.
- **PerfProfilerHud INP & Long-Frame 계측 (`perfMetrics.ts`, `perfHudProbes.ts`, `PerfProfilerHud.tsx`)**: HUD가 열려 있을 때만 패시브 `keydown`→이중 rAF Input→Paint(최근 64샘플 p50/p95/last)와 `>50ms` Long-Frame 탐지기를 구동하며, 닫힘 시 리스너·rAF·할당 0을 유지한다.
- **워커 동기화 · 티어링 · 필터 응답성 (`useDashboardWorkerSync.ts`, `useRelativeTimeTick.ts`)**: 검색/필터 변경은 0ms 즉시 Worker에 전송하고, `latestStructuralReqId`로 30초 경과 틱이 구조 변경 응답을 덮어쓰지 않도록 보호한다. `useRelativeTimeTick` 비활성 분기는 `DISABLED_SNAPSHOT = () => 0` 상수를 반환해 `useSyncExternalStore` 티어링을 차단한다.

---

## 2026-12-15 자동 리뷰 복원력 & 비대화형 Git 하드닝 교훈

- **비대화형 Git 및 작업별 타임아웃 격리 (`git/inspect.rs`, `git/pr_worktree.rs`, `team/remotes.rs`)**: 잠금 화면·백그라운드에서 자격 증명 프롬프트가 영구 대기하지 않도록 모든 git 명령에 `stdin(Stdio::null())`, `GIT_TERMINAL_PROMPT=0`, `GCM_INTERACTIVE=never`, `kill_on_drop(true)`를 적용한다. 로컬 inspect(`20s`), `git remote -v`(`10s`), 네트워크 PR fetch(`90s` + 로컬 `cat-file -e` fast-path + `-c gc.auto=0 -c maintenance.auto=0 -c fetch.recurseSubmodules=false`), `git worktree add`(`60s`) 타임아웃을 분리하고, timeout/network/auth/lock 오류 시 무의미한 `<sha>` fallback fetch를 건너뛴다.
- **오케스트레이터 비블로킹 실행 · 0% CPU 백오프 대기 · 메모리 상한 (`team/orchestrator.rs`, `team/retry.rs`, `team/stuck_guard.rs`)**: `handle_incoming_review`에서 `launch_job`을 비동기 `spawn`으로 분리해 느린 PR fetch가 타 PR/취소 이벤트 처리를 막지 않도록 한다. 모니터 루프는 활성 리뷰가 없을 때 `next_due_retry_delay_ms`만큼만 정확히 대기(대기 재시도 없으면 `poll_wakeup.notified().await` 0% CPU, 일시정지 중에는 30초 슬립)하며, `StuckPreviewTracker`는 최대 `128`건 상한을 유지한다.
- **프론트엔드 재시도 카운트다운 리렌더 격리 (`ZenReviewsView.tsx`, `ZenIncomingReviewsColumn.tsx`)**: 공유 60초 `useRelativeTimeTick`의 `nowMs`를 백오프 재시도 대기 중인 카드(`phase === "queued" && next_retry_ms != null`)에만 전달하고, 일반 카드·완료 이력에는 `undefined`를 전달해 `React.memo` 리렌더를 원천 차단한다.

---

## 2026-12-18 GitHub API Rate-Limit 절감 · 링크 탐색 · 고아 청소 교훈

- **GitHub API 0-Waste 폴링 & Circuit Breaker (`team/rate_limit.rs`, `github_api.rs`, `poller*.rs`, `monitor.rs`)**: 수동 `[Sync]`는 `pollGithubReviewsNow(false)`로 ETag를 보존해 미변경 레포의 304 Not Modified(0 할당량)를 유지한다. Primary/Search 403·429 발생 시 별도 Circuit Breaker로 즉시 단락하고, 이미 처리 완료된 Incoming PR은 `handled_incoming_checker`로 `/reviews` 호출을 0회로 스킵한다. `/pulls` 304 미변경 PR의 서브 리소스는 `should_poll_unchanged_pr_subresources`(FG 3~10분 / BG 5~15분)로 쓰로틀하며 `last_outgoing_sub_check`(256)·`last_missing_reconcile`(128, 5분 쿨다운·사이클당 5건) 상한을 유지한다. `poller_discovery.rs`는 실패 시에도 `last_run_ms`를 갱신해 `/search/issues` 60초 반복 오류 호출을 차단하고, `monitor.rs`의 8초 `CommentMissing` 유예 기간에는 `idle_gh_check_backoff` 백오프로 2초×4연타를 1회 확인으로 절감한다.
- **Markdown 링크 탐색 및 워크트리 삭제 보호 상한 (`markdownLinkResolver.ts`, `useHerdrSync.ts`, `recovery.rs`)**: 모든 `<a href>` 클릭에 무조건 `preventDefault`를 적용해 WebView2 최상위 재로딩을 차단하고 탐색 히스토리는 40건 상한(`MAX_MD_NAV_HISTORY`)을 유지한다. `useHerdrSync.ts`의 `recentlyRemovedTeamWtRef`는 5초 TTL·64건 상한으로 인플라이트 목록 조회의 유령 복원을 차단하며, 3분 주기 고아 워크트리 청소 워커(`orchestrator.rs`/`recovery.rs`)는 `team.enabled || !jobs.is_empty()`일 때만 동작하고 `min_age_secs = 120`으로 생성 직후 워크트리 경합을 방지한다.

---

## 2026-12-21 동시 AI 워크로드 GitHub API Rate-Limit 방어 · Radar 리뷰 상태 O(1) 구독 교훈

- **REST + GraphQL 격리 할당량 방어 & 리뷰 정확도 가드 (`github_api.rs`, `poller.rs`, `poller_authored.rs`, `pr_context.rs`, `monitor.rs`, `lifecycle.rs`, `reject.rs`, `retry.rs`)**: 동시 자동 리뷰 3~4개 + 사용자 AI 세션 5~6개 병렬 실행 시 `Semaphore(3)` 동시 요청 제한, REST `core_remaining` 페이싱, 0-quota `GET /rate_limit` 5분 프로브(`limit == 0` GHE 비활성 버킷 무시, REST/GraphQL 차단 완전 분리), 실제 작업 중(`working`/`running`) AI 워커 4+ 시 폴링 `>=120s` 양보, PR 개별 변경 감지(`is_outgoing_pr_snapshot_changed`: `head_sha`/`updated_at`/`requested_reviewers` 변동)를 적용한다. 완료 검증(`check_github_review_evidence`)은 반드시 `fetch_pr_reviews_uncached_strict`로 ETag·stale 캐시를 우회해 오판을 방지하며, 로컬 체크아웃 리뷰 시작 시 ETag 검증 베이스라인과 검증된 base-SHA/remote diff 기반 `.jjdr-review/pr-<N>-context.md`(48KB 상한, `gh` 폴백 허용)를 사전 생성하고 다중 런치를 6초 스태거링한다. 실행 중 GitHub Rate Limit 재시도 전환 시 기존 터미널을 즉시 종료·정리한다.
- **Worktree 행 리뷰 상태 · 터미널 `#PR` 뱃지 0-Cost 구독 (`worktreeReviewStatus.ts`, `RadarWorktreeRow.tsx`, `useDrawerWorkspaceSlots.ts`, `ZenOutgoingReviewsColumn.tsx`)**: 모든 Worktree 행은 전체 `authoredReviews` 배열 구독 대신 O(1) `selectWorktreeAuthoredReview`로 단건 참조만 구독(팀 OFF/ROOT/자동리뷰 즉시 `null` 리턴)하며, `My Open PRs` 3순위 그룹 및 `WorktreePrBadgePopover`는 접힘/닫힘 시 완전 미마운트(0-cost) + Zero-Blur를 준수한다.

---

## 2026-12-22 장기 가동 · 대량 자동 리뷰 10분 자동 확인 & 메모리/I/O 하드닝 교훈

- **완료 자동 리뷰 10분 자동 확인 0-CPU 루프 (`team/auto_ack.rs`, `orchestrator.rs`, `attach_mgr.rs`, `ZenIncomingReviewsColumn.tsx`)**: GitHub 코멘트 검증 완료(`gh_and_md`/`gh_only`) `ReadyForAck` 잡은 기본(`on_ack`) 10분 경과 시 자동 확인(Ack)·리포트 아카이브·AI 세션 종료·Worktree 삭제를 수행해 유휴 AI CLI 프로세스 RAM 누적을 차단한다. 터미널 열람 중(`is_address_attached_nonblocking`)이거나 후속 `working` 중이면 10분 유예하며, `orchestrator.rs` 기존 이벤트 루프 통합으로 유휴 0% CPU·비블로킹 실행을 유지하고 프론트 `nowMs` 60초 틱은 재시도/자동확인 대기 카드에만 조건부 전달한다.
- **`team-worktrees-dirty` 무증폭 갱신 & Git/디스크 폭풍 차단 (`useHerdrSync.ts`, `commands/system.rs`, `projects.rs`, `events.rs`, `git/worktree.rs`, `useAppStore.ts`, `launcher.rs`)**: `runTeamDirtyRefresh`에서 `loadPersistedBundle()` 대신 순수 RAM `get_worktree_meta`를 호출하고 백그라운드 지연·`worktreeRefreshInFlightRef`·시그니처 비교·`isSameWorktreeMetaEntry` 동등성 비교를 적용한다. `events.rs`는 `invalidate_doc_version_if_newer`로 자기 자신의 `doc.set` 에코에 의한 `doc_versions` 캐시 자가 무효화를 차단하고, `list_worktrees_with_status`는 임시 `-rev-pr*` 워크트리 `inspect_worktree_changes`를 스킵하며, `remove_dir_in_background`는 `Semaphore(1)` 직렬화 + `rd /s /q` 60초 타임아웃/`kill_on_drop(true)`를 강제한다.
- **`EarlyFrameBuffer` 8MiB/10s 캡 · RAII `PendingRpcGuard` · `keep: true` `terminal.rm` 회수 · XTerm 누수 차단 (`herdr/client.rs`, `herdr/state_gc.rs`, `herdr/events.rs`, `xtermRecovery.ts`, `useXtermSession.ts`)**: `early_frames`는 전역 8MiB·채널당 4MiB·10초 TTL로 상한을 두고 `HerdrClient::call`은 RAII `PendingRpcGuard`로 외부 타임아웃 취소 시 `pending`을 동기 정리하며 `hc connect`에 `.kill_on_drop(true)` + reader 종료 시 `child` 종료를 적용한다. `sync_terminals_now`는 만료된 `keep: true` 종료 터미널을 재삽입·중복 IPC 없이 `terminal.rm`(동기화당 최대 4건)으로 실제 회수한다. `recoverXtermSurface`는 `zero_size` 감지 시 `fitNow()`를 선행해 WebGL→DOM 오탐 영구 강등을 차단하고, `useXtermSession`은 `prevChHandedOff` cleanup으로 빠른 전환 시 `prevChannel` 고아 스트림 누수를 원천 차단한다.

---

## 2026-12-23 Outgoing 리뷰 상태 정확도 · 0-할당량 Sync 교훈

- **ETag 304 기본 유지 + 명시적 `Shift+클릭` ETag 우회 (`ZenReviewsView.tsx`, `ReviewOnly{TopBar,AppShell,StatusHero}.tsx`, `poller_reconcile.rs`)**: 일반 `[Sync]` 클릭과 자동 새로고침은 항상 `pollGithubReviewsNow(false)`로 HTTP 304(0 할당량)를 보존하고, 캐시·리플리카 불일치 비상 시에만 `Shift+클릭`으로 ETag 우회(`true`)를 호출하며 `reset_manual_sync_cooldowns`가 `last_review_detail_fetch`/`last_authored_force_refresh`까지 함께 초기화한다.
- **Outgoing 단건 자가 치유 0-낭비 원칙 (`poller_authored.rs`, `poller_classifier.rs`)**: `has_formal_review_still_in_requested` 기반 단건 `fetch_pr_detail` 자가 치유는 정식 판정(`APPROVED`/`CHANGES_REQUESTED`)이 `requested_reviewers`에 잔존할 때만 발동해 인라인 `COMMENTED` 리뷰에 대한 API 낭비를 0으로 막고, `last_review_detail_fetch`(`MAX=128`)는 `Ok(fresh_pr)` 성공 시에만 기록해 일시 오류 시 자동 재시도를 보장한다.

---

## 2026-12-28 저지연 터미널 타이핑 · Slow PC 백프레셔 · 앱 경량화 교훈

- **저지연 키 입력 & Leading-Edge 즉시 에코 (`client.rs`, `attach.rs`, `useXtermWriteQueue.ts`, `xtermImeBridge.ts`)**: `<=512B` 키 입력을 제어 우선 채널 `tx`로 승격해 크레딧/리사이즈 프레임 뒤 굶주림을 해소하고, Enter/Esc/Ctrl+C 후처리 `hub.notify_*`를 `tokio::spawn`으로 비동기 분리해 `terminals.write()` 락 대기를 제거한다. Rust `attach.rs`와 FE `useXtermWriteQueue.ts` 모두 유휴 소형 에코(`<=4KB`, `>=12ms`)에 Leading-Edge 즉시 플러시를 적용해 16~31ms + rAF 이중 버퍼 에코 지연을 제거하면서 연속 대량 출력 시 기존 16ms/rAF·128KB 배치를 그대로 유지한다. `xtermImeBridge.ts`는 `.composition-view` DOM 참조와 6종 스타일을 캐싱한다.
- **Slow PC 증폭 루프 차단 (`useDashboardWorkerSync.ts`, `worktreeRefreshScheduler.ts`, `useHerdrSync.ts`, `inspect.rs`, `xtermRecovery.ts`, `useXtermSession.ts`, `preview.rs`, `file_index.rs`, `useFileIndexWarmup.ts`)**: Web Worker in-flight 백프레셔(5초 워치독·단일 병합 재발사), Worktree 스캔 소요시간 비례 Post-Scan 쿨다운(`max(base, min(2*dur, 60s))`)·적응형 폴링(45s→90s/120s)·O(N) 경량 시그니처·`tokio::fs::try_exists`, XTerm `blankCheck`(1800ms/2500ms)·WebGL 3-Strike 복구·건강한 WebGL `clearTextureAtlas()` 생략, `preview.rs` 2.5초 타임아웃 + 연속 타임아웃 쿨다운 백오프(`3s→8s→15s`), `file_index` 웜업 디바운스(`1200ms`)·`DELTA_TTL`(`60s`)로 고부하 PC에서의 2차 폭주를 원천 차단한다.
- **Zen 280ms 리렌더 0회화 · 2.5fps 배경 · Flow O(1) 인덱스 · PerfHud 계측 (`zenBucketSelectors.ts`, `ZenSessionLiveDigest.tsx`, `ZenModeView.tsx`, `ZenHeroCard.tsx`, `ZenChillBackdropCanvas.tsx`, `FlowLeftPaneShell.tsx`, `perfMetrics.ts`, `PerfProfilerHud.tsx`)**: `ZenModeView`는 `computedStructureToken` `WeakMap` 버킷 셀렉터로 280ms 프리뷰 틱 리렌더를 0회로 줄이고 실행 행은 `<ZenSessionLiveDigest>` 원시 리프만 갱신한다. 터미널 드로어 오픈 중 픽셀 배경은 `400ms`(2.5fps)로 감속하고, `FlowLeftPaneShell`은 `WeakMap` 인덱스로 30ms `terminals` 전수 순회를 O(1) 조회로 대체하며, `PerfProfilerHud`에 `Git Scan` 및 `Echo / Backpr` 지표를 노출한다.

---

## 2026-12-29 DEC-2026 동기화 프레임 원자 조립 · XTerm v6 · Credit 무누수 · 자동응답 격리 교훈

- **DEC-2026 동기화 프레임 원자 조립 & `@xterm/xterm@6.0` (`sync_frame.rs`, `attach.rs`, `xtermRecovery.ts`, `xtermFit.ts`)**: `attach.rs`는 `SyncFrameTracker`로 `\x1b[?2026h`..`\x1b[?2026l` 경계를 추적해 미닫힘 동기화 프레임 중에는 `leading_edge_echo` 및 16KB 중간 분할을 금지하고 256KB/48ms 상한 내에서 1회 원자 전송한다(일반 비동기화 타이핑의 0ms 에코는 유지). `@xterm/xterm@6.0` 네이티브 DEC-2026 지원 및 `xtermFit.ts` v6 기본 스크롤바(`XTERM_V6_DEFAULT_SCROLLBAR_PX = 14`) 폴백을 유지한다.
- **XTerm 1-in-flight 256KB 병합 & Credit 무누수 (`useXtermWriteQueue.ts`, `attach.rs`)**: `MAX_IN_FLIGHT_XTERM_WRITES = 1`, `MAX_XTERM_FRAME_BYTES = 262_144`, ack `16ms`/`8KB`(Rust `credit_deadline` 16ms)를 유지하며, 4MB 큐 드롭 및 `term.write` 예외 경로에서도 반드시 `reportConsumedBytes`를 호출해 `herdr-core` 256KB credit window 영구 누수를 차단한다.
- **자동응답 `FrameKind::AutomaticInput` 라우팅 & 순수 ASCII 디스패치 (`xtermAutoReplyFilter.ts`, `xtermInteraction.ts`, `protocol.rs`, `attach.rs`, `prompts_dispatch.rs`, `quickReply.ts`, `TerminalPresetBar.tsx`)**: 중복 Focus(`\x1b[I`/`\x1b[O`)는 0-IPC 드랍하고 CPR/DSR/DA/DECRQM/OSC10~12/XTWINOPS/DECRQSS는 `Frame::automatic_input`으로 전송해 `herdr-core` `HC_QUIET_MS`(3초) 리셋을 차단한다. Flow 1줄 디스패치 지시문은 순수 ASCII(Em-dash/백틱/한글 금지)를 유지하며 `terminal.send`(`sendTerminalText`) 뒤 중복 `terminal.keys(["enter"])` 호출을 금지한다.
- **HDD 자동 감지 Git 직렬화 · `--no-optional-locks` · O(1) 볼륨 스토리지 프로브 (`storage_probe.rs`, `worktree_paths.rs`, `worktree.rs`, `inspect.rs`)**: Win32 비관리자 `CreateFileW(access=0)` + `IOCTL_STORAGE_QUERY_PROPERTY` + `GetVolumeInformationW`(ReFS Dev Drive 판별) 결과를 최대 32 드라이브 프로세스 캐싱하고, HDD 볼륨 Git 스캔은 `Semaphore(1)`로 직렬화(SSD/Dev Drive는 `Semaphore(4)` 병렬 유지)하며 읽기 전용 `git status`/`git diff`에 `--no-optional-locks`를 강제한다. 용량 조회는 재귀 폴더 순회 없이 O(1) `GetDiskFreeSpaceExW`만 사용하고 잔여 `.jjdr-trash-*` 탐지는 depth-1로 제한한다.
- **Flow Build 산출물 온디맨드 집계 · 0-IPC 진행 카운터 · PR 팝업 단일 `setTimeout` (`flow/build_summary.rs`, `FlowBuildArtifactCard.tsx`, `FlowWorkingHero.tsx`, `PrReviewPromptBar.tsx`)**: `flow_get_build_summary`는 Build Decision 카드가 표시될 때만 `run_git_with_semaphore` + `--no-optional-locks` + 100파일 상한으로 1회 조회하며(`FlowWorkingHero` 실행 중 카운터는 기존 `worktreesByProject` O(1) `useShallow` 재사용으로 IPC 0건), `PrReviewPromptBar` 10분 자동 닫힘은 `setInterval` 없이 후보 키당 단일 `setTimeout`(0% CPU)으로 처리한다. Worktree 생성·보조·Sparse·복구·`terminal.run` RPC 타임아웃은 180s(3분)로 상향되었다.
- **Codex Inline(`--no-alt-screen`) 기본 실행 · `?1003h` 마우스 호버 0-IPC 차단 · DEC-2026 마감 클램핑 · JSON-RPC `params` 언래핑 & Braille 스피너 억제 (2026-12-30 추가)**:
  - 워크트리·세션·Flow·자동리뷰 전 경로의 Codex 실행에 `--no-daemon --no-alt-screen`을 기본 보장해 `?1049h`/`?1003h` 재드로우 및 마우스 호버 트래킹 스톰을 원천 차단한다.
  - 수동 풀스크린 TUI 대비용으로 SGR/X10 비클릭 마우스 호버 시퀀스(`(cb & 96) == 32 && (cb & 3) == 3`)를 `xtermAutoReplyFilter.ts`와 `attach.rs`에서 0-IPC 이중 차단하고, `computeCodexSubmitGapMs`는 붙여넣기·다중문자·고속 버스트에만 55ms 갭을 적용한다.
  - `sync_frame.rs`/`attach.rs`는 완료된 초기 DEC-2026 프레임(`>=512B`)을 즉시 플러시하고 비동기 전환 시 잔여 48ms 마감을 `normal_deadline`으로 클램핑한다. FE 쓰기 큐(`xtermRecovery.ts`/`useXtermWriteQueue.ts`)는 64KB 첫 페인트 0ms 쓰기·커서 제어 프레임 쿨다운 비소모·최대 2회 `queueMicrotask` 드레인을 유지하며, `useXtermSession.ts`는 `emptyMs: 90` + Standby→Live 1-rAF 연결을 사용한다.
  - `event_envelope.rs`/`events.rs`는 `hc` JSON-RPC 2.0 `params`+`data`를 평탄화 언래핑하고, 비-Gemini 터미널의 12 Hz Braille(`U+2800..=U+28FF`) 스피너 전용 타이틀 변경은 `dirty_terminals`/`notify_dirty()`를 발행하지 않고 조용히 갱신한다.
