import type { EmbedResult } from '../../shared/types';
import { resample } from './wav';

const SR = 16000;
const FRAME = 400; // 25 ms
const HOP = 160; // 10 ms
const NFFT = 512;
const NMEL = 26;
const NCEP = 20;

/* ------------------------------------------------------------------ */
/* FFT                                                                 */
/* ------------------------------------------------------------------ */

function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    const half = len >> 1;
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let j = 0; j < half; j++) {
        const ur = re[i + j];
        const ui = im[i + j];
        const xr = re[i + j + half];
        const xi = im[i + j + half];
        const vr = xr * cr - xi * ci;
        const vi = xr * ci + xi * cr;
        re[i + j] = ur + vr;
        im[i + j] = ui + vi;
        re[i + j + half] = ur - vr;
        im[i + j + half] = ui - vi;
        const ncr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = ncr;
      }
    }
  }
}

/* ------------------------------------------------------------------ */
/* Mel filterbank + DCT                                                */
/* ------------------------------------------------------------------ */

const hzToMel = (f: number) => 2595 * Math.log10(1 + f / 700);
const melToHz = (m: number) => 700 * (Math.pow(10, m / 2595) - 1);

const MEL_FILTERS: Float64Array[] = (() => {
  const lowMel = hzToMel(80);
  const highMel = hzToMel(7600);
  const points: number[] = [];
  for (let i = 0; i < NMEL + 2; i++) points.push(melToHz(lowMel + ((highMel - lowMel) * i) / (NMEL + 1)));
  const bin = (hz: number) => Math.floor(((NFFT + 1) * hz) / SR);
  const filters: Float64Array[] = [];
  for (let m = 1; m <= NMEL; m++) {
    const f = new Float64Array(NFFT / 2 + 1);
    const left = bin(points[m - 1]);
    const center = bin(points[m]);
    const right = bin(points[m + 1]);
    for (let k = left; k < center; k++) {
      if (center > left) f[k] = (k - left) / (center - left);
    }
    for (let k = center; k < right; k++) {
      if (right > center) f[k] = (right - k) / (right - center);
    }
    filters.push(f);
  }
  return filters;
})();

const DCT_MATRIX: Float64Array[] = (() => {
  const m: Float64Array[] = [];
  for (let c = 1; c <= NCEP; c++) {
    const row = new Float64Array(NMEL);
    for (let k = 0; k < NMEL; k++) row[k] = Math.cos((Math.PI * c * (k + 0.5)) / NMEL);
    m.push(row);
  }
  return m;
})();

const HAMMING = new Float64Array(FRAME);
for (let i = 0; i < FRAME; i++) HAMMING[i] = 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (FRAME - 1));

/* ------------------------------------------------------------------ */
/* Features                                                            */
/* ------------------------------------------------------------------ */

interface Features {
  ceps: Float64Array[]; // per frame, NCEP
  voiced: boolean[];
  energies: number[];
  peak: number;
}

function frameEnergy(frame: Float32Array, offset: number): number {
  let sum = 0;
  for (let i = 0; i < FRAME; i++) {
    const s = frame[offset + i];
    sum += s * s;
  }
  return 10 * Math.log10(sum / FRAME + 1e-12);
}

function extract(samples: Float32Array): Features {
  // pre-emphasis
  const sig = new Float32Array(samples.length);
  for (let i = 0; i < samples.length; i++) sig[i] = i === 0 ? samples[0] : samples[i] - 0.97 * samples[i - 1];

  const frameCount = Math.max(0, Math.floor((sig.length - FRAME) / HOP) + 1);
  const ceps: Float64Array[] = [];
  const energies: number[] = [];
  const spec = new Float64Array(NFFT / 2 + 1);
  const re = new Float64Array(NFFT);
  const im = new Float64Array(NFFT);
  const mel = new Float64Array(NMEL);

  for (let f = 0; f < frameCount; f++) {
    const off = f * HOP;
    energies.push(frameEnergy(sig, off));
    re.fill(0);
    im.fill(0);
    for (let i = 0; i < FRAME; i++) re[i] = sig[off + i] * HAMMING[i];
    fft(re, im);
    for (let k = 0; k <= NFFT / 2; k++) spec[k] = (re[k] * re[k] + im[k] * im[k]) / NFFT;
    for (let m = 0; m < NMEL; m++) {
      let sum = 0;
      const filt = MEL_FILTERS[m];
      for (let k = 0; k <= NFFT / 2; k++) sum += spec[k] * filt[k];
      mel[m] = Math.log(sum + 1e-10);
    }
    const c = new Float64Array(NCEP);
    for (let i = 0; i < NCEP; i++) {
      let acc = 0;
      const row = DCT_MATRIX[i];
      for (let k = 0; k < NMEL; k++) acc += mel[k] * row[k];
      c[i] = acc;
    }
    ceps.push(c);
  }

  // VAD from frame energies
  const sorted = [...energies].sort((a, b) => a - b);
  const at = (p: number) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(p * sorted.length)))] ?? -100;
  const noiseFloor = at(0.2);
  const maxDb = at(0.99);
  const threshold = Math.max(noiseFloor + 9, maxDb - 32, -52);
  const voiced = energies.map((e) => e > threshold);

  let peak = 0;
  for (let i = 0; i < samples.length; i++) {
    const v = Math.abs(samples[i]);
    if (v > peak) peak = v;
  }

  return { ceps, voiced, energies, peak };
}

function embedCore(samples: Float32Array): EmbedResult {
  if (samples.length < SR * 0.6) return { ok: false, reason: 'Recording too short' };
  const feats = extract(samples);
  const { ceps, voiced, peak } = feats;
  if (peak < 0.012) return { ok: false, reason: 'No sound detected' };
  const voicedIdx = voiced.map((v, i) => (v ? i : -1)).filter((i) => i >= 0);
  const voicedSec = (voicedIdx.length * HOP) / SR;
  if (voicedSec < 0.55) return { ok: false, reason: 'Not enough speech detected' };

  // Per-coefficient stats over voiced frames. Uses the raw cepstra (not CMVN):
  // for a personal desktop assistant the same microphone is used for
  // enrolment and verification, so channel normalisation would only throw
  // away the speaker information we need.
  const mean = new Float64Array(NCEP);
  const std = new Float64Array(NCEP);
  for (const i of voicedIdx) for (let c = 0; c < NCEP; c++) mean[c] += ceps[i][c] / voicedIdx.length;
  for (const i of voicedIdx) {
    for (let c = 0; c < NCEP; c++) {
      const d = ceps[i][c] - mean[c];
      std[c] += (d * d) / voicedIdx.length;
    }
  }
  for (let c = 0; c < NCEP; c++) std[c] = Math.sqrt(std[c]);

  const deltaMean = new Float64Array(NCEP);
  const delta = (t: number, c: number): number => {
    const g = (k: number) => ceps[Math.max(0, Math.min(ceps.length - 1, k))][c];
    return (g(t + 2) - g(t - 2) + 2 * (g(t + 1) - g(t - 1))) / 10;
  };
  for (const i of voicedIdx) for (let c = 0; c < NCEP; c++) deltaMean[c] += delta(i, c) / voicedIdx.length;

  const vec = new Float64Array(NCEP * 3);
  for (let c = 0; c < NCEP; c++) {
    vec[c] = mean[c];
    vec[NCEP + c] = std[c];
    vec[2 * NCEP + c] = deltaMean[c];
  }
  // Remove the mean of the whole vector: MFCC stats share a large common
  // component between all speakers, which inflates raw cosine similarity.
  let overall = 0;
  for (let i = 0; i < vec.length; i++) overall += vec[i] / vec.length;
  let norm2 = 0;
  for (let i = 0; i < vec.length; i++) {
    vec[i] -= overall;
    norm2 += vec[i] * vec[i];
  }
  norm2 = Math.sqrt(norm2) + 1e-9;
  const vector = Array.from(vec, (v) => v / norm2);
  return { ok: true, vector, voicedSec, peak };
}

export function embed(samples: Float32Array, sampleRate = 16000): EmbedResult {
  const audio = sampleRate === 16000 ? samples : resample(samples, sampleRate, 16000);
  if (!audio.length) return { ok: false, reason: 'Empty recording' };
  return embedCore(audio);
}

export function cosine(a: number[], b: number[]): number {
  const n = Math.min(a.length, b.length);
  if (!n) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < n; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return dot / (Math.sqrt(na) * Math.sqrt(nb) + 1e-9);
}

export interface Enrollment {
  ok: boolean;
  vector?: number[];
  quality?: number;
  message: string;
}

export function enroll(samples: Float32Array[], sampleRate = 16000): Enrollment {
  if (samples.length < 2) return { ok: false, message: 'Need at least two voice samples' };
  const vecs: number[][] = [];
  for (const s of samples) {
    const e = embed(s, sampleRate);
    if (!e.ok) return { ok: false, message: `Sample rejected: ${e.reason}. Record again in a quiet room.` };
    vecs.push(e.vector);
  }
  const sims: number[] = [];
  for (let i = 0; i < vecs.length; i++) {
    for (let j = i + 1; j < vecs.length; j++) sims.push(cosine(vecs[i], vecs[j]));
  }
  const quality = sims.reduce((a, b) => a + b, 0) / Math.max(1, sims.length);
  if (sims.length && Math.min(...sims) < 0.45) {
    return {
      ok: false,
      message: 'The samples sound too different. Re-record all takes in the same room with the same microphone.',
    };
  }
  const avg = new Array<number>(vecs[0].length).fill(0);
  for (const v of vecs) for (let i = 0; i < v.length; i++) avg[i] += v[i] / vecs.length;
  const len = Math.sqrt(avg.reduce((a, b) => a + b * b, 0)) + 1e-9;
  const vector = avg.map((v) => v / len);
  const pct = Math.round(quality * 100);
  return { ok: true, vector, quality, message: `Voice profile created (consistency ${pct}%)` };
}
