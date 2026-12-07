# JJDR Performance Deep Audit & Edge-Case Optimization Plan (2026-12-08)

> **목표**: 메모리·CPU·리렌더·GPU 전 영역의 병목과 두 가지 핵심 엣지케이스(**① 퇴근 자동승인 ON + 모니터 OFF / 장시간 AFK**, **② Companion ↔ Full 모드 전환 & Living Pill 오버레이**)를 리그레션 없이 일괄 해소한다.

---

## 1. 핵심 설계 결정

1. **Windows 모니터 OFF / 세션 잠금 네이티브 감지 + 프론트엔드 AFK 안전망**:
   - `window_bounds.rs`의 기존 `main_subclass_wndproc`에 Win32 `RegisterPowerSettingNotification(GUID_CONSOLE_DISPLAY_STATE)` 및 `WTSRegisterSessionNotification(WTS_SESSION_LOCK / WTS_SESSION_UNLOCK)`을 연결해 모니터가 꺼지거나 잠길 때 즉시 `main_in_background = true`를 강제 전파한다.
   - `SystemSleepGuard`는 Windows 10/11 Modern Standby(S0ix)에서도 안정적으로 동작하도록 `PowerCreateRequest` + `PowerSetRequest(PowerRequestSystemRequired / PowerRequestExecutionRequired)`를 우선 사용하고 실패 시 `SetThreadExecutionState`로 폴백한다.
2. **Companion ↔ Full 전환 시 `AttachedTerminalDrawer` 30초 유예 보존**:
   - Companion 진입 시 XTerm/WebGL/PTY를 즉시 파괴하지 않고 CSS 숨김 + 백그라운드 절전 모드로 30초 유예한 뒤, 30초 이상 Companion에 머물면 자동 언마운트해 RAM을 회수한다. (빠른 왕복 시 0ms 복귀 & WebGL 보존, 장시간 Companion 유지 시 RAM 0 유지)
3. **자동승인 파이프라인 완전 비동기 분리**:
   - `process_auto_approve_if_enabled`를 `jjdr:state-batch` 송신 루프에서 분리된 전용 Tokio 태스크(`Notify` + `Semaphore(4)` + `terminal.keys` 3s 타임아웃)로 실행한다.
   - `notify_codex_user_input`에서 `hub.terminals`의 `blocked` 상태를 즉시 해제해 Codex 5초 중복 Enter 오발사를 원천 차단한다.

---

## 2. Batch별 작업 범위

### Batch 1 — Backend Core (Auto-Approve · Sleep/Display Guard · Preview · Lock Contention)
- [ ] `src-tauri/src/commands/window_bounds.rs`, `src-tauri/src/lib.rs`: Win32 디스플레이 OFF / 세션 잠금 감지 후 `hub.set_main_in_background` + `jjdr:main-bg-changed` 동기화
- [ ] `src-tauri/src/herdr/sleep_guard.rs`: `PowerCreateRequest` / `PowerSetRequest` 우선 적용 + `SetThreadExecutionState` 폴백 + 실제 활성 결과 반영
- [ ] `src-tauri/src/herdr/supervisor.rs`, `events.rs`, `smart_approve.rs`, `codex_screen.rs`, `preview.rs`:
  - 자동승인 전용 워커 태스크 분리 + `!client.is_connected()` 가드 + `terminal.keys` 3s 타임아웃
  - `notify_codex_user_input`의 Codex 전용 가드 + `hub.terminals` `blocked` 해제 + `"removed"`/`apply_full_snapshot` 전체 맵 정리
  - `schedule_delayed_preview` 주소별 중복 억제 + `preview.rs` 인라인 500ms 슬립 제거 + 락 밖 단일 `strip_ansi` 사전 처리 + 정적 idle 백오프
  - `PersistenceStore::is_bg_power_save_enabled()` 경량 리더 + `events.rs` `Value::take` 클론 제거

### Batch 2 — Backend Companion · Overlay · Memory Hygiene
- [ ] `src-tauri/src/commands/overlay.rs`, `lib.rs`: 모든 오버레이 변경 경로에 `bg_overlay_op_lock` 직렬화, 누락 2곳 `schedule_overlay_idle_destroy` 추가, `is_main_visible_to_user` rect 교차 선검사 + 500ms TTL 캐시
- [ ] `src-tauri/src/commands/system.rs`, `lib.rs`: `window_mode_lock` 직렬화 + Windows `SetWindowPos` 단일 원자 배치(DPI 순서 수정 및 4중 `WM_SIZE` 제거)
- [ ] `src-tauri/src/commands/worktrees.rs`: `teardown_worktrees_batch`에 `&norm_wt` 전달
- [ ] `src-tauri/src/team/jobs.rs`, `lifecycle.rs`, `poller.rs`: `Failed` 잡 상한(50), Mutex 밖 비동기 리포트 삭제, `fail_job` 시 `trust_attempts` 정리, `extra_watched_repos` 상한(32)

### Batch 3 — Frontend AFK · XTerm · Audio · Overlay/Notifications
- [ ] `src/utils/zenChillAudio.ts`, `src/components/zen/ZenChillBackdropCanvas.tsx`: `if (this.paused) return;` 선행 가드, 초기 paused 시 `syncFrame` 스킵, `drop-shadow` 제거(Zero-Blur 복구), 오프스크린 캔버스 명시 해제
- [ ] `src/hooks/useXtermSession.ts`: `bgPaused` 시 `cursorBlink` 해제 + 300ms 저빈도 플러시 + `rAF` 200ms 워치독 폴백 + 128KB 청크 분할 파싱
- [ ] `src/hooks/useHerdrSync.ts`: 자동승인 ON 중 permission OS 알림 억제, 백그라운드 `scheduleWorktreesRefresh` 지연(복귀 시 1회 실행), `removed_addresses` 시 `clearTabSplit` 정리
- [ ] `src/utils/bgOverlay.ts`, `src/hooks/useLivingPillSync.ts`, `src/components/overlay/BgOverlayToast.tsx`: `stamp`에서 변동 프리뷰 텍스트 제거, 자동승인 대상 alert 억제, 오버레이 `visibilitychange` idle 적용

### Batch 4 — Frontend Companion · Re-render · Worker Hot-Path · Modals/CSS
- [ ] `src/utils/radarAutoReview.ts`: 무변경 `lane` 원본 참조 보존 (`React.memo(RadarProjectNest)` 복구)
- [ ] `src/components/rail/CompanionActiveList.tsx`, `CompanionNowCard.tsx`: 사라진 `expandedAddr` 자동 해제 + 백그라운드 비핀 스킵, `worktreeMeta` 원자 구독
- [ ] `src/hooks/useDashboardWorkerSync.ts`, `src/workers/dashboardLogic.ts`: Companion 최소화/비핀 디퍼럴 복구, 백그라운드 `structuralChanged` 1000ms 스로틀, `applyBatch` 자동 ack 디바운스 유지, `dashboardLogic.ts` O(1) 맵핑 최적화
- [ ] `src/store/useAppStore.ts`, `src/store/useUiStore.ts`: `ackTurnsChanged &&` 가드, `parseMissionFromText` 6줄 시그니처 캐시, `setMainInBackground` 동등성 가드, `clearToast` 타이머 해제
- [ ] `src/App.tsx`, `src/services/tauriCompanionBridge.ts`, `src/hooks/useCompanionWindowMode.ts`, `src/hooks/useGlobalShortcuts.ts`: `AttachedTerminalDrawer` 30초 유예 보존, `toggleCompanionWindowMode` 인플라이트 락, `syncPinForMode` 시퀀스 가드, Companion 단축키 가드
- [ ] `WeakMap<DashboardWorkerResult, T>` 셀렉터 캐시 (`RadarProjectDock`, `RadarGlanceStage`, `useDrawerWorkspaceSlots`, `ZenModeView`) + `ZenDispatchView`/`ZenEmptyBriefing`/`QuickFileModal` 3.5Hz 리렌더 제거 + `useZenDispatchMonitor.resetTracking` `useCallback`
- [ ] `WorkspaceSearchModal` 가상화, `CodeViewerModal` `useDeferredValue`, `MermaidBlock` rAF ref 팬, `MarkdownViewerModal` 이미지 캐시 상한, 드래그 리스너 언마운트 정리, `ZenRunningMissionCard` `scaleX` 전환, `index.css` idle `will-change: auto`, `performanceContracts.test.ts` `\bdrop-shadow\b` 추가

---

## 3. 검증 계획
- `npm run test` (신규 단위 테스트 포함)
- `npm run check:perf`
- `npm run check:map`
- `npm run build`
- `cargo test` & `cargo check` (in `src-tauri`)
- 테스트 결과 저장: `docs/test_results_2026-12-08_perf_deep_audit.txt`
- 가이드라인 & 맵 동기화: `important/performance_guidelines.md`, `docs/PERFORMANCE_GUIDELINES.md`, `docs/app_map/*.md`
