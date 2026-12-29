# 문서 뷰어 `Alt+W` 버튼 · Zen Flow 라운드/50분 Progress · 전 단계 Working/스피너 · Codex Flow Enter 미제출 2중 근본 해결 구현 계획 (2026-12-29)

## 개요
사용자 요청 5건을 일괄 구현하고 회귀 테스트 및 문서를 동기화했습니다.

1. **문서 뷰어 `[우측 터미널]` (`Alt+W`) 전환 버튼 및 열린 문서 워크트리 우선 연결**:
   - `MarkdownViewerModal.tsx` 및 `CodeViewerHeader.tsx` 모달 모드(`!inlineMode && !isReviewOnly`)에 `[우측 터미널]` 강조 필 버튼 추가(`CodeViewerModal.tsx` 894줄 유지, 라인 증가 0).
   - `docSplitWorkspace.ts`의 `findBestTerminalToAttach()`가 열린 문서(`rootPath`)와 일치하는 워크트리의 live 터미널을 최우선 부착하며, Companion 모드 자동 해제 및 비-live `attachedAddress` 재선택 보강.
2. **Zen Flow 카드 하단 Progress 라운드 클리핑 수정**:
   - `ZenChillClassicFlowRow.tsx` 내부 `<div role="button">`에 `overflow-hidden isolate`를 추가해 하단 `2px` GPU `scaleX` 막대기가 `rounded-b-2xl` 모서리 밖으로 돌출되지 않도록 수정(`ZenOutgoingPrPopover`는 외부 형제 노드라 클리핑 무영향).
3. **Zen 카드 Progress 50분 스케일 및 비례 4단계 색상 조정**:
   - `zenQueue.ts` `computeRunningProgressVisual`을 30분 오목 커브에서 **50분 스케일**(`ratio = min(1, mins / 50)`, `eased = 1 - (1 - ratio)^1.25`, `16%→92%`, 25분 시점 `60%`) 및 4단계 색상(`<8m` 하늘 · `8~20m` 민트 · `20~36m` 호박 · `36m+` 로즈)으로 조정.
4. **Zen Flow 전 단계(6단계 + 커스텀) Working 상태 · 실제 AI 작업 중 스피너 · 실시간 활동 가시성 통합**:
   - `flowMachine.ts`: 전 6단계+커스텀 `isAiRunning: true` 라벨/`shortLabel` 정비(`계획 수정 중`, `구현 중`, `자체리뷰 수정 중`, `PR 생성/초안/마무리 중`, `리뷰 수정 중 · R1` / `리뷰 작업 중 · R1`, `정리 작업 중`, `{커스텀} 수정 중`), 유휴 `code_review`를 중립 `muted` 톤으로 분리, `resolveFlowWorkingFallbackText` 추가.
   - `useZenChillFlows.ts` & `zenBucketSelectors.ts` & `ZenSessionLiveDigest.tsx` & `ZenEmptyBriefing.tsx`: `computed.allSessions` 직접 Flow `running` 수집 및 `byBucket`→`allSessions` 원시 폴백으로 다중 세션/필터 누락 버그 제거.
   - 실제 AI CLI 실행 중(`isAiRunning === true`)에만 `.jjdr-run-spinner-xs`(BG/AFK 자동 정지 · Zero-Blur)를 회전시키도록 `ZenChillClassicFlows`, `ZenChillClassicFlowRow`, `ZenScenicFlowCard`, `ZenScenicEmptyHud`, `FlowStageChip`, `FlowHeaderPill`, `FlowGlanceStrip` 일괄 적용(`F-INV-14` `FlowWorkingHero` 등 좌측 워크스페이스 영역은 `.jjdr-flow-beam` 유지).
5. **Codex Flow Enter 줄바꿈/미제출 2중 근본 해결**:
   - **Layer 1 (원천 차단)**: `attach_mgr.rs::channel_for_address`, 신규 `src-tauri/src/herdr/codex_submit.rs`(`build_codex_bracketed_paste_payload`, `CODEX_PASTE_TO_ENTER_DELAY_MS = 280`, `send_codex_attached_prompt_with_enter`), `commands/terminals.rs::send_terminal_text`에서 부착된 live Codex 세션은 Bracketed Paste 전송 후 `input_write_lock`을 해제하고 `280ms` 대기 뒤 단독 `\r` 제출.
   - **Layer 2 (완전 구제)**: 온디맨드 `read_terminal_screen_tail`(1.2s 타임아웃, `strip_ansi` 원본 보존, 쿨다운 우회) IPC 추가, `quickReply.ts`·`TerminalPresetBar.tsx` 전송 직전 프리뷰 스냅샷 캡처, `aiSubmitGuard.ts`에서 stale 프리뷰(`› Ask Codex anything`) 조기 중단 원천 차단·50% 스플릿 멀티라인 래핑 입력창 감지·`›` 앵커 플레이스홀더 정밀화·`480ms`/`650ms` 타이밍 보강, `GlobalQuickDispatchPopover.tsx`·`ZenOutgoingReviewsColumn.tsx`의 레거시 `90ms + Enter`를 `dispatchQuickReply`로 통일.
