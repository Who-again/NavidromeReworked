use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Arc;

use axum::routing::post;
use axum::{Json, Router};
use md5::{Digest, Md5};
use navidrome_reworked_server::{build_app, AppConfig};
use serde_json::{json, Value};
use tokio::net::TcpListener;
use tokio::sync::Mutex;

struct TempDirGuard(PathBuf);

impl TempDirGuard {
    fn new(prefix: &str) -> Self {
        let dir = std::env::temp_dir().join(format!("{prefix}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn md5_hex(input: &str) -> String {
    let mut h = Md5::new();
    h.update(input.as_bytes());
    hex::encode(h.finalize())
}

fn subsonic_qs(user: &str, pass: &str, format: &str) -> Vec<(String, String)> {
    let salt = "testsalt99";
    let token = md5_hex(&format!("{pass}{salt}"));
    vec![
        ("u".into(), user.into()),
        ("t".into(), token),
        ("s".into(), salt.into()),
        ("v".into(), "1.16.1".into()),
        ("c".into(), "SymfoniumTest".into()),
        ("f".into(), format.into()),
    ]
}

fn create_test_png(path: &Path) {
    let mut img = image::RgbImage::new(64, 64);
    for (x, y, pixel) in img.enumerate_pixels_mut() {
        *pixel = image::Rgb([(x * 4) as u8, (y * 4) as u8, 200]);
    }
    img.save(path).unwrap();
}

fn ffmpeg_available() -> bool {
    Command::new("ffmpeg")
        .arg("-version")
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

fn generate_fixture_mp3(dest: &Path, cover: &Path, artist: &str, album: &str, title: &str, track: &str) {
    let status = Command::new("ffmpeg")
        .args([
            "-y",
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:duration=2",
            "-i",
        ])
        .arg(cover)
        .args([
            "-map",
            "0:a",
            "-map",
            "1:v",
            "-c:a",
            "libmp3lame",
            "-b:a",
            "128k",
            "-c:v",
            "png",
            "-disposition:v",
            "attached_pic",
            "-id3v2_version",
            "3",
            "-metadata",
            &format!("title={title}"),
            "-metadata",
            &format!("artist={artist}"),
            "-metadata",
            &format!("album_artist={artist}"),
            "-metadata",
            &format!("album={album}"),
            "-metadata",
            &format!("track={track}"),
            "-metadata",
            "date=2024",
            "-metadata",
            "genre=Electronic",
            "-metadata",
            "REPLAYGAIN_TRACK_GAIN=-3.50 dB",
        ])
        .arg(dest)
        .status()
        .expect("ffmpeg should run");
    assert!(status.success(), "ffmpeg failed generating mp3 fixture");
}

fn generate_fixture_opus(dest: &Path, artist: &str, album: &str, title: &str, track: &str) {
    let status = Command::new("ffmpeg")
        .args([
            "-y",
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=660:duration=2",
            "-c:a",
            "libopus",
            "-b:a",
            "96k",
            "-metadata",
            &format!("title={title}"),
            "-metadata",
            &format!("artist={artist}"),
            "-metadata",
            &format!("album_artist={artist}"),
            "-metadata",
            &format!("album={album}"),
            "-metadata",
            &format!("track={track}"),
            "-metadata",
            "date=2025",
            "-metadata",
            "genre=Synthwave",
        ])
        .arg(dest)
        .status()
        .expect("ffmpeg should run");
    assert!(status.success(), "ffmpeg failed generating opus fixture");
}

#[tokio::test]
async fn full_subsonic_opensubsonic_symfonium_and_plugins_e2e() {
    assert!(ffmpeg_available(), "ffmpeg must be installed for audio E2E tests");

    let sandbox = TempDirGuard::new("nd-rust-e2e");
    let data_dir = sandbox.path().join("data");
    let music_dir = sandbox.path().join("music");
    let album_dir = music_dir.join("Daft Demo").join("Neon Horizons");
    std::fs::create_dir_all(&album_dir).unwrap();

    let cover_png = sandbox.path().join("cover_src.png");
    create_test_png(&cover_png);

    let track1 = album_dir.join("01 - Midnight Pulse.mp3");
    let track2 = album_dir.join("02 - Starlight Drive.opus");
    generate_fixture_mp3(
        &track1,
        &cover_png,
        "Daft Demo",
        "Neon Horizons",
        "Midnight Pulse",
        "1",
    );
    generate_fixture_opus(
        &track2,
        "Daft Demo",
        "Neon Horizons",
        "Starlight Drive",
        "2",
    );
    std::fs::write(
        album_dir.join("01 - Midnight Pulse.lrc"),
        "[00:00.50]Neon lights awaken\n[00:01.20]Riding through the night\n",
    )
    .unwrap();

    // Setup webhook plugin receiver before starting main app
    let received_events: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(Vec::new()));
    let received_clone = received_events.clone();
    let hook_app = Router::new().route(
        "/webhook",
        post(move |Json(payload): Json<Value>| {
            let store = received_clone.clone();
            async move {
                store.lock().await.push(payload);
                Json(json!({ "ok": true }))
            }
        }),
    );
    let hook_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let hook_addr = hook_listener.local_addr().unwrap();
    tokio::spawn(async move {
        let _ = axum::serve(hook_listener, hook_app).await;
    });

    let plugins_dir = data_dir.join("plugins").join("e2e-webhook");
    std::fs::create_dir_all(&plugins_dir).unwrap();
    std::fs::write(
        plugins_dir.join("plugin.json"),
        json!({
            "id": "e2e-webhook",
            "name": "E2E Webhook",
            "version": "1.0.0",
            "events": ["track.scrobbled"],
            "enabled": true,
            "hook": {
                "type": "webhook",
                "url": format!("http://{hook_addr}/webhook"),
                "timeoutMs": 3000
            }
        })
        .to_string(),
    )
    .unwrap();

    let cfg = AppConfig::for_test(data_dir.clone(), music_dir.clone()).unwrap();
    let (app, state) = build_app(cfg).unwrap();

    // Deterministic initial library scan
    let scan_res = state.scanner.run_full_scan().await.unwrap();
    assert_eq!(scan_res.count, 2);

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    let base = format!("http://{addr}");
    let http = reqwest::Client::new();

    // 1. Health & Auth bootstrap status
    let health: Value = http
        .get(format!("{base}/api/health"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(health["ok"], true);
    assert_eq!(health["songs"], 2);

    let auth_status: Value = http
        .get(format!("{base}/api/auth/status"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(auth_status["initialized"], true);

    // 2. Ping in JSON & XML + error code verification
    let ping_json: Value = http
        .get(format!("{base}/rest/ping.view"))
        .query(&subsonic_qs("admin", "admin123", "json"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(ping_json["subsonic-response"]["status"], "ok");
    assert_eq!(ping_json["subsonic-response"]["openSubsonic"], true);

    let ping_xml = http
        .get(format!("{base}/rest/ping"))
        .query(&subsonic_qs("admin", "admin123", "xml"))
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    assert!(ping_xml.contains(r#"xmlns="http://subsonic.org/restapi""#));
    assert!(ping_xml.contains(r#"status="ok""#));

    let bad_auth: Value = http
        .get(format!("{base}/rest/ping.view"))
        .query(&subsonic_qs("admin", "wrongpass", "json"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(bad_auth["subsonic-response"]["status"], "failed");
    assert_eq!(bad_auth["subsonic-response"]["error"]["code"], 40);

    // 3. Symfonium POST formPost + License + Extensions + User
    let ext_post: Value = http
        .post(format!("{base}/rest/getOpenSubsonicExtensions"))
        .form(&subsonic_qs("admin", "admin123", "json"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let exts = ext_post["subsonic-response"]["openSubsonicExtensions"]
        .as_array()
        .unwrap();
    assert!(exts.iter().any(|e| e["name"] == "formPost"));
    assert!(exts.iter().any(|e| e["name"] == "songLyrics"));

    let user_res: Value = http
        .get(format!("{base}/rest/getUser.view"))
        .query(&subsonic_qs("admin", "admin123", "json"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(user_res["subsonic-response"]["user"]["adminRole"], true);

    // 4. Empty search3 & XML genres serialization
    let mut s3_params = subsonic_qs("admin", "admin123", "json");
    s3_params.push(("query".into(), "\"\"".into()));
    s3_params.push(("songCount".into(), "100".into()));
    let s3: Value = http
        .get(format!("{base}/rest/search3.view"))
        .query(&s3_params)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let songs = s3["subsonic-response"]["searchResult3"]["song"]
        .as_array()
        .unwrap();
    assert_eq!(songs.len(), 2);
    let mp3_song = songs
        .iter()
        .find(|s| s["title"] == "Midnight Pulse")
        .unwrap()
        .clone();
    let mp3_id = mp3_song["id"].as_str().unwrap().to_string();
    let album_id = mp3_song["albumId"].as_str().unwrap().to_string();
    let artist_id = mp3_song["artistId"].as_str().unwrap().to_string();

    let genres_xml = http
        .get(format!("{base}/rest/getGenres.view"))
        .query(&subsonic_qs("admin", "admin123", "xml"))
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    assert!(genres_xml.contains(">Electronic</genre>"));

    // 5. Album, Artist, ArtistInfo2, MusicDirectory, AlbumList2 byYear & byGenre
    let mut al_params = subsonic_qs("admin", "admin123", "json");
    al_params.push(("id".into(), album_id.clone()));
    let album_res: Value = http
        .get(format!("{base}/rest/getAlbum.view"))
        .query(&al_params)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(album_res["subsonic-response"]["album"]["songCount"], 2);

    let mut ar_params = subsonic_qs("admin", "admin123", "json");
    ar_params.push(("id".into(), artist_id.clone()));
    let artist_res: Value = http
        .get(format!("{base}/rest/getArtist.view"))
        .query(&ar_params)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(artist_res["subsonic-response"]["artist"]["name"], "Daft Demo");

    // 5b. Additional Symfonium & Web UI browse endpoints
    let lic_res: Value = http
        .get(format!("{base}/rest/getLicense.view"))
        .query(&subsonic_qs("admin", "admin123", "json"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(lic_res["subsonic-response"]["license"]["valid"], true);

    let mf_res: Value = http
        .get(format!("{base}/rest/getMusicFolders.view"))
        .query(&subsonic_qs("admin", "admin123", "json"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(mf_res["subsonic-response"]["musicFolders"]["musicFolder"][0]["id"], 1);

    let scan_status: Value = http
        .get(format!("{base}/rest/getScanStatus.view"))
        .query(&subsonic_qs("admin", "admin123", "json"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(scan_status["subsonic-response"]["scanStatus"]["count"], 2);

    let artists_res: Value = http
        .get(format!("{base}/rest/getArtists.view"))
        .query(&subsonic_qs("admin", "admin123", "json"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(artists_res["subsonic-response"]["artists"]["index"][0]["name"], "D");

    let mut by_year_params = subsonic_qs("admin", "admin123", "json");
    by_year_params.push(("type".into(), "byYear".into()));
    by_year_params.push(("fromYear".into(), "2020".into()));
    by_year_params.push(("toYear".into(), "2026".into()));
    let by_year_res: Value = http
        .get(format!("{base}/rest/getAlbumList2.view"))
        .query(&by_year_params)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(by_year_res["subsonic-response"]["albumList2"]["album"].as_array().unwrap().len(), 1);

    let mut by_genre_params = subsonic_qs("admin", "admin123", "json");
    by_genre_params.push(("type".into(), "byGenre".into()));
    by_genre_params.push(("genre".into(), "Electronic".into()));
    let by_genre_res: Value = http
        .get(format!("{base}/rest/getAlbumList2.view"))
        .query(&by_genre_params)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(by_genre_res["subsonic-response"]["albumList2"]["album"].as_array().unwrap().len(), 1);

    let mut s2_params = subsonic_qs("admin", "admin123", "json");
    s2_params.push(("query".into(), "Midnight".into()));
    let s2_res: Value = http
        .get(format!("{base}/rest/search2.view"))
        .query(&s2_params)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(s2_res["subsonic-response"]["searchResult2"]["song"].as_array().unwrap().len(), 1);

    let mut dir_params = subsonic_qs("admin", "admin123", "json");
    dir_params.push(("id".into(), "1".into()));
    let dir_res: Value = http
        .get(format!("{base}/rest/getMusicDirectory.view"))
        .query(&dir_params)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(dir_res["subsonic-response"]["directory"]["child"][0]["isDir"], true);

    let mut random_params = subsonic_qs("admin", "admin123", "json");
    random_params.push(("size".into(), "5".into()));
    let rand_res: Value = http
        .get(format!("{base}/rest/getRandomSongs.view"))
        .query(&random_params)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(rand_res["subsonic-response"]["randomSongs"]["song"].as_array().unwrap().len(), 2);

    let mut top_params = subsonic_qs("admin", "admin123", "json");
    top_params.push(("artist".into(), "Daft Demo".into()));
    let top_res: Value = http
        .get(format!("{base}/rest/getTopSongs.view"))
        .query(&top_params)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(top_res["subsonic-response"]["topSongs"]["song"].as_array().unwrap().len(), 2);

    let mut sim_params = subsonic_qs("admin", "admin123", "json");
    sim_params.push(("id".into(), mp3_id.clone()));
    let sim_res: Value = http
        .get(format!("{base}/rest/getSimilarSongs2.view"))
        .query(&sim_params)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert!(!sim_res["subsonic-response"]["similarSongs2"]["song"].as_array().unwrap().is_empty());

    // 6. Media: Range 206 stream, ffmpeg transcode, resized CoverArt + cache, synced lyrics
    let mut stream_params = subsonic_qs("admin", "admin123", "json");
    stream_params.push(("id".into(), mp3_id.clone()));
    let partial = http
        .get(format!("{base}/rest/stream.view"))
        .query(&stream_params)
        .header("Range", "bytes=0-255")
        .send()
        .await
        .unwrap();
    assert_eq!(partial.status(), reqwest::StatusCode::PARTIAL_CONTENT);
    assert!(partial
        .headers()
        .get("content-range")
        .unwrap()
        .to_str()
        .unwrap()
        .starts_with("bytes 0-255/"));
    assert_eq!(partial.bytes().await.unwrap().len(), 256);

    let mut transcode_params = subsonic_qs("admin", "admin123", "json");
    transcode_params.push(("id".into(), mp3_id.clone()));
    transcode_params.push(("format".into(), "opus".into()));
    transcode_params.push(("maxBitRate".into(), "64".into()));
    transcode_params.push(("timeOffset".into(), "1".into()));
    let tc_res = http
        .get(format!("{base}/rest/stream.view"))
        .query(&transcode_params)
        .send()
        .await
        .unwrap();
    assert_eq!(tc_res.status(), reqwest::StatusCode::OK);
    assert!(!tc_res.bytes().await.unwrap().is_empty());

    let mut art_params = subsonic_qs("admin", "admin123", "json");
    art_params.push(("id".into(), album_id.clone()));
    art_params.push(("size".into(), "128".into()));
    let art_res = http
        .get(format!("{base}/rest/getCoverArt.view"))
        .query(&art_params)
        .send()
        .await
        .unwrap();
    assert_eq!(art_res.status(), reqwest::StatusCode::OK);
    assert_eq!(art_res.headers().get("content-type").unwrap(), "image/jpeg");
    let art_bytes = art_res.bytes().await.unwrap();
    assert!(!art_bytes.is_empty());
    let cover_cache_count = std::fs::read_dir(data_dir.join("cache").join("covers"))
        .unwrap()
        .count();
    assert_eq!(cover_cache_count, 1);

    let mut lyr_params = subsonic_qs("admin", "admin123", "json");
    lyr_params.push(("id".into(), mp3_id.clone()));
    let lyr_res: Value = http
        .get(format!("{base}/rest/getLyricsBySongId.view"))
        .query(&lyr_params)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let sl = &lyr_res["subsonic-response"]["lyricsList"]["structuredLyrics"][0];
    assert_eq!(sl["synced"], true);
    assert_eq!(sl["line"][0]["start"], 500);
    assert_eq!(sl["line"][0]["value"], "Neon lights awaken");

    // 7. Stars, ratings, playlists, play queue, shares
    let mut star_params = subsonic_qs("admin", "admin123", "json");
    star_params.push(("id".into(), mp3_id.clone()));
    http.get(format!("{base}/rest/star.view"))
        .query(&star_params)
        .send()
        .await
        .unwrap();

    let starred: Value = http
        .get(format!("{base}/rest/getStarred2.view"))
        .query(&subsonic_qs("admin", "admin123", "json"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(starred["subsonic-response"]["starred2"]["song"].as_array().unwrap().len(), 1);

    let mut share_params = subsonic_qs("admin", "admin123", "json");
    share_params.push(("id".into(), mp3_id.clone()));
    share_params.push(("description".into(), "E2E Mix".into()));
    let created_share: Value = http
        .get(format!("{base}/rest/createShare.view"))
        .query(&share_params)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let share_id = created_share["subsonic-response"]["shares"]["share"][0]["id"]
        .as_str()
        .unwrap()
        .to_string();
    let share_html = http
        .get(format!("{base}/share/{share_id}"))
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    assert!(share_html.contains("Midnight Pulse"));

    let share_stream = http
        .get(format!("{base}/share/{share_id}/stream/{mp3_id}"))
        .header("Range", "bytes=0-127")
        .send()
        .await
        .unwrap();
    assert_eq!(share_stream.status(), reqwest::StatusCode::PARTIAL_CONTENT);
    assert_eq!(share_stream.bytes().await.unwrap().len(), 128);

    // 7b. Download attachment, setRating, PlayQueue, Playlists CRUD, Radio CRUD, Legacy Lyrics
    let dl_res = http
        .get(format!("{base}/rest/download.view"))
        .query(&stream_params)
        .send()
        .await
        .unwrap();
    assert_eq!(dl_res.status(), reqwest::StatusCode::OK);
    assert!(dl_res
        .headers()
        .get("content-disposition")
        .unwrap()
        .to_str()
        .unwrap()
        .contains("attachment"));

    let mut rate_params = subsonic_qs("admin", "admin123", "json");
    rate_params.push(("id".into(), mp3_id.clone()));
    rate_params.push(("rating".into(), "5".into()));
    http.get(format!("{base}/rest/setRating.view")).query(&rate_params).send().await.unwrap();

    let mut pq_params = subsonic_qs("admin", "admin123", "json");
    pq_params.push(("id".into(), mp3_id.clone()));
    pq_params.push(("current".into(), mp3_id.clone()));
    pq_params.push(("position".into(), "1200".into()));
    http.get(format!("{base}/rest/savePlayQueue.view")).query(&pq_params).send().await.unwrap();
    let pq_res: Value = http
        .get(format!("{base}/rest/getPlayQueue.view"))
        .query(&subsonic_qs("admin", "admin123", "json"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(pq_res["subsonic-response"]["playQueue"]["current"], mp3_id);
    assert_eq!(pq_res["subsonic-response"]["playQueue"]["position"], 1200);

    let mut cp_params = subsonic_qs("admin", "admin123", "json");
    cp_params.push(("name".into(), "Workout Mix".into()));
    cp_params.push(("songId".into(), mp3_id.clone()));
    let cp_res: Value = http
        .get(format!("{base}/rest/createPlaylist.view"))
        .query(&cp_params)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let pl_id = cp_res["subsonic-response"]["playlist"]["id"].as_str().unwrap().to_string();
    assert_eq!(cp_res["subsonic-response"]["playlist"]["songCount"], 1);

    let mut dp_params = subsonic_qs("admin", "admin123", "json");
    dp_params.push(("id".into(), pl_id));
    http.get(format!("{base}/rest/deletePlaylist.view")).query(&dp_params).send().await.unwrap();

    let mut radio_params = subsonic_qs("admin", "admin123", "json");
    radio_params.push(("name".into(), "Nightwave FM".into()));
    radio_params.push(("streamUrl".into(), "https://example.com/stream.mp3".into()));
    http.get(format!("{base}/rest/createInternetRadioStation.view")).query(&radio_params).send().await.unwrap();
    let radios_res: Value = http
        .get(format!("{base}/rest/getInternetRadioStations.view"))
        .query(&subsonic_qs("admin", "admin123", "json"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(radios_res["subsonic-response"]["internetRadioStations"]["internetRadioStation"].as_array().unwrap().len(), 1);

    let mut leg_lyr_params = subsonic_qs("admin", "admin123", "json");
    leg_lyr_params.push(("artist".into(), "Daft Demo".into()));
    leg_lyr_params.push(("title".into(), "Midnight Pulse".into()));
    let leg_lyr: Value = http
        .get(format!("{base}/rest/getLyrics.view"))
        .query(&leg_lyr_params)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert!(leg_lyr["subsonic-response"]["lyrics"]["value"]
        .as_str()
        .unwrap()
        .contains("Neon lights awaken"));

    // Now Playing before scrobble
    let mut np_params = subsonic_qs("admin", "admin123", "json");
    np_params.push(("id".into(), mp3_id.clone()));
    np_params.push(("submission".into(), "false".into()));
    http.get(format!("{base}/rest/scrobble.view")).query(&np_params).send().await.unwrap();
    let np_res: Value = http
        .get(format!("{base}/rest/getNowPlaying.view"))
        .query(&subsonic_qs("admin", "admin123", "json"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(np_res["subsonic-response"]["nowPlaying"]["entry"].as_array().unwrap().len(), 1);

    // 8. Scrobble triggers Webhook Plugin
    let mut scr_params = subsonic_qs("admin", "admin123", "json");
    scr_params.push(("id".into(), mp3_id.clone()));
    scr_params.push(("submission".into(), "true".into()));
    http.get(format!("{base}/rest/scrobble.view"))
        .query(&scr_params)
        .send()
        .await
        .unwrap();

    tokio::time::sleep(std::time::Duration::from_millis(250)).await;
    {
        let evs = received_events.lock().await;
        assert!(!evs.is_empty(), "Webhook plugin did not receive track.scrobbled");
        assert_eq!(evs[0]["type"], "track.scrobbled");
        assert_eq!(evs[0]["song_id"], mp3_id);
    }

    // 9. Instant single-file zero-scan indexing
    let instant_file = album_dir.join("03 - Instant Track.opus");
    generate_fixture_opus(
        &instant_file,
        "Daft Demo",
        "Neon Horizons",
        "Instant Track",
        "3",
    );
    let indexed = state.scanner.index_single_file(&instant_file).await.unwrap();
    let mut song_params = subsonic_qs("admin", "admin123", "json");
    song_params.push(("id".into(), indexed.song_id.clone()));
    let song_res: Value = http
        .get(format!("{base}/rest/getSong.view"))
        .query(&song_params)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(song_res["subsonic-response"]["song"]["title"], "Instant Track");

    // 10. Companion /api/ytdlp + /api/plugins + /api/admin/users auth against local SQLite
    let salt = "hdrsalt";
    let tok = md5_hex(&format!("admin123{salt}"));
    let ytdlp_status: Value = http
        .get(format!("{base}/api/ytdlp/status"))
        .header("x-subsonic-user", "admin")
        .header("x-subsonic-token", &tok)
        .header("x-subsonic-salt", salt)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert!(ytdlp_status["ffmpegAvailable"].as_bool().unwrap());

    let created_user = http
        .post(format!("{base}/api/admin/users"))
        .header("x-subsonic-user", "admin")
        .header("x-subsonic-token", &tok)
        .header("x-subsonic-salt", salt)
        .json(&json!({ "username": "guest", "password": "guestpass", "isAdmin": false }))
        .send()
        .await
        .unwrap();
    assert_eq!(created_user.status(), reqwest::StatusCode::CREATED);
    let created_json: Value = created_user.json().await.unwrap();
    let guest_id = created_json["user"]["id"].as_str().unwrap().to_string();

    let guest_ping: Value = http
        .get(format!("{base}/rest/ping.view"))
        .query(&subsonic_qs("guest", "guestpass", "json"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(guest_ping["subsonic-response"]["status"], "ok");

    // Non-admin RBAC forbidden on admin routes
    let guest_tok = md5_hex(&format!("guestpass{salt}"));
    let forbidden_res = http
        .get(format!("{base}/api/admin/users"))
        .header("x-subsonic-user", "guest")
        .header("x-subsonic-token", &guest_tok)
        .header("x-subsonic-salt", salt)
        .send()
        .await
        .unwrap();
    assert_eq!(forbidden_res.status(), reqwest::StatusCode::FORBIDDEN);

    // Plugin list + toggle builtin.ytdlp -> 503 then 200
    let plugins_res: Value = http
        .get(format!("{base}/api/plugins"))
        .header("x-subsonic-user", "admin")
        .header("x-subsonic-token", &tok)
        .header("x-subsonic-salt", salt)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let plist = plugins_res["plugins"].as_array().unwrap();
    assert!(plist.iter().any(|p| p["id"] == "builtin.ytdlp" && p["enabled"] == true));
    assert!(plist.iter().any(|p| p["id"] == "e2e-webhook" && p["enabled"] == true));

    let disable_res = http
        .post(format!("{base}/api/plugins/builtin.ytdlp/toggle"))
        .header("x-subsonic-user", "admin")
        .header("x-subsonic-token", &tok)
        .header("x-subsonic-salt", salt)
        .json(&json!({ "enabled": false }))
        .send()
        .await
        .unwrap();
    assert_eq!(disable_res.status(), reqwest::StatusCode::OK);

    let ytdlp_disabled = http
        .get(format!("{base}/api/ytdlp/status"))
        .header("x-subsonic-user", "admin")
        .header("x-subsonic-token", &tok)
        .header("x-subsonic-salt", salt)
        .send()
        .await
        .unwrap();
    assert_eq!(ytdlp_disabled.status(), reqwest::StatusCode::SERVICE_UNAVAILABLE);

    let enable_res = http
        .post(format!("{base}/api/plugins/builtin.ytdlp/toggle"))
        .header("x-subsonic-user", "admin")
        .header("x-subsonic-token", &tok)
        .header("x-subsonic-salt", salt)
        .json(&json!({ "enabled": true }))
        .send()
        .await
        .unwrap();
    assert_eq!(enable_res.status(), reqwest::StatusCode::OK);

    let del_user = http
        .delete(format!("{base}/api/admin/users/{guest_id}"))
        .header("x-subsonic-user", "admin")
        .header("x-subsonic-token", &tok)
        .header("x-subsonic-salt", salt)
        .send()
        .await
        .unwrap();
    assert_eq!(del_user.status(), reqwest::StatusCode::OK);
}

fn create_solid_png(path: &Path, rgb: [u8; 3]) {
    let img = image::RgbImage::from_pixel(64, 64, image::Rgb(rgb));
    img.save(path).unwrap();
}

fn classify_quadrant_color(pixel: image::Rgb<u8>) -> &'static str {
    let [r, g, b] = pixel.0;
    if r > 180 && g < 80 && b < 80 {
        "red"
    } else if g > 180 && r < 80 && b < 80 {
        "green"
    } else if b > 180 && r < 80 && g < 80 {
        "blue"
    } else if r > 180 && g > 180 && b < 80 {
        "yellow"
    } else {
        "other"
    }
}

#[tokio::test]
async fn playlist_collage_and_reordering_e2e() {
    assert!(ffmpeg_available(), "ffmpeg must be installed for audio E2E tests");

    let sandbox = TempDirGuard::new("nd-rust-pl-collage");
    let data_dir = sandbox.path().join("data");
    let music_dir = sandbox.path().join("music");
    let artist_dir = music_dir.join("Palette Artist");
    std::fs::create_dir_all(&artist_dir).unwrap();

    let album_specs = [
        ("Album Red", "Red Track", [240, 20, 20]),
        ("Album Green", "Green Track", [20, 240, 20]),
        ("Album Blue", "Blue Track", [20, 20, 240]),
        ("Album Yellow", "Yellow Track", [240, 240, 20]),
    ];

    for (idx, (album, title, rgb)) in album_specs.iter().enumerate() {
        let dir = artist_dir.join(album);
        std::fs::create_dir_all(&dir).unwrap();
        let cover = sandbox.path().join(format!("cover_{idx}.png"));
        create_solid_png(&cover, *rgb);
        let mp3 = dir.join(format!("01 - {title}.mp3"));
        generate_fixture_mp3(&mp3, &cover, "Palette Artist", album, title, "1");
    }

    let cfg = AppConfig::for_test(data_dir, music_dir).unwrap();
    let (app, state) = build_app(cfg).unwrap();
    let scan_res = state.scanner.run_full_scan().await.unwrap();
    assert_eq!(scan_res.count, 4);

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    let base = format!("http://{addr}");
    let http = reqwest::Client::new();

    // Register initial admin user
    http.post(format!("{base}/api/auth/setup"))
        .json(&json!({ "username": "admin", "password": "admin123" }))
        .send()
        .await
        .unwrap();

    // Fetch song IDs via search3
    let mut s_params = subsonic_qs("admin", "admin123", "json");
    s_params.push(("query".into(), "".into()));
    s_params.push(("songCount".into(), "20".into()));
    let s_res: Value = http
        .get(format!("{base}/rest/search3.view"))
        .query(&s_params)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let songs = s_res["subsonic-response"]["searchResult3"]["song"].as_array().unwrap();
    let find_song = |title: &str| -> String {
        songs
            .iter()
            .find(|s| s["title"] == title)
            .unwrap()["id"]
            .as_str()
            .unwrap()
            .to_string()
    };
    let s_red = find_song("Red Track");
    let s_green = find_song("Green Track");
    let s_blue = find_song("Blue Track");
    let s_yellow = find_song("Yellow Track");

    // 1. Create playlist with 1 track -> revisioned pl- coverArt
    let mut cp_params = subsonic_qs("admin", "admin123", "json");
    cp_params.push(("name".into(), "Collage Mix".into()));
    cp_params.push(("songId".into(), s_red.clone()));
    let cp: Value = http
        .get(format!("{base}/rest/createPlaylist.view"))
        .query(&cp_params)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let pl_id = cp["subsonic-response"]["playlist"]["id"].as_str().unwrap().to_string();
    let cover_1 = cp["subsonic-response"]["playlist"]["coverArt"].as_str().unwrap().to_string();
    assert!(cover_1.starts_with(&format!("{pl_id}_")), "expected revisioned coverArt, got {cover_1}");

    // Set comment & public flag to confirm reordering preserves them
    let mut meta_params = subsonic_qs("admin", "admin123", "json");
    meta_params.push(("playlistId".into(), pl_id.clone()));
    meta_params.push(("comment".into(), "Studio collage".into()));
    meta_params.push(("public".into(), "true".into()));
    http.get(format!("{base}/rest/updatePlaylist.view"))
        .query(&meta_params)
        .send()
        .await
        .unwrap();

    // Helper to fetch and decode cover art
    let fetch_cover = |cover_id: String| {
        let http = http.clone();
        let base = base.clone();
        async move {
            let mut qs = subsonic_qs("admin", "admin123", "json");
            qs.push(("id".into(), cover_id));
            qs.push(("size".into(), "100".into()));
            let resp = http
                .get(format!("{base}/rest/getCoverArt.view"))
                .query(&qs)
                .send()
                .await
                .unwrap();
            assert_eq!(resp.status(), reqwest::StatusCode::OK);
            let bytes = resp.bytes().await.unwrap();
            image::load_from_memory(&bytes).unwrap().to_rgb8()
        }
    };

    // 2. Add 2nd distinct album -> checkerboard [red, green, green, red]
    let mut add2 = subsonic_qs("admin", "admin123", "json");
    add2.push(("playlistId".into(), pl_id.clone()));
    add2.push(("songIdToAdd".into(), s_green.clone()));
    http.get(format!("{base}/rest/updatePlaylist.view")).query(&add2).send().await.unwrap();

    let mut gp_qs = subsonic_qs("admin", "admin123", "json");
    gp_qs.push(("id".into(), pl_id.clone()));
    let gp2: Value = http.get(format!("{base}/rest/getPlaylist.view")).query(&gp_qs).send().await.unwrap().json().await.unwrap();
    let cover_2 = gp2["subsonic-response"]["playlist"]["coverArt"].as_str().unwrap().to_string();
    assert_ne!(cover_2, cover_1);
    let img2 = fetch_cover(cover_2.clone()).await;
    assert_eq!(classify_quadrant_color(*img2.get_pixel(25, 25)), "red");
    assert_eq!(classify_quadrant_color(*img2.get_pixel(75, 25)), "green");
    assert_eq!(classify_quadrant_color(*img2.get_pixel(25, 75)), "green");
    assert_eq!(classify_quadrant_color(*img2.get_pixel(75, 75)), "red");

    // 3. Add 3rd distinct album -> [red, green, blue, red]
    let mut add3 = subsonic_qs("admin", "admin123", "json");
    add3.push(("playlistId".into(), pl_id.clone()));
    add3.push(("songIdToAdd".into(), s_blue.clone()));
    http.get(format!("{base}/rest/updatePlaylist.view")).query(&add3).send().await.unwrap();
    let gp3: Value = http.get(format!("{base}/rest/getPlaylist.view")).query(&gp_qs).send().await.unwrap().json().await.unwrap();
    let cover_3 = gp3["subsonic-response"]["playlist"]["coverArt"].as_str().unwrap().to_string();
    assert_ne!(cover_3, cover_2);
    let img3 = fetch_cover(cover_3.clone()).await;
    assert_eq!(classify_quadrant_color(*img3.get_pixel(25, 25)), "red");
    assert_eq!(classify_quadrant_color(*img3.get_pixel(75, 25)), "green");
    assert_eq!(classify_quadrant_color(*img3.get_pixel(25, 75)), "blue");
    assert_eq!(classify_quadrant_color(*img3.get_pixel(75, 75)), "red");

    // 4. Add 4th distinct album -> 2x2 [red, green, blue, yellow] and check getPlaylists + bare pl-id
    let mut add4 = subsonic_qs("admin", "admin123", "json");
    add4.push(("playlistId".into(), pl_id.clone()));
    add4.push(("songIdToAdd".into(), s_yellow.clone()));
    http.get(format!("{base}/rest/updatePlaylist.view")).query(&add4).send().await.unwrap();

    let pls: Value = http
        .get(format!("{base}/rest/getPlaylists.view"))
        .query(&subsonic_qs("admin", "admin123", "json"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let cover_4 = pls["subsonic-response"]["playlists"]["playlist"][0]["coverArt"]
        .as_str()
        .unwrap()
        .to_string();
    assert_ne!(cover_4, cover_3);
    let img4 = fetch_cover(cover_4.clone()).await;
    assert_eq!(classify_quadrant_color(*img4.get_pixel(25, 25)), "red");
    assert_eq!(classify_quadrant_color(*img4.get_pixel(75, 25)), "green");
    assert_eq!(classify_quadrant_color(*img4.get_pixel(25, 75)), "blue");
    assert_eq!(classify_quadrant_color(*img4.get_pixel(75, 75)), "yellow");

    // Bare playlist ID without _rev must also serve the collage
    let img_bare = fetch_cover(pl_id.clone()).await;
    assert_eq!(classify_quadrant_color(*img_bare.get_pixel(75, 75)), "yellow");

    // 5. Reorder via POST createPlaylist (application/x-www-form-urlencoded) -> reversed order
    let mut form_body = vec![
        ("playlistId".to_string(), pl_id.clone()),
        ("songId".to_string(), s_yellow.clone()),
        ("songId".to_string(), s_blue.clone()),
        ("songId".to_string(), s_green.clone()),
        ("songId".to_string(), s_red.clone()),
    ];
    let _ = &mut form_body;
    let reordered: Value = http
        .post(format!("{base}/rest/createPlaylist.view"))
        .query(&subsonic_qs("admin", "admin123", "json"))
        .form(&form_body)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let pl_reordered = &reordered["subsonic-response"]["playlist"];
    assert_eq!(pl_reordered["comment"], "Studio collage");
    assert_eq!(pl_reordered["public"], true);
    let entries = pl_reordered["entry"].as_array().unwrap();
    assert_eq!(entries[0]["id"], s_yellow);
    assert_eq!(entries[1]["id"], s_blue);
    assert_eq!(entries[2]["id"], s_green);
    assert_eq!(entries[3]["id"], s_red);

    let cover_reordered = pl_reordered["coverArt"].as_str().unwrap().to_string();
    assert_ne!(cover_reordered, cover_4);
    let img_reordered = fetch_cover(cover_reordered).await;
    assert_eq!(classify_quadrant_color(*img_reordered.get_pixel(25, 25)), "yellow");
    assert_eq!(classify_quadrant_color(*img_reordered.get_pixel(75, 25)), "blue");
    assert_eq!(classify_quadrant_color(*img_reordered.get_pixel(25, 75)), "green");
    assert_eq!(classify_quadrant_color(*img_reordered.get_pixel(75, 75)), "red");
}

fn subsonic_headers(user: &str, pass: &str) -> reqwest::header::HeaderMap {
    let salt = "hdrsalt42";
    let token = md5_hex(&format!("{pass}{salt}"));
    let mut headers = reqwest::header::HeaderMap::new();
    headers.insert("x-subsonic-user", user.parse().unwrap());
    headers.insert("x-subsonic-token", token.parse().unwrap());
    headers.insert("x-subsonic-salt", salt.parse().unwrap());
    headers
}

#[tokio::test]
async fn auth_setup_invites_registration_self_service_and_admin_rbac() {
    let sandbox = TempDirGuard::new("nd-auth-flow-e2e");
    let data_dir = sandbox.path().join("data");
    let music_dir = sandbox.path().join("music");
    let static_dir = sandbox.path().join("static");
    std::fs::create_dir_all(&data_dir).unwrap();
    std::fs::create_dir_all(&music_dir).unwrap();
    std::fs::create_dir_all(&static_dir).unwrap();
    std::fs::write(
        static_dir.join("index.html"),
        "<!doctype html><html><body>SPA</body></html>",
    )
    .unwrap();

    let mut cfg = AppConfig::for_test(data_dir, music_dir).unwrap();
    cfg.admin_user = None;
    cfg.admin_pass = None;
    cfg.serve_static = true;
    cfg.static_dir = static_dir;

    let (app, _state) = build_app(cfg).unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    let base = format!("http://{addr}");
    let http = reqwest::Client::new();

    // 1. Fresh boot -> uninitialized, register blocked
    let status: Value = http
        .get(format!("{base}/api/auth/status"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(status["initialized"], false);
    assert_eq!(status["allowPublicSignup"], false);
    assert_eq!(status["hasActiveInvites"], false);

    let pre_reg = http
        .post(format!("{base}/api/auth/register"))
        .json(&json!({ "username": "early", "password": "pw1" }))
        .send()
        .await
        .unwrap();
    assert_eq!(pre_reg.status(), reqwest::StatusCode::FORBIDDEN);

    // 2. First-boot setup creates admin, duplicate setup is blocked (409)
    let setup_res = http
        .post(format!("{base}/api/auth/setup"))
        .json(&json!({
            "username": "boss",
            "password": "InitialPassword!",
            "email": "boss@example.com"
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(setup_res.status(), reqwest::StatusCode::CREATED);
    let setup_body: Value = setup_res.json().await.unwrap();
    assert_eq!(setup_body["user"]["username"], "boss");
    assert_eq!(setup_body["user"]["isAdmin"], true);

    let dup_setup = http
        .post(format!("{base}/api/auth/setup"))
        .json(&json!({ "username": "boss2", "password": "pw2" }))
        .send()
        .await
        .unwrap();
    assert_eq!(dup_setup.status(), reqwest::StatusCode::CONFLICT);

    // 3. Self-service /api/auth/me: fetch, wrong currentPassword -> 400, update -> token refresh
    let me: Value = http
        .get(format!("{base}/api/auth/me"))
        .headers(subsonic_headers("boss", "InitialPassword!"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(me["user"]["username"], "boss");
    assert_eq!(me["user"]["email"], "boss@example.com");

    let bad_pw = http
        .put(format!("{base}/api/auth/me"))
        .headers(subsonic_headers("boss", "InitialPassword!"))
        .json(&json!({
            "currentPassword": "WrongPassword",
            "newPassword": "UpdatedPassword!"
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(bad_pw.status(), reqwest::StatusCode::BAD_REQUEST);

    let updated_me = http
        .put(format!("{base}/api/auth/me"))
        .headers(subsonic_headers("boss", "InitialPassword!"))
        .json(&json!({
            "email": "admin@music.local",
            "currentPassword": "InitialPassword!",
            "newPassword": "UpdatedPassword!"
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(updated_me.status(), reqwest::StatusCode::OK);
    let updated_me_body: Value = updated_me.json().await.unwrap();
    assert_eq!(updated_me_body["user"]["email"], "admin@music.local");

    let old_token_res = http
        .get(format!("{base}/api/auth/me"))
        .headers(subsonic_headers("boss", "InitialPassword!"))
        .send()
        .await
        .unwrap();
    assert_eq!(old_token_res.status(), reqwest::StatusCode::UNAUTHORIZED);

    let new_token_res = http
        .get(format!("{base}/api/auth/me"))
        .headers(subsonic_headers("boss", "UpdatedPassword!"))
        .send()
        .await
        .unwrap();
    assert_eq!(new_token_res.status(), reqwest::StatusCode::OK);

    // 4. Registration closed by default -> invite required
    let closed_reg = http
        .post(format!("{base}/api/auth/register"))
        .json(&json!({ "username": "alice", "password": "alicepass" }))
        .send()
        .await
        .unwrap();
    assert_eq!(closed_reg.status(), reqwest::StatusCode::FORBIDDEN);

    // Admin creates single-use invite
    let inv_res = http
        .post(format!("{base}/api/admin/invites"))
        .headers(subsonic_headers("boss", "UpdatedPassword!"))
        .json(&json!({ "label": "Alice phone", "maxUses": 1 }))
        .send()
        .await
        .unwrap();
    assert_eq!(inv_res.status(), reqwest::StatusCode::CREATED);
    let inv_body: Value = inv_res.json().await.unwrap();
    let invite_id = inv_body["invite"]["id"].as_str().unwrap().to_string();
    let invite_code = inv_body["invite"]["code"].as_str().unwrap().to_string();

    let status_with_inv: Value = http
        .get(format!("{base}/api/auth/status"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(status_with_inv["hasActiveInvites"], true);

    // Duplicate username does NOT consume invite
    let dup_with_inv = http
        .post(format!("{base}/api/auth/register"))
        .json(&json!({
            "username": "boss",
            "password": "pw",
            "inviteCode": invite_code
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(dup_with_inv.status(), reqwest::StatusCode::CONFLICT);

    let invites_after_dup: Value = http
        .get(format!("{base}/api/admin/invites"))
        .headers(subsonic_headers("boss", "UpdatedPassword!"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(invites_after_dup["invites"][0]["useCount"], 0);

    // Valid invite registration -> creates non-admin Member
    let alice_reg = http
        .post(format!("{base}/api/auth/register"))
        .json(&json!({
            "username": "alice",
            "password": "alicepass",
            "email": "alice@example.com",
            "inviteCode": invite_code
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(alice_reg.status(), reqwest::StatusCode::CREATED);
    let alice_body: Value = alice_reg.json().await.unwrap();
    assert_eq!(alice_body["user"]["isAdmin"], false);

    // Exhausted single-use invite fails
    let reuse_inv = http
        .post(format!("{base}/api/auth/register"))
        .json(&json!({
            "username": "bob",
            "password": "bobpass",
            "inviteCode": invite_code
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(reuse_inv.status(), reqwest::StatusCode::BAD_REQUEST);

    // 5. Non-admin RBAC checks on /api/admin/*
    for path in ["/api/admin/users", "/api/admin/settings", "/api/admin/invites"] {
        let forbidden = http
            .get(format!("{base}{path}"))
            .headers(subsonic_headers("alice", "alicepass"))
            .send()
            .await
            .unwrap();
        assert_eq!(forbidden.status(), reqwest::StatusCode::FORBIDDEN);
    }

    // 6. Admin toggles public sign-up -> Bob registers without invite -> admin deletes invite
    let toggle_pub = http
        .put(format!("{base}/api/admin/settings"))
        .headers(subsonic_headers("boss", "UpdatedPassword!"))
        .json(&json!({ "allowPublicSignup": true }))
        .send()
        .await
        .unwrap();
    assert_eq!(toggle_pub.status(), reqwest::StatusCode::OK);

    let bob_reg = http
        .post(format!("{base}/api/auth/register"))
        .json(&json!({ "username": "bob", "password": "bobpass" }))
        .send()
        .await
        .unwrap();
    assert_eq!(bob_reg.status(), reqwest::StatusCode::CREATED);
    assert_eq!(bob_reg.json::<Value>().await.unwrap()["user"]["isAdmin"], false);

    let del_inv = http
        .delete(format!("{base}/api/admin/invites/{invite_id}"))
        .headers(subsonic_headers("boss", "UpdatedPassword!"))
        .send()
        .await
        .unwrap();
    assert_eq!(del_inv.status(), reqwest::StatusCode::OK);

    // 7. SPA deep-link routes return 200 OK with index.html; unknown /api/* returns JSON 404
    let spa_res = http
        .get(format!("{base}/settings?section=admin"))
        .send()
        .await
        .unwrap();
    assert_eq!(spa_res.status(), reqwest::StatusCode::OK);
    let spa_body = spa_res.text().await.unwrap();
    assert!(spa_body.contains("SPA"));

    let api_404 = http
        .get(format!("{base}/api/nonexistent-endpoint"))
        .send()
        .await
        .unwrap();
    assert_eq!(api_404.status(), reqwest::StatusCode::NOT_FOUND);
    let api_404_json: Value = api_404.json().await.unwrap();
    assert_eq!(api_404_json["error"], "API route not found");
}

#[tokio::test]
async fn subsonic_rbac_radio_scan_and_share_ownership_e2e() {
    assert!(ffmpeg_available(), "ffmpeg must be installed for audio E2E tests");

    let sandbox = TempDirGuard::new("nd-rbac-share-e2e");
    let data_dir = sandbox.path().join("data");
    let music_dir = sandbox.path().join("music");
    let album_dir = music_dir.join("RBAC Artist").join("RBAC Album");
    std::fs::create_dir_all(&album_dir).unwrap();

    let cover_png = sandbox.path().join("cover.png");
    create_test_png(&cover_png);
    let track1 = album_dir.join("01 - RBAC Track.mp3");
    generate_fixture_mp3(
        &track1,
        &cover_png,
        "RBAC Artist",
        "RBAC Album",
        "RBAC Track",
        "1",
    );

    let cfg = AppConfig::for_test(data_dir, music_dir).unwrap();
    let (app, state) = build_app(cfg).unwrap();
    let scan_res = state.scanner.run_full_scan().await.unwrap();
    assert_eq!(scan_res.count, 1);

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    let base = format!("http://{addr}");
    let http = reqwest::Client::new();

    // Create non-admin member "alice"
    let create_alice = http
        .post(format!("{base}/api/admin/users"))
        .headers(subsonic_headers("admin", "admin123"))
        .json(&json!({ "username": "alice", "password": "alicepass", "isAdmin": false }))
        .send()
        .await
        .unwrap();
    assert_eq!(create_alice.status(), reqwest::StatusCode::CREATED);

    // Find song id
    let mut s_params = subsonic_qs("admin", "admin123", "json");
    s_params.push(("query".into(), "".into()));
    let s_res: Value = http
        .get(format!("{base}/rest/search3.view"))
        .query(&s_params)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let song_id = s_res["subsonic-response"]["searchResult3"]["song"][0]["id"]
        .as_str()
        .unwrap()
        .to_string();

    // Admin creates a radio station
    let mut cr_params = subsonic_qs("admin", "admin123", "json");
    cr_params.push(("name".into(), "Admin FM".into()));
    cr_params.push(("streamUrl".into(), "https://example.com/admin.mp3".into()));
    let cr_res: Value = http
        .get(format!("{base}/rest/createInternetRadioStation.view"))
        .query(&cr_params)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(cr_res["subsonic-response"]["status"], "ok");

    let radios: Value = http
        .get(format!("{base}/rest/getInternetRadioStations.view"))
        .query(&subsonic_qs("alice", "alicepass", "json"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(radios["subsonic-response"]["status"], "ok");
    let radio_id = radios["subsonic-response"]["internetRadioStations"]["internetRadioStation"][0]["id"]
        .as_str()
        .unwrap()
        .to_string();

    // Non-admin receives Subsonic error 50 on startScan & radio writes
    let scan_deny: Value = http
        .get(format!("{base}/rest/startScan.view"))
        .query(&subsonic_qs("alice", "alicepass", "json"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(scan_deny["subsonic-response"]["status"], "failed");
    assert_eq!(scan_deny["subsonic-response"]["error"]["code"], 50);

    let mut alice_cr = subsonic_qs("alice", "alicepass", "json");
    alice_cr.push(("name".into(), "Rogue FM".into()));
    alice_cr.push(("streamUrl".into(), "https://example.com/rogue.mp3".into()));
    let cr_deny: Value = http
        .get(format!("{base}/rest/createInternetRadioStation.view"))
        .query(&alice_cr)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(cr_deny["subsonic-response"]["status"], "failed");
    assert_eq!(cr_deny["subsonic-response"]["error"]["code"], 50);

    let mut alice_ur = subsonic_qs("alice", "alicepass", "json");
    alice_ur.push(("id".into(), radio_id.clone()));
    alice_ur.push(("name".into(), "Hijacked FM".into()));
    alice_ur.push(("streamUrl".into(), "https://example.com/hijacked.mp3".into()));
    let ur_deny: Value = http
        .get(format!("{base}/rest/updateInternetRadioStation.view"))
        .query(&alice_ur)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(ur_deny["subsonic-response"]["status"], "failed");
    assert_eq!(ur_deny["subsonic-response"]["error"]["code"], 50);

    let mut alice_dr = subsonic_qs("alice", "alicepass", "json");
    alice_dr.push(("id".into(), radio_id));
    let dr_deny: Value = http
        .get(format!("{base}/rest/deleteInternetRadioStation.view"))
        .query(&alice_dr)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(dr_deny["subsonic-response"]["status"], "failed");
    assert_eq!(dr_deny["subsonic-response"]["error"]["code"], 50);

    // Admin creates a share; non-admin gets Subsonic error 50 on updateShare
    let mut admin_share_qs = subsonic_qs("admin", "admin123", "json");
    admin_share_qs.push(("id".into(), song_id.clone()));
    admin_share_qs.push(("description".into(), "Admin Share".into()));
    let admin_share: Value = http
        .get(format!("{base}/rest/createShare.view"))
        .query(&admin_share_qs)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let admin_share_id = admin_share["subsonic-response"]["shares"]["share"][0]["id"]
        .as_str()
        .unwrap()
        .to_string();

    let mut alice_ush_qs = subsonic_qs("alice", "alicepass", "json");
    alice_ush_qs.push(("id".into(), admin_share_id));
    alice_ush_qs.push(("description".into(), "Hacked".into()));
    let ush_deny: Value = http
        .get(format!("{base}/rest/updateShare.view"))
        .query(&alice_ush_qs)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(ush_deny["subsonic-response"]["status"], "failed");
    assert_eq!(ush_deny["subsonic-response"]["error"]["code"], 50);

    // Share owner creates an expired share, then clears expiration with expires=0
    let mut alice_share_qs = subsonic_qs("alice", "alicepass", "json");
    alice_share_qs.push(("id".into(), song_id));
    alice_share_qs.push(("description".into(), "Temp Share".into()));
    alice_share_qs.push(("expires".into(), "1000".into()));
    let alice_share: Value = http
        .get(format!("{base}/rest/createShare.view"))
        .query(&alice_share_qs)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let alice_share_id = alice_share["subsonic-response"]["shares"]["share"][0]["id"]
        .as_str()
        .unwrap()
        .to_string();

    let expired_res = http
        .get(format!("{base}/share/{alice_share_id}"))
        .send()
        .await
        .unwrap();
    assert_eq!(expired_res.status(), reqwest::StatusCode::GONE);

    let mut clear_exp_qs = subsonic_qs("alice", "alicepass", "json");
    clear_exp_qs.push(("id".into(), alice_share_id.clone()));
    clear_exp_qs.push(("expires".into(), "0".into()));
    let clear_exp_res: Value = http
        .get(format!("{base}/rest/updateShare.view"))
        .query(&clear_exp_qs)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(clear_exp_res["subsonic-response"]["status"], "ok");

    let unexp_res = http
        .get(format!("{base}/share/{alice_share_id}"))
        .send()
        .await
        .unwrap();
    assert_eq!(unexp_res.status(), reqwest::StatusCode::OK);
}

#[tokio::test]
async fn ytdlp_ssrf_per_user_isolation_redaction_and_remote_fallback_e2e() {
    use axum::routing::get;

    // Mock legacy Navidrome server for remote fallback test
    let mock_navidrome = Router::new().route(
        "/rest/ping.view",
        get(|| async { Json(json!({ "subsonic-response": { "status": "ok" } })) }),
    );
    let mock_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let mock_addr = mock_listener.local_addr().unwrap();
    tokio::spawn(async move {
        let _ = axum::serve(mock_listener, mock_navidrome).await;
    });
    let mock_url = format!("http://{mock_addr}");

    let sandbox = TempDirGuard::new("nd-ytdlp-sec-e2e");
    let data_dir = sandbox.path().join("data");
    let music_dir = sandbox.path().join("music");
    std::fs::create_dir_all(&data_dir).unwrap();
    std::fs::create_dir_all(&music_dir).unwrap();

    let mut cfg = AppConfig::for_test(data_dir, music_dir).unwrap();
    cfg.internal_navidrome_url = Some(mock_url);
    cfg.ytdlp_path = "nonexistent-ytdlp-bin-for-test".to_string();
    let (app, _state) = build_app(cfg).unwrap();

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    let base = format!("http://{addr}");
    let http = reqwest::Client::new();

    // Create non-admin user alice
    let create_alice = http
        .post(format!("{base}/api/admin/users"))
        .headers(subsonic_headers("admin", "admin123"))
        .json(&json!({ "username": "alice", "password": "alicepass", "isAdmin": false }))
        .send()
        .await
        .unwrap();
    assert_eq!(create_alice.status(), reqwest::StatusCode::CREATED);

    // 1. Status redaction: admin sees musicLibraryPath and internalNavidromeUrl; non-admin gets redacted
    let admin_status: Value = http
        .get(format!("{base}/api/ytdlp/status"))
        .headers(subsonic_headers("admin", "admin123"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert!(!admin_status["musicLibraryPath"].as_str().unwrap().is_empty());
    assert!(admin_status["internalNavidromeUrl"].is_string());

    let alice_status_resp = http
        .get(format!("{base}/api/ytdlp/status"))
        .headers(subsonic_headers("alice", "alicepass"))
        .send()
        .await
        .unwrap();
    assert_eq!(alice_status_resp.status(), reqwest::StatusCode::OK);
    let alice_status: Value = alice_status_resp.json().await.unwrap();
    assert_eq!(alice_status["musicLibraryPath"], "");
    assert!(alice_status["internalNavidromeUrl"].is_null());

    // 2. SSRF blocking on /api/ytdlp/inspect and /api/ytdlp/download -> 400
    for bad_url in ["http://127.0.0.1:4533", "http://169.254.169.254/latest/meta-data/"] {
        let inspect_res = http
            .post(format!("{base}/api/ytdlp/inspect"))
            .headers(subsonic_headers("alice", "alicepass"))
            .json(&json!({ "url": bad_url }))
            .send()
            .await
            .unwrap();
        assert_eq!(
            inspect_res.status(),
            reqwest::StatusCode::BAD_REQUEST,
            "expected 400 on /inspect for {bad_url}"
        );

        let dl_res = http
            .post(format!("{base}/api/ytdlp/download"))
            .headers(subsonic_headers("alice", "alicepass"))
            .json(&json!({
                "url": bad_url,
                "artist": "Test Artist",
                "album": "Test Album",
                "title": "Test Track",
                "options": {}
            }))
            .send()
            .await
            .unwrap();
        assert_eq!(
            dl_res.status(),
            reqwest::StatusCode::BAD_REQUEST,
            "expected 400 on /download for {bad_url}"
        );
    }

    // 3. Per-user job isolation: admin enqueues job, alice cannot see or cancel it
    let admin_dl = http
        .post(format!("{base}/api/ytdlp/download"))
        .headers(subsonic_headers("admin", "admin123"))
        .json(&json!({
            "url": "https://music.youtube.com/watch?v=123",
            "artist": "Admin Artist",
            "album": "Admin Album",
            "title": "Admin Track",
            "options": {}
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(admin_dl.status(), reqwest::StatusCode::ACCEPTED);
    let admin_job_id = admin_dl.json::<Value>().await.unwrap()["job"]["id"]
        .as_str()
        .unwrap()
        .to_string();

    let alice_jobs: Value = http
        .get(format!("{base}/api/ytdlp/jobs"))
        .headers(subsonic_headers("alice", "alicepass"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(
        alice_jobs["jobs"].as_array().unwrap().len(),
        0,
        "non-admin should not see admin jobs"
    );

    let alice_cancel = http
        .delete(format!("{base}/api/ytdlp/jobs/{admin_job_id}"))
        .headers(subsonic_headers("alice", "alicepass"))
        .send()
        .await
        .unwrap();
    assert_eq!(alice_cancel.status(), reqwest::StatusCode::NOT_FOUND);

    // Admin still sees their job
    let admin_jobs: Value = http
        .get(format!("{base}/api/ytdlp/jobs"))
        .headers(subsonic_headers("admin", "admin123"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(admin_jobs["jobs"].as_array().unwrap().len(), 1);

    // 3b. SSE /api/ytdlp/events filters initial snapshot & live events per user
    let mut sse_resp = http
        .get(format!("{base}/api/ytdlp/events"))
        .headers(subsonic_headers("alice", "alicepass"))
        .send()
        .await
        .unwrap();
    assert_eq!(sse_resp.status(), reqwest::StatusCode::OK);
    let first_chunk = tokio::time::timeout(
        std::time::Duration::from_secs(3),
        sse_resp.chunk(),
    )
    .await
    .unwrap()
    .unwrap()
    .unwrap();
    let sse_text = String::from_utf8_lossy(&first_chunk);
    assert!(
        sse_text.contains(r#""jobs":[]"#),
        "expected empty initial SSE snapshot for non-admin, got: {sse_text}"
    );
    assert!(
        !sse_text.contains(&admin_job_id),
        "non-admin SSE leaked admin job id"
    );

    // Trigger another admin job while alice's SSE stream is open, then trigger alice's own job
    let admin_dl2 = http
        .post(format!("{base}/api/ytdlp/download"))
        .headers(subsonic_headers("admin", "admin123"))
        .json(&json!({
            "url": "https://music.youtube.com/watch?v=456",
            "artist": "Admin Artist 2",
            "album": "Admin Album 2",
            "title": "Admin Secret Track",
            "options": {}
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(admin_dl2.status(), reqwest::StatusCode::ACCEPTED);
    let admin_job2_id = admin_dl2.json::<Value>().await.unwrap()["job"]["id"]
        .as_str()
        .unwrap()
        .to_string();

    let alice_dl = http
        .post(format!("{base}/api/ytdlp/download"))
        .headers(subsonic_headers("alice", "alicepass"))
        .json(&json!({
            "url": "https://music.youtube.com/watch?v=789",
            "artist": "Alice Artist",
            "album": "Alice Album",
            "title": "Alice Own Track",
            "options": {}
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(alice_dl.status(), reqwest::StatusCode::ACCEPTED);
    let alice_job_id = alice_dl.json::<Value>().await.unwrap()["job"]["id"]
        .as_str()
        .unwrap()
        .to_string();

    let mut collected_sse = String::new();
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(3);
    while tokio::time::Instant::now() < deadline && !collected_sse.contains(&alice_job_id) {
        if let Ok(Ok(Some(chunk))) = tokio::time::timeout(
            std::time::Duration::from_millis(500),
            sse_resp.chunk(),
        )
        .await
        {
            collected_sse.push_str(&String::from_utf8_lossy(&chunk));
        }
    }
    assert!(
        collected_sse.contains(&alice_job_id),
        "expected alice to receive her own job over SSE"
    );
    assert!(
        !collected_sse.contains(&admin_job2_id) && !collected_sse.contains("Admin Secret Track"),
        "non-admin SSE leaked admin's live job event: {collected_sse}"
    );
    drop(sse_resp);

    // 4. Remote fallback user is ALWAYS non-admin (isAdmin: false, 403 on /api/admin/users)
    let remote_me_res = http
        .get(format!("{base}/api/auth/me"))
        .headers(subsonic_headers("remote_ghost", "remotepass"))
        .send()
        .await
        .unwrap();
    assert_eq!(remote_me_res.status(), reqwest::StatusCode::OK);
    let remote_me: Value = remote_me_res.json().await.unwrap();
    assert_eq!(remote_me["user"]["isAdmin"], false);
    assert_eq!(remote_me["user"]["isRemote"], true);

    let remote_admin_res = http
        .get(format!("{base}/api/admin/users"))
        .headers(subsonic_headers("remote_ghost", "remotepass"))
        .send()
        .await
        .unwrap();
    assert_eq!(remote_admin_res.status(), reqwest::StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn task5_playlist_cascade_prune_auth_and_missing_id_e2e() {
    assert!(ffmpeg_available(), "ffmpeg must be installed for audio E2E tests");

    let sandbox = TempDirGuard::new("nd-task5-playlist-e2e");
    let data_dir = sandbox.path().join("data");
    let music_dir = sandbox.path().join("music");
    let album_dir = music_dir.join("Cascade Artist").join("Cascade Album");
    std::fs::create_dir_all(&album_dir).unwrap();

    let track_a = album_dir.join("01 - Track A.opus");
    let track_b = album_dir.join("02 - Track B.opus");
    let track_c = album_dir.join("03 - Track C.opus");
    generate_fixture_opus(&track_a, "Cascade Artist", "Cascade Album", "Track A", "1");
    generate_fixture_opus(&track_b, "Cascade Artist", "Cascade Album", "Track B", "2");
    generate_fixture_opus(&track_c, "Cascade Artist", "Cascade Album", "Track C", "3");

    let cfg = AppConfig::for_test(data_dir, music_dir).unwrap();
    let (app, state) = build_app(cfg).unwrap();
    state.scanner.run_full_scan().await.unwrap();
    state
        .db
        .create_user(
            "alice",
            &state.auth.encrypt_password("alicepass").unwrap(),
            None,
            false,
        )
        .unwrap();
    state
        .db
        .create_user(
            "bob",
            &state.auth.encrypt_password("bobpass").unwrap(),
            None,
            false,
        )
        .unwrap();

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    let base = format!("http://{addr}");
    let http = reqwest::Client::new();

    let mut search_qs = subsonic_qs("alice", "alicepass", "json");
    search_qs.push(("query".into(), "".into()));
    search_qs.push(("songCount".into(), "10".into()));
    let sr: Value = http
        .get(format!("{base}/rest/search3.view"))
        .query(&search_qs)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let songs = sr["subsonic-response"]["searchResult3"]["song"].as_array().unwrap();
    let find_id = |title: &str| {
        songs
            .iter()
            .find(|s| s["title"] == title)
            .unwrap()["id"]
            .as_str()
            .unwrap()
            .to_string()
    };
    let id_a = find_id("Track A");
    let id_b = find_id("Track B");
    let id_c = find_id("Track C");

    // 1. Missing playlistId on createPlaylist returns Subsonic Error 70 (does NOT create row)
    let mut missing_cp = subsonic_qs("alice", "alicepass", "json");
    missing_cp.push(("playlistId".into(), "missing-id".into()));
    missing_cp.push(("name".into(), "Test".into()));
    let missing_res: Value = http
        .get(format!("{base}/rest/createPlaylist.view"))
        .query(&missing_cp)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(missing_res["subsonic-response"]["status"], "failed");
    assert_eq!(missing_res["subsonic-response"]["error"]["code"], 70);

    let mut check_missing = subsonic_qs("alice", "alicepass", "json");
    check_missing.push(("id".into(), "missing-id".into()));
    let get_missing: Value = http
        .get(format!("{base}/rest/getPlaylist.view"))
        .query(&check_missing)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(get_missing["subsonic-response"]["error"]["code"], 70);

    // 2. Alice creates playlist [A, B, C]
    let mut cp_qs = subsonic_qs("alice", "alicepass", "json");
    cp_qs.push(("name".into(), "Cascade Mix".into()));
    cp_qs.push(("songId".into(), id_a.clone()));
    cp_qs.push(("songId".into(), id_b.clone()));
    cp_qs.push(("songId".into(), id_c.clone()));
    let cp_res: Value = http
        .get(format!("{base}/rest/createPlaylist.view"))
        .query(&cp_qs)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let pl_id = cp_res["subsonic-response"]["playlist"]["id"].as_str().unwrap().to_string();
    assert_eq!(cp_res["subsonic-response"]["playlist"]["songCount"], 3);

    // 3. Bob (non-admin) gets Error 50 on updatePlaylist and createPlaylist?playlistId=...
    let mut bob_upd = subsonic_qs("bob", "bobpass", "json");
    bob_upd.push(("playlistId".into(), pl_id.clone()));
    bob_upd.push(("name".into(), "Hijacked".into()));
    let bob_upd_res: Value = http
        .get(format!("{base}/rest/updatePlaylist.view"))
        .query(&bob_upd)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(bob_upd_res["subsonic-response"]["status"], "failed");
    assert_eq!(bob_upd_res["subsonic-response"]["error"]["code"], 50);

    let mut bob_rep = subsonic_qs("bob", "bobpass", "json");
    bob_rep.push(("playlistId".into(), pl_id.clone()));
    bob_rep.push(("songId".into(), id_a.clone()));
    let bob_rep_res: Value = http
        .get(format!("{base}/rest/createPlaylist.view"))
        .query(&bob_rep)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(bob_rep_res["subsonic-response"]["status"], "failed");
    assert_eq!(bob_rep_res["subsonic-response"]["error"]["code"], 50);

    // 4. Admin CAN updatePlaylist on Alice's playlist
    let mut admin_upd = subsonic_qs("admin", "admin123", "json");
    admin_upd.push(("playlistId".into(), pl_id.clone()));
    admin_upd.push(("comment".into(), "Admin curated".into()));
    let admin_upd_res: Value = http
        .get(format!("{base}/rest/updatePlaylist.view"))
        .query(&admin_upd)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(admin_upd_res["subsonic-response"]["status"], "ok");

    // 5. Delete Track A from disk and rescan -> playlist_tracks pruned & resequenced
    std::fs::remove_file(&track_a).unwrap();
    state.scanner.run_full_scan().await.unwrap();

    let pls_res: Value = http
        .get(format!("{base}/rest/getPlaylists.view"))
        .query(&subsonic_qs("alice", "alicepass", "json"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let pl_list = pls_res["subsonic-response"]["playlists"]["playlist"].as_array().unwrap();
    assert_eq!(pl_list.len(), 1);
    assert_eq!(pl_list[0]["songCount"], 2);

    let mut gp_qs = subsonic_qs("alice", "alicepass", "json");
    gp_qs.push(("id".into(), pl_id.clone()));
    let gp_res: Value = http
        .get(format!("{base}/rest/getPlaylist.view"))
        .query(&gp_qs)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let entries = gp_res["subsonic-response"]["playlist"]["entry"].as_array().unwrap();
    assert_eq!(entries.len(), 2);
    assert_eq!(entries[0]["id"], id_b);
    assert_eq!(entries[1]["id"], id_c);

    // Removing index 0 must remove Track B, leaving only [Track C]
    let mut rem0 = subsonic_qs("alice", "alicepass", "json");
    rem0.push(("playlistId".into(), pl_id.clone()));
    rem0.push(("songIndexToRemove".into(), "0".into()));
    let rem0_res: Value = http
        .get(format!("{base}/rest/updatePlaylist.view"))
        .query(&rem0)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(rem0_res["subsonic-response"]["status"], "ok");

    let gp_after: Value = http
        .get(format!("{base}/rest/getPlaylist.view"))
        .query(&gp_qs)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let after_entries = gp_after["subsonic-response"]["playlist"]["entry"].as_array().unwrap();
    assert_eq!(after_entries.len(), 1);
    assert_eq!(after_entries[0]["id"], id_c);
}

#[tokio::test]
async fn task5_per_user_play_stats_and_now_playing_safety_e2e() {
    assert!(ffmpeg_available(), "ffmpeg must be installed for audio E2E tests");

    let sandbox = TempDirGuard::new("nd-task5-stats-np-e2e");
    let data_dir = sandbox.path().join("data");
    let music_dir = sandbox.path().join("music");
    let album1_dir = music_dir.join("Stats Artist").join("Alpha Album");
    let album2_dir = music_dir.join("Stats Artist").join("Beta Album");
    std::fs::create_dir_all(&album1_dir).unwrap();
    std::fs::create_dir_all(&album2_dir).unwrap();

    generate_fixture_opus(&album1_dir.join("01 - Song A.opus"), "Stats Artist", "Alpha Album", "Song A", "1");
    generate_fixture_opus(&album2_dir.join("01 - Song B.opus"), "Stats Artist", "Beta Album", "Song B", "1");

    let cfg = AppConfig::for_test(data_dir, music_dir).unwrap();
    let (app, state) = build_app(cfg).unwrap();
    state.scanner.run_full_scan().await.unwrap();
    state
        .db
        .create_user(
            "alice",
            &state.auth.encrypt_password("alicepass").unwrap(),
            None,
            false,
        )
        .unwrap();
    state
        .db
        .create_user(
            "bob",
            &state.auth.encrypt_password("bobpass").unwrap(),
            None,
            false,
        )
        .unwrap();

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    let base = format!("http://{addr}");
    let http = reqwest::Client::new();

    let mut search_qs = subsonic_qs("alice", "alicepass", "json");
    search_qs.push(("query".into(), "".into()));
    search_qs.push(("albumCount".into(), "10".into()));
    search_qs.push(("songCount".into(), "10".into()));
    let sr: Value = http
        .get(format!("{base}/rest/search3.view"))
        .query(&search_qs)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let songs = sr["subsonic-response"]["searchResult3"]["song"].as_array().unwrap();
    let albums = sr["subsonic-response"]["searchResult3"]["album"].as_array().unwrap();
    let song_a = songs.iter().find(|s| s["title"] == "Song A").unwrap()["id"].as_str().unwrap().to_string();
    let song_b = songs.iter().find(|s| s["title"] == "Song B").unwrap()["id"].as_str().unwrap().to_string();
    let album_a = albums.iter().find(|a| a["name"] == "Alpha Album").unwrap()["id"].as_str().unwrap().to_string();

    // 1. scrobble?submission=false with nonexistent song returns Error 70 & does NOT populate getNowPlaying
    let mut bad_np = subsonic_qs("alice", "alicepass", "json");
    bad_np.push(("id".into(), "nonexistent-song-id".into()));
    bad_np.push(("submission".into(), "false".into()));
    let bad_np_res: Value = http
        .get(format!("{base}/rest/scrobble.view"))
        .query(&bad_np)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(bad_np_res["subsonic-response"]["status"], "failed");
    assert_eq!(bad_np_res["subsonic-response"]["error"]["code"], 70);

    let np_empty: Value = http
        .get(format!("{base}/rest/getNowPlaying.view"))
        .query(&subsonic_qs("alice", "alicepass", "json"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(np_empty["subsonic-response"]["nowPlaying"]["entry"].as_array().unwrap().len(), 0);

    // 2. Playing Song A then Song B from same user+client replaces Song A (count == 1)
    let mut np_a = subsonic_qs("alice", "alicepass", "json");
    np_a.push(("id".into(), song_a.clone()));
    np_a.push(("submission".into(), "false".into()));
    http.get(format!("{base}/rest/scrobble.view")).query(&np_a).send().await.unwrap();

    let mut np_b = subsonic_qs("alice", "alicepass", "json");
    np_b.push(("id".into(), song_b.clone()));
    np_b.push(("submission".into(), "false".into()));
    http.get(format!("{base}/rest/scrobble.view")).query(&np_b).send().await.unwrap();

    let np_one: Value = http
        .get(format!("{base}/rest/getNowPlaying.view"))
        .query(&subsonic_qs("alice", "alicepass", "json"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let np_entries = np_one["subsonic-response"]["nowPlaying"]["entry"].as_array().unwrap();
    assert_eq!(np_entries.len(), 1);
    assert_eq!(np_entries[0]["id"], song_b);

    // 3. Alice scrobbles Song A (submission=true) -> isolated per-user play stats
    let mut scr_a = subsonic_qs("alice", "alicepass", "json");
    scr_a.push(("id".into(), song_a.clone()));
    scr_a.push(("submission".into(), "true".into()));
    http.get(format!("{base}/rest/scrobble.view")).query(&scr_a).send().await.unwrap();

    let mut get_sa_alice = subsonic_qs("alice", "alicepass", "json");
    get_sa_alice.push(("id".into(), song_a.clone()));
    let alice_song: Value = http
        .get(format!("{base}/rest/getSong.view"))
        .query(&get_sa_alice)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(alice_song["subsonic-response"]["song"]["playCount"], 1);
    assert!(alice_song["subsonic-response"]["song"]["played"].is_string());

    let mut get_sa_bob = subsonic_qs("bob", "bobpass", "json");
    get_sa_bob.push(("id".into(), song_a.clone()));
    let bob_song: Value = http
        .get(format!("{base}/rest/getSong.view"))
        .query(&get_sa_bob)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(bob_song["subsonic-response"]["song"]["playCount"], 0);
    assert!(bob_song["subsonic-response"]["song"]["played"].is_null());

    let mut get_aa_bob = subsonic_qs("bob", "bobpass", "json");
    get_aa_bob.push(("id".into(), album_a.clone()));
    let bob_album: Value = http
        .get(format!("{base}/rest/getAlbum.view"))
        .query(&get_aa_bob)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(bob_album["subsonic-response"]["album"]["playCount"], 0);
    assert!(bob_album["subsonic-response"]["album"]["played"].is_null());

    let mut freq_alice = subsonic_qs("alice", "alicepass", "json");
    freq_alice.push(("type".into(), "frequent".into()));
    let alice_freq: Value = http
        .get(format!("{base}/rest/getAlbumList2.view"))
        .query(&freq_alice)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let alice_albums = alice_freq["subsonic-response"]["albumList2"]["album"].as_array().unwrap();
    assert_eq!(alice_albums[0]["id"], album_a);
    assert_eq!(alice_albums[0]["playCount"], 1);

    let mut freq_bob = subsonic_qs("bob", "bobpass", "json");
    freq_bob.push(("type".into(), "frequent".into()));
    let bob_freq: Value = http
        .get(format!("{base}/rest/getAlbumList2.view"))
        .query(&freq_bob)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let bob_albums = bob_freq["subsonic-response"]["albumList2"]["album"].as_array().unwrap();
    for al in bob_albums {
        assert_eq!(al["playCount"], 0);
        assert!(al["played"].is_null());
    }
}

#[tokio::test]
async fn task5_get_now_playing_future_timestamp_does_not_underflow() {
    use navidrome_reworked_server::subsonic::{rest_router, NowPlayingEntry, SubsonicState};

    let sandbox = TempDirGuard::new("nd-task5-np-underflow");
    let data_dir = sandbox.path().join("data");
    let music_dir = sandbox.path().join("music");
    std::fs::create_dir_all(&data_dir).unwrap();
    std::fs::create_dir_all(&music_dir).unwrap();

    let cfg = AppConfig::for_test(data_dir, music_dir).unwrap();
    let (_app, state) = build_app(cfg).unwrap();
    let user = state.db.find_user_by_username("admin").unwrap().unwrap();

    // Seed one song via scan commit
    let track = navidrome_reworked_server::db::UpsertTrackData {
        song_id: "song-future-1".to_string(),
        rel_path: "a/1.opus".to_string(),
        parent_dir: "a".to_string(),
        title: "Future Song".to_string(),
        sort_title: "future song".to_string(),
        album_id: "al-future-1".to_string(),
        album_name: "Future Album".to_string(),
        album_sort_name: "future album".to_string(),
        artist_id: "ar-future-1".to_string(),
        artist_name: "Future Artist".to_string(),
        artist_sort_name: "future artist".to_string(),
        album_artist_id: "ar-future-1".to_string(),
        album_artist_name: "Future Artist".to_string(),
        album_artist_sort_name: "future artist".to_string(),
        display_artist: "Future Artist".to_string(),
        display_album_artist: "Future Artist".to_string(),
        artists_json: "[]".to_string(),
        album_artists_json: "[]".to_string(),
        track: Some(1),
        disc_number: Some(1),
        year: Some(2026),
        genre: None,
        genres_json: "[]".to_string(),
        is_compilation: false,
        has_embedded_art: false,
        folder_art_path: None,
        artist_art_path: None,
        cover_art_id: None,
        size: 1024,
        mtime_ms: 1000,
        content_type: "audio/ogg".to_string(),
        suffix: "opus".to_string(),
        duration: 120,
        bit_rate: Some(128),
        bit_depth: None,
        sampling_rate: Some(48000),
        channel_count: Some(2),
        bpm: None,
        comment: None,
        rg_track_gain: None,
        rg_album_gain: None,
        rg_track_peak: None,
        rg_album_peak: None,
    };
    state
        .db
        .commit_scan_changes(&[track], &std::collections::HashSet::new(), false)
        .unwrap();

    let artist_art = std::sync::Arc::new(
        navidrome_reworked_server::artist_art::ArtistArtService::new(
            state.config.data_dir.clone(),
            state.config.ytdlp_path.clone(),
            false,
        ),
    );
    let sub_state = SubsonicState::new(
        state.db.clone(),
        state.auth.clone(),
        state.scanner.clone(),
        state.event_bus.clone(),
        state.config.clone(),
        artist_art,
    );
    sub_state.now_playing.write().await.insert(
        format!("{}::FutureClient", user.id),
        NowPlayingEntry {
            song_id: "song-future-1".to_string(),
            user_id: user.id.clone(),
            username: user.username.clone(),
            player_name: "FutureClient".to_string(),
            updated_at_ms: u64::MAX,
        },
    );

    let app = rest_router(sub_state);
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });

    let http = reqwest::Client::new();
    let resp = http
        .get(format!("http://{addr}/rest/getNowPlaying.view"))
        .query(&subsonic_qs("admin", "admin123", "json"))
        .send()
        .await
        .unwrap();
    assert_eq!(resp.status(), reqwest::StatusCode::OK);
    let body: Value = resp.json().await.unwrap();
    let entries = body["subsonic-response"]["nowPlaying"]["entry"].as_array().unwrap();
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0]["minutesAgo"], 0);
}

#[tokio::test]
async fn task7_private_playlist_collage_auth_and_cache_control_e2e() {
    assert!(ffmpeg_available(), "ffmpeg must be installed for audio E2E tests");

    let sandbox = TempDirGuard::new("nd-task7-priv-collage");
    let data_dir = sandbox.path().join("data");
    let music_dir = sandbox.path().join("music");
    let album_dir = music_dir.join("Private Artist").join("Private Album");
    std::fs::create_dir_all(&album_dir).unwrap();

    let cover_path = album_dir.join("cover.png");
    let mut rgba = image::RgbaImage::new(64, 64);
    for (x, y, px) in rgba.enumerate_pixels_mut() {
        *px = image::Rgba([(x * 4) as u8, (y * 4) as u8, 220, 200]);
    }
    image::DynamicImage::ImageRgba8(rgba)
        .save_with_format(&cover_path, image::ImageFormat::Png)
        .unwrap();

    let track_path = album_dir.join("01 - Secret.opus");
    generate_fixture_opus(&track_path, "Private Artist", "Private Album", "Secret Track", "1");

    let cfg = AppConfig::for_test(data_dir.clone(), music_dir).unwrap();
    let (app, state) = build_app(cfg).unwrap();
    state.scanner.run_full_scan().await.unwrap();

    state
        .db
        .create_user(
            "alice",
            &state.auth.encrypt_password("alicepass").unwrap(),
            None,
            false,
        )
        .unwrap();
    state
        .db
        .create_user(
            "bob",
            &state.auth.encrypt_password("bobpass").unwrap(),
            None,
            false,
        )
        .unwrap();

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    let base = format!("http://{addr}");
    let http = reqwest::Client::new();

    let mut search_qs = subsonic_qs("alice", "alicepass", "json");
    search_qs.push(("query".into(), "".into()));
    search_qs.push(("songCount".into(), "10".into()));
    let sr: Value = http
        .get(format!("{base}/rest/search3.view"))
        .query(&search_qs)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let song_id = sr["subsonic-response"]["searchResult3"]["song"][0]["id"]
        .as_str()
        .unwrap()
        .to_string();

    let mut cp_qs = subsonic_qs("alice", "alicepass", "json");
    cp_qs.push(("name".into(), "Alice Secret Mix".into()));
    cp_qs.push(("songId".into(), song_id));
    let cp_res: Value = http
        .get(format!("{base}/rest/createPlaylist.view"))
        .query(&cp_qs)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let pl_id = cp_res["subsonic-response"]["playlist"]["id"]
        .as_str()
        .unwrap()
        .to_string();
    let pl_cover = cp_res["subsonic-response"]["playlist"]["coverArt"]
        .as_str()
        .unwrap()
        .to_string();
    let bare_uuid = pl_id.strip_prefix("pl-").unwrap_or(&pl_id).to_string();

    // Non-owner regular user gets Subsonic Error 50 on revisioned, pl-id, and bare ID
    for cid in [&pl_cover, &pl_id, &bare_uuid] {
        let mut qs = subsonic_qs("bob", "bobpass", "json");
        qs.push(("id".into(), cid.clone()));
        let resp: Value = http
            .get(format!("{base}/rest/getCoverArt.view"))
            .query(&qs)
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(resp["subsonic-response"]["status"], "failed");
        assert_eq!(
            resp["subsonic-response"]["error"]["code"], 50,
            "bob must get Error 50 for Alice's private playlist cover ({cid})"
        );
    }

    // Owner gets 200 OK with Cache-Control: private, max-age=300
    // Also verify size=100 and size=120 both bucket to _128 (single cache file)
    for (cid, sz) in [(&pl_cover, "100"), (&pl_id, "120")] {
        let mut qs = subsonic_qs("alice", "alicepass", "json");
        qs.push(("id".into(), cid.clone()));
        qs.push(("size".into(), sz.into()));
        let resp = http
            .get(format!("{base}/rest/getCoverArt.view"))
            .query(&qs)
            .send()
            .await
            .unwrap();
        assert_eq!(resp.status(), reqwest::StatusCode::OK);
        assert_eq!(
            resp.headers()
                .get("cache-control")
                .and_then(|v| v.to_str().ok()),
            Some("private, max-age=300"),
            "private playlist cover must set private Cache-Control"
        );
    }
    let cache_files: Vec<String> = std::fs::read_dir(data_dir.join("cache").join("covers"))
        .unwrap()
        .flatten()
        .map(|e| e.file_name().to_string_lossy().to_string())
        .collect();
    assert_eq!(cache_files.len(), 1, "100 and 120 must bucket to single 128 cache entry: {cache_files:?}");
    assert!(cache_files[0].ends_with("_128"), "expected _128 bucket, got {:?}", cache_files);

    // Admin can access private playlist cover, still with private Cache-Control
    let mut admin_qs = subsonic_qs("admin", "admin123", "json");
    admin_qs.push(("id".into(), pl_cover.clone()));
    admin_qs.push(("size".into(), "100".into()));
    let admin_resp = http
        .get(format!("{base}/rest/getCoverArt.view"))
        .query(&admin_qs)
        .send()
        .await
        .unwrap();
    assert_eq!(admin_resp.status(), reqwest::StatusCode::OK);
    assert_eq!(
        admin_resp
            .headers()
            .get("cache-control")
            .and_then(|v| v.to_str().ok()),
        Some("private, max-age=300")
    );

    // Making playlist public switches Cache-Control to public, max-age=604800
    let mut pub_qs = subsonic_qs("alice", "alicepass", "json");
    pub_qs.push(("playlistId".into(), pl_id.clone()));
    pub_qs.push(("public".into(), "true".into()));
    http.get(format!("{base}/rest/updatePlaylist.view"))
        .query(&pub_qs)
        .send()
        .await
        .unwrap();
    let mut bob_pub_qs = subsonic_qs("bob", "bobpass", "json");
    bob_pub_qs.push(("id".into(), pl_cover));
    bob_pub_qs.push(("size".into(), "100".into()));
    let bob_pub_resp = http
        .get(format!("{base}/rest/getCoverArt.view"))
        .query(&bob_pub_qs)
        .send()
        .await
        .unwrap();
    assert_eq!(bob_pub_resp.status(), reqwest::StatusCode::OK);
    assert_eq!(
        bob_pub_resp
            .headers()
            .get("cache-control")
            .and_then(|v| v.to_str().ok()),
        Some("public, max-age=604800")
    );
}

#[tokio::test]
async fn task7_non_ascii_download_content_disposition_e2e() {
    assert!(ffmpeg_available(), "ffmpeg must be installed for audio E2E tests");

    let sandbox = TempDirGuard::new("nd-task7-nonascii-dl");
    let data_dir = sandbox.path().join("data");
    let music_dir = sandbox.path().join("music");
    let album_dir = music_dir.join("Utada").join("First Love");
    std::fs::create_dir_all(&album_dir).unwrap();

    let non_ascii_track = album_dir.join("01 - First Love.opus");
    generate_fixture_opus(
        &non_ascii_track,
        "宇多田ヒカル",
        "First Love",
        "First Love (花)",
        "1",
    );

    let cfg = AppConfig::for_test(data_dir, music_dir).unwrap();
    let (app, state) = build_app(cfg).unwrap();
    state.scanner.run_full_scan().await.unwrap();

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    let base = format!("http://{addr}");
    let http = reqwest::Client::new();

    let mut search_qs = subsonic_qs("admin", "admin123", "json");
    search_qs.push(("query".into(), "".into()));
    search_qs.push(("songCount".into(), "10".into()));
    let sr: Value = http
        .get(format!("{base}/rest/search3.view"))
        .query(&search_qs)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let song_id = sr["subsonic-response"]["searchResult3"]["song"][0]["id"]
        .as_str()
        .unwrap()
        .to_string();

    let mut dl_qs = subsonic_qs("admin", "admin123", "json");
    dl_qs.push(("id".into(), song_id));
    let dl_resp = http
        .get(format!("{base}/rest/download.view"))
        .query(&dl_qs)
        .send()
        .await
        .unwrap();
    assert_eq!(dl_resp.status(), reqwest::StatusCode::OK);
    let cd = dl_resp
        .headers()
        .get("content-disposition")
        .expect("Content-Disposition header must be present for non-ASCII song")
        .to_str()
        .unwrap();
    assert!(cd.contains("attachment; filename=\""), "unexpected CD: {cd}");
    assert!(cd.contains("filename*=UTF-8''"), "missing RFC 5987 filename*: {cd}");
}

#[tokio::test]
async fn task7_missing_file_transcode_returns_subsonic_error_70_e2e() {
    assert!(ffmpeg_available(), "ffmpeg must be installed for audio E2E tests");

    let sandbox = TempDirGuard::new("nd-task7-missing-tc");
    let data_dir = sandbox.path().join("data");
    let music_dir = sandbox.path().join("music");
    let del_dir = music_dir.join("Missing").join("Album");
    std::fs::create_dir_all(&del_dir).unwrap();

    let deleted_track = del_dir.join("01 - Vanished.opus");
    generate_fixture_opus(
        &deleted_track,
        "Ghost Artist",
        "Ghost Album",
        "Vanished Track",
        "1",
    );

    let cfg = AppConfig::for_test(data_dir, music_dir).unwrap();
    let (app, state) = build_app(cfg).unwrap();
    state.scanner.run_full_scan().await.unwrap();

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    let base = format!("http://{addr}");
    let http = reqwest::Client::new();

    let mut search_qs = subsonic_qs("admin", "admin123", "json");
    search_qs.push(("query".into(), "".into()));
    search_qs.push(("songCount".into(), "10".into()));
    let sr: Value = http
        .get(format!("{base}/rest/search3.view"))
        .query(&search_qs)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let vanished_id = sr["subsonic-response"]["searchResult3"]["song"][0]["id"]
        .as_str()
        .unwrap()
        .to_string();

    std::fs::remove_file(&deleted_track).unwrap();
    let mut tc_qs = subsonic_qs("admin", "admin123", "json");
    tc_qs.push(("id".into(), vanished_id));
    tc_qs.push(("format".into(), "mp3".into()));
    let tc_resp = http
        .get(format!("{base}/rest/stream.view"))
        .query(&tc_qs)
        .send()
        .await
        .unwrap();
    let tc_body = tc_resp.bytes().await.unwrap();
    let tc_json: Value = serde_json::from_slice(&tc_body)
        .expect("missing-file transcode should return Subsonic JSON Error 70, not empty audio");
    assert_eq!(tc_json["subsonic-response"]["status"], "failed");
    assert_eq!(tc_json["subsonic-response"]["error"]["code"], 70);
}

#[tokio::test]
async fn task7_multi_range_stream_returns_200_full_audio_e2e() {
    assert!(ffmpeg_available(), "ffmpeg must be installed for audio E2E tests");

    let sandbox = TempDirGuard::new("nd-task7-multirange");
    let data_dir = sandbox.path().join("data");
    let music_dir = sandbox.path().join("music");
    let album_dir = music_dir.join("Range Artist").join("Range Album");
    std::fs::create_dir_all(&album_dir).unwrap();

    let track_path = album_dir.join("01 - Range.opus");
    generate_fixture_opus(&track_path, "Range Artist", "Range Album", "Range Track", "1");
    let full_len = std::fs::metadata(&track_path).unwrap().len() as usize;

    let cfg = AppConfig::for_test(data_dir, music_dir).unwrap();
    let (app, state) = build_app(cfg).unwrap();
    state.scanner.run_full_scan().await.unwrap();

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    let base = format!("http://{addr}");
    let http = reqwest::Client::new();

    let mut search_qs = subsonic_qs("admin", "admin123", "json");
    search_qs.push(("query".into(), "".into()));
    search_qs.push(("songCount".into(), "10".into()));
    let sr: Value = http
        .get(format!("{base}/rest/search3.view"))
        .query(&search_qs)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let song_id = sr["subsonic-response"]["searchResult3"]["song"][0]["id"]
        .as_str()
        .unwrap()
        .to_string();

    let mut mr_qs = subsonic_qs("admin", "admin123", "json");
    mr_qs.push(("id".into(), song_id));
    let mr_resp = http
        .get(format!("{base}/rest/stream.view"))
        .query(&mr_qs)
        .header("Range", "bytes=0-10, 20-30")
        .send()
        .await
        .unwrap();
    assert_eq!(mr_resp.status(), reqwest::StatusCode::OK);
    let mr_bytes = mr_resp.bytes().await.unwrap();
    assert_eq!(mr_bytes.len(), full_len);
}

#[tokio::test]
async fn task8_subsonic_xml_opensubsonic_compliance_e2e() {
    assert!(ffmpeg_available(), "ffmpeg must be installed for audio E2E tests");

    let sandbox = TempDirGuard::new("nd-task8-compliance");
    let data_dir = sandbox.path().join("data");
    let music_dir = sandbox.path().join("music");

    // Artist 1: Has cover art & genre
    let covered_dir = music_dir.join("Covered Artist").join("Covered Album");
    std::fs::create_dir_all(&covered_dir).unwrap();
    let cover_png = sandbox.path().join("cover_src.png");
    create_test_png(&cover_png);
    let covered_track = covered_dir.join("01 - Covered Track.mp3");
    generate_fixture_mp3(
        &covered_track,
        &cover_png,
        "Covered Artist",
        "Covered Album",
        "Covered Track",
        "1",
    );

    // Artist 2: No cover art & no genre metadata -> coverArt and genre are None
    let bare_dir = music_dir.join("Bare Artist").join("Bare Album");
    std::fs::create_dir_all(&bare_dir).unwrap();
    let bare_track = bare_dir.join("01 - Bare Track.opus");
    let status = Command::new("ffmpeg")
        .args([
            "-y",
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=520:duration=2",
            "-c:a",
            "libopus",
            "-b:a",
            "96k",
            "-metadata",
            "title=Bare Track",
            "-metadata",
            "artist=Bare Artist",
            "-metadata",
            "album_artist=Bare Artist",
            "-metadata",
            "album=Bare Album",
            "-metadata",
            "track=1",
        ])
        .arg(&bare_track)
        .status()
        .expect("ffmpeg should run");
    assert!(status.success(), "ffmpeg failed generating bare opus fixture");

    let cfg = AppConfig::for_test(data_dir, music_dir).unwrap();
    let (app, state) = build_app(cfg).unwrap();
    let scan_res = state.scanner.run_full_scan().await.unwrap();
    assert_eq!(scan_res.count, 2);

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    let base = format!("http://{addr}");
    let http = reqwest::Client::new();

    // 1. /rest/ping.VIEW case-insensitive suffix returns status == "ok"
    let ping_upper: Value = http
        .get(format!("{base}/rest/ping.VIEW"))
        .query(&subsonic_qs("admin", "admin123", "json"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(ping_upper["subsonic-response"]["status"], "ok");

    // Fetch IDs via search3
    let mut s3_qs = subsonic_qs("admin", "admin123", "json");
    s3_qs.push(("query".into(), "".into()));
    s3_qs.push(("songCount".into(), "10".into()));
    let s3: Value = http
        .get(format!("{base}/rest/search3.view"))
        .query(&s3_qs)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let songs = s3["subsonic-response"]["searchResult3"]["song"].as_array().unwrap();
    let covered_song = songs.iter().find(|s| s["title"] == "Covered Track").unwrap();
    let covered_song_id = covered_song["id"].as_str().unwrap().to_string();
    let covered_artist_id = covered_song["artistId"].as_str().unwrap().to_string();

    let bare_song = songs.iter().find(|s| s["title"] == "Bare Track").unwrap();
    let bare_song_id = bare_song["id"].as_str().unwrap().to_string();
    let bare_artist_id = bare_song["artistId"].as_str().unwrap().to_string();
    let bare_album_id = bare_song["albumId"].as_str().unwrap().to_string();

    // 2. /rest/setRating.view missing rating returns Error 10 and preserves existing rating
    let mut rate_set = subsonic_qs("admin", "admin123", "json");
    rate_set.push(("id".into(), covered_song_id.clone()));
    rate_set.push(("rating".into(), "4".into()));
    let rate_ok: Value = http
        .get(format!("{base}/rest/setRating.view"))
        .query(&rate_set)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(rate_ok["subsonic-response"]["status"], "ok");

    let mut rate_missing = subsonic_qs("admin", "admin123", "json");
    rate_missing.push(("id".into(), covered_song_id.clone()));
    let rate_err: Value = http
        .get(format!("{base}/rest/setRating.view"))
        .query(&rate_missing)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(rate_err["subsonic-response"]["status"], "failed");
    assert_eq!(rate_err["subsonic-response"]["error"]["code"], 10);

    let mut get_song_qs = subsonic_qs("admin", "admin123", "json");
    get_song_qs.push(("id".into(), covered_song_id.clone()));
    let song_after: Value = http
        .get(format!("{base}/rest/getSong.view"))
        .query(&get_song_qs)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(song_after["subsonic-response"]["song"]["userRating"], 4);

    // 3. Batch scrobble skips missing song IDs and increments playCount for valid ones
    let mut batch_scr = subsonic_qs("admin", "admin123", "json");
    batch_scr.push(("id".into(), "missing-song".into()));
    batch_scr.push(("id".into(), covered_song_id.clone()));
    batch_scr.push(("submission".into(), "true".into()));
    let scr_res: Value = http
        .get(format!("{base}/rest/scrobble.view"))
        .query(&batch_scr)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(scr_res["subsonic-response"]["status"], "ok");

    let song_scrobbled: Value = http
        .get(format!("{base}/rest/getSong.view"))
        .query(&get_song_qs)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(song_scrobbled["subsonic-response"]["song"]["playCount"], 1);

    // Single missing song scrobble still returns Error 70
    let mut single_missing_scr = subsonic_qs("admin", "admin123", "json");
    single_missing_scr.push(("id".into(), "missing-song".into()));
    single_missing_scr.push(("submission".into(), "true".into()));
    let single_err: Value = http
        .get(format!("{base}/rest/scrobble.view"))
        .query(&single_missing_scr)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(single_err["subsonic-response"]["status"], "failed");
    assert_eq!(single_err["subsonic-response"]["error"]["code"], 70);

    // 4. Star bare album, then verify getAlbumList, search2, getStarred return v1 Child objects,
    // and getMusicDirectory omits null fields.
    let mut star_qs = subsonic_qs("admin", "admin123", "json");
    star_qs.push(("albumId".into(), bare_album_id.clone()));
    http.get(format!("{base}/rest/star.view"))
        .query(&star_qs)
        .send()
        .await
        .unwrap();

    let mut al1_qs = subsonic_qs("admin", "admin123", "json");
    al1_qs.push(("type".into(), "alphabeticalByName".into()));
    let al1: Value = http
        .get(format!("{base}/rest/getAlbumList.view"))
        .query(&al1_qs)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let al1_albums = al1["subsonic-response"]["albumList"]["album"].as_array().unwrap();
    assert_eq!(al1_albums.len(), 2);
    let bare_al1 = al1_albums.iter().find(|a| a["id"] == bare_album_id).unwrap();
    assert_eq!(bare_al1["title"], "Bare Album");
    assert_eq!(bare_al1["album"], "Bare Album");
    assert_eq!(bare_al1["isDir"], true);
    assert!(bare_al1.as_object().unwrap().get("coverArt").is_none());
    assert!(bare_al1.as_object().unwrap().get("genre").is_none());

    let mut s2_qs = subsonic_qs("admin", "admin123", "json");
    s2_qs.push(("query".into(), "Bare".into()));
    let s2: Value = http
        .get(format!("{base}/rest/search2.view"))
        .query(&s2_qs)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let s2_albums = s2["subsonic-response"]["searchResult2"]["album"].as_array().unwrap();
    assert_eq!(s2_albums.len(), 1);
    assert_eq!(s2_albums[0]["title"], "Bare Album");
    assert_eq!(s2_albums[0]["isDir"], true);

    let starred1: Value = http
        .get(format!("{base}/rest/getStarred.view"))
        .query(&subsonic_qs("admin", "admin123", "json"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let st_albums = starred1["subsonic-response"]["starred"]["album"].as_array().unwrap();
    assert_eq!(st_albums.len(), 1);
    assert_eq!(st_albums[0]["title"], "Bare Album");
    assert_eq!(st_albums[0]["isDir"], true);

    // getMusicDirectory omits null fields on bare artist and bare album
    let mut dir1_qs = subsonic_qs("admin", "admin123", "json");
    dir1_qs.push(("id".into(), "1".into()));
    let dir1: Value = http
        .get(format!("{base}/rest/getMusicDirectory.view"))
        .query(&dir1_qs)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let bare_dir_artist = dir1["subsonic-response"]["directory"]["child"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["id"] == bare_artist_id)
        .unwrap();
    assert!(bare_dir_artist.as_object().unwrap().get("coverArt").is_none());

    let mut dir_ar_qs = subsonic_qs("admin", "admin123", "json");
    dir_ar_qs.push(("id".into(), bare_artist_id.clone()));
    let dir_ar: Value = http
        .get(format!("{base}/rest/getMusicDirectory.view"))
        .query(&dir_ar_qs)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let bare_dir_album = &dir_ar["subsonic-response"]["directory"]["child"][0];
    let bare_dir_obj = bare_dir_album.as_object().unwrap();
    assert!(bare_dir_obj.get("coverArt").is_none());
    assert!(bare_dir_obj.get("year").is_none());
    assert!(bare_dir_obj.get("genre").is_none());

    // 5. getArtistInfo2 XML child elements + authenticated image URLs / omitted when no cover
    let mut ai_covered_xml_qs = subsonic_qs("admin", "admin123", "xml");
    ai_covered_xml_qs.push(("id".into(), covered_artist_id.clone()));
    let ai_xml = http
        .get(format!("{base}/rest/getArtistInfo2.view"))
        .query(&ai_covered_xml_qs)
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    assert!(ai_xml.contains("<artistInfo2>"), "expected no attributes on <artistInfo2>: {ai_xml}");
    assert!(ai_xml.contains("<biography>Covered Artist (1 albums in local library)</biography>"), "xml: {ai_xml}");
    assert!(ai_xml.contains("<largeImageUrl>"), "xml: {ai_xml}");
    assert!(ai_xml.contains("u=admin&amp;t="), "expected authenticated query params in largeImageUrl: {ai_xml}");
    assert!(!ai_xml.contains("p="), "must never leak plaintext p: {ai_xml}");

    // Bare artist omits image URLs completely in JSON and XML
    let mut ai_bare_json_qs = subsonic_qs("admin", "admin123", "json");
    ai_bare_json_qs.push(("id".into(), bare_artist_id));
    let ai_bare_json: Value = http
        .get(format!("{base}/rest/getArtistInfo2.view"))
        .query(&ai_bare_json_qs)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let ai_bare_obj = ai_bare_json["subsonic-response"]["artistInfo2"].as_object().unwrap();
    assert!(ai_bare_obj.get("smallImageUrl").is_none());
    assert!(ai_bare_obj.get("mediumImageUrl").is_none());
    assert!(ai_bare_obj.get("largeImageUrl").is_none());

    // Plaintext password auth (`p=...` without `t`/`s`) omits image URLs instead of leaking `p`
    let ai_plain_json: Value = http
        .get(format!("{base}/rest/getArtistInfo2.view"))
        .query(&[
            ("u", "admin"),
            ("p", "admin123"),
            ("v", "1.16.1"),
            ("c", "PlainTest"),
            ("f", "json"),
            ("id", covered_artist_id.as_str()),
        ])
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let ai_plain_obj = ai_plain_json["subsonic-response"]["artistInfo2"].as_object().unwrap();
    assert!(ai_plain_obj.get("largeImageUrl").is_none());

    let _ = bare_song_id;
}

#[tokio::test]
async fn createshare_validates_expires_timestamp_and_handles_zero_e2e() {
    assert!(ffmpeg_available(), "ffmpeg must be installed for E2E tests");
    let sandbox = TempDirGuard::new("nd-rust-createshare-exp");
    let data_dir = sandbox.path().join("data");
    let music_dir = sandbox.path().join("music");
    let album_dir = music_dir.join("Share Artist").join("Share Album");
    std::fs::create_dir_all(&data_dir).unwrap();
    std::fs::create_dir_all(&album_dir).unwrap();

    generate_fixture_opus(
        &album_dir.join("01 - Share Track.opus"),
        "Share Artist",
        "Share Album",
        "Share Track",
        "1",
    );

    let cfg = AppConfig::for_test(data_dir.clone(), music_dir.clone()).unwrap();
    let (app, state) = build_app(cfg).unwrap();
    let scan_res = state.scanner.run_full_scan().await.unwrap();
    assert_eq!(scan_res.count, 1);

    let admin = state.db.find_user_by_username("admin").unwrap().unwrap();
    let (_, _, songs) = state.db.search(&admin.id, "", 0, 0, 0, 0, 10, 0).unwrap();
    let song_id = songs[0].id.clone();

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    let base = format!("http://{addr}");
    let http = reqwest::Client::new();

    // 1. i64::MAX must return Subsonic error 10 and NOT create a share
    let mut i64_max_qs = subsonic_qs("admin", "admin123", "json");
    i64_max_qs.push(("id".into(), song_id.clone()));
    i64_max_qs.push(("expires".into(), i64::MAX.to_string()));
    let i64_max_res: Value = http
        .get(format!("{base}/rest/createShare.view"))
        .query(&i64_max_qs)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(i64_max_res["subsonic-response"]["status"], "failed");
    assert_eq!(i64_max_res["subsonic-response"]["error"]["code"], 10);

    // 2. u64::MAX must return Subsonic error 10 and NOT create a share
    let mut u64_max_qs = subsonic_qs("admin", "admin123", "json");
    u64_max_qs.push(("id".into(), song_id.clone()));
    u64_max_qs.push(("expires".into(), u64::MAX.to_string()));
    let u64_max_res: Value = http
        .get(format!("{base}/rest/createShare.view"))
        .query(&u64_max_qs)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(u64_max_res["subsonic-response"]["status"], "failed");
    assert_eq!(u64_max_res["subsonic-response"]["error"]["code"], 10);

    assert!(
        state.db.list_shares(&admin.id, true).unwrap().is_empty(),
        "invalid expires must not create any shares"
    );

    // 3. expires=0 creates a never-expiring share with no expires field
    let mut zero_qs = subsonic_qs("admin", "admin123", "json");
    zero_qs.push(("id".into(), song_id));
    zero_qs.push(("expires".into(), "0".into()));
    let zero_res: Value = http
        .get(format!("{base}/rest/createShare.view"))
        .query(&zero_qs)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(zero_res["subsonic-response"]["status"], "ok");
    let share_obj = zero_res["subsonic-response"]["shares"]["share"][0]
        .as_object()
        .unwrap();
    assert!(
        share_obj.get("expires").is_none(),
        "expires=0 should omit expires field, got: {:?}",
        share_obj.get("expires")
    );
}

fn create_solid_color_png(path: &Path, r: u8, g: u8, b: u8) {
    let mut img = image::RgbImage::new(64, 64);
    for px in img.pixels_mut() {
        *px = image::Rgb([r, g, b]);
    }
    img.save(path).unwrap();
}

#[tokio::test]
async fn artist_cover_art_priority_and_subsonic_compat_e2e() {
    assert!(ffmpeg_available(), "ffmpeg must be installed for E2E tests");
    let sandbox = TempDirGuard::new("nd-rust-artist-art-e2e");
    let data_dir = sandbox.path().join("data");
    let music_dir = sandbox.path().join("music");
    let local_dir = music_dir.join("Local Portrait Artist").join("Album One");
    let cached_dir = music_dir.join("Cached Portrait Artist").join("Album Two");
    let fallback_dir = music_dir.join("Various Artists").join("Comp Album");
    std::fs::create_dir_all(&data_dir).unwrap();
    std::fs::create_dir_all(&local_dir).unwrap();
    std::fs::create_dir_all(&cached_dir).unwrap();
    std::fs::create_dir_all(&fallback_dir).unwrap();

    let red_song_png = sandbox.path().join("red-song.png");
    let green_saved_png = sandbox.path().join("green-saved.png");
    let blue_local_jpg = music_dir.join("Local Portrait Artist").join("artist.jpg");
    create_solid_color_png(&red_song_png, 220, 20, 20);
    create_solid_color_png(&green_saved_png, 20, 220, 20);
    {
        let mut img = image::RgbImage::new(64, 64);
        for px in img.pixels_mut() {
            *px = image::Rgb([20, 20, 220]);
        }
        img.save(&blue_local_jpg).unwrap();
    }

    generate_fixture_mp3(
        &local_dir.join("01 - Local Track.mp3"),
        &red_song_png,
        "Local Portrait Artist",
        "Album One",
        "Local Track",
        "1",
    );
    generate_fixture_mp3(
        &cached_dir.join("01 - Cached Track.mp3"),
        &red_song_png,
        "Cached Portrait Artist",
        "Album Two",
        "Cached Track",
        "1",
    );

    // Compilation track with Various Artists as album_artist and song cover art
    let va_mp3 = fallback_dir.join("01 - Comp Track.mp3");
    generate_fixture_mp3(
        &va_mp3,
        &red_song_png,
        "Guest Star",
        "Comp Album",
        "Comp Track",
        "1",
    );
    {
        use lofty::tag::{Accessor, ItemKey, ItemValue, Tag, TagExt, TagItem, TagType};
        let mut tag = Tag::new(TagType::Id3v2);
        tag.set_title("Comp Track".to_string());
        tag.set_album("Comp Album".to_string());
        tag.set_artist("Guest Star".to_string());
        tag.insert(TagItem::new(
            ItemKey::AlbumArtist,
            ItemValue::Text("Various Artists".to_string()),
        ));
        tag.insert(TagItem::new(
            ItemKey::FlagCompilation,
            ItemValue::Text("1".to_string()),
        ));
        tag.insert(TagItem::new(
            ItemKey::TrackNumber,
            ItemValue::Text("1".to_string()),
        ));
        let pic_bytes = std::fs::read(&red_song_png).unwrap();
        let pic = lofty::picture::Picture::new_unchecked(
            lofty::picture::PictureType::CoverFront,
            Some(lofty::picture::MimeType::Png),
            None,
            pic_bytes,
        );
        tag.push_picture(pic);
        tag.save_to_path(&va_mp3, lofty::config::WriteOptions::default())
            .unwrap();
    }

    let cfg = AppConfig::for_test(data_dir.clone(), music_dir.clone()).unwrap();
    let (app, state) = build_app(cfg).unwrap();
    state.scanner.run_full_scan().await.unwrap();

    // Seed saved portrait in data/artists/<id>.img for both Local Portrait Artist (must lose to artist.jpg)
    // and Cached Portrait Artist (must win over red song cover)
    let artists_cache_dir = data_dir.join("artists");
    std::fs::create_dir_all(&artists_cache_dir).unwrap();
    let local_id = navidrome_reworked_server::db::deterministic_id("ar", "local portrait artist");
    let cached_id = navidrome_reworked_server::db::deterministic_id("ar", "cached portrait artist");
    let va_id = navidrome_reworked_server::db::deterministic_id("ar", "various artists");
    std::fs::copy(&green_saved_png, artists_cache_dir.join(format!("{local_id}.img"))).unwrap();
    std::fs::copy(&green_saved_png, artists_cache_dir.join(format!("{cached_id}.img"))).unwrap();

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });

    let base = format!("http://{addr}");
    let http = reqwest::Client::new();

    // 1. getArtists returns ar-... IDs as coverArt
    let artists_res: Value = http
        .get(format!("{base}/rest/getArtists.view"))
        .query(&subsonic_qs("admin", "admin123", "json"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let mut found_cover_arts = std::collections::HashMap::new();
    for bucket in artists_res["subsonic-response"]["artists"]["index"]
        .as_array()
        .unwrap()
    {
        for ar in bucket["artist"].as_array().unwrap() {
            found_cover_arts.insert(
                ar["id"].as_str().unwrap().to_string(),
                ar["coverArt"].as_str().unwrap().to_string(),
            );
        }
    }
    assert_eq!(found_cover_arts.get(&local_id), Some(&local_id));
    assert_eq!(found_cover_arts.get(&cached_id), Some(&cached_id));
    assert_eq!(found_cover_arts.get(&va_id), Some(&va_id));

    let fetch_center_rgb = |id: &str| {
        let http = http.clone();
        let base = base.clone();
        let id = id.to_string();
        async move {
            let mut qs = subsonic_qs("admin", "admin123", "json");
            qs.push(("id".into(), id));
            qs.push(("size".into(), "128".into()));
            let resp = http
                .get(format!("{base}/rest/getCoverArt.view"))
                .query(&qs)
                .send()
                .await
                .unwrap();
            assert_eq!(resp.status(), reqwest::StatusCode::OK);
            let bytes = resp.bytes().await.unwrap();
            let img = image::load_from_memory(&bytes).unwrap().to_rgb8();
            *img.get_pixel(img.width() / 2, img.height() / 2)
        }
    };

    // 2. Priority 1: Local artist.jpg (blue) beats saved .img (green) and song cover (red)
    let local_rgb = fetch_center_rgb(&local_id).await;
    assert!(local_rgb[2] > 180 && local_rgb[0] < 60, "expected blue local artist.jpg, got {local_rgb:?}");

    // 3. Priority 2: Saved data/artists/<id>.img (green) beats song cover (red)
    let cached_rgb = fetch_center_rgb(&cached_id).await;
    assert!(cached_rgb[1] > 180 && cached_rgb[0] < 60, "expected green saved portrait, got {cached_rgb:?}");

    // 4. Priority 4: Various Artists falls back to song cover (red)
    let va_rgb = fetch_center_rgb(&va_id).await;
    assert!(va_rgb[0] > 180 && va_rgb[1] < 60, "expected red song fallback for VA, got {va_rgb:?}");

    // 5. getArtistInfo2 emits sized small/medium/largeImageUrl pointing to id=ar-...
    let mut ai_qs = subsonic_qs("admin", "admin123", "json");
    ai_qs.push(("id".into(), cached_id.clone()));
    let ai_res: Value = http
        .get(format!("{base}/rest/getArtistInfo2.view"))
        .query(&ai_qs)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let ai = &ai_res["subsonic-response"]["artistInfo2"];
    let small = ai["smallImageUrl"].as_str().unwrap();
    let medium = ai["mediumImageUrl"].as_str().unwrap();
    let large = ai["largeImageUrl"].as_str().unwrap();
    assert!(small.contains(&format!("id={cached_id}")) && small.contains("size=128"), "small={small}");
    assert!(medium.contains(&format!("id={cached_id}")) && medium.contains("size=300"), "medium={medium}");
    assert!(large.contains(&format!("id={cached_id}")) && large.contains("size=600"), "large={large}");
}

#[tokio::test]
async fn compression_etag_304_and_static_cache_headers_e2e() {
    assert!(ffmpeg_available(), "ffmpeg must be installed for E2E tests");
    let sandbox = TempDirGuard::new("nd-rust-perf-e2e");
    let data_dir = sandbox.path().join("data");
    let music_dir = sandbox.path().join("music");
    let static_dir = sandbox.path().join("static");
    let assets_dir = static_dir.join("assets");
    let album_dir = music_dir.join("Perf Artist").join("Perf Album");
    std::fs::create_dir_all(&data_dir).unwrap();
    std::fs::create_dir_all(&assets_dir).unwrap();
    std::fs::create_dir_all(&album_dir).unwrap();

    std::fs::write(static_dir.join("index.html"), "<!doctype html><html><body>OK</body></html>").unwrap();
    std::fs::write(assets_dir.join("app-abc123.js"), "console.log('hello-world-asset-payload');".repeat(20)).unwrap();

    let cover_png = sandbox.path().join("cover.png");
    create_solid_color_png(&cover_png, 50, 120, 200);
    generate_fixture_mp3(
        &album_dir.join("01 - Perf Track.mp3"),
        &cover_png,
        "Perf Artist",
        "Perf Album",
        "Perf Track",
        "1",
    );

    let mut cfg = AppConfig::for_test(data_dir, music_dir).unwrap();
    cfg.serve_static = true;
    cfg.static_dir = static_dir;
    let (app, state) = build_app(cfg).unwrap();
    state.scanner.run_full_scan().await.unwrap();

    let songs = state.db.get_top_songs("admin", "Perf Artist", 5).unwrap();
    let song_id = songs[0].id.clone();
    let artist_id = navidrome_reworked_server::db::deterministic_id("ar", "perf artist");

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });

    let base = format!("http://{addr}");
    // reqwest client with gzip enabled can still inspect raw response if we use a no-auto-decompress or header check;
    // Wait: reqwest defaults to auto-decompressing gzip unless configured, so let's build a raw client without gzip auto-decode
    // OR check header via tokio TcpStream / reqwest no_gzip.
    // Let's check reqwest's ClientBuilder: `no_gzip()` is only available when `gzip` feature is enabled (which isn't in Cargo.toml),
    // so reqwest doesn't send Accept-Encoding: gzip unless we set it explicitly, and doesn't auto-decode it!
    let http = reqwest::Client::new();

    // 1. Gzip compression on /rest/getArtists.view when client sends Accept-Encoding: gzip
    let gz_resp = http
        .get(format!("{base}/rest/getArtists.view"))
        .query(&subsonic_qs("admin", "admin123", "json"))
        .header(reqwest::header::ACCEPT_ENCODING, "gzip")
        .send()
        .await
        .unwrap();
    assert_eq!(gz_resp.status(), reqwest::StatusCode::OK);
    assert_eq!(
        gz_resp
            .headers()
            .get(reqwest::header::CONTENT_ENCODING)
            .and_then(|v| v.to_str().ok()),
        Some("gzip")
    );
    let gz_bytes = gz_resp.bytes().await.unwrap();
    let mut decoder = flate2::read::GzDecoder::new(&gz_bytes[..]);
    let mut decompressed = String::new();
    std::io::Read::read_to_string(&mut decoder, &mut decompressed).unwrap();
    let parsed_json: Value = serde_json::from_str(&decompressed).unwrap();
    assert_eq!(parsed_json["subsonic-response"]["status"], "ok");

    // 2. No gzip on /rest/getCoverArt.view and /rest/stream.view, and 304 Not Modified on If-None-Match
    for cover_target in [song_id.clone(), artist_id.clone()] {
        let mut cov_qs = subsonic_qs("admin", "admin123", "json");
        cov_qs.push(("id".into(), cover_target.clone()));
        cov_qs.push(("size".into(), "128".into()));
        let cov_resp = http
            .get(format!("{base}/rest/getCoverArt.view"))
            .query(&cov_qs)
            .header(reqwest::header::ACCEPT_ENCODING, "gzip")
            .send()
            .await
            .unwrap();
        assert_eq!(cov_resp.status(), reqwest::StatusCode::OK);
        assert!(cov_resp.headers().get(reqwest::header::CONTENT_ENCODING).is_none());
        let etag = cov_resp
            .headers()
            .get(reqwest::header::ETAG)
            .unwrap()
            .to_str()
            .unwrap()
            .to_string();

        let not_mod = http
            .get(format!("{base}/rest/getCoverArt.view"))
            .query(&cov_qs)
            .header(reqwest::header::IF_NONE_MATCH, &etag)
            .send()
            .await
            .unwrap();
        assert_eq!(not_mod.status(), reqwest::StatusCode::NOT_MODIFIED);
        assert!(not_mod.bytes().await.unwrap().is_empty());

        let mismatch = http
            .get(format!("{base}/rest/getCoverArt.view"))
            .query(&cov_qs)
            .header(reqwest::header::IF_NONE_MATCH, "\"stale-etag\"")
            .send()
            .await
            .unwrap();
        assert_eq!(mismatch.status(), reqwest::StatusCode::OK);
    }

    let mut stream_qs = subsonic_qs("admin", "admin123", "json");
    stream_qs.push(("id".into(), song_id));
    let stream_resp = http
        .get(format!("{base}/rest/stream.view"))
        .query(&stream_qs)
        .header(reqwest::header::ACCEPT_ENCODING, "gzip")
        .send()
        .await
        .unwrap();
    assert_eq!(stream_resp.status(), reqwest::StatusCode::OK);
    assert!(stream_resp.headers().get(reqwest::header::CONTENT_ENCODING).is_none());
    let stream_etag = stream_resp
        .headers()
        .get(reqwest::header::ETAG)
        .unwrap()
        .to_str()
        .unwrap()
        .to_string();

    let stream_304 = http
        .get(format!("{base}/rest/stream.view"))
        .query(&stream_qs)
        .header(reqwest::header::IF_NONE_MATCH, &stream_etag)
        .send()
        .await
        .unwrap();
    assert_eq!(stream_304.status(), reqwest::StatusCode::NOT_MODIFIED);
    assert!(stream_304.bytes().await.unwrap().is_empty());

    // 3. Static asset Cache-Control headers + gzip
    let asset_resp = http
        .get(format!("{base}/assets/app-abc123.js"))
        .header(reqwest::header::ACCEPT_ENCODING, "gzip")
        .send()
        .await
        .unwrap();
    assert_eq!(asset_resp.status(), reqwest::StatusCode::OK);
    assert_eq!(
        asset_resp
            .headers()
            .get(reqwest::header::CACHE_CONTROL)
            .and_then(|v| v.to_str().ok()),
        Some("public, max-age=31536000, immutable")
    );
    assert_eq!(
        asset_resp
            .headers()
            .get(reqwest::header::CONTENT_ENCODING)
            .and_then(|v| v.to_str().ok()),
        Some("gzip")
    );

    let html_resp = http.get(format!("{base}/")).send().await.unwrap();
    assert_eq!(html_resp.status(), reqwest::StatusCode::OK);
    assert_eq!(
        html_resp
            .headers()
            .get(reqwest::header::CACHE_CONTROL)
            .and_then(|v| v.to_str().ok()),
        Some("no-cache")
    );
}
