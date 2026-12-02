# 자동 리뷰 3-Tier AI 모델 라우팅 & Zen Reviews 풀-폭 설정 이관 구현 계획서

- **작성일**: 2026-12-02
- **목표**:
  1. `Settings → Team Orchestration`에는 기능 ON/OFF 및 GitHub/GHE 연결·인증 인프라 설정만 남기고, 세부 자동 리뷰 설정(AI 모델, 워커 정책, 프롬프트, 제외 필터, 진단 로그)을 `Zen → Reviews`의 **풀-폭(Full-Width) 인라인 워크스페이스**로 이관하여 접근성과 입력 가독성을 대폭 개선.
  2. 자동 리뷰 AI 모델 체계를 기존(1순위/2순위 + 회차별 `rereview_model_tiers`)에서 **고급(`high`) / 중급(`medium`, 기본값) / 하급(`low`, Fallback 겸용)** 3티어로 단순화하고, 요청자가 **리뷰어 사람별로 등급을 지정**할 수 있으며, 리뷰어 PC에서 고급/중급 진행 불가(Quota/429/오류) 시 **하급 모델로 자동 Fallback**하도록 개편.
  3. **채택된 추가 제안 반영**:
     - Outgoing 리뷰어 칩에서 `[↻ Re-req]` 시 **등급을 변경해 재요청** 가능.
     - 3티어 설정 화면에 **미설정 / 하급 Fallback 동일 모델(미동작 위험) 경고 배지** 제공.
     - **1차 리뷰 / 재-리뷰 프롬프트 2개 구분은 그대로 유지**.

---

## 1. 아키텍처 변경 요약

### 1.1 설정 책임 분리 (Settings vs Zen → Reviews)

| 영역 | 담당 항목 | 비고 |
| :--- | :--- | :--- |
| **Settings → Team Orchestration** | • 마스터 **Enabled / Disabled**<br>• 상태 배너 (`active`/`paused`/`error`, `Sync Now`)<br>• **GitHub / GHE Host 오버라이드**, **ID + `gh 자동 감지`**, **`Test GitHub Auth`**, **ETag 폴링 주기(30~300초)**<br>• 현재 3티어 요약 + **`[Zen → Reviews 세부 설정 열기 →]`** 1클릭 점프 | 최초 연결 설정에 집중. 저장 시 최신 스토어의 세부 설정 보존 머지. `enabled: false` 시 `zenReviewSettingsOpen` 자동 닫힘. |
| **Zen → Reviews → ⚙ Settings (풀-폭)** | • **Models & Workers**: 3열 가로 카드(`[고급] \| [중급(기본)] \| [하급(Fallback)]`) + 큼직한 입력부 + 카드별 CLI/ENV 미리보기 + Fallback 경고 배지 + 동시 상한/Worktree 삭제 시점<br>• **Prompts**: 좌/우 2열 분할 (`1차 리뷰` \| `재-리뷰 2회차+`), 변수 칩 삽입, 풀-높이 textarea (`min-h-[340px] flex-1`)<br>• **Filters**: 2×2 넉넉한 입력 카드 + 제외 프로젝트 토글 + 큐 상한<br>• **Diagnostics**: 풀-높이 진단 로그 + 종류별 필터 칩 + Refresh/Clear | `ZenModeView` 자동 Inbox 복귀 가드 및 `useGlobalShortcuts` `Esc` 최우선 닫기 연동. |

### 1.2 3-Tier 모델 프로토콜 (PR 본문 숨김 마커 v2 확장)

```html
<!-- jjdr:auto-review {
  "v": 2,
  "reviewers": ["minsu", "younghee"],
  "sha": "abc123...",
  "ts": 1764600000,
  "reviewer_ts": { "minsu": 1764600000, "younghee": 1764600000 },
  "reviewer_tiers": { "minsu": "high", "younghee": "medium" }
} -->
```

- **기본값**: 요청 시 기본 선택 등급 및 구버전 마커(티어 미기재) 기본값 = **`medium` (중급)**.
- **하위 호환 100%**:
  - 구버전 팀원 마커 → `effective_tier_for`가 `ReviewModelTier::Medium` 반환.
  - 신버전 마커 → 구버전 `serde_json`은 알 수 없는 `reviewer_tiers` 필드 무시.
  - 타 팀원 보호: 리뷰어 추가/재요청/제거 시 대상 리뷰어의 `reviewer_tiers`만 갱신/제거.

### 1.3 리뷰어 PC 모델 해석 & 하급 Fallback 규칙

1. **티어 해석 (`resolve_worker_spec_for_tier`)**:
   - `high` / `medium` / `low` 각 슬롯은 독립된 `{ agent, model }` 쌍을 가짐 (타 티어 모델명 누수 원천 차단).
   - `agent`가 비어 있으면 `project.default_agent` 상속 (그것도 비면 `"claude"`).
   - `model`은 `--model`/`-m` 플래그 정제(`normalize_model_flag_value`).
2. **자동 Fallback 조건 (`resolve_fallback_worker_spec`)**:
   - 현재 티어가 `high` 또는 `medium`이고 `fallback_used == false`일 때만 후보.
   - `low` 티어의 **최종 해석된 `(low_agent, low_model)`** 이 현재 실행 중인 `(job.agent_id, job.model)`과 **둘 중 하나라도 다르면** Fallback 발동 (**같은 AI CLI 내 하위 모델 전환 포함**, 예: `gemini-3.1-pro` → `gemini-2.5-flash`).
   - 이미 `low`로 요청되었거나, `low` 스펙이 현재 스펙과 완전히 동일하면 무한 재시도를 막기 위해 Fallback 없이 `Failed` 처리 + 진단 로그 기록.
3. **Fallback 트리거 시점 ([monitor.rs](file:///c:/AntigravityWorkspace/jjdr/src-tauri/src/team/monitor.rs))**:
   - ① `detect_quota_exhausted` (429 / quota / rate-limit) 감지 시 즉시 `low` 전환.
   - ② `TerminalCompletionOutcome::Failed` 판정 시(리뷰 산출물 GH/MD 없음 + 비정상 종료/CLI 오류) 아직 `fallback_used == false`이고 `high`/`medium`이라면 `low`로 1회 자동 전환하여 리뷰 완주율 확보.

---

## 2. 단계별 구현 계획

### Phase 1. Backend (Rust) — 3-Tier 스키마, 마커, 라우팅, Fallback & IPC

- **[MODIFY] `src-tauri/src/store/team_settings.rs`**
  - `ReviewModelTier` (`High`, `Medium`, `Low`, `Default = Medium`), `ReviewModelTierConfig { agent, model }` 정의.
  - `TeamOrchestrationSettings`에 `model_tier_high`, `model_tier_medium`, `model_tier_low` 추가.
  - 커스텀/보정 역직렬화 또는 `normalize_legacy_model_fields`를 통해 기존 JSON의 `primary_agent/model` → `model_tier_high`, `fallback_agent/model` → `model_tier_low` 자동 마이그레이션 (`rereview_model_tiers` 및 레거시 필드는 무시/제거).
  - `review_prompt_template`, `rereview_prompt_template`는 유지.
- **[MODIFY] `src-tauri/src/team/marker.rs`**
  - `JjdrReviewMarker`에 `reviewer_tiers: BTreeMap<String, ReviewModelTier>` 추가.
  - `effective_tier_for(&self, github_id)` (미지정 시 `Medium`), `explicit_tier_for(&self, github_id)` 추가.
  - `upsert_jjdr_review_marker_with_tiers` 추가 (기존 `upsert_jjdr_review_marker`는 호환 래퍼 또는 업데이트), `remove_reviewer_from_jjdr_marker` 시 `reviewer_tiers` 정리.
- **[MODIFY] `src-tauri/src/team/types.rs` & `src-tauri/src/team/jobs.rs`**
  - `ReviewRequestPayload.requested_tier: ReviewModelTier` (`#[serde(default)]` = `Medium`).
  - `ReviewAssignmentView.requested_tier: Option<ReviewModelTier>`.
  - `AutoReviewJob.requested_tier: ReviewModelTier`, `AutoReviewJob.actual_tier: ReviewModelTier`.
- **[MODIFY] `src-tauri/src/team/model_routing.rs`**
  - `resolve_worker_spec_for_tier`, `resolve_fallback_worker_spec` 순수 엔진으로 전면 개편 + 단위 테스트.
- **[MODIFY] `src-tauri/src/team/poller_classifier.rs`, `orchestrator.rs`, `launcher.rs`, `monitor.rs`, `manual_rereview.rs`**
  - `poller_classifier`: `build_authored_review_entry`에서 `marker.explicit_tier_for(&login)`을 `ReviewAssignmentView.requested_tier`에 세팅; `extract_incoming_request_for_me`에서 `marker.effective_tier_for(my_github_id)`를 `payload.requested_tier`에 세팅.
  - `orchestrator` / `launcher` / `manual_rereview`: `resolve_worker_spec_for_tier` 사용, `requested_tier` & `actual_tier` 기록.
  - `monitor`: Quota 감지 및 산출물 없는 CLI 에러 실패 시 `resolve_fallback_worker_spec`으로 `low` 티어 자동 전환 + 진단 로그(`fallback_triggered`).
- **[MODIFY / REFACTOR] `src-tauri/src/team/author.rs` & `src-tauri/src/commands/team_author.rs`**
  - `SubmitTeamReviewInput`에 `#[serde(default)] pub reviewer_tiers: BTreeMap<String, ReviewModelTier>` 추가.
  - `rerequest_authored_team_review`에 `model_tier: Option<ReviewModelTier>` 파라미터 추가 (지정 시 해당 등급으로 마커 갱신, `None`이면 기존 마커의 등급 유지).
  - **500줄 리팩토링**: `author.rs` (현재 628줄)의 단위 테스트를 `src-tauri/src/team/author_tests.rs`로 분리해 500줄 이하 유지.

### Phase 2. Frontend 코어 — 타입, 유틸, 브릿지, 스토어 & 단축키 가드

- **[MODIFY] `src/types/domain.ts`**
  - `ReviewModelTier = "high" | "medium" | "low"`, `ReviewModelTierConfig` 추가.
  - `TeamOrchestrationSettings` 3티어 구조 반영 (레거시 필드는 optional로 normalize 입력 호환만 유지).
  - `ReviewAssignmentView.requested_tier`, `AutoReviewJob.requested_tier / actual_tier`, `SubmitTeamReviewInput.reviewer_tiers` 추가.
- **[MODIFY] `src/utils/teamSettings.ts`**
  - `normalizeTeamSettings`에 레거시 `primary_*`/`fallback_*` → `model_tier_high`/`model_tier_low` 자동 마이그레이션 포함.
  - `formatAutoReviewCommandPreview(agent, model)` 유지 + `analyzeModelTierWarnings(team)` 순수 분석기 추가 (추가제안 3번: 고급/중급/하급 동일 모델로 Fallback 미동작 경고, 하급 미설정 안내 등).
  - 불필요한 `rereview_model_tiers` 관련 함수 정리.
- **[MODIFY] `src/utils/teamReviews.ts`**
  - `REVIEW_MODEL_TIER_META` (`high`: 고급, `medium`: 중급, `low`: 하급) 및 `normalizeReviewModelTier` 추가.
  - `formatAssignmentChip`에 `requestedTier` 포함.
- **[MODIFY] `src/services/tauriBridge.ts`**
  - `rerequestAuthoredTeamReview(repoUrl, prNumber, reviewerId, modelTier?)` 파라미터 확장.
- **[MODIFY / REFACTOR] `src/store/useUiStore.ts` + [NEW] `src/store/uiStoreTypes.ts`**
  - `zenReviewSettingsOpen: boolean`, `setZenReviewSettingsOpen(open)`, `openZenReviewSettings()` 추가.
  - **500줄 리팩토링**: `useUiStore.ts` (현재 564줄)에서 인터페이스 타입 정의를 `uiStoreTypes.ts`로 분리해 500줄 이하 유지.
- **[MODIFY] `src/hooks/useGlobalShortcuts.ts` & `src/components/zen/ZenModeView.tsx`**
  - `useGlobalShortcuts`: `zenReviewSettingsOpen`이 true이면 `Esc`로 설정 화면만 닫고 Inbox로 튕기지 않도록 최우선 처리.
  - `ZenModeView`: `zenReviewSettingsOpen`이 true인 동안 `shouldAutoReturnFromReviews` 자동 복귀 유예.

### Phase 3. Settings 슬림화 & Zen → Reviews 풀-폭 설정 워크스페이스

- **[MODIFY] `src/components/modals/settings/TeamOrchestrationSettingsTab.tsx` & `SettingsModal.tsx`**
  - `Settings`에는 `Enabled/Disabled`, 상태 배너(`Sync Now`), GitHub/GHE Host/ID/`Test GitHub Auth`/폴링 주기, 현재 3티어 요약 + **`[Zen → Reviews 세부 설정 열기 →]`** 버튼만 유지.
  - `SettingsModal.handleSave`에서 최신 스토어의 세부 설정 필드 보존 머지 + `enabled: false` 시 `setZenReviewSettingsOpen(false)`.
- **[DELETE] `src/components/modals/settings/TeamRereviewModelTiersSection.tsx`** (및 기존 Settings 전용 중복 섹션 정리)
- **[NEW] `src/components/zen/settings/` (역할별 소형 컴포넌트 분리)**:
  - `ZenReviewSettingsWorkspace.tsx`: 풀-폭 컨테이너, 상단 고정 헤더(`[← Back to Reviews]`, 4탭, 미저장 배지, `[Reset]`, `[Save Changes]`), 안전 머지 저장.
  - `ZenReviewModelsPanel.tsx`: 3열 가로 카드(`고급` | `중급(기본)` | `하급(Fallback)`), 큼직한 입력부, 카드별 CLI/ENV 미리보기, **추가제안 3번 경고 배지**, 동시 상한 & Worktree 삭제 시점.
  - `ZenReviewPromptsPanel.tsx`: 좌/우 2열 분할 (`1차 리뷰` | `재-리뷰`), 변수 칩 클릭 삽입, 풀-높이 textarea.
  - `ZenReviewFiltersPanel.tsx`: 2×2 넉넉한 로컬 제외 필터 카드 + 제외 프로젝트 토글 + 큐 상한.
  - `ZenReviewDiagnosticsPanel.tsx`: 풀-높이 진단 로그 뷰어 + 종류별 필터 칩 + Refresh/Clear.
- **[MODIFY] `src/components/zen/ZenReviewsView.tsx`**
  - 상단 컨트롤 바 우측에 **`[⚙ Review Settings]`** 버튼 추가(Fallback 경고 존재 시 미세 인디케이터 표시).
  - `zenReviewSettingsOpen` 시 `<ZenReviewSettingsWorkspace />` 풀-폭 렌더링.

### Phase 4. 리뷰어별 3티어 지정 UI & Outgoing/Incoming 카드 개선

- **[REFACTOR / MODIFY] `src/components/team/ReviewerPickerModal.tsx`** (현재 679줄 → **500줄 이하 분리 리팩토링**)
  - **[NEW] `src/components/team/ReviewerTierSegmentedControl.tsx`**: 콤팩트 `[고급 | 중급 | 하급]` 세그먼트 버튼 (`React.memo`).
  - **[NEW] `src/components/team/SelectedReviewersTierPanel.tsx`**: 상단 기본 등급 스위처(디폴트 `중급`) + 선택된 리뷰어별 개별 등급 지정 리스트(`@minsu` `[고급|중급|하급]` `[×]`).
  - **[NEW] `src/components/team/ReviewerCandidateRow.tsx`**: 후보 행 컴포넌트 (`React.memo`).
  - 제출 시 `reviewer_tiers` 맵 전송.
- **[MODIFY] `src/components/zen/ZenOutgoingReviewsColumn.tsx` & `src/components/team/AuthorReviewStatusBar.tsx`**
  - 리뷰어 칩에 지정된 등급 배지(`고급`/`중급`/`하급`) 표시.
  - **추가제안 2번**: Outgoing 칩에서 `[↻ Re-req]` 시 **현재 등급 그대로 1클릭 재요청** 또는 **등급 선택 미니 메뉴(`고급`/`중급`/`하급`)로 티어 변경 재요청** 지원.
- **[MODIFY] `src/components/zen/ZenIncomingReviewCard.tsx`**
  - 요청 등급 배지(`고급`/`중급`/`하급`) 및 Fallback 발동 시 `고급 → 하급 Fallback` 명확히 표시.

### Phase 5. 검증, 성능 체크 & 문서/APP_MAP 동기화

1. `cargo test` (Rust 전체 테스트 — `team::*`, `store::team_settings::*`)
2. `npm run test` (Vitest 전체 테스트 — `teamSettings`, `teamReviews`, `zenReviews`, `useUiStore`)
3. `npm run build` (TypeScript + Vite 프로덕션 번들 체크)
4. `npm run check:map` (`APP_MAP.md` 및 `docs/app_map/*.md` 링크·커버리지·용량 자동 검증)
5. **성능 체크**: `React.memo` 격리, 불필요 리렌더 없음, 설정 닫힘 시 진단 로그 IPC 0, Outgoing 티어 표시 추가 API 호출 0 검증.
6. 테스트 결과 `docs/test_results_2026-12-02_auto_review_3tier_zen_settings.txt` 기록 및 `docs/app_map/*.md` 업데이트.
