# JJDR 이슈 수정 및 개선 구현 계획서 (Phase 1 ~ Phase 5)

형님께서 요청하신 9가지 이슈/개선사항 + 보너스 개선 2건 + Companion Rail `Reviews` 탭 진입점을 5개 Phase로 나누어 구현 및 검증합니다.

## Phase 1: Radar 카드 슬림화 & 토끼 앱 아이콘 교체 (1번, 3번)
- `src/components/board/RadarWorktreeRow.tsx`: 우측 hover 버튼 3개(`터미널 열기`, `Diff`, `PR`) 삭제 후 `⋯` 점 세 개 버튼만 유지, 미사용 import/구독 정리.
- `src-tauri/icons/app-icon.svg`: 좌측 상단 `BrandMascotIcon` 토끼 마스코트 + `--brand-bg` 스쿼클 벡터 아이콘 제작.
- `npx tauri icon`: `32x32.png`, `128x128.png`, `128x128@2x.png`, `icon.png`, `icon.ico` 재생성, `src-tauri/tauri.conf.json` 반영, `public/favicon.svg` & `index.html` 연결.

## Phase 2: AI 터미널 한글 `Shift+Enter` & 빈 화면/`복구` 근본 해결 (2번, 4e번 + 보너스 2)
- `src/utils/xtermImeShiftEnter.ts` (+ `xtermImeShiftEnter.test.ts`): IME 조합(`compositionstart`/`compositionend`) 직후 `setTimeout(0)` 지연 발행 전 `Shift+Enter`가 먼저 전송되는 순서 역전을 막기 위해 조합 직후 `Shift+Enter`를 보류했다가 확정 문자 전송 직후 `\x1b[13;2u` 순차 전송(24ms 안전 폴백 포함).
- `src/utils/xtermRevealGate.ts` (+ `xtermRevealGate.test.ts`): `capTimer` 만료 시 무조건 `reveal` 및 `hardTimeoutMs`(1200ms) 안전망 추가.
- `src-tauri/src/herdr/attach_mgr.rs` & `src-tauri/src/commands/attach.rs`: `detach` 동기 `await`로 채널 ID 재사용 레이스 차단, `attach_terminal`에 `reset_stream` 옵션 및 재어태치 시 1회 SIGWINCH 리사이즈 너지 추가.
- `src/services/tauriBridge.ts` & `src/hooks/useXtermSession.ts` & `src/components/terminal/{AttachedTerminalDrawer,TerminalDrawerHeader}.tsx`: `forceRefresh` 시 즉시 `opacity: 1` 복원 + 안전 DOM 렌더러 폴백 + `stream_herdr` 강제 재연결 + `복구` 버튼 툴팁에 현재 렌더러 상태(`WebGL` / `DOM 안전모드`) 표시.

## Phase 3: Companion Rail 미리보기 · 단축키 · 리뷰 구분 & 진입점 (4a, 4b, 4c + 보너스 1)
- `src/hooks/useDashboardWorkerSync.ts`, `src-tauri/src/herdr/{preview,events,protocol}.rs`: Companion Rail 모드에서 백그라운드 프리뷰 유예 해제, 긴급 프리뷰 쿨다운 대기 보장, 상태 전환 후 700ms 정착 리드, TUI 하단 크롬 필터 보강.
- `src/components/rail/{CompanionActiveList,CompanionNowCard}.tsx`: 펼침/선택 시 즉시 `requestPreviewRefresh` + 자동 하단 스크롤 + `CompanionNowCard` 리뷰 알림에 `[AI 코멘트 반영]` 버튼 추가(보너스 1).
- `src/hooks/useGlobalShortcuts.ts`, `src/utils/xtermHelpers.ts`: Companion Rail 상태에서 `Ctrl+1/2/3/4` 입력 시 저장된 Full 크기로 창 확장 후 해당 탭 이동.
- `src/components/rail/CompanionReviewsStrip.tsx`: `Reviews` 글씨 바로 오른쪽에 큰 앱 `Reviews` 탭 진입 버튼 추가, 내가 요청한 리뷰(`보낸 요청`)와 남이 나에게 요청한 리뷰(`받은 리뷰`)를 초슬림 구분선·마이크로 라벨·좌측 강조 바로 구분.

## Phase 4: `AI 코멘트 반영` 프롬프트 Pre-define 설정 (4d번)
- `src-tauri/src/store/team_settings.rs`, `src/types/domain.ts`, `src/utils/{teamSettings,prWorktreeActions}.ts`: `comment_fix_prompt_template` 설정 모델·정규화·변수 치환 추가.
- `src/components/zen/settings/{ReviewPromptTemplateCard,ZenReviewPromptsPanel,ZenReviewSettingsWorkspace}.tsx`: `Prompts` 설정 탭에 `AI 코멘트 반영 프롬프트` 편집 카드 추가 및 저장/복원 연동.
- `src/components/zen/ZenOutgoingReviewsColumn.tsx`, `src/components/team/ReviewCommentAlertModal.tsx`, `src/components/rail/CompanionNowCard.tsx`: pre-defined 프롬프트 적용.

## Phase 5: `codex(고급) → gemini` 리뷰 오작동 수정 & 전체 검증 (4f번)
- `src/utils/teamReviews.ts`, `src/components/team/ReviewerPickerModal.tsx`: 리뷰어 선택 후 상단 기본 모델 등급을 `고급`으로 변경해도 이미 선택된 리뷰어에 반영되지 않던 버그 수정 (`resolveReviewerTiersPayload`).
- `src-tauri/src/commands/team_author.rs`: `submit_team_review_request` 및 `rerequest_authored_team_review`에서 PR 본문 마커 v2(`reviewer_tiers`)를 먼저 업데이트한 뒤 `request_pr_reviewers`를 호출하도록 순서 교정.
- `src-tauri/src/team/launcher.rs`: 실행 시 `요청등급 → 실행등급 · CLI · 모델 · argv` 진단 로그 기록 추가.
- `docs/app_map/*.md` 갱신 후 `npm run check:map`, `npm run check:perf`, `npm run test`, `npm run build`, `cargo test` 검증.
