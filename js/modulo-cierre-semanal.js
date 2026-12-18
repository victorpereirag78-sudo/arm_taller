// ================================================================
// modulo-cierre-semanal.js — Cierre y pago semanal a los técnicos
// Cuelga del Resumen semanal: congela las cifras de un periodo, permite
// ajustar (bono / anticipo), marcar a cada técnico como pagado (y dejar el
// egreso en Caja) e imprimir el comprobante con firmas. Con el periodo
// cerrado no se registran ni anulan trabajos de esas fechas (candado en la
// base); para tocarlos hay que reabrir el cierre.
// Datos y reglas: sql/58_cierre_semanal.sql. El navegador solo lee las
// tablas; todo lo que cambia pasa por funciones del servidor.
// ================================================================

const ModuloCierreSemanal = (() => {

    const MEDIOS_PAGO = [
        ['efectivo', 'Efectivo'], ['transferencia', 'Transferencia'],
        ['cheque', 'Cheque'],     ['otro', 'Otro']
    ];
    const SEL = '*, pagos:taller_cierres_pagos(*)';

    let _disponible = true;     // false si falta sql/58
    let _ctx        = null;     // { desde, hasta, data, cfg, alCambiar }
    let _solapados  = [];       // cierres vigentes que tocan el rango visible
    let _recientes  = [];

    const _num   = MovComun.num;
    const _$     = (id) => document.getElementById(id);
    const _money = (n) => (_num(n) < 0 ? '−' + fmtCLP(Math.abs(_num(n))) : fmtCLP(n));   // −$17.563, no $-17.563
    const _emp   = () => window.appData.usuario.empresa_id;
    const _usr   = () => window.appData.usuario.rut;
    const _dia   = (s) => MovComun.fmtDiaLargo(s);
    const _lblPago = (k) => MovComun.lbl(MEDIOS_PAGO, k);

    /** +$15.000 / −$20.000 / — */
    function _ajusteTxt(n) {
        const v = _num(n);
        if (v === 0) return '<span class="mov-cero">—</span>';
        return `<span class="${v < 0 ? 'cs-neg' : 'cs-pos'}">${v < 0 ? '−' : '+'}${_money(Math.abs(v))}</span>`;
    }

    async function _rpc(fn, args) {
        const { data, error } = await db.rpc(fn, { p_empresa_id: _emp(), ...args });
        if (error) throw error;
        if (!data?.ok) throw new Error(data?.error || 'No se pudo completar la acción');
        return data;
    }

    // ── Datos ─────────────────────────────────────────────────────
    async function _traerSolapados() {
        const { data, error } = await db.from('taller_cierres_semanales').select(SEL)
            .eq('empresa_id', _emp()).eq('estado', 'cerrado')
            .lte('desde', _ctx.hasta).gte('hasta', _ctx.desde)
            .order('desde');
        if (error) throw error;
        return data || [];
    }

    async function _traerRecientes() {
        const { data, error } = await db.from('taller_cierres_semanales').select(SEL)
            .eq('empresa_id', _emp()).eq('estado', 'cerrado')
            .order('desde', { ascending: false }).limit(12);
        if (error) throw error;
        return data || [];
    }

    function _estadoPagos(c) {
        const ps = c.pagos || [];
        const pend = ps.filter(p => p.estado_pago !== 'pagado');
        return {
            n: ps.length,
            pagados: ps.length - pend.length,
            pendientes: pend.length,
            montoPendiente: pend.reduce((s, p) => s + _num(p.total_pagar), 0),
            montoPagado: ps.filter(p => p.estado_pago === 'pagado').reduce((s, p) => s + _num(p.total_pagar), 0)
        };
    }

    /** El Resumen semanal avisa cada vez que carga o cambia el rango. */
    async function actualizar(ctx) {
        _ctx = ctx;
        try {
            [_solapados, _recientes] = await Promise.all([_traerSolapados(), _traerRecientes()]);
            _disponible = true;
        } catch (err) {
            // Sin sql/58 (o sin permiso) el resumen sigue funcionando, sin cierres
            console.warn('[CierreSemanal] no disponible:', err.message);
            _disponible = false; _solapados = []; _recientes = [];
        }
        _pintar();
    }

    /** Estado de pago de un técnico si el rango visible es exactamente un cierre: 'pagado' | 'pendiente' | null */
    function estadoDe(tecnicoId) {
        if (!_ctx) return null;
        const c = _solapados.find(x => x.desde === _ctx.desde && x.hasta === _ctx.hasta);
        return c?.pagos?.find(p => p.tecnico_id === tecnicoId)?.estado_pago || null;
    }

    // ── Pintado en el Resumen semanal ─────────────────────────────
    function _pintar() {
        const btn = _$('rs-cerrar');
        if (btn) {
            btn.style.display = _disponible ? '' : 'none';
            const cerrado = _solapados.length > 0;
            btn.disabled = cerrado;
            btn.title = cerrado ? 'Este rango ya tiene un cierre. Míralo en el aviso de abajo.' : '';
        }
        _pintarBanner();
        _pintarHistorial();
    }

    function _pintarBanner() {
        const el = _$('rs-cierre-banner');
        if (!el) return;
        if (!_disponible || _solapados.length === 0) { el.innerHTML = ''; return; }
        el.innerHTML = _solapados.map(c => {
            const r = _estadoPagos(c);
            const exacto = c.desde === _ctx.desde && c.hasta === _ctx.hasta;
            return `
            <div class="cs-banner ${r.pendientes ? 'cs-banner--pend' : 'cs-banner--ok'}">
                <div>
                    <strong>🔒 ${exacto ? 'Semana cerrada' : 'Este rango incluye un periodo cerrado'}</strong>
                    <div class="mov-sub">${esc(_dia(c.desde))} al ${esc(_dia(c.hasta))} ·
                        ${r.pendientes
                            ? `pagado a ${r.pagados} de ${r.n} · <strong>pendiente ${esc(_money(r.montoPendiente))}</strong>`
                            : `todo pagado (${esc(_money(r.montoPagado))})`}</div>
                </div>
                <button class="tll-btn tll-btn--ghost cs-ver" data-id="${esc(c.id)}">Ver cierre y pagos</button>
            </div>`;
        }).join('');
        el.querySelectorAll('.cs-ver').forEach(b => b.addEventListener('click', () => ver(b.dataset.id)));
    }

    function _pintarHistorial() {
        const el = _$('rs-cierres');
        if (!el) return;
        if (!_disponible) { el.innerHTML = ''; return; }
        if (_recientes.length === 0) {
            el.innerHTML = `<div class="mov-card" style="margin-top:1rem">
                <div class="mov-card-titulo">Cierres y pagos</div>
                <div class="mov-sub">Aún no hay semanas cerradas. Usa «Cerrar y pagar semana» para dejar constancia
                    de lo que se le pagó a cada técnico.</div></div>`;
            return;
        }
        el.innerHTML = `
        <div class="mov-card" style="margin-top:1rem">
            <div class="mov-card-titulo">Cierres y pagos recientes</div>
            <div class="tll-tabla-wrap">
            <table class="tll-tabla mov-tabla">
                <thead><tr>
                    <th>Periodo</th><th style="text-align:right">Trabajos</th>
                    <th style="text-align:right">Comisiones</th><th style="text-align:right">Ajustes</th>
                    <th style="text-align:right">Total a pagar</th><th>Pago</th><th></th>
                </tr></thead>
                <tbody>
                ${_recientes.map(c => {
                    const r = _estadoPagos(c);
                    return `<tr>
                        <td class="mov-mono">${esc(fmtFecha(c.desde))} → ${esc(fmtFecha(c.hasta))}</td>
                        <td class="mov-num">${esc(c.n_trabajos)}</td>
                        <td class="mov-num">${_money(c.total_comisiones)}</td>
                        <td class="mov-num">${_ajusteTxt(c.total_ajustes)}</td>
                        <td class="mov-num"><strong>${_money(c.total_a_pagar)}</strong></td>
                        <td>${r.pendientes
                            ? `<span class="cs-chip cs-chip--pend">Pendiente ${esc(_money(r.montoPendiente))}</span>`
                            : '<span class="cs-chip cs-chip--ok">Pagada</span>'}</td>
                        <td style="text-align:right"><button class="tll-btn tll-btn--ghost cs-ver" data-id="${esc(c.id)}">Ver</button></td>
                    </tr>`;
                }).join('')}
                </tbody>
            </table></div>
        </div>`;
        el.querySelectorAll('.cs-ver').forEach(b => b.addEventListener('click', () => ver(b.dataset.id)));
    }

    // ── Cerrar la semana ──────────────────────────────────────────
    async function abrir() {
        if (!_ctx?.data) return;
        const { desde, hasta, data, cfg } = _ctx;
        const hoy = MovComun.hoy();

        if (_solapados.length) { avisar('Este rango ya tiene un cierre: míralo en el aviso de arriba', 'error'); return; }
        if (hasta > hoy) {
            avisar('La semana aún no termina. Cambia «Hasta» a hoy o a una fecha anterior para cerrarla', 'error');
            return;
        }
        const ts = data.tecnicos.filter(t => _num(t.n) > 0);
        if (ts.length === 0) { avisar('No hay trabajos en este periodo: no hay nada que cerrar', 'error'); return; }

        let caja = null;
        if (MovComun.usaCaja()) {
            try { caja = await MovComun.cajaAbierta(); } catch (err) { console.warn('[CierreSemanal] caja:', err.message); }
        }

        const baseTxt = cfg.comision_base === 'neto' ? 'neto' : 'total';
        const tarjeta = (t) => {
            const com = t.comision != null ? _num(t.comision) : 0;
            return `
            <div class="cs-tec" data-id="${esc(t.id)}" data-com="${com}">
                <div class="cs-tec-cab">
                    <div>
                        <strong>${esc(t.nombre)}</strong>
                        <div class="mov-sub">${esc(t.n)} ${t.n === 1 ? 'trabajo' : 'trabajos'} ·
                            mano de obra neta ${esc(_money(t.mo_neto))} ·
                            ${t.pct != null ? `${esc(t.pct)}% sobre ${baseTxt}`
                                            : '<span class="cs-alerta">sin % de comisión definido</span>'}</div>
                    </div>
                    <div class="cs-monto"><span>Comisión</span><strong>${esc(_money(com))}</strong></div>
                </div>
                <div class="cs-tec-fila">
                    <div class="tll-field"><label>Ajuste $ (+ bono / − anticipo)</label>
                        <input class="tll-input cs-aj" type="number" step="1" inputmode="numeric" placeholder="0"></div>
                    <div class="tll-field"><label>Motivo del ajuste</label>
                        <input class="tll-input cs-mot" maxlength="80" placeholder="Anticipo, bono, descuento…"></div>
                    <div class="cs-monto cs-monto--pagar"><span>A pagar</span><strong class="cs-pagar">${esc(_money(com))}</strong></div>
                </div>
                <div class="cs-tec-fila cs-tec-pago">
                    <label class="cs-chk"><input type="checkbox" class="cs-pg" checked> Pagar ahora</label>
                    <select class="tll-select cs-medio">
                        ${MEDIOS_PAGO.map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}
                    </select>
                </div>
            </div>`;
        };

        const cajaHtml = !MovComun.usaCaja() ? '' : caja
            ? `<label class="cs-chk cs-caja"><input type="checkbox" id="cs-caja" checked>
                   Registrar los pagos como egreso en la Caja N° ${esc(caja.numero)}</label>`
            : `<div class="mov-sub cs-caja">No hay caja abierta: los pagos no quedarán registrados en Caja.</div>`;

        abrirModal(`
        <div class="tll-modal-header">
            <h3>Cerrar y pagar la semana</h3>
            <button class="tll-modal-cerrar" onclick="cerrarModal()">✕</button>
        </div>
        <div class="mov-sub" style="margin-bottom:.7rem">
            ${esc(_dia(desde))} al ${esc(_dia(hasta))} · ${esc(data.total.n)} trabajos ·
            comisión sobre mano de obra ${cfg.comision_base === 'neto' ? 'neta (sin IVA)' : 'total (con IVA)'}</div>
        <div class="cs-aviso">🔒 Al cerrar, las cifras quedan fijas: no se podrán registrar ni anular trabajos de estas
            fechas mientras el cierre esté vigente. Se puede reabrir si aún no hay pagos registrados.</div>
        <div class="cs-lista">${ts.map(tarjeta).join('')}</div>
        <div class="tll-form-grid" style="margin-top:.9rem">
            <div class="tll-field"><label for="cs-fecha">Fecha de pago</label>
                <input class="tll-input" type="date" id="cs-fecha" value="${hoy}" max="${hoy}"></div>
            <div class="tll-field"><label for="cs-obs">Observación (opcional)</label>
                <input class="tll-input" id="cs-obs" maxlength="200" placeholder="Ej: pagado en la oficina"></div>
        </div>
        ${cajaHtml}
        <div class="cs-totales" id="cs-totales"></div>
        <div class="tll-modal-footer">
            <button class="tll-btn tll-btn--ghost" onclick="cerrarModal()">Cancelar</button>
            <button class="tll-btn tll-btn--primary" id="cs-ok">Cerrar semana</button>
        </div>`, '920px');

        const tarjetas = () => [...document.querySelectorAll('.cs-tec')];
        const leer = (el) => {
            const com = _num(el.dataset.com);
            const aj = _num(el.querySelector('.cs-aj').value);
            return {
                id: el.dataset.id, com, aj, total: com + aj,
                motivo: el.querySelector('.cs-mot').value.trim(),
                pagar: el.querySelector('.cs-pg').checked,
                medio: el.querySelector('.cs-medio').value
            };
        };

        const recalcular = () => {
            let com = 0, aj = 0, tot = 0, ahora = 0, nAhora = 0, invalido = false;
            tarjetas().forEach(el => {
                const t = leer(el);
                const neg = t.total < 0;
                invalido = invalido || neg;
                const out = el.querySelector('.cs-pagar');
                out.textContent = _money(t.total);
                out.classList.toggle('cs-neg', neg);
                el.querySelector('.cs-medio').disabled = !t.pagar;
                com += t.com; aj += t.aj; tot += t.total;
                if (t.pagar && !neg) { ahora += t.total; nAhora++; }
            });
            _$('cs-totales').innerHTML = `
                <div>Comisiones <strong>${esc(_money(com))}</strong></div>
                <div>Ajustes <strong>${aj === 0 ? '—' : (aj < 0 ? '−' : '+') + esc(_money(Math.abs(aj)))}</strong></div>
                <div>Total a pagar <strong>${esc(_money(tot))}</strong></div>
                <div>Se paga ahora <strong>${esc(_money(ahora))}</strong>
                    <span class="mov-sub">(${nAhora} ${nAhora === 1 ? 'técnico' : 'técnicos'})</span></div>
                ${invalido ? '<div class="cs-alerta">Un ajuste deja el total a pagar en negativo.</div>' : ''}`;
            const ok = _$('cs-ok');
            ok.disabled = invalido;
            ok.textContent = nAhora ? `Cerrar semana y registrar ${nAhora} ${nAhora === 1 ? 'pago' : 'pagos'}` : 'Cerrar semana';
        };

        document.querySelector('.cs-lista').addEventListener('input', recalcular);
        document.querySelector('.cs-lista').addEventListener('change', recalcular);
        recalcular();

        _$('cs-ok').addEventListener('click', async () => {
            const btn = _$('cs-ok');
            const fechaPago = _$('cs-fecha').value || hoy;
            const regCaja = !!_$('cs-caja')?.checked;
            const pagos = tarjetas().map(el => {
                const t = leer(el);
                return {
                    tecnico_id: t.id, ajuste: t.aj, ajuste_motivo: t.motivo || null,
                    pagar: t.pagar, medio_pago: t.medio, fecha_pago: fechaPago,
                    registrar_caja: regCaja && t.pagar
                };
            });
            btn.disabled = true;
            try {
                const r = await _rpc('fn_cerrar_semana', {
                    p_desde: desde, p_hasta: hasta, p_pagos: pagos,
                    p_observacion: _$('cs-obs').value.trim() || null, p_usuario: _usr()
                });
                avisar(r.pagados
                    ? `Semana cerrada · ${r.pagados} ${r.pagados === 1 ? 'pago registrado' : 'pagos registrados'}`
                    : 'Semana cerrada · queda pendiente el pago');
                cerrarModal();
                await _ctx.alCambiar();
            } catch (err) {
                console.error('[CierreSemanal] cerrar:', err);
                btn.disabled = false;
                avisar(err.message || 'No se pudo cerrar la semana', 'error');
            }
        });
    }

    // ── Ver un cierre y sus pagos ─────────────────────────────────
    async function _traerCierre(id) {
        const { data, error } = await db.from('taller_cierres_semanales').select(SEL)
            .eq('id', id).eq('empresa_id', _emp()).single();
        if (error) throw error;
        data.pagos = (data.pagos || []).slice().sort((a, b) => a.tecnico_nombre.localeCompare(b.tecnico_nombre));
        return data;
    }

    async function ver(id) {
        let c;
        try { c = await _traerCierre(id); }
        catch (err) { console.error('[CierreSemanal] ver:', err); avisar('No se pudo cargar el cierre', 'error'); return; }

        const r = _estadoPagos(c);
        const caja = (p) => p.caja_mov_id ? ' · en Caja' : '';
        const tarjeta = (p) => {
            const pagado = p.estado_pago === 'pagado';
            return `
            <div class="cs-tec">
                <div class="cs-tec-cab">
                    <div>
                        <strong>${esc(p.tecnico_nombre)}</strong>
                        <div class="mov-sub">${esc(p.n)} ${p.n === 1 ? 'trabajo' : 'trabajos'} · M. obra neta ${esc(_money(p.mo_neto))}</div>
                        <div class="mov-sub">${p.pct != null ? `${esc(p.pct)}% sobre ${c.base === 'neto' ? 'neto' : 'total'}` : 'sin % de comisión'}</div>
                    </div>
                    <div class="cs-estado">${pagado
                        ? `<span class="cs-chip cs-chip--ok">Pagado</span>
                           <div class="mov-sub">${esc(fmtFecha(p.fecha_pago))} · ${esc(_lblPago(p.medio_pago))}${caja(p)}</div>`
                        : '<span class="cs-chip cs-chip--pend">Pendiente</span>'}</div>
                </div>
                <div class="cs-cifras">
                    <div><span>Comisión</span><strong>${_money(p.comision)}</strong></div>
                    <div><span>Ajuste</span><strong>${_ajusteTxt(p.ajuste)}</strong>
                        ${p.ajuste_motivo ? `<small>${esc(p.ajuste_motivo)}</small>` : ''}</div>
                    <div class="cs-monto--pagar"><span>A pagar</span><strong>${_money(p.total_pagar)}</strong></div>
                </div>
                <div class="cs-acciones">${pagado
                    ? `<button class="tll-btn tll-btn--ghost cs-deshacer" data-id="${esc(p.id)}">Deshacer pago</button>`
                    : `<button class="tll-btn tll-btn--primary cs-pagar-uno" data-id="${esc(p.id)}">Pagar</button>
                       <button class="tll-btn tll-btn--ghost cs-ajustar" data-id="${esc(p.id)}">Ajustar</button>`}
                    <button class="tll-btn tll-btn--ghost cs-comprobante" data-id="${esc(p.id)}"
                            title="Imprimir el comprobante de ${esc(p.tecnico_nombre)}">🖨 Comprobante</button></div>
            </div>`;
        };

        abrirModal(`
        <div class="tll-modal-header">
            <h3>Cierre del ${esc(fmtFecha(c.desde))} al ${esc(fmtFecha(c.hasta))}</h3>
            <button class="tll-modal-cerrar" onclick="cerrarModal()">✕</button>
        </div>
        <div class="mov-sub" style="margin-bottom:.8rem">
            Cerrado el ${esc(fmtFechaHora(c.created_at))}${c.cerrado_por ? ` por ${esc(c.cerrado_por)}` : ''} ·
            ${esc(c.n_trabajos)} trabajos · mano de obra neta ${esc(_money(c.total_mo_neto))}
            ${c.observacion ? `<br>Observación: ${esc(c.observacion)}` : ''}</div>
        <div class="cs-resumen">
            <div>Comisiones<strong>${_money(c.total_comisiones)}</strong></div>
            <div>Ajustes<strong>${_ajusteTxt(c.total_ajustes)}</strong></div>
            <div>Total a pagar<strong>${_money(c.total_a_pagar)}</strong></div>
            <div>Pagado<strong>${_money(r.montoPagado)}</strong></div>
            <div class="${r.pendientes ? 'cs-resumen--pend' : ''}">Pendiente<strong>${_money(r.montoPendiente)}</strong></div>
        </div>
        <div class="cs-lista cs-lista--det">${c.pagos.map(tarjeta).join('')}</div>
        <div class="tll-modal-footer cs-pie">
            <button class="tll-btn tll-btn--danger" id="cs-reabrir"
                ${r.pagados ? 'disabled title="Deshaz los pagos para poder reabrir la semana"' : ''}>Reabrir semana</button>
            <span style="flex:1"></span>
            <button class="tll-btn tll-btn--ghost" onclick="cerrarModal()">Cerrar</button>
            <button class="tll-btn tll-btn--ghost" id="cs-imprimir">🖨 Resumen del cierre</button>
            <button class="tll-btn tll-btn--primary" id="cs-imprimir-tec">🖨 Comprobantes de los técnicos</button>
        </div>`, '960px');

        const pagoDe = (btn) => c.pagos.find(p => p.id === btn.dataset.id);
        document.querySelectorAll('.cs-pagar-uno').forEach(b => b.addEventListener('click', () => _pagar(c, pagoDe(b))));
        document.querySelectorAll('.cs-ajustar').forEach(b => b.addEventListener('click', () => _ajustar(c, pagoDe(b))));
        document.querySelectorAll('.cs-deshacer').forEach(b => b.addEventListener('click', () => _deshacer(c, pagoDe(b))));
        _$('cs-reabrir').addEventListener('click', () => _reabrir(c));
        document.querySelectorAll('.cs-comprobante').forEach(b => b.addEventListener('click', () => _imprimirTecnicos(c, [pagoDe(b)])));
        _$('cs-imprimir').addEventListener('click', () => _imprimir(c));
        _$('cs-imprimir-tec').addEventListener('click', () => _imprimirTecnicos(c, c.pagos));
    }

    /** Termina una acción sobre un pago: recarga el Resumen y vuelve a abrir el cierre actualizado. */
    async function _volver(c) {
        await _ctx?.alCambiar?.();   // sin _ctx si se abrió el cierre desde el Dashboard antes de cargar el Resumen
        await ver(c.id);
    }

    // ── Pagar a un técnico ────────────────────────────────────────
    async function _pagar(c, p) {
        if (!p) return;
        let caja = null;
        if (MovComun.usaCaja()) {
            try { caja = await MovComun.cajaAbierta(); } catch (err) { console.warn('[CierreSemanal] caja:', err.message); }
        }
        const hoy = MovComun.hoy();
        abrirModal(`
        <div class="tll-modal-header">
            <h3>Pagar a ${esc(p.tecnico_nombre)}</h3>
            <button class="tll-modal-cerrar" onclick="cerrarModal()">✕</button>
        </div>
        <div class="cs-grande">${esc(_money(p.total_pagar))}</div>
        <div class="mov-sub" style="text-align:center;margin-bottom:.9rem">
            Comisión ${esc(_money(p.comision))}${_num(p.ajuste) ? ` · ajuste ${_num(p.ajuste) < 0 ? '−' : '+'}${esc(_money(Math.abs(_num(p.ajuste))))}` : ''}
            · semana ${esc(fmtFecha(c.desde))} al ${esc(fmtFecha(c.hasta))}</div>
        <div class="tll-form-grid">
            <div class="tll-field"><label for="cs-p-medio">Cómo se paga</label>
                <select class="tll-select" id="cs-p-medio">
                    ${MEDIOS_PAGO.map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select></div>
            <div class="tll-field"><label for="cs-p-fecha">Fecha de pago</label>
                <input class="tll-input" type="date" id="cs-p-fecha" value="${hoy}" max="${hoy}"></div>
        </div>
        ${!MovComun.usaCaja() ? '' : caja
            ? `<label class="cs-chk cs-caja"><input type="checkbox" id="cs-p-caja" checked>
                   Registrar como egreso en la Caja N° ${esc(caja.numero)}</label>`
            : '<div class="mov-sub cs-caja">No hay caja abierta: el pago no quedará registrado en Caja.</div>'}
        <div class="tll-modal-footer">
            <button class="tll-btn tll-btn--ghost" id="cs-p-cancelar">Cancelar</button>
            <button class="tll-btn tll-btn--primary" id="cs-p-ok">Confirmar pago</button>
        </div>`, '480px');

        _$('cs-p-cancelar').addEventListener('click', () => ver(c.id));
        _$('cs-p-ok').addEventListener('click', async () => {
            const btn = _$('cs-p-ok');
            btn.disabled = true;
            try {
                await _rpc('fn_pagar_cierre_tecnico', {
                    p_pago_id: p.id, p_medio_pago: _$('cs-p-medio').value,
                    p_fecha_pago: _$('cs-p-fecha').value || hoy,
                    p_registrar_caja: !!_$('cs-p-caja')?.checked, p_usuario: _usr()
                });
                avisar(`Pago registrado · ${p.tecnico_nombre}`);
                await _volver(c);
            } catch (err) {
                console.error('[CierreSemanal] pagar:', err);
                btn.disabled = false;
                avisar(err.message || 'No se pudo registrar el pago', 'error');
            }
        });
    }

    // ── Ajustar (mientras esté pendiente) ─────────────────────────
    function _ajustar(c, p) {
        if (!p) return;
        abrirModal(`
        <div class="tll-modal-header">
            <h3>Ajuste de ${esc(p.tecnico_nombre)}</h3>
            <button class="tll-modal-cerrar" onclick="cerrarModal()">✕</button>
        </div>
        <div class="tll-form-grid">
            <div class="tll-field"><label for="cs-a-aj">Ajuste $ (+ bono / − anticipo)</label>
                <input class="tll-input" id="cs-a-aj" type="number" step="1" inputmode="numeric"
                       value="${_num(p.ajuste) || ''}" placeholder="0"></div>
            <div class="tll-field"><label for="cs-a-mot">Motivo</label>
                <input class="tll-input" id="cs-a-mot" maxlength="80" value="${esc(p.ajuste_motivo || '')}"
                       placeholder="Anticipo, bono, descuento…"></div>
        </div>
        <div class="mov-comision-caja" id="cs-a-prev"></div>
        <div class="tll-modal-footer">
            <button class="tll-btn tll-btn--ghost" id="cs-a-cancelar">Cancelar</button>
            <button class="tll-btn tll-btn--primary" id="cs-a-ok">Guardar ajuste</button>
        </div>`, '500px');

        const prev = () => {
            const total = _num(p.comision) + _num(_$('cs-a-aj').value);
            _$('cs-a-prev').innerHTML = `Comisión ${esc(_money(p.comision))} → a pagar
                <strong class="${total < 0 ? 'cs-neg' : ''}">${esc(_money(total))}</strong>`;
            _$('cs-a-ok').disabled = total < 0;
        };
        _$('cs-a-aj').addEventListener('input', prev);
        prev();
        _$('cs-a-aj').focus();

        _$('cs-a-cancelar').addEventListener('click', () => ver(c.id));
        _$('cs-a-ok').addEventListener('click', async () => {
            const btn = _$('cs-a-ok');
            btn.disabled = true;
            try {
                await _rpc('fn_ajustar_pago_cierre', {
                    p_pago_id: p.id, p_ajuste: _num(_$('cs-a-aj').value), p_motivo: _$('cs-a-mot').value.trim() || null
                });
                avisar('Ajuste guardado');
                await _volver(c);
            } catch (err) {
                console.error('[CierreSemanal] ajustar:', err);
                btn.disabled = false;
                avisar(err.message || 'No se pudo guardar el ajuste', 'error');
            }
        });
    }

    // ── Deshacer un pago ──────────────────────────────────────────
    function _deshacer(c, p) {
        if (!p) return;
        abrirModal(`
        <div class="tll-modal-header">
            <h3>Deshacer el pago de ${esc(p.tecnico_nombre)}</h3>
            <button class="tll-modal-cerrar" onclick="cerrarModal()">✕</button>
        </div>
        <div class="mov-ayuda">
            Se pagaron <strong>${esc(_money(p.total_pagar))}</strong> el ${esc(fmtFecha(p.fecha_pago))}
            (${esc(_lblPago(p.medio_pago))}). El pago vuelve a quedar <strong>pendiente</strong>.
            ${p.caja_mov_id ? 'Como salió de Caja, se registra un ingreso que devuelve ese dinero en la caja abierta.' : ''}</div>
        <div class="tll-modal-footer">
            <button class="tll-btn tll-btn--ghost" id="cs-d-cancelar">Cancelar</button>
            <button class="tll-btn tll-btn--danger" id="cs-d-ok">Deshacer pago</button>
        </div>`, '500px');

        _$('cs-d-cancelar').addEventListener('click', () => ver(c.id));
        _$('cs-d-ok').addEventListener('click', async () => {
            const btn = _$('cs-d-ok');
            btn.disabled = true;
            try {
                await _rpc('fn_deshacer_pago_cierre', { p_pago_id: p.id, p_usuario: _usr() });
                avisar('Pago deshecho');
                await _volver(c);
            } catch (err) {
                console.error('[CierreSemanal] deshacer:', err);
                btn.disabled = false;
                avisar(err.message || 'No se pudo deshacer el pago', 'error');
            }
        });
    }

    // ── Reabrir la semana ─────────────────────────────────────────
    function _reabrir(c) {
        abrirModal(`
        <div class="tll-modal-header">
            <h3>Reabrir la semana</h3>
            <button class="tll-modal-cerrar" onclick="cerrarModal()">✕</button>
        </div>
        <div class="mov-ayuda" style="margin-bottom:.8rem">
            La semana del <strong>${esc(fmtFecha(c.desde))} al ${esc(fmtFecha(c.hasta))}</strong> vuelve a poder editarse
            (registrar o anular trabajos). El cierre queda en el historial como anulado y tendrás que cerrarla de nuevo.</div>
        <div class="tll-field"><label for="cs-r-mot">Motivo</label>
            <input class="tll-input" id="cs-r-mot" maxlength="120" placeholder="Ej: faltó registrar un trabajo"></div>
        <div class="tll-modal-footer">
            <button class="tll-btn tll-btn--ghost" id="cs-r-cancelar">Cancelar</button>
            <button class="tll-btn tll-btn--danger" id="cs-r-ok">Reabrir semana</button>
        </div>`, '500px');

        _$('cs-r-mot').focus();
        _$('cs-r-cancelar').addEventListener('click', () => ver(c.id));
        _$('cs-r-ok').addEventListener('click', async () => {
            const btn = _$('cs-r-ok');
            btn.disabled = true;
            try {
                await _rpc('fn_reabrir_cierre', {
                    p_cierre_id: c.id, p_motivo: _$('cs-r-mot').value.trim() || null, p_usuario: _usr()
                });
                avisar('Semana reabierta');
                cerrarModal();
                await _ctx?.alCambiar?.();
            } catch (err) {
                console.error('[CierreSemanal] reabrir:', err);
                btn.disabled = false;
                avisar(err.message || 'No se pudo reabrir la semana', 'error');
            }
        });
    }

    // ── Comprobante imprimible ────────────────────────────────────
    function _imprimir(c) {
        const taller = window.appData.empresa?.nombre || 'Taller';
        const ps = c.pagos;
        const suma = (campo) => ps.reduce((s, p) => s + _num(p[campo]), 0);
        const ajTxt = (v) => (_num(v) === 0 ? '' : `${_num(v) < 0 ? '−' : '+'}${_money(Math.abs(_num(v)))}`);
        const cuerpo = `
            <h1>Cierre semanal — pago a técnicos</h1>
            <div class="sub">${esc(taller)} · ${esc(_dia(c.desde))} al ${esc(_dia(c.hasta))} ·
                cerrado el ${esc(fmtFechaHora(c.created_at))}${c.cerrado_por ? ` por ${esc(c.cerrado_por)}` : ''}</div>
            <table>
                <thead><tr><th>Técnico</th><th class="n">Trabajos</th><th class="n">M. obra neta</th><th class="n">%</th>
                    <th class="n">Comisión</th><th class="n">Ajuste</th><th class="n">A pagar</th>
                    <th>Pago</th><th>Recibí conforme</th></tr></thead>
                <tbody>${ps.map(p => `<tr>
                    <td>${esc(p.tecnico_nombre)}</td><td class="n">${esc(p.n)}</td>
                    <td class="n">${_money(p.mo_neto)}</td><td class="n">${p.pct != null ? esc(p.pct) + '%' : '—'}</td>
                    <td class="n">${_money(p.comision)}</td>
                    <td class="n">${esc(ajTxt(p.ajuste))}${p.ajuste_motivo ? `<br><small>${esc(p.ajuste_motivo)}</small>` : ''}</td>
                    <td class="n"><b>${_money(p.total_pagar)}</b></td>
                    <td>${p.estado_pago === 'pagado'
                        ? `Pagado ${esc(fmtFecha(p.fecha_pago))}<br><small>${esc(_lblPago(p.medio_pago))}</small>` : 'Pendiente'}</td>
                    <td style="height:46px;min-width:150px"></td></tr>`).join('')}</tbody>
                <tfoot><tr><td>Total</td><td class="n">${suma('n')}</td><td class="n">${_money(suma('mo_neto'))}</td><td></td>
                    <td class="n">${_money(suma('comision'))}</td><td class="n">${esc(ajTxt(suma('ajuste')))}</td>
                    <td class="n">${_money(suma('total_pagar'))}</td><td colspan="2"></td></tr></tfoot>
            </table>
            <div class="tot">
                <div>Mano de obra neta<b>${_money(c.total_mo_neto)}</b></div>
                <div>Comisiones<b>${_money(c.total_comisiones)}</b></div>
                <div>Total a pagar<b>${_money(c.total_a_pagar)}</b></div>
            </div>
            ${c.observacion ? `<div class="sub" style="margin-top:10px">Observación: ${esc(c.observacion)}</div>` : ''}
            <div class="firmas"><div>Preparado por</div><div>Revisado por</div></div>`;
        MovComun.imprimir('Cierre semanal', cuerpo);
    }

    // ── Comprobante individual por técnico ────────────────────────
    // Es la hoja que se le entrega a cada técnico: el detalle de sus trabajos del
    // periodo y la liquidación (comisión, ajuste, total a pagar). Como el periodo
    // cerrado tiene el candado, los trabajos listados son los mismos que dieron
    // las cifras congeladas del cierre.
    async function _traerTrabajos(c) {
        const { data, error } = await db.from('taller_movimientos_trabajo')
            .select('tecnico_id, fecha, descripcion, patente, medio_pago, monto_mano_obra, venta:taller_ventas!venta_id(estado)')
            .eq('empresa_id', _emp())
            .in('tecnico_id', c.pagos.map(p => p.tecnico_id))
            .gte('fecha', c.desde).lte('fecha', c.hasta)
            .order('fecha').order('created_at');
        if (error) throw error;
        const por = new Map();
        for (const m of data || []) {
            if (m.venta?.estado === 'anulada') continue;
            if (!por.has(m.tecnico_id)) por.set(m.tecnico_id, []);
            por.get(m.tecnico_id).push(m);
        }
        return por;
    }

    function _hojaTecnico(c, p, filas) {
        const taller = window.appData.empresa?.nombre || 'Taller';
        const netoDe = (m) => MovComun.neto(m.monto_mano_obra);
        const sNeto = filas.reduce((s, m) => s + netoDe(m), 0);
        const sMo   = filas.reduce((s, m) => s + _num(m.monto_mano_obra), 0);
        const base  = c.base === 'neto' ? 'mano de obra neta' : 'mano de obra total';
        const ajuste = _num(p.ajuste);
        const cuadra = filas.length === _num(p.n) && Math.abs(sNeto - _num(p.mo_neto)) < 1;
        const pagado = p.estado_pago === 'pagado';

        return `<div class="hoja">
            <div class="cab">
                <div><h1>Comprobante de pago a técnico</h1>
                    <div class="sub">${esc(taller)}</div></div>
                <div class="der">Cierre del ${esc(fmtFecha(c.desde))} al ${esc(fmtFecha(c.hasta))}<br>
                    Emitido el ${esc(fmtFecha(MovComun.hoy()))}</div>
            </div>
            <div class="tecnico">Técnico: <b>${esc(p.tecnico_nombre)}</b></div>
            <table>
                <thead><tr><th>Fecha</th><th>Trabajo</th><th>Pago</th>
                    <th class="n">M. obra neta</th><th class="n">IVA</th><th class="n">M. obra total</th></tr></thead>
                <tbody>${filas.map(m => {
                    const n = netoDe(m);
                    return `<tr><td>${esc(_dia(m.fecha))}</td>
                        <td>${esc(m.descripcion)}${m.patente ? ` · ${esc(m.patente)}` : ''}</td>
                        <td>${esc(MovComun.lbl(MovComun.MEDIOS, m.medio_pago))}</td>
                        <td class="n">${_money(n)}</td><td class="n">${_money(_num(m.monto_mano_obra) - n)}</td>
                        <td class="n">${_money(m.monto_mano_obra)}</td></tr>`;
                }).join('')}</tbody>
                <tfoot><tr><td colspan="3">${filas.length} ${filas.length === 1 ? 'trabajo' : 'trabajos'}</td>
                    <td class="n">${_money(sNeto)}</td><td class="n">${_money(sMo - sNeto)}</td>
                    <td class="n">${_money(sMo)}</td></tr></tfoot>
            </table>
            <table class="liq">
                <tr><td>Base de cálculo (${esc(base)})</td>
                    <td class="n">${_money(c.base === 'neto' ? p.mo_neto : p.mo)}</td></tr>
                <tr><td>Comisión ${p.pct != null ? esc(p.pct) + '%' : '(sin %)'}</td><td class="n">${_money(p.comision)}</td></tr>
                ${ajuste ? `<tr><td>Ajuste${p.ajuste_motivo ? ` — ${esc(p.ajuste_motivo)}` : ''}</td>
                    <td class="n">${ajuste < 0 ? '−' : '+'}${_money(Math.abs(ajuste))}</td></tr>` : ''}
                <tr class="tp"><td>TOTAL A PAGAR</td><td class="n">${_money(p.total_pagar)}</td></tr>
            </table>
            <div class="nota">${pagado
                ? `Pagado el ${esc(fmtFecha(p.fecha_pago))} · ${esc(_lblPago(p.medio_pago))}`
                : 'Pago pendiente'}</div>
            ${cuadra ? '' : '<div class="nota">Atención: el detalle de trabajos no coincide con las cifras congeladas del cierre.</div>'}
            <div class="firmas"><div>Recibí conforme — ${esc(p.tecnico_nombre)}</div><div>Entregó (encargado)</div></div>
        </div>`;
    }

    /** Imprime el comprobante de uno o de todos los técnicos del cierre (uno por hoja). */
    async function _imprimirTecnicos(c, pagos) {
        let por;
        try { por = await _traerTrabajos(c); }
        catch (err) { console.error('[CierreSemanal] trabajos:', err); avisar('No se pudo cargar el detalle de trabajos', 'error'); return; }
        MovComun.imprimir(pagos.length === 1 ? `Comprobante ${pagos[0].tecnico_nombre}` : 'Comprobantes de pago',
            pagos.map(p => _hojaTecnico(c, p, por.get(p.tecnico_id) || [])).join(''));
    }

    return { actualizar, estadoDe, abrir, ver };

})();
