"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useSettingsStore } from "@/lib/settings";

export interface SpeechController {
  supported: boolean;
  prime: () => void;
  speak: (text: string, options?: { interrupt?: boolean }) => void;
  cancel: () => void;
}

/**
 * Browser SpeechSynthesis wrapper. Optional spoken cues only; never uses microphone.
 * Queue is bounded; cancels on pause/exit.
 */
export function useSpeech(): SpeechController {
  const enabled = useSettingsStore((s) => s.speechEnabled);
  const language = useSettingsStore((s) => s.language);
  const voiceURI = useSettingsStore((s) => s.voiceURI);
  const queueRef = useRef(0);
  const voicesRef = useRef<SpeechSynthesisVoice[]>([]);
  const [supported, setSupported] = useState(false);

  useEffect(() => {
    setSupported(
      typeof window !== "undefined" &&
        "speechSynthesis" in window &&
        typeof window.SpeechSynthesisUtterance !== "undefined",
    );
  }, []);

  useEffect(() => {
    if (!supported) return;
    const load = () => {
      try {
        voicesRef.current = window.speechSynthesis.getVoices();
      } catch {
        voicesRef.current = [];
      }
    };
    load();
    window.speechSynthesis.addEventListener("voiceschanged", load);
    return () => {
      window.speechSynthesis.removeEventListener("voiceschanged", load);
    };
  }, [supported]);

  const cancel = useCallback(() => {
    queueRef.current = 0;
    if (!supported) return;
    try {
      window.speechSynthesis.cancel();
    } catch {
      // ignore
    }
  }, [supported]);

  const speak = useCallback(
    (text: string, options: { interrupt?: boolean } = {}) => {
      if (!enabled || !supported || !text) return;
      try {
        const synth = window.speechSynthesis;
        if (options.interrupt) {
          synth.cancel();
          queueRef.current = 0;
        }
        if (queueRef.current >= 2) return; // bounded speech queue
        const utterance = new window.SpeechSynthesisUtterance(text);
        const lang = language === "en" ? "en-US" : "pt-BR";
        utterance.lang = lang;
        utterance.rate = 1;
        utterance.pitch = 1;
        const voices = voicesRef.current.length
          ? voicesRef.current
          : synth.getVoices();
        const chosen =
          (voiceURI && voices.find((v) => v.voiceURI === voiceURI)) ||
          voices.find((v) => v.lang.toLowerCase().startsWith(lang.toLowerCase()));
        if (chosen) utterance.voice = chosen;
        queueRef.current += 1;
        utterance.onend = () => {
          queueRef.current = Math.max(0, queueRef.current - 1);
        };
        utterance.onerror = () => {
          queueRef.current = Math.max(0, queueRef.current - 1);
        };
        synth.speak(utterance);
      } catch {
        // Speech failure is non-fatal; visual feedback always remains.
      }
    },
    [enabled, language, supported, voiceURI],
  );

  const prime = useCallback(() => {
    if (!enabled || !supported) return;
    try {
      // Unlock speech synthesis inside a user gesture (iOS/Safari).
      const utterance = new window.SpeechSynthesisUtterance(" ");
      utterance.volume = 0;
      utterance.lang = language === "en" ? "en-US" : "pt-BR";
      window.speechSynthesis.speak(utterance);
    } catch {
      // ignore
    }
  }, [enabled, language, supported]);

  useEffect(() => {
    if (!enabled) cancel();
  }, [enabled, cancel]);

  useEffect(() => {
    return () => {
      cancel();
    };
  }, [cancel]);

  return { supported, prime, speak, cancel };
}
