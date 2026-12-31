# JJDR 영속 데이터 스키마 · 상한 · 핵심 상태 머신 (`STATE_AND_PERSISTENCE_SCHEMA.md`)

> **기준 시나리오**: [UI_SCENARIOS.md](UI_SCENARIOS.md) (`S0-1` ~ `S10-5`) · **유지보수 지침**: [important/ui_scenarios_guidelines.md](../important/ui_scenarios_guidelines.md)
>
> **목적**: 버전 업그레이드 시 사용자 설정·이력 호환성을 보장하고, FE↔Rust 간 상태 전이 불일치를 예방하기 위한 영속 스키마 및 상태 머신 사전입니다.

---

## 1. 백엔드 영속 파일 (`%APPDATA%/jjdr/` & `~/.gemini/`)

| 경로 / 파일 | 담당 모듈 | 저장 내용 | 쓰기 방식 & 상한 | 연계 시나리오 |
| :--- | :--- | :--- | :--- | :---: |
| `projects.json` | `store/projects.rs` | 등록 프로젝트 목록·색상·기본 에이전트·그룹·순서·**프로젝트별 Worktree 위치(`worktree_root_mode`: `"global"`\|`"repo_sibling"`\|`"custom"`, `worktree_root_override`, `#[serde(default)]`)** | 비동기 JSON 쓰기 + `herdr` `doc.set("jjdr.*")` 동기화 | `S0-1`, `S7-6` |
| `ui_state.json` | `store/projects.rs` | 접힌 프로젝트, 워크트리 커스텀 순서, `worktree_meta`(`display_name`, `note`, `mission_kind`, `pr_number`, `pr_url`, `pr_badge_hidden` — `save_ui_state` 시 백엔드 자동 리뷰 키 보존 병합), 선택 상태 등 | 비동기 JSON 쓰기 (`worktree_meta` 최대 **400건**, `#[serde(default)]` 하위 호환, `WorktreeInfo.rebase_branch` 선택 필드 `skip_serializing_if`) | `S0-1`, `S2-3`, `S2-4`, `S2-5` |
| `settings.json` | `store/projects.rs`, `store/team_settings.rs` | `app_mode`(`"full"` 기본 \| `"review_only"`), `update_channel`(`"stable"` 기본 \| `"beta"`), `codex_yolo_mode`(`"bypass"` 기본 \| `"workspace_write"`), **PC별 Worktree 저장 경로(`worktree_root_dir?: string \| null`, `worktree_root_apply_to_auto_review` 기본 `true`, `hdd_low_io_mode` 기본 `true`, `#[serde(default)]`)**, 테마, Scrollback/Attach History, 팀 리뷰 설정(**`track_outgoing_prs` 기본 `true`·`auto_review_paused`와 조합해 3-Way 역할 `both`/`outgoing_only`/`receiving_only` 결정**, `global_max_auto_review_workers`/`per_project_max_workers` `1~6`·기본 `3/3`, `ack_teardown_mode`: `"on_ack"` 10분 자동 확인·삭제 기본 \| `"immediate"` \| `"manual"`, `watched_repo_urls` 최대 32, `allow_repoless_auto_review` 기본 `false`·Review-Only 또는 로컬 프로젝트 0개 시 자동 활성, `repoless_checkout_mode`: `"shallow_clone"` 기본 \| `"gh_only"`, `auto_sparse_skip_large_dirs`: 기본 `true`, `worktree_sparse_exclude_paths`: 최대 32 수동 제외 서브트리 경로), `skipped_update_version` | 비동기 JSON 쓰기 (`#[serde(default)]` 하위 호환, `0` 이하는 기본값 복원, `extra_watched_repos` 최대 32) | `S0-3`, `S6-1`, `S6-6`, `S6-7`, `S7-7`, `S9-4` |
| `auto_approve.json` | `herdr/auto_approve.rs` | 자동승인 활성화 여부(`enabled`), 대상 범위(`scope`: `"auto_review_only"` 기본값 \| `"all"`), Codex Daybreak 자동 계속(`codex_daybreak_auto_continue`) | 원자적 JSON 저장 (`#[serde(default)]` 레거시 호환) | `S1-2` |
| `state.json` | `gemini/disk_io.rs` | Gemini 브릿지 세션 상태 스냅샷 | 비동기 디스크 I/O | `S9-3` |
| `endpoint.json` | `gemini/bridge.rs` | 로컬 UDP 브릿지 포트 & 인증 토큰 | 기동 시 갱신 | `S9-3` |
| `~/.gemini/settings.json` | `gemini/installer.rs` | Gemini CLI 3-이벤트 턴 경계 훅 등록 | 비파괴적(non-destructive) 병합·제거 | `S7-7`, `S9-3` |
| `auto_review_jobs.json` | `team/jobs.rs` | 자동 리뷰 잡 이력 (`review_started_ms`, `review_duration_ms`, `ready_for_ack_since_ms`, `cleanup_stage`, `cleanup_worktree_path`, `completion_evidence: gh_and_md \| gh_only \| gh_missing` 포함) | Acked 최대 **100**, Failed 최대 **50** (`worktree_path`/`cleanup_worktree_path` 보유 잡은 자동 FIFO 축출에서 제외, `#[serde(default)]` 호환, 초과 시 아카이브 리포트 동시 삭제) | `S6-3`, `S2-4` |
| `auto_review_baseline.json` | `team/baseline.rs` | 자동 리뷰 활성화 시점 기준선(이전 수동 요청 무시용) | JSON 영속 | `S6-1`, `S6-3` |
| `auto_review_dismissed.json` | `team/dismissed.rs` | 사용자가 숨긴 리뷰 요청 ID 목록 | 유계 FIFO 상한 | `S6-1` |
| `authored_prs.json` | `team/authored_tracker.rs` | 내가 리뷰 요청한 Outgoing PR 영속 추적 (`repo_url`, `pr_number`, `tracked_at_ms`, `#[serde(default)]` `reviewers`/`reviewer_ts`/`reviewer_tiers`/`head_sha`) | `disk_io` 비동기 FIFO atomic 쓰기, 최대 **64건** 최신순 유지 (확정 `closed`/`merged`·`404`/`410` 또는 jjdr 전 리뷰어 취소 시에만 삭제) | `S6-1`, `S6-2` |
| `prompted_pr_keys.json` | `team/author.rs` | Track B 이미 프롬프트한 `(repo#pr#sha)` 키 | `spawn_blocking` tmp+rename 원자적 쓰기, 최대 **500건** FIFO | `S6-4` |
| `symbol_cache/` | `symbols/cache.rs` | 레포별 AST 심볼 바이너리 디스크 캐시 | RAM 최대 **2개 프로젝트** LRU, Worktree Delta 최대 **8개 / 500파일** | `S7-4` |
| `report_archive/` | `team/report_archive.rs` | 완료된 자동 PR 리뷰 마크다운 리포트 아카이브 | 잡 Evict 시 연동 정리 | `S6-3` |
| `review_repos/`, `review_worktrees/` | `git/repoless_worktree.rs`, `team/recovery.rs` | Zero-Project 관리형 Shallow Bare Repo 캐시 및 Ephemeral PR 리뷰 워크트리 | 설정에서 용량 확인·원클릭 비우기 가능, 부팅 시 고아 `review_worktrees/` 자동 정리 | `S9-4` |

---

## 2. 프론트엔드 영속 스토리지 (`localStorage` & `IndexedDB`)

| 저장소 | 담당 모듈 | 저장 내용 | 상한 / 비고 | 연계 시나리오 |
| :--- | :--- | :--- | :--- | :---: |
| `localStorage` | `store/useUiStore.ts` | 숨긴 Authored 리뷰 ID 목록 (`DISMISSED_AUTHORED_KEY`) | 최근 **200건** | `S6-2` |
| `localStorage` | `utils/companionLayout.ts` | Full / Companion 창 크기·위치 스냅샷 & 모드 | 레거시 키 폴백 지원 | `S8-1` |
| `localStorage` | `utils/reviewOnlyLayout.ts` | Review-Only Partial 창 경계(`jjdr.review_only_window_bounds`) & 항상 위(`jjdr.review_only_always_on_top`) | 폭 `380~700px` 클램핑 | `S9-4` |
| `localStorage` | `utils/terminalSplit.ts` | 탭별 세로/가로 분할 매핑 & 분할 비율 | 워크트리 삭제 시 `pruneTabSplits` | `S4-3` |
| `localStorage` | `utils/themes.ts` | 선택된 4-Theme ID | `normalizeThemeId` 정규화 | `S7-7` |
| `localStorage` | `utils/uiZoom.ts` | UI 줌 배율 (`0.75` ~ `1.50`) | 기본 `1.0` | `S1-3` |
| `localStorage` | `hooks/useResizableModalWidth.ts` | 리사이즈 가능한 모달 너비 | 키별 저장 | `S7-4`, `S7-5` |
| `localStorage` | `hooks/useReviewCommentNotifier.ts` | 이미 알림 표시한 리뷰 코멘트 ID | 중복 팝업 방지 | `S6-7` |
| `localStorage` | `utils/teamReviews.ts`, `utils/flowQuickReviewers.ts`, `utils/zenReviews.ts`, `utils/incomingCompletedFilter.ts` | 리뷰 필터·정렬·Completed 묶어보기(`jjdr.incoming_completed_view.v1`)·`My Open PRs` 3순위 그룹 접기 상태(`jjdr.zen_outgoing_groups_collapsed.v1`, 3 boolean 키)·로컬 확인 상태·레포별 즐겨찾기/최근 리뷰어(`jjdr.favorite_github_reviewers.v1`, `jjdr.recent_github_reviewers.v1`)·Flow 빠른 리뷰/재리뷰 마지막 모델 등급(`jjdr.flow_quick_review_tier.v1`) | 경량 JSON/문자열 (고정 키 · 레포당 최대 **8명** · 최대 **100레포** LRU 상한) | `S6-1`, `S6-2`, `S10-2` |
| `localStorage` | `utils/outgoingOpenPrs.ts` | `My Open PRs` 전체(Repo별) 보기 정렬(`repoSort`), 수동 Repo 순서(`manualRepoOrder`), 접힌 Repo(`collapsedRepos`) (`jjdr.outgoing_prs_view.v1`) | `manualRepoOrder` 최대 **100건**, `collapsedRepos` 최대 **100건** | `S6-2` |
| `localStorage` | `utils/zenChillBackdrop.ts`, `zenChillOverview.ts`, `zenSound.ts` | Scenic 씬/무드, 개요 표시 모드, 사운드 볼륨/음소거 | 경량 JSON | `S5-4`, `S5-5` |
| `localStorage` | `utils/zenQueue.ts` | Zen Inbox 스킵/우선순위 보조 상태 | 경량 JSON | `S5-2` |
| `localStorage` | `utils/zenDispatchCosmosLayout.ts` | Zen Dispatch 스위치보드 프리퍼런스(`jjdr.zen_dispatch_cosmos.v1`: `viewMode`: `"cosmos"` 기본 \| `"list"`, `listScope`: `"all"` 기본 \| `"project"`, `drawerOpen`: `false` 기본, `lastProjectId` 120자 캡, `motionEnabled`, `rapidFire`, `seed`) | 경량 단일 JSON (레거시 하위 호환) | `S5-3` |
| `localStorage` | `utils/zenRecap.ts` | 일일 완료 작업 Recap 로그 | 일일 최대 **200건** 상한 | `S5-6` |
| `IndexedDB` | `utils/zenPhotoStore.ts` | 사용자 업로드 커스텀 Chill 배경 사진 Blob | 1920×1080 리사이즈 후 임시 캔버스 즉시 해제 | `S5-5` |

---

## 3. 버전 업그레이드 & 스키마 호환성 규칙
1. **Rust `#[serde(default)]` 필수**: 모든 영속 구조체 신규 필드는 기본값을 부여해 이전 버전 JSON을 역직렬화할 때 절대 실패하지 않도록 유지합니다.
2. **성능 수치 방어 정규화**: `scrollback_lines`(기본 `20,000`, 범위 `5,000~50,000`), `attach_history_lines`(기본 `10,000`, 범위 `2,000~20,000`)는 `0` 이하 값이 들어오면 기본값으로 복원합니다.
3. **비파괴적 외부 설정 병합**: `~/.gemini/settings.json`은 JJDR 전용 훅 3개만 병합·제거하며 사용자의 기존 훅/설정을 절대 덮어쓰지 않습니다.

---

## 4. 핵심 상태 머신 (Mermaid)

### 1) 세션 수명주기 (`S2-5`, `S3-1`, `S9-3`)
```mermaid
stateDiagram-v2
    [*] --> Idle: "세션 생성 / 대기"
    Idle --> Running: "프롬프트 전송 / 작업 시작"
    Running --> NeedsAttention: "권한 요청 / 질문 / 에러"
    NeedsAttention --> Running: "승인 / 답장 / 자동승인"
    Running --> Done: "턴 완료 (Gemini: done_gate 정적 확인 + OSC 0 비활성 검증 통과 후 확정)"
    Done --> Idle: "사용자 확인 (Ack)"
    Done --> Running: "후속 프롬프트"
    Idle --> Finished: "프로세스 종료 (Radar: 마지막 XTerm 출력 + FinishedSessionBanner 유지)"
    Running --> Finished: "프로세스 종료 (Radar: 마지막 XTerm 출력 + FinishedSessionBanner 유지)"
    Finished --> [*]: "5분 유휴 GC (5종 맵 동시 정리 · Radar 타 Live 워크트리 폴백)"
```

> **Radar 메모리 전용 상태**: `useUiStore.radarGlancePinned`(기본 `false`)는 디스크에 저장되지 않는 세션 메모리 전용 플래그로, 사용자가 `[← Glance]`·`Ctrl+\``·`Esc`로 직접 접었을 때만 Glance를 유지하고 `BoardFocusSnapshot`으로 Radar ↔ Zen/Reviews 왕복 시 복원됩니다.

### 2) 팀 자동 PR 리뷰 잡 수명주기 (`S6-3`, `S6-7`)
```mermaid
stateDiagram-v2
    [*] --> Queued: "jjdr 마커 PR 감지"
    Queued --> Running: "워커 기동 (요청 등급)"
    Running --> FallbackRunning: "쿼터/오류 감지 (하위 등급 전환)"
    FallbackRunning --> Completed: "GitHub 코멘트 등록 확인 (gh_and_md / gh_only)"
    Running --> Completed: "GitHub 코멘트 등록 확인 (gh_and_md / gh_only)"
    Running --> Superseded: "새 커밋 Push / 재요청"
    Running --> Failed: "GH 코멘트 미등록(gh_missing: Worktree 보존) / 오류"
    FallbackRunning --> Failed: "최종 실패 / GH 미등록(Worktree 보존)"
    Completed --> CleaningUp: "사용자 Ack 또는 10분 경과 자동 확인 (stopping_session → deleting_worktree)"
    CleaningUp --> Acked: "Worktree 삭제 완료 (jjdr:team-worktree-removed)"
    Failed --> [*]: "최대 50건 유지 후 정리 (gh_missing 최후순위 Evict)"
```

### 3) 창 모핑 & Living Pill 오버레이 전이 (`S8-1`, `S9-1`, `S9-2`)
```mermaid
stateDiagram-v2
    [*] --> FullMode: "앱 부팅 완료"
    FullMode --> CompanionMode: "Ctrl+Shift+M (드로어 30초 CSS-hidden 유예)"
    CompanionMode --> FullMode: "Ctrl+Shift+M 또는 뷰 단축키 (30초 내 0ms 복귀)"
    FullMode --> BackgroundIdle: "최소화 / 모니터 OFF / 5분 AFK (data-jjdr-idle)"
    CompanionMode --> BackgroundIdle: "최소화 / 모니터 OFF / 5분 AFK"
    BackgroundIdle --> LivingPillVisible: "긴급/완료 이벤트 발생 (bg-overlay 표시)"
    LivingPillVisible --> FullMode: "Pill 클릭 (메인 창 포커스)"
    LivingPillVisible --> BackgroundIdle: "답장/닫기 (5분 후 보조 WebView2 파괴)"
```


---

## Development Flow (AIDLC) 영속화 & 유계 상한 (`S10-1` ~ `S10-6`)

- **Worktree 로컬 격리 저장소**: `<worktree>/.jjdr-flow/{flow.json, prompt-latest.md, 01-plan.md, 02-self-review.md, 03-pr-draft.md, 04-pr-log.md, 05-summary.md, c-*.md}` (내장 6단계 `plan | build | self_review | pr | code_review | cleanup` + 동적 커스텀 단계 `c_*` 최대 8개 · 구 6단계 `pr_fix`/`merge` serde alias 및 5단계 `pr(pr_number!=null)`는 `normalize_legacy_stage_map`으로 무손실 정규화 · `FlowState.pipeline?: FlowStageId[]` & `FlowState.custom_stages?: FlowCustomStageSpec[]` `#[serde(default)]` · `FlowState.autopilot` (`#[serde(default, skip_serializing_if = "FlowAutopilotState::is_default")]`, 기본 OFF, `status`/`pause_reason`/`pause_detail`/`auto_resumable`/`self_review_fix_attempts`/`review_requested_pr`/`last_transition_ms`) · `FlowState.review_tracker`: `current_round`/`request_count`/`feedback_count`/`fix_count`/`events`(최대 `50`건 FIFO) `#[serde(default)]` · worktree별 32-stripe 뮤텍스 직렬화, NTFS 안전 `tmp + rename` 백오프 쓰기, 문서당 1MiB 상한, `c-*.md` 정규식 화이트리스트, `04-pr-log.md` UTF-8 문자 경계 안전 절삭, `<common-git-dir>/info/exclude` raw-bytes 멱등 등록으로 비-UTF-8 보존 및 Git Clean 유지, `FlowState.preset`: `"full" | "hotfix" | "refactor_docs"` `#[serde(default)]`).
- **PR 단위 프로젝트 산출물 폴더 (Stage 6 선택 옵션)**: `<repo_path>/docs/pr-archive/<PR-N_slug>/` — Worktree 삭제 후에도 메인 레포에 보존되도록 선택한 `.jjdr-flow/*.md` 문서(커스텀 `c-*.md` 포함) + 0-AI 자동 생성 `README.md`를 `canonicalize` 경로 탈출 차단·화이트리스트·1MiB 상한 아래 원자 저장.
- **영구 아카이브**: `%APPDATA%/jjdr/flow-archive/<project_id>/<YYYY-MM-DD>_<branch>_<ts>_<uuid6>/` — Worktree 단건/일괄 Teardown 직전 또는 Stage 6 마무리 시 `custom_stages` 메타 포함 자동 스냅샷 저장 (`MAX_FLOW_ARCHIVES_PER_PROJECT = 100`, `MAX_TOTAL_FLOW_ARCHIVES = 400` FIFO 정리, `ARCHIVE_LOCK` 직렬화).
- **프론트엔드 격리 스토어 (`useFlowStore`) & 백엔드 런타임 트래커**: `flowsByWorktree` 최대 `300`건 상한(단조 `updated_ms` 보호 · `review_tracker`/`pipeline`/`custom_stages`/`autopilot` 동등성 비교 · `removeFlows` 일괄 프루닝), `autopilotCountdownByWt` 최대 `300`건 상한(`removeFlow`/`removeFlows` 동기 정리), `pipelineConfigTarget` 모달 상태, `zenAutoOpenedStamps` 최대 `200`건 LRU 상한, `useFlowSync`·`useFlowAutopilot` 런타임 맵 각 `400`건 LRU 상한, Rust `herdr` `RecentLiveTracker` 최대 `256`건·`2s` 동기화 유예(구식 `terminal.list` `"finished"` 강등·덮어쓰기 차단), Stage 5 빠른 리뷰/재리뷰 마지막 선택 모델 등급 `localStorage["jjdr.flow_quick_review_tier.v1"]`, Stage 6 마무리 선택지 사용자 기본값 `localStorage["jjdr.flow_cleanup_prefs.v1"]`.
- **`ProjectConfig` 확장 (`projects.json`)**: `build_policy?: "local" | "ci_only"` (기본 `"local"`), `flow_context_docs?: string[]` (최대 16개 경로), `flow_plan_skill?: string | null`, `flow_review_skill?: string | null`, `flow_pipeline?: FlowStageId[]` (`#[serde(default)]`, 기본 6단계와 동일 시 생략), `flow_custom_stages?: FlowCustomStageSpec[]` (`#[serde(default)]`, 최대 8개), `flow_stage_skills?: Record<string, string>` (`#[serde(default)]`, 내장 6단계+커스텀 전 단계 스킬 매핑 · 레거시 `flow_plan_skill`/`flow_review_skill` 양방향 미러링), `flow_skill_chain_mode?: "prompt" | "direct_slash"` (`#[serde(default)]`, 기본 `"prompt"`).
