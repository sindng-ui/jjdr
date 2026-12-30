import React from "react";
import { UpdateSettingsSection } from "../UpdateSettingsSection";
import { SessionMaintenanceSection } from "./SessionMaintenanceSection";

export const SystemUpdatesSettingsTab = React.memo(
  function SystemUpdatesSettingsTab() {
    return (
      <div className="space-y-5">
        <UpdateSettingsSection showTopDivider={false} />
        <SessionMaintenanceSection />
      </div>
    );
  }
);
