# Implementation Plan: jjdr 팀 자동 PR 리뷰 따라하기 가이드 (2026-12-22)

> **목적**: 팀원 전체가 `jjdr` 팀 자동 PR 리뷰를 빠르게 온보딩할 수 있도록 **2x 실화면 캡쳐 + 번호 콜아웃(`①②③`) + 간결한 따라하기 가이드**를 별도 문서로 제작합니다.

## 산출물
- `docs/TEAM_REVIEW_QUICKSTART.md`: 팀원 배포용 메인 퀵스타트 가이드 (GitHub 접이식 `<details>` 적극 활용)
- `docs/assets/guide/01~08-*.png`: 실제 v0.8.11 UI 2x Retina 캡쳐 8장 (프로덕션 `src/` 수정 0줄, 가상 팀 데이터, `고급: codex/gpt-6.2-sol` · `중급: claude/sonnet` · `하급: gemini/gemini-2.5-flash` 실화면 반영)
- `README.md` / `docs/team_auto_review_guide_2026-11-27.md` / `docs/app_map/frontend_team.md`: 신규 퀵스타트 가이드 링크 연결

## 검증
- 생성된 8장 캡쳐 전수 시각 검수 (`read_file`)
- `npm run check:map`, `npm run check:perf`, `git status --short` 확인
