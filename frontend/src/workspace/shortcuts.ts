/** Keyboard shortcuts as they are shown, in the platform's own notation. */
const mac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

/** The modifier for undo, redo, zoom and search: ⌘ on a Mac, Ctrl elsewhere. */
export const MOD = mac ? '⌘' : 'Ctrl';
export const SEARCH_SHORTCUT = mac ? '⌘K' : 'Ctrl K';
/** A new general note in the journal. (Ctrl+N belongs to the browser: it opens a new window.) */
export const NEW_NOTE_SHORTCUT = mac ? '⌥N' : 'Alt N';

/** Alt+N, matched by the physical key so it works whatever the keyboard layout types for it. */
export const isNewNoteShortcut = (event: KeyboardEvent) => event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && event.code === 'KeyN';

/** Hides the sidebar and brings it back, as in many editors. */
export const SIDEBAR_SHORTCUT = mac ? '⌘B' : 'Ctrl B';
export const isSidebarShortcut = (event: KeyboardEvent) => (mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'b';
