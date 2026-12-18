// ================================================================
// CONFIG.JS — Configuración global de ARM TALLER
// Incluir PRIMERO antes que cualquier otro script
//
// Modelo de permisos (3 capas, se cruzan en Auth.calcularModulos):
//   1. MODULOS_CATALOGO  → qué módulos existen y qué paneles aporta cada uno
//   2. empresas.modulos_activos (jsonb) → qué contrató ESTE taller
//   3. ROL_MODULOS       → qué puede ver cada rol dentro del taller
// ================================================================

// ── Supabase (misma instancia que ARM Universal) ─────────────────
const SUPABASE_URL  = 'https://rhggndoqjnlzmfxsllto.supabase.co';
const SUPABASE_KEY  = 'sb_publishable_u1IIm1z1Ke3g-6SHBs1CQg_BBcqYup1';

// El token de sesión (sql/14_sesiones_taller.sql) viaja en una cabecera.
// Con él, las políticas RLS resuelven el empresa_id DENTRO de Postgres,
// en vez de confiar en el filtro que pone el navegador.
// En login.html no hay token todavía: el login va por RPC y no lo necesita.
const TLL_KEY_TOKEN = 'tll_token';

function _tllTokenGuardado() {
    try {
        return sessionStorage.getItem(TLL_KEY_TOKEN)
            || localStorage.getItem(TLL_KEY_TOKEN)
            || null;
    } catch { return null; }
}

const db = (() => {
    const token = _tllTokenGuardado();
    return window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY,
        token ? { global: { headers: { 'x-taller-token': token } } } : undefined);
})();

// ── Mi Vehículo (app del propietario, "ARM-DocsCars") ────────────
// Dominio donde vive la app del cliente. La ruta /vincular/:token la
// consume esa app para canjear la invitación. Va con www: sin www el
// subdominio no resuelve en DNS.
const MI_VEHICULO_URL = 'https://www.mivehiculo.armsistemas.cl';

function vinculoLink(token) {
    return `${MI_VEHICULO_URL.replace(/\/+$/, '')}/vincular/${token}`;
}

// ── Cómo informar al cliente ─────────────────────────────────────
// Los valores son los de la base (taller_clientes.canal_pref y
// taller_presupuestos.canal_aviso); 'mi_vehiculo' se muestra como "App".
const CANAL_AVISO = [
    ['ambos',       'App y WhatsApp'],
    ['mi_vehiculo', 'Solo App'],
    ['whatsapp',    'Solo WhatsApp'],
    ['auto',        'Automático (App si el vehículo está vinculado, si no WhatsApp)'],
    ['ninguno',     'No enviar avisos (se entrega en persona)']
];
const CANAL_NOMBRE = { mi_vehiculo: 'App', whatsapp: 'WhatsApp', email: 'correo' };

// ── Planes comerciales ───────────────────────────────────────────
const PLANES = {
    basico:      { nombre: 'Básico',      orden: 1 },
    profesional: { nombre: 'Profesional', orden: 2 },
    premium:     { nombre: 'Premium',     orden: 3 }
};

// ================================================================
// CATÁLOGO DE MÓDULOS
// ================================================================
// Cada taller enciende/apaga módulos desde el panel "Módulos".
//   base:     true  → siempre activo, no se puede apagar
//   requiere: []    → módulos que deben estar activos antes que éste
//   paneles:  []    → paneles que aporta al menú
//   estado:   'ok' | 'beta' | 'pendiente'  (pendiente = aún no construido)
// ================================================================
const MODULOS_CATALOGO = {

    nucleo: {
        nombre: 'Núcleo del taller',
        icono: '🛠',
        descripcion: 'Recepción de vehículos, órdenes de trabajo, clientes y vehículos.',
        plan: 'basico', base: true, requiere: [], estado: 'ok',
        paneles: ['panel-dashboard', 'panel-recepcion', 'panel-ordenes',
                  'panel-clientes', 'panel-vehiculos']
    },

    presupuestos: {
        nombre: 'Presupuestos',
        icono: '📋',
        descripcion: 'Cotizaciones con vigencia, versiones, margen y aprobación antes de convertirlas en OT.',
        plan: 'basico', requiere: [], estado: 'ok',
        paneles: ['panel-presupuestos']
    },

    inventario: {
        nombre: 'Inventario de repuestos',
        icono: '📦',
        descripcion: 'Catálogo, stock, costo promedio ponderado, kardex, mínimos y alertas.',
        plan: 'basico', requiere: [], estado: 'ok',
        paneles: ['panel-inventario']
    },

    ventas: {
        nombre: 'Ventas de mostrador',
        icono: '🧾',
        descripcion: 'Venta directa de repuestos y servicios, con descuento de stock e IVA.',
        plan: 'basico', requiere: ['inventario'], estado: 'ok',
        paneles: ['panel-ventas']
    },

    caja: {
        nombre: 'Caja y pagos de clientes',
        icono: '💵',
        descripcion: 'Apertura y cierre de turno, cobro de órdenes, medios de pago y arqueo.',
        plan: 'basico', requiere: [], estado: 'ok',
        paneles: ['panel-caja']
    },

    cxc: {
        nombre: 'Cuentas por cobrar',
        icono: '📈',
        descripcion: 'Deuda de clientes por órdenes y documentos, antigüedad y cobro desde caja.',
        plan: 'profesional', requiere: ['caja'], estado: 'ok',
        paneles: ['panel-cxc']
    },

    compras: {
        nombre: 'Compras y proveedores',
        icono: '🚚',
        descripcion: 'Órdenes de compra, recepción de mercadería y costo promedio ponderado.',
        plan: 'profesional', requiere: ['inventario'], estado: 'ok',
        paneles: ['panel-proveedores', 'panel-compras']
    },

    cxp: {
        nombre: 'Cuentas por pagar',
        icono: '📉',
        descripcion: 'Facturas de proveedor, antigüedad de la deuda y pagos desde caja.',
        plan: 'profesional', requiere: ['compras'], estado: 'ok',
        paneles: ['panel-cxp']
    },

    empleados: {
        nombre: 'Empleados',
        icono: '👷',
        descripcion: 'Ficha del personal, cargo, especialidad, tarifa hora y reglas de comisión.',
        plan: 'profesional', requiere: [], estado: 'ok',
        paneles: ['panel-empleados']
    },

    comisiones: {
        nombre: 'Comisiones',
        icono: '💰',
        descripcion: 'Liquidación mensual por mecánico y vendedor, aprobación y pago desde caja.',
        plan: 'profesional', requiere: ['empleados'], estado: 'ok',
        paneles: ['panel-comisiones']
    },

    movimientos: {
        nombre: 'Control de movimientos',
        icono: '📒',
        descripcion: 'Planilla diaria de trabajos por técnico con su medio de pago, resumen semanal para pagar a los técnicos y catálogo de trabajos.',
        plan: 'profesional', requiere: ['empleados'], estado: 'ok',
        paneles: ['panel-movimientos', 'panel-resumen-semanal', 'panel-trabajos']
    },

    aceite: {
        nombre: 'Aceite express',
        icono: '🛢',
        descripcion: 'Cambio de aceite y filtros en un solo registro (litros, viscosidad, km y próximo cambio) y resumen semanal de aceite por técnico.',
        plan: 'profesional', requiere: ['movimientos', 'inventario'], estado: 'ok',
        paneles: ['panel-aceite', 'panel-resumen-aceite']
    },

    agenda: {
        nombre: 'Agenda de citas',
        icono: '📅',
        descripcion: 'Tablero por bahía y mecánico, con bloqueo de choques y control de inasistencia.',
        plan: 'profesional', requiere: [], estado: 'ok',
        paneles: ['panel-agenda']
    },

    mantenciones: {
        nombre: 'Mantenciones programadas',
        icono: '🔔',
        descripcion: 'Recordatorios por kilometraje o fecha, revisión técnica, permiso y SOAP.',
        plan: 'profesional', requiere: [], estado: 'ok',
        paneles: ['panel-mantenciones']
    },

    gastos: {
        nombre: 'Gastos',
        icono: '🧾',
        descripcion: 'Arriendo, servicios, insumos, sueldos. Alimenta el resultado del periodo.',
        plan: 'basico', requiere: [], estado: 'ok',
        paneles: ['panel-gastos']
    },

    reportes: {
        nombre: 'Reportes y rentabilidad',
        icono: '📊',
        descripcion: 'Resultado del periodo, margen por OT, productividad y capital dormido.',
        plan: 'premium', requiere: [], estado: 'ok',
        paneles: ['panel-reportes']
    },

    facturacion: {
        nombre: 'Facturación electrónica (SII)',
        icono: '🧮',
        descripcion: 'Boleta y factura electrónica, folios CAF y libro de ventas.',
        plan: 'premium', requiere: ['ventas'], estado: 'pendiente',
        paneles: ['panel-dte']
    },

    administracion: {
        nombre: 'Administración',
        icono: '⚙',
        descripcion: 'Datos del taller, usuarios, roles, módulos, importación de datos y administración de talleres.',
        plan: 'basico', base: true, requiere: [], estado: 'ok',
        paneles: ['panel-taller', 'panel-usuarios', 'panel-modulos', 'panel-importador']
    }
};

// ── Derivados del catálogo (no editar a mano) ────────────────────
// panel → módulo que lo habilita. Los módulos base no exigen nada.
const MODULO_REQUIERE = Object.entries(MODULOS_CATALOGO)
    .reduce((acc, [clave, m]) => {
        if (!m.base) m.paneles.forEach(p => { acc[p] = clave; });
        return acc;
    }, {});

// panel → módulo (incluye los base), para saber de dónde viene un panel
const PANEL_MODULO = Object.entries(MODULOS_CATALOGO)
    .reduce((acc, [clave, m]) => {
        m.paneles.forEach(p => { acc[p] = clave; });
        return acc;
    }, {});

/** ¿El módulo está activo para esta empresa, con todas sus dependencias? */
function moduloHabilitado(clave, modulosEmpresa, _visitados = new Set()) {
    const m = MODULOS_CATALOGO[clave];
    if (!m) return false;
    if (m.base) return true;
    if (modulosEmpresa?.[clave] !== true) return false;

    // Dependencias (con corte de ciclos por si el catálogo queda mal armado)
    if (_visitados.has(clave)) return true;
    _visitados.add(clave);
    return (m.requiere || []).every(dep => moduloHabilitado(dep, modulosEmpresa, _visitados));
}

// ── Roles y permisos ─────────────────────────────────────────────
// Qué paneles puede ver cada rol. Se cruza con los módulos activos:
// si el taller no contrató el módulo, el panel no aparece aunque el rol lo tenga.
const ROL_MODULOS = {
    'admin': [
        'panel-dashboard', 'panel-recepcion', 'panel-ordenes', 'panel-presupuestos',
        'panel-clientes', 'panel-vehiculos', 'panel-agenda', 'panel-mantenciones',
        'panel-ventas', 'panel-caja', 'panel-cxc', 'panel-inventario',
        'panel-proveedores', 'panel-compras', 'panel-cxp', 'panel-gastos',
        'panel-empleados', 'panel-comisiones',
        'panel-movimientos', 'panel-aceite', 'panel-resumen-semanal', 'panel-resumen-aceite', 'panel-trabajos',
        'panel-reportes', 'panel-dte',
        'panel-taller', 'panel-usuarios', 'panel-modulos', 'panel-importador'
    ],
    'jefe_taller': [
        'panel-dashboard', 'panel-recepcion', 'panel-ordenes', 'panel-presupuestos',
        'panel-clientes', 'panel-vehiculos', 'panel-agenda', 'panel-mantenciones',
        'panel-inventario', 'panel-empleados', 'panel-comisiones', 'panel-gastos', 'panel-reportes',
        'panel-movimientos', 'panel-aceite', 'panel-resumen-semanal', 'panel-resumen-aceite', 'panel-trabajos'
    ],
    'recepcion': [
        'panel-dashboard', 'panel-recepcion', 'panel-ordenes', 'panel-presupuestos',
        'panel-clientes', 'panel-vehiculos', 'panel-agenda', 'panel-mantenciones',
        'panel-movimientos', 'panel-aceite'
    ],
    'mecanico': [
        'panel-ordenes'
    ],
    'vendedor': [
        'panel-dashboard', 'panel-ventas', 'panel-presupuestos',
        'panel-clientes', 'panel-inventario'
    ],
    'bodeguero': [
        'panel-inventario', 'panel-proveedores', 'panel-compras'
    ],
    'cajero': [
        'panel-dashboard', 'panel-caja', 'panel-ventas', 'panel-cxc', 'panel-clientes',
        'panel-movimientos', 'panel-aceite'
    ],
    'contador': [
        'panel-dashboard', 'panel-caja', 'panel-cxc', 'panel-cxp', 'panel-gastos',
        'panel-compras', 'panel-comisiones', 'panel-resumen-semanal', 'panel-resumen-aceite', 'panel-reportes', 'panel-dte'
    ],
    'lector': [
        'panel-dashboard', 'panel-ordenes', 'panel-clientes', 'panel-vehiculos',
        'panel-ventas', 'panel-inventario', 'panel-reportes'
    ]
};

const ROL_INFO = {
    admin:       { nombre: 'Administrador' },
    jefe_taller: { nombre: 'Jefe de taller' },
    recepcion:   { nombre: 'Recepción' },
    mecanico:    { nombre: 'Mecánico' },
    vendedor:    { nombre: 'Vendedor' },
    bodeguero:   { nombre: 'Bodeguero' },
    cajero:      { nombre: 'Cajero' },
    contador:    { nombre: 'Contador' },
    lector:      { nombre: 'Solo lectura' }
};

// ── Catálogo de paneles (título, tag y color) ────────────────────
const PANEL_INFO = {
    'panel-dashboard':    { titulo: 'Dashboard',          tag: 'admin',      label: 'GENERAL'   },
    'panel-recepcion':    { titulo: 'Recepción',          tag: 'ordenes',    label: 'INGRESO'   },
    'panel-ordenes':      { titulo: 'Órdenes de trabajo', tag: 'ordenes',    label: 'TALLER'    },
    'panel-presupuestos': { titulo: 'Presupuestos',       tag: 'ordenes',    label: 'COTIZAR'   },
    'panel-clientes':     { titulo: 'Clientes',           tag: 'clientes',   label: 'CLIENTES'  },
    'panel-vehiculos':    { titulo: 'Vehículos',          tag: 'vehiculos',  label: 'VEHÍCULOS' },
    'panel-agenda':       { titulo: 'Agenda',             tag: 'ordenes',    label: 'CITAS'     },
    'panel-mantenciones': { titulo: 'Mantenciones',       tag: 'vehiculos',  label: 'RECORDAR'  },
    'panel-ventas':       { titulo: 'Ventas',             tag: 'ventas',     label: 'VENTAS'    },
    'panel-caja':         { titulo: 'Caja',               tag: 'ventas',     label: 'PAGOS'     },
    'panel-cxc':          { titulo: 'Cuentas por cobrar', tag: 'ventas',     label: 'COBRAR'    },
    'panel-inventario':   { titulo: 'Inventario',         tag: 'inventario', label: 'REPUESTOS' },
    'panel-proveedores':  { titulo: 'Proveedores',        tag: 'inventario', label: 'COMPRAS'   },
    'panel-compras':      { titulo: 'Compras',            tag: 'inventario', label: 'COMPRAS'   },
    'panel-cxp':          { titulo: 'Cuentas por pagar',  tag: 'inventario', label: 'PAGAR'     },
    'panel-gastos':       { titulo: 'Gastos',             tag: 'admin',      label: 'FINANZAS'  },
    'panel-empleados':    { titulo: 'Empleados',          tag: 'clientes',   label: 'PERSONAL'  },
    'panel-comisiones':   { titulo: 'Comisiones',         tag: 'ventas',     label: 'PERSONAL'  },
    'panel-movimientos':  { titulo: 'Control de movimientos', tag: 'ventas', label: 'DIARIO'    },
    'panel-aceite':       { titulo: 'Aceite express',     tag: 'ventas',     label: 'ACEITE'    },
    'panel-resumen-semanal': { titulo: 'Resumen semanal', tag: 'ventas',     label: 'PAGO SEMANAL' },
    'panel-resumen-aceite': { titulo: 'Resumen de aceite', tag: 'ventas',     label: 'PAGO SEMANAL' },
    'panel-trabajos':     { titulo: 'Trabajos',           tag: 'ordenes',    label: 'CATÁLOGO'  },
    'panel-reportes':     { titulo: 'Reportes',           tag: 'admin',      label: 'ANÁLISIS'  },
    'panel-dte':          { titulo: 'Facturación',        tag: 'ventas',     label: 'SII'       },
    'panel-taller':       { titulo: 'Mi taller',          tag: 'admin',      label: 'ADMIN'     },
    'panel-usuarios':     { titulo: 'Usuarios',           tag: 'admin',      label: 'ADMIN'     },
    'panel-modulos':      { titulo: 'Módulos',            tag: 'admin',      label: 'ADMIN'     },
    'panel-importador':   { titulo: 'Importar datos',     tag: 'admin',      label: 'ADMIN'     }
};

// ── Estados de órdenes de trabajo ────────────────────────────────
// Los 12 estados del flujo. El código interno se conserva corto para
// no romper el SQL que ya lo usa (ver sql/20_ot_estados.sql); la
// etiqueta es lo que ve el usuario. La base (taller_ot_estados /
// taller_ot_transiciones) manda cuando está disponible; esto es el
// fallback y el orden por defecto.
const OT_ESTADOS = [
    'recepcion', 'diagnostico', 'diagnostico_terminado', 'presupuesto',
    'aprobada', 'rechazado', 'esperando_repuestos', 'reparacion',
    'trabajo_terminado', 'lista', 'entregada', 'anulada'
];

const OT_ESTADO_LABELS = {
    recepcion:             'Recepcionado',
    diagnostico:           'En diagnóstico',
    diagnostico_terminado: 'Diagnóstico terminado',
    presupuesto:           'Esperando aprobación',
    aprobada:              'Aprobado',
    rechazado:             'Rechazado',
    esperando_repuestos:   'Esperando repuestos',
    reparacion:            'En reparación',
    trabajo_terminado:     'Trabajo terminado',
    lista:                 'Listo para retirar',
    entregada:             'Entregado',
    anulada:               'Anulado'
};

// Clase de color del badge (paleta tll-badge de app.css)
const OT_ESTADO_CLASE = {
    recepcion:             'recepcion',
    diagnostico:           'diagnostico',
    diagnostico_terminado: 'diagnostico_terminado',
    presupuesto:           'presupuesto',
    aprobada:              'aprobada',
    rechazado:             'rechazado',
    esperando_repuestos:   'esperando_repuestos',
    reparacion:            'reparacion',
    trabajo_terminado:     'trabajo_terminado',
    lista:                 'lista',
    entregada:             'entregada',
    anulada:               'anulada'
};

// Transiciones por defecto (fallback si no cargó taller_ot_transiciones)
const OT_TRANSICIONES_DEFAULT = {
    recepcion:             ['diagnostico', 'presupuesto', 'reparacion', 'anulada'],
    diagnostico:           ['diagnostico_terminado', 'presupuesto', 'reparacion', 'anulada'],
    diagnostico_terminado: ['presupuesto', 'aprobada', 'reparacion', 'anulada'],
    presupuesto:           ['aprobada', 'rechazado', 'diagnostico', 'anulada'],
    aprobada:              ['esperando_repuestos', 'reparacion', 'presupuesto', 'anulada'],
    rechazado:             ['presupuesto', 'diagnostico', 'anulada'],
    esperando_repuestos:   ['reparacion', 'aprobada', 'anulada'],
    reparacion:            ['trabajo_terminado', 'esperando_repuestos', 'aprobada', 'anulada'],
    trabajo_terminado:     ['lista', 'reparacion', 'anulada'],
    lista:                 ['entregada', 'trabajo_terminado', 'reparacion', 'anulada'],
    entregada:             [],
    anulada:               []
};

function otEstadoLabel(codigo) {
    return OT_ESTADO_LABELS[codigo] || codigo || '—';
}

function otEstadoClase(codigo) {
    return OT_ESTADO_CLASE[codigo] || 'recepcion';
}

// ── Parámetros de negocio (por ahora fijos; luego por empresa) ────
const IVA_TASA = 0.19;

// ── Estado global de la app ───────────────────────────────────────
window.appData = {
    usuario:  null,   // objeto usuario logueado
    empresa:  null,   // objeto empresa (taller) del usuario
    modulos:  [],     // paneles disponibles para este usuario+empresa
    cargado:  false
};
