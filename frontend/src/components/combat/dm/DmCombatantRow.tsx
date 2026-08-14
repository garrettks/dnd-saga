'use client';

import { useState, useRef } from 'react';
import { useMutation } from '@tanstack/react-query';
import { dmAdjust, encounters } from '@/lib/api';
import { queryClient, queryKeys } from '@/lib/queryClient';
import { HpBar } from '@/components/combat/HpBar';
import { ConditionIcons } from '@/components/combat/ConditionIcons';
import { ConditionPicker } from './ConditionPicker';
import { EditCombatantStatsDialog } from './EditCombatantStatsDialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Shield, Eye, EyeOff, X, Plus, Zap, Sliders, Star } from 'lucide-react';
import type { EncounterCombatant } from '@/components/combat/CombatantCard';

interface DmCombatantRowProps {
  combatant: EncounterCombatant;
  campaignId: string;
  encounterId: string;
  players: Array<{ userId: string; name: string }>;
  acVisible: boolean;
  onToggleAcVisible: (combatantId: string) => void;
}

export function DmCombatantRow({
  combatant,
  campaignId,
  encounterId,
  players,
  acVisible,
  onToggleAcVisible,
}: DmCombatantRowProps) {
  const [conditionPickerOpen, setConditionPickerOpen] = useState(false);
  const [editStatsOpen, setEditStatsOpen] = useState(false);
  const [showRevealPanel, setShowRevealPanel] = useState(false);
  const [selectedUserIds, setSelectedUserIds] = useState<string[]>([]);
  const [dcInput, setDcInput] = useState<string>(String(combatant.perceptionDc ?? 12));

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
      if (combatant.characterId) {
        queryClient.invalidateQueries({
          queryKey: queryKeys.characters.detail(campaignId, combatant.characterId),
        });
      }
    },
  });

  const inspirationMutation = useMutation({
    mutationFn: () =>
      dmAdjust.apply(
        campaignId,
        combatant.inspiration ? 'spend_inspiration' : 'grant_inspiration',
        {
          characterId: combatant.characterId,
          reason: combatant.inspiration ? 'DM removed inspiration in combat' : 'DM granted inspiration in combat',
        }
      ),
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: queryKeys.encounters.detail(campaignId, encounterId),
      });
      queryClient.invalidateQueries({ queryKey: queryKeys.party.passives(campaignId) });
      queryClient.invalidateQueries({ queryKey: queryKeys.timeline.all(campaignId) });
      if (combatant.characterId) {
        queryClient.invalidateQueries({
          queryKey: queryKeys.characters.detail(campaignId, combatant.characterId),
        });
      }
    },
  });

  const setInitiativeMutation = useMutation({
    mutationFn: (initiative: number) =>
      encounters.setInitiative(campaignId, encounterId, combatant.combatantId, { initiative }),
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

  function handleRemoveClick() {
    if (
      typeof window !== 'undefined' &&
      !window.confirm(`Remove ${combatant.name} from this battle?`)
    ) {
      return;
    }
    removeCombatantMutation.mutate();
  }

  const perceptionPromptMutation = useMutation({
    mutationFn: (args: { userIds: string[]; dc?: number }) =>
      encounters.perceptionPrompt(campaignId, encounterId, combatant.combatantId, args),
    onSuccess: () => {
      setShowRevealPanel(false);
      setSelectedUserIds([]);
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

  function adjustHp(delta: number) {
    if (combatant.hpCurrent == null || combatant.hpMax == null) return;
    const next = Math.max(0, Math.min(combatant.hpCurrent + delta, combatant.hpMax));
    if (next !== combatant.hpCurrent) updateHpMutation.mutate({ hpCurrent: next });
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
  const profile = combatant.profile && typeof combatant.profile === 'object'
    ? (combatant.profile as Record<string, unknown>)
    : {};
  const passivePerception = typeof profile.passivePerception === 'number' ? profile.passivePerception : null;
  const passiveInsight = typeof profile.passiveInsight === 'number' ? profile.passiveInsight : null;
  const passiveInvestigation = typeof profile.passiveInvestigation === 'number' ? profile.passiveInvestigation : null;
  const senses = profile.senses && typeof profile.senses === 'object' ? profile.senses as Record<string, number> : {};
  const spellcasting = Array.isArray(profile.spellcasting)
    ? profile.spellcasting as Array<{ className?: string; saveDc?: number; attackBonus?: number }>
    : [];
  const revealedCount = Array.isArray(combatant.revealedToUserIds) ? combatant.revealedToUserIds.length : 0;

  function togglePlayer(userId: string) {
    setSelectedUserIds((prev) =>
      prev.includes(userId) ? prev.filter((id) => id !== userId) : [...prev, userId]
    );
  }

  function sendPerceptionPrompt() {
    if (selectedUserIds.length === 0) return;
    const parsedDc = parseInt(dcInput, 10);
    perceptionPromptMutation.mutate({
      userIds: selectedUserIds,
      dc: Number.isNaN(parsedDc) ? undefined : parsedDc,
    });
  }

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
          <span className="text-xs text-zinc-400">
            {combatant.type === 'enemy' ? 'Enemy' : combatant.type === 'player_character' ? 'Player Character' : 'NPC'}
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {combatant.characterId && (
            <button
              title={combatant.inspiration ? 'Spend/remove inspiration' : 'Grant inspiration'}
              onClick={() => inspirationMutation.mutate()}
              disabled={inspirationMutation.isPending}
              className={`p-0.5 rounded hover:bg-zinc-800 transition-colors disabled:opacity-50 ${
                combatant.inspiration ? 'text-amber-400' : 'text-zinc-600 hover:text-amber-300'
              }`}
            >
              <Star size={14} fill={combatant.inspiration ? 'currentColor' : 'none'} />
            </button>
          )}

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
            <button
              title="Edit full stats"
              onClick={() => setEditStatsOpen(true)}
              className="flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-zinc-800 border border-zinc-700 hover:border-amber-500 transition-colors"
            >
              <Shield size={12} className={acVisible ? 'text-sky-400' : 'text-zinc-600'} />
              <span className={`text-xs font-medium ${acVisible ? 'text-sky-400' : 'text-zinc-600'}`}>
                {combatant.ac ?? '—'}
              </span>
            </button>
            <button
              title={acVisible ? 'Hide AC from players' : 'Show AC to players'}
              onClick={() => onToggleAcVisible(combatant.combatantId)}
              className="p-0.5 rounded hover:bg-zinc-800 text-zinc-500 hover:text-zinc-300 transition-colors"
            >
              {acVisible ? <Eye size={12} /> : <EyeOff size={12} />}
            </button>
          </div>

          {/* Edit full stats */}
          <button
            title="Edit full stats"
            onClick={() => setEditStatsOpen(true)}
            className="p-0.5 rounded hover:bg-zinc-800 text-zinc-500 hover:text-amber-400 transition-colors"
          >
            <Sliders size={14} />
          </button>

          {/* Remove button */}
          <button
            title="Remove combatant"
            onClick={handleRemoveClick}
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
          <div className="flex items-center gap-1">
            {[-10, -5, -1, 1, 5, 10].map((delta) => (
              <button
                key={delta}
                type="button"
                onClick={() => adjustHp(delta)}
                disabled={updateHpMutation.isPending}
                className={`rounded border border-zinc-700 px-1.5 py-0.5 text-[10px] transition-colors disabled:opacity-50 ${
                  delta < 0
                    ? 'text-red-300 hover:border-red-500 hover:bg-red-950/40'
                    : 'text-emerald-300 hover:border-emerald-500 hover:bg-emerald-950/40'
                }`}
                title={`${delta > 0 ? 'Heal' : 'Damage'} ${Math.abs(delta)} HP`}
              >
                {delta > 0 ? `+${delta}` : delta}
              </button>
            ))}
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

      {(passivePerception != null || passiveInsight != null || passiveInvestigation != null || Object.keys(senses).length > 0) && (
        <div className="rounded-lg border border-zinc-700 bg-zinc-900/60 p-2 text-xs text-zinc-300 space-y-1">
          <p>
            Passive:
            {' '}
            {[
              passivePerception != null ? `Perception ${passivePerception}` : null,
              passiveInsight != null ? `Insight ${passiveInsight}` : null,
              passiveInvestigation != null ? `Investigation ${passiveInvestigation}` : null,
            ].filter(Boolean).join(' · ')}
          </p>
          {Object.entries(senses).filter(([, value]) => typeof value === 'number' && value > 0).length > 0 && (
            <p>
              Senses:
              {' '}
              {Object.entries(senses)
                .filter(([, value]) => typeof value === 'number' && value > 0)
                .map(([name, value]) => `${name} ${value}ft`)
                .join(', ')}
            </p>
          )}
        </div>
      )}

      {spellcasting.length > 0 && (
        <div className="rounded-lg border border-zinc-700 bg-zinc-900/60 p-2 text-xs text-zinc-300 space-y-1">
          <p className="font-medium text-zinc-200">Spell Save DC / Attack</p>
          {spellcasting.map((entry, idx) => (
            <p key={`${entry.className ?? 'caster'}-${idx}`}>
              {(entry.className ?? 'Caster')}:
              {' '}
              DC {entry.saveDc ?? '—'}
              {' · '}
              +{entry.attackBonus ?? '—'}
            </p>
          ))}
        </div>
      )}

      {/* Perception reveal controls */}
      {combatant.type === 'enemy' && (
        <div className="rounded-lg border border-zinc-700 bg-zinc-900/60 p-2 space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-xs font-medium text-zinc-300">Perception Reveal</span>
          {revealedCount > 0 && (
            <Badge className="bg-emerald-900/50 text-emerald-300 border-emerald-700 text-[10px] px-1.5 py-0">
              revealed to {revealedCount}
            </Badge>
          )}
        </div>
        <Button
          variant="outline"
          size="sm"
          className="w-full h-7 text-xs"
          onClick={() => setShowRevealPanel((prev) => !prev)}
        >
          {showRevealPanel ? 'Close Prompt Setup' : 'Send Perception Check'}
        </Button>
        {showRevealPanel && (
          <div className="space-y-2 rounded-md border border-zinc-700 p-2">
            <div>
              <div className="flex items-center justify-between mb-1">
                <p className="text-[11px] text-muted-foreground">Players</p>
                {players.length > 0 && (
                  <label className="flex items-center gap-1.5 text-[11px] text-muted-foreground cursor-pointer">
                    <input
                      type="checkbox"
                      checked={players.every((p) => selectedUserIds.includes(p.userId))}
                      onChange={() => {
                        const allSelected = players.every((p) => selectedUserIds.includes(p.userId));
                        setSelectedUserIds(allSelected ? [] : players.map((p) => p.userId));
                      }}
                    />
                    All
                  </label>
                )}
              </div>
              <div className="space-y-1 max-h-28 overflow-y-auto">
                {players.map((player) => (
                  <label key={player.userId} className="flex items-center gap-2 text-xs text-foreground">
                    <input
                      type="checkbox"
                      checked={selectedUserIds.includes(player.userId)}
                      onChange={() => togglePlayer(player.userId)}
                    />
                    <span>{player.name}</span>
                  </label>
                ))}
              </div>
            </div>
            <div>
              <p className="text-[11px] text-muted-foreground mb-1">DC</p>
              <Input
                type="number"
                min={1}
                max={40}
                value={dcInput}
                onChange={(e) => setDcInput(e.target.value)}
                className="h-7 text-xs"
              />
            </div>
            <Button
              size="sm"
              className="w-full h-7 text-xs"
              onClick={sendPerceptionPrompt}
              disabled={selectedUserIds.length === 0 || perceptionPromptMutation.isPending}
            >
              {perceptionPromptMutation.isPending ? 'Sending…' : 'Send Prompt'}
            </Button>
            {perceptionPromptMutation.isError && (
              <p className="text-xs text-red-400">Failed to send prompt.</p>
            )}
          </div>
        )}
        </div>
      )}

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

      <details className="rounded-md border border-zinc-700 bg-zinc-950/60 p-2">
        <summary className="cursor-pointer text-xs text-zinc-300">Profile</summary>
        <pre className="mt-2 text-[11px] text-zinc-300 whitespace-pre-wrap break-words">
          {JSON.stringify(profile, null, 2)}
        </pre>
      </details>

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

      <EditCombatantStatsDialog
        open={editStatsOpen}
        onOpenChange={setEditStatsOpen}
        campaignId={campaignId}
        encounterId={encounterId}
        combatant={combatant}
      />
    </div>
  );
}
