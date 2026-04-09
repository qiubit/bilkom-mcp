import fs from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { chromium } from "playwright";

const searchParams = {
  fromStation: "Ostrołęka",
  fromStationId: "A=1@O=Ostrołęka@X=21617142@Y=53056133@U=51@L=5102624@B=1@p=1775733149@",
  toStation: "WARSZAWA-",
  toStationId: "A=1@O=WARSZAWA-@X=21001417@Y=52224729@U=51@L=5196003@B=1@p=1775733149@",
  date: "11/04/2026",
  time: "15:31",
  tripDate: "110420261531"
};

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const captureDir = path.resolve(scriptDir, "..");
const artifactsDir = path.join(captureDir, "artifacts");
const networkPath = path.join(artifactsDir, "bilkom-search-network.json");
const htmlPath = path.join(artifactsDir, "bilkom-search-results.html");
const summaryPath = path.join(artifactsDir, "bilkom-search-summary.json");

await fs.mkdir(artifactsDir, { recursive: true });

const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({
  locale: "pl-PL",
  timezoneId: "Europe/Warsaw"
});
const page = await context.newPage();

const captured = [];

page.on("response", async (response) => {
  const request = response.request();
  const url = request.url();

  if (!url.includes("bilkom.pl")) {
    return;
  }

  if (!/stacje\/szukaj|stacje\/podpowiedzi|podroz|podroz\/ceny|koszyk/.test(url)) {
    return;
  }

  const contentType = response.headers()["content-type"] ?? "";
  let body = "";

  try {
    if (/json|html/.test(contentType)) {
      body = (await response.text()).slice(0, 500_000);
    }
  } catch (error) {
    body = `[[body unavailable: ${error instanceof Error ? error.message : String(error)}]]`;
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
});

await page.goto("https://bilkom.pl", { waitUntil: "networkidle", timeout: 60_000 });

await page.evaluate((params) => {
  const setValue = (selector, value, { removeReadonly = false } = {}) => {
    const element = document.querySelector(selector);

    if (!(element instanceof HTMLInputElement)) {
      throw new Error(`Missing input: ${selector}`);
    }

    if (removeReadonly) {
      element.removeAttribute("readonly");
    }

    element.value = value;
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
  };

  setValue("#fromStation", params.fromStation);
  setValue("#fromStationInput", params.fromStationId);
  setValue("#toStation", params.toStation);
  setValue("#toStationInput", params.toStationId);
  setValue("#date", params.date, { removeReadonly: true });
  setValue("#time", params.time, { removeReadonly: true });
  setValue("#tripDate", params.tripDate);

  const bilkomAvailOnly = document.querySelector("#bilkomAvailOnly");
  if (bilkomAvailOnly instanceof HTMLInputElement && !bilkomAvailOnly.checked) {
    bilkomAvailOnly.click();
  }
}, searchParams);

await Promise.all([
  page.waitForURL(/\/podroz/, { timeout: 60_000 }),
  page.locator("#search-btn").click()
]);

await page.waitForLoadState("networkidle", { timeout: 60_000 });
await page.waitForTimeout(5_000);

const html = await page.content();
await fs.writeFile(htmlPath, html, "utf8");
await fs.writeFile(networkPath, JSON.stringify(captured, null, 2), "utf8");

const summary = await page.evaluate(() => {
  const rows = Array.from(document.querySelectorAll("tr, .trip, .trip-row, .result, .panel, .connection"));

  return {
    url: window.location.href,
    title: document.title,
    tripRowCountGuess: rows.length,
    visibleButtons: Array.from(document.querySelectorAll("button, a.btn")).map((element) => ({
      text: (element.textContent || "").trim().replace(/\s+/g, " ").slice(0, 120),
      id: element.id || null,
      classes: element.className || null
    })).slice(0, 60)
  };
});

await fs.writeFile(summaryPath, JSON.stringify(summary, null, 2), "utf8");
await browser.close();

console.log(JSON.stringify({
  networkPath,
  htmlPath,
  summaryPath,
  summary
}, null, 2));
