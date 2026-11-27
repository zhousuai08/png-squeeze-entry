# png-squeeze-entry

Squeeze screenshots into the smallest PNG — a make.fun entry for
`png-squeeze-01-run-20261127` ("Squeeze screenshots into smallest PNG",
$100). One program, `main.ts` at the repository root, answers all 8
instances of a set in one run (Node 22, no dependencies, no network).

## How it works

For each 1280x720 screenshot under `/input/<id>/image.png`:

1. **Decode** with the kit's own decoder (`png.mjs`).
2. **Screen** with the kit's own screen (`scale.mjs`): it tries palette,
   grey, RGB and RGBA forms and fixed, minimum-sum, fewest-pairs and
   brute-force per-row filters, weighing each choice by zlib level 6, and
   keeps the smallest lossless form.
3. **Compress** the winner's filtered bytes with the optimal-parsing DEFLATE
   in `deflate.mjs` — a hash-chain match finder plus a shortest-path parse
   (fixed-Huffman costs, then one refinement with dynamic costs), written
   in blocks with dynamic or fixed Huffman, whichever is smaller — falling
   back to zlib level 9 whenever that is smaller for the image.
4. **Write** the PNG with the kit's own writer (`pngOfForm`).

The search depth is chosen from the input's size only (small inputs get the
deeper search), never from elapsed time, so two executions write
byte-identical files. The whole set runs in about 41 seconds on the practice
set, inside the 60-second wall.

## Practice-set results

Measured on the kit's practice set (8 instances), each output decoded with
the kit's checker decoder and confirmed pixel-identical to the source:

| instance | theme | output bytes | points (of 1,000) |
|---|---|---|---|
| i001 | flat | 12,147 | 735.5 |
| i002 | rich | 50,730 | 719.1 |
| i003 | alpha | 100,701 | 711.1 |
| i004 | grey | 100,070 | 729.7 |
| i005 | flat | 15,694 | 772.9 |
| i006 | rich | 172,506 | 712.7 |
| i007 | alpha | 60,715 | 703.7 |
| i008 | grey | 23,691 | 744.1 |

Total 536,254 bytes, score **728,610** of 1,000,000 — against the house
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
