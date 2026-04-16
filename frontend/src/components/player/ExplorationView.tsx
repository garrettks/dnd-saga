'use client';

import { AlertBanner } from '@/components/alerts/AlertBanner';
import { ScribePanel } from '@/components/scribe/ScribePanel';

interface ExplorationViewProps {
  campaignId: string;
}

export function ExplorationView({ campaignId }: ExplorationViewProps) {
  return (
    <div className="relative flex flex-col h-full">
      {/* Floating alert overlay */}
      <AlertBanner campaignId={campaignId} />

      {/* Main scribe panel */}
      <div className="flex-1 flex flex-col overflow-hidden">
        <ScribePanel campaignId={campaignId} />
      </div>
    </div>
  );
}
