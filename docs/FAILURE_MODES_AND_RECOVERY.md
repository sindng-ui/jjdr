# JJDR 장애 · 엣지케이스 & 복구 플레이북 (`FAILURE_MODES_AND_RECOVERY.md`)

> **기준 시나리오**: [UI_SCENARIOS.md](UI_SCENARIOS.md) (`S0-1` ~ `S9-3`) · **유지보수 지침**: [important/ui_scenarios_guidelines.md](../important/ui_scenarios_guidelines.md)
>
> **목적**: 외부 프로세스·네트워크·GPU·OS 절전·대용량 파일 등 실전 장애 상황에서 앱이 먹통·무한루프·데이터 손실 없이 Graceful Fallback 하도록 보장하는 FMEA(고장 모드 영향 분석) 플레이북입니다.

---

## 1. 핵심 장애 모드 & 자동 복구 매트릭스 (FMEA)

| # | 장애 모드 | 연계 시나리오 | 감지 메커니즘 | 자동 복구 / Fallback 동작 | 사용자 노출 UX | 핵심 구현 파일 |
| :---: | :--- | :---: | :--- | :--- | :--- | :--- |
| **F1** | `herdr-core` / `hc connect` 크래시 또는 파이프 단절 | `S0-2`, `S4-4` | Framed 프로토콜 EOF / 헬스 상태 `disconnected` | 백그라운드 세션은 `outlive_parent: true`로 생존. `reconnect_herdr` + `AttachManager::reset_stream` + SIGWINCH 너지 + `full_sync` 재수화 | 상단 `HerdrHealthBanner` + `[Reconnect]` 버튼 | `src-tauri/src/herdr/client.rs`, `commands/attach.rs`, `HerdrHealthBanner.tsx` |
| **F2** | XTerm WebGL 컨텍스트 유실 / 폭주 출력 / DWM VSync 정지 / 채널 재사용·무바이트 빈 화면 | `S4-4`, `S9-1` | WebGL `onContextLoss`·`inspectWebglCanvasHealth` / `inFlightWritesRef >= 2` / 120ms Reveal 폴백 / 850ms 무바이트 감지 / 채널 소유권 토큰 | WebGL 실패·0×0 캔버스 감지 시 DOM 렌더러 자동 폴백(`recoverXtermSurface`). `register_channel_with_token`으로 재사용 채널 오삭제 차단. `hiddenGrace` 중 신규 attach 지연, 복귀·무바이트 빈 화면 시 `nudge_terminal_redraw`→`reset_stream` 1회 자동 자가복구. `term.write` 예외 데드락 방어 + 프레임당 128KB 청크 캡 + 200ms 워치독 | 수동 복구 버튼 없이 자동 화면 복원 (비상 시 수동 `복구` 버튼 & `AppErrorBoundary` 유지) | `src/hooks/useXtermSession.ts`, `src/hooks/useXtermWriteQueue.ts`, `src/utils/xtermRecovery.ts`, `src/utils/xtermRevealGate.ts`, `src-tauri/src/commands/attach.rs`, `src-tauri/src/herdr/{client,attach_mgr}.rs` |
| **F3** | GitHub API 403 / 60req/hr 제한 / 사내 PAC·NTLM 프록시 / Outgoing PR ETag 304 역전·본문 마커 유실·부팅/폴링 레이스 | `S0-3`, `S6-1`~`S6-4` | HTTP 403 / `reqwest` 에러 / TLS 루트 CA 오류 / 마커 유실·미확인 리뷰어 감지 | **업데이터**: 1순위 CDN `latest.json` → 2순위 웹 리다이렉트 → 3순위 API + `.NET HttpClient` Windows PAC 폴백. **팀 폴러**: ETag 캐시(`open_pulls_endpoint_url` `per_page=100` 단일화 + 절반 LRU eviction) + `idle_with_report` 지수 백오프(`15s→30s→60s`). **Outgoing 보존**: `authored_prs.json` 리뷰어/등급 메타로 본문 마커 유실 시 로컬 폴백 복원(오픈 PR untrack 금지), 미확인 리뷰어 감지 시 120초 쿨다운 비-ETag 강제 재조회 자가 치유, `authored_mutation_gen` 동시성 세대 병합, FE 부팅 팀 조회 분리 + 라이브 이벤트 선점 가드, 100건+ PR `?since=` 코멘트 보완 | 오프라인 부팅 체크 무음 스킵, Outgoing 복원/치유는 `Outgoing Healed` 진단 로그 및 칩 툴팁으로 투명 안내 | `src-tauri/src/update/{github,web_fallback,win_http}.rs`, `team/{github_api,github_api_mutations,authored_tracker,poller,poller_authored,poller_reconcile,poller_classifier,monitor}.rs`, `src/hooks/useHerdrSync.ts` |
| **F4** | 자동 리뷰 워커 쿼터 소진 / 신뢰 프롬프트 / GitHub 코멘트 미등록(`PENDING` 드래프트 포함) / 1시간 타임아웃 | `S6-3`, `S6-7` | `reject.rs` Layer-2 패턴 / `completion.rs` GH 증거 검증·`has_pending_draft_review` / 1시간 경과 타이머 | 쿼터·오류 시 3-Tier 자동 폴백(`high → mid → low`). 로컬 MD만 있고 GH 코멘트 누락 시 8초 전파 유예 → 라이브 터미널 1회 자동 넛지 → 미등록 확정 시 `Failed(gh_missing)` 전이(워커 슬롯 해제 + Worktree/터미널 보존, `ack_job`·원격 취소·재부팅 복구에서도 미등록 완료/삭제 차단). 1시간 초과 시 최상위 알림 발행 | Radar/Zen `GH 미등록` 경고 배지 + `[터미널 보기]` CTA 및 `AutoReviewTimeoutAlertModal`(`z-[105]`) 노출 | `src-tauri/src/team/{reject,orchestrator,monitor,completion,lifecycle,recovery}.rs`, `ZenIncomingReviewCard.tsx`, `RadarWorktreeRow.tsx`, `AutoReviewTimeoutAlertModal.tsx` |
| **F5** | Gemini CLI 훅 손상 / UDP 드롭 / 쉘·툴 실행 중 조기 완료·오탐 차단 / 고스트 턴 루프 | `S1-1`, `S9-3` | Loopback 토큰 검증 / OSC 0 타이틀(`✦`/`⏲`/`✋`/`◇`) / `done_gate` 정적 확인 창 / 48줄 활동 해시 & 안정화 지문 | 훅 실패 시 Layer-2 화면 파서(`screen.rs` + `state_screen.rs`) 자동 폴백. `AfterAgent`·폴백·`fast_turn_done` 전 경로가 `done_gate` 정적 확인(기본 2.5s / 백그라운드 프로세스 6s / 3샘플)을 통과하고 OSC 0 `Working`/`ActionRequired` 및 포그라운드 쉘(`! Shell awaiting input`, `⊶`/`⊷`)이 완료를 보류. `compute_stable_screen_fingerprint` + `cleared_stamp`로 무한 `working↔done` 루프 차단 | 터미널이 실제로 멈춘 뒤에만 `done` 노출, 작업 중 조기 확인 팝업 0 | `src-tauri/src/gemini/{bridge,title,done_gate,fingerprint,screen,state,state_screen,state_native}.rs` |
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
