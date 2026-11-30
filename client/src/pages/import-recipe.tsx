import { useState, useRef, useEffect, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { useLocation } from "wouter";
import { createRecipe } from "@/lib/storage";
import { queryClient } from "@/lib/queryClient";
import { fetchWeek, saveWeek, swapBatch } from "@/lib/meal-plan";
import { isNamed } from "@shared/cooking-plan";
import { askToSignIn, useAccountCopy, useGuest } from "@/lib/account-copy";
import { useI18n, type Language } from "@/lib/i18n";
import { PageContainer } from "@/components/layout/page-container";
import { timingContext, timingContextSchema, stepAnalysisSchema, type StepAnalysis, type TimingContext } from "@shared/step-timing";
import { YouTubeImport } from "@/components/youtube-import";
import { AnalysisWarnings, currentAnalysis, StepTiming } from "@/components/step-timing";
import { parseIngredients } from "@shared/ingredient-parse";

function isValidUrl(str: string): boolean {
  try {
    new URL(str);
    return true;
  } catch {
    return false;
  }
}

type ParsedRecipe = TimingContext & { tags?: string[] | null };
async function parseRecipeWithAI(text: string): Promise<ParsedRecipe> {
  const response = await fetch("/api/parse-recipe", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ transcript: text }),
  });

  if (!response.ok) {
    const error = await response.json();
    throw new Error(error.error || "Failed to parse recipe");
  }

  return response.json();
}

const TRANSCRIPTION_LANG_CODES: Record<Language, string> = {
  en: "en",
  ru: "ru",
  he: "he",
};

const AUDIO_MIME_TYPE_CANDIDATES = [
  "audio/webm;codecs=opus",
  "audio/webm",
  "audio/mp4",
  "audio/ogg;codecs=opus",
  "audio/ogg",
  "audio/wav",
] as const;

function getVoiceErrorMessage(error: string): string {
  if (error === "permission-denied" || error === "not-allowed" || error === "service-not-allowed") {
    return "Microphone permission was denied. Please allow microphone access and try again.";
  }
  if (error === "audio-capture") {
    return "No microphone was found on this device/browser.";
  }
  if (error === "network") {
    return "Speech recognition failed due to a network error. Please try again.";
  }
  if (error === "no-speech") {
    return "No speech was detected. Try speaking louder or closer to the microphone.";
  }
  return "Unable to record voice in this browser.";
}

function getSupportedRecorderMimeType(): string | null {
  if (typeof window === "undefined" || typeof MediaRecorder === "undefined") {
    return null;
  }

  if (typeof MediaRecorder.isTypeSupported !== "function") {
    return null;
  }

  for (const mimeType of AUDIO_MIME_TYPE_CANDIDATES) {
    if (MediaRecorder.isTypeSupported(mimeType)) {
      return mimeType;
    }
  }

  return null;
}

async function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== "string") {
        reject(new Error("Failed to read audio data"));
        return;
      }
      const data = reader.result.split(",")[1] || "";
      resolve(data);
    };
    reader.onerror = () => reject(new Error("Failed to read audio data"));
    reader.readAsDataURL(blob);
  });
}

async function transcribeAudio(blob: Blob, lang: Language): Promise<string> {
  const base64Audio = await blobToBase64(blob);
  const response = await fetch("/api/transcribe-audio", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      audio: base64Audio,
      mimeType: blob.type,
      language: TRANSCRIPTION_LANG_CODES[lang],
    }),
  });

  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new Error(error.error || "Failed to transcribe audio");
  }

  const payload = await response.json();
  return (payload.transcript || "").trim();
}

function showErrorPopup(message: string): void {
  if (typeof window !== "undefined") {
    window.alert(message);
  }
}

export default function ImportRecipe() {
  const [, setLocation] = useLocation();
  const { t, lang } = useI18n();
  // Write the recipe (the Week, 2026-11-29): ?name=&dish=&week= fills in the dish's name, and saving puts the recipe on it.
  const [forDish] = useState(() => { const q = new URLSearchParams(window.location.search); return { name: q.get("name") ?? "", dish: q.get("dish"), week: q.get("week") }; });
  const [title, setTitle] = useState(forDish.name.slice(0, 200));
  const [ingredients, setIngredients] = useState("");
  const [steps, setSteps] = useState("");
  const [image, setImage] = useState<string | null>(null);
  const [sourceUrl, setSourceUrl] = useState("");
  const [metadata, setMetadata] = useState<Pick<ParsedRecipe, "prepTime" | "cookTime" | "servings" | "tags">>({});
  const [analysis, setAnalysis] = useState<StepAnalysis | null>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [analysisError, setAnalysisError] = useState<string | null>(null);
  const busy = useRef(false);
  const voiceBusy = useRef(false);
  const parsedVoice = useRef<{ text: string; value: ParsedRecipe } | null>(null);
  const transcribedBlob = useRef<{ blob: Blob; text: string } | null>(null);
  const lines = (text: string) => text.split("\n").map(line => line.trim()).filter(Boolean);
  // The preview, the timing analysis and the save all use the same parsed lines, so an analysis stays valid on save.
  const parsedIngredients = useMemo(() => parseIngredients(ingredients), [ingredients]);
  const stepLines = lines(steps);
  const [tried, setTried] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const operatorSession = useQuery<{ aiEnabled?: boolean; operator?: boolean }>({ queryKey: ["/api/operator/session"] }).data;
  const aiEnabled = operatorSession?.aiEnabled === true;
  // Guests see the page but must sign in to save; the server enforces the same rule.
  const guest = useGuest() === true;
  const accountCopy = useAccountCopy();
  const fieldErrors = {
    title: !title.trim() ? t("import.nameRequired") : null,
    ingredients: parsedIngredients.length === 0 ? t("import.ingredientsRequired") : null,
    steps: stepLines.length === 0 ? t("import.stepsRequired") : null,
    // Every new recipe needs a prep time (Hands-on time, 2026-11-24); 0 is a real value, empty is missing.
    prepTime: metadata.prepTime == null ? t("import.prepRequired") : null,
  };
  const fieldError = (field: keyof typeof fieldErrors) => (tried ? fieldErrors[field] : null);
  const context: TimingContext = {
    title: title.trim(), ingredients: parsedIngredients.map(item => item.display), steps: stepLines,
    prepTime: metadata.prepTime, cookTime: metadata.cookTime, servings: metadata.servings,
  };
  const contextRef = useRef(timingContext(context));
  contextRef.current = timingContext(context);
  const validAnalysis = currentAnalysis(context, analysis);

  const runAnalysis = async (recipe: TimingContext) => {
    setAnalyzing(true);
    setAnalysisError(null);
    try {
      const parsed = timingContextSchema.safeParse(recipe);
      if (!parsed.success) throw new Error(t("timing.invalid"));
      const response = await fetch("/api/analyze-recipe", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(parsed.data),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || t("timing.failed"));
      const result = stepAnalysisSchema.parse(payload);
      if (!currentAnalysis(recipe, result)) throw new Error(t("timing.failed"));
      if (contextRef.current === timingContext(recipe)) setAnalysis(result);
    } catch (error) {
      setAnalysisError(error instanceof Error ? error.message : t("timing.failed"));
    } finally { setAnalyzing(false); }
  };
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [isRecording, setIsRecording] = useState(false);
  const [transcript, setTranscript] = useState("");
  const [voiceStatus, setVoiceStatus] = useState<"idle" | "recording" | "ready">("idle");
  const [isProcessing, setIsProcessing] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [recordedAudioBlob, setRecordedAudioBlob] = useState<Blob | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);

  const isSecureOrigin = typeof window !== "undefined" &&
    (window.isSecureContext || window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1");
  const recorderMimeType = getSupportedRecorderMimeType();
  const voiceSupported = typeof window !== "undefined" &&
    typeof navigator !== "undefined" &&
    Boolean(navigator.mediaDevices?.getUserMedia) &&
    typeof MediaRecorder !== "undefined" &&
    isSecureOrigin;

  useEffect(() => {
    return () => {
      if (recorderRef.current && recorderRef.current.state !== "inactive") {
        recorderRef.current.stop();
      }
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((track) => track.stop());
      }
    };
  }, []);

  const stopActiveStream = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
  };

  const startDictation = async () => {
    if (!voiceSupported) {
      const message = !isSecureOrigin
        ? "Voice transcription requires HTTPS (or localhost). Open the app using a secure URL."
        : t("import.voiceNotSupported");
      setVoiceError(message);
      showErrorPopup(message);
      return;
    }

    setVoiceError(null);
    setAiError(null);
    setTranscript("");
    setRecordedAudioBlob(null);
    chunksRef.current = [];

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stopActiveStream();
      streamRef.current = stream;

      const recorderOptions = recorderMimeType ? { mimeType: recorderMimeType } : undefined;
      const recorder = recorderOptions ? new MediaRecorder(stream, recorderOptions) : new MediaRecorder(stream);

      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) {
          chunksRef.current.push(event.data);
        }
      };

      recorder.onerror = (event: any) => {
        console.error("Audio recording error:", event);
        const message = getVoiceErrorMessage(event?.error?.name?.toLowerCase() ?? "network");
        setVoiceError(message);
        setIsRecording(false);
        setVoiceStatus("idle");
        showErrorPopup(message);
        stopActiveStream();
      };

      recorder.onstop = () => {
        const blob = new Blob(chunksRef.current, {
          type: recorder.mimeType || recorderMimeType || "audio/webm",
        });

        setRecordedAudioBlob(blob.size > 0 ? blob : null);
        setIsRecording(false);
        setVoiceStatus(blob.size > 0 ? "ready" : "idle");

        if (blob.size === 0) {
          const message = "No audio was captured. Please try again.";
          setVoiceError(message);
          showErrorPopup(message);
        }

        stopActiveStream();
      };

      recorderRef.current = recorder;
      recorder.start(250);
      setIsRecording(true);
      setVoiceStatus("recording");
    } catch (error: any) {
      console.error("Audio recording start failed:", error);
      const message = getVoiceErrorMessage(
        error?.name === "NotAllowedError" ? "not-allowed" : "audio-capture",
      );
      setVoiceError(message);
      setIsRecording(false);
      setVoiceStatus("idle");
      showErrorPopup(message);
      stopActiveStream();
    }
  };

  const stopDictation = () => {
    if (recorderRef.current && recorderRef.current.state !== "inactive") {
      recorderRef.current.stop();
      return;
    }

    setIsRecording(false);
    setVoiceStatus(recordedAudioBlob ? "ready" : "idle");
    stopActiveStream();
  };

  const clearTranscript = () => {
    setTranscript("");
    setRecordedAudioBlob(null);
    setVoiceStatus("idle");
    setVoiceError(null);
  };

  const handleTranscribeAndFill = async () => {
    if (voiceBusy.current || busy.current || (!recordedAudioBlob && !transcript.trim())) return;
    voiceBusy.current = true;
    const originalContext = contextRef.current;

    setIsProcessing(true);
    setAiError(null);
    setVoiceError(null);

    try {
      let transcriptToParse = transcript.trim();

      if (recordedAudioBlob) {
        transcriptToParse = transcribedBlob.current?.blob === recordedAudioBlob
          ? transcribedBlob.current.text : await transcribeAudio(recordedAudioBlob, lang);
        transcribedBlob.current = { blob: recordedAudioBlob, text: transcriptToParse };
        setTranscript(transcriptToParse);
      }

      if (!transcriptToParse) {
        throw new Error("Couldn't transcribe your audio. Please try again.");
      }

      const parsed = parsedVoice.current?.text === transcriptToParse
        ? parsedVoice.current.value : await parseRecipeWithAI(transcriptToParse);
      parsedVoice.current = { text: transcriptToParse, value: parsed };
      if (contextRef.current !== originalContext) throw new Error(t("timing.changed"));

      const hasExisting = title.trim() || ingredients.trim() || steps.trim();
      if (hasExisting) {
        const replace = window.confirm(t("import.replaceConfirm"));
        if (!replace) {
          setIsProcessing(false);
          return;
        }
      }

      setTitle(parsed.title || "");
      setIngredients((parsed.ingredients || []).join("\n"));
      setSteps((parsed.steps || []).join("\n"));
      setMetadata({ prepTime: parsed.prepTime, cookTime: parsed.cookTime, servings: parsed.servings, tags: parsed.tags });
      setAnalysis(null);
      const nextContext = { title: parsed.title, ingredients: parseIngredients((parsed.ingredients || []).join("\n")).map(item => item.display), steps: parsed.steps,
        prepTime: parsed.prepTime, cookTime: parsed.cookTime, servings: parsed.servings };
      contextRef.current = timingContext(nextContext);
      await runAnalysis(nextContext);
    } catch (error: any) {
      console.error("AI parse error:", error);
      const message = error.message || t("import.error");
      setAiError(message);
      showErrorPopup(message);
    } finally {
      voiceBusy.current = false;
      setIsProcessing(false);
    }
  };

  const urlValid = !sourceUrl.trim() || isValidUrl(sourceUrl.trim());

  const handleImageSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (event) => {
      const base64 = event.target?.result as string;
      setImage(base64);
    };
    reader.readAsDataURL(file);
  };

  const removeImage = () => {
    setImage(null);
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
  };

  const [isSaving, setIsSaving] = useState(false);

  const handleAnalyze = async () => {
    if (busy.current || voiceBusy.current || isRecording) return;
    busy.current = true;
    await runAnalysis(context);
    busy.current = false;
  };

  // Saves directly; a step-time analysis is included only when it matches the current text.
  const handleSave = async () => {
    if (busy.current || voiceBusy.current || isRecording) return;
    setTried(true);
    setSaveError(null);
    if (fieldErrors.title || fieldErrors.ingredients || fieldErrors.steps || fieldErrors.prepTime) return;
    busy.current = true;
    setIsSaving(true);
    try {
      const saved = await createRecipe({
        title: title.trim(),
        ingredients: parsedIngredients.map(item => item.display),
        ingredientParts: parsedIngredients.map(({ display, ...part }) => part),
        steps: stepLines,
        ...metadata,
        ...(validAnalysis ? { stepAnalysis: validAnalysis } : {}),
        image: image || null,
        sourceUrl: sourceUrl.trim() && isValidUrl(sourceUrl.trim()) ? sourceUrl.trim() : null,
      }, true);
      if (forDish.dish && forDish.week) {
        await queryClient.invalidateQueries({ queryKey: ["/api/recipes"] });
        try {
          const plan = await fetchWeek(forDish.week);
          // Only while that dish is still there with no recipe; otherwise the recipe is saved and the Week is left as it is.
          if (plan.batches.some(b => b.id === forDish.dish && isNamed(b))) await saveWeek(forDish.week, swapBatch(plan, forDish.dish, saved.id));
        } catch (error) { console.error("Failed to put the recipe on the dish:", error); }
        setLocation(`/meals?week=${forDish.week}`);
        return;
      }
      setLocation(`/recipe/${saved.id}`);
    } catch (error) {
      console.error("Failed to save recipe:", error);
      if (validAnalysis) setAnalysis(null); // an expired analysis would fail again; the retry saves without it
      setSaveError(t("import.saveFailed"));
    } finally {
      busy.current = false;
      setIsSaving(false);
    }
  };

  return (
    <div className="min-h-screen bg-background">
      <PageContainer size="md" className="py-6 sm:py-10">
        <header className="page-header">
          <h1 className="page-title">{t("import.title")}</h1>
          <p className="page-subtitle">{t("import.subtitle")}</p>
        </header>

        <YouTubeImport />

        <fieldset disabled={isSaving} className="space-y-6">
          <div>
            <label className="block text-sm font-medium text-foreground mb-2">
              {t("import.photo")}
            </label>
            <input
              type="file"
              ref={fileInputRef}
              onChange={handleImageSelect}
              accept="image/*"
              capture="environment"
              className="hidden"
              data-testid="input-photo"
            />
            {image ? (
              <div className="relative inline-block">
                <img 
                  src={image} 
                  alt={t("import.recipePreview")} 
                  className="image-fade-in w-32 h-32 object-cover rounded-lg border hairline"
                  loading="lazy"
                  decoding="async"
                  sizes="128px"
                  onLoad={(e) => e.currentTarget.classList.add("image-loaded")}
                  data-testid="img-preview"
                />
                <button
                  onClick={removeImage}
                  aria-label={t("recipe.removePhoto")}
                  className="absolute -top-2 -right-2 w-11 h-11 bg-foreground text-background rounded-full flex items-center justify-center text-xs hover:bg-foreground/80"
                  data-testid="button-remove-photo"
                >
                  ×
                </button>
              </div>
            ) : (
              <button
                onClick={() => fileInputRef.current?.click()}
                className="w-full py-8 border-2 border-dashed border-foreground/20 rounded-lg flex flex-col items-center gap-2 text-muted-foreground hover:border-foreground/40 hover:text-foreground transition-colors"
                data-testid="button-add-photo"
              >
                <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
                  <rect x="3" y="5" width="18" height="14" rx="2"/>
                  <circle cx="8.5" cy="10.5" r="1.5"/>
                  <path d="M4 17l4-4 3 3 5-5 4 4"/>
                </svg>
                <span className="text-sm">{t("import.takePhoto")}</span>
              </button>
            )}
          </div>

          <div>
            <label className="block text-sm font-medium text-foreground mb-2">
              {t("import.sourceLink")}
            </label>
            <input
              type="url"
              value={sourceUrl}
              onChange={(e) => setSourceUrl(e.target.value)}
              placeholder={t("import.sourcePlaceholder")}
              className={`w-full px-4 py-3 text-sm border rounded-lg bg-background focus-ring-quiet ${!urlValid ? "border-red-300" : "hairline"}`}
              data-testid="input-source-url"
            />
            {!urlValid && (
              <p className="text-xs text-red-500 mt-1">{t("import.invalidUrl")}</p>
            )}
          </div>

          <div className="p-5 bg-background rounded-xl">
            <p className="text-xs uppercase tracking-wide text-muted-foreground mb-1">{t("import.voiceAi")}</p>
            <p className="text-sm font-medium text-foreground mb-1">{t("import.speakRecipe")}</p>
            <p className="text-xs text-muted-foreground mb-4">
              {t("import.voiceDesc")}
            </p>

            {!voiceSupported ? (
              <p className="text-xs text-muted-foreground">
                {!isSecureOrigin
                  ? "Voice transcription requires HTTPS (or localhost). Open the app using a secure URL."
                  : t("import.voiceNotSupported")}
              </p>
            ) : (
              <>
                <div className="flex flex-wrap gap-2 mb-3">
                  {!isRecording ? (
                    <button
                      onClick={startDictation}
                      disabled={isProcessing}
                      className="btn btn-secondary"
                      data-testid="button-start-dictation"
                    >
                      {t("import.startDictation")}
                    </button>
                  ) : (
                    <button
                      onClick={stopDictation}
                      className="px-4 py-2 min-h-11 text-sm rounded-full bg-red-500 text-white hover:bg-red-600"
                      data-testid="button-stop-dictation"
                    >
                      {t("import.stopDictation")}
                    </button>
                  )}

                  {voiceStatus === "ready" && (
                    <button
                      onClick={handleTranscribeAndFill}
                      disabled={isProcessing}
                      className="px-4 py-2 min-h-11 text-sm rounded-full bg-[#7A9E7E] text-white hover:bg-[#6B8E6F] disabled:opacity-50"
                      data-testid="button-transcribe"
                    >
                      {isProcessing ? t("import.aiThinking") : t("import.generateWithAi")}
                    </button>
                  )}
                </div>

                <p className="text-xs text-muted-foreground mb-2">
                  {voiceStatus === "idle" && t("import.tipDescribe")}
                  {voiceStatus === "recording" && t("import.listening")}
                  {voiceStatus === "ready" && !isProcessing && t("import.transcriptReady")}
                  {isProcessing && t("import.sendingToAi")}
                </p>

                {voiceError && (
                  <div className="mt-2 p-3 bg-red-50 rounded-lg border border-red-200">
                    <p className="text-xs text-red-600">{voiceError}</p>
                  </div>
                )}

                {aiError && (
                  <div className="mt-2 p-3 bg-red-50 rounded-lg border border-red-200">
                    <p className="text-xs text-red-600">{aiError}</p>
                  </div>
                )}

                {transcript && (
                  <div className="mt-3 p-3 bg-white rounded-lg border hairline">
                    <div className="flex items-start justify-between gap-2">
                      <p className="text-xs text-foreground flex-1">{transcript}</p>
                      <button
                        onClick={clearTranscript}
                        className="text-xs min-h-11 px-2 text-muted-foreground hover:text-foreground"
                        data-testid="button-clear-transcript"
                      >
                        {t("import.clear")}
                      </button>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>

          <section aria-labelledby="type-or-paste-heading" className="space-y-6" data-testid="type-or-paste">
            <h2 id="type-or-paste-heading" className="text-base font-semibold text-foreground">{t("import.typeOrPaste")}</h2>
            <div>
              <label htmlFor="import-title" className="block text-sm font-medium text-foreground mb-2">{t("import.titleLabel")}</label>
              <input dir="auto" id="import-title" type="text" value={title} onChange={(e) => setTitle(e.target.value)}
                placeholder={t("import.titlePlaceholder")} aria-invalid={fieldError("title") ? true : undefined}
                aria-describedby={fieldError("title") ? "import-title-error" : undefined}
                className={`w-full px-4 py-3 text-sm border rounded-lg bg-background focus-ring-quiet ${fieldError("title") ? "border-destructive" : "hairline"}`}
                data-testid="input-title" />
              {fieldError("title") && <p id="import-title-error" className="mt-1 text-xs text-destructive" data-testid="error-title">{fieldError("title")}</p>}
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              {(["prepTime", "cookTime"] as const).map(field => {
                const error = field === "prepTime" ? fieldError("prepTime") : null;
                return <div key={field}>
                  <label htmlFor={`import-${field}`} className="block text-sm font-medium text-foreground mb-2">{t(field === "prepTime" ? "import.prepLabel" : "import.cookLabel")}</label>
                  <input id={`import-${field}`} type="number" inputMode="numeric" min={0} max={10080} step={1} value={metadata[field] ?? ""}
                    onChange={e => { const v = e.target.value === "" ? null : Math.round(Number(e.target.value)); setMetadata(m => ({ ...m, [field]: v !== null && Number.isFinite(v) && v >= 0 && v <= 10080 ? v : null })); }}
                    aria-invalid={error ? true : undefined} aria-describedby={error ? `import-${field}-error` : undefined} required={field === "prepTime"}
                    className={`w-full px-4 py-3 text-sm border rounded-lg bg-background focus-ring-quiet ${error ? "border-destructive" : "hairline"}`}
                    data-testid={`input-${field}`} />
                  {error && <p id={`import-${field}-error`} className="mt-1 text-xs text-destructive" data-testid={`error-${field}`}>{error}</p>}
                </div>;
              })}
            </div>

            <div>
              <label htmlFor="import-ingredients" className="block text-sm font-medium text-foreground mb-1">{t("import.ingredientsLabel")}</label>
              <p id="import-ingredients-hint" className="mb-2 text-xs text-muted-foreground">{t("import.ingredientsHint")}</p>
              <textarea dir="auto" id="import-ingredients" value={ingredients} onChange={(e) => setIngredients(e.target.value)}
                placeholder={t("import.ingredientsPlaceholder")} rows={6} aria-invalid={fieldError("ingredients") ? true : undefined}
                aria-describedby={`import-ingredients-hint${fieldError("ingredients") ? " import-ingredients-error" : ""}`}
                className={`w-full px-4 py-3 text-sm border rounded-lg bg-background focus-ring-quiet resize-none ${fieldError("ingredients") ? "border-destructive" : "hairline"}`}
                data-testid="textarea-ingredients" />
              {fieldError("ingredients") && <p id="import-ingredients-error" className="mt-1 text-xs text-destructive" data-testid="error-ingredients">{fieldError("ingredients")}</p>}
              {parsedIngredients.length > 0 && (
                <div className="mt-3 rounded-lg bg-muted p-3" data-testid="ingredient-preview">
                  <p className="mb-2 text-xs font-medium text-muted-foreground">{t("import.preview")}</p>
                  {/* Lines the parser could not read are shown as written, in a quieter colour; fix them in the field above. */}
                  <ul className="space-y-1 text-sm">
                    {parsedIngredients.map((item, i) => (
                      <li key={i} dir="auto" data-testid="ingredient-preview-item" data-parsed={item.quantity !== null}
                        className={item.quantity === null ? "text-muted-foreground" : "text-foreground"}>{item.display}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>

            <div>
              <label htmlFor="import-steps" className="block text-sm font-medium text-foreground mb-1">{t("import.stepsLabel")}</label>
              <p id="import-steps-hint" className="mb-2 text-xs text-muted-foreground">{t("import.stepsHint")}</p>
              <textarea dir="auto" id="import-steps" value={steps} onChange={(e) => setSteps(e.target.value)}
                placeholder={t("import.stepsPlaceholder")} rows={8} aria-invalid={fieldError("steps") ? true : undefined}
                aria-describedby={`import-steps-hint${fieldError("steps") ? " import-steps-error" : ""}`}
                className={`w-full px-4 py-3 text-sm border rounded-lg bg-background focus-ring-quiet resize-none ${fieldError("steps") ? "border-destructive" : "hairline"}`}
                data-testid="textarea-steps" />
              {fieldError("steps") && <p id="import-steps-error" className="mt-1 text-xs text-destructive" data-testid="error-steps">{fieldError("steps")}</p>}
            </div>
          </section>

          {(aiEnabled || analyzing || analysisError || validAnalysis) && (
            <section className="rounded-xl border hairline p-4 space-y-4" aria-live="polite" data-testid="timing-review">
              <h2 className="text-sm font-medium">{t("timing.review")}</h2>
              {analyzing && <p role="status">{t("timing.analyzing")}</p>}
              {analysisError && <p role="alert" className="text-sm text-destructive">{analysisError} {t("timing.retry")}</p>}
              {validAnalysis ? <>
                <ol className="space-y-3">{validAnalysis.steps.map((step, i) => <li key={i} className="space-y-1 text-sm">
                  <p>{i + 1}. {step.text}</p><StepTiming duration={step} />
                </li>)}</ol>
                <AnalysisWarnings analysis={validAnalysis} />
              </> : aiEnabled && (
                <button type="button" onClick={handleAnalyze} disabled={isSaving || analyzing || isProcessing || isRecording}
                  className="btn btn-secondary w-full sm:w-auto" aria-busy={analyzing} data-testid="button-analyze">
                  {t("timing.analyze")}
                </button>
              )}
            </section>
          )}
          <div className="flex flex-col sm:flex-row sm:flex-wrap gap-3 pt-4">
            <button
              type="button"
              onClick={handleSave}
              disabled={guest || isSaving || analyzing || isProcessing || isRecording}
              className="btn btn-primary w-full sm:w-auto"
              aria-busy={isSaving}
              aria-describedby={guest ? "import-sign-in-note" : undefined}
              data-testid="button-save"
            >
              {isSaving ? t("import.saving") : t("import.saveRecipe")}
            </button>
            <button
              type="button"
              onClick={() => setLocation("/recipes")}
              className="btn btn-text w-full sm:w-auto"
              data-testid="button-back"
            >
              {t("import.back")}
            </button>
          </div>
          {saveError && <p role="alert" className="text-sm text-destructive" data-testid="save-error">{saveError}</p>}
        </fieldset>
        {guest && (
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <p id="import-sign-in-note" className="text-sm text-muted-foreground" data-testid="text-sign-in-to-import">{t("import.signInToImport")}</p>
            <button type="button" onClick={askToSignIn}
              className="btn btn-secondary" data-testid="button-sign-in-to-import">{accountCopy("submit")}</button>
          </div>
        )}

        <div className="card mt-12 p-5">
          <h2 className="mb-3 text-base font-semibold text-foreground">{t("import.howItWorks")}</h2>
          <ul className="space-y-2 text-sm text-muted-foreground">
            <li>{`• ${t("import.howIt1")}`}</li>
            <li>{`• ${t("import.howIt2")}`}</li>
            <li>{`• ${t("import.howIt3")}`}</li>
            <li>{`• ${t("import.howIt4")}`}</li>
          </ul>
        </div>
      </PageContainer>
    </div>
  );
}
