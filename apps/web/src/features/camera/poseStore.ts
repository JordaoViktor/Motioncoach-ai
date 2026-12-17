"use client";

import { create } from "zustand";
import type { PoseLandmark } from "./constants";

interface PoseFrameState {
  landmarks: PoseLandmark[] | null;
  width: number;
  height: number;
  frameId: number;
  updatedAt: number;
  setFrame: (frame: {
    landmarks: PoseLandmark[] | null;
    width: number;
    height: number;
    frameId: number;
  }) => void;
  clear: () => void;
}

export const usePoseFrameStore = create<PoseFrameState>((set) => ({
  landmarks: null,
  width: 0,
  height: 0,
  frameId: 0,
  updatedAt: 0,
  setFrame: (frame) => set({ ...frame, updatedAt: Date.now() }),
  clear: () => set({ landmarks: null, width: 0, height: 0, frameId: 0, updatedAt: 0 }),
}));
