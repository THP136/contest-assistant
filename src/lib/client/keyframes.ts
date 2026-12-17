"use client";

export interface ExtractedKeyframes {
  frames: string[]; // base64 JPEG data URLs
  durationSec: number;
  totalBytes: number;
  extractMs: number;
  seeksCount: number;
}

function computeFrameDiff(prev: Uint8ClampedArray, next: Uint8ClampedArray): number {
  let sum = 0;
  const len = Math.min(prev.length, next.length);
  for (let i = 0; i < len; i += 4) {
    const lumA = prev[i] * 0.299 + prev[i + 1] * 0.587 + prev[i + 2] * 0.114;
    const lumB = next[i] * 0.299 + next[i + 1] * 0.587 + next[i + 2] * 0.114;
    sum += Math.abs(lumA - lumB);
  }
  return sum / (len / 4);
}

function seekVideoSafely(video: HTMLVideoElement, targetTime: number, timeoutMs = 2000) {
  return new Promise<void>((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      video.removeEventListener("seeked", finish);
      resolve();
    };
    const timer = setTimeout(finish, timeoutMs);
    video.addEventListener("seeked", finish);
    try {
      video.currentTime = targetTime;
    } catch {
      finish();
    }
  });
}

/**
 * Fast, mobile-optimized keyframe extractor.
 * - Limits seeks (max 14) so iPhone HEVC .mov extraction finishes in ~1.5-3s instead of 20s+
 * - Clamps BOTH width and height (maxDim=960) so portrait 1080x1920 iPhone videos don't bloat 4x
 * - Deduplicates static scenes and keeps total payload compact (~350KB-1.1MB) for fast mobile upload & AI vision
 */
export async function extractKeyframesFromVideo(
  file: File,
  options?: {
    maxFrames?: number;
    maxDim?: number;
    maxTotalBytes?: number;
    quality?: number;
    onProgress?: (pct: number) => void;
  }
): Promise<ExtractedKeyframes> {
  const started = performance.now();
  const maxDim = options?.maxDim ?? 960;
  const quality = options?.quality ?? 0.68;
  const maxTotalBytes = options?.maxTotalBytes ?? 1.2 * 1024 * 1024;

  const url = URL.createObjectURL(file);
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "metadata";
  video.src = url;

  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("Quá thời gian đọc metadata video.")),
        10_000
      );
      video.onloadedmetadata = () => {
        clearTimeout(timer);
        resolve();
      };
      video.onerror = () => {
        clearTimeout(timer);
        reject(new Error("Trình duyệt không đọc được định dạng video này."));
      };
    });

    const duration =
      Number.isFinite(video.duration) && video.duration > 0
        ? video.duration
        : 8;

    // Adaptive compact sampling: ~1 frame every 1.6s, capped at 14 seeks for fast mobile decode
    const candidateCount = Math.min(Math.max(Math.ceil(duration / 1.6), 4), 14);
    const maxFrames = options?.maxFrames ?? (duration > 28 ? 10 : 8);
    const step = duration / candidateCount;

    const rawW = Math.max(video.videoWidth || 1280, 1);
    const rawH = Math.max(video.videoHeight || 720, 1);
    const longestSide = Math.max(rawW, rawH);
    const scale = Math.min(1, maxDim / longestSide);
    const width = Math.max(240, Math.round(rawW * scale));
    const height = Math.max(240, Math.round(rawH * scale));

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Không khởi tạo được Canvas 2D.");

    const thumbCanvas = document.createElement("canvas");
    thumbCanvas.width = 48;
    thumbCanvas.height = 48;
    const thumbCtx = thumbCanvas.getContext("2d");

    const candidates: Array<{ time: number; diff: number; dataUrl: string }> = [];
    let prevThumb: Uint8ClampedArray | null = null;

    for (let i = 0; i < candidateCount; i++) {
      const targetTime = Math.min(
        Math.max(i * step + 0.15, 0.05),
        Math.max(duration - 0.05, 0)
      );
      await seekVideoSafely(video, targetTime, 2000);

      let diff = 255;
      if (thumbCtx) {
        thumbCtx.drawImage(video, 0, 0, 48, 48);
        const curThumb = thumbCtx.getImageData(0, 0, 48, 48).data;
        if (prevThumb) {
          diff = computeFrameDiff(prevThumb, curThumb);
        }
        prevThumb = new Uint8ClampedArray(curThumb);
      }

      const isEdge = i === 0 || i === candidateCount - 1;
      // Only encode full JPEG if frame actually changed (saves canvas.toDataURL CPU time!)
      if (isEdge || diff >= 6.0) {
        ctx.drawImage(video, 0, 0, width, height);
        const dataUrl = canvas.toDataURL("image/jpeg", quality);
        candidates.push({ time: targetTime, diff, dataUrl });
      }

      options?.onProgress?.(Math.round(((i + 1) / candidateCount) * 100));
    }

    let selected = candidates;
    if (selected.length > maxFrames) {
      const picked: typeof candidates = [];
      for (let i = 0; i < maxFrames; i++) {
        const idx = Math.round((i * (selected.length - 1)) / (maxFrames - 1));
        picked.push(selected[idx]);
      }
      selected = picked;
    }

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
      extractMs: Math.round(performance.now() - started),
      seeksCount: candidateCount,
    };
  } finally {
    URL.revokeObjectURL(url);
  }
}
