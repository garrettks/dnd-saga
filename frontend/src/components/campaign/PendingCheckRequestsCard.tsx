'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ClipboardList } from 'lucide-react';
import { skillCheckRequests } from '@/lib/api';
import { queryKeys } from '@/lib/queryClient';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { RunCheckDialog } from '@/components/campaign/RunCheckDialog';
import type { SkillCheckRequestRow } from '@/lib/api';

interface Props {
  campaignId: string;
  sessionId: string | null;
  currentLocationId: string | null;
  className?: string;
}

export function PendingCheckRequestsCard({
  campaignId,
  sessionId,
  currentLocationId,
  className,
}: Props) {
  const [openId, setOpenId] = useState<string | null>(null);

  const { data: pending = [] } = useQuery({
    queryKey: queryKeys.skillCheckRequests.list(campaignId, 'pending'),
    queryFn: () => skillCheckRequests.list(campaignId, 'pending'),
  });

  if (pending.length === 0) return null;

  return (
    <div className={className}>
      <div className="rounded-lg border border-border bg-card p-4 space-y-3">
        <div className="flex items-center gap-2">
          <ClipboardList className="h-4 w-4 text-sky-500" />
          <p className="text-sm font-semibold">Pending check requests</p>
          <Badge variant="secondary" className="text-[10px]">
            {pending.length}
          </Badge>
        </div>
        {!currentLocationId ? (
          <p className="text-xs text-amber-600 dark:text-amber-400">
            Set a current location on the left to run these checks (needed for compile reveal).
          </p>
        ) : null}
        <ul className="space-y-2">
          {pending.map((r: SkillCheckRequestRow) => (
            <li
              key={r.requestId}
              className="flex items-center justify-between gap-2 rounded-md border border-border/80 px-3 py-2"
            >
              <div className="min-w-0">
                <p className="text-sm font-medium capitalize truncate">{r.skill} check</p>
                {r.note ? (
                  <p className="text-xs text-muted-foreground truncate">{r.note}</p>
                ) : null}
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-7 text-xs shrink-0"
                disabled={!currentLocationId}
                onClick={() => setOpenId(r.requestId)}
              >
                Open
              </Button>
            </li>
          ))}
        </ul>
      </div>

      {openId && currentLocationId ? (
        <RunCheckDialog
          campaignId={campaignId}
          sessionId={sessionId}
          locationId={currentLocationId}
          initialRequestId={openId}
          initialDetail={null}
          open={!!openId}
          onOpenChange={(o) => {
            if (!o) setOpenId(null);
          }}
        />
      ) : null}
    </div>
  );
}
