'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import {
  User,
  Users,
  Sparkles,
  Backpack,
  ScrollText,
  CalendarDays,
  BarChart2,
  Settings,
} from 'lucide-react';
import { characters } from '@/lib/api';
import type { CharacterDetail } from '@/lib/api';
import { queryKeys } from '@/lib/queryClient';

interface Tab {
  icon: React.ElementType;
  label: string;
  path: string;
}

interface Props {
  campaignId: string;
  role: 'dm' | 'player';
  characterId?: string | null;
}

function hasSpellcasting(character: CharacterDetail | undefined): boolean {
  if (!character) return false;
  if ((character.spellcasting?.length ?? 0) > 0) return true;
  if ((character.spells?.length ?? 0) > 0) return true;
  const slots = character.spellSlotsMax ?? {};
  for (const count of Object.values(slots)) {
    if ((count ?? 0) > 0) return true;
  }
  return false;
}

function getPlayerTabs(campaignId: string, showSpells: boolean): Tab[] {
  const tabs: Tab[] = [
    { icon: User, label: 'Character', path: `/campaigns/${campaignId}/character` },
  ];
  if (showSpells) {
    tabs.push({ icon: Sparkles, label: 'Spells', path: `/campaigns/${campaignId}/spells` });
  }
  tabs.push(
    { icon: Backpack, label: 'Inventory', path: `/campaigns/${campaignId}/inventory` },
    { icon: ScrollText, label: 'Lore', path: `/campaigns/${campaignId}/timeline` },
    { icon: Settings, label: 'Settings', path: `/campaigns/${campaignId}/settings` },
  );
  return tabs;
}

function getDmTabs(campaignId: string): Tab[] {
  return [
    { icon: Users, label: 'Party', path: `/campaigns/${campaignId}/party` },
    { icon: CalendarDays, label: 'Sessions', path: `/campaigns/${campaignId}/sessions` },
    { icon: BarChart2, label: 'Stats', path: `/campaigns/${campaignId}/stats` },
    { icon: ScrollText, label: 'Lore', path: `/campaigns/${campaignId}/timeline` },
    { icon: Settings, label: 'Settings', path: `/campaigns/${campaignId}/settings` },
  ];
}

export function BottomNav({ campaignId, role, characterId }: Props) {
  const pathname = usePathname();

  const { data: character } = useQuery<CharacterDetail>({
    queryKey: queryKeys.characters.detail(campaignId, characterId ?? ''),
    queryFn: () => characters.get(campaignId, characterId as string),
    enabled: role === 'player' && !!campaignId && !!characterId,
  });

  const showSpells = role === 'player' && hasSpellcasting(character);
  const tabs = role === 'dm' ? getDmTabs(campaignId) : getPlayerTabs(campaignId, showSpells);

  return (
    <nav
      className="fixed bottom-0 left-0 right-0 z-50 bg-card border-t border-border"
      aria-label="Primary navigation"
    >
      <div className="flex items-stretch justify-around">
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const isActive = pathname === tab.path || pathname.startsWith(tab.path + '/');
          return (
            <Link
              key={tab.path}
              href={tab.path}
              aria-current={isActive ? 'page' : undefined}
              className={[
                'flex flex-col items-center gap-1 py-3 px-3 text-xs transition-colors flex-1',
                'min-h-[44px] justify-center',
                isActive ? 'text-primary' : 'text-muted-foreground hover:text-foreground',
              ].join(' ')}
            >
              <Icon size={20} strokeWidth={isActive ? 2 : 1.5} aria-hidden />
              <span>{tab.label}</span>
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
