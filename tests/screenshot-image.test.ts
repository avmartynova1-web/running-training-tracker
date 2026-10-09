import test from "node:test";
import assert from "node:assert/strict";
import {
  screenshotImageInfo,
  validateScreenshotFile,
  wordsFromTsv,
} from "../client/screenshot-recognizer.js";

function png(width = 1080, height = 2400) {
  const bytes = new Uint8Array(24);
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10]);
  bytes.set([73, 72, 68, 82], 12);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes;
}
test("Dimensions are checked before image decode, including compressed image bombs", () => {
  assert.deepEqual(screenshotImageInfo(png()), {
    width: 1080,
    height: 2400,
    mimeType: "image/png",
  });
  for (const bytes of [
    png(1, 1),
    png(100000, 100000),
    png(6000, 6000),
    new Uint8Array([137, 80, 78, 71]),
  ])
    assert.throws(() => screenshotImageInfo(bytes));
});
test("JPEG SOF and static WebP dimensions are accepted; animated WebP is rejected", () => {
  const jpg = new Uint8Array([
    255, 216, 255, 192, 0, 8, 8, 3, 32, 2, 88, 0, 255, 217,
  ]);
  assert.deepEqual(screenshotImageInfo(jpg), {
    width: 600,
    height: 800,
    mimeType: "image/jpeg",
  });
  const webp = new Uint8Array(30);
  webp.set(Buffer.from("RIFF"));
  webp.set(Buffer.from("WEBPVP8X"), 8);
  const view = new DataView(webp.buffer);
  view.setUint32(16, 10, true);
  webp[24] = 87;
  webp[25] = 2;
  webp[27] = 31;
  webp[28] = 3;
  assert.deepEqual(screenshotImageInfo(webp), {
    width: 600,
    height: 800,
    mimeType: "image/webp",
  });
  webp[20] = 2;
  assert.throws(() => screenshotImageInfo(webp), /анимацию/);
});
test("File limits, true signature, and MIME must agree before preview or OCR", async () => {
  const valid = new File([png()], "run.png", { type: "image/png" });
  assert.equal((await validateScreenshotFile(valid)).mimeType, "image/png");
  assert.equal(
    (await validateScreenshotFile(new File([png()], "run.png"))).width,
    1080,
  );
  for (const file of [
    new File([], "empty.png", { type: "image/png" }),
    new File(["not an image"], "run.png", { type: "image/png" }),
    new File([png()], "run.jpg", { type: "image/jpeg" }),
    new File([png()], "run.svg", { type: "image/svg+xml" }),
    new File([new Uint8Array(10 * 1024 * 1024 + 1)], "large.png", {
      type: "image/png",
    }),
  ])
    await assert.rejects(validateScreenshotFile(file));
});
test("TSV works with or without header and rejects invalid confidence and bounding boxes", () => {
  const valid = "5\t1\t1\t1\t1\t1\t20\t30\t40\t50\t96.4\t5,23";
  const invalid = "5\t1\t1\t1\t1\t2\t-1\t30\t40\t50\t90\tprivate";
  const high = "5\t1\t1\t1\t1\t3\t20\t30\t40\t50\t101\tprivate";
  const header =
    "level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext";
  const expected = [
    {
      text: "5,23",
      confidence: 96.4,
      bbox: { x0: 20, y0: 30, x1: 60, y1: 80 },
    },
  ];
  assert.deepEqual(wordsFromTsv(valid), expected);
  assert.deepEqual(
    wordsFromTsv([header, valid, invalid, high].join("\n")),
    expected,
  );
});
