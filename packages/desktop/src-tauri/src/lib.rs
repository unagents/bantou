mod attachment;
mod agent;
mod broker;
mod center;
mod center_events;
mod center_graphql;
mod center_key;
mod center_mcp;
mod center_snippet;
mod error;
mod frontmatter;
mod menu;
mod os_events;
mod security;
mod session;
mod state;
mod task;
mod terminal;
mod thread;
mod workspace;
#[cfg(test)]
mod live_e2e;

use state::AppState;
use tauri::Manager;

/// Fixed label used for the very first window created in `setup`. Every
/// subsequent window (the `New Window` menu, the macOS Dock reopen path)
/// gets a fresh `workspace-<n>` label from `AppState::next_window_label` —
/// `main` is never reused, even after that window has been closed. The
/// `capabilities/default.json` allowlist matches both `"main"` and the
/// `"workspace-*"` glob to cover this naming convention.
const MAIN_WINDOW_LABEL: &str = "main";

/// Size at which `bantou.log` is rotated.
const LOG_MAX_FILE_BYTES: u128 = 5 * 1024 * 1024;
/// Rotated files kept next to `bantou.log`.
const LOG_KEEP_FILES: usize = 5;

/// Install the rustls crypto provider once. reqwest (feature `rustls-no-provider`, enabled by
/// `tauri-plugin-updater`) panics on `Client::build` while none is installed; the updater only
/// installs one lazily on its first check. Call before building any `reqwest::Client`.
pub(crate) fn ensure_crypto_provider() {
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(|| {
        if rustls::crypto::CryptoProvider::get_default().is_none() {
            let _ = rustls::crypto::ring::default_provider().install_default();
        }
    });
}

pub fn run() {
    ensure_crypto_provider();
    let app = tauri::Builder::default()
        // MUST be the first plugin registered (per the plugin's contract). When
        // the `bantou` CLI launches the app binary while an instance is
        // already running, this intercepts the second launch, forwards its
        // argv to the live instance via a Unix socket, and exits the spawned
        // process. The callback fires on a background task, so window work is
        // marshalled onto the main thread. The cold-start counterpart lives in
        // `setup`, which reads this process's own `std::env::args()`.
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            let handle = app.clone();
            if let Err(e) = app.run_on_main_thread(move || {
                workspace::handle_cli_invocation(&handle, &argv);
            }) {
                eprintln!("failed to dispatch CLI invocation to the main thread: {e}");
            }
        }))
        // Investigation log: <OS log dir>/bantou.log (macOS: ~/Library/Logs/jp.grrow.bantou/),
        // rotated by size. The webview writes to the same file through the plugin's JS API.
        .plugin(
            tauri_plugin_log::Builder::new()
                .clear_targets()
                .target(tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::LogDir {
                    file_name: Some("bantou".into()),
                }))
                .level(log::LevelFilter::Info)
                .max_file_size(LOG_MAX_FILE_BYTES)
                .rotation_strategy(tauri_plugin_log::RotationStrategy::KeepSome(LOG_KEEP_FILES))
                .build(),
        )
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_store::Builder::default().build())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .manage(AppState::new())
        .manage(broker::Brokers::default())
        .manage(broker::Pings::default())
        .manage(agent::Agents::default())
        .manage(session::SessionCache::default())
        .manage(os_events::OsEvents::default())
        .manage(center::Center::default())
        .manage(center_mcp::CenterClient::default())
        .manage(center_graphql::GraphqlFetches::default())
        .manage(terminal::Terminals::default())
        .invoke_handler(tauri::generate_handler![
            workspace::pick_directory,
            workspace::set_workspace_directory,
            workspace::get_workspace_directory,
            workspace::list_workspace_history,
            task::list_tasks,
            task::get_statuses,
            task::create_task,
            task::update_task_status,
            thread::list_threads,
            thread::get_thread,
            broker::broker_connect,
            broker::broker_status,
            broker::list_pings,
            agent::agent_open,
            agent::agent_close,
            agent::agent_say,
            agent::agent_answer,
            session::list_sessions,
            session::refresh_sessions,
            session::create_session,
            session::session_update,
            session::session_sleep,
            session::session_wake,
            session::session_path_hints,
            session::session_get_settings,
            session::session_update_settings,
            center::center_get_settings,
            center::center_set_settings,
            center::center_status,
            center::center_regenerate_token,
            center_snippet::center_local_ips,
            center::center_ip_status,
            center_snippet::center_connect_snippets,
            center_snippet::center_parse_connect,
            center_mcp::center_call,
            center_mcp::center_connection,
            center_graphql::center_graphql_fetch,
            center_graphql::center_graphql_cancel,
            terminal::session_output_start,
            terminal::session_output_stop,
            terminal::session_input,
            terminal::session_resize,
            attachment::session_attach_bytes,
            attachment::session_attach_paths,
            attachment::session_attach_pick,
        ])
        .on_page_load(|webview, payload| {
            // A page that loads again (reload) numbers its GraphQL requests from 1 again: the old ones cannot be cancelled any more.
            if matches!(payload.event(), tauri::webview::PageLoadEvent::Started) {
                webview.state::<center_graphql::GraphqlFetches>().abort_window(webview.label());
            }
        })
        .on_window_event(|window, event| {
            // `Destroyed` (not `CloseRequested`) is the right hook:
            // `CloseRequested` can be cancelled by `prevent_close()`.
            if let tauri::WindowEvent::Destroyed = event {
                window.state::<AppState>().remove_window(window.label());
                window.state::<center_graphql::GraphqlFetches>().abort_window(window.label());
                #[cfg(target_os = "macos")]
                workspace::deregister_traffic_light_window(window);
            }
        })
        .setup(|app| {
            log::info!("bantou {} started", env!("CARGO_PKG_VERSION"));
            // Seed the `main` window's workspace into AppState *before* the
            // window is built, so the frontend's first `get_workspace_directory`
            // call already sees it.
            //
            // `bantou <path>` launched while the app was *not* already running
            // takes the cold path: this process's argv carries the directory.
            // A bare launch falls through to restoring the most recent
            // workspace from history.
            match workspace::workspace_arg_from_argv(&std::env::args().collect::<Vec<_>>()) {
                Some(dir) if dir.is_dir() => {
                    workspace::seed_window_with_workspace(app.handle(), MAIN_WINDOW_LABEL, &dir);
                }
                _ => workspace::seed_window_from_history(app.handle(), MAIN_WINDOW_LABEL),
            }

            workspace::build_workspace_window(app.handle(), MAIN_WINDOW_LABEL)?;

            menu::setup(app)?;

            center::autostart(app.handle());

            os_events::start(app.handle());

            center_events::start(app.handle());

            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while running tauri application");

    app.run(|app_handle, event| {
        // The wildcard arm is mandatory: `RunEvent` is `#[non_exhaustive]`.
        match event {
            #[cfg(target_os = "macos")]
            tauri::RunEvent::Reopen {
                has_visible_windows: false,
                ..
            } => {
                workspace::handle_macos_reopen(app_handle);
            }
            tauri::RunEvent::ExitRequested {
                code: None, api, ..
            } => {
                // Keep the process alive after the last window closes (macOS
                // convention). Programmatic exits carry `code: Some(N)` and
                // terminate as requested.
                api.prevent_exit();
            }
            tauri::RunEvent::Exit => {
                // SIGTERM the center so it can stop its remote-control children.
                tauri::async_runtime::block_on(app_handle.state::<center::Center>().stop());
            }
            _ => {}
        }
    });
}

#[cfg(test)]
mod updater_config_tests {
    //! The updater settings live in `tauri.conf.json` (`plugins.updater`) and are
    //! only parsed at runtime, so a typo would otherwise surface in a release build.
    use serde_json::Value;

    fn conf() -> Value {
        serde_json::from_str(include_str!("../tauri.conf.json")).expect("tauri.conf.json is valid JSON")
    }

    #[test]
    fn updater_plugin_config_loads() {
        let conf = conf();
        let updater = conf["plugins"]["updater"].clone();
        let cfg: tauri_plugin_updater::Config =
            serde_json::from_value(updater).expect("plugins.updater deserializes into the plugin Config");
        assert_eq!(
            cfg.endpoints.iter().map(|u| u.as_str()).collect::<Vec<_>>(),
            ["https://github.com/unagents/bantou/releases/latest/download/latest.json"]
        );
        assert!(!cfg.pubkey.is_empty());
        assert_eq!(conf["bundle"]["createUpdaterArtifacts"], Value::Bool(true));
    }

    #[test]
    fn capabilities_allow_updater_and_relaunch() {
        let caps: Value = serde_json::from_str(include_str!("../capabilities/default.json")).unwrap();
        let perms: Vec<&str> = caps["permissions"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(Value::as_str)
            .collect();
        assert!(perms.contains(&"updater:default"));
        assert!(perms.contains(&"process:default"));
    }
}
