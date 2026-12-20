# Zen Dispatch 포멀 스위치보드 리스트(시안 B) 기본 도입 및 우주 모드 스위칭 구현 계획서

> **작성일**: 2026-12-20  
> **적용 범위**: `Zen → Dispatch(일시키기)` 기본 뷰 개편(시안 B 좁은 폭 특화 고도화), `ZenModeTopBar` 컨텍스트 `[리스트 | 우주]` 스위처, `ZenDispatchView` 드로어 동기화 리팩토링, 성능 가드레일 및 3축 문서 동기화

---

## 1. 목표 및 핵심 의사결정

### 1.1 기본 모드 및 스위칭 정책
- **기본 모드**: **시안 B — 포멀 스위치보드 리스트 (`viewMode: "list"`)** 를 기본값으로 채택합니다.
- **즉시 스위칭 & 영속화**: 기존 1-Screen 우주 스위치보드(`"cosmos"`)와 **1클릭 0ms 전환**을 지원하며, 기존 `localStorage` 키(`jjdr.zen_dispatch_cosmos.v1`)에 `viewMode: "list" | "cosmos"` 및 `listScope: "all" | "project"` 필드를 하위 호환 추가합니다.
  - 기존 사용자(`viewMode` 필드 미존재 레거시 JSON)도 안전하게 기본값 `"list"`로 마이그레이션되며, 사용자가 `"cosmos"`를 선택하면 즉시 영속화됩니다.
- **0-CPU 비활성 스테이지 격리**: `list` 모드일 때는 우주 스테이지(`ZenDispatchCosmosStage`, `<canvas>`, 60fps `useCosmosStageMotion` rAF, SVG 궤도)를 **아예 마운트하지 않아 0-CPU / 0-DOM**을 유지하고, `cosmos` 모드일 때는 포멀 스테이지를 마운트하지 않습니다.

### 1.2 스위처 위치 선정: `ZenModeTopBar` 컨텍스트 스타일 슬롯 ★확정
설정 모달(`SettingsModal`), `ZenModeTopBar`, Dispatch 본문 상단 바 3곳을 비교한 결과, **`ZenModeTopBar`의 컨텍스트 스타일 슬롯**이 UI 일관성·발견성·좁은 폭 효율 모든 면에서 가장 적합합니다.

| 후보 위치 | 장점 | 단점 | 판정 |
| :--- | :--- | :--- | :---: |
| **Settings 모달** | 상단 바 요소 최소 | 발견성 낮음, 전환 시 3클릭 필요, Zen 스타일(`Holo+Lever`, `Backdrop`)은 이미 전부 `ZenModeTopBar`에 있음 | 제외 |
| **Dispatch 본문 상단 바** | Dispatch 전용 느낌 | `ZenModeTopBar`에 Inbox 전용 `[Holo+Lever \| Desk Stamp]`이 멍하니 남아 좁은 폭(320~480px)에서 가로·세로 공간 이중 낭비 | 제외 |
| **`ZenModeTopBar` 컨텍스트 슬롯** | **`Inbox` 탭 → `[Holo + Lever \| Desk Stamp]`**, **`Dispatch` 탭 → `[리스트 \| 우주]`**로 기존 `SlidingPillTabs(size="xs")` 자리를 100% 재활용. 세로 0px 추가 + 1클릭 전환 + Zen 설계 철학 완벽 일치 | 없음 (Solo 영입 카드용 `styleMode`는 `ZenModeView`가 그대로 유지해 리그레션 0%) | **★ 채택** |

---

## 2. 시안 B 좁은 폭(Narrow-First) 고도화 스펙

실제 사용 패턴상 **우측 XTerm 터미널 드로어를 60~78%까지 넓히고 좌측 Dispatch 폭을 320~460px로 좁혀 쓰는 경우**가 많습니다. 창 전체 폭(`window.innerWidth`)이 1600px이어도 좌측 Dispatch 폭은 360px일 수 있으므로, Tailwind 뷰포트 미디어 쿼리 대신 **`ResizeObserver` `contentRect.width` 기반 3-Tier 컨테이너 반응형**을 적용합니다(0-reflow, 임계 경계 통과 시에만 state 갱신).

### 2.1 컨테이너 폭 3-Tier 반응형 레이아웃

| 티어 | 스테이지 내부 폭 (`contentRect.width`) | 대표 상황 | 행(Row) 구성 및 핵심 정보 노출 |
| :--- | :---: | :--- | :--- |
| **`compact`** | **`< 480px`** | 터미널 드로어 65~78% 확대 (핵심 시나리오) | **초슬림 2-Line 행** (가로 스크롤·겹침 0%):<br>• **1줄차**: `[상태 점 7px]` + `[#PR 컴팩트 칩]` + **`[작업명 (bold, flex-1 truncate)]`** + `[단일 핵심 버튼 ⚡ / ▶ / 🗑 (해당 시에만)]`<br>• **2줄차** (`11px` muted, 1줄): `[프로젝트 점·이름 (전체 탭 시)]` · `[수정요청 @rev \| 코멘트 N \| 승인됨 \| Claude 대기 \| MERGED]`<br>• 좌측 `3px` 상태 스트라이프로 긴급/선택 즉시 식별 |
| **`medium`** | **`480px ~ 719px`** | 터미널 드로어 50% 분할 | **1-Line 핵심 + 서브라인 행**:<br>`[상태 점]` \| `[#PR 64px]` \| `[작업명 + 2줄차 PR 제목/브랜치]` \| `[리뷰·상태 배지 104px]` \| `[단일 액션]` |
| **`wide`** | **`>= 720px`** | 터미널 닫힘 / 풀 폭 | **풀 컬럼 Command Switchboard** (컬럼 헤더 포함):<br>`[상태 점]` \| `[#PR 74px]` \| `[작업명 + PR 제목/브랜치/메모]` \| `[리뷰 상태 132px]` \| `[AI 워커·준비도 104px]` \| `[원클릭 액션 84px]` |

### 2.2 노이즈 제로(Zero-Noise) & 핵심 액션 설계
1. **불필요한 가로 점유 요소 제거**:
   - 일반 행의 `"선택 →"` 더미 배지 삭제 (행 클릭 자체가 즉시 터미널 Attach & 포커스, 선택 상태는 좌측 `3px` 악센트 바 + 배경 하이라이트로 명확히 표시).
   - 좌측 `1~9` 순번 컬럼 삭제 (기존 `0-9` 노클릭 PR 숫자 다이얼러와 멘탈 모델 충돌 제거 + 가로 `28px` 확보).
2. **상시 노출 1차 CTA vs 호버 플로팅 보조 액션**:
   - **상시 노출(호버 숨김 없음)**: 해당 상태일 때만 단 1개 버튼 노출 → `⚡`(리뷰 수정요청/코멘트 반영), `▶`(빈 슬롯 AI 깨우기), `🗑`(비-ROOT `MERGED` 정리). `compact` 폭에서는 `26×26px` 컴팩트 아이콘 버튼으로 전환해 작업명 폭을 극대화합니다.
   - **호버 플로팅 보조 액션**: `편집` · `Diff` (및 비-ROOT 일반 워크트리 `정리`)는 평소 0px 공간을 차지하며, 호버/포커스 시 행 우측 상단/우측 끝에 Zero-Blur 불투명 미니 알약으로 떠서 좁은 폭에서도 텍스트 잘림을 0px로 유지합니다.

### 2.3 상단 통합 컨트롤 (좁은 폭 2줄 제한) & 우선순위 섹션
1. **1줄차 — 프로젝트 전환 & 핵심 액션**:
   - **`전체` (`listScope: "all"`)** 통합 탭 + 프로젝트별 탭(긴급 리뷰 빨간 점 + 대기 수).
   - `compact` 폭(`< 480px`)에서 프로젝트가 3개 이상이면 2~3줄 줄바꿈 대신 **컴팩트 프로젝트 `<select>` / 원클릭 팝오버 칩(`전체 (9) ▾`)**으로 자동 압축해 세로 공간을 지킵니다.
   - 우측 고정: `연속배정` 토글(`compact` 시 미니 알약) + `+ 새 워크트리` 버튼(`compact` 시 `+` 아이콘 버튼).
2. **2줄차 — 상단 인라인 검색 & 필터 바**:
   - 위→아래 시선 흐름에 맞춰 검색창을 상단 프로젝트 바 바로 아래에 배치하되, 기존 `[data-jjdr-dispatch-search="true"]` + `jjdr:dispatch-search-close` 커스텀 이벤트 계약을 100% 유지해 `Ctrl+F` / `Ctrl+Up` / `Ctrl+Down` / `Esc` 전역 단축키와 완벽 호환합니다.
   - 필터 칩: `전체` · `PR` · `수정요청` · `AI대기` + `작업중 N` 토글.
   - 노클릭 `0-9`/`#` PR 숫자 다이얼러 및 크로스 프로젝트 자동 점프(`findCrossProjectWarpMatch`) 동일 작동.
3. **3개 고정 우선순위 섹션 (우주 3중 궤도 1:1 대응)**:
   - **리뷰 대응 필요** (`orbitRing === 0`: `changes_requested` / `commented`) — 최상단 고정
   - **바로 투입 가능** (`orbitRing === 1`: 오픈/승인 PR 및 `ai_idle` / `running`) — 중단 고정
   - **빈 슬롯 · 정리 대기** (`orbitRing === 2`: `empty` / `MERGED`) — 하단 고정 + 클릭으로 접기/펼치기 가능
4. **리스트 키보드 내비게이션 & 연속배정(`rapidFire`)**:
   - 기존 `Ctrl+←/→/N`, `Ctrl+Enter`(빈 슬롯 깨우기), `Esc`(검색 지우기 → Inbox 복귀) 100% 보존.
   - 포멀 리스트 모드에서 입력창/XTerm 외부에서 **`ArrowUp` / `ArrowDown`**으로 선택 행 이동(`scrollIntoView({ block: "nearest", behavior: "auto" })`) + **`Enter`**로 즉시 우측 터미널 Attach & 포커스 (`isComposing` / `e.repeat` / `hasBlockingModalOpen` 가드 적용).
   - `전체` 탭에서 `연속배정 ON` 출동(`DISPATCHED!` 인라인 스탬프) 시 통합 리스트의 다음 대기 워커로 자연스럽게 핸드오프됩니다.

---

## 3. 파일 크기 사전 점검 & 리팩토링 포함 모듈 분할 계획

> **기존 파일 크기 점검 알림**: 현재 `src/components/zen/ZenDispatchView.tsx`가 **817줄**, `src/components/zen/ZenModeView.tsx`가 **871줄**로 모두 500줄을 초과해 900줄 계약 상한에 근접해 있습니다. 이번 작업에서 `ZenDispatchView.tsx`의 터미널 드로어 동기화 이펙트를 전용 훅(`useZenDispatchDrawerSync.ts`)으로 분리 추출해 파일 크기를 **~660줄 수준으로 감량**하고, 모든 신규 모듈은 300줄 이하의 단일 책임 파일로 작게 나눠 작성합니다.

| 구분 | 파일 경로 | 역할 및 주요 변경 | 예상 크기 |
| :--- | :--- | :--- | :---: |
| **신규 (유틸)** | `src/utils/zenDispatchFormal.ts` | `ZenDispatchViewMode`(`"list"` \| `"cosmos"`), `ZenDispatchListScope`(`"all"` \| `"project"`), 3-Tier 폭 판별(`resolveFormalWidthTier`), 스코프 노드 수집·3섹션 분류(`buildFormalDispatchSections`), 검색 필터·연속배정 다음 후보 선정 순수 엔진 | ~180줄 |
| **신규 (테스트)** | `src/utils/zenDispatchFormal.test.ts` | 기본값 `"list"` 영속화·레거시 프리퍼런스 호환, 3-Tier 경계(`479`/`480`/`719`/`720`), `all` vs 단일 프로젝트 그룹핑·정렬, 검색/필터/연속배정 단위 테스트 | ~180줄 |
| **신규 (UI 행)** | `src/components/zen/ZenDispatchFormalRow.tsx` | `React.memo` 3-Tier(`compact`/`medium`/`wide`) 스위치보드 행, 좌측 3px 상태 스트라이프, 상시 1차 CTA(`⚡`/`▶`/`🗑`), 호버 플로팅 `편집`/`Diff`, `DISPATCHED!` 인라인 스탬프 | ~290줄 |
| **신규 (UI 헤더)** | `src/components/zen/ZenDispatchFormalHeader.tsx` | `React.memo` 포멀 상단 2단 바: 프로젝트 스트립(`전체`+프로젝트 칩, `compact` 시 컴팩트 셀렉터) + `연속배정`/`+ 새 워크트리` + 인라인 검색(`[data-jjdr-dispatch-search="true"]`)·필터 칩 | ~270줄 |
| **신규 (UI 스테이지)** | `src/components/zen/ZenDispatchFormalStage.tsx` | `React.memo` 포멀 스위치보드 메인 스테이지(`ResizeObserver` 0-reflow 3-Tier 폭 감지, 3섹션 + 빈 슬롯 접기/펼치기, 선택 행 `scrollIntoView({ behavior: "auto" })`, 빈 상태/크로스 매치 안내) | ~260줄 |
| **신규 (리팩토링)** | `src/hooks/useZenDispatchDrawerSync.ts` | `ZenDispatchView.tsx`(817줄)에서 터미널 드로어 부착·해제·외부 닫힘 동기화 이펙트 분리 추출 | ~150줄 |
| **수정** | `src/utils/zenDispatchCosmosLayout.ts` | `ZenDispatchCosmosPrefs`에 `viewMode` (기본 `"list"`), `listScope` (기본 `"all"`) 추가 + 레거시 호환 마이그레이션 + `readStoredDispatchViewMode` / `writeStoredDispatchViewMode` | ~395줄 |
| **수정** | `src/components/zen/ZenModeTopBar.tsx` | `zenModeTab === "dispatch"` 시 컨텍스트 스타일 슬롯을 **`[리스트 \| 우주]`** `SlidingPillTabs(size="xs")`로 전환 (`inbox`는 기존 `[Holo + Lever \| Desk Stamp]` 유지) | ~225줄 |
| **수정** | `src/components/zen/ZenModeView.tsx` | `dispatchViewMode` 상태 연결 (`ZenModeTopBar` ↔ `ZenDispatchView`, 증가 ~10줄, 총 ~880줄 유지) | ~880줄 |
| **수정** | `src/components/zen/ZenDispatchView.tsx` | `useZenDispatchDrawerSync` 분리로 ~660줄 감량, `dispatchViewMode === "list"` 시 `ZenDispatchFormalStage` / `"cosmos"` 시 `ZenDispatchCosmosStage` 조건부 마운트, `all` 스코프 연속배정 및 `↑/↓`/`Enter` 연결 | ~660줄 |
| **수정** | `src/hooks/useZenDispatchShortcuts.ts` | 포멀 리스트 모드 전용 `ArrowUp`/`ArrowDown`/`Enter` 바인딩 추가(`isComposing`/`e.repeat`/`hasBlockingModalOpen`/`isEditableOrTerminalTarget` 가드) | ~165줄 |

---

## 4. 성능 · Zero-Blur · 리그레션 방어 체크리스트

- [ ] **Zero-Blur 엄수**: `backdrop-blur`, `backdrop-filter`, `filter: blur()`, `drop-shadow*`, Tailwind `blur-*` 사용 0건.
- [ ] **구독 격리 (Zero Re-Render)**: `computeDispatchLanesSig` `WeakMap` 캐시 + `teamEnabled` 조건부 PR/리뷰 구독 유지 (`computed.allSessions`/`terminals`/`previews` 전체 맵 구독 0건).
- [ ] **비활성 스테이지 0-CPU**: `list` 모드 시 우주 `<canvas>` 및 60fps `useCosmosStageMotion` rAF 미마운트.
- [ ] **0-Reflow 폭 감지 & 리스트 안정성**: `ResizeObserver` `contentRect.width`로 3개 이산 티어 변경 시에만 상태 갱신 + 언마운트 시 `disconnect()`, `ZenDispatchFormalRow` `React.memo` + 안정 `useCallback` props, `scrollIntoView({ behavior: "auto" })`.
- [ ] **900줄 상한 준수**: 수정 및 신규 모든 소스 파일 900줄 이하 (`performanceContracts.test.ts` 자동 통과).
- [ ] **기존 기능 리그레션 0%**: 우주 모드(`cosmos`), 신규 워크트리 고용(`ZenHiringStage` → `ZenDispatchSoloReveal`), 0-프로젝트 빈 상태, `Esc` 1회 Inbox 복귀, `Ctrl+F`/`Ctrl+Up`/`Ctrl+Down`/`Ctrl+←/→/N`/`Ctrl+Enter`, 노클릭 PR 숫자 다이얼러 모두 정상 동작 검증.

---

## 5. 문서 3축 동기화 및 검증 계획

1. **코드·인터페이스 지도**: `docs/app_map/frontend_zen.md` 업데이트 → `npm run check:map` PASS.
2. **사용자 시나리오 & 대응 규격 4종 동기화**:
   - `docs/UI_SCENARIOS.md`: `S5-3`에 포멀 스위치보드 리스트(기본) + `ZenModeTopBar` `[리스트 | 우주]` 전환 및 3-Tier 좁은 폭 대응 반영.
   - `docs/INTERACTION_AND_SHORTCUT_SPEC.md`: 포멀 리스트 `↑/↓` + `Enter` 단축키 및 Zero-Blur 규격 반영.
   - `docs/STATE_AND_PERSISTENCE_SCHEMA.md`: `jjdr.zen_dispatch_cosmos.v1`의 `viewMode` (기본 `"list"`), `listScope` (기본 `"all"`) 필드 명시.
   - `docs/TEST_COVERAGE_MATRIX.md`: `zenDispatchFormal.test.ts` 항목 추가.
3. **자동화 검증 및 결과 저장**:
   - `npm run check:perf`
   - `npm run check:map`
   - `npm run test`
   - `npm run build`
   - 실행 결과를 `docs/zen_dispatch_formal_list_test_results_2026-12-20.txt`에 기록.
