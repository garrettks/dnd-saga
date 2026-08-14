'use client';

import { useEffect, useMemo, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Plus, Pencil, RefreshCw, Search, Sparkles, ChevronLeft, MoreVertical } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from '@/components/ui/sheet';
import { characters, rules } from '@/lib/api';
import type { InventoryItem, ItemSearchResult } from '@/lib/api';
import { queryClient, queryKeys } from '@/lib/queryClient';
import { toast } from '@/hooks/use-toast';
import { ItemDetailDrawer } from './ItemDetailDrawer';

// Single source of truth for the item form's editable shape. We keep it as a
// loose Partial so the same component handles SRD-prefilled, custom, and edit
// flows without three separate state machines.
type ItemDraft = Omit<InventoryItem, 'itemId'>;

const ITEM_TYPE_OPTIONS = ['weapon', 'armor', 'gear', 'tool', 'magic', 'consumable', 'other'] as const;
const USAGE_OPTIONS = ['action', 'bonus', 'reaction', 'free', 'passive', 'ritual', 'consumable'] as const;

function inferItemType(category: string | undefined, hint: { weapon?: unknown; armor?: unknown; consumable?: boolean; source?: string }): ItemDraft['itemType'] {
  if (hint.weapon) return 'weapon';
  if (hint.armor) return 'armor';
  if (hint.consumable) return 'consumable';
  const c = (category ?? '').toLowerCase();
  if (c.includes('weapon')) return 'weapon';
  if (c.includes('armor') || c.includes('shield')) return 'armor';
  if (c.includes('tool')) return 'tool';
  if (c.includes('potion') || c.includes('scroll')) return 'consumable';
  if (hint.source === 'srd-magic-item') return 'magic';
  return 'gear';
}

function searchResultToDraft(result: ItemSearchResult, quantity: number): ItemDraft {
  return {
    name: result.name,
    quantity,
    weight: result.weight,
    slug: result.slug,
    source: result.source,
    category: result.category,
    rarity: result.rarity,
    cost: result.cost,
    description: result.description,
    attunement: result.attunement ?? false,
    equipable: result.equipable,
    consumable: result.consumable,
    itemType: inferItemType(result.category, result),
    weapon: result.weapon,
    armor: result.armor,
  };
}

// ---- Item form sheet --------------------------------------------------------

interface ItemFormSheetProps {
  open: boolean;
  onClose: () => void;
  campaignId: string;
  characterId: string;
  editItem?: InventoryItem;
}

type FormPhase = 'search' | 'editing';

function emptyDraft(): ItemDraft {
  return { name: '', quantity: 1 };
}

function draftFromExisting(item: InventoryItem): ItemDraft {
  // Strip itemId — server assigns/keeps it. Everything else passes through.
  const { itemId: _itemId, ...rest } = item;
  void _itemId;
  return { ...rest };
}

function ItemFormSheet({ open, onClose, campaignId, characterId, editItem }: ItemFormSheetProps) {
  const queryClient = useQueryClient();
  const isEdit = Boolean(editItem);
  const [phase, setPhase] = useState<FormPhase>(isEdit ? 'editing' : 'search');
  const [draft, setDraft] = useState<ItemDraft>(() => (editItem ? draftFromExisting(editItem) : emptyDraft()));
  const [searchInput, setSearchInput] = useState('');

  // Reset every time the sheet reopens — important so an edit-then-add chain
  // doesn't leak state between items.
  useEffect(() => {
    if (open) {
      setPhase(isEdit ? 'editing' : 'search');
      setDraft(editItem ? draftFromExisting(editItem) : emptyDraft());
      setSearchInput('');
    }
  }, [open, isEdit, editItem]);

  // Debounce search to avoid hammering the API on every keystroke.
  const [debouncedQuery, setDebouncedQuery] = useState('');
  useEffect(() => {
    const trimmed = searchInput.trim();
    if (trimmed.length < 2) {
      setDebouncedQuery('');
      return;
    }
    const handle = setTimeout(() => setDebouncedQuery(trimmed), 250);
    return () => clearTimeout(handle);
  }, [searchInput]);

  const searchQuery = useQuery({
    queryKey: ['rules', 'items', 'search', debouncedQuery],
    queryFn: () => rules.itemsSearch(debouncedQuery, 12),
    enabled: phase === 'search' && debouncedQuery.length >= 2,
    staleTime: 60_000,
  });

  function pickSearchResult(result: ItemSearchResult) {
    setDraft(searchResultToDraft(result, 1));
    setPhase('editing');
  }

  function startCustomItem() {
    setDraft({
      ...emptyDraft(),
      name: searchInput.trim(),
      source: 'manual',
      itemType: 'gear',
    });
    setPhase('editing');
  }

  const addMutation = useMutation({
    mutationFn: (data: ItemDraft) => characters.addInventoryItem(campaignId, characterId, data),
    onMutate: async (newItem) => {
      await queryClient.cancelQueries({
        queryKey: queryKeys.characters.inventory(campaignId, characterId),
      });
      const previous = queryClient.getQueryData<InventoryItem[]>(
        queryKeys.characters.inventory(campaignId, characterId),
      );
      const optimistic: InventoryItem = { ...newItem, itemId: `temp-${Date.now()}` };
      queryClient.setQueryData<InventoryItem[]>(
        queryKeys.characters.inventory(campaignId, characterId),
        (old) => [...(old ?? []), optimistic],
      );
      return { previous };
    },
    onError: (_err, _vars, context) => {
      if (context?.previous) {
        queryClient.setQueryData(
          queryKeys.characters.inventory(campaignId, characterId),
          context.previous,
        );
      }
      toast({ title: 'Failed to add item', variant: 'destructive' });
    },
    onSettled: () => {
      void queryClient.invalidateQueries({
        queryKey: queryKeys.characters.inventory(campaignId, characterId),
      });
    },
    onSuccess: () => onClose(),
  });

  const editMutation = useMutation({
    mutationFn: (data: Partial<ItemDraft>) =>
      characters.updateInventoryItem(campaignId, characterId, editItem!.itemId, data),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: queryKeys.characters.inventory(campaignId, characterId),
      });
      onClose();
    },
    onError: () => {
      toast({ title: 'Failed to update item', variant: 'destructive' });
    },
  });

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = (draft.name ?? '').trim();
    if (!trimmed) return;
    const payload: ItemDraft = { ...draft, name: trimmed };
    if (isEdit) {
      editMutation.mutate(payload);
    } else {
      addMutation.mutate(payload);
    }
  }

  const isPending = addMutation.isPending || editMutation.isPending;

  return (
    <Sheet open={open} onOpenChange={(v) => { if (!v) onClose(); }}>
      <SheetContent side="bottom" className="rounded-t-2xl max-h-[92dvh] overflow-y-auto">
        <SheetHeader className="mb-4">
          <SheetTitle>
            {isEdit ? 'Edit Item' : phase === 'search' ? 'Add Item' : 'New Item'}
          </SheetTitle>
          <SheetDescription>
            {isEdit
              ? 'Update gameplay details for this item.'
              : phase === 'search'
                ? 'Search the SRD, or add a custom item from scratch.'
                : 'Confirm the gameplay details before adding.'}
          </SheetDescription>
        </SheetHeader>

        {phase === 'search' && !isEdit ? (
          <SearchPhase
            input={searchInput}
            onInputChange={setSearchInput}
            results={searchQuery.data?.results ?? []}
            isLoading={searchQuery.isFetching && debouncedQuery.length >= 2}
            isError={searchQuery.isError}
            onPick={pickSearchResult}
            onCustom={startCustomItem}
            onCancel={onClose}
          />
        ) : (
          <EditingPhase
            draft={draft}
            onChange={setDraft}
            onSubmit={handleSubmit}
            onBack={isEdit ? undefined : () => setPhase('search')}
            onCancel={onClose}
            isPending={isPending}
            isEdit={isEdit}
          />
        )}
      </SheetContent>
    </Sheet>
  );
}

// ---- Search phase -----------------------------------------------------------

interface SearchPhaseProps {
  input: string;
  onInputChange: (v: string) => void;
  results: ItemSearchResult[];
  isLoading: boolean;
  isError: boolean;
  onPick: (r: ItemSearchResult) => void;
  onCustom: () => void;
  onCancel: () => void;
}

function SearchPhase({ input, onInputChange, results, isLoading, isError, onPick, onCustom, onCancel }: SearchPhaseProps) {
  const showCustomCta = input.trim().length >= 2 && !isLoading && results.length === 0;
  return (
    <div className="space-y-4">
      <div>
        <label className="text-xs font-medium text-muted-foreground block mb-1.5">
          Search SRD items
        </label>
        <div className="relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground pointer-events-none" />
          <Input
            value={input}
            onChange={(e) => onInputChange(e.target.value)}
            placeholder="Longsword, Healing Potion, Bag of Holding…"
            className="pl-9"
            autoFocus
          />
        </div>
      </div>

      <div className="space-y-2 max-h-[50dvh] overflow-y-auto -mx-2 px-2">
        {input.trim().length < 2 && (
          <p className="text-xs text-muted-foreground py-6 text-center">
            Type at least two characters to search.
          </p>
        )}

        {isError && (
          <p className="text-xs text-destructive py-3 text-center">
            Search failed. Try again, or add a custom item below.
          </p>
        )}

        {isLoading && (
          <div className="space-y-2">
            {[0, 1, 2].map((n) => <Skeleton key={n} className="h-14 w-full" />)}
          </div>
        )}

        {results.map((r) => (
          <button
            key={`${r.source}:${r.slug}`}
            type="button"
            onClick={() => onPick(r)}
            className="w-full text-left rounded-lg border border-border hover:bg-muted/50 transition-colors p-3"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-sm font-medium text-foreground">{r.name}</span>
                  {r.rarity && (
                    <Badge variant="secondary" className="text-[10px] h-4 px-1">
                      {r.rarity}
                    </Badge>
                  )}
                  {r.attunement && (
                    <Badge variant="outline" className="text-[10px] h-4 px-1">
                      Attunement
                    </Badge>
                  )}
                </div>
                <p className="text-xs text-muted-foreground mt-0.5 truncate">
                  {[r.category, r.cost, r.weight != null ? `${r.weight} lb` : null]
                    .filter(Boolean)
                    .join(' • ')}
                </p>
              </div>
              <Sparkles className="h-3.5 w-3.5 text-muted-foreground shrink-0 mt-0.5" />
            </div>
          </button>
        ))}

        {showCustomCta && (
          <div className="rounded-lg border border-dashed border-border p-3 text-center space-y-2">
            <p className="text-xs text-muted-foreground">No SRD match for &quot;{input.trim()}&quot;.</p>
            <Button type="button" size="sm" variant="outline" onClick={onCustom}>
              Add as custom item
            </Button>
          </div>
        )}
      </div>

      <div className="flex gap-2 pt-1">
        <Button type="button" variant="outline" className="flex-1" onClick={onCustom}>
          Custom item
        </Button>
        <Button type="button" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

// ---- Editing phase ----------------------------------------------------------

interface EditingPhaseProps {
  draft: ItemDraft;
  onChange: (next: ItemDraft) => void;
  onSubmit: (e: React.FormEvent) => void;
  onBack?: () => void;
  onCancel: () => void;
  isPending: boolean;
  isEdit: boolean;
}

function EditingPhase({ draft, onChange, onSubmit, onBack, onCancel, isPending, isEdit }: EditingPhaseProps) {
  const [quantityStr, setQuantityStr] = useState(String(draft.quantity ?? 1));

  useEffect(() => {
    setQuantityStr(String(draft.quantity ?? 1));
  }, [draft.quantity]);

  function patch<K extends keyof ItemDraft>(key: K, value: ItemDraft[K]) {
    onChange({ ...draft, [key]: value });
  }

  const summaryLine = useMemo(() => {
    return [draft.category, draft.rarity, draft.cost, draft.weight != null ? `${draft.weight} lb` : null]
      .filter(Boolean)
      .join(' • ');
  }, [draft.category, draft.rarity, draft.cost, draft.weight]);

  const isPrefilled = Boolean(draft.source && draft.source !== 'manual');

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      {onBack && (
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
        >
          <ChevronLeft className="h-3 w-3" /> Back to search
        </button>
      )}

      {isPrefilled && summaryLine && (
        <p className="text-xs text-muted-foreground -mt-2">{summaryLine}</p>
      )}

      <div>
        <label className="text-xs font-medium text-muted-foreground block mb-1.5">
          Name <span className="text-destructive">*</span>
        </label>
        <Input
          value={draft.name ?? ''}
          onChange={(e) => patch('name', e.target.value)}
          placeholder="Item name"
          required
        />
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="text-xs font-medium text-muted-foreground block mb-1.5">Quantity</label>
          <Input
            type="number"
            min={1}
            value={quantityStr}
            onChange={(e) => {
              setQuantityStr(e.target.value);
              const n = parseInt(e.target.value, 10);
              if (!isNaN(n) && n >= 1) patch('quantity', n);
            }}
            onBlur={() => {
              const n = parseInt(quantityStr, 10);
              const clamped = isNaN(n) || n < 1 ? 1 : n;
              setQuantityStr(String(clamped));
              patch('quantity', clamped);
            }}
          />
        </div>
        <div>
          <label className="text-xs font-medium text-muted-foreground block mb-1.5">Weight (lb)</label>
          <Input
            type="number"
            step="0.1"
            min={0}
            value={draft.weight ?? ''}
            onChange={(e) => {
              const v = e.target.value;
              patch('weight', v === '' ? undefined : Number(v));
            }}
          />
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="text-xs font-medium text-muted-foreground block mb-1.5">Type</label>
          <select
            value={draft.itemType ?? ''}
            onChange={(e) => patch('itemType', (e.target.value || undefined) as ItemDraft['itemType'])}
            className="w-full h-10 rounded-md border border-input bg-background px-3 py-2 text-sm"
          >
            <option value="">—</option>
            {ITEM_TYPE_OPTIONS.map((opt) => (
              <option key={opt} value={opt}>{opt[0].toUpperCase() + opt.slice(1)}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="text-xs font-medium text-muted-foreground block mb-1.5">Used as</label>
          <select
            value={draft.usage ?? ''}
            onChange={(e) => patch('usage', (e.target.value || undefined) as ItemDraft['usage'])}
            className="w-full h-10 rounded-md border border-input bg-background px-3 py-2 text-sm"
          >
            <option value="">—</option>
            {USAGE_OPTIONS.map((opt) => (
              <option key={opt} value={opt}>{opt[0].toUpperCase() + opt.slice(1)}</option>
            ))}
          </select>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <ToggleRow
          label="Equipable"
          checked={draft.equipable ?? false}
          onChange={(v) => patch('equipable', v)}
        />
        <ToggleRow
          label="Equipped"
          checked={draft.equipped ?? false}
          onChange={(v) => patch('equipped', v)}
        />
        <ToggleRow
          label="Attunement"
          checked={draft.attunement ?? false}
          onChange={(v) => patch('attunement', v)}
        />
        <ToggleRow
          label="Consumable"
          checked={draft.consumable ?? false}
          onChange={(v) => patch('consumable', v)}
        />
      </div>

      {draft.weapon && (
        <PrefilledBlock
          title="Weapon profile"
          lines={[
            draft.weapon.damage && draft.weapon.damageType
              ? `${draft.weapon.damage} ${draft.weapon.damageType}`
              : null,
            draft.weapon.category,
            draft.weapon.range,
            draft.weapon.rangeNormal != null
              ? `Range ${draft.weapon.rangeNormal}${draft.weapon.rangeLong ? `/${draft.weapon.rangeLong}` : ''} ft`
              : null,
            draft.weapon.properties.length > 0 ? draft.weapon.properties.join(', ') : null,
          ]}
        />
      )}

      {draft.armor && (
        <PrefilledBlock
          title="Armor profile"
          lines={[
            draft.armor.category,
            draft.armor.baseAc != null
              ? `AC ${draft.armor.baseAc}${draft.armor.dexBonus ? ' + Dex' : ''}${draft.armor.maxBonus != null ? ` (max ${draft.armor.maxBonus})` : ''}`
              : null,
            draft.armor.strMinimum != null ? `Requires STR ${draft.armor.strMinimum}` : null,
            draft.armor.stealthDisadvantage ? 'Stealth disadvantage' : null,
          ]}
        />
      )}

      <div>
        <label className="text-xs font-medium text-muted-foreground block mb-1.5">
          Description
        </label>
        <textarea
          value={draft.description ?? ''}
          onChange={(e) => patch('description', e.target.value)}
          placeholder={isPrefilled ? '' : 'Notes on the item, effects, etc.'}
          rows={4}
          className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
        />
      </div>

      <div className="flex gap-2 pt-1">
        <Button
          type="submit"
          className="flex-1"
          disabled={isPending || !(draft.name ?? '').trim()}
        >
          {isPending ? 'Saving…' : isEdit ? 'Save Changes' : 'Add Item'}
        </Button>
        <Button type="button" variant="outline" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function ToggleRow({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex items-center justify-between gap-3 rounded-md border border-border px-3 py-2 cursor-pointer">
      <span className="text-xs text-foreground">{label}</span>
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="h-4 w-4 rounded border-border"
      />
    </label>
  );
}

function PrefilledBlock({ title, lines }: { title: string; lines: Array<string | null | undefined> }) {
  const visible = lines.filter((l): l is string => Boolean(l));
  if (visible.length === 0) return null;
  return (
    <div className="rounded-md border border-border bg-muted/30 p-3">
      <p className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider">
        {title}
      </p>
      <ul className="mt-1 space-y-0.5">
        {visible.map((line, idx) => (
          <li key={idx} className="text-xs text-foreground">{line}</li>
        ))}
      </ul>
    </div>
  );
}

// ---- Inventory row ----------------------------------------------------------

function itemCanUse(item: InventoryItem): boolean {
  if (item.consumable) return true;
  if (item.charges && item.charges.current > 0) return true;
  const n = item.name.toLowerCase();
  const slug = (item.slug ?? '').toLowerCase();
  if (slug.includes('potion-of-healing')) return true;
  if (n.includes('potion') && n.includes('heal')) return true;
  return false;
}

interface ItemRowProps {
  item: InventoryItem;
  onTap: () => void;
  onEdit: () => void;
  onRemove: () => void;
  onUse?: () => void;
  isUsing?: boolean;
  isRemoving: boolean;
}

function ItemRow({ item, onTap, onEdit, onRemove, onUse, isUsing, isRemoving }: ItemRowProps) {
  const [actionsVisible, setActionsVisible] = useState(false);
  const isSrd =
    (typeof item.source === 'string' && item.source.startsWith('srd-')) ||
    Boolean(item.slug?.trim());

  return (
    <div className="relative">
      <div className="flex items-center">
        <button
          type="button"
          onClick={onTap}
          className="flex-1 flex items-center gap-3 px-4 py-3 hover:bg-muted/50 transition-colors text-left min-w-0"
        >
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-sm font-medium text-foreground truncate">{item.name}</span>
              {isSrd ? (
                <Badge variant="secondary" className="text-[10px] px-1 py-0 h-4 shrink-0">
                  SRD
                </Badge>
              ) : item.source === 'manual' ? (
                <Pencil className="h-3 w-3 text-muted-foreground shrink-0" />
              ) : null}
              {item.attunement && (
                <Badge variant="outline" className="text-[10px] px-1 py-0 h-4 shrink-0">
                  Attunement
                </Badge>
              )}
            </div>
            {(item.weight != null || item.rarity || item.category) && (
              <p className="text-xs text-muted-foreground mt-0.5 truncate">
                {[item.rarity, item.category, item.weight != null ? `${item.weight} lb` : null]
                  .filter(Boolean)
                  .join(' • ')}
              </p>
            )}
          </div>
          <span className="text-sm text-muted-foreground shrink-0">×{item.quantity}</span>
        </button>
        <button
          type="button"
          onClick={() => setActionsVisible((v) => !v)}
          className="px-3 py-3 text-muted-foreground hover:text-foreground hover:bg-muted/50 transition-colors shrink-0"
          aria-label="Item actions"
        >
          <MoreVertical className="h-4 w-4" />
        </button>
      </div>

      {actionsVisible && (
        <div className="flex items-center gap-1.5 px-4 pb-2 flex-wrap">
          {onUse && itemCanUse(item) ? (
            <Button
              variant="secondary"
              size="sm"
              className="h-7 text-xs"
              disabled={isUsing}
              onClick={() => { setActionsVisible(false); onUse(); }}
            >
              Use
            </Button>
          ) : null}
          <Button
            variant="outline"
            size="sm"
            className="h-7 text-xs"
            onClick={() => { setActionsVisible(false); onEdit(); }}
          >
            Edit
          </Button>
          <Button
            variant="destructive"
            size="sm"
            className="h-7 text-xs"
            disabled={isRemoving}
            onClick={() => { setActionsVisible(false); onRemove(); }}
          >
            Remove
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="h-7 text-xs ml-auto"
            onClick={() => setActionsVisible(false)}
          >
            Cancel
          </Button>
        </div>
      )}
    </div>
  );
}

// ---- Section ----------------------------------------------------------------

interface SectionProps {
  title: string;
  items: InventoryItem[];
  onTap: (item: InventoryItem) => void;
  onEdit: (item: InventoryItem) => void;
  onRemove: (item: InventoryItem) => void;
  onUse?: (item: InventoryItem) => void;
  usingId: string | null;
  removingId: string | null;
}

function InventorySection({
  title,
  items,
  onTap,
  onEdit,
  onRemove,
  onUse,
  usingId,
  removingId,
}: SectionProps) {
  if (items.length === 0) return null;

  return (
    <section>
      <h2 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider px-4 mb-1">
        {title}
      </h2>
      <div className="rounded-lg border border-border overflow-hidden divide-y divide-border">
        {items.map((item) => (
          <ItemRow
            key={item.itemId}
            item={item}
            onTap={() => onTap(item)}
            onEdit={() => onEdit(item)}
            onRemove={() => onRemove(item)}
            onUse={onUse ? () => onUse(item) : undefined}
            isUsing={usingId === item.itemId}
            isRemoving={removingId === item.itemId}
          />
        ))}
      </div>
    </section>
  );
}

// ---- PersonalInventory ------------------------------------------------------

interface PersonalInventoryProps {
  campaignId: string;
  characterId: string;
}

export function PersonalInventory({ campaignId, characterId }: PersonalInventoryProps) {
  const queryClient = useQueryClient();

  const [formOpen, setFormOpen] = useState(false);
  const [editItem, setEditItem] = useState<InventoryItem | undefined>(undefined);
  const [detailItemId, setDetailItemId] = useState<string | null>(null);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [usingId, setUsingId] = useState<string | null>(null);

  const {
    data: inventory,
    isLoading,
    isError,
    refetch,
  } = useQuery<InventoryItem[]>({
    queryKey: queryKeys.characters.inventory(campaignId, characterId),
    queryFn: () => characters.getInventory(campaignId, characterId),
    enabled: !!campaignId && !!characterId,
  });

  const detailItem = inventory?.find((i) => i.itemId === detailItemId) ?? null;

  const useItemMutation = useMutation({
    mutationFn: (itemId: string) => characters.useInventoryItem(campaignId, characterId, itemId),
    onSuccess: (data) => {
      void queryClient.invalidateQueries({
        queryKey: queryKeys.characters.inventory(campaignId, characterId),
      });
      void queryClient.invalidateQueries({
        queryKey: queryKeys.characters.detail(campaignId, characterId),
      });
      void queryClient.invalidateQueries({ queryKey: queryKeys.timeline.all(campaignId) });
      setUsingId(null);
      toast({ title: 'Item used', description: data.summary });
    },
    onError: () => {
      setUsingId(null);
      toast({ title: 'Could not use item', variant: 'destructive' });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (itemId: string) =>
      characters.deleteInventoryItem(campaignId, characterId, itemId),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: queryKeys.characters.inventory(campaignId, characterId),
      });
      setRemovingId(null);
    },
    onError: () => {
      setRemovingId(null);
      toast({ title: 'Failed to remove item', variant: 'destructive' });
    },
  });

  // App owns inventory now — DDB never re-adds anything, so we delete
  // unconditionally without a "this will come back on sync" warning.
  function handleRemove(item: InventoryItem) {
    setRemovingId(item.itemId);
    deleteMutation.mutate(item.itemId);
  }

  function openEdit(item: InventoryItem) {
    setEditItem(item);
    setFormOpen(true);
  }

  function closeForm() {
    setFormOpen(false);
    setEditItem(undefined);
  }

  function handleUse(item: InventoryItem) {
    setUsingId(item.itemId);
    useItemMutation.mutate(item.itemId);
  }

  if (isLoading) {
    return (
      <div className="p-4 space-y-4">
        <Skeleton className="h-9 w-24" />
        <div className="space-y-2">
          {[0, 1, 2, 3].map((n) => (
            <Skeleton key={n} className="h-14 w-full" />
          ))}
        </div>
      </div>
    );
  }

  if (isError || !inventory) {
    return (
      <div className="flex flex-col items-center gap-3 p-8 text-center">
        <p className="text-sm text-destructive">Failed to load inventory.</p>
        <Button variant="outline" size="sm" onClick={() => void refetch()}>
          <RefreshCw className="h-3.5 w-3.5 mr-1.5" />
          Retry
        </Button>
      </div>
    );
  }

  const equipped = inventory.filter((i) => i.equipped === true);
  const carried = inventory.filter((i) => i.equipped !== true);

  return (
    <div className="p-4 space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
          Inventory
        </h2>
        <Button
          size="sm"
          className="h-8 gap-1.5"
          onClick={() => { setEditItem(undefined); setFormOpen(true); }}
        >
          <Plus className="h-3.5 w-3.5" />
          Add Item
        </Button>
      </div>

      {inventory.length === 0 && (
        <div className="py-10 text-center">
          <p className="text-sm text-muted-foreground">Your inventory is empty.</p>
          <p className="text-xs text-muted-foreground mt-1">Tap &quot;Add Item&quot; to get started.</p>
        </div>
      )}

      <InventorySection
        title="Equipped"
        items={equipped}
        onTap={(item) => setDetailItemId(item.itemId)}
        onEdit={openEdit}
        onRemove={handleRemove}
        onUse={handleUse}
        usingId={usingId}
        removingId={removingId}
      />

      <InventorySection
        title="Carried"
        items={carried}
        onTap={(item) => setDetailItemId(item.itemId)}
        onEdit={openEdit}
        onRemove={handleRemove}
        onUse={handleUse}
        usingId={usingId}
        removingId={removingId}
      />

      <ItemFormSheet
        open={formOpen}
        onClose={closeForm}
        campaignId={campaignId}
        characterId={characterId}
        editItem={editItem}
      />

      <ItemDetailDrawer
        open={detailItem !== null}
        onClose={() => setDetailItemId(null)}
        item={detailItem}
        campaignId={campaignId}
        characterId={characterId}
      />
    </div>
  );
}
