-- ================================================================
-- sql/54_movimientos_trabajo.sql — ARM TALLER
-- Control de movimientos, catálogo de Trabajos y resumen semanal por técnico.
--
-- Idea: en muchos talleres de servicio rápido no se arma una OT por cada
-- trabajo. El técnico hace el trabajo, el cliente paga y se anota en una
-- planilla del día. Ese "movimiento" es una VENTA de verdad
-- (fn_registrar_venta): descuenta el repuesto, entra a Caja y cuenta en
-- Dashboard y Reportes. La tabla taller_movimientos_trabajo solo agrega lo
-- que la venta no sabe: qué técnico lo hizo, qué trabajo y la fecha del
-- trabajo.
--
-- Qué hace:
--   1. taller_trabajos            catálogo de servicios con precio sugerido.
--   2. taller_movimientos_trabajo un movimiento = una venta + su técnico.
--   3. taller_config_movimientos  día en que parte la semana (sábado por
--                                 defecto) y base de la comisión (neto/total).
--   4. taller_empleados.comision_mov_pct  % de comisión sobre la mano de obra.
--   5. fn_registrar_movimiento_trabajo / fn_anular_movimiento_trabajo /
--      fn_resumen_movimientos.
--   6. ARREGLA fn_anular_venta: leía v_it.tipo y taller_ventas_items no
--      tiene esa columna, así que fallaba con cualquier venta con ítems.
--   7. fn_dashboard_taller: el "más vendidos" ya no cuenta la mano de obra
--      como si fuera un repuesto.
--
-- ⚠ REQUIERE sql/04 (empleados), sql/35 (fn_registrar_venta), sql/38
--   (taller_exigir_empresa) y sql/52 (dashboard).
-- Idempotente. Ejecutar en: Supabase → SQL Editor
-- ================================================================


-- ════════════════════════════════════════════════════════════════
-- PASO 1 — Tablas
-- ════════════════════════════════════════════════════════════════

create table if not exists taller_trabajos (
    id          uuid primary key default gen_random_uuid(),
    empresa_id  uuid not null,
    nombre      text not null,
    categoria   text not null default 'otros',
    precio      numeric(12,2) not null default 0 check (precio >= 0),   -- con IVA incluido
    activo      boolean not null default true,
    created_at  timestamptz not null default now()
);

create unique index if not exists uq_trabajos_nombre
    on taller_trabajos (empresa_id, lower(nombre));
create index if not exists idx_trabajos_empresa
    on taller_trabajos (empresa_id, activo, categoria);


create table if not exists taller_movimientos_trabajo (
    id               uuid primary key default gen_random_uuid(),
    empresa_id       uuid not null,
    fecha            date not null default current_date,        -- día en que se hizo el trabajo
    tecnico_id       uuid not null references taller_empleados(id),
    trabajo_id       uuid references taller_trabajos(id) on delete set null,
    descripcion      text not null,
    monto_mano_obra  numeric(12,2) not null default 0 check (monto_mano_obra >= 0),   -- con IVA
    producto_codigo  text,
    producto_desc    text,
    cantidad         numeric(12,2) not null default 0,
    monto_producto   numeric(12,2) not null default 0 check (monto_producto >= 0),    -- con IVA
    medio_pago       text not null check (medio_pago in ('efectivo', 'debito', 'credito', 'transferencia')),
    patente          text,
    vehiculo_id      uuid references taller_vehiculos(id) on delete set null,
    cliente_id       uuid,
    venta_id         uuid not null references taller_ventas(id),
    observacion      text,
    usuario_rut      text,
    created_at       timestamptz not null default now(),
    check (monto_mano_obra + monto_producto > 0)
);

create unique index if not exists uq_mov_trabajo_venta on taller_movimientos_trabajo (venta_id);
create index if not exists idx_mov_trabajo_fecha   on taller_movimientos_trabajo (empresa_id, fecha desc);
create index if not exists idx_mov_trabajo_tecnico on taller_movimientos_trabajo (empresa_id, tecnico_id, fecha);
create index if not exists idx_mov_trabajo_patente on taller_movimientos_trabajo (empresa_id, patente) where patente is not null;


create table if not exists taller_config_movimientos (
    empresa_id     uuid primary key,
    semana_inicio  smallint not null default 6 check (semana_inicio between 0 and 6),  -- 0 dom … 6 sáb
    comision_base  text not null default 'neto' check (comision_base in ('neto', 'total')),
    updated_at     timestamptz not null default now()
);

alter table taller_empleados
    add column if not exists comision_mov_pct numeric(6,3)
    check (comision_mov_pct is null or (comision_mov_pct >= 0 and comision_mov_pct <= 100));

comment on column taller_empleados.comision_mov_pct is
    'Comisión semanal sobre la mano de obra de sus movimientos (Resumen semanal). Nulo = sin comisión definida.';


-- ── Permisos y aislamiento por sesión (igual que sql/30) ─────────
grant select, insert, update, delete
    on public.taller_trabajos, public.taller_movimientos_trabajo, public.taller_config_movimientos
    to anon, authenticated;

do $$
declare t text;
begin
    foreach t in array array['taller_trabajos', 'taller_movimientos_trabajo', 'taller_config_movimientos'] loop
        if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                    where n.nspname = 'public' and p.proname = 'taller_empresa_actual') then
            execute format('alter table public.%I enable row level security', t);
            execute format('drop policy if exists taller_propio on public.%I', t);
            execute format($p$create policy taller_propio on public.%I
                for all to anon, authenticated
                using (empresa_id = taller_empresa_actual())
                with check (empresa_id = taller_empresa_actual())$p$, t);
        else
            execute format('alter table public.%I disable row level security', t);
        end if;
    end loop;
end $$;


-- ════════════════════════════════════════════════════════════════
-- PASO 2 — Registrar un movimiento
-- ════════════════════════════════════════════════════════════════
-- Arma los ítems (mano de obra + repuesto opcional) y los pasa por
-- fn_registrar_venta: stock con bloqueo de fila, entrada en caja e IVA
-- salen del mismo lugar que una venta de mostrador. Si algo falla, no
-- queda nada a medias.
--
-- Los precios van CON IVA incluido, como en Ventas.
-- La mano de obra se guarda con el código 'MO-TRABAJO' porque
-- taller_ventas_items.articulo_codigo no admite nulos.

create or replace function fn_registrar_movimiento_trabajo(
    p_empresa_id      uuid,
    p_tecnico_id      uuid,
    p_fecha           date,
    p_trabajo_id      uuid,
    p_descripcion     text,
    p_monto_mano_obra numeric,
    p_producto_codigo text,
    p_cantidad        numeric,
    p_precio_producto numeric,
    p_medio_pago      text,
    p_patente         text    default null,
    p_caja_id         uuid    default null,
    p_observacion     text    default null,
    p_usuario         text    default null
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_mo         numeric(12,2) := coalesce(p_monto_mano_obra, 0);
    v_cant       numeric(12,2) := coalesce(p_cantidad, 0);
    v_prec       numeric(12,2);
    v_monto_prod numeric(12,2) := 0;
    v_items      jsonb := '[]'::jsonb;
    v_rep        taller_repuestos%rowtype;
    v_veh_id     uuid;
    v_cli_id     uuid;
    v_pat        text := nullif(upper(regexp_replace(coalesce(p_patente, ''), '[^a-zA-Z0-9]', '', 'g')), '');
    v_desc       text := nullif(btrim(coalesce(p_descripcion, '')), '');
    v_fecha      date := coalesce(p_fecha, (now() at time zone 'America/Santiago')::date);
    v_r          jsonb;
    v_venta      uuid;
    v_id         uuid;
begin
    perform public.taller_exigir_empresa(p_empresa_id);

    if p_medio_pago is null or p_medio_pago not in ('efectivo', 'debito', 'credito', 'transferencia') then
        return jsonb_build_object('ok', false, 'error', 'Elige el medio de pago.');
    end if;
    if not exists (select 1 from taller_empleados
                    where id = p_tecnico_id and empresa_id = p_empresa_id and activo) then
        return jsonb_build_object('ok', false, 'error', 'Elige un técnico activo.');
    end if;
    if v_mo < 0 then
        return jsonb_build_object('ok', false, 'error', 'La mano de obra no puede ser negativa.');
    end if;

    -- Repuesto opcional (el stock lo descuenta fn_registrar_venta)
    if nullif(btrim(coalesce(p_producto_codigo, '')), '') is not null then
        select * into v_rep from taller_repuestos
         where empresa_id = p_empresa_id and codigo = p_producto_codigo;
        if not found then
            return jsonb_build_object('ok', false, 'error', 'El producto ' || p_producto_codigo || ' no existe.');
        end if;
        if v_cant <= 0 then
            return jsonb_build_object('ok', false, 'error', 'Indica cuántas unidades del producto.');
        end if;
        v_prec := coalesce(p_precio_producto, v_rep.precio_venta, 0);
        if v_prec < 0 then
            return jsonb_build_object('ok', false, 'error', 'El precio del producto no puede ser negativo.');
        end if;
        v_monto_prod := round(v_cant * v_prec);
        v_items := v_items || jsonb_build_array(jsonb_build_object(
            'tipo', 'repuesto', 'codigo', v_rep.codigo, 'descripcion', v_rep.nombre,
            'cantidad', v_cant, 'precio_unitario', v_prec));
    else
        v_cant := 0;
    end if;

    if v_mo + v_monto_prod <= 0 then
        return jsonb_build_object('ok', false, 'error', 'Ingresa el monto del trabajo o del producto.');
    end if;
    if v_mo > 0 then
        if v_desc is null then
            return jsonb_build_object('ok', false, 'error', 'Describe el trabajo realizado.');
        end if;
        v_items := jsonb_build_array(jsonb_build_object(
            'tipo', 'mano_obra', 'codigo', 'MO-TRABAJO', 'descripcion', v_desc,
            'cantidad', 1, 'precio_unitario', v_mo)) || v_items;
    elsif v_desc is null then
        v_desc := 'Venta de ' || v_rep.nombre;
    end if;

    -- Vehículo y cliente, si la patente ya está registrada
    if v_pat is not null then
        select id, cliente_id into v_veh_id, v_cli_id from taller_vehiculos
         where empresa_id = p_empresa_id and patente_norm = v_pat limit 1;
    end if;

    v_r := fn_registrar_venta(
        p_empresa_id, v_items, p_medio_pago, p_caja_id, v_cli_id, 0,
        'Control de movimientos' || coalesce(' · ' || nullif(btrim(p_observacion), ''), ''),
        p_usuario);
    if not coalesce((v_r ->> 'ok')::boolean, false) then
        return v_r;
    end if;
    v_venta := (v_r ->> 'venta_id')::uuid;

    -- Quien hizo el trabajo figura como vendedor de la venta
    update taller_ventas set vendedor_id = p_tecnico_id where id = v_venta;

    insert into taller_movimientos_trabajo (
        empresa_id, fecha, tecnico_id, trabajo_id, descripcion, monto_mano_obra,
        producto_codigo, producto_desc, cantidad, monto_producto, medio_pago,
        patente, vehiculo_id, cliente_id, venta_id, observacion, usuario_rut)
    values (
        p_empresa_id, v_fecha, p_tecnico_id, p_trabajo_id, v_desc, v_mo,
        v_rep.codigo, v_rep.nombre, v_cant, v_monto_prod, p_medio_pago,
        v_pat, v_veh_id, v_cli_id, v_venta, nullif(btrim(p_observacion), ''), p_usuario)
    returning id into v_id;

    return jsonb_build_object('ok', true, 'id', v_id, 'venta_id', v_venta,
        'numero', v_r -> 'numero', 'total', v_r -> 'total');

exception when others then
    return jsonb_build_object('ok', false, 'error', sqlerrm);
end;
$$;


-- ════════════════════════════════════════════════════════════════
-- PASO 3 — Anular un movimiento
-- ════════════════════════════════════════════════════════════════
-- Anula la venta (devuelve el stock y deja el contraasiento en caja).
-- El movimiento queda para la historia, pero deja de sumar en los resúmenes.

create or replace function fn_anular_movimiento_trabajo(
    p_empresa_id    uuid,
    p_movimiento_id uuid,
    p_motivo        text default null,
    p_usuario       text default null
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare v_m taller_movimientos_trabajo%rowtype;
begin
    perform public.taller_exigir_empresa(p_empresa_id);

    select * into v_m from taller_movimientos_trabajo
     where id = p_movimiento_id and empresa_id = p_empresa_id;
    if not found then
        return jsonb_build_object('ok', false, 'error', 'Movimiento no encontrado.');
    end if;

    return fn_anular_venta(p_empresa_id, v_m.venta_id,
                           coalesce(nullif(btrim(p_motivo), ''), 'Anulación de movimiento'), p_usuario);
exception when others then
    return jsonb_build_object('ok', false, 'error', sqlerrm);
end;
$$;


-- ════════════════════════════════════════════════════════════════
-- PASO 4 — Resumen por técnico en un rango de fechas
-- ════════════════════════════════════════════════════════════════
-- Un rango cualquiera (el front propone sábado→viernes, pero se puede
-- cambiar). Solo cuenta movimientos cuya venta no esté anulada.
--   mo      mano de obra, con IVA        mo_neto / mo_iva   su desglose
--   prod    productos vendidos (con IVA)
--   ef/db/cr/tr  mano de obra según el medio de pago del cliente
--   comision     % del técnico × (mano de obra neta o total, según config)

create or replace function fn_resumen_movimientos(
    p_empresa_id uuid, p_desde date, p_hasta date
) returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
    v_base     text;
    v_tecnicos jsonb;
    v_total    jsonb;
    v_com      numeric(12,2);
begin
    perform public.taller_exigir_empresa(p_empresa_id);

    select comision_base into v_base from taller_config_movimientos where empresa_id = p_empresa_id;
    v_base := coalesce(v_base, 'neto');

    select coalesce(jsonb_agg(jsonb_build_object(
               'id', e.id, 'nombre', e.nombre, 'cargo', e.cargo, 'pct', e.comision_mov_pct,
               'n',       coalesce(t.n, 0),
               'mo',      coalesce(t.mo, 0),
               'mo_neto', coalesce(t.mo_neto, 0),
               'mo_iva',  coalesce(t.mo, 0) - coalesce(t.mo_neto, 0),
               'prod',    coalesce(t.pr, 0),
               'ef', coalesce(t.ef, 0), 'db', coalesce(t.dbt, 0),
               'cr', coalesce(t.cr, 0), 'tr', coalesce(t.tr, 0),
               'comision', case when e.comision_mov_pct is null then null
                                else round((case when v_base = 'neto' then coalesce(t.mo_neto, 0)
                                                 else coalesce(t.mo, 0) end) * e.comision_mov_pct / 100) end)
           order by coalesce(t.mo, 0) + coalesce(t.pr, 0) desc, e.nombre), '[]'::jsonb)
      into v_tecnicos
      from taller_empleados e
      left join (
            select m.tecnico_id,
                   count(*)                                                     as n,
                   sum(m.monto_mano_obra)                                       as mo,
                   sum(round(m.monto_mano_obra / 1.19))                         as mo_neto,
                   sum(m.monto_producto)                                        as pr,
                   sum(m.monto_mano_obra) filter (where m.medio_pago = 'efectivo')      as ef,
                   sum(m.monto_mano_obra) filter (where m.medio_pago = 'debito')        as dbt,
                   sum(m.monto_mano_obra) filter (where m.medio_pago = 'credito')       as cr,
                   sum(m.monto_mano_obra) filter (where m.medio_pago = 'transferencia') as tr
              from taller_movimientos_trabajo m
              join taller_ventas v on v.id = m.venta_id and v.estado <> 'anulada'
             where m.empresa_id = p_empresa_id and m.fecha between p_desde and p_hasta
             group by m.tecnico_id) t on t.tecnico_id = e.id
     where e.empresa_id = p_empresa_id
       and ((e.activo and e.cargo in ('mecanico', 'jefe_taller', 'ayudante')) or t.tecnico_id is not null);

    select jsonb_build_object(
               'n',       count(*),
               'mo',      coalesce(sum(m.monto_mano_obra), 0),
               'mo_neto', coalesce(sum(round(m.monto_mano_obra / 1.19)), 0),
               'prod',    coalesce(sum(m.monto_producto), 0),
               'mo_medio', jsonb_build_object(
                   'efectivo',      coalesce(sum(m.monto_mano_obra) filter (where m.medio_pago = 'efectivo'), 0),
                   'debito',        coalesce(sum(m.monto_mano_obra) filter (where m.medio_pago = 'debito'), 0),
                   'credito',       coalesce(sum(m.monto_mano_obra) filter (where m.medio_pago = 'credito'), 0),
                   'transferencia', coalesce(sum(m.monto_mano_obra) filter (where m.medio_pago = 'transferencia'), 0)),
               'prod_medio', jsonb_build_object(
                   'efectivo',      coalesce(sum(m.monto_producto) filter (where m.medio_pago = 'efectivo'), 0),
                   'debito',        coalesce(sum(m.monto_producto) filter (where m.medio_pago = 'debito'), 0),
                   'credito',       coalesce(sum(m.monto_producto) filter (where m.medio_pago = 'credito'), 0),
                   'transferencia', coalesce(sum(m.monto_producto) filter (where m.medio_pago = 'transferencia'), 0)))
      into v_total
      from taller_movimientos_trabajo m
      join taller_ventas v on v.id = m.venta_id and v.estado <> 'anulada'
     where m.empresa_id = p_empresa_id and m.fecha between p_desde and p_hasta;

    select coalesce(sum((x ->> 'comision')::numeric), 0) into v_com
      from jsonb_array_elements(v_tecnicos) x;

    return jsonb_build_object('ok', true, 'desde', p_desde, 'hasta', p_hasta, 'base', v_base,
                              'tecnicos', v_tecnicos, 'total', v_total, 'comisiones', v_com);
exception when others then
    return jsonb_build_object('ok', false, 'error', sqlerrm);
end;
$$;


do $$
declare f text;
begin
    foreach f in array array[
        'fn_registrar_movimiento_trabajo(uuid, uuid, date, uuid, text, numeric, text, numeric, numeric, text, text, uuid, text, text)',
        'fn_anular_movimiento_trabajo(uuid, uuid, text, text)',
        'fn_resumen_movimientos(uuid, date, date)'
    ] loop
        execute format('revoke all on function %s from public', f);
        execute format('grant execute on function %s to anon, authenticated', f);
    end loop;
end $$;


-- ════════════════════════════════════════════════════════════════
-- PASO 5 — Arreglo: fn_anular_venta
-- ════════════════════════════════════════════════════════════════
-- Preguntaba `v_it.tipo = 'repuesto'`, pero taller_ventas_items NO tiene
-- columna tipo (la quitó sql/35 al arreglar fn_registrar_venta). El error
-- "record has no field tipo" lo tragaba el EXCEPTION y devolvía ok:false:
-- ninguna venta con ítems se podía anular. Ahora basta con que el código
-- exista como repuesto; la mano de obra ('MO-TRABAJO') no lo es, así que
-- no devuelve stock.

do $$
declare
    v_oid oid;
    v_src text;
    v_old constant text := 'v_it.tipo = ''repuesto'' and v_it.articulo_codigo is not null';
    v_new constant text := 'v_it.articulo_codigo is not null';
begin
    select p.oid, p.prosrc into v_oid, v_src
      from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'fn_anular_venta';
    if v_oid is null then
        raise notice 'sql/54: fn_anular_venta no existe, se omite el arreglo';
    elsif position(v_old in v_src) = 0 then
        raise notice 'sql/54: fn_anular_venta ya estaba arreglada';
    else
        execute replace(pg_get_functiondef(v_oid), v_old, v_new);
        raise notice 'sql/54: fn_anular_venta arreglada';
    end if;
end $$;


-- ════════════════════════════════════════════════════════════════
-- PASO 6 — Dashboard: la mano de obra no es un repuesto
-- ════════════════════════════════════════════════════════════════
-- "Más vendidos" hacía LEFT JOIN a taller_repuestos; una línea de mano de
-- obra (código MO-TRABAJO) habría aparecido como un producto sin nombre.
-- Con JOIN solo cuentan líneas de repuestos reales.

do $$
declare
    v_oid oid;
    v_src text;
    v_old constant text := 'left join taller_repuestos p on p.empresa_id = p_empresa_id and p.codigo = l.codigo';
    v_new constant text := 'join taller_repuestos p on p.empresa_id = p_empresa_id and p.codigo = l.codigo';
begin
    select p.oid, p.prosrc into v_oid, v_src
      from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'fn_dashboard_taller';
    if v_oid is null then
        raise notice 'sql/54: fn_dashboard_taller no existe (¿falta sql/52?), se omite';
    elsif position(v_old in v_src) = 0 then
        raise notice 'sql/54: fn_dashboard_taller ya estaba ajustada';
    else
        execute replace(pg_get_functiondef(v_oid), v_old, v_new);
        raise notice 'sql/54: fn_dashboard_taller ajustada';
    end if;
end $$;


notify pgrst, 'reload schema';

-- ── Verificación ────────────────────────────────────────────────
-- select fn_resumen_movimientos('<empresa_id>', date '2026-12-12', date '2026-12-18');
-- select * from taller_movimientos_trabajo where empresa_id = '<empresa_id>' order by fecha desc limit 20;
