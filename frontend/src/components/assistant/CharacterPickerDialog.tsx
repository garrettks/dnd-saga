'use client';

import { useEffect, useMemo, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { characters as charactersApi, dmAi, type Character, type DmDraftProposalRow } from '@/lib/api';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';

export interface UnresolvedCharacterRef {
  field: 'sourceCharacterName' | 'targetCharacterName';
  name: string;
  candidates?: { id: string; name: string }[];
}

interface Props {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  proposal: DmDraftProposalRow;
  campaignId: string;
  draftId: string;
  unresolvedRef: UnresolvedCharacterRef;
  onResolved: () => void;
}

export function CharacterPickerDialog({
  open,
  onOpenChange,
  proposal,
  campaignId,
  draftId,
  unresolvedRef,
  onResolved,
}: Props) {
  const [allChars, setAllChars] = useState<Character[]>([]);
  const [loading, setLoading] = useState(false);
  const [filterText, setFilterText] = useState('');
  const [saving, setSaving] = useState(false);

  const label = unresolvedRef.field === 'sourceCharacterName' ? 'giver' : 'receiver';

  useEffect(() => {
    if (!open) return;
    setFilterText(unresolvedRef.name);
    // If candidates were pre-computed server-side, skip fetching all chars
    if (unresolvedRef.candidates && unresolvedRef.candidates.length > 0) return;
    setLoading(true);
    charactersApi.list(campaignId)
      .then(setAllChars)
      .catch(console.error)
      .finally(() => setLoading(false));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, proposal.id]);

  const displayList = useMemo((): Array<{ id: string; name: string; sub?: string }> => {
    // Use server-provided candidates when available
    if (unresolvedRef.candidates && unresolvedRef.candidates.length > 0) {
      const q = filterText.toLowerCase();
      return unresolvedRef.candidates
        .filter((c) => !q || c.name.toLowerCase().includes(q))
        .map((c) => ({ id: c.id, name: c.name }));
    }
    const q = filterText.toLowerCase();
    return allChars
      .filter((c) => !q || c.name.toLowerCase().includes(q))
      .map((c) => ({ id: c.characterId, name: c.name, sub: `${c.class} ${c.level}` }));
  }, [allChars, unresolvedRef.candidates, filterText]);

  async function pick(charId: string, charName: string) {
    setSaving(true);
    try {
      const pl = proposal.payload as Record<string, unknown>;
      await dmAi.patchProposal(campaignId, draftId, proposal.id, {
        payload: { ...pl, [unresolvedRef.field]: charName },
      });
      onResolved();
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Who is "{unresolvedRef.name}"?</DialogTitle>
          <DialogDescription>
            Pick the {label} — the character matching "{unresolvedRef.name}" in the narrative.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          <input
            type="text"
            value={filterText}
            onChange={(e) => setFilterText(e.target.value)}
            placeholder="Filter characters…"
            className="w-full rounded-md border border-input bg-background px-3 py-1.5 text-sm"
          />

          {loading ? (
            <div className="flex justify-center py-4">
              <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
            </div>
          ) : displayList.length > 0 ? (
            <ul className="space-y-1 max-h-48 overflow-y-auto">
              {displayList.map((c) => (
                <li
                  key={c.id}
                  className="flex items-center justify-between gap-2 rounded-md px-2 py-1.5 hover:bg-muted/50"
                >
                  <div className="min-w-0">
                    <p className="text-sm font-medium truncate">{c.name}</p>
                    {c.sub && <p className="text-[11px] text-muted-foreground">{c.sub}</p>}
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-7 shrink-0 text-xs"
                    disabled={saving}
                    onClick={() => pick(c.id, c.name)}
                  >
                    Select
                  </Button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted-foreground italic">No characters found.</p>
          )}
        </div>

        <DialogFooter>
          <Button type="button" variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
            Resolve later
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
