// Dice: "2d6+3", "d20", "4d6-1". Fair rolls for the user and, as a tool, for the roleplay model.
function roll(formula) {
  const f = String(formula || '').replace(/\s+/g, '').toLowerCase();
  const m = f.match(/^(\d*)d(\d+)([+-]\d+)?$/);
  if (!m) throw new Error(`"${formula}" is not dice like 2d6+1`);
  const n = Math.min(Number(m[1]) || 1, 100), sides = Math.min(Number(m[2]), 1000), mod = Number(m[3]) || 0;
  if (!sides) throw new Error('dice need at least one side');
  const rolls = Array.from({ length: n }, () => 1 + Math.floor(Math.random() * sides));
  const total = rolls.reduce((a, b) => a + b, 0) + mod;
  return { formula: f, rolls, mod, total, text: `${f}: ${rolls.join(' + ')}${mod ? ` ${mod > 0 ? '+' : '-'} ${Math.abs(mod)}` : ''} = ${total}` };
}

export default async function (api) {
  const dice = api.settings.button || '1d20';
  api.addChatButton({ label: '🎲', title: `Roll ${dice}`, run: (ctx) => ctx.send(`*rolls ${roll(dice).text}*`) });
  api.addCommand('roll', { help: '<dice> roll and send, e.g. /roll 2d6+1', run: async (args) => { await api.chat.send(`*rolls ${roll(args || dice).text}*`); return ''; } });
  if (api.settings.tool) {
    api.addTool({
      name: 'roll_dice',
      description: 'Roll dice for an uncertain outcome (attacks, checks, luck) instead of choosing the result yourself. Narrate the result.',
      parameters: { type: 'object', properties: { formula: { type: 'string', description: 'Dice like 1d20, 2d6+3' }, reason: { type: 'string' } }, required: ['formula'] },
      run: ({ formula }) => roll(formula).text,
    });
  }
}
