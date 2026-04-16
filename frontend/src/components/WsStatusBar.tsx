'use client';

/**
 * WsStatusBar — a slim banner that appears at the top of the screen
 * whenever the AppSync WebSocket is not fully connected.
 *
 * - 'connecting'    → amber "Connecting…" bar
 * - 'disconnected'  → red "Reconnecting…" bar with animated dot
 * - 'connected'     → renders nothing
 *
 * Tied to store.wsStatus (set by appsync.ts).
 */

import { AnimatePresence, motion } from 'framer-motion';
import { useDndStore } from '@/store';

export function WsStatusBar() {
  const wsStatus = useDndStore((s) => s.wsStatus);
  const visible = wsStatus !== 'connected';

  const isReconnecting = wsStatus === 'disconnected';
  const label = isReconnecting ? 'Reconnecting…' : 'Connecting…';

  return (
    <AnimatePresence>
      {visible && (
        <motion.div
          key="ws-status-bar"
          initial={{ height: 0, opacity: 0 }}
          animate={{ height: 28, opacity: 1 }}
          exit={{ height: 0, opacity: 0 }}
          transition={{ duration: 0.2 }}
          className="overflow-hidden"
          role="status"
          aria-live="polite"
          aria-label={label}
        >
          <div
            className={[
              'flex items-center justify-center gap-2 text-xs font-medium h-7',
              isReconnecting
                ? 'bg-destructive/90 text-destructive-foreground'
                : 'bg-yellow-700/80 text-yellow-100',
            ].join(' ')}
          >
            {/* Pulsing dot */}
            <span
              className={[
                'inline-block h-2 w-2 rounded-full',
                isReconnecting ? 'bg-destructive-foreground animate-pulse' : 'bg-yellow-200 animate-pulse',
              ].join(' ')}
            />
            {label}
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
