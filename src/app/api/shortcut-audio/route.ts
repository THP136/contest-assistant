import { NextRequest, NextResponse } from "next/server";
import {
  analyzeWithGemini,
  getDefaultGeminiModel,
  resolveApiKey,
} from "@/lib/gemini";
import { buildSpokenScript } from "@/lib/law-prompt";
import { DEFAULT_TTS_VOICE, defaultResilientTts } from "@/lib/tts-service";
import type { ReadingMode } from "@/types/exam";

export const maxDuration = 60;

/**
 * One-shot endpoint designed for iOS Shortcuts / Android Tasker automations:
 * Send a short video (< 4MB) as multipart/form-data ("video" field) and receive
 * a ready-to-play MP3 file of all law exam answers directly in the response body!
 */
export async function POST(req: NextRequest) {
  try {
    const contentType = req.headers.get("content-type") || "";
    let apiKeyHeader = req.headers.get("x-api-key") || "";
    let model = getDefaultGeminiModel();
    let voice: string = DEFAULT_TTS_VOICE;
    let readingMode: ReadingMode = "standard";
    let inlineVideoBase64 = "";
    let mimeType = "video/mp4";
    let fileUri = "";

    if (contentType.includes("multipart/form-data")) {
      const form = await req.formData();
      const video = form.get("video");
      if (!(video instanceof File)) {
        return NextResponse.json(
          { error: "Thiếu trường file 'video' trong form-data." },
          { status: 400 }
        );
      }
      if (video.size > 4.2 * 1024 * 1024) {
        return NextResponse.json(
          {
            error:
              "Video vượt quá 4.2MB cho endpoint 1 bước của Vercel. Hãy dùng giao diện web (hỗ trợ tải video tới 2GB qua Gemini Files API).",
          },
          { status: 413 }
        );
      }
      const arr = await video.arrayBuffer();
      inlineVideoBase64 = Buffer.from(arr).toString("base64");
      mimeType = video.type || "video/mp4";
      apiKeyHeader = String(form.get("apiKey") || apiKeyHeader || "");
      model = String(form.get("model") || model);
      voice = String(form.get("voice") || voice);
      const rm = String(form.get("readingMode") || "standard");
      if (rm === "letter-only" || rm === "standard" || rm === "detailed") {
        readingMode = rm;
      }
    } else {
      const body = (await req.json()) as {
        apiKey?: string;
        model?: string;
        voice?: string;
        readingMode?: ReadingMode;
        fileUri?: string;
        mimeType?: string;
      };
      apiKeyHeader = body.apiKey || apiKeyHeader;
      model = body.model || model;
      voice = body.voice || voice;
      readingMode = body.readingMode || "standard";
      fileUri = body.fileUri || "";
      mimeType = body.mimeType || "video/mp4";
    }

    const apiKey = resolveApiKey("gemini", apiKeyHeader);
    if (!apiKey) {
      return NextResponse.json(
        { error: "Chưa cấu hình GEMINI_API_KEY trên server hoặc truyền x-api-key." },
        { status: 400 }
      );
    }

    const parsed = await analyzeWithGemini({
      apiKey,
      model,
      fileUri: fileUri || undefined,
      inlineVideoBase64: inlineVideoBase64 || undefined,
      mimeType,
    });

    const fullScript = parsed.questions
      .map((q) => buildSpokenScript(q, readingMode))
      .join(" ... ");

    const ttsResult = await defaultResilientTts(fullScript, voice);
    if (!ttsResult.buffer) {
      return NextResponse.json(
        { error: ttsResult.error || "Không tạo được file MP3." },
        { status: 502 }
      );
    }

    return new Response(new Uint8Array(ttsResult.buffer), {
      status: 200,
      headers: {
        "Content-Type": "audio/mpeg",
        "Content-Disposition": 'attachment; filename="ket-qua-phap-luat.mp3"',
        "Content-Length": String(ttsResult.buffer.length),
        "X-Questions-Count": String(parsed.questions.length),
        "X-TTS-Provider": ttsResult.provider || "unknown",
      },
    });
  } catch (error) {
    const msg = error instanceof Error ? error.message : "Lỗi xử lý shortcut-audio.";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
