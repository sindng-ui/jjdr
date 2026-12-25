# Flow 개발 모드 마스터 지침 · 자동 가드레일 · 회귀 테스트 & Phase 2 확장 구현 계획 (2026-12-25)

## 1. 목적
한 사이클 검증을 마친 JJDR Flow 개발 모드(AIDLC)가 앞으로 지속적으로 발전하더라도 기존 품질·UX·상태 전이·Git 격리 불변식이 절대 깨지지 않고, 새 대화 및 기능 확장 시 자동으로 문서·가드레일·테스트가 동기화되도록 2-Tier 영구 문서 체계와 `npm run check:flow` 회귀 게이트, 그리고 4대 UX 확장 기능을 구축한다.

## 2. 구현 항목
1. **영구 마스터 지침 & 자동 숙지 가드레일**
   - `docs/FLOW_DEVELOPMENT_MODE_SPEC.md` (영구 문서, 7일 아카이브 제외): 설계 철학, `F1`~`F9` 시나리오, 16대 불변식(`F-INV-01`~`F-INV-16`), 실전 장애 교훈 8선, 테스트 1:1 매핑, Phase 2+ 확장 규칙
   - `important/flow_guardrails.md`: 새 대화·날짜 변경 시 자동 숙지되는 Tier 1 가드레일 & 영구 자동 동기화 체크리스트
   - `APP_MAP.md`, `docs/app_map/flow.md`, `important/ui_scenarios_guidelines.md`, `docs/UI_SCENARIOS.md`, `docs/TEST_COVERAGE_MATRIX.md` 양방향 링크 및 동기화
2. **4대 추가 제안 기능 동시 구현**
   - **A**: `.agents/skills/final-check/SKILL.md`에 Flow 가드레일 대조 및 `npm run check:flow` 연동
   - **B**: 앱 재실행 등으로 AI 세션이 종료된 `active` Flow 자동 감지(`isFlowStageInterrupted`) 및 `[▶ 이어서 진행]` 원클릭 복구 스트립 (`FlowDecisionHeroCard`)
   - **C**: `Alt+W` `pr_fix` 단계 인-패인 PR 리뷰 루프 패널(`FlowPrReviewPanel.tsx` — O(1) 리뷰어 상태 배지, `[코멘트 AI 반영 & 로그]`→`04-pr-log.md`, `[재리뷰 요청 (Re-req)]` + 15초 `[강제 재요청]`)
   - **D**: 작업 성격별 Flow 프리셋(`FlowPresetId`: `Full 6단계` / `Hotfix 경량` / `문서·리팩토링`, `#[serde(default)]` 하위 호환, `FlowPlanGoalCard` 선택기 + `FlowStepperHeader` 뱃지 + 프롬프트/게이트 분기)
3. **FE/Rust 회귀 방지 테스트 & `npm run check:flow` 원클릭 게이트**
   - Rust: `FlowState::apply_stage_doc_check` 분리 + `src-tauri/src/flow/regression_tests.rs` (3초 부팅 유예, 1.5초 NTFS mtime 관용, 프리셋 하위 호환, `mark_current_revise`, 후진 스킵 메타 보존, 1 MiB/경로 탈출/`prompt-latest.md` 차단, `append_pr_log`, FIFO 아카이브 프루닝)
   - FE: `src/utils/flowViewState.ts` 순수 헬퍼 추출 + `src/hooks/useFlowDispatchHandoff.ts` 분리 + `src/utils/__tests__/flowHardening.test.ts` (행동 + 정적 아키텍처 + 문서 상호 링크 계약)
   - `package.json`: `"check:flow"` 스크립트 등록

## 3. 검증 기준
- `npm run check:flow` ALL PASS
- `npm run build` PASS
- `npm run test` ALL PASS
- `npm run check:perf` ALL PASS (Zero-Blur, O(1) 셀렉터, 전 파일 `<= 900`줄)
- `npm run check:map` ALL PASS (`APP_MAP.md <= 12 KB`)
- `cargo test --manifest-path src-tauri/Cargo.toml` ALL PASS
