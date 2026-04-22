'use client';

import { X } from 'lucide-react';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { CharacterAdvisorPanel } from '@/components/character/CharacterAdvisorPanel';
import { DmAiPanel } from '@/components/assistant/DmAiPanel';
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
  const canOpenCharacterAdvisor = role === 'player' && !!characterId;
  const activeSessionId = useDndStore((s) =>
    s.activeCampaignId === campaignId ? s.activeSessionId : null
  );
  const activeSceneId = useDndStore((s) =>
    s.activeCampaignId === campaignId ? s.activeSceneId : null
  );
  const dmAssistTab = useDndStore((s) =>
    s.activeCampaignId === campaignId ? s.dmAssistTab : 'ask'
  );
  const title = isDm ? 'DM AI' : 'Character Assistant';
  const description = isDm
    ? 'Ask (RAG) or Table log: paste what happened at the table and extract structured drafts to apply — not AI story generation.'
    : canOpenCharacterAdvisor
      ? `Rules help and personal sheet tweaks for ${characterName ?? 'your character'} — not shared world canon.`
      : 'Link a character to use the assistant.';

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
            <DmAiPanel
              className="flex-1 min-h-0 border-0 rounded-none"
              campaignId={campaignId}
              sessionId={activeSessionId}
              sceneId={activeSceneId}
              assistTab={dmAssistTab}
            />
          ) : canOpenCharacterAdvisor ? (
            <CharacterAdvisorPanel
              campaignId={campaignId}
              characterId={characterId}
              characterName={characterName ?? 'Character'}
              className="flex h-full min-h-0 flex-col"
            />
          ) : (
            <div className="flex h-full items-center justify-center px-6 text-center">
              <p className="text-sm text-muted-foreground">
                No character is linked to your account in this campaign yet. Ask your DM to link one
                in campaign settings.
              </p>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
