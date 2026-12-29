# Frontend Zen Mode Map

> [← 전체 지도 (`APP_MAP.md`)](../../APP_MAP.md) · 관련 맵: [Frontend Team Reviews](frontend_team.md) (Zen `Reviews` 탭 포함) · [Frontend Views](frontend_views.md) · [Frontend Core](frontend_core.md)

Zen(놈팽이) 모드(`Ctrl+3`) Inbox 결재, Dispatch 일꾼 배치, Persistent Flows 통합, All Clear 픽셀/사진 배경 & Chill 사운드, Daily Work Recap 모듈을 정의합니다.

---

## 1. Zen Hooks (`src/hooks/useZen*.ts`)

| 파일 | 역할 | 주요 인터페이스 / Export |
| :--- | :--- | :--- |
| `src/hooks/useZenDispatchShortcuts.ts` | Zen Dispatch 1-Screen 키보드(Solo `Enter`, 포멀 `ArrowUp`/`ArrowDown`·`Enter`, 노클릭 `0-9`/`#` PR 다이얼러, IME 가드) 및 전역 논스 바인딩 훅 | `useZenDispatchShortcuts` |
| `src/hooks/useZenDispatchDrawerSync.ts` | Zen Dispatch 우측 드로어 부착·해제·`drawerOpen` 영속 동기화, Flow 선택 시 `openFlowWorkspace`(`Alt+W`) 직행 및 노드 순환 훅 | `useZenDispatchDrawerSync` |
| `src/hooks/useZenDispatchActions.ts` | Zen Dispatch 워크트리/노드/Solo 액션 콜백(`AI 깨우기` 인플라이트 락, `⚡` 리뷰 반영 `getState()` 조회, 편집/Diff/정리) | `useZenDispatchActions` |
| `src/hooks/useZenDispatchCelebration.ts` | Zen Dispatch `HIRED!`/`DISPATCHED!` 스탬프 연출, 플로트 알림, Recap 기록, `rapidFire` 연속배정 핸드오프 훅 | `useZenDispatchCelebration` |
| `src/hooks/useCosmosStageMotion.ts` | Zen Dispatch 우주 60fps 부유·개화·3차 베지어 신호 점 rAF·SVG 빛 궤적 및 `ResizeObserver` `compactStage` 감지 훅 (BG/AFK/저전력 0-CPU 정지) | `useCosmosStageMotion`, `CosmosSignalSpec`, `CosmosSvgArcOptions` |
| `src/hooks/useZenDispatchMonitor.ts` | Zen Dispatch 출동 감지 전용 훅(`watchedAddrs` `useShallow` 원자 구독, `suppressMonitoring`, Folder Trust/권한 감지 + `working` 650ms 확인) | `useZenDispatchMonitor` |
| `src/hooks/useZenInboxShortcuts.ts` | `ZenModeView` 분리 Inbox 단축키(`Ctrl+N`/`Ctrl+Arrow`/`Ctrl+Enter`)·Running Peek 순환(Flow는 무조건 `Alt+W` 오픈)·자동 복귀 훅 | `useZenInboxShortcuts` |
| `src/hooks/useZenChillBackdrop.ts` | Zen All Clear 배경 설정·`Pure View` 토글·커스텀 사진 갱신 버전(`photoVersion`) 관리 훅 | `useZenChillBackdrop` |
| `src/hooks/useZenChillFlows.ts` | Zen Time to Chill O(1) Flow 통합 훅(0건 시 0-cost 상수 반환, `WeakMap`+`computedStructureToken`+`is_detached` 캐시, `computed.allSessions` 직접 Flow `running` 수집으로 다중 세션/필터 누락 방지, Flow·비-Flow Reviews/Working 무중복 분리) | `useZenChillFlows`, `UseZenChillFlowsInput`, `UseZenChillFlowsResult` |

---

## 2. Zen Engines, Audio, Pixel Art & Styles

> `src/utils/zenReviews.ts`는 [Frontend Team Map](frontend_team.md) 참조.

| 파일 | 역할 | 주요 인터페이스 / Export |
| :--- | :--- | :--- |
| `src/utils/zenQueue.ts` | Zen Z-축 최상단 선정(`selectZenTopCard`), Sticky Lock, 스킵 순환, 50분 점진 프로그레스(`16%→92%`)·비례 4단계 색상(`<8m`/`8~20m`/`20~36m`/`36m+`), 스타일·클리어 카운터(`localStorage`) | `selectZenTopCard`, `computeNextSkippedOrder`, `computeRunningProgressVisual`, `RunningProgressVisual`, `readStoredZenStyle`, `writeStoredZenStyle`, `readTodayClearedCount`, `incrementTodayClearedCount`, `ZenCardStyle` |
| `src/utils/zenBucketSelectors.ts` | `computedStructureToken` 기반 `WeakMap` Zen 버킷(`needs_you`/`ready`/`running`) 안정 셀렉터 + 단건 원시 `liveDigest`/`liveDigestStage` 셀렉터(`byBucket`→`allSessions` 폴백 지원 + `zenBucketSelectors.test.ts`) | `ZenStructuralBucketKey`, `selectStructuralBucket`, `selectSessionByAddressInBucket`, `selectSessionLiveDigest`, `selectSessionLiveDigestStage`, `selectSessionLiveDigestFromState`, `selectSessionLiveDigestStageFromState` |
| `src/utils/zenHeroBriefing.ts` | Zen Inbox Z1 Pebble Slip 상태/톤·타이틀·브리핑 추출기(`liveDigest !== undefined` 우선, `resolvedPr` Radar 동일 해석, + `zenHeroBriefing.test.ts`) | `buildZenHeroBriefing`, `ZenHeroTone`, `ZenHeroBriefingInput`, `ZenHeroBriefing` |
| `src/utils/zenDispatch.ts` | Zen Dispatch 순수 엔진: 프로젝트별 대기 요약, AI Idle 우선 덱 생성, 신규 고용 폴백 카드, Trust 프롬프트 판별, 준비도 분류, 순환 | `buildDispatchProjectSummaries`, `buildProjectDispatchDeck`, `buildFallbackHiredWorker`, `isTrustOrSetupPrompt`, `classifyWorkerReadiness`, `stepDispatchIndex`, `ZenDispatchWorker`, `ZenDispatchProjectSummary`, `WorkerReadiness` |
| `src/utils/zenDispatchSearch.ts` | Zen Dispatch Assign 일꾼 멀티 토큰 검색·점수화 엔진(PR#, 카드명, 브랜치, 프로젝트명, 몬스터명, 메모) | `filterDispatchWorkers`, `DispatchSearchMatch` |
| `src/utils/zenDispatchCosmos.ts` | Zen Dispatch 우주 스위치보드 PR/리뷰 통합 해석, 3중 궤도 분류, 필터·점수화·크로스 프로젝트 워프 매칭 (+ `zenDispatchCosmos.test.ts`) | `enrichDispatchWorkersWithPr`, `classifyCosmosOrbitRing`, `passesCosmosFilter`, `extractPrDigits`, `scoreCosmosQueryMatch`, `findCrossProjectWarpMatch`, `CosmosOrbitRing`, `CosmosReviewStatus`, `CosmosWorkerState`, `CosmosFilterMode`, `CosmosWorkerNode`, `CosmosProjectCluster`, `EnrichCosmosOptions`, `CrossProjectWarpMatch` |
| `src/utils/zenDispatchCosmosLayout.ts` | 우주 스위치보드 시드(`mulberry32`) + 55회 타원 충돌 해소(14개 상한), 외부 프로젝트 아크 페이지네이션, `localStorage`(`viewMode`/`listScope`/`drawerOpen`) 영속화 | `COSMOS_ACTIVE_CENTER`, `MAX_VISIBLE_COSMOS_NODES`, `COLLAPSED_PROJECTS_PER_PAGE`, `ZEN_DISPATCH_COSMOS_PREFS_KEY`, `mulberry32`, `hashCosmosKey`, `computeCosmosLayout`, `getCollapsedProjectClusters`, `computeCollapsedArcSlots`, `paginateCollapsedProjects`, `pickInitialCosmosProjectId`, `getLastZenDispatchCardKey`, `setLastZenDispatchCardKey`, `readStoredDispatchCosmosPrefs`, `writeStoredDispatchCosmosPrefs`, `readStoredDispatchViewMode`, `writeStoredDispatchViewMode`, `CosmosLayoutNode`, `CosmosLayoutResult`, `ZenDispatchCosmosPrefs`, `ZenDispatchViewMode`, `ZenDispatchListScope` |
| `src/utils/zenDispatchFormal.ts` | 포멀 스위치보드 리스트(`list`) 순수 엔진: 3-Tier 폭 판별, 반응형 프로젝트 컬럼 폭, 3섹션 그룹핑·정렬, 서브타이틀/힌트, 연속배정 (+ `zenDispatchFormal.test.ts`) | `FORMAL_COMPACT_MAX_PX`, `FORMAL_WIDE_MIN_PX`, `resolveFormalWidthTier`, `computeFormalProjectColWidthPx`, `buildFormalDispatchList`, `pickNextFormalRapidFireCandidate`, `formatFormalRowSubtitle`, `formatFormalSectionHint`, `FormalWidthTier`, `FormalSectionKey`, `FormalDispatchSection`, `FormalDispatchBuildParams`, `FormalDispatchBuildResult` |
| `src/utils/workerPersona.ts` | Worktree별 결정론적(FNV-1a) 몬스터 페르소나 생성기 및 활성 Working 비충돌 분산 할당기(최대 48종) | `getWorkerPersona`, `assignDistinctWorkerPersonas`, `hashPersonaSeed`, `WorkerPersona`, `MonsterBodyType`, `MonsterEyeType`, `MonsterMouthType` |
| `src/utils/zenSound.ts` | Lazy 공유 Web Audio `AudioContext`(2.5초 유휴 자동 `suspend`) 및 촉감 신스 SFX, ON/OFF 영속화, 연속 클리어 콤보 포맷터 | `getSharedZenAudioContext`, `acquireZenAudioContext`, `releaseZenAudioContext`, `suspendSharedZenAudioContext`, `readStoredZenSfxEnabled`, `writeStoredZenSfxEnabled`, `playZenStampSfx`, `playZenTicketStampSfx`, `playZenLeverSfx`, `playZenDeploySfx`, `playZenAllClearSfx`, `playZenWarpSfx`, `formatZenComboLabel` |
| `src/utils/zenChillAudio.ts` | 스트리밍 현장녹음(`public/sounds/` 6종, `<audio preload="none">`) + 겨울 오르골·첼레스타 사운드스케이프 엔진 (+ `zenChillAudio.test.ts`) | `CHILL_AUDIO_ASSETS`, `WINTER_CELESTA_MELODY`, `ChillSoundscapeEngine`, `ChillAudioFrameParams`, `computeSeagullVisitEnvelope`, `computeCoastalTrainMotion`, `computeGlacierExpressMotion` |
| `src/utils/zenRecap.ts` | Zen Daily Work Recap 7일 롤링 저장소(`localStorage`), 이벤트 누적, 라이브 Diff 병합, MVP 선정, Standup Markdown 생성 | `recordZenRecapEvent`, `readAllDailyRecaps`, `enrichRecapEntries`, `pickDailyMvp`, `buildDailyRecapMarkdown`, `getRecapDateKey`, `getYesterdayDateKey`, `DailyWorkerRecapEntry`, `DailyRecapLog`, `RecapMarkdownFormat` |
| `src/utils/zenChillBackdrop.ts` | Time to Chill 배경 6종(`none` + 4종 2D 픽셀 + `custom_photo`), 시간대·사운드 볼륨·사진 구도·비네팅 `localStorage` 영속화 (+ `zenChillBackdrop.test.ts`) | `ChillBackdropScene`, `ChillBackdropMood`, `ResolvedChillMood`, `ChillPhotoPosition`, `ChillPhotoAmbient`, `ChillBackdropConfig`, `CHILL_BACKDROP_PRESETS`, `CHILL_MOOD_OPTIONS`, `CHILL_PHOTO_POSITIONS`, `CHILL_PHOTO_AMBIENT_OPTIONS`, `DEFAULT_CHILL_BACKDROP`, `isSnowBackdropScene`, `getPhotoObjectPosition`, `resolveEffectiveChillMood`, `clampChillScrim`, `clampChillSoundVolume`, `normalizeChillBackdropConfig`, `readStoredChillBackdrop`, `writeStoredChillBackdrop` |
| `src/utils/zenChillOverview.ts` | Time to Chill v2 분류·레이아웃 엔진: 3분류(`my_pr`/`auto_review`/`other`), 12-col 가변 폭, Outgoing 요약·워커 매칭, 헤더 하이라이트(Flow 지원)·밀도 (+ `zenChillOverview.test.ts`, `zenChillWorkingPr.test.ts`) | `ChillWorkingCategory`, `ChillHudDensity`, `ClassifiedWorkingItem`, `ChillWorkingBuckets`, `ChillColumnAllocation`, `ChillOutgoingReviewerChip`, `ChillOutgoingSummaryItem`, `ChillOutgoingSummary`, `ChillQuietSubtitle`, `ChillQuietSubtitleTone`, `BuildChillQuietSubtitleInput`, `classifyChillWorkingSessions`, `computeChillColumnLayout`, `buildChillOutgoingSummary`, `buildChillHeaderHighlights`, `buildChillQuietSubtitle`, `readStoredChillHudDensity`, `writeStoredChillHudDensity` |
| `src/utils/zenChillOutgoing.ts` | Outgoing 리뷰 2단계 Whisper 분리(`확인 · 액션`/`리뷰 받는 중`), 행 판정, Quiet Lounge 서브타이틀(Flow 지원), 3-신호+무채색 칩 스타일 (+ `zenChillOutgoing.test.ts`) | `ChillOutgoingStage`, `ChillOutgoingRowKind`, `ChillOutgoingStageGroup`, `ChillOutgoingStageSplit`, `ChillOutgoingStageCounts`, `ChillReviewerBadgeStyle`, `ChillQuietSubtitleTone`, `ChillQuietSubtitle`, `BuildChillQuietSubtitleInput`, `resolveChillOutgoingRowKind`, `splitChillOutgoingStages`, `summarizeChillOutgoingStageCounts`, `getChillReviewerChipStyle`, `getChillStripOuterBorder`, `buildChillQuietSubtitle` |
| `src/utils/zenChillFlows.ts` | Time to Chill Persistent Flow 통합·정렬·무중복 필터링 순수 엔진(`worktreeName`+`goalPreview` 분리, `cleanup_ready` 우선, `teamEnabled` 가드, 실행 중 도트/칩 마스킹·`workingFallbackText`·`hasReviewFeedback` 연계, `omitPrPrefix`, 1~4레인 12-col Scenic 덱 배치 + `zenChillFlows.test.ts`) | `ChillFlowUrgencyGroup`, `ChillFlowActionKind`, `FlowPipelineDotItem`, `ChillFlowItem`, `ZenChillFlowsSummary`, `EMPTY_ZEN_CHILL_FLOWS_SUMMARY`, `ScenicDeckCategory`, `SCENIC_DECK_CATEGORY_ORDER`, `ScenicDeckAllocation`, `BuildZenChillFlowsInput`, `buildZenChillFlowsModel`, `filterNonFlowOutgoingSummary`, `filterNonFlowWorkingBuckets`, `computeScenicDeckLayout` |
| `src/utils/zenPhotoStore.ts` | 유저 배경 사진 IndexedDB(`jjdr-zen-assets`) 저장소 & 1920×1080 WebP/JPEG 최적화 엔진 (+ `zenPhotoStore.test.ts`) | `StoredChillPhoto`, `StoredChillPhotoMeta`, `computePhotoFitDimensions`, `validatePhotoFile`, `optimizeChillPhotoFile`, `saveChillPhoto`, `loadChillPhoto`, `clearChillPhoto` |
| `src/utils/zenPixelCommon.ts` | 2D 픽셀아트 공용 프리미티브(4시간대 팔레트, 산맥·빙하, 안개, 오로라, 구름/바다/소나무/전구/몬스터/눈) | `PIXEL_W`, `PIXEL_H`, `SUMMER_PALETTES`, `WINTER_PALETTES`, `px`, `noise1`, `sampleRidgeProfile`, `drawSkyBands`, `drawAuroraCurtains`, `drawFluffyCloud`, `drawSeaBase`, `drawNaturalMassif`, `drawValleyMist`, `drawSnowPine`, `drawStringLights`, `drawSummerMonster`, `drawWinterMonster`, `drawSeagull`, `drawSnowfall` |
| `src/utils/zenPixelScenes.ts` | 2D 픽셀 씬 라우터 & 3종 렌더러(`coastal_train`·`alpine_chalet`·`glacier_express`, `resort_beach`/`rainy_cafe` 위임 + 이스터에그) | `PixelBackdropScene`, `PixelSceneRenderOptions`, `ChillStaticLayerCache`, `ChillStaticCacheHolder`, `getScenePixelDimensions`, `drawChillPixelScene` |
| `src/utils/zenPixelNewScenes.ts` | 2D 픽셀 씬(`rainy_cafe`: 비 오는 심야 카페 창가, 정적 레이어 캐싱 320×180) 렌더러 | `drawRainyCafeScene` |
| `src/utils/zenPixelEasterEggs.ts` | 2D 픽셀 씬 클릭 이스터에그 링버퍼(최대 8개, 추가 타이머 0) | `MAX_PIXEL_EASTER_EGGS`, `PixelEasterEgg`, `PixelEasterEggKind`, `spawnPixelEasterEgg`, `pruneAndDrawPixelEasterEggs` |
| `src/utils/zenPixelResortCoast.ts` | `resort_beach` 2-레이어(`foreCanvas`) 240×135 렌더러 및 2-패스 야자수·덤불 | `drawResortBeachScene` |
| `src/utils/zenPixelWorkers.ts` | Time to Chill 배경 Working 몬스터 픽셀 렌더러 및 4씬 전경 슬롯 테이블 | `WorkingBackdropMonster`, `drawWorkingPersonaPixel`, `drawSceneWorkingMonsters` |
| `src/styles/zenMode.css` | Zen 60fps GPU 전용 Zero-Blur 애니메이션(Pebble Slip 인장·절취선, Dispatch 우주·포멀, Quiet Lounge 오빗, `[data-jjdr-idle="true"]` 절전) | `.zen-pebble-notch`, `.zen-pebble-stamp-mark`, `.zen-pebble-shock-ring`, `.zen-pebble-recoil`, `.zen-pebble-stub-tear`, `.zen-pebble-stub-tear-bottom`, `.zen-pebble-exit-up`, `.zen-holo-card`, `.zen-stamp-mark`, `.zen-anim-rise`, `.zen-anim-drop`, `.zen-chill-breath`, `.zen-dispatch-breath`, `.zen-dispatch-formal-row` |

---

## 3. Zen Components (`src/components/zen/`)

> Zen `Reviews` 탭 컴포넌트(`ZenReviewsView`, `ZenOutgoingReviewsColumn`, `ZenIncomingReviewsColumn`, `ZenIncomingReviewCard`)는 [Frontend Team Map](frontend_team.md) 참조.

| 파일 | 역할 | 주요 인터페이스 / Export |
| :--- | :--- | :--- |
| `src/components/zen/WorkerMonsterAvatar.tsx` | Zero-Blur 순수 SVG 몬스터 아바타 (`ready`/`working`/`sleeping`/`alert`/`mystery`) | `WorkerMonsterAvatar`, `MonsterMood` |
| `src/components/shared/ZenSessionLiveDigest.tsx` | Zen 실행 행 전용 초경량 원시 `liveDigest`/`liveDigestStage` 원자 구독 리프(`byBucket`→`allSessions` 폴백으로 보조/필터 Flow 세션도 280ms 실시간 갱신, 부모 리렌더 0회 격리, `React.memo`) | `ZenSessionLiveDigest` |
| `src/components/zen/ZenChillBackdropCanvas.tsx` | `React.lazy` Zero-Blur 배경 레이어(12fps 2D 픽셀·**터미널 드로어 오픈 중 2.5fps/400ms 저속 감속**·BG 절전 정지 OR 커스텀 사진 + `ChillSoundscapeEngine`) | `ZenChillBackdropCanvas` |
| `src/components/zen/ZenChillBackdropPicker.tsx` | Zen All Clear 상단바 `Backdrop` 꾸미기 팝오버(6종 씬, 사진 업로드/구도/비네팅, 시간대/사운드/`Pure View`) | `ZenChillBackdropPicker` |
| `src/components/zen/ZenScenicEmptyHud.tsx` | Scenic 배경 Zero-Blur 오픈 플로팅 HUD: 상단 캡슐(Flow 포함) + 비-Flow `ZenChillOutgoingStrip`, 중앙 오픈 수평선, 하단 `Compact`(Flows+Working 1~4레인 12-col 보드) ↔ `Ambient`(`🧭 Flows` 최우선 요약 칩+작업 중 `.jjdr-run-spinner-xs`+확장 트레이) (`React.memo`) | `ZenScenicEmptyHud` |
| `src/components/zen/ZenOutgoingPrPopover.tsx` | Time to Chill 공용 Outgoing PR 상세/퀵액션 Zero-Blur 팝오버(선택적 `anchorRect` Portal 고정·`onOpenFlow` Flow `Alt+W` 직행·3-신호 리뷰어·`AI 코멘트 반영`/`전원 재요청`/15초 `강제 재요청`, `React.memo`) | `ZenOutgoingPrPopover`, `ZenOutgoingPrPopoverProps`, `PopoverAnchorRect` |
| `src/components/zen/FlowPipelineMiniDots.tsx` | `getEffectiveFlowPipeline` 동적 파이프라인 초슬림 5px 진행 도트 (`React.memo`, Default/Scenic 공용, Zero-Blur) | `FlowPipelineMiniDots` |
| `src/components/zen/ZenChillClassicFlows.tsx` | Default Quiet Lounge 최상단 Persistent `Flows` 컨테이너(헤더 `· [⟳] 작업 중 N`, 2단 Whisper `액션 필요`/`진행 · 대기`, 8건 상한, 비-Flow 리뷰 0건 시 통합 `Reviews ›`, `React.memo`, Zero-Blur) | `ZenChillClassicFlows`, `CHILL_CLASSIC_FLOW_VISIBLE_LIMIT` |
| `src/components/zen/ZenChillClassicFlowRow.tsx` | Default Quiet Lounge 단일 Flow 행(`React.memo`, `overflow-hidden isolate` 라운드 Progress 클리핑, Worktree명 우선+잔여 공간 Goal 일부, 작업 중 좌측 `var(--run-fg)` 바·은은한 틴트·스테이지 배지 `.jjdr-run-spinner-xs`·Line 2 단계별 `workingFallbackText`+`ZenSessionLiveDigest`+`<Terminal />`+`scaleX`, `warn` 중단 톤, 1클릭 `Alt+W` 직행, `@리뷰어` 팝오버, 1분 틱 격리, Zero-Blur) | `ZenChillClassicFlowRow` |
| `src/components/zen/ZenScenicFlowCard.tsx` | Scenic 전용 컴팩트(~46px) 반투명 글래스 Flow 카드(`React.memo`, Worktree명 우선+잔여 공간 Goal 일부, 작업 중 스테이지 배지 `.jjdr-run-spinner-xs`·실시간 `<ZenSessionLiveDigest />` `max-w-[68%]`+단계별 `workingFallbackText`, `warn` 중단 톤, 1클릭 `Alt+W` 직행, 진행바/Portal `@리뷰어` 팝오버, Zero-Blur) | `ZenScenicFlowCard` |
| `src/components/zen/ZenChillOutgoingStrip.tsx` | Scenic 전용 비-Flow Outgoing 자동 리뷰 알약 스트립(`splitChillOutgoingStages`, 스피너 Peek, 3-신호 `@리뷰어`, `ZenOutgoingPrPopover`, `React.memo`) | `ZenChillOutgoingStrip` |
| `src/components/zen/ZenChillClassicReviews.tsx` | Default Quiet Lounge 비-Flow `요청한 리뷰` 헤어라인 리스트(`· 외 Flow N건` 미세 표시, 2단계 Whisper, `+ 요청`·`Reviews →`, `React.memo`, Zero-Blur) | `ZenChillClassicReviews` |
| `src/components/zen/ZenChillClassicReviewRow.tsx` | Default Quiet Lounge 단일 Outgoing PR 행(`React.memo`, 좌측 강조 바, 3-신호+무채색 리뷰어 칩, `PrWorkingSpinnerBadge`, `ZenOutgoingPrPopover`, Zero-Blur) | `ZenChillClassicReviewRow` |
| `src/components/zen/ZenChillClassicWorking.tsx` | Default Quiet Lounge 비-Flow `Working` 리스트 + 카테고리 탭 + `ZenChillClassicWorkingRow`(`React.memo`, `#PR` 팝오버, GPU `scaleX`, 6건 상한) | `ZenChillClassicWorking`, `CHILL_CLASSIC_INITIAL_VISIBLE_LIMIT` |
| `src/components/zen/ZenChillWorkingBoard.tsx` | Scenic 전용 1~4레인(`Flows`/`My PR`/`Auto-Review`/`Other`, `computeScenicDeckLayout`) 12-col 통합 보드 + 필터 + Portal `ZenOutgoingPrPopover` (`React.memo`, Zero-Blur) | `ZenChillWorkingBoard` |
| `src/components/zen/ZenModeTopBar.tsx` | `ZenModeView` 분리 상단 바(`[Inbox \| Dispatch]`, Dispatch `우주 \| 리스트`, Backdrop, SFX, Recap, `React.memo`) | `ZenModeTopBar` |
| `src/components/zen/ZenModeView.tsx` | Zen 모드(`Ctrl+3`) 메인 스테이지: `ZenModeTopBar`, `useZenInboxShortcuts`, **WeakMap 구조 버킷(`selectStructuralBucket`, 280ms 프리뷰 리렌더 0회)**·레인 캐시, Sticky Lock, Z1 절취선 도장, `Ctrl+N` Flow `clearZenAutoOpened` | `ZenModeView`, `computeDispatchLanesSig` |
| `src/components/zen/ZenHeroCard.tsx` | Zen Inbox Z1 Pebble Slip 히어로 카드(`React.memo`, Zero-Blur, `32px` 스쿼클, `#PR` 앵커, **단건 세션 원자 구독 `selectSessionByAddressInBucket`** + `buildZenHeroBriefing`, `QuickReplyBar`, `<ZenPebbleStampStub />`) | `ZenHeroCard` |
| `src/components/zen/ZenDispatchView.tsx` | Zen Dispatch 1-Screen 오케스트레이터(`cosmos` ↔ `list` 비활성 0-CPU 스위칭, `useZenDispatchDrawerSync`, `rapidFire`, PR 다이얼러) | `ZenDispatchView` |
| `src/components/zen/ZenDispatchFormalStage.tsx` | Zen Dispatch 포멀 리스트(`list`, 시안 A-P2) 스테이지(`ResizeObserver` 3-Tier 폭 감지, 3섹션 접이식 플로팅 카드, `React.memo`, Zero-Blur) | `ZenDispatchFormalStage` |
| `src/components/zen/ZenDispatchFormalHeader.tsx` | Zen Dispatch 포멀 상단 컨트롤 바(`ZenDispatchFormalTopBar`) 및 인라인 검색·필터 바(`ZenDispatchFormalFilterBar`, `React.memo`) | `ZenDispatchFormalTopBar`, `ZenDispatchFormalFilterBar` |
| `src/components/zen/ZenDispatchFormalRow.tsx` | Zen Dispatch 포멀 단일 행(A-P2 3열 그리드, O(1) `<FlowStageChip />`, 상태 필·CTA, 호버 액션, `DISPATCHED!` 스탬프, `React.memo`, Zero-Blur) | `ZenDispatchFormalRow` |
| `src/components/zen/ZenDispatchCosmosStage.tsx` | Zen Dispatch 우주 스위치보드 메인 스테이지(중앙 코어 + 3중 궤도 + 지평선 + 성간·출동 궤적, `React.memo`) | `ZenDispatchCosmosStage`, `CosmosDispatchTrailEvent` |
| `src/components/zen/ZenDispatchCosmosCanvas.tsx` | Zen Dispatch Zero-Blur `<canvas>` 배경(저대비 별점·흐름선, 평소 0-CPU + 전환 300ms 워프, `React.memo`) | `ZenDispatchCosmosCanvas`, `CosmosWarpEvent` |
| `src/components/zen/ZenDispatchCosmosSvgLayer.tsx` | Zen Dispatch Layer 1 SVG(지평선·등고선·3중 궤도·필라멘트·베지어 신호 점, `React.memo`) | `ZenDispatchCosmosSvgLayer`, `computeCollapsedFilamentCurve` |
| `src/components/zen/ZenDispatchPlanetNode.tsx` | Zen Dispatch Active 워크트리 알약 노드(`#PR` 번호판, O(1) `<FlowStageChip />`, 락온 레티클, 호버 브릿지 액션, `React.memo`) | `ZenDispatchPlanetNode`, `getCosmosPrTone`, `CosmosPrTone` |
| `src/components/zen/ZenDispatchHorizonDock.tsx` | Zen Dispatch 지평선 하단 `다른 프로젝트` 아크 & 허브 디스크(미니 `#PR` 직행, 페이지네이션, `React.memo`) | `ZenDispatchHorizonDock`, `RepoFolderIcon` |
| `src/components/zen/ZenDispatchCosmosBars.tsx` | Zen Dispatch 우주 상단 컨트롤 바 및 하단 플로팅 검색·필터 독(`React.memo`) | `ZenDispatchCosmosTopBar`, `ZenDispatchCosmosSearchDock` |
| `src/components/zen/ZenDispatchSoloReveal.tsx` | Zen Dispatch 신규 워크트리 고용 Solo 확인 래퍼(`HIRED!`, `resolveSoloHiredWorker`) 및 0프로젝트 빈 상태 (`React.memo`) | `ZenDispatchSoloReveal`, `ZenDispatchEmptyProjects`, `resolveSoloHiredWorker` |
| `src/components/zen/ZenDispatchPicker.tsx` | Zen Dispatch 0프로젝트 빈 상태(`ZenProjectPicker`) · `ZenHiringStage`(소환 포털) · 레거시 피커 (`React.memo`, Zero-Blur) | `ZenProjectPicker`, `ZenActionPicker`, `ZenHiringStage`, `ZenNoWorkersNotice` |
| `src/components/zen/ZenWorkerCard.tsx` | Zen Dispatch Solo 신규 고용 일꾼 캐릭터 시트 카드(몬스터 아바타, 준비도/미션 배지, 별칭 편집, Diff, Dismiss) | `ZenWorkerCard` |
| `src/components/zen/ZenPebbleStampStub.tsx` | Zen Inbox Z1 절취선 도장 스텁(`React.memo`, Zero-Blur, 200ms 홀드/원클릭 `rAF` 0-rerender 회전 도장, `Skip`) | `ZenPebbleStampStub`, `ZenPebbleStampStubProps` |
| `src/components/zen/ZenEmptyBriefing.tsx` | Zen All Clear 브리핑(`useZenChillFlows` 연동; Quiet Lounge `Flows`→비-Flow `요청한 리뷰`→비-Flow `Working` 단일 축, Scenic `ZenScenicEmptyHud`) | `ZenEmptyBriefing` |
| `src/components/zen/ZenRunningMissionCard.tsx` | Time to chill 진행 중 미션 카드(`React.memo`, Radar `#PR`·리뷰 색상·팝오버, GPU `scaleX`, 기본/시닉 `compact`, Peek/편집) | `ZenRunningMissionCard` |
| `src/components/zen/ZenRecapModal.tsx` | Zen Daily Work Recap 모달(영문 UI, Zero-Blur, 최근 5일 탭, MVP 몬스터, Standup Markdown 복사) | `ZenRecapModal` |
