import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DecisionInspector, type InspectorTab } from "./components/DecisionInspector";
import { PlaybackBar } from "./components/PlaybackBar";
import { FourColorContext } from "./components/PlayingCard";
import { PokerTable } from "./components/PokerTable";
import { TopBar } from "./components/TopBar";
import { buildReplay, matchesFilter, parseNdjson, type Replay } from "./replay";
import { seatDisplay } from "./seatInfo";
import type { HandFilter, NameMode, PokerEvent, RunSummary } from "./types";

interface Pos {
  h: number;
  s: number;
}

/** Base dwell per step kind at 1×, in ms. */
const DWELL = { hand_start: 1000, deal: 1100, turn: 1500, hand_end: 2600 } as const;

function readHash() {
  const q = new URLSearchParams(location.hash.slice(1));
  const num = (k: string) => (q.has(k) ? Number(q.get(k)) : null);
  return { run: q.get("run"), hand: num("hand"), step: num("step") };
}

function useStored<T>(key: string, initial: T): [T, (v: T) => void] {
  const [v, setV] = useState<T>(() => {
    try {
      const raw = localStorage.getItem(key);
      return raw == null ? initial : (JSON.parse(raw) as T);
    } catch {
      return initial;
    }
  });
  const set = useCallback(
    (next: T) => {
      setV(next);
      try { localStorage.setItem(key, JSON.stringify(next)); } catch { /* private mode */ }
    },
    [key],
  );
  return [v, set];
}

export default function App() {
  const initialHash = useRef(readHash());
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [runsLoaded, setRunsLoaded] = useState(false);
  const [runId, setRunId] = useState<string | null>(initialHash.current.run);
  const [fileName, setFileName] = useState<string | null>(null);
  const [replay, setReplay] = useState<Replay | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [pos, setPos] = useState<Pos>({ h: 0, s: 0 });

  const [filter, setFilter] = useState<HandFilter>("all");
  const [nameMode, setNameMode] = useStored<NameMode>("pv.names", "anon");
  const [fourColor, setFourColor] = useStored<boolean>("pv.fourColor", true);
  const [speed, setSpeed] = useStored<number>("pv.speed", 1);
  const [autoNextHand, setAutoNextHand] = useStored<boolean>("pv.autoNext", true);
  const [pov, setPov] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const [tab, setTab] = useState<InspectorTab>("thought");
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  // --- data loading -----------------------------------------------------------

  const loadRuns = useCallback(async () => {
    try {
      const res = await fetch("/api/runs");
      const list: RunSummary[] = res.ok ? await res.json() : [];
      setRuns(list);
      setRunId((cur) => cur ?? list[0]?.runId ?? null);
    } catch {
      setRuns([]);
    } finally {
      setRunsLoaded(true);
    }
  }, []);

  useEffect(() => {
    loadRuns();
  }, [loadRuns]);

  const applyEvents = useCallback((events: PokerEvent[]) => {
    const r = buildReplay(events);
    if (!r.hands.length) throw new Error("No hands found in this file.");
    setReplay(r);
    const want = initialHash.current;
    initialHash.current = { run: null, hand: null, step: null };
    const h = want.hand != null ? r.hands.findIndex((x) => x.handNumber === want.hand) : -1;
    if (h >= 0) setPos({ h, s: Math.min(Math.max(0, want.step ?? 0), r.hands[h].steps.length - 1) });
    else setPos({ h: 0, s: 0 });
    setPlaying(false);
    setError(null);
  }, []);

  useEffect(() => {
    if (!runId) return;
    let cancelled = false;
    setLoading(true);
    fetch(`/api/runs/${encodeURIComponent(runId)}/events`)
      .then(async (res) => {
        if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? `HTTP ${res.status}`);
        return res.json() as Promise<PokerEvent[]>;
      })
      .then((events) => {
        if (cancelled) return;
        setFileName(null);
        applyEvents(events);
      })
      .catch((e) => !cancelled && setError(`Could not load run ${runId}: ${e.message ?? e}`))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [runId, applyEvents]);

  const openFile = useCallback(
    async (file: File) => {
      try {
        const events = parseNdjson(await file.text());
        setRunId(null);
        setFileName(file.name);
        applyEvents(events);
      } catch (e) {
        setError(`Could not read ${file.name}: ${(e as Error).message}`);
      }
    },
    [applyEvents],
  );

  // --- navigation -------------------------------------------------------------

  const filtered = useMemo(
    () => (replay ? replay.hands.filter((h) => matchesFilter(h, filter)).map((h) => h.index) : []),
    [replay, filter],
  );
  const hand = replay?.hands[pos.h] ?? null;
  const step = hand?.steps[Math.min(pos.s, hand.steps.length - 1)] ?? null;

  const neighbourHand = useCallback(
    (dir: 1 | -1): number | null => {
      if (dir > 0) return filtered.find((i) => i > pos.h) ?? null;
      for (let k = filtered.length - 1; k >= 0; k--) if (filtered[k] < pos.h) return filtered[k];
      return null;
    },
    [filtered, pos.h],
  );
  const prevHand = neighbourHand(-1);
  const nextHand = neighbourHand(1);

  const seek = useCallback(
    (s: number) => {
      if (!replay || !hand) return;
      if (s < 0) {
        if (prevHand != null) setPos({ h: prevHand, s: replay.hands[prevHand].steps.length - 1 });
      } else if (s >= hand.steps.length) {
        if (nextHand != null) setPos({ h: nextHand, s: 0 });
      } else setPos({ h: pos.h, s });
    },
    [replay, hand, pos.h, prevHand, nextHand],
  );

  const goHand = useCallback((h: number | null) => {
    if (h != null) setPos({ h, s: 0 });
  }, []);

  useEffect(() => {
    if (filtered.length && !filtered.includes(pos.h)) setPos({ h: filtered[0], s: 0 });
    // Only re-anchor when the filter changes, not on every hand move.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filter, replay]);

  const togglePlay = useCallback(() => {
    if (!hand) return;
    if (!playing && pos.s >= hand.steps.length - 1) {
      if (nextHand != null) setPos({ h: nextHand, s: 0 });
      else setPos({ h: pos.h, s: 0 });
    }
    setPlaying(!playing);
  }, [hand, playing, pos, nextHand]);

  // Autoplay: one timer per step.
  useEffect(() => {
    if (!playing || !hand || !step) return;
    const t = setTimeout(() => {
      if (pos.s < hand.steps.length - 1) setPos({ h: pos.h, s: pos.s + 1 });
      else if (autoNextHand && nextHand != null) setPos({ h: nextHand, s: 0 });
      else setPlaying(false);
    }, DWELL[step.kind] / speed);
    return () => clearTimeout(t);
  }, [playing, hand, step, pos, speed, autoNextHand, nextHand]);

  // Keyboard.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest("input, textarea, select") || e.metaKey || e.ctrlKey || e.altKey) return;
      switch (e.key) {
        case "ArrowRight": e.preventDefault(); seek(pos.s + 1); break;
        case "ArrowLeft": e.preventDefault(); seek(pos.s - 1); break;
        case " ": e.preventDefault(); togglePlay(); break;
        case "]": goHand(nextHand); break;
        case "[": goHand(prevHand); break;
        case "Home": seek(0); break;
        case "End": if (hand) seek(hand.steps.length - 1); break;
        case "Escape": setPov(null); break;
        default: return;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [seek, togglePlay, goHand, nextHand, prevHand, pos.s, hand]);

  // Shareable location.
  useEffect(() => {
    if (!hand) return;
    const q = new URLSearchParams();
    if (runId) q.set("run", runId);
    q.set("hand", String(hand.handNumber));
    q.set("step", String(pos.s));
    history.replaceState(null, "", `#${q.toString()}`);
  }, [runId, hand, pos.s]);

  // Follow pasted / edited links (our own replaceState doesn't fire this).
  useEffect(() => {
    const onHash = () => {
      const want = readHash();
      if (want.run && want.run !== runId) {
        initialHash.current = want;
        setRunId(want.run);
      } else if (replay && want.hand != null) {
        const h = replay.hands.findIndex((x) => x.handNumber === want.hand);
        if (h >= 0) setPos({ h, s: Math.min(Math.max(0, want.step ?? 0), replay.hands[h].steps.length - 1) });
      }
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, [runId, replay]);

  // Window-wide drag & drop of .jsonl files.
  useEffect(() => {
    const over = (e: DragEvent) => {
      if (!e.dataTransfer?.types.includes("Files")) return;
      e.preventDefault();
      setDragging(true);
    };
    const leave = (e: DragEvent) => {
      if (e.relatedTarget == null) setDragging(false);
    };
    const drop = (e: DragEvent) => {
      e.preventDefault();
      setDragging(false);
      const f = e.dataTransfer?.files?.[0];
      if (f) openFile(f);
    };
    window.addEventListener("dragover", over);
    window.addEventListener("dragleave", leave);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragover", over);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("drop", drop);
    };
  }, [openFile]);

  // --- render -------------------------------------------------------------------

  return (
    <FourColorContext.Provider value={fourColor}>
      <div className="app">
        <TopBar
          runs={runs}
          runId={runId}
          fileName={fileName}
          onRun={(id) => setRunId(id)}
          onReload={loadRuns}
          onOpenFile={() => fileInput.current?.click()}
          replay={replay}
          hand={hand}
          filtered={filtered}
          onHand={(h) => goHand(h)}
          onPrevHand={() => goHand(prevHand)}
          onNextHand={() => goHand(nextHand)}
          canPrevHand={prevHand != null}
          canNextHand={nextHand != null}
          filter={filter}
          onFilter={setFilter}
          nameMode={nameMode}
          onNameMode={setNameMode}
          pov={pov}
          onPov={setPov}
          fourColor={fourColor}
          onFourColor={setFourColor}
        />
        <input
          ref={fileInput}
          type="file"
          accept=".jsonl,.ndjson,.json,application/x-ndjson"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) openFile(f);
            e.target.value = "";
          }}
        />

        {replay && hand && step ? (
          <main className="workspace">
            <section className="stage">
              <PokerTable
                replay={replay}
                hand={hand}
                step={step}
                nameMode={nameMode}
                pov={pov}
                onSeatClick={(seat) => setPov(pov === seat ? null : seat)}
              />
              <PlaybackBar
                hand={hand}
                stepIdx={pos.s}
                onSeek={seek}
                playing={playing}
                onTogglePlay={togglePlay}
                speed={speed}
                onSpeed={setSpeed}
                autoNextHand={autoNextHand}
                onAutoNextHand={setAutoNextHand}
                onPrevHand={() => goHand(prevHand)}
                onNextHand={() => goHand(nextHand)}
                canPrevHand={prevHand != null}
                canNextHand={nextHand != null}
                seatLabel={(s) => seatDisplay(replay, s, nameMode).name}
              />
            </section>
            <DecisionInspector
              replay={replay}
              hand={hand}
              step={step}
              stepIdx={pos.s}
              nameMode={nameMode}
              pov={pov}
              tab={tab}
              onTab={setTab}
              onJump={(s) => setPos({ h: pos.h, s })}
              onJumpToHandStep={(h, s) => setPos({ h, s })}
            />
          </main>
        ) : (
          <main className="empty">
            <div className="empty-card">
              {loading || !runsLoaded ? (
                <p className="muted">Loading…</p>
              ) : (
                <>
                  <h1>{runs.length ? "Select a run" : "No runs found"}</h1>
                  <p className="muted">
                    {runs.length ? (
                      "Pick a run from the menu above."
                    ) : (
                      <>
                        Nothing in <code>../runs/</code> yet. Drop an <code>events.jsonl</code> anywhere on this page, or open one.
                      </>
                    )}
                  </p>
                  <button type="button" className="btn" onClick={() => fileInput.current?.click()}>
                    Open events.jsonl…
                  </button>
                </>
              )}
              {error && <p className="error">{error}</p>}
            </div>
          </main>
        )}
        {error && replay && (
          <div className="toast" onClick={() => setError(null)}>
            {error}
          </div>
        )}
        {dragging && <div className="drop-overlay">Drop events.jsonl to load</div>}
      </div>
    </FourColorContext.Provider>
  );
}
