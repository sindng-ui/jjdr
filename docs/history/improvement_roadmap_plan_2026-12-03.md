# jjdr 통합 개선 로드맵 및 순차 개발 계획 (2026-12-03 · 최종 확정안)

형님께서 요청하신 **5개 영역 16개 이슈·개선 항목**과 **확정 피드백(확인 포인트 1~4 + 추가 아이디어 채택 3건)**을 모두 반영해 **5개 Phase 순차 개발 로드맵**으로 확정한 구현 계획서입니다.

> [!IMPORTANT]
> **형님 확정 반영 사항**:
> 1. **Pre-defined Prompt (`Item 2-2`)**: 기존 방식(`Settings > 일반 & HUD` + 우측 터미널 상단 원클릭 프리셋 바) 그대로 부활하되, 기존 동작 불량 원인(`force: false` 거부, Claude/Gemini TUI 브래킷 페이스트·Enter 타이밍 등)을 근본 수정하고 실제 전송 동작까지 철저히 검증.
> 2. **리뷰 코멘트 알림 (`Item 3-2`)**: 포그라운드=최상단 팝업(`z-[100]`), 백그라운드=최상단 팝업 대기 + (ON인) HUD 오버레이 & OS Noti 발송. 팝업에 **`[PR 열기]` + `[AI에게 수정 지시 전달]`** 버튼 포함.
> 3. **Time to Chill 워킹 몬스터 (`Item 5-1`)**: 배경 설정의 **몬스터 토글 옵션 자체 제거** (기존 기본 앰비언트 몬스터 항상 표시 + working 중인 작업의 할당 몬스터 추가 등장). 호버 툴팁/클릭 점프는 미포함.
> 4. **채택된 추가 기능 통합**:
>    - `Item 1-2`: 터미널 헤더 **비상 `화면 복구(Force Refresh)` 원클릭 버튼** 추가
>    - `Item 2-4`: `TopStatusBar` **UI 배율 리셋 칩** (100% 아닐 때만 표시, 클릭 시 100% 복귀) 추가
>    - `Item 3-2`: 리뷰 코멘트 팝업 **`[PR 열기]` + `[AI에게 수정 지시 전달]`** 버튼 추가

---

## 0. 전체 개발 순서 요약 (의존성 & 그룹핑 로드맵)

```mermaid
flowchart LR
    P1["Phase 1 (P0)<br/>창·터미널 안정성<br/>+ Force Refresh + 스크롤백"] --> P2["Phase 2 (Infra)<br/>가로분할 · 프리셋 부활<br/>· HUD타이머 · UI줌+칩"]
    P2 --> P3["Phase 3 (Team)<br/>My Open PRs · 최상단팝업/Noti<br/>· 즉시 재리뷰 · 선택창"]
    P3 --> P4["Phase 4 (Radar)<br/>드래그 정렬 · 신규상단<br/>· Ctrl+N 강조 · 편집UX"]
    P4 --> P5["Phase 5 (Zen & QA)<br/>Chill 워킹몬스터(토글제거)<br/>· 성능/맵/문서 정리"]
```

| Phase | 주제 | 포함 Item (순차) | 묶은 이유 & 선행 의존성 |
| :--- | :--- | :--- | :--- |
| **Phase 1** | **치명적 오류 해결 & 터미널 파이프라인 강화 (P0)** | `1-1` 듀얼모니터 클릭 차단 해결<br>`1-2` Claude CLI 빈 화면 해결 + **Force Refresh 버튼**<br>`1-3` AI CLI 스크롤백 대폭 확대 | 앱 사용 자체를 막는 P0 결함 최우선 해소. `1-2`와 `1-3`은 동일한 3개 코어 파일(`useXtermSession.ts`, `attach.rs`, `herdr/client.rs`)을 공유하며, `1-2`의 `early_frames` 해제가 `1-3`의 필수 전제. |
| **Phase 2** | **터미널 확장 & 전역 설정 인프라** | `2-1` 우측 Pane 가로 Shell 펼치기<br>`2-2` Pre-defined Prompt 부활 + 전송 신뢰성 수정<br>`2-3` HUD(Noti) 표시 시간 설정 (5~3600s)<br>`2-4` UI 확대/축소 (`Ctrl +`/`-`/`0`) + **상단 배율 리셋 칩** | `AttachedTerminalDrawer` / `AppSettings` / `GeneralSettingsTab` / `useGlobalShortcuts` 코어 공유. **`2-3`은 Phase 3 리뷰 코멘트 HUD 알림의 선행 인프라.** |
| **Phase 3** | **자동 리뷰 E2E 왕복 루프 완성** | `3-1` My Open PRs 간헐적 누락 근본 해결<br>`3-2` 리뷰 코멘트 최상단 팝업(`PR 열기`+`AI 수정 지시`) + HUD/OS Noti<br>`3-3` 도장 전 즉시 재-리뷰 착수 (도장 시 삭제 유지)<br>`3-4` 리뷰어 선택창 세로 높이 적정화 | `요청 → My Open PRs 안정 표시(3-1) → 코멘트 도착 알림 & 수정 지시(3-2) → 즉시 재-리뷰(3-3) → 도장 시 worktree 정리`의 단일 E2E 사이클. |
| **Phase 4** | **Radar 모드 조작성 & Worktree UX** | `4-1` 마우스 드래그로 프로젝트 순서 변경<br>`4-2` 신규 Worktree 상태 우선순위 내 상단 고정<br>`4-3` `Ctrl+N` 점프 가능 카드 강력한 상태 표시<br>`4-4` Worktree 편집 시 기존 이름 채워진 채 수정 | `dashboardLogic` / `RadarBoardView` / `RadarProjectNest` / `RadarWorktreeRow` / `WorktreeModal` 도메인 집중 개선. |
| **Phase 5** | **Zen 모드 비주얼 확장 & 아키텍처 마무리** | `5-1` Time to Chill 몬스터 토글 제거(기본 항상 표시) + Working 할당 몬스터 추가<br>`5-2` 성능/Zero-Blur 최종 감사, `APP_MAP` 동기화, 7일 경과 plan 아카이브 | 독립적 비주얼 피날레 + 전체 회귀 검증 및 900줄/맵/문서 정리. |

---

## Phase 1: 치명적 오류 해결 & 터미널 파이프라인 강화 (P0)

### Item 1-1. 듀얼 모니터 전체화면 시 타 모니터 마우스 클릭 불가 해결
- **원인 분석**:
  1. **DWM Exclusive Fullscreen 승격 트랩 (최유력)**: `decorations: false` 상태에서 작업표시줄 없는 보조 모니터/자동숨김 시 `rcWork == rcMonitor`가 되어 100% 크기 최대화 시 Windows DWM이 프레임리스 WebView2를 Exclusive Fullscreen으로 승격 → 타 모니터 클릭 차단, 최소화(`IsIconic`) 시 해제.
  2. **`WM_GETMINMAXINFO` 미완성**: `window_bounds.rs:111-136`에서 `pt_max_track_size` 미갱신 및 `return 0` 미반환.
  3. **마우스 캡처 해제 데드락**: `lib.rs:135-138`의 `release_stuck_mouse_capture()`가 `Focused(false)`에서만 호출되어 캡처가 걸린 상태에서는 실행 자체가 불가.
- **구현 계획**:
  - `src-tauri/src/store/window_bounds.rs` & `src-tauri/src/commands/window_bounds.rs`:
    - `rcWork == rcMonitor`인 모니터에서 최대화 시 `max_height`를 `1px` 축소해 DWM Exclusive Fullscreen 승격 원천 차단.
    - `WM_GETMINMAXINFO`에서 `pt_max_track_size`까지 동기화하고 `0` 반환.
    - `WM_ACTIVATE(WA_INACTIVE)`, `WM_CANCELMODE`, `WM_SYSCOMMAND(SC_MAXIMIZE/SC_RESTORE)`에서 `ReleaseCapture()` 방어 호출 추가.
  - `src-tauri/src/commands/overlay.rs`: `SetWindowLongW(GWL_EXSTYLE, ...)` 직후 `SetWindowPos(..., SWP_FRAMECHANGED)` 호출 보강.
- **검증**: 듀얼 모니터(보조모니터 작업표시줄 없음/자동숨김 포함) 최대화 상태 타 모니터 클릭·포커스 전환 테스트 + Rust 단위 테스트.

### Item 1-2. 우측 Pane Claude CLI 빈 화면 근본 해결 + 비상 `화면 복구(Force Refresh)` 버튼
- **원인 분석 (5가지 실패 모드)**:
  1. **WebGL Context Loss 복구 누락** (`useXtermSession.ts:261-267`): `webgl.dispose()` 후 `term.refresh` + `fitNow()` 누락.
  2. **`rAF` + `document.hidden` 쓰기 큐 & 크레딧 데드락** (`useXtermSession.ts:162-175`, `attach.rs:306-322`): `rAF` 예약 직후 최소화/백그라운드 전환 시 `flushWriteQueue` → `ackTerminalBytes` → `Frame::credit` 체인 영구 정지.
  3. **`stream_herdr` 단절 시 `self.conn` 미해제 & 영구 불능** (`herdr/client.rs:310-325`, `attach.rs:184-201`): reader 종료 시 `conn = None` 미처리 + `Timeout`/`Io` 시 재연결 미시도.
  4. **Zero-dimension `fit()` 무가드** (`useXtermSession.ts:664-672`): `connectStream`의 `fit()`에 `>= 40px` 가드 누락.
  5. **`early_frames` 1024 캡 & `early.closed` 채널 ID 재사용 드롭** (`herdr/client.rs:297-306, 420-432`).
- **구현 계획**:
  - `src/hooks/useXtermSession.ts`:
    - `onContextLoss` 시 DOM 폴백 전환 + `rAF`로 `term.refresh(0, term.rows - 1)` + `fitNow()` 강제 실행.
    - `visibilitychange` 리스너로 `hidden` 시 `rAF → setTimeout` 전환, `visible` 복귀 시 즉시 잔여 큐 flush + `term.refresh` + `fitNow()`.
    - `connectStream` `fit()`에 `>= 40px` 가드, 150ms reset 타이머를 500ms로 완화, `live` 세션의 비정상 `jjdr:term-closed` 시 지수 백오프 최대 2회 자동 재-attach.
    - **`forceRefresh()` 핸들 노출**: WebGL 재초기화 + `term.reset()` + `re-attach` + `fitNow()`를 원클릭으로 수행.
  - `src/components/terminal/TerminalDrawerHeader.tsx` & `AttachedTerminalDrawer.tsx`:
    - 헤더 액션 영역에 컴팩트한 **`화면 복구(Force Refresh)` 아이콘 버튼** 추가 (`RotateCcw`/`RefreshCw`, 툴팁: `"터미널 화면 강제 복구"`).
  - `src-tauri/src/herdr/client.rs` & `src-tauri/src/commands/attach.rs`:
    - reader EOF/오류 시 `*self.conn.write().await = None`, `attach.rs`에서 `NotConnected | Timeout | Io` 시 `disconnect + connect_fast` 자동 재시도.
    - `early.pending` 상한을 16MB / 16,384 프레임으로 확대하고 채널 재사용 시 `early.closed` 충돌 해제.
- **검증**: 절전/최소화 복귀, 고속 출력 중 탭 전환, Force Refresh 클릭 복구, Rust/Vitest 단위 테스트.

### Item 1-3. 우측 AI CLI 스크롤백 대폭 확대 (≤10개 세션 메모리/CPU 최적화)
- **정량 설계**: 단일 Primary `xterm.js` 인스턴스 재사용 구조로 AI CLI 10개여도 xterm RAM은 1개분 고정(50,000줄 ≈ ~110MB, O(1) append로 CPU 영향 없음). 탭 전환 Replay 지연(<250ms)을 고려해 초기 복원은 20,000줄로 균형 최적화.
- **구현 계획**:
  - `src/hooks/useXtermSession.ts`: Primary AI `scrollback: 50_000` (Split shell `15_000` 옵션화).
  - `src-tauri/src/commands/attach.rs`: `ATTACH_HISTORY_LINES: 20_000`, `INITIAL_BURST_CHUNK_LIMIT: 262_144` (256KB).
- **검증**: 20,000줄+ 세션 탭 전환 속도(<250ms), 메모리 프로파일링, 최상단 스크롤 회고 확인.

---

## Phase 2: 터미널 워크스페이스 확장 & 전역 설정 인프라

> [!NOTE]
> **900줄 방어 사전 분리**: `AttachedTerminalDrawer.tsx`(현재 807줄)가 900줄을 넘지 않도록 `TerminalPresetBar.tsx` 및 분할 레이아웃 헬퍼를 별도 모듈로 분리합니다.

### Item 2-1. 우측 Pane 가로(좌우) Shell 펼치기 추가 (세로·가로 배타적 전환)
- **구현 계획**:
  - `src/utils/terminalSplit.ts`, `src/store/uiStoreTypes.ts`, `src/store/useUiStore.ts`: `SplitDirection = "vertical" | "horizontal"`, `TabSplitEntry.direction?` (기본 `"vertical"` 하위 호환), 가로 비율 `splitHorizontalRatio`(기본 `0.55`, `0.25~0.75`, `localStorage` 영속화) 추가.
  - `src/components/terminal/AttachedTerminalDrawer.tsx`: `flex-col` ↔ `flex-row`, `height` ↔ `width`, `cursor-row-resize` ↔ `cursor-col-resize` 전환. **이미 companion Shell이 열려 있을 때 반대 방향 버튼 클릭 시 기존 Shell PTY 세션을 유지한 채 `direction`만 즉시 전환**(가로·세로 동시 불가 보장), 같은 방향 클릭 시 접기.
  - `src/components/terminal/SplitShellPane.tsx`: `direction` prop 반영(가로 시 `borderLeft`, `ChevronRight`, `Alt+←/→` 힌트, 방향 전환 시 `fitNow()`).
  - `src/components/terminal/TerminalSessionTabs.tsx`: 세로(`Rows2`) + 가로(`Columns2`) 컴팩트 토글 버튼 배치.
  - `src/utils/shortcutActions.ts`, `src/hooks/useGlobalShortcuts.ts`, `src/utils/xtermHelpers.ts`: `toggleActiveTabSplit(direction)`, 가로 분할 단축키(`Ctrl+Shift+H`), 가로 시 `Alt+←/→` 포커스 전환 지원.
- **검증**: 세로 ↔ 가로 전환 시 Shell 프로세스 유지, 양방향 리사이징 및 `FitAddon` 리플로우, `terminalSplit.test.ts` 단위 테스트.

### Item 2-2. User Pre-defined Prompt 설정 메뉴 & 터미널 원클릭 프리셋 바 부활 (+ 전송 신뢰성 수정)
- **기존 동작 불량 원인 분석**:
  - 커밋 `fa92dbc~1`의 `handleSendPreset`이 `sendTerminalText(attachedAddress, prompt, false)` (`force: false`)를 호출했습니다. `herdr-core`의 `terminal.send`는 `force: false`일 때 터미널 상태가 엄격한 idle이 아니면 전송을 거부하거나, TUI(Claude Code / Gemini CLI / Codex)에서 텍스트와 Enter가 한 덩어리로 들어갈 때 입력창에만 남고 제출이 안 되는 문제가 발생합니다.
- **구현 계획**:
  - **Backend (`src-tauri/src/store/projects.rs`)**: `PromptPreset { id, label, prompt }` 및 `AppSettings.prompt_presets` (`#[serde(default = "default_presets")]`, 기본 4종) 복원.
  - **Frontend Store (`src/types/domain.ts`, `src/store/useAppStore.ts`)**: 타입·기본값·하이드레이션 폴백 복원.
  - **Settings UI (`src/components/modals/settings/GeneralSettingsTab.tsx`)**: `"사용자 정의 프롬프트 프리셋"` 섹션 부활 (`+ 추가`, 라벨/프롬프트 편집, 삭제, 빈 항목 검증 및 저장 즉시 반영).
  - **터미널 프리셋 바 (`src/components/terminal/TerminalPresetBar.tsx` 신규 분리 + `TerminalDrawerHeader.tsx`, `AttachedTerminalDrawer.tsx`)**:
    - 드로어 헤더 하단에 원클릭 프리셋 칩 스트립 + `Edit` 버튼(설정 바로가기) 배치.
    - **전송 신뢰성 개선**: `primaryStreamAddr`에 대해 **실제 연결된 PTY 경로(`writeTerminalInput`으로 텍스트 전송 → 짧은 틱(60ms) 후 `\r` 제출, 미연결 시 `sendTerminalText(..., force: true)` + `sendTerminalKeys(["enter"])` 폴백)** + 전송 직후 터미널 포커스 & 시각 피드백(토스트/체크)으로 Claude/Gemini/Codex/Shell 어디서든 100% 확실하게 실행되도록 검증.
- **검증**: 설정 추가·수정·삭제·재실행 영속성 + Claude/Gemini/Shell 터미널에서 원클릭 클릭 시 텍스트 입력 및 실제 실행(Enter 제출)까지 end-to-end 동작 확인.

### Item 2-3. HUD(Noti) 표시 시간 설정 (5~3600초, 기본 10초)
- **구현 계획**:
  - `AppSettings.bg_overlay_duration_secs: u64` 추가 (기본 `10`, 클램프 `5..=3600`, Rust/Frontend 공통 정규화).
  - `BgOverlayPayload.duration_secs: u64` 추가 → Rust `overlay.rs` 자동 숨김 타이머, `BgOverlayToast.tsx` JS `setTimeout`, `.jjdr-overlay-countdown` 인라인 `animationDuration` 3곳의 7초 하드코딩을 모두 `payload.duration_secs`로 일원화.
  - `GeneralSettingsTab.tsx` & `SettingsModal.tsx`: HUD 카드에 표시 시간 숫자 입력(`5~3600초`) + 빠른 프리셋 칩(`5s / 10s / 30s / 60s / 5m / 1h`) 추가, `[미리보기]` 즉시 반영.
- **검증**: 5s/10s/커스텀 시간 미리보기 시 카운트다운 바와 창 닫힘 타이밍 일치 확인, 경계값 단위 테스트.

### Item 2-4. UI 확대/축소 (`Ctrl +` / `Ctrl -` / `Ctrl 0`) + 상단 배율 리셋 칩
- **구현 계획**:
  - **Backend (`src-tauri/src/commands/system.rs`, `src-tauri/src/lib.rs`)**: `set_ui_zoom(app, factor)` 추가 (`0.70 ~ 1.50` 클램프, Tauri v2 네이티브 `main.set_zoom(clamped)` 사용으로 좌표·WebGL·`FitAddon` 왜곡 0%).
  - **Frontend (`src/utils/uiZoom.ts` 신규, `useUiStore.ts`, `useGlobalShortcuts.ts`, `xtermHelpers.ts`, `App.tsx`)**:
    - `isReservedGlobalShortcut`에 `Equal`/`Minus`/`Digit0`/`NumpadAdd`/`NumpadSubtract`/`Numpad0` 등록 → 터미널 포커스 중에도 작동.
    - 10% 단위 증감(`70%~150%`), `localStorage`(`jjdr.ui_zoom_factor.v1`) 즉시 저장 & 부팅 0ms 복원, 변경 시 Toast(`"UI 배율 110%"`).
  - **상단 배율 리셋 칩 (`src/components/layout/TopStatusBar.tsx`)**:
    - 현재 배율이 `100%`가 아닐 때만 컴팩트 배율 칩(예: `110%`) 노출, 클릭 시 즉시 `100%`로 리셋(툴팁: `"클릭하여 100% 초기화 (Ctrl+0)"`).
- **검증**: 일반/터미널/모달 상태에서 단축키 동작, 상단 칩 노출/클릭 리셋, xterm `FitAddon` 리플로우, 재실행 복원 확인.

---

## Phase 3: 자동 리뷰 E2E 왕복 루프 완성

### Item 3-1. Request Review 요청 PR이 My Open PRs 아래에 가끔 없는 문제 근본 해결
- **구현 계획 (6가지 원인 일괄 제거)**:
  1. `team_author.rs` & `ReviewerPickerModal.tsx`: 요청 성공 직후 백엔드 `authored_reviews` 캐시에 즉시 optimistic upsert + `jjdr:team-authored-changed` emit + 프론트 `upsertAuthoredReview` 즉시 반영, 해당 repo `pulls` ETag 무효화 및 2.5초 후 지연 재검증 폴링 예약(GitHub read-replica 지연 방어).
  2. `useUiStore.ts` & `ReviewerPickerModal.tsx` & `ZenOutgoingReviewsColumn.tsx`: `undismissAuthoredReview(requestId)` 추가, Request Review / Re-request 시 자동 해제.
  3. `poller_classifier.rs`: `build_authored_review_entry`에서 `marker.reviewers`가 존재하면 `requested_reviewers`/`reviews`에 일시 미노출이어도 `Requested` 폴백 유지(PR 통째 드랍 방지).
  4. `poller.rs` & `github_api.rs`: `pulls_by_repo.retain` 시 탈락 repo의 `api.etags`도 함께 제거해 304 빈 배열 데드락 원천 차단.
  5. `poller.rs`: 상위 30개 Open PR 밖으로 밀린 기존 추적 authored PR에 대해 제한적 단건 `fetch_pr_detail` 보완.
  6. `team_author.rs` & `poller.rs`: 요청 대상 `norm_repo`를 런타임 `extra_watched_repos`에 등록해 `watched_repos` 불일치 해소.
- **검증**: Rust 단위 테스트(ETag 무효화, `marker.reviewers` 폴백, dismiss 해제) + 실제 Request Review 직후 My Open PRs 즉시 노출/유지 확인.

### Item 3-2. 리뷰어 코멘트 등록 시 요청자 최상단 팝업(`PR 열기` + `AI 수정 지시`) + HUD/OS Noti
- **구현 계획**:
  - **신규 코멘트 감지 (`poller.rs`, `poller_classifier.rs`, `src/hooks/useReviewCommentNotifier.ts` 신규)**:
    - 백엔드: authored `jjdr` PR에 `/pulls/{n}/reviews` 외 `/issues/{n}/comments`(ETag 캐시)도 점검해 `gh pr comment` 코멘트까지 누락 없이 감지 + 코멘트 본문 요약/URL 전달.
    - 프론트: 최초 하이드레이션 시 기존 `(repo_url, pr_number, reviewer_id, status, updated_ms)` 베이스라인 시드(부팅 스팸 방지) → 이후 신규 진입/타임스탬프 갱신 감지(재-리뷰 2차/3차 코멘트 포함).
  - **무조건 최상단 팝업 (`src/components/team/ReviewCommentAlertModal.tsx` 신규, `useUiStore.ts`, `App.tsx`, `modalGuard.ts`)**:
    - `App.tsx` 최상위 레이어 **`z-[100]`** 마운트(Zero-Blur) → jjdr 어느 화면/모달 위에 있든 무조건 최상단 노출.
    - 표시 정보: PR 번호·제목, 리뷰어 ID, 상태 배지(`Commented`/`Approved`/`Changes Requested`), 코멘트 요약/시각 + 복수 알림 큐 카운터.
    - 액션 버튼 3종:
      1. **`[PR 열기]`**: 브라우저에서 해당 PR 페이지 즉시 오픈.
      2. **`[AI에게 수정 지시 전달]`**: 해당 PR의 `head_branch`와 매칭되는 로컬 Worktree의 활성 AI CLI(없으면 해당 Worktree로 점프/터미널 오픈)로 코멘트 확인 및 수정 지시 프롬프트를 원클릭 전송! (`gh pr view` / 코멘트 요약 포함 프롬프트).
      3. **`[Reviews 보기]` / `[닫기]`**.
  - **Noti ON 연동 (형님 확정 정책)**:
    - **포그라운드(창 활성)**: 최상단 팝업만 즉시 노출.
    - **백그라운드(창 비활성/가려짐)**: 최상단 팝업 큐에 대기시키면서, `bg_overlay_enabled`가 ON이면 **Phase 2-3의 `bg_overlay_duration_secs`를 적용한 HUD 오버레이** 발송(클릭 시 jjdr 포커스), `notify_on_blocked`가 ON이면 OS 네이티브 알림(`triggerCalmNotification`) 동시 발송.
- **검증**: 부팅 시 미발화, 포그라운드=팝업만 / 백그라운드=팝업+HUD·OS Noti, `[PR 열기]` 및 `[AI에게 수정 지시 전달]` 동작 검증.

### Item 3-3. 리뷰어 코멘트 등록 후 도장 전에도 즉시 재-리뷰 시작 (도장 시 Worktree 삭제 유지)
- **구현 계획**:
  - `src-tauri/src/team/jobs.rs` & `jobs_tests.rs`: `decide_incoming_job_action`에서 `AutoReviewJobPhase::ReadyForAck`를 `Acked | Failed` 분기로 이동 → `requested_at_ms > job_req_ts` 시 `AcceptSameShaRerequest` 반환(새 SHA면 `AcceptNew`). **기존 `ReadyForAck` job 및 worktree는 절대 삭제하지 않음**(새 라운드는 별도 worktree에 격리 실행, 각 라운드 도장 `ack_auto_review_job` 시에만 해당 worktree 삭제).
  - `src-tauri/src/team/monitor.rs` & `poller.rs`: `Reviewing` 중이라도 해당 `head_sha`의 리뷰어 코멘트 등록이 확인되면 즉시 `ReadyForAck`로 전환.
  - `src-tauri/src/team/orchestrator.rs`: `requested_at_ms > 0`이면 요청자 시계 도메인 원본 유지(크로스-PC 시계 오차 차단 해소).
  - `src-tauri/src/team/manual_rereview.rs`: 수동 재-리뷰 시에도 `ReadyForAck` worktree를 도장 없이 자동 삭제하지 않도록 정책 통일.
- **검증**: `jobs_tests.rs` 단위 테스트 추가 + 1차 코멘트 → 미도장 재요청 → 2차 즉시 착수 → 개별 도장 시 각각 해당 worktree만 삭제 검증.

### Item 3-4. 리뷰어 선택창 리뷰어 리스트 세로 높이 적정화
- **구현 계획**:
  - `ReviewerCandidateList.tsx`: `max-h-[250px]`(약 4.5~5명 노출 + 스크롤) 적용.
  - `ReviewerPickerModal.tsx`: 외곽 모달 `max-h-[78vh]` 정돈 및 행 패딩 밸런스 조정.
- **검증**: 후보 3명/15명/50명 시나리오에서 모달 높이·스크롤 확인.

---

## Phase 4: Radar 모드 조작성 & Worktree UX 업그레이드

### Item 4-1. 마우스로 끌어서 프로젝트 순서 변경
- **구현 계획**:
  - `src/hooks/usePointerReorder.ts`: `itemAttribute` 옵션(프로젝트용 `"data-project-reorder-id"`) + `idsRef` 화이트리스트 필터로 하위 Worktree 행과 충돌 차단, `allowSelfButton` 옵션으로 `<button>` 자체 드래그 허용(클릭 vs 드래그는 4px 임계값 + `wasDraggingRef`로 구분).
  - `src/components/board/RadarProjectDock.tsx`: 상단 프로젝트 칩 드래그 버그 수정 및 드래그 피드백 복구.
  - `src/components/board/RadarBoardView.tsx` & `src/components/board/RadarProjectNest.tsx`: 좌측 프로젝트 Nest 헤더 드래그 순서 변경 추가(필터 활성 시에도 숨겨진 프로젝트 순서 보존 머지).
- **검증**: 상단 Dock / 좌측 Nest 드래그, 클릭과 드래그 구분, 재실행 후 순서 영속성 확인.

### Item 4-2. Worktree 신규 생성 시 상태 우선순위 내에서 상단 고정
- **구현 계획**:
  - `CreateWorktreeModal.tsx` & `useAppStore.ts`: 신규 Worktree 생성 성공 시 `worktreeOrderByProject[projectId]` 맨 앞(index 0)에 프리펜드.
  - `src/workers/dashboardLogic.ts`: `lane.cells` 정렬을 **1차 `BUCKET_RANK[topBucket]` (`needs_you → ready → running → idle`)**, **2차 `customOrder` 인덱스**로 정렬.
  - `RadarProjectNest.tsx`: 동일 `topBucket` 내 수동 드래그/키보드 스왑 정합성 보정.
- **검증**: `dashboardLogic.test.ts` 단위 테스트 추가 + AI 유/무 신규 Worktree 생성 시 해당 상태 영역 최상단 부착 확인.

### Item 4-3. `Ctrl+N` 점프 가능 상태 카드에 강력한 상태 표시 (빨간 '승인' 급 시인성)
- **구현 계획**:
  - `src/components/board/RadarWorktreeRow.tsx`:
    - `isReady`: 우측 솔리드 `--ready-fg` 알약 배지(`✓ 완료`, 4테마 고대비 다크 텍스트 `#091712`) + 좌측 `jjdr-dot-pulse` + 3px 강조 바 + 선명한 테두리/배경 (Zero-Blur).
    - 비-permission `needs_you` (`question`/`auth`/`error`): 우측 빨간 솔리드 `--action-fg` 알약(`질문`/`인증`/`오류`) 추가.
  - `RadarProjectNest.tsx` (`readyCount` & 접힌 `ROOT` 칩 강조), `RadarProjectDock.tsx` (`ready` 도트 펄스), `ExternalShellTray.tsx` (`needs_you`/`ready` 배지) 동시 보강.
- **검증**: 4개 테마(`aurora`/`lounge`/`nordic`/`botanical`)에서 상태별 시각 구분력 확인.

### Item 4-4. Worktree 카드 편집 시 기존 이름이 채워진 채 수정
- **구현 계획**:
  - `src/components/modals/EditWorktreeModal.tsx`:
    - 초기값을 `existingMeta?.display_name?.trim() || target.branch || worktreeBasename(target.worktreePath)`로 설정.
    - 저장 시 빈 문자열이거나, 별칭이 없던 카드에서 이름을 변경하지 않았거나, 최종 Git 브랜치명과 동일하면 `display_name: null` 저장(Git 브랜치 변경 시 stale alias 방지).
- **검증**: 별칭 없음/있음/부분수정/브랜치변경/비우기 5가지 케이스 확인.

---

## Phase 5: Zen 모드(Time to Chill) 비주얼 확장 & 아키텍처 마무리

> [!NOTE]
> **900줄 방어 사전 분리**: `ZenModeView.tsx`(809줄), `zenPixelScenes.ts`(834줄), `zenPixelCommon.ts`(749줄)의 900줄 초과 방지를 위해 신규 워커 픽셀 렌더러 및 슬롯 테이블을 **`src/utils/zenPixelWorkers.ts`**로 분리합니다.

### Item 5-1. Time to Chill 몬스터 토글 제거(기본 항상 표시) + Working 할당 몬스터 추가 등장
- **구현 계획**:
  - **몬스터 토글 옵션 제거 (형님 확정)**:
    - `src/components/zen/ZenChillBackdropPicker.tsx`: `몬스터` 토글 UI 제거.
    - `src/utils/zenPixelScenes.ts` & `ZenChillBackdropCanvas.tsx`: 기존 기본 앰비언트 몬스터(`coastal_train`, `alpine_chalet`, `glacier_express`)는 `config.monsters` 값과 무관하게 **항상 표시** (하위 호환을 위해 기존 저장된 `config` 파싱은 에러 없이 무시/항상 true 취급).
  - **신규 `src/utils/zenPixelWorkers.ts`**:
    - `WorkerPersona`(`palette`, `bodyType`, `eyeType`) 기반 픽셀 몬스터 + 살짝 들썩이는 작업 모션(미니 노트북/스파크) + 4개 픽셀 씬(`resort_beach` 포함)별 비충돌 전경 슬롯 좌표 테이블.
    - 기존 앰비언트 몬스터 위치·렌더링은 100% 그대로 유지하고 추가 레이어로 합성.
  - **`ZenChillBackdropCanvas.tsx` 성능 최적화**:
    - `ZenModeView.tsx`에서 `byBucket.running`을 worktree 기준 중복 제거·메모이제이션해 `workingMonsters` prop 전달.
    - 캔버스 내부 `workingMonstersRef`로 읽어 12fps 루프 재시작 0회(`!config.motion` 시 1프레임 즉시 리드로우).
    - `custom_photo` 배경 하단에도 경량 SVG `<WorkerMonsterAvatar mood="working" />` 배치 (Zero-Blur, 호버 툴팁/클릭 점프 없음).
- **검증**: 몬스터 토글 UI 제거 확인, working 0/1/3/6개 상태에서 4개 픽셀 씬 + `custom_photo` 확인, `document.hidden` 시 CPU 0% 유지 검증.

### Item 5-2. 최종 성능·코드 품질 검증 & 문서/맵 동기화
- Zero-Blur·Idle CPU wakeup 0·900줄 이하 점검.
- 수정·신설 파일에 맞춰 `docs/app_map/*.md` 업데이트 및 `npm run check:map` 통과.
- 7일 경과 구형 plan 문서(`docs/radar_columns_layout_plan_2026-11-26.md`, `docs/radar_focus_mode_and_root_nav_plan_2026-11-26.md`, `docs/update_feature_plan.md`)를 `docs/history/`로 이동.
- `npm run test`, `cargo test`, `npm run build` 전체 실행 및 결과 `docs/test_results_2026-12-03_*.txt` 기록.

---

## 진행 방식
- 규모가 큰 5개 Phase 작업이므로 **Phase 1 구현·테스트·중간 보고 → Phase 2 → ... → Phase 5** 순으로 회귀 없이 안전하게 순차 진행하겠습니다.
- 형님께서 **Proceed** 눌러주시면 즉시 **Phase 1**부터 착수하겠습니다!
