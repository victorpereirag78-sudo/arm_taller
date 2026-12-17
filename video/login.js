// Abre Edge para que TÚ inicies sesión en Taller Demo y guarda la sesión
// en un archivo temporal, para que grabar.js pueda recorrer la app.
// Uso: node login.js <ruta-del-archivo-de-sesion>   (NODE_PATH -> playwright)
const fs = require('fs');
const { chromium } = require('playwright');

const BASE = 'https://www.taller.armsistemas.cl';
const DEMO = '182f1cda-ea50-41eb-a01e-df49b869ef92';
const salida = process.argv[2];

(async () => {
    const browser = await chromium.launch({ channel: 'msedge', headless: false, args: ['--start-maximized'] });
    const page = await (await browser.newContext({ viewport: null })).newPage();
    await page.goto(BASE + '/login.html');
    await page.bringToFront();
    console.log('Ventana abierta: esperando que inicies sesión en Taller Demo…');

    await page.waitForFunction(
        () => /app/.test(location.pathname)
            && (sessionStorage.getItem('tll_session') || localStorage.getItem('tll_session')),
        null, { timeout: 60 * 60 * 1000, polling: 1000 });
    await page.waitForTimeout(3000);

    const estado = await page.evaluate(() => ({
        session: Object.fromEntries(Object.entries(sessionStorage)),
        local: Object.fromEntries(Object.entries(localStorage)),
    }));
    const sesion = JSON.parse(estado.session.tll_session || estado.local.tll_session);
    if (sesion.empresa_id !== DEMO) {
        console.log('Esa cuenta NO es Taller Demo: no guardo nada ni grabo datos de otro taller.');
        await browser.close();
        process.exit(2);
    }
    fs.writeFileSync(salida, JSON.stringify(estado));
    console.log('Sesión de Taller Demo lista.');
    await browser.close();
})().catch(e => { console.error('No se completó el ingreso:', e.message.split('\n')[0]); process.exit(1); });
