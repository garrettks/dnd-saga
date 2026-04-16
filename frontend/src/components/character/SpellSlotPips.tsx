'use client';

import { motion } from 'framer-motion';

interface SpellSlotPipsProps {
  level: number;
  current: number;
  max: number;
  onToggle: (newCurrent: number) => void;
  isUpdating?: boolean;
}

export function SpellSlotPips({
  level: _level,
  current,
  max,
  onToggle,
  isUpdating = false,
}: SpellSlotPipsProps) {
  function handlePipClick(pipIndex: number) {
    if (isUpdating) return;
    // pipIndex is 0-based from left
    // Filled pips are indices 0..current-1
    // Clicking a filled pip (pipIndex < current) decrements
    // Clicking an empty pip (pipIndex >= current) increments
    if (pipIndex < current) {
      // Decrement: tap rightmost filled pip to use a slot
      // If user taps pip at index pipIndex, new current = pipIndex
      onToggle(pipIndex);
    } else {
      // Increment: tap empty pip to recover a slot
      // new current = pipIndex + 1 (capped at max)
      onToggle(Math.min(pipIndex + 1, max));
    }
  }

  return (
    <div className="flex items-center gap-1.5" aria-label={`Spell slot pips: ${current} of ${max} remaining`}>
      {Array.from({ length: max }, (_, i) => {
        const isFilled = i < current;
        return (
          <motion.button
            key={i}
            onClick={() => handlePipClick(i)}
            disabled={isUpdating}
            whileTap={{ scale: 0.85 }}
            transition={{ type: 'spring', stiffness: 400, damping: 20 }}
            className="p-2.5 rounded-full flex items-center justify-center disabled:opacity-50 disabled:cursor-not-allowed"
            aria-label={isFilled ? `Use spell slot ${i + 1}` : `Recover spell slot ${i + 1}`}
          >
            <div
              className={[
                'w-3 h-3 rounded-full border-2 transition-colors',
                isFilled
                  ? 'bg-primary border-primary'
                  : 'bg-transparent border-muted-foreground',
              ].join(' ')}
            />
          </motion.button>
        );
      })}
    </div>
  );
}
