'use client';

import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { skillCheckRequests, locationDetails, party } from '@/lib/api';
import { queryKeys } from '@/lib/queryClient';
import { Button } from '@/components/ui/button';

interface Props {
  campaignId: string;
  requestId: string;
  locationId: string;
  onDone: () => void;
}

export function CompileRevealView({ campaignId, requestId, locationId, onDone }: Props) {
  const qc = useQueryClient();
  const { data: passives = [] } = useQuery({
    queryKey: queryKeys.party.passives(campaignId),
    queryFn: () => party.passives(campaignId),
  });

  const { data: details = [] } = useQuery({
    queryKey: queryKeys.locationDetails.list(campaignId, locationId),
    queryFn: () => locationDetails.list(campaignId, locationId),
  });

  const unrevealed = useMemo(
    () => details.filter((d) => !d.revealed),
    [details]
  );

  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [narration, setNarration] = useState('');
  const [inspiration, setInspiration] = useState<Record<string, boolean>>({});

  const toggle = (id: string) => {
    setSelected((s) => ({ ...s, [id]: !s[id] }));
  };

  const toggleInsp = (characterId: string) => {
    setInspiration((s) => ({ ...s, [characterId]: !s[characterId] }));
  };

  const compileMut = useMutation({
    mutationFn: () =>
      skillCheckRequests.compileReveal(campaignId, requestId, {
        revealDetailIds: Object.entries(selected)
          .filter(([, v]) => v)
          .map(([id]) => id),
        narration: narration.trim() || undefined,
        grantInspirationCharacterIds: passives
          .filter((p) => inspiration[p.characterId])
          .map((p) => p.characterId),
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: queryKeys.locationDetails.list(campaignId, locationId) });
      qc.invalidateQueries({ queryKey: queryKeys.skillCheckRequests.list(campaignId) });
      qc.invalidateQueries({ queryKey: queryKeys.timeline.list(campaignId) });
      onDone();
    },
  });

  return (
    <div className="space-y-4">
      <div>
        <p className="text-sm font-medium">Compile reveal</p>
        <p className="text-xs text-muted-foreground mt-1">
          Choose hidden details to reveal, add a one-line narration, and optionally grant inspiration.
        </p>
      </div>

      {unrevealed.length === 0 ? (
        <p className="text-xs text-muted-foreground">No unrevealed details at this location.</p>
      ) : (
        <ul className="space-y-2 max-h-48 overflow-y-auto pr-1">
          {unrevealed.map((d) => (
            <li key={d.detailId} className="flex items-start gap-2">
              <input
                type="checkbox"
                checked={!!selected[d.detailId]}
                onChange={() => toggle(d.detailId)}
                className="mt-1"
              />
              <div>
                <p className="text-sm font-medium">{d.name}</p>
                {d.visibleSummary ? (
                  <p className="text-xs text-muted-foreground">{d.visibleSummary}</p>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}

      <div>
        <label className="text-xs font-medium text-muted-foreground">Narration (optional)</label>
        <textarea
          value={narration}
          onChange={(e) => setNarration(e.target.value)}
          className="mt-1 w-full min-h-[72px] rounded-md border border-input bg-background px-3 py-2 text-sm"
          placeholder="You spot a faint glimmer…"
        />
      </div>

      <div>
        <p className="text-xs font-medium text-muted-foreground mb-2">Grant inspiration</p>
        <div className="flex flex-wrap gap-2">
          {passives.map((p) => (
            <button
              key={p.characterId}
              type="button"
              onClick={() => toggleInsp(p.characterId)}
              className="inline-flex items-center gap-1 rounded-full border px-2 py-1 text-xs transition-colors border-border hover:bg-accent"
            >
              <span
                className={
                  inspiration[p.characterId] ? 'text-amber-500' : 'text-muted-foreground opacity-40'
                }
              >
                ★
              </span>
              {p.name}
            </button>
          ))}
        </div>
      </div>

      <Button
        type="button"
        className="w-full"
        disabled={compileMut.isPending}
        onClick={() => compileMut.mutate()}
      >
        Apply reveals &amp; close request
      </Button>
    </div>
  );
}
