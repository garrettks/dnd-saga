'use client';

import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { motion } from 'framer-motion';
import { Minus, Plus, Sparkles, Pencil, Trash2, Zap } from 'lucide-react';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from '@/components/ui/dialog';
import { characters } from '@/lib/api';
import type {
  AttackProfilePayload,
  CharacterDetail,
  CharacterCombatConfig,
  CharacterConditionPersistent,
  CombatRuleCover,
  CombatRuleEffect,
  CombatRulePayload,
  CombatRulePredicate,
  CombatRuleTrigger,
  CustomAttackPayload,
  CustomWeaponPayload,
} from '@/lib/api';
import { useDndStore } from '@/store';
import { queryKeys } from '@/lib/queryClient';
import { DdbSyncButton } from './DdbSyncButton';
import { RulesLookupDrawer } from './RulesLookupDrawer';
import { NotesEditor } from './NotesEditor';
import { AvatarUploader } from './AvatarUploader';
import { FeatureChargeCounter } from './FeatureChargeCounter';
import { SpellSlotPips } from './SpellSlotPips';
import { SpellsPanel } from './SpellsPanel';
import { CompanionEditDialog } from './CompanionEditDialog';
import { CompanionTraitsEditor } from './CompanionTraitsEditor';
import { CustomActionsPanel } from './CustomActionsPanel';
import { characterHasSpellcasting } from '@/lib/spellcasting';

// ---------- Local types ----------

interface DrawerState {
  open: boolean;
  slug?: string;
  type?: 'spell' | 'condition' | 'feat';
}

interface ModifierLike {
  type?: string;
  subType?: string;
  friendlySubtypeName?: string;
  value?: number;
}

interface DerivedSavingThrow {
  key: 'str' | 'dex' | 'con' | 'int' | 'wis' | 'cha';
  label: string;
  modifier: number;
  proficient: boolean;
}

interface DerivedSkill {
  key: string;
  label: string;
  ability: 'str' | 'dex' | 'con' | 'int' | 'wis' | 'cha';
  modifier: number;
  proficient: boolean;
  expertise: boolean;
}

const ABILITY_LABELS: Record<DerivedSavingThrow['key'], string> = {
  str: 'Strength',
  dex: 'Dexterity',
  con: 'Constitution',
  int: 'Intelligence',
  wis: 'Wisdom',
  cha: 'Charisma',
};

const SKILL_TO_ABILITY: Record<string, DerivedSkill['ability']> = {
  acrobatics: 'dex',
  'animal-handling': 'wis',
  arcana: 'int',
  athletics: 'str',
  deception: 'cha',
  history: 'int',
  insight: 'wis',
  intimidation: 'cha',
  investigation: 'int',
  medicine: 'wis',
  nature: 'int',
  perception: 'wis',
  performance: 'cha',
  persuasion: 'cha',
  religion: 'int',
  'sleight-of-hand': 'dex',
  stealth: 'dex',
  survival: 'wis',
};

const SKILL_LABELS: Record<string, string> = {
  acrobatics: 'Acrobatics',
  'animal-handling': 'Animal Handling',
  arcana: 'Arcana',
  athletics: 'Athletics',
  deception: 'Deception',
  history: 'History',
  insight: 'Insight',
  intimidation: 'Intimidation',
  investigation: 'Investigation',
  medicine: 'Medicine',
  nature: 'Nature',
  perception: 'Perception',
  performance: 'Performance',
  persuasion: 'Persuasion',
  religion: 'Religion',
  'sleight-of-hand': 'Sleight of Hand',
  stealth: 'Stealth',
  survival: 'Survival',
};

// ---------- Helper ----------

function mod(score: number): string {
  const m = Math.floor((score - 10) / 2);
  return m >= 0 ? `+${m}` : `${m}`;
}

function modNum(score: number): number {
  return Math.floor((score - 10) / 2);
}

function formatMod(value: number): string {
  return value >= 0 ? `+${value}` : `${value}`;
}

function cleanSubtypeName(subType?: string): string {
  if (!subType) return '';
  return subType
    .replace(/-saving-throws?$/i, '')
    .replace(/-/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .trim();
}

function getRawDdbCharacter(character: CharacterDetail): Record<string, unknown> | null {
  const raw = (character as CharacterDetail & { rawDdbJson?: unknown; raw_ddb_json?: unknown }).rawDdbJson
    ?? (character as CharacterDetail & { rawDdbJson?: unknown; raw_ddb_json?: unknown }).raw_ddb_json
    ?? null;
  return raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null;
}

function getModifiers(raw: Record<string, unknown> | null): ModifierLike[] {
  const modifiers = raw?.modifiers;
  if (!modifiers || typeof modifiers !== 'object') return [];
  return Object.values(modifiers as Record<string, unknown>).flatMap((entry) =>
    Array.isArray(entry) ? (entry as ModifierLike[]) : []
  );
}

function sumModifier(
  mods: ModifierLike[],
  subType: string,
  acceptedTypes: string[] = ['bonus']
): number {
  const types = new Set(acceptedTypes.map((t) => t.toLowerCase()));
  return mods
    .filter((m) => (m.subType ?? '').toLowerCase() === subType.toLowerCase())
    .filter((m) => types.has((m.type ?? '').toLowerCase()))
    .reduce((sum, m) => sum + (typeof m.value === 'number' ? m.value : 0), 0);
}

function hasModifier(mods: ModifierLike[], subType: string, acceptedTypes: string[]): boolean {
  const types = new Set(acceptedTypes.map((t) => t.toLowerCase()));
  return mods.some(
    (m) =>
      (m.subType ?? '').toLowerCase() === subType.toLowerCase()
      && types.has((m.type ?? '').toLowerCase())
  );
}

// ---------- Stat box ----------

function StatBox({ label, score }: { label: string; score: number }) {
  return (
    <div className="flex flex-col items-center justify-center bg-muted rounded-lg p-3 gap-0.5">
      <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
        {label}
      </span>
      <span className="text-2xl font-bold text-foreground">{score}</span>
      <span className="text-sm text-accent font-medium">{mod(score)}</span>
    </div>
  );
}

// ---------- Quick stat chip ----------

function QuickStat({ label, value }: { label: string; value: string | number | null }) {
  return (
    <div className="flex flex-col items-center bg-muted rounded-lg py-2 px-3 min-w-[60px]">
      <span className="text-lg font-bold text-foreground">{value ?? '—'}</span>
      <span className="text-xs text-muted-foreground text-center">{label}</span>
    </div>
  );
}

// ---------- HP Section ----------

interface HpSectionProps {
  character: CharacterDetail;
  campaignId: string;
  characterId: string;
}

function HpSection({ character, campaignId, characterId }: HpSectionProps) {
  const queryClient = useQueryClient();

  const hpMutation = useMutation({
    mutationFn: (data: { hpCurrent?: number; hpTemp?: number; hpMax?: number }) =>
      characters.update(campaignId, characterId, data),
    onMutate: async (data) => {
      await queryClient.cancelQueries({
        queryKey: queryKeys.characters.detail(campaignId, characterId),
      });
      const previous = queryClient.getQueryData<CharacterDetail>(
        queryKeys.characters.detail(campaignId, characterId),
      );
      if (previous) {
        queryClient.setQueryData<CharacterDetail>(
          queryKeys.characters.detail(campaignId, characterId),
          { ...previous, ...data },
        );
      }
      return { previous };
    },
    onError: (_err, _vars, context) => {
      if (context?.previous) {
        queryClient.setQueryData(
          queryKeys.characters.detail(campaignId, characterId),
          context.previous,
        );
      }
    },
    onSuccess: (updated) => {
      queryClient.setQueryData<CharacterDetail>(
        queryKeys.characters.detail(campaignId, characterId),
        (prev) => (prev ? { ...prev, ...updated } : prev),
      );
    },
  });

  const hpCurrent = character.hpCurrent ?? 0;
  const hpMax = character.hpMax ?? 1;
  const hpTemp = character.hpTemp ?? 0;

  const hpPercent = Math.min(100, Math.max(0, (hpCurrent / hpMax) * 100));

  function adjustHp(delta: number) {
    const next = Math.max(0, Math.min(hpMax, hpCurrent + delta));
    if (next !== hpCurrent) {
      hpMutation.mutate({ hpCurrent: next });
    }
  }

  function adjustTemp(delta: number) {
    const next = Math.max(0, hpTemp + delta);
    if (next !== hpTemp) {
      hpMutation.mutate({ hpTemp: next });
    }
  }

  return (
    <div className="space-y-3">
      {/* HP Bar */}
      <div className="relative h-4 bg-muted rounded-full overflow-hidden">
        <motion.div
          className="absolute inset-y-0 left-0 bg-primary rounded-full"
          initial={false}
          animate={{ width: `${hpPercent}%` }}
          transition={{ type: 'spring', stiffness: 120, damping: 18 }}
        />
      </div>

      {/* HP Controls */}
      <div className="flex items-center gap-4">
        <div className="flex items-center gap-2 flex-1">
          <Button
            variant="outline"
            size="sm"
            onClick={() => adjustHp(-1)}
            disabled={hpMutation.isPending || hpCurrent <= 0}
            className="h-8 w-8 p-0"
            aria-label="Take 1 damage"
          >
            <Minus className="h-3.5 w-3.5" />
          </Button>

          <div className="flex-1 text-center">
            <span className="text-2xl font-bold text-foreground">{hpCurrent}</span>
            <span className="text-lg text-muted-foreground"> / {hpMax}</span>
            <p className="text-xs text-muted-foreground mt-0.5">Hit Points</p>
          </div>

          <Button
            variant="outline"
            size="sm"
            onClick={() => adjustHp(1)}
            disabled={hpMutation.isPending || hpCurrent >= hpMax}
            className="h-8 w-8 p-0"
            aria-label="Heal 1 HP"
          >
            <Plus className="h-3.5 w-3.5" />
          </Button>
        </div>

        {/* Temp HP */}
        <div className="flex flex-col items-center gap-1 border-l border-border pl-4">
          <div className="flex items-center gap-1.5">
            <Button
              variant="outline"
              size="sm"
              onClick={() => adjustTemp(-1)}
              disabled={hpMutation.isPending || hpTemp <= 0}
              className="h-6 w-6 p-0"
              aria-label="Remove 1 temp HP"
            >
              <Minus className="h-2.5 w-2.5" />
            </Button>
            <span className="text-lg font-bold text-foreground w-8 text-center">{hpTemp}</span>
            <Button
              variant="outline"
              size="sm"
              onClick={() => adjustTemp(1)}
              disabled={hpMutation.isPending}
              className="h-6 w-6 p-0"
              aria-label="Add 1 temp HP"
            >
              <Plus className="h-2.5 w-2.5" />
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">Temp HP</p>
        </div>
      </div>
    </div>
  );
}

// ---------- Loading skeleton ----------

function CharacterSheetSkeleton() {
  return (
    <div className="space-y-6 p-4">
      <div className="flex items-start justify-between">
        <div className="space-y-2">
          <Skeleton className="h-8 w-48" />
          <Skeleton className="h-5 w-32" />
          <Skeleton className="h-4 w-40" />
        </div>
        <Skeleton className="h-9 w-36" />
      </div>
      <Skeleton className="h-4 w-full rounded-full" />
      <div className="grid grid-cols-3 gap-2">
        {[0, 1, 2, 3, 4, 5].map((n) => (
          <Skeleton key={n} className="h-20" />
        ))}
      </div>
      <div className="flex gap-2">
        {[0, 1, 2, 3].map((n) => (
          <Skeleton key={n} className="h-14 w-16" />
        ))}
      </div>
    </div>
  );
}

// ---------- Custom Attack Dialog ----------

const ABILITY_OPTIONS = [
  { value: 'str', label: 'Strength' },
  { value: 'dex', label: 'Dexterity' },
  { value: 'con', label: 'Constitution' },
  { value: 'int', label: 'Intelligence' },
  { value: 'wis', label: 'Wisdom' },
  { value: 'cha', label: 'Charisma' },
  { value: 'none', label: 'None (flat bonus only)' },
] as const;

const DAMAGE_TYPES = [
  'acid','bludgeoning','cold','fire','force','lightning',
  'necrotic','piercing','poison','psychic','radiant','slashing','thunder',
];

const AOE_TYPES = ['cone','sphere','cube','line','cylinder'] as const;
const SAVE_ABILITIES = ['Str','Dex','Con','Int','Wis','Cha'] as const;

const emptyForm = (): CustomAttackPayload => ({
  name: '',
  abilityModifier: 'str',
  proficient: true,
  attackBonusOverride: null,
  damage: null,
  damageType: null,
  secondaryDamage: null,
  secondaryDamageType: null,
  isMelee: true,
  rangeNormal: null,
  rangeLong: null,
  aoeType: null,
  aoeSize: null,
  properties: [],
  isSpell: false,
  saveAbility: null,
  saveDcOverride: null,
  notes: null,
  displayOrder: 0,
});

interface CustomAttackDialogProps {
  open: boolean;
  onClose: () => void;
  campaignId: string;
  characterId: string;
  initial?: CustomAttackPayload & { id?: string };
}

function CustomAttackDialog({ open, onClose, campaignId, characterId, initial }: CustomAttackDialogProps) {
  const queryClient = useQueryClient();
  const [form, setForm] = useState<CustomAttackPayload & { id?: string }>(initial ?? emptyForm());
  const isEdit = !!form.id;

  // Reset form when dialog opens with new data
  useState(() => { if (open) setForm(initial ?? emptyForm()); });

  const saveMutation = useMutation<void>({
    mutationFn: async () => {
      if (isEdit) {
        await characters.updateAttack(campaignId, characterId, form.id!, form);
      } else {
        await characters.createAttack(campaignId, characterId, form);
      }
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.characters.detail(campaignId, characterId) });
      onClose();
    },
  });

  function field(key: keyof CustomAttackPayload) {
    return {
      value: (form[key] ?? '') as string,
      onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => {
        const raw = e.target.value;
        setForm(f => ({ ...f, [key]: raw === '' ? null : raw }));
      },
    };
  }

  function numField(key: keyof CustomAttackPayload) {
    return {
      value: form[key] != null ? String(form[key]) : '',
      onChange: (e: React.ChangeEvent<HTMLInputElement>) => {
        const n = e.target.value === '' ? null : parseInt(e.target.value, 10);
        setForm(f => ({ ...f, [key]: isNaN(n as number) ? null : n }));
      },
    };
  }

  function boolField(key: keyof CustomAttackPayload) {
    return {
      checked: !!form[key],
      onChange: (e: React.ChangeEvent<HTMLInputElement>) =>
        setForm(f => ({ ...f, [key]: e.target.checked })),
    };
  }

  const inputClass = 'h-8 text-sm';
  const selectClass = 'h-8 text-sm w-full rounded-md border border-input bg-background px-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';
  const labelClass = 'text-xs text-muted-foreground mb-1 block';

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent className="max-w-lg max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{isEdit ? 'Edit' : 'Add'} Custom Attack</DialogTitle>
        </DialogHeader>

        <div className="space-y-4 py-2">
          {/* Name */}
          <div>
            <label className={labelClass}>Name *</label>
            <Input className={inputClass} placeholder="e.g. Venom Strike" {...field('name')} />
          </div>

          {/* To-hit */}
          <div className="rounded-md border border-border p-3 space-y-3">
            <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">To Hit</p>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelClass}>Ability Modifier</label>
                <select className={selectClass}
                  value={form.abilityModifier}
                  onChange={e => setForm(f => ({ ...f, abilityModifier: e.target.value as CustomAttackPayload['abilityModifier'] }))}>
                  {ABILITY_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                </select>
              </div>
              <div>
                <label className={labelClass}>Flat Bonus Override</label>
                <Input className={inputClass} type="number" placeholder="e.g. 5" {...numField('attackBonusOverride')} />
              </div>
            </div>
            <label className="flex items-center gap-2 text-sm cursor-pointer">
              <input type="checkbox" {...boolField('proficient')} />
              Add proficiency bonus
            </label>
          </div>

          {/* Damage */}
          <div className="rounded-md border border-border p-3 space-y-3">
            <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Damage</p>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelClass}>Damage Dice</label>
                <Input className={inputClass} placeholder="e.g. 2d6+3" {...field('damage')} />
              </div>
              <div>
                <label className={labelClass}>Damage Type</label>
                <select className={selectClass} {...field('damageType')}>
                  <option value="">— none —</option>
                  {DAMAGE_TYPES.map(t => <option key={t} value={t}>{t}</option>)}
                </select>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelClass}>Secondary Damage</label>
                <Input className={inputClass} placeholder="e.g. 1d4" {...field('secondaryDamage')} />
              </div>
              <div>
                <label className={labelClass}>Secondary Type</label>
                <select className={selectClass} {...field('secondaryDamageType')}>
                  <option value="">— none —</option>
                  {DAMAGE_TYPES.map(t => <option key={t} value={t}>{t}</option>)}
                </select>
              </div>
            </div>
          </div>

          {/* Range */}
          <div className="rounded-md border border-border p-3 space-y-3">
            <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Range</p>
            <label className="flex items-center gap-2 text-sm cursor-pointer">
              <input type="checkbox" {...boolField('isMelee')} />
              Melee attack
            </label>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelClass}>Normal Range (ft)</label>
                <Input className={inputClass} type="number" placeholder="e.g. 30" {...numField('rangeNormal')} />
              </div>
              <div>
                <label className={labelClass}>Long Range (ft)</label>
                <Input className={inputClass} type="number" placeholder="e.g. 60" {...numField('rangeLong')} />
              </div>
            </div>
          </div>

          {/* AoE */}
          <div className="rounded-md border border-border p-3 space-y-3">
            <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Area of Effect</p>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelClass}>AoE Shape</label>
                <select className={selectClass}
                  value={form.aoeType ?? ''}
                  onChange={e => setForm(f => ({ ...f, aoeType: e.target.value as CustomAttackPayload['aoeType'] || null }))}>
                  <option value="">— none —</option>
                  {AOE_TYPES.map(t => <option key={t} value={t}>{t}</option>)}
                </select>
              </div>
              <div>
                <label className={labelClass}>AoE Size (ft)</label>
                <Input className={inputClass} type="number" placeholder="e.g. 15" {...numField('aoeSize')} />
              </div>
            </div>
          </div>

          {/* Saving throw */}
          <div className="rounded-md border border-border p-3 space-y-3">
            <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Saving Throw</p>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelClass}>Save Ability</label>
                <select className={selectClass}
                  value={form.saveAbility ?? ''}
                  onChange={e => setForm(f => ({ ...f, saveAbility: e.target.value as CustomAttackPayload['saveAbility'] || null }))}>
                  <option value="">— none —</option>
                  {SAVE_ABILITIES.map(a => <option key={a} value={a}>{a}</option>)}
                </select>
              </div>
              <div>
                <label className={labelClass}>Save DC Override</label>
                <Input className={inputClass} type="number" placeholder="e.g. 14" {...numField('saveDcOverride')} />
              </div>
            </div>
          </div>

          {/* Flags & Properties */}
          <div className="rounded-md border border-border p-3 space-y-3">
            <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Properties</p>
            <label className="flex items-center gap-2 text-sm cursor-pointer">
              <input type="checkbox" {...boolField('isSpell')} />
              This is a spell attack
            </label>
            <div>
              <label className={labelClass}>Properties (comma-separated)</label>
              <Input
                className={inputClass}
                placeholder="e.g. Finesse, Light, Thrown"
                value={form.properties.join(', ')}
                onChange={e => setForm(f => ({
                  ...f,
                  properties: e.target.value.split(',').map(s => s.trim()).filter(Boolean),
                }))}
              />
            </div>
          </div>

          {/* Notes */}
          <div>
            <label className={labelClass}>Notes</label>
            <textarea
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm min-h-[60px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring resize-none"
              placeholder="Optional description or usage note..."
              value={form.notes ?? ''}
              onChange={e => setForm(f => ({ ...f, notes: e.target.value || null }))}
            />
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" size="sm" onClick={onClose}>Cancel</Button>
          <Button
            size="sm"
            disabled={!form.name.trim() || saveMutation.isPending}
            onClick={() => saveMutation.mutate()}
          >
            {saveMutation.isPending ? 'Saving…' : isEdit ? 'Save Changes' : 'Add Attack'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

type CombatRuleFormState = CombatRulePayload & { id?: string };

const EMPTY_RULE_FORM: CombatRuleFormState = {
  name: '',
  trigger: 'attack_roll',
  predicate: {},
  effect: {},
  priority: 0,
  active: true,
  notes: null,
};

const PREDICATE_KEYS = new Set([
  'attackIds',
  'attackNames',
  'attackSources',
  'damageTypes',
  'attackRange',
  'attackPropertiesAny',
  'attackPropertiesAll',
  'attackPropertiesNone',
  'isSpellAttack',
  'isWeaponAttack',
  'targetCover',
  'flanking',
  'rangedInMelee',
  'attackerConditionsAny',
  'attackerConditionsAll',
  'attackerConditionsNone',
  'targetConditionsAny',
  'targetConditionsAll',
  'targetConditionsNone',
  'activeFeaturesAny',
  'activeFeaturesAll',
  'activeFeaturesNone',
  'targetIds',
]);

const EFFECT_KEYS = new Set([
  'advantage',
  'attackBonus',
  'attackRollDice',
  'targetCoverAcBonus',
  'damageBonus',
  'extraDice',
  'reason',
]);

function commaList(value: string): string[] | undefined {
  const items = value.split(',').map((v) => v.trim()).filter(Boolean);
  return items.length > 0 ? items : undefined;
}

function listText(value: string[] | undefined): string {
  return (value ?? []).join(', ');
}

function unsupportedKeys(value: object | undefined, allowed: Set<string>): string[] {
  return Object.keys(value ?? {}).filter((key) => !allowed.has(key));
}

function cleanRule(rule: CombatRuleFormState): CombatRulePayload {
  const predicate = Object.fromEntries(
    Object.entries(rule.predicate).filter(([, value]) => {
      if (value === undefined || value === null || value === '') return false;
      if (Array.isArray(value)) return value.length > 0;
      return true;
    })
  ) as CombatRulePredicate;
  const effect = Object.fromEntries(
    Object.entries(rule.effect).filter(([, value]) => {
      if (value === undefined || value === null || value === '') return false;
      if (typeof value === 'object' && !Array.isArray(value)) {
        return Object.values(value).every((entry) => entry !== undefined && entry !== null && entry !== '');
      }
      return true;
    })
  ) as CombatRuleEffect;
  return {
    name: rule.name.trim(),
    trigger: rule.trigger,
    predicate,
    effect,
    priority: rule.priority ?? 0,
    active: rule.active ?? true,
    notes: rule.notes?.trim() || null,
  };
}

const COMMON_RULE_TEMPLATES: CombatRulePayload[] = [
  {
    name: 'Reckless Attack Advantage',
    trigger: 'attack_roll',
    predicate: { attackNames: ['Reckless Attack', 'Reckless Greataxe'], attackRange: 'melee' },
    effect: { advantage: 'advantage', reason: 'Reckless Attack' },
    priority: 20,
    active: true,
    notes: 'Create or rename an attack profile to match this template, or edit the attackNames predicate.',
  },
  {
    name: 'Berserker Frenzy Rider',
    trigger: 'damage_roll',
    predicate: { activeFeaturesAny: ['rage'], damageTypes: ['bludgeoning', 'piercing', 'slashing'] },
    effect: { extraDice: { count: 2, faces: 6 }, reason: 'Frenzy while raging' },
    priority: 10,
    active: true,
    notes: 'Useful for Shivsy-style Berserker rage riders; adjust dice as the feature scales.',
  },
  {
    name: 'Half Cover',
    trigger: 'attack_roll',
    predicate: { targetCover: 'half' },
    effect: { targetCoverAcBonus: 2, reason: 'Target has half cover' },
    priority: 30,
    active: true,
    notes: '5e cover: half cover adds +2 AC against the attack.',
  },
  {
    name: 'Three-Quarters Cover',
    trigger: 'attack_roll',
    predicate: { targetCover: 'three_quarters' },
    effect: { targetCoverAcBonus: 5, reason: 'Target has three-quarters cover' },
    priority: 30,
    active: true,
    notes: '5e cover: three-quarters cover adds +5 AC against the attack.',
  },
  {
    name: 'Bless',
    trigger: 'attack_roll',
    predicate: { activeFeaturesAny: ['bless'] },
    effect: { attackRollDice: { count: 1, faces: 4, mode: 'add' }, reason: 'Bless' },
    priority: 10,
    active: true,
    notes: 'Adds 1d4 to attack rolls while Bless is active.',
  },
  {
    name: 'Bane',
    trigger: 'attack_roll',
    predicate: { activeFeaturesAny: ['bane'] },
    effect: { attackRollDice: { count: 1, faces: 4, mode: 'subtract' }, reason: 'Bane' },
    priority: 10,
    active: true,
    notes: 'Subtracts 1d4 from attack rolls while Bane is active.',
  },
  {
    name: 'Power Attack',
    trigger: 'attack_roll',
    predicate: { attackPropertiesAny: ['Heavy'] },
    effect: { attackBonus: -5, damageBonus: 10, reason: 'Power attack tradeoff' },
    priority: 10,
    active: true,
    notes: 'Great Weapon Master / Sharpshooter-style -5 to hit, +10 damage.',
  },
];

function CombatConfigPanel({ campaignId, characterId }: { campaignId: string; characterId: string }) {
  const queryClient = useQueryClient();
  const [weapon, setWeapon] = useState<CustomWeaponPayload>({
    name: '',
    damage: '',
    damageType: 'slashing',
    rangeNormal: null,
    rangeLong: null,
    properties: [],
  });
  const [profile, setProfile] = useState<AttackProfilePayload>({
    ...emptyForm(),
    name: '',
    weaponId: null,
  });
  const [rule, setRule] = useState<CombatRuleFormState>(EMPTY_RULE_FORM);
  const [ruleError, setRuleError] = useState<string | null>(null);

  const configQ = useQuery({
    queryKey: ['character-combat-config', campaignId, characterId],
    queryFn: () => characters.getCombatConfig(campaignId, characterId),
  });

  function invalidate() {
    void queryClient.invalidateQueries({ queryKey: ['character-combat-config', campaignId, characterId] });
    void queryClient.invalidateQueries({ queryKey: queryKeys.characters.detail(campaignId, characterId) });
  }

  const createWeapon = useMutation({
    mutationFn: () => characters.createWeapon(campaignId, characterId, weapon),
    onSuccess: () => {
      setWeapon({ name: '', damage: '', damageType: 'slashing', rangeNormal: null, rangeLong: null, properties: [] });
      invalidate();
    },
  });

  const createProfile = useMutation({
    mutationFn: () => characters.createAttackProfile(campaignId, characterId, profile),
    onSuccess: () => {
      setProfile({ ...emptyForm(), name: '', weaponId: null });
      invalidate();
    },
  });

  const createRule = useMutation({
    mutationFn: async () => {
      const predicateUnsupported = unsupportedKeys(rule.predicate as object, PREDICATE_KEYS);
      const effectUnsupported = unsupportedKeys(rule.effect as object, EFFECT_KEYS);
      if (predicateUnsupported.length > 0 || effectUnsupported.length > 0) {
        throw new Error(`Unsupported rule fields: ${[...predicateUnsupported, ...effectUnsupported].join(', ')}`);
      }
      const payload = cleanRule(rule);
      if (rule.id) {
        await characters.updateCombatRule(campaignId, characterId, rule.id, payload);
      } else {
        await characters.createCombatRule(campaignId, characterId, payload);
      }
    },
    onSuccess: () => {
      setRuleError(null);
      setRule(EMPTY_RULE_FORM);
      invalidate();
    },
    onError: (err) => setRuleError(err instanceof Error ? err.message : 'Unable to save rule'),
  });

  const deleteWeapon = useMutation({
    mutationFn: (weaponId: string) => characters.deleteWeapon(campaignId, characterId, weaponId),
    onSuccess: invalidate,
  });
  const deleteProfile = useMutation({
    mutationFn: (profileId: string) => characters.deleteAttackProfile(campaignId, characterId, profileId),
    onSuccess: invalidate,
  });
  const deleteRule = useMutation({
    mutationFn: (ruleId: string) => characters.deleteCombatRule(campaignId, characterId, ruleId),
    onSuccess: invalidate,
  });
  const inputClass = 'h-8 text-sm';
  const labelClass = 'text-xs text-muted-foreground mb-1 block';
  const rulePredicateUnsupported = unsupportedKeys(rule.predicate as object, PREDICATE_KEYS);
  const ruleEffectUnsupported = unsupportedKeys(rule.effect as object, EFFECT_KEYS);
  const hasUnsupportedRuleFields = rulePredicateUnsupported.length > 0 || ruleEffectUnsupported.length > 0;

  function setPredicate<K extends keyof CombatRulePredicate>(key: K, value: CombatRulePredicate[K] | undefined) {
    setRule((r) => {
      const next = { ...r.predicate };
      if (value === undefined || (Array.isArray(value) && value.length === 0)) delete next[key];
      else next[key] = value;
      return { ...r, predicate: next };
    });
  }

  function setEffect<K extends keyof CombatRuleEffect>(key: K, value: CombatRuleEffect[K] | undefined) {
    setRule((r) => {
      const next = { ...r.effect };
      if (value === undefined || value === null || value === '') delete next[key];
      else next[key] = value;
      return { ...r, effect: next };
    });
  }

  function setBooleanPredicate(key: 'flanking' | 'rangedInMelee', value: string) {
    setPredicate(key, value === 'any' ? undefined : value === 'true');
  }

  function setAttackKind(value: string) {
    setRule((r) => ({
      ...r,
      predicate: {
        ...r.predicate,
        isSpellAttack: value === 'spell' ? true : undefined,
        isWeaponAttack: value === 'weapon' ? true : undefined,
      },
    }));
  }

  function applyRuleTemplate(template: CombatRulePayload) {
    setRule({ ...template });
    setRuleError(null);
  }

  function editRule(existing: CharacterCombatConfig['rules'][number]) {
    setRule({
      id: existing.id,
      name: existing.name,
      trigger: existing.trigger,
      predicate: existing.predicate,
      effect: existing.effect,
      priority: existing.priority,
      active: existing.active,
      notes: existing.notes ?? null,
    });
    setRuleError(null);
  }

  return (
    <div className="rounded-lg border border-border p-3 space-y-4">
      <div>
        <h2 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
          Combat Config
        </h2>
        <p className="mt-1 text-xs text-muted-foreground">
          Per-character weapons, attack profiles, and declarative rules used by encounter attacks.
        </p>
      </div>

      <div className="grid gap-3 md:grid-cols-3">
        <div className="space-y-2">
          <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Weapon</p>
          <Input className={inputClass} placeholder="Greataxe of Sparks" value={weapon.name} onChange={(e) => setWeapon((w) => ({ ...w, name: e.target.value }))} />
          <div className="grid grid-cols-2 gap-2">
            <Input className={inputClass} placeholder="1d12" value={weapon.damage ?? ''} onChange={(e) => setWeapon((w) => ({ ...w, damage: e.target.value || null }))} />
            <Input className={inputClass} placeholder="slashing" value={weapon.damageType ?? ''} onChange={(e) => setWeapon((w) => ({ ...w, damageType: e.target.value || null }))} />
          </div>
          <Input
            className={inputClass}
            placeholder="Heavy, Cleave"
            value={weapon.properties.join(', ')}
            onChange={(e) => setWeapon((w) => ({ ...w, properties: e.target.value.split(',').map((p) => p.trim()).filter(Boolean) }))}
          />
          <Button size="sm" className="w-full" disabled={!weapon.name.trim() || createWeapon.isPending} onClick={() => createWeapon.mutate()}>
            Add Weapon
          </Button>
        </div>

        <div className="space-y-2">
          <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Attack Profile</p>
          <Input className={inputClass} placeholder="Reckless Greataxe" value={profile.name} onChange={(e) => setProfile((p) => ({ ...p, name: e.target.value }))} />
          <select
            className="h-8 text-sm w-full rounded-md border border-input bg-background px-2"
            value={profile.weaponId ?? ''}
            onChange={(e) => setProfile((p) => ({ ...p, weaponId: e.target.value || null }))}
          >
            <option value="">No linked weapon</option>
            {(configQ.data?.weapons ?? []).map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
          </select>
          <div className="grid grid-cols-2 gap-2">
            <Input className={inputClass} placeholder="1d12+3" value={profile.damage ?? ''} onChange={(e) => setProfile((p) => ({ ...p, damage: e.target.value || null }))} />
            <Input className={inputClass} placeholder="slashing" value={profile.damageType ?? ''} onChange={(e) => setProfile((p) => ({ ...p, damageType: e.target.value || null }))} />
          </div>
          <Button size="sm" className="w-full" disabled={!profile.name.trim() || createProfile.isPending} onClick={() => createProfile.mutate()}>
            Add Profile
          </Button>
        </div>

        <div className="space-y-2">
          <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Rule</p>
          <Input className={inputClass} placeholder="Rage damage" value={rule.name} onChange={(e) => setRule((r) => ({ ...r, name: e.target.value }))} />
          <select
            className="h-8 text-sm w-full rounded-md border border-input bg-background px-2"
            value={rule.trigger}
            onChange={(e) => setRule((r) => ({ ...r, trigger: e.target.value as CombatRuleTrigger }))}
          >
            <option value="attack_roll">Attack roll</option>
            <option value="damage_roll">Damage roll</option>
          </select>
          <div className="rounded-md border border-border p-2 space-y-2">
            <p className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">When this applies</p>
            <Input className={inputClass} placeholder="Attack names: Reckless Greataxe" value={listText(rule.predicate.attackNames)} onChange={(e) => setPredicate('attackNames', commaList(e.target.value))} />
            <Input className={inputClass} placeholder="Damage types: slashing, piercing" value={listText(rule.predicate.damageTypes)} onChange={(e) => setPredicate('damageTypes', commaList(e.target.value))} />
            <Input className={inputClass} placeholder="Attack properties: Heavy, Thrown" value={listText(rule.predicate.attackPropertiesAny)} onChange={(e) => setPredicate('attackPropertiesAny', commaList(e.target.value))} />
            <div className="grid grid-cols-2 gap-2">
              <select className="h-8 text-sm rounded-md border border-input bg-background px-2" value={rule.predicate.attackRange ?? ''} onChange={(e) => setPredicate('attackRange', e.target.value ? e.target.value as 'melee' | 'ranged' : undefined)}>
                <option value="">Any range</option>
                <option value="melee">Melee</option>
                <option value="ranged">Ranged</option>
              </select>
              <select className="h-8 text-sm rounded-md border border-input bg-background px-2" value={rule.predicate.isSpellAttack ? 'spell' : rule.predicate.isWeaponAttack ? 'weapon' : 'any'} onChange={(e) => setAttackKind(e.target.value)}>
                <option value="any">Any attack</option>
                <option value="weapon">Weapon attack</option>
                <option value="spell">Spell attack</option>
              </select>
            </div>
            <div className="grid grid-cols-3 gap-2">
              <select className="h-8 text-sm rounded-md border border-input bg-background px-2" value={rule.predicate.targetCover ?? ''} onChange={(e) => setPredicate('targetCover', e.target.value ? e.target.value as CombatRuleCover : undefined)}>
                <option value="">Any cover</option>
                <option value="none">No cover</option>
                <option value="half">Half</option>
                <option value="three_quarters">3/4</option>
                <option value="total">Total</option>
              </select>
              <select className="h-8 text-sm rounded-md border border-input bg-background px-2" value={rule.predicate.flanking === undefined ? 'any' : String(rule.predicate.flanking)} onChange={(e) => setBooleanPredicate('flanking', e.target.value)}>
                <option value="any">Flanking?</option>
                <option value="true">Flanking</option>
                <option value="false">Not flanking</option>
              </select>
              <select className="h-8 text-sm rounded-md border border-input bg-background px-2" value={rule.predicate.rangedInMelee === undefined ? 'any' : String(rule.predicate.rangedInMelee)} onChange={(e) => setBooleanPredicate('rangedInMelee', e.target.value)}>
                <option value="any">Near foe?</option>
                <option value="true">Ranged in melee</option>
                <option value="false">Not near foe</option>
              </select>
            </div>
            <Input className={inputClass} placeholder="Active features: rage, bless" value={listText(rule.predicate.activeFeaturesAny)} onChange={(e) => setPredicate('activeFeaturesAny', commaList(e.target.value))} />
            <Input className={inputClass} placeholder="Attacker conditions: poisoned, prone" value={listText(rule.predicate.attackerConditionsAny)} onChange={(e) => setPredicate('attackerConditionsAny', commaList(e.target.value))} />
            <Input className={inputClass} placeholder="Target conditions: prone, restrained" value={listText(rule.predicate.targetConditionsAny)} onChange={(e) => setPredicate('targetConditionsAny', commaList(e.target.value))} />
          </div>
          <div className="rounded-md border border-border p-2 space-y-2">
            <p className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">What it does</p>
            <select className="h-8 text-sm w-full rounded-md border border-input bg-background px-2" value={rule.effect.advantage ?? ''} onChange={(e) => setEffect('advantage', e.target.value ? e.target.value as 'advantage' | 'disadvantage' : undefined)}>
              <option value="">No advantage change</option>
              <option value="advantage">Grant advantage</option>
              <option value="disadvantage">Grant disadvantage</option>
            </select>
            <div className="grid grid-cols-2 gap-2">
              <Input className={inputClass} type="number" placeholder="Attack bonus" value={rule.effect.attackBonus ?? ''} onChange={(e) => setEffect('attackBonus', e.target.value === '' ? undefined : parseInt(e.target.value, 10))} />
              <Input className={inputClass} type="number" placeholder="Damage bonus" value={rule.effect.damageBonus ?? ''} onChange={(e) => setEffect('damageBonus', e.target.value === '' ? undefined : parseInt(e.target.value, 10))} />
            </div>
            <div className="grid grid-cols-3 gap-2">
              <Input className={inputClass} type="number" min={1} placeholder="Roll dice #" value={rule.effect.attackRollDice?.count ?? ''} onChange={(e) => setEffect('attackRollDice', e.target.value === '' ? undefined : { count: parseInt(e.target.value, 10), faces: rule.effect.attackRollDice?.faces ?? 4, mode: rule.effect.attackRollDice?.mode ?? 'add' })} />
              <Input className={inputClass} type="number" min={2} placeholder="d4" value={rule.effect.attackRollDice?.faces ?? ''} onChange={(e) => setEffect('attackRollDice', e.target.value === '' ? undefined : { count: rule.effect.attackRollDice?.count ?? 1, faces: parseInt(e.target.value, 10), mode: rule.effect.attackRollDice?.mode ?? 'add' })} />
              <select className="h-8 text-sm rounded-md border border-input bg-background px-2" value={rule.effect.attackRollDice?.mode ?? 'add'} onChange={(e) => setEffect('attackRollDice', { count: rule.effect.attackRollDice?.count ?? 1, faces: rule.effect.attackRollDice?.faces ?? 4, mode: e.target.value as 'add' | 'subtract' })}>
                <option value="add">Add</option>
                <option value="subtract">Subtract</option>
              </select>
            </div>
            <div className="grid grid-cols-3 gap-2">
              <Input className={inputClass} type="number" min={1} placeholder="Extra dice #" value={rule.effect.extraDice?.count ?? ''} onChange={(e) => setEffect('extraDice', e.target.value === '' ? undefined : { count: parseInt(e.target.value, 10), faces: rule.effect.extraDice?.faces ?? 6 })} />
              <Input className={inputClass} type="number" min={2} placeholder="d6" value={rule.effect.extraDice?.faces ?? ''} onChange={(e) => setEffect('extraDice', e.target.value === '' ? undefined : { count: rule.effect.extraDice?.count ?? 1, faces: parseInt(e.target.value, 10) })} />
              <select className="h-8 text-sm rounded-md border border-input bg-background px-2" value={rule.effect.targetCoverAcBonus ?? ''} onChange={(e) => setEffect('targetCoverAcBonus', e.target.value === '' ? undefined : parseInt(e.target.value, 10))}>
                <option value="">Cover AC</option>
                <option value="0">+0</option>
                <option value="2">+2</option>
                <option value="5">+5</option>
              </select>
            </div>
            <Input className={inputClass} placeholder="Reason shown in combat log" value={rule.effect.reason ?? ''} onChange={(e) => setEffect('reason', e.target.value || undefined)} />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <Input className={inputClass} type="number" placeholder="Priority" value={rule.priority ?? 0} onChange={(e) => setRule((r) => ({ ...r, priority: parseInt(e.target.value, 10) || 0 }))} />
            <label className="flex h-8 items-center gap-2 rounded-md border border-input px-2 text-xs">
              <input type="checkbox" checked={rule.active ?? true} onChange={(e) => setRule((r) => ({ ...r, active: e.target.checked }))} />
              Active
            </label>
          </div>
          <Input className={inputClass} placeholder="Notes" value={rule.notes ?? ''} onChange={(e) => setRule((r) => ({ ...r, notes: e.target.value || null }))} />
          {hasUnsupportedRuleFields && (
            <p className="text-xs text-destructive">
              Unsupported fields: {[...rulePredicateUnsupported, ...ruleEffectUnsupported].join(', ')}
            </p>
          )}
          {ruleError && <p className="text-xs text-destructive">{ruleError}</p>}
          <div className="grid grid-cols-2 gap-2">
            <Button size="sm" variant="outline" disabled={!rule.id} onClick={() => setRule(EMPTY_RULE_FORM)}>
              New
            </Button>
            <Button size="sm" disabled={!rule.name.trim() || createRule.isPending || hasUnsupportedRuleFields} onClick={() => createRule.mutate()}>
              {rule.id ? 'Save Rule' : 'Add Rule'}
            </Button>
          </div>
        </div>
      </div>

      <div className="rounded-md border border-border p-2">
        <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Templates</p>
        <div className="mt-2 flex flex-wrap gap-2">
          {COMMON_RULE_TEMPLATES.map((template) => (
            <Button
              key={template.name}
              variant="outline"
              size="sm"
              onClick={() => applyRuleTemplate(template)}
            >
              Use {template.name}
            </Button>
          ))}
        </div>
        <p className="mt-1 text-[11px] text-muted-foreground">
          Presets fill the rule form; review and save when ready.
        </p>
      </div>

      <div className="grid gap-2 md:grid-cols-3">
        <div className="space-y-1">
          <label className={labelClass}>Weapons</label>
          {(configQ.data?.weapons ?? []).map((w) => (
            <div key={w.id} className="flex items-center justify-between rounded border border-border px-2 py-1 text-xs">
              <span>{w.name} {w.damage ? `· ${w.damage}` : ''}</span>
              <Button variant="ghost" size="sm" className="h-6 w-6 p-0" onClick={() => deleteWeapon.mutate(w.id)}><Trash2 className="h-3 w-3" /></Button>
            </div>
          ))}
        </div>
        <div className="space-y-1">
          <label className={labelClass}>Profiles</label>
          {(configQ.data?.attackProfiles ?? []).map((p) => (
            <div key={p.id} className="flex items-center justify-between rounded border border-border px-2 py-1 text-xs">
              <span>{p.name} {p.damage ? `· ${p.damage}` : ''}</span>
              <Button variant="ghost" size="sm" className="h-6 w-6 p-0" onClick={() => deleteProfile.mutate(p.id)}><Trash2 className="h-3 w-3" /></Button>
            </div>
          ))}
        </div>
        <div className="space-y-1">
          <label className={labelClass}>Rules</label>
          {(configQ.data?.rules ?? []).map((r) => (
            <div key={r.id} className="flex items-center justify-between rounded border border-border px-2 py-1 text-xs">
              <span>{r.name} · {r.trigger}</span>
              <div className="flex items-center gap-1">
                <Button variant="ghost" size="sm" className="h-6 w-6 p-0" onClick={() => editRule(r)}><Pencil className="h-3 w-3" /></Button>
                <Button variant="ghost" size="sm" className="h-6 w-6 p-0" onClick={() => deleteRule.mutate(r.id)}><Trash2 className="h-3 w-3" /></Button>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

// ---------- Overview tab ----------

interface OverviewTabProps {
  character: CharacterDetail;
  campaignId: string;
  characterId: string;
  onOpenDrawer: (slug: string, type: 'spell' | 'condition' | 'feat') => void;
  isDm?: boolean;
}

function OverviewTab({
  character,
  campaignId,
  characterId,
  isDm = false,
}: OverviewTabProps) {
  const queryClient = useQueryClient();
  const canEditSheet = isDm && character.kind === 'companion';
  const [companionEditOpen, setCompanionEditOpen] = useState(false);
  const [attackDialog, setAttackDialog] = useState<{
    open: boolean;
    initial?: CustomAttackPayload & { id?: string };
  }>({ open: false });

  const deleteAttackMutation = useMutation({
    mutationFn: (attackId: string) => characters.deleteAttack(campaignId, characterId, attackId),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: queryKeys.characters.detail(campaignId, characterId) }),
  });

  const slotMutation = useMutation({
    mutationFn: (newSlots: Record<string, number>) =>
      characters.updateResources(campaignId, characterId, { spellSlots: newSlots }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: queryKeys.characters.detail(campaignId, characterId) }),
  });

  const slotLevels = Object.entries(character.spellSlotsMax ?? {})
    .map(([lvl, max]) => ({ level: Number(lvl), max: Number(max) }))
    .filter((s) => s.max > 0)
    .sort((a, b) => a.level - b.level);

  function handleSlotToggle(level: number, newCurrent: number) {
    slotMutation.mutate({ ...(character.spellSlots ?? {}), [String(level)]: newCurrent });
  }

  const { data: persistentConditions = [] } = useQuery<CharacterConditionPersistent[]>({
    queryKey: queryKeys.characters.conditions(campaignId, characterId),
    queryFn: () => characters.getConditions(campaignId, characterId),
    enabled: !!campaignId && !!characterId,
  });

  const currentUser = useDndStore((s) => s.currentUser);
  const isOwner = !!currentUser && character.ownerUserId === currentUser.userId;
  const isAssignedCompanion =
    !!currentUser && character.kind === 'companion' && character.assignedUserId === currentUser.userId;
  const canEditIdentity = isOwner || isAssignedCompanion;
  const [editingSubclass, setEditingSubclass] = useState(false);
  const [subclassDraft, setSubclassDraft] = useState('');
  const subclassMutation = useMutation({
    mutationFn: (subclass: string | null) =>
      characters.update(campaignId, characterId, { subclass }),
    onSuccess: (updated) => {
      queryClient.setQueryData<CharacterDetail>(
        queryKeys.characters.detail(campaignId, characterId),
        (prev) => (prev ? { ...prev, ...updated } : prev),
      );
      setEditingSubclass(false);
    },
  });

  const avatarUrl = character.avatarUrl ?? character.avatar_url ?? null;
  const savingThrowData = character.savingThrows ?? {};
  const skillData = character.skills ?? {};
  const savingThrows: DerivedSavingThrow[] = (Object.keys(ABILITY_LABELS) as DerivedSavingThrow['key'][]).map((key) => {
    const entry = savingThrowData[key];
    return {
      key,
      label: ABILITY_LABELS[key],
      modifier: typeof entry?.mod === 'number' ? entry.mod : modNum(character[key]),
      proficient: Boolean(entry?.proficient),
    };
  });
  const skills: DerivedSkill[] = Object.entries(skillData)
    .map(([key, entry]) => ({
      key,
      label: SKILL_LABELS[key] ?? cleanSubtypeName(key),
      ability: (entry.ability as DerivedSkill['ability']) ?? SKILL_TO_ABILITY[key] ?? 'int',
      modifier: typeof entry.mod === 'number' ? entry.mod : 0,
      proficient: Boolean(entry.proficient),
      expertise: Boolean(entry.expertise),
    }))
    .sort((a, b) => a.label.localeCompare(b.label));
  const passivePerception = character.passivePerception ?? null;
  const passiveInsight = character.passiveInsight ?? null;
  const passiveInvestigation = character.passiveInvestigation ?? null;
  const senses = Object.entries(character.senses ?? {})
    .filter(([, value]) => typeof value === 'number' && value > 0)
    .map(([name, value]) => `${cleanSubtypeName(name)} ${value} ft`);
  const prof = character.proficiencies;
  const languages = [...(prof?.languages ?? [])].sort((a, b) => a.localeCompare(b));
  const tools = [...(prof?.tools ?? [])].sort((a, b) => a.localeCompare(b));
  const armorProfs = [...(prof?.armor ?? [])].sort((a, b) => a.localeCompare(b));
  const weaponProfs = [...(prof?.weapons ?? [])].sort((a, b) => a.localeCompare(b));
  const resistanceSet = new Set(character.damageResistances ?? []);
  const immunitySet = new Set(character.damageImmunities ?? []);
  const vulnerabilitySet = new Set(character.damageVulnerabilities ?? []);
  const conditionImmunitySet = new Set(character.conditionImmunities ?? []);
  const hitDice = (character.hitDice ?? [])
    .map((entry) => `${entry.remaining}/${entry.total}${entry.die} ${entry.class}`)
    .join(' · ');

  return (
    <div className="space-y-6 p-4">
      {/* Header */}
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0">
          <AvatarUploader campaignId={campaignId} characterId={characterId} avatarUrl={avatarUrl} />
          <div className="min-w-0">
            <div className="flex items-center gap-2 min-w-0">
              <h1 className="text-2xl font-[family-name:var(--font-display)] text-foreground leading-tight truncate">
                {character.name}
              </h1>
              {character.inspiration ? (
                <span title="Inspiration" className="shrink-0 text-amber-400">
                  <Sparkles className="h-5 w-5" aria-hidden />
                </span>
              ) : null}
            </div>
            <div className="flex items-center gap-2 mt-1 flex-wrap">
              <Badge variant="secondary" className="text-xs">
                {character.class} {character.level}
              </Badge>
              {character.kind === 'companion' && (
                <Badge variant="default" className="text-xs">
                  Companion
                </Badge>
              )}
              {editingSubclass ? (
                <form
                  className="flex items-center gap-1"
                  onSubmit={(e) => {
                    e.preventDefault();
                    subclassMutation.mutate(subclassDraft.trim() || null);
                  }}
                >
                  <Input
                    className="h-6 text-xs w-36 px-2"
                    autoFocus
                    value={subclassDraft}
                    onChange={(e) => setSubclassDraft(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Escape') setEditingSubclass(false); }}
                    placeholder="Subclass name…"
                    maxLength={100}
                    disabled={subclassMutation.isPending}
                  />
                  <Button type="submit" size="sm" variant="ghost" className="h-6 px-2 text-xs"
                    disabled={subclassMutation.isPending}>
                    {subclassMutation.isPending ? '…' : 'Save'}
                  </Button>
                  <Button type="button" size="sm" variant="ghost" className="h-6 px-2 text-xs"
                    onClick={() => setEditingSubclass(false)}>
                    Cancel
                  </Button>
                </form>
              ) : (
                <div className="flex items-center gap-1">
                  {character.subclass ? (
                    <Badge variant="outline" className="text-xs">{character.subclass}</Badge>
                  ) : canEditIdentity ? (
                    <span className="text-xs text-muted-foreground italic">No subclass</span>
                  ) : null}
                  {canEditIdentity && (
                    <button
                      type="button"
                      aria-label="Edit subclass"
                      className="text-muted-foreground hover:text-foreground transition-colors"
                      onClick={() => { setSubclassDraft(character.subclass ?? ''); setEditingSubclass(true); }}
                    >
                      <Pencil className="h-3 w-3" />
                    </button>
                  )}
                </div>
              )}
            </div>
            <p className="text-sm text-muted-foreground mt-1">
              {[character.race, character.background].filter(Boolean).join(' · ')}
            </p>
          </div>
        </div>

        {character.kind !== 'companion' ? (
          <div className="flex flex-col items-end gap-2">
            <DdbSyncButton
              campaignId={campaignId}
              characterId={characterId}
              lastSyncedAt={character.lastSyncedAt}
              ddbCharacterId={character.ddbCharacterId}
            />
          </div>
        ) : canEditSheet ? (
          <div className="flex flex-col items-end gap-2">
            <Button
              variant="outline"
              size="sm"
              className="h-8"
              onClick={() => setCompanionEditOpen(true)}
            >
              <Pencil className="h-3.5 w-3.5 mr-1.5" />
              Edit Sheet
            </Button>
          </div>
        ) : null}
      </div>

      {canEditSheet && (
        <CompanionEditDialog
          campaignId={campaignId}
          character={character}
          open={companionEditOpen}
          onOpenChange={setCompanionEditOpen}
        />
      )}

      {/* HP */}
      <HpSection character={character} campaignId={campaignId} characterId={characterId} />

      {persistentConditions.length > 0 && (
        <div>
          <h2 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-2">
            Conditions
          </h2>
          <div className="flex flex-wrap gap-2">
            {persistentConditions.map((c) => (
              <Badge
                key={c.id}
                variant="secondary"
                className="text-xs font-normal"
                title={
                  [c.source ? `Source: ${c.source}` : null, c.notes ?? null]
                    .filter(Boolean)
                    .join('\n') || undefined
                }
              >
                {c.condition}
              </Badge>
            ))}
          </div>
        </div>
      )}

      {/* Ability scores */}
      <div>
        <h2 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-2">
          Ability Scores
        </h2>
        <div className="grid grid-cols-3 gap-2">
          <StatBox label="STR" score={character.str} />
          <StatBox label="DEX" score={character.dex} />
          <StatBox label="CON" score={character.con} />
          <StatBox label="INT" score={character.int} />
          <StatBox label="WIS" score={character.wis} />
          <StatBox label="CHA" score={character.cha} />
        </div>
      </div>

      {/* Quick stats */}
      <div>
        <h2 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-2">
          Combat Stats
        </h2>
        <div className="flex gap-2 flex-wrap">
          <QuickStat label="AC" value={character.ac} />
          <QuickStat
            label="Speed"
            value={character.speed != null ? `${character.speed} ft` : null}
          />
          <QuickStat
            label="Initiative"
            value={
              character.initiativeModifier != null
                ? character.initiativeModifier >= 0
                  ? `+${character.initiativeModifier}`
                  : `${character.initiativeModifier}`
                : null
            }
          />
          <QuickStat
            label="Prof. Bonus"
            value={
              character.proficiencyBonus != null ? `+${character.proficiencyBonus}` : null
            }
          />
        </div>
      </div>

      {slotLevels.length > 0 && (
        <div>
          <h2 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-2 flex items-center gap-1.5">
            <Zap className="h-3.5 w-3.5 text-blue-400" />
            Spell Slots
          </h2>
          <div className="bg-card rounded-lg border border-border divide-y divide-border">
            {slotLevels.map(({ level, max }) => {
              const ordinals = ['1st','2nd','3rd','4th','5th','6th','7th','8th','9th'];
              const current = Number(character.spellSlots?.[String(level)] ?? max);
              return (
                <div key={level} className="flex items-center gap-3 px-3 py-1.5">
                  <span className="text-xs text-muted-foreground w-7 shrink-0">{ordinals[level - 1]}</span>
                  <SpellSlotPips
                    level={level}
                    current={current}
                    max={max}
                    onToggle={(val) => handleSlotToggle(level, val)}
                    isUpdating={slotMutation.isPending}
                  />
                </div>
              );
            })}
          </div>
        </div>
      )}

      <div>
        <h2 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-2">
          Passive Scores
        </h2>
        <div className="flex gap-2 flex-wrap">
          <QuickStat label="Passive Perception" value={passivePerception} />
          <QuickStat label="Passive Insight" value={passiveInsight} />
          <QuickStat label="Passive Investigation" value={passiveInvestigation} />
          <QuickStat label="Hit Dice" value={hitDice || '—'} />
        </div>
      </div>

      <div>
        <h2 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-2">
          Saving Throws
        </h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {savingThrows.map((save) => (
            <div key={save.key} className="flex items-center justify-between rounded-lg border border-border px-3 py-2">
              <span className="text-sm text-foreground">{save.label}</span>
              <div className="flex items-center gap-2">
                {save.proficient && <Badge variant="secondary" className="text-[10px]">Prof</Badge>}
                <span className="text-sm font-semibold text-foreground">{formatMod(save.modifier)}</span>
              </div>
            </div>
          ))}
        </div>
      </div>

      <div>
        <h2 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-2">
          Skills
        </h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {skills.map((skill) => (
            <div key={skill.key} className="flex items-center justify-between rounded-lg border border-border px-3 py-2">
              <span className="text-sm text-foreground">{skill.label}</span>
              <div className="flex items-center gap-2">
                {skill.expertise ? (
                  <Badge variant="default" className="text-[10px]">Exp</Badge>
                ) : skill.proficient ? (
                  <Badge variant="secondary" className="text-[10px]">Prof</Badge>
                ) : null}
                <span className="text-sm font-semibold text-foreground">{formatMod(skill.modifier)}</span>
              </div>
            </div>
          ))}
        </div>
      </div>

      <div>
        <h2 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-2">
          Senses & Defenses
        </h2>
        <div className="space-y-2 text-sm">
          <div className="rounded-lg border border-border px-3 py-2">
            <span className="text-muted-foreground">Senses: </span>
            <span className="text-foreground">{senses.join(', ')}</span>
          </div>
          <div className="rounded-lg border border-border px-3 py-2">
            <span className="text-muted-foreground">Resistances: </span>
            <span className="text-foreground">{Array.from(resistanceSet).join(', ') || 'None'}</span>
          </div>
          <div className="rounded-lg border border-border px-3 py-2">
            <span className="text-muted-foreground">Immunities: </span>
            <span className="text-foreground">{Array.from(immunitySet).join(', ') || 'None'}</span>
          </div>
          <div className="rounded-lg border border-border px-3 py-2">
            <span className="text-muted-foreground">Condition Immunities: </span>
            <span className="text-foreground">{Array.from(conditionImmunitySet).join(', ') || 'None'}</span>
          </div>
          <div className="rounded-lg border border-border px-3 py-2">
            <span className="text-muted-foreground">Vulnerabilities: </span>
            <span className="text-foreground">{Array.from(vulnerabilitySet).join(', ') || 'None'}</span>
          </div>
          <div className="rounded-lg border border-border px-3 py-2">
            <span className="text-muted-foreground">Conditions: </span>
            <span className="text-foreground">{(character.activeConditions ?? []).join(', ') || 'None'}</span>
          </div>
          <div className="rounded-lg border border-border px-3 py-2">
            <span className="text-muted-foreground">Inspiration: </span>
            <span className="text-foreground">{character.inspiration ? 'Yes' : 'No'}</span>
          </div>
          <div className="rounded-lg border border-border px-3 py-2">
            <span className="text-muted-foreground">Languages: </span>
            <span className="text-foreground">{languages.join(', ') || 'None'}</span>
          </div>
          <div className="rounded-lg border border-border px-3 py-2">
            <span className="text-muted-foreground">Tools & Kits: </span>
            <span className="text-foreground">{tools.join(', ') || 'None'}</span>
          </div>
          <div className="rounded-lg border border-border px-3 py-2">
            <span className="text-muted-foreground">Armor Training: </span>
            <span className="text-foreground">{armorProfs.join(', ') || 'None'}</span>
          </div>
          <div className="rounded-lg border border-border px-3 py-2">
            <span className="text-muted-foreground">Weapon Training: </span>
            <span className="text-foreground">{weaponProfs.join(', ') || 'None'}</span>
          </div>
        </div>
      </div>

      <div>
        <div className="flex items-center justify-between mb-2">
          <h2 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
            Attacks
          </h2>
          <Button
            variant="ghost"
            size="sm"
            className="h-6 px-2 text-xs"
            onClick={() => setAttackDialog({ open: true, initial: undefined })}
          >
            <Plus className="h-3 w-3 mr-1" />
            Add
          </Button>
        </div>
        <div className="space-y-2">
          {(character.attacks ?? []).length > 0 ? (
            (character.attacks ?? []).map((attack, idx) => (
              <div key={attack.id ?? `${attack.name}-${idx}`} className="rounded-lg border border-border px-3 py-2">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm font-medium text-foreground">{attack.name}</span>
                      {attack.source === 'custom' && (
                        <Badge variant="outline" className="text-[10px] py-0 h-4">custom</Badge>
                      )}
                      {attack.isSpell && (
                        <Badge variant="outline" className="text-[10px] py-0 h-4">spell</Badge>
                      )}
                    </div>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      {attack.saveAbility
                        ? `DC ${attack.saveDc ?? '?'} ${attack.saveAbility} save`
                        : `${formatMod(attack.attackBonus)} to hit`}
                      {attack.damage
                        ? ` · ${attack.damage}${attack.damageType ? ` ${attack.damageType}` : ''}`
                        : ''}
                      {attack.secondaryDamage
                        ? ` + ${attack.secondaryDamage}${attack.secondaryDamageType ? ` ${attack.secondaryDamageType}` : ''}`
                        : ''}
                      {attack.range ? ` · ${attack.range}` : ''}
                      {attack.aoeType ? ` · ${attack.aoeSize ?? '?'}ft ${attack.aoeType}` : ''}
                      {attack.properties && attack.properties.length > 0 ? ` · ${attack.properties.join(', ')}` : ''}
                    </p>
                    {attack.notes && (
                      <p className="mt-0.5 text-xs text-muted-foreground italic">{attack.notes}</p>
                    )}
                  </div>
                  {attack.source === 'custom' && attack.id && (
                    <div className="flex items-center gap-1 shrink-0">
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-6 w-6 p-0"
                        onClick={() => setAttackDialog({
                          open: true,
                          initial: {
                            id: attack.id,
                            name: attack.name,
                            abilityModifier: 'str',
                            proficient: true,
                            attackBonusOverride: attack.attackBonus,
                            damage: attack.damage,
                            damageType: attack.damageType,
                            secondaryDamage: attack.secondaryDamage ?? null,
                            secondaryDamageType: attack.secondaryDamageType ?? null,
                            isMelee: attack.isMelee ?? true,
                            rangeNormal: null,
                            rangeLong: null,
                            aoeType: (attack.aoeType as CustomAttackPayload['aoeType']) ?? null,
                            aoeSize: attack.aoeSize ?? null,
                            properties: attack.properties ?? [],
                            isSpell: attack.isSpell ?? false,
                            saveAbility: (attack.saveAbility as CustomAttackPayload['saveAbility']) ?? null,
                            saveDcOverride: attack.saveDc ?? null,
                            notes: attack.notes ?? null,
                            displayOrder: 0,
                          },
                        })}
                      >
                        <Pencil className="h-3 w-3" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-6 w-6 p-0 text-destructive hover:text-destructive"
                        disabled={deleteAttackMutation.isPending}
                        onClick={() => deleteAttackMutation.mutate(attack.id!)}
                      >
                        <Trash2 className="h-3 w-3" />
                      </Button>
                    </div>
                  )}
                </div>
              </div>
            ))
          ) : (
            <div className="rounded-lg border border-border px-3 py-2 text-sm text-muted-foreground">
              No attack entries found.
            </div>
          )}
        </div>
      </div>

      <CustomAttackDialog
        open={attackDialog.open}
        onClose={() => setAttackDialog({ open: false })}
        campaignId={campaignId}
        characterId={characterId}
        initial={attackDialog.initial}
      />

      <CustomActionsPanel
        campaignId={campaignId}
        characterId={characterId}
        character={character}
        isDm={isDm}
      />

      <CombatConfigPanel campaignId={campaignId} characterId={characterId} />

      {/* Currency */}
      {character.currency && (
        <div>
          <h2 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-2">
            Currency
          </h2>
          <div className="flex gap-3 flex-wrap text-sm">
            {(
              [
                ['pp', 'Platinum'],
                ['gp', 'Gold'],
                ['ep', 'Electrum'],
                ['sp', 'Silver'],
                ['cp', 'Copper'],
              ] as const
            ).map(([key, label]) => (
              <div key={key} className="flex flex-col items-center bg-muted rounded-lg px-3 py-2">
                <span className="font-bold text-foreground">
                  {character.currency![key]}
                </span>
                <span className="text-xs text-muted-foreground">{label}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// ---------- Features tab ----------

interface CharacterTrait {
  source: 'class' | 'subclass' | 'race' | 'feat' | 'background';
  className?: string;
  subclass?: string;
  name: string;
  slug: string;
  description: string;
  level?: number | null;
}

const TRAIT_GROUP_ORDER: CharacterTrait['source'][] = [
  'class',
  'subclass',
  'race',
  'feat',
  'background',
];

const TRAIT_GROUP_LABELS: Record<CharacterTrait['source'], string> = {
  class: 'Class Features',
  subclass: 'Subclass Features',
  race: 'Racial Traits',
  feat: 'Feats',
  background: 'Background Feature',
};

interface FeaturesTabProps {
  character: CharacterDetail;
  campaignId: string;
  characterId: string;
  onOpenDrawer: (slug: string, type: 'spell' | 'condition' | 'feat') => void;
  isDm?: boolean;
}

function TraitRow({ trait, onLookup }: { trait: CharacterTrait; onLookup?: () => void }) {
  const [expanded, setExpanded] = useState(false);
  const hasDescription = Boolean(trait.description);
  const isClickable = hasDescription || Boolean(onLookup);
  const subtitle = [
    trait.className,
    trait.subclass,
    typeof trait.level === 'number' && trait.level > 0 ? `Level ${trait.level}` : null,
  ]
    .filter(Boolean)
    .join(' · ');

  function handleClick() {
    if (hasDescription) {
      setExpanded((v) => !v);
    } else if (onLookup) {
      onLookup();
    }
  }

  return (
    <button
      type="button"
      onClick={isClickable ? handleClick : undefined}
      disabled={!isClickable}
      className={[
        'w-full text-left px-3 py-2.5 block',
        isClickable ? 'cursor-pointer hover:bg-muted/30 transition-colors' : 'cursor-default',
      ].join(' ')}
    >
      <div className="text-sm font-medium text-foreground">{trait.name}</div>
      {subtitle && (
        <div className="text-xs text-muted-foreground mt-0.5">{subtitle}</div>
      )}
      {hasDescription && (
        <p
          className={[
            'text-xs text-muted-foreground mt-1',
            expanded ? 'whitespace-pre-wrap' : 'line-clamp-2',
          ].join(' ')}
        >
          {trait.description}
        </p>
      )}
    </button>
  );
}

function FeaturesTab({ character, campaignId, characterId, onOpenDrawer, isDm = false }: FeaturesTabProps) {
  const queryClient = useQueryClient();
  const canEditSheet = isDm && character.kind === 'companion';
  const traits = (character.traits ?? []) as CharacterTrait[];

  // Build a name-keyed map from character.features for charge tracking
  const featureByName = new Map<string, {
    remaining: number;
    max: number;
    rawName: string;
  }>();
  for (const f of character.features ?? []) {
    const rawName = ((f as unknown as { featureName?: string }).featureName ?? f.name ?? '');
    const key = rawName.toLowerCase();
    const max = f.usesMax ?? 0;
    if (key && max > 0) {
      featureByName.set(key, { remaining: f.usesRemaining ?? 0, max, rawName });
    }
  }

  const featuresMut = useMutation({
    mutationFn: (updated: Array<{ featureName: string; usesRemaining: number }>) =>
      characters.updateResources(campaignId, characterId, { features: updated }),
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: queryKeys.characters.detail(campaignId, characterId),
      });
    },
  });

  function updateCharge(rawName: string, delta: number) {
    const allFeatures = character.features ?? [];
    const updated = allFeatures.map((f) => {
      const name = ((f as unknown as { featureName?: string }).featureName ?? f.name ?? '');
      const newRemaining =
        name.toLowerCase() === rawName.toLowerCase()
          ? Math.max(0, Math.min(f.usesMax ?? 0, (f.usesRemaining ?? 0) + delta))
          : (f.usesRemaining ?? 0);
      return { featureName: name, usesRemaining: newRemaining };
    });
    featuresMut.mutate(updated);
  }

  if (traits.length === 0) {
    return (
      <div className="p-4 space-y-4">
        {canEditSheet && (
          <CompanionTraitsEditor
            campaignId={campaignId}
            character={character}
          />
        )}
        <div className="p-8 text-center">
          <p className="text-sm text-muted-foreground">
            {canEditSheet
              ? 'No features recorded yet. Add class features, traits, and feats above.'
              : 'No features recorded. Sync from D&\u0044 Beyond to populate class, subclass, racial, and background features.'}
          </p>
        </div>
      </div>
    );
  }

  const grouped = new Map<CharacterTrait['source'], CharacterTrait[]>();
  for (const trait of traits) {
    const bucket = grouped.get(trait.source) ?? [];
    bucket.push(trait);
    grouped.set(trait.source, bucket);
  }

  return (
    <div className="p-4 space-y-6">
      {canEditSheet && (
        <CompanionTraitsEditor campaignId={campaignId} character={character} />
      )}
      {TRAIT_GROUP_ORDER.map((source) => {
        const items = grouped.get(source);
        if (!items || items.length === 0) return null;
        return (
          <section key={source}>
            <h2 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-2">
              {TRAIT_GROUP_LABELS[source]}
            </h2>
            <div className="bg-card rounded-lg border border-border divide-y divide-border">
              {items.map((trait, idx) => {
                const featureData = featureByName.get(trait.name.toLowerCase());
                const key = `${trait.slug}-${trait.level ?? 'x'}-${idx}`;
                // Only use the external feats API for actual D&D feats — class/subclass/
                // race/background features are not in that catalog and would 404.
                const isFeat = trait.source === 'feat';
                const lookup = isFeat && trait.slug
                  ? () => onOpenDrawer(trait.slug, 'feat')
                  : undefined;
                if (featureData) {
                  return (
                    <div key={key} className="px-3">
                      <FeatureChargeCounter
                        name={trait.name}
                        description={trait.description || undefined}
                        charges={featureData.remaining}
                        chargesMax={featureData.max}
                        onDecrement={() => updateCharge(featureData.rawName, -1)}
                        onIncrement={() => updateCharge(featureData.rawName, 1)}
                        isUpdating={featuresMut.isPending}
                        onLookup={lookup}
                      />
                    </div>
                  );
                }
                return (
                  <TraitRow
                    key={key}
                    trait={trait}
                    onLookup={lookup}
                  />
                );
              })}
            </div>
          </section>
        );
      })}
    </div>
  );
}

// ---------- CharacterSheet ----------

interface CharacterSheetProps {
  campaignId: string;
  characterId: string;
  /** When true, unlocks full companion sheet authoring (DM viewing a companion). */
  isDm?: boolean;
}

export function CharacterSheet({ campaignId, characterId, isDm = false }: CharacterSheetProps) {
  const [drawer, setDrawer] = useState<DrawerState>({ open: false });

  const {
    data: character,
    isLoading,
    isError,
    refetch,
  } = useQuery<CharacterDetail>({
    queryKey: queryKeys.characters.detail(campaignId, characterId),
    queryFn: () => characters.get(campaignId, characterId),
    enabled: !!campaignId && !!characterId,
  });

  function openDrawer(slug: string, type: 'spell' | 'condition' | 'feat') {
    setDrawer({ open: true, slug, type });
  }

  if (isLoading) {
    return <CharacterSheetSkeleton />;
  }

  if (isError || !character) {
    return (
      <div className="flex flex-col items-center gap-4 p-8 text-center">
        <p className="text-destructive text-sm">Failed to load character sheet.</p>
        <Button variant="outline" size="sm" onClick={() => void refetch()}>
          Retry
        </Button>
      </div>
    );
  }

  const showSpellsTab = character.kind === 'companion' || characterHasSpellcasting(character);
  const sheetTabs = showSpellsTab
    ? ['overview', 'features', 'spells', 'notes']
    : ['overview', 'features', 'notes'];

  return (
    <>
      <Tabs defaultValue="overview" className="flex flex-col flex-1">
        <TabsList className="w-full rounded-none border-b border-border bg-card shrink-0 h-auto p-0 justify-start overflow-x-auto">
          {sheetTabs.map((tab) => (
            <TabsTrigger
              key={tab}
              value={tab}
              className="capitalize shrink-0 rounded-none border-b-2 border-transparent data-[state=active]:border-primary data-[state=active]:bg-transparent px-4 py-2.5 text-sm"
            >
              {tab}
            </TabsTrigger>
          ))}
        </TabsList>

        <TabsContent value="overview" className="mt-0 flex-1">
          <OverviewTab
            character={character}
            campaignId={campaignId}
            characterId={characterId}
            onOpenDrawer={openDrawer}
            isDm={isDm}
          />
        </TabsContent>

        <TabsContent value="features" className="mt-0 flex-1">
          <FeaturesTab
            character={character}
            campaignId={campaignId}
            characterId={characterId}
            onOpenDrawer={openDrawer}
            isDm={isDm}
          />
        </TabsContent>

        {showSpellsTab && (
          <TabsContent value="spells" className="mt-0 flex-1">
            <SpellsPanel campaignId={campaignId} characterId={characterId} />
          </TabsContent>
        )}

        <TabsContent value="notes" className="mt-0 flex-1 overflow-y-auto">
          <div className="p-4 space-y-4">
            {character.backstory && (
              <div>
                <h2 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-2">Backstory</h2>
                <div className="rounded-lg border border-border px-3 py-2 text-sm text-foreground whitespace-pre-wrap">
                  {character.backstory}
                </div>
              </div>
            )}
            <div>
              <h2 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-2">Personal Notes</h2>
              <NotesEditor campaignId={campaignId} characterId={characterId} initialNotes={character.notes ?? ''} />
            </div>
          </div>
        </TabsContent>
      </Tabs>

      <RulesLookupDrawer
        slug={drawer.slug}
        type={drawer.type}
        open={drawer.open}
        onClose={() => setDrawer({ open: false })}
        characterSpells={character.spells ?? undefined}
      />
    </>
  );
}
