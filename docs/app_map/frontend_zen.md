# Frontend Zen Mode Map

> [← 전체 지도 (`APP_MAP.md`)](../../APP_MAP.md) · 관련 맵: [Frontend Team Reviews](frontend_team.md) (Zen `Reviews` 탭 포함) · [Frontend Views](frontend_views.md) · [Frontend Core](frontend_core.md)

Zen(놈팽이) 모드(`Ctrl+3`) Inbox 결재, Dispatch 일꾼 소환/배치, 몬스터 페르소나, All Clear 2D 픽셀/사진 배경 & Chill 사운드스케이프, Daily Work Recap 엔진과 컴포넌트를 정의합니다.

---

## 1. Zen Hooks (`src/hooks/useZen*.ts`)

| 파일 | 역할 | 주요 인터페이스 / Export |
| :--- | :--- | :--- |
| `src/hooks/useZenDispatchShortcuts.ts` | Zen Dispatch 전용 키보드(`1~9`, `1`/`2`/`Enter` 고용 확정, `hasBlockingModalOpen` 전체 모달 가드) 및 전역 논스(`zenSkipNonce`/`zenPrevNonce`/`zenApproveNonce`) 바인딩 훅 | `useZenDispatchShortcuts` |
| `src/hooks/useZenDispatchMonitor.ts` | Zen Dispatch 출동 감지 전용 훅 (`watchedAddrs` `useShallow` 원자적 터미널/프리뷰 구독, 실제 사용자 프롬프트 입력·전송 게이트 + Folder Trust/권한 감지 + 승인 3초 쿨다운 + `working` 650ms 지속 확인) | `useZenDispatchMonitor` |
| `src/hooks/useZenInboxShortcuts.ts` | `ZenModeView` 분리 Inbox 단축키(`Ctrl+N`/`Ctrl+Arrow`/`Ctrl+Enter`)·Running 세션 Peek 순환·Reviews 열람 중 신규 태스크 Edge-Triggered 자동 복귀 훅 | `useZenInboxShortcuts` |
| `src/hooks/useZenChillBackdrop.ts` | Zen All Clear 배경 설정·`Pure View` 토글·커스텀 사진 갱신 버전(`photoVersion`) 상태 관리 전용 훅 | `useZenChillBackdrop` |

---

## 2. Zen Engines, Audio, Pixel Art & Styles

> `src/utils/zenReviews.ts`는 [Frontend Team Map](frontend_team.md) 참조.

| 파일 | 역할 | 주요 인터페이스 / Export |
| :--- | :--- | :--- |
| `src/utils/zenQueue.ts` | Zen(놈팽이) 모드 Z-축 최상단 1장 선정(`selectZenTopCard`), Sticky Lock 판정, 수동 스킵 순환(`computeNextSkippedOrder`), 진행 중 카드 30분 기준 점진 프로그레스(최대 92%)·4단계 색상 계산(`computeRunningProgressVisual`), 스타일(`holo_stamp`/`gacha_dial`) 및 날짜별 클리어 카운터(`localStorage`) | `selectZenTopCard`, `computeNextSkippedOrder`, `computeRunningProgressVisual`, `RunningProgressVisual`, `readStoredZenStyle`, `writeStoredZenStyle`, `readTodayClearedCount`, `incrementTodayClearedCount`, `ZenCardStyle` |
| `src/utils/zenDispatch.ts` | Zen 「Dispatch (Worker Dispatch)」 순수 엔진: 프로젝트별 대기 요약(`buildDispatchProjectSummaries`), AI Idle(MRU/최근결재순) 우선 + 빈 Worktree 후순위 덱 생성(`buildProjectDispatchDeck`), 신규 고용 즉시 카드 합성(`buildFallbackHiredWorker`), Folder Trust/셋업 프롬프트 판별(`isTrustOrSetupPrompt`), 준비도 분류(`fresh`/`continuing`/`dormant`), 원형 인덱스 순환(`stepDispatchIndex`) | `buildDispatchProjectSummaries`, `buildProjectDispatchDeck`, `buildFallbackHiredWorker`, `isTrustOrSetupPrompt`, `classifyWorkerReadiness`, `stepDispatchIndex`, `ZenDispatchWorker`, `ZenDispatchProjectSummary`, `WorkerReadiness` |
| `src/utils/zenDispatchSearch.ts` | Zen Dispatch Assign 모드 일꾼 검색·점수화 순수 엔진 (PR#, 카드명, 브랜치, 프로젝트명, 몬스터명, 메모, 한글/영문 작업 유형 멀티 토큰 매칭) | `filterDispatchWorkers`, `DispatchSearchMatch` |
| `src/utils/workerPersona.ts` | Worktree별 결정론적(FNV-1a) 몬스터 캐릭터 페르소나 생성기 및 활성 Working 집합 비충돌 분산 할당기(`assignDistinctWorkerPersonas`, 1~6개 체형/색상/이름 0% 중복, 최대 48종 조합) — Dispatch/Inbox/배경/Rail 간 일관 식별 | `getWorkerPersona`, `assignDistinctWorkerPersonas`, `hashPersonaSeed`, `WorkerPersona`, `MonsterBodyType`, `MonsterEyeType`, `MonsterMouthType` |
| `src/utils/zenSound.ts` | Zero-asset Lazy 공유 Web Audio `AudioContext`(2.5초 유휴 자동 `suspend` + Soundscape 참조 카운트 `acquireZenAudioContext`/`releaseZenAudioContext`/`suspendSharedZenAudioContext`) 및 촉감 신스 SFX(`playZenStampSfx`/`playZenLeverSfx`/`playZenDeploySfx`/`playZenAllClearSfx`), ON/OFF 영속화(`localStorage`), 연속 클리어 콤보 포맷터(`formatZenComboLabel`) | `getSharedZenAudioContext`, `acquireZenAudioContext`, `releaseZenAudioContext`, `suspendSharedZenAudioContext`, `readStoredZenSfxEnabled`, `writeStoredZenSfxEnabled`, `playZenStampSfx`, `playZenLeverSfx`, `playZenDeploySfx`, `playZenAllClearSfx`, `formatZenComboLabel` |
| `src/utils/zenChillAudio.ts` | 초경량 스트리밍 실제 현장녹음(`public/sounds/` CC0/CC-BY 6종: 파도·갈매기·기차·계곡·눈길·창문 빗소리 `rain-on-window.mp3`, `<audio preload="none">`, 무음 구간 디코더 자동 일시정지) + 알프스 겨울 오르골·첼레스타 사운드스케이프 엔진 (+ `zenChillAudio.test.ts`) | `CHILL_AUDIO_ASSETS`, `WINTER_CELESTA_MELODY`, `ChillSoundscapeEngine`, `ChillAudioFrameParams`, `computeSeagullVisitEnvelope`, `computeCoastalTrainMotion`, `computeGlacierExpressMotion` |
| `src/utils/zenRecap.ts` | Zen Daily Work Recap 7일 롤링 저장소(`localStorage`), 결재/출동 이벤트 누적(`recordZenRecapEvent`), 라이브 Diff/병합 상태 병합(`enrichRecapEntries`), 일일 MVP 선정(`pickDailyMvp`), Standup/Compact Markdown 생성(`buildDailyRecapMarkdown`) | `recordZenRecapEvent`, `readAllDailyRecaps`, `enrichRecapEntries`, `pickDailyMvp`, `buildDailyRecapMarkdown`, `getRecapDateKey`, `getYesterdayDateKey`, `DailyWorkerRecapEntry`, `DailyRecapLog`, `RecapMarkdownFormat` |
| `src/utils/zenChillBackdrop.ts` | Zen Inbox All Clear / Time to Chill 배경 프리셋 6종(`none` 기본 중앙 카드 + 4종 2D 도트: `resort_beach`/`coastal_train`/`alpine_chalet`/`glacier_express` + `custom_photo` 유저 사진), 시간대(`auto`/`day`/`golden`/`sunset`/`night`) 자동 해석, Chill Sound ON/OFF·볼륨(`0..100%`)·사진 앰비언트(`ocean`/`hearth`/`alpine`), 사진 구도(`top`/`center`/`bottom`)·비네팅 및 `localStorage` 영속화 (+ `zenChillBackdrop.test.ts`) | `ChillBackdropScene`, `ChillBackdropMood`, `ResolvedChillMood`, `ChillPhotoPosition`, `ChillPhotoAmbient`, `ChillBackdropConfig`, `CHILL_BACKDROP_PRESETS`, `CHILL_MOOD_OPTIONS`, `CHILL_PHOTO_POSITIONS`, `CHILL_PHOTO_AMBIENT_OPTIONS`, `DEFAULT_CHILL_BACKDROP`, `isSnowBackdropScene`, `getPhotoObjectPosition`, `resolveEffectiveChillMood`, `clampChillScrim`, `clampChillSoundVolume`, `normalizeChillBackdropConfig`, `readStoredChillBackdrop`, `writeStoredChillBackdrop` |
| `src/utils/zenChillOverview.ts` | Time to Chill v2 순수 분류·레이아웃 엔진: Working 세션 3분류(`my_pr`/`auto_review`/`other`) + `queued`/`creating_wt` 자동 리뷰 대기 큐 추출(`classifyChillWorkingSessions`), 치우침 보정 12-col 가변 컬럼 폭 계산(`computeChillColumnLayout`), Outgoing 자동 리뷰 핵심 요약·로컬 워커 교차 매칭(`buildChillOutgoingSummary`), Scenic HUD 밀도(`compact`/`ambient`) 영속화 (+ `zenChillOverview.test.ts`) | `ChillWorkingCategory`, `ChillHudDensity`, `ClassifiedWorkingItem`, `ChillWorkingBuckets`, `ChillColumnAllocation`, `ChillOutgoingReviewerChip`, `ChillOutgoingSummaryItem`, `ChillOutgoingSummary`, `classifyChillWorkingSessions`, `computeChillColumnLayout`, `buildChillOutgoingSummary`, `readStoredChillHudDensity`, `writeStoredChillHudDensity` |
| `src/utils/zenPhotoStore.ts` | 유저 업로드 배경 사진 비동기 IndexedDB(`jjdr-zen-assets`) 저장소 & 클라이언트 1920×1080 HD WebP/JPEG 자동 최적화 엔진 (+ `zenPhotoStore.test.ts`) | `StoredChillPhoto`, `StoredChillPhotoMeta`, `computePhotoFitDimensions`, `validatePhotoFile`, `optimizeChillPhotoFile`, `saveChillPhoto`, `loadChillPhoto`, `clearChillPhoto` |
| `src/utils/zenPixelCommon.ts` | 2D 픽셀아트 공용 프리미티브: 여름/겨울 4시간대 팔레트, 비대칭 자연 산맥 능선·빙하 눈골짜기 셰이딩(`drawNaturalMassif`), 계곡 안개, 오로라 커튼, 구름/바다/소나무/전구/여름·겨울 픽셀 몬스터/눈 내림 | `PIXEL_W`, `PIXEL_H`, `SUMMER_PALETTES`, `WINTER_PALETTES`, `px`, `noise1`, `sampleRidgeProfile`, `drawSkyBands`, `drawAuroraCurtains`, `drawFluffyCloud`, `drawSeaBase`, `drawNaturalMassif`, `drawValleyMist`, `drawSnowPine`, `drawStringLights`, `drawSummerMonster`, `drawWinterMonster`, `drawSeagull`, `drawSnowfall` |
| `src/utils/zenPixelScenes.ts` | Zen All Clear 전용 2D 픽셀 씬 라우터 & 3종 씬 렌더러 (`coastal_train`·`alpine_chalet`·`glacier_express`, `resort_beach`는 `zenPixelResortCoast.ts`, `rainy_cafe`는 `zenPixelNewScenes.ts` 위임 + `zenPixelEasterEggs.ts` 오버레이) | `PixelBackdropScene`, `PixelSceneRenderOptions`, `ChillStaticLayerCache`, `ChillStaticCacheHolder`, `getScenePixelDimensions`, `drawChillPixelScene` |
| `src/utils/zenPixelNewScenes.ts` | Zen All Clear 신규 2D 픽셀 씬(`rainy_cafe`: 비 오는 심야 카페 창가, 정적 레이어 캐싱 320×180) 렌더러 | `drawRainyCafeScene` |
| `src/utils/zenPixelEasterEggs.ts` | All Clear 2D 픽셀 씬 클릭 이스터에그 유계 링버퍼(최대 8개, 추가 타이머 0, 씬/영역/몬스터별 별똥별·물결·갈매기·눈꽃·빗방울·커피 하트·핑·말풍선) | `MAX_PIXEL_EASTER_EGGS`, `PixelEasterEgg`, `PixelEasterEggKind`, `spawnPixelEasterEgg`, `pruneAndDrawPixelEasterEggs` |
| `src/utils/zenPixelResortCoast.ts` | `Pixel Resort Coast` (`resort_beach`) 전용 2-레이어(`foreCanvas` 석양 산 뒤 가림) 240×135 렌더러 및 2-패스 풍성한 야자수·코너 덤불 | `drawResortBeachScene` |
| `src/utils/zenPixelWorkers.ts` | Time to Chill 배경 전용 Working 할당 몬스터(`WorkerPersona`) 픽셀 아트 렌더러(체형/눈/팔레트 + 타이핑 모션·미니 노트북) 및 4개 씬 비충돌 전경 슬롯 테이블 | `WorkingBackdropMonster`, `drawWorkingPersonaPixel`, `drawSceneWorkingMonsters` |
| `src/styles/zenMode.css` | Zen(놈팽이) 모드 60fps GPU 전용(`transform`/`opacity`, `:hover` 한정 `will-change`, `prefers-reduced-motion` 및 `:root[data-jjdr-idle="true"]` BG/저전력 일시정지 준수) Zero-Blur 애니메이션(3D 홀로그램 광택, 도장 쾅, 상승/가챠 드롭, 궤도 회전) | `.zen-holo-card`, `.zen-stamp-mark`, `.zen-anim-rise`, `.zen-anim-drop` |

---

## 3. Zen Components (`src/components/zen/`)

> Zen `Reviews` 탭 컴포넌트(`ZenReviewsView`, `ZenOutgoingReviewsColumn`, `ZenIncomingReviewsColumn`, `ZenIncomingReviewCard`)는 [Frontend Team Map](frontend_team.md) 참조.

| 파일 | 역할 | 주요 인터페이스 / Export |
| :--- | :--- | :--- |
| `src/components/zen/WorkerMonsterAvatar.tsx` | Zero-Blur 순수 SVG 몬스터 아바타 컴포넌트 (`ready`/`working`/`sleeping`/`alert`/`mystery` 표정·수면 `Zzz`·경고 `!` 지원) | `WorkerMonsterAvatar`, `MonsterMood` |
| `src/components/zen/ZenChillBackdropCanvas.tsx` | `React.lazy` Zero-Blur 배경 레이어 (4종 2D 픽셀 12fps `setTimeout→rAF` 스케줄링·백그라운드 `visibilitychange`/BG 절전·저전력 애니메이션 0-wakeup 완전 정지 OR IndexedDB 저장 유저 커스텀 사진 `ObjectURL` 렌더링 + 상/하단 스마트 스크림 + 비네팅 + `ChillSoundscapeEngine` 라이프사이클) | `ZenChillBackdropCanvas` |
| `src/components/zen/ZenChillBackdropPicker.tsx` | Zen All Clear 상단바 `Backdrop` 원클릭 꾸미기 팝오버 (6종 씬 선택, 커스텀 사진 클릭·드래그&드롭 업로드/교체/삭제·미리보기·`Top`/`Center`/`Bottom` 구도·비네팅, 픽셀 씬 전용 시간대 `Auto`/4종·스크림·Chill Sound ON/OFF·볼륨 슬라이더·몬스터/눈/모션 및 `Pure View` 토글) | `ZenChillBackdropPicker` |
| `src/components/zen/ZenScenicEmptyHud.tsx` | 4종 픽셀/커스텀 사진 배경 활성 시 Zero-Blur 오픈 시닉 플로팅 HUD: 상단 1줄 초슬림 캡슐(`buildChillHeaderHighlights` 기반 `working`/`PR changes req`/`PR waiting`/`review queued`/`cleared` 클릭 가능 칩, `idle`/`standby` 제거) + `ZenChillOutgoingStrip`, 중앙 오픈 수평선(55%~85%+), 하단 `Compact`(3분류 가변 보드) ↔ `Ambient`(1줄 요약 칩 + 클릭 확장 트레이) 밀도 토글 & Quick Dispatch 도크 (`React.memo`) | `ZenScenicEmptyHud` |
| `src/components/zen/ZenChillOutgoingStrip.tsx` | Time to Chill 전용 Outgoing 자동 리뷰 상시 알약 스트립 (머지 전 모든 오픈 PR 항상 표시·`완료` 접힘 제거, `#PR` + `@리뷰어 상태` + 요청 경과 `7m` + `[+ 요청]`, 클릭 시 Zero-Blur 미니 팝오버로 `[AI 코멘트 반영]`/`[전원 재요청]`/`Re-req`/`GitHub 열기`/`터미널 Peek`/`Reviews 상세` 원클릭 실행, `React.memo`) | `ZenChillOutgoingStrip` |
| `src/components/zen/ZenChillWorkingBoard.tsx` | Time to Chill 전용 3분류(`My PR`/`Auto-Review`/`Other`) 치우침 보정 12-col 가변 Working 보드 + 분류 필터 칩 + `+N more` 포커스 확장(Classic 카테고리당 18건/포커스 24건 상한, `missionOverride` 전달로 정규식 중복 실행 방지) + `queued`/`creating_wt` 자동 리뷰 대기 칩 (`React.memo`, Zero-Blur) | `ZenChillWorkingBoard` |
| `src/components/zen/ZenModeTopBar.tsx` | `ZenModeView` 분리 상단 바: `[Inbox \| Dispatch \| Reviews]` 3탭(팀 모드 ON 시 `Reviews` 배지 포함), 스타일 스위처, All Clear 배경 피커, SFX, Today Cleared (`React.memo`) | `ZenModeTopBar` |
| `src/components/zen/ZenModeView.tsx` | Zen 모드 (`Ctrl+3`) 메인 스테이지: `ZenModeTopBar`, `useZenInboxShortcuts` 분리 위임, All Clear 배경 꾸미기(`runningWorktreeSig` 기반 몬스터 배열 참조 고정), WeakMap 레인 셀렉터 캐시, 팀 비활성 시 리뷰 스토어 구독 격리, Sticky Lock, `pullLiftRef` 무-리렌더 레버 드래그, 연속 클리어 콤보, 자동 리뷰 결재 시 `ackAutoReviewJob` 연동 | `ZenModeView`, `computeDispatchLanesSig` |
| `src/components/zen/ZenHeroCard.tsx` | Zen Inbox 단일 히어로 카드 (영문 UI, `cardContainerRef`/`pullLiftRef` 직접 틸트·리프트, 동일 몬스터 아바타·이름 연계, 결재 도장 쾅 오버레이, `AUTO-REVIEW` 배지 & `[Review MD]` 뷰어 버튼, `authoredReviewsByPr`/`authoredReviewsByBranch` 기반 작성자 PR 배지·`<AuthorReviewStatusBar />`, `MERGED` `Dismiss`, Diff/CTA) | `ZenHeroCard` |
| `src/components/zen/ZenDispatchView.tsx` | Zen 「Dispatch」 3-Step 오케스트레이터 (`soloTerminal` O(1) 단건 구독 & `pullLiftRef` 무-리렌더 레버 드래그, 신규 고용 단독 영입 → `HIRED!` 도장 → `DISPATCHED!` 도장 후 결재함 복귀) | `ZenDispatchView` |
| `src/components/zen/ZenDispatchPicker.tsx` | Zen 「Dispatch」 Step 1(프로젝트 선택) · Step 2(Hire Worker vs Assign Worker, `AI` 표기) · `ZenHiringStage`(소환 포털/실루엣 몬스터 대기 연출) · 대기 일꾼 없음 안내 UI (`React.memo`, Zero-Blur) | `ZenProjectPicker`, `ZenActionPicker`, `ZenHiringStage`, `ZenNoWorkersNotice` |
| `src/components/zen/ZenWorkerCard.tsx` | Zen Dispatch 일꾼 캐릭터 시트 카드 (`pullLiftRef` 무-리렌더 드래그 리프트, `NEW RECRUIT`/`HIRED WORKER`/`ASSIGN WORKER` 배너, Solo 고용 모드, 몬스터 아바타·이름·직함, 준비도/MERGED/미션 배지, 인라인 별칭 편집, 수정 파일 칩, Diff, Dismiss, 마지막 요약) | `ZenWorkerCard` |
| `src/components/zen/ZenWorkerSearchBar.tsx` | Zen Dispatch Assign 상단 1줄 검색 알약 + Spotlight-Lite 매칭 드랍다운 (`Ctrl+↑`/`Ctrl+F` 포커스, `↑↓` 탐색, `Enter`/`Ctrl+↓`/`Esc` 선택 및 우측 터미널 포커스 복귀) | `ZenWorkerSearchBar` |
| `src/components/zen/ZenTactileControl.tsx` | Zen 모드 Inbox 우측 물리 컨트롤(영문 툴팁): 아케이드 빨간 볼 레버(`holo_stamp`) 및 `<ZenDeskStampControl />`(`desk_stamp`) 위임 | `ZenTactileControl` |
| `src/components/zen/ZenDeskStampControl.tsx` | Zen 모드 고완성도 물리 결재 도장 컨트롤(호두나무 돔·황동 칼라·인주 패드·원형 SVG 압력 링, 200ms 홀드/1클릭 쾅 탄성, 60fps `ref` 직접 DOM, `React.memo`, Zero-Blur) | `ZenDeskStampControl` |
| `src/components/zen/ZenWorkerDeckNav.tsx` | Zen 「Dispatch」 Assign 화면 우측 대기 일꾼 전환 전용 페이저(이전/다음 일꾼 버튼 + `현재/전체` 인원 배지, 도장 레버와 시각적 분리) | `ZenWorkerDeckNav` |
| `src/components/zen/ZenEmptyBriefing.tsx` | Zen 모드 All Clear 휴식 브리핑 GUI (Default Backdrop 컴팩트 1줄 헤더·인라인 `Working`/`PR req`/`PR waiting`/`Cleared · Recap` 칩(Standby 제거)·구획화된 Outgoing/Working 브리핑·통합 하단 액션 도크 + Scenic Backdrop은 `ZenScenicEmptyHud` 유지) | `ZenEmptyBriefing` |
| `src/components/zen/ZenRunningMissionCard.tsx` | Zen Inbox `Time to chill` 진행 중 미션 카드 (`React.memo`, `missionOverride` 재사용, `getWorkerPersona` 메모이제이션, GPU `transform: scaleX()` 프로그레스 바, 기본형 + 시닉 Zero-Blur 반투명 `compact` 모드, Auto-Review `#PR` + `by @author_id` + 모델 등급 표시, My PR 리뷰어 미니 칩, 클릭 시 터미널 Peek, Worktree 편집) | `ZenRunningMissionCard` |
| `src/components/zen/ZenRecapModal.tsx` | Zen Daily Work Recap 모달 (영문 UI, Zero-Blur, 오픈 시 단독 마운트, Today/Yesterday/최근 5일 날짜 탭, 요약 메트릭 + MVP 몬스터, 프로젝트별 작업 내역, Standup/Compact Markdown 1클릭 복사) | `ZenRecapModal` |
