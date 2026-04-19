'use client';

import { useRef } from 'react';
import { useMutation } from '@tanstack/react-query';
import { characters, resolveBackendUrl } from '@/lib/api';
import { queryClient, queryKeys } from '@/lib/queryClient';
import { Button } from '@/components/ui/button';

interface AvatarUploaderProps {
  campaignId: string;
  characterId: string;
  avatarUrl?: string | null;
}

export function AvatarUploader({ campaignId, characterId, avatarUrl }: AvatarUploaderProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const resolvedAvatar = resolveBackendUrl(avatarUrl);

  const uploadMutation = useMutation({
    mutationFn: (file: File) => characters.uploadAvatar(campaignId, characterId, file),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.characters.detail(campaignId, characterId) });
      queryClient.invalidateQueries({ queryKey: queryKeys.characters.list(campaignId) });
    },
  });

  const removeMutation = useMutation({
    mutationFn: () => characters.removeAvatar(campaignId, characterId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.characters.detail(campaignId, characterId) });
      queryClient.invalidateQueries({ queryKey: queryKeys.characters.list(campaignId) });
    },
  });

  return (
    <div className="shrink-0">
      <div className="h-16 w-16 overflow-hidden rounded-full border border-border bg-muted">
        {resolvedAvatar ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={resolvedAvatar} alt="Character avatar" className="h-full w-full object-cover" />
        ) : (
          <div className="flex h-full w-full items-center justify-center text-xs text-muted-foreground">No avatar</div>
        )}
      </div>
      <input
        ref={inputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp,image/gif"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (!file) return;
          uploadMutation.mutate(file);
          e.currentTarget.value = '';
        }}
      />
      <div className="mt-2 flex flex-col gap-1">
        <Button
          size="sm"
          variant="outline"
          className="h-7 text-xs"
          onClick={() => inputRef.current?.click()}
          disabled={uploadMutation.isPending || removeMutation.isPending}
        >
          {uploadMutation.isPending ? 'Uploading…' : resolvedAvatar ? 'Replace' : 'Upload'}
        </Button>
        {resolvedAvatar && (
          <Button
            size="sm"
            variant="ghost"
            className="h-7 text-xs"
            onClick={() => removeMutation.mutate()}
            disabled={removeMutation.isPending || uploadMutation.isPending}
          >
            {removeMutation.isPending ? 'Removing…' : 'Remove'}
          </Button>
        )}
      </div>
    </div>
  );
}
