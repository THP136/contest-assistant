"use client";

import type { ExamQuestion, ReadingMode } from "@/types/exam";
import { buildSpokenScript } from "@/lib/law-prompt";
import type { DecodedClip } from "./audio-export";

export interface RenderedVideoResult {
  blob: Blob;
  mimeType: string;
  extension: "mp4" | "webm";
  durationSec: number;
}

function getPreferredVideoMimeType(): {
  mimeType: string;
  extension: "mp4" | "webm";
} {
  if (typeof MediaRecorder === "undefined") {
    throw new Error("Trình duyệt không hỗ trợ tạo video (MediaRecorder).");
  }
  const candidates: Array<{ mimeType: string; extension: "mp4" | "webm" }> = [
    { mimeType: 'video/mp4;codecs="avc1.42E01E,mp4a.40.2"', extension: "mp4" },
    { mimeType: "video/mp4", extension: "mp4" },
    { mimeType: "video/webm;codecs=vp9,opus", extension: "webm" },
    { mimeType: "video/webm;codecs=vp8,opus", extension: "webm" },
    { mimeType: "video/webm", extension: "webm" },
  ];

  for (const c of candidates) {
    if (MediaRecorder.isTypeSupported(c.mimeType)) {
      return c;
    }
  }
  return { mimeType: "", extension: "webm" };
}

function wrapText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number
): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = "";

  for (const word of words) {
    const test = line ? `${line} ${word}` : word;
    if (ctx.measureText(test).width <= maxWidth) {
      line = test;
    } else {
      if (line) lines.push(line);
      line = word;
      if (lines.length >= maxLines - 1) break;
    }
  }
  if (line && lines.length < maxLines) {
    lines.push(line);
  }
  if (lines.length === maxLines && words.length > 0) {
    const last = lines[maxLines - 1];
    if (ctx.measureText(last).width > maxWidth - 20) {
      lines[maxLines - 1] = last.slice(0, Math.max(0, last.length - 4)) + "...";
    }
  }
  return lines;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function drawQuestionSlide(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  params: {
    examTitle: string;
    question: ExamQuestion;
    readingMode: ReadingMode;
    index: number;
    total: number;
    progress: number; // 0..1 overall
  }
) {
  const { examTitle, question, readingMode, index, total, progress } = params;

  // Deep obsidian legal background gradient
  const bg = ctx.createLinearGradient(0, 0, 0, height);
  bg.addColorStop(0, "#0B1120");
  bg.addColorStop(0.55, "#111827");
  bg.addColorStop(1, "#090D16");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, width, height);

  // Top amber accent strip
  ctx.fillStyle = "#F59E0B";
  ctx.fillRect(0, 0, width, 10);

  // Header
  ctx.fillStyle = "#94A3B8";
  ctx.font = "600 24px -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.fillText("CONTEST ASSISTANT · ĐÁP ÁN ĐỀ THI", 48, 72);

  // Counter pill top-right
  const badgeText = `CÂU ${index + 1} / ${total}`;
  ctx.font = "700 24px -apple-system, BlinkMacSystemFont, sans-serif";
  const bw = ctx.measureText(badgeText).width + 40;
  drawRoundedRect(ctx, width - bw - 48, 38, bw, 48, 24);
  ctx.fillStyle = "rgba(245, 158, 11, 0.16)";
  ctx.fill();
  ctx.strokeStyle = "rgba(245, 158, 11, 0.5)";
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.fillStyle = "#FBBF24";
  ctx.fillText(badgeText, width - bw - 28, 71);

  // Exam title
  ctx.fillStyle = "#CBD5E1";
  ctx.font = "500 26px -apple-system, BlinkMacSystemFont, sans-serif";
  const titleLines = wrapText(ctx, examTitle, width - 96, 2);
  titleLines.forEach((l, idx) => ctx.fillText(l, 48, 128 + idx * 34));

  // Main Question card
  drawRoundedRect(ctx, 44, 210, width - 88, 340, 28);
  ctx.fillStyle = "rgba(30, 41, 59, 0.72)";
  ctx.fill();
  ctx.strokeStyle = "rgba(148, 163, 184, 0.2)";
  ctx.lineWidth = 2;
  ctx.stroke();

  ctx.fillStyle = "#F59E0B";
  ctx.font = "700 32px -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.fillText(`Câu ${question.number}`, 76, 266);

  ctx.fillStyle = "#F8FAFC";
  ctx.font = "600 30px -apple-system, BlinkMacSystemFont, sans-serif";
  const qLines = wrapText(ctx, question.question, width - 152, 6);
  qLines.forEach((l, idx) => ctx.fillText(l, 76, 320 + idx * 42));

  // Huge Glowing Answer Card
  drawRoundedRect(ctx, 44, 590, width - 88, 420, 32);
  const ansGrad = ctx.createLinearGradient(44, 590, width - 44, 1010);
  ansGrad.addColorStop(0, "rgba(6, 78, 59, 0.72)");
  ansGrad.addColorStop(1, "rgba(15, 23, 42, 0.9)");
  ctx.fillStyle = ansGrad;
  ctx.fill();
  ctx.strokeStyle = "#10B981";
  ctx.lineWidth = 3;
  ctx.stroke();

  ctx.fillStyle = "#34D399";
  ctx.font = "700 26px -apple-system, BlinkMacSystemFont, sans-serif";
  ctx.fillText("ĐÁP ÁN ĐÚNG", 80, 650);

  if (question.answerLetter) {
    drawRoundedRect(ctx, 80, 680, 124, 124, 28);
    ctx.fillStyle = "#10B981";
    ctx.fill();
    ctx.fillStyle = "#042F2E";
    ctx.font = "800 72px -apple-system, BlinkMacSystemFont, sans-serif";
    const lw = ctx.measureText(question.answerLetter).width;
    ctx.fillText(question.answerLetter, 80 + (124 - lw) / 2, 767);

    ctx.fillStyle = "#ECFDF5";
    ctx.font = "700 34px -apple-system, BlinkMacSystemFont, sans-serif";
    const ansLines = wrapText(ctx, question.answerText || "", width - 270, 4);
    ansLines.forEach((l, idx) => ctx.fillText(l, 228, 725 + idx * 44));
  } else {
    ctx.fillStyle = "#ECFDF5";
    ctx.font = "700 36px -apple-system, BlinkMacSystemFont, sans-serif";
    const ansLines = wrapText(ctx, question.answerText || "", width - 160, 5);
    ansLines.forEach((l, idx) => ctx.fillText(l, 80, 720 + idx * 48));
  }

  // Legal basis footer inside answer card
  if (question.legalBasis) {
    ctx.fillStyle = "#FDE68A";
    ctx.font = "600 26px -apple-system, BlinkMacSystemFont, sans-serif";
    const basisLines = wrapText(
      ctx,
      `Cơ sở: ${question.legalBasis}`,
      width - 160,
      2
    );
    basisLines.forEach((l, idx) => ctx.fillText(l, 80, 915 + idx * 36));
  }

  // Spoken subtitle caption strip
  const spoken = buildSpokenScript(question, readingMode);
  drawRoundedRect(ctx, 44, 1046, width - 88, 126, 20);
  ctx.fillStyle = "rgba(15, 23, 42, 0.85)";
  ctx.fill();
  ctx.fillStyle = "#E2E8F0";
  ctx.font = "500 25px -apple-system, BlinkMacSystemFont, sans-serif";
  const subLines = wrapText(ctx, `🔊 ${spoken}`, width - 140, 3);
  subLines.forEach((l, idx) => ctx.fillText(l, 70, 1088 + idx * 34));

  // Progress bar bottom
  drawRoundedRect(ctx, 44, 1212, width - 88, 16, 8);
  ctx.fillStyle = "rgba(148, 163, 184, 0.25)";
  ctx.fill();
  drawRoundedRect(
    ctx,
    44,
    1212,
    Math.max(16, (width - 88) * Math.min(1, Math.max(0, progress))),
    16,
    8
  );
  ctx.fillStyle = "#10B981";
  ctx.fill();
}

/**
 * Renders a 720x1280 vertical mobile-ready MP4/WebM video of all active answers
 * synced with their TTS voice audio, ready for inline autoplay or phone download.
 */
export async function renderResultVideoBlob(params: {
  examTitle: string;
  items: Array<{ question: ExamQuestion; clip: DecodedClip }>;
  readingMode: ReadingMode;
  pauseGapMs?: number;
  onProgress?: (pct: number) => void;
}): Promise<RenderedVideoResult> {
  const { examTitle, items, readingMode, onProgress } = params;
  const pauseGapSec = (params.pauseGapMs ?? 800) / 1000;

  if (items.length === 0) {
    throw new Error("Chưa có câu hỏi kèm âm thanh để dựng video.");
  }

  const width = 720;
  const height = 1280;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Không khởi tạo được Canvas dựng video.");

  if (typeof canvas.captureStream !== "function") {
    throw new Error(
      "Trình duyệt trên thiết bị này không hỗ trợ canvas.captureStream để xuất video."
    );
  }

  const { mimeType, extension } = getPreferredVideoMimeType();

  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext })
      .webkitAudioContext;
  const audioCtx = new AudioCtx();
  const dest = audioCtx.createMediaStreamDestination();

  // Build timeline schedule
  const timeline: Array<{
    startSec: number;
    endSec: number;
    index: number;
    question: ExamQuestion;
    clip: DecodedClip;
  }> = [];

  let totalDurationSec = 0;
  for (let i = 0; i < items.length; i++) {
    const startSec = totalDurationSec;
    const dur = Math.max(0.5, items[i].clip.durationSec);
    const endSec = startSec + dur + pauseGapSec;
    timeline.push({
      startSec,
      endSec,
      index: i,
      question: items[i].question,
      clip: items[i].clip,
    });
    totalDurationSec = endSec;
  }

  const videoStream = canvas.captureStream(24);
  const combinedStream = new MediaStream([
    ...videoStream.getVideoTracks(),
    ...dest.stream.getAudioTracks(),
  ]);

  const recorder = mimeType
    ? new MediaRecorder(combinedStream, {
        mimeType,
        videoBitsPerSecond: 1_500_000,
        audioBitsPerSecond: 96_000,
      })
    : new MediaRecorder(combinedStream);

  const chunks: BlobPart[] = [];
  recorder.ondataavailable = (ev) => {
    if (ev.data && ev.data.size > 0) chunks.push(ev.data);
  };

  const stopped = new Promise<Blob>((resolve, reject) => {
    recorder.onstop = () => {
      resolve(
        new Blob(chunks, {
          type: mimeType || (extension === "mp4" ? "video/mp4" : "video/webm"),
        })
      );
    };
    recorder.onerror = () => reject(new Error("Lỗi khi ghi luồng video."));
  });

  // Draw initial slide immediately
  drawQuestionSlide(ctx, width, height, {
    examTitle,
    question: timeline[0].question,
    readingMode,
    index: 0,
    total: timeline.length,
    progress: 0,
  });

  if (audioCtx.state === "suspended") {
    await audioCtx.resume();
  }

  // Schedule all audio clips into the MediaStreamDestination
  const baseAudioTime = audioCtx.currentTime + 0.12;
  for (const item of timeline) {
    const buf = audioCtx.createBuffer(
      1,
      item.clip.samples.length,
      item.clip.sampleRate
    );
    buf.getChannelData(0).set(item.clip.samples);
    const src = audioCtx.createBufferSource();
    src.buffer = buf;
    src.connect(dest);
    src.start(baseAudioTime + item.startSec);
  }

  recorder.start(250);
  const startWall = performance.now();

  await new Promise<void>((resolve) => {
    const tick = () => {
      const elapsedSec = (performance.now() - startWall) / 1000;
      const pct = Math.min(1, elapsedSec / Math.max(totalDurationSec, 0.1));
      onProgress?.(Math.round(pct * 100));

      const active =
        timeline.find((t) => elapsedSec >= t.startSec && elapsedSec < t.endSec) ||
        timeline[timeline.length - 1];

      drawQuestionSlide(ctx, width, height, {
        examTitle,
        question: active.question,
        readingMode,
        index: active.index,
        total: timeline.length,
        progress: pct,
      });

      if (elapsedSec >= totalDurationSec + 0.15) {
        resolve();
        return;
      }
      setTimeout(tick, 60);
    };
    tick();
  });

  recorder.stop();
  videoStream.getTracks().forEach((t) => t.stop());
  const blob = await stopped;
  await audioCtx.close().catch(() => {});

  return {
    blob,
    mimeType: blob.type || (extension === "mp4" ? "video/mp4" : "video/webm"),
    extension,
    durationSec: totalDurationSec,
  };
}
