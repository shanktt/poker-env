import type { HandReplay, ReplayStep } from "../replay";
import { actionVerb, bySeat, fmtChips, stepActionKind, stepAmount } from "../replay";
import { CardText } from "./PlayingCard";

/** One-line plain-language description of a replay step. */
export function StepText({
  step,
  hand,
  nameOf,
}: {
  step: ReplayStep;
  hand: HandReplay;
  nameOf: (seat: number) => string;
}) {
  switch (step.kind) {
    case "hand_start": {
      const e = step.event;
      return (
        <>
          Hand {e.handNumber} · blinds <span className="mono">{fmtChips(e.smallBlind)}/{fmtChips(e.bigBlind)}</span>
          {e.ante > 0 && <> · ante <span className="mono">{fmtChips(e.ante)}</span></>} · {nameOf(e.buttonSeat)} on the button
        </>
      );
    }
    case "deal": {
      const label = step.street.charAt(0).toUpperCase() + step.street.slice(1);
      return (
        <>
          {label} dealt <CardText cards={step.event.newCards} />
        </>
      );
    }
    case "turn": {
      const kind = stepActionKind(step)!;
      const raw = step.action?.action ?? step.decision?.chosenAction.action;
      return (
        <>
          {nameOf(step.seat)} {actionVerb(kind, stepAmount(step), raw)}
          {!step.action && <span className="muted"> (no action recorded)</span>}
        </>
      );
    }
    case "hand_end": {
      const e = step.event;
      const winners = e.winners ?? [];
      const won = winners.map((w) => bySeat(e.payoffsBySeat, w) ?? 0);
      if (!winners.length) return <>Hand over · pot {fmtChips(e.potTotal)}</>;
      return (
        <>
          {winners.map((w) => nameOf(w)).join(" & ")} {winners.length > 1 ? "split" : "wins"}{" "}
          <span className="mono">{fmtChips(e.potTotal)}</span>
          {winners.length === 1 && won[0] > 0 && <span className="muted mono"> (net +{fmtChips(won[0])})</span>}
          {hand.flags.showdown ? " at showdown" : ""}
        </>
      );
    }
  }
}
