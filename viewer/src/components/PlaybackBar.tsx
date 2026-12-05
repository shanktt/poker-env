import type { HandReplay, ReplayStep, Street } from "../replay";
import { shortStepLabel, stepActionKind } from "../replay";

export const SPEEDS = [0.5, 1, 2, 4] as const;

interface Props {
  hand: HandReplay;
  stepIdx: number;
  onSeek: (idx: number) => void;
  playing: boolean;
  onTogglePlay: () => void;
  speed: number;
  onSpeed: (s: number) => void;
  autoNextHand: boolean;
  onAutoNextHand: (v: boolean) => void;
  onPrevHand: () => void;
  onNextHand: () => void;
  canPrevHand: boolean;
  canNextHand: boolean;
  seatLabel: (seat: number) => string;
}

const GROUP_LABEL: Record<Street, string> = {
  preflop: "PRE",
  flop: "FLOP",
  turn: "TURN",
  river: "RIVER",
  showdown: "END",
};

interface Group {
  street: Street;
  headIdx: number;
  items: Array<{ idx: number; step: ReplayStep }>;
}

function groupSteps(steps: ReplayStep[]): Group[] {
  const groups: Group[] = [];
  steps.forEach((step, idx) => {
    const street: Street = step.kind === "hand_end" ? "showdown" : step.street;
    let g = groups[groups.length - 1];
    if (!g || g.street !== street) {
      g = { street, headIdx: idx, items: [] };
      groups.push(g);
    }
    if (step.kind === "turn") g.items.push({ idx, step });
  });
  return groups;
}

export function PlaybackBar(p: Props) {
  const { hand, stepIdx } = p;
  const total = hand.steps.length;
  const groups = groupSteps(hand.steps);
  const current = hand.steps[stepIdx];
  const currentStreet: Street = current?.kind === "hand_end" ? "showdown" : current?.street;

  return (
    <div className="playback">
      <div className="scrub" role="slider" aria-valuemin={1} aria-valuemax={total} aria-valuenow={stepIdx + 1}>
        {hand.steps.map((s, i) => (
          <button
            key={s.id}
            type="button"
            className={`scrub-seg${i <= stepIdx ? " filled" : ""}${i === stepIdx ? " current" : ""}`}
            onClick={() => p.onSeek(i)}
            aria-label={`Step ${i + 1}`}
          />
        ))}
      </div>

      <div className="street-groups">
        {groups.map((g) => (
          <div key={g.headIdx} className={`sg${g.street === currentStreet ? " sg-current" : ""}`}>
            <button
              type="button"
              className={`sg-head${stepIdx === g.headIdx && hand.steps[g.headIdx].kind !== "turn" ? " on" : ""}`}
              onClick={() => p.onSeek(g.headIdx)}
            >
              {GROUP_LABEL[g.street]}
            </button>
            {g.items.map(({ idx, step }) => (
              <button
                key={step.id}
                type="button"
                className={`ap ap-${stepActionKind(step)}${idx === stepIdx ? " on" : ""}`}
                onClick={() => p.onSeek(idx)}
                title={`${p.seatLabel((step as { seat: number }).seat)}`}
              >
                <span className="ap-seat">{(step as { seat: number }).seat + 1}</span>
                {shortStepLabel(step)}
              </button>
            ))}
          </div>
        ))}
      </div>

      <div className="controls">
        <div className="ctl-group">
          <IconButton title="Previous hand  [" onClick={p.onPrevHand} disabled={!p.canPrevHand} icon="prevHand" />
          <IconButton title="Previous step  ←" onClick={() => p.onSeek(stepIdx - 1)} disabled={stepIdx === 0 && !p.canPrevHand} icon="prev" />
          <IconButton title={p.playing ? "Pause  Space" : "Play  Space"} onClick={p.onTogglePlay} icon={p.playing ? "pause" : "play"} primary />
          <IconButton title="Next step  →" onClick={() => p.onSeek(stepIdx + 1)} disabled={stepIdx === total - 1 && !p.canNextHand} icon="next" />
          <IconButton title="Next hand  ]" onClick={p.onNextHand} disabled={!p.canNextHand} icon="nextHand" />
        </div>
        <span className="step-count mono">
          {stepIdx + 1}<span className="muted"> / {total}</span>
        </span>
        <div className="ctl-spacer" />
        <label className="check">
          <input type="checkbox" checked={p.autoNextHand} onChange={(e) => p.onAutoNextHand(e.target.checked)} />
          Continue to next hand
        </label>
        <div className="seg">
          {SPEEDS.map((s) => (
            <button key={s} type="button" className={p.speed === s ? "on" : ""} onClick={() => p.onSpeed(s)}>
              {s}×
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

type IconName = "prevHand" | "prev" | "play" | "pause" | "next" | "nextHand";

const ICONS: Record<IconName, string> = {
  prevHand: "M4 3v10M13 3 6.5 8 13 13z",
  prev: "M11 3 5 8l6 5z",
  play: "M5 3v10l8-5z",
  pause: "M5 3h2v10H5zM9 3h2v10H9z",
  next: "M5 3l6 5-6 5z",
  nextHand: "M12 3v10M3 3l6.5 5L3 13z",
};

function IconButton({
  icon,
  title,
  onClick,
  disabled,
  primary,
}: {
  icon: IconName;
  title: string;
  onClick: () => void;
  disabled?: boolean;
  primary?: boolean;
}) {
  return (
    <button type="button" className={`icon-btn${primary ? " primary" : ""}`} title={title} aria-label={title} onClick={onClick} disabled={disabled}>
      <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden>
        <path d={ICONS[icon]} fill="currentColor" stroke="currentColor" strokeWidth={icon.includes("Hand") ? 1.4 : 0} strokeLinejoin="round" />
      </svg>
    </button>
  );
}
