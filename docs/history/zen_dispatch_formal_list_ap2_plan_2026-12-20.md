# Zen Dispatch 리스트 모드 A-P2 UI 개편 구현 계획서

> **대상 기능**: Zen → Dispatch → 포멀 스위치보드 리스트 (`list` 모드, 시나리오 `S5-3`)  
> **확정 시안**: **A-P2 (플로팅 섹션 카드 + 1열 프로젝트 틴트 존 `[프로젝트명 / 세로 PR#]`)**  
> **작성일**: 2026-12-20

---

## 1. 배경 및 해결할 문제

현재 포멀 리스트 모드에서 발견된 4가지 핵심 시각·구조 문제를 확정 시안 **A-P2**로 일괄 해결합니다.

1. **구분선 역전 버그**: `src/components/zen/ZenDispatchFormalStage.tsx`의 `divide-y` + `style={{ borderColor: "var(--divider)" }}`가 Tailwind v4에서 자식 보더로 상속되지 않아, 그룹 내부 행 구분선이 밝은 `currentColor`(흰 줄)로 그려져 섹션 경계보다 강하게 보이는 현상.
2. **계층 평탄화**: 섹션 헤더와 워크트리 행 모두 왼쪽 끝에서 동일한 `8px` 원형 점(`●`)으로 시작하고 섹션 간 간격·명도 대비가 없어 전부 동일 레벨처럼 보임.
3. **프로젝트·PR 스캔 방해**: PR 없는 행 왼쪽의 `—` 빈공간과 워크트리 오른쪽에 들쭉날쭉 붙은 프로젝트명 때문에 "어느 프로젝트의 어떤 PR/워크트리인지" 0.2초 직선 스캔이 어려움.
4. **중복 2줄 텍스트 노이즈**: `src/components/zen/ZenDispatchFormalRow.tsx`에서 PR이 없는 행은 `label === branch`여서 `1002 / 1002`, `main / main`, `333 / 333`이 2줄 연속 중복 출력됨.

---

## 2. 확정 시안 A-P2 상세 설계

### 2.1 플로팅 섹션 카드 + 어두운 리세스 트레이 (`ZenDispatchFormalStage.tsx`)
- **리세스 트레이 캔버스**: 스크롤 리스트 배경을 한 톤 어두운 트레이(`color-mix(in srgb, var(--modal-footer) 78%, var(--shell-solid))`)로 깔아 카드 그룹이 물리적으로 분리되어 보이게 구성 (Zero-Blur, 7개 테마 + `kyoto_paper` 라이트 호환).
- **고정 테이블 컬럼 헤더 제거**: 기존 `wide` 전용 `PR | 워크트리 / 작업 내용` 스틱키 바가 섹션 카드 구조와 충돌하므로 제거하고, 각 카드 바깥의 고대비 섹션 헤더로 계층을 명확히 선언.
- **섹션별 독립 카드 (`rounded-2xl border`) & 간격 (`space-y-4`, `compact: space-y-3`)**:
  - `리뷰 대응 필요` (`urgent`): `borderColor: var(--action-border)`, `background: var(--modal-bg)`, `boxShadow: var(--card-shadow)`
  - `바로 투입 가능` (`ready`): `borderColor: var(--ready-border)`, `background: var(--modal-bg)`, `boxShadow: var(--card-shadow)`
  - `빈 슬롯 · 정리 대기` (`reserve`): `borderColor: var(--card-border)`, `background: var(--modal-footer)`, `opacity: 0.9` (명도·시각 비중 후퇴)
- **카드 바깥 고대비 섹션 헤더 + 전 섹션 접기/펼치기**:
  - 좌측 시맨틱 아이콘 스쿼클 배지(`AlertCircle` / `Zap` / `Archive`, `w-5 h-5 rounded-md`) + `text-[13px] font-extrabold` 타이틀 + 카운트 알약 배지 + 행동/요약 힌트(`reserve`는 `정리 가능 N · 빈 슬롯 M` 실시간 요약) + 우측 `접기/펼치기`.
  - 상태: `collapsedBySection: Record<FormalSectionKey, boolean>` (초기값 전부 `false`). 키보드 `↑/↓` 이동이나 PR 다이얼러가 접힌 섹션의 `selectedCardKey`를 가리키면 해당 섹션을 자동으로 펼침.
- **`divide-y` 버그 원천 제거**: Tailwind `divide-y`를 제거하고 각 `ZenDispatchFormalRow`에 `isFirst={idx === 0}`를 전달해 `borderTop: isFirst ? undefined : "1px solid var(--divider)"`로 명시적 구분선 렌더링.

### 2.2 2축 컬러 분리 + 1열 프로젝트 틴트 존 (`ZenDispatchFormalRow.tsx`)
- **색상 역할 완전 분리**: 카드 헤더·외곽 보더가 **섹션 우선순위**, 행 1열이 **프로젝트 소속**을 담당해 색 충돌 0%.
- **전체 프로젝트 스코프 (`showProjectBadge === true`, 프로젝트 2개 이상)**:
  - 3-Column Grid (`gridTemplateColumns: "${col1Width} minmax(0, 1fr) auto"`):
    - `col1Width`: `wide: 138px` / `medium: 114px` / `compact: 94px`
  - **1열 (프로젝트 틴트 존)**:
    - 배경: 미선택 시 `color-mix(in srgb, ${project.color} ${isReserve ? "6%" : "10%"}, var(--input-bg))`, 선택 시 `transparent`(행의 `var(--accent-soft)`와 자연 합류).
    - 좌측 풀하이트 `3.5px` 수직 컬러 바: 선택 시 `var(--accent)`, 기본 `project.color` (`isReserve ? 0.55 : 0.92`).
    - 우측 `1px solid var(--divider)` 세로 구분선으로 1열(소속)과 2열(작업)을 0.1초 만에 구분.
    - 내부 세로 중앙 정렬(`flex flex-col justify-center gap-1`):
      - **프로젝트명**: `font-mono-code text-xs font-extrabold truncate` (`title={project.name}`), 색상은 `isReserve ? "var(--text-secondary)" : "color-mix(in srgb, ${project.color} 68%, var(--text-primary))"`로 보정해 다크 테마는 물론 라이트 테마(`kyoto_paper`)에서도 WCAG 고대비 유지.
      - **PR 번호 (있을 때만 세로 배치)**: `prBadge` (`#6`, `#3333`). PR이 없으면 프로젝트명만 정중앙 정렬(`—` 완전 제거).
- **단일 프로젝트 스코프 (`showProjectBadge === false`)**:
  - 동일 프로젝트명 반복을 없애고 `col1Width`를 `72px`(`compact: 62px`) 컴팩트 유형 슬롯으로 자동 축소.
  - 좌측 `3.5px` 바는 섹션/상태 컬러, 안쪽은 `#PR` 또는 시맨틱 칩(`MERGED` / `EMPTY` / `ROOT` / `BRANCH`)을 표시해 워크트리 작업 영역 폭을 최대화.
- **2열 (메인 작업 내용 — 전 행 일렬 칼정렬)**:
  - 1줄째: 워크트리명 **`text-sm font-extrabold`**(`reserve`: `text-[13px] font-bold`), `is_main` 시 은은한 `ROOT` 모노 태그, `running` 시 `zen-dispatch-pulsar` 작업중 펄스 도트, `isLaunching` 시 `DISPATCHED!` 인라인 스탬프 보존.
  - 2줄째: `formatFormalRowSubtitle(node)`가 비어있지 않을 때만 렌더링(중복 `1002 / 1002`, `main / main` 완전 제거).
- **3열 (상태 + 상시 고스트 `지시 ↵` CTA & 호버 보조 액션 보존)**:
  - `wide`: 상태 필(`코멘트 2` / `수정요청 @reviewer` / `Claude 대기` / `MERGED` / `빈 슬롯`) + 1차 CTA.
  - `medium`/`compact`: `urgent`·`running` 등 핵심 상태와 1차 CTA를 좁은 폭에 맞게 컴팩트 배치.
  - **CTA**: `⚡ 반영` / `정리` / `▶ 깨우기` 기존 동작 100% 보존 + **`바로 투입 가능` (`sectionKey === "ready"`)** 행 우측에 상시 은은한 고스트 **`지시 ↵`**(`compact: ↵`) 버튼 추가(호버·선택 시 CSS `.zen-dispatch-formal-dispatch-ghost`로 민트 톤 즉시 점등).
  - **호버 플로팅 보조 액션 (`편집` / `Diff` / `정리`)**: `zen-dispatch-formal-hover-overlay` 100% 보존 및 새 CTA 폭에 맞춰 우측 오프셋(`right-[88px]` / `compact: right-[46px]`) 정합성 조정.

---

## 3. 수정 대상 파일 및 900줄 가드레일 점검

> 모든 대상 파일은 수정 후에도 900줄 미만으로 유지됩니다.

| 파일 | 예상 줄 수 | 주요 변경 사항 |
| :--- | :---: | :--- |
| `src/utils/zenDispatchFormal.ts` | `197 → ~245줄` | 순수 헬퍼 `formatFormalRowSubtitle(node)`·`formatFormalSectionHint(section)` 추가, 전 섹션 `collapsible: true` 정리 |
| `src/components/zen/ZenDispatchFormalStage.tsx` | `439 → ~470줄` | 리세스 트레이 배경, 플로팅 섹션 카드, 바깥 아이콘 배지 헤더, 전 섹션 접기/펼치기(`collapsedBySection` + 선택 행 자동 펼침), `divide-y` 제거, `sectionKey`/`isFirst` 전달 |
| `src/components/zen/ZenDispatchFormalRow.tsx` | `478 → ~525줄` | A-P2 3-Column Grid, 1열 프로젝트 틴트 존 + 단일 스코프 자동 축소 슬롯, 2열 `14px Bold` 워크트리명 + `ROOT` + 중복 제거 서브타이틀, 3열 상태 + 고스트 `지시 ↵` CTA, 호버 오버레이 오프셋 조정 |
| `src/styles/zenMode.css` | `530 → ~552줄` | `.zen-dispatch-formal-dispatch-ghost` 순수 CSS 호버/선택 점등 스타일 추가 (Zero-Blur) |
| `src/utils/zenDispatchFormal.test.ts` | `464 → ~540줄` | `formatFormalRowSubtitle`·`formatFormalSectionHint` 단위 테스트 케이스 추가 |

---

## 4. 문서 3축 동기화 계획

1. **코드·인터페이스 (`APP_MAP`)**: `docs/app_map/frontend_zen.md`에 `formatFormalRowSubtitle`·`formatFormalSectionHint` export와 `ZenDispatchFormalStage`/`ZenDispatchFormalRow`/`zenMode.css` A-P2 개편 내용 반영 후 `npm run check:map` 통과 확인.
2. **사용자 시나리오**: `docs/UI_SCENARIOS.md`의 `S5-3` 포멀 스위치보드 리스트 흐름을 A-P2 구조(플로팅 섹션 카드, 1열 프로젝트 틴트 존, 단일 스코프 자동 축소, 중복 서브타이틀 제거, 전 섹션 접기/펼치기)로 동기화.
3. **테스트 매트릭스**: `docs/TEST_COVERAGE_MATRIX.md`에 신규 `zenDispatchFormal.test.ts` 단위 테스트 커버리지 동기화 확인.

---

## 5. 성능 · Zero-Blur · 리그레션 체크리스트

- [ ] **Zero-Blur 엄수**: `backdrop-blur`, `backdrop-filter`, `filter: blur()`, `drop-shadow` 0건 (`npm run check:perf` 통과).
- [ ] **Zero Re-Render & 0-Reflow**: `React.memo` 유지, 신규 `useAppStore` 구독 0건, 정적 스타일 상수 및 `useCallback` 안정화, `ResizeObserver` `contentRect.width` 이산 티어 갱신 및 `scrollIntoView({ behavior: "auto" })` 보존.
- [ ] **기존 인터랙션 리그레션 0건**: `data-formal-card-key` / `data-active`, `↑/↓` 이동, `Enter` 터미널 Attach, 노클릭 `0-9`/`#` PR 다이얼러, `Esc` 복귀, `rapidFire` 연속배정, 호버 보조 액션(`편집`/`Diff`/`정리`), `DISPATCHED!` 스탬프 100% 보존.
- [ ] **7개 테마 호환**: 다크 6종(`aurora`, `lounge`, `nordic`, `botanical`, `velvet_plum`, `espresso_noir`) + 라이트(`kyoto_paper`) 대비 이상 없음 확인.

---

## 6. 검증 계획

구현 완료 후 아래 명령어를 모두 실행해 PASS를 확인합니다:

```bash
npm run test
npm run check:perf
npm run check:map
npm run build
```
