# jjdr 팀 자동 PR 리뷰 — 3분 따라하기 가이드

> **캡쳐 속 빨간 번호(`① → ② → ③`)만 순서대로 클릭하면 세팅 끝!**  
> 별도 서버 없이 GitHub/사내 GHE에서 팀원끼리 PR 자동 리뷰를 주고받습니다.

---

## 한눈에 보는 6단계 체크리스트

| 단계 | 할 일 | 소요 |
| :---: | :--- | :---: |
| **0** | `herdr-core` · `gh` 로그인 · AI CLI · `jjdr` 설치 | 1분 |
| **1** | 리뷰할 로컬 Git 프로젝트 등록 *(또는 리뷰 전용 모드)* | 20초 |
| **2** | `Settings` → `Team Orchestration` → `Enabled` + `Test GitHub Auth` | 30초 |
| **3** | `Reviews (Ctrl+4)` → 상단 **`자동승인` ON** 켜두기 | 10초 |
| **4** | `Models & Workers` → 고급 / 중급 / 하급(Fallback) 모델 입력 | 30초 |
| **5** | `Prompts` → 팀 리뷰 프롬프트 입력 후 저장 | 30초 |

---

## STEP 0. 설치 & 사전 준비 (최초 1회)

1. **`herdr-core` (`hc`) 설치** *(필수 백그라운드 데몬)* → [herdr.dev](https://herdr.dev) / [GitHub](https://github.com/herdrdev/herdr-core)
2. **GitHub CLI (`gh`) 로그인 확인** — 터미널에서 아래 실행:
   ```powershell
   gh auth status
   # 로그인 안 되어 있으면:
   gh auth login                            # GitHub.com
   gh auth login --hostname <사내-GHE-호스트> # 사내 GHE 사용 시
   ```
3. **AI CLI 1개 이상 설치·로그인** — `codex`, `claude`, `gemini`, `agy` 중 사용할 CLI
4. **`jjdr` 최신 인스톨러 설치** → [GitHub Releases 최신 버전 다운로드](https://github.com/sindng-ui/jjdr/releases/latest)
5. 앱 실행 후 좌측 상단 `jjdr` 옆 **초록 불** 확인 *(빨간 `offline`이면 `herdr-core` 설치 확인)*

---

## STEP 1. 프로젝트 등록 (리뷰할 레포 추가)

> **중요!** 일반 모드(Full)에서 로컬 프로젝트를 1개 이상 등록해 쓰면 **등록된 레포의 PR만 자동 리뷰**됩니다.  
> 리뷰를 주고받을 레포는 모두 `+` 버튼으로 등록해 두세요. *(로컬 클론 재사용으로 훨씬 빠릅니다!)*

![STEP 1 로컬 프로젝트 등록](./assets/guide/05-add-project.png)

1. **`①`** `Radar (Ctrl+1)` 상단의 **`+`** 버튼 클릭
2. **`②`** **`Browse`** 눌러 로컬 Git 저장소 폴더 선택 *(브랜치·이름 자동 인식)*
3. **`③`** **`Add Project`** 저장 *(리뷰할 레포가 여러 개면 반복 추가)*

> 💡 로컬 프로젝트 등록 없이 **"PR 리뷰만"** 가볍게 쓰고 싶다면 맨 아래 [**보너스: 리뷰 전용 모드 (Review-Only) 가이드**](#-보너스-리뷰-전용-모드-review-only-가이드)를 참고하세요!

---

## STEP 2. GitHub 자동 리뷰 켜기 & 인증 테스트

![STEP 2 Settings Team Orchestration 활성화 및 인증 테스트](./assets/guide/01-settings-team-enable.png)

1. **`①`** 좌측 하단 `⚙ Settings` 클릭 → **`Team Orchestration`** 탭 선택
2. **`②`** 우측 상단 스위치를 **`Enabled`**로 켜기
3. **`③`** 연결 정보 확인:
   - **Host**: GitHub.com이면 비워둠 / 사내 GHE면 호스트명 입력
   - **ID**: **`gh 자동 감지`** 클릭
   - **폴링 주기**: 팀원 5인 이상이면 **`90s 권장`** 또는 **`120s 5인+`** 클릭
4. **`④`** **`Test GitHub Auth`** 클릭 → 아래 초록색 **`OK · @내아이디`** & **`AI CLI`** 설치 칩 확인
5. **`⑤`** 우측 하단 **`Save Settings`** 클릭 *(필수! 눌러야 `Reviews`가 활성화됨)*

<details>
<summary><strong>🔧 Test GitHub Auth가 FAIL 날 때 (사내 GHE 포함)</strong></summary>

- 터미널에서 `gh auth status`로 토큰이 유효한지 확인하세요.
- 사내 GHE를 사용 중이면 위 **Host** 칸에 사내 호스트명을 입력하고, 터미널에서 `gh auth login --hostname <사내-GHE-호스트>`를 실행한 뒤 다시 테스트하세요.
- `AI CLI` 칩이 빨간색(`X`)이면 해당 CLI가 시스템 `PATH`에 없거나 미설치 상태입니다.

</details>

---

## STEP 3. `Reviews` 열기 & 상단 **`자동승인`** 꼭 켜두기!

![STEP 3 Reviews 이동 및 상단 자동승인 켜기](./assets/guide/02-reviews-and-auto-approve.png)

1. **`①`** 좌측 레일 **`Reviews`** 아이콘 클릭 *(단축키 `Ctrl+4`)*
2. **`②`** **상단바 방패 아이콘 `자동승인` 클릭해서 ON으로 켜두기!** *(한 번 켜면 앱 재실행 후에도 유지)*
   - AI가 폴더 신뢰·명령 실행 권한을 물어볼 때 자동 통과시켜 **자리 비워도 리뷰가 멈추지 않음**
   - **PC 자동 절전 방지**가 함께 켜짐 *(모니터만 꺼지고, 퇴근 후에도 리뷰 요청 자동 처리)*
   - 기본 범위가 **`자동 리뷰만 자동승인`**이라 내 개발 워크트리는 건드리지 않아 안전!
3. **`③`** *(선택)* 2대 PC 분리 시 PC 역할 1클릭 전환: **`양방향`**(기본) · **`요청 전용`**(작업 PC) · **`수신 전용`**(리뷰 전용 PC)
4. **`④`** 우측 상단 **`⚙ Settings`** 클릭 → 모델·프롬프트 설정으로 이동

---

## STEP 4. 고급 / 중급 / 하급 모델 설정 (`Models & Workers`)

### 3-Tier 등급 의미

| 등급 | 언제 쓰이나요? | 추천 용도 |
| :--- | :--- | :--- |
| **고급 (`High`)** | 요청자가 정밀 리뷰가 필요할 때 직접 지정 | 아키텍처 변경 · 대규모 · 핵심 PR |
| **중급 (`Medium · 기본`)** | **기본값** — 별도 지정 없으면 이 모델로 실행 | 일반적인 PR 리뷰 |
| **하급 (`Low · 자동 Fallback`)** | 가벼운 PR용 **+ 고급/중급 한도 초과(Quota/429)·오류 시 1회 자동 전환!** | 경량·여유 모델 *(반드시 상·중급과 다르게 설정!)* |

![STEP 4 3-Tier 모델 설정 및 모델명 입력 규칙](./assets/guide/03-models-3tier.png)

### ⚠️ 모델명 입력 규칙 (실수 1순위!)

> **`--model` / `-m` 플래그 빼고 순수 모델명만 입력**하세요! (자동으로 `--model`이 붙습니다)

| AI CLI | 입력 규칙 | 입력 예시 |
| :--- | :--- | :--- |
| **Codex (`codex`)** | **반드시 전부 소문자!** *(대문자 섞으면 오류)* | `gpt-6.2-sol`, `gpt-5.4`, `gpt-5.3-codex` |
| **Claude Code (`claude`)** | 짧은 별칭 또는 전체 모델 ID | `sonnet`, `opus`, `haiku`, `claude-sonnet-4-5` |
| **Gemini CLI (`gemini`)** | 소문자 모델 ID | `gemini-2.5-pro`, `gemini-2.5-flash`, `gemini-3.1-pro-preview` |
| **Antigravity (`agy`)** | 사용할 모델 ID *(비우면 기본 모델)* | 모델 ID 또는 빈칸 |

### 따라하기
1. **`①`** **고급** 카드: AI CLI 선택 후 모델명 입력 *(예: `Codex` → **`gpt-6.2-sol`** 전부 소문자!)*
2. **`②`** **중급 (기본)** 카드: AI CLI 선택 후 모델명 입력 *(예: `Claude Code` → **`sonnet`**)*
3. **`③`** **하급 (Fallback)** 카드: **반드시 고급·중급과 다른 모델/CLI**로 설정 *(같으면 경고 배너 표시 & Fallback 미동작)*
4. **`④`** 카드 하단 **`>_ ...` 명령어 미리보기**로 실제 실행 커맨드가 올바른지 눈으로 확인 *(하단 임시 Worktree 정리는 **`10분 후 자동 확인·삭제 (추천)`** 유지)*
5. **`⑤`** 우측 상단 **`Save Changes`** 저장!

---

## STEP 5. 프롬프트 입력 (`Prompts` 탭)

![STEP 5 Prompts 탭 설정](./assets/guide/04-prompts-setup.png)

1. **`①`** 상단 **`Prompts`** 탭 클릭
2. **`②`** **1차 자동 리뷰 프롬프트** 입력:
   - 우리 팀 리뷰 스킬/기준 + **GitHub PR에 코멘트를 등록하라는 지시** + `{{review_report_path}}` 저장 지침 포함
   - ⚠️ **주의**: GitHub PR 코멘트 등록 지시가 빠지면 `GH 미등록`으로 완료 검증이 통과되지 않습니다!
3. **`③`** **재-리뷰 프롬프트 (2회차+)** 확인: 같은 PR에 재요청 시 자동 적용 *(이전 코멘트 반영 확인 위주, 비우면 1차 프롬프트 사용)*
4. **`④`** 하단 **변수 칩(`{{pr_number}}`, `{{review_report_path}}` 등)**을 클릭하면 커서 위치에 자동 삽입
5. **`⑤`** 우측 상단 **`Save Changes`** 저장!

<details>
<summary><strong>📋 복붙해서 바로 쓰는 기본 프롬프트 예시 보기</strong></summary>

#### 1차 자동 리뷰 프롬프트
```markdown
You are performing an automated code review for PR #{{pr_number}} ({{pr_url}}).
Title: {{pr_title}}
Branch: {{head_branch}} -> {{base_branch}} (commit {{head_sha}}, author @{{author}})

Instructions:
1. `pr-review` 스킬 기반으로 PR #{{pr_number}} ({{pr_url}})를 리뷰하고 GitHub PR 리뷰 코멘트를 등록해줘.
2. 전체 마크다운 리뷰 리포트를 `{{review_report_path}}` 경로에도 저장해줘 (jjdr 내장 Markdown Viewer 확인용).
```

#### 재-리뷰 프롬프트 (2회차+)
```markdown
You are performing a follow-up re-review (round #{{review_round}}) for PR #{{pr_number}} ({{pr_url}}).
Title: {{pr_title}}
Branch: {{head_branch}} -> {{base_branch}} (commit {{head_sha}}, previous reviewed commit {{previous_reviewed_sha}}, author @{{author}})

Instructions:
1. 내가 이전에 남긴 리뷰 코멘트가 이번 커밋({{head_sha}})에서 제대로 반영되었는지 확인하고, 새로 변경된 코드 위주로 PR #{{pr_number}} ({{pr_url}})를 재-리뷰해줘.
2. 이전 지적사항 반영 여부와 신규 이슈를 정리한 전체 마크다운 리뷰 리포트를 `{{review_report_path}}` 경로에도 저장해줘.
```

#### AI 코멘트 반영 프롬프트
```markdown
PR #{{pr_number}} ({{pr_url}})에 @{{reviewer}}님이 리뷰 코멘트를 등록했습니다. GitHub PR 리뷰 코멘트(gh pr view {{pr_number}} --comments / gh api)를 확인하고 지적된 항목을 검토해 코드 수정 및 테스트를 진행해줘.
```

</details>

---

## STEP 6. 실전 사용 (딱 2가지만 알면 끝!)

### A. 리뷰 요청하기 (작성자)

> 터미널에서 `gh pr create`하면 하단에 뜨는 퀵 바에서 **`[Select Reviewers]`**를 누르거나,  
> `Reviews (Ctrl+4)` 좌측 상단 **`[+ Request Review]`** → PR 선택으로 아래 창을 엽니다.

![STEP 6A 리뷰어 선택 및 등급 지정](./assets/guide/06-request-review-picker.png)

1. **`①`** 팀원 검색 또는 **`★ 즐겨찾기`** 1클릭으로 리뷰어 선택 *(최대 **4명**)*
2. **`②`** 리뷰어마다 **`고급` / `중급` / `하급`** 개별 지정 *(예: 핵심 리뷰어는 `고급`, 일반은 `중급`)*
3. **`③`** **`Request Review`** 클릭 → GitHub 리뷰어 지정 + 팀원 `jjdr`에 자동 리뷰 요청 완료!

### B. 코멘트 반영 & 나에게 온 리뷰 확인

![STEP 6B Reviews 대시보드 실전 루프](./assets/guide/07-reviews-daily-loop.png)

- **`①`** **`+ Request Review`**: 언제든 수동으로 PR 선택해 리뷰 요청
- **`②`** **`AI 코멘트 반영`**: 코멘트가 도착하면 어느 화면에 있든 최상단 알림이 뜸 → 클릭 한 번으로 로컬 Worktree AI에 수정 지시 전달! *(옵션 **`push 완료 후 자동 리뷰 요청`** 체크 시 푸시하자마자 재리뷰까지 자동!)*
- **`③`** **`Re-req`**: 모델 등급을 바꿔 다시 리뷰 요청
- **`④`** **`Review MD`**: 나에게 온 리뷰 전문을 `jjdr` 내장 Markdown 뷰어에서 바로 열람
- **`⑤`** **`Ack & Cleanup`**: 확인 완료 시 임시 Worktree 즉시 삭제 *(안 눌러도 기본 **10분 후 자동 확인·정리**, 터미널 보는 중엔 자동 유예)*

---

## 꼭 알아둘 주의사항 & 써보면 편한 점

<table>
  <tr>
    <th width="50%" align="left">⚠️ 주의사항</th>
    <th width="50%" align="left">✨ 편리한 점</th>
  </tr>
  <tr>
    <td valign="top">
      <ul>
        <li><strong>Draft PR은 요청 불가</strong>: GitHub에서 <code>Ready for Review</code>로 전환 후 요청하세요.</li>
        <li><strong>켠 시점 이후 요청만 자동 실행</strong>: 옛날 PR 폭주 방지용이므로, 처음 테스트할 때는 <strong>활성화 후 새로 요청</strong>해야 돌아갑니다.</li>
        <li><strong>일반 모드 프로젝트 등록 필수</strong>: 로컬 프로젝트가 1개+ 등록된 상태면 <strong>등록된 레포만</strong> 자동 리뷰됩니다. (미등록 레포는 스킵)</li>
        <li><strong>모델명 실수 주의</strong>: <code>--model</code> 빼고 이름만, <strong><code>codex</code>는 소문자</strong>(<code>gpt-6.2-sol</code>), 하급 Fallback은 상·중급과 다르게 설정!</li>
        <li><strong>프롬프트에 코멘트 등록 지시 필수</strong>: GitHub PR 코멘트를 안 올리면 <code>GH 미등록</code>으로 완료되지 않습니다.</li>
        <li><strong>팀 5인+ 폴링 주기</strong>: Rate Limit 여유를 위해 <code>90s</code>~<code>120s</code> 프리셋 권장.</li>
      </ul>
    </td>
    <td valign="top">
      <ul>
        <li><strong>별도 서버·웹훅 0</strong>: GitHub ETag(304) 조건부 폴링으로 미변경 시 API 소비 0. 사내 GHE·Fork 레포 모두 지원.</li>
        <li><strong>3-Tier + 자동 Fallback</strong>: 고급/중급 한도 초과 시 하급 모델로 자동 전환해 리뷰 완주.</li>
        <li><strong>2회차 자동 재-리뷰</strong>: 수정 Push 후 재요청하면 이전 지적사항 반영 여부를 집중 체크.</li>
        <li><strong>퇴근 무인 운영</strong>: 상단 <code>자동승인</code> ON + PC 절전 방지 + 완료 10분 후 Worktree 자동 정리.</li>
        <li><strong>리뷰 전용 모드 &amp; PC 역할 분리</strong>: 작업 PC(<code>요청 전용</code>) / 남는 PC(<code>수신 전용</code>) 분리 가능.</li>
        <li><strong>앱 닫아도 세션 유지</strong>: <code>herdr-core</code> 데몬 덕분에 <code>jjdr</code> 창을 닫아도 진행 중이던 리뷰는 끊기지 않음.</li>
      </ul>
    </td>
  </tr>
</table>

---

<details>
<summary><strong>🩺 자주 겪는 문제 5초 해결</strong></summary>

| 증상 | 해결 방법 |
| :--- | :--- |
| **리뷰 요청을 받았는데 안 돌아요** | ① `Settings → Team`에서 `Enabled` + **활성화 이후 새로 요청된 PR**인지 확인 ② 일반 모드라면 해당 레포가 로컬 프로젝트에 등록되어 있는지 확인 ③ 상단 PC 역할이 `요청 전용`으로 되어 있지 않은지 확인 ④ `Reviews → ⚙ Settings → Diagnostics` 탭에서 스킵 사유 바로 확인 |
| **`GH 미등록` 배지가 떠요** | AI가 로컬 리포트만 쓰고 GitHub에 리뷰 코멘트를 안 올린 경우입니다. `Prompts` 탭에 GitHub PR 코멘트 등록 지시(또는 `pr-review` 스킬)가 포함되어 있는지 확인하고, 카드의 `[터미널 보기]`로 확인하세요. |
| **모델 실행 오류가 나요** | `Models & Workers`에서 `codex` 모델명이 **전부 소문자**인지, `--model`을 중복으로 적지 않았는지, 하단 `$ ...` 명령어 미리보기를 확인하세요. |
| **상단에 빨간 `offline`이 떠요** | `herdr-core` 데몬 연결이 끊긴 상태입니다. `herdr-core` 설치 여부를 확인하고 앱을 재시작하세요. |
| **`API 잔여량 부족` 경고가 떠요** | `Settings → Team`에서 ETag 폴링 주기를 `120s` 또는 `180s 절약`으로 늘려주세요. *(잔여량 `<1000`이면 자동으로 절약 모드에 들어갑니다)* |

</details>

---

## 🪶 보너스: 리뷰 전용 모드 (`Review-Only`) 가이드

> **이런 팀원에게 추천!**  
> 이미 다른 IDE/터미널에서 개발 중이라 **`jjdr`은 작은 창으로 띄워 PR 리뷰 요청·수신만 쓰고 싶거나**, **로컬 프로젝트 등록 없이** 리뷰 전용 PC에서 가볍게 돌리고 싶을 때 딱 맞습니다!

### 1. 10초 전환하기

![리뷰 전용 모드 전환](./assets/guide/08-review-only-mode.png)

1. **`①`** 좌측 하단 `⚙ Settings` → **`General & HUD`** 탭 클릭
2. **`②`** **`리뷰 전용 모드 (Review-Only)`** 카드 선택
3. **`③`** **`Save Settings`** 클릭 → 작은 콤팩트 창으로 즉시 전환! *(재실행 시에도 유지)*

### 2. 리뷰 전용 화면 & 설정 한눈에 보기

<table>
  <tr>
    <th width="50%">메인 콤팩트 화면</th>
    <th width="50%">인라인 <code>⚙</code> 설정 (<code>연결·레포</code> 탭)</th>
  </tr>
  <tr>
    <td valign="top"><img src="./assets/guide/09-review-only-dashboard.png" alt="리뷰 전용 모드 메인 화면" width="100%" /></td>
    <td valign="top"><img src="./assets/guide/10-review-only-settings.png" alt="리뷰 전용 모드 인라인 설정" width="100%" /></td>
  </tr>
  <tr>
    <td valign="top">
      <ul>
        <li><strong>① 상단바</strong>: PC 역할(<code>양방향</code>/<code>요청 전용</code>/<code>수신 전용</code>) · <code>자동승인</code> ON · <code>+ 요청</code> · <code>Pin(항상 위)</code> · <code>⚙ 설정</code></li>
        <li><strong>② 요청한 리뷰</strong>: PR 클릭 → 재요청 · 등급 변경 · <strong><code>코멘트 프롬프트 복사</code></strong>(내 IDE AI에 그대로 붙여넣기!)</li>
        <li><strong>③ 완료 리뷰</strong>: <code>MD</code>로 내장 뷰어 열람 · <code>확인 &amp; 정리</code> <em>(안 눌러도 10분 후 자동 정리)</em></li>
        <li><strong>④ <code>&gt;_ 터미널</code></strong>: 클릭하면 옆으로 터미널이 쓱 펼쳐져 진행 상황 확인·승인·답장 가능</li>
      </ul>
    </td>
    <td valign="top">
      <ul>
        <li><strong>① <code>모드·외관</code> 탭</strong>: 버튼 1번으로 언제든 <strong><code>일반 모드(Full)로 전환</code></strong> 복귀 가능</li>
        <li><strong>② 감시 레포 추가 (선택)</strong>: 로컬 폴더 없이도 자동 탐색되며, 자주 쓰는 <code>owner/repo</code>를 넣으면 ETag 304로 더 빨라짐</li>
        <li><strong>③ 클론 방식 선택</strong>: <strong><code>자동 얕은 클론 (권장)</code></strong>(전체 코드 탐색 · 캐시 자동 관리) vs <strong><code>클론 없이 gh 전용</code></strong>(디스크 0)</li>
        <li><strong>④ <code>캐시 비우기</code></strong>: 유휴 리뷰 클론 캐시를 1클릭으로 정리</li>
      </ul>
    </td>
  </tr>
</table>

### 3. 일반 모드 vs 리뷰 전용 모드 비교

| 구분 | 일반 모드 (`Full`) | 리뷰 전용 모드 (`Review-Only`) |
| :--- | :--- | :--- |
| **로컬 프로젝트 등록** | 1개+ 등록 시 등록된 레포만 리뷰 *(속도 빠름)* | **불필요** *(Zero-Project 자동 탐색·얕은 클론)* |
| **창 크기** | 전체 관제탑 (Radar · Queue · Zen · Reviews) | 작은 세로 Partial 창 *(IDE 옆 상주 · `Pin` 지원)* |
| **코멘트 반영** | **`[AI 코멘트 반영]`** 클릭 시 로컬 Worktree AI 자동 실행 | **`[코멘트 프롬프트 복사]`** 후 사용 중인 IDE AI에 붙여넣기 |

