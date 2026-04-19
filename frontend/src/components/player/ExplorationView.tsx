'use client';

import { AlertBanner } from '@/components/alerts/AlertBanner';
import { GuidedPromptCard } from '@/components/campaign/GuidedPromptCard';

interface ExplorationViewProps {
  campaignId: string;
}

export function ExplorationView({ campaignId }: ExplorationViewProps) {
  return (
    <div className="relative flex flex-col h-full">
      {/* Floating alert overlay */}
      <AlertBanner campaignId={campaignId} />

      <div className="p-3">
        <GuidedPromptCard
          title="Need world context?"
          description="Use Timeline for NPCs, quests, locations, and faction standings while you explore."
          ctaLabel="Open Timeline"
          href={`/campaigns/${campaignId}/timeline`}
        />
      </div>

      <div className="flex-1 flex flex-col overflow-hidden items-center justify-center px-6 text-center text-sm text-muted-foreground">
        <p>Exploration view will show location and checks in a following update.</p>
      </div>
    </div>
  );
}
