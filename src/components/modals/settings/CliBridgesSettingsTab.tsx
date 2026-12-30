import React from "react";
import { GeminiBridgeSettingsSection } from "../GeminiBridgeSettingsSection";

export const CliBridgesSettingsTab = React.memo(
  function CliBridgesSettingsTab() {
    return (
      <div className="space-y-5">
        <GeminiBridgeSettingsSection showTopDivider={false} />
      </div>
    );
  }
);
