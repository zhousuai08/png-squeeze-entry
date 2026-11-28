# png-squeeze-entry

Squeeze screenshots into the smallest PNG — a make.fun entry for
`png-squeeze-01-run-20261127` ("Squeeze screenshots into smallest PNG",
$100). One program, `main.ts` at the repository root, answers all 8
instances of a set in one run (Node 22, no dependencies, no network).

## How it works

For each 1280x720 screenshot under `/input/<id>/image.png`:

1. **Decode** with the kit's own decoder (`png.mjs`).
2. **Screen** with the kit's own screen (`scale.mjs`): it tries palette,
   grey, RGB and RGBA forms and fixed, minimum-sum and fewest-pairs
   per-row filters, weighing each choice by zlib level 6, and keeps the
   smallest lossless form. Brute-force per-row filters are not tried
   (speed fix, 2026-11-28: they cost ~5 s a set for ~5,000 bytes).
3. **Compress** the winner's filtered bytes with the optimal-parsing DEFLATE
   in `deflate.mjs` — a hash-chain match finder (chain 128 for small
   inputs, 64 for large) plus a single shortest-path parse under
   fixed-Huffman costs, written in blocks with dynamic or fixed Huffman,
   whichever is smaller — falling back to zlib level 9 whenever that is
   smaller for the image. There is no dynamic-cost refinement pass
   (speed fix: it cost ~7 s a set for ~9,000 bytes).
4. **Write** the PNG with the kit's own writer (`pngOfForm`).

The search depth is chosen from the input's size only (small inputs get the
deeper search), never from elapsed time, so two executions write
byte-identical files. The whole set runs in about 22 seconds on the practice
set, inside the 60-second wall.

## Speed fix (2026-11-28)

The first version took 41.8 s on this VM and timed out in the grading
sandbox (60 s wall), so it was re-submitted faster: the screen skips
brute-force filters (−4.7 s, +4,836 bytes), the refinement pass is gone
(−7.3 s, +9,360 bytes) and the hash chains are 128/64 instead of 512/256
(−3.5 s, +3,079 bytes). Total: ~22 s on this VM, score 705,750 (was
728,610) — still 285,351 points above the house baseline. Two changes
were tried and rejected: screening with zlib level 1 instead of 6
(−0.8 s but −20,877 points) and a DP that only tries length-code
boundaries (no measurable speed gain, +1,382 bytes).

## Practice-set results

Measured on the kit's practice set (8 instances), each output decoded with
the kit's checker decoder and confirmed pixel-identical to the source:

| instance | theme | output bytes | points (of 1,000) |
|---|---|---|---|
| i001 | flat | 12,496 | 718.4 |
| i002 | rich | 52,273 | 700.4 |
| i003 | alpha | 104,169 | 689.7 |
| i004 | grey | 107,047 | 687.6 |
| i005 | flat | 16,552 | 742.3 |
| i006 | rich | 178,339 | 691.7 |
| i007 | alpha | 60,890 | 701.9 |
| i008 | grey | 24,900 | 714.1 |

Total 556,666 bytes, score **705,750** of 1,000,000 — against the house
baseline (fixed-paeth 1.0.0) at 708,151 bytes / 420,399 points, and the
scale compressor at 582,079 bytes / 666,661 points. Every output is under
the 4 MiB per-file limit and holds only IHDR/PLTE/tRNS/IDAT/IEND chunks at
bit depth 8, not interlaced.

## Files

- `main.ts` — the entry point (Node 22, erasable TypeScript).
- `deflate.mjs` — the optimal-parsing DEFLATE encoder (own work).
- `png.mjs` — the kit's PNG codec (make.fun, MIT), verbatim.
- `scale.mjs` — the kit's screen (make.fun, MIT), verbatim.
- `LICENSE` — MIT. `NOTICE` — attribution for the kit code used.

Local run on the practice set:

```
mkdir -p out && MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

The practice input lives in the kit under `practice/input`; the scored set is
drawn after the deadline, so these numbers are a guide, not a promise.
