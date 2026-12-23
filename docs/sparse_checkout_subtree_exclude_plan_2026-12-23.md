# 대형 레포 · Git Subtree 워크트리 격리 Sparse Checkout 구현 계획 (2026-12-23)

## 배경
`git subtree`로 거대한 디렉터리가 병합된 대형 레포(예: `smartthingstv`)에서 자동 리뷰용 임시 워크트리를 생성할 때 `submodule.recurse=false`만으로는 서브트리 폴더가 제외되지 않아 체크아웃 지연·타임아웃이 발생합니다.

## 구현 요약
1. **신규 모듈 `src-tauri/src/git/sparse_checkout.rs`**
   - **자동 거대 미변경 폴더 제외**: `git ls-tree -r --name-only <sha>`(로컬 object DB 직독) + `git diff --name-only <base>...<sha>`로 1·2단계 디렉터리 중 `>= 2,500`파일이면서 PR에서 미수정된 디렉터리를 자동 탐지(형제 디렉터리가 수정된 경우 부모는 유지하고 거대 미변경 2단계 폴더만 핀포인트 제외).
   - **수동 서브트리 경로 제외**: `normalize_sparse_exclude_list` (최대 32건, `..`/와일드카드/플래그 인젝션 차단) — 서브트리를 포함한 PR에서도 체크아웃에서 무조건 제외 가능.
   - **메인(ROOT) 워크트리 무영향 격리**: 제외 대상이 있을 때만 `git worktree add --no-checkout` → `git -C <wt> sparse-checkout init/set --no-cone --stdin` → `git -C <wt> checkout -f` 수행. 실패 시 일반 체크아웃으로 Graceful Fallback.
2. **설정 · 런처 · 프롬프트 · 진단 연동**
   - `TeamOrchestrationSettings`: `auto_sparse_skip_large_dirs` (기본 `true`), `worktree_sparse_exclude_paths` (기본 `[]`).
   - `launcher.rs`: `sparse_checkout_applied` 진단 이벤트 기록 및 AI 프롬프트에 제외된 폴더 안내 1줄 주입(`git show HEAD:<path>` 안내).
3. **Frontend Filters UI**
   - `ZenReviewFiltersPanel.tsx` (Full + Review-Only 공용)에 자동 제외 스위치 + 수동 제외 서브트리 경로 입력 카드 추가.
