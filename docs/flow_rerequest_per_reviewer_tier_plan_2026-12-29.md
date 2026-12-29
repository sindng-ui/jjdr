# Flow 코드리뷰 재요청 리뷰어별 모델 등급 지정 & 4축 최종점검 수정 계획 (2026-12-29)

## 1. 구현 범위 — Flow Stage 5 재리뷰 요청 시 사람별 모델 등급(`고급/중급/하급`) 지정

Rust 백엔드(`rerequest_authored_team_reviews`)와 Tauri 브릿지(`rerequestAuthoredTeamReviews`)가 이미 `BTreeMap<String, ReviewModelTier>` / `Record<string, ReviewModelTier>`를 완벽히 지원하므로, 프론트엔드 유틸리티와 UI를 업그레이드하여 초기 리뷰 요청(`ReviewerPickerModal`)과 동일한 개별 등급 지정을 구현합니다.

- `src/utils/flowQuickReviewers.ts`:
  - `lookupReviewerTier`, `resolveRerequestTierMap`, `setRerequestReviewerTier`, `pruneRerequestTierOverrides`, `applyBulkRerequestTier`, `getUniformRerequestTier`, `formatRerequestCtaTierSummary`, `formatRerequestTargetsWithTiers` 순수 함수 추가.
  - 이전 라운드 지정 리뷰어의 `assignment.requested_tier`를 사람별로 자동 복원하고, 미지정/신규 리뷰어는 `defaultTier`를 폴백.
- `src/components/flow/FlowRerequestPanel.tsx`:
  - Row 1: 상단 우측 `일괄 [고급 | 중급 | 하급]` 컨트롤 (혼합 시 중립 상태, 클릭 시 선택 전원 일괄 적용).
  - Row 3 (신규, 0-DOM when empty): 선택된 리뷰어별 행에 공용 `ReviewerTierSegmentedControl` + 선택 해제 `×` 버튼 배치.
  - Row 4: CTA 라벨에 단일/혼합 등급 요약(`재리뷰 요청 (2명 · 고급 1 · 하급 1)`) 표시.
  - React 19 StrictMode 순수성 준수(중첩 `setState`·업데이터 내 사이드이펙트 0건), Zero-Blur, `F-INV-14`(`jjdr-run-spinner` 금지) 준수.
- `src/components/flow/FlowPrReviewPanel.tsx`:
  - `handleRerequest` / `handleRerequestSubmit` / `forceOffer`가 리뷰어별 `tierByReviewer` 맵을 그대로 전달·보존.
  - Flow 타임라인 이벤트(`flowRecordReviewEvent`), `04-pr-log.md`(`flowAppendPrLog`), 강제 재요청 버튼에 혼합/단일 등급 포매팅 적용.
  - Stage 5 상단 리뷰어 칩에 현재 요청 모델 등급(`· 고급/중급/하급`) 경량 표기.

## 2. 4축 최종점검(Final Check) 발견 이슈 및 일괄 수정

1. **[상 · Regression/Edge Case]** `src/utils/docSplitWorkspace.ts`: 터미널 드로어가 닫힌 상태에서 다른 워크트리의 문서를 열고 `[우측 터미널]` 클릭 시 이전 워크트리의 살아있는 `attachedAddress` 때문에 문서 워크트리 터미널로 재바인딩되지 않던 버그 수정 + 단위 테스트 추가.
2. **[중 · CPU]** `src/components/flow/FlowGlanceStrip.tsx`: AI 실행 중 카드 헤더와 현재 단계 칩에 `.jjdr-run-spinner-xs`가 동시에 2개 회전하던 중복 애니메이션을 활성 단계 칩 단일 스피너 + 헤더 `--run-fg` 콤파스로 정리.
3. **[중 · Codex 일관성]** `src/components/terminal/TerminalPresetBar.tsx`: Codex 첨부 채널 전송 후 엔터 대기 시간을 `220ms` → `280ms`로 `CODEX_PASTE_TO_ENTER_DELAY_MS`와 통일.
4. **[하 · Re-render]** `src/components/zen/ZenScenicEmptyHud.tsx`: 인라인 스피너 스타일 객체를 모듈 상수 `SCENIC_SPINNER_STYLE`로 호이스팅.
5. **[하 · Re-render]** `src/components/zen/ZenChillClassicFlowRow.tsx`: 행 배경 인라인 스타일 객체를 `ROW_POPOVER_OPEN_STYLE` / `ROW_RUNNING_BG_STYLE` 모듈 상수로 호이스팅.

## 3. 검증 및 베타 릴리즈 계획

- `npm run test`, `npm run check:flow`, `npm run check:perf`, `npm run check:review`, `cargo test --manifest-path src-tauri/Cargo.toml`, `npm run check:map`, `npm run build` 전수 통과.
- 기능 커밋 후 `npm run version:beta`(`0.9.3-beta.2` → `0.9.3-beta.3`) 커밋 및 `git push origin main` 반영.
