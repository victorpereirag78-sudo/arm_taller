-- ════════════════════════════════════════════════════════════════
-- 50 — Presupuesto: los precios se ingresan NETO y el IVA se suma encima
-- ════════════════════════════════════════════════════════════════
-- Antes: precio ingresado = IVA incluido (neto = total / 1.19).
-- Ahora: precio ingresado = neto; IVA = 19% del neto; total = neto + IVA.
-- Los presupuestos ya existentes conservan sus valores hasta que se
-- agregue/quite/modifique un ítem (ahí se recalculan con la regla nueva).
-- Al convertir en OT, los ítems pasan con IVA incluido (como usa la OT),
-- para que el total de la OT coincida con el del presupuesto.

create or replace function fn_trg_presup_totales()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
    v_p     uuid := coalesce(new.presupuesto_id, old.presupuesto_id);
    v_bruto numeric(12,2);
    v_costo numeric(12,2);
    v_desc  numeric(12,2);
    v_neto  numeric(12,2);
    v_iva   numeric(12,2);
begin
    select coalesce(sum(subtotal) filter (where not opcional), 0),
           coalesce(sum(round(cantidad * costo_unitario)) filter (where not opcional), 0)
      into v_bruto, v_costo
      from taller_presupuestos_items
     where presupuesto_id = v_p;

    select coalesce(descuento, 0) into v_desc
      from taller_presupuestos where id = v_p;

    v_neto := greatest(v_bruto - v_desc, 0);
    v_iva  := round(v_neto * 0.19);

    update taller_presupuestos
       set neto  = v_neto,
           iva   = v_iva,
           total = v_neto + v_iva,
           costo = v_costo
     where id = v_p;

    return null;
end;
$$;

create or replace function fn_convertir_presupuesto_ot(
    p_empresa_id     uuid,
    p_presupuesto_id uuid,
    p_usuario        text default null
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_p       taller_presupuestos%rowtype;
    v_it      taller_presupuestos_items%rowtype;
    v_orden   uuid;
    v_numero  integer;
    v_rep     taller_repuestos%rowtype;
    v_nuevo   numeric(12,2);
begin
    select * into v_p
      from taller_presupuestos
     where id = p_presupuesto_id and empresa_id = p_empresa_id
     for update;

    if not found then
        return jsonb_build_object('ok', false, 'error', 'Presupuesto no encontrado.');
    end if;
    if v_p.estado = 'convertido' then
        return jsonb_build_object('ok', false,
            'error', 'Este presupuesto ya se convirtió en la OT correspondiente.');
    end if;
    if v_p.estado <> 'aprobado' then
        return jsonb_build_object('ok', false,
            'error', 'Solo se convierte un presupuesto aprobado. Registra primero la aprobación del cliente.');
    end if;
    if v_p.vehiculo_id is null then
        return jsonb_build_object('ok', false, 'error', 'El presupuesto no tiene vehículo asignado.');
    end if;

    -- Correlativo de orden
    begin
        v_numero := fn_taller_siguiente_numero(p_empresa_id, 'orden');
    exception when others then
        select coalesce(max(numero), 0) + 1 into v_numero
          from taller_ordenes where empresa_id = p_empresa_id;
    end;

    insert into taller_ordenes (
        empresa_id, numero, cliente_id, vehiculo_id, estado,
        kilometraje_ingreso, motivo_ingreso, diagnostico, usuario_creacion)
    values (
        p_empresa_id, v_numero, v_p.cliente_id, v_p.vehiculo_id, 'aprobada',
        v_p.kilometraje, v_p.motivo, v_p.diagnostico, p_usuario)
    returning id into v_orden;

    -- Ítems no opcionales → ítems de la OT, y ahí sí se descuenta stock
    for v_it in
        select * from taller_presupuestos_items
         where presupuesto_id = p_presupuesto_id and not opcional
         order by orden, created_at
    loop
        if v_it.tipo = 'repuesto' and v_it.articulo_codigo is not null then
            select * into v_rep
              from taller_repuestos
             where empresa_id = p_empresa_id and codigo = v_it.articulo_codigo
             for update;

            if not found then
                raise exception 'Repuesto no encontrado: %', v_it.articulo_codigo;
            end if;
            if coalesce(v_rep.stock, 0) < v_it.cantidad then
                raise exception 'Stock insuficiente de %: hay % y el presupuesto pide %',
                    v_rep.nombre, coalesce(v_rep.stock, 0), v_it.cantidad;
            end if;

            v_nuevo := v_rep.stock - v_it.cantidad;
            update taller_repuestos set stock = v_nuevo where id = v_rep.id;

            insert into taller_movimientos_stock (
                empresa_id, repuesto_id, codigo, tipo, motivo, cantidad,
                stock_anterior, stock_resultante, costo_unitario, referencia, usuario_rut)
            values (
                p_empresa_id, v_rep.id, v_it.articulo_codigo, 'salida', 'orden_trabajo',
                v_it.cantidad, v_rep.stock, v_nuevo, v_rep.precio_costo,
                'OT ' || v_numero, p_usuario);
        end if;

        insert into taller_ordenes_items (
            empresa_id, orden_id, tipo, articulo_codigo, descripcion,
            cantidad, precio_unitario, subtotal, costo_unitario)
        values (
            p_empresa_id, v_orden, v_it.tipo, v_it.articulo_codigo, v_it.descripcion,
            v_it.cantidad, round(v_it.precio_unitario * 1.19), round(v_it.subtotal * 1.19), v_it.costo_unitario);
    end loop;

    update taller_presupuestos
       set estado = 'convertido', orden_id = v_orden
     where id = p_presupuesto_id;

    return jsonb_build_object('ok', true, 'orden_id', v_orden, 'numero', v_numero);

exception when others then
    return jsonb_build_object('ok', false, 'error', sqlerrm);
end;
$$;
