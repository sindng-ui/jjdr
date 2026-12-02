# Frontend Views & Terminal Drawer Map

> [← 전체 지도 (`APP_MAP.md`)](../../APP_MAP.md) · 관련 맵: [Frontend Core](frontend_core.md) · [Frontend Zen Mode](frontend_zen.md) · [Frontend Modals & Viewers](frontend_modals_viewers.md)

Radar v2 보드(`Ctrl+1`), Attention Queue 인박스(`Ctrl+2`), 우측 하이브리드·탭별 AI+Shell 상하 분할 XTerm 터미널 드로어 컴포넌트를 정의합니다.

---

## 1. Radar v2 Board (`src/components/board/`)

| 파일 | 역할 | 주요 인터페이스 / Export |
| :--- | :--- | :--- |
| `src/components/board/RadarProjectDock.tsx` | Radar v2 상단 1줄 프로젝트 펄스 독: `전체`/`Alt+0..9` 필터, 프로젝트별 미니 상태 펄스 점, 드래그 프로젝트 순서 변경(`reorderProjects`), `Active 집중`(Quiet Standby) 토글, `+ 프로젝트` 버튼 | `RadarProjectDock` |
| `src/components/board/RadarBoardView.tsx` | Radar v2 2-Pane 오케스트레이터(`Ctrl+1`): 고정·드래그 리사이즈 가능한 좌측 통합 네비게이터(`radarNavWidthPx`, 단일 세로 스크롤, 프로젝트 헤더 더블클릭 Solo 포커스) + 터미널 닫힘 시 우측 0ms `<RadarGlanceStage />` 호스팅(터미널 오픈 시 동일 경계선으로 무-덜컹거림 전환) | `RadarBoardView` |
| `src/components/board/RadarProjectNest.tsx` | 프로젝트-Worktree 통합 둥지 컨테이너: 프로젝트 고유 컬러 3px 세로 연결 레일(Color Spine), 15px 굵은 프로젝트 헤더·상태 펄스 요약·호버 수정/삭제·`ROOT` 칩·`+ Worktree`, Quiet Standby 자동 접힘, 마우스 1:1 자리 교환(`usePointerReorder` swap) | `RadarProjectNest` |
| `src/components/board/RadarWorktreeRow.tsx` | 고시인성 초슬림 Worktree 행: Atomic Boolean Selector 단일 포커스/그랩 링, 14.5px 굵은 작업명 + 10px 상태 점, `Needs You`/`Ready` 전용 2줄 요약(Running/Standby 1줄 유지), `permission` 전용 원클릭 `승인` 버튼, 미니멀 `⋯` 메뉴/우클릭 컨텍스트 메뉴 | `RadarWorktreeRow` |
| `src/components/board/RadarGlanceStage.tsx` | 우측 0ms 경량 글랜스 브리핑 스테이지(`xterm.js` 0개): 큰 작업명·상태 배지, 원클릭 `터미널 열기` / `AI + Shell 분할 열기` / `AI + Shell 함께 시작` / `승인` / `Diff` / `폴더`, 최근 출력 8줄 프리뷰, 머지 완료 Worktree 정리 배너, 조건부 메모/Overlap/PR 리뷰/열린 세션 표시 | `RadarGlanceStage` |
| `src/components/board/RadarFleetGlance.tsx` | `RadarGlanceStage` 분리 보조 뷰: 독립 Shell 글랜스(`RadarExternalGlance`) 및 미선택 시 전체 함대 상태·머지 완료 정리 브리핑(`RadarFleetOverview`) | `RadarExternalGlance`, `RadarFleetOverview`, `MergedWorktreeCandidate` |
| `src/components/board/ExternalShellTray.tsx` | 외부 `hc` / 독립 PowerShell 세션 통합 둥지 (`ExternalShellRow` Atomic Boolean Selector 분리) | `ExternalShellTray` |
| `src/components/board/WorktreeContextMenu.tsx` | Worktree 카드 우클릭 및 `Alt+Enter` 키보드 풀 제어 컨텍스트 메뉴 (`↑↓/j/k/Home/End/Enter/Esc` 지원, 터미널/AI 시작, 새 세션 추가, PowerShell 열기, 카드 편집, Diff, 탐색기 폴더 열기, 경로 복사, 삭제/세션 종료) | `WorktreeContextMenu` |

---

## 2. Attention Queue (`src/components/attention/`)

| 파일 | 역할 | 주요 인터페이스 / Export |
| :--- | :--- | :--- |
| `src/components/attention/SessionCard.tsx` | Queue 뷰 전용 Worktree 단위 상태 카드 (내부 Atomic Boolean Selector로 선택/Attach 변경 시 영향받는 2장만 리렌더, `ROOT` 배지, 커스텀 이름, 다중 탭 `+N` 배지, `permission` 전용 '승인' 버튼, 다중 세션 안전 Teardown) | `SessionCard` |
| `src/components/attention/AttentionBoard.tsx` | 4-Tier 우선순위 할 일 인박스 (`Ctrl+2`, Worktree 카드 단위 중복 제거, 선택/Attach 구독 분리) | `AttentionBoard` |

---

## 3. Hybrid & Split Terminal Drawer (`src/components/terminal/`)

| 파일 | 역할 | 주요 인터페이스 / Export |
| :--- | :--- | :--- |
| `src/components/terminal/TerminalSessionTabs.tsx` | 워크스페이스 탭 바(`WorkspaceTabSlot`: 페어 탭 `AI ⬒ sh` 통합 칩) + `Shell 분할` 토글(`Ctrl+Shift+S`) + 탐색기 폴더 열기 / 원클릭 `+ Shell` / `+ AI 탭` / 개별 종료(`×`) UI | `TerminalSessionTabs` |
| `src/components/terminal/TerminalDrawerHeader.tsx` | 우측 터미널 드로어 헤더(14px 굵은 프로젝트/작업명, 기술 주소 툴팁 이동, Diff, 포커스 슬롯 기준 Stop, Popout, Radar `← Glance` 복귀) | `TerminalDrawerHeader` |
| `src/components/terminal/TerminalEmptyState.tsx` | 빈 Worktree 카드 포커스 시 0ms로 표시되는 경량 대기 화면 (원클릭 기본 AI / PowerShell / 세션 선택) | `TerminalEmptyState` |
| `src/components/terminal/SplitShellPane.tsx` | 활성 탭의 상하 분할이 열렸을 때만 마운트되는 하단 짝궁 PowerShell XTerm 호스트 (`keepExisting: true`, `Alt+↑/↓` 포커스 인디케이터, 중단/접기/종료 미니 헤더) | `SplitShellPane` |
| `src/components/terminal/AttachedTerminalDrawer.tsx` | `React.lazy` 우측 터미널 드로어: Radar 좌측 통합 트리 공유 리사이즈(`radarNavWidthPx`) 및 Queue/Zen 드로어 폭 리사이즈, 탭별 상하 분할(상단 Primary XTerm + 수평 드래그 리사이즈 바 + `<SplitShellPane />`), 단일 Primary WebGL 재사용(`useXtermSession`), 빈 상태 패널 통합 | `AttachedTerminalDrawer` |
