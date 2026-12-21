import themes from '../data/themes.js';

const ATTRIBUTE = 'data-workbench-theme', owners = new WeakMap();

export function applyThemeScope(theme, document = globalThis.document) {
  const root = document?.documentElement;
  if (!root) return () => {};
  const active = owners.get(root), previous = active ? active.previous : root.getAttribute(ATTRIBUTE);
  // Menus and dialogs portaled to body sit outside the themed workbench shell.
  const palette = Object.keys(themes).find(key => themes[key] === theme) ?? null;
  const previousPalette = active ? active.previousPalette : root.getAttribute('data-palette');
  const scope = theme === themes.graphite ? 'graphite' : null, owner = { previous, previousPalette };
  owners.set(root, owner);
  if (palette) root.setAttribute('data-palette', palette); else root.removeAttribute('data-palette');
  if (scope) root.setAttribute(ATTRIBUTE, scope); else root.removeAttribute(ATTRIBUTE);
  return () => {
    if (owners.get(root) !== owner) return;
    owners.delete(root);
    if (root.getAttribute('data-palette') === palette) {
      if (previousPalette === null) root.removeAttribute('data-palette');
      else root.setAttribute('data-palette', previousPalette);
    }
    if (root.getAttribute(ATTRIBUTE) !== scope) return;
    if (previous === null) root.removeAttribute(ATTRIBUTE); else root.setAttribute(ATTRIBUTE, previous);
  };
}
