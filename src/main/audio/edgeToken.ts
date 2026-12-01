/**
 * Sec-MS-GEC v2 token for Microsoft Edge's read-aloud service.
 *
 * Microsoft made the v2 token mandatory in October 2026; the old plain
 * SHA-256 token is rejected with HTTP 403. The algorithm is a port of the
 * reference implementation in rany2/edge-tts (drm.py), which combines a
 * salted SHA-256 digest with a CS64 digest and formats the result as
 * "<16 hex>-<64 hex>".
 */

import { randomUUID } from 'node:crypto';

export const EDGE_TRUSTED_CLIENT_TOKEN = '6A5AA1D4EAFF4E9FB37E23D68491D6F4';
export const EDGE_CHROMIUM_VERSION = '143.0.3650.75';

const WIN_EPOCH = 11644473600;

const SHA256_INITIAL = [
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
];
const SHA256_STATE = [
  0xfd9fbea2, 0x91243ce7, 0xbe499094, 0xcd2e1e0a, 0x6c006f49, 0x04bd35ab, 0xfeb0a7e4, 0x03effbd2,
];
const SHA256_SCHEDULE = [
  0xeb24bf9e, 0x1558691f, 0xa0c09ee2, 0x0cfa32ba, 0xa622ee8c, 0xd1dd9491, 0xc0dd25a0, 0xf9e70ab6,
  0xf0c31573, 0x7058ce4e, 0x7188e606, 0x00e5ab33, 0xd258b060, 0x72766564,
];
const ROUND_CONSTANTS = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];
const SHA256_ADJUSTMENT = 0xc9dc06a7;
const BLOCK_CONSTANTS = [
  ...ROUND_CONSTANTS.slice(0, 14),
  SHA256_ADJUSTMENT,
  ...ROUND_CONSTANTS.slice(15),
];
const SIGMA0_ADJUSTMENT = 0x059c0b80;
const SIGMA1_ADJUSTMENT = 0x000b92c0;

const CS64_COEFFICIENTS: Array<[number, number]> = [
  [0xe82e91b1, 0xb32700d0],
  [0x44de24c6, 0x88dff51d],
  [0x3beb65bc, 0x29514038],
  [0xc89c5933, 0xb328cbdf],
  [0x8d1ec211, 0xd405b4d5],
  [0x314ef5d5, 0x26e55f3c],
  [0xe92491b1, 0x607801c6],
  [0xf0a5b9d5, 0x82b2c1fb],
  [0x06064cf3, 0xfa51a3da],
  [0xda79fa60, 0x207cc464],
  [0xbed20560, 0x3c3c74f3],
  [0x89f9c9f8, 0xd2d14b61],
  [0x35fa38c6, 0xbb04a2c1],
  [0xcb49e3c6, 0xc5626167],
];
const CS64_FACTOR = 0x82893933;
const CS64_ADJUSTMENT0 = 0xf2f90b1a;
const CS64_ADJUSTMENT1 = 0x0b1a0000;

const u32 = (n: number): number => n >>> 0;
const imul = (a: number, b: number): number => Math.imul(a, b) >>> 0;
const rotl16 = (v: number): number => u32((v << 16) | (v >>> 16));
const rotr = (v: number, n: number): number => u32((v >>> n) | (v << (32 - n)));
const sigma0 = (v: number): number => u32((v >>> 7) ^ (v << 25) ^ (v >>> 18) ^ (v << 14) ^ (v >>> 3));
const sigma1 = (v: number): number => u32((v >>> 17) ^ (v << 15) ^ (v >>> 19) ^ (v << 13) ^ (v >>> 10));
const bigSigma0 = (v: number): number => u32(rotr(v, 2) ^ rotr(v, 13) ^ rotr(v, 22));
const bigSigma1 = (v: number): number => u32(rotr(v, 6) ^ rotr(v, 11) ^ rotr(v, 25));

function wordsLe4Even(data: Buffer): number[] {
  const padded = Buffer.concat([data, Buffer.alloc((4 - (data.length % 4)) % 4)]);
  const words: number[] = [];
  for (let i = 0; i < padded.length; i += 4) words.push(padded.readUInt32LE(i));
  if (words.length % 2) words.push(0);
  return words;
}

function sha256Rounds(state: number[], words: number[], firstRound = 0): number[] {
  let [a, b, c, d, e, f, g, h] = state;
  const constants = firstRound === 14 ? BLOCK_CONSTANTS : ROUND_CONSTANTS;
  for (let i = firstRound; i < 64; i++) {
    const t1 = u32(h + bigSigma1(e) + (g ^ (e & (f ^ g))) + constants[i] + words[i]);
    const t2 = u32(bigSigma0(a) + ((a & b) | (c & (a | b))));
    h = g;
    g = f;
    f = e;
    e = u32(d + t1);
    d = c;
    c = b;
    b = a;
    a = u32(t1 + t2);
  }
  return [a, b, c, d, e, f, g, h];
}

function expandSchedule(words: number[], firstWord = 16): void {
  for (let i = firstWord; i < 64; i++) {
    const x = words[i - 2];
    const y = words[i - 15];
    words.push(u32(sigma1(x) + words[i - 7] + sigma0(y) + words[i - 16]));
  }
}

function sha256Init(data: Buffer): number[] {
  const words = [
    ...new Array<number>(14).fill(0),
    data.readUIntBE(0, 3),
    data.readUInt32BE(3),
  ];
  for (let i = 16; i <= 29; i++) {
    let value = SHA256_SCHEDULE[i - 16];
    if (i - 2 >= 14) {
      value += i === 16 ? sigma1(words[i - 2]) ^ SIGMA1_ADJUSTMENT : sigma1(words[i - 2]);
    }
    if (i - 7 >= 14) value += words[i - 7];
    if (i - 15 >= 14) {
      value += i === 29 ? sigma0(words[i - 15]) ^ SIGMA0_ADJUSTMENT : sigma0(words[i - 15]);
    }
    words.push(u32(value));
  }
  words.push(
    u32(
      sigma1(words[28]) + words[23] + sigma0(words[15]) + words[14] + SHA256_ADJUSTMENT - ROUND_CONSTANTS[14],
    ),
  );
  expandSchedule(words, 31);
  const working = sha256Rounds(SHA256_STATE, words, 14);
  return SHA256_INITIAL.map((value, index) => u32(value + working[index]));
}

function sha256Digest(data: Buffer): Buffer {
  const length = 57 + data.length;
  const padLength = ((55 - length) % 64 + 64) % 64;
  const tail = Buffer.alloc(8);
  tail.writeBigUInt64BE(BigInt(length * 8));
  const padded = Buffer.concat([
    data.subarray(7),
    Buffer.from([0x80]),
    Buffer.alloc(padLength),
    tail,
  ]);

  let state = sha256Init(data.subarray(0, 7));
  for (let offset = 0; offset < padded.length; offset += 64) {
    const words: number[] = [];
    for (let i = 0; i < 16; i++) words.push(padded.readUInt32BE(offset + i * 4));
    expandSchedule(words);
    const working = sha256Rounds(state, words);
    state = state.map((value, index) => u32(value + working[index]));
  }
  const out = Buffer.alloc(32);
  state.forEach((value, index) => out.writeUInt32BE(value, index * 4));
  return out;
}

function cs64Digest(data: Buffer, digest: Buffer): Buffer {
  const keyA = digest.readUInt32LE(0) | 1;
  const keyB = digest.readUInt32LE(4) | 1;
  const factors = [imul(keyA, CS64_FACTOR), imul(keyB, CS64_FACTOR)];

  const terms = CS64_COEFFICIENTS.map(([coefficient], index) => imul(coefficient, factors[index % 2]));
  const offsets = CS64_COEFFICIENTS.map(([, offset]) => offset);

  const words = wordsLe4Even(Buffer.concat([Buffer.from([0]), data]));
  words.forEach((word, index) => {
    let term = imul(word, index % 2 === 0 ? keyA : keyB);
    let offset = imul(rotl16(word), index % 2 === 0 ? 0xef0569fb : 0xc31713db);
    if (index === 0) {
      term = u32(term + imul(CS64_ADJUSTMENT0, factors[0]));
      offset = u32(offset + CS64_ADJUSTMENT1);
    }
    terms.push(term);
    offsets.push(offset);
  });

  let swapAcc = 0;
  let swapLast = 0;
  let state = 0;
  let acc = 0;

  for (let i = 0; i < terms.length; i += 2) {
    const x = terms[i];
    const y = terms[i + 1];

    let t = rotl16(u32(offsets[i] + x));
    let q = imul(t, 0x76f50f34);
    swapAcc = u32(swapAcc + u32(imul(rotl16(q), 0xc3efea97) + q));

    t = rotl16(u32(offsets[i + 1] + y));
    q = imul(t, 0x1881ce3c);
    swapLast = u32(imul(rotl16(q), 0x35bd1ec9) + q);
    swapAcc = u32(swapAcc + swapLast);

    state = u32(imul(state, keyA) + x);
    state = imul(rotl16(state), 0xcf98b111);
    state = imul(rotl16(state), 0x87085b9f);
    state = imul(rotl16(state), 0x12ceb96d);
    state = imul(rotl16(state), 0x257e1d83);
    acc = u32(acc + state);

    t = u32(imul(state, keyB) + y);
    t = imul(rotl16(t), 0xa27416f5);
    t = imul(rotl16(t), 0xd38396ff);
    state = imul(rotl16(imul(rotl16(t), 0x7c932b89)), 0xbfa49f69);
    acc = u32(acc + state);
  }

  const out = Buffer.alloc(8);
  out.writeUInt32LE(u32(swapLast ^ state), 0);
  out.writeUInt32LE(u32(swapAcc ^ acc), 4);
  return out;
}

/** Generate a v2 token. `unixSeconds` exists for deterministic checks. */
export function generateSecMsGecV2(unixSeconds?: number): string {
  let ticks = unixSeconds ?? Date.now() / 1000;
  ticks += WIN_EPOCH;
  ticks -= ticks % 300;
  ticks *= 1e9 / 100;
  const data = Buffer.from(`${ticks.toFixed(0)}${EDGE_TRUSTED_CLIENT_TOKEN}`, 'ascii');
  const digest = sha256Digest(data);
  const cs64 = cs64Digest(data, digest).toString('hex').toUpperCase();
  return `${cs64}-${digest.toString('hex').toUpperCase()}`;
}

/** Full read-aloud WebSocket URL with a fresh v2 token. */
export function edgeSynthUrl(): string {
  const url =
    'wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1';
  const query = new URLSearchParams({
    TrustedClientToken: EDGE_TRUSTED_CLIENT_TOKEN,
    'Sec-MS-GEC': generateSecMsGecV2(),
    'Sec-MS-GEC-Version': `2-${EDGE_CHROMIUM_VERSION}`,
    ConnectionId: randomUUID().replace(/-/g, ''),
  });
  return `${url}?${query.toString()}`;
}
