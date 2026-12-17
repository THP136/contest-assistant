"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Download,
  Edit3,
  FileAudio,
  Film,
  KeyRound,
  Loader2,
  Pause,
  PictureInPicture2,
  Play,
  Repeat,
  Repeat1,
  Scale,
  Settings,
  Share2,
  SkipBack,
  SkipForward,
  Sparkles,
  UploadCloud,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import type {
  AnalysisResult,
  AppSettings,
  ExamQuestion,
  LoopMode,
  ReadingMode,
  ServerConfigStatus,
} from "@/types/exam";
import { DEMO_LAW_EXAM, buildSpokenScript } from "@/lib/law-prompt";
import { extractKeyframesFromVideo } from "@/lib/client/keyframes";
import {
  type DecodedClip,
  buildCombinedAudioBlob,
  canShareFile,
  createSilentWavDataUri,
  decodeMp3ToMonoClip,
  shareFileToPhone,
  triggerBrowserDownload,
} from "@/lib/client/audio-export";
import { renderResultVideoBlob } from "@/lib/client/video-renderer";
import { SettingsDrawer } from "./SettingsDrawer";

const STORAGE_KEY = "lawvoice_settings_v3";
const PREV_STORAGE_KEY = "lawvoice_settings_v2";

const DEFAULT_SETTINGS: AppSettings = {
  provider: "deepseek",
  apiKey: "",
  customBaseUrl: "",
  model: "deepseek-flash",
  uploadMode: "hd-keyframes",
  voice: "google-vi",
  readingMode: "standard",
  playbackRate: 1.5,
  pauseGapMs: 1000,
  exportRepeatCount: 1,
  autoDownloadAudio: true,
  autoPlayAfterAnalyze: true,
};

interface QuestionAudioAsset {
  blob: Blob;
  url: string;
  provider: string;
  clip: DecodedClip | null;
}

type PipelineStage =
  | "idle"
  | "uploading"
  | "indexing"
  | "analyzing"
  | "synthesizing"
  | "ready"
  | "error";

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDuration(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, "0")}`;
}

function slugifyFileName(title: string): string {
  const clean = title
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return clean || "ket-qua-de-thi-phap-luat";
}

function uploadFileToGeminiWithProgress(
  uploadUrl: string,
  file: File,
  onProgress: (pct: number) => void
): Promise<{ name: string; uri: string; state: string; mimeType: string }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", uploadUrl, true);
    xhr.setRequestHeader("X-Goog-Upload-Offset", "0");
    xhr.setRequestHeader("X-Goog-Upload-Command", "upload, finalize");

    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable && ev.total > 0) {
        onProgress(Math.round((ev.loaded / ev.total) * 100));
      }
    };

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          const parsed = JSON.parse(xhr.responseText) as {
            file?: {
              name?: string;
              uri?: string;
              state?: string;
              mimeType?: string;
            };
          };
          if (!parsed.file?.uri || !parsed.file?.name) {
            reject(new Error("Gemini upload không trả về URI file."));
            return;
          }
          resolve({
            name: parsed.file.name,
            uri: parsed.file.uri,
            state: parsed.file.state || "PROCESSING",
            mimeType: parsed.file.mimeType || file.type || "video/mp4",
          });
        } catch {
          reject(new Error("Phản hồi upload từ Gemini không hợp lệ."));
        }
      } else {
        reject(
          new Error(
            `Upload video lên Google thất bại (HTTP ${xhr.status}): ${xhr.responseText.slice(0, 200)}`
          )
        );
      }
    };

    xhr.onerror = () =>
      reject(new Error("Lỗi mạng khi tải video trực tiếp lên Google."));
    xhr.send(file);
  });
}

export function ContestAssistantApp() {
  // Settings & server config
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [serverConfig, setServerConfig] = useState<ServerConfigStatus>({
    hasDeepSeekKey: false,
    hasGeminiKey: false,
    hasOpenAIKey: false,
    hasOpenRouterKey: false,
    defaultDeepSeekModel: "deepseek-flash",
    defaultGeminiModel: "gemini-2.5-flash",
  });
  const [settingsOpen, setSettingsOpen] = useState(false);

  // Input video state
  const [videoFile, setVideoFile] = useState<File | null>(null);
  const [videoPreviewUrl, setVideoPreviewUrl] = useState<string>("");
  const [extraNote, setExtraNote] = useState("");
  const [isDragging, setIsDragging] = useState(false);

  // Pipeline state
  const [stage, setStage] = useState<PipelineStage>("idle");
  const [stageMessage, setStageMessage] = useState("");
  const [uploadPct, setUploadPct] = useState(0);
  const [timingSummary, setTimingSummary] = useState("");
  const [errorMsg, setErrorMsg] = useState("");
  const [infoNotice, setInfoNotice] = useState("");

  // Exam results
  const [result, setResult] = useState<AnalysisResult | null>(null);
  const [questions, setQuestions] = useState<ExamQuestion[]>([]);
  const [editingQuestionId, setEditingQuestionId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState("");

  // TTS & Audio Playback state
  const [ttsReadyCount, setTtsReadyCount] = useState(0);
  const [ttsTotalCount, setTtsTotalCount] = useState(0);
  const [ttsProvidersUsed, setTtsProvidersUsed] = useState<string[]>([]);
  const [isSynthesizing, setIsSynthesizing] = useState(false);

  const [isPlaying, setIsPlaying] = useState(false);
  const [loopEnabled, setLoopEnabled] = useState(true);
  const [loopMode, setLoopMode] = useState<LoopMode>("all");
  const [activeQuestionId, setActiveQuestionId] = useState<string | null>(null);
  const [loopCounter, setLoopCounter] = useState(1);
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);
  const [waitingAudioForId, setWaitingAudioForId] = useState<string | null>(null);

  // Combined MP3 export state
  const [exportedAudio, setExportedAudio] = useState<{
    blob: Blob;
    extension: "mp3" | "wav";
    durationSec: number;
    repeatCount: number;
  } | null>(null);
  const [buildingAudio, setBuildingAudio] = useState(false);

  // Result Video export & inline autoplay state
  const [renderingVideo, setRenderingVideo] = useState(false);
  const [videoRenderPct, setVideoRenderPct] = useState(0);
  const [renderedVideo, setRenderedVideo] = useState<{
    blob: Blob;
    url: string;
    extension: "mp4" | "webm";
    durationSec: number;
  } | null>(null);

  // Refs for stable playback without stale closures
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const resultVideoRef = useRef<HTMLVideoElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const audioAssetsRef = useRef<Map<string, QuestionAudioAsset>>(new Map());
  const ttsRunIdRef = useRef(0);
  const isUnlockingRef = useRef(false);
  const gapTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const wakeLockRef = useRef<{ release: () => Promise<void> } | null>(null);
  const silentWavRef = useRef<string>("");

  // Mutable playback mirrors
  const questionsRef = useRef<ExamQuestion[]>([]);
  const isPlayingRef = useRef(false);
  const loopEnabledRef = useRef(true);
  const loopModeRef = useRef<LoopMode>("all");
  const activeQuestionIdRef = useRef<string | null>(null);
  const settingsRef = useRef<AppSettings>(DEFAULT_SETTINGS);
  const resultRef = useRef<AnalysisResult | null>(null);

  useEffect(() => {
    questionsRef.current = questions;
  }, [questions]);
  useEffect(() => {
    isPlayingRef.current = isPlaying;
  }, [isPlaying]);
  useEffect(() => {
    loopEnabledRef.current = loopEnabled;
  }, [loopEnabled]);
  useEffect(() => {
    loopModeRef.current = loopMode;
  }, [loopMode]);
  useEffect(() => {
    activeQuestionIdRef.current = activeQuestionId;
  }, [activeQuestionId]);
  useEffect(() => {
    settingsRef.current = settings;
    if (audioRef.current) {
      audioRef.current.defaultPlaybackRate = settings.playbackRate;
      audioRef.current.playbackRate = settings.playbackRate;
    }
  }, [settings]);
  useEffect(() => {
    resultRef.current = result;
  }, [result]);

  // Hydrate saved settings + check server config on mount
  useEffect(() => {
    silentWavRef.current = createSilentWavDataUri();

    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch("/api/config");
        const cfg = (await res.json()) as ServerConfigStatus;
        if (!cancelled) {
          setServerConfig(cfg);
          const saved = localStorage.getItem(STORAGE_KEY);
          const legacy = !saved ? localStorage.getItem(PREV_STORAGE_KEY) : null;
          if (saved) {
            const parsed = JSON.parse(saved) as Partial<AppSettings>;
            setSettings((prev) => ({
              ...prev,
              model: cfg.defaultDeepSeekModel || prev.model,
              ...parsed,
            }));
          } else if (legacy) {
            const parsed = JSON.parse(legacy) as Partial<AppSettings>;
            setSettings((prev) => ({
              ...prev,
              model: cfg.defaultDeepSeekModel || prev.model,
              ...parsed,
              playbackRate: 1.5,
            }));
          } else if (cfg.defaultDeepSeekModel) {
            setSettings((prev) => ({ ...prev, model: cfg.defaultDeepSeekModel }));
          }
        }
      } catch {
        if (!cancelled) {
          try {
            const saved = localStorage.getItem(STORAGE_KEY);
            if (saved) {
              const parsed = JSON.parse(saved) as Partial<AppSettings>;
              setSettings((prev) => ({ ...prev, ...parsed }));
            }
          } catch {
            // ignore storage errors
          }
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  // Cleanup object URLs & timers on unmount
  useEffect(() => {
    const assetsMap = audioAssetsRef.current;
    return () => {
      if (gapTimerRef.current) clearTimeout(gapTimerRef.current);
      if (typeof window !== "undefined" && "speechSynthesis" in window) {
        window.speechSynthesis.cancel();
      }
      assetsMap.forEach((a) => URL.revokeObjectURL(a.url));
      assetsMap.clear();
      wakeLockRef.current?.release().catch(() => {});
    };
  }, []);

  const updateSettings = useCallback((patch: Partial<AppSettings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      } catch {
        // ignore quota errors
      }
      return next;
    });
  }, []);

  const hasConfiguredKey = useMemo(() => {
    if (settings.apiKey.trim()) return true;
    if (settings.provider === "deepseek" && serverConfig.hasDeepSeekKey)
      return true;
    if (settings.provider === "gemini" && serverConfig.hasGeminiKey) return true;
    if (settings.provider === "openrouter" && serverConfig.hasOpenRouterKey)
      return true;
    if (settings.provider === "openai" && serverConfig.hasOpenAIKey) return true;
    return false;
  }, [settings.apiKey, settings.provider, serverConfig]);

  const enabledQuestions = useMemo(
    () => questions.filter((q) => q.enabled),
    [questions]
  );

  const activeQuestion = useMemo(
    () => questions.find((q) => q.id === activeQuestionId) || enabledQuestions[0] || null,
    [questions, activeQuestionId, enabledQuestions]
  );

  // Screen Wake Lock while actively looping audio
  const requestWakeLock = useCallback(async () => {
    try {
      const nav = navigator as Navigator & {
        wakeLock?: { request: (type: "screen") => Promise<{ release: () => Promise<void> }> };
      };
      if (nav.wakeLock && !wakeLockRef.current) {
        wakeLockRef.current = await nav.wakeLock.request("screen");
      }
    } catch {
      // ignore if unsupported
    }
  }, []);

  const releaseWakeLock = useCallback(() => {
    wakeLockRef.current?.release().catch(() => {});
    wakeLockRef.current = null;
  }, []);

  /**
   * Synchronously unlocks <audio> on iOS Safari / Android Chrome inside a user tap.
   * Plays a 50ms silent WAV to natural completion without calling pause(), preventing AbortError.
   */
  const unlockMediaForMobile = useCallback(() => {
    const audio = audioRef.current;
    if (audio && silentWavRef.current) {
      isUnlockingRef.current = true;
      audio.src = silentWavRef.current;
      audio.muted = false;
      audio.loop = false;
      audio
        .play()
        .catch(() => {})
        .finally(() => {
          setTimeout(() => {
            isUnlockingRef.current = false;
          }, 120);
        });
    }
  }, []);

  const clearGapTimer = useCallback(() => {
    if (gapTimerRef.current) {
      clearTimeout(gapTimerRef.current);
      gapTimerRef.current = null;
    }
  }, []);

  const stopPlayback = useCallback(() => {
    clearGapTimer();
    isPlayingRef.current = false;
    setIsPlaying(false);
    setWaitingAudioForId(null);
    if (audioRef.current) {
      audioRef.current.pause();
    }
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
    releaseWakeLock();
  }, [clearGapTimer, releaseWakeLock]);

  const speakWithWebSpeechFallback = useCallback(
    (question: ExamQuestion, onDone: () => void) => {
      if (typeof window === "undefined" || !("speechSynthesis" in window)) {
        onDone();
        return;
      }
      window.speechSynthesis.cancel();
      const text = buildSpokenScript(question, settingsRef.current.readingMode);
      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = "vi-VN";
      utter.rate = settingsRef.current.playbackRate;
      utter.onend = onDone;
      utter.onerror = onDone;
      window.speechSynthesis.speak(utter);
    },
    []
  );

  // Forward ref to break circular dependency between playQuestionById and advanceNext
  const playQuestionByIdRef = useRef<(id: string) => void>(() => {});

  const scheduleAdvanceToNext = useCallback(() => {
    clearGapTimer();
    if (!isPlayingRef.current) return;

    const activeList = questionsRef.current.filter((q) => q.enabled);
    if (activeList.length === 0) {
      stopPlayback();
      return;
    }

    const curIdx = activeList.findIndex(
      (q) => q.id === activeQuestionIdRef.current
    );

    let nextQuestion: ExamQuestion | null = null;
    let wrappedLoop = false;

    if (loopModeRef.current === "single") {
      nextQuestion = activeList[Math.max(0, curIdx)] || activeList[0];
      wrappedLoop = true;
    } else if (curIdx < activeList.length - 1) {
      nextQuestion = activeList[curIdx + 1];
    } else if (loopEnabledRef.current) {
      nextQuestion = activeList[0];
      wrappedLoop = true;
    }

    if (!nextQuestion) {
      stopPlayback();
      return;
    }

    const delay = wrappedLoop
      ? settingsRef.current.pauseGapMs + 600
      : settingsRef.current.pauseGapMs;

    gapTimerRef.current = setTimeout(() => {
      if (!isPlayingRef.current) return;
      if (wrappedLoop) {
        setLoopCounter((c) => c + 1);
      }
      playQuestionByIdRef.current(nextQuestion!.id);
    }, delay);
  }, [clearGapTimer, stopPlayback]);

  const playQuestionById = useCallback(
    (questionId: string) => {
      clearGapTimer();
      const target = questionsRef.current.find((q) => q.id === questionId);
      if (!target) return;

      activeQuestionIdRef.current = target.id;
      setActiveQuestionId(target.id);
      isPlayingRef.current = true;
      setIsPlaying(true);
      setAutoplayBlocked(false);
      void requestWakeLock();

      // Update lock screen Media Session metadata on phone
      if (typeof navigator !== "undefined" && "mediaSession" in navigator) {
        try {
          navigator.mediaSession.metadata = new MediaMetadata({
            title: `Câu ${target.number}: Đáp án ${target.answerLetter || target.answerText}`,
            artist: resultRef.current?.examTitle || "LawVoice Pháp Luật",
            album: `Lặp liên tục · ${settingsRef.current.readingMode}`,
          });
        } catch {
          // ignore
        }
      }

      const asset = audioAssetsRef.current.get(target.id);
      const audioEl = audioRef.current;

      if (asset && audioEl) {
        setWaitingAudioForId(null);
        isUnlockingRef.current = false;
        audioEl.pause();
        audioEl.defaultPlaybackRate = settingsRef.current.playbackRate;
        audioEl.src = asset.url;
        audioEl.playbackRate = settingsRef.current.playbackRate;
        audioEl.loop = false;
        audioEl
          .play()
          .then(() => {
            setAutoplayBlocked(false);
          })
          .catch(() => {
            // Mobile Low Power Mode or strict autoplay gate
            setAutoplayBlocked(true);
            isPlayingRef.current = false;
            setIsPlaying(false);
          });
      } else if (isSynthesizing) {
        // Still synthesizing this question in background — wait and trigger once ready
        setWaitingAudioForId(target.id);
      } else {
        // Fallback to browser Vietnamese SpeechSynthesis if server TTS unavailable
        setWaitingAudioForId(null);
        speakWithWebSpeechFallback(target, scheduleAdvanceToNext);
      }
    },
    [
      clearGapTimer,
      isSynthesizing,
      requestWakeLock,
      scheduleAdvanceToNext,
      speakWithWebSpeechFallback,
    ]
  );

  useEffect(() => {
    playQuestionByIdRef.current = playQuestionById;
  }, [playQuestionById]);

  const handleStepQuestion = useCallback(
    (delta: number) => {
      const activeList = questionsRef.current.filter((q) => q.enabled);
      if (activeList.length === 0) return;
      const curIdx = activeList.findIndex(
        (q) => q.id === activeQuestionIdRef.current
      );
      const nextIdx =
        curIdx === -1
          ? 0
          : (curIdx + delta + activeList.length) % activeList.length;
      playQuestionById(activeList[nextIdx].id);
    },
    [playQuestionById]
  );

  // Wire MediaSession lock-screen controls
  useEffect(() => {
    if (typeof navigator === "undefined" || !("mediaSession" in navigator)) {
      return;
    }
    try {
      navigator.mediaSession.setActionHandler("play", () => {
        const list = questionsRef.current.filter((q) => q.enabled);
        const targetId = activeQuestionIdRef.current || list[0]?.id;
        if (targetId) playQuestionById(targetId);
      });
      navigator.mediaSession.setActionHandler("pause", stopPlayback);
      navigator.mediaSession.setActionHandler("previoustrack", () =>
        handleStepQuestion(-1)
      );
      navigator.mediaSession.setActionHandler("nexttrack", () =>
        handleStepQuestion(1)
      );
    } catch {
      // ignore unsupported handlers
    }
  }, [handleStepQuestion, playQuestionById, stopPlayback]);

  // Rebuild unified MP3 from decoded clips
  const rebuildCombinedAudio = useCallback(
    (
      list: ExamQuestion[],
      repeatCount: number,
      pauseGapMs: number,
      autoTriggerDownload = false,
      title = "ket-qua-de-thi-phap-luat"
    ) => {
      const clips: DecodedClip[] = [];
      for (const q of list) {
        if (!q.enabled) continue;
        const asset = audioAssetsRef.current.get(q.id);
        if (asset?.clip) clips.push(asset.clip);
      }
      if (clips.length === 0) {
        setExportedAudio(null);
        return null;
      }

      setBuildingAudio(true);
      try {
        const built = buildCombinedAudioBlob(clips, {
          pauseGapMs,
          loopPauseMs: pauseGapMs + 800,
          repeatCount,
          kbps: 64,
        });
        const nextExport = { ...built, repeatCount };
        setExportedAudio(nextExport);

        if (autoTriggerDownload) {
          const fileName = `${slugifyFileName(title)}${repeatCount > 1 ? `-lap-${repeatCount}x` : ""}.${built.extension}`;
          triggerBrowserDownload(built.blob, fileName);
        }
        return nextExport;
      } catch {
        return null;
      } finally {
        setBuildingAudio(false);
      }
    },
    []
  );

  /**
   * Sequential TTS synthesis queue (concurrency = 1, following tts-service best practice).
   * Starts playing Q1 immediately as soon as Q1 is synthesized while prefetching Q2..QN!
   */
  const runTtsQueue = useCallback(
    async (
      targetQuestions: ExamQuestion[],
      readingMode: ReadingMode,
      voice: string,
      opts?: { autoStart?: boolean; autoDownload?: boolean; examTitle?: string }
    ) => {
      const runId = ++ttsRunIdRef.current;

      // Cleanup previous audio assets & rendered video
      audioAssetsRef.current.forEach((a) => URL.revokeObjectURL(a.url));
      audioAssetsRef.current.clear();
      setExportedAudio(null);
      setRenderedVideo((prev) => {
        if (prev?.url) URL.revokeObjectURL(prev.url);
        return null;
      });

      const activeList = targetQuestions.filter((q) => q.enabled);
      setTtsReadyCount(0);
      setTtsTotalCount(activeList.length);
      setTtsProvidersUsed([]);
      setIsSynthesizing(true);
      setStage("synthesizing");
      setStageMessage(`Đang tạo giọng đọc tiếng Việt (0/${activeList.length} câu)...`);

      const providersSet = new Set<string>();
      let startedPlayback = false;
      let readyCount = 0;

      const synthesizeOne = async (q: ExamQuestion) => {
        if (ttsRunIdRef.current !== runId) return;
        const spokenText = buildSpokenScript(q, readingMode);

        try {
          const res = await fetch("/api/tts", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ text: spokenText, voice }),
          });

          if (ttsRunIdRef.current !== runId) return;

          if (res.ok) {
            const provider = res.headers.get("X-TTS-Provider") || "tts";
            providersSet.add(provider);
            const arrayBuf = await res.arrayBuffer();
            const blob = new Blob([arrayBuf], { type: "audio/mpeg" });
            const url = URL.createObjectURL(blob);

            let clip: DecodedClip | null = null;
            try {
              clip = await decodeMp3ToMonoClip(q.id, arrayBuf, 24000);
            } catch {
              clip = null;
            }

            if (ttsRunIdRef.current !== runId) {
              URL.revokeObjectURL(url);
              return;
            }

            audioAssetsRef.current.set(q.id, { blob, url, provider, clip });
          }
        } catch {
          // Single question TTS failed; Web Speech fallback will handle it during playback
        }

        if (ttsRunIdRef.current !== runId) return;
        readyCount++;
        setTtsReadyCount(readyCount);
        setTtsProvidersUsed(Array.from(providersSet));
        setStageMessage(
          `Đã tạo giọng đọc ${readyCount}/${activeList.length} câu...`
        );

        // Prefetch payoff: start playing Question 1 immediately once ready!
        if (!startedPlayback && q.id === activeList[0]?.id && opts?.autoStart) {
          startedPlayback = true;
          setLoopCounter(1);
          playQuestionByIdRef.current(q.id);
        } else if (
          waitingAudioForId === q.id ||
          (isPlayingRef.current &&
            activeQuestionIdRef.current === q.id &&
            audioRef.current?.paused)
        ) {
          playQuestionByIdRef.current(q.id);
        }
      };

      // Always synthesize Question 1 first so audio playback begins within ~0.3s!
      if (activeList.length > 0) {
        await synthesizeOne(activeList[0]);
      }

      // Remaining questions: concurrency 3 for fast google-vi, concurrency 1 for Edge WebSocket
      const rest = activeList.slice(1);
      const concurrency = voice === "google-vi" ? 3 : 1;
      let cursor = 0;
      const workers = Array.from(
        { length: Math.min(concurrency, rest.length) },
        async () => {
          while (cursor < rest.length && ttsRunIdRef.current === runId) {
            const item = rest[cursor++];
            await synthesizeOne(item);
          }
        }
      );
      await Promise.all(workers);

      if (ttsRunIdRef.current !== runId) return;
      setIsSynthesizing(false);
      setStage("ready");
      setStageMessage("Sẵn sàng phát lặp liên tục & xuất file MP3 / Video!");

      // Build combined MP3 automatically once all clips are decoded
      rebuildCombinedAudio(
        targetQuestions,
        settingsRef.current.exportRepeatCount,
        settingsRef.current.pauseGapMs,
        Boolean(opts?.autoDownload),
        opts?.examTitle || "ket-qua-de-thi-phap-luat"
      );
    },
    [rebuildCombinedAudio, waitingAudioForId]
  );

  // Open file picker & synchronously unlock mobile audio inside the tap gesture
  const openFilePicker = () => {
    if (isBusy) return;
    unlockMediaForMobile();
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
      fileInputRef.current.click();
    }
  };

  // Select video file -> immediately auto-analyze & start reading!
  const handleSelectFile = (file: File | null) => {
    if (!file || isBusy) return;
    if (!file.type.startsWith("video/") && !/\.(mp4|mov|webm|m4v|mkv)$/i.test(file.name)) {
      setErrorMsg("Vui lòng chọn file video (.mp4, .mov, .webm...).");
      return;
    }
    unlockMediaForMobile();
    setErrorMsg("");
    setInfoNotice("");
    setVideoFile(file);
    setVideoPreviewUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return URL.createObjectURL(file);
    });
    void handleAnalyzeVideo(file);
  };

  // Main Analyze Pipeline (auto-triggered on upload or manual retry)
  const handleAnalyzeVideo = async (overrideFile?: File) => {
    const targetFile = overrideFile ?? videoFile;
    if (!targetFile) {
      setErrorMsg("Hãy chọn hoặc quay một video đề thi môn Pháp luật trước.");
      return;
    }

    if (!hasConfiguredKey) {
      setErrorMsg(
        "Bạn chưa nhập API Key (hoặc chưa cấu hình biến môi trường trên Vercel). Hãy bấm Cài đặt ở góc trên để thêm API Key."
      );
      setSettingsOpen(true);
      return;
    }

    // CRITICAL: Unlock mobile audio synchronously inside the user gesture!
    unlockMediaForMobile();
    stopPlayback();
    setErrorMsg("");
    setInfoNotice("");
    setTimingSummary("");
    setUploadPct(0);

    const totalStart = performance.now();
    let prepLabel = "";

    try {
      let analyzePayload: Record<string, unknown> = {
        provider: settings.provider,
        apiKey: settings.apiKey,
        customBaseUrl: settings.customBaseUrl,
        model: settings.model,
        extraInstructions: extraNote,
      };

      const useNativeGemini =
        settings.provider === "gemini" && settings.uploadMode === "native-video";

      if (useNativeGemini) {
        let nativeSucceeded = false;
        try {
          setStage("uploading");
          setStageMessage("Đang khởi tạo kênh tải video trực tiếp lên Gemini...");

          const initRes = await fetch("/api/upload-init", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              fileName: targetFile.name,
              fileSize: targetFile.size,
              mimeType: targetFile.type || "video/mp4",
              apiKey: settings.apiKey,
            }),
          });
          const initData = (await initRes.json()) as {
            uploadUrl?: string;
            error?: string;
          };
          if (!initRes.ok || !initData.uploadUrl) {
            throw new Error(initData.error || "Không khởi tạo được phiên tải video.");
          }

          setStageMessage("Đang tải video gốc trực tiếp lên Gemini Files API...");
          const uploaded = await uploadFileToGeminiWithProgress(
            initData.uploadUrl,
            targetFile,
            setUploadPct
          );

          setStage("indexing");
          setStageMessage("Google Gemini đang đọc khung hình & âm thanh video...");
          let state = uploaded.state;
          let attempts = 0;
          while (state === "PROCESSING" && attempts < 30) {
            await new Promise((r) => setTimeout(r, 1800));
            attempts++;
            const stRes = await fetch("/api/file-status", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                fileName: uploaded.name,
                apiKey: settings.apiKey,
              }),
            });
            const stData = (await stRes.json()) as {
              state?: string;
              errorMessage?: string;
              error?: string;
            };
            if (!stRes.ok) {
              throw new Error(stData.error || "Lỗi kiểm tra tiến trình video.");
            }
            state = stData.state || "ACTIVE";
            if (state === "FAILED") {
              throw new Error(
                stData.errorMessage || "Gemini không xử lý được định dạng video này."
              );
            }
          }

          analyzePayload = {
            ...analyzePayload,
            fileUri: uploaded.uri,
            geminiFileName: uploaded.name,
            mimeType: uploaded.mimeType,
          };
          nativeSucceeded = true;
        } catch (nativeErr) {
          // Graceful automatic fallback to HD Keyframes if direct upload is blocked by network/CORS
          const reason =
            nativeErr instanceof Error ? nativeErr.message : "Lỗi upload trực tiếp";
          if (reason.includes("API Key") || reason.includes("400") || reason.includes("403")) {
            throw nativeErr;
          }
          setInfoNotice(
            `Chuyển tự động sang chế độ trích Ảnh HD (${reason.slice(0, 90)})`
          );
        }

        if (!nativeSucceeded) {
          setStage("uploading");
          setStageMessage("Đang trích khung hình từ video...");
          const extracted = await extractKeyframesFromVideo(targetFile, {
            onProgress: setUploadPct,
          });
          prepLabel = `Trích ${extracted.frames.length} ảnh (${formatBytes(extracted.totalBytes)}): ${(extracted.extractMs / 1000).toFixed(1)}s`;
          setTimingSummary(prepLabel);
          analyzePayload = {
            ...analyzePayload,
            frames: extracted.frames,
          };
        }
      } else {
        setStage("uploading");
        setStageMessage("Đang trích khung hình từ video...");
        const extracted = await extractKeyframesFromVideo(targetFile, {
          onProgress: setUploadPct,
        });
        prepLabel = `Trích ${extracted.frames.length} ảnh (${formatBytes(extracted.totalBytes)}): ${(extracted.extractMs / 1000).toFixed(1)}s`;
        setTimingSummary(prepLabel);
        analyzePayload = {
          ...analyzePayload,
          frames: extracted.frames,
        };
      }

      setStage("analyzing");
      setStageMessage(
        `AI (${settings.model}) đang đọc đề và giải đáp án Pháp luật...`
      );

      const aiWallStart = performance.now();
      const res = await fetch("/api/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(analyzePayload),
      });
      const data = (await res.json()) as AnalysisResult & { error?: string };
      if (!res.ok || !data.questions) {
        throw new Error(data.error || "AI không trả về danh sách câu hỏi.");
      }

      const aiSec = ((performance.now() - aiWallStart) / 1000).toFixed(1);
      const totalSec = ((performance.now() - totalStart) / 1000).toFixed(1);
      setTimingSummary(
        `${prepLabel ? `${prepLabel} · ` : ""}AI giải ${data.questions.length} câu: ${aiSec}s · Tổng: ${totalSec}s`
      );

      setResult(data);
      setQuestions(data.questions);
      questionsRef.current = data.questions;
      setActiveQuestionId(data.questions[0]?.id || null);

      await runTtsQueue(data.questions, settings.readingMode, settings.voice, {
        autoStart: settings.autoPlayAfterAnalyze,
        autoDownload: settings.autoDownloadAudio,
        examTitle: data.examTitle,
      });
    } catch (err) {
      setStage("error");
      setErrorMsg(
        err instanceof Error ? err.message : "Đã có lỗi xảy ra khi xử lý video."
      );
    }
  };

  // Run Demo Law Exam (tests REAL TTS + Loop + MP3 + Video without needing an API key!)
  const handleRunDemo = async () => {
    unlockMediaForMobile();
    stopPlayback();
    setErrorMsg("");
    setInfoNotice("Đang chạy bộ đề Pháp luật mẫu (5 câu) để bạn test giọng đọc & xuất file.");

    const demoResult: AnalysisResult = {
      ...DEMO_LAW_EXAM,
      modelUsed: "demo-sample",
      providerUsed: "gemini",
    };
    setResult(demoResult);
    setQuestions(demoResult.questions);
    questionsRef.current = demoResult.questions;
    setActiveQuestionId(demoResult.questions[0].id);

    await runTtsQueue(demoResult.questions, settings.readingMode, settings.voice, {
      autoStart: true,
      autoDownload: settings.autoDownloadAudio,
      examTitle: demoResult.examTitle,
    });
  };

  // Reading mode change -> regenerate TTS seamlessly
  const handleReadingModeChange = async (mode: ReadingMode) => {
    updateSettings({ readingMode: mode });
    if (questions.length > 0) {
      const wasPlaying = isPlaying;
      stopPlayback();
      await runTtsQueue(questions, mode, settings.voice, {
        autoStart: wasPlaying,
        autoDownload: false,
        examTitle: result?.examTitle,
      });
    }
  };

  // Toggle question enabled in loop
  const handleToggleQuestion = (id: string) => {
    setQuestions((prev) => {
      const next = prev.map((q) =>
        q.id === id ? { ...q, enabled: !q.enabled } : q
      );
      questionsRef.current = next;
      rebuildCombinedAudio(
        next,
        settings.exportRepeatCount,
        settings.pauseGapMs,
        false,
        result?.examTitle
      );
      return next;
    });
  };

  // Inline edit spoken script of a question and re-synthesize only that question
  const handleSaveEditedSpoken = async (questionId: string) => {
    const trimmed = editDraft.trim();
    if (!trimmed) {
      setEditingQuestionId(null);
      return;
    }

    const mode = settings.readingMode;
    const nextList = questions.map((q) => {
      if (q.id !== questionId) return q;
      if (mode === "letter-only") return { ...q, spokenLetterOnly: trimmed };
      if (mode === "detailed") return { ...q, spokenDetailed: trimmed };
      return { ...q, spokenShort: trimmed };
    });
    setQuestions(nextList);
    questionsRef.current = nextList;
    setEditingQuestionId(null);

    // Re-synthesize just this edited question
    try {
      const res = await fetch("/api/tts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: trimmed, voice: settings.voice }),
      });
      if (res.ok) {
        const provider = res.headers.get("X-TTS-Provider") || "tts";
        const buf = await res.arrayBuffer();
        const blob = new Blob([buf], { type: "audio/mpeg" });
        const url = URL.createObjectURL(blob);
        const clip = await decodeMp3ToMonoClip(questionId, buf, 24000).catch(
          () => null
        );

        const old = audioAssetsRef.current.get(questionId);
        if (old) URL.revokeObjectURL(old.url);
        audioAssetsRef.current.set(questionId, { blob, url, provider, clip });

        rebuildCombinedAudio(
          nextList,
          settings.exportRepeatCount,
          settings.pauseGapMs,
          false,
          result?.examTitle
        );
      }
    } catch {
      // ignore
    }
  };

  // Export Audio Download
  const handleDownloadAudio = () => {
    const built =
      exportedAudio && exportedAudio.repeatCount === settings.exportRepeatCount
        ? exportedAudio
        : rebuildCombinedAudio(
            questions,
            settings.exportRepeatCount,
            settings.pauseGapMs,
            false,
            result?.examTitle
          );

    if (!built) {
      setErrorMsg("Chưa có dữ liệu âm thanh để xuất. Vui lòng đợi tạo giọng đọc xong.");
      return;
    }

    const fileName = `${slugifyFileName(result?.examTitle || "ket-qua-phap-luat")}${
      settings.exportRepeatCount > 1 ? `-lap-${settings.exportRepeatCount}x` : ""
    }.${built.extension}`;
    triggerBrowserDownload(built.blob, fileName);
  };

  const handleShareAudio = async () => {
    const built =
      exportedAudio && exportedAudio.repeatCount === settings.exportRepeatCount
        ? exportedAudio
        : rebuildCombinedAudio(
            questions,
            settings.exportRepeatCount,
            settings.pauseGapMs,
            false,
            result?.examTitle
          );
    if (!built) return;
    const fileName = `${slugifyFileName(result?.examTitle || "ket-qua-phap-luat")}.${built.extension}`;
    try {
      const shared = await shareFileToPhone(
        built.blob,
        fileName,
        result?.examTitle || "Kết quả đề thi Pháp luật"
      );
      if (!shared) triggerBrowserDownload(built.blob, fileName);
    } catch {
      // User canceled share sheet
    }
  };

  // Render Result Video (.mp4 / .webm) & auto-play inline on mobile!
  const handleGenerateResultVideo = async () => {
    if (!result) return;
    const items: Array<{ question: ExamQuestion; clip: DecodedClip }> = [];
    for (const q of enabledQuestions) {
      const asset = audioAssetsRef.current.get(q.id);
      if (asset?.clip) {
        items.push({ question: q, clip: asset.clip });
      }
    }

    if (items.length === 0) {
      setErrorMsg("Đợi tạo giọng đọc xong trước khi dựng video kết quả.");
      return;
    }

    // Unlock <video> synchronously inside user click
    if (resultVideoRef.current) {
      resultVideoRef.current.muted = true;
      resultVideoRef.current.play().catch(() => {});
    }

    stopPlayback();
    setRenderingVideo(true);
    setVideoRenderPct(0);
    setErrorMsg("");

    try {
      const rendered = await renderResultVideoBlob({
        examTitle: result.examTitle,
        items,
        readingMode: settings.readingMode,
        pauseGapMs: Math.min(settings.pauseGapMs, 1200),
        onProgress: setVideoRenderPct,
      });

      const url = URL.createObjectURL(rendered.blob);
      setRenderedVideo((prev) => {
        if (prev?.url) URL.revokeObjectURL(prev.url);
        return {
          blob: rendered.blob,
          url,
          extension: rendered.extension,
          durationSec: rendered.durationSec,
        };
      });

      // Auto-play on the unlocked video element!
      setTimeout(() => {
        const v = resultVideoRef.current;
        if (v) {
          v.src = url;
          v.muted = false;
          v.loop = true;
          v.play().catch(() => {
            // Fallback muted play if device blocked sound after long render
            v.muted = true;
            v.play().catch(() => {});
          });
        }
      }, 100);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Không thể dựng video kết quả."
      );
    } finally {
      setRenderingVideo(false);
    }
  };

  const handleRequestPiP = async () => {
    const v = resultVideoRef.current;
    if (!v) return;
    try {
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
      } else if (typeof v.requestPictureInPicture === "function") {
        await v.requestPictureInPicture();
      }
    } catch {
      // ignore PiP errors
    }
  };

  const isBusy =
    stage === "uploading" || stage === "indexing" || stage === "analyzing";

  return (
    <div className="min-h-screen pb-24">
      {/* Persistent audio element unlocked on mobile tap */}
      <audio
        ref={audioRef}
        playsInline
        preload="auto"
        onLoadedMetadata={(e) => {
          if (isUnlockingRef.current) return;
          e.currentTarget.defaultPlaybackRate = settingsRef.current.playbackRate;
          e.currentTarget.playbackRate = settingsRef.current.playbackRate;
        }}
        onPlay={(e) => {
          if (isUnlockingRef.current) return;
          e.currentTarget.playbackRate = settingsRef.current.playbackRate;
        }}
        onEnded={() => {
          if (isUnlockingRef.current) return;
          scheduleAdvanceToNext();
        }}
        onError={() => {
          if (isUnlockingRef.current) return;
          scheduleAdvanceToNext();
        }}
        className="hidden"
      />

      {/* Top Navigation Bar */}
      <header className="sticky top-0 z-30 border-b border-slate-800/80 bg-[#090D16]/85 backdrop-blur-md">
        <div className="mx-auto flex max-w-4xl items-center justify-between px-4 py-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-amber-400 to-amber-600 text-slate-950 shadow-lg shadow-amber-500/20">
              <Scale className="h-5 w-5 stroke-[2.25]" />
            </div>
            <div>
              <h1 className="text-sm sm:text-base font-extrabold tracking-tight text-white">
                LawVoice
              </h1>
              <p className="text-[11px] text-slate-400 hidden sm:block">
                Giải video đề Pháp luật · Đọc lặp liên tục · Xuất MP3 & Video
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleRunDemo}
              disabled={isBusy}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700/80 bg-slate-900/90 px-3 py-2 text-xs font-semibold text-slate-200 hover:border-amber-500/50 hover:text-amber-300 disabled:opacity-50 transition"
            >
              <Sparkles className="h-3.5 w-3.5 text-amber-400" />
              <span>Đề mẫu</span>
            </button>

            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-semibold transition ${
                hasConfiguredKey
                  ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20"
                  : "border-amber-500/60 bg-amber-500/15 text-amber-300 hover:bg-amber-500/25 animate-pulse"
              }`}
            >
              {hasConfiguredKey ? (
                <KeyRound className="h-3.5 w-3.5" />
              ) : (
                <Settings className="h-3.5 w-3.5" />
              )}
              <span>{hasConfiguredKey ? "API Key ✓" : "Nhập API Key"}</span>
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-4xl space-y-5 px-4 pt-5">
        {/* Upload & Analyze Card */}
        <section className="rounded-3xl border border-slate-800/90 bg-[#101726]/90 p-4 sm:p-6 shadow-xl">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
            <div>
              <h2 className="text-base sm:text-lg font-bold text-white">
                Gửi video đề thi môn Pháp luật
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Hỗ trợ quay màn hình hoặc quay camera điện thoại · Model:{" "}
                <span className="font-mono text-amber-300">{settings.model}</span>{" "}
                (
                {settings.provider === "gemini" &&
                settings.uploadMode === "native-video"
                  ? "Video gốc ≤ 2GB"
                  : "Ảnh nét HD"}
                )
              </p>
            </div>
            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              className="text-xs font-medium text-slate-400 underline underline-offset-4 hover:text-amber-300"
            >
              Đổi Model / Key
            </button>
          </div>

          {/* Dropzone / File Picker */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setIsDragging(false);
              const f = e.dataTransfer.files?.[0] || null;
              handleSelectFile(f);
            }}
            className={`relative rounded-2xl border-2 border-dashed transition ${
              isDragging
                ? "border-amber-400 bg-amber-500/10"
                : videoFile
                  ? "border-emerald-500/40 bg-slate-950/60"
                  : "border-slate-700/80 bg-slate-950/50 hover:border-slate-600"
            }`}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept="video/*"
              onChange={(e) => handleSelectFile(e.target.files?.[0] || null)}
              className="hidden"
            />

            {!videoFile ? (
              <button
                type="button"
                onClick={openFilePicker}
                disabled={isBusy}
                className="flex w-full flex-col items-center justify-center px-4 py-9 text-center disabled:opacity-50"
              >
                <div className="mb-3 flex h-14 w-14 items-center justify-center rounded-2xl bg-amber-500/15 text-amber-400">
                  <UploadCloud className="h-7 w-7" />
                </div>
                <span className="text-sm sm:text-base font-bold text-white">
                  Chạm để chọn hoặc quay video đề thi
                </span>
                <span className="mt-1 text-xs text-emerald-300 font-medium">
                  Tự động phân tích & đọc lặp liên tục ngay khi tải lên — không cần ấn thêm nút
                </span>
                <span className="mt-1 text-[11px] text-slate-400">
                  MP4, MOV, WebM · Tự trích ảnh nét HD gửi lên DeepSeek Flash / Gemini / GPT-4o
                </span>
              </button>
            ) : (
              <div className="p-3.5 sm:p-4">
                <div className="flex flex-col sm:flex-row items-start sm:items-center gap-4">
                  {videoPreviewUrl && (
                    <video
                      src={videoPreviewUrl}
                      controls
                      playsInline
                      muted
                      className="h-32 w-full sm:w-48 rounded-xl bg-black object-contain border border-slate-800"
                    />
                  )}
                  <div className="flex-1 min-w-0">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="truncate text-sm font-bold text-white">
                          {videoFile.name}
                        </p>
                        <p className="mt-0.5 text-xs text-slate-400">
                          Dung lượng:{" "}
                          <span className="font-mono text-emerald-300">
                            {formatBytes(videoFile.size)}
                          </span>{" "}
                          · {videoFile.type || "video"}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setVideoFile(null);
                          if (videoPreviewUrl) URL.revokeObjectURL(videoPreviewUrl);
                          setVideoPreviewUrl("");
                        }}
                        className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
                        aria-label="Xóa video đã chọn"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={openFilePicker}
                      disabled={isBusy}
                      className="mt-2.5 text-xs font-semibold text-amber-400 hover:text-amber-300 disabled:opacity-50"
                    >
                      Chọn video khác (tự phân tích ngay)
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Optional instructions + manual re-analyze only when video already selected */}
          <div className="mt-3.5 flex flex-col sm:flex-row gap-2.5">
            <input
              type="text"
              value={extraNote}
              onChange={(e) => setExtraNote(e.target.value)}
              placeholder="Ghi chú thêm cho AI (tuỳ chọn, nhập trước khi tải video, VD: Môn Luật Dân sự...)"
              className="flex-1 rounded-xl border border-slate-800 bg-slate-950/80 px-3.5 py-3 text-xs sm:text-sm text-slate-100 placeholder:text-slate-500 focus:border-amber-500 focus:outline-none"
            />
            {videoFile && (
              <button
                type="button"
                onClick={() => void handleAnalyzeVideo()}
                disabled={isBusy}
                className="inline-flex items-center justify-center gap-2 rounded-xl border border-amber-500/50 bg-amber-500/15 px-4 py-3 text-xs sm:text-sm font-bold text-amber-300 hover:bg-amber-500/25 active:scale-[0.99] disabled:opacity-45 disabled:cursor-not-allowed transition"
              >
                {isBusy ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    <span>Đang tự phân tích...</span>
                  </>
                ) : (
                  <>
                    <Volume2 className="h-4 w-4" />
                    <span>Phân tích lại</span>
                  </>
                )}
              </button>
            )}
          </div>

          {/* Pipeline Progress Bar */}
          {stage !== "idle" && stage !== "error" && (
            <div className="mt-4 rounded-2xl border border-slate-800 bg-slate-950/70 p-3.5">
              <div className="flex items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2 font-semibold text-slate-200">
                  {stage === "ready" ? (
                    <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
                  ) : (
                    <Loader2 className="h-4 w-4 animate-spin text-amber-400 shrink-0" />
                  )}
                  <span>{stageMessage}</span>
                </div>
                {stage === "uploading" && uploadPct > 0 && (
                  <span className="font-mono text-amber-300">{uploadPct}%</span>
                )}
                {stage === "synthesizing" && ttsTotalCount > 0 && (
                  <span className="font-mono text-emerald-300">
                    {ttsReadyCount}/{ttsTotalCount}
                  </span>
                )}
              </div>

              {(stage === "uploading" || stage === "synthesizing") && (
                <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                  <div
                    className="h-full rounded-full bg-gradient-to-r from-amber-400 to-emerald-400 transition-all duration-300"
                    style={{
                      width: `${
                        stage === "uploading"
                          ? Math.max(5, uploadPct)
                          : ttsTotalCount > 0
                            ? Math.max(
                                8,
                                Math.round((ttsReadyCount / ttsTotalCount) * 100)
                              )
                            : 15
                      }%`,
                    }}
                  />
                </div>
              )}

              {timingSummary && (
                <p className="mt-2 text-[11px] font-mono text-slate-400">
                  ⏱ {timingSummary}
                </p>
              )}
            </div>
          )}

          {/* Notices & Errors */}
          {infoNotice && (
            <div className="mt-3 rounded-xl border border-sky-500/30 bg-sky-500/10 px-3.5 py-2.5 text-xs text-sky-200">
              {infoNotice}
            </div>
          )}
          {errorMsg && (
            <div className="mt-3 flex items-start gap-2.5 rounded-xl border border-rose-500/40 bg-rose-500/10 px-3.5 py-3 text-xs text-rose-200">
              <AlertCircle className="h-4 w-4 shrink-0 text-rose-400 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}
        </section>

        {/* Continuous Loop Audio Player + Export Deck */}
        {result && questions.length > 0 && (
          <section className="space-y-4">
            {/* Autoplay blocked fallback banner on mobile Low Power Mode */}
            {autoplayBlocked && (
              <button
                type="button"
                onClick={() => {
                  const targetId =
                    activeQuestionId || enabledQuestions[0]?.id;
                  if (targetId) playQuestionById(targetId);
                }}
                className="flex w-full items-center justify-center gap-2.5 rounded-2xl border border-amber-400 bg-amber-500/20 px-4 py-4 text-sm font-bold text-amber-200 shadow-lg hover:bg-amber-500/30 transition"
              >
                <Play className="h-5 w-5 fill-amber-300 text-amber-300" />
                <span>
                  Chạm vào đây để bật âm thanh đọc lặp liên tục (điện thoại đang chặn tự phát)
                </span>
              </button>
            )}

            {/* Main Sticky-Feel Loop Player Card */}
            <div className="rounded-3xl border border-emerald-500/30 bg-gradient-to-b from-[#111C2E] to-[#0D1422] p-4 sm:p-6 shadow-2xl">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-bold text-emerald-300 border border-emerald-500/30">
                      {isPlaying ? "● ĐANG ĐỌC LẶP" : "ĐÃ SẴN SÀNG"}
                    </span>
                    <span className="rounded-full bg-slate-800/90 px-2.5 py-0.5 text-[11px] font-mono text-slate-300">
                      Vòng #{loopCounter}
                    </span>
                    <span className="rounded-full bg-slate-800/90 px-2.5 py-0.5 text-[11px] font-mono text-amber-300">
                      {enabledQuestions.length}/{questions.length} câu
                    </span>
                    {ttsProvidersUsed.length > 0 && (
                      <span className="rounded-full bg-slate-800/70 px-2 py-0.5 text-[10px] text-slate-400">
                        TTS: {ttsProvidersUsed.join("+")}
                      </span>
                    )}
                  </div>
                  <h2 className="mt-2 text-base sm:text-lg font-extrabold text-white">
                    {result.examTitle}
                  </h2>
                </div>
              </div>

              {/* Active Question Live Display */}
              {activeQuestion && (
                <div className="mt-4 rounded-2xl border border-slate-800 bg-slate-950/80 p-4">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold uppercase tracking-wider text-amber-400">
                      Đang chọn · Câu {activeQuestion.number}
                    </span>
                    {activeQuestion.answerLetter && (
                      <span className="rounded-lg bg-emerald-500 px-3 py-1 text-sm font-black text-slate-950">
                        Đáp án {activeQuestion.answerLetter}
                      </span>
                    )}
                  </div>
                  <p className="mt-2 text-sm sm:text-base font-semibold leading-relaxed text-emerald-100">
                    {buildSpokenScript(activeQuestion, settings.readingMode)}
                  </p>
                  {waitingAudioForId === activeQuestion.id && (
                    <p className="mt-2 flex items-center gap-1.5 text-xs text-amber-300">
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      Đang tạo giọng cho câu này...
                    </p>
                  )}
                </div>
              )}

              {/* Transport Controls */}
              <div className="mt-4 flex items-center justify-center gap-3 sm:gap-4">
                <button
                  type="button"
                  onClick={() => setLoopEnabled((v) => !v)}
                  className={`flex h-11 w-11 items-center justify-center rounded-2xl border transition ${
                    loopEnabled
                      ? "border-emerald-500/60 bg-emerald-500/15 text-emerald-300"
                      : "border-slate-700 bg-slate-900 text-slate-400"
                  }`}
                  title={loopEnabled ? "Đang bật lặp liên tục" : "Đang tắt lặp"}
                >
                  <Repeat className="h-5 w-5" />
                </button>

                <button
                  type="button"
                  onClick={() => handleStepQuestion(-1)}
                  className="flex h-12 w-12 items-center justify-center rounded-2xl border border-slate-700 bg-slate-900 text-slate-200 hover:bg-slate-800 active:scale-95 transition"
                  aria-label="Câu trước"
                >
                  <SkipBack className="h-5 w-5" />
                </button>

                <button
                  type="button"
                  onClick={() => {
                    if (isPlaying) {
                      stopPlayback();
                    } else {
                      const targetId =
                        activeQuestionId || enabledQuestions[0]?.id;
                      if (targetId) playQuestionById(targetId);
                    }
                  }}
                  className="flex h-16 w-16 items-center justify-center rounded-full bg-gradient-to-br from-emerald-400 to-emerald-600 text-slate-950 shadow-xl shadow-emerald-500/25 hover:from-emerald-300 hover:to-emerald-500 active:scale-95 transition"
                  aria-label={isPlaying ? "Tạm dừng" : "Phát đọc lặp"}
                >
                  {isPlaying ? (
                    <Pause className="h-7 w-7 fill-slate-950" />
                  ) : (
                    <Play className="h-7 w-7 fill-slate-950 translate-x-0.5" />
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => handleStepQuestion(1)}
                  className="flex h-12 w-12 items-center justify-center rounded-2xl border border-slate-700 bg-slate-900 text-slate-200 hover:bg-slate-800 active:scale-95 transition"
                  aria-label="Câu kế tiếp"
                >
                  <SkipForward className="h-5 w-5" />
                </button>

                <button
                  type="button"
                  onClick={() =>
                    setLoopMode((m) => (m === "all" ? "single" : "all"))
                  }
                  className={`flex h-11 w-11 items-center justify-center rounded-2xl border transition ${
                    loopMode === "single"
                      ? "border-amber-500/60 bg-amber-500/15 text-amber-300"
                      : "border-slate-700 bg-slate-900 text-slate-400 hover:text-slate-200"
                  }`}
                  title={
                    loopMode === "single"
                      ? "Đang lặp riêng 1 câu hiện tại"
                      : "Đang lặp toàn bộ danh sách"
                  }
                >
                  <Repeat1 className="h-5 w-5" />
                </button>
              </div>

              {/* Fine-tune controls: Reading style, Speed, Pause Gap */}
              <div className="mt-5 grid grid-cols-1 sm:grid-cols-3 gap-3 border-t border-slate-800/80 pt-4">
                <div>
                  <span className="block text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-1.5">
                    Kiểu đọc đáp án
                  </span>
                  <div className="grid grid-cols-3 gap-1">
                    {(
                      [
                        { id: "letter-only", label: "Chỉ chữ" },
                        { id: "standard", label: "Chuẩn" },
                        { id: "detailed", label: "Đủ luật" },
                      ] as const
                    ).map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => handleReadingModeChange(m.id)}
                        className={`rounded-lg py-1.5 text-[11px] font-bold transition ${
                          settings.readingMode === m.id
                            ? "bg-amber-500 text-slate-950"
                            : "bg-slate-900 text-slate-300 hover:bg-slate-800"
                        }`}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <span className="block text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-1.5">
                    Tốc độ đọc ({settings.playbackRate.toFixed(2)}x)
                  </span>
                  <div className="grid grid-cols-4 gap-1">
                    {[1.0, 1.25, 1.5, 1.75].map((r) => (
                      <button
                        key={r}
                        type="button"
                        onClick={() => updateSettings({ playbackRate: r })}
                        className={`rounded-lg py-1.5 text-[11px] font-mono font-semibold transition ${
                          settings.playbackRate === r
                            ? "bg-emerald-500 text-slate-950"
                            : "bg-slate-900 text-slate-300 hover:bg-slate-800"
                        }`}
                      >
                        {r}x
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <span className="block text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-1.5">
                    Nghỉ giữa câu ({(settings.pauseGapMs / 1000).toFixed(1)}s)
                  </span>
                  <div className="grid grid-cols-4 gap-1">
                    {[500, 1000, 1500, 2500].map((ms) => (
                      <button
                        key={ms}
                        type="button"
                        onClick={() => {
                          updateSettings({ pauseGapMs: ms });
                          if (!isSynthesizing && questions.length > 0) {
                            rebuildCombinedAudio(
                              questions,
                              settings.exportRepeatCount,
                              ms,
                              false,
                              result.examTitle
                            );
                          }
                        }}
                        className={`rounded-lg py-1.5 text-[11px] font-mono font-semibold transition ${
                          settings.pauseGapMs === ms
                            ? "bg-emerald-500 text-slate-950"
                            : "bg-slate-900 text-slate-300 hover:bg-slate-800"
                        }`}
                      >
                        {ms / 1000}s
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </div>

            {/* Two Export Cards Side-by-Side: Audio MP3 Export + Result Video Auto-Play */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {/* Audio MP3 Export Card */}
              <div className="rounded-3xl border border-slate-800 bg-[#101726]/90 p-4 sm:p-5 flex flex-col justify-between">
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-amber-500/15 text-amber-400">
                        <FileAudio className="h-5 w-5" />
                      </div>
                      <div>
                        <h3 className="text-sm font-bold text-white">
                          Xuất file Audio về máy (.MP3)
                        </h3>
                        <p className="text-[11px] text-slate-400">
                          {exportedAudio
                            ? `${formatDuration(exportedAudio.durationSec)} · ${formatBytes(exportedAudio.blob.size)} · chuẩn MP3`
                            : isSynthesizing
                              ? `Đang tổng hợp (${ttsReadyCount}/${ttsTotalCount})...`
                              : "Sẵn sàng ghép file"}
                        </p>
                      </div>
                    </div>
                  </div>

                  {/* Loop repeat selector baked into exported MP3 */}
                  <div className="mt-3.5">
                    <span className="block text-[11px] font-semibold text-slate-400 mb-1.5">
                      Số vòng lặp ghép sẵn trong file MP3:
                    </span>
                    <div className="grid grid-cols-3 gap-1.5">
                      {[1, 3, 5].map((rep) => (
                        <button
                          key={rep}
                          type="button"
                          onClick={() => {
                            updateSettings({ exportRepeatCount: rep });
                            if (!isSynthesizing) {
                              rebuildCombinedAudio(
                                questions,
                                rep,
                                settings.pauseGapMs,
                                false,
                                result.examTitle
                              );
                            }
                          }}
                          className={`rounded-xl border py-2 text-xs font-bold transition ${
                            settings.exportRepeatCount === rep
                              ? "border-amber-500 bg-amber-500/15 text-amber-300"
                              : "border-slate-800 bg-slate-950/60 text-slate-300 hover:border-slate-700"
                          }`}
                        >
                          {rep} vòng
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                <div className="mt-4 flex gap-2">
                  <button
                    type="button"
                    onClick={handleDownloadAudio}
                    disabled={isSynthesizing || buildingAudio || !exportedAudio}
                    className="flex-1 inline-flex items-center justify-center gap-2 rounded-xl bg-amber-500 px-4 py-3 text-xs sm:text-sm font-extrabold text-slate-950 hover:bg-amber-400 disabled:opacity-45 transition"
                  >
                    {buildingAudio || isSynthesizing ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Download className="h-4 w-4" />
                    )}
                    <span>Tải file MP3</span>
                  </button>

                  {exportedAudio &&
                    canShareFile(exportedAudio.blob, "ket-qua.mp3") && (
                      <button
                        type="button"
                        onClick={handleShareAudio}
                        className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900 px-3.5 py-3 text-xs font-bold text-slate-200 hover:bg-slate-800 transition"
                        title="Chia sẻ / Lưu vào điện thoại"
                      >
                        <Share2 className="h-4 w-4" />
                        <span>Lưu ĐT</span>
                      </button>
                    )}
                </div>
              </div>

              {/* Result Video Generator & Mobile Autoplay Card */}
              <div className="rounded-3xl border border-slate-800 bg-[#101726]/90 p-4 sm:p-5 flex flex-col justify-between">
                <div>
                  <div className="flex items-center gap-2">
                    <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-400">
                      <Film className="h-5 w-5" />
                    </div>
                    <div>
                      <h3 className="text-sm font-bold text-white">
                        Video kết quả tự phát lặp trên ĐT
                      </h3>
                      <p className="text-[11px] text-slate-400">
                        Dựng video 9:16 kèm đáp án + giọng đọc, tự phát lặp & lưu về máy
                      </p>
                    </div>
                  </div>

                  {/* Inline result video player (always mounted so ref can be unlocked) */}
                  <div
                    className={`mt-3 overflow-hidden rounded-2xl border border-slate-800 bg-black ${
                      renderedVideo ? "block" : "hidden"
                    }`}
                  >
                    <video
                      ref={resultVideoRef}
                      controls
                      playsInline
                      loop
                      className="max-h-72 w-full object-contain"
                    />
                  </div>

                  {renderingVideo && (
                    <div className="mt-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3">
                      <div className="flex items-center justify-between text-xs font-semibold text-emerald-200">
                        <span className="flex items-center gap-1.5">
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          Đang dựng video + giọng đọc...
                        </span>
                        <span className="font-mono">{videoRenderPct}%</span>
                      </div>
                      <div className="mt-2 h-1.5 rounded-full bg-slate-800 overflow-hidden">
                        <div
                          className="h-full bg-emerald-400 transition-all"
                          style={{ width: `${Math.max(5, videoRenderPct)}%` }}
                        />
                      </div>
                    </div>
                  )}
                </div>

                <div className="mt-4 flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={handleGenerateResultVideo}
                    disabled={isSynthesizing || renderingVideo || !exportedAudio}
                    className="flex-1 inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-500 px-4 py-3 text-xs sm:text-sm font-extrabold text-slate-950 hover:bg-emerald-400 disabled:opacity-45 transition"
                  >
                    {renderingVideo ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Film className="h-4 w-4" />
                    )}
                    <span>
                      {renderedVideo
                        ? "Dựng lại Video"
                        : "Tạo & Tự phát Video"}
                    </span>
                  </button>

                  {renderedVideo && (
                    <>
                      <button
                        type="button"
                        onClick={() =>
                          triggerBrowserDownload(
                            renderedVideo.blob,
                            `${slugifyFileName(result.examTitle)}.${renderedVideo.extension}`
                          )
                        }
                        className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900 px-3 py-3 text-xs font-bold text-slate-200 hover:bg-slate-800 transition"
                        title="Tải file video về máy"
                      >
                        <Download className="h-4 w-4" />
                        <span>.{renderedVideo.extension.toUpperCase()}</span>
                      </button>

                      <button
                        type="button"
                        onClick={handleRequestPiP}
                        className="inline-flex items-center justify-center rounded-xl border border-slate-700 bg-slate-900 p-3 text-slate-200 hover:bg-slate-800 transition"
                        title="Thu nhỏ nổi (Picture-in-Picture)"
                      >
                        <PictureInPicture2 className="h-4 w-4" />
                      </button>

                      {canShareFile(
                        renderedVideo.blob,
                        `ket-qua.${renderedVideo.extension}`
                      ) && (
                        <button
                          type="button"
                          onClick={() =>
                            shareFileToPhone(
                              renderedVideo.blob,
                              `${slugifyFileName(result.examTitle)}.${renderedVideo.extension}`,
                              result.examTitle
                            ).catch(() => {})
                          }
                          className="inline-flex items-center justify-center gap-1 rounded-xl border border-slate-700 bg-slate-900 px-3 py-3 text-xs font-bold text-emerald-300 hover:bg-slate-800 transition"
                        >
                          <Share2 className="h-4 w-4" />
                          <span>Lưu Ảnh</span>
                        </button>
                      )}
                    </>
                  )}
                </div>
              </div>
            </div>

            {/* Interactive List of Questions & Answers */}
            <div className="space-y-3">
              <div className="flex items-center justify-between px-1">
                <h3 className="text-sm font-bold uppercase tracking-wider text-slate-300">
                  Danh sách đáp án ({questions.length} câu)
                </h3>
                <span className="text-xs text-slate-400">
                  Chạm vào câu bất kỳ để đọc ngay
                </span>
              </div>

              {questions.map((q) => {
                const isActive = activeQuestion?.id === q.id;
                const isEditing = editingQuestionId === q.id;
                const spoken = buildSpokenScript(q, settings.readingMode);

                return (
                  <article
                    key={q.id}
                    className={`rounded-2xl border p-4 transition ${
                      !q.enabled
                        ? "border-slate-800/50 bg-slate-950/40 opacity-50"
                        : isActive
                          ? "border-emerald-500/70 bg-emerald-950/25 shadow-lg shadow-emerald-950/30"
                          : "border-slate-800/90 bg-[#101726]/80 hover:border-slate-700"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div
                        className="flex-1 cursor-pointer"
                        onClick={() => {
                          if (!q.enabled) return;
                          playQuestionById(q.id);
                        }}
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className={`rounded-lg px-2.5 py-0.5 text-xs font-extrabold ${
                              isActive
                                ? "bg-emerald-500 text-slate-950"
                                : "bg-amber-500/15 text-amber-300"
                            }`}
                          >
                            Câu {q.number}
                          </span>

                          {q.answerLetter && (
                            <span className="rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-0.5 text-xs font-extrabold text-emerald-300">
                              Đáp án {q.answerLetter}
                            </span>
                          )}

                          {q.legalBasis && (
                            <span className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-200">
                              {q.legalBasis}
                            </span>
                          )}

                          {q.confidence === "low" && (
                            <span className="rounded-lg bg-rose-500/15 px-2 py-0.5 text-[10px] font-semibold text-rose-300">
                              Cần kiểm tra lại
                            </span>
                          )}
                        </div>

                        <p className="mt-2 text-sm font-medium leading-relaxed text-slate-100">
                          {q.question}
                        </p>

                        {q.options.length > 0 && (
                          <div className="mt-2.5 grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                            {q.options.map((opt) => {
                              const isCorrect =
                                opt.label.toUpperCase() ===
                                q.answerLetter.toUpperCase();
                              return (
                                <div
                                  key={`${q.id}-${opt.label}`}
                                  className={`rounded-xl border px-3 py-2 text-xs ${
                                    isCorrect
                                      ? "border-emerald-500/50 bg-emerald-500/15 font-semibold text-emerald-200"
                                      : "border-slate-800/80 bg-slate-950/50 text-slate-400"
                                  }`}
                                >
                                  <span className="font-bold mr-1.5">
                                    {opt.label}.
                                  </span>
                                  <span>{opt.text}</span>
                                </div>
                              );
                            })}
                          </div>
                        )}

                        {q.options.length === 0 && q.answerText && (
                          <div className="mt-2 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs font-semibold text-emerald-200">
                            Đáp án: {q.answerText}
                          </div>
                        )}

                        {q.explanation && (
                          <p className="mt-2 text-xs text-slate-400 leading-relaxed">
                            <span className="font-semibold text-slate-300">
                              Giải thích:{" "}
                            </span>
                            {q.explanation}
                          </p>
                        )}
                      </div>

                      {/* Right actions: Play / Toggle in loop / Edit speech */}
                      <div className="flex flex-col items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => playQuestionById(q.id)}
                          disabled={!q.enabled}
                          className={`flex h-9 w-9 items-center justify-center rounded-xl transition ${
                            isActive && isPlaying
                              ? "bg-emerald-500 text-slate-950"
                              : "bg-slate-800 text-slate-200 hover:bg-slate-700"
                          }`}
                          title="Đọc câu này ngay"
                        >
                          <Volume2 className="h-4 w-4" />
                        </button>

                        <button
                          type="button"
                          onClick={() => handleToggleQuestion(q.id)}
                          className={`flex h-9 w-9 items-center justify-center rounded-xl border transition ${
                            q.enabled
                              ? "border-slate-700 bg-slate-900 text-emerald-400"
                              : "border-slate-800 bg-slate-950 text-slate-500"
                          }`}
                          title={
                            q.enabled
                              ? "Bỏ khỏi vòng lặp đọc"
                              : "Thêm lại vào vòng lặp"
                          }
                        >
                          {q.enabled ? (
                            <Check className="h-4 w-4" />
                          ) : (
                            <VolumeX className="h-4 w-4" />
                          )}
                        </button>

                        <button
                          type="button"
                          onClick={() => {
                            if (isEditing) {
                              setEditingQuestionId(null);
                            } else {
                              setEditingQuestionId(q.id);
                              setEditDraft(spoken);
                            }
                          }}
                          className="flex h-9 w-9 items-center justify-center rounded-xl border border-slate-800 bg-slate-900 text-slate-400 hover:text-amber-300 transition"
                          title="Sửa câu đọc thành tiếng"
                        >
                          <Edit3 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>

                    {/* Spoken text preview or inline editor */}
                    <div className="mt-3 border-t border-slate-800/70 pt-2.5">
                      {isEditing ? (
                        <div className="flex flex-col sm:flex-row gap-2">
                          <input
                            type="text"
                            value={editDraft}
                            onChange={(e) => setEditDraft(e.target.value)}
                            className="flex-1 rounded-xl border border-amber-500/50 bg-slate-950 px-3 py-2 text-xs text-white focus:outline-none"
                          />
                          <div className="flex gap-1.5">
                            <button
                              type="button"
                              onClick={() => handleSaveEditedSpoken(q.id)}
                              className="rounded-xl bg-emerald-500 px-3 py-2 text-xs font-bold text-slate-950 hover:bg-emerald-400"
                            >
                              Lưu & Tạo lại giọng
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingQuestionId(null)}
                              className="rounded-xl bg-slate-800 px-3 py-2 text-xs font-semibold text-slate-300"
                            >
                              Hủy
                            </button>
                          </div>
                        </div>
                      ) : (
                        <p className="text-[11px] text-slate-400">
                          <span className="font-semibold text-amber-400/90">
                            Câu đọc:{" "}
                          </span>
                          “{spoken}”
                        </p>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          </section>
        )}
      </main>

      <SettingsDrawer
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        settings={settings}
        onChange={updateSettings}
        serverConfig={serverConfig}
      />
    </div>
  );
}
