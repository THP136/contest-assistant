import { MsEdgeTTS, OUTPUT_FORMAT } from "msedge-tts";
import type { TTSVoiceId } from "../types/exam";

export const ALLOWED_VOICES: ReadonlySet<string> = new Set<TTSVoiceId>([
  "vi-VN-HoaiMyNeural",
  "vi-VN-NamMinhNeural",
  "en-US-AvaMultilingualNeural",
  "google-vi",
]);

export const DEFAULT_TTS_VOICE: TTSVoiceId = "vi-VN-HoaiMyNeural";

export interface TtsSynthesisResult {
  buffer: Buffer | null;
  provider: "edge" | "google" | null;
  tries: number;
  ms: number;
  error?: string;
}

export interface TtsProviders {
  edge: (text: string, voice: string, timeoutMs: number) => Promise<Buffer>;
  google: (text: string, timeoutMs: number) => Promise<Buffer>;
}

/**
 * Sniff MP3 header: either MPEG frame sync (0xFF followed by top 3 bits 0xE0)
 * or ID3v2 tag ("ID3" = 0x49 0x44 0x33).
 * Prevents HTML error pages (HTTP 200) from passing as valid audio.
 */
export function isValidMp3(buf: Buffer | Uint8Array | null | undefined): boolean {
  if (!buf || buf.length < 16) return false;
  const isId3 = buf[0] === 0x49 && buf[1] === 0x44 && buf[2] === 0x33;
  const isMpegSync = buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0;
  return isId3 || isMpegSync;
}

/**
 * Escape XML special characters before passing text into MsEdgeTTS SSML template.
 */
export function escapeXml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/**
 * Chunk text on word/sentence boundaries to <= maxLen characters so Google Translate
 * TTS never truncates or rejects long Vietnamese sentences.
 */
export function chunkTextForGoogleTts(text: string, maxLen = 175): string[] {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (!normalized) return [];
  if (normalized.length <= maxLen) return [normalized];

  const chunks: string[] = [];
  const words = normalized.split(" ");
  let current = "";

  for (const word of words) {
    if (!current) {
      if (word.length <= maxLen) {
        current = word;
      } else {
        // Hard-split unusually long token
        for (let i = 0; i < word.length; i += maxLen) {
          chunks.push(word.slice(i, i + maxLen));
        }
      }
      continue;
    }

    if (current.length + 1 + word.length <= maxLen) {
      current += " " + word;
    } else {
      chunks.push(current);
      if (word.length <= maxLen) {
        current = word;
      } else {
        current = "";
        for (let i = 0; i < word.length; i += maxLen) {
          chunks.push(word.slice(i, i + maxLen));
        }
      }
    }
  }

  if (current) {
    chunks.push(current);
  }
  return chunks;
}

/**
 * Primary provider: Microsoft Edge Neural TTS via fresh MsEdgeTTS instance per attempt.
 */
export async function synthesizeWithEdge(
  text: string,
  voice: string,
  timeoutMs = 7000
): Promise<Buffer> {
  const format = OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3;
  if (!format) {
    throw new Error("OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3 is undefined");
  }

  const safeVoice = ALLOWED_VOICES.has(voice) ? voice : DEFAULT_TTS_VOICE;
  const tts = new MsEdgeTTS({
    connectionTimeoutMs: Math.min(timeoutMs, 6000),
    synthesisTimeoutMs: timeoutMs,
  });

  let timer: ReturnType<typeof setTimeout> | null = null;

  try {
    await Promise.race([
      tts.setMetadata(safeVoice, format),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("Edge TTS metadata timeout")),
          timeoutMs
        );
      }),
    ]);
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }

    const escaped = escapeXml(text);
    const { audioStream } = tts.toStream(escaped);

    const buffer = await new Promise<Buffer>((resolve, reject) => {
      const chunks: Buffer[] = [];
      let settled = false;

      const finish = (err?: Error) => {
        if (settled) return;
        settled = true;
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        if (err) {
          reject(err);
        } else {
          resolve(Buffer.concat(chunks));
        }
      };

      timer = setTimeout(() => {
        audioStream.destroy();
        finish(new Error("Edge TTS stream timeout"));
      }, timeoutMs);

      audioStream.on("data", (chunk: Buffer | Uint8Array) => {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      });
      audioStream.on("end", () => finish());
      audioStream.on("error", (err: Error) => finish(err));
      audioStream.on("close", () => {
        if (!settled && chunks.length > 0) {
          finish();
        } else if (!settled) {
          finish(new Error("Edge TTS stream closed before audio data"));
        }
      });
    });

    if (!isValidMp3(buffer)) {
      throw new Error("Edge TTS returned invalid MP3 bytes");
    }

    return buffer;
  } finally {
    if (timer) clearTimeout(timer);
    try {
      tts.close();
    } catch {
      // ignore close errors
    }
  }
}

/**
 * Zero-dependency fallback provider: Google Translate Vietnamese TTS (chunked <= 175 chars).
 */
export async function synthesizeWithGoogle(
  text: string,
  timeoutMs = 8000
): Promise<Buffer> {
  const chunks = chunkTextForGoogleTts(text, 175);
  if (chunks.length === 0) {
    throw new Error("Empty text for TTS");
  }

  const buffers: Buffer[] = [];
  for (const part of chunks) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const url = `https://translate.google.com/translate_tts?ie=UTF-8&q=${encodeURIComponent(
        part
      )}&tl=vi&client=tw-ob`;
      const res = await fetch(url, {
        headers: {
          "User-Agent":
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
          Referer: "https://translate.google.com/",
        },
        signal: controller.signal,
      });

      if (!res.ok) {
        throw new Error(`Google TTS HTTP ${res.status}`);
      }

      const arr = await res.arrayBuffer();
      const buf = Buffer.from(arr);
      if (!isValidMp3(buf)) {
        throw new Error("Google TTS returned non-MP3 payload");
      }
      buffers.push(buf);
    } finally {
      clearTimeout(timer);
    }
  }

  const combined = Buffer.concat(buffers);
  if (!isValidMp3(combined)) {
    throw new Error("Combined Google TTS output is not valid MP3");
  }
  return combined;
}

export function createResilientTts(
  providers: TtsProviders = {
    edge: synthesizeWithEdge,
    google: synthesizeWithGoogle,
  },
  options?: {
    maxEdgeAttempts?: number;
    edgeTimeoutMs?: number;
    googleTimeoutMs?: number;
    breakerThreshold?: number;
    breakerCooldownMs?: number;
  }
) {
  const maxEdgeAttempts = options?.maxEdgeAttempts ?? 2;
  const edgeTimeoutMs = options?.edgeTimeoutMs ?? 4500;
  const googleTimeoutMs = options?.googleTimeoutMs ?? 8000;
  const breakerThreshold = options?.breakerThreshold ?? 2;
  const breakerCooldownMs = options?.breakerCooldownMs ?? 90_000;

  let consecutiveEdgeFailures = 0;
  let breakerOpenUntil = 0;

  return async function synthesize(
    text: string,
    voice: string = DEFAULT_TTS_VOICE
  ): Promise<TtsSynthesisResult> {
    const started = Date.now();
    const cleaned = text.replace(/\s+/g, " ").trim();
    if (!cleaned) {
      return {
        buffer: null,
        provider: null,
        tries: 0,
        ms: Date.now() - started,
        error: "Nội dung đọc rỗng.",
      };
    }

    let tries = 0;
    const errors: string[] = [];
    const now = Date.now();
    const skipEdge =
      voice === "google-vi" ||
      (breakerOpenUntil > now && consecutiveEdgeFailures >= breakerThreshold);

    // 1. Primary: Edge Neural TTS (retries on flaky turn.end drops, guarded by circuit breaker)
    if (!skipEdge) {
      for (let attempt = 1; attempt <= maxEdgeAttempts; attempt++) {
        tries++;
        try {
          const buf = await providers.edge(cleaned, voice, edgeTimeoutMs);
          if (isValidMp3(buf)) {
            consecutiveEdgeFailures = 0;
            breakerOpenUntil = 0;
            return {
              buffer: buf,
              provider: "edge",
              tries,
              ms: Date.now() - started,
            };
          }
          errors.push(`edge#${attempt}: invalid MP3 bytes`);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          errors.push(`edge#${attempt}: ${msg}`);
        }
      }

      consecutiveEdgeFailures++;
      if (consecutiveEdgeFailures >= breakerThreshold) {
        breakerOpenUntil = Date.now() + breakerCooldownMs;
      }
    }

    // 2. Fallback (or direct choice): Google Translate Vietnamese TTS
    tries++;
    try {
      const buf = await providers.google(cleaned, googleTimeoutMs);
      if (isValidMp3(buf)) {
        return {
          buffer: buf,
          provider: "google",
          tries,
          ms: Date.now() - started,
        };
      }
      errors.push("google: invalid MP3 bytes");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      errors.push(`google: ${msg}`);
    }

    return {
      buffer: null,
      provider: null,
      tries,
      ms: Date.now() - started,
      error: errors.join(" | "),
    };
  };
}

export const defaultResilientTts = createResilientTts();
