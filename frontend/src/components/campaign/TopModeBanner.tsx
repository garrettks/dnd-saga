'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { ChevronLeft, Swords, Compass, Moon } from 'lucide-react';
import { useMutation } from '@tanstack/react-query';
import { campaigns } from '@/lib/api';
import { queryClient, queryKeys } from '@/lib/queryClient';
import { useDndStore } from '@/store';
import { Button } from '@/components/ui/button';
import { WsStatusBar } from '@/components/WsStatusBar';
import type { CampaignDetail } from '@/lib/api';

interface Props {
  campaign: CampaignDetail;
}

const MODE_META: Record<
  CampaignDetail['currentMode'],
  {
    label: string;
    icon: typeof Swords;
    container: string;
    pill: string;
    sub: string;
  }
> = {
  adventuring: {
    label: 'Adventuring',
    icon: Compass,
    container: 'from-emerald-950/80 via-emerald-900/40 to-card border-emerald-800',
    pill: 'bg-emerald-600 text-emerald-50',
    sub: 'text-emerald-200/80',
  },
  combat: {
    label: 'Combat',
    icon: Swords,
    container: 'from-red-950/80 via-red-900/40 to-card border-red-800',
    pill: 'bg-red-600 text-red-50 animate-pulse',
    sub: 'text-red-200/80',
  },
  rest: {
    label: 'Rest',
    icon: Moon,
    container: 'from-indigo-950/80 via-indigo-900/40 to-card border-indigo-800',
    pill: 'bg-indigo-500 text-indigo-50',
    sub: 'text-indigo-200/80',
  },
};

export function TopModeBanner({ campaign }: Props) {
  const pathname = usePathname();
  const router = useRouter();
  const campaignId = campaign.campaignId;
  const gameplayPath = `/campaigns/${campaignId}/gameplay`;
  const isOnGameplay = pathname === gameplayPath;

  const mode = campaign.currentMode;
  const meta = MODE_META[mode];
  const Icon = meta.icon;

  const currentRound = useDndStore((s) => s.currentRound);

  const modeMutation = useMutation({
    mutationFn: (vars: { mode: 'adventuring' | 'rest'; restType?: 'short' | 'long' }) =>
      campaigns.setMode(campaignId, vars.mode, vars.restType),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.campaigns.detail(campaignId) });
      // Rest screen reads from this query — invalidate so the screen reflects
      // the new rest type (or that rest has ended) without waiting on the 10s
      // poll or a manual refresh.
      queryClient.invalidateQueries({ queryKey: ['rest', campaignId, 'active'] });
    },
  });

  const subLine =
    mode === 'combat'
      ? currentRound > 0
        ? `Round ${currentRound} — tap for turn view`
        : 'Tap for combat view'
      : mode === 'rest'
        ? campaign.activeSessionId
          ? 'Resting — tap to check in'
          : 'Rest mode'
        : campaign.activeSessionId
          ? 'Session active — tap for play tools'
          : 'No active session';

  const handleBannerClick = (e: React.MouseEvent) => {
    if (isOnGameplay) {
      e.preventDefault();
      return;
    }
    router.push(gameplayPath);
  };

  const showRestControls =
    campaign.role === 'dm' && campaign.activeSessionId && mode !== 'combat';

  return (
    <div className="sticky top-0 z-30">
      <WsStatusBar />
      <div
        onClick={handleBannerClick}
        className={`cursor-pointer border-b bg-gradient-to-r ${meta.container} ${
          isOnGameplay ? 'cursor-default' : ''
        }`}
      >
        <div className="px-3 py-2.5">
          <div className="flex items-center gap-3">
            <Link
              href="/"
              aria-label="Back to campaigns"
              title="Back to campaigns"
              onClick={(e) => e.stopPropagation()}
              className="shrink-0 inline-flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground hover:text-foreground hover:bg-background/50 transition-colors"
            >
              <ChevronLeft size={20} aria-hidden />
            </Link>
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2">
                <span
                  className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-semibold uppercase tracking-wide ${meta.pill}`}
                >
                  <Icon size={12} aria-hidden />
                  {meta.label}
                </span>
                <p className="truncate text-sm font-semibold text-foreground">
                  {campaign.name}
                </p>
              </div>
              <p className={`mt-0.5 text-xs ${meta.sub} truncate`}>{subLine}</p>
            </div>
          </div>

          {showRestControls && (
            <div
              className="mt-2 flex items-center gap-2"
              onClick={(e) => e.stopPropagation()}
            >
              <Button
                size="sm"
                variant="outline"
                className="h-7 text-xs"
                onClick={() => modeMutation.mutate({ mode: 'adventuring' })}
                disabled={
                  modeMutation.isPending ||
                  mode === 'adventuring' ||
                  mode === 'rest'
                }
                title={
                  mode === 'rest'
                    ? 'End the current rest from the rest screen first'
                    : undefined
                }
              >
                Adventuring
              </Button>
              <Button
                size="sm"
                variant="outline"
                className="h-7 text-xs"
                onClick={() => modeMutation.mutate({ mode: 'rest', restType: 'short' })}
                disabled={
                  modeMutation.isPending ||
                  mode === 'rest'
                }
                title={
                  mode === 'rest' && campaign.restType !== 'short'
                    ? 'End the current rest from the rest screen first'
                    : undefined
                }
              >
                Short Rest
              </Button>
              <Button
                size="sm"
                variant="outline"
                className="h-7 text-xs"
                onClick={() => modeMutation.mutate({ mode: 'rest', restType: 'long' })}
                disabled={
                  modeMutation.isPending ||
                  mode === 'rest'
                }
                title={
                  mode === 'rest' && campaign.restType !== 'long'
                    ? 'End the current rest from the rest screen first'
                    : undefined
                }
              >
                Long Rest
              </Button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
