import { readFile, writeFile, mkdir } from 'node:fs/promises';

const DIAS3 = 3 * 864e5;
const SMN = 'https://correo1.conagua.gob.mx/feedsmn/feedalert.aspx';
const BUSQUEDAS = ['"Protección Civil" México when:3d', 'CENAPRED when:3d', '"Coordinación Nacional de Protección Civil" when:3d'];

async function bajar(url) {
  const r = await fetch(url, { headers: { 'User-Agent': 'VIGIA-noticias/1.0' }, signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(r.status + ' ' + url);
  return r.text();
}
const limpio = s => (s || '').replace(/<!\[CDATA\[|\]\]>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, '&').trim();
const campo = (x, t) => limpio((x.match(new RegExp(`<(?:\\w+:)?${t}[^>]*>([\\s\\S]*?)</(?:\\w+:)?${t}>`)) || [])[1]);
const vigente = fecha => Date.now() - fecha < DIAS3;

async function noticias() {
  let previas = [];
  try { previas = JSON.parse(await readFile('datos/noticias.json', 'utf8')).noticias; } catch {}
  const nuevas = [];
  let exitos = 0;
  for (const q of BUSQUEDAS) {
    try {
      const xml = await bajar('https://news.google.com/rss/search?hl=es-419&gl=MX&ceid=MX:es-419&q=' + encodeURIComponent(q));
      exitos++;
      for (const [, it] of xml.matchAll(/<item>([\s\S]*?)<\/item>/g))
        nuevas.push({ titulo: campo(it, 'title'), url: campo(it, 'link'), fuente: campo(it, 'source'), fecha: Date.parse(campo(it, 'pubDate')) });
    } catch (e) { console.warn(e.message); }
  }
  const unicas = new Map();
  for (const n of [...previas, ...nuevas])
    if (n.titulo && n.url?.startsWith('https://') && vigente(n.fecha)) unicas.set(n.titulo.toLowerCase(), n);
  const lista = [...unicas.values()].sort((a, b) => b.fecha - a.fecha).slice(0, 60);
  // Si todo falló se conserva la hora anterior, pero las viejas se quitan igual
  let generado = Date.now();
  if (!exitos) try { generado = JSON.parse(await readFile('datos/noticias.json', 'utf8')).generado; } catch { generado = 0; }
  await writeFile('datos/noticias.json', JSON.stringify({ generado, noticias: lista }, null, 1));
  console.log('Noticias:', lista.length);
}

async function smn() {
  const indice = await bajar(SMN);
  let docs = /<(\w+:)?alert[\s>]/.test(indice) ? [indice] : [];
  if (!docs.length) {
    const enlaces = [...indice.matchAll(/<link[^>]*?(?:href="([^"]+)"[^>]*>|>([^<]+)<\/link>)/g)]
      .map(m => limpio(m[1] || m[2])).filter(u => /^https?:/.test(u) && /cap|alert|\.xml/i.test(u) && u !== SMN);
    const res = await Promise.allSettled(enlaces.slice(0, 30).map(bajar));
    docs = res.filter(r => r.status === 'fulfilled').map(r => r.value);
    if (enlaces.length && !docs.length) throw new Error('No se pudo leer ninguna alerta');
  }
  const alertas = docs.flatMap(d => d.match(/<((?:\w+:)?alert)[\s>][\s\S]*?<\/\1>/g) || [])
    .filter(a => vigente(Date.parse(campo(a, 'sent'))));
  await writeFile('datos/smn.xml', `<?xml version="1.0" encoding="UTF-8"?>\n<feed generado="${Date.now()}">\n${alertas.join('\n')}\n</feed>\n`);
  console.log('Alertas SMN:', alertas.length);
}

await mkdir('datos', { recursive: true });
await noticias();
await smn().catch(e => { console.error('SMN:', e.message); process.exitCode = 1; });
