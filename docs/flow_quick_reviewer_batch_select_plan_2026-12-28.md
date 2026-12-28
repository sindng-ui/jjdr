# Flow 코드 리뷰 단계 추천·즐겨찾기 리뷰어 다중 선택 일괄 요청 & 재리뷰 선택 개선 계획

- **작성일**: 2026-12-28
- **대상 단계**: Development Flow Stage 5 (`code_review`) — `FlowCodeReviewWorkspace` → `FlowPrReviewPanel` → `FlowQuickReviewerBanner` / `FlowRerequestPanel`
- **관련 시나리오 / 불변식**: `S10-2`, `F6`, `F-INV-13`, `F-INV-16`, `R-INV-06`

---

## 1. 배경 및 해결 과제
1. **초기 리뷰 요청 즉시 발송 문제**:
   - 기존 `FlowQuickReviewerBanner`에서 즐겨찾기/추천 리뷰어 칩을 클릭하면 즉시 단건 `submitTeamReviewRequest`가 전송되어 여러 리뷰어를 함께 고르거나 모델 등급(`고급`/`중급`/`하급`)을 바꿀 여유가 없었음.
   - 즐겨찾기가 5~8명 등록되어 있어도 `maxCount: 4` 고정으로 일부 즐겨찾기 리뷰어가 잘려 보이지 않았음.
2. **모델 등급 기억 부재**:
   - 매 PR/워크트리 전환 시 모델 등급이 항상 기본값(`중급`)으로 초기화되어 반복적으로 등급을 다시 눌러야 했음.
3. **재리뷰(`Re-req`) 대상 및 등급 변경 불가**:
   - 기존 `FlowPrReviewPanel`의 `[재리뷰 요청 (Re-req)]` 버튼은 클릭 즉시 기존 리뷰어·기존 등급으로 바로 요청을 보내, 재리뷰 시 대상 리뷰어를 일부만 고르거나 즐겨찾기 팀원을 추가하거나 모델 등급을 변경할 수 없었음.

---

## 2. 콤팩트 UI 및 동작 설계

### 2.1 초기 추천 리뷰어 배너 (`FlowQuickReviewerBanner.tsx`) — 3줄 콤팩트 구조
- **1행**: `✨ 추천 리뷰어 빠른 요청` + `[전체 선택]`/`[선택 해제]` 토글(2명 이상 시) + `[고급 | 중급 | 하급]` 세그먼트 컨트롤.
- **2행**: 다중 선택 토글 칩(`aria-pressed`, 최대 4명 선택, 즐겨찾기 5~8명 노출 지원 `Math.max(4, Math.min(8, favoriteCount))`).
- **3행**: 상시 노출 단일 일괄 요청 CTA 버튼 (`0명` 비활성 → `1~4명` 강조 활성 `리뷰 요청하기 (N명 · 등급) N/4`).
- 전송 실패/Draft PR 시 기존 선택 유지, 전송 완료/이미 지정된 핸들만 선택에서 정리.

### 2.2 모델 등급 영속화 (`localStorage`)
- 키: `jjdr.flow_quick_review_tier.v1` (`src/utils/flowQuickReviewers.ts`)
- `FlowQuickReviewerBanner`와 `FlowRerequestPanel` 양쪽에서 등급 변경/요청 시 즉시 저장하여 PR·워크트리·재실행 간 마지막 선택 등급을 공유·복원.

### 2.3 인라인 재리뷰 선택 패널 (`FlowRerequestPanel.tsx` + `FlowPrReviewPanel.tsx`)
- `assignments.length > 0` 상태에서 `[재리뷰 요청 (Re-req)]` 클릭 시 콤팩트 인라인 3줄 선택 패널을 토글 오픈.
- 기본 선택: `actionable`(`changes_requested`/`commented`) 리뷰어 우선, 없으면 기존 지정 리뷰어 전체(최대 4명).
- 후보 칩: 기존 지정 리뷰어 전원(상태 라벨 포함) + 미지정 즐겨찾기/최근/이력 팀원 표시로 재리뷰 시 대상 변경·추가 가능.
- 선택한 등급으로 `resolveReviewerTiersPayload`를 구성해 `rerequestAuthoredTeamReviews` 호출(동일 커밋에서도 등급 변경 시 `R-INV-06` 중복 가드 자동 통과, 동일 커밋+등급 스킵 시 15초 `[동일 커밋 강제 재요청]`에도 선택한 등급 유지).

---

## 3. 변경 파일 목록
- `[NEW]` `src/utils/flowQuickReviewers.ts` — 다중 선택, 상한, 등급 영속화, 재리뷰 후보/기본값 순수 헬퍼
- `[NEW]` `src/utils/flowQuickReviewers.test.ts` — 순수 헬퍼 단위 테스트
- `[MODIFY]` `src/components/flow/FlowQuickReviewerBanner.tsx` — 다중 선택 + 기억 등급 + 일괄 요청 콤팩트 배너
- `[NEW]` `src/components/flow/FlowRerequestPanel.tsx` — 재리뷰 대상·등급 선택 콤팩트 인라인 패널
- `[MODIFY]` `src/components/flow/FlowPrReviewPanel.tsx` — `FlowRerequestPanel` 연동 및 선택 등급 기반 재요청/강제 재요청
- `[MODIFY]` `src/components/flow/FlowCodeReviewWorkspace.tsx` — 안내 문구 보정
- `[MODIFY]` `src/utils/__tests__/flowHardening.test.ts`, `package.json` — 회귀 계약 보강 및 `check:flow` 스위트 연동
- `[MODIFY]` `docs/app_map/flow.md`, `docs/FLOW_DEVELOPMENT_MODE_SPEC.md`, `important/flow_guardrails.md`, `docs/UI_SCENARIOS.md`, `docs/STATE_AND_PERSISTENCE_SCHEMA.md`, `docs/TEST_COVERAGE_MATRIX.md`

---

## 4. 검증 명령
- `npm run check:flow`
- `npm run check:perf`
- `npm run check:review`
- `npm run check:map`
- `npm run build`
