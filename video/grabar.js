// Graba el recorrido de ARM Taller (Taller Demo) y arma el MP4.
//
// Uso: node grabar.js <sesion.json> <carpeta-de-cuadros> <salida.mp4> [--ensayo]
//      NODE_PATH -> carpeta con playwright y ffmpeg-static.
//
// --ensayo no crea presupuesto, OT ni venta: solo revisa que todo se vea.
//
// El video no se captura en tiempo real: cada cuadro es una foto de la
// pantalla con la duración que se le asigna, así sale nítido y parejo.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { chromium } = require('playwright');
const ffmpeg = require('ffmpeg-static');

const BASE = 'https://www.taller.armsistemas.cl';
const [, , sesionPath, carpeta, salida] = process.argv;
const ENSAYO = process.argv.includes('--ensayo');

// Datos personales de registros de prueba que no deben salir en el video
const OCULTAR = [['Victor Pereira', 'Cliente Demo'], ['CYBX30', 'DEMO30']];

const CLIENTE = {
    rut: '191112229', nombre: 'Marcela Fuentes Ríos', tel: '+56 9 5555 1234', email: 'marcela@correo.cl',
    patente: 'PRTV42', marca: 'Toyota', modelo: 'Yaris', anio: '2019', color: 'Rojo', km: '58200',
    motivo: 'Ruido al frenar y vibración en el volante',
    diagnostico: 'Pastillas delanteras gastadas y discos con alabeo.',
};

const cuadros = [];
const escenas = [];
let page, n = 0, cursor = { x: 1000, y: 560 };

const espera = (ms) => page.waitForTimeout(ms);
const red = async (ms = 900) => { await page.waitForLoadState('networkidle').catch(() => {}); await espera(ms); };

async function foto(dur) {
    const archivo = `c${String(++n).padStart(5, '0')}.jpg`;
    await page.screenshot({ path: path.join(carpeta, archivo), type: 'jpeg', quality: 93 });
    cuadros.push({ archivo, dur });
}

// ── Capa sobre la página: cursor, subtítulo, fundido y datos ocultos ──
function capa(ocultar) {
    const Z = 2147483647;
    const nodo = (id, css, html = '') => {
        let el = document.getElementById(id);
        if (!el) {
            el = document.createElement('div');
            el.id = id;
            el.style.cssText = css;
            el.innerHTML = html;
            document.documentElement.appendChild(el);
        }
        return el;
    };
    window.__v = {
        cursor(x, y) {
            const c = nodo('__cur', `position:fixed;left:0;top:0;z-index:${Z};pointer-events:none;width:26px;height:26px`,
                '<svg viewBox="0 0 24 24" width="26" height="26"><path d="M4 2l15 11.5-6.8.9 3.9 7-3.1 1.6-3.8-7.1L4 21z" fill="#fff" stroke="#111" stroke-width="1.4"/></svg>');
            c.style.transform = `translate(${x - 4}px,${y - 2}px)`;
        },
        onda(x, y, r, a) {
            const o = nodo('__onda', `position:fixed;z-index:${Z - 1};pointer-events:none;border-radius:50%;border:3px solid #60a5fa`);
            Object.assign(o.style, { left: `${x - r}px`, top: `${y - r}px`, width: `${2 * r}px`, height: `${2 * r}px`, opacity: a });
        },
        texto(t, arriba) {
            const s = nodo('__sub', `position:fixed;left:50%;transform:translateX(-50%);z-index:${Z - 2};pointer-events:none;
                max-width:980px;width:max-content;text-align:center;font:600 24px/1.35 'Segoe UI',sans-serif;color:#fff;
                background:rgba(8,12,24,.93);border:1px solid #3b82f6;border-radius:14px;padding:12px 26px;
                box-shadow:0 10px 30px rgba(0,0,0,.5)`);
            s.textContent = t || '';
            s.style.display = t ? 'block' : 'none';
            s.style.top = arriba ? '14px' : 'auto';
            s.style.bottom = arriba ? 'auto' : '22px';
        },
        fundido(a) {
            const f = nodo('__fun', `position:fixed;inset:0;background:#080c18;z-index:${Z - 3};pointer-events:none`);
            f.style.opacity = a;
        },
    };
    const limpiar = (t) => {
        let v = t.nodeValue;
        for (const [de, a] of ocultar) if (v.includes(de)) v = v.split(de).join(a);
        if (v !== t.nodeValue) t.nodeValue = v;
    };
    const barrer = (raiz) => {
        if (raiz.nodeType === 3) return limpiar(raiz);
        const w = document.createTreeWalker(raiz, NodeFilter.SHOW_TEXT);
        while (w.nextNode()) limpiar(w.currentNode);
    };
    new MutationObserver((ms) => ms.forEach((m) => {
        if (m.type === 'characterData') limpiar(m.target);
        m.addedNodes.forEach(barrer);
    })).observe(document, { subtree: true, childList: true, characterData: true });
}

const texto = (t, arriba = false) => page.evaluate(([t, a]) => window.__v.texto(t, a), [t, arriba]);

async function fundido(de, a) {
    for (let i = 1; i <= 6; i++) {
        await page.evaluate((o) => window.__v.fundido(o), de + (a - de) * i / 6);
        await foto(0.05);
    }
}
const oscurecer = () => fundido(0, 1);
const aclarar = () => fundido(1, 0);

async function mover(x, y, pasos = 12) {
    const x0 = cursor.x, y0 = cursor.y;
    for (let i = 1; i <= pasos; i++) {
        const k = i / pasos, s = k * k * (3 - 2 * k);
        const px = x0 + (x - x0) * s, py = y0 + (y - y0) * s;
        await page.mouse.move(px, py);
        await page.evaluate(([x, y]) => window.__v.cursor(x, y), [px, py]).catch(() => {});
        await foto(0.04);
    }
    cursor = { x, y };
}

async function apuntar(loc) {
    await loc.waitFor({ state: 'visible', timeout: 15000 });
    await loc.scrollIntoViewIfNeeded();
    const b = await loc.boundingBox();
    await mover(b.x + Math.min(b.width / 2, 160), b.y + b.height / 2);
}

async function clic(loc, despues = 0.3) {
    await apuntar(loc);
    for (const [r, a] of [[8, 1], [16, 0.7], [24, 0.35]]) {
        await page.evaluate(([x, y, r, a]) => window.__v.onda(x, y, r, a), [cursor.x, cursor.y, r, a]);
        await foto(0.05);
    }
    await page.evaluate(() => window.__v.onda(0, 0, 0, 0));
    await loc.click();
    await espera(350);
    await foto(despues);
}

async function escribir(loc, valor, paso = 2) {
    await apuntar(loc);
    await loc.click();
    await loc.fill('');
    for (let i = 0; i < valor.length; i += paso) {
        await loc.pressSequentially(valor.slice(i, i + paso));
        await foto(0.06);
    }
    await foto(0.2);
}

async function elegir(loc, valor) {
    await apuntar(loc);
    await loc.selectOption(valor);
    await espera(200);
    await foto(0.5);
}

async function rueda(dy, pasos = 24, x = 700, y = 420) {
    await page.mouse.move(x, y);
    for (let i = 0; i < pasos; i++) {
        await page.mouse.wheel(0, dy / pasos);
        await espera(45);
        await foto(0.045);
    }
    await page.mouse.move(cursor.x, cursor.y);
}

async function panel(nombre, subtitulo) {
    await clic(page.locator(`.nav-item[data-panel="panel-${nombre}"]`), 0.1);
    await texto(subtitulo);
    await red();
}

async function escena(nombre, fn) {
    escenas.push({ nombre, desde: cuadros.reduce((s, c) => s + c.dur, 0) });
    console.log('escena:', nombre);
    await fn();
}

// ── Portada y cierre ──────────────────────────────────────────────────
const ICONO = 'data:image/png;base64,' + fs.readFileSync(path.join(__dirname, '..', 'icons', 'icon-512.png')).toString('base64');

async function tarjeta(titulo, bajada, pie, seg) {
    await page.setContent(`<body style="margin:0;height:100vh;display:flex;flex-direction:column;align-items:center;
        justify-content:center;background:radial-gradient(circle at 75% 25%,#1e3a5f,#080c18 70%);
        font-family:'Segoe UI',sans-serif;color:#fff;text-align:center">
        <img src="${ICONO}" style="width:128px;height:128px;border-radius:28px;box-shadow:0 18px 50px rgba(59,130,246,.4)">
        <h1 style="font-size:76px;margin:28px 0 6px">${titulo}</h1>
        <p style="font-size:30px;margin:0;color:#93c5fd">${bajada}</p>
        <p style="font-size:22px;margin:34px 0 0;color:#cbd5e1">${pie}</p></body>`);
    await foto(seg);
}

(async () => {
    fs.rmSync(carpeta, { recursive: true, force: true });
    fs.mkdirSync(carpeta, { recursive: true });
    const estado = JSON.parse(fs.readFileSync(sesionPath, 'utf8'));
    const browser = await chromium.launch({ channel: 'msedge' });
    const opciones = { viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1.5, locale: 'es-CL', timezoneId: 'America/Santiago' };

    // Login sin sesión (solo para mostrar la pantalla)
    const limpio = await browser.newContext(opciones);
    const ctx = await browser.newContext(opciones);
    await ctx.addInitScript(capa, OCULTAR);
    await limpio.addInitScript(capa, OCULTAR);
    await ctx.addInitScript((e) => {
        if (location.hostname !== 'www.taller.armsistemas.cl') return;
        for (const [k, v] of Object.entries(e.local)) if (localStorage.getItem(k) === null) localStorage.setItem(k, v);
        for (const [k, v] of Object.entries(e.session)) if (sessionStorage.getItem(k) === null) sessionStorage.setItem(k, v);
        // Ninguna ventana externa (WhatsApp) se abre de verdad: solo se anota el enlace
        window.open = (u) => { window.__wa = u; return {}; };
    }, estado);

    const app = await ctx.newPage();
    const login = await limpio.newPage();
    for (const p of [app, login]) {
        p.on('dialog', (d) => d.accept());
        p.on('pageerror', (e) => console.log('error de página:', e.message));
    }

    page = app;
    await escena('portada', () => tarjeta('ARM Taller', 'El sistema para tu taller mecánico y lubricentro',
        'Presupuestos · Órdenes de trabajo · Ventas · Inventario · Agenda', 3.8));

    page = login;
    await escena('ingreso', async () => {
        await page.goto(BASE + '/login.html', { waitUntil: 'networkidle' });
        await texto('Entra desde tu computador, tablet o celular', true);
        await foto(3);
    });

    page = app;
    await escena('panel de control', async () => {
        await page.goto(BASE + '/app.html', { waitUntil: 'networkidle' });
        await page.evaluate(() => window.__v.fundido(1));
        await red(1500);
        await texto('Panel de control: así va tu taller en los últimos 30 días');
        await aclarar();
        await foto(4.5);
        await rueda(560);
        await texto('Ingresos día a día, órdenes y ventas de mostrador');
        await foto(3.5);
        await rueda(600);
        await texto('Lo que más se vende, lo que no se mueve y lo que falta reponer');
        await foto(4);
        await rueda(700);
        await foto(2.5);
    });

    await escena('agenda', async () => {
        await rueda(-2600, 14);
        await panel('agenda', 'Agenda: cada hora en su bahía y la ocupación del día');
        await foto(3);
        await rueda(210, 14);
        await foto(2.5);
    });

    let enlace = null;
    await escena('presupuesto', async () => {
        await panel('presupuestos', 'Presupuestos: cuánto está en juego y cuánto se aprueba');
        await foto(3.5);

        if (!ENSAYO) {
            await clic(page.locator('#prs-nuevo'));
        } else {
            await clic(page.locator('#prs-nuevo'));
        }
        await texto('Al cotizar quedan guardados el cliente y su vehículo', true);
        const f = (id) => page.locator('#prs-f-' + id);
        await escribir(f('rut'), CLIENTE.rut);
        await escribir(f('nombre'), CLIENTE.nombre, 3);
        await escribir(f('tel'), CLIENTE.tel, 3);
        await escribir(f('pat'), CLIENTE.patente);
        await escribir(f('marca'), CLIENTE.marca);
        await escribir(f('modelo'), CLIENTE.modelo);
        await escribir(f('anio'), CLIENTE.anio);
        await escribir(f('km'), CLIENTE.km);
        await escribir(f('motivo'), CLIENTE.motivo, 4);
        await escribir(f('diagnostico'), CLIENTE.diagnostico, 5);

        if (ENSAYO) {
            await apuntar(page.locator('#prs-f-crear'));
            await foto(1);
            await page.evaluate(() => cerrarModal());
            await page.locator('#prs-lista tbody tr', { hasText: 'enviado' }).first().locator('.prs-abrir').click();
        } else {
            await clic(page.locator('#prs-f-crear'), 0.2);
        }
        await page.locator('#prs-i-repuesto').waitFor({ timeout: 20000 });
        await red(1200);
        await texto('Agrega repuestos y mano de obra: ves tu margen al instante', true);
        await foto(1.5);

        if (!ENSAYO) {
            for (const codigo of ['PAS-DEL-TOY', 'DIS-DEL']) {
                await elegir(page.locator('#prs-i-repuesto'), codigo);
                await clic(page.locator('#prs-i-agregar'), 0.2);
                await red(500);
                await foto(0.6);
            }
            await elegir(page.locator('#prs-i-tipo'), 'mano_obra');
            await escribir(page.locator('#prs-i-descripcion'), 'Mano de obra: cambio de discos y pastillas', 4);
            await escribir(page.locator('#prs-i-cantidad'), '2');
            await escribir(page.locator('#prs-i-precio'), '15000');
            await escribir(page.locator('#prs-i-costo'), '7000');
            await clic(page.locator('#prs-i-agregar'), 0.2);
            await red(500);
        }
        await apuntar(page.locator('#prs-totales'));
        await foto(3.5);

        await clic(page.locator('#prs-enviar'), 0.6);
        await texto('Envíalo por WhatsApp con un toque, con su enlace', true);
        await foto(3);
        if (!ENSAYO) {
            await clic(page.locator('#prs-e-wa'), 0.2);
            await red(1500);
            const wa = await page.evaluate(() => window.__wa || '');
            enlace = (decodeURIComponent(wa).match(/https?:\/\/\S*presupuesto\.html\?t=[0-9a-f]+/) || [])[0];
            if (!enlace) throw new Error('no se obtuvo el enlace del presupuesto');
        } else {
            enlace = await page.evaluate(async () => {
                const { data } = await db.from('taller_presupuestos').select('token_publico')
                    .eq('empresa_id', window.appData.usuario.empresa_id).eq('estado', 'enviado')
                    .order('numero', { ascending: false }).limit(1);
                return `${location.origin}/presupuesto.html?t=${data[0].token_publico}`;
            });
        }
        await oscurecer();
    });

    await escena('el cliente firma', async () => {
        await page.goto(BASE + '/offline.html', { waitUntil: 'networkidle' });
        await page.evaluate((url) => {
            document.head.innerHTML = '';
            document.body.innerHTML = `
              <div style="position:fixed;inset:0;background:radial-gradient(circle at 30% 30%,#1e3a5f,#080c18 70%);
                          font-family:'Segoe UI',sans-serif;color:#fff">
                <div style="position:absolute;left:90px;top:190px;width:600px">
                  <div style="font-size:20px;color:#93c5fd;font-weight:700;letter-spacing:.1em">EN EL CELULAR DE TU CLIENTE</div>
                  <h1 id="titular" style="font-size:52px;line-height:1.15;margin:18px 0">Revisa el detalle y el total</h1>
                  <p id="bajada" style="font-size:24px;color:#cbd5e1;line-height:1.5">Abre el enlace, sin instalar nada ni crear cuenta.</p>
                </div>
                <div style="position:absolute;right:170px;top:12px;width:376px;height:696px;border-radius:46px;background:#000;
                            border:2px solid #475569;box-shadow:0 30px 80px rgba(0,0,0,.6)">
                  <iframe id="cel" src="${url}" style="position:absolute;left:11px;top:20px;width:354px;height:656px;border:0;
                          border-radius:28px;background:#fff"></iframe>
                </div>
              </div>`;
            window.__v.fundido(1);
        }, enlace);
        const cel = page.frameLocator('#cel');
        await cel.locator('#pg-aprobar').waitFor({ timeout: 20000 });
        await red(1500);
        await texto('');
        await aclarar();
        await foto(2.5);

        const titular = (a, b) => page.evaluate(([a, b]) => {
            document.getElementById('titular').textContent = a;
            document.getElementById('bajada').textContent = b;
        }, [a, b]);

        await rueda(520, 22, 920, 400);
        await foto(1);
        await rueda(900, 22, 920, 400);
        await titular('Aprueba y firma en línea', 'Queda registrado quién autorizó, cuándo y con su firma.');
        await clic(cel.locator('#pg-aprobar'), 0.3);
        await espera(900);
        await cel.locator('#pg-firma').scrollIntoViewIfNeeded();
        await foto(0.8);

        const b = await cel.locator('#pg-firma').boundingBox();
        await mover(b.x + 30, b.y + b.height * 0.6);
        await page.mouse.down();
        for (let i = 1; i <= 96; i++) {
            const t = i / 96;
            const giro = t * Math.PI * 12;
            const alto = b.height * (t < 0.18 ? 0.3 : 0.14 + 0.06 * Math.sin(t * 9));
            const x = b.x + 40 + t * (b.width - 100) - 13 * Math.sin(giro);
            const y = b.y + b.height * 0.55 - alto * (1 - Math.cos(giro)) / 2 + 6 * Math.sin(t * 4);
            await page.mouse.move(x, y);
            await page.evaluate(([x, y]) => window.__v.cursor(x, y), [x, y]);
            cursor = { x, y };
            if (i % 3 === 0) await foto(0.05);
        }
        await page.mouse.up();
        await foto(1.2);

        if (ENSAYO) {
            await apuntar(cel.locator('#pg-aprobar'));
            await foto(1);
        } else {
            await clic(cel.locator('#pg-aprobar'), 0.2);
            await cel.locator('.pg-aviso.ok').waitFor({ timeout: 20000 });
            await titular('¡Listo! Tu taller ya fue avisado', 'La orden de trabajo se crea sola y se descuenta el stock.');
            await espera(1500);
            await foto(4);
        }
        await oscurecer();
    });

    await escena('orden de trabajo', async () => {
        await page.goto(BASE + '/app.html', { waitUntil: 'networkidle' });
        await page.evaluate(() => window.__v.fundido(1));
        await red(1200);
        await page.locator('.nav-item[data-panel="panel-ordenes"]').click();
        await red(1200);
        await texto('Órdenes de trabajo: qué está en el taller y en qué estado');
        await aclarar();
        await foto(3.5);
        const fila = ENSAYO ? page.locator('#ot-lista tbody tr').first()
                            : page.locator('#ot-lista tbody tr', { hasText: CLIENTE.patente }).first();
        await clic(fila.locator('.ot-abrir'), 0.2);
        await red(1500);
        await texto('Cada orden guarda diagnóstico, repuestos, mano de obra y avisos al cliente', true);
        await foto(3);
        await rueda(520, 24, 640, 400);
        await foto(2.5);
        await page.evaluate(() => cerrarModal());
        await foto(0.3);
    });

    await escena('venta de mostrador', async () => {
        await panel('ventas', 'Venta de mostrador: toca el producto y cobra');
        await foto(2);
        const buscar = page.locator('#ven-buscar');
        for (const [palabra, codigos] of [['aceite 10w40', ['ACE-10W40', 'ACE-10W40']],
                                          ['filtro de aceite', ['FIL-001']], ['limpia', ['LIQ-LIMP']]]) {
            await escribir(buscar, palabra, 3);
            for (const codigo of codigos) await clic(page.locator(`.tll-card[data-codigo="${codigo}"]`), 0.45);
        }
        await buscar.fill('');
        await elegir(page.locator('#ven-medio'), 'debito');
        await foto(1);
        if (ENSAYO) {
            await apuntar(page.locator('#ven-cobrar'));
            await foto(1);
        } else {
            await texto('Venta de mostrador: toca el producto y cobra', true);
            await clic(page.locator('#ven-cobrar'), 0.3);
            await red(1500);
            await texto('El stock y la caja se actualizan solos', true);
            await foto(3.5);
        }
    });

    await escena('inventario y caja', async () => {
        await rueda(-2000, 8);
        await panel('inventario', 'Inventario: stock, ubicación y alertas de reposición');
        await foto(3);
        await rueda(500, 20);
        await foto(1.5);
        await rueda(-900, 8);
        await panel('caja', 'Caja: cada peso del día, cuadrado');
        await foto(4);
        await oscurecer();
    });

    await escena('cierre', () => tarjeta('ARM Taller', 'Ordena tu taller y no pierdas ni un presupuesto',
        'www.taller.armsistemas.cl', 4.5));

    await browser.close();

    // ── Montaje ────────────────────────────────────────────────────
    const lista = cuadros.map((c) => `file '${c.archivo}'\nduration ${c.dur.toFixed(3)}`).join('\n')
        + `\nfile '${cuadros[cuadros.length - 1].archivo}'\n`;
    fs.writeFileSync(path.join(carpeta, 'lista.txt'), lista);
    execFileSync(ffmpeg, ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', 'lista.txt',
        '-vf', 'fps=30,scale=1920:1080:flags=lanczos,format=yuv420p', '-c:v', 'libx264', '-preset', 'medium',
        '-crf', '20', '-movflags', '+faststart', path.resolve(salida)], { cwd: carpeta, stdio: 'inherit' });

    const total = cuadros.reduce((s, c) => s + c.dur, 0);
    fs.writeFileSync(path.join(carpeta, 'escenas.json'), JSON.stringify(escenas, null, 1));
    console.log(`listo: ${salida} · ${total.toFixed(0)} s · ${cuadros.length} cuadros`);
    for (const e of escenas) console.log(`  ${e.desde.toFixed(1)} s  ${e.nombre}`);
})().catch(async (e) => {
    console.error('falló:', e.message.split('\n').slice(0, 6).join('\n'));
    try { await page.screenshot({ path: path.join(carpeta, 'error.jpg'), type: 'jpeg' }); } catch {}
    process.exit(1);
});
