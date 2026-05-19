'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Dice6, Send } from 'lucide-react';
import { campaigns } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { DieIcon } from '@/components/ui/DieIcon';
import type { Member } from '@/lib/api';

interface Props {
  campaignId: string;
  members: Member[];
}

const QUICK_CHECKS: Array<{
  label: string;
  dice: string;
  type: 'check' | 'save';
  skill?: string;
  ability?: string;
}> = [
  { label: 'Perception',        dice: '1d20', type: 'check', skill: 'perception' },
  { label: 'Investigation',     dice: '1d20', type: 'check', skill: 'investigation' },
  { label: 'Persuasion',        dice: '1d20', type: 'check', skill: 'persuasion' },
  { label: 'Insight',           dice: '1d20', type: 'check', skill: 'insight' },
  { label: 'Stealth',           dice: '1d20', type: 'check', skill: 'stealth' },
  { label: 'Athletics',         dice: '1d20', type: 'check', skill: 'athletics' },
  { label: 'Dexterity Save',    dice: '1d20', type: 'save',  ability: 'dex' },
  { label: 'Constitution Save', dice: '1d20', type: 'save',  ability: 'con' },
  { label: 'Wisdom Save',       dice: '1d20', type: 'save',  ability: 'wis' },
];

export function DmPromptLauncher({ campaignId, members }: Props) {
  const qc = useQueryClient();
  const players = members.filter((m) => m.role === 'player');
  const [selected, setSelected] = useState<string[]>(() => players.map((p) => p.userId));
  const [label, setLabel] = useState('Perception');
  const [diceCount, setDiceCount] = useState(1);
  const [diceSides, setDiceSides] = useState(20);
  const dice = `${diceCount}d${diceSides}`;
  const [type, setType] = useState<'check' | 'save' | 'custom'>('check');
  const [skill, setSkill] = useState<string | undefined>('perception');
  const [ability, setAbility] = useState<string | undefined>(undefined);

  const { data: activeResults = [] } = useQuery({
    queryKey: ['dice-prompts', 'active', campaignId],
    queryFn: () => campaigns.getActiveDicePrompts(campaignId),
    enabled: !!campaignId,
    refetchInterval: 5000,
  });

  const mutation = useMutation({
    mutationFn: () =>
      campaigns.broadcastDicePrompt(campaignId, {
        targetUserIds: selected,
        type,
        label,
        dice,
        skill,
        ability,
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['dice-prompts', 'active', campaignId] });
    },
  });

  const dismissMutation = useMutation({
    mutationFn: () => campaigns.dismissAllDicePrompts(campaignId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['dice-prompts', 'active', campaignId] });
    },
  });

  function toggleUser(userId: string) {
    setSelected((cur) =>
      cur.includes(userId) ? cur.filter((u) => u !== userId) : [...cur, userId]
    );
  }

  function applyQuick(q: (typeof QUICK_CHECKS)[number]) {
    setLabel(q.label);
    setDiceCount(1);
    setDiceSides(20);
    setType(q.type);
    setSkill('skill' in q ? q.skill : undefined);
    setAbility('ability' in q ? q.ability : undefined);
  }

  return (
    <div className="space-y-3">
      {activeResults.length > 0 && (
        <div className="rounded-lg border border-border bg-card p-3 space-y-2">
          <div className="flex items-center justify-between">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Roll Results — {activeResults[0].label}
            </p>
            <Button
              size="sm"
              variant="outline"
              onClick={() => dismissMutation.mutate()}
              disabled={dismissMutation.isPending}
            >
              {dismissMutation.isPending ? 'Dismissing…' : 'Dismiss All'}
            </Button>
          </div>
          <div className="space-y-1">
            {activeResults.map((r) => (
              <div key={r.promptId} className="flex items-center justify-between text-sm">
                <span className="text-foreground">{r.characterName ?? r.targetUserId}</span>
                {r.result != null
                  ? <span className="font-bold text-emerald-400">{r.result}</span>
                  : <span className="text-muted-foreground text-xs">Waiting…</span>
                }
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="rounded-lg border border-border bg-card p-4 space-y-3">
        <div className="flex items-center gap-2">
          <Dice6 size={16} className="text-primary" />
          <p className="text-sm font-semibold">Prompt players to roll</p>
        </div>

        <div className="flex items-center gap-2">
          <DieIcon dice={dice} size={42} />
          <div className="flex-1 space-y-1">
            <Input
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="Check label (e.g. Perception)"
              className="h-8 text-sm"
            />
            <div className="flex items-center gap-2">
              <Input
                type="number"
                min={1}
                max={20}
                value={diceCount}
                onChange={(e) => setDiceCount(Math.max(1, parseInt(e.target.value, 10) || 1))}
                className="h-8 text-sm font-semibold w-14 text-center"
              />
              <span className="text-xs text-muted-foreground">×</span>
              <select
                value={diceSides}
                onChange={(e) => setDiceSides(parseInt(e.target.value, 10))}
                className="h-7 rounded-md border border-input bg-background px-2 text-xs"
              >
                {[4, 6, 8, 10, 12, 20, 100].map((s) => (
                  <option key={s} value={s}>d{s}</option>
                ))}
              </select>
              <select
                value={type}
                onChange={(e) => setType(e.target.value as typeof type)}
                className="h-7 rounded-md border border-input bg-background px-2 text-xs"
              >
                <option value="check">Check</option>
                <option value="save">Save</option>
                <option value="custom">Custom</option>
              </select>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {QUICK_CHECKS.map((q) => (
            <button
              key={q.label}
              type="button"
              onClick={() => applyQuick(q)}
              className="rounded-full border border-border bg-secondary/40 px-2.5 py-0.5 text-xs hover:bg-secondary"
            >
              {q.label}
            </button>
          ))}
        </div>

        {players.length > 0 ? (
          <div className="space-y-1.5">
            <p className="text-xs uppercase tracking-wide text-muted-foreground">Targets</p>
            <div className="flex flex-wrap gap-1.5">
              {players.map((p) => {
                const on = selected.includes(p.userId);
                return (
                  <button
                    key={p.userId}
                    type="button"
                    onClick={() => toggleUser(p.userId)}
                    className={`rounded-full border px-2.5 py-0.5 text-xs transition-colors ${
                      on
                        ? 'border-primary bg-primary/20 text-foreground'
                        : 'border-border bg-background/40 text-muted-foreground'
                    }`}
                  >
                    {p.characterName ?? p.displayName}
                  </button>
                );
              })}
            </div>
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">No players in this campaign yet.</p>
        )}

        <Button
          onClick={() => mutation.mutate()}
          disabled={
            mutation.isPending || selected.length === 0 || !label.trim() || !dice.trim()
          }
          className="w-full"
          size="sm"
        >
          <Send size={14} className="mr-1.5" />
          {mutation.isPending ? 'Sending…' : `Send to ${selected.length || 'no one'}`}
        </Button>

        {mutation.isError && (
          <p className="text-xs text-destructive">Failed to send. Try again.</p>
        )}
        {mutation.isSuccess && (
          <p className="text-xs text-emerald-400">Prompt sent.</p>
        )}
      </div>
    </div>
  );
}
