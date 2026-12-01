// Renders each docs/expo/poster-*.html to an A1 PDF (print) and a PNG preview.
//   node docs/expo/render.cjs
const { chromium } = require("playwright");
const fs = require("node:fs");
const path = require("node:path");
(async () => {
  const dir = __dirname;
  const browser = await chromium.launch();
  for (const f of fs.readdirSync(dir).filter((x) => /^poster-.*\.html$/.test(x))) {
    const page = await browser.newPage({ viewport: { width: 2245, height: 3179 } });
    await page.goto("file://" + path.join(dir, f));
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(300);
    const overflow = await page.evaluate(() => {
      const p = document.querySelector(".poster");
      return [...p.children].some((c) => c.getBoundingClientRect().bottom > p.getBoundingClientRect().bottom + 1) || p.scrollHeight > p.clientHeight + 1;
    });
    const base = f.replace(/\.html$/, "");
    await page.pdf({ path: path.join(dir, base + ".pdf"), width: "594mm", height: "841mm", printBackground: true, preferCSSPageSize: true });
    await page.screenshot({ path: path.join(dir, base + "-preview.png") });
    console.log(base, overflow ? "OVERFLOWS" : "fits");
    await page.close();
  }
  await browser.close();
})();
