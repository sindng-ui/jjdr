# 구현 계획서 — `Alt+W` 좌문서|우터미널 워크스페이스 홈 진입 고정 & 단계별 `Esc` 복귀/해제

- 작성일: 2026-12-11
- 상태: 구현 완료

## 1. 핵심 변경 사항
1. **항상 워크스페이스 홈 진입 (`src/utils/docSplitWorkspace.ts`)**:
   - `toggleDocTerminalSplitMode()`에서 `lastDocTarget` 자동 복원 제거 → `Alt+W`를 닫고 다시 열면 항상 `'좌문서 | 우터미널 워크스페이스'`(Dirty / 최근 파일 리스트) 상태로 진입.
2. **단계별 `Esc` 복귀/해제 (`src/utils/docSplitWorkspace.ts`, `src/hooks/useGlobalShortcuts.ts`)**:
   - `handleDocSplitEscape()` 추가 및 `useGlobalShortcuts.ts`에 연동(상위 모달·일반 `INPUT` 블러 이후, `!inXterm` 조건).
   - ① 문서 내 서브오버레이(`Ctrl+F`, Mermaid 줌, 아웃라인, 줄이동, Peek, 심볼 피커, 호버 카드) 존재 시 양보 → ② 열린 인라인 문서 닫고 워크스페이스 홈 복귀 → ③ 워크스페이스 홈에서 `Alt+W` 해제.
   - `docTerminalSplitMode` 활성 시 일반 보드/큐 방향키 탐색 차단.
3. **포커스 일관성 & 키보드 리스트 탐색 (`src/components/modals/DocTerminalLeftPane.tsx`, `src/components/terminal/AttachedTerminalDrawer.tsx`)**:
   - `AttachedTerminalDrawer`: `autoFocusOnAttach: focusedTerminalSlot !== "split" && !docTerminalSplitMode`로 `Alt+W` 진입 140ms 뒤 XTerm 포커스 탈취 차단.
   - `DocTerminalLeftPane`: 홈 컨테이너 `tabIndex={-1}` 자동 포커스 및 `↑`/`↓` + `Enter` 키보드 리스트 선택·열기 추가.
4. **최근 파일 기록 동기화 & 뷰어 툴팁 마감 (`WorkspaceSearchModal.tsx`, `SymbolHoverCard.tsx`, `MarkdownViewerModal.tsx`, `CodeViewerHeader.tsx`)**:
   - `Ctrl+Shift+F` 검색 결과 열기 시에도 `recordRecentFile()` 호출하여 최근 파일 목록 최상단에 자동 반영.
   - `SymbolHoverCard`에 `data-code-viewer-suboverlay="true"` 추가 및 `inlineMode` 닫기 버튼 툴팁 `"파일 목록으로 돌아가기 (Esc)"` 보강.
5. **성능 최적화 반영 (`DocTerminalLeftPane.tsx`, `docSplitWorkspace.ts`)**:
   - `MarkdownViewerModal`/`CodeViewerModal` 정적 `import` → `React.lazy` + `Suspense` 전환으로 워크스페이스 홈 진입 시 ~206KB 뷰어 청크 즉시 로드/메모리 점유 제거.
   - `DocTerminalLeftPane` 구독을 불리언 2개(`markdownViewerTarget !== null`, `codeViewerTarget !== null`)로 축소하고, 홈 피커를 `DocWorkspaceHomePicker`로 분리해 문서 열람 중 완전 언마운트(구독 0 · 리스너 0 · 상태 메모리 즉시 해제).
   - `window.keydown` 리스너를 ref 기반 1회 등록(`[]` deps)으로 고정하고, `DocPickerRow = React.memo`로 분리해 `↑↓`/호버 시 리스너 재등록 및 불필요한 전체 행 리렌더 제거.
   - `toggleDocTerminalSplitMode()` 종료 시 non-null 타겟만 초기화하여 불필요한 Zustand `set()` 브로드캐스트 방지.
