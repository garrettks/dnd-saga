'use client';

import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { characters } from '@/lib/api';
import type { CharacterDetail, CharacterPatch } from '@/lib/api';
import { queryKeys } from '@/lib/queryClient';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Trash2 } from 'lucide-react';

const TRAIT_SOURCES = ['class', 'subclass', 'race', 'feat', 'background'] as const;
type TraitSource = (typeof TRAIT_SOURCES)[number];
const RECHARGE_OPTIONS = ['short', 'long', 'dawn'] as const;
type Recharge = (typeof RECHARGE_OPTIONS)[number];

interface TraitDraft {
  source: TraitSource;
  name: string;
  description: string;
}

interface FeatureDraft {
  name: string;
  usesMax: number;
  rechargeOn: Recharge;
}

function slugify(name: string): string {
  return name.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

const sectionTitle = 'text-xs font-semibold text-muted-foreground uppercase tracking-wider';
const selectClass = 'h-8 rounded-md border border-input bg-background px-2 text-sm';

interface Props {
  campaignId: string;
  character: CharacterDetail;
}

export function CompanionTraitsEditor({ campaignId, character }: Props) {
  const queryClient = useQueryClient();
  const characterId = character.characterId;

  const [traits, setTraits] = useState<TraitDraft[]>([]);
  const [features, setFeatures] = useState<FeatureDraft[]>([]);

  useEffect(() => {
    setTraits(
      (character.traits ?? []).map((t) => ({
        source: (TRAIT_SOURCES as readonly string[]).includes(t.source) ? (t.source as TraitSource) : 'class',
        name: t.name,
        description: t.description ?? '',
      })),
    );
    setFeatures(
      (character.features ?? []).map((f) => ({
        name: ((f as unknown as { featureName?: string }).featureName ?? f.name ?? ''),
        usesMax: f.usesMax ?? 0,
        rechargeOn: (RECHARGE_OPTIONS as readonly string[]).includes(f.rechargeOn ?? '')
          ? (f.rechargeOn as Recharge)
          : 'long',
      })),
    );
  }, [character]);

  const mutation = useMutation({
    mutationFn: (payload: CharacterPatch) => characters.update(campaignId, characterId, payload),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: queryKeys.characters.detail(campaignId, characterId),
      });
    },
  });

  function save() {
    const traitsPayload = traits
      .filter((t) => t.name.trim())
      .map((t) => ({
        source: t.source,
        name: t.name.trim(),
        slug: slugify(t.name),
        description: t.description,
      }));
    // Preserve any current uses when a feature name is unchanged; otherwise
    // start a fresh feature at full charges.
    const existingByName = new Map(
      (character.features ?? []).map((f) => [
        ((f as unknown as { featureName?: string }).featureName ?? f.name ?? '').toLowerCase(),
        f,
      ]),
    );
    const featuresPayload = features
      .filter((f) => f.name.trim())
      .map((f) => {
        const prior = existingByName.get(f.name.trim().toLowerCase());
        const usesRemaining =
          prior && prior.usesMax === f.usesMax && prior.usesRemaining != null
            ? prior.usesRemaining
            : f.usesMax;
        return {
          name: f.name.trim(),
          slug: slugify(f.name),
          usesRemaining,
          usesMax: f.usesMax,
          rechargeOn: f.rechargeOn,
        };
      });

    mutation.mutate({ traits: traitsPayload, features: featuresPayload });
  }

  return (
    <div className="rounded-lg border border-border bg-card/40 p-3 space-y-4">
      <div className="flex items-center justify-between">
        <h3 className={sectionTitle}>Edit Features & Traits</h3>
        <Button size="sm" className="h-7 px-3 text-xs" onClick={save} disabled={mutation.isPending}>
          {mutation.isPending ? 'Saving…' : 'Save'}
        </Button>
      </div>

      {/* Traits */}
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <p className="text-xs font-medium text-foreground">Traits & Features (descriptive)</p>
          <Button
            variant="ghost"
            size="sm"
            className="h-6 px-2 text-xs"
            onClick={() => setTraits([...traits, { source: 'class', name: '', description: '' }])}
          >
            Add
          </Button>
        </div>
        {traits.map((t, idx) => (
          <div key={idx} className="rounded-md border border-border p-2 space-y-1.5">
            <div className="flex items-center gap-2">
              <select
                className={selectClass}
                value={t.source}
                onChange={(e) => {
                  const next = [...traits];
                  next[idx] = { ...t, source: e.target.value as TraitSource };
                  setTraits(next);
                }}
              >
                {TRAIT_SOURCES.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
              <Input
                className="h-8 text-sm flex-1"
                placeholder="Feature name"
                value={t.name}
                onChange={(e) => {
                  const next = [...traits];
                  next[idx] = { ...t, name: e.target.value };
                  setTraits(next);
                }}
              />
              <Button
                variant="ghost"
                size="sm"
                className="h-8 w-8 p-0 text-destructive hover:text-destructive"
                onClick={() => setTraits(traits.filter((_, i) => i !== idx))}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </Button>
            </div>
            <textarea
              className="w-full min-h-16 rounded-md border border-input bg-background px-2 py-1.5 text-xs"
              placeholder="Description"
              value={t.description}
              onChange={(e) => {
                const next = [...traits];
                next[idx] = { ...t, description: e.target.value };
                setTraits(next);
              }}
            />
          </div>
        ))}
      </div>

      {/* Limited-use features */}
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <p className="text-xs font-medium text-foreground">Limited-Use Features (charges)</p>
          <Button
            variant="ghost"
            size="sm"
            className="h-6 px-2 text-xs"
            onClick={() => setFeatures([...features, { name: '', usesMax: 1, rechargeOn: 'long' }])}
          >
            Add
          </Button>
        </div>
        {features.map((f, idx) => (
          <div key={idx} className="flex items-center gap-2">
            <Input
              className="h-8 text-sm flex-1"
              placeholder="Feature name"
              value={f.name}
              onChange={(e) => {
                const next = [...features];
                next[idx] = { ...f, name: e.target.value };
                setFeatures(next);
              }}
            />
            <div className="flex items-center gap-1">
              <label className="text-[10px] text-muted-foreground">Uses</label>
              <Input
                type="number"
                min={0}
                className="h-8 w-16 text-sm text-center px-1"
                value={f.usesMax}
                onChange={(e) => {
                  const next = [...features];
                  next[idx] = { ...f, usesMax: parseInt(e.target.value, 10) || 0 };
                  setFeatures(next);
                }}
              />
            </div>
            <select
              className={selectClass}
              value={f.rechargeOn}
              onChange={(e) => {
                const next = [...features];
                next[idx] = { ...f, rechargeOn: e.target.value as Recharge };
                setFeatures(next);
              }}
            >
              {RECHARGE_OPTIONS.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
            <Button
              variant="ghost"
              size="sm"
              className="h-8 w-8 p-0 text-destructive hover:text-destructive"
              onClick={() => setFeatures(features.filter((_, i) => i !== idx))}
            >
              <Trash2 className="h-3.5 w-3.5" />
            </Button>
          </div>
        ))}
      </div>
    </div>
  );
}
