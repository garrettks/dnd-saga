'use client';

import { useMemo, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { encounters } from '@/lib/api';
import { queryClient, queryKeys } from '@/lib/queryClient';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { DieIcon } from '@/components/ui/DieIcon';
import type { EncounterCombatant } from '@/components/combat/CombatView';
import {
  initiativeTypeLabel,
  isManualInitiativeCombatant,
} from '@/components/combat/initiativeGrouping';

interface EnemyInitiativeDialogProps {
  campaignId: string;
  encounterId: string;
  combatants: EncounterCombatant[];
  /** DM user id — unassigned companions (controller = DM) stay in this dialog. */
  dmUserId?: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

interface RollDraft {
  combatantId: string;
  name: string;
  typeLabel: string;
  modifier: number;
  existing: number | null;
  d20: string;
}

// DM-only sheet for entering d20 rolls for every enemy/NPC/unassigned companion.
// Assigned companions roll on their player's client. Mirrors the player-side
// raw-d20 entry: DM types the number shown on the die, we display the modifier
// and auto-computed total, and submitting sends one bulk request so the server
// can atomically flip the phase if this completes the roster.
export function EnemyInitiativeDialog({
  campaignId,
  encounterId,
  combatants,
  dmUserId,
  open,
  onOpenChange,
}: EnemyInitiativeDialogProps) {
  const enemyRows = useMemo(
    () =>
      combatants.filter((c) => isManualInitiativeCombatant(c, dmUserId)),
    [combatants, dmUserId]
  );

  const [drafts, setDrafts] = useState<RollDraft[]>(() =>
    enemyRows.map((c) => ({
      combatantId: c.combatantId,
      name: c.name,
      typeLabel: initiativeTypeLabel(c),
      modifier: c.initiativeModifier ?? 0,
      existing: c.initiative ?? null,
      d20: '',
    }))
  );

  // When the dialog re-opens with a different roster, sync the draft state.
  // (We cannot useEffect to reset on open without causing flicker on first
  // render; instead, keep drafts stable and only refresh when the enemy
  // composition changes.)
  const enemyIds = enemyRows.map((r) => r.combatantId).join(',');
  const draftIds = drafts.map((d) => d.combatantId).join(',');
  if (open && enemyIds !== draftIds) {
    setDrafts(
      enemyRows.map((c) => ({
        combatantId: c.combatantId,
        name: c.name,
        typeLabel: initiativeTypeLabel(c),
        modifier: c.initiativeModifier ?? 0,
        existing: c.initiative ?? null,
        d20: '',
      }))
    );
  }

  const mutation = useMutation({
    mutationFn: (rolls: Array<{ combatantId: string; d20: number }>) =>
      encounters.submitInitiativeBulk(campaignId, encounterId, rolls),
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: queryKeys.encounters.detail(campaignId, encounterId),
      });
      onOpenChange(false);
    },
  });

  function updateDraft(id: string, d20: string) {
    setDrafts((prev) =>
      prev.map((d) => (d.combatantId === id ? { ...d, d20 } : d))
    );
  }

  function handleSubmit() {
    const rolls = drafts
      .map((d) => {
        const n = parseInt(d.d20, 10);
        return !isNaN(n) && n >= 1 && n <= 20
          ? { combatantId: d.combatantId, d20: n }
          : null;
      })
      .filter((r): r is { combatantId: string; d20: number } => r !== null);
    if (rolls.length === 0) return;
    mutation.mutate(rolls);
  }

  const anyValid = drafts.some((d) => {
    const n = parseInt(d.d20, 10);
    return !isNaN(n) && n >= 1 && n <= 20;
  });
  const pendingDrafts = drafts.filter((d) => d.existing === null);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <DieIcon dice="1d20" size={28} />
            Roll Initiative for Manual Combatants
          </DialogTitle>
          <DialogDescription>
            Enter the d20 face for each combatant — the app will add each
            modifier automatically. {pendingDrafts.length === 0
              ? 'All manual combatants already rolled; edits are optional.'
              : `${pendingDrafts.length} still need a roll.`}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-2 pr-1">
          {drafts.map((draft) => {
            const n = parseInt(draft.d20, 10);
            const valid = !isNaN(n) && n >= 1 && n <= 20;
            const total = valid ? n + draft.modifier : null;
            const modLabel =
              draft.modifier === 0
                ? '+0'
                : draft.modifier > 0
                ? `+${draft.modifier}`
                : `${draft.modifier}`;
            return (
              <div
                key={draft.combatantId}
                className="flex items-center gap-3 rounded-md border border-border/60 bg-muted/20 px-3 py-2"
              >
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-foreground">
                    {draft.name}
                  </p>
                  <p className="text-[11px] text-muted-foreground">
                    {draft.typeLabel} · modifier {modLabel}
                    {draft.existing !== null && (
                      <span className="ml-2 text-emerald-400">
                        current: {draft.existing}
                      </span>
                    )}
                  </p>
                </div>
                <Input
                  type="number"
                  min={1}
                  max={20}
                  inputMode="numeric"
                  placeholder="d20"
                  value={draft.d20}
                  onChange={(e) => updateDraft(draft.combatantId, e.target.value)}
                  className="h-9 w-16 text-center font-mono text-sm font-semibold"
                />
                <div className="w-12 text-right font-mono tabular-nums text-sm">
                  {total !== null ? (
                    <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 font-semibold text-emerald-200">
                      {total}
                    </span>
                  ) : (
                    <span className="text-muted-foreground">—</span>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {mutation.isError && (
          <p className="text-xs text-red-400">
            Failed to submit initiative. Try again.
          </p>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            onClick={handleSubmit}
            disabled={!anyValid || mutation.isPending}
          >
            {mutation.isPending ? 'Submitting…' : 'Submit rolls'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
