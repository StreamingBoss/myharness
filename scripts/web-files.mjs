// Lists the files of a browser build that belong on a public web server, one path per line,
// in upload order. Source maps and README.txt are for people who download the folder, not for
// site visitors. The list stops with an error if a published file names a local path.
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const isPublished = file => !file.endsWith('.map') && file !== 'README.txt';

export async function webFiles(root = 'dist/browser', localPath = process.cwd()) {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  const files = entries.filter(entry => entry.isFile())
    .map(entry => path.relative(root, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'))
    .filter(isPublished);
  for (const file of files) if ((await readFile(path.join(root, file), 'utf8')).includes(localPath)) throw new Error(`${file} names the local path ${localPath}; it must not be published`);
  // index.html goes last, so a visitor never gets a new page that loads files not uploaded yet.
  return files.sort((a, b) => (a === 'index.html') - (b === 'index.html') || a.localeCompare(b));
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) console.log((await webFiles()).join('\n'));
