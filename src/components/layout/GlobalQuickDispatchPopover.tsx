import React, { useEffect, useMemo, useState } from "react";
import { GitBranch, SendHorizontal, Sparkles, X } from "lucide-react";
import { useAppStore } from "../../store/useAppStore";
import { useUiStore } from "../../store/useUiStore";
import { usePendingWorktreeCreateStore } from "../../store/pendingWorktreeCreateStore";
import {
  createWorktreeAndLaunch,
  launchSession,
  listProjectWorktrees,
} from "../../services/tauriBridge";
import { dispatchQuickReply } from "../../utils/quickReply";
import { flowAppendPrLog } from "../../services/tauriFlowBridge";
import { useFlowStore } from "../../store/useFlowStore";
import { normalizePath } from "../../workers/dashboardLogic";
import { isPlainShellSession } from "../../utils/worktreeSessions";
import {
  findLiveTerminalForWorktree,
  resolveWorktreeLaunchArgv,
} from "../../utils/worktreeLaunchGuard";
import {
  appendHiddenPushPrompt,
  buildHiddenPushPromptSuffix,
  makeAutoRerequestKey,
  normalizeReviewFixCandidates,
} from "../../utils/autoRerequest";
import { REVIEW_MODEL_TIER_META } from "../../utils/teamReviews";
import type { ReviewAssignmentStatus } from "../../types/domain";

function candidateStatusKo(status: ReviewAssignmentStatus): string {
  switch (status) {
    case "changes_requested":
      return "수정요청";
    case "commented":
      return "코멘트";
    case "requested":
      return "대기";
    case "approved":
      return "승인";
    default:
      return "해제";
  }
}

const NEW_WORKTREE_VALUE = "__new__";

function formatWorktreeOptionLabel(
  path: string,
  branch: string,
  isMain: boolean
): string {
  const leaf =
    path.replace(/\\/g, "/").split("/").filter(Boolean).pop() ?? path;
  if (isMain) {
    return `root (${branch || leaf})`;
  }
  return branch || leaf;
}

/**
 * Global Zero-Blur Quick Dispatch modal/popover.
 * Supports pre-filled PR review comment fix targets from Reviews without ever
 * opening the right terminal drawer or switching views.
 */
export const GlobalQuickDispatchPopover = React.memo(
  function GlobalQuickDispatchPopover() {
    const target = useUiStore((s) => s.quickDispatchTarget);
    const closeQuickDispatch = useUiStore((s) => s.closeQuickDispatch);
    const showToast = useUiStore((s) => s.showToast);

    const projects = useAppStore((s) => s.projects);

    const [projectId, setProjectId] = useState<string>(
      () => target?.projectId || projects[0]?.id || ""
    );
    const [worktreeTarget, setWorktreeTarget] = useState<string>(
      () => target?.worktreePath || NEW_WORKTREE_VALUE
    );
    const [prompt, setPrompt] = useState<string>(
      () => target?.initialPrompt || ""
    );
    const [selectedRerequestReviewers, setSelectedRerequestReviewers] =
      useState<string[]>([]);
    const [showHiddenPushPreview, setShowHiddenPushPreview] = useState(false);
    const [busy, setBusy] = useState(false);

    useEffect(() => {
      if (!target) return;
      const curProjects = useAppStore.getState().projects;
      setProjectId(target.projectId || curProjects[0]?.id || "");
      setWorktreeTarget(target.worktreePath || NEW_WORKTREE_VALUE);
      setPrompt(target.initialPrompt || "");
      setSelectedRerequestReviewers([]);
      setShowHiddenPushPreview(false);
    }, [target]);

    const rerequestCandidates = useMemo(
      () =>
        target?.reviewFixContext
          ? normalizeReviewFixCandidates(target.reviewFixContext)
          : [],
      [target]
    );
    const selectedReviewerSet = useMemo(
      () => new Set(selectedRerequestReviewers),
      [selectedRerequestReviewers]
    );

    const effectiveProjectId = projects.some((p) => p.id === projectId)
      ? projectId
      : projects[0]?.id ?? "";

    const rawWorktrees = useAppStore((s) =>
      effectiveProjectId ? s.worktreesByProject[effectiveProjectId] : undefined
    );

    const worktrees = useMemo(
      () => (rawWorktrees ?? []).filter((w) => !w.is_bare),
      [rawWorktrees]
    );

    const effectiveWorktreeTarget = useMemo(() => {
      if (worktreeTarget === NEW_WORKTREE_VALUE) return NEW_WORKTREE_VALUE;
      const normTarget = normalizePath(worktreeTarget);
      const exact = worktrees.find(
        (w) => w.path === worktreeTarget || normalizePath(w.path) === normTarget
      );
      return exact ? exact.path : NEW_WORKTREE_VALUE;
    }, [worktreeTarget, worktrees]);

    // Check on-demand (via getState) whether the chosen existing worktree already has a live AI session
    const liveAiSessionInTarget = useMemo(() => {
      if (effectiveWorktreeTarget === NEW_WORKTREE_VALUE) return null;
      const normWt = normalizePath(effectiveWorktreeTarget);
      const sessions = useAppStore.getState().computed.allSessions;
      return (
        sessions.find(
          (s) =>
            s.terminal.state === "live" &&
            !isPlainShellSession(s) &&
            normalizePath(s.worktreePath) === normWt
        ) ?? null
      );
    }, [effectiveWorktreeTarget]);

    if (!target) return null;

    const reviewFixContext = target.reviewFixContext;
    const selectedCandidates = rerequestCandidates.filter((c) =>
      selectedReviewerSet.has(c.reviewerId)
    );
    const shouldAttachAutoRerequest =
      Boolean(reviewFixContext) && selectedCandidates.length > 0;
    const selectedHandlesLabel = selectedCandidates
      .map((c) => `@${c.reviewerId}`)
      .join(", ");

    const toggleRerequestReviewer = (reviewerId: string) => {
      setSelectedRerequestReviewers((prev) =>
        prev.includes(reviewerId)
          ? prev.filter((id) => id !== reviewerId)
          : [...prev, reviewerId]
      );
    };

    const toggleAllRerequestReviewers = () => {
      if (selectedCandidates.length === rerequestCandidates.length) {
        setSelectedRerequestReviewers([]);
      } else {
        setSelectedRerequestReviewers(
          rerequestCandidates.map((c) => c.reviewerId)
        );
      }
    };

    const handleDispatch = async () => {
      const clean = prompt.trim();
      const project = projects.find((p) => p.id === effectiveProjectId);
      if (!clean || !project || busy) return;

      const finalPrompt =
        shouldAttachAutoRerequest && reviewFixContext
          ? appendHiddenPushPrompt(clean, reviewFixContext.headBranch)
          : clean;

      // Instant 0ms close + optimistic Radar "Creating..." row for new worktree creation
      if (effectiveWorktreeTarget === NEW_WORKTREE_VALUE) {
        const slug = clean
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-+|-+$/g, "")
          .slice(0, 24);
        const branchName = `feat/${slug || "task"}-${Date.now()
          .toString(36)
          .slice(-4)}`;
        const snapProjectId = project.id;
        const snapProjectName = project.name;
        const snapDefaultBranch = project.default_branch;
        const snapAgent = project.default_agent || "claude";
        const parsedAgentArgv = snapAgent.split(/\s+/).filter(Boolean);
        const snapLaunchArgv = parsedAgentArgv.length > 0 ? parsedAgentArgv : ["claude"];
        const snapAttachAutoRerequest = shouldAttachAutoRerequest;
        const snapReviewFixContext = reviewFixContext;
        const snapSelectedCandidates = selectedCandidates;
        const snapSelectedHandlesLabel = selectedHandlesLabel;

        const uiNow = useUiStore.getState();
        if (uiNow.collapsedProjects[snapProjectId]) {
          uiNow.toggleProjectCollapsed(snapProjectId);
        }
        const requestId = usePendingWorktreeCreateStore.getState().startCreation({
          projectId: snapProjectId,
          branchName,
          baseBranch: snapDefaultBranch,
          agentLabel: snapAgent,
          prNumber: snapReviewFixContext?.prNumber ?? null,
        });
        closeQuickDispatch();
        uiNow.showToast(
          `${snapProjectName} 새 Worktree '${branchName}' 생성 시작...`,
          "info",
          2600
        );

        void createWorktreeAndLaunch({
          project_id: snapProjectId,
          branch_name: branchName,
          base_branch: snapDefaultBranch,
          launch_argv: snapLaunchArgv,
          initial_prompt: finalPrompt,
          request_id: requestId,
        })
          .then(async (created) => {
            usePendingWorktreeCreateStore
              .getState()
              .updatePhase(requestId, "syncing");
            const normWt = normalizePath(created.worktree_path);
            const appStore = useAppStore.getState();
            appStore.recordLastAgent(normWt, snapLaunchArgv);
            appStore.recordWorktreePromptMission(normWt, clean);

            const updatedWts = await listProjectWorktrees(snapProjectId).catch(
              () => null
            );
            const latestStore = useAppStore.getState();
            if (updatedWts) {
              latestStore.setProjectWorktrees(snapProjectId, updatedWts);
            }
            const prevOrder =
              latestStore.worktreeOrderByProject[snapProjectId] ?? [];
            const allNormPaths = (
              updatedWts ?? latestStore.worktreesByProject[snapProjectId] ?? []
            ).map((w) => normalizePath(w.path));
            const nextOrder: string[] = [normWt];
            for (const p of prevOrder) {
              if (p !== normWt && !nextOrder.includes(p)) nextOrder.push(p);
            }
            for (const p of allNormPaths) {
              if (p !== normWt && !nextOrder.includes(p)) nextOrder.push(p);
            }
            latestStore.setProjectWorktreeOrder(snapProjectId, nextOrder);
            usePendingWorktreeCreateStore.getState().removeCreation(requestId);

            const uiState = useUiStore.getState();
            if (snapAttachAutoRerequest && snapReviewFixContext) {
              const nowMs = Date.now();
              uiState.upsertPendingAutoRerequests(
                snapSelectedCandidates.map((cand) => ({
                  id: makeAutoRerequestKey(
                    snapReviewFixContext.repoUrl,
                    snapReviewFixContext.prNumber,
                    cand.reviewerId
                  ),
                  repoUrl: snapReviewFixContext.repoUrl,
                  prNumber: snapReviewFixContext.prNumber,
                  prUrl: snapReviewFixContext.prUrl,
                  headBranch: snapReviewFixContext.headBranch,
                  baseHeadSha: snapReviewFixContext.baseHeadSha,
                  reviewerId: cand.reviewerId,
                  modelTier: cand.modelTier,
                  worktreePath: created.worktree_path,
                  terminalAddress: created.terminal_address ?? null,
                  createdAtMs: nowMs,
                  state: "waiting" as const,
                }))
              );
            }
            uiState.showToast(
              snapAttachAutoRerequest && snapReviewFixContext
                ? `${snapProjectName} 새 Worktree AI 출동 · Push 후 ${snapSelectedHandlesLabel} 자동 재리뷰 예약`
                : `${snapProjectName} 새 Worktree AI 출동 시작 (백그라운드)`,
              "success",
              2600
            );
          })
          .catch((err) => {
            usePendingWorktreeCreateStore
              .getState()
              .failCreation(requestId, String(err));
            useUiStore
              .getState()
              .showToast(`출동 실패: ${String(err)}`, "error", 3200);
          });
        return;
      }

      setBusy(true);
      try {
        let dispatchedWorktreePath: string | null = null;
        let dispatchedTerminalAddress: string | null = null;

        const appState = useAppStore.getState();
        const rawLiveAi = liveAiSessionInTarget
          ? null
          : findLiveTerminalForWorktree(appState.terminals, effectiveWorktreeTarget, {
              projectId: project.id,
              aiOnly: true,
            });
        const targetLiveAiAddr = liveAiSessionInTarget?.address ?? rawLiveAi?.address ?? null;
        const targetLiveAiLabel =
          liveAiSessionInTarget?.agentLabel ||
          rawLiveAi?.labels?.["jjdr.agent"] ||
          rawLiveAi?.argv?.[0] ||
          "AI";

        if (targetLiveAiAddr) {
          await dispatchQuickReply(targetLiveAiAddr, finalPrompt);
          dispatchedWorktreePath = effectiveWorktreeTarget;
          dispatchedTerminalAddress = targetLiveAiAddr;
          showToast(
            shouldAttachAutoRerequest && reviewFixContext
              ? `${project.name} · ${targetLiveAiLabel} 전달 완료 · Push 후 ${selectedHandlesLabel} 자동 재리뷰 예약`
              : `${project.name} · 실행 중인 ${targetLiveAiLabel} 세션에 지시를 전달했습니다`,
            "success",
            2600
          );
        } else {
          const wt = worktrees.find((w) => w.path === effectiveWorktreeTarget);
          if (!wt) return;
          const argv = resolveWorktreeLaunchArgv({
            worktreePath: wt.path,
            projectDefaultAgent: project.default_agent,
            lastAgentByWorktree: appState.lastAgentByWorktree,
            fallback: "claude",
          });
          const addr = await launchSession({
            project_id: project.id,
            cwd: wt.path,
            branch: wt.branch || undefined,
            argv,
            initial_prompt: finalPrompt,
            autonomous: true,
          });
          useAppStore.getState().recordLastAgent(normalizePath(wt.path), argv);
          dispatchedWorktreePath = wt.path;
          dispatchedTerminalAddress = addr || null;
          const label = formatWorktreeOptionLabel(
            wt.path,
            wt.branch,
            wt.is_main
          );
          showToast(
            shouldAttachAutoRerequest && reviewFixContext
              ? `${project.name} · ${label} AI 출동 · Push 후 ${selectedHandlesLabel} 자동 재리뷰 예약`
              : `${project.name} · ${label} AI 출동 시작 (백그라운드)`,
            "success",
            2600
          );
        }

        if (
          dispatchedWorktreePath &&
          reviewFixContext &&
          useFlowStore.getState().flowsByWorktree[normalizePath(dispatchedWorktreePath)]
        ) {
          const wtPath = dispatchedWorktreePath;
          const logEntry = `Dispatched PR #${reviewFixContext.prNumber} review comment fixes (${selectedHandlesLabel || "reviewers"}) to AI session.`;
          void flowAppendPrLog(wtPath, logEntry)
            .then((updated) => {
              if (updated) useFlowStore.getState().upsertFlow(wtPath, updated);
            })
            .catch(() => {});
        }

        if (shouldAttachAutoRerequest && reviewFixContext) {
          const uiState = useUiStore.getState();
          const nowMs = Date.now();
          uiState.upsertPendingAutoRerequests(
            selectedCandidates.map((cand) => ({
              id: makeAutoRerequestKey(
                reviewFixContext.repoUrl,
                reviewFixContext.prNumber,
                cand.reviewerId
              ),
              repoUrl: reviewFixContext.repoUrl,
              prNumber: reviewFixContext.prNumber,
              prUrl: reviewFixContext.prUrl,
              headBranch: reviewFixContext.headBranch,
              baseHeadSha: reviewFixContext.baseHeadSha,
              reviewerId: cand.reviewerId,
              modelTier: cand.modelTier,
              worktreePath: dispatchedWorktreePath,
              terminalAddress: dispatchedTerminalAddress,
              createdAtMs: nowMs,
              state: "waiting" as const,
            }))
          );
        }
        closeQuickDispatch();
      } catch (err) {
        showToast(`출동 실패: ${String(err)}`, "error", 3200);
      } finally {
        setBusy(false);
      }
    };

    return (
      <div
        onClick={closeQuickDispatch}
        className="fixed inset-0 z-50 flex items-center justify-center p-4"
        style={{ background: "var(--modal-overlay)" }}
      >
        <div
          onClick={(e) => e.stopPropagation()}
          className="jjdr-modal w-full max-w-lg rounded-[22px] p-4 space-y-3 shadow-2xl"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <Sparkles
                className="w-4 h-4 shrink-0"
                style={{ color: "var(--accent)" }}
              />
              <h2
                className="text-sm font-bold truncate"
                style={{ color: "var(--text-primary)" }}
              >
                {target.heading || "새 AI 작업 즉시 출동"}
              </h2>
            </div>
            <button
              type="button"
              onClick={closeQuickDispatch}
              className="p-1.5 rounded-full hover:bg-black/15 cursor-pointer"
              style={{ color: "var(--text-muted)" }}
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {projects.length === 0 ? (
            <div
              className="text-xs py-6 text-center"
              style={{ color: "var(--text-muted)" }}
            >
              등록된 Git 프로젝트가 없습니다. 먼저 프로젝트를 추가해주세요.
            </div>
          ) : (
            <div className="space-y-2.5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <div className="space-y-1">
                  <label
                    className="text-[11px] font-semibold block"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    프로젝트
                  </label>
                  <select
                    value={effectiveProjectId}
                    onChange={(e) => {
                      setProjectId(e.target.value);
                      setWorktreeTarget(NEW_WORKTREE_VALUE);
                    }}
                    className="w-full h-9 px-2.5 rounded-xl text-xs focus:outline-none"
                    style={{
                      background: "var(--input-bg)",
                      border: "1px solid var(--input-border)",
                      color: "var(--text-primary)",
                    }}
                  >
                    {projects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1">
                  <label
                    className="text-[11px] font-semibold flex items-center gap-1"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    <GitBranch className="w-3 h-3" />
                    <span>대상 Worktree</span>
                  </label>
                  <select
                    value={effectiveWorktreeTarget}
                    onChange={(e) => setWorktreeTarget(e.target.value)}
                    className="w-full h-9 px-2.5 rounded-xl text-xs focus:outline-none"
                    style={{
                      background: "var(--input-bg)",
                      border: "1px solid var(--input-border)",
                      color: "var(--text-primary)",
                    }}
                  >
                    <option value={NEW_WORKTREE_VALUE}>
                      ✨ 새 Worktree 생성
                    </option>
                    {worktrees.map((w) => (
                      <option key={w.path} value={w.path}>
                        {formatWorktreeOptionLabel(w.path, w.branch, w.is_main)}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {liveAiSessionInTarget && (
                <div
                  className="text-[11px] font-semibold px-3 py-1.5 rounded-xl"
                  style={{
                    background: "var(--ready-soft)",
                    border: "1px solid var(--ready-border)",
                    color: "var(--ready-fg)",
                  }}
                >
                  실행 중인 {liveAiSessionInTarget.agentLabel || "AI"} 세션에
                  백그라운드로 바로 전달됩니다 (터미널을 열지 않습니다)
                </div>
              )}

              <div className="space-y-1">
                <label
                  className="text-[11px] font-semibold block"
                  style={{ color: "var(--text-secondary)" }}
                >
                  작업 지시 (프롬프트)
                </label>
                <textarea
                  autoFocus
                  rows={4}
                  value={prompt}
                  onChange={(e) => setPrompt(e.target.value)}
                  onKeyDown={(e) => {
                    if (
                      (e.ctrlKey || e.metaKey) &&
                      e.key === "Enter" &&
                      !e.nativeEvent.isComposing
                    ) {
                      e.preventDefault();
                      void handleDispatch();
                    }
                  }}
                  placeholder="AI에게 시킬 작업을 입력하세요... (Ctrl+Enter로 즉시 출동)"
                  className="w-full p-3 rounded-xl text-xs focus:outline-none resize-none leading-relaxed"
                  style={{
                    background: "var(--input-bg)",
                    border: "1px solid var(--input-border)",
                    color: "var(--text-primary)",
                  }}
                />
              </div>

              {reviewFixContext && rerequestCandidates.length > 0 && (
                <div
                  className="rounded-xl px-3 py-2.5 space-y-2"
                  style={{
                    background: shouldAttachAutoRerequest
                      ? "var(--accent-soft)"
                      : "var(--input-bg)",
                    border: `1px solid ${
                      shouldAttachAutoRerequest
                        ? "var(--accent-border)"
                        : "var(--input-border)"
                    }`,
                  }}
                >
                  {rerequestCandidates.length === 1 ? (
                    <label className="flex items-center gap-2 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={selectedReviewerSet.has(
                          rerequestCandidates[0].reviewerId
                        )}
                        onChange={() =>
                          toggleRerequestReviewer(
                            rerequestCandidates[0].reviewerId
                          )
                        }
                        className="w-3.5 h-3.5 accent-[var(--accent)] cursor-pointer shrink-0"
                      />
                      <span
                        className="text-xs font-semibold"
                        style={{ color: "var(--text-primary)" }}
                      >
                        해당 수정 push 완료 후, 자동 재리뷰 요청
                      </span>
                      <span
                        className="text-[10.5px] font-mono-code ml-auto inline-flex items-center gap-1"
                        style={{ color: "var(--accent)" }}
                      >
                        <span>@{rerequestCandidates[0].reviewerId}</span>
                        {rerequestCandidates[0].modelTier && (
                          <span
                            className="px-1 py-0.2 rounded text-[9.5px] font-sans font-bold"
                            style={{
                              background:
                                REVIEW_MODEL_TIER_META[
                                  rerequestCandidates[0].modelTier
                                ].bg,
                              color:
                                REVIEW_MODEL_TIER_META[
                                  rerequestCandidates[0].modelTier
                                ].fg,
                            }}
                          >
                            {
                              REVIEW_MODEL_TIER_META[
                                rerequestCandidates[0].modelTier
                              ].shortLabel
                            }
                          </span>
                        )}
                      </span>
                    </label>
                  ) : (
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span
                            className="text-xs font-semibold"
                            style={{ color: "var(--text-primary)" }}
                          >
                            해당 수정 push 완료 후, 자동 재리뷰 요청
                          </span>
                          {selectedCandidates.length > 0 && (
                            <span
                              className="text-[10px] font-mono-code font-bold px-1.5 py-0.2 rounded-full"
                              style={{
                                background: "var(--card-bg)",
                                color: "var(--accent)",
                              }}
                            >
                              {selectedCandidates.length}명 선택
                            </span>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={toggleAllRerequestReviewers}
                          className="text-[10.5px] font-semibold cursor-pointer hover:underline shrink-0"
                          style={{ color: "var(--accent)" }}
                        >
                          {selectedCandidates.length ===
                          rerequestCandidates.length
                            ? "전체 해제"
                            : "전체 선택"}
                        </button>
                      </div>

                      <div className="flex flex-wrap gap-1.5">
                        {rerequestCandidates.map((cand) => {
                          const checked = selectedReviewerSet.has(
                            cand.reviewerId
                          );
                          const tierMeta = cand.modelTier
                            ? REVIEW_MODEL_TIER_META[cand.modelTier]
                            : null;
                          return (
                            <label
                              key={cand.reviewerId}
                              className="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg text-[11px] cursor-pointer select-none transition-colors"
                              style={{
                                background: checked
                                  ? "var(--card-bg)"
                                  : "var(--pill-bg)",
                                border: `1px solid ${
                                  checked
                                    ? "var(--accent-border)"
                                    : "var(--pill-border)"
                                }`,
                                color: "var(--text-primary)",
                              }}
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() =>
                                  toggleRerequestReviewer(cand.reviewerId)
                                }
                                className="w-3.5 h-3.5 accent-[var(--accent)] cursor-pointer shrink-0"
                              />
                              <span className="font-mono-code font-semibold">
                                @{cand.reviewerId}
                              </span>
                              {tierMeta && (
                                <span
                                  className="px-1 py-0.2 rounded text-[9.5px] font-bold"
                                  style={{
                                    background: tierMeta.bg,
                                    color: tierMeta.fg,
                                  }}
                                >
                                  {tierMeta.shortLabel}
                                </span>
                              )}
                              <span
                                className="text-[10px]"
                                style={{ color: "var(--text-muted)" }}
                              >
                                {candidateStatusKo(cand.status)}
                              </span>
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {shouldAttachAutoRerequest && (
                    <div className="space-y-1.5 pl-1">
                      <p
                        className="text-[11px] leading-snug"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        전송 시 프롬프트 끝에 <b>commit &amp; push</b> 지시문이
                        자동 추가되며, 원격 PR에 새 커밋이 push되면{" "}
                        <b>{selectedHandlesLabel}</b>에게 자동으로 재리뷰를
                        요청합니다. (push가 안 되면 카드/알림으로 안내하며 직접
                        push해도 자동 감지됩니다)
                      </p>
                      <button
                        type="button"
                        onClick={() =>
                          setShowHiddenPushPreview((prev) => !prev)
                        }
                        className="text-[10.5px] font-semibold underline cursor-pointer"
                        style={{ color: "var(--accent)" }}
                      >
                        {showHiddenPushPreview
                          ? "추가 지시문 숨기기"
                          : "끝에 추가될 숨겨진 지시문 보기"}
                      </button>
                      {showHiddenPushPreview && (
                        <div
                          className="rounded-lg px-2.5 py-1.5 text-[10.5px] font-mono-code leading-relaxed"
                          style={{
                            background: "var(--card-bg)",
                            border: "1px solid var(--divider)",
                            color: "var(--text-muted)",
                          }}
                        >
                          {buildHiddenPushPromptSuffix(
                            reviewFixContext.headBranch
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              <div className="flex items-center justify-between gap-2 pt-1">
                <span
                  className="text-[11px]"
                  style={{ color: "var(--text-faint)" }}
                >
                  Ctrl+Enter 전송 · 현재 화면 유지 (터미널 오픈 없음)
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={closeQuickDispatch}
                    className="jjdr-pill px-3.5 py-1.5 rounded-full text-xs font-semibold cursor-pointer"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    취소
                  </button>
                  <button
                    type="button"
                    disabled={busy || !prompt.trim()}
                    onClick={() => void handleDispatch()}
                    className="jjdr-primary-btn inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full text-xs font-bold cursor-pointer disabled:opacity-45"
                  >
                    <SendHorizontal className="w-3.5 h-3.5" />
                    <span>
                      {busy
                        ? "전달 중..."
                        : liveAiSessionInTarget
                        ? "AI에게 전달"
                        : "즉시 출동"}
                    </span>
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    );
  }
);
