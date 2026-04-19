'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { campaigns } from '@/lib/api';
import { queryKeys } from '@/lib/queryClient';
import { useDndStore } from '@/store';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { TimelineView } from '@/components/timeline/TimelineView';
import { NpcRoster } from '@/components/world/NpcRoster';
import { LocationsList } from '@/components/world/LocationsList';
import { QuestLog } from '@/components/world/QuestLog';
import { FactionStandings } from '@/components/world/FactionStandings';

export default function TimelinePage() {
  const params = useParams();
  const campaignId = params.campaignId as string;

  const currentUser = useDndStore((s) => s.currentUser);

  const { data: campaign } = useQuery({
    queryKey: queryKeys.campaigns.detail(campaignId),
    queryFn: () => campaigns.get(campaignId),
    enabled: !!campaignId,
  });

  const isDM =
    !!currentUser &&
    !!campaign?.members.some(
      (m) => m.userId === currentUser.userId && m.role === 'dm'
    );

  const storageKey = useMemo(() => `timeline:view:${campaignId}`, [campaignId]);
  const scrollKey = useMemo(() => `timeline:scroll:${campaignId}`, [campaignId]);
  const [activeTab, setActiveTab] = useState('timeline');
  const showReturnToPlay =
    !!campaign && (campaign.currentMode !== 'adventuring' || campaign.activeSessionId !== null);
  const modeLabel = campaign?.currentMode === 'combat'
    ? 'Combat'
    : campaign?.currentMode === 'rest'
      ? 'Rest'
      : 'Adventuring';

  useEffect(() => {
    const saved = window.localStorage.getItem(storageKey);
    if (saved) setActiveTab(saved);
    const savedScroll = window.localStorage.getItem(scrollKey);
    if (savedScroll) {
      window.requestAnimationFrame(() => {
        window.scrollTo({ top: Number(savedScroll) || 0 });
      });
    }
  }, [storageKey, scrollKey]);

  useEffect(() => {
    window.localStorage.setItem(storageKey, activeTab);
  }, [activeTab, storageKey]);

  useEffect(() => {
    const onScroll = () => window.localStorage.setItem(scrollKey, String(window.scrollY));
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, [scrollKey]);

  return (
    <main className="flex-1 p-4 pb-20">
      {showReturnToPlay && (
        <div className="mb-3 rounded-lg border border-border bg-card/70 px-3 py-2 flex items-center justify-between gap-2">
          <p className="text-xs text-muted-foreground">
            Active mode: <span className="text-foreground font-medium">{modeLabel}</span>
          </p>
          <Link href={`/campaigns/${campaignId}/gameplay`} className="text-xs font-medium text-primary hover:text-primary/90">
            Return to Active Play
          </Link>
        </div>
      )}
      <Tabs value={activeTab} onValueChange={setActiveTab}>
        <TabsList className="w-full mb-4 grid grid-cols-5">
          <TabsTrigger value="timeline">Timeline</TabsTrigger>
          <TabsTrigger value="npcs">NPCs</TabsTrigger>
          <TabsTrigger value="locations">Locations</TabsTrigger>
          <TabsTrigger value="quests">Quests</TabsTrigger>
          <TabsTrigger value="factions">Factions</TabsTrigger>
        </TabsList>

        <TabsContent value="timeline">
          <TimelineView campaignId={campaignId} isDM={isDM} />
        </TabsContent>

        <TabsContent value="npcs">
          <NpcRoster campaignId={campaignId} isDM={isDM} />
        </TabsContent>

        <TabsContent value="locations">
          <LocationsList campaignId={campaignId} isDM={isDM} />
        </TabsContent>

        <TabsContent value="quests">
          <QuestLog campaignId={campaignId} isDM={isDM} />
        </TabsContent>

        <TabsContent value="factions">
          <FactionStandings campaignId={campaignId} isDM={isDM} />
        </TabsContent>
      </Tabs>
    </main>
  );
}
