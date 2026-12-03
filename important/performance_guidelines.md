# Important: JJDR Performance Guardrails (필수 숙지 성능 규칙)

> **자동 검증 강제**: 아래 규칙을 어기면 `npm run check:perf` / `npm run test` / `cargo test`가 즉시 실패합니다. 상세 배경은 [docs/PERFORMANCE_GUIDELINES.md](../docs/PERFORMANCE_GUIDELINES.md)를 참조하세요.

1. **구독 격리 (Zero Re-Render)**
   - `src/components/{board,attention,terminal,layout,shared,zen}/**/*.tsx`에서 `useAppStore`로 `s.computed.allSessions`, `s.terminals`, `s.previews` 전체 맵을 직접 구독하지 마세요 (`useShallow` 원자 셀렉터 / `terminals[addr]` O(1) 조회 / 경량 시그니처 문자열 사용).
   - 60fps 드래그·레버·틸트는 `useState` 대신 `ref` + 직접 DOM `style.transform`을 사용하세요.

2. **메모리·버퍼 상한 (Bounded Memory)**
   - XTerm Scrollback 기본 `20,000` (`5,000~50,000`), Split `5,000~10,000`, Attach History 기본 `10,000` (`2,000~20,000`). FE(`performanceSettings.ts`) ↔ BE(`projects.rs`) 상수를 1:1 일치시키세요.
   - 모든 장기 맵(`ackTurns` 300, `autoMissionByWorktree` 150, `zen*` 200, `PrReviewCache` 256, `PrIssueCommentCache` 128)의 상한·삭제 경로를 유지하세요.
   - `finished` 터미널(5분) GC와 `AttachManager::cleanup_channel_maps` 3종 맵 해제를 유지하세요.

3. **핫 패스·백그라운드(BG) 절전 & Zero-Blur**
   - `preview.rs` 읽기 `<= 150`줄(현재 `120`) + `fnv1a_64` 해시 스킵(`is_urgent` 포함) 유지.
   - Worker는 구조(`compute_delta`)와 프리뷰(`patch_previews`)를 분리해 객체 참조를 보존하세요.
   - BG 절전(`mainInBackground`: 폴링 `8s → 30s`, Canvas 정지, `:root[data-jjdr-idle="true"]` CSS 무한 애니메이션 일시정지)을 유지하고 새 무한 애니메이션은 Idle 규칙에 반드시 추가하세요.
   - `backdrop-blur`, `filter: blur()` 사용을 전면 금지하며 모든 소스 파일은 `900`줄 이하로 유지하세요.
