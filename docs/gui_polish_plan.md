# jjdr GUI 완성도 · 꾸미기 · 재미 요소 고도화 구현 계획서

> **핵심 원칙**: 모든 변경 사항은 [performance_guidelines.md](../important/performance_guidelines.md) 및 [ui_scenarios_guidelines.md](../important/ui_scenarios_guidelines.md)의 **Zero-Blur · 900줄 상한 · 구독 격리 · 유계 메모리 · BG/저전력 절전(`data-jjdr-idle`)** 규칙을 100% 준수합니다.

---

## Part 1. 테마 시안 A (`Midnight Slate`) Default 리뉴얼 + 신규 3종 + Settings `...` 캐러셀

- **`src/types/domain.ts`**: `ThemeId`에 `"velvet_plum" | "espresso_noir" | "kyoto_paper"` 추가 (총 7종, Rust 백엔드는 `String` 타입이라 별도 변경 불필요).
- **`src/index.css`**:
  - `:root, :root[data-theme="aurora"]` 토큰을 **시안 A (`Midnight Slate`)** 팔레트로 리뉴얼:
    - Shell `#0e1017 → #12151f` · Stage `#141720` (상단 미세 `rgba(124,140,248,0.085)` 광택) · Card `#1b1f2b → #171b25`
    - Border `rgba(226, 232, 248, 0.095)` · Accent `#7c8cf8` · Primary Button `#5b6be1 → #7584f2`
    - Semantic: Ready `#4dc49c` · Action `#e87488` · Run `#63a8e8` · Term `#0b0d13`
  - 상단에 `@import "./styles/themesExtra.css";` 추가해 `src/index.css` 900줄 상한 여유 확보.
- **`src/styles/themesExtra.css` *(신규)***:
  - 신규 3종 테마 CSS 변수 정의:
    1. `velvet_plum` (**Velvet Plum**): 딥 차콜 플럼(`#121017` / `#1a1722`) + 뮤트 라벤더(`#b996d4`)
    2. `espresso_noir` (**Espresso Noir**): 로스팅 다크 브라운(`#12100e` / `#1c1916`) + 앰버 크림(`#cfa56e`)
    3. `kyoto_paper` (**Kyoto Paper · Light**): 따뜻한 미색 한지(`#eae6de` / `#f7f4ee` / `#ffffff`) + 먹색(`#1f2228`) + 딥 슬레이트(`#4857a8`), `color-scheme: light`
  - 본 계획의 모든 1회성(유한) GPU 마이크로 애니메이션 키프레임 정의 (Zero-Blur, 무한 애니메이션 미사용, `prefers-reduced-motion` 및 `low_power_animations` 준수).
- **`src/utils/themes.ts`**: `THEME_PRESETS` 7종 업데이트(각 XTerm 팔레트 동기화 포함) 및 `normalizeThemeId` 확장.
- **`src/components/modals/settings/ThemeCarouselPicker.tsx` *(신규, `React.memo`, Zero-Blur)***:
  - 기존 2열 그리드 대신 **1장 와이드 프리뷰 카드**(미니 앱 목업 + 6색 팔레트 스와치 + 설명 + `적용 중` 배지)로 세로 공간 절감.
  - 좌우 `◀ / ▶` 버튼 + 키보드 `←/→` + 하단 **`● ○ ○ ○ ○ ○ ○` 도트 인디케이터**(활성 도트 확장, 클릭 즉시 이동 & 라이브 적용).
- **`src/components/modals/settings/AppearanceSettingsTab.tsx`**: 테마 섹션을 `<ThemeCarouselPicker />`로 교체.

---

## Part 2. 탭 전환 슬라이딩 Pill 인디케이터 (`transform: translateX()`)

- **`src/components/shared/SlidingPillTabs.tsx` *(신규, `React.memo`, Zero-Blur)***:
  - 활성 탭 버튼의 `offsetLeft`/`offsetWidth`를 `useLayoutEffect` + `ResizeObserver`(컨테이너 1개)로 측정해 단일 GPU 인디케이터를 `transform: translateX(...)` + `width`로 `220ms cubic-bezier(0.22, 1, 0.36, 1)` 슬라이딩.
  - `low_power_animations` 또는 `prefers-reduced-motion` 활성화 시 즉시 스냅.
- **적용 대상**:
  1. `src/components/layout/TopStatusBar.tsx`: `Radar / Queue / Zen / Reviews` 4단 뷰 스위처
  2. `src/components/zen/ZenModeTopBar.tsx`: `Inbox / Dispatch` 탭 스위처 & `Holo + Lever / Desk Stamp` 스타일 스위처
  3. `src/components/modals/settings/AppearanceSettingsTab.tsx`: `ROOT` 카드 표시 방식 스위처

---

## Part 3. Radar GUI 완성도 & 마이크로 피드백 4종

1. **완료 / All Clear 마이크로 피드백**
   - `RadarWorktreeRow.tsx` · `RadarGlanceStage.tsx`: `완료` 도장 클릭 시 280ms 1회성 에메랄드 스윕 + 체크 탄성 연출(`jjdr-ack-sweep`).
   - `TopBarStatusCapsule.tsx`: `needsYou + ready`가 `> 0 → 0`이 되는 순간(All Clear 달성) 1.5초간 은은한 초록 테두리 호흡(`jjdr-all-clear-breath`, 1회성 유한 애니메이션) 후 원복.
2. **자동승인 UI 효과 + 오도미터 숫자 롤링 (`AutoApproveTogglePill.tsx`)**
   - `autoApproveCount` 증가 감지 시:
     - 이전 숫자가 위로 밀려가고 새 숫자가 아래에서 올라오는 **260ms 오도미터 롤링 카운터**(`translateY`, `overflow-hidden`).
     - Pill 테두리 1회성 520ms 골드-에메랄드 링 플래시 + `ShieldCheck` 스케일 팝(`1 → 1.24 → 1`) + `+1` 마이크로 플로트 배지(`380ms`).
3. **Worktree 삭제 수축 퇴장 (좌우 → 가운데 뿅)**
   - `src/store/useUiStore.ts` / `uiStoreTypes.ts`: 유계 맵 `exitingWorktreePaths: Record<string, true>` (최대 60건) 및 `markWorktreesExiting` / `clearWorktreesExiting` 추가.
   - `TeardownModal.tsx` · `BatchTeardownModal.tsx`: 모달은 기존처럼 **0ms 즉시 닫고** 백엔드 teardown & 터미널 정리도 즉시 실행하되, `low_power_animations`가 OFF일 때 `markWorktreesExiting` → **260ms** 뒤 `markWorktreeRemoving` + `clearWorktreesExiting` 실행.
   - `RadarWorktreeRow.tsx`: 원자적 boolean 셀렉터 `isExiting` 구독 → `transform-origin: center; transform: scaleX(0.04) scaleY(0.86); opacity: 0;` + 높이 수축 wrapper로 좌우→중앙으로 쏙 사라지며 아래 행들이 부드럽게 올라옴.
4. **신규 Worktree 5초 `NEW` 도착 표현**
   - `src/store/useUiStore.ts`: 유계 맵 `recentlyAddedWorktrees: Record<string, number>` (최대 40건) + 단일 지연 타이머 기반 `markWorktreesRecentlyAdded(normPaths)` (5,000ms 뒤 자동 만료, 상시 인터벌 폴링 **0**).
   - `src/store/useAppStore.ts`: 초기 베이스라인 로드 완료(`hasWorktreeBaseline`) 이후 `setWorktreesByProject` / `setProjectWorktrees`에서 새로 등장한 non-main Worktree를 자동 감지해 `markWorktreesRecentlyAdded` 호출(수동 생성·Quick Dispatch·Auto-Review·외부 `git worktree add` 모두 자동 지원).
   - `RadarWorktreeRow.tsx`: 원자적 boolean 셀렉터 `isRecentlyAdded` 구독 → 5초 동안 등장 팝인(`240ms`) + `NEW` 미니 배지 + 좌측 액센트 강조선 & 5초 부드러운 보더 페이드아웃(`jjdr-wt-new-fade`).

---

## Part 4. Zen 모드 고완성도 `Desk Stamp` (Gacha Dial 대체)

- **`src/utils/zenQueue.ts`**: `ZenCardStyle = "holo_stamp" | "desk_stamp"` (기존 `localStorage`의 `"gacha_dial"`은 `"desk_stamp"`으로 자동 마이그레이션).
- **`src/components/zen/ZenDeskStampControl.tsx` *(신규, `React.memo`, Zero-Blur)***:
  - 다층 정밀 SVG/CSS **호두나무 돔 손잡이 + 브러시드 황동 칼라 + 스프링 샤프트 + `APPROVE`/`DISPATCH` 각인 금속 헤드 + 금속 프레임 인주 패드 + 원형 SVG 압력 링**.
  - **꾹 누르기(Hold 200ms)**: `ref` 직접 DOM 조작으로 손잡이가 물리적으로 12px 아래로 압축(`translateY(12px) scaleY(0.92)`, 리렌더 0)되며 압력 링이 매끄럽게 차오름.
  - **빠른 1클릭**: 110ms 자동 압축 → 쾅 탄성 발동으로 빠른 처리도 쾌적하게 지원.
- **타격감 연출 & SFX**:
  - `src/utils/zenSound.ts`: 묵직한 이중 타격 신스 `playZenDeskStampSfx()` 추가(저음 우드 텀프 + 금속 래치, 0KB Web Audio).
  - `ZenHeroCard.tsx` · `ZenWorkerCard.tsx` · `src/styles/zenMode.css`: 임계 순간 카드 3px 물리 반동 펀치(`zen-card-punch`) + 선명한 인주 도장 각인 + 6-dot 미니 잉크 스파크(360ms 1회성 GPU).
- `ZenTactileControl.tsx` · `ZenModeTopBar.tsx` · `ZenModeView.tsx` · `ZenDispatchView.tsx` 연동.

---

## Part 5. All Clear 2D 픽셀 씬 클릭 이스터에그 & 신규 씬 2종

- **`src/utils/zenPixelNewScenes.ts` *(신규)***:
  1. `rainy_cafe` (**Rainy Lo-fi Cafe · 비 오는 심야 카페 창가**, 320×180): 창틀·따뜻한 펜던트 조명·김 나는 커피잔·창문 빗줄기·원경 네온 스카이라인 & 야간 고가 전철·4시간대 무드·창가 일하는 몬스터.
  2. `orbital_station` (**Orbital Space Station · 우주 관측창**, 320×180): 관측창 프레임·지구 곡선과 구름·시간대별 궤도 일출/오로라·반짝이는 별밭·우주복 몬스터.
- **`src/utils/zenPixelEasterEggs.ts` *(신규)***:
  - 최대 **8개** 유계 링버퍼(TTL 1.5~2.4s), 기존 12fps 캔버스 루프 내 렌더링(**추가 타이머 0개, BG/숨김 시 0-wakeup**).
  - 클릭 위치/씬별 반응: 하늘→별똥별, 바다→물결+갈매기, 산장/겨울→눈꽃+굴뚝 연기, 카페→빗방울 튐+커피 하트 김(`♥`), 우주→유성+핑 링, 일하는 몬스터 근처→2초 픽셀 말풍선(`♥`/`⚡`/`☕`/`!`).
- `zenChillBackdrop.ts` · `zenPixelScenes.ts` · `zenPixelWorkers.ts` · `zenChillAudio.ts`(0KB Web Audio 빗소리/우주 앰비언트) · `ZenChillBackdropCanvas.tsx`(포인터 클릭 매핑) · `ZenChillBackdropPicker.tsx` 연동.

---

## 검증 및 3축 문서 동기화 계획

- **단위 테스트**: `themes.test.ts` *(신규)*, `zenPixelEasterEggs.test.ts` *(신규)*, 기존 `zenQueue.test.ts` · `zenChillBackdrop.test.ts` 갱신.
- **자동 검증**: `npm run check:perf` (Zero-Blur·900줄·구독 격리·`data-jjdr-idle` 검증) → `npm run test` → `npm run build` → `npm run check:map` 전부 PASS 확인.
- **문서 동기화**: `docs/app_map/frontend_{core,views,zen,modals_viewers}.md`, `docs/UI_SCENARIOS.md`, `docs/INTERACTION_AND_SHORTCUT_SPEC.md`, `docs/STATE_AND_PERSISTENCE_SCHEMA.md`, `docs/TEST_COVERAGE_MATRIX.md` 업데이트.
