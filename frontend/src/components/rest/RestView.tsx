'use client';

import { useQuery } from '@tanstack/react-query';
import { Moon, Sparkles } from 'lucide-react';
import { rest, characters, RestActiveState, Character, CharacterDetail } from '@/lib/api';
import { useDndStore } from '@/store';
import { queryKeys } from '@/lib/queryClient';
import { ShortRestPlayerCard } from './ShortRestPlayerCard';
import { DmRestProgress } from './DmRestProgress';
import { Card, CardContent } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';

interface RestViewProps {
  isDm: boolean;
}

export function RestView({ isDm }: RestViewProps) {
  const activeCampaignId = useDndStore((s) => s.activeCampaignId);
  const currentUser = useDndStore((s) => s.currentUser);

  const {
    data: activeRest,
    isLoading: restLoading,
    isError: restError,
  } = useQuery<RestActiveState | null>({
    queryKey: ['rest', activeCampaignId ?? '', 'active'],
    queryFn: async () => {
      if (!activeCampaignId) return null;
      try {
        return await rest.getActive(activeCampaignId);
      } catch {
        return null;
      }
    },
    enabled: !!activeCampaignId,
    refetchInterval: 10_000,
  });

  const {
    data: characterList,
    isLoading: charsLoading,
    isError: charsError,
  } = useQuery<Character[]>({
    queryKey: queryKeys.characters.list(activeCampaignId ?? ''),
    queryFn: () => characters.list(activeCampaignId!),
    enabled: !!activeCampaignId,
  });

  // For the long rest preview, fetch the current player's own character detail
  const myCharacterId = characterList?.find(
    (c) => (c as Character & { ownerId?: string }).ownerId === currentUser?.userId
  )?.characterId ?? null;

  const { data: myCharacter } = useQuery<CharacterDetail>({
    queryKey: queryKeys.characters.detail(activeCampaignId ?? '', myCharacterId ?? ''),
    queryFn: () => characters.get(activeCampaignId!, myCharacterId!),
    enabled: !!activeCampaignId && !!myCharacterId,
  });

  if (!activeCampaignId || !currentUser) {
    return null;
  }

  const isLoading = restLoading || charsLoading;
  const isError = restError || charsError;

  if (isLoading) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center p-6">
        <div className="w-full max-w-2xl space-y-4">
          <Skeleton className="h-8 w-48 mx-auto" />
          <Skeleton className="h-32 w-full" />
          <Skeleton className="h-32 w-full" />
        </div>
      </div>
    );
  }

  if (isError) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center p-6">
        <Card className="bg-card border-border max-w-sm w-full">
          <CardContent className="pt-6">
            <p className="text-sm text-destructive text-center">
              Failed to load rest data. Please refresh.
            </p>
          </CardContent>
        </Card>
      </div>
    );
  }

  const restType = activeRest?.restType ?? 'short';
  const playerProgress = activeRest?.playerProgress ?? [];
  const restId = activeRest?.restId ?? '';

  if (restType === 'long') {
    const longRestFeatures = (myCharacter?.features ?? []).filter(
      (f) => (f.rechargeOn === 'long' || f.rechargeOn === 'short' || f.rechargeOn === 'dawn') && (f.usesMax ?? 0) > 0
    );
    const hitDiceRecovery = myCharacter
      ? Math.max(1, Math.floor(myCharacter.level / 2))
      : null;
    const hasSpells = myCharacter?.spellSlotsMax != null &&
      Object.values(myCharacter.spellSlotsMax).some((v) => (v as number) > 0);

    return (
      <div className="min-h-screen bg-background flex items-center justify-center p-6">
        <div className="w-full max-w-2xl space-y-6">
          <Card className="bg-card border-border">
            <CardContent className="pt-8 pb-8 flex flex-col items-center gap-4 text-center">
              <Moon className="h-12 w-12 text-indigo-400" strokeWidth={1.5} />
              <div className="space-y-1">
                <h2 className="text-xl font-semibold text-foreground">
                  Long Rest in Progress
                </h2>
                <p className="text-sm text-muted-foreground">
                  The DM will end the rest when ready.
                </p>
              </div>
            </CardContent>
          </Card>

          {myCharacter && (
            <Card className="bg-card border-border">
              <CardContent className="pt-5 pb-5 space-y-3">
                <div className="flex items-center gap-2">
                  <Sparkles className="h-4 w-4 text-indigo-400" />
                  <p className="text-sm font-semibold text-foreground">On completion</p>
                </div>
                <ul className="space-y-1.5 text-sm text-muted-foreground">
                  <li>• HP restored to maximum ({myCharacter.hpMax})</li>
                  {hasSpells && <li>• All spell slots restored</li>}
                  {hitDiceRecovery != null && (
                    <li>
                      • Hit dice +{hitDiceRecovery} recovered
                      {myCharacter.hitDiceCurrent != null && (
                        <span className="text-xs text-zinc-500 ml-1">
                          ({Math.min(myCharacter.level, myCharacter.hitDiceCurrent + hitDiceRecovery)}/{myCharacter.level} total)
                        </span>
                      )}
                    </li>
                  )}
                  {longRestFeatures.length > 0 && (
                    <li>
                      • Features recharge:{' '}
                      <span className="text-foreground">
                        {longRestFeatures.map((f) => f.name).join(', ')}
                      </span>
                    </li>
                  )}
                </ul>
              </CardContent>
            </Card>
          )}

          {isDm && (
            <DmRestProgress campaignId={activeCampaignId} restType="long" />
          )}
        </div>
      </div>
    );
  }

  // Players only see their own card on the rest screen — they shouldn't be
  // able to view (let alone act on) other party members' rest state. The DM
  // still sees the full roster via DmRestProgress above.
  const playerCharacterIds = (() => {
    if (!characterList) return [];
    const all = playerProgress.length > 0
      ? playerProgress.map((p) => ({ characterId: p.characterId, userId: p.userId }))
      : characterList.map((c) => ({ characterId: c.characterId, userId: c.ownerId }));
    if (isDm) return all.map((c) => c.characterId);
    return all
      .filter((c) => c.userId === currentUser.userId)
      .map((c) => c.characterId);
  })();

  return (
    <div className="min-h-screen bg-background p-6">
      <div className="max-w-2xl mx-auto space-y-6">
        <div className="space-y-1">
          <h1 className="text-2xl font-bold text-foreground">Short Rest</h1>
          <p className="text-sm text-muted-foreground">
            Roll your hit dice to recover HP. Tap &quot;I&apos;m Done&quot; when finished.
          </p>
        </div>

        {isDm && (
          <DmRestProgress campaignId={activeCampaignId} restType="short" />
        )}

        <div className="space-y-4">
          {playerCharacterIds.map((characterId) => {
            const progress = playerProgress.find(
              (p) => p.characterId === characterId,
            );
            return (
              <ShortRestPlayerCard
                key={characterId}
                campaignId={activeCampaignId}
                characterId={characterId}
                isDm={isDm}
                restId={restId}
                initialProgress={progress}
              />
            );
          })}

          {playerCharacterIds.length === 0 && (
            <Card className="bg-card border-border">
              <CardContent className="pt-6">
                <p className="text-sm text-muted-foreground text-center">
                  No characters found in this campaign.
                </p>
              </CardContent>
            </Card>
          )}
        </div>
      </div>
    </div>
  );
}
