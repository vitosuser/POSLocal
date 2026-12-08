'use strict'
// Endpoints y constantes de los web services de ARCA (ex AFIP).

const URLS = {
  homo: {
    wsaa: 'https://wsaahomo.afip.gov.ar/ws/services/LoginCms',
    wsfe: 'https://wswhomo.afip.gov.ar/wsfev1/service.asmx'
  },
  prod: {
    wsaa: 'https://wsaa.afip.gov.ar/ws/services/LoginCms',
    wsfe: 'https://servicios1.afip.gov.ar/wsfev1/service.asmx'
  }
}

const TIPO = {
  FACTURA_C: 11,
  NOTA_CREDITO_C: 13
}

const NOMBRE_TIPO = {
  11: 'FACTURA C',
  13: 'NOTA DE CREDITO C'
}

const DOC_CONSUMIDOR_FINAL = 99
const CONDICION_IVA_CONSUMIDOR_FINAL = 5

function urls (ambiente) {
  return URLS[ambiente === 'prod' ? 'prod' : 'homo']
}

// Valida y normaliza la configuracion ARCA tomada de settings.
function configDesdeSettings (s) {
  const cuit = String(s.arca_cuit || '').replace(/\D/g, '')
  const ptoVta = Number(String(s.arca_pto_vta || '').replace(/\D/g, ''))
  return {
    habilitado: s.arca_habilitado === '1',
    ambiente: s.arca_ambiente === 'prod' ? 'prod' : 'homo',
    cuit,
    ptoVta,
    certPath: String(s.arca_cert_path || '').trim(),
    keyPath: String(s.arca_key_path || '').trim()
  }
}

function validarConfig (cfg) {
  const faltan = []
  if (!/^\d{11}$/.test(cfg.cuit) || !cuitValido(cfg.cuit)) faltan.push('CUIT válido (11 dígitos)')
  if (!(cfg.ptoVta >= 1 && cfg.ptoVta <= 99998)) faltan.push('punto de venta')
  if (!cfg.certPath) faltan.push('certificado (.crt)')
  if (!cfg.keyPath) faltan.push('clave privada (.key)')
  if (faltan.length) throw new Error('Falta configurar ARCA: ' + faltan.join(', '))
  return cfg
}

// Digito verificador de CUIT/CUIL (modulo 11).
function cuitValido (cuit) {
  const s = String(cuit).replace(/\D/g, '')
  if (s.length !== 11) return false
  const pesos = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2]
  let suma = 0
  for (let i = 0; i < 10; i++) suma += Number(s[i]) * pesos[i]
  let dv = 11 - (suma % 11)
  if (dv === 11) dv = 0
  if (dv === 10) dv = 9
  return dv === Number(s[10])
}

module.exports = {
  URLS, TIPO, NOMBRE_TIPO, DOC_CONSUMIDOR_FINAL, CONDICION_IVA_CONSUMIDOR_FINAL,
  urls, configDesdeSettings, validarConfig, cuitValido
}
