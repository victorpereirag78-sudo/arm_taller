// ================================================================
// modulo-resumen-semanal.js — Resumen de movimientos por técnico
// Para el pago semanal: mano de obra de cada técnico según cómo pagó el
// cliente (efectivo / débito / crédito / transferencia), con neto, IVA y
// comisión. El rango es libre; por defecto la semana completa, que parte
// el día configurado (sábado) y termina el día anterior (viernes).
// Datos: fn_resumen_movimientos (sql/54). Detalle e informe imprimible
// por técnico, con líneas de firma.
// ================================================================

const ModuloResumenSemanal = (() => {

    let _desde = null;
    let _hasta = null;
    let _cfg   = { semana_inicio: 6, comision_base: 'neto' };
    let _data  = null;
    let _listo = false;      // true cuando la pantalla ya está armada
    let _pendiente = null;   // semana pedida por otro panel (Dashboard) antes de que el módulo arrancara

    const _num = MovComun.num;
    const _$ = (id) => document.getElementById(id);
    const _money = (n) => fmtCLP(n);

    async function init() {
        const cont = _$('contenido-resumen-semanal');
        if (!cont) return;

        _cfg = await MovComun.config(true);
        const pedido = _pendiente;
        _pendiente = null;
        const r = pedido || MovComun.rangoSemana(MovComun.hoy(), _cfg.semana_inicio);
        _desde = r.desde; _hasta = r.hasta;

        cont.innerHTML = `
        <div class="tll-toolbar">
            <button class="tll-btn tll-btn--ghost" id="rs-prev">‹ Semana anterior</button>
            <button class="tll-btn tll-btn--ghost" id="rs-actual">Esta semana</button>
            <button class="tll-btn tll-btn--ghost" id="rs-next">Semana siguiente ›</button>
            <label class="mov-rango">Desde <input class="tll-input" type="date" id="rs-desde"></label>
            <label class="mov-rango">Hasta <input class="tll-input" type="date" id="rs-hasta"></label>
            <div class="tll-toolbar-sep"></div>
            <button class="tll-btn tll-btn--ghost" id="rs-ajustes">⚙ Semana y comisión</button>
            <button class="tll-btn tll-btn--ghost" id="rs-cerrar" style="display:none">🔒 Cerrar y pagar semana</button>
            <button class="tll-btn tll-btn--primary" id="rs-imprimir">🖨 Imprimir resumen</button>
        </div>
        <div class="mov-semana-txt" id="rs-titulo"></div>
        <div id="rs-cierre-banner"></div>
        <div class="tll-kpis" id="rs-kpis"></div>
        <div id="rs-tabla" class="tll-tabla-wrap"></div>
        <div class="mov-cols2" id="rs-pie"></div>
        <div id="rs-cierres"></div>`;

        _$('rs-prev').addEventListener('click', () => _mover(-1));
        _$('rs-next').addEventListener('click', () => _mover(1));
        _$('rs-actual').addEventListener('click', _estaSemana);
        _$('rs-desde').addEventListener('change', _alCambiarRango);
        _$('rs-hasta').addEventListener('change', _alCambiarRango);
        _$('rs-ajustes').addEventListener('click', _abrirAjustes);
        _$('rs-imprimir').addEventListener('click', _imprimirResumen);
        _$('rs-cerrar').addEventListener('click', () => ModuloCierreSemanal.abrir());

        _listo = true;
        try { await recargar(); }
        finally { pedido?.listo?.(); }
    }

    /** Muestra una semana concreta (la usa el Dashboard). Resuelve cuando ya cargó, incluso si el módulo aún no había arrancado. */
    function irASemana(desde, hasta) {
        if (!_listo) {
            return new Promise(listo => { _pendiente = { desde, hasta, listo }; });
        }
        _desde = desde; _hasta = hasta;
        return recargar();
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
        const d = _$('rs-desde').value;
        let h = _$('rs-hasta').value;
        if (!d || !h) return;
        if (d > h) {
            if (ev?.target?.id === 'rs-desde') {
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
        _$('rs-desde').value = _desde;
        _$('rs-hasta').value = _hasta;
        _$('rs-titulo').innerHTML = _esSemanaCompleta()
            ? `Semana del <strong>${esc(MovComun.fmtDiaLargo(_desde))}</strong> al <strong>${esc(MovComun.fmtDiaLargo(_hasta))}</strong>`
            : `Rango personalizado · <strong>${esc(MovComun.fmtDiaLargo(_desde))}</strong> al
               <strong>${esc(MovComun.fmtDiaLargo(_hasta))}</strong> (${MovComun.diasEntre(_desde, _hasta)} días)`;
    }

    // ── Datos ─────────────────────────────────────────────────────
    async function recargar() {
        _pintarRango();
        try {
            const { data, error } = await db.rpc('fn_resumen_movimientos', {
                p_empresa_id: window.appData.usuario.empresa_id,
                p_desde: _desde, p_hasta: _hasta
            });
            if (error) throw error;
            if (!data?.ok) throw new Error(data?.error || 'Respuesta inválida');
            _data = data;
            _renderKpis();
            _renderTabla();
            _renderPie();
            // Cierre y pago (sql/58): banner, historial y estado de pago de cada técnico
            await ModuloCierreSemanal.actualizar({ desde: _desde, hasta: _hasta, data: _data, cfg: _cfg, alCambiar: recargar });
            _renderTabla();
        } catch (err) {
            console.error('[ResumenSemanal] cargar:', err);
            _$('rs-tabla').innerHTML = errorCarga(err, '54_movimientos_trabajo.sql', 'el resumen semanal');
            _$('rs-kpis').innerHTML = '';
            _$('rs-pie').innerHTML = '';
            _$('rs-cierre-banner').innerHTML = '';
            _$('rs-cierres').innerHTML = '';
        }
    }

    /** Etiqueta de pago bajo el nombre, cuando el rango visible es justo un cierre. */
    function _chipPago(tecnicoId) {
        const e = ModuloCierreSemanal.estadoDe(tecnicoId);
        if (!e) return '';
        return e === 'pagado'
            ? ' <span class="cs-chip cs-chip--ok">Pagado</span>'
            : ' <span class="cs-chip cs-chip--pend">Pago pendiente</span>';
    }

    // ── Pintado ───────────────────────────────────────────────────
    function _renderKpis() {
        const t = _data.total;
        const k = (ico, val, l) => `<div class="tll-kpi"><span class="tll-kpi-icono">${ico}</span>
            <div class="tll-kpi-valor" style="font-size:1.5rem">${esc(val)}</div>
            <div class="tll-kpi-label">${esc(l)}</div></div>`;
        const conPct = _data.tecnicos.some(x => x.pct != null);
        _$('rs-kpis').innerHTML =
            k('💰', _money(_num(t.mo) + _num(t.prod)), 'Total cobrado en el periodo') +
            k('🛠', _money(t.mo_neto), 'Mano de obra neta') +
            k('🧾', _money(_num(t.mo) - _num(t.mo_neto)), 'IVA de la mano de obra') +
            k('📦', _money(t.prod), 'Productos vendidos') +
            k('🤝', conPct ? _money(_data.comisiones) : 'Sin % definido',
              `Comisiones (${_data.base === 'neto' ? 'sobre neto' : 'sobre total'})`);
    }

    function _renderTabla() {
        const cont = _$('rs-tabla');
        const ts = _data.tecnicos;
        if (ts.length === 0) {
            cont.innerHTML = `<div class="placeholder-text">No hay técnicos activos ni movimientos en este periodo.<br>
                Crea empleados con cargo <strong>Mecánico</strong> o registra trabajos en <strong>Control de movimientos</strong>.</div>`;
            return;
        }
        const tot = (campo) => ts.reduce((s, x) => s + _num(x[campo]), 0);
        const hayMov = _num(_data.total.n) > 0;

        cont.innerHTML = `
        ${hayMov ? '' : `<div class="tll-recep-notfound" style="margin-bottom:.8rem">
            No hay movimientos registrados en este periodo.</div>`}
        <table class="tll-tabla mov-tabla">
            <thead><tr>
                <th>Técnico</th><th style="text-align:right">Trabajos</th>
                <th style="text-align:right">Efectivo</th><th style="text-align:right">Débito</th>
                <th style="text-align:right">Crédito</th><th style="text-align:right">Transf.</th>
                <th style="text-align:right">Neto</th><th style="text-align:right">IVA</th>
                <th style="text-align:right">Mano de obra</th><th style="text-align:right">Productos</th>
                <th style="text-align:right">Comisión</th><th></th>
            </tr></thead>
            <tbody>
            ${ts.map(x => `
                <tr>
                    <td class="mov-tec-col">
                        <strong>${esc(x.nombre)}</strong>
                        <div class="mov-sub">
                            ${x.pct != null
                                ? `${esc(x.pct)}% sobre ${_data.base === 'neto' ? 'neto' : 'total'} · `
                                : ''}<a href="#" class="rs-pct" data-id="${x.id}">${x.pct != null ? 'cambiar' : 'definir % de comisión'}</a>${_chipPago(x.id)}
                        </div>
                    </td>
                    <td class="mov-num">${x.n}</td>
                    <td class="mov-num">${_cel(x.ef)}</td><td class="mov-num">${_cel(x.db)}</td>
                    <td class="mov-num">${_cel(x.cr)}</td><td class="mov-num">${_cel(x.tr)}</td>
                    <td class="mov-num">${_cel(x.mo_neto)}</td><td class="mov-num">${_cel(x.mo_iva)}</td>
                    <td class="mov-num"><strong>${_cel(x.mo)}</strong></td>
                    <td class="mov-num">${_cel(x.prod)}</td>
                    <td class="mov-num">${x.comision != null ? `<strong>${_money(x.comision)}</strong>` : '—'}</td>
                    <td style="text-align:right">
                        <button class="tll-btn tll-btn--ghost rs-detalle" data-id="${x.id}" ${x.n ? '' : 'disabled'}>Ver detalle</button>
                    </td>
                </tr>`).join('')}
            </tbody>
            <tfoot><tr>
                <td>Total</td><td class="mov-num">${tot('n')}</td>
                <td class="mov-num">${_money(tot('ef'))}</td><td class="mov-num">${_money(tot('db'))}</td>
                <td class="mov-num">${_money(tot('cr'))}</td><td class="mov-num">${_money(tot('tr'))}</td>
                <td class="mov-num">${_money(tot('mo_neto'))}</td><td class="mov-num">${_money(tot('mo_iva'))}</td>
                <td class="mov-num">${_money(tot('mo'))}</td><td class="mov-num">${_money(tot('prod'))}</td>
                <td class="mov-num">${_money(_data.comisiones)}</td><td></td>
            </tr></tfoot>
        </table>
        <div class="mov-sub" style="margin-top:.5rem">
            Efectivo, débito, crédito y transferencia muestran la <strong>mano de obra</strong> de cada técnico según
            cómo pagó el cliente. Los productos se informan aparte.</div>`;

        cont.querySelectorAll('.rs-detalle').forEach(b =>
            b.addEventListener('click', () => _verDetalle(ts.find(x => x.id === b.dataset.id))));
        cont.querySelectorAll('.rs-pct').forEach(a =>
            a.addEventListener('click', (e) => { e.preventDefault(); _editarPct(ts.find(x => x.id === a.dataset.id)); }));
    }

    const _cel = (n) => (_num(n) === 0 ? '<span class="mov-cero">—</span>' : _money(n));

    function _renderPie() {
        const t = _data.total;
        const filas = MovComun.MEDIOS.map(([k, n]) => `
            <tr><td>${n}</td><td>${_money(t.mo_medio[k])}</td><td>${_money(t.prod_medio[k])}</td>
                <td><strong>${_money(_num(t.mo_medio[k]) + _num(t.prod_medio[k]))}</strong></td></tr>`).join('');
        _$('rs-pie').innerHTML = `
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
                    <tr><td>Mano de obra neta</td><td>${_money(t.mo_neto)}</td></tr>
                    <tr><td>IVA (19%) de la mano de obra</td><td>${_money(_num(t.mo) - _num(t.mo_neto))}</td></tr>
                    <tr><td>Mano de obra con IVA</td><td><strong>${_money(t.mo)}</strong></td></tr>
                    <tr><td>Productos (con IVA)</td><td>${_money(t.prod)}</td></tr>
                    <tr><td>Comisiones del periodo</td><td>${_money(_data.comisiones)}</td></tr>
                </tbody>
                <tfoot><tr><td>Total cobrado</td><td>${_money(_num(t.mo) + _num(t.prod))}</td></tr></tfoot>
            </table>
        </div>`;
    }

    // ── Detalle por técnico ───────────────────────────────────────
    async function _traerDetalle(tecnicoId) {
        const { data, error } = await db.from('taller_movimientos_trabajo')
            .select('*, venta:taller_ventas!venta_id(numero, estado)')
            .eq('empresa_id', window.appData.usuario.empresa_id)
            .eq('tecnico_id', tecnicoId)
            .gte('fecha', _desde).lte('fecha', _hasta)
            .order('fecha').order('created_at');
        if (error) throw error;
        return (data || []).filter(m => m.venta?.estado !== 'anulada');
    }

    async function _verDetalle(t) {
        if (!t) return;
        let filas;
        try { filas = await _traerDetalle(t.id); }
        catch (err) { console.error('[ResumenSemanal] detalle:', err); avisar('No se pudo cargar el detalle', 'error'); return; }

        const sumas = _sumar(filas);
        abrirModal(`
        <div class="tll-modal-header">
            <h3>Detalle de trabajos: ${esc(t.nombre)}</h3>
            <button class="tll-modal-cerrar" onclick="cerrarModal()">✕</button>
        </div>
        <div class="mov-sub" style="margin-bottom:.8rem">
            ${esc(MovComun.fmtDiaLargo(_desde))} al ${esc(MovComun.fmtDiaLargo(_hasta))}</div>
        <div class="tll-tabla-wrap">
        <table class="tll-tabla mov-tabla">
            <thead><tr>
                <th>Fecha</th><th>Trabajo</th><th>Pago</th>
                <th style="text-align:right">Neto</th><th style="text-align:right">IVA</th>
                <th style="text-align:right">Total</th><th style="text-align:right">Producto</th>
            </tr></thead>
            <tbody>
            ${filas.map(m => {
                const n = MovComun.neto(m.monto_mano_obra);
                return `<tr>
                    <td class="mov-mono">${esc(fmtFecha(m.fecha))}</td>
                    <td>${esc(m.descripcion)}${m.patente ? ` <span class="mov-chip">${esc(m.patente)}</span>` : ''}</td>
                    <td><span class="mov-pago mov-pago--${esc(m.medio_pago)}">${esc(MovComun.lbl(MovComun.MEDIOS, m.medio_pago))}</span></td>
                    <td class="mov-num">${_cel(n)}</td><td class="mov-num">${_cel(_num(m.monto_mano_obra) - n)}</td>
                    <td class="mov-num">${_cel(m.monto_mano_obra)}</td><td class="mov-num">${_cel(m.monto_producto)}</td>
                </tr>`;
            }).join('')}
            </tbody>
            <tfoot><tr>
                <td colspan="3">Total · ${filas.length} ${filas.length === 1 ? 'trabajo' : 'trabajos'}</td>
                <td class="mov-num">${_money(sumas.neto)}</td><td class="mov-num">${_money(sumas.iva)}</td>
                <td class="mov-num">${_money(sumas.mo)}</td><td class="mov-num">${_money(sumas.prod)}</td>
            </tr></tfoot>
        </table>
        </div>
        ${t.pct != null ? `<div class="mov-comision-caja">
            Comisión ${esc(t.pct)}% sobre ${_data.base === 'neto' ? 'mano de obra neta' : 'mano de obra total'}:
            <strong>${_money(t.comision)}</strong></div>` : ''}
        <div class="tll-modal-footer">
            <button class="tll-btn tll-btn--ghost" onclick="cerrarModal()">Cerrar</button>
            <button class="tll-btn tll-btn--primary" id="rs-d-imprimir">🖨 Imprimir informe</button>
        </div>`, '820px');

        _$('rs-d-imprimir').addEventListener('click', () => _imprimirInforme(t, filas, sumas));
    }

    function _sumar(filas) {
        return filas.reduce((a, m) => {
            const n = MovComun.neto(m.monto_mano_obra);
            a.neto += n; a.iva += _num(m.monto_mano_obra) - n;
            a.mo += _num(m.monto_mano_obra); a.prod += _num(m.monto_producto);
            return a;
        }, { neto: 0, iva: 0, mo: 0, prod: 0 });
    }

    // ── Comisión del técnico ──────────────────────────────────────
    function _editarPct(t) {
        if (!t) return;
        abrirModal(`
        <div class="tll-modal-header">
            <h3>Comisión de ${esc(t.nombre)}</h3>
            <button class="tll-modal-cerrar" onclick="cerrarModal()">✕</button>
        </div>
        <div class="tll-field">
            <label>Porcentaje sobre la mano de obra</label>
            <input class="tll-input" id="rs-pct-v" type="number" min="0" max="100" step="0.5"
                   value="${t.pct ?? ''}" placeholder="Ej: 40">
            <div class="mov-ayuda">Se calcula sobre la mano de obra ${_cfg.comision_base === 'neto' ? '<strong>neta (sin IVA)</strong>' : '<strong>total (con IVA)</strong>'}
                de sus movimientos. Déjalo vacío si no tiene comisión. Puedes cambiar la base en
                «Semana y comisión».</div>
        </div>
        <div class="tll-modal-footer">
            <button class="tll-btn tll-btn--ghost" onclick="cerrarModal()">Cancelar</button>
            <button class="tll-btn tll-btn--primary" id="rs-pct-ok">Guardar</button>
        </div>`, '460px');

        _$('rs-pct-v').focus();
        _$('rs-pct-ok').addEventListener('click', async () => {
            const raw = _$('rs-pct-v').value.trim();
            const v = raw === '' ? null : _num(raw);
            if (v != null && (v < 0 || v > 100)) { avisar('El porcentaje debe estar entre 0 y 100', 'error'); return; }
            const btn = _$('rs-pct-ok');
            btn.disabled = true;
            try {
                const { error } = await db.from('taller_empleados')
                    .update({ comision_mov_pct: v })
                    .eq('id', t.id).eq('empresa_id', window.appData.usuario.empresa_id);
                if (error) throw error;
                avisar('Comisión guardada');
                cerrarModal();
                await recargar();
            } catch (err) {
                console.error('[ResumenSemanal] pct:', err);
                btn.disabled = false;
                avisar('No se pudo guardar la comisión', 'error');
            }
        });
    }

    // ── Ajustes: día en que parte la semana y base de la comisión ──
    function _abrirAjustes() {
        abrirModal(`
        <div class="tll-modal-header">
            <h3>Semana y comisión</h3>
            <button class="tll-modal-cerrar" onclick="cerrarModal()">✕</button>
        </div>
        <div class="tll-form-grid">
            <div class="tll-field">
                <label>La semana parte el</label>
                <select class="tll-select" id="rs-a-dia">
                    ${MovComun.DIAS.map((d, i) => `<option value="${i}" ${_cfg.semana_inicio === i ? 'selected' : ''}>${d}</option>`).join('')}
                </select>
                <div class="mov-ayuda" id="rs-a-fin"></div>
            </div>
            <div class="tll-field">
                <label>La comisión se calcula sobre</label>
                <select class="tll-select" id="rs-a-base">
                    <option value="neto" ${_cfg.comision_base === 'neto' ? 'selected' : ''}>Mano de obra neta (sin IVA)</option>
                    <option value="total" ${_cfg.comision_base === 'total' ? 'selected' : ''}>Mano de obra total (con IVA)</option>
                </select>
            </div>
        </div>
        <div class="mov-ayuda" style="margin-top:.8rem">
            Esto solo cambia cómo se agrupa y calcula el resumen; no modifica ningún movimiento registrado.
            Siempre puedes ver otro rango con «Desde» y «Hasta».</div>
        <div class="tll-modal-footer">
            <button class="tll-btn tll-btn--ghost" onclick="cerrarModal()">Cancelar</button>
            <button class="tll-btn tll-btn--primary" id="rs-a-ok">Guardar</button>
        </div>`, '520px');

        const pintarFin = () => {
            const i = Number(_$('rs-a-dia').value);
            _$('rs-a-fin').textContent = `Termina el ${MovComun.DIAS[(i + 6) % 7]}.`;
        };
        _$('rs-a-dia').addEventListener('change', pintarFin);
        pintarFin();

        _$('rs-a-ok').addEventListener('click', async () => {
            const btn = _$('rs-a-ok');
            btn.disabled = true;
            try {
                _cfg = await MovComun.guardarConfig({
                    semana_inicio: Number(_$('rs-a-dia').value),
                    comision_base: _$('rs-a-base').value
                });
                avisar('Ajustes guardados');
                cerrarModal();
                _estaSemana();
            } catch (err) {
                console.error('[ResumenSemanal] ajustes:', err);
                btn.disabled = false;
                avisar('No se pudieron guardar los ajustes', 'error');
            }
        });
    }

    // ── Impresión ─────────────────────────────────────────────────
    function _encabezado(titulo) {
        const taller = window.appData.empresa?.nombre || 'Taller';
        return `<h1>${esc(titulo)}</h1>
            <div class="sub">${esc(taller)} · ${esc(MovComun.fmtDiaLargo(_desde))} al ${esc(MovComun.fmtDiaLargo(_hasta))}</div>`;
    }

    function _imprimirInforme(t, filas, s) {
        const cuerpo = `
            ${_encabezado('Informe de trabajos — ' + t.nombre)}
            <table>
                <thead><tr><th>Fecha</th><th>Trabajo</th><th>Patente</th><th>Pago</th>
                    <th class="n">Neto</th><th class="n">IVA (19%)</th><th class="n">Total</th><th class="n">Producto</th></tr></thead>
                <tbody>${filas.map(m => {
                    const n = MovComun.neto(m.monto_mano_obra);
                    return `<tr><td>${esc(fmtFecha(m.fecha))}</td><td>${esc(m.descripcion)}</td>
                        <td>${esc(m.patente || '')}</td>
                        <td>${esc(MovComun.lbl(MovComun.MEDIOS, m.medio_pago))}</td>
                        <td class="n">${_money(n)}</td><td class="n">${_money(_num(m.monto_mano_obra) - n)}</td>
                        <td class="n">${_money(m.monto_mano_obra)}</td>
                        <td class="n">${_num(m.monto_producto) ? _money(m.monto_producto) : ''}</td></tr>`;
                }).join('')}</tbody>
                <tfoot><tr><td colspan="4">Total · ${filas.length} trabajos</td>
                    <td class="n">${_money(s.neto)}</td><td class="n">${_money(s.iva)}</td>
                    <td class="n">${_money(s.mo)}</td><td class="n">${_money(s.prod)}</td></tr></tfoot>
            </table>
            <div class="tot">
                <div>Mano de obra neta<b>${_money(s.neto)}</b></div>
                <div>IVA<b>${_money(s.iva)}</b></div>
                <div>Mano de obra total<b>${_money(s.mo)}</b></div>
                ${t.pct != null ? `<div>Comisión ${esc(t.pct)}% (${_data.base === 'neto' ? 'sobre neto' : 'sobre total'})<b>${_money(t.comision)}</b></div>` : ''}
            </div>
            <div class="firmas"><div>Firma del técnico</div><div>Firma del encargado</div></div>`;
        MovComun.imprimir(`Informe ${t.nombre}`, cuerpo);
    }

    function _imprimirResumen() {
        if (!_data) return;
        const ts = _data.tecnicos.filter(x => x.n > 0 || x.comision);
        const t = _data.total;
        const tot = (campo) => ts.reduce((s, x) => s + _num(x[campo]), 0);
        const cuerpo = `
            ${_encabezado('Resumen de movimientos por técnico')}
            <table>
                <thead><tr><th>Técnico</th><th class="n">Trabajos</th><th class="n">Efectivo</th><th class="n">Débito</th>
                    <th class="n">Crédito</th><th class="n">Transf.</th><th class="n">Neto</th><th class="n">IVA</th>
                    <th class="n">Mano de obra</th><th class="n">Productos</th><th class="n">Comisión</th></tr></thead>
                <tbody>${ts.map(x => `<tr><td>${esc(x.nombre)}${x.pct != null ? ` (${esc(x.pct)}%)` : ''}</td>
                    <td class="n">${x.n}</td><td class="n">${_money(x.ef)}</td><td class="n">${_money(x.db)}</td>
                    <td class="n">${_money(x.cr)}</td><td class="n">${_money(x.tr)}</td>
                    <td class="n">${_money(x.mo_neto)}</td><td class="n">${_money(x.mo_iva)}</td>
                    <td class="n">${_money(x.mo)}</td><td class="n">${_money(x.prod)}</td>
                    <td class="n">${x.comision != null ? _money(x.comision) : '—'}</td></tr>`).join('')}</tbody>
                <tfoot><tr><td>Total</td><td class="n">${tot('n')}</td><td class="n">${_money(tot('ef'))}</td>
                    <td class="n">${_money(tot('db'))}</td><td class="n">${_money(tot('cr'))}</td>
                    <td class="n">${_money(tot('tr'))}</td><td class="n">${_money(tot('mo_neto'))}</td>
                    <td class="n">${_money(tot('mo_iva'))}</td><td class="n">${_money(tot('mo'))}</td>
                    <td class="n">${_money(tot('prod'))}</td><td class="n">${_money(_data.comisiones)}</td></tr></tfoot>
            </table>
            <div class="tot">
                <div>Mano de obra con IVA<b>${_money(t.mo)}</b></div>
                <div>Productos<b>${_money(t.prod)}</b></div>
                <div>Total cobrado<b>${_money(_num(t.mo) + _num(t.prod))}</b></div>
                <div>Comisiones<b>${_money(_data.comisiones)}</b></div>
            </div>
            <div class="firmas"><div>Preparado por</div><div>Revisado por</div></div>`;
        MovComun.imprimir('Resumen de movimientos', cuerpo);
    }

    return { init, recargar, irASemana };

})();
