/**
 * The harness version, shown next to the title. Raise it with every published change (package.json carries the same
 * number; a test checks they agree). The browser edition also adds it to its file addresses, so a browser that kept an
 * older copy of a script fetches the new one.
 */
export const VERSION = '0.1.10';
