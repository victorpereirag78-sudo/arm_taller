// ================================================================
// movimientos-comun.js — Piezas compartidas de Control de movimientos,
// Resumen semanal y Trabajos (medios de pago, fechas y semana, config).
// Cargar antes de modulo-trabajos / modulo-movimientos / modulo-resumen-semanal.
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

    // ── Configuración del taller (día de inicio de semana, base de comisión) ──
    const CFG_DEFAULT = { semana_inicio: 6, comision_base: 'neto' };   // sábado, sobre neto
    let _cfg = null;

    async function config(forzar = false) {
        if (_cfg && !forzar) return _cfg;
        try {
            const { data, error } = await db.from('taller_config_movimientos')
                .select('semana_inicio, comision_base')
                .eq('empresa_id', window.appData.usuario.empresa_id).maybeSingle();
            if (error) throw error;
            _cfg = { ...CFG_DEFAULT, ...(data || {}) };
        } catch (err) {
            console.warn('[Movimientos] config:', err.message);
            _cfg = { ...CFG_DEFAULT };
        }
        return _cfg;
    }

    async function guardarConfig(parcial) {
        const fila = {
            empresa_id: window.appData.usuario.empresa_id,
            ...(await config()), ...parcial,
            updated_at: new Date().toISOString()
        };
        const { error } = await db.from('taller_config_movimientos')
            .upsert(fila, { onConflict: 'empresa_id' });
        if (error) throw error;
        _cfg = { semana_inicio: fila.semana_inicio, comision_base: fila.comision_base };
        return _cfg;
    }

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
        lbl, num, neto,
        iso, aFecha, hoy, sumarDias, diasEntre, inicioSemana, rangoSemana, fmtDiaLargo,
        config, guardarConfig, tecnicos, usaCaja, usaInventario, cajaAbierta, imprimir
    };

})();
