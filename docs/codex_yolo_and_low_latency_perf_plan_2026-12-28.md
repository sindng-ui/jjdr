# Codex YOLO 수정 + 저지연 터미널 타이핑 + Slow PC 증폭 차단 + 앱 경량화 구현 계획 (2026-12-28)

## 개요
회사 환경(MSVC `cl.exe` 다중 빌드 고부하 + OpenAI Codex Managed Policy)에서 발생한 4가지 핵심 문제와 `PerfProfilerHud` 계측 지표를 통합 해결합니다.

1. **Codex YOLO 스킵 버그 수정 & 회사 정책 호환 모드**
   - `GlobalQuickDispatchPopover.tsx` / `zenDispatch.ts`의 `argv` 공백 미분할 수정(`parseAgentArgv`) + `terminals.rs` 단일 토큰 공백 분할 이중 방어.
   - `AppSettings.codex_yolo_mode`(`"bypass"` 기본 / `"workspace_write"` 회사 정책 호환 `--sandbox workspace-write --ask-for-approval never`) 추가, `GeneralSettingsTab` 2카드 선택 UI, `CreateWorktreeModal`/`LaunchSessionModal` 명령어 미리보기 연동.
   - `codex_screen.rs` / `smart_approve.rs` 파일 편집·디렉토리 신뢰 승인 패턴 보강(idle composer 가드 유지).
2. **저지연 터미널 타이핑**
   - `client.rs`: `<=512B` 인터랙티브 키 입력을 최우선 `tx` 채널로 승격.
   - `attach.rs`: Enter/Esc/Ctrl+C 후처리 `hub.notify_*`를 `tokio::spawn` 비동기 분리 + 유휴 소형 에코(`<=4KB`/`>=12ms`) Leading-Edge 즉시 플러시.
   - `useXtermWriteQueue.ts`: 유휴 소형 에코 Leading-Edge 동기 즉시 쓰기 패스트패스.
   - `xtermImeBridge.ts`: `.composition-view` DOM 참조(`isConnected`) 및 6종 스타일 캐싱.
3. **Slow PC 백프레셔 & 증폭 폭주 차단**
   - `useDashboardWorkerSync.ts`: in-flight 백프레셔 + 5초 stale 워치독 + 단일 병합 후속 발사.
   - `worktreeRefreshScheduler.ts` + `useHerdrSync.ts`: 스캔 소요시간 비례 Post-Scan 쿨다운(`max(base, min(2*dur, 60s))`), 적응형 폴링(45s→90s/120s), O(N) 경량 시그니처(`JSON.stringify` 제거).
   - `git/inspect.rs`: `tokio::fs::try_exists` 비동기 전환.
   - `xtermRecovery.ts` + `useXtermSession.ts`: `blankCheck` 완화(`1800ms`/`2500ms`), 바이트 수신/비가시 시 `resetStream` 차단, WebGL 3-Strike 복구, WebGL `"ok"` 시 `clearTextureAtlas()` 생략.
   - `preview.rs`: 타임아웃 `2.5s` 상향 + 연속 타임아웃 백오프(`3s→8s→15s`, 성공 시 리셋).
   - `useFileIndexWarmup.ts`(`1200ms`) & `file_index.rs`(`DELTA_TTL 60s`).
4. **앱 전반 경량화 (Zen / Flow) + `PerfProfilerHud` 지표**
   - `zenBucketSelectors.ts` + `ZenSessionLiveDigest.tsx` + `ZenModeView.tsx` + `ZenHeroCard.tsx` + Zen 실행 행 3종: 280ms `preview_delta`에서 `ZenModeView` 전체 트리 리렌더 0회화.
   - `ZenChillBackdropCanvas.tsx`: 터미널 드로어 오픈 중 `2.5fps`(`400ms`) 저속 감속(~80% CPU 절감).
   - `FlowLeftPaneShell.tsx`: `WeakMap` 기반 O(1) AI 생존 마스크 인덱스.
   - `perfMetrics.ts` + `PerfProfilerHud.tsx`: `Git Scan` 및 `Echo / Backpr` 실시간 지표 추가.
