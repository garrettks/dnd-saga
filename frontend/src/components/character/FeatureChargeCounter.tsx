'use client';

import { useState } from 'react';
import { Minus, Plus, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';

interface FeatureChargeCounterProps {
  name: string;
  slug?: string;
  description?: string;
  charges: number;
  chargesMax: number;
  onDecrement: () => void;
  onIncrement: () => void;
  isUpdating?: boolean;
  onLookup?: () => void;
}

export function FeatureChargeCounter({
  name,
  slug,
  description,
  charges,
  chargesMax,
  onDecrement,
  onIncrement,
  isUpdating = false,
  onLookup,
}: FeatureChargeCounterProps) {
  const [expanded, setExpanded] = useState(false);
  const canDecrement = charges > 0;
  const canIncrement = charges < chargesMax;

  const canExpand = Boolean(description) && !onLookup;

  function handleNameClick() {
    if (onLookup) {
      onLookup();
    } else if (description) {
      setExpanded((v) => !v);
    }
  }

  const isNameClickable = Boolean(onLookup) || Boolean(description);

  return (
    <div className="flex items-start justify-between gap-3 py-3 border-b border-border last:border-0">
      <div className="flex-1 min-w-0">
        <button
          onClick={isNameClickable ? handleNameClick : undefined}
          disabled={!isNameClickable}
          className={[
            'text-sm font-medium text-left leading-snug',
            onLookup
              ? 'text-accent hover:text-accent/80 transition-colors cursor-pointer'
              : description
                ? 'text-foreground hover:text-foreground/80 transition-colors cursor-pointer'
                : 'text-foreground cursor-default',
          ].join(' ')}
        >
          {name}
        </button>
        {description && (
          <p
            className={[
              'text-xs text-muted-foreground mt-0.5',
              canExpand && !expanded ? 'line-clamp-2' : 'whitespace-pre-wrap',
            ].join(' ')}
          >
            {description}
          </p>
        )}
      </div>

      <div className="flex items-center gap-2 shrink-0">
        <Button
          variant="outline"
          size="sm"
          onClick={onDecrement}
          disabled={!canDecrement || isUpdating}
          className="h-7 w-7 p-0"
          aria-label={`Use ${name} charge`}
        >
          {isUpdating ? (
            <Loader2 className="h-3 w-3 animate-spin" />
          ) : (
            <Minus className="h-3 w-3" />
          )}
        </Button>

        <span className="text-sm font-mono w-10 text-center text-foreground">
          {charges}
          <span className="text-muted-foreground">/{chargesMax}</span>
        </span>

        <Button
          variant="outline"
          size="sm"
          onClick={onIncrement}
          disabled={!canIncrement || isUpdating}
          className="h-7 w-7 p-0"
          aria-label={`Recover ${name} charge`}
        >
          {isUpdating ? (
            <Loader2 className="h-3 w-3 animate-spin" />
          ) : (
            <Plus className="h-3 w-3" />
          )}
        </Button>
      </div>
    </div>
  );
}
