import fs from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { chromium } from "playwright";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const captureDir = path.resolve(scriptDir, "..");
const artifactsDir = path.join(captureDir, "artifacts");
const networkPath = path.join(artifactsDir, "bilkom-network.json");
const domPath = path.join(artifactsDir, "bilkom-home.html");
const summaryPath = path.join(artifactsDir, "bilkom-dom-summary.json");
const screenshotPath = path.join(artifactsDir, "bilkom-home.png");

await fs.mkdir(artifactsDir, { recursive: true });

const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({
  locale: "pl-PL",
  timezoneId: "Europe/Warsaw"
});
const page = await context.newPage();

const captured = [];

page.on("response", async (response) => {
  try {
    const request = response.request();
    const url = request.url();

    if (!url.includes("bilkom.pl")) {
      return;
    }

    const contentType = response.headers()["content-type"] ?? "";
    const isInteresting = /json|html|javascript/.test(contentType) ||
      /stacje|podroz|koszyk|biletomat/.test(url);

    if (!isInteresting) {
      return;
    }

    let body = "";

    if (/json|html/.test(contentType)) {
      body = (await response.text()).slice(0, 200_000);
    }

    captured.push({
      url,
      method: request.method(),
      status: response.status(),
      requestHeaders: await request.allHeaders(),
      requestPostData: request.postData() ?? null,
      responseHeaders: response.headers(),
      body
    });
  } catch (error) {
    captured.push({
      url: response.url(),
      method: response.request().method(),
      status: response.status(),
      error: error instanceof Error ? error.message : String(error)
    });
  }
});

await page.goto("https://bilkom.pl", { waitUntil: "networkidle", timeout: 60_000 });
await page.screenshot({ path: screenshotPath, fullPage: true });

const html = await page.content();
await fs.writeFile(domPath, html, "utf8");

const summary = await page.evaluate(() => {
  const describe = (element) => ({
    tag: element.tagName.toLowerCase(),
    id: element.id || null,
    name: element.getAttribute("name"),
    type: element.getAttribute("type"),
    placeholder: element.getAttribute("placeholder"),
    value: element.getAttribute("value"),
    text: (element.textContent || "").trim().replace(/\s+/g, " ").slice(0, 120),
    ariaLabel: element.getAttribute("aria-label"),
    classes: element.className || null
  });

  return {
    title: document.title,
    forms: Array.from(document.querySelectorAll("form")).map(describe),
    inputs: Array.from(document.querySelectorAll("input, textarea, select")).map(describe),
    buttons: Array.from(document.querySelectorAll("button, input[type=button], input[type=submit], a.btn")).map(describe),
    hints: Array.from(document.querySelectorAll("[data-testid], [data-role], [role=button]")).slice(0, 80).map(describe)
  };
});

await fs.writeFile(summaryPath, JSON.stringify(summary, null, 2), "utf8");
await fs.writeFile(networkPath, JSON.stringify(captured, null, 2), "utf8");

await browser.close();

console.log(JSON.stringify({
  screenshotPath,
  domPath,
  summaryPath,
  networkPath,
  capturedResponses: captured.length
}, null, 2));
