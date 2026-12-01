-- ================================================================
-- sql/51_demo_inventario_actividad.sql
-- SOLO "Taller Demo" (182f1cda-…). Deja el demo listo para mostrar:
--   1. Corre todas las fechas del demo para que "hoy" sea hoy (la carga
--      de sql/34 quedó en septiembre y el dashboard salía vacío).
--   2. Inventario completo: ~60 productos nuevos con marca, ubicación y
--      proveedor (≈78 en total). Algunos en stock crítico a propósito y
--      otros sin movimiento (para el indicador "sin ventas en 30 días").
--   3. 16 clientes y 18 vehículos más.
--   4. 90 días de actividad: OT entregadas con repuestos y pago, y ventas
--      de mostrador. El último mes vende más que los anteriores.
--   5. Kardex coherente: carga inicial + salidas, stock final = el de la
--      tabla. OT y ventas renumeradas en orden cronológico.
-- Tiene guard: si ya se aplicó (existe BUJ-IRI) no hace nada.
-- ================================================================

create or replace function pg_temp.rut_dv(n bigint) returns text
language sql immutable as $f$
  select case r when 11 then '0' when 10 then 'K' else r::text end
    from (select 11 - (sum(substr(reverse(n::text), i, 1)::int * (2 + (i - 1) % 6)) % 11) as r
            from generate_series(1, length(n::text)) i) x
$f$;

do $$
declare
  eid      constant uuid := '182f1cda-ea50-41eb-a01e-df49b869ef92';
  tz       constant text := 'America/Santiago';
  v_hoy    date := (now() at time zone 'America/Santiago')::date;
  v_shift  interval;
  v_days   int;
  r        record;
  t        record;
  v_veh    record;
  v_rep    record;
  e_diego  uuid; e_pato uuid; e_camila uuid; e_jefe uuid;
  caja1    uuid;
  d int; k int; n int; j int;
  v_dia    date;
  v_ing    timestamptz;
  v_ent    timestamptz;
  v_ts     timestamptz;
  v_ot     uuid;
  v_venta  uuid;
  v_mov    uuid;
  v_num    int := 100000;
  v_vnum   int := 100000;
  v_tot    numeric;
  v_mec    uuid;
  v_tok    text;
  v_cod    text;
  v_cant   numeric;
  v_diesel boolean;
  v_chico  boolean;
  v_medio  text;
  v_cli    uuid;
  v_rut    text;
  v_usados text[];
  v_rate   numeric;
  v_mo     numeric;
  v_c      uuid;
begin
  if exists (select 1 from taller_repuestos where empresa_id = eid and codigo = 'BUJ-IRI') then
    raise notice 'sql/51 ya estaba aplicado: no se hace nada.';
    return;
  end if;
  perform setseed(0.51);

  -- ── 1 · Correr las fechas del demo a hoy ───────────────────────
  select max(created_at) into v_ts from taller_ventas where empresa_id = eid;
  v_shift := (now() - interval '25 minutes') - v_ts;
  v_days  := ((now() - interval '25 minutes') at time zone tz)::date - (v_ts at time zone tz)::date;

  for r in
    select c.table_name,
           string_agg(case when c.data_type = 'date'
                           then format('%1$I = %1$I + %2$s', c.column_name, v_days)
                           else format('%1$I = %1$I + %2$L::interval', c.column_name, v_shift) end,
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

  -- La caja abierta parte hoy a las 08:45
  select id into caja1 from taller_cajas
   where empresa_id = eid and estado = 'abierta' order by fecha_apertura desc limit 1;
  if caja1 is not null then
    update taller_cajas set fecha_apertura = (v_hoy + time '08:45') at time zone tz,
                            created_at     = (v_hoy + time '08:45') at time zone tz
     where id = caja1;
    update taller_movimientos_caja set created_at = (v_hoy + time '08:45') at time zone tz
     where caja_id = caja1 and motivo = 'apertura';
  end if;

  select id into e_diego  from taller_empleados where empresa_id = eid and rut = '16222333-4';
  select id into e_pato   from taller_empleados where empresa_id = eid and rut = '17333444-5';
  select id into e_camila from taller_empleados where empresa_id = eid and rut = '18444555-6';
  select id into e_jefe   from taller_empleados where empresa_id = eid and rut = '15111222-3';

  -- ── 2 · Inventario ─────────────────────────────────────────────
  drop table if exists _fin;
  create temp table _fin (codigo text primary key, final numeric);
  insert into _fin select codigo, stock from taller_repuestos where empresa_id = eid;

  -- Completar los 18 que ya estaban (marca, ubicación, proveedor, categoría)
  update taller_repuestos p set
         categoria    = coalesce(p.categoria, x.cat),
         marca        = coalesce(p.marca, x.marca),
         ubicacion    = x.ubi,
         proveedor    = x.prov,
         unidad       = coalesce(x.uni, p.unidad),
         stock_minimo = case when coalesce(p.stock_minimo, 0) = 0 then x.minimo else p.stock_minimo end
    from (values
      ('ACE-10W40',  'lubricantes', 'Mobil',       'A-01', 'Lubricantes Central', 'litro', 12),
      ('ACE-5W30',   'lubricantes', 'Castrol',     'A-01', 'Lubricantes Central', null,    10),
      ('FIL-001',    'filtros',     'Bosch',       'B-02', 'Lubricantes Central', null,     5),
      ('FIL-AIRE-01','filtros',     'Mann',        'B-03', 'Lubricantes Central', null,     5),
      ('FIL-COMB-01','filtros',     'Bosch',       'B-03', 'Lubricantes Central', null,     5),
      ('PAS-DEL',    'frenos',      'Brembo',      'C-01', 'Andina Repuestos',    'juego',  3),
      ('PAS-TRA',    'frenos',      'Bosch',       'C-01', 'Andina Repuestos',    null,     4),
      ('DIS-DEL',    'frenos',      'Brembo',      'C-02', 'Andina Repuestos',    null,     3),
      ('AMO-DEL',    'suspension',  'Monroe',      'D-01', 'Andina Repuestos',    null,     4),
      ('ROD-DEL',    'suspension',  'SKF',         'D-03', 'Andina Repuestos',    null,     2),
      ('COR-DIST',   'motor',       'Gates',       'E-01', 'Andina Repuestos',    null,     3),
      ('KIT-EMB',    'motor',       'LuK',         'E-04', 'Andina Repuestos',    null,     2),
      ('BUJ-4',      'motor',       'NGK',         'E-02', 'Andina Repuestos',    null,     3),
      ('BAT-60AH',   'electrico',   'Bosch',       'F-01', 'Andina Repuestos',    null,     2),
      ('LIQ-FRENO',  'lubricantes', 'Bosch',       'A-03', 'Lubricantes Central', null,     5),
      ('REF-VERDE',  'lubricantes', 'Prestone',    'A-04', 'Lubricantes Central', null,     5),
      ('NEU-17565',  'neumaticos',  'Hankook',     'G-01', 'Neumáticos del Sur',  null,     4),
      ('ESC-DEL',    'otros',       'Bosch',       'H-01', 'Andina Repuestos',    null,     8)
    ) as x(cod, cat, marca, ubi, prov, uni, minimo)
   where p.empresa_id = eid and p.codigo = x.cod;

  -- Productos nuevos: stock en 0; el stock final queda en _fin y se arma
  -- más abajo con la carga inicial + salidas (kardex coherente).
  drop table if exists _np;
  create temp table _np (codigo text, nombre text, categoria text, marca text, unidad text,
                         costo numeric, venta numeric, minimo numeric, final numeric,
                         ubi text, prov text, oem text);
  insert into _np values
    -- Lubricantes y químicos
    ('ACE-15W40-4L','Aceite mineral 15W40 bidón 4 L',        'lubricantes','Shell',        'bidon', 14500, 26990, 4,  9, 'A-02','Lubricantes Central', null),
    ('ACE-5W40',    'Aceite sintético 5W40 (litro)',         'lubricantes','Castrol',      'litro',  5800, 12990, 8, 26, 'A-01','Lubricantes Central', null),
    ('ACE-0W20',    'Aceite sintético 0W20 (litro)',         'lubricantes','Mobil',        'litro',  6900, 14990, 6, 18, 'A-01','Lubricantes Central', null),
    ('ACE-ATF',     'Aceite transmisión automática ATF (litro)','lubricantes','Valvoline', 'litro',  5200, 10990, 4, 11, 'A-02','Lubricantes Central', null),
    ('ACE-80W90',   'Aceite caja mecánica 80W90 (litro)',    'lubricantes','Shell',        'litro',  4600,  9490, 4,  7, 'A-02','Lubricantes Central', null),
    ('LIQ-DIR',     'Líquido dirección hidráulica (litro)',  'lubricantes','Liqui Moly',   'litro',  4800,  9990, 3,  8, 'A-03','Lubricantes Central', null),
    ('REF-ROJO',    'Refrigerante orgánico rojo (galón)',    'lubricantes','Prestone',     'galon',  8900, 16990, 3, 10, 'A-04','Lubricantes Central', null),
    ('GRA-MULTI',   'Grasa multipropósito 500 g',            'lubricantes','Lubrax',       'unidad', 3900,  7490, 3, 12, 'A-05','Lubricantes Central', null),
    ('ADI-INY',     'Limpiador de inyectores',               'lubricantes','Wynn''s',      'unidad', 4200,  8990, 5, 16, 'A-05','Lubricantes Central', null),
    ('LIQ-LIMP',    'Líquido limpiaparabrisas 1 L',          'lubricantes','Simoniz',      'litro',  1500,  3490, 6, 30, 'A-05','Lubricantes Central', null),
    -- Filtros
    ('FIL-ACE-TOY', 'Filtro de aceite Toyota',               'filtros',    'Mann',         'unidad', 4100,  8490, 5, 14, 'B-02','Lubricantes Central', '90915-YZZE1'),
    ('FIL-ACE-HYU', 'Filtro de aceite Hyundai / Kia',        'filtros',    'Mann',         'unidad', 3900,  7990, 5, 11, 'B-02','Lubricantes Central', '26300-35505'),
    ('FIL-ACE-NIS', 'Filtro de aceite Nissan',               'filtros',    'Wix',          'unidad', 3700,  7990, 4,  3, 'B-02','Lubricantes Central', '15208-65F0E'),
    ('FIL-AIRE-HYU','Filtro de aire Hyundai Accent',         'filtros',    'Mann',         'unidad', 5100,  9990, 4,  9, 'B-03','Lubricantes Central', '28113-1R100'),
    ('FIL-POL',     'Filtro de polen (cabina)',              'filtros',    'Bosch',        'unidad', 4800,  9990, 4, 12, 'B-04','Lubricantes Central', null),
    ('FIL-POL-CARB','Filtro de cabina carbón activado',      'filtros',    'Mann',         'unidad', 7900, 15990, 2,  6, 'B-04','Lubricantes Central', null),
    ('FIL-COMB-DIE','Filtro de combustible diésel',          'filtros',    'Bosch',        'unidad', 9800, 18990, 3,  7, 'B-03','Lubricantes Central', null),
    -- Frenos
    ('PAS-DEL-HYU', 'Pastillas delanteras Hyundai / Kia',    'frenos',     'Bosch',        'juego', 14500, 29990, 3,  8, 'C-01','Andina Repuestos', '58101-1RA00'),
    ('PAS-DEL-TOY', 'Pastillas delanteras Toyota',           'frenos',     'Brembo',       'juego', 18900, 36990, 3,  6, 'C-01','Andina Repuestos', '04465-52260'),
    ('PAS-DEL-NP3', 'Pastillas delanteras Nissan NP300',     'frenos',     'Ferodo',       'juego', 21000, 39990, 2,  4, 'C-01','Andina Repuestos', 'D1060-5X00A'),
    ('ZAP-TRA',     'Zapatas de freno traseras',             'frenos',     'Fras-le',      'juego', 16500, 31990, 2,  5, 'C-03','Andina Repuestos', null),
    ('DIS-TRA',     'Disco de freno trasero (par)',          'frenos',     'Brembo',       'par',   34000, 59990, 2,  3, 'C-02','Andina Repuestos', null),
    ('CIL-FRENO',   'Cilindro de freno de rueda',            'frenos',     'TRW',          'unidad', 8900, 17990, 2,  6, 'C-03','Andina Repuestos', null),
    ('FLE-FRENO',   'Flexible de freno',                     'frenos',     'TRW',          'unidad', 5400, 11990, 2,  8, 'C-03','Andina Repuestos', null),
    ('SEN-ABS',     'Sensor ABS delantero',                  'frenos',     'Bosch',        'unidad',22000, 42990, 1,  2, 'C-04','Andina Repuestos', null),
    -- Suspensión y dirección
    ('AMO-TRA',     'Amortiguador trasero',                  'suspension', 'Monroe',       'unidad',26000, 44990, 2,  6, 'D-01','Andina Repuestos', null),
    ('BIE-SUS',     'Bieleta de suspensión',                 'suspension', 'Moog',         'unidad', 6900, 14990, 4, 10, 'D-02','Andina Repuestos', null),
    ('ROT-DIR',     'Rótula de dirección',                   'suspension', 'Moog',         'unidad', 9800, 19990, 3,  7, 'D-02','Andina Repuestos', null),
    ('TER-DIR',     'Terminal de dirección',                 'suspension', 'TRW',          'unidad', 8700, 17990, 3,  9, 'D-02','Andina Repuestos', null),
    ('BUJE-PAR',    'Buje de parrilla',                      'suspension', 'Sampel',       'unidad', 4500,  9990, 4, 14, 'D-03','Andina Repuestos', null),
    ('KIT-HOM',     'Kit homocinética lado rueda',           'suspension', 'GKN',          'kit',   28000, 49990, 1,  3, 'D-04','Andina Repuestos', null),
    ('ROD-TRA',     'Rodamiento de rueda trasero',           'suspension', 'SKF',          'unidad',12500, 22990, 2,  4, 'D-03','Andina Repuestos', null),
    -- Motor y encendido
    ('BUJ-IRI',     'Bujía de iridio',                       'motor',      'NGK',          'unidad', 7900, 14990, 8, 24, 'E-02','Andina Repuestos', 'ILKAR7B11'),
    ('BOB-ENC',     'Bobina de encendido',                   'motor',      'Bosch',        'unidad',24000, 44990, 2,  4, 'E-02','Andina Repuestos', null),
    ('COR-ALT',     'Correa de alternador poly-V',           'motor',      'Gates',        'unidad', 7800, 15990, 3,  9, 'E-01','Andina Repuestos', '6PK1200'),
    ('KIT-DIST',    'Kit distribución con bomba de agua',    'motor',      'Gates',        'kit',   89000,149990, 1,  2, 'E-01','Andina Repuestos', null),
    ('BOM-AGUA',    'Bomba de agua',                         'motor',      'GMB',          'unidad',32000, 58990, 1,  3, 'E-03','Andina Repuestos', null),
    ('TERMO',       'Termostato con carcasa',                'motor',      'Wahler',       'unidad',14500, 27990, 2,  5, 'E-03','Andina Repuestos', null),
    ('EMP-TAPA',    'Empaquetadura tapa de válvulas',        'motor',      'Victor Reinz', 'unidad', 8900, 17990, 2,  6, 'E-03','Andina Repuestos', null),
    ('SOP-MOT',     'Soporte de motor',                      'motor',      'Corteco',      'unidad',19000, 36990, 2,  4, 'E-04','Andina Repuestos', null),
    ('SEN-OXI',     'Sensor de oxígeno',                     'motor',      'Bosch',        'unidad',38000, 69990, 1,  2, 'E-04','Andina Repuestos', null),
    ('RAD-AGUA',    'Radiador Hyundai Accent',               'motor',      'Nissens',      'unidad',69000,119990, 1,  1, 'E-05','Andina Repuestos', null),
    -- Eléctrico
    ('BAT-45AH',    'Batería 45 Ah',                         'electrico',  'Bosch',        'unidad',38000, 59990, 2,  5, 'F-01','Andina Repuestos', null),
    ('BAT-75AH',    'Batería 75 Ah',                         'electrico',  'Bosch',        'unidad',52000, 84990, 2,  2, 'F-01','Andina Repuestos', null),
    ('BAT-90AH',    'Batería 90 Ah diésel',                  'electrico',  'Varta',        'unidad',69000,109990, 1,  2, 'F-01','Andina Repuestos', null),
    ('AMP-H4',      'Ampolleta H4 halógena',                 'electrico',  'Philips',      'unidad', 3200,  6990, 6, 20, 'F-02','Andina Repuestos', null),
    ('AMP-H7',      'Ampolleta H7 halógena',                 'electrico',  'Philips',      'unidad', 3400,  7490, 6, 16, 'F-02','Andina Repuestos', null),
    ('AMP-LED-H4',  'Kit ampolletas LED H4',                 'electrico',  'Osram',        'kit',   18900, 34990, 2,  5, 'F-02','Andina Repuestos', null),
    ('FUS-SURT',    'Fusibles surtidos (caja 100)',          'electrico',  'Bosch',        'caja',   2900,  6990, 2,  8, 'F-03','Andina Repuestos', null),
    ('ALT-REAC',    'Alternador reacondicionado',            'electrico',  'Bosch',        'unidad',85000,149990, 1,  1, 'F-04','Andina Repuestos', null),
    ('MAR-REAC',    'Motor de partida reacondicionado',      'electrico',  'Valeo',        'unidad',72000,129990, 1,  1, 'F-04','Andina Repuestos', null),
    -- Neumáticos
    ('NEU-18565',   'Neumático 185/65 R15',                  'neumaticos', 'Bridgestone',  'unidad',38000, 64990, 4, 12, 'G-01','Neumáticos del Sur', null),
    ('NEU-19555',   'Neumático 195/55 R16',                  'neumaticos', 'Michelin',     'unidad',52000, 84990, 4,  8, 'G-01','Neumáticos del Sur', null),
    ('NEU-26570',   'Neumático 265/70 R16 AT',               'neumaticos', 'BFGoodrich',   'unidad',98000,159990, 2,  6, 'G-02','Neumáticos del Sur', null),
    ('VAL-NEU',     'Válvula de neumático',                  'neumaticos', 'Tech',         'unidad',  400,  1500,20, 80, 'G-03','Neumáticos del Sur', null),
    ('PAR-NEU',     'Parche reparación de neumático',        'neumaticos', 'Rema Tip Top', 'unidad',  900,  3990,10, 35, 'G-03','Neumáticos del Sur', null),
    -- Otros / accesorios
    ('ESC-TRA',     'Escobilla trasera',                     'otros',      'Bosch',        'unidad', 2900,  5990, 4, 10, 'H-01','Andina Repuestos', null),
    ('AROMA',       'Aromatizante de auto',                  'otros',      'Little Trees', 'unidad',  600,  1990,10, 40, 'H-02','Andina Repuestos', null),
    ('KIT-EMER',    'Kit de emergencia (triángulo + chaleco)','otros',     '3M',           'kit',    9900, 19990, 2,  6, 'H-02','Andina Repuestos', null),
    ('CER-AUTO',    'Cera para auto 500 ml',                 'otros',      'Meguiar''s',   'unidad', 6900, 13990, 2,  7, 'H-02','Andina Repuestos', null),
    ('SIL-JUN',     'Silicona para juntas alta temperatura', 'otros',      'Loctite',      'unidad', 4800,  9490, 3,  9, 'H-03','Andina Repuestos', null),
    ('ABR-PLA',     'Abrazaderas plásticas (bolsa 100)',     'otros',      '3M',           'bolsa',  1800,  4490, 3, 12, 'H-03','Andina Repuestos', null);

  insert into taller_repuestos (empresa_id, codigo, nombre, categoria, marca, unidad, precio_costo,
                                precio_venta, stock, stock_minimo, ubicacion, proveedor, codigo_oem)
  select eid, codigo, nombre, categoria, marca, unidad, costo, venta, 0, minimo, ubi, prov, oem from _np;
  insert into _fin select codigo, final from _np;

  update taller_repuestos set created_at = ((v_hoy - 96) + time '09:00') at time zone tz
   where empresa_id = eid;

  -- ── 3 · Clientes y vehículos nuevos ────────────────────────────
  update taller_clientes
     set created_at = now() - make_interval(days => 120 + floor(random() * 300)::int)
   where empresa_id = eid;

  for r in
    select * from (values
      (21456789, 'Camila Rojas Fuentes',       'persona', 'Av. Grecia 2350, Ñuñoa',            'Toyota',     'Corolla',  2019, 'Gris',   'KDTR21'),
      (19876543, 'Sebastián Muñoz Lagos',      'persona', 'Los Militares 4800, Las Condes',    'Hyundai',    'Tucson',   2020, 'Blanco', 'LBCX45'),
      (17654321, 'Valentina Soto Pérez',       'persona', 'Pedro de Valdivia 1550, Providencia','Kia',       'Morning',  2018, 'Rojo',   'JHGF82'),
      (16543210, 'Matías González Vera',       'persona', 'Vicuña Mackenna 7200, La Florida',  'Chevrolet',  'Spark',    2017, 'Azul',   'HKTZ19'),
      (18765432, 'Fernanda Díaz Castro',       'persona', 'Irarrázaval 3100, Ñuñoa',           'Suzuki',     'Swift',    2021, 'Blanco', 'PLRW63'),
      (15987654, 'Cristóbal Silva Araya',      'persona', 'Tobalaba 9800, Peñalolén',          'Mazda',      'CX-5',     2019, 'Negro',  'KXVB74'),
      (20123456, 'Javiera Morales Tapia',      'persona', 'Gran Avenida 5600, San Miguel',     'Nissan',     'Versa',    2020, 'Plata',  'LGDR28'),
      (14876543, 'Tomás Herrera Pinto',        'persona', 'Américo Vespucio 1200, Maipú',      'Toyota',     'Hilux',    2018, 'Blanco', 'JZPK51'),
      (19234567, 'Catalina Navarro Ríos',      'persona', 'Macul 4300, Macul',                 'Volkswagen', 'Polo',     2016, 'Rojo',   'GFXT37'),
      (13765432, 'Felipe Castillo Bustos',     'persona', 'Departamental 1900, La Florida',    'Peugeot',    '208',      2021, 'Gris',   'RBTL92'),
      (18234567, 'Daniela Vargas Olivares',    'persona', 'Quilín 3500, Peñalolén',            'Hyundai',    'Grand i10',2019, 'Celeste','KLSV56'),
      (16987654, 'Ignacio Fuentes Cáceres',    'persona', 'José Pedro Alessandri 900, Ñuñoa',  'Kia',        'Sportage', 2017, 'Gris',   'HYWD14'),
      (76543210, 'Distribuidora El Roble SpA', 'empresa', 'Camino Lo Boza 120, Pudahuel',      'Nissan',     'NP300',    2020, 'Blanco', 'LDSF83'),
      (15234567, 'Gonzalo Espinoza Mella',     'persona', 'Av. La Florida 9100, La Florida',   'Chevrolet',  'Sail',     2019, 'Negro',  'KFRT47'),
      (17123456, 'Antonia Reyes Sandoval',     'persona', 'Av. Ossa 1300, La Reina',           'Toyota',     'Yaris',    2022, 'Rojo',   'RTGH29'),
      (12876543, 'Rodrigo Pizarro Carrasco',   'persona', 'Santa Rosa 7700, La Granja',        'Ford',       'Ranger',   2019, 'Gris',   'KPWZ65')
    ) as x(rutnum, nombre, tipo, dir, marca, modelo, anio, color, pat)
  loop
    v_rut := r.rutnum::text || '-' || pg_temp.rut_dv(r.rutnum);
    insert into taller_clientes (empresa_id, rut, nombre, telefono, email, direccion, tipo, canal_pref, created_at)
    values (eid, v_rut, r.nombre,
            '+569' || (40000000 + floor(random() * 9999999))::int::text,
            lower(translate(split_part(r.nombre, ' ', 1) || '.' || split_part(r.nombre, ' ', 2),
                            'áéíóúñÁÉÍÓÚÑ', 'aeiounAEIOUN')) || '@correo.cl',
            r.dir, r.tipo, 'whatsapp',
            now() - make_interval(days => 100 + floor(random() * 400)::int))
    returning id into v_c;

    insert into taller_vehiculos (empresa_id, cliente_id, patente, marca, modelo, anio, color, kilometraje, created_at)
    values (eid, v_c, r.pat, r.marca, r.modelo, r.anio, r.color,
            ((2026 - r.anio) * 14000 + floor(random() * 9000))::int,
            (select created_at from taller_clientes where id = v_c));

    if r.tipo = 'empresa' then
      insert into taller_vehiculos (empresa_id, cliente_id, patente, marca, modelo, anio, color, kilometraje, created_at)
      values (eid, v_c, 'LDSF84', 'Nissan', 'NP300', 2020, 'Blanco', 61000,
              (select created_at from taller_clientes where id = v_c)),
             (eid, v_c, 'KTRB33', 'Hyundai', 'Porter', 2019, 'Blanco', 88000,
              (select created_at from taller_clientes where id = v_c));
    end if;
  end loop;

  update taller_vehiculos v set created_at = c.created_at + interval '10 minutes'
    from taller_clientes c
   where v.empresa_id = eid and v.cliente_id = c.id and v.created_at > c.created_at + interval '1 day';

  -- ── 4 · Plantillas de trabajo (OT) ─────────────────────────────
  drop table if exists _tpl;
  create temp table _tpl (id int, peso numeric, motivo text, diag text, trabajo text,
                          mo_desc text, horas numeric, partes text[], dias int, mec text);
  insert into _tpl values
    (1, 5.0, 'Mantención 10.000 km', 'Kilometraje de mantención. Niveles y filtros según pauta.',
        'Cambio de aceite y filtro, cambio de filtro de aire, revisión de niveles y frenos.',
        'Mantención preventiva', 1.0, array['ACEITE_MIN:4','FILTRO_ACEITE:1','FILTRO_AIRE:1'], 0, 'diego'),
    (2, 3.0, 'Mantención con aceite sintético', 'Pauta de fabricante con aceite sintético.',
        'Cambio de aceite sintético, filtro de aceite y filtro de polen. Revisión general.',
        'Mantención preventiva', 1.0, array['ACEITE_SINT:4','FILTRO_ACEITE:1','FIL-POL:1'], 0, 'diego'),
    (3, 2.0, 'Mantención mayor', 'Pauta mayor: filtros, bujías y aceite.',
        'Cambio de aceite, filtros de aceite, aire y combustible, bujías. Escaneo sin códigos.',
        'Mantención mayor', 2.5, array['ACEITE_SINT:4','FILTRO_ACEITE:1','FILTRO_AIRE:1','FILTRO_COMB:1','BUJIAS:1'], 1, 'diego'),
    (4, 3.0, 'Ruido al frenar', 'Pastillas delanteras bajo el mínimo.',
        'Cambio de pastillas delanteras y líquido de frenos. Prueba en ruta OK.',
        'Frenos delanteros', 1.5, array['PASTILLAS:1','LIQ-FRENO:1'], 0, 'diego'),
    (5, 1.2, 'Freno de mano no sujeta', 'Pastillas traseras gastadas.',
        'Cambio de pastillas traseras y regulación de freno de mano.',
        'Frenos traseros', 1.5, array['PAS-TRA:1','LIQ-FRENO:1'], 0, 'diego'),
    (6, 1.0, 'Vibración al frenar', 'Discos delanteros con alabeo y pastillas gastadas.',
        'Cambio de discos y pastillas delanteras, purga de frenos.',
        'Discos y pastillas', 2.0, array['DIS-DEL:1','PASTILLAS:1','LIQ-FRENO:1'], 1, 'diego'),
    (7, 2.0, 'Ruido en suspensión', 'Bieletas y terminales con juego.',
        'Cambio de bieletas y terminales de dirección. Alineación recomendada.',
        'Suspensión delantera', 2.5, array['BIE-SUS:2','TER-DIR:2'], 1, 'pato'),
    (8, 1.0, 'Auto se va hacia un lado', 'Rótulas con juego.',
        'Cambio de rótulas de dirección.', 'Tren delantero', 2.0, array['ROT-DIR:2'], 1, 'pato'),
    (9, 1.2, 'Rebota mucho en lomos', 'Amortiguadores traseros sin carga.',
        'Cambio de amortiguadores traseros.', 'Amortiguadores', 2.0, array['AMO-TRA:2'], 1, 'pato'),
    (10, 2.0, 'No enciende', 'Batería sin capacidad de arranque (test 38%).',
        'Cambio de batería y prueba de carga del alternador.', 'Cambio de batería', 0.5, array['BATERIA:1'], 0, 'pato'),
    (11, 1.0, 'Motor tironea', 'Bobina del cilindro 2 con falla intermitente.',
        'Cambio de bobina y bujías. Borrado de códigos.', 'Sistema de encendido', 1.5, array['BOB-ENC:1','BUJIAS:1'], 0, 'pato'),
    (12, 1.8, 'Cambio de neumáticos', 'Neumáticos bajo el testigo de desgaste.',
        'Cambio de neumáticos, válvulas, balanceo.', 'Montaje y balanceo', 1.0, array['NEUMATICO:4','VAL-NEU:4'], 0, 'pato'),
    (13, 1.0, 'Temperatura sube en taco', 'Correa de alternador agrietada, refrigerante degradado.',
        'Cambio de correa de alternador y refrigerante.', 'Sistema de refrigeración', 1.5, array['COR-ALT:1','REF-ROJO:1'], 0, 'diego'),
    (14, 0.5, 'Cambio de distribución', 'Kilometraje de cambio de distribución.',
        'Cambio de kit de distribución con bomba de agua.', 'Distribución', 4.0, array['KIT-DIST:1','REF-ROJO:1'], 2, 'diego'),
    (15, 0.4, 'Embrague patina', 'Disco de embrague al límite.',
        'Cambio de kit de embrague completo.', 'Embrague', 5.0, array['KIT-EMB:1'], 2, 'diego'),
    (16, 0.6, 'Golpe en suspensión delantera', 'Amortiguadores delanteros con fuga.',
        'Cambio de amortiguadores delanteros.', 'Amortiguadores', 2.0, array['AMO-DEL:2'], 1, 'pato'),
    (17, 0.6, 'Fuga de aceite', 'Empaquetadura de tapa de válvulas filtrando.',
        'Cambio de empaquetadura de tapa de válvulas y limpieza de motor.', 'Motor', 1.5, array['EMP-TAPA:1','SIL-JUN:1'], 1, 'diego'),
    (18, 1.0, 'Luces no funcionan', 'Ampolletas quemadas y fusible cortado.',
        'Cambio de ampolletas delanteras y fusibles.', 'Sistema eléctrico', 0.5, array['LUCES:2','FUS-SURT:1'], 0, 'pato'),
    (19, 0.6, 'Ruido en rueda delantera', 'Rodamiento delantero con juego.',
        'Cambio de rodamiento de rueda delantero.', 'Rodamientos', 1.5, array['ROD-DEL:1'], 0, 'pato');

  -- ── 5 · OT entregadas en los últimos 90 días ───────────────────
  drop table if exists _mv;
  create temp table _mv (mov_id uuid, orden_id uuid, venta_id uuid);

  for d in reverse 90..1 loop
    v_dia := v_hoy - d;
    continue when extract(isodow from v_dia) = 7;
    v_rate := case when d <= 30 then 0.85 when d <= 60 then 0.65 else 0.55 end;
    if extract(isodow from v_dia) = 6 then v_rate := v_rate * 0.5; end if;
    n := (random() < v_rate * 0.75)::int + (random() < v_rate * 0.25)::int + (random() < v_rate * 0.15)::int;

    for k in 1..n loop
      select v.*, c.tipo as cli_tipo into v_veh
        from taller_vehiculos v join taller_clientes c on c.id = v.cliente_id
       where v.empresa_id = eid and v.activo and v.patente <> 'CYBX30'
       order by -ln(random()) / (case when c.tipo = 'empresa' then 2.5 else 1 end)
       limit 1;
      select * into t from _tpl order by -ln(random()) / peso limit 1;

      v_diesel := v_veh.modelo in ('NP300', 'Ranger', 'Hilux', 'Porter');
      v_chico  := v_veh.marca in ('Suzuki', 'Chevrolet', 'Volkswagen', 'MG', 'Peugeot')
                  or v_veh.modelo in ('Morning', 'Grand i10', 'Rio', 'Accent', 'Yaris', 'Versa');
      v_mec := case when t.mec = 'diego' then e_diego else e_pato end;
      if random() < 0.2 then v_mec := case when v_mec = e_diego then e_pato else e_diego end; end if;

      v_ing := (v_dia + time '08:30' + random() * interval '3 hours 30 minutes') at time zone tz;
      v_ent := ((least(v_dia + floor(random() * (t.dias + 1))::int, v_hoy - 1))
                + time '16:00' + random() * interval '2 hours 45 minutes') at time zone tz;
      if v_ent <= v_ing then v_ent := v_ing + interval '6 hours'; end if;

      v_num := v_num + 1;
      insert into taller_ordenes (empresa_id, numero, vehiculo_id, cliente_id, estado, kilometraje_ingreso,
                                  motivo_ingreso, diagnostico, trabajos_realizados, fecha_ingreso,
                                  fecha_entrega, usuario_creacion, created_at, mecanico_id)
      values (eid, v_num, v_veh.id, v_veh.cliente_id, 'entregada',
              greatest(coalesce(v_veh.kilometraje, 0), 20000) - floor(random() * 4000)::int,
              t.motivo, t.diag, t.trabajo, v_ing, v_ent, '18444555-6', v_ing, v_mec)
      returning id into v_ot;

      -- Historial de estados (el trigger dejó solo "entregada" con la hora actual)
      update taller_ot_estado_historial
         set ts = v_ent, estado_anterior = 'trabajo_terminado', usuario_rut = '18444555-6'
       where orden_id = v_ot;
      insert into taller_ot_estado_historial (empresa_id, orden_id, estado_anterior, estado_nuevo, usuario_rut, origen, ts)
      values (eid, v_ot, null,                 'recepcion',         '18444555-6', 'sistema', v_ing),
             (eid, v_ot, 'recepcion',          'diagnostico',       '15111222-3', 'sistema', v_ing + interval '25 minutes'),
             (eid, v_ot, 'diagnostico',        'aprobada',          '15111222-3', 'sistema', v_ing + interval '70 minutes'),
             (eid, v_ot, 'aprobada',           'reparacion',        '15111222-3', 'sistema', v_ing + interval '95 minutes'),
             (eid, v_ot, 'reparacion',         'trabajo_terminado', '15111222-3', 'sistema', v_ent - interval '50 minutes');

      -- Mano de obra
      insert into taller_ordenes_items (empresa_id, orden_id, tipo, descripcion, cantidad, precio_unitario,
                                        subtotal, created_at, origen, empleado_id, costo_unitario)
      values (eid, v_ot, 'mano_obra', 'Mano de obra — ' || t.mo_desc, t.horas, 15000,
              round(t.horas * 15000), v_ing + interval '70 minutes', 'taller', v_mec, 7000);

      -- Repuestos
      foreach v_tok in array t.partes loop
        v_cod  := split_part(v_tok, ':', 1);
        v_cant := split_part(v_tok, ':', 2)::numeric;
        v_cod := case v_cod
          when 'ACEITE_MIN'    then case when v_diesel then 'ACE-15W40-4L' else 'ACE-10W40' end
          when 'ACEITE_SINT'   then case when v_veh.marca in ('Toyota', 'Mazda') and not v_diesel then 'ACE-0W20'
                                         when v_diesel then 'ACE-15W40-4L'
                                         when random() < 0.25 then 'ACE-5W30' else 'ACE-5W40' end
          when 'FILTRO_ACEITE' then case when v_veh.marca in ('Hyundai', 'Kia') then 'FIL-ACE-HYU'
                                         when v_veh.marca = 'Toyota' then 'FIL-ACE-TOY'
                                         when v_veh.marca = 'Nissan' then 'FIL-ACE-NIS' else 'FIL-001' end
          when 'FILTRO_AIRE'   then case when v_veh.modelo = 'Accent' then 'FIL-AIRE-HYU' else 'FIL-AIRE-01' end
          when 'FILTRO_COMB'   then case when v_diesel then 'FIL-COMB-DIE' else 'FIL-COMB-01' end
          when 'PASTILLAS'     then case when v_veh.marca in ('Hyundai', 'Kia') then 'PAS-DEL-HYU'
                                         when v_veh.marca = 'Toyota' then 'PAS-DEL-TOY'
                                         when v_veh.modelo = 'NP300' then 'PAS-DEL-NP3' else 'PAS-DEL' end
          when 'BATERIA'       then case when v_diesel then 'BAT-75AH' when v_chico then 'BAT-45AH' else 'BAT-60AH' end
          when 'BUJIAS'        then case when v_diesel then null
                                         when v_veh.marca in ('Toyota', 'Mazda', 'Hyundai', 'Kia') then 'BUJ-IRI'
                                         else 'BUJ-4' end
          when 'NEUMATICO'     then case when v_diesel then 'NEU-26570' when v_chico then 'NEU-17565'
                                         when v_veh.modelo in ('3', 'CX-5', 'Corolla') then 'NEU-19555'
                                         else 'NEU-18565' end
          when 'LUCES'         then case when random() < 0.6 then 'AMP-H4' else 'AMP-H7' end
          else v_cod end;
        continue when v_cod is null;
        if v_cod = 'ACE-15W40-4L' then v_cant := 2; end if;           -- 2 bidones de 4 L
        if v_cod = 'BUJ-IRI' then v_cant := 4; end if;                 -- 4 bujías sueltas
        if v_cod = 'ACE-0W20' or v_cod = 'ACE-5W40' or v_cod = 'ACE-5W30' or v_cod = 'ACE-10W40' then
          v_cant := 4 + (random() < 0.3)::int;                         -- 4 a 5 litros
        end if;
        if v_cod = 'NEU-17565' or (v_cod like 'NEU-%' and random() < 0.4) then v_cant := 2; end if;
        if t.id = 12 and v_tok like 'VAL-NEU%' then v_cant := 4; end if;

        select * into v_rep from taller_repuestos where empresa_id = eid and codigo = v_cod;
        continue when not found;

        v_ts := v_ing + interval '75 minutes';
        insert into taller_ordenes_items (empresa_id, orden_id, tipo, articulo_codigo, descripcion, cantidad,
                                          precio_unitario, subtotal, created_at, origen, costo_unitario)
        values (eid, v_ot, 'repuesto', v_cod, v_rep.nombre, v_cant, v_rep.precio_venta,
                round(v_cant * v_rep.precio_venta), v_ts, 'taller', v_rep.precio_costo);

        insert into taller_movimientos_stock (empresa_id, repuesto_id, codigo, tipo, motivo, cantidad,
                                              costo_unitario, referencia, usuario_rut, created_at)
        values (eid, v_rep.id, v_cod, 'salida', 'orden_trabajo', v_cant, v_rep.precio_costo,
                'OT ' || v_num, '15111222-3', v_ts)
        returning id into v_mov;
        insert into _mv values (v_mov, v_ot, null);
      end loop;

      -- Pago al entregar (sin caja: las cajas de esos días no existen en el demo)
      select total into v_tot from taller_ordenes where id = v_ot;
      v_medio := case when random() < 0.40 then 'debito' when random() < 0.55 then 'transferencia'
                      when random() < 0.6 then 'credito' else 'efectivo' end;
      if v_tot > 0 then
        insert into taller_movimientos_caja (empresa_id, caja_id, tipo, motivo, medio_pago, monto, orden_id,
                                             cliente_id, referencia, descripcion, usuario_rut, created_at)
        values (eid, null, 'ingreso', 'orden_trabajo', v_medio, v_tot, v_ot, v_veh.cliente_id,
                'OT ' || v_num, 'Pago OT', '18444555-6', v_ent);
      end if;

      update taller_vehiculos set kilometraje = greatest(coalesce(kilometraje, 0), 20000) + 200
       where id = v_veh.id;
    end loop;
  end loop;

  -- ── 6 · Ventas de mostrador (90 días + hoy) ────────────────────
  drop table if exists _w;
  create temp table _w (codigo text, w_rec numeric, w_old numeric, qmin int, qmax int);
  insert into _w values
    ('LIQ-LIMP', 8, 8, 1, 2), ('AMP-H4', 5, 5, 1, 2), ('AMP-H7', 4, 4, 1, 2), ('ESC-DEL', 4, 4, 1, 1),
    ('ESC-TRA', 3, 3, 1, 1), ('ACE-10W40', 6, 6, 1, 4), ('ACE-5W40', 4, 3, 1, 4), ('ACE-0W20', 2, 2, 1, 4),
    ('ACE-15W40-4L', 3, 3, 1, 1), ('FIL-001', 4, 4, 1, 1), ('FIL-AIRE-01', 3, 3, 1, 1), ('FIL-POL', 2, 2, 1, 1),
    ('ADI-INY', 4, 3, 1, 2), ('VAL-NEU', 2, 2, 2, 4), ('PAR-NEU', 4, 3, 1, 3), ('FUS-SURT', 2, 2, 1, 1),
    ('LIQ-FRENO', 3, 3, 1, 2), ('REF-VERDE', 3, 3, 1, 2), ('REF-ROJO', 2, 2, 1, 1), ('BUJ-IRI', 2, 2, 4, 4),
    ('BUJ-4', 2, 2, 1, 1), ('BAT-45AH', 1, 1, 1, 1), ('BAT-60AH', 1, 1, 1, 1), ('SIL-JUN', 2, 2, 1, 1),
    ('ABR-PLA', 2, 2, 1, 1), ('COR-ALT', 1, 1, 1, 1), ('BIE-SUS', 1, 1, 2, 2), ('NEU-18565', 1, 1, 2, 4),
    ('ACE-ATF', 1, 1, 1, 4), ('FIL-ACE-TOY', 1, 1, 1, 1), ('FIL-ACE-HYU', 1, 1, 1, 1),
    -- Solo se vendieron hace más de 30 días (indicador "sin ventas en 30 días")
    ('ACE-80W90', 0, 2.5, 1, 2), ('LIQ-DIR', 0, 2.5, 1, 1), ('ZAP-TRA', 0, 1.5, 1, 1), ('DIS-TRA', 0, 1.5, 1, 1),
    ('FLE-FRENO', 0, 1.5, 1, 2), ('BUJE-PAR', 0, 2, 2, 4), ('ROD-TRA', 0, 1.5, 1, 1), ('TERMO', 0, 1.5, 1, 1),
    ('SEN-OXI', 0, 1.2, 1, 1), ('BAT-90AH', 0, 1.2, 1, 1), ('CER-AUTO', 0, 2, 1, 1);

  for d in reverse 89..0 loop
    v_dia := v_hoy - d;
    continue when extract(isodow from v_dia) = 7;
    v_rate := case when d <= 30 then 2.1 when d <= 60 then 1.6 else 1.3 end;
    if extract(isodow from v_dia) = 6 then v_rate := v_rate * 0.6; end if;
    n := floor(random() * (2 * v_rate + 1))::int;
    if d = 0 then n := 3; end if;

    for k in 1..n loop
      if d = 0 then
        v_ts := (v_dia + time '09:05' + (k - 1) * interval '24 minutes' + random() * interval '15 minutes') at time zone tz;
      else
        v_ts := (v_dia + time '09:00' + random() * interval '9 hours 30 minutes') at time zone tz;
      end if;
      v_cli := case when random() < 0.3 then
                 (select id from taller_clientes where empresa_id = eid and activo order by random() limit 1)
               end;
      v_medio := case when random() < 0.35 then 'efectivo' when random() < 0.6 then 'debito'
                      when random() < 0.6 then 'transferencia' else 'credito' end;
      v_vnum := v_vnum + 1;
      insert into taller_ventas (empresa_id, numero, cliente_id, caja_id, estado, medio_pago, descuento,
                                 usuario_rut, usuario_creacion, vendedor_id, created_at)
      values (eid, v_vnum, v_cli, case when d = 0 then caja1 end, 'pagada', v_medio, 0,
              case when random() < 0.75 then '18444555-6' else '15111222-3' end, null,
              e_camila, v_ts)
      returning id into v_venta;

      v_tot := 0;
      v_usados := array[]::text[];
      for j in 1..(1 + (random() < 0.35)::int + (random() < 0.12)::int) loop
        select w.*, p.id as rid, p.nombre, p.precio_venta, p.precio_costo into r
          from _w w join taller_repuestos p on p.empresa_id = eid and p.codigo = w.codigo
         where (case when d <= 30 then w.w_rec else w.w_old end) > 0
           and not (w.codigo = any (v_usados))
         order by -ln(random()) / (case when d <= 30 then w.w_rec else w.w_old end)
         limit 1;
        v_usados := v_usados || r.codigo;
        v_cant := r.qmin + floor(random() * (r.qmax - r.qmin + 1));

        insert into taller_ventas_items (empresa_id, venta_id, articulo_codigo, descripcion, cantidad,
                                         precio_unitario, subtotal, costo_unitario)
        values (eid, v_venta, r.codigo, r.nombre, v_cant, r.precio_venta,
                round(v_cant * r.precio_venta), r.precio_costo);
        v_tot := v_tot + round(v_cant * r.precio_venta);

        insert into taller_movimientos_stock (empresa_id, repuesto_id, codigo, tipo, motivo, cantidad,
                                              costo_unitario, referencia, usuario_rut, created_at)
        values (eid, r.rid, r.codigo, 'salida', 'venta', v_cant, r.precio_costo,
                'Venta ' || v_vnum, '18444555-6', v_ts)
        returning id into v_mov;
        insert into _mv values (v_mov, null, v_venta);
      end loop;

      update taller_ventas set total = v_tot, neto = round(v_tot / 1.19), iva = v_tot - round(v_tot / 1.19)
       where id = v_venta;
      insert into taller_movimientos_caja (empresa_id, caja_id, tipo, motivo, medio_pago, monto, venta_id,
                                           cliente_id, referencia, descripcion, usuario_rut, created_at)
      values (eid, case when d = 0 then caja1 end, 'ingreso', 'venta', v_medio, v_tot, v_venta, v_cli,
              'Venta ' || v_vnum, 'Venta de mostrador', '18444555-6', v_ts);
    end loop;
  end loop;

  -- ── 7 · Renumerar OT y ventas en orden cronológico ─────────────
  drop table if exists _mo;
  create temp table _mo as
    select id, numero as old, row_number() over (order by fecha_ingreso, created_at, numero)::int as new
      from taller_ordenes where empresa_id = eid;
  update taller_ordenes set numero = numero + 1000000 where empresa_id = eid;
  update taller_ordenes o set numero = m.new from _mo m where o.id = m.id;
  update taller_movimientos_stock s set referencia = 'OT ' || m.new
    from _mo m where s.empresa_id = eid and s.referencia = 'OT ' || m.old;
  update taller_movimientos_caja mc set referencia = 'OT ' || o.numero, descripcion = 'Pago OT N° ' || o.numero
    from taller_ordenes o where mc.empresa_id = eid and mc.orden_id = o.id;

  drop table if exists _mvta;
  create temp table _mvta as
    select id, numero as old, row_number() over (order by created_at, numero)::int as new
      from taller_ventas where empresa_id = eid;
  update taller_ventas set numero = numero + 1000000 where empresa_id = eid;
  update taller_ventas v set numero = m.new from _mvta m where v.id = m.id;
  update taller_movimientos_stock s set referencia = 'Venta ' || m.new
    from _mvta m where s.empresa_id = eid and s.referencia = 'Venta ' || m.old;
  update taller_movimientos_caja mc set referencia = 'Venta ' || v.numero,
                                        descripcion = 'Venta de mostrador N° ' || v.numero
    from taller_ventas v where mc.empresa_id = eid and mc.venta_id = v.id;

  update taller_correlativos set ultimo = (select max(numero) from taller_ordenes where empresa_id = eid)
   where empresa_id = eid and tipo = 'orden';
  update taller_correlativos set ultimo = (select max(numero) from taller_ventas where empresa_id = eid)
   where empresa_id = eid and tipo = 'venta';

  -- ── 8 · Kardex: carga inicial + saldos corridos ────────────────
  insert into taller_movimientos_stock (empresa_id, repuesto_id, codigo, tipo, motivo, cantidad,
                                        costo_unitario, referencia, observacion, usuario_rut, created_at)
  select eid, p.id, p.codigo, 'entrada', 'compra', q.qty, p.precio_costo, 'Carga inicial',
         'Inventario inicial del taller', '15111222-3', ((v_hoy - 95) + time '09:00') at time zone tz
    from taller_repuestos p
    join _fin f on f.codigo = p.codigo
    cross join lateral (
      select f.final + coalesce(sum(case when m.tipo = 'salida' then m.cantidad
                                         when m.tipo = 'entrada' then -m.cantidad else 0 end), 0) as qty
        from taller_movimientos_stock m
       where m.empresa_id = eid and m.codigo = p.codigo) q
   where p.empresa_id = eid and q.qty > 0;

  update taller_movimientos_stock s
     set stock_anterior = x.run - x.delta, stock_resultante = x.run
    from (select id,
                 case when tipo = 'entrada' then cantidad when tipo = 'salida' then -cantidad else 0 end as delta,
                 sum(case when tipo = 'entrada' then cantidad when tipo = 'salida' then -cantidad else 0 end)
                   over (partition by codigo order by created_at, id) as run
            from taller_movimientos_stock where empresa_id = eid) x
   where s.id = x.id;

  update taller_repuestos p set stock = f.final
    from _fin f where p.empresa_id = eid and p.codigo = f.codigo;

  raise notice 'sql/51 OK: % productos, % OT, % ventas',
    (select count(*) from taller_repuestos where empresa_id = eid),
    (select count(*) from taller_ordenes where empresa_id = eid),
    (select count(*) from taller_ventas where empresa_id = eid);
end $$;

-- ── 9 · Ajuste: algunas ventas recientes de productos que quedaron sin
--        movimiento por azar (así "sin ventas en 30 días" muestra solo los
--        lentos de verdad). Guard: si NEU-19555 ya tiene ventas, no hace nada.
do $$
declare
  eid   constant uuid := '182f1cda-ea50-41eb-a01e-df49b869ef92';
  tz    constant text := 'America/Santiago';
  v_hoy date := (now() at time zone 'America/Santiago')::date;
  r     record;
  p     record;
  v_ts  timestamptz;
  v_id  uuid;
  v_tot numeric;
  v_med text;
  v_num int := 200000;
begin
  if exists (select 1 from taller_ventas_items where empresa_id = eid and articulo_codigo = 'NEU-19555') then
    raise notice 'ajuste sql/51 ya aplicado'; return;
  end if;
  perform setseed(0.52);

  for r in select * from (values
      ('NEU-19555', 4), ('NEU-17565', 2), ('PAS-DEL-TOY', 1), ('FIL-COMB-01', 1), ('FIL-COMB-01', 1),
      ('FIL-POL', 1), ('FIL-POL', 2), ('ROT-DIR', 2), ('FIL-AIRE-HYU', 1), ('EMP-TAPA', 1),
      ('ROD-DEL', 1), ('PAS-DEL-NP3', 1), ('TERMO', 1), ('AROMA', 2), ('AROMA', 1), ('AROMA', 1),
      ('KIT-EMER', 1), ('FIL-POL-CARB', 1)) as x(cod, cant)
  loop
    select * into p from taller_repuestos where empresa_id = eid and codigo = r.cod;
    continue when not found or p.stock < r.cant;
    v_ts := ((v_hoy - (1 + floor(random() * 26))::int) + time '09:30' + random() * interval '8 hours') at time zone tz;
    if extract(isodow from (v_ts at time zone tz)) = 7 then v_ts := v_ts - interval '1 day'; end if;
    v_med := case when random() < 0.5 then 'debito' when random() < 0.5 then 'efectivo' else 'transferencia' end;
    v_tot := round(r.cant * p.precio_venta);
    v_num := v_num + 1;

    insert into taller_ventas (empresa_id, numero, estado, medio_pago, descuento, usuario_rut, vendedor_id,
                               total, neto, iva, created_at)
    values (eid, v_num, 'pagada', v_med, 0, '18444555-6',
            (select id from taller_empleados where empresa_id = eid and rut = '18444555-6'),
            v_tot, round(v_tot / 1.19), v_tot - round(v_tot / 1.19), v_ts)
    returning id into v_id;
    insert into taller_ventas_items (empresa_id, venta_id, articulo_codigo, descripcion, cantidad,
                                     precio_unitario, subtotal, costo_unitario)
    values (eid, v_id, p.codigo, p.nombre, r.cant, p.precio_venta, v_tot, p.precio_costo);
    insert into taller_movimientos_stock (empresa_id, repuesto_id, codigo, tipo, motivo, cantidad,
                                          costo_unitario, referencia, usuario_rut, created_at)
    values (eid, p.id, p.codigo, 'salida', 'venta', r.cant, p.precio_costo, 'Venta ' || v_num, '18444555-6', v_ts);
    insert into taller_movimientos_caja (empresa_id, tipo, motivo, medio_pago, monto, venta_id,
                                         referencia, descripcion, usuario_rut, created_at)
    values (eid, 'ingreso', 'venta', v_med, v_tot, v_id, 'Venta ' || v_num, 'Venta de mostrador', '18444555-6', v_ts);
    update taller_repuestos set stock = stock - r.cant where id = p.id;
  end loop;

  -- Renumerar ventas por fecha y rehacer referencias
  drop table if exists _mvta;
  create temp table _mvta as
    select id, numero as old, row_number() over (order by created_at, numero)::int as new
      from taller_ventas where empresa_id = eid;
  update taller_ventas set numero = numero + 1000000 where empresa_id = eid;
  update taller_ventas v set numero = m.new from _mvta m where v.id = m.id;
  update taller_movimientos_stock s set referencia = 'Venta ' || m.new
    from _mvta m where s.empresa_id = eid and s.referencia = 'Venta ' || m.old;
  update taller_movimientos_caja mc set referencia = 'Venta ' || v.numero,
                                        descripcion = 'Venta de mostrador N° ' || v.numero
    from taller_ventas v where mc.empresa_id = eid and mc.venta_id = v.id;
  update taller_correlativos set ultimo = (select max(numero) from taller_ventas where empresa_id = eid)
   where empresa_id = eid and tipo = 'venta';

  -- Saldos corridos del kardex
  update taller_movimientos_stock s
     set stock_anterior = x.run - x.delta, stock_resultante = x.run
    from (select id,
                 case when tipo = 'entrada' then cantidad when tipo = 'salida' then -cantidad else 0 end as delta,
                 sum(case when tipo = 'entrada' then cantidad when tipo = 'salida' then -cantidad else 0 end)
                   over (partition by codigo order by created_at, id) as run
            from taller_movimientos_stock where empresa_id = eid) x
   where s.id = x.id;
end $$;
