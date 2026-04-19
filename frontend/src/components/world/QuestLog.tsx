'use client';

import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { quests } from '@/lib/api';
import type { Quest } from '@/lib/api';
import { queryKeys } from '@/lib/queryClient';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { EntityDrawer } from '@/components/timeline/EntityDrawer';
import { Scroll, ChevronDown, ChevronRight, Plus } from 'lucide-react';

interface Props {
  campaignId: string;
  isDM: boolean;
}

interface AddQuestForm {
  title: string;
  description: string;
}

function questStatusVariant(status: string): 'default' | 'secondary' | 'destructive' {
  if (status === 'completed') return 'default';
  if (status === 'failed') return 'destructive';
  return 'secondary';
}

function QuestRow({
  quest,
  onSelect,
}: {
  quest: Quest;
  onSelect: (id: string) => void;
}) {
  const hasObjectives = quest.objectiveCount > 0;

  return (
    <button
      onClick={() => onSelect(quest.questId)}
      className="w-full flex items-center gap-3 p-3 bg-card hover:bg-card/80 transition-colors text-left"
    >
      <Scroll className="h-4 w-4 text-muted-foreground shrink-0" />
      <div className="flex-1 min-w-0">
        <p className="text-sm font-medium truncate">{quest.title}</p>
        {hasObjectives && (
          <p className="text-xs text-muted-foreground mt-0.5">
            {quest.completedObjectiveCount}/{quest.objectiveCount} objectives
          </p>
        )}
      </div>
      <Badge variant={questStatusVariant(quest.status)} className="shrink-0 text-xs">
        {quest.status}
      </Badge>
    </button>
  );
}

interface SectionProps {
  title: string;
  quests: Quest[];
  onSelect: (id: string) => void;
  defaultExpanded?: boolean;
}

function QuestSection({ title, quests: questGroup, onSelect, defaultExpanded = true }: SectionProps) {
  const [expanded, setExpanded] = useState(defaultExpanded);

  if (questGroup.length === 0) return null;

  return (
    <div className="space-y-1">
      <button
        onClick={() => setExpanded((v) => !v)}
        className="flex items-center gap-2 w-full text-left px-1 py-1"
      >
        <span className="text-muted-foreground">
          {expanded ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
        </span>
        <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          {title}
        </span>
        <span className="text-xs text-muted-foreground">({questGroup.length})</span>
      </button>
      {expanded && (
        <div className="rounded-lg border border-border overflow-hidden divide-y divide-border">
          {questGroup.map((q) => (
            <QuestRow key={q.questId} quest={q} onSelect={onSelect} />
          ))}
        </div>
      )}
    </div>
  );
}

export function QuestLog({ campaignId, isDM }: Props) {
  const queryClient = useQueryClient();
  const [drawerQuestId, setDrawerQuestId] = useState<string | null>(null);
  const [showAddDialog, setShowAddDialog] = useState(false);
  const [form, setForm] = useState<AddQuestForm>({ title: '', description: '' });
  const [submitting, setSubmitting] = useState(false);

  const { data: questList, isLoading, isError } = useQuery({
    queryKey: queryKeys.quests.list(campaignId),
    queryFn: () => quests.list(campaignId),
  });

  async function handleAddQuest() {
    if (!form.title.trim()) return;
    setSubmitting(true);
    try {
      await quests.create(campaignId, {
        title: form.title.trim(),
        description: form.description.trim() || undefined,
      });
      await queryClient.invalidateQueries({ queryKey: queryKeys.quests.list(campaignId) });
      setShowAddDialog(false);
      setForm({ title: '', description: '' });
    } finally {
      setSubmitting(false);
    }
  }

  if (isLoading) {
    return (
      <div className="space-y-3">
        <Skeleton className="h-12 w-full" />
        <Skeleton className="h-12 w-full" />
        <Skeleton className="h-12 w-3/4" />
      </div>
    );
  }

  if (isError) {
    return <p className="text-destructive text-sm">Failed to load quests.</p>;
  }

  const all = questList ?? [];
  const active = all.filter((q) => q.status === 'active');
  const completed = all.filter((q) => q.status === 'completed');
  const failed = all.filter((q) => q.status === 'failed');
  const other = all.filter((q) => !['active', 'completed', 'failed'].includes(q.status));

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <p className="text-sm font-medium text-muted-foreground">{all.length} quests</p>
        {isDM && (
          <Button size="sm" variant="outline" onClick={() => setShowAddDialog(true)}>
            <Plus className="h-4 w-4 mr-1" />
            Add Quest
          </Button>
        )}
      </div>

      {all.length === 0 && (
        <p className="text-sm text-muted-foreground">No quests yet.</p>
      )}

      <QuestSection title="Active" quests={active} onSelect={setDrawerQuestId} defaultExpanded={true} />
      <QuestSection title="Completed" quests={completed} onSelect={setDrawerQuestId} defaultExpanded={false} />
      <QuestSection title="Failed" quests={failed} onSelect={setDrawerQuestId} defaultExpanded={false} />
      {other.length > 0 && (
        <QuestSection title="Other" quests={other} onSelect={setDrawerQuestId} defaultExpanded={true} />
      )}

      {drawerQuestId && (
        <EntityDrawer
          campaignId={campaignId}
          root={
            drawerQuestId
              ? { entityType: 'quest', entityId: drawerQuestId, label: null }
              : null
          }
          open={!!drawerQuestId}
          onClose={() => setDrawerQuestId(null)}
          isDM={isDM}
        />
      )}

      <Dialog open={showAddDialog} onOpenChange={setShowAddDialog}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add Quest</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div>
              <label className="text-sm font-medium mb-1 block">Title</label>
              <Input
                placeholder="Quest title"
                value={form.title}
                onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))}
              />
            </div>
            <div>
              <label className="text-sm font-medium mb-1 block">Description (optional)</label>
              <Input
                placeholder="Quest description"
                value={form.description}
                onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowAddDialog(false)}>
              Cancel
            </Button>
            <Button onClick={handleAddQuest} disabled={submitting || !form.title.trim()}>
              {submitting ? 'Adding…' : 'Add Quest'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
