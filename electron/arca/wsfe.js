'use strict'
// WSFEv1: factura electronica para el mercado interno.
// Solo se usa lo necesario para un monotributista: Factura C y Nota de Credito C
// a consumidor final.

const { urls, DOC_CONSUMIDOR_FINAL, CONDICION_IVA_CONSUMIDOR_FINAL } = require('./config.js')
const { postSoap, tag, tags, escaparXml, decodificar } = require('./soap.js')

const NS = 'http://ar.gov.afip.dif.FEV1/'

function sobre (metodo, interior) {
  return '<?xml version="1.0" encoding="UTF-8"?>' +
    `<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:ar="${NS}">` +
    `<soapenv:Header/><soapenv:Body><ar:${metodo}>${interior}</ar:${metodo}></soapenv:Body></soapenv:Envelope>`
}

function auth (ta, cuit) {
  return `<ar:Auth><ar:Token>${escaparXml(ta.token)}</ar:Token><ar:Sign>${escaparXml(ta.sign)}</ar:Sign><ar:Cuit>${cuit}</ar:Cuit></ar:Auth>`
}

function importe (centavos) {
  return (Math.round(Number(centavos)) / 100).toFixed(2)
}

// Errores (<Err>) y observaciones (<Obs>) como texto legible.
function mensajes (xml, contenedor, item) {
  const bloque = tag(xml, contenedor)
  if (!bloque) return []
  return tags(bloque, item).map(b => `${tag(b, 'Code')}: ${decodificar(tag(b, 'Msg'))}`)
}

async function llamar (cfg, metodo, interior, opts = {}) {
  return postSoap(urls(cfg.ambiente).wsfe, NS + metodo, sobre(metodo, interior), opts)
}

async function dummy (cfg, opts) {
  const xml = await llamar(cfg, 'FEDummy', '', opts)
  return { app: tag(xml, 'AppServer'), db: tag(xml, 'DbServer'), auth: tag(xml, 'AuthServer') }
}

async function ultimoAutorizado (cfg, ta, tipo, opts) {
  const xml = await llamar(cfg, 'FECompUltimoAutorizado',
    auth(ta, cfg.cuit) + `<ar:PtoVta>${cfg.ptoVta}</ar:PtoVta><ar:CbteTipo>${tipo}</ar:CbteTipo>`, opts)
  const errores = mensajes(xml, 'Errors', 'Err')
  if (errores.length) throw new Error('ARCA: ' + errores.join(' | '))
  return Number(tag(xml, 'CbteNro') || 0)
}

// Devuelve null si el comprobante no existe (error 602).
async function consultar (cfg, ta, tipo, numero, opts) {
  const xml = await llamar(cfg, 'FECompConsultar',
    auth(ta, cfg.cuit) +
    `<ar:FeCompConsReq><ar:CbteTipo>${tipo}</ar:CbteTipo><ar:CbteNro>${numero}</ar:CbteNro><ar:PtoVta>${cfg.ptoVta}</ar:PtoVta></ar:FeCompConsReq>`,
    opts)
  const errores = mensajes(xml, 'Errors', 'Err')
  if (errores.length) {
    if (errores.some(e => e.startsWith('602:'))) return null
    throw new Error('ARCA: ' + errores.join(' | '))
  }
  const r = tag(xml, 'ResultGet')
  if (!r) return null
  return {
    numero: Number(tag(r, 'CbteDesde')),
    fecha: tag(r, 'CbteFch'),
    importe: Math.round(Number(tag(r, 'ImpTotal')) * 100),
    cae: tag(r, 'CodAutorizacion'),
    caeVto: tag(r, 'FchVto'),
    resultado: tag(r, 'Resultado')
  }
}

// cbte: { tipo, numero, fecha (YYYYMMDD), importe (centavos), asociado?: { tipo, ptoVta, numero, fecha } }
function cuerpoSolicitar (cfg, ta, cbte) {
  const total = importe(cbte.importe)
  let asoc = ''
  if (cbte.asociado) {
    const a = cbte.asociado
    asoc = '<ar:CbtesAsoc><ar:CbteAsoc>' +
      `<ar:Tipo>${a.tipo}</ar:Tipo><ar:PtoVta>${a.ptoVta}</ar:PtoVta><ar:Nro>${a.numero}</ar:Nro>` +
      `<ar:Cuit>${cfg.cuit}</ar:Cuit><ar:CbteFch>${a.fecha}</ar:CbteFch>` +
      '</ar:CbteAsoc></ar:CbtesAsoc>'
  }
  return auth(ta, cfg.cuit) +
    '<ar:FeCAEReq>' +
    `<ar:FeCabReq><ar:CantReg>1</ar:CantReg><ar:PtoVta>${cfg.ptoVta}</ar:PtoVta><ar:CbteTipo>${cbte.tipo}</ar:CbteTipo></ar:FeCabReq>` +
    '<ar:FeDetReq><ar:FECAEDetRequest>' +
    '<ar:Concepto>1</ar:Concepto>' +
    `<ar:DocTipo>${DOC_CONSUMIDOR_FINAL}</ar:DocTipo><ar:DocNro>0</ar:DocNro>` +
    `<ar:CbteDesde>${cbte.numero}</ar:CbteDesde><ar:CbteHasta>${cbte.numero}</ar:CbteHasta>` +
    `<ar:CbteFch>${cbte.fecha}</ar:CbteFch>` +
    `<ar:ImpTotal>${total}</ar:ImpTotal><ar:ImpTotConc>0.00</ar:ImpTotConc><ar:ImpNeto>${total}</ar:ImpNeto>` +
    '<ar:ImpOpEx>0.00</ar:ImpOpEx><ar:ImpTrib>0.00</ar:ImpTrib><ar:ImpIVA>0.00</ar:ImpIVA>' +
    '<ar:MonId>PES</ar:MonId><ar:MonCotiz>1</ar:MonCotiz>' +
    `<ar:CondicionIVAReceptorId>${CONDICION_IVA_CONSUMIDOR_FINAL}</ar:CondicionIVAReceptorId>` +
    asoc +
    '</ar:FECAEDetRequest></ar:FeDetReq>' +
    '</ar:FeCAEReq>'
}

// Devuelve { resultado: 'A'|'R', cae, caeVto, observaciones, errores }.
async function solicitarCae (cfg, ta, cbte, opts) {
  const xml = await llamar(cfg, 'FECAESolicitar', cuerpoSolicitar(cfg, ta, cbte), opts)
  const det = tag(xml, 'FECAEDetResponse')
  const resultado = tag(det, 'Resultado') || tag(tag(xml, 'FeCabResp'), 'Resultado') || 'R'
  return {
    resultado,
    cae: tag(det, 'CAE'),
    caeVto: tag(det, 'CAEFchVto'),
    observaciones: mensajes(det, 'Observaciones', 'Obs'),
    errores: mensajes(xml, 'Errors', 'Err')
  }
}

module.exports = { dummy, ultimoAutorizado, consultar, solicitarCae, cuerpoSolicitar, importe, sobre }
