'use client';

import { Card } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Sword, Clock } from 'lucide-react';

export function SavedEnemyRoster() {
  return (
    <Card className="p-4 flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <Sword size={16} className="text-muted-foreground" />
        <span className="text-sm font-medium text-foreground">Saved Enemy Roster</span>
        <Badge className="text-[10px] py-0 px-1.5 bg-muted text-muted-foreground border-0 ml-auto">
          Coming Soon
        </Badge>
      </div>
      <div className="flex items-start gap-2 rounded-md bg-muted p-3">
        <Clock size={14} className="text-muted-foreground mt-0.5 shrink-0" />
        <p className="text-xs text-muted-foreground">
          Save and reuse custom enemies across encounters. This feature requires a backend
          endpoint (<code className="font-mono text-[11px]">GET/POST/PATCH/DELETE /campaigns/:id/enemies</code>)
          which is pending implementation.
        </p>
      </div>
    </Card>
  );
}
