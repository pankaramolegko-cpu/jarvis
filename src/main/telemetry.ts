import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { powerMonitor } from 'electron';
import type { SystemStats, WeatherInfo } from '../shared/types';
import { log } from './logger';

/* ------------------------------------------------------------------ */
/* live system telemetry                                               */
/* ------------------------------------------------------------------ */

interface CpuSnapshot {
  idle: number;
  total: number;
}

let previousCpu: CpuSnapshot | null = null;
let lastCpu = 0;

function cpuSnapshot(): CpuSnapshot {
  let idle = 0;
  let total = 0;
  for (const cpu of os.cpus()) {
    for (const value of Object.values(cpu.times)) total += value;
    idle += cpu.times.idle;
  }
  return { idle, total };
}

function cpuPercent(): number {
  const current = cpuSnapshot();
  const prev = previousCpu;
  previousCpu = current;
  if (!prev) return lastCpu;
  const idleDelta = current.idle - prev.idle;
  const totalDelta = current.total - prev.total;
  if (totalDelta <= 0) return lastCpu;
  lastCpu = Math.max(0, Math.min(100, Math.round((1 - idleDelta / totalDelta) * 100)));
  return lastCpu;
}

function diskUsage(): { usedGb: number; totalGb: number; percent: number } {
  try {
    const root = path.parse(process.cwd()).root || 'C:\\';
    const stat = fs.statfsSync(root);
    const total = Number(stat.blocks) * Number(stat.bsize);
    const free = Number(stat.bfree) * Number(stat.bsize);
    const used = Math.max(0, total - free);
    return {
      usedGb: used / 1024 ** 3,
      totalGb: total / 1024 ** 3,
      percent: total > 0 ? Math.round((used / total) * 100) : 0,
    };
  } catch {
    return { usedGb: 0, totalGb: 0, percent: 0 };
  }
}

export function systemStats(): SystemStats {
  const total = os.totalmem();
  const free = os.freemem();
  const used = Math.max(0, total - free);
  const disk = diskUsage();
  let onBattery = false;
  let idleSec = 0;
  try {
    onBattery = powerMonitor.isOnBatteryPower();
    idleSec = powerMonitor.getSystemIdleTime();
  } catch {
    /* powerMonitor is unavailable before app ready */
  }
  return {
    cpuPercent: cpuPercent(),
    cpuModel: os.cpus()[0]?.model?.trim() || 'CPU',
    cpuCores: os.cpus().length,
    memoryUsedGb: used / 1024 ** 3,
    memoryTotalGb: total / 1024 ** 3,
    memoryPercent: total > 0 ? Math.round((used / total) * 100) : 0,
    diskUsedGb: disk.usedGb,
    diskTotalGb: disk.totalGb,
    diskPercent: disk.percent,
    uptimeSec: Math.round(process.uptime()),
    systemUptimeSec: Math.round(os.uptime()),
    host: os.hostname(),
    platform: `${os.type()} ${os.release()}`,
    arch: os.arch(),
    onBattery,
    idleSec,
    timestamp: Date.now(),
  };
}

/* ------------------------------------------------------------------ */
/* weather (Open-Meteo, no API key)                                    */
/* ------------------------------------------------------------------ */

interface Location {
  latitude: number;
  longitude: number;
  city: string;
  region: string;
  at: number;
}

let locationCache: Location | null = null;
let weatherCache: { at: number; data: WeatherInfo } | null = null;

const WEATHER_CODES: Record<number, { label: string; icon: string }> = {
  0: { label: 'Clear sky', icon: 'clear' },
  1: { label: 'Mostly clear', icon: 'clear' },
  2: { label: 'Partly cloudy', icon: 'partly' },
  3: { label: 'Overcast', icon: 'cloud' },
  45: { label: 'Fog', icon: 'fog' },
  48: { label: 'Freezing fog', icon: 'fog' },
  51: { label: 'Light drizzle', icon: 'rain' },
  53: { label: 'Drizzle', icon: 'rain' },
  55: { label: 'Heavy drizzle', icon: 'rain' },
  56: { label: 'Freezing drizzle', icon: 'rain' },
  57: { label: 'Freezing drizzle', icon: 'rain' },
  61: { label: 'Light rain', icon: 'rain' },
  63: { label: 'Rain', icon: 'rain' },
  65: { label: 'Heavy rain', icon: 'rain' },
  66: { label: 'Freezing rain', icon: 'rain' },
  67: { label: 'Freezing rain', icon: 'rain' },
  71: { label: 'Light snow', icon: 'snow' },
  73: { label: 'Snow', icon: 'snow' },
  75: { label: 'Heavy snow', icon: 'snow' },
  77: { label: 'Snow grains', icon: 'snow' },
  80: { label: 'Rain showers', icon: 'rain' },
  81: { label: 'Rain showers', icon: 'rain' },
  82: { label: 'Violent showers', icon: 'storm' },
  85: { label: 'Snow showers', icon: 'snow' },
  86: { label: 'Heavy snow showers', icon: 'snow' },
  95: { label: 'Thunderstorm', icon: 'storm' },
  96: { label: 'Thunderstorm', icon: 'storm' },
  99: { label: 'Thunderstorm', icon: 'storm' },
};

function weatherLabel(code: number): { label: string; icon: string } {
  return WEATHER_CODES[code] ?? { label: 'Unknown conditions', icon: 'cloud' };
}

async function fetchJson<T>(url: string, timeoutMs = 8000): Promise<T> {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(timeoutMs),
    headers: { 'User-Agent': 'Jarvis-Desktop/1.0', Accept: 'application/json' },
  });
  if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
  return (await response.json()) as T;
}

async function detectLocation(): Promise<Location> {
  if (locationCache && Date.now() - locationCache.at < 12 * 60 * 60 * 1000) return locationCache;

  type IpWho = {
    success?: boolean;
    latitude?: number;
    longitude?: number;
    city?: string;
    region?: string;
  };
  type IpApi = {
    latitude?: number;
    longitude?: number;
    city?: string;
    region?: string;
    country_name?: string;
  };

  let found: Location | null = null;
  try {
    const data = await fetchJson<IpWho>('https://ipwho.is/');
    if (data.success !== false && Number.isFinite(data.latitude) && Number.isFinite(data.longitude)) {
      found = {
        latitude: Number(data.latitude),
        longitude: Number(data.longitude),
        city: data.city || 'Unknown location',
        region: data.region || '',
        at: Date.now(),
      };
    }
  } catch (err) {
    log('weather location (ipwho) failed', (err as Error).message);
  }
  if (!found) {
    try {
      const data = await fetchJson<IpApi>('https://ipapi.co/json/');
      if (Number.isFinite(data.latitude) && Number.isFinite(data.longitude)) {
        found = {
          latitude: Number(data.latitude),
          longitude: Number(data.longitude),
          city: data.city || data.region || data.country_name || 'Unknown location',
          region: data.region || '',
          at: Date.now(),
        };
      }
    } catch (err) {
      log('weather location (ipapi) failed', (err as Error).message);
    }
  }
  if (!found) throw new Error('Could not determine your location');
  locationCache = found;
  return found;
}

export async function weatherInfo(force = false): Promise<WeatherInfo> {
  if (!force && weatherCache && Date.now() - weatherCache.at < 10 * 60 * 1000) return weatherCache.data;
  try {
    const loc = await detectLocation();
    type OpenMeteo = {
      current?: {
        temperature_2m?: number;
        apparent_temperature?: number;
        relative_humidity_2m?: number;
        weather_code?: number;
        wind_speed_10m?: number;
      };
      current_units?: { wind_speed_10m?: string };
    };
    const params = new URLSearchParams({
      latitude: String(loc.latitude),
      longitude: String(loc.longitude),
      current: 'temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m',
      timezone: 'auto',
    });
    const data = await fetchJson<OpenMeteo>(`https://api.open-meteo.com/v1/forecast?${params.toString()}`);
    const current = data.current ?? {};
    const code = Number(current.weather_code) || 0;
    const meta = weatherLabel(code);
    const dataOut: WeatherInfo = {
      ok: true,
      tempC: Math.round(Number(current.temperature_2m) || 0),
      feelsC: Math.round(Number(current.apparent_temperature) || Number(current.temperature_2m) || 0),
      code,
      description: meta.label,
      icon: meta.icon,
      windKph: Math.round(Number(current.wind_speed_10m) || 0),
      humidity: Math.round(Number(current.relative_humidity_2m) || 0),
      location: loc.region && loc.region !== loc.city ? `${loc.city}, ${loc.region}` : loc.city,
      updatedAt: Date.now(),
    };
    weatherCache = { at: Date.now(), data: dataOut };
    return dataOut;
  } catch (err) {
    const failed: WeatherInfo = {
      ok: false,
      error: (err as Error).message || 'Weather unavailable',
      tempC: 0,
      feelsC: 0,
      code: 0,
      description: 'Weather unavailable',
      icon: 'offline',
      windKph: 0,
      humidity: 0,
      location: 'Unknown',
      updatedAt: Date.now(),
    };
    weatherCache = { at: Date.now(), data: failed };
    return failed;
  }
}
