---
name: final-check
description: >-
  Use this skill whenever the user says "최종 점검 해줘", "최종 점검", "최종점검",
  or asks for a post-implementation performance (re-render, memory, CPU) and regression audit.
  Inspects recent git changes line-by-line across 4 dimensions (Re-render, Memory, CPU, Regression),
  runs automated guardrails, and produces a structured report with concrete fix proposals.
---

# Final Check — 성능(Re-render · Memory · CPU) & 리그레션 정밀 감사 스킬

구현 완료 후 사용자가 **"최종 점검 해줘"**라고 요청하면 아래 6단계를 빠짐없이 순서대로 실행한다.

---

## 1. 변경 범위 수집 (Scope Collection)
1. `git status -s`, `git diff --stat`, `git diff`로 수정·추가된 파일 목록과 변경 라인을 확인한다.
2. **신규(untracked) 파일도 모두 전문 열람**하여 라인 단위로 감사한다.
3. `important/performance_guidelines.md`, `important/ui_scenarios_guidelines.md`, 및 변경 범위에 따라 리뷰 도메인(`important/review_guardrails.md`·`docs/REVIEW_SYSTEM_INVARIANTS.md`)·Flow 도메인(`important/flow_guardrails.md`·`docs/FLOW_DEVELOPMENT_MODE_SPEC.md`) 해당 섹션 가드레일 위반 여부를 함께 대조한다.

---

## 2. 4축 정밀 코드 감사

### 1축 — Re-render 감사 (React / Zustand)
- **스토어 구독 격리**: `useAppStore` / `useUiStore`에서 전체 맵(`allSessions`, `terminals`, `previews`)을 직접 구독하거나 불필요한 상위 구독이 추가되지 않았는지 확인한다.
- **접힘 · 비활성 · 타 항목 격리 (최다 발생 패턴)**:
  - 접힌 아코디언/그룹이나 비활성 탭에 `nowMs`(60초 틱), 전역 `busyKey`, 전체 상태 맵(`pendingByPrKey` 등)을 그대로 내려보내 불필요 리렌더를 유발하지 않는지 확인한다.
  - 리스트/그룹 단위 액션(`busyKey`, `selectedId`, `overId`)이 영향받는 1~2개 항목만 리렌더하도록 스코핑되어 있는지 확인한다.
- **`React.memo` 무효화 방지**: 메모이제이션된 자식에게 인라인 화살표 함수, 인라인 `{}`/`[]` 리터럴, 매 렌더마다 새 참조가 생기는 파생 객체/배열을 전달하지 않는지 확인한다.
- **React 19 StrictMode 순수성**: `setState(prev => ...)` 업데이터 내부에 `localStorage.setItem`, IPC 호출, 토스트 등 사이드이펙트가 섞여 있지 않은지 확인한다.
- **타이머 활성 조건**: `useRelativeTimeTick` 등 틱 타이머가 필요한 화면/데이터가 있을 때만 켜지는지 확인한다.

### 2축 — Memory 감사
- **리스너 · 옵저버 · 타이머 정리**: `addEventListener`, `ResizeObserver`, `IntersectionObserver`, `setTimeout`/`setInterval`, `requestAnimationFrame`, Tauri `listen` 해제 함수가 언마운트/취소 시 100% 정리되는지 확인한다.
- **유계 상한(Bounded Caps)**: 모듈 전역 `Map`/`Set`/배열, 스토어 맵, `localStorage` 키에 최대 상한(예: 100/200/300건)과 prune 경로가 있는지 확인한다.
- **DOM · 번들 격리**: 접힘/닫힘/기본 모드에서 불필요한 하위 트리가 미마운트(0-cost)되는지, 무거운 모달/뷰어의 `React.lazy`가 유지되는지 확인한다.

### 3축 — CPU & I/O 감사
- **연산 복잡도 & 핫 패스**: 렌더 경로에 $O(N^2)$ 중첩 탐색, 반복 `new RegExp`, 30ms/280ms 틱마다 재계산되는 파생값이 없는지(`useMemo` / `WeakMap` 캐시 활용) 확인한다.
- **애니메이션 · 레이아웃**:
  - Zero-Blur(`backdrop-blur`, `backdrop-filter`, `blur-*`, `drop-shadow` 전면 금지) 준수 확인.
  - 강제 리플로우(`scrollHeight`/`getBoundingClientRect` 반복 읽기) 금지, 드래그 `rAF` 쓰로틀 + rect 캐시 사용 여부, 무한 애니메이션 `[data-jjdr-idle="true"]` 정지 여부 확인.
- **네트워크 · IPC · Rust**:
  - 불필요한 추가 GitHub/네트워크 API 호출이 없는지(0-Waste ETag 유지) 확인.
  - Rust 변경 시 동기 `std::process::Command::new("git")` 금지, `spawn_blocking`/타임아웃/`kill_on_drop(true)` 준수 확인.

### 4축 — Regression & Edge-Case 감사
- **호출처 전수 확인**: `git grep`으로 수정된 컴포넌트/함수/prop/타입의 모든 호출처를 확인해 기본값 및 하위 호환이 유지되는지 검증한다.
- **타 모드 격리**: `git diff --stat`으로 의도하지 않은 영역(Radar, Queue, Zen Inbox/Dispatch, Companion 미니모드, Review-Only 모드, Rust 백엔드 등)에 부수 수정이 없는지 확인한다.
- **엣지케이스 점검**:
  - 데이터 병합/중복 제거 시 메타데이터 유실(`project_ids` 등) 여부
  - 빈 상태(0건), 숨김(Dismiss) 후 모드 전환, 좁은 창 폭 레이아웃(`shrink-0`, `truncate`), 드래그↔클릭 충돌 여부
- **파일 크기 & 문서 3축 동기화**:
  - 생성·수정 파일 500줄 경고 / 900줄 상한 준수 확인.
  - `APP_MAP.md` / `docs/app_map/*.md`, `docs/UI_SCENARIOS.md`, `docs/STATE_AND_PERSISTENCE_SCHEMA.md`, `docs/TEST_COVERAGE_MATRIX.md` 동기화 확인.

---

## 3. 자동 검증 실행
변경 범위에 해당하는 아래 검증을 실행한다(Windows PowerShell 5.1에서는 `&&` 대신 개별 실행 또는 `;` 사용):
1. 변경 관련 Vitest 단위 테스트 (예: `npx vitest run <changed.test.ts>` 또는 `npm run test`)
2. `npm run check:perf`
3. `npm run check:map`
4. 타입 체크 / 빌드 (`npx tsc --noEmit` 또는 `npm run build`)
5. Rust(`src-tauri/`) 변경이 있는 경우 `cargo test --manifest-path src-tauri/Cargo.toml`
6. 리뷰 도메인 파일(`src-tauri/src/team/*`, `commands/team*.rs`, `git/{pr_worktree,repoless_worktree,sparse_checkout}.rs`, `components/{team,reviewOnly}/*`, `Zen*Review*`, 리뷰 훅/유틸) 변경이 있는 경우 `npm run check:review`
7. Flow 도메인 파일(`src-tauri/src/flow/*`, `commands/flow.rs`, `src/types/flow.ts`, `src/store/useFlowStore.ts`, `src/services/tauriFlowBridge.ts`, `src/hooks/useFlow*.ts`, `src/utils/flow*.ts`, `src/components/flow/*`) 변경이 있는 경우 `npm run check:flow`

---

## 4. 결과 보고 및 후속 조치
- **4개 축(Re-render / Memory / CPU / Regression)** 각각을 아래 구조로 보고한다:
  - `✅ 통과 항목` (핵심 확인 근거 요약)
  - `⚠️ 발견된 이슈` (심각도 `상/중/하` + 클릭 가능한 `file://` 경로·라인 링크 + 원인 + 해결안)
- **자동 검증 결과 요약**과 함께, 발견된 이슈가 있으면 일괄 수정안을 제시하고 사용자 확인 후 즉시 수정 + 재검증한다.
- 단, 사용자가 **"최종 점검하고 바로 고쳐줘"**처럼 즉시 수정을 함께 요청한 경우에는 발견 이슈를 바로 수정한 뒤 재검증 결과까지 보고한다.
