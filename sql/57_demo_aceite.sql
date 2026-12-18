-- ================================================================
-- sql/57_demo_aceite.sql — SOLO "Taller Demo" (182f1cda-…)
-- Deja el demo listo para mostrar Aceite express y Resumen de aceite:
--   1. Enciende el módulo "aceite" del taller.
--   2. Crea ~8 semanas de cambios de aceite (lun-sáb, 1 a 2 por día) pasando
--      por fn_registrar_aceite_express, o sea ventas de verdad: stock, caja,
--      kardex y recordatorios de Mantenciones coherentes.
--        · aceite mineral (10W40, 15W40) recomienda el próximo cambio a
--          5.000 km / 4 meses; sintético a 10.000 km / 6 meses;
--        · una misma patente no repite cambio antes de 45 días;
--        · camionetas y furgones recorren más km por día, así que algunos
--          recordatorios quedan por vencer o vencidos;
--        · si un producto queda bajo su stock mínimo, se repone ese día
--          (entrada de compra en el kardex).
--   3. Renumera las ventas del demo por fecha y rehace el kardex.
--
-- ⚠ REQUIERE sql/54, sql/55 y sql/56. Tiene guard: no repite si ya hay cambios.
-- ================================================================

do $$
declare
    eid    constant uuid := '182f1cda-ea50-41eb-a01e-df49b869ef92';
    tz     constant text := 'America/Santiago';
    v_hoy  date := (now() at time zone 'America/Santiago')::date;
    v_caja uuid;
    v_tec  uuid[];
    v_pats text[];
    v_kms  int[];
    v_mods text[];
    v_last date[];
    v_nveh int;
    v_mo_base numeric;
    d      date;
    k      int;
    n      int;
    h      bigint;
    i      int;
    j      int;
    v_idx  int;
    v_pat  text;
    v_km   int;
    v_kmdia int;
    v_medio text;
    v_ts   timestamptz;
    v_r    jsonb;
    v_ok   int := 0;
    v_fallo int := 0;
    -- producto
    v_ace  text; v_ace_cant numeric; v_litros numeric; v_visc text; v_mineral boolean;
    v_fil  text;
    v_otros jsonb;
    v_otro text;
    v_mo   numeric;
    v_asig uuid;
    v_aid  uuid;
    r      record;
    v_stock numeric; v_min numeric; v_costo numeric; v_repid uuid; v_rep numeric;
begin
    if exists (select 1 from taller_movimientos_aceite where empresa_id = eid) then
        raise notice 'sql/57: los cambios de aceite del demo ya estaban cargados';
        return;
    end if;
    if not exists (select 1 from taller_movimientos_trabajo where empresa_id = eid) then
        raise exception 'sql/57: falta ejecutar sql/55 (movimientos del demo)';
    end if;

    -- 1 · Módulo
    update empresas set modulos_activos = coalesce(modulos_activos, '{}'::jsonb) || '{"aceite": true}'::jsonb
     where id = eid;

    -- 2 · Datos de apoyo
    select array_agg(id order by case nombre when 'Diego Muñoz' then 1 when 'Patricio Vidal' then 2 else 3 end)
      into v_tec
      from taller_empleados
     where empresa_id = eid and activo and nombre in ('Diego Muñoz', 'Patricio Vidal', 'Marcelo Rojas');
    if coalesce(array_length(v_tec, 1), 0) < 3 then
        raise exception 'sql/57: faltan técnicos del demo (Diego Muñoz, Patricio Vidal, Marcelo Rojas)';
    end if;

    select array_agg(patente order by patente), array_agg(coalesce(kilometraje, 60000) order by patente),
           array_agg(modelo order by patente)
      into v_pats, v_kms, v_mods
      from taller_vehiculos where empresa_id = eid and activo and patente <> 'CYBX30';
    v_nveh := coalesce(array_length(v_pats, 1), 0);
    v_last := array_fill(null::date, array[greatest(v_nveh, 1)]);

    select id into v_caja from taller_cajas where empresa_id = eid and estado = 'abierta'
     order by fecha_apertura desc limit 1;
    select coalesce(precio, 15000) into v_mo_base from taller_trabajos
     where empresa_id = eid and lower(nombre) = 'cambio de aceite y filtro';
    v_mo_base := coalesce(v_mo_base, 15000);

    -- 3 · Cambios de aceite: 8 semanas hacia atrás, lunes a sábado
    for d in select g::date from generate_series(v_hoy - 55, v_hoy, interval '1 day') g loop
        continue when extract(dow from d) = 0;                    -- domingo cerrado
        n := 1 + (case when abs(hashtext('an' || d::text)) % 3 = 0 then 1 else 0 end);

        for k in 1..n loop
            h := abs(hashtext('a' || d::text || '-' || k));
            v_ts := ((d + time '09:30') + make_interval(mins => ((k - 1) * (170 + (h % 40)) + (h % 30))::int))
                    at time zone tz;
            continue when v_ts > now() - interval '10 minutes';   -- nada en el futuro

            -- Vehículo: 85% con patente, sin repetir antes de 45 días
            v_pat := null; v_km := null; v_idx := null;
            if v_nveh > 0 and abs(hashtext('ap' || d::text || k)) % 100 < 85 then
                for j in 0..v_nveh - 1 loop
                    i := 1 + (abs(hashtext('av' || d::text || k)) + j) % v_nveh;
                    if v_last[i] is null or d - v_last[i] >= 45 then v_idx := i; exit; end if;
                end loop;
                if v_idx is not null then
                    v_pat := v_pats[v_idx];
                    -- camionetas y furgones: más km por día
                    v_kmdia := case when v_mods[v_idx] in ('Ranger', 'Hilux', 'NP300', 'Porter') then 120 else 35 end;
                    v_km := greatest(round((v_kms[v_idx] - (v_hoy - d) * v_kmdia) / 100.0)::int * 100, 1000);
                    v_last[v_idx] := d;
                end if;
            end if;

            -- Aceite
            h := abs(hashtext('ao' || d::text || k)) % 100;
            v_ace := case when h < 30 then 'ACE-5W30' when h < 50 then 'ACE-5W40' when h < 75 then 'ACE-10W40'
                          when h < 85 then 'ACE-0W20' else 'ACE-15W40-4L' end;
            v_ace_cant := case when v_ace = 'ACE-15W40-4L' then 1 else 4 end;
            v_litros := 4;
            v_visc := substring((select nombre from taller_repuestos where empresa_id = eid and codigo = v_ace)
                                from '(\d{1,2}W\d{2})');
            v_mineral := v_ace in ('ACE-10W40', 'ACE-15W40-4L');

            -- Filtro de aceite (90%) y otros productos (20%)
            h := abs(hashtext('af' || d::text || k)) % 100;
            v_fil := case when h < 10 then null when h < 35 then 'FIL-ACE-TOY' when h < 60 then 'FIL-ACE-HYU'
                          when h < 75 then 'FIL-ACE-NIS' else 'FIL-001' end;
            v_otros := '[]'::jsonb;
            h := abs(hashtext('ax' || d::text || k)) % 100;
            if h < 20 then
                v_otro := case when h % 2 = 0 then 'FIL-AIRE-01' else 'FIL-POL' end;
                v_otros := jsonb_build_array(jsonb_build_object('codigo', v_otro, 'cantidad', 1));
            end if;

            -- Reponer lo que quedaría bajo el mínimo (compra de ese día)
            for r in
                select x.codigo, x.cant from (
                    select v_ace as codigo, v_ace_cant as cant
                    union all select v_fil, 1 where v_fil is not null
                    union all select e ->> 'codigo', 1 from jsonb_array_elements(v_otros) e
                ) x
            loop
                select id, stock, coalesce(stock_minimo, 0), coalesce(precio_costo, 0)
                  into v_repid, v_stock, v_min, v_costo
                  from taller_repuestos where empresa_id = eid and codigo = r.codigo;
                if v_stock - r.cant < v_min then
                    v_rep := case when r.codigo like 'ACE-%' and r.codigo <> 'ACE-15W40-4L' then 40
                                  when r.codigo = 'ACE-15W40-4L' then 10 else 12 end;
                    insert into taller_movimientos_stock (empresa_id, repuesto_id, codigo, tipo, motivo, cantidad,
                           stock_anterior, stock_resultante, costo_unitario, referencia, created_at)
                    values (eid, v_repid, r.codigo, 'entrada', 'compra', v_rep,
                            v_stock, v_stock + v_rep, v_costo, 'Reposición demo aceite',
                            ((d + time '08:00') at time zone tz));
                    update taller_repuestos set stock = stock + v_rep where id = v_repid;
                end if;
            end loop;

            -- Mano de obra del catálogo con un poco de variación (redondeada a $500)
            v_mo := round(v_mo_base * (0.9 + (abs(hashtext('av' || d::text || k)) % 25) / 100.0) / 500) * 500;

            v_medio := case abs(hashtext('am' || d::text || k)) % 20
                         when 0 then 'credito' when 1 then 'credito'
                         when 2 then 'efectivo' when 3 then 'efectivo' when 4 then 'efectivo'
                         when 5 then 'efectivo' when 6 then 'efectivo' when 7 then 'efectivo'
                         when 8 then 'debito'   when 9 then 'debito'   when 10 then 'debito'
                         when 11 then 'debito'  when 12 then 'debito'  when 13 then 'debito'
                         else 'transferencia' end;

            v_asig := v_tec[case abs(hashtext('at' || d::text || k)) % 10
                            when 0 then 1 when 1 then 1 when 2 then 1 when 3 then 1
                            when 4 then 2 when 5 then 2 when 6 then 2 when 7 then 2 else 3 end];

            v_r := fn_registrar_aceite_express(
                eid, v_asig, d, v_pat, v_km, v_ace, v_ace_cant, null, v_litros, v_visc,
                v_fil, null, v_otros, v_mo,
                case when v_km is null then null when v_mineral then v_km + 5000 else v_km + 10000 end,
                (d + (case when v_mineral then 4 else 6 end || ' months')::interval)::date,
                true, v_medio, case when d = v_hoy then v_caja else null end, null, '18444555-6');

            if coalesce((v_r ->> 'ok')::boolean, false) then
                -- Llevar la venta, la caja, el kardex y el recordatorio a la hora del trabajo
                update taller_ventas set created_at = v_ts where id = (v_r ->> 'venta_id')::uuid;
                update taller_movimientos_caja set created_at = v_ts where venta_id = (v_r ->> 'venta_id')::uuid;
                update taller_movimientos_stock set created_at = v_ts
                 where empresa_id = eid and referencia = 'Venta ' || (v_r ->> 'numero');
                update taller_movimientos_trabajo set created_at = v_ts where id = (v_r ->> 'id')::uuid;
                update taller_movimientos_aceite set created_at = v_ts where movimiento_id = (v_r ->> 'id')::uuid
                returning mantencion_id into v_aid;
                if v_aid is not null then
                    update taller_mantenciones set created_at = v_ts where id = v_aid;
                end if;
                v_ok := v_ok + 1;
            else
                v_fallo := v_fallo + 1;
                raise notice 'sql/57: % #% falló: %', d, k, v_r ->> 'error';
            end if;
        end loop;
    end loop;

    raise notice 'sql/57: % cambios de aceite creados (% con error)', v_ok, v_fallo;
end $$;

-- 4 · Ventas del demo renumeradas por fecha y kardex con saldos corridos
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
-- select fn_resumen_aceite('182f1cda-ea50-41eb-a01e-df49b869ef92', current_date - 6, current_date);
