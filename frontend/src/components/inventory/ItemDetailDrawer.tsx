'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Package } from 'lucide-react';
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from '@/components/ui/sheet';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { characters } from '@/lib/api';
import type { InventoryItem } from '@/lib/api';
import { queryKeys } from '@/lib/queryClient';
import { toast } from '@/hooks/use-toast';

interface ItemDetailDrawerProps {
  open: boolean;
  onClose: () => void;
  item: InventoryItem | null;
  campaignId: string;
  characterId: string;
}

export function ItemDetailDrawer({
  open,
  onClose,
  item,
  campaignId,
  characterId,
}: ItemDetailDrawerProps) {
  const queryClient = useQueryClient();

  const equipMutation = useMutation({
    mutationFn: (equipped: boolean) =>
      characters.updateInventoryItem(campaignId, characterId, item!.itemId, { equipped }),
    onMutate: async (equipped: boolean) => {
      const key = queryKeys.characters.inventory(campaignId, characterId);
      await queryClient.cancelQueries({ queryKey: key });
      const previous = queryClient.getQueryData<InventoryItem[]>(key);
      queryClient.setQueryData<InventoryItem[]>(key, (old) =>
        old?.map((i) => (i.itemId === item!.itemId ? { ...i, equipped } : i)) ?? old,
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
      toast({ title: 'Failed to update item', variant: 'destructive' });
    },
    onSettled: () => {
      void queryClient.invalidateQueries({
        queryKey: queryKeys.characters.inventory(campaignId, characterId),
      });
    },
  });

  if (!item) return null;

  function handleEquipToggle() {
    equipMutation.mutate(!item!.equipped);
  }

  function handleMoveToPartyChest() {
    toast({ title: 'Coming in a future update', description: 'Party chest sharing is not yet available.' });
  }

  return (
    <Sheet open={open} onOpenChange={(v) => { if (!v) onClose(); }}>
      <SheetContent side="bottom" className="max-h-[80dvh] overflow-y-auto rounded-t-2xl">
        <SheetHeader className="mb-4">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-muted">
              <Package className="h-5 w-5 text-muted-foreground" />
            </div>
            <div className="min-w-0">
              <SheetTitle className="text-left">{item.name}</SheetTitle>
              <SheetDescription className="text-left">
                {typeof item.source === 'string' && item.source.startsWith('srd-') ? (
                  <span className="text-xs text-muted-foreground">
                    SRD-linked{item.slug ? ` · ${item.slug}` : ''}
                  </span>
                ) : item.slug ? (
                  <span className="text-xs text-muted-foreground">
                    Catalog ref{` · ${item.slug}`}
                  </span>
                ) : (
                  <span className="text-xs text-muted-foreground">Manual item</span>
                )}
              </SheetDescription>
            </div>
          </div>
        </SheetHeader>

        {/* Stats */}
        <div className="flex flex-wrap gap-3 mb-4">
          <div className="flex flex-col items-center bg-muted rounded-lg px-4 py-2 min-w-[72px]">
            <span className="text-lg font-bold text-foreground">{item.quantity}</span>
            <span className="text-xs text-muted-foreground">Quantity</span>
          </div>
          {item.weight != null && (
            <div className="flex flex-col items-center bg-muted rounded-lg px-4 py-2 min-w-[72px]">
              <span className="text-lg font-bold text-foreground">{item.weight} lb</span>
              <span className="text-xs text-muted-foreground">Weight</span>
            </div>
          )}
          <div className="flex flex-col items-center bg-muted rounded-lg px-4 py-2 min-w-[72px]">
            <Badge variant={item.equipped ? 'default' : 'secondary'} className="text-xs">
              {item.equipped ? 'Equipped' : 'Unequipped'}
            </Badge>
            <span className="text-xs text-muted-foreground mt-1">Status</span>
          </div>
        </div>

        {/* Description */}
        {item.description ? (
          <div className="mb-6">
            <h3 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-1.5">
              Description
            </h3>
            <p className="text-sm text-foreground leading-relaxed">{item.description}</p>
          </div>
        ) : item.slug ? (
          <div className="mb-6 rounded-lg border border-border bg-muted/50 px-4 py-3">
            <p className="text-sm text-muted-foreground">
              Matched catalog slug <code className="text-xs">{item.slug}</code>. Use inventory search to pull full SRD stats when editing.
            </p>
          </div>
        ) : null}

        {/* Actions */}
        <div className="flex flex-col gap-2">
          <Button
            onClick={handleEquipToggle}
            disabled={equipMutation.isPending}
            variant={item.equipped ? 'outline' : 'default'}
            className="w-full"
          >
            {equipMutation.isPending
              ? 'Updating…'
              : item.equipped
              ? 'Unequip'
              : 'Equip'}
          </Button>
          <Button
            variant="outline"
            className="w-full"
            onClick={handleMoveToPartyChest}
          >
            Move to Party Chest
          </Button>
        </div>
      </SheetContent>
    </Sheet>
  );
}
