// Dice-expression helpers for roll hints like "2d6+3" or "1d8+1d6-1".

export interface DiceTerm {
  count: number;
  sides: number;
}

export interface ParsedDice {
  dice: DiceTerm[];
  bonus: number;
}

/** Parses NdM / +K terms. Returns null for anything that isn't dice notation. */
export function parseDiceExpression(expr: string | null | undefined): ParsedDice | null {
  const cleaned = (expr ?? '').replace(/\s+/g, '').toLowerCase();
  if (!cleaned) return null;
  const terms = cleaned.match(/[+-]?[^+-]+/g);
  if (!terms) return null;
  const dice: DiceTerm[] = [];
  let bonus = 0;
  for (const raw of terms) {
    const sign = raw.startsWith('-') ? -1 : 1;
    const term = raw.replace(/^[+-]/, '');
    const diceMatch = term.match(/^(\d*)d(\d+)$/);
    if (diceMatch) {
      const count = diceMatch[1] ? Number.parseInt(diceMatch[1], 10) : 1;
      const sides = Number.parseInt(diceMatch[2], 10);
      if (sign < 0 || count < 1 || count > 100 || sides < 2 || sides > 100) return null;
      dice.push({ count, sides });
    } else if (/^\d+$/.test(term)) {
      bonus += sign * Number.parseInt(term, 10);
    } else {
      return null;
    }
  }
  return { dice, bonus };
}

/** Rolls a dice expression; the total never goes below 0. */
export function rollDiceExpression(expr: string | null | undefined): number | null {
  const parsed = parseDiceExpression(expr);
  if (!parsed) return null;
  let total = parsed.bonus;
  for (const { count, sides } of parsed.dice) {
    for (let i = 0; i < count; i += 1) total += 1 + Math.floor(Math.random() * sides);
  }
  return Math.max(0, total);
}
