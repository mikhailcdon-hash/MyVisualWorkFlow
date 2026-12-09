// Renders build/icon.png (1024×1024) from an SVG; electron-builder turns it into the Mac .icns.
import { chromium } from 'playwright-core';
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
<defs>
 <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2a3140"/><stop offset="1" stop-color="#14171c"/></linearGradient>
 <linearGradient id="a" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#8fc0ff"/><stop offset="1" stop-color="#4f8fe8"/></linearGradient>
 <linearGradient id="b" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#3f7ad6"/><stop offset="1" stop-color="#2a5bb0"/></linearGradient>
 <linearGradient id="c" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#2b5fb8"/><stop offset="1" stop-color="#1b3f80"/></linearGradient>
</defs>
<rect x="100" y="100" width="824" height="824" rx="185" fill="url(#bg)"/>
<rect x="100.5" y="100.5" width="823" height="823" rx="185" fill="none" stroke="#ffffff" stroke-opacity=".08" stroke-width="3"/>
<g transform="translate(512 520)">
 <polygon points="0,-300 260,-150 0,0 -260,-150" fill="url(#a)"/>
 <polygon points="-260,-150 0,0 0,300 -260,150" fill="url(#b)"/>
 <polygon points="260,-150 0,0 0,300 260,150" fill="url(#c)"/>
 <polyline points="-260,-150 0,0 260,-150 M0,0 0,300" fill="none" stroke="#cfe3ff" stroke-opacity=".35" stroke-width="6"/>
 <path d="M -150 -66 L 0 20 L 150 -66" fill="none" stroke="#ffffff" stroke-opacity=".0"/>
</g>
</svg>`;
const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });
const page = await browser.newPage({ viewport: { width: 1024, height: 1024 } });
await page.setContent(`<html><body style="margin:0;background:transparent">${svg}</body></html>`);
await page.screenshot({ path: process.argv[2] || 'build/icon.png', omitBackground: true });
await browser.close();
