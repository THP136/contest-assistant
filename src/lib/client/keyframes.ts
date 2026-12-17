"use client";

export interface ExtractedKeyframes {
  frames: string[]; // base64 JPEG data URLs
  durationSec: number;
  totalBytes: number;
}

function computeFrameDiff(prev: Uint8ClampedArray, next: Uint8ClampedArray): number {
  let sum = 0;
  const len = Math.min(prev.length, next.length);
  for (let i = 0; i < len; i += 4) {
    // Luminance diff
    const lumA = prev[i] * 0.299 + prev[i + 1] * 0.587 + prev[i + 2] * 0.114;
    const lumB = next[i] * 0.299 + next[i + 1] * 0.587 + next[i + 2] * 0.114;
    sum += Math.abs(lumA - lumB);
  }
  return sum / (len / 4);
}

/**
 * Extracts crisp, deduplicated HD JPEG keyframes from a video file in the browser.
 * Guarantees total payload stays safely under Vercel's 4.5MB serverless request limit.
 */
export async function extractKeyframesFromVideo(
  file: File,
  options?: {
    maxFrames?: number;
    maxWidth?: number;
    maxTotalBytes?: number;
    onProgress?: (pct: number) => void;
  }
): Promise<ExtractedKeyframes> {
  const maxFrames = options?.maxFrames ?? 12;
  const maxWidth = options?.maxWidth ?? 1080;
  const maxTotalBytes = options?.maxTotalBytes ?? 2.8 * 1024 * 1024;

  const url = URL.createObjectURL(file);
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  video.src = url;

  try {
    await new Promise<void>((resolve, reject) => {
      video.onloadedmetadata = () => resolve();
      video.onerror = () =>
        reject(new Error("Trình duyệt không đọc được định dạng video này."));
    });

    const duration =
      Number.isFinite(video.duration) && video.duration > 0
        ? video.duration
        : 10;

    // Sample slightly denser than maxFrames so scene-change dedupe picks sharp unique pages
    const candidateCount = Math.min(Math.max(Math.ceil(duration * 1.2), 6), 45);
    const step = duration / candidateCount;

    const scale = Math.min(1, maxWidth / Math.max(video.videoWidth || 1280, 1));
    const width = Math.max(320, Math.round((video.videoWidth || 1280) * scale));
    const height = Math.max(240, Math.round((video.videoHeight || 720) * scale));

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Không khởi tạo được Canvas 2D.");

    const thumbCanvas = document.createElement("canvas");
    thumbCanvas.width = 64;
    thumbCanvas.height = 36;
    const thumbCtx = thumbCanvas.getContext("2d");

    const candidates: Array<{ time: number; diff: number; dataUrl: string }> = [];
    let prevThumb: Uint8ClampedArray | null = null;
    const quality = 0.76;

    for (let i = 0; i < candidateCount; i++) {
      const targetTime = Math.min(
        Math.max(i * step + 0.1, 0),
        Math.max(duration - 0.05, 0)
      );
      await new Promise<void>((resolve) => {
        const onSeeked = () => {
          video.removeEventListener("seeked", onSeeked);
          resolve();
        };
        video.addEventListener("seeked", onSeeked);
        video.currentTime = targetTime;
      });

      ctx.drawImage(video, 0, 0, width, height);

      let diff = 255;
      if (thumbCtx) {
        thumbCtx.drawImage(video, 0, 0, 64, 36);
        const curThumb = thumbCtx.getImageData(0, 0, 64, 36).data;
        if (prevThumb) {
          diff = computeFrameDiff(prevThumb, curThumb);
        }
        prevThumb = new Uint8ClampedArray(curThumb);
      }

      // Skip near-identical static frames unless it's the first/last frame
      const isEdge = i === 0 || i === candidateCount - 1;
      if (isEdge || diff >= 6.5) {
        const dataUrl = canvas.toDataURL("image/jpeg", quality);
        candidates.push({ time: targetTime, diff, dataUrl });
      }

      options?.onProgress?.(Math.round(((i + 1) / candidateCount) * 100));
    }

    // If too many unique frames, evenly subsample while preserving chronological order
    let selected = candidates;
    if (selected.length > maxFrames) {
      const picked: typeof candidates = [];
      for (let i = 0; i < maxFrames; i++) {
        const idx = Math.round((i * (selected.length - 1)) / (maxFrames - 1));
        picked.push(selected[idx]);
      }
      selected = picked;
    }

    // Enforce total byte budget
    const frames: string[] = [];
    let totalBytes = 0;
    for (const item of selected) {
      const byteSize = item.dataUrl.length;
      if (frames.length > 0 && totalBytes + byteSize > maxTotalBytes) {
        break;
      }
      frames.push(item.dataUrl);
      totalBytes += byteSize;
    }

    if (frames.length === 0) {
      throw new Error("Không trích xuất được khung hình nào từ video.");
    }

    return {
      frames,
      durationSec: duration,
      totalBytes,
    };
  } finally {
    URL.revokeObjectURL(url);
  }
}
