const { default: makeWASocket, useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion } = require('@whiskeysockets/baileys');
const QRCode = require('qrcode');
const express = require('express');
const pino = require('pino');
const app = express();
const GEMINI_KEY = process.env.GEMINI_KEY;
let mensajesGuardados = [];
let ultimoQR = '';
let sock = null;

app.get('/', (req, res) => res.send('Bot de WhatsApp prendido'));
app.get('/qr', async (req, res) => {
  if (!ultimoQR) return res.send('Todavia no hay QR, espera 1 minuto y recarga');
  try {
    const img = await QRCode.toDataURL(ultimoQR);
    res.send('<h1>Escanea este QR con WhatsApp</h1><img src="' + img + '" style="width:300px"><p>Recarga la pagina si cambia</p>');
  } catch (e) { res.send('Error generando QR'); }
});
app.listen(process.env.PORT || 3000, () => console.log('Servidor web prendido'));

async function resumenInteligente(textoConCodigos) {
  try {
    let prompt = 'Eres asistente de WhatsApp en Colombia, comunidad IBAGUE ACTIVA. Te voy a dar mensajes. Cada mensaje tiene un codigo como [P1], [P2]. Esa es la persona que escribio. NO inventes nombres, NO escribas nombres. Haz un resumen COMPACTO, maximo 30 lineas. Agrupa por temas. Solo lo mas importante: quejas, propuestas, acuerdos y pendientes. REGLA OBLIGATORIA: Cada vez que menciones a una persona, tienes que poner su codigo entre corchetes, ejemplo [P1] dijo que ya pago, [P2] propuso el evento. NUNCA escribas el nombre, SOLO el codigo. PROHIBIDO usar asteriscos, numerales, guiones bajos o formato markdown. NO uses ** ni * ni ### ni __. Usa solo texto limpio, emojis y saltos de linea. Empieza directo con el primer tema, sin saludo, sin presentarte y sin decir RESUMEN DE CHAT GENERAL. NUNCA digas que la conversacion esta incompleta, solo resume lo que hay. Al final pon Acuerdos y Pendientes en 3 lineas. Conversacion: ' + textoConCodigos;
    let url = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=' + GEMINI_KEY;
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] }) });
    const data = await res.json();
    if (data.error) return 'Error de Gemini: ' + data.error.message;
    return data.candidates[0].content.parts[0].text;
  } catch (e) { console.log(e); return 'Me fallo la IA, intenta de nuevo.'; }
}

async function iniciarBot() {
  const { state, saveCreds } = await useMultiFileAuthState('auth_info');
  const { version } = await fetchLatestBaileysVersion();
  sock = makeWASocket({
    version,
    auth: state,
    logger: pino({ level: 'silent' }),
    printQRInTerminal: false,
    browser: ['IBAGUE ACTIVA', 'Chrome', '1.0']
  });

  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', (update) => {
    const { connection, lastDisconnect, qr } = update;
    if (qr) {
      ultimoQR = qr;
      console.log('QR NUEVO LISTO, ABRE /qr EN EL NAVEGADOR');
    }
    if (connection === 'open') {
      console.log('BOT LISTO');
      ultimoQR = '';
    }
    if (connection === 'close') {
      const motivo = lastDisconnect?.error?.output?.statusCode;
      console.log('Conexion cerrada, motivo:', motivo);
      if (motivo !== DisconnectReason.loggedOut) {
        console.log('Reconectando...');
        setTimeout(iniciarBot, 3000);
      } else {
        console.log('Sesion cerrada, escanea el QR de nuevo en /qr');
        iniciarBot();
      }
    }
  });

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;
    for (let m of messages) {
      if (!m.message || m.key.fromMe) continue;
      const texto = m.message.conversation || m.message.extendedTextMessage?.text || '';
      if (!texto) continue;
      const idPersona = m.key.participant || m.key.remoteJid;
      const grupoId = m.key.remoteJid;
      mensajesGuardados.push({ id: idPersona, texto: texto, grupoId: grupoId });
      if (mensajesGuardados.length > 2000) mensajesGuardados.shift();

      if (texto.toLowerCase() === 'hola') {
        await sock.sendMessage(grupoId, { text: 'Hola Soy tu bot, escribe !resumen para resumir el grupo.' });
      }

      if (texto.toLowerCase() === '!resumen') {
        let ultimos = mensajesGuardados.filter(x => x.grupoId === grupoId).slice(-2000);
        let mapa = {}; let codigoAId = {}; let contador = 1;
        for (let mm of ultimos) { if (!mapa[mm.id]) { let codigo = 'P' + contador++; mapa[mm.id] = codigo; codigoAId[codigo] = mm.id; } }
        let textoConCodigos = ultimos.map(mm => '[' + mapa[mm.id] + '] ' + mm.texto).join('\n');
        let resumen = await resumenInteligente(textoConCodigos);
        resumen = resumen.replace(/\*/g, '').replace(/#/g, '').replace(/_/g, '');
        let mentions = []; let textoConArroba = resumen;
        let codigosOrdenados = Object.keys(codigoAId).sort((a, b) => parseInt(b.replace('P','')) - parseInt(a.replace('P','')));
        for (let codigo of codigosOrdenados) {
          if (textoConArroba.includes('[' + codigo + ']')) {
            let jid = codigoAId[codigo];
            if (!mentions.includes(jid)) mentions.push(jid);
            let numero = jid.split('@')[0];
            textoConArroba = textoConArroba.split('[' + codigo + ']').join('@' + numero);
          }
        }
        await sock.sendMessage(grupoId, { text: textoConArroba, mentions: mentions });
      }
    }
  });
}

iniciarBot();
