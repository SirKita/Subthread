// Turn raw captures into Chrome Web Store screenshots.
//
//   pnpm screenshots
//
// Reads every PNG or JPEG in docs/store/raw/ in name order (numbers in names count as numbers,
// so "2.png" comes before "10.png") and writes docs/store/screenshot-1.png, screenshot-2.png
// and so on: exactly 1280×800, the largest centred part of the capture with those proportions
// ("cover"), transparency flattened onto white, 24-bit PNG. Prints the size of each input and
// warns when one is smaller than 1280×800 and had to be enlarged.
//
// Both folders are gitignored: the captures show real conversations and documents.
// The size maths is exported and unit-tested (screenshots.test.mjs); the rest is sharp.
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

/** What the store asks for. */
export const TARGET = { width: 1280, height: 800 };
export const RAW_DIR = 'docs/store/raw';
export const OUT_DIR = 'docs/store';
const EXTENSIONS = ['.png', '.jpg', '.jpeg'];
const WHITE = { r: 255, g: 255, b: 255 };

/**
 * The largest centred part of a width×height image that has the target's proportions, in
 * whole pixels: `{ left, top, width, height }`. An image that is too wide loses its sides, one
 * that is too tall loses top and bottom, equally (an odd pixel goes to the right or the bottom).
 */
export function coverRegion(width, height, target = TARGET) {
  // width / height against target.width / target.height, without dividing.
  if (width * target.height > height * target.width) {
    const kept = Math.min(width, Math.max(1, Math.round((height * target.width) / target.height)));
    return { left: Math.floor((width - kept) / 2), top: 0, width: kept, height };
  }
  const kept = Math.min(height, Math.max(1, Math.round((width * target.height) / target.width)));
  return { left: 0, top: Math.floor((height - kept) / 2), width, height: kept };
}

/** True when the image has to be enlarged to fill the target: it will look soft. */
export function isSmaller(width, height, target = TARGET) {
  return width < target.width || height < target.height;
}

/** By how much the kept part is scaled to reach the target; above 1 is an enlargement. */
export function scaleOf(region, target = TARGET) {
  return target.width / region.width;
}

/** The file for the n-th input, counted from 1. */
export function outputName(n) {
  return `screenshot-${n}.png`;
}

const byName = (a, b) => a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' });

async function convert(file, out) {
  // Turned upright first (a JPEG may carry an orientation), so the sizes are what one sees.
  const upright = await sharp(file).rotate().png().toBuffer({ resolveWithObject: true });
  const { width, height } = upright.info;
  const region = coverRegion(width, height);
  await sharp(upright.data)
    .flatten({ background: WHITE })
    .extract(region)
    .resize(TARGET.width, TARGET.height, { fit: 'fill' })
    .toColourspace('srgb')
    .png({ compressionLevel: 9, palette: false })
    .toFile(out);

  // Read back what was written, from the PNG header itself: width and height, then the bit
  // depth (8) and the colour type (2 is RGB without alpha), which together mean 24-bit.
  const header = readFileSync(out).subarray(0, 26);
  const made = {
    width: header.readUInt32BE(16),
    height: header.readUInt32BE(20),
    bitDepth: header[24],
    colourType: header[25],
  };
  if (
    made.width !== TARGET.width ||
    made.height !== TARGET.height ||
    made.bitDepth !== 8 ||
    made.colourType !== 2
  ) {
    throw new Error(
      `${out} is ${made.width}×${made.height}, bit depth ${made.bitDepth}, colour type ${made.colourType}: not a 24-bit ${TARGET.width}×${TARGET.height} PNG`,
    );
  }
  return { width, height, region };
}

async function main() {
  const inputs = existsSync(RAW_DIR)
    ? readdirSync(RAW_DIR)
        .filter((name) => EXTENSIONS.includes(extname(name).toLowerCase()))
        .sort(byName)
    : [];
  if (inputs.length === 0) {
    mkdirSync(RAW_DIR, { recursive: true });
    console.error(`No PNG or JPEG in ${RAW_DIR}/. Put the raw captures there and run again.`);
    process.exit(1);
  }
  mkdirSync(OUT_DIR, { recursive: true });

  let warnings = 0;
  for (const [index, name] of inputs.entries()) {
    const out = `${OUT_DIR}/${outputName(index + 1)}`;
    const { width, height, region } = await convert(`${RAW_DIR}/${name}`, out);
    const cut =
      region.width === width && region.height === height
        ? 'whole image'
        : `centre ${region.width}×${region.height}`;
    const percent = Math.round(scaleOf(region) * 100);
    console.log(`${name}: ${width}×${height}, ${cut}, scaled to ${percent}% -> ${out}`);
    if (isSmaller(width, height)) {
      warnings++;
      console.warn(
        `  WARNING: ${name} is smaller than ${TARGET.width}×${TARGET.height} and was enlarged. Capture it again at a larger size.`,
      );
    }
  }

  // An earlier run with more captures leaves files this run did not write.
  const written = new Set(inputs.map((_, index) => outputName(index + 1)));
  const stale = readdirSync(OUT_DIR)
    .filter((name) => /^screenshot-[0-9]+[.]png$/.test(name) && !written.has(name))
    .sort(byName);
  for (const name of stale) {
    console.warn(`  NOTE: ${OUT_DIR}/${name} is from an earlier run and was not replaced.`);
  }
  console.log(
    `${inputs.length} screenshot(s) of ${TARGET.width}×${TARGET.height} in ${OUT_DIR}/` +
      (warnings > 0 ? `, ${warnings} enlarged (see the warnings)` : '') +
      '. The store listing uses five.',
  );
}

// Only when run as a script: the test imports the size maths without touching any file.
const invoked = process.argv[1] ? resolve(process.argv[1]) : '';
if (invoked.toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) {
  await main();
}
