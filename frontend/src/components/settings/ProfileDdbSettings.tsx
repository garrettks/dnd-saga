'use client';

import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { auth, members } from '@/lib/api';
import { queryKeys } from '@/lib/queryClient';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { useToast } from '@/hooks/use-toast';
import { RefreshCw } from 'lucide-react';

interface ProfileDdbSettingsProps {
  campaignId?: string;
  syncToCampaign?: boolean;
  hasLinkedCharacter?: boolean;
}

export function ProfileDdbSettings({
  campaignId,
  syncToCampaign = false,
  hasLinkedCharacter = false,
}: ProfileDdbSettingsProps) {
  const queryClient = useQueryClient();
  const { toast } = useToast();

  const { data, isLoading } = useQuery({
    queryKey: ['auth', 'profile'],
    queryFn: () => auth.getProfile(),
  });
  const [url, setUrl] = useState('');

  useEffect(() => {
    if (data) setUrl(data.defaultDdbUrl ?? '');
  }, [data]);

  function validateUrl(candidate: string): boolean {
    try {
      new URL(candidate);
      return true;
    } catch {
      toast({
        title: 'Invalid URL',
        description:
          'Paste the full D&D Beyond character URL, e.g. https://www.dndbeyond.com/characters/12345678',
        variant: 'destructive',
      });
      return false;
    }
  }

  function invalidateCampaignData() {
    if (!campaignId) return;
    void queryClient.invalidateQueries({ queryKey: queryKeys.campaigns.detail(campaignId) });
    void queryClient.invalidateQueries({ queryKey: queryKeys.characters.list(campaignId) });
  }

  // Save profile URL + (optionally) sync the character for the current campaign.
  const saveMutation = useMutation({
    mutationFn: async (nextUrl: string | null) => {
      const profile = await auth.updateProfile({ defaultDdbUrl: nextUrl });
      let linked: { name: string; class: string; level: number } | null = null;
      if (nextUrl && syncToCampaign && campaignId) {
        linked = await members.linkMyCharacter(campaignId, nextUrl);
      }
      return { profile, linked };
    },
    onSuccess: ({ profile, linked }, nextUrl) => {
      queryClient.setQueryData(['auth', 'profile'], profile);
      void queryClient.invalidateQueries({ queryKey: ['auth', 'profile'] });
      void queryClient.invalidateQueries({ queryKey: ['auth', 'me'] });
      invalidateCampaignData();
      if (nextUrl === null) {
        toast({ title: 'Profile URL cleared' });
      } else if (linked) {
        toast({
          title: 'Character synced',
          description: `${linked.name} · Level ${linked.level} ${linked.class}`,
        });
      } else {
        toast({ title: 'Profile URL saved' });
      }
    },
    onError: (err) => {
      toast({
        title: 'Failed to save profile URL',
        description: err instanceof Error ? err.message : 'Please try again.',
        variant: 'destructive',
      });
    },
  });

  // Explicit re-sync using the currently saved profile URL.
  const syncMutation = useMutation({
    mutationFn: async () => {
      if (!campaignId) throw new Error('Missing campaign context.');
      return members.linkMyCharacter(campaignId);
    },
    onSuccess: (linked) => {
      invalidateCampaignData();
      toast({
        title: 'Character synced',
        description: `${linked.name} · Level ${linked.level} ${linked.class}`,
      });
    },
    onError: (err) => {
      toast({
        title: 'Sync failed',
        description:
          err instanceof Error ? err.message : 'Could not sync from D&D Beyond. Please try again.',
        variant: 'destructive',
      });
    },
  });

  function save() {
    const trimmed = url.trim();
    if (!trimmed) {
      saveMutation.mutate(null);
      return;
    }
    if (!validateUrl(trimmed)) return;
    saveMutation.mutate(trimmed);
  }

  const savedUrl = data?.defaultDdbUrl ?? '';
  const isDirty = url.trim() !== savedUrl;
  const pending = saveMutation.isPending || syncMutation.isPending;
  const saveLabel = syncToCampaign && url.trim() ? 'Save & Sync' : 'Save URL';
  const savingLabel = syncToCampaign && url.trim() ? 'Syncing…' : 'Saving…';

  return (
    <Card className="p-4">
      <p className="text-sm font-medium text-foreground">Player D&D Beyond Profile</p>
      <p className="text-xs text-muted-foreground mt-1">
        {syncToCampaign
          ? 'Save your character URL here and we\u2019ll fetch your sheet for this campaign automatically.'
          : 'Save your default character URL for one-tap linking in campaigns.'}
      </p>
      <input
        type="url"
        value={url}
        onChange={(e) => setUrl(e.target.value)}
        placeholder="https://www.dndbeyond.com/characters/12345678"
        className="mt-3 w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-ring"
        disabled={isLoading || pending}
      />
      <div className="mt-3 flex flex-wrap gap-2">
        <Button size="sm" onClick={save} disabled={pending || isLoading || !isDirty}>
          {saveMutation.isPending ? savingLabel : saveLabel}
        </Button>
        {syncToCampaign && savedUrl && hasLinkedCharacter && (
          <Button
            size="sm"
            variant="outline"
            onClick={() => syncMutation.mutate()}
            disabled={pending || isLoading || isDirty}
            className="gap-1.5"
          >
            <RefreshCw size={14} className={syncMutation.isPending ? 'animate-spin' : ''} />
            {syncMutation.isPending ? 'Syncing…' : 'Sync now'}
          </Button>
        )}
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            setUrl('');
            saveMutation.mutate(null);
          }}
          disabled={pending || isLoading || !savedUrl}
        >
          Clear
        </Button>
      </div>
      {saveMutation.isError && (
        <p className="mt-2 text-xs text-destructive">
          {saveMutation.error instanceof Error
            ? saveMutation.error.message
            : 'Failed to save profile URL.'}
        </p>
      )}
    </Card>
  );
}
