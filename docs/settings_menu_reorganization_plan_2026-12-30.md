# JJDR Settings 메뉴 재분류 및 분산 배치 구현 계획서 (2026-12-30)

> **작성일**: 2026-12-30  
> **대상**: `SettingsModal` 및 하위 설정 탭·섹션 컴포넌트 (`src/components/modals/settings/*`)  
> **호환성**: `AppSettings` 영속 JSON 스키마 및 Rust 백엔드(`src-tauri/`) 무변경 · 100% 하위 호환

---

## 1. 배경 및 목표

기존 `SettingsModal`은 4개 탭(`Appearance`, `General & HUD`, `Team Orchestration`, `Bridges & Updates`)으로 구성되어 있었으나, `General & HUD` 한 탭에 13개 항목(731줄 + 하위 섹션 5개)이 몰려 스크롤 피로도가 높고 불필요한 마운트 IPC(`inspectProjectsStorage`, `getSymbolCacheStats`)가 동시 실행되는 문제가 있었다. 또한 `Bridges & Updates`에 성격이 다른 Gemini CLI 브릿지와 앱 업데이트가 혼재되어 있었다.

이를 **3개 대분류 그룹 · 8개 세부 탭**으로 재분류·분산하고, **좌측 사이드바 실시간 설정 검색 + 섹션 앵커 점프 하이라이트** 및 **미저장 변경 탭 도트 / 푸터 배지**를 함께 적용한다.

---

## 2. 신규 정보 구조 (3개 대분류 · 8개 세부 탭 · 19개 항목 1:1 매핑)

| 대분류 그룹 | 탭 ID | 탭 이름 | 서브 설명 | 배치 항목 (섹션 앵커 ID) |
| :--- | :--- | :--- | :--- | :--- |
| **화면 · 일반** | `appearance` | **Appearance** | 테마 · 레이더 · 보드 | 7종 테마 캐러셀(`#settings-theme`), Radar 좌측 트리 너비(`#settings-radar-layout`), ROOT 카드 표시 방식(`#settings-root-card`), Merge Overlap Radar 뱃지(`#settings-radar-badges`) |
| **화면 · 일반** | `general` | **General & HUD** | 앱 모드 · HUD · 알림 | 앱 동작 모드 Full/Review-Only(`#settings-app-mode`), 백그라운드 최우선 카드 HUD(`#settings-bg-overlay`), Stuck 경고 임계값·Calm OS 알림(`#settings-behavior-alerts`) |
| **AI · 협업** | `ai` | **AI & Terminal** | 프리셋 · 자동승인 · Codex | 터미널 원클릭 프롬프트 프리셋(`#settings-prompt-presets`), 자동승인 대상 범위(`#settings-auto-approve`), Codex YOLO 실행 모드(`#settings-codex-yolo`), Codex Daybreak 자동 계속(`#settings-codex-daybreak`) |
| **AI · 협업** | `bridges` | **CLI Bridges** | Gemini 상태 훅 · 진단 | Gemini CLI Status Bridge(`#settings-gemini-bridge`) |
| **AI · 협업** | `team` | **Team Reviews** | GitHub ETag · 자동 리뷰 | GitHub/GHE 연결·ETag 폴링·3-Way PC 역할·Preflight + Zen Reviews 브릿지(`#settings-team-review`) |
| **시스템 · 성능** | `storage` | **Worktree Storage** | Dev Drive · SSD · HDD | 전역 Worktree 저장 루트·실시간 검증·O(1) 용량 바·자동 리뷰 연동·HDD 저부하 Git 스캔·임시 폴더 정리·Dev Drive 팁(`#settings-worktree-storage`) |
| **시스템 · 성능** | `performance` | **Performance & Index** | 메모리 · 절전 · 심볼 | 터미널 Scrollback/Attach History·BG 절전·Low-Power UI·성능 프로파일러 HUD(`#settings-performance`), 코드뷰어 심볼 점프 인덱싱(`#settings-symbol-index`) |
| **시스템 · 성능** | `system` | **System & Updates** | 업데이트 · 세션 정리 | 앱 업데이트 Stable/Beta·정식 복귀·Skip 해제(`#settings-updates`), 전체 AI·Shell 세션 일괄 정리(`#settings-session-maintenance`) |

---

## 3. 함께 적용하는 UX · 성능 개선 사항

1. **사이드바 실시간 설정 검색 (`SettingsSidebar` + `settingsCatalog.ts`)**: 정적 메타데이터 기반 0-IPC 한/영 키워드 검색, 결과 클릭 시 해당 탭 이동 + 앵커 스크롤 + 1.4초 Zero-Blur 외곽선 하이라이트.
2. **미저장 변경 탭 도트 & 푸터 배지 (`computeUnsavedSettingsTabs`)**: `Save Settings`가 필요한 필드(`show_merge_overlap`, `app_mode`, `stuck_minutes`, `notify_on_blocked`, `bg_overlay_duration_secs`, `prompt_presets`, `codex_yolo_mode`, `worktree_root_*`, `hdd_low_io_mode`, `team` 6개 인프라 필드)만 `savedSettings` vs `draft` 비교해 변경 탭 앰버 도트 및 하단 배지 표시.
3. **온디맨드 탭 마운트 & 스크롤 리셋**: 활성 탭만 마운트해 `Worktree Storage` / `Performance & Index` / `CLI Bridges` 진입 시에만 해당 IPC 실행. 탭 전환 시 `scrollTop = 0` 자동 복원 및 중복 상단 구분선 제거.
4. **딥링크 & 검증 리다이렉트 정비**: `QuickFileModal`·`ShortcutGuideModal` → `performance#settings-symbol-index`, `AttachedTerminalDrawer` → `ai#settings-prompt-presets`, `SettingsModal` Worktree 루트 검증 오류 → `storage`.

---

## 4. 검증 게이트

- `npm run test` (`settingsCatalog.test.ts`, `useUiStore.test.ts` 포함)
- `npm run check:perf` (Zero-Blur, 900줄 상한, 구독 격리, FE↔BE 상수 일치)
- `npm run check:map` (`docs/app_map/frontend_modals_viewers.md` 150줄/30KB 이하, 누락/유령 파일 0)
- `npm run check:review` (FE + Rust 리뷰 회귀 게이트)
- `npm run build` (`tsc && vite build`)
