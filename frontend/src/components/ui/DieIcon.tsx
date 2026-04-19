'use client';

import type { CSSProperties } from 'react';

type DieSides = 4 | 6 | 8 | 10 | 12 | 20 | 100;

interface DieIconProps {
  dice?: string;
  sides?: DieSides;
  size?: number;
  className?: string;
  style?: CSSProperties;
  label?: boolean;
}

function parseSides(dice?: string): DieSides | null {
  if (!dice) return null;
  const m = dice.match(/d(\d+)/i);
  if (!m) return null;
  const n = parseInt(m[1], 10);
  if ([4, 6, 8, 10, 12, 20, 100].includes(n)) return n as DieSides;
  return null;
}

/**
 * Themed SVG die icon. Supports d4, d6, d8, d10, d12, d20, d100.
 * Renders the face value centered.
 */
export function DieIcon({
  dice,
  sides: sidesProp,
  size = 64,
  className = '',
  style,
  label = true,
}: DieIconProps) {
  const sides = (sidesProp ?? parseSides(dice) ?? 20) as DieSides;

  const fontSize = Math.round(size * 0.32);
  const common = {
    width: size,
    height: size,
    viewBox: '0 0 100 100',
    className,
    style,
    'aria-label': `d${sides}`,
    role: 'img' as const,
  };

  const strokeProps = {
    stroke: 'currentColor',
    strokeWidth: 3,
    strokeLinejoin: 'round' as const,
    strokeLinecap: 'round' as const,
    fill: 'currentColor',
    fillOpacity: 0.08,
  };

  let shape: React.ReactNode;
  switch (sides) {
    case 4:
      shape = <polygon points="50,8 92,86 8,86" {...strokeProps} />;
      break;
    case 6:
      shape = <rect x="14" y="14" width="72" height="72" rx="10" {...strokeProps} />;
      break;
    case 8:
      shape = <polygon points="50,6 92,50 50,94 8,50" {...strokeProps} />;
      break;
    case 10:
      shape = (
        <polygon
          points="50,6 88,36 78,78 50,94 22,78 12,36"
          {...strokeProps}
        />
      );
      break;
    case 12:
      shape = (
        <polygon
          points="50,8 80,22 92,54 74,84 50,92 26,84 8,54 20,22"
          {...strokeProps}
        />
      );
      break;
    case 100:
      shape = (
        <>
          <circle cx="50" cy="50" r="42" {...strokeProps} />
          <circle cx="50" cy="50" r="28" {...strokeProps} />
        </>
      );
      break;
    case 20:
    default:
      shape = (
        <polygon
          points="50,6 90,30 90,70 50,94 10,70 10,30"
          {...strokeProps}
        />
      );
      break;
  }

  return (
    <svg {...common} xmlns="http://www.w3.org/2000/svg">
      {shape}
      {label && (
        <text
          x="50"
          y="50"
          dominantBaseline="central"
          textAnchor="middle"
          fontWeight="700"
          fontSize={fontSize}
          fill="currentColor"
          fontFamily="var(--font-display, ui-sans-serif, system-ui)"
        >
          d{sides}
        </text>
      )}
    </svg>
  );
}
