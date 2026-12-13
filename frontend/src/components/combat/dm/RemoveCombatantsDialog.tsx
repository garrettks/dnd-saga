'use client';

import { UserMinus } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogDescription,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import type { EncounterCombatant } from '@/components/combat/CombatView';
import {
  combatantKindLabel,
  confirmRemoveFromBattle,
  useRemoveFromBattle,
} from './useRemoveFromBattle';

interface RemoveCombatantsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  campaignId: string;
  encounterId: string;
  combatants: EncounterCombatant[];
}

export function RemoveCombatantsDialog({
  open,
  onOpenChange,
  campaignId,
  encounterId,
  combatants,
}: RemoveCombatantsDialogProps) {
  const removeMutation = useRemoveFromBattle(campaignId, encounterId);

  const sorted = [...combatants].sort((a, b) => {
    if (a.isDefeated !== b.isDefeated) return a.isDefeated ? 1 : -1;
    return a.name.localeCompare(b.name);
  });

  function handleRemove(combatant: EncounterCombatant) {
    if (!confirmRemoveFromBattle(combatant.name)) return;
    removeMutation.mutate(combatant.combatantId, {
      onSuccess: () => {
        if (combatants.length <= 1) onOpenChange(false);
      },
    });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Remove from battle</DialogTitle>
          <DialogDescription>
            Drop anyone from this fight at any time — party members, companions,
            NPCs, or enemies. If it is their turn, combat advances to the next
            combatant.
          </DialogDescription>
        </DialogHeader>

        {sorted.length === 0 ? (
          <p className="text-xs text-muted-foreground">No one is in this battle.</p>
        ) : (
          <ul className="space-y-1.5">
            {sorted.map((c) => {
              const removing =
                removeMutation.isPending && removeMutation.variables === c.combatantId;
              return (
                <li
                  key={c.combatantId}
                  className={`flex items-center gap-2 rounded-lg border px-3 py-2 ${
                    c.isDefeated
                      ? 'border-zinc-800 bg-zinc-950/40 opacity-60'
                      : 'border-zinc-700 bg-zinc-900'
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <p className={`text-sm font-medium truncate ${c.isDefeated ? 'line-through' : ''}`}>
                      {c.name}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {c.hpCurrent != null && c.hpMax != null
                        ? `HP ${c.hpCurrent}/${c.hpMax}`
                        : 'HP —'}
                      {c.initiative != null ? ` · Init ${c.initiative}` : ' · Init —'}
                    </p>
                  </div>
                  <Badge variant="secondary" className="shrink-0 text-[10px]">
                    {combatantKindLabel(c)}
                  </Badge>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 shrink-0 gap-1 text-xs text-red-300 hover:border-red-500 hover:bg-red-950/40 hover:text-red-200"
                    disabled={removeMutation.isPending}
                    onClick={() => handleRemove(c)}
                  >
                    <UserMinus size={12} />
                    {removing ? 'Removing…' : 'Remove'}
                  </Button>
                </li>
              );
            })}
          </ul>
        )}

        {removeMutation.isError && (
          <p className="text-xs text-red-400">Failed to remove combatant. Try again.</p>
        )}

        <DialogFooter className="pt-2">
          <Button type="button" variant="outline" size="sm" onClick={() => onOpenChange(false)}>
            Done
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
