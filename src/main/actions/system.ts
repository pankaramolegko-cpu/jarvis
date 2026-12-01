import { shell } from 'electron';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { dataDir } from '../paths';
import { log } from '../logger';

const execFileAsync = promisify(execFile);

export const SETTINGS_PAGES: Record<string, string> = {
  home: '',
  display: 'display',
  sound: 'sound',
  audio: 'sound',
  volume: 'sound',
  bluetooth: 'bluetooth',
  devices: 'bluetooth',
  wifi: 'network-wifi',
  network: 'network',
  ethernet: 'network-ethernet',
  vpn: 'network-vpn',
  apps: 'appsfeatures',
  'installed apps': 'appsfeatures',
  uninstall: 'appsfeatures',
  updates: 'windowsupdate',
  update: 'windowsupdate',
  windowsupdate: 'windowsupdate',
  privacy: 'privacy',
  storage: 'storagesense',
  power: 'powersleep',
  battery: 'batterysaver',
  accounts: 'accounts',
  time: 'dateandtime',
  date: 'dateandtime',
  language: 'regionlanguage',
  speech: 'speech',
  voice: 'speech',
  voices: 'speech',
  'text to speech': 'speech',
  'speech recognition': 'speech',
  mouse: 'mousetouchpad',
  keyboard: 'keyboard',
  camera: 'privacy-webcam',
  microphone: 'privacy-microphone',
  notifications: 'notifications',
  about: 'about',
  taskbar: 'taskbar',
  personalization: 'personalization',
  background: 'personalization-background',
  colors: 'personalization-colors',
  themes: 'themes',
  defaultapps: 'defaultapps',
  startup: 'startupapps',
  focus: 'quietmomentshome',
  gaming: 'gaming-gamebar',
};

export function resolveSettingsPage(input: string): { key: string; page: string } {
  const q = (input || 'home').toLowerCase().trim().replace(/^(open|go to|the)\s+/g, '');
  if (q in SETTINGS_PAGES) return { key: q, page: SETTINGS_PAGES[q] };
  for (const [key, page] of Object.entries(SETTINGS_PAGES)) {
    if (key.includes(q) || q.includes(key)) return { key, page };
  }
  return { key: 'home', page: '' };
}

export async function openSettingsPage(input: string): Promise<string> {
  const { key, page } = resolveSettingsPage(input);
  const uri = page ? `ms-settings:${page}` : 'ms-settings:';
  await shell.openExternal(uri);
  return key;
}

const PS_KEY_HELPER = `
$sig = @'
using System;
using System.Runtime.InteropServices;
public class JarvisKeys {
  [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
  public static void Press(byte vk, int times) {
    for (int i = 0; i < times; i++) {
      keybd_event(vk, 0, 0, UIntPtr.Zero);
      keybd_event(vk, 0, 2, UIntPtr.Zero);
      System.Threading.Thread.Sleep(18);
    }
  }
}
'@
Add-Type -TypeDefinition $sig
`;

async function pressKeys(vkName: 'up' | 'down' | 'mute', times: number): Promise<void> {
  const vk = vkName === 'up' ? 0xaf : vkName === 'down' ? 0xae : 0xad;
  const script = `${PS_KEY_HELPER}\n[JarvisKeys]::Press(${vk}, ${Math.max(1, Math.min(60, times))})`;
  await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], {
    windowsHide: true,
    timeout: 20000,
  });
}

/** Set master volume approximately (1 media-key press = 2%). */
export async function setVolume(level: number): Promise<void> {
  const target = Math.max(0, Math.min(100, Math.round(level)));
  await pressKeys('down', 50);
  const ups = Math.round(target / 2);
  if (ups > 0) await pressKeys('up', ups);
}

export async function changeVolume(deltaPercent: number): Promise<void> {
  const presses = Math.max(1, Math.round(Math.abs(deltaPercent) / 2));
  await pressKeys(deltaPercent >= 0 ? 'up' : 'down', presses);
}

export async function toggleMute(): Promise<void> {
  await pressKeys('mute', 1);
}

export async function lockWorkstation(): Promise<void> {
  await execFileAsync('rundll32.exe', ['user32.dll,LockWorkStation'], { windowsHide: true, timeout: 10000 });
}

interface Browser {
  id: string;
  label: string;
  exe: string;
  paths: string[];
}

const programmeFiles = process.env.ProgramFiles || 'C:\\Program Files';
const programmeFilesX86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
const localAppData = process.env.LOCALAPPDATA || '';

const BROWSERS: Browser[] = [
  {
    id: 'chrome',
    label: 'Chrome',
    exe: 'chrome.exe',
    paths: [
      path.join(programmeFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(programmeFilesX86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    ],
  },
  {
    id: 'edge',
    label: 'Edge',
    exe: 'msedge.exe',
    paths: [
      path.join(programmeFilesX86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(programmeFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    ],
  },
  {
    id: 'firefox',
    label: 'Firefox',
    exe: 'firefox.exe',
    paths: [
      path.join(programmeFiles, 'Mozilla Firefox', 'firefox.exe'),
      path.join(programmeFilesX86, 'Mozilla Firefox', 'firefox.exe'),
    ],
  },
  {
    id: 'brave',
    label: 'Brave',
    exe: 'brave.exe',
    paths: [
      path.join(programmeFiles, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
      path.join(localAppData, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
    ],
  },
];

const BROWSER_ALIASES: Record<string, string> = {
  chrome: 'chrome',
  'chrome browser': 'chrome',
  'google chrome': 'chrome',
  'google chrome browser': 'chrome',
  google: 'chrome',
  edge: 'edge',
  'edge browser': 'edge',
  'microsoft edge': 'edge',
  msedge: 'edge',
  firefox: 'firefox',
  'firefox browser': 'firefox',
  mozilla: 'firefox',
  'mozilla firefox': 'firefox',
  brave: 'brave',
  'brave browser': 'brave',
};

/** Fall back to the Windows "App Paths" registry for non-standard installs. */
async function registryBrowserPath(exe: string): Promise<string | null> {
  for (const hive of ['HKLM', 'HKCU']) {
    try {
      const { stdout } = await execFileAsync(
        'reg.exe',
        ['query', `${hive}\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\${exe}`, '/ve'],
        { windowsHide: true, timeout: 5000 },
      );
      const match = stdout.match(/REG_SZ\s+(.+)\s*$/im);
      const exePath = match?.[1]?.trim().replace(/^"|"$/g, '');
      if (exePath && fs.existsSync(exePath)) return exePath;
    } catch {
      /* not registered in this hive */
    }
  }
  return null;
}

async function findBrowser(name: string): Promise<(Browser & { file: string }) | null> {
  const id = BROWSER_ALIASES[name.trim().toLowerCase()];
  if (!id) return null;
  const browser = BROWSERS.find((b) => b.id === id);
  if (!browser) return null;
  for (const candidate of browser.paths) {
    if (candidate && fs.existsSync(candidate)) return { ...browser, file: candidate };
  }
  const registered = await registryBrowserPath(browser.exe);
  return registered ? { ...browser, file: registered } : null;
}

/**
 * Open an http(s) URL. When a browser is named ("chrome", "edge", …) that
 * browser is launched directly instead of handing the URL to the Windows
 * default handler.
 */
export async function openUrl(url: string, browser?: string): Promise<string> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('Invalid URL');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('Only http(s) URLs are allowed');

  const wanted = (browser ?? '').trim();
  if (wanted && !/^(default|system|any)$/i.test(wanted)) {
    const target = await findBrowser(wanted);
    if (!target) throw new Error(`I could not find ${wanted} on this PC.`);
    const child = spawn(target.file, [parsed.toString()], { detached: true, stdio: 'ignore' });
    child.unref();
    return target.label;
  }

  await shell.openExternal(parsed.toString());
  return 'the default browser';
}

export async function searchWeb(query: string, browser?: string): Promise<string> {
  const url = `https://duckduckgo.com/?q=${encodeURIComponent(query)}`;
  return openUrl(url, browser);
}

export function notesFile(): string {
  return path.join(dataDir(), 'notes.md');
}

export function appendNote(text: string): string {
  const clean = text.trim().slice(0, 4000);
  if (!clean) throw new Error('Empty note');
  const file = notesFile();
  const header = fs.existsSync(file) ? '' : '# Jarvis notes\n\n';
  fs.appendFileSync(file, `${header}- ${new Date().toLocaleString()} — ${clean}\n`, 'utf8');
  return file;
}

const memoryFile = () => path.join(dataDir(), 'memory.json');

export function loadMemory(): string[] {
  try {
    const raw = JSON.parse(fs.readFileSync(memoryFile(), 'utf8')) as { facts?: unknown };
    return Array.isArray(raw.facts) ? raw.facts.filter((f): f is string => typeof f === 'string').slice(-40) : [];
  } catch {
    return [];
  }
}

export function addMemory(fact: string): string[] {
  const clean = fact.trim().slice(0, 300);
  const facts = loadMemory();
  if (clean && !facts.some((f) => f.toLowerCase() === clean.toLowerCase())) {
    facts.push(clean);
    try {
      fs.mkdirSync(dataDir(), { recursive: true });
      fs.writeFileSync(memoryFile(), JSON.stringify({ facts: facts.slice(-40) }, null, 2), 'utf8');
    } catch (err) {
      log('memory write failed', err);
    }
  }
  return facts;
}

export function clearMemory(): void {
  try {
    fs.writeFileSync(memoryFile(), JSON.stringify({ facts: [] }, null, 2), 'utf8');
  } catch (err) {
    log('memory clear failed', err);
  }
}
