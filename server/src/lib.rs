pub mod app;
pub mod artist_art;
pub mod auth;
pub mod config;
pub mod db;
pub mod metadata;
pub mod plugins;
pub mod scanner;
pub mod subsonic;
pub mod ytdlp;

pub use app::{build_app, AppState};
pub use config::AppConfig;
