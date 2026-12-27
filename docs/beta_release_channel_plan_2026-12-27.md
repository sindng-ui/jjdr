# JJDR 베타 테스트 채널 & 정식 버전 승격 구현 계획서 (2026-12-27)

## 1. 배경 및 목표
집 PC에서 개발·수정한 기능을 회사 PC에서 실제 업무에 적용해 먼저 베타 테스트하고, 검증이 완료되면 정식 버전으로 안전하게 전환하는 전체 파이프라인을 구축한다.

1. **베타 테스트 배포 & 수신**: 정식(Stable) 사용자에게 전혀 영향을 주지 않으면서, 회사 PC(사내 프록시·Rate Limit 환경 포함)에서 베타 프리릴리즈(`vX.Y.Z-beta.N`)를 자동 업데이트 받아 테스트할 수 있다.
2. **비상 롤백 안전장치**: 베타 빌드 실행 중 치명적인 문제가 발생하면 설정에서 1클릭으로 최신 정식 버전으로 안전하게 복귀할 수 있다.
3. **정식 버전 승격**: 테스트가 끝나면 로컬 1명령(`npm run version:promote`) 또는 GitHub 웹 1클릭(`Promote Beta to Stable` 워크플로우)으로 정식 버전(`vX.Y.Z`)을 빌드·배포하며, 베타 채널의 회사 PC도 SemVer 비교(`0.9.1 > 0.9.1-beta.2`)로 자동 정식 전환된다.

---

## 2. 아키텍처 설계

### 2.1 채널 격리 & Rate-Limit-Free 피드
- **정식 채널 (`stable`, 기본값)**: 기존과 동일하게 `releases/latest/download/latest.json` → `web_fallback` → `api.github.com/.../releases/latest` 순으로 조회하며 `prerelease`를 항상 무시한다.
- **베타 채널 (`beta`)**: 고정 포인터 태그 `beta-channel`의 에셋 `releases/download/beta-channel/beta.json`(CDN, API Rate Limit 0, `win_http.rs` 사내 프록시 폴백 지원)과 `latest.json`을 `tokio::join!`으로 **병렬 조회**한 뒤 더 높은 SemVer를 선택한다. (`beta.json` 실패 시 `api.github.com/repos/sindng-ui/jjdr/releases?per_page=10` 폴백)
  - `0.9.0` → `0.9.1-beta.1` → `0.9.1-beta.2` → 정식 `0.9.1` 전환 시 자동으로 정식 버전이 선택된다.
- **Windows 인스톨러 전략**: WiX `.msi`는 `-beta.1` 프리릴리즈 문자열을 거부하거나 3자리 숫자로 잘라 업그레이드 충돌이 날 수 있으므로, 베타 빌드는 `--bundles nsis`(`.exe` 전용, `/P /R` 무인 설치 및 다운그레이드 복귀 지원)로 빌드한다. 정식 버전은 기존처럼 `.exe` + `.msi` 모두 빌드한다.

### 2.2 브랜치 & 승격 전략
- **브랜치 정책**: `main`, `master`, `beta` 브랜치 모두에서 `-beta.N` 버전 push 시 자동으로 Prerelease(`prerelease: true`) 배포. 단, `beta` 브랜치에서 정식(비-프리릴리즈) 버전을 배포하려는 시도는 CI에서 안전 차단한다.
- **로컬 CLI**: `scripts/bump-version.mjs` (`npm run version:beta`, `npm run version:promote`)
- **GitHub 웹 1클릭**: `.github/workflows/promote-stable.yml` (`workflow_dispatch`) → 선택 시 `beta`를 `main`에 머지 → `-beta.N` 제거 커밋·푸시 → `workflow_call`로 `release.yml`(`checkout_ref: main`, `force_release: true`) 직접 실행 (별도 PAT 불필요).
- **누적 릴리즈 노트**: `scripts/generate-release-notes.mjs`에서 정식 버전은 직전 **정식 태그**(`v0.9.0`)부터의 모든 커밋을 집계해 `beta.1`·`beta.2` 변경 내역이 누락되지 않도록 한다.

---

## 3. 단계별 구현 목록

### Phase 1: Rust 백엔드 (`src-tauri/`)
- `src-tauri/src/store/projects.rs`: `AppSettings.update_channel` (`"stable"` | `"beta"`, 기본 `"stable"`) 추가 및 정규화/직렬화 테스트
- `src-tauri/src/update/semver.rs`: `is_prerelease_version`, `compare_versions` 헬퍼 및 테스트
- `src-tauri/src/update/github.rs`: `UpdateChannel`, `beta-channel/beta.json` 피드, `UpdateCheckResult` 확장(`is_prerelease`, `channel`, `is_rollback`), `tokio::join!` 병렬 비교(`pick_higher_candidate`), `check_stable_rollback_release` 및 Mock HTTP 테스트
- `src-tauri/src/commands/update.rs`, `src-tauri/src/lib.rs`: `check_for_update(channel)` 확장 및 `check_stable_rollback` 커맨드 등록

### Phase 2: 프론트엔드 상태·훅·UI (`src/`)
- `src/types/domain.ts`, `src/store/appStoreHelpers.ts`: `UpdateChannel` 타입, 설정 기본값/정규화
- `src/utils/updatePolicy.ts`, `src/utils/updatePolicy.test.ts`: `isPrereleaseVersion`, `normalizeUpdateChannel`, Beta/Rollback Mock 빌더 및 테스트
- `src/store/uiStoreTypes.ts`, `src/store/useUiStore.ts`: `appVersion` 1회 캐싱 (중복 IPC 제거, 900줄 한도 유지)
- `src/services/tauriBridge.ts`, `src/hooks/useUpdateChecker.ts`: 채널 전달, `setUpdateChannelPreference`, `runStableRollbackCheck`
- `src/components/modals/UpdateSettingsSection.tsx`: `Stable / Beta` 토글, `BETA` 배지, 베타 실행 시 정식 복귀 버튼, DEV Beta Mock (Zero-Blur)
- `src/components/modals/UpdateModal.tsx`: Beta 업데이트 안내/배지, Rollback 전용 헤더/안내/CTA(Skip 숨김)
- `src/components/layout/TopStatusBar.tsx`, `src/components/reviewOnly/ReviewOnlyTopBar.tsx`: 베타 실행 중 `BETA` 배지 및 업데이트 필 베타 구분 표시

### Phase 3: CI/CD & 스크립트
- `scripts/bump-version.mjs`, `package.json`: `version:beta`, `version:promote`
- `scripts/generate-release-notes.mjs`: SemVer 정렬 기반 `selectPreviousReleaseTag`
- `scripts/generate-latest-manifest.mjs`: `--prerelease` 자동 판별 및 옵션 지원
- `scripts/mock-update-server.mjs`: `--prerelease`, `--stable-version`, `/beta` 라우트
- `.github/workflows/release.yml`, `.github/workflows/promote-stable.yml`
- `src/utils/releaseScripts.test.ts`: 스크립트 자동화 유닛 테스트

### Phase 4: 문서·맵 동기화 및 검증
- `APP_MAP.md` (12KB 이하 유지), `docs/app_map/*.md` (30KB 이하 유지), `docs/STATE_AND_PERSISTENCE_SCHEMA.md`, `docs/UI_SCENARIOS.md`, `docs/TEST_COVERAGE_MATRIX.md`, `docs/update_test_guide.md` 갱신
- 검증 게이트: `npm run test`, `npm run check:perf`, `npm run check:map`, `npm run build`, `cargo test`, CLI 스모크 체크, 900줄·Zero-Blur 점검 → `docs/beta_release_channel_test_results_2026-12-27.txt` 기록
