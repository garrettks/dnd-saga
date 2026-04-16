'use client';

import { motion } from 'framer-motion';
import { Shield, Focus } from 'lucide-react';
import { HpBar } from './HpBar';
import { DeathSaveTracker } from './DeathSaveTracker';
import { ConditionIcons } from './ConditionIcons';
import { Badge } from '@/components/ui/badge';

export interface EncounterCombatant {
  combatantId: string;
  name: string;
  type: 'player' | 'enemy';
  characterId: string | null;
  userId: string | null;
  initiative: number | null;
  hpCurrent: number | null;
  hpMax: number | null;
  hpTemp: number;
  ac: number | null;
  acVisible: boolean;
  conditions: string[];
  concentration: string | null;
  deathSaves: { successes: number; failures: number };
  isDefeated: boolean;
  damageResistances: string[];
  damageImmunities: string[];
  damageVulnerabilities: string[];
}

interface CombatantCardProps {
  combatant: EncounterCombatant;
  isActive: boolean;
  isCurrentPlayer: boolean;
  onEndTurn?: () => void;
}

export function CombatantCard({
  combatant,
  isActive,
  isCurrentPlayer,
  onEndTurn,
}: CombatantCardProps) {
  const isDowned =
    combatant.hpCurrent !== null && combatant.hpCurrent <= 0;

  const showDeathSaves =
    isDowned && combatant.type === 'player' && !combatant.isDefeated;

  return (
    <motion.div
      className={`
        relative rounded-xl border p-3 space-y-2 transition-opacity
        ${combatant.isDefeated ? 'opacity-40' : 'opacity-100'}
        ${isActive
          ? 'border-amber-500 bg-zinc-900'
          : 'border-zinc-700 bg-zinc-900/60'}
      `}
      animate={
        isActive
          ? {
              boxShadow: [
                '0 0 0px 0px rgba(245,158,11,0)',
                '0 0 12px 3px rgba(245,158,11,0.5)',
                '0 0 0px 0px rgba(245,158,11,0)',
              ],
            }
          : { boxShadow: '0 0 0px 0px rgba(0,0,0,0)' }
      }
      transition={
        isActive
          ? { repeat: Infinity, duration: 2.4, ease: 'easeInOut' }
          : { duration: 0.3 }
      }
    >
      {/* Header row */}
      <div className="flex items-start justify-between gap-2">
        <div className="flex-1 min-w-0">
          <p
            className={`font-semibold text-sm leading-tight ${
              combatant.isDefeated ? 'line-through text-muted-foreground' : 'text-foreground'
            }`}
          >
            {combatant.name}
          </p>
          {combatant.type === 'player' && (
            <span className="text-xs text-sky-400">Player</span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {/* Initiative badge */}
          {combatant.initiative !== null && (
            <span className="text-xs text-muted-foreground">
              Init {combatant.initiative}
            </span>
          )}

          {/* AC badge */}
          {combatant.acVisible && combatant.ac !== null && (
            <div className="flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-zinc-800 border border-zinc-700">
              <Shield size={12} className="text-sky-400" />
              <span className="text-xs font-medium text-sky-400">{combatant.ac}</span>
            </div>
          )}

          {/* Active turn indicator */}
          {isActive && (
            <Badge className="bg-amber-900 text-amber-300 border-amber-700 text-xs px-1.5 py-0">
              Active
            </Badge>
          )}
        </div>
      </div>

      {/* Concentration */}
      {combatant.concentration && (
        <div className="flex items-center gap-1 text-xs text-violet-400">
          <Focus size={12} />
          <span>Concentrating: {combatant.concentration}</span>
        </div>
      )}

      {/* HP section */}
      {showDeathSaves ? (
        <DeathSaveTracker deathSaves={combatant.deathSaves} />
      ) : combatant.hpCurrent !== null && combatant.hpMax !== null ? (
        <HpBar
          current={combatant.hpCurrent}
          max={combatant.hpMax}
          temp={combatant.hpTemp}
        />
      ) : null}

      {/* Conditions */}
      {combatant.conditions.length > 0 && (
        <ConditionIcons conditions={combatant.conditions} />
      )}

      {/* End Turn button */}
      {isActive && isCurrentPlayer && onEndTurn && (
        <button
          onClick={onEndTurn}
          className="mt-1 w-full rounded-lg bg-amber-600 hover:bg-amber-500 active:bg-amber-700 text-white text-sm font-semibold py-1.5 transition-colors"
        >
          End Turn
        </button>
      )}
    </motion.div>
  );
}
