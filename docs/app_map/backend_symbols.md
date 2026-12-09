# Backend Symbol Jump Engine Map (`src-tauri/src/symbols/`)

> [← 전체 지도 (`APP_MAP.md`)](../../APP_MAP.md) · 관련 맵: [Frontend Modals & Code Viewer](frontend_modals_viewers.md) · [Backend Core](backend_core.md)

코드뷰어 `Ctrl+Click`/`F12` 심볼 정의 점프, `Ctrl+Shift+O` 단일 파일 아웃라인, `#include` 해석 및 `tree-sitter` 0.25 AST 인덱서 모듈을 정의합니다.

---

## 1. Symbol Engine (`src-tauri/src/symbols/`)

| 파일 | 역할 | 주요 인터페이스 / Export |
| :--- | :--- | :--- |
| `src-tauri/src/symbols/mod.rs` | 코드뷰어 심볼 점프 엔진 모듈 파사드 (Settings ON + `Ctrl+P` 오픈 시 활성 프로젝트 1개만 Lazy 백그라운드 인덱싱) | `SymbolIndexStore`, `SymbolKind`, `SymbolMatch`, `OutlineSymbol`, `SymbolIndexStatus`, `SymbolCacheStats`, `IncludeResolveResult` |
| `src-tauri/src/symbols/types.rs` | 20바이트 `CompactSymbol` 패킹 구조체(`FLAG_IS_DEFINITION`/`FLAG_IS_PARTIAL`), `SymbolKind`(17종), IPC DTO(`SymbolMatch`/`OutlineSymbol`/`SymbolIndexProgress`/`SymbolCacheStats`/`IncludeResolveResult`) | `CompactSymbol`, `SymbolKind`, `RawSymbol`, `ParsedFile`, `FileMetaEntry`, `SymbolMatch`, `OutlineSymbol`, `SymbolIndexProgress`, `SymbolCacheStats`, `IncludeResolveResult` |
| `src-tauri/src/symbols/interner.rs` | 문자열 중복 제거 인터너 (`u32` ID 풀, 인덱싱 완료 시 `freeze_for_lookup`으로 2만 파일경로·스코프 역맵 해제로 RAM ~40% 추가 절감) | `StringInterner::{new, with_capacity, intern, get, lookup, from_strings, freeze_for_lookup, estimated_bytes}` |
| `src-tauri/src/symbols/parser/mod.rs` | `tree-sitter` 0.25 AST 심볼 추출기 파사드 (C#·C/C++·TS/TSX/JS·Rust·Python 5종, 자동생성 스킵, `end_line` 포함 아웃라인, `parse_tree` 온디맨드 AST) | `SymbolLang`, `detect_symbol_lang`, `ReusableSymbolParser`, `parse_file_outline`, `MAX_INDEXABLE_FILE_BYTES` |
| `src-tauri/src/symbols/parser/csharp.rs` | C# AST 심볼·필드·EnumMember·`using`·`base_list` 추출기 | `walk_csharp` |
| `src-tauri/src/symbols/parser/cpp.rs` | C/C++ AST 심볼·멤버필드·`enumerator`·`#include`·`base_class_clause` 추출기 | `walk_cpp` |
| `src-tauri/src/symbols/parser/typescript.rs` | TS/TSX/JS AST 심볼·`import`/`export`·`extends`/`implements`·필드·상수 추출기 | `walk_typescript` |
| `src-tauri/src/symbols/parser/rust.rs` | Rust AST 심볼·`use`/`mod`·`impl Trait for Type`·필드·`enum_variant` 추출기 | `walk_rust` |
| `src-tauri/src/symbols/parser/python.rs` | Python(`.py`/`.pyi`) AST 클래스·함수·`__init__`·상수·`import`/`from`·상속 추출기 | `walk_python` |
| `src-tauri/src/symbols/workspace_symbols.rs` | `Ctrl+T`/`#` 워크스페이스 전체 심볼 CamelCase/퍼지/`Scope::Name` Top-K 검색 (상주 RAM 0 추가) | `SymbolIndexStore::search_workspace_symbols`, `score_symbol_fuzzy`, `matches_kind_filter` |
| `src-tauri/src/symbols/type_infer.rs` | 온디맨드 단일 파일 로컬 변수/파라미터/필드 타입 추론(16파일 mtime LRU, `player.TakeDamage()` → `Player`) | `infer_receiver_type_blocking` |
| `src-tauri/src/symbols/analysis.rs` | 온디맨드 AST 검증 참조 찾기(`Shift+F12`), 구현체(`Ctrl+F12`), Hover 시그니처/주석(세대 가드·0-할당 시그니처 추출) 및 `analysis_calls` 위임 | `find_symbol_references`, `get_call_hierarchy`, `find_symbol_implementations`, `get_symbol_hover_info` |
| `src-tauri/src/symbols/analysis_calls.rs` | `analysis.rs` 분리 Call Hierarchy(`incoming`/`outgoing`, 배치 정의 조회) 전용 모듈 | `get_call_hierarchy_impl` |
| `src-tauri/src/symbols/cache.rs` | `%APPDATA%/jjdr/symbol_cache/<repo_hash>.jjidx` 컴팩트 바이너리 디스크 캐시 (`mtime`+`file_size` 증분 재사용, 원자적 `.tmp` 교체, 디스크 크기 측정/삭제) | `LoadedDiskCache`, `repo_cache_path`, `save_disk_cache`, `load_disk_cache`, `measure_disk_cache`, `clear_disk_cache_dir` |
| `src-tauri/src/symbols/ranking.rs` | C#/C++ 동명이인 다중 정의 휴리스틱 랭킹 엔진 (한정자 `Foo::Bar`/`Foo.Bar` +100, `#include`/`using` +55~65, `.h`↔`.cpp` 페어/근접도 +30~52, 정의 우선 +22, 상위 K건 지연 프리뷰 읽기) | `RankingContext`, `CandidateSymbol`, `score_candidate`, `read_line_preview`, `rank_and_finalize` |
| `src-tauri/src/symbols/indexer.rs` | 저부하 백그라운드 배치 크롤러(32파일+6ms 양보, `AtomicBool` 취소, 450ms 스로틀 진행률, 100% 캐시 히트 시 Zero-Copy 즉시 로드), Worktree Dirty Delta(`git status`/`diff` 25s TTL), 단일 파일 아웃라인(`compute_file_outline`), `#include` 경로 해석(`resolve_include_file`) | `build_project_index_blocking`, `build_worktree_delta_blocking`, `compute_file_outline`, `resolve_include_file` |
| `src-tauri/src/symbols/store.rs` | `SymbolIndexStore`: 최대 2개 프로젝트 엄격 RAM LRU, Shared Base + Worktree Delta(최대 8개 상한 + `evict_project`/`evict_worktree`) 병합 조회, 직전 열린 파일 `#include`/`using` mtime 미니 캐시, `by_name_lower` 제거 희귀 폴백 스캔, OFF 전환 시 즉시 취소·RAM 해제 | `SymbolIndexStore::{new, warm_project, get_status, cache_stats, clear_cache, evict_project, evict_worktree, lookup_definitions}`, `ProgressCallback` |
| `src-tauri/src/symbols/tests.rs` | C#·C++·TS·Rust 파서, 자동생성 필터, 디스크 캐시 라운드트립, 랭킹, C# 20k(30만 심볼)+C++ 10k(12만 심볼) 합성 메모리/속도 벤치마크 단위 테스트 Suite | `#[cfg(test)]` module |

---

## 2. IPC Commands

| 파일 | 역할 | 주요 인터페이스 / Export |
| :--- | :--- | :--- |
| `src-tauri/src/commands/symbols.rs` | 심볼 인덱싱·정의/워크스페이스 심볼 검색·단일 파일 아웃라인·`#include`/Import/컴패니언 파일 해석·참조/호출계층/구현체/Hover IPC 커맨드 | `warm_project_symbol_index`, `get_symbol_index_status`, `get_symbol_cache_stats`, `lookup_symbol_definitions`, `search_workspace_symbols`, `get_file_symbol_outline`, `resolve_include_path`, `resolve_import_path`, `resolve_companion_file_cmd`, `find_symbol_references`, `get_call_hierarchy`, `find_symbol_implementations`, `get_symbol_hover_info`, `clear_symbol_index_cache` |
