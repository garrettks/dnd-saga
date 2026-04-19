'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Trophy } from 'lucide-react';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { campaigns, sessions } from '@/lib/api';
import { queryKeys } from '@/lib/queryClient';
import type { CampaignDetail } from '@/lib/api';

interface Props {
  campaign: CampaignDetail;
}

export function CampaignCompletePanel({ campaign }: Props) {
  const queryClient = useQueryClient();
  const campaignId = campaign.campaignId;
  const isDm = campaign.role === 'dm';

  const { data: summaryData, isLoading: summaryLoading } = useQuery({
    queryKey: queryKeys.sessions.summary(campaignId, 'campaign'),
    queryFn: () => sessions.summary(campaignId, 'campaign'),
    retry: false,
  });

  const { mutate: reopenCampaign, isPending } = useMutation({
    mutationFn: () => campaigns.reopen(campaignId),
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: queryKeys.campaigns.detail(campaignId),
      });
    },
  });

  return (
    <Card className="mx-4 mt-4 border-amber-600/60 bg-amber-950/20 p-5">
      <div className="flex items-start gap-3">
        <Trophy className="mt-0.5 h-5 w-5 shrink-0 text-amber-400" />
        <div className="flex-1 min-w-0">
          <h2 className="text-base font-semibold text-amber-300">
            Campaign Complete
          </h2>
          <p className="mt-0.5 text-sm font-medium text-foreground truncate">
            {campaign.name}
          </p>
          <p className="mt-1 text-sm text-muted-foreground">
            The adventure has ended. What a legendary tale you&apos;ve told.
          </p>

          <div className="mt-3">
            {summaryLoading && (
              <div className="space-y-2">
                <Skeleton className="h-3 w-full" />
                <Skeleton className="h-3 w-5/6" />
                <Skeleton className="h-3 w-3/5" />
              </div>
            )}

            {!summaryLoading && campaign.campaignSummary && (
              <p className="text-sm leading-relaxed text-muted-foreground">
                {campaign.campaignSummary}
              </p>
            )}

            {!summaryLoading && !campaign.campaignSummary && summaryData && (
              <p className="text-sm leading-relaxed text-muted-foreground">
                {summaryData.summary}
              </p>
            )}

            {!summaryLoading && !summaryData && (
              <p className="text-sm text-muted-foreground italic">
                Summary coming soon...
              </p>
            )}
          </div>

          {isDm && (
            <div className="mt-4">
              <Button
                variant="outline"
                size="sm"
                onClick={() => reopenCampaign()}
                disabled={isPending}
                className="border-amber-600/60 text-amber-300 hover:bg-amber-950/40"
              >
                {isPending ? 'Reopening…' : 'Reopen Campaign'}
              </Button>
            </div>
          )}
        </div>
      </div>
    </Card>
  );
}
