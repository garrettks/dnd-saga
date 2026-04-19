'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { EnemyRosterSearch, type EnemyData } from './EnemyRosterSearch';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { enemies as enemiesApi } from '@/lib/api';
import { queryKeys } from '@/lib/queryClient';
import { Plus, X, ChevronDown, ChevronUp } from 'lucide-react';

const DAMAGE_TYPES = [
  'Acid', 'Bludgeoning', 'Cold', 'Fire', 'Force', 'Lightning',
  'Necrotic', 'Piercing', 'Poison', 'Psychic', 'Radiant', 'Slashing', 'Thunder',
] as const;

type DamageType = typeof DAMAGE_TYPES[number];

interface EnemySetupStepProps {
  campaignId: string;
  enemies: EnemyData[];
  onChange: (enemies: EnemyData[]) => void;
}

// A blank enemy template for the custom form
export function blankEnemy(): EnemyData {
  return {
    name: '',
    hpMax: 10,
    ac: 10,
    initiativeModifier: 0,
    speed: '',
    creatureType: '',
    cr: '',
    damageResistances: [],
    damageImmunities: [],
    damageVulnerabilities: [],
    legendaryResistance: 0,
    profile: {},
    perceptionDc: null,
  };
}

export interface EnemyFormProps {
  initial?: EnemyData;
  onConfirm: (enemy: EnemyData) => void;
  onCancel: () => void;
}

export function EnemyForm({ initial, onConfirm, onCancel }: EnemyFormProps) {
  const [form, setForm] = useState<EnemyData>(initial ?? blankEnemy());
  const [showAdvanced, setShowAdvanced] = useState(false);

  function setField<K extends keyof EnemyData>(key: K, value: EnemyData[K]) {
    setForm((prev) => ({ ...prev, [key]: value }));
  }

  function toggleDamage(
    list: 'damageResistances' | 'damageImmunities' | 'damageVulnerabilities',
    type: DamageType
  ) {
    setForm((prev) => {
      const current = prev[list];
      const next = current.includes(type)
        ? current.filter((t) => t !== type)
        : [...current, type];
      return { ...prev, [list]: next };
    });
  }

  const isValid = form.name.trim() !== '' && form.hpMax > 0 && form.ac >= 0;

  return (
    <div className="rounded-lg border border-zinc-700 bg-zinc-900 p-4 space-y-3">
      <p className="text-sm font-semibold text-foreground">
        {initial ? 'Edit Enemy' : 'Custom Enemy'}
      </p>

      {/* Required fields */}
      <div className="grid grid-cols-2 gap-3">
        <div className="col-span-2">
          <label className="text-xs text-muted-foreground">Name *</label>
          <Input
            value={form.name}
            onChange={(e) => setField('name', e.target.value)}
            placeholder="e.g. Goblin"
            className="h-8 text-sm mt-1"
          />
        </div>
        <div>
          <label className="text-xs text-muted-foreground">HP Max *</label>
          <Input
            type="number"
            min={1}
            value={form.hpMax}
            onChange={(e) => setField('hpMax', parseInt(e.target.value, 10) || 1)}
            className="h-8 text-sm mt-1"
          />
        </div>
        <div>
          <label className="text-xs text-muted-foreground">AC *</label>
          <Input
            type="number"
            min={0}
            value={form.ac}
            onChange={(e) => setField('ac', parseInt(e.target.value, 10) || 0)}
            className="h-8 text-sm mt-1"
          />
        </div>
        <div>
          <label className="text-xs text-muted-foreground">Initiative Modifier *</label>
          <Input
            type="number"
            value={form.initiativeModifier}
            onChange={(e) => setField('initiativeModifier', parseInt(e.target.value, 10) || 0)}
            className="h-8 text-sm mt-1"
          />
        </div>
        <div>
          <label className="text-xs text-muted-foreground">CR</label>
          <Input
            value={form.cr ?? ''}
            onChange={(e) => setField('cr', e.target.value)}
            placeholder="e.g. 1/2"
            className="h-8 text-sm mt-1"
          />
        </div>
      </div>

      {/* Advanced toggle */}
      <button
        type="button"
        className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors"
        onClick={() => setShowAdvanced((v) => !v)}
      >
        {showAdvanced ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
        Advanced options
      </button>

      {showAdvanced && (
        <div className="space-y-3 pt-1">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-xs text-muted-foreground">Speed</label>
              <Input
                value={form.speed ?? ''}
                onChange={(e) => setField('speed', e.target.value)}
                placeholder="30 ft."
                className="h-8 text-sm mt-1"
              />
            </div>
            <div>
              <label className="text-xs text-muted-foreground">Creature Type</label>
              <Input
                value={form.creatureType ?? ''}
                onChange={(e) => setField('creatureType', e.target.value)}
                placeholder="Humanoid"
                className="h-8 text-sm mt-1"
              />
            </div>
            <div>
              <label className="text-xs text-muted-foreground">Legendary Resistance</label>
              <Input
                type="number"
                min={0}
                max={10}
                value={form.legendaryResistance ?? 0}
                onChange={(e) =>
                  setField('legendaryResistance', parseInt(e.target.value, 10) || 0)
                }
                className="h-8 text-sm mt-1"
              />
            </div>
          </div>

          {/* Damage type selectors */}
          {(
            [
              ['damageResistances', 'Resistances', 'text-blue-400'],
              ['damageImmunities', 'Immunities', 'text-green-400'],
              ['damageVulnerabilities', 'Vulnerabilities', 'text-red-400'],
            ] as const
          ).map(([listKey, label, colorClass]) => (
            <div key={listKey}>
              <p className={`text-xs font-medium mb-1.5 ${colorClass}`}>{label}</p>
              <div className="flex flex-wrap gap-1">
                {DAMAGE_TYPES.map((type) => {
                  const isSelected = form[listKey].includes(type);
                  return (
                    <button
                      key={type}
                      type="button"
                      onClick={() => toggleDamage(listKey, type)}
                      className={`
                        px-2 py-0.5 rounded text-xs border transition-colors
                        ${isSelected
                          ? 'bg-zinc-600 border-zinc-500 text-foreground'
                          : 'bg-zinc-800 border-zinc-700 text-zinc-400 hover:bg-zinc-700'
                        }
                      `}
                    >
                      {type}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="flex gap-2 pt-1">
        <Button
          size="sm"
          onClick={() => isValid && onConfirm(form)}
          disabled={!isValid}
          className="flex-1"
        >
          {initial ? 'Save' : 'Add Enemy'}
        </Button>
        <Button size="sm" variant="outline" onClick={onCancel} className="flex-1">
          Cancel
        </Button>
      </div>
    </div>
  );
}

export function EnemySetupStep({ campaignId, enemies, onChange }: EnemySetupStepProps) {
  const [showCustomForm, setShowCustomForm] = useState(false);
  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const { data: savedEnemies } = useQuery({
    queryKey: queryKeys.enemies.list(campaignId),
    queryFn: () => enemiesApi.list(campaignId),
  });

  function addEnemy(enemy: EnemyData) {
    onChange([...enemies, enemy]);
  }

  function removeEnemy(index: number) {
    onChange(enemies.filter((_, i) => i !== index));
  }

  function updateEnemy(index: number, updated: EnemyData) {
    onChange(enemies.map((e, i) => (i === index ? updated : e)));
    setEditingIndex(null);
  }

  function fromSaved(enemy: {
    name: string;
    hpMax: number;
    ac: number;
    initiativeModifier: number;
    speed?: string | null;
    creatureType?: string | null;
    cr?: string | null;
    damageResistances: string[];
    damageImmunities: string[];
    damageVulnerabilities: string[];
    legendaryResistance: number;
    profile?: Record<string, unknown>;
    perceptionDc?: number | null;
  }): EnemyData {
    return {
      name: enemy.name,
      hpMax: enemy.hpMax,
      ac: enemy.ac,
      initiativeModifier: enemy.initiativeModifier,
      speed: enemy.speed ?? '',
      creatureType: enemy.creatureType ?? '',
      cr: enemy.cr ?? '',
      damageResistances: enemy.damageResistances ?? [],
      damageImmunities: enemy.damageImmunities ?? [],
      damageVulnerabilities: enemy.damageVulnerabilities ?? [],
      legendaryResistance: enemy.legendaryResistance ?? 0,
      profile: enemy.profile ?? {},
      perceptionDc: enemy.perceptionDc ?? null,
    };
  }

  return (
    <div className="space-y-4">
      {/* SRD search */}
      <EnemyRosterSearch
        onAdd={(enemy) => {
          addEnemy(enemy);
        }}
      />

      {/* Saved roster */}
      {!!savedEnemies?.length && (
        <div className="space-y-2">
          <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
            Saved Roster
          </p>
          {savedEnemies.map((saved) => (
            <div
              key={saved.enemyId}
              className="flex items-center gap-2 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2"
            >
              <div className="flex-1 min-w-0">
                <p className="text-sm font-medium text-foreground truncate">{saved.name}</p>
                <p className="text-xs text-muted-foreground">
                  HP {saved.hpMax} • AC {saved.ac} • Init {saved.initiativeModifier >= 0 ? '+' : ''}
                  {saved.initiativeModifier}
                </p>
              </div>
              <Button size="sm" variant="outline" onClick={() => addEnemy(fromSaved(saved))}>
                Add
              </Button>
            </div>
          ))}
        </div>
      )}

      {/* Custom enemy form */}
      {showCustomForm ? (
        <EnemyForm
          onConfirm={(enemy) => {
            addEnemy(enemy);
            setShowCustomForm(false);
          }}
          onCancel={() => setShowCustomForm(false)}
        />
      ) : (
        <Button
          variant="outline"
          size="sm"
          className="w-full"
          onClick={() => setShowCustomForm(true)}
        >
          <Plus size={14} className="mr-1.5" />
          Add Custom Enemy
        </Button>
      )}

      {/* Enemy list */}
      {enemies.length > 0 && (
        <div className="space-y-2">
          <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
            Enemies ({enemies.length})
          </p>
          {enemies.map((enemy, idx) => (
            <div key={idx}>
              {editingIndex === idx ? (
                <EnemyForm
                  initial={enemy}
                  onConfirm={(updated) => updateEnemy(idx, updated)}
                  onCancel={() => setEditingIndex(null)}
                />
              ) : (
                <div className="flex items-center gap-2 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2">
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium text-foreground truncate">{enemy.name}</p>
                    <div className="flex flex-wrap gap-2 text-xs text-muted-foreground mt-0.5">
                      <span>HP {enemy.hpMax}</span>
                      <span>AC {enemy.ac}</span>
                      <span>Init +{enemy.initiativeModifier}</span>
                      {enemy.cr && <span>CR {enemy.cr}</span>}
                      {enemy.creatureType && (
                        <Badge className="bg-zinc-800 text-zinc-400 border-zinc-700 text-[10px] px-1 py-0">
                          {enemy.creatureType}
                        </Badge>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-7 px-2 text-xs"
                      onClick={() => setEditingIndex(idx)}
                    >
                      Edit
                    </Button>
                    <button
                      onClick={() => removeEnemy(idx)}
                      className="p-1 rounded hover:bg-red-900/50 text-zinc-500 hover:text-red-400 transition-colors"
                    >
                      <X size={14} />
                    </button>
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
