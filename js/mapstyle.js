// PintaMapa — estilo del mapa base: OpenFreeMap (datos de OpenStreetMap) con la paleta de PintaMapa encima.
// Claro: "Liberty" pasado a lienzo casi monocromo (7-dic-2026). Oscuro: "Dark" en grafito.
// Se ocultan los iconos de tiendas, paradas, etc.: en el mapa mandan tus lugares y lo que pintas.
PM.mapStyle = (function () {
  const URL = { light: 'https://tiles.openfreemap.org/styles/liberty', dark: 'https://tiles.openfreemap.org/styles/dark' };
  // EL MAPA COMO LIENZO (rediseño del 7-dic-2026): base casi monocroma —suelo gris cálido, calles blancas, edificios apenas marcados,
  // parques y agua en tonos lavados, nombres en gris— para que lo único con color fuerte de la pantalla sea TU pintura
  const PAL = {
    light: [
      [/^background$/, 'background-color', '#f2f2ee'],
      [/^park$|landcover_grass|landuse_pitch|landcover-grass/, 'fill-color', '#dfe8d6'],
      [/^park_outline$/, 'line-color', '#d3dfc9'],
      [/landcover_wood|landcover-wood/, 'fill-color', '#d7e2cc'],
      [/^water$/, 'fill-color', '#cfdfe9'],
      [/^waterway/, 'line-color', '#cfdfe9'],
      [/landuse_residential|landuse-residential/, 'fill-color', '#f2f2ee'],
      [/landuse_(school|hospital|cemetery|track)|landuse-(school|hospital)/, 'fill-color', '#ecece7'],
      [/landcover_sand/, 'fill-color', '#ecebe3'],
      [/^aeroway_fill$/, 'fill-color', '#ecece7'],
      [/^building$/, 'fill-color', '#e6e5df'],
    ],
    dark: [
      [/^background$/, 'background-color', '#121419'],
      [/^water$/, 'fill-color', '#152029'],
      [/^waterway/, 'line-color', '#152029'],
      [/landuse_residential/, 'fill-color', '#121419'],
      [/^park$|landcover_wood|landcover_grass|landuse_park|grass/, 'fill-color', '#141b16'],
      [/^building$/, 'fill-color', '#1d2027'],
    ],
  };
  // calles, vías y nombres del mapa base, sin color propio: bordes y vías en gris, calzadas blancas (en oscuro, grafito)
  const LZ = {
    light: { casing: '#dcdcd6', road: '#ffffff', path: '#d4d4cd', rail: '#cfcfc8', text: '#858a92', halo: '#f2f2ee' },
    dark: { casing: '#1b1e24', road: '#2a2e37', path: '#2a2e37', rail: '#2a2e36', text: '#6f7682', halo: '#121419' },
  };
  function lienzo(map, theme, layers) {
    const z = LZ[theme]; if (!z) return;
    const set = (id, p, v) => { try { map.setPaintProperty(id, p, v); } catch (e) {} };
    for (const l of layers) {
      const id = l.id;
      if (l.type === 'line' && /^(road|tunnel|bridge|highway|railway)_|^aeroway/.test(id)) {
        set(id, 'line-color', /rail|transit/.test(id) ? z.rail : /casing|aeroway/.test(id) ? z.casing : /path|pedestrian/.test(id) ? z.path : z.road);
      }
      if (l.type === 'symbol' && /name|label|place/.test(id)) { set(id, 'text-color', z.text); set(id, 'text-halo-color', z.halo); }
      if (/shield|one_way|oneway/.test(id)) { try { map.setLayoutProperty(id, 'visibility', 'none'); } catch (e) {} }
    }
  }
  const HIDE = /^poi[_-]|one_way_arrow|^airport$/;
  const BLD = { light: '#e6e5df', dark: '#1d2027' };

  function enhance(map, theme) {
    const style = map.getStyle(), layers = style.layers || [];
    for (const l of layers) {
      if (HIDE.test(l.id)) { try { map.setLayoutProperty(l.id, 'visibility', 'none'); } catch (e) {} continue; }
      for (const [re, prop, val] of PAL[theme] || []) {
        if (re.test(l.id) && prop.startsWith(l.type + '-')) { try { map.setPaintProperty(l.id, prop, val); } catch (e) {} }
      }
    }
    lienzo(map, theme, layers);
    // Mapa siempre en 2D desde arriba: sin edificios 3D (son lo más pesado de dibujar y daban tirones al arrastrar).
    // Los edificios se ven planos a cualquier zoom.
    for (const l of layers) {
      if (l.type === 'fill-extrusion') { try { map.removeLayer(l.id); } catch (e) {} }
      else if (l.type === 'fill' && /^building/.test(l.id)) { try { map.setLayerZoomRange(l.id, l.minzoom || 13, 24); map.setPaintProperty(l.id, 'fill-color', BLD[theme]); } catch (e) {} }
    }
  }
  // ---------------- Mapa sin conexión ----------------
  // Todo lo del mapa base (estilo, teselas, letras, iconos) pasa por el protocolo «pmc://», que lo guarda en el móvil
  // (Cache Storage). Las teselas se sirven primero de lo guardado (son fijas); el estilo, primero de internet.
  // Así, lo que ya has visto (y la zona que descargues) se ve aunque no haya cobertura.
  const CACHE = 'pm-mapa-v1';
  const P = 'pmc://';
  const isTile = (u) => /\.(pbf|mvt|png|webp|jpg)(\?|$)/.test(u) || /\/\d+\/\d+\/\d+/.test(u);
  // La ruta de las teselas lleva la fecha de la versión del mapa (…/planet/20261025_080012_pt/14/…) y OpenFreeMap la cambia cada
  // semana. Se guardan sin esa fecha: si no, la zona descargada dejaba de verse en cuanto cambiaba la ruta, y se volvía a bajar todo.
  const clave = (u) => u.replace(/\/planet\/\d{8}_\d+_[a-z]+\//, '/planet/');
  const VIGENCIA = 60 * 86400000;   // una tesela guardada se renueva a los 60 días (si hay cobertura; sin ella, sirve la que haya)
  const plazo = (ms) => (window.AbortSignal && AbortSignal.timeout ? { signal: AbortSignal.timeout(ms) } : {});
  // info (opcional): se apunta si la pieza ha quedado guardada en el móvil (guardada) o no existe (vacia)
  async function cachedFetch(url, tileFirst, info) {
    const key = clave(url);
    let c = null, copia = null;
    // (un almacén averiado o bloqueado no puede dejar sin mapa teniendo cobertura: se sigue por la red, sin guardar)
    try { c = window.caches ? await caches.open(CACHE) : null; copia = c ? (await c.match(key)) || (key !== url ? await c.match(url) : null) : null; }
    catch (e) { c = null; copia = null; }
    if (copia && tileFirst && Date.now() - (+copia.headers.get('x-pm-t') || 0) < VIGENCIA) { if (info) info.guardada = true; return copia.arrayBuffer(); }
    try {
      // (con una copia a mano no se espera a una red floja: arrancar con poca cobertura era quedarse minutos sin mapa)
      const r = await fetch(url, plazo(copia ? 6000 : 20000));
      if (r.ok) {
        const buf = await r.arrayBuffer();
        if (c) {
          const puesto = c.put(key, new Response(buf.slice(0), { headers: { 'Content-Type': r.headers.get('content-type') || 'application/octet-stream', 'x-pm-t': String(Date.now()) } }));
          if (info) { try { await puesto; info.guardada = true; } catch (e) { /* sin sitio: se ve, pero no queda guardada */ } } else puesto.catch(() => {});
        }
        return buf;
      }
      if (!copia && (r.status === 404 || r.status === 204)) { if (info) info.vacia = true; return new ArrayBuffer(0); }
    } catch (e) {}
    if (copia) { if (info) info.guardada = true; return copia.arrayBuffer(); }
    throw new Error('Sin conexión y sin copia de ' + url);
  }
  const pre = (u) => (typeof u === 'string' && /^https?:/.test(u) ? P + u : u);
  function rewrite(j) {
    if (j && j.sources) for (const k in j.sources) { const sr = j.sources[k]; if (sr.url) sr.url = pre(sr.url); if (sr.tiles) sr.tiles = sr.tiles.map(pre); }
    if (j && j.glyphs) j.glyphs = pre(j.glyphs);
    if (j && j.sprite) j.sprite = Array.isArray(j.sprite) ? j.sprite.map((x) => Object.assign({}, x, { url: pre(x.url) })) : pre(j.sprite);
    if (j && j.tiles) j.tiles = j.tiles.map(pre);
    return j;
  }
  let protoOn = false;
  function enableOffline() {
    if (protoOn || !window.maplibregl || !maplibregl.addProtocol) return false;
    maplibregl.addProtocol('pmc', async (params) => {
      const url = params.url.slice(P.length);
      const buf = await cachedFetch(url, isTile(url) || /fonts|sprite/.test(url));
      if (params.type === 'json') {
        if (!buf.byteLength) throw new Error('Sin datos de ' + url);   // (respuesta vacía: un error claro, no «Unexpected end of JSON»)
        return { data: rewrite(JSON.parse(new TextDecoder().decode(buf))) };
      }
      return { data: buf };
    });
    protoOn = true;
    return true;
  }
  const styleURL = (theme) => (enableOffline() ? P + URL[theme] : URL[theme]);

  // Descarga la zona alrededor de un punto (radio en km) para usarla sin conexión: teselas del mapa base (zoom 12-16),
  // letras y los iconos del estilo. progress(hechas, total).
  async function prefetch(center, km, theme, progress) {
    const getJSON = async (u) => JSON.parse(new TextDecoder().decode(await cachedFetch(u)));
    const style = await getJSON(URL[theme]);
    const urls = new Set();
    for (const sr of Object.values(style.sources || {})) {
      let tpl = sr.tiles && sr.tiles[0];
      if (!tpl && sr.url) { try { tpl = ((await getJSON(sr.url)).tiles || [])[0]; } catch (e) {} }
      if (!tpl || sr.type !== 'vector') continue;
      const maxz = Math.min(sr.maxzoom || 14, 16);
      const dLat = km / 111.32, dLon = km / (111.32 * Math.cos(center[0] * Math.PI / 180));
      for (let z = 10; z <= maxz; z++) {
        const t = (lat, lon) => { const n = 2 ** z; return [Math.floor((lon + 180) / 360 * n), Math.floor((1 - Math.log(Math.tan(lat * Math.PI / 180) + 1 / Math.cos(lat * Math.PI / 180)) / Math.PI) / 2 * n)]; };
        const [x0, y0] = t(center[0] + dLat, center[1] - dLon), [x1, y1] = t(center[0] - dLat, center[1] + dLon);
        for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) urls.add(tpl.replace('{z}', z).replace('{x}', x).replace('{y}', y));
      }
    }
    // letras (rangos latinos) de las fuentes que usa el estilo
    const fonts = new Set();
    (style.layers || []).forEach((l) => { const f = l.layout && l.layout['text-font']; if (Array.isArray(f) && typeof f[0] === 'string') fonts.add(f.join(',')); });
    if (style.glyphs) fonts.forEach((f) => ['0-255', '256-511', '8192-8447'].forEach((r) => urls.add(style.glyphs.replace('{fontstack}', encodeURIComponent(f)).replace('{range}', r))));
    if (typeof style.sprite === 'string') ['', '@2x'].forEach((x) => { urls.add(style.sprite + x + '.json'); urls.add(style.sprite + x + '.png'); });
    // (cuenta lo que ha quedado guardado de verdad, no lo que se ha pedido: una pieza que falla, o que no cabe, no está)
    const list = [...urls]; let done = 0, ok = 0;
    const worker = async () => { while (list.length) { const u = list.pop(), info = {}; try { await cachedFetch(u, true, info); } catch (e) {} if (info.guardada || info.vacia) ok++; done++; progress && progress(done, urls.size); } };
    await Promise.all(Array.from({ length: 6 }, worker));
    return { total: urls.size, ok, fallidas: urls.size - ok };
  }
  // El mapa guardado no puede crecer sin fin: OpenFreeMap cambia la ruta de sus teselas cada semana y las de antes se quedaban
  // ahí, ocupando el móvil para siempre. Una vez por semana se quitan las más antiguas.
  async function podar(max = 6000) {
    if (!window.caches) return 0;
    let last = 0; try { last = +localStorage.getItem('pintamapa_poda') || 0; } catch (e) {}
    if (Date.now() - last < 7 * 86400000) return 0;
    try { localStorage.setItem('pintamapa_poda', String(Date.now())); } catch (e) {}
    // (solo teselas: el estilo, las letras y los iconos son lo primero que se guardó y eran lo primero que se borraba; sin
    // ellos el mapa sin conexión no se dibuja —informe de Gemini, 20-nov-2026—)
    // (el estilo de OpenFreeMap es «…/styles/liberty» y la descripción de teselas «…/planet», sin «.json»: también fijos)
    const fijo = (u) => /fonts|glyphs|sprite|\/styles\/|\/planet(\?|$)|\.json(\?|$)/.test(u);
    const c = await caches.open(CACHE), keys = (await c.keys()).filter((k) => !fijo(k.url)), sobran = keys.slice(0, Math.max(0, keys.length - max));
    for (const k of sobran) await c.delete(k);
    return sobran.length;
  }
  async function cacheInfo() {
    if (!window.caches) return { n: 0, mb: 0 };
    const c = await caches.open(CACHE), keys = await c.keys();
    let est = null; try { est = navigator.storage && navigator.storage.estimate ? await navigator.storage.estimate() : null; } catch (e) {}
    return { n: keys.length, mb: est && est.usage ? est.usage / 1048576 : null };
  }
  return { URL, enhance, styleURL, enableOffline, prefetch, cacheInfo, podar, _clave: clave, _cachedFetch: cachedFetch };
})();
