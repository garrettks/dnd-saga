'use client';

import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Plus, Pencil, RefreshCw } from 'lucide-react';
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
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog';
import { characters } from '@/lib/api';
import type { InventoryItem } from '@/lib/api';
import { queryKeys } from '@/lib/queryClient';
import { toast } from '@/hooks/use-toast';
import { ItemDetailDrawer } from './ItemDetailDrawer';

// ---- Item form sheet --------------------------------------------------------

interface ItemFormSheetProps {
  open: boolean;
  onClose: () => void;
  campaignId: string;
  characterId: string;
  editItem?: InventoryItem;
}

function ItemFormSheet({ open, onClose, campaignId, characterId, editItem }: ItemFormSheetProps) {
  const queryClient = useQueryClient();
  const [name, setName] = useState(editItem?.name ?? '');
  const [quantity, setQuantity] = useState(editItem?.quantity ?? 1);
  const [description, setDescription] = useState(editItem?.description ?? '');

  // Reset state when the sheet reopens with new editItem
  function handleOpenChange(v: boolean) {
    if (!v) {
      onClose();
    } else {
      setName(editItem?.name ?? '');
      setQuantity(editItem?.quantity ?? 1);
      setDescription(editItem?.description ?? '');
    }
  }

  const addMutation = useMutation({
    mutationFn: (data: Omit<InventoryItem, 'itemId'>) =>
      characters.addInventoryItem(campaignId, characterId, data),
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
    onSuccess: () => {
      onClose();
    },
  });

  const editMutation = useMutation({
    mutationFn: (data: Partial<Omit<InventoryItem, 'itemId'>>) =>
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
    if (!name.trim()) return;
    if (editItem) {
      editMutation.mutate({ name: name.trim(), quantity, description: description.trim() || undefined });
    } else {
      addMutation.mutate({ name: name.trim(), quantity, description: description.trim() || undefined });
    }
  }

  const isPending = addMutation.isPending || editMutation.isPending;

  return (
    <Sheet open={open} onOpenChange={handleOpenChange}>
      <SheetContent side="bottom" className="rounded-t-2xl">
        <SheetHeader className="mb-4">
          <SheetTitle>{editItem ? 'Edit Item' : 'Add Item'}</SheetTitle>
          <SheetDescription>
            {editItem ? 'Update this item in your inventory.' : 'Add a new item to your inventory.'}
          </SheetDescription>
        </SheetHeader>
        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="text-xs font-medium text-muted-foreground block mb-1.5">
              Name <span className="text-destructive">*</span>
            </label>
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Longsword, Healing Potion…"
              required
              autoFocus
            />
          </div>
          <div>
            <label className="text-xs font-medium text-muted-foreground block mb-1.5">
              Quantity
            </label>
            <Input
              type="number"
              min={1}
              value={quantity}
              onChange={(e) => setQuantity(Math.max(1, parseInt(e.target.value, 10) || 1))}
            />
          </div>
          <div>
            <label className="text-xs font-medium text-muted-foreground block mb-1.5">
              Description (optional)
            </label>
            <Input
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="A brief description…"
            />
          </div>
          <div className="flex gap-2 pt-1">
            <Button type="submit" className="flex-1" disabled={isPending || !name.trim()}>
              {isPending ? 'Saving…' : editItem ? 'Save Changes' : 'Add Item'}
            </Button>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
          </div>
        </form>
      </SheetContent>
    </Sheet>
  );
}

// ---- DDB remove confirmation ------------------------------------------------

interface DdbRemoveConfirmProps {
  open: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

function DdbRemoveConfirm({ open, onConfirm, onCancel }: DdbRemoveConfirmProps) {
  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) onCancel(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Remove D&D Beyond Item?</DialogTitle>
          <DialogDescription>
            This item will be re-added on your next D&D Beyond sync. Remove anyway?
          </DialogDescription>
        </DialogHeader>
        <div className="flex gap-2 justify-end mt-2">
          <Button variant="outline" onClick={onCancel}>Cancel</Button>
          <Button variant="destructive" onClick={onConfirm}>Remove</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ---- Inventory row ----------------------------------------------------------

interface ItemRowProps {
  item: InventoryItem;
  onTap: () => void;
  onEdit: () => void;
  onRemove: () => void;
  isRemoving: boolean;
}

function ItemRow({ item, onTap, onEdit, onRemove, isRemoving }: ItemRowProps) {
  const [actionsVisible, setActionsVisible] = useState(false);

  return (
    <div
      className="relative"
      onContextMenu={(e) => {
        e.preventDefault();
        setActionsVisible((v) => !v);
      }}
    >
      <button
        type="button"
        onClick={onTap}
        className="w-full flex items-center gap-3 px-4 py-3 hover:bg-muted/50 transition-colors text-left"
      >
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-sm font-medium text-foreground truncate">{item.name}</span>
            {item.slug ? (
              <Badge variant="secondary" className="text-[10px] px-1 py-0 h-4 shrink-0">
                DDB
              </Badge>
            ) : (
              <Pencil className="h-3 w-3 text-muted-foreground shrink-0" />
            )}
          </div>
          {item.weight != null && (
            <p className="text-xs text-muted-foreground mt-0.5">{item.weight} lb</p>
          )}
        </div>
        <span className="text-sm text-muted-foreground shrink-0">×{item.quantity}</span>
      </button>

      {actionsVisible && (
        <div className="flex items-center gap-1.5 px-4 pb-2">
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
  removingId: string | null;
}

function InventorySection({ title, items, onTap, onEdit, onRemove, removingId }: SectionProps) {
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
  const [detailItem, setDetailItem] = useState<InventoryItem | null>(null);
  const [pendingRemove, setPendingRemove] = useState<InventoryItem | null>(null);
  const [removingId, setRemovingId] = useState<string | null>(null);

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

  function handleRemove(item: InventoryItem) {
    if (item.slug) {
      setPendingRemove(item);
    } else {
      setRemovingId(item.itemId);
      deleteMutation.mutate(item.itemId);
    }
  }

  function confirmDdbRemove() {
    if (!pendingRemove) return;
    setRemovingId(pendingRemove.itemId);
    deleteMutation.mutate(pendingRemove.itemId);
    setPendingRemove(null);
  }

  function openEdit(item: InventoryItem) {
    setEditItem(item);
    setFormOpen(true);
  }

  function closeForm() {
    setFormOpen(false);
    setEditItem(undefined);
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
        onTap={setDetailItem}
        onEdit={openEdit}
        onRemove={handleRemove}
        removingId={removingId}
      />

      <InventorySection
        title="Carried"
        items={carried}
        onTap={setDetailItem}
        onEdit={openEdit}
        onRemove={handleRemove}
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
        onClose={() => setDetailItem(null)}
        item={detailItem}
        campaignId={campaignId}
        characterId={characterId}
      />

      <DdbRemoveConfirm
        open={pendingRemove !== null}
        onConfirm={confirmDdbRemove}
        onCancel={() => setPendingRemove(null)}
      />
    </div>
  );
}
