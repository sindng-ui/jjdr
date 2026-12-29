# Important: JJDR Review System Guardrails (필수 숙지 리뷰 불변식)

> **마스터 문서 (온디맨드 열람)**: [docs/REVIEW_SYSTEM_INVARIANTS.md](../docs/REVIEW_SYSTEM_INVARIANTS.md)
> **자동 회귀 검증**: 리뷰 도메인 파일 수정 시 반드시 **`npm run check:review`** (FE 18 스위트 + Rust 리뷰 ~171 테스트) ALL PASS를 확인하세요.
> **비-리뷰 작업 원칙**: 아래 트리거 경로를 건드리지 않는 작업에서는 마스터 문서를 읽지 않아도 됩니다(컨텍스트 절감).

---

## 1. 수정 전 필수 열람 트리거 (해당 경로 수정 시 지정 섹션만 선독)

| 수정 대상 경로 | 먼저 읽을 섹션 (`REVIEW_SYSTEM_INVARIANTS.md`) |
| :--- | :---: |
| `store/team_settings.rs`, `utils/teamSettings.ts`, `components/reviewOnly/*`, `TeamReviewRoleControl.tsx` | **섹션 1 · 8** |
| `team/{identity,identity_probe,remotes,poller_discovery,preflight}.rs` | **섹션 2** |
| `team/{marker,comment_footer,duplicate_guard,author,author_assign,github_api_mutations}.rs`, `commands/team_author*.rs` | **섹션 3** |
| `team/{poller_classifier,poller_authored,poller_authored_helpers,poller_reconcile,authored_tracker}.rs`, `hooks/{useReviewCommentNotifier,useTrackBPrDetector,useAutoRerequestWatcher}.ts` | **섹션 4** |
| `team/{orchestrator,launcher,monitor,completion,auto_ack,jobs,manual_rereview,model_routing,reject}.rs` | **섹션 5** |
| `team/{github_api,poller,poller_cache,rate_limit,retry,pr_context}.rs` | **섹션 6** |
| `team/{lifecycle,recovery}.rs`, `git/{pr_worktree,repoless_worktree,sparse_checkout,inspect}.rs` | **섹션 7** |
| `store/appStoreHelpers.ts`, `components/zen/Zen*Review*.tsx`, `components/team/*`, `utils/{teamReviews,zenReviews,worktreeReviewStatus,zenChillOutgoing}.ts` | **섹션 8 · 9** |

---

## 2. 절대 깨지면 안 되는 리뷰 핵심 불변식 Top 12

1. **`R-INV-01` (3-Way 역할)**: `receiving_only`(`track_outgoing_prs=false`)는 Outgoing 폴링·Search `author:@me`·알림을 0-cost 스킵, 복귀 시 `shouldCompleteResumeRebaseline`로 조용히 재베이스라인.
2. **`R-INV-02` (Multi-Host ID)**: `GET /user`(30s) 1차 → 비대화형 `gh api user`(12s) 2차(401/RateLimit 시 CLI 스킵). `github_host_override` 미지정 시에만 `hosts.yml` 타 호스트 폴백.
3. **`R-INV-03` (Marker v2 & 강제 재요청)**: 마커 유실 시 `fallback_marker`로 형제 보존. `reviewer_force_ts`는 신규 `ts` 1회만 수락하고 재폴링은 `SkipAlreadyHandled`로 루프 차단.
4. **`R-INV-04` (Outgoing 정확도)**: 인라인/GHE `COMMENTED`(`sticky_commented_review`), 현재 `head_sha` `review-sha` 코멘트, Push 직후 15s 동기 무태그 댓글은 `Commented` 유지(짧은 댓글 잡담 필터링 금지). 정식 판정(`APPROVED`/`CHANGES_REQUESTED`)은 15s 푸터 편집 유예 보호·동일 라운드 후속 댓글 시 상태 보존+`updated_ms` 갱신·구 SHA 정식 판정은 무태그 이슈 댓글로 덮지 않음. 새 Push·jjdr Re-req·Web 수동 재요청(`updated_at > verdict_ts + 15s`) 시만 `Requested` 복귀.
5. **`R-INV-05` (180s 단조 & 자가 치유)**: `sync_from_marker` 180s 단조 보호 유지(단 `pr.updated_at > tracked_ts + 5s`이고 마커·`requested_reviewers` 모두 부재인 타 PC 취소는 비부활), 180s 유예 만료 시 구 라운드 판정 부활 금지(`Requested`+미확인 힌트). `has_formal_review_still_in_requested` 단건 `fetch_pr_detail`은 `APPROVED`/`CHANGES_REQUESTED`만 발동(15s 푸터 유예, 지연 잔존 시 60s 간격 최대 3회 유계 재시도, 해소 시 종결).
6. **`R-INV-06` (중복 가드 & 지정 안전)**: 동일 `(head_sha, tier)` 완료만 스킵(일상 댓글·티어 변경·실패 재시도 허용). Draft/작성자 차단, HTTP 422 개별 폴백+마커 재기록, HTTP 201 `unconfirmed` 감지 유지.
7. **`R-INV-07` (완료 검증 5중 게이트)**: `baseline_*_ids` 제외 + `fetch_pr_reviews_uncached_strict`(stale `vec![]` 금지) + 4s/30s 유예 + `PENDING` 포함 미등록 시 8s 유예→1회 넛지→`Failed(gh_missing)` **Worktree 보존**.
8. **`R-INV-08` (10분 Auto-Ack)**: `on_ack`/`immediate` + `ReadyForAck` + `review_verified=true` + `gh_and_md|gh_only`만 10분 후 자동 확인(`manual`/`gh_missing` 제외, 터미널 열람/작업 유예, 0% CPU).
9. **`R-INV-09` (Rate Limit & ETag)**: REST/GraphQL/Search 3-버킷 분리(GraphQL 고갈 시 워커 런치만 보류), 일반 `[Sync]` ETag 304(`false`, `Shift+클릭`만 우회), GitHub 403/429는 AI 쿼터와 분리해 터미널 정리 후 리셋 인지 백오프.
10. **`R-INV-10` (비대화형 Git · 180s 워크트리 타임아웃 · Job Object · Sparse)**: `stdin(null)`+`GIT_TERMINAL_PROMPT=0`+Win32 Job Object 프로세스 트리 정리(`process_tree.rs`)+공유 `repo_git_mutation_lock`+타임아웃(폴링 `20s`/원격 `10s`/fetch `90s`/워크트리 생성·보조·sparse·복구·`terminal.run` `180s`/PR worktree `180s`/bootstrap `300s`)+LFS 스킵+SSD 병렬/HDD `checkout.workers=1`+Codex Inline `--no-daemon --no-alt-screen --approve-for-me` 강제 정규화. `sparse_checkout`은 임시 리뷰 워크트리 격리 및 PR 변경 폴더 제외 금지.
11. **`R-INV-11` (`(detached)` 5중 & Zero-Project)**: 삭제 성공 시만 메타 제거, 생성 직후 메타+잡 발행, 실패 롤백+`prune`, 워크트리 잡 FIFO 축출 보호(상한 `10~16`), 3분 고아 청소(`min_age=120s`), bare `origin` 무토큰 복구.
12. **`R-INV-12` (FE 동등성·구독·전송·상태 통일·Track B 팝업 10분 자동 닫힘)**: DTO 필드(`has_unrequested_new_commit` 포함) 추가 시 `isSameAutoReviewJobs`/`isSameAuthoredReviews` 동기화, `selectWorktreeAuthoredReview` O(1), 60s `nowMs` 조건부 전달, `dispatchQuickReply` 텍스트+Enter(`aiSubmitGuard`), 상태 인식 경과시간(`resolveAssignmentDisplayMs`), `waiting` 최우선(`S10`), `dismissed` 일관 표기(`S11`), `__all__` 전용 강제 전원 재요청(`S12`), `PrReviewPromptBar` 10분(`600_000ms`) 단일 `setTimeout` 자동 닫힘 + `dismissPrReviewPrompt` 영속 해제.

---

## 3. 리뷰 변경 시 필수 검증 & 영구 동기화 규칙
- [ ] **회귀 게이트**: `npm run check:review` ALL PASS (UI/파일 변경 시 `npm run check:perf`, `npm run check:map` 병행)
- [ ] **지침 동기화**: 새 리뷰 버그·엣지케이스 수정 시 `docs/REVIEW_SYSTEM_INVARIANTS.md`(핵심 규칙 추가 시 본 파일 포함)와 회귀 테스트를 함께 갱신
