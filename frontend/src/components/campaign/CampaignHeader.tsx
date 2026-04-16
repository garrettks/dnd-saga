'use client';

import { Badge } from '@/components/ui/badge';
import type { CampaignDetail } from '@/lib/api';

interface Props {
  campaign: CampaignDetail;
}

const modeBadgeVariant: Record<
  CampaignDetail['currentMode'],
  'secondary' | 'destructive' | 'outline'
> = {
  exploration: 'secondary',
  combat: 'destructive',
  rest: 'outline',
};

const modeLabel: Record<CampaignDetail['currentMode'], string> = {
  exploration: 'Exploration',
  combat: 'Combat',
  rest: 'Rest',
};

export function CampaignHeader({ campaign }: Props) {
  return (
    <header className="px-4 pt-6 pb-4 border-b border-border">
      <div className="flex items-start justify-between gap-3">
        <div className="flex-1 min-w-0">
          <h1 className="font-display text-2xl font-semibold tracking-wide text-foreground truncate">
            {campaign.name}
          </h1>
          {campaign.description && (
            <p className="mt-1 text-sm text-muted-foreground line-clamp-2">
              {campaign.description}
            </p>
          )}
          <p className="mt-2 text-xs text-muted-foreground">
            {campaign.memberCount} {campaign.memberCount === 1 ? 'adventurer' : 'adventurers'}
          </p>
        </div>
        <Badge variant={modeBadgeVariant[campaign.currentMode]} className="shrink-0 mt-1">
          {modeLabel[campaign.currentMode]}
        </Badge>
      </div>
    </header>
  );
}
