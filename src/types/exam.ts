export type ProviderType = "deepseek" | "gemini" | "openrouter" | "openai" | "custom";

export type UploadMode = "native-video" | "hd-keyframes";

export type ReadingMode = "letter-only" | "standard" | "detailed";

export type LoopMode = "all" | "single";

export type TTSVoiceId =
  | "vi-VN-HoaiMyNeural"
  | "vi-VN-NamMinhNeural"
  | "en-US-AvaMultilingualNeural"
  | "google-vi";

export interface QuestionOption {
  label: string; // e.g., "A", "B", "C", "D"
  text: string;
}

export interface ExamQuestion {
  id: string;
  number: number;
  question: string;
  options: QuestionOption[];
  answerLetter: string; // e.g. "A", "B", "C", "D", or "" for non-MCQ
  answerText: string;
  legalBasis: string;
  explanation: string;
  confidence: "high" | "medium" | "low";
  spokenLetterOnly: string;
  spokenShort: string;
  spokenDetailed: string;
  enabled: boolean;
}

export interface AnalysisResult {
  examTitle: string;
  summary: string;
  questions: ExamQuestion[];
  modelUsed: string;
  providerUsed: ProviderType;
  aiMs?: number;
}

export interface AppSettings {
  provider: ProviderType;
  apiKey: string;
  customBaseUrl: string;
  model: string;
  uploadMode: UploadMode;
  voice: TTSVoiceId;
  readingMode: ReadingMode;
  playbackRate: number;
  pauseGapMs: number;
  exportRepeatCount: number;
  autoDownloadAudio: boolean;
  autoPlayAfterAnalyze: boolean;
}

export interface ServerConfigStatus {
  hasDeepSeekKey: boolean;
  hasGeminiKey: boolean;
  hasOpenAIKey: boolean;
  hasOpenRouterKey: boolean;
  defaultDeepSeekModel: string;
  defaultGeminiModel: string;
}

export interface ModelOption {
  id: string;
  label: string;
  description?: string;
}
