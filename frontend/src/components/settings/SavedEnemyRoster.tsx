'use client';

import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { enemies } from '@/lib/api';
import type { SavedEnemy } from '@/lib/api';
import { queryClient, queryKeys } from '@/lib/queryClient';
import { Card } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog';
import { Pencil, Plus, Search, Sword, Trash2 } from 'lucide-react';
import {
  EnemyForm,
  blankEnemy,
} from '@/components/combat/dm/EnemySetupStep';
import { EnemyRosterSearch, type EnemyData } from '@/components/combat/dm/EnemyRosterSearch';

interface Props {
  campaignId: string;
}

function savedToData(e: SavedEnemy): EnemyData {
  return {
    name: e.name,
    hpMax: e.hpMax,
    ac: e.ac,
    initiativeModifier: e.initiativeModifier,
    speed: e.speed ?? '',
    creatureType: e.creatureType ?? '',
    cr: e.cr ?? '',
    damageResistances: e.damageResistances ?? [],
    damageImmunities: e.damageImmunities ?? [],
    damageVulnerabilities: e.damageVulnerabilities ?? [],
    legendaryResistance: e.legendaryResistance ?? 0,
    profile: e.profile ?? {},
    perceptionDc: e.perceptionDc ?? null,
  };
}

function dataToPayload(e: EnemyData) {
  return {
    name: e.name,
    hpMax: e.hpMax,
    ac: e.ac,
    initiativeModifier: e.initiativeModifier,
    speed: e.speed || null,
    creatureType: e.creatureType || null,
    cr: e.cr || null,
    damageResistances: e.damageResistances,
    damageImmunities: e.damageImmunities,
    damageVulnerabilities: e.damageVulnerabilities,
    legendaryResistance: e.legendaryResistance ?? 0,
    profile: e.profile ?? {},
    perceptionDc: e.perceptionDc ?? null,
  };
}

export function SavedEnemyRoster({ campaignId }: Props) {
  const [editing, setEditing] = useState<SavedEnemy | null>(null);
  const [creating, setCreating] = useState(false);
  const [seed, setSeed] = useState<EnemyData | null>(null);
  const [srdOpen, setSrdOpen] = useState(false);

  const { data, isLoading, isError } = useQuery<SavedEnemy[]>({
    queryKey: queryKeys.enemies.list(campaignId),
    queryFn: () => enemies.list(campaignId),
  });

  const createMutation = useMutation({
    mutationFn: (payload: ReturnType<typeof dataToPayload>) =>
      enemies.create(campaignId, payload),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.enemies.list(campaignId) });
      setCreating(false);
      setSeed(null);
    },
  });

  const updateMutation = useMutation({
    mutationFn: (args: { enemyId: string; payload: ReturnType<typeof dataToPayload> }) =>
      enemies.update(campaignId, args.enemyId, args.payload),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.enemies.list(campaignId) });
      setEditing(null);
    },
  });

  const removeMutation = useMutation({
    mutationFn: (enemyId: string) => enemies.remove(campaignId, enemyId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.enemies.list(campaignId) });
    },
  });

  const formDialogOpen = creating || !!editing;

  function closeForm() {
    setCreating(false);
    setEditing(null);
    setSeed(null);
  }

  return (
    <Card className="p-4 space-y-3">
      <div className="flex items-center gap-2">
        <Sword size={16} className="text-muted-foreground" />
        <span className="text-sm font-medium text-foreground">Saved Enemy Roster</span>
        <Badge className="text-[10px] py-0 px-1.5 bg-muted text-muted-foreground border-0 ml-auto">
          {data?.length ?? 0}
        </Badge>
      </div>

      <div className="flex items-center gap-2">
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            setSeed(null);
            setCreating(true);
          }}
          className="flex-1"
        >
          <Plus size={14} className="mr-1.5" />
          New enemy
        </Button>
        <Button
          size="sm"
          variant="outline"
          onClick={() => setSrdOpen(true)}
          className="flex-1"
        >
          <Search size={14} className="mr-1.5" />
          Import from SRD
        </Button>
      </div>

      {isLoading && <p className="text-xs text-muted-foreground">Loading roster…</p>}
      {isError && <p className="text-xs text-destructive">Failed to load saved enemies.</p>}

      {!isLoading && !isError && (
        <div className="space-y-2">
          {data?.map((enemy) => (
            <div
              key={enemy.enemyId}
              className="flex items-center gap-2 rounded-md border border-border px-3 py-2"
            >
              <div className="flex-1 min-w-0">
                <p className="truncate text-sm font-medium text-foreground">{enemy.name}</p>
                <p className="text-xs text-muted-foreground">
                  HP {enemy.hpMax} • AC {enemy.ac} • Init {enemy.initiativeModifier >= 0 ? '+' : ''}
                  {enemy.initiativeModifier}
                  {enemy.cr ? ` • CR ${enemy.cr}` : ''}
                </p>
              </div>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setEditing(enemy)}
                disabled={updateMutation.isPending}
                aria-label="Edit"
              >
                <Pencil size={14} />
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="text-red-400 hover:text-red-300 hover:bg-red-950"
                onClick={() => removeMutation.mutate(enemy.enemyId)}
                disabled={removeMutation.isPending}
                aria-label="Delete"
              >
                <Trash2 size={14} />
              </Button>
            </div>
          ))}
          {!data?.length && (
            <p className="text-xs text-muted-foreground">No saved enemies yet.</p>
          )}
        </div>
      )}

      {/* Create / edit dialog */}
      <Dialog open={formDialogOpen} onOpenChange={(open) => { if (!open) closeForm(); }}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{editing ? 'Edit enemy' : 'New enemy'}</DialogTitle>
            <DialogDescription>
              {editing
                ? 'Changes apply the next time you add this enemy to an encounter.'
                : 'Add a reusable enemy template to your campaign roster.'}
            </DialogDescription>
          </DialogHeader>
          <EnemyForm
            initial={editing ? savedToData(editing) : seed ?? blankEnemy()}
            onConfirm={(data) => {
              const payload = dataToPayload(data);
              if (editing) {
                updateMutation.mutate({ enemyId: editing.enemyId, payload });
              } else {
                createMutation.mutate(payload);
              }
            }}
            onCancel={closeForm}
          />
        </DialogContent>
      </Dialog>

      {/* SRD import dialog */}
      <Dialog open={srdOpen} onOpenChange={setSrdOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Import from SRD</DialogTitle>
            <DialogDescription>
              Search the D&amp;D 5e SRD for a monster to seed a new roster entry. You can edit the
              stat block before saving.
            </DialogDescription>
          </DialogHeader>
          <EnemyRosterSearch
            onAdd={(enemy) => {
              setSrdOpen(false);
              setSeed(enemy);
              setCreating(true);
            }}
          />
        </DialogContent>
      </Dialog>
    </Card>
  );
}
