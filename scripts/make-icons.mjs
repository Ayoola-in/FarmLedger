// Generates app icons from assets/logo.svg. Run with: npm run icons
import { readFileSync } from 'node:fs';
import sharp from 'sharp';

const background = '#0f6b3a';
const path = readFileSync('assets/logo.svg', 'utf8').match(/ d="([^"]+)"/)[1];
// The mark's bounds inside its 64-unit box, so it sits centred on the tile.
const mark = { x: 12, y: 5, width: 49, height: 55 };

/** A white mark `share` of the tile tall, on a full-bleed green tile. */
async function icon(size, share, out) {
  const box = mark.height / share;
  const x = mark.x + mark.width / 2 - box / 2;
  const y = mark.y + mark.height / 2 - box / 2;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="${x} ${y} ${box} ${box}">`
    + `<rect x="${x}" y="${y}" width="${box}" height="${box}" fill="${background}"/><path fill="#fff" fill-rule="evenodd" d="${path}"/></svg>`;
  const img = sharp(Buffer.from(svg));
  await (out.endsWith('.webp') ? img.webp({ lossless: true }) : img.png({ compressionLevel: 9, palette: true })).toFile(out);
}

await icon(192, 0.62, 'public/icons/icon-192.png');
await icon(512, 0.62, 'public/icons/icon-512.png');
// Maskable icons need the artwork inside the central safe zone.
await icon(512, 0.5, 'public/icons/icon-maskable-512.png');
await icon(180, 0.62, 'public/icons/apple-touch-icon.png');
await icon(64, 0.76, 'public/icons/favicon-64.png');
await icon(192, 0.68, 'public/logo-mark.webp');
