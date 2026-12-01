import { defineConfig } from "@playwright/test";

const aiFixture = process.env.DEPTFLOW_ACTIONS_AI_FIXTURE === "1";

export default defineConfig({
  testDir: "./e2e",
  timeout: 45000,
  workers: 2,
  reporter: "list",
  use: { baseURL: "http://127.0.0.1:3100", browserName: "chromium" },
  webServer: {
    command: "npm run start -- --hostname 127.0.0.1 --port 3100",
    url: "http://127.0.0.1:3100",
    timeout: 60000,
    reuseExistingServer: false,
    env: aiFixture ? {
      DEPTFLOW_OPENAI_API_KEY: "deptflow-ci-fixture",
      DEPTFLOW_OPENAI_MODEL: "gpt-4.1-mini",
      DEPTFLOW_AI_ENCRYPTION_KEY: "52".repeat(32),
      NODE_OPTIONS: [process.env.NODE_OPTIONS, "--import=" + new URL("./e2e/fixtures/openai.mjs", import.meta.url).href]
        .filter(Boolean).join(" "),
    } : {},
  },
});
