'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  User,
  Sparkles,
  Backpack,
  Map,
  ScrollText,
  BarChart2,
  Settings,
} from 'lucide-react';

interface Tab {
  icon: React.ElementType;
  label: string;
  path: string;
}

interface Props {
  campaignId: string;
  role: 'dm' | 'player';
}

function getPlayerTabs(campaignId: string): Tab[] {
  return [
    { icon: User, label: 'Character', path: `/campaigns/${campaignId}/character` },
    { icon: Sparkles, label: 'Spells', path: `/campaigns/${campaignId}/spells` },
    { icon: Backpack, label: 'Inventory', path: `/campaigns/${campaignId}/inventory` },
    { icon: Map, label: 'Timeline', path: `/campaigns/${campaignId}/timeline` },
  ];
}

function getDmTabs(campaignId: string): Tab[] {
  return [
    { icon: ScrollText, label: 'Sessions', path: `/campaigns/${campaignId}/sessions` },
    { icon: BarChart2, label: 'Stats', path: `/campaigns/${campaignId}/stats` },
    { icon: Map, label: 'Timeline', path: `/campaigns/${campaignId}/timeline` },
    { icon: Settings, label: 'Settings', path: `/campaigns/${campaignId}/settings` },
  ];
}

export function BottomNav({ campaignId, role }: Props) {
  const pathname = usePathname();
  const tabs = role === 'dm' ? getDmTabs(campaignId) : getPlayerTabs(campaignId);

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
