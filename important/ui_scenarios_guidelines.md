# Important: JJDR UI Scenarios & Companion Specs Sync Rules (필수 숙지 시나리오 지침)

> **마스터 문서**: [docs/UI_SCENARIOS.md](../docs/UI_SCENARIOS.md) (11 Phases · 55 Scenarios, `S0-1` ~ `S10-4`)
> **자동 숙지 원칙**: `important/` 폴더의 모든 문서는 새 대화 시작 및 날짜 변경 시 필수 숙지 대상입니다.

---

## 1. 시나리오 문서 필수 업데이트 규칙
1. **추가·수정·삭제 시 즉시 동기화**: 새로운 뷰, 모달, 오버레이, 단축키, 백그라운드 흐름, 사용자 인터랙션이 **추가·변경·삭제**될 때마다 **반드시 [docs/UI_SCENARIOS.md](../docs/UI_SCENARIOS.md)를 함께 업데이트**하고, 응답에서 변경된 시나리오 ID(`Sx-y`)를 유저(형님)에게 명시적으로 알리세요.
2. **시나리오 ID 수명주기 규칙**:
   - **신규 시나리오**: 해당 Phase의 다음 순번 ID(`S2-9`, `S7-8` 등)를 부여합니다.
   - **삭제 시나리오**: 기존 ID를 **절대 재사용하지 말고**, `docs/UI_SCENARIOS.md` 하단의 `Deprecated Scenarios` 표로 이동해 과거 테스트 매핑·커밋 기록의 참조가 깨지지 않게 유지합니다.
3. **영구 문서 네이밍**: `UI_SCENARIOS.md` 및 아래 연계 대응 문서 4종은 파일명에 `plan`을 넣지 않아 7일 경과 아카이브(`scripts/archive-old-plans.mjs`) 대상에서 제외됩니다.

## 2. 연계 대응 문서 4종 동기화 매트릭스
변경 성격에 따라 아래 연계 문서를 **시나리오 ID(`Sx-y`) 기준**으로 함께 갱신하세요:

| 변경 내용 | 함께 업데이트할 대응 문서 |
| :--- | :--- |
| 단위 테스트/성능 계약 추가·삭제 또는 릴리즈 QA 체크 항목 변경 | [docs/TEST_COVERAGE_MATRIX.md](../docs/TEST_COVERAGE_MATRIX.md) |
| 단축키, `Escape` 우선순위, 포커스 트랩/IME, `z-index`, 테마/Zero-Blur 규격 변경 | [docs/INTERACTION_AND_SHORTCUT_SPEC.md](../docs/INTERACTION_AND_SHORTCUT_SPEC.md) |
| 에러 처리, 타임아웃, 백오프, 폴백, 크래시 복구 경로 변경 | [docs/FAILURE_MODES_AND_RECOVERY.md](../docs/FAILURE_MODES_AND_RECOVERY.md) |
| `%APPDATA%/jjdr/*.json`, `localStorage`, `IndexedDB`, 캐시 상한, 핵심 상태 머신 변경 | [docs/STATE_AND_PERSISTENCE_SCHEMA.md](../docs/STATE_AND_PERSISTENCE_SCHEMA.md) |

## 3. UI 변경 시 3축 동기화 체크리스트
- [ ] **코드·인터페이스**: [APP_MAP.md](../APP_MAP.md) / `docs/app_map/*.md` 업데이트 + `npm run check:map` PASS
- [ ] **사용자 시나리오·대응 규격**: `docs/UI_SCENARIOS.md` + 해당 대응 문서 업데이트
- [ ] **성능 가드레일**: 성능 규칙 추가/변경 시 [important/performance_guidelines.md](performance_guidelines.md) 동기화 + `npm run check:perf` PASS
- [ ] **리뷰 도메인 불변식**: 리뷰 내부 로직·엣지케이스 변경 시 [docs/REVIEW_SYSTEM_INVARIANTS.md](../docs/REVIEW_SYSTEM_INVARIANTS.md) / [important/review_guardrails.md](review_guardrails.md) 동기화 + `npm run check:review` PASS
- [ ] **Flow 도메인 불변식**: Flow 개발 모드(AIDLC) 시나리오·로직·UI 변경 시 [docs/FLOW_DEVELOPMENT_MODE_SPEC.md](../docs/FLOW_DEVELOPMENT_MODE_SPEC.md) / [important/flow_guardrails.md](flow_guardrails.md) 동기화 + `npm run check:flow` PASS
