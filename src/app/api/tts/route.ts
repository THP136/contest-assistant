import { NextRequest, NextResponse } from "next/server";
import { DEFAULT_TTS_VOICE, defaultResilientTts } from "@/lib/tts-service";

export const maxDuration = 30;

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as {
      text?: string;
      voice?: string;
    };

    const text = (body.text || "").trim();
    if (!text) {
      return NextResponse.json(
        { error: "Thiếu nội dung text cần chuyển thành giọng nói." },
        { status: 400 }
      );
    }

    if (text.length > 3000) {
      return NextResponse.json(
        { error: "Đoạn văn quá dài cho một lần gọi TTS (tối đa 3000 ký tự)." },
        { status: 400 }
      );
    }

    const voice = body.voice || DEFAULT_TTS_VOICE;
    const result = await defaultResilientTts(text, voice);

    if (!result.buffer || !result.provider) {
      return NextResponse.json(
        { error: result.error || "Không thể tạo giọng đọc từ các nguồn TTS." },
        { status: 502 }
      );
    }

    return new Response(new Uint8Array(result.buffer), {
      status: 200,
      headers: {
        "Content-Type": "audio/mpeg",
        "Content-Length": String(result.buffer.length),
        "X-TTS-Provider": result.provider,
        "X-TTS-Tries": String(result.tries),
        "X-TTS-Ms": String(result.ms),
        "Cache-Control": "private, max-age=3600",
      },
    });
  } catch (error) {
    const msg = error instanceof Error ? error.message : "Lỗi tổng hợp giọng đọc.";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
