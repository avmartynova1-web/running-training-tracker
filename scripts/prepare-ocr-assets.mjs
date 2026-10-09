import { createRequire } from "node:module";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const output = join(root, "public", "ocr", "tesseract-7.0.0");
const packages = {
  "tesseract.js": "7.0.0",
  "tesseract.js-core": "7.0.0",
  "@tesseract.js-data/eng": "1.0.0",
  "@tesseract.js-data/rus": "1.0.0",
};
const directories = {};
for (const [name, expected] of Object.entries(packages)) {
  const path = require.resolve(`${name}/package.json`);
  const manifest = JSON.parse(readFileSync(path, "utf8"));
  if (manifest.version !== expected)
    throw new Error(`OCR assets require ${name}@${expected}`);
  directories[name] = dirname(path);
}
for (const folder of [
  output,
  join(output, "core"),
  join(output, "lang"),
  join(output, "licenses"),
])
  mkdirSync(folder, { recursive: true });
copyFileSync(
  join(directories["tesseract.js"], "dist", "worker.min.js"),
  join(output, "worker.min.js"),
);
const core = directories["tesseract.js-core"];
const variants = [
  "",
  "-simd",
  "-relaxedsimd",
  "-lstm",
  "-simd-lstm",
  "-relaxedsimd-lstm",
];
for (const variant of variants) {
  for (const extension of [".wasm.js", ".wasm"]) {
    const name = `tesseract-core${variant}${extension}`;
    copyFileSync(join(core, name), join(output, "core", name));
  }
}
for (const language of ["eng", "rus"]) {
  copyFileSync(
    join(
      directories[`@tesseract.js-data/${language}`],
      "4.0.0_best_int",
      `${language}.traineddata.gz`,
    ),
    join(output, "lang", `${language}.traineddata.gz`),
  );
}
for (const [name, directory] of Object.entries(directories)) {
  const license = readdirSync(directory).find((file) =>
    /^license(?:\.md|\.txt)?$/i.test(file),
  );
  if (license && existsSync(join(directory, license)))
    copyFileSync(
      join(directory, license),
      join(
        output,
        "licenses",
        `${name.replaceAll("/", "-").replace("@", "")}.txt`,
      ),
    );
}
writeFileSync(
  join(output, "NOTICE.txt"),
  "Local OCR assets: Tesseract.js 7.0.0 and Tesseract.js-core 7.0.0 (Apache-2.0), @tesseract.js-data/eng and /rus 1.0.0 (MIT package metadata). Sources: https://github.com/naptha/tesseract.js, https://github.com/naptha/tesseract.js-core, https://github.com/naptha/tessdata. Integerized LSTM language data. See included licenses and original projects.\n",
);
writeFileSync(
  join(output, "manifest.json"),
  JSON.stringify(
    {
      packages,
      languages: ["rus", "eng"],
      model: "4.0.0_best_int",
      coreVariants: variants,
    },
    null,
    2,
  ) + "\n",
);
console.log(
  "OCR assets prepared locally (Tesseract 7.0.0, Russian and English).",
);
