'use client';

import { useMemo, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Pencil, Plus, Sparkles, Trash2 } from 'lucide-react';
import { apiErrorMessage, characters } from '@/lib/api';
import type {
  AbilityKey,
  CharacterDetail,
  CustomAction,
  CustomActionEffect,
  CustomActionPayload,
} from '@/lib/api';
import { queryKeys } from '@/lib/queryClient';
import { parseDiceExpression } from '@/lib/dice';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { DAMAGE_TYPES } from '@/components/combat/AttackResolutionFlow';
import { describeCustomAction } from '@/components/combat/UseCustomActionDialog';
import {
  guessHalfOnSave,
  guessSpellDamage,
  guessSpellEffect,
  guessSpellHealing,
} from '@/components/combat/effects/spellHints';

// DM-authored custom actions on a character profile. Bonus actions by
// default; each one is an attack, spell, heal, saving-throw effect, or a
// plain "other" action that just spends the slot and gets logged.

type ActionType = 'attack' | 'spell' | 'heal' | 'save' | 'other';

const TYPE_LABELS: Record<ActionType, string> = {
  attack: 'Attack',
  spell: 'Spell',
  heal: 'Heal',
  save: 'Saving throw',
  other: 'Other',
};

const SPELL_EFFECT_LABELS: Record<CustomActionEffect, string> = {
  attack: 'Spell attack',
  save: 'Saving throw',
  heal: 'Healing',
  utility: 'No roll',
};

const ABILITIES: AbilityKey[] = ['str', 'dex', 'con', 'int', 'wis', 'cha'];

interface FormState {
  name: string;
  description: string;
  actionSlot: 'action' | 'bonus_action';
  type: ActionType;
  spellEffect: CustomActionEffect;
  attackBonus: string;
  damage: string;
  damageType: string;
  saveAbility: AbilityKey;
  saveDc: string;
  halfOnSave: boolean;
  healing: string;
  selfOnly: boolean;
  spellName: string;
  spellLevel: string;
  concentration: boolean;
  usesMax: string;
  usesRemaining: string;
  recharge: '' | 'short' | 'long';
}

const EMPTY_FORM: FormState = {
  name: '',
  description: '',
  actionSlot: 'bonus_action',
  type: 'attack',
  spellEffect: 'attack',
  attackBonus: '',
  damage: '',
  damageType: 'slashing',
  saveAbility: 'dex',
  saveDc: '',
  halfOnSave: true,
  healing: '',
  selfOnly: false,
  spellName: '',
  spellLevel: '0',
  concentration: false,
  usesMax: '',
  usesRemaining: '',
  recharge: '',
};

function toForm(action: CustomAction): FormState {
  const isSpell = !!action.spellName;
  return {
    name: action.name,
    description: action.description ?? '',
    actionSlot: action.actionSlot,
    type: isSpell ? 'spell' : action.effect === 'utility' ? 'other' : action.effect,
    spellEffect: action.effect,
    attackBonus: action.attackBonus != null ? String(action.attackBonus) : '',
    damage: action.damage ?? '',
    damageType: action.damageType ?? 'slashing',
    saveAbility: action.saveAbility ?? 'dex',
    saveDc: action.saveDc != null ? String(action.saveDc) : '',
    halfOnSave: action.halfOnSave,
    healing: action.healing ?? '',
    selfOnly: action.selfOnly,
    spellName: action.spellName ?? '',
    spellLevel: String(action.spellLevel ?? 0),
    concentration: action.concentration,
    usesMax: action.usesMax != null ? String(action.usesMax) : '',
    usesRemaining: action.usesRemaining != null ? String(action.usesRemaining) : '',
    recharge: action.recharge ?? '',
  };
}

const intOrNull = (v: string) => {
  const n = Number.parseInt(v, 10);
  return Number.isInteger(n) ? n : null;
};

function effectOf(form: FormState): CustomActionEffect {
  if (form.type === 'spell') return form.spellEffect;
  if (form.type === 'other') return 'utility';
  return form.type;
}

function toPayload(form: FormState): CustomActionPayload {
  const effect = effectOf(form);
  const usesMax = intOrNull(form.usesMax);
  return {
    name: form.name.trim(),
    description: form.description.trim() || null,
    actionSlot: form.actionSlot,
    effect,
    attackBonus: effect === 'attack' ? intOrNull(form.attackBonus) : null,
    damage: effect === 'attack' || effect === 'save' ? form.damage.trim() || null : null,
    damageType: effect === 'attack' || effect === 'save' ? form.damageType || null : null,
    saveAbility: effect === 'save' ? form.saveAbility : null,
    saveDc: effect === 'save' ? intOrNull(form.saveDc) : null,
    halfOnSave: form.halfOnSave,
    healing: effect === 'heal' ? form.healing.trim() || null : null,
    selfOnly: effect === 'heal' ? form.selfOnly : false,
    spellName: form.type === 'spell' ? form.spellName.trim() || null : null,
    spellLevel: form.type === 'spell' ? intOrNull(form.spellLevel) ?? 0 : null,
    concentration: form.type === 'spell' ? form.concentration : false,
    usesMax,
    usesRemaining: usesMax !== null ? intOrNull(form.usesRemaining) : null,
    recharge: usesMax !== null && form.recharge ? form.recharge : null,
  };
}

function validate(form: FormState): string | null {
  if (!form.name.trim()) return 'Give the action a name.';
  const effect = effectOf(form);
  if (form.type === 'spell' && !form.spellName.trim()) return 'Choose or type the spell.';
  if (effect === 'heal' && !parseDiceExpression(form.healing)) return 'Enter the healing roll, e.g. 1d4+3.';
  if ((effect === 'attack' || effect === 'save') && form.damage.trim() && !parseDiceExpression(form.damage)) {
    return 'Damage should be dice notation, e.g. 1d6+3.';
  }
  const usesMax = intOrNull(form.usesMax);
  if (form.usesMax.trim() && (usesMax === null || usesMax < 1)) return 'Uses must be 1 or more (blank = unlimited).';
  return null;
}

interface PanelProps {
  campaignId: string;
  characterId: string;
  character: CharacterDetail;
  isDm: boolean;
}

export function CustomActionsPanel({ campaignId, characterId, character, isDm }: PanelProps) {
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState<{ open: boolean; action?: CustomAction }>({ open: false });
  const actions = character.customActions ?? [];

  const deleteMutation = useMutation({
    mutationFn: (actionId: string) => characters.deleteCustomAction(campaignId, characterId, actionId),
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: queryKeys.characters.detail(campaignId, characterId) }),
  });

  if (!isDm && actions.length === 0) return null;

  return (
    <div>
      <div className="flex items-center justify-between mb-2">
        <h2 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
          Custom Actions
        </h2>
        {isDm && (
          <Button
            variant="ghost"
            size="sm"
            className="h-6 px-2 text-xs"
            onClick={() => setEditing({ open: true })}
          >
            <Plus className="h-3 w-3 mr-1" />
            Add
          </Button>
        )}
      </div>
      <div className="space-y-2">
        {actions.length === 0 ? (
          <div className="rounded-lg border border-dashed border-border px-3 py-2 text-xs text-muted-foreground">
            Add bonus actions (or actions) this character can take in combat: attacks,
            spells, heals, saving-throw effects, or anything else.
          </div>
        ) : (
          actions.map((action) => {
            const summary = describeCustomAction(action);
            return (
              <div key={action.id} className="rounded-lg border border-border px-3 py-2">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <Sparkles className="h-3 w-3 text-sky-300" />
                      <span className="text-sm font-medium text-foreground">{action.name}</span>
                      <Badge variant="outline" className="text-[10px] py-0 h-4">
                        {action.actionSlot === 'bonus_action' ? 'bonus action' : 'action'}
                      </Badge>
                      {action.usesMax != null && (
                        <Badge variant="outline" className="text-[10px] py-0 h-4">
                          {action.usesRemaining ?? 0}/{action.usesMax}
                          {action.recharge ? ` · ${action.recharge} rest` : ''}
                        </Badge>
                      )}
                    </div>
                    {summary && <p className="mt-0.5 text-xs text-muted-foreground">{summary}</p>}
                    {action.description && (
                      <p className="mt-0.5 text-xs text-muted-foreground italic line-clamp-2">
                        {action.description}
                      </p>
                    )}
                  </div>
                  {isDm && (
                    <div className="flex items-center gap-1 shrink-0">
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-6 w-6 p-0"
                        aria-label={`Edit ${action.name}`}
                        onClick={() => setEditing({ open: true, action })}
                      >
                        <Pencil className="h-3 w-3" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-6 w-6 p-0 text-destructive hover:text-destructive"
                        aria-label={`Delete ${action.name}`}
                        disabled={deleteMutation.isPending}
                        onClick={() => {
                          if (window.confirm(`Remove ${action.name} from ${character.name}?`)) {
                            deleteMutation.mutate(action.id);
                          }
                        }}
                      >
                        <Trash2 className="h-3 w-3" />
                      </Button>
                    </div>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>

      {isDm && (
        <CustomActionDialog
          key={editing.action?.id ?? (editing.open ? 'new' : 'closed')}
          open={editing.open}
          onClose={() => setEditing({ open: false })}
          campaignId={campaignId}
          characterId={characterId}
          character={character}
          initial={editing.action}
        />
      )}
    </div>
  );
}

interface DialogProps {
  open: boolean;
  onClose: () => void;
  campaignId: string;
  characterId: string;
  character: CharacterDetail;
  initial?: CustomAction;
}

function CustomActionDialog({ open, onClose, campaignId, characterId, character, initial }: DialogProps) {
  const queryClient = useQueryClient();
  const [form, setForm] = useState<FormState>(() => (initial ? toForm(initial) : EMPTY_FORM));
  const [error, setError] = useState<string | null>(null);
  const set = <K extends keyof FormState>(key: K, value: FormState[K]) =>
    setForm((f) => ({ ...f, [key]: value }));

  const spells = useMemo(() => {
    const byName = new Map<string, NonNullable<CharacterDetail['spells']>[number]>();
    for (const s of character.spells ?? []) {
      if (!byName.has(s.name.toLowerCase())) byName.set(s.name.toLowerCase(), s);
    }
    return [...byName.values()].sort((a, b) => a.level - b.level || a.name.localeCompare(b.name));
  }, [character.spells]);

  const spellcasting = character.spellcasting?.[0];
  const spellMod = (spellcasting?.attackBonus ?? 0) - (character.proficiencyBonus ?? 2);

  // Picking a known spell pre-fills level, concentration and how it resolves.
  function pickSpell(name: string) {
    const spell = spells.find((s) => s.name.toLowerCase() === name.trim().toLowerCase());
    setForm((f) => {
      const next = { ...f, spellName: name };
      if (!spell) return next;
      const effect = guessSpellEffect(spell);
      const dmg = guessSpellDamage(spell);
      return {
        ...next,
        name: f.name.trim() ? f.name : spell.name,
        spellLevel: String(spell.level),
        concentration: spell.concentration,
        spellEffect: effect,
        actionSlot: /bonus action/i.test(spell.castingTime ?? '') ? 'bonus_action' : f.actionSlot,
        damage: dmg.dice ?? f.damage,
        damageType: dmg.damageType ?? f.damageType,
        attackBonus: f.attackBonus || (spellcasting?.attackBonus != null ? String(spellcasting.attackBonus) : ''),
        saveDc: f.saveDc || (spellcasting?.saveDc != null ? String(spellcasting.saveDc) : ''),
        halfOnSave: guessHalfOnSave(spell),
        healing: guessSpellHealing(spell, spellMod) ?? f.healing,
      };
    });
  }

  const save = useMutation({
    mutationFn: () => {
      const payload = toPayload(form);
      return initial
        ? characters.updateCustomAction(campaignId, characterId, initial.id, payload)
        : characters.createCustomAction(campaignId, characterId, payload);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.characters.detail(campaignId, characterId) });
      onClose();
    },
    onError: (err) => setError(apiErrorMessage(err, 'Unable to save action.')),
  });

  function submit() {
    const problem = validate(form);
    if (problem) {
      setError(problem);
      return;
    }
    setError(null);
    save.mutate();
  }

  const effect = effectOf(form);
  const inputClass = 'h-8 text-sm';
  const selectClass = 'h-8 w-full rounded-md border border-input bg-background px-2 text-sm';
  const labelClass = 'text-xs text-muted-foreground mb-1 block';
  const showDamage = effect === 'attack' || effect === 'save';

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="sm:max-w-lg max-h-[85dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{initial ? `Edit ${initial.name}` : 'Add Custom Action'}</DialogTitle>
          <DialogDescription>
            Shows up on {character.name}&apos;s turn in combat.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          <div className="grid grid-cols-[1fr_auto] gap-2">
            <div>
              <label className={labelClass}>Name</label>
              <Input
                className={inputClass}
                placeholder="Healing Word, Off-hand Strike, Cunning Action…"
                value={form.name}
                onChange={(e) => set('name', e.target.value)}
              />
            </div>
            <div>
              <label className={labelClass}>Costs</label>
              <select
                className={selectClass}
                value={form.actionSlot}
                onChange={(e) => set('actionSlot', e.target.value as FormState['actionSlot'])}
              >
                <option value="bonus_action">Bonus action</option>
                <option value="action">Action</option>
              </select>
            </div>
          </div>

          <div>
            <label className={labelClass}>Type</label>
            <div className="grid grid-cols-5 gap-1">
              {(Object.keys(TYPE_LABELS) as ActionType[]).map((key) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => set('type', key)}
                  className={`rounded border px-1 py-1.5 text-xs transition-colors ${
                    form.type === key
                      ? 'border-sky-500 bg-sky-900/40 text-sky-200'
                      : 'border-zinc-700 bg-zinc-800 text-zinc-300 hover:border-zinc-500'
                  }`}
                >
                  {TYPE_LABELS[key]}
                </button>
              ))}
            </div>
          </div>

          {form.type === 'spell' && (
            <div className="rounded-lg border border-violet-900/60 bg-violet-950/20 p-2.5 space-y-2">
              <div className="grid grid-cols-[1fr_5rem] gap-2">
                <div>
                  <label className={labelClass}>Spell</label>
                  <Input
                    className={inputClass}
                    list={`custom-action-spells-${characterId}`}
                    placeholder="Healing Word"
                    value={form.spellName}
                    onChange={(e) => pickSpell(e.target.value)}
                  />
                  <datalist id={`custom-action-spells-${characterId}`}>
                    {spells.map((s) => (
                      <option key={s.name} value={s.name}>
                        {s.level === 0 ? 'Cantrip' : `Level ${s.level}`} · {s.castingTime ?? ''}
                      </option>
                    ))}
                  </datalist>
                </div>
                <div>
                  <label className={labelClass}>Level</label>
                  <select
                    className={selectClass}
                    value={form.spellLevel}
                    onChange={(e) => set('spellLevel', e.target.value)}
                  >
                    {Array.from({ length: 10 }, (_, l) => (
                      <option key={l} value={l}>{l === 0 ? 'Cantrip' : l}</option>
                    ))}
                  </select>
                </div>
              </div>
              <div>
                <label className={labelClass}>Resolves as</label>
                <div className="grid grid-cols-4 gap-1">
                  {(Object.keys(SPELL_EFFECT_LABELS) as CustomActionEffect[]).map((key) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => set('spellEffect', key)}
                      className={`rounded border px-1 py-1 text-[11px] transition-colors ${
                        form.spellEffect === key
                          ? 'border-violet-500 bg-violet-900/40 text-violet-200'
                          : 'border-zinc-700 bg-zinc-800 text-zinc-300'
                      }`}
                    >
                      {SPELL_EFFECT_LABELS[key]}
                    </button>
                  ))}
                </div>
              </div>
              <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <input
                  type="checkbox"
                  checked={form.concentration}
                  onChange={(e) => set('concentration', e.target.checked)}
                />
                Concentration
              </label>
              <p className="text-[11px] text-muted-foreground">
                Leveled spells spend a slot of this level or higher each use; cantrips are free.
              </p>
            </div>
          )}

          {effect === 'attack' && (
            <div className="grid grid-cols-3 gap-2">
              <div>
                <label className={labelClass}>To hit</label>
                <Input
                  className={inputClass}
                  type="number"
                  placeholder="+5"
                  value={form.attackBonus}
                  onChange={(e) => set('attackBonus', e.target.value)}
                />
              </div>
              <div className="col-span-2 grid grid-cols-2 gap-2">
                <DamageFields form={form} set={set} labelClass={labelClass} inputClass={inputClass} selectClass={selectClass} />
              </div>
            </div>
          )}

          {effect === 'save' && (
            <div className="space-y-2">
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className={labelClass}>Save</label>
                  <select
                    className={selectClass}
                    value={form.saveAbility}
                    onChange={(e) => set('saveAbility', e.target.value as AbilityKey)}
                  >
                    {ABILITIES.map((a) => (
                      <option key={a} value={a}>{a.toUpperCase()}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className={labelClass}>DC</label>
                  <Input
                    className={inputClass}
                    type="number"
                    placeholder="14"
                    value={form.saveDc}
                    onChange={(e) => set('saveDc', e.target.value)}
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <DamageFields form={form} set={set} labelClass={labelClass} inputClass={inputClass} selectClass={selectClass} />
              </div>
              <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <input
                  type="checkbox"
                  checked={form.halfOnSave}
                  onChange={(e) => set('halfOnSave', e.target.checked)}
                />
                Half damage on a successful save
              </label>
            </div>
          )}

          {effect === 'heal' && (
            <div className="grid grid-cols-2 gap-2 items-end">
              <div>
                <label className={labelClass}>Healing roll</label>
                <Input
                  className={inputClass}
                  placeholder="1d4+3"
                  value={form.healing}
                  onChange={(e) => set('healing', e.target.value)}
                />
              </div>
              <label className="flex h-8 items-center gap-1.5 text-xs text-muted-foreground">
                <input
                  type="checkbox"
                  checked={form.selfOnly}
                  onChange={(e) => set('selfOnly', e.target.checked)}
                />
                Self only
              </label>
            </div>
          )}

          {showDamage && !form.damage.trim() && (
            <p className="text-[11px] text-muted-foreground">
              Damage is optional — it&apos;s shown as a roll hint; the total is entered at the table.
            </p>
          )}

          <div className="grid grid-cols-3 gap-2">
            <div>
              <label className={labelClass}>Limited uses</label>
              <Input
                className={inputClass}
                type="number"
                min={1}
                placeholder="Unlimited"
                value={form.usesMax}
                onChange={(e) => set('usesMax', e.target.value)}
              />
            </div>
            <div>
              <label className={labelClass}>Recharge</label>
              <select
                className={selectClass}
                value={form.recharge}
                disabled={!form.usesMax.trim()}
                onChange={(e) => set('recharge', e.target.value as FormState['recharge'])}
              >
                <option value="">Never</option>
                <option value="short">Short rest</option>
                <option value="long">Long rest</option>
              </select>
            </div>
            {initial && form.usesMax.trim() && (
              <div>
                <label className={labelClass}>Remaining</label>
                <Input
                  className={inputClass}
                  type="number"
                  min={0}
                  value={form.usesRemaining}
                  onChange={(e) => set('usesRemaining', e.target.value)}
                />
              </div>
            )}
          </div>

          <div>
            <label className={labelClass}>Description (optional)</label>
            <textarea
              className="min-h-[60px] w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
              placeholder="What it does, any conditions, flavor…"
              value={form.description}
              onChange={(e) => set('description', e.target.value)}
            />
          </div>

          {error && <p className="text-xs text-destructive">{error}</p>}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={submit} disabled={save.isPending}>
            {save.isPending ? 'Saving…' : initial ? 'Save' : 'Add Action'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DamageFields({
  form,
  set,
  labelClass,
  inputClass,
  selectClass,
}: {
  form: FormState;
  set: <K extends keyof FormState>(key: K, value: FormState[K]) => void;
  labelClass: string;
  inputClass: string;
  selectClass: string;
}) {
  return (
    <>
      <div>
        <label className={labelClass}>Damage</label>
        <Input
          className={inputClass}
          placeholder="1d6+3"
          value={form.damage}
          onChange={(e) => set('damage', e.target.value)}
        />
      </div>
      <div>
        <label className={labelClass}>Type</label>
        <select
          className={selectClass}
          value={form.damageType}
          onChange={(e) => set('damageType', e.target.value)}
        >
          {DAMAGE_TYPES.map((t) => (
            <option key={t} value={t}>{t}</option>
          ))}
        </select>
      </div>
    </>
  );
}
