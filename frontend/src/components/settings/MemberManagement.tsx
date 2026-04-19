'use client';

import { useState } from 'react';
import { useQuery, useMutation } from '@tanstack/react-query';
import { members } from '@/lib/api';
import type { Member } from '@/lib/api';
import { queryClient, queryKeys } from '@/lib/queryClient';
import { useDndStore } from '@/store';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';
import { Users, UserMinus, AlertCircle, Link2, RefreshCw } from 'lucide-react';
import { ImportCharacterDialog } from './ImportCharacterDialog';
import { characters } from '@/lib/api';

interface Props {
  campaignId: string;
}

export function MemberManagement({ campaignId }: Props) {
  const currentUser = useDndStore((s) => s.currentUser);
  const [confirmUserId, setConfirmUserId] = useState<string | null>(null);
  const [importUserId, setImportUserId] = useState<string | null>(null);

  const { data, isLoading, isError } = useQuery<Member[]>({
    queryKey: queryKeys.campaigns.members(campaignId),
    queryFn: () => members.list(campaignId),
  });

  const removeMutation = useMutation({
    mutationFn: (userId: string) => members.remove(campaignId, userId),
    onSuccess: () => {
      setConfirmUserId(null);
      queryClient.invalidateQueries({ queryKey: queryKeys.campaigns.members(campaignId) });
      queryClient.invalidateQueries({ queryKey: queryKeys.campaigns.detail(campaignId) });
    },
  });

  const syncMutation = useMutation({
    mutationFn: (characterId: string) => characters.sync(campaignId, characterId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.campaigns.members(campaignId) });
    },
  });

  const memberToRemove = data?.find((m) => m.userId === confirmUserId) ?? null;

  if (isLoading) {
    return (
      <div className="flex flex-col gap-2">
        {[1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-14 w-full rounded-xl" />
        ))}
      </div>
    );
  }

  if (isError) {
    return (
      <div className="flex items-center gap-2 py-4 text-red-400">
        <AlertCircle size={16} />
        <p className="text-sm">Failed to load members.</p>
      </div>
    );
  }

  return (
    <>
      <div className="flex flex-col gap-2">
        {(!data || data.length === 0) && (
          <div className="flex items-center gap-2 py-4 text-muted-foreground">
            <Users size={16} />
            <p className="text-sm">No members found.</p>
          </div>
        )}

        {data?.map((member) => {
          const isSelf = member.userId === currentUser?.userId;
          const canRemove = !isSelf && member.role !== 'dm';

          return (
            <Card key={member.userId} className="p-3 flex items-center gap-3">
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-medium text-foreground truncate">
                    {member.displayName}
                  </span>
                  {isSelf && (
                    <span className="text-[10px] text-muted-foreground">(you)</span>
                  )}
                  <Badge
                    className={`text-[10px] py-0 px-1.5 border-0 ${
                      member.role === 'dm'
                        ? 'bg-amber-600 text-white'
                        : 'bg-muted text-muted-foreground'
                    }`}
                  >
                    {member.role === 'dm' ? 'DM' : 'Player'}
                  </Badge>
                </div>
                {member.characterName && (
                  <p className="text-xs text-muted-foreground mt-0.5 truncate">
                    {member.characterName}
                  </p>
                )}
              </div>

              <div className="flex items-center gap-1 shrink-0">
                {member.role !== 'dm' && (
                  <>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="text-muted-foreground hover:text-foreground"
                      onClick={() => setImportUserId(member.userId)}
                      title={member.characterName ? 'Re-link character URL' : 'Link D&D Beyond character'}
                    >
                      <Link2 size={14} className="mr-1" />
                      {member.characterName ? 'Re-link' : 'Link'}
                    </Button>
                    {member.characterId && (
                      <Button
                        size="sm"
                        variant="ghost"
                        className="text-muted-foreground hover:text-foreground"
                        onClick={() => syncMutation.mutate(member.characterId!)}
                        disabled={syncMutation.isPending}
                        title="Sync latest data from D&D Beyond"
                      >
                        <RefreshCw
                          size={14}
                          className={`mr-1 ${syncMutation.isPending ? 'animate-spin' : ''}`}
                        />
                        Sync
                      </Button>
                    )}
                  </>
                )}
                {canRemove && (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="text-red-400 hover:text-red-300 hover:bg-red-950"
                    onClick={() => setConfirmUserId(member.userId)}
                  >
                    <UserMinus size={14} className="mr-1" />
                    Remove
                  </Button>
                )}
              </div>
            </Card>
          );
        })}
      </div>

      {/* Confirm dialog */}
      <Dialog
        open={confirmUserId !== null}
        onOpenChange={(open) => {
          if (!open) setConfirmUserId(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Remove Member</DialogTitle>
            <DialogDescription>
              Are you sure you want to remove{' '}
              <span className="font-semibold text-foreground">
                {memberToRemove?.displayName ?? 'this member'}
              </span>{' '}
              from the campaign? They will lose access immediately.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="ghost"
              onClick={() => setConfirmUserId(null)}
              disabled={removeMutation.isPending}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                if (confirmUserId) removeMutation.mutate(confirmUserId);
              }}
              disabled={removeMutation.isPending}
            >
              {removeMutation.isPending ? 'Removing…' : 'Remove'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {removeMutation.isError && (
        <p className="text-xs text-red-400 mt-1">Failed to remove member. Try again.</p>
      )}

      {importUserId && (() => {
        const m = data?.find((m) => m.userId === importUserId);
        if (!m) return null;
        return (
          <ImportCharacterDialog
            campaignId={campaignId}
            userId={importUserId}
            displayName={m.displayName}
            open={true}
            onOpenChange={(open) => { if (!open) setImportUserId(null); }}
          />
        );
      })()}
    </>
  );
}
