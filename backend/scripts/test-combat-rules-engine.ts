import assert from 'node:assert/strict';
import { resolveAttackRules, type AttackRuleContext, type CombatRuleRow } from '../src/services/combatRulesEngine';

const baseContext: AttackRuleContext = {
  characterId: 'character',
  campaignId: 'campaign',
  attack: {
    id: 'attack-1',
    name: 'Reckless Greataxe',
    attackBonus: 5,
    damage: '1d12+3',
    damageType: 'slashing',
    range: '5 ft',
    properties: ['Heavy'],
    source: 'profile',
    isMelee: true,
  },
  attackRange: 'melee',
  targetCover: 'half',
  flanking: true,
  rangedInMelee: false,
  attackerConditions: new Set(),
  targetConditions: new Set(['prone']),
  attackerEffects: [],
  targetEffects: [],
  activeFeatures: ['rage'],
  targetId: 'target',
};

const rules: CombatRuleRow[] = [
  {
    id: 'reckless-rule',
    name: 'Reckless Attack',
    trigger: 'attack_roll',
    predicate: { attackNames: ['Reckless Greataxe'], activeFeaturesAny: ['rage'] },
    effect: { advantage: 'advantage', reason: 'Strength attack while raging' },
    priority: 10,
    notes: null,
  },
  {
    id: 'frenzy-rule',
    name: 'Frenzy Rider',
    trigger: 'damage_roll',
    predicate: { activeFeaturesAny: ['rage'], damageTypes: ['slashing'] },
    effect: { extraDice: { count: 2, faces: 6 }, reason: 'Berserker frenzy' },
    priority: 5,
    notes: null,
  },
  {
    id: 'cover-rule',
    name: 'Half Cover',
    trigger: 'attack_roll',
    predicate: { targetCover: 'half' },
    effect: { targetCoverAcBonus: 2, reason: 'Half cover' },
    priority: 20,
    notes: null,
  },
  {
    id: 'flanking-rule',
    name: 'Flanking',
    trigger: 'attack_roll',
    predicate: { flanking: true, attackPropertiesAny: ['heavy'] },
    effect: { advantage: 'advantage', reason: 'Optional flanking' },
    priority: 15,
    notes: null,
  },
  {
    id: 'bless-rule',
    name: 'Bless',
    trigger: 'attack_roll',
    predicate: { activeFeaturesAny: ['rage'] },
    effect: { attackRollDice: { count: 1, faces: 4, mode: 'add' }, reason: 'Bless' },
    priority: 8,
    notes: null,
  },
  {
    id: 'power-attack-rule',
    name: 'Power Attack',
    trigger: 'attack_roll',
    predicate: { attackPropertiesAny: ['heavy'] },
    effect: { attackBonus: -5, damageBonus: 10, reason: 'Power attack' },
    priority: 7,
    notes: null,
  },
];

const resolved = resolveAttackRules(baseContext, rules);

assert.equal(resolved.advantage, 'advantage');
assert.equal(resolved.advantageReasons.some((r) => r.ruleId === 'reckless-rule'), true);
assert.equal(resolved.advantageReasons.some((r) => r.ruleId === 'flanking-rule'), true);
assert.equal(resolved.attackBonusDelta, -5);
assert.equal(resolved.damageBonus, 10);
assert.equal(resolved.targetCoverAcBonus, 2);
assert.deepEqual(resolved.attackRollDice, [{ count: 1, faces: 4, mode: 'add', source: 'Bless', ruleId: 'bless-rule' }]);
assert.deepEqual(resolved.extraDice, [{ count: 2, faces: 6, source: 'Frenzy Rider', ruleId: 'frenzy-rule' }]);

const overridden = resolveAttackRules(baseContext, rules, 'disadvantage');
assert.equal(overridden.advantage, 'disadvantage');
assert.equal(overridden.disadvantageReasons.some((r) => r.source === 'override'), true);

console.log('combatRulesEngine tests passed');
