"""Long-lived stdio JSON-lines RPC wrapper around pokerkit's No-Limit Texas Hold'em.

Request:  {"id": 1, "cmd": "start_hand" | "apply_action", ...params}
Response: {"id": 1, "ok": true, "result": snapshot} | {"id": 1, "ok": false, "error": {...}}

Seats are 0..num_players-1 in table order. PokerKit orders players (SB, BB, ..., BTN), so
pokerkit index i <-> seat (button_seat + 1 + i) % n. Heads-up this yields BTN == SB.
"""

import json
import random
import sys
from itertools import combinations

from pokerkit import (
    Automation,
    ChipsPushing,
    Folding,
    HandHistory,
    HoleCardsShowingOrMucking,
    NoLimitTexasHoldem,
    StandardHighHand,
)

AUTOMATIONS = (
    Automation.ANTE_POSTING,
    Automation.BET_COLLECTION,
    Automation.BLIND_OR_STRADDLE_POSTING,
    Automation.HOLE_CARDS_SHOWING_OR_MUCKING,
    Automation.HAND_KILLING,
    Automation.CHIPS_PUSHING,
    Automation.CHIPS_PULLING,
)
STREETS = ("preflop", "flop", "turn", "river")
EV_EXACT_MAX_MISSING = 2
EV_SAMPLES = 3000


class IllegalAction(Exception):
    pass


def cards(cs):
    return [repr(c) for c in cs]


class Hand:
    def __init__(self, num_players, stacks, button_seat, small_blind, big_blind, ante, deck_cards):
        self.n = num_players
        self.order = [(button_seat + 1 + i) % self.n for i in range(self.n)]  # pk index -> seat
        self.deck = list(deck_cards)
        self.starting = [stacks[s] for s in self.order]
        self.game = NoLimitTexasHoldem(AUTOMATIONS, False, ante, (small_blind, big_blind), big_blind)
        self.state = self.game(self.starting, self.n)
        self.holes = [[] for _ in range(self.n)]
        self.deals = []
        self.ev_payoffs = None
        self.advance()

    def seat(self, i):
        return self.order[i]

    def by_seat(self, values):
        out = [None] * self.n
        for i, v in enumerate(values):
            out[self.seat(i)] = v
        return out

    def draw(self, k=1):
        drawn, self.deck = self.deck[:k], self.deck[k:]
        return "".join(drawn)

    def advance(self):
        st = self.state
        while st.status and st.actor_index is None:
            if st.can_deal_hole():
                card = self.draw()
                self.holes[st.hole_dealee_index].append(card)
                st.deal_hole(card)
            elif st.can_burn_card():
                if self.ev_payoffs is None and self.is_all_in_runout():
                    self.ev_payoffs = self.compute_all_in_ev()
                st.burn_card(self.draw())
            elif st.can_deal_board():
                deal = {"street": STREETS[st.street_index], "pot": self.pot(), "stacks": self.by_seat(list(st.stacks))}
                new = self.draw(st.board_dealing_count)
                st.deal_board(new)
                self.deals.append(deal | {
                    "new_cards": [new[j:j + 2] for j in range(0, len(new), 2)],
                    "board_cards": self.board(),
                })
            else:
                raise RuntimeError("pokerkit is waiting on an unautomated operation")

    def board(self):
        return cards(c for row in self.state.board_cards for c in row)

    def pot(self):
        return self.state.total_pot_amount

    def is_all_in_runout(self):
        st = self.state
        live = [i for i in range(self.n) if st.statuses[i]]
        return len(live) >= 2 and sum(st.stacks[i] > 0 for i in live) <= 1

    def compute_all_in_ev(self):
        """Equity-adjusted payoffs at the all-in point, pot by pot (handles side pots)."""
        st = self.state
        board = self.board()
        live = [i for i in range(self.n) if st.statuses[i]]
        known = set(board) | {c for i in live for c in self.holes[i]}
        remaining = [f"{r}{s}" for r in "23456789TJQKA" for s in "cdhs" if f"{r}{s}" not in known]
        missing = 5 - len(board)
        if missing <= EV_EXACT_MAX_MISSING:
            runouts = list(combinations(remaining, missing))
        else:
            rng = random.Random("".join(self.deck))
            runouts = [rng.sample(remaining, missing) for _ in range(EV_SAMPLES)]

        pots = [(p.amount, [i for i in p.player_indices if st.statuses[i]]) for p in st.pots]
        winnings = [0.0] * self.n
        for runout in runouts:
            full = "".join(board) + "".join(runout)
            strength = {i: StandardHighHand.from_game("".join(self.holes[i]), full) for i in live}
            for amount, eligible in pots:
                best = max(strength[i] for i in eligible)
                winners = [i for i in eligible if strength[i] == best]
                for i in winners:
                    winnings[i] += amount / len(winners) / len(runouts)

        contributed = [self.starting[i] - st.stacks[i] for i in range(self.n)]
        return self.by_seat([round(winnings[i] - contributed[i], 2) for i in range(self.n)])

    def legal_actions(self):
        st = self.state
        call = st.checking_or_calling_amount
        can_raise = st.can_complete_bet_or_raise_to()
        return {
            "can_fold": st.can_fold(),
            "can_check": call == 0,
            "call_amount": call or 0,
            "can_bet_or_raise": can_raise,
            "min_raise_to": st.min_completion_betting_or_raising_to_amount if can_raise else None,
            "max_raise_to": st.max_completion_betting_or_raising_to_amount if can_raise else None,
            "current_bet": max(st.bets),
            "pot": self.pot(),
            "side_pots": [
                {"amount": p.amount, "eligible_seats": sorted(self.seat(i) for i in p.player_indices)}
                for p in st.pots
            ],
        }

    def apply(self, action, amount=None):
        st = self.state
        legal = self.legal_actions()
        match action:
            case "fold" if legal["can_fold"]:
                st.fold()
            case "check" if legal["can_check"]:
                st.check_or_call()
            case "call" if legal["call_amount"] > 0:
                st.check_or_call()
            case "bet" | "raise" if legal["can_bet_or_raise"] and amount is None:
                raise IllegalAction(f"{action} requires an amount (the total to bet/raise to)")
            case "bet" | "raise" if legal["can_bet_or_raise"]:
                if not legal["min_raise_to"] <= amount <= legal["max_raise_to"]:
                    raise IllegalAction(
                        f"{action} amount {amount} outside [{legal['min_raise_to']}, {legal['max_raise_to']}]"
                    )
                st.complete_bet_or_raise_to(amount)
            case "all_in" if legal["can_bet_or_raise"]:
                st.complete_bet_or_raise_to(legal["max_raise_to"])
            case "all_in" if legal["call_amount"] > 0:
                st.check_or_call()
            case _:
                raise IllegalAction(f"{action}{'' if amount is None else f' {amount}'} is not legal here")
        self.deals = []
        self.advance()

    def snapshot(self):
        st = self.state
        over = not st.status
        actor = st.actor_index
        snap = {
            "hand_over": over,
            "street": "showdown" if over else STREETS[st.street_index],
            "actor_seat": None if actor is None else self.seat(actor),
            "legal_actions": None if over else self.legal_actions(),
            "board_cards": self.board(),
            "stacks": self.by_seat(list(st.stacks)),
            "bets": self.by_seat(list(st.bets)),
            "folded_seats": sorted(self.seat(op.player_index) for op in st.operations if isinstance(op, Folding)),
            "all_in_seats": sorted(self.seat(i) for i in range(self.n) if st.statuses[i] and st.stacks[i] == 0),
            "hole_cards_by_seat": self.by_seat(self.holes),
            "deals": self.deals,
        }
        if over:
            payoffs = self.by_seat([st.stacks[i] - self.starting[i] for i in range(self.n)])
            shown = {}
            winners = set()
            pot_total = 0
            for op in st.operations:
                if isinstance(op, HoleCardsShowingOrMucking) and op.hole_cards:
                    shown[self.seat(op.player_index)] = cards(op.hole_cards)
                elif isinstance(op, ChipsPushing):
                    winners |= {self.seat(i) for i, a in enumerate(op.amounts) if a > 0}
                    pot_total += sum(op.amounts)
            snap |= {
                "payoffs": payoffs,
                "ending_stacks": self.by_seat(list(st.stacks)),
                "shown_cards": {str(k): v for k, v in sorted(shown.items())},
                "winners": sorted(winners),
                "pot_total": pot_total,
                "phh": HandHistory.from_game_state(self.game, st).dumps(),
                "all_in_ev_payoffs": self.ev_payoffs or payoffs,
            }
        return snap


def main():
    hand = None
    for line in sys.stdin:
        req = json.loads(line)
        try:
            if req["cmd"] == "start_hand":
                hand = Hand(**{k: v for k, v in req.items() if k not in ("id", "cmd")})
            elif req["cmd"] == "apply_action":
                hand.apply(req["action"], req.get("amount"))
            else:
                raise ValueError(f"unknown cmd {req['cmd']!r}")
            resp = {"id": req["id"], "ok": True, "result": hand.snapshot()}
        except IllegalAction as e:
            resp = {"id": req["id"], "ok": False,
                    "error": {"type": "illegal_action", "message": str(e), "legal_actions": hand.legal_actions()}}
        except Exception as e:  # keep the process alive; report to the caller
            resp = {"id": req["id"], "ok": False, "error": {"type": "engine_error", "message": f"{type(e).__name__}: {e}"}}
        print(json.dumps(resp), flush=True)


if __name__ == "__main__":
    main()
