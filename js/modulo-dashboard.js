// ================================================================
// modulo-dashboard.js — Dashboard de ARM TALLER
// Todo sale de una sola llamada: fn_dashboard_taller (sql/52).
// Ventana: últimos 30 días (hora de Chile) contra los 30 anteriores.
// Mismo patrón IIFE que los demás módulos.
// ================================================================

const ModuloDashboard = (() => {

    // Paleta del gráfico (validada para el fondo oscuro de las tarjetas)
    const C_OT = '#3987e5';   // serie 1 · órdenes de trabajo
    const C_VT = '#d95926';   // serie 2 · mostrador

    const UNIDAD_CORTA = {
        litro: 'L', unidad: 'un.', juego: 'jgo.', par: 'par', set: 'set', kit: 'kit',
        bidon: 'bidón', galon: 'galón', caja: 'caja', bolsa: 'bolsa'
    };

    const CATEGORIA_LABEL = {
        lubricantes: 'Lubricantes', filtros: 'Filtros', frenos: 'Frenos', suspension: 'Suspensión',
        motor: 'Motor', electrico: 'Eléctrico', neumaticos: 'Neumáticos', otros: 'Otros',
        'sin categoría': 'Sin categoría'
    };

    const MAX_CIERRES_AVISO = 4;   // cierres que lista el aviso de pagos pendientes
    const SEMANAS_ATRAS = 3;       // cuántas semanas anteriores revisa el aviso de "semana sin cerrar"

    let _data = null;
    let _ordenes = [];
    // Aviso de pagos a técnicos (sql/58): cierres con pagos sin hacer + semanas que ya se pueden cerrar y no se han cerrado
    let _aviso = { pendientes: [], porCerrar: [] };
    let _modoTop = 'unidades';
    let _resizeT = null;
    let _iniciado = false;

    // ── Carga ─────────────────────────────────────────────────────
    async function init() {
        const cont = document.getElementById('contenido-dashboard');
        if (!cont) return;

        cont.innerHTML = `
            <div class="dsh-head">
                <div class="dsh-head-titulo" id="dsh-periodo">Resumen del taller</div>
                <button class="tll-btn tll-btn--ghost" id="dsh-refrescar" type="button">↻ Actualizar</button>
            </div>
            <div id="dsh-cuerpo"><div class="placeholder-text">Cargando indicadores…</div></div>`;

        document.getElementById('dsh-refrescar').addEventListener('click', _cargar);
        if (!_iniciado) {
            cont.addEventListener('click', _onClick);
            window.addEventListener('resize', () => {
                clearTimeout(_resizeT);
                _resizeT = setTimeout(_renderChart, 150);
            });
            _iniciado = true;
        }
        await _cargar();
    }

    async function _cargar() {
        const cuerpo = document.getElementById('dsh-cuerpo');
        const btn = document.getElementById('dsh-refrescar');
        if (btn) btn.disabled = true;
        try {
            const eid = window.appData.usuario.empresa_id;
            const [res, ots, aviso] = await Promise.all([
                db.rpc('fn_dashboard_taller', { p_empresa_id: eid }),
                db.from('taller_ordenes')
                  .select('numero, estado, motivo_ingreso, fecha_ingreso, taller_vehiculos(patente, marca, modelo), taller_clientes(nombre)')
                  .eq('empresa_id', eid)
                  .not('estado', 'in', '("entregada","anulada","rechazado")')
                  .order('fecha_ingreso', { ascending: false })
                  .limit(8),
                _traerAviso()
            ]);
            if (res.error) throw res.error;
            if (!res.data?.ok) throw new Error(res.data?.error || 'Sin datos');
            if (ots.error) console.error('[Dashboard] Órdenes:', ots.error);

            _data = res.data;
            _ordenes = ots.data || [];
            _aviso = aviso;
            _render();
        } catch (err) {
            console.error('[Dashboard]', err);
            const faltaSql = err?.code === 'PGRST202' || err?.code === '42883';
            cuerpo.innerHTML = `<div class="placeholder-text">${faltaSql
                ? 'Falta la función del dashboard. Ejecuta <strong>sql/52_dashboard_taller.sql</strong> en Supabase.'
                : 'No se pudieron cargar los indicadores. ' + esc(err?.message || '')}</div>`;
        } finally {
            if (btn) btn.disabled = false;
        }
    }

    // ── Render principal ──────────────────────────────────────────
    function _render() {
        const d = _data;
        const verPlata = _puede('panel-reportes') || _puede('panel-ventas') || _puede('panel-caja');
        const verInv   = _puede('panel-inventario');

        document.getElementById('dsh-periodo').innerHTML =
            `Últimos 30 días · <strong>${esc(_fechaCorta(d.desde))} – ${esc(_fechaCorta(d.hoy))}</strong>
             <span class="dsh-head-nota">comparado con los 30 días anteriores</span>`;

        const filas = [
            `<div id="dsh-aviso">${_avisoPagos()}</div>`,
            _kpis(verPlata, verInv),
            _fila('dsh-grid--21', [
                verPlata && _cardIngresos(),
                verInv && _cardEstrella()
            ]),
            verInv && _fila('dsh-grid--11', [_cardTop(verPlata), _cardSinVentas()]),
            _fila('dsh-grid--111', [
                verInv && _cardCriticos(),
                verPlata && verInv && _cardCategorias(),
                verPlata && _cardMecanicos()
            ]),
            _fila('dsh-grid--21', [_cardOrdenes(), _cardEstados()])
        ];

        document.getElementById('dsh-cuerpo').innerHTML = filas.filter(Boolean).join('');
        _renderChart();
    }

    function _fila(clase, cards) {
        const ok = cards.filter(Boolean);
        if (!ok.length) return '';
        const cls = ok.length === 1 ? 'dsh-grid--1' : (ok.length === 2 && clase === 'dsh-grid--111' ? 'dsh-grid--11' : clase);
        return `<div class="dsh-grid ${cls}">${ok.join('')}</div>`;
    }

    // ── Aviso: pagos pendientes a técnicos ────────────────────────
    // Lee los cierres semanales (sql/58) que aún tienen técnicos sin pagar. Solo lo
    // ve quien puede abrir el Resumen semanal (rol + módulo Control de movimientos);
    // sin sql/58 el dashboard sigue igual, sin el aviso.
    async function _traerPagosPendientes() {
        if (!_puede('panel-resumen-semanal')) return [];
        try {
            const { data, error } = await db.from('taller_cierres_semanales')
                .select('id, desde, hasta, pagos:taller_cierres_pagos!inner(id, tecnico_id, tecnico_nombre, total_pagar)')
                .eq('empresa_id', window.appData.usuario.empresa_id)
                .eq('estado', 'cerrado')
                .eq('pagos.estado_pago', 'pendiente')
                .gt('pagos.total_pagar', 0)        // un pago en $0 no es plata por pagar
                .order('desde', { ascending: true });  // el más atrasado primero
            if (error) throw error;
            return data || [];
        } catch (err) {
            console.warn('[Dashboard] Pagos pendientes no disponibles:', err.message);
            return [];
        }
    }

    // Semanas que ya se pueden cerrar (la semana termina hoy o antes) y no tienen cierre.
    // Revisa la semana en curso y SEMANAS_ATRAS anteriores, con el día de inicio que
    // configura el taller. Solo avisa si el taller ya usa cierres (tiene al menos uno):
    // quien nunca cerró una semana no tiene nada "atrasado". Una semana sin trabajos,
    // o sin comisión que pagar, no cuenta. La comisión es una estimación (fn_resumen_movimientos).
    async function _traerSemanasPorCerrar() {
        if (!_puede('panel-resumen-semanal') || typeof MovComun === 'undefined') return [];
        try {
            const eid = window.appData.usuario.empresa_id;
            const cfg = await MovComun.config();
            const hoy = MovComun.hoy();
            const actual = MovComun.rangoSemana(hoy, cfg.semana_inicio);

            const candidatas = [];
            for (let i = 0; i <= SEMANAS_ATRAS; i++) {
                const desde = MovComun.sumarDias(actual.desde, -7 * i);
                const hasta = MovComun.sumarDias(desde, 6);
                if (hasta <= hoy) candidatas.push({ desde, hasta });
            }
            if (!candidatas.length) return [];

            const [alguno, vigentes] = await Promise.all([
                db.from('taller_cierres_semanales').select('id').eq('empresa_id', eid).limit(1),
                db.from('taller_cierres_semanales').select('desde, hasta')
                  .eq('empresa_id', eid).eq('estado', 'cerrado')
                  .gte('hasta', candidatas[candidatas.length - 1].desde)
            ]);
            if (alguno.error) throw alguno.error;
            if (vigentes.error) throw vigentes.error;
            if (!alguno.data?.length) return [];

            const sinCierre = candidatas.filter(w =>
                !(vigentes.data || []).some(c => c.desde <= w.hasta && c.hasta >= w.desde));
            const resumenes = await Promise.all(sinCierre.map(w =>
                db.rpc('fn_resumen_movimientos', { p_empresa_id: eid, p_desde: w.desde, p_hasta: w.hasta })));

            return sinCierre.map((w, i) => {
                const r = resumenes[i];
                if (r.error || !r.data?.ok) return null;
                const comisiones = Number(r.data.comisiones) || 0;
                if (comisiones <= 0) return null;
                const tecnicos = (r.data.tecnicos || [])
                    .filter(t => Number(t.n) > 0)
                    .map(t => ({ nombre: t.nombre, comision: t.comision == null ? null : Number(t.comision) }))
                    .filter(t => t.comision == null || t.comision > 0);
                return { ...w, comisiones, tecnicos };
            }).filter(Boolean).sort((a, b) => (a.desde < b.desde ? -1 : 1));
        } catch (err) {
            console.warn('[Dashboard] Semanas por cerrar no disponibles:', err.message);
            return [];
        }
    }

    async function _traerAviso() {
        const [pendientes, porCerrar] = await Promise.all([_traerPagosPendientes(), _traerSemanasPorCerrar()]);
        return { pendientes, porCerrar };
    }

    /** Al volver al Dashboard (ya iniciado) se pone al día solo el aviso: se pudo pagar o cerrar en el Resumen semanal. */
    async function refrescarAviso() {
        if (!_data || !document.getElementById('dsh-aviso')) return;
        _aviso = await _traerAviso();
        const el = document.getElementById('dsh-aviso');
        if (el) el.innerHTML = _avisoPagos();
    }

    function _avisoPagos() {
        const { pendientes, porCerrar } = _aviso;
        if (!pendientes.length && !porCerrar.length) return '';

        const pagos = pendientes.flatMap(c => c.pagos);
        const totalPend = pagos.reduce((s, p) => s + (Number(p.total_pagar) || 0), 0);
        const totalEst = porCerrar.reduce((s, w) => s + w.comisiones, 0);
        const lista = pendientes.slice(0, MAX_CIERRES_AVISO);
        const resto = pendientes.length - lista.length;

        const partes = [];
        if (pagos.length) partes.push(`${_n(pagos.length)} ${pagos.length === 1 ? 'pago pendiente' : 'pagos pendientes'}`);
        if (porCerrar.length) partes.push(`${_n(porCerrar.length)} ${porCerrar.length === 1 ? 'semana por cerrar' : 'semanas por cerrar'}`);

        const bloquesCerrar = porCerrar.map(w => `
            <div class="dsh-aviso-cierre">
                <div class="dsh-aviso-cab">
                    <span>
                        <strong>Semana ${esc(_fechaCorta(w.desde))} – ${esc(_fechaCorta(w.hasta))}</strong>
                        <span class="dsh-aviso-edad">${w.hasta === _data.hoy ? 'termina hoy' : esc(_terminoHace(w.hasta))} · sin cerrar · comisiones estimadas</span>
                    </span>
                    <button type="button" class="dsh-link" data-cerrar="${esc(w.desde)}" data-hasta="${esc(w.hasta)}">Cerrar y pagar →</button>
                </div>
                <div class="dsh-aviso-pagos">${w.tecnicos.map(t => t.comision == null
                    ? `<span>${esc(t.nombre)} <em>sin % de comisión</em></span>`
                    : `<span>${esc(t.nombre)} <b>${fmtCLP(t.comision)}</b></span>`).join('')}
                </div>
            </div>`).join('');

        const bloques = lista.map(c => `
            <div class="dsh-aviso-cierre">
                <div class="dsh-aviso-cab">
                    <span>
                        <strong>Cierre ${esc(_fechaCorta(c.desde))} – ${esc(_fechaCorta(c.hasta))}</strong>
                        <span class="dsh-aviso-edad">${esc(_terminoHace(c.hasta))}</span>
                    </span>
                    <button type="button" class="dsh-link" data-cierre="${esc(c.id)}">Ver y pagar →</button>
                </div>
                <div class="dsh-aviso-pagos">${c.pagos.map(p => `
                    <span>${esc(p.tecnico_nombre)} <b>${fmtCLP(p.total_pagar)}</b></span>`).join('')}
                </div>
            </div>`).join('');

        return `
        <section class="dsh-aviso" aria-label="Pagos pendientes a técnicos">
            <div class="dsh-aviso-resumen">
                <div class="dsh-aviso-titulo">⚠ Pagos pendientes a técnicos</div>
                <div class="dsh-aviso-monto">${totalEst > 0 ? '≈ ' : ''}${fmtCLP(totalPend + totalEst)}</div>
                <div class="dsh-aviso-sub">${partes.join(' · ')}${totalEst > 0 ? ` <span>· incluye ${fmtCLP(totalEst)} estimados</span>` : ''}</div>
            </div>
            <div class="dsh-aviso-detalle">
                ${bloques}
                ${bloquesCerrar}
                ${resto > 0 ? `<div class="dsh-pie">Y ${_n(resto)} ${resto === 1 ? 'cierre más' : 'cierres más'} ·
                    ${_linkPanel('panel-resumen-semanal', 'Ver Resumen semanal →')}</div>` : ''}
            </div>
        </section>`;
    }

    /** "terminó hace 7 días", contado desde el fin del periodo hasta hoy (fecha de Chile que entrega el servidor). */
    function _terminoHace(hasta) {
        const n = Math.round((_fecha(_data.hoy) - _fecha(hasta)) / 86400000);
        if (isNaN(n) || n < 0) return '';
        if (n === 0) return 'terminó hoy';
        if (n === 1) return 'terminó ayer';
        return `terminó hace ${n} días`;
    }

    // ── Indicadores ───────────────────────────────────────────────
    function _kpis(verPlata, verInv) {
        const k = _data.kpi, inv = _data.inventario;
        const t = [];

        if (verPlata) {
            t.push(_kpi('Ingresos', fmtCLP(k.ingresos_30),
                `${_delta(k.ingresos_30, k.ingresos_prev)} <span>OT + mostrador</span>`));
            t.push(_kpi('OT entregadas', _n(k.ot_n30),
                `${_delta(k.ot_n30, k.ot_nprev)} <span>ticket ${fmtCLP(k.ticket_ot_30)}</span>`));
            t.push(_kpi('Ventas de mostrador', fmtCLP(k.vt_30),
                `${_delta(k.vt_30, k.vt_prev)} <span>${_n(k.vt_n30)} ventas</span>`));
            t.push(_kpi('Margen bruto', k.margen_30 == null ? '—' : _pct(k.margen_30),
                `${_deltaPts(k.margen_30, k.margen_prev)} <span>sobre costo de repuestos</span>`));
        } else {
            t.push(_kpi('OT entregadas', _n(k.ot_n30), `${_delta(k.ot_n30, k.ot_nprev)} <span>30 días</span>`));
            t.push(_kpi('Clientes atendidos', _n(k.clientes_30), `<span>con OT o compra en 30 días</span>`));
        }

        t.push(_kpi('Órdenes en curso', _n(k.ordenes_activas),
            `<span>${_n(k.ordenes_listas)} ${k.ordenes_listas == 1 ? 'lista' : 'listas'} para entregar</span>`));

        const hoyPartes = [];
        if (verPlata) hoyPartes.push(`${_n(k.vt_nhoy)} ${k.vt_nhoy == 1 ? 'venta' : 'ventas'}`);
        hoyPartes.push(`${_n(k.ot_hoy)} OT ${k.ot_hoy == 1 ? 'ingresada' : 'ingresadas'}`);
        hoyPartes.push(`${_n(k.citas_hoy)} ${k.citas_hoy == 1 ? 'cita' : 'citas'}`);
        t.push(_kpi('Hoy', verPlata ? fmtCLP(k.vt_hoy) : _n(k.ot_hoy), `<span>${hoyPartes.join(' · ')}</span>`));

        if (verInv) {
            t.push(_kpi('Valor del inventario', verPlata ? fmtCLP(inv.valor_costo) : _n(inv.productos),
                `<span>${_n(inv.productos)} productos · ${_n(inv.unidades)} unidades</span>`));
            t.push(_kpi('Stock crítico', _n(inv.criticos),
                `<span>${_n(inv.sin_venta_30)} sin ventas en 30 días</span>`,
                inv.criticos > 0 ? 'alerta' : ''));
        }
        return `<div class="tll-kpis dsh-kpis">${t.join('')}</div>`;
    }

    function _kpi(label, valor, sub, extra = '') {
        return `
        <div class="tll-kpi dsh-kpi ${extra}">
            <div class="dsh-kpi-label">${esc(label)}</div>
            <div class="tll-kpi-valor">${valor}</div>
            <div class="dsh-kpi-sub">${sub}</div>
        </div>`;
    }

    // ── Gráfico de ingresos diarios ───────────────────────────────
    function _cardIngresos() {
        const k = _data.kpi;
        return `
        <section class="dsh-card">
            <div class="dsh-card-head">
                <div>
                    <h3>Ingresos diarios</h3>
                    <div class="dsh-card-sub">OT entregadas y ventas de mostrador, por día</div>
                </div>
            </div>
            <div class="dsh-leyenda">
                <span><i style="background:${C_OT}"></i>Órdenes de trabajo <strong>${fmtCLP(k.ot_30)}</strong></span>
                <span><i style="background:${C_VT}"></i>Mostrador <strong>${fmtCLP(k.vt_30)}</strong></span>
            </div>
            <div class="dsh-chart" id="dsh-chart"></div>
        </section>`;
    }

    function _renderChart() {
        const box = document.getElementById('dsh-chart');
        if (!box || !_data || !box.offsetParent) return;

        const serie = _data.serie || [];
        box.innerHTML = '';   // medir el espacio libre de la tarjeta sin el gráfico anterior
        const W = Math.max(280, Math.floor(box.clientWidth));
        const H = W < 480 ? 190 : Math.max(220, Math.min(380, Math.floor(box.clientHeight)));
        const m = { t: 10, r: 6, b: 24, l: 50 };
        const iw = W - m.l - m.r, ih = H - m.t - m.b;
        const maxV = Math.max(1, ...serie.map(s => (+s.ot || 0) + (+s.vt || 0)));
        const esc_ = _escala(maxV);
        const band = iw / Math.max(1, serie.length);
        const bw = Math.max(3, Math.min(18, band * 0.62));
        const y = v => m.t + ih - (v / esc_.max) * ih;
        const base = m.t + ih;

        let g = '';
        for (let v = 0; v <= esc_.max + 1e-6; v += esc_.paso) {
            const yy = Math.round(y(v)) + 0.5;
            g += `<line x1="${m.l}" x2="${W - m.r}" y1="${yy}" y2="${yy}" stroke="${v === 0 ? 'rgba(168,184,232,0.35)' : 'rgba(168,184,232,0.09)'}"/>`;
            g += `<text x="${m.l - 8}" y="${yy + 3}" text-anchor="end">${_compacto(v)}</text>`;
        }

        const n = serie.length;
        serie.forEach((s, i) => {
            const cx = m.l + band * i + band / 2;
            const x = cx - bw / 2;
            const ot = +s.ot || 0, vt = +s.vt || 0;
            const hOt = (ot / esc_.max) * ih;
            const hVt = (vt / esc_.max) * ih;
            if (ot > 0) {
                g += vt > 0
                    ? `<rect x="${x}" y="${base - hOt}" width="${bw}" height="${hOt}" fill="${C_OT}"/>`
                    : `<path d="${_barra(x, base - hOt, bw, hOt)}" fill="${C_OT}"/>`;
            }
            if (vt > 0) {
                const gap = ot > 0 && hVt > 3 ? 2 : 0;
                g += `<path d="${_barra(x, base - hOt - hVt, bw, hVt - gap)}" fill="${C_VT}"/>`;
            }
            if ((n - 1 - i) % 7 === 0) {
                g += `<text x="${cx}" y="${H - 6}" text-anchor="middle">${esc(_fechaCorta(s.f))}</text>`;
            }
        });

        const total = (+_data.kpi.ot_30 || 0) + (+_data.kpi.vt_30 || 0);
        box.innerHTML = `
            <svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img"
                 aria-label="Ingresos diarios de los últimos 30 días, total ${esc(fmtCLP(total))}">
                <rect id="dsh-hover" x="0" y="${m.t}" width="${band}" height="${ih}" fill="rgba(255,255,255,0.05)" opacity="0"/>
                ${g}
            </svg>
            <div class="dsh-tip" id="dsh-tip"></div>`;

        const svg = box.querySelector('svg');
        const tip = box.querySelector('#dsh-tip');
        const hov = box.querySelector('#dsh-hover');

        const mostrar = (clientX) => {
            const r = svg.getBoundingClientRect();
            const px = clientX - r.left;
            const i = Math.floor((px - m.l) / band);
            if (i < 0 || i >= n) { ocultar(); return; }
            const s = serie[i];
            const ot = +s.ot || 0, vt = +s.vt || 0;
            hov.setAttribute('x', m.l + band * i);
            hov.setAttribute('width', band);
            hov.setAttribute('opacity', '1');
            tip.innerHTML = `
                <div class="dsh-tip-f">${esc(_fechaLarga(s.f))}</div>
                <div class="dsh-tip-fila"><span><i style="background:${C_OT}"></i>Órdenes</span><b>${fmtCLP(ot)}</b></div>
                <div class="dsh-tip-fila"><span><i style="background:${C_VT}"></i>Mostrador</span><b>${fmtCLP(vt)}</b></div>
                <div class="dsh-tip-fila dsh-tip-total"><span>Total</span><b>${fmtCLP(ot + vt)}</b></div>`;
            tip.classList.add('on');
            const cx = m.l + band * i + band / 2;
            const tw = tip.offsetWidth;
            let left = cx + 14;
            if (left + tw > W) left = cx - tw - 14;
            tip.style.left = Math.max(0, left) + 'px';
            tip.style.top = '6px';
        };
        const ocultar = () => { tip.classList.remove('on'); hov.setAttribute('opacity', '0'); };

        svg.addEventListener('mousemove', e => mostrar(e.clientX));
        svg.addEventListener('click', e => mostrar(e.clientX));
        svg.addEventListener('mouseleave', ocultar);
    }

    // Barra con las esquinas de arriba redondeadas (la base queda recta)
    function _barra(x, y, w, h) {
        if (h <= 0) return '';
        const r = Math.min(4, w / 2, h);
        return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
    }

    function _escala(max) {
        const crudo = max / 4;
        const p = Math.pow(10, Math.floor(Math.log10(crudo)));
        const f = crudo / p;
        const paso = (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p;
        return { paso, max: Math.ceil(max / paso) * paso };
    }

    // ── Producto estrella ─────────────────────────────────────────
    function _cardEstrella() {
        const top = [...(_data.top || [])].sort((a, b) => (+b.unidades) - (+a.unidades) || (+b.monto) - (+a.monto));
        const p = top[0];
        if (!p) {
            return `<section class="dsh-card"><div class="dsh-card-head"><h3>Producto más vendido</h3></div>
                    <div class="dsh-vacio">Sin ventas de repuestos en los últimos 30 días.</div></section>`;
        }
        const u = +p.unidades || 0;
        const uOt = +p.u_ot || 0;
        const ritmo = u / 30;
        const cobertura = ritmo > 0 ? Math.floor((+p.stock || 0) / ritmo) : null;
        const margenPct = +p.monto > 0 ? (+p.margen / +p.monto) * 100 : null;
        const siguen = top.slice(1, 4);

        return `
        <section class="dsh-card dsh-estrella">
            <div class="dsh-estrella-badge">★ Producto más vendido · 30 días</div>
            <div class="dsh-estrella-nombre">${esc(p.nombre)}</div>
            <div class="dsh-estrella-cod">${esc(p.codigo)}${p.categoria ? ' · ' + esc(_cat(p.categoria)) : ''}</div>
            <div class="dsh-estrella-nums">
                <div>
                    <div class="dsh-num-label">Vendido</div>
                    <div class="dsh-num-valor">${esc(_cant(u, p.unidad))}</div>
                </div>
                <div>
                    <div class="dsh-num-label">En ventas</div>
                    <div class="dsh-num-valor">${fmtCLP(p.monto)}</div>
                </div>
            </div>
            <div class="dsh-kpi-sub" style="margin-bottom:0.75rem">
                ${_delta(u, p.unidades_prev)} <span>en unidades vs 30 días anteriores</span>
            </div>
            <div class="tll-rep-fila"><span>En órdenes de trabajo</span><strong>${esc(_cant(uOt, p.unidad))}</strong></div>
            <div class="tll-rep-fila"><span>En mostrador</span><strong>${esc(_cant(u - uOt, p.unidad))}</strong></div>
            ${margenPct != null ? `<div class="tll-rep-fila"><span>Margen</span><strong>${fmtCLP(p.margen)} · ${_pct(margenPct)}</strong></div>` : ''}
            <div class="tll-rep-fila"><span>Stock actual</span><strong>${esc(_cant(p.stock, p.unidad))}</strong></div>
            ${cobertura != null ? `<div class="tll-rep-fila"><span>Alcanza para</span><strong>${_n(cobertura)} días al ritmo actual</strong></div>` : ''}
            ${siguen.length ? `
            <div class="dsh-siguen">
                <div class="dsh-num-label">Le siguen</div>
                ${siguen.map((s, i) => `
                    <div class="dsh-siguen-fila"><span><b>${i + 2}.</b> ${esc(s.nombre)}</span><span class="dsh-mono">${esc(_cant(s.unidades, s.unidad))}</span></div>`).join('')}
            </div>` : ''}
        </section>`;
    }

    // ── Más vendidos ──────────────────────────────────────────────
    function _cardTop(verPlata) {
        const modo = verPlata ? _modoTop : 'unidades';
        const campo = modo === 'monto' ? 'monto' : 'unidades';
        const campoPrev = modo === 'monto' ? 'monto_prev' : 'unidades_prev';
        const lista = [...(_data.top || [])]
            .sort((a, b) => (+b[campo]) - (+a[campo]))
            .slice(0, 10);
        const max = Math.max(1, ...lista.map(p => +p[campo] || 0));

        const filas = lista.map((p, i) => `
            <tr>
                <td class="dsh-rank">${i + 1}</td>
                <td class="dsh-prod">
                    <div class="dsh-prod-nombre">${esc(p.nombre)}</div>
                    <div class="dsh-prod-meta">${esc(p.codigo)}${p.categoria ? ' · ' + esc(_cat(p.categoria)) : ''}</div>
                    <div class="dsh-mini"><div style="width:${((+p[campo] || 0) / max * 100).toFixed(1)}%"></div></div>
                </td>
                <td class="num">${esc(_cant(p.unidades, p.unidad))}</td>
                ${verPlata ? `<td class="num">${fmtCLP(p.monto)}</td>` : ''}
                <td class="num dsh-ocultar-movil">${_deltaCorto(+p[campo], +p[campoPrev])}</td>
            </tr>`).join('');

        return `
        <section class="dsh-card">
            <div class="dsh-card-head">
                <div>
                    <h3>Más vendidos</h3>
                    <div class="dsh-card-sub">Últimos 30 días · mostrador + órdenes de trabajo</div>
                </div>
                ${verPlata ? `
                <div class="dsh-seg" role="group" aria-label="Ordenar por">
                    <button type="button" data-top="unidades" class="${modo === 'unidades' ? 'on' : ''}">Unidades</button>
                    <button type="button" data-top="monto" class="${modo === 'monto' ? 'on' : ''}">Monto</button>
                </div>` : ''}
            </div>
            ${lista.length ? `
            <div class="dsh-tabla-wrap">
                <table class="dsh-tabla">
                    <thead><tr>
                        <th></th><th>Producto</th><th class="num">Unid.</th>
                        ${verPlata ? '<th class="num">Monto</th>' : ''}
                        <th class="num dsh-ocultar-movil">vs ant.</th>
                    </tr></thead>
                    <tbody>${filas}</tbody>
                </table>
            </div>` : `<div class="dsh-vacio">Sin ventas de repuestos en los últimos 30 días.</div>`}
        </section>`;
    }

    // ── Sin ventas en 30 días ─────────────────────────────────────
    function _cardSinVentas() {
        const inv = _data.inventario;
        const lista = (_data.sin_venta || []).slice(0, 10);
        const filas = lista.map(p => {
            const ultima = p.ultima ? esc(_haceDias(p.ultima)) : '<span class="dsh-nunca">nunca</span>';
            return `
            <tr>
                <td class="dsh-prod">
                    <div class="dsh-prod-nombre">${esc(p.nombre)}</div>
                    <div class="dsh-prod-meta">${esc(p.codigo)}${p.categoria ? ' · ' + esc(_cat(p.categoria)) : ''}</div>
                    <div class="dsh-prod-meta dsh-solo-movil">Última venta: ${ultima}</div>
                </td>
                <td class="num">${esc(_cant(p.stock, p.unidad))}</td>
                <td class="num">${fmtCLP(p.valor)}</td>
                <td class="num dsh-ultima dsh-ocultar-movil">${ultima}</td>
            </tr>`;
        }).join('');

        return `
        <section class="dsh-card">
            <div class="dsh-card-head">
                <div>
                    <h3>Sin ventas en 30 días</h3>
                    <div class="dsh-card-sub">${_n(inv.sin_venta_30)} productos con stock · ${fmtCLP(inv.valor_sin_venta)} inmovilizado a costo</div>
                </div>
                ${_linkPanel('panel-inventario', 'Ver inventario →')}
            </div>
            ${lista.length ? `
            <div class="dsh-tabla-wrap">
                <table class="dsh-tabla">
                    <thead><tr>
                        <th>Producto</th><th class="num">Stock</th><th class="num">Valor</th><th class="num dsh-ocultar-movil">Última venta</th>
                    </tr></thead>
                    <tbody>${filas}</tbody>
                </table>
            </div>
            ${inv.sin_venta_30 > lista.length ? `<div class="dsh-pie">Mostrando los ${lista.length} de mayor valor.</div>` : ''}`
            : `<div class="dsh-vacio">Todo el inventario con stock tuvo movimiento en los últimos 30 días. 👌</div>`}
        </section>`;
    }

    // ── Stock crítico ─────────────────────────────────────────────
    function _cardCriticos() {
        const lista = (_data.criticos || []).slice(0, 8);
        return `
        <section class="dsh-card">
            <div class="dsh-card-head">
                <div>
                    <h3>Stock crítico</h3>
                    <div class="dsh-card-sub">En el mínimo o bajo él · reponer</div>
                </div>
                ${_linkPanel('panel-inventario', 'Inventario →')}
            </div>
            ${lista.length ? lista.map(p => `
                <div class="dsh-crit">
                    <div class="dsh-prod">
                        <div class="dsh-prod-nombre">${esc(p.nombre)}</div>
                        <div class="dsh-prod-meta">${esc(p.codigo)}</div>
                    </div>
                    <div class="dsh-crit-stock ${+p.stock <= 0 ? 'cero' : ''}">
                        ⚠ ${esc(_cant(p.stock, p.unidad))}
                        <span>mín ${esc(_num(p.minimo))}</span>
                    </div>
                </div>`).join('')
            : `<div class="dsh-vacio">Ningún producto bajo el mínimo.</div>`}
            ${(_data.inventario.criticos || 0) > lista.length
                ? `<div class="dsh-pie">Y ${_n(_data.inventario.criticos - lista.length)} más en Inventario.</div>` : ''}
        </section>`;
    }

    // ── Ventas por categoría ──────────────────────────────────────
    function _cardCategorias() {
        const cats = _data.categorias || [];
        const total = cats.reduce((s, c) => s + (+c.monto || 0), 0);
        const max = Math.max(1, ...cats.map(c => +c.monto || 0));
        return `
        <section class="dsh-card">
            <div class="dsh-card-head">
                <div>
                    <h3>Repuestos por categoría</h3>
                    <div class="dsh-card-sub">Ventas de los últimos 30 días</div>
                </div>
            </div>
            ${cats.length ? `<div class="dsh-barras">${cats.map(c => `
                <div class="dsh-barra-fila">
                    <span>${esc(_cat(c.categoria))}</span>
                    <b>${fmtCLP(c.monto)} <em>${total ? _pct((+c.monto / total) * 100, 0) : ''}</em></b>
                    <div class="dsh-mini"><div style="width:${((+c.monto || 0) / max * 100).toFixed(1)}%"></div></div>
                </div>`).join('')}</div>`
            : `<div class="dsh-vacio">Sin ventas en el período.</div>`}
        </section>`;
    }

    // ── Mecánicos ─────────────────────────────────────────────────
    function _cardMecanicos() {
        const mec = _data.mecanicos || [];
        return `
        <section class="dsh-card">
            <div class="dsh-card-head">
                <div>
                    <h3>Productividad por mecánico</h3>
                    <div class="dsh-card-sub">OT entregadas en los últimos 30 días</div>
                </div>
            </div>
            ${mec.length ? `
            <table class="dsh-tabla">
                <thead><tr><th>Mecánico</th><th class="num">OT</th><th class="num">Mano de obra</th><th class="num">Facturado</th></tr></thead>
                <tbody>${mec.map(m => `
                    <tr>
                        <td class="dsh-prod-nombre">${esc(m.nombre)}</td>
                        <td class="num">${_n(m.ots)}</td>
                        <td class="num">${fmtCLP(m.mano_obra)}</td>
                        <td class="num">${fmtCLP(m.total)}</td>
                    </tr>`).join('')}
                </tbody>
            </table>` : `<div class="dsh-vacio">Sin OT entregadas en el período.</div>`}
        </section>`;
    }

    // ── Órdenes ───────────────────────────────────────────────────
    function _cardOrdenes() {
        const filas = _ordenes.map(o => `
            <tr>
                <td class="dsh-mono"><strong>${esc(o.numero)}</strong></td>
                <td class="dsh-mono dsh-ocultar-movil">${esc(o.taller_vehiculos?.patente) || '—'}</td>
                <td class="dsh-prod">
                    <div class="dsh-prod-nombre">${esc([o.taller_vehiculos?.marca, o.taller_vehiculos?.modelo].filter(Boolean).join(' ')) || '—'}</div>
                    <div class="dsh-prod-meta dsh-solo-movil">${esc(o.taller_vehiculos?.patente || '')} · ${esc(_haceDias(o.fecha_ingreso))}</div>
                    <div class="dsh-prod-meta">${esc(o.taller_clientes?.nombre || '')}</div>
                </td>
                <td class="dsh-ocultar-movil">${esc(o.motivo_ingreso) || '—'}</td>
                <td><span class="tll-badge ${otEstadoClase(o.estado)}">${esc(otEstadoLabel(o.estado))}</span></td>
                <td class="num dsh-ultima dsh-ocultar-movil">${esc(_haceDias(o.fecha_ingreso))}</td>
            </tr>`).join('');

        return `
        <section class="dsh-card">
            <div class="dsh-card-head">
                <div>
                    <h3>Órdenes en curso</h3>
                    <div class="dsh-card-sub">Las más recientes</div>
                </div>
                ${_linkPanel('panel-ordenes', 'Ver todas →')}
            </div>
            ${_ordenes.length ? `
            <div class="dsh-tabla-wrap">
                <table class="dsh-tabla">
                    <thead><tr>
                        <th>N°</th><th class="dsh-ocultar-movil">Patente</th><th>Vehículo</th><th class="dsh-ocultar-movil">Motivo</th>
                        <th>Estado</th><th class="num dsh-ocultar-movil">Ingreso</th>
                    </tr></thead>
                    <tbody>${filas}</tbody>
                </table>
            </div>` : `<div class="dsh-vacio">Sin órdenes en curso.</div>`}
        </section>`;
    }

    function _cardEstados() {
        const est = _data.estados || [];
        const total = est.reduce((s, e) => s + (+e.cant || 0), 0);
        const max = Math.max(1, ...est.map(e => +e.cant || 0));
        return `
        <section class="dsh-card">
            <div class="dsh-card-head">
                <div>
                    <h3>Órdenes por estado</h3>
                    <div class="dsh-card-sub">${_n(total)} en el taller ahora</div>
                </div>
            </div>
            ${est.length ? `<div class="dsh-estados">${est.map(e => `
                <div class="dsh-estado-fila">
                    <span class="tll-badge ${otEstadoClase(e.estado)}">${esc(otEstadoLabel(e.estado))}</span>
                    <div class="dsh-mini dsh-mini--estado"><div style="width:${(+e.cant / max * 100).toFixed(1)}%"></div></div>
                    <b>${_n(e.cant)}</b>
                </div>`).join('')}</div>`
            : `<div class="dsh-vacio">No hay órdenes abiertas.</div>`}
            ${_data.kpi.citas_7d > 0 || _data.kpi.presup_pend > 0 ? `
            <div class="dsh-pie">
                ${_data.kpi.citas_7d > 0 ? `${_n(_data.kpi.citas_7d)} citas agendadas los próximos 7 días` : ''}
                ${_data.kpi.citas_7d > 0 && _data.kpi.presup_pend > 0 ? ' · ' : ''}
                ${_data.kpi.presup_pend > 0 ? `${_n(_data.kpi.presup_pend)} presupuestos esperando respuesta` : ''}
            </div>` : ''}
        </section>`;
    }

    // ── Eventos ───────────────────────────────────────────────────
    function _onClick(e) {
        const topBtn = e.target.closest('[data-top]');
        if (topBtn) {
            _modoTop = topBtn.dataset.top;
            const card = topBtn.closest('.dsh-card');
            const verPlata = _puede('panel-reportes') || _puede('panel-ventas') || _puede('panel-caja');
            card.outerHTML = _cardTop(verPlata);
            return;
        }
        const cierre = e.target.closest('[data-cierre]');
        if (cierre) { _abrirCierre(cierre.dataset.cierre); return; }
        const cerrar = e.target.closest('[data-cerrar]');
        if (cerrar) { _cerrarSemana(cerrar.dataset.cerrar, cerrar.dataset.hasta); return; }
        const ir = e.target.closest('[data-ir]');
        if (ir && typeof mostrarPanel === 'function') mostrarPanel(ir.dataset.ir);
    }

    /** Lleva al Resumen semanal en esa semana y abre «Cerrar y pagar semana». */
    async function _cerrarSemana(desde, hasta) {
        if (typeof mostrarPanel !== 'function' || typeof ModuloResumenSemanal === 'undefined'
            || typeof ModuloCierreSemanal === 'undefined') return;
        mostrarPanel('panel-resumen-semanal');
        await ModuloResumenSemanal.irASemana(desde, hasta);
        ModuloCierreSemanal.abrir();
    }

    /** Lleva al Resumen semanal y abre el cierre con pagos pendientes para pagarlo ahí mismo. */
    function _abrirCierre(id) {
        if (typeof mostrarPanel !== 'function' || typeof ModuloCierreSemanal === 'undefined') return;
        mostrarPanel('panel-resumen-semanal');
        ModuloCierreSemanal.ver(id);
    }

    function _linkPanel(panel, texto) {
        return _puede(panel)
            ? `<button type="button" class="dsh-link" data-ir="${esc(panel)}">${esc(texto)}</button>`
            : '';
    }

    // ── Helpers ───────────────────────────────────────────────────
    function _cat(c) {
        return CATEGORIA_LABEL[c] || c;
    }

    function _puede(panel) {
        try { return Auth.puedeAcceder(panel); } catch { return false; }
    }

    function _n(v) {
        return (Number(v) || 0).toLocaleString('es-CL', { maximumFractionDigits: 0 });
    }

    function _num(v) {
        return (Number(v) || 0).toLocaleString('es-CL', { maximumFractionDigits: 1 });
    }

    function _cant(v, unidad) {
        const u = UNIDAD_CORTA[unidad] || unidad || '';
        return `${_num(v)} ${u}`.trim();
    }

    function _pct(v, dec = 1) {
        return (Number(v) || 0).toLocaleString('es-CL', { minimumFractionDigits: dec, maximumFractionDigits: dec }) + '%';
    }

    function _compacto(v) {
        if (v >= 1e6) return '$' + (v / 1e6).toLocaleString('es-CL', { maximumFractionDigits: 1 }) + 'M';
        if (v >= 1e3) return '$' + Math.round(v / 1e3).toLocaleString('es-CL') + 'k';
        return '$' + Math.round(v);
    }

    // Variación porcentual con flecha (el color nunca va solo)
    function _delta(act, prev) {
        act = Number(act) || 0; prev = Number(prev) || 0;
        if (prev === 0) return act > 0 ? `<span class="dsh-delta sube">▲ nuevo</span>` : '';
        const p = ((act - prev) / prev) * 100;
        if (Math.abs(p) < 0.5) return `<span class="dsh-delta igual">= 0%</span>`;
        return `<span class="dsh-delta ${p > 0 ? 'sube' : 'baja'}">${p > 0 ? '▲' : '▼'} ${_pct(Math.abs(p))}</span>`;
    }

    function _deltaPts(act, prev) {
        if (act == null || prev == null) return '';
        const d = Number(act) - Number(prev);
        if (Math.abs(d) < 0.05) return `<span class="dsh-delta igual">= 0 pts</span>`;
        return `<span class="dsh-delta ${d > 0 ? 'sube' : 'baja'}">${d > 0 ? '▲' : '▼'} ${Math.abs(d).toLocaleString('es-CL', { maximumFractionDigits: 1 })} pts</span>`;
    }

    function _deltaCorto(act, prev) {
        if (!prev) return act > 0 ? '<span class="dsh-txt-sube">nuevo</span>' : '—';
        const p = ((act - prev) / prev) * 100;
        if (Math.abs(p) < 0.5) return '<span class="dsh-txt-igual">=</span>';
        return `<span class="${p > 0 ? 'dsh-txt-sube' : 'dsh-txt-baja'}">${p > 0 ? '▲' : '▼'} ${Math.round(Math.abs(p))}%</span>`;
    }

    function _fecha(iso) {
        const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
        return m ? new Date(+m[1], +m[2] - 1, +m[3]) : new Date(iso);
    }

    function _fechaCorta(iso) {
        const d = _fecha(iso);
        return isNaN(d) ? '' : d.toLocaleDateString('es-CL', { day: 'numeric', month: 'short' }).replace('.', '');
    }

    function _fechaLarga(iso) {
        const d = _fecha(iso);
        if (isNaN(d)) return '';
        const s = d.toLocaleDateString('es-CL', { weekday: 'long', day: 'numeric', month: 'long' });
        return s.charAt(0).toUpperCase() + s.slice(1);
    }

    function _haceDias(iso) {
        const d = new Date(iso);
        if (isNaN(d)) return '—';
        const hoy = new Date(); hoy.setHours(0, 0, 0, 0);
        const dia = new Date(d); dia.setHours(0, 0, 0, 0);
        const n = Math.round((hoy - dia) / 86400000);
        if (n <= 0) return 'hoy';
        if (n === 1) return 'ayer';
        return `hace ${n} días`;
    }

    // ── API pública ───────────────────────────────────────────────
    return { init, recargar: _cargar, refrescarAviso };

})();
