# Radar v2 ("Calm Command Nest") & 우측 터미널 탭별 상하 분할 구현 계획서

> 작성일: 2026-12-02
> 목표: **정신력 보존 · 핵심 시인성 극대화 · 짜잘한 정보 제거**를 원칙으로 Radar UI를 전면 개편(A+B 하이브리드 + 0ms 글랜스)하고, 우측 터미널 Pane에 **탭별 AI + Shell 상하 분할(Vertical Split per Tab)** 을 도입합니다.

---

## 1. 핵심 설계 요약

### 1.1 레이아웃 통합 (3-Pane → 2-Pane, Zero-Blur)
- **좌측 별도 `SidebarProjects` 제거 (Radar 모드)**:
  - `App.tsx`에서 `Radar` 모드일 때는 `SidebarProjects`를 렌더링하지 않고, `Queue` 모드에서만 사이드바를 유지합니다.
  - 기존 `SidebarProjects`의 기능(프로젝트 목록/순서 드래그/추가/수정/삭제/필터링)은 Radar의 **상단 프로젝트 펄스 독**과 **프로젝트 둥지 헤더**로 완전히 흡수합니다.
- **기존 `Columns | Rows` 토글 / 컬럼 폭 슬라이더 / Focus Mode 화살표 전면 제거**:
  - 단일하고 직관적인 **A+B 하이브리드 2-Pane UI**로 통일합니다.
- **화면 덜컹거림 제로 (고정 2-Pane 분할)**:
  - 왼쪽 통합 네비게이터 폭(`radarNavWidthPx`, 기본 `390px`, `280~560px` 드래그 리사이즈 가능)을 고정하고, 오른쪽 `flex-1` 스테이지 자리에:
    - 터미널 닫힘 시 → **`RadarGlanceStage` (0ms 경량 브리핑, xterm 0개)**
    - 터미널 열림 시 → **`AttachedTerminalDrawer` (라이브 터미널 + 탭별 상하 분할)**
  - Glance ↔ Terminal 전환 시 좌우 경계선이 1px도 흔들리지 않습니다.

```text
┌────────────────────────────────────────────────────────────────────────────┐
│ [★ All]  [🟣 jjdr ●●]  [🟠 api 🔴●]  [🟢 docs ○]  ···  [Active만] [+ Pj]  │  ← 프로젝트 펄스 독 (B)
├────────────────────────────────┬───────────────────────────────────────────┤
│ ▾ 🟣 jjdr           ●●○  [+]   │  (Glance 모드: xterm 0개, 0ms 즉시 브리핑) │
│ ┃ 🟢 feat/radar-v2    claude 2m│   🟣 jjdr · feat/radar-v2                 │
│ ┃    "빌드 및 테스트 통과"      │   [READY] · claude · 2m                   │
│ ┃ 🔵 fix/etag-poll   gemini 9m │   [▶ 터미널 열기] [⬒ AI+Shell] [Diff]     │
│ ┃ ▸ Standby 2개                │   ┌─ 최근 출력 스니펫 (6줄) ───────────┐  │
│                                │   └──────────────────────────────────────┘  │
│ ▾ 🟠 api-server      🔴●  [+]  │                                           │
│ ┃ 🔴 auth-token     [Approve]  │  ────────────── 또는 (터미널 열림) ────────│
│ ┃    "npm test 실행 승인 대기"  │  [🤖 claude ⬒ sh ×] [🤖 gemini ×] [+AI][⬒]│
│ ┃ 🔵 refactor-db     claude 5m │  ┌─ 상단: AI CLI (claude) ───────────────┐ │
│                                │  └═══════════════════════════════════════┘ │
│ ▸ 🟢 docs-site        ○○  [+]  │  ┌─ 하단: 짝궁 Shell (PowerShell) ───────┐ │
│                                │  └───────────────────────────────────────┘ │
└────────────────────────────────┴───────────────────────────────────────────┘
```

---

## 2. Radar v2 상세 설계 (큰 글씨 · 시인성 · 다이어트)

### 2.1 상단 프로젝트 펄스 독 (`src/components/board/RadarProjectDock.tsx`)
- **역할**: 모든 프로젝트의 상태를 1줄에서 즉시 조망 & 1클릭 스위칭 (`Alt+0` = All, `Alt+1~9` = 프로젝트 핀).
- **표시 요소 (핵심만 큼직하게)**:
  - `[All]` 칩 + 프로젝트별 칩: `[컬러 점 10px] [프로젝트명 13.5px Bold] [미니 상태 펄스 점들 ●●]`
  - `usePointerReorder` 기반 드래그 순서 변경 (`reorderProjects` IPC 연동).
  - 우측 컨트롤:
    - **`Active만` (Quiet Standby) 토글** (기본 ON, `localStorage` 영속화)
    - **`+ 프로젝트`** 버튼 (모달 열기)
- **제거 항목**: 기존 상단 `Needs Attention` 중복 리본, `Columns/Rows` 토글, `Column Width` 슬라이더.

### 2.2 왼쪽 통합 트리 (`src/components/board/RadarProjectNest.tsx` & `RadarWorktreeRow.tsx`)
- **프로젝트 둥지(Nest) & 컬러 레일**:
  - 각 프로젝트를 깔끔한 라운드 둥지 카드로 감싸고, 프로젝트 헤더 아래 Worktree 목록 좌측에 **`proj.color` 3px 세로 연결 레일(Color Spine)** 을 배치해 소속감을 확실히 부여합니다.
  - **프로젝트 헤더**:
    - 컬러 뱃지 + **큰 프로젝트명 (`15px Bold`)** + **상태 펄스 도트(`🔴🟢🔵`)**
    - 클릭: 접기/펼치기, **더블클릭: Solo 포커스**(이 프로젝트만 펼치고 나머지 접기, 재더블클릭 복귀)
    - 우측: `[ROOT]` 칩(기존 `rootCardMode` 존중), `[+]` 새 Worktree, 호버 시 프로젝트 수정/삭제 아이콘.
- **Worktree 행 (`RadarWorktreeRow.tsx`) — 극강의 정보 다이어트**:
  - **핵심 글씨 큼직하게**: 별칭(또는 브랜치명) **`14.5px Bold`**, 여유로운 패딩(`py-2.5 px-3`).
  - **1줄 기본 구조**:
    - 좌측: **10px 상태 점** (`Needs You` 코랄 / `Ready` 그린 / `Running` 블루 펄스 / `Standby` 흐린 회색) + **큰 작업명**
    - 우측:
      - 권한 승인 대기 시 → 큼직한 **`[Approve]` 원클릭 버튼**
      - 그 외 Active → `에이전트 · 경과시간` (예: `claude · 4m`)
      - 호버/선택 시 우측에 미니멀한 `⋯` 컨텍스트 메뉴 트리거만 노출 (기존 호버 버튼 5개 폭탄 제거).
  - **2번째 줄 노출 조건 (정신력 보존)**:
    - **`Needs You` / `Ready`일 때만** 1줄 핵심 사유/요약(`12.5px`)을 표시합니다.
    - `Running`과 `Standby`는 2번째 줄을 과감히 생략합니다. (기존 `"Standby · Ctrl+\` or double-click to launch"` 반복 문구 완전 제거!)
  - **Quiet Standby 접힘**:
    - Active Worktree가 1개 이상이고 `Quiet Standby`가 켜져 있으면, Standby Worktree들은 프로젝트 하단 **`▸ Standby N개`** 한 줄로 접혀 있다가 클릭 시 펼칩니다.
  - **드래그 1:1 자리 교환 & 키보드 탐색**:
    - 기존 `usePointerReorder(mode: "swap")` 유지.
    - `↑ / ↓` 단일 축 탐색으로 모든 프로젝트/Worktree를 자연스럽게 이동 (`Ctrl+↑↓`는 터미널 열림 시 즉시 포커스 전환).

### 2.3 오른쪽 고정 스테이지 ① — 0ms 글랜스 (`src/components/board/RadarGlanceStage.tsx`)
- **역할**: 터미널(`xterm`)을 열지 않은 상태에서 왼쪽 트리를 클릭하거나 `↑↓`로 훑을 때, **0ms 지연 / xterm 0개**로 선택한 Worktree의 핵심 상태를 시원하게 보여주는 브리핑 화면.
- **구성 (여백 넉넉, 큰 타이포, 조건부 섹션)**:
  1. **히어로 영역**:
     - 프로젝트 컬러 칩 + 프로젝트명 (`13px Semibold`)
     - **큼직한 작업명 (`22px ExtraBold`)** + 브랜치명 (`13px Mono`) + 상태 대형 배지 (`ACTION REQUIRED` / `READY` / `RUNNING` / `STANDBY`)
  2. **큼직한 원클릭 액션 바**:
     - Live 세션 존재 시: **`[터미널 열기 (Enter)]`** · (권한 대기 시 **`[✓ 바로 승인]`**) · **`[⬒ AI + Shell 분할 열기]`** · `[Diff]` · `[폴더]` · `[편집]`
     - Standby 시: **`[▶ 기본 AI 시작 (Enter)]`** · **`[⬒ AI + Shell 함께 시작]`** · `[Shell만 열기]` · `[다른 AI 선택]`
  3. **라이브 출력 스니펫 (Live 세션일 때만)**:
     - 이미 백엔드가 수집 중인 `previewLines` 마지막 6~8줄을 깔끔한 다크 프리뷰 박스에 `13px Mono`로 표시.
  4. **컨텍스트 정보 (실제 데이터가 있을 때만 표시 — 없으면 미렌더링)**:
     - 사용자 메모(`customNote`)
     - Git 변경 요약(`dirty_count`, `overlap_files` 경고)
     - **머지 완료 정리 배너 (`is_merged === true`)**: `"이미 머지된 Worktree입니다"` + 원클릭 `[Worktree 정리]` 버튼
     - 팀 PR 리뷰 현황 (`AuthorReviewStatusBar`)
     - 현재 Worktree에 살아있는 세션 칩 목록 (클릭 시 해당 탭으로 즉시 터미널 진입)
  5. **아무것도 선택되지 않았을 때 (전체 함대 요약)**:
     - Action / Ready / Running 카운트 큰 숫자 요약 + 정리 가능한 merged Worktree 목록.

---

## 3. 우측 터미널 Pane 개편: 탭별 AI + Shell 상하 분할

> `Radar`뿐 아니라 `Queue` / `Zen` 모드의 `AttachedTerminalDrawer`에도 동일하게 적용됩니다.

### 3.1 탭 페어링 데이터 모델 (`src/utils/terminalSplit.ts` + `useUiStore`)
- **핵심 개념**: Worktree의 세션 목록을 **"워크스페이스 탭(Tab Slot)"** 으로 묶습니다.
  - 각 Primary 세션(AI 세션 또는 단독 Shell)은 자신만의 **짝궁 Shell 분할 상태**를 가질 수 있습니다:
    ```ts
    export interface TabSplitEntry {
      shellAddress: string | null; // 이 탭 하단에 페어링된 PowerShell 주소
      open: boolean;               // 현재 상하 분할이 펼쳐져 있는지 여부
    }
    ```
  - `useUiStore`에 `tabSplitsByPrimary: Record<string, TabSplitEntry>` (로컬 `localStorage` 경량 영속화) + `splitPaneRatio: number` (기본 `0.62`, 상단 AI 62% / 하단 Shell 38%, `0.25~0.80` 드래그 조절) + `focusedTerminalSlot: "primary" | "split"` 추가.
- **동작 규칙**:
  1. **분할 켜기 (`[⬒ 분할]` 버튼 또는 `Ctrl+Shift+S`)**:
     - 현재 탭에 연결된 `live` 짝궁 Shell이 이미 있으면 → `open: true`로 즉시 하단 표시!
     - 짝궁 Shell이 없으면 → 같은 Worktree `cwd`로 PowerShell 세션을 자동 생성하고 `tabSplitsByPrimary[primaryAddr] = { shellAddress: newShellAddr, open: true }` 로 즉시 페어링!
  2. **탭 추가 (`+ AI` 또는 `+ 탭`)**:
     - 새 AI 탭(`gemini` 등)이 추가되면 별개의 `primaryAddr`를 가지므로, 탭 1(`claude + sh#1`)과 탭 2(`gemini + sh#2`)가 **각자 독립적인 AI + Shell 상하 분할 상태**를 유지합니다!
     - 탭 전환(`클릭` / `Ctrl+Tab`) 시, 새 탭이 분할 ON이면 상단과 하단이 동시에 0ms 스왑되고, 분할 OFF면 상단 단일 전체 화면으로 전환됩니다.
  3. **탭 목록 정리**:
     - 다른 탭의 짝궁 하단으로 귀속된 Shell 세션은 상단 탭 바에 중복 칩으로 따로 띄우지 않고, 해당 부모 탭 칩 안에 **`[🟢 claude ⬒ sh]`** 형태로 통합 표시합니다!
     - 단독으로 만든 Shell(부모가 없는 Shell)은 기존처럼 독립 탭으로 표시됩니다.
  4. **Shell 개수 상한 상향**:
     - `MAX_SHELLS_PER_WORKTREE`를 `2` → `6`으로 상향해, 한 Worktree에 AI 탭 여러 개가 각각 자기 짝궁 Shell을 띄워도 막히지 않도록 합니다.
  5. **종료 처리**:
     - 하단 Shell 미니 헤더의 `×` → 하단 Shell만 종료하고 상단 AI는 유지(단일 뷰 복귀).
     - 하단 Shell 미니 헤더의 `▾ 숨기기` → Shell 프로세스는 살려둔 채 하단만 접음.
     - 상단 탭 칩의 `×` → 해당 Primary 세션 종료(짝궁 Shell이 있으면 함께 정리할지 또는 독립 탭 승격 — 기본은 짝궁 Shell도 깔끔히 정리하거나 잔여 탭으로 승격).

### 3.2 백엔드·XTerm 다중 스트림 안전성 & 성능 최적화
- **백엔드 확인 결과 (`src-tauri/src/commands/attach.rs`)**:
  - `attach_terminal`은 이미 `keep_existing: Option<bool>`과 채널별 `HashMap<u32, ...>` 다중 스트림을 완벽히 지원합니다!
- **프론트엔드 수정 (`src/hooks/useXtermSession.ts`)**:
  - `useXtermSession(containerRef, attachedAddress, options)`에 `options?: { keepExisting?: boolean; autoFocus?: boolean; isFocusedSlot?: boolean; onClosed?: () => void }` 추가.
  - 상단/하단 분할이 활성화된 경우 `keepExisting: true`로 호출해 서로의 채널을 끊지 않고 **각 인스턴스가 자기 `activeChannelRef`만 정확히 `detachTerminal(prevCh)`** 하도록 보장합니다.
  - **WebGL 컨텍스트 절약 (성능 최우선)**:
    - 상단 Primary XTerm: 드로어가 열려있는 동안 1개 유지·재사용 (0ms 전환).
    - 하단 Split XTerm (`src/components/terminal/SplitShellPane.tsx`): **현재 탭의 분할이 `open && shellAddress`일 때만 마운트** (최대 1개). 분할이 닫히면 언마운트해 GPU/메모리를 즉시 회수합니다.
  - **포커스 관리**:
    - 상단/하단 어느 쪽을 클릭하든 `focusedTerminalSlot` 갱신 + 활성 쪽에 은은한 액센트 보더 표시.
    - **`Alt + ↑ / ↓`** 단축키로 상단 AI ↔ 하단 Shell 간 키보드 포커스 즉시 전환!
    - 헤더의 `Stop` 버튼은 현재 포커스된 슬롯(AI 또는 Shell)에 인터럽트(`Ctrl+C`) 전송.

### 3.3 우측 헤더 & 탭 바 다이어트
- `TerminalDrawerHeader.tsx`:
  - `local:123 · ch 4` 같은 기술적 주소/채널 텍스트를 기본 화면에서 제거(툴팁으로만 이동)하고, **`프로젝트명 / 작업명`** 글씨를 더 큼직하고 선명하게(`14px Bold`).
  - `Radar` 모드일 때 닫기 버튼을 `[← Glance (Ctrl+`)]` 형태로 직관화.
- `TerminalSessionTabs.tsx`:
  - 페어 탭 칩 디자인 정리 + 우측에 **`[⬒ 분할]` 토글 버튼 (`Ctrl+Shift+S`)** 배치.

---

## 4. 변경 및 신규 파일 목록 (900줄 미만 모듈 분리 준수)

### 신규 파일
1. `src/components/board/RadarProjectDock.tsx` — 상단 프로젝트 펄스 독 (All / 프로젝트 펄스 칩 / 드래그 순서 / Active만 토글 / +프로젝트)
2. `src/components/board/RadarProjectNest.tsx` — 프로젝트 둥지 컨테이너 (컬러 레일, 큰 헤더, Solo 더블클릭, Quiet Standby 접힘, Worktree 행 목록)
3. `src/components/board/RadarWorktreeRow.tsx` — 초슬림 고시인성 Worktree 행 (큰 글씨, 상태 점, 조건부 2줄, 원클릭 Approve, Atomic Selector)
4. `src/components/board/RadarGlanceStage.tsx` — 오른쪽 0ms 경량 글랜스 브리핑 뷰 (큰 타이틀, 액션 바, 라이브 출력 스니펫, Git/PR/머지 정리)
5. `src/components/terminal/SplitShellPane.tsx` — 하단 짝궁 Shell XTerm 호스트 + 미니 헤더(포커스 표시, 숨기기, 종료)
6. `src/utils/terminalSplit.ts` — 탭 페어링 순수 로직(부모-자식 탭 그룹화, 페어 상태 영속화, 비율 클램핑 + 단위 테스트 `terminalSplit.test.ts`)

### 수정 파일
1. `src/App.tsx` — Radar 모드 좌측 `SidebarProjects` 숨김, Radar 고정 2-Pane과 `AttachedTerminalDrawer` 폭 동기화
2. `src/components/board/RadarBoardView.tsx` — 기존 Columns/Rows/Focus 복잡 코드 제거 후 A+B 하이브리드 2-Pane 오케스트레이터로 슬림하게 전면 개편 (300~400줄 수준)
3. `src/components/board/ExternalShellTray.tsx` — 새 통합 둥지 스타일에 맞게 경량화
4. `src/components/layout/TopStatusBar.tsx` — Radar 모드에서 불필요한 사이드바 토글 숨김/정리
5. `src/components/terminal/AttachedTerminalDrawer.tsx` — 상하 분할 레이아웃 + 드래그 리사이즈 바 + `SplitShellPane` 연동 + `Radar` 고정 폭 동기화
6. `src/components/terminal/TerminalDrawerHeader.tsx` — 핵심 타이틀 확대, 기술 주소 노이즈 제거, 포커스 슬롯 기준 Stop
7. `src/components/terminal/TerminalSessionTabs.tsx` — 페어 탭 칩(`AI ⬒ sh`) 표시 + `[⬒ 분할]` 버튼 추가
8. `src/hooks/useXtermSession.ts` — `keepExisting`, `autoFocus`, `onClosed` 옵션 추가 및 다중 채널 안전 Detach
9. `src/store/uiStoreTypes.ts` & `src/store/useUiStore.ts` — `radarNavWidthPx`, `radarQuietStandby`, `tabSplitsByPrimary`, `splitPaneRatio`, `focusedTerminalSlot` 상태/액션 추가 (구 `radarLayoutMode`/`radarColumnWidthPx`/`radarFocusSlideDir` 정리)
10. `src/utils/worktreeSessions.ts` — `MAX_SHELLS_PER_WORKTREE` 2 → 6 상향
11. `src/utils/shortcutActions.ts` & `src/hooks/useGlobalShortcuts.ts` — 단일 축 `↑↓` 탐색, `Alt+0~9` 프로젝트 점프, `Ctrl+Shift+S` 상하 분할 토글, `Alt+↑↓` 상하 터미널 포커스 전환, 페어 기준 `Ctrl+Tab` 탭 순환
12. `APP_MAP.md` / `docs/app_map/frontend_core.md` / `docs/app_map/frontend_views.md` — 변경된 컴포넌트 및 인터페이스 동기화 (`npm run check:map` 검증)

### 정리 대상 (사용처 확인 후 제거)
- `src/components/board/ProjectTray.tsx`, `src/components/board/RadarTile.tsx`, `src/utils/radarLayout.ts` (다른 뷰나 테스트에서 참조하지 않음을 확인 후 안전 삭제 또는 정리)

---

## 5. 검증 계획 (Verification)

1. **단위 테스트 (`npm run test`)**:
   - `terminalSplit.test.ts` 신규 작성: 탭 페어링 그룹화, 중복 Shell 배제, 탭 전환 시 분할 상태 복원, 비율 클램핑 검증.
   - 기존 테스트 스위트 전체 통과 확인 (`modalGuard`, `reconcileDashboard`, `dashboardLogic` 등).
2. **타입 & 프로덕션 빌드 (`npm run build`)**:
   - TypeScript strict 컴파일 및 Vite 프로덕션 번들 무에러 검증.
3. **아키텍처 맵 무결성 (`npm run check:map`)**:
   - 신규/수정/삭제 파일이 `APP_MAP.md` 및 `docs/app_map/*.md`에 100% 일치하는지 검증.
4. **성능 & 리그레션 체크리스트**:
   - Zero-Blur CSS 준수 여부 (`backdrop-filter`/`blur` 미사용) 확인.
   - Glance 상태에서 DOM 내 `.xterm` 인스턴스 0개 확인.
   - 상하 분할 ON/OFF 반복 시 백엔드 채널 누수 및 WebGL 컨텍스트 잔류 없음 확인.
   - `Queue` / `Zen` 모드에서 기존 기능 및 우측 분할 터미널 정상 동작 확인.
   - 모든 수정/신규 파일 900줄 이하 준수 확인.
   - 결과를 `docs/test_results_2026-12-02_radar_v2_split_terminal.txt`에 기록.
