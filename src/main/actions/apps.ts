import { app, shell } from 'electron';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import type { AppEntry } from '../../shared/types';
import { log } from '../logger';

const execFileAsync = promisify(execFile);
const CACHE_TTL = 12 * 60 * 60 * 1000;

let cachedApps: AppEntry[] | null = null;
let cacheAt = 0;

const cacheFile = () => path.join(app.getPath('userData'), 'apps-cache.json');

const BAD_NAME = /(uninstall|unins\d|readme|release notes|licen[cs]e|website|documentation|help center|changelog)/i;

function normName(name: string): string {
  return name
    .toLowerCase()
    .replace(/\(.*?\)/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

async function walkShortcuts(dir: string, depth: number, out: string[]): Promise<void> {
  if (depth > 5) return;
  let entries: fs.Dirent[];
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      await walkShortcuts(full, depth + 1, out);
    } else if (e.isFile() && e.name.toLowerCase().endsWith('.lnk')) {
      if (!BAD_NAME.test(e.name)) out.push(full);
    }
  }
}

async function scanStartMenu(): Promise<AppEntry[]> {
  const roots = [
    path.join(process.env.ProgramData || 'C:\\ProgramData', 'Microsoft\\Windows\\Start Menu\\Programs'),
    path.join(process.env.APPDATA || '', 'Microsoft\\Windows\\Start Menu\\Programs'),
  ];
  const files: string[] = [];
  for (const r of roots) await walkShortcuts(r, 0, files);
  return files.map((f) => ({
    id: `lnk:${f.toLowerCase()}`,
    name: path.basename(f, '.lnk'),
    source: 'startmenu' as const,
    target: f,
  }));
}

async function scanUwp(): Promise<AppEntry[]> {
  try {
    const { stdout } = await execFileAsync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-Command',
        'Get-StartApps | Select-Object Name,AppID | ConvertTo-Json -Compress',
      ],
      { windowsHide: true, timeout: 25000, maxBuffer: 4 * 1024 * 1024 },
    );
    const parsed = JSON.parse(stdout.trim() || '[]') as Array<{ Name?: string; AppID?: string }>;
    const arr = Array.isArray(parsed) ? parsed : [parsed];
    return arr
      .filter((x) => x && typeof x.Name === 'string' && typeof x.AppID === 'string')
      .filter((x) => !BAD_NAME.test(x.Name!))
      .map((x) => ({
        id: `uwp:${x.AppID!.toLowerCase()}`,
        name: x.Name!.trim(),
        source: 'uwp' as const,
        target: x.AppID!,
      }));
  } catch (err) {
    log('UWP scan failed', err);
    return [];
  }
}

function dedupe(apps: AppEntry[]): AppEntry[] {
  const byName = new Map<string, AppEntry>();
  for (const a of apps) {
    const key = normName(a.name);
    if (!key) continue;
    const existing = byName.get(key);
    // UWP/AppsFolder entries launch both Win32 and Store apps reliably, so prefer them.
    if (!existing || (existing.source === 'startmenu' && a.source === 'uwp')) byName.set(key, a);
  }
  return Array.from(byName.values()).sort((a, b) => a.name.localeCompare(b.name));
}

export async function scanApps(force = false): Promise<AppEntry[]> {
  if (!force && cachedApps && Date.now() - cacheAt < CACHE_TTL) return cachedApps;

  if (!force) {
    try {
      const raw = JSON.parse(await fsp.readFile(cacheFile(), 'utf8')) as { at: number; apps: AppEntry[] };
      if (raw && Array.isArray(raw.apps) && Date.now() - raw.at < CACHE_TTL) {
        cachedApps = raw.apps;
        cacheAt = raw.at;
        return cachedApps;
      }
    } catch {
      /* no cache */
    }
  }

  const [lnk, uwp] = await Promise.all([scanStartMenu(), scanUwp()]);
  const apps = dedupe([...uwp, ...lnk]);
  cachedApps = apps;
  cacheAt = Date.now();
  try {
    await fsp.mkdir(path.dirname(cacheFile()), { recursive: true });
    await fsp.writeFile(cacheFile(), JSON.stringify({ at: cacheAt, apps }));
  } catch (err) {
    log('apps cache write failed', err);
  }
  log(`app scan: ${apps.length} apps`);
  return apps;
}

export function cachedAppList(): AppEntry[] {
  return cachedApps ?? [];
}

function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (!m) return n;
  if (!n) return m;
  let prev = new Array<number>(n + 1);
  let cur = new Array<number>(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    cur[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
    }
    [prev, cur] = [cur, prev];
  }
  return prev[n];
}

export function scoreMatch(query: string, name: string): number {
  const q = normName(query);
  const n = normName(name).replace(/^microsoft /, '');
  if (!q || !n) return 0;
  if (q === n) return 1000;
  if (n === q.replace(/^microsoft /, '')) return 990;
  if (n.startsWith(q)) return 800 - Math.min(200, n.length - q.length);
  if (n.includes(q)) return 620 - Math.min(120, n.length - q.length);
  const qt = q.split(' ').filter(Boolean);
  const nt = new Set(n.split(' ').filter(Boolean));
  if (qt.length) {
    const overlap = qt.filter((t) => nt.has(t)).length / qt.length;
    if (overlap > 0) return 300 + overlap * 250;
  }
  const dist = levenshtein(q, n);
  const sim = 1 - dist / Math.max(q.length, n.length);
  return sim > 0.62 ? sim * 300 : 0;
}

export function resolveApp(query: string, apps: AppEntry[]): { app: AppEntry; score: number } | null {
  let best: { app: AppEntry; score: number } | null = null;
  for (const a of apps) {
    const score = scoreMatch(query, a.name);
    if (!best || score > best.score) best = { app: a, score };
  }
  return best && best.score >= 260 ? best : null;
}

export async function launchApp(app: AppEntry): Promise<void> {
  if (app.source === 'uwp') {
    const { spawn } = await import('node:child_process');
    const child = spawn('explorer.exe', [`shell:AppsFolder\\${app.target}`], {
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
    });
    child.unref();
    return;
  }
  const err = await shell.openPath(app.target);
  if (err) throw new Error(err);
}
