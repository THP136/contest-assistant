"use client";

import { Mp3Encoder } from "@breezystack/lamejs";

export interface DecodedClip {
  questionId: string;
  samples: Float32Array;
  sampleRate: number;
  durationSec: number;
}

/**
 * Valid tiny 0.05s silent PCM WAV data URI used to synchronously unlock
 * iOS Safari / Android Chrome <audio> playback inside a user tap handler.
 */
export function createSilentWavDataUri(): string {
  const sampleRate = 8000;
  const numSamples = 400; // 50ms
  const byteRate = sampleRate * 2;
  const dataSize = numSamples * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) {
      view.setUint8(offset + i, s.charCodeAt(i));
    }
  };

  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, dataSize, true);

  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return `data:audio/wav;base64,${btoa(binary)}`;
}

/**
 * Downmix AudioBuffer to mono Float32Array and linearly resample to targetRate.
 */
function resampleMono(audioBuffer: AudioBuffer, targetRate: number): Float32Array {
  const numChannels = audioBuffer.numberOfChannels;
  const length = audioBuffer.length;
  const mono = new Float32Array(length);

  for (let ch = 0; ch < numChannels; ch++) {
    const data = audioBuffer.getChannelData(ch);
    for (let i = 0; i < length; i++) {
      mono[i] += data[i] / numChannels;
    }
  }

  if (audioBuffer.sampleRate === targetRate) {
    return mono;
  }

  const ratio = audioBuffer.sampleRate / targetRate;
  const outLength = Math.max(1, Math.round(length / ratio));
  const output = new Float32Array(outLength);

  for (let i = 0; i < outLength; i++) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const s0 = mono[Math.min(idx, length - 1)];
    const s1 = mono[Math.min(idx + 1, length - 1)];
    output[i] = s0 + (s1 - s0) * frac;
  }

  return output;
}

export async function decodeMp3ToMonoClip(
  questionId: string,
  mp3ArrayBuffer: ArrayBuffer,
  targetSampleRate = 24000
): Promise<DecodedClip> {
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext })
      .webkitAudioContext;
  const ctx = new AudioCtx();
  try {
    // Slice copy because decodeAudioData detaches the ArrayBuffer in some browsers
    const copy = mp3ArrayBuffer.slice(0);
    const decoded = await ctx.decodeAudioData(copy);
    const samples = resampleMono(decoded, targetSampleRate);
    return {
      questionId,
      samples,
      sampleRate: targetSampleRate,
      durationSec: samples.length / targetSampleRate,
    };
  } finally {
    await ctx.close().catch(() => {});
  }
}

function floatToInt16(input: Float32Array): Int16Array {
  const output = new Int16Array(input.length);
  for (let i = 0; i < input.length; i++) {
    const s = Math.max(-1, Math.min(1, input[i]));
    output[i] = s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff);
  }
  return output;
}

function encodeMonoWav(pcm16: Int16Array, sampleRate: number): Blob {
  const dataSize = pcm16.length * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) {
      view.setUint8(offset + i, s.charCodeAt(i));
    }
  };

  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < pcm16.length; i++, offset += 2) {
    view.setInt16(offset, pcm16[i], true);
  }

  return new Blob([buffer], { type: "audio/wav" });
}

/**
 * Stitches all decoded question audio clips with configurable pause silence
 * and repeat count into a single standards-compliant MP3 file (64kbps mono).
 */
export function buildCombinedAudioBlob(
  clips: DecodedClip[],
  options?: {
    pauseGapMs?: number;
    loopPauseMs?: number;
    repeatCount?: number;
    kbps?: number;
  }
): { blob: Blob; extension: "mp3" | "wav"; durationSec: number } {
  if (clips.length === 0) {
    throw new Error("Chưa có dữ liệu âm thanh để xuất file.");
  }

  const sampleRate = clips[0].sampleRate || 24000;
  const pauseSamples = Math.round(((options?.pauseGapMs ?? 1000) / 1000) * sampleRate);
  const loopPauseSamples = Math.round(
    ((options?.loopPauseMs ?? 2000) / 1000) * sampleRate
  );
  const repeatCount = Math.max(1, Math.min(10, Math.round(options?.repeatCount ?? 1)));
  const kbps = options?.kbps ?? 64;

  // Compute total length of 1 cycle
  let oneCycleLen = 0;
  for (let i = 0; i < clips.length; i++) {
    oneCycleLen += clips[i].samples.length;
    if (i < clips.length - 1) oneCycleLen += pauseSamples;
  }

  const totalLen =
    oneCycleLen * repeatCount + loopPauseSamples * Math.max(0, repeatCount - 1);
  const merged = new Float32Array(totalLen);

  let cursor = 0;
  for (let loop = 0; loop < repeatCount; loop++) {
    for (let i = 0; i < clips.length; i++) {
      merged.set(clips[i].samples, cursor);
      cursor += clips[i].samples.length;
      if (i < clips.length - 1) {
        cursor += pauseSamples;
      }
    }
    if (loop < repeatCount - 1) {
      cursor += loopPauseSamples;
    }
  }

  const pcm16 = floatToInt16(merged);
  const durationSec = merged.length / sampleRate;

  try {
    const encoder = new Mp3Encoder(1, sampleRate, kbps);
    const mp3Chunks: BlobPart[] = [];
    const blockSize = 1152;

    for (let i = 0; i < pcm16.length; i += blockSize) {
      const slice = pcm16.subarray(i, i + blockSize);
      const mp3buf = encoder.encodeBuffer(slice);
      if (mp3buf.length > 0) {
        mp3Chunks.push(new Uint8Array(mp3buf));
      }
    }

    const flushed = encoder.flush();
    if (flushed.length > 0) {
      mp3Chunks.push(new Uint8Array(flushed));
    }

    return {
      blob: new Blob(mp3Chunks, { type: "audio/mpeg" }),
      extension: "mp3",
      durationSec,
    };
  } catch {
    return {
      blob: encodeMonoWav(pcm16, sampleRate),
      extension: "wav",
      durationSec,
    };
  }
}

export function triggerBrowserDownload(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function canShareFile(blob: Blob, fileName: string): boolean {
  if (typeof navigator === "undefined" || !("share" in navigator)) {
    return false;
  }
  try {
    const file = new File([blob], fileName, { type: blob.type });
    return Boolean(navigator.canShare && navigator.canShare({ files: [file] }));
  } catch {
    return false;
  }
}

export async function shareFileToPhone(
  blob: Blob,
  fileName: string,
  title: string
): Promise<boolean> {
  if (typeof navigator === "undefined" || !navigator.share) return false;
  const file = new File([blob], fileName, { type: blob.type });
  if (navigator.canShare && !navigator.canShare({ files: [file] })) {
    return false;
  }
  await navigator.share({
    title,
    files: [file],
  });
  return true;
}
