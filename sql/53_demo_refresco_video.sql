-- ================================================================
-- sql/53_demo_refresco_video.sql
-- SOLO "Taller Demo" (182f1cda-…). Deja el demo "al día" para mostrarlo:
--   1. Corre las fechas del demo para que la última venta sea de hoy.
--      Se puede volver a ejecutar cuando el demo envejezca.
--   2. Actividad de hoy y de la semana: OT, ventas, horas agendadas y
--      presupuestos (se crea una sola vez: hay guard).
--   3. Los teléfonos del demo son inventados y podrían existir: descarta
--      los avisos de WhatsApp pendientes del demo y marca las horas como
--      ya avisadas, para que nunca salga un mensaje.
-- ================================================================

-- ── 1 · Correr las fechas ───────────────────────────────────────
do $$
declare
  eid    constant uuid := '182f1cda-ea50-41eb-a01e-df49b869ef92';
  tz     constant text := 'America/Santiago';
  v_hoy  date := (now() at time zone 'America/Santiago')::date;
  v_days int;
  r      record;
begin
  select v_hoy - max((created_at at time zone tz)::date) into v_days
    from taller_ventas where empresa_id = eid;
  if coalesce(v_days, 0) <= 0 then
    raise notice 'sql/53: las fechas ya están al día';
    return;
  end if;

  -- Las horas agendadas no pueden solaparse en una bahía (excl_citas_bahia): al correr las fechas
  -- fila por fila una cita que se mueve choca con otra que aún no se mueve. Se sueltan las bahías
  -- y se devuelven al final (el corrimiento es parejo, así que no quedan solapes).
  drop table if exists _citas_bahia;
  create temp table _citas_bahia as
    select id, bahia_id from taller_citas where empresa_id = eid and bahia_id is not null;
  update taller_citas set bahia_id = null where id in (select id from _citas_bahia);

  for r in
    select c.table_name,
           string_agg(case when c.data_type = 'date'
                           then format('%1$I = %1$I + %2$s', c.column_name, v_days)
                           else format('%1$I = %1$I + make_interval(days => %2$s)', c.column_name, v_days) end,
                      ', ') as sets
      from information_schema.columns c
      join information_schema.tables tb
        on tb.table_schema = c.table_schema and tb.table_name = c.table_name and tb.table_type = 'BASE TABLE'
     where c.table_schema = 'public'
       and c.table_name like 'taller\_%'
       and c.data_type in ('date', 'timestamp with time zone')
       and c.table_name not in ('taller_sesiones', 'taller_empleados', 'taller_vehiculo_vinculo',
                                'taller_notificaciones', 'taller_notificacion_eventos', 'taller_config',
                                'taller_config_agenda', 'taller_solicitudes_hora', 'taller_correlativos')
       and exists (select 1 from information_schema.columns c2
                    where c2.table_schema = 'public' and c2.table_name = c.table_name
                      and c2.column_name = 'empresa_id')
     group by c.table_name
  loop
    execute format('update public.%I set %s where empresa_id = $1', r.table_name, r.sets) using eid;
  end loop;

  update taller_citas c set bahia_id = b.bahia_id from _citas_bahia b where c.id = b.id;
  raise notice 'sql/53: fechas corridas % días', v_days;
end $$;

-- ── 2 · Actividad de hoy y de la semana ─────────────────────────
do $$
declare
  eid     constant uuid := '182f1cda-ea50-41eb-a01e-df49b869ef92';
  tz      constant text := 'America/Santiago';
  v_hoy   date := (now() at time zone 'America/Santiago')::date;
  v_caja  uuid;
  e_diego uuid; e_pato uuid; e_camila uuid;
  r       record;
  it      text;
  v_veh   record;
  v_rep   record;
  v_id    uuid;
  v_num   int;
  v_cant  numeric;
  v_cod   text;
  v_tot   numeric;
  v_ts    timestamptz;
  v_ent   timestamptz;
  v_ord   int;
begin
  if exists (select 1 from taller_presupuestos
              where empresa_id = eid and estado = 'enviado' and fecha_emision >= v_hoy - 7) then
    raise notice 'sql/53: la actividad ya estaba creada';
    return;
  end if;

  select id into e_diego  from taller_empleados where empresa_id = eid and rut = '16222333-4';
  select id into e_pato   from taller_empleados where empresa_id = eid and rut = '17333444-5';
  select id into e_camila from taller_empleados where empresa_id = eid and rut = '18444555-6';
  select id into v_caja   from taller_cajas where empresa_id = eid and estado = 'abierta'
   order by fecha_apertura desc limit 1;

  -- 2a · OT: dos entregadas hoy, una lista para retirar y una en reparación
  for r in
    select * from (values
      ('KDTR21', 'entregada', 'Mantención 20.000 km', 'Niveles y filtros según pauta.',
       'Cambio de aceite, filtro de aceite y filtro de polen.', 'Mantención preventiva', 1.0,
       array['ACE-0W20:4','FIL-ACE-TOY:1','FIL-POL:1'], 0, time '09:00', time '11:20', 'diego'),
      ('RTGH29', 'entregada', 'Ruido al frenar', 'Pastillas delanteras bajo el mínimo.',
       'Cambio de pastillas delanteras y líquido de frenos.', 'Frenos delanteros', 1.5,
       array['PAS-DEL-TOY:1','LIQ-FRENO:1'], 0, time '09:15', time '12:10', 'pato'),
      ('LGDR28', 'lista', 'No enciende en las mañanas', 'Batería sin capacidad de arranque.',
       'Cambio de batería y prueba del alternador.', 'Cambio de batería', 0.5,
       array['BAT-60AH:1'], 1, time '16:30', null::time, 'pato'),
      ('PLRW63', 'reparacion', 'Vibración al frenar', 'Discos delanteros con alabeo.',
       null, 'Discos y pastillas', 2.0,
       array['DIS-DEL:1','PAS-DEL:1'], 0, time '10:05', null::time, 'diego')
    ) as x(pat, estado, motivo, diag, trabajo, mo_desc, horas, partes, hace, h_ing, h_ent, mec)
  loop
    select * into v_veh from taller_vehiculos where empresa_id = eid and patente = r.pat;
    continue when not found;
    v_ts  := ((v_hoy - r.hace) + r.h_ing) at time zone tz;
    v_ent := case when r.h_ent is not null then (v_hoy + r.h_ent) at time zone tz end;
    v_num := fn_taller_siguiente_numero(eid, 'orden');

    insert into taller_ordenes (empresa_id, numero, vehiculo_id, cliente_id, estado, kilometraje_ingreso,
                                motivo_ingreso, diagnostico, trabajos_realizados, fecha_ingreso,
                                fecha_entrega, usuario_creacion, created_at, mecanico_id)
    values (eid, v_num, v_veh.id, v_veh.cliente_id, r.estado, v_veh.kilometraje,
            r.motivo, r.diag, r.trabajo, v_ts, v_ent, '18444555-6', v_ts,
            case when r.mec = 'diego' then e_diego else e_pato end)
    returning id into v_id;

    update taller_ot_estado_historial set ts = coalesce(v_ent, v_ts + interval '90 minutes')
     where orden_id = v_id;

    insert into taller_ordenes_items (empresa_id, orden_id, tipo, descripcion, cantidad, precio_unitario,
                                      subtotal, created_at, origen, empleado_id, costo_unitario)
    values (eid, v_id, 'mano_obra', 'Mano de obra — ' || r.mo_desc, r.horas, 15000,
            round(r.horas * 15000), v_ts + interval '30 minutes', 'taller',
            case when r.mec = 'diego' then e_diego else e_pato end, 7000);

    foreach it in array r.partes loop
      v_cod  := split_part(it, ':', 1);
      v_cant := split_part(it, ':', 2)::numeric;
      select * into v_rep from taller_repuestos where empresa_id = eid and codigo = v_cod;
      continue when not found or v_rep.stock < v_cant;
      insert into taller_ordenes_items (empresa_id, orden_id, tipo, articulo_codigo, descripcion, cantidad,
                                        precio_unitario, subtotal, created_at, origen, costo_unitario)
      values (eid, v_id, 'repuesto', v_cod, v_rep.nombre, v_cant, v_rep.precio_venta,
              round(v_cant * v_rep.precio_venta), v_ts + interval '35 minutes', 'taller', v_rep.precio_costo);
      update taller_repuestos set stock = stock - v_cant where id = v_rep.id;
      insert into taller_movimientos_stock (empresa_id, repuesto_id, codigo, tipo, motivo, cantidad,
                                            stock_anterior, stock_resultante, costo_unitario,
                                            referencia, usuario_rut, created_at)
      values (eid, v_rep.id, v_cod, 'salida', 'orden_trabajo', v_cant, v_rep.stock, v_rep.stock - v_cant,
              v_rep.precio_costo, 'OT ' || v_num, '15111222-3', v_ts + interval '35 minutes');
    end loop;

    if r.estado = 'entregada' then
      select total into v_tot from taller_ordenes where id = v_id;
      insert into taller_movimientos_caja (empresa_id, caja_id, tipo, motivo, medio_pago, monto, orden_id,
                                           cliente_id, referencia, descripcion, usuario_rut, created_at)
      values (eid, v_caja, 'ingreso', 'orden_trabajo', 'debito', v_tot, v_id, v_veh.cliente_id,
              'OT ' || v_num, 'Pago OT N° ' || v_num, '18444555-6', v_ent);
    end if;
  end loop;

  -- 2b · Ventas de mostrador de hoy
  for r in
    select * from (values
      (time '10:25', 'efectivo',      array['LIQ-LIMP:2','AMP-H4:1']),
      (time '11:05', 'debito',        array['ACE-10W40:4','FIL-001:1']),
      (time '11:50', 'transferencia', array['NEU-18565:2','VAL-NEU:2']),
      (time '12:30', 'credito',       array['BAT-45AH:1'])
    ) as x(hora, medio, partes)
  loop
    v_ts  := (v_hoy + r.hora) at time zone tz;
    v_num := fn_taller_siguiente_numero(eid, 'venta');
    v_tot := 0;
    insert into taller_ventas (empresa_id, numero, caja_id, estado, medio_pago, descuento,
                               usuario_rut, vendedor_id, created_at)
    values (eid, v_num, v_caja, 'pagada', r.medio, 0, '18444555-6', e_camila, v_ts)
    returning id into v_id;

    foreach it in array r.partes loop
      v_cod  := split_part(it, ':', 1);
      v_cant := split_part(it, ':', 2)::numeric;
      select * into v_rep from taller_repuestos where empresa_id = eid and codigo = v_cod;
      continue when not found or v_rep.stock < v_cant;
      insert into taller_ventas_items (empresa_id, venta_id, articulo_codigo, descripcion, cantidad,
                                       precio_unitario, subtotal, costo_unitario)
      values (eid, v_id, v_cod, v_rep.nombre, v_cant, v_rep.precio_venta,
              round(v_cant * v_rep.precio_venta), v_rep.precio_costo);
      v_tot := v_tot + round(v_cant * v_rep.precio_venta);
      update taller_repuestos set stock = stock - v_cant where id = v_rep.id;
      insert into taller_movimientos_stock (empresa_id, repuesto_id, codigo, tipo, motivo, cantidad,
                                            stock_anterior, stock_resultante, costo_unitario,
                                            referencia, usuario_rut, created_at)
      values (eid, v_rep.id, v_cod, 'salida', 'venta', v_cant, v_rep.stock, v_rep.stock - v_cant,
              v_rep.precio_costo, 'Venta ' || v_num, '18444555-6', v_ts);
    end loop;

    update taller_ventas set total = v_tot, neto = round(v_tot / 1.19), iva = v_tot - round(v_tot / 1.19)
     where id = v_id;
    insert into taller_movimientos_caja (empresa_id, caja_id, tipo, motivo, medio_pago, monto, venta_id,
                                         referencia, descripcion, usuario_rut, created_at)
    values (eid, v_caja, 'ingreso', 'venta', r.medio, v_tot, v_id, 'Venta ' || v_num,
            'Venta de mostrador N° ' || v_num, '18444555-6', v_ts);
  end loop;

  -- 2c · Horas agendadas: hoy y los próximos días
  select coalesce(max(numero), 0) into v_num from taller_citas where empresa_id = eid;
  for r in
    select * from (values
      ('JHGF82', 0, time '11:30', 60,  'Cambio de aceite y filtros',  'confirmada', 'whatsapp'),
      ('HYWD14', 0, time '15:00', 90,  'Revisión de frenos',          'agendada',   'telefono'),
      ('KLSV56', 0, time '17:00', 45,  'Alineación y balanceo',       'confirmada', 'web'),
      ('HKTZ19', 1, time '09:00', 120, 'Mantención 40.000 km',        'agendada',   'whatsapp'),
      ('RBTL92', 2, time '10:30', 60,  'Diagnóstico de motor',        'confirmada', 'presencial'),
      ('KPWZ65', 3, time '09:30', 180, 'Cambio de distribución',      'agendada',   'telefono'),
      ('KXVB74', 6, time '10:00', 90,  'Revisión antes de vacaciones','agendada',   'web')
    ) as x(pat, dias, hora, dur, servicio, estado, origen)
  loop
    select v.id, v.cliente_id, v.patente, c.nombre, c.telefono into v_veh
      from taller_vehiculos v join taller_clientes c on c.id = v.cliente_id
     where v.empresa_id = eid and v.patente = r.pat;
    continue when not found;
    v_num := v_num + 1;
    insert into taller_citas (empresa_id, numero, cliente_id, vehiculo_id, cliente_texto, patente_texto,
                              telefono, fecha, hora_inicio, duracion_min, servicio, estado, origen,
                              mecanico_id, aviso_creada, aviso_24h, aviso_2h)
    values (eid, v_num, v_veh.cliente_id, v_veh.id, v_veh.nombre, v_veh.patente, v_veh.telefono,
            v_hoy + r.dias, r.hora, r.dur, r.servicio, r.estado, r.origen,
            case when r.dur > 90 then e_diego else e_pato end, true, true, true);
  end loop;

  -- 2d · Presupuestos (precios netos; el total lo calcula el trigger)
  for r in
    select * from (values
      ('KXVB74', 'enviado',   1, 'Vibración al frenar', 'Discos delanteros con alabeo y pastillas gastadas.',
       'Discos y pastillas delanteras', 2.0, array['DIS-DEL:1','PAS-DEL:1','LIQ-FRENO:1']),
      ('KPWZ65', 'enviado',   2, 'Cambio de distribución', 'Cumplió el kilometraje de cambio.',
       'Distribución y bomba de agua', 4.0, array['KIT-DIST:1','REF-ROJO:1']),
      ('JHGF82', 'enviado',   0, 'No arranca en frío', 'Batería con baja capacidad.',
       'Cambio de batería', 0.5, array['BAT-45AH:1']),
      ('LBCX45', 'enviado',   3, 'Rebota en lomos de toro', 'Amortiguadores traseros sin carga.',
       'Cambio de amortiguadores traseros', 2.0, array['AMO-TRA:2']),
      ('HKTZ19', 'aprobado',  5, 'Mantención 40.000 km', 'Pauta de mantención.',
       'Mantención mayor', 2.5, array['ACE-10W40:4','FIL-001:1','FIL-AIRE-01:1','BUJ-4:1']),
      ('HYWD14', 'aprobado',  8, 'Ruido en suspensión', 'Bieletas con juego.',
       'Suspensión delantera', 2.0, array['BIE-SUS:2','TER-DIR:2']),
      ('RBTL92', 'rechazado', 9, 'Embrague patina', 'Disco de embrague al límite.',
       'Cambio de embrague', 5.0, array['KIT-EMB:1'])
    ) as x(pat, estado, hace, motivo, diag, mo_desc, horas, partes)
  loop
    select * into v_veh from taller_vehiculos where empresa_id = eid and patente = r.pat;
    continue when not found;
    v_ts  := ((v_hoy - r.hace) + time '09:40') at time zone tz;
    select coalesce(max(numero), 0) + 1 into v_num from taller_presupuestos where empresa_id = eid;

    insert into taller_presupuestos (empresa_id, numero, cliente_id, vehiculo_id, estado, motivo, diagnostico,
                                     kilometraje, fecha_emision, fecha_vencimiento, dias_validez, canal_aviso,
                                     enviado_at, aprobado_at, aprobado_via, rechazado_at, motivo_rechazo_cat,
                                     usuario_rut, created_at)
    values (eid, v_num, v_veh.cliente_id, v_veh.id, r.estado, r.motivo, r.diag,
            v_veh.kilometraje, v_hoy - r.hace, v_hoy - r.hace + 15, 15, 'ninguno',
            v_ts,
            case when r.estado = 'aprobado'  then v_ts + interval '3 hours' end,
            case when r.estado = 'aprobado'  then 'enlace' end,
            case when r.estado = 'rechazado' then v_ts + interval '1 day' end,
            case when r.estado = 'rechazado' then 'precio' end,
            '15111222-3', v_ts)
    returning id into v_id;

    v_ord := 0;
    foreach it in array r.partes loop
      v_cod  := split_part(it, ':', 1);
      v_cant := split_part(it, ':', 2)::numeric;
      select * into v_rep from taller_repuestos where empresa_id = eid and codigo = v_cod;
      continue when not found;
      v_ord := v_ord + 1;
      insert into taller_presupuestos_items (empresa_id, presupuesto_id, tipo, articulo_codigo, descripcion,
                                             cantidad, precio_unitario, subtotal, costo_unitario, orden)
      values (eid, v_id, 'repuesto', v_cod, v_rep.nombre, v_cant, round(v_rep.precio_venta / 1.19),
              round(v_cant * round(v_rep.precio_venta / 1.19)), v_rep.precio_costo, v_ord);
    end loop;
    insert into taller_presupuestos_items (empresa_id, presupuesto_id, tipo, descripcion, cantidad,
                                           precio_unitario, subtotal, costo_unitario, orden)
    values (eid, v_id, 'mano_obra', 'Mano de obra — ' || r.mo_desc, r.horas, 15000,
            round(r.horas * 15000), 7000, v_ord + 1);
  end loop;
end $$;

-- ── 2e · Numerar las ventas de hoy en orden de hora ─────────────
do $$
declare
  eid     constant uuid := '182f1cda-ea50-41eb-a01e-df49b869ef92';
  v_desde timestamptz := (now() at time zone 'America/Santiago')::date::timestamp at time zone 'America/Santiago';
  v_base  int;
begin
  select min(numero) into v_base from taller_ventas where empresa_id = eid and created_at >= v_desde;
  if v_base is null then return; end if;
  drop table if exists _mvta;
  create temp table _mvta as
    select id, numero as old, (v_base - 1 + row_number() over (order by created_at, numero))::int as new
      from taller_ventas where empresa_id = eid and created_at >= v_desde;
  update taller_ventas set numero = numero + 1000000 where id in (select id from _mvta);
  update taller_ventas v set numero = m.new from _mvta m where v.id = m.id;
  update taller_movimientos_stock s set referencia = 'Venta ' || m.new
    from _mvta m where s.empresa_id = eid and s.referencia = 'Venta ' || m.old and s.created_at >= v_desde;
  update taller_movimientos_caja mc set referencia = 'Venta ' || m.new,
                                        descripcion = 'Venta de mostrador N° ' || m.new
    from _mvta m where mc.empresa_id = eid and mc.venta_id = m.id;
end $$;

-- ── 2f · Agenda: horas en bahías e historial de horas cumplidas ─
do $$
declare
  eid   constant uuid := '182f1cda-ea50-41eb-a01e-df49b869ef92';
  v_hoy date := (now() at time zone 'America/Santiago')::date;
  v_num int;
  v_b   uuid;
  v_h   time;
  r     record;
begin
  for r in
    select id, fecha, hora_inicio, duracion_min from taller_citas
     where empresa_id = eid and fecha >= v_hoy and bahia_id is null order by fecha, hora_inicio
  loop
    select x.id into v_b from taller_bahias x
     where x.empresa_id = eid
       and not exists (select 1 from taller_citas c where c.bahia_id = x.id and c.fecha = r.fecha
                        and c.hora_inicio < r.hora_inicio + make_interval(mins => r.duracion_min)
                        and c.hora_inicio + make_interval(mins => c.duracion_min) > r.hora_inicio)
     order by (select count(*) from taller_citas c where c.bahia_id = x.id and c.fecha = r.fecha), x.nombre limit 1;
    if v_b is not null then update taller_citas set bahia_id = v_b where id = r.id; end if;
  end loop;

  if (select count(*) from taller_citas where empresa_id = eid and estado = 'completada') >= 10 then return; end if;

  select coalesce(max(numero), 0) into v_num from taller_citas where empresa_id = eid;
  for r in
    select v.id, v.cliente_id, v.patente, c.nombre, c.telefono,
           row_number() over (order by v.patente)::int as k
      from taller_vehiculos v join taller_clientes c on c.id = v.cliente_id
     where v.empresa_id = eid and v.activo and v.patente <> 'CYBX30'
     order by v.patente limit 14
  loop
    v_h := time '10:00' + (r.k % 5) * interval '1 hour';
    select x.id into v_b from taller_bahias x
     where x.empresa_id = eid
       and not exists (select 1 from taller_citas c where c.bahia_id = x.id and c.fecha = v_hoy - (r.k * 3)
                        and c.hora_inicio < v_h + interval '1 hour'
                        and c.hora_inicio + make_interval(mins => c.duracion_min) > v_h)
     order by (select count(*) from taller_citas c where c.bahia_id = x.id and c.fecha = v_hoy - (r.k * 3)), x.nombre limit 1;
    v_num := v_num + 1;
    insert into taller_citas (empresa_id, numero, cliente_id, vehiculo_id, cliente_texto, patente_texto, telefono,
                              fecha, hora_inicio, duracion_min, servicio, estado, origen, bahia_id,
                              aviso_creada, aviso_24h, aviso_2h)
    values (eid, v_num, r.cliente_id, r.id, r.nombre, r.patente, r.telefono,
            v_hoy - (r.k * 3), v_h, 60,
            (array['Mantención','Revisión de frenos','Cambio de aceite','Diagnóstico'])[1 + r.k % 4],
            'completada', 'telefono', v_b, true, true, true);
  end loop;
end $$;

-- ── 2g · Agenda de hoy con movimiento (y horario, para la ocupación) ─
do $$
declare
  eid   constant uuid := '182f1cda-ea50-41eb-a01e-df49b869ef92';
  v_hoy date := (now() at time zone 'America/Santiago')::date;
  v_num int;
  v_b   uuid;
  r     record;
  v     record;
begin
  insert into taller_config_agenda (empresa_id) values (eid) on conflict (empresa_id) do nothing;

  if (select count(*) from taller_citas where empresa_id = eid and fecha = v_hoy) >= 6 then return; end if;

  select coalesce(max(numero), 0) into v_num from taller_citas where empresa_id = eid;
  for r in select * from (values
      ('KDTR21', time '09:00', 90,  'Mantención 20.000 km',    'en_taller'),
      ('PLRW63', time '09:30', 120, 'Discos y pastillas',      'en_taller'),
      ('LGDR28', time '09:00', 150, 'Cambio de batería',       'en_taller'),
      ('RTGH29', time '14:30', 120, 'Alineación y suspensión', 'confirmada')
    ) as x(pat, hora, dur, servicio, estado)
  loop
    select h.id, h.cliente_id, h.patente, c.nombre, c.telefono into v
      from taller_vehiculos h join taller_clientes c on c.id = h.cliente_id
     where h.empresa_id = eid and h.patente = r.pat;
    continue when not found;
    select x.id into v_b from taller_bahias x
     where x.empresa_id = eid
       and not exists (select 1 from taller_citas c where c.bahia_id = x.id and c.fecha = v_hoy
                        and c.hora_inicio < r.hora + make_interval(mins => r.dur)
                        and c.hora_inicio + make_interval(mins => c.duracion_min) > r.hora)
     order by (select count(*) from taller_citas c where c.bahia_id = x.id and c.fecha = v_hoy), x.nombre limit 1;
    continue when v_b is null;
    v_num := v_num + 1;
    insert into taller_citas (empresa_id, numero, cliente_id, vehiculo_id, cliente_texto, patente_texto, telefono,
                              fecha, hora_inicio, duracion_min, servicio, estado, origen, bahia_id,
                              aviso_creada, aviso_24h, aviso_2h)
    values (eid, v_num, v.cliente_id, v.id, v.nombre, v.patente, v.telefono,
            v_hoy, r.hora, r.dur, r.servicio, r.estado, 'telefono', v_b, true, true, true);
  end loop;
end $$;

-- ── 3 · Que no salga ningún mensaje desde el demo ───────────────
update taller_notificaciones
   set estado = 'descartado', error = 'Taller Demo: no se envía'
 where empresa_id = '182f1cda-ea50-41eb-a01e-df49b869ef92'
   and canal = 'whatsapp' and estado = 'pendiente';

update taller_citas set aviso_creada = true, aviso_24h = true, aviso_2h = true
 where empresa_id = '182f1cda-ea50-41eb-a01e-df49b869ef92';
