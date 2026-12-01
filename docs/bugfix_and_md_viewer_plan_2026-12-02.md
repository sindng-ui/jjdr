# jjdr 핵심 버그 수정 및 상용급 Markdown 뷰어 업그레이드 계획서 (2026-12-02)

## 1. 작업 범위 및 트랙 구성
1. **Track 1 (P0) — Gemini CLI 'time to chill' 오탐 오픈 & 도장(`CLEARED`) 후 무한 재오픈 루프 수정**
   - `src-tauri/src/gemini/state.rs`: 세션별 영구 Hook Authority(`hook_sessions`), `worked_since_done` 턴 중복 방어, `apply_user_ack` + FNV-1a 화면 꼬리 지문 잠금(`acked_screen_hashes`), 세션별 진단 요약(`diagnostics_for_terminals`) 추가.
   - `src-tauri/src/gemini/screen.rs`: 동적 Braille 스피너(`starts_with_braille_spinner`) 인식, `ctrl+c to cancel` 감지, `press ctrl+c`에 의한 `done` 오탐 제거, 하단 입력 프롬프트 존재 시 과거 에러 배너 재트리거 차단.
   - `src-tauri/src/gemini/bridge.rs`: 비대화형 `Notification`(`idle`/`info`/`update`/`complete` 등) 필터링, `sessions` 진단 포함.
   - `src-tauri/src/herdr/events.rs`: `notify_gemini_user_acked`, `gemini_session_diagnostics` 추가, `sync_terminals_now` 15초 만료 후 Hook 세션 스크린 폴백 제외, **델타 이벤트 경로 `overlay_terminal` 누락 보완**.
   - `src-tauri/src/commands/gemini_bridge.rs` & `lib.rs` & Frontend(`ZenModeView.tsx`, `dashboardLogic.ts`, `GeminiBridgeSettingsSection.tsx`): `acknowledge_gemini_session` 연동 및 Settings 내 세션별 Hook/Screen 모드 미니 진단 표시.

2. **Track 2 (P0) — 듀얼 모니터 좌측 전체화면(최대화) 시 우측 모니터 클릭 차단 버그 수정**
   - `src-tauri/src/store/window_bounds.rs` (신규): `clamp_max_rect_to_work_area`, `rect_overflows_work_area` 순수 기하 계산 및 단위 테스트.
   - `src-tauri/src/commands/window_bounds.rs` (신규): Windows `WM_GETMINMAXINFO` 서브클래스(`SetWindowLongPtrW`)로 최대화 영역을 현재 모니터 `rcWork`로 엄격 클램핑, 초과 시 `SetWindowPos` 보정, `Focused(false)` 시 `ReleaseCapture()`, `window_start_dragging` 시 좌클릭 눌림 검증(`GetAsyncKeyState(VK_LBUTTON)`).
   - `src-tauri/src/commands/overlay.rs`: `bg-overlay`에 `WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE` 강제 적용.
   - `src/components/layout/TopStatusBar.tsx`: 4px 이동 임계값 이후에만 `windowStartDragging()` 호출 + `onDoubleClick` 분리.
   - `src/hooks/useGlobalShortcuts.ts`: `F11`을 안전 최대화(`windowToggleMaximize`)로 가로채 exclusive fullscreen 트랩 방지.

3. **Track 3 (P1) — 전체 모달 외부 클릭 닫힘 방지 & Esc/닫기 UX 통일**
   - 전체 16개 모달 + 2개 CodeViewer 내부 팝오버에서 백드롭 `onClick` 닫힘 전면 제거.
   - `CommandPalette`, `QuickFileModal`, `WorkspaceSearchModal` 헤더에 명시적 `X` 닫기 버튼 추가.
   - `useGlobalShortcuts.ts`, `CodeViewerModal.tsx`, `MarkdownViewerModal.tsx`, `ReviewerPickerModal.tsx`의 `Esc` 캡처 계층 정리(검색바/줌 라이트박스/팝오버 우선 닫힘).

4. **Track 4 (P1) — 상용급 Markdown 뷰어 전면 업그레이드**
   - `marked` + `dompurify` + 동적 `import("mermaid")` 기반 `src/utils/markdownRenderer.ts` 전면 개편 (GFM 중첩 리스트/체크박스, 안전 HTML `<a ...>`/`<details>`/`<kbd>`, 코드 구문 강조, Mermaid 블록 분리, TOC 헤딩 추출, 상대 경로 로컬 이미지 마킹).
   - `src/styles/githubMarkdown.css`: GitHub 표준 중첩 Indent(`2em`, `disc`/`circle`/`square`, `li.md-task-item` flex 버그 제거), 4종 테마 연동, Zero-Blur.
   - `src/components/modals/markdownViewer/MermaidBlock.tsx` (신규): 동적 코드 스플리팅, 테마 연동, SVG 캐시, 확대/축소/리셋/소스 토글/복사/전체화면 드래그·휠 인스펙터, 오류 폴백.
   - `src/utils/markdownFind.ts` & `src/components/modals/markdownViewer/MarkdownFindBar.tsx` (신규): `Ctrl+F` DOM `TreeWalker` `<mark>` 하이라이트, 대소문자 구분(`Aa`), 이전/다음 이동.
   - `src/components/modals/markdownViewer/MarkdownTocPanel.tsx` (신규) & `src-tauri/src/commands/files.rs` (`read_local_image_data_url`): 목차(TOC) 사이드바 및 로컬 이미지 안전 표시.
