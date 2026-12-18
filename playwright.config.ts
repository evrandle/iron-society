import { defineConfig,devices } from "@playwright/test";
const baseURL=process.env.IRON_TEST_URL??"http://localhost:3100";
export default defineConfig({
  testDir:"./tests",testMatch:"**/*.spec.ts",workers:1,reporter:"list",
  use:{...devices["Desktop Chrome"],baseURL,trace:"retain-on-failure"},
  webServer:process.env.IRON_TEST_URL?undefined:{command:"npm run start -- --port 3100",url:baseURL,reuseExistingServer:!process.env.CI}
});
