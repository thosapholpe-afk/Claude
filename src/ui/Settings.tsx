/** Settings: which optional tools the editor shows, plus simulation and appearance options. */
import { Moon, Sun, Volume2, VolumeX } from "lucide-react";
import { useState } from "react";
import { isMuted, setMuted } from "../lib/audio";
import { EVERYTHING, MINIMAL, type Prefs } from "../lib/prefs";
import { useStudio } from "../store";
import { Modal } from "./Modals";

const GROUPS: { title: string; items: { key: keyof Prefs; label: string; hint: string }[] }[] = [
  {
    title: "Tools",
    items: [
      { key: "stimuli", label: "Stimuli", hint: "Environment and scenarios: fire, flood, day / night, vibration…" },
      { key: "mqtt", label: "MQTT", hint: "Broker settings and the message log for IoT projects" },
      { key: "caseDesigner", label: "Enclosure designer", hint: "3D-printable case around the board (STL)" },
      { key: "drawing", label: "Drawing sheet", hint: "Dimensioned drawing of the board and parts" },
    ],
  },
  {
    title: "Analysis",
    items: [
      { key: "spectrum", label: "Spectrum (FFT)", hint: "Frequency view in the plotter" },
      { key: "historian", label: "Historian", hint: "Save runs, compare with a baseline, statistics table" },
      { key: "diagnostics", label: "Diagnostics tab", hint: "Problems always show in the status bar; this adds the full list as a tab" },
    ],
  },
  {
    title: "Interface",
    items: [
      { key: "commandBar", label: "Command bar", hint: "Type “GP10 -> LED1” in the top bar to wire" },
      { key: "buildCost", label: "Build cost", hint: "Estimated parts cost in the status bar" },
    ],
  },
];

function Switch({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  return <button type="button" role="switch" aria-checked={on} aria-label={label} className={`sw ${on ? "on" : ""}`} onClick={() => onChange(!on)} />;
}

export function SettingsModal() {
  const prefs = useStudio((s) => s.prefs);
  const theme = useStudio((s) => s.theme);
  const speed = useStudio((s) => s.sim.speed);
  const wireColor = useStudio((s) => s.wireColor);
  const st = useStudio.getState();
  const [muted, setM] = useState(isMuted());
  const close = () => st.set("modal", null);
  const minimal = (Object.keys(MINIMAL) as (keyof Prefs)[]).every((k) => prefs[k] === MINIMAL[k]);
  return (
    <Modal title="Settings" onClose={close}>
      <div className="settings">
        {GROUPS.map((g) => (
          <section key={g.title}>
            <h3>{g.title}</h3>
            {g.items.map((it) => (
              <div key={it.key} className="set-row">
                <span>
                  <b>{it.label}</b>
                  <small>{it.hint}</small>
                </span>
                <Switch on={prefs[it.key]} onChange={(v) => st.setPref(it.key, v)} label={it.label} />
              </div>
            ))}
          </section>
        ))}
        <section>
          <h3>Simulation</h3>
          <div className="set-row">
            <span>
              <b>Speed</b>
              <small>How fast simulated time runs</small>
            </span>
            <select value={speed} onChange={(e) => st.setSpeed(Number(e.target.value))} aria-label="Simulation speed">
              {[0.25, 0.5, 1, 2, 4].map((s) => (
                <option key={s} value={s}>
                  {s}×
                </option>
              ))}
            </select>
          </div>
          <div className="set-row">
            <span>
              <b>New wire colour</b>
              <small>Auto picks red for power, black for ground</small>
            </span>
            <select value={wireColor ?? ""} onChange={(e) => st.set("wireColor", e.target.value || null)} aria-label="Wire colour">
              <option value="">Auto</option>
              <option value="#ef3b36">Red</option>
              <option value="#2b2f33">Black</option>
              <option value="#ff9f1c">Orange</option>
              <option value="#ffd23f">Yellow</option>
              <option value="#3ddc97">Green</option>
              <option value="#2ec4ff">Blue</option>
              <option value="#b388ff">Purple</option>
              <option value="#f4f4f4">White</option>
            </select>
          </div>
          <div className="set-row">
            <span>
              <b>Sounds</b>
              <small>Clicks, relays, motors and sensors</small>
            </span>
            <button
              type="button"
              className="btn sm ghost"
              onClick={() => {
                setMuted(!muted);
                setM(!muted);
              }}
            >
              {muted ? <VolumeX size={14} /> : <Volume2 size={14} />} {muted ? "Off" : "On"}
            </button>
          </div>
          <div className="set-row">
            <span>
              <b>Theme</b>
            </span>
            <div className="seg">
              {(["dark", "light"] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  className={theme === t ? "on" : ""}
                  onClick={() => {
                    st.set("theme", t);
                    try {
                      localStorage.setItem("tconnect.theme", t);
                    } catch {
                      /* ignore */
                    }
                  }}
                >
                  {t === "dark" ? <Moon size={13} /> : <Sun size={13} />} {t === "dark" ? "Dark" : "Light"}
                </button>
              ))}
            </div>
          </div>
        </section>
        <footer className="set-foot">
          <button type="button" className="btn ghost" disabled={minimal} onClick={() => st.setPrefs({ ...MINIMAL })}>
            Minimal
          </button>
          <button type="button" className="btn ghost" onClick={() => st.setPrefs({ ...EVERYTHING })}>
            Show everything
          </button>
          <span className="spacer" />
          <button type="button" className="btn primary" onClick={close}>
            Done
          </button>
        </footer>
      </div>
    </Modal>
  );
}
