'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { EndSessionDialog } from './EndSessionDialog';

interface Props {
  campaignId: string;
  sessionId: string;
  sessionName: string | null;
}

export function EndSessionButton({ campaignId, sessionId, sessionName }: Props) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <Button
        variant="destructive"
        size="lg"
        className="w-full"
        onClick={() => setOpen(true)}
      >
        End Session
      </Button>

      <EndSessionDialog
        campaignId={campaignId}
        sessionId={sessionId}
        sessionName={sessionName}
        open={open}
        onOpenChange={setOpen}
      />
    </>
  );
}
