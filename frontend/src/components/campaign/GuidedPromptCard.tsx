'use client';

import Link from 'next/link';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';

interface GuidedPromptCardProps {
  title: string;
  description: string;
  ctaLabel: string;
  href?: string;
  onClick?: () => void;
  disabled?: boolean;
}

export function GuidedPromptCard({
  title,
  description,
  ctaLabel,
  href,
  onClick,
  disabled,
}: GuidedPromptCardProps) {
  return (
    <Card className="p-4 border-dashed">
      <p className="text-sm font-semibold text-foreground">{title}</p>
      <p className="mt-1 text-xs text-muted-foreground">{description}</p>
      <div className="mt-3">
        {href ? (
          <Button asChild size="sm" className="w-full sm:w-auto">
            <Link href={href}>{ctaLabel}</Link>
          </Button>
        ) : (
          <Button size="sm" className="w-full sm:w-auto" onClick={onClick} disabled={disabled}>
            {ctaLabel}
          </Button>
        )}
      </div>
    </Card>
  );
}
