'use client';

import { useEffect, useState } from 'react';
import { Loader2, Search } from 'lucide-react';
import { dmAi, rules, type DmDraftProposalRow, type ItemSearchResult } from '@/lib/api';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';

interface Props {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  proposal: DmDraftProposalRow;
  campaignId: string;
  draftId: string;
  onResolved: () => void;
}

export function ItemMatchDialog({ open, onOpenChange, proposal, campaignId, draftId, onResolved }: Props) {
  const pl = proposal.payload as Record<string, unknown>;
  const initialName = typeof pl.name === 'string' ? pl.name.trim() : '';
  const quantity = typeof pl.quantity === 'number' ? pl.quantity : 1;

  const [query, setQuery] = useState(initialName);
  const [results, setResults] = useState<ItemSearchResult[]>([]);
  const [searched, setSearched] = useState(false);
  const [searching, setSearching] = useState(false);
  const [customName, setCustomName] = useState(initialName);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setQuery(initialName);
    setCustomName(initialName);
    setResults([]);
    setSearched(false);
    if (initialName.length >= 2) runSearch(initialName);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, proposal.id]);

  async function runSearch(q: string) {
    if (q.trim().length < 2) return;
    setSearching(true);
    try {
      const { results: hits } = await rules.itemsSearch(q.trim(), 8);
      setResults(hits);
      setSearched(true);
    } finally {
      setSearching(false);
    }
  }

  async function applyHit(hit: ItemSearchResult) {
    setSaving(true);
    try {
      await dmAi.patchProposal(campaignId, draftId, proposal.id, {
        payload: {
          ...pl,
          name: hit.name,
          catalogSlug: hit.slug,
          catalogSource: hit.source,
        },
      });
      onResolved();
    } finally {
      setSaving(false);
    }
  }

  async function applyCustom() {
    const name = customName.trim() || initialName;
    setSaving(true);
    try {
      await dmAi.patchProposal(campaignId, draftId, proposal.id, {
        payload: { ...pl, name, allowUnmatched: true },
      });
      onResolved();
    } finally {
      setSaving(false);
    }
  }

  const title = quantity > 1 ? `${quantity}× ${initialName}` : initialName;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Match item — {title}</DialogTitle>
          <DialogDescription>
            Find an SRD catalog match, or add it as a custom item.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          {/* Search */}
          <div className="flex gap-2">
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') runSearch(query); }}
              placeholder="Search SRD items…"
              className="flex-1 rounded-md border border-input bg-background px-3 py-1.5 text-sm"
            />
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={searching || query.trim().length < 2}
              onClick={() => runSearch(query)}
            >
              {searching ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Search className="h-3.5 w-3.5" />}
            </Button>
          </div>

          {/* Results */}
          {results.length > 0 ? (
            <ul className="space-y-1 max-h-48 overflow-y-auto">
              {results.map((h) => (
                <li key={`${h.source}:${h.slug}`} className="flex items-center justify-between gap-2 rounded-md px-2 py-1.5 hover:bg-muted/50">
                  <div className="min-w-0">
                    <p className="text-sm font-medium truncate">{h.name}</p>
                    <p className="text-[11px] text-muted-foreground">{h.category}{h.rarity ? ` · ${h.rarity}` : ''}</p>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-7 shrink-0 text-xs"
                    disabled={saving}
                    onClick={() => applyHit(h)}
                  >
                    Use this
                  </Button>
                </li>
              ))}
            </ul>
          ) : searched && !searching ? (
            <p className="text-sm text-muted-foreground italic">No SRD matches found.</p>
          ) : null}

          {/* Custom item */}
          <div className="border-t border-border pt-3 space-y-2">
            <p className="text-xs text-muted-foreground">Or add as a custom / homebrew item:</p>
            <input
              type="text"
              value={customName}
              onChange={(e) => setCustomName(e.target.value)}
              placeholder="Item name"
              className="w-full rounded-md border border-input bg-background px-3 py-1.5 text-sm"
            />
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="w-full"
              disabled={saving || !customName.trim()}
              onClick={applyCustom}
            >
              {saving ? <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" /> : null}
              Add as custom item
            </Button>
          </div>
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
