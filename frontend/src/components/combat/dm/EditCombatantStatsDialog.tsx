'use client';

import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { encounters } from '@/lib/api';
import { queryClient, queryKeys } from '@/lib/queryClient';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { EncounterCombatant } from '@/components/combat/CombatantCard';

interface Props {
  campaignId: string;
  encounterId: string;
  combatant: EncounterCombatant;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

function csv(list: string[] | null | undefined): string {
  return Array.isArray(list) ? list.join(', ') : '';
}

function parseCsv(value: string): string[] {
  return value
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

export function EditCombatantStatsDialog({
  campaignId,
  encounterId,
  combatant,
  open,
  onOpenChange,
}: Props) {
  const [ac, setAc] = useState(String(combatant.ac ?? ''));
  const [hpMax, setHpMax] = useState(String(combatant.hpMax ?? ''));
  const [initMod, setInitMod] = useState(
    String(
      (combatant as unknown as { initiativeModifier?: number }).initiativeModifier ?? 0
    )
  );
  const [perceptionDc, setPerceptionDc] = useState(String(combatant.perceptionDc ?? ''));
  const [resistances, setResistances] = useState(csv(combatant.damageResistances));
  const [immunities, setImmunities] = useState(csv(combatant.damageImmunities));
  const [vulnerabilities, setVulnerabilities] = useState(csv(combatant.damageVulnerabilities));

  const mutation = useMutation({
    mutationFn: () =>
      encounters.updateCombatantStats(campaignId, encounterId, combatant.combatantId, {
        ac: ac === '' ? undefined : Number(ac),
        hpMax: hpMax === '' ? undefined : Number(hpMax),
        initiativeModifier: initMod === '' ? undefined : Number(initMod),
        perceptionDc: perceptionDc === '' ? undefined : Number(perceptionDc),
        damageResistances: parseCsv(resistances),
        damageImmunities: parseCsv(immunities),
        damageVulnerabilities: parseCsv(vulnerabilities),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: queryKeys.encounters.detail(campaignId, encounterId),
      });
      onOpenChange(false);
    },
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md max-h-[85dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Edit {combatant.name}</DialogTitle>
          <DialogDescription>
            Adjust AC, HP max, perception DC, and damage modifiers mid-encounter.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="text-xs uppercase tracking-wide text-muted-foreground">AC</label>
              <Input
                type="number"
                value={ac}
                onChange={(e) => setAc(e.target.value)}
                className="mt-1"
              />
            </div>
            <div>
              <label className="text-xs uppercase tracking-wide text-muted-foreground">HP Max</label>
              <Input
                type="number"
                value={hpMax}
                onChange={(e) => setHpMax(e.target.value)}
                className="mt-1"
              />
            </div>
            <div>
              <label className="text-xs uppercase tracking-wide text-muted-foreground">
                Init Modifier
              </label>
              <Input
                type="number"
                value={initMod}
                onChange={(e) => setInitMod(e.target.value)}
                className="mt-1"
              />
            </div>
            <div>
              <label className="text-xs uppercase tracking-wide text-muted-foreground">
                Perception DC
              </label>
              <Input
                type="number"
                value={perceptionDc}
                onChange={(e) => setPerceptionDc(e.target.value)}
                className="mt-1"
              />
            </div>
          </div>

          <div>
            <label className="text-xs uppercase tracking-wide text-muted-foreground">
              Damage Resistances (comma-separated)
            </label>
            <Input
              value={resistances}
              onChange={(e) => setResistances(e.target.value)}
              placeholder="cold, fire"
              className="mt-1"
            />
          </div>
          <div>
            <label className="text-xs uppercase tracking-wide text-muted-foreground">
              Damage Immunities
            </label>
            <Input
              value={immunities}
              onChange={(e) => setImmunities(e.target.value)}
              placeholder="poison"
              className="mt-1"
            />
          </div>
          <div>
            <label className="text-xs uppercase tracking-wide text-muted-foreground">
              Damage Vulnerabilities
            </label>
            <Input
              value={vulnerabilities}
              onChange={(e) => setVulnerabilities(e.target.value)}
              placeholder="radiant"
              className="mt-1"
            />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button size="sm" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button size="sm" onClick={() => mutation.mutate()} disabled={mutation.isPending}>
              {mutation.isPending ? 'Saving…' : 'Save'}
            </Button>
          </div>
          {mutation.isError && (
            <p className="text-xs text-destructive">Failed to update stats.</p>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
