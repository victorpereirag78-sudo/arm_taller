// ================================================================
// modulo-resumen-aceite.js — Resumen semanal de aceite por técnico
// Cambios de aceite, litros y productos vendidos de cada técnico, con la
// mano de obra según el medio de pago del cliente (efectivo / débito /
// crédito / transferencia), neto, IVA y comisión. El rango es libre; por
// defecto la semana completa (parte el día configurado, sábado).
// Datos: fn_resumen_aceite (sql/56). Estos cambios YA están incluidos en el
// Resumen semanal general: aquí se ven aparte para revisar litros y productos.
// ================================================================

const ModuloResumenAceite = (() => {

    let _desde = null;
    let _hasta = null;
    let _cfg   = { semana_inicio: 6, comision_base: 'neto' };
    let _data  = null;

    const _num = MovComun.num;
    const _$ = (id) => document.getElementById(id);
    const _money = (n) => fmtCLP(n);
    const _lt = (n) => MovComun.fmtNum(n, 1) + ' L';
    const _km = (n) => (n == null ? '—' : MovComun.fmtNum(n) + ' km');
    const _cel = (n) => (_num(n) === 0 ? '<span class="mov-cero">—</span>' : _money(n));
    const _celLt = (n) => (_num(n) === 0 ? '<span class="mov-cero">—</span>' : _lt(n));

    async function init() {
        const cont = _$('contenido-resumen-aceite');
        if (!cont) return;

        _cfg = await MovComun.config(true);
        const r = MovComun.rangoSemana(MovComun.hoy(), _cfg.semana_inicio);
        _desde = r.desde; _hasta = r.hasta;

        cont.innerHTML = `
        <div class="tll-toolbar">
            <button class="tll-btn tll-btn--ghost" id="ra-prev">‹ Semana anterior</button>
            <button class="tll-btn tll-btn--ghost" id="ra-actual">Esta semana</button>
            <button class="tll-btn tll-btn--ghost" id="ra-next">Semana siguiente ›</button>
            <label class="mov-rango">Desde <input class="tll-input" type="date" id="ra-desde"></label>
            <label class="mov-rango">Hasta <input class="tll-input" type="date" id="ra-hasta"></label>
            <div class="tll-toolbar-sep"></div>
            <button class="tll-btn tll-btn--primary" id="ra-imprimir">🖨 Imprimir resumen</button>
        </div>
        <div class="mov-semana-txt" id="ra-titulo"></div>
        <div class="tll-kpis" id="ra-kpis"></div>
        <div id="ra-tabla" class="tll-tabla-wrap"></div>
        <div class="mov-cols2" id="ra-pie"></div>`;

        _$('ra-prev').addEventListener('click', () => _mover(-1));
        _$('ra-next').addEventListener('click', () => _mover(1));
        _$('ra-actual').addEventListener('click', _estaSemana);
        _$('ra-desde').addEventListener('change', _alCambiarRango);
        _$('ra-hasta').addEventListener('change', _alCambiarRango);
        _$('ra-imprimir').addEventListener('click', _imprimirResumen);

        await recargar();
    }

    // ── Rango ─────────────────────────────────────────────────────
    function _estaSemana() {
        const r = MovComun.rangoSemana(MovComun.hoy(), _cfg.semana_inicio);
        _desde = r.desde; _hasta = r.hasta;
        recargar();
    }

    function _mover(dir) {
        const largo = MovComun.diasEntre(_desde, _hasta);
        _desde = MovComun.sumarDias(_desde, dir * largo);
        _hasta = MovComun.sumarDias(_hasta, dir * largo);
        recargar();
    }

    function _alCambiarRango(ev) {
        const d = _$('ra-desde').value;
        let h = _$('ra-hasta').value;
        if (!d || !h) return;
        if (d > h) {
            if (ev?.target?.id === 'ra-desde') {
                // Al correr "Desde" más allá de "Hasta", "Hasta" se corre solo manteniendo el largo del rango
                h = MovComun.sumarDias(d, Math.max(MovComun.diasEntre(_desde, _hasta) - 1, 0));
            } else {
                avisar('La fecha "hasta" no puede ser anterior a "desde"', 'error'); _pintarRango(); return;
            }
        }
        _desde = d; _hasta = h;
        recargar();
    }

    function _esSemanaCompleta() {
        return MovComun.diasEntre(_desde, _hasta) === 7
            && MovComun.inicioSemana(_desde, _cfg.semana_inicio) === _desde;
    }

    function _pintarRango() {
        _$('ra-desde').value = _desde;
        _$('ra-hasta').value = _hasta;
        _$('ra-titulo').innerHTML = _esSemanaCompleta()
            ? `Semana del <strong>${esc(MovComun.fmtDiaLargo(_desde))}</strong> al <strong>${esc(MovComun.fmtDiaLargo(_hasta))}</strong>`
            : `Rango personalizado · <strong>${esc(MovComun.fmtDiaLargo(_desde))}</strong> al
               <strong>${esc(MovComun.fmtDiaLargo(_hasta))}</strong> (${MovComun.diasEntre(_desde, _hasta)} días)`;
    }

    // ── Datos ─────────────────────────────────────────────────────
    async function recargar() {
        _pintarRango();
        try {
            const { data, error } = await db.rpc('fn_resumen_aceite', {
                p_empresa_id: window.appData.usuario.empresa_id,
                p_desde: _desde, p_hasta: _hasta
            });
            if (error) throw error;
            if (!data?.ok) throw new Error(data?.error || 'Respuesta inválida');
            _data = data;
            _renderKpis();
            _renderTabla();
            _renderPie();
        } catch (err) {
            console.error('[ResumenAceite] cargar:', err);
            _$('ra-tabla').innerHTML = errorCarga(err, '56_aceite_express.sql', 'el resumen de aceite');
            _$('ra-kpis').innerHTML = '';
            _$('ra-pie').innerHTML = '';
        }
    }

    // ── Pintado ───────────────────────────────────────────────────
    function _renderKpis() {
        const t = _data.total;
        const k = (ico, val, l) => `<div class="tll-kpi"><span class="tll-kpi-icono">${ico}</span>
            <div class="tll-kpi-valor" style="font-size:1.5rem">${esc(val)}</div>
            <div class="tll-kpi-label">${esc(l)}</div></div>`;
        const conPct = _data.tecnicos.some(x => x.pct != null);
        _$('ra-kpis').innerHTML =
            k('🛢', t.n, _num(t.n) === 1 ? 'Cambio de aceite' : 'Cambios de aceite') +
            k('💧', _lt(t.litros), 'Litros cambiados') +
            k('📦', _money(t.prod), 'Aceite, filtros y otros') +
            k('🛠', _money(t.mo_neto), 'Mano de obra neta') +
            k('🤝', conPct ? _money(_data.comisiones) : 'Sin % definido',
              `Comisiones (${_data.base === 'neto' ? 'sobre neto' : 'sobre total'})`);
    }

    function _renderTabla() {
        const cont = _$('ra-tabla');
        const ts = _data.tecnicos;
        if (ts.length === 0) {
            cont.innerHTML = `<div class="placeholder-text">No hay técnicos activos ni cambios de aceite en este periodo.<br>
                Crea empleados con cargo <strong>Mecánico</strong> o registra cambios en <strong>Aceite express</strong>.</div>`;
            return;
        }
        const tot = (campo) => ts.reduce((s, x) => s + _num(x[campo]), 0);
        const hayMov = _num(_data.total.n) > 0;

        cont.innerHTML = `
        ${hayMov ? '' : `<div class="tll-recep-notfound" style="margin-bottom:.8rem">
            No hay cambios de aceite registrados en este periodo.</div>`}
        <table class="tll-tabla mov-tabla">
            <thead><tr>
                <th>Técnico</th><th style="text-align:right">Cambios</th><th style="text-align:right">Litros</th>
                <th style="text-align:right">Aceite</th><th style="text-align:right">Filtros y otros</th>
                <th style="text-align:right">Efectivo</th><th style="text-align:right">Débito</th>
                <th style="text-align:right">Crédito</th><th style="text-align:right">Transf.</th>
                <th style="text-align:right">Neto</th><th style="text-align:right">IVA</th>
                <th style="text-align:right">Mano de obra</th>
                <th style="text-align:right">Comisión</th><th></th>
            </tr></thead>
            <tbody>
            ${ts.map(x => `
                <tr>
                    <td class="mov-tec-col">
                        <strong>${esc(x.nombre)}</strong>
                        <div class="mov-sub">${x.pct != null
                            ? `${esc(x.pct)}% sobre ${_data.base === 'neto' ? 'neto' : 'total'}`
                            : '<a href="#" class="ra-pct">definir % de comisión</a>'}</div>
                    </td>
                    <td class="mov-num">${x.n}</td>
                    <td class="mov-num">${_celLt(x.litros)}</td>
                    <td class="mov-num">${_cel(x.aceite)}</td>
                    <td class="mov-num">${_cel(_num(x.filtro) + _num(x.otros))}</td>
                    <td class="mov-num">${_cel(x.ef)}</td><td class="mov-num">${_cel(x.db)}</td>
                    <td class="mov-num">${_cel(x.cr)}</td><td class="mov-num">${_cel(x.tr)}</td>
                    <td class="mov-num">${_cel(x.mo_neto)}</td><td class="mov-num">${_cel(x.mo_iva)}</td>
                    <td class="mov-num"><strong>${_cel(x.mo)}</strong></td>
                    <td class="mov-num">${x.comision != null ? `<strong>${_money(x.comision)}</strong>` : '—'}</td>
                    <td style="text-align:right">
                        <button class="tll-btn tll-btn--ghost ra-detalle" data-id="${x.id}" ${x.n ? '' : 'disabled'}>Ver detalle</button>
                    </td>
                </tr>`).join('')}
            </tbody>
            <tfoot><tr>
                <td>Total</td><td class="mov-num">${tot('n')}</td><td class="mov-num">${_lt(tot('litros'))}</td>
                <td class="mov-num">${_money(tot('aceite'))}</td><td class="mov-num">${_money(tot('filtro') + tot('otros'))}</td>
                <td class="mov-num">${_money(tot('ef'))}</td><td class="mov-num">${_money(tot('db'))}</td>
                <td class="mov-num">${_money(tot('cr'))}</td><td class="mov-num">${_money(tot('tr'))}</td>
                <td class="mov-num">${_money(tot('mo_neto'))}</td><td class="mov-num">${_money(tot('mo_iva'))}</td>
                <td class="mov-num">${_money(tot('mo'))}</td>
                <td class="mov-num">${_money(_data.comisiones)}</td><td></td>
            </tr></tfoot>
        </table>
        <div class="mov-sub" style="margin-top:.5rem">
            Efectivo, débito, crédito y transferencia muestran la <strong>mano de obra</strong> de cada técnico según
            cómo pagó el cliente. Estos cambios ya están incluidos en el <strong>Resumen semanal</strong> general;
            el porcentaje de comisión se define allí.</div>`;

        cont.querySelectorAll('.ra-detalle').forEach(b =>
            b.addEventListener('click', () => _verDetalle(ts.find(x => x.id === b.dataset.id))));
        cont.querySelectorAll('.ra-pct').forEach(a =>
            a.addEventListener('click', (e) => { e.preventDefault(); mostrarPanel('panel-resumen-semanal'); }));
    }

    function _renderPie() {
        const t = _data.total;
        const vs = _data.viscosidades || [];
        const filas = MovComun.MEDIOS.map(([k, n]) => `
            <tr><td>${n}</td><td>${_money(t.mo_medio[k])}</td><td>${_money(t.prod_medio[k])}</td>
                <td><strong>${_money(_num(t.mo_medio[k]) + _num(t.prod_medio[k]))}</strong></td></tr>`).join('');
        _$('ra-pie').innerHTML = `
        <div class="mov-card">
            <div class="mov-card-titulo">Viscosidades más usadas</div>
            ${vs.length ? `
            <table class="mov-mini">
                <thead><tr><th></th><th>Cambios</th><th>Litros</th></tr></thead>
                <tbody>${vs.map(v => `<tr><td>${esc(v.nombre)}</td><td>${v.n}</td><td>${_lt(v.litros)}</td></tr>`).join('')}</tbody>
            </table>` : '<div class="mov-sub">Sin cambios en el periodo.</div>'}
        </div>
        <div class="mov-card">
            <div class="mov-card-titulo">Cómo pagaron los clientes</div>
            <table class="mov-mini">
                <thead><tr><th></th><th>Mano de obra</th><th>Productos</th><th>Total</th></tr></thead>
                <tbody>${filas}</tbody>
                <tfoot><tr><td>Total</td><td>${_money(t.mo)}</td><td>${_money(t.prod)}</td>
                    <td>${_money(_num(t.mo) + _num(t.prod))}</td></tr></tfoot>
            </table>
        </div>
        <div class="mov-card">
            <div class="mov-card-titulo">Resumen general</div>
            <table class="mov-mini">
                <tbody>
                    <tr><td>Aceite</td><td>${_money(t.aceite)}</td></tr>
                    <tr><td>Filtros</td><td>${_money(t.filtro)}</td></tr>
                    <tr><td>Otros productos</td><td>${_money(t.otros)}</td></tr>
                    <tr><td>Mano de obra neta</td><td>${_money(t.mo_neto)}</td></tr>
                    <tr><td>IVA (19%) de la mano de obra</td><td>${_money(_num(t.mo) - _num(t.mo_neto))}</td></tr>
                    <tr><td>Comisiones del periodo</td><td>${_money(_data.comisiones)}</td></tr>
                </tbody>
                <tfoot><tr><td>Total cobrado</td><td>${_money(_num(t.mo) + _num(t.prod))}</td></tr></tfoot>
            </table>
            <div class="mov-sub" style="margin-top:.5rem">
                ${t.n ? `${t.con_filtro} de ${t.n} cambios incluyeron filtro de aceite.` : ''}</div>
        </div>`;
    }

    // ── Detalle por técnico ───────────────────────────────────────
    async function _traerDetalle(tecnicoId) {
        const { data, error } = await db.from('taller_movimientos_trabajo')
            .select('*, venta:taller_ventas!venta_id(numero, estado), aceite:taller_movimientos_aceite!inner(*)')
            .eq('empresa_id', window.appData.usuario.empresa_id)
            .eq('tecnico_id', tecnicoId)
            .gte('fecha', _desde).lte('fecha', _hasta)
            .order('fecha').order('created_at');
        if (error) throw error;
        return (data || [])
            .filter(m => m.venta?.estado !== 'anulada')
            .map(m => ({ ...m, aceite: Array.isArray(m.aceite) ? m.aceite[0] : m.aceite }));
    }

    function _sumar(filas) {
        return filas.reduce((a, m) => {
            const n = MovComun.neto(m.monto_mano_obra);
            a.neto += n; a.iva += _num(m.monto_mano_obra) - n;
            a.mo += _num(m.monto_mano_obra); a.prod += _num(m.monto_producto);
            a.litros += _num(m.aceite?.litros);
            return a;
        }, { neto: 0, iva: 0, mo: 0, prod: 0, litros: 0 });
    }

    const _aceiteTxt = (a) => a
        ? `${a.viscosidad ? a.viscosidad + ' · ' : ''}${_lt(a.litros)}${a.aceite_desc ? ' · ' + a.aceite_desc : ''}`
        : '—';

    async function _verDetalle(t) {
        if (!t) return;
        let filas;
        try { filas = await _traerDetalle(t.id); }
        catch (err) { console.error('[ResumenAceite] detalle:', err); avisar('No se pudo cargar el detalle', 'error'); return; }

        const s = _sumar(filas);
        abrirModal(`
        <div class="tll-modal-header">
            <h3>Cambios de aceite: ${esc(t.nombre)}</h3>
            <button class="tll-modal-cerrar" onclick="cerrarModal()">✕</button>
        </div>
        <div class="mov-sub" style="margin-bottom:.8rem">
            ${esc(MovComun.fmtDiaLargo(_desde))} al ${esc(MovComun.fmtDiaLargo(_hasta))}</div>
        <div class="tll-tabla-wrap">
        <table class="tll-tabla mov-tabla">
            <thead><tr>
                <th>Fecha</th><th>Vehículo</th><th>Aceite</th><th>Pago</th>
                <th style="text-align:right">Mano de obra</th><th style="text-align:right">Productos</th>
                <th style="text-align:right">Total</th>
            </tr></thead>
            <tbody>
            ${filas.map(m => `<tr>
                <td class="mov-mono">${esc(fmtFecha(m.fecha))}</td>
                <td>${m.patente ? `<span class="mov-chip">${esc(m.patente)}</span>` : '<span class="mov-cero">—</span>'}
                    ${m.aceite?.km_actual != null ? `<div class="mov-sub">${esc(_km(m.aceite.km_actual))}</div>` : ''}</td>
                <td class="mov-trabajo">
                    <strong>${esc([m.aceite?.viscosidad, m.aceite ? _lt(m.aceite.litros) : ''].filter(Boolean).join(' · ') || '—')}</strong>
                    ${m.aceite?.aceite_desc ? `<div class="mov-sub">${esc(m.aceite.aceite_desc)}</div>` : ''}
                    ${m.aceite?.filtro_codigo ? `<div class="mov-sub">+ ${esc(m.aceite.filtro_desc || m.aceite.filtro_codigo)}</div>` : ''}</td>
                <td><span class="mov-pago mov-pago--${esc(m.medio_pago)}">${esc(MovComun.lbl(MovComun.MEDIOS, m.medio_pago))}</span></td>
                <td class="mov-num">${_cel(m.monto_mano_obra)}</td><td class="mov-num">${_cel(m.monto_producto)}</td>
                <td class="mov-num"><strong>${_money(_num(m.monto_mano_obra) + _num(m.monto_producto))}</strong></td>
            </tr>`).join('')}
            </tbody>
            <tfoot><tr>
                <td colspan="2">Total · ${filas.length} ${filas.length === 1 ? 'cambio' : 'cambios'}</td>
                <td class="mov-num">${_lt(s.litros)}</td><td></td>
                <td class="mov-num">${_money(s.mo)}</td><td class="mov-num">${_money(s.prod)}</td>
                <td class="mov-num">${_money(s.mo + s.prod)}</td>
            </tr></tfoot>
        </table>
        </div>
        ${t.pct != null ? `<div class="mov-comision-caja">
            Comisión ${esc(t.pct)}% sobre ${_data.base === 'neto' ? 'mano de obra neta' : 'mano de obra total'}:
            <strong>${_money(t.comision)}</strong></div>` : ''}
        <div class="tll-modal-footer">
            <button class="tll-btn tll-btn--ghost" onclick="cerrarModal()">Cerrar</button>
            <button class="tll-btn tll-btn--primary" id="ra-d-imprimir">🖨 Imprimir informe</button>
        </div>`, '860px');

        _$('ra-d-imprimir').addEventListener('click', () => _imprimirInforme(t, filas, s));
    }

    // ── Impresión ─────────────────────────────────────────────────
    function _encabezado(titulo) {
        const taller = window.appData.empresa?.nombre || 'Taller';
        return `<h1>${esc(titulo)}</h1>
            <div class="sub">${esc(taller)} · ${esc(MovComun.fmtDiaLargo(_desde))} al ${esc(MovComun.fmtDiaLargo(_hasta))}</div>`;
    }

    function _imprimirInforme(t, filas, s) {
        const cuerpo = `
            ${_encabezado('Informe de cambios de aceite — ' + t.nombre)}
            <table>
                <thead><tr><th>Fecha</th><th>Patente</th><th>Km</th><th>Aceite</th><th>Filtro</th><th>Pago</th>
                    <th class="n">Mano de obra</th><th class="n">Productos</th><th class="n">Total</th></tr></thead>
                <tbody>${filas.map(m => `<tr>
                    <td>${esc(fmtFecha(m.fecha))}</td><td>${esc(m.patente || '')}</td>
                    <td class="n">${m.aceite?.km_actual != null ? MovComun.fmtNum(m.aceite.km_actual) : ''}</td>
                    <td>${esc(_aceiteTxt(m.aceite))}</td>
                    <td>${esc(m.aceite?.filtro_desc || '')}</td>
                    <td>${esc(MovComun.lbl(MovComun.MEDIOS, m.medio_pago))}</td>
                    <td class="n">${_money(m.monto_mano_obra)}</td><td class="n">${_money(m.monto_producto)}</td>
                    <td class="n">${_money(_num(m.monto_mano_obra) + _num(m.monto_producto))}</td></tr>`).join('')}</tbody>
                <tfoot><tr><td colspan="4">Total · ${filas.length} cambios · ${esc(_lt(s.litros))}</td><td></td><td></td>
                    <td class="n">${_money(s.mo)}</td><td class="n">${_money(s.prod)}</td>
                    <td class="n">${_money(s.mo + s.prod)}</td></tr></tfoot>
            </table>
            <div class="tot">
                <div>Mano de obra neta<b>${_money(s.neto)}</b></div>
                <div>IVA<b>${_money(s.iva)}</b></div>
                <div>Mano de obra total<b>${_money(s.mo)}</b></div>
                ${t.pct != null ? `<div>Comisión ${esc(t.pct)}% (${_data.base === 'neto' ? 'sobre neto' : 'sobre total'})<b>${_money(t.comision)}</b></div>` : ''}
            </div>
            <div class="firmas"><div>Firma del técnico</div><div>Firma del encargado</div></div>`;
        MovComun.imprimir(`Informe de aceite ${t.nombre}`, cuerpo);
    }

    function _imprimirResumen() {
        if (!_data) return;
        const ts = _data.tecnicos.filter(x => x.n > 0 || x.comision);
        const t = _data.total;
        const tot = (campo) => ts.reduce((s, x) => s + _num(x[campo]), 0);
        const cuerpo = `
            ${_encabezado('Resumen de aceite por técnico')}
            <table>
                <thead><tr><th>Técnico</th><th class="n">Cambios</th><th class="n">Litros</th><th class="n">Aceite</th>
                    <th class="n">Filtros y otros</th><th class="n">Efectivo</th><th class="n">Débito</th>
                    <th class="n">Crédito</th><th class="n">Transf.</th><th class="n">Neto</th><th class="n">IVA</th>
                    <th class="n">Mano de obra</th><th class="n">Comisión</th></tr></thead>
                <tbody>${ts.map(x => `<tr><td>${esc(x.nombre)}${x.pct != null ? ` (${esc(x.pct)}%)` : ''}</td>
                    <td class="n">${x.n}</td><td class="n">${esc(_lt(x.litros))}</td>
                    <td class="n">${_money(x.aceite)}</td><td class="n">${_money(_num(x.filtro) + _num(x.otros))}</td>
                    <td class="n">${_money(x.ef)}</td><td class="n">${_money(x.db)}</td>
                    <td class="n">${_money(x.cr)}</td><td class="n">${_money(x.tr)}</td>
                    <td class="n">${_money(x.mo_neto)}</td><td class="n">${_money(x.mo_iva)}</td>
                    <td class="n">${_money(x.mo)}</td>
                    <td class="n">${x.comision != null ? _money(x.comision) : '—'}</td></tr>`).join('')}</tbody>
                <tfoot><tr><td>Total</td><td class="n">${tot('n')}</td><td class="n">${esc(_lt(tot('litros')))}</td>
                    <td class="n">${_money(tot('aceite'))}</td><td class="n">${_money(tot('filtro') + tot('otros'))}</td>
                    <td class="n">${_money(tot('ef'))}</td><td class="n">${_money(tot('db'))}</td>
                    <td class="n">${_money(tot('cr'))}</td><td class="n">${_money(tot('tr'))}</td>
                    <td class="n">${_money(tot('mo_neto'))}</td><td class="n">${_money(tot('mo_iva'))}</td>
                    <td class="n">${_money(tot('mo'))}</td><td class="n">${_money(_data.comisiones)}</td></tr></tfoot>
            </table>
            <div class="tot">
                <div>Cambios de aceite<b>${t.n}</b></div>
                <div>Litros<b>${esc(_lt(t.litros))}</b></div>
                <div>Productos<b>${_money(t.prod)}</b></div>
                <div>Mano de obra con IVA<b>${_money(t.mo)}</b></div>
                <div>Total cobrado<b>${_money(_num(t.mo) + _num(t.prod))}</b></div>
                <div>Comisiones<b>${_money(_data.comisiones)}</b></div>
            </div>
            <div class="firmas"><div>Preparado por</div><div>Revisado por</div></div>`;
        MovComun.imprimir('Resumen de aceite', cuerpo);
    }

    return { init, recargar };

})();
