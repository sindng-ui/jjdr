# 구현 계획서 — Alt+W 좌문서|우터미널 모드 · AI 터미널 우측 잘림 수정 · Gemini 조기 완료 근본 해결

- 작성일: 2026-12-11
- 상태: 구현 및 검증 완료

## 1. Alt+W 좌문서 | 우터미널 워크스페이스 모드
- 0-Step 스마트 자동 바인딩(`src/utils/docSplitWorkspace.ts`): 현재 연결 터미널 → 선택 카드 → 활성 AI 세션 → 첫 프로젝트 순으로 즉시 진입.
- `App.tsx` Flexbox 2-Pane 레이아웃 + `React.lazy` `<DocTerminalLeftPane />` (ADE-Zero-Impact 준수, XTerm WebGL 0ms 유지).
- `Ctrl+P`로 왼쪽 문서뷰어 파일 자유 전환(Code ↔ Markdown 상호 배타 정리), `inlineMode`에서 모든 기본 문서뷰어 기능 유지 + XTerm 포커스 중 단축키 격리.
- 빈 좌측 패널 Git Dirty/MRU 원클릭 퀵 픽커, 마크다운 `[AI 전송]`(`@path`), 헤더 `[Ctrl+P]`/`[Alt+W]` 칩 추가.

## 2. AI 터미널 오른쪽 끝 잘림 근본 수정
- `src/index.css`: `.xterm`, `.xterm *`, `.xterm-char-measure-element`에 `letter-spacing: 0 !important;` 명시.
- `src/utils/xtermFit.ts`: 커스텀 스크롤바 최소 `8px` + 우측 안전 버퍼 `6px`를 보장하는 `computeSafeTerminalDimensions` 및 `fitXtermSafely` 구현.
- `src/hooks/useXtermSession.ts`: `fitXtermSafely` 적용 + `uiZoomFactor` 변경 시 `clearTextureAtlas()` + `fitNow()` + `document.fonts.ready` 재계산 연동.

## 3. Gemini 작업 중 조기 완료(working 애니메이션 소실) 다방면 근본 해결
- `src-tauri/src/gemini/fingerprint.rs`: 스피너·타이머·도구 출력 민감 `compute_raw_activity_hash_clean` 추가.
- `src-tauri/src/gemini/screen.rs`: 하단 탐색 범위 `16 → 24줄`, 입력창 위 스피너 탐색 `spinner_start..inp_idx` 확대, 회전 스피너(`◐◓◑◒◴◷◶◵`) 및 `has_active_working_signal` 추가.
- `src-tauri/src/gemini/state.rs`: `HOOK_DONE_FALLBACK`(45s+15s) / `SCREEN_DONE_CONFIRM_MS`(5s)에 `raw_activity_hash` 적용, 미확인 `done → working` 자가 복구(`screen_working_recovery`, 2s 잔상 유예 + 1.5s 2-Tick) 추가.
- `src-tauri/src/gemini/state_native.rs`: Hook + Screen `working` 전면 보호(`is_working_protected`).
- `src-tauri/src/herdr/events.rs`: `is_done` live Gemini 세션 주기적 화면 체크 허용.
- `src-tauri/src/gemini/resolver.rs` & `src-tauri/src/commands/attach.rs`: CWD 폴백 `working` 세션 우선 매칭 + `↑`/`↓` 후 `Enter` 제출 시 `user_prompt_submitted` 트리거.
