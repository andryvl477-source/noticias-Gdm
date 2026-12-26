import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const ejecutar = promisify(execFile);

const DIAS3 = 3 * 864e5;
const SMN = 'https://smn.conagua.gob.mx/tools/PHP/feedsmn/cap.php';
const BUSQUEDAS = ['"Protección Civil" México when:3d', 'CENAPRED when:3d', '"Coordinación Nacional de Protección Civil" when:3d'];

async function bajar(url) {
  try {
    const r = await fetch(url, { headers: { 'User-Agent': 'VIGIA-noticias/1.0' }, signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error(r.status + ' ' + url);
    return await r.text();
  } catch (e) {
    console.warn('fetch falló:', e.cause?.code || e.cause?.message || e.message, url);
    // Segundo intento con curl; si también falla, su mensaje explica la causa
    const { stdout } = await ejecutar('curl', ['-fsSL', '--max-time', '30', '--retry', '2', '-A', 'Mozilla/5.0 (VIGIA-noticias)', url], { maxBuffer: 2e7 });
    return stdout;
  }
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

// Vencida: su última fecha "expires" ya pasó
const vencida = a => {
  const f = [...a.matchAll(/<(?:\w+:)?expires>([^<]+)</g)].map(m => Date.parse(m[1]));
  return f.length > 0 && Math.max(...f) < Date.now();
};
// Los contornos traen miles de puntos. Se quitan los que no cambian la forma (tolerancia aprox. 1 km)
function reducir(p) {
  const xy = p.map(q => q.split(',').map(Number)), deja = new Set([0, p.length - 1]), pila = [[0, p.length - 1]];
  while (pila.length) {
    const [i, j] = pila.pop(), [ax, ay] = xy[i], dx = xy[j][0] - ax, dy = xy[j][1] - ay, largo = dx * dx + dy * dy;
    let max = 0, k = 0;
    for (let m = i + 1; m < j; m++) {
      const t = largo ? Math.max(0, Math.min(1, ((xy[m][0] - ax) * dx + (xy[m][1] - ay) * dy) / largo)) : 0;
      const d = Math.hypot(xy[m][0] - ax - t * dx, xy[m][1] - ay - t * dy);
      if (d > max) { max = d; k = m; }
    }
    if (max > 0.01) { deja.add(k); pila.push([i, k], [k, j]); }
  }
  return p.filter((_, i) => deja.has(i));
}
const aligerar = a => a.replace(/(<(?:\w+:)?polygon>)([^<]+)/g, (_, etiqueta, texto) => etiqueta + reducir(texto.trim().split(/\s+/)).join(' '));

async function smn() {
  const indice = await bajar(SMN);
  let docs = /<(\w+:)?alert[\s>]/.test(indice) ? [indice] : [];
  if (!docs.length) {
    const todos = [...new Set(indice.match(/[^\s"'<>=()]+_cap\.xml/g) || [])].map(u => new URL(u, SMN).href);
    // Sin enlaces no se puede saber si hay alertas: mejor fallar que decir "no hay ninguna"
    if (!todos.length) throw new Error('Formato no reconocido: ' + indice.slice(0, 300));
    // Las 15 más recientes de cada tipo de aviso (número o fecha más alta)
    const tipos = {};
    for (const u of todos.sort((x, y) => y.localeCompare(x, 'es', { numeric: true })))
      (tipos[u.split('/').pop().replace(/[-_]\d.*$/, '')] ||= []).push(u);
    const enlaces = Object.values(tipos).flatMap(l => l.slice(0, 15));
    const res = await Promise.allSettled(enlaces.map(bajar));
    docs = res.filter(r => r.status === 'fulfilled').map(r => r.value);
    if (!docs.length) throw new Error('No se pudo leer ninguna alerta');
    console.log('Documentos leídos:', docs.length, 'de', enlaces.length);
  }
  const alertas = docs.flatMap(d => d.match(/<((?:\w+:)?alert)[\s>][\s\S]*?<\/\1>/g) || [])
    .filter(a => vigente(Date.parse(campo(a, 'sent'))) && !vencida(a))
    .map(aligerar);
  await writeFile('datos/smn.xml', `<?xml version="1.0" encoding="UTF-8"?>\n<feed generado="${Date.now()}">\n${alertas.join('\n')}\n</feed>\n`);
  console.log('Alertas SMN:', alertas.length);
}

await mkdir('datos', { recursive: true });
await noticias();
await smn().catch(e => { console.error('SMN:', e.message); process.exitCode = 1; });
