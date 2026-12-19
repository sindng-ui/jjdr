# APP_MAP.md — jjdr Architecture & Interface Map (Hub)

> **jjdr** (`jj + herdr`): Tauri v2 (Rust) + React + Vite + 외부 `herdr-core` / `hc` 기반 초경량 멀티 프로젝트·Worktree AI CLI 관제탑
>
> 이 파일은 **초경량 목차 & 경로 라우팅 허브**입니다. 파일별 상세 역할·Export 인터페이스는 아래 도메인별 하위 맵(`docs/app_map/*.md`)에서 빠르고 정확하게 읽고 수정하세요.

---

## 1. 아키텍처 핵심 원칙 & 스크립트

- **실행/빌드 스크립트 (`package.json`)**: `npm run tauri:dev` (개발 실행), `npm run tauri:build` (프로덕션 릴리스 + MSI/NSIS 인스톨러 번들 빌드), `npm run test` (Vitest), `npm run check:perf` (성능 계약 가드레일 UT), `npm run check:map` (APP_MAP 링크·경로·커버리지·용량 자동 검증), `npm run test:update-mock` (로컬 E2E 업데이트 Mock 서버), `npm run release:notes` (Git 기반 What's New 릴리즈 노트 생성), `npm run build` (TypeScript + Vite 빌드).
- **성능 아키텍처 지침**: [docs/PERFORMANCE_GUIDELINES.md](docs/PERFORMANCE_GUIDELINES.md) 및 [important/performance_guidelines.md](important/performance_guidelines.md) — 구독 격리, 유계 메모리 상한, BG 절전(`data-jjdr-idle`), Zero-Blur, 900줄 상한, Worker `compute_delta`/`patch_previews` 분리 규칙을 UT로 강제.
- **UI 시나리오 & 대응 규격**: [docs/UI_SCENARIOS.md](docs/UI_SCENARIOS.md) 및 [important/ui_scenarios_guidelines.md](important/ui_scenarios_guidelines.md) (필수 동기화 지침) — 연계 대응 문서: [TEST_COVERAGE_MATRIX.md](docs/TEST_COVERAGE_MATRIX.md), [INTERACTION_AND_SHORTCUT_SPEC.md](docs/INTERACTION_AND_SHORTCUT_SPEC.md), [FAILURE_MODES_AND_RECOVERY.md](docs/FAILURE_MODES_AND_RECOVERY.md), [STATE_AND_PERSISTENCE_SCHEMA.md](docs/STATE_AND_PERSISTENCE_SCHEMA.md).
- **자동 릴리즈 CI/CD (`.github/workflows/release.yml`)**: `package.json`을 단일 버전 소스로 사용(`tauri.conf.json`과 `src-tauri/build.rs`가 직접 참조). `master`/`main` 푸시 시 `package.json` 버전 변경을 감지(또는 수동 `workflow_dispatch`)해 테스트/빌드 → `scripts/generate-release-notes.mjs`로 직전 태그 이후 실제 커밋·`CHANGELOG.md` 기반 What's New 릴리즈 노트 자동 생성 → Windows 인스톨러(`.exe`/`.msi`)를 GitHub Release(`v<version>`)로 자동 배포.
- **외부 `herdr-core` / `hc` 연동**: `hc connect` 프로세스의 `stdin/stdout` 위에서 공식 바이너리 Framed 프로토콜(`[channel u32 LE][kind u8][len u32 LE][payload]`)로 통신.
- **세션 영속성**: 모든 AI CLI는 `outlive_parent: true`, `no_parent: true`, `keep: true`로 기동하며, 앱 종료 시 `hc connect`만 Detach하여 백그라운드 세션을 유지. 재실행 시 `events.subscribe` 스냅샷 + `labels` + `cwd` 경로 매칭 + `doc.get("jjdr.*")`로 자동 복원.
- **방식 C+ (재사용 하이브리드 터미널 + 2-Stage 즉시 전환)**: 평소 관제는 DOM에 `xterm.js` 0개 + 경량 상태 카드/프리뷰로 유지하고, 드로어가 열리면 `React.lazy` 단일 `xterm.js` + WebGL 인스턴스를 유지하며 세션 전환 시 적응형 디바운스(단독 0ms/고속 55ms)·Stage 1 고속 350줄 단일 IPC detach+attach·슬롯별 독립 세대 토큰·스크롤 상단 자동 전체 히스토리 업그레이드로 <35ms 즉시 전환을 달성.
- **논블로킹 워커 구조**: Rust Tokio 워커(프로토콜 I/O, Git 병렬 워커, 16~30ms 이벤트 배치) + Frontend Web Worker(`dashboardWorker.ts`: 정렬/그룹핑/검색/Stuck 감지/커스텀 순서) + Zustand Atomic Boolean Selector + `React.memo` + Pointer Events 기반 WebView2 호환 드래그 순서 변경 + **4-Theme Floating Canvas & Squircle Zero-Blur 디자인 시스템**.

---

## 2. 빠른 경로 라우팅 (어느 파일을 고쳤을 때 어느 맵을 수정할까?)

| 수정한 소스 경로 | 열어야 할 하위 맵 |
| :--- | :--- |
| `src-tauri/src/{main,lib}.rs`, `herdr/*`, `git/*`, `store/*` (`team_settings.rs` 제외), `update/*`, 코어 `commands/*` | [docs/app_map/backend_core.md](docs/app_map/backend_core.md) |
| `src-tauri/src/gemini/*`, `commands/gemini_bridge.rs` | [docs/app_map/backend_gemini.md](docs/app_map/backend_gemini.md) |
| `src-tauri/src/symbols/*`, `commands/symbols.rs` | [docs/app_map/backend_symbols.md](docs/app_map/backend_symbols.md) |
| `src-tauri/src/team/*`, `store/team_settings.rs`, `commands/team*.rs` | [docs/app_map/backend_team.md](docs/app_map/backend_team.md) |
| `src/{main,App}.tsx`, `index.css`, `types/*`, `services/*`, `workers/*`, `store/*`, 공용 `hooks/*`, 공용 `utils/*`, `components/{layout,shared,overlay}/*` | [docs/app_map/frontend_core.md](docs/app_map/frontend_core.md) |
| `src/components/{board,attention,terminal}/*`, `services/tauriAttachBridge.ts`, `hooks/{useXterm*,useDrawer*}.ts`, `utils/xterm*.ts` | [docs/app_map/frontend_views.md](docs/app_map/frontend_views.md) |
| `src/components/zen/*` (`Zen*Review*` 제외), `hooks/{useZen*,useCosmosStageMotion}.ts`, `utils/{zen*,workerPersona}.ts` (`zenReviews.ts` 제외), `styles/zenMode.css` | [docs/app_map/frontend_zen.md](docs/app_map/frontend_zen.md) |
| `src/components/modals/*` (`settings/Team*` 제외), `utils/{markdown*,codeHighlighter,symbolClickTarget}.ts`, `hooks/useCodeNavigationHistory.ts`, `styles/{githubMarkdown,codeViewer}.css` | [docs/app_map/frontend_modals_viewers.md](docs/app_map/frontend_modals_viewers.md) |
| `src/components/team/*`, `src/components/reviewOnly/*`, `store/reviewOnlyUiStore.ts`, `services/tauriReviewOnlyBridge.ts`, `components/zen/Zen*Review*.tsx`, `components/modals/settings/Team*.tsx`, `hooks/useTrackBPrDetector.ts`, `utils/{teamSettings,teamReviews,zenReviews,reviewOnlyLayout,commentFixCopy}.ts` | [docs/app_map/frontend_team.md](docs/app_map/frontend_team.md) |
| `scripts/*`, `.antigravityignore`, CI/CD | 이 파일 (`APP_MAP.md`) 하단 **섹션 4** |

---

## 3. 도메인별 아키텍처 맵 인덱스

### Backend (`src-tauri/src/`)

| 하위 맵 | 담당 영역 | 핵심 키워드 |
| :--- | :--- | :--- |
| [backend_core.md](docs/app_map/backend_core.md) | 앱 진입점, `herdr-core`, Git/Worktree, 스토어/파일인덱스/오버레이/창경계, 업데이터, 핵심 IPC | `HerdrClient`, `TerminalStateHub`, `AttachManager`, `FileIndexStore`, `PersistenceStore`, `UpdateCheckResult` |
| [backend_gemini.md](docs/app_map/backend_gemini.md) | 내장 Gemini CLI UDP 상태 브릿지, 3-이벤트 훅 인스톨러, Layer-2 화면 파서, 상태 머신 | `GeminiStateEngine`, `GeminiBridgeRuntime`, `compute_stable_screen_fingerprint`, `analyze_gemini_screen` |
| [backend_symbols.md](docs/app_map/backend_symbols.md) | 코드뷰어 `tree-sitter` 0.25 AST 심볼 점프 엔진, 디스크 캐시, 휴리스틱 랭킹 | `SymbolIndexStore`, `CompactSymbol`, `ReusableSymbolParser`, `rank_and_finalize`, `resolve_include_file` |
| [backend_team.md](docs/app_map/backend_team.md) | GitHub/GHE ETag 폴러, PR 마커 v2(리뷰어별 모델 등급), 3-Tier(고급/중급/하급 Fallback) 라우팅, 자동 리뷰 오케스트레이터·모니터·복구 | `GithubReviewPoller`, `AutoReviewOrchestrator`, `AutoReviewJobStore`, `JjdrReviewMarker`, `ReviewModelTier`, `resolve_worker_spec_for_tier`, `resolve_fallback_worker_spec` |

### Frontend (`src/`)

| 하위 맵 | 담당 영역 | 핵심 키워드 |
| :--- | :--- | :--- |
| [frontend_core.md](docs/app_map/frontend_core.md) | 진입점, 도메인 타입, Tauri 브릿지, Web Worker, Zustand 스토어, 공용 훅/유틸, 레이아웃·HUD | `useAppStore`, `useUiStore`, `useHerdrSync`, `useXtermSession`, `dashboardLogic`, `TopStatusBar`, `BgOverlayToast` |
| [frontend_views.md](docs/app_map/frontend_views.md) | Radar v2 2-Pane 보드(`Ctrl+1`), Attention Queue(`Ctrl+2`), 우측 하이브리드·탭별 상하 분할 XTerm 터미널 드로어 | `RadarBoardView`, `RadarProjectDock`, `RadarProjectNest`, `RadarWorktreeRow`, `RadarGlanceStage`, `AttentionBoard`, `AttachedTerminalDrawer`, `SplitShellPane` |
| [frontend_zen.md](docs/app_map/frontend_zen.md) | Zen(놈팽이) 모드(`Ctrl+3`) Inbox/Dispatch, 몬스터 페르소나, 2D 픽셀/사진 배경 & Chill 사운드, Recap | `ZenModeView`, `ZenHeroCard`, `ZenDispatchView`, `ZenChillBackdropCanvas`, `ChillSoundscapeEngine`, `ZenRecapModal` |
| [frontend_modals_viewers.md](docs/app_map/frontend_modals_viewers.md) | 검색/팔레트/프로젝트/Worktree/Diff/업데이트 모달, 내장 Markdown·Code 뷰어, 일반/외관/브릿지 설정 | `QuickFileModal`, `WorkspaceSearchModal`, `MarkdownViewerModal`, `CodeViewerModal`, `SettingsModal`, `UpdateModal` |
| [frontend_team.md](docs/app_map/frontend_team.md) | GitHub 자동 리뷰 프론트엔드 훅/유틸, 리뷰어별 3-Tier 피커, Zen `Reviews` 대시보드·풀-폭 세부 설정 워크스페이스, **리뷰 전용 Partial 모드(`ReviewOnlyAppShell`, Dock-Aware 터미널 인스펙터, Zero-Project 설정)**, Settings 연결 탭 | `ZenReviewsView`, `ZenReviewSettingsWorkspace`, `ReviewOnlyAppShell`, `ReviewTerminalInspector`, `ReviewerPickerModal`, `ManualPrReviewModal`, `TeamOrchestrationSettingsTab`, `useTrackBPrDetector` |

---

## 4. Scripts & Config

| 파일 | 역할 | 주요 인터페이스 / Export |
| :--- | :--- | :--- |
| `scripts/check-app-map.mjs` | `APP_MAP.md` 및 `docs/app_map/*.md`의 링크·중복·유령 경로·누락 소스 파일·용량/줄 수 상한을 0-dependency로 즉시 검증 (`npm run check:map`) | `extractTableFilePaths`, `extractRelativeLinks`, `isIgnoredSourceFile`, `validateAppMap` |
| `scripts/mock-update-server.mjs` | 로컬 E2E 업데이트 테스트용 Mock GitHub Releases API + 청크 스트리밍 인스톨러 서버 (`npm run test:update-mock`) | CLI (`--port`, `--version`, `--size-mb`, `--fail-download`, `--status`) |
| `scripts/generate-release-notes.mjs` | 직전 `v*` 태그~`HEAD` 커밋 자동 분류(`feat`/`fix`/`perf`/일반) + 커밋 본문 불릿 + `CHANGELOG.md` 우선 반영 + `GITHUB_OUTPUT` 멀티라인 안전 기록 릴리즈 노트 생성기 (`npm run release:notes`) | `extractChangelogSection`, `parseGitLogOutput`, `classifyCommit`, `buildReleaseNotesMarkdown`, `findPreviousReleaseTag`, `collectCommitsSinceTag` |
| `scripts/generate-latest-manifest.mjs` | CI 릴리즈 빌드 산출물(`.exe`/`.msi`)과 What's New로 Rate-Limit-Free CDN 피드(`latest.json`)를 생성해 GitHub Release Asset으로 첨부하는 스크립트 | `collectInstallerAssets`, `buildLatestManifest` |
| `scripts/archive-old-plans.mjs` | `docs/` 루트에서 7일 경과한 `*plan*.md` 문서를 `docs/history/`로 자동 이관하는 정리 스크립트 (`npm run docs:archive`, `--dry-run` 지원) | `isPlanMarkdownFile`, `parsePlanDateMs`, `findArchivablePlanFiles`, `archiveOldPlans` |
| `.antigravityignore` | 에이전트 컨텍스트 절감용 무시 규칙 (`dist/`, `target/`, `node_modules/`, `.git/`, `*.log`, `*.db`, 대용량 락파일 제외) | ignore rules |
| `.agents/skills/final-check/SKILL.md` | `"최종 점검 해줘"` 트리거 성능(Re-render·Memory·CPU)·리그레션 4축 감사 스킬 | `final-check` |

---

## 5. 유지보수 규칙

1. **단일 허브 원칙**: 코드/UI를 추가·수정·삭제할 때는 **이 파일의 섹션 2 라우팅 표**를 보고 해당 하위 맵 1개만 업데이트합니다. (새 도메인 맵 파일을 신설할 때만 이 허브 파일을 갱신)
2. **가벼운 크기 유지**: 루트 `APP_MAP.md`는 10KB 이하, 각 `docs/app_map/*.md` 파일은 **30KB / 150줄 이하**를 유지해 항상 1회 `read_file`로 전체 열람이 가능하도록 관리합니다.
3. **양방향 링크 유지**: 하위 맵 상단에는 항상 루트 `../../APP_MAP.md` 복귀 링크와 연관 도메인 교차 링크를 유지합니다.
