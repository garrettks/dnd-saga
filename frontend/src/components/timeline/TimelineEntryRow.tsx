'use client';

import { useState } from 'react';
import {
  BookOpen,
  User,
  UserCog,
  MapPin,
  Scroll,
  Shield,
  Backpack,
  Coins,
  Swords,
  FileText,
} from 'lucide-react';
import { EntityDrawer } from './EntityDrawer';

type EntityType = 'npc' | 'location' | 'quest' | 'faction';

interface DrawerState {
  entityType: EntityType;
  entityId: string;
}

interface Props {
  entry: Record<string, unknown>;
  campaignId: string;
  isDM: boolean;
}

function getIcon(type: unknown) {
  switch (type) {
    case 'story_event': return BookOpen;
    case 'npc_introduced': return User;
    case 'npc_updated': return UserCog;
    case 'location_updated': return MapPin;
    case 'quest_added': return Scroll;
    case 'quest_updated': return Scroll;
    case 'faction_updated': return Shield;
    case 'inventory_change': return Backpack;
    case 'currency_change': return Coins;
    case 'combat_highlight': return Swords;
    default: return FileText;
  }
}

function formatTimestamp(ts: unknown): string {
  if (typeof ts !== 'string') return '';
  try {
    return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

export function TimelineEntryRow({ entry, campaignId, isDM }: Props) {
  const [drawer, setDrawer] = useState<DrawerState | null>(null);

  const type = entry.type;
  const Icon = getIcon(type);
  const text = typeof entry.text === 'string'
    ? entry.text
    : typeof entry.description === 'string'
    ? entry.description
    : String(type ?? '');

  const timestamp = entry.timestamp ?? entry.createdAt ?? entry.occurredAt;

  // Determine if any entity link exists
  const npcId = typeof entry.npcId === 'string' ? entry.npcId : null;
  const locationId = typeof entry.locationId === 'string' ? entry.locationId : null;
  const questId = typeof entry.questId === 'string' ? entry.questId : null;
  const factionId = typeof entry.factionId === 'string' ? entry.factionId : null;

  const entityName = typeof entry.entityName === 'string' ? entry.entityName : null;

  function handleEntityClick() {
    if (npcId) { setDrawer({ entityType: 'npc', entityId: npcId }); return; }
    if (locationId) { setDrawer({ entityType: 'location', entityId: locationId }); return; }
    if (questId) { setDrawer({ entityType: 'quest', entityId: questId }); return; }
    if (factionId) { setDrawer({ entityType: 'faction', entityId: factionId }); return; }
  }

  const hasEntity = !!(npcId ?? locationId ?? questId ?? factionId);

  return (
    <>
      <div className="flex items-start gap-3 py-3 border-b border-border/50 last:border-0">
        <div className="mt-0.5 shrink-0 text-muted-foreground">
          <Icon className="h-4 w-4" />
        </div>
        <div className="flex-1 min-w-0">
          <p className="text-sm text-foreground/90 leading-snug">{text}</p>
          {hasEntity && entityName && (
            <button
              onClick={handleEntityClick}
              className="mt-1 text-xs text-primary underline underline-offset-2 hover:text-primary/80 transition-colors"
            >
              {entityName}
            </button>
          )}
          {hasEntity && !entityName && (
            <button
              onClick={handleEntityClick}
              className="mt-1 text-xs text-primary underline underline-offset-2 hover:text-primary/80 transition-colors"
            >
              View details
            </button>
          )}
        </div>
        {timestamp != null && (
          <span className="text-xs text-muted-foreground shrink-0 mt-0.5">
            {formatTimestamp(timestamp)}
          </span>
        )}
      </div>
      {drawer && (
        <EntityDrawer
          campaignId={campaignId}
          entityType={drawer.entityType}
          entityId={drawer.entityId}
          open={true}
          onClose={() => setDrawer(null)}
          isDM={isDM}
        />
      )}
    </>
  );
}
