import type { AppEntry, SceneDocument, ScenePatch, Settings } from '../../shared/types';
import { launchApp, resolveApp } from '../actions/apps';
import {
  addMemory,
  appendNote,
  changeVolume,
  lockWorkstation,
  openSettingsPage,
  openUrl,
  searchWeb,
  setVolume,
  toggleMute,
} from '../actions/system';
import { sanitizeScene } from '../scenes';
import type { ToolSchema } from './client';

export interface SceneToolBridge {
  current(): SceneDocument | null;
  show(doc: SceneDocument): void;
  patch(patch: ScenePatch): void;
  close(): void;
  save(name: string): { ok: boolean; path?: string; error?: string };
  load(name: string): { ok: boolean; error?: string };
}

export interface ToolContext {
  getSettings: () => Settings;
  getApps: () => AppEntry[];
  scene?: SceneToolBridge;
}

export interface ToolOutcome {
  ok: boolean;
  summary: string;
  forModel: string;
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const num = (v: unknown): number => (typeof v === 'number' ? v : Number(v));

export const TOOLS: ToolSchema[] = [
  {
    type: 'function',
    function: {
      name: 'open_app',
      description: 'Launch an installed application by name. Only apps the user has allowed can be launched.',
      parameters: {
        type: 'object',
        properties: { name: { type: 'string', description: 'Application name, e.g. "Calculator" or "Settings"' } },
        required: ['name'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_apps',
      description: 'List installed apps that the user has allowed. Use this when unsure of the exact name.',
      parameters: {
        type: 'object',
        properties: { query: { type: 'string', description: 'Optional filter text' } },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'open_settings',
      description:
        'Open a Windows Settings page. Pages: home, display, sound, bluetooth, wifi, network, apps, updates, privacy, storage, power, accounts, time, mouse, keyboard, camera, microphone, notifications, about, taskbar, personalization, startup.',
      parameters: {
        type: 'object',
        properties: { page: { type: 'string', description: 'Settings page keyword' } },
        required: ['page'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'set_volume',
      description: 'Set the system master volume to a percentage.',
      parameters: {
        type: 'object',
        properties: { level: { type: 'number', description: '0 to 100' } },
        required: ['level'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'change_volume',
      description: 'Increase or decrease the system volume. Use a negative delta to turn it down.',
      parameters: {
        type: 'object',
        properties: { delta: { type: 'number', description: 'Percent change, e.g. 20 or -30' } },
        required: ['delta'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'mute',
      description: 'Toggle (or set) system mute.',
      parameters: { type: 'object', properties: { muted: { type: 'boolean' } } },
    },
  },
  {
    type: 'function',
    function: {
      name: 'open_url',
      description:
        'Open a website. Pass browser ("chrome", "edge", "firefox", "brave") when the user names one; omit it for their default browser.',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string' },
          browser: { type: 'string', description: 'Browser name, e.g. "chrome". Omit for the default browser.' },
        },
        required: ['url'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_web',
      description:
        'Search the web. Pass browser ("chrome", "edge", "firefox", "brave") when the user names one; omit it for their default browser.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string' },
          browser: { type: 'string', description: 'Browser name, e.g. "chrome". Omit for the default browser.' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'write_note',
      description: 'Append a note to the user\'s Jarvis notes file.',
      parameters: {
        type: 'object',
        properties: { text: { type: 'string' } },
        required: ['text'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'remember',
      description: 'Store a durable fact about the user (preferences, names, routines).',
      parameters: {
        type: 'object',
        properties: { fact: { type: 'string' } },
        required: ['fact'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_time',
      description: 'Get the current local date and time.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'lock_pc',
      description: 'Lock the Windows session.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'show_3d_scene',
      description:
        'Render an interactive 3D holographic scene on the user\'s screen. Use this whenever the user asks to see, show, create, or open a 3D object or scene. Provide procedural primitive objects with colors and positions. The viewer opens automatically.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Short scene title, e.g. "Rotating cube".' },
          description: { type: 'string', description: 'One sentence describing the scene.' },
          background: { type: 'string', description: 'Optional background color, default deep navy.' },
          autoRotate: { type: 'boolean', description: 'Slowly rotate the camera. Default true.' },
          objects: {
            type: 'array',
            description: '1-80 objects in the scene.',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string', description: 'Stable short id, e.g. "cube".' },
                type: {
                  type: 'string',
                  enum: ['box', 'sphere', 'cylinder', 'cone', 'torus', 'torusKnot', 'plane', 'ring', 'icosahedron', 'octahedron', 'dodecahedron', 'wedge'],
                },
                color: { type: 'string', description: 'Hex or plain color name, e.g. "#38d3ff" or "red".' },
                position: { type: 'array', items: { type: 'number' }, description: '[x, y, z]' },
                rotation: { type: 'array', items: { type: 'number' }, description: 'Euler angles in radians' },
                scale: { type: 'array', items: { type: 'number' }, description: '[x, y, z] scale' },
                metalness: { type: 'number' },
                roughness: { type: 'number' },
                emissive: { type: 'string' },
                emissiveIntensity: { type: 'number' },
                opacity: { type: 'number' },
                wireframe: { type: 'boolean' },
                spin: { type: 'array', items: { type: 'number' }, description: 'Rotation speed per second [x,y,z]' },
              },
              required: ['type'],
            },
          },
          camera: {
            type: 'object',
            properties: {
              position: { type: 'array', items: { type: 'number' } },
              target: { type: 'array', items: { type: 'number' } },
            },
          },
        },
        required: ['objects'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'update_3d_scene',
      description:
        'Modify the 3D scene currently on screen. Use add/update/remove for objects, and camera/autoRotate/name/background to change the view. Omit ids in update to change every object. Call this for "make it red", "spin it", "add a sphere", "remove the cube", "zoom out", etc.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          description: { type: 'string' },
          background: { type: 'string' },
          autoRotate: { type: 'boolean' },
          add: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                type: {
                  type: 'string',
                  enum: ['box', 'sphere', 'cylinder', 'cone', 'torus', 'torusKnot', 'plane', 'ring', 'icosahedron', 'octahedron', 'dodecahedron', 'wedge'],
                },
                color: { type: 'string' },
                position: { type: 'array', items: { type: 'number' } },
                rotation: { type: 'array', items: { type: 'number' } },
                scale: { type: 'array', items: { type: 'number' } },
                emissive: { type: 'string' },
                wireframe: { type: 'boolean' },
                spin: { type: 'array', items: { type: 'number' } },
              },
              required: ['type'],
            },
          },
          update: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                color: { type: 'string' },
                position: { type: 'array', items: { type: 'number' } },
                rotation: { type: 'array', items: { type: 'number' } },
                scale: { type: 'array', items: { type: 'number' } },
                emissive: { type: 'string' },
                wireframe: { type: 'boolean' },
                opacity: { type: 'number' },
                spin: { type: 'array', items: { type: 'number' } },
              },
            },
          },
          remove: { type: 'array', items: { type: 'string' }, description: 'Object ids to remove, or ["all"].' },
          camera: {
            type: 'object',
            properties: {
              position: { type: 'array', items: { type: 'number' } },
              target: { type: 'array', items: { type: 'number' } },
            },
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'save_3d_scene',
      description: 'Save the current 3D scene to disk so it can be loaded later.',
      parameters: {
        type: 'object',
        properties: { name: { type: 'string', description: 'Name for the saved scene.' } },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'load_3d_scene',
      description: 'Open a previously saved 3D scene by name.',
      parameters: {
        type: 'object',
        properties: { name: { type: 'string' } },
        required: ['name'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'close_3d_scene',
      description: 'Close the 3D scene viewer and return to the dashboard.',
      parameters: { type: 'object', properties: {} },
    },
  },
];

function deny(summary: string, hint: string): ToolOutcome {
  return { ok: false, summary, forModel: `PERMISSION_DENIED: ${hint}` };
}

export async function runTool(name: string, rawArgs: unknown, ctx: ToolContext): Promise<ToolOutcome> {
  const settings = ctx.getSettings();
  const args = (rawArgs && typeof rawArgs === 'object' ? rawArgs : {}) as Record<string, unknown>;
  const apps = ctx.getApps();

  try {
    switch (name) {
      case 'open_app': {
        const query = str(args.name).trim();
        if (!query) return { ok: false, summary: 'No app name', forModel: 'Missing app name.' };

        // Natural aliases for system surfaces.
        if (/^(windows\s+)?settings?$/i.test(query) || /^control panel$/i.test(query)) {
          if (!settings.permissions.allowSystemSettings) return deny('Opening Settings', 'System settings access is disabled. Enable "Windows Settings pages" in Permissions.');
          await openSettingsPage('home');
          return { ok: true, summary: 'Opened Windows Settings', forModel: 'Opened Windows Settings.' };
        }

        const appsAllowed = apps.filter((a) => settings.permissions.allowedAppIds.includes(a.id));
        const hit = resolveApp(query, apps);
        if (!hit) {
          const hint = appsAllowed.slice(0, 8).map((a) => a.name).join(', ');
          return {
            ok: false,
            summary: `App not found: ${query}`,
            forModel: `No installed app matches "${query}".${hint ? ` Allowed apps include: ${hint}.` : ' No apps are allowed yet.'}`,
          };
        }
        if (!settings.permissions.allowedAppIds.includes(hit.app.id)) {
          return deny(
            `${hit.app.name} not allowed`,
            `"${hit.app.name}" is installed but not in the allow-list. Ask the user to enable it in Settings > Permissions.`,
          );
        }
        await launchApp(hit.app);
        return { ok: true, summary: `Opened ${hit.app.name}`, forModel: `Opened ${hit.app.name}.` };
      }

      case 'list_apps': {
        const q = str(args.query).toLowerCase().trim();
        const allowed = apps.filter((a) => settings.permissions.allowedAppIds.includes(a.id));
        const list = (q ? allowed.filter((a) => a.name.toLowerCase().includes(q)) : allowed).slice(0, 60);
        if (!allowed.length) {
          return {
            ok: true,
            summary: 'No apps allowed',
            forModel: 'The user has not allowed any apps yet. Ask them to enable apps in Settings > Permissions.',
          };
        }
        return {
          ok: true,
          summary: `${allowed.length} apps allowed`,
          forModel: `Allowed apps: ${list.map((a) => a.name).join(', ')}${allowed.length > list.length ? ', …' : ''}`,
        };
      }

      case 'open_settings': {
        if (!settings.permissions.allowSystemSettings) return deny('Settings blocked', 'Windows Settings access is disabled in Permissions.');
        const page = str(args.page) || 'home';
        const key = await openSettingsPage(page);
        return { ok: true, summary: `Opened Settings → ${key}`, forModel: `Opened the Windows Settings page "${key}".` };
      }

      case 'set_volume': {
        if (!settings.permissions.allowVolume) return deny('Volume blocked', 'Volume control is disabled in Permissions.');
        const level = Math.max(0, Math.min(100, Math.round(num(args.level))));
        if (Number.isNaN(level)) return { ok: false, summary: 'Bad volume', forModel: 'Invalid volume level.' };
        await setVolume(level);
        return { ok: true, summary: `Volume ${level}%`, forModel: `Set volume to about ${level}%.` };
      }

      case 'change_volume': {
        if (!settings.permissions.allowVolume) return deny('Volume blocked', 'Volume control is disabled in Permissions.');
        const delta = Math.max(-100, Math.min(100, num(args.delta) || 0));
        await changeVolume(delta);
        return {
          ok: true,
          summary: `Volume ${delta > 0 ? '+' : ''}${delta}%`,
          forModel: `Turned the volume ${delta > 0 ? 'up' : 'down'} by about ${Math.abs(delta)} percent.`,
        };
      }

      case 'mute': {
        if (!settings.permissions.allowVolume) return deny('Volume blocked', 'Volume control is disabled in Permissions.');
        await toggleMute();
        return { ok: true, summary: 'Toggled mute', forModel: 'Toggled system mute.' };
      }

      case 'open_url': {
        if (!settings.permissions.allowWeb) return deny('Web blocked', 'Opening websites is disabled in Permissions.');
        const url = str(args.url);
        if (!/^https?:\/\//i.test(url)) return { ok: false, summary: 'Bad URL', forModel: 'Only full http(s) URLs are allowed.' };
        const browser = str(args.browser).trim();
        try {
          const used = await openUrl(url, browser || undefined);
          return { ok: true, summary: `Opened ${url.slice(0, 60)} in ${used}`, forModel: `Opened ${url} in ${used}.` };
        } catch (err) {
          return { ok: false, summary: (err as Error).message, forModel: (err as Error).message };
        }
      }

      case 'search_web': {
        if (!settings.permissions.allowWeb) return deny('Web blocked', 'Web search is disabled in Permissions.');
        const q = str(args.query).trim();
        if (!q) return { ok: false, summary: 'Empty query', forModel: 'Missing search query.' };
        const browser = str(args.browser).trim();
        try {
          const used = await searchWeb(q, browser || undefined);
          return {
            ok: true,
            summary: `Searching "${q.slice(0, 40)}" in ${used}`,
            forModel: `Searched the web for "${q}" in ${used}.`,
          };
        } catch (err) {
          return { ok: false, summary: (err as Error).message, forModel: (err as Error).message };
        }
      }

      case 'write_note': {
        if (!settings.permissions.allowNotes) return deny('Notes blocked', 'Notes are disabled in Permissions.');
        const text = str(args.text).trim();
        if (!text) return { ok: false, summary: 'Empty note', forModel: 'Empty note.' };
        appendNote(text);
        return { ok: true, summary: 'Note saved', forModel: 'Saved the note.' };
      }

      case 'remember': {
        const fact = str(args.fact).trim();
        if (!fact) return { ok: false, summary: 'Empty memory', forModel: 'Empty fact.' };
        addMemory(fact);
        return { ok: true, summary: 'Memory saved', forModel: 'Remembered that.' };
      }

      case 'get_time': {
        const now = new Date();
        return {
          ok: true,
          summary: 'Checked the time',
          forModel: `It is ${now.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })} on ${now.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })}.`,
        };
      }

      case 'lock_pc': {
        if (!settings.permissions.allowPower) return deny('Lock blocked', 'Power actions are disabled in Permissions.');
        await lockWorkstation();
        return { ok: true, summary: 'Locked PC', forModel: 'Locked the PC.' };
      }

      case 'show_3d_scene': {
        if (!ctx.scene) return { ok: false, summary: '3D viewer unavailable', forModel: 'The 3D viewer is unavailable.' };
        const doc = sanitizeScene(
          {
            name: str(args.name) || '3D scene',
            description: str(args.description),
            background: args.background,
            objects: args.objects,
            camera: args.camera,
            autoRotate: args.autoRotate,
          },
          '3D scene',
        );
        ctx.scene.show(doc);
        return {
          ok: true,
          summary: `Rendered ${doc.name} (${doc.objects.length} object${doc.objects.length === 1 ? '' : 's'})`,
          forModel: `The 3D scene "${doc.name}" is now on screen with ${doc.objects.length} object(s). Describe it briefly and invite changes.`,
        };
      }

      case 'update_3d_scene': {
        if (!ctx.scene) return { ok: false, summary: '3D viewer unavailable', forModel: 'The 3D viewer is unavailable.' };
        const current = ctx.scene.current();
        if (!current) {
          return { ok: false, summary: 'No 3D scene open', forModel: 'No 3D scene is open. Use show_3d_scene first.' };
        }
        const patch: ScenePatch = {};
        if (typeof args.name === 'string' && args.name.trim()) patch.name = args.name.trim().slice(0, 60);
        if (typeof args.description === 'string') patch.description = args.description.slice(0, 240);
        if (typeof args.background === 'string') patch.background = args.background;
        if (typeof args.autoRotate === 'boolean') patch.autoRotate = args.autoRotate;
        if (args.camera && typeof args.camera === 'object') patch.camera = args.camera as ScenePatch['camera'];
        if (Array.isArray(args.add) && args.add.length) patch.add = args.add as ScenePatch['add'];
        if (Array.isArray(args.update) && args.update.length) patch.update = args.update as ScenePatch['update'];
        if (Array.isArray(args.remove) && args.remove.length) {
          patch.remove = args.remove.filter((id): id is string => typeof id === 'string');
        }
        if (!Object.keys(patch).length) {
          return { ok: false, summary: 'Nothing to change', forModel: 'No scene changes were supplied.' };
        }
        ctx.scene.patch(patch);
        const bits: string[] = [];
        if (patch.add?.length) bits.push(`added ${patch.add.length}`);
        if (patch.update?.length) bits.push(`updated ${patch.update.length}`);
        if (patch.remove?.length) bits.push(`removed ${patch.remove.length}`);
        if (patch.autoRotate !== undefined) bits.push(patch.autoRotate ? 'spinning' : 'stopped');
        if (patch.name) bits.push(`renamed to ${patch.name}`);
        return {
          ok: true,
          summary: `Scene updated${bits.length ? `: ${bits.join(', ')}` : ''}`,
          forModel: `Updated the scene${bits.length ? ` (${bits.join(', ')})` : ''}.`,
        };
      }

      case 'save_3d_scene': {
        if (!ctx.scene) return { ok: false, summary: '3D viewer unavailable', forModel: 'The 3D viewer is unavailable.' };
        const current = ctx.scene.current();
        if (!current) return { ok: false, summary: 'No 3D scene open', forModel: 'No 3D scene is open to save.' };
        const name = str(args.name).trim() || current.name || '3D scene';
        const result = ctx.scene.save(name);
        if (!result.ok) return { ok: false, summary: 'Scene save failed', forModel: result.error || 'Could not save the scene.' };
        return { ok: true, summary: `Saved scene "${name}"`, forModel: `Saved the 3D scene as "${name}".` };
      }

      case 'load_3d_scene': {
        if (!ctx.scene) return { ok: false, summary: '3D viewer unavailable', forModel: 'The 3D viewer is unavailable.' };
        const name = str(args.name).trim();
        if (!name) return { ok: false, summary: 'No scene name', forModel: 'Missing scene name.' };
        const result = ctx.scene.load(name);
        if (!result.ok) return { ok: false, summary: 'Scene not found', forModel: result.error || `No saved scene named "${name}".` };
        return { ok: true, summary: `Loaded scene "${name}"`, forModel: `Loaded the saved 3D scene "${name}".` };
      }

      case 'close_3d_scene': {
        if (!ctx.scene) return { ok: false, summary: '3D viewer unavailable', forModel: 'The 3D viewer is unavailable.' };
        ctx.scene.close();
        return { ok: true, summary: 'Closed 3D scene', forModel: 'Closed the 3D scene viewer.' };
      }

      default:
        return { ok: false, summary: `Unknown tool ${name}`, forModel: `Unknown tool "${name}".` };
    }
  } catch (err) {
    const message = (err as Error).message || 'Tool failed';
    return { ok: false, summary: message.slice(0, 80), forModel: `Tool error: ${message}` };
  }
}
