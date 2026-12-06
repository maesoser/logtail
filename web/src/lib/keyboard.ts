// True when a keyboard event comes from somewhere the user is typing or interacting
// with a widget (inputs, selects, dialogs, menus), where single-key shortcuts must not fire.
export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (target.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]')) return true;
  return target.closest('[role="dialog"], [role="menu"], [role="listbox"], [role="combobox"]') !== null;
}

// Single-key shortcuts should not hijack browser or OS combinations.
export function hasModifier(e: KeyboardEvent): boolean {
  return e.metaKey || e.ctrlKey || e.altKey;
}
