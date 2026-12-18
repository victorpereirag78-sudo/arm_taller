-- ================================================================
-- sql/58_cierre_semanal.sql — ARM TALLER
-- Cierre y pago semanal a los técnicos (sigue a sql/54 y sql/56).
--
-- Hasta ahora el Resumen semanal CALCULA la comisión de cada técnico, pero
-- nada deja constancia de que se pagó. Este script agrega el cierre:
--
--   1. taller_cierres_semanales   un periodo cerrado (sáb→vie o rango libre)
--                                 con sus totales congelados.
--   2. taller_cierres_pagos       una fila por técnico: cifras congeladas,
--                                 ajuste (bono o descuento/anticipo), total a
--                                 pagar y si ya se pagó (medio, fecha, caja).
--   3. fn_cerrar_semana           congela las cifras de fn_resumen_movimientos
--                                 (el servidor las recalcula: el navegador solo
--                                 manda ajustes y qué pagar ahora).
--   4. fn_pagar_cierre_tecnico    marca pagado a un técnico y, si se pide,
--                                 deja el egreso en Caja (motivo 'comision',
--                                 el mismo que cuentan los Reportes).
--   5. fn_deshacer_pago_cierre    vuelve a pendiente y devuelve a Caja lo que
--                                 salió (ingreso con motivo 'anulacion').
--   6. fn_ajustar_pago_cierre     cambia el ajuste mientras no esté pagado.
--   7. fn_reabrir_cierre          anula el cierre (solo si no hay pagos).
--   8. Candado: con el periodo cerrado no se registran trabajos en esas
--      fechas ni se anulan ventas de movimientos cerrados. Hay que reabrir.
--
-- Los datos de un cierre se escriben SOLO por estas funciones: las tablas
-- quedan de solo lectura para el navegador.
--
-- ⚠ REQUIERE sql/54 (movimientos), sql/38 (taller_exigir_empresa) y
--   sql/03 (cajas). Idempotente. Ejecutar en: Supabase → SQL Editor
-- ================================================================


-- ════════════════════════════════════════════════════════════════
-- PASO 1 — Tablas
-- ════════════════════════════════════════════════════════════════

create table if not exists taller_cierres_semanales (
    id               uuid primary key default gen_random_uuid(),
    empresa_id       uuid not null,
    desde            date not null,
    hasta            date not null check (hasta >= desde),
    base             text not null default 'neto' check (base in ('neto', 'total')),   -- base de la comisión al cerrar
    estado           text not null default 'cerrado' check (estado in ('cerrado', 'anulado')),
    n_trabajos       integer       not null default 0,
    total_mo         numeric(12,2) not null default 0,    -- mano de obra con IVA
    total_mo_neto    numeric(12,2) not null default 0,
    total_prod       numeric(12,2) not null default 0,
    total_comisiones numeric(12,2) not null default 0,
    total_ajustes    numeric(12,2) not null default 0,
    total_a_pagar    numeric(12,2) not null default 0,
    observacion      text,
    cerrado_por      text,
    created_at       timestamptz not null default now(),
    anulado_at       timestamptz,
    anulado_por      text,
    anulado_motivo   text
);

create index if not exists idx_cierres_empresa on taller_cierres_semanales (empresa_id, desde desc);
create index if not exists idx_cierres_activos on taller_cierres_semanales (empresa_id, desde, hasta)
    where estado = 'cerrado';


create table if not exists taller_cierres_pagos (
    id             uuid primary key default gen_random_uuid(),
    cierre_id      uuid not null references taller_cierres_semanales(id) on delete cascade,
    empresa_id     uuid not null,
    tecnico_id     uuid not null references taller_empleados(id),
    tecnico_nombre text not null,                          -- como se llamaba al cerrar
    pct            numeric(6,3),                           -- % de comisión vigente al cerrar (nulo = sin definir)
    n              integer       not null default 0,
    mo             numeric(12,2) not null default 0,
    mo_neto        numeric(12,2) not null default 0,
    prod           numeric(12,2) not null default 0,
    mo_ef          numeric(12,2) not null default 0,       -- mano de obra según medio de pago del cliente
    mo_db          numeric(12,2) not null default 0,
    mo_cr          numeric(12,2) not null default 0,
    mo_tr          numeric(12,2) not null default 0,
    comision       numeric(12,2) not null default 0,
    ajuste         numeric(12,2) not null default 0,       -- + bono / − descuento o anticipo
    ajuste_motivo  text,
    total_pagar    numeric(12,2) not null check (total_pagar >= 0),
    estado_pago    text not null default 'pendiente' check (estado_pago in ('pendiente', 'pagado')),
    medio_pago     text check (medio_pago in ('efectivo', 'transferencia', 'cheque', 'otro')),
    fecha_pago     date,
    pagado_at      timestamptz,
    pagado_por     text,
    caja_mov_id    uuid,                                   -- egreso que dejó en Caja (si se registró)
    created_at     timestamptz not null default now(),
    unique (cierre_id, tecnico_id)
);

create index if not exists idx_cierres_pagos_cierre  on taller_cierres_pagos (cierre_id);
create index if not exists idx_cierres_pagos_tecnico on taller_cierres_pagos (empresa_id, tecnico_id);


-- ── Permisos: el navegador solo LEE; escribe únicamente vía funciones ──
grant select on public.taller_cierres_semanales, public.taller_cierres_pagos to anon, authenticated;
revoke insert, update, delete on public.taller_cierres_semanales, public.taller_cierres_pagos from anon, authenticated;

do $$
declare t text;
begin
    foreach t in array array['taller_cierres_semanales', 'taller_cierres_pagos'] loop
        if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                    where n.nspname = 'public' and p.proname = 'taller_empresa_actual') then
            execute format('alter table public.%I enable row level security', t);
            execute format('drop policy if exists taller_propio on public.%I', t);
            execute format('drop policy if exists taller_lectura on public.%I', t);
            execute format($p$create policy taller_lectura on public.%I
                for select to anon, authenticated
                using (empresa_id = taller_empresa_actual())$p$, t);
        else
            execute format('alter table public.%I disable row level security', t);
        end if;
    end loop;
end $$;


-- ════════════════════════════════════════════════════════════════
-- PASO 2 — Utilidad interna: recalcular los totales del cierre
-- ════════════════════════════════════════════════════════════════

create or replace function fn_cierre_recalcular(p_cierre_id uuid)
returns void
language sql
security definer
set search_path = public
as $$
    update taller_cierres_semanales c
       set total_comisiones = s.com, total_ajustes = s.aj, total_a_pagar = s.tot
      from (select coalesce(sum(comision), 0)    as com,
                   coalesce(sum(ajuste), 0)      as aj,
                   coalesce(sum(total_pagar), 0) as tot
              from taller_cierres_pagos where cierre_id = p_cierre_id) s
     where c.id = p_cierre_id;
$$;

revoke all on function fn_cierre_recalcular(uuid) from public;


-- ════════════════════════════════════════════════════════════════
-- PASO 3 — Pagar a un técnico (también lo usa fn_cerrar_semana)
-- ════════════════════════════════════════════════════════════════
-- p_registrar_caja = true deja un egreso en la caja abierta con motivo
-- 'comision' (así lo cuentan los Reportes). En efectivo exige caja abierta;
-- en transferencia se registra aunque no haya caja.

create or replace function fn_pagar_cierre_tecnico(
    p_empresa_id     uuid,
    p_pago_id        uuid,
    p_medio_pago     text    default 'efectivo',
    p_fecha_pago     date    default null,
    p_registrar_caja boolean default false,
    p_caja_id        uuid    default null,
    p_usuario        text    default null
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_p    taller_cierres_pagos%rowtype;
    v_c    taller_cierres_semanales%rowtype;
    v_caja uuid;
    v_mov  uuid;
    v_hoy  date := (now() at time zone 'America/Santiago')::date;
begin
    perform public.taller_exigir_empresa(p_empresa_id);

    select * into v_p from taller_cierres_pagos
     where id = p_pago_id and empresa_id = p_empresa_id for update;
    if not found then raise exception 'Pago no encontrado.'; end if;

    select * into v_c from taller_cierres_semanales where id = v_p.cierre_id;
    if v_c.estado <> 'cerrado' then raise exception 'Este cierre está anulado.'; end if;
    if v_p.estado_pago = 'pagado' then raise exception '% ya figura como pagado.', v_p.tecnico_nombre; end if;
    if p_medio_pago is null or p_medio_pago not in ('efectivo', 'transferencia', 'cheque', 'otro') then
        raise exception 'Medio de pago no válido.';
    end if;
    if p_fecha_pago is not null and p_fecha_pago > v_hoy then
        raise exception 'La fecha de pago no puede ser futura.';
    end if;

    if coalesce(p_registrar_caja, false) and v_p.total_pagar > 0 then
        v_caja := coalesce(p_caja_id, (select id from taller_cajas
                                        where empresa_id = p_empresa_id and estado = 'abierta'
                                        order by fecha_apertura desc limit 1));
        if v_caja is null and p_medio_pago = 'efectivo' then
            raise exception 'No hay una caja abierta para registrar la salida de efectivo. Abre la caja o desmarca esa opción.';
        end if;

        insert into taller_movimientos_caja (
            empresa_id, caja_id, tipo, motivo, medio_pago, monto, referencia, descripcion, usuario_rut)
        values (
            p_empresa_id, v_caja, 'egreso', 'comision', p_medio_pago, v_p.total_pagar,
            'Pago semanal ' || to_char(v_c.desde, 'DD-MM') || ' al ' || to_char(v_c.hasta, 'DD-MM'),
            'Pago semanal · ' || v_p.tecnico_nombre,
            p_usuario)
        returning id into v_mov;
    end if;

    update taller_cierres_pagos
       set estado_pago = 'pagado', medio_pago = p_medio_pago,
           fecha_pago = coalesce(p_fecha_pago, v_hoy),
           pagado_at = now(), pagado_por = p_usuario, caja_mov_id = v_mov
     where id = p_pago_id;

    return jsonb_build_object('ok', true, 'monto', v_p.total_pagar, 'caja', v_mov is not null);
exception when others then
    return jsonb_build_object('ok', false, 'error', sqlerrm);
end;
$$;


-- ════════════════════════════════════════════════════════════════
-- PASO 4 — Cerrar la semana
-- ════════════════════════════════════════════════════════════════
-- p_pagos: arreglo con un objeto por técnico (los que falten quedan sin
-- ajuste y pendientes):
--   { tecnico_id, ajuste, ajuste_motivo, pagar, medio_pago, fecha_pago, registrar_caja }
-- Las cifras (trabajos, mano de obra, comisión) NO vienen del navegador: se
-- recalculan acá con fn_resumen_movimientos. Todo o nada.

create or replace function fn_cerrar_semana(
    p_empresa_id  uuid,
    p_desde       date,
    p_hasta       date,
    p_pagos       jsonb default '[]'::jsonb,
    p_observacion text  default null,
    p_usuario     text  default null
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_hoy     date := (now() at time zone 'America/Santiago')::date;
    v_res     jsonb;
    v_t       jsonb;
    v_p       jsonb;
    v_r       jsonb;
    v_choque  taller_cierres_semanales%rowtype;
    v_cierre  uuid;
    v_pago    uuid;
    v_com     numeric(12,2);
    v_aj      numeric(12,2);
    v_tot     numeric(12,2);
    v_cuantos integer := 0;
    v_pagados integer := 0;
begin
    perform public.taller_exigir_empresa(p_empresa_id);

    if p_desde is null or p_hasta is null or p_hasta < p_desde then
        raise exception 'El rango de fechas no es válido.';
    end if;
    if p_hasta > v_hoy then
        raise exception 'No se puede cerrar un periodo que aún no termina: la fecha "hasta" no puede ser posterior a hoy.';
    end if;
    if p_hasta - p_desde > 92 then
        raise exception 'El periodo no puede superar los 92 días.';
    end if;

    -- Evita que dos cierres simultáneos se crucen
    perform pg_advisory_xact_lock(hashtext('cierre_semanal:' || p_empresa_id::text));

    select * into v_choque from taller_cierres_semanales
     where empresa_id = p_empresa_id and estado = 'cerrado'
       and desde <= p_hasta and hasta >= p_desde
     limit 1;
    if found then
        raise exception 'Ya existe un cierre del % al % que se cruza con este periodo.',
            to_char(v_choque.desde, 'DD-MM-YYYY'), to_char(v_choque.hasta, 'DD-MM-YYYY');
    end if;

    v_res := fn_resumen_movimientos(p_empresa_id, p_desde, p_hasta);
    if not coalesce((v_res ->> 'ok')::boolean, false) then
        raise exception '%', coalesce(v_res ->> 'error', 'No se pudo calcular el resumen.');
    end if;

    insert into taller_cierres_semanales (
        empresa_id, desde, hasta, base, n_trabajos, total_mo, total_mo_neto, total_prod,
        observacion, cerrado_por)
    values (
        p_empresa_id, p_desde, p_hasta, v_res ->> 'base',
        (v_res -> 'total' ->> 'n')::integer,
        (v_res -> 'total' ->> 'mo')::numeric,
        (v_res -> 'total' ->> 'mo_neto')::numeric,
        (v_res -> 'total' ->> 'prod')::numeric,
        nullif(btrim(p_observacion), ''), p_usuario)
    returning id into v_cierre;

    for v_t in select value from jsonb_array_elements(v_res -> 'tecnicos') loop
        continue when coalesce((v_t ->> 'n')::integer, 0) = 0;     -- sin trabajos en el periodo: no entra
        v_cuantos := v_cuantos + 1;

        v_p := null;
        select value into v_p from jsonb_array_elements(coalesce(p_pagos, '[]'::jsonb))
         where value ->> 'tecnico_id' = v_t ->> 'id' limit 1;

        v_com := coalesce((v_t ->> 'comision')::numeric, 0);
        v_aj  := coalesce(nullif(v_p ->> 'ajuste', '')::numeric, 0);
        v_tot := v_com + v_aj;
        if v_tot < 0 then
            raise exception 'El ajuste de % deja el total a pagar en negativo.', v_t ->> 'nombre';
        end if;

        insert into taller_cierres_pagos (
            cierre_id, empresa_id, tecnico_id, tecnico_nombre, pct, n, mo, mo_neto, prod,
            mo_ef, mo_db, mo_cr, mo_tr, comision, ajuste, ajuste_motivo, total_pagar)
        values (
            v_cierre, p_empresa_id, (v_t ->> 'id')::uuid, v_t ->> 'nombre',
            (v_t ->> 'pct')::numeric, (v_t ->> 'n')::integer,
            (v_t ->> 'mo')::numeric, (v_t ->> 'mo_neto')::numeric, (v_t ->> 'prod')::numeric,
            (v_t ->> 'ef')::numeric, (v_t ->> 'db')::numeric, (v_t ->> 'cr')::numeric, (v_t ->> 'tr')::numeric,
            v_com, v_aj, nullif(btrim(v_p ->> 'ajuste_motivo'), ''), v_tot)
        returning id into v_pago;

        if coalesce((v_p ->> 'pagar')::boolean, false) then
            v_r := fn_pagar_cierre_tecnico(
                p_empresa_id, v_pago,
                coalesce(nullif(v_p ->> 'medio_pago', ''), 'efectivo'),
                coalesce(nullif(v_p ->> 'fecha_pago', '')::date, v_hoy),
                coalesce((v_p ->> 'registrar_caja')::boolean, false),
                null, p_usuario);
            if not coalesce((v_r ->> 'ok')::boolean, false) then
                raise exception '%', coalesce(v_r ->> 'error', 'No se pudo registrar el pago.');
            end if;
            v_pagados := v_pagados + 1;
        end if;
    end loop;

    if v_cuantos = 0 then
        raise exception 'No hay trabajos registrados en este periodo: no hay nada que cerrar.';
    end if;

    perform fn_cierre_recalcular(v_cierre);

    return jsonb_build_object('ok', true, 'cierre_id', v_cierre,
                              'tecnicos', v_cuantos, 'pagados', v_pagados);
exception when others then
    return jsonb_build_object('ok', false, 'error', sqlerrm);
end;
$$;


-- ════════════════════════════════════════════════════════════════
-- PASO 5 — Deshacer un pago
-- ════════════════════════════════════════════════════════════════
-- Si el pago había dejado un egreso en Caja, se devuelve con un ingreso de
-- motivo 'anulacion' en la caja abierta de hoy (no se toca un turno ya cerrado).
-- Nota: los Reportes suman solo los egresos 'comision'; ese ingreso no los
-- descuenta. Es poco frecuente y queda a la vista en Caja.

create or replace function fn_deshacer_pago_cierre(
    p_empresa_id uuid,
    p_pago_id    uuid,
    p_usuario    text default null
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_p    taller_cierres_pagos%rowtype;
    v_c    taller_cierres_semanales%rowtype;
    v_m    taller_movimientos_caja%rowtype;
    v_caja uuid;
begin
    perform public.taller_exigir_empresa(p_empresa_id);

    select * into v_p from taller_cierres_pagos
     where id = p_pago_id and empresa_id = p_empresa_id for update;
    if not found then raise exception 'Pago no encontrado.'; end if;
    if v_p.estado_pago <> 'pagado' then raise exception 'Este pago no está marcado como pagado.'; end if;

    select * into v_c from taller_cierres_semanales where id = v_p.cierre_id;
    if v_c.estado <> 'cerrado' then raise exception 'Este cierre está anulado.'; end if;

    if v_p.caja_mov_id is not null then
        select * into v_m from taller_movimientos_caja where id = v_p.caja_mov_id;
        if found then
            v_caja := (select id from taller_cajas
                        where empresa_id = p_empresa_id and estado = 'abierta'
                        order by fecha_apertura desc limit 1);
            if v_caja is null and v_m.medio_pago = 'efectivo' then
                raise exception 'Abre la caja para devolver el efectivo antes de deshacer este pago.';
            end if;

            insert into taller_movimientos_caja (
                empresa_id, caja_id, tipo, motivo, medio_pago, monto, referencia, descripcion, usuario_rut)
            values (
                p_empresa_id, v_caja, 'ingreso', 'anulacion', v_m.medio_pago, v_m.monto,
                'Anulación ' || coalesce(v_m.referencia, 'pago semanal'),
                'Se deshizo el pago semanal de ' || v_p.tecnico_nombre,
                p_usuario);
        end if;
    end if;

    update taller_cierres_pagos
       set estado_pago = 'pendiente', medio_pago = null, fecha_pago = null,
           pagado_at = null, pagado_por = null, caja_mov_id = null
     where id = p_pago_id;

    return jsonb_build_object('ok', true);
exception when others then
    return jsonb_build_object('ok', false, 'error', sqlerrm);
end;
$$;


-- ════════════════════════════════════════════════════════════════
-- PASO 6 — Ajustar (bono, descuento o anticipo) mientras esté pendiente
-- ════════════════════════════════════════════════════════════════

create or replace function fn_ajustar_pago_cierre(
    p_empresa_id uuid,
    p_pago_id    uuid,
    p_ajuste     numeric,
    p_motivo     text default null
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_p taller_cierres_pagos%rowtype;
    v_c taller_cierres_semanales%rowtype;
    v_aj numeric(12,2) := coalesce(p_ajuste, 0);
begin
    perform public.taller_exigir_empresa(p_empresa_id);

    select * into v_p from taller_cierres_pagos
     where id = p_pago_id and empresa_id = p_empresa_id for update;
    if not found then raise exception 'Pago no encontrado.'; end if;
    if v_p.estado_pago = 'pagado' then
        raise exception 'Ya se pagó: deshaz el pago antes de cambiar el ajuste.';
    end if;

    select * into v_c from taller_cierres_semanales where id = v_p.cierre_id;
    if v_c.estado <> 'cerrado' then raise exception 'Este cierre está anulado.'; end if;

    if v_p.comision + v_aj < 0 then
        raise exception 'El ajuste deja el total a pagar en negativo.';
    end if;

    update taller_cierres_pagos
       set ajuste = v_aj, ajuste_motivo = nullif(btrim(p_motivo), ''), total_pagar = v_p.comision + v_aj
     where id = p_pago_id;

    perform fn_cierre_recalcular(v_p.cierre_id);
    return jsonb_build_object('ok', true, 'total_pagar', v_p.comision + v_aj);
exception when others then
    return jsonb_build_object('ok', false, 'error', sqlerrm);
end;
$$;


-- ════════════════════════════════════════════════════════════════
-- PASO 7 — Reabrir (anular el cierre)
-- ════════════════════════════════════════════════════════════════
-- El cierre queda en el historial como 'anulado' y el periodo vuelve a poder
-- editarse. Solo si no hay pagos registrados: primero se deshacen.

create or replace function fn_reabrir_cierre(
    p_empresa_id uuid,
    p_cierre_id  uuid,
    p_motivo     text default null,
    p_usuario    text default null
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare v_c taller_cierres_semanales%rowtype;
begin
    perform public.taller_exigir_empresa(p_empresa_id);

    select * into v_c from taller_cierres_semanales
     where id = p_cierre_id and empresa_id = p_empresa_id for update;
    if not found then raise exception 'Cierre no encontrado.'; end if;
    if v_c.estado <> 'cerrado' then raise exception 'Este cierre ya estaba anulado.'; end if;

    if exists (select 1 from taller_cierres_pagos where cierre_id = p_cierre_id and estado_pago = 'pagado') then
        raise exception 'Hay pagos registrados en este cierre. Deshazlos primero para poder reabrir la semana.';
    end if;

    update taller_cierres_semanales
       set estado = 'anulado', anulado_at = now(), anulado_por = p_usuario,
           anulado_motivo = coalesce(nullif(btrim(p_motivo), ''), 'Reapertura de la semana')
     where id = p_cierre_id;

    return jsonb_build_object('ok', true);
exception when others then
    return jsonb_build_object('ok', false, 'error', sqlerrm);
end;
$$;


do $$
declare f text;
begin
    foreach f in array array[
        'fn_cerrar_semana(uuid, date, date, jsonb, text, text)',
        'fn_pagar_cierre_tecnico(uuid, uuid, text, date, boolean, uuid, text)',
        'fn_deshacer_pago_cierre(uuid, uuid, text)',
        'fn_ajustar_pago_cierre(uuid, uuid, numeric, text)',
        'fn_reabrir_cierre(uuid, uuid, text, text)'
    ] loop
        execute format('revoke all on function %s from public', f);
        execute format('grant execute on function %s to anon, authenticated', f);
    end loop;
end $$;


-- ════════════════════════════════════════════════════════════════
-- PASO 8 — Candado del periodo cerrado
-- ════════════════════════════════════════════════════════════════
-- Un cierre fija las cifras; si después se agregara o anulara un trabajo de
-- esas fechas, lo pagado ya no cuadraría. Las dos funciones de movimientos
-- capturan el error y lo devuelven como {ok:false, error:...}, y todo lo que
-- hacían queda sin efecto.

create or replace function fn_trg_cierre_bloquea_movimiento()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare v_c taller_cierres_semanales%rowtype;
begin
    select * into v_c from taller_cierres_semanales
     where empresa_id = new.empresa_id and estado = 'cerrado'
       and new.fecha between desde and hasta
     limit 1;
    if found then
        raise exception 'La semana del % al % ya está cerrada. Reábrela en Resumen semanal para agregar trabajos en esas fechas.',
            to_char(v_c.desde, 'DD-MM-YYYY'), to_char(v_c.hasta, 'DD-MM-YYYY');
    end if;
    return new;
end;
$$;

drop trigger if exists trg_cierre_bloquea_movimiento on taller_movimientos_trabajo;
create trigger trg_cierre_bloquea_movimiento
    before insert on taller_movimientos_trabajo
    for each row execute function fn_trg_cierre_bloquea_movimiento();


create or replace function fn_trg_cierre_bloquea_anulacion()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare v_c taller_cierres_semanales%rowtype;
begin
    select c.* into v_c
      from taller_movimientos_trabajo m
      join taller_cierres_semanales c
        on c.empresa_id = m.empresa_id and c.estado = 'cerrado' and m.fecha between c.desde and c.hasta
     where m.venta_id = new.id
     limit 1;
    if found then
        raise exception 'Este trabajo pertenece a la semana cerrada del % al %. Reabre el cierre en Resumen semanal para anularlo.',
            to_char(v_c.desde, 'DD-MM-YYYY'), to_char(v_c.hasta, 'DD-MM-YYYY');
    end if;
    return new;
end;
$$;

drop trigger if exists trg_cierre_bloquea_anulacion on taller_ventas;
create trigger trg_cierre_bloquea_anulacion
    before update of estado on taller_ventas
    for each row
    when (new.estado = 'anulada' and old.estado is distinct from new.estado)
    execute function fn_trg_cierre_bloquea_anulacion();


notify pgrst, 'reload schema';
