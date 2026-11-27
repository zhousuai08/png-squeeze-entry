// main.ts — png-squeeze-01 entry: squeeze each 1280x720 screenshot into the
// smallest lossless PNG. Node 22 runs this file directly (erasable TypeScript
// only, so it is written as plain JavaScript).
// Verified 2026-11-27: three runs write byte-identical output on the practice set.
//
// For each instance under /input/<id>/image.png:
//   1. decode it with the kit's own decoder (png.mjs);
//   2. pick its best lossless form and per-row filters with the kit's screen
//      (scale.mjs), which tries palette/grey/RGB/RGBA forms and fixed,
//      minimum-sum, fewest-pairs and brute-force per-row filters, weighing
//      each choice by zlib level 6;
//   3. compress the winner's filtered bytes with the optimal-parsing DEFLATE
//      in deflate.mjs (falling back to zlib level 9 when that is smaller);
//   4. write the PNG with the kit's own writer (scale.mjs pngOfForm).
//
// The program reads only /input and its own directory, writes only /output,
// uses no network, no clock and no environment value as a source of
// variation, so two executions write byte-identical files. It budgets one
// 60-second wall across the whole set of 8 by choosing its search depth from
// the input's size (see deflate.mjs), never from elapsed time.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { decodePng } from './png.mjs';
import { screen, pngOfForm } from './scale.mjs';
import { compressBest } from './deflate.mjs';

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

/** Compress one screenshot and return its PNG bytes. */
function squeeze(image) {
  const win = screen(image.rgba, image.width, image.height, { brute: true });
  const best = compressBest(win.data);
  return pngOfForm(image.width, image.height, win.form, best.zlib);
}

for (const id of readdirSync(I).sort()) {
  const image = decodePng(new Uint8Array(readFileSync(join(I, id, 'image.png'))));
  if (!image.ok) throw new Error(`${id}/image.png: ${image.why}`);
  const png = squeeze(image);
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'image.png'), png);
}
