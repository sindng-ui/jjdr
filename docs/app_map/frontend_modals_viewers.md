# Frontend Modals, Viewers & Settings Map

> [← 전체 지도 (`APP_MAP.md`)](../../APP_MAP.md) · 관련 맵: [Backend Symbols](backend_symbols.md) · [Backend Gemini](backend_gemini.md) · [Frontend Team](frontend_team.md) · [Frontend Core](frontend_core.md)

커맨드 팔레트, 파일/워크스페이스 검색, 프로젝트·Worktree·세션·Diff·업데이트 모달, 내장 Markdown/Code 뷰어 및 일반/외관/브릿지 설정 모달을 정의합니다.

---

## 1. Command, Search, Project, Worktree & Update Modals

| 파일 | 역할 | 주요 인터페이스 / Export |
| :--- | :--- | :--- |
| `src/components/modals/CommandPalette.tsx` | `Ctrl+K` 통합 커맨드 팔레트 (`Workspace Text / Regex Search` 진입 포함) | `CommandPalette` |
| `src/components/modals/QuickFileModal.tsx` | `Ctrl+P`/`Ctrl+T` 옴니 빠른 파일·워크스페이스 심볼 검색 모달 (`#심볼`, `file:line:col`, `:line`, MRU/Dirty 빈 상태, 헤더 `?` 가이드) | `QuickFileModal` |
| `src/components/modals/quickOpen/QuickOpenSymbolList.tsx` | `QuickFileModal` `#심볼` 모드 종류 필터(`전체`/`타입`/`함수`/`멤버`) 및 퍼지 심볼 목록 컴포넌트 (`React.memo`) | `QuickOpenSymbolList` |
| `src/components/modals/quickOpen/QuickOpenFileList.tsx` | `QuickFileModal` 파일 검색 결과 목록 렌더러 (`React.memo`, 키보드 전용 스크롤) | `QuickOpenFileList` |
| `src/components/modals/quickOpen/QuickOpenEmptyState.tsx` | `QuickFileModal` 빈 입력 시 현재 워크트리 Dirty 파일 + MRU 최근 파일 섹션 (`React.memo`) | `QuickOpenEmptyState` |
| `src/components/modals/ShortcutGuideModal.tsx` | `React.lazy` Zero-Blur `z-[65]` 단축키 & 코드 탐색 요약 가이드 모달 (`Ctrl+/` · `?`, 실시간 검색, 4탭, 원클릭 바로 실행) | `ShortcutGuideModal` |
| `src/components/modals/workspaceSearch/WorkspaceSearchFilterBar.tsx` | `WorkspaceSearchModal` Include/Exclude Glob·`Git Diff만`·`코드만` 필터 및 최근 검색어 히스토리 바 (`React.memo`) | `WorkspaceSearchFilterBar` |
| `src/components/modals/workspaceSearch/WorkspaceSearchPreviewPane.tsx` | `WorkspaceSearchModal` / `SymbolPeekDrawer` 공용 우측 ±8줄 구문 강조 컨텍스트 프리뷰 패널(16건 LRU, `React.memo`) | `WorkspaceSearchPreviewPane` |
| `src/utils/workspaceSearch.ts` | `WorkspaceSearchModal` 공용 경로 결합 및 안전 매치 세그먼트 하이라이트 분할 유틸 (+ `workspaceSearch.test.ts`) | `joinFsPath`, `splitHighlightSegments`, `WorkspaceHighlightSegment`, `WorkspaceSearchHighlightOptions` |
| `src/components/modals/workspaceSearch/WorkspaceSearchRow.tsx` | `WorkspaceSearchModal` 분리 가상 스크롤 결과 행 컴포넌트 (매치 키워드 하이라이트, CodeViewer/VS Code/기본 앱 점프, `React.memo`, Zero-Blur) | `WorkspaceSearchRow` |
| `src/components/modals/workspaceSearch/WorkspaceSearchResultsList.tsx` | `WorkspaceSearchModal` 분리 가상 스크롤(`@tanstack/react-virtual`) 결과 리스트 컨테이너 (`React.memo`, 키보드 전용 스크롤) | `WorkspaceSearchResultsList` |
| `src/components/modals/WorkspaceSearchModal.tsx` | `Ctrl+Shift+F` 최상위 워크스페이스 전체 단어/정규식(`.*`/`Aa`/`ab`) 고속 검색 모달 (`h-[min(76vh,680px)]` 확정 뷰포트 높이, `Ctrl+P`와 동일 레벨 스코프 드랍다운, 원시 `activeRootPath` 의존성 격리, `@tanstack/react-virtual` 결과 가상 스크롤, `workspace_search.rs` 연동, 결과 클릭 시 `recordRecentFile` 기록 및 `CodeViewerModal` 해당 줄 즉시 점프 / `Shift+Enter` 기본 앱 / `VS Code -g path:line`, Zero-Blur) | `WorkspaceSearchModal` |
| `src/components/modals/ProjectDefaultsSection.tsx` | 프로젝트 모달 기본 AI CLI·그룹 선택 섹션 | `ProjectDefaultsSection` |
| `src/components/modals/ProjectWorktreeRootField.tsx` | 프로젝트 모달 고급 섹션 내 Worktree 생성 위치 3-Way(`전역 따름`/`원본 레포 옆 유지`/`전용 경로 지정`) 선택기, 원본 레포 HDD/SSD/Dev Drive 뱃지 및 커스텀 경로 실시간 검증 (`React.memo`, Zero-Blur) | `ProjectWorktreeRootField` |
| `src/components/modals/ProjectAdvancedSection.tsx` | 프로젝트 모달 고급 옵션(**프로젝트별 Worktree 생성 위치 예외**, 부트스트랩 파일 복사·Setup/Verify 커맨드·Flow 빌드 정책·필독 문서·Plan/Self-Review/**Code Review 지적사항 수정 스킬** 및 **Flow 파이프라인 & 스킬 체인 설정** 진입 카드) 섹션 | `ProjectAdvancedSection` |
| `src/components/modals/ProjectModal.tsx` | Git 프로젝트 등록/수정 모달 (폴더 자동 분석 + **Git 브랜치 드랍다운 선택** + 기본 AI + 그룹 + **프로젝트별 Worktree 루트 Override** + `flow_stage_skills.code_review` 양방향 동기화 + `FlowPipelineConfigModal` 연계 및 미편집 설정 보존) | `ProjectModal` |
| `src/components/modals/CreateWorktreeModal.tsx` | 현재 브랜치 자동 베이스 Worktree 생성 + 객관식 AI CLI 기동 모달 (0ms 즉시 모달 닫기·백그라운드 비동기 생성/부트스트랩/실행, **하단 최종 생성 경로·드라이브 뱃지·여유 공간 1줄 미리보기 및 `<3 GiB` 확인 가드**, Zen 일 시키기 고용 흐름 연계) | `CreateWorktreeModal` |
| `src/components/modals/EditWorktreeModal.tsx` | Worktree 카드 편집 모달 (표시 이름/별칭, 작업 태그 & 수동 PR 번호/`#PR` 뱃지 숨김 토글, 간단 메모, 일반 Worktree 로컬 Git 브랜치 개명 `git branch -m`, 분리 HEAD 전용 2모드 브랜치 복구 `새 브랜치 생성(checkout -b)` / `기존 브랜치 전환(checkout)` 및 리베이스 중 개명 보호) | `EditWorktreeModal` |
| `src/components/modals/LaunchSessionModal.tsx` | **새 세션 추가 모달**: **AI CLI** 그룹과 **터미널(PowerShell / cmd)** 그룹을 명확히 구분하여 실행 (0ms 즉시 모달 닫기·백그라운드 비동기 실행 및 타 카드 작업 비방해 자동 연결) | `LaunchSessionModal` |
| `src/components/modals/StandaloneShellFavoriteModal.tsx` | 독립 Shell 즐겨찾기 경로 등록·수정·삭제 및 선택 실행 모달(미등록 시 즉시 등록 화면, 1개 이상 시 숫자 `1~9`/`↑↓`+`Enter` 즉시 실행, `React.memo`, Zero-Blur) | `StandaloneShellFavoriteModal` |
| `src/components/modals/TeardownModal.tsx` | 0ms 즉시 모달 닫기·낙관적 카드 제거·백그라운드 비동기 Worktree 정리 요청 모달 (분리 HEAD 시 안전한 폴더명/라벨 표기 및 로컬 브랜치 삭제 체크박스 자동 숨김, 완료/실패 토스트는 `jjdr:worktree-teardown-result` 이벤트로 수신) | `TeardownModal` |
| `src/components/modals/BatchTeardownModal.tsx` | Radar 다중 정리 모드 일괄 Worktree 삭제 모달 (Dirty 경고/제외, 브랜치 정리 모드, 자동 리뷰 job 취소, `teardownWorktreesBatch` 호출) | `BatchTeardownModal` |
| `src/components/modals/DiffPreviewModal.tsx` | `React.lazy` 가상 스크롤(`@tanstack/react-virtual`) Git Diff 뷰어 모달 (`cancelled` 가드 및 닫힘 시 상태 해제) | `DiffPreviewModal` |
| `src/components/modals/UpdateModal.tsx` | `React.lazy` 최상위(`z-[80]`) 업데이트/베타/정식 복귀 팝업: 배경 클릭·`Esc` 오닫힘 차단(`updateModalBusy` 잠금), Stable/`BETA`/`STABLE` 롤백 배지·안내, What's New GFM 렌더링(`a[href]` 탐색 차단), 진행률 바, 업데이트/Skip(롤백 시 숨김)/나중에·GitHub 폴백 | `UpdateModal` |

---

## 2. Markdown Viewer (`markdownViewer/` & Utils/CSS)

| 파일 | 역할 | 주요 인터페이스 / Export |
| :--- | :--- | :--- |
| `src/utils/markdownCompileCore.ts` | Worker-safe 순수 `marked` + 코드 구문 강조 + Alert/Mermaid/TOC/로컬 이미지 마킹 컴파일러(DOM 의존 0, 메인 스레드·Web Worker 공용) | `compileMarkdownRaw`, `isDangerousMarkdownScheme`, `isRemoteOrDataImage`, `MarkdownHeading`, `RawMarkdownCompileResult` |
| `src/workers/markdownWorker.ts` | 대용량(`>=32KB`) Markdown 전용 Web Worker 호스트(`compileMarkdownRaw` 오프로드) | `MarkdownWorkerRequest`, `MarkdownWorkerResponse` |
| `src/utils/markdownWorkerClient.ts` | `<32KB` 동기 / `>=32KB` 지연 Web Worker(60초 유휴 자동 종료 + `AbortSignal` 취소) 하이브리드 Markdown 렌더 클라이언트 (+ `markdownWorkerClient.test.ts`) | `MARKDOWN_WORKER_THRESHOLD_BYTES`, `renderMarkdownDocumentAsync`, `terminateMarkdownWorker` |
| `src/utils/markdownRenderer.ts` | `markdownCompileCore` + `DOMPurify` 기반 상용급 GFM 렌더러 및 Worker 출력 메인 스레드 Sanitizer(`finalizeRenderedMarkdown`) | `renderMarkdownDocument`, `finalizeRenderedMarkdown`, `renderMarkdownToHtml`, `isMarkdownFile`, `escapeHtml`, `MarkdownHeading`, `MarkdownRenderResult` |
| `src/utils/dirtyFilesCache.ts` | `QuickFileModal`·`DocTerminalLeftPane` 공용 Worktree Dirty 파일 목록 12초 TTL 인메모리 캐시(중복 `git status` IPC 차단) | `getCachedDirtyWorktreeFiles`, `invalidateDirtyWorktreeFiles` |
| `src/utils/markdownFind.ts` | DOM `TreeWalker` 기반 Markdown 문서 내 `Ctrl+F` 텍스트 검색·`<mark>` 하이라이트·활성 매치 중앙 스크롤 엔진 (+ `markdownFind.test.ts`) | `findMatchRangesInText`, `applyFindHighlights`, `clearFindHighlights`, `setActiveFindMark` |
| `src/utils/markdownLinkResolver.ts` | Markdown 뷰어 `<a href>` 분류·안전 경로 해석기(+ `markdownLinkResolver.test.ts`): 위험/미지원 스킴 차단, `#anchor`/외부 URL/상대·루트상대·`file://` 로컬 경로(`currentDir`→`rootPath` 후보)·`#L줄번호` 파싱 및 최대 40건 Back/Forward 히스토리 | `MAX_MD_NAV_HISTORY`, `MarkdownLinkAction`, `MarkdownNavEntry`, `isMarkdownPath`, `parseLineFragment`, `getParentDir`, `resolveRelativeFsPath`, `computeRelativeDisplayPath`, `classifyMarkdownHref`, `pushMarkdownNavHistory` |
| `src/hooks/useMarkdownViewerNav.ts` | `MarkdownViewerModal` 분리 링크 탐색·히스토리 훅: `readTextFile` 후보 프로빙, `.md` 뷰어 내 전환(`#heading` 및 스크롤 복원)·비마크다운 코드 파일 `CodeViewerModal` 전환(`initialLine`), 최근 파일 기록, 40건 Back/Forward 스택 | `useMarkdownViewerNav` |
| `src/styles/githubMarkdown.css` | 4종 테마 CSS 토큰 연동 GitHub 스타일 Markdown 뷰어 전용 스타일시트 | `.jjdr-md-body` |
| `src/components/modals/MarkdownViewerModal.tsx` | `React.lazy` 넓은 폭·좌우 드래그 리사이즈(`localStorage` 저장)·모달 헤더 **`[우측 터미널]`(`Alt+W` 좌문서\|우터미널 전환, `review_only` 숨김)**·`inlineMode`(`Alt+W` 좌문서 도킹, XTerm 포커스 중 단축키 격리)·**모든 `a[href]` WebView2 탐색 차단 + 내부 `.md` 링크 전환(`←/→` 버튼·`Alt+←/→` 히스토리) 및 코드 파일 `CodeViewerModal` 연동**·`Ctrl+F` 검색·TOC 사이드바·Mermaid·로컬 이미지 40건 캐시 | `MarkdownViewerModal` |
| `src/components/modals/DocTerminalLeftPane.tsx` | `React.lazy` `Alt+W` 일반 좌문서\|우터미널 & `Alt+Shift+W` Flow 스플릿 좌측 패널 호스트 (엄격한 `activeFlowWorkspace && !browseAllFiles` 분기로 `Alt+W` 일반 좌문서 보장, Flow 워크트리에서는 상단 `[Flow 문서·결재로 전환 (Alt+Shift+W)]` 버튼 제공, 문서 미선택 시에만 `DocWorkspaceHomePicker`/`DocPickerRow` 마운트·ref 고정 `keydown`·`↑↓`/`Enter` 탐색·자동 포커스·`Esc` 복귀/해제) | `DocTerminalLeftPane` |
| `src/components/modals/markdownViewer/MermaidBlock.tsx` | 동적 코드 스플리팅(`import("mermaid")`)·4테마 동기화·SVG 캐시·확대/축소/리셋/소스 토글/복사/전체화면 드래그·휠 인스펙터·오류 폴백 지원 Mermaid 다이어그램 렌더러 (`React.memo`, Zero-Blur) | `MermaidBlock` |
| `src/components/modals/markdownViewer/MarkdownFindBar.tsx` | `MarkdownViewerModal` 전용 `Ctrl+F` 인라인 검색 바 (`Aa` 대소문자 토글, 매치 카운트, `Enter`/`Shift+Enter` 점프, `Esc` 닫기, `React.memo`) | `MarkdownFindBar` |
| `src/components/modals/markdownViewer/MarkdownTocPanel.tsx` | `MarkdownViewerModal` 접이식 목차(H1~H6) 클릭 점프 사이드바 (`React.memo`) | `MarkdownTocPanel` |

---

## 3. Code Viewer & Symbol Jump (`codeViewer/` & Utils/Hooks/CSS)

| 파일 | 역할 | 주요 인터페이스 / Export |
| :--- | :--- | :--- |
| `src/utils/codeHighlighter.ts` | 0-dependency 초경량 단일 패스 행 단위 코드 구문 강조기 (O(1) 키 룩어헤드, 4000자 초과 줄 안전 폴백, C/C++, C#, Rust, TS/JS, Python, Go, Java/Kotlin, JSON, TOML, YAML, CSS/HTML, Shell, SQL, Diff 지원, XSS 방어) | `detectCodeLanguage`, `getLanguageLabel`, `highlightCodeLine`, `CodeLanguage` |
| `src/utils/symbolClickTarget.ts` | 코드뷰어 클릭 지점 문자 컬럼 계산(`caretRangeFromPoint`) 및 식별자·앞쪽 한정자(`Foo::Bar`/`Foo.Bar`/`ptr->Bar`)·`#include "..."` 추출 순수 유틸 (+ `symbolClickTarget.test.ts`) | `SymbolClickTarget`, `extractSymbolClickTarget`, `resolveClickColumnInLineElement` |
| `src/hooks/useCodeNavigationHistory.ts` | 코드뷰어 파일/줄 점프 히스토리 스택(`Alt+←`/`Alt+→`, 마우스 4/5버튼, 최대 60건) 상태 머신 및 훅 (+ `useCodeNavigationHistory.test.ts`) | `CodeNavLocation`, `CodeNavHistoryState`, `createCodeNavHistoryState`, `pushNavLocation`, `stepNavBack`, `stepNavForward`, `useCodeNavigationHistory` |
| `src/styles/codeViewer.css` | 4종 테마(다크/라이트) 연동 내장 코드뷰어 구문 강조·검색 매치 스타일시트 | `.jjdr-code-viewer`, `.jjdr-code-row` |
| `src/components/modals/CodeViewerModal.tsx` | `React.lazy` 내장 코드뷰어 모달: 가상 스크롤, C# 포함 구문 강조, `Ctrl+Click`/`F12` 심볼 정의 점프 & `#include` 파일 점프, `Ctrl+Shift+O` 파일 내 심볼 아웃라인, `Alt+←/→` 점프 히스토리, `VS Code -g 줄번호` 연동, `useDeferredValue` 비차단 `Ctrl+F` 파일 내 검색 | `CodeViewerModal` |
| `src/components/modals/codeViewer/CodeViewerHeader.tsx` | `CodeViewerModal` 분리 헤더 (히스토리 뒤로/앞으로, 파일 메타, `SymbolIndexBadge`, 모달 모드 **`[우측 터미널]`(`Alt+W` 전환, `review_only` 숨김)** / 인라인 `[Alt+W]` 나가기, Outline/Find/Wrap/Refresh/Copy/DefaultApp/VS Code 버튼) | `CodeViewerHeader` |
| `src/components/modals/codeViewer/CodeViewerBody.tsx` | `CodeViewerModal` 분리 가상 스크롤(`useVirtualizer` 내부 캡슐화 + `forwardRef` 핸들)·진정한 LRU 구문 강조 캐시 본문 렌더러 (도착 줄 플래시 하이라이트, 줄번호 참조 복사, `Ctrl+Click`/`Ctrl+Hover` 핸들러) | `CodeViewerBody`, `CodeViewerBodyHandle` |
| `src/components/modals/codeViewer/CodeViewerOverlays.tsx` | `CodeViewerModal` 분리 팝오버/드로어/호버 오버레이 번들 (`SymbolPickerPopover`/`CodeOutlinePopover`/`SymbolPeekDrawer`/`SymbolHoverCard`, `React.memo`) | `CodeViewerOverlays` |
| `src/components/modals/codeViewer/SymbolIndexBadge.tsx` | 코드뷰어·`Ctrl+P` 공용 백그라운드 심볼 인덱싱 진행률/준비 상태 컴팩트 배지 (`React.memo`, OFF 시 미렌더링) | `SymbolIndexBadge` |
| `src/components/modals/codeViewer/SymbolPickerPopover.tsx` | 다중 정의 후보 키보드 선택 Zero-Blur 팝오버 (`↑/↓/Enter/Esc`, 심볼 종류·`def`/`decl`/`partial` 배지, 1줄 코드 미리보기) | `SymbolPickerPopover` |
| `src/components/modals/codeViewer/CodeOutlinePopover.tsx` | `Ctrl+Shift+O` 현재 파일 내 심볼 검색·점프 Zero-Blur 팝오버 (인덱스 OFF여도 즉석 파싱 동작) | `CodeOutlinePopover` |
| `src/components/modals/codeViewer/CodeTabBar.tsx` | `CodeViewerModal` 멀티 탭 스트립(최대 12탭 LRU, `Ctrl+W`/가운데 클릭 닫기) 및 C/C++ `.h↔.cpp` 전환(`Alt+O`) 버튼 | `CodeTabBar` |
| `src/components/modals/codeViewer/CodeBreadcrumbs.tsx` | 현재 활성 줄 소속 `Namespace › Class › Method` 고정 경로 및 클릭 점프 바 | `CodeBreadcrumbs` |
| `src/components/modals/codeViewer/CodeOutlineSidebar.tsx` | 접이식 235px 도킹형 파일 아웃라인 사이드바(필터 + 현재 줄 하이라이트) | `CodeOutlineSidebar` |
| `src/components/modals/codeViewer/CodeFindBar.tsx` | 파일 내 `Ctrl+F` 고도화 바(`Aa`/`ab`/`.*` 토글, 정규식 오류 표시) | `CodeFindBar` |
| `src/components/modals/codeViewer/CodeGotoLineBar.tsx` | `Ctrl+G` 인라인 `:줄번호` 즉시 이동 바 | `CodeGotoLineBar` |
| `src/components/modals/codeViewer/SendToAiContextButton.tsx` | 선택 코드 또는 현재 심볼 스니펫을 연결된 AI 터미널(또는 클립보드)에 1클릭 전송 | `SendToAiContextButton` |
| `src/components/modals/codeViewer/SymbolHoverCard.tsx` | `Ctrl+Hover` 시그니처 + 직전 Doc 주석 Zero-Blur 툴팁 프리뷰 카드 | `SymbolHoverCard` |
| `src/components/modals/codeViewer/SymbolPeekDrawer.tsx` | `Shift+F12` 참조·Call Hierarchy(`Incoming`/`Outgoing`)·`Ctrl+F12` 구현체 통합 하단 Peek 드로어 | `SymbolPeekDrawer`, `PeekDrawerTab` |
| `src/hooks/useCodeViewerTabs.ts` | CodeViewer 멀티 탭(최대 12탭 LRU) 및 원본 텍스트 캐시(최대 6파일/3MB) 훅 (+ `useCodeViewerTabs.test.ts`) | `useCodeViewerTabs`, `upsertCodeTab`, `closeCodeTab`, `MAX_CODE_TABS` |
| `src/hooks/useCodeViewerShortcuts.ts` | CodeViewer 전용 단축키(`Ctrl+F`/`G`/`W`, `Ctrl+Shift+O`, `Alt+D`/`O`/`←`/`→`, `F12`/`Shift+F12`/`Ctrl+F12`, `Esc`) 분리 훅 | `useCodeViewerShortcuts` |
| `src/hooks/useCodeViewerAnalysis.ts` | CodeViewer 온디맨드 Peek(참조/호출계층/구현체, 세대 가드) 및 `Ctrl+Hover` 상태·디바운스 분리 훅 | `useCodeViewerAnalysis` |
| `src/hooks/useCodeViewerFind.ts` | CodeViewer 파일 내 `Ctrl+F` 검색 상태·`useDeferredValue` 매치 계산·`Enter`/`Shift+Enter` 네비게이션 분리 훅 | `useCodeViewerFind` |
| `src/utils/quickOpenMode.ts` | `Ctrl+P`/`Ctrl+T` 옴니 프리픽스(`#`/`@`/`:`/`file:line:col`) 파서 및 MRU 최근 파일(최대 24건) (+ `quickOpenMode.test.ts`) | `parseQuickOpenQuery`, `readRecentFiles`, `recordRecentFile`, `MAX_RECENT_FILES` |
| `src/utils/lastSearchResults.ts` | 직전 `Ctrl+Shift+F` 검색 결과 스냅샷(최대 400건) 및 `F4`/`Shift+F4` 순회 (+ `lastSearchResults.test.ts`) | `setLastSearchSnapshot`, `getLastSearchSnapshot`, `clearLastSearchSnapshot`, `stepLastSearchResult` |
| `src/utils/shortcutGuideData.ts` | `ShortcutGuideModal` 4탭 단축키·워크플로우 요약 정적 메타데이터 (`Alt+W` 일반 좌문서 vs `Alt+Shift+W` Flow 모드 포함) | `SHORTCUT_GUIDE_TABS`, `SHORTCUT_GUIDE_ITEMS`, `ShortcutGuideItem` |
| `src/utils/codeShortcutHelpers.ts` | 코드 탐색·스플릿·가이드 전역 단축키(`Alt+W`, `Alt+Shift+W`, `Ctrl+T`, `Ctrl+/`, `?`, `F4`/`Shift+F4`) 핸들러 | `handleCodeIntelligenceGlobalShortcut` |
| `src/utils/codeLineHighlights.ts` | 코드뷰어 뷰포트(~40줄) 전용 검색 매치 `<mark>` 및 동일 식별자 하이라이트 (+ `codeLineHighlights.test.ts`) | `buildCodeFindRegex`, `applyViewportHtmlHighlight`, `CodeFindOptions` |
| `src/types/codeIntelligence.ts` | 워크스페이스 심볼·AST 참조·Call Hierarchy·Hover·컨텍스트 프리뷰·Diff 거터·단축키 가이드 타입 | `WorkspaceSymbolMatch`, `SymbolReferenceResult`, `CallHierarchyResult`, `SymbolHoverInfo`, `FileDiffGutterResult` |
| `src/services/tauriSymbolSearchBridge.ts` | 심볼 검색·참조·호출계층·구현체·Hover·Import/컴패니언·Search 2.0·Diff 거터 전용 Tauri IPC 브릿지 | `searchWorkspaceSymbols`, `resolveImportPath`, `resolveCompanionFile`, `searchWorkspaceTextV2`, `readFileContextLines`, `getFileDiffGutter`, `listDirtyWorktreeFiles`, `findSymbolReferences`, `getCallHierarchy`, `findSymbolImplementations`, `getSymbolHoverInfo` |

---

## 4. Settings Modal & Non-Team Tabs (`settings/` & Integration Sections)

> 팀 설정 탭(`Team*.tsx`)은 [Frontend Team Map](frontend_team.md) 참조.

| 파일 | 역할 | 주요 인터페이스 / Export |
| :--- | :--- | :--- |
| `src/components/modals/SettingsModal.tsx` | 넓은 2컬럼(`max-w-[960px]`, Zero-Blur) **3그룹 8-탭** 설정 모달 쉘(`Appearance`/`General & HUD`/`AI & Terminal`/`CLI Bridges`/`Team Reviews`/`Worktree Storage`/`Performance & Index`/`System & Updates`) + 사이드바 검색 앵커 점프/1.4s 하이라이트·원시 키 안정화 미저장 배지·즉시 패치 영속화(`persistImmediatePatch`)·`update_channel` 보존·온디맨드 탭 마운트 | `SettingsModal` |
| `src/components/modals/settings/settingsCatalog.ts` | Settings 3그룹·8탭 메타데이터, 18개 섹션 한/영 검색 인덱스, `Save Settings` 대상 필드 전용 미저장 탭 감지기 (+ `settingsCatalog.test.ts`) | `SETTINGS_CATEGORY_GROUPS`, `SETTINGS_TAB_CATALOG`, `SETTINGS_SEARCH_ITEMS`, `normalizeSettingsTabId`, `getSettingsTabMeta`, `filterSettingsSearchItems`, `computeUnsavedSettingsTabs` |
| `src/components/modals/settings/SettingsSidebar.tsx` | Settings 좌측 실시간 설정 검색 입력창(Esc 검색어 우선 초기화) + 3그룹 8탭 내비게이션 + Team 상태 점 + 미저장 변경 도트 (`React.memo`, Zero-Blur) | `SettingsSidebar` |
| `src/components/modals/settings/AppearanceSettingsTab.tsx` | `<ThemeCarouselPicker />` 7종 테마, Radar 좌측 트리 너비(`280~560px`), ROOT 카드 방식, Merge Overlap Radar 뱃지 토글 (`React.memo`) | `AppearanceSettingsTab` |
| `src/components/modals/settings/ThemeCarouselPicker.tsx` | 7종 테마 1장 와이드 프리뷰 + 좌우 넘김(`◀/▶`/`←/→`) + 하단 `...` 도트 인디케이터 캐러셀 (`React.memo`, Zero-Blur) | `ThemeCarouselPicker` |
| `src/components/modals/settings/GeneralSettingsTab.tsx` | 앱 동작 모드(`AppModeSettingsSection`), 백그라운드 HUD(`BgOverlaySettingsSection`), Stuck 경고 임계값·Calm OS 알림 경량 탭 (`React.memo`) | `GeneralSettingsTab` |
| `src/components/modals/settings/AppModeSettingsSection.tsx` | Settings `General & HUD` 최상단 앱 동작 모드(`Full Mode` vs `Review-Only Mode` 2-카드 라디오 선택기, `#settings-app-mode`, `React.memo`, Zero-Blur) | `AppModeSettingsSection` |
| `src/components/modals/settings/BgOverlaySettingsSection.tsx` | Settings `General & HUD` 내 백그라운드 최우선 카드 HUD(ON/OFF·3위치·표시 시간 5~3600s·미리보기, `#settings-bg-overlay`, `React.memo`) | `BgOverlaySettingsSection` |
| `src/components/modals/settings/PromptPresetsSettingsSection.tsx` | Settings `AI & Terminal` 내 터미널 상단 원클릭 프롬프트 프리셋 추가·편집·삭제 섹션 (`#settings-prompt-presets`, `React.memo`) | `PromptPresetsSettingsSection` |
| `src/components/modals/settings/AiAutomationSettingsTab.tsx` | Settings `AI & Terminal` 탭: 원클릭 프롬프트 프리셋, 자동승인 대상 범위(`auto_review_only`/`all`), Codex YOLO(`bypass`/`workspace_write`), Codex Daybreak 자동 계속 (`React.memo`) | `AiAutomationSettingsTab` |
| `src/components/modals/settings/CliBridgesSettingsTab.tsx` | Settings `CLI Bridges` 탭: Gemini CLI 상태 브릿지 전용 래퍼 (`React.memo`) | `CliBridgesSettingsTab` |
| `src/components/modals/settings/WorktreeStorageSettingsTab.tsx` | Settings `Worktree Storage` 탭: 전역 Worktree 저장 루트 & HDD 최적화 전용 래퍼 (`React.memo`) | `WorktreeStorageSettingsTab` |
| `src/components/modals/settings/WorktreeStorageSettingsSection.tsx` | 전역 Worktree 저장 루트(Dev Drive ReFS/SSD) 검증·O(1) 용량 바, 자동 리뷰 루트 연동, HDD 감지/저부하 Git 직렬화 토글, `.jjdr-trash-*` 정리, Dev Drive 팁 (`#settings-worktree-storage`, `React.memo`) | `WorktreeStorageSettingsSection` |
| `src/components/modals/settings/PerformanceIndexSettingsTab.tsx` | Settings `Performance & Index` 탭: 터미널 메모리·절전(`PerformanceSettingsSection`) + AST 심볼 점프 인덱싱(`SymbolIndexSettingsSection`) (`React.memo`) | `PerformanceIndexSettingsTab` |
| `src/components/modals/settings/PerformanceSettingsSection.tsx` | 터미널 Scrollback(`5,000~50,000`) & Attach History(`2,000~20,000`) 스테퍼, 기본값 복원, BG 절전·Low-Power UI·성능 프로파일러 HUD 토글 (`#settings-performance`, `React.memo`) | `PerformanceSettingsSection` |
| `src/components/modals/settings/SymbolIndexSettingsSection.tsx` | 심볼 점프 인덱싱 ON/OFF(기본 OFF), 실시간 RAM/디스크 캐시 통계 및 원클릭 캐시 비우기 (`#settings-symbol-index`, `React.memo`) | `SymbolIndexSettingsSection` |
| `src/components/modals/settings/SystemUpdatesSettingsTab.tsx` | Settings `System & Updates` 탭: 앱 업데이트(`UpdateSettingsSection`) + 전체 세션 일괄 정리(`SessionMaintenanceSection`) (`React.memo`) | `SystemUpdatesSettingsTab` |
| `src/components/modals/settings/SessionMaintenanceSection.tsx` | Settings `System & Updates` 하단 기본 접힘 전체 AI·Shell 세션 원클릭 일괄 종료 섹션 (2단계 확인, Worktree 유지, `#settings-session-maintenance`, `React.memo`) | `SessionMaintenanceSection` |
| `src/components/modals/GeminiBridgeSettingsSection.tsx` | Gemini CLI 상태 브릿지 섹션 (UDP 포트·활성 세션·12건 상태 전이 타임라인·`Copy Diagnostics`·3-Event 훅/Screen-Only 전환·루프백 테스트, `#settings-gemini-bridge`) | `GeminiBridgeSettingsSection` |
| `src/components/modals/UpdateSettingsSection.tsx` | 앱 업데이트 섹션 (현재 버전·`BETA` 배지, `Stable`/`Beta` 채널, 정식 복귀, 수동 확인, Skip 해제, DEV Mock, `#settings-updates`) | `UpdateSettingsSection` |
