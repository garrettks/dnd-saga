'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BookOpen, Eye, EyeOff, Plus } from 'lucide-react';
import { locationDetails, locations, quests } from '@/lib/api';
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
import { cn } from '@/lib/utils';
import type { LocationDetailRow } from '@/lib/api';
import { RunCheckDialog } from '@/components/campaign/RunCheckDialog';

const SKILLS = [
  'perception',
  'investigation',
  'arcana',
  'history',
  'nature',
  'religion',
  'insight',
  'medicine',
  'survival',
  'other',
] as const;

interface Props {
  campaignId: string;
  sessionId: string | null;
  className?: string;
}

export function LocationDetailsPanel({ campaignId, sessionId, className }: Props) {
  const qc = useQueryClient();
  const { data: locList = [] } = useQuery({
    queryKey: queryKeys.locations.list(campaignId),
    queryFn: () => locations.list(campaignId),
  });
  const current = locList.find((l) => l.isCurrentPartyLocation) ?? null;

  const { data: details = [], isLoading } = useQuery({
    queryKey: current
      ? queryKeys.locationDetails.list(campaignId, current.locationId)
      : ['locationDetails', campaignId, 'none'],
    queryFn: () => locationDetails.list(campaignId, current!.locationId),
    enabled: !!current,
  });

  const { data: questList = [] } = useQuery({
    queryKey: queryKeys.quests.list(campaignId),
    queryFn: () => quests.list(campaignId),
  });

  const [authorOpen, setAuthorOpen] = useState(false);
  const [form, setForm] = useState({
    name: '',
    visibleSummary: '',
    hiddenDescription: '',
    skill: 'perception' as (typeof SKILLS)[number],
    dc: '' as string,
    questId: '' as string,
  });

  const [runDetail, setRunDetail] = useState<LocationDetailRow | null>(null);

  const createMut = useMutation({
    mutationFn: () =>
      locationDetails.create(campaignId, current!.locationId, {
        name: form.name.trim(),
        visibleSummary: form.visibleSummary.trim() || undefined,
        hiddenDescription: form.hiddenDescription.trim() || undefined,
        skill: form.skill,
        dc: form.dc ? Number(form.dc) : null,
        questId: form.questId || null,
      }),
    onSuccess: () => {
      qc.invalidateQueries({
        queryKey: queryKeys.locationDetails.list(campaignId, current!.locationId),
      });
      qc.invalidateQueries({ queryKey: queryKeys.timeline.list(campaignId) });
      setAuthorOpen(false);
      setForm({
        name: '',
        visibleSummary: '',
        hiddenDescription: '',
        skill: 'perception',
        dc: '',
        questId: '',
      });
    },
  });

  const revealMut = useMutation({
    mutationFn: (detailId: string) =>
      locationDetails.reveal(campaignId, current!.locationId, detailId),
    onSuccess: () => {
      qc.invalidateQueries({
        queryKey: queryKeys.locationDetails.list(campaignId, current!.locationId),
      });
      qc.invalidateQueries({ queryKey: queryKeys.timeline.list(campaignId) });
    },
  });

  if (!current) {
    return (
      <div className={cn('rounded-lg border border-dashed border-border p-4 text-sm text-muted-foreground', className)}>
        Set a current location to author details.
      </div>
    );
  }

  return (
    <div className={cn('rounded-lg border border-border bg-card p-4 space-y-3', className)}>
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <BookOpen className="h-4 w-4 text-amber-500" />
          <p className="text-sm font-semibold">Location details</p>
        </div>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          className="h-8 text-xs"
          onClick={() => setAuthorOpen(true)}
        >
          <Plus className="h-3.5 w-3.5 mr-1" />
          Add detail
        </Button>
      </div>

      <p className="text-xs text-muted-foreground">
        Visible summaries are always shown to players; hidden text gates behind checks or direct reveal.
      </p>

      {isLoading ? (
        <p className="text-xs text-muted-foreground">Loading…</p>
      ) : details.length === 0 ? (
        <p className="text-xs text-muted-foreground italic">No authored details yet.</p>
      ) : (
        <ul className="space-y-2">
          {details.map((d) => (
            <li
              key={d.detailId}
              className="rounded-md border border-border/80 bg-background/40 px-3 py-2 space-y-1.5"
            >
              <div className="flex items-start justify-between gap-2">
                <p className="text-sm font-medium leading-snug">{d.name}</p>
                {d.revealed ? (
                  <Badge variant="secondary" className="shrink-0 text-[10px] gap-1">
                    <Eye className="h-3 w-3" />
                    Revealed
                  </Badge>
                ) : (
                  <Badge variant="outline" className="shrink-0 text-[10px] gap-1">
                    <EyeOff className="h-3 w-3" />
                    Hidden
                  </Badge>
                )}
              </div>
              {d.visibleSummary ? (
                <p className="text-xs text-muted-foreground">{d.visibleSummary}</p>
              ) : null}
              <div className="flex flex-wrap gap-1.5 pt-1">
                {d.skill ? (
                  <Badge variant="outline" className="text-[10px] capitalize">
                    {d.skill}
                  </Badge>
                ) : null}
                {d.dc != null ? (
                  <Badge variant="outline" className="text-[10px]">
                    DC {d.dc}
                  </Badge>
                ) : null}
              </div>
              <div className="flex flex-wrap gap-2 pt-1">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-7 text-xs"
                  onClick={() => setRunDetail(d)}
                >
                  Run check
                </Button>
                {!d.revealed ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-7 text-xs"
                    onClick={() => revealMut.mutate(d.detailId)}
                    disabled={revealMut.isPending}
                  >
                    Reveal without check
                  </Button>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}

      <Dialog open={authorOpen} onOpenChange={setAuthorOpen}>
        <DialogContent className="sm:max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Author location detail</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 pt-1">
            <div>
              <label className="text-xs font-medium text-muted-foreground">Name</label>
              <Input
                value={form.name}
                onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                className="mt-1"
                placeholder="Mounted bear head"
              />
            </div>
            <div>
              <label className="text-xs font-medium text-muted-foreground">Visible summary</label>
              <textarea
                value={form.visibleSummary}
                onChange={(e) => setForm((f) => ({ ...f, visibleSummary: e.target.value }))}
                className="mt-1 w-full min-h-[64px] rounded-md border border-input bg-background px-3 py-2 text-sm"
                placeholder="What everyone notices at a glance"
              />
            </div>
            <div>
              <label className="text-xs font-medium text-muted-foreground">Hidden description</label>
              <textarea
                value={form.hiddenDescription}
                onChange={(e) => setForm((f) => ({ ...f, hiddenDescription: e.target.value }))}
                className="mt-1 w-full min-h-[80px] rounded-md border border-input bg-background px-3 py-2 text-sm"
                placeholder="Secret information after reveal"
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="text-xs font-medium text-muted-foreground">Skill</label>
                <select
                  value={form.skill}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, skill: e.target.value as (typeof SKILLS)[number] }))
                  }
                  className="mt-1 w-full h-9 rounded-md border border-input bg-background px-2 text-sm"
                >
                  {SKILLS.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-xs font-medium text-muted-foreground">DC</label>
                <Input
                  value={form.dc}
                  onChange={(e) => setForm((f) => ({ ...f, dc: e.target.value }))}
                  className="mt-1"
                  inputMode="numeric"
                  placeholder="15"
                />
              </div>
            </div>
            <div>
              <label className="text-xs font-medium text-muted-foreground">
                Quest hook (optional)
              </label>
              <select
                value={form.questId}
                onChange={(e) => setForm((f) => ({ ...f, questId: e.target.value }))}
                className="mt-1 w-full h-9 rounded-md border border-input bg-background px-2 text-sm"
              >
                <option value="">None</option>
                {questList.map((q) => (
                  <option key={q.questId} value={q.questId}>
                    {q.title}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setAuthorOpen(false)}>
              Cancel
            </Button>
            <Button
              type="button"
              disabled={!form.name.trim() || createMut.isPending}
              onClick={() => createMut.mutate()}
            >
              Save detail
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {runDetail && current ? (
        <RunCheckDialog
          campaignId={campaignId}
          sessionId={sessionId}
          locationId={current.locationId}
          initialRequestId={null}
          initialDetail={runDetail}
          open={!!runDetail}
          onOpenChange={(o) => {
            if (!o) setRunDetail(null);
          }}
        />
      ) : null}
    </div>
  );
}
