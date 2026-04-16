'use client';

import { useState, useRef } from 'react';
import { useMutation } from '@tanstack/react-query';
import { encounters } from '@/lib/api';
import { queryClient, queryKeys } from '@/lib/queryClient';
import { HpBar } from '@/components/combat/HpBar';
import { ConditionIcons } from '@/components/combat/ConditionIcons';
import { ConditionPicker } from './ConditionPicker';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Shield, Eye, EyeOff, X, Plus, Zap } from 'lucide-react';
import type { EncounterCombatant } from '@/components/combat/CombatantCard';

interface DmCombatantRowProps {
  combatant: EncounterCombatant;
  campaignId: string;
  encounterId: string;
  acVisible: boolean;
  onToggleAcVisible: (combatantId: string) => void;
}

export function DmCombatantRow({
  combatant,
  campaignId,
  encounterId,
  acVisible,
  onToggleAcVisible,
}: DmCombatantRowProps) {
  const [conditionPickerOpen, setConditionPickerOpen] = useState(false);

  // HP editing state
  const [editingHp, setEditingHp] = useState(false);
  const [hpInputValue, setHpInputValue] = useState('');
  const hpInputRef = useRef<HTMLInputElement>(null);

  // Initiative editing state
  const [editingInit, setEditingInit] = useState(false);
  const [initInputValue, setInitInputValue] = useState('');
  const initInputRef = useRef<HTMLInputElement>(null);

  const updateHpMutation = useMutation({
    mutationFn: (data: { hpCurrent?: number; hpMax?: number; hpTemp?: number }) =>
      encounters.updateHp(campaignId, encounterId, combatant.combatantId, data),
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: queryKeys.encounters.detail(campaignId, encounterId),
      });
    },
  });

  const setInitiativeMutation = useMutation({
    mutationFn: (initiative: number) =>
      encounters.setInitiative(campaignId, encounterId, combatant.combatantId, initiative),
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: queryKeys.encounters.detail(campaignId, encounterId),
      });
    },
  });

  const removeCombatantMutation = useMutation({
    mutationFn: () =>
      encounters.removeCombatant(campaignId, encounterId, combatant.combatantId),
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: queryKeys.encounters.detail(campaignId, encounterId),
      });
    },
  });

  // HP editing
  function startEditingHp() {
    setHpInputValue(String(combatant.hpCurrent ?? 0));
    setEditingHp(true);
    setTimeout(() => hpInputRef.current?.select(), 0);
  }

  function commitHp() {
    const parsed = parseInt(hpInputValue, 10);
    if (!isNaN(parsed) && parsed !== combatant.hpCurrent) {
      updateHpMutation.mutate({ hpCurrent: parsed });
    }
    setEditingHp(false);
  }

  function handleHpKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Enter') commitHp();
    if (e.key === 'Escape') setEditingHp(false);
  }

  // Initiative editing
  function startEditingInit() {
    setInitInputValue(String(combatant.initiative ?? 0));
    setEditingInit(true);
    setTimeout(() => initInputRef.current?.select(), 0);
  }

  function commitInit() {
    const parsed = parseInt(initInputValue, 10);
    if (!isNaN(parsed) && parsed !== combatant.initiative) {
      setInitiativeMutation.mutate(parsed);
    }
    setEditingInit(false);
  }

  function handleInitKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Enter') commitInit();
    if (e.key === 'Escape') setEditingInit(false);
  }

  // Legendary Resistance — local counter derived from the combatant's meta
  // We track depletion in local state; a real endpoint would persist this.
  const legendaryResistanceMax =
    typeof (combatant as unknown as Record<string, unknown>).legendaryResistance === 'number'
      ? (combatant as unknown as Record<string, number>).legendaryResistance
      : 0;
  const [legendaryResistancesUsed, setLegendaryResistancesUsed] = useState(0);
  const lrRemaining = Math.max(0, legendaryResistanceMax - legendaryResistancesUsed);

  return (
    <div
      className={`
        rounded-xl border p-3 space-y-2 bg-zinc-900/80 transition-opacity
        ${combatant.isDefeated ? 'opacity-40 border-zinc-800' : 'border-zinc-700'}
      `}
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
          <span className="text-xs text-red-400">Enemy</span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {/* Initiative — click to edit */}
          <div
            className="flex items-center cursor-pointer"
            title="Click to edit initiative"
          >
            {editingInit ? (
              <input
                ref={initInputRef}
                type="number"
                value={initInputValue}
                onChange={(e) => setInitInputValue(e.target.value)}
                onBlur={commitInit}
                onKeyDown={handleInitKeyDown}
                className="w-12 h-6 text-xs text-center rounded bg-zinc-800 border border-zinc-600 text-foreground focus:outline-none focus:ring-1 focus:ring-amber-500"
                autoFocus
              />
            ) : (
              <span
                className="text-xs text-muted-foreground hover:text-foreground cursor-pointer px-1"
                onClick={startEditingInit}
              >
                Init {combatant.initiative ?? '—'}
              </span>
            )}
          </div>

          {/* AC badge with visibility toggle */}
          <div className="flex items-center gap-0.5">
            <div className="flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-zinc-800 border border-zinc-700">
              <Shield size={12} className={acVisible ? 'text-sky-400' : 'text-zinc-600'} />
              <span className={`text-xs font-medium ${acVisible ? 'text-sky-400' : 'text-zinc-600'}`}>
                {combatant.ac ?? '—'}
              </span>
            </div>
            <button
              title={acVisible ? 'Hide AC from players' : 'Show AC to players'}
              onClick={() => onToggleAcVisible(combatant.combatantId)}
              className="p-0.5 rounded hover:bg-zinc-800 text-zinc-500 hover:text-zinc-300 transition-colors"
            >
              {acVisible ? <Eye size={12} /> : <EyeOff size={12} />}
            </button>
          </div>

          {/* Remove button */}
          <button
            title="Remove combatant"
            onClick={() => removeCombatantMutation.mutate()}
            disabled={removeCombatantMutation.isPending}
            className="p-0.5 rounded hover:bg-red-900/50 text-zinc-500 hover:text-red-400 transition-colors disabled:opacity-50"
          >
            <X size={14} />
          </button>
        </div>
      </div>

      {/* HP section — click HP number to edit */}
      {combatant.hpCurrent !== null && combatant.hpMax !== null && (
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            {editingHp ? (
              <div className="flex items-center gap-1">
                <input
                  ref={hpInputRef}
                  type="number"
                  value={hpInputValue}
                  onChange={(e) => setHpInputValue(e.target.value)}
                  onBlur={commitHp}
                  onKeyDown={handleHpKeyDown}
                  className="w-16 h-6 text-xs text-center rounded bg-zinc-800 border border-zinc-600 text-foreground focus:outline-none focus:ring-1 focus:ring-amber-500"
                  autoFocus
                />
                <span className="text-xs text-muted-foreground">/ {combatant.hpMax}</span>
              </div>
            ) : (
              <span
                className="text-xs font-medium text-foreground cursor-pointer hover:text-amber-400 transition-colors"
                title="Click to edit HP"
                onClick={startEditingHp}
              >
                {combatant.hpCurrent}/{combatant.hpMax} HP
                {combatant.hpTemp > 0 && (
                  <span className="text-sky-400 ml-1">(+{combatant.hpTemp})</span>
                )}
              </span>
            )}
            {updateHpMutation.isPending && (
              <span className="text-xs text-muted-foreground">saving…</span>
            )}
          </div>
          <HpBar
            current={combatant.hpCurrent}
            max={combatant.hpMax}
            temp={combatant.hpTemp}
          />
        </div>
      )}

      {/* Conditions row */}
      <div className="flex items-center gap-2 flex-wrap">
        {combatant.conditions.length > 0 && (
          <ConditionIcons conditions={combatant.conditions} />
        )}
        <Button
          variant="ghost"
          size="sm"
          className="h-6 px-2 text-xs text-zinc-400 hover:text-foreground"
          onClick={() => setConditionPickerOpen(true)}
        >
          <Plus size={12} className="mr-1" />
          Condition
        </Button>
      </div>

      {/* Legendary Resistance counter */}
      {legendaryResistanceMax > 0 && (
        <div className="flex items-center gap-2">
          <Zap size={12} className="text-yellow-400" />
          <span className="text-xs text-muted-foreground">Legendary Resistance:</span>
          <div className="flex gap-1">
            {Array.from({ length: legendaryResistanceMax }).map((_, i) => (
              <button
                key={i}
                title={i < lrRemaining ? 'Use legendary resistance' : 'Already used'}
                onClick={() => {
                  if (i < lrRemaining) {
                    setLegendaryResistancesUsed((prev) => prev + 1);
                  }
                }}
                className={`w-4 h-4 rounded-full border transition-colors ${
                  i < lrRemaining
                    ? 'bg-yellow-400 border-yellow-500'
                    : 'bg-zinc-800 border-zinc-700'
                }`}
              />
            ))}
          </div>
          <span className="text-xs text-yellow-400">{lrRemaining}/{legendaryResistanceMax}</span>
        </div>
      )}

      {/* Damage resistances / immunities / vulnerabilities */}
      {(combatant.damageResistances.length > 0 ||
        combatant.damageImmunities.length > 0 ||
        combatant.damageVulnerabilities.length > 0) && (
        <div className="flex flex-wrap gap-1 text-xs">
          {combatant.damageResistances.map((r) => (
            <Badge key={`res-${r}`} className="bg-blue-900/60 text-blue-300 border-blue-800 text-[10px] px-1 py-0">
              R: {r}
            </Badge>
          ))}
          {combatant.damageImmunities.map((im) => (
            <Badge key={`imm-${im}`} className="bg-green-900/60 text-green-300 border-green-800 text-[10px] px-1 py-0">
              I: {im}
            </Badge>
          ))}
          {combatant.damageVulnerabilities.map((v) => (
            <Badge key={`vuln-${v}`} className="bg-red-900/60 text-red-300 border-red-800 text-[10px] px-1 py-0">
              V: {v}
            </Badge>
          ))}
        </div>
      )}

      {removeCombatantMutation.isError && (
        <p className="text-xs text-red-400">Failed to remove combatant.</p>
      )}

      <ConditionPicker
        open={conditionPickerOpen}
        onOpenChange={setConditionPickerOpen}
        campaignId={campaignId}
        encounterId={encounterId}
        combatantId={combatant.combatantId}
        activeConditions={combatant.conditions}
      />
    </div>
  );
}
