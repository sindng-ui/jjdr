import React from "react";
import { WorktreeStorageSettingsSection } from "./WorktreeStorageSettingsSection";
import type { AppSettings } from "../../../types/domain";

interface WorktreeStorageSettingsTabProps {
  draft: AppSettings;
  onChangeDraft: (updater: (prev: AppSettings) => AppSettings) => void;
}

export const WorktreeStorageSettingsTab = React.memo(
  function WorktreeStorageSettingsTab({
    draft,
    onChangeDraft,
  }: WorktreeStorageSettingsTabProps) {
    return (
      <div className="space-y-5">
        <WorktreeStorageSettingsSection
          worktreeRootDir={draft.worktree_root_dir ?? ""}
          applyAutoReview={draft.worktree_root_apply_to_auto_review ?? true}
          hddLowIoMode={draft.hdd_low_io_mode ?? true}
          onChangeDraft={onChangeDraft}
          showTopDivider={false}
        />
      </div>
    );
  }
);
