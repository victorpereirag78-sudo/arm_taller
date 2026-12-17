// Recorre la app sin modificar nada y saca una foto por pantalla, para
// revisar el guion antes de grabar.
// Uso: node explorar.js <sesion.json> <carpeta-salida>
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const BASE = 'https://www.taller.armsistemas.cl';
const [, , sesionPath, salida] = process.argv;

(async () => {
    fs.mkdirSync(salida, { recursive: true });
    const estado = JSON.parse(fs.readFileSync(sesionPath, 'utf8'));
    const browser = await chromium.launch({ channel: 'msedge' });
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, locale: 'es-CL', timezoneId: 'America/Santiago' });
    await ctx.addInitScript((e) => {
        if (location.hostname !== 'www.taller.armsistemas.cl') return;
        for (const [k, v] of Object.entries(e.local)) if (localStorage.getItem(k) === null) localStorage.setItem(k, v);
        for (const [k, v] of Object.entries(e.session)) if (sessionStorage.getItem(k) === null) sessionStorage.setItem(k, v);
    }, estado);
    const page = await ctx.newPage();
    page.on('pageerror', e => console.log('error de página:', e.message));
    await page.goto(BASE + '/app.html', { waitUntil: 'networkidle' });
    console.log('url:', page.url());
    console.log('paneles:', (await page.$$eval('.nav-item', n => n.map(x => x.dataset.panel))).join(' '));

    for (const p of ['dashboard', 'agenda', 'presupuestos', 'ordenes', 'ventas', 'inventario', 'caja', 'reportes']) {
        const btn = page.locator(`.nav-item[data-panel="panel-${p}"]`);
        if (!await btn.count()) { console.log('sin panel', p); continue; }
        await btn.click();
        await page.waitForLoadState('networkidle');
        await page.waitForTimeout(1500);
        await page.screenshot({ path: path.join(salida, p + '.png') });
        const alto = await page.evaluate(() => {
            const els = [document.scrollingElement, ...document.querySelectorAll('.app-main, .panel-area, .panel.active, .panel.active .panel-body')];
            const s = els.find(el => el && el.scrollHeight > el.clientHeight + 20 && /(auto|scroll)/.test(getComputedStyle(el).overflowY))
                || document.scrollingElement;
            return `${s.tagName}.${s.className} ${s.scrollHeight}/${s.clientHeight}`;
        });
        console.log(p, 'scroll:', alto);
        if (p === 'dashboard') {
            await page.mouse.move(700, 400);
            for (let i = 1; i <= 3; i++) {
                await page.mouse.wheel(0, 620);
                await page.waitForTimeout(600);
                await page.screenshot({ path: path.join(salida, `dashboard-${i}.png`) });
            }
        }
    }
    await browser.close();
})().catch(e => { console.error(e.message); process.exit(1); });
