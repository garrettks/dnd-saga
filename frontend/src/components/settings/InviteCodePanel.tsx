'use client';

import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { campaigns } from '@/lib/api';
import { queryClient, queryKeys } from '@/lib/queryClient';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';
import { Copy, RefreshCw, XCircle, Check, LinkIcon } from 'lucide-react';

interface Props {
  campaignId: string;
  inviteCode: string | null;
  onCodeChange: (code: string | null) => void;
}

export function InviteCodePanel({ campaignId, inviteCode, onCodeChange }: Props) {
  const [copied, setCopied] = useState(false);
  const [showRevokeConfirm, setShowRevokeConfirm] = useState(false);

  const regenerateMutation = useMutation({
    mutationFn: () => campaigns.regenerateInvite(campaignId),
    onSuccess: (result) => {
      onCodeChange(result.inviteCode);
      queryClient.invalidateQueries({
        queryKey: queryKeys.campaigns.detail(campaignId),
      });
    },
  });

  const revokeMutation = useMutation({
    mutationFn: () => campaigns.revokeInvite(campaignId),
    onSuccess: () => {
      setShowRevokeConfirm(false);
      onCodeChange(null);
      queryClient.invalidateQueries({
        queryKey: queryKeys.campaigns.detail(campaignId),
      });
    },
  });

  function handleCopy() {
    if (!inviteCode) return;
    navigator.clipboard.writeText(inviteCode).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  }

  return (
    <>
      <Card className="p-4 flex flex-col gap-3">
        {inviteCode ? (
          <>
            {/* Code display */}
            <div className="flex items-center gap-2">
              <LinkIcon size={14} className="text-muted-foreground shrink-0" />
              <span className="text-xs text-muted-foreground">Invite Code</span>
            </div>
            <div className="font-mono text-lg font-bold text-foreground tracking-widest bg-muted rounded-md px-4 py-3 text-center select-all">
              {inviteCode}
            </div>

            {/* Actions */}
            <div className="flex gap-2">
              <Button
                variant="outline"
                size="sm"
                className="flex-1"
                onClick={handleCopy}
                disabled={copied}
              >
                {copied ? (
                  <>
                    <Check size={14} className="mr-1.5 text-green-400" />
                    Copied
                  </>
                ) : (
                  <>
                    <Copy size={14} className="mr-1.5" />
                    Copy
                  </>
                )}
              </Button>
              <Button
                variant="outline"
                size="sm"
                className="flex-1"
                onClick={() => regenerateMutation.mutate()}
                disabled={regenerateMutation.isPending}
              >
                <RefreshCw
                  size={14}
                  className={`mr-1.5 ${regenerateMutation.isPending ? 'animate-spin' : ''}`}
                />
                {regenerateMutation.isPending ? 'Regenerating…' : 'Regenerate'}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="text-red-400 hover:text-red-300 hover:bg-red-950"
                onClick={() => setShowRevokeConfirm(true)}
                disabled={revokeMutation.isPending}
              >
                <XCircle size={14} className="mr-1.5" />
                Revoke
              </Button>
            </div>

            {regenerateMutation.isError && (
              <p className="text-xs text-red-400">Failed to regenerate invite code.</p>
            )}
          </>
        ) : (
          <>
            <p className="text-sm text-muted-foreground text-center py-2">
              No active invite code
            </p>
            <Button
              variant="outline"
              size="sm"
              onClick={() => regenerateMutation.mutate()}
              disabled={regenerateMutation.isPending}
            >
              <RefreshCw
                size={14}
                className={`mr-1.5 ${regenerateMutation.isPending ? 'animate-spin' : ''}`}
              />
              {regenerateMutation.isPending ? 'Generating…' : 'Generate Invite Code'}
            </Button>
            {regenerateMutation.isError && (
              <p className="text-xs text-red-400">Failed to generate invite code.</p>
            )}
          </>
        )}
      </Card>

      {/* Revoke confirmation dialog */}
      <Dialog open={showRevokeConfirm} onOpenChange={setShowRevokeConfirm}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Revoke Invite Code</DialogTitle>
            <DialogDescription>
              This will permanently revoke the current invite code. Anyone with the old
              link will no longer be able to join. You can generate a new one at any time.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="ghost"
              onClick={() => setShowRevokeConfirm(false)}
              disabled={revokeMutation.isPending}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={() => revokeMutation.mutate()}
              disabled={revokeMutation.isPending}
            >
              {revokeMutation.isPending ? 'Revoking…' : 'Revoke Code'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {revokeMutation.isError && (
        <p className="text-xs text-red-400 mt-1">Failed to revoke invite code. Try again.</p>
      )}
    </>
  );
}
