import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import test from 'node:test';
import { chromium, type Page } from 'playwright';
import { openSessions } from './ui-panels.js';

async function staticServer(t: { after(callback: () => unknown): void }) {
  const child = spawn(process.execPath, ['scripts/serve-browser.mjs'], { env: { ...process.env, MYHARNESS_PORT: '0' }, stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => { child.kill('SIGTERM'); });
  return new Promise<string>((resolve, reject) => {
    let output = ''; const timer = setTimeout(() => reject(new Error('Static server did not start: ' + output)), 10000);
    child.stdout.on('data', chunk => { output += String(chunk); const match = output.match(/http:\/\/localhost:(\d+)/); if (match) { clearTimeout(timer); resolve('http://127.0.0.1:' + match[1]); } });
    child.once('error', reject);
  });
}
const ready = (page: Page) => page.waitForFunction(() => document.querySelectorAll('.tool-checkbox').length === 12);
/** The saved sessions of the list, as [id, name]; the recorded ones have a `recorded:` value. */
const saved = (page: Page) => page.locator('#session-select option').evaluateAll(options => options.map(option => option as HTMLOptionElement).filter(option => !option.value.startsWith('recorded:')).map(option => [option.value, option.text.split(' — ')[0]!]));
const answer = (page: Page, text?: string) => page.once('dialog', dialog => { void (text === undefined ? dialog.dismiss() : dialog.accept(text)); });

test('the session selected in the list is renamed or deleted from the sessions panel', async t => {
  const base = await staticServer(t);
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] }); t.after(() => browser.close());
  const context = await browser.newContext(), page = await context.newPage(), errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/recorded/index.json', route => route.fulfill({ json: [{ language: 'en', file: 'en/example.json', name: 'Recorded example' }] }));
  await page.goto(base + '/?database=session-manage-ui&lang=en'); await ready(page);

  // Rename the open session: the header shows the new name.
  await openSessions(page);
  const [[first]] = await saved(page) as [[string, string]];
  answer(page, 'Alpha'); await page.locator('#rename-session').click();
  await page.waitForFunction(() => document.getElementById('session-title')!.textContent === 'Alpha');
  assert.deepEqual(await saved(page), [[first, 'Alpha']]);
  // A cancelled or empty name changes nothing.
  answer(page); await page.locator('#rename-session').click(); answer(page, ' '); await page.locator('#rename-session').click();
  assert.deepEqual(await saved(page), [[first, 'Alpha']]);

  // A reload in the same tab keeps the open session; a new tab is a fresh visit and opens on an empty one. Here the
  // open session is still empty, so the new tab reuses it.
  await page.reload(); await ready(page); assert.equal(await page.locator('#session-title').innerText(), 'Alpha');
  const tab = await context.newPage(); await tab.goto(base + '/?database=session-manage-ui&lang=en'); await ready(tab);
  assert.equal(await tab.locator('#session-title').innerText(), 'Alpha'); await tab.close();
  await openSessions(page);

  // Rename a session that is not open: it stays selected and the open session keeps its name.
  await page.locator('#new-session').click(); await page.waitForFunction(() => document.querySelectorAll('#session-select option:not([value^="recorded:"])').length === 2);
  await openSessions(page);
  const second = await page.locator('#session-select').inputValue(); assert.notEqual(second, first);
  await page.locator('#session-select').selectOption(first);
  answer(page, 'Beta'); await page.locator('#rename-session').click();
  await page.waitForFunction(() => document.getElementById('session-status')!.textContent === 'saved' && [...document.querySelectorAll('#session-select option')].some(option => option.textContent!.startsWith('Beta')));
  assert.equal(await page.locator('#session-select').inputValue(), first); assert.equal(await page.locator('#session-title').innerText(), 'New session');

  // A recorded session ships with the page: it can be neither renamed nor deleted.
  await page.locator('#session-select').selectOption('recorded:en/example.json');
  assert.ok(await page.locator('#rename-session').isDisabled() && await page.locator('#delete-session').isDisabled());
  await page.locator('#session-select').selectOption(first);
  assert.ok(await page.locator('#rename-session').isEnabled() && await page.locator('#delete-session').isEnabled());

  // Delete asks first; refusing keeps the session.
  let question = ''; page.once('dialog', dialog => { question = dialog.message(); void dialog.dismiss(); });
  await page.locator('#delete-session').click();
  assert.equal(question, 'Delete the session “Beta”? This cannot be undone.'); assert.equal((await saved(page)).length, 2);
  answer(page, ''); await page.locator('#delete-session').click();
  await page.waitForFunction(() => document.getElementById('session-status')!.textContent === 'deleted');
  assert.deepEqual((await saved(page)).map(item => item[0]), [second]); assert.equal(await page.locator('#session-select').inputValue(), second);

  // Deleting the open session, the last one here, opens a new empty session.
  answer(page, ''); await page.locator('#delete-session').click();
  await page.waitForFunction(id => { const options = [...document.querySelectorAll('#session-select option:not([value^="recorded:"])')] as HTMLOptionElement[]; return options.length === 1 && options[0]!.value !== id; }, second);
  await ready(page); await openSessions(page);
  assert.equal(await page.locator('#session-title').innerText(), 'New session');

  assert.deepEqual(errors, []);
});
