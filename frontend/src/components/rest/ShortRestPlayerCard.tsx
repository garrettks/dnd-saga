'use client';

import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Loader2 } from 'lucide-react';
import { characters, rest, CharacterDetail, RestPlayerProgress } from '@/lib/api';
import { queryKeys } from '@/lib/queryClient';
import { useDndStore } from '@/store';
import { HpBar } from '@/components/combat/HpBar';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';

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
  const totalHitDice = character.level;
  const hitDiceRemaining = Math.max(0, totalHitDice - hitDiceSpent);
  const rollValue = parseInt(rollInput, 10);
  const rollIsValid =
    !isNaN(rollValue) && rollValue >= 1 && rollValue <= hitDieMax;
  const hpCurrent = character.hpCurrent ?? 0;
  const hpMax = character.hpMax ?? 1;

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
