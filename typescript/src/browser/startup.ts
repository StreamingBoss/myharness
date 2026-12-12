import { BrowserStorage } from './storage.js';
import { BrowserHarness } from './harness.js';
import type { Library } from './catalog.js';

/** `fresh`: a new visit, which opens on an empty session; without it the latest session is reopened (a reload). */
export async function loadBrowserHarness(database: string, libraryURL: string, fresh = false): Promise<BrowserHarness> {
  const response = await fetch(libraryURL);
  if (!response.ok) throw new Error('Could not load the bundled instruction library');
  const library = await response.json() as Library & { workspace: Record<string, string> };
  const storage = await BrowserStorage.open(database);
  try {
    // No model is connected at startup: bootstrap reports model_connected false until the user connects one.
    return await BrowserHarness.open({ storage, library, seed: library.workspace, fresh });
  }
  catch (error) { storage.close(); throw error; }
}
