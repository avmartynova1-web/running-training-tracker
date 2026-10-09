import { Store } from "./database.js";
import { hashPassword, normalizeUsername, validatePassword } from "./auth.js";
import type { User } from "../shared/model.js";

/** Local administrator operation. Verify account ownership before calling it. */
export async function setAccountPassword(dataDir: string, username: string, password: string): Promise<User> {
  const { key } = normalizeUsername(username);
  validatePassword(password);
  const store = new Store(dataDir);
  try {
    const user = store.db.prepare("SELECT id,username FROM users WHERE username_key=?").get(key) as unknown as User | undefined;
    if (!user) throw new Error("Профиль не найден. Восстановление не создаёт новый аккаунт.");
    const hash = await hashPassword(password);
    store.transaction(() => {
      store.db.prepare("UPDATE users SET password_hash=? WHERE id=?").run(hash, user.id);
      store.db.prepare("DELETE FROM sessions WHERE user_id=?").run(user.id);
    });
    return { id: user.id, username: user.username };
  } finally { store.close(); }
}

if (process.argv[1]?.replace(/\\/g, "/").match(/\/server\/set-password\.(?:ts|js)$/)) {
  try { process.loadEnvFile(); } catch (error) {
    if (!(error && typeof error === "object" && "code" in error && error.code === "ENOENT")) throw error;
  }
  const args = process.argv.slice(2);
  const username = args.find(arg => arg !== "--maintenance");
  if (!args.includes("--maintenance") || args.length !== 2 || !username) {
    throw new Error("Остановите сервер и проверьте владельца профиля. Запуск: node dist-server/server/set-password.js --maintenance USERNAME; пароль задаётся через ACCOUNT_RECOVERY_PASSWORD.");
  }
  const password = process.env.ACCOUNT_RECOVERY_PASSWORD;
  if (!password) throw new Error("Задайте новый пароль в ACCOUNT_RECOVERY_PASSWORD. Не передавайте его аргументом командной строки.");
  const user = await setAccountPassword(process.env.DATA_DIR ?? "./data", username, password);
  delete process.env.ACCOUNT_RECOVERY_PASSWORD;
  console.log(`Пароль профиля ${user.username} установлен. ID и тренировки сохранены; старые сессии отозваны.`);
}
