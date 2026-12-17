const { Client, LocalAuth, RemoteAuth } = require('whatsapp-web.js');
const qrcode = require('qrcode');
const express = require('express');
const { createClient } = require('@supabase/supabase-js');
const app = express();
const GEMINI_KEY = process.env.GEMINI_KEY;
const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_KEY = process.env.SUPABASE_KEY;
const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);
let mensajesGuardados = [];
let ultimoQR = '';

app.get('/', (req, res) => res.send('Bot de WhatsApp prendido'));

app.get('/qr', async (req, res) => {
  if (!ultimoQR) return res.send('<h2>Esperando QR... recarga en 10 segundos</h2><script>setTimeout(()=>location.reload(),5000)</script>');
  try {
    const img = await qrcode.toDataURL(ultimoQR);
    res.send('<h2>ESCANEA ESTE QR RAPIDO - cambia cada 20 segundos</h2><p>Recarga la pagina si se vence</p><img src="' + img + '" style="width:300px;height:300px"><br><button onclick="location.reload()">Recargar QR</button><script>setTimeout(()=>location.reload(),15000)</script>');
  } catch (e) { res.send('Error generando QR, recarga'); }
});

app.listen(process.env.PORT || 3000, () => console.log('Servidor web prendido'));

async function guardarEnSupabase(msg) {
  try {
    const chat = await msg.getChat();
    await supabase.from('mensajes').insert({
      grupo_id: chat.id._serialized,
      autor: msg.author || msg.from,
      autor_nombre: msg._data.notifyName || '',
      texto: msg.body
    });
  } catch (e) { console.log('Error guardando:', e.message); }
}

const client = new Client({
  authStrategy: new LocalAuth(),
  webVersionCache: { type: 'remote', remotePath: 'https://raw.githubusercontent.com/wppconnect-team/wa-version/main/html/2.2412.54.html' },
  puppeteer: {
    headless: true,
    timeout: 120000,
    args: ['--no-sandbox','--disable-setuid-sandbox','--disable-dev-shm-usage','--disable-gpu','--disable-accelerated-2d-canvas','--no-first-run','--no-zygote','--single-process']
  }
});

client.on('qr', (qr) => {
  ultimoQR = qr;
  console.log('QR NUEVO LISTO, ABRE /qr EN EL NAVEGADOR');
});

client.on('ready', async () => {
  console.log('BOT LISTO');
  ultimoQR = '';
  const chats = await client.getChats();
  const grupo = chats.find(c => c.name === 'CHAT GENERAL');
  if (grupo) {
    const viejos = await grupo.fetchMessages({ limit: 2000 });
    for (let m of viejos) { if (!m.fromMe) mensajesGuardados.push({ id: m.author || m.from, texto: m.body }); }
    console.log('Listo Cargue mensajes viejos');
  }
});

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

client.on('message', async (msg) => {
  mensajesGuardados.push({ id: msg.author || msg.from, texto: msg.body });
  if (mensajesGuardados.length > 2000) mensajesGuardados.shift();
  guardarEnSupabase(msg);
  if (msg.body.toLowerCase() === 'hola') { msg.reply('Hola Soy tu bot, escribe !resumen para resumir el grupo.'); }
  if (msg.body.toLowerCase() === '!resumen') {
    let ultimos = mensajesGuardados.slice(-2000);
    let mapa = {}; let codigoAId = {}; let contador = 1;
    for (let m of ultimos) { if (!mapa[m.id]) { let codigo = 'P' + contador++; mapa[m.id] = codigo; codigoAId[codigo] = m.id; } }
    let textoConCodigos = ultimos.map(m => '[' + mapa[m.id] + '] ' + m.texto).join('\n');
    let resumen = await resumenInteligente(textoConCodigos);
    resumen = resumen.replace(/\*/g, '').replace(/#/g, '').replace(/_/g, '');
    try {
      const chat = await msg.getChat();
      let mentions = []; let textoConArroba = resumen;
      let codigosOrdenados = Object.keys(codigoAId).sort((a, b) => parseInt(b.replace('P','')) - parseInt(a.replace('P','')));
      for (let codigo of codigosOrdenados) {
        if (textoConArroba.includes('[' + codigo + ']')) {
          let idSerializado = codigoAId[codigo];
          let numero = idSerializado.split('@')[0];
          if (!mentions.includes(idSerializado)) mentions.push(idSerializado);
          textoConArroba = textoConArroba.split('[' + codigo + ']').join('@' + numero);
        }
      }
      await chat.sendMessage(textoConArroba, { mentions: mentions });
    } catch (e) { console.log('Error con menciones:', e.message); await msg.reply(resumen); }
  }
});
client.initialize();
