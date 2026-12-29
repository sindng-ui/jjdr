import type { ShortcutGuideTabId } from "../types/codeIntelligence";

export type ShortcutQuickActionId =
  | "open_quick_file"
  | "open_in_vscode"
  | "open_workspace_symbol"
  | "open_workspace_search"
  | "open_command_palette"
  | "open_symbol_settings";

export interface ShortcutGuideItem {
  id: string;
  tab: ShortcutGuideTabId;
  keys: string[];
  title: string;
  summary: string;
  keywords: string;
  actionId?: ShortcutQuickActionId;
  actionLabel?: string;
}

export const SHORTCUT_GUIDE_TABS: ReadonlyArray<{
  id: ShortcutGuideTabId;
  label: string;
}> = [
  { id: "code", label: "코드·심볼 탐색" },
  { id: "control", label: "관제탑·뷰 전환" },
  { id: "terminal", label: "터미널·분할" },
  { id: "workflows", label: "실전 워크플로우" },
];

export const SHORTCUT_GUIDE_ITEMS: ReadonlyArray<ShortcutGuideItem> = [
  // 1. Code & Symbols
  {
    id: "code-quick-open",
    tab: "code",
    keys: ["Ctrl+P"],
    title: "옴니 빠른 파일 열기 (Quick Open)",
    summary:
      "파일 퍼지/Glob/Regex 검색. `file:120` 줄 점프, `#심볼` 워크스페이스 심볼, `@심볼` 파일 아웃라인, `:줄번호` 이동 지원. 빈 입력 시 최근 파일(MRU)·변경(Dirty) 파일 표시.",
    keywords: "file quick open mru dirty glob regex line jump 파일 열기",
    actionId: "open_quick_file",
    actionLabel: "바로 열기",
  },
  {
    id: "code-open-vscode",
    tab: "code",
    keys: ["Ctrl+Shift+P"],
    title: "VS Code에서 현재 프로젝트 열기",
    summary:
      "현재 선택/연결된 Worktree(또는 Root) 폴더 전체를 VS Code로 바로 실행합니다. Radar 카드 우클릭 메뉴에서도 실행할 수 있습니다.",
    keywords: "vscode code editor open project worktree 외부 에디터 프로젝트 열기",
    actionId: "open_in_vscode",
    actionLabel: "VS Code 열기",
  },
  {
    id: "code-workspace-symbol",
    tab: "code",
    keys: ["Ctrl+T"],
    title: "워크스페이스 전체 심볼 검색",
    summary:
      "C#/C++/TS/Rust/Python 프로젝트 전체에서 클래스·함수·메서드·필드를 CamelCase/퍼지 검색 (`Scope::Name` 및 종류 필터 지원).",
    keywords: "symbol workspace class method function python c# c++ rust 심볼 검색",
    actionId: "open_workspace_symbol",
    actionLabel: "심볼 검색",
  },
  {
    id: "code-workspace-grep",
    tab: "code",
    keys: ["Ctrl+Shift+F"],
    title: "워크스페이스 전체 텍스트·정규식 검색 2.0",
    summary:
      "ripgrep/병렬 고속 검색. Include/Exclude Glob 필터, `Git Diff(변경 파일만)` 스코프, `코드만(주석 제외)` 필터, 파일별 그룹 트리 & 우측 코드 프리뷰 제공.",
    keywords: "grep search regex glob diff preview 전체 찾기 검색",
    actionId: "open_workspace_search",
    actionLabel: "전체 검색",
  },
  {
    id: "code-f4-next",
    tab: "code",
    keys: ["F4", "Shift+F4"],
    title: "직전 전체 검색 결과 다음/이전 순회",
    summary:
      "Ctrl+Shift+F 모달을 닫고 코드뷰어에서 코드를 보면서도 이전 검색 결과들을 차례로 점프합니다.",
    keywords: "next prev search result f4 다음 이전 검색 결과",
  },
  {
    id: "code-goto-def",
    tab: "code",
    keys: ["Ctrl+Click", "F12"],
    title: "심볼 정의 점프 & Import/Include 열기",
    summary:
      "로컬 변수 타입 추론(`player.TakeDamage()` → `Player`)으로 정확도 강화. C++ `#include`, TS `import`, Rust `mod/use`, Python `import` 파일 점프 지원. 정의 위에서 클릭 시 참조 목록 자동 표시.",
    keywords: "definition jump f12 click include import python 정의 점프",
  },
  {
    id: "code-find-refs",
    tab: "code",
    keys: ["Shift+F12", "Alt+F12"],
    title: "모든 참조 찾기 & Peek 드로어 / 호출 계층",
    summary:
      "AST 검증으로 주석·문자열 노이즈를 제거한 참조 목록 + 역할 분류(호출/정의/타입/Import) + Call Hierarchy(누가 호출하나 / 뭘 호출하나) 탐색.",
    keywords: "references callers call hierarchy peek 참조 호출자 역추적",
  },
  {
    id: "code-goto-impl",
    tab: "code",
    keys: ["Ctrl+F12"],
    title: "구현체로 이동 (Go to Implementation)",
    summary:
      "인터페이스·추상 클래스·Trait의 실제 구현 클래스/구조체 목록을 찾아 바로 점프합니다.",
    keywords: "implementation interface trait subclass 구현체 상속",
  },
  {
    id: "code-hover",
    tab: "code",
    keys: ["Ctrl+Hover"],
    title: "심볼 시그니처 & Doc 주석 프리뷰",
    summary:
      "점프하지 않고도 커서 위 심볼의 선언 시그니처와 직전 Doc 주석을 가벼운 툴팁으로 즉시 확인합니다.",
    keywords: "hover tooltip signature doc comment 미리보기",
  },
  {
    id: "code-outline-goto",
    tab: "code",
    keys: ["Ctrl+Shift+O", "Ctrl+G"],
    title: "파일 내 심볼 아웃라인 & 줄 번호 이동",
    summary:
      "현재 파일의 클래스/메서드 아웃라인 팝오버(`Ctrl+Shift+O`)와 줄:컬럼 즉시 이동(`Ctrl+G`). 헤더 버튼으로 접이식 아웃라인 사이드바도 토글 가능.",
    keywords: "outline goto line breadcrumb 아웃라인 줄 이동",
  },
  {
    id: "code-dock-companion",
    tab: "code",
    keys: ["Alt+W", "Alt+Shift+W", "Alt+D", "Alt+O"],
    title: "좌문서|우터미널(`Alt+W`) · Flow 모드(`Alt+Shift+W`) · 헤더↔소스(`Alt+O`)",
    summary:
      "`Alt+W`: Flow 워크트리에서도 항상 일반 좌측 문서뷰어 | 우측 AI 터미널 모드로 열거나 전환합니다(Flow 화면에서 누르면 일반 좌문서로 즉시 전환). `Alt+Shift+W`: Flow 단계·결재 화면을 토글합니다. `Alt+O`: C/C++ `.h` ↔ `.cpp` 전환.",
    keywords: "dock split terminal workspace alt+w alt+shift+w flow header cpp hpp tab history 도킹 나란히 좌문서 우터미널 플로우",
  },

  // 2. Control & Views
  {
    id: "ctrl-views",
    tab: "control",
    keys: ["Ctrl+1", "Ctrl+2", "Ctrl+3", "Ctrl+4"],
    title: "Radar / Queue / Zen / PR Reviews 즉시 전환",
    summary:
      "4대 관제 뷰를 1키로 전환합니다. Companion 모드에서는 자동으로 Full 창으로 확장됩니다.",
    keywords: "radar queue zen reviews view 뷰 전환",
  },
  {
    id: "ctrl-next",
    tab: "control",
    keys: ["Ctrl+N"],
    title: "다음 처리 필요 세션 점프 (Needs You → Ready)",
    summary: "승인·답장이 필요한 최우선 AI 세션으로 즉시 이동합니다.",
    keywords: "next actionable needs you ready 다음 세션",
  },
  {
    id: "ctrl-zen-dispatch",
    tab: "control",
    keys: ["Ctrl+Shift+D", "0-9 / #"],
    title: "Zen Dispatch 우주 스위치보드 & 노클릭 PR 다이얼러",
    summary:
      "`Ctrl+Shift+D`로 1-Screen PR 스위치보드를 열고, 클릭 없이 바로 PR 숫자(`0-9`/`#`)를 입력해 타 프로젝트 PR까지 자동 전환·락온 후 `Enter`로 즉시 터미널 지시.",
    keywords: "zen dispatch pr dialer cosmos switchboard 출동 일시키기 우주",
  },
  {
    id: "ctrl-palette",
    tab: "control",
    keys: ["Ctrl+K"],
    title: "통합 커맨드 팔레트",
    summary: "모든 명령어, 프로젝트 실행, Worktree 생성, 라이브 세션 연결을 한 곳에서 실행.",
    keywords: "command palette 커맨드 팔레트",
    actionId: "open_command_palette",
    actionLabel: "팔레트 열기",
  },
  {
    id: "ctrl-guide",
    tab: "control",
    keys: ["Ctrl+/", "?"],
    title: "단축키 & 기능 요약 가이드 열기",
    summary: "언제 어디서나 이 가이드 모달을 열어 단축키를 검색하고 바로 실행할 수 있습니다.",
    keywords: "help shortcut guide 단축키 도움말",
  },

  // 3. Terminal & Split
  {
    id: "term-drawer",
    tab: "terminal",
    keys: ["Ctrl+`", "Ctrl+\\"],
    title: "우측 터미널 드로어 토글 / 즉시 분리",
    summary: "`Ctrl+``로 드로어를 열고 닫으며, XTerm 내부에서 `Ctrl+\\` 또는 `Alt+Esc`로 포커스를 탈출합니다.",
    keywords: "terminal drawer detach xterm 터미널 드로어",
  },
  {
    id: "term-split",
    tab: "terminal",
    keys: ["Ctrl+Shift+S", "Ctrl+Shift+H", "Alt+Arrow"],
    title: "터미널 세로/가로 Shell 분할 & 포커스 이동",
    summary: "현재 AI 세션 옆에 보조 Shell을 분할하고 `Alt+방향키`로 Primary AI ↔ Split Shell 간 이동합니다.",
    keywords: "split vertical horizontal shell focus 분할",
  },
  {
    id: "term-tabs",
    tab: "terminal",
    keys: ["Ctrl+Tab", "Ctrl+Shift+T", "Ctrl+Shift+A"],
    title: "워크트리 내 탭 순환 / +Shell / +AI 세션",
    summary: "현재 워크트리의 여러 AI/Shell 탭을 순환하거나 새 탭을 즉시 추가합니다.",
    keywords: "tab cycle shell ai launch 탭",
  },
  {
    id: "term-zoom",
    tab: "terminal",
    keys: ["Ctrl++/- /0", "Ctrl+Shift++/- /0"],
    title: "전역 UI 배율 vs AI 터미널 폰트 크기",
    summary: "`Ctrl` 단독은 전체 UI 배율, `Ctrl+Shift`는 AI 터미널 폰트 크기만 독립 조절합니다.",
    keywords: "zoom font size 배율 폰트",
  },

  // 4. Workflows
  {
    id: "wf-ai-review",
    tab: "workflows",
    keys: ["Ctrl+P → Dirty", "Alt+D", "AI 전송"],
    title: "AI가 수정한 코드 3초 리뷰 루틴",
    summary:
      "1) `Ctrl+P` 빈 입력에서 상단 Dirty 파일 선택 → 2) 줄번호 옆 Git Diff 거터(초록/노랑)로 수정 범위 확인 → 3) `Alt+D`로 AI 터미널과 나란히 띄운 뒤, 문제 함수에서 `[AI 전송]` 클릭해 바로 수정 지시!",
    keywords: "workflow ai review dirty diff gutter send 리뷰 루틴",
  },
  {
    id: "wf-symbol-trace",
    tab: "workflows",
    keys: ["Ctrl+T", "Shift+F12", "Alt+←/→"],
    title: "대형 C#/C++/Python 레포 심볼 역추적 루틴",
    summary:
      "1) `Ctrl+T`로 핵심 클래스/함수 즉시 점프 → 2) `Shift+F12`로 주석 제외 실제 호출자(Call Hierarchy) 파악 → 3) `Ctrl+Click`으로 타입 추론 기반 연쇄 추적 후 `Alt+←/→`로 원위치 복귀.",
    keywords: "workflow trace symbol callers python c# c++ 역추적",
    actionId: "open_symbol_settings",
    actionLabel: "심볼 인덱싱 설정",
  },
  {
    id: "wf-diff-grep",
    tab: "workflows",
    keys: ["Ctrl+Shift+F", "Git Diff", "F4"],
    title: "변경 파일 한정 정밀 검색 & 연속 탐색",
    summary:
      "`Ctrl+Shift+F`에서 `변경 파일(Git Diff)` + `코드만` 토글을 켜면 현재 브랜치 변경 코드 안에서만 초고속 검색. 결과 진입 후 `F4`/`Shift+F4`로 모든 매치를 순회하세요.",
    keywords: "workflow grep diff scope f4 변경 파일 검색",
  },
];
