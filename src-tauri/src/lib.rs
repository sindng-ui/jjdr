#[cfg(not(test))]
pub mod commands;
pub mod flow;
pub mod gemini;
pub mod git;
pub mod herdr;
pub mod store;
pub mod symbols;
pub mod team;
pub mod update;

#[cfg(not(test))]
use std::sync::atomic::AtomicU64;
#[cfg(not(test))]
use std::sync::{Arc, Mutex};

#[cfg(not(test))]
use tauri::menu::{Menu, MenuItem};
#[cfg(not(test))]
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
#[cfg(not(test))]
use tauri::{Emitter, Manager, RunEvent, WindowEvent};

#[cfg(not(test))]
use commands::terminals::AttachManager;
#[cfg(not(test))]
use gemini::bridge::GeminiBridgeRuntime;
#[cfg(not(test))]
use herdr::client::HerdrClient;
#[cfg(not(test))]
use herdr::events::{spawn_herdr_supervisor, TerminalStateHub};
#[cfg(not(test))]
use store::file_index::FileIndexStore;
#[cfg(not(test))]
use store::overlay::{BgOverlayPayload, OverlayAppliedState};
#[cfg(not(test))]
use store::projects::PersistenceStore;
#[cfg(not(test))]
use symbols::SymbolIndexStore;
#[cfg(not(test))]
use team::author::PromptedPrStore;
#[cfg(not(test))]
use team::diagnostics::TeamDiagnosticLog;
#[cfg(not(test))]
use team::github_api::GithubApiClient;
#[cfg(not(test))]
use team::orchestrator::AutoReviewOrchestrator;
#[cfg(not(test))]
use team::poller::GithubReviewPoller;

#[cfg(not(test))]
pub struct AppState {
    pub herdr: Arc<HerdrClient>,
    pub stream_herdr: Arc<HerdrClient>,
    pub hub: Arc<TerminalStateHub>,
    pub gemini_bridge: Arc<GeminiBridgeRuntime>,
    pub team_poller: Arc<GithubReviewPoller>,
    pub team_diagnostics: Arc<TeamDiagnosticLog>,
    pub auto_review: Arc<AutoReviewOrchestrator>,
    pub prompted_prs: Mutex<PromptedPrStore>,
    pub store: Arc<PersistenceStore>,
    pub attach: Arc<AttachManager>,
    pub file_index: Arc<FileIndexStore>,
    pub symbol_index: Arc<SymbolIndexStore>,
    pub bg_overlay_payload: Mutex<Option<BgOverlayPayload>>,
    pub bg_overlay_applied: Mutex<Option<OverlayAppliedState>>,
    pub bg_overlay_op_lock: tokio::sync::Mutex<()>,
    pub bg_overlay_gen: Arc<AtomicU64>,
    pub window_mode_lock: tokio::sync::Mutex<()>,
    pub main_vis_cache: Mutex<Option<(std::time::Instant, bool)>>,
}

#[cfg(not(test))]
pub fn run() {
    let _ = tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "jjdr_lib=info".into()),
        )
        .try_init();

    let herdr = Arc::new(HerdrClient::new());
    let stream_herdr = Arc::new(HerdrClient::new());
    let hub = TerminalStateHub::new();
    let gemini_bridge = GeminiBridgeRuntime::new();
    let store = Arc::new(PersistenceStore::new());
    let persisted_aa =
        herdr::auto_approve::load_persisted_auto_approve_config(store.local_dir());
    hub.set_auto_approve_scope(persisted_aa.scope);
    if persisted_aa.enabled {
        hub.set_auto_approve_enabled(true);
    }
    if persisted_aa.codex_daybreak_auto_continue {
        hub.set_codex_daybreak_auto_continue(true);
    }
    let github_api = Arc::new(GithubApiClient::new());
    let team_diagnostics = Arc::new(TeamDiagnosticLog::new());
    let team_poller = GithubReviewPoller::new(
        store.local_dir(),
        github_api.clone(),
        team_diagnostics.clone(),
    );
    let prompted_prs = PromptedPrStore::load(store.local_dir());
    let auto_review = AutoReviewOrchestrator::new(
        store.local_dir(),
        store.clone(),
        herdr.clone(),
        hub.clone(),
        github_api,
        team_diagnostics.clone(),
        team_poller.detected_github_id_handle(),
        team_poller.shared_caches(),
    );
    team_poller.attach_orchestrator_tx(auto_review.event_sender());
    {
        let ar = auto_review.clone();
        team_poller.set_handled_incoming_checker(Arc::new(
            move |repo, pr, sha, req_ts, tier, force| {
                ar.is_incoming_already_handled(repo, pr, sha, req_ts, tier, force)
            },
        ));
    }
    {
        let hub_for_count = hub.clone();
        team_poller.set_active_worker_counter(Arc::new(move || {
            hub_for_count
                .terminals
                .try_read()
                .map(|m| {
                    m.values()
                        .filter(|t| {
                            t.state == "live"
                                && t.status
                                    .as_ref()
                                    .map(|s| {
                                        s.state.eq_ignore_ascii_case("working")
                                            || s.state.eq_ignore_ascii_case("running")
                                    })
                                    .unwrap_or(false)
                        })
                        .count()
                })
                .unwrap_or(0)
        }));
    }
    let attach = Arc::new(AttachManager::new());
    {
        let attach_for_ar = attach.clone();
        auto_review.set_attached_checker(Arc::new(move |addr| {
            attach_for_ar.is_address_attached_nonblocking(addr)
        }));
    }
    let file_index = Arc::new(FileIndexStore::new());
    let symbol_index = Arc::new(SymbolIndexStore::new(store.local_dir()));

    let state = AppState {
        herdr: herdr.clone(),
        stream_herdr: stream_herdr.clone(),
        hub: hub.clone(),
        gemini_bridge: gemini_bridge.clone(),
        team_poller: team_poller.clone(),
        team_diagnostics: team_diagnostics.clone(),
        auto_review: auto_review.clone(),
        prompted_prs: Mutex::new(prompted_prs),
        store: store.clone(),
        attach: attach.clone(),
        file_index,
        symbol_index,
        bg_overlay_payload: Mutex::new(None),
        bg_overlay_applied: Mutex::new(None),
        bg_overlay_op_lock: tokio::sync::Mutex::new(()),
        bg_overlay_gen: Arc::new(AtomicU64::new(0)),
        window_mode_lock: tokio::sync::Mutex::new(()),
        main_vis_cache: Mutex::new(None),
    };

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .manage(state)
        .setup(move |app| {
            setup_tray(app)?;
            if let Some(main_win) = app.get_webview_window("main") {
                commands::window_bounds::install_main_window_guards(app.handle(), &main_win);
                let handle = app.handle().clone();
                let overlay_gen = app.state::<AppState>().bg_overlay_gen.clone();
                let main_for_events = main_win.clone();
                main_win.on_window_event(move |event| match event {
                    WindowEvent::Focused(focused) => {
                        if let Ok(mut c) = handle.state::<AppState>().main_vis_cache.lock() {
                            *c = None;
                        }
                        let effective_bg =
                            commands::window_bounds::report_main_window_focused(*focused);
                        let app_state = handle.state::<AppState>();
                        app_state.hub.set_main_in_background(effective_bg);
                        app_state.team_poller.set_main_in_background(effective_bg);
                        if !*focused {
                            commands::window_bounds::release_stuck_mouse_capture();
                        }
                        if *focused && !effective_bg {
                            // Keep explicit settings preview visible for its full 7s timer even when main regains focus
                            let is_preview = handle
                                .state::<AppState>()
                                .bg_overlay_payload
                                .lock()
                                .ok()
                                .and_then(|g| g.as_ref().map(|p| p.is_preview))
                                .unwrap_or(false);
                            if !is_preview {
                                let next_gen = overlay_gen
                                    .fetch_add(1, std::sync::atomic::Ordering::SeqCst)
                                    + 1;
                                let h_hide = handle.clone();
                                tauri::async_runtime::spawn(async move {
                                    commands::overlay::hide_overlay_serialized(
                                        &h_hide, next_gen,
                                    )
                                    .await;
                                });
                            }
                        }
                        let _ = handle.emit_to("main", "jjdr:main-bg-changed", effective_bg);
                    }
                    WindowEvent::Moved(_) => {
                        if let Ok(mut c) = handle.state::<AppState>().main_vis_cache.lock() {
                            *c = None;
                        }
                    }
                    WindowEvent::Resized(_) | WindowEvent::ScaleFactorChanged { .. } => {
                        if let Ok(mut c) = handle.state::<AppState>().main_vis_cache.lock() {
                            *c = None;
                        }
                        if main_for_events.is_maximized().unwrap_or(false) {
                            commands::window_bounds::clamp_maximized_bounds_if_overflowing(
                                &main_for_events,
                            );
                        }
                    }
                    WindowEvent::CloseRequested { .. } | WindowEvent::Destroyed => {
                        commands::window_bounds::uninstall_main_window_guards();
                        commands::overlay::destroy_overlay_window(&handle);
                    }
                    _ => {}
                });
            }
            spawn_herdr_supervisor(
                app.handle().clone(),
                herdr.clone(),
                hub.clone(),
                store.clone(),
                team_diagnostics.clone(),
            );
            gemini_bridge.start(hub.clone());
            team_poller.spawn_supervisor(app.handle().clone(), store.clone());
            auto_review.start_workers(app.handle().clone());
            // Periodic idle janitor for SymbolIndexStore (15-min TTL; 0-cost instant return when empty)
            let sym_for_janitor = app.state::<AppState>().symbol_index.clone();
            tauri::async_runtime::spawn(async move {
                let mut interval = tokio::time::interval(std::time::Duration::from_secs(300));
                interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
                interval.tick().await; // skip immediate first tick
                loop {
                    interval.tick().await;
                    sym_for_janitor.evict_idle_projects(15 * 60 * 1000).await;
                }
            });
            // One-shot startup sweeper for stale `.jjdr-trash-*` leftovers inside configured worktree roots (0-cost when unset)
            let store_for_trash = store.clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(std::time::Duration::from_secs(15)).await;
                let projects = store_for_trash.list_projects().await;
                let settings = store_for_trash.get_settings().await;
                let roots = git::worktree_paths::collect_configured_worktree_roots(&projects, &settings);
                if !roots.is_empty() {
                    let _ = git::worktree_paths::sweep_stale_trash_dirs_async(
                        roots,
                        git::worktree_paths::STALE_TRASH_MIN_AGE_SECS,
                        false,
                    )
                    .await;
                }
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::system::get_initial_state,
            commands::system::get_herdr_health,
            commands::system::reconnect_herdr,
            commands::system::list_templates,
            commands::system::load_persisted_bundle,
            commands::system::get_worktree_meta,
            commands::system::save_ui_state,
            commands::system::save_settings,
            commands::system::update_tray_summary,
            commands::system::request_preview_refresh,
            commands::system::read_terminal_screen_tail,
            commands::system::window_minimize,
            commands::system::window_toggle_maximize,
            commands::system::window_close,
            commands::system::window_start_dragging,
            commands::system::window_set_always_on_top,
            commands::system::window_get_logical_size,
            commands::system::window_toggle_companion_size,
            commands::review_window::window_apply_review_only_mode,
            commands::review_window::window_set_review_terminal_expanded,
            commands::system::set_ui_zoom,
            commands::system::open_in_explorer,
            commands::system::get_runtime_perf_stats,
            commands::files::warm_project_file_index,
            commands::files::search_project_files,
            commands::files::read_text_file,
            commands::files::read_local_image_data_url,
            commands::files::open_with_default_app,
            commands::files::open_in_vscode,
            commands::workspace_search::search_workspace_text,
            commands::workspace_search::read_file_context_lines,
            commands::workspace_search::get_file_diff_gutter,
            commands::workspace_search::list_dirty_worktree_files,
            commands::symbols::warm_project_symbol_index,
            commands::symbols::get_symbol_index_status,
            commands::symbols::get_symbol_cache_stats,
            commands::symbols::lookup_symbol_definitions,
            commands::symbols::get_file_symbol_outline,
            commands::symbols::resolve_include_path,
            commands::symbols::resolve_import_path,
            commands::symbols::resolve_companion_file_cmd,
            commands::symbols::search_workspace_symbols,
            commands::symbols::find_symbol_references,
            commands::symbols::get_call_hierarchy,
            commands::symbols::find_symbol_implementations,
            commands::symbols::get_symbol_hover_info,
            commands::symbols::clear_symbol_index_cache,
            commands::projects::inspect_git_repo,
            commands::projects::list_projects,
            commands::projects::upsert_project,
            commands::projects::delete_project,
            commands::projects::reorder_projects,
            commands::worktrees::list_all_worktrees,
            commands::worktrees::list_project_worktrees,
            commands::worktrees::create_worktree_and_launch,
            commands::worktrees::teardown_worktree,
            commands::worktrees::teardown_worktrees_batch,
            commands::worktrees::rename_worktree_branch,
            commands::worktrees::attach_worktree_branch,
            commands::worktrees::fetch_worktree_diff,
            commands::storage::inspect_path_storage,
            commands::storage::validate_worktree_root,
            commands::storage::preview_worktree_target,
            commands::storage::inspect_projects_storage,
            commands::storage::cleanup_worktree_trash_dirs,
            commands::terminals::launch_session,
            commands::terminals::send_terminal_text,
            commands::terminals::send_terminal_keys,
            commands::terminals::submit_ai_terminal_enter,
            commands::terminals::approve_terminal,
            commands::terminals::get_auto_approve_status,
            commands::terminals::set_auto_approve_mode,
            commands::terminals::set_codex_daybreak_auto_continue,
            commands::terminals::set_auto_approve_scope,
            commands::terminals::interrupt_terminal,
            commands::terminals::kill_terminal,
            commands::terminals::kill_all_terminals,
            commands::attach::attach_terminal,
            commands::attach::ack_terminal_bytes,
            commands::attach::detach_terminal,
            commands::attach::write_terminal_input,
            commands::attach::resize_terminal,
            commands::attach::focus_terminal,
            commands::attach::nudge_terminal_redraw,
            commands::terminals::popout_external_terminal,
            commands::overlay::show_bg_overlay,
            commands::overlay::hide_bg_overlay,
            commands::overlay::dismiss_bg_overlay,
            commands::overlay::get_bg_overlay_payload,
            commands::overlay::focus_main_from_overlay,
            commands::overlay::is_main_visible_on_screen,
            commands::overlay::set_overlay_interactive_focus,
            commands::overlay::resize_overlay_window,
            commands::overlay::overlay_quick_reply,
            commands::overlay::dismiss_living_pill_session,
            commands::update::get_app_version,
            commands::update::check_for_update,
            commands::update::check_stable_rollback,
            commands::update::download_and_install_update,
            commands::update::open_external_url,
            commands::gemini_bridge::get_gemini_bridge_status,
            commands::gemini_bridge::install_gemini_bridge_hooks,
            commands::gemini_bridge::uninstall_gemini_bridge_hooks,
            commands::gemini_bridge::test_gemini_bridge_event,
            commands::gemini_bridge::acknowledge_gemini_session,
            commands::team::get_team_status,
            commands::team::get_team_diagnostics,
            commands::team::clear_team_diagnostics,
            commands::team::test_github_auto_review_connection,
            commands::team::detect_team_github_id,
            commands::team::poll_github_reviews_now,
            commands::team::list_repo_reviewers,
            commands::team::search_github_reviewers,
            commands::team::list_auto_review_jobs,
            commands::team::ack_auto_review_job,
            commands::team::cancel_auto_review_job,
            commands::team::retry_auto_review_now,
            commands::team::rerun_auto_review_as_rereview,
            commands::team::get_repoless_cache_stats,
            commands::team::clear_repoless_repo_cache,
            commands::team_author::inspect_pr_for_review_request,
            commands::team_author::submit_team_review_request,
            commands::team_author::dismiss_pr_review_prompt,
            commands::team_author::list_my_open_prs,
            commands::team_author::list_authored_team_reviews,
            commands::team_author::list_my_authored_open_prs,
            commands::team_author::cancel_authored_team_review,
            commands::team_author::rerequest_authored_team_review,
            commands::team_author::rerequest_authored_team_reviews,
            commands::team_author::inspect_worktree_push_status,
            commands::flow::flow_init_worktree,
            commands::flow::flow_start_plan,
            commands::flow::flow_scan_worktrees,
            commands::flow::flow_get_state,
            commands::flow::flow_check_stage_doc,
            commands::flow::flow_prepare_stage_prompt,
            commands::flow::flow_transition_stage,
            commands::flow::flow_skip_to_stage,
            commands::flow::flow_sync_pr_status,
            commands::flow::flow_save_doc,
            commands::flow::flow_export_doc,
            commands::flow::flow_append_pr_log,
            commands::flow::flow_record_review_event,
            commands::flow::flow_export_pr_bundle,
            commands::flow::flow_complete_cleanup,
            commands::flow::flow_list_archives,
            commands::flow::flow_read_archive_doc,
            commands::flow::flow_discover_repo_skills,
            commands::flow::flow_save_project_config,
            commands::flow_recovery::flow_find_candidate_docs,
            commands::flow_recovery::flow_import_stage_doc,
            commands::flow_recovery::flow_get_build_summary,
            commands::flow_recovery::flow_detect_branch_pr,
            commands::flow_autopilot::flow_set_autopilot,
            commands::flow_autopilot::flow_update_autopilot,
            commands::flow_autopilot::flow_resolve_project_repo_url,
        ])
        .build(tauri::generate_context!())
        .expect("error while building jjdr tauri application");

    let herdr_exit = app.state::<AppState>().herdr.clone();
    let stream_herdr_exit = app.state::<AppState>().stream_herdr.clone();
    let attach_exit = app.state::<AppState>().attach.clone();
    let hub_exit = app.state::<AppState>().hub.clone();

    app.run(move |app_handle, event| {
        if let RunEvent::Exit = event {
            commands::window_bounds::uninstall_main_window_guards();
            hub_exit.release_auto_approve_on_exit();
            commands::overlay::destroy_overlay_window(app_handle);
            // Gracefully close only our hc connect bridges; herdr-core & all AI sessions remain alive!
            tauri::async_runtime::block_on(async {
                attach_exit.detach_all(&stream_herdr_exit).await;
                stream_herdr_exit.disconnect().await;
                herdr_exit.disconnect().await;
            });
        }
    });
}

#[cfg(not(test))]
fn setup_tray(app: &mut tauri::App) -> tauri::Result<()> {
    let show_item = MenuItem::with_id(app, "show", "Open jjdr Mission Control", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(
        app,
        "quit",
        "Quit jjdr (Keep AI Sessions Alive)",
        true,
        None::<&str>,
    )?;
    let menu = Menu::with_items(app, &[&show_item, &quit_item])?;

    let mut builder = TrayIconBuilder::with_id("jjdr-tray")
        .menu(&menu)
        .tooltip("jjdr — Mission Control")
        .on_menu_event(|app, event| match event.id.as_ref() {
            "show" => {
                if let Some(win) = app.get_webview_window("main") {
                    let _ = win.show();
                    let _ = win.unminimize();
                    let _ = win.set_focus();
                }
            }
            "quit" => {
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                if let Some(win) = tray.app_handle().get_webview_window("main") {
                    let _ = win.show();
                    let _ = win.unminimize();
                    let _ = win.set_focus();
                }
            }
        });

    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder.build(app)?;
    Ok(())
}
