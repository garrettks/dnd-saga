'use client';

import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { SlidersHorizontal, Star, Search } from 'lucide-react';
import { characters, dmAdjust, rules } from '@/lib/api';
import { queryKeys } from '@/lib/queryClient';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';
import type { Character, ItemSearchResult } from '@/lib/api';

interface Props {
  campaignId: string;
  className?: string;
}

type ActionKind =
  | 'damage'
  | 'heal'
  | 'add_condition'
  | 'remove_condition'
  | 'currency'
  | 'item'
  | 'grant_inspiration'
  | 'spend_inspiration';

export function DmAdjustPanel({ campaignId, className }: Props) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [char, setChar] = useState<Character | null>(null);
  const [action, setAction] = useState<ActionKind>('damage');
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [conditionName, setConditionName] = useState('');
  const [itemName, setItemName] = useState('');
  const [itemQty, setItemQty] = useState('1');
  const [itemSearchInput, setItemSearchInput] = useState('');
  const [itemSelected, setItemSelected] = useState(false);
  const [debouncedItemSearch, setDebouncedItemSearch] = useState('');

  useEffect(() => {
    if (itemSelected || itemSearchInput.trim().length < 2) {
      setDebouncedItemSearch('');
      return;
    }
    const handle = setTimeout(() => setDebouncedItemSearch(itemSearchInput.trim()), 250);
    return () => clearTimeout(handle);
  }, [itemSearchInput, itemSelected]);
  const [cp, setCp] = useState('0');
  const [sp, setSp] = useState('0');
  const [ep, setEp] = useState('0');
  const [gp, setGp] = useState('0');
  const [pp, setPp] = useState('0');

  const { data: roster = [] } = useQuery({
    queryKey: queryKeys.characters.list(campaignId),
    queryFn: () => characters.list(campaignId),
  });

  const { data: itemSearchResults = [], isFetching: itemSearchFetching } = useQuery({
    queryKey: ['rules', 'items', 'search', debouncedItemSearch],
    queryFn: () => rules.itemsSearch(debouncedItemSearch, 8),
    enabled: action === 'item' && debouncedItemSearch.length >= 2,
    staleTime: 60_000,
    select: (d) => d.results,
  });

  const { data: conditions = [] } = useQuery({
    queryKey: ['characterConditions', campaignId, char?.characterId],
    queryFn: () => characters.getConditions(campaignId, char!.characterId),
    enabled: !!char && open,
  });

  const adjustMut = useMutation({
    mutationFn: async () => {
      if (!char) throw new Error('No character');
      const id = char.characterId;
      switch (action) {
        case 'damage': {
          const n = Number(amount);
          if (!Number.isFinite(n) || n <= 0) throw new Error('Invalid amount');
          return dmAdjust.apply(campaignId, 'adjust_character_hp', {
            characterId: id,
            delta: -Math.floor(n),
            reason: reason.trim() || undefined,
          });
        }
        case 'heal': {
          const n = Number(amount);
          if (!Number.isFinite(n) || n <= 0) throw new Error('Invalid amount');
          return dmAdjust.apply(campaignId, 'adjust_character_hp', {
            characterId: id,
            delta: Math.floor(n),
            reason: reason.trim() || undefined,
          });
        }
        case 'add_condition': {
          if (!conditionName.trim()) throw new Error('Condition required');
          return dmAdjust.apply(campaignId, 'apply_character_condition', {
            characterId: id,
            condition: conditionName.trim().toLowerCase(),
            source: reason.trim() || undefined,
          });
        }
        case 'remove_condition': {
          if (!conditionName.trim()) throw new Error('Condition required');
          return dmAdjust.apply(campaignId, 'remove_character_condition', {
            characterId: id,
            condition: conditionName.trim().toLowerCase(),
          });
        }
        case 'currency': {
          return dmAdjust.apply(campaignId, 'award_currency', {
            scope: 'character',
            characterId: id,
            cp: Number(cp) || 0,
            sp: Number(sp) || 0,
            ep: Number(ep) || 0,
            gp: Number(gp) || 0,
            pp: Number(pp) || 0,
            reason: reason.trim() || undefined,
          });
        }
        case 'item': {
          if (!itemName.trim()) throw new Error('Item name required');
          return dmAdjust.apply(campaignId, 'award_item', {
            characterId: id,
            name: itemName.trim(),
            quantity: Math.max(1, Number(itemQty) || 1),
            description: reason.trim() || undefined,
          });
        }
        case 'grant_inspiration':
          return dmAdjust.apply(campaignId, 'grant_inspiration', {
            characterId: id,
            reason: reason.trim() || undefined,
          });
        case 'spend_inspiration':
          return dmAdjust.apply(campaignId, 'spend_inspiration', {
            characterId: id,
            reason: reason.trim() || undefined,
          });
        default:
          throw new Error('Unknown action');
      }
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: queryKeys.characters.list(campaignId) });
      qc.invalidateQueries({ queryKey: queryKeys.timeline.list(campaignId) });
      if (char) {
        qc.invalidateQueries({ queryKey: ['characterConditions', campaignId, char.characterId] });
      }
      qc.invalidateQueries({ queryKey: queryKeys.party.passives(campaignId) });
      setOpen(false);
      resetForm();
    },
  });

  function resetForm() {
    setAmount('');
    setReason('');
    setConditionName('');
    setItemName('');
    setItemQty('1');
    setItemSearchInput('');
    setItemSelected(false);
    setCp('0');
    setSp('0');
    setEp('0');
    setGp('0');
    setPp('0');
  }

  function openFor(c: Character, a: ActionKind = 'damage') {
    setChar(c);
    setAction(a);
    resetForm();
    setOpen(true);
  }

  return (
    <div className={cn('rounded-lg border border-border bg-card', className)}>
      <div className="flex items-center gap-2 px-4 py-3 border-b border-border/60">
        <SlidersHorizontal className="h-4 w-4 text-orange-500" />
        <span className="text-sm font-semibold">Adjust party (HP, conditions, loot)</span>
      </div>
      <div className="px-4 py-4 space-y-2">
        <p className="text-xs text-muted-foreground">
          Quick world tweaks — each action logs to the timeline.
        </p>
        <ul className="space-y-2">
          {roster.map((c) => (
            <li
              key={c.characterId}
              className="flex flex-wrap items-center gap-2 rounded-md border border-border/60 px-3 py-2"
            >
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-medium truncate">{c.name}</span>
                  <button
                    type="button"
                    className="text-amber-500"
                    title="Grant or spend inspiration"
                    onClick={() => openFor(c, 'grant_inspiration')}
                  >
                    <Star className="h-4 w-4" />
                  </button>
                </div>
                <div className="mt-1 h-1.5 w-full rounded-full bg-muted overflow-hidden">
                  <div
                    className="h-full bg-emerald-600/90"
                    style={{
                      width: `${Math.min(
                        100,
                        c.hpMax ? Math.round(((c.hpCurrent ?? 0) / c.hpMax) * 100) : 0
                      )}%`,
                    }}
                  />
                </div>
                <p className="text-[11px] text-muted-foreground mt-0.5">
                  HP {c.hpCurrent ?? '—'} / {c.hpMax ?? '—'}
                </p>
              </div>
              <div className="flex flex-wrap gap-1">
                <Button type="button" size="sm" variant="outline" className="h-7 text-xs" onClick={() => openFor(c, 'damage')}>
                  Dmg
                </Button>
                <Button type="button" size="sm" variant="outline" className="h-7 text-xs" onClick={() => openFor(c, 'heal')}>
                  Heal
                </Button>
                <Button type="button" size="sm" variant="outline" className="h-7 text-xs" onClick={() => openFor(c, 'add_condition')}>
                  +Cond
                </Button>
                <Button type="button" size="sm" variant="outline" className="h-7 text-xs" onClick={() => openFor(c, 'remove_condition')}>
                  −Cond
                </Button>
                <Button type="button" size="sm" variant="outline" className="h-7 text-xs" onClick={() => openFor(c, 'currency')}>
                  $
                </Button>
                <Button type="button" size="sm" variant="outline" className="h-7 text-xs" onClick={() => openFor(c, 'item')}>
                  Item
                </Button>
              </div>
            </li>
          ))}
        </ul>
      </div>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-base">
              {char?.name} —{' '}
              {action === 'damage'
                ? 'Damage'
                : action === 'heal'
                  ? 'Heal'
                  : action === 'add_condition'
                    ? 'Add condition'
                    : action === 'remove_condition'
                      ? 'Remove condition'
                      : action === 'currency'
                        ? 'Award currency'
                        : action === 'item'
                          ? 'Award item'
                          : action === 'grant_inspiration'
                            ? 'Grant inspiration'
                            : 'Spend inspiration'}
            </DialogTitle>
          </DialogHeader>

          {(action === 'damage' || action === 'heal') && (
            <div className="space-y-2">
              <Input
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                inputMode="numeric"
                placeholder="Amount"
              />
              <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason (optional)" />
            </div>
          )}

          {(action === 'add_condition' || action === 'remove_condition') && (
            <div className="space-y-2">
              {action === 'remove_condition' && conditions.length > 0 ? (
                <div className="flex flex-wrap gap-1">
                  {conditions.map((co) => (
                    <Badge
                      key={co.id}
                      variant="outline"
                      className="cursor-pointer text-[10px]"
                      onClick={() => setConditionName(co.condition)}
                    >
                      {co.condition}
                    </Badge>
                  ))}
                </div>
              ) : null}
              <Input
                value={conditionName}
                onChange={(e) => setConditionName(e.target.value)}
                placeholder="Condition (e.g. poisoned)"
              />
              {action === 'add_condition' ? (
                <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Source (optional)" />
              ) : null}
            </div>
          )}

          {action === 'currency' && (
            <div className="space-y-2">
              <div className="grid grid-cols-5 gap-2">
                <div>
                  <label className="text-[10px] uppercase text-muted-foreground">cp</label>
                  <Input value={cp} onChange={(e) => setCp(e.target.value)} className="h-8 text-xs" inputMode="numeric" />
                </div>
                <div>
                  <label className="text-[10px] uppercase text-muted-foreground">sp</label>
                  <Input value={sp} onChange={(e) => setSp(e.target.value)} className="h-8 text-xs" inputMode="numeric" />
                </div>
                <div>
                  <label className="text-[10px] uppercase text-muted-foreground">ep</label>
                  <Input value={ep} onChange={(e) => setEp(e.target.value)} className="h-8 text-xs" inputMode="numeric" />
                </div>
                <div>
                  <label className="text-[10px] uppercase text-muted-foreground">gp</label>
                  <Input value={gp} onChange={(e) => setGp(e.target.value)} className="h-8 text-xs" inputMode="numeric" />
                </div>
                <div>
                  <label className="text-[10px] uppercase text-muted-foreground">pp</label>
                  <Input value={pp} onChange={(e) => setPp(e.target.value)} className="h-8 text-xs" inputMode="numeric" />
                </div>
              </div>
              <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason (optional)" />
            </div>
          )}

          {action === 'item' && (
            <div className="space-y-2">
              <div className="space-y-1">
                <div className="relative">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground pointer-events-none" />
                  <Input
                    value={itemSearchInput}
                    onChange={(e) => {
                      setItemSearchInput(e.target.value);
                      setItemName(e.target.value);
                      setItemSelected(false);
                    }}
                    placeholder="Search SRD items or type a custom name…"
                    className="pl-9"
                    autoFocus
                  />
                </div>
                {itemSearchFetching && debouncedItemSearch.length >= 2 && (
                  <div className="space-y-1 pt-1">
                    {[0, 1, 2].map((n) => <Skeleton key={n} className="h-9 w-full" />)}
                  </div>
                )}
                {!itemSearchFetching && itemSearchResults.length > 0 && !itemSelected && (
                  <div className="rounded-md border border-border overflow-hidden divide-y divide-border/60 max-h-48 overflow-y-auto">
                    {itemSearchResults.map((r: ItemSearchResult) => (
                      <button
                        key={`${r.source}:${r.slug}`}
                        type="button"
                        className="w-full text-left px-3 py-2 text-sm hover:bg-accent/60 transition-colors"
                        onClick={() => {
                          setItemName(r.name);
                          setItemSearchInput(r.name);
                          setItemSelected(true);
                          if (!reason && r.description) setReason(r.description.slice(0, 120));
                        }}
                      >
                        <span className="font-medium">{r.name}</span>
                        {r.category && (
                          <span className="ml-2 text-[11px] text-muted-foreground">{r.category}</span>
                        )}
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <Input value={itemQty} onChange={(e) => setItemQty(e.target.value)} inputMode="numeric" placeholder="Qty" />
              <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Description (optional)" />
            </div>
          )}

          {(action === 'grant_inspiration' || action === 'spend_inspiration') && (
            <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason (optional)" />
          )}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="button" disabled={adjustMut.isPending} onClick={() => adjustMut.mutate()}>
              Apply
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
