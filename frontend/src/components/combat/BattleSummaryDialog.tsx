'use client';

import { useDndStore } from '@/store';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Trophy, Swords, Heart, Skull } from 'lucide-react';

export function BattleSummaryDialog() {
  const summary = useDndStore((s) => s.battleEndSummary);
  const setBattleEndSummary = useDndStore((s) => s.setBattleEndSummary);

  if (!summary) return null;

  const { summary: stats } = summary;
  const partyWithDamage = stats.party.filter((p) => p.damageTaken > 0);

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) setBattleEndSummary(null);
      }}
    >
      <DialogContent className="sm:max-w-md max-h-[85dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Trophy size={20} className="text-amber-400" />
            {summary.autoEnded ? 'Victory!' : 'Battle Over'}
          </DialogTitle>
          <DialogDescription>
            {summary.encounterName} · {summary.rounds} round{summary.rounds === 1 ? '' : 's'}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-2">
            <div className="rounded-lg border border-zinc-800 bg-zinc-900/50 p-3 text-center">
              <div className="flex items-center justify-center gap-1 text-xs text-muted-foreground mb-1">
                <Skull size={12} />
                Enemies defeated
              </div>
              <p className="text-2xl font-bold text-foreground">{stats.totalKills}</p>
            </div>
            <div className="rounded-lg border border-zinc-800 bg-zinc-900/50 p-3 text-center">
              <div className="flex items-center justify-center gap-1 text-xs text-muted-foreground mb-1">
                <Heart size={12} />
                Party damage taken
              </div>
              <p className="text-2xl font-bold text-foreground">{stats.totalDamageTaken}</p>
            </div>
          </div>

          {stats.defeatedEnemies.length > 0 && (
            <div>
              <p className="text-xs uppercase tracking-wide text-muted-foreground mb-1.5">
                Defeated
              </p>
              <div className="flex flex-wrap gap-1.5">
                {stats.defeatedEnemies.map((e) => (
                  <span
                    key={e.name}
                    className="rounded-full border border-zinc-700 bg-zinc-800 px-2 py-0.5 text-xs text-zinc-200"
                  >
                    {e.name}
                  </span>
                ))}
              </div>
            </div>
          )}

          {partyWithDamage.length > 0 && (
            <div>
              <p className="text-xs uppercase tracking-wide text-muted-foreground mb-1.5 flex items-center gap-1">
                <Swords size={12} />
                Party condition
              </p>
              <div className="space-y-1.5">
                {stats.party.map((p) => (
                  <div
                    key={p.characterName}
                    className="flex items-center justify-between rounded-md border border-zinc-800 bg-zinc-950/60 px-3 py-2 text-sm"
                  >
                    <span className="font-medium">{p.characterName}</span>
                    {p.damageTaken > 0 ? (
                      <span className="text-red-400 text-xs">−{p.damageTaken} HP</span>
                    ) : (
                      <span className="text-emerald-400 text-xs">Unscathed</span>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        <DialogFooter>
          <Button className="w-full" onClick={() => setBattleEndSummary(null)}>
            Continue
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
