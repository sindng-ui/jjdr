import React from "react";
import { useAppStore } from "../../store/useAppStore";
import {
  extractLiveActivityDetail,
  type LiveActivityStage,
} from "../../utils/liveDigest";
import {
  selectSessionLiveDigestFromState,
  selectSessionLiveDigestStageFromState,
  type ZenStructuralBucketKey,
} from "../../utils/zenBucketSelectors";
import { LiveDigestLine } from "./LiveDigestLine";

interface ZenSessionLiveDigestProps {
  address: string;
  bucket?: ZenStructuralBucketKey;
  initialDigest: string | null | undefined;
  initialStage: LiveActivityStage | null | undefined;
  fallbackPreviewLines: string[];
  statusMsg?: string | null;
  fallbackText?: string;
  prefix?: string;
  surface?: "default" | "scenic";
  className?: string;
  textClassName?: string;
}

/**
 * Atomic leaf subscriber for a single session's live activity digest.
 * Subscribes only to primitive `liveDigest`/`liveDigestStage` values so 280ms
 * preview ticks re-render only this 1-line span when the digest text changes,
 * leaving parent Zen views/lists completely untouched.
 */
export const ZenSessionLiveDigest = React.memo(function ZenSessionLiveDigest({
  address,
  bucket = "running",
  initialDigest,
  initialStage,
  fallbackPreviewLines,
  statusMsg,
  fallbackText = "Working...",
  prefix,
  surface = "default",
  className = "",
  textClassName = "",
}: ZenSessionLiveDigestProps) {
  const liveDigest = useAppStore((s) =>
    selectSessionLiveDigestFromState(s.computed, bucket, address)
  );
  const liveStage = useAppStore((s) =>
    selectSessionLiveDigestStageFromState(s.computed, bucket, address)
  );

  const hasLiveDigest = liveDigest !== undefined;
  const hasInitialDigest = initialDigest !== undefined;
  const fallbackActivity =
    !hasLiveDigest && !hasInitialDigest
      ? extractLiveActivityDetail(fallbackPreviewLines, statusMsg)
      : null;

  const digest = hasLiveDigest
    ? liveDigest
    : hasInitialDigest
    ? initialDigest
    : fallbackActivity?.digest ?? null;
  const stage = hasLiveDigest
    ? liveStage ?? null
    : hasInitialDigest
    ? initialStage ?? null
    : fallbackActivity?.stage ?? null;

  return (
    <LiveDigestLine
      digest={digest}
      stage={stage}
      fallbackText={fallbackText}
      prefix={prefix}
      surface={surface}
      className={className}
      textClassName={textClassName}
    />
  );
});
