import { NextRequest, NextResponse } from "next/server";
import { getDefaultDeepSeekModel, getDefaultGeminiModel } from "@/lib/gemini";

export async function GET(req: NextRequest) {
  // Touch request headers so Next.js 16 treats this handler as dynamic at runtime
  void req.headers.get("host");

  return NextResponse.json(
    {
      hasDeepSeekKey: Boolean(process.env.DEEPSEEK_API_KEY?.trim()),
      hasGeminiKey: Boolean(process.env.GEMINI_API_KEY?.trim()),
      hasOpenAIKey: Boolean(process.env.OPENAI_API_KEY?.trim()),
      hasOpenRouterKey: Boolean(process.env.OPENROUTER_API_KEY?.trim()),
      defaultDeepSeekModel: getDefaultDeepSeekModel(),
      defaultGeminiModel: getDefaultGeminiModel(),
    },
    {
      headers: {
        "Cache-Control": "no-store",
      },
    }
  );
}
