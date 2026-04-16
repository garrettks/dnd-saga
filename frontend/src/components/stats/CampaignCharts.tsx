'use client';

import { useQuery } from '@tanstack/react-query';
import { motion } from 'framer-motion';
import { combatStats } from '@/lib/api';
import { queryKeys } from '@/lib/queryClient';
import { Skeleton } from '@/components/ui/skeleton';
import { BarChart2 } from 'lucide-react';
import {
  BarChart,
  Bar,
  LineChart,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  Legend,
  ResponsiveContainer,
} from 'recharts';

// ---- Types -------------------------------------------------------------------

interface SessionCharStat {
  characterId: string;
  characterName: string;
  damageDealt: number;
  damageTaken: number;
  healingDone: number;
  kills: number;
}

interface SessionChartEntry {
  sessionId: string;
  sessionName: string;
  sessionNumber: number;
  characters: SessionCharStat[];
}

interface CampaignStatsResponse {
  chartData: SessionChartEntry[];
}

// ---- Constants ---------------------------------------------------------------

const CHARACTER_COLORS = [
  '#ef4444',
  '#f97316',
  '#eab308',
  '#22c55e',
  '#3b82f6',
  '#a855f7',
];

// ---- Helpers -----------------------------------------------------------------

/** Build flat per-session row keyed by sessionNumber with one prop per character. */
function buildSessionRows(
  chartData: SessionChartEntry[],
  field: keyof Omit<SessionCharStat, 'characterId' | 'characterName'>
): Record<string, number | string>[] {
  return chartData.map((session) => {
    const row: Record<string, number | string> = {
      session: `S${session.sessionNumber}`,
    };
    for (const char of session.characters) {
      row[char.characterName] = char[field];
    }
    return row;
  });
}

/** Collect unique character names across all sessions (ordered by first appearance). */
function collectCharacters(chartData: SessionChartEntry[]): string[] {
  const seen = new Set<string>();
  const names: string[] = [];
  for (const session of chartData) {
    for (const char of session.characters) {
      if (!seen.has(char.characterName)) {
        seen.add(char.characterName);
        names.push(char.characterName);
      }
    }
  }
  return names;
}

/** Build kill count totals per character across all sessions. */
function buildKillTotals(chartData: SessionChartEntry[]): { name: string; kills: number }[] {
  const totals = new Map<string, number>();
  for (const session of chartData) {
    for (const char of session.characters) {
      totals.set(char.characterName, (totals.get(char.characterName) ?? 0) + char.kills);
    }
  }
  return Array.from(totals.entries()).map(([name, kills]) => ({ name, kills }));
}

// ---- Sub-chart ---------------------------------------------------------------

function NoDataPlaceholder() {
  return (
    <div className="flex flex-col items-center justify-center h-[220px] text-center">
      <BarChart2 size={28} className="text-muted-foreground opacity-40 mb-2" />
      <p className="text-xs text-muted-foreground">No combat data yet</p>
    </div>
  );
}

// ---- Main component ----------------------------------------------------------

interface Props {
  campaignId: string;
}

export function CampaignCharts({ campaignId }: Props) {
  const { data, isLoading, isError } = useQuery<CampaignStatsResponse>({
    queryKey: queryKeys.combatStats.campaign(campaignId),
    queryFn: () =>
      combatStats.campaign(campaignId) as Promise<CampaignStatsResponse>,
  });

  if (isLoading) {
    return (
      <div className="flex flex-col gap-6">
        {[1, 2, 3, 4].map((i) => (
          <Skeleton key={i} className="h-[220px] w-full rounded-xl" />
        ))}
      </div>
    );
  }

  if (isError) {
    return (
      <div className="flex flex-col items-center justify-center py-10 gap-2 text-center">
        <BarChart2 size={36} className="text-red-500 opacity-50" />
        <p className="text-sm text-muted-foreground">Failed to load campaign stats.</p>
      </div>
    );
  }

  const chartData = data?.chartData ?? [];
  const hasData = chartData.length > 0;
  const characters = hasData ? collectCharacters(chartData) : [];

  const dealtRows = hasData ? buildSessionRows(chartData, 'damageDealt') : [];
  const healingRows = hasData ? buildSessionRows(chartData, 'healingDone') : [];
  const takenRows = hasData ? buildSessionRows(chartData, 'damageTaken') : [];
  const killTotals = hasData ? buildKillTotals(chartData) : [];

  const chartFade = {
    initial: { opacity: 0, y: 8 },
    animate: { opacity: 1, y: 0 },
    transition: { duration: 0.35 },
  };

  return (
    <div className="flex flex-col gap-8">
      {/* Chart 1: Damage Dealt */}
      <motion.div {...chartFade}>
        <p className="text-sm font-semibold text-foreground mb-2">
          Damage Dealt Over Time
        </p>
        {!hasData ? (
          <NoDataPlaceholder />
        ) : (
          <ResponsiveContainer width="100%" height={220}>
            <BarChart data={dealtRows} margin={{ top: 4, right: 4, left: -16, bottom: 0 }}>
              <XAxis
                dataKey="session"
                tick={{ fill: '#94a3b8', fontSize: 11 }}
                axisLine={false}
                tickLine={false}
              />
              <YAxis
                tick={{ fill: '#94a3b8', fontSize: 11 }}
                axisLine={false}
                tickLine={false}
              />
              <Tooltip
                contentStyle={{ background: '#1e293b', border: '1px solid #334155', borderRadius: 6 }}
                labelStyle={{ color: '#cbd5e1' }}
                itemStyle={{ color: '#e2e8f0' }}
              />
              <Legend wrapperStyle={{ fontSize: 11, color: '#94a3b8' }} />
              {characters.map((name, idx) => (
                <Bar
                  key={name}
                  dataKey={name}
                  fill={CHARACTER_COLORS[idx % CHARACTER_COLORS.length]}
                  radius={[3, 3, 0, 0]}
                />
              ))}
            </BarChart>
          </ResponsiveContainer>
        )}
      </motion.div>

      {/* Chart 2: Healing Done */}
      <motion.div {...chartFade} transition={{ duration: 0.35, delay: 0.05 }}>
        <p className="text-sm font-semibold text-foreground mb-2">
          Healing Done Over Time
        </p>
        {!hasData ? (
          <NoDataPlaceholder />
        ) : (
          <ResponsiveContainer width="100%" height={220}>
            <LineChart data={healingRows} margin={{ top: 4, right: 4, left: -16, bottom: 0 }}>
              <XAxis
                dataKey="session"
                tick={{ fill: '#94a3b8', fontSize: 11 }}
                axisLine={false}
                tickLine={false}
              />
              <YAxis
                tick={{ fill: '#94a3b8', fontSize: 11 }}
                axisLine={false}
                tickLine={false}
              />
              <Tooltip
                contentStyle={{ background: '#1e293b', border: '1px solid #334155', borderRadius: 6 }}
                labelStyle={{ color: '#cbd5e1' }}
                itemStyle={{ color: '#e2e8f0' }}
              />
              <Legend wrapperStyle={{ fontSize: 11, color: '#94a3b8' }} />
              {characters.map((name, idx) => (
                <Line
                  key={name}
                  type="monotone"
                  dataKey={name}
                  stroke={CHARACTER_COLORS[idx % CHARACTER_COLORS.length]}
                  strokeWidth={2}
                  dot={{ r: 3 }}
                  activeDot={{ r: 5 }}
                />
              ))}
            </LineChart>
          </ResponsiveContainer>
        )}
      </motion.div>

      {/* Chart 3: Damage Taken */}
      <motion.div {...chartFade} transition={{ duration: 0.35, delay: 0.1 }}>
        <p className="text-sm font-semibold text-foreground mb-2">
          Damage Taken Over Time
        </p>
        {!hasData ? (
          <NoDataPlaceholder />
        ) : (
          <ResponsiveContainer width="100%" height={220}>
            <BarChart data={takenRows} margin={{ top: 4, right: 4, left: -16, bottom: 0 }}>
              <XAxis
                dataKey="session"
                tick={{ fill: '#94a3b8', fontSize: 11 }}
                axisLine={false}
                tickLine={false}
              />
              <YAxis
                tick={{ fill: '#94a3b8', fontSize: 11 }}
                axisLine={false}
                tickLine={false}
              />
              <Tooltip
                contentStyle={{ background: '#1e293b', border: '1px solid #334155', borderRadius: 6 }}
                labelStyle={{ color: '#cbd5e1' }}
                itemStyle={{ color: '#e2e8f0' }}
              />
              <Legend wrapperStyle={{ fontSize: 11, color: '#94a3b8' }} />
              {characters.map((name, idx) => (
                <Bar
                  key={name}
                  dataKey={name}
                  fill={CHARACTER_COLORS[idx % CHARACTER_COLORS.length]}
                  radius={[3, 3, 0, 0]}
                />
              ))}
            </BarChart>
          </ResponsiveContainer>
        )}
      </motion.div>

      {/* Chart 4: Kill Count */}
      <motion.div {...chartFade} transition={{ duration: 0.35, delay: 0.15 }}>
        <p className="text-sm font-semibold text-foreground mb-2">Kill Count</p>
        {!hasData || killTotals.length === 0 ? (
          <NoDataPlaceholder />
        ) : (
          <ResponsiveContainer width="100%" height={220}>
            <BarChart data={killTotals} margin={{ top: 4, right: 4, left: -16, bottom: 0 }}>
              <XAxis
                dataKey="name"
                tick={{ fill: '#94a3b8', fontSize: 11 }}
                axisLine={false}
                tickLine={false}
              />
              <YAxis
                tick={{ fill: '#94a3b8', fontSize: 11 }}
                axisLine={false}
                tickLine={false}
              />
              <Tooltip
                contentStyle={{ background: '#1e293b', border: '1px solid #334155', borderRadius: 6 }}
                labelStyle={{ color: '#cbd5e1' }}
                itemStyle={{ color: '#e2e8f0' }}
              />
              {killTotals.map((entry, idx) => (
                <Bar
                  key={entry.name}
                  dataKey="kills"
                  fill={CHARACTER_COLORS[idx % CHARACTER_COLORS.length]}
                  radius={[3, 3, 0, 0]}
                />
              ))}
            </BarChart>
          </ResponsiveContainer>
        )}
      </motion.div>
    </div>
  );
}
