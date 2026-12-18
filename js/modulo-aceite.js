// ================================================================
// modulo-aceite.js — Aceite express (cambio de aceite y filtros)
// Un cambio de aceite es un movimiento de verdad: mano de obra + aceite +
// filtro (+ otros productos) + medio de pago, detrás de una venta real
// (fn_registrar_aceite_express → fn_registrar_venta). Descuenta stock,
// entra a Caja, suma en el Resumen semanal y deja programado el próximo
// cambio en Mantenciones. Ver sql/56_aceite_express.sql.
// Precios CON IVA incluido.
// ================================================================

const ModuloAceite = (() => {

    const KEY_TECNICO = 'tll_ace_tecnico';
    const KEY_MEDIO   = 'tll_ace_medio';
    const MAX_EXTRAS  = 4;
    const NOMBRE_MO   = 'Cambio de aceite y filtro';       // trabajo del catálogo que propone la mano de obra
    const VISCOSIDADES = ['0W20', '5W20', '5W30', '5W40', '10W30', '10W40', '15W40', '20W50', '75W90', '80W90'];

    let _fecha     = MovComun.hoy();
    let _tecnicos  = [];
    let _repuestos = [];
    let _movs      = [];
    let _caja      = null;
    let _cierre    = null;          // cierre semanal que cubre la fecha (bloquea registrar y anular)
    let _cfg       = { aceite_cada_km: 10000, aceite_cada_meses: 6 };
    let _moCatalogo = 0;
    let _guardando = false;
    let _tPatente  = null;
    let _veh       = null;          // vehículo registrado con la patente escrita
    const _hint    = { pat: '', ult: '' };

    // Selección actual; los "auto" se apagan cuando el usuario escribe su propio valor
    let _sel = { aceite: null, filtro: null, medio: 'efectivo',
                 moAuto: true, viscAuto: true, kmProxAuto: true, fechaProxAuto: true };

    const _num = MovComun.num;
    const _$ = (id) => document.getElementById(id);
    const _km = (n) => (n == null ? '—' : MovComun.fmtNum(n) + ' km');
    const _lt = (n) => MovComun.fmtNum(n, 1) + ' L';

    // ── Arranque ──────────────────────────────────────────────────
    async function init() {
        const cont = _$('contenido-aceite');
        if (!cont) return;

        _sel = { aceite: null, filtro: null, medio: localStorage.getItem(KEY_MEDIO) || 'efectivo',
                 moAuto: true, viscAuto: true, kmProxAuto: true, fechaProxAuto: true };
        _fecha = MovComun.hoy();
        _veh = null; _hint.pat = ''; _hint.ult = '';
        const conMant = MovComun.usaMantenciones();

        cont.innerHTML = `
        <div id="ace-aviso"></div>

        <div class="mov-dia">
            <button class="tll-btn tll-btn--ghost" id="ace-prev" title="Día anterior">‹</button>
            <input class="tll-input" type="date" id="ace-fecha" value="${_fecha}" max="${MovComun.hoy()}" style="max-width:165px">
            <button class="tll-btn tll-btn--ghost" id="ace-next" title="Día siguiente">›</button>
            <button class="tll-btn tll-btn--ghost" id="ace-hoy">Hoy</button>
            <span class="mov-dia-txt" id="ace-dia-txt"></span>
            <div class="tll-toolbar-sep"></div>
            <button class="tll-btn tll-btn--ghost" id="ace-cfg" title="Cada cuánto se recomienda el siguiente cambio"></button>
        </div>

        <div class="tll-kpis" id="ace-kpis"></div>

        <form class="mov-form" id="ace-form" autocomplete="off">
            <div class="mov-form-titulo">Registrar cambio de aceite</div>
            <div class="mov-form-grid">
                <div class="tll-field">
                    <label for="ace-tec">Técnico *</label>
                    <select class="tll-select" id="ace-tec"></select>
                </div>
                <div class="tll-field">
                    <label for="ace-patente">Patente</label>
                    <input class="tll-input" id="ace-patente" maxlength="8" placeholder="Opcional"
                           style="text-transform:uppercase;font-family:var(--font-mono)">
                </div>
                <div class="tll-field">
                    <label for="ace-km">Kilometraje actual</label>
                    <input class="tll-input" id="ace-km" type="number" min="0" step="1" inputmode="numeric" placeholder="Ej: 82000">
                </div>
                <div class="tll-field">
                    <label for="ace-mo">Mano de obra $ (con IVA)</label>
                    <input class="tll-input" id="ace-mo" type="number" min="0" step="1" inputmode="numeric" placeholder="0">
                </div>

                <div class="tll-field mov-span2">
                    <label for="ace-aceite">Aceite *</label>
                    <input class="tll-input" id="ace-aceite" list="ace-dl-aceites" placeholder="Código o nombre del aceite">
                    <datalist id="ace-dl-aceites"></datalist>
                </div>
                <div class="tll-field">
                    <label for="ace-cant" id="ace-cant-lbl">Litros</label>
                    <input class="tll-input" id="ace-cant" type="number" min="0.1" step="any" value="4" disabled>
                </div>
                <div class="tll-field">
                    <label for="ace-prec">Precio unitario $</label>
                    <input class="tll-input" id="ace-prec" type="number" min="0" step="1" disabled>
                </div>

                <div class="tll-field">
                    <label for="ace-visc">Viscosidad</label>
                    <input class="tll-input" id="ace-visc" list="ace-dl-visc" maxlength="12" placeholder="Ej: 5W30"
                           style="text-transform:uppercase">
                    <datalist id="ace-dl-visc">${VISCOSIDADES.map(v => `<option value="${v}">`).join('')}</datalist>
                </div>
                <div class="tll-field mov-span2">
                    <label for="ace-filtro">Filtro de aceite</label>
                    <input class="tll-input" id="ace-filtro" list="ace-dl-filtros" placeholder="Opcional · código o nombre del filtro">
                    <datalist id="ace-dl-filtros"></datalist>
                </div>
                <div class="tll-field">
                    <label for="ace-fprec">Precio filtro $</label>
                    <input class="tll-input" id="ace-fprec" type="number" min="0" step="1" disabled>
                </div>

                <div class="tll-field mov-span-all">
                    <label>Otros productos <span class="mov-ayuda" style="display:inline">(filtro de aire, de polen, aditivo…)</span></label>
                    <div id="ace-extras"></div>
                    <button type="button" class="tll-btn tll-btn--ghost" id="ace-add-extra" style="margin-top:.4rem">＋ Agregar producto</button>
                    <datalist id="ace-dl-todos"></datalist>
                </div>

                <div class="tll-field">
                    <label for="ace-kmp">Próximo cambio (km)</label>
                    <input class="tll-input" id="ace-kmp" type="number" min="0" step="1" inputmode="numeric" placeholder="Según el km actual">
                </div>
                <div class="tll-field">
                    <label for="ace-fp">Próximo cambio (fecha)</label>
                    <input class="tll-input" type="date" id="ace-fp">
                </div>
                ${conMant ? `
                <div class="tll-field mov-span2" style="justify-content:flex-end">
                    <label class="mov-check"><input type="checkbox" id="ace-prog" checked>
                        Programar el próximo cambio en Mantenciones</label>
                    <div class="mov-ayuda">Solo si la patente está registrada en Vehículos.</div>
                </div>` : ''}

                <div class="tll-field mov-span-all">
                    <label>Medio de pago *</label>
                    <div class="mov-medios" id="ace-medios">
                        ${MovComun.MEDIOS.map(([v, t]) =>
                            `<button type="button" class="mov-medio" data-medio="${v}">${t}</button>`).join('')}
                    </div>
                </div>
                <div class="tll-field mov-span-all">
                    <label for="ace-obs">Observación</label>
                    <input class="tll-input" id="ace-obs" maxlength="200" placeholder="Opcional">
                </div>
            </div>
            <div class="mov-hint" id="ace-hint"></div>
            <div class="mov-form-pie">
                <div class="mov-total" id="ace-total"></div>
                <button class="tll-btn tll-btn--primary" id="ace-reg" type="submit">Registrar cambio de aceite</button>
            </div>
        </form>

        <div class="mov-cols">
            <div id="ace-lista" class="tll-tabla-wrap"></div>
            <aside id="ace-resumen"></aside>
        </div>`;

        _bind();
        _pintarMedios();
        _pintarTotal();
        _pintarDia();
        _pintarFechaProxima();

        try {
            await Promise.all([_cargarCatalogos(), _cargarCaja(), MovComun.config(true).then(c => { _cfg = c; })]);
        } catch (err) {
            console.error('[Aceite] catálogos:', err);
            _$('ace-lista').innerHTML = errorCarga(err, '54_movimientos_trabajo.sql', 'el aceite express');
            return;
        }
        _pintarCfg();
        _pintarAviso();
        _pintarTecnicos();
        _pintarDatalists();
        _aplicarMoCatalogo();
        await recargar();
    }

    // ── Carga de datos ────────────────────────────────────────────
    async function _cargarCatalogos() {
        _tecnicos = await MovComun.tecnicos();
        await _cargarRepuestos();
        // Mano de obra que propone el catálogo de Trabajos (si existe)
        try {
            const { data } = await db.from('taller_trabajos').select('nombre, precio')
                .eq('empresa_id', window.appData.usuario.empresa_id).eq('activo', true)
                .ilike('nombre', 'Cambio de aceite%');
            const t = (data || []).find(x => x.nombre.toLowerCase() === NOMBRE_MO.toLowerCase()) || (data || [])[0];
            _moCatalogo = t ? _num(t.precio) : 0;
        } catch (err) {
            console.warn('[Aceite] trabajos:', err.message);
            _moCatalogo = 0;
        }
    }

    async function _cargarRepuestos() {
        const eid = window.appData.usuario.empresa_id;
        let desde = 0; const todo = [];
        for (;;) {
            const { data, error } = await db.from('taller_repuestos')
                .select('codigo, nombre, categoria, unidad, precio_venta, stock')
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
        catch (err) { console.warn('[Aceite] caja:', err.message); _caja = null; }
    }

    async function recargar() {
        try {
            const { data, error } = await db.from('taller_movimientos_trabajo')
                .select('*, tecnico:taller_empleados!tecnico_id(nombre), venta:taller_ventas!venta_id(numero, estado), aceite:taller_movimientos_aceite!inner(*)')
                .eq('empresa_id', window.appData.usuario.empresa_id)
                .eq('fecha', _fecha)
                .order('created_at', { ascending: false });
            if (error) throw error;
            _movs = (data || []).map(m => ({ ...m, aceite: Array.isArray(m.aceite) ? m.aceite[0] : m.aceite }));
            _cierre = await MovComun.cierreDeFecha(_fecha);
            _pintarAviso();
            _renderKpis();
            _renderLista();
            _renderResumen();
        } catch (err) {
            console.error('[Aceite] cargar:', err);
            _$('ace-lista').innerHTML = errorCarga(err, '56_aceite_express.sql', 'los cambios de aceite');
        }
    }

    // ── Eventos ───────────────────────────────────────────────────
    function _bind() {
        _$('ace-prev').addEventListener('click', () => _irAFecha(MovComun.sumarDias(_fecha, -1)));
        _$('ace-next').addEventListener('click', () => _irAFecha(MovComun.sumarDias(_fecha, 1)));
        _$('ace-hoy').addEventListener('click', () => _irAFecha(MovComun.hoy()));
        _$('ace-fecha').addEventListener('change', (e) => { if (e.target.value) _irAFecha(e.target.value); });
        _$('ace-cfg').addEventListener('click', _abrirCfg);

        _$('ace-form').addEventListener('submit', (e) => { e.preventDefault(); _registrar(); });

        _$('ace-patente').addEventListener('input', _alEscribirPatente);
        _$('ace-km').addEventListener('input', _pintarKmProximo);
        _$('ace-kmp').addEventListener('input', () => { _sel.kmProxAuto = false; });
        _$('ace-fp').addEventListener('input', () => { _sel.fechaProxAuto = false; });
        _$('ace-mo').addEventListener('input', () => { _sel.moAuto = false; _pintarTotal(); });
        _$('ace-visc').addEventListener('input', () => { _sel.viscAuto = false; });

        _$('ace-aceite').addEventListener('input', _alElegirAceite);
        _$('ace-cant').addEventListener('input', _alCambiarMontos);
        _$('ace-prec').addEventListener('input', _alCambiarMontos);
        _$('ace-filtro').addEventListener('input', _alElegirFiltro);
        _$('ace-fprec').addEventListener('input', _alCambiarMontos);
        _$('ace-add-extra').addEventListener('click', () => _agregarExtra());

        _$('ace-medios').addEventListener('click', (e) => {
            const b = e.target.closest('.mov-medio');
            if (!b) return;
            _sel.medio = b.dataset.medio;
            localStorage.setItem(KEY_MEDIO, _sel.medio);
            _pintarMedios();
        });
        _$('ace-tec').addEventListener('change', (e) => localStorage.setItem(KEY_TECNICO, e.target.value));
    }

    function _irAFecha(f) {
        const hoy = MovComun.hoy();
        _fecha = f > hoy ? hoy : f;
        _$('ace-fecha').value = _fecha;
        _pintarDia();
        _pintarFechaProxima();
        recargar();
    }

    function _pintarDia() {
        const esHoy = _fecha === MovComun.hoy();
        _$('ace-next').disabled = esHoy;
        _$('ace-dia-txt').innerHTML = esHoy
            ? `<strong>Hoy</strong> · ${esc(MovComun.fmtDiaLargo(_fecha))}`
            : `<span class="mov-fecha-pasada">Estás viendo y registrando para el ${esc(MovComun.fmtDiaLargo(_fecha))}</span>`;
    }

    function _pintarCfg() {
        _$('ace-cfg').textContent = `⚙ Próximo cambio: cada ${MovComun.fmtNum(_cfg.aceite_cada_km)} km o ${_cfg.aceite_cada_meses} ${_cfg.aceite_cada_meses === 1 ? 'mes' : 'meses'}`;
    }

    /** Fecha del próximo cambio = fecha del trabajo + meses del intervalo (mientras nadie la cambie). */
    function _pintarFechaProxima() {
        if (!_sel.fechaProxAuto) return;
        _$('ace-fp').value = MovComun.sumarMeses(_fecha, _num(_cfg.aceite_cada_meses) || 6);
    }

    function _pintarKmProximo() {
        const km = _num(_$('ace-km').value);
        if (_sel.kmProxAuto) {
            _$('ace-kmp').value = km > 0 ? km + (_num(_cfg.aceite_cada_km) || 10000) : '';
        }
    }

    function _aplicarMoCatalogo() {
        if (_sel.moAuto && _moCatalogo > 0 && !_$('ace-mo').value) {
            _$('ace-mo').value = _moCatalogo;
            _pintarTotal();
        }
    }

    // ── Búsqueda de productos ─────────────────────────────────────
    function _buscarRep(valor) {
        const v = String(valor || '').trim();
        if (!v) return null;
        const up = v.toUpperCase();
        return _repuestos.find(r => `${r.codigo} · ${r.nombre}` === v)
            || _repuestos.find(r => r.codigo.toUpperCase() === up) || null;
    }

    function _alElegirAceite() {
        const rep = _buscarRep(_$('ace-aceite').value);
        _sel.aceite = rep;
        const cant = _$('ace-cant'), prec = _$('ace-prec');
        cant.disabled = prec.disabled = !rep;
        const porLitro = rep && String(rep.unidad || '').toLowerCase().startsWith('lit');
        _$('ace-cant-lbl').textContent = !rep || porLitro ? 'Litros' : `Cantidad (${rep.unidad || 'unidad'})`;
        if (rep) {
            cant.step = porLitro ? 'any' : '1';     // por litro se aceptan decimales (3,5 L); por bidón, enteros
            cant.min  = porLitro ? '0.1' : '1';
            if (!_num(cant.value) || !porLitro && _num(cant.value) % 1 !== 0) cant.value = porLitro ? 4 : 1;
            prec.value = rep.precio_venta ?? 0;
            const v = MovComun.viscosidadDe(rep.nombre);
            if (v && _sel.viscAuto) _$('ace-visc').value = v;
        } else {
            prec.value = '';
            if (_sel.viscAuto) _$('ace-visc').value = '';
        }
        _alCambiarMontos();
    }

    function _alElegirFiltro() {
        const rep = _buscarRep(_$('ace-filtro').value);
        _sel.filtro = rep;
        _$('ace-fprec').disabled = !rep;
        _$('ace-fprec').value = rep ? (rep.precio_venta ?? 0) : '';
        _alCambiarMontos();
    }

    function _alCambiarMontos() { _pintarTotal(); _pintarHint(); }

    // ── Productos adicionales ─────────────────────────────────────
    function _agregarExtra() {
        const cont = _$('ace-extras');
        if (cont.children.length >= MAX_EXTRAS) { avisar(`Máximo ${MAX_EXTRAS} productos adicionales`, 'error'); return; }
        const fila = document.createElement('div');
        fila.className = 'ace-extra';
        fila.innerHTML = `
            <input class="tll-input ace-x-prod" list="ace-dl-todos" placeholder="Código o nombre del producto">
            <input class="tll-input ace-x-cant" type="number" min="1" step="1" value="1" disabled title="Cantidad">
            <input class="tll-input ace-x-prec" type="number" min="0" step="1" disabled placeholder="Precio $" title="Precio unitario">
            <button type="button" class="tll-btn tll-btn--ghost ace-x-del" title="Quitar">✕</button>`;
        cont.appendChild(fila);
        fila.querySelector('.ace-x-prod').addEventListener('input', () => {
            const rep = _buscarRep(fila.querySelector('.ace-x-prod').value);
            const cant = fila.querySelector('.ace-x-cant'), prec = fila.querySelector('.ace-x-prec');
            cant.disabled = prec.disabled = !rep;
            prec.value = rep ? (rep.precio_venta ?? 0) : '';
            if (rep && !_num(cant.value)) cant.value = 1;
            _alCambiarMontos();
        });
        fila.querySelector('.ace-x-cant').addEventListener('input', _alCambiarMontos);
        fila.querySelector('.ace-x-prec').addEventListener('input', _alCambiarMontos);
        fila.querySelector('.ace-x-del').addEventListener('click', () => { fila.remove(); _alCambiarMontos(); });
        _$('ace-add-extra').disabled = cont.children.length >= MAX_EXTRAS;
        fila.querySelector('.ace-x-prod').focus();
    }

    /** Filas de "otros productos" leídas del formulario. */
    function _extras() {
        return [...document.querySelectorAll('#ace-extras .ace-extra')].map(el => {
            const texto = el.querySelector('.ace-x-prod').value.trim();
            return { el, texto, rep: _buscarRep(texto),
                     cant: _num(el.querySelector('.ace-x-cant').value),
                     prec: _num(el.querySelector('.ace-x-prec').value) };
        }).filter(f => f.texto);
    }

    // ── Patente: vehículo y último cambio ─────────────────────────
    function _alEscribirPatente() {
        const inp = _$('ace-patente');
        const pos = inp.selectionStart;
        inp.value = normalizarPatente(inp.value);
        try { inp.setSelectionRange(pos, pos); } catch { /* no aplica */ }
        clearTimeout(_tPatente);
        _tPatente = setTimeout(_buscarPatente, 350);
    }

    async function _buscarPatente() {
        const pat = normalizarPatente(_$('ace-patente')?.value || '');
        _veh = null; _hint.pat = ''; _hint.ult = '';
        if (pat.length < 5) { _pintarHint(); return; }
        const eid = window.appData.usuario.empresa_id;
        try {
            const { data: v } = await db.from('taller_vehiculos')
                .select('marca, modelo, anio, cliente_id, kilometraje')
                .eq('empresa_id', eid).eq('patente_norm', pat).limit(1);
            if (pat !== normalizarPatente(_$('ace-patente').value)) return;   // se siguió escribiendo
            if (!v?.length) {
                _hint.pat = '<span class="mov-ayuda">Patente no registrada: se guarda igual, pero no se programa recordatorio.</span>';
            } else {
                _veh = v[0];
                let cli = '';
                if (v[0].cliente_id) {
                    const { data: c } = await db.from('taller_clientes').select('nombre').eq('id', v[0].cliente_id).limit(1);
                    cli = c?.[0]?.nombre ? ' · ' + c[0].nombre : '';
                }
                const auto = [v[0].marca, v[0].modelo, v[0].anio].filter(Boolean).join(' ');
                _hint.pat = `<span class="mov-ok">🚗 ${esc(auto || 'Vehículo registrado')}${esc(cli)}` +
                    `${v[0].kilometraje ? ` · último km registrado ${esc(_km(v[0].kilometraje))}` : ''}</span>`;
                if (v[0].kilometraje) _$('ace-km').placeholder = `Último: ${MovComun.fmtNum(v[0].kilometraje)}`;
            }
            const { data: u } = await db.rpc('fn_ultimo_aceite', { p_empresa_id: eid, p_patente: pat });
            if (u?.ok && u.ultimo) {
                const x = u.ultimo;
                _hint.ult = `<span class="mov-ayuda">🛢 Último cambio: ${esc(fmtFecha(x.fecha))}` +
                    `${x.viscosidad ? ' · ' + esc(x.viscosidad) : ''}${x.km != null ? ' · ' + esc(_km(x.km)) : ''}` +
                    `${x.tecnico ? ' · ' + esc(x.tecnico) : ''}</span>`;
            }
        } catch (err) {
            console.warn('[Aceite] patente:', err.message);
        }
        _pintarHint();
    }

    // ── Pintado ───────────────────────────────────────────────────
    function _pintarMedios() {
        document.querySelectorAll('#ace-medios .mov-medio').forEach(b =>
            b.classList.toggle('activo', b.dataset.medio === _sel.medio));
    }

    /** Pedido por código (el mismo producto puede aparecer en dos líneas) para revisar el stock. */
    function _pedidos() {
        const por = new Map();
        const sumar = (rep, cant) => {
            if (!rep || cant <= 0) return;
            const p = por.get(rep.codigo) || { rep, cant: 0 };
            p.cant += cant; por.set(rep.codigo, p);
        };
        sumar(_sel.aceite, _num(_$('ace-cant').value));
        sumar(_sel.filtro, 1);
        _extras().forEach(f => sumar(f.rep, f.cant));
        return [...por.values()];
    }

    function _pintarHint() {
        const faltan = _pedidos().filter(p => p.cant > Number(p.rep.stock));
        const stock = faltan.map(p =>
            `<span class="mov-mal">Stock de ${esc(p.rep.codigo)}: ${esc(p.rep.stock)} — no alcanza (pides ${esc(p.cant)})</span>`).join(' · ');
        _$('ace-hint').innerHTML = [_hint.pat, _hint.ult, stock].filter(Boolean).join('<br>');
    }

    function _montos() {
        const mo = _num(_$('ace-mo').value);
        const aceite = _sel.aceite ? Math.round(_num(_$('ace-cant').value) * _num(_$('ace-prec').value)) : 0;
        const filtro = _sel.filtro ? Math.round(_num(_$('ace-fprec').value)) : 0;
        const otros = _extras().reduce((s, f) => s + (f.rep ? Math.round(f.cant * f.prec) : 0), 0);
        const prod = aceite + filtro + otros;
        return { mo, aceite, filtro, otros, prod, total: mo + prod };
    }

    function _pintarTotal() {
        const { mo, prod, total } = _montos();
        const neto = MovComun.neto(total);
        _$('ace-total').innerHTML = total > 0
            ? `<span class="mov-total-valor">${fmtCLP(total)}</span>
               <span class="mov-total-det">neto ${fmtCLP(neto)} + IVA ${fmtCLP(total - neto)}
               ${prod > 0 && mo > 0 ? ` · mano de obra ${fmtCLP(mo)} · productos ${fmtCLP(prod)}` : ''}</span>`
            : '<span class="mov-total-det">Elige el aceite o ingresa la mano de obra</span>';
    }

    function _pintarAviso() {
        const av = _$('ace-aviso');
        const btn = _$('ace-reg');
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
        const sel = _$('ace-tec');
        const guardado = localStorage.getItem(KEY_TECNICO) || localStorage.getItem('tll_mov_tecnico');
        sel.innerHTML = `<option value="">— Elige —</option>` +
            _tecnicos.map(t => `<option value="${t.id}">${esc(t.nombre)}</option>`).join('');
        if (guardado && _tecnicos.some(t => t.id === guardado)) sel.value = guardado;
    }

    function _pintarDatalists() {
        const opt = (r) => `<option value="${esc(r.codigo + ' · ' + r.nombre)}">${esc(fmtCLP(r.precio_venta))} · stock ${esc(r.stock)}</option>`;
        const aceites = _repuestos.filter(MovComun.esAceite);
        // Primero los filtros de aceite, luego el resto de filtros
        const filtros = _repuestos.filter(MovComun.esFiltro)
            .sort((a, b) => (/aceite/i.test(b.nombre) - /aceite/i.test(a.nombre)) || a.nombre.localeCompare(b.nombre));
        _$('ace-dl-aceites').innerHTML = (aceites.length ? aceites : _repuestos).map(opt).join('');
        _$('ace-dl-filtros').innerHTML = (filtros.length ? filtros : _repuestos).map(opt).join('');
        _$('ace-dl-todos').innerHTML = _repuestos.map(opt).join('');
    }

    function _vigentes() { return _movs.filter(m => m.venta?.estado !== 'anulada'); }

    function _renderKpis() {
        const v = _vigentes();
        const mo = v.reduce((s, m) => s + _num(m.monto_mano_obra), 0);
        const pr = v.reduce((s, m) => s + _num(m.monto_producto), 0);
        const lt = v.reduce((s, m) => s + _num(m.aceite?.litros), 0);
        const k = (ico, val, l) => `<div class="tll-kpi"><span class="tll-kpi-icono">${ico}</span>
            <div class="tll-kpi-valor" style="font-size:1.5rem">${esc(val)}</div>
            <div class="tll-kpi-label">${esc(l)}</div></div>`;
        _$('ace-kpis').innerHTML =
            k('🛢', v.length, v.length === 1 ? 'Cambio de aceite' : 'Cambios de aceite') +
            k('💧', _lt(lt), 'Litros cambiados') +
            k('🛠', fmtCLP(mo), 'Mano de obra') +
            k('📦', fmtCLP(pr), 'Productos') +
            k('💰', fmtCLP(mo + pr), 'Total del día');
    }

    function _hora(iso) {
        const d = new Date(iso);
        return isNaN(d) ? '—' : d.toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit' });
    }

    function _detalleProductos(a) {
        if (!a) return '';
        const partes = [];
        partes.push(`<div class="mov-sub">🛢 ${esc(a.aceite_desc || 'Aceite')}${a.viscosidad ? ' · ' + esc(a.viscosidad) : ''} · ${esc(_lt(a.litros))}</div>`);
        if (a.filtro_codigo) partes.push(`<div class="mov-sub">+ ${esc(a.filtro_desc || a.filtro_codigo)}</div>`);
        (a.otros || []).forEach(o => partes.push(
            `<div class="mov-sub">+ ${esc(o.cantidad)} × ${esc(o.desc || o.codigo)}</div>`));
        return partes.join('');
    }

    function _renderLista() {
        const cont = _$('ace-lista');
        if (_movs.length === 0) {
            cont.innerHTML = `<div class="placeholder-text">
                Sin cambios de aceite ${_fecha === MovComun.hoy() ? 'hoy' : 'ese día'}.<br>
                Registra el primero con el formulario de arriba.</div>`;
            return;
        }
        cont.innerHTML = `
        <table class="tll-tabla mov-tabla">
            <thead><tr>
                <th>Hora</th><th>Técnico</th><th>Vehículo</th><th>Detalle</th><th>Pago</th>
                <th style="text-align:right">Mano de obra</th>
                <th style="text-align:right">Productos</th>
                <th style="text-align:right">Total</th><th></th>
            </tr></thead>
            <tbody>
            ${_movs.map(m => {
                const anulada = m.venta?.estado === 'anulada';
                const total = _num(m.monto_mano_obra) + _num(m.monto_producto);
                const a = m.aceite;
                return `
                <tr class="${anulada ? 'mov-anulada' : ''}">
                    <td class="mov-mono">${esc(_hora(m.created_at))}</td>
                    <td>${esc(m.tecnico?.nombre || '—')}</td>
                    <td class="mov-trabajo">
                        ${m.patente ? `<span class="mov-chip">${esc(m.patente)}</span>` : '<span class="mov-cero">Sin patente</span>'}
                        ${a?.km_actual != null ? `<div class="mov-sub">${esc(_km(a.km_actual))}</div>` : ''}
                        ${a?.km_proximo != null ? `<div class="mov-sub">próximo: ${esc(_km(a.km_proximo))}</div>` : ''}
                    </td>
                    <td class="mov-trabajo">
                        <strong>${esc(m.descripcion)}</strong>
                        ${_detalleProductos(a)}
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
                                : `<button class="tll-btn tll-btn--ghost ace-anular" data-id="${m.id}">Anular</button>`}
                    </td>
                </tr>`;
            }).join('')}
            </tbody>
        </table>`;
        cont.querySelectorAll('.ace-anular').forEach(b =>
            b.addEventListener('click', () => _pedirAnulacion(_movs.find(m => m.id === b.dataset.id))));
    }

    function _renderResumen() {
        const v = _vigentes();
        const aside = _$('ace-resumen');
        if (v.length === 0) { aside.innerHTML = ''; return; }

        const por = {};
        MovComun.MEDIOS.forEach(([k]) => { por[k] = { mo: 0, pr: 0 }; });
        const tec = {};
        v.forEach(m => {
            por[m.medio_pago].mo += _num(m.monto_mano_obra);
            por[m.medio_pago].pr += _num(m.monto_producto);
            const t = (tec[m.tecnico_id] ||= { nombre: m.tecnico?.nombre || '—', n: 0, lt: 0, mo: 0 });
            t.n++; t.lt += _num(m.aceite?.litros); t.mo += _num(m.monto_mano_obra);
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
            ${Object.values(tec).sort((a, b) => b.n - a.n || b.mo - a.mo).map(t => `
                <div class="mov-tec-fila">
                    <div><strong>${esc(t.nombre)}</strong>
                        <div class="mov-sub">${t.n} ${t.n === 1 ? 'cambio' : 'cambios'} · ${esc(_lt(t.lt))}</div></div>
                    <div class="mov-num"><strong>${fmtCLP(t.mo)}</strong><div class="mov-sub">mano de obra</div></div>
                </div>`).join('')}
        </div>`;
    }

    // ── Registrar ─────────────────────────────────────────────────
    async function _registrar() {
        if (_guardando) return;

        const tecnico = _$('ace-tec').value;
        const { mo, total } = _montos();
        const extras = _extras();

        if (!tecnico) { avisar('Elige el técnico', 'error'); _$('ace-tec').focus(); return; }
        if (!_sel.aceite) { avisar('Elige el aceite de la lista', 'error'); _$('ace-aceite').focus(); return; }
        const cant = _num(_$('ace-cant').value);
        if (cant <= 0) { avisar('Indica cuántos litros de aceite', 'error'); _$('ace-cant').focus(); return; }
        if (_$('ace-filtro').value.trim() && !_sel.filtro) {
            avisar('Elige el filtro de la lista (o déjalo vacío)', 'error'); _$('ace-filtro').focus(); return;
        }
        const sinResolver = extras.find(f => !f.rep);
        if (sinResolver) {
            avisar(`Elige "${sinResolver.texto}" de la lista o quita la fila`, 'error');
            sinResolver.el.querySelector('.ace-x-prod').focus(); return;
        }
        if (extras.some(f => f.cant <= 0)) { avisar('Revisa la cantidad de los productos adicionales', 'error'); return; }
        if (total <= 0) { avisar('El total no puede ser cero', 'error'); return; }
        const faltan = _pedidos().find(p => p.cant > Number(p.rep.stock));
        if (faltan) { avisar(`Stock insuficiente de ${faltan.rep.codigo}: quedan ${faltan.rep.stock}`, 'error'); return; }
        if (MovComun.usaCaja() && !_caja) { avisar('Abre la caja antes de registrar cobros', 'error'); return; }

        const km = _$('ace-km').value.trim() === '' ? null : Math.round(_num(_$('ace-km').value));
        const kmp = _$('ace-kmp').value.trim() === '' ? null : Math.round(_num(_$('ace-kmp').value));
        const programar = _$('ace-prog') ? _$('ace-prog').checked : false;

        _guardando = true;
        const btn = _$('ace-reg');
        btn.disabled = true;
        try {
            const { data, error } = await db.rpc('fn_registrar_aceite_express', {
                p_empresa_id:      window.appData.usuario.empresa_id,
                p_tecnico_id:      tecnico,
                p_fecha:           _fecha,
                p_patente:         normalizarPatente(_$('ace-patente').value) || null,
                p_km:              km,
                p_aceite_codigo:   _sel.aceite.codigo,
                p_aceite_cantidad: cant,
                p_aceite_precio:   _num(_$('ace-prec').value),
                p_litros:          MovComun.litrosDe(_sel.aceite, cant),
                p_viscosidad:      _$('ace-visc').value.trim() || null,
                p_filtro_codigo:   _sel.filtro?.codigo || null,
                p_filtro_precio:   _sel.filtro ? _num(_$('ace-fprec').value) : null,
                p_otros:           extras.map(f => ({ codigo: f.rep.codigo, cantidad: f.cant, precio: f.prec })),
                p_monto_mano_obra: mo,
                p_km_proximo:      kmp,
                p_fecha_proxima:   _$('ace-fp').value || null,
                p_programar:       programar,
                p_medio_pago:      _sel.medio,
                p_caja_id:         _caja?.id || null,
                p_observacion:     _$('ace-obs').value.trim() || null,
                p_usuario:         window.appData.usuario.rut
            });
            if (error) {
                if (['PGRST202', '42883'].includes(error.code)) {
                    avisar('Falta ejecutar sql/56_aceite_express.sql en Supabase', 'error'); return;
                }
                throw error;
            }
            if (!data?.ok) { avisar(data?.error || 'No se pudo registrar', 'error'); return; }

            let msg = `Registrado · ${fmtCLP(data.total)} · Venta N° ${data.numero}`;
            if (programar && _veh) {
                msg += data.recordatorio
                    ? ` · Próximo cambio programado (${_km(data.km_proximo)} o ${fmtFecha(data.fecha_proxima)})`
                    : ' · No se pudo programar el recordatorio';
            }
            avisar(msg, programar && _veh && !data.recordatorio ? 'error' : undefined);
            _limpiarForm();
            await Promise.all([recargar(), _cargarRepuestos().then(_pintarDatalists)]);
            _$('ace-patente').focus();
        } catch (err) {
            console.error('[Aceite] registrar:', err);
            avisar('Error al registrar. Revisa la consola.', 'error');
        } finally {
            _guardando = false;
            _pintarAviso();
        }
    }

    function _limpiarForm() {
        // Se conservan técnico, medio de pago y fecha: se repiten de un cambio al siguiente
        ['ace-patente', 'ace-km', 'ace-mo', 'ace-aceite', 'ace-prec', 'ace-visc',
         'ace-filtro', 'ace-fprec', 'ace-kmp', 'ace-obs'].forEach(id => { _$(id).value = ''; });
        _$('ace-km').placeholder = 'Ej: 82000';
        _$('ace-cant').value = 4; _$('ace-cant').disabled = true; _$('ace-prec').disabled = true;
        _$('ace-cant-lbl').textContent = 'Litros';
        _$('ace-fprec').disabled = true;
        _$('ace-extras').innerHTML = '';
        _$('ace-add-extra').disabled = false;
        _sel.aceite = null; _sel.filtro = null;
        _sel.moAuto = true; _sel.viscAuto = true; _sel.kmProxAuto = true; _sel.fechaProxAuto = true;
        _veh = null; _hint.pat = ''; _hint.ult = '';
        _pintarFechaProxima();
        _aplicarMoCatalogo();
        _pintarTotal();
        _pintarHint();
    }

    // ── Intervalo del próximo cambio ──────────────────────────────
    function _abrirCfg() {
        abrirModal(`
        <div class="tll-modal-header">
            <h3>Próximo cambio de aceite</h3>
            <button class="tll-modal-cerrar" onclick="cerrarModal()">✕</button>
        </div>
        <div class="tll-form-grid">
            <div class="tll-field">
                <label>Cada cuántos kilómetros</label>
                <input class="tll-input" id="ace-c-km" type="number" min="1000" max="100000" step="500"
                       value="${_num(_cfg.aceite_cada_km) || 10000}">
            </div>
            <div class="tll-field">
                <label>O cada cuántos meses</label>
                <input class="tll-input" id="ace-c-meses" type="number" min="1" max="36" step="1"
                       value="${_num(_cfg.aceite_cada_meses) || 6}">
            </div>
        </div>
        <div class="mov-ayuda" style="margin-top:.8rem">
            Al registrar un cambio, el próximo se propone con estos intervalos (puedes ajustarlo en cada caso).
            Se avisa por lo que ocurra primero. No modifica cambios ya registrados.</div>
        <div class="tll-modal-footer">
            <button class="tll-btn tll-btn--ghost" onclick="cerrarModal()">Cancelar</button>
            <button class="tll-btn tll-btn--primary" id="ace-c-ok">Guardar</button>
        </div>`, '480px');

        _$('ace-c-ok').addEventListener('click', async () => {
            const km = Math.round(_num(_$('ace-c-km').value));
            const meses = Math.round(_num(_$('ace-c-meses').value));
            if (km < 1000 || km > 100000) { avisar('Los kilómetros deben estar entre 1.000 y 100.000', 'error'); return; }
            if (meses < 1 || meses > 36) { avisar('Los meses deben estar entre 1 y 36', 'error'); return; }
            const btn = _$('ace-c-ok');
            btn.disabled = true;
            try {
                _cfg = await MovComun.guardarConfig({ aceite_cada_km: km, aceite_cada_meses: meses });
                avisar('Intervalo guardado');
                cerrarModal();
                _pintarCfg();
                _pintarKmProximo();
                _pintarFechaProxima();
            } catch (err) {
                console.error('[Aceite] config:', err);
                btn.disabled = false;
                avisar(['42703', 'PGRST204'].includes(err.code)
                    ? 'Falta ejecutar sql/56_aceite_express.sql en Supabase'
                    : 'No se pudo guardar el intervalo', 'error');
            }
        });
    }

    // ── Anular ────────────────────────────────────────────────────
    function _pedirAnulacion(m) {
        if (!m) return;
        abrirModal(`
        <div class="tll-modal-header">
            <h3>Anular cambio de aceite</h3>
            <button class="tll-modal-cerrar" onclick="cerrarModal()">✕</button>
        </div>
        <p style="font-size:.85rem;color:var(--text-secondary);margin-bottom:.9rem">
            <strong>${esc(m.descripcion)}</strong> · ${esc(m.tecnico?.nombre || '')}${m.patente ? ' · ' + esc(m.patente) : ''} ·
            ${fmtCLP(_num(m.monto_mano_obra) + _num(m.monto_producto))}<br>
            Se devuelven los productos al inventario y queda la salida en caja. Si había dejado programado el próximo
            cambio en Mantenciones, ese recordatorio se cancela. El cambio deja de sumar en los resúmenes.
        </p>
        <div class="tll-field">
            <label>Motivo</label>
            <input class="tll-input" id="ace-a-motivo" value="Error de digitación" maxlength="120">
        </div>
        <div class="tll-modal-footer">
            <button class="tll-btn tll-btn--ghost" onclick="cerrarModal()">Cancelar</button>
            <button class="tll-btn tll-btn--danger" id="ace-a-ok">Anular cambio</button>
        </div>`, '500px');

        _$('ace-a-ok').addEventListener('click', async () => {
            const btn = _$('ace-a-ok');
            btn.disabled = true;
            try {
                const { data, error } = await db.rpc('fn_anular_movimiento_trabajo', {
                    p_empresa_id:    window.appData.usuario.empresa_id,
                    p_movimiento_id: m.id,
                    p_motivo:        _$('ace-a-motivo').value.trim() || null,
                    p_usuario:       window.appData.usuario.rut
                });
                if (error) throw error;
                if (!data?.ok) { avisar(data?.error || 'No se pudo anular', 'error'); btn.disabled = false; return; }
                avisar('Cambio de aceite anulado');
                cerrarModal();
                await Promise.all([recargar(), _cargarRepuestos().then(_pintarDatalists)]);
            } catch (err) {
                console.error('[Aceite] anular:', err);
                btn.disabled = false;
                avisar('Error al anular. Revisa la consola.', 'error');
            }
        });
    }

    return { init, recargar };

})();
