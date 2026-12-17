"use client";

import { create } from "zustand";
import type { ExerciseId } from "@motioncoach/motion-engine";
import { getSetting, setSetting } from "./offline/db";
import type { RuleOverrides } from "./rules";

export type Language = "pt-BR" | "en";
export type ThemeChoice = "system" | "light" | "dark";

export interface Preferences {
  language: Language;
  speechEnabled: boolean;
  voiceURI: string | null;
  defaultFacing: "user" | "environment";
  mirrorFront: boolean;
  diagnostics: boolean;
  theme: ThemeChoice;
  saveCalibration: boolean;
  ruleOverrides: Partial<Record<ExerciseId, RuleOverrides>>;
}

export const DEFAULT_PREFERENCES: Preferences = {
  language: "pt-BR",
  speechEnabled: false,
  voiceURI: null,
  defaultFacing: "user",
  mirrorFront: true,
  diagnostics: false,
  theme: "system",
  saveCalibration: false,
  ruleOverrides: {},
};

interface SettingsState extends Preferences {
  hydrated: boolean;
  hydrate: () => Promise<void>;
  update: (partial: Partial<Preferences>) => Promise<void>;
  resetLocalState: () => void;
}

export const useSettingsStore = create<SettingsState>((set, get) => ({
  ...DEFAULT_PREFERENCES,
  hydrated: false,
  hydrate: async () => {
    try {
      const stored = await getSetting<Partial<Preferences> | null>("preferences", null);
      if (stored && typeof stored === "object") {
        set({ ...DEFAULT_PREFERENCES, ...stored, hydrated: true });
      } else {
        set({ hydrated: true });
      }
    } catch {
      set({ hydrated: true });
    }
  },
  update: async (partial) => {
    const next = { ...pick(get()), ...partial };
    set(partial);
    try {
      await setSetting("preferences", next);
    } catch {
      // Local preferences still apply for this session.
    }
  },
  resetLocalState: () => set({ ...DEFAULT_PREFERENCES, hydrated: false }),
}));

function pick(state: SettingsState): Preferences {
  return {
    language: state.language,
    speechEnabled: state.speechEnabled,
    voiceURI: state.voiceURI,
    defaultFacing: state.defaultFacing,
    mirrorFront: state.mirrorFront,
    diagnostics: state.diagnostics,
    theme: state.theme,
    saveCalibration: state.saveCalibration,
    ruleOverrides: state.ruleOverrides ?? {},
  };
}
