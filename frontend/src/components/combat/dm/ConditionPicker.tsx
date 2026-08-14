'use client';

import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { encounters } from '@/lib/api';
import { queryClient, queryKeys } from '@/lib/queryClient';
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';

const ALL_CONDITIONS = [
  'Blinded',
  'Charmed',
  'Deafened',
  'Exhausted',
  'Frightened',
  'Grappled',
  'Incapacitated',
  'Invisible',
  'Paralyzed',
  'Petrified',
  'Poisoned',
  'Prone',
  'Restrained',
  'Stunned',
  'Unconscious',
] as const;

interface ConditionPickerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  campaignId: string;
  encounterId: string;
  combatantId: string;
  activeConditions: string[];
}

export function ConditionPicker({
  open,
  onOpenChange,
  campaignId,
  encounterId,
  combatantId,
  activeConditions,
}: ConditionPickerProps) {
  const [duration, setDuration] = useState<string>('');

  const addMutation = useMutation({
    mutationFn: ({ condition, durationRounds }: { condition: string; durationRounds?: number }) =>
      encounters.addCondition(campaignId, encounterId, combatantId, condition, durationRounds),
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: queryKeys.encounters.detail(campaignId, encounterId),
      });
    },
  });

  const removeMutation = useMutation({
    mutationFn: (condition: string) =>
      encounters.removeCondition(campaignId, encounterId, combatantId, condition),
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: queryKeys.encounters.detail(campaignId, encounterId),
      });
    },
  });

  function handleToggle(condition: string) {
    const isActive = activeConditions.includes(condition);
    if (isActive) {
      removeMutation.mutate(condition);
    } else {
      const parsedDuration = duration.trim() !== '' ? parseInt(duration, 10) : undefined;
      addMutation.mutate({
        condition,
        durationRounds: parsedDuration && !isNaN(parsedDuration) ? parsedDuration : undefined,
      });
    }
  }

  const isBusy = addMutation.isPending || removeMutation.isPending;

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="bottom" className="max-h-[60dvh] overflow-y-auto">
        <SheetHeader>
          <SheetTitle>Add / Remove Conditions</SheetTitle>
        </SheetHeader>

        <div className="mt-4 space-y-4">
          {/* Duration input */}
          <div className="flex items-center gap-3">
            <label className="text-sm text-muted-foreground whitespace-nowrap">
              Duration (rounds):
            </label>
            <Input
              type="number"
              min={1}
              placeholder="Permanent"
              value={duration}
              onChange={(e) => setDuration(e.target.value)}
              className="w-32 h-8 text-sm"
            />
            <span className="text-xs text-muted-foreground">
              Leave blank for permanent
            </span>
          </div>

          {/* Condition chips */}
          <div className="flex flex-wrap gap-2 pb-4">
            {ALL_CONDITIONS.map((condition) => {
              const isActive = activeConditions.includes(condition);
              return (
                <button
                  key={condition}
                  disabled={isBusy}
                  onClick={() => handleToggle(condition)}
                  className={`
                    px-3 py-1.5 rounded-full text-sm font-medium border transition-colors
                    disabled:opacity-50 disabled:cursor-not-allowed
                    ${isActive
                      ? 'bg-amber-600 border-amber-500 text-white'
                      : 'bg-zinc-800 border-zinc-700 text-zinc-300 hover:bg-zinc-700'
                    }
                  `}
                >
                  {condition}
                  {isActive && (
                    <span className="ml-1.5 text-amber-200">✓</span>
                  )}
                </button>
              );
            })}
          </div>

          {/* Active conditions summary */}
          {activeConditions.length > 0 && (
            <div className="flex items-center gap-2 flex-wrap border-t border-zinc-800 pt-3">
              <span className="text-xs text-muted-foreground">Active:</span>
              {activeConditions.map((c) => (
                <Badge key={c} className="bg-amber-900 text-amber-300 border-amber-700 text-xs">
                  {c}
                </Badge>
              ))}
            </div>
          )}

          {(addMutation.isError || removeMutation.isError) && (
            <p className="text-xs text-red-400">Failed to update condition. Try again.</p>
          )}

          <Button
            variant="outline"
            size="sm"
            className="w-full"
            onClick={() => onOpenChange(false)}
          >
            Done
          </Button>
        </div>
      </SheetContent>
    </Sheet>
  );
}
