'use client';

import { useEffect, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { locations, rules } from '@/lib/api';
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

export interface LocationEditorInitial {
  locationId?: string;
  name?: string;
  description?: string;
  notes?: string;
  dmNotes?: string;
  parentLocationId?: string | null;
  showInWorldRoster?: boolean;
}

interface Props {
  campaignId: string;
  open: boolean;
  initial?: LocationEditorInitial;
  onOpenChange: (open: boolean) => void;
  onSaved?: (locationId: string) => void;
}

interface EnrichSuggestion {
  title: string;
  text: string;
  source: string;
}

export function LocationEditor({ campaignId, open, initial, onOpenChange, onSaved }: Props) {
  const [name, setName] = useState(initial?.name ?? '');
  const [description, setDescription] = useState(initial?.description ?? '');
  const [notes, setNotes] = useState(initial?.notes ?? '');
  const [dmNotes, setDmNotes] = useState(initial?.dmNotes ?? '');
  const [parentLocationId, setParentLocationId] = useState(initial?.parentLocationId ?? '');
  const [showInWorldRoster, setShowInWorldRoster] = useState(initial?.showInWorldRoster ?? false);
  const [enrichResults, setEnrichResults] = useState<EnrichSuggestion[] | null>(null);

  useEffect(() => {
    if (!open) return;
    setName(initial?.name ?? '');
    setDescription(initial?.description ?? '');
    setNotes(initial?.notes ?? '');
    setDmNotes(initial?.dmNotes ?? '');
    setParentLocationId(initial?.parentLocationId ?? '');
    setShowInWorldRoster(initial?.showInWorldRoster ?? false);
  }, [open, initial?.locationId, initial?.name, initial?.showInWorldRoster]);

  const { data: locationList } = useQuery({
    queryKey: queryKeys.locations.list(campaignId),
    queryFn: () => locations.list(campaignId),
    enabled: open,
  });

  const saveMutation = useMutation({
    mutationFn: async () => {
      const payload = {
        name: name.trim(),
        description: description || undefined,
        notes: notes || undefined,
        dmNotes: dmNotes || undefined,
        parentLocationId: parentLocationId || null,
        showInWorldRoster,
      };

      if (initial?.locationId) {
        const loc = await locations.update(campaignId, initial.locationId, payload);
        return loc.locationId;
      }
      const created = await locations.create(campaignId, payload);
      return created.locationId;
    },
    onSuccess: (id) => {
      queryClient.invalidateQueries({ queryKey: queryKeys.locations.list(campaignId) });
      onOpenChange(false);
      onSaved?.(id);
    },
  });

  const enrichMutation = useMutation({
    mutationFn: async () => {
      const res = await rules.enrich({
        text: [description, notes].filter(Boolean).join('\n'),
        entityTypes: ['rules', 'rule-section', 'monster', 'condition', 'magic-item'],
        k: 5,
      });
      return res.matches;
    },
    onSuccess: (matches) => setEnrichResults(matches),
  });

  const canSave = name.trim().length > 0;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl max-h-[85dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{initial?.locationId ? 'Edit Location' : 'New Location'}</DialogTitle>
          <DialogDescription>
            Authors location details. Hidden locations are DM-only until you show them in World &amp;
            Timeline.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          <label className="flex items-center gap-2 text-sm cursor-pointer rounded-md border border-border p-3">
            <input
              type="checkbox"
              checked={showInWorldRoster}
              onChange={(e) => setShowInWorldRoster(e.target.checked)}
            />
            <span>Show in World &amp; Timeline (players see this place in the list)</span>
          </label>

          <div>
            <label className="text-xs uppercase tracking-wide text-muted-foreground">Name</label>
            <Input value={name} onChange={(e) => setName(e.target.value)} className="mt-1" />
          </div>
          <div>
            <label className="text-xs uppercase tracking-wide text-muted-foreground">
              Parent Location
            </label>
            <select
              value={parentLocationId ?? ''}
              onChange={(e) => setParentLocationId(e.target.value)}
              className="mt-1 flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm"
            >
              <option value="">None (top-level)</option>
              {(locationList ?? [])
                .filter((l) => l.locationId !== initial?.locationId)
                .map((loc) => (
                  <option key={loc.locationId} value={loc.locationId}>
                    {loc.name}
                  </option>
                ))}
            </select>
          </div>
          <div>
            <div className="flex items-center justify-between">
              <label className="text-xs uppercase tracking-wide text-muted-foreground">
                Description
              </label>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => enrichMutation.mutate()}
                disabled={enrichMutation.isPending || (!description && !notes)}
                title="Find matching rules, creatures, and items in the SRD"
              >
                <Sparkles size={14} className="mr-1.5" />
                {enrichMutation.isPending ? 'Searching…' : 'Enrich'}
              </Button>
            </div>
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={3}
              className="mt-1 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
              placeholder="Terrain, atmosphere, notable features…"
            />
          </div>
          <div>
            <label className="text-xs uppercase tracking-wide text-muted-foreground">
              Notes (shared)
            </label>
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
              placeholder="Secrets, traps, hidden hooks…"
            />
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
              {saveMutation.isPending
                ? 'Saving…'
                : initial?.locationId
                  ? 'Save'
                  : 'Create Location'}
            </Button>
          </div>
          {saveMutation.isError && (
            <p className="text-xs text-destructive">Failed to save location.</p>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
