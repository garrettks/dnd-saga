'use client';

import { useQuery } from '@tanstack/react-query';
import { motion } from 'framer-motion';
import { Skeleton } from '@/components/ui/skeleton';
import { sessions } from '@/lib/api';
import { queryKeys } from '@/lib/queryClient';

interface Props {
  campaignId: string;
  sessionId: string;
}

export function SessionSummaryPanel({ campaignId, sessionId }: Props) {
  const { data, isLoading, isError } = useQuery({
    queryKey: queryKeys.sessions.summary(campaignId, sessionId),
    queryFn: () => sessions.summary(campaignId, sessionId),
    staleTime: 5 * 60 * 1000,
  });

  return (
    <motion.div
      initial={{ opacity: 0, height: 0 }}
      animate={{ opacity: 1, height: 'auto' }}
      exit={{ opacity: 0, height: 0 }}
      transition={{ duration: 0.2, ease: 'easeInOut' }}
      className="overflow-hidden"
    >
      <div className="mt-3 rounded-md border border-border bg-muted/30 px-4 py-3">
        {isLoading && (
          <div className="space-y-2">
            <Skeleton className="h-3 w-full" />
            <Skeleton className="h-3 w-5/6" />
            <Skeleton className="h-3 w-4/6" />
          </div>
        )}

        {isError && (
          <p className="text-xs text-destructive">
            Failed to load summary. Please try again.
          </p>
        )}

        {data && (
          <p className="text-sm leading-relaxed text-muted-foreground">
            {data.summary}
          </p>
        )}
      </div>
    </motion.div>
  );
}
