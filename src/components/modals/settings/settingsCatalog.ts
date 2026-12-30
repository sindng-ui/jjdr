import type { AppSettings, PromptPreset } from "../../../types/domain";
import type { SettingsTabId } from "../../../store/uiStoreTypes";
import { normalizeCodexYoloMode } from "../../../utils/agents";
import { normalizeTeamSettings } from "../../../utils/teamSettings";

export type SettingsGroupId = "workspace" | "ai_collab" | "system";

export type SettingsTabIconKey =
  | "palette"
  | "sliders"
  | "sparkles"
  | "plug"
  | "users"
  | "hard_drive"
  | "gauge"
  | "settings";

export interface SettingsCategoryGroup {
  id: SettingsGroupId;
  label: string;
}

export interface SettingsTabMeta {
  id: SettingsTabId;
  group: SettingsGroupId;
  label: string;
  desc: string;
  headerTitle: string;
  headerSubtitle: string;
  iconKey: SettingsTabIconKey;
}

export interface SettingsSearchItem {
  id: string;
  tab: SettingsTabId;
  anchorId: string;
  title: string;
  subtitle: string;
  keywords: string;
}

export const SETTINGS_CATEGORY_GROUPS: ReadonlyArray<SettingsCategoryGroup> = [
  { id: "workspace", label: "화면 · 일반" },
  { id: "ai_collab", label: "AI · 협업" },
  { id: "system", label: "시스템 · 성능" },
];

export const SETTINGS_TAB_CATALOG: ReadonlyArray<SettingsTabMeta> = [
  {
    id: "appearance",
    group: "workspace",
    label: "Appearance",
    desc: "테마 · 레이더 · 보드",
    headerTitle: "Appearance (외관 · 보드)",
    headerSubtitle: "7종 테마, Radar 좌측 트리 너비, ROOT 카드 및 보드 표시 옵션",
    iconKey: "palette",
  },
  {
    id: "general",
    group: "workspace",
    label: "General & HUD",
    desc: "앱 모드 · HUD · 알림",
    headerTitle: "General & HUD (모드 · 알림)",
    headerSubtitle: "Full/Review-Only 앱 동작 모드, 백그라운드 HUD 및 상태 알림",
    iconKey: "sliders",
  },
  {
    id: "ai",
    group: "ai_collab",
    label: "AI & Terminal",
    desc: "프리셋 · 자동승인 · Codex",
    headerTitle: "AI & Terminal (AI · 터미널)",
    headerSubtitle: "원클릭 프롬프트 프리셋, 자동승인 범위 및 Codex 자율 실행 정책",
    iconKey: "sparkles",
  },
  {
    id: "bridges",
    group: "ai_collab",
    label: "CLI Bridges",
    desc: "Gemini 상태 훅 · 진단",
    headerTitle: "CLI Bridges (상태 브릿지)",
    headerSubtitle: "Gemini CLI UDP 3-Event 훅 연동, Screen Fallback 및 세션 전이 진단",
    iconKey: "plug",
  },
  {
    id: "team",
    group: "ai_collab",
    label: "Team Reviews",
    desc: "GitHub ETag · 자동 리뷰",
    headerTitle: "Team Reviews (GitHub 자동 리뷰)",
    headerSubtitle: "GitHub/GHE 계정·호스트 연결, ETag 폴링 주기 및 3-Way PC 리뷰 역할",
    iconKey: "users",
  },
  {
    id: "storage",
    group: "system",
    label: "Worktree Storage",
    desc: "Dev Drive · SSD · HDD",
    headerTitle: "Worktree Storage (저장소 · HDD 최적화)",
    headerSubtitle: "전역 Worktree 저장 루트(Dev Drive/SSD), HDD 저부하 Git 스캔 및 임시 폴더 정리",
    iconKey: "hard_drive",
  },
  {
    id: "performance",
    group: "system",
    label: "Performance & Index",
    desc: "메모리 · 절전 · 심볼",
    headerTitle: "Performance & Index (성능 · 심볼)",
    headerSubtitle: "터미널 Scrollback/히스토리 상한, 절전 모드, 성능 HUD 및 AST 심볼 인덱싱",
    iconKey: "gauge",
  },
  {
    id: "system",
    group: "system",
    label: "System & Updates",
    desc: "업데이트 · 세션 정리",
    headerTitle: "System & Updates (업데이트 · 유지보수)",
    headerSubtitle: "GitHub Releases Stable/Beta 채널 업데이트 및 전체 세션 비상 정리",
    iconKey: "settings",
  },
];

const TAB_BY_ID: ReadonlyMap<SettingsTabId, SettingsTabMeta> = new Map(
  SETTINGS_TAB_CATALOG.map((meta) => [meta.id, meta])
);

export const SETTINGS_SEARCH_ITEMS: ReadonlyArray<SettingsSearchItem> = [
  {
    id: "theme",
    tab: "appearance",
    anchorId: "settings-theme",
    title: "테마 선택 (7종 테마)",
    subtitle: "Aurora, Lounge, Nordic, Botanical, Kyoto Paper 등",
    keywords: "theme 테마 컬러 다크 라이트 appearance color palette",
  },
  {
    id: "radar-width",
    tab: "appearance",
    anchorId: "settings-radar-layout",
    title: "Radar 좌측 통합 트리 너비",
    subtitle: "프로젝트·Worktree 트리 폭 (280~560px)",
    keywords: "radar 레이더 트리 너비 width sidebar nav layout",
  },
  {
    id: "root-card",
    tab: "appearance",
    anchorId: "settings-root-card",
    title: "프로젝트 ROOT 카드 표시 방식",
    subtitle: "헤더 칩 / 그리드 카드 / 숨기기",
    keywords: "root 루트 카드 헤더 칩 card hidden header chip",
  },
  {
    id: "merge-overlap",
    tab: "appearance",
    anchorId: "settings-radar-badges",
    title: "Merge Overlap Radar 뱃지",
    subtitle: "2개 이상 Worktree 동일 파일 수정 경고 표시",
    keywords: "merge overlap 머지 충돌 뱃지 badge radar worktree file",
  },
  {
    id: "app-mode",
    tab: "general",
    anchorId: "settings-app-mode",
    title: "앱 동작 모드 (Full / Review-Only)",
    subtitle: "일반 관제탑 모드 ↔ 리뷰 전용 Partial 모드 전환",
    keywords: "app mode 앱 모드 full review-only 리뷰 전용 partial 컴팩트",
  },
  {
    id: "bg-overlay",
    tab: "general",
    anchorId: "settings-bg-overlay",
    title: "백그라운드 최우선 카드 알림 (HUD)",
    subtitle: "Living Pill ON/OFF, 위치, 표시 시간(초), 미리보기",
    keywords: "hud overlay living pill 백그라운드 알림 오버레이 위치 표시 시간 미리보기",
  },
  {
    id: "behavior-alerts",
    tab: "general",
    anchorId: "settings-behavior-alerts",
    title: "Stuck 경고 임계값 & OS 알림",
    subtitle: "Working 지연 경고(분), Blocked/Error Calm OS 알림",
    keywords: "stuck 경고 분 notification os 알림 blocked error calm",
  },
  {
    id: "prompt-presets",
    tab: "ai",
    anchorId: "settings-prompt-presets",
    title: "터미널 상단 원클릭 프롬프트 프리셋",
    subtitle: "자주 쓰는 AI 지시 버튼 추가·편집·삭제",
    keywords: "prompt preset 프롬프트 프리셋 원클릭 터미널 버튼 quick",
  },
  {
    id: "auto-approve",
    tab: "ai",
    anchorId: "settings-auto-approve",
    title: "자동승인 대상 범위",
    subtitle: "자동 리뷰 전용(기본값) / 모든 세션",
    keywords: "auto approve 자동승인 범위 권한 permission scope review",
  },
  {
    id: "codex-yolo",
    tab: "ai",
    anchorId: "settings-codex-yolo",
    title: "Codex 자율 실행 모드 (YOLO)",
    subtitle: "approve-for-me 기본값 / workspace-write 회사 정책 호환",
    keywords: "codex yolo 코덱스 자율 승인 회사 정책 sandbox workspace write bypass",
  },
  {
    id: "codex-daybreak",
    tab: "ai",
    anchorId: "settings-codex-daybreak",
    title: "Codex 보안 필터(Daybreak) 자동 계속",
    subtitle: "사이버보안 필터 중단 시 최대 2회 자동 재시도",
    keywords: "codex daybreak 보안 필터 자동 계속 cybersecurity filter",
  },
  {
    id: "gemini-bridge",
    tab: "bridges",
    anchorId: "settings-gemini-bridge",
    title: "Gemini CLI Status Bridge",
    subtitle: "UDP 포트, 3-Event 훅, Screen-Only, 세션 전이 진단",
    keywords: "gemini 제미나이 bridge 브릿지 udp hook 훅 screen diagnostics",
  },
  {
    id: "team-review",
    tab: "team",
    anchorId: "settings-team-review",
    title: "GitHub PR Auto-Review & PC 역할",
    subtitle: "GitHub/GHE 호스트·ID, ETag 폴링, 3-Way 역할, Zen Reviews",
    keywords: "github ghe team review 자동 리뷰 etag 폴링 polling 역할 role zen",
  },
  {
    id: "worktree-storage",
    tab: "storage",
    anchorId: "settings-worktree-storage",
    title: "Worktree 저장 경로 & HDD 최적화",
    subtitle: "Dev Drive(ReFS)/SSD 루트, HDD 저부하 Git 직렬화, 임시 폴더 정리",
    keywords: "worktree storage dev drive refs ssd hdd 저장 경로 용량 trash 임시 폴더 팁",
  },
  {
    id: "performance",
    tab: "performance",
    anchorId: "settings-performance",
    title: "성능 · 터미널 메모리 · 절전 · HUD",
    subtitle: "Scrollback/Attach 상한, BG 절전, Low-Power UI, 프로파일러 HUD",
    keywords: "performance 성능 scrollback attach history 메모리 ram 절전 power low-power hud profiler",
  },
  {
    id: "symbol-index",
    tab: "performance",
    anchorId: "settings-symbol-index",
    title: "코드뷰어 심볼 점프 인덱싱",
    subtitle: "Ctrl+Click / F12 AST 심볼 인덱싱 ON/OFF 및 RAM·디스크 캐시",
    keywords: "symbol 심볼 인덱싱 index f12 ctrl+click ast cache 캐시 codeviewer",
  },
  {
    id: "updates",
    tab: "system",
    anchorId: "settings-updates",
    title: "앱 업데이트 (GitHub Releases)",
    subtitle: "Stable/Beta 채널 전환, 정식 복귀, Skip 해제, 수동 확인",
    keywords: "update 업데이트 release beta 베타 stable 정식 복귀 rollback skip 버전 version",
  },
  {
    id: "session-maintenance",
    tab: "system",
    anchorId: "settings-session-maintenance",
    title: "전체 AI·Shell 세션 일괄 정리",
    subtitle: "Worktree·파일을 유지하고 실행 중인 모든 세션 종료",
    keywords: "session 세션 일괄 종료 kill all maintenance 정리 power",
  },
];

export function normalizeSettingsTabId(
  tab: string | null | undefined
): SettingsTabId {
  if (tab && TAB_BY_ID.has(tab as SettingsTabId)) {
    return tab as SettingsTabId;
  }
  return "appearance";
}

export function getSettingsTabMeta(tab: SettingsTabId): SettingsTabMeta {
  return TAB_BY_ID.get(tab) ?? SETTINGS_TAB_CATALOG[0];
}

export function filterSettingsSearchItems(
  query: string
): SettingsSearchItem[] {
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) return [];
  const tokens = trimmed.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return [];

  return SETTINGS_SEARCH_ITEMS.filter((item) => {
    const tabMeta = getSettingsTabMeta(item.tab);
    const haystack = [
      item.title,
      item.subtitle,
      item.keywords,
      tabMeta.label,
      tabMeta.desc,
    ]
      .join(" ")
      .toLowerCase();
    return tokens.every((tok) => haystack.includes(tok));
  });
}

function arePromptPresetsEqual(
  a: PromptPreset[] | undefined,
  b: PromptPreset[] | undefined
): boolean {
  const listA = a ?? [];
  const listB = b ?? [];
  if (listA.length !== listB.length) return false;
  for (let i = 0; i < listA.length; i++) {
    if (
      listA[i].id !== listB[i].id ||
      listA[i].label !== listB[i].label ||
      listA[i].prompt !== listB[i].prompt
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Compares only Save-button-controlled fields between persisted settings and modal draft.
 * Immediate-save fields (theme, performance, symbol index, HUD ON/OFF/position/duration,
 * auto-approve scope, daybreak, update channel) are intentionally excluded so
 * tabs never show false unsaved dots.
 */
export function computeUnsavedSettingsTabs(
  saved: AppSettings,
  draft: AppSettings
): ReadonlySet<SettingsTabId> {
  const dirty = new Set<SettingsTabId>();

  if (Boolean(saved.show_merge_overlap) !== Boolean(draft.show_merge_overlap)) {
    dirty.add("appearance");
  }

  const savedAppMode = saved.app_mode === "review_only" ? "review_only" : "full";
  const draftAppMode = draft.app_mode === "review_only" ? "review_only" : "full";
  if (
    savedAppMode !== draftAppMode ||
    Number(saved.stuck_minutes) !== Number(draft.stuck_minutes) ||
    Boolean(saved.notify_on_blocked) !== Boolean(draft.notify_on_blocked)
  ) {
    dirty.add("general");
  }

  if (
    normalizeCodexYoloMode(saved.codex_yolo_mode) !==
      normalizeCodexYoloMode(draft.codex_yolo_mode) ||
    !arePromptPresetsEqual(saved.prompt_presets, draft.prompt_presets)
  ) {
    dirty.add("ai");
  }

  const savedTeam = normalizeTeamSettings(saved.team);
  const draftTeam = normalizeTeamSettings(draft.team);
  if (
    savedTeam.enabled !== draftTeam.enabled ||
    savedTeam.github_host_override !== draftTeam.github_host_override ||
    savedTeam.github_id_override !== draftTeam.github_id_override ||
    savedTeam.auto_review_paused !== draftTeam.auto_review_paused ||
    (savedTeam.track_outgoing_prs ?? true) !==
      (draftTeam.track_outgoing_prs ?? true) ||
    savedTeam.poll_interval_secs !== draftTeam.poll_interval_secs
  ) {
    dirty.add("team");
  }

  if (
    (saved.worktree_root_dir ?? "").trim() !==
      (draft.worktree_root_dir ?? "").trim() ||
    (saved.worktree_root_apply_to_auto_review ?? true) !==
      (draft.worktree_root_apply_to_auto_review ?? true) ||
    (saved.hdd_low_io_mode ?? true) !== (draft.hdd_low_io_mode ?? true)
  ) {
    dirty.add("storage");
  }

  return dirty;
}
