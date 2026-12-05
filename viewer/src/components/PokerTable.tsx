import { useLayoutEffect, useRef, useState } from "react";
import type { HandReplay, Replay, ReplayStep } from "../replay";
import { STREET_LABEL, canSeeCards, fmtChips, fmtSigned, roleOf } from "../replay";
import { seatDisplay } from "../seatInfo";
import type { NameMode } from "../types";
import { CardSlot, PlayingCard } from "./PlayingCard";
import { StepText } from "./StepText";

// The table stretches between these aspect ratios to use the space it is given.
const MIN_ASPECT = 1.3;
const MAX_ASPECT = 1.85;

interface Props {
  replay: Replay;
  hand: HandReplay;
  step: ReplayStep;
  nameMode: NameMode;
  pov: number | null;
  onSeatClick: (seat: number) => void;
}

export function PokerTable({ replay, hand, step, nameMode, pov, onSeatClick }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 860, h: 520 });

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      const aspect = Math.min(MAX_ASPECT, Math.max(MIN_ASPECT, width / Math.max(1, height)));
      const w = Math.max(320, Math.min(width, height * aspect));
      setSize({ w, h: w / aspect });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const { state } = step;
  const n = state.stacks.length;
  const anchor = pov ?? 0;
  const rx = size.w * 0.405;
  const ry = size.h * 0.375;
  const scale = Math.min(1.05, Math.max(0.72, Math.min(size.w / 960, size.h / 560)));
  const isEnd = step.kind === "hand_end";
  const winners = new Set(isEnd ? step.event.winners : []);
  const nameOf = (s: number) => seatDisplay(replay, s, nameMode).name;

  const centerLabel =
    isEnd && !hand.flags.showdown ? "HAND OVER" : STREET_LABEL[state.street];

  return (
    <div className="table-stage" ref={ref}>
      <div className="table-box" style={{ width: size.w, height: size.h }}>
        <div
          className="felt"
          style={{ width: rx * 2 * 0.94, height: ry * 2 * 0.88 }}
        />

        <div className="table-center">
          <div className="street-label">{centerLabel}</div>
          <div className="pot mono">
            <span className="pot-label">Pot</span> {fmtChips(state.pot)}
          </div>
          <div className="board">
            {Array.from({ length: 5 }, (_, i) =>
              state.board[i] ? <PlayingCard key={i} card={state.board[i]} size="md" /> : <CardSlot key={i} size="md" />,
            )}
          </div>
          <div className="callout">
            <StepText step={step} hand={hand} nameOf={nameOf} />
          </div>
        </div>

        {Array.from({ length: n }, (_, seat) => {
          const theta = Math.PI / 2 + (((seat - anchor + n) % n) * 2 * Math.PI) / n;
          const cos = Math.cos(theta);
          const sin = Math.sin(theta);
          const x = size.w / 2 + rx * cos;
          const y = size.h / 2 + ry * sin;
          const bx = size.w / 2 + rx * 0.6 * cos;
          const by = size.h / 2 + ry * 0.56 * sin;
          const disp = seatDisplay(replay, seat, nameMode);
          const role = roleOf(hand, seat);
          const cards = hand.holeCards[seat] ?? [];
          const visible = canSeeCards(step, seat, pov);
          const folded = state.folded[seat];
          const busted = (hand.start.startingStacks[seat] ?? 0) <= 0;
          const delta = state.deltas?.[seat];
          const cls = [
            "seat",
            state.actor === seat && "is-active",
            folded && "is-folded",
            busted && "is-busted",
            winners.has(seat) && "is-winner",
            pov === seat && "is-pov",
          ]
            .filter(Boolean)
            .join(" ");
          return (
            <div key={seat}>
              {state.bets[seat] > 0 && (
                <div className="bet-pill mono" style={{ left: bx, top: by }}>
                  {fmtChips(state.bets[seat])}
                </div>
              )}
              <button
                type="button"
                className={cls}
                style={{ left: x, top: y, transform: `translate(-50%, -50%) scale(${scale})` }}
                onClick={() => onSeatClick(seat)}
                title={pov === seat ? "Back to God view" : `View from seat ${seat + 1}'s perspective`}
              >
                <div className="seat-cards">
                  {!busted &&
                    (cards.length ? cards : ["", ""]).map((c, i) => (
                      <PlayingCard key={i} card={c} size="sm" hidden={!visible || !c} dim={folded} />
                    ))}
                </div>
                <div className="seat-plate">
                  <div className="seat-row">
                    <span className="dot" style={{ background: disp.accent }} />
                    <span className="seat-name">{disp.name}</span>
                    {role && <span className="pill pill-role">{role}</span>}
                  </div>
                  <div className="seat-row">
                    <span className="seat-stack mono">{busted ? "out" : fmtChips(state.stacks[seat] ?? 0)}</span>
                    {state.allIn[seat] && !isEnd && <span className="pill pill-allin">ALL-IN</span>}
                    {folded && !isEnd && <span className="pill pill-muted">FOLD</span>}
                    {delta != null && delta !== 0 && (
                      <span className={`delta mono ${delta > 0 ? "pos" : "neg"}`}>{fmtSigned(delta)}</span>
                    )}
                  </div>
                </div>
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
