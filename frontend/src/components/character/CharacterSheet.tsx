'use client';

import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { motion } from 'framer-motion';
import { Minus, Plus } from 'lucide-react';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { Button } from '@/components/ui/button';
import { characters } from '@/lib/api';
import type { CharacterDetail } from '@/lib/api';
import { queryKeys } from '@/lib/queryClient';
import { DdbSyncButton } from './DdbSyncButton';
import { RulesLookupDrawer } from './RulesLookupDrawer';
import { NotesEditor } from './NotesEditor';
import { AvatarUploader } from './AvatarUploader';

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

// ---------- Overview tab ----------

interface OverviewTabProps {
  character: CharacterDetail;
  campaignId: string;
  characterId: string;
  onOpenDrawer: (slug: string, type: 'spell' | 'condition' | 'feat') => void;
}

function OverviewTab({
  character,
  campaignId,
  characterId,
}: OverviewTabProps) {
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
            <h1 className="text-2xl font-[family-name:var(--font-display)] text-foreground leading-tight truncate">
              {character.name}
            </h1>
            <div className="flex items-center gap-2 mt-1 flex-wrap">
              <Badge variant="secondary" className="text-xs">
                {character.class} {character.level}
              </Badge>
              {character.subclass && (
                <Badge variant="outline" className="text-xs">
                  {character.subclass}
                </Badge>
              )}
            </div>
            <p className="text-sm text-muted-foreground mt-1">
              {[character.race, character.background].filter(Boolean).join(' · ')}
            </p>
          </div>
        </div>

        <div className="flex flex-col items-end gap-2">
          <DdbSyncButton
            campaignId={campaignId}
            characterId={characterId}
            lastSyncedAt={character.lastSyncedAt}
            ddbCharacterId={character.ddbCharacterId}
          />
        </div>
      </div>

      {/* HP */}
      <HpSection character={character} campaignId={campaignId} characterId={characterId} />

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
        <h2 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-2">
          Attacks
        </h2>
        <div className="space-y-2">
          {(character.attacks ?? []).length > 0 ? (
            (character.attacks ?? []).map((attack, idx) => (
              <div key={`${attack.name}-${idx}`} className="rounded-lg border border-border px-3 py-2">
                <div className="flex items-center justify-between gap-3">
                  <span className="text-sm font-medium text-foreground">{attack.name}</span>
                  <span className="text-sm text-foreground">{formatMod(attack.attackBonus)} to hit</span>
                </div>
                <p className="mt-1 text-xs text-muted-foreground">
                  {attack.damage ? `${attack.damage}${attack.damageType ? ` ${attack.damageType}` : ''}` : 'Damage varies'}
                  {attack.range ? ` · Range ${attack.range}` : ''}
                  {attack.properties.length > 0 ? ` · ${attack.properties.join(', ')}` : ''}
                  {attack.source ? ` · ${attack.source.charAt(0).toUpperCase()}${attack.source.slice(1)}` : ''}
                </p>
              </div>
            ))
          ) : (
            <div className="rounded-lg border border-border px-3 py-2 text-sm text-muted-foreground">
              No attack entries found.
            </div>
          )}
        </div>
      </div>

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
}

function TraitRow({ trait }: { trait: CharacterTrait }) {
  const [expanded, setExpanded] = useState(false);
  const hasDescription = Boolean(trait.description);
  const subtitle = [
    trait.className,
    trait.subclass,
    typeof trait.level === 'number' && trait.level > 0 ? `Level ${trait.level}` : null,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <button
      type="button"
      onClick={() => hasDescription && setExpanded((v) => !v)}
      disabled={!hasDescription}
      className={[
        'w-full text-left px-3 py-2.5 block',
        hasDescription ? 'cursor-pointer hover:bg-muted/30 transition-colors' : 'cursor-default',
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

function FeaturesTab({ character }: FeaturesTabProps) {
  const traits = (character.traits ?? []) as CharacterTrait[];

  if (traits.length === 0) {
    return (
      <div className="p-8 text-center">
        <p className="text-sm text-muted-foreground">
          No features recorded. Sync from D&amp;D Beyond to populate class,
          subclass, racial, and background features.
        </p>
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
      {TRAIT_GROUP_ORDER.map((source) => {
        const items = grouped.get(source);
        if (!items || items.length === 0) return null;
        return (
          <section key={source}>
            <h2 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-2">
              {TRAIT_GROUP_LABELS[source]}
            </h2>
            <div className="bg-card rounded-lg border border-border divide-y divide-border">
              {items.map((trait, idx) => (
                <TraitRow key={`${trait.slug}-${trait.level ?? 'x'}-${idx}`} trait={trait} />
              ))}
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
}

export function CharacterSheet({ campaignId, characterId }: CharacterSheetProps) {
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

  return (
    <>
      <Tabs defaultValue="overview" className="flex flex-col flex-1">
        <TabsList className="w-full rounded-none border-b border-border bg-card shrink-0 h-auto p-0 justify-start overflow-x-auto">
          {['overview', 'features', 'notes'].map((tab) => (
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
          />
        </TabsContent>

        <TabsContent value="features" className="mt-0 flex-1">
          <FeaturesTab
            character={character}
            campaignId={campaignId}
            characterId={characterId}
            onOpenDrawer={openDrawer}
          />
        </TabsContent>

        <TabsContent value="notes" className="mt-0 flex-1">
          <NotesEditor campaignId={campaignId} characterId={characterId} initialNotes={character.notes ?? ''} />
        </TabsContent>
      </Tabs>

      <RulesLookupDrawer
        slug={drawer.slug}
        type={drawer.type}
        open={drawer.open}
        onClose={() => setDrawer({ open: false })}
      />
    </>
  );
}
