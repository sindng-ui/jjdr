import { invoke } from "@tauri-apps/api/core";
import type { AutoApproveScope, AutoApproveStatus } from "../types/domain";

export const setAutoApproveScope = (
  scope: AutoApproveScope
): Promise<AutoApproveStatus> =>
  invoke<AutoApproveStatus>("set_auto_approve_scope", { scope });
