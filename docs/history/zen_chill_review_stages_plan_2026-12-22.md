# 구현 계획서: Time to Chill 요청한 리뷰 단계 구분 & 상태 시각 문법 개선 (2026-12-22)

## 1. 목표
1. **Default 테마 Time to Chill(`Quiet Lounge`) 2단계 Whisper 구분 (안 1-A)**:
   - 기존 단일 `rounded-2xl` 헤어라인 시트 구조를 유지하면서 모든 리뷰어가 응답 완료된 PR(`확인 · 액션`: `수정요청` → `코멘트` → `전원 승인` 순)을 상단, 아직 `대기` 리뷰어가 있는 PR(`리뷰 받는 중`)을 하단으로 구분.
   - 두 그룹이 모두 존재할 때만 시트 안에 초슬림 마이크로 라벨(`10.5px`)과 `1px solid var(--card-border)` 구분선을 표시하고, 한 그룹만 존재할 때는 서브 라벨을 생략하고 헤더 옆 은은한 보조 표기만 노출.
2. **신호등 3색 + 코멘트 무채색 & 마이크로 아이콘 문법 (안 2-A)**:
   - `대기`(`requested`)를 7개 테마 전부에서 일관된 노란색(`--warn-fg`)으로 통일.
   - 초록색(`--ready-fg`)은 `승인`(`approved`) 전용으로 제한하고 소프트 필 + `✓` 체크 아이콘 적용.
   - `코멘트`(`commented`)는 새 색상 추가 없이 무채색 고대비(`--text-primary`) + 말풍선 아이콘(`MessageSquare`)으로 분리.
   - 각 행 좌측 `w-3` 고정 정렬 슬롯에 상태별 인디케이터(`✓` / `💬` / 빨간 점 / 노란 점) 배치.
3. **보너스 3종 모두 적용**:
   - 두 그룹 공존 시 `리뷰 받는 중` 행 제목을 `--text-secondary`로 미세 톤 다운(hover/focus/팝오버 열림 시 `--text-primary` 복원, `.zen-chill-row-waiting`).
   - Hero 서브타이틀(`buildChillQuietSubtitle`)에 `ready to check` / `approved` / `waiting` 단계 카운트 연동(기존 시그니처 100% 하위 호환).
   - 공용 팝오버(`ZenOutgoingPrPopover`) 및 Scenic 스트립(`ZenChillOutgoingStrip`)에도 동일한 `대기(노랑)` · `승인(초록 ✓)` · `코멘트(무채색 💬)` 문법과 단계 정렬 순서 적용.

## 2. 변경 파일
- **신규**: `src/utils/zenChillOutgoing.ts`, `src/utils/zenChillOutgoing.test.ts`
- **수정**: `src/utils/zenChillOverview.ts`, `src/utils/zenChillOverview.test.ts`, `src/components/zen/ZenEmptyBriefing.tsx`, `src/components/zen/ZenChillClassicReviews.tsx`, `src/components/zen/ZenOutgoingPrPopover.tsx`, `src/components/zen/ZenChillOutgoingStrip.tsx`, `src/styles/zenMode.css`
- **문서**: `docs/app_map/frontend_zen.md`, `docs/UI_SCENARIOS.md` (`S5-4`), `docs/TEST_COVERAGE_MATRIX.md` (`S5-4`)

## 3. 검증 기준
- `npm run test` PASS
- `npm run check:perf` PASS (Zero-Blur, 900줄 상한, 구독 격리)
- `npm run check:map` PASS
- `npm run build` PASS
