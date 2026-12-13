'use client';

import { motion } from 'framer-motion';
import { Shield, Focus, UserMinus } from 'lucide-react';
import { HpBar } from './HpBar';
import { DeathSaveTracker } from './DeathSaveTracker';
import { ConditionIcons } from './ConditionIcons';
import { Badge } from '@/components/ui/badge';

export interface EncounterCombatant {
  combatantId: string;
  name: string;
  type: 'player' | 'enemy' | 'player_character' | 'npc';
  characterId: string | null;
  userId: string | null;
  inspiration?: boolean | null;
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
  profile?: Record<string, unknown> | null;
  playerProfile?: Record<string, unknown> | null;
  perceptionDc?: number | null;
  revealed?: boolean;
  revealedToUserIds?: string[];
  initiativeModifier?: number;
  speedFt?: number;
  movementUsedFt?: number;
  actionUsed?: boolean;
  bonusActionUsed?: boolean;
  reactionUsed?: boolean;
  threatenedBy?: string[];
  capabilities?: {
    canCastSpells: boolean;
    hasUsableItems: boolean;
    hasAttacks: boolean;
  };
  activeFeatures?: Array<{
    featureSlug: string;
    featureName: string;
    expiresAtRound: number | null;
    metadata: Record<string, unknown>;
  }>;
}

interface CombatantCardProps {
  combatant: EncounterCombatant;
  isActive: boolean;
  isCurrentPlayer: boolean;
  onEndTurn?: () => void;
  /** DM-only: drop this combatant from the encounter. */
  onRemove?: () => void;
  removing?: boolean;
}

export function CombatantCard({
  combatant,
  isActive,
  isCurrentPlayer,
  onEndTurn,
  onRemove,
  removing,
}: CombatantCardProps) {
  const isEnemy = combatant.type === 'enemy';
  const isPlayer = combatant.type === 'player' || combatant.type === 'player_character';
  const isDowned =
    combatant.hpCurrent !== null && combatant.hpCurrent <= 0;

  const showDeathSaves =
    isDowned && isPlayer && !combatant.isDefeated;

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
          {isPlayer && (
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

          {onRemove && (
            <button
              type="button"
              title={`Remove ${combatant.name} from battle`}
              onClick={onRemove}
              disabled={removing}
              className="p-0.5 rounded hover:bg-red-900/50 text-zinc-500 hover:text-red-400 transition-colors disabled:opacity-50"
            >
              <UserMinus size={14} />
            </button>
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

      {/* Active class features (Rage, Hunter's Mark, etc.) */}
      {combatant.activeFeatures && combatant.activeFeatures.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {combatant.activeFeatures.map((af) => (
            <span
              key={af.featureSlug}
              className="inline-flex items-center gap-1 rounded-full border border-amber-700 bg-amber-950 px-2 py-0.5 text-[10px] uppercase tracking-wide text-amber-300"
            >
              ⚡ {af.featureName}
              {af.expiresAtRound != null && (
                <span className="text-amber-500">r{af.expiresAtRound}</span>
              )}
            </span>
          ))}
        </div>
      )}

      {isEnemy && combatant.playerProfile && (
        <details className="rounded-md border border-zinc-700 bg-zinc-950/60 p-2">
          <summary className="cursor-pointer text-xs text-zinc-300">What you can observe</summary>
          <div className="mt-2 space-y-1 text-xs text-zinc-300">
            {typeof combatant.playerProfile.size === 'string' && typeof combatant.playerProfile.type === 'string' && (
              <p>
                {combatant.playerProfile.size} {combatant.playerProfile.type}
                {typeof combatant.playerProfile.alignment === 'string' ? `, ${combatant.playerProfile.alignment}` : ''}
              </p>
            )}
            {typeof combatant.playerProfile.languages === 'string' && (
              <p>Languages: {combatant.playerProfile.languages}</p>
            )}
            {Array.isArray(combatant.playerProfile.desc) && combatant.playerProfile.desc.length > 0 && (
              <p>{String(combatant.playerProfile.desc[0])}</p>
            )}
            {Array.isArray(combatant.playerProfile.special_abilities) &&
              combatant.playerProfile.special_abilities.length > 0 && (
              <div className="space-y-0.5">
                <p className="text-zinc-400">Notable Traits</p>
                {combatant.playerProfile.special_abilities.map((trait, index) => {
                  const value = trait as Record<string, unknown>;
                  return <p key={`${combatant.combatantId}-trait-${index}`}>- {String(value.name ?? 'Unknown')}</p>;
                })}
              </div>
            )}
          </div>
        </details>
      )}

      {/* End Turn button */}
      {isActive && isCurrentPlayer && onEndTurn && (
        <button
          onClick={onEndTurn}
          className="mt-1 w-full rounded-lg bg-amber-600 hover:bg-amber-500 active:bg-amber-700 text-white text-sm font-semibold py-1.5 transition-colors"
        >
          End {combatant.name}&apos;s turn
        </button>
      )}
    </motion.div>
  );
}
