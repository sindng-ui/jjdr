# JJDR 인터랙션 · 단축키 · 포커스 · UX 규격서 (`INTERACTION_AND_SHORTCUT_SPEC.md`)

> **기준 시나리오**: [UI_SCENARIOS.md](UI_SCENARIOS.md) (`S0-1` ~ `S10-4`) · **유지보수 지침**: [important/ui_scenarios_guidelines.md](../important/ui_scenarios_guidelines.md)
>
> **목적**: 단축키 충돌, XTerm↔모달 포커스 뺏김, 한글 IME 오동작, `z-index` 겹침, 디자인 시스템 이탈을 구조적으로 방지하는 단일 인터랙션 규격입니다.

---

## 1. 전역 & 뷰별 키보드 단축키 매트릭스

> 단일 소스: [src/hooks/useGlobalShortcuts.ts](../src/hooks/useGlobalShortcuts.ts) (`window` capture phase 리스너). 모든 전역 `Ctrl` 단축키는 한글 IME 상태와 무관하게 동작하도록 `e.code`를 병행 판정합니다.

### 1) 최우선 전역 단축키 (입력창/XTerm 내부에서도 동작)
| 단축키 | 동작 | 연계 시나리오 | 비고 |
| :--- | :--- | :---: | :--- |
| `Ctrl+=` / `Ctrl++` | UI 배율 확대 | `S1-3` | `setUiZoom` + 토스트 |
| `Ctrl+-` | UI 배율 축소 | `S1-3` | `setUiZoom` + 토스트 |
| `Ctrl+0` | UI 배율 100% 초기화 | `S1-3` | `DEFAULT_UI_ZOOM` |
| `Ctrl+Shift+Alt+P` | 내장 성능 프로파일러 HUD 토글 (INP p50/p95 · Long Frames `>50ms` · Worker/Heap/Rust 실시간 표시) | `S1-3` | 닫힘 시 0-cost |
| `F11` | 안전 최대화 토글 (`windowToggleMaximize`) | `S1-1` | WebView2 독점 전체화면 차단 |
| `Ctrl+\`` (Backquote) | 우측 터미널 드로어 토글 (Radar에서 닫을 때 Opt-in `radarGlancePinned` 설정) | `S4-1`, `S2-7` | 어디서나 토글 |
| `Ctrl+\` 또는 `Alt+Esc` | 터미널 드로어 즉시 분리(Detach) & 블러 (Radar에서 Opt-in `radarGlancePinned` 설정) | `S4-1`, `S2-7` | XTerm 내부 탈출용 |
| `Ctrl+Shift+Alt+Arrow` | 워크트리 카드 키보드 그랩 이동 | `S2-5` | 수정키 해제 시 커밋, `Esc`/창 블러 시 취소 |
| `Ctrl+Arrow` | 카드 포커스 + 우측 터미널 동기 전환 & 프롬프트 포커스 | `S2-5`, `S3-1`, `S5-2`, `S5-3` | Zen Dispatch에서는 `Ctrl+Up`(검색 포커스)/`Ctrl+Down`(터미널 포커스) |
| `Alt+Enter` | 선택 카드 컨텍스트 메뉴 열기 | `S2-8` | 모달 미오픈 시 XTerm 내부에서도 동작 |
| `Alt+Arrow` | Primary AI ↔ Split Shell 포커스 전환 | `S4-3` | 분할 활성 시 |
| `Alt+0..9` | Radar Project Pulse Dock 프로젝트 즉시 필터 | `S2-2` | Radar 뷰 전용 |
| `Ctrl+Tab` / `Ctrl+Shift+Tab` | 현재 워크트리 내 AI/Shell 탭 순환 | `S4-2` | `attachedAddress` 존재 시 |
| `Alt+W` | 좌문서 \| 우터미널 워크스페이스 모드 토글 | `S7-12` | XTerm 내부 포함 어디서나 동작(단 `WorkspaceSearchModal` 열림 시 Whole-Word 토글에 양보), 재진입 시 항상 워크스페이스 홈으로 진입; `Ctrl+1..4`/`Ctrl+Shift+D`/`Ctrl+Shift+R`/`Ctrl+M`/레일·상단 탭 클릭 시 `Alt+W` 자동 해제 후 즉시 이동 |

### 2) 드로어 · 뷰 · 모달 전역 단축키
| 단축키 | 동작 | 연계 시나리오 | 비고 |
| :--- | :--- | :---: | :--- |
| `Ctrl+Shift+S` | 활성 탭 세로(Vertical) Shell 분할 토글 | `S4-3` | Full 모드 + 드로어 활성 시 |
| `Ctrl+Shift+H` | 활성 탭 가로(Horizontal) Shell 분할 토글 | `S4-3` | Full 모드 + 드로어 활성 시 |
| `Ctrl+Shift+T` | 현재 워크트리에 `+Shell` 탭 추가 | `S4-2` | Full 모드 + 드로어 활성 시 |
| `Ctrl+Shift+A` | 현재 워크트리에 `+AI 세션` 실행 모달 열기 | `S4-2`, `S7-6` | Full 모드 + 드로어 활성 시 |
| `Ctrl+Shift+M` | Full ↔ Companion 모드 모핑 토글 | `S8-1` | `e.repeat` 무시 |
| `Ctrl+Shift+F` | Workspace 전체 텍스트/정규식 검색 토글 | `S7-3` | Companion에서 자동 Full 확장 |
| `Ctrl+Shift+R` / `Ctrl+4` | Zen Reviews 대시보드 열기/복귀 | `S6-1` | Companion에서 자동 Full 확장 · `Alt+W` 활성 중 즉시 해제 후 Reviews 이동 |
| `Ctrl+Shift+D` | Zen Inbox ↔ Dispatch 토글 | `S5-3` | Companion에서 자동 Full 확장 · `Alt+W` 활성 중 즉시 해제 후 Zen Inbox 직행 |
| `Ctrl+N` | 다음 처리 필요 세션 점프 / Zen 스킵 | `S1-1`, `S3-1`, `S5-2` | Companion에서 Radar+Full 자동 확장 · `Alt+W` 활성 중 자동 해제 후 이동 |
| `Ctrl+Enter` | Zen Inbox 현재 Hero Card 승인/답장 · Zen Dispatch Solo 고용 확정 / 빈 슬롯 AI 깨우기 | `S5-2`, `S5-3` | Zen 뷰 전용 |
| `Ctrl+F` | 보드/Dispatch 검색창 포커스 | `S1-1`, `S5-3`, `S7-4`, `S7-5` | Code/Markdown 뷰어 오픈 시 문서 내 검색에 양보 |
| `Ctrl+K` | Command Palette 토글 | `S7-1` | — |
| `Ctrl+P` | Quick File / Omni Open (`#심볼`, `:줄`, `file:line`) | `S7-2`, `S7-8` | Companion에서 자동 Full 확장 |
| `Ctrl+Shift+P` | 현재 Worktree(또는 Root) 폴더를 VS Code에서 열기 | `S2-6`, `S7-2` | XTerm 포커스 중에도 동작 (`Code.exe` 직접 실행 → `code.cmd` 폴백) |
| `Ctrl+T` | Workspace Symbol Search (`#` 모드 직행) | `S7-8` | Companion에서 자동 Full 확장 |
| `Ctrl+/` / `?` | 단축키 & 코드 탐색 가이드 모달 (`ShortcutGuideModal`) | `S7-11` | `?`는 입력창/XTerm 외부 전용 |
| `F4` / `Shift+F4` | 직전 `Ctrl+Shift+F` 검색 결과 다음/이전 순회 | `S7-9` | XTerm 외부 |
| `Ctrl+M` | 뷰 모드 순환 토글 | `S1-3` | Companion에서 자동 Full 확장 · `Alt+W` 자동 해제 |
| `Ctrl+1` / `2` / `3` / `4` | Radar / Queue / Zen / Reviews 즉시 전환 | `S1-3` | Companion에서 자동 Full 확장 · `Alt+W` 활성 중 자동 해제 + 인라인 문서/Flow 정리 후 즉시 이동 |

### 3) 일반 탐색 단축키 (입력창 · XTerm · 컨텍스트 메뉴 외부 전용)
| 단축키 | 동작 | 연계 시나리오 |
| :--- | :--- | :---: |
| `Arrow` / `h j k l` | Radar 수직 탐색(Terminal-First: Live 즉시 터미널·Standby 즉시 Glance, `radarGlancePinned` 시 Glance 유지) & 프로젝트 독 순환 / Queue 수직 탐색 · Zen Dispatch 포멀 리스트 `↑/↓` 커서 이동 | `S2-5`, `S2-7`, `S3-1`, `S5-3` |
| `0-9` / `#` | Zen Dispatch 노클릭 PR 숫자 다이얼러 (검색 포커스 + 외부 프로젝트 PR 자동 전환·락온) | `S5-3` |
| `Enter` | 선택 카드 터미널 열기 또는 세션 기동 (Zen Dispatch 포멀 리스트 터미널 연결 / Solo 고용 확정) | `S2-5`, `S3-1`, `S4-1`, `S5-3` |

> **하드 블록 규칙**: `UpdateModal`(`ui.updateModalOpen === true`)이 열려 있는 동안에는 줌/성능 HUD를 제외한 **모든 앱 단축키(`Escape` 포함)가 차단**되어 실수로 업데이트 팝업이 닫히지 않습니다.

---

## 2. `Escape` 19단계 우선순위 캐스케이드

`Escape` 키는 항상 **가장 상위의 일시적 상태 1개만** 해제합니다 ([escapeCascade.ts](../src/utils/escapeCascade.ts)):

1. `cardGrabState` 취소 (`cancelKeyboardCardGrab`)
2. `shortcutGuideOpen` 닫기
3. `contextMenu` 닫기 → `prBadgePopoverStore.target` 닫기
4. `quickDispatchTarget` 닫기
5. `recapModalOpen` 닫기
6. `manualReviewModalOpen` 닫기
7. `reviewPickerTarget` *(모달 내부 자체 `Escape` 핸들러에 위임)*
8. `workspaceSearchOpen` 닫기
9. `quickFileOpen` 닫기
10. `markdownViewerTarget` 닫기 *(단, `[data-md-mermaid-zoom='true']` 또는 `[data-md-find-open='true']` 서브오버레이 존재 시 내부 핸들러에 양보)*
11. `codeViewerTarget` 닫기 *(단, `[data-code-viewer-suboverlay='true']` 또는 `[data-viewer-find-open='true']` 존재 시 내부 핸들러에 양보)*
12. `commandPaletteOpen` 닫기
13. `diffTarget` → `teardownTarget` → `batchTeardownTargets` → `projectModalProject` → `createWorktreeProjectId` → `editWorktreeTarget` → `launchTarget` → `settingsOpen` 순차 닫기 *(단, `settingsOpen` 상태에서 `[data-jjdr-settings-search="true"]` 검색 입력창에 검색어가 있으면 1회차 `Escape`는 검색어 초기화에 양보하고, 비어 있을 때 2회차 `Escape`로 모달 닫기)*
14. 포커스된 `INPUT`/`TEXTAREA` 블러 *(Dispatch 검색창·상단 검색창은 검색어 초기화 + 열려 있는 터미널 포커스 복원 포함)*
15. `docTerminalSplitMode`(`Alt+W`, *XTerm 외부*): ① 인라인 문서 내 서브오버레이 존재 시 내부 핸들러에 양보 → ② 열린 인라인 Markdown/Code 문서 닫고 `'좌문서 | 우터미널 워크스페이스'`로 복귀 → ③ 이미 워크스페이스 홈이면 `Alt+W` 모드 해제
16. `viewMode === "reviews"`: 세부 설정 열림 시 닫기, 아니면 Zen Inbox 복귀 *(XTerm 외부)*
17. `viewMode === "zen"` & `dispatch`: 신규 고용 대기(`zenHiringState`)면 백그라운드 계속(Dispatch 유지) → Solo 고용 카드면 닫기 → 검색어 존재 시 검색어 초기화 → 없으면 드로어 닫기 + Zen Inbox 1회 복귀 *(XTerm 외부)*
18. 열려 있는 `AttachedTerminalDrawer` 닫기 *(XTerm 외부; Radar에서는 Opt-in `radarGlancePinned: true` 설정)*
19. `searchQuery` 초기화 → `selectedProjectId` 단일 프로젝트 필터 해제 *(XTerm 외부)*

### Review-Only Mode (`app_mode === "review_only"`, `S9-4`) 단축키 격리
- **허용 단축키**: `Ctrl+N` (수동 PR 리뷰 요청 모달), `Ctrl+R` (GitHub ETag 즉시 Sync), `Ctrl+,` (리뷰 전용 인라인 설정 토글), `Ctrl+`/`-`/`0` (전역 UI 줌), `Esc` (최상단 알림/모달 → 터미널 인스펙터 닫기 및 Partial 폭 복귀 → 인라인 설정 닫기 순차 해제; XTerm 포커스 중에는 터미널로 정상 전달).
- **차단 단축키**: Radar/Queue/Zen 전환(`Ctrl+1~4`), Companion 토글(`Ctrl+Shift+M`), `Alt+W`, Quick Open(`Ctrl+P`/`Ctrl+T`), Workspace Search(`Ctrl+Shift+F`), Command Palette(`Ctrl+K`), 카드 그랩/분할 등 Full 전용 단축키는 `useGlobalShortcuts.ts`에서 완전히 차단.

---

## 3. 포커스 가드 · IME · `z-index` 레이어 스택

### 포커스 & IME 불변식
- **모달 포커스 보호 (`hasBlockingModalOpen`, [src/utils/modalGuard.ts](../src/utils/modalGuard.ts))**: 20종의 모달/알림/컨텍스트 메뉴 중 하나라도 열려 있으면 `useXtermSession.focusNow()`가 절대 터미널로 포커스를 빼앗지 않습니다.
- **일반 입력 보호**: `INPUT`/`SELECT`/`TEXTAREA`(단, `.xterm-helper-textarea` 제외)에 포커스가 있을 때 터미널 자동 포커스 차단 및 비수정키 전역 단축키 조기 리턴.
- **한글 IME & Codex 단발 엔터 안전**: Windows 한국어 IME 조합/중복 방지 및 `keydown(229, Enter)` 단발 제출은 [src/utils/xtermImeBridge.ts](../src/utils/xtermImeBridge.ts) 캡처 브릿지, `Shift+Enter` 순차 플러시는 [src/utils/xtermImeShiftEnter.ts](../src/utils/xtermImeShiftEnter.ts), Codex `PasteBurst` 회피(자동 Bracketed Paste + 55ms 제출 간격)는 [src/utils/xtermPaste.ts](../src/utils/xtermPaste.ts)·[src/utils/xtermInputQueue.ts](../src/utils/xtermInputQueue.ts) 계약으로 보호.

### `z-index` 계층 규격
| 레이어 | `z-index` | 대상 컴포넌트 |
| :--- | :---: | :--- |
| 최상위 타임아웃 경고 | `z-[105]` | `AutoReviewTimeoutAlertModal` (`S6-7`) |
| 최상위 리뷰 코멘트 알림 | `z-[100]` | `ReviewCommentAlertModal` (`S6-7`) |
| 시스템 토스트 & 성능 HUD | `z-[90]` | `AppToast`, `PerfProfilerHud` (`S1-3`) |
| 앱 업데이트 모달 | `z-[80]` | `UpdateModal` (`S0-3`) |
| 최상위 검색/가이드 모달 | `z-[65]` | `ShortcutGuideModal` (`S7-11`) |
| 상단 검색/수동 리뷰 모달 | `z-[60]` | `WorkspaceSearchModal` (`S7-3`), `ManualPrReviewModal` (`S6-4`) |
| 일반 모달 · 뷰어 · 컨텍스트 메뉴 | `z-50` | `SettingsModal`, `QuickFileModal`, `CodeViewerModal`, `MarkdownViewerModal`, `ProjectModal` 등 |

---

## 4. 디자인 시스템 & 성능 UX 불변식
- **Zero-Blur 절대 금지**: `backdrop-blur`, `backdrop-filter`, `filter: blur()`, `drop-shadow` 전면 금지 (`npm run check:perf` 자동 검증).
- **4-Theme CSS 토큰**: 모든 배경·테두리·텍스트는 `var(--modal-bg)`, `var(--term-bg)` 등 테마 토큰만 사용 (`src/utils/themes.ts`).
- **60fps 직접 DOM 조작**: 리사이즈 분할선·카드 드래그·Zen 틸트는 `ref` + `style` 직접 조작 후 `pointerup`에서 1회 상태 커밋.
- **절전 애니메이션 정지**: `:root[data-jjdr-idle="true"]` 적용 시 모든 CSS 무한 애니메이션 일시정지.


---

## Development Flow (`Alt+W` 일반 좌문서 vs `Alt+Shift+W` Flow 스플릿) 단축키 및 `Esc` 우선순위 (`S7-12`, `S10-2`, `S10-3`, `S10-4`)

- **`Alt+W`** (전역 · XTerm 포함): Flow 워크트리에서도 항상 일반 **좌문서 | 우터미널** 워크스페이스를 열며, Flow 화면이 열려 있을 때 누르면 일반 좌문서 파일 탐색기(`browseAllFiles: true`)로 즉시 인플레이스 전환(이미 일반 좌문서면 분할 종료).
- **`Alt+Shift+W`** (전역 · XTerm 포함): 현재 활성 Flow 워크트리의 **Flow 단계·결재 화면**을 즉시 열거나 닫는 전용 토글(일반 좌문서 화면에서 누르면 Flow 화면으로 즉시 복귀, 비-Flow 워크트리면 안내 토스트).
- **Radar Flow 카드 진입**: 단일 클릭은 우측 터미널(또는 Standby Glance) 선택 유지, 행 어디서나 **더블클릭** 또는 키보드 **`Enter`**(및 `FlowStageChip` 1클릭)로 Flow 모드 진입(Zen 모드는 기존 1클릭/자동 오픈 유지).
- **`Ctrl+Enter`** (Flow 좌문서 결재 바 활성, 입력창/XTerm 외부): 현재 단계 주 결재 액션 실행 (`승인 → 구현 시작` 등, 도장 SFX 연동).
- **`Ctrl+S`** (`FlowDocEditor` 인라인 편집 중): 현재 Flow 마크다운 문서 즉시 저장.
- **`Esc` 캐스케이드 확장**:
  1. `FlowArchiveModal` / `FlowPromoteModal` 열림 시 즉시 닫기.
  2. Flow 스플릿 활성 중: ① 인라인 편집기(`FlowDocEditor`) / 수정 요청 입력창 닫기 → ② 코드 참조(`CodeViewerModal`, Build 산출물 클릭 열기 포함)에서 Flow 화면/문서로 복귀 → ③ `MarkdownViewerModal` 찾기/Mermaid 확대 닫기 → ④ Flow 스플릿 종료.
