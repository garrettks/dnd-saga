'use client';

import { useState } from 'react';
import { CheckCircle, Lock, Loader2, MapPin, User, Eye } from 'lucide-react';
import { dmAi, type WorldBuildProposal } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

interface Props {
  proposal: WorldBuildProposal;
  campaignId: string;
  onCreated: (result: { id: string; name: string }) => void;
  onKeepGoing: () => void;
  disabled?: boolean;
}

const KIND_LABEL: Record<WorldBuildProposal['kind'], string> = {
  location: 'New Location',
  npc: 'New NPC',
  location_detail: 'New Location Detail',
};

const KIND_ICON: Record<WorldBuildProposal['kind'], React.FC<{ className?: string }>> = {
  location: ({ className }) => <MapPin className={className} />,
  npc: ({ className }) => <User className={className} />,
  location_detail: ({ className }) => <Eye className={className} />,
};

interface FieldRow {
  label: string;
  value: string;
  dmOnly?: boolean;
}

function extractFields(proposal: WorldBuildProposal): FieldRow[] {
  const pl = proposal.payload;
  const rows: FieldRow[] = [];

  const str = (v: unknown): string | null =>
    typeof v === 'string' && v.trim().length > 0 ? v.trim() : null;

  if (proposal.kind === 'location') {
    const name = str(pl.name);
    if (name) rows.push({ label: 'Name', value: name });
    const desc = str(pl.description);
    if (desc) rows.push({ label: 'Description', value: desc });
    const notes = str(pl.notes);
    if (notes) rows.push({ label: 'Notes', value: notes });
    const dmNotes = str(pl.dmNotes);
    if (dmNotes) rows.push({ label: 'DM Notes', value: dmNotes, dmOnly: true });
    const parentId = str(pl.parentLocationId);
    if (parentId) rows.push({ label: 'Parent Location', value: parentId.slice(0, 8) + '…' });
    if (pl.showInWorldRoster === true) rows.push({ label: 'World Roster', value: 'Visible to players' });
  }

  if (proposal.kind === 'npc') {
    const name = str(pl.name);
    if (name) rows.push({ label: 'Name', value: name });
    const desc = str(pl.description);
    if (desc) rows.push({ label: 'Description', value: desc });
    const notes = str(pl.notes);
    if (notes) rows.push({ label: 'Notes', value: notes });
    const dmNotes = str(pl.dmNotes);
    if (dmNotes) rows.push({ label: 'DM Notes', value: dmNotes, dmOnly: true });
    const locId = str(pl.locationId);
    if (locId) rows.push({ label: 'Location', value: locId.slice(0, 8) + '…' });
    if (pl.travelsWithParty === true) rows.push({ label: 'Travels With Party', value: 'Yes' });
    if (pl.showInWorldRoster === true && pl.travelsWithParty !== true)
      rows.push({ label: 'World Roster', value: 'Visible to players' });
  }

  if (proposal.kind === 'location_detail') {
    const name = str(pl.name);
    if (name) rows.push({ label: 'Name', value: name });
    const locId = str(pl.locationId);
    if (locId) rows.push({ label: 'Location', value: locId.slice(0, 8) + '…' });
    const visible = str(pl.visibleSummary);
    if (visible) rows.push({ label: 'Visible (no check)', value: visible });
    const hidden = str(pl.hiddenDescription);
    if (hidden) rows.push({ label: 'Hidden (on check)', value: hidden });
    const skill = str(pl.skill);
    if (skill) rows.push({ label: 'Skill', value: skill.charAt(0).toUpperCase() + skill.slice(1) });
    if (typeof pl.dc === 'number') rows.push({ label: 'DC', value: String(pl.dc) });
  }

  return rows;
}

export function WorldBuilderEntityCard({ proposal, campaignId, onCreated, onKeepGoing, disabled }: Props) {
  const [state, setState] = useState<'idle' | 'loading' | 'created'>('idle');
  const [error, setError] = useState<string | null>(null);
  const [createdName, setCreatedName] = useState<string | null>(null);

  const Icon = KIND_ICON[proposal.kind];
  const fields = extractFields(proposal);
  const label = KIND_LABEL[proposal.kind];
  const name = typeof proposal.payload.name === 'string' ? proposal.payload.name : label;

  async function handleCreate() {
    setState('loading');
    setError(null);
    try {
      const result = await dmAi.worldBuildApply(campaignId, proposal.kind, proposal.payload);
      setCreatedName(result.name);
      setState('created');
      onCreated(result);
    } catch (err) {
      setState('idle');
      setError(err instanceof Error ? err.message : 'Failed to create entity');
    }
  }

  if (state === 'created') {
    return (
      <div className="mt-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2.5 flex items-center gap-2 text-sm text-emerald-700 dark:text-emerald-400">
        <CheckCircle className="h-4 w-4 shrink-0" />
        <span><strong>{createdName}</strong> created successfully.</span>
      </div>
    );
  }

  return (
    <div className="mt-2 rounded-lg border bg-muted/30 overflow-hidden">
      <div className="flex items-center gap-2 px-3 py-2 bg-muted/50 border-b">
        <Icon className="h-3.5 w-3.5 text-muted-foreground" />
        <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">{label}</span>
        <span className="ml-1 text-xs font-medium text-foreground">{name}</span>
      </div>

      <div className="px-3 py-2 space-y-1.5">
        {fields.map((f) => (
          <div key={f.label} className="flex items-start gap-2 text-xs">
            <span className={cn(
              'shrink-0 w-28 text-muted-foreground font-medium flex items-center gap-1',
            )}>
              {f.dmOnly && <Lock className="h-3 w-3" />}
              {f.label}
            </span>
            <span className="text-foreground/80 leading-relaxed">{f.value}</span>
          </div>
        ))}
      </div>

      {error && (
        <div className="px-3 pb-2 text-xs text-destructive">{error}</div>
      )}

      <div className="px-3 pb-3 flex gap-2">
        <Button
          size="sm"
          className="h-7 text-xs"
          onClick={handleCreate}
          disabled={state === 'loading' || disabled}
        >
          {state === 'loading' ? (
            <><Loader2 className="h-3 w-3 mr-1.5 animate-spin" />Creating…</>
          ) : (
            'Create it'
          )}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          className="h-7 text-xs"
          onClick={onKeepGoing}
          disabled={state === 'loading' || disabled}
        >
          Keep adding details
        </Button>
      </div>
    </div>
  );
}
