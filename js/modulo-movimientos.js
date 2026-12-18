// ================================================================
// modulo-movimientos.js — Control de movimientos (planilla del día)
// Cada fila es un trabajo hecho por un técnico y pagado por el cliente:
// mano de obra + producto opcional + medio de pago. Detrás hay una venta
// real (fn_registrar_movimiento_trabajo → fn_registrar_venta), así que
// descuenta stock, entra a Caja y cuenta en Dashboard y Reportes.
// Ver sql/54_movimientos_trabajo.sql. Precios CON IVA incluido.
// ================================================================

const ModuloMovimientos = (() => {

    const KEY_TECNICO = 'tll_mov_tecnico';
    const KEY_MEDIO   = 'tll_mov_medio';

    let _fecha     = MovComun.hoy();
    let _tecnicos  = [];
    let _trabajos  = [];
    let _repuestos = [];
    let _movs      = [];
    let _caja      = null;
    let _cierre    = null;          // cierre semanal que cubre la fecha (bloquea registrar y anular)
    let _guardando = false;
    let _temporizadorPatente = null;

    // Selección actual del formulario
    let _sel = { trabajo: null, repuesto: null, montoAuto: true, medio: 'efectivo' };

    const _num = MovComun.num;
    const _$ = (id) => document.getElementById(id);

    // ── Arranque ──────────────────────────────────────────────────
    async function init() {
        const cont = _$('contenido-movimientos');
        if (!cont) return;

        _sel.medio = localStorage.getItem(KEY_MEDIO) || 'efectivo';
        _fecha = MovComun.hoy();
        const conProducto = MovComun.usaInventario();

        cont.innerHTML = `
        <div id="mov-aviso"></div>

        <div class="mov-dia">
            <button class="tll-btn tll-btn--ghost" id="mov-prev" title="Día anterior">‹</button>
            <input class="tll-input" type="date" id="mov-fecha" value="${_fecha}" max="${MovComun.hoy()}" style="max-width:165px">
            <button class="tll-btn tll-btn--ghost" id="mov-next" title="Día siguiente">›</button>
            <button class="tll-btn tll-btn--ghost" id="mov-hoy">Hoy</button>
            <span class="mov-dia-txt" id="mov-dia-txt"></span>
        </div>

        <div class="tll-kpis" id="mov-kpis"></div>

        <form class="mov-form" id="mov-form" autocomplete="off">
            <div class="mov-form-titulo">Registrar trabajo</div>
            <div class="mov-form-grid">
                <div class="tll-field">
                    <label for="mov-tec">Técnico *</label>
                    <select class="tll-select" id="mov-tec"></select>
                </div>
                <div class="tll-field mov-span2">
                    <label for="mov-trabajo">Trabajo realizado *</label>
                    <input class="tll-input" id="mov-trabajo" list="mov-dl-trabajos" maxlength="120"
                           placeholder="Escribe o elige del catálogo de Trabajos">
                    <datalist id="mov-dl-trabajos"></datalist>
                </div>
                <div class="tll-field">
                    <label for="mov-patente">Patente</label>
                    <input class="tll-input" id="mov-patente" maxlength="8" placeholder="Opcional"
                           style="text-transform:uppercase;font-family:var(--font-mono)">
                </div>
                <div class="tll-field">
                    <label for="mov-mo">Mano de obra $ (con IVA)</label>
                    <input class="tll-input" id="mov-mo" type="number" min="0" step="1" inputmode="numeric" placeholder="0">
                </div>
                ${conProducto ? `
                <div class="tll-field mov-span2">
                    <label for="mov-prod">Producto (opcional)</label>
                    <input class="tll-input" id="mov-prod" list="mov-dl-prod" placeholder="Código o nombre del repuesto">
                    <datalist id="mov-dl-prod"></datalist>
                </div>
                <div class="tll-field">
                    <label for="mov-cant">Cantidad</label>
                    <input class="tll-input" id="mov-cant" type="number" min="1" step="1" value="1" disabled>
                </div>
                <div class="tll-field">
                    <label for="mov-pprec">Precio unitario $</label>
                    <input class="tll-input" id="mov-pprec" type="number" min="0" step="1" disabled>
                </div>` : ''}
                <div class="tll-field mov-span-all">
                    <label>Medio de pago *</label>
                    <div class="mov-medios" id="mov-medios">
                        ${MovComun.MEDIOS.map(([v, t]) =>
                            `<button type="button" class="mov-medio" data-medio="${v}">${t}</button>`).join('')}
                    </div>
                </div>
                <div class="tll-field mov-span-all">
                    <label for="mov-obs">Observación</label>
                    <input class="tll-input" id="mov-obs" maxlength="200" placeholder="Opcional">
                </div>
            </div>
            <div class="mov-hint" id="mov-hint"></div>
            <div class="mov-form-pie">
                <div class="mov-total" id="mov-total"></div>
                <button class="tll-btn tll-btn--primary" id="mov-reg" type="submit">Registrar movimiento</button>
            </div>
        </form>

        <div class="mov-cols">
            <div id="mov-lista" class="tll-tabla-wrap"></div>
            <aside id="mov-resumen"></aside>
        </div>`;

        _bind();
        _pintarMedios();
        _pintarTotal();
        _pintarDia();

        try {
            await Promise.all([_cargarCatalogos(), _cargarCaja()]);
        } catch (err) {
            console.error('[Movimientos] catálogos:', err);
            _$('mov-lista').innerHTML = errorCarga(err, '54_movimientos_trabajo.sql', 'el control de movimientos');
            return;
        }
        _pintarAviso();
        _pintarTecnicos();
        _pintarDatalists();
        await recargar();
    }

    // ── Carga de datos ────────────────────────────────────────────
    async function _cargarCatalogos() {
        const eid = window.appData.usuario.empresa_id;
        const [tec, trab] = await Promise.all([
            MovComun.tecnicos(),
            db.from('taller_trabajos').select('id, nombre, categoria, precio')
                .eq('empresa_id', eid).eq('activo', true).order('nombre')
        ]);
        _tecnicos = tec;
        if (trab.error) throw trab.error;
        _trabajos = trab.data || [];
        await _cargarRepuestos();
    }

    async function _cargarRepuestos() {
        if (!MovComun.usaInventario()) { _repuestos = []; return; }
        const eid = window.appData.usuario.empresa_id;
        let desde = 0; const todo = [];
        for (;;) {
            const { data, error } = await db.from('taller_repuestos')
                .select('codigo, nombre, precio_venta, stock')
                .eq('empresa_id', eid).eq('activo', true).gt('stock', 0)
                .order('nombre').range(desde, desde + 999);
            if (error) throw error;
            todo.push(...(data || []));
            if (!data || data.length < 1000) break;
            desde += 1000;
        }
        _repuestos = todo;
    }

    async function _cargarCaja() {
        try { _caja = await MovComun.cajaAbierta(); }
        catch (err) { console.warn('[Movimientos] caja:', err.message); _caja = null; }
    }

    async function recargar() {
        try {
            const { data, error } = await db.from('taller_movimientos_trabajo')
                .select('*, tecnico:taller_empleados!tecnico_id(nombre), venta:taller_ventas!venta_id(numero, estado)')
                .eq('empresa_id', window.appData.usuario.empresa_id)
                .eq('fecha', _fecha)
                .order('created_at', { ascending: false });
            if (error) throw error;
            _movs = data || [];
            _cierre = await MovComun.cierreDeFecha(_fecha);
            _pintarAviso();
            _renderKpis();
            _renderLista();
            _renderResumen();
        } catch (err) {
            console.error('[Movimientos] cargar:', err);
            _$('mov-lista').innerHTML = errorCarga(err, '54_movimientos_trabajo.sql', 'los movimientos');
        }
    }

    // ── Eventos del formulario ────────────────────────────────────
    function _bind() {
        _$('mov-prev').addEventListener('click', () => _irAFecha(MovComun.sumarDias(_fecha, -1)));
        _$('mov-next').addEventListener('click', () => _irAFecha(MovComun.sumarDias(_fecha, 1)));
        _$('mov-hoy').addEventListener('click', () => _irAFecha(MovComun.hoy()));
        _$('mov-fecha').addEventListener('change', (e) => { if (e.target.value) _irAFecha(e.target.value); });

        _$('mov-form').addEventListener('submit', (e) => { e.preventDefault(); _registrar(); });

        _$('mov-trabajo').addEventListener('input', _alElegirTrabajo);
        _$('mov-mo').addEventListener('input', () => { _sel.montoAuto = false; _pintarTotal(); });
        _$('mov-patente').addEventListener('input', _alEscribirPatente);

        _$('mov-prod')?.addEventListener('input', _alElegirProducto);
        _$('mov-cant')?.addEventListener('input', () => { _pintarTotal(); _pintarStock(); });
        _$('mov-pprec')?.addEventListener('input', _pintarTotal);

        _$('mov-medios').addEventListener('click', (e) => {
            const b = e.target.closest('.mov-medio');
            if (!b) return;
            _sel.medio = b.dataset.medio;
            localStorage.setItem(KEY_MEDIO, _sel.medio);
            _pintarMedios();
        });
        _$('mov-tec').addEventListener('change', (e) => localStorage.setItem(KEY_TECNICO, e.target.value));
    }

    function _irAFecha(f) {
        const hoy = MovComun.hoy();
        _fecha = f > hoy ? hoy : f;
        _$('mov-fecha').value = _fecha;
        _pintarDia();
        recargar();
    }

    function _pintarDia() {
        const esHoy = _fecha === MovComun.hoy();
        _$('mov-next').disabled = esHoy;
        _$('mov-dia-txt').innerHTML = esHoy
            ? `<strong>Hoy</strong> · ${esc(MovComun.fmtDiaLargo(_fecha))}`
            : `<span class="mov-fecha-pasada">Estás viendo y registrando para el ${esc(MovComun.fmtDiaLargo(_fecha))}</span>`;
    }

    function _alElegirTrabajo() {
        const v = _$('mov-trabajo').value.trim().toLowerCase();
        _sel.trabajo = _trabajos.find(t => t.nombre.toLowerCase() === v) || null;
        // Proponer el precio del catálogo mientras nadie haya escrito otro monto
        if (_sel.trabajo && (_sel.montoAuto || !_$('mov-mo').value)) {
            _$('mov-mo').value = _sel.trabajo.precio > 0 ? _sel.trabajo.precio : '';
            _sel.montoAuto = true;
        }
        _pintarTotal();
    }

    function _alElegirProducto() {
        const v = _$('mov-prod').value.trim();
        const rep = _repuestos.find(r => `${r.codigo} · ${r.nombre}` === v)
                 || _repuestos.find(r => r.codigo.toUpperCase() === v.toUpperCase());
        _sel.repuesto = rep || null;
        const cant = _$('mov-cant'), prec = _$('mov-pprec');
        cant.disabled = prec.disabled = !rep;
        if (rep) {
            if (!_num(cant.value)) cant.value = 1;
            prec.value = rep.precio_venta ?? 0;
        } else {
            prec.value = '';
        }
        _pintarStock();
        _pintarTotal();
    }

    function _pintarStock() {
        const hint = _$('mov-hint');
        const r = _sel.repuesto;
        if (!r) { hint.innerHTML = hint.dataset.pat || ''; return; }
        const cant = _num(_$('mov-cant')?.value);
        const falta = cant > Number(r.stock);
        hint.innerHTML = (hint.dataset.pat ? hint.dataset.pat + ' · ' : '') +
            `<span class="${falta ? 'mov-mal' : ''}">Stock de ${esc(r.codigo)}: ${esc(r.stock)}${falta ? ' — no alcanza' : ''}</span>`;
    }

    function _alEscribirPatente() {
        const inp = _$('mov-patente');
        const pos = inp.selectionStart;
        inp.value = normalizarPatente(inp.value);
        try { inp.setSelectionRange(pos, pos); } catch { /* no aplica */ }
        clearTimeout(_temporizadorPatente);
        _temporizadorPatente = setTimeout(_buscarPatente, 350);
    }

    async function _buscarPatente() {
        const hint = _$('mov-hint');
        if (!hint) return;
        const pat = normalizarPatente(_$('mov-patente').value);
        if (pat.length < 5) { hint.dataset.pat = ''; _pintarStock(); return; }
        try {
            const eid = window.appData.usuario.empresa_id;
            const { data: v } = await db.from('taller_vehiculos')
                .select('marca, modelo, anio, cliente_id')
                .eq('empresa_id', eid).eq('patente_norm', pat).limit(1);
            if (!v?.length) {
                hint.dataset.pat = '<span class="mov-ayuda">Patente no registrada: se guarda igual, sin cliente.</span>';
            } else {
                let cli = '';
                if (v[0].cliente_id) {
                    const { data: c } = await db.from('taller_clientes').select('nombre').eq('id', v[0].cliente_id).limit(1);
                    cli = c?.[0]?.nombre ? ' · ' + c[0].nombre : '';
                }
                const auto = [v[0].marca, v[0].modelo, v[0].anio].filter(Boolean).join(' ');
                hint.dataset.pat = `<span class="mov-ok">🚗 ${esc(auto || 'Vehículo registrado')}${esc(cli)}</span>`;
            }
        } catch (err) {
            console.warn('[Movimientos] patente:', err.message);
            hint.dataset.pat = '';
        }
        _pintarStock();
    }

    function _pintarMedios() {
        document.querySelectorAll('#mov-medios .mov-medio').forEach(b =>
            b.classList.toggle('activo', b.dataset.medio === _sel.medio));
    }

    function _montos() {
        const mo = _num(_$('mov-mo').value);
        const cant = _$('mov-cant') ? _num(_$('mov-cant').value) : 0;
        const prec = _$('mov-pprec') ? _num(_$('mov-pprec').value) : 0;
        const prod = _sel.repuesto ? Math.round(cant * prec) : 0;
        return { mo, prod, total: mo + prod };
    }

    function _pintarTotal() {
        const { mo, prod, total } = _montos();
        const neto = MovComun.neto(total);
        _$('mov-total').innerHTML = total > 0
            ? `<span class="mov-total-valor">${fmtCLP(total)}</span>
               <span class="mov-total-det">neto ${fmtCLP(neto)} + IVA ${fmtCLP(total - neto)}
               ${prod > 0 && mo > 0 ? ` · mano de obra ${fmtCLP(mo)} · producto ${fmtCLP(prod)}` : ''}</span>`
            : '<span class="mov-total-det">Ingresa el monto del trabajo o del producto</span>';
    }

    // ── Pintado de piezas ─────────────────────────────────────────
    function _pintarAviso() {
        const av = _$('mov-aviso');
        const btn = _$('mov-reg');
        let bloquear = false;
        if (_cierre) {
            av.innerHTML = MovComun.avisoCierre(_cierre);
            MovComun.enlazarAvisoCierre(av);
            bloquear = true;
        } else if (_tecnicos.length === 0) {
            av.innerHTML = `<div class="tll-recep-notfound" style="margin-bottom:.8rem">
                No hay técnicos activos. Crea empleados con cargo <strong>Mecánico</strong> en
                <strong>Empleados</strong> para poder registrar trabajos.</div>`;
            bloquear = true;
        } else if (MovComun.usaCaja() && !_caja) {
            av.innerHTML = `<div class="tll-recep-notfound" style="margin-bottom:.8rem">
                No hay caja abierta. Ábrela en <strong>Caja</strong> antes de registrar cobros.</div>`;
            bloquear = true;
        } else if (_caja) {
            av.innerHTML = `<div class="tll-recep-found" style="margin-bottom:.8rem">
                Caja N° ${esc(_caja.numero)} abierta desde ${fmtFechaHora(_caja.fecha_apertura)}</div>`;
        } else {
            av.innerHTML = '';
        }
        if (btn) btn.disabled = bloquear;
    }

    function _pintarTecnicos() {
        const sel = _$('mov-tec');
        const guardado = localStorage.getItem(KEY_TECNICO);
        sel.innerHTML = `<option value="">— Elige —</option>` +
            _tecnicos.map(t => `<option value="${t.id}">${esc(t.nombre)}</option>`).join('');
        if (guardado && _tecnicos.some(t => t.id === guardado)) sel.value = guardado;
    }

    function _pintarDatalists() {
        _$('mov-dl-trabajos').innerHTML = _trabajos.map(t =>
            `<option value="${esc(t.nombre)}">${t.precio > 0 ? esc(fmtCLP(t.precio)) : ''}</option>`).join('');
        const dp = _$('mov-dl-prod');
        if (dp) dp.innerHTML = _repuestos.map(r =>
            `<option value="${esc(r.codigo + ' · ' + r.nombre)}">${esc(fmtCLP(r.precio_venta))} · stock ${esc(r.stock)}</option>`).join('');
    }

    function _vigentes() { return _movs.filter(m => m.venta?.estado !== 'anulada'); }

    function _renderKpis() {
        const v = _vigentes();
        const mo = v.reduce((s, m) => s + _num(m.monto_mano_obra), 0);
        const pr = v.reduce((s, m) => s + _num(m.monto_producto), 0);
        const k = (ico, val, l) => `<div class="tll-kpi"><span class="tll-kpi-icono">${ico}</span>
            <div class="tll-kpi-valor" style="font-size:1.5rem">${esc(val)}</div>
            <div class="tll-kpi-label">${esc(l)}</div></div>`;
        _$('mov-kpis').innerHTML =
            k('💰', fmtCLP(mo + pr), 'Total del día') +
            k('🛠', fmtCLP(mo), 'Mano de obra') +
            k('📦', fmtCLP(pr), 'Productos') +
            k('🧾', v.length, v.length === 1 ? 'Movimiento' : 'Movimientos');
    }

    function _hora(iso) {
        const d = new Date(iso);
        return isNaN(d) ? '—' : d.toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit' });
    }

    function _renderLista() {
        const cont = _$('mov-lista');
        if (_movs.length === 0) {
            cont.innerHTML = `<div class="placeholder-text">
                Sin movimientos ${_fecha === MovComun.hoy() ? 'hoy' : 'ese día'}.<br>
                Registra el primero con el formulario de arriba.</div>`;
            return;
        }
        cont.innerHTML = `
        <table class="tll-tabla mov-tabla">
            <thead><tr>
                <th>Hora</th><th>Técnico</th><th>Trabajo</th><th>Pago</th>
                <th style="text-align:right">Mano de obra</th>
                <th style="text-align:right">Producto</th>
                <th style="text-align:right">Total</th><th></th>
            </tr></thead>
            <tbody>
            ${_movs.map(m => {
                const anulada = m.venta?.estado === 'anulada';
                const total = _num(m.monto_mano_obra) + _num(m.monto_producto);
                return `
                <tr class="${anulada ? 'mov-anulada' : ''}">
                    <td class="mov-mono">${esc(_hora(m.created_at))}</td>
                    <td>${esc(m.tecnico?.nombre || '—')}</td>
                    <td class="mov-trabajo">
                        <strong>${esc(m.descripcion)}</strong>
                        ${m.patente ? `<span class="mov-chip">${esc(m.patente)}</span>` : ''}
                        ${m.producto_codigo ? `<div class="mov-sub">+ ${esc(m.cantidad)} × ${esc(m.producto_desc || m.producto_codigo)}</div>` : ''}
                        ${m.observacion ? `<div class="mov-sub">${esc(m.observacion)}</div>` : ''}
                    </td>
                    <td><span class="mov-pago mov-pago--${esc(m.medio_pago)}">${esc(MovComun.lbl(MovComun.MEDIOS, m.medio_pago))}</span></td>
                    <td class="mov-num">${m.monto_mano_obra > 0 ? fmtCLP(m.monto_mano_obra) : '—'}</td>
                    <td class="mov-num">${m.monto_producto > 0 ? fmtCLP(m.monto_producto) : '—'}</td>
                    <td class="mov-num"><strong>${fmtCLP(total)}</strong>
                        ${m.venta?.numero ? `<div class="mov-sub">Venta N° ${esc(m.venta.numero)}</div>` : ''}</td>
                    <td style="text-align:right">
                        ${anulada
                            ? '<span class="tll-badge anulada">Anulada</span>'
                            : _cierre
                                ? '<span class="mov-cero" title="Semana cerrada: reábrela para anular">🔒</span>'
                                : `<button class="tll-btn tll-btn--ghost mov-anular" data-id="${m.id}">Anular</button>`}
                    </td>
                </tr>`;
            }).join('')}
            </tbody>
        </table>`;
        cont.querySelectorAll('.mov-anular').forEach(b =>
            b.addEventListener('click', () => _pedirAnulacion(_movs.find(m => m.id === b.dataset.id))));
    }

    function _renderResumen() {
        const v = _vigentes();
        const aside = _$('mov-resumen');
        if (v.length === 0) { aside.innerHTML = ''; return; }

        const por = {};
        MovComun.MEDIOS.forEach(([k]) => { por[k] = { mo: 0, pr: 0 }; });
        const tec = {};
        v.forEach(m => {
            por[m.medio_pago].mo += _num(m.monto_mano_obra);
            por[m.medio_pago].pr += _num(m.monto_producto);
            const t = (tec[m.tecnico_id] ||= { nombre: m.tecnico?.nombre || '—', n: 0, mo: 0, pr: 0 });
            t.n++; t.mo += _num(m.monto_mano_obra); t.pr += _num(m.monto_producto);
        });
        const totMo = v.reduce((s, m) => s + _num(m.monto_mano_obra), 0);
        const totPr = v.reduce((s, m) => s + _num(m.monto_producto), 0);

        aside.innerHTML = `
        <div class="mov-card">
            <div class="mov-card-titulo">Resumen del día por medio de pago</div>
            <table class="mov-mini">
                <thead><tr><th></th><th>Mano de obra</th><th>Productos</th><th>Total</th></tr></thead>
                <tbody>
                ${MovComun.MEDIOS.map(([k, t]) => `
                    <tr><td>${t}</td><td>${fmtCLP(por[k].mo)}</td><td>${fmtCLP(por[k].pr)}</td>
                        <td><strong>${fmtCLP(por[k].mo + por[k].pr)}</strong></td></tr>`).join('')}
                </tbody>
                <tfoot><tr><td>Total</td><td>${fmtCLP(totMo)}</td><td>${fmtCLP(totPr)}</td><td>${fmtCLP(totMo + totPr)}</td></tr></tfoot>
            </table>
        </div>
        <div class="mov-card">
            <div class="mov-card-titulo">Por técnico</div>
            ${Object.values(tec).sort((a, b) => (b.mo + b.pr) - (a.mo + a.pr)).map(t => `
                <div class="mov-tec-fila">
                    <div><strong>${esc(t.nombre)}</strong><div class="mov-sub">${t.n} ${t.n === 1 ? 'trabajo' : 'trabajos'}</div></div>
                    <div class="mov-num"><strong>${fmtCLP(t.mo)}</strong><div class="mov-sub">mano de obra</div></div>
                </div>`).join('')}
        </div>`;
    }

    // ── Registrar ─────────────────────────────────────────────────
    async function _registrar() {
        if (_guardando) return;

        const tecnico = _$('mov-tec').value;
        const desc = _$('mov-trabajo').value.trim();
        const { mo, prod, total } = _montos();

        if (!tecnico)  { avisar('Elige el técnico', 'error'); _$('mov-tec').focus(); return; }
        if (total <= 0) { avisar('Ingresa el monto del trabajo o del producto', 'error'); _$('mov-mo').focus(); return; }
        if (mo > 0 && !desc) { avisar('Describe el trabajo realizado', 'error'); _$('mov-trabajo').focus(); return; }
        if (_$('mov-prod')?.value.trim() && !_sel.repuesto) {
            avisar('Elige el producto de la lista (o déjalo vacío)', 'error'); _$('mov-prod').focus(); return;
        }
        if (_sel.repuesto && _num(_$('mov-cant').value) > Number(_sel.repuesto.stock)) {
            avisar(`Stock insuficiente de ${_sel.repuesto.codigo}: quedan ${_sel.repuesto.stock}`, 'error'); return;
        }
        if (MovComun.usaCaja() && !_caja) { avisar('Abre la caja antes de registrar cobros', 'error'); return; }

        _guardando = true;
        const btn = _$('mov-reg');
        btn.disabled = true;
        try {
            const { data, error } = await db.rpc('fn_registrar_movimiento_trabajo', {
                p_empresa_id:      window.appData.usuario.empresa_id,
                p_tecnico_id:      tecnico,
                p_fecha:           _fecha,
                p_trabajo_id:      _sel.trabajo?.id || null,
                p_descripcion:     desc || null,
                p_monto_mano_obra: mo,
                p_producto_codigo: _sel.repuesto?.codigo || null,
                p_cantidad:        _sel.repuesto ? _num(_$('mov-cant').value) : 0,
                p_precio_producto: _sel.repuesto ? _num(_$('mov-pprec').value) : null,
                p_medio_pago:      _sel.medio,
                p_patente:         normalizarPatente(_$('mov-patente').value) || null,
                p_caja_id:         _caja?.id || null,
                p_observacion:     _$('mov-obs').value.trim() || null,
                p_usuario:         window.appData.usuario.rut
            });
            if (error) {
                if (['PGRST202', '42883'].includes(error.code)) {
                    avisar('Falta ejecutar sql/54_movimientos_trabajo.sql en Supabase', 'error'); return;
                }
                throw error;
            }
            if (!data?.ok) { avisar(data?.error || 'No se pudo registrar', 'error'); return; }

            avisar(`Registrado · ${fmtCLP(data.total)} · Venta N° ${data.numero}`);
            _limpiarForm();
            await Promise.all([recargar(), _cargarRepuestos().then(_pintarDatalists)]);
            _$('mov-trabajo').focus();
        } catch (err) {
            console.error('[Movimientos] registrar:', err);
            avisar('Error al registrar. Revisa la consola.', 'error');
        } finally {
            _guardando = false;
            _pintarAviso();
        }
    }

    function _limpiarForm() {
        // Se conservan técnico, medio de pago y fecha: se repiten de un trabajo al siguiente
        ['mov-trabajo', 'mov-patente', 'mov-mo', 'mov-prod', 'mov-pprec', 'mov-obs'].forEach(id => {
            const el = _$(id); if (el) el.value = '';
        });
        if (_$('mov-cant')) { _$('mov-cant').value = 1; _$('mov-cant').disabled = true; }
        if (_$('mov-pprec')) _$('mov-pprec').disabled = true;
        _$('mov-hint').dataset.pat = '';
        _$('mov-hint').innerHTML = '';
        _sel.trabajo = null; _sel.repuesto = null; _sel.montoAuto = true;
        _pintarTotal();
    }

    // ── Anular ────────────────────────────────────────────────────
    function _pedirAnulacion(m) {
        if (!m) return;
        abrirModal(`
        <div class="tll-modal-header">
            <h3>Anular movimiento</h3>
            <button class="tll-modal-cerrar" onclick="cerrarModal()">✕</button>
        </div>
        <p style="font-size:.85rem;color:var(--text-secondary);margin-bottom:.9rem">
            <strong>${esc(m.descripcion)}</strong> · ${esc(m.tecnico?.nombre || '')} ·
            ${fmtCLP(_num(m.monto_mano_obra) + _num(m.monto_producto))}<br>
            Se devuelve el producto al inventario y queda la salida en caja. El movimiento deja de sumar en los resúmenes.
        </p>
        <div class="tll-field">
            <label>Motivo</label>
            <input class="tll-input" id="mov-a-motivo" value="Error de digitación" maxlength="120">
        </div>
        <div class="tll-modal-footer">
            <button class="tll-btn tll-btn--ghost" onclick="cerrarModal()">Cancelar</button>
            <button class="tll-btn tll-btn--danger" id="mov-a-ok">Anular movimiento</button>
        </div>`, '480px');

        _$('mov-a-ok').addEventListener('click', async () => {
            const btn = _$('mov-a-ok');
            btn.disabled = true;
            try {
                const { data, error } = await db.rpc('fn_anular_movimiento_trabajo', {
                    p_empresa_id:    window.appData.usuario.empresa_id,
                    p_movimiento_id: m.id,
                    p_motivo:        _$('mov-a-motivo').value.trim() || null,
                    p_usuario:       window.appData.usuario.rut
                });
                if (error) throw error;
                if (!data?.ok) { avisar(data?.error || 'No se pudo anular', 'error'); btn.disabled = false; return; }
                avisar('Movimiento anulado');
                cerrarModal();
                await Promise.all([recargar(), _cargarRepuestos().then(_pintarDatalists)]);
            } catch (err) {
                console.error('[Movimientos] anular:', err);
                btn.disabled = false;
                avisar('Error al anular. Revisa la consola.', 'error');
            }
        });
    }

    return { init, recargar };

})();
