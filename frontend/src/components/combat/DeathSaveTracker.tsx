'use client';

import { motion } from 'framer-motion';
import { CheckCircle, XCircle, Circle } from 'lucide-react';
import { Badge } from '@/components/ui/badge';

interface DeathSaveTrackerProps {
  deathSaves: { successes: number; failures: number };
}

function Pip({
  filled,
  type,
  index,
}: {
  filled: boolean;
  type: 'success' | 'failure';
  index: number;
}) {
  return (
    <motion.div
      key={`${type}-${index}-${filled}`}
      initial={{ scale: 0.6, opacity: 0 }}
      animate={{ scale: 1, opacity: 1 }}
      transition={{ delay: index * 0.07, type: 'spring', stiffness: 200, damping: 15 }}
    >
      {filled ? (
        type === 'success' ? (
          <CheckCircle size={18} className="text-green-400" />
        ) : (
          <XCircle size={18} className="text-red-500" />
        )
      ) : (
        <Circle
          size={18}
          className={type === 'success' ? 'text-zinc-600' : 'text-zinc-600'}
        />
      )}
    </motion.div>
  );
}

export function DeathSaveTracker({ deathSaves }: DeathSaveTrackerProps) {
  const { successes, failures } = deathSaves;
  const stabilized = successes >= 3;

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <span className="text-xs text-muted-foreground uppercase tracking-wide">
          Death Saves
        </span>
        {stabilized && (
          <Badge className="bg-green-900 text-green-300 border-green-700 text-xs">
            Stabilized
          </Badge>
        )}
      </div>
      <div className="space-y-1">
        <div className="flex items-center gap-1.5">
          <span className="text-xs text-green-400 w-16">Successes</span>
          <div className="flex gap-1">
            {Array.from({ length: 3 }, (_, i) => (
              <Pip key={i} filled={i < successes} type="success" index={i} />
            ))}
          </div>
        </div>
        <div className="flex items-center gap-1.5">
          <span className="text-xs text-red-400 w-16">Failures</span>
          <div className="flex gap-1">
            {Array.from({ length: 3 }, (_, i) => (
              <Pip key={i} filled={i < failures} type="failure" index={i} />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
