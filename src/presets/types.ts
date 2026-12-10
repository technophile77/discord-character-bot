/** Where a preset's source text comes from: a file bundled in ./sources, or a download. */
export type PresetSource = { name: string; file: string } | { name: string; url: string };

export interface Preset {
  id: string;
  name: string;
  /** Where the six-line fields come from, shown in /character preset. */
  sources: PresetSource[];
  who: string;
  voice: string;
  never: string;
  source: string;
  ask: string;
  /** Exact strings that must appear in the source texts. */
  quotations: string[];
}
