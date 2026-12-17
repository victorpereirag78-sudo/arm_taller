// ================================================================
// modulo-trabajos.js — Catálogo de trabajos (servicios) del taller
// CRUD sobre taller_trabajos (sql/54). Alimenta el autocompletado de
// Control de movimientos: al elegir un trabajo se propone su precio.
// Los precios van CON IVA incluido, como en Ventas.
// ================================================================

const ModuloTrabajos = (() => {

    let _trabajos   = [];
    let _editando   = null;
    let _busqueda   = '';
    let _categoria  = '';
    let _verInactivos = false;

    const CATS = MovComun.CATEGORIAS;
    const _lbl = (k) => MovComun.lbl(CATS, k);

    // Trabajos habituales de un taller, con precio de mano de obra de referencia
    // (con IVA). Son una sugerencia para arrancar: cada taller los ajusta.
    const SUGERIDOS = [
        ['Cambio de aceite y filtro', 'aceite', 15000],
        ['Cambio de filtro de aire', 'aceite', 6000],
        ['Cambio de filtro de polen', 'aceite', 6000],
        ['Cambio de filtro de combustible', 'aceite', 12000],
        ['Mantención 10.000 km', 'mantencion', 45000],
        ['Mantención 20.000 km', 'mantencion', 60000],
        ['Mantención 40.000 km', 'mantencion', 95000],
        ['Revisión pre-viaje', 'mantencion', 20000],
        ['Cambio de refrigerante', 'mantencion', 25000],
        ['Cambio de pastillas delanteras', 'frenos', 25000],
        ['Cambio de pastillas traseras', 'frenos', 25000],
        ['Cambio de discos delanteros', 'frenos', 35000],
        ['Cambio de líquido de frenos', 'frenos', 20000],
        ['Cambio de zapatas traseras', 'frenos', 30000],
        ['Cambio de bujías', 'motor', 20000],
        ['Limpieza de inyectores', 'motor', 35000],
        ['Cambio de correa de accesorios', 'motor', 30000],
        ['Cambio de correa de distribución', 'motor', 120000],
        ['Cambio de bomba de agua', 'motor', 60000],
        ['Cambio de termostato', 'motor', 35000],
        ['Cambio de amortiguadores (par)', 'suspension', 50000],
        ['Cambio de terminales de dirección', 'suspension', 30000],
        ['Cambio de bieletas', 'suspension', 25000],
        ['Cambio de rótulas', 'suspension', 35000],
        ['Alineación', 'suspension', 18000],
        ['Balanceo (4 ruedas)', 'neumaticos', 12000],
        ['Cambio de neumático (por unidad)', 'neumaticos', 5000],
        ['Reparación de neumático', 'neumaticos', 6000],
        ['Cambio de batería', 'electrico', 10000],
        ['Revisión de alternador / partida', 'electrico', 25000],
        ['Cambio de ampolleta', 'electrico', 5000],
        ['Scanner / diagnóstico computarizado', 'diagnostico', 25000],
        ['Diagnóstico de ruidos y vibraciones', 'diagnostico', 20000]
    ];

    async function init() {
        const cont = document.getElementById('contenido-trabajos');
        if (!cont) return;

        cont.innerHTML = `
            <div class="tll-kpis" id="trb-kpis"></div>
            <div class="tll-toolbar">
                <button class="tll-btn tll-btn--primary" id="trb-nuevo">+ Nuevo trabajo</button>
                <input class="tll-input" id="trb-buscar" placeholder="Buscar trabajo…" style="max-width:240px">
                <select class="tll-select" id="trb-cat" style="max-width:210px">
                    <option value="">Todas las categorías</option>
                    ${CATS.map(([v, t]) => `<option value="${v}">${t}</option>`).join('')}
                </select>
                <label class="mov-check"><input type="checkbox" id="trb-inact"> Ver inactivos</label>
                <div class="tll-toolbar-sep"></div>
                <button class="tll-btn tll-btn--ghost" id="trb-sugeridos"
                        title="Agrega los trabajos más comunes que aún no tengas">Cargar sugeridos</button>
            </div>
            <div id="trb-lista" class="tll-tabla-wrap"></div>`;

        document.getElementById('trb-nuevo').addEventListener('click', () => _abrirForm(null));
        document.getElementById('trb-sugeridos').addEventListener('click', _cargarSugeridos);
        document.getElementById('trb-buscar').addEventListener('input', (e) => {
            _busqueda = e.target.value.trim().toLowerCase(); _renderLista();
        });
        document.getElementById('trb-cat').addEventListener('change', (e) => {
            _categoria = e.target.value; _renderLista();
        });
        document.getElementById('trb-inact').addEventListener('change', (e) => {
            _verInactivos = e.target.checked; _renderLista();
        });

        await recargar();
    }

    async function recargar() {
        try {
            const { data, error } = await db.from('taller_trabajos')
                .select('*').eq('empresa_id', window.appData.usuario.empresa_id)
                .order('categoria').order('nombre');
            if (error) throw error;
            _trabajos = data || [];
            _renderKpis();
            _renderLista();
        } catch (err) {
            console.error('[Trabajos] cargar:', err);
            document.getElementById('trb-lista').innerHTML =
                errorCarga(err, '54_movimientos_trabajo.sql', 'el catálogo de trabajos');
        }
    }

    function _renderKpis() {
        const act = _trabajos.filter(t => t.activo);
        const prom = act.length ? act.reduce((s, t) => s + MovComun.num(t.precio), 0) / act.length : 0;
        const cats = new Set(act.map(t => t.categoria)).size;
        const k = (ico, v, l) => `<div class="tll-kpi"><span class="tll-kpi-icono">${ico}</span>
            <div class="tll-kpi-valor" style="font-size:1.5rem">${esc(v)}</div>
            <div class="tll-kpi-label">${esc(l)}</div></div>`;
        document.getElementById('trb-kpis').innerHTML =
            k('🛠', act.length, 'Trabajos activos') +
            k('🗂', cats, 'Categorías en uso') +
            k('💲', fmtCLP(prom), 'Precio promedio (con IVA)');
    }

    function _filtrados() {
        return _trabajos.filter(t =>
            (_verInactivos || t.activo) &&
            (!_categoria || t.categoria === _categoria) &&
            (!_busqueda || t.nombre.toLowerCase().includes(_busqueda)));
    }

    function _renderLista() {
        const cont = document.getElementById('trb-lista');
        if (!cont) return;

        if (_trabajos.length === 0) {
            cont.innerHTML = `<div class="placeholder-text">
                Aún no hay trabajos en el catálogo.<br>
                Crea el primero con <strong>+ Nuevo trabajo</strong> o parte con
                <strong>Cargar sugeridos</strong> y ajusta los precios.</div>`;
            return;
        }
        const lista = _filtrados();
        if (lista.length === 0) {
            cont.innerHTML = '<div class="placeholder-text">Ningún trabajo coincide con el filtro.</div>';
            return;
        }
        cont.innerHTML = `
        <table class="tll-tabla">
            <thead><tr>
                <th>Trabajo</th><th>Categoría</th>
                <th style="text-align:right">Precio (con IVA)</th>
                <th style="text-align:right">Neto</th><th></th><th></th>
            </tr></thead>
            <tbody>
            ${lista.map(t => `
                <tr style="${t.activo ? '' : 'opacity:.55'}">
                    <td><strong>${esc(t.nombre)}</strong></td>
                    <td>${esc(_lbl(t.categoria))}</td>
                    <td style="text-align:right;font-family:var(--font-mono)">${fmtCLP(t.precio)}</td>
                    <td style="text-align:right;font-family:var(--font-mono);color:var(--text-muted)">${fmtCLP(MovComun.neto(t.precio))}</td>
                    <td>${t.activo ? '' : '<span class="tll-badge anulada">Inactivo</span>'}</td>
                    <td style="text-align:right">
                        <button class="tll-btn tll-btn--ghost trb-editar" data-id="${t.id}">Editar</button>
                    </td>
                </tr>`).join('')}
            </tbody>
        </table>`;
        cont.querySelectorAll('.trb-editar').forEach(b =>
            b.addEventListener('click', () => _abrirForm(_trabajos.find(t => t.id === b.dataset.id))));
    }

    function _abrirForm(t) {
        _editando = t;
        abrirModal(`
        <div class="tll-modal-header">
            <h3>${t ? 'Editar trabajo' : 'Nuevo trabajo'}</h3>
            <button class="tll-modal-cerrar" onclick="cerrarModal()">✕</button>
        </div>
        <div class="tll-form-grid">
            <div class="tll-field tll-field--full">
                <label>Nombre del trabajo *</label>
                <input class="tll-input" id="trb-f-nombre" value="${esc(t?.nombre || '')}"
                       placeholder="Ej: Cambio de pastillas delanteras" maxlength="120">
            </div>
            <div class="tll-field">
                <label>Categoría</label>
                <select class="tll-select" id="trb-f-cat">
                    ${CATS.map(([v, n]) => `<option value="${v}" ${(t?.categoria || 'otros') === v ? 'selected' : ''}>${n}</option>`).join('')}
                </select>
            </div>
            <div class="tll-field">
                <label>Precio de mano de obra (con IVA)</label>
                <input class="tll-input" id="trb-f-precio" type="number" min="0" step="1" value="${t?.precio ?? ''}">
                <div id="trb-f-neto" class="mov-ayuda"></div>
            </div>
            <div class="tll-field tll-field--full">
                <label class="mov-check"><input type="checkbox" id="trb-f-activo" ${t?.activo === false ? '' : 'checked'}>
                    Activo (aparece al registrar movimientos)</label>
            </div>
        </div>
        <div class="tll-modal-footer">
            <button class="tll-btn tll-btn--ghost" onclick="cerrarModal()">Cancelar</button>
            <button class="tll-btn tll-btn--primary" id="trb-guardar">Guardar</button>
        </div>`, '520px');

        const precio = document.getElementById('trb-f-precio');
        const pintarNeto = () => {
            const v = MovComun.num(precio.value);
            document.getElementById('trb-f-neto').textContent =
                v > 0 ? `Neto ${fmtCLP(MovComun.neto(v))} + IVA ${fmtCLP(v - MovComun.neto(v))}` : '';
        };
        precio.addEventListener('input', pintarNeto);
        pintarNeto();
        document.getElementById('trb-guardar').addEventListener('click', _guardar);
        document.getElementById('trb-f-nombre').focus();
    }

    async function _guardar() {
        const nombre = document.getElementById('trb-f-nombre').value.trim();
        const precio = MovComun.num(document.getElementById('trb-f-precio').value);
        if (!nombre) { avisar('Escribe el nombre del trabajo', 'error'); return; }
        if (precio < 0) { avisar('El precio no puede ser negativo', 'error'); return; }

        const fila = {
            empresa_id: window.appData.usuario.empresa_id,
            nombre,
            categoria: document.getElementById('trb-f-cat').value,
            precio,
            activo: document.getElementById('trb-f-activo').checked
        };
        const btn = document.getElementById('trb-guardar');
        btn.disabled = true;
        try {
            const q = _editando
                ? db.from('taller_trabajos').update(fila).eq('id', _editando.id)
                : db.from('taller_trabajos').insert(fila);
            const { error } = await q;
            if (error) throw error;
            avisar(_editando ? 'Trabajo actualizado' : 'Trabajo creado');
            cerrarModal();
            await recargar();
        } catch (err) {
            console.error('[Trabajos] guardar:', err);
            btn.disabled = false;
            avisar(err.code === '23505' ? 'Ya existe un trabajo con ese nombre' : 'No se pudo guardar. Revisa la consola.', 'error');
        }
    }

    async function _cargarSugeridos() {
        const existentes = new Set(_trabajos.map(t => t.nombre.toLowerCase()));
        const nuevos = SUGERIDOS.filter(([n]) => !existentes.has(n.toLowerCase()));
        if (nuevos.length === 0) { avisar('Ya tienes todos los trabajos sugeridos'); return; }
        if (!confirm(`Se agregarán ${nuevos.length} trabajos con precios de referencia (con IVA).\n` +
                     'Después puedes editar cada precio. ¿Continuar?')) return;

        const eid = window.appData.usuario.empresa_id;
        try {
            const { error } = await db.from('taller_trabajos').insert(
                nuevos.map(([nombre, categoria, precio]) => ({ empresa_id: eid, nombre, categoria, precio })));
            if (error) throw error;
            avisar(`${nuevos.length} trabajos agregados`);
            await recargar();
        } catch (err) {
            console.error('[Trabajos] sugeridos:', err);
            avisar('No se pudieron cargar los sugeridos', 'error');
        }
    }

    return { init, recargar };

})();
