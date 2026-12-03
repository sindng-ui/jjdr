# Frontend Zen Mode Map

> [← 전체 지도 (`APP_MAP.md`)](../../APP_MAP.md) · 관련 맵: [Frontend Team Reviews](frontend_team.md) (Zen `Reviews` 탭 포함) · [Frontend Views](frontend_views.md) · [Frontend Core](frontend_core.md)

Zen(놈팽이) 모드(`Ctrl+3`) Inbox 결재, Dispatch 일꾼 소환/배치, 몬스터 페르소나, All Clear 2D 픽셀/사진 배경 & Chill 사운드스케이프, Daily Work Recap 엔진과 컴포넌트를 정의합니다.

---

## 1. Zen Hooks (`src/hooks/useZen*.ts`)

| 파일 | 역할 | 주요 인터페이스 / Export |
| :--- | :--- | :--- |
| `src/hooks/useZenDispatchShortcuts.ts` | Zen Dispatch 전용 키보드(`1~9`, `1`/`2`/`Enter` 고용 확정, `hasBlockingModalOpen` 전체 모달 가드) 및 전역 논스(`zenSkipNonce`/`zenPrevNonce`/`zenApproveNonce`) 바인딩 훅 | `useZenDispatchShortcuts` |
| `src/hooks/useZenDispatchMonitor.ts` | Zen Dispatch 출동 감지 전용 훅 (실제 사용자 프롬프트 입력·전송 게이트 `lastTerminalSubmit` + Folder Trust/권한 프롬프트 감지 + 승인 후 3초 쿨다운 + `working` 650ms 지속 확인으로 고용/입력 중 타 카드 결재 난입 및 오닫힘 원천 차단) | `useZenDispatchMonitor` |
| `src/hooks/useZenChillBackdrop.ts` | Zen All Clear 배경 설정·`Pure View` 토글·커스텀 사진 갱신 버전(`photoVersion`) 상태 관리 전용 훅 | `useZenChillBackdrop` |

---

## 2. Zen Engines, Audio, Pixel Art & Styles

> `src/utils/zenReviews.ts`는 [Frontend Team Map](frontend_team.md) 참조.

| 파일 | 역할 | 주요 인터페이스 / Export |
| :--- | :--- | :--- |
| `src/utils/zenQueue.ts` | Zen(놈팽이) 모드 Z-축 최상단 1장 선정(`selectZenTopCard`), Sticky Lock 판정, 수동 스킵 순환(`computeNextSkippedOrder`), 진행 중 카드 경과 시간 기반 점진 프로그레스·4단계 색상 계산(`computeRunningProgressVisual`), 스타일(`holo_stamp`/`gacha_dial`) 및 날짜별 클리어 카운터(`localStorage`) | `selectZenTopCard`, `computeNextSkippedOrder`, `computeRunningProgressVisual`, `RunningProgressVisual`, `readStoredZenStyle`, `writeStoredZenStyle`, `readTodayClearedCount`, `incrementTodayClearedCount`, `ZenCardStyle` |
| `src/utils/zenDispatch.ts` | Zen 「Dispatch (Worker Dispatch)」 순수 엔진: 프로젝트별 대기 요약(`buildDispatchProjectSummaries`), AI Idle(MRU/최근결재순) 우선 + 빈 Worktree 후순위 덱 생성(`buildProjectDispatchDeck`), 신규 고용 즉시 카드 합성(`buildFallbackHiredWorker`), Folder Trust/셋업 프롬프트 판별(`isTrustOrSetupPrompt`), 준비도 분류(`fresh`/`continuing`/`dormant`), 원형 인덱스 순환(`stepDispatchIndex`) | `buildDispatchProjectSummaries`, `buildProjectDispatchDeck`, `buildFallbackHiredWorker`, `isTrustOrSetupPrompt`, `classifyWorkerReadiness`, `stepDispatchIndex`, `ZenDispatchWorker`, `ZenDispatchProjectSummary`, `WorkerReadiness` |
| `src/utils/zenDispatchSearch.ts` | Zen Dispatch Assign 모드 일꾼 검색·점수화 순수 엔진 (PR#, 카드명, 브랜치, 프로젝트명, 몬스터명, 메모, 한글/영문 작업 유형 멀티 토큰 매칭) | `filterDispatchWorkers`, `DispatchSearchMatch` |
| `src/utils/workerPersona.ts` | Worktree별 결정론적(FNV-1a) 몬스터 캐릭터 페르소나 생성기 (유계 `Map` 300건 메모이제이션, 48종 이름·12종 직함·6종 체형·5종 눈·4종 입·8종 팔레트) — Dispatch/Inbox 간 동일 일꾼 즉시 식별 | `getWorkerPersona`, `hashPersonaSeed`, `WorkerPersona`, `MonsterBodyType`, `MonsterEyeType`, `MonsterMouthType` |
| `src/utils/zenSound.ts` | Zero-asset Lazy 공유 Web Audio `AudioContext`(2.5초 유휴 자동 `suspend` + Soundscape 참조 카운트 `acquireZenAudioContext`/`releaseZenAudioContext`/`suspendSharedZenAudioContext`) 및 촉감 신스 SFX(`playZenStampSfx`/`playZenLeverSfx`/`playZenDeploySfx`/`playZenAllClearSfx`), ON/OFF 영속화(`localStorage`), 연속 클리어 콤보 포맷터(`formatZenComboLabel`) | `getSharedZenAudioContext`, `acquireZenAudioContext`, `releaseZenAudioContext`, `suspendSharedZenAudioContext`, `readStoredZenSfxEnabled`, `writeStoredZenSfxEnabled`, `playZenStampSfx`, `playZenLeverSfx`, `playZenDeploySfx`, `playZenAllClearSfx`, `formatZenComboLabel` |
| `src/utils/zenChillAudio.ts` | 초경량 스트리밍 실제 현장녹음(`public/sounds/` CC0/CC-BY 5종, `<audio preload="none">`, 무음 구간 디코더 자동 일시정지) + 알프스 겨울 오르골·첼레스타(0KB, 일시정지 시 타이머/컨텍스트 `suspend`, `remainingPartials` 안전 노드 해제) 사운드스케이프 엔진 (+ `zenChillAudio.test.ts`) | `CHILL_AUDIO_ASSETS`, `WINTER_CELESTA_MELODY`, `ChillSoundscapeEngine`, `ChillAudioFrameParams`, `computeSeagullVisitEnvelope`, `computeCoastalTrainMotion`, `computeGlacierExpressMotion` |
| `src/utils/zenRecap.ts` | Zen Daily Work Recap 7일 롤링 저장소(`localStorage`), 결재/출동 이벤트 누적(`recordZenRecapEvent`), 라이브 Diff/병합 상태 병합(`enrichRecapEntries`), 일일 MVP 선정(`pickDailyMvp`), Standup/Compact Markdown 생성(`buildDailyRecapMarkdown`) | `recordZenRecapEvent`, `readAllDailyRecaps`, `enrichRecapEntries`, `pickDailyMvp`, `buildDailyRecapMarkdown`, `getRecapDateKey`, `getYesterdayDateKey`, `DailyWorkerRecapEntry`, `DailyRecapLog`, `RecapMarkdownFormat` |
| `src/utils/zenChillBackdrop.ts` | Zen Inbox All Clear / Time to Chill 배경 프리셋 6종(`none` 기본 중앙 카드 + 4종 2D 도트: `resort_beach`/`coastal_train`/`alpine_chalet`/`glacier_express` + `custom_photo` 유저 사진), 시간대(`auto`/`day`/`golden`/`sunset`/`night`) 자동 해석, Chill Sound ON/OFF·볼륨(`0..100%`)·사진 앰비언트(`ocean`/`hearth`/`alpine`), 사진 구도(`top`/`center`/`bottom`)·비네팅 및 `localStorage` 영속화 (+ `zenChillBackdrop.test.ts`) | `ChillBackdropScene`, `ChillBackdropMood`, `ResolvedChillMood`, `ChillPhotoPosition`, `ChillPhotoAmbient`, `ChillBackdropConfig`, `CHILL_BACKDROP_PRESETS`, `CHILL_MOOD_OPTIONS`, `CHILL_PHOTO_POSITIONS`, `CHILL_PHOTO_AMBIENT_OPTIONS`, `DEFAULT_CHILL_BACKDROP`, `isSnowBackdropScene`, `getPhotoObjectPosition`, `resolveEffectiveChillMood`, `clampChillScrim`, `clampChillSoundVolume`, `normalizeChillBackdropConfig`, `readStoredChillBackdrop`, `writeStoredChillBackdrop` |
| `src/utils/zenPhotoStore.ts` | 유저 업로드 배경 사진 비동기 IndexedDB(`jjdr-zen-assets`) 저장소 & 클라이언트 1920×1080 HD WebP/JPEG 자동 최적화 엔진 (+ `zenPhotoStore.test.ts`) | `StoredChillPhoto`, `StoredChillPhotoMeta`, `computePhotoFitDimensions`, `validatePhotoFile`, `optimizeChillPhotoFile`, `saveChillPhoto`, `loadChillPhoto`, `clearChillPhoto` |
| `src/utils/zenPixelCommon.ts` | 2D 픽셀아트 공용 프리미티브: 여름/겨울 4시간대 팔레트, 비대칭 자연 산맥 능선·빙하 눈골짜기 셰이딩(`drawNaturalMassif`), 계곡 안개, 오로라 커튼, 구름/바다/소나무/전구/여름·겨울 픽셀 몬스터/눈 내림 | `PIXEL_W`, `PIXEL_H`, `SUMMER_PALETTES`, `WINTER_PALETTES`, `px`, `noise1`, `sampleRidgeProfile`, `drawSkyBands`, `drawAuroraCurtains`, `drawFluffyCloud`, `drawSeaBase`, `drawNaturalMassif`, `drawValleyMist`, `drawSnowPine`, `drawStringLights`, `drawSummerMonster`, `drawWinterMonster`, `drawSeagull`, `drawSnowfall` |
| `src/utils/zenPixelScenes.ts` | Zen All Clear 전용 4종 2D 픽셀 씬 렌더러 (`resort_beach` 240×135·`coastal_train` 320×180·`alpine_chalet` 320×180·`glacier_express` 320×180 정적 레이어 오프스크린 1회 베이크 + 기본 앰비언트 몬스터 항상 표시 + Working 할당 몬스터 레이어 합성) | `PixelBackdropScene`, `PixelSceneRenderOptions`, `ChillStaticLayerCache`, `ChillStaticCacheHolder`, `getScenePixelDimensions`, `drawChillPixelScene` |
| `src/utils/zenPixelWorkers.ts` | Time to Chill 배경 전용 Working 할당 몬스터(`WorkerPersona`) 픽셀 아트 렌더러(체형/눈/팔레트 + 타이핑 모션·미니 노트북) 및 4개 씬 비충돌 전경 슬롯 테이블 | `WorkingBackdropMonster`, `drawWorkingPersonaPixel`, `drawSceneWorkingMonsters` |
| `src/styles/zenMode.css` | Zen(놈팽이) 모드 60fps GPU 전용(`transform`/`opacity`, `:hover` 한정 `will-change`, `prefers-reduced-motion` 준수) Zero-Blur 애니메이션(3D 홀로그램 광택, 도장 쾅, 상승/가챠 드롭, 궤도 회전) | `.zen-holo-card`, `.zen-stamp-mark`, `.zen-anim-rise`, `.zen-anim-drop` |

---

## 3. Zen Components (`src/components/zen/`)

> Zen `Reviews` 탭 컴포넌트(`ZenReviewsView`, `ZenOutgoingReviewsColumn`, `ZenIncomingReviewsColumn`, `ZenIncomingReviewCard`)는 [Frontend Team Map](frontend_team.md) 참조.

| 파일 | 역할 | 주요 인터페이스 / Export |
| :--- | :--- | :--- |
| `src/components/zen/WorkerMonsterAvatar.tsx` | Zero-Blur 순수 SVG 몬스터 아바타 컴포넌트 (`ready`/`working`/`sleeping`/`alert`/`mystery` 표정·수면 `Zzz`·경고 `!` 지원) | `WorkerMonsterAvatar`, `MonsterMood` |
| `src/components/zen/ZenChillBackdropCanvas.tsx` | `React.lazy` Zero-Blur 배경 레이어 (4종 2D 픽셀 12fps `setTimeout→rAF` 스케줄링·백그라운드 `visibilitychange` 0-wakeup 완전 정지 OR IndexedDB 저장 유저 커스텀 사진 `ObjectURL` 렌더링 + 상/하단 스마트 스크림 + 비네팅 + 리스너/파라미터 분리형 `ChillSoundscapeEngine` 라이프사이클) | `ZenChillBackdropCanvas` |
| `src/components/zen/ZenChillBackdropPicker.tsx` | Zen All Clear 상단바 `Backdrop` 원클릭 꾸미기 팝오버 (6종 씬 선택, 커스텀 사진 클릭·드래그&드롭 업로드/교체/삭제·미리보기·`Top`/`Center`/`Bottom` 구도·비네팅, 픽셀 씬 전용 시간대 `Auto`/4종·스크림·Chill Sound ON/OFF·볼륨 슬라이더·몬스터/눈/모션 및 `Pure View` 토글) | `ZenChillBackdropPicker` |
| `src/components/zen/ZenScenicEmptyHud.tsx` | 4종 배경 활성 시 자동 전환되는 Zero-Blur 오픈 시닉 플로팅 HUD (상단 인사말 + 중앙 오픈 수평선 + 하단 3열 초슬림 컴팩트 Active Missions/Quick Dispatch 도크, 1~3개 1줄·4~6개 2줄 스크롤 없음, Time to Chill & All Clear 상태 모두 유지) | `ZenScenicEmptyHud` |
| `src/components/zen/ZenModeTopBar.tsx` | `ZenModeView` 분리 상단 바: `[Inbox \| Dispatch \| Reviews]` 3탭(팀 모드 ON 시 `Reviews` 배지 포함), 스타일 스위처, All Clear 배경 피커, SFX, Today Cleared (`React.memo`) | `ZenModeTopBar` |
| `src/components/zen/ZenModeView.tsx` | Zen 모드 (`Ctrl+3`) 메인 스테이지: `ZenModeTopBar` (`[Inbox \| Dispatch \| Reviews]`), `Reviews` 열람 중 새 승인/완료 태스크 도착 시 Edge-Triggered 자동 `Inbox` 복귀, All Clear 배경 꾸미기, Sticky Lock, `Time to chill` 진행 중 작업 우측 pane 스위칭, 연속 클리어 콤보, 자동 리뷰 결재 시 `ackAutoReviewJob` 연동 | `ZenModeView` |
| `src/components/zen/ZenHeroCard.tsx` | Zen Inbox 단일 히어로 카드 (영문 UI, 동일 몬스터 아바타·이름 연계, 3D 홀로그램 `rAF` 틸트, 결재 도장 쾅 오버레이, `AUTO-REVIEW` 배지 & 원클릭 `[Review MD]` 내장 `MarkdownViewerModal` 오픈 버튼, `authoredReviewsByPr`/`authoredReviewsByBranch` 버킷 구독 기반 작성자 PR `[Request Review]` 수동 버튼 및 하단 `jjdr` 요청 리뷰어 전용 `<AuthorReviewStatusBar />`, `MERGED` 전용 원클릭 `Dismiss` 버튼, Diff/원클릭 CTA, 프리셋 제거) | `ZenHeroCard` |
| `src/components/zen/ZenDispatchView.tsx` | Zen 「Dispatch」 3-Step 오케스트레이터 (영문 UI, 신규 고용 시 단독 영입 카드 중앙 표시·우측 터미널 숨김 → `Hire & Assign` 클릭 시 `HIRED!` 도장 후 우측 터미널 등장 & 포커스, 실시간 `terminals` + `matrixLanes` 2중 출동 감지로 `DISPATCHED!` 도장 후 결재함 자동 복귀, Hiring 대기 스테이지) | `ZenDispatchView` |
| `src/components/zen/ZenDispatchPicker.tsx` | Zen 「Dispatch」 Step 1(프로젝트 선택) · Step 2(Hire Worker vs Assign Worker, `AI` 표기) · `ZenHiringStage`(소환 포털/실루엣 몬스터 대기 연출) · 대기 일꾼 없음 안내 UI (`React.memo`, Zero-Blur) | `ZenProjectPicker`, `ZenActionPicker`, `ZenHiringStage`, `ZenNoWorkersNotice` |
| `src/components/zen/ZenWorkerCard.tsx` | Zen Dispatch 일꾼 캐릭터 시트 카드 (영문 UI, `NEW RECRUIT`/`HIRED WORKER`/`ASSIGN WORKER` 배너, Solo 고용 모드(`Hire & Assign` CTA·Prev/Next 및 도트 숨김), 몬스터 아바타·이름·직함, 준비도/MERGED/미션 배지, 인라인 별칭 편집, 수정 파일 칩, Diff, Dismiss, 마지막 요약, 프리셋 제거) | `ZenWorkerCard` |
| `src/components/zen/ZenWorkerSearchBar.tsx` | Zen Dispatch Assign 상단 1줄 검색 알약 + Spotlight-Lite 매칭 드랍다운 (`Ctrl+↑`/`Ctrl+F` 포커스, `↑↓` 탐색, `Enter`/`Ctrl+↓`/`Esc` 선택 및 우측 터미널 포커스 복귀) | `ZenWorkerSearchBar` |
| `src/components/zen/ZenTactileControl.tsx` | Zen 모드 우측 물리 컨트롤(Inbox/Dispatch 공용, 영문 툴팁): 아케이드 빨간 볼 레버 및 가챠 로터리 다이얼, 커스텀 라벨/툴팁 지원 | `ZenTactileControl` |
| `src/components/zen/ZenEmptyBriefing.tsx` | Zen 모드 All Clear 휴식 브리핑 GUI (영문 UI, 기본 `scene === "none"` 시 기존 중앙 카드형 + `ZenRunningMissionCard` 그리드·15초 경량 타이머·680ms 한정 GPU 폭죽, 4종 픽셀 배경 선택 시 `ZenScenicEmptyHud` 오픈 시닉 플로팅 자동 전환) | `ZenEmptyBriefing` |
| `src/components/zen/ZenRunningMissionCard.tsx` | Zen Inbox `Time to chill` 진행 중 미션 카드 (`React.memo`, 기본형 + 시닉 HUD 전용 초슬림 `compact` 모드(~54px), 몬스터 아바타·경과 프로그레스·`AUTO-REVIEW`/`RE-REVIEW #N`·PR# 배지 표시, 클릭 시 우측 터미널 Peek, 연필 아이콘 원클릭 Worktree 편집 모달 호출) | `ZenRunningMissionCard` |
| `src/components/zen/ZenRecapModal.tsx` | Zen Daily Work Recap 모달 (영문 UI, Zero-Blur, 오픈 시 단독 마운트, Today/Yesterday/최근 5일 날짜 탭, 요약 메트릭 + MVP 몬스터, 프로젝트별 작업 내역, Standup/Compact Markdown 1클릭 복사) | `ZenRecapModal` |
