# jjdr v0.7.7 구현 계획서 (2026-12-07)

> 퇴근 자동승인 PC 절전 방지(`SetThreadExecutionState`) + `Ctrl+Shift+F` 워크스페이스 검색 버그 수정 & 접근성 보강

## 1. 구현 항목 요약

1. **자동승인 ON 시 PC 자동 절전 방지 (`SystemSleepGuard`)**
   - `src-tauri/src/herdr/sleep_guard.rs`: Windows `kernel32::SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED)`를 전용 OS 스레드(`jjdr-sleep-guard`)에서 유지해, **모니터는 정상 꺼지면서도 PC 본체(CPU·네트워크)는 자동 절전(Sleep)에 빠지지 않도록** 제어.
   - `AutoApproveState::set_enabled` 연동 및 `AutoApproveStatus.keep_awake` 노출, `lib.rs` `RunEvent::Exit`에서 앱 종료 시 `set_auto_approve_enabled(false)`로 100% 절전 상태 복원.
   - `AutoApproveTogglePill.tsx`: ON/OFF 토스트 및 툴팁에 절전 방지 활성화 안내 반영.

2. **`Ctrl+Shift+F` 워크스페이스 검색 버그 근본 수정 & 접근성 보강**
   - `useGlobalShortcuts.ts`: `e.repeat` 키 반복 토글 차단 및 이미 열린 상태에서 입력창 포커스가 벗어난 경우 닫지 않고 입력창에 재포커스.
   - `WorkspaceSearchModal.tsx`: `allSessions` 전체 구독 제거(오픈 시 1회 조회) 및 검색 `useEffect` 의존성을 원시 `activeRootPath`로 고정해 280ms 스토어 틱에 의한 검색 취소/리렌더 제거, 배경 클릭 닫기 및 검색 오류 라벨 개선.
   - `TopStatusBar.tsx`(`Grep Ctrl+Shift+F` 버튼) & `CommandPalette.tsx`(`Workspace Text / Regex Search` 항목) 접근성 진입점 추가.
   - `src-tauri/src/commands/files.rs`: Windows `\\?\` prefix 제거, `-c core.quotepath=false` + `current_dir` 적용, PCRE 문법(`\d`, `\w`, `\s`, `(?`) 정규식 시 Rust `regex::Regex` 폴백 엔진으로 정확한 매칭 보장(900줄 이하 유지).
