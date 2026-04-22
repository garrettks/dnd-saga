'use client';

import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Drama, Users } from 'lucide-react';
import { interactionScenes } from '@/lib/api';
import { queryKeys } from '@/lib/queryClient';
import { useDndStore } from '@/store';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { StartSceneDialog } from '@/components/campaign/StartSceneDialog';
import { EndSceneDialog } from '@/components/campaign/EndSceneDialog';
import { ActiveSceneDialog } from '@/components/campaign/ActiveSceneDialog';

interface Props {
  campaignId: string;
  sessionId: string | null;
  currentLocationId: string | null;
  className?: string;
  readOnly?: boolean;
}

export function ScenesPanel({
  campaignId,
  sessionId,
  currentLocationId,
  className,
  readOnly = false,
}: Props) {
  const setActiveSceneId = useDndStore((s) => s.setActiveSceneId);

  const [startOpen, setStartOpen] = useState(false);
  const [endOpen, setEndOpen] = useState(false);
  const [activeSceneDialogOpen, setActiveSceneDialogOpen] = useState(false);

  const { data: scenes = [] } = useQuery({
    queryKey: queryKeys.interactionScenes.list(campaignId),
    queryFn: () => interactionScenes.list(campaignId),
  });

  const active = scenes.find((s) => s.status === 'active') ?? null;

  const { data: activeDetail } = useQuery({
    queryKey: active
      ? ['interactionScene', campaignId, active.sceneId]
      : ['interactionScene', 'none'],
    queryFn: () => interactionScenes.get(campaignId, active!.sceneId),
    enabled: !!active,
  });

  useEffect(() => {
    setActiveSceneId(active?.sceneId ?? null);
  }, [active?.sceneId, setActiveSceneId]);

  return (
    <div className={className}>
      <div className="rounded-lg border border-border bg-card p-4 space-y-3">
        <div className="flex items-center gap-2">
          <Drama className="h-4 w-4 text-violet-500" />
          <p className="text-sm font-semibold">Interaction scene</p>
        </div>

        {active ? (
          <div className="space-y-2">
            <div className="flex items-start justify-between gap-2">
              <div>
                <p className="text-sm font-medium">{active.name}</p>
                <p className="text-[11px] text-muted-foreground">
                  Started {new Date(active.startedAt).toLocaleString()}
                </p>
              </div>
              <Badge variant="secondary" className="shrink-0 text-[10px]">
                Active
              </Badge>
            </div>
            {activeDetail?.participants?.length ? (
              <div className="flex flex-wrap gap-1.5">
                <Users className="h-3.5 w-3.5 text-muted-foreground shrink-0 mt-0.5" />
                {activeDetail.participants.map((p) => (
                  <Badge key={`${p.participantType}-${p.participantId}`} variant="outline" className="text-[10px]">
                    {p.name}
                  </Badge>
                ))}
              </div>
            ) : null}
            {!readOnly && (
              <>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="w-full h-8 text-xs"
                  onClick={() => setActiveSceneDialogOpen(true)}
                >
                  Scene details
                </Button>
                <Button
                  type="button"
                  variant="destructive"
                  size="sm"
                  className="w-full h-8 text-xs"
                  onClick={() => setEndOpen(true)}
                >
                  End scene
                </Button>
              </>
            )}
          </div>
        ) : (
          <>
            <p className="text-xs text-muted-foreground">
              {readOnly
                ? 'No interaction scene was active during this session.'
                : 'Start a scene to scope narration, dispositions, and AI proposals to this beat.'}
            </p>
            {!readOnly && (
              <Button
                type="button"
                size="sm"
                className="w-full h-8 text-xs"
                onClick={() => setStartOpen(true)}
              >
                Start interaction scene
              </Button>
            )}
          </>
        )}
      </div>

      <StartSceneDialog
        campaignId={campaignId}
        sessionId={sessionId}
        defaultLocationId={currentLocationId}
        open={startOpen}
        onOpenChange={setStartOpen}
      />

      {active ? (
        <>
          <ActiveSceneDialog
            campaignId={campaignId}
            sceneId={active.sceneId}
            open={activeSceneDialogOpen}
            onOpenChange={setActiveSceneDialogOpen}
          />
          <EndSceneDialog
            campaignId={campaignId}
            sceneId={active.sceneId}
            open={endOpen}
            onOpenChange={setEndOpen}
          />
        </>
      ) : null}
    </div>
  );
}
