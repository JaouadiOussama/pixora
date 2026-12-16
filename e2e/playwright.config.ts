import { defineConfig } from "@playwright/test";

// The stack is started by compose/ (see README.md): the gateway is the one door, on port 8081.
// `journeys` runs against the stack as it is; `reset-limits` follows them, one test at a time;
// `idle` needs the gateway restarted with a short SESSION_IDLE_TIMEOUT, so CI runs it as a second step.
export default defineConfig({
  testDir: "tests",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  // A flaky test is a bug: no retries.
  retries: 0,
  reporter: process.env.CI ? [["github"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: process.env.PIXORA_URL ?? "http://localhost:8081",
    trace: "retain-on-failure",
  },
  projects: [
    {
      name: "journeys",
      testMatch: [
        "login.spec.ts",
        "signup.spec.ts",
        "logout.spec.ts",
        "forgot-password.spec.ts",
      ],
    },
    {
      // Changes realm settings for its run, so it starts only after every journey is done.
      name: "reset-limits",
      testMatch: "reset-limits.spec.ts",
      dependencies: ["journeys"],
    },
    { name: "idle", testMatch: "idle.spec.ts" },
  ],
});
