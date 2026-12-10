# 구현 계획서: 글로벌 자동승인 대상 범위 설정 (`auto_review_only` 기본값 / `all`)

> 작성일: 2026-12-10 · 대상 시나리오: `S1-2`

## 1. 배경 및 목표
- 기존 `자동승인 ON`은 권한 프롬프트(`permission`/`approval`/`confirm`)가 뜬 모든 live 터미널을 구분 없이 자동 승인함.
- 글로벌 설정(Settings → 일반 탭)에 **자동승인 대상 범위** 선택 옵션을 추가하여:
  - **기본값 (`auto_review_only`)**: PR 자동 리뷰(`auto_review`) 세션만 자동 승인하고, 개발 중인 워크트리 세션은 사용자가 직접 확인(OS 알림도 정상 노출).
  - **추가 옵션 (`all`)**: 자동 리뷰뿐 아니라 개발 중인 워크트리·외부 AI 세션까지 모두 자동 승인.
- **추가 아이디어(승인됨)**: 상단 바 `AutoApproveTogglePill`이 ON일 때 활성 범위를 간결하게 표시(`자동승인 ON · 리뷰` / `자동승인 ON · 전체`)하고 툴팁·토스트 안내 문구 동기화.

## 2. 구현 요약
1. **Rust 백엔드**:
   - `src-tauri/src/herdr/auto_approve.rs`: `AutoApproveScope`(`AutoReviewOnly` 기본값, `All`), `is_auto_review_terminal` (`jjdr.role=auto_review` / `jjdr.request_id` / `*-rev-pr<N>-<id>` 경로 3중 판별), `is_terminal_permission_approval_pending_for_scope`, `AutoApproveState::set_scope`, `PersistedAutoApprove.scope`(`#[serde(default)]`) 추가. 900줄 상한 준수를 위해 단위 테스트를 `src-tauri/src/herdr/auto_approve_tests.rs`로 분리.
   - `src-tauri/src/herdr/events.rs`, `src-tauri/src/commands/terminals.rs`, `src-tauri/src/lib.rs`: `set_auto_approve_scope` IPC 커맨드 추가, `%APPDATA%/jjdr/auto_approve.json` 영속화 및 부팅 시 `enabled` 복원 전 `scope` 선복원.
2. **프론트엔드 상태·로직·브릿지**:
   - `src/types/domain.ts`: `AutoApproveScope`, `AutoApproveStatus.scope`.
   - `src/services/tauriAutoApproveBridge.ts`: `setAutoApproveScope` 전용 브릿지 분리(`tauriBridge.ts` 900줄 상한 유지).
   - `src/store/uiStoreHelpers.ts` 분리(`useUiStore.ts` 900줄 상한 유지) 및 `autoApproveScope` 상태 동기화.
   - `src/workers/dashboardLogic.ts` (`isAutoReviewTerminal`, `isPermissionApprovalPendingForScope`) & `src/hooks/useHerdrSync.ts` (활성 범위에 해당하는 세션만 OS 알림 억제).
3. **프론트엔드 UI**:
   - `src/components/modals/settings/GeneralSettingsTab.tsx`: Zero-Blur `자동승인 대상 범위` 라디오 카드 2종 추가(클릭 즉시 저장·적용).
   - `src/components/layout/AutoApproveTogglePill.tsx`: ON 시 `자동승인 ON · 리뷰` / `자동승인 ON · 전체` 라벨, 범위별 툴팁 및 토스트 문구 반영.
