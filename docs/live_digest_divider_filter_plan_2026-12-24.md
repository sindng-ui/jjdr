# AI 1줄 활동 요약(Live Digest) 가로선·TUI 크롬 차단 및 스마트 단계 표시 구현 계획 (2026-12-24)

## 1. 문제 원인 진단
Radar(`RadarWorktreeRow`), Time to Chill(`ZenChillClassicWorking` / `ZenRunningMissionCard`), TopBar Run 팝오버, Companion Rail, Review-Only 행 등 AI 1줄 요약에서 `------------------------------------------` 같은 Claude CLI 가로선이 노출되는 4가지 경로를 식별했습니다.

1. **`liveDigest.ts` `statusMsg` 무필터 통과**: `terminal.status.msg`에 대해 일반 단어(`working`, `idle` 등)만 제외하고 가로선·박스·크롬 검증 없이 즉시 반환.
2. **`liveDigest.ts` 가로선·박스 문자 누락 및 규칙 지배(Rule-Dominated) 줄 미차단**: Claude CLI 이중점선 `╌╍`, 점선 `┄┅┈┉`, 우측 모서리 `╮╯`, 굵은/이중 박스 `┃║╔╗╚╝┏┓┗┛`, 헤어라인 블록 `▁▔`, 유니코드 대시 `–—―−⎯‾`, 마크다운 테이블 `|+:` 누락 및 배지/잔여문자가 섞인 가로선(`──── 12% ──`, `B───────`) 미차단.
3. **Rust `protocol.rs` `fallback` 유출 & `strip_ansi` 잔여 문자**: 화면에 크롬/구분선만 있을 때 `fallback`이 순수 가로선을 그대로 반환하고, `strip_ansi`가 3바이트 문자셋 시퀀스(`ESC ( B`)나 DCS/APC를 불완전 제거해 알파벳 잔여물이 가로선에 결합.
4. **타 뷰의 비정제 직접 참조**: `zenHeroBriefing.ts`, `SessionCard.tsx`, `ZenWorkerCard.tsx`, `ZenModeView.tsx`, `CompanionNowCard.tsx`가 원본 `status.msg`/`previewLines`를 직접 사용.

## 2. 구현 범위 (전체 승인 범위)
1. **Rust 백엔드 (`src-tauri/src/herdr/protocol.rs`)**:
   - `strip_ansi`에 중간바이트 ESC(`ESC ( B` 등), DCS/APC/PM/SOS, C0/DEL 제어문자 제거 보강(plain-string fast-path 유지).
   - 0-할당 `is_decorative_or_rule_line` 신설 및 `extract_smart_preview_lines_from_clean`의 `fallback` 적재 이전 원천 차단.
   - 현대 Claude CLI 푸터·빈 결과(`(no content)`, `claude code v`, `plan mode on`, `until auto-compact`, `❯ try "`) 필터 보강.
2. **프론트엔드/Worker 정제 엔진 (`src/utils/liveDigest.ts`)**:
   - `statusMsg`와 `previewLines` 양쪽 동일 정제 파이프라인 적용(`GENERIC_STATUS_MSGS`는 기존 계약대로 `statusMsg` 전용).
   - 빈 결과(`⎿ (No content)`, `... +N lines`) 제거 + **툴 액션 우선 추출**(최근 6 유효 줄 내 `Read/Edit/Bash/Grep/...(...)`를 `⎿` 하위 출력·diff 조각보다 우선).
   - **7종 활동 단계 분류**(`READ`/`EDIT`/`RUN`/`SEARCH`/`WEB`/`AGENT`/`THINK`) + 중복 `ToolName(...)` 접두사 정리(`formatLiveDigestForStage`).
   - **같은 턴 6초 Anti-Flicker 홀드**(`resolveHeldLiveDigest`, `digestHoldByAddr` 상한 200).
3. **Worker/Store/Reconciler 연동 (`domain.ts`, `dashboardLogic.ts`, `dashboardIncremental.ts`, `appStoreHelpers.ts`, `reconcileDashboard.ts`)**:
   - `EnrichedSession.liveDigestStage` 및 `PreviewDeltaEntry.liveDigestStage` 전파.
4. **전 뷰 통일 (`LiveDigestLine.tsx` 신설 + 11개 뷰/유틸 연동)**:
   - Zero-Blur·0-구독 `React.memo` `<LiveDigestLine />`을 Radar, Time to Chill, TopBar, Companion Active, Review-Only에 적용하고 `zenHeroBriefing`, `SessionCard`, `ZenModeView`, `ZenWorkerCard`, `CompanionNowCard`의 직접 누수 차단.
5. **검증 및 문서 동기화**:
   - `npm run test`, `npm run check:perf`, `npm run check:map`, `npm run build`, `cargo test --manifest-path src-tauri/Cargo.toml -- herdr::protocol` ALL PASS 확인 및 `docs/app_map/*`, `docs/TEST_COVERAGE_MATRIX.md`, `docs/UI_SCENARIOS.md`, `important/performance_guidelines.md` 동기화.
