'use client';

import { useState } from 'react';
import { X } from 'lucide-react';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { CharacterAdvisorPanel } from '@/components/character/CharacterAdvisorPanel';
import { DmAiPanel } from '@/components/assistant/DmAiPanel';
import { PlayerAiChatPanel } from '@/components/assistant/PlayerAiChatPanel';
import { useDndStore } from '@/store';

export interface AssistantFullscreenModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  campaignId: string;
  role: 'dm' | 'player';
  characterId: string | null;
  characterName: string | null;
}

export function AssistantFullscreenModal({
  open,
  onOpenChange,
  campaignId,
  role,
  characterId,
  characterName,
}: AssistantFullscreenModalProps) {
  const isDm = role === 'dm';
  const [dmTab, setDmTab] = useState<'dm-ai' | 'chronicle'>('dm-ai');
  const [playerTab, setPlayerTab] = useState<'advisor' | 'chronicle'>('advisor');
  const activeSessionId = useDndStore((s) =>
    s.activeCampaignId === campaignId ? s.activeSessionId : null
  );
  const activeSceneId = useDndStore((s) =>
    s.activeCampaignId === campaignId ? s.activeSceneId : null
  );
  const dmAssistTab = useDndStore((s) =>
    s.activeCampaignId === campaignId ? s.dmAssistTab : 'ask'
  );
  const title = 'Assistant';
  const description = isDm
    ? 'DM AI: ask/narrate/build. Chronicle: narrate any character\'s actions and log them to the shared timeline.'
    : characterId
      ? `Advisor: personal sheet help for ${characterName ?? 'your character'}. Chronicle: narrate actions and log them to the shared timeline.`
      : 'Chronicle: narrate character actions and log them to the shared timeline.';

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className={[
          '[&>button]:hidden',
          'fixed inset-0 z-[200] h-[100dvh] w-screen max-w-none',
          'translate-x-0 translate-y-0 left-0 top-0',
          'rounded-none border-0 p-0',
          'flex flex-col',
        ].join(' ')}
      >
        <DialogHeader className="shrink-0 border-b border-border px-4 py-3 text-left">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <DialogTitle className="text-base">{title}</DialogTitle>
              <DialogDescription className="text-xs">{description}</DialogDescription>
            </div>
            <DialogClose className="rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground">
              <X className="h-4 w-4" />
              <span className="sr-only">Close assistant</span>
            </DialogClose>
          </div>
        </DialogHeader>

        <div className="min-h-0 flex-1 flex flex-col">
          {isDm ? (
            <Tabs
              value={dmTab}
              onValueChange={(v) => setDmTab(v as 'dm-ai' | 'chronicle')}
              className="flex flex-col flex-1 min-h-0"
            >
              <TabsList className="shrink-0 mx-3 mt-2 self-start">
                <TabsTrigger value="dm-ai">DM AI</TabsTrigger>
                <TabsTrigger value="chronicle">Chronicle</TabsTrigger>
              </TabsList>
              <TabsContent value="dm-ai" className="flex-1 min-h-0 mt-0 data-[state=inactive]:hidden">
                <DmAiPanel
                  className="flex-1 min-h-0 border-0 rounded-none"
                  campaignId={campaignId}
                  sessionId={activeSessionId}
                  sceneId={activeSceneId}
                  assistTab={dmAssistTab}
                />
              </TabsContent>
              <TabsContent value="chronicle" className="flex-1 min-h-0 mt-0 data-[state=inactive]:hidden">
                <PlayerAiChatPanel
                  campaignId={campaignId}
                  defaultCharacterId={null}
                  className="h-full"
                />
              </TabsContent>
            </Tabs>
          ) : (
            <Tabs
              value={playerTab}
              onValueChange={(v) => setPlayerTab(v as 'advisor' | 'chronicle')}
              className="flex flex-col flex-1 min-h-0"
            >
              <TabsList className="shrink-0 mx-3 mt-2 self-start">
                {characterId && <TabsTrigger value="advisor">Advisor</TabsTrigger>}
                <TabsTrigger value="chronicle">Chronicle</TabsTrigger>
              </TabsList>
              {characterId && (
                <TabsContent value="advisor" className="flex-1 min-h-0 mt-0 data-[state=inactive]:hidden">
                  <CharacterAdvisorPanel
                    campaignId={campaignId}
                    characterId={characterId}
                    characterName={characterName ?? 'Character'}
                    className="flex h-full min-h-0 flex-col"
                  />
                </TabsContent>
              )}
              <TabsContent value="chronicle" className="flex-1 min-h-0 mt-0 data-[state=inactive]:hidden">
                <PlayerAiChatPanel
                  campaignId={campaignId}
                  defaultCharacterId={characterId}
                  className="h-full"
                />
              </TabsContent>
            </Tabs>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
