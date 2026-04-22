'use client';

import { useState, useMemo, useEffect, useRef } from 'react';
import { useQuery, useMutation } from '@tanstack/react-query';
import { characters, encounters } from '@/lib/api';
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
import type { EncounterCombatant } from '@/components/combat/CombatantCard';

interface Props {
  campaignId: string;
  encounterId: string;
  attacker: EncounterCombatant;
  combatants: EncounterCombatant[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

type AttackResult = Awaited<ReturnType<typeof encounters.attackFromSheet>>;

interface SheetAttack {
  name: string;
  attackBonus: number;
  damage: string | null;
  damageType: string | null;
}

// Returns true if two attacks look like the same entry (DM Beyond can emit
// the same weapon twice — once as an inventory item and once as a class
// action — which used to show up as duplicate dropdown options).
function sameAttack(a: SheetAttack, b: SheetAttack): boolean {
  return (
    a.name.trim().toLowerCase() === b.name.trim().toLowerCase() &&
    (a.damage ?? '') === (b.damage ?? '') &&
    a.attackBonus === b.attackBonus
  );
}

function dedupeAttacks(list: SheetAttack[]): SheetAttack[] {
  const out: SheetAttack[] = [];
  for (const a of list) {
    if (!out.some((existing) => sameAttack(existing, a))) out.push(a);
  }
  return out;
}

// Parse a damage spec like "1d8+3" → { count: 1, sides: 8, bonus: 3 }. Used
// as a fallback when the backend did not send dice metadata (e.g. when a DM
// Beyond import left the damage string blank).
function parseDice(dice: string | null | undefined): { count: number; sides: number; bonus: number } {
  if (!dice) return { count: 0, sides: 0, bonus: 0 };
  const match = dice.match(/(\d+)d(\d+)([+-]\s*\d+)?/);
  if (!match) return { count: 0, sides: 0, bonus: 0 };
  return {
    count: parseInt(match[1], 10),
    sides: parseInt(match[2], 10),
    bonus: match[3] ? parseInt(match[3].replace(/\s+/g, ''), 10) : 0,
  };
}

type Stage = 'to_hit' | 'miss' | 'damage' | 'resolved';

export function CharacterAttackDialog({
  campaignId,
  encounterId,
  attacker,
  combatants,
  open,
  onOpenChange,
}: Props) {
  const [selectedAttackIndex, setSelectedAttackIndex] = useState(0);
  const [targetId, setTargetId] = useState('');
  const [attackRange, setAttackRange] = useState<'melee' | 'ranged'>('melee');
  const [advantageOverride, setAdvantageOverride] = useState<
    'auto' | 'none' | 'advantage' | 'disadvantage'
  >('auto');
  const [d20A, setD20A] = useState('');
  const [d20B, setD20B] = useState('');
  const [damageDice, setDamageDice] = useState<string[]>([]);
  const [stage, setStage] = useState<Stage>('to_hit');
  const [toHitResult, setToHitResult] = useState<AttackResult | null>(null);
  const [finalResult, setFinalResult] = useState<AttackResult | null>(null);
  const [strikeCount, setStrikeCount] = useState(0);
  // Guards against double-logging the Action when the player rolls to-hit
  // and then applies damage within a single dialog session.
  const actionLoggedRef = useRef(false);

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
    // If the Action slot was already spent earlier this turn (e.g. Extra
    // Attack on the second swing), don't re-log — the server flag is already
    // set and we'd just be appending a duplicate turn-action row.
    if (attacker.actionUsed) return;
    logActionMutation.mutate();
  }

  // Clear the one-shot guard whenever the dialog is (re)opened so each
  // open-and-roll cycle still consumes the Action on the first successful
  // roll. Closing without rolling means we never called the guard, so no
  // action is consumed.
  useEffect(() => {
    if (open) {
      actionLoggedRef.current = false;
      setStrikeCount(0);
    }
  }, [open]);

  const { data: characterDetail } = useQuery({
    queryKey: queryKeys.characters.detail(campaignId, attacker.characterId ?? ''),
    queryFn: () => characters.get(campaignId, attacker.characterId!),
    enabled: open && !!attacker.characterId,
  });

  const maxAttacks = useMemo(() => {
    const t = characterDetail?.traits?.find(
      (tr) => tr.slug === 'extra-attack' || /extra attack/i.test(tr.name)
    );
    if (!t) return 1;
    if (/\(3\)/i.test(t.name)) return 4;
    if (/\(2\)/i.test(t.name)) return 3;
    return 2;
  }, [characterDetail?.traits]);

  const attacks = useMemo<SheetAttack[]>(
    () => dedupeAttacks(characterDetail?.attacks ?? []),
    [characterDetail?.attacks]
  );
  const attack = attacks[selectedAttackIndex];

  const needSecondD20 = advantageOverride !== 'none' && advantageOverride !== 'auto';

  // Damage-roll spec used in the damage stage. The server always tells us
  // exactly what to roll on the to-hit response; we parse the sheet's damage
  // field as a fallback for the initial preview.
  const serverDamageDiceCount =
    toHitResult?.damageDiceCount ?? parseDice(attack?.damage).count;
  const serverDamageDiceSides =
    toHitResult?.damageDiceSides ?? parseDice(attack?.damage).sides;
  const serverDamageBonus =
    toHitResult?.damageBonus ?? parseDice(attack?.damage).bonus;
  const critical = toHitResult?.critical ?? false;
  const requiredDamageRolls = critical
    ? serverDamageDiceCount * 2
    : serverDamageDiceCount;

  const toHitMutation = useMutation({
    mutationFn: () =>
      encounters.attackFromSheet(campaignId, encounterId, {
        attackerId: attacker.combatantId,
        targetId,
        attackName: attack?.name ?? '',
        d20FaceValue: parseInt(d20A, 10),
        d20FaceValue2: d20B ? parseInt(d20B, 10) : undefined,
        advantageOverride:
          advantageOverride === 'auto'
            ? undefined
            : (advantageOverride as 'none' | 'advantage' | 'disadvantage'),
        attackRange,
      }),
    onSuccess: (res) => {
      queryClient.invalidateQueries({
        queryKey: queryKeys.encounters.detail(campaignId, encounterId),
      });
      // Commit the Action only now that the player has actually rolled.
      consumeAttackActionOnce();
      if (!res.hit) {
        setToHitResult(res);
        setStage('miss');
        return;
      }
      setToHitResult(res);
      setDamageDice([]);
      setStage('damage');
    },
  });

  const applyDamageMutation = useMutation({
    mutationFn: () =>
      encounters.attackFromSheet(campaignId, encounterId, {
        attackerId: attacker.combatantId,
        targetId,
        attackName: attack?.name ?? '',
        d20FaceValue: parseInt(d20A, 10),
        d20FaceValue2: d20B ? parseInt(d20B, 10) : undefined,
        damageDice: damageDice.map((v) => parseInt(v, 10) || 0),
        advantageOverride:
          advantageOverride === 'auto'
            ? undefined
            : (advantageOverride as 'none' | 'advantage' | 'disadvantage'),
        attackRange,
      }),
    onSuccess: (res) => {
      setFinalResult(res);
      setStage('resolved');
      queryClient.invalidateQueries({
        queryKey: queryKeys.encounters.detail(campaignId, encounterId),
      });
    },
  });

  // A player can't attack their own party. Exclude other player characters
  // when the attacker is one — and always exclude self + defeated.
  const attackerIsPlayer = attacker.type === 'player_character' || attacker.type === 'player';
  const targetOptions = combatants.filter(
    (c) =>
      c.combatantId !== attacker.combatantId &&
      !c.isDefeated &&
      !(attackerIsPlayer && (c.type === 'player_character' || c.type === 'player'))
  );

  function resetAll() {
    setD20A('');
    setD20B('');
    setDamageDice([]);
    setToHitResult(null);
    setFinalResult(null);
    setStage('to_hit');
  }

  // When the attack choice changes, clear inputs/results so we're never
  // applying damage dice keyed to the old weapon's spec.
  useEffect(() => {
    resetAll();
  }, [selectedAttackIndex, targetId]);

  const targetName = useMemo(
    () => targetOptions.find((t) => t.combatantId === targetId)?.name ?? '',
    [targetOptions, targetId]
  );

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) resetAll();
        onOpenChange(next);
      }}
    >
      <DialogContent className="max-w-md max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Attack</DialogTitle>
          <DialogDescription>
            Step 1: roll to hit. Step 2 (only on a hit): roll damage.
          </DialogDescription>
        </DialogHeader>

        {attacks.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No attacks are listed on this character sheet. Sync from D&amp;D Beyond, or use
            the custom attack prompt instead.
          </p>
        ) : (
          <div className="space-y-3">
            {/* --- Attack + target pickers (locked after first roll) --- */}
            <div>
              <label className="text-xs uppercase tracking-wide text-muted-foreground">
                Weapon / Attack
              </label>
              <select
                value={selectedAttackIndex}
                onChange={(e) => setSelectedAttackIndex(parseInt(e.target.value, 10))}
                disabled={stage !== 'to_hit'}
                className="mt-1 flex h-9 w-full rounded-md border border-input bg-background px-3 text-sm disabled:opacity-60"
              >
                {attacks.map((a, idx) => (
                  <option key={`${a.name}-${idx}`} value={idx}>
                    {a.name} — +{a.attackBonus} to hit, {a.damage ?? '—'}{' '}
                    {a.damageType ?? ''}
                  </option>
                ))}
              </select>
            </div>

            <div className="grid grid-cols-2 gap-2">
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
                  {targetOptions.map((c) => (
                    <option key={c.combatantId} value={c.combatantId}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-xs uppercase tracking-wide text-muted-foreground">
                  Range
                </label>
                <select
                  value={attackRange}
                  onChange={(e) => setAttackRange(e.target.value as 'melee' | 'ranged')}
                  disabled={stage !== 'to_hit'}
                  className="mt-1 flex h-9 w-full rounded-md border border-input bg-background px-3 text-sm disabled:opacity-60"
                >
                  <option value="melee">Melee</option>
                  <option value="ranged">Ranged</option>
                </select>
              </div>
            </div>

            {stage === 'to_hit' && (
              <div>
                <label className="text-xs uppercase tracking-wide text-muted-foreground">
                  Advantage
                </label>
                <select
                  value={advantageOverride}
                  onChange={(e) =>
                    setAdvantageOverride(
                      e.target.value as 'auto' | 'none' | 'advantage' | 'disadvantage'
                    )
                  }
                  className="mt-1 flex h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
                >
                  <option value="auto">Auto (derive from conditions)</option>
                  <option value="none">Normal</option>
                  <option value="advantage">Advantage</option>
                  <option value="disadvantage">Disadvantage</option>
                </select>
              </div>
            )}

            {/* --- Stage 1: to-hit --- */}
            {stage === 'to_hit' && (
              <div className="rounded-md border border-zinc-800 bg-zinc-900/40 p-3 space-y-3">
                <div className="flex items-center gap-3">
                  <DieIcon dice="1d20" size={48} />
                  <div className="flex-1">
                    <p className="text-xs text-muted-foreground">
                      Roll <span className="font-semibold text-foreground">1d20</span>, then
                      add{' '}
                      <span className="font-semibold text-foreground">
                        {attack && attack.attackBonus >= 0 ? '+' : ''}
                        {attack?.attackBonus ?? 0}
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
                  onClick={() => toHitMutation.mutate()}
                  disabled={
                    !attack ||
                    !targetId ||
                    !d20A ||
                    toHitMutation.isPending ||
                    (needSecondD20 && !d20B)
                  }
                >
                  {toHitMutation.isPending ? 'Rolling…' : 'Roll to Hit'}
                </Button>
                {toHitMutation.isError && (
                  <p className="text-xs text-destructive">Failed to resolve attack.</p>
                )}
              </div>
            )}

            {/* --- Miss result --- */}
            {stage === 'miss' && toHitResult && (
              <div className="rounded-md border border-zinc-700 bg-zinc-900 p-3 space-y-2">
                <p className="text-base font-semibold">Miss</p>
                <p className="text-xs text-muted-foreground">
                  d20 {toHitResult.d20} · total {toHitResult.attackTotal} vs AC{' '}
                  {toHitResult.targetAc ?? '—'}
                  {toHitResult.advantage !== 'none' ? ` (${toHitResult.advantage})` : ''}
                </p>
                <Button
                  variant="outline"
                  className="w-full"
                  onClick={() => {
                    resetAll();
                    onOpenChange(false);
                  }}
                >
                  Close
                </Button>
              </div>
            )}

            {/* --- Stage 2: damage --- */}
            {stage === 'damage' && toHitResult && (
              <div className="rounded-md border border-emerald-800/60 bg-emerald-950/20 p-3 space-y-3">
                <div className="space-y-1">
                  <p
                    className={`text-base font-semibold ${
                      critical ? 'text-yellow-300' : 'text-emerald-300'
                    }`}
                  >
                    {critical ? 'Critical Hit!' : 'Hit!'}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    d20 {toHitResult.d20} · total {toHitResult.attackTotal} vs AC{' '}
                    {toHitResult.targetAc ?? '—'}
                    {toHitResult.advantage !== 'none' ? ` (${toHitResult.advantage})` : ''}
                    {targetName ? ` · ${targetName}` : ''}
                  </p>
                </div>

                {serverDamageDiceCount > 0 && serverDamageDiceSides > 0 ? (
                  <div className="flex items-center gap-3">
                    <DieIcon
                      sides={serverDamageDiceSides as 4 | 6 | 8 | 10 | 12 | 20 | 100}
                      size={48}
                    />
                    <div className="flex-1">
                      <p className="text-xs text-muted-foreground">
                        Roll{' '}
                        <span className="font-semibold text-foreground">
                          {requiredDamageRolls}d{serverDamageDiceSides}
                        </span>
                        {serverDamageBonus !== 0
                          ? ` ${serverDamageBonus >= 0 ? '+' : ''}${serverDamageBonus}`
                          : ''}
                        {critical ? (
                          <span className="ml-1 text-yellow-300">(dice doubled on crit)</span>
                        ) : null}
                      </p>
                      <div
                        className="grid gap-1 mt-1"
                        style={{
                          gridTemplateColumns: `repeat(${Math.min(requiredDamageRolls, 4)}, 1fr)`,
                        }}
                      >
                        {Array.from({ length: requiredDamageRolls }).map((_, i) => (
                          <Input
                            key={i}
                            type="number"
                            min={1}
                            max={serverDamageDiceSides}
                            value={damageDice[i] ?? ''}
                            onChange={(e) => {
                              const next = [...damageDice];
                              next[i] = e.target.value;
                              setDamageDice(next);
                            }}
                            placeholder={`d${serverDamageDiceSides}`}
                            className="h-8 text-sm"
                          />
                        ))}
                      </div>
                    </div>
                  </div>
                ) : serverDamageBonus > 0 ? (
                  <p className="text-xs text-muted-foreground">
                    Flat damage:{' '}
                    <span className="font-semibold text-foreground">{serverDamageBonus}</span>
                    {' '}(no dice — click Apply Damage to apply)
                  </p>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    No damage dice listed on this attack — the DM will narrate the result.
                  </p>
                )}

                <Button
                  className="w-full"
                  onClick={() => applyDamageMutation.mutate()}
                  disabled={
                    applyDamageMutation.isPending ||
                    (requiredDamageRolls > 0 &&
                      damageDice.filter(Boolean).length !== requiredDamageRolls)
                  }
                >
                  {applyDamageMutation.isPending ? 'Applying…' : 'Apply Damage'}
                </Button>
                {applyDamageMutation.isError && (
                  <p className="text-xs text-destructive">Failed to apply damage.</p>
                )}
              </div>
            )}

            {/* --- Resolved: final damage report --- */}
            {stage === 'resolved' && finalResult && (
              <div className="rounded-md border border-zinc-700 bg-zinc-900 p-3 space-y-2">
                <p className="text-base font-semibold">
                  {finalResult.critical ? 'Critical Hit!' : finalResult.hit ? 'Hit' : 'Miss'}
                </p>
                <p className="text-xs text-muted-foreground">
                  d20 {finalResult.d20} · total {finalResult.attackTotal} vs AC{' '}
                  {finalResult.targetAc ?? '—'}
                  {finalResult.advantage !== 'none' ? ` (${finalResult.advantage})` : ''}
                </p>
                {finalResult.hit && (
                  <p className="text-xs text-muted-foreground">
                    {finalResult.finalDamage} {finalResult.damageType ?? ''} damage → HP{' '}
                    {finalResult.hpCurrent}
                  </p>
                )}
                <div className={`grid gap-2 ${strikeCount < maxAttacks - 1 ? 'grid-cols-2' : 'grid-cols-1'}`}>
                  <Button
                    variant="outline"
                    onClick={() => {
                      resetAll();
                      onOpenChange(false);
                    }}
                  >
                    Close
                  </Button>
                  {strikeCount < maxAttacks - 1 && (
                    <Button
                      variant="outline"
                      onClick={() => {
                        setStrikeCount((n) => n + 1);
                        resetAll();
                      }}
                    >
                      Strike again
                    </Button>
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
