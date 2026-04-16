'use client';

import { motion } from 'framer-motion';

interface HpBarProps {
  current: number;
  max: number;
  temp?: number;
}

function hpColor(current: number, max: number): string {
  if (max === 0) return 'bg-zinc-500';
  const pct = current / max;
  if (pct <= 0.25) return 'bg-red-500';
  if (pct <= 0.5) return 'bg-yellow-500';
  return 'bg-green-500';
}

export function HpBar({ current, max, temp = 0 }: HpBarProps) {
  const safeCurrent = Math.max(0, current);
  const safeMax = Math.max(1, max);
  const hpPct = Math.min(1, safeCurrent / safeMax) * 100;
  const tempPct = Math.min(temp / safeMax, 1 - safeCurrent / safeMax) * 100;

  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between text-xs">
        <span className="font-medium text-foreground">
          {safeCurrent}/{safeMax}
          {temp > 0 && <span className="text-sky-400 ml-1">(+{temp} temp)</span>}
        </span>
        <span className="text-muted-foreground">HP</span>
      </div>
      <div className="relative h-2 w-full rounded-full bg-zinc-800 overflow-hidden">
        <motion.div
          className={`absolute left-0 top-0 h-full rounded-l-full ${hpColor(safeCurrent, safeMax)}`}
          initial={false}
          animate={{ width: `${hpPct}%` }}
          transition={{ type: 'spring', stiffness: 120, damping: 20 }}
        />
        {temp > 0 && (
          <motion.div
            className="absolute top-0 h-full bg-sky-400/60 rounded-r-full"
            initial={false}
            animate={{
              left: `${hpPct}%`,
              width: `${Math.min(tempPct, 100 - hpPct)}%`,
            }}
            transition={{ type: 'spring', stiffness: 120, damping: 20 }}
          />
        )}
      </div>
    </div>
  );
}
