'use client';

import { useEffect, useRef } from 'react';
import { useQuery, useMutation } from '@tanstack/react-query';
import { AnimatePresence, motion } from 'framer-motion';
import { X } from 'lucide-react';
import { alerts } from '@/lib/api';
import { queryKeys } from '@/lib/queryClient';

// ---- Types ------------------------------------------------------------------

interface Alert {
  alertId: string;
  message: string;
  type?: string;
  createdAt?: string;
}

// ---- Individual alert toast -------------------------------------------------

interface AlertToastProps {
  alert: Alert;
  onDismiss: (alertId: string) => void;
}

function AlertToast({ alert, onDismiss }: AlertToastProps) {
  const dismissTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    dismissTimerRef.current = setTimeout(() => {
      onDismiss(alert.alertId);
    }, 5000);
    return () => {
      if (dismissTimerRef.current) {
        clearTimeout(dismissTimerRef.current);
      }
    };
  }, [alert.alertId, onDismiss]);

  return (
    <motion.div
      layout
      initial={{ opacity: 0, y: -16, scale: 0.95 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: -8, scale: 0.95 }}
      transition={{ type: 'spring', stiffness: 300, damping: 30 }}
      className="pointer-events-auto flex items-start gap-3 rounded-lg border border-border bg-card px-4 py-3 shadow-lg"
    >
      <p className="flex-1 text-sm text-foreground leading-snug">{alert.message}</p>
      <button
        type="button"
        onClick={() => onDismiss(alert.alertId)}
        className="shrink-0 mt-0.5 text-muted-foreground hover:text-foreground transition-colors"
        aria-label="Dismiss alert"
      >
        <X className="h-4 w-4" />
      </button>
    </motion.div>
  );
}

// ---- AlertBanner ------------------------------------------------------------

interface AlertBannerProps {
  campaignId: string;
}

export function AlertBanner({ campaignId }: AlertBannerProps) {
  const { data: alertList, refetch } = useQuery<Alert[]>({
    queryKey: queryKeys.alerts.list(campaignId),
    queryFn: () => alerts.list(campaignId) as Promise<Alert[]>,
    enabled: !!campaignId,
    refetchInterval: 30_000,
  });

  const dismissMutation = useMutation({
    mutationFn: (alertId: string) => alerts.dismiss(campaignId, alertId),
    onMutate: () => {
      // Will be updated by query invalidation
    },
    onSettled: () => {
      void refetch();
    },
  });

  function handleDismiss(alertId: string) {
    dismissMutation.mutate(alertId);
  }

  if (!alertList || alertList.length === 0) return null;

  return (
    <div className="pointer-events-none fixed top-4 left-1/2 -translate-x-1/2 z-[90] w-full max-w-sm px-4 flex flex-col gap-2">
      <AnimatePresence mode="popLayout">
        {alertList.map((alert) => (
          <AlertToast
            key={alert.alertId}
            alert={alert}
            onDismiss={handleDismiss}
          />
        ))}
      </AnimatePresence>
    </div>
  );
}
