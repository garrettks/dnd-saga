'use client';

import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Loader2, Sparkles } from 'lucide-react';
import { characters, rest, CharacterDetail, RestPlayerProgress } from '@/lib/api';
import { queryKeys } from '@/lib/queryClient';
import { useDndStore } from '@/store';
import { HpBar } from '@/components/combat/HpBar';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';

const ORDINAL: Record<string, string> = { '1': '1st', '2': '2nd', '3': '3rd', '4': '4th', '5': '5th' };

const HIT_DIE_BY_CLASS: Record<string, string> = {
  Barbarian: 'd12',
  Fighter: 'd10',
  Paladin: 'd10',
  Ranger: 'd10',
  Bard: 'd8',
  Cleric: 'd8',
  Druid: 'd8',
  Monk: 'd8',
  Rogue: 'd8',
  Warlock: 'd8',
  Sorcerer: 'd6',
  Wizard: 'd6',
  Artificer: 'd8',
};

function getHitDieMax(hitDie: string): number {
  const face = parseInt(hitDie.replace('d', ''), 10);
  return isNaN(face) ? 8 : face;
}

function conModifier(con: number | null | undefined): number | null {
  if (typeof con !== 'number' || Number.isNaN(con)) return null;
  return Math.floor((con - 10) / 2);
}

function formatConMod(con: number | null | undefined): string {
  const mod = conModifier(con);
  if (mod === null) return '— CON';
  return mod >= 0 ? `+${mod} CON` : `${mod} CON`;
}

interface ShortRestPlayerCardProps {
  campaignId: string;
  characterId: string;
  isDm: boolean;
  restId: string;
  initialProgress?: RestPlayerProgress;
}

export function ShortRestPlayerCard({
  campaignId,
  characterId,
  isDm,
  initialProgress,
}: ShortRestPlayerCardProps) {
  const queryClient = useQueryClient();
  const currentUserId = useDndStore((s) => s.currentUser?.userId);
  const [rollInput, setRollInput] = useState<string>('');

  // Derive ready / hit-dice-spent state directly from the parent's
  // /rest/active query data so that the DM (and the player themselves) see
  // updates as soon as the query refreshes — both via realtime invalidation
  // and the 10s poll. Using useState here would freeze the value at mount.
  const isReady = initialProgress?.isReady ?? false;
  const hitDiceSpent = initialProgress?.hitDiceSpent ?? 0;

  // The /rest/ready and /rest/hit-dice endpoints record actions against the
  // authenticated user, so the action controls only make sense on the
  // current viewer's own card. Without this, clicking "I'm Done" on someone
  // else's card silently marks the viewer ready and the target card never
  // updates.
  const isMine = !!currentUserId && initialProgress?.userId === currentUserId;

  const {
    data: character,
    isLoading,
    isError,
  } = useQuery<CharacterDetail>({
    queryKey: queryKeys.characters.detail(campaignId, characterId),
    queryFn: () => characters.get(campaignId, characterId),
  });

  const spendMutation = useMutation({
    mutationFn: (rollResult: number) => {
      const diceType = HIT_DIE_BY_CLASS[character?.class ?? ''] ?? 'd8';
      return rest.spendHitDice(campaignId, { characterId, diceType, rollResult });
    },
    onSuccess: () => {
      setRollInput('');
      queryClient.invalidateQueries({
        queryKey: queryKeys.characters.detail(campaignId, characterId),
      });
      queryClient.invalidateQueries({
        queryKey: ['rest', campaignId, 'active'],
      });
    },
  });

  const readyMutation = useMutation({
    mutationFn: () => rest.markReady(campaignId),
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: ['rest', campaignId, 'active'],
      });
    },
  });

  // Arcane Recovery slot selection (Wizard only)
  const [arcaneSlots, setArcaneSlots] = useState<Record<string, number>>({});
  const arcaneRecoveryMutation = useMutation({
    mutationFn: () => rest.arcaneRecovery(campaignId, { characterId, slots: arcaneSlots }),
    onSuccess: () => {
      setArcaneSlots({});
      queryClient.invalidateQueries({ queryKey: queryKeys.characters.detail(campaignId, characterId) });
      queryClient.invalidateQueries({ queryKey: ['rest', campaignId, 'active'] });
    },
  });

  if (isLoading) {
    return (
      <Card className="bg-card border-border">
        <CardHeader>
          <Skeleton className="h-5 w-32" />
        </CardHeader>
        <CardContent className="space-y-3">
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-2 w-full" />
          <Skeleton className="h-8 w-full" />
        </CardContent>
      </Card>
    );
  }

  if (isError || !character) {
    return (
      <Card className="bg-card border-border">
        <CardContent className="pt-6">
          <p className="text-sm text-destructive">Failed to load character data.</p>
        </CardContent>
      </Card>
    );
  }

  const hitDie = HIT_DIE_BY_CLASS[character.class] ?? 'd8';
  const hitDieMax = getHitDieMax(hitDie);
  const totalHitDice = character.hitDiceCurrent ?? character.level;
  const hitDiceRemaining = Math.max(0, totalHitDice - hitDiceSpent);
  const rollValue = parseInt(rollInput, 10);
  const rollIsValid =
    !isNaN(rollValue) && rollValue >= 1 && rollValue <= hitDieMax;
  const hpCurrent = character.hpCurrent ?? 0;
  const hpMax = character.hpMax ?? 1;

  const isWizard = character.class.toLowerCase() === 'wizard';
  const arcaneRecoveryUsed = character.arcaneRecoveryUsed ?? false;
  const arcaneMaxLevels = Math.ceil(character.level / 2);
  const spellSlots = character.spellSlots ?? {};
  const spellSlotsMax = character.spellSlotsMax ?? {};
  const arcaneTotalSelected = Object.entries(arcaneSlots).reduce(
    (sum, [lvl, cnt]) => sum + parseInt(lvl, 10) * cnt,
    0
  );
  const arcaneValid = arcaneTotalSelected > 0 && arcaneTotalSelected <= arcaneMaxLevels;

  const shortRestFeatures = (character.features ?? []).filter(
    (f) => f.rechargeOn === 'short' && (f.usesMax ?? 0) > 0
  );

  return (
    <Card className="bg-card border-border">
      <CardHeader className="pb-3">
        <div className="flex items-center justify-between">
          <CardTitle className="text-base font-semibold text-foreground">
            {character.name}
          </CardTitle>
          {isReady && (
            <Badge className="bg-green-600 text-white border-0 gap-1">
              <CheckCircle2 className="h-3 w-3" />
              Ready
            </Badge>
          )}
        </div>
        <p className="text-xs text-muted-foreground">
          {character.class} {character.level}
        </p>
      </CardHeader>

      <CardContent className="space-y-4">
        <HpBar
          current={hpCurrent}
          max={hpMax}
          temp={character.hpTemp ?? 0}
        />

        <div className="flex items-center justify-between text-sm">
          <span className="text-muted-foreground">
            {hitDiceRemaining} {hitDie}
            {hitDiceRemaining !== 1 ? 's' : ''} remaining
          </span>
          <span className="text-muted-foreground">{formatConMod(character.con)}</span>
        </div>

        {!isReady && isMine && (
          <div className="space-y-3">
            {hitDiceRemaining > 0 && (
              <div className="space-y-2">
                <p className="text-xs text-muted-foreground">
                  Roll a {hitDie} and enter the result (CON mod will be added
                  server-side):
                </p>
                <div className="flex gap-2">
                  <Input
                    type="number"
                    min={1}
                    max={hitDieMax}
                    placeholder={`1–${hitDieMax}`}
                    value={rollInput}
                    onChange={(e) => setRollInput(e.target.value)}
                    className="bg-muted border-border text-foreground w-24"
                    disabled={spendMutation.isPending}
                  />
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={!rollIsValid || spendMutation.isPending}
                    onClick={() => spendMutation.mutate(rollValue)}
                  >
                    {spendMutation.isPending ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      'Spend Hit Die'
                    )}
                  </Button>
                </div>
                {spendMutation.isError && (
                  <p className="text-xs text-destructive">
                    Failed to spend hit die. Try again.
                  </p>
                )}
              </div>
            )}

            {/* Arcane Recovery — Wizard only */}
            {isWizard && (
              <div className="rounded-lg border border-violet-800/40 bg-violet-950/20 p-3 space-y-3">
                <div className="flex items-center gap-2">
                  <Sparkles className="h-3.5 w-3.5 text-violet-400" />
                  <span className="text-sm font-semibold text-violet-300">Arcane Recovery</span>
                  {arcaneRecoveryUsed && (
                    <Badge variant="outline" className="ml-auto text-[10px] border-zinc-700 text-zinc-500">
                      Used
                    </Badge>
                  )}
                </div>
                {arcaneRecoveryUsed ? (
                  <p className="text-xs text-zinc-500">
                    Already used this rest. Resets on long rest.
                  </p>
                ) : (
                  <>
                    <p className="text-xs text-muted-foreground">
                      Recover up to {arcaneMaxLevels} level{arcaneMaxLevels !== 1 ? 's' : ''} of spell slots (no 6th or higher).
                    </p>
                    <div className="grid grid-cols-3 gap-2">
                      {(['1','2','3','4','5'] as const)
                        .filter((lvl) => (spellSlotsMax[lvl] ?? 0) > 0)
                        .map((lvl) => {
                          const missing = (spellSlotsMax[lvl] ?? 0) - (spellSlots[lvl] ?? 0);
                          const selected = arcaneSlots[lvl] ?? 0;
                          return (
                            <div key={lvl} className="flex flex-col items-center gap-1">
                              <span className="text-[10px] text-muted-foreground">{ORDINAL[lvl]}</span>
                              <div className="flex items-center gap-1">
                                <button
                                  className="w-5 h-5 rounded border border-zinc-700 text-zinc-400 hover:border-violet-500 disabled:opacity-30 text-xs"
                                  disabled={selected <= 0 || arcaneRecoveryMutation.isPending}
                                  onClick={() => setArcaneSlots((p) => ({ ...p, [lvl]: Math.max(0, (p[lvl] ?? 0) - 1) }))}
                                >
                                  −
                                </button>
                                <span className="w-4 text-center text-sm text-foreground">{selected}</span>
                                <button
                                  className="w-5 h-5 rounded border border-zinc-700 text-zinc-400 hover:border-violet-500 disabled:opacity-30 text-xs"
                                  disabled={selected >= missing || arcaneTotalSelected + parseInt(lvl) > arcaneMaxLevels || arcaneRecoveryMutation.isPending}
                                  onClick={() => setArcaneSlots((p) => ({ ...p, [lvl]: (p[lvl] ?? 0) + 1 }))}
                                >
                                  +
                                </button>
                              </div>
                              <span className="text-[10px] text-zinc-500">{missing} avail</span>
                            </div>
                          );
                        })}
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-xs text-muted-foreground">
                        {arcaneTotalSelected}/{arcaneMaxLevels} levels
                      </span>
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={!arcaneValid || arcaneRecoveryMutation.isPending}
                        onClick={() => arcaneRecoveryMutation.mutate()}
                      >
                        {arcaneRecoveryMutation.isPending ? (
                          <Loader2 className="h-3 w-3 animate-spin mr-1" />
                        ) : (
                          <Sparkles className="h-3 w-3 mr-1" />
                        )}
                        Recover Slots
                      </Button>
                    </div>
                    {arcaneRecoveryMutation.isError && (
                      <p className="text-xs text-destructive">Failed to recover slots. Try again.</p>
                    )}
                  </>
                )}
              </div>
            )}

            {/* Features recharging on short rest */}
            {shortRestFeatures.length > 0 && (
              <div className="rounded-lg border border-amber-800/30 bg-amber-950/10 p-3 space-y-1.5">
                <p className="text-[10px] font-semibold uppercase tracking-wide text-amber-400">
                  Recharges on this rest
                </p>
                <div className="space-y-0.5">
                  {shortRestFeatures.map((f) => (
                    <p key={f.slug ?? f.name} className="text-xs text-muted-foreground">
                      • {f.name}
                      {f.usesMax != null && (
                        <span className="text-amber-300/70 ml-1">
                          → {f.usesMax}/{f.usesMax}
                        </span>
                      )}
                    </p>
                  ))}
                </div>
              </div>
            )}

            <Button
              className="w-full"
              variant="outline"
              disabled={readyMutation.isPending}
              onClick={() => readyMutation.mutate()}
            >
              {readyMutation.isPending ? (
                <Loader2 className="h-4 w-4 animate-spin mr-2" />
              ) : null}
              I&apos;m Done
            </Button>
            {readyMutation.isError && (
              <p className="text-xs text-destructive">
                Failed to mark ready. Try again.
              </p>
            )}
          </div>
        )}

        {!isMine && (
          <p className="text-xs text-muted-foreground italic">
            {isReady ? 'Player is done resting.' : 'Waiting for player to finish...'}
          </p>
        )}
      </CardContent>
    </Card>
  );
}
