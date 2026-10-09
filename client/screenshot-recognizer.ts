import type { ScreenshotProposal } from "../shared/providers";
import { parseWorkoutScreenshot, type OcrWord } from "../shared/screenshot";

const ASSET_ROOT = "/ocr/tesseract-7.0.0";
const MAX_BYTES = 10 * 1024 * 1024;
const MAX_SOURCE_PIXELS = 24_000_000;
const MAX_CANVAS_PIXELS = 6_000_000;
const OCR_TIMEOUT_MS = 120_000;
const failure = () =>
  new Error(
    "Не удалось распознать скриншот. Попробуйте более чёткое изображение или заполните результат вручную.",
  );
const aborted = () => new DOMException("Распознавание отменено.", "AbortError");
export interface ScreenshotProgress {
  status: string;
  progress: number;
}
export interface ScreenshotOptions {
  signal?: AbortSignal;
  onProgress?: (value: ScreenshotProgress) => void;
}
export interface ScreenshotInfo {
  width: number;
  height: number;
  mimeType: string;
}

/** Read dimensions before decoding so a tiny compressed file cannot allocate an enormous bitmap. */
export function screenshotImageInfo(bytes: Uint8Array): ScreenshotInfo {
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (at: number, length: number) =>
    String.fromCharCode(...bytes.slice(at, at + length));
  let width = 0,
    height = 0,
    mimeType = "";
  if (
    bytes.length >= 24 &&
    bytes[0] === 137 &&
    tag(1, 3) === "PNG" &&
    bytes[4] === 13 &&
    bytes[5] === 10 &&
    bytes[6] === 26 &&
    bytes[7] === 10 &&
    tag(12, 4) === "IHDR"
  ) {
    width = data.getUint32(16);
    height = data.getUint32(20);
    mimeType = "image/png";
  } else if (bytes.length >= 12 && bytes[0] === 255 && bytes[1] === 216) {
    mimeType = "image/jpeg";
    let at = 2;
    while (at + 4 < bytes.length) {
      if (bytes[at++] !== 255) break;
      while (bytes[at] === 255) at++;
      const marker = bytes[at++];
      if (marker === 217 || marker === 218) break;
      if (marker === 1 || (marker >= 208 && marker <= 215)) continue;
      if (at + 2 > bytes.length) break;
      const length = data.getUint16(at);
      if (length < 2 || at + length > bytes.length) break;
      if (
        marker >= 192 &&
        marker <= 207 &&
        ![196, 200, 204].includes(marker) &&
        length >= 8
      ) {
        height = data.getUint16(at + 3);
        width = data.getUint16(at + 5);
        break;
      }
      at += length;
    }
  } else if (
    bytes.length >= 30 &&
    tag(0, 4) === "RIFF" &&
    tag(8, 4) === "WEBP"
  ) {
    mimeType = "image/webp";
    for (let at = 12; at + 8 <= bytes.length; ) {
      const kind = tag(at, 4),
        length = data.getUint32(at + 4, true),
        start = at + 8;
      if (start + length > bytes.length) break;
      if (kind === "VP8X" && length >= 10) {
        if (bytes[start] & 2)
          throw new Error("Выберите неподвижный скриншот, а не анимацию.");
        width =
          1 +
          bytes[start + 4] +
          (bytes[start + 5] << 8) +
          (bytes[start + 6] << 16);
        height =
          1 +
          bytes[start + 7] +
          (bytes[start + 8] << 8) +
          (bytes[start + 9] << 16);
        break;
      }
      if (
        kind === "VP8 " &&
        length >= 10 &&
        bytes[start + 3] === 157 &&
        bytes[start + 4] === 1 &&
        bytes[start + 5] === 42
      ) {
        width = data.getUint16(start + 6, true) & 16383;
        height = data.getUint16(start + 8, true) & 16383;
        break;
      }
      if (kind === "VP8L" && length >= 5 && bytes[start] === 47) {
        const bits = data.getUint32(start + 1, true);
        width = (bits & 16383) + 1;
        height = ((bits >>> 14) & 16383) + 1;
        break;
      }
      at = start + length + (length % 2);
    }
  }
  if (!width || !height || !mimeType)
    throw new Error(
      "Файл не похож на скриншот PNG, JPG или WebP. Выберите другое изображение.",
    );
  if (width > 12_000 || height > 12_000 || width * height > MAX_SOURCE_PIXELS)
    throw new Error(
      "Скриншот слишком большой. Обрежьте его до показателей тренировки.",
    );
  if (width < 120 || height < 80)
    throw new Error(
      "Изображение слишком маленькое. Выберите исходный скриншот с читаемыми цифрами.",
    );
  return { width, height, mimeType };
}

export async function validateScreenshotFile(
  file: File,
): Promise<ScreenshotInfo> {
  if (!file.size || file.size > MAX_BYTES)
    throw new Error("Выберите скриншот размером до 10 МБ.");
  if (
    file.type &&
    !["image/png", "image/jpeg", "image/webp"].includes(file.type)
  )
    throw new Error("Поддерживаются скриншоты PNG, JPG и WebP.");
  const info = screenshotImageInfo(new Uint8Array(await file.arrayBuffer()));
  if (file.type && info.mimeType !== file.type)
    throw new Error(
      "Тип файла не совпадает с изображением. Выберите исходный скриншот.",
    );
  return info;
}

export function wordsFromTsv(tsv: string): OcrWord[] {
  if (tsv.length > 2_000_000) return [];
  const words: OcrWord[] = [];
  for (const line of tsv.split(/\r?\n/)) {
    const cells = line.split("\t");
    if (cells.length < 12 || cells[0] !== "5") continue;
    const [x, y, width, height, confidence] = cells.slice(6, 11).map(Number);
    const text = cells.slice(11).join("\t").trim();
    if (
      !text ||
      text.length > 200 ||
      ![x, y, width, height, confidence].every(Number.isFinite) ||
      x < 0 ||
      y < 0 ||
      width <= 0 ||
      height <= 0 ||
      confidence < 0 ||
      confidence > 100
    )
      continue;
    words.push({
      text,
      confidence,
      bbox: { x0: x, y0: y, x1: x + width, y1: y + height },
    });
    if (words.length >= 5000) break;
  }
  return words;
}

async function prepareImage(
  file: File,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  await validateScreenshotFile(file);
  if (signal?.aborted) throw aborted();
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error(
      "Не удалось открыть изображение. Выберите исходный скриншот PNG, JPG или WebP.",
    );
  }
  const canvas = document.createElement("canvas");
  try {
    if (signal?.aborted) throw aborted();
    if (bitmap.width * bitmap.height > MAX_SOURCE_PIXELS)
      throw new Error("Обрежьте скриншот до показателей тренировки.");
    const scale = Math.min(
      Math.max(1, Math.min(2, 1400 / bitmap.width)),
      Math.sqrt(MAX_CANVAS_PIXELS / (bitmap.width * bitmap.height)),
    );
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw failure();
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
    const corners = [
      0,
      (canvas.width - 1) * 4,
      canvas.width * (canvas.height - 1) * 4,
      (canvas.width * canvas.height - 1) * 4,
    ];
    const dark =
      corners
        .map(
          (at) =>
            (pixels.data[at] + pixels.data[at + 1] + pixels.data[at + 2]) / 3,
        )
        .sort((a, b) => a - b)[1] < 120;
    for (let at = 0; at < pixels.data.length; at += 4) {
      const grey =
        pixels.data[at] * 0.299 +
        pixels.data[at + 1] * 0.587 +
        pixels.data[at + 2] * 0.114;
      const value = dark ? 255 - grey : grey;
      pixels.data[at] = pixels.data[at + 1] = pixels.data[at + 2] = value;
    }
    context.putImageData(pixels, 0, 0);
    const image = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(
        (blob) => (blob ? resolve(blob) : reject(failure())),
        "image/png",
      ),
    );
    if (signal?.aborted) throw aborted();
    return new Uint8Array(await image.arrayBuffer());
  } finally {
    bitmap.close();
    canvas.width = canvas.height = 0;
  }
}

/** Pinned Tesseract 7.0.0 worker protocol. Owning the Worker lets cancellation stop even language initialization. */
export async function recognizeWorkoutScreenshot(
  file: File,
  options: ScreenshotOptions = {},
): Promise<ScreenshotProposal> {
  if (options.signal?.aborted) throw aborted();
  options.onProgress?.({
    status: "Подготавливаем изображение…",
    progress: 0.02,
  });
  const image = await prepareImage(file, options.signal);
  if (options.signal?.aborted) throw aborted();
  let worker: Worker;
  try {
    worker = new Worker(`${ASSET_ROOT}/worker.min.js`, {
      name: "training-screenshot",
    });
  } catch {
    throw failure();
  }
  const workerId = "training-screenshot";
  let sequence = 0;
  let phase = "load";
  let stopped = false;
  const pending = new Map<
    string,
    { resolve(value: unknown): void; reject(error: Error): void }
  >();
  const stop = (error: Error) => {
    if (stopped) return;
    stopped = true;
    worker.terminate();
    for (const promise of pending.values()) promise.reject(error);
    pending.clear();
  };
  const cancel = () => stop(aborted());
  const timer = setTimeout(
    () =>
      stop(
        new Error(
          "Распознавание заняло слишком много времени. Обрежьте скриншот до показателей и попробуйте снова.",
        ),
      ),
    OCR_TIMEOUT_MS,
  );
  options.signal?.addEventListener("abort", cancel, { once: true });
  worker.onerror = (event) => {
    event.preventDefault();
    stop(failure());
  };
  worker.onmessageerror = () => stop(failure());
  worker.onmessage = ({ data }) => {
    if (
      stopped ||
      !data ||
      data.workerId !== workerId ||
      typeof data.jobId !== "string"
    )
      return;
    const promise = pending.get(data.jobId);
    if (!promise) return;
    if (data.status === "progress") {
      const value =
        typeof data.data?.progress === "number"
          ? Math.max(0, Math.min(1, data.data.progress))
          : 0;
      const progress =
        phase === "recognize"
          ? 0.5 + value * 0.48
          : phase === "loadLanguage"
            ? 0.2 + value * 0.22
            : phase === "initialize"
              ? 0.42 + value * 0.06
              : 0.1 + value * 0.08;
      options.onProgress?.({
        status:
          phase === "recognize"
            ? "Читаем показатели…"
            : "Загружаем распознавание…",
        progress,
      });
    } else if (data.status === "resolve") {
      pending.delete(data.jobId);
      promise.resolve(data.data);
    } else if (data.status === "reject") stop(failure());
  };
  const call = (action: string, payload: object): Promise<unknown> => {
    if (stopped || options.signal?.aborted) return Promise.reject(aborted());
    phase = action;
    const jobId = `screenshot-${++sequence}`;
    return new Promise((resolve, reject) => {
      pending.set(jobId, { resolve, reject });
      try {
        worker.postMessage({ workerId, jobId, action, payload });
      } catch {
        stop(failure());
      }
    });
  };
  try {
    const origin = window.location.origin;
    await call("load", {
      options: {
        lstmOnly: true,
        corePath: `${origin}${ASSET_ROOT}/core`,
        logging: false,
      },
    });
    await call("loadLanguage", {
      langs: ["rus", "eng"],
      options: {
        langPath: `${origin}${ASSET_ROOT}/lang`,
        gzip: true,
        lstmOnly: true,
        cacheMethod: "none",
      },
    });
    await call("initialize", {
      langs: "rus+eng",
      oem: 1,
      config: { tessedit_pageseg_mode: "11", user_defined_dpi: "300" },
    });
    const data = (await call("recognize", {
      image,
      options: {},
      output: {
        text: true,
        tsv: true,
        blocks: false,
        hocr: false,
        pdf: false,
        debug: false,
      },
    })) as { text?: unknown; tsv?: unknown };
    if (options.signal?.aborted) throw aborted();
    if (typeof data.text !== "string" || data.text.length > 100_000)
      throw failure();
    const proposal = parseWorkoutScreenshot(
      data.text,
      wordsFromTsv(typeof data.tsv === "string" ? data.tsv : ""),
    );
    options.onProgress?.({
      status: "Показатели готовы к проверке",
      progress: 1,
    });
    return proposal;
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", cancel);
    stop(aborted());
    worker.onmessage = worker.onerror = worker.onmessageerror = null;
    image.fill(0);
  }
}
