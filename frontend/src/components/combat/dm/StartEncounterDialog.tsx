'use client';

import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { encounters } from '@/lib/api';
import { queryClient, queryKeys } from '@/lib/queryClient';
import { useDndStore } from '@/store';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogDescription,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { EnemySetupStep } from './EnemySetupStep';
import type { EnemyData } from './EnemyRosterSearch';
import { ChevronLeft } from 'lucide-react';

interface StartEncounterDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  campaignId: string;
}

type Step = 'setup' | 'enemies';

export function StartEncounterDialog({
  open,
  onOpenChange,
  campaignId,
}: StartEncounterDialogProps) {
  const setMode = useDndStore((s) => s.setMode);

  // Derive encounter number from existing encounters
  const { data: existingEncounters } = useQuery({
    queryKey: queryKeys.encounters.list(campaignId),
    queryFn: () => encounters.list(campaignId),
    enabled: open,
  });

  const encounterCount = Array.isArray(existingEncounters) ? existingEncounters.length : 0;
  const defaultName = `Encounter ${encounterCount + 1}`;

  const [step, setStep] = useState<Step>('setup');
  const [name, setName] = useState('');
  const [enemies, setEnemies] = useState<EnemyData[]>([]);

  function resolvedName() {
    return name.trim() !== '' ? name.trim() : defaultName;
  }

  const createMutation = useMutation({
    mutationFn: () => {
      const combatants = enemies.map((e) => ({
        name: e.name,
        type: 'enemy' as const,
        hpMax: e.hpMax,
        hpCurrent: e.hpMax,
        ac: e.ac,
        initiativeModifier: e.initiativeModifier,
        speed: e.speed,
        creatureType: e.creatureType,
        cr: e.cr,
        damageResistances: e.damageResistances,
        damageImmunities: e.damageImmunities,
        damageVulnerabilities: e.damageVulnerabilities,
        legendaryResistance: e.legendaryResistance,
        profile: e.profile ?? {},
        perceptionDc: e.perceptionDc ?? null,
      }));
      return encounters.create(campaignId, {
        name: resolvedName(),
        mode: 'combat',
        combatants,
      });
    },
    onSuccess: (data) => {
      const result = data as { encounterId?: string };
      queryClient.invalidateQueries({ queryKey: queryKeys.encounters.all(campaignId) });
      if (result.encounterId) {
        setMode('combat', result.encounterId);
      }
      handleClose();
    },
  });

  function handleClose() {
    onOpenChange(false);
    // Reset after close animation
    setTimeout(() => {
      setStep('setup');
      setName('');
      setEnemies([]);
    }, 200);
  }

  function handleNext() {
    setStep('enemies');
  }

  const canBegin = step === 'enemies';

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) handleClose(); }}>
      <DialogContent className="max-w-lg max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            {step === 'enemies' && (
              <button
                onClick={() => setStep('setup')}
                className="p-1 rounded hover:bg-zinc-800 text-muted-foreground hover:text-foreground transition-colors"
              >
                <ChevronLeft size={16} />
              </button>
            )}
            {step === 'setup' ? 'Start combat' : 'Add enemies'}
          </DialogTitle>
          <DialogDescription>
            {step === 'setup'
              ? 'Name this combat. Party members are added automatically; next, add enemies.'
              : 'Add enemies from the SRD, your saved roster, NPCs, or create custom combatants.'}
          </DialogDescription>
        </DialogHeader>

        {step === 'setup' && (
          <div className="space-y-4">
            <div>
              <label className="text-xs text-muted-foreground font-medium">Encounter name</label>
              <Input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={defaultName}
                className="mt-1"
              />
            </div>
          </div>
        )}

        {step === 'enemies' && (
          <EnemySetupStep campaignId={campaignId} enemies={enemies} onChange={setEnemies} />
        )}

        {createMutation.isError && (
          <p className="text-xs text-red-400 text-center">
            Failed to create encounter. Try again.
          </p>
        )}

        <DialogFooter className="gap-2 pt-2">
          <Button
            variant="outline"
            size="sm"
            onClick={handleClose}
            disabled={createMutation.isPending}
          >
            Cancel
          </Button>
          {step === 'setup' ? (
            <Button size="sm" onClick={handleNext}>
              Next: Add Enemies
            </Button>
          ) : (
            <Button
              size="sm"
              onClick={() => createMutation.mutate()}
              disabled={createMutation.isPending || !canBegin}
            >
              {createMutation.isPending ? 'Starting…' : 'Begin'}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
