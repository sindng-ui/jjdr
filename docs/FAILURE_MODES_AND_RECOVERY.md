# JJDR 장애 · 엣지케이스 & 복구 플레이북 (`FAILURE_MODES_AND_RECOVERY.md`)

> **기준 시나리오**: [UI_SCENARIOS.md](UI_SCENARIOS.md) (`S0-1` ~ `S9-3`) · **유지보수 지침**: [important/ui_scenarios_guidelines.md](../important/ui_scenarios_guidelines.md)
>
> **목적**: 외부 프로세스·네트워크·GPU·OS 절전·대용량 파일 등 실전 장애 상황에서 앱이 먹통·무한루프·데이터 손실 없이 Graceful Fallback 하도록 보장하는 FMEA(고장 모드 영향 분석) 플레이북입니다.

---

## 1. 핵심 장애 모드 & 자동 복구 매트릭스 (FMEA)

| # | 장애 모드 | 연계 시나리오 | 감지 메커니즘 | 자동 복구 / Fallback 동작 | 사용자 노출 UX | 핵심 구현 파일 |
| :---: | :--- | :---: | :--- | :--- | :--- | :--- |
| **F1** | `herdr-core` / `hc connect` 크래시 또는 파이프 단절 | `S0-2`, `S4-4` | Framed 프로토콜 EOF / 헬스 상태 `disconnected` | 백그라운드 세션은 `outlive_parent: true`로 생존. `reconnect_herdr` + `AttachManager::reset_stream` + SIGWINCH 너지 + `full_sync` 재수화 | 상단 `HerdrHealthBanner` + `[Reconnect]` 버튼 | `src-tauri/src/herdr/client.rs`, `commands/attach.rs`, `HerdrHealthBanner.tsx` |
| **F2** | XTerm WebGL 컨텍스트 유실 / 폭주 출력 / DWM VSync 정지 | `S4-4`, `S9-1` | WebGL `onContextLoss` / `inFlightWritesRef >= 2` / 200ms 워치독 | WebGL 실패 시 DOM 렌더러 자동 폴백. 프레임당 128KB 청크 캡 + O(1) 헤드 커서 + 200ms 타이머 워치독으로 PTY 크레딧 데드락 방지. 숨김 중 출력 있었다면 `visibilitychange` 복귀 시 1회 리프레시 | 끊김 없는 스트리밍 유지 (최악 시 드로어 `AppErrorBoundary` 리셋) | `src/hooks/useXtermSession.ts`, `src-tauri/src/commands/attach.rs` |
| **F3** | GitHub API 403 / 60req/hr 제한 / 사내 PAC·NTLM 프록시 | `S0-3`, `S6-1`~`S6-4` | HTTP 403 / `reqwest` 에러 / TLS 루트 CA 오류 | **업데이터**: 1순위 CDN `latest.json` → 2순위 웹 리다이렉트 → 3순위 API + `.NET HttpClient` Windows PAC 폴백. **팀 폴러**: ETag 캐시(절반 LRU eviction) + `idle_with_report` 미캐시 체크 지수 백오프(`15s→30s→60s`) | 오프라인 부팅 체크는 무음 스킵, 수동 체크 시 원인별 토스트 안내 | `src-tauri/src/update/{github,web_fallback,win_http}.rs`, `team/{github_api,monitor}.rs` |
| **F4** | 자동 리뷰 워커 쿼터 소진 / 신뢰 프롬프트 / 1시간 타임아웃 | `S6-3`, `S6-7` | `reject.rs` Layer-2 패턴 감지 / 1시간 경과 타이머 | 쿼터·오류 감지 시 3-Tier 자동 폴백(`high → mid → low`). 1시간 초과 미완료 시 최상위 알림 발행 | `AutoReviewTimeoutAlertModal`(`z-[105]`) 노출 및 수동 재실행 지원 | `src-tauri/src/team/{reject,orchestrator,monitor}.rs`, `AutoReviewTimeoutAlertModal.tsx` |
| **F5** | Gemini CLI 훅 손상 / UDP 드롭 / 고스트 턴 무한 루프 | `S1-1`, `S9-3` | Loopback 토큰 검증 / 100KB 손상 stdin / 화면 핑거프린트 | 훅 실패 시 Layer-2 화면 파서(`screen.rs`) 자동 폴백. `compute_stable_screen_fingerprint` + `cleared_stamp`로 푸터 드리프트·브레일 깜빡임에 의한 무한 `working↔done` 루프 원천 차단 | 상태 깜빡임 없이 정상 `done` 유지 | `src-tauri/src/gemini/{bridge,fingerprint,screen,state}.rs` |
| **F6** | 스트리밍 중 Worktree 삭제 / Git 락 / 초대형 Dirty 레포 | `S2-6`, `S7-2`, `S7-4` | 삭제 IPC / `git` 세마포어 경합 / Dirty 파일 500건 초과 | 병렬 비동기 세션 종료 + `file_index`/`symbol_index` 즉시 Evict + `pruneTabSplits`. `git` 작업은 `Semaphore(4)` 직렬화. `build_worktree_delta_blocking`은 최대 `500`파일 상한 적용 | `jjdr:worktree-teardown-result` 완료 토스트 | `src-tauri/src/commands/worktrees.rs`, `symbols/indexer.rs`, `useHerdrSync.ts` |
| **F7** | 대용량/바이너리 파일 열기 / 로컬 이미지 과다 | `S7-4`, `S7-5` | 2MB 텍스트 캡 / NUL 바이너리 감지 / 8MB 이미지 캡 | `read_text_file` 2MB 스트리밍 캡 & 비절단 파일 제로카피 UTF-8. 바이너리 파일 즉시 차단. 로컬 이미지 8MB 제한 + 캐시 40건 상한. Mermaid SVG 32건/4MB 상한 | 절단 안내 배지 또는 안전한 에러 토스트 | `src-tauri/src/commands/files.rs`, `MermaidBlock.tsx`, `MarkdownViewerModal.tsx` |
| **F8** | 모니터 OFF / 세션 잠금 / 멀티모니터 경계 이탈 | `S1-1`, `S8-1`, `S9-1` | Win32 `GUID_CONSOLE_DISPLAY_STATE` / `WTS_SESSION_LOCK` / `WM_GETMINMAXINFO` | 모니터 OFF·잠금·5분 AFK 시 자동 절전(`data-jjdr-idle="true"`). `toggle_maximize_safe` 및 `window_toggle_companion_size`가 현재 모니터 Work-Area 내로 안전 클램핑 | 복귀 시 창이 화면 밖으로 사라지거나 CPU 스파이크 발생 안 함 | `src-tauri/src/commands/window_bounds.rs`, `commands/system.rs` |
| **F9** | Living Pill 보조 WebView2 좀비화 / 레이스 컨디션 | `S9-2` | 동시 show/hide 호출 / 장시간 숨김 | 모든 조작을 `bg_overlay_op_lock`으로 직렬화. 숨김 전환 시 5분 타이머 예약(`schedule_overlay_idle_destroy`)하여 보조 WebView2 RAM 완전 회수 | 깜빡임 없는 `pill` 축소 및 장기 유휴 RAM 0 | `src-tauri/src/commands/overlay.rs`, `useLivingPillSync.ts` |

---

## 2. 장애 대응 설계 불변식 (절대 깨지면 안 되는 원칙)
1. **세션 무손실 원칙**: 앱 크래시·업데이트·재실행 시에도 `herdr-core` 하위 AI CLI 세션은 절대 강제 종료하지 않는다(`outlive_parent: true`, `keep: true`).
2. **UI 스레드 비차단 원칙**: 모든 `git`, 파일 스캔, AST 파싱, JSON 디스크 쓰기는 `spawn_blocking` 또는 비동기 `tokio::fs`로 격리한다.
3. **유계 메모리 원칙**: 장애로 재시도가 반복되더라도 모든 캐시·큐·이력 맵은 상한(Cap)을 초과하지 않는다.
4. **Silent Startup, Loud Manual**: 부팅 중 자동 업데이트/네트워크 실패는 조용히 스킵하되, 사용자가 명시적으로 실행한 액션의 실패는 반드시 원인과 함께 토스트/배너로 알린다.
