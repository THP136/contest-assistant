import { NextRequest, NextResponse } from "next/server";
import { initGeminiResumableUpload, resolveApiKey } from "@/lib/gemini";

export const maxDuration = 20;

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as {
      fileName?: string;
      fileSize?: number;
      mimeType?: string;
      apiKey?: string;
    };

    const apiKey = resolveApiKey("gemini", body.apiKey);
    if (!apiKey) {
      return NextResponse.json(
        {
          error:
            "Chưa có Gemini API Key. Hãy nhập API Key trong mục Cài đặt hoặc cấu hình GEMINI_API_KEY trên Vercel.",
        },
        { status: 400 }
      );
    }

    const fileSize = Number(body.fileSize || 0);
    if (!Number.isFinite(fileSize) || fileSize <= 0) {
      return NextResponse.json(
        { error: "Kích thước file video không hợp lệ." },
        { status: 400 }
      );
    }

    // Gemini Files API supports up to 2GB
    if (fileSize > 2 * 1024 * 1024 * 1024) {
      return NextResponse.json(
        { error: "Video vượt quá giới hạn 2GB của Gemini Files API." },
        { status: 400 }
      );
    }

    const { uploadUrl } = await initGeminiResumableUpload({
      apiKey,
      fileName: body.fileName || "exam-video.mp4",
      fileSize,
      mimeType: body.mimeType || "video/mp4",
    });

    return NextResponse.json({ uploadUrl });
  } catch (error) {
    const msg =
      error instanceof Error ? error.message : "Lỗi khởi tạo tải video.";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
