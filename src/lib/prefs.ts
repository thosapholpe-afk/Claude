/** Which optional tools the editor shows. Kept in this browser; the defaults keep the workspace minimal. */
export interface Prefs {
  /** Environment & scenario stimuli panel (fire, flood, day/night …). */
  stimuli: boolean;
  /** MQTT broker panel and message log. */
  mqtt: boolean;
  /** Frequency spectrum (FFT) in the plotter. */
  spectrum: boolean;
  /** Save runs, compare against a baseline, statistics table. */
  historian: boolean;
  /** Diagnostics tab in the bottom panel (problems still show in the status bar). */
  diagnostics: boolean;
  /** 3D-printable enclosure designer. */
  caseDesigner: boolean;
  /** Dimensioned drawing sheet. */
  drawing: boolean;
  /** "GP10 -> LED1" command bar in the top bar. */
  commandBar: boolean;
  /** Estimated build cost in the status bar. */
  buildCost: boolean;
}

export const MINIMAL: Prefs = {
  stimuli: true,
  mqtt: false,
  spectrum: false,
  historian: false,
  diagnostics: false,
  caseDesigner: false,
  drawing: false,
  commandBar: false,
  buildCost: false,
};

export const EVERYTHING: Prefs = Object.fromEntries(Object.keys(MINIMAL).map((k) => [k, true])) as unknown as Prefs;

const KEY = "tconnect.prefs";

export function loadPrefs(): Prefs {
  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem(KEY) : null;
    if (raw) return { ...MINIMAL, ...(JSON.parse(raw) as Partial<Prefs>) };
  } catch {
    /* ignore */
  }
  return { ...MINIMAL };
}

export function savePrefs(p: Prefs) {
  try {
    localStorage.setItem(KEY, JSON.stringify(p));
  } catch {
    /* ignore */
  }
}
