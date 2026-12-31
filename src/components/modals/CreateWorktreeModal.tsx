import React, { useEffect, useState } from "react";
import { AlertTriangle, Check, Compass, GitBranch, GitBranchPlus, HardDrive, X, Zap } from "lucide-react";
import { useAppStore } from "../../store/useAppStore";
import { useFlowStore } from "../../store/useFlowStore";
import { useUiStore } from "../../store/useUiStore";
import { usePendingWorktreeCreateStore } from "../../store/pendingWorktreeCreateStore";
import type { MissionKind } from "../../types/domain";
import type { WorktreeTargetPreview } from "../../types/worktreeStorage";
import {
  createWorktreeAndLaunch,
  inspectGitRepo,
  listProjectWorktrees,
} from "../../services/tauriBridge";
import { previewWorktreeTarget } from "../../services/tauriWorktreeStorageBridge";
import { flowGetState } from "../../services/tauriFlowBridge";
import {
  formatStorageBytes,
  getDriveMediaBadgeMeta,
  getDriveMediaBadgeStyle,
  isCriticalDiskSpace,
  isLowDiskSpace,
} from "../../utils/worktreeStorage";
import { normalizePath } from "../../workers/dashboardLogic";
import {
  AGENT_OPTIONS,
  BRANCH_PREFIXES,
  formatEffectiveCommand,
} from "../../utils/agents";
import { normalizePrNumber } from "../../utils/missionDetector";
import { openFlowWorkspace } from "../../utils/flowWorkspace";
import {
  shouldAutoOpenCreatedFlowWorkspace,
  type FlowCreationLaunchSnapshot,
} from "../../utils/flowCreateAutoOpen";
import { cardKeyForSession } from "../../utils/worktreeSessions";
import { computeSessionReadyStamp } from "../../utils/sessionAck";
import { MissionOptionalTagBar } from "../shared/MissionBadges";

export const CreateWorktreeModal = React.memo(function CreateWorktreeModal() {
  const projectId = useUiStore((s) => s.createWorktreeProjectId);
  const setProjectId = useUiStore((s) => s.setCreateWorktreeProjectId);
  const showToast = useUiStore((s) => s.showToast);

  const project = useAppStore((s) =>
    projectId ? s.projects.find((p) => p.id === projectId) : undefined
  );
  const templates = useAppStore((s) => s.templates);
  const codexYoloMode = useAppStore(
    (s) => s.settings.codex_yolo_mode ?? "bypass"
  );

  const [branchName, setBranchName] = useState("");
  const [currentBranch, setCurrentBranch] = useState<string>("");
  const [localBranches, setLocalBranches] = useState<string[]>([]);
  const [overrideBase, setOverrideBase] = useState<string>("");
  const [showBasePicker, setShowBasePicker] = useState(false);

  const [worktreeMode, setWorktreeMode] = useState<"quick" | "flow">("quick");
  const [agentCmd, setAgentCmd] = useState("agy");
  const [autonomous, setAutonomous] = useState(true);
  const [customAgentMode, setCustomAgentMode] = useState(false);
  const [initialPrompt, setInitialPrompt] = useState("");
  const [missionKind, setMissionKind] = useState<MissionKind | null>(null);
  const [prNumberText, setPrNumberText] = useState("");
  const [targetPreview, setTargetPreview] =
    useState<WorktreeTargetPreview | null>(null);
  const [allowLowSpace, setAllowLowSpace] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!project) return;
    setWorktreeMode("quick");
    setBranchName("");
    setOverrideBase("");
    setShowBasePicker(false);
    setAutonomous(true);
    const defAgent = project.default_agent || "agy";
    setAgentCmd(defAgent);
    const isKnown =
      defAgent === "" ||
      AGENT_OPTIONS.some((a) => a.cmd === defAgent) ||
      templates.some((t) => t.name === defAgent);
    setCustomAgentMode(!isKnown);
    setInitialPrompt("");
    setMissionKind(null);
    setPrNumberText("");
    setTargetPreview(null);
    setAllowLowSpace(false);
    setError(null);

    void inspectGitRepo(project.repo_path)
      .then((info) => {
        setCurrentBranch(info.current_branch);
        setLocalBranches(info.branches);
      })
      .catch(() => {
        setCurrentBranch(project.default_branch || "HEAD");
        setLocalBranches([]);
      });
  }, [project, templates]);

  useEffect(() => {
    if (!projectId || !project) {
      setTargetPreview(null);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      void previewWorktreeTarget(project.id, branchName.trim() || "new-branch")
        .then((res) => {
          if (!cancelled) setTargetPreview(res);
        })
        .catch(() => {});
    }, 180);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [projectId, project, branchName]);

  if (!projectId || !project) return null;

  const criticalSpace = isCriticalDiskSpace(targetPreview?.storage);
  const lowSpace = isLowDiskSpace(targetPreview?.storage);
  const unmountedDrive =
    Boolean(targetPreview) &&
    !targetPreview?.storage &&
    (targetPreview?.warnings.length ?? 0) > 0;
  const previewBadge = targetPreview?.storage
    ? getDriveMediaBadgeMeta(
        targetPreview.storage.media_kind,
        targetPreview.storage.filesystem
      )
    : null;

  const applyPrefix = (prefix: string) => {
    const stripped = branchName.replace(/^(feat|fix|refactor|chore)\//, "");
    setBranchName(`${prefix}${stripped}`);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedBranch = branchName.trim();
    if (!trimmedBranch) {
      setError("Branch name is required.");
      return;
    }
    const isFlowMode = worktreeMode === "flow";

    const snapProjectId = project.id;
    const snapProjectName = project.name;
    const snapBase = overrideBase || undefined;
    const launchArgv = agentCmd.trim()
      ? agentCmd.trim().split(/\s+/)
      : undefined;
    const snapPrompt = isFlowMode ? undefined : initialPrompt.trim() || undefined;
    const snapAutonomous = autonomous;
    const snapMissionKind = missionKind;
    const snapPrNumber = normalizePrNumber(prNumberText);

    const uiBefore = useUiStore.getState();
    const launchedFromZenDispatch =
      uiBefore.viewMode === "zen" && uiBefore.zenModeTab === "dispatch";
    const launchSnapshot: FlowCreationLaunchSnapshot = {
      startedAtMs: Date.now(),
      viewMode: uiBefore.viewMode,
      zenModeTab: uiBefore.zenModeTab,
      selectedCardKey: uiBefore.selectedCardKey,
      attachedAddress: uiBefore.attachedAddress,
      lastTerminalSubmitAtMs: uiBefore.lastTerminalSubmit?.atMs ?? 0,
    };

    // Close modal IMMEDIATELY (0ms) so worktree creation + bootstrap + AI launch run in background
    setProjectId(null);
    if (uiBefore.collapsedProjects[snapProjectId]) {
      uiBefore.toggleProjectCollapsed(snapProjectId);
    }
    const requestId = usePendingWorktreeCreateStore.getState().startCreation({
      projectId: snapProjectId,
      branchName: trimmedBranch,
      baseBranch: snapBase || currentBranch || undefined,
      agentLabel: launchArgv?.[0],
      prNumber: snapPrNumber,
    });
    if (launchedFromZenDispatch && snapPrompt) {
      // First Task provided -> worker will launch straight into Running -> return to Zen Inbox
      uiBefore.returnToZenInbox();
    } else if (launchedFromZenDispatch) {
      uiBefore.setZenHiringState({
        projectId: snapProjectId,
        projectName: project.name,
        projectColor: project.color,
        branchName: trimmedBranch,
        startedAt: Date.now(),
      });
    }
    showToast(`Recruiting worker '${trimmedBranch}'...`, "info", 3000);

    void createWorktreeAndLaunch({
      project_id: snapProjectId,
      branch_name: trimmedBranch,
      base_branch: snapBase,
      launch_argv: launchArgv,
      initial_prompt: snapPrompt,
      autonomous: snapAutonomous,
      request_id: requestId,
      flow_enabled: isFlowMode,
      allow_low_space: allowLowSpace,
    })
      .then(async (res) => {
        const pendingStore = usePendingWorktreeCreateStore.getState();
        pendingStore.updatePhase(requestId, "syncing");
        const normWt = normalizePath(res.worktree_path);
        const appStore = useAppStore.getState();
        if (launchArgv && launchArgv.length > 0) {
          appStore.recordLastAgent(normWt, launchArgv);
        }
        if (snapMissionKind || snapPrNumber !== null) {
          const prevMeta = appStore.worktreeMeta[normWt];
          appStore.setWorktreeMeta(normWt, {
            ...prevMeta,
            mission_kind: snapMissionKind,
            pr_number: snapPrNumber,
          });
        }
        if (snapPrompt) {
          appStore.recordWorktreePromptMission(normWt, snapPrompt);
        }
        if (isFlowMode) {
          const loadedFlow = await flowGetState(res.worktree_path).catch(() => null);
          if (loadedFlow) {
            useFlowStore.getState().upsertFlow(res.worktree_path, loadedFlow);
          }
        }

        const updatedWts = await listProjectWorktrees(snapProjectId).catch(
          () => null
        );
        const latestStore = useAppStore.getState();
        if (updatedWts) {
          latestStore.setProjectWorktrees(snapProjectId, updatedWts);
        }
        // Pin newly created worktree to the top of its status priority bucket
        const prevOrder = latestStore.worktreeOrderByProject[snapProjectId] ?? [];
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

        const ui = useUiStore.getState();
        const isMatchingHiring =
          ui.zenHiringState?.projectId === snapProjectId &&
          ui.zenHiringState?.branchName === trimmedBranch;

        if (isFlowMode) {
          if (isMatchingHiring) ui.setZenHiringState(null);
          const resolvedBranch = res.branch_name || trimmedBranch;
          let hasActiveZenQuickCard = false;
          if (ui.viewMode === "zen" && ui.zenModeTab === "inbox") {
            const flowsMap = useFlowStore.getState().flowsByWorktree;
            const buckets = latestStore.computed.byBucket;
            const quickCandidates = [...buckets.needs_you, ...buckets.ready];
            hasActiveZenQuickCard = quickCandidates.some((sess) => {
              const sessNorm = normalizePath(sess.worktreePath);
              if (sessNorm && flowsMap[sessNorm]) return false;
              const ck = cardKeyForSession(sess);
              return ui.zenDismissedStamps[ck] !== computeSessionReadyStamp(sess);
            });
          }
          const decision = shouldAutoOpenCreatedFlowWorkspace({
            launch: launchSnapshot,
            ui,
            hasActiveZenQuickCard,
          });
          if (decision.shouldAutoOpen) {
            ui.showToast(
              `Flow Worktree '${resolvedBranch}' 준비 완료! 목표를 입력해 계획을 시작하세요.`,
              "success"
            );
            openFlowWorkspace({
              projectId: snapProjectId,
              projectName: snapProjectName,
              worktreePath: res.worktree_path,
              branch: resolvedBranch,
              address: res.terminal_address ?? null,
              stage: "plan",
              returnToZenInbox: ui.viewMode === "zen",
            });
          } else {
            ui.showToast(
              `Flow Worktree '${resolvedBranch}' 준비 완료`,
              "success",
              7000,
              {
                label: "Flow 열기",
                onClick: () => {
                  const latestFlow =
                    useFlowStore.getState().flowsByWorktree[normWt] ?? null;
                  if (!latestFlow) {
                    useUiStore
                      .getState()
                      .showToast(
                        "해당 Flow Worktree가 이미 종료되었거나 삭제되었습니다.",
                        "info",
                        2400
                      );
                    return;
                  }
                  openFlowWorkspace({
                    projectId: snapProjectId,
                    projectName: snapProjectName,
                    worktreePath: res.worktree_path,
                    branch: resolvedBranch,
                    address: res.terminal_address ?? null,
                    stage: latestFlow.current_stage,
                    returnToZenInbox: useUiStore.getState().viewMode === "zen",
                  });
                },
              }
            );
          }
        } else if (
          launchedFromZenDispatch &&
          !snapPrompt &&
          ui.viewMode === "zen" &&
          ui.zenModeTab === "dispatch"
        ) {
          ui.showToast(
            res.terminal_address
              ? `Worker '${res.branch_name}' hired & ready!`
              : `Worktree '${res.branch_name}' created`,
            "success"
          );
          const normWt = normalizePath(res.worktree_path);
          ui.landZenHiredWorker({
            cardKey: `wt::${snapProjectId}::${normWt}`,
            projectId: snapProjectId,
            worktreePath: res.worktree_path,
            branchName: res.branch_name || trimmedBranch,
            address: res.terminal_address ?? null,
          });
        } else {
          if (isMatchingHiring) ui.setZenHiringState(null);
          ui.showToast(
            res.terminal_address
              ? `Worker '${res.branch_name}' hired & ready!`
              : `Worktree '${res.branch_name}' created`,
            "success"
          );
          if (res.terminal_address && !ui.attachedAddress) {
            ui.setSelectedAddress(res.terminal_address);
          }
        }
      })
      .catch((err) => {
        usePendingWorktreeCreateStore
          .getState()
          .failCreation(requestId, String(err));
        const ui = useUiStore.getState();
        if (
          ui.zenHiringState?.projectId === snapProjectId &&
          ui.zenHiringState?.branchName === trimmedBranch
        ) {
          ui.setZenHiringState(null);
        }
        ui.showToast(
          `Failed to hire worker (${trimmedBranch}): ${String(err)}`,
          "error",
          6000
        );
      });
  };

  const chipStyle = (active: boolean): React.CSSProperties => ({
    background: active ? "var(--accent-soft)" : "var(--input-bg)",
    border: `1px solid ${active ? "var(--accent)" : "var(--input-border)"}`,
    color: active ? "var(--text-primary)" : "var(--text-secondary)",
  });

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ background: "var(--modal-overlay)" }}
    >
      <form
        onSubmit={handleSubmit}
        className="jjdr-modal w-full max-w-lg rounded-[22px] overflow-hidden"
      >
        <div
          className="px-5 py-4 flex items-center justify-between"
          style={{ borderBottom: "1px solid var(--divider)" }}
        >
          <div className="flex items-center gap-2">
            <GitBranchPlus
              className="w-4 h-4"
              style={{ color: "var(--accent)" }}
            />
            <h3
              className="text-sm font-bold"
              style={{ color: "var(--text-primary)" }}
            >
              New Worktree · {project.name}
            </h3>
          </div>
          <button
            type="button"
            onClick={() => setProjectId(null)}
            className="p-1.5 rounded-full hover:bg-black/10 cursor-pointer"
            style={{ color: "var(--text-muted)" }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 text-xs">
          {error && (
            <div
              className="p-3 rounded-2xl"
              style={{
                background: "var(--action-soft)",
                border: "1px solid var(--action-border)",
                color: "var(--action-fg)",
              }}
            >
              {error}
            </div>
          )}

          {/* Quick vs Flow 2-mode toggle */}
          <div
            className="grid grid-cols-2 gap-1.5 p-1 rounded-2xl"
            style={{
              background: "var(--input-bg)",
              border: "1px solid var(--input-border)",
            }}
          >
            <button
              type="button"
              onClick={() => setWorktreeMode("quick")}
              className="flex items-center justify-center gap-1.5 py-2 px-3 rounded-xl text-xs font-bold cursor-pointer transition-colors"
              style={
                worktreeMode === "quick"
                  ? {
                      background: "var(--card-bg)",
                      color: "var(--text-primary)",
                      border: "1px solid var(--card-border)",
                    }
                  : { color: "var(--text-muted)", border: "1px solid transparent" }
              }
            >
              <Zap className="w-3.5 h-3.5" style={{ color: "var(--warn-fg)" }} />
              <span>Quick (단발성)</span>
            </button>
            <button
              type="button"
              onClick={() => setWorktreeMode("flow")}
              className="flex items-center justify-center gap-1.5 py-2 px-3 rounded-xl text-xs font-bold cursor-pointer transition-colors"
              style={
                worktreeMode === "flow"
                  ? {
                      background: "var(--accent-soft)",
                      color: "var(--accent)",
                      border: "1px solid var(--accent-border)",
                    }
                  : { color: "var(--text-muted)", border: "1px solid transparent" }
              }
            >
              <Compass className="w-3.5 h-3.5" />
              <span>Flow (개발 절차)</span>
            </button>
          </div>

          {worktreeMode === "flow" && (
            <div
              className="px-3.5 py-2.5 rounded-2xl flex items-center justify-between gap-2 text-[11px]"
              style={{
                background: "var(--accent-soft)",
                border: "1px solid var(--accent-border)",
                color: "var(--text-secondary)",
              }}
            >
              <span>
                Worktree가 생성되면 좌측{" "}
                <strong style={{ color: "var(--text-primary)" }}>
                  Step 1 · 계획(Plan)
                </strong>{" "}
                화면이 열립니다 (다른 작업 중이면 방해 없이 백그라운드에서
                준비됩니다). 목표 입력 → 계획 승인 → 구현 → 리뷰 → PR까지
                단계별 1클릭 스킵이 가능합니다.
              </span>
              {project.build_policy === "ci_only" && (
                <span
                  className="px-2 py-0.5 rounded-full text-[10px] font-bold shrink-0"
                  style={{
                    background: "var(--card-bg)",
                    border: "1px solid var(--card-border)",
                    color: "var(--warn-fg)",
                  }}
                >
                  CI 의존
                </span>
              )}
            </div>
          )}

          {/* Auto-base indicator */}
          <div
            className="flex items-center justify-between gap-2 px-3.5 py-2 rounded-full"
            style={{
              background: "var(--input-bg)",
              border: "1px solid var(--input-border)",
            }}
          >
            <div
              className="flex items-center gap-1.5 text-[11px] min-w-0"
              style={{ color: "var(--text-secondary)" }}
            >
              <GitBranch
                className="w-3.5 h-3.5 shrink-0"
                style={{ color: "var(--ready-fg)" }}
              />
              <span>Base:</span>
              <span
                className="font-mono-code font-bold truncate"
                style={{ color: "var(--text-primary)" }}
              >
                {overrideBase ||
                  `${currentBranch || "current branch"} (current)`}
              </span>
            </div>
            {localBranches.length > 1 && (
              <button
                type="button"
                onClick={() => setShowBasePicker((v) => !v)}
                className="text-[11px] font-semibold hover:underline shrink-0 cursor-pointer"
                style={{ color: "var(--accent)" }}
              >
                {showBasePicker ? "Hide" : "Change"}
              </button>
            )}
          </div>

          {showBasePicker && (
            <select
              value={overrideBase}
              onChange={(e) => setOverrideBase(e.target.value)}
              className="jjdr-input w-full px-3.5 py-2 rounded-full font-mono-code"
            >
              <option value="">
                Current branch ({currentBranch || "HEAD"})
              </option>
              {localBranches.map((b) => (
                <option key={b} value={b}>
                  {b}
                </option>
              ))}
            </select>
          )}

          {/* Branch name + quick prefix pills */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label
                className="font-semibold"
                style={{ color: "var(--text-secondary)" }}
              >
                New Branch Name *
              </label>
              <div className="flex items-center gap-1">
                {BRANCH_PREFIXES.map((p) => (
                  <button
                    key={p}
                    type="button"
                    onClick={() => applyPrefix(p)}
                    className="jjdr-pill px-2 py-0.5 rounded-full text-[10px] font-mono-code cursor-pointer"
                    style={{ color: "var(--text-muted)" }}
                  >
                    {p}
                  </button>
                ))}
              </div>
            </div>
            <input
              type="text"
              autoFocus
              value={branchName}
              onChange={(e) => setBranchName(e.target.value)}
              placeholder="feat/fast-search"
              className="jjdr-input w-full px-3.5 py-2.5 rounded-full font-mono-code text-sm"
            />
          </div>

          {/* Ultra-slim collapsible optional mission tag (defaults to Zero-Input auto detection) */}
          <MissionOptionalTagBar
            key={project.id}
            kind={missionKind}
            prNumberText={prNumberText}
            onKindChange={setMissionKind}
            onPrNumberChange={setPrNumberText}
          />

          {/* Choice-first AI CLI picker */}
          <div>
            <label
              className="block mb-1.5 font-semibold"
              style={{ color: "var(--text-secondary)" }}
            >
              AI CLI to Launch
            </label>
            <div className="flex flex-wrap gap-1.5">
              {AGENT_OPTIONS.map((a) => {
                const active = !customAgentMode && agentCmd === a.cmd;
                return (
                  <button
                    key={a.id}
                    type="button"
                    onClick={() => {
                      setCustomAgentMode(false);
                      setAgentCmd(a.cmd);
                    }}
                    style={chipStyle(active)}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full text-xs font-medium cursor-pointer"
                  >
                    {active && <Check className="w-3 h-3" />}
                    {a.label}
                  </button>
                );
              })}

              {templates.map((tpl) => {
                const active = !customAgentMode && agentCmd === tpl.name;
                return (
                  <button
                    key={tpl.name}
                    type="button"
                    onClick={() => {
                      setCustomAgentMode(false);
                      setAgentCmd(tpl.name);
                    }}
                    title={tpl.description}
                    style={chipStyle(active)}
                    className="px-3 py-1.5 rounded-full text-xs cursor-pointer"
                  >
                    tpl:{tpl.name}
                  </button>
                );
              })}

              <button
                type="button"
                onClick={() => {
                  setCustomAgentMode(false);
                  setAgentCmd("");
                }}
                style={chipStyle(!customAgentMode && agentCmd === "")}
                className="px-3 py-1.5 rounded-full text-xs cursor-pointer"
              >
                No AI (Worktree Only)
              </button>

              <button
                type="button"
                onClick={() => setCustomAgentMode(true)}
                style={chipStyle(customAgentMode)}
                className="px-3 py-1.5 rounded-full text-xs cursor-pointer"
              >
                Custom…
              </button>
            </div>

            {customAgentMode && (
              <input
                type="text"
                value={agentCmd}
                onChange={(e) => setAgentCmd(e.target.value)}
                placeholder="Custom command (e.g. agy --mode auto)"
                className="jjdr-input mt-2 w-full px-3.5 py-2 rounded-full font-mono-code"
              />
            )}
          </div>

          {/* Autonomous (YOLO) mode toggle */}
          {agentCmd.trim() !== "" && (
            <div className="space-y-3">
              <div
                className="flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-2xl"
                style={{
                  background: "var(--input-bg)",
                  border: "1px solid var(--input-border)",
                }}
              >
                <div className="min-w-0">
                  <div
                    className="flex items-center gap-1.5 text-xs font-semibold"
                    style={{ color: "var(--text-primary)" }}
                  >
                    <Zap
                      className="w-3.5 h-3.5"
                      style={{ color: "var(--warn-fg)" }}
                    />
                    <span>Autonomous Mode (Auto-Approve)</span>
                  </div>
                  <div
                    className="mt-0.5 text-[10px] font-mono-code truncate"
                    style={{ color: "var(--text-muted)" }}
                  >
                    $ {formatEffectiveCommand(agentCmd, autonomous, codexYoloMode)}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setAutonomous((v) => !v)}
                  className="px-3 py-1 rounded-full text-[11px] font-semibold shrink-0 cursor-pointer"
                  style={
                    autonomous
                      ? {
                          background: "var(--warn-soft)",
                          border: "1px solid var(--warn-border)",
                          color: "var(--warn-fg)",
                        }
                      : {
                          background: "var(--pill-bg)",
                          border: "1px solid var(--pill-border)",
                          color: "var(--text-muted)",
                        }
                  }
                >
                  {autonomous ? "ON (YOLO)" : "OFF (Ask)"}
                </button>
              </div>

              {worktreeMode === "quick" && (
                <div>
                  <label
                    className="block mb-1.5 font-semibold"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    First Task (optional)
                  </label>
                  <textarea
                    rows={2}
                    value={initialPrompt}
                    onChange={(e) => setInitialPrompt(e.target.value)}
                    placeholder="Leave blank to open interactive CLI immediately..."
                    className="jjdr-input w-full px-3.5 py-2.5 rounded-2xl resize-none"
                  />
                </div>
              )}
            </div>
          )}
          {targetPreview && (
            <div
              className="rounded-2xl px-3 py-2 space-y-1.5 text-[11px]"
              style={{
                background:
                  criticalSpace || unmountedDrive
                    ? "var(--action-soft)"
                    : lowSpace
                    ? "var(--warn-soft)"
                    : "var(--input-bg)",
                border: `1px solid ${
                  criticalSpace || unmountedDrive
                    ? "var(--action-border)"
                    : lowSpace
                    ? "var(--warn-border)"
                    : "var(--input-border)"
                }`,
              }}
            >
              <div className="flex items-center justify-between gap-2 min-w-0">
                <div className="flex items-center gap-1.5 min-w-0">
                  <HardDrive
                    className="w-3.5 h-3.5 shrink-0"
                    style={{ color: "var(--accent)" }}
                  />
                  <span
                    className="font-mono-code truncate"
                    title={targetPreview.resolved_dir}
                    style={{ color: "var(--text-primary)" }}
                  >
                    {targetPreview.resolved_dir}
                  </span>
                </div>
                {previewBadge && targetPreview.storage && (
                  <div className="flex items-center gap-1.5 shrink-0">
                    <span
                      className="px-2 py-0.5 rounded-full text-[10px] font-bold"
                      style={getDriveMediaBadgeStyle(previewBadge.tone)}
                    >
                      {previewBadge.shortLabel}
                    </span>
                    <span
                      className="text-[10.5px] font-mono-code tabular-nums"
                      style={{
                        color: lowSpace
                          ? "var(--warn-fg)"
                          : "var(--text-muted)",
                      }}
                    >
                      {formatStorageBytes(targetPreview.storage.free_bytes)}
                    </span>
                  </div>
                )}
              </div>

              {targetPreview.warnings.length > 0 && (
                <div className="space-y-1">
                  {targetPreview.warnings.map((w, idx) => (
                    <div
                      key={idx}
                      className="flex items-start gap-1.5 text-[10.5px]"
                      style={{
                        color:
                          criticalSpace || unmountedDrive
                            ? "var(--action-fg)"
                            : "var(--warn-fg)",
                      }}
                    >
                      <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                      <span>{w}</span>
                    </div>
                  ))}
                </div>
              )}

              {criticalSpace && (
                <label
                  className="flex items-center gap-2 pt-0.5 cursor-pointer text-[10.5px] font-semibold"
                  style={{ color: "var(--action-fg)" }}
                >
                  <input
                    type="checkbox"
                    checked={allowLowSpace}
                    onChange={(e) => setAllowLowSpace(e.target.checked)}
                  />
                  <span>여유 공간 3 GB 미만임을 확인했으며 계속 생성합니다</span>
                </label>
              )}
            </div>
          )}
        </div>

        <div
          className="px-5 py-3.5 flex justify-end gap-2"
          style={{
            background: "var(--modal-footer)",
            borderTop: "1px solid var(--divider)",
          }}
        >
          <button
            type="button"
            onClick={() => setProjectId(null)}
            className="px-4 py-1.5 rounded-full text-xs cursor-pointer"
            style={{ color: "var(--text-muted)" }}
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={!branchName.trim() || (criticalSpace && !allowLowSpace)}
            className="jjdr-primary-btn px-4 py-1.5 rounded-full text-xs font-semibold disabled:opacity-40 cursor-pointer"
          >
            {worktreeMode === "flow" ? "Flow Worktree 생성" : "Create & Launch"}
          </button>
        </div>
      </form>
    </div>
  );
});
