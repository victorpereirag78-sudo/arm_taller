-- ================================================================
-- sql/59_demo_cierres.sql — SOLO "Taller Demo" (para mostrar el cierre semanal)
--
-- Cierra y paga las últimas 5 semanas completas (sábado→viernes) con las
-- ventas que dejó sql/55 y sql/57, para que la sección "Cierres y pagos" no
-- aparezca vacía en una demostración:
--   · casi todo pagado, mitad en transferencia y mitad en efectivo
--   · una semana con un anticipo descontado y otra con un bono
--   · la semana más reciente deja a un técnico pendiente de pago
-- La semana en curso queda abierta.
--
-- Pasa por fn_cerrar_semana (mismas reglas que la app), no escribe a mano.
-- No deja egresos en Caja: son semanas pasadas, sin turno de caja.
-- ⚠ Con un periodo cerrado ya no se pueden registrar trabajos en esas
--   fechas: no vuelvas a correr sql/55 ni sql/57 sin reabrir los cierres.
-- Requiere sql/54, 55, 57 y 58. Idempotente (se salta los periodos cerrados).
-- ================================================================

do $$
declare
    v_emp   constant uuid := '182f1cda-ea50-41eb-a01e-df49b869ef92';
    tz      constant text := 'America/Santiago';
    v_hoy   date := (now() at time zone tz)::date;
    v_ini   date;                -- sábado de la semana en curso
    v_desde date;
    v_hasta date;
    v_sem   int;
    v_res   jsonb;
    v_pagos jsonb;
    v_r     jsonb;
    v_cierre uuid;
begin
    if not exists (select 1 from empresas where id = v_emp) then
        raise notice 'No existe Taller Demo: no se hace nada.';
        return;
    end if;

    v_ini := v_hoy - (((extract(dow from v_hoy)::int - 6) + 7) % 7);

    for v_sem in reverse 5..1 loop                       -- de la más antigua a la más reciente
        v_desde := v_ini - 7 * v_sem;
        v_hasta := v_desde + 6;

        continue when exists (select 1 from taller_cierres_semanales
                               where empresa_id = v_emp and estado = 'cerrado'
                                 and desde <= v_hasta and hasta >= v_desde);

        v_res := fn_resumen_movimientos(v_emp, v_desde, v_hasta);
        continue when coalesce((v_res -> 'total' ->> 'n')::int, 0) = 0;

        select coalesce(jsonb_agg(jsonb_build_object(
                   'tecnico_id', t ->> 'id',
                   'pagar', not (v_sem = 1 and t ->> 'nombre' = 'Patricio Vidal'),      -- la última semana, uno queda pendiente
                   'medio_pago', case when t ->> 'nombre' = 'Diego Muñoz' then 'efectivo' else 'transferencia' end,
                   'fecha_pago', v_hasta,
                   'registrar_caja', false,
                   'ajuste', case when v_sem = 3 and t ->> 'nombre' = 'Diego Muñoz'     then -20000
                                  when v_sem = 4 and t ->> 'nombre' = 'Marcelo Rojas'   then  15000
                                  else 0 end,
                   'ajuste_motivo', case when v_sem = 3 and t ->> 'nombre' = 'Diego Muñoz'   then 'Anticipo del jueves'
                                         when v_sem = 4 and t ->> 'nombre' = 'Marcelo Rojas' then 'Bono por meta de la semana'
                                         else null end)), '[]'::jsonb)
          into v_pagos
          from jsonb_array_elements(v_res -> 'tecnicos') t
         where coalesce((t ->> 'n')::int, 0) > 0;

        v_r := fn_cerrar_semana(v_emp, v_desde, v_hasta, v_pagos, null, 'demo');
        if not coalesce((v_r ->> 'ok')::boolean, false) then
            raise exception 'Semana % al %: %', v_desde, v_hasta, v_r ->> 'error';
        end if;
        v_cierre := (v_r ->> 'cierre_id')::uuid;

        -- Fechas reales: se cerró el viernes por la tarde, no hoy
        update taller_cierres_semanales
           set created_at = ((v_hasta + time '19:00') at time zone tz)
         where id = v_cierre;
        update taller_cierres_pagos
           set created_at = ((v_hasta + time '19:00') at time zone tz),
               pagado_at  = case when estado_pago = 'pagado'
                                 then ((v_hasta + time '19:05') at time zone tz) end
         where cierre_id = v_cierre;
    end loop;
end $$;

select c.desde, c.hasta, c.total_comisiones, c.total_ajustes, c.total_a_pagar,
       count(*) filter (where p.estado_pago = 'pagado')   as pagados,
       count(*) filter (where p.estado_pago = 'pendiente') as pendientes
  from taller_cierres_semanales c
  join taller_cierres_pagos p on p.cierre_id = c.id
 where c.empresa_id = '182f1cda-ea50-41eb-a01e-df49b869ef92' and c.estado = 'cerrado'
 group by c.id order by c.desde;
