<div align="center">

<br />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/jjdr-wordmark-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/jjdr-wordmark-light.svg" />
  <img src="docs/assets/jjdr-wordmark-dark.svg" alt="jjdr — Mission Control for AI CLI & Git Worktrees" width="320" />
</picture>

<h3>멀티 프로젝트 · Git Worktree · AI CLI를 위한 데스크톱 관제탑</h3>

<p>
  수십 개의 터미널 탭을 오가는 대신, <code>agy</code> · <code>claude</code> · <code>gemini</code> · <code>codex</code>를<br />
  하나의 초경량 네이티브 창에서 관제하고, 결재하고, 팀과 함께 자동 리뷰하세요.
</p>

<p>
  <a href="https://github.com/sindng-ui/jjdr/releases/latest"><strong>Download Latest</strong></a>
  &nbsp;&middot;&nbsp;
  <a href="#killer-features">Features</a>
  &nbsp;&middot;&nbsp;
  <a href="#team-auto-review">Team Auto-Review</a>
  &nbsp;&middot;&nbsp;
  <a href="#getting-started">Getting Started</a>
  &nbsp;&middot;&nbsp;
  <a href="#essential-shortcuts">Shortcuts</a>
  &nbsp;&middot;&nbsp;
  <a href="docs/UI_SCENARIOS.md">UI Scenarios</a>
</p>

<p>
  <img src="https://img.shields.io/badge/Platform-Windows-0f172a?style=flat-square&labelColor=1e293b" alt="Windows" />
  <img src="https://img.shields.io/badge/Runtime-Tauri%20v2-0f172a?style=flat-square&labelColor=1e293b" alt="Tauri v2" />
  <img src="https://img.shields.io/badge/Daemon-herdr--core-0f172a?style=flat-square&labelColor=1e293b" alt="herdr-core" />
  <a href="https://github.com/sindng-ui/jjdr/releases/latest">
    <img src="https://img.shields.io/github/v/release/sindng-ui/jjdr?style=flat-square&color=6366f1&labelColor=1e293b&label=Release" alt="Latest Release" />
  </a>
</p>

<br />

<img src="docs/assets/hero-radar.png" alt="jjdr Radar v2 Mission Control" width="100%" />

<sub><strong>Radar v2 Mission Control</strong> — 좌측 프로젝트·Worktree 통합 네비게이터, 상단 Project Pulse Dock, 우측 0ms Glance Stage &amp; 하이브리드 터미널</sub>

</div>

<br />

---

## One Workspace, Four Modes

AI 코딩 에이전트를 병렬로 운용할 때의 병목은 코딩 속도가 아니라 **컨텍스트 스위칭과 인지 부하**입니다.  
`jjdr`는 작업의 밀도와 상황에 맞춰 네 가지 관제 모드를 즉시 전환합니다.

<table>
  <tr>
    <td width="25%" valign="top">
      <strong>Radar v2</strong> &nbsp;<code>Ctrl+1</code><br /><br />
      전체 프로젝트와 Git Worktree 현황을 2-Pane 보드로 조감합니다. 터미널을 열지 않고도 우측 <strong>0ms Glance Stage</strong>에서 최근 출력과 머지 정리 배너를 즉시 확인합니다.
    </td>
    <td width="25%" valign="top">
      <strong>Zen Mode</strong> &nbsp;<code>Ctrl+3</code><br /><br />
      지금 확인이 필요한 최상단 카드 1장만 <strong>Sticky Lock</strong>으로 고정해 결재합니다. 모든 작업이 비워지면 2D 픽셀 배경과 환경음이 흐르는 <strong>Time to Chill</strong>로 전환됩니다.
    </td>
    <td width="25%" valign="top">
      <strong>Companion</strong> &nbsp;<code>Ctrl+Shift+M</code><br /><br />
      창을 좁은 세로 레일로 원자적 모핑해 IDE 옆에 상주시킵니다. 백그라운드에서는 포커스를 뺏지 않는 <strong>Living Pill</strong> 오버레이로 즉시 답장합니다.
    </td>
    <td width="25%" valign="top">
      <strong>Reviews</strong> &nbsp;<code>Ctrl+4</code><br /><br />
      별도 서버 없이 <strong>GitHub ETag(304)</strong>만으로 팀 PR 자동 리뷰를 오케스트레이션합니다. 리뷰어별 3-Tier 모델 지정과 Push 후 자동 재리뷰까지 닫힌 루프를 제공합니다.
    </td>
  </tr>
</table>

<br />

<a id="killer-features"></a>

## Killer Features

> 아래 기능들은 [JJDR 전체 UI 시나리오 명세서 (`docs/UI_SCENARIOS.md`)](docs/UI_SCENARIOS.md)의 핵심 워크플로우를 기준으로 구성되었습니다.

<br />

### 01 / ZEN MODE — FOCUS INBOX & WORKER DISPATCH
#### 10개의 AI를 돌려도, 눈앞에는 오직 1장의 결재 카드

여러 세션이 동시에 완료되거나 권한 승인을 요청해도 시선이 분산되지 않습니다.  
Zen Inbox는 가장 급한 세션 단 1장만 중앙에 띄우고, 작업 중인 카드를 고정(Sticky Lock)해 방해 없이 처리하게 해줍니다.

- **원클릭 도장 결재 & 물리 컨트롤** — `Ctrl+Enter` 또는 우측 아케이드 볼 레버·가챠 다이얼로 시원하게 결재하고 즉시 다음 카드로 넘어갑니다.
- **몬스터 페르소나 & 3-Step Dispatch** — Worktree마다 고유한 몬스터 캐릭터가 부여되어 일꾼을 직관적으로 식별하고, `Ctrl+Shift+D`로 프로젝트 선택 → 고용/배정 → 프롬프트 출동까지 키보드만으로 끝냅니다.
- **Attention Queue (`Ctrl+2`)** — 전체 대기를 우선순위(`Needs Attention` → `Done` → `Running` → `Idle`) 4-Tier 인박스로 한꺼번에 훑어볼 수도 있습니다.

<div align="center">
  <img src="docs/assets/feature-zen-inbox.png" alt="jjdr Zen Mode Focus Inbox" width="100%" />
  <sub>Zen Inbox — 최상단 1장 Hero Card, 몬스터 페르소나, 우측 터미널 자동 연결 및 물리 결재 컨트롤 (<code>S5-1</code> ~ <code>S5-3</code>)</sub>
</div>

<br />

---

### 02 / TIME TO CHILL — SCENIC ALL CLEAR & DAILY RECAP
#### 모든 결재가 끝나면, 화면은 고요한 브리핑 라운지가 됩니다

확인 대기 항목이 0건에 도달하면 우측 터미널이 자동으로 접히고, 현재 백그라운드에서 일하고 있는 AI 미션들만 깔끔하게 요약됩니다.

- **2D 픽셀 씬 & 커스텀 사진 배경** — 리조트 해변, 해안 열차, 알프스 샬레, 빙하 특급 등 4종 2D 픽셀 씬(시간대 자동 연동)과 유저 커스텀 사진을 지원하며, 현장녹음·첼레스타 앰비언트 사운드를 함께 켤 수 있습니다.
- **실시간 Working 보드 & Outgoing 스트립** — 휴식 화면에서도 진행 중인 미션을 `My PR` / `Auto-Review` / `Other`로 자동 분류해 보여주고, 클릭 한 번으로 터미널을 Peek합니다.
- **Daily Work Recap** — 오늘 완료한 작업 이력과 MVP 워커를 스냅샷으로 모아 Standup / Compact Markdown으로 1클릭 복사합니다.

<div align="center">
  <img src="docs/assets/feature-zen-chill.png" alt="jjdr Zen Time to Chill Scenic Mode" width="100%" />
  <sub>Time to Chill — 2D 픽셀 리조트 씬, 하단 3분류 Working 보드, Outgoing 리뷰 알약 스트립 (<code>S5-4</code> ~ <code>S5-6</code>)</sub>
</div>

<br />

---

### 03 / COMPANION RAIL & LIVING PILL
#### IDE를 떠나지 않고도, 가장 급한 세션에만 즉각 응답

메인 앱을 전체 화면으로 열어둘 필요는 없습니다. 코딩이나 리뷰에 집중할 때는 화면 한쪽에 슬림하게 상주하거나, 아예 백그라운드로 내려둘 수 있습니다.

- **원자적 창 모핑 (`Ctrl+Shift+M`)** — 창 폭이 560px 이하로 좁아지며 `NOW → ACTIVE → REVIEWS → Quick Dispatch` 1열 컴패니언 레일로 즉시 변신합니다. 터미널은 30초 유예 후 언마운트되어 RAM을 회수합니다.
- **Living Pill 항상 위 오버레이** — 앱이 가려지거나 최소화된 상태에서 긴급 권한 요청이나 리뷰 알림이 도착하면, 포커스를 뺏지 않는 경량 알약 HUD가 떠서 그 자리에서 바로 승인하거나 답장(`Quick Reply`)할 수 있습니다.
- **자동 양방향 창 복원** — `Ctrl+N`이나 뷰 전환 단축키를 누르면 직전의 Full 창 위치와 크기로 부드럽게 복귀합니다.

<div align="center">
  <img src="docs/assets/feature-companion-living-pill.png" alt="jjdr Companion Rail and Living Pill HUD" width="100%" />
  <sub>Companion Rail &amp; Living Pill — 세로 1열 컴패니언 상주 모드와 백그라운드 Quick Reply HUD (<code>S8-1</code> ~ <code>S8-2</code>, <code>S9-2</code>)</sub>
</div>

<br />

---

### 04 / HYBRID SPLIT TERMINAL & SMART AUTO-APPROVE
#### 평소엔 XTerm 0개, 열면 0ms WebGL 분할 터미널 — 퇴근 후엔 자동 승인

터미널을 많이 띄울수록 무거워지는 기존 멀티플렉서의 한계를 하이브리드 구조로 해결했습니다.

- **단일 WebGL 재사용 & 배타적 Shell 분할** — 평소 관제 시 DOM에 `xterm.js`를 0개로 유지하고, 드로어가 열리면 단일 WebGL 인스턴스를 재사용해 세션을 0ms로 전환합니다. 활성 AI 탭 옆이나 아래에 보조 PowerShell을 세로(`Ctrl+Shift+S`)·가로(`Ctrl+Shift+H`)로 분할할 수 있습니다.
- **원클릭 프리셋 & 한글 IME 안전** — 자주 쓰는 지시어를 프리셋 바로 즉시 전송하고, `Shift+Enter` 멀티라인 입력과 한글 IME 조합을 안전하게 처리합니다.
- **퇴근 자동승인 (Smart Auto-Approve)** — 상단바 토글 하나로 대기 중인 권한 확인 프롬프트를 백그라운드 전용 태스크가 안전하게 자동 승인(Yes/No 순서 역전 대응, 보안 가드 포함)하며, 작업 중 PC가 절전 모드로 진입하지 않도록 방지합니다.

<div align="center">
  <img src="docs/assets/feature-split-terminal.png" alt="jjdr Hybrid Split Terminal and Auto-Approve" width="100%" />
  <sub>Hybrid Terminal Drawer — 워크스페이스 탭, AI + PowerShell 분할, 프리셋 바, 상단 Auto-Approve 토글 (<code>S1-2</code>, <code>S4-1</code> ~ <code>S4-4</code>)</sub>
</div>

<br />

---

<a id="team-auto-review"></a>

### 05 / TEAM AUTO-REVIEW — ZERO-INFRA GITHUB PR ORCHESTRATION
#### PR 생성부터 3-Tier AI 리뷰, 코멘트 반영, 자동 재리뷰까지 하나의 루프로

릴레이 서버나 사내 인프라 구축 없이, **GitHub ETag(304) 60초 조건부 폴링**만으로 개발망·사내 GHE·Forked Repo 어디서나 동작하는 팀 자동 PR 리뷰 시스템입니다.

- **PR 생성 자동 감지 (Track B) & 3-Tier 모델 라우팅** — 터미널에서 `gh pr create`를 감지하면 비방해 퀵 바가 뜨고, 검증된 GitHub 리뷰어별로 모델 등급(`High` / `Medium` / `Low Fallback`)을 지정해 요청할 수 있습니다.
- **자동 리뷰 실행 & 최상위 알림** — 리뷰 요청을 받은 팀원의 `jjdr`가 전용 Worktree를 자동 생성해 지정된 등급의 AI로 리뷰하고 GitHub 코멘트를 등록합니다. 코멘트가 도착하면 작성자에게 어느 화면에서든 최상위 알림이 뜹니다.
- **AI 코멘트 반영 → Push 후 자동 재리뷰 요청** — 알림에서 `[AI 코멘트 반영]`을 누르면 매칭된 Worktree AI에게 수정 지시가 전달되고, 커밋·Push가 완료되면 변경된 SHA를 감지해 자동으로 재리뷰를 요청합니다.

<div align="center">
  <img src="docs/assets/feature-team-reviews.png" alt="jjdr Team Auto-Review Dashboard" width="100%" />
  <sub>Reviews Hub — Outgoing / Incoming 2-컬럼 대시보드, 리뷰어별 3-Tier 모델 배지, 풀-폭 세부 설정 (<code>S6-1</code> ~ <code>S6-7</code>)</sub>
</div>

<details>
  <summary><strong>팀 자동 PR 리뷰 전체 아키텍처 흐름 보기</strong></summary>
  <br />
  <div align="center">
    <img src="docs/assets/team_auto_review_flow.svg" alt="jjdr Team Auto-Review Architecture Flow" width="100%" />
  </div>
  <p align="right">
    <a href="docs/TEAM_REVIEW_QUICKSTART.md"><strong>팀원 3분 따라하기 퀵스타트 가이드 (캡쳐 포함) &rarr;</strong></a>
    &nbsp;&middot;&nbsp;
    <a href="docs/team_auto_review_guide_2026-11-27.md">상세 운영 핸드북 &rarr;</a>
  </p>
</details>

<br />

---

### 06 / BUILT-IN CODE INTELLIGENCE
#### 에디터를 열지 않고도 탐색하고, 점프하고, 문서를 읽습니다

AI가 수정한 코드를 확인하려고 매번 무거운 IDE로 전환할 필요가 없습니다.

- **초고속 파일 & 전체 텍스트 검색** — `Ctrl+P`(Rust 백그라운드 인덱스 기반 Fuzzy · Glob · Regex)와 `Ctrl+Shift+F`(비동기 `git grep` + 가상 스크롤)로 수천 건의 결과도 60fps로 탐색합니다.
- **tree-sitter AST 심볼 점프** — 내장 코드 뷰어에서 `Ctrl+Click`으로 함수·타입 정의로 즉시 점프하고, 탐색 히스토리 뒤로/앞으로 이동을 지원합니다.
- **Markdown & Mermaid 뷰어** — GFM 마크다운, KaTeX 수식, 로컬 이미지, Mermaid 다이어그램(라이트박스 확대 포함)을 앱 안에서 바로 렌더링합니다.

<div align="center">
  <img src="docs/assets/feature-code-viewer.png" alt="jjdr Built-in Code Viewer and Quick Search" width="100%" />
  <sub>Code Intelligence — <code>Ctrl+P</code> 빠른 파일 검색, <code>Ctrl+Shift+F</code> 전체 텍스트 검색, AST 심볼 점프 &amp; Markdown 뷰어 (<code>S7-1</code> ~ <code>S7-5</code>)</sub>
</div>

<br />

---

## Engineered for Endurance

하루 종일 켜두고 수십 개의 AI 세션을 굴려도 느려지지 않도록, 설계 단계부터 성능 계약을 테스트로 강제합니다.

<table>
  <tr>
    <td width="50%" valign="top">
      <strong>Lossless Session Persistence</strong><br /><br />
      모든 AI CLI는 <code>herdr-core</code> 위에서 <code>outlive_parent</code> 모드로 실행됩니다. <code>jjdr</code>를 닫거나 업데이트로 재시작해도 백그라운드 작업은 끊기지 않으며, 재실행 시 스냅샷으로 무손실 복원됩니다.
    </td>
    <td width="50%" valign="top">
      <strong>Zero-Blur &amp; Isolated Subscriptions</strong><br /><br />
      GPU 부하를 유발하는 <code>backdrop-blur</code>를 전면 금지하고, Web Worker 델타 파이프라인과 Atomic 셀렉터 구독 격리로 초당 수십 회의 터미널 출력에도 60fps를 유지합니다.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <strong>Intelligent Power Saving</strong><br /><br />
      창 숨김, 모니터 OFF, 화면 잠금, 5분 AFK를 감지하면 폴링 주기를 완화하고 애니메이션·캔버스·오디오를 즉시 정지합니다. 보조 오버레이 WebView2도 유휴 5분 후 자동 해제됩니다.
    </td>
    <td width="50%" valign="top">
      <strong>4 Themes &amp; Keyboard-First UX</strong><br /><br />
      <code>Aurora Dusk</code> · <code>Warm Lounge</code> · <code>Nordic Mist</code> · <code>Botanical Slate</code> 4종 테마와 UI 배율 조절(<code>Ctrl+=/-/0</code>), 18단계 <code>Escape</code> 캐스케이드, 한글 IME 안전 단축키를 제공합니다.
    </td>
  </tr>
</table>

<br />

---

<a id="getting-started"></a>

## Getting Started

### 1. Install `herdr-core` (Required)

`jjdr`는 백그라운드 터미널 데몬인 `herdr-core` (`hc` CLI) 위에서 동작합니다. 먼저 `herdr`를 설치해 주세요.

- Website: https://herdr.dev
- Repository: https://github.com/herdrdev/herdr-core

### 2. Install `jjdr`

[GitHub Releases](https://github.com/sindng-ui/jjdr/releases/latest)에서 최신 Windows 인스톨러(`.exe` 또는 `.msi`)를 내려받아 설치합니다.  
설치 이후에는 앱 내부 자동 업데이터가 새 릴리즈를 감지해 원클릭 패시브 업그레이드를 지원합니다.

### Build from Source

```bash
npm install
npm run tauri:dev      # Development
npm run tauri:build    # Production build (.exe / .msi)
npm run check:perf     # Performance contract tests
npm run check:map      # Architecture map integrity check
```

<br />

---

<a id="essential-shortcuts"></a>

## Essential Shortcuts

모든 전역 `Ctrl` 단축키는 한글 IME 상태와 무관하게 동작합니다. 전체 18단계 `Escape` 캐스케이드 및 상세 규격은 [INTERACTION_AND_SHORTCUT_SPEC.md](docs/INTERACTION_AND_SHORTCUT_SPEC.md)에서 확인할 수 있습니다.

| Shortcut | Action |
| :--- | :--- |
| <kbd>Ctrl</kbd> + <kbd>1</kbd> / <kbd>2</kbd> / <kbd>3</kbd> / <kbd>4</kbd> | `Radar` / `Queue` / `Zen` / `Reviews` 뷰 즉시 전환 |
| <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>M</kbd> | Full ↔ Companion Rail 창 모핑 토글 |
| <kbd>Ctrl</kbd> + <kbd>N</kbd> | 다음 확인 필요 세션으로 점프 *(Zen에서는 현재 카드 보류/다음 장)* |
| <kbd>Ctrl</kbd> + <kbd>Enter</kbd> | *(Zen)* 현재 Hero Card 도장 결재 완료 후 다음 카드로 전환 |
| <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>D</kbd> | *(Zen)* Inbox ↔ Worker Dispatch 전환 |
| <kbd>Ctrl</kbd> + <kbd>`</kbd> | 우측 터미널 드로어 열기 / 닫기 |
| <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>S</kbd> / <kbd>H</kbd> | 활성 탭 세로(Vertical) / 가로(Horizontal) Shell 분할 토글 |
| <kbd>Ctrl</kbd> + <kbd>Tab</kbd> / <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>T</kbd> | 워크트리 내 탭 순환 / 새 PowerShell 탭 추가 |
| <kbd>Ctrl</kbd> + <kbd>P</kbd> / <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>F</kbd> | 빠른 파일 검색 / Workspace 전체 텍스트·정규식 검색 |
| <kbd>Ctrl</kbd> + <kbd>K</kbd> | Command Palette 열기 |
| <kbd>Alt</kbd> + <kbd>Enter</kbd> | 선택한 카드 컨텍스트 메뉴 열기 *(키보드 풀 제어)* |
| <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>Alt</kbd> + <kbd>P</kbd> | 내장 실시간 성능 프로파일러 HUD 토글 |

<br />

---

## Documentation

| Document | Description |
| :--- | :--- |
| [UI_SCENARIOS.md](docs/UI_SCENARIOS.md) | 10 Phases · 37 Scenarios (`S0-1` ~ `S9-3`) 전체 사용자 시나리오 마스터 명세서 |
| [APP_MAP.md](APP_MAP.md) | Backend(Rust) · Frontend(React) 도메인별 아키텍처 및 인터페이스 라우팅 허브 |
| [INTERACTION_AND_SHORTCUT_SPEC.md](docs/INTERACTION_AND_SHORTCUT_SPEC.md) | 전역 단축키 매트릭스, 18단계 `Escape` 캐스케이드, 포커스·IME·`z-index` 규격 |
| [PERFORMANCE_GUIDELINES.md](docs/PERFORMANCE_GUIDELINES.md) | 구독 격리, 유계 메모리, BG 절전, Zero-Blur 성능 아키텍처 및 정량 SLO |
| [TEAM_REVIEW_QUICKSTART.md](docs/TEAM_REVIEW_QUICKSTART.md) | **팀원 3분 온보딩 퀵스타트 가이드** (실화면 캡쳐 + 번호 따라하기 · 모델명 치트시트 · 주의사항) |
| [team_auto_review_guide_2026-11-27.md](docs/team_auto_review_guide_2026-11-27.md) | GitHub ETag 팀 자동 PR 리뷰 상세 설정 및 운영 핸드북 |
