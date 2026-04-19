'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { rest, campaigns, RestActiveState } from '@/lib/api';
import { queryKeys } from '@/lib/queryClient';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';

interface DmRestProgressProps {
  campaignId: string;
  restType: 'short' | 'long';
}

export function DmRestProgress({ campaignId, restType }: DmRestProgressProps) {
  const queryClient = useQueryClient();

  const {
    data: activeRest,
    isLoading,
    isError,
  } = useQuery<RestActiveState | null>({
    queryKey: ['rest', campaignId, 'active'],
    queryFn: async () => {
      try {
        return await rest.getActive(campaignId);
      } catch {
        return null;
      }
    },
    refetchInterval: 10_000,
  });

  const endRestMutation = useMutation({
    mutationFn: () => campaigns.setMode(campaignId, 'adventuring'),
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: queryKeys.campaigns.detail(campaignId),
      });
      queryClient.invalidateQueries({
        queryKey: ['rest', campaignId, 'active'],
      });
    },
  });

  if (isLoading) {
    return (
      <Card className="bg-card border-border">
        <CardHeader>
          <Skeleton className="h-5 w-40" />
        </CardHeader>
        <CardContent className="space-y-3">
          <Skeleton className="h-3 w-full" />
          <Skeleton className="h-9 w-full" />
        </CardContent>
      </Card>
    );
  }

  if (isError) {
    return (
      <Card className="bg-card border-border">
        <CardContent className="pt-6 space-y-3">
          <p className="text-sm text-destructive">Failed to load rest progress.</p>
          <Button
            className="w-full"
            variant="destructive"
            disabled={endRestMutation.isPending}
            onClick={() => endRestMutation.mutate()}
          >
            {endRestMutation.isPending ? (
              <Loader2 className="h-4 w-4 animate-spin mr-2" />
            ) : null}
            End Rest
          </Button>
        </CardContent>
      </Card>
    );
  }

  const playerProgress = activeRest?.playerProgress ?? [];
  const totalPlayers = playerProgress.length;
  const readyPlayers = playerProgress.filter((p) => p.isReady).length;
  const progressPct =
    totalPlayers > 0 ? Math.round((readyPlayers / totalPlayers) * 100) : 0;

  return (
    <Card className="bg-card border-border">
      <CardHeader className="pb-3">
        <CardTitle className="text-base font-semibold text-foreground">
          DM Controls
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {restType === 'short' && totalPlayers > 0 && (
          <div className="space-y-2">
            <div className="flex items-center justify-between text-sm">
              <span className="text-muted-foreground">Players ready</span>
              <span className="font-medium text-foreground">
                {readyPlayers}/{totalPlayers}
              </span>
            </div>
            <div className="h-2 w-full rounded-full bg-zinc-800 overflow-hidden">
              <div
                className="h-full rounded-full bg-green-500 transition-all duration-500"
                style={{ width: `${progressPct}%` }}
              />
            </div>
          </div>
        )}

        {endRestMutation.isError && (
          <p className="text-xs text-destructive">
            Failed to end rest. Try again.
          </p>
        )}

        <Button
          className="w-full"
          variant="default"
          disabled={endRestMutation.isPending}
          onClick={() => endRestMutation.mutate()}
        >
          {endRestMutation.isPending ? (
            <Loader2 className="h-4 w-4 animate-spin mr-2" />
          ) : null}
          End Rest
        </Button>
      </CardContent>
    </Card>
  );
}
