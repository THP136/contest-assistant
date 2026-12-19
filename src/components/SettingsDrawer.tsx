"use client";

import { useState } from "react";
import {
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  RefreshCw,
  Server,
  Sliders,
  X,
} from "lucide-react";
import type {
  AppSettings,
  ModelOption,
  ProviderType,
  ServerConfigStatus,
  TTSVoiceId,
  UploadMode,
} from "@/types/exam";

interface SettingsDrawerProps {
  open: boolean;
  onClose: () => void;
  settings: AppSettings;
  onChange: (patch: Partial<AppSettings>) => void;
  serverConfig: ServerConfigStatus;
}

const DEFAULT_MODELS: Record<ProviderType, ModelOption[]> = {
  deepseek: [
    { id: "deepseek-flash", label: "DeepSeek Flash (Vision · Khuyên dùng)" },
    { id: "deepseek-v4-flash", label: "DeepSeek V4 Flash (Alias Vision)" },
  ],
  gemini: [
    { id: "gemini-2.5-flash", label: "Gemini 2.5 Flash (Nhanh · Ảnh/Video)" },
    { id: "gemini-2.5-pro", label: "Gemini 2.5 Pro (Suy luận chuyên sâu)" },
    { id: "gemini-3-flash-preview", label: "Gemini 3 Flash Preview" },
  ],
  openrouter: [
    { id: "google/gemini-2.5-flash", label: "Google Gemini 2.5 Flash" },
    { id: "google/gemini-2.5-pro", label: "Google Gemini 2.5 Pro" },
    { id: "openai/gpt-4o", label: "OpenAI GPT-4o" },
    { id: "qwen/qwen2.5-vl-72b-instruct", label: "Qwen 2.5 VL 72B" },
  ],
  openai: [
    { id: "gpt-4o", label: "GPT-4o (Vision)" },
    { id: "gpt-4o-mini", label: "GPT-4o mini (Tiết kiệm)" },
    { id: "gpt-4.1", label: "GPT-4.1" },
  ],
  custom: [{ id: "deepseek-flash", label: "Nhập tên model tuỳ chỉnh bên dưới" }],
};

export function SettingsDrawer({
  open,
  onClose,
  settings,
  onChange,
  serverConfig,
}: SettingsDrawerProps) {
  const [showKey, setShowKey] = useState(false);
  const [models, setModels] = useState<ModelOption[]>(
    DEFAULT_MODELS[settings.provider]
  );
  const [loadingModels, setLoadingModels] = useState(false);
  const [modelError, setModelError] = useState("");

  if (!open) return null;

  const hasServerKeyForProvider =
    (settings.provider === "deepseek" && serverConfig.hasDeepSeekKey) ||
    (settings.provider === "gemini" && serverConfig.hasGeminiKey) ||
    (settings.provider === "openrouter" && serverConfig.hasOpenRouterKey) ||
    (settings.provider === "openai" && serverConfig.hasOpenAIKey);

  const handleProviderChange = (provider: ProviderType) => {
    const presetList = DEFAULT_MODELS[provider];
    setModels(presetList);
    setModelError("");
    onChange({
      provider,
      model:
        provider === "deepseek"
          ? serverConfig.defaultDeepSeekModel || "deepseek-flash"
          : provider === "gemini"
            ? serverConfig.defaultGeminiModel || "gemini-2.5-flash"
            : presetList[0]?.id || "",
      uploadMode: "hd-keyframes",
    });
  };

  const handleFetchModels = async () => {
    setLoadingModels(true);
    setModelError("");
    try {
      const res = await fetch("/api/models", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: settings.provider,
          apiKey: settings.apiKey,
        }),
      });
      const data = (await res.json()) as {
        models?: ModelOption[];
        error?: string;
      };
      if (!res.ok || !data.models) {
        throw new Error(data.error || "Không tải được danh sách model.");
      }
      if (data.models.length > 0) {
        setModels(data.models);
      }
    } catch (err) {
      setModelError(err instanceof Error ? err.message : "Lỗi kết nối.");
    } finally {
      setLoadingModels(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 backdrop-blur-sm p-0 sm:p-4">
      <div className="w-full max-w-xl max-h-[90vh] overflow-y-auto rounded-t-3xl sm:rounded-3xl border border-slate-800 bg-[#0F1624] shadow-2xl">
        {/* Header */}
        <div className="sticky top-0 z-10 flex items-center justify-between border-b border-slate-800/80 bg-[#0F1624]/95 backdrop-blur px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-amber-500/15 text-amber-400">
              <Sliders className="h-4.5 w-4.5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-white">
                Cài đặt API Key & Model xử lý Video
              </h2>
              <p className="text-xs text-slate-400">
                Key lưu cục bộ trên máy bạn hoặc dùng biến môi trường Vercel
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl p-2 text-slate-400 hover:bg-slate-800 hover:text-white transition"
            aria-label="Đóng cài đặt"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="space-y-5 p-5">
          {/* Provider */}
          <div>
            <label className="mb-2 block text-xs font-semibold uppercase tracking-wider text-slate-400">
              Nhà cung cấp AI
            </label>
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
              {(
                [
                  { id: "deepseek", name: "DeepSeek" },
                  { id: "gemini", name: "Gemini" },
                  { id: "openrouter", name: "OpenRouter" },
                  { id: "openai", name: "OpenAI" },
                  { id: "custom", name: "Custom URL" },
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleProviderChange(item.id)}
                  className={`rounded-xl border px-3 py-2.5 text-xs font-semibold transition ${
                    settings.provider === item.id
                      ? "border-amber-500/70 bg-amber-500/15 text-amber-300"
                      : "border-slate-800 bg-slate-900/60 text-slate-300 hover:border-slate-700"
                  }`}
                >
                  {item.name}
                </button>
              ))}
            </div>
          </div>

          {/* API Key */}
          <div>
            <div className="mb-2 flex items-center justify-between gap-2">
              <label className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-400">
                <KeyRound className="h-3.5 w-3.5 text-amber-400" />
                API Key ({settings.provider.toUpperCase()})
              </label>
              {hasServerKeyForProvider && (
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-medium text-emerald-300 border border-emerald-500/30">
                  <Server className="h-3 w-3" />
                  Đã có key trên Vercel
                </span>
              )}
            </div>
            <div className="relative">
              <input
                type={showKey ? "text" : "password"}
                value={settings.apiKey}
                onChange={(e) => onChange({ apiKey: e.target.value })}
                placeholder={
                  hasServerKeyForProvider
                    ? "Để trống sẽ tự dùng API Key trên server Vercel..."
                    : settings.provider === "deepseek"
                      ? "sk-... (DeepSeek API Key tại platform.deepseek.com)"
                      : settings.provider === "gemini"
                        ? "AIzaSy... (Lấy tại aistudio.google.com)"
                        : "sk-... (Dán API Key vào đây)"
                }
                className="w-full rounded-xl border border-slate-700/80 bg-slate-950/90 px-3.5 py-3 pr-11 text-sm text-white placeholder:text-slate-500 focus:border-amber-500 focus:outline-none font-mono"
              />
              <button
                type="button"
                onClick={() => setShowKey((s) => !s)}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-lg p-1.5 text-slate-400 hover:text-white"
                aria-label={showKey ? "Ẩn key" : "Hiện key"}
              >
                {showKey ? (
                  <EyeOff className="h-4 w-4" />
                ) : (
                  <Eye className="h-4 w-4" />
                )}
              </button>
            </div>
            <p className="mt-1.5 text-[11px] text-slate-400">
              {settings.provider === "deepseek" ? (
                <>
                  Dùng model <strong className="text-amber-300 font-mono">deepseek-flash</strong>{" "}
                  (hỗ trợ đọc ảnh Vision trực tiếp từ khung hình video đề thi, không dùng <span className="font-mono">deepseek-chat</span> chỉ đọc chữ).
                </>
              ) : (
                <>
                  Chỉ cần <strong className="text-slate-200">API Key của bất kỳ model nào đọc được ảnh (Vision)</strong>{" "}
                  như DeepSeek Flash, Gemini, GPT-4o, Claude, Qwen-VL... vì app tự tách video thành các khung hình nét HD.
                </>
              )}
            </p>
          </div>

          {/* Custom Base URL */}
          {settings.provider === "custom" && (
            <div>
              <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wider text-slate-400">
                OpenAI-Compatible Base URL
              </label>
              <input
                type="url"
                value={settings.customBaseUrl}
                onChange={(e) => onChange({ customBaseUrl: e.target.value })}
                placeholder="https://api.example.com/v1"
                className="w-full rounded-xl border border-slate-700/80 bg-slate-950/90 px-3.5 py-2.5 text-sm text-white placeholder:text-slate-500 focus:border-amber-500 focus:outline-none font-mono"
              />
            </div>
          )}

          {/* Model selection */}
          <div>
            <div className="mb-2 flex items-center justify-between gap-2">
              <label className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                Model xử lý video
              </label>
              <button
                type="button"
                onClick={handleFetchModels}
                disabled={loadingModels}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-amber-300 hover:bg-slate-800 disabled:opacity-50 transition"
              >
                <RefreshCw
                  className={`h-3 w-3 ${loadingModels ? "animate-spin" : ""}`}
                />
                Tải list model từ Key
              </button>
            </div>
            <div className="grid gap-2">
              <select
                value={
                  models.some((m) => m.id === settings.model)
                    ? settings.model
                    : "__custom__"
                }
                onChange={(e) => {
                  if (e.target.value !== "__custom__") {
                    onChange({ model: e.target.value });
                  }
                }}
                className="w-full rounded-xl border border-slate-700/80 bg-slate-950/90 px-3.5 py-2.5 text-sm text-white focus:border-amber-500 focus:outline-none"
              >
                {models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label} ({m.id})
                  </option>
                ))}
                <option value="__custom__">— Nhập mã model tuỳ ý bên dưới —</option>
              </select>
              <input
                type="text"
                value={settings.model}
                onChange={(e) => onChange({ model: e.target.value })}
                placeholder="VD: gemini-2.5-flash, gemini-2.5-pro..."
                className="w-full rounded-xl border border-slate-800 bg-slate-950/70 px-3.5 py-2 text-xs text-slate-200 placeholder:text-slate-500 focus:border-amber-500 focus:outline-none font-mono"
              />
              {modelError && (
                <p className="text-xs text-rose-400">{modelError}</p>
              )}
            </div>
          </div>

          {/* Upload Mode */}
          <div>
            <label className="mb-2 block text-xs font-semibold uppercase tracking-wider text-slate-400">
              Cách gửi video cho AI
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {(
                [
                  {
                    id: "native-video",
                    title: "Video gốc trực tiếp (Gemini)",
                    desc: "Tải thẳng lên Google Files API (tới 2GB), nghe được cả tiếng nói trong video.",
                    disabled: settings.provider !== "gemini",
                  },
                  {
                    id: "hd-keyframes",
                    title: "Trích ảnh nét HD (Đa model)",
                    desc: "Tự lọc khung hình rõ chữ, tránh lặp trang. Dùng cho chữ nhỏ hoặc OpenAI/OpenRouter.",
                    disabled: false,
                  },
                ] as Array<{
                  id: UploadMode;
                  title: string;
                  desc: string;
                  disabled: boolean;
                }>
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  disabled={opt.disabled}
                  onClick={() => onChange({ uploadMode: opt.id })}
                  className={`rounded-xl border p-3 text-left transition disabled:opacity-40 ${
                    settings.uploadMode === opt.id
                      ? "border-emerald-500/70 bg-emerald-500/10"
                      : "border-slate-800 bg-slate-900/50 hover:border-slate-700"
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-white">
                      {opt.title}
                    </span>
                    {settings.uploadMode === opt.id && (
                      <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                    )}
                  </div>
                  <p className="mt-1 text-[11px] leading-relaxed text-slate-400">
                    {opt.desc}
                  </p>
                </button>
              ))}
            </div>
          </div>

          {/* TTS Voice */}
          <div>
            <label className="mb-2 block text-xs font-semibold uppercase tracking-wider text-slate-400">
              Giọng đọc tiếng Việt (Tự động dự phòng Google TTS)
            </label>
            <div className="grid grid-cols-2 gap-2">
              {(
                [
                  { id: "vi-VN-HoaiMyNeural", label: "Hoài Mỹ (Nữ Neural)" },
                  { id: "vi-VN-NamMinhNeural", label: "Nam Minh (Nam Neural)" },
                  { id: "en-US-AvaMultilingualNeural", label: "Ava (Đa ngôn ngữ)" },
                  { id: "google-vi", label: "Google VN (Siêu nhanh)" },
                ] as Array<{ id: TTSVoiceId; label: string }>
              ).map((v) => (
                <button
                  key={v.id}
                  type="button"
                  onClick={() => onChange({ voice: v.id })}
                  className={`rounded-xl border px-3 py-2.5 text-xs font-semibold transition ${
                    settings.voice === v.id
                      ? "border-amber-500/70 bg-amber-500/15 text-amber-200"
                      : "border-slate-800 bg-slate-900/60 text-slate-300 hover:border-slate-700"
                  }`}
                >
                  {v.label}
                </button>
              ))}
            </div>
          </div>

          {/* Automation Toggles */}
          <div className="space-y-2.5 rounded-2xl border border-slate-800 bg-slate-900/40 p-3.5">
            <label className="flex items-center justify-between gap-3 cursor-pointer">
              <div>
                <div className="text-xs font-semibold text-white">
                  Tự động đọc lặp liên tục ngay khi phân tích xong
                </div>
                <div className="text-[11px] text-slate-400">
                  Mở khóa âm thanh di động ngay khi bạn bấm Phân tích
                </div>
              </div>
              <input
                type="checkbox"
                checked={settings.autoPlayAfterAnalyze}
                onChange={(e) =>
                  onChange({ autoPlayAfterAnalyze: e.target.checked })
                }
                className="h-5 w-5 accent-emerald-500 rounded"
              />
            </label>

            <div className="border-t border-slate-800/80" />

            <label className="flex items-center justify-between gap-3 cursor-pointer">
              <div>
                <div className="text-xs font-semibold text-white">
                  Tự động xuất file MP3 về máy ngay khi tạo xong giọng đọc
                </div>
                <div className="text-[11px] text-slate-400">
                  Tải ngay file MP3 tổng hợp về máy tính / điện thoại
                </div>
              </div>
              <input
                type="checkbox"
                checked={settings.autoDownloadAudio}
                onChange={(e) =>
                  onChange({ autoDownloadAudio: e.target.checked })
                }
                className="h-5 w-5 accent-amber-500 rounded"
              />
            </label>
          </div>
        </div>

        <div className="sticky bottom-0 border-t border-slate-800 bg-[#0F1624]/95 px-5 py-3.5">
          <button
            type="button"
            onClick={onClose}
            className="w-full rounded-xl bg-amber-500 px-4 py-3 text-sm font-bold text-slate-950 hover:bg-amber-400 active:scale-[0.99] transition"
          >
            Lưu & Đóng cài đặt
          </button>
        </div>
      </div>
    </div>
  );
}
