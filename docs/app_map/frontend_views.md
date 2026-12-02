# Frontend Views & Terminal Drawer Map

> [← 전체 지도 (`APP_MAP.md`)](../../APP_MAP.md) · 관련 맵: [Frontend Core](frontend_core.md) · [Frontend Zen Mode](frontend_zen.md) · [Frontend Modals & Viewers](frontend_modals_viewers.md)

Radar 보드(`Ctrl+1`), Attention Queue 인박스(`Ctrl+2`), 우측 하이브리드 XTerm 터미널 드로어 컴포넌트를 정의합니다.

---

## 1. Radar Board (`src/components/board/`)

| 파일 | 역할 | 주요 인터페이스 / Export |
| :--- | :--- | :--- |
| `src/components/board/RadarBoardView.tsx` | 풀스크린 레이더 뷰 (`Ctrl+1`): 세로 컬럼(Kanban, 기본·`ResizeObserver` 미부착) ↔ 가로 스택(Rows·열 수 변화 시에만 갱신) 토글 + Columns 너비 슬라이더(`210~560px`, 디바운스 영속화), 우측 터미널 오픈 시 단일 포커스 프로젝트 + 가속 폭 확장 + 좌우 `<` / `>` 프로젝트 순환 화살표 & `useLayoutEffect`/`onAnimationEnd` 기반 방향성 카드 덱 스태거 슬라이드(`jjdr-focus-slide-next`/`prev`) & `[← All]` 복귀, 자동 가로 패닝(`inline: "nearest"`), 휠 가로 스크롤, 상단 Needs Attention 리본 & 필터 배너 | `RadarBoardView` |
| `src/components/board/ProjectTray.tsx` | 단일 프로젝트 트레이: `columns` 모드(Overview 고정 폭 / Focus Mode `100%` 가속 확장·2줄 Sticky 헤더·슬림 접힘 바·독립 세로 스크롤) 및 `rows` 모드 지원, `Ctrl+방향키` 포커스 연동 `ROOT` 헤더 컴팩트 칩(`data-jjdr-card` + `unreorderable`), 마우스 1:1 자리 교환(`usePointerReorder` swap) | `ProjectTray` |
| `src/components/board/ExternalShellTray.tsx` | 외부 `hc` / 독립 PowerShell 세션 트레이 (`ExternalShellCard` Atomic Boolean Selector 분리, `columns` / `rows` 및 Focus Mode `100%` 가속 확장 지원) | `ExternalShellTray` |
| `src/components/board/RadarTile.tsx` | 초슬림 2줄 상태 타일: Atomic Boolean Selector 단일 포커스/그랩 링 및 PR/브랜치 버킷 단위 `authoredReviewsByPr`/`authoredReviewsByBranch` 구독, `permission` 전용 `Approve` 버튼, `ROOT` 배지, 커스텀 이름/메모, 작성자 PR 하단 `<AuthorReviewStatusBar compact />` 및 호버 `[Request Review]` 버튼, 클릭 자동 가로 패닝, 호버 액션 및 우클릭 컨텍스트 메뉴 | `RadarTile` |
| `src/components/board/WorktreeContextMenu.tsx` | Worktree 카드 우클릭 및 `Alt+Enter` 키보드 풀 제어 컨텍스트 메뉴 (`↑↓/j/k/Home/End/Enter/Esc` 지원, 터미널/AI 시작, 새 세션 추가, PowerShell 열기, 카드 편집, Diff, 탐색기 폴더 열기, 경로 복사, 삭제/세션 종료) | `WorktreeContextMenu` |

---

## 2. Attention Queue (`src/components/attention/`)

| 파일 | 역할 | 주요 인터페이스 / Export |
| :--- | :--- | :--- |
| `src/components/attention/SessionCard.tsx` | Queue 뷰 전용 Worktree 단위 상태 카드 (내부 Atomic Boolean Selector로 선택/Attach 변경 시 영향받는 2장만 리렌더, `ROOT` 배지, 커스텀 이름, 다중 탭 `+N` 배지, `permission` 전용 '승인' 버튼, 다중 세션 안전 Teardown) | `SessionCard` |
| `src/components/attention/AttentionBoard.tsx` | 4-Tier 우선순위 할 일 인박스 (`Ctrl+2`, Worktree 카드 단위 중복 제거, 선택/Attach 구독 분리) | `AttentionBoard` |

---

## 3. Hybrid Terminal Drawer (`src/components/terminal/`)

| 파일 | 역할 | 주요 인터페이스 / Export |
| :--- | :--- | :--- |
| `src/components/terminal/TerminalSessionTabs.tsx` | 현재 Worktree 다중 세션(AI + Shell) 탭 바 + 원클릭 `+ Shell` / `+ AI` / 개별 종료(`×`) UI | `TerminalSessionTabs` |
| `src/components/terminal/TerminalDrawerHeader.tsx` | 우측 터미널 드로어 헤더(상태·프로젝트/브랜치·Diff·Stop·Popout·Close) + 프롬프트 프리셋 바 | `TerminalDrawerHeader` |
| `src/components/terminal/TerminalEmptyState.tsx` | 빈 Worktree 카드 포커스 시 0ms로 표시되는 경량 대기 화면 (원클릭 기본 AI / PowerShell / 세션 선택) | `TerminalEmptyState` |
| `src/components/terminal/AttachedTerminalDrawer.tsx` | `React.lazy` 우측 터미널 드로어: 좌측 드래그 리사이즈 핸들(더블클릭 기본 폭 복원), Radar Columns Focus Mode 자동 `flex-1` 확장 및 트랜지션 후 `fitNow()` 보정, 단일 XTerm/WebGL 인스턴스 재사용(`useXtermSession`), 빈 상태 패널 통합 | `AttachedTerminalDrawer` |
