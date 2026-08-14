'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BookOpen, Eye, EyeOff, Plus, Trash2 } from 'lucide-react';
import { locationDetails, quests } from '@/lib/api';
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
  locationId: string;
  sessionId: string | null;
  isDM: boolean;
}

export function LocationDetailsSection({ campaignId, locationId, sessionId, isDM }: Props) {
  const qc = useQueryClient();

  const { data: details = [], isLoading } = useQuery({
    queryKey: queryKeys.locationDetails.list(campaignId, locationId),
    queryFn: () => locationDetails.list(campaignId, locationId),
  });

  const { data: questList = [] } = useQuery({
    queryKey: queryKeys.quests.list(campaignId),
    queryFn: () => quests.list(campaignId),
    enabled: isDM,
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
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const createMut = useMutation({
    mutationFn: () =>
      locationDetails.create(campaignId, locationId, {
        name: form.name.trim(),
        visibleSummary: form.visibleSummary.trim() || undefined,
        hiddenDescription: form.hiddenDescription.trim() || undefined,
        skill: form.skill,
        dc: form.dc ? Number(form.dc) : null,
        questId: form.questId || null,
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: queryKeys.locationDetails.list(campaignId, locationId) });
      qc.invalidateQueries({ queryKey: queryKeys.timeline.list(campaignId) });
      setAuthorOpen(false);
      setForm({ name: '', visibleSummary: '', hiddenDescription: '', skill: 'perception', dc: '', questId: '' });
    },
  });

  const revealMut = useMutation({
    mutationFn: (detailId: string) => locationDetails.reveal(campaignId, locationId, detailId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: queryKeys.locationDetails.list(campaignId, locationId) });
      qc.invalidateQueries({ queryKey: queryKeys.timeline.list(campaignId) });
    },
  });

  const deleteMut = useMutation({
    mutationFn: (detailId: string) => locationDetails.delete(campaignId, locationId, detailId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: queryKeys.locationDetails.list(campaignId, locationId) });
      qc.invalidateQueries({ queryKey: queryKeys.timeline.list(campaignId) });
      setConfirmDeleteId(null);
    },
  });

  const hideMut = useMutation({
    mutationFn: (detailId: string) =>
      locationDetails.update(campaignId, locationId, detailId, { revealed: false }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: queryKeys.locationDetails.list(campaignId, locationId) });
      qc.invalidateQueries({ queryKey: queryKeys.timeline.list(campaignId) });
    },
  });

  const visibleDetails = isDM ? details : details.filter((d) => d.revealed);

  if (isLoading) {
    return <p className="text-xs text-muted-foreground">Loading details…</p>;
  }

  if (!isDM && visibleDetails.length === 0) {
    return null;
  }

  return (
    <div className="border-t border-border pt-4 mt-4 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <BookOpen className="h-4 w-4 text-amber-500" />
          <p className="text-sm font-semibold">Location details</p>
        </div>
        {isDM && (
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
        )}
      </div>

      {isDM && (
        <p className="text-xs text-muted-foreground">
          Visible summaries are always shown to players; hidden text gates behind checks or direct reveal.
        </p>
      )}

      {visibleDetails.length === 0 ? (
        <p className="text-xs text-muted-foreground italic">No authored details yet.</p>
      ) : (
        <ul className="space-y-2">
          {visibleDetails.map((d) => (
            <li
              key={d.detailId}
              className="rounded-md border border-border/80 bg-background/40 px-3 py-2 space-y-1.5"
            >
              <div className="flex items-start justify-between gap-2">
                <p className="text-sm font-medium leading-snug">{d.name}</p>
                {isDM && (
                  d.revealed ? (
                    <Badge variant="secondary" className="shrink-0 text-[10px] gap-1">
                      <Eye className="h-3 w-3" />
                      Revealed
                    </Badge>
                  ) : (
                    <Badge variant="outline" className="shrink-0 text-[10px] gap-1">
                      <EyeOff className="h-3 w-3" />
                      Hidden
                    </Badge>
                  )
                )}
              </div>
              {d.visibleSummary && (
                <p className="text-xs text-muted-foreground">{d.visibleSummary}</p>
              )}
              {d.revealed && d.hiddenDescription && (
                <p className="text-xs text-foreground/80">{d.hiddenDescription}</p>
              )}
              {isDM && (
                <div className="flex flex-wrap gap-1.5 pt-0.5">
                  {d.skill && (
                    <Badge variant="outline" className="text-[10px] capitalize">{d.skill}</Badge>
                  )}
                  {d.dc != null && (
                    <Badge variant="outline" className="text-[10px]">DC {d.dc}</Badge>
                  )}
                </div>
              )}
              {isDM && (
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
                  ) : (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-7 text-xs text-muted-foreground"
                      onClick={() => hideMut.mutate(d.detailId)}
                      disabled={hideMut.isPending}
                    >
                      Hide from players
                    </Button>
                  )}
                  {confirmDeleteId === d.detailId ? (
                    <>
                      <Button
                        type="button"
                        variant="destructive"
                        size="sm"
                        className="h-7 text-xs"
                        onClick={() => deleteMut.mutate(d.detailId)}
                        disabled={deleteMut.isPending}
                      >
                        {deleteMut.isPending ? 'Deleting…' : 'Confirm delete'}
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-7 text-xs"
                        onClick={() => setConfirmDeleteId(null)}
                      >
                        Cancel
                      </Button>
                    </>
                  ) : (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-7 text-xs text-muted-foreground hover:text-destructive"
                      onClick={() => setConfirmDeleteId(d.detailId)}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      {isDM && (
        <Dialog open={authorOpen} onOpenChange={setAuthorOpen}>
          <DialogContent className="sm:max-w-lg max-h-[90dvh] overflow-y-auto">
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
                    onChange={(e) => setForm((f) => ({ ...f, skill: e.target.value as (typeof SKILLS)[number] }))}
                    className="mt-1 w-full h-9 rounded-md border border-input bg-background px-2 text-sm"
                  >
                    {SKILLS.map((s) => (
                      <option key={s} value={s}>{s}</option>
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
                <label className="text-xs font-medium text-muted-foreground">Quest hook (optional)</label>
                <select
                  value={form.questId}
                  onChange={(e) => setForm((f) => ({ ...f, questId: e.target.value }))}
                  className="mt-1 w-full h-9 rounded-md border border-input bg-background px-2 text-sm"
                >
                  <option value="">None</option>
                  {questList.map((q) => (
                    <option key={q.questId} value={q.questId}>{q.title}</option>
                  ))}
                </select>
              </div>
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setAuthorOpen(false)}>Cancel</Button>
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
      )}

      {runDetail && (
        <RunCheckDialog
          campaignId={campaignId}
          sessionId={sessionId}
          locationId={locationId}
          initialRequestId={null}
          initialDetail={runDetail}
          open={!!runDetail}
          onOpenChange={(o) => { if (!o) setRunDetail(null); }}
        />
      )}
    </div>
  );
}
