'use client';

import { useMutation, useQuery } from '@tanstack/react-query';
import { encounters } from '@/lib/api';
import { queryClient, queryKeys } from '@/lib/queryClient';
import { useDndStore } from '@/store';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import type { EncounterDetail } from './CombatView';
import { Swords, X } from 'lucide-react';

export function OpportunityOfferModal() {
  const { activeCampaignId, opportunityOffers, dismissOpportunityOffer } = useDndStore();
  const offer = opportunityOffers[0] ?? null;

  const { data: encounter } = useQuery<EncounterDetail>({
    queryKey: queryKeys.encounters.detail(
      activeCampaignId ?? '',
      offer?.encounterId ?? ''
    ),
    queryFn: () =>
      encounters.get(activeCampaignId!, offer!.encounterId) as Promise<EncounterDetail>,
    enabled: !!activeCampaignId && !!offer,
  });

  const resolveMutation = useMutation({
    mutationFn: (accepted: boolean) =>
      encounters.resolveOpportunity(activeCampaignId!, offer!.encounterId, {
        threatenerId: offer!.threatenerId,
        moverId: offer!.moverId,
        accepted,
      }),
    onSuccess: () => {
      if (offer) dismissOpportunityOffer(offer.threatenerId, offer.moverId);
      if (activeCampaignId && offer) {
        queryClient.invalidateQueries({
          queryKey: queryKeys.encounters.detail(activeCampaignId, offer.encounterId),
        });
      }
    },
  });

  if (!offer || !activeCampaignId) return null;

  const threatener = encounter?.combatants.find((c) => c.combatantId === offer.threatenerId);
  const mover = encounter?.combatants.find((c) => c.combatantId === offer.moverId);

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next && !resolveMutation.isPending) {
          resolveMutation.mutate(false);
        }
      }}
    >
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Swords size={18} className="text-amber-400" />
            Opportunity Attack
          </DialogTitle>
          <DialogDescription>
            {(mover?.name ?? 'A combatant')} just left {(threatener?.name ?? 'your')} reach.
            {' '}Take a reaction to attack them?
          </DialogDescription>
        </DialogHeader>

        <div className="grid grid-cols-2 gap-2 pt-2">
          <Button
            variant="outline"
            disabled={resolveMutation.isPending}
            onClick={() => resolveMutation.mutate(false)}
          >
            <X size={14} className="mr-1" />
            Decline
          </Button>
          <Button
            className="bg-amber-600 hover:bg-amber-500 text-white"
            disabled={resolveMutation.isPending}
            onClick={() => resolveMutation.mutate(true)}
          >
            <Swords size={14} className="mr-1" />
            Take OA
          </Button>
        </div>

        {resolveMutation.isError && (
          <p className="text-xs text-destructive pt-2">
            Failed to resolve opportunity attack. You may have already used your reaction.
          </p>
        )}

        <p className="text-[11px] text-muted-foreground pt-2">
          Accepting consumes {(threatener?.name ?? 'this combatant')}&apos;s reaction for the
          round. Resolve the actual attack roll with them via the Attack flow.
        </p>
      </DialogContent>
    </Dialog>
  );
}
