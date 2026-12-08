# 구현 계획서 — `Ctrl+Shift+F` 검색 버그 수정 & Reviews Incoming Completed 고도화 & 자동 리뷰 소요시간 코멘트 첨부

> 작성일: 2026-12-08  
> 대상: `jjdr` v0.7.12+

## 1. 구현 항목 요약

1. **`Ctrl+Shift+F` 워크스페이스 검색 버그 근본 수정 & 500줄 초과 파일 분리**
   - `WorkspaceSearchModal.tsx` (기존 606줄): 바깥 모달에 명시적 높이 `h-[min(76vh,680px)]`를 부여해 `@tanstack/react-virtual` 결과 스크롤 박스가 `0px`로 붕괴되던 원인을 제거. 로딩 상태(`검색 중...`) 추가 및 `WorkspaceSearchRow.tsx` / `workspaceSearch.ts`로 모듈 분리.
   - `src-tauri/src/commands/workspace_search.rs`: `files.rs` (기존 875줄)에서 분리. `git grep`에 `-c grep.heading=false -c grep.break=false --no-heading` 강제, 비-ASCII 대소문자 무시 queries Rust `regex::Regex` 폴백 전환, 단조 세대 취소 가드(`send_if_modified` + `WORKSPACE_SEARCH_GEN.load`)로 동시 타이핑 취소 레이스 차단, 단위 테스트 추가.

2. **자동 리뷰 완료 시 소요시간 GitHub PR 코멘트 자동 첨부 (`comment_footer.rs`)**
   - `jobs.rs` & `launcher.rs`: `review_started_ms` / `review_duration_ms` 필드 추가 (Fallback 재실행 시에도 최초 리뷰 시작 시각 보존).
   - `github_api_types.rs` / `github_api_mutations.rs` / `completion.rs` / `monitor.rs`: 완료 시 매칭된 최신 GitHub 리뷰 또는 이슈 코멘트(`id`, `body`, 제출 시각)를 찾아 정확한 `review_duration_ms`를 산출하고, `<!-- jjdr:review-meta -->` 마커 기반 멱등 메타 푸터(소요시간·모델 등급·Fallback 여부·Round)를 GitHub 코멘트 및 로컬 MD 리포트에 best-effort 자동 첨부.

3. **Reviews 탭 Incoming Auto-Reviews `Completed` 고도화 (`incomingCompletedFilter.ts` + 2개 컴포넌트)**
   - **다중 토큰 검색**: PR `#번호` / 숫자 / 제목 / `@작성자` / 프로젝트 / 브랜치 / AI / 모델 / 등급(`고급`/`중급`/`하급`/`fallback`) 검색.
   - **다중 묶어보기**: `시간순`, `PR별`(총 몇 회 리뷰됐는지 `N회` 배지 · `최신순`/`많이 온 순` 정렬 · `🔥 Hot ×3+` 배지 · 평균 소요시간), `등급별`, `작성자별`, `프로젝트별` (`localStorage` 영속화).
   - **의미 있는 퀵 필터 & 추가 아이디어 1~4 전부 적용**:
     1. Fallback 전환 패턴 배지 (`고급→하급 N · 중급→하급 M` + CLI별 건수)
     2. PR별 평균 소요시간 & 3회+ Hot PR 배지
     3. 필터링된 완료 이력 마크다운 요약 표 1클릭 복사 (`Copy MD`)
     4. 기간 필터 (`전체` / `오늘` / `7일`) + 속성 필터 (`Fallback 동작` / `재리뷰 2회+` / `로컬 MD만`)
   - 접힘 상태(`!historyOpen`)에서는 필터/그룹 연산을 0-cost 스킵하고, 필터 활성 시 `[Clear (N)]`로 필터된 항목만 안전 삭제.
