# jjdr 좌측 48px 슬림 네비게이션 레일 & Reviews 1급 허브 개선 계획서 (v3 · 최종 확정본)

> **작성일**: 2026-12-06 (v3 — 형님 최종 확정 스펙 반영)
> **시안 참고**: [jjdr_rail_mockup.html](file:///C:/Users/simja/.gemini/antigravity/brain/bb422208-508b-42b3-9b5c-534e5a5b244a/jjdr_rail_mockup.html)

> [!IMPORTANT]
> ### 최종 확정 핵심 원칙 (형님 피드백 전부 반영)
> 1. **좌측 `48px` 초슬림 아이콘 레일 + 메모리 접기/펼치기 (항목 1)**: 아이콘 전용(`48px`) + 호버 툴팁. 유저가 접을 수 있으며 접기 상태는 **`useUiStore` 메모리에만 저장**(`localStorage` 미저장, 앱 재실행 시 항상 펼친 상태로 시작).
> 2. **팀 모드 OFF 시 `PR` 버튼 표시 + 안내 (항목 1, 2)**: 팀 모드가 꺼져 있어도 `PR` 버튼을 항상 표시하고, 클릭 시 `Reviews` 뷰 내부에 **팀 자동 PR 리뷰 연결 안내 + `[Settings → Team 설정 열기]`** 제공.
> 3. **Reviews 순수 뷰 원칙 — 터미널·`Peek` 절대 금지 (항목 3)**: `Reviews`에서는 `Peek` 미지원 및 우측 터미널(`xterm.js`) 절대 오픈 차단.
> 4. **Outgoing PR `[AI 코멘트 반영]` → 항목 7 연계 (항목 4)**: 터미널 오픈 및 Worktree 정리 기능 완전 삭제 → 항목 7(전역 Quick Dispatch 팝오버 Pre-fill)로 백그라운드 대응.
> 5. **Zen 재진입 정책 유지 (항목 2, 10)**: 타 뷰에서 `Zen` 진입 시 **무조건 `inbox`로 초기화**.
> 6. **제외 항목**: 항목 5(`주의 필요만` 필터), 항목 9(마우스 뒤로/앞으로 뷰 히스토리) 제외.

---

## 1. 최종 구현 범위 요약표 (총 8개 항목 진행 / 2개 제외)

| 번호 | 항목명 | 상태 | 단계 | 핵심 내용 |
| :---: | :--- | :---: | :---: | :--- |
| **1** | 좌측 **`48px` 아이콘 레일** + **메모리 접기/펼치기** + 상단바 다이어트 | ✅ 진행 | Phase 1 | 1클릭 전환, 메모리 접기(재실행 시 펼침), 접힘 시 상단바 폴백 |
| **2** | `Reviews` 독립 1급 뷰(`viewMode: "reviews"`) 승격 + `Zen` 2탭 정리 | ✅ 진행 | Phase 1 | `Ctrl+4` 지원, 팀 OFF 시 연결 안내, 타 뷰→`Zen` 무조건 `inbox` |
| **3** | `Reviews` 순수 뷰 원칙(**Peek/터미널 절대 금지**) + 강제 튕김 제거 | ✅ 진행 | Phase 1 | `Peek` 제거, 우측 터미널 원천 차단, 새 결재는 비방해 배너로 표시 |
| **4** | Outgoing PR `[AI 코멘트 반영]` → **항목 7 Quick Dispatch 연계** | ✅ 진행 | Phase 2 | 터미널·Worktree 정리 없음, Pre-fill 팝오버로 백그라운드 즉시 지시 |
| **5** | `Reviews` `[전체 \| 주의 필요만]` 필터 | ❌ 제외 | — | 형님 피드백 반영 (복잡도 방지) |
| **6** | 상단 상태 캡슐(`Action · Ready · Run`) 개별 클릭화 + `Run ▾` 팝오버 | ✅ 진행 | Phase 3 | 상태별 즉시 이동 + 실행 중 워커 1줄 `liveDigest` 팝오버 |
| **7** | 전역 `[새 AI 작업 즉시 출동]` (Quick Dispatch 팝오버 · Pre-fill) | ✅ 진행 | Phase 3 | 어디서나 1클릭 출동 + 항목 4 대응 창구 (터미널 강제 오픈 없음) |
| **8** | 전역 `Daily Recap` (`📋 일지`) 승격 + PR 리뷰 실적 통합 | ✅ 진행 | Phase 3 | 어디서나 1클릭 일보 복사 (완료 PR 리뷰/머지 자동 합산) |
| **9** | 마우스 뒤로/앞으로(`Mouse4/5`) & `← 이전` 뷰 히스토리 | ❌ 제외 | — | 형님 피드백 반영 (불필요) |
| **10** | `Radar` 행 호버 퀵 액션 (`Zen`은 무조건 `inbox` 유지) | ✅ 진행 | Phase 3 | `RadarWorktreeRow` 호버 시 `[터미널]`·`[Diff]`·`[PR]` 즉시 클릭 |

---

## 2. 항목별 상세 구현 계획

### Phase 1 — 핵심 네비게이션 개편 & `Reviews` 1급 순수 뷰 승격

#### [항목 1] 좌측 `48px` 슬림 네비게이션 레일(`LeftNavRail`) 신설 + 메모리 접기/펼치기 + `TopStatusBar` 다이어트
- **신규 파일**: `src/components/layout/LeftNavRail.tsx`
- **수정 파일**: [uiStoreTypes.ts](file:///k:/Antigravity_Projects/gitbase/jjdr/src/store/uiStoreTypes.ts), [useUiStore.ts](file:///k:/Antigravity_Projects/gitbase/jjdr/src/store/useUiStore.ts), [App.tsx](file:///k:/Antigravity_Projects/gitbase/jjdr/src/App.tsx), [TopStatusBar.tsx](file:///k:/Antigravity_Projects/gitbase/jjdr/src/components/layout/TopStatusBar.tsx)
- **상세 내용**:
  - `useUiStore`에 `leftNavRailOpen: true` (초기값) 및 `toggleLeftNavRail` 추가. **메모리에만 저장**(`localStorage` 미저장 → 앱 프로세스 재실행 시 항상 펼친 상태로 시작).
  - **열림 상태 (`leftNavRailOpen === true`)**:
    - **`48px` 초슬림 아이콘 전용 레일** + 호버 툴팁(Zero-Blur, `React.memo`, `useShallow` 원자 구독):
      - 상단 1급 뷰: `Radar` (`Ctrl+1`), `Zen` (`Ctrl+3`, Action 배지), `PR/Reviews` (`Ctrl+4`, 팀 ON 시 실시간 `📤/📥` 배지 · 팀 OFF 시에도 항상 표시), `Queue` (`Ctrl+2`).
      - 중단: `+` 버튼(항목 7 전역 Quick Dispatch).
      - 하단: `일지`(항목 8), `Settings`, **`레일 접기` 버튼**.
    - `TopStatusBar`에서 우측 `[Radar | Queue | Zen]`, `TopBarPrPulse`, `Settings`를 제거해 검색창과 상태 캡슐 여백 확대.
  - **접힘 상태 (`leftNavRailOpen === false`)**:
    - 좌측 레일 완전 숨김(가로 공간 100% 확보).
    - `TopStatusBar` 좌측 브랜드 옆에 `[레일 펼치기]` 버튼 노출.
    - 레일을 접은 유저도 마우스 전환이 가능하도록 `TopStatusBar` 우측에 폴백 미니 뷰 스위처(`[Radar | Queue | Zen | Reviews]`) + `+` + `Settings` 자동 표시.
  - `companionMode` (`<= 560px`)에서는 좌측 레일을 렌더링하지 않아 기존 Companion Rail 레이아웃 100% 보존.

#### [항목 2] `Reviews` 독립 1급 뷰(`viewMode: "reviews"`) 승격 + `Zen` 2탭 정리 + 팀 OFF 안내
- **수정 파일**: [uiStoreTypes.ts](file:///k:/Antigravity_Projects/gitbase/jjdr/src/store/uiStoreTypes.ts), [useUiStore.ts](file:///k:/Antigravity_Projects/gitbase/jjdr/src/store/useUiStore.ts), [App.tsx](file:///k:/Antigravity_Projects/gitbase/jjdr/src/App.tsx), [ZenModeTopBar.tsx](file:///k:/Antigravity_Projects/gitbase/jjdr/src/components/zen/ZenModeTopBar.tsx), [ZenModeView.tsx](file:///k:/Antigravity_Projects/gitbase/jjdr/src/components/zen/ZenModeView.tsx), [ZenReviewsView.tsx](file:///k:/Antigravity_Projects/gitbase/jjdr/src/components/zen/ZenReviewsView.tsx), [useGlobalShortcuts.ts](file:///k:/Antigravity_Projects/gitbase/jjdr/src/hooks/useGlobalShortcuts.ts)
- **상세 내용**:
  - `ViewMode = "radar" | "queue" | "zen" | "reviews"`, `ZenModeTab = "inbox" | "dispatch"`.
  - 기존 `openZenReviews()` / `openZenReviewSettings()`가 내부적으로 `viewMode: "reviews"`로 전환되도록 유지 → 기존 모든 알림·Settings·Companion 호출부 무손실 호환.
  - 팀 모드(`settings.team?.enabled`)가 OFF인 상태에서 `PR` 클릭(또는 `Ctrl+4`) 시 `Reviews` 뷰 내부에 깔끔한 **팀 자동 PR 리뷰 연결 안내 화면**과 **`[Settings → Team 설정 열기]`** 1클릭 버튼 표시.
  - 타 뷰에서 `Zen` 진입 시 **무조건 `zenModeTab: "inbox"`로 초기화**하는 기존 정책 그대로 유지.
  - `ZenModeTopBar`는 `Inbox | Dispatch` 2탭으로 단순화.
  - 단축키 `Ctrl+4` (`Reviews` 이동) 추가, 기존 `Ctrl+Shift+R` 토글 및 `Esc` 동작 호환 유지.

#### [항목 3] `Reviews` 순수 뷰 원칙 (터미널·`Peek` 절대 금지) + 강제 Inbox 튕김 제거
- **수정 파일**: [App.tsx](file:///k:/Antigravity_Projects/gitbase/jjdr/src/App.tsx), [ZenReviewsView.tsx](file:///k:/Antigravity_Projects/gitbase/jjdr/src/components/zen/ZenReviewsView.tsx), [ZenIncomingReviewsColumn.tsx](file:///k:/Antigravity_Projects/gitbase/jjdr/src/components/zen/ZenIncomingReviewsColumn.tsx), [ZenIncomingReviewCard.tsx](file:///k:/Antigravity_Projects/gitbase/jjdr/src/components/zen/ZenIncomingReviewCard.tsx), [useZenInboxShortcuts.ts](file:///k:/Antigravity_Projects/gitbase/jjdr/src/hooks/useZenInboxShortcuts.ts)
- **상세 내용**:
  - `App.tsx`: `showDrawer` 조건에서 `s.viewMode !== "reviews"`로 우측 터미널(`xterm.js`) 오픈을 원천 차단.
  - `ZenReviewsView` / `ZenIncomingReviewsColumn` / `ZenIncomingReviewCard`: 기존 `Peek` 버튼 및 `onPeekTerminal` / `handlePeekTerminal` 완전 제거(미지원). 자동 리뷰 확인은 `Review MD` 뷰어 및 GitHub PR 링크로만 수행.
  - `useZenInboxShortcuts.ts`: `Reviews` 보는 중 새 승인/완료 태스크 도착 시 강제 `returnToZenInbox()` 제거 → `Reviews` 상단에 비방해 1줄 알림 배너(`새 결재 요청 N건 도착 · [바로 처리 →] · [닫기]`) 표시.

---

### Phase 2 — `Reviews` Outgoing PR 코멘트 대응 (항목 7 연계)

#### [항목 4] Outgoing PR 카드 `[AI 코멘트 반영]` → 전역 Quick Dispatch(항목 7) 연계
- **신규 파일**: `src/utils/prWorktreeActions.ts`, `src/utils/prWorktreeActions.test.ts`
- **수정 파일**: [ReviewCommentAlertModal.tsx](file:///k:/Antigravity_Projects/gitbase/jjdr/src/components/team/ReviewCommentAlertModal.tsx), [ZenOutgoingReviewCard.tsx](file:///k:/Antigravity_Projects/gitbase/jjdr/src/components/zen/ZenOutgoingReviewCard.tsx), [ZenOutgoingReviewsColumn.tsx](file:///k:/Antigravity_Projects/gitbase/jjdr/src/components/zen/ZenOutgoingReviewsColumn.tsx)
- **상세 내용**:
  - `Reviews` Outgoing PR 카드에는 **터미널 열기 및 Worktree 정리 기능을 절대 넣지 않음**.
  - `commented` / `changes_requested` 상태의 Outgoing PR 카드에 **`[AI 코멘트 반영]`** 버튼만 깔끔하게 제공:
    - 클릭 시 우측 터미널을 절대 열지 않고, **항목 7(`GlobalQuickDispatchPopover`)**을 해당 PR의 **프로젝트 + 브랜치 Worktree(자동 매칭) + 리뷰 코멘트 반영 프롬프트가 미리 채워진(Pre-filled) 상태**로 오픈.
    - 형님이 프롬프트 확인/수정 후 `[출동 →]` 클릭 시 백그라운드로 전달/실행 + 토스트 안내만 표시(`Reviews` 화면 유지, 터미널 오픈 0).
  - `ReviewCommentAlertModal`의 브랜치→로컬 Worktree 매칭 로직을 공용 유틸(`prWorktreeActions.ts`)로 추출해 중복 제거.

---

### Phase 3 — 전역 마우스 편의성 & 실무 생산성 확장

#### [항목 6] 상단 상태 캡슐(`Action · Ready · Run`) 개별 클릭 액션화 + `Run ▾` 라이브 팝오버
- **신규 파일**: `src/components/layout/TopBarStatusCapsule.tsx`
- **수정 파일**: [TopStatusBar.tsx](file:///k:/Antigravity_Projects/gitbase/jjdr/src/components/layout/TopStatusBar.tsx)
- **상세 내용**:
  - 통합 1개 버튼이던 상태 캡슐을 3분할:
    - `Action` 클릭 → 급한 승인 카드로 즉시 이동
    - `Ready` 클릭 → 완료 카드로 즉시 이동
    - `Run ▾` 클릭 → 실행 중 워커들의 1줄 실시간 요약(`liveDigest`) 팝오버 표시 (항목 클릭 시 `Reviews` 뷰에 있었다면 `Radar`로 전환 후 터미널 오픈하여 `Reviews` 무터미널 원칙 준수)

#### [항목 7] 전역 `[새 AI 작업 즉시 출동]` (Quick Dispatch 팝오버 · Pre-fill 지원)
- **신규 파일**: `src/components/layout/GlobalQuickDispatchPopover.tsx`
- **수정 파일**: [uiStoreTypes.ts](file:///k:/Antigravity_Projects/gitbase/jjdr/src/store/uiStoreTypes.ts), [useUiStore.ts](file:///k:/Antigravity_Projects/gitbase/jjdr/src/store/useUiStore.ts), `src/components/layout/LeftNavRail.tsx`, [App.tsx](file:///k:/Antigravity_Projects/gitbase/jjdr/src/App.tsx)
- **상세 내용**:
  - `useUiStore`에 `quickDispatchTarget` (`{ projectId?: string; worktreePath?: string; initialPrompt?: string; heading?: string } | null`) 상태 및 `openQuickDispatch` / `closeQuickDispatch` 추가.
  - 좌측 레일 `+` 버튼, 레일 접힘 시 상단바 `+` 버튼, 그리고 **항목 4 Outgoing PR 카드 `[AI 코멘트 반영]`**에서 어디서든 호출 가능.
  - 프로젝트 + Worktree(신규 / 기존 브랜치) + 프롬프트 입력 → 기존 Worktree에 live AI 세션이 있으면 직접 전송, 없으면 `launchSession`, 신규 Worktree면 `createWorktreeAndLaunch`로 백그라운드 즉시 실행. **우측 터미널은 절대 강제 오픈하지 않음.**

#### [항목 8] 전역 `Daily Recap` (`📋 일지`) 승격 + PR 리뷰 실적 자동 합산
- **수정 파일**: [App.tsx](file:///k:/Antigravity_Projects/gitbase/jjdr/src/App.tsx), [uiStoreTypes.ts](file:///k:/Antigravity_Projects/gitbase/jjdr/src/store/uiStoreTypes.ts), [useUiStore.ts](file:///k:/Antigravity_Projects/gitbase/jjdr/src/store/useUiStore.ts), `src/components/layout/LeftNavRail.tsx`, [ZenModeView.tsx](file:///k:/Antigravity_Projects/gitbase/jjdr/src/components/zen/ZenModeView.tsx), [ZenRecapModal.tsx](file:///k:/Antigravity_Projects/gitbase/jjdr/src/components/zen/ZenRecapModal.tsx), [zenRecap.ts](file:///k:/Antigravity_Projects/gitbase/jjdr/src/utils/zenRecap.ts)
- **상세 내용**:
  - `ZenRecapModal`을 `AppModals`로 승격(닫힘 시 언마운트 유지)해 좌측 레일 하단 `일지` 버튼에서 전역 1클릭 오픈.
  - `zenRecap.ts`의 Standup Markdown에 오늘 완료/머지된 Outgoing PR 및 완료한 Incoming 자동 리뷰 내역 자동 합산.

#### [항목 10] `Radar` 행 호버 퀵 액션
- **수정 파일**: [RadarWorktreeRow.tsx](file:///k:/Antigravity_Projects/gitbase/jjdr/src/components/board/RadarWorktreeRow.tsx)
- **상세 내용**:
  - `RadarWorktreeRow` 호버 시 `⋯` 메뉴를 열지 않아도 `[터미널]` · `[Diff]` · `[PR/리뷰 요청]` 퀵 아이콘 바로 클릭 가능.

---

## 3. 성능·아키텍처 가드레일 및 검증 계획

- **성능 가드레일 ([performance_guidelines.md](file:///k:/Antigravity_Projects/gitbase/jjdr/important/performance_guidelines.md))**:
  - **Zero-Blur**: 모든 신규·수정 UI에서 `backdrop-blur`, `backdrop-filter`, `blur-*` 전면 금지.
  - **구독 격리**: `src/components/layout/` 신규 컴포넌트(`LeftNavRail`, `TopBarStatusCapsule`, `GlobalQuickDispatchPopover`)는 `useShallow` 원자 셀렉터 및 원시 시그니처만 구독 (`allSessions`/`terminals`/`previews` 전체 맵 구독 금지).
  - **파일 크기**: 모든 신규·수정 파일 **900줄 이하** 유지.
- **문서 동기화**:
  - 구현 완료 후 [APP_MAP.md](file:///k:/Antigravity_Projects/gitbase/jjdr/APP_MAP.md) 및 해당 하위 맵(`docs/app_map/frontend_core.md`, `frontend_views.md`, `frontend_zen.md`, `frontend_team.md`) 업데이트.
- **자동 검증**:
  - `npm run check:perf` (성능 계약 가드레일 UT)
  - `npm run check:map` (APP_MAP 경로·커버리지 검증)
  - `npm run test` (Vitest 전체 + 신규 유닛 테스트)
  - `npm run build` (TypeScript + Vite 프로덕션 빌드)

---

## 4. 최종 확정 스펙 요약 (Ready to Proceed)

- **좌측 레일**: `48px` 초슬림 아이콘 전용 + 호버 툴팁 / 접기·펼치기는 **메모리 전용** (재실행 시 펼침)
- **팀 모드 OFF 시 `PR` 버튼**: 항상 표시 + 클릭 시 `Reviews` 내부에 **Team 설정 연결 안내**
- **진행 항목**: `1, 2, 3, 4, 6, 7, 8, 10` (총 8개) / **제외 항목**: `5, 9`

**Proceed** 버튼을 눌러주시면 바로 구현 시작하겠습니다!
