'use client';

import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from '@/components/ui/sheet';
import { CharacterAdvisorPanel } from '@/components/character/CharacterAdvisorPanel';

export interface CharacterAdvisorDrawerProps {
  open: boolean;
  onClose: () => void;
  campaignId: string;
  characterId: string;
  characterName: string;
}

export function CharacterAdvisorDrawer({
  open,
  onClose,
  campaignId,
  characterId,
  characterName,
}: CharacterAdvisorDrawerProps) {
  return (
    <Sheet open={open} onOpenChange={(v) => !v && onClose()}>
      <SheetContent side="right" className="flex flex-col overflow-hidden p-0 w-[420px] sm:max-w-[420px]">
        <SheetHeader className="shrink-0 px-6 pt-6 pb-4 border-b border-border">
          <SheetTitle>Assistant — {characterName}</SheetTitle>
          <SheetDescription>
            Rules help and personal sheet updates (inventory, HP, notes). Proposed
            changes appear as cards you tap to apply — not shared party canon.
          </SheetDescription>
        </SheetHeader>
        <CharacterAdvisorPanel
          campaignId={campaignId}
          characterId={characterId}
          characterName={characterName}
          className="flex flex-1 min-h-0 flex-col"
        />
      </SheetContent>
    </Sheet>
  );
}
