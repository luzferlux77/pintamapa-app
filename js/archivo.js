// PintaMapa — «Ver en el ordenador»: tu partida en un archivo que se abre con doble clic.
// Sin servidor ni cuentas: el archivo es una página pequeña que lleva la partida DENTRO. Al abrirla, enseña la web «Mi
// progreso» y le pasa la partida por postMessage, de ventana a ventana y en el mismo navegador: no se sube a ningún sitio.
// La web también sabe abrir este archivo, o una copia de seguridad .json, si se le da a mano.
//   PM.archivo.hacer(copia, { lang })  → el HTML del archivo (copia = lo que devuelve buildBackup)
//   PM.archivo.leer(texto)             → la copia que hay dentro (de un .html de estos o de una copia .json)
//   PM.archivo.sano(copia)             → { save, geo, foto, cityinfo, t } lista para enseñar; lo que no vale se queda fuera
window.PM = window.PM || {};
PM.archivo = (function () {
  const WEB = 'https://luzferlux77.github.io/pintamapa-app/progreso.html';
  const ID = 'pintamapa-partida', NO_ES = 'Este archivo no es de PintaMapa';
  const obj = (o) => !!o && typeof o === 'object' && !Array.isArray(o);
  const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  // (dentro de un <script>: ningún texto de la partida puede cerrarlo)
  const dentro = (x) => JSON.stringify(x).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');

  // lo que hace el archivo al abrirse (va escrito tal cual dentro de él)
  function arranque(web, textos, id) {
    var marco = document.getElementById('v'), aviso = document.getElementById('a'), origen = new URL(web).origin, abierta = false;
    function decir(t, otra) { if (abierta || aviso.dataset.fin) return; if (!otra) aviso.dataset.fin = 1; aviso.className = otra ? 'mal' : ''; document.getElementById('t').textContent = t; }
    addEventListener('message', function (e) {
      if (e.source !== marco.contentWindow || e.origin !== origen) return;
      if (e.data === 'pintamapa:lista') marco.contentWindow.postMessage({ pintamapa: document.getElementById(id).textContent }, origen);
      else if (e.data === 'pintamapa:abierta') { abierta = true; aviso.remove(); marco.className = 'ya'; }
      else if (e.data === 'pintamapa:error') decir(textos.roto);
    });
    document.getElementById('b').onclick = function () { location.reload(); };
    setTimeout(function () { decir(textos.red, true); }, 20000);
    if (navigator.onLine === false) decir(textos.red, true);
    marco.src = web + '?archivo=1&idioma=' + document.documentElement.lang;
  }

  function hacer(d, o) {
    const web = (o && o.web) || WEB, t = PM.t, nombre = PM.limpio(String(d.player || ''), 40);
    const textos = { red: t('Hace falta internet para dibujar el mapa. Comprueba la conexión y vuelve a probar.'), roto: t('Este archivo está dañado. Vuelve a enviártelo desde la app.') };
    return `<!doctype html>
<html lang="${esc((o && o.lang) || 'es')}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
<title>PintaMapa${nombre ? ' · ' + esc(nombre) : ''}</title>
<style>
html,body{margin:0;height:100%;background:#f4f5f7;color:#1a1d29;font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
iframe{position:fixed;inset:0;width:100%;height:100%;border:0;opacity:0}iframe.ya{opacity:1}
#a{position:fixed;inset:0;display:grid;place-content:center;justify-items:center;gap:14px;padding:24px;text-align:center}
#a b{font-size:34px;letter-spacing:-1px}#a b i{font-style:normal;color:#1f5fbf}#a p{margin:0;max-width:34em}
#b{display:none;padding:12px 22px;border:0;border-radius:12px;background:#1f5fbf;color:#fff;font:inherit;font-weight:700;cursor:pointer}.mal #b{display:block}
@media(prefers-color-scheme:dark){html,body{background:#0f1219;color:#e8ebf2}#a b i{color:#5b9bff}}
</style></head><body>
<iframe id="v" title="PintaMapa" allow="fullscreen"></iframe>
<div id="a"><b translate="no">Pinta<i>Mapa</i></b><p id="t">${esc(t('Abriendo tu mapa…'))}</p><button id="b">${esc(t('Volver a probar'))}</button></div>
<script type="application/json" id="${ID}">${dentro(d)}</script>
<script>(${arranque.toString()})(${dentro(web)},${dentro(textos)},${dentro(ID)});</script>
</body></html>`;
  }

  function leer(txt) {
    let s = String(txt || '');
    const marca = `id="${ID}">`, i = s.indexOf(marca);
    if (i >= 0) { const a = i + marca.length, b = s.indexOf('</script>', a); s = b < 0 ? '' : s.slice(a, b); }
    let d = null;
    try { d = JSON.parse(s); } catch (e) { d = null; }
    if (!obj(d) || d.app !== 'PintaMapa' || !obj(d.save)) throw new Error(NO_ES);
    return d;
  }

  // El archivo puede venir de cualquiera: aquí no se guarda nada, pero lo que se pinta en pantalla se limpia igual que al importar
  const FOTO = /^data:image\/(jpeg|jpg|png|webp|gif);base64,[A-Za-z0-9+/=]+$/;
  function sano(d) {
    const s = PM.limpiarPartida(JSON.parse(JSON.stringify(d.save)));
    for (const k of ['stats', 'landmarks', 'tileNames', 'paintedByTile', 'cities', 'citiesWon', 'barrioCards', 'conqueredB', 'perfectB', 'barrioRank', 'cardInfo', 'cardPhotos', 'achievements']) if (!obj(s[k])) s[k] = {};
    if (!Array.isArray(s.walks)) s.walks = [];
    s.walks = s.walks.filter((w) => w.start > 0).map((w) => Object.assign(w, { start: +w.start, elapsed: +w.elapsed || 0 }));
    s.xp = Number.isFinite(s.xp) && s.xp > 0 ? s.xp : 0;
    s.player = PM.limpio(String(s.player || d.player || ''), 40);
    for (const b of Object.values(s.barrioCards)) b.lines = Array.isArray(b.lines) ? b.lines.map((l) => (Array.isArray(l) ? l.filter(PM.puntoOk) : [])).filter((l) => l.length > 1) : [];
    for (const c of Object.values(s.cities)) if (obj(c)) c.total = +c.total || 0;
    const geo = {};   // (una sola capa, { tramo: [puntos] }, como la que llega de la nube)
    for (const z of Object.values(obj(d.geo) ? d.geo : {})) if (obj(z)) for (const [id, p] of Object.entries(z)) if (Array.isArray(p)) { const q = p.filter(PM.puntoOk); if (q.length > 1) geo[id] = q; }
    const fotos = obj(d.photos) ? d.photos : {};
    return { save: s, geo, t: Number.isFinite(d.t) ? d.t : 0, cityinfo: obj(d.cityinfo) ? d.cityinfo : {},
      foto: async (id) => { const f = Object.prototype.hasOwnProperty.call(fotos, id) ? fotos[id] : null; return typeof f === 'string' && FOTO.test(f) ? f : null; } };
  }
  return { hacer, leer, sano, WEB };
})();
