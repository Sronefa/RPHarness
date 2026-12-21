// Built-in themes. Applying one rewrites the :root block of ui/theme.css (anything
// after it, such as rules the builder added, is kept) and records the change.

import { fs } from './fs.js';
import * as history from './history.js';

const SANS = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
const SERIF = 'Georgia, "Noto Serif", "Times New Roman", serif';

export const THEMES = {
  Midnight: { '--bg': '#121317', '--panel': '#1b1d23', '--panel-2': '#24272f', '--text': '#e8e6e3', '--muted': '#8d919b', '--accent': '#c58af9', '--user-bubble': '#2a2440', '--char-bubble': '#1b1d23', '--quote': '#f2c66d', '--action': '#a9b4c8', '--font': SANS },
  AMOLED: { '--bg': '#000000', '--panel': '#0b0b0d', '--panel-2': '#16161a', '--text': '#e6e6e6', '--muted': '#808089', '--accent': '#8ab4f8', '--user-bubble': '#101a2b', '--char-bubble': '#0b0b0d', '--quote': '#ffd479', '--action': '#9aa3b2', '--font': SANS },
  Sepia: { '--bg': '#f4ecd8', '--panel': '#ebe0c7', '--panel-2': '#e0d3b6', '--text': '#3b2f22', '--muted': '#7d6b55', '--accent': '#9c4a1a', '--user-bubble': '#e3d2ad', '--char-bubble': '#efe5cd', '--quote': '#7a3e0e', '--action': '#6e6152', '--font': SERIF },
  Light: { '--bg': '#f7f7f9', '--panel': '#ffffff', '--panel-2': '#eceef2', '--text': '#1d1f24', '--muted': '#6b7080', '--accent': '#6b4fd8', '--user-bubble': '#e8e3fb', '--char-bubble': '#ffffff', '--quote': '#9a5b00', '--action': '#5b6475', '--font': SANS },
  Forest: { '--bg': '#0f1612', '--panel': '#16201a', '--panel-2': '#1f2c24', '--text': '#e3ebe4', '--muted': '#87998c', '--accent': '#6fcf8f', '--user-bubble': '#1d3326', '--char-bubble': '#16201a', '--quote': '#e9c46a', '--action': '#a3b8a9', '--font': SANS },
  Ocean: { '--bg': '#0d1520', '--panel': '#132030', '--panel-2': '#1b2b3f', '--text': '#e2ecf5', '--muted': '#8a9bb0', '--accent': '#4fc3f7', '--user-bubble': '#163352', '--char-bubble': '#132030', '--quote': '#ffcc80', '--action': '#9fb3c8', '--font': SANS },
};

export const FONTS = { System: SANS, Serif: SERIF, Rounded: '"Nunito", "Quicksand", "Varela Round", ui-rounded, system-ui, sans-serif', Monospace: 'ui-monospace, "Roboto Mono", monospace', Casual: '"Comic Neue", "Coming Soon", "Comic Sans MS", casual, cursive' };

const ROOT = /:root\s*\{[^}]*\}/;

export function readVars(css) {
  const m = ROOT.exec(css || '');
  const out = {};
  if (m) for (const [, k, v] of m[0].matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) out[k] = v.trim();
  return out;
}

/** Returns new theme CSS with `vars` merged into the :root block. */
export function withVars(css, vars) {
  const merged = { ...readVars(css), ...vars };
  const block = `:root {\n${Object.entries(merged).map(([k, v]) => `  ${k}: ${v};`).join('\n')}\n}`;
  if (css && ROOT.test(css)) return css.replace(ROOT, block);
  return `/* Workspace theme. The builder (and you) can rewrite this file freely. */\n${block}\n${css || ''}`;
}

/** Updates ui/theme.css (recorded in the change history) and the live page. */
export async function setVars(vars, note) {
  const css = withVars((await fs.read('ui/theme.css')) || '', vars);
  await history.writeTracked('ui/theme.css', css, { source: 'user', note });
  const el = document.getElementById('workspace-theme');
  if (el) el.textContent = css;
  else document.head.append(Object.assign(document.createElement('style'), { id: 'workspace-theme', textContent: css }));
  return css;
}

/** Name of the built-in theme the current colours match, or null. */
export function currentTheme(css) {
  const v = readVars(css);
  return Object.keys(THEMES).find((n) => Object.entries(THEMES[n]).every(([k, x]) => k === '--font' || v[k] === x)) || null;
}
