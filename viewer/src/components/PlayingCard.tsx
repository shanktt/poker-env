import { createContext, useContext } from "react";

export const FourColorContext = createContext(false);

type Size = "xs" | "sm" | "md";

const SUIT_GLYPH: Record<string, string> = { s: "♠", h: "♥", d: "♦", c: "♣" };

export function parseCard(card: string): { rank: string; suit: string } | null {
  const c = card.trim();
  if (c.length < 2) return null;
  const suit = c.slice(-1).toLowerCase();
  let rank = c.slice(0, -1).toUpperCase();
  if (!(suit in SUIT_GLYPH)) return null;
  if (rank === "T") rank = "10";
  return { rank, suit };
}

export function PlayingCard({
  card,
  size = "md",
  hidden = false,
  dim = false,
}: {
  card?: string;
  size?: Size;
  hidden?: boolean;
  dim?: boolean;
}) {
  const fourColor = useContext(FourColorContext);
  const parsed = card && !hidden ? parseCard(card) : null;
  if (!parsed) {
    return <span className={`pc pc-${size} pc-back${dim ? " pc-dim" : ""}`} aria-label="hidden card" />;
  }
  const palette = fourColor ? "four" : "two";
  return (
    <span
      className={`pc pc-${size} pc-face pc-${palette}-${parsed.suit}${dim ? " pc-dim" : ""}`}
      aria-label={card}
      title={card}
    >
      <span className="pc-rank">{parsed.rank}</span>
      <span className="pc-suit">{SUIT_GLYPH[parsed.suit]}</span>
    </span>
  );
}

export function CardSlot({ size = "md" }: { size?: Size }) {
  return <span className={`pc pc-${size} pc-slot`} aria-hidden />;
}

/** Inline monospace card text, coloured by suit — for log rows and callouts. */
export function CardText({ cards }: { cards: string[] }) {
  const fourColor = useContext(FourColorContext);
  return (
    <span className="card-text">
      {cards.map((c, i) => {
        const p = parseCard(c);
        return (
          <span key={i} className={p ? `ct ct-${fourColor ? "four" : "two"}-${p.suit}` : "ct"}>
            {p ? `${p.rank === "10" ? "T" : p.rank}${SUIT_GLYPH[p.suit]}` : c}
          </span>
        );
      })}
    </span>
  );
}
