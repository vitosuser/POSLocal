'use strict'

// Lectura de facturas de compra con la API de Claude.
// Recibe la imagen/PDF de la factura y devuelve los renglones ya estructurados,
// con una sugerencia de a que producto del catalogo corresponde cada uno.
// Nada se guarda aca: el resultado se revisa en la pantalla de compra.

const MODELO_DEFECTO = 'claude-haiku-5-5'
const MODELOS = {
  'claude-haiku-5-5': 'Claude Haiku 5.5 (económico, recomendado)',
  'claude-sonnet-5-5': 'Claude Sonnet 5.5 (más preciso)',
  'claude-opus-5-5': 'Claude Opus 5.5 (el más preciso, más caro)'
}
const MAX_CATALOGO = 3000

const RENGLON = {
  type: 'object',
  additionalProperties: false,
  required: [
    'codigo_proveedor', 'descripcion', 'cantidad', 'precio_unitario', 'bonificacion_pct',
    'iva_pct', 'importe', 'codigo_barras', 'coincide_con', 'unidades_por_bulto',
    'nombre_sugerido', 'marca_sugerida', 'categoria_sugerida'
  ],
  properties: {
    codigo_proveedor: { type: 'string', description: 'Código o artículo del proveedor tal como figura; "" si no hay' },
    descripcion: { type: 'string', description: 'Descripción tal como figura en la factura' },
    cantidad: { type: 'number', description: 'Cantidad facturada (en la unidad de la factura: unidades, cajas, bultos)' },
    precio_unitario: { type: 'number', description: 'Precio unitario de la factura en pesos, sin aplicar bonificación' },
    bonificacion_pct: { type: 'number', description: 'Porcentaje de bonificación/descuento del renglón; 0 si no hay' },
    iva_pct: { type: 'number', description: 'Alícuota de IVA del renglón si figura (21, 10.5, 27); 0 si no figura' },
    importe: { type: 'number', description: 'Importe total del renglón tal como figura, en pesos' },
    codigo_barras: { type: 'string', description: 'Código de barras EAN si está impreso en el renglón; "" si no' },
    coincide_con: { type: 'string', description: 'Código del catálogo del negocio que corresponde a este renglón; "" si no estás seguro' },
    unidades_por_bulto: { type: 'number', description: 'Si el renglón es una caja/pack/bulto de N unidades que se venden sueltas, N; si no, 1' },
    nombre_sugerido: { type: 'string', description: 'Nombre claro para la góndola, sin abreviaturas (ej: "Galletitas Oreo 118 g")' },
    marca_sugerida: { type: 'string', description: 'Marca del producto; "" si no se deduce' },
    categoria_sugerida: { type: 'string', description: 'Una de las categorías existentes del negocio si alguna encaja; si no, una nueva corta' }
  }
}

const ESQUEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['es_factura', 'proveedor', 'numero', 'fecha', 'tipo', 'precios_incluyen_iva', 'total', 'renglones', 'observaciones'],
  properties: {
    es_factura: { type: 'boolean', description: 'false si la imagen no es una factura, remito o comprobante de compra legible' },
    proveedor: { type: 'string', description: 'Razón social del emisor' },
    numero: { type: 'string', description: 'Número de comprobante (ej: 0003-00012345); "" si no figura' },
    fecha: { type: 'string', description: 'Fecha del comprobante en formato AAAA-MM-DD; "" si no figura' },
    tipo: { type: 'string', description: 'Letra del comprobante: A, B, C, X o "" si no figura' },
    precios_incluyen_iva: { type: 'boolean', description: 'true si los precios unitarios ya incluyen IVA (factura B/C, remitos con precio final)' },
    total: { type: 'number', description: 'Importe total a pagar del comprobante, en pesos' },
    renglones: { type: 'array', items: RENGLON },
    observaciones: { type: 'string', description: 'Algo que el comerciante deba revisar (renglones ilegibles, recargos, percepciones); "" si nada' }
  }
}

const SISTEMA = `Sos un asistente que pasa facturas de compra de un comercio minorista argentino (alimentos para mascotas y artículos de limpieza) a datos estructurados.
Reglas:
- Transcribí cada renglón de producto de la factura, en el mismo orden. No inventes renglones ni cantidades; si algo es ilegible, poné tu mejor lectura y avisalo en "observaciones".
- Los números van como números, en pesos (el formato argentino usa punto de miles y coma decimal: "1.234,50" es 1234.5).
- No incluyas como renglones los subtotales, el IVA, percepciones, fletes ni descuentos generales; mencionalos en "observaciones" si afectan el total.
- "coincide_con": elegí un código del catálogo SOLO si estás seguro de que es el mismo producto (misma marca, variedad y tamaño). Si dudás, dejalo vacío.
- "unidades_por_bulto": usalo solo cuando el renglón es una caja, pack o bulto que contiene N unidades que el negocio vende sueltas (ej: "CAJA X 12", "PACK X6"). Un peso o volumen (15 kg, 900 ml) NO es un bulto: en ese caso es 1.
- "categoria_sugerida": preferí una de las categorías existentes del negocio.`

function textoCatalogo (catalogo, categorias) {
  const lista = (catalogo || []).slice(0, MAX_CATALOGO)
    .map(p => `${p.codigo_barras} | ${p.nombre}${p.marca ? ' | ' + p.marca : ''}`)
    .join('\n')
  const cats = (categorias || []).filter(Boolean).join(', ')
  return `Categorías existentes del negocio: ${cats || '(ninguna todavía)'}\n\n` +
    `Catálogo del negocio (código | nombre | marca):\n${lista || '(vacío)'}\n\n` +
    'Pasá la factura adjunta a datos según el esquema.'
}

const MAX_HOJAS = 10

function bloqueArchivo (archivo) {
  if (!archivo || !archivo.data || !archivo.mime) throw new Error('Falta el archivo de la factura')
  return archivo.mime === 'application/pdf'
    ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: archivo.data } }
    : { type: 'image', source: { type: 'base64', media_type: archivo.mime, data: archivo.data } }
}

// archivos: las hojas de UNA factura, en orden (tambien acepta archivo suelto)
function armarPedido ({ modelo, archivo, archivos, catalogo, categorias }) {
  const hojas = (Array.isArray(archivos) && archivos.length ? archivos : [archivo]).filter(Boolean)
  if (!hojas.length) throw new Error('Falta el archivo de la factura')
  if (hojas.length > MAX_HOJAS) throw new Error(`Elegí como máximo ${MAX_HOJAS} hojas por lectura`)
  const content = []
  hojas.forEach((h, i) => {
    if (hojas.length > 1) content.push({ type: 'text', text: `Hoja ${i + 1} de ${hojas.length}:` })
    content.push(bloqueArchivo(h))
  })
  const varias = hojas.length > 1
    ? `Las ${hojas.length} hojas adjuntas son partes de la MISMA compra (una factura larga o varias facturas del mismo pedido). ` +
      'Uní todos los renglones en una sola lista, sin repetir los que aparezcan en dos hojas (por ejemplo un "transporte" o una hoja fotografiada dos veces). ' +
      'El total es el total final a pagar: si hay varias facturas, la suma de sus totales; si es una sola factura con varias hojas, el que figura al final.\n\n'
    : ''
  content.push({ type: 'text', text: varias + textoCatalogo(catalogo, categorias) })
  return {
    model: modelo || MODELO_DEFECTO,
    max_tokens: 32000,
    system: SISTEMA,
    output_config: {
      effort: 'medium',
      format: { type: 'json_schema', schema: ESQUEMA }
    },
    messages: [{ role: 'user', content }]
  }
}

// Traduce los errores de la API a mensajes para el mostrador
function mensajeError (e, Anthropic) {
  const msg = String((e && e.message) || e || '')
  if (Anthropic) {
    if (e instanceof Anthropic.AuthenticationError) return 'La clave de API no es válida. Revisala en Configuración.'
    if (e instanceof Anthropic.PermissionDeniedError) return 'La clave de API no tiene permiso para usar este modelo.'
    if (e instanceof Anthropic.RateLimitError) return 'Demasiados pedidos seguidos a la API. Esperá un minuto y probá de nuevo.'
    if (e instanceof Anthropic.BadRequestError && /credit|balance|saldo/i.test(msg)) {
      return 'La cuenta de la API no tiene saldo. Cargá crédito en console.anthropic.com.'
    }
    if (e instanceof Anthropic.APIConnectionError) return 'No hay conexión con la API de Claude. Revisá internet.'
    if (e instanceof Anthropic.APIError) return `Error de la API de Claude: ${msg}`
  }
  return msg || 'Error desconocido al leer la factura'
}

async function leerFactura ({ client, modelo, archivo, archivos, catalogo, categorias }) {
  if (!client) throw new Error('Falta el cliente de la API')
  const pedido = armarPedido({ modelo, archivo, archivos, catalogo, categorias })
  // con varias hojas la respuesta puede ser larga: se usa streaming para no cortar por tiempo
  const resp = client.messages.stream
    ? await client.messages.stream(pedido).finalMessage()
    : await client.messages.create(pedido)
  if (resp.stop_reason === 'refusal') throw new Error('Claude no pudo procesar esta imagen. Probá con otra foto.')
  if (resp.stop_reason === 'max_tokens') throw new Error('La factura es demasiado larga para leerla de una vez. Leé las hojas en dos tandas con "Agregar hojas".')
  const texto = (resp.content || []).filter(b => b.type === 'text').map(b => b.text).join('')
  let datos
  try { datos = JSON.parse(texto) } catch (_) {
    throw new Error('La respuesta de la API no tiene el formato esperado. Probá de nuevo.')
  }
  if (!datos.es_factura) {
    throw new Error('La imagen no parece una factura legible. Probá con una foto más nítida y de frente.')
  }
  datos.renglones = (datos.renglones || []).map(r => calcularRenglon(r, datos.precios_incluyen_iva))
  datos.total_cents = Math.round(Number(datos.total || 0) * 100)
  datos.uso = resp.usage || null
  datos.modelo = resp.model || pedido.model
  return datos
}

// Costo final por bulto (con bonificacion e IVA), en centavos. El costo por
// unidad se obtiene dividiendo por unidades_por_bulto (editable en pantalla).
function calcularRenglon (r, preciosConIva) {
  const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0)
  const cantidad = Math.max(0, n(r.cantidad))
  const bonif = Math.min(100, Math.max(0, n(r.bonificacion_pct)))
  const iva = n(r.iva_pct) > 0 ? n(r.iva_pct) : 21
  const conIva = preciosConIva ? 1 : 1 + iva / 100
  let base = n(r.precio_unitario) * (1 - bonif / 100)
  if (!(base > 0) && n(r.importe) > 0 && cantidad > 0) base = n(r.importe) / cantidad
  const factor = n(r.unidades_por_bulto) >= 1 ? n(r.unidades_por_bulto) : 1
  return {
    ...r,
    cantidad,
    unidades_por_bulto: factor,
    costo_bulto: Math.max(0, Math.round(base * conIva * 100))
  }
}

module.exports = {
  leerFactura, armarPedido, calcularRenglon, mensajeError,
  ESQUEMA, MODELOS, MODELO_DEFECTO, MAX_HOJAS
}
