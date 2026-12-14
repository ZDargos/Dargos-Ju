// Grows the Watch feed from your own computer: the same steps as .github/workflows/watch.yml
// (find videos, make subtitles, add them to the `watch-data` branch), for when YouTube refuses
// GitHub's machines. Windows: scripts/watch/setup-windows.ps1 runs this every 3 hours.
//
// Usage: node scripts/watch/run-local.ts [--minutes 150]
//
// Needs git (signed in, able to push to this repository), Node 22+ and Python 3.10+ with
// scripts/watch/requirements.txt installed. A YouTube Data API key, if you have one, goes in
// scripts/watch/.env as YOUTUBE_API_KEY=... (that file is never committed).

import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const dataDir = process.env.WATCH_DIR ?? join(root, '.watch-data');
const python = process.env.PYTHON ?? (process.platform === 'win32' ? 'python' : 'python3');
const minutesArg = process.argv.indexOf('--minutes');
const minutes = Number(minutesArg > 0 ? process.argv[minutesArg + 1] : 150);
const deadline = Date.now() + minutes * 60_000;

// scripts/watch/.env: KEY=value lines.
const envFile = join(here, '.env');
if (existsSync(envFile))
  for (const line of readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
  }
const env = { ...process.env, WATCH_DIR: dataDir, PYTHON: python };

const git = (...args: string[]) => execFileSync('git', ['-C', dataDir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim();
const node = (...args: string[]) => spawnSync(process.execPath, args, { cwd: root, env, stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8' });

function log(msg: string) {
  console.log(`[${new Date().toLocaleTimeString()}] ${msg}`);
}

// The data branch, in its own folder next to the code.
if (!existsSync(join(dataDir, '.git'))) {
  const origin = execFileSync('git', ['-C', root, 'remote', 'get-url', 'origin'], { encoding: 'utf8' }).trim();
  log(`Cloning the watch-data branch into ${dataDir}`);
  execFileSync('git', ['clone', '-q', '--depth', '1', '--branch', 'watch-data', origin, dataDir], { stdio: 'inherit' });
}
git('pull', '-q', '--rebase', 'origin', 'watch-data');

function save(message: string) {
  git('add', '-A');
  if (!git('status', '--porcelain')) return;
  git('commit', '-q', '-m', message);
  for (let i = 1; i <= 4; i++) {
    try {
      git('push', '-q', 'origin', 'HEAD:watch-data');
      return;
    } catch {
      git('pull', '-q', '--rebase', 'origin', 'watch-data');
    }
  }
  throw new Error('Could not push to watch-data');
}

const found = node(join(here, 'discover.ts'));
process.stdout.write(found.stdout ?? '');
save('Find new videos');

const work = mkdtempSync(join(tmpdir(), 'watch-'));
try {
  while (Date.now() < deadline) {
    const pick = node(join(here, 'build.ts'), '--pick', '12');
    const ids = (pick.stdout ?? '').trim();
    if (!ids) {
      log('Queue is empty.');
      break;
    }
    const idsFile = join(work, 'batch.txt');
    const mediaDir = join(work, 'media');
    rmSync(mediaDir, { recursive: true, force: true });
    writeFileSync(idsFile, ids + '\n');
    spawnSync(python, [join(here, 'media.py'), idsFile, mediaDir], { cwd: root, env, stdio: 'inherit' });
    const built = node(join(here, 'build.ts'), mediaDir);
    process.stdout.write(built.stdout ?? '');
    if (built.status === 3) {
      log('YouTube refused every video in the batch; stopping for now.');
      break;
    }
    if (built.status !== 0) throw new Error(`build.ts failed (${built.status})`);
    save('Add videos');
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
log('Done.');
