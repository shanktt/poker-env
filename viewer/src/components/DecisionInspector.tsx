import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { ActiveSeatTurn, HandReplay, Replay, ReplayStep, SeatTrace, SeatTurn } from "../replay";
import {
  ACTION_LABEL,
  STREET_LABEL,
  buildSeatTrace,
  bySeat,
  trimNotice,
  canSeeCards,
  decisionUsage,
  fmtChips,
  fmtMs,
  fmtSigned,
  fmtTokens,
  isBash,
  roleOf,
  stepActionKind,
  stepAmount,
  usedBash,
} from "../replay";
import { seatDisplay } from "../seatInfo";
import type { DecisionEvent, NameMode, SeatConfig, ToolCall } from "../types";
import { CardText, PlayingCard } from "./PlayingCard";
import { StepText } from "./StepText";

export type InspectorTab = "thought" | "prompt" | "log";

interface Props {
  replay: Replay;
  hand: HandReplay;
  step: ReplayStep;
  stepIdx: number;
  nameMode: NameMode;
  pov: number | null;
  tab: InspectorTab;
  onTab: (t: InspectorTab) => void;
  onJump: (idx: number) => void;
  onJumpToHandStep: (handIndex: number, stepIdx: number) => void;
}

export function DecisionInspector(p: Props) {
  const { replay, hand, step, nameMode, pov } = p;
  const nameOf = (s: number) => seatDisplay(replay, s, nameMode).name;
  const isTurn = step.kind === "turn";
  const tabs: Array<[InspectorTab, string]> = isTurn
    ? [["thought", "Thought & Tools"], ["prompt", "Prompt & Context"], ["log", "Hand Log"]]
    : [["thought", "Summary"], ["log", "Hand Log"]];
  const tab = tabs.some(([t]) => t === p.tab) ? p.tab : "thought";

  const [promptView, setPromptView] = useState<PromptView>("turn");
  const bodyRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // Full context scrolls itself to the current turn.
    if (tab === "thought" || (tab === "prompt" && promptView === "turn")) bodyRef.current?.scrollTo({ top: 0 });
  }, [step.id, tab, promptView]);

  return (
    <aside className="inspector">
      <header className="insp-header">
        {step.kind === "turn" ? (
          <TurnHeader replay={replay} step={step} nameMode={nameMode} />
        ) : (
          <div className="insp-title">
            <span className="eyebrow">
              Hand {hand.handNumber} · {step.kind === "hand_start" ? "Setup" : step.kind === "deal" ? STREET_LABEL[step.street] : "Result"}
            </span>
            <div className="insp-headline">
              <StepText step={step} hand={hand} nameOf={nameOf} />
            </div>
          </div>
        )}
      </header>

      <nav className="tabs">
        {tabs.map(([t, label]) => (
          <button key={t} type="button" className={tab === t ? "on" : ""} onClick={() => p.onTab(t)}>
            {label}
          </button>
        ))}
      </nav>

      <div className="insp-body" ref={bodyRef}>
        {tab === "log" ? (
          <HandLog hand={hand} stepIdx={p.stepIdx} onJump={p.onJump} nameOf={nameOf} />
        ) : step.kind === "turn" ? (
          <PrivateGate key={step.id} seat={step.seat} pov={pov} name={nameOf(step.seat)} povName={pov != null ? nameOf(pov) : ""}>
            {!step.decision ? (
              <div className="empty-note">No model decision was recorded for this action (forced or automatic).</div>
            ) : tab === "thought" ? (
              <ThoughtTab d={step.decision} />
            ) : (
              <PromptTab
                d={step.decision}
                cfg={replay.seats[step.seat]}
                replay={replay}
                handIndex={hand.index}
                stepId={step.id}
                seat={step.seat}
                view={promptView}
                onView={setPromptView}
                onJumpToHandStep={p.onJumpToHandStep}
                onThought={() => p.onTab("thought")}
              />
            )}
          </PrivateGate>
        ) : step.kind === "hand_start" ? (
          <HandStartSummary replay={replay} hand={hand} step={step} nameMode={nameMode} pov={pov} />
        ) : step.kind === "deal" ? (
          <DealSummary step={step} hand={hand} nameOf={nameOf} />
        ) : (
          <HandEndSummary replay={replay} hand={hand} step={step} nameMode={nameMode} pov={pov} />
        )}
      </div>
    </aside>
  );
}

// --- header -----------------------------------------------------------------

function TurnHeader({ replay, step, nameMode }: { replay: Replay; step: Extract<ReplayStep, { kind: "turn" }>; nameMode: NameMode }) {
  const disp = seatDisplay(replay, step.seat, nameMode);
  const kind = stepActionKind(step)!;
  const amount = stepAmount(step);
  const d = step.decision;
  const u = d ? decisionUsage(d) : null;
  const bash = usedBash(d);
  return (
    <div className="insp-title">
      <span className="eyebrow">
        Seat {step.seat + 1} · {STREET_LABEL[step.street]}
      </span>
      <div className="actor-row">
        <span className="dot" style={{ background: disp.accent }} />
        <span className="actor-name">{disp.name}</span>
        {disp.model && <span className="actor-model mono">{disp.model}</span>}
        <span className="grow" />
        <span className={`action-pill ap-${kind}`}>
          {ACTION_LABEL[kind]}
          {amount != null && kind !== "fold" && kind !== "check" && <span className="mono"> {fmtChips(amount)}</span>}
        </span>
      </div>
      {u && (
        <div className="stat-row mono">
          {u.duration > 0 && <span>{fmtMs(u.duration)}</span>}
          {u.input > 0 && <span>{fmtTokens(u.input)} in</span>}
          {u.input > 0 && <span>{Math.round(u.cachedPct * 100)}% cached</span>}
          {u.output > 0 && <span>{fmtTokens(u.output)} out</span>}
          {u.reasoning > 0 && <span>{fmtTokens(u.reasoning)} reasoning</span>}
          {u.steps > 1 && <span>{u.steps} steps</span>}
          <span className="grow" />
          {bash > 0 && <span className="tag">bash ×{bash}</span>}
          {d?.contextTrimmed && <span className="tag tag-warn">trimmed</span>}
          {(d?.illegalActionRetries ?? 0) > 0 && <span className="tag tag-warn">retry ×{d!.illegalActionRetries}</span>}
          {d?.fallbackReason && <span className="tag tag-bad">fallback</span>}
        </div>
      )}
    </div>
  );
}

// --- POV gate -----------------------------------------------------------------

function PrivateGate({ seat, pov, name, povName, children }: { seat: number; pov: number | null; name: string; povName: string; children: ReactNode }) {
  const [revealed, setRevealed] = useState(false);
  if (pov === null || pov === seat || revealed) return <>{children}</>;
  return (
    <div className="gate">
      <p>
        {name}&rsquo;s reasoning and prompt are private from {povName}&rsquo;s point of view.
      </p>
      <button type="button" className="btn" onClick={() => setRevealed(true)}>
        Reveal anyway
      </button>
    </div>
  );
}

// --- thought & tools ------------------------------------------------------------

function ThoughtTab({ d }: { d: DecisionEvent }) {
  const steps = d.steps ?? [];
  const multi = steps.length > 1;
  const kind = stepActionKind({ kind: "turn", decision: d } as ReplayStep)!;
  const hasContent = steps.some((s) => s.reasoningText || s.text || s.toolCalls?.length);
  return (
    <div className="thought">
      {!hasContent && <div className="empty-note">The model returned no reasoning text for this decision.</div>}
      {steps.map((s, i) => (
        <section key={i} className="tstep">
          {multi && (
            <div className="tstep-head mono">
              <span>Step {s.stepNumber ?? i + 1}</span>
              {s.durationMs != null && <span>{fmtMs(s.durationMs)}</span>}
              {s.usage?.inputTokens != null && <span>{fmtTokens(s.usage.inputTokens)} in</span>}
              {s.usage?.reasoningTokens ? <span>{fmtTokens(s.usage.reasoningTokens)} reasoning</span> : null}
            </div>
          )}
          {s.reasoningText && (
            <div className="block">
              <div className="block-label">Reasoning</div>
              <Prose text={s.reasoningText} />
            </div>
          )}
          {s.text && (
            <div className="block">
              <div className="block-label">Response</div>
              <Prose text={s.text} />
            </div>
          )}
          {s.toolCalls?.map((tc, j) =>
            isBash(tc.toolName) ? <BashCall key={j} tc={tc} /> : <GenericToolCall key={j} tc={tc} />,
          )}
        </section>
      ))}
      <div className="final-action">
        <span className="muted">Chose</span>
        <span className={`action-pill ap-${kind}`}>
          {ACTION_LABEL[kind]}
          {d.chosenAction.amount != null && kind !== "fold" && kind !== "check" && (
            <span className="mono"> {fmtChips(d.chosenAction.amount)}</span>
          )}
        </span>
        {d.fallbackReason && <span className="fallback-reason">Fallback: {d.fallbackReason}</span>}
      </div>
    </div>
  );
}

function Prose({ text }: { text: string }) {
  const paras = text.trim().split(/\n{2,}/);
  return (
    <div className="prose">
      {paras.map((para, i) => (
        <p key={i}>{inline(para)}</p>
      ))}
    </div>
  );
}

function inline(s: string): ReactNode[] {
  return s.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/g).map((part, i) => {
    if (part.startsWith("`") && part.endsWith("`") && part.length > 2) return <code key={i}>{part.slice(1, -1)}</code>;
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) return <strong key={i}>{part.slice(2, -2)}</strong>;
    return <Fragment key={i}>{part}</Fragment>;
  });
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function bashParts(tc: ToolCall) {
  const a = asRecord(tc.args);
  const command =
    typeof tc.args === "string" ? tc.args : String(a?.command ?? a?.cmd ?? a?.script ?? JSON.stringify(tc.args));
  const r = asRecord(tc.result);
  let stdout = "";
  let stderr = "";
  let exitCode: number | null = null;
  if (typeof tc.result === "string") {
    const m = /^exit_code:\s*(-?\d+)\n?(.*)$/s.exec(tc.result);
    if (m) {
      exitCode = Number(m[1]);
      const rest = m[2];
      const errIdx = rest.indexOf("\nstderr:\n");
      const outBody = errIdx >= 0 ? rest.slice(0, errIdx) : rest;
      stderr = errIdx >= 0 ? rest.slice(errIdx + "\nstderr:\n".length) : "";
      stdout = outBody.startsWith("stdout:\n") ? outBody.slice("stdout:\n".length) : outBody;
    } else {
      stdout = tc.result;
    }
  } else if (r) {
    stdout = String(r.stdout ?? r.output ?? "");
    stderr = String(r.stderr ?? "");
    const ec = r.exitCode ?? r.exit_code ?? r.code ?? r.status;
    exitCode = typeof ec === "number" ? ec : null;
    if (!stdout && !stderr && r.error) stderr = String(r.error);
    if (!stdout && !stderr && exitCode === null) stdout = JSON.stringify(tc.result, null, 2);
  } else if (tc.result != null) stdout = JSON.stringify(tc.result, null, 2);
  return { command, stdout, stderr, exitCode };
}

const MAX_LINES = 18;

function Clamped({ text, className }: { text: string; className: string }) {
  const [open, setOpen] = useState(false);
  const lines = text.replace(/\n$/, "").split("\n");
  const long = lines.length > MAX_LINES;
  return (
    <>
      <pre className={className}>{long && !open ? lines.slice(0, MAX_LINES).join("\n") : lines.join("\n")}</pre>
      {long && (
        <button type="button" className="link-btn" onClick={() => setOpen(!open)}>
          {open ? "Collapse" : `Show all ${lines.length} lines`}
        </button>
      )}
    </>
  );
}

function BashCall({ tc }: { tc: ToolCall }) {
  const { command, stdout, stderr, exitCode } = bashParts(tc);
  return (
    <div className="term">
      <div className="term-head mono">
        <span>bash</span>
        <span className="grow" />
        {exitCode !== null && <span className={exitCode === 0 ? "ok" : "bad"}>exit {exitCode}</span>}
        {tc.durationMs != null && <span>{fmtMs(tc.durationMs)}</span>}
      </div>
      <pre className="term-cmd">
        <span className="term-prompt">$ </span>
        {command}
      </pre>
      {stdout && <Clamped text={stdout} className="term-out" />}
      {stderr && <Clamped text={stderr} className="term-out term-err" />}
      {!stdout && !stderr && <pre className="term-out muted">(no output)</pre>}
    </div>
  );
}

function GenericToolCall({ tc }: { tc: ToolCall }) {
  return (
    <div className="term">
      <div className="term-head mono">
        <span>{tc.toolName}</span>
        <span className="grow" />
        {tc.durationMs != null && <span>{fmtMs(tc.durationMs)}</span>}
      </div>
      <Clamped text={JSON.stringify(tc.args, null, 2)} className="term-cmd" />
      {tc.result != null && (
        <Clamped text={typeof tc.result === "string" ? tc.result : JSON.stringify(tc.result, null, 2)} className="term-out" />
      )}
    </div>
  );
}

// --- prompt & context ---------------------------------------------------------

type PromptView = "turn" | "full";

interface PromptTabProps {
  d: DecisionEvent;
  cfg?: SeatConfig;
  replay: Replay;
  handIndex: number;
  stepId: number;
  seat: number;
  view: PromptView;
  onView: (v: PromptView) => void;
  onJumpToHandStep: (handIndex: number, stepIdx: number) => void;
  onThought: () => void;
}

function PromptTab({ d, cfg, replay, handIndex, stepId, seat, view, onView, onJumpToHandStep, onThought }: PromptTabProps) {
  const trace = useMemo(() => buildSeatTrace(replay, handIndex, stepId, seat), [replay, handIndex, stepId, seat]);
  const high = cfg?.context?.highWatermarkTokens;
  const low = cfg?.context?.lowWatermarkTokens;
  const before = d.contextTokensBefore;
  const trim = d.contextTrimmed;
  return (
    <div className="prompt-tab">
      {before != null && (
        <div className="block">
          <div className="block-label">Context window</div>
          <div className="ctx-line mono">
            {fmtTokens(before)}
            {high ? <span className="muted"> / {fmtTokens(high)} high watermark</span> : <span className="muted"> tokens before this turn</span>}
          </div>
          {high ? (
            <div className="ctx-bar">
              <div className={`ctx-fill${before / high > 0.85 ? " hot" : ""}`} style={{ width: `${Math.min(100, (before / high) * 100)}%` }} />
              {low ? <div className="ctx-mark" style={{ left: `${(low / high) * 100}%` }} title={`Low watermark ${fmtTokens(low)}`} /> : null}
            </div>
          ) : null}
        </div>
      )}
      {trim && (
        <div className="banner">
          Context trimmed on this turn: history through hand {trim.trimmedThroughHand} dropped,{" "}
          <span className="mono">
            {fmtTokens(trim.tokensBefore)} → {fmtTokens(trim.tokensAfter)}
          </span>{" "}
          tokens.
        </div>
      )}
      <div className="block">
        <div className="block-label">Legal actions</div>
        <div className="legal">
          {Object.entries(d.legalActions ?? {}).map(([k, v]) => (
            <span key={k} className="legal-chip mono">
              {k}
              {formatLegal(v)}
            </span>
          ))}
        </div>
      </div>
      <div className="block">
        <div className="block-head">
          <div className="block-label">{view === "turn" ? "Prompt delta" : "Conversation"}</div>
          <span className="grow" />
          <div className="seg">
            <button type="button" className={view === "turn" ? "on" : ""} onClick={() => onView("turn")}>
              This turn
            </button>
            <button type="button" className={view === "full" ? "on" : ""} onClick={() => onView("full")}>
              Full context <span className="muted">· {trace.activeTurns.length} turn{trace.activeTurns.length === 1 ? "" : "s"}</span>
            </button>
          </div>
        </div>
        {view === "turn" ? (
          <pre className="prompt-pre">{d.promptDelta || "(empty)"}</pre>
        ) : (
          <FullContext trace={trace} onJump={onJumpToHandStep} onThought={onThought} />
        )}
      </div>
    </div>
  );
}

function FullContext({ trace, onJump, onThought }: { trace: SeatTrace; onJump: (h: number, s: number) => void; onThought: () => void }) {
  const [sysOpen, setSysOpen] = useState(false);
  const [trimOpen, setTrimOpen] = useState(false);
  const currentRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    currentRef.current?.scrollIntoView({ block: "start" });
  }, [trace]);
  const n = trace.trimmedTurns.length;
  return (
    <div className="trace">
      <div className="msg">
        <button type="button" className="msg-head msg-toggle" onClick={() => setSysOpen(!sysOpen)}>
          <span className="msg-role">System</span>
          <span>System instructions</span>
          <span className="grow" />
          <span className="muted">{sysOpen ? "Hide" : "Show"}</span>
        </button>
        {sysOpen && <pre className="prompt-pre">{trace.systemPrompt}</pre>}
      </div>

      {trace.trimmedThroughHand > 0 && (
        <div className="msg msg-notice">
          <div className="msg-head">
            <span className="msg-role">User</span>
            <span>Trim notice</span>
          </div>
          <pre className="prompt-pre">{trimNotice(trace.trimmedThroughHand)}</pre>
          {n > 0 && (
            <button type="button" className="link-btn" onClick={() => setTrimOpen(!trimOpen)}>
              {trimOpen ? "Hide" : "Inspect"} {n} trimmed turn{n === 1 ? "" : "s"}
            </button>
          )}
          {trimOpen && (
            <div className="trace trace-trimmed">
              {trace.trimmedTurns.map((t) => (
                <TraceTurn key={`${t.handIndex}-${t.stepIdx}`} t={{ ...t, isCurrent: false, reasoningPruned: false }} onJump={onJump} trimmed />
              ))}
            </div>
          )}
        </div>
      )}

      {trace.activeTurns.map((t) => (
        <div key={`${t.handIndex}-${t.stepIdx}`} ref={t.isCurrent ? currentRef : undefined}>
          <TraceTurn t={t} onJump={onJump} onThought={onThought} />
        </div>
      ))}
    </div>
  );
}

function TraceTurn({ t, onJump, onThought, trimmed }: { t: ActiveSeatTurn; onJump: (h: number, s: number) => void; onThought?: () => void; trimmed?: boolean }) {
  const kind = actionKindOf(t);
  const amt = t.action?.amount ?? t.decision.chosenAction.amount;
  const label = `${ACTION_LABEL[kind]}${amt != null && kind !== "fold" && kind !== "check" ? ` ${fmtChips(amt)}` : ""}`;
  const calls = t.decision.steps.flatMap((s) => s.toolCalls ?? []);
  return (
    <section className={`tturn${t.isCurrent ? " current" : ""}${trimmed ? " trimmed" : ""}`}>
      <button type="button" className="tturn-head mono" onClick={() => onJump(t.handIndex, t.stepIdx)} disabled={t.isCurrent}>
        <span>Hand {t.handNumber} · {STREET_LABEL[t.street]}</span>
        <span className="grow" />
        {t.isCurrent ? <span className="tag">Current turn</span> : <span className={`action-pill ap-${kind}`}>{label}</span>}
      </button>

      <div className="msg">
        <div className="msg-head"><span className="msg-role">User</span></div>
        {t.isCurrent ? (
          <pre className="prompt-pre">{t.decision.promptDelta || "(empty)"}</pre>
        ) : (
          <Clamped text={t.decision.promptDelta || "(empty)"} className="prompt-pre" />
        )}
      </div>

      {t.isCurrent ? (
        <div className="tturn-foot">
          → Model responded with <span className={`action-pill ap-${kind}`}>{label}</span> (see{" "}
          <button type="button" className="link-btn inline" onClick={onThought}>Thought &amp; Tools</button>)
        </div>
      ) : (
        <div className="msg">
          <div className="msg-head"><span className="msg-role">Assistant</span></div>
          {t.reasoningPruned ? (
            <div className="muted small">reasoning pruned on trim</div>
          ) : (
            t.decision.steps.map((s, i) =>
              s.reasoningText ? <Clamped key={i} text={s.reasoningText.trim()} className="trace-reasoning" /> : null,
            )
          )}
          {t.decision.steps.map((s, i) => (s.text ? <Clamped key={i} text={s.text.trim()} className="trace-text" /> : null))}
          {calls.map((tc, j) => (isBash(tc.toolName) ? <BashCall key={j} tc={tc} /> : <GenericToolCall key={j} tc={tc} />))}
        </div>
      )}
    </section>
  );
}

function actionKindOf(t: SeatTurn) {
  return stepActionKind({ kind: "turn", decision: t.decision, action: t.action } as ReplayStep)!;
}

function formatLegal(v: unknown): string {
  if (v === true || v == null) return "";
  if (v === false) return " ✕";
  if (typeof v === "number") return ` ${fmtChips(v)}`;
  if (Array.isArray(v)) return ` ${v.join("–")}`;
  const r = asRecord(v);
  if (r) {
    const min = r.min ?? r.minAmount ?? r.minTo;
    const max = r.max ?? r.maxAmount ?? r.maxTo;
    if (typeof min === "number" && typeof max === "number") return ` ${fmtChips(min)}–${fmtChips(max)}`;
    const amt = r.amount ?? r.toCall;
    if (typeof amt === "number") return ` ${fmtChips(amt)}`;
    return ` ${JSON.stringify(v)}`;
  }
  return ` ${String(v)}`;
}

// --- hand log -------------------------------------------------------------------

function HandLog({ hand, stepIdx, onJump, nameOf }: { hand: HandReplay; stepIdx: number; onJump: (i: number) => void; nameOf: (s: number) => string }) {
  const activeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    activeRef.current?.scrollIntoView({ block: "nearest" });
  }, [stepIdx]);
  return (
    <ol className="log">
      {hand.steps.map((s, i) => {
        const kind = stepActionKind(s);
        const d = s.kind === "turn" ? s.decision : undefined;
        const bash = usedBash(d);
        return (
          <li key={s.id}>
            <button
              ref={i === stepIdx ? activeRef : undefined}
              type="button"
              className={`log-row${i === stepIdx ? " on" : ""}${s.kind !== "turn" ? " log-sys" : ""}`}
              onClick={() => onJump(i)}
            >
              <span className="log-idx mono">{i + 1}</span>
              <span className={`log-mark${kind ? ` lm-${kind}` : ""}`} />
              <span className="log-text">
                <StepText step={s} hand={hand} nameOf={nameOf} />
              </span>
              <span className="log-meta mono">
                {bash > 0 && <span className="tag">bash</span>}
                {d && fmtMs(decisionUsage(d).duration)}
              </span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}

// --- non-decision summaries ----------------------------------------------------

function SeatName({ replay, seat, nameMode }: { replay: Replay; seat: number; nameMode: NameMode }) {
  const d = seatDisplay(replay, seat, nameMode);
  return (
    <span className="cell-name">
      <span className="dot" style={{ background: d.accent }} />
      {d.name}
    </span>
  );
}

function Cards({ cards, visible }: { cards: string[]; visible: boolean }) {
  if (!cards.length) return <span className="muted">—</span>;
  return (
    <span className="cell-cards">
      {cards.map((c, i) => (
        <PlayingCard key={i} card={c} size="xs" hidden={!visible} />
      ))}
    </span>
  );
}

function HandStartSummary({ replay, hand, step, nameMode, pov }: { replay: Replay; hand: HandReplay; step: ReplayStep; nameMode: NameMode; pov: number | null }) {
  const e = hand.start;
  return (
    <div className="summary">
      <div className="kv mono">
        <span>Blinds</span>
        <span>
          {fmtChips(e.smallBlind)} / {fmtChips(e.bigBlind)}
          {e.ante > 0 && ` · ante ${fmtChips(e.ante)}`}
        </span>
        {e.deckSeed != null && (
          <>
            <span>Deck seed</span>
            <span>{String(e.deckSeed)}</span>
          </>
        )}
      </div>
      <table className="tbl">
        <thead>
          <tr>
            <th>Seat</th>
            <th>Pos</th>
            <th>Cards</th>
            <th className="num">Stack</th>
          </tr>
        </thead>
        <tbody>
          {e.startingStacks.map((stack, seat) => (
            <tr key={seat} className={stack <= 0 ? "row-dim" : ""}>
              <td><SeatName replay={replay} seat={seat} nameMode={nameMode} /></td>
              <td className="mono muted">{roleOf(hand, seat) ?? ""}</td>
              <td><Cards cards={stack > 0 ? hand.holeCards[seat] ?? [] : []} visible={canSeeCards(step, seat, pov)} /></td>
              <td className="num mono">{stack > 0 ? fmtChips(stack) : "out"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function DealSummary({ step, hand, nameOf }: { step: Extract<ReplayStep, { kind: "deal" }>; hand: HandReplay; nameOf: (s: number) => string }) {
  const live = step.state.folded
    .map((f, i) => (!f && (hand.start.startingStacks[i] ?? 0) > 0 ? i : -1))
    .filter((i) => i >= 0);
  return (
    <div className="summary">
      <div className="deal-board">
        {step.state.board.map((c, i) => (
          <PlayingCard key={i} card={c} size="md" dim={!step.event.newCards.includes(c)} />
        ))}
      </div>
      <div className="kv mono">
        <span>Board</span>
        <span><CardText cards={step.state.board} /></span>
        <span>Pot</span>
        <span>{fmtChips(step.state.pot)}</span>
        <span>Players</span>
        <span>{live.length} in hand</span>
      </div>
      <p className="muted small">{live.map(nameOf).join(", ")}</p>
    </div>
  );
}

function HandEndSummary({ replay, hand, step, nameMode, pov }: { replay: Replay; hand: HandReplay; step: Extract<ReplayStep, { kind: "hand_end" }>; nameMode: NameMode; pov: number | null }) {
  const e = step.event;
  const [phh, setPhh] = useState(false);
  const hasEv = e.allInEvPayoffsBySeat && Object.keys(e.allInEvPayoffsBySeat).length > 0;
  const winners = new Set(e.winners);
  const n = e.endingStacks.length;
  return (
    <div className="summary">
      <div className="deal-board">
        {e.boardCards.map((c, i) => (
          <PlayingCard key={i} card={c} size="md" />
        ))}
      </div>
      <table className="tbl">
        <thead>
          <tr>
            <th>Seat</th>
            <th>Cards</th>
            <th className="num">Result</th>
            {hasEv && <th className="num" title="All-in adjusted expected value">All-in EV</th>}
            <th className="num">Stack</th>
          </tr>
        </thead>
        <tbody>
          {Array.from({ length: n }, (_, seat) => {
            if ((hand.start.startingStacks[seat] ?? 0) <= 0) return null;
            const payoff = bySeat(e.payoffsBySeat, seat) ?? 0;
            const ev = bySeat(e.allInEvPayoffsBySeat, seat);
            const shown = (bySeat(e.shownCardsBySeat, seat)?.length ?? 0) > 0;
            const folded = step.state.folded[seat];
            return (
              <tr key={seat} className={winners.has(seat) ? "row-win" : ""}>
                <td><SeatName replay={replay} seat={seat} nameMode={nameMode} /></td>
                <td>
                  <span className="cell-cards-wrap">
                    <Cards cards={hand.holeCards[seat] ?? []} visible={canSeeCards(step, seat, pov)} />
                    <span className="muted small">{shown ? "shown" : folded ? "folded" : "not shown"}</span>
                  </span>
                </td>
                <td className={`num mono ${payoff > 0 ? "pos" : payoff < 0 ? "neg" : "muted"}`}>{fmtSigned(payoff)}</td>
                {hasEv && (
                  <td className="num mono muted">
                    {ev != null ? fmtSigned(ev) : "—"}
                    {ev != null && Math.round(ev) !== Math.round(payoff) && (
                      <span className={`ev-diff ${payoff - ev > 0 ? "pos" : "neg"}`}> ({fmtSigned(payoff - ev)} luck)</span>
                    )}
                  </td>
                )}
                <td className="num mono">{fmtChips(e.endingStacks[seat] ?? 0)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {e.phh && pov === null && (
        <div className="block">
          <button type="button" className="link-btn" onClick={() => setPhh(!phh)}>
            {phh ? "Hide PHH" : "Show PHH hand history"}
          </button>
          {phh && <pre className="prompt-pre">{e.phh}</pre>}
        </div>
      )}
    </div>
  );
}
