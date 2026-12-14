# jjdr 사용성 혁신 구현 계획서 — Phase 1 (Companion Rail · Quick Reply · Live Digest) & Phase 2 (Living Pill 통합 진화)

- **작성일**: 2026-12-06
- **상태**: 계획 확정 (구현 대기 — 다음 세션에서 Phase 1부터 순차 진행)

---

## 1. 개요 & 핵심 철학

- **북극성(North Star)**:
  > *"여러 AI들을 동시에 부리지만 복잡하지 않고, 한눈에 뭐가 진행되는지 파악하고, 후속 작업을 편하게 하는 것"*
- **단일 철학 (No 홈 모드/프리셋 뷔페 · No Zen 짬뽕 레일)**:
  - 사용자가 설정에서 "어떤 홈 모드로 쓸지" 고르게 하지 않습니다.
  - 기존 **Zen 모드 UI는 순수하게 유지**합니다(좌측에 별도 미니 레이더 레일을 붙이지 않음).
  - 대신 **창 크기와 포커스 상태에 따라 단 하나의 `jjdr`이 3단계 스케일로 자연스럽게 변신**합니다:
    1. **Living Pill** *(초소형 다이나믹 아일랜드, ~308×44px)*: IDE·문서·회의 등 딴 일에 집중할 때 모니터 상단/구석에 상주하며 현황 파악 + 본창 안 열고 3초 승인/답장.
    2. **Companion Rail** *(슬림 사이드바, 폭 340~560px)*: 보조 모니터·화면 구석에 작게 띄워둘 때 자동 모핑되어 `NOW(1장) → ACTIVE(진행중) → REVIEWS(PR)`를 세로 1열로 통합.
    3. **Full Control** *(넓은 창, 960px+)*: 기존 `Zen` / `Radar` 그대로 순수 유지 + 카드 내 `Quick Reply` & `Live 1-Line Activity` & 상단 `PR Pulse` 칩 강화.
- **Living Pill 통합 진화**:
  - 기존 `BgOverlayToast`를 옵션 분기 없이 **백그라운드 상주 `Living Pill`**로 단일 진화시킵니다(설정의 HUD ON/OFF, 위치 3종, 알림 유지 시간, 미리보기 기능은 그대로 유지).

---

## 2. 현재 고통 포인트 → 해결 시나리오 6종

| # | 현재 고통 포인트 | 해결 시나리오 |
| :--- | :--- | :--- |
| **1** | 모니터 구석에 작게 띄워놓고 쓰는 팀원 (`minWidth: 960` 제약 및 2-Pane 답답함으로 한 탭만 고정) | 창 폭을 `560px` 이하로 줄이거나 타이틀바 축소 버튼 클릭 시 **Companion Rail**로 자동 모핑(`NOW 1장 → ACTIVE → REVIEWS → 1줄 Quick Dispatch`). 창을 넓히면 원래 Full 화면으로 0ms 복귀. |
| **2** | "ㅇㅇ 진행해 / 2번 해줘 / 테스트 돌려" 한 마디 하려고 매번 XTerm 터미널을 열고 닫는 번거로움 | Full·Rail·Pill 공통 **Zero-Terminal Quick Reply & Smart Chips** 제공. `previewLines` 0ms 로컬 파싱으로 `[✓ 승인]` `[1번]` `[2번]` / 프리셋 칩 + 1줄 입력창으로 **XTerm 0개** 즉시 전송. |
| **3** | 딴 일(IDE·문서·회의) 중 `BgOverlayToast`가 10초 뒤 사라져 놓치거나, 현재 몇 마리가 돌고 있는지 본창을 열어야만 확인 가능 | **Living Pill**이 백그라운드에서 `[🟢 3 일하는중 · 📤 PR #42]`로 상주. 이벤트 도착 시 배너로 확장되어 본창을 띄우지 않고 `[✓ 승인]` / `[답장]` 1줄 입력 후 다시 캡슐로 축소. |
| **4** | AI 5마리가 동시에 `Working` 중일 때 클릭해서 프리뷰를 열기 전까지 누가 뭘 하는지 파악 불가 | `previewLines`에서 TUI 노이즈를 거른 **Live 1-Line Activity Digest**(예: `Running vitest...`, `Editing src/auth.ts`)를 카드 제목 아래 실시간 1줄 표시. |
| **5** | `Reviews` 탭만 띄워놓고 다른 기능을 못 쓰는 팀원 | Rail 하단에 Live Reviews 상시 고정 + 코멘트 도착 시 최상단 `NOW` 슬롯 승격 + Pill 뱃지 상시 노출 + Full `TopStatusBar`에 초슬림 `[📤 N · 📥 M]` **PR Pulse 칩** 배치. |
| **6** | 완료 → PR → 리뷰 → 수정 → 머지 후 정리까지 탭 이동이 많음 | 모든 스케일에서 상태별 **Next Best Action** 버튼 제시(`Diff` / `리뷰어 지정` / `AI에게 수정 지시` / `Worktree 정리`). |

---

## 3. 성능·아키텍처 가드레일 (`important/performance_guidelines.md` & `npm run check:perf`)

1. **Zero-Blur 전면 준수**: `backdrop-blur`, `backdrop-filter`, `backdropFilter`, `filter: blur()`, Tailwind `blur-*` 사용 절대 금지.
2. **전 파일 900줄 상한 선제 방어** (사전 측정 결과 기준):
   - `src/services/tauriBridge.ts` (855줄) → 신규 Window/Rail/Living Pill IPC는 **`src/services/tauriCompanionBridge.ts`**로 분리.
   - `src/hooks/useHerdrSync.ts` (786줄) → 기존 630~765줄 오버레이 동기화 로직을 **`src/hooks/useLivingPillSync.ts`**로 이관(오히려 축소).
   - `src/components/board/RadarGlanceStage.tsx` (772줄) → 공용 **`src/components/shared/QuickReplyBar.tsx`**로 위임해 변경 최소화.
   - `src/components/layout/TopStatusBar.tsx` (510줄) → **`src/components/layout/TopBarPrPulse.tsx`** 분리.
3. **구독 격리 & XTerm 0개 원칙**:
   - 신규 컴포넌트(`src/components/rail/*`, `QuickReplyBar.tsx`, `TopBarPrPulse.tsx`)는 모두 `useShallow` 원자 셀렉터 / O(1) `terminals[addr]` / 원시 시그니처만 구독(전체 맵 직접 구독 금지).
   - `QuickReply` 및 `Living Pill` 전송은 `sendTerminalText` + 90ms 후 `sendTerminalKeys(["enter"])`를 사용해 `xterm.js` 마운트 0개 유지.
4. **BG 절전 & 유휴 애니메이션 정지**:
   - 메인 창에 추가되는 모든 무한 CSS/Tailwind 애니메이션은 `:root[data-jjdr-idle="true"]`에서 `animation-play-state: paused` 처리.

---

## 4. Phase 1 상세 구현 설계 — Companion Rail · Quick Reply · Live Digest · PR Pulse

### 4-1. 순수 엔진 & 단위 테스트
1. **`src/utils/quickReply.ts`** *(+ `src/utils/quickReply.test.ts`)*
   - `SmartReplyChip`: `{ id, label, kind: "approve" | "reject" | "choice" | "preset" | "action", text?, keys?, tone: "action" | "ready" | "neutral" }`
   - `extractSmartReplyChips(session, presets)`:
     - 권한/확인 대기(`isPermissionApprovalPending` 또는 `(y/n)` / `Allow?` / `Proceed?` 패턴) → `[✓ 승인 (Yes)]`, `[✕ 거절 (No)]`.
     - 번호 선택지(`1. ...` / `2. ...` / `1) ...` 2개 이상 연속 감지) → `[1번]`, `[2번]`, `[3번]` (최대 4개).
     - 완료(`ready`) 상태 → 사용자 `PromptPreset` 상위 3~4개 (미설정 시 기본 추천 칩).
   - `extractLiveActivityDigest(previewLines, statusMsg)`:
     - AI TUI 프레임·구분선(`───`)·스피너(`⠋`)·빈 프롬프트(`>`) 노이즈 필터링 후 최신 핵심 활동 1줄(최대 84자) 반환.
   - `dispatchQuickReply(address, text, keys?)`:
     - `sendTerminalText(address, clean, true)` → 90ms 후 `sendTerminalKeys(address, ["enter"])` (또는 `keys` 전용 전송).
     - 전송 직후 `recordTerminalSubmit`, `recordTerminalPromptMission`, `acknowledgeTurn` 호출로 즉시 `Working` 전환.
2. **`src/utils/companionLayout.ts`** *(+ `src/utils/companionLayout.test.ts`)*
   - 상수: `COMPANION_ENTER_WIDTH_PX = 560`, `COMPANION_EXIT_WIDTH_PX = 620`, `COMPANION_DEFAULT_WIDTH_PX = 420`, `COMPANION_MIN_WIDTH_PX = 340`, `COMPANION_MIN_HEIGHT_PX = 480`.
   - `resolveCompanionMode(widthPx: number, wasCompanion: boolean): boolean` (히스테리시스 적용).

### 4-2. Rust 백엔드 윈도우 제어
- **`src-tauri/tauri.conf.json`**: `minWidth: 960 → 340`, `minHeight: 620 → 480`.
- **`src-tauri/src/commands/system.rs`** & **`src-tauri/src/lib.rs`**:
  - `WindowSizeSnapshot { width: f64, height: f64 }`
  - `window_set_always_on_top(app, pinned: bool) -> Result<bool, String>`
  - `window_toggle_companion_size(app, target_companion: bool, saved_full_width: Option<f64>, saved_full_height: Option<f64>) -> Result<WindowSizeSnapshot, String>`
    - 축소 시 최대화 해제(`unmaximize`) 후 `420px` 폭(높이 유지, 최소 `560px`)으로 조정 + 기존 Full 크기 반환.
    - 복귀 시 저장된 Full 크기(기본 `1380×860`)로 복원하고 Work-Area 내 클램프.
  - `window_get_logical_size(app) -> Result<WindowSizeSnapshot, String>`
- **`src/services/tauriCompanionBridge.ts`**: Phase 1/2 신규 IPC 래퍼 전담 모듈.

### 4-3. Zero-Terminal Quick Reply & Live 1-Line Activity (Full + Rail 공통)
- **`src/components/shared/QuickReplyBar.tsx`** (`React.memo`, Zero-Blur, O(1) 단건 구독):
  - Smart Reply Chips 행 + 초슬림 1줄 `<input>` (`Enter` 즉시 전송, 한글 조합 `isComposing` 가드).
- **기존 Full 뷰 최소 침습 통합**:
  - `src/components/zen/ZenHeroCard.tsx`: 하단 액션 영역 위에 `<QuickReplyBar />` 배치.
  - `src/components/board/RadarGlanceStage.tsx`: 우측 글랜스 프리뷰 하단에 `<QuickReplyBar />` 배치.
  - `src/components/board/RadarWorktreeRow.tsx` & `src/components/zen/ZenRunningMissionCard.tsx`: `Working` 상태일 때 `extractLiveActivityDigest` 1줄 활동 요약 서브라인 표시.

### 4-4. Companion Rail 전용 UI (`src/components/rail/`) & `TopStatusBar`
- **`src/hooks/useCompanionWindowMode.ts`**: `resize` rAF 감시 + `useUiStore.companionMode` 갱신 + `savedFullWindowSize` `localStorage` 영속화.
- **`src/components/rail/CompanionRailView.tsx`**:
  1. **`CompanionNowCard.tsx`** *(NOW)*: 최상단 급한 카드 1장 (`Needs You` > `Ready` > 미확인 리뷰 코멘트) + 핵심 3줄 프리뷰 + `<QuickReplyBar compact />` + `[Diff]`/`[터미널]`/`[스킵]`. 0건이면 `✨ All Clear · N Working` 1줄로 축소.
  2. **`CompanionActiveList.tsx`** *(ACTIVE)*: `Working` 워커 1줄 카드(몬스터 + 작업명 + 경과 게이지 + Live 1-Line Digest). 클릭 시 인라인 아코디언 프리뷰 8줄 + `[Diff]`/`[터미널]`.
  3. **`CompanionReviewsStrip.tsx`** *(REVIEWS)*: Outgoing PR + Incoming 자동 리뷰 상시 콤팩트 스트립 + 원클릭 `[AI 수정 지시]`/`[Review MD]`/`[PR 열기]`.
  4. **`CompanionQuickDispatchBar.tsx`** *(Footer)*: `[+ AI에게 새 일 시키기]` → 인라인 팝오버로 프로젝트 선택 + 1줄 프롬프트 즉시 출동.
- **`src/components/layout/TopBarPrPulse.tsx`**: Full 모드 상단 바 우측 `[📤 N · 📥 M]` 라이브 칩 + 클릭 시 미니 리뷰 팝오버(팀 모드 ON 시 노출).
- **`src/components/layout/TopStatusBar.tsx`** & **`src/App.tsx`**:
  - `companionMode === true`: 초슬림 Rail 헤더(`📌 항상 위` + `[확장]`) + `<CompanionRailView />` 단독 마운트(`Radar`/`Zen` DOM 언마운트).
  - Rail에서 `[터미널]` 클릭 시 Full 폭으로 임시 확장(또는 외부 Popout) 지원.
  - `companionMode === false`: `[슬림 모핑]`, `[📌 항상 위]`, `<TopBarPrPulse />` 추가.

---

## 5. Phase 2 상세 구현 설계 — Living Pill 통합 진화

### 5-1. 페이로드 & Rust 오버레이 창 진화
- **`src-tauri/src/store/overlay.rs`** & **`src/types/domain.ts`**:
  - `LivingPillPayload` (기존 `BgOverlayPayload` 하위 호환 확장):
    - `mode: "pill" | "alert" | "expanded"`
    - 상시 요약: `running_count`, `needs_you_count`, `ready_count`, `outgoing_pr_count`, `incoming_review_count`, `review_attention`
    - `running_items` (최대 5건: `card_key`, `address`, `title`, `project_color`, `digest`, `elapsed_label`)
    - `review_items` (최대 4건: `pr_number`, `title`, `direction`, `status_label`, `url`, `worktree_path`)
    - 액션 카드: 기존 필드 + `smart_chips` (최대 4개) + `can_quick_reply: bool`
- **`src-tauri/src/commands/overlay.rs`**:
  - 동적 논리 크기 조절 & 앵커 유지(`top_center` / `bottom_center` / `bottom_right`):
    - `pill`: `308 × 44px`
    - `alert`: `488 × 168px`
    - `expanded`: `390 × 360px`
  - 신규/확장 IPC (`lib.rs` 등록):
    - `sync_living_pill(app, state, payload, force_preview)`
    - `resize_overlay_window(app, mode, position)`
    - `set_overlay_interactive_focus(app, interactive: bool)` — 기본은 `WS_EX_NOACTIVATE` 유지(포커스 미탈취), `[답장]` 입력창 클릭 시에만 일시 해제 + `set_focus()`, `Enter`/`Esc`/`blur` 시 즉시 복원.
    - `overlay_quick_reply(app, state, address, text, keys)` — 본창 띄우지 않고 직접 `herdr` 전송 + `jjdr:overlay-action-sent` 이벤트 발행.
  - 백그라운드 상시 표시 정책:
    - 메인 창이 가려짐/최소화(`!is_main_visible_to_user`)일 때 상주.
    - 알림 `duration_secs` 경과 시 사라지지 않고 초슬림 `pill` 모드로 부드럽게 축소.
    - `pill`의 `×` 클릭 시 해당 백그라운드 세션 동안만 숨김(메인 복귀 후 재활성).
    - 메인 창이 보이면(`is_main_visible_to_user == true`) 즉시 숨김(GPU 0%).

### 5-2. 프론트엔드 동기화 & 오버레이 UI
- **`src/hooks/useLivingPillSync.ts`** (신규, `AppSyncControllers` 마운트, 0-리렌더 `subscribe`):
  - `useHerdrSync.ts` 기존 630~765줄 이관 + `authoredReviews`/`autoReviewJobs`/Running 요약 통합 디듀프 전송 + `jjdr:overlay-action-sent` 수신 동기화.
- **`src/utils/bgOverlay.ts`** *(+ `src/utils/bgOverlay.test.ts`)*: `buildLivingPillPayload` 확장.
- **`src/components/overlay/`** (기존 `?overlay=1` 엔트리 `BgOverlayToast.tsx`에서 위임, 각 파일 300줄 이하, Zero-Blur):
  - `LivingPillCompact.tsx` (`308×44px` 다이나믹 아일랜드 캡슐)
  - `LivingPillAlertCard.tsx` (`488×168px` 확장 배너 + Smart Chips + `[답장]` 1줄 입력)
  - `LivingPillExpandedDrawer.tsx` (`390×360px` 미니 드롭다운)
- **`SettingsModal` (General & HUD 탭)**: Living Pill 안내 문구로 자연스럽게 갱신(복잡한 추가 옵션 없음).

---

## 6. 예상 함정(Pitfalls) & 방어책

1. **Windows `WS_EX_NOACTIVATE` 키보드 입력 불가**: 오버레이에 `<input>`만 넣으면 포커스가 안 잡힘 → `set_overlay_interactive_focus(true/false)`로 입력 시에만 동적 전환.
2. **창 폭 경계(`560px`) 진동**: 리사이즈 시 경계 떨림 방지 → `560px` 이하 진입 / `620px` 초과 복귀 히스테리시스.
3. **Rail 폭(`420px`)에서 XTerm 열기**: 좁은 폭에 터미널을 억지로 넣지 않고 풀 폭 임시 확장 또는 외부 Popout으로 쾌적하게 처리.
4. **900줄 계약 & `performanceContracts.test.ts` 무한 애니메이션 규칙**: 모든 신규/수정 파일 900줄 이하 유지 및 오버레이/메인 애니메이션 규칙 준수.

---

## 7. 검증 체크리스트 & 문서/맵 업데이트 계획

구현 완료 시 아래 검증을 모두 실행하고 결과를 `docs/test_results_2026-12-06_companion_living_pill.txt`에 기록합니다.

- [ ] `npm run test` (`quickReply.test.ts`, `companionLayout.test.ts`, `bgOverlay.test.ts` 포함 전체 UT)
- [ ] `npm run check:perf` (Zero-Blur · 900줄 상한 · 구독 격리 · BG 애니메이션 정지)
- [ ] `npm run build` (TypeScript + Vite 프로덕션 빌드)
- [ ] `cargo test --manifest-path src-tauri/Cargo.toml` (`overlay.rs`, `system.rs`, `window_bounds.rs` 포함)
- [ ] `docs/app_map/{backend_core,frontend_core,frontend_views,frontend_zen}.md` 업데이트 및 `npm run check:map` 통과
