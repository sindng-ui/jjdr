import React, { useMemo } from "react";
import { Settings2 } from "lucide-react";
import type { FlowPresetId, FlowState } from "../../types/flow";
import { FLOW_PRESET_META } from "../../utils/flowMachine";
import {
  getEffectiveFlowPipeline,
  getFlowPresetDescriptor,
  getFlowStageDescriptor,
} from "../../utils/flowRegistry";

export interface FlowPresetLiveRailProps {
  flow: Pick<FlowState, "pipeline" | "custom_stages">;
  preset: FlowPresetId;
  busy?: boolean;
  onOpenPipelineConfig?: () => void;
}

const SKIPPED_BAR_STYLE: React.CSSProperties = {
  height: "2px",
  borderBottom: "1.5px dashed var(--text-faint)",
  opacity: 0.55,
};

const FIRST_BAR_STYLE: React.CSSProperties = {
  background: "var(--accent)",
};

const UPCOMING_BAR_STYLE: React.CSSProperties = {
  background: "var(--accent-border)",
  opacity: 0.7,
};

/**
 * Slim live preset preview rail rendered beneath the preset segmented control
 * in `FlowPlanGoalCard`. Dynamically reflects preset skips (including custom
 * stages with `skip_in_hotfix !== false`) as dashed/struck segments.
 * Zero-Blur, `React.memo`.
 */
export const FlowPresetLiveRail = React.memo(function FlowPresetLiveRail({
  flow,
  preset,
  busy = false,
  onOpenPipelineConfig,
}: FlowPresetLiveRailProps) {
  const { items, activeCount, gridStyle } = useMemo(() => {
    const pipeline = getEffectiveFlowPipeline(flow);
    const skippedByPreset = getFlowPresetDescriptor(preset).skippedStages;
    const isHotfix = preset === "hotfix";
    const customMap =
      isHotfix && flow.custom_stages?.length
        ? new Map(flow.custom_stages.map((c) => [c.id, c]))
        : null;

    let active = 0;
    const resolved = pipeline.map((stage) => {
      const customSpec = customMap?.get(stage);
      const isSkipped =
        skippedByPreset.includes(stage) ||
        Boolean(customSpec && customSpec.skip_in_hotfix !== false);
      if (!isSkipped) active += 1;
      return {
        stage,
        shortLabel: getFlowStageDescriptor(stage, flow).shortLabel,
        isSkipped,
      };
    });

    return {
      items: resolved,
      activeCount: active,
      gridStyle: {
        gridTemplateColumns: `repeat(${Math.max(1, resolved.length)}, minmax(0, 1fr))`,
      } as React.CSSProperties,
    };
  }, [flow, preset]);

  const presetDesc = FLOW_PRESET_META[preset].description;

  return (
    <div className="mt-0.5 flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2 text-[11px]">
        <span
          className="truncate"
          style={{ color: "var(--text-faint)" }}
          title={presetDesc}
        >
          {presetDesc}
        </span>
        {onOpenPipelineConfig && (
          <button
            type="button"
            disabled={busy}
            onClick={onOpenPipelineConfig}
            className="inline-flex items-center gap-1 text-[10.5px] font-semibold cursor-pointer hover:underline disabled:opacity-40 shrink-0"
            style={{ color: "var(--accent)" }}
            title="프로젝트별 Flow 단계 및 스킬 체인 설정"
          >
            <Settings2 className="w-3 h-3 shrink-0" />
            <span className="tabular-nums">
              단계·스킬 ({activeCount}/{items.length})
            </span>
          </button>
        )}
      </div>

      <div
        data-flow-preset-live-rail="true"
        className="grid gap-1 pt-0.5"
        style={gridStyle}
      >
        {items.map((item, idx) => {
          const isFirst = idx === 0 && !item.isSkipped;
          return (
            <div key={item.stage} className="flex flex-col gap-1 min-w-0">
              {item.isSkipped ? (
                <span className="block w-full" style={SKIPPED_BAR_STYLE} />
              ) : (
                <span
                  className="block h-[3px] w-full rounded-full"
                  style={isFirst ? FIRST_BAR_STYLE : UPCOMING_BAR_STYLE}
                />
              )}
              <span
                className={`text-[10px] truncate ${
                  item.isSkipped
                    ? "line-through opacity-50"
                    : isFirst
                    ? "font-bold"
                    : "font-medium"
                }`}
                style={{
                  color: item.isSkipped
                    ? "var(--text-faint)"
                    : isFirst
                    ? "var(--accent)"
                    : "var(--text-secondary)",
                }}
                title={
                  item.isSkipped
                    ? `${item.shortLabel} (프리셋에서 스킵)`
                    : item.shortLabel
                }
              >
                {item.shortLabel}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
});
