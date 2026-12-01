-- ================================================================
-- sql/52_dashboard_taller.sql
-- fn_dashboard_taller(empresa): todo lo que muestra el Dashboard en una
-- sola llamada. Ventanas en hora de Chile: "últimos 30 días" = hoy y los
-- 29 días anteriores; se compara contra los 30 días previos.
--
-- Productos vendidos = repuestos de ventas de mostrador (pagadas) +
-- repuestos cargados en OT (no anuladas ni rechazadas): ambos son
-- salidas reales de bodega.
-- ================================================================

create or replace function public.fn_dashboard_taller(p_empresa_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $$
declare
    tz      constant text := 'America/Santiago';
    v_hoy   date := (now() at time zone 'America/Santiago')::date;
    v_t0    timestamptz;   -- inicio de hoy
    v_t30   timestamptz;   -- inicio de la ventana de 30 días
    v_t60   timestamptz;   -- inicio de la ventana anterior
    v_res   jsonb;
begin
    perform public.taller_exigir_empresa(p_empresa_id);

    v_t0  := v_hoy::timestamp at time zone tz;
    v_t30 := (v_hoy - 29)::timestamp at time zone tz;
    v_t60 := (v_hoy - 59)::timestamp at time zone tz;

    with
    lin as (   -- salidas de repuestos por venta (mostrador + OT)
        select vi.articulo_codigo as codigo, vi.cantidad, vi.subtotal as monto,
               vi.cantidad * coalesce(vi.costo_unitario, 0) as costo, v.created_at as ts,
               'mostrador'::text as origen
          from taller_ventas_items vi
          join taller_ventas v on v.id = vi.venta_id
         where v.empresa_id = p_empresa_id and v.estado = 'pagada'
           and vi.articulo_codigo is not null
        union all
        select oi.articulo_codigo, oi.cantidad, oi.subtotal,
               oi.cantidad * coalesce(oi.costo_unitario, 0), oi.created_at, 'ot'
          from taller_ordenes_items oi
          join taller_ordenes o on o.id = oi.orden_id
         where oi.empresa_id = p_empresa_id and oi.tipo = 'repuesto'
           and oi.articulo_codigo is not null
           and o.estado not in ('anulada', 'rechazado')
    ),
    ult as (select codigo, max(ts) as ultima from lin group by codigo),
    ot_ent as (   -- OT entregadas en los últimos 60 días
        select o.id, o.total, o.total_mano_obra, o.mecanico_id, o.cliente_id, o.fecha_entrega,
               (select coalesce(sum(i.cantidad * coalesce(i.costo_unitario, 0)), 0)
                  from taller_ordenes_items i where i.orden_id = o.id and i.tipo = 'repuesto') as costo
          from taller_ordenes o
         where o.empresa_id = p_empresa_id and o.estado = 'entregada'
           and o.fecha_entrega >= v_t60
    ),
    vta as (      -- ventas de mostrador pagadas en los últimos 60 días
        select v.id, v.total, v.cliente_id, v.created_at,
               (select coalesce(sum(i.cantidad * coalesce(i.costo_unitario, 0)), 0)
                  from taller_ventas_items i where i.venta_id = v.id) as costo
          from taller_ventas v
         where v.empresa_id = p_empresa_id and v.estado = 'pagada' and v.created_at >= v_t60
    ),
    per as (
        select
          (select coalesce(sum(total), 0) from ot_ent where fecha_entrega >= v_t30)                          as ot_30,
          (select coalesce(sum(total), 0) from ot_ent where fecha_entrega <  v_t30)                          as ot_prev,
          (select count(*)               from ot_ent where fecha_entrega >= v_t30)                          as ot_n30,
          (select count(*)               from ot_ent where fecha_entrega <  v_t30)                          as ot_nprev,
          (select coalesce(sum(costo), 0) from ot_ent where fecha_entrega >= v_t30)                          as ot_c30,
          (select coalesce(sum(costo), 0) from ot_ent where fecha_entrega <  v_t30)                          as ot_cprev,
          (select coalesce(sum(total), 0) from vta where created_at >= v_t30)                                as vt_30,
          (select coalesce(sum(total), 0) from vta where created_at <  v_t30)                                as vt_prev,
          (select count(*)               from vta where created_at >= v_t30)                                as vt_n30,
          (select count(*)               from vta where created_at <  v_t30)                                as vt_nprev,
          (select coalesce(sum(costo), 0) from vta where created_at >= v_t30)                                as vt_c30,
          (select coalesce(sum(costo), 0) from vta where created_at <  v_t30)                                as vt_cprev,
          (select coalesce(sum(total), 0) from vta where created_at >= v_t0)                                 as vt_hoy,
          (select count(*)               from vta where created_at >= v_t0)                                 as vt_nhoy,
          (select count(distinct cliente_id) from (
              select cliente_id from ot_ent where fecha_entrega >= v_t30
              union select cliente_id from vta where created_at >= v_t30 and cliente_id is not null) c)  as clientes_30
    ),
    top as (
        select l.codigo,
               coalesce(max(p.nombre), max(l.codigo)) as nombre,
               max(p.categoria) as categoria, max(p.unidad) as unidad, max(p.stock) as stock,
               sum(l.cantidad) filter (where l.ts >= v_t30)                        as unidades,
               sum(l.monto)    filter (where l.ts >= v_t30)                        as monto,
               sum(l.monto - l.costo) filter (where l.ts >= v_t30)                 as margen,
               sum(l.cantidad) filter (where l.ts >= v_t30 and l.origen = 'ot')    as u_ot,
               coalesce(sum(l.cantidad) filter (where l.ts >= v_t60 and l.ts < v_t30), 0) as unidades_prev,
               coalesce(sum(l.monto)    filter (where l.ts >= v_t60 and l.ts < v_t30), 0) as monto_prev
          from lin l
          left join taller_repuestos p on p.empresa_id = p_empresa_id and p.codigo = l.codigo
         where l.ts >= v_t60
         group by l.codigo
        having sum(l.cantidad) filter (where l.ts >= v_t30) > 0
    ),
    inv as (
        select p.*, coalesce(p.precio_costo, 0) as pc
          from taller_repuestos p
         where p.empresa_id = p_empresa_id and p.activo
    ),
    sinv as (     -- con stock y sin salidas en 30 días
        select i.codigo, i.nombre, i.categoria, i.unidad, i.stock,
               round(i.stock * i.pc) as valor, u.ultima
          from inv i
          left join ult u on u.codigo = i.codigo
         where i.stock > 0 and (u.ultima is null or u.ultima < v_t30)
    )
    select jsonb_build_object(
        'ok', true,
        'hoy', v_hoy,
        'desde', v_hoy - 29,
        'kpi', (select jsonb_build_object(
            'ingresos_30',    ot_30 + vt_30,
            'ingresos_prev',  ot_prev + vt_prev,
            'ot_30', ot_30, 'ot_prev', ot_prev, 'ot_n30', ot_n30, 'ot_nprev', ot_nprev,
            'vt_30', vt_30, 'vt_prev', vt_prev, 'vt_n30', vt_n30, 'vt_nprev', vt_nprev,
            'ticket_ot_30',   case when ot_n30 > 0 then round(ot_30 / ot_n30) else 0 end,
            'ticket_ot_prev', case when ot_nprev > 0 then round(ot_prev / ot_nprev) else 0 end,
            'margen_30',   case when ot_30 + vt_30 > 0
                                then round((ot_30 + vt_30 - ot_c30 - vt_c30) / (ot_30 + vt_30) * 100, 1) end,
            'margen_prev', case when ot_prev + vt_prev > 0
                                then round((ot_prev + vt_prev - ot_cprev - vt_cprev) / (ot_prev + vt_prev) * 100, 1) end,
            'vt_hoy', vt_hoy, 'vt_nhoy', vt_nhoy,
            'clientes_30', clientes_30,
            'ordenes_activas', (select count(*) from taller_ordenes
                                 where empresa_id = p_empresa_id and estado not in ('entregada', 'anulada', 'rechazado')),
            'ordenes_listas',  (select count(*) from taller_ordenes
                                 where empresa_id = p_empresa_id and estado in ('lista', 'trabajo_terminado')),
            'ot_hoy',          (select count(*) from taller_ordenes
                                 where empresa_id = p_empresa_id and fecha_ingreso >= v_t0),
            'citas_hoy',       (select count(*) from taller_citas
                                 where empresa_id = p_empresa_id and fecha = v_hoy
                                   and estado not in ('cancelada', 'no_asistio')),
            'citas_7d',        (select count(*) from taller_citas
                                 where empresa_id = p_empresa_id and fecha > v_hoy and fecha <= v_hoy + 7
                                   and estado not in ('cancelada', 'no_asistio')),
            'presup_pend',     (select count(*) from taller_presupuestos
                                 where empresa_id = p_empresa_id and estado = 'enviado'),
            'presup_monto',    (select coalesce(sum(total), 0) from taller_presupuestos
                                 where empresa_id = p_empresa_id and estado = 'enviado')
          ) from per),
        'inventario', (select jsonb_build_object(
            'productos',   count(*),
            'unidades',    coalesce(sum(stock) filter (where stock > 0), 0),
            'valor_costo', coalesce(round(sum(stock * pc) filter (where stock > 0)), 0),
            'valor_venta', coalesce(round(sum(stock * coalesce(precio_venta, 0)) filter (where stock > 0)), 0),
            'criticos',    count(*) filter (where stock <= coalesce(stock_minimo, 0)),
            'sin_stock',   count(*) filter (where stock <= 0),
            'sin_venta_30', (select count(*) from sinv),
            'valor_sin_venta', (select coalesce(sum(valor), 0) from sinv)
          ) from inv),
        'serie', (select jsonb_agg(jsonb_build_object('f', g.f, 'ot', coalesce(o.t, 0), 'vt', coalesce(v.t, 0))
                                   order by g.f)
                    from (select (v_hoy - k) as f from generate_series(0, 29) k) g
                    left join (select (fecha_entrega at time zone tz)::date as f, sum(total) as t
                                 from ot_ent where fecha_entrega >= v_t30 group by 1) o on o.f = g.f
                    left join (select (created_at at time zone tz)::date as f, sum(total) as t
                                 from vta where created_at >= v_t30 group by 1) v on v.f = g.f),
        'top', coalesce((select jsonb_agg(to_jsonb(t) order by t.unidades desc, t.monto desc)
                           from (select * from top order by unidades desc, monto desc limit 40) t), '[]'::jsonb),
        'sin_venta', coalesce((select jsonb_agg(to_jsonb(s) order by s.valor desc, s.nombre)
                                 from (select * from sinv order by valor desc, nombre limit 40) s), '[]'::jsonb),
        'criticos', coalesce((select jsonb_agg(jsonb_build_object(
                                  'codigo', codigo, 'nombre', nombre, 'stock', stock,
                                  'minimo', stock_minimo, 'unidad', unidad) order by stock - coalesce(stock_minimo, 0), nombre)
                                from (select * from inv where stock <= coalesce(stock_minimo, 0)
                                       order by stock - coalesce(stock_minimo, 0), nombre limit 30) c), '[]'::jsonb),
        'categorias', coalesce((select jsonb_agg(jsonb_build_object('categoria', categoria, 'monto', monto)
                                                 order by monto desc)
                                  from (select coalesce(nullif(categoria, ''), 'sin categoría') as categoria,
                                               sum(monto) as monto
                                          from top group by 1) c), '[]'::jsonb),
        'estados', coalesce((select jsonb_agg(jsonb_build_object('estado', estado, 'cant', cant) order by pos)
                               from (select o.estado, count(*) as cant, min(coalesce(e.posicion, 99)) as pos
                                       from taller_ordenes o
                                       left join taller_ot_estados e on e.codigo = o.estado
                                      where o.empresa_id = p_empresa_id
                                        and o.estado not in ('entregada', 'anulada', 'rechazado')
                                      group by o.estado) x), '[]'::jsonb),
        'mecanicos', coalesce((select jsonb_agg(jsonb_build_object('nombre', nombre, 'ots', ots,
                                                                   'mano_obra', mo, 'total', tot) order by tot desc)
                                 from (select coalesce(e.nombre, 'Sin asignar') as nombre, count(*) as ots,
                                              sum(o.total_mano_obra) as mo, sum(o.total) as tot
                                         from ot_ent o
                                         left join taller_empleados e on e.id = o.mecanico_id
                                        where o.fecha_entrega >= v_t30
                                        group by 1) m), '[]'::jsonb)
    ) into v_res;

    return v_res;
exception when others then
    return jsonb_build_object('ok', false, 'error', sqlerrm);
end;
$$;

revoke all on function public.fn_dashboard_taller(uuid) from public;
grant execute on function public.fn_dashboard_taller(uuid) to anon, authenticated;

notify pgrst, 'reload schema';
