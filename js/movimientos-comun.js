// ================================================================
// movimientos-comun.js — Piezas compartidas de Control de movimientos,
// Resumen semanal y Trabajos (medios de pago, fechas y semana, config).
// Cargar antes de modulo-trabajos / modulo-movimientos / modulo-resumen-semanal
// y de modulo-aceite / modulo-resumen-aceite.
// ================================================================

const MovComun = (() => {

    const MEDIOS = [
        ['efectivo', 'Efectivo'], ['debito', 'Débito'],
        ['credito', 'Crédito'],   ['transferencia', 'Transferencia']
    ];

    const CATEGORIAS = [
        ['mantencion', 'Mantención'],       ['aceite', 'Aceite y filtros'],
        ['frenos', 'Frenos'],               ['motor', 'Motor'],
        ['suspension', 'Suspensión y dirección'], ['electrico', 'Eléctrico y baterías'],
        ['neumaticos', 'Neumáticos'],       ['diagnostico', 'Diagnóstico'],
        ['otros', 'Otros']
    ];

    // Quiénes pueden figurar como técnico en un movimiento
    const CARGOS_TECNICO = ['mecanico', 'jefe_taller', 'ayudante'];

    const DIAS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];

    const lbl = (arr, k) => (arr.find(x => x[0] === k) || [k, k || '—'])[1];
    const num = (v) => { const n = parseFloat(v); return Number.isFinite(n) ? n : 0; };
    const neto = (conIva) => Math.round(num(conIva) / (1 + IVA_TASA));

    // ── Fechas (siempre locales: new Date('2026-12-12') cae en UTC y se corre un día) ──
    function iso(d) {
        const m = String(d.getMonth() + 1).padStart(2, '0');
        const dd = String(d.getDate()).padStart(2, '0');
        return `${d.getFullYear()}-${m}-${dd}`;
    }
    function aFecha(s) {
        const [y, m, d] = String(s).slice(0, 10).split('-').map(Number);
        return new Date(y, m - 1, d);
    }
    const hoy = () => iso(new Date());
    function sumarDias(s, n) {
        const d = aFecha(s); d.setDate(d.getDate() + n); return iso(d);
    }
    function diasEntre(desde, hasta) {
        return Math.round((aFecha(hasta) - aFecha(desde)) / 86400000) + 1;
    }
    /** Primer día de la semana que contiene a `s`, si la semana parte en `diaInicio` (0 dom … 6 sáb). */
    function inicioSemana(s, diaInicio) {
        const dif = (aFecha(s).getDay() - diaInicio + 7) % 7;
        return sumarDias(s, -dif);
    }
    function rangoSemana(s, diaInicio) {
        const desde = inicioSemana(s, diaInicio);
        return { desde, hasta: sumarDias(desde, 6) };
    }
    /** "sáb 12-12-2026" */
    function fmtDiaLargo(s) {
        const d = aFecha(s);
        return `${DIAS[d.getDay()].slice(0, 3)} ${fmtFecha(s)}`;
    }

    /** Suma meses a una fecha ISO; si el día no existe en el mes destino, queda el último día. */
    function sumarMeses(s, n) {
        const d = aFecha(s);
        const dia = d.getDate();
        d.setDate(1);
        d.setMonth(d.getMonth() + n);
        const ultimo = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
        d.setDate(Math.min(dia, ultimo));
        return iso(d);
    }

    // ── Configuración del taller ──────────────────────────────────
    // Día de inicio de semana y base de comisión (sql/54); cada cuánto se
    // recomienda el próximo cambio de aceite (sql/56). Se lee con select('*')
    // para que un taller sin sql/56 siga funcionando con los valores por defecto.
    const CFG_DEFAULT = {
        semana_inicio: 6, comision_base: 'neto',          // sábado, sobre neto
        aceite_cada_km: 10000, aceite_cada_meses: 6
    };
    let _cfg = null;

    async function config(forzar = false) {
        if (_cfg && !forzar) return _cfg;
        try {
            const { data, error } = await db.from('taller_config_movimientos')
                .select('*')
                .eq('empresa_id', window.appData.usuario.empresa_id).maybeSingle();
            if (error) throw error;
            _cfg = { ...CFG_DEFAULT };
            Object.keys(CFG_DEFAULT).forEach(k => { if (data && data[k] != null) _cfg[k] = data[k]; });
        } catch (err) {
            console.warn('[Movimientos] config:', err.message);
            _cfg = { ...CFG_DEFAULT };
        }
        return _cfg;
    }

    /** Guarda solo lo que se indica; los intervalos de aceite se escriben únicamente si vienen en `parcial`. */
    async function guardarConfig(parcial) {
        const actual = await config();
        const fila = {
            empresa_id: window.appData.usuario.empresa_id,
            semana_inicio: actual.semana_inicio,
            comision_base: actual.comision_base,
            ...parcial,
            updated_at: new Date().toISOString()
        };
        const { error } = await db.from('taller_config_movimientos')
            .upsert(fila, { onConflict: 'empresa_id' });
        if (error) throw error;
        _cfg = { ...actual, ...parcial };
        return _cfg;
    }

    // ── Productos de aceite ───────────────────────────────────────
    /** Viscosidad SAE que aparece en el nombre ("Aceite sintético 5W30" → "5W30"). */
    function viscosidadDe(texto) {
        const m = /\b(\d{1,2}W-?\d{2})\b/i.exec(texto || '');
        return m ? m[1].toUpperCase().replace('-', '') : '';
    }

    /** Litros que contienen `cant` unidades del producto: por litro vale 1 L; un bidón, la capacidad de su nombre. */
    function litrosDe(rep, cant) {
        const q = num(cant);
        if (!rep || q <= 0) return 0;
        if (String(rep.unidad || '').toLowerCase().startsWith('lit')) return q;
        const m = /(\d+(?:[.,]\d+)?)\s*(?:l|lt|lts|litros?)\b/i.exec(rep.nombre || '');
        return m ? q * parseFloat(m[1].replace(',', '.')) : 0;
    }

    const esAceite = (r) => /aceite/i.test(r.nombre || '') || !!viscosidadDe(r.nombre)
        || /^ace/i.test(r.codigo || '');
    const esFiltro = (r) => /filtro/i.test(r.nombre || '') || /filtro/i.test(r.categoria || '');

    /** Número con separador de miles chileno: 82300 → "82.300". */
    const fmtNum = (n, dec = 0) => Number(n || 0).toLocaleString('es-CL', { maximumFractionDigits: dec });

    // ── Datos de apoyo ────────────────────────────────────────────
    async function tecnicos() {
        const { data, error } = await db.from('taller_empleados')
            .select('id, nombre, cargo, comision_mov_pct')
            .eq('empresa_id', window.appData.usuario.empresa_id)
            .eq('activo', true).in('cargo', CARGOS_TECNICO)
            .order('nombre');
        if (error) throw error;
        return data || [];
    }

    function usaCaja() {
        return moduloHabilitado('caja', window.appData.empresa?.modulos_activos);
    }
    function usaInventario() {
        return moduloHabilitado('inventario', window.appData.empresa?.modulos_activos);
    }
    function usaMantenciones() {
        return moduloHabilitado('mantenciones', window.appData.empresa?.modulos_activos);
    }

    /** Caja abierta del taller (o null). Solo se consulta si el módulo Caja está activo. */
    async function cajaAbierta() {
        if (!usaCaja()) return null;
        const { data, error } = await db.from('taller_cajas')
            .select('id, numero, fecha_apertura')
            .eq('empresa_id', window.appData.usuario.empresa_id)
            .eq('estado', 'abierta').limit(1);
        if (error) throw error;
        return data?.[0] || null;
    }

    // ── Cierre semanal (sql/58) ───────────────────────────────────
    /** Cierre vigente que contiene la fecha, o null. Sin sql/58 no hay cierres: devuelve null. */
    async function cierreDeFecha(fecha) {
        try {
            const { data, error } = await db.from('taller_cierres_semanales')
                .select('id, desde, hasta')
                .eq('empresa_id', window.appData.usuario.empresa_id)
                .eq('estado', 'cerrado')
                .lte('desde', fecha).gte('hasta', fecha).limit(1);
            if (error) throw error;
            return data?.[0] || null;
        } catch (err) {
            console.warn('[Movimientos] cierre de la fecha:', err.message);
            return null;
        }
    }

    /** Aviso "semana cerrada" para el panel de movimientos o de aceite. */
    function avisoCierre(c) {
        const puede = (window.appData.modulos || []).includes('panel-resumen-semanal');
        return `<div class="tll-recep-notfound mov-cierre-aviso" style="margin-bottom:.8rem">
            🔒 <strong>Semana cerrada</strong> (${esc(fmtFecha(c.desde))} al ${esc(fmtFecha(c.hasta))}).
            No se pueden registrar ni anular trabajos de esas fechas.
            ${puede ? '<a href="#" class="mov-ir-resumen">Reabrir en Resumen semanal</a>'
                    : 'Pide a un administrador que reabra la semana.'}</div>`;
    }

    function enlazarAvisoCierre(cont) {
        cont.querySelector('.mov-ir-resumen')?.addEventListener('click', (e) => {
            e.preventDefault(); mostrarPanel('panel-resumen-semanal');
        });
    }

    // ── Impresión (ventana en blanco lista para imprimir o guardar PDF) ──
    const CSS_IMPRESION = `
        *{box-sizing:border-box} body{font-family:Arial,Helvetica,sans-serif;color:#111;margin:0;padding:24px;font-size:12px}
        h1{font-size:18px;margin:0 0 2px} h2{font-size:13px;margin:18px 0 6px}
        .sub{color:#555;margin-bottom:14px}
        table{width:100%;border-collapse:collapse;margin-bottom:10px}
        th{background:#f1f3f7;text-align:left;font-size:10px;text-transform:uppercase;letter-spacing:.04em}
        th,td{border:1px solid #cfd5e1;padding:5px 7px} td.n,th.n{text-align:right;white-space:nowrap}
        tfoot td{font-weight:700;background:#f7f8fb}
        .tot{margin-top:10px;display:flex;gap:18px;flex-wrap:wrap}
        .tot div{border:1px solid #cfd5e1;border-radius:6px;padding:8px 12px;min-width:130px}
        .tot b{display:block;font-size:15px}
        .firmas{display:flex;gap:60px;margin-top:70px}
        .firmas div{flex:1;border-top:1px solid #111;text-align:center;padding-top:5px;font-size:11px}
        .hoja{page-break-after:always} .hoja:last-child{page-break-after:auto}
        .cab{display:flex;justify-content:space-between;align-items:flex-start;gap:20px}
        .cab .der{text-align:right;color:#555;font-size:11px;line-height:1.5}
        .tecnico{font-size:14px;margin:4px 0 12px}
        table.liq{width:55%;margin-left:auto;margin-top:6px}
        table.liq tr.tp td{font-size:15px;font-weight:700;background:#f1f3f7}
        .nota{color:#555;font-size:11px;margin-top:6px}
        thead{display:table-header-group} tr{page-break-inside:avoid}
        @media print{body{padding:0}}`;

    function imprimir(titulo, cuerpoHtml) {
        const w = window.open('', '_blank');
        if (!w) { avisar('El navegador bloqueó la ventana de impresión', 'error'); return false; }
        w.document.write(`<!DOCTYPE html><html lang="es"><head><meta charset="UTF-8">
            <title>${esc(titulo)}</title><style>${CSS_IMPRESION}</style></head>
            <body>${cuerpoHtml}</body></html>`);
        w.document.close();
        let impreso = false;
        const ir = () => { if (!impreso) { impreso = true; w.focus(); w.print(); } };
        w.addEventListener('load', ir);
        setTimeout(ir, 600);
        return true;
    }

    return {
        MEDIOS, CATEGORIAS, CARGOS_TECNICO, DIAS,
        lbl, num, neto, fmtNum,
        iso, aFecha, hoy, sumarDias, sumarMeses, diasEntre, inicioSemana, rangoSemana, fmtDiaLargo,
        viscosidadDe, litrosDe, esAceite, esFiltro,
        config, guardarConfig, tecnicos, usaCaja, usaInventario, usaMantenciones, cajaAbierta,
        cierreDeFecha, avisoCierre, enlazarAvisoCierre, imprimir
    };

})();
