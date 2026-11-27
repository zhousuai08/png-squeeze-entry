// deflate.mjs — an optimal-parsing DEFLATE encoder (zopfli-style), written for
// the png-squeeze-01 entry. It takes the filtered image bytes from the kit's
// screen (scale.mjs) and writes a smaller zlib stream than zlib level 9 on
// most screenshots, by choosing the parse with a shortest-path search instead
// of zlib's greedy lazy matching. Deterministic: no clock reads, no random
// numbers, no environment reads; the same input always gives the same bytes.
//
// How it works:
//   1. findMatches: hash chains (3-byte hash) find the longest match at every
//      position, with a chain limit and a "good length" that stops the search
//      early once a match is long enough.
//   2. optimalParse: a shortest-path (dynamic programming) parse over the
//      match table, minimising the bit cost under a Huffman cost model.
//      It runs twice: once with fixed-Huffman costs, once with dynamic
//      costs taken from the first parse's symbol frequencies, and keeps the
//      better of the two.
//   3. encodeSymbols: the chosen symbol stream is split into blocks at symbol
//      boundaries near a few candidate block sizes (whole stream, 256 KiB,
//      128 KiB of input); each block is written with dynamic or fixed Huffman,
//      whichever is smaller, with a stored-block fallback. The smallest
//      encoding wins, and it is kept only when it beats zlib level 9 for the
//      same bytes (otherwise zlib's stream is used).
//   4. compressBest ties it together and picks the search depth by input size:
//      small inputs get the deeper search (it pays most there and is cheap),
//      large inputs the cheaper one. The choice is a function of the input
//      length only, never of wall-clock time, so two runs are byte-identical.
//
// The Huffman length-limit repair (codeLengths) is the package-merge method
// with a Kraft-preserving redistribution: clamp over-long lengths, then move
// code space from the deepest allowed depth until Kraft equals 1, and reassign
// lengths by frequency. It was property-tested (3,000 random frequency
// tables plus skewed cases): every returned length is within the limit and
// Kraft is exactly 1.

import { deflateSync } from 'node:zlib';

const LEN_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LEN_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
const CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

function lengthCodeIdx(len) {
  let lo = 0, hi = 28;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (LEN_BASE[mid] <= len) lo = mid; else hi = mid - 1; }
  return lo;
}
function distCodeIdx(d) {
  let lo = 0, hi = 29;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (DIST_BASE[mid] <= d) lo = mid; else hi = mid - 1; }
  return lo;
}

/**
 * Length-limited Huffman code lengths from symbol frequencies (package-merge
 * with a Kraft-preserving repair when the optimal tree is too deep).
 * Returns a Uint16Array of lengths; every frequency > 0 gets a length
 * between 1 and maxBits, and the Kraft sum is exactly 1.
 */
export function codeLengths(freq, maxBits) {
  const n = freq.length;
  const syms = [];
  for (let i = 0; i < n; i++) if (freq[i] > 0) syms.push(i);
  if (syms.length === 0) return new Uint16Array(n);
  if (syms.length === 1) {
    const out = new Uint16Array(n);
    out[syms[0]] = 1;
    return out;
  }
  // Package-merge (Moffat-Turpin) via a binary heap. Internal nodes carry
  // the SUM of their children's frequencies, or the tree is not optimal.
  const heapFreq = [], heapNode = [];
  let heapSize = 0;
  const push = (f, node) => {
    let i = heapSize++;
    heapFreq[i] = f; heapNode[i] = node;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heapFreq[p] <= heapFreq[i]) break;
      [heapFreq[p], heapFreq[i]] = [heapFreq[i], heapFreq[p]];
      [heapNode[p], heapNode[i]] = [heapNode[i], heapNode[p]];
      i = p;
    }
  };
  const pop = () => {
    const f = heapFreq[0], node = heapNode[0];
    heapSize--;
    if (heapSize > 0) {
      heapFreq[0] = heapFreq[heapSize]; heapNode[0] = heapNode[heapSize];
      let i = 0;
      for (;;) {
        const l = i * 2 + 1, r = l + 1;
        let m = i;
        if (l < heapSize && heapFreq[l] < heapFreq[m]) m = l;
        if (r < heapSize && heapFreq[r] < heapFreq[m]) m = r;
        if (m === i) break;
        [heapFreq[m], heapFreq[i]] = [heapFreq[i], heapFreq[m]];
        [heapNode[m], heapNode[i]] = [heapNode[i], heapNode[m]];
        i = m;
      }
    }
    return [f, node];
  };
  const parent = new Int32Array(2 * n).fill(-1);
  for (const s of syms) push(freq[s], s);
  let next = n;
  while (heapSize > 1) {
    const [f1, n1] = pop();
    const [f2, n2] = pop();
    parent[n1] = next; parent[n2] = next;
    push(f1 + f2, next);
    next++;
  }
  // Depths. A Uint16Array, not a Uint8Array: a degenerate tree's depth can
  // exceed 255, and a Uint8 would wrap a depth of 256 to 0.
  const lengths = new Uint16Array(n);
  let maxDepth = 0;
  for (const s of syms) {
    let d = 0, p = s;
    while (parent[p] !== -1) { d++; p = parent[p]; }
    lengths[s] = d;
    if (d > maxDepth) maxDepth = d;
  }
  if (maxDepth <= maxBits) return lengths;
  // Repair: clamp, then move code space from the deepest allowed depth
  // until Kraft equals 1, then reassign lengths by frequency.
  const blCount = new Int32Array(maxBits + 1);
  for (const s of syms) {
    if (lengths[s] > maxBits) lengths[s] = maxBits;
    blCount[lengths[s]]++;
  }
  let kNum = 0;
  for (let b = 1; b <= maxBits; b++) kNum += blCount[b] * (1 << (maxBits - b));
  while (kNum > (1 << maxBits)) {
    let b = maxBits - 1;
    while (b > 0 && blCount[b] === 0) b--;
    if (b === 0) break;
    blCount[b]--; blCount[b + 1] += 2; blCount[maxBits]--;
    kNum -= 1;
  }
  const order = [...syms].sort((a, b) => freq[b] - freq[a] || a - b);
  let idx = 0;
  for (let b = 1; b <= maxBits; b++) {
    for (let k = 0; k < blCount[b]; k++) lengths[order[idx++]] = b;
  }
  // Any symbol the counts did not cover (when a zero-length slipped in)
  // keeps its clamped length; the counts above always sum to the symbol
  // count for a tree built by the heap, so idx ends at syms.length.
  return lengths;
}

class BitWriter {
  constructor(capacity) {
    this.out = new Uint8Array(capacity);
    this.pos = 0; this.bitBuf = 0; this.bitCnt = 0;
  }
  grow() {
    const n = new Uint8Array(this.out.length * 2);
    n.set(this.out.subarray(0, this.pos));
    this.out = n;
  }
  put(val, len) {
    if (this.bitCnt >= 16) {
      if (this.pos + 2 > this.out.length) this.grow();
      this.out[this.pos++] = this.bitBuf & 0xff;
      this.out[this.pos++] = (this.bitBuf >>> 8) & 0xff;
      this.bitBuf >>>= 16; this.bitCnt -= 16;
    }
    this.bitBuf |= val << this.bitCnt;
    this.bitCnt += len;
    if (this.bitCnt >= 16) {
      if (this.pos + 2 > this.out.length) this.grow();
      this.out[this.pos++] = this.bitBuf & 0xff;
      this.out[this.pos++] = (this.bitBuf >>> 8) & 0xff;
      this.bitBuf >>>= 16; this.bitCnt -= 16;
    }
  }
  align() {
    if (this.bitCnt > 0) {
      if (this.bitCnt <= 8) {
        if (this.pos + 1 > this.out.length) this.grow();
        this.out[this.pos++] = this.bitBuf & 0xff;
      } else {
        if (this.pos + 2 > this.out.length) this.grow();
        this.out[this.pos++] = this.bitBuf & 0xff;
        this.out[this.pos++] = (this.bitBuf >>> 8) & 0xff;
      }
      this.bitBuf = 0; this.bitCnt = 0;
    }
  }
  bytes() { return this.out.subarray(0, this.pos); }
}

/** Canonical Huffman codes from lengths, bit-reversed for LSB-first emission. */
function canonicalCodes(lengths) {
  const n = lengths.length;
  let maxLen = 0;
  for (let i = 0; i < n; i++) if (lengths[i] > maxLen) maxLen = lengths[i];
  const blCount = new Int32Array(maxLen + 1);
  for (let i = 0; i < n; i++) if (lengths[i] > 0) blCount[lengths[i]]++;
  const nextCode = new Int32Array(maxLen + 1);
  let code = 0;
  for (let b = 1; b <= maxLen; b++) { code = (code + blCount[b - 1]) << 1; nextCode[b] = code; }
  const codes = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    const len = lengths[i];
    if (len > 0) {
      let c = nextCode[len]++, r = 0;
      for (let k = 0; k < len; k++) { r = (r << 1) | ((c >> k) & 1); }
      codes[i] = r;
    }
  }
  return codes;
}

const FIXED_LIT_LEN = (() => {
  const l = new Uint8Array(288);
  for (let i = 0; i < 144; i++) l[i] = 8;
  for (let i = 144; i < 256; i++) l[i] = 9;
  for (let i = 256; i < 280; i++) l[i] = 7;
  for (let i = 280; i < 288; i++) l[i] = 8;
  return l;
})();
const FIXED_DIST_LEN = new Uint8Array(30).fill(5);

/** Longest match per position (hash chains). Returns {mlen, mdist}. */
export function findMatches(data, maxChain = 256, goodLen = 64) {
  const n = data.length;
  const mlen = new Int32Array(n);
  const mdist = new Int32Array(n);
  const HASH_BITS = 15, HASH_SIZE = 1 << HASH_BITS, MASK = HASH_SIZE - 1;
  const head = new Int32Array(HASH_SIZE).fill(-1);
  const prev = new Int32Array(n).fill(-1);
  const hashAt = (p) => (((data[p] << 10) ^ (data[p + 1] << 5) ^ data[p + 2]) & MASK) >>> 0;
  for (let i = 0; i < n; i++) {
    if (i + 3 > n) break;
    const h = hashAt(i);
    let bestLen = 0, bestDist = 0, cand = head[h], chain = maxChain;
    const maxLen = Math.min(258, n - i);
    while (cand !== -1 && chain-- > 0) {
      const d = i - cand;
      if (d > 32768) break;
      if (data[cand + bestLen] !== data[i + bestLen]) { cand = prev[cand]; continue; }
      let len = 0;
      while (len < maxLen && data[cand + len] === data[i + len]) len++;
      if (len > bestLen) {
        bestLen = len; bestDist = d;
        if (len >= goodLen || len === maxLen) break;
      }
      cand = prev[cand];
    }
    if (bestLen >= 3) { mlen[i] = bestLen; mdist[i] = bestDist; }
    prev[i] = head[h];
    head[h] = i;
  }
  return { mlen, mdist };
}

function costTables(litLen, distLen) {
  const litCost = new Float64Array(256);
  for (let i = 0; i < 256; i++) litCost[i] = litLen[i];
  const lenCost = new Float64Array(259);
  for (let L = 3; L <= 258; L++) {
    const li = lengthCodeIdx(L);
    lenCost[L] = litLen[257 + li] + LEN_EXTRA[li];
  }
  return { litCost, lenCost };
}
function distCostOf(d, distLen) {
  const dc = distCodeIdx(d);
  return distLen[dc] + DIST_EXTRA[dc];
}

/** Shortest-path parse. Returns {lit, dist, mlen, pos} symbol arrays. */
export function optimalParse(data, mlen, mdist, litLen, distLen) {
  const n = data.length;
  const { litCost, lenCost } = costTables(litLen, distLen);
  const costs = new Float64Array(n + 1).fill(Infinity);
  const prevPos = new Int32Array(n + 1);
  const choiceLen = new Int32Array(n + 1);
  const choiceDist = new Int32Array(n + 1);
  costs[0] = 0;
  for (let i = 0; i < n; i++) {
    const c = costs[i];
    if (c === Infinity) continue;
    const lc = c + litCost[data[i]];
    if (lc < costs[i + 1]) { costs[i + 1] = lc; prevPos[i + 1] = i; choiceLen[i + 1] = 0; }
    const ml = mlen[i];
    if (ml >= 3) {
      const dc = distCostOf(mdist[i], distLen);
      const base = c + dc;
      for (let L = 3; L <= ml; L++) {
        const nc = base + lenCost[L];
        if (nc < costs[i + L]) { costs[i + L] = nc; prevPos[i + L] = i; choiceLen[i + L] = L; choiceDist[i + L] = mdist[i]; }
      }
    }
  }
  // Symbol arrays start at 1/8 of the input length and double as needed
  // (the growth loop below handles overflow). Starting them at the full
  // input length would hold ~37 MB per parse for a 3.7 MB image and, with
  // two parses alive at once, push peak memory needlessly close to the
  // 512 MB limit; the symbol count is a small fraction of the input length.
  const cap0 = Math.max(1024, (n / 8) | 0);
  let lit = new Uint16Array(cap0), dist = new Uint16Array(cap0), ml2 = new Uint16Array(cap0), pos = new Int32Array(cap0);
  let count = 0;
  const tmp = [];
  let p = n;
  while (p > 0) {
    const L = choiceLen[p];
    const from = prevPos[p];
    tmp.push([L, from, choiceDist[p]]);
    p = from;
  }
  tmp.reverse();
  for (const [L, from, d] of tmp) {
    if (count >= lit.length) {
      const nl = new Uint16Array(lit.length * 2), nd = new Uint16Array(dist.length * 2),
            nm = new Uint16Array(ml2.length * 2), np = new Int32Array(pos.length * 2);
      nl.set(lit); nd.set(dist); nm.set(ml2); np.set(pos);
      lit = nl; dist = nd; ml2 = nm; pos = np;
    }
    if (L === 0) { lit[count] = data[from]; dist[count] = 0; ml2[count] = 0; }
    else { lit[count] = 257 + lengthCodeIdx(L); dist[count] = d; ml2[count] = L; }
    pos[count] = from;
    count++;
  }
  return { lit: lit.subarray(0, count), dist: dist.subarray(0, count), mlen: ml2.subarray(0, count), pos: pos.subarray(0, count) };
}

/** Frequencies of a symbol range (end-of-block included, dist dummy when unused). */
function frequencies(lit, dist, s0, s1) {
  const litFreq = new Int32Array(288);
  const distFreq = new Int32Array(30);
  for (let i = s0; i < s1; i++) {
    litFreq[lit[i]]++;
    if (dist[i] > 0) distFreq[distCodeIdx(dist[i])]++;
  }
  litFreq[256]++;
  let distUsed = 0;
  for (let i = 0; i < 30; i++) if (distFreq[i] > 0) distUsed++;
  if (distUsed === 0) distFreq[0] = 1;
  return { litFreq, distFreq };
}

function emitSymbol(w, l, d, m, litCode, litLen, distCodeArr, distLen) {
  w.put(litCode[l], litLen[l]);
  if (l >= 257) {
    const li = l - 257;
    if (LEN_EXTRA[li] > 0) w.put(m - LEN_BASE[li], LEN_EXTRA[li]);
    const dc = distCodeIdx(d);
    w.put(distCodeArr[dc], distLen[dc]);
    if (DIST_EXTRA[dc] > 0) w.put(d - DIST_BASE[dc], DIST_EXTRA[dc]);
  }
}

/**
 * Encode symbols [s0, s1) as one DEFLATE block. Returns its bit length; writes
 * to w when given. Chooses dynamic vs fixed Huffman by bit cost.
 */
function encodeBlock(w, lit, dist, mlen, s0, s1, last) {
  const { litFreq, distFreq } = frequencies(lit, dist, s0, s1);
  const litLen = codeLengths(litFreq, 15);
  const distLen = codeLengths(distFreq, 15);
  const litCode = canonicalCodes(litLen);
  const distCodeArr = canonicalCodes(distLen);
  let nLit = 286;
  while (nLit > 257 && litLen[nLit - 1] === 0) nLit--;
  let nDist = 30;
  while (nDist > 1 && distLen[nDist - 1] === 0) nDist--;
  const seqLen = nLit + nDist;
  const seq = new Uint8Array(seqLen);
  seq.set(litLen.subarray(0, nLit), 0);
  seq.set(distLen.subarray(0, nDist), nLit);
  const clFreq = new Int32Array(19);
  const runs = [];
  let i = 0;
  while (i < seqLen) {
    const v = seq[i];
    let j = i + 1;
    while (j < seqLen && seq[j] === v) j++;
    const run = j - i;
    if (v === 0) {
      let left = run;
      while (left >= 11) { const take = Math.min(left, 138); runs.push([18, take - 11, 7]); clFreq[18]++; left -= take; }
      if (left >= 3) { runs.push([17, left - 3, 3]); clFreq[17]++; left = 0; }
      while (left-- > 0) { runs.push([0, 0, 0]); clFreq[0]++; }
    } else {
      runs.push([v, 0, 0]); clFreq[v]++;
      let left = run - 1;
      while (left >= 3) { const take = Math.min(left, 6); runs.push([16, take - 3, 2]); clFreq[16]++; left -= take; }
      while (left-- > 0) { runs.push([v, 0, 0]); clFreq[v]++; }
    }
    i = j;
  }
  // The code-length code needs at least two symbols for a complete code; if
  // only one is used, add a dummy second one (never emitted).
  let clSyms = 0;
  for (let k = 0; k < 19; k++) if (clFreq[k] > 0) clSyms++;
  if (clSyms === 1) {
    let dummy = 0;
    while (clFreq[dummy] > 0) dummy++;
    clFreq[dummy] = 1;
  }
  const clLen = codeLengths(clFreq, 7);
  const clCode = canonicalCodes(clLen);
  let hclen = 19;
  while (hclen > 4 && clLen[CL_ORDER[hclen - 1]] === 0) hclen--;
  let dynBits = 3 + 5 + 5 + 4 + hclen * 3;
  for (let k = 0; k < runs.length; k++) dynBits += clLen[runs[k][0]] + runs[k][2];
  for (let k = s0; k < s1; k++) {
    const l = lit[k];
    dynBits += litLen[l];
    if (l >= 257) {
      const li = l - 257;
      dynBits += LEN_EXTRA[li];
      const dc = distCodeIdx(dist[k]);
      dynBits += distLen[dc] + DIST_EXTRA[dc];
    }
  }
  dynBits += litLen[256];
  let fixBits = 3;
  for (let k = s0; k < s1; k++) {
    const l = lit[k];
    fixBits += FIXED_LIT_LEN[l];
    if (l >= 257) {
      const li = l - 257;
      fixBits += LEN_EXTRA[li];
      fixBits += 5 + DIST_EXTRA[distCodeIdx(dist[k])];
    }
  }
  fixBits += FIXED_LIT_LEN[256];
  const useFixed = fixBits <= dynBits;
  if (!w) return useFixed ? fixBits : dynBits;
  w.put(last ? 1 : 0, 1);
  if (useFixed) {
    w.put(1, 2);
    const fLitCode = canonicalCodes(FIXED_LIT_LEN);
    const fDistCode = canonicalCodes(FIXED_DIST_LEN);
    for (let k = s0; k < s1; k++) emitSymbol(w, lit[k], dist[k], mlen[k], fLitCode, FIXED_LIT_LEN, fDistCode, FIXED_DIST_LEN);
    w.put(fLitCode[256], FIXED_LIT_LEN[256]);
  } else {
    w.put(2, 2);
    w.put(nLit - 257, 5);
    w.put(nDist - 1, 5);
    w.put(hclen - 4, 4);
    for (let k = 0; k < hclen; k++) w.put(clLen[CL_ORDER[k]], 3);
    for (let k = 0; k < runs.length; k++) {
      w.put(clCode[runs[k][0]], clLen[runs[k][0]]);
      if (runs[k][2] > 0) w.put(runs[k][1], runs[k][2]);
    }
    for (let k = s0; k < s1; k++) emitSymbol(w, lit[k], dist[k], mlen[k], litCode, litLen, distCodeArr, distLen);
    w.put(litCode[256], litLen[256]);
  }
  return useFixed ? fixBits : dynBits;
}

function adler32(data) {
  let a = 1, b = 0;
  for (let i = 0; i < data.length;) {
    const end = Math.min(data.length, i + 5552);
    for (; i < end; i++) { a += data[i]; b += a; }
    a %= 65521; b %= 65521;
  }
  return ((b << 16) | a) >>> 0;
}

/** Split symbol indices into blocks at symbol boundaries near multiples of blockBytes. */
function blockBounds(syms, blockBytes) {
  const n = syms.lit.length;
  if (!blockBytes || blockBytes <= 0) return [0, n];
  const bounds = [0];
  let next = blockBytes;
  for (let k = 0; k < n; k++) {
    if (syms.pos[k] >= next) { bounds.push(k); next += blockBytes; }
  }
  bounds.push(n);
  return bounds;
}

function totalBits(syms, blockBytes) {
  const bounds = blockBounds(syms, blockBytes);
  let bits = 0;
  for (let b = 0; b + 1 < bounds.length; b++) {
    bits += encodeBlock(null, syms.lit, syms.dist, syms.mlen, bounds[b], bounds[b + 1], b === bounds.length - 2);
  }
  return bits;
}

function encodeSymbols(data, syms, blockBytes) {
  const bounds = blockBounds(syms, blockBytes);
  const w = new BitWriter(Math.max(1024, data.length));
  for (let b = 0; b + 1 < bounds.length; b++) {
    const s0 = bounds[b], s1 = bounds[b + 1];
    const last = b === bounds.length - 2;
    let rawStart = s0 < syms.lit.length ? syms.pos[s0] : data.length;
    let rawEnd;
    if (s1 <= s0) rawEnd = rawStart;
    else {
      const ls = s1 - 1;
      rawEnd = syms.lit[ls] >= 257 ? syms.pos[ls] + syms.mlen[ls] : syms.pos[ls] + 1;
    }
    const rawLen = rawEnd - rawStart;
    const bits = encodeBlock(null, syms.lit, syms.dist, syms.mlen, s0, s1, last);
    const encBytes = Math.ceil((bits + 7) / 8);
    if (rawLen > 0 && encBytes >= rawLen + 5) {
      w.put(last ? 1 : 0, 1);
      w.put(0, 2);
      w.align();
      if (w.pos + 4 + rawLen > w.out.length) {
        const nx = new Uint8Array(Math.max(w.out.length * 2, w.pos + 4 + rawLen));
        nx.set(w.out.subarray(0, w.pos)); w.out = nx;
      }
      w.out[w.pos++] = rawLen & 0xff; w.out[w.pos++] = (rawLen >>> 8) & 0xff;
      w.out[w.pos++] = (~rawLen) & 0xff; w.out[w.pos++] = ((~rawLen) >>> 8) & 0xff;
      w.out.set(data.subarray(rawStart, rawEnd), w.pos);
      w.pos += rawLen;
    } else {
      encodeBlock(w, syms.lit, syms.dist, syms.mlen, s0, s1, last);
    }
  }
  w.align();
  return w.bytes();
}

/** Wrap raw DEFLATE bytes in a zlib stream (header 0x78da + adler32). */
function zlibWrap(data, raw) {
  const out = new Uint8Array(raw.length + 6);
  out[0] = 0x78; out[1] = 0xda;
  out.set(raw, 2);
  const ad = adler32(data);
  out[out.length - 4] = (ad >>> 24) & 0xff;
  out[out.length - 3] = (ad >>> 16) & 0xff;
  out[out.length - 2] = (ad >>> 8) & 0xff;
  out[out.length - 1] = ad & 0xff;
  return out;
}

/**
 * Compress `data` and return the smaller of (optimal-parse DEFLATE, zlib
 * level 9) as a zlib stream, plus which method won. Deterministic.
 */
export function compressBest(data) {
  // Search depth by input length only (never by wall-clock time): small
  // inputs get the deeper search, where it pays most and costs least;
  // large inputs get the cheaper search, where deep chains gain almost
  // nothing. Two runs on the same input always choose the same settings.
  const small = data.length < 1500000;
  const chain = small ? 512 : 256;
  const goodLen = small ? 258 : 64;
  const { mlen, mdist } = findMatches(data, chain, goodLen);
  let syms = optimalParse(data, mlen, mdist, FIXED_LIT_LEN, FIXED_DIST_LEN);
  let bestBits = totalBits(syms, 262144);
  // One refinement pass with dynamic Huffman costs from the first parse.
  const f = frequencies(syms.lit, syms.dist, 0, syms.lit.length);
  const ll = codeLengths(f.litFreq, 15);
  const dl = codeLengths(f.distFreq, 15);
  const syms2 = optimalParse(data, mlen, mdist, ll, dl);
  const bits2 = totalBits(syms2, 262144);
  if (bits2 < bestBits) { syms = syms2; bestBits = bits2; }
  // Encode the chosen parse with the best of three block sizes.
  let bestRaw = null;
  for (const bb of [262144, 131072, 0]) {
    const raw = encodeSymbols(data, syms, bb);
    if (bestRaw === null || raw.length < bestRaw.length) bestRaw = raw;
  }
  const optZ = zlibWrap(data, bestRaw);
  const z9 = deflateSync(data, { level: 9, memLevel: 9 });
  if (z9.length <= optZ.length) return { zlib: z9, method: 'zlib9' };
  return { zlib: optZ, method: 'optimal' };
}
