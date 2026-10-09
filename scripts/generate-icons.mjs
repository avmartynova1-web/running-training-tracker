// Optional development utility: install sharp separately to regenerate these committed PNG icons.
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
const require = createRequire(import.meta.url);
const sharp = require(process.env.SHARP_MODULE || "sharp");
const svg = readFileSync("public/icon.svg");
await Promise.all(
  [192, 512].map((size) =>
    sharp(svg).resize(size, size).png().toFile(`public/icon-${size}.png`),
  ),
);
await sharp(svg)
  .resize(384, 384)
  .extend({ top: 64, bottom: 64, left: 64, right: 64, background: "#436d5d" })
  .png()
  .toFile("public/icon-maskable.png");
