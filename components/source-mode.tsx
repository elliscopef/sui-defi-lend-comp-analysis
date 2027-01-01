"use client";

import { createContext, useContext, type ReactNode } from "react";

export type UiSourceMode = "live" | "replay";

const SourceModeContext = createContext<UiSourceMode>("live");

export function SourceModeProvider({ mode, children }: { mode: UiSourceMode; children: ReactNode }) {
  return <SourceModeContext.Provider value={mode}>{children}</SourceModeContext.Provider>;
}

export function useSourceMode(): UiSourceMode {
  return useContext(SourceModeContext);
}

export function replaySafeText(text: string, mode: UiSourceMode): string {
  return mode === "replay" ? text.replaceAll("Live", "Replay") : text;
}
