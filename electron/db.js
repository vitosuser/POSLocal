'use strict'

const path = require('path')
const fs = require('fs')
const { DatabaseSync } = require('node:sqlite')

const MIGRATIONS = [
  // ---- v1: esquema inicial ----
  `
  CREATE TABLE IF NOT EXISTS productos (
    codigo_barras   TEXT PRIMARY KEY,
    nombre          TEXT NOT NULL,
    categoria       TEXT NOT NULL DEFAULT '',
    precio          INTEGER NOT NULL DEFAULT 0,      -- centavos
    costo           INTEGER NOT NULL DEFAULT 0,      -- centavos
    stock           REAL NOT NULL DEFAULT 0,
    stock_minimo    REAL NOT NULL DEFAULT 0,
    activo          INTEGER NOT NULL DEFAULT 1,
    creado_en       TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    actualizado_en  TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  );

  CREATE TABLE IF NOT EXISTS ventas (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    fecha_hora    TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    subtotal      INTEGER NOT NULL DEFAULT 0,        -- centavos
    descuento     INTEGER NOT NULL DEFAULT 0,        -- centavos
    total         INTEGER NOT NULL DEFAULT 0,        -- centavos
    metodo_pago   TEXT NOT NULL DEFAULT '',
    recibido      INTEGER NOT NULL DEFAULT 0,        -- centavos
    cambio        INTEGER NOT NULL DEFAULT 0,        -- centavos
    estado        TEXT NOT NULL DEFAULT 'completada',-- 'completada' | 'anulada'
    operador      TEXT NOT NULL DEFAULT ''
  );

  CREATE TABLE IF NOT EXISTS ventas_items (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    venta_id        INTEGER NOT NULL REFERENCES ventas(id) ON DELETE CASCADE,
    codigo_barras   TEXT NOT NULL,
    nombre          TEXT NOT NULL,
    cantidad        REAL NOT NULL,
    precio_unitario INTEGER NOT NULL,                -- centavos (snapshot)
    costo_unitario  INTEGER NOT NULL DEFAULT 0,      -- centavos (snapshot)
    total_linea     INTEGER NOT NULL                 -- centavos
  );

  CREATE INDEX IF NOT EXISTS idx_ventas_fecha ON ventas(fecha_hora);
  CREATE INDEX IF NOT EXISTS idx_ventas_items_venta ON ventas_items(venta_id);

  CREATE TABLE IF NOT EXISTS stock_movimientos (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    codigo_barras   TEXT NOT NULL,
    tipo            TEXT NOT NULL,                   -- 'venta' | 'anulacion' | 'compra' | 'ajuste'
    cantidad        REAL NOT NULL,
    stock_resultante REAL NOT NULL,
    nota            TEXT NOT NULL DEFAULT '',
    fecha           TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  );

  CREATE INDEX IF NOT EXISTS idx_stock_mov_codigo ON stock_movimientos(codigo_barras);

  CREATE TABLE IF NOT EXISTS settings (
    clave TEXT PRIMARY KEY,
    valor TEXT NOT NULL
  );
  `,
  // ---- v2: marca del producto (para reportes) ----
  `ALTER TABLE productos ADD COLUMN marca TEXT NOT NULL DEFAULT '';`,
  // ---- v3: fiadores + ventas a fiado ----
  `
  CREATE TABLE IF NOT EXISTS fiadores (
    dni             TEXT PRIMARY KEY,
    nombre          TEXT NOT NULL,
    nota            TEXT NOT NULL DEFAULT '',
    deuda           INTEGER NOT NULL DEFAULT 0,      -- centavos
    debe            INTEGER NOT NULL DEFAULT 0,      -- 1 = debe, 0 = no debe
    creado_en       TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    actualizado_en  TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  );
  ALTER TABLE ventas ADD COLUMN es_fiado INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE ventas ADD COLUMN fiador_dni TEXT NOT NULL DEFAULT '';
  ALTER TABLE ventas ADD COLUMN monto_fiado INTEGER NOT NULL DEFAULT 0;
  CREATE INDEX IF NOT EXISTS idx_ventas_fiado ON ventas(es_fiado);
  CREATE INDEX IF NOT EXISTS idx_ventas_fiador ON ventas(fiador_dni);
  `,
  // ---- v4: fiadores -> deudores + tabla de proveedores ----
  `
  CREATE TABLE IF NOT EXISTS deudores (
    dni             TEXT PRIMARY KEY,
    nombre          TEXT NOT NULL,
    nota            TEXT NOT NULL DEFAULT '',
    deuda           INTEGER NOT NULL DEFAULT 0,      -- centavos
    debe            INTEGER NOT NULL DEFAULT 0,      -- 1 = debe, 0 = no debe
    creado_en       TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    actualizado_en  TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  );
  INSERT OR IGNORE INTO deudores (dni, nombre, nota, deuda, debe, creado_en, actualizado_en)
    SELECT dni, nombre, nota, deuda, debe, creado_en, actualizado_en FROM fiadores;
  DROP TABLE fiadores;
  CREATE TABLE IF NOT EXISTS proveedores (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    nombre          TEXT NOT NULL,
    rubro           TEXT NOT NULL DEFAULT '',
    contacto        TEXT NOT NULL DEFAULT '',
    nota            TEXT NOT NULL DEFAULT '',
    creado_en       TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    actualizado_en  TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  );
  ALTER TABLE ventas ADD COLUMN deudor_dni TEXT NOT NULL DEFAULT '';
  UPDATE ventas SET deudor_dni = fiador_dni WHERE deudor_dni = '' OR deudor_dni IS NULL;
  CREATE INDEX IF NOT EXISTS idx_ventas_deudor ON ventas(deudor_dni);
  `,
  // ---- v5: compras/reposicion con facturas adjuntas (sin tocar stock) ----
  `
  CREATE TABLE IF NOT EXISTS compras (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    proveedor_id    INTEGER NOT NULL REFERENCES proveedores(id),
    fecha           TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    total           INTEGER NOT NULL DEFAULT 0,      -- centavos (calculado)
    nota            TEXT NOT NULL DEFAULT '',
    factura_archivo TEXT NOT NULL DEFAULT '',
    factura_nombre  TEXT NOT NULL DEFAULT '',
    factura_mime    TEXT NOT NULL DEFAULT '',
    creado_en       TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    actualizado_en  TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  );
  CREATE TABLE IF NOT EXISTS compras_items (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    compra_id       INTEGER NOT NULL REFERENCES compras(id) ON DELETE CASCADE,
    codigo_barras   TEXT NOT NULL,
    nombre          TEXT NOT NULL,                   -- snapshot
    cantidad        REAL NOT NULL,
    costo_unitario  INTEGER NOT NULL DEFAULT 0,      -- centavos (snapshot, no pisa el costo)
    total_linea     INTEGER NOT NULL                 -- centavos
  );
  CREATE INDEX IF NOT EXISTS idx_compras_fecha ON compras(fecha);
  CREATE INDEX IF NOT EXISTS idx_compras_proveedor ON compras(proveedor_id);
  CREATE INDEX IF NOT EXISTS idx_compras_items_compra ON compras_items(compra_id);
  `,
  // ---- v6: productos que se venden por peso (precio por kilo) ----
  `ALTER TABLE productos ADD COLUMN por_peso INTEGER NOT NULL DEFAULT 0;`,
  // ---- v7: productos que no llevan control de stock (sueltos, servicios) ----
  `ALTER TABLE productos ADD COLUMN controla_stock INTEGER NOT NULL DEFAULT 1;`,
  // ---- v8: lo que se busco en la venta y no se encontro (para cargarlo despues) ----
  `
  CREATE TABLE IF NOT EXISTS busquedas_sin_resultado (
    texto     TEXT PRIMARY KEY,                  -- normalizado (sin acentos, minusculas)
    veces     INTEGER NOT NULL DEFAULT 1,
    primera   TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    ultima    TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  );
  `,
  // ---- v9: compras que suman stock, datos de la factura y vinculos proveedor-producto ----
  `
  CREATE TABLE IF NOT EXISTS proveedor_productos (
    proveedor_id       INTEGER NOT NULL REFERENCES proveedores(id) ON DELETE CASCADE,
    clave              TEXT NOT NULL,             -- 'c:<codigo del proveedor>' o 'd:<descripcion normalizada>'
    descripcion        TEXT NOT NULL DEFAULT '',  -- como figura en la factura
    codigo_barras      TEXT NOT NULL,
    unidades_por_bulto REAL NOT NULL DEFAULT 1,
    actualizado_en     TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    PRIMARY KEY (proveedor_id, clave)
  );
  ALTER TABLE compras ADD COLUMN factura_total INTEGER NOT NULL DEFAULT 0;   -- centavos, segun la factura
  ALTER TABLE compras ADD COLUMN factura_numero TEXT NOT NULL DEFAULT '';
  ALTER TABLE compras ADD COLUMN stock_aplicado INTEGER NOT NULL DEFAULT 0;  -- 1 = sumo stock y actualizo costos
  ALTER TABLE compras_items ADD COLUMN costo_anterior INTEGER NOT NULL DEFAULT 0;
  `,
  // ---- v10: una compra puede tener varias hojas de factura ----
  `
  CREATE TABLE IF NOT EXISTS compras_archivos (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    compra_id  INTEGER NOT NULL REFERENCES compras(id) ON DELETE CASCADE,
    archivo    TEXT NOT NULL,                  -- ruta de la copia en la carpeta de facturas
    nombre     TEXT NOT NULL DEFAULT '',       -- nombre original
    mime       TEXT NOT NULL DEFAULT '',
    creado_en  TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  );
  CREATE INDEX IF NOT EXISTS idx_compras_archivos_compra ON compras_archivos(compra_id);
  INSERT INTO compras_archivos (compra_id, archivo, nombre, mime, creado_en)
    SELECT id, factura_archivo, factura_nombre, factura_mime, actualizado_en FROM compras WHERE factura_archivo <> '';
  UPDATE compras SET factura_archivo = '', factura_nombre = '', factura_mime = '' WHERE factura_archivo <> '';
  `
]

const SETTING_DEFAULTS = {
  // Negocio
  nombre_negocio: 'VitPos',
  direccion: '',
  telefono: '',
  pie_ticket: 'Gracias por su compra',
  simbolo_moneda: '$',
  // Venta
  metodo_pago_default: 'Efectivo',
  tema: 'claro',
  // Lectora de codigo de barras
  lect_tipo: 'teclado',           // 'teclado' | 'serie'
  lect_serie_puerto: '',
  lect_serie_baudrate: '9600',
  // Impresora termica
  imp_papel: 'desactivada',       // 'desactivada' | 'red' | 'serie' | 'sistema'
  imp_tipo_conexion: 'red',
  imp_ip: '',
  imp_puerto_red: '9100',
  imp_serie_puerto: '',
  imp_serie_baudrate: '9600',
  imp_ancho: '58',                // 58 | 80 mm
  // Backup
  backup_activado: '0',
  backup_carpeta: '',
  backup_frecuencia: 'cierre',    // 'cierre' | 'diario' | 'manual'
  backup_hora: '20:00',
  backup_ultimo: '',
  backup_ultimo_archivo: '',
  // Facturas de compra (reposicion)
  facturas_carpeta: '',
  // Lectura de facturas con IA (API de Claude)
  ia_api_key: '',                   // cifrada con safeStorage cuando el sistema lo permite
  ia_modelo: 'claude-haiku-5-5',
  margen_default: '40',             // % de ganancia sugerido para productos nuevos sin referencia
  // Privacidad en el mostrador
  ocultar_totales: '0',             // '1' = oculta ventas/total del dia
  resumen_dia_abierto: '0',         // '1' = muestra el panel de estadisticas del dia
  // Atajos de teclado (JSON id->combo; '' = sin asignar)
  atajos: ''
}

function openDb (dataDir) {
  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true })
  }
  const db = new DatabaseSync(path.join(dataDir, 'vitpos.db'))
  db.vitposPath = path.join(dataDir, 'vitpos.db')
  db.exec('PRAGMA journal_mode = WAL')
  db.exec('PRAGMA foreign_keys = ON')
  db.exec('PRAGMA busy_timeout = 5000')
  migrar(db)
  sembrarDefaults(db)
  return db
}

function migrar (db) {
  let version = Number(db.prepare('PRAGMA user_version').get().user_version || 0)
  while (version < MIGRATIONS.length) {
    db.exec('BEGIN')
    try {
      db.exec(MIGRATIONS[version])
      version = version + 1
      db.exec(`PRAGMA user_version = ${version}`)
      db.exec('COMMIT')
    } catch (e) {
      db.exec('ROLLBACK')
      // migraciones idempotentes: si la columna ya existe, avanzar igual
      if (/duplicate column name/i.test(e.message || '')) {
        version = version + 1
        db.exec(`PRAGMA user_version = ${version}`)
        continue
      }
      throw e
    }
  }
}

function sembrarDefaults (db) {
  const stmt = db.prepare('INSERT OR IGNORE INTO settings (clave, valor) VALUES (?, ?)')
  for (const [clave, valor] of Object.entries(SETTING_DEFAULTS)) {
    stmt.run(clave, String(valor))
  }
}

function isoLocal (d = new Date()) {
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ` +
    `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

module.exports = { openDb, SETTING_DEFAULTS, isoLocal }