mod attachment;
mod auth_webview;
mod center;
mod center_graphql;
mod center_key;
mod center_mcp;
mod center_snippet;
mod error;
mod launch;
mod mcp_app_sandbox;
mod menu;
mod os_events;
mod terminal;
mod workspace;

use tauri::Manager;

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
    // Before anything else (the single-instance socket above all): may start the app again and exit.
    launch::check_at_start();
    ensure_crypto_provider();
    let app = tauri::Builder::default()
        // MUST be the first plugin registered (per the plugin's contract). A
        // second launch of the app is intercepted here and exits; the running
        // instance only brings its one window to the front. The callback fires
        // on a background task, so window work is marshalled onto the main thread.
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            let handle = app.clone();
            if let Err(e) = app.run_on_main_thread(move || {
                workspace::show_main_window(&handle);
            }) {
                eprintln!("failed to dispatch the second launch to the main thread: {e}");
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
        .plugin(tauri_plugin_store::Builder::default().build())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        // The MCP Apps sandbox proxy: an origin of its own, with no capability (see mcp_app_sandbox.rs).
        .register_uri_scheme_protocol(mcp_app_sandbox::SCHEME, |_ctx, request| mcp_app_sandbox::respond(&request))
        .manage(os_events::OsEvents::default())
        .manage(center::Center::default())
        .manage(center_graphql::GraphqlFetches::default())
        .invoke_handler(tauri::generate_handler![
            workspace::pick_directory,
            center::center_get_settings,
            center::center_set_settings,
            center::center_status,
            center::center_regenerate_token,
            center_snippet::center_local_ips,
            center::center_ip_status,
            center_snippet::center_connect_snippets,
            center_snippet::center_parse_connect,
            center_mcp::center_connection,
            center_graphql::center_graphql_fetch,
            center_graphql::center_graphql_cancel,
            attachment::session_attach_paths,
            attachment::session_attach_pick,
            launch::relaunch_app,
            launch::launch_lan_blocked,
            auth_webview::auth_webview_open,
            auth_webview::auth_webview_close,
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
                window.state::<center_graphql::GraphqlFetches>().abort_window(window.label());
                #[cfg(target_os = "macos")]
                workspace::deregister_traffic_light_window(window);
                auth_webview::on_window_destroyed(window);
            }
        })
        .setup(|app| {
            log::info!("bantou {} started", env!("CARGO_PKG_VERSION"));
            if let Some(note) = launch::note() {
                log::warn!("{note}");
            }
            workspace::build_main_window(app.handle())?;

            menu::setup(app)?;

            center::autostart(app.handle());

            os_events::start(app.handle());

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
                workspace::show_main_window(app_handle);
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
                // The restart after an update: only now, with the center stopped.
                launch::relaunch_on_exit();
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
