'use client';

import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { enemies, npcs, rules } from '@/lib/api';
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
import { Sparkles } from 'lucide-react';

export interface NpcEditorInitial {
  npcId?: string;
  name?: string;
  status?: string;
  description?: string;
  notes?: string;
  dmNotes?: string;
  factionId?: string | null;
  locationId?: string | null;
  statBlockSource?: 'srd' | 'saved_enemy' | null;
  statBlockRef?: string | null;
}

interface Props {
  campaignId: string;
  open: boolean;
  initial?: NpcEditorInitial;
  onOpenChange: (open: boolean) => void;
  onSaved?: (npcId: string) => void;
}

interface EnrichSuggestion {
  title: string;
  text: string;
  source: string;
}

export function NpcEditor({ campaignId, open, initial, onOpenChange, onSaved }: Props) {
  const [name, setName] = useState(initial?.name ?? '');
  const [status, setStatus] = useState(initial?.status ?? 'alive');
  const [description, setDescription] = useState(initial?.description ?? '');
  const [notes, setNotes] = useState(initial?.notes ?? '');
  const [dmNotes, setDmNotes] = useState(initial?.dmNotes ?? '');
  const [statBlockSource, setStatBlockSource] = useState<
    'none' | 'srd' | 'saved_enemy'
  >(initial?.statBlockSource ?? 'none');
  const [statBlockRef, setStatBlockRef] = useState(initial?.statBlockRef ?? '');
  const [srdSearch, setSrdSearch] = useState('');
  const [enrichResults, setEnrichResults] = useState<EnrichSuggestion[] | null>(null);

  const { data: savedEnemies } = useQuery({
    queryKey: queryKeys.enemies.list(campaignId),
    queryFn: () => enemies.list(campaignId),
    enabled: statBlockSource === 'saved_enemy' && open,
  });

  const { data: srdHits } = useQuery({
    queryKey: queryKeys.rules.monstersSearch(srdSearch),
    queryFn: () => rules.monstersSearch(srdSearch),
    enabled: statBlockSource === 'srd' && srdSearch.trim().length >= 2 && open,
    staleTime: 60_000,
  });

  const saveMutation = useMutation({
    mutationFn: async () => {
      const payload = {
        name: name.trim(),
        status,
        description: description || undefined,
        notes: notes || undefined,
        dmNotes: dmNotes || undefined,
        statBlock: {
          source: statBlockSource === 'none' ? null : statBlockSource,
          ref: statBlockSource === 'none' ? null : statBlockRef.trim() || null,
          profile: null,
        },
      };

      if (initial?.npcId) {
        const npc = await npcs.update(campaignId, initial.npcId, payload);
        return npc.npcId;
      }
      const created = await npcs.create(campaignId, payload);
      return created.npcId;
    },
    onSuccess: (id) => {
      queryClient.invalidateQueries({ queryKey: queryKeys.npcs.list(campaignId) });
      if (initial?.npcId) {
        queryClient.invalidateQueries({
          queryKey: queryKeys.npcs.detail(campaignId, initial.npcId),
        });
      }
      onOpenChange(false);
      onSaved?.(id);
    },
  });

  const enrichMutation = useMutation({
    mutationFn: async () => {
      const res = await rules.enrich({
        text: [description, notes].filter(Boolean).join('\n'),
        entityTypes: ['rules', 'rule-section', 'monster', 'condition'],
        k: 5,
      });
      return res.matches;
    },
    onSuccess: (matches) => setEnrichResults(matches),
  });

  const srdOptions = Array.isArray((srdHits as { results?: unknown })?.results)
    ? ((srdHits as { results: Array<{ name?: string; slug?: string }> }).results ?? [])
    : [];

  const canSave = name.trim().length > 0;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{initial?.npcId ? 'Edit NPC' : 'New NPC'}</DialogTitle>
          <DialogDescription>
            Authors core narrative fields and optionally attaches a stat block so the NPC can
            drop into combat.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          <div>
            <label className="text-xs uppercase tracking-wide text-muted-foreground">Name</label>
            <Input value={name} onChange={(e) => setName(e.target.value)} className="mt-1" />
          </div>
          <div>
            <label className="text-xs uppercase tracking-wide text-muted-foreground">Status</label>
            <select
              value={status}
              onChange={(e) => setStatus(e.target.value)}
              className="mt-1 flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm"
            >
              <option value="alive">Alive</option>
              <option value="unknown">Unknown</option>
              <option value="deceased">Deceased</option>
              <option value="ally">Ally</option>
              <option value="enemy">Enemy</option>
            </select>
          </div>
          <div>
            <label className="text-xs uppercase tracking-wide text-muted-foreground">Description</label>
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={3}
              className="mt-1 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
              placeholder="Appearance, role, hooks…"
            />
          </div>
          <div>
            <label className="text-xs uppercase tracking-wide text-muted-foreground">Notes (shared)</label>
            <textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              rows={2}
              className="mt-1 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="text-xs uppercase tracking-wide text-muted-foreground">DM Notes</label>
            <textarea
              value={dmNotes}
              onChange={(e) => setDmNotes(e.target.value)}
              rows={2}
              className="mt-1 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
            />
          </div>

          <div className="border-t border-border pt-3 space-y-2">
            <div className="flex items-center justify-between">
              <p className="text-xs uppercase tracking-wide text-muted-foreground">
                Combat stat block
              </p>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => enrichMutation.mutate()}
                disabled={enrichMutation.isPending || (!description && !notes)}
                title="Find matching rules, conditions, and monsters in the SRD"
              >
                <Sparkles size={14} className="mr-1.5" />
                {enrichMutation.isPending ? 'Searching…' : 'Enrich'}
              </Button>
            </div>
            <select
              value={statBlockSource}
              onChange={(e) => {
                setStatBlockSource(e.target.value as typeof statBlockSource);
                setStatBlockRef('');
              }}
              className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm"
            >
              <option value="none">No stat block</option>
              <option value="srd">Use SRD monster</option>
              <option value="saved_enemy">Use saved enemy</option>
            </select>
            {statBlockSource === 'srd' && (
              <div className="space-y-1.5">
                <Input
                  value={srdSearch}
                  onChange={(e) => setSrdSearch(e.target.value)}
                  placeholder="Search SRD monsters (goblin, dragon, …)"
                  className="h-8 text-sm"
                />
                {srdOptions.length > 0 && (
                  <div className="flex flex-wrap gap-1">
                    {srdOptions.slice(0, 8).map((r, i) => (
                      <button
                        key={`${r.slug ?? i}`}
                        type="button"
                        onClick={() => {
                          if (r.slug) setStatBlockRef(r.slug);
                          if (r.name) setSrdSearch(r.name);
                        }}
                        className="rounded-full border border-border px-2 py-0.5 text-xs hover:bg-secondary"
                      >
                        {r.name ?? r.slug}
                      </button>
                    ))}
                  </div>
                )}
                <Input
                  value={statBlockRef}
                  onChange={(e) => setStatBlockRef(e.target.value)}
                  placeholder="Monster slug (e.g. goblin)"
                  className="h-8 text-sm"
                />
              </div>
            )}
            {statBlockSource === 'saved_enemy' && (
              <select
                value={statBlockRef}
                onChange={(e) => setStatBlockRef(e.target.value)}
                className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm"
              >
                <option value="">Select a saved enemy…</option>
                {(savedEnemies ?? []).map((e) => (
                  <option key={e.enemyId} value={e.enemyId}>
                    {e.name} — HP {e.hpMax} / AC {e.ac}
                  </option>
                ))}
              </select>
            )}
          </div>

          {enrichResults && enrichResults.length > 0 && (
            <div className="rounded-md border border-border bg-card/50 p-3 space-y-1.5">
              <p className="text-xs font-semibold">Enrichment suggestions</p>
              {enrichResults.map((m, i) => (
                <div key={i} className="text-xs">
                  <span className="font-medium text-foreground">{m.title}</span>
                  <span className="text-muted-foreground"> — {m.source}</span>
                  <p className="text-muted-foreground line-clamp-2">{m.text}</p>
                </div>
              ))}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button
              size="sm"
              onClick={() => saveMutation.mutate()}
              disabled={!canSave || saveMutation.isPending}
            >
              {saveMutation.isPending ? 'Saving…' : initial?.npcId ? 'Save' : 'Create NPC'}
            </Button>
          </div>
          {saveMutation.isError && (
            <p className="text-xs text-destructive">Failed to save NPC.</p>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
