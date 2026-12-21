import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Check,
  ExternalLink,
  EyeOff,
  GitPullRequest,
  RotateCcw,
  X,
} from "lucide-react";
import { useAppStore } from "../../store/useAppStore";
import { useUiStore } from "../../store/useUiStore";
import {
  usePrBadgePopoverStore,
  type WorktreePrPopoverTarget,
} from "../../store/prBadgePopoverStore";
import { openExternalUrl } from "../../services/tauriBridge";
import { normalizePath } from "../../workers/dashboardLogic";
import { normalizePrNumber } from "../../utils/missionDetector";
import {
  buildWorktreeMetaWithPrOverride,
  getWorktreePrBadgeMode,
} from "../../utils/worktreePrBadge";
import {
  resolveWorktreeOutgoingReviewStatus,
  selectWorktreeAuthoredReview,
} from "../../utils/worktreeReviewStatus";

interface WorktreePrBadgePopoverBodyProps {
  target: WorktreePrPopoverTarget;
  onClose: () => void;
}

const WorktreePrBadgePopoverBody = React.memo(
  function WorktreePrBadgePopoverBody({
    target,
    onClose,
  }: WorktreePrBadgePopoverBodyProps) {
    const normWtPath = useMemo(
      () => normalizePath(target.worktreePath),
      [target.worktreePath]
    );
    const cardMeta = useAppStore((s) => s.worktreeMeta[normWtPath]);
    const autoOpenPr = useAppStore((s) =>
      target.branch
        ? s.myOpenPrByProjectBranch[`${target.projectId}::${target.branch}`]
        : undefined
    );
    const myOpenPrs = useAppStore((s) => s.myOpenPrs);
    const project = useAppStore((s) =>
      s.projects.find((p) => p.id === target.projectId) ?? null
    );
    const authoredReview = useAppStore((s) =>
      selectWorktreeAuthoredReview(s, {
        isMain: false,
        project,
        branch: target.branch,
        prNumber: cardMeta?.pr_number ?? autoOpenPr?.pr_number ?? null,
        prUrl: cardMeta?.pr_url ?? autoOpenPr?.pr_url ?? null,
        expectedRepoUrl: autoOpenPr?.repo_url ?? null,
      })
    );
    const reviewStatus = useMemo(
      () => resolveWorktreeOutgoingReviewStatus(authoredReview),
      [authoredReview]
    );

    const projectOpenPrs = useMemo(() => {
      return myOpenPrs
        .filter((pr) => pr.project_ids.includes(target.projectId))
        .slice()
        .sort((a, b) => b.updated_ms - a.updated_ms);
    }, [myOpenPrs, target.projectId]);

    const currentMode = getWorktreePrBadgeMode(cardMeta);
    const initialInput =
      currentMode === "manual" && cardMeta?.pr_number
        ? String(cardMeta.pr_number)
        : currentMode === "auto" && autoOpenPr
        ? String(autoOpenPr.pr_number)
        : "";

    const [prInput, setPrInput] = useState(initialInput);
    const popoverRef = useRef<HTMLDivElement>(null);
    const inputRef = useRef<HTMLInputElement>(null);
    const [pos, setPos] = useState<{ left: number; top: number }>({
      left: target.x,
      top: target.y,
    });

    useEffect(() => {
      setPrInput(initialInput);
      const id = requestAnimationFrame(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      });
      return () => cancelAnimationFrame(id);
    }, [target, initialInput]);

    useLayoutEffect(() => {
      const el = popoverRef.current;
      const pad = 10;
      const width = el?.offsetWidth ?? 288;
      const height = el?.offsetHeight ?? 240;
      const maxLeft = Math.max(pad, window.innerWidth - width - pad);
      const maxTop = Math.max(pad, window.innerHeight - height - pad);
      setPos({
        left: Math.min(Math.max(pad, target.x), maxLeft),
        top: Math.min(Math.max(pad, target.y), maxTop),
      });
    }, [target, projectOpenPrs.length]);

    useEffect(() => {
      const onPointerDown = (e: PointerEvent) => {
        if (
          popoverRef.current &&
          !popoverRef.current.contains(e.target as Node)
        ) {
          onClose();
        }
      };
      const onScroll = (e: Event) => {
        if (
          popoverRef.current &&
          e.target instanceof Node &&
          popoverRef.current.contains(e.target)
        ) {
          return;
        }
        onClose();
      };
      window.addEventListener("pointerdown", onPointerDown, true);
      window.addEventListener("scroll", onScroll, true);
      window.addEventListener("resize", onClose);
      return () => {
        window.removeEventListener("pointerdown", onPointerDown, true);
        window.removeEventListener("scroll", onScroll, true);
        window.removeEventListener("resize", onClose);
      };
    }, [onClose]);

    const applyManualPr = useCallback(
      (rawNumber: number | string, explicitUrl?: string | null) => {
        const parsed = normalizePrNumber(rawNumber);
        if (parsed === null) {
          const next = buildWorktreeMetaWithPrOverride(cardMeta, "auto");
          useAppStore.getState().setWorktreeMeta(normWtPath, next);
          useUiStore
            .getState()
            .showToast("PR 뱃지를 자동 감지로 복원했습니다.", "info", 1800);
          onClose();
          return;
        }
        const matched = projectOpenPrs.find((p) => p.pr_number === parsed);
        const resolvedUrl = explicitUrl ?? matched?.pr_url ?? null;
        const next = buildWorktreeMetaWithPrOverride(
          cardMeta,
          "manual",
          parsed,
          resolvedUrl
        );
        useAppStore.getState().setWorktreeMeta(normWtPath, next);
        useUiStore
          .getState()
          .showToast(`PR 뱃지를 #${parsed}(으)로 설정했습니다.`, "success", 1800);
        onClose();
      },
      [cardMeta, normWtPath, projectOpenPrs, onClose]
    );

    const applyAutoMode = useCallback(() => {
      const next = buildWorktreeMetaWithPrOverride(cardMeta, "auto");
      useAppStore.getState().setWorktreeMeta(normWtPath, next);
      useUiStore
        .getState()
        .showToast("PR 뱃지를 자동 감지로 복원했습니다.", "info", 1800);
      onClose();
    }, [cardMeta, normWtPath, onClose]);

    const applyHiddenMode = useCallback(() => {
      const next = buildWorktreeMetaWithPrOverride(cardMeta, "hidden");
      useAppStore.getState().setWorktreeMeta(normWtPath, next);
      useUiStore
        .getState()
        .showToast(
          "PR 뱃지를 숨겼습니다. 우클릭 메뉴에서 다시 설정할 수 있어요.",
          "info",
          2400
        );
      onClose();
    }, [cardMeta, normWtPath, onClose]);

    const activePrNumber =
      currentMode === "manual"
        ? cardMeta?.pr_number ?? null
        : currentMode === "auto"
        ? autoOpenPr?.pr_number ?? null
        : null;

    const activePrUrl = useMemo(() => {
      if (currentMode === "manual") {
        if (cardMeta?.pr_url) return cardMeta.pr_url;
        if (cardMeta?.pr_number) {
          return (
            projectOpenPrs.find((p) => p.pr_number === cardMeta.pr_number)
              ?.pr_url ?? null
          );
        }
        return null;
      }
      if (currentMode === "auto") {
        return autoOpenPr?.pr_url ?? null;
      }
      return null;
    }, [currentMode, cardMeta, projectOpenPrs, autoOpenPr]);

    const handleSubmit = (e: React.FormEvent) => {
      e.preventDefault();
      const trimmed = prInput.trim();
      if (!trimmed) {
        applyAutoMode();
        return;
      }
      const parsed = normalizePrNumber(trimmed);
      if (parsed === null) {
        useUiStore
          .getState()
          .showToast("유효한 PR 번호(숫자)를 입력해 주세요.", "error", 1800);
        return;
      }
      applyManualPr(parsed);
    };

    const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };

    const modeChip =
      currentMode === "manual"
        ? {
            label: "수동 지정",
            bg: "var(--accent-soft)",
            fg: "var(--accent)",
            border: "var(--accent-border)",
          }
        : currentMode === "hidden"
        ? {
            label: "숨김",
            bg: "var(--pill-bg)",
            fg: "var(--text-muted)",
            border: "var(--pill-border)",
          }
        : {
            label: "자동 감지",
            bg: "var(--run-soft)",
            fg: "var(--run-fg)",
            border: "var(--run-border)",
          };

    return (
      <div
        ref={popoverRef}
        role="dialog"
        aria-label="PR 뱃지 설정"
        onKeyDown={handleKeyDown}
        onClick={(e) => e.stopPropagation()}
        onPointerDown={(e) => e.stopPropagation()}
        onContextMenu={(e) => e.stopPropagation()}
        style={{
          left: `${pos.left}px`,
          top: `${pos.top}px`,
          background: "var(--modal-bg)",
          border: "1px solid var(--modal-border)",
          boxShadow: "0 20px 50px -12px rgba(0, 0, 0, 0.6)",
        }}
        className="fixed z-50 w-[292px] rounded-2xl p-3 select-none space-y-2.5"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <GitPullRequest
              className="w-3.5 h-3.5 shrink-0"
              style={{ color: "var(--accent)" }}
            />
            <span
              className="text-xs font-bold truncate"
              style={{ color: "var(--text-primary)" }}
            >
              PR 뱃지 설정
            </span>
            <span
              className="px-1.5 py-0.2 rounded-full text-[10px] font-bold shrink-0"
              style={{
                background: modeChip.bg,
                color: modeChip.fg,
                border: `1px solid ${modeChip.border}`,
              }}
            >
              {modeChip.label}
            </span>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {activePrUrl && activePrNumber !== null && (
              <button
                type="button"
                onClick={() => {
                  void openExternalUrl(activePrUrl);
                  onClose();
                }}
                title={`GitHub에서 PR #${activePrNumber} 열기`}
                className="p-1 rounded-full hover:bg-black/15 cursor-pointer"
                style={{ color: "var(--accent)" }}
              >
                <ExternalLink className="w-3.5 h-3.5" />
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              title="닫기 (Esc)"
              className="p-1 rounded-full hover:bg-black/15 cursor-pointer"
              style={{ color: "var(--text-muted)" }}
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Outgoing PR Review Status Summary Strip */}
        {authoredReview && reviewStatus && (
          <div
            className="rounded-xl px-2.5 py-2 space-y-1.5"
            style={{
              background:
                reviewStatus.tone === "action"
                  ? "var(--action-soft)"
                  : reviewStatus.tone === "run"
                  ? "var(--run-soft)"
                  : reviewStatus.tone === "warn"
                  ? "var(--warn-soft)"
                  : "var(--ready-soft)",
              border: `1px solid ${
                reviewStatus.tone === "action"
                  ? "var(--action-border)"
                  : reviewStatus.tone === "run"
                  ? "var(--run-border)"
                  : reviewStatus.tone === "warn"
                  ? "var(--warn-border)"
                  : "var(--ready-border)"
              }`,
            }}
          >
            <div className="flex items-center justify-between gap-2 text-[11px] font-bold">
              <span
                style={{
                  color:
                    reviewStatus.tone === "action"
                      ? "var(--action-fg)"
                      : reviewStatus.tone === "run"
                      ? "var(--run-fg)"
                      : reviewStatus.tone === "warn"
                      ? "var(--warn-fg)"
                      : "var(--ready-fg)",
                }}
              >
                리뷰 상태 · {reviewStatus.shortLabel}
              </span>
              <span
                className="font-mono-code text-[10px]"
                style={{ color: "var(--text-secondary)" }}
              >
                #{reviewStatus.prNumber}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-1">
              {authoredReview.assignments.map((a) => {
                const statusLabel =
                  a.status === "changes_requested"
                    ? "수정요청"
                    : a.status === "requested"
                    ? "대기"
                    : a.status === "commented"
                    ? "코멘트"
                    : a.status === "approved"
                    ? "승인"
                    : "해제";
                const fg =
                  a.status === "changes_requested"
                    ? "var(--action-fg)"
                    : a.status === "requested"
                    ? "var(--run-fg)"
                    : a.status === "commented"
                    ? "var(--warn-fg)"
                    : a.status === "approved"
                    ? "var(--ready-fg)"
                    : "var(--text-muted)";
                return (
                  <span
                    key={a.reviewer_id}
                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-semibold"
                    style={{
                      background: "var(--modal-bg)",
                      border: "1px solid var(--divider)",
                      color: "var(--text-primary)",
                    }}
                  >
                    <span className="truncate max-w-[96px]">@{a.reviewer_id}</span>
                    <span style={{ color: fg }}>{statusLabel}</span>
                  </span>
                );
              })}
            </div>
          </div>
        )}

        {/* Manual input row */}
        <form onSubmit={handleSubmit} className="flex items-center gap-1.5">
          <div className="relative flex-1">
            <span
              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-xs font-mono-code font-extrabold"
              style={{ color: "var(--text-faint)" }}
            >
              #
            </span>
            <input
              ref={inputRef}
              type="text"
              inputMode="numeric"
              value={prInput}
              onChange={(e) =>
                setPrInput(e.target.value.replace(/[^\d]/g, "").slice(0, 7))
              }
              placeholder="PR 번호 입력"
              aria-label="PR 번호"
              className="jjdr-input w-full pl-7 pr-3 py-1.5 rounded-full text-xs font-mono-code"
            />
          </div>
          <button
            type="submit"
            className="jjdr-primary-btn px-3 py-1.5 rounded-full text-xs font-semibold shrink-0 cursor-pointer"
          >
            적용
          </button>
        </form>

        {/* Project open PRs quick picker */}
        {projectOpenPrs.length > 0 && (
          <div className="space-y-1">
            <div
              className="text-[10.5px] font-semibold px-0.5"
              style={{ color: "var(--text-faint)" }}
            >
              내 오픈 PR ({target.projectName})
            </div>
            <div className="max-h-[144px] overflow-y-auto space-y-1 pr-0.5">
              {projectOpenPrs.map((pr) => {
                const isSelected = activePrNumber === pr.pr_number;
                const isAutoMatch = autoOpenPr?.pr_number === pr.pr_number;
                return (
                  <button
                    key={pr.pr_number}
                    type="button"
                    onClick={() => {
                      if (isAutoMatch) {
                        applyAutoMode();
                      } else {
                        applyManualPr(pr.pr_number, pr.pr_url);
                      }
                    }}
                    className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-xl text-left text-[11.5px] transition-colors cursor-pointer"
                    style={{
                      background: isSelected
                        ? "var(--accent-soft)"
                        : "var(--input-bg)",
                      border: `1px solid ${
                        isSelected
                          ? "var(--accent-border)"
                          : "var(--divider)"
                      }`,
                      color: "var(--text-primary)",
                    }}
                    title={`#${pr.pr_number} ${pr.pr_title} (${pr.head_branch})`}
                  >
                    <span
                      className="font-mono-code font-extrabold shrink-0"
                      style={{ color: "var(--accent)" }}
                    >
                      #{pr.pr_number}
                    </span>
                    <span className="truncate flex-1">
                      {pr.pr_title || pr.head_branch}
                    </span>
                    {isAutoMatch && (
                      <span
                        className="text-[9.5px] px-1.5 py-0.2 rounded-full shrink-0 font-semibold"
                        style={{
                          background: "var(--pill-bg)",
                          color: "var(--text-muted)",
                        }}
                      >
                        자동
                      </span>
                    )}
                    {isSelected && (
                      <Check
                        className="w-3 h-3 shrink-0"
                        style={{ color: "var(--accent)" }}
                      />
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Footer quick actions */}
        <div
          className="pt-2 flex items-center justify-between gap-1.5"
          style={{ borderTop: "1px solid var(--divider)" }}
        >
          <button
            type="button"
            disabled={currentMode === "auto"}
            onClick={applyAutoMode}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
            style={{
              background: "var(--pill-bg)",
              border: "1px solid var(--pill-border)",
              color: "var(--text-secondary)",
            }}
            title={
              autoOpenPr
                ? `브랜치 자동 감지(#${autoOpenPr.pr_number})로 복원`
                : "브랜치 자동 감지로 복원"
            }
          >
            <RotateCcw className="w-3 h-3" />
            <span>
              {autoOpenPr ? `자동 (#${autoOpenPr.pr_number})` : "자동 복원"}
            </span>
          </button>

          <button
            type="button"
            disabled={currentMode === "hidden"}
            onClick={applyHiddenMode}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
            style={{
              background: "var(--pill-bg)",
              border: "1px solid var(--pill-border)",
              color: "var(--text-muted)",
            }}
            title="자동 감지 PR 뱃지를 이 카드에서 숨김"
          >
            <EyeOff className="w-3 h-3" />
            <span>숨김</span>
          </button>
        </div>
      </div>
    );
  }
);

export const WorktreePrBadgePopover = React.memo(
  function WorktreePrBadgePopover() {
    const target = usePrBadgePopoverStore((s) => s.target);
    const close = usePrBadgePopoverStore((s) => s.close);
    if (!target) return null;
    return <WorktreePrBadgePopoverBody target={target} onClose={close} />;
  }
);
