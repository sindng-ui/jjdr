export type WorktreeRootMode = "global" | "repo_sibling" | "custom";

export type DriveMediaKind =
  | "dev_drive"
  | "ssd"
  | "hdd"
  | "network"
  | "unknown";

export interface VolumeStorageInfo {
  drive_root: string;
  filesystem: string;
  media_kind: DriveMediaKind;
  is_dev_drive: boolean;
  is_hdd: boolean;
  free_bytes: number;
  total_bytes: number;
  trash_dir_count: number;
}

export interface WorktreeRootValidation {
  ok: boolean;
  normalized_path: string;
  error?: string | null;
  warnings: string[];
  storage?: VolumeStorageInfo | null;
}

export interface WorktreeTargetPreview {
  resolved_dir: string;
  uses_custom_root: boolean;
  cross_drive: boolean;
  warnings: string[];
  storage?: VolumeStorageInfo | null;
}

export interface ProjectsStorageSnapshot {
  global_root?: VolumeStorageInfo | null;
  by_project_id: Record<string, VolumeStorageInfo>;
}

export interface WorktreeTrashCleanupResult {
  removed_count: number;
  remaining_count: number;
  scanned_roots: string[];
}
