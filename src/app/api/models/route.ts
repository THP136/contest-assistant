import { NextRequest, NextResponse } from "next/server";
import { listDeepSeekModels, listGeminiModels, resolveApiKey } from "@/lib/gemini";
import type { ProviderType } from "@/types/exam";

export const maxDuration = 20;

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as {
      provider?: ProviderType;
      apiKey?: string;
    };
    const provider: ProviderType = body.provider || "deepseek";
    const apiKey = resolveApiKey(provider, body.apiKey);

    if (!apiKey) {
      return NextResponse.json(
        { error: "Vui lòng nhập API Key hoặc cấu hình biến môi trường trên Vercel." },
        { status: 400 }
      );
    }

    if (provider === "deepseek") {
      const models = await listDeepSeekModels(apiKey);
      return NextResponse.json({ models });
    }

    if (provider === "gemini") {
      const models = await listGeminiModels(apiKey);
      return NextResponse.json({ models });
    }

    if (provider === "openrouter") {
      return NextResponse.json({
        models: [
          { id: "google/gemini-2.5-flash", label: "Google Gemini 2.5 Flash (OpenRouter)" },
          { id: "google/gemini-2.5-pro", label: "Google Gemini 2.5 Pro (OpenRouter)" },
          { id: "openai/gpt-4o", label: "OpenAI GPT-4o (OpenRouter)" },
          { id: "qwen/qwen2.5-vl-72b-instruct", label: "Qwen 2.5 VL 72B (OpenRouter)" },
        ],
      });
    }

    return NextResponse.json({
      models: [
        { id: "gpt-4o", label: "OpenAI GPT-4o" },
        { id: "gpt-4o-mini", label: "OpenAI GPT-4o mini" },
        { id: "gpt-4.1", label: "OpenAI GPT-4.1" },
      ],
    });
  } catch (error) {
    const msg = error instanceof Error ? error.message : "Lỗi tải danh sách model.";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
