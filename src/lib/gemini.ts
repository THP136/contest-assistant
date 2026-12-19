import type { ModelOption, ProviderType } from "../types/exam.ts";
import {
  GEMINI_RESPONSE_SCHEMA,
  LAW_EXAM_SYSTEM_PROMPT,
  extractJsonFromModelText,
  normalizeExamResponse,
} from "./law-prompt.ts";

const GEMINI_BASE = "https://generativelanguage.googleapis.com";
const DEEPSEEK_BASE = "https://api.deepseek.com";

export function getDefaultDeepSeekModel(): string {
  return process.env.DEFAULT_DEEPSEEK_MODEL?.trim() || "deepseek-flash";
}

export function getDefaultGeminiModel(): string {
  return process.env.DEFAULT_GEMINI_MODEL?.trim() || "gemini-2.5-flash";
}

export function resolveApiKey(
  provider: ProviderType,
  clientKey?: string | null
): string {
  const trimmed = clientKey?.trim();
  if (trimmed) return trimmed;

  if (provider === "deepseek") {
    return process.env.DEEPSEEK_API_KEY?.trim() || "";
  }
  if (provider === "gemini") {
    return process.env.GEMINI_API_KEY?.trim() || "";
  }
  if (provider === "openrouter") {
    return process.env.OPENROUTER_API_KEY?.trim() || "";
  }
  if (provider === "openai") {
    return process.env.OPENAI_API_KEY?.trim() || "";
  }
  return "";
}

export function sanitizeModelName(model: string): string {
  return model.trim().replace(/^models\//, "");
}

export async function initGeminiResumableUpload(params: {
  apiKey: string;
  fileName: string;
  fileSize: number;
  mimeType: string;
}): Promise<{ uploadUrl: string }> {
  const { apiKey, fileName, fileSize, mimeType } = params;

  const res = await fetch(`${GEMINI_BASE}/upload/v1beta/files`, {
    method: "POST",
    headers: {
      "x-goog-api-key": apiKey,
      "X-Goog-Upload-Protocol": "resumable",
      "X-Goog-Upload-Command": "start",
      "X-Goog-Upload-Header-Content-Length": String(fileSize),
      "X-Goog-Upload-Header-Content-Type": mimeType || "video/mp4",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      file: {
        display_name: fileName || "law-exam-video.mp4",
      },
    }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(
      `Không thể khởi tạo phiên tải video lên Gemini (${res.status}): ${errText.slice(0, 300)}`
    );
  }

  const uploadUrl = res.headers.get("x-goog-upload-url");
  if (!uploadUrl) {
    throw new Error("Gemini không trả về x-goog-upload-url.");
  }

  // Safety guard: never return an upload URL containing an explicit key param
  if (uploadUrl.includes(`key=${apiKey}`)) {
    throw new Error(
      "Upload URL chứa tham số key — hãy chuyển sang chế độ Ảnh HD để bảo mật server key."
    );
  }

  return { uploadUrl };
}

export async function getGeminiFileStatus(params: {
  apiKey: string;
  fileName: string; // e.g. "files/abc123"
}): Promise<{
  name: string;
  uri: string;
  state: string;
  mimeType: string;
  errorMessage?: string;
}> {
  const normalizedName = params.fileName.startsWith("files/")
    ? params.fileName
    : `files/${params.fileName}`;

  const res = await fetch(`${GEMINI_BASE}/v1beta/${normalizedName}`, {
    method: "GET",
    headers: {
      "x-goog-api-key": params.apiKey,
    },
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(
      `Lỗi kiểm tra trạng thái video trên Gemini (${res.status}): ${errText.slice(0, 250)}`
    );
  }

  const data = (await res.json()) as {
    name?: string;
    uri?: string;
    state?: string;
    mimeType?: string;
    error?: { message?: string };
  };

  return {
    name: data.name || normalizedName,
    uri: data.uri || "",
    state: data.state || "PROCESSING",
    mimeType: data.mimeType || "video/mp4",
    errorMessage: data.error?.message,
  };
}

export async function deleteGeminiFile(apiKey: string, fileName: string) {
  try {
    const normalizedName = fileName.startsWith("files/")
      ? fileName
      : `files/${fileName}`;
    await fetch(`${GEMINI_BASE}/v1beta/${normalizedName}`, {
      method: "DELETE",
      headers: {
        "x-goog-api-key": apiKey,
      },
    });
  } catch {
    // best-effort cleanup
  }
}

export async function listGeminiModels(apiKey: string): Promise<ModelOption[]> {
  const res = await fetch(`${GEMINI_BASE}/v1beta/models?pageSize=100`, {
    headers: { "x-goog-api-key": apiKey },
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(
      `Không tải được danh sách model Gemini (${res.status}): ${errText.slice(0, 250)}`
    );
  }

  const json = (await res.json()) as {
    models?: Array<{
      name?: string;
      displayName?: string;
      description?: string;
      supportedGenerationMethods?: string[];
    }>;
  };

  const models = (json.models || [])
    .filter((m) => {
      const id = sanitizeModelName(m.name || "");
      const supportsGen = m.supportedGenerationMethods?.includes("generateContent");
      return (
        supportsGen &&
        id.startsWith("gemini-") &&
        !id.includes("embedding") &&
        !id.includes("imagen") &&
        !id.includes("veo") &&
        !id.includes("tts")
      );
    })
    .map((m) => ({
      id: sanitizeModelName(m.name || ""),
      label: m.displayName || sanitizeModelName(m.name || ""),
      description: m.description,
    }));

  // Sort newer versions first
  models.sort((a, b) => b.id.localeCompare(a.id));
  return models;
}

export async function analyzeWithGemini(params: {
  apiKey: string;
  model: string;
  fileUri?: string;
  mimeType?: string;
  inlineVideoBase64?: string;
  frames?: string[]; // array of base64 jpeg (without data URL prefix or with it)
  extraInstructions?: string;
}) {
  const modelId = sanitizeModelName(params.model || getDefaultGeminiModel());

  const parts: Array<Record<string, unknown>> = [];

  if (params.fileUri) {
    parts.push({
      fileData: {
        mimeType: params.mimeType || "video/mp4",
        fileUri: params.fileUri,
      },
    });
  } else if (params.inlineVideoBase64) {
    parts.push({
      inlineData: {
        mimeType: params.mimeType || "video/mp4",
        data: params.inlineVideoBase64.replace(/^data:[^;]+;base64,/, ""),
      },
    });
  } else if (params.frames && params.frames.length > 0) {
    for (const frame of params.frames) {
      parts.push({
        inlineData: {
          mimeType: "image/jpeg",
          data: frame.replace(/^data:[^;]+;base64,/, ""),
        },
      });
    }
  } else {
    throw new Error("Thiếu dữ liệu video hoặc khung hình để phân tích.");
  }

  const userPrompt = params.extraInstructions?.trim()
    ? `Hãy phân tích toàn bộ đề thi trong tài liệu đính kèm (tự động nhận diện đúng môn học) và trả về JSON đúng cấu trúc.\nGhi chú thêm từ người dùng: ${params.extraInstructions.trim()}`
    : "Hãy phân tích toàn bộ đề thi trong video/ảnh đính kèm (tự động nhận diện đúng môn học), tìm đáp án chính xác nhất cho từng câu hỏi và trả về JSON đúng cấu trúc.";

  parts.push({ text: userPrompt });

  const body = {
    systemInstruction: {
      parts: [{ text: LAW_EXAM_SYSTEM_PROMPT }],
    },
    contents: [
      {
        role: "user",
        parts,
      },
    ],
    generationConfig: {
      temperature: 0.1,
      responseMimeType: "application/json",
      responseSchema: GEMINI_RESPONSE_SCHEMA,
    },
  };

  const res = await fetch(
    `${GEMINI_BASE}/v1beta/models/${encodeURIComponent(modelId)}:generateContent`,
    {
      method: "POST",
      headers: {
        "x-goog-api-key": params.apiKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    }
  );

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(
      `Gemini (${modelId}) trả lỗi ${res.status}: ${errText.slice(0, 400)}`
    );
  }

  const data = (await res.json()) as {
    candidates?: Array<{
      content?: { parts?: Array<{ text?: string }> };
      finishReason?: string;
    }>;
  };

  const text = data.candidates?.[0]?.content?.parts
    ?.map((p) => p.text || "")
    .join("")
    .trim();

  if (!text) {
    throw new Error(
      `Gemini không trả về nội dung (finishReason: ${data.candidates?.[0]?.finishReason || "unknown"}).`
    );
  }

  const parsed = extractJsonFromModelText(text);
  return normalizeExamResponse(parsed);
}

export async function listDeepSeekModels(apiKey: string): Promise<ModelOption[]> {
  const res = await fetch(`${DEEPSEEK_BASE}/models`, {
    headers: { Authorization: `Bearer ${apiKey}` },
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(
      `Không tải được danh sách model DeepSeek (${res.status}): ${errText.slice(0, 250)}`
    );
  }

  const json = (await res.json()) as {
    data?: Array<{ id?: string }>;
  };

  const rawIds = (json.data || [])
    .map((m) => m.id?.trim() || "")
    .filter(Boolean);

  // Ensure deepseek-flash is featured first for vision tasks
  const unique = Array.from(new Set(["deepseek-flash", ...rawIds]));
  return unique.map((id) => ({
    id,
    label:
      id === "deepseek-flash"
        ? "DeepSeek Flash (Vision · Khuyên dùng cho video/ảnh)"
        : id,
  }));
}

export function buildOpenAICompatibleRequestBody(params: {
  provider: ProviderType;
  model: string;
  content: Array<Record<string, unknown>>;
  disableThinking?: boolean;
}): Record<string, unknown> {
  const isDeepSeek = params.provider === "deepseek";
  const isReasonerOnly = params.model.toLowerCase().includes("reasoner");

  const body: Record<string, unknown> = {
    model: params.model,
    max_tokens: isDeepSeek ? (params.disableThinking ? 16384 : 32768) : 8192,
    messages: [
      { role: "system", content: LAW_EXAM_SYSTEM_PROMPT },
      { role: "user", content: params.content },
    ],
  };

  if (isDeepSeek) {
    // DeepSeek deepseek-flash enables thinking mode by default, which can burn
    // max_tokens in reasoning_content and leave content empty. Disabling thinking
    // gives fast 3-8s vision answers well within Vercel's 60s timeout.
    if (params.disableThinking && !isReasonerOnly) {
      body.thinking = { type: "disabled" };
      body.temperature = 0.1;
    }
    // Avoid DeepSeek's response_format={"type":"json_object"} quirk where
    // non-matching output is replaced with spaces (empty content).
  } else {
    body.response_format = { type: "json_object" };
    if (!isReasonerOnly) {
      body.temperature = 0.1;
    }
  }

  return body;
}

export async function analyzeWithOpenAICompatible(params: {
  provider: ProviderType;
  apiKey: string;
  baseUrl?: string;
  model: string;
  frames: string[];
  extraInstructions?: string;
}) {
  if (!params.frames || params.frames.length === 0) {
    throw new Error(
      "Chế độ đọc ảnh cần các khung hình HD trích từ video."
    );
  }

  const defaultBase =
    params.provider === "deepseek"
      ? DEEPSEEK_BASE
      : params.provider === "openrouter"
        ? "https://openrouter.ai/api/v1"
        : "https://api.openai.com/v1";
  const baseUrl = (params.baseUrl?.trim() || defaultBase).replace(/\/+$/, "");
  const model =
    params.model?.trim() ||
    (params.provider === "deepseek"
      ? getDefaultDeepSeekModel()
      : params.provider === "openrouter"
        ? "google/gemini-2.5-flash"
        : "gpt-4o");

  const content: Array<Record<string, unknown>> = [
    {
      type: "text",
      text: params.extraInstructions?.trim()
        ? `Hãy phân tích toàn bộ đề thi trong các khung hình theo thứ tự thời gian sau (tự động nhận diện đúng môn học) và trả về DUY NHẤT một đối tượng JSON hợp lệ (không thêm lời giải thích ngoài JSON).\nGhi chú thêm: ${params.extraInstructions.trim()}`
        : "Hãy phân tích toàn bộ đề thi trong các khung hình theo thứ tự thời gian sau (tự động nhận diện đúng môn học), loại bỏ câu trùng lặp, giải đáp án chính xác và trả về DUY NHẤT một đối tượng JSON hợp lệ.",
    },
    ...params.frames.map((frame) => ({
      type: "image_url",
      image_url:
        params.provider === "deepseek"
          ? {
              url: frame.startsWith("data:")
                ? frame
                : `data:image/jpeg;base64,${frame}`,
            }
          : {
              url: frame.startsWith("data:")
                ? frame
                : `data:image/jpeg;base64,${frame}`,
              detail: "high",
            },
    })),
  ];

  const headers: Record<string, string> = {
    Authorization: `Bearer ${params.apiKey}`,
    "Content-Type": "application/json",
  };
  if (params.provider === "openrouter") {
    headers["HTTP-Referer"] = "https://contest-assistant.vercel.app";
    headers["X-Title"] = "Contest Assistant";
  }

  const callChat = async (disableThinking: boolean) => {
    const requestBody = buildOpenAICompatibleRequestBody({
      provider: params.provider,
      model,
      content,
      disableThinking,
    });
    return fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers,
      body: JSON.stringify(requestBody),
    });
  };

  let res = await callChat(params.provider === "deepseek");

  // If a DeepSeek alias/proxy rejects the `thinking` parameter, retry cleanly without it
  if (!res.ok && params.provider === "deepseek" && res.status === 400) {
    const firstErr = await res.text().catch(() => "");
    if (/thinking/i.test(firstErr)) {
      res = await callChat(false);
    } else if (/image|vision|multimodal/i.test(firstErr)) {
      throw new Error(
        `Model DeepSeek "${model}" không hỗ trợ đọc ảnh. Hãy chọn model "deepseek-flash" trong mục Cài đặt. (Chi tiết: ${firstErr.slice(0, 220)})`
      );
    } else {
      throw new Error(`Model ${model} trả lỗi 400: ${firstErr.slice(0, 400)}`);
    }
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    if (
      params.provider === "deepseek" &&
      res.status === 400 &&
      /image|vision|multimodal/i.test(errText)
    ) {
      throw new Error(
        `Model DeepSeek "${model}" không hỗ trợ đọc ảnh. Hãy chọn model "deepseek-flash" trong mục Cài đặt. (Chi tiết: ${errText.slice(0, 220)})`
      );
    }
    throw new Error(
      `Model ${model} trả lỗi ${res.status}: ${errText.slice(0, 400)}`
    );
  }

  const data = (await res.json()) as {
    choices?: Array<{
      finish_reason?: string;
      message?: {
        content?: string | Array<{ type?: string; text?: string }> | null;
        reasoning_content?: string | null;
      };
    }>;
    usage?: {
      prompt_tokens?: number;
      completion_tokens?: number;
    };
  };

  const choice = data.choices?.[0];
  const rawContent = choice?.message?.content;
  let text = "";
  if (typeof rawContent === "string") {
    text = rawContent.trim();
  } else if (Array.isArray(rawContent)) {
    text = rawContent
      .map((part) => (typeof part?.text === "string" ? part.text : ""))
      .join("")
      .trim();
  }

  // Fallback rescue: if content is empty but reasoning_content actually holds a JSON block
  const reasoning = choice?.message?.reasoning_content?.trim() || "";
  if (!text && reasoning) {
    try {
      const rescued = extractJsonFromModelText(reasoning);
      return normalizeExamResponse(rescued);
    } catch {
      // fall through to detailed diagnostic error
    }
  }

  if (!text) {
    const diag = `finish_reason=${choice?.finish_reason || "none"}, frames=${params.frames.length}, completion_tokens=${data.usage?.completion_tokens ?? "?"}, reasoning_chars=${reasoning.length}`;
    console.error("[analyzeWithOpenAICompatible] Empty content:", diag);
    throw new Error(
      `Model (${model}) trả về nội dung rỗng (${diag}). Hãy thử cắt video ngắn hơn hoặc chuyển sang model deepseek-flash.`
    );
  }

  const parsed = extractJsonFromModelText(text);
  return normalizeExamResponse(parsed);
}
