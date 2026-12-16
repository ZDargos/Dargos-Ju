// Makes the Watch feed's subtitles on your own computer, since YouTube refuses to give audio to
// GitHub's machines. GitHub (.github/workflows/watch.yml) finds the videos; this takes them from
// the queue on the `watch-data` branch, makes subtitles (media.py), adds them to the feed
// (build.ts) and pushes, batch by batch, until the time is up or the queue is empty.
// On Windows, scripts/watch/setup-windows.ps1 runs it every hour.
//
// Usage: node scripts/watch/run-local.ts [--minutes 50] [--discover]
//   --discover  also look for new videos from here (normally GitHub does that)
//
// Needs git (able to push to this repository), Node 22+ and Python 3.10+; it installs its Python
// packages itself. After each batch it also adds English translations (translate.py). Settings can go in scripts/watch/.env as KEY=value
// lines (never committed), e.g. YOUTUBE_API_KEY for --discover, or WHISPER_DEVICE=cpu.

import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const dataDir = process.env.WATCH_DIR ?? join(root, '.watch-data');
// Python packages live in their own environment next to the code, so they never change the
// versions other projects on this computer use. Set PYTHON to use a different interpreter.
const win = process.platform === 'win32';
const venv = join(root, '.watch-venv');
const venvPython = join(venv, win ? 'Scripts\\python.exe' : 'bin/python');
if (!process.env.PYTHON && !existsSync(venvPython)) {
  console.log(`Making a Python environment in ${venv}`);
  execFileSync(win ? 'python' : 'python3', ['-m', 'venv', venv], { stdio: 'inherit' });
}
const python = process.env.PYTHON ?? venvPython;
const minutesArg = process.argv.indexOf('--minutes');
const minutes = Number(minutesArg > 0 ? process.argv[minutesArg + 1] : 50);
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

// Python packages: installed again whenever the requirement files change (new pieces arrive by
// themselves this way).
const reqs = ['requirements.txt', 'requirements-gpu.txt'].map((f) => readFileSync(join(here, f), 'utf8')).join('\n');
const stamp = join(process.env.PYTHON ? root : venv, '.watch-pip-stamp');
const gpu = spawnSync('nvidia-smi', [], { stdio: 'ignore' }).status === 0;
const want = `${reqs}\ngpu=${gpu}\ntorch=cuda-check`;
if (!existsSync(stamp) || readFileSync(stamp, 'utf8') !== want) {
  log('Installing Python packages');
  const pip = (...args: string[]) => {
    const r = spawnSync(python, ['-m', 'pip', 'install', '--upgrade', ...args], { stdio: 'inherit' });
    if (r.status !== 0) throw new Error(`pip install ${args.join(' ')} failed`);
  };
  // torch first, from PyTorch's own CUDA index: anything that installs it later from PyPI gets the
  // CPU-only build on Windows. The newest CUDA build this driver runs wins; checked by asking torch.
  if (gpu) {
    const cuda = () => spawnSync(python, ['-c', 'import sys, torch; sys.exit(0 if torch.cuda.is_available() else 1)'], { stdio: 'ignore' }).status === 0;
    for (const index of ['cu130', 'cu128', 'cu126']) {
      if (cuda()) break;
      log(`Installing torch for CUDA (${index})`);
      spawnSync(python, ['-m', 'pip', 'install', '--upgrade', '--force-reinstall', 'torch', '--index-url', `https://download.pytorch.org/whl/${index}`], { stdio: 'inherit' });
    }
    if (!cuda()) log('torch cannot use the GPU; English translations will be skipped.');
    pip('-r', join(here, 'requirements-gpu.txt'));
  }
  pip('-r', join(here, 'requirements.txt'));
  writeFileSync(stamp, want);
}

// Packages changed since the last run (the scheduled task pulls new code first): reinstall them.
const lock = join(root, 'package-lock.json');
const installed = join(root, 'node_modules', '.package-lock.json');
if (!existsSync(installed) || statSync(installed).mtimeMs < statSync(lock).mtimeMs) {
  log('Installing npm packages');
  execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['ci', '--no-audit', '--no-fund'], { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' });
}

// The data branch, in its own folder next to the code.
if (!existsSync(join(dataDir, '.git'))) {
  const origin = execFileSync('git', ['-C', root, 'remote', 'get-url', 'origin'], { encoding: 'utf8' }).trim();
  log(`Cloning the watch-data branch into ${dataDir}`);
  execFileSync('git', ['clone', '-q', '--depth', '1', '--branch', 'watch-data', origin, dataDir], { stdio: 'inherit' });
}
// Start from what's on GitHub; anything left over from a run that was cut short is dropped.
git('fetch', '-q', 'origin', 'watch-data');
git('reset', '-q', '--hard', 'origin/watch-data');
git('clean', '-qfd');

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

if (process.argv.includes('--discover')) {
  const found = node(join(here, 'discover.ts'));
  process.stdout.write(found.stdout ?? '');
  save('Find new videos');
}

/** English for videos that don't have it yet (translate.py), for up to `cap` minutes of what's left. */
function translate(cap: number) {
  const left = Math.min(cap, (deadline - Date.now()) / 60_000);
  if (left < 1) return;
  spawnSync(python, [join(here, 'translate.py'), dataDir, '--minutes', left.toFixed(1)], { cwd: root, env, stdio: 'inherit' });
}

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
    translate(10);
    save('Add videos');
  }
  // Time left (or a queue that's empty): translate videos that don't have English yet.
  translate(15);
  save('Add videos');
} finally {
  rmSync(work, { recursive: true, force: true });
}
log('Done.');
