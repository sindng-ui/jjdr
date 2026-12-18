import React from "react";
import { ExternalLink, GitPullRequest } from "lucide-react";
import type { MyAuthoredOpenPr } from "../../types/domain";
import { openExternalUrl } from "../../services/tauriBridge";
import { formatCompactElapsed } from "../../utils/format";
import type { RunningPrWorktreeMatch } from "../../utils/prWorkingStatus";
import { PrWorkingSpinnerBadge } from "../shared/PrWorkingSpinnerBadge";

interface ZenMyOpenPrCardProps {
  pr: MyAuthoredOpenPr;
  nowMs?: number;
  workingMatch?: RunningPrWorktreeMatch | null;
  onOpenWorkingTerminal?: (match: RunningPrWorktreeMatch) => void;
}

export const ZenMyOpenPrCard = React.memo(function ZenMyOpenPrCard({
  pr,
  nowMs,
  workingMatch = null,
  onOpenWorkingTerminal,
}: ZenMyOpenPrCardProps) {
  const effectiveNowMs = nowMs && nowMs > 0 ? nowMs : Date.now();
  const updatedElapsed =
    pr.updated_ms > 0
      ? formatCompactElapsed(effectiveNowMs - pr.updated_ms)
      : "";

  return (
    <div
      className="rounded-2xl p-3 flex items-start justify-between gap-2"
      style={{
        background: "var(--card-bg)",
        border: "1px solid var(--card-border)",
      }}
    >
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5 flex-wrap">
          <span
            className="inline-flex items-center gap-1 text-[10.5px] font-mono-code font-bold px-2 py-0.5 rounded-full"
            style={{
              background: "var(--pill-bg)",
              color: "var(--text-secondary)",
            }}
          >
            <GitPullRequest className="w-3 h-3" />
            PR #{pr.pr_number}
          </span>
          <span
            className="text-[10px] font-semibold px-1.5 py-0.5 rounded-full"
            style={{
              background: "var(--pill-bg)",
              color: "var(--text-faint)",
            }}
          >
            미요청
          </span>
          {workingMatch && (
            <PrWorkingSpinnerBadge
              match={workingMatch}
              variant="pill"
              onOpenTerminal={onOpenWorkingTerminal}
            />
          )}
          {updatedElapsed && (
            <span
              className="text-[10px] font-mono-code"
              style={{ color: "var(--text-faint)" }}
              title={`최근 업데이트 ${updatedElapsed} 전`}
            >
              · {updatedElapsed}
            </span>
          )}
        </div>
        <div
          className="text-xs font-bold mt-1 truncate"
          style={{ color: "var(--text-primary)" }}
          title={pr.pr_title}
        >
          {pr.pr_title || `PR #${pr.pr_number}`}
        </div>
        <div
          className="text-[10.5px] font-mono-code truncate"
          style={{ color: "var(--text-faint)" }}
        >
          {pr.head_branch}
        </div>
      </div>

      {pr.pr_url && (
        <button
          type="button"
          onClick={() => void openExternalUrl(pr.pr_url)}
          title="GitHub에서 PR 열기"
          className="jjdr-pill p-1.5 rounded-full cursor-pointer shrink-0"
          style={{ color: "var(--text-secondary)" }}
        >
          <ExternalLink className="w-3 h-3" />
        </button>
      )}
    </div>
  );
});
