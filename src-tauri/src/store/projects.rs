use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::{Mutex, RwLock};
use tracing::warn;

use crate::flow::FlowCustomStageSpec;
use crate::git::bootstrap::BootstrapConfig;
use crate::herdr::client::HerdrClient;
use crate::herdr::types::{DocGetResult, DocSetResult};
use crate::store::team_settings::TeamOrchestrationSettings;

const DOC_PROJECTS_KEY: &str = "jjdr.projects.v1";
const DOC_UI_STATE_KEY: &str = "jjdr.ui_state.v1";
const DOC_SETTINGS_KEY: &str = "jjdr.settings.v1";

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ProjectConfig {
    pub id: String,
    pub name: String,
    pub repo_path: String,
    pub color: String,
    #[serde(default)]
    pub default_branch: String,
    #[serde(default)]
    pub default_agent: String,
    #[serde(default)]
    pub verify_command: Option<String>,
    #[serde(default)]
    pub build_policy: Option<String>,
    #[serde(default)]
    pub flow_context_docs: Vec<String>,
    #[serde(default)]
    pub flow_plan_skill: Option<String>,
    #[serde(default)]
    pub flow_review_skill: Option<String>,
    #[serde(default)]
    pub flow_pipeline: Vec<String>,
    #[serde(default)]
    pub flow_custom_stages: Vec<FlowCustomStageSpec>,
    #[serde(default)]
    pub flow_stage_skills: HashMap<String, String>,
    #[serde(default)]
    pub flow_skill_chain_mode: Option<String>,
    #[serde(default)]
    pub bootstrap: BootstrapConfig,
    #[serde(default)]
    pub group: String,
    #[serde(default)]
    pub worktree_root_mode: Option<String>,
    #[serde(default)]
    pub worktree_root_override: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct WorktreeCardMeta {
    #[serde(default)]
    pub display_name: Option<String>,
    #[serde(default)]
    pub note: Option<String>,
    #[serde(default)]
    pub mission_kind: Option<String>,
    #[serde(default)]
    pub pr_number: Option<u32>,
    #[serde(default)]
    pub pr_url: Option<String>,
    #[serde(default)]
    pub pr_badge_hidden: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct PersistedUiState {
    #[serde(default)]
    pub view_mode: String,
    #[serde(default)]
    pub selected_terminal: Option<String>,
    #[serde(default)]
    pub attached_terminal: Option<String>,
    #[serde(default)]
    pub active_group: String,
    /// Map of terminal address -> last acknowledged turn number
    #[serde(default)]
    pub ack_turns: HashMap<String, u64>,
    /// Map of terminal address -> last acknowledged snapshot (persists ack for turn==0 / Gemini)
    #[serde(default)]
    pub acked_snapshots: HashMap<String, serde_json::Value>,
    /// Map of terminal address -> queued follow-up prompts waiting for `done`
    #[serde(default)]
    pub queued_prompts: HashMap<String, Vec<String>>,
    /// Map of worktree normalized path -> last agent command for quick resume after reboot
    #[serde(default)]
    pub last_agent_by_worktree: HashMap<String, Vec<String>>,
    /// User-adjusted right terminal drawer width in pixels
    #[serde(default)]
    pub terminal_width_px: Option<u32>,
    /// Custom display name / note per normalized worktree path
    #[serde(default)]
    pub worktree_meta: HashMap<String, WorktreeCardMeta>,
    /// Custom worktree card ordering per project id (normalized worktree paths)
    #[serde(default)]
    pub worktree_order_by_project: HashMap<String, Vec<String>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PromptPreset {
    pub id: String,
    pub label: String,
    pub prompt: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ShellFavoritePath {
    pub id: String,
    pub label: String,
    pub path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppSettings {
    #[serde(default = "default_theme")]
    pub theme: String,
    #[serde(default = "default_app_mode")]
    pub app_mode: String,
    #[serde(default = "default_radar_density")]
    pub radar_density: String,
    #[serde(default = "default_root_card_mode")]
    pub root_card_mode: String,
    #[serde(default = "default_stuck_minutes")]
    pub stuck_minutes: u64,
    #[serde(default)]
    pub notify_on_blocked: bool,
    #[serde(default)]
    pub notify_on_done: bool,
    #[serde(default = "default_true")]
    pub show_merge_overlap: bool,
    #[serde(default)]
    pub bg_overlay_enabled: bool,
    #[serde(default = "default_bg_overlay_position")]
    pub bg_overlay_position: String,
    #[serde(default = "default_bg_overlay_duration_secs")]
    pub bg_overlay_duration_secs: u64,
    #[serde(default = "default_prompt_presets")]
    pub prompt_presets: Vec<PromptPreset>,
    #[serde(default)]
    pub skipped_update_version: Option<String>,
    #[serde(default = "default_update_channel")]
    pub update_channel: String,
    #[serde(default = "default_codex_yolo_mode")]
    pub codex_yolo_mode: String,
    #[serde(default)]
    pub symbol_index_enabled: bool,
    #[serde(default = "default_terminal_scrollback_lines")]
    pub terminal_scrollback_lines: u32,
    #[serde(default = "default_terminal_attach_history_lines")]
    pub terminal_attach_history_lines: u32,
    #[serde(default = "default_true")]
    pub bg_power_save_enabled: bool,
    #[serde(default)]
    pub low_power_animations: bool,
    #[serde(default)]
    pub shell_favorites: Vec<ShellFavoritePath>,
    #[serde(default)]
    pub worktree_root_dir: Option<String>,
    #[serde(default = "default_true")]
    pub worktree_root_apply_to_auto_review: bool,
    #[serde(default = "default_true")]
    pub hdd_low_io_mode: bool,
    #[serde(default)]
    pub team: TeamOrchestrationSettings,
}

pub const DEFAULT_TERMINAL_SCROLLBACK_LINES: u32 = 20_000;
pub const MIN_TERMINAL_SCROLLBACK_LINES: u32 = 5_000;
pub const MAX_TERMINAL_SCROLLBACK_LINES: u32 = 50_000;

pub const DEFAULT_TERMINAL_ATTACH_HISTORY_LINES: u32 = 10_000;
pub const MIN_TERMINAL_ATTACH_HISTORY_LINES: u32 = 2_000;
pub const MAX_TERMINAL_ATTACH_HISTORY_LINES: u32 = 20_000;

fn default_terminal_scrollback_lines() -> u32 {
    DEFAULT_TERMINAL_SCROLLBACK_LINES
}
fn default_terminal_attach_history_lines() -> u32 {
    DEFAULT_TERMINAL_ATTACH_HISTORY_LINES
}

pub fn normalize_settings_performance(settings: &mut AppSettings) {
    if settings.app_mode != "review_only" {
        settings.app_mode = default_app_mode();
    }
    if settings.update_channel != "beta" {
        settings.update_channel = default_update_channel();
    }
    if settings.codex_yolo_mode != "workspace_write" {
        settings.codex_yolo_mode = default_codex_yolo_mode();
    }
    if settings.terminal_scrollback_lines == 0 {
        settings.terminal_scrollback_lines = DEFAULT_TERMINAL_SCROLLBACK_LINES;
    } else {
        settings.terminal_scrollback_lines = settings
            .terminal_scrollback_lines
            .clamp(MIN_TERMINAL_SCROLLBACK_LINES, MAX_TERMINAL_SCROLLBACK_LINES);
    }
    if settings.terminal_attach_history_lines == 0 {
        settings.terminal_attach_history_lines = DEFAULT_TERMINAL_ATTACH_HISTORY_LINES;
    } else {
        settings.terminal_attach_history_lines = settings
            .terminal_attach_history_lines
            .clamp(MIN_TERMINAL_ATTACH_HISTORY_LINES, MAX_TERMINAL_ATTACH_HISTORY_LINES);
    }
    settings.worktree_root_dir = settings
        .worktree_root_dir
        .take()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    settings.team.sanitize_all_model_tiers();
}

fn default_theme() -> String {
    "aurora".to_string()
}
fn default_app_mode() -> String {
    "full".to_string()
}
fn default_update_channel() -> String {
    "stable".to_string()
}
fn default_codex_yolo_mode() -> String {
    "bypass".to_string()
}
fn default_radar_density() -> String {
    "balanced".to_string()
}
fn default_root_card_mode() -> String {
    "header_chip".to_string()
}
fn default_bg_overlay_position() -> String {
    "top_center".to_string()
}
fn default_bg_overlay_duration_secs() -> u64 {
    crate::store::overlay::DEFAULT_OVERLAY_DURATION_SECS
}
fn default_prompt_presets() -> Vec<PromptPreset> {
    vec![
        PromptPreset {
            id: "test".to_string(),
            label: "Run Tests".to_string(),
            prompt: "Run the test suite and fix any failures.".to_string(),
        },
        PromptPreset {
            id: "review".to_string(),
            label: "Self Review".to_string(),
            prompt: "Review your diff carefully for edge cases, bugs, and performance regressions.".to_string(),
        },
        PromptPreset {
            id: "lint".to_string(),
            label: "Fix Lint".to_string(),
            prompt: "Run lint and typecheck, and fix all warnings or errors.".to_string(),
        },
        PromptPreset {
            id: "commit".to_string(),
            label: "Prepare Commit".to_string(),
            prompt: "Summarize all changes concisely and propose a clean commit message.".to_string(),
        },
    ]
}
fn default_stuck_minutes() -> u64 {
    5
}
fn default_true() -> bool {
    true
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            theme: default_theme(),
            app_mode: default_app_mode(),
            radar_density: default_radar_density(),
            root_card_mode: default_root_card_mode(),
            stuck_minutes: default_stuck_minutes(),
            notify_on_blocked: false,
            notify_on_done: false,
            show_merge_overlap: true,
            bg_overlay_enabled: false,
            bg_overlay_position: default_bg_overlay_position(),
            bg_overlay_duration_secs: default_bg_overlay_duration_secs(),
            prompt_presets: default_prompt_presets(),
            skipped_update_version: None,
            update_channel: default_update_channel(),
            codex_yolo_mode: default_codex_yolo_mode(),
            symbol_index_enabled: false,
            terminal_scrollback_lines: DEFAULT_TERMINAL_SCROLLBACK_LINES,
            terminal_attach_history_lines: DEFAULT_TERMINAL_ATTACH_HISTORY_LINES,
            bg_power_save_enabled: true,
            low_power_animations: false,
            shell_favorites: Vec::new(),
            worktree_root_dir: None,
            worktree_root_apply_to_auto_review: true,
            hdd_low_io_mode: true,
            team: TeamOrchestrationSettings::default(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct PersistedBundle {
    pub projects: Vec<ProjectConfig>,
    pub ui_state: PersistedUiState,
    pub settings: AppSettings,
}

pub struct PersistenceStore {
    local_dir: PathBuf,
    projects: RwLock<Vec<ProjectConfig>>,
    ui_state: RwLock<PersistedUiState>,
    settings: RwLock<AppSettings>,
    doc_versions: RwLock<HashMap<String, u64>>,
    ui_save_lock: Mutex<()>,
}

impl PersistenceStore {
    pub fn new() -> Self {
        let local_dir = dirs::config_dir()
            .unwrap_or_else(|| PathBuf::from("."))
            .join("jjdr");
        let _ = std::fs::create_dir_all(&local_dir);

        let projects = read_local_json(&local_dir.join("projects.json")).unwrap_or_default();
        let ui_state = read_local_json(&local_dir.join("ui_state.json")).unwrap_or_default();
        let mut settings: AppSettings =
            read_local_json(&local_dir.join("settings.json")).unwrap_or_default();
        normalize_settings_performance(&mut settings);

        Self {
            local_dir,
            projects: RwLock::new(projects),
            ui_state: RwLock::new(ui_state),
            settings: RwLock::new(settings),
            doc_versions: RwLock::new(HashMap::new()),
            ui_save_lock: Mutex::new(()),
        }
    }

    /// Invalidate a cached `herdr-core` document version when an external `doc` change event arrives.
    pub async fn invalidate_doc_version(&self, name: &str) {
        self.doc_versions.write().await.remove(name);
    }

    /// Invalidate cached version only if the incoming event version is strictly newer than our cached
    /// version (or version is absent). Prevents self-echoed `"doc"` events from wiping our own cache.
    pub async fn invalidate_doc_version_if_newer(
        &self,
        name: &str,
        event_version: Option<u64>,
    ) -> bool {
        let mut versions = self.doc_versions.write().await;
        if let (Some(ev), Some(&cached)) = (event_version, versions.get(name)) {
            if ev <= cached {
                return false;
            }
        }
        versions.remove(name);
        true
    }

    /// Clear all cached document versions (e.g. after reconnecting to `herdr-core`).
    pub async fn clear_doc_versions(&self) {
        self.doc_versions.write().await.clear();
    }

    /// Hydrate from herdr-core `doc.get` in parallel when available, falling back to local cache.
    pub async fn load_bundle(&self, client: &Arc<HerdrClient>) -> PersistedBundle {
        if client.is_connected().await {
            let (p_res, u_res, s_res) = tokio::join!(
                doc_get_typed_with_version::<Vec<ProjectConfig>>(client, DOC_PROJECTS_KEY),
                doc_get_typed_with_version::<PersistedUiState>(client, DOC_UI_STATE_KEY),
                doc_get_typed_with_version::<AppSettings>(client, DOC_SETTINGS_KEY),
            );
            {
                let mut versions = self.doc_versions.write().await;
                if let Some(v) = p_res.1 {
                    versions.insert(DOC_PROJECTS_KEY.to_string(), v);
                }
                if let Some(v) = u_res.1 {
                    versions.insert(DOC_UI_STATE_KEY.to_string(), v);
                }
                if let Some(v) = s_res.1 {
                    versions.insert(DOC_SETTINGS_KEY.to_string(), v);
                }
            }
            if let Some(p) = p_res.0 {
                *self.projects.write().await = p.clone();
                write_local_json_async(&self.local_dir.join("projects.json"), &p).await;
            }
            if let Some(u) = u_res.0 {
                *self.ui_state.write().await = u.clone();
                write_local_json_async(&self.local_dir.join("ui_state.json"), &u).await;
            }
            if let Some(mut s) = s_res.0 {
                normalize_settings_performance(&mut s);
                *self.settings.write().await = s.clone();
                write_local_json_async(&self.local_dir.join("settings.json"), &s).await;
            }
        }

        PersistedBundle {
            projects: self.projects.read().await.clone(),
            ui_state: self.ui_state.read().await.clone(),
            settings: self.settings.read().await.clone(),
        }
    }

    pub fn local_dir(&self) -> &PathBuf {
        &self.local_dir
    }

    pub async fn list_projects(&self) -> Vec<ProjectConfig> {
        self.projects.read().await.clone()
    }

    pub async fn get_settings(&self) -> AppSettings {
        self.settings.read().await.clone()
    }

    /// Pure in-memory read of `worktree_meta` (zero disk I/O, zero `herdr` RPC).
    pub async fn get_worktree_meta(&self) -> HashMap<String, WorktreeCardMeta> {
        self.ui_state.read().await.worktree_meta.clone()
    }

    pub async fn is_bg_power_save_enabled(&self) -> bool {
        self.settings.read().await.bg_power_save_enabled
    }

    pub async fn upsert_project(
        &self,
        client: &Arc<HerdrClient>,
        project: ProjectConfig,
    ) -> Vec<ProjectConfig> {
        let list = {
            let mut guard = self.projects.write().await;
            if let Some(existing) = guard.iter_mut().find(|p| p.id == project.id) {
                *existing = project;
            } else {
                guard.push(project);
            }
            guard.clone()
        };
        write_local_json_async(&self.local_dir.join("projects.json"), &list).await;
        self.doc_set_cached(client, DOC_PROJECTS_KEY, json!(list))
            .await;
        list
    }

    pub async fn delete_project(
        &self,
        client: &Arc<HerdrClient>,
        project_id: &str,
    ) -> Vec<ProjectConfig> {
        let list = {
            let mut guard = self.projects.write().await;
            guard.retain(|p| p.id != project_id);
            guard.clone()
        };
        write_local_json_async(&self.local_dir.join("projects.json"), &list).await;
        self.doc_set_cached(client, DOC_PROJECTS_KEY, json!(list))
            .await;
        list
    }

    pub async fn reorder_projects(
        &self,
        client: &Arc<HerdrClient>,
        ordered_ids: &[String],
    ) -> Vec<ProjectConfig> {
        let list = {
            let mut guard = self.projects.write().await;
            *guard = apply_project_order(std::mem::take(&mut *guard), ordered_ids);
            guard.clone()
        };
        write_local_json_async(&self.local_dir.join("projects.json"), &list).await;
        self.doc_set_cached(client, DOC_PROJECTS_KEY, json!(list))
            .await;
        list
    }

    pub async fn save_ui_state(&self, client: &Arc<HerdrClient>, state: PersistedUiState) {
        let _save_guard = self.ui_save_lock.lock().await;
        let merged = {
            let mut guard = self.ui_state.write().await;
            let next = merge_ui_state_preserving_auto_review_meta(&guard, state);
            *guard = next.clone();
            next
        };
        write_local_json_async(&self.local_dir.join("ui_state.json"), &merged).await;
        self.doc_set_cached(client, DOC_UI_STATE_KEY, json!(merged))
            .await;
    }

    pub async fn update_worktree_meta(
        &self,
        client: &Arc<HerdrClient>,
        norm_worktree_path: String,
        meta: Option<WorktreeCardMeta>,
    ) {
        let _save_guard = self.ui_save_lock.lock().await;
        let snapshot = {
            let mut guard = self.ui_state.write().await;
            match meta {
                Some(m) => {
                    guard.worktree_meta.insert(norm_worktree_path, m);
                }
                None => {
                    guard.worktree_meta.remove(&norm_worktree_path);
                }
            }
            guard.clone()
        };
        write_local_json_async(&self.local_dir.join("ui_state.json"), &snapshot).await;
        self.doc_set_cached(client, DOC_UI_STATE_KEY, json!(snapshot))
            .await;
    }

    pub async fn save_settings(&self, client: &Arc<HerdrClient>, mut settings: AppSettings) {
        normalize_settings_performance(&mut settings);
        *self.settings.write().await = settings.clone();
        write_local_json_async(&self.local_dir.join("settings.json"), &settings).await;
        self.doc_set_cached(client, DOC_SETTINGS_KEY, json!(settings))
            .await;
    }

    /// Optimistic-concurrency `doc.set` using the cached version first (1 RPC round-trip),
    /// falling back to a single `doc.get` + retry only on cache miss or version conflict.
    async fn doc_set_cached(&self, client: &Arc<HerdrClient>, name: &str, value: Value) {
        if !client.is_connected().await {
            return;
        }
        let cached_version = self.doc_versions.read().await.get(name).copied();
        if let Some(ver) = cached_version {
            match client
                .call(
                    "doc.set",
                    json!({ "name": name, "value": value, "version": ver }),
                )
                .await
            {
                Ok(resp) => {
                    let next_ver = serde_json::from_value::<DocSetResult>(resp)
                        .map(|r| r.version)
                        .unwrap_or(ver.saturating_add(1));
                    self.doc_versions
                        .write()
                        .await
                        .insert(name.to_string(), next_ver);
                    return;
                }
                Err(_) => {
                    // Version conflict or stale cache: fall through to fresh doc.get + 1 retry.
                }
            }
        }

        let fresh_version = match client.call("doc.get", json!({ "name": name })).await {
            Ok(v) => serde_json::from_value::<DocGetResult>(v)
                .map(|r| r.version)
                .unwrap_or(0),
            Err(_) => 0,
        };
        match client
            .call(
                "doc.set",
                json!({ "name": name, "value": value, "version": fresh_version }),
            )
            .await
        {
            Ok(resp) => {
                let next_ver = serde_json::from_value::<DocSetResult>(resp)
                    .map(|r| r.version)
                    .unwrap_or(fresh_version.saturating_add(1));
                self.doc_versions
                    .write()
                    .await
                    .insert(name.to_string(), next_ver);
            }
            Err(err) => {
                self.doc_versions.write().await.remove(name);
                warn!("doc.set {} skipped: {}", name, err);
            }
        }
    }
}

async fn doc_get_typed_with_version<T: for<'de> Deserialize<'de>>(
    client: &Arc<HerdrClient>,
    name: &str,
) -> (Option<T>, Option<u64>) {
    let Ok(val) = client.call("doc.get", json!({ "name": name })).await else {
        return (None, None);
    };
    let Ok(res) = serde_json::from_value::<DocGetResult>(val) else {
        return (None, None);
    };
    let version = Some(res.version);
    if res.version == 0 || res.value.is_null() {
        return (None, version);
    }
    (serde_json::from_value::<T>(res.value).ok(), version)
}

fn read_local_json<T: for<'de> Deserialize<'de>>(path: &PathBuf) -> Option<T> {
    let text = std::fs::read_to_string(path).ok()?;
    serde_json::from_str(&text).ok()
}

async fn write_local_json_async<T: Serialize>(path: &PathBuf, value: &T) {
    let Ok(text) = serde_json::to_string_pretty(value) else {
        return;
    };
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp = path.with_extension(format!("json.tmp.{}.{}", std::process::id(), nanos));
    if tokio::fs::write(&tmp, &text).await.is_ok() {
        if tokio::fs::rename(&tmp, path).await.is_err() {
            let _ = tokio::fs::remove_file(&tmp).await;
            let _ = tokio::fs::write(path, &text).await;
        }
    } else {
        let _ = tokio::fs::write(path, &text).await;
    }
}

/// Preserve backend-owned ephemeral auto-review `worktree_meta` entries when a debounced
/// frontend `save_ui_state` snapshot arrives before the frontend has synced the new metadata.
/// Regular dev worktree edits/deletions and explicit user edits on auto-review cards still win.
pub fn merge_ui_state_preserving_auto_review_meta(
    prev: &PersistedUiState,
    mut incoming: PersistedUiState,
) -> PersistedUiState {
    for (norm_wt, prev_meta) in &prev.worktree_meta {
        if crate::git::pr_worktree::is_auto_review_worktree_dir(norm_wt)
            && !incoming.worktree_meta.contains_key(norm_wt)
        {
            incoming
                .worktree_meta
                .insert(norm_wt.clone(), prev_meta.clone());
        }
    }
    incoming
}

pub fn apply_project_order(
    projects: Vec<ProjectConfig>,
    ordered_ids: &[String],
) -> Vec<ProjectConfig> {
    let mut by_id: HashMap<String, ProjectConfig> = projects
        .into_iter()
        .map(|p| (p.id.clone(), p))
        .collect();
    let mut reordered = Vec::with_capacity(by_id.len());
    for id in ordered_ids {
        if let Some(proj) = by_id.remove(id) {
            reordered.push(proj);
        }
    }
    let mut remaining: Vec<ProjectConfig> = by_id.into_values().collect();
    remaining.sort_by(|a, b| a.name.cmp(&b.name));
    reordered.extend(remaining);
    reordered
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mk_proj(id: &str, name: &str) -> ProjectConfig {
        ProjectConfig {
            id: id.into(),
            name: name.into(),
            repo_path: format!("/repo/{}", id),
            color: "#fff".into(),
            default_branch: "main".into(),
            default_agent: "agy".into(),
            verify_command: None,
            build_policy: None,
            flow_context_docs: Vec::new(),
            flow_plan_skill: None,
            flow_review_skill: None,
            ..Default::default()
        }
    }

    #[test]
    fn reorders_projects_and_keeps_missing_ones() {
        let list = vec![mk_proj("a", "Alpha"), mk_proj("b", "Beta"), mk_proj("c", "Gamma")];
        let out = apply_project_order(list, &["c".into(), "a".into()]);
        let ids: Vec<&str> = out.iter().map(|p| p.id.as_str()).collect();
        assert_eq!(ids, vec!["c", "a", "b"]);
    }

    #[tokio::test]
    async fn doc_version_cache_supports_targeted_invalidation_and_clear() {
        let store = PersistenceStore::new();
        {
            let mut v = store.doc_versions.write().await;
            v.insert(DOC_PROJECTS_KEY.to_string(), 3);
            v.insert(DOC_UI_STATE_KEY.to_string(), 7);
        }
        store.invalidate_doc_version(DOC_PROJECTS_KEY).await;
        {
            let v = store.doc_versions.read().await;
            assert!(!v.contains_key(DOC_PROJECTS_KEY));
            assert_eq!(v.get(DOC_UI_STATE_KEY).copied(), Some(7));
        }
        store.clear_doc_versions().await;
        assert!(store.doc_versions.read().await.is_empty());
    }

    #[test]
    fn normalizes_and_clamps_performance_settings() {
        let mut s = AppSettings::default();
        assert_eq!(s.terminal_scrollback_lines, 20_000);
        assert_eq!(s.terminal_attach_history_lines, 10_000);
        assert!(s.bg_power_save_enabled);
        assert!(!s.low_power_animations);

        s.terminal_scrollback_lines = 0;
        s.terminal_attach_history_lines = 0;
        normalize_settings_performance(&mut s);
        assert_eq!(s.terminal_scrollback_lines, DEFAULT_TERMINAL_SCROLLBACK_LINES);
        assert_eq!(s.terminal_attach_history_lines, DEFAULT_TERMINAL_ATTACH_HISTORY_LINES);

        s.terminal_scrollback_lines = 999_999;
        s.terminal_attach_history_lines = 50;
        normalize_settings_performance(&mut s);
        assert_eq!(s.terminal_scrollback_lines, MAX_TERMINAL_SCROLLBACK_LINES);
        assert_eq!(s.terminal_attach_history_lines, MIN_TERMINAL_ATTACH_HISTORY_LINES);
    }

    #[test]
    fn normalizes_app_mode_with_legacy_fallback() {
        let legacy: AppSettings = serde_json::from_str(r#"{"theme":"aurora"}"#).unwrap();
        assert_eq!(legacy.app_mode, "full");

        let mut ro: AppSettings =
            serde_json::from_str(r#"{"app_mode":"review_only"}"#).unwrap();
        normalize_settings_performance(&mut ro);
        assert_eq!(ro.app_mode, "review_only");

        let mut invalid: AppSettings =
            serde_json::from_str(r#"{"app_mode":"unknown_mode"}"#).unwrap();
        normalize_settings_performance(&mut invalid);
        assert_eq!(invalid.app_mode, "full");
    }

    #[test]
    fn normalizes_update_channel_with_legacy_fallback() {
        let legacy: AppSettings = serde_json::from_str(r#"{"theme":"aurora"}"#).unwrap();
        assert_eq!(legacy.update_channel, "stable");

        let mut beta: AppSettings =
            serde_json::from_str(r#"{"update_channel":"beta"}"#).unwrap();
        normalize_settings_performance(&mut beta);
        assert_eq!(beta.update_channel, "beta");

        let mut invalid: AppSettings =
            serde_json::from_str(r#"{"update_channel":"nightly"}"#).unwrap();
        normalize_settings_performance(&mut invalid);
        assert_eq!(invalid.update_channel, "stable");
    }

    #[test]
    fn worktree_card_meta_deserializes_legacy_and_pr_badge_hidden() {
        let legacy: WorktreeCardMeta =
            serde_json::from_str(r#"{"display_name":"login","pr_number":123}"#).unwrap();
        assert_eq!(legacy.display_name.as_deref(), Some("login"));
        assert_eq!(legacy.pr_number, Some(123));
        assert_eq!(legacy.pr_badge_hidden, None);

        let hidden: WorktreeCardMeta =
            serde_json::from_str(r#"{"pr_badge_hidden":true}"#).unwrap();
        assert_eq!(hidden.pr_badge_hidden, Some(true));
        assert_eq!(hidden.pr_number, None);
    }

    #[test]
    fn save_ui_state_preserves_backend_auto_review_meta_when_missing_from_fe() {
        let auto_key = "k:/repo/jjdr-rev-pr42-abc123".to_string();
        let dev_key = "k:/repo/jjdr-wt-feat-login".to_string();
        let mut prev = PersistedUiState::default();
        prev.worktree_meta.insert(
            auto_key.clone(),
            WorktreeCardMeta {
                display_name: Some("PR #42 · Fix auth".into()),
                note: Some("Auto-Review · by @alice".into()),
                mission_kind: Some("review".into()),
                pr_number: Some(42),
                pr_url: Some("https://github.com/org/repo/pull/42".into()),
                pr_badge_hidden: None,
            },
        );
        prev.worktree_meta.insert(
            dev_key.clone(),
            WorktreeCardMeta {
                display_name: Some("Old dev label".into()),
                note: None,
                mission_kind: None,
                pr_number: None,
                pr_url: None,
                pr_badge_hidden: None,
            },
        );

        // Case 1: Stale FE snapshot missing both keys preserves auto-review meta, honors dev delete
        let merged = merge_ui_state_preserving_auto_review_meta(&prev, PersistedUiState::default());
        assert_eq!(
            merged
                .worktree_meta
                .get(&auto_key)
                .and_then(|m| m.display_name.as_deref()),
            Some("PR #42 · Fix auth")
        );
        assert!(!merged.worktree_meta.contains_key(&dev_key));

        // Case 2: Explicit FE edit on auto-review key takes precedence
        let mut fe_edited = PersistedUiState::default();
        fe_edited.worktree_meta.insert(
            auto_key.clone(),
            WorktreeCardMeta {
                display_name: Some("Custom PR #42".into()),
                note: None,
                mission_kind: Some("review".into()),
                pr_number: Some(42),
                pr_url: None,
                pr_badge_hidden: None,
            },
        );
        let merged2 = merge_ui_state_preserving_auto_review_meta(&prev, fe_edited);
        assert_eq!(
            merged2
                .worktree_meta
                .get(&auto_key)
                .and_then(|m| m.display_name.as_deref()),
            Some("Custom PR #42")
        );
    }

    #[test]
    fn deserializes_worktree_storage_legacy_defaults() {
        let mut legacy: AppSettings = serde_json::from_str(r#"{"theme":"aurora"}"#).unwrap();
        assert_eq!(legacy.worktree_root_dir, None);
        assert!(legacy.worktree_root_apply_to_auto_review);
        assert!(legacy.hdd_low_io_mode);
        legacy.worktree_root_dir = Some("   ".to_string());
        normalize_settings_performance(&mut legacy);
        assert_eq!(legacy.worktree_root_dir, None);

        let proj: ProjectConfig = serde_json::from_str(
            r##"{"id":"p1","name":"App","repo_path":"D:/app","color":"#fff"}"##,
        )
        .unwrap();
        assert_eq!(proj.worktree_root_mode, None);
        assert_eq!(proj.worktree_root_override, None);
    }
}
