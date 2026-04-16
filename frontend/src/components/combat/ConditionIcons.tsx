'use client';

import {
  EyeOff,
  Heart,
  VolumeX,
  Battery,
  AlertTriangle,
  Link,
  Slash,
  Ghost,
  Zap,
  Mountain,
  Skull,
  ArrowDown,
  Lock,
  Stars,
  Moon,
  type LucideIcon,
} from 'lucide-react';
import { useState } from 'react';

interface ConditionDef {
  icon: LucideIcon;
  color: string;
  label: string;
}

const CONDITION_MAP: Record<string, ConditionDef> = {
  Blinded:       { icon: EyeOff,       color: 'text-zinc-400',   label: 'Blinded' },
  Charmed:       { icon: Heart,         color: 'text-pink-400',   label: 'Charmed' },
  Deafened:      { icon: VolumeX,       color: 'text-zinc-400',   label: 'Deafened' },
  Exhausted:     { icon: Battery,       color: 'text-orange-400', label: 'Exhausted' },
  Frightened:    { icon: AlertTriangle, color: 'text-yellow-400', label: 'Frightened' },
  Grappled:      { icon: Link,          color: 'text-amber-400',  label: 'Grappled' },
  Incapacitated: { icon: Slash,         color: 'text-red-400',    label: 'Incapacitated' },
  Invisible:     { icon: Ghost,         color: 'text-violet-400', label: 'Invisible' },
  Paralyzed:     { icon: Zap,           color: 'text-yellow-300', label: 'Paralyzed' },
  Petrified:     { icon: Mountain,      color: 'text-stone-400',  label: 'Petrified' },
  Poisoned:      { icon: Skull,         color: 'text-green-400',  label: 'Poisoned' },
  Prone:         { icon: ArrowDown,     color: 'text-amber-400',  label: 'Prone' },
  Restrained:    { icon: Lock,          color: 'text-orange-400', label: 'Restrained' },
  Stunned:       { icon: Stars,         color: 'text-purple-400', label: 'Stunned' },
  Unconscious:   { icon: Moon,          color: 'text-indigo-400', label: 'Unconscious' },
};

interface TooltipIconProps {
  def: ConditionDef;
  conditionName: string;
}

function TooltipIcon({ def, conditionName }: TooltipIconProps) {
  const [visible, setVisible] = useState(false);
  const Icon = def.icon;

  return (
    <div
      className="relative"
      onMouseEnter={() => setVisible(true)}
      onMouseLeave={() => setVisible(false)}
    >
      <div className={`p-1 rounded-md bg-zinc-800 border border-zinc-700 ${def.color}`}>
        <Icon size={14} />
      </div>
      {visible && (
        <div className="absolute bottom-full left-1/2 -translate-x-1/2 mb-1 z-50 pointer-events-none">
          <div className="bg-zinc-900 border border-zinc-700 text-xs text-foreground px-2 py-1 rounded whitespace-nowrap shadow-lg">
            {conditionName}
          </div>
        </div>
      )}
    </div>
  );
}

interface ConditionIconsProps {
  conditions: string[];
}

export function ConditionIcons({ conditions }: ConditionIconsProps) {
  if (conditions.length === 0) return null;

  return (
    <div className="flex flex-wrap gap-1">
      {conditions.map((condition) => {
        const def = CONDITION_MAP[condition];
        if (!def) {
          return (
            <div
              key={condition}
              title={condition}
              className="px-1.5 py-0.5 rounded bg-zinc-800 border border-zinc-700 text-xs text-zinc-400"
            >
              {condition.slice(0, 3)}
            </div>
          );
        }
        return <TooltipIcon key={condition} def={def} conditionName={condition} />;
      })}
    </div>
  );
}
