'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { encounters } from '@/lib/api';
import type { AttackRequest, AttackResult } from '@/lib/api';
import { queryClient, queryKeys } from '@/lib/queryClient';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { DieIcon } from '@/components/ui/DieIcon';
import { DieSelect } from '@/components/ui/DieSelect';
import type { EncounterCombatant } from '@/components/combat/CombatView';

interface Props {
  campaignId: string;
  encounterId: string;
  attacker: EncounterCombatant;
  combatants: EncounterCombatant[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

// Minimal shape of an attack extracted from an enemy stat block. The fields
// mirror how SRD / DM Beyond monster actions typically surface in a combatant
// profile, with a tolerant parser (see extractAttacks below) for desc-only
// entries.
interface EnemyAttack {
  name: string;
  attackBonus: number;
  diceCount: number;
  diceSides: number;
  damageBonus: number;
  damageType: string;
}

type Advantage = 'none' | 'advantage' | 'disadvantage';
type Stage = 'to_hit' | 'miss' | 'damage' | 'resolved';

// Pull an `attack_bonus` / `damage_dice` style entry out of a profile.actions
// row. Falls back to regex parsing of the `desc` string when the structured
// fields are missing (common for hand-imported stat blocks).
function parseActionEntry(raw: unknown): EnemyAttack | null {
  if (!raw || typeof raw !== 'object') return null;
  const entry = raw as Record<string, unknown>;
  const name = typeof entry.name === 'string' ? entry.name : null;
  if (!name) return null;

  const desc = typeof entry.desc === 'string' ? entry.desc : '';

  const structuredBonus =
    typeof entry.attack_bonus === 'number' ? entry.attack_bonus : null;
  const structuredDice =
    typeof entry.damage_dice === 'string' ? entry.damage_dice : null;
  const structuredDamageBonus =
    typeof entry.damage_bonus === 'number' ? entry.damage_bonus : null;
  const structuredDamageType =
    typeof entry.damage_type === 'string' ? entry.damage_type : null;

  // Regex fallbacks from the desc string.
  const descBonusMatch = desc.match(/([+-]\d+)\s+to hit/i);
  const descDiceMatch = desc.match(/\((\d+)\s*d\s*(\d+)\s*([+-]\s*\d+)?\)/i);
  const descTypeMatch = desc.match(
    /\b(acid|bludgeoning|cold|fire|force|lightning|necrotic|piercing|poison|psychic|radiant|slashing|thunder)\b/i
  );

  const attackBonus = structuredBonus ?? (descBonusMatch ? parseInt(descBonusMatch[1], 10) : 0);
  let diceCount = 0;
  let diceSides = 0;
  let damageBonus = structuredDamageBonus ?? 0;

  if (structuredDice) {
    const match = structuredDice.match(/(\d+)\s*d\s*(\d+)\s*([+-]\s*\d+)?/i);
    if (match) {
      diceCount = parseInt(match[1], 10);
      diceSides = parseInt(match[2], 10);
      if (match[3] && structuredDamageBonus === null) {
        damageBonus = parseInt(match[3].replace(/\s+/g, ''), 10);
      }
    }
  } else if (descDiceMatch) {
    diceCount = parseInt(descDiceMatch[1], 10);
    diceSides = parseInt(descDiceMatch[2], 10);
    if (descDiceMatch[3]) {
      damageBonus = parseInt(descDiceMatch[3].replace(/\s+/g, ''), 10);
    }
  }

  const damageType = structuredDamageType ?? (descTypeMatch ? descTypeMatch[1].toLowerCase() : '');

  // Require at least attack bonus or dice; otherwise it probably isn't an
  // attack action (e.g. "Multiattack" or lore text).
  if (attackBonus === 0 && diceCount === 0) {
    if (!/to hit/i.test(desc)) return null;
  }

  return {
    name,
    attackBonus,
    diceCount,
    diceSides,
    damageBonus,
    damageType,
  };
}

function extractAttacks(profile: Record<string, unknown> | null | undefined): EnemyAttack[] {
  if (!profile) return [];
  const candidates: unknown[] = [];
  const push = (val: unknown) => {
    if (Array.isArray(val)) candidates.push(...val);
  };
  push(profile.actions);
  push(profile.attacks);
  push((profile as { bonus_actions?: unknown }).bonus_actions);
  const out: EnemyAttack[] = [];
  for (const entry of candidates) {
    const parsed = parseActionEntry(entry);
    if (parsed) out.push(parsed);
  }
  // Dedupe by name.
  const seen = new Set<string>();
  return out.filter((a) => {
    const key = a.name.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function DmEnemyAttackDialog({
  campaignId,
  encounterId,
  attacker,
  combatants,
  open,
  onOpenChange,
}: Props) {
  const availableAttacks = useMemo(
    () => extractAttacks(attacker.profile ?? null),
    [attacker.profile]
  );

  const [selectedIndex, setSelectedIndex] = useState(0);
  const [manualMode, setManualMode] = useState(availableAttacks.length === 0);
  const [manualName, setManualName] = useState('');
  const [manualAttackBonus, setManualAttackBonus] = useState('0');
  const [manualDiceCount, setManualDiceCount] = useState('1');
  const [manualDiceSides, setManualDiceSides] = useState('6');
  const [manualDamageBonus, setManualDamageBonus] = useState('0');
  const [manualDamageType, setManualDamageType] = useState('');

  const [targetId, setTargetId] = useState('');
  const [advantage, setAdvantage] = useState<Advantage>('none');
  const [d20A, setD20A] = useState('');
  const [d20B, setD20B] = useState('');
  const [damageDice, setDamageDice] = useState<string[]>([]);
  const [stage, setStage] = useState<Stage>('to_hit');
  const [toHit, setToHit] = useState<{ d20: number; total: number; hit: boolean; critical: boolean } | null>(null);
  const [finalResult, setFinalResult] = useState<AttackResult | null>(null);
  // One-shot guard so the Action slot is consumed exactly once per
  // open-and-resolve cycle, even though Miss and Damage are separate
  // submit paths that both call the attack endpoint.
  const actionLoggedRef = useRef(false);

  // Reset form state when the dialog opens or the attacker changes.
  useEffect(() => {
    if (!open) return;
    setSelectedIndex(0);
    setManualMode(availableAttacks.length === 0);
    setTargetId('');
    setAdvantage('none');
    setD20A('');
    setD20B('');
    setDamageDice([]);
    setStage('to_hit');
    setToHit(null);
    setFinalResult(null);
    actionLoggedRef.current = false;
    attackMutation.reset();
  }, [open, attacker.combatantId, availableAttacks.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const targets = useMemo(
    () =>
      combatants.filter(
        (c) =>
          c.combatantId !== attacker.combatantId &&
          !c.isDefeated &&
          c.type !== 'enemy'
      ),
    [combatants, attacker.combatantId]
  );
  const target = targets.find((t) => t.combatantId === targetId) ?? null;

  const selectedAttack: EnemyAttack | null = manualMode
    ? {
        name: manualName || 'Attack',
        attackBonus: parseInt(manualAttackBonus, 10) || 0,
        diceCount: parseInt(manualDiceCount, 10) || 0,
        diceSides: parseInt(manualDiceSides, 10) || 0,
        damageBonus: parseInt(manualDamageBonus, 10) || 0,
        damageType: manualDamageType,
      }
    : availableAttacks[selectedIndex] ?? null;

  const needSecondD20 = advantage !== 'none';

  function resolveToHit() {
    if (!selectedAttack || !target) return;
    const a = parseInt(d20A, 10);
    if (isNaN(a)) return;
    let d20 = a;
    if (needSecondD20) {
      const b = parseInt(d20B, 10);
      if (isNaN(b)) return;
      d20 = advantage === 'advantage' ? Math.max(a, b) : Math.min(a, b);
    }
    const total = d20 + selectedAttack.attackBonus;
    const isCritical = d20 === 20;
    const autoMiss = d20 === 1;
    const targetAc = target.ac ?? null;
    const isHit = !autoMiss && (targetAc === null || isCritical || total >= targetAc);
    const resolved = { d20, total, hit: isHit, critical: isCritical };
    setToHit(resolved);
    if (!isHit) {
      // Auto-log the miss immediately — no manual button needed.
      const b = parseInt(d20B, 10);
      attackMutation.mutate({
        attackerId: attacker.combatantId,
        targetId: target.combatantId,
        d20FaceValue: a,
        d20FaceValue2: needSecondD20 && !isNaN(b) ? b : undefined,
        damageDice: [],
        damageBonus: selectedAttack.damageBonus,
        damageType: selectedAttack.damageType || undefined,
        attackBonus: selectedAttack.attackBonus,
        advantage,
      });
      setStage('miss');
    } else {
      setDamageDice(
        Array.from({ length: selectedAttack.diceCount }, () => '')
      );
      setStage('damage');
    }
  }

  const logActionMutation = useMutation({
    mutationFn: () =>
      encounters.logTurnAction(campaignId, encounterId, attacker.combatantId, {
        actionSlot: 'action',
        actionKind: 'attack',
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: queryKeys.encounters.detail(campaignId, encounterId),
      });
    },
  });

  function consumeAttackActionOnce() {
    if (actionLoggedRef.current) return;
    actionLoggedRef.current = true;
    // If the Action slot was already spent this turn (e.g. a monster's
    // Multiattack ran earlier, or the DM used "More…" → some other Action
    // first), don't re-log.
    if (attacker.actionUsed) return;
    logActionMutation.mutate();
  }

  const attackMutation = useMutation({
    mutationFn: (payload: AttackRequest) => encounters.attack(campaignId, encounterId, payload),
    onSuccess: (res) => {
      setFinalResult(res);
      setStage('resolved');
      // Commit the Action only once the attack has actually resolved on
      // the server — dismissing the dialog mid-roll must not burn the slot.
      consumeAttackActionOnce();
      queryClient.invalidateQueries({
        queryKey: queryKeys.encounters.detail(campaignId, encounterId),
      });
    },
  });

  function submitAttack() {
    if (!selectedAttack || !target || !toHit) return;
    const a = parseInt(d20A, 10);
    const b = parseInt(d20B, 10);
    attackMutation.mutate({
      attackerId: attacker.combatantId,
      targetId: target.combatantId,
      d20FaceValue: a,
      d20FaceValue2: needSecondD20 && !isNaN(b) ? b : undefined,
      damageDice: damageDice.map((v) => parseInt(v, 10) || 0),
      damageBonus: selectedAttack.damageBonus,
      damageType: selectedAttack.damageType || undefined,
      attackBonus: selectedAttack.attackBonus,
      advantage,
    });
  }

  function close() {
    onOpenChange(false);
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{attacker.name} Attacks</DialogTitle>
          <DialogDescription>
            Pick a target and a monster attack, then roll to hit and (on a hit) damage.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          {/* Attack picker / manual toggle */}
          <div>
            <label className="text-xs uppercase tracking-wide text-muted-foreground">
              Attack
            </label>
            {availableAttacks.length > 0 && !manualMode ? (
              <select
                value={selectedIndex}
                onChange={(e) => setSelectedIndex(parseInt(e.target.value, 10))}
                disabled={stage !== 'to_hit'}
                className="mt-1 flex h-9 w-full rounded-md border border-input bg-background px-3 text-sm disabled:opacity-60"
              >
                {availableAttacks.map((a, idx) => (
                  <option key={`${a.name}-${idx}`} value={idx}>
                    {a.name} — {a.attackBonus >= 0 ? '+' : ''}
                    {a.attackBonus} to hit
                    {a.diceCount > 0 ? `, ${a.diceCount}d${a.diceSides}` : ''}
                    {a.damageBonus !== 0 ? `${a.damageBonus >= 0 ? '+' : ''}${a.damageBonus}` : ''}
                    {a.damageType ? ` ${a.damageType}` : ''}
                  </option>
                ))}
              </select>
            ) : (
              <div className="mt-1 space-y-2 rounded-md border border-zinc-800 bg-zinc-900/40 p-2">
                <Input
                  value={manualName}
                  onChange={(e) => setManualName(e.target.value)}
                  placeholder="Attack name (e.g. Claw)"
                  className="h-8"
                  disabled={stage !== 'to_hit'}
                />
                <div className="grid grid-cols-2 gap-2">
                  <label className="text-[11px] uppercase text-muted-foreground">
                    Attack bonus
                    <Input
                      type="number"
                      value={manualAttackBonus}
                      onChange={(e) => setManualAttackBonus(e.target.value)}
                      className="h-8 mt-1"
                      disabled={stage !== 'to_hit'}
                    />
                  </label>
                  <label className="text-[11px] uppercase text-muted-foreground">
                    Damage type
                    <Input
                      value={manualDamageType}
                      onChange={(e) => setManualDamageType(e.target.value)}
                      placeholder="e.g. slashing"
                      className="h-8 mt-1"
                      disabled={stage !== 'to_hit'}
                    />
                  </label>
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <label className="text-[11px] uppercase text-muted-foreground">
                    Dice
                    <Input
                      type="number"
                      min={0}
                      value={manualDiceCount}
                      onChange={(e) => setManualDiceCount(e.target.value)}
                      className="h-8 mt-1"
                      disabled={stage !== 'to_hit'}
                    />
                  </label>
                  <label className="text-[11px] uppercase text-muted-foreground">
                    Sides
                    <select
                      value={manualDiceSides}
                      onChange={(e) => setManualDiceSides(e.target.value)}
                      className="h-8 mt-1 w-full rounded-md border border-input bg-background px-2 text-xs"
                      disabled={stage !== 'to_hit'}
                    >
                      {[4, 6, 8, 10, 12, 20, 100].map((s) => (
                        <option key={s} value={s}>d{s}</option>
                      ))}
                    </select>
                  </label>
                  <label className="text-[11px] uppercase text-muted-foreground">
                    Dmg bonus
                    <Input
                      type="number"
                      value={manualDamageBonus}
                      onChange={(e) => setManualDamageBonus(e.target.value)}
                      className="h-8 mt-1"
                      disabled={stage !== 'to_hit'}
                    />
                  </label>
                </div>
              </div>
            )}
            {availableAttacks.length > 0 && stage === 'to_hit' && (
              <button
                type="button"
                onClick={() => setManualMode((m) => !m)}
                className="mt-1 text-[11px] text-muted-foreground hover:text-foreground underline"
              >
                {manualMode ? 'Use stat-block attacks' : 'Enter attack manually'}
              </button>
            )}
          </div>

          {/* Target picker */}
          <div>
            <label className="text-xs uppercase tracking-wide text-muted-foreground">
              Target
            </label>
            <select
              value={targetId}
              onChange={(e) => setTargetId(e.target.value)}
              disabled={stage !== 'to_hit'}
              className="mt-1 flex h-9 w-full rounded-md border border-input bg-background px-3 text-sm disabled:opacity-60"
            >
              <option value="">Select…</option>
              {targets.map((c) => (
                <option key={c.combatantId} value={c.combatantId}>
                  {c.name}
                  {c.ac !== null ? ` (AC ${c.ac})` : ''}
                  {c.hpCurrent !== null && c.hpMax !== null
                    ? ` — ${c.hpCurrent}/${c.hpMax} HP`
                    : ''}
                </option>
              ))}
            </select>
          </div>

          {stage === 'to_hit' && (
            <div>
              <label className="text-xs uppercase tracking-wide text-muted-foreground">
                Advantage
              </label>
              <select
                value={advantage}
                onChange={(e) => setAdvantage(e.target.value as Advantage)}
                className="mt-1 flex h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
              >
                <option value="none">Normal</option>
                <option value="advantage">Advantage</option>
                <option value="disadvantage">Disadvantage</option>
              </select>
            </div>
          )}

          {/* Stage 1: to-hit */}
          {stage === 'to_hit' && selectedAttack && (
            <div className="rounded-md border border-zinc-800 bg-zinc-900/40 p-3 space-y-3">
              <div className="flex items-center gap-3">
                <DieIcon dice="1d20" size={48} />
                <div className="flex-1">
                  <p className="text-xs text-muted-foreground">
                    Roll <span className="font-semibold text-foreground">1d20</span>, then add{' '}
                    <span className="font-semibold text-foreground">
                      {selectedAttack.attackBonus >= 0 ? '+' : ''}
                      {selectedAttack.attackBonus}
                    </span>
                  </p>
                  <div className="grid grid-cols-2 gap-2 mt-1">
                    <Input
                      type="number"
                      min={1}
                      max={20}
                      value={d20A}
                      onChange={(e) => setD20A(e.target.value)}
                      placeholder="d20"
                      className="h-8"
                    />
                    {needSecondD20 && (
                      <Input
                        type="number"
                        min={1}
                        max={20}
                        value={d20B}
                        onChange={(e) => setD20B(e.target.value)}
                        placeholder="d20 (2nd)"
                        className="h-8"
                      />
                    )}
                  </div>
                </div>
              </div>

              <Button
                className="w-full"
                onClick={resolveToHit}
                disabled={!target || !d20A || (needSecondD20 && !d20B)}
              >
                Roll to Hit
              </Button>
            </div>
          )}

          {/* Miss */}
          {stage === 'miss' && toHit && target && selectedAttack && (
            <div className="rounded-md border border-zinc-700 bg-zinc-900 p-3 space-y-2">
              <p className="text-base font-semibold">Miss</p>
              <p className="text-xs text-muted-foreground">
                d20 {toHit.d20} · total {toHit.total} vs AC {target.ac ?? '—'}
                {advantage !== 'none' ? ` (${advantage})` : ''}
              </p>
              {attackMutation.isError && (
                <p className="text-xs text-destructive">Failed to log miss.</p>
              )}
              <Button variant="outline" className="w-full" onClick={close} disabled={attackMutation.isPending}>
                {attackMutation.isPending ? 'Logging…' : 'Close'}
              </Button>
            </div>
          )}

          {/* Damage */}
          {stage === 'damage' && toHit && target && selectedAttack && (
            <div className="rounded-md border border-emerald-800/60 bg-emerald-950/20 p-3 space-y-3">
              <div>
                <p
                  className={`text-base font-semibold ${
                    toHit.critical ? 'text-yellow-300' : 'text-emerald-300'
                  }`}
                >
                  {toHit.critical ? 'Critical Hit!' : 'Hit!'}
                </p>
                <p className="text-xs text-muted-foreground">
                  d20 {toHit.d20} · total {toHit.total} vs AC {target.ac ?? '—'} · {target.name}
                </p>
              </div>

              {selectedAttack.diceCount > 0 && selectedAttack.diceSides > 0 ? (
                <div className="flex items-center gap-3">
                  <DieIcon
                    sides={selectedAttack.diceSides as 4 | 6 | 8 | 10 | 12 | 20 | 100}
                    size={48}
                  />
                  <div className="flex-1">
                    <p className="text-xs text-muted-foreground">
                      Roll{' '}
                      <span className="font-semibold text-foreground">
                        {damageDice.length}d{selectedAttack.diceSides}
                      </span>
                      {selectedAttack.damageBonus !== 0
                        ? ` ${selectedAttack.damageBonus >= 0 ? '+' : ''}${selectedAttack.damageBonus}`
                        : ''}
                      {toHit.critical ? (
                        <span className="ml-1 text-yellow-300">(doubled on crit)</span>
                      ) : null}
                    </p>
                    <div
                      className="grid gap-1 mt-1"
                      style={{
                        gridTemplateColumns: `repeat(${Math.min(damageDice.length, 4)}, 1fr)`,
                      }}
                    >
                      {damageDice.map((v, i) => (
                        <Input
                          key={i}
                          type="number"
                          min={1}
                          max={selectedAttack.diceSides}
                          value={v}
                          onChange={(e) => {
                            const next = [...damageDice];
                            next[i] = e.target.value;
                            setDamageDice(next);
                          }}
                          placeholder={`d${selectedAttack.diceSides}`}
                          className="h-8 text-sm"
                        />
                      ))}
                    </div>
                  </div>
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">
                  No damage dice configured on this attack — apply will deal only the bonus.
                </p>
              )}

              <Button
                className="w-full"
                onClick={() => submitAttack()}
                disabled={
                  attackMutation.isPending ||
                  (selectedAttack.diceCount > 0 &&
                    damageDice.filter(Boolean).length !== damageDice.length)
                }
              >
                {attackMutation.isPending ? 'Applying…' : 'Apply Damage'}
              </Button>
              {attackMutation.isError && (
                <p className="text-xs text-destructive">Failed to apply damage.</p>
              )}
            </div>
          )}

          {/* Resolved */}
          {stage === 'resolved' && finalResult && (
            <div className="rounded-md border border-zinc-700 bg-zinc-900 p-3 space-y-2">
              <p className="text-base font-semibold">
                {finalResult.critical ? 'Critical Hit!' : finalResult.hit ? 'Hit' : 'Miss'}
              </p>
              <p className="text-xs text-muted-foreground">
                d20 {finalResult.d20} · total {finalResult.attackTotal} vs AC{' '}
                {finalResult.targetAc ?? '—'}
              </p>
              {finalResult.hit && finalResult.finalDamage !== undefined && (
                <p className="text-xs text-muted-foreground">
                  {finalResult.finalDamage} {finalResult.damageType ?? ''} damage → HP{' '}
                  {finalResult.hpCurrent}
                </p>
              )}
              <Button variant="outline" className="w-full" onClick={close}>
                Close
              </Button>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
