'use strict'
// Codigo QR obligatorio en comprobantes electronicos (RG 4291).

const { DOC_CONSUMIDOR_FINAL } = require('./config.js')

// cbte: { fecha 'YYYYMMDD', cuit, ptoVta, tipo, numero, importe (centavos), cae }
function urlQr (cbte) {
  const f = String(cbte.fecha)
  const datos = {
    ver: 1,
    fecha: `${f.slice(0, 4)}-${f.slice(4, 6)}-${f.slice(6, 8)}`,
    cuit: Number(cbte.cuit),
    ptoVta: Number(cbte.ptoVta),
    tipoCmp: Number(cbte.tipo),
    nroCmp: Number(cbte.numero),
    importe: Math.round(Number(cbte.importe)) / 100,
    moneda: 'PES',
    ctz: 1,
    tipoDocRec: DOC_CONSUMIDOR_FINAL,
    nroDocRec: 0,
    tipoCodAut: 'E',
    codAut: Number(cbte.cae)
  }
  const b64 = Buffer.from(JSON.stringify(datos), 'utf8').toString('base64')
  return `https://www.afip.gob.ar/fe/qr/?p=${b64}`
}

// PNG en data URL para el ticket HTML (impresora del sistema).
async function qrDataUrl (texto) {
  const QRCode = require('qrcode')
  return QRCode.toDataURL(texto, { errorCorrectionLevel: 'M', margin: 1, width: 180 })
}

module.exports = { urlQr, qrDataUrl }
