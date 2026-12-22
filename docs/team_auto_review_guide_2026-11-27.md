# jjdr 팀 자동 PR 리뷰 가이드 (Team PR Auto-Review Handbook)

> 💡 **처음 세팅하는 팀원이라면?** 최신 캡쳐 + 번호 따라하기 가이드인 **[TEAM_REVIEW_QUICKSTART.md](./TEAM_REVIEW_QUICKSTART.md)**를 먼저 보세요!
>
> **대상**: GitHub.com 및 사내 GHE 환경에서 `jjdr`를 사용하는 팀원 누구나 (별도 서버 없이 1분 세팅)  
> **구조**: `작성자 jjdr` ↔ `GitHub / 사내 GHE (ETag 304 조건부 폴링)` ↔ `리뷰어 jjdr` (릴레이 서버 **0대**, 미변경 폴링 시 Rate Limit 소비 **0**)

![jjdr 팀 자동 PR 리뷰 전체 흐름](./assets/team_auto_review_flow.svg)

---

## 1. 최초 1회 세팅

### ① 사전 준비: GitHub CLI (`gh`) 로그인
`jjdr`는 로컬 `gh` CLI의 인증 토큰과 호스트 설정을 그대로 활용합니다. 터미널에서 `gh auth status`로 로그인 상태를 확인하세요. (사내 GHE는 `gh auth login --hostname <ghe-host>`)

### ② 연결 설정 (`Settings` → `Team Orchestration`)
1. **Enable Team Orchestration** 스위치 **ON**
2. **GitHub / GHE Host Override**: GitHub.com은 비워두고, 사내 GHE 사용 시 호스트명 입력
3. **GitHub ID**: **`[Auto-detect via gh]`** 클릭 *(사내 GHE `GH_HOST` 자동 인식)*
4. **`[Test GitHub Auth]`** 클릭 → 연결 상태·응답 지연·감시 레포 수 확인
5. **ETag Polling Interval**: 기본 `60s` (`30s ~ 300s` 조절 가능)

### ③ 세부 설정 (`Reviews` 뷰 `Ctrl+4` → `⚙ Settings` 풀-폭 워크스페이스)
`Reviews` 대시보드 우측 상단의 `⚙ Settings`에서 4개 탭을 풀-폭으로 관리할 수 있습니다 (`Esc`로 대시보드 즉시 복귀):

| 탭 | 주요 설정 항목 |
| :--- | :--- |
| **Models & Workers** | • **3-Tier AI 모델 라우팅**: `고급(High)` · `중급(Medium, 기본)` · `하급(Low, Fallback 겸용)` 각 `{ agent, model }` 지정<br>• **동시 상한**: 글로벌 / 프로젝트별 최대 워커 수<br>• **Worktree 삭제 시점**: 결재(`Ack`) 시 정리 또는 완료 직후 정리 |
| **Prompts** | • **1차 리뷰** / **재-리뷰 (2회차+)** / **코멘트 반영 수정** 프롬프트 템플릿 및 변수 칩 삽입 |
| **Filters** | • 제외 라벨·브랜치, 제외 프로젝트 토글, 허용/차단 작성자, 큐 상한, 추가 감시 레포(`extra_watched_repos`, 최대 32개) |
| **Diagnostics** | • ETag 폴링, 리뷰 실행, 3-Tier Fallback 이력 및 오류 진단 로그 |

---

## 2. 작성자: 리뷰 요청 및 코멘트 반영 루프

### A. PR 생성 자동 감지 (Track B)
1. Worktree 터미널에서 **`gh pr create`**로 PR을 생성합니다.
2. `jjdr`가 3단계 검증(`내 PR` · `OPEN` · `Non-Draft`)을 통과하면 하단에 비방해 퀵 바(`PrReviewPromptBar`)를 띄웁니다.
3. **`[Select Reviewers]`**를 눌러 리뷰어 선택 모달(`ReviewerPickerModal`)을 엽니다.

### B. 수동 요청 및 3-Tier 모델 지정
- **Reviews (`Ctrl+4`)**, **Radar (`Ctrl+1`)**, **Zen Inbox (`Ctrl+3`)** 카드에서 `[Request Review]` 또는 수동 PR 리뷰 요청 버튼으로 언제든 요청할 수 있습니다.
- 리뷰어 선택 모달에서 팀원을 **최대 5명**까지 선택하고, **리뷰어별로 모델 등급(`High` / `Medium` / `Low`)**을 지정해 발송합니다.
- 발송 시 PR 본문에 숨김 마커(`<!-- jjdr:auto-review { "v": 2, ... } -->`)가 기록되고 GitHub PR 리뷰어로도 함께 등록됩니다.

### C. Outgoing 상태 추적 · 코멘트 반영 · Push 후 자동 재리뷰
- **`Reviews` (`Ctrl+4`) → Outgoing 컬럼**: 리뷰어별 상태(`Queued` / `Reviewing` / `Posted` / `Failed` 등)와 지정된 등급 칩을 확인하고, **`[↻ Re-req]`**로 등급을 바꿔 재요청할 수 있습니다.
- **최상위 리뷰 코멘트 알림**: 리뷰어가 PR 코멘트를 등록하면 현재 작업 중인 화면과 무관하게 최상위 알림 팝업이 뜹니다.
- **`[AI 코멘트 반영]` & Push 후 자동 재리뷰 요청**:
  - 알림에서 **`[AI 코멘트 반영]`**을 누르면 매칭된 Worktree AI에게 수정 지시를 바로 보낼 수 있습니다.
  - `[ ] 해당 수정 push 완료 후, 자동 리뷰 요청` 옵션을 체크하면 AI 턴 종료 후 또는 사용자가 직접 Push해 PR의 `head_sha`가 바뀔 때 자동으로 재리뷰 요청을 전송합니다.

---

## 3. 리뷰어: 자동 리뷰 실행 → 열람 → 결재 정리

1. **ETag(304) 감지 및 필터 검사**: 폴러가 `If-None-Match`로 감시 레포의 열린 PR을 60초마다 확인합니다. 본인에게 요청된 PR이면 로컬 제외 필터(Paused, Draft/Closed, 제외 라벨·브랜치 등)를 검사합니다.
2. **임시 Worktree + 3-Tier 실행**: 통과 시 임시 리뷰 전용 Worktree(`skip_bootstrap`, `detached HEAD`)를 생성하고, 작성자가 지정한 등급(`High`/`Medium`/`Low`)의 AI 세션을 실행합니다.
3. **진행 확인**: 진행 중인 리뷰는 **`Time to Chill` Working 보드 (`AUTO-REVIEW`)** 및 **`Reviews` Incoming 컬럼**에 표시되며 클릭 시 터미널을 바로 확인할 수 있습니다.
4. **완료 및 결재**:
   - AI가 GitHub PR 코멘트 등록 및 로컬 `.jjdr-review/pr-<N>.md` 리포트 아카이브를 완료하면 **Zen Inbox**로 올라옵니다.
   - **`[Review MD]`**로 내장 Markdown 뷰어에서 리뷰 전문을 읽고, **결재 도장(`Ctrl+Enter`)**을 찍으면 임시 Worktree가 백그라운드에서 자동 정리됩니다.

---

## 4. 장애·예외 대응 요약

- **3-Tier 자동 Fallback**: `High` 또는 `Medium` 티어로 리뷰 중 Rate Limit(429/Quota) 또는 산출물 없는 CLI 오류가 발생하면, 리뷰어 PC에 설정된 **`Low` 티어 모델로 1회 자동 전환**하여 리뷰를 완주합니다.
- **1시간 초과 타임아웃 / 장시간 오프라인**: 리뷰 시작 후 1시간을 초과하거나 장시간 오프라인 뒤 복귀한 미완성 작업은 자동으로 정리되며 최상위 타임아웃 알림 모달로 안내합니다. (1시간 이내 빠른 재실행은 상태 대조 후 복구)
- **GitHub API Rate Limit 보호**: 변경 사항이 없는 폴링 응답은 HTTP `304 Not Modified`로 처리되어 Rate Limit을 소모하지 않으며, 창 숨김·모니터 OFF·AFK 시에는 절전 정책에 따라 폴링 주기가 자동 완화됩니다.
