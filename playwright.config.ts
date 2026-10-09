import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "./tests/browser",
  fullyParallel: false,
  workers: 1,
  timeout: 45000,
  use: {
    baseURL: "http://127.0.0.1:3100",
    viewport: { width: 1440, height: 1000 },
    timezoneId: "Europe/Moscow",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  reporter: [["list"]],
  webServer: {
    command: "node dist-server/server/index.js",
    url: "http://127.0.0.1:3100/api/health",
    reuseExistingServer: false,
    timeout: 30000,
    env: {
      NODE_ENV: "production",
      COOKIE_SECURE: "false",
      PORT: "3100",
      HOST: "127.0.0.1",
      DATA_DIR: "./data/e2e",
      PUBLIC_ORIGIN: "http://127.0.0.1:3100",
      REGISTRATION_INVITE_CODE: "browser-club-invite-2026",
    },
  },
});
