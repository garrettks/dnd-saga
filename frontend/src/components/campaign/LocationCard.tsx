'use client';

import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MapPin, ChevronRight, Plus } from 'lucide-react';
import { locations } from '@/lib/api';
import { queryKeys } from '@/lib/queryClient';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import type { Location } from '@/lib/api';

function buildBreadcrumb(
  all: Location[],
  leafId: string | null
): Location[] {
  if (!leafId) return [];
  const byId = new Map(all.map((l) => [l.locationId, l]));
  const chain: Location[] = [];
  let cur: string | null = leafId;
  const guard = new Set<string>();
  while (cur && !guard.has(cur)) {
    guard.add(cur);
    const loc = byId.get(cur);
    if (!loc) break;
    chain.unshift(loc);
    cur = loc.parentLocationId;
  }
  return chain;
}

interface Props {
  campaignId: string;
  className?: string;
}

export function LocationCard({ campaignId, className }: Props) {
  const qc = useQueryClient();
  const [pickOpen, setPickOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [newName, setNewName] = useState('');

  const { data: locList = [], isLoading } = useQuery({
    queryKey: queryKeys.locations.list(campaignId),
    queryFn: () => locations.list(campaignId),
  });

  const current = useMemo(
    () => locList.find((l) => l.isCurrentPartyLocation) ?? null,
    [locList]
  );

  const { data: currentDetail } = useQuery({
    queryKey: current
      ? queryKeys.locations.detail(campaignId, current.locationId)
      : ['locations', campaignId, 'detail', 'none'],
    queryFn: () => locations.get(campaignId, current!.locationId),
    enabled: !!current,
  });

  const breadcrumb = useMemo(
    () => buildBreadcrumb(locList, current?.locationId ?? null),
    [locList, current?.locationId]
  );

  const setCurrentMut = useMutation({
    mutationFn: (locationId: string) => locations.setCurrent(campaignId, locationId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: queryKeys.locations.list(campaignId) });
      qc.invalidateQueries({ queryKey: queryKeys.timeline.list(campaignId) });
      setPickOpen(false);
    },
  });

  const createMut = useMutation({
    mutationFn: async (name: string) => {
      const loc = await locations.create(campaignId, { name });
      await locations.setCurrent(campaignId, loc.locationId);
      return loc;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: queryKeys.locations.list(campaignId) });
      qc.invalidateQueries({ queryKey: queryKeys.timeline.list(campaignId) });
      setCreateOpen(false);
      setNewName('');
    },
  });

  return (
    <div className={cn('rounded-lg border border-border bg-card p-4 space-y-3', className)}>
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <MapPin className="h-4 w-4 shrink-0 text-emerald-500" aria-hidden />
          <div className="min-w-0">
            <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
              Location
            </p>
            {breadcrumb.length > 0 && (
              <p className="text-[11px] text-muted-foreground truncate mt-0.5">
                {breadcrumb.map((b, i) => (
                  <span key={b.locationId}>
                    {i > 0 ? ' · ' : null}
                    {b.name}
                  </span>
                ))}
              </p>
            )}
            <p className="text-sm font-semibold truncate">
              {isLoading ? '…' : current?.name ?? 'No location set'}
            </p>
          </div>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="shrink-0 h-8 text-xs"
          onClick={() => setPickOpen(true)}
        >
          Change
        </Button>
      </div>

      {currentDetail?.description ? (
        <p className="text-xs text-muted-foreground leading-relaxed">{currentDetail.description}</p>
      ) : (
        <p className="text-xs text-muted-foreground italic">No description yet.</p>
      )}

      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="secondary"
          size="sm"
          className="h-8 text-xs"
          onClick={() => setCreateOpen(true)}
        >
          <Plus className="h-3.5 w-3.5 mr-1" />
          New location
        </Button>
      </div>

      <Dialog open={pickOpen} onOpenChange={setPickOpen}>
        <DialogContent className="sm:max-w-md p-0 gap-0 overflow-hidden">
          <DialogHeader className="px-4 py-3 border-b border-border">
            <DialogTitle className="text-base">Set party location</DialogTitle>
          </DialogHeader>
          <Command className="rounded-none border-0">
            <CommandInput placeholder="Search locations…" />
            <CommandList>
              <CommandEmpty>No locations match.</CommandEmpty>
              <CommandGroup heading="Campaign locations">
                {locList.map((l) => (
                  <CommandItem
                    key={l.locationId}
                    value={`${l.name} ${l.locationId}`}
                    onSelect={() => setCurrentMut.mutate(l.locationId)}
                  >
                    <ChevronRight className="h-4 w-4 opacity-50" />
                    <span className="truncate">{l.name}</span>
                    {l.isCurrentPartyLocation ? (
                      <span className="ml-auto text-[10px] uppercase text-primary font-medium">
                        current
                      </span>
                    ) : null}
                  </CommandItem>
                ))}
              </CommandGroup>
            </CommandList>
          </Command>
        </DialogContent>
      </Dialog>

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Create location</DialogTitle>
          </DialogHeader>
          <Input
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="Name (e.g. Yawning Portal taproom)"
            className="mt-2"
          />
          <DialogFooter className="gap-2 sm:gap-0">
            <Button type="button" variant="outline" onClick={() => setCreateOpen(false)}>
              Cancel
            </Button>
            <Button
              type="button"
              disabled={!newName.trim() || createMut.isPending}
              onClick={() => createMut.mutate(newName.trim())}
            >
              Create &amp; set current
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
