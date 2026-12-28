# Zen Dispatch(일시키기 → Assign) 우주 스위치보드 개편 구현 계획서

> **작성일**: 2026-12-19  
> **적용 범위**: `Zen → Dispatch(일시키기) → Assign` 화면 및 관련 단축키·스토어·사운드·문서 동기화

---

## 1. 목표 및 핵심 변경 요약

1. **3-Step 마법사 & 1장 카드 덱 제거 → 1-Screen 우주 스위치보드 통합**
   - 기존 `프로젝트 선택(Step 1) → Hire/Assign 선택(Step 2) → 1장씩 카드 넘기기(Step 3)` 장벽을 제거하고, `Dispatch` 탭(`Ctrl+Shift+D`) 진입 시 **곧바로 한 화면에서 Active 프로젝트의 워크트리 전체를 보고 1클릭 배정**합니다.
   - 단, 기존 신규 고용 대기 화면(`ZenHiringStage`), 방금 고용한 일꾼 영입 확정(`hiredSolo` `HIRED!` 스탬프), 프로젝트 0개 안내(`ZenProjectPicker` 빈 상태)는 리그레션 없이 100% 보존합니다.
2. **실무 툴에 맞춘 "차분한 우주 감성" 밸런스 튜닝**
   - 최종 시안의 유기적 플로팅·시공간 지평선·성간 이동 감성은 살리되, 매일 일하는 툴로서 눈 피로가 없도록 **전체 대비·부유 진폭·워프 강도를 한 단계 절제**합니다.
   - 별점/흐름선 저대비(`0.04~0.20`), 부유 진폭 `±2.2~2.8px`, 300ms 절제된 성간 이동(스트릭 최대 `12~24px`), 우주 과잉 텍스트(`은하단`, `성운`, `천체` 등) **전면 배제**.
3. **GitHub 내 오픈 PR & 리뷰 상태 실시간 자동 직결**
   - 기존 Zen Dispatch가 누락하고 있던 `myOpenPrByProjectBranch` / `myOpenPrs`(`resolveWorktreePrBadge`)와 `authoredReviewsByBranch` / `authoredReviewsByPr`를 직접 연결해, 수동 입력 없이도 **PR 번호(`#482`)와 리뷰 지적 상태(`수정요청` / `코멘트` / `승인됨`)**가 자동으로 또렷하게 표시됩니다.

---

## 2. 시각 · 인터랙션 스펙

### 2.1 Active 프로젝트 영역 (상단~중앙 `0~64%`)
- **중앙 프로젝트 코어 (`50%, 37%`)**: 저장소 SVG 아이콘 + 프로젝트 컬러 링 + 대기 수 + `+` 신규 워크트리 고용 버튼(`setCreateWorktreeProjectId`).
- **3중 궤도 자동 분류 (`classifyCosmosOrbitRing`)**:
  - **안쪽 궤도 (가장 크게)**: `changes_requested` / `commented` 리뷰 지적이 달린 내 PR — 특대 `#PR` 번호판 + 조용한 3.6초 호흡 링 + 호버 시 `⚡` 원샷 반영 버튼.
  - **중간 궤도 (보통)**: 일반 오픈 PR / 승인 PR / AI 대기(`tier === 0`) 워크트리 (`is_merged` 제외).
  - **바깥 궤도 (작게)**: AI 꺼진 빈 슬롯(`tier === 1`) 및 `MERGED` 완료 워크트리(호버 시 `정리`).
- **유기적 랜덤 + 겹침 0% 엔진**: 시드 기반 의사난수(`mulberry32`) + 55회 타원 충돌 해소 + 코어 회피 + `y: 12..64%` 클램핑. Active 워크트리가 14개를 초과하면 우측 상단 `+N 더보기` 칩을 표시하고 검색으로 즉시 접근할 수 있게 해 화면 포화를 차단합니다.
- **호버 정지 & 보조 액션**: 마우스를 올린 노드는 부유를 즉시 멈추고 `scale(1.05)`로 안정화(클릭 미스 0%). 호버 시 `⚡ 지적반영`(`buildReviewFixQuickDispatchTargetFromPr` → `openQuickDispatch`), `편집`, `Diff`, `정리`(`MERGED` / 비-ROOT), `AI 깨우기`(빈 슬롯) 미니 액션 제공.

### 2.2 시공간 지평선 & 외부 프로젝트 아크 (하단 `74.4~100%`)
- **아래로 볼록(∪) 곡선 지평선**: `M 0,428 Q 500,480 1000,428` 곡선 + 하단 한 톤 깊은 배경 명도 + 정중앙 `다른 프로젝트 (N)` 구분 칩.
- **외부 프로젝트 허브 실루엣 분리**: 워크트리(가로 알약)와 0.1초 만에 구분되도록 **저장소 SVG 아이콘 + 이중 회전 궤도 링 디스크 + 개수 + 미니 `#PR` 버튼들**로 구성. 평소 원근 스케일 `0.92` → 호버 시 `1.03` 전진.
- **다수 프로젝트 대응**: 외부 프로젝트가 4개 초과 시 아크 좌우 `◀ / ▶` 페이지네이션(및 휠 전환) 제공, 수정요청 PR이 있는 프로젝트를 앞 페이지 우선 정렬.
- **300ms 초경량 성간 이동**:
  - 외부 프로젝트 클릭 또는 PR 번호 검색으로 프로젝트 전환 시:
    1. `<canvas>` 배경 별점 방사형 스트릭(최대 `12~24px`) + 중심 충격파 링(`alpha 0.26 → 0`, 300ms 종료 후 정적 1회 드로잉으로 0-CPU 복귀).
    2. 출발↔도착 교차 빛 줄기(`230ms`, 새 프로젝트 상승 + 이전 프로젝트 하강 잔광).
    3. 새 워크트리 `300ms` 빠릿한 개화(`16ms` 스태거) + 코어 `240ms` 탄성 안착 + `playZenWarpSfx(sfxEnabled)` 은은한 120ms 저역 신스.
  - 접힌 외부 프로젝트의 `#PR` 위성 직접 클릭 시 성간 이동과 동시에 해당 PR 행성 락온 + 우측 터미널 0ms 연결.

### 2.3 하단 플로팅 검색·필터 독 & 연속배정 · 단축키
- **검색창 (`[data-jjdr-dispatch-search="true"]`)**: 기존 글로벌 단축키 `Ctrl+F` / `Ctrl+Up`(포커스), `Ctrl+Down` / `Esc`(닫기 및 우측 터미널 포커스 복귀, `jjdr:dispatch-search-close` 이벤트) 100% 호환.
- **노클릭 PR 숫자 다이얼러**: 입력창·`xterm` 밖에서 숫자(`0-9`)나 `#` 입력 시 즉시 검색 활성화. 현재 Active 프로젝트에 없고 접힌 외부 프로젝트 PR에 매칭되면 **자동으로 해당 프로젝트로 성간 이동 + PR 락온**, `Enter` 시 우측 터미널 포커스.
- **필터 & 토글**: `전체` / `PR만` / `수정요청` / `AI대기` / `작업중`(토글, ON 시 `running` 세션도 펄서 점과 함께 표시·클릭 시 터미널 열람 가능) + 상단 `재배치`, `부유 ON/OFF`, `연속배정 ON/OFF`.
- **연속배정 (`rapidFire`, `localStorage` 저장)**:
  - `OFF`(기본): 출동 감지 시 `DISPATCHED!` 스탬프 + 빛 궤적 → Zen Inbox 복귀(기존과 동일).
  - `ON`: 출동 감지 시 `DISPATCHED!` 스탬프 + 빛 궤적 + 토스트 후 Dispatch에 그대로 머무르며 다음 대기 PR 자동 선택.
- **Active 프로젝트 자동 선택 우선순위**: 명시적 `zenDispatchProjectId` → 마지막 선택 프로젝트(`localStorage`) → 리뷰 지적 PR 있는 프로젝트 → 대기 일꾼 있는 첫 프로젝트 → 첫 번째 프로젝트.

---

## 3. 파일별 추가 · 수정 계획 (모듈 분할 · 900줄 이하 엄수)

| 구분 | 파일 경로 | 역할 및 주요 변경 | 예상 크기 |
| :--- | :--- | :--- | :---: |
| **신규** | `src/utils/zenDispatchCosmos.ts` | PR/리뷰 통합 해석(`enrichDispatchWorkersWithPr`), 3중 궤도 분류(`classifyCosmosOrbitRing`), 시드 랜덤+55회 충돌 해소 레이아웃(`computeCosmosLayout`), 크로스 프로젝트 워프 검색(`findCrossProjectWarpMatch`), `localStorage` 설정 입출력 | ~350줄 |
| **신규** | `src/utils/zenDispatchCosmos.test.ts` | 궤도 분류, 겹침 0% 및 `y <= 64%` 경계 클램핑, `myOpenPrByProjectBranch` + `authoredReviewsByBranch` PR 매칭, 크로스 프로젝트 검색, 14개 초과·다수 외부 프로젝트 페이지네이션 단위 테스트 | ~220줄 |
| **신규** | `src/components/zen/ZenDispatchCosmosCanvas.tsx` | Zero-Blur `<canvas>` 배경(저대비 별점·흐름선·코로나) + 300ms 단발성 워프 스트릭(`ResizeObserver`, DPR, 테마 변수 실시간 동기화, 평소 0-CPU) | ~200줄 |
| **신규** | `src/components/zen/ZenDispatchPlanetNode.tsx` | `React.memo` Active 워크트리 노드(PR 번호판, 4코너 락온 레티클, 호버 액션 `⚡`/`편집`/`Diff`/`정리`/`AI 깨우기`, `DISPATCHED!` 스탬프) | ~220줄 |
| **신규** | `src/components/zen/ZenDispatchHorizonDock.tsx` | 아래로 볼록(∪) 지평선 SVG + 장거리 원근 점선 필라멘트 + 외부 프로젝트 허브 디스크 아크 & `◀/▶` 페이지네이션 | ~240줄 |
| **신규** | `src/components/zen/ZenDispatchCosmosStage.tsx` | 우주 캔버스 오케스트레이터 + 60fps 고요한 부유/호버 정지 rAF + 출동/교차 빛 궤적 + 상단 컨트롤·하단 플로팅 검색/필터 독 | ~380줄 |
| **수정** | `src/components/zen/ZenDispatchView.tsx` | Step 1/2/3 카드 덱을 `ZenDispatchCosmosStage`로 교체(`ZenHiringStage`, `hiredSolo`, 0프로젝트 빈 상태 유지), `rapidFire` 연속배정 및 `playZenWarpSfx` 연동 | ~360줄 |
| **수정** | `src/hooks/useZenDispatchShortcuts.ts` | 1-Screen 단축키(`Ctrl+Left/Right/N` 순환, `Ctrl+Enter` 빈 슬롯 기상, Solo `Enter`, 노클릭 `0-9`/`#` PR 다이얼러) 정리 | ~150줄 |
| **수정** | `src/store/useUiStore.ts` | `openZenDispatch` 진입 시 `zenDispatchStep: "browse_worker"`로 직행 (`setViewMode("zen")` 기존 테스트 불변식 유지) | 소폭 |
| **수정** | `src/utils/escapeCascade.ts` | Dispatch 스테이지 `Esc` 동작을 검색어 클리어 → 1회 Inbox 복귀로 단순화 | 소폭 |
| **수정** | `src/utils/zenSound.ts` | `playZenWarpSfx(enabled)` 추가 (120ms 은은한 저역 신스) | 소폭 |
| **수정** | `src/styles/zenMode.css` | `.zen-dispatch-breath`, `.zen-dispatch-orbit`, `.zen-dispatch-core-arrive`, `.zen-dispatch-reticle` 추가 및 모든 무한 애니메이션 `:root[data-jjdr-idle="true"]` + `prefers-reduced-motion` 일시정지 등록 | 소폭 |
| **정리** | `src/components/zen/ZenWorkerDeckNav.tsx`, `src/components/zen/ZenWorkerSearchBar.tsx` | 신규 `ZenDispatchCosmosStage`로 완전 대체됨을 참조 0건 검증 후 제거 (`ZenWorkerCard.tsx`, `ZenDispatchPicker.tsx`, `zenDispatchSearch.ts` 및 기존 테스트는 유지) | 정리 |

---

## 4. 성능 · Zero-Blur · 메모리 가드레일 체크리스트

- [ ] **Zero-Blur 엄수**: `backdrop-blur`, `backdrop-filter`, `filter: blur()`, `drop-shadow*`, Tailwind `blur-*` 사용 0건 (`performanceContracts.test.ts` 자동 통과).
- [ ] **구독 격리 (Zero Re-Render)**: `useAppStore`에서 `computed.allSessions`/`terminals`/`previews` 전체 맵 직접 구독 금지. `computeDispatchLanesSig(computed, computedStructureToken)` `WeakMap` 캐시 + `teamEnabled` 조건부 `myOpenPrs`/`myOpenPrByProjectBranch`/`authoredReviewsByBranch`/`authoredReviewsByPr` 구독만 사용.
- [ ] **BG/모니터 OFF/저전력 0-CPU 정지**:
  - 모든 신규 무한 CSS 애니메이션(`.zen-dispatch-breath`, `.zen-dispatch-orbit` 등)을 `:root[data-jjdr-idle="true"]` 및 `@media (prefers-reduced-motion: reduce)`에 일시정지 등록.
  - 60fps 부유 rAF 및 300ms 워프 스트릭은 `motionEnabled && !mainInBackground && !lowPower && !document.hidden` 조건에서만 구동하고, 언마운트 시 `cancelAnimationFrame`/`clearTimeout`/`ResizeObserver.disconnect()` 100% 정리.
- [ ] **900줄 상한 준수**: 신규·수정 모든 파일 400줄 이하로 유지.

---

## 5. 문서 3축 동기화 및 검증 계획

1. **코드·인터페이스 지도**: `APP_MAP.md` 및 `docs/app_map/frontend_zen.md` 업데이트 → `npm run check:map` PASS.
2. **시나리오 및 대응 규격 4종 동기화**:
   - `docs/UI_SCENARIOS.md` (`S5-3` Zen Dispatch 1-Screen 우주 스위치보드 반영)
   - `docs/INTERACTION_AND_SHORTCUT_SPEC.md` (노클릭 PR 숫자 다이얼러, `Esc` 1단계 복귀, Zero-Blur 규격)
   - `docs/STATE_AND_PERSISTENCE_SCHEMA.md` (`localStorage` Dispatch 프리퍼런스 키·상한 명시)
   - `docs/TEST_COVERAGE_MATRIX.md` (`zenDispatchCosmos.test.ts` 항목 추가)
3. **자동화 검증 및 결과 기록**:
   - `npm run check:perf`
   - `npm run check:map`
   - `npm run test`
   - `npm run build`
   - 결과를 `docs/zen_dispatch_cosmos_redesign_test_results_2026-12-19.txt`에 저장.
