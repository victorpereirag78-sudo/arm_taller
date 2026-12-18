-- ================================================================
-- sql/56_aceite_express.sql — ARM TALLER
-- Aceite express: cambio de aceite y filtros en un solo registro, y su
-- resumen semanal por técnico (fase 2 del Control de movimientos).
--
-- Idea: un cambio de aceite es un MOVIMIENTO de verdad (sql/54): una venta
-- con mano de obra + aceite + filtro (+ otros productos) que descuenta
-- stock, entra a Caja y suma en el Resumen semanal y en la comisión del
-- técnico. Esta migración solo agrega lo propio del aceite, en una tabla
-- hija: litros, viscosidad, kilometraje, próximo cambio, y el
-- recordatorio que queda programado en Mantenciones.
--
-- Qué hace:
--   1. taller_config_movimientos: cada cuántos km / meses se recomienda
--      el siguiente cambio (10.000 km / 6 meses por defecto).
--   2. taller_movimientos_aceite  detalle del cambio (1 a 1 con el movimiento).
--   3. fn_registrar_aceite_express  arma los ítems, llama a fn_registrar_venta
--      y deja programado el próximo cambio en Mantenciones.
--   4. fn_anular_movimiento_trabajo  ahora también cancela ese recordatorio
--      (y reabre el anterior si quedó cumplido por este cambio).
--   5. fn_resumen_aceite  resumen por técnico: cambios, litros, productos,
--      mano de obra por medio de pago, comisión y viscosidades más usadas.
--   6. fn_ultimo_aceite  último cambio de una patente (para avisar en el form).
--
-- ⚠ REQUIERE sql/54. El recordatorio usa sql/07 (Mantenciones) si existe.
-- Idempotente. Ejecutar en: Supabase → SQL Editor
-- ================================================================


-- ════════════════════════════════════════════════════════════════
-- PASO 1 — Intervalo del próximo cambio
-- ════════════════════════════════════════════════════════════════

alter table taller_config_movimientos
    add column if not exists aceite_cada_km    integer not null default 10000
        check (aceite_cada_km between 1000 and 100000),
    add column if not exists aceite_cada_meses integer not null default 6
        check (aceite_cada_meses between 1 and 36);


-- ════════════════════════════════════════════════════════════════
-- PASO 2 — Detalle del cambio de aceite
-- ════════════════════════════════════════════════════════════════

create table if not exists taller_movimientos_aceite (
    movimiento_id         uuid primary key references taller_movimientos_trabajo(id) on delete cascade,
    empresa_id            uuid not null,
    km_actual             integer check (km_actual is null or km_actual >= 0),
    km_proximo            integer,
    fecha_proxima         date,
    litros                numeric(8,2) not null default 0 check (litros >= 0),
    viscosidad            text,
    aceite_codigo         text,
    aceite_desc           text,
    aceite_monto          numeric(12,2) not null default 0,       -- con IVA
    filtro_codigo         text,
    filtro_desc           text,
    filtro_monto          numeric(12,2) not null default 0,
    otros                 jsonb not null default '[]'::jsonb,     -- [{codigo, desc, cantidad, monto}]
    otros_monto           numeric(12,2) not null default 0,
    mantencion_id         uuid,     -- recordatorio que dejó programado
    mantencion_previa_id  uuid,     -- el recordatorio anterior que este cambio dio por cumplido
    created_at            timestamptz not null default now()
);

create index if not exists idx_mov_aceite_empresa on taller_movimientos_aceite (empresa_id);

grant select, insert, update, delete on public.taller_movimientos_aceite to anon, authenticated;

do $$
begin
    if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                where n.nspname = 'public' and p.proname = 'taller_empresa_actual') then
        alter table public.taller_movimientos_aceite enable row level security;
        drop policy if exists taller_propio on public.taller_movimientos_aceite;
        create policy taller_propio on public.taller_movimientos_aceite
            for all to anon, authenticated
            using (empresa_id = taller_empresa_actual())
            with check (empresa_id = taller_empresa_actual());
    else
        alter table public.taller_movimientos_aceite disable row level security;
    end if;
end $$;


-- ════════════════════════════════════════════════════════════════
-- PASO 3 — Registrar un cambio de aceite
-- ════════════════════════════════════════════════════════════════
-- Precios CON IVA incluido, como en Ventas. Aceite obligatorio; filtro y
-- "otros" (filtro de aire, de polen, aditivo…) opcionales.
--   p_aceite_cantidad  unidades del producto (litros si se vende por litro;
--                      1 si es un bidón)
--   p_litros           litros reales cambiados, para las estadísticas
--                      (si viene nulo se asume la cantidad cuando es por litro)
--   p_otros            [{"codigo": "...", "cantidad": 1, "precio": 9990}]
-- Si la patente está registrada y p_programar es true, completa el
-- recordatorio de aceite vigente en Mantenciones y agenda el siguiente.
-- Si eso falla, la venta igual queda hecha (el aviso lo informa).

create or replace function fn_registrar_aceite_express(
    p_empresa_id       uuid,
    p_tecnico_id       uuid,
    p_fecha            date,
    p_patente          text,
    p_km               integer,
    p_aceite_codigo    text,
    p_aceite_cantidad  numeric,
    p_aceite_precio    numeric,
    p_litros           numeric,
    p_viscosidad       text,
    p_filtro_codigo    text,
    p_filtro_precio    numeric,
    p_otros            jsonb,
    p_monto_mano_obra  numeric,
    p_km_proximo       integer,
    p_fecha_proxima    date,
    p_programar        boolean,
    p_medio_pago       text,
    p_caja_id          uuid default null,
    p_observacion      text default null,
    p_usuario          text default null
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_mo          numeric(12,2) := coalesce(p_monto_mano_obra, 0);
    v_ace         taller_repuestos%rowtype;
    v_fil         taller_repuestos%rowtype;
    v_rep         taller_repuestos%rowtype;
    v_cant        numeric(12,2) := coalesce(p_aceite_cantidad, 0);
    v_prec        numeric(12,2);
    v_ace_monto   numeric(12,2);
    v_fil_monto   numeric(12,2) := 0;
    v_otros_monto numeric(12,2) := 0;
    v_otros       jsonb := '[]'::jsonb;
    v_o           jsonb;
    v_oc          numeric(12,2);
    v_op          numeric(12,2);
    v_om          numeric(12,2);
    v_items       jsonb := '[]'::jsonb;
    v_litros      numeric(8,2);
    v_visc        text := nullif(upper(btrim(coalesce(p_viscosidad, ''))), '');
    v_pat         text := nullif(upper(regexp_replace(coalesce(p_patente, ''), '[^a-zA-Z0-9]', '', 'g')), '');
    v_veh_id      uuid;
    v_cli_id      uuid;
    v_fecha       date := coalesce(p_fecha, (now() at time zone 'America/Santiago')::date);
    v_km          integer := p_km;
    v_cfg_km      integer;
    v_cfg_meses   integer;
    v_km_prox     integer;
    v_fecha_prox  date;
    v_desc        text;
    v_prod_desc   text;
    v_trab        uuid;
    v_r           jsonb;
    v_venta       uuid;
    v_id          uuid;
    v_total_prod  numeric(12,2);
    -- recordatorio
    v_recordatorio boolean := false;
    v_prev         uuid;
    v_nueva        uuid;
    v_plan         uuid;
    v_c            jsonb;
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
    if v_km is not null and v_km < 0 then
        return jsonb_build_object('ok', false, 'error', 'El kilometraje no puede ser negativo.');
    end if;

    -- Aceite (obligatorio)
    if nullif(btrim(coalesce(p_aceite_codigo, '')), '') is null then
        return jsonb_build_object('ok', false, 'error', 'Elige el aceite.');
    end if;
    select * into v_ace from taller_repuestos
     where empresa_id = p_empresa_id and codigo = p_aceite_codigo;
    if not found then
        return jsonb_build_object('ok', false, 'error', 'El aceite ' || p_aceite_codigo || ' no existe.');
    end if;
    if v_cant <= 0 then
        return jsonb_build_object('ok', false, 'error', 'Indica cuántos litros de aceite.');
    end if;
    v_prec := coalesce(p_aceite_precio, v_ace.precio_venta, 0);
    if v_prec < 0 then
        return jsonb_build_object('ok', false, 'error', 'El precio del aceite no puede ser negativo.');
    end if;
    v_ace_monto := round(v_cant * v_prec);
    v_items := jsonb_build_array(jsonb_build_object(
        'tipo', 'repuesto', 'codigo', v_ace.codigo, 'descripcion', v_ace.nombre,
        'cantidad', v_cant, 'precio_unitario', v_prec));
    v_litros := greatest(coalesce(p_litros,
                    case when coalesce(v_ace.unidad, '') ilike 'lit%' then v_cant else 0 end), 0);

    -- Filtro de aceite (opcional, una unidad)
    if nullif(btrim(coalesce(p_filtro_codigo, '')), '') is not null then
        select * into v_fil from taller_repuestos
         where empresa_id = p_empresa_id and codigo = p_filtro_codigo;
        if not found then
            return jsonb_build_object('ok', false, 'error', 'El filtro ' || p_filtro_codigo || ' no existe.');
        end if;
        v_prec := coalesce(p_filtro_precio, v_fil.precio_venta, 0);
        if v_prec < 0 then
            return jsonb_build_object('ok', false, 'error', 'El precio del filtro no puede ser negativo.');
        end if;
        v_fil_monto := round(v_prec);
        v_items := v_items || jsonb_build_array(jsonb_build_object(
            'tipo', 'repuesto', 'codigo', v_fil.codigo, 'descripcion', v_fil.nombre,
            'cantidad', 1, 'precio_unitario', v_prec));
    end if;

    -- Otros productos (filtro de aire, de polen, aditivos…)
    if p_otros is not null and jsonb_typeof(p_otros) = 'array' then
        if jsonb_array_length(p_otros) > 6 then
            return jsonb_build_object('ok', false, 'error', 'Máximo 6 productos adicionales.');
        end if;
        for v_o in select * from jsonb_array_elements(p_otros) loop
            continue when nullif(btrim(coalesce(v_o ->> 'codigo', '')), '') is null;
            select * into v_rep from taller_repuestos
             where empresa_id = p_empresa_id and codigo = v_o ->> 'codigo';
            if not found then
                return jsonb_build_object('ok', false, 'error', 'El producto ' || (v_o ->> 'codigo') || ' no existe.');
            end if;
            v_oc := coalesce(nullif(v_o ->> 'cantidad', '')::numeric, 1);
            v_op := coalesce(nullif(v_o ->> 'precio', '')::numeric, v_rep.precio_venta, 0);
            if v_oc <= 0 or v_op < 0 then
                return jsonb_build_object('ok', false, 'error', 'Revisa cantidad y precio de ' || v_rep.codigo || '.');
            end if;
            v_om := round(v_oc * v_op);
            v_otros_monto := v_otros_monto + v_om;
            v_otros := v_otros || jsonb_build_array(jsonb_build_object(
                'codigo', v_rep.codigo, 'desc', v_rep.nombre, 'cantidad', v_oc, 'monto', v_om));
            v_items := v_items || jsonb_build_array(jsonb_build_object(
                'tipo', 'repuesto', 'codigo', v_rep.codigo, 'descripcion', v_rep.nombre,
                'cantidad', v_oc, 'precio_unitario', v_op));
        end loop;
    end if;

    v_total_prod := v_ace_monto + v_fil_monto + v_otros_monto;
    if v_mo + v_total_prod <= 0 then
        return jsonb_build_object('ok', false, 'error', 'Ingresa el precio del aceite o la mano de obra.');
    end if;

    v_desc := 'Cambio de aceite' || case when v_fil.codigo is not null then ' y filtro' else '' end;
    if v_mo > 0 then
        v_items := jsonb_build_array(jsonb_build_object(
            'tipo', 'mano_obra', 'codigo', 'MO-TRABAJO', 'descripcion', v_desc,
            'cantidad', 1, 'precio_unitario', v_mo)) || v_items;
    end if;

    v_prod_desc := v_ace.nombre
        || case when v_fil.codigo is not null then ' + ' || v_fil.nombre else '' end
        || case when jsonb_array_length(v_otros) > 0
                then ' + ' || jsonb_array_length(v_otros) || ' más' else '' end;

    -- Vehículo y cliente, si la patente está registrada
    if v_pat is not null then
        select id, cliente_id into v_veh_id, v_cli_id from taller_vehiculos
         where empresa_id = p_empresa_id and patente_norm = v_pat limit 1;
    end if;

    -- Próximo cambio (si no viene, se calcula con el intervalo del taller)
    select aceite_cada_km, aceite_cada_meses into v_cfg_km, v_cfg_meses
      from taller_config_movimientos where empresa_id = p_empresa_id;
    v_cfg_km    := coalesce(v_cfg_km, 10000);
    v_cfg_meses := coalesce(v_cfg_meses, 6);
    v_km_prox    := coalesce(p_km_proximo, case when v_km is not null then v_km + v_cfg_km end);
    v_fecha_prox := coalesce(p_fecha_proxima, (v_fecha + (v_cfg_meses || ' months')::interval)::date);

    -- La venta (stock, caja e IVA salen de fn_registrar_venta)
    v_r := fn_registrar_venta(
        p_empresa_id, v_items, p_medio_pago, p_caja_id, v_cli_id, 0,
        'Aceite express' || coalesce(' · ' || nullif(btrim(p_observacion), ''), ''),
        p_usuario);
    if not coalesce((v_r ->> 'ok')::boolean, false) then
        return v_r;
    end if;
    v_venta := (v_r ->> 'venta_id')::uuid;

    update taller_ventas set vendedor_id = p_tecnico_id where id = v_venta;

    select id into v_trab from taller_trabajos
     where empresa_id = p_empresa_id and activo and lower(nombre) = lower(v_desc) limit 1;

    insert into taller_movimientos_trabajo (
        empresa_id, fecha, tecnico_id, trabajo_id, descripcion, monto_mano_obra,
        producto_codigo, producto_desc, cantidad, monto_producto, medio_pago,
        patente, vehiculo_id, cliente_id, venta_id, observacion, usuario_rut)
    values (
        p_empresa_id, v_fecha, p_tecnico_id, v_trab, v_desc, v_mo,
        v_ace.codigo, v_prod_desc, v_cant, v_total_prod, p_medio_pago,
        v_pat, v_veh_id, v_cli_id, v_venta, nullif(btrim(p_observacion), ''), p_usuario)
    returning id into v_id;

    -- Recordatorio en Mantenciones (no bloquea la venta si algo falla)
    if coalesce(p_programar, true) and v_veh_id is not null then
        begin
            if v_km is not null then
                update taller_vehiculos set kilometraje = v_km
                 where id = v_veh_id and coalesce(kilometraje, 0) < v_km;
            end if;

            select id into v_prev from taller_mantenciones
             where empresa_id = p_empresa_id and vehiculo_id = v_veh_id
               and estado = 'programada' and descripcion ilike '%aceite%'
             order by created_at desc limit 1;

            if v_prev is not null then
                v_c := fn_completar_mantencion(p_empresa_id, v_prev, v_km, v_fecha, null, 'Aceite express');
                if coalesce((v_c ->> 'ok')::boolean, false) then
                    v_nueva := nullif(v_c ->> 'siguiente_id', '')::uuid;
                else
                    v_prev := null;
                end if;
            end if;

            if v_nueva is not null then
                update taller_mantenciones
                   set proximo_km    = coalesce(v_km_prox, proximo_km),
                       proxima_fecha = coalesce(v_fecha_prox, proxima_fecha)
                 where id = v_nueva;
            else
                select id into v_plan from taller_planes_mantencion
                 where empresa_id = p_empresa_id and activo and nombre ilike '%aceite%'
                 order by created_at limit 1;
                insert into taller_mantenciones (
                    empresa_id, vehiculo_id, plan_id, tipo, descripcion,
                    cada_km, cada_meses, ultima_fecha, ultimo_km, proxima_fecha, proximo_km)
                values (
                    p_empresa_id, v_veh_id, v_plan, 'mantencion', 'Cambio de aceite y filtro',
                    v_cfg_km, v_cfg_meses, v_fecha, v_km, v_fecha_prox, v_km_prox)
                returning id into v_nueva;
            end if;
            v_recordatorio := true;
        exception when others then
            v_recordatorio := false;
            v_nueva := null;
            v_prev  := null;
        end;
    end if;

    insert into taller_movimientos_aceite (
        movimiento_id, empresa_id, km_actual, km_proximo, fecha_proxima, litros, viscosidad,
        aceite_codigo, aceite_desc, aceite_monto, filtro_codigo, filtro_desc, filtro_monto,
        otros, otros_monto, mantencion_id, mantencion_previa_id)
    values (
        v_id, p_empresa_id, v_km, v_km_prox, v_fecha_prox, v_litros, v_visc,
        v_ace.codigo, v_ace.nombre, v_ace_monto, v_fil.codigo, v_fil.nombre, v_fil_monto,
        v_otros, v_otros_monto, v_nueva, v_prev);

    return jsonb_build_object('ok', true, 'id', v_id, 'venta_id', v_venta,
        'numero', v_r -> 'numero', 'total', v_r -> 'total',
        'recordatorio', v_recordatorio, 'km_proximo', v_km_prox, 'fecha_proxima', v_fecha_prox);

exception when others then
    return jsonb_build_object('ok', false, 'error', sqlerrm);
end;
$$;


-- ════════════════════════════════════════════════════════════════
-- PASO 4 — Anular un movimiento (ahora también deshace el recordatorio)
-- ════════════════════════════════════════════════════════════════
-- Misma función de sql/54. Si el movimiento era un cambio de aceite, el
-- recordatorio que dejó programado se cancela; y si había dado por
-- cumplido uno anterior que sigue sin usarse, ese vuelve a quedar vigente.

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
declare
    v_m taller_movimientos_trabajo%rowtype;
    v_a taller_movimientos_aceite%rowtype;
    v_r jsonb;
begin
    perform public.taller_exigir_empresa(p_empresa_id);

    select * into v_m from taller_movimientos_trabajo
     where id = p_movimiento_id and empresa_id = p_empresa_id;
    if not found then
        return jsonb_build_object('ok', false, 'error', 'Movimiento no encontrado.');
    end if;

    v_r := fn_anular_venta(p_empresa_id, v_m.venta_id,
                           coalesce(nullif(btrim(p_motivo), ''), 'Anulación de movimiento'), p_usuario);

    if coalesce((v_r ->> 'ok')::boolean, false) then
        select * into v_a from taller_movimientos_aceite where movimiento_id = p_movimiento_id;
        if found and v_a.mantencion_id is not null then
            begin
                update taller_mantenciones set estado = 'cancelada'
                 where id = v_a.mantencion_id and empresa_id = p_empresa_id and estado = 'programada';
                if found and v_a.mantencion_previa_id is not null then
                    update taller_mantenciones set estado = 'programada'
                     where id = v_a.mantencion_previa_id and empresa_id = p_empresa_id and estado = 'completada';
                end if;
            exception when others then
                null;   -- el recordatorio es accesorio: la anulación ya quedó hecha
            end;
        end if;
    end if;

    return v_r;
exception when others then
    return jsonb_build_object('ok', false, 'error', sqlerrm);
end;
$$;


-- ════════════════════════════════════════════════════════════════
-- PASO 5 — Resumen de aceite por técnico en un rango de fechas
-- ════════════════════════════════════════════════════════════════
-- Solo cambios de aceite cuya venta no esté anulada. Mismas reglas que
-- fn_resumen_movimientos (mano de obra por medio de pago, neto/IVA y
-- comisión sobre neto o total), más litros y productos vendidos.
-- Estos montos YA están incluidos en el Resumen semanal general.

create or replace function fn_resumen_aceite(
    p_empresa_id uuid, p_desde date, p_hasta date
) returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
    v_base text;
    v_out  jsonb;
begin
    perform public.taller_exigir_empresa(p_empresa_id);

    select comision_base into v_base from taller_config_movimientos where empresa_id = p_empresa_id;
    v_base := coalesce(v_base, 'neto');

    with base as (
        select m.tecnico_id, m.monto_mano_obra as mo, m.monto_producto as pr, m.medio_pago,
               a.litros, a.viscosidad, a.aceite_monto, a.filtro_monto, a.otros_monto,
               (a.filtro_codigo is not null) as con_filtro
          from taller_movimientos_trabajo m
          join taller_movimientos_aceite a on a.movimiento_id = m.id
          join taller_ventas v on v.id = m.venta_id and v.estado <> 'anulada'
         where m.empresa_id = p_empresa_id and m.fecha between p_desde and p_hasta
    ),
    por_tec as (
        select tecnico_id,
               count(*)                          as n,
               sum(litros)                       as litros,
               sum(aceite_monto)                 as aceite,
               sum(filtro_monto)                 as filtro,
               sum(otros_monto)                  as otros,
               sum(mo)                           as mo,
               sum(round(mo / 1.19))             as mo_neto,
               sum(mo) filter (where medio_pago = 'efectivo')      as ef,
               sum(mo) filter (where medio_pago = 'debito')        as dbt,
               sum(mo) filter (where medio_pago = 'credito')       as cr,
               sum(mo) filter (where medio_pago = 'transferencia') as tr
          from base group by tecnico_id
    ),
    tec as (
        select e.id, e.nombre, e.cargo, e.comision_mov_pct as pct,
               coalesce(t.n, 0) as n, coalesce(t.litros, 0) as litros,
               coalesce(t.aceite, 0) as aceite, coalesce(t.filtro, 0) as filtro,
               coalesce(t.otros, 0) as otros, coalesce(t.mo, 0) as mo,
               coalesce(t.mo_neto, 0) as mo_neto,
               coalesce(t.ef, 0) as ef, coalesce(t.dbt, 0) as dbt,
               coalesce(t.cr, 0) as cr, coalesce(t.tr, 0) as tr,
               case when e.comision_mov_pct is null then null
                    else round((case when v_base = 'neto' then coalesce(t.mo_neto, 0)
                                     else coalesce(t.mo, 0) end) * e.comision_mov_pct / 100) end as comision
          from taller_empleados e
          left join por_tec t on t.tecnico_id = e.id
         where e.empresa_id = p_empresa_id
           and ((e.activo and e.cargo in ('mecanico', 'jefe_taller', 'ayudante')) or t.tecnico_id is not null)
    ),
    visc as (
        select coalesce(viscosidad, 'Sin dato') as nombre, count(*) as n, sum(litros) as litros
          from base group by 1
    )
    select jsonb_build_object(
        'ok', true, 'desde', p_desde, 'hasta', p_hasta, 'base', v_base,
        'tecnicos', coalesce((select jsonb_agg(jsonb_build_object(
                'id', id, 'nombre', nombre, 'cargo', cargo, 'pct', pct,
                'n', n, 'litros', litros, 'aceite', aceite, 'filtro', filtro, 'otros', otros,
                'mo', mo, 'mo_neto', mo_neto, 'mo_iva', mo - mo_neto,
                'ef', ef, 'db', dbt, 'cr', cr, 'tr', tr, 'comision', comision)
                order by mo + aceite + filtro + otros desc, nombre) from tec), '[]'::jsonb),
        'viscosidades', coalesce((select jsonb_agg(jsonb_build_object(
                'nombre', nombre, 'n', n, 'litros', litros) order by n desc, nombre) from visc), '[]'::jsonb),
        'total', (select jsonb_build_object(
                'n', count(*),
                'litros', coalesce(sum(litros), 0),
                'con_filtro', count(*) filter (where con_filtro),
                'aceite', coalesce(sum(aceite_monto), 0),
                'filtro', coalesce(sum(filtro_monto), 0),
                'otros', coalesce(sum(otros_monto), 0),
                'prod', coalesce(sum(pr), 0),
                'mo', coalesce(sum(mo), 0),
                'mo_neto', coalesce(sum(round(mo / 1.19)), 0),
                'mo_medio', jsonb_build_object(
                    'efectivo',      coalesce(sum(mo) filter (where medio_pago = 'efectivo'), 0),
                    'debito',        coalesce(sum(mo) filter (where medio_pago = 'debito'), 0),
                    'credito',       coalesce(sum(mo) filter (where medio_pago = 'credito'), 0),
                    'transferencia', coalesce(sum(mo) filter (where medio_pago = 'transferencia'), 0)),
                'prod_medio', jsonb_build_object(
                    'efectivo',      coalesce(sum(pr) filter (where medio_pago = 'efectivo'), 0),
                    'debito',        coalesce(sum(pr) filter (where medio_pago = 'debito'), 0),
                    'credito',       coalesce(sum(pr) filter (where medio_pago = 'credito'), 0),
                    'transferencia', coalesce(sum(pr) filter (where medio_pago = 'transferencia'), 0)))
            from base),
        'comisiones', coalesce((select sum(comision) from tec), 0))
      into v_out;

    return v_out;
exception when others then
    return jsonb_build_object('ok', false, 'error', sqlerrm);
end;
$$;


-- ════════════════════════════════════════════════════════════════
-- PASO 6 — Último cambio de una patente
-- ════════════════════════════════════════════════════════════════

create or replace function fn_ultimo_aceite(p_empresa_id uuid, p_patente text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
    v_pat text := nullif(upper(regexp_replace(coalesce(p_patente, ''), '[^a-zA-Z0-9]', '', 'g')), '');
    v_u   jsonb;
begin
    perform public.taller_exigir_empresa(p_empresa_id);
    if v_pat is null then
        return jsonb_build_object('ok', true, 'ultimo', null);
    end if;

    select jsonb_build_object(
               'fecha', m.fecha, 'km', a.km_actual, 'viscosidad', a.viscosidad,
               'aceite', a.aceite_desc, 'litros', a.litros,
               'km_proximo', a.km_proximo, 'fecha_proxima', a.fecha_proxima,
               'tecnico', e.nombre)
      into v_u
      from taller_movimientos_trabajo m
      join taller_movimientos_aceite a on a.movimiento_id = m.id
      join taller_ventas v on v.id = m.venta_id and v.estado <> 'anulada'
      left join taller_empleados e on e.id = m.tecnico_id
     where m.empresa_id = p_empresa_id and m.patente = v_pat
     order by m.fecha desc, m.created_at desc
     limit 1;

    return jsonb_build_object('ok', true, 'ultimo', v_u);
exception when others then
    return jsonb_build_object('ok', false, 'error', sqlerrm);
end;
$$;


do $$
declare f text;
begin
    foreach f in array array[
        'fn_registrar_aceite_express(uuid, uuid, date, text, integer, text, numeric, numeric, numeric, text, text, numeric, jsonb, numeric, integer, date, boolean, text, uuid, text, text)',
        'fn_anular_movimiento_trabajo(uuid, uuid, text, text)',
        'fn_resumen_aceite(uuid, date, date)',
        'fn_ultimo_aceite(uuid, text)'
    ] loop
        execute format('revoke all on function %s from public', f);
        execute format('grant execute on function %s to anon, authenticated', f);
    end loop;
end $$;

notify pgrst, 'reload schema';

-- ── Verificación ────────────────────────────────────────────────
-- select fn_resumen_aceite('<empresa_id>', date '2026-12-12', date '2026-12-18');
-- select * from taller_movimientos_aceite where empresa_id = '<empresa_id>' order by created_at desc limit 20;
