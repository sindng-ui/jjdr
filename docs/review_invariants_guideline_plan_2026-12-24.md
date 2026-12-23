# JJDR 리뷰 도메인 2-Tier 불변식 지침서 및 회귀 게이트 구축 계획 (2026-12-24)

> **목적**: `jjdr`의 핵심 기능인 팀 자동 PR 리뷰(Outgoing/Incoming/Rate Limit/Worktree/Multi-Host/Review-Only)가 향후 기능 추가·리팩토링·새 세션 작업 중에도 절대 깨지지 않도록 **2-Tier 지침서 + 실행 가능한 회귀 게이트(`npm run check:review`)**를 구축하고, 구버전 Relay 문서 오염을 제거합니다.

---

## 1. 아키텍처 원칙 (AI 역효과 방지)
1. **2-Tier 분리 (컨텍스트 비대화 차단)**:
   - **Tier 1 (`important/review_guardrails.md`, `<= 5.5 KB` / `<= 75줄`)**: 새 대화마다 자동 로드되는 초슬림 라우터 + 핵심 불변식 Top 12 요약 + 수정 전 열람 트리거 표. 비-리뷰 작업 시 컨텍스트 오버헤드를 사실상 0으로 유지합니다.
   - **Tier 2 (`docs/REVIEW_SYSTEM_INVARIANTS.md`, 영구 문서)**: 리뷰 도메인 작업 시 최상단 부분 읽기 라우팅 표를 통해 해당 섹션만 온디맨드 열람하는 정밀 마스터 지침서(파일명에 `plan` 미포함 → 7일 경과 아카이브 제외).
2. **엄격한 SSOT 경계 분리 (문서 중복·모순 차단)**:
   - UI 클릭 흐름은 `docs/UI_SCENARIOS.md`(`S6-1`~`S6-7`, `S9-4`), 파일/Export 목록은 `APP_MAP.md`·`docs/app_map/*`, 영속 스키마는 `docs/STATE_AND_PERSISTENCE_SCHEMA.md`, 공통 성능 규칙은 `important/performance_guidelines.md`에 위임하고 링크합니다.
   - 신규 문서는 **모듈 간 데이터 계약(Marker v2/Footer/SHA 태그), 상태 판정 진리표, 시계 오차·Read-Replica·레이스 방어 이유(WHY), 불변식 ID(`R-INV-01`~`R-INV-16`) ↔ 회귀 테스트 1:1 매핑, 자주 깨지는 함정(Pitfalls)**에만 집중합니다.
3. **실행 가능한 회귀 게이트 결합**:
   - `package.json`에 `npm run check:review`를 추가해 FE 리뷰 단위 테스트 18종 + Rust 리뷰 모듈 전체 테스트(~171건)를 1커맨드로 검증합니다.
4. **구버전 Relay 문서 검색 오염 제거**:
   - 폐기된 `jjdr-relay` WebSocket+SQLite 구조 문서 2종(`docs/pr_auto_review_spec_2026-11-27.md`, `docs/team_orchestration_ideas_2026-11-27.md`)을 상단 폐기 배너와 함께 `docs/history/`로 이관합니다. *(최신 ETag 기준으로 갱신된 `docs/team_auto_review_guide_2026-11-27.md`는 유지)*

---

## 2. 변경 대상 파일
1. **신규 생성**:
   - `docs/REVIEW_SYSTEM_INVARIANTS.md` (9개 도메인 섹션 + `R-INV-01`~`R-INV-16` 테스트 매핑)
   - `important/review_guardrails.md` (Tier 1 초슬림 라우터 + Top 12 불변식)
   - `docs/review_invariants_guideline_plan_2026-12-24.md` (본 계획서)
   - `docs/review_invariants_guideline_test_results_2026-12-24.txt` (자동 검증 결과)
2. **수정**:
   - `package.json`: `"check:review"` 스크립트 추가
   - `APP_MAP.md`: `check:review` 및 `REVIEW_SYSTEM_INVARIANTS.md`/`review_guardrails.md` 링크 연동 (`<= 12 KB` 상한 유지)
   - `important/ui_scenarios_guidelines.md`: 리뷰 도메인 변경 시 `review_guardrails.md` + `check:review` 동기화 1줄 연결
   - `.agents/skills/final-check/SKILL.md`: 리뷰 도메인 변경 시 `review_guardrails.md` 대조 및 `npm run check:review` 실행 연동
3. **아카이브 이관**:
   - `docs/pr_auto_review_spec_2026-11-27.md` → `docs/history/pr_auto_review_spec_2026-11-27.md`
   - `docs/team_orchestration_ideas_2026-11-27.md` → `docs/history/team_orchestration_ideas_2026-11-27.md`

---

## 3. 검증 기준
- `npm run check:review` ALL PASS (FE 18 스위트 + Rust 리뷰 전체 테스트)
- `npm run check:map` PASS (`APP_MAP.md <= 12.0 KB` / `<= 120줄`)
- `npm run check:perf` PASS
- `important/review_guardrails.md <= 5.5 KB` & `<= 75줄`, 상대 링크 100% 실존 검증, 구버전 Relay 링크 깨짐 0건 확인
