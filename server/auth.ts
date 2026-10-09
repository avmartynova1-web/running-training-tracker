import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";

const parameters = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
const digestLength = 32;
const formatPrefix = `scrypt$${parameters.N}$${parameters.r}$${parameters.p}$`;
// Unknown usernames still perform the same expensive operation as valid users.
export const dummyPasswordHash = formatPrefix + "0".repeat(32) + "$" + "0".repeat(64);

export function normalizeUsername(value: unknown): { username: string; key: string } {
  if (typeof value !== "string") throw new Error("Введите имя / логин.");
  const username = value.normalize("NFKC").trim();
  if (username.length < 2 || username.length > 64 || /[\u0000-\u001f\u007f]/.test(username)) {
    throw new Error("Имя должно содержать от 2 до 64 символов без управляющих знаков.");
  }
  return { username, key: username.toLowerCase() };
}

export function validatePassword(value: unknown): string {
  if (typeof value !== "string") throw new Error("Введите пароль.");
  if (value.length > 256) throw new Error("Пароль должен содержать от 12 до 128 символов (до 512 байт UTF-8).");
  const length = Array.from(value).length;
  if (length < 12 || length > 128 || Buffer.byteLength(value, "utf8") > 512) {
    throw new Error("Пароль должен содержать от 12 до 128 символов (до 512 байт UTF-8).");
  }
  return value;
}

function derive(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, digestLength, parameters, (error, digest) => {
      if (error) reject(error);
      else resolve(digest);
    });
  });
}

export async function hashPassword(password: string): Promise<string> {
  validatePassword(password);
  const salt = randomBytes(16);
  const digest = await derive(password, salt);
  return formatPrefix + salt.toString("hex") + "$" + digest.toString("hex");
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  const match = /^scrypt\$32768\$8\$3\$([a-f0-9]{32})\$([a-f0-9]{64})$/.exec(hash);
  if (!match) return false;
  const actual = await derive(password, Buffer.from(match[1], "hex"));
  return timingSafeEqual(actual, Buffer.from(match[2], "hex"));
}

export function equalSecret(actual: string, expected: string): boolean {
  return timingSafeEqual(createHash("sha256").update(actual).digest(), createHash("sha256").update(expected).digest());
}
