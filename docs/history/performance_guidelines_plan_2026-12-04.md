# JJDR 성능 지침 및 UT 가드레일 구축 계획서 (2026-12-04)

> **목적**: 최근 대규모 UI/기능 개선 및 다중 AI 장기 실행 성능 최적화 과정에서 얻은 실전 교훈을 영구 지침(일반 원칙 + 세부 규칙)으로 체계화하고, **Unit Test(성능 계약 테스트)** 로 타이트하게 강제해 향후 수정 시 성능 회귀(불필요한 리렌더링, CPU 낭비, RAM 누적, 블로킹 I/O)가 코드 수준에서 즉시 차단되도록 합니다.

---

## 1. 지침 문서 체계 및 적용 범위

1. **영구 아키텍처 지침 문서**
   - [docs/PERFORMANCE_GUIDELINES.md](file:///K:/Antigravity_Projects/gitbase/jjdr/docs/PERFORMANCE_GUIDELINES.md): 일반 성능 원칙 + jjdr 실전 교훈 기반 세부 규칙 + 위반 시 대처 체크리스트 수록.
   - [APP_MAP.md](file:///K:/Antigravity_Projects/gitbase/jjdr/APP_MAP.md): 핵심 원칙 섹션에서 지침 문서 및 `check:perf` 검증 스크립트 연결.
2. **에이전트 자동 숙지 연동 (`important/` 폴더 제안)**
   - 글로벌 규칙("새 대화/날짜 변경 시 `important/` 내 `.md` 파일 자동 숙지")을 활용해, [important/performance_guidelines.md](file:///K:/Antigravity_Projects/gitbase/jjdr/important/performance_guidelines.md)에 핵심 불변 규칙 1페이지 요약본을 배치하면 향후 어떤 작업에서도 성능 규칙을 놓치지 않게 됩니다.

---

## 2. 성능 지침 구성안 (일반 원칙 + jjdr 세부 교훈)

### A. 일반 성능 지침 (5대 원칙)
1. **Zero-Re-Render 구독 격리 원칙**:
   - UI 뷰/카드 컴포넌트는 전역 컬렉션(`allSessions`, `terminals`, `previews`, `worktreesByProject`)을 통째로 구독하지 않는다.
   - `useShallow` 원자적 셀렉터, O(1) 해시 인덱스 조회(`terminals[addr]`), 또는 경량 시그니처 문자열(`id|counts`)로 구독 범위를 제한한다.
   - 60fps 드래그·틸트·스크롤 제스처는 React `useState` 대신 `ref` + 직접 DOM 스타일 변경(`transform`, `opacity`)을 사용한다.
2. **유계 메모리(Bounded Memory) & 명시적 수명주기 원칙**:
   - 모든 장기 누적 맵/캐시(`Map`, `Record`, `HashMap`, 채널, ETag)는 **생성 시점부터 상한(Cap)과 Eviction/삭제 경로**를 반드시 가진다.
   - 엔티티가 제거·종료될 때 연관된 보조 맵(`ackTurns`, `ackedSnapshots`, `ETag`, 채널 맵)을 동기 정리한다.
3. **핫 패스 조기 차단(Early-Exit / Hash Dedupe) 원칙**:
   - 고빈도 루프(`preview.rs`, `applyBatch`, `saveUiState`, `poller.rs`)는 파싱·클론·JSON 직렬화·IPC 발행 전에 해시/시그니처 비교로 무변경 시 0-cost 스킵한다.
4. **백그라운드(BG) 0-Waste & 유휴 절전 원칙**:
   - 앱 비활성(`mainInBackground`) 또는 저전력 모드 시 폴링 간격 완화, rAF/Canvas 루프 정지, 무한 CSS 애니메이션 일시정지(`:root[data-jjdr-idle="true"]`)를 적용하고 포커스 복귀 시 즉시 깨운다.
5. **워커/비동기 오프로드 & 증분(Incremental) 분리 원칙**:
   - 다중 세션 계산·정렬은 Web Worker 또는 Rust `spawn_blocking`으로 오프로드한다.
   - 저빈도 구조 변경(`compute_delta`)과 고빈도 텍스트 변경(`patch_previews`)을 분리해 불필요한 전체 재계산을 방지한다.

### B. jjdr 실전 교훈 기반 세부 지침 (이번 개선에서 도출된 하드 룰)
1. **터미널 버퍼 및 WebGL 인스턴스 제한**:
   - XTerm `scrollback`: 기본 `20,000`줄 (`5,000 ~ 50,000`), Split `5,000 ~ 10,000`줄, Rust `attach` 히스토리: 기본 `10,000`줄 (`2,000 ~ 20,000`).
   - 관제 보드 DOM 내 `xterm`은 항상 `0`개, 드로어 오픈 시에만 `1(Primary) + 조건부 1(Split)` 원칙 유지.
   - 프론트([performanceSettings.ts](file:///K:/Antigravity_Projects/gitbase/jjdr/src/utils/performanceSettings.ts))와 백엔드([projects.rs](file:///K:/Antigravity_Projects/gitbase/jjdr/src-tauri/src/store/projects.rs)) 상수는 항상 1:1 일치해야 한다.
2. **백엔드 프리뷰 수집 상한 & 해시 스킵**:
   - `PREVIEW_READ_LINES <= 150` (현재 `120`) 유지.
   - `fnv1a_64` 원시 화면 해시가 동일하면 `is_urgent` 요청이라도 프리뷰 파싱·Gemini 화면 폴백을 스킵한다.
3. **종료 세션 & 채널 리소스 GC**:
   - `finished` 터미널은 `FINISHED_TERMINAL_RETENTION_MS` (5분) 경과 후 `terminals`/`previews`/`gemini_state`에서 제거한다.
   - `AttachManager` 채널 맵 3종(`streams`, `resize_flags`, `last_enter_at`)은 `detach_terminal`과 스트림 종료 경로 양쪽에서 반드시 `cleanup_channel_maps`로 해제한다.
4. **GitHub Poller & Git 리프레시 절제**:
   - 리뷰·이슈 코멘트 캐시는 `LruPrListCache`로 상한(`256`/`128`) 관리하고, Eviction 시 매칭 ETag를 `GithubApiClient`에서 동기 제거해 304 미스를 차단한다.
   - `jjdr:team-authored-changed` 등 이벤트는 실제 변경(`authored_changed`)이 있을 때만 발행한다.
   - `scheduleWorktreesRefresh` 쿨다운(`12s`) 및 `saveUiState` 디바운스(`2,000ms` + JSON 시그니처 중복 차단)를 우회하지 않는다.
5. **Zero-Blur & CSS Idle 연동**:
   - `backdrop-blur`, `filter: blur()` 사용 전면 금지.
   - 무한 반복 CSS 애니메이션(`@keyframes`)은 반드시 `:root[data-jjdr-idle="true"]` 일시정지 대상에 포함한다.
6. **파일 크기 상한 (< 900줄)**:
   - 모든 소스 파일은 `900`줄 이하로 유지한다. (현재 [ZenModeView.tsx](file:///K:/Antigravity_Projects/gitbase/jjdr/src/components/zen/ZenModeView.tsx)가 **898줄**로 한계에 근접하므로 선제 분리 권장)

---

## 3. UT로 타이트한 기준 강제하기 (Performance Contract Test Suite)

구두 지침만으로는 시간이 지나면 회귀가 발생하므로, **`npm run test` 및 `cargo test` 실행 시 규정을 어기면 즉시 실패(Fail)하는 4-레이어 성능 계약 UT**를 구축합니다.

### Layer A. 정적 아키텍처 가드레일 UT (`src/utils/performanceContracts.test.ts` 신설)
Vitest에서 실제 `src/` 및 `src-tauri/src/` 소스를 스캔해 위반 시 즉시 실패:
1. **Zero-Blur 0건 강제**: `src/**/*.{css,tsx,ts}` 내 `backdrop-blur` 및 `filter:\s*blur\(` 0건 단언.
2. **소스 파일 900줄 상한 강제**: `src/**/*.{ts,tsx,css}`, `src-tauri/src/**/*.rs` 전체 파일이 `<= 900`줄임을 단언.
3. **UI 컴포넌트 전역 컬렉션 직접 구독 금지**:
   - 상시 마운트 UI 영역(`src/components/{board,attention,terminal,layout,shared,zen}/**/*.tsx`)에서 `useAppStore`를 통한 `s.computed.allSessions`, `s.terminals`, `s.previews` 비-원자 직접 구독 **0건** 단언.
   - *(선제 조치)* 현재 유일한 잔여 사례인 [ZenDispatchView.tsx](file:///K:/Antigravity_Projects/gitbase/jjdr/src/components/zen/ZenDispatchView.tsx) 46~47행(`s.terminals`, `s.previews` 직접 구독)을 훅/원자 셀렉터로 분리해 완전 0건을 달성합니다.
   - 모달 등 지연/조건부 컴포넌트(`CommandPalette`, `LaunchSessionModal`, `QuickFileModal`, `WorkspaceSearchModal` 등)는 허용 목록(Allowlist) 상한 래칫을 걸어 신규 비-원자 구독 증가를 차단합니다.
4. **고빈도 성능 설정 상수 FE ↔ BE 패리티 & 하드코딩 금지**:
   - `src/utils/performanceSettings.ts`와 `src-tauri/src/store/projects.rs`의 Scrollback(`20_000`, `5_000..50_000`) 및 Attach History(`10_000`, `2_000..20_000`) 상수가 정확히 일치함을 검증.
   - `useXtermSession.ts`, `attach.rs` 등에 `scrollback: 100000` 같은 하드코딩 수치 재유입 차단.
5. **무한 CSS 애니메이션 Idle 정지 커버리지 검증**:
   - `index.css` / `zenMode.css` 내 `animation: ... infinite` 클래스가 `[data-jjdr-idle="true"]` `animation-play-state: paused` 블록에 누락 없이 포함되는지 검증.

### Layer B. 런타임 참조 안정성 & 연산 시간 예산 UT
1. **`dashboardIncremental.test.ts` & `reconcileDashboard.test.ts` 확장**:
   - **다중 AI 50세션 스트레스 시나리오**: 50세션(5프로젝트 × 10Worktree) 중 1개 세션만 `previewLines` 변경 시 `patch_previews` 실행 후 **나머지 49개 세션, 미변경 `MatrixWorktreeCell`, `MatrixProjectLane`, `counts`, `globalCounts`, `groups` 객체 참조가 100% 동일(`toBe`)** 함을 단언.
   - 동일 상태 재입력 시 `reconcileDashboardResult` 전체 최상위 참조 불변(`toBe`) 단언.
   - 합리적인 마이크로벤치 상한(예: 50세션 `patch_previews` <= 25ms, `computeDashboard` <= 100ms — CI 환경 변동을 고려하되 O(N²) 회귀를 탐지).
2. **`useAppStore.test.ts` 확장**:
   - 빈 `applyBatch` 또는 동일 `health` 전달 시 `terminals`/`previews`/`health` 참조 불변(`toBe`) 단언.
   - 무변경 `mergeWorktreeMeta` 호출 시 `worktreeMeta` 참조 불변(`toBe`) 단언.

### Layer C. 장기 실행 메모리 상한 & GC 불변성 UT (Frontend + Backend)
1. **Frontend 장기 누적 시뮬레이션 UT (`useAppStore.test.ts`, `useUiStore.test.ts`)**:
   - 500사이클 연속 세션 생성→Ack→제거 후 `ackTurns <= 300`, `ackedSnapshots` 고아 0건, `autoMissionByWorktree <= 150`, `zenRecentAckedAt/zenDismissedStamps/lastSessionByCardKey <= 200` 유지 검증.
2. **Rust `herdr::events::tests` 보강**:
   - `finished` + `finished_ms <= now - FINISHED_TERMINAL_RETENTION_MS` 터미널이 `sync` 정리 로직에서 `terminals`/`previews`/`gemini_state`로부터 제거되고 `removed_terminals`에 포함됨을 검증.
   - `main_in_background` 상태 전환 및 `bg_wake_notify` 즉시 깨움 불변성 검증.
3. **Rust `commands::attach::tests` 신설**:
   - `AttachManager::cleanup_channel_maps` 실행 시 `streams`, `resize_flags`, `last_enter_at` 3종 맵이 예외 없이 모두 `0`으로 정리됨을 검증.

### Layer D. 통합 검증 스크립트 & 문서 최신화
- `package.json`에 `"check:perf": "vitest run src/utils/performanceContracts.test.ts src/workers/dashboardIncremental.test.ts src/utils/reconcileDashboard.test.ts src/utils/performanceSettings.test.ts"` 스크립트 추가 제안.
- `APP_MAP.md` 및 `docs/app_map/frontend_core.md`에 신규 파일(`performanceContracts.test.ts` 등)과 지침 문서 링크 반영 후 `npm run check:map` 통과.

---

## 4. 구현 전 제안 아이디어 (선택 적용 가능)

형님, 규정을 도입하기 직전에 아래 4가지를 함께 진행하면 훨씬 탄탄해집니다:
1. **`ZenModeView.tsx` (현재 898줄) 선제 분리**: 900줄 가드레일 UT를 넣으면 2줄만 추가돼도 실패하므로, `ZenModeView.tsx`에서 상단 바/사운드/단축키 핸들러 일부를 소형 훅(예: `useZenInboxActions.ts`)으로 분리해 ~700줄 이하 여유를 먼저 확보하는 것을 권장합니다.
2. **`ZenDispatchView.tsx` (46~47행) 잔여 비-원자 구독 제거**: 지금 `terminals`/`previews` 전체를 구독 중인 유일한 상시/탭 컴포넌트이므로, 선택된 프로젝트/일꾼 기준으로 구독을 격리해 UI 컴포넌트 비-원자 구독 **완전 0건** 기준을 즉시 만족시키는 것을 권장합니다.
3. **`important/performance_guidelines.md` 동시 생성**: 글로벌 규칙상 새 대화/날짜 변경 시 자동 참조되는 `important/` 폴더에도 핵심 요약 지침을 배치해 에이전트 망각을 원천 차단합니다.
4. **`.github/workflows/release.yml` 내 `check:map` + `test` + `cargo test` 확인**: 이미 릴리즈 파이프라인에 테스트가 포함되어 있는지 점검하고 누락된 계약 테스트가 자동 실행되게 연동합니다.

---

## 5. 실행 순서 (Proceed 승인 후 진행)
1. *(선택/권장)* `ZenModeView.tsx` 경량 훅 분리(< 750줄) 및 `ZenDispatchView.tsx` 구독 격리
2. `docs/PERFORMANCE_GUIDELINES.md` 및 `important/performance_guidelines.md` 작성, `APP_MAP.md` 연결
3. Layer A 정적 계약 UT (`src/utils/performanceContracts.test.ts`) 및 Layer B 런타임 참조/예산 UT 작성
4. Layer C Rust 백엔드 계약 UT (`events.rs`, `attach.rs`) 및 FE 장기 누적 UT 보강
5. `package.json` `check:perf` 추가 및 전체 검증(`npm run test`, `npm run check:perf`, `npm run build`, `cargo test`, `npm run check:map`) 실행 및 결과서(`docs/test_results_2026-12-04_perf_guidelines.txt`) 기록
