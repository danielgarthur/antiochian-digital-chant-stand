import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "@playwright/test";

test.use({ viewport: { width: 852, height: 393 }, hasTouch: true, isMobile: true });

const pdfjsAssets = ["pdf.legacy.min.mjs", "pdf.worker.legacy.min.mjs"];
const havePdfjs = pdfjsAssets.every((asset) => existsSync(resolve(__dirname, "../../docs/vendor/pdfjs", asset)));
const pdfPath = resolve(__dirname, "fixtures/reading-mode.pdf");

const layouts = [
  { name: "the reading mode menu", readingMode: false },
  { name: "the height breakpoint", viewport: { width: 852, height: 550 }, readingMode: false },
  { name: "portrait rotation", viewport: { width: 393, height: 852 }, readingMode: false },
  { name: "a width change within reading mode", viewport: { width: 600, height: 393 }, readingMode: true },
];

test.beforeEach(async ({ page }) => {
  test.skip(!havePdfjs, "The real-PDF tests require the PDF.js assets installed by the library build.");
  await page.route("**/data/music.json", (route) => route.fulfill({
    json: {
      services: [{
        date: "2026-09-16",
        type: "ORTHROS",
        label: "Orthros",
        url: "services/reading-mode.pdf",
        music: [{ title: "Test hymn", links: [{ setting: "Default", url: "pdfs/reading-mode.pdf" }] }],
      }],
    },
  }));
  await page.route("**/reading-mode.pdf", (route) => route.fulfill({
    path: pdfPath,
    contentType: "application/pdf",
  }));
  await page.goto("/?date=2026-09-16&service=ORTHROS&view=notes");
  await expect(page.locator("#notesPages canvas[data-state=rendered]")).toBeVisible();
});

function pdfWidth(pages) {
  return pages.locator(".pdf-page-shell").evaluate((shell) => shell.clientWidth);
}

function panTo(pages, fraction) {
  return pages.evaluate((element, target) => {
    element.scrollLeft = target * (element.scrollWidth - element.clientWidth);
    return new Promise(requestAnimationFrame);
  }, fraction);
}

function panError(pages, fraction) {
  return pages.evaluate(
    (element, target) => Math.abs(element.scrollLeft - target * (element.scrollWidth - element.clientWidth)),
    fraction,
  );
}

async function startPinch(page) {
  const client = await page.context().newCDPSession(page);
  const touch = (type, positions) => client.send("Input.dispatchTouchEvent", {
    type,
    touchPoints: positions.map((x, id) => ({ id, x, y: 210 })),
  });
  await touch("touchStart", [340, 460]);
  await touch("touchMove", [315, 485]);
  await touch("touchMove", [280, 520]);
  await touch("touchMove", [245, 555]);
  return () => touch("touchEnd", []);
}

async function zoomPdf(page, pages) {
  const initialWidth = await pdfWidth(pages);
  const endPinch = await startPinch(page);
  await endPinch();
  await expect.poll(() => pdfWidth(pages)).toBeGreaterThan(initialWidth * 1.4);
  return pdfWidth(pages);
}

for (const { name, viewport, readingMode } of layouts) {
  test(`preserves zoomed PDF pan through ${name} and back`, async ({ page }) => {
    const pages = page.locator("#notesPages");
    const readingWidth = await zoomPdf(page, pages);
    const showControls = page.getByRole("button", { name: "Show controls" });
    const options = page.getByRole("button", { name: "More options" });
    for (const fraction of [1, 0, 0.4]) {
      await panTo(pages, fraction);

      if (viewport) {
        await page.setViewportSize(viewport);
      } else {
        await showControls.click();
        await options.click();
        await page.getByRole("button", { name: "Exit reading mode" }).click();
      }
      await expect.poll(() => pdfWidth(pages)).not.toBe(readingWidth);
      if (readingMode) {
        await expect(showControls).toBeVisible();
      } else {
        await expect(showControls).toBeHidden();
      }
      expect(await panError(pages, fraction)).toBeLessThanOrEqual(1);

      if (viewport) {
        await page.setViewportSize({ width: 852, height: 393 });
      } else {
        await options.click();
        await page.getByRole("button", { name: "Enter reading mode" }).click();
      }
      await expect.poll(() => pdfWidth(pages)).toBe(readingWidth);
      await expect(showControls).toBeVisible();
      expect(await panError(pages, fraction)).toBeLessThanOrEqual(1);
    }
  });
}

test("a PDF hidden during rotation restores its pan when shown again", async ({ page }) => {
  const notes = page.locator("#notesPages");
  const initialWidth = await pdfWidth(notes);
  const landscapeWidth = await zoomPdf(page, notes);
  await panTo(notes, 1);

  await page.getByRole("button", { name: "Return to music" }).click();
  await expect(notes).toBeHidden();
  await expect(page.locator("#musicPages canvas[data-state=rendered]")).toBeVisible();
  await page.setViewportSize({ width: 393, height: 852 });
  const notesToggle = page.locator("#musicControls").getByRole("button", { name: "Show service notes" });
  await notesToggle.click();
  await expect(notes).toBeVisible();
  const restoredZoom = await notes.evaluate((element) => element.firstElementChild.clientWidth / element.clientWidth);
  expect(restoredZoom).toBeCloseTo(landscapeWidth / initialWidth, 2);
  expect(await panError(notes, 1)).toBeLessThanOrEqual(1);
});

test("rotating during a pinch keeps the last settled zoom and pan", async ({ page }) => {
  const pages = page.locator("#notesPages");
  const initialWidth = await pdfWidth(pages);
  const zoomedWidth = await zoomPdf(page, pages);
  await panTo(pages, 1);

  const endPinch = await startPinch(page);
  await expect(pages).toHaveClass(/pdf-pinch-preview/);
  await page.setViewportSize({ width: 393, height: 852 });
  await expect(pages).not.toHaveClass(/pdf-pinch-preview/);
  await endPinch();

  const restoredZoom = await pages.evaluate((element) => element.firstElementChild.clientWidth / element.clientWidth);
  expect(restoredZoom).toBeCloseTo(zoomedWidth / initialWidth, 2);
  expect(await panError(pages, 1)).toBeLessThanOrEqual(1);
});
