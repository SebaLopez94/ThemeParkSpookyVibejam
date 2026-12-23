#!/usr/bin/env node
/**
 * Decimates the GLB models in public/models down to per-model triangle budgets.
 *
 * Why: the source models are AI-generated meshes with 0.1–1.2 M triangles each.
 * A mid-size park was drawing ~70 M triangles per frame, which is what made the
 * game lag on desktop. From the isometric camera a ride needs tens of thousands
 * of triangles, not a million.
 *
 * Usage:
 *   npm run optimize:models                 # rewrite public/models in place
 *   npm run optimize:models -- --out <dir>  # write results elsewhere (preview)
 *   npm run optimize:models -- --only tree.glb,pumpkin.glb
 *
 * Safe to re-run: a model already under twice its budget is skipped, so new
 * high-poly models can be dropped into public/models and processed on their own.
 * Textures (KTX2) and animations/skins are passed through untouched.
 * Simplification is lossy — keep the high-poly originals (git history) if you
 * ever want to re-export at a different budget.
 */
import { existsSync } from 'node:fs';
import { mkdir, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dedup, prune, simplify, weld } from '@gltf-transform/functions';
import { MeshoptSimplifier } from 'meshoptimizer';
import draco3d from 'draco3dgltf';

const MODELS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../public/models');

/** Triangle budget per model, sized by how large it is on screen. */
const BUDGETS = {
  // Rides — the focal points of the park (2×2 to 4×4 cells).
  'carusel.glb': 45_000,
  'noria.glb': 50_000,
  'rusa.glb': 70_000,
  'house.glb': 50_000,
  'pirate_ship.glb': 50_000,
  'kraken.glb': 55_000,
  'infernal_tower.glb': 50_000,
  // Entrance gate — one instance, always near the default camera.
  'entrance.glb': 45_000,
  // Shops / services — one cell each, instanced.
  'food.glb': 18_000,
  'drinks.glb': 18_000,
  'gift.glb': 18_000,
  'wc.glb': 18_000,
  // Decorations — small props, often placed many times.
  'skeleton_decoration.glb': 8_000,
  'frankenstein_decoration.glb': 8_000,
  'lantern.glb': 5_000,
  'trash_cube.glb': 4_000,
  'mushroom.glb': 4_000,
  'stone.glb': 2_000,
  'pumpkin.glb': 4_000,
  'tree.glb': 7_000,
  'tree2.glb': 7_000,
  // Visitors — skinned, up to 200 on screen at ~1 unit tall.
  'kid1.glb': 4_000,
  'kid2.glb': 4_000,
  'kid3.glb': 4_000,
};

/**
 * Extra low-detail copies generated from another model. The forest ring around
 * the park instances each tree 120 times far from the camera, so it gets its
 * own much lighter mesh instead of reusing the placeable decoration.
 */
const VARIANTS = [
  { from: 'tree.glb', to: 'tree_bg.glb', triangles: 1_500 },
  { from: 'tree2.glb', to: 'tree2_bg.glb', triangles: 1_500 },
];

/** Max deviation allowed, as a fraction of the mesh's extent. */
const MAX_ERROR = 0.05;
/**
 * A model counts as "within budget" up to this multiple of its target. Used both
 * to skip already-optimized files and to decide whether a pass was good enough.
 */
const TOLERANCE = 2;
/**
 * Decimation passes, tried in order until one lands within TOLERANCE of the
 * budget. The first keeps UV seams intact (best texturing). The second also
 * collapses across seams — AI-generated meshes have very fragmented UV atlases,
 * and on some of them the seam-preserving pass stalls at several times the budget.
 */
const PASSES = [['Prune'], ['Prune', 'Permissive']];

function parseArgs(argv) {
  const args = { out: MODELS_DIR, only: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out') args.out = path.resolve(argv[++i]);
    else if (argv[i] === '--only') args.only = new Set(argv[++i].split(','));
  }
  return args;
}

function countTriangles(document) {
  let triangles = 0;
  for (const mesh of document.getRoot().listMeshes()) {
    for (const primitive of mesh.listPrimitives()) {
      const indices = primitive.getIndices();
      const position = primitive.getAttribute('POSITION');
      triangles += (indices ? indices.getCount() : position ? position.getCount() : 0) / 3;
    }
  }
  return Math.round(triangles);
}

/**
 * glTF-Transform only forwards the LockBorder flag, so wrap the simplifier to add
 * meshoptimizer flags of our own. `Prune` lets it drop tiny disconnected shells
 * (stray leaf blobs, rivets…) that otherwise stop decimation far above budget.
 */
function withFlags(flags) {
  return {
    ...MeshoptSimplifier,
    simplify: (indices, positions, stride, targetCount, error, baseFlags = []) =>
      MeshoptSimplifier.simplify(indices, positions, stride, targetCount, error, [...baseFlags, ...flags]),
  };
}

const formatSize = bytes => `${(bytes / 1024 / 1024).toFixed(2)} MB`;

async function main() {
  const args = parseArgs(process.argv.slice(2));
  await MeshoptSimplifier.ready;
  await mkdir(args.out, { recursive: true });

  const io = new NodeIO()
    .registerExtensions(ALL_EXTENSIONS)
    .registerDependencies({
      'draco3d.decoder': await draco3d.createDecoderModule(),
      'draco3d.encoder': await draco3d.createEncoderModule(),
    });

  const available = new Set((await readdir(MODELS_DIR)).filter(name => name.endsWith('.glb')));
  const jobs = [
    // Variants first, so they are cut from the most detailed source available.
    ...VARIANTS.map(v => ({ source: v.from, target: v.to, budget: v.triangles })),
    ...Object.entries(BUDGETS).map(([name, budget]) => ({ source: name, target: name, budget })),
  ].filter(job => available.has(job.source) && (!args.only || args.only.has(job.target)));

  for (const name of available) {
    if (!(name in BUDGETS) && !VARIANTS.some(v => v.to === name)) {
      console.warn(`! ${name}: no budget defined — add it to BUDGETS to optimize it`);
    }
  }

  let totalBefore = 0;
  let totalAfter = 0;

  for (const job of jobs) {
    const sourcePath = path.join(MODELS_DIR, job.source);
    const targetPath = path.join(args.out, job.target);
    const isVariant = job.source !== job.target;
    const inPlace = path.resolve(sourcePath) === path.resolve(targetPath);

    // A variant that already exists is never regenerated from its (by then
    // already decimated) source — that would degrade it a little on every run.
    if (isVariant && existsSync(targetPath)) {
      const existing = countTriangles(await io.read(targetPath));
      if (existing <= job.budget * TOLERANCE) {
        console.log(`= ${job.target}: ${existing} tris — already within budget (${job.budget})`);
        continue;
      }
    }

    const document = await io.read(sourcePath);
    const before = countTriangles(document);

    if (before <= job.budget * TOLERANCE) {
      if (isVariant || !inPlace) await io.write(targetPath, document);
      console.log(`= ${job.target}: ${before} tris — already within budget (${job.budget})`);
      if (!isVariant) { totalBefore += before; totalAfter += before; }
      continue;
    }

    let result = document;
    let after = before;
    let passUsed = 0;
    for (let pass = 0; pass < PASSES.length; pass++) {
      // Each pass restarts from the untouched source — simplification is lossy.
      result = pass === 0 ? document : await io.read(sourcePath);
      await result.transform(
        weld(),
        simplify({ simplifier: withFlags(PASSES[pass]), ratio: job.budget / before, error: MAX_ERROR }),
        dedup(),
        prune(),
      );
      after = countTriangles(result);
      passUsed = pass;
      if (after <= job.budget * TOLERANCE) break;
    }

    const sizeBefore = (await stat(sourcePath)).size;
    await io.write(targetPath, result);
    const sizeAfter = (await stat(targetPath)).size;
    if (!isVariant) { totalBefore += before; totalAfter += after; }

    const note = passUsed > 0 ? '  (seam-collapsing pass)' : '';
    console.log(
      `✓ ${job.target}: ${before} → ${after} tris (budget ${job.budget}), ` +
      `${formatSize(sizeBefore)} → ${formatSize(sizeAfter)}${note}`
    );
  }

  console.log(`\nTotal: ${totalBefore} → ${totalAfter} triangles across ${jobs.length} files.`);
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
