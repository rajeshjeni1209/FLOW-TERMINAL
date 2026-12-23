/** Light (default) or dark colour theme, saved per browser. Colours are CSS tokens in terminal.css. */
export type Theme = 'light' | 'dark';
const KEY = 'flow.theme';
const BAR: Record<Theme, string> = { light: '#ffffff', dark: '#060b14' };

export function storedTheme(): Theme {
  try { return localStorage.getItem(KEY) === 'dark' ? 'dark' : 'light'; } catch { return 'light'; }
}

/** Run before the first render so the page never flashes the other theme. */
export function applyTheme(theme: Theme = storedTheme()) {
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', BAR[theme]);
}

/** Charts read their colours from the tokens when they are created, so switching reloads the page to redraw them. */
export function switchTheme(theme: Theme) {
  try { localStorage.setItem(KEY, theme); } catch { /* private mode: applies to this page only */ }
  applyTheme(theme);
  location.reload();
}
