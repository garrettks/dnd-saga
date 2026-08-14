import 'dotenv/config';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { strict as assert } from 'node:assert';
import { computeDdbSnapshot } from '../src/services/ddbCompute';
import { extractDdbData, mapDdbToCharacter } from '../src/services/ddb';

function runVorynFixture(): void {
  const raw = JSON.parse(readFileSync(resolve(__dirname, '../voryn.json'), 'utf8')) as { data: Record<string, unknown> };
  const d = raw.data;
  const classes = (d.classes as Array<{ level?: number }>) ?? [];
  const level = classes.reduce((sum, klass) => sum + (klass.level ?? 0), 0) || 1;
  const snapshot = computeDdbSnapshot(d, level);

  assert.equal(snapshot.abilities.str, 8);
  assert.equal(snapshot.abilities.dex, 14);
  assert.equal(snapshot.abilities.con, 12);
  assert.equal(snapshot.abilities.int, 16);
  assert.equal(snapshot.abilities.wis, 14);
  assert.equal(snapshot.abilities.cha, 11);
  assert.equal(snapshot.speeds.walk, 30);
  assert.equal(snapshot.proficiencyBonus, 2);
  assert.equal(snapshot.initiativeBonus, 2);
  assert.equal(snapshot.senses.darkvision, 60);
  assert.equal(snapshot.spellcasting[0]?.className, 'Wizard');
  assert.equal(snapshot.spellcasting[0]?.saveDc, 13);
  assert.equal(snapshot.spellcasting[0]?.attackBonus, 5);
  assert.equal(snapshot.hitDice[0]?.die, 'd6');
  assert.equal(snapshot.hitDice[0]?.remaining, 3);
  assert.ok(snapshot.skills.perception.expertise);
}

function runFighterFixture(): void {
  const fighter = {
    stats: [
      { id: 1, value: 16 },
      { id: 2, value: 12 },
      { id: 3, value: 14 },
      { id: 4, value: 10 },
      { id: 5, value: 10 },
      { id: 6, value: 8 },
    ],
    bonusStats: [{ id: 1, value: null }, { id: 2, value: null }, { id: 3, value: null }, { id: 4, value: null }, { id: 5, value: null }, { id: 6, value: null }],
    overrideStats: [{ id: 1, value: null }, { id: 2, value: null }, { id: 3, value: null }, { id: 4, value: null }, { id: 5, value: null }, { id: 6, value: null }],
    modifiers: { class: [{ type: 'proficiency', subType: 'strength-saving-throws' }, { type: 'proficiency', subType: 'constitution-saving-throws' }] },
    race: { weightSpeeds: { normal: { walk: 30 } } },
    classes: [{ level: 5, definition: { name: 'Fighter', hitDice: 10, canCastSpells: false } }],
    inventory: [{ equipped: true, definition: { filterType: 'Armor', armorTypeId: 3, armorClass: 18, name: 'Plate Armor' } }],
    spells: {},
    classSpells: [],
    conditions: [],
  };
  const snapshot = computeDdbSnapshot(fighter, 5);
  assert.equal(snapshot.ac, 18);
  assert.equal(snapshot.proficiencyBonus, 3);
  assert.equal(snapshot.savingThrows.str.mod, 6);
  assert.equal(snapshot.savingThrows.con.mod, 5);
}

function runMonkFixture(): void {
  const monk = {
    stats: [
      { id: 1, value: 10 },
      { id: 2, value: 16 },
      { id: 3, value: 12 },
      { id: 4, value: 10 },
      { id: 5, value: 16 },
      { id: 6, value: 10 },
    ],
    bonusStats: [{ id: 1, value: null }, { id: 2, value: null }, { id: 3, value: null }, { id: 4, value: null }, { id: 5, value: null }, { id: 6, value: null }],
    overrideStats: [{ id: 1, value: null }, { id: 2, value: null }, { id: 3, value: null }, { id: 4, value: null }, { id: 5, value: null }, { id: 6, value: null }],
    modifiers: { class: [] },
    race: { weightSpeeds: { normal: { walk: 30 } } },
    classes: [{ level: 4, definition: { name: 'Monk', hitDice: 8, canCastSpells: false } }],
    inventory: [],
    spells: {},
    classSpells: [],
    conditions: [],
  };
  const snapshot = computeDdbSnapshot(monk, 4);
  assert.equal(snapshot.ac, 16);
}

function runHpFixtures(): void {
  const cases: Array<{ file: string; hpMax: number; hpCurrent: number }> = [
    { file: 'malrog.json', hpMax: 24, hpCurrent: 24 },
    { file: 'slore.json', hpMax: 21, hpCurrent: 21 },
    { file: 'shivsy.json', hpMax: 32, hpCurrent: 32 },
    { file: 'voryn.json', hpMax: 20, hpCurrent: 20 },
  ];

  for (const { file, hpMax, hpCurrent } of cases) {
    const raw = JSON.parse(readFileSync(resolve(__dirname, `../${file}`), 'utf8')) as unknown;
    const mapped = mapDdbToCharacter(extractDdbData(raw));
    assert.equal(mapped.hpMax, hpMax, `${file} hpMax`);
    assert.equal(mapped.hpCurrent, hpCurrent, `${file} hpCurrent`);
  }
}

runVorynFixture();
runFighterFixture();
runMonkFixture();
runHpFixtures();
console.log('ddbCompute tests passed.');
