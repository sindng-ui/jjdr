# Zen Inbox 승인 카드 전면 개편 구현 계획서 (`Z1 · Zen Pebble Slip`)

> **확정 시안**: `Z1 · Zen Pebble Slip` (시안 C 제로-노이즈 모노리스 정보 위계 + 네모 탈피 `32px` 조약돌 스쿼클 + 좌측 상단 특대 `#PR` 앵커 + 시안 B 일체형 절취선 도장 스텁 & 찢어 넘기기 애니메이션 + 중앙 빨간 `✓ CLEARED` / `✓ APPROVED` 인장)  
> **작성일**: 2026-12-24

---

## 1. 핵심 설계 목표

1. **정보 다이어트 & 0.5초 판독 위계 (시안 C 기반 + 대형 `#PR`)**
   - **제거 대상**: 원본 Windows 워크트리 경로(`K:\...`), 중복 브랜치명, 제목과 경쟁하는 몬스터 이름 텍스트, 카드 내부의 중복 거대 `Clear & Next` CTA 버튼, 3D 호버 광택 틸트.
   - **좌측 상단 특대 `#PR` 앵커 (`32px` ExtraBold `tabular-nums`)**: PR이 있는 작업은 클릭 시 브라우저에서 바로 열리는 대형 `#142` 앵커를 시선 제1 고정점으로 배치합니다. PR이 없는 로컬 작업은 부드러운 원형 상태 오르브로 자연 대체해 빈 여백이 어색하지 않게 합니다.
   - **네모 탈피 Zen 조형**: `rounded-[32px]` 조약돌 스쿼클, 좌상단 은은한 상태 라디얼 미스트(`radial-gradient`, Zero-Blur), 무테두리 숨 쉬는 브리핑(단, 권한 승인 명령어만 정갈한 모노 캡슐로 강조), `rounded-full` 실무 칩 & 캡슐형 빠른 답장 입력창.
2. **일체형 절취선 도장 스텁 & 찢어 넘기기 모션 (시안 B 결합)**
   - **깊은 `26px` 반원 노치 + SVG 원형 점묘 절취선(`• • •`)**으로 좌측 본체와 우측 도장 스텁(`142px`)을 하나의 티켓 오브제로 일체화합니다.
   - **Zero-Reflow 반응형**: 컨테이너 폭(`ResizeObserver` `contentRect.width`)이 `560px` 미만으로 좁아지면(우측 터미널 드로어 확장 시) 우측 스텁이 하단 가로 점묘 절취 바 형태로 자동 전환되어 절대 깨지지 않습니다.
   - **60fps GPU-Only 애니메이션 타임라인 (~650ms)**:
     - `0ms`: 원클릭 / 0.2초 홀드(`ref` + `rAF` 0-rerender SVG 압력 링) / `Ctrl+Enter` → 우측 원형 도장 코어 회전 눌림(`scale(0.85) rotate(22deg)`) + 전용 합성 SFX(`playZenTicketStampSfx`), 즉시 ack/approve 영속화(Sticky Lock·비부활 불변식 100% 보존).
     - `60ms`: 좌측 본체 정중앙에 선명한 빨간 **`✓ CLEARED` / `✓ APPROVED` 둥근 이중 인장** + 충격파 링 + 8방향 잉크 스파크 + 카드 리코일(`zen-pebble-recoil`).
     - `310ms`: 우측 절취 스텁이 절취선 기점으로 꺾이며 찢어짐(`zen-pebble-stub-tear` / 좁은 폭 `zen-pebble-stub-tear-bottom`).
     - `400ms`: 티켓 전체가 위로 경쾌하게 플릭 아웃(`zen-pebble-exit-up`).
     - `650ms`: 다음 우선순위 카드 상승 입장(`zen-anim-rise`) 또는 All Clear 전환.
3. **성능 & 900줄 상한 가드레일**
   - **Zero-Blur 100%**: `backdrop-filter`, `filter: blur()`, `drop-shadow()` 사용 0건.
   - **평소 0% CPU**: 대기 중 무한 CSS/rAF 애니메이션 0개, 클릭·전환 시 1회성 GPU 합성(`transform`, `opacity`, SVG `stroke-dashoffset`)만 실행 (`prefers-reduced-motion` 준수).
   - **파일 크기 안전화**: 현재 881줄인 `ZenModeView.tsx`에서 별도 `ZenTactileControl`/`pullLiftRef`/`dialAngle`을 정리해 **~835줄로 축소**하고, `ZenHeroCard.tsx`(573줄)는 순수 엔진 + 스텁 컴포넌트로 역할 분리해 **~340줄**로 경량화합니다.

---

## 2. 파일별 변경 계획

### 신규 생성 (3개)
| 파일 | 역할 | 예상 줄 수 |
| :--- | :--- | :---: |
| `src/utils/zenHeroBriefing.ts` | Zen Inbox 카드 순수 상태/톤·타이틀·비중복 서브라인·브리핑 추출기 (`session.liveDigest !== undefined` 엄수, `.liveDigest ??` 금지, 원본 Windows 경로 노출 차단, 권한 승인/Auto-Review/Merged 컨텍스트 판정) | ~120줄 |
| `src/utils/zenHeroBriefing.test.ts` | 5가지 상황(작업 완료·권한 승인·AI 리뷰·Merged·PR 없음), `liveDigest === ""` 보존, 중복 브랜치 제거 단위 테스트 | ~140줄 |
| `src/components/zen/ZenPebbleStampStub.tsx` | Z1 일체형 절취선 도장 스텁 (`React.memo`, 깊은 반원 노치 + SVG 점묘 절취선, 대기 큐 도트 `1/N`, `ref`+`rAF` 200ms 홀드/원클릭 0-rerender 압력 링, `stampPulseNonce` 키보드 연동 반동, 좁은 폭 하단 바 전환, `Skip` 필, 언마운트 완전 정리) | ~210줄 |

### 수정 (8개)
| 파일 | 변경 내용 |
| :--- | :--- |
| `src/components/zen/ZenHeroCard.tsx` | Z1 조약돌 스쿼클(`rounded-[32px]`) + 좌상단 라디얼 미스트 + 좌측 특대 `32px` `#PR` 앵커(PR 없을 시 원형 상태 오르브) + 상황별 적응형 실무 칩(`Review MD`/`✓ GitHub · @author`/`Diff +N -M`/`Request Review`/`AuthorReviewStatusBar`/`MERGED Dismiss`) + `QuickReplyBar variant="zen_pill"` + 중앙 빨간 둥근 이중 인장 `✓ CLEARED`/`✓ APPROVED` + 충격파/8방향 스파크 + `ResizeObserver` `contentRect.width < 560` 0-reflow 좁은 폭 감지 + `<ZenPebbleStampStub />` 일체화 (`573줄 → ~340줄`) |
| `src/components/shared/QuickReplyBar.tsx` | 선택적 `variant?: "default" \| "zen_pill"` prop 추가 (`zen_pill`일 때만 `rounded-full` 소프트 캡슐 입력 바 렌더 — Radar/Queue/Attention 기존 UI 0% 영향) |
| `src/components/zen/ZenModeView.tsx` | 별도 `<ZenTactileControl />` · `pullLiftRef` · `handlePullProgress` · `dialAngle` 제거, `stubTearActive` / `stampPulseNonce` / `queueIndex` / `queueTotal` 전달, `playZenTicketStampSfx` 연동, Sticky Lock·`dismissedStamps`·`acknowledgeReadySession`·`approveTerminal`·단축키 흐름 100% 보존 (`881줄 → ~835줄` 축소) |
| `src/components/zen/ZenModeTopBar.tsx` | Inbox 탭에서 구식 `Holo + Lever \| Desk Stamp` 스위처 제거해 상단바 정돈 (`Dispatch`의 `우주 \| 리스트` 스위처 및 `ZenDispatchView`/`ZenWorkerCard`의 `styleMode` 호환성은 100% 유지) |
| `src/styles/zenMode.css` | Z1 전용 1회성 GPU 키프레임(`zenPebbleStampSlam`, `zenPebbleShockRing`, `zenPebbleRecoil`, `zenPebbleStubTear`, `zenPebbleStubTearBottom`, `zenPebbleExitUp`) 및 `prefers-reduced-motion` 추가. `ZenDispatchView`/`ZenWorkerCard` 공용 기존 클래스(`.zen-holo-*`, `.zen-anim-rise`, `.zen-anim-drop`, `.zen-stamp-mark`)는 100% 보존 |
| `src/index.css`, `src/styles/themesExtra.css` | 7개 전 테마(`aurora`, `lounge`, `nordic`, `botanical`, `velvet_plum`, `espresso_noir`, `kyoto_paper`)에 `--stage-solid` 토큰 추가해 반원 절취선 노치가 다크·라이트 모든 테마에서 배경과 완벽히 맞물리도록 보장 |
| `src/utils/zenSound.ts`, `src/utils/zenSound.test.ts` | `playZenTicketStampSfx` (회전 펀치 + 절취선 플릭 합성음, 기존 Lazy `AudioContext` 재사용) 추가 및 테스트 보강 |
| 문서 3축 동기화 | `docs/app_map/frontend_zen.md` · `docs/UI_SCENARIOS.md`(`S5-2`) · `docs/TEST_COVERAGE_MATRIX.md` |

### 삭제 (데드 코드 정리 — 2개)
- `src/components/zen/ZenTactileControl.tsx`, `src/components/zen/ZenDeskStampControl.tsx` (전수 검색 결과 Zen Inbox 외 참조처 0건, 신규 `ZenPebbleStampStub.tsx`로 완전 대체)

---

## 3. 확인 포인트

1. **중앙 빨간 도장 기본 스타일**: Z1의 부드러운 조약돌 곡선과 가장 잘 어울리는 **`둥근 이중 인장 (✓ CLEARED / ✓ APPROVED)`**을 기본으로 적용합니다.
2. **Inbox 상단바 정리**: 기존 `Holo + Lever | Desk Stamp` 스위처는 새 Z1 일체형 디자인으로 단일화되면서 Inbox 상단바에서 깔끔히 제거합니다. (`Dispatch` 탭의 `우주 | 리스트`와 Solo 영입 카드 호환성은 유지됩니다.)

---

## 4. 검증 및 성능 감사 계획

구현 완료 후 아래 자동 게이트를 모두 실행하고 결과를 `docs/zen_inbox_pebble_slip_test_results_2026-12-24.txt`에 기록합니다:
- [ ] `npm run test` (신규 `zenHeroBriefing.test.ts`, 기존 `zenQueue.test.ts`, `zenSimulation.test.ts`, `zenSound.test.ts` 포함 전 스위트 PASS)
- [ ] `npm run check:perf` (Zero-Blur, 900줄 상한, O(1) 구독 격리, 무한 애니메이션 절전, `.liveDigest !== undefined` 계약 PASS)
- [ ] `npm run check:map` (`APP_MAP.md` 및 `docs/app_map/frontend_zen.md` 유령/누락 경로 0건 PASS)
- [ ] `npm run build` (TypeScript + Vite 프로덕션 번들 성공)
- [ ] 구현 후 성능 재점검(Re-render, Memory/타이머·리스너 정리, GPU 합성, Dispatch/QuickReply 리그레션 0건) 수행
