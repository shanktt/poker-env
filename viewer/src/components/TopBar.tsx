import type { HandReplay, Replay } from "../replay";
import { matchesFilter } from "../replay";
import { seatDisplay } from "../seatInfo";
import type { HandFilter, NameMode, RunSummary } from "../types";

const FILTERS: Array<[HandFilter, string]> = [
  ["all", "All"],
  ["showdown", "Showdowns"],
  ["allin", "All-ins"],
  ["bigpot", "Big pots"],
  ["bash", "Bash used"],
];

interface Props {
  runs: RunSummary[];
  runId: string | null;
  fileName: string | null;
  onRun: (id: string) => void;
  onReload: () => void;
  onOpenFile: () => void;
  replay: Replay | null;
  hand: HandReplay | null;
  filtered: number[];
  onHand: (idx: number) => void;
  onPrevHand: () => void;
  onNextHand: () => void;
  canPrevHand: boolean;
  canNextHand: boolean;
  filter: HandFilter;
  onFilter: (f: HandFilter) => void;
  nameMode: NameMode;
  onNameMode: (m: NameMode) => void;
  pov: number | null;
  onPov: (p: number | null) => void;
  fourColor: boolean;
  onFourColor: (v: boolean) => void;
}

function runLabel(r: RunSummary): string {
  const d = new Date(r.startedAt);
  const when = isNaN(d.getTime())
    ? ""
    : d.toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
  return `${r.runId}  ·  ${when}  ·  ${r.handsPlayed} hands${r.completedAt ? "" : "  ·  live"}`;
}

export function TopBar(p: Props) {
  const { replay, hand } = p;
  const total = replay?.hands.length ?? 0;
  return (
    <header className="topbar">
      <div className="tb-group">
        <span className="brand">Replay</span>
        <select
          className="select run-select"
          value={p.runId ?? (p.fileName ? "__file" : "")}
          onChange={(e) => e.target.value !== "__file" && p.onRun(e.target.value)}
          title="Run"
        >
          {!p.runs.length && !p.fileName && <option value="">No runs</option>}
          {p.fileName && <option value="__file">{p.fileName} (local file)</option>}
          {p.runs.map((r) => (
            <option key={r.runId} value={r.runId}>
              {runLabel(r)}
            </option>
          ))}
        </select>
        <button type="button" className="btn btn-quiet" onClick={p.onReload} title="Rescan ../runs">
          Reload
        </button>
        <button type="button" className="btn btn-quiet" onClick={p.onOpenFile} title="Open a local events.jsonl">
          Open…
        </button>
      </div>

      {replay && hand && (
        <div className="tb-group">
          <span className="tb-div" />
          <button type="button" className="btn btn-icon" onClick={p.onPrevHand} disabled={!p.canPrevHand} title="Previous hand  [">
            ‹
          </button>
          <select className="select hand-select mono" value={hand.index} onChange={(e) => p.onHand(Number(e.target.value))} title="Hand">
            {p.filtered.map((i) => (
              <option key={i} value={i}>
                Hand {replay.hands[i].handNumber}
              </option>
            ))}
            {!p.filtered.includes(hand.index) && <option value={hand.index}>Hand {hand.handNumber}</option>}
          </select>
          <span className="muted mono small tb-total">/ {total}</span>
          <button type="button" className="btn btn-icon" onClick={p.onNextHand} disabled={!p.canNextHand} title="Next hand  ]">
            ›
          </button>
          <div className="chips">
            {FILTERS.map(([f, label]) => {
              const count = f === "all" ? total : replay.hands.filter((h) => matchesFilter(h, f)).length;
              return (
                <button
                  key={f}
                  type="button"
                  className={`chip${p.filter === f ? " on" : ""}`}
                  onClick={() => p.onFilter(f)}
                  disabled={count === 0 && f !== "all"}
                >
                  {label}
                  <span className="chip-n mono">{count}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      <div className="tb-spacer" />

      {replay && (
        <div className="tb-group">
          <div className="seg" title="Seat names">
            <button type="button" className={p.nameMode === "anon" ? "on" : ""} onClick={() => p.onNameMode("anon")}>
              Anonymous
            </button>
            <button type="button" className={p.nameMode === "models" ? "on" : ""} onClick={() => p.onNameMode("models")}>
              Models
            </button>
          </div>
          <select
            className="select pov-select"
            value={p.pov ?? -1}
            onChange={(e) => p.onPov(Number(e.target.value) < 0 ? null : Number(e.target.value))}
            title="Point of view (or click a seat)"
          >
            <option value={-1}>God view</option>
            {Array.from({ length: replay.seatCount }, (_, s) => (
              <option key={s} value={s}>
                Seat {s + 1} POV · {seatDisplay(replay, s, p.nameMode).name}
              </option>
            ))}
          </select>
          <button
            type="button"
            className={`btn btn-quiet${p.fourColor ? " on" : ""}`}
            onClick={() => p.onFourColor(!p.fourColor)}
            title="Four-colour deck"
          >
            4-color
          </button>
        </div>
      )}
    </header>
  );
}
