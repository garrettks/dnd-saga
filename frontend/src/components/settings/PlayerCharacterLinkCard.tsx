'use client';

import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { auth, members } from '@/lib/api';
import { queryClient, queryKeys } from '@/lib/queryClient';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';

interface PlayerCharacterLinkCardProps {
  campaignId: string;
}

const NO_IMPORT = '';

export function PlayerCharacterLinkCard({ campaignId }: PlayerCharacterLinkCardProps) {
  const [url, setUrl] = useState('');
  const [importFromCharacterId, setImportFromCharacterId] = useState<string>(NO_IMPORT);

  // Pre-fetch the player's other characters so the import picker is populated
  // the moment the link card mounts. Excluding the current campaign keeps the
  // list focused on actually-importable sources.
  const importableQuery = useQuery({
    queryKey: ['auth', 'importable-characters', { excludeCampaignId: campaignId }],
    queryFn: () => auth.importableCharacters(campaignId),
    staleTime: 60_000,
  });
  const importable = importableQuery.data ?? [];
  const importableWithProgress = importable.filter((c) => c.itemCount > 0 || (c.gp ?? 0) > 0);

  const mutation = useMutation({
    mutationFn: async () => {
      const trimmed = url.trim();
      if (trimmed) {
        await auth.updateProfile({ defaultDdbUrl: trimmed });
      }
      return members.linkMyCharacter(
        campaignId,
        trimmed || undefined,
        importFromCharacterId ? { importFromCharacterId } : undefined
      );
    },
    onSuccess: (result) => {
      queryClient.invalidateQueries({ queryKey: queryKeys.campaigns.detail(campaignId) });
      queryClient.invalidateQueries({ queryKey: queryKeys.characters.list(campaignId) });
      queryClient.invalidateQueries({ queryKey: ['auth', 'profile'] });
      // The new character may itself become an import source for future links,
      // so refresh the picker.
      queryClient.invalidateQueries({ queryKey: ['auth', 'importable-characters'] });
      // If items came across, the inventory query for the new character is the
      // important one — invalidate the campaign-wide character list which
      // mounts inventory queries lazily.
      if (result.importedItemCount && result.importedItemCount > 0) {
        queryClient.invalidateQueries({
          queryKey: queryKeys.characters.detail(campaignId, result.characterId),
        });
      }
      setImportFromCharacterId(NO_IMPORT);
    },
  });

  return (
    <Card className="w-full max-w-lg p-4 text-left">
      <p className="text-sm font-semibold text-foreground">Link your character from D&D Beyond</p>
      <p className="mt-1 text-xs text-muted-foreground">
        Paste a character URL or leave blank to use your saved profile URL.
      </p>
      <input
        type="url"
        value={url}
        onChange={(e) => setUrl(e.target.value)}
        placeholder="https://www.dndbeyond.com/characters/12345678"
        className="mt-3 w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-ring"
        disabled={mutation.isPending}
      />

      {importableWithProgress.length > 0 && (
        <div className="mt-3">
          <label className="text-xs font-medium text-muted-foreground" htmlFor="import-source">
            Import inventory and gold from a previous campaign (optional)
          </label>
          <select
            id="import-source"
            value={importFromCharacterId}
            onChange={(e) => setImportFromCharacterId(e.target.value)}
            disabled={mutation.isPending}
            className="mt-1 w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-ring"
          >
            <option value={NO_IMPORT}>Start with D&D Beyond gold, empty inventory</option>
            {importableWithProgress.map((c) => (
              <option key={c.characterId} value={c.characterId}>
                {c.name} (Lvl {c.level} {c.class}) — {c.campaignName} · {c.itemCount} item
                {c.itemCount === 1 ? '' : 's'} · {c.gp ?? 0} gp
              </option>
            ))}
          </select>
          <p className="mt-1 text-[11px] text-muted-foreground">
            Items and gold are copied, not moved — your previous character keeps both.
            Even without this picker, gold from your most recent sheet with the same
            D&D Beyond character is carried over automatically.
          </p>
        </div>
      )}

      <Button className="mt-3 w-full" onClick={() => mutation.mutate()} disabled={mutation.isPending}>
        {mutation.isPending ? 'Linking…' : 'Link & Sync Character'}
      </Button>

      {mutation.isError && (
        <p className="mt-2 text-xs text-destructive">
          {mutation.error instanceof Error ? mutation.error.message : 'Failed to link character.'}
        </p>
      )}
      {mutation.isSuccess && mutation.data?.importedItemCount && mutation.data.importedItemCount > 0 && (
        <p className="mt-2 text-xs text-emerald-600">
          Imported {mutation.data.importedItemCount} item
          {mutation.data.importedItemCount === 1 ? '' : 's'} into your new inventory.
        </p>
      )}
    </Card>
  );
}
