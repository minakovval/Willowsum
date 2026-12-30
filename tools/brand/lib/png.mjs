// Draws an SVG to a PNG with the Playwright Chromium of the repository (loaded only when a PNG has to be drawn).

export async function renderPng(svg, size) {
  const { chromium } = await import('@playwright/test');
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: size, height: size } });
    const sized = svg.replace('<svg ', `<svg width="${size}" height="${size}" `);
    await page.setContent(`<style>html,body{margin:0;background:transparent}svg{display:block}</style>${sized}`);
    return await page.screenshot({ omitBackground: true });
  } finally {
    await browser.close();
  }
}
