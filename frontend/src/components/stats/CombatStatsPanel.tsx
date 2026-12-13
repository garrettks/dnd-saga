'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { motion, AnimatePresence } from 'framer-motion';
import { encounters, combatStats } from '@/lib/api';
import { queryKeys } from '@/lib/queryClient';
import { Card } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { Swords, ChevronDown, ChevronRight } from 'lucide-react';

// ---- Local type casts --------------------------------------------------------

interface EncounterSummary {
  encounterId: string;
  name: string | null;
  sessionId: string | null;
  sessionName: string | null;
  startedAt: string;
  endedAt: string | null;
  status: 'active' | 'ended';
  mvpCharacterName?: string | null;
}

interface EncounterCharStat {
  combatantId?: string;
  characterId: string | null;
  characterName: string;
  damageDealt: number;
  damageTaken: number;
  healingDone: number;
  kills: number;
}

interface EncounterStats {
  totalDamageDealt?: number;
  totalDamageTaken?: number;
  totalHealingDone?: number;
  totalKills?: number;
  characters?: EncounterCharStat[];
}

// ---- Helpers -----------------------------------------------------------------

function formatDuration(startedAt: string, endedAt: string | null): string {
  if (!endedAt) return '—';
  const diffMs = new Date(endedAt).getTime() - new Date(startedAt).getTime();
  const totalMinutes = Math.floor(diffMs / 60_000);
  if (totalMinutes < 60) return `${totalMinutes}m`;
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

// ---- Encounter detail row (expanded) -----------------------------------------

interface DetailPanelProps {
  campaignId: string;
  encounterId: string;
}

function EncounterDetailPanel({ campaignId, encounterId }: DetailPanelProps) {
  const { data, isLoading, isError } = useQuery<EncounterStats>({
    queryKey: queryKeys.combatStats.encounter(campaignId, encounterId),
    queryFn: () =>
      combatStats.encounter(campaignId, encounterId) as Promise<EncounterStats>,
  });

  if (isLoading) {
    return (
      <div className="flex flex-col gap-2 p-3">
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-3/4" />
      </div>
    );
  }

  if (isError || !data) {
    return (
      <p className="text-xs text-red-400 p-3">
        Failed to load encounter stats.
      </p>
    );
  }

  return (
    <div className="px-3 pb-3 pt-1 flex flex-col gap-3">
      {/* Aggregate stats */}
      <div className="grid grid-cols-4 gap-2">
        <div className="flex flex-col items-center bg-muted rounded-md py-2 px-1">
          <span className="text-xs text-muted-foreground leading-tight">Dealt</span>
          <span className="text-sm font-bold text-red-400">
            {data.totalDamageDealt ?? 0}
          </span>
        </div>
        <div className="flex flex-col items-center bg-muted rounded-md py-2 px-1">
          <span className="text-xs text-muted-foreground leading-tight">Taken</span>
          <span className="text-sm font-bold text-orange-400">
            {data.totalDamageTaken ?? 0}
          </span>
        </div>
        <div className="flex flex-col items-center bg-muted rounded-md py-2 px-1">
          <span className="text-xs text-muted-foreground leading-tight">Healed</span>
          <span className="text-sm font-bold text-green-400">
            {data.totalHealingDone ?? 0}
          </span>
        </div>
        <div className="flex flex-col items-center bg-muted rounded-md py-2 px-1">
          <span className="text-xs text-muted-foreground leading-tight">Kills</span>
          <span className="text-sm font-bold text-amber-400">
            {data.totalKills ?? 0}
          </span>
        </div>
      </div>

      {/* Per-character breakdown */}
      {data.characters && data.characters.length > 0 && (
        <div className="flex flex-col gap-1">
          <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
            Per Character
          </p>
          {data.characters.map((char) => (
            <div
              key={char.combatantId ?? char.characterId ?? char.characterName}
              className="flex items-center justify-between text-xs py-1 border-b border-border last:border-0"
            >
              <span className="font-medium text-foreground truncate max-w-[120px]">
                {char.characterName}
              </span>
              <div className="flex gap-3 text-muted-foreground shrink-0">
                <span>
                  <span className="text-red-400">{char.damageDealt}</span> dealt
                </span>
                <span>
                  <span className="text-orange-400">{char.damageTaken}</span> taken
                </span>
                <span>
                  <span className="text-green-400">{char.healingDone}</span> healed
                </span>
                <span>
                  <span className="text-amber-400">{char.kills}</span> kills
                </span>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ---- Main component ----------------------------------------------------------

interface Props {
  campaignId: string;
}

export function CombatStatsPanel({ campaignId }: Props) {
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const { data, isLoading, isError } = useQuery<EncounterSummary[]>({
    queryKey: queryKeys.encounters.list(campaignId),
    queryFn: () =>
      encounters.list(campaignId) as Promise<EncounterSummary[]>,
  });

  if (isLoading) {
    return (
      <div className="flex flex-col gap-3">
        {[1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-16 w-full rounded-xl" />
        ))}
      </div>
    );
  }

  if (isError) {
    return (
      <div className="flex flex-col items-center justify-center py-10 gap-2 text-center">
        <Swords size={36} className="text-red-500 opacity-50" />
        <p className="text-sm text-muted-foreground">
          Failed to load encounter history.
        </p>
      </div>
    );
  }

  if (!data || data.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-10 gap-2 text-center">
        <Swords size={36} className="text-muted-foreground opacity-40" />
        <p className="text-sm text-muted-foreground">No encounters yet.</p>
      </div>
    );
  }

  function toggleExpand(encounterId: string) {
    setExpandedId((prev) => (prev === encounterId ? null : encounterId));
  }

  return (
    <div className="flex flex-col gap-2">
      {data.map((enc) => {
        const isExpanded = expandedId === enc.encounterId;
        return (
          <Card
            key={enc.encounterId}
            className="overflow-hidden cursor-pointer select-none"
            onClick={() => toggleExpand(enc.encounterId)}
          >
            {/* Summary row */}
            <div className="flex items-center gap-3 p-3">
              <div className="flex-shrink-0">
                {isExpanded ? (
                  <ChevronDown size={16} className="text-muted-foreground" />
                ) : (
                  <ChevronRight size={16} className="text-muted-foreground" />
                )}
              </div>

              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-medium text-foreground truncate">
                    {enc.name ?? 'Unnamed Encounter'}
                  </span>
                  {enc.status === 'active' && (
                    <Badge className="text-[10px] py-0 px-1.5 bg-green-600 text-white border-0">
                      Active
                    </Badge>
                  )}
                </div>
                <div className="flex items-center gap-2 mt-0.5">
                  {enc.sessionName && (
                    <span className="text-xs text-muted-foreground truncate max-w-[100px]">
                      {enc.sessionName}
                    </span>
                  )}
                  <span className="text-xs text-muted-foreground">
                    {formatDate(enc.startedAt)}
                  </span>
                </div>
              </div>

              <div className="flex flex-col items-end gap-1 flex-shrink-0">
                <span className="text-xs text-muted-foreground">
                  {formatDuration(enc.startedAt, enc.endedAt)}
                </span>
                {enc.mvpCharacterName && (
                  <span className="text-[10px] text-amber-400 font-medium">
                    MVP: {enc.mvpCharacterName}
                  </span>
                )}
              </div>
            </div>

            {/* Expandable detail */}
            <AnimatePresence initial={false}>
              {isExpanded && (
                <motion.div
                  key="detail"
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: 'auto', opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  transition={{ duration: 0.2 }}
                  className="overflow-hidden border-t border-border"
                >
                  <EncounterDetailPanel
                    campaignId={campaignId}
                    encounterId={enc.encounterId}
                  />
                </motion.div>
              )}
            </AnimatePresence>
          </Card>
        );
      })}
    </div>
  );
}
