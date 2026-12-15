# TopStatusBar Quiet Luxury (시안 A) 리디자인 구현 계획서 (2026-12-16)

## 1. 배경 및 목표
- 앱 전체 화면에 항상 노출되는 상단 글로벌 바(`TopStatusBar`, `TopBarStatusCapsule`, `AutoApproveTogglePill`)의 과도한 테두리 알약 밀도(10~13개), 검색 계열 4분할(`Search` + `Files` + `Grep` + `Ctrl+K`), 평화 상태에서의 `0 Action · 0 Ready · 0 Run` 노이즈, 56px 높이 부담을 해소한다.
- 기능 손실 0%를 유지하면서 48px 슬림 프레임리스 타이틀바 + 단일 통합 커맨드 바 + 0 숨김 스마트 상태 캡슐 + 투명 고스트 유틸리티(**시안 A · Quiet Luxury**)로 전면 정돈한다.

## 2. 확정 설계 요약
1. **7개 테마 공용 Zero-Blur 유틸리티 (`src/index.css`, `src/styles/themesExtra.css`)**:
   - 전 7개 테마(`aurora`, `lounge`, `nordic`, `botanical`, `velvet_plum`, `espresso_noir`, `kyoto_paper`)에 `--ghost-hover` 토큰 추가.
   - `.jjdr-ghost-btn`, `.jjdr-unified-bar` Zero-Blur 구조 헬퍼 추가.
2. **스마트 상태 캡슐 (`src/components/layout/TopBarStatusCapsule.tsx`)**:
   - 0인 항목을 숨기고(`All clear ▾` 또는 0이 아닌 `Action` / `Ready` / `Run ▾`만 표시), Action/Ready 존재 시 캡슐 내부 우측에 슬림 `Next →` 점프 버튼 통합.
   - `RunningWorkersPopover` (`globalRunning` 지연 마운트, `liveDigest !== undefined`) 및 `allClearFlash` 동작 100% 유지.
3. **고스트 자동승인 토글 (`src/components/layout/AutoApproveTogglePill.tsx`)**:
   - 높이 `h-7` 통일, OFF 시 투명 고스트 버튼, ON 시 따뜻한 앰버 필 + 오도미터 롤링/펄스 그대로 유지.
4. **슬림 48px 통합 상단바 (`src/components/layout/TopStatusBar.tsx`)**:
   - Full 모드에서 불필요한 `globalCounts` 구독 제거(`companionMode`일 때만 구독)로 세션 카운트 변경 시 상단바 리렌더 0회 달성.
   - 중앙 4개 검색 알약을 **단일 통합 커맨드 캡슐 1개**(`Search` 입력 `data-jjdr-search-input="true"` + 우측 내부 `Files` · `Grep` · `⌘K` 고스트 트리거)로 통합.
   - 우측 `Refresh`, `Pin`, `Companion` 및 창 제어 버튼을 테두리 없는 고스트 아이콘으로 정돈.

## 3. 3축 동기화 및 검증
- `docs/app_map/frontend_core.md` (30KB 이내 유지), `docs/UI_SCENARIOS.md` (`S1-1`) 갱신
- `npm run test`, `npm run check:perf`, `npm run check:map`, `npm run build` 전체 PASS 검증
