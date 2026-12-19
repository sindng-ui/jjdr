import React, { useMemo } from "react";
import { ArrowLeft } from "lucide-react";
import type {
  MatrixProjectLane,
  ProjectConfig,
  TerminalInfo,
} from "../../types/domain";
import type { ZenHiredSoloState } from "../../store/useUiStore";
import type { ZenCardStyle } from "../../utils/zenQueue";
import {
  buildFallbackHiredWorker,
  type ZenDispatchWorker,
} from "../../utils/zenDispatch";
import type { CosmosProjectCluster } from "../../utils/zenDispatchCosmos";
import { isPlainShellTerminal, normalizePath } from "../../workers/dashboardLogic";
import { ZenWorkerCard } from "./ZenWorkerCard";

export function resolveSoloHiredWorker(params: {
  hiredSolo: ZenHiredSoloState | null;
  activeCluster: CosmosProjectCluster | null;
  selectedLane: MatrixProjectLane | null;
  projects: readonly ProjectConfig[];
  soloTerminal: TerminalInfo | null;
}): ZenDispatchWorker | null {
  const { hiredSolo, activeCluster, selectedLane, projects, soloTerminal } = params;
  if (!hiredSolo) return null;
  const fromCluster = activeCluster?.nodes.find(
    (n) => n.cardKey === hiredSolo.cardKey
  )?.worker;
  if (fromCluster) return fromCluster;
  const normSolo = normalizePath(hiredSolo.worktreePath);
  const laneCell = selectedLane?.cells.find(
    (c) => normalizePath(c.worktree.path) === normSolo
  );
  const proj =
    selectedLane?.project ??
    projects.find((p) => p.id === hiredSolo.projectId) ??
    null;
  if (!proj) return null;
  if (laneCell) {
    const ai =
      laneCell.sessions.find(
        (s) => s.terminal.state === "live" && !isPlainShellTerminal(s.terminal)
      ) ?? null;
    return {
      cardKey: hiredSolo.cardKey,
      normWtPath: normSolo,
      project: proj,
      worktree: laneCell.worktree,
      sessions: laneCell.sessions,
      aiSession: ai,
      tier: ai ? 0 : 1,
      readiness: ai ? "fresh" : "dormant",
      mruMs: Date.now(),
    };
  }
  return buildFallbackHiredWorker({
    project: proj,
    worktreePath: hiredSolo.worktreePath,
    branchName: hiredSolo.branchName,
    address: hiredSolo.address,
    terminal: soloTerminal,
  });
}

interface ZenDispatchSoloRevealProps {
  worker: ZenDispatchWorker;
  styleMode: ZenCardStyle;
  isLaunching: boolean;
  stampLabel: string | null;
  thumpActive: boolean;
  launchingAi: boolean;
  awaitingHireConfirm: boolean;
  awaitingTrustSetup: boolean;
  floatNotice: { id: number; text: string; color: string } | null;
  onBackToDispatch: () => void;
  onConfirmHire: () => void;
  onWakeAi: () => void;
  onEdit: () => void;
  onDiff: () => void;
  onTeardown?: () => void;
}

const NOOP = () => {};

/** Preserved solo reveal card with `HIRED!` stamp for newly created Zen worktrees. */
export const ZenDispatchSoloReveal = React.memo(function ZenDispatchSoloReveal({
  worker,
  styleMode,
  isLaunching,
  stampLabel,
  thumpActive,
  launchingAi,
  awaitingHireConfirm,
  awaitingTrustSetup,
  floatNotice,
  onBackToDispatch,
  onConfirmHire,
  onWakeAi,
  onEdit,
  onDiff,
  onTeardown,
}: ZenDispatchSoloRevealProps) {
  const soloDeck = useMemo(() => [worker], [worker]);

  return (
    <div className="flex-1 min-h-0 flex flex-col relative">
      <div className="flex items-center justify-between gap-2 pt-3 shrink-0 select-none">
        <button
          type="button"
          onClick={onBackToDispatch}
          className="jjdr-pill inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-medium cursor-pointer"
          style={{ color: "var(--text-secondary)" }}
        >
          <ArrowLeft className="w-3 h-3" />
          <span>Dispatch로 돌아가기</span>
        </button>
      </div>

      <div className="flex-1 min-h-0 flex items-center justify-center relative">
        {floatNotice && (
          <div
            key={floatNotice.id}
            className="zen-float-pop pointer-events-none absolute top-4 right-10 z-30 font-mono-code text-sm font-black"
            style={{ color: floatNotice.color }}
          >
            {floatNotice.text}
          </div>
        )}
        <div className="w-full max-w-lg flex justify-center">
          <ZenWorkerCard
            key={worker.cardKey}
            worker={worker}
            styleMode={styleMode}
            index={0}
            total={1}
            deckWorkers={soloDeck}
            enterAnimClass={
              isLaunching
                ? ""
                : styleMode === "desk_stamp"
                ? "zen-anim-drop"
                : "zen-anim-rise"
            }
            exitAnimClass=""
            stampLabel={stampLabel}
            thumpActive={thumpActive}
            launchingAi={launchingAi}
            soloMode
            awaitingHireConfirm={awaitingHireConfirm}
            awaitingTrustSetup={awaitingTrustSetup}
            onConfirmHire={onConfirmHire}
            onWakeAi={onWakeAi}
            onPrevWorker={NOOP}
            onNextWorker={NOOP}
            onJumpToIndex={NOOP}
            onEditCard={onEdit}
            onOpenDiff={onDiff}
            onTeardown={onTeardown}
          />
        </div>
      </div>
    </div>
  );
});
