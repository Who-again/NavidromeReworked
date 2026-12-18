use std::path::{Component, Path, PathBuf};
use std::sync::OnceLock;
use regex::Regex;
use serde::{Deserialize, Serialize};
use url::Url;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum YtdlpAudioFormat {
    #[default]
    Opus,
    Mp3,
    M4a,
    Flac,
    Best,
}

impl YtdlpAudioFormat {
    pub fn as_ytdlp_flag(self) -> &'static str {
        match self {
            Self::Opus => "opus",
            Self::Mp3 => "mp3",
            Self::M4a => "m4a",
            Self::Flac => "flac",
            Self::Best => "best",
        }
    }
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct YtdlpPresetOptions {
    #[serde(default)]
    pub audio_format: YtdlpAudioFormat,
    #[serde(default = "default_true")]
    pub embed_metadata: bool,
    #[serde(default = "default_true")]
    pub prefer_source_metadata: bool,
    #[serde(default = "default_true")]
    pub embed_thumbnail: bool,
    #[serde(default = "default_true")]
    pub square_crop_thumbnail: bool,
    #[serde(default = "default_true")]
    pub write_synced_lyrics: bool,
    #[serde(default)]
    pub sponsor_block: bool,
    #[serde(default = "default_true")]
    pub organize_by_artist_album: bool,
    #[serde(default = "default_true")]
    pub auto_scan: bool,
    #[serde(default = "default_true")]
    pub skip_duplicates: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CleanedMetadata {
    pub artist: String,
    pub album: String,
    pub title: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct YtdlpMetadataOverrides {
    pub title: String,
    pub artist: String,
    pub album: String,
    pub album_artist: Option<String>,
    pub track_number: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct YouTubeUrlInfo {
    pub is_youtube: bool,
    pub has_video_id: bool,
    pub has_playlist: bool,
    pub is_auto_mix: bool,
    pub is_album_playlist: bool,
    pub video_id: Option<String>,
    pub list_id: Option<String>,
}

fn noise_patterns() -> &'static [Regex] {
    static PATTERNS: OnceLock<Vec<Regex>> = OnceLock::new();
    PATTERNS.get_or_init(|| {
        vec![
            Regex::new(r"(?i)\s*[\(\[]\s*(?:official\s*(?:music\s*)?(?:video|audio|lyric(?:s)?\s*video|visualizer|hd|4k|mv)|lyric(?:s)?\s*video|lyrics?|audio\s*only|visualizer|hd|4k|hq|remastered(?:\s+\d{4})?|explicit|clean)\s*[\)\]]").unwrap(),
            Regex::new(r"\s*【[^】]*】").unwrap(),
            Regex::new(r"(?i)\s*-\s*(?:official\s*(?:music\s*)?(?:video|audio)|lyrics?)$").unwrap(),
        ]
    })
}

fn windows_reserved_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?i)^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)").unwrap())
}

fn multi_space_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"\s{2,}").unwrap())
}

fn dash_split_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^(.+?)\s+[-–—]\s+(.+)$").unwrap())
}

fn sanitize_forbidden_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r#"[<>:"/\\|?*\x00-\x1f]"#).unwrap())
}

fn dotdot_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"\.\.+").unwrap())
}

fn whitespace_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"\s+").unwrap())
}

fn is_youtube_host(host: &str) -> bool {
    matches!(
        host,
        "youtube.com" | "www.youtube.com" | "music.youtube.com" | "m.youtube.com" | "youtu.be"
    )
}

pub fn quote_shlex_arg(value: &str) -> String {
    static NL_RE: OnceLock<Regex> = OnceLock::new();
    let nl_re = NL_RE.get_or_init(|| Regex::new(r"[\r\n]+").unwrap());
    let normalized = nl_re.replace_all(value, " ");
    let trimmed = normalized.trim();
    let escaped = trimmed.replace('\'', r#"'"'"'"#);
    format!("'{escaped}'")
}

pub fn classify_youtube_url(raw_url: &str) -> YouTubeUrlInfo {
    let Ok(parsed) = Url::parse(raw_url.trim()) else {
        return YouTubeUrlInfo {
            is_youtube: false,
            has_video_id: false,
            has_playlist: false,
            is_auto_mix: false,
            is_album_playlist: false,
            video_id: None,
            list_id: None,
        };
    };

    let host = parsed.host_str().unwrap_or("").to_ascii_lowercase();
    if !is_youtube_host(&host) {
        return YouTubeUrlInfo {
            is_youtube: false,
            has_video_id: false,
            has_playlist: false,
            is_auto_mix: false,
            is_album_playlist: false,
            video_id: None,
            list_id: None,
        };
    }

    let path_video_id = if host == "youtu.be" {
        parsed
            .path_segments()
            .and_then(|mut s| s.find(|seg| !seg.is_empty()))
            .map(|s| s.to_string())
    } else {
        None
    };

    let mut query_video_id: Option<String> = None;
    let mut query_list_id: Option<String> = None;
    for (k, v) in parsed.query_pairs() {
        let trimmed = v.trim();
        if k == "v" && !trimmed.is_empty() && query_video_id.is_none() {
            query_video_id = Some(trimmed.to_string());
        } else if k == "list" && !trimmed.is_empty() && query_list_id.is_none() {
            query_list_id = Some(trimmed.to_string());
        }
    }

    let video_id = query_video_id.or(path_video_id);
    let list_id = query_list_id;
    let is_auto_mix = list_id
        .as_deref()
        .is_some_and(|l| l.get(..2).is_some_and(|p| p.eq_ignore_ascii_case("RD")));
    let is_album_playlist = list_id.as_deref().is_some_and(|l| {
        l.get(..8)
            .is_some_and(|p| p.eq_ignore_ascii_case("OLAK5uy_"))
    });

    YouTubeUrlInfo {
        is_youtube: true,
        has_video_id: video_id.is_some(),
        has_playlist: list_id.is_some(),
        is_auto_mix,
        is_album_playlist,
        video_id,
        list_id,
    }
}

pub fn clean_playlist_album_title(playlist_title: Option<&str>) -> Option<String> {
    static MIX_PREFIX: OnceLock<Regex> = OnceLock::new();
    static ALBUM_PREFIX: OnceLock<Regex> = OnceLock::new();
    let mix_re = MIX_PREFIX.get_or_init(|| Regex::new(r"(?i)^\s*Mix\s*[-–—]\s*").unwrap());
    let album_re = ALBUM_PREFIX.get_or_init(|| Regex::new(r"(?i)^\s*Album\s*[-–—]\s*").unwrap());

    let trimmed = playlist_title?.trim();
    if trimmed.is_empty() || mix_re.is_match(trimmed) {
        return None;
    }
    let cleaned = album_re.replace(trimmed, "").trim().to_string();
    if cleaned.is_empty() {
        None
    } else {
        Some(cleaned)
    }
}

fn topic_suffix_re() -> &'static Regex {
    static TOPIC_RE: OnceLock<Regex> = OnceLock::new();
    TOPIC_RE.get_or_init(|| Regex::new(r"(?i)\s*-\s*Topic$").unwrap())
}

pub fn is_specific_topic_channel(raw_uploader: Option<&str>) -> bool {
    let Some(raw) = raw_uploader else {
        return false;
    };
    let trimmed = raw.trim();
    let Some(m) = topic_suffix_re().find(trimmed) else {
        return false;
    };
    let prefix = trimmed[..m.start()].trim();
    !prefix.is_empty()
        && !prefix.eq_ignore_ascii_case("Release")
        && !prefix.eq_ignore_ascii_case("Various Artists")
        && !prefix.eq_ignore_ascii_case("Unknown Artist")
}

pub fn clean_uploader_name(raw_uploader: Option<&str>) -> String {
    static VEVO_RE: OnceLock<Regex> = OnceLock::new();
    static OFFICIAL_RE: OnceLock<Regex> = OnceLock::new();

    let Some(raw) = raw_uploader else {
        return "Unknown Artist".to_string();
    };
    let s = topic_suffix_re().replace(raw, "");
    let s = VEVO_RE
        .get_or_init(|| Regex::new(r"(?i)VEVO$").unwrap())
        .replace(&s, "");
    let s = OFFICIAL_RE
        .get_or_init(|| Regex::new(r"(?i)\s+Official$").unwrap())
        .replace(&s, "");
    let trimmed = s.trim();
    if trimmed.is_empty() {
        "Unknown Artist".to_string()
    } else {
        trimmed.to_string()
    }
}

pub fn clean_youtube_metadata(
    raw_title: &str,
    raw_uploader: Option<&str>,
    raw_album: Option<&str>,
) -> CleanedMetadata {
    clean_youtube_metadata_with_opts(raw_title, raw_uploader, raw_album, true)
}

pub fn clean_youtube_metadata_with_opts(
    raw_title: &str,
    raw_uploader: Option<&str>,
    raw_album: Option<&str>,
    allow_dash_split: bool,
) -> CleanedMetadata {
    let mut cleaned = raw_title.trim().to_string();
    for pat in noise_patterns() {
        cleaned = pat.replace_all(&cleaned, "").into_owned();
    }
    cleaned = multi_space_re().replace_all(&cleaned, " ").trim().to_string();

    let mut artist = clean_uploader_name(raw_uploader);
    let mut title = cleaned.clone();

    if allow_dash_split && !is_specific_topic_channel(raw_uploader) {
        if let Some(caps) = dash_split_re().captures(&cleaned) {
            if let (Some(a), Some(t)) = (caps.get(1), caps.get(2)) {
                artist = a.as_str().trim().to_string();
                title = t.as_str().trim().to_string();
            }
        }
    }

    let album = raw_album
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
        .unwrap_or_else(|| {
            if !title.is_empty() {
                title.clone()
            } else {
                "Singles".to_string()
            }
        });

    let final_title = if !title.is_empty() {
        title
    } else if !raw_title.trim().is_empty() {
        raw_title.trim().to_string()
    } else {
        "Untitled Track".to_string()
    };

    CleanedMetadata {
        artist: if artist.is_empty() {
            "Unknown Artist".to_string()
        } else {
            artist
        },
        album,
        title: final_title,
    }
}

pub fn sanitize_path_segment(segment: &str, fallback: &str) -> String {
    let step1 = sanitize_forbidden_re().replace_all(segment, " ");
    let step2 = dotdot_re().replace_all(&step1, " ");
    let step3 = whitespace_re().replace_all(&step2, " ");
    let cleaned = step3.trim().trim_matches(|c| c == '.' || c == ' ');

    if cleaned.is_empty() || cleaned == "." || cleaned == ".." {
        return fallback.to_string();
    }

    let safe = if windows_reserved_re().is_match(cleaned) {
        format!("_{cleaned}")
    } else {
        cleaned.to_string()
    };

    let mut truncated = String::new();
    for ch in safe.chars().take(120) {
        if truncated.len() + ch.len_utf8() > 180 {
            break;
        }
        truncated.push(ch);
    }
    let final_str = truncated
        .trim()
        .trim_end_matches(|c: char| c == '.' || c.is_whitespace());
    if final_str.is_empty() || final_str == "." || final_str == ".." {
        fallback.to_string()
    } else if windows_reserved_re().is_match(final_str) {
        format!("_{final_str}")
    } else {
        final_str.to_string()
    }
}

pub(crate) fn normalize_lexical(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for comp in path.components() {
        match comp {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            c => out.push(c.as_os_str()),
        }
    }
    out
}

pub fn resolve_output_directory(
    library_root: &Path,
    organize_by_artist_album: bool,
    artist: &str,
    album: &str,
    custom_subfolder: Option<&str>,
) -> Result<PathBuf, String> {
    let abs_root = if library_root.is_absolute() {
        normalize_lexical(library_root)
    } else {
        let cwd = std::env::current_dir().map_err(|e| format!("Cannot resolve cwd: {e}"))?;
        normalize_lexical(&cwd.join(library_root))
    };

    let mut target = abs_root.clone();
    let mut added = false;

    if let Some(sub) = custom_subfolder.map(str::trim).filter(|s| !s.is_empty()) {
        for seg in sub.split(['/', '\\']) {
            let trimmed = seg.trim();
            if !trimmed.is_empty() {
                target.push(sanitize_path_segment(trimmed, "Imports"));
                added = true;
            }
        }
    }

    if !added {
        if organize_by_artist_album {
            target.push(sanitize_path_segment(artist, "Unknown Artist"));
            target.push(sanitize_path_segment(album, "Singles"));
        } else {
            target.push("Imports");
        }
    }

    let normalized_target = normalize_lexical(&target);
    if !normalized_target.starts_with(&abs_root) {
        return Err("Resolved path escapes MUSIC_LIBRARY_PATH".to_string());
    }

    Ok(normalized_target)
}

pub fn build_ytdlp_args(
    url: &str,
    output_template: &str,
    ffmpeg_path: Option<&str>,
    options: &YtdlpPresetOptions,
    metadata: Option<&YtdlpMetadataOverrides>,
    archive_path: Option<&Path>,
) -> Vec<String> {
    build_ytdlp_args_with_nonce(
        url,
        output_template,
        ffmpeg_path,
        options,
        metadata,
        archive_path,
        None,
    )
}

pub fn build_ytdlp_args_with_nonce(
    url: &str,
    output_template: &str,
    ffmpeg_path: Option<&str>,
    options: &YtdlpPresetOptions,
    metadata: Option<&YtdlpMetadataOverrides>,
    archive_path: Option<&Path>,
    print_nonce: Option<&str>,
) -> Vec<String> {
    let prefix = match print_nonce {
        Some(n) if !n.is_empty() => format!("{n}:"),
        _ => String::new(),
    };
    let mut args = vec![
        "--no-playlist".to_string(),
        "--playlist-end".to_string(),
        "1".to_string(),
        "--max-downloads".to_string(),
        "1".to_string(),
        "--match-filters".to_string(),
        "!is_live".to_string(),
        "--socket-timeout".to_string(),
        "30".to_string(),
        "--newline".to_string(),
        "--no-warnings".to_string(),
        "--no-quiet".to_string(),
        "--progress-template".to_string(),
        "download:PROGRESS|%(progress._percent_str)s|%(progress._speed_str)s|%(progress._eta_str)s".to_string(),
        "--print".to_string(),
        format!("after_move:{prefix}FINAL_PATH|%(filepath)s"),
        "--print".to_string(),
        format!("after_move:{prefix}CHANNEL_META|%(channel_url)j|%(uploader_url)j|%(channel)j|%(uploader)j"),
        "--print".to_string(),
        format!("after_move:{prefix}TRACK_META|%(track)j|%(artist)j|%(album)j|%(album_artist)j"),
        "-x".to_string(),
    ];

    if let Some(ff) = ffmpeg_path {
        if ff.contains('/') || ff.contains('\\') {
            args.push("--ffmpeg-location".to_string());
            args.push(ff.to_string());
        }
    }

    args.push("--audio-format".to_string());
    args.push(options.audio_format.as_ytdlp_flag().to_string());
    if matches!(
        options.audio_format,
        YtdlpAudioFormat::Opus | YtdlpAudioFormat::Mp3 | YtdlpAudioFormat::M4a
    ) {
        args.push("--audio-quality".to_string());
        args.push("0".to_string());
    }

    if options.embed_metadata {
        args.push("--embed-metadata".to_string());
        if let Some(meta) = metadata {
            let album_artist = meta.album_artist.as_deref().unwrap_or(&meta.artist);
            let mut tokens = vec![
                "-map_metadata:s:a".to_string(),
                "-1".to_string(),
                "-metadata".to_string(),
                format!("title={}", meta.title),
            ];
            if !options.prefer_source_metadata {
                tokens.push("-metadata".to_string());
                tokens.push(format!("artist={}", meta.artist));
                tokens.push("-metadata".to_string());
                tokens.push(format!("album_artist={album_artist}"));
                tokens.push("-metadata".to_string());
                tokens.push(format!("album={}", meta.album));
            }
            if let Some(track) = meta.track_number.filter(|&n| n > 0) {
                tokens.push("-metadata".to_string());
                tokens.push(format!("track={track}"));
            }
            if !options.prefer_source_metadata && album_artist.eq_ignore_ascii_case("Various Artists") {
                tokens.push("-metadata".to_string());
                tokens.push("compilation=1".to_string());
            }
            let joined = tokens
                .iter()
                .map(|t| quote_shlex_arg(t))
                .collect::<Vec<_>>()
                .join(" ");
            args.push("--ppa".to_string());
            args.push(format!("Metadata:{joined}"));
        }
    }

    if options.embed_thumbnail {
        args.push("--embed-thumbnail".to_string());
        args.push("--convert-thumbnails".to_string());
        args.push("jpg".to_string());
        if options.square_crop_thumbnail {
            args.push("--ppa".to_string());
            args.push(r#"ThumbnailsConvertor:-vf "crop='min(iw,ih)':'min(iw,ih)'""#.to_string());
        }
    }

    if options.write_synced_lyrics {
        args.extend([
            "--write-subs".to_string(),
            "--write-auto-subs".to_string(),
            "--sub-langs".to_string(),
            "en.*,-live_chat".to_string(),
            "--convert-subs".to_string(),
            "lrc".to_string(),
        ]);
    }

    if options.sponsor_block {
        args.push("--sponsorblock-remove".to_string());
        args.push("music_offtopic,sponsor,intro,outro,selfpromo".to_string());
    }

    if options.skip_duplicates {
        if let Some(path) = archive_path {
            args.push("--download-archive".to_string());
            args.push(path.to_string_lossy().into_owned());
        }
    }

    args.push("-o".to_string());
    args.push(output_template.to_string());
    args.push(url.to_string());
    args
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_noise_and_splits_artist_title() {
        let cleaned = clean_youtube_metadata(
            "Radiohead - Creep (Official Music Video) [4K]",
            Some("RadioheadVEVO"),
            None,
        );
        assert_eq!(cleaned.artist, "Radiohead");
        assert_eq!(cleaned.title, "Creep");
    }

    #[test]
    fn cleans_topic_suffix_and_preserves_album() {
        let cleaned = clean_youtube_metadata(
            "Midnight City (Remastered 2021)",
            Some("M83 - Topic"),
            Some("Hurry Up"),
        );
        assert_eq!(cleaned.artist, "M83");
        assert_eq!(cleaned.title, "Midnight City");
        assert_eq!(cleaned.album, "Hurry Up");
    }

    #[test]
    fn sanitizes_traversal_forbidden_and_reserved_names() {
        assert_eq!(sanitize_path_segment("../../../etc/passwd", "Fallback"), "etc passwd");
        assert_eq!(sanitize_path_segment("AC/DC: Back*In?Black", "Fallback"), "AC DC Back In Black");
        assert_eq!(sanitize_path_segment("CON", "Fallback"), "_CON");
        assert_eq!(sanitize_path_segment("   ...   ", "Fallback"), "Fallback");
    }

    #[test]
    fn sanitizes_windows_reserved_names_with_dot_extensions() {
        assert_eq!(sanitize_path_segment("CON.1", "Track"), "_CON.1");
        assert_eq!(sanitize_path_segment("NUL.Remix", "Track"), "_NUL.Remix");
        assert_eq!(sanitize_path_segment("AUX.Vol2", "Track"), "_AUX.Vol2");
        assert_eq!(sanitize_path_segment("LPT1.foo", "Track"), "_LPT1.foo");
        assert_eq!(sanitize_path_segment("CONAN", "Track"), "CONAN");
    }

    #[test]
    fn truncates_long_segment_without_trailing_dot_or_whitespace() {
        let raw = format!("{}.rest", "a".repeat(119));
        let sanitized = sanitize_path_segment(&raw, "Track");
        assert!(!sanitized.ends_with('.'), "unexpected trailing dot: {sanitized}");
        assert!(!sanitized.ends_with(char::is_whitespace));
        assert_eq!(sanitized, "a".repeat(119));

        let raw_space_dot = format!("{} .rest", "b".repeat(118));
        let sanitized2 = sanitize_path_segment(&raw_space_dot, "Track");
        assert!(!sanitized2.ends_with('.'));
        assert!(!sanitized2.ends_with(char::is_whitespace));
        assert_eq!(sanitized2, "b".repeat(118));
    }

    #[test]
    fn keeps_output_directory_inside_library_root() {
        let root = std::env::temp_dir().join("music-test-root");
        let out = resolve_output_directory(&root, true, "../Evil", "Album: 1", None).unwrap();
        assert!(out.starts_with(normalize_lexical(&root)));
    }

    #[test]
    fn quotes_shlex_and_cleans_album_playlist_titles() {
        assert_eq!(
            quote_shlex_arg("Album: Vol. 1's\nMix"),
            r#"'Album: Vol. 1'"'"'s Mix'"#
        );
        assert_eq!(
            clean_playlist_album_title(Some("Album - Terraria (Soundtrack)")).as_deref(),
            Some("Terraria (Soundtrack)")
        );
        assert_eq!(clean_playlist_album_title(Some("Mix - Flower In A Hurricane")), None);
    }

    #[test]
    fn classifies_yt_music_mix_vs_album_urls() {
        let mix1 = classify_youtube_url(
            "https://music.youtube.com/watch?v=JWxoRY7AFSw&list=RDAMVMJWxoRY7AFSw",
        );
        assert!(mix1.is_youtube);
        assert!(mix1.has_video_id);
        assert!(mix1.has_playlist);
        assert!(mix1.is_auto_mix);
        assert!(!mix1.is_album_playlist);

        let album = classify_youtube_url(
            "https://music.youtube.com/playlist?list=OLAK5uy_mPd3bgeYqn1kYq4WcMkK81W_Ah0aEQypE",
        );
        assert!(album.is_youtube);
        assert!(!album.has_video_id);
        assert!(album.has_playlist);
        assert!(!album.is_auto_mix);
        assert!(album.is_album_playlist);
    }

    #[test]
    fn classifies_multibyte_list_param_without_panic() {
        let info1 = classify_youtube_url("https://www.youtube.com/watch?v=abc&list=%E2%9C%93");
        assert!(info1.is_youtube);
        assert!(info1.has_playlist);
        assert!(!info1.is_auto_mix);
        assert!(!info1.is_album_playlist);

        let info2 = classify_youtube_url("https://www.youtube.com/watch?v=abc&list=1234567%C3%A9");
        assert!(info2.is_youtube);
        assert!(info2.has_playlist);
        assert!(!info2.is_auto_mix);
        assert!(!info2.is_album_playlist);
    }

    #[test]
    fn builds_exact_ytdlp_cli_arguments() {
        let opts = YtdlpPresetOptions {
            audio_format: YtdlpAudioFormat::Opus,
            embed_metadata: true,
            prefer_source_metadata: false,
            embed_thumbnail: true,
            square_crop_thumbnail: true,
            write_synced_lyrics: true,
            sponsor_block: true,
            organize_by_artist_album: true,
            auto_scan: true,
            skip_duplicates: true,
        };
        let meta = YtdlpMetadataOverrides {
            title: "Flower In A Hurricane [100%: Test]".to_string(),
            artist: "Justice & 𝐌𝐔𝐒𝐈𝐂 𝐕𝐈𝐁𝐄".to_string(),
            album: "Vol. 1's Score".to_string(),
            album_artist: None,
            track_number: Some(3),
        };

        let args = build_ytdlp_args(
            "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
            "/music/Artist/Album/Track.%(ext)s",
            Some("ffmpeg"),
            &opts,
            Some(&meta),
            None,
        );

        assert!(!args.iter().any(|a| a == "--ffmpeg-location"));
        assert!(args.iter().any(|a| a == "--embed-metadata"));
        assert!(args.iter().any(|a| a == "--embed-thumbnail"));
        assert!(args
            .iter()
            .any(|a| a == r#"ThumbnailsConvertor:-vf "crop='min(iw,ih)':'min(iw,ih)'""#));
        let meta_ppa = args.iter().find(|a| a.starts_with("Metadata:")).unwrap();
        assert!(meta_ppa.contains("'title=Flower In A Hurricane [100%: Test]'"));
        assert!(meta_ppa.contains("'artist=Justice & 𝐌𝐔𝐒𝐈𝐂 𝐕𝐈𝐁𝐄'"));
        assert!(meta_ppa.contains("'track=3'"));
        assert!(args.iter().any(|a| a == "en.*,-live_chat"));
        assert!(args.iter().any(|a| a == "lrc"));
        assert!(args.iter().any(|a| a == "--sponsorblock-remove"));
        assert!(args.iter().any(|a| a == "after_move:FINAL_PATH|%(filepath)s"));
        assert!(args
            .iter()
            .any(|a| a == "after_move:CHANNEL_META|%(channel_url)j|%(uploader_url)j|%(channel)j|%(uploader)j"));
        assert_eq!(args.last().unwrap(), "https://www.youtube.com/watch?v=dQw4w9WgXcQ");

        let explicit = build_ytdlp_args(
            "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
            "/music/Track.%(ext)s",
            Some("/usr/bin/ffmpeg"),
            &opts,
            None,
            None,
        );
        assert!(explicit.iter().any(|a| a == "--ffmpeg-location"));
        assert!(explicit.iter().any(|a| a == "/usr/bin/ffmpeg"));
    }

    #[test]
    fn topic_channel_preserves_artist_when_title_contains_dash() {
        let cleaned = clean_youtube_metadata(
            "Wait - Kygo Remix",
            Some("M83 - Topic"),
            Some("Hurry Up, We're Dreaming"),
        );
        assert_eq!(cleaned.artist, "M83");
        assert_eq!(cleaned.title, "Wait - Kygo Remix");
        assert_eq!(cleaned.album, "Hurry Up, We're Dreaming");

        // Generic "Release - Topic" should still split "Artist - Title"
        let release_cleaned = clean_youtube_metadata(
            "Artist X - Cool Song (Official Audio)",
            Some("Release - Topic"),
            Some("Album A"),
        );
        assert_eq!(release_cleaned.artist, "Artist X");
        assert_eq!(release_cleaned.title, "Cool Song");
        assert_eq!(release_cleaned.album, "Album A");
    }

    #[test]
    fn build_ytdlp_args_strips_stream_tags_and_marks_various_artists_compilation() {
        let opts = YtdlpPresetOptions {
            audio_format: YtdlpAudioFormat::Opus,
            embed_metadata: true,
            prefer_source_metadata: false,
            embed_thumbnail: false,
            square_crop_thumbnail: false,
            write_synced_lyrics: false,
            sponsor_block: false,
            organize_by_artist_album: true,
            auto_scan: true,
            skip_duplicates: true,
        };

        let va_meta = YtdlpMetadataOverrides {
            title: "Song 1".to_string(),
            artist: "Track Artist".to_string(),
            album: "Album A".to_string(),
            album_artist: Some("Various Artists".to_string()),
            track_number: Some(1),
        };
        let va_args = build_ytdlp_args(
            "https://www.youtube.com/watch?v=abc",
            "/music/Track.%(ext)s",
            None,
            &opts,
            Some(&va_meta),
            None,
        );
        let va_ppa = va_args.iter().find(|a| a.starts_with("Metadata:")).unwrap();
        assert!(va_ppa.contains("'-map_metadata:s:a' '-1'"), "got {va_ppa}");
        assert!(va_ppa.contains("'album_artist=Various Artists'"), "got {va_ppa}");
        assert!(va_ppa.contains("'compilation=1'"), "got {va_ppa}");

        let single_meta = YtdlpMetadataOverrides {
            title: "Song 1".to_string(),
            artist: "Artist A & Guest".to_string(),
            album: "Album A".to_string(),
            album_artist: Some("Artist A".to_string()),
            track_number: Some(1),
        };
        let single_args = build_ytdlp_args(
            "https://www.youtube.com/watch?v=abc",
            "/music/Track.%(ext)s",
            None,
            &opts,
            Some(&single_meta),
            None,
        );
        let single_ppa = single_args.iter().find(|a| a.starts_with("Metadata:")).unwrap();
        assert!(single_ppa.contains("'-map_metadata:s:a' '-1'"));
        assert!(single_ppa.contains("'album_artist=Artist A'"));
        assert!(!single_ppa.contains("compilation=1"));
    }

    #[test]
    fn skip_duplicates_defaults_true_and_toggles_download_archive_arg() {
        let default_opts: YtdlpPresetOptions = serde_json::from_str("{}").unwrap();
        assert!(default_opts.skip_duplicates);

        let disabled_opts: YtdlpPresetOptions =
            serde_json::from_str(r#"{"skipDuplicates":false}"#).unwrap();
        assert!(!disabled_opts.skip_duplicates);

        let archive = Path::new("/tmp/test-data/ytdlp-archive.txt");

        let with_archive = build_ytdlp_args(
            "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
            "/music/Track.%(ext)s",
            None,
            &default_opts,
            None,
            Some(archive),
        );
        let idx = with_archive
            .iter()
            .position(|a| a == "--download-archive")
            .expect("expected --download-archive flag when skip_duplicates is true");
        assert_eq!(with_archive[idx + 1], archive.to_string_lossy());
        assert!(
            with_archive.iter().any(|a| a == "--no-quiet"),
            "expected --no-quiet so --print does not silence archive skip lines"
        );

        let without_archive_flag = build_ytdlp_args(
            "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
            "/music/Track.%(ext)s",
            None,
            &disabled_opts,
            None,
            Some(archive),
        );
        assert!(!without_archive_flag.iter().any(|a| a == "--download-archive"));

        let no_path = build_ytdlp_args(
            "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
            "/music/Track.%(ext)s",
            None,
            &default_opts,
            None,
            None,
        );
        assert!(!no_path.iter().any(|a| a == "--download-archive"));
    }

    #[test]
    fn prefer_source_metadata_defaults_true_and_omits_album_artist_overrides() {
        let default_opts: YtdlpPresetOptions = serde_json::from_str("{}").unwrap();
        assert!(default_opts.prefer_source_metadata);

        let meta = YtdlpMetadataOverrides {
            title: "Somewhere I Belong".to_string(),
            artist: "Linkin Park".to_string(),
            album: "Temproray".to_string(),
            album_artist: Some("Various Artists".to_string()),
            track_number: Some(3),
        };
        let args = build_ytdlp_args(
            "https://music.youtube.com/watch?v=zsCD5XCu6CM",
            "/music/Track.%(ext)s",
            None,
            &default_opts,
            Some(&meta),
            None,
        );

        assert!(args.iter().any(|a| {
            a == "after_move:TRACK_META|%(track)j|%(artist)j|%(album)j|%(album_artist)j"
        }));
        let ppa = args.iter().find(|a| a.starts_with("Metadata:")).unwrap();
        assert!(ppa.contains("'-map_metadata:s:a' '-1'"), "got {ppa}");
        assert!(ppa.contains("'title=Somewhere I Belong'"), "got {ppa}");
        assert!(ppa.contains("'track=3'"), "got {ppa}");
        assert!(!ppa.contains("artist=Linkin Park"), "should not clobber artist: {ppa}");
        assert!(!ppa.contains("album=Temproray"), "should not clobber album: {ppa}");
        assert!(!ppa.contains("album_artist="), "should not clobber album_artist: {ppa}");
        assert!(!ppa.contains("compilation=1"), "should not force compilation=1: {ppa}");
    }
}
