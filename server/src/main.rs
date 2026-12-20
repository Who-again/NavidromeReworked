use std::time::Duration;

use navidrome_reworked_server::{build_app, AppConfig, AppState};
use tokio::net::TcpListener;

async fn bind_listener(addr: &str) -> Result<TcpListener, std::io::Error> {
    TcpListener::bind(addr).await
}

fn start_background_tasks(state: &AppState, scan_on_boot: bool, scan_interval_secs: u64) {
    if scan_on_boot {
        let boot_scanner = state.scanner.clone();
        tokio::spawn(async move {
            let _ = boot_scanner.start_background_scan().await;
        });
    }

    let periodic_scanner = state.scanner.clone();
    let mut shutdown_rx = state.shutdown_tx.subscribe();
    let mut scan_interval_rx = state.scan_interval_tx.subscribe();
    let persisted_interval = *scan_interval_rx.borrow();
    let mut current_interval = if persisted_interval > 0 {
        persisted_interval
    } else {
        scan_interval_secs
    };

    tokio::spawn(async move {
        loop {
            if *shutdown_rx.borrow() {
                break;
            }
            if current_interval == 0 {
                tokio::select! {
                    biased;
                    changed = shutdown_rx.changed() => {
                        if changed.is_err() || *shutdown_rx.borrow() {
                            break;
                        }
                    }
                    changed = scan_interval_rx.changed() => {
                        if changed.is_err() {
                            break;
                        }
                        current_interval = *scan_interval_rx.borrow_and_update();
                    }
                }
                continue;
            }

            let mut interval = tokio::time::interval(Duration::from_secs(current_interval));
            interval.tick().await; // skip immediate tick
            loop {
                tokio::select! {
                    biased;
                    changed = shutdown_rx.changed() => {
                        if changed.is_err() || *shutdown_rx.borrow() {
                            return;
                        }
                    }
                    changed = scan_interval_rx.changed() => {
                        if changed.is_err() {
                            return;
                        }
                        let next_interval = *scan_interval_rx.borrow_and_update();
                        if next_interval != current_interval {
                            current_interval = next_interval;
                            break;
                        }
                    }
                    _ = interval.tick() => {
                        let _ = periodic_scanner.start_background_scan().await;
                    }
                }
            }
        }
    });
}

async fn bind_and_start_background_tasks(
    addr: &str,
    state: &AppState,
    scan_on_boot: bool,
    scan_interval_secs: u64,
) -> Result<TcpListener, std::io::Error> {
    let listener = bind_listener(addr).await?;
    start_background_tasks(state, scan_on_boot, scan_interval_secs);
    Ok(listener)
}

async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };

    #[cfg(unix)]
    let terminate = async {
        match tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            Ok(mut sigterm) => {
                sigterm.recv().await;
            }
            Err(_) => {
                std::future::pending::<()>().await;
            }
        }
    };

    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        _ = ctrl_c => {}
        _ = terminate => {}
    }
}

#[tokio::main(flavor = "multi_thread", worker_threads = 2)]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let _ = dotenvy::dotenv();

    let config =
        AppConfig::from_env().map_err(|e| format!("Failed to load server configuration: {e}"))?;
    let port = config.port;
    let scan_on_boot = config.scan_on_boot;
    let scan_interval_secs = config.scan_interval_secs;

    let (app, state) =
        build_app(config).map_err(|e| format!("Failed to initialize NavidromeReworked server: {e}"))?;

    let addr = format!("0.0.0.0:{port}");
    let listener = bind_and_start_background_tasks(&addr, &state, scan_on_boot, scan_interval_secs)
        .await
        .map_err(|e| format!("Failed to bind {addr}: {e}"))?;

    println!("NavidromeReworked all-in-one Rust music server listening on http://{addr}");

    let shutdown_tx = state.shutdown_tx.clone();
    axum::serve(listener, app)
        .with_graceful_shutdown(async move {
            shutdown_signal().await;
            let _ = shutdown_tx.send(true);
        })
        .await?;

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn bind_failure_does_not_spawn_background_scans() {
        let tmp = std::env::temp_dir().join(format!("nd-main-test-{}", uuid::Uuid::new_v4()));
        let data_dir = tmp.join("data");
        let music_dir = tmp.join("music");
        let config = AppConfig::for_test(data_dir, music_dir).unwrap();
        let (_app, state) = build_app(config).unwrap();

        let occupied = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let occupied_addr = occupied.local_addr().unwrap().to_string();

        let res = bind_and_start_background_tasks(&occupied_addr, &state, true, 1).await;
        assert!(res.is_err(), "expected bind to fail on already-bound address");

        tokio::time::sleep(Duration::from_millis(50)).await;
        let status = state.scanner.status().await;
        assert!(!status.scanning, "scanner should not start when bind fails");
        assert_eq!(status.count, 0, "scan count should remain 0 when bind fails");
        assert!(
            status.last_scan.is_none(),
            "last_scan should remain None when bind fails"
        );

        drop(occupied);
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn bind_success_spawns_boot_scan() {
        let tmp = std::env::temp_dir().join(format!("nd-main-ok-test-{}", uuid::Uuid::new_v4()));
        let data_dir = tmp.join("data");
        let music_dir = tmp.join("music");
        let config = AppConfig::for_test(data_dir, music_dir).unwrap();
        let (_app, state) = build_app(config).unwrap();

        let listener = bind_and_start_background_tasks("127.0.0.1:0", &state, true, 0)
            .await
            .expect("expected ephemeral bind to succeed");

        let mut completed = false;
        for _ in 0..40 {
            let status = state.scanner.status().await;
            if status.last_scan.is_some() && !status.scanning {
                completed = true;
                break;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
        assert!(completed, "boot scan should run after bind succeeds");

        drop(listener);
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn shutdown_signal_constructs_and_waits() {
        let res = tokio::time::timeout(Duration::from_millis(10), shutdown_signal()).await;
        assert!(res.is_err(), "shutdown_signal should remain pending until a signal arrives");
    }
}
