'use strict'
// Cliente SOAP minimo: las respuestas de ARCA son chicas y de formato fijo,
// asi que alcanza con extraer etiquetas por nombre.

const TIMEOUT_MS = 20000

class ErrorRed extends Error {
  constructor (msg) { super(msg); this.name = 'ErrorRed'; this.red = true }
}

async function postSoap (url, soapAction, cuerpo, { timeout = TIMEOUT_MS, fetchImpl = globalThis.fetch } = {}) {
  const controlador = new AbortController()
  const timer = setTimeout(() => controlador.abort(), timeout)
  let res
  try {
    res = await fetchImpl(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'text/xml; charset=utf-8',
        SOAPAction: soapAction
      },
      body: cuerpo,
      signal: controlador.signal
    })
  } catch (e) {
    const motivo = e && e.name === 'AbortError' ? 'tiempo de espera agotado' : (e && e.message) || String(e)
    throw new ErrorRed(`No se pudo conectar con ARCA (${motivo})`)
  } finally {
    clearTimeout(timer)
  }
  const texto = await res.text()
  const fault = tag(texto, 'faultstring')
  if (fault) {
    const err = new Error(`ARCA: ${decodificar(fault)}`)
    err.fault = decodificar(fault)
    throw err
  }
  if (!res.ok) throw new ErrorRed(`ARCA respondió HTTP ${res.status}`)
  return texto
}

// Primer contenido de <ns:nombre>...</ns:nombre> (ignora prefijos de namespace).
function tag (xml, nombre) {
  const re = new RegExp(`<(?:[\\w-]+:)?${nombre}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[\\w-]+:)?${nombre}>`)
  const m = re.exec(String(xml))
  return m ? m[1] : ''
}

function tags (xml, nombre) {
  const re = new RegExp(`<(?:[\\w-]+:)?${nombre}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[\\w-]+:)?${nombre}>`, 'g')
  const out = []
  let m
  while ((m = re.exec(String(xml)))) out.push(m[1])
  return out
}

function escaparXml (s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;')
}

function decodificar (s) {
  return String(s)
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'").replace(/&amp;/g, '&')
}

module.exports = { postSoap, tag, tags, escaparXml, decodificar, ErrorRed }
