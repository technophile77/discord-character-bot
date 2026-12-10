import { readFile } from "node:fs/promises";
import { achilles } from "./achilles.js";
import { carmilla } from "./carmilla.js";
import { dracula } from "./dracula.js";
import { holmes } from "./holmes.js";
import { poe } from "./poe.js";
import { PresetSource } from "./types.js";

export type { Preset, PresetSource } from "./types.js";

export const PRESETS = { achilles, dracula, holmes, carmilla, poe } as const;
export type PresetId = keyof typeof PRESETS;

/** The repository's ./sources folder, which holds the bundled public-domain texts. */
export const SOURCES_DIR = new URL("../../sources/", import.meta.url);

/** Read a bundled source text, or download one that is not bundled. */
export async function loadPresetSource(s: PresetSource, fetchText: (url: string) => Promise<string>): Promise<string> {
  if ("file" in s) return readFile(new URL(s.file, SOURCES_DIR), "utf8");
  return fetchText(s.url);
}
