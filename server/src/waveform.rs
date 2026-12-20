use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use axum::extract::{Path as AxumPath, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use serde::Serialize;
use serde_json::json;
use tokio::io::AsyncReadExt;
use tokio::process::Command;

use crate::db::Database;
use crate::subsonic::media::safe_resolve_music_path;

const WAVEFORM_BARS: usize = 120;
const FFMPEG_TIMEOUT: Duration = Duration::from_secs(20);
const MAX_PCM_BYTES: usize = 80 * 1024 * 1024;
const READ_BUF_BYTES: usize = 16 * 1024;
const CHUNK_SAMPLES: usize = 256;

#[derive(Clone)]
pub struct WaveformState {
    pub db: Database,
    pub music_root: PathBuf,
    pub ffmpeg_bin: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct WaveformResponse {
    song_id: String,
    peaks: Vec<u8>,
    cached: bool,
}

enum ExtractError {
    Spawn(String),
    Timeout,
    Failed(String),
}

#[derive(Default)]
struct ChunkAccumulator {
    sum_sq: f64,
    chunk_max: f32,
    sample_count: usize,
    peaks: Vec<f32>,
}

impl ChunkAccumulator {
    fn push_sample(&mut self, sample: i16) {
        let norm = (f64::from(sample) / 32768.0).abs();
        let norm_f32 = (norm as f32).clamp(0.0, 1.0);
        self.sum_sq += norm * norm;
        if norm_f32 > self.chunk_max {
            self.chunk_max = norm_f32;
        }
        self.sample_count += 1;
        if self.sample_count >= CHUNK_SAMPLES {
            self.flush_chunk();
        }
    }

    fn flush_chunk(&mut self) {
        if self.sample_count == 0 {
            return;
        }
        let rms = (self.sum_sq / self.sample_count as f64).sqrt() as f32;
        let blended = (rms * 0.65 + self.chunk_max * 0.35).clamp(0.0, 1.0);
        self.peaks.push(blended);
        self.sum_sq = 0.0;
        self.chunk_max = 0.0;
        self.sample_count = 0;
    }

    fn finish(&mut self) {
        self.flush_chunk();
    }
}

pub fn waveform_router(state: WaveformState) -> Router {
    Router::new()
        .route("/{songId}", get(get_waveform_handler))
        .with_state(state)
}

fn json_error(status: StatusCode, msg: impl Into<String>) -> Response {
    (status, Json(json!({ "error": msg.into() }))).into_response()
}

fn sanitize_peak(value: f32) -> f32 {
    if value.is_nan() {
        0.0
    } else {
        value.clamp(0.0, 1.0)
    }
}

pub fn downsample_peaks(raw: &[f32], bars: usize) -> Vec<u8> {
    if bars == 0 {
        return Vec::new();
    }
    if raw.is_empty() {
        return vec![0u8; bars];
    }

    let mut buckets = Vec::with_capacity(bars);
    let len = raw.len();

    if bars == 1 {
        let max_sample = raw.iter().copied().map(sanitize_peak).fold(0.0_f32, f32::max);
        buckets.push(max_sample);
    } else if len >= bars {
        let len_u = len as u128;
        let bars_u = bars as u128;
        for b in 0..bars {
            let b_u = b as u128;
            let start = (b_u * len_u / bars_u) as usize;
            let end = (((b_u + 1) * len_u) / bars_u) as usize;
            let end = end.max(start.saturating_add(1)).min(len);
            let bucket_max = raw
                .get(start..end)
                .unwrap_or(&[])
                .iter()
                .copied()
                .map(sanitize_peak)
                .fold(0.0_f32, f32::max);
            buckets.push(bucket_max);
        }
    } else if len == 1 {
        let val = raw.first().copied().map(sanitize_peak).unwrap_or(0.0);
        buckets.resize(bars, val);
    } else {
        let max_idx = (len - 1) as f32;
        let denom = (bars - 1) as f32;
        for b in 0..bars {
            let pos = (b as f32) * max_idx / denom;
            let lo = (pos.floor() as usize).min(len - 1);
            let hi = (lo + 1).min(len - 1);
            let frac = (pos - lo as f32).clamp(0.0, 1.0);
            let lo_val = raw.get(lo).copied().map(sanitize_peak).unwrap_or(0.0);
            let hi_val = raw.get(hi).copied().map(sanitize_peak).unwrap_or(lo_val);
            let interp = lo_val + (hi_val - lo_val) * frac;
            buckets.push(interp);
        }
    }

    let max_val = buckets.iter().copied().fold(0.0_f32, f32::max);
    if max_val <= 0.0 {
        return vec![0u8; bars];
    }

    buckets
        .into_iter()
        .map(|v| ((v / max_val) * 255.0).round().clamp(0.0, 255.0) as u8)
        .collect()
}

async fn extract_waveform_peaks(ffmpeg_bin: &str, abs_path: &Path) -> Result<Vec<u8>, ExtractError> {
    let mut cmd = Command::new(ffmpeg_bin);
    cmd.kill_on_drop(true)
        .args(["-v", "error", "-i"])
        .arg(abs_path)
        .args(["-ac", "1", "-ar", "8000", "-f", "s16le", "-"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());

    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = cmd
        .spawn()
        .map_err(|e| ExtractError::Spawn(format!("Failed to start ffmpeg: {e}")))?;

    let Some(mut stdout) = child.stdout.take() else {
        let _ = child.kill().await;
        let _ = child.wait().await;
        return Err(ExtractError::Failed(
            "ffmpeg stdout unavailable".to_string(),
        ));
    };

    let read_future = async {
        let mut buf = vec![0u8; READ_BUF_BYTES];
        let mut carry: Option<u8> = None;
        let mut accum = ChunkAccumulator::default();
        let mut total_bytes: usize = 0;
        let mut hit_cap = false;

        loop {
            let remaining = MAX_PCM_BYTES.saturating_sub(total_bytes);
            if remaining == 0 {
                hit_cap = true;
                break;
            }

            let n = match stdout.read(&mut buf).await {
                Ok(0) => break,
                Ok(n) => n,
                Err(e) => return Err(format!("Failed reading ffmpeg output: {e}")),
            };

            let take = n.min(remaining);
            let Some(slice) = buf.get(..take) else {
                break;
            };
            total_bytes = total_bytes.saturating_add(slice.len());

            let mut rest = slice;
            if let Some(prev) = carry.take() {
                if let Some((&first, tail)) = slice.split_first() {
                    accum.push_sample(i16::from_le_bytes([prev, first]));
                    rest = tail;
                } else {
                    carry = Some(prev);
                }
            }

            let (pairs, rem) = rest.as_chunks::<2>();
            for &[lo, hi] in pairs {
                accum.push_sample(i16::from_le_bytes([lo, hi]));
            }
            if let Some(&b) = rem.first() {
                carry = Some(b);
            }

            if total_bytes >= MAX_PCM_BYTES {
                hit_cap = true;
                break;
            }
        }

        accum.finish();
        Ok((accum.peaks, hit_cap))
    };

    let result = tokio::time::timeout(FFMPEG_TIMEOUT, read_future).await;
    drop(stdout);

    let (chunk_peaks, hit_cap) = match result {
        Ok(Ok(data)) => data,
        Ok(Err(err)) => {
            let _ = child.kill().await;
            let _ = child.wait().await;
            return Err(ExtractError::Failed(err));
        }
        Err(_) => {
            let _ = child.kill().await;
            let _ = child.wait().await;
            return Err(ExtractError::Timeout);
        }
    };

    if hit_cap {
        let _ = child.kill().await;
        let _ = child.wait().await;
    } else {
        let status = child
            .wait()
            .await
            .map_err(|e| ExtractError::Failed(format!("ffmpeg wait failed: {e}")))?;
        if !status.success() {
            return Err(ExtractError::Failed(
                "ffmpeg failed to decode audio".to_string(),
            ));
        }
    }

    Ok(downsample_peaks(&chunk_peaks, WAVEFORM_BARS))
}

async fn get_waveform_handler(
    State(state): State<WaveformState>,
    AxumPath(song_id): AxumPath<String>,
) -> Response {
    if song_id.is_empty() || song_id.len() > 256 {
        return json_error(StatusCode::NOT_FOUND, "Song not found");
    }

    let info = match state.db.get_song_file_info(&song_id) {
        Ok(Some(info)) => info,
        Ok(None) => return json_error(StatusCode::NOT_FOUND, "Song not found"),
        Err(err) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, err),
    };

    if let Some(peaks) = state
        .db
        .get_waveform(&song_id, info.mtime_ms)
        .ok()
        .flatten()
        .filter(|p| p.len() == WAVEFORM_BARS)
    {
        return Json(WaveformResponse {
            song_id,
            peaks,
            cached: true,
        })
        .into_response();
    }

    let Ok(abs_path) = safe_resolve_music_path(&state.music_root, &info.path) else {
        return json_error(StatusCode::NOT_FOUND, "Invalid song path");
    };

    match tokio::fs::metadata(&abs_path).await {
        Ok(meta) if meta.is_file() => {}
        _ => return json_error(StatusCode::NOT_FOUND, "Song file not found"),
    }

    let peaks = match extract_waveform_peaks(&state.ffmpeg_bin, &abs_path).await {
        Ok(peaks) => peaks,
        Err(ExtractError::Timeout) => {
            return json_error(StatusCode::GATEWAY_TIMEOUT, "Waveform extraction timed out");
        }
        Err(ExtractError::Spawn(msg)) | Err(ExtractError::Failed(msg)) => {
            return json_error(StatusCode::INTERNAL_SERVER_ERROR, msg);
        }
    };

    let _ = state.db.upsert_waveform(&song_id, info.mtime_ms, &peaks);

    Json(WaveformResponse {
        song_id,
        peaks,
        cached: false,
    })
    .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn downsample_empty_returns_zeros() {
        assert_eq!(downsample_peaks(&[], WAVEFORM_BARS), vec![0u8; WAVEFORM_BARS]);
        assert!(downsample_peaks(&[], 0).is_empty());
        assert!(downsample_peaks(&[0.5, 1.0], 0).is_empty());
    }

    #[test]
    fn downsample_silence_returns_zeros() {
        let silence = vec![0.0_f32; 240];
        let out = downsample_peaks(&silence, WAVEFORM_BARS);
        assert_eq!(out.len(), WAVEFORM_BARS);
        assert!(out.iter().all(|&v| v == 0));
    }

    #[test]
    fn downsample_ramp_is_monotonic_and_normalized() {
        let ramp: Vec<f32> = (0..240).map(|i| i as f32 / 239.0).collect();
        let out = downsample_peaks(&ramp, WAVEFORM_BARS);
        assert_eq!(out.len(), WAVEFORM_BARS);
        assert_eq!(out[0], 1);
        assert_eq!(out[60], 129);
        assert_eq!(out[WAVEFORM_BARS - 1], 255);
        assert!(out.windows(2).all(|w| w[0] <= w[1]));

        let upsampled = downsample_peaks(&[0.0, 1.0], 5);
        assert_eq!(upsampled, vec![0, 64, 128, 191, 255]);
    }

    #[test]
    fn downsample_clipping_clamps_and_handles_non_finite() {
        assert_eq!(downsample_peaks(&[0.5, 2.0, 5.0], 3), vec![128, 255, 255]);
        assert_eq!(
            downsample_peaks(
                &[0.0, 0.5, 2.5, -0.4, f32::NAN, f32::INFINITY, f32::NEG_INFINITY],
                7
            ),
            vec![0, 128, 255, 0, 0, 255, 0]
        );
    }

    #[test]
    fn downsample_single_sample_and_single_bar() {
        assert_eq!(downsample_peaks(&[0.4], 4), vec![255, 255, 255, 255]);
        assert_eq!(downsample_peaks(&[0.0], 4), vec![0, 0, 0, 0]);
        assert_eq!(downsample_peaks(&[0.2, 0.7], 1), vec![255]);
        assert_eq!(downsample_peaks(&[0.0, 0.0], 1), vec![0]);
    }

    #[test]
    fn chunk_accumulator_handles_i16_extremes_without_overflow() {
        let mut acc = ChunkAccumulator::default();
        acc.push_sample(i16::MIN);
        acc.push_sample(i16::MAX);
        acc.finish();
        assert_eq!(acc.peaks.len(), 1);
        assert!(acc.peaks[0] > 0.99 && acc.peaks[0] <= 1.0);
    }
}
