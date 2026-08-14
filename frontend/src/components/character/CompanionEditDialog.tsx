'use client';

import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { characters } from '@/lib/api';
import type { CharacterDetail, CharacterPatch } from '@/lib/api';
import { queryKeys } from '@/lib/queryClient';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

const ABILITIES = [
  ['str', 'STR'],
  ['dex', 'DEX'],
  ['con', 'CON'],
  ['int', 'INT'],
  ['wis', 'WIS'],
  ['cha', 'CHA'],
] as const;

type AbilityKey = (typeof ABILITIES)[number][0];

const SKILLS: Array<{ key: string; label: string; ability: AbilityKey }> = [
  { key: 'acrobatics', label: 'Acrobatics', ability: 'dex' },
  { key: 'animal-handling', label: 'Animal Handling', ability: 'wis' },
  { key: 'arcana', label: 'Arcana', ability: 'int' },
  { key: 'athletics', label: 'Athletics', ability: 'str' },
  { key: 'deception', label: 'Deception', ability: 'cha' },
  { key: 'history', label: 'History', ability: 'int' },
  { key: 'insight', label: 'Insight', ability: 'wis' },
  { key: 'intimidation', label: 'Intimidation', ability: 'cha' },
  { key: 'investigation', label: 'Investigation', ability: 'int' },
  { key: 'medicine', label: 'Medicine', ability: 'wis' },
  { key: 'nature', label: 'Nature', ability: 'int' },
  { key: 'perception', label: 'Perception', ability: 'wis' },
  { key: 'performance', label: 'Performance', ability: 'cha' },
  { key: 'persuasion', label: 'Persuasion', ability: 'cha' },
  { key: 'religion', label: 'Religion', ability: 'int' },
  { key: 'sleight-of-hand', label: 'Sleight of Hand', ability: 'dex' },
  { key: 'stealth', label: 'Stealth', ability: 'dex' },
  { key: 'survival', label: 'Survival', ability: 'wis' },
];

const SENSE_KEYS = ['darkvision', 'blindsight', 'tremorsense', 'truesight'] as const;
const SPELL_LEVELS = [1, 2, 3, 4, 5, 6, 7, 8, 9] as const;

function abilityMod(score: number): number {
  return Math.floor((score - 10) / 2);
}

function parseList(value: string): string[] {
  return value
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function slugify(name: string): string {
  return name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

interface SkillDraft {
  proficient: boolean;
  expertise: boolean;
}

interface SpellDraft {
  name: string;
  level: number;
  prepared: boolean;
}

interface FormState {
  name: string;
  class: string;
  subclass: string;
  race: string;
  background: string;
  level: number;
  abilities: Record<AbilityKey, number>;
  ac: number;
  hpMax: number;
  speed: number;
  initiativeModifier: number;
  proficiencyBonus: number;
  passivePerception: number;
  passiveInsight: number;
  passiveInvestigation: number;
  inspiration: boolean;
  saves: Record<AbilityKey, boolean>;
  skills: Record<string, SkillDraft>;
  damageResistances: string;
  damageImmunities: string;
  damageVulnerabilities: string;
  conditionImmunities: string;
  senses: Record<(typeof SENSE_KEYS)[number], number>;
  languages: string;
  tools: string;
  armor: string;
  weapons: string;
  spellSlotsMax: Record<number, number>;
  spells: SpellDraft[];
  backstory: string;
}

function buildInitialState(c: CharacterDetail): FormState {
  const saves = {} as Record<AbilityKey, boolean>;
  for (const [key] of ABILITIES) {
    saves[key] = Boolean(c.savingThrows?.[key]?.proficient);
  }
  const skills: Record<string, SkillDraft> = {};
  for (const s of SKILLS) {
    const entry = c.skills?.[s.key];
    skills[s.key] = {
      proficient: Boolean(entry?.proficient),
      expertise: Boolean(entry?.expertise),
    };
  }
  const senses = {} as Record<(typeof SENSE_KEYS)[number], number>;
  for (const key of SENSE_KEYS) {
    const raw = (c.senses as Record<string, number> | null)?.[key];
    senses[key] = typeof raw === 'number' ? raw : 0;
  }
  const spellSlotsMax: Record<number, number> = {};
  for (const lvl of SPELL_LEVELS) {
    spellSlotsMax[lvl] = Number(c.spellSlotsMax?.[String(lvl)] ?? 0);
  }
  const spells: SpellDraft[] = (c.spells ?? []).map((sp) => ({
    name: sp.name,
    level: sp.level,
    prepared: sp.prepared,
  }));

  return {
    name: c.name ?? '',
    class: c.class ?? '',
    subclass: c.subclass ?? '',
    race: c.race ?? '',
    background: c.background ?? '',
    level: c.level ?? 1,
    abilities: {
      str: c.str ?? 10,
      dex: c.dex ?? 10,
      con: c.con ?? 10,
      int: c.int ?? 10,
      wis: c.wis ?? 10,
      cha: c.cha ?? 10,
    },
    ac: c.ac ?? 10,
    hpMax: c.hpMax ?? 1,
    speed: c.speed ?? 30,
    initiativeModifier: c.initiativeModifier ?? 0,
    proficiencyBonus: c.proficiencyBonus ?? 2,
    passivePerception: c.passivePerception ?? 10,
    passiveInsight: c.passiveInsight ?? 10,
    passiveInvestigation: c.passiveInvestigation ?? 10,
    inspiration: Boolean(c.inspiration),
    saves,
    skills,
    damageResistances: (c.damageResistances ?? []).join(', '),
    damageImmunities: (c.damageImmunities ?? []).join(', '),
    damageVulnerabilities: (c.damageVulnerabilities ?? []).join(', '),
    conditionImmunities: (c.conditionImmunities ?? []).join(', '),
    senses,
    languages: (c.proficiencies?.languages ?? []).join(', '),
    tools: (c.proficiencies?.tools ?? []).join(', '),
    armor: (c.proficiencies?.armor ?? []).join(', '),
    weapons: (c.proficiencies?.weapons ?? []).join(', '),
    spellSlotsMax,
    spells,
    backstory: c.backstory ?? '',
  };
}

interface Props {
  campaignId: string;
  character: CharacterDetail;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

const inputClass = 'h-8 text-sm mt-1';
const sectionTitle =
  'text-xs font-semibold text-muted-foreground uppercase tracking-wider';

export function CompanionEditDialog({ campaignId, character, open, onOpenChange }: Props) {
  const queryClient = useQueryClient();
  const characterId = character.characterId;
  const [form, setForm] = useState<FormState>(() => buildInitialState(character));

  useEffect(() => {
    if (open) setForm(buildInitialState(character));
  }, [open, character]);

  const mutation = useMutation({
    mutationFn: (payload: CharacterPatch) => characters.update(campaignId, characterId, payload),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: queryKeys.characters.detail(campaignId, characterId),
      });
      void queryClient.invalidateQueries({
        queryKey: queryKeys.characters.list(campaignId),
      });
      onOpenChange(false);
    },
  });

  function setField<K extends keyof FormState>(key: K, value: FormState[K]) {
    setForm((prev) => ({ ...prev, [key]: value }));
  }

  function buildPayload(): CharacterPatch {
    const prof = form.proficiencyBonus;
    const savingThrows: Record<string, { mod: number; proficient: boolean }> = {};
    for (const [key] of ABILITIES) {
      const proficient = form.saves[key];
      savingThrows[key] = {
        proficient,
        mod: abilityMod(form.abilities[key]) + (proficient ? prof : 0),
      };
    }
    const skills: Record<
      string,
      { mod: number; proficient: boolean; expertise: boolean; ability: string }
    > = {};
    for (const s of SKILLS) {
      const draft = form.skills[s.key];
      const bonus = (draft.proficient ? prof : 0) + (draft.expertise ? prof : 0);
      skills[s.key] = {
        proficient: draft.proficient,
        expertise: draft.expertise,
        ability: s.ability,
        mod: abilityMod(form.abilities[s.ability]) + bonus,
      };
    }
    const senses: Record<string, number> = {};
    for (const key of SENSE_KEYS) senses[key] = form.senses[key];

    const spellSlotsMax: Record<string, number> = {};
    for (const lvl of SPELL_LEVELS) {
      if (form.spellSlotsMax[lvl] > 0) spellSlotsMax[String(lvl)] = form.spellSlotsMax[lvl];
    }

    const spells = form.spells
      .filter((sp) => sp.name.trim())
      .map((sp) => ({
        name: sp.name.trim(),
        slug: slugify(sp.name),
        level: sp.level,
        school: null,
        prepared: sp.prepared,
        alwaysPrepared: false,
        concentration: false,
        ritual: false,
        castingTime: null,
        range: null,
        duration: null,
        components: [],
        material: null,
        description: '',
        higherLevelDescription: null,
        source: 'manual',
      }));

    const existingProf = character.proficiencies ?? null;
    const proficiencies: Record<string, string[]> = {
      skills: existingProf?.skills ?? [],
      savingThrows: existingProf?.savingThrows ?? [],
      expertise: existingProf?.expertise ?? [],
      languages: parseList(form.languages),
      tools: parseList(form.tools),
      armor: parseList(form.armor),
      weapons: parseList(form.weapons),
    };

    return {
      name: form.name.trim() || character.name,
      class: form.class.trim() || 'Companion',
      subclass: form.subclass.trim() || null,
      race: form.race.trim() || null,
      background: form.background.trim() || null,
      level: form.level,
      str: form.abilities.str,
      dex: form.abilities.dex,
      con: form.abilities.con,
      int: form.abilities.int,
      wis: form.abilities.wis,
      cha: form.abilities.cha,
      ac: form.ac,
      hpMax: form.hpMax,
      speed: form.speed,
      initiativeModifier: form.initiativeModifier,
      proficiencyBonus: form.proficiencyBonus,
      passivePerception: form.passivePerception,
      passiveInsight: form.passiveInsight,
      passiveInvestigation: form.passiveInvestigation,
      inspiration: form.inspiration,
      savingThrows,
      skills,
      senses,
      proficiencies,
      damageResistances: parseList(form.damageResistances),
      damageImmunities: parseList(form.damageImmunities),
      damageVulnerabilities: parseList(form.damageVulnerabilities),
      conditionImmunities: parseList(form.conditionImmunities),
      spellSlotsMax,
      spells,
      backstory: form.backstory.trim() || null,
    };
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[88dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Edit Companion Sheet</DialogTitle>
          <DialogDescription>
            Full stat authoring for this party companion. Overlapping combat stats sync back to the
            linked NPC.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-6">
          {/* Identity */}
          <section className="space-y-2">
            <h3 className={sectionTitle}>Identity</h3>
            <div className="grid grid-cols-2 gap-3">
              <div className="col-span-2">
                <label className="text-xs text-muted-foreground">Name</label>
                <Input className={inputClass} value={form.name} onChange={(e) => setField('name', e.target.value)} />
              </div>
              <div>
                <label className="text-xs text-muted-foreground">Class</label>
                <Input className={inputClass} value={form.class} onChange={(e) => setField('class', e.target.value)} />
              </div>
              <div>
                <label className="text-xs text-muted-foreground">Subclass</label>
                <Input className={inputClass} value={form.subclass} onChange={(e) => setField('subclass', e.target.value)} />
              </div>
              <div>
                <label className="text-xs text-muted-foreground">Race</label>
                <Input className={inputClass} value={form.race} onChange={(e) => setField('race', e.target.value)} />
              </div>
              <div>
                <label className="text-xs text-muted-foreground">Background</label>
                <Input className={inputClass} value={form.background} onChange={(e) => setField('background', e.target.value)} />
              </div>
              <div>
                <label className="text-xs text-muted-foreground">Level</label>
                <Input
                  type="number"
                  min={1}
                  max={20}
                  className={inputClass}
                  value={form.level}
                  onChange={(e) => setField('level', parseInt(e.target.value, 10) || 1)}
                />
              </div>
            </div>
          </section>

          {/* Ability scores */}
          <section className="space-y-2">
            <h3 className={sectionTitle}>Ability Scores</h3>
            <div className="grid grid-cols-6 gap-1.5">
              {ABILITIES.map(([key, label]) => (
                <div key={key}>
                  <label className="text-[10px] text-muted-foreground block text-center">{label}</label>
                  <Input
                    type="number"
                    min={1}
                    max={30}
                    className="h-8 text-sm mt-1 text-center px-1"
                    value={form.abilities[key]}
                    onChange={(e) =>
                      setField('abilities', {
                        ...form.abilities,
                        [key]: parseInt(e.target.value, 10) || 10,
                      })
                    }
                  />
                </div>
              ))}
            </div>
          </section>

          {/* Combat */}
          <section className="space-y-2">
            <h3 className={sectionTitle}>Combat</h3>
            <div className="grid grid-cols-3 gap-3">
              {(
                [
                  ['ac', 'AC'],
                  ['hpMax', 'HP Max'],
                  ['speed', 'Speed'],
                  ['initiativeModifier', 'Initiative'],
                  ['proficiencyBonus', 'Prof. Bonus'],
                ] as const
              ).map(([key, label]) => (
                <div key={key}>
                  <label className="text-xs text-muted-foreground">{label}</label>
                  <Input
                    type="number"
                    className={inputClass}
                    value={form[key] as number}
                    onChange={(e) => {
                      const val = parseInt(e.target.value, 10);
                      setField(key, (isNaN(val) ? 0 : val) as FormState[typeof key]);
                    }}
                  />
                </div>
              ))}
            </div>
          </section>

          {/* Passives */}
          <section className="space-y-2">
            <h3 className={sectionTitle}>Passive Scores</h3>
            <div className="grid grid-cols-3 gap-3">
              {(
                [
                  ['passivePerception', 'Perception'],
                  ['passiveInsight', 'Insight'],
                  ['passiveInvestigation', 'Investigation'],
                ] as const
              ).map(([key, label]) => (
                <div key={key}>
                  <label className="text-xs text-muted-foreground">{label}</label>
                  <Input
                    type="number"
                    className={inputClass}
                    value={form[key] as number}
                    onChange={(e) => {
                      const val = parseInt(e.target.value, 10);
                      setField(key, (isNaN(val) ? 0 : val) as FormState[typeof key]);
                    }}
                  />
                </div>
              ))}
            </div>
            <label className="flex items-center gap-2 text-sm text-foreground mt-1">
              <input
                type="checkbox"
                checked={form.inspiration}
                onChange={(e) => setField('inspiration', e.target.checked)}
              />
              Inspiration
            </label>
          </section>

          {/* Saving throws */}
          <section className="space-y-2">
            <h3 className={sectionTitle}>Saving Throw Proficiencies</h3>
            <div className="grid grid-cols-3 gap-2">
              {ABILITIES.map(([key, label]) => (
                <label key={key} className="flex items-center gap-2 text-sm text-foreground">
                  <input
                    type="checkbox"
                    checked={form.saves[key]}
                    onChange={(e) => setField('saves', { ...form.saves, [key]: e.target.checked })}
                  />
                  {label}
                </label>
              ))}
            </div>
          </section>

          {/* Skills */}
          <section className="space-y-2">
            <h3 className={sectionTitle}>Skills</h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
              {SKILLS.map((s) => {
                const draft = form.skills[s.key];
                return (
                  <div
                    key={s.key}
                    className="flex items-center justify-between rounded-lg border border-border px-3 py-1.5"
                  >
                    <span className="text-sm text-foreground">{s.label}</span>
                    <div className="flex items-center gap-3">
                      <label className="flex items-center gap-1 text-xs text-muted-foreground">
                        <input
                          type="checkbox"
                          checked={draft.proficient}
                          onChange={(e) =>
                            setField('skills', {
                              ...form.skills,
                              [s.key]: { ...draft, proficient: e.target.checked },
                            })
                          }
                        />
                        Prof
                      </label>
                      <label className="flex items-center gap-1 text-xs text-muted-foreground">
                        <input
                          type="checkbox"
                          checked={draft.expertise}
                          onChange={(e) =>
                            setField('skills', {
                              ...form.skills,
                              [s.key]: { ...draft, expertise: e.target.checked },
                            })
                          }
                        />
                        Exp
                      </label>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          {/* Defenses */}
          <section className="space-y-2">
            <h3 className={sectionTitle}>Defenses</h3>
            <p className="text-[11px] text-muted-foreground">Comma-separated lists.</p>
            {(
              [
                ['damageResistances', 'Resistances'],
                ['damageImmunities', 'Immunities'],
                ['damageVulnerabilities', 'Vulnerabilities'],
                ['conditionImmunities', 'Condition Immunities'],
              ] as const
            ).map(([key, label]) => (
              <div key={key}>
                <label className="text-xs text-muted-foreground">{label}</label>
                <Input
                  className={inputClass}
                  value={form[key] as string}
                  onChange={(e) => setField(key, e.target.value as FormState[typeof key])}
                  placeholder="e.g. Fire, Cold"
                />
              </div>
            ))}
          </section>

          {/* Senses */}
          <section className="space-y-2">
            <h3 className={sectionTitle}>Senses (ft)</h3>
            <div className="grid grid-cols-4 gap-2">
              {SENSE_KEYS.map((key) => (
                <div key={key}>
                  <label className="text-[10px] text-muted-foreground block capitalize">{key}</label>
                  <Input
                    type="number"
                    min={0}
                    className="h-8 text-sm mt-1 text-center px-1"
                    value={form.senses[key]}
                    onChange={(e) =>
                      setField('senses', {
                        ...form.senses,
                        [key]: parseInt(e.target.value, 10) || 0,
                      })
                    }
                  />
                </div>
              ))}
            </div>
          </section>

          {/* Proficiencies */}
          <section className="space-y-2">
            <h3 className={sectionTitle}>Proficiencies & Languages</h3>
            <p className="text-[11px] text-muted-foreground">Comma-separated lists.</p>
            {(
              [
                ['languages', 'Languages'],
                ['tools', 'Tools & Kits'],
                ['armor', 'Armor Training'],
                ['weapons', 'Weapon Training'],
              ] as const
            ).map(([key, label]) => (
              <div key={key}>
                <label className="text-xs text-muted-foreground">{label}</label>
                <Input
                  className={inputClass}
                  value={form[key] as string}
                  onChange={(e) => setField(key, e.target.value as FormState[typeof key])}
                />
              </div>
            ))}
          </section>

          {/* Spells */}
          <section className="space-y-2">
            <h3 className={sectionTitle}>Spell Slots (max)</h3>
            <div className="grid grid-cols-3 sm:grid-cols-9 gap-1.5">
              {SPELL_LEVELS.map((lvl) => (
                <div key={lvl}>
                  <label className="text-[10px] text-muted-foreground block text-center">L{lvl}</label>
                  <Input
                    type="number"
                    min={0}
                    className="h-8 text-sm mt-1 text-center px-1"
                    value={form.spellSlotsMax[lvl]}
                    onChange={(e) =>
                      setField('spellSlotsMax', {
                        ...form.spellSlotsMax,
                        [lvl]: parseInt(e.target.value, 10) || 0,
                      })
                    }
                  />
                </div>
              ))}
            </div>

            <div className="flex items-center justify-between pt-1">
              <h3 className={sectionTitle}>Spells Known / Prepared</h3>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-6 px-2 text-xs"
                onClick={() =>
                  setField('spells', [...form.spells, { name: '', level: 1, prepared: true }])
                }
              >
                Add Spell
              </Button>
            </div>
            <div className="space-y-1.5">
              {form.spells.map((sp, idx) => (
                <div key={idx} className="flex items-center gap-2">
                  <Input
                    className="h-8 text-sm flex-1"
                    placeholder="Spell name"
                    value={sp.name}
                    onChange={(e) => {
                      const next = [...form.spells];
                      next[idx] = { ...sp, name: e.target.value };
                      setField('spells', next);
                    }}
                  />
                  <select
                    className="h-8 rounded-md border border-input bg-background px-2 text-sm"
                    value={sp.level}
                    onChange={(e) => {
                      const next = [...form.spells];
                      next[idx] = { ...sp, level: parseInt(e.target.value, 10) };
                      setField('spells', next);
                    }}
                  >
                    <option value={0}>Cantrip</option>
                    {SPELL_LEVELS.map((lvl) => (
                      <option key={lvl} value={lvl}>
                        L{lvl}
                      </option>
                    ))}
                  </select>
                  <label className="flex items-center gap-1 text-xs text-muted-foreground shrink-0">
                    <input
                      type="checkbox"
                      checked={sp.prepared}
                      onChange={(e) => {
                        const next = [...form.spells];
                        next[idx] = { ...sp, prepared: e.target.checked };
                        setField('spells', next);
                      }}
                    />
                    Prep
                  </label>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-8 w-8 p-0 text-destructive hover:text-destructive"
                    onClick={() => setField('spells', form.spells.filter((_, i) => i !== idx))}
                  >
                    ×
                  </Button>
                </div>
              ))}
            </div>
          </section>

          {/* Backstory */}
          <section className="space-y-2">
            <h3 className={sectionTitle}>Backstory</h3>
            <textarea
              className="w-full min-h-24 rounded-md border border-input bg-background px-3 py-2 text-sm"
              value={form.backstory}
              onChange={(e) => setField('backstory', e.target.value)}
            />
          </section>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={mutation.isPending}>
            Cancel
          </Button>
          <Button onClick={() => mutation.mutate(buildPayload())} disabled={mutation.isPending}>
            {mutation.isPending ? 'Saving…' : 'Save Sheet'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
