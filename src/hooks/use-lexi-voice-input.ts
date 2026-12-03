"use client";

import { useCallback, useEffect, useRef, useState } from "react";

type BrowserSpeechRecognitionEvent = {
  resultIndex: number;
  results: ArrayLike<
    ArrayLike<{ transcript: string }> & { isFinal?: boolean }
  >;
};

type BrowserSpeechRecognition = {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  maxAlternatives: number;
  onresult: ((event: BrowserSpeechRecognitionEvent) => void) | null;
  onend: (() => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
};

type BrowserSpeechRecognitionConstructor = new () => BrowserSpeechRecognition;

function getSpeechRecognitionConstructor(): BrowserSpeechRecognitionConstructor | null {
  if (typeof window === "undefined") return null;
  const speechWindow = window as typeof window & {
    SpeechRecognition?: BrowserSpeechRecognitionConstructor;
    webkitSpeechRecognition?: BrowserSpeechRecognitionConstructor;
  };
  return speechWindow.SpeechRecognition ?? speechWindow.webkitSpeechRecognition ?? null;
}

export type LexiVoiceInputStatus =
  | "unsupported"
  | "idle"
  | "listening"
  | "error";

/**
 * Browser speech-to-text for Lexi chat. Toggles listen; appends finals into the
 * composer via onTranscript. Interim text is optional for live preview.
 */
export function useLexiVoiceInput(options: {
  onTranscript: (text: string) => void;
  onInterim?: (text: string) => void;
  lang?: string;
  enabled?: boolean;
}) {
  const { onTranscript, onInterim, lang = "en-US", enabled = true } = options;
  const [status, setStatus] = useState<LexiVoiceInputStatus>("idle");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const recognitionRef = useRef<BrowserSpeechRecognition | null>(null);
  const wantListenRef = useRef(false);
  const onTranscriptRef = useRef(onTranscript);
  const onInterimRef = useRef(onInterim);

  useEffect(() => {
    onTranscriptRef.current = onTranscript;
  }, [onTranscript]);
  useEffect(() => {
    onInterimRef.current = onInterim;
  }, [onInterim]);

  useEffect(() => {
    if (!enabled) {
      wantListenRef.current = false;
      const recognition = recognitionRef.current;
      recognitionRef.current = null;
      if (recognition) {
        try {
          recognition.onresult = null;
          recognition.onend = null;
          recognition.onerror = null;
          recognition.abort();
        } catch {
          // ignore
        }
      }
      onInterimRef.current?.("");
      if (!getSpeechRecognitionConstructor()) {
        setStatus("unsupported");
      } else {
        setStatus("idle");
      }
      return;
    }
    if (!getSpeechRecognitionConstructor()) {
      setStatus("unsupported");
      return;
    }
    setStatus((prev) => (prev === "unsupported" ? "idle" : prev));
  }, [enabled]);

  const stop = useCallback(() => {
    wantListenRef.current = false;
    const recognition = recognitionRef.current;
    recognitionRef.current = null;
    if (recognition) {
      try {
        recognition.onresult = null;
        recognition.onend = null;
        recognition.onerror = null;
        recognition.stop();
      } catch {
        try {
          recognition.abort();
        } catch {
          // ignore
        }
      }
    }
    setStatus((prev) => (prev === "unsupported" ? prev : "idle"));
    onInterimRef.current?.("");
  }, []);

  useEffect(() => () => stop(), [stop]);

  const start = useCallback(() => {
    if (!enabled) return;
    const Recognition = getSpeechRecognitionConstructor();
    if (!Recognition) {
      setStatus("unsupported");
      setErrorMessage("Voice input is not supported in this browser.");
      return;
    }

    stop();
    wantListenRef.current = true;
    setErrorMessage(null);

    const recognition = new Recognition();
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = lang;
    recognition.maxAlternatives = 1;

    recognition.onresult = (event) => {
      let interim = "";
      let finals = "";
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const result = event.results[i];
        if (!result?.[0]?.transcript) continue;
        const piece = String(result[0].transcript || "");
        if (result.isFinal) {
          finals += piece;
        } else {
          interim += piece;
        }
      }
      if (finals.trim()) {
        onTranscriptRef.current(finals.trim());
      }
      onInterimRef.current?.(interim.trim());
    };

    recognition.onerror = (event) => {
      const code = String(event.error || "");
      if (code === "aborted" || code === "no-speech") return;
      wantListenRef.current = false;
      setStatus("error");
      setErrorMessage(
        code === "not-allowed"
          ? "Microphone permission denied."
          : "Voice input stopped. Try again."
      );
      onInterimRef.current?.("");
    };

    recognition.onend = () => {
      if (!wantListenRef.current) {
        setStatus((prev) => (prev === "unsupported" ? prev : "idle"));
        onInterimRef.current?.("");
        return;
      }
      // Chrome ends after a pause; restart while user still wants listening.
      window.setTimeout(() => {
        if (!wantListenRef.current || recognitionRef.current !== recognition) {
          return;
        }
        try {
          recognition.start();
          setStatus("listening");
        } catch {
          wantListenRef.current = false;
          setStatus("idle");
        }
      }, 200);
    };

    recognitionRef.current = recognition;
    try {
      recognition.start();
      setStatus("listening");
    } catch {
      recognitionRef.current = null;
      wantListenRef.current = false;
      setStatus("error");
      setErrorMessage("Could not start microphone. Try again.");
    }
  }, [enabled, lang, stop]);

  const toggle = useCallback(() => {
    if (status === "listening") {
      stop();
      return;
    }
    start();
  }, [start, status, stop]);

  return {
    supported: status !== "unsupported",
    listening: status === "listening",
    status,
    errorMessage,
    start,
    stop,
    toggle,
  };
}
