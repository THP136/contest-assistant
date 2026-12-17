import { NextRequest, NextResponse } from "next/server";
import {
  analyzeWithGemini,
  analyzeWithOpenAICompatible,
  deleteGeminiFile,
  getDefaultDeepSeekModel,
  getDefaultGeminiModel,
  resolveApiKey,
} from "@/lib/gemini";
import type { AnalysisResult, ProviderType } from "@/types/exam";

export const maxDuration = 60;

export async function POST(req: NextRequest) {
  let cleanupApiKey = "";
  let cleanupFileName = "";

  try {
    const body = (await req.json()) as {
      provider?: ProviderType;
      apiKey?: string;
      customBaseUrl?: string;
      model?: string;
      fileUri?: string;
      geminiFileName?: string;
      mimeType?: string;
      frames?: string[];
      extraInstructions?: string;
    };

    const provider: ProviderType = body.provider || "deepseek";
    const apiKey = resolveApiKey(provider, body.apiKey);
    if (!apiKey) {
      return NextResponse.json(
        {
          error:
            "Chưa có API Key cho nhà cung cấp đã chọn. Hãy nhập API Key trong mục Cài đặt hoặc cấu hình biến môi trường trên Vercel.",
        },
        { status: 400 }
      );
    }

    const model =
      body.model?.trim() ||
      (provider === "deepseek"
        ? getDefaultDeepSeekModel()
        : provider === "gemini"
          ? getDefaultGeminiModel()
          : provider === "openrouter"
            ? "google/gemini-2.5-flash"
            : "gpt-4o");

    if (provider === "gemini" && body.geminiFileName) {
      cleanupApiKey = apiKey;
      cleanupFileName = body.geminiFileName;
    }

    const aiStart = Date.now();
    const parsed =
      provider === "gemini"
        ? await analyzeWithGemini({
            apiKey,
            model,
            fileUri: body.fileUri,
            mimeType: body.mimeType,
            frames: body.frames,
            extraInstructions: body.extraInstructions,
          })
        : await analyzeWithOpenAICompatible({
            provider,
            apiKey,
            baseUrl: body.customBaseUrl,
            model,
            frames: body.frames || [],
            extraInstructions: body.extraInstructions,
          });

    const result: AnalysisResult = {
      ...parsed,
      modelUsed: model,
      providerUsed: provider,
      aiMs: Date.now() - aiStart,
    };

    return NextResponse.json(result);
  } catch (error) {
    const msg =
      error instanceof Error
        ? error.message
        : "Đã xảy ra lỗi khi phân tích video đề thi.";
    return NextResponse.json({ error: msg }, { status: 500 });
  } finally {
    if (cleanupApiKey && cleanupFileName) {
      void deleteGeminiFile(cleanupApiKey, cleanupFileName);
    }
  }
}
