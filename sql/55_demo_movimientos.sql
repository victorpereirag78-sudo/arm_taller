-- ================================================================
-- sql/55_demo_movimientos.sql — SOLO "Taller Demo" (182f1cda-…)
-- Deja el demo listo para mostrar Control de movimientos, Resumen
-- semanal y Trabajos:
--   1. Enciende el módulo "movimientos" del taller.
--   2. Carga el catálogo de trabajos (los mismos sugeridos del módulo).
--   3. Define la comisión de cada técnico (40 / 40 / 30 % sobre neto).
--   4. Crea 8 semanas de movimientos (lun-sáb, 2 a 4 por día) pasando por
--      fn_registrar_movimiento_trabajo, o sea ventas de verdad: stock,
--      caja y kardex coherentes. Los repuestos solo se usan si no dejan
--      el producto bajo su stock mínimo.
--   5. Renumera las ventas del demo por fecha y rehace el kardex.
--
-- ⚠ REQUIERE sql/54. Tiene guard: no repite si ya hay movimientos.
-- ================================================================

do $$
declare
    eid    constant uuid := '182f1cda-ea50-41eb-a01e-df49b869ef92';
    tz     constant text := 'America/Santiago';
    v_hoy  date := (now() at time zone 'America/Santiago')::date;
    v_caja uuid;
    v_tec  uuid[];
    v_ntrab int;
    v_nveh  int;
    d      date;
    k      int;
    n      int;
    h      bigint;
    v_trab record;
    v_pat  text;
    v_medio text;
    v_prod text;
    v_cant numeric;
    v_precio numeric;
    v_ts   timestamptz;
    v_r    jsonb;
    v_stock numeric;
    v_min   numeric;
    v_cod   text;
    v_q     numeric;
    v_ok    int := 0;
    v_fallo int := 0;
    productos constant text[] := array['ACE-10W40:3', 'ACE-5W40:4', 'FIL-001:1', 'FIL-AIRE-01:1', 'AMP-H4:1', 'BUJ-4:1'];
begin
    if exists (select 1 from taller_movimientos_trabajo where empresa_id = eid) then
        raise notice 'sql/55: los movimientos del demo ya estaban cargados';
        return;
    end if;

    -- 1 · Módulo
    update empresas set modulos_activos = coalesce(modulos_activos, '{}'::jsonb) || '{"movimientos": true}'::jsonb
     where id = eid;

    -- 2 · Catálogo de trabajos (precio de mano de obra, con IVA)
    insert into taller_trabajos (empresa_id, nombre, categoria, precio)
    select eid, x.nombre, x.categoria, x.precio
      from (values
        ('Cambio de aceite y filtro', 'aceite', 15000),
        ('Cambio de filtro de aire', 'aceite', 6000),
        ('Cambio de filtro de polen', 'aceite', 6000),
        ('Cambio de filtro de combustible', 'aceite', 12000),
        ('Mantención 10.000 km', 'mantencion', 45000),
        ('Mantención 20.000 km', 'mantencion', 60000),
        ('Mantención 40.000 km', 'mantencion', 95000),
        ('Revisión pre-viaje', 'mantencion', 20000),
        ('Cambio de refrigerante', 'mantencion', 25000),
        ('Cambio de pastillas delanteras', 'frenos', 25000),
        ('Cambio de pastillas traseras', 'frenos', 25000),
        ('Cambio de discos delanteros', 'frenos', 35000),
        ('Cambio de líquido de frenos', 'frenos', 20000),
        ('Cambio de zapatas traseras', 'frenos', 30000),
        ('Cambio de bujías', 'motor', 20000),
        ('Limpieza de inyectores', 'motor', 35000),
        ('Cambio de correa de accesorios', 'motor', 30000),
        ('Cambio de correa de distribución', 'motor', 120000),
        ('Cambio de bomba de agua', 'motor', 60000),
        ('Cambio de termostato', 'motor', 35000),
        ('Cambio de amortiguadores (par)', 'suspension', 50000),
        ('Cambio de terminales de dirección', 'suspension', 30000),
        ('Cambio de bieletas', 'suspension', 25000),
        ('Cambio de rótulas', 'suspension', 35000),
        ('Alineación', 'suspension', 18000),
        ('Balanceo (4 ruedas)', 'neumaticos', 12000),
        ('Cambio de neumático (por unidad)', 'neumaticos', 5000),
        ('Reparación de neumático', 'neumaticos', 6000),
        ('Cambio de batería', 'electrico', 10000),
        ('Revisión de alternador / partida', 'electrico', 25000),
        ('Cambio de ampolleta', 'electrico', 5000),
        ('Scanner / diagnóstico computarizado', 'diagnostico', 25000),
        ('Diagnóstico de ruidos y vibraciones', 'diagnostico', 20000)
      ) as x(nombre, categoria, precio)
    on conflict do nothing;

    -- 3 · Técnicos y comisión
    select array_agg(id order by case nombre when 'Diego Muñoz' then 1 when 'Patricio Vidal' then 2 else 3 end)
      into v_tec
      from taller_empleados
     where empresa_id = eid and activo and nombre in ('Diego Muñoz', 'Patricio Vidal', 'Marcelo Rojas');
    if coalesce(array_length(v_tec, 1), 0) < 3 then
        raise exception 'sql/55: faltan técnicos del demo (Diego Muñoz, Patricio Vidal, Marcelo Rojas)';
    end if;
    update taller_empleados set comision_mov_pct = 40 where id in (v_tec[1], v_tec[2]);
    update taller_empleados set comision_mov_pct = 30 where id = v_tec[3];

    select id into v_caja from taller_cajas where empresa_id = eid and estado = 'abierta'
     order by fecha_apertura desc limit 1;
    select count(*) into v_ntrab from taller_trabajos where empresa_id = eid and activo;
    select count(*) into v_nveh from taller_vehiculos where empresa_id = eid and activo and patente <> 'CYBX30';

    -- 4 · Movimientos: 8 semanas hacia atrás, lunes a sábado
    for d in select g::date from generate_series(v_hoy - 55, v_hoy, interval '1 day') g loop
        continue when extract(dow from d) = 0;                    -- domingo cerrado
        n := case when extract(dow from d) = 6 then 2 + abs(hashtext('n' || d::text)) % 2
                  else 2 + abs(hashtext('n' || d::text)) % 3 end;

        for k in 1..n loop
            h := abs(hashtext(d::text || '-' || k));
            -- hora de la jornada (09:00 a ~18:30), creciente con k
            v_ts := ((d + time '09:00') + make_interval(mins => ((k - 1) * (150 + (h % 40)) + (h % 25))::int))
                    at time zone tz;
            continue when v_ts > now() - interval '10 minutes';   -- nada en el futuro

            select * into v_trab from taller_trabajos
             where empresa_id = eid and activo
             order by id offset (abs(hashtext('w' || d::text || k)) % v_ntrab) limit 1;

            select patente into v_pat from taller_vehiculos
             where empresa_id = eid and activo and patente <> 'CYBX30'
             order by patente offset (abs(hashtext('p' || d::text || k)) % v_nveh) limit 1;
            if abs(hashtext('q' || d::text || k)) % 10 >= 7 then v_pat := null; end if;   -- 30% sin patente

            v_medio := case abs(hashtext('m' || d::text || k)) % 20
                         when 0 then 'credito' when 1 then 'credito'
                         when 2 then 'efectivo' when 3 then 'efectivo' when 4 then 'efectivo'
                         when 5 then 'efectivo' when 6 then 'efectivo' when 7 then 'efectivo'
                         when 8 then 'debito'   when 9 then 'debito'   when 10 then 'debito'
                         when 11 then 'debito'  when 12 then 'debito'  when 13 then 'debito'
                         else 'transferencia' end;

            -- precio del catálogo con un poco de variación (redondeado a $500)
            v_precio := round(v_trab.precio * (0.9 + (abs(hashtext('v' || d::text || k)) % 25) / 100.0) / 500) * 500;

            -- repuesto asociado: solo si queda sobre el stock mínimo
            v_prod := null; v_cant := 0;
            if abs(hashtext('r' || d::text || k)) % 100 <
               (case when v_trab.categoria in ('aceite', 'mantencion', 'motor') then 75 else 12 end) then
                v_cod := split_part(productos[1 + abs(hashtext('c' || d::text || k)) % array_length(productos, 1)], ':', 1);
                v_q   := split_part(productos[1 + abs(hashtext('c' || d::text || k)) % array_length(productos, 1)], ':', 2)::numeric;
                select stock, coalesce(stock_minimo, 0) into v_stock, v_min
                  from taller_repuestos where empresa_id = eid and codigo = v_cod;
                if found and v_stock - v_q >= v_min then
                    v_prod := v_cod; v_cant := v_q;
                end if;
            end if;

            v_r := fn_registrar_movimiento_trabajo(
                eid, v_tec[case abs(hashtext('t' || d::text || k)) % 10
                           when 0 then 1 when 1 then 1 when 2 then 1 when 3 then 1
                           when 4 then 2 when 5 then 2 when 6 then 2 when 7 then 2 else 3 end],
                d, v_trab.id, v_trab.nombre, v_precio, v_prod, v_cant, null, v_medio, v_pat,
                case when d = v_hoy then v_caja else null end, null, '18444555-6');

            if coalesce((v_r ->> 'ok')::boolean, false) then
                -- Llevar la venta, la caja y el kardex a la hora del trabajo
                update taller_ventas set created_at = v_ts where id = (v_r ->> 'venta_id')::uuid;
                update taller_movimientos_caja set created_at = v_ts where venta_id = (v_r ->> 'venta_id')::uuid;
                update taller_movimientos_stock set created_at = v_ts
                 where empresa_id = eid and referencia = 'Venta ' || (v_r ->> 'numero');
                update taller_movimientos_trabajo set created_at = v_ts where id = (v_r ->> 'id')::uuid;
                v_ok := v_ok + 1;
            else
                v_fallo := v_fallo + 1;
                raise notice 'sql/55: % #% falló: %', d, k, v_r ->> 'error';
            end if;
        end loop;
    end loop;

    raise notice 'sql/55: % movimientos creados (% con error)', v_ok, v_fallo;
end $$;

-- 5 · Ventas del demo renumeradas por fecha y kardex con saldos corridos
do $$
declare eid constant uuid := '182f1cda-ea50-41eb-a01e-df49b869ef92';
begin
    drop table if exists _mvta;
    create temp table _mvta as
      select id, numero as old, row_number() over (order by created_at, numero)::int as new
        from taller_ventas where empresa_id = eid;
    update taller_ventas set numero = numero + 1000000 where empresa_id = eid;
    update taller_ventas v set numero = m.new from _mvta m where v.id = m.id;
    update taller_movimientos_stock s set referencia = 'Venta ' || m.new
      from _mvta m where s.empresa_id = eid and s.referencia = 'Venta ' || m.old;
    update taller_movimientos_caja mc set referencia = 'Venta ' || v.numero,
                                          descripcion = case when mc.motivo = 'venta'
                                                             then 'Venta de mostrador N° ' || v.numero
                                                             else mc.descripcion end
      from taller_ventas v where mc.empresa_id = eid and mc.venta_id = v.id and mc.motivo = 'venta';
    update taller_correlativos set ultimo = (select max(numero) from taller_ventas where empresa_id = eid)
     where empresa_id = eid and tipo = 'venta';

    update taller_movimientos_stock s
       set stock_anterior = x.run - x.delta, stock_resultante = x.run
      from (select id,
                   case when tipo = 'entrada' then cantidad when tipo = 'salida' then -cantidad else 0 end as delta,
                   sum(case when tipo = 'entrada' then cantidad when tipo = 'salida' then -cantidad else 0 end)
                     over (partition by codigo order by created_at, id) as run
              from taller_movimientos_stock where empresa_id = eid) x
     where s.id = x.id;
end $$;

-- ── Verificación ────────────────────────────────────────────────
-- select fn_resumen_movimientos('182f1cda-ea50-41eb-a01e-df49b869ef92', current_date - 6, current_date);
