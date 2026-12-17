const { default: makeWASocket, useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion } = require('@whiskeysockets/baileys');
const qrcode = require('qrcode');
const express = require('express');
const pino = require('pino');
const { createClient } = require('@supabase/supabase-js');
const app = express();
const GEMINI_KEY = process.env.GEMINI_KEY;
const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_KEY = process.env.SUPABASE_KEY;
const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);
let mensajesGuardados = [];
let ultimoQR = '';
let sock = null;

app.get('/', (req, res) => res.send('Bot de WhatsApp prendido'));

app.get('/qr', async (req, res) => {
  if (!ultimoQR) return res.send('<h2>Esperando QR... recarga en 5 segundos</h2><script>setTimeout(()=>location.reload(),5000)</script>');
  const img = await qrcode.toDataURL(ultimoQR);
  res.send('<h2>ESCANEA ESTE QR RAPIDO</h2><img src="' + img + '" style="width:300px;height:300px"><br><button onclick="location.reload()">Recargar QR</button><script>setTimeout(()=>location.reload(),15000)</script>');
});
app.listen(process.env.PORT || 3000, () => console.log('Servidor web prendido'));

async function cargarDesdeSupabase() {
  try {
    const { data } = await supabase.from('mensajes').select('autor,texto').order('id', { ascending: true }).limit(2000);
    if (data) {
      mensajesGuardados = data.map(d => ({ id: d.autor, texto: d.texto }));
      console.log('Cargue ' + mensajesGuardados.length + ' mensajes desde Supabase');
    }
  } catch(e) { console.log('No pude cargar desde Supabase'); }
}
cargarDesdeSupabase();

async function guardarEnSupabase(msg, autor, texto) {
  try {
    await supabase.from('mensajes').insert({ grupo_id: 'CHAT GENERAL', autor: autor, autor_nombre: '', texto: texto });
  } catch(e) {}
}

async function resumenInteligente(textoConCodigos) {
  try {
    let prompt = 'Eres asistente de WhatsApp en Colombia, comunidad IBAGUE ACTIVA. Te voy a dar mensajes. Cada mensaje tiene un codigo como [P1], [P2]. Esa es la persona que escribio. NO inventes nombres, NO escribas nombres. Haz un resumen COMPACTO, maximo 30 lineas. Agrupa por temas. Solo lo mas importante: quejas, propuestas, acuerdos y pendientes. REGLA OBLIGATORIA: Cada vez que menciones a una persona, tienes que poner su codigo entre corchetes, ejemplo [P1] dijo que ya pago, [P2] propuso el evento. NUNCA escribas el nombre, SOLO el codigo. PROHIBIDO usar asteriscos, numerales, guiones bajos o formato markdown. NO uses ** ni * ni ### ni __. Usa solo texto limpio, emojis y saltos de linea. Empieza directo con el primer tema, sin saludo, sin presentarte y sin decir RESUMEN DE CHAT GENERAL. NUNCA digas que la conversacion esta incompleta, solo resume lo que hay. Al final pon Acuerdos y Pendientes en 3 lineas. Conversacion: ' + textoConCodigos;
    let modelos = ['gemini-3.8-flash', 'gemini-3-flash-preview', 'gemini-2.5-flash-lite', 'gemini-2.5-flash-lite-preview-06-17', 'gemini-1.5-flash', 'gemini-1.5-flash-8b'];
    for (let modelo of modelos) {
      try {
        let url = 'https://generativelanguage.googleapis.com/v1beta/models/' + modelo + ':generateContent?key=' + GEMINI_KEY;
        const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] }) });
        const data = await res.json();
        if (data.candidates && data.candidates[0]) {
          console.log('Funciono con modelo ' + modelo);
          return data.candidates[0].content.parts[0].text;
        }
        console.log('Fallo modelo ' + modelo + ': ' + (data.error ? data.error.message : 'sin respuesta'));
      } catch(e) { console.log('Error con modelo ' + modelo); }
    }
    return 'La IA esta saturada en este momento, espera 1 minuto y escribe !resumen otra vez.';
  } catch (e) { return 'Me fallo la IA, intenta de nuevo.'; }
}

async function iniciar() {
  const { state, saveCreds } = await useMultiFileAuthState('auth_info');
  const { version } = await fetchLatestBaileysVersion();
  sock = makeWASocket({ version, auth: state, printQRInTerminal: false, logger: pino({ level: 'silent' }), browser: ['Bot Ibague', 'Chrome', '1.0'] });
  sock.ev.on('creds.update', saveCreds);
  sock.ev.on('connection.update', (update) => {
    const { connection, lastDisconnect, qr } = update;
    if (qr) { ultimoQR = qr; console.log('QR NUEVO LISTO, ABRE /qr EN EL NAVEGADOR'); }
    if (connection === 'open') { console.log('BOT LISTO'); ultimoQR = ''; }
    if (connection === 'close') {
      const debeReconectar = lastDisconnect?.error?.output?.statusCode !== DisconnectReason.loggedOut;
      console.log('Conexion cerrada, reconectando...', debeReconectar);
      if (debeReconectar) iniciar();
    }
  });
  sock.ev.on('messages.upsert', async ({ messages }) => {
    for (let m of messages) {
      if (!m.message || m.key.fromMe) continue;
      let texto = m.message.conversation || m.message.extendedTextMessage?.text || '';
      if (!texto) continue;
      let autor = m.key.participant || m.key.remoteJid;
      let grupoId = m.key.remoteJid;
      mensajesGuardados.push({ id: autor, texto });
      if (mensajesGuardados.length > 2000) mensajesGuardados.shift();
      guardarEnSupabase(m, autor, texto);
      if (texto.toLowerCase() === 'hola') {
        await sock.sendMessage(grupoId, { text: 'Hola Soy tu bot, escribe !resumen para resumir el grupo.' });
      }
      if (texto.toLowerCase() === '!resumen') {
        let ultimos = mensajesGuardados.slice(-2000);
        let mapa = {}; let codigoAId = {}; let contador = 1;
        for (let mm of ultimos) { if (!mapa[mm.id]) { let codigo = 'P' + contador++; mapa[mm.id] = codigo; codigoAId[codigo] = mm.id; } }
        let textoConCodigos = ultimos.map(mm => '[' + mapa[mm.id] + '] ' + mm.texto).join('\n');
        let resumen = await resumenInteligente(textoConCodigos);
        resumen = resumen.replace(/\*/g, '').replace(/#/g, '').replace(/_/g, '');
        let mentions = [];
        let textoConArroba = resumen;
        let codigosOrdenados = Object.keys(codigoAId).sort((a,b) => parseInt(b.replace('P','')) - parseInt(a.replace('P','')));
        for (let codigo of codigosOrdenados) {
          if (textoConArroba.includes('[' + codigo + ']')) {
            if (!mentions.includes(codigoAId[codigo])) mentions.push(codigoAId[codigo]);
            textoConArroba = textoConArroba.split('[' + codigo + ']').join('@' + codigoAId[codigo].split('@')[0]);
          }
        }
        await sock.sendMessage(grupoId, { text: textoConArroba, mentions });
      }
    }
  });
}
iniciar();
