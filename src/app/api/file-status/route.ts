import { NextRequest, NextResponse } from "next/server";
import { getGeminiFileStatus, resolveApiKey } from "@/lib/gemini";

export const maxDuration = 20;

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as {
      fileName?: string;
      apiKey?: string;
    };

    const apiKey = resolveApiKey("gemini", body.apiKey);
    if (!apiKey) {
      return NextResponse.json(
        { error: "Thiếu Gemini API Key." },
        { status: 400 }
      );
    }

    if (!body.fileName) {
      return NextResponse.json(
        { error: "Thiếu mã fileName từ Gemini." },
        { status: 400 }
      );
    }

    const status = await getGeminiFileStatus({
      apiKey,
      fileName: body.fileName,
    });

    return NextResponse.json(status);
  } catch (error) {
    const msg =
      error instanceof Error ? error.message : "Lỗi kiểm tra trạng thái video.";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
