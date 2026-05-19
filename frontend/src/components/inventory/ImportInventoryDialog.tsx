'use client';

import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { ArrowRightLeft, PackageOpen } from 'lucide-react';
import { campaigns, partyInventory, type Campaign, type PartyInventoryItem } from '@/lib/api';
import { queryClient, queryKeys } from '@/lib/queryClient';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

interface Props {
  campaignId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function ImportInventoryDialog({ campaignId, open, onOpenChange }: Props) {
  const [sourceCampaignId, setSourceCampaignId] = useState('');
  const [includeCurrency, setIncludeCurrency] = useState(false);

  const { data: allCampaigns = [] } = useQuery({
    queryKey: queryKeys.campaigns.list(),
    queryFn: () => campaigns.list(),
    enabled: open,
  });

  const dmCampaigns = allCampaigns.filter(
    (c: Campaign) => c.role === 'dm' && c.campaignId !== campaignId
  );

  const { data: sourceItems = [] } = useQuery({
    queryKey: ['party-inventory', sourceCampaignId],
    queryFn: () => partyInventory.list(sourceCampaignId),
    enabled: !!sourceCampaignId,
  });

  const transferMut = useMutation({
    mutationFn: () =>
      partyInventory.transferFrom(campaignId, sourceCampaignId, { includeCurrency }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['party-inventory', campaignId] });
      queryClient.invalidateQueries({ queryKey: ['party-inventory', sourceCampaignId] });
      onOpenChange(false);
      setSourceCampaignId('');
      setIncludeCurrency(false);
    },
  });

  const itemCount = sourceItems.length;
  const sourceName = dmCampaigns.find((c) => c.campaignId === sourceCampaignId)?.name;

  function handleClose(v: boolean) {
    if (!v) {
      setSourceCampaignId('');
      setIncludeCurrency(false);
      transferMut.reset();
    }
    onOpenChange(v);
  }

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Import Party Inventory</DialogTitle>
          <DialogDescription>
            Move all party inventory items from another campaign into this one. Items are
            removed from the source campaign.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-1">
          {dmCampaigns.length === 0 ? (
            <p className="text-sm text-muted-foreground text-center py-4">
              No other campaigns where you are the DM.
            </p>
          ) : (
            <>
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
                  Source campaign
                </label>
                <select
                  value={sourceCampaignId}
                  onChange={(e) => {
                    setSourceCampaignId(e.target.value);
                    transferMut.reset();
                  }}
                  className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                >
                  <option value="">Select a campaign…</option>
                  {dmCampaigns.map((c) => (
                    <option key={c.campaignId} value={c.campaignId}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>

              {sourceCampaignId && (
                <div className="rounded-md border border-border bg-muted/30 px-3 py-2 space-y-1">
                  {itemCount === 0 ? (
                    <div className="flex items-center gap-2 text-sm text-muted-foreground py-1">
                      <PackageOpen className="h-4 w-4 shrink-0" />
                      No party inventory in {sourceName}.
                    </div>
                  ) : (
                    <>
                      <p className="text-xs text-muted-foreground mb-2">
                        {itemCount} item{itemCount !== 1 ? 's' : ''} will be moved from{' '}
                        <span className="text-foreground font-medium">{sourceName}</span>
                      </p>
                      <ul className="space-y-0.5 max-h-36 overflow-y-auto">
                        {sourceItems.map((item: PartyInventoryItem) => (
                          <li key={item.itemId} className="flex justify-between text-xs">
                            <span className="text-foreground truncate">{item.name}</span>
                            <span className="text-muted-foreground ml-2 shrink-0">
                              ×{item.quantity}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </>
                  )}
                </div>
              )}

              <label className="flex items-center gap-2.5 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={includeCurrency}
                  onChange={(e) => setIncludeCurrency(e.target.checked)}
                  className="h-4 w-4 rounded border-input"
                />
                <span className="text-sm">Also transfer currency (gold, silver, etc.)</span>
              </label>

              {transferMut.isError && (
                <p className="text-xs text-destructive">
                  {(transferMut.error as Error)?.message ?? 'Transfer failed. Try again.'}
                </p>
              )}
            </>
          )}
        </div>

        <DialogFooter>
          <Button variant="ghost" onClick={() => handleClose(false)} disabled={transferMut.isPending}>
            Cancel
          </Button>
          <Button
            disabled={!sourceCampaignId || itemCount === 0 || transferMut.isPending}
            onClick={() => transferMut.mutate()}
          >
            {transferMut.isPending ? (
              'Moving…'
            ) : (
              <>
                <ArrowRightLeft className="h-4 w-4 mr-1.5" />
                Move {itemCount > 0 ? `${itemCount} item${itemCount !== 1 ? 's' : ''}` : 'items'}
              </>
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
