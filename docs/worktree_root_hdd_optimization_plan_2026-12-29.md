# 구현 계획서: Worktree Root 지정 (Dev Drive · SSD) + HDD 자동 감지 저부하 Git 스캔

> **작성일**: 2026-12-29  
> **대상 환경**: Windows 11 Dev Drive (ReFS VHDX) + HDD(`D:`) 메인 레포 + C++/C# 프로젝트  
> **범위**: 방안 1 (전역/프로젝트별 Worktree Root 지정 + 자동 리뷰 연동 + 안전장치 4종) + 방안 2 (Win32 비관리자 Dev Drive/SSD/HDD 자동 감지 + HDD Git 직렬화 + `--no-optional-locks`)

---

## 1. 배경 및 목표

- 노트북(`C:`/`D:` 모두 SSD)과 달리 데스크톱(`C:` SSD, `D:` HDD)에서 `D:`에 있는 대형 C++/C# 프로젝트의 Worktree를 생성·빌드할 때 HDD 랜덤 I/O(~100 IOPS) 포화 및 백그라운드 `git` 동시 스캔으로 인한 헤드 쓰래싱이 발생함.
- 메인 레포(`D:\`)는 그대로 유지하면서도 **Worktree(개발 + 자동 PR 리뷰)만 Dev Drive(`V:\wt`, ReFS) 또는 SSD(`C:\wt`)**에 생성·관리하고, HDD에 남아있는 프로젝트/워크트리의 Git 스캔은 **자동 감지 후 직렬화(`Semaphore(1)`)**하여 빌드 중 PC 프리징을 원천 차단함.

---

## 2. 영속 스키마 확장 (`#[serde(default)]` 하위 호환)

| 위치 | 필드 | 타입 / 기본값 | 설명 |
| :--- | :--- | :--- | :--- |
| `AppSettings` (`settings.json`) | `worktree_root_dir` | `Option<String>` (`None`) | PC별 전역 Worktree 기본 저장 루트 |
| `AppSettings` (`settings.json`) | `worktree_root_apply_to_auto_review` | `bool` (`true`) | 자동 PR 리뷰(`-rev-pr*`) 워크트리에도 동일 루트 적용 |
| `AppSettings` (`settings.json`) | `hdd_low_io_mode` | `bool` (`true`) | HDD 볼륨 감지 시 Git 스캔 직렬화(`Semaphore(1)`) 자동 적용 |
| `ProjectConfig` (`projects.json`) | `worktree_root_mode` | `Option<String>` (`None`→`"global"`) | `"global"` \| `"repo_sibling"` \| `"custom"` |
| `ProjectConfig` (`projects.json`) | `worktree_root_override` | `Option<String>` (`None`) | `"custom"` 모드 시 프로젝트 전용 루트 경로 |

---

## 3. 모듈 및 변경 파일 계획

### Backend (`src-tauri/src/`)
1. `git/storage_probe.rs` (신규): 비관리자 Win32 FFI (`GetDriveTypeW`, `GetVolumeInformationW`, `GetDiskFreeSpaceExW`, `CreateFileW(access=0)` + `DeviceIoControl(IOCTL_STORAGE_QUERY_PROPERTY)`), ReFS Dev Drive 판별, 프로세스 드라이브 캐시, O(1) 용량 조회, depth-1 `.jjdr-trash-*` 카운터.
2. `git/worktree_paths.rs` (신규): 유효 루트 해석, 충돌 방지·짧은 C++/C# `MAX_PATH` 친화 네이밍(`<repo_stem>-<hash4>-wt-<slug>`, `<repo_stem>-<hash4>-rev-pr<N>-<id>`), 위험 경로 차단/경고 검증기, 15 GiB 경고 / 3 GiB 차단 용량 가드, 10분 경과 `.jjdr-trash-*` 백그라운드 청소기.
3. `git/inspect.rs`: 읽기 전용 `git status`/`git diff`에 `--no-optional-locks` 적용.
4. `git/worktree.rs`: `hdd_git_inspect_semaphore()` (`Semaphore(1)`), `list_worktrees_with_status_opts`, `create_worktree_with_root` (크로스 드라이브 `-c worktree.useRelativePaths=false`), 삭제 rename 실패 폴백 시 `git fsmonitor--daemon stop` 1회 시도.
5. `git/pr_worktree.rs` & `team/launcher.rs`: 자동 리뷰 워크트리 커스텀 루트 지원(`launcher.rs` 900줄 상한 엄수).
6. `store/projects.rs`: 스키마 확장 및 레거시 JSON 하위 호환 테스트.
7. `commands/storage.rs` (신규), `commands/{mod,worktrees,projects,system}.rs`, `lib.rs`: 스토리지 진단·검증·미리보기·청소 IPC 5종, 부팅 15초 후 잔여 trash 1회 청소, 생성 전 3 GiB 가드, 저장 시 서버측 경로 검증.

### Frontend (`src/`)
1. `types/worktreeStorage.ts` (신규) & `types/domain.ts`: 스토리지/검증/미리보기 DTO 및 선택 필드 확장.
2. `services/tauriWorktreeStorageBridge.ts` (신규) & `services/tauriBridge.ts`: 5종 IPC 브릿지.
3. `utils/worktreeStorage.ts` (신규) & `utils/worktreeStorage.test.ts`: 용량 포맷, 드라이브 미디어 뱃지 메타, 임계치 판별, 단위 테스트.
4. `store/appStoreHelpers.ts`: 기본 설정 및 정규화 확장.
5. `components/modals/settings/WorktreeStorageSettingsSection.tsx` (신규), `GeneralSettingsTab.tsx`, `SettingsModal.tsx`: 전역 루트 설정, 드라이브 뱃지·O(1) 용량 바, 자동 리뷰 연동, HDD 감지 안내, trash 정리, C++/C# Dev Drive 권장 팁.
6. `components/modals/ProjectWorktreeRootField.tsx` (신규), `ProjectAdvancedSection.tsx`, `ProjectModal.tsx`: 프로젝트별 3-Way Worktree 위치 설정 및 원본 레포 드라이브 뱃지.
7. `components/modals/CreateWorktreeModal.tsx`: 생성 경로·드라이브·여유 공간 1줄 미리보기 및 `< 3 GiB` 확인 가드.

---

## 4. 검증 게이트
- `cargo test --manifest-path src-tauri/Cargo.toml`
- `npm run test`
- `npm run check:perf`
- `npm run check:map`
- `npm run check:review`
- `npm run check:flow`
- `npm run build`
- 전 파일 900줄 이하 · Zero-Blur · O(1) 디스크 조회 준수 확인 후 `docs/worktree_root_hdd_optimization_test_results_2026-12-29.txt` 저장.
