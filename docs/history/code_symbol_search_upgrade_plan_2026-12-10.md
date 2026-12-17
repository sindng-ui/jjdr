# jjdr 코드·심볼 검색 및 분석 고도화 마스터 구현 계획서 (2026-12-10)

> **목표**: `jjdr`의 파일/텍스트/심볼 검색과 코드 탐색을 **VS Code급 IDE 정밀도**로 끌어올리되, **평상시 앱 성능(CPU 0%, RAM 증가 0, Radar/Queue/Zen/XTerm 60fps 무영향)**을 절대적으로 보장합니다.

## 0. 확정 사양 & 2-Tier Hybrid 성능 원칙
- **범위**: Phase 1 → Phase 2 → Phase 3 전체 로드맵 순차 구현
- **주력 언어 (5종)**: `C#`, `C/C++`, `TypeScript/TSX/JS/JSX`, `Rust`, **`Python (.py/.pyi)`**
- **CodeViewer 형태**: 듀얼 모드(중앙 광폭 모달 ↔ 좌측 도킹 · 우측 AI 터미널 나란히 보기 `Alt+D`)
- **접근성 진입점**: 전역 `Ctrl+/` + `?` 아이콘(`LeftNavRail`, `TopStatusBar` 폴백, `CodeViewer`/`QuickFile`/`WorkspaceSearch` 헤더, `CommandPalette`)
- **성능 가드레일**:
  - **Tier 1 (상주 인덱스)**: `CompactSymbol` 20바이트 유지, 2프로젝트 RAM LRU (~10~12MB), 영구 참조 그래프 RAM 적재 금지.
  - **Tier 2 (온디맨드 AST 분석)**: `spawn_blocking` + 단조 세대 취소 토큰 + 최대 4스레드 + 16파일 mtime LRU.
  - **UI 불변식**: `React.lazy` + 닫힘 시 DOM 0, `@tanstack/react-virtual`, `React.memo`, Zero-Blur, 전 파일 900줄 이하, 전체 컬렉션 `useAppStore` 구독 금지.

## Phase 1: 파서 모듈화 · Python · 옴니 Quick Open · Search 2.0 · 단축키 가이드
1. `src-tauri/src/symbols/parser.rs` → `parser/{mod,csharp,cpp,typescript,rust,python}.rs` 모듈 분할 + `tree-sitter-python` + `JJIDX\x02` 캐시 + 다중 커밋 Worktree Delta 보강 + `search_workspace_symbols` + `resolve_import_path` + `resolve_companion_file`.
2. `workspace_search.rs` + `workspace_search_engine.rs`: `rg` 자동 감지 우선 + 4스레드 병렬 Rust 폴백 + `include_globs`/`exclude_globs`/`scope_mode("git_diff")`/`code_only` + `read_file_context_lines` + `get_file_diff_gutter` + `list_dirty_worktree_files`.
3. `QuickFileModal` (`Ctrl+P` / `Ctrl+T` 통합, `#`/`@`/`:`/`file:line:col`, MRU/Dirty), `WorkspaceSearchModal` (Glob/Diff/코드만 필터, 파일 그룹 트리, 우측 컨텍스트 프리뷰, `F4`/`Shift+F4` 연속 탐색), `ShortcutGuideModal` (`Ctrl+/` · 5곳 `?` 진입점).

## Phase 2: 온디맨드 정밀 심볼 분석 엔진
1. `src-tauri/src/symbols/type_infer.rs`: 현재 열린 파일 1개 온디맨드 로컬 변수/파라미터/필드 타입 추론 (16파일 mtime LRU).
2. `src-tauri/src/symbols/analysis.rs`: AST 검증 `find_symbol_references` (주석/문자열 제거 + 역할 분류 + 소속 함수 추출), `get_call_hierarchy` (Incoming/Outgoing), `find_symbol_implementations`, `get_symbol_hover_info`.
3. `SymbolHoverCard.tsx` (`Ctrl+Hover`) & `SymbolPeekDrawer.tsx` (`Shift+F12` References, `Alt+F12` Peek, `Ctrl+F12` Implementations, Call Hierarchy).

## Phase 3: CodeViewer 경량 IDE화 · 터미널 나란히 보기 · AI 시너지
1. 듀얼 레이아웃: 중앙 모달 ↔ 좌측 도킹(`Alt+D`, 우측 `AttachedTerminalDrawer` 비차단 동시 조작).
2. 멀티 탭 스트립(최대 12탭 LRU, 텍스트 캐시 최대 6파일/3MB), `.h`↔`.cpp` 전환(`Alt+O`), Breadcrumbs, 도킹 Outline 사이드바.
3. `Ctrl+F` (`Aa`/`ab`/`.*` + 뷰포트 전용 단어 하이라이트), `Ctrl+G` 줄 이동, 뷰포트 동일 식별자 하이라이트, Git Diff 거터, `SendToAiContextButton` (현재 AI 세션 Bracketed Paste 주입).

## 검증 & 3축 동기화
- `APP_MAP.md` & `docs/app_map/*.md` (`npm run check:map`)
- `docs/UI_SCENARIOS.md` + 대응 4종 문서
- `important/performance_guidelines.md` & `docs/PERFORMANCE_GUIDELINES.md`
- `cargo test`, `npm run test`, `npm run check:perf`, `npm run check:map`, `npm run build` → `docs/test_results_2026-12-10_code_symbol_intelligence.txt`
