// The trackers pack's logic: values, templates, model answers, state per message.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as c from '../www/default-workspace/packs/trackers/core.js';

const T = c.normalize({ id: 'a', name: 'Adventure', fields: { hp: { type: 'number', min: 0, max: 50, default: 50 }, mood: { type: 'choice', options: ['Calm', 'Tense'] }, bag: 'list', rel: { type: 'map' }, note: 'text' } });

test('values are made to fit', () => {
  const a = c.defaults(T);
  assert.deepEqual(a, { hp: 50, mood: 'Calm', bag: [], rel: {}, note: '' });
  const b = c.merge(T, a, { hp: '-20', mood: 'tense', bag: 'rope, lamp', rel: { Bo: 'friend' }, nope: 1 });
  assert.deepEqual(b, { hp: 30, mood: 'Tense', bag: ['rope', 'lamp'], rel: { Bo: 'friend' }, note: '' });
  assert.deepEqual(c.merge(T, b, { hp: 900, mood: 'angry', rel: { Bo: null, Cy: 3 } }), { hp: 50, mood: 'Tense', bag: ['rope', 'lamp'], rel: { Cy: 3 }, note: '' });
  assert.equal(c.merge(T, b, { hp: 'lots' }).hp, 30);
});

test('state belongs to messages', () => {
  const msgs = [{}, {}, {}, {}];
  c.setState(msgs[1], 'a', { hp: 10 });
  assert.equal(c.stateAt(T, msgs, 0).hp, 50); assert.equal(c.stateAt(T, msgs, 3).hp, 10);
  assert.equal(c.stateAt(T, msgs, 3).mood, 'Calm', 'a field added later has its start value');
});

test('templates: tappable values, bars, loops, conditions, escaping', () => {
  const v = { hp: 25, mood: 'Tense', bag: ['<b>', 'x'], rel: { Bo: 'ok' }, note: '' };
  const r = (html) => c.render({ ...T, html }, v);
  assert.equal(r('{{hp}}'), '<span data-field="hp">25</span>');
  assert.equal(r('<i title="{{hp}}" style="width:{{percent hp}}%">{{raw hp}}</i>'), '<i title="25" style="width:50%">25</i>');
  assert.equal(r('{{#each bag}}[{{@key}}{{this}}]{{/each}}!'), '[1&#60;b&#62;][2x]!');
  assert.equal(r('{{#each rel}}{{@key}}={{this}}{{/each}}'), 'Bo=ok');
  assert.equal(r('{{#if note}}a{{else}}{{#if mood=tense}}T{{else}}C{{/if}}{{/if}}{{#unless note}}n{{/unless}}'), 'Tn');
  assert.match(c.render(T, v), /width:50%/);
});

test('checks find mistakes', () => {
  assert.deepEqual(c.check(T), []);
  assert.match(c.check({ ...T, html: '{{mana}} {{#if hp}}' }).join(), /mana.*unclosed/);
  assert.match(c.check({ id: 'A b', fields: { x: { type: 'choice' } } }).join(), /id must.*name is missing.*needs options/);
});

test('answers of models', () => {
  assert.deepEqual(c.readJSON('Sure {not json} ```json\n{"hp": +5, "bag": ["a",],}\n```'), { hp: 5, bag: ['a'] });
  assert.equal(c.readJSON('nothing'), null);
  assert.equal('Hello.\n<tracker>{"a":{}}</tracker>'.replace(c.INLINE, ''), 'Hello.');
});

test('fields as lines, both ways', () => {
  const f = c.textToFields('Health points! | number 0-100 | 100 | drops | when hurt\nmood | choice calm, tense | calm\nbag | list | rope, lamp\nhappy | yes/no | yes\nfree');
  assert.deepEqual(f.Health_points_, { type: 'number', min: 0, max: 100, label: 'Health points!', default: 100, description: 'drops | when hurt' });
  assert.deepEqual([f.mood.options, f.bag.default, f.happy.default, f.free.type], [['calm', 'tense'], ['rope', 'lamp'], true, 'text']);
  for (const t of [...c.READY, { fields: f }]) assert.deepEqual(c.textToFields(c.fieldsToText(t)), c.normalize(t).fields);
  for (const t of c.READY) assert.deepEqual(c.check(c.normalize(t)), []);
});
