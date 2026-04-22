'use client';

import { useEffect, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { npcs, rules } from '@/lib/api';
import { queryClient, queryKeys } from '@/lib/queryClient';
import { enemyDataToNpcStatProfile, npcStatProfileToEnemyData } from '@/lib/npcStatBlock';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Sparkles, Wand2 } from 'lucide-react';
import { EnemyForm, blankEnemy } from '@/components/combat/dm/EnemySetupStep';
import type { EnemyData } from '@/components/combat/dm/EnemyRosterSearch';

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
  statBlockProfile?: Record<string, unknown> | null;
  showInWorldRoster?: boolean;
  travelsWithParty?: boolean;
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

type StatMode = 'none' | 'srd' | 'custom';

export function NpcEditor({ campaignId, open, initial, onOpenChange, onSaved }: Props) {
  const [name, setName] = useState('');
  const [status, setStatus] = useState('alive');
  const [description, setDescription] = useState('');
  const [notes, setNotes] = useState('');
  const [dmNotes, setDmNotes] = useState('');
  const [statBlockSource, setStatBlockSource] = useState<StatMode>('none');
  const [statBlockRef, setStatBlockRef] = useState('');
  const [srdSearch, setSrdSearch] = useState('');
  const [customEnemy, setCustomEnemy] = useState<EnemyData | null>(null);
  const [customFormOpen, setCustomFormOpen] = useState(false);
  const [showInWorldRoster, setShowInWorldRoster] = useState(false);
  const [travelsWithParty, setTravelsWithParty] = useState(false);
  const [enrichResults, setEnrichResults] = useState<EnrichSuggestion[] | null>(null);

  useEffect(() => {
    if (!open) return;
    setName(initial?.name ?? '');
    setStatus(initial?.status ?? 'alive');
    setDescription(initial?.description ?? '');
    setNotes(initial?.notes ?? '');
    setDmNotes(initial?.dmNotes ?? '');
    setShowInWorldRoster(initial?.showInWorldRoster ?? false);
    setTravelsWithParty(initial?.travelsWithParty ?? false);
    setStatBlockRef(initial?.statBlockRef ?? '');
    setSrdSearch('');

    const src = initial?.statBlockSource;
    const prof = initial?.statBlockProfile;
    if (src === 'srd' && initial?.statBlockRef) {
      setStatBlockSource('srd');
      setCustomEnemy(null);
    } else if (prof && typeof prof === 'object' && Object.keys(prof).length > 0) {
      setStatBlockSource('custom');
      setCustomEnemy(npcStatProfileToEnemyData(initial?.name ?? 'Creature', prof as Record<string, unknown>));
    } else {
      setStatBlockSource('none');
      setCustomEnemy(null);
    }
  }, [open, initial]);

  const { data: srdHits } = useQuery({
    queryKey: queryKeys.rules.monstersSearch(srdSearch),
    queryFn: () => rules.monstersSearch(srdSearch),
    enabled: statBlockSource === 'srd' && srdSearch.trim().length >= 2 && open,
    staleTime: 60_000,
  });

  const { data: npcLive } = useQuery({
    queryKey: queryKeys.npcs.detail(campaignId, initial?.npcId ?? ''),
    queryFn: () => npcs.get(campaignId, initial!.npcId!),
    enabled: open && Boolean(initial?.npcId),
  });

  const saveMutation = useMutation({
    mutationFn: async () => {
      let statBlock: {
        source: 'srd' | 'saved_enemy' | null;
        ref: string | null;
        profile: Record<string, unknown> | null;
      };

      if (statBlockSource === 'none') {
        statBlock = { source: null, ref: null, profile: null };
      } else if (statBlockSource === 'srd') {
        statBlock = {
          source: 'srd',
          ref: statBlockRef.trim() || null,
          profile: null,
        };
      } else {
        const base = customEnemy ?? blankEnemy();
        const merged: EnemyData = { ...base, name: name.trim() || base.name };
        statBlock = {
          source: null,
          ref: null,
          profile: enemyDataToNpcStatProfile(merged),
        };
      }

      const travels = travelsWithParty;
      const showWorld = travels ? true : showInWorldRoster;

      const payload = {
        name: name.trim(),
        status,
        description: description || undefined,
        notes: notes || undefined,
        dmNotes: dmNotes || undefined,
        statBlock,
        showInWorldRoster: showWorld,
        travelsWithParty: travels,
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
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="max-w-xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{initial?.npcId ? 'Edit NPC' : 'New NPC'}</DialogTitle>
            <DialogDescription>
              Build the NPC here or when starting an interaction scene. Hidden NPCs are DM-only until you
              show them in World &amp; Timeline or mark them as traveling with the party.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3">
            <div className="rounded-md border border-border p-3 space-y-2">
              <p className="text-xs font-medium text-muted-foreground">Visibility</p>
              <label className="flex items-center gap-2 text-sm cursor-pointer">
                <input
                  type="checkbox"
                  checked={showInWorldRoster}
                  onChange={(e) => setShowInWorldRoster(e.target.checked)}
                  disabled={travelsWithParty}
                />
                Show in World &amp; Timeline (players see this NPC in the roster)
              </label>
              <label className="flex items-center gap-2 text-sm cursor-pointer">
                <input
                  type="checkbox"
                  checked={travelsWithParty}
                  onChange={(e) => {
                    const v = e.target.checked;
                    setTravelsWithParty(v);
                    if (v) setShowInWorldRoster(true);
                  }}
                />
                Travels with the party (also shown in World &amp; Timeline)
              </label>
            </div>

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

            {npcLive?.dispositions && npcLive.dispositions.length > 0 && (
              <div className="rounded-md border border-violet-500/25 bg-violet-500/5 px-3 py-2 space-y-1.5">
                <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
                  Current attitude (from play)
                </p>
                <ul className="text-xs space-y-1 text-foreground/90">
                  {npcLive.dispositions.map((row) => (
                    <li key={row.characterId ?? 'party'}>
                      <span className="font-medium capitalize">{row.disposition}</span>
                      {row.characterId
                        ? row.characterName
                          ? ` toward ${row.characterName}`
                          : ' toward a PC'
                        : ' toward the party'}
                    </li>
                  ))}
                </ul>
                <p className="text-[10px] text-muted-foreground">
                  Set via Table log / timeline; edit by applying disposition actions in play.
                </p>
              </div>
            )}

            <div className="border-t border-border pt-3 space-y-2">
              <div className="flex items-center justify-between">
                <p className="text-xs uppercase tracking-wide text-muted-foreground">Combat stat block</p>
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
                  const v = e.target.value as StatMode;
                  setStatBlockSource(v);
                  setStatBlockRef('');
                  if (v !== 'custom') setCustomEnemy(null);
                }}
                className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm"
              >
                <option value="none">No stat block</option>
                <option value="srd">SRD monster (slug)</option>
                <option value="custom">Custom stats (combat-ready)</option>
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
              {statBlockSource === 'custom' && (
                <div className="space-y-2">
                  <p className="text-xs text-muted-foreground">
                    Define HP, AC, and initiative so this NPC can be added as a combatant from the Start
                    combat flow.
                  </p>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="w-full"
                    onClick={() => {
                      setCustomEnemy(customEnemy ?? { ...blankEnemy(), name: name.trim() || 'Foe' });
                      setCustomFormOpen(true);
                    }}
                  >
                    <Wand2 size={14} className="mr-1.5" />
                    {customEnemy ? 'Edit custom stat block' : 'Define custom stat block'}
                  </Button>
                </div>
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

      <Dialog open={customFormOpen} onOpenChange={setCustomFormOpen}>
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Custom stat block</DialogTitle>
            <DialogDescription>Used when this NPC is added to an encounter.</DialogDescription>
          </DialogHeader>
          <EnemyForm
            initial={customEnemy ?? { ...blankEnemy(), name: name.trim() || 'Foe' }}
            onConfirm={(data) => {
              setCustomEnemy(data);
              setCustomFormOpen(false);
            }}
            onCancel={() => setCustomFormOpen(false)}
          />
        </DialogContent>
      </Dialog>
    </>
  );
}
