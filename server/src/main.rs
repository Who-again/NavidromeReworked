use std::time::Duration;

use navidrome_reworked_server::{build_app, AppConfig};
use tokio::net::TcpListener;

#[tokio::main(flavor = "multi_thread", worker_threads = 2)]
async fn main() {
    let _ = dotenvy::dotenv();

    let config = AppConfig::from_env().expect("Failed to load server configuration");
    let port = config.port;
    let scan_on_boot = config.scan_on_boot;
    let scan_interval_secs = config.scan_interval_secs;

    let (app, state) = build_app(config).expect("Failed to initialize NavidromeReworked server");

    if scan_on_boot {
        let boot_scanner = state.scanner.clone();
        tokio::spawn(async move {
            let _ = boot_scanner.start_background_scan().await;
        });
    }

    if scan_interval_secs > 0 {
        let periodic_scanner = state.scanner.clone();
        tokio::spawn(async move {
            let mut interval = tokio::time::interval(Duration::from_secs(scan_interval_secs));
            interval.tick().await; // skip immediate tick
            loop {
                interval.tick().await;
                let _ = periodic_scanner.start_background_scan().await;
            }
        });
    }

    let addr = format!("0.0.0.0:{port}");
    let listener = TcpListener::bind(&addr)
        .await
        .unwrap_or_else(|e| panic!("Failed to bind {addr}: {e}"));

    println!("NavidromeReworked all-in-one Rust music server listening on http://{addr}");

    axum::serve(listener, app)
        .with_graceful_shutdown(async {
            let _ = tokio::signal::ctrl_c().await;
        })
        .await
        .expect("server exited with error");
}
