// Generates app icons from assets/logo.svg. Run with: npm run icons
import { readFileSync, writeFileSync } from 'node:fs';
import sharp from 'sharp';

const background = '#0f6b3a';
const path = readFileSync('assets/logo.svg', 'utf8').match(/ d="([^"]+)"/)[1];
// The mark's bounds inside its 64-unit box, so it sits centred on the tile.
const mark = { x: 12, y: 5, width: 49, height: 55 };

/** A white mark `share` of the tile tall, on a green tile. `corner` rounds it, as a share of its width. */
async function icon(size, share, out, corner = 0) {
  const box = mark.height / share;
  const x = mark.x + mark.width / 2 - box / 2;
  const y = mark.y + mark.height / 2 - box / 2;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="${x} ${y} ${box} ${box}">`
    + `<rect x="${x}" y="${y}" width="${box}" height="${box}" rx="${box * corner}" fill="${background}"/><path fill="#fff" fill-rule="evenodd" d="${path}"/></svg>`;
  const img = sharp(Buffer.from(svg));
  await (out.endsWith('.webp') ? img.webp({ lossless: true }) : img.png({ compressionLevel: 9, palette: true })).toFile(out);
}

// Desktops show these two exactly as drawn, so they bring their own rounded corners.
await icon(192, 0.62, 'public/icons/pullet-192.png', 0.22);
await icon(512, 0.62, 'public/icons/pullet-512.png', 0.22);
// Maskable icons need the artwork inside the central safe zone.
await icon(512, 0.5, 'public/icons/pullet-maskable-512.png');
await icon(180, 0.62, 'public/icons/pullet-apple-touch-icon.png');
await icon(64, 0.76, 'public/icons/pullet-favicon-64.png', 0.22);
await icon(192, 0.68, 'public/logo-mark.webp');

// For GitHub. The tile carries its own background, so it reads on light and dark pages.
writeFileSync('assets/logo-tile.svg', `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 88 88"><rect width="88" height="88" rx="20" fill="${background}"/>`
  + `<path transform="translate(${44 - mark.x - mark.width / 2} ${44 - mark.y - mark.height / 2})" fill="#fff" fill-rule="evenodd" d="${path}"/></svg>\n`);
// Upload by hand under the repository's Settings > General > Social preview.
await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="640" viewBox="0 0 1280 640"><rect width="1280" height="640" fill="${background}"/>`
  + `<path transform="translate(${640 - 6 * (mark.x + mark.width / 2)} ${320 - 6 * (mark.y + mark.height / 2)}) scale(6)" fill="#fff" fill-rule="evenodd" d="${path}"/></svg>`))
  .png({ compressionLevel: 9, palette: true }).toFile('assets/social-preview.png');
