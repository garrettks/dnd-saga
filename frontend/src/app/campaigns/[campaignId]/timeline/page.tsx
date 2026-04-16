'use client';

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

  return (
    <main className="flex-1 p-4 pb-20">
      <Tabs defaultValue="timeline">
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
