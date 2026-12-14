# Time to Chill v2 구현 계획서 (2026-12-05)

## 목표
`Zen → Inbox (Time to Chill)`에 머무른 채 `Zen → Reviews`와 왕복하지 않고도 정신력 소모 없이 전체 진행 상황과 자동 리뷰 상태를 한눈에 파악하고, 배경(Backdrop)도 시원하게 감상할 수 있도록 개선합니다.

## 핵심 구현 항목
1. **Working 카드 3분류 (`src/utils/zenChillOverview.ts`)**:
   - `Auto-Review`: `autoReviewJobsByWorktree` / `terminal_address` 매칭 → `#PR` + `by @author_id` + 모델 등급 필수 표시 + `queued`/`creating_wt` 대기 큐 미니 칩 표시
   - `My PR`: `authoredReviews` 매칭 또는 `(mission.prNumber !== null && mission.kind !== "review")` → `#PR` + 연결된 Outgoing 리뷰어 미니 상태 표시
   - `Other`: 위 두 분류 외 모든 working 카드
2. **Outgoing 자동 리뷰 핵심 요약 스트립 (`src/components/zen/ZenChillOutgoingStrip.tsx`)**:
   - `#PR` + `@리뷰어 상태` 1줄 초슬림 알약 스트립 (`+N 완료 ▾`, `[+ 요청]`)
   - 클릭 시 Zero-Blur 미니 팝오버로 `Re-req`, `GitHub 열기`, `로컬 터미널 Peek`, `Reviews 상세` 즉시 실행
3. **치우침 보정 가변 레이아웃 (`src/components/zen/ZenChillWorkingBoard.tsx`)**:
   - 빈 분류 자동 숨김, 2개·3개 활성 시 개수 비율 기반 12-col 가변 폭(`8:4`, `6:3:3`) 및 내부 2열 서브그리드 자동 확장
   - Scenic 모드 2줄 높이 상한 + `+N more` / 필터 칩(`All | My PR | Auto-Rev | Other`) 포커스 전환
4. **Backdrop 보존 Zero-Blur 3단 밀도 HUD (`src/components/zen/ZenScenicEmptyHud.tsx`)**:
   - 상단 인사말 1줄 초슬림 캡슐화, Zero-Blur 호흡형 반투명 Surface(`.zen-chill-glass-card`/`.zen-chill-glass-dock`)
   - `Compact` (배경 55%+) ↔ `Ambient` (1줄 요약 바 + 클릭 확장 트레이, 배경 85%+) ↔ `Pure View` (100%)
5. **성능 가드레일 준수**:
   - Zero-Blur, 900줄 상한, 구독 격리, `React.memo` + `useMemo`/`useCallback`, BG 절전 준수
