// PintaMapa — mapa, movimiento (GPS o simulación), render e interfaz
(function () {
  const W = PM.world, G = PM.game, S = () => PM.state.data;
  const $ = (s) => document.querySelector(s);
  const esc = (t) => String(t == null ? '' : t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const isNative = !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());

  // radios del pintado: los del motor de pintado (www/js/pintado.js), en un solo sitio
  const PAINT_RADIUS = PM.pintado.R.CALLE;      // m: margen para el error del GPS (calle por la que vas). Ajustado con pruebas de GPS realista (tests/pruebas-navegador.js)
  const TRAIL_RADIUS = PM.pintado.R.SENDERO;      // m: en senderos (GPS peor entre árboles)
  const ACERA_RADIUS = PM.pintado.R.ACERA;      // m: por la acera de una calle con aceras anchas, si es la calle más cercana y vas en paralelo (18 → 25 el 1-dic-2026: Carrer de l'Acer)
  const PAINT_CORE = PM.pintado.R.NUCLEO;        // m: parado o sin dirección conocida, se pinta solo lo que pisas
  const WIDE_RADIUS = PM.pintado.R.AVENIDA;       // m: en avenidas anchas basta una acera para pintar ambas calzadas
  const CAPTURE_RADIUS = 30;    // m: hay que estar así de cerca de un monumento…
  const CAPTURE_SECONDS = 10;   // …durante este tiempo para capturarlo (no vale pasar de largo)
  const CAPTURE_EXIT = 40;      // m: margen para que un salto del GPS no cancele la captura
  const AURA_RADIUS = 80;       // m de "aura" de monumento (puntos x2)
  const MAX_SPEED = PM.pintado.SEG.VMAX;        // m/s (~20 km/h, lo más rápido que corre una persona): más rápido no pinta (bici, patinete, coche)

  // Punto de inicio del mapa cuando aún no hay ninguna posición: un sitio público y céntrico. NUNCA la calle de nadie: este archivo
  // se publica (auditoría de la 0.9.82, PRIV-02). En el PC se sigue abriendo donde lo dejaste (lastPos)
  const HOME = [41.38365, 2.17617];
  const PRESETS = [
    { name: 'Madrid · Puerta del Sol', p: [40.41688, -3.70379] },
    { name: 'Toledo · Catedral', p: [39.85716, -4.02393] },
    { name: 'Sevilla · Giralda', p: [37.38614, -5.99252] },
    { name: 'Salamanca · Plaza Mayor', p: [40.96498, -5.66406] },
    { name: 'Granada · Catedral', p: [37.17644, -3.59900] },
    { name: 'Barcelona · Barri Gòtic', p: [41.38365, 2.17617] },
    { name: 'Valencia · Ayuntamiento', p: [39.46975, -0.37641] },
    { name: 'Santiago · Obradoiro', p: [42.88050, -8.54569] },
    { name: 'Ciudad Demo (sin internet)', p: [39.6025, -3.0035], demo: true },
  ];

  // ---------------- Mapa (MapLibre: mapa vectorial con estilo propio, dibujado por la tarjeta gráfica) ----------------
  // Mapa base de OpenFreeMap (datos de OpenStreetMap, gratis y sin clave). Encima, capas propias: calles jugables,
  // lo pintado (con intensidad por pasadas), contornos de barrio, zonas evitadas y halos de conquista.
  const start = S().lastPos || HOME;
  const ll = (p) => [p[1], p[0]];   // el juego usa [lat, lon]; MapLibre, [lon, lat]
  let curStyle = S().theme === 'dark' ? 'dark' : 'light';
  const map = new maplibregl.Map({ container: 'map', style: PM.mapStyle.styleURL(curStyle), center: ll(start), zoom: 17, attributionControl: false,
    dragRotate: false, pitchWithRotate: false, touchPitch: false, maxPitch: 0, pitch: 0, fadeDuration: 0, renderWorldCopies: false,
    pixelRatio: Math.min(1.75, window.devicePixelRatio || 1) });   // a más de 2× no se nota y cuesta mucho al móvil
  // ¿el dedo está moviendo el mapa? (mientras, ni la brújula ni la cámara lo mueven: si no, se pelean y va a tirones)
  let userGesture = false, gestureEnd = 0;
  map.on('movestart', (e) => { if (e.originalEvent) userGesture = true; });
  map.on('moveend', () => { if (userGesture) { userGesture = false; gestureEnd = performance.now(); } });
  // dedos sobre el mapa: mientras haya alguno (sobre todo al hacer pinza) la cámara que te sigue NO toca el mapa;
  // si lo hiciera cortaría el gesto a medias y el zoom costaría mucho
  let touching = 0;
  const tcont = map.getCanvasContainer();
  tcont.addEventListener('touchstart', (e) => { touching = e.touches.length; }, { passive: true });
  const tEnd = (e) => { touching = e.touches.length; if (!touching) gestureEnd = performance.now(); };
  tcont.addEventListener('touchend', tEnd, { passive: true });
  tcont.addEventListener('touchcancel', tEnd, { passive: true });
  const gestureBusy = () => touching > 0 || userGesture || performance.now() - gestureEnd < 400;
  // edificios 3D solo con el mapa inclinado (modo rumbo): de frente no se ven y son lo más pesado de dibujar
  function set3D(on) {
    if (!mapReady) return;
    for (const l of map.getStyle().layers || []) if (l.type === 'fill-extrusion') map.setLayoutProperty(l.id, 'visibility', on ? 'visible' : 'none');
  }
  map.touchZoomRotate.disableRotation();
  // si el hueco del mapa cambia de tamaño (pantalla de inicio, giro, teclado…), el mapa se reajusta
  if (window.ResizeObserver) new ResizeObserver(() => { map.resize(); padCache.t = 0; }).observe(map.getContainer());
  // sin la «i» de créditos en el mapa (molestaba): los créditos de OpenStreetMap y OpenFreeMap están en la pantalla de inicio
  let mapReady = false;
  const FC = (features) => ({ type: 'FeatureCollection', features });
  const lineF = (pts, props) => ({ type: 'Feature', properties: props || {}, geometry: { type: 'LineString', coordinates: pts.map(ll) } });
  const multiF = (pieces, props) => pieces.length ? { type: 'Feature', properties: props || {}, geometry: { type: 'MultiLineString', coordinates: pieces.map((p) => p.pts.map(ll)) } } : null;
  const circlePoly = (c, r, props) => {
    const out = [];
    for (let i = 0; i <= 48; i++) { const a = i / 48 * 2 * Math.PI; out.push(ll(PM.geo.offset(c, Math.cos(a) * r, Math.sin(a) * r))); }
    return { type: 'Feature', properties: props || {}, geometry: { type: 'Polygon', coordinates: [out] } };
  };
  const SRC = ['pm-streets', 'pm-casi', 'pm-painted', 'pm-fresh', 'pm-barrios', 'pm-terr', 'pm-halos', 'pm-fx', 'pm-fxline', 'pm-lms', 'pm-mano'];
  let FUN = null;   // foto de perfil (js/fun.js)
  const srcData = {}; SRC.forEach((id) => (srcData[id] = FC([])));
  function setSrc(id, fc) { srcData[id] = fc; const src = mapReady && map.getSource(id); if (src) src.setData(fc); }
  // grosor según el zoom (las salidas pueden depender de datos: p. ej. la intensidad de la pasada)
  const zw = (a, b, c, f) => ['interpolate', ['exponential', 1.6], ['zoom'], 13, f ? ['*', a, f] : a, 17, f ? ['*', b, f] : b, 20, f ? ['*', c, f] : c];
  const paintExpr = () => ['match', ['get', 'h'], 1, heatColor(1), 2, heatColor(2), 3, heatColor(3), paintColor()];
  const curBarrioCol = () => (S().theme === 'dark' ? '#94a3b8' : '#475569');
  function addOverlay() {
    for (const id of SRC) if (!map.getSource(id)) map.addSource(id, { type: 'geojson', data: srcData[id], tolerance: 0.25 });
    const firstSym = (map.getStyle().layers || []).find((l) => l.type === 'symbol');   // lo pintado, por debajo de los nombres de calle
    const add = (l, top) => { if (!map.getLayer(l.id)) map.addLayer(l, top ? undefined : firstSym && firstSym.id); };
    const round = { 'line-cap': 'round', 'line-join': 'round' };
    // (lo que falta por pintar, visible: gris pizarra y más grueso que las aceras punteadas del mapa base; antes gris al 0,38 y casi
    // no se distinguía —revisión de interfaz v0.9.44, UI-09—)
    const oscuro = S().theme === 'dark';
    add({ id: 'pm-streets', type: 'line', source: 'pm-streets', filter: ['!=', ['get', 't'], 1], layout: round, paint: { 'line-color': oscuro ? '#4d5461' : '#b3b6bd', 'line-opacity': 0.9, 'line-width': zw(1, 3, 7) } });   // (lienzo 7-dic-2026: gris neutro, sin tinte azul: el único color es el tuyo)
    // «casi lo tienes»: las calles sin pintar que te faltan para la siguiente meta del barrio, en ámbar discontinuo (el color de los
    // objetivos: en tu color se confundían con lo ya pintado)
    add({ id: 'pm-casi', type: 'line', source: 'pm-casi', layout: { 'line-join': 'round' }, paint: { 'line-color': '#f59e0b', 'line-opacity': 0.95, 'line-width': zw(1.6, 4.5, 10), 'line-dasharray': [1.4, 1.1] } });
    add({ id: 'pm-trails', type: 'line', source: 'pm-streets', filter: ['==', ['get', 't'], 1], paint: { 'line-color': '#9a8a66', 'line-opacity': 0.85, 'line-width': zw(0.8, 2.2, 4), 'line-dasharray': [1.5, 2] } });
    // barrios conquistados: sin mancha de color (1-dic-2026, el usuario: «no me gusta esa mancha… el contorno con una línea más
    // gruesa pero que no sea poligonal, que sea algo artístico»). Su contorno, suavizado, en el color de su rango: un halo difuminado
    // como de acuarela, la línea y una costura blanca, como el pespunte de la cinta de una medalla. La medalla, en su botón redondo
    const rkCol = ['match', ['get', 'rk'], 1, PM.RANKS[1].color, 2, PM.RANKS[2].color, 3, PM.RANKS[3].color, PM.RANKS[0].color];
    // (la línea, en el tono oscuro de cada metal: la plata clara se perdía sobre el gris del mapa; el halo, en el claro)
    const rkTinta = ['match', ['get', 'rk'], 1, '#5f6b7a', 2, '#a87a00', 3, '#7e22ce', '#9a5520'];
    // límites de barrio (actual y conquistados): siempre debajo de lo pintado, de nombres de calle y de iconos
    add({ id: 'pm-barrio-cur', type: 'line', source: 'pm-barrios', filter: ['==', ['get', 'c'], 0], layout: { 'line-join': 'round' },
      paint: { 'line-color': curBarrioCol(), 'line-opacity': 0.42, 'line-width': zw(1, 1.5, 2.2), 'line-dasharray': [2.5, 2.5] } });
    add({ id: 'pm-barrio-conq-halo', type: 'line', source: 'pm-barrios', filter: ['==', ['get', 'c'], 1], layout: round,
      paint: { 'line-color': rkCol, 'line-opacity': 0.45, 'line-width': zw(6, 14, 24), 'line-blur': zw(3, 7, 12) } });
    add({ id: 'pm-barrio-conq', type: 'line', source: 'pm-barrios', filter: ['==', ['get', 'c'], 1], layout: round,
      paint: { 'line-color': rkTinta, 'line-opacity': 0.95, 'line-width': zw(2.4, 4.8, 8, ['+', ['case', ['==', ['get', 'cur'], 1], 1.15, 1], ['*', 0.12, ['get', 'rk']]]) } });
    add({ id: 'pm-barrio-conq-costura', type: 'line', source: 'pm-barrios', filter: ['==', ['get', 'c'], 1], layout: round,
      paint: { 'line-color': '#ffffff', 'line-opacity': 0.85, 'line-width': zw(0.6, 1.3, 2), 'line-dasharray': [1.6, 2.4] } });
    // (lo pintado resalta siempre: en claro con un filo blanco debajo —al sol, sobre el beige—; en oscuro, halo más fuerte y línea
    // 1 px más gruesa. UI-02)
    // (lienzo, 7-dic-2026: la pintura, más gruesa y con más halo: es lo único con color fuerte de la pantalla)
    add({ id: 'pm-glow', type: 'line', source: 'pm-painted', layout: round, paint: { 'line-color': paintColor(), 'line-opacity': oscuro ? 0.4 : 0.26, 'line-width': zw(6, 20, 40), 'line-blur': zw(3, 8, 16) } });
    if (!oscuro) add({ id: 'pm-paint-filo', type: 'line', source: 'pm-painted', layout: round, paint: { 'line-color': '#ffffff', 'line-opacity': 0.9, 'line-width': zw(3.6, 10, 19, ['+', 1, ['*', 0.2, ['get', 'h']]]) } });
    add({ id: 'pm-paint', type: 'line', source: 'pm-painted', layout: round, paint: { 'line-color': paintExpr(), 'line-width': oscuro ? zw(2.6, 7.5, 15, ['+', 1, ['*', 0.2, ['get', 'h']]]) : zw(2.2, 7, 15, ['+', 1, ['*', 0.2, ['get', 'h']]]) } });
    add({ id: 'pm-fresh', type: 'line', source: 'pm-fresh', layout: round, paint: { 'line-color': ['get', 'c'], 'line-opacity': ['get', 'o'], 'line-width': zw(2.2, 7, 15, ['get', 'k']), 'line-blur': zw(1, 3, 6) } });
    // halo de los conquistados: simbólico (tamaño fijo en pantalla, no el radio real); solo mientras pintas.
    // Las ondas y el latido de los imprescindibles van aparte, con CSS (fxSync): así el mapa no se redibuja sin parar.
    const haloVis = { visibility: haloOn ? 'visible' : 'none' };
    add({ id: 'pm-halo-fill', type: 'circle', source: 'pm-halos', layout: haloVis, paint: { 'circle-radius': haloR(1), 'circle-color': haloCol(), 'circle-opacity': ['case', ['==', ['get', 'm'], 1], 0.16, 0.2],
      'circle-stroke-color': haloCol(), 'circle-stroke-width': 1.5, 'circle-stroke-opacity': 0.6, 'circle-pitch-alignment': 'map' } });
    // efecto de conquista (ola de color + contorno brillante)
    add({ id: 'pm-fx-fill', type: 'fill', source: 'pm-fx', paint: { 'fill-color': paintColor(), 'fill-opacity': ['get', 'o'] } });
    add({ id: 'pm-fx-line', type: 'line', source: 'pm-fxline', layout: round, paint: { 'line-color': paintColor(), 'line-width': ['get', 'w'], 'line-opacity': ['get', 'o'], 'line-blur': 1.5 } }, true);
    // pintar a mano: el tramo que se pintaría, en amarillo (distinto de tu color: se ve qué es lo nuevo)
    add({ id: 'pm-mano', type: 'line', source: 'pm-mano', layout: round, paint: { 'line-color': '#facc15', 'line-width': zw(4, 9, 16), 'line-opacity': 0.9 } }, true);
    add({ id: 'pm-lms', type: 'symbol', source: 'pm-lms', layout: { 'icon-image': ['get', 'icon'], 'icon-allow-overlap': true, 'icon-ignore-placement': true,
      'symbol-sort-key': ['get', 'z'], 'icon-size': ['interpolate', ['linear'], ['zoom'], 12, 0.55, 15, 0.85, 17, 1] } }, true);
  }
  map.on('style.load', () => { mapReady = true; PM.mapStyle.enhance(map, curStyle); iconMade.clear(); addOverlay(); set3D(false); flushLandmarks(true); if (placesOff) setPlaces(true, true); pintarTesoros(); });

  function paintColor() { return S().color; }
  function applyTheme() {
    const dark = S().theme === 'dark';   // claro por defecto
    document.body.classList.toggle('dark', dark);
    document.querySelector('meta[name=theme-color]').setAttribute('content', dark ? '#0d0f17' : '#f4f6fb');
    // (desde Android 15 la app se dibuja por debajo de las barras del sistema: sus iconos, según el tema de la app y no el del móvil)
    const barras = isNative && window.Capacitor.Plugins && window.Capacitor.Plugins.SystemBars;
    if (barras) barras.setStyle({ style: dark ? 'DARK' : 'LIGHT' }).catch(() => {});
    const want = dark ? 'dark' : 'light';
    if (want !== curStyle) { curStyle = want; mapReady = false; map.setStyle(PM.mapStyle.styleURL(want), { diff: false }); }   // carga limpia: así salta 'style.load' y se vuelven a poner las capas
  }
  applyTheme();

  // Calles jugables y lo pintado: todo en dos capas (se reconstruyen como mucho cada 0,4 s mientras pintas)
  const rendered = new Set();
  let streetsDirty = false, paintedDirty = false, lastPaintFlush = 0;
  let paintedF = [], paintedAdd = false;   // lo pintado ya convertido (al pintar solo se añade el tramo nuevo)
  // solo se dibujan las zonas a menos de VIEW_R celdas (~3 km) de lo que estás mirando: aunque hayas viajado, el mapa no se carga
  const VIEW_R = 3;
  function nearView(key, r = VIEW_R) {
    const c = map.getCenter(), [i, j] = key.split('_').map(Number);
    return Math.abs(i - Math.floor(c.lat / W.TILE)) <= r && Math.abs(j - Math.floor(c.lng / W.TILE)) <= r;
  }
  // ---------------- Lo pintado y lo conquistado, visibles SIEMPRE y en cualquier lugar del mundo ----------------
  // La forma de cada calle que pintas y el contorno de cada barrio que conquistas se guardan aparte en el móvil
  // (base de datos ligera, ~40 bytes por tramo). Así el mapa los dibuja aunque esa zona no esté cargada en memoria:
  // puedes revisar todo lo tuyo desde cualquier sitio y con cualquier zoom, y las zonas lejanas se pueden
  // descargar de la memoria sin que desaparezca nada de lo que ves.
  const pgeo = new Map(), pgeoTile = new Map(), pgeoNew = new Set();   // id -> {k, p}; zona -> ids; zonas por guardar
  let bgeo = {};   // barrio conquistado -> { name, segs, pos }
  let pgeoTimer = null, harvested = {}, geoReady = false;
  const H_KEY = 'pintamapa_geo_h_' + (PM.player ? PM.player.slug : '') + '_' + PM.profile;   // (por pintor: cada uno recoge lo suyo)
  try { harvested = JSON.parse(localStorage.getItem(H_KEY) || '{}'); } catch (e) {}
  const idbReq = (r) => new Promise((ok, ko) => { r.onsuccess = () => ok(r.result); r.onerror = () => ko(r.error); });
  // (una transacción solo está escrita cuando termina: oncomplete; si falla o se aborta, error)
  const idbDone = (tx) => new Promise((ok, ko) => { tx.oncomplete = () => ok(); tx.onerror = () => ko(tx.error || new Error('IndexedDB')); tx.onabort = () => ko(tx.error || new Error('IndexedDB')); });
  let geoDbP = null, geoFlushing = false;
  const geoDb = () => geoDbP || (geoDbP = new Promise((ok, ko) => {
    const r = indexedDB.open('pintamapa-geo', 1);
    r.onupgradeneeded = () => { r.result.createObjectStore('geo'); r.result.createObjectStore('meta'); };
    r.onsuccess = () => {
      const d = r.result;
      d.onclose = () => { geoDbP = null; };
      d.onversionchange = () => { d.close(); geoDbP = null; };
      ok(d);
    };
    r.onerror = () => { geoDbP = null; ko(r.error); };
  }));
  (async () => {
    try {
      const db = await geoDb(), st = db.transaction('geo').objectStore('geo');
      const [keys, vals] = await Promise.all([idbReq(st.getAllKeys()), idbReq(st.getAll())]);
      // (se mezcla con lo que se haya pintado mientras se leía: nada se pisa)
      keys.forEach((k, i) => { const set = pgeoTile.get(k) || new Set(); for (const [id, pts] of Object.entries(vals[i] || {})) { if (!pgeo.has(id)) pgeo.set(id, { k, p: pts }); set.add(id); } pgeoTile.set(k, set); });
      bgeo = Object.assign(PM.bgeoSano(await idbReq(db.transaction('meta').objectStore('meta').get('barrios'))), bgeo);
    } catch (e) { /* sin base de datos (navegador privado): se dibuja lo cargado, como antes */ }
    geoReady = true; if (typeof wakeLoop === 'function') wakeLoop();
    if (Object.keys(bgeo).length) geoDb().then((db) => db.transaction('meta', 'readwrite').objectStore('meta').put(bgeo, 'barrios')).catch(() => {});
    paintedDirty = true; renderBarrios();
  })();
  // ---------------- Informe del pintado (motor de pintado, 1-dic-2026) ----------------
  // Las lecturas en bruto del GPS de tus últimos 15 paseos (también las flojas) y los tramos que se pintaron en cada uno, guardados en
  // el móvil (IndexedDB aparte: no van a la nube ni a la copia). Con «Informe del pintado» (detalle del paseo) se mandan en un
  // archivo: con él se reproduce el paseo exacto con el motor y cualquier fallo se convierte en un caso de su colección de referencia
  let crudoP = null, crudo = null, crudoT = 0;
  const crudoDb = () => crudoP || (crudoP = new Promise((ok, ko) => {
    try { const r = indexedDB.open('pintamapa_crudo', 1); r.onupgradeneeded = () => r.result.createObjectStore('paseos'); r.onsuccess = () => ok(r.result); r.onerror = () => ko(r.error); } catch (e) { ko(e); }
  }));
  const crudoKey = (start) => (PM.player ? PM.player.slug : 'partida') + ':' + start;
  function crudoActual() {
    if (!session) return null;
    if (!crudo || crudo.start !== session.start) { crudo = { start: session.start, v: PM.VERSION && PM.VERSION.app, motor: PM.pintado.VERSION, lecturas: [], pintados: [] }; emparejo = null; }
    return crudo;
  }
  function anotarCrudo(c, t, acc, rec) {
    const k = crudoActual(); if (!k || k.lecturas.length > 40000 || !isFinite(c.latitude) || !isFinite(c.longitude)) return;
    const brg = c.bearing != null ? c.bearing : c.heading;
    k.lecturas.push([+c.latitude.toFixed(6), +c.longitude.toFixed(6), Math.round(acc), t, c.speed != null && isFinite(c.speed) ? +c.speed.toFixed(1) : null, brg != null && isFinite(brg) ? Math.round(brg) : null, rec ? 1 : 0]);
    if (Date.now() - crudoT > 30000) guardarCrudo();
  }
  function anotarPintado(pc, gemela) {
    const k = crudoActual(); if (!k || k.pintados.length > 20000) return;
    k.pintados.push([pc.id, Date.now(), gemela ? 1 : 0, pc.trail ? 1 : 0]);
  }
  async function guardarCrudo(fin) {
    crudoT = Date.now();
    const k = crudo; if (!k || !k.lecturas.length) return;
    try {
      const db = await crudoDb(), tx = db.transaction('paseos', 'readwrite'), st = tx.objectStore('paseos');
      if (emparejo && emparejo.est) k.motorEst = { lecturas: emparejo.est.lecturas, sinCalle: emparejo.est.sinCalle, rutas: emparejo.est.rutas, msMedia: emparejo.est.lecturas ? +(emparejo.est.ms / emparejo.est.lecturas).toFixed(2) : 0, msMax: +emparejo.est.msMax.toFixed(1) };
      st.put(k, crudoKey(k.start));
      if (fin) {   // (solo los 15 últimos paseos de este pintor)
        const r = st.getAllKeys();
        r.onsuccess = () => { const mias = (r.result || []).filter((x) => String(x).startsWith(crudoKey(''))).sort((a, b) => +String(a).split(':').pop() - +String(b).split(':').pop()); mias.slice(0, Math.max(0, mias.length - 15)).forEach((x) => st.delete(x)); };
      }
      await idbDone(tx);
    } catch (e) { /* sin almacén: el informe saldrá solo con el recorrido */ }
    if (fin) crudo = null;
  }
  // «Borrar partida»: lo que se guarda aparte de ella. Las formas de las calles pintadas son comunes a todos los pintores de este
  // móvil: solo se vacían si no queda otra partida que las use
  async function borrarRastro() {
    const vacia = async (abre, almacen, mias) => {
      const tx = (await abre).transaction(almacen, 'readwrite'), st = tx.objectStore(almacen);
      if (!mias) st.clear(); else { const q = st.getAllKeys(); q.onsuccess = () => (q.result || []).forEach((k) => { if (String(k).startsWith(mias)) st.delete(k); }); }
      await idbDone(tx);
    };
    crudo = null; clearTimeout(pgeoTimer); pgeoNew.clear();
    const mia = 'pintamapa_save_' + (PM.player ? PM.player.slug : '') + '_' + PM.profile, otras = Object.keys(localStorage).some((k) => /^pintamapa_save_/.test(k) && k !== mia && !/_(rota|bak|prev)/.test(k));
    const tareas = [vacia(crudoDb(), 'paseos', crudoKey('')), PM.cards.borrarFotos()];
    if (!otras) { pgeo.clear(); pgeoTile.clear(); bgeo = {}; tareas.push(vacia(geoDb(), 'geo'), vacia(geoDb(), 'meta')); }
    await Promise.allSettled(tareas);
    try { localStorage.removeItem(H_KEY); } catch (e) { /* sin almacenamiento */ }
  }
  async function leerCrudo(start) {
    if (crudo && crudo.start === start) return crudo;
    try { const db = await crudoDb(), tx = db.transaction('paseos'), r = tx.objectStore('paseos').get(crudoKey(start)); return await new Promise((ok) => { r.onsuccess = () => ok(r.result || null); r.onerror = () => ok(null); }); } catch (e) { return null; }
  }
  // el informe: el paseo, sus lecturas en bruto, lo que se pintó (con su forma) y las versiones de la app y del motor
  async function informePaseo(w) {
    const k = await leerCrudo(w.start);
    const forma = (id) => { const pc = W.pieces[id]; if (pc) return pc.pts.map((q) => [+q[0].toFixed(6), +q[1].toFixed(6)]); const g = pgeo.get(id); return g ? g.p : null; };
    const pintados = (k ? k.pintados : []).map(([id, t, gem, tr]) => ({ id, t, gemela: !!gem, camino: !!tr, pts: forma(id) }));
    return JSON.stringify({ tipo: 'informe-pintado', version: 1, app: PM.VERSION && PM.VERSION.app, motor: PM.pintado.VERSION, generado: new Date().toISOString(),
      paseo: { start: w.start, elapsed: w.elapsed, pausas: w.pausas || [], st: w.st, track: w.track, gps: (w.st && w.st.gps) || null },
      motorEst: (k && k.motorEst) || null, lecturas: k ? k.lecturas : [], formatoLecturas: ['lat', 'lon', 'precision_m', 'hora_ms', 'velocidad_ms', 'rumbo', 'recuperada_del_diario'], pintados,
      nota: k ? '' : 'Sin lecturas en bruto (paseo anterior al informe, o de otro móvil): solo va el recorrido.' });
  }
  function geoQuitar(id) {
    const g = pgeo.get(id); if (!g) return;
    pgeo.delete(id);
    const L = pgeoTile.get(g.k); if (L) L.delete(id);
    pgeoNew.add(g.k);   // (se vuelve a guardar la zona sin esa línea)
  }
  function geoAdd(pc) {
    if (!pc) return;
    // (ya guardado: solo se cambia si ahora el tramo está más completo, para reparar los que quedaron recortados)
    const ya = pgeo.get(pc.id);
    // (se repara si el nuevo es mejor en algo: más puntos O más largo. Con «o» en la condición de salir, un tramo recortado de 2
    // puntos no se reparaba nunca con el completo, también de 2 —informe de Gemini (2)—)
    if (ya && ya.p.length >= pc.pts.length && PM.geo.dist(ya.p[0], ya.p[ya.p.length - 1]) + 0.5 >= PM.geo.dist(pc.pts[0], pc.pts[pc.pts.length - 1])) return;
    pgeo.set(pc.id, { k: pc.tile, p: pc.pts.map((q) => [+q[0].toFixed(6), +q[1].toFixed(6)]) });
    (pgeoTile.get(pc.tile) || pgeoTile.set(pc.tile, new Set()).get(pc.tile)).add(pc.id);
    pgeoNew.add(pc.tile);
    clearTimeout(pgeoTimer); pgeoTimer = setTimeout(geoFlush, 3000);
  }
  async function geoFlush() {
    if (!pgeoNew.size || geoFlushing) return;
    if (!geoReady) { pgeoTimer = setTimeout(geoFlush, 2000); return; }   // primero hay que leer lo guardado
    geoFlushing = true;
    const tilesToWrite = [...pgeoNew]; pgeoNew.clear();
    try {
      // (se da por escrito solo cuando la base de datos lo confirma; si falla, esas zonas vuelven a la cola)
      const db = await geoDb(), tx = db.transaction('geo', 'readwrite'), st = tx.objectStore('geo');
      for (const k of tilesToWrite) { const o = {}; for (const id of pgeoTile.get(k) || []) { const g = pgeo.get(id); if (g) o[id] = g.p; } st.put(o, k); }
      await idbDone(tx);
    } catch (e) { tilesToWrite.forEach((k) => pgeoNew.add(k)); clearTimeout(pgeoTimer); pgeoTimer = setTimeout(geoFlush, 30000); }
    finally { geoFlushing = false; if (pgeoNew.size) { clearTimeout(pgeoTimer); pgeoTimer = setTimeout(geoFlush, 3000); } }
  }
  // guarda la forma de lo pintado de unas zonas recién cargadas (y las da por «recogidas»)
  function geoHarvest(keys) {
    const painted = S().painted;
    for (const k of keys) {
      const t = W.tiles[k];
      if (!t || !t.loaded) continue;
      for (const pc of t.pieces) if (painted[pc.id]) geoAdd(pc);
      harvested[k] = 1;
    }
    try { localStorage.setItem(H_KEY, JSON.stringify(harvested)); } catch (e) {}
  }
  // La zona de un barrio, para teñirla: anillos cerrados [lon, lat]. Con su contorno de OpenStreetMap, sus tramos unidos en
  // anillos; si el barrio es solo un punto en el mapa (la Gavarra), la envolvente de sus calles
  function anillosDe(segs) {
    const key = (q) => q[0].toFixed(6) + ',' + q[1].toFixed(6), libres = segs.map((s) => s.slice()), out = [];
    while (libres.length) {
      let ring = libres.shift();
      for (let g = 0; g < 500 && key(ring[0]) !== key(ring[ring.length - 1]); g++) {
        const fin = key(ring[ring.length - 1]), i = libres.findIndex((s) => key(s[0]) === fin || key(s[s.length - 1]) === fin);
        if (i < 0) break;
        const s = libres.splice(i, 1)[0]; ring = ring.concat(key(s[0]) === fin ? s.slice(1) : s.slice().reverse().slice(1));
      }
      if (ring.length > 3 && key(ring[0]) === key(ring[ring.length - 1])) out.push(ring.map((q) => [q[1], q[0]]));
    }
    return out;
  }
  function envolvente(pts) {   // [lon, lat] → polígono convexo cerrado
    pts = pts.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const cr = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]), lo = [], up = [];
    for (const p of pts) { while (lo.length >= 2 && cr(lo[lo.length - 2], lo[lo.length - 1], p) <= 0) lo.pop(); lo.push(p); }
    for (let i = pts.length - 1; i >= 0; i--) { const p = pts[i]; while (up.length >= 2 && cr(up[up.length - 2], up[up.length - 1], p) <= 0) up.pop(); up.push(p); }
    const h = lo.slice(0, -1).concat(up.slice(0, -1));
    return h.length >= 3 ? h.concat([h[0]]) : [];
  }
  function zonaDe(B) {
    if (B.segs && B.segs.length) { const r = anillosDe(B.segs); if (r.length) return r; }
    const pts = [];
    for (const x of B.pieces || []) { const pc = typeof x === 'string' ? W.pieces[x] : x; if (pc && pc.pts) for (const q of pc.pts) pts.push([q[1], q[0]]); }
    const h = pts.length >= 3 ? envolvente(pts) : [];
    return h.length ? [h] : [];
  }
  const geoSig = (ss) => {
    let n = 0; for (const a of ss || []) n += a.length;
    const p0 = ss && ss[0] && ss[0][0], pm = ss && ss[0] && ss[0][ss[0].length >> 1];
    return n + '|' + (p0 ? p0[0] + ',' + p0[1] : '') + '|' + (pm ? pm[0] + ',' + pm[1] : '');
  };
  function bgeoSave(B) {   // contorno de un barrio conquistado (simplificado)
    const segs = (B.segs || []).map((sg) => PM.simplifyTrack(sg.map((q) => [q[0], q[1]]), 4).map((q) => [+q[0].toFixed(5), +q[1].toFixed(5)]));
    const cur = bgeo[B.id], zona = zonaDe(B).map((r) => r.map((q) => [+q[0].toFixed(5), +q[1].toFixed(5)]));
    if (cur && cur.name === B.name && cur.pos && cur.segs.length === segs.length && (cur.zona || []).length === zona.length
      && geoSig(cur.segs) === geoSig(segs) && geoSig(cur.zona) === geoSig(zona)) return;
    bgeo[B.id] = { name: B.name, segs, pos: B.pos ? [+B.pos[0].toFixed(5), +B.pos[1].toFixed(5)] : null, zona };
    if (geoReady) geoDb().then((db) => db.transaction('meta', 'readwrite').objectStore('meta').put(bgeo, 'barrios')).catch(() => {});
  }
  // zonas (celdas de 0,01°) que se ven ahora en el mapa (con un margen)
  function viewTiles() {
    const b = map.getBounds(), T = W.TILE;
    const s0 = Math.floor(b.getSouth() / T) - 1, n0 = Math.floor(b.getNorth() / T) + 1, w0 = Math.floor(b.getWest() / T) - 1, e0 = Math.floor(b.getEast() / T) + 1;
    const inView = (k) => { const [i, j] = k.split('_').map(Number); return i >= s0 && i <= n0 && j >= w0 && j <= e0; };
    const out = new Set();
    for (const k of pgeoTile.keys()) if (inView(k)) out.add(k);
    for (const k of rendered) out.add(k);
    for (const k in S().paintedByTile) if (inView(k)) out.add(k);
    return out;
  }

  const tileFeat = {};   // zona -> calles ya convertidas (al volver a dibujar no se rehacen)
  function renderTile(key) {
    const t = W.tiles[key];
    if (!t || !(t.loaded || t.partial) || !nearView(key)) return;
    delete tileFeat[key];
    rendered.add(key); streetsDirty = true; paintedDirty = true;
    refreshFlag(key);
  }
  // al terminar de mover el mapa: entran las zonas cercanas cargadas y salen las lejanas
  function refreshView() {
    let changed = false;
    for (const k of [...rendered]) if (!nearView(k, VIEW_R + 2)) { rendered.delete(k); delete tileFeat[k]; changed = true; }   // margen: no se rehace al cruzar un borde
    for (const k in W.tiles) if (!rendered.has(k) && (W.tiles[k].loaded || W.tiles[k].partial) && nearView(k)) { rendered.add(k); changed = true; }
    if (changed) streetsDirty = true;
    paintedDirty = true;   // lo pintado de lo que ahora miras (sale del almacén aunque no esté cargado)
    wakeLoop();
  }
  map.on('moveend', () => { clearTimeout(viewTimer); viewTimer = setTimeout(refreshView, 250); });
  let viewTimer = null;
  function rebuildStreets() {
    const f = [];
    for (const k of rendered) {
      // una sola figura por zona (calles y senderos aparte), no una por tramo de 11 m: miles de objetos menos que
      // preparar y mandar al mapa cada vez que se carga una zona (se dibuja exactamente igual)
      if (!tileFeat[k]) {
        const pcs = W.tiles[k].pieces;
        tileFeat[k] = [multiF(pcs.filter((p) => !p.trail), null), multiF(pcs.filter((p) => p.trail), { t: 1 })].filter(Boolean);
      }
      for (const x of tileFeat[k]) f.push(x);
    }
    setSrc('pm-streets', FC(f));
  }
  function rebuildPainted() {
    const f = [], painted = S().painted;
    for (const k of viewTiles()) {   // por zona, una figura por intensidad (0-3) en vez de una por tramo
      const by = [[], [], [], []], t = W.tiles[k], seen = new Set();
      const isP = (id) => !!painted[id];
      if (t) for (const p of t.pieces) if (painted[p.id]) { const h = heatLevel(p.id); by[h].push(p.pts); seen.add(p.id); for (const j of W.joinsOf(p, isP)) by[h].push(j); }   // (y sus uniones de cruce: sin cortes)
      const ids = pgeoTile.get(k);
      if (ids) for (const id of ids) if (painted[id] && !seen.has(id) && pgeo.get(id)) by[heatLevel(id)].push(pgeo.get(id).p);
      by.forEach((list, h) => { if (list.length) f.push({ type: 'Feature', properties: { h }, geometry: { type: 'MultiLineString', coordinates: list.map((pts) => pts.map(ll)) } }); });
    }
    paintedF = f;
    setSrc('pm-painted', FC(f));
  }


  // ---------- Barrios reales: contorno del barrio donde estás y de los conquistados, con bandera ----------
  let curBarrio = null, ensureBT = 0;
  let flagTimer = null;
  function refreshFlag() { clearTimeout(flagTimer); flagTimer = setTimeout(renderBarrios, 120); }

  let flagMarkers = [];
  // ---------------- Rangos de barrio: bronce 60 % (conquista) · plata 80 % · oro 90 % · leyenda (100 % y todos sus lugares) ----------------
  const RANKS = PM.RANKS.map((r, i) => Object.assign({}, r, { min: [PM.RANK_MIN.barrio[0], PM.RANK_MIN.barrio[1], PM.RANK_MIN.barrio[2], 0.995][i], pts: [0, 1000, 1500, 3000][i] }));
  function rankOf(id) {
    const s = S(), r = (s.barrioRank || {})[id];
    if (r != null) return r;
    return (s.perfectB || {})[id] ? 2 : 0;   // partidas de antes: conquistado = bronce; al 100 % = oro (se recalcula al pasar por él)
  }
  let legendT = 0;
  // Conquistas y rangos de los barrios cargados, aunque no estés pintando en ellos ni tengas la pantalla encendida (22-dic-2026): antes la
  // conquista solo se miraba al pintar una calle del barrio con todas sus zonas ya cargadas, y el rango, solo del barrio donde estabas
  // con la pantalla encendida. Se mira tras cargar calles o pintar, como mucho cada 4 s
  let barriosPorVer = false, barriosT = 0;
  function verBarrios() {
    if (!barriosPorVer || !begun || Date.now() - barriosT < 4000) return;
    barriosPorVer = false; barriosT = Date.now();
    for (const id of G.revisarBarrios()) checkRank(id, G.barrioProgress(id), W.barrios[id]);
  }
  setInterval(verBarrios, 2000);
  function barrioPlacesDone(id) {   // ¿tienes todos los lugares de este barrio?
    const ids = Object.keys(W.landmarks).filter((k) => { const b = W.barrioAt(W.landmarks[k].pos); return b && b.id === id; });
    return ids.length > 0 && ids.every((k) => S().landmarks[k]);
  }
  function checkRank(id, pr, B) {
    const s = S();
    if (!s.conqueredB[id]) return;
    const cur = rankOf(id);
    let want = 0;
    for (let i = 1; i < 3; i++) if (pr >= RANKS[i].min) want = i;
    if (pr >= 0.995 && cur < 3 && Date.now() - legendT > 10000) { legendT = Date.now(); if (barrioPlacesDone(id)) want = 3; }
    if (want <= cur) { if ((s.barrioRank || {})[id] == null) { (s.barrioRank = s.barrioRank || {})[id] = cur; PM.state.save(); } return; }
    (s.barrioRank = s.barrioRank || {})[id] = want;
    const rt = (s.barrioRankT = s.barrioRankT || {})[id] = s.barrioRankT[id] || {}; for (let i = cur + 1; i <= want; i++) rt[i] = rt[i] || Date.now();
    const R = RANKS[want];
    let pts = 0; for (let i = cur + 1; i <= want; i++) pts += RANKS[i].pts;   // (si se salta un rango —de bronce a oro con el móvil en el bolsillo—, los puntos de los dos)
    if (pts) G.addXP(pts, 'rank');
    PM.state.save();
    renderBarrios();
    conquestFX(id);
    setTimeout(() => celebrate(B && B.name ? B.name : PM.t('Este barrio'), want === 3 ? `100 % pintado y todos sus lugares capturados. Eres leyenda del barrio. +${pts}` : `Has pintado el ${Math.round(R.min * 100)} % de sus calles. +${pts}`, R.ic, { conq: { kick: PM.t('¡Rango {b}!', { b: PM.t(R.name) }), col: R.color } }), 1900);
    G.checkAchievements();
  }

  // ---------------- Animación de conquista: ola de tu color desde ti por el barrio, contorno que brilla y fuegos artificiales ----------------
  function conquestFX(id) {
    const B = W.barrios[id];
    if (!B || !mapReady) return;
    const c = disp || pos;
    let R = 400;
    if (B.bbox) { const [s_, w_, n_, e_] = B.bbox; R = Math.max(...[[s_, w_], [s_, e_], [n_, w_], [n_, e_]].map((q) => PM.geo.dist(c, q))) + 40; }
    R = Math.min(R, 2500);
    try { map.setPaintProperty('pm-fx-fill', 'fill-color', paintColor()); map.setPaintProperty('pm-fx-line', 'line-color', paintColor()); } catch (e) {}
    const segs = B.segs || [];
    const t0 = performance.now(), DUR = 2600;
    if (fxRaf) cancelAnimationFrame(fxRaf);
    (function step(now) {
      const t = Math.min(1, (now - t0) / DUR);
      const e = 1 - Math.pow(1 - t, 3);
      const wave = [circlePoly(c, Math.max(5, R * e), { o: 0.42 * (1 - t) }), circlePoly(c, Math.max(4, R * e * 0.85), { o: 0.18 * (1 - t) })];
      setSrc('pm-fx', FC(t < 1 ? wave : []));
      const pulse = Math.sin(t * Math.PI * 3);
      setSrc('pm-fxline', FC(t < 1 ? segs.map((sg) => lineF(sg, { w: 3 + 9 * Math.abs(pulse), o: 0.9 * (1 - t * 0.6) })) : []));
      if (t < 1) fxRaf = requestAnimationFrame(step); else fxRaf = 0;
    })(t0);
    fireworks();
    PM.tacto.fuerte();
    // la cámara se aleja para que veas el barrio entero lleno de tu color; al cerrar la celebración (o a los 9 s) vuelve a ti
    if (B.bbox && !reduceMotion && !document.hidden) {
      const [s_, w_, n_, e_] = B.bbox;
      follow = false; zoomAround(); clearTimeout(recenterTimer);
      try { map.fitBounds([[w_, s_], [e_, n_]], { padding: { top: 120, bottom: Math.round(innerHeight * 0.42), left: 40, right: 40 }, duration: 1500, maxZoom: 17 }); } catch (e) {}
      recenterTimer = setTimeout(recenter, 9000); fxVuelta = true;
    }
  }
  let fxRaf = 0, fwRaf = 0, fxVuelta = false;
  // El trazo recién pintado «se seca»: nace 1,7 veces más ancho y más claro y en 0,7 s se asienta en la línea de verdad (revisión de
  // interfaz v0.9.44, mejora 7). Solo con la pantalla encendida y solo mientras quede algún tramo fresco: no anima nada en bucle
  let frescos = [], frescoRaf = 0;
  function trazoFresco(pts) {
    if (!mapReady || !pts || pts.length < 2) return;
    const c = paintColor().replace('#', ''), claro = c.length === 6 ? '#' + [0, 2, 4].map((i) => { const v = parseInt(c.substr(i, 2), 16); return Math.round(v + (255 - v) * 0.4).toString(16).padStart(2, '0'); }).join('') : paintColor();
    frescos.push({ pts, t0: performance.now(), c: claro });
    if (frescos.length > 12) frescos.shift();
    if (!frescoRaf) frescoRaf = requestAnimationFrame(function paso(now) {
      frescos = frescos.filter((x) => now - x.t0 < 900);
      setSrc('pm-fresh', FC(frescos.map((x) => { const e = 1 - Math.pow(1 - (now - x.t0) / 900, 2); return lineF(x.pts, { k: 2.4 - 1.4 * e, o: 0.95 * (1 - e), c: x.c }); })));
      frescoRaf = frescos.length && !document.hidden ? requestAnimationFrame(paso) : 0;
      if (!frescoRaf && frescos.length) { frescos = []; setSrc('pm-fresh', FC([])); }
    });
  }
  const reduceMotion = (() => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { return false; } })();
  function fireworks() {
    if (fwRaf) { cancelAnimationFrame(fwRaf); fwRaf = 0; }
    confettiRun++;   // (evita que confeti y fuegos se borren mutuamente en el mismo lienzo)
    if (reduceMotion) return;
    const cv = $('#confetti'), cx = cv.getContext('2d'), dpr = Math.min(2, devicePixelRatio || 1);
    const W0 = innerWidth, H0 = innerHeight;
    cv.width = W0 * dpr; cv.height = H0 * dpr; cv.style.width = W0 + 'px'; cv.style.height = H0 + 'px';
    cx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const cols = [paintColor(), '#facc15', '#22d3ee', '#f472b6', '#a3e635', '#ffffff'];
    const rockets = [], sparks = [];
    for (let i = 0; i < 6; i++) rockets.push({ x: W0 * (0.15 + Math.random() * 0.7), y: H0 + 10, vy: -(9 + Math.random() * 4), at: H0 * (0.18 + Math.random() * 0.3), d: i * 180, c: cols[i % cols.length] });
    const t0 = performance.now(), DUR = 3200;
    let last = t0;
    (function frame(now = performance.now()) {
      const k = Math.min(3, (now - last) / 16.7); last = now;
      const el = now - t0;
      cx.clearRect(0, 0, W0, H0);
      for (const r of rockets) {
        if (r.done || el < r.d) continue;
        r.y += r.vy * k; r.vy *= Math.pow(0.985, k);
        cx.fillStyle = '#fff'; cx.beginPath(); cx.arc(r.x, r.y, 2.5, 0, 7); cx.fill();
        if (r.y <= r.at) { r.done = true; for (let j = 0; j < 46; j++) { const a = j / 46 * Math.PI * 2, v = 2 + Math.random() * 4; sparks.push({ x: r.x, y: r.y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, l: 1, c: r.c }); } }
      }
      for (const p of sparks) {
        p.vy += 0.06 * k; p.x += p.vx * k; p.y += p.vy * k; p.vx *= Math.pow(0.98, k); p.l -= 0.014 * k;
        if (p.l <= 0) continue;
        cx.globalAlpha = Math.max(0, p.l); cx.fillStyle = p.c; cx.beginPath(); cx.arc(p.x, p.y, 2.6, 0, 7); cx.fill(); cx.globalAlpha = 1;
      }
      if (el < DUR) fwRaf = requestAnimationFrame(frame); else { fwRaf = 0; cx.clearRect(0, 0, W0, H0); }
    })();
  }

  // contorno sin esquinas de polígono: Chaikin (cada esquina se corta por el 25 % y el 75 % de sus lados), 3 vueltas. Los extremos se
  // quedan donde están (los tramos del contorno se tocan entre sí); un anillo cerrado se suaviza entero
  function suave(pts, vueltas = 3) {
    if (!pts || pts.length < 3) return pts;
    let L = pts;
    const cerrado = PM.geo.dist(pts[0], pts[pts.length - 1]) < 0.5;
    for (let v = 0; v < vueltas; v++) {
      const o = cerrado ? [] : [L[0]];
      for (let i = 0; i < L.length - 1; i++) {
        const a = L[i], b = L[i + 1];
        o.push([a[0] * 0.75 + b[0] * 0.25, a[1] * 0.75 + b[1] * 0.25], [a[0] * 0.25 + b[0] * 0.75, a[1] * 0.25 + b[1] * 0.75]);
      }
      if (cerrado) o.push(o[0]); else o.push(L[L.length - 1]);
      L = o;
    }
    return L;
  }
  function renderBarrios() {
    flagMarkers.forEach((m) => m.remove()); flagMarkers = [];
    const f = [], z = [];
    // (sin banderas en el mapa: se perdían entre los lugares. Cada barrio conquistado es su zona teñida del color de su rango,
    // con su contorno; la medalla, en su botón redondo)
    const zonaF = (rings, rk) => { for (const r of rings) { z.push({ type: 'Feature', properties: { rk }, geometry: { type: 'Polygon', coordinates: [r] } }); } };
    for (const B of Object.values(W.barrios)) {
      const conq = !!S().conqueredB[B.id], cur = B.id === curBarrio;
      if (conq) bgeoSave(B);
      const rk = conq ? rankOf(B.id) : 0;
      if (B.segs && (cur || conq)) B.segs.forEach((sg) => f.push(lineF(conq ? suave(sg) : sg, { c: conq ? 1 : 0, cur: cur ? 1 : 0, rk })));
      if (conq) {
        const rings = zonaDe(B); zonaF(rings, rk);
        if (!(B.segs && B.segs.length)) rings.forEach((r) => f.push(lineF(suave(r.map((q) => [q[1], q[0]])), { c: 1, cur: cur ? 1 : 0, rk })));   // (barrio que es solo un punto: el contorno es el de su zona)
      }
    }
    // los conquistados que no están cargados ahora (lejos, en otra ciudad, en otro país): con su contorno y su zona guardados
    for (const [id, g] of Object.entries(bgeo)) {
      if (W.barrios[id] || !S().conqueredB[id]) continue;
      const rk = rankOf(id);
      g.segs.forEach((sg) => f.push(lineF(suave(sg), { c: 1, cur: 0, rk })));
      zonaF(g.zona || [], rk);
      if (!g.segs.length) (g.zona || []).forEach((r) => f.push(lineF(suave(r.map((q) => [q[1], q[0]])), { c: 1, cur: 0, rk })));
    }
    setSrc('pm-barrios', FC(f));
    setSrc('pm-terr', FC(z));
  }

  function flushPaint() {
    if (document.hidden) return;
    const now = performance.now();
    if (streetsDirty) { streetsDirty = false; rebuildStreets(); }
    if (paintedDirty && now - lastPaintFlush > 400) { paintedDirty = false; paintedAdd = false; lastPaintFlush = now; rebuildPainted(); }
    else if (paintedAdd && now - lastPaintFlush > 400) { paintedAdd = false; lastPaintFlush = now; setSrc('pm-painted', FC(paintedF)); }
  }
  // intensidad del trazo según las pasadas: 1 vez = normal · 2-3 · 4-6 · 7+ = tu ruta habitual
  function heatLevel(id) { const n = (S().heat || {})[id] || 1; return n >= 7 ? 3 : n >= 4 ? 2 : n >= 2 ? 1 : 0; }
  // las calles que más repites: en claro el color se oscurece con cada pasada; en oscuro se ACLARA (antes también se oscurecía y
  // tus calles favoritas eran las que menos se veían de noche —UI-02—)
  function heatColor(l) {
    const c = paintColor().replace('#', ''), oscuro = S().theme === 'dark', k = (oscuro ? [0, 0.15, 0.3, 0.45] : [0, 0.2, 0.36, 0.5])[l];
    const ch = (i) => { const v = parseInt(c.substr(i, 2), 16); return Math.round(oscuro ? v + (255 - v) * k : v * (1 - k)).toString(16).padStart(2, '0'); };
    return c.length === 6 ? '#' + ch(0) + ch(2) + ch(4) : paintColor();
  }

  // IDENTIDAD (rediseño del 7-dic-2026): toda la interfaz lleva TU color de pintura —botones, pestaña activa, enlaces—, no un azul
  // cualquiera. Oscurecido lo justo para que el blanco encima se lea (contraste 4,5:1 como mínimo): un amarillo o un verde lima
  // claros se vuelven su versión tostada
  function acentoDe(hex) {
    const c = String(hex || '').replace('#', '');
    if (!/^[0-9a-f]{6}$/i.test(c)) return null;
    let rgb = [0, 2, 4].map((i) => parseInt(c.substr(i, 2), 16));
    const lum = (v) => { const [r, g, b] = v.map((x) => { x /= 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
    for (let i = 0; i < 30 && 1.05 / (lum(rgb) + 0.05) < 4.5; i++) rgb = rgb.map((x) => Math.round(x * 0.92));
    return '#' + rgb.map((x) => x.toString(16).padStart(2, '0')).join('');
  }
  function aplicarAcento() {
    const a = acentoDe(paintColor());
    // (en el html y en el body: «body.dark» pone su propio acento azul y, si no, taparía el tuyo)
    [document.documentElement, document.body].forEach((el) => (a ? el.style.setProperty('--accent', a) : el.style.removeProperty('--accent')));
  }
  let playerEl = null;
  function recolorAll() {
    if (mapReady) {
      const c = paintColor();
      [['pm-glow', 'line-color', c], ['pm-paint', 'line-color', paintExpr()], ['pm-barrio-cur', 'line-color', curBarrioCol()], ['pm-halo-fill', 'circle-color', haloCol()], ['pm-halo-fill', 'circle-stroke-color', haloCol()]]
        .forEach(([l, prop, v]) => map.getLayer(l) && map.setPaintProperty(l, prop, v));
    }
    renderBarrios();
    if (typeof flushLandmarks === 'function') flushLandmarks(true);   // los conquistados llevan tu color
    document.documentElement.style.setProperty('--paint', paintColor()); aplicarAcento();
    document.documentElement.style.setProperty('--fxc', paintColor());
    aplicarAcento();
    if (playerEl) { const dot = playerEl.querySelector('.dot'); if (dot) dot.textContent = G.currentPointer(); }
  }
  map.on('style.load', () => recolorAll());

  // Monumentos. Los conquistados (visitados) quedan para siempre en el mapa rellenos de tu color (los imprescindibles, de dorado).
  // Se dibujan como CAPA del mapa (iconos generados una vez y pintados por la tarjeta gráfica), no como cientos de
  // elementos sueltos que el móvil tendría que recolocar en cada fotograma al arrastrar: así el mapa va fluido.
  const lmHalos = {}, lmIndex = {};   // id -> { lm, got }
  const RCOL = { comun: '#9aa4b2', raro: '#3fa9ff', epico: '#b65cff', legendario: '#ffb700' };
  const iconMade = new Set();
  let iconPending = false, iconTimer = null;
  // cuando llegan las imágenes de los iconos, se redibujan los que salieron con el emoji del sistema
  function iconsReady() { if (!iconPending) return; clearTimeout(iconTimer); iconTimer = setTimeout(() => { iconPending = false; iconMade.forEach((k) => { try { map.removeImage(k); } catch (e) {} }); iconMade.clear(); flushLandmarks(true); }, 250); }
  function lmIcon(lm, got) {
    const must = !!(lm.must || (S().landmarks[lm.id] || {}).must);
    const key = 'pmi-' + (got ? 'g' + paintColor() : 'n') + '-' + lm.rarity + '-' + (lm.emoji || '') + (must ? '-m' : '');
    if (iconMade.has(key) && map.hasImage(key)) return key;
    const k = 2, size = (must ? 56 : 46) * k, cx = size / 2, r = (must ? 19 : 17) * k;
    const c = document.createElement('canvas'); c.width = size; c.height = size;
    const x = c.getContext('2d');
    // imprescindible: doble aro dorado con brillo
    if (must) {
      x.save(); x.shadowColor = 'rgba(250,204,21,.9)'; x.shadowBlur = 8 * k;
      x.beginPath(); x.arc(cx, cx, r + 6 * k, 0, 2 * Math.PI); x.fillStyle = '#facc15'; x.fill(); x.restore();
      x.beginPath(); x.arc(cx, cx, r + 3.4 * k, 0, 2 * Math.PI); x.fillStyle = '#b45309'; x.fill();
    }
    x.beginPath(); x.arc(cx, cx, r, 0, 2 * Math.PI);
    if (must && got) {   // imprescindible conquistado: relleno dorado (como los demás con tu color)
      const g = x.createRadialGradient(cx, cx - r * 0.3, r * 0.1, cx, cx, r);
      g.addColorStop(0, '#fff3b0'); g.addColorStop(0.55, '#fcd34d'); g.addColorStop(1, '#eab308');
      x.fillStyle = g;
    } else x.fillStyle = got ? paintColor() : '#ffffff';
    x.fill();
    x.lineWidth = 3 * k; x.strokeStyle = got ? '#ffffff' : (must ? '#fffbeb' : (RCOL[lm.rarity] || '#9aa4b2')); x.stroke();
    if (got && !must) { x.beginPath(); x.arc(cx, cx, r + 3 * k, 0, 2 * Math.PI); x.lineWidth = 2.5 * k; x.strokeStyle = paintColor(); x.stroke(); }
    x.textAlign = 'center'; x.textBaseline = 'middle';
    // iconos iguales en todos los móviles (Twemoji); mientras cargan, el emoji del sistema
    const emo = (e, px, ex, ey) => {
      const im = PM.emojiImg(e, iconsReady);
      if (im) x.drawImage(im, ex - px / 2, ey - px / 2, px, px);
      else { x.font = `${px}px "Noto Color Emoji","Apple Color Emoji","Segoe UI Emoji",sans-serif`; x.fillText(e, ex, ey + px * 0.05); if (PM.emojiURL(e)) iconPending = true; }
    };
    emo(lm.emoji || '📍', 19 * k, cx, cx);
    if (must) emo('⭐', 14 * k, 9 * k, 9 * k);
    try { if (map.hasImage(key)) map.removeImage(key); map.addImage(key, x.getImageData(0, 0, size, size), { pixelRatio: k }); iconMade.add(key); } catch (e) {}
    return key;
  }
  let lmDirty = false, lmFlushT = null;
  function placeLandmark(lm) {
    const got = !!S().landmarks[lm.id], prev = lmIndex[lm.id];
    // (también si el mismo lugar llega con otros datos: posición, nombre, tipo o rareza; antes el mapa seguía con los viejos)
    const otro = (a, b) => a.pos[0] !== b.pos[0] || a.pos[1] !== b.pos[1] || a.name !== b.name || a.emoji !== b.emoji || a.rarity !== b.rarity || !!a.must !== !!b.must;
    if (!prev || prev.got !== got || (prev.lm !== lm && otro(prev.lm, lm))) lmDirty = true;
    lmIndex[lm.id] = { lm, got };
    if (got && lmHalos[lm.id] && prev && prev.lm.pos && (prev.lm.pos[0] !== lm.pos[0] || prev.lm.pos[1] !== lm.pos[1])) delete lmHalos[lm.id];
    if (got && !lmHalos[lm.id]) {
      lmHalos[lm.id] = { type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: ll(lm.pos) } };
      setSrc('pm-halos', FC(Object.values(lmHalos)));
    }
    const h = lmHalos[lm.id], m = lm.must || (S().landmarks[lm.id] || {}).must ? 1 : 0;
    if (h && h.properties.m !== m) { h.properties.m = m; setSrc('pm-halos', FC(Object.values(lmHalos))); }
  }
  // Halo simbólico de los conquistados: un círculo de tu color y ondas que salen de él, en bucle, SOLO mientras pintas.
  // Parado o sin pintar, el lugar se ve conquistado (relleno de color) pero sin halo. En la versión web, nunca.
  let haloOn = false;
  const haloCol = () => ['case', ['==', ['get', 'm'], 1], '#eab308', paintColor()];   // imprescindibles: dorado
  function haloR(k) { return ['interpolate', ['linear'], ['zoom'], 12, 6 * k, 15, 13 * k, 17, 20 * k, 19, 26 * k]; }
  function stepHalos() {
    const want = PM.isNative && !!(session && !session.paused) && !placesOff && mapReady;
    if (want === haloOn) return;
    haloOn = want;
    if (map.getLayer('pm-halo-fill')) map.setLayoutProperty('pm-halo-fill', 'visibility', want ? 'visible' : 'none');
    fxSync();
  }
  // Latido de los imprescindibles sin conquistar (siempre) y ondas de los conquistados (pintando): marcadores con
  // animación CSS. Los anima la tarjeta gráfica sin tocar el mapa (antes, cambiar la capa 25 veces por segundo
  // obligaba a redibujarlo entero sin parar: más de la mitad del procesador y mucha batería).
  const fxMarks = new Map();
  let fxT = 0, guiaObj = null;
  function fxScale() {   // mismo tamaño que los iconos según el zoom
    const z = map.getZoom(), s = z <= 12 ? 0.55 : z <= 15 ? 0.55 + (z - 12) * 0.1 : z <= 17 ? 0.85 + (z - 15) * 0.075 : 1;
    map.getContainer().style.setProperty('--fxs', s.toFixed(3));
  }
  map.on('zoom', fxScale);
  function fxSync() {
    if (!mapReady) return;
    fxT = Date.now();
    const want = new Map();
    if (!placesOff) {
      const c = map.getCenter(), ctr = [c.lat, c.lng];
      const halos = [];
      for (const { lm, got } of Object.values(lmIndex)) {
        const must = !!(lm.must || (S().landmarks[lm.id] || {}).must);
        if (!got && (must || lm.id === guiaObj) && PM.geo.dist(lm.pos, ctr) < 5000) want.set('m' + lm.id, [lm, 'fx-must']);   // (también late tu primer objetivo)
        else if (got && haloOn) { const d = PM.geo.dist(lm.pos, pos); if (d < 800) halos.push([d, lm, must]); }
      }
      // ondas solo en los 6 conquistados más cercanos (antes, en todos a menos de 1,5 km: decenas de animaciones sin fin)
      halos.sort((a, b) => a[0] - b[0]).slice(0, 6).forEach(([, lm, must]) => want.set('h' + lm.id, [lm, 'fx-halo' + (must ? ' gold' : '')]));
    }
    for (const [k, mk] of fxMarks) if (!want.has(k) || mk._pmCls !== want.get(k)[1]) { mk.remove(); fxMarks.delete(k); }
    for (const [k, [lm, cls]] of want) {
      if (fxMarks.has(k)) continue;
      const el = document.createElement('div'); el.className = 'fxm ' + cls; el.innerHTML = '<i></i><i></i>';
      const mk = new maplibregl.Marker({ element: el }).setLngLat(ll(lm.pos)).addTo(map); mk._pmCls = cls;
      fxMarks.set(k, mk);
    }
    fxScale();
  }
  map.on('moveend', () => { if (Date.now() - fxT > 1500) fxSync(); fxReplay(); });
  // los imprescindibles laten 3 veces y descansan; vuelven a latir al mover el mapa o cada minuto
  function fxReplay() {
    for (const mk of fxMarks.values()) {
      if (mk._pmCls !== 'fx-must') continue;
      const i = mk.getElement().querySelector('i'); if (!i) continue;
      i.style.animation = 'none'; void i.offsetWidth; i.style.animation = '';
    }
  }
  setInterval(() => { if (!document.hidden) fxReplay(); }, 60000);
  function flushLandmarks(force) {
    if (!(lmDirty || force) || !mapReady) return;
    lmDirty = false;
    setSrc('pm-lms', FC(Object.values(lmIndex).map(({ lm, got }) => ({ type: 'Feature',
      properties: { id: lm.id, icon: lmIcon(lm, got), z: (got ? 1 : 0) + (lm.must ? 2 : 0) }, geometry: { type: 'Point', coordinates: ll(lm.pos) } }))));
    fxSync();
  }
  function renderLandmarks() {
    const sLms = S().landmarks;
    let halosCh = false;
    for (const id of Object.keys(lmIndex)) {
      if (!W.landmarks[id] && !sLms[id]) { delete lmIndex[id]; lmDirty = true; }
    }
    for (const id of Object.keys(lmHalos)) {
      if (!sLms[id]) { delete lmHalos[id]; halosCh = true; }
    }
    if (halosCh) setSrc('pm-halos', FC(Object.values(lmHalos)));
    for (const id in W.landmarks) {
      const rec = sLms[id];
      if (rec && !rec.pos) { rec.pos = W.landmarks[id].pos; PM.state.save(); }
      placeLandmark(W.landmarks[id]);
    }
    if (W.updateMustSee()) lmDirty = true;   // imprescindibles de cada ciudad
    // conquistados guardados en tu partida (estén o no cargados ahora): siempre visibles
    for (const [id, rec] of Object.entries(sLms)) if (!lmIndex[id] && rec.pos) placeLandmark(Object.assign({ id, points: 0 }, rec));
    flushLandmarks();
  }
  // tocar un lugar del mapa
  map.on('click', 'pm-lms', (e) => { const it = e.features && lmIndex[e.features[0].properties.id]; if (it) showLandmarkInfo(it.lm); });

  // Jugador: punto con tu color, flecha de rumbo, anillo de pintura (alcance del pincel) y anillo dorado de captura
  let pos = start.slice();
  playerEl = document.createElement('div');
  playerEl.innerHTML = `<div class="player"><div class="pring"></div><div class="aring"></div><div class="pulse"></div><svg class="cring" viewBox="0 0 60 60" aria-hidden="true"><circle cx="30" cy="30" r="27" pathLength="100"/><circle class="cf" cx="30" cy="30" r="27" pathLength="100"/></svg><b class="cmult"></b><div class="arrow"></div><div class="dot">${esc(G.currentPointer())}</div></div>`;
  const player = new maplibregl.Marker({ element: playerEl }).setLngLat(ll(pos)).addTo(map);
  const auraEl = playerEl.querySelector('.aring');
  function sizeRings() {
    const mpp = 40075016.686 * Math.cos(map.getCenter().lat * Math.PI / 180) / (512 * Math.pow(2, map.getZoom()));
    playerEl.style.setProperty('--pr', (PAINT_RADIUS * 2 / mpp).toFixed(1) + 'px');
    playerEl.style.setProperty('--ar', (CAPTURE_RADIUS * 2 / mpp).toFixed(1) + 'px');
  }
  map.on('zoom', sizeRings); sizeRings();

  // ---------------- Movimiento y lógica de pintura ----------------
  let mode = PM.profile === 'real' ? 'gps' : 'sim';   // perfil real = GPS; perfil prueba = simulación
  let follow = true;
  let lastP = null, lastT = 0, speed = 0, tooFast = false, avisoRapidoT = 0, antesSalto = null, rapidoDesde = null;   // (rapidoDesde: { t, p } la última lectura a pie antes de ir rápido)
  let curTile = null;
  let walkAnchor = null;
  let turbo = false;

  // ---------------- Cámara: tú siempre en el centro, lo que se mueve es el mapa ----------------
  // El centro es el de la zona visible (entre el panel de arriba y el de abajo). Entre lecturas del GPS
  // el punto se desliza suave. Si arrastras el mapa para mirar, vuelve solo a los 8 s.
  let disp = null, anim = null, recenterTimer = null;
  // zona visible entre el panel de arriba y el de abajo (se recalcula como mucho 2 veces por segundo)
  let padCache = { t: 0, v: null };
  function viewPadding() {
    if (padCache.v && performance.now() - padCache.t < 500) return padCache.v;
    const r = map.getContainer().getBoundingClientRect();
    const top = Math.max(0, $('#hud').getBoundingClientRect().bottom - r.top);
    const sb = $('#session').getBoundingClientRect(), nb = $('#nav').getBoundingClientRect();
    const bottom = Math.max(0, r.bottom - Math.min(sb.height ? sb.top : r.bottom, nb.height ? nb.top : r.bottom));
    padCache = { t: performance.now(), v: r.height - top - bottom > 100 ? { top, bottom, left: 0, right: 0 } : { top: 0, bottom: 0, left: 0, right: 0 } };
    return padCache.v;
  }
  function camera() {
    if (!follow || !disp || document.hidden || gestureBusy() || document.documentElement.classList.contains('pm-sobre')) return;   // (tapado por el sobre, el mapa descansa; al quitarse, se pone al día)
    map.jumpTo({ center: ll(disp), padding: viewPadding() });
  }
  function drawPlayer() { player.setLngLat(ll(disp)); camera(); }
  const playerBox = playerEl.querySelector('.player');
  function beat() { playerBox.classList.remove('beat'); void playerBox.offsetWidth; playerBox.classList.add('beat'); }   // un latido por posición
  function showAt(p, smooth) {
    if (smooth && (!disp || PM.geo.dist(disp, p) > 0.5)) beat();
    if (!disp || !smooth || PM.geo.dist(disp, p) > 300) { disp = p.slice(); anim = null; drawPlayer(); return; }
    anim = { from: disp.slice(), to: p.slice(), start: performance.now(), dur: 900 };
    wakeLoop();
  }
  function stepDisplay(now) {
    if (!anim) return;
    const t = Math.min(1, (now - anim.start) / anim.dur);
    disp = PM.geo.lerp(anim.from, anim.to, t);
    if (t >= 1) anim = null;
    drawPlayer();
  }
  function recenter() { clearTimeout(recenterTimer); follow = true; $('#btn-center').classList.remove('show'); zoomAround(); camera(); }
  // siguiéndote, la pinza y la rueda acercan/alejan alrededor de TI (centro), sin desplazar el mapa
  function zoomAround() {
    const o = follow ? { around: 'center' } : undefined;
    map.touchZoomRotate.enable(o); map.touchZoomRotate.disableRotation(); map.scrollZoom.enable(o);
  }
  zoomAround();

  function teleport(p) {
    pos = p.slice(); lastP = null; walkAnchor = null;
    map.jumpTo({ center: ll(pos), zoom: Math.max(16, map.getZoom() || 17), padding: viewPadding() }); follow = true;
    showAt(pos, false);
    onMove(pos, true);
  }

  // fixTime: hora real de la lectura GPS. Con la pantalla bloqueada Android entrega las posiciones
  // en lotes; medir la velocidad por la hora de llegada daría velocidades absurdas (falso "vas en coche").
  function onMove(p, isTeleport, fixTime, fixSpeed, fixBearing, noShow) {
    // (la hora del GPS se usa tal cual aunque vaya por delante del reloj del móvil: con el reloj del móvil atrasado, todas
    // las lecturas parecen «del futuro» y recortarlas dejaba de pintar)
    const now = fixTime || Date.now();
    // Una lectura con la misma hora o poco anterior a la última ya procesada (repetida, o de un lote que llega desordenado) no
    // cuenta: no pinta, no suma metros ni rellena huecos. Antes, sin un tiempo positivo, el hueco se rellenaba por las calles
    // sin poder comprobar la velocidad, y la última hora retrocedía. Si retrocede MUCHO (más de 10 min: la anterior era una
    // hora rara, o el reloj del GPS saltó), se empieza un tramo nuevo sin rellenar, en vez de ignorar todo lo que venga
    if (session && !session.paused && lastP && !isTeleport && mode === 'gps' && now <= lastT) {
      if (lastT - now < 10 * 60000) return;
      isTeleport = true;
    }
    fixNow = now;
    if (isTeleport) cortarUnion();
    // (la lectura anterior fue un salto del GPS y esta vuelve al sitio de antes: se sigue desde antes del salto, no desde el punto malo)
    if (antesSalto) {
      if (!isTeleport && mode === 'gps' && lastP && PM.pintado.vuelveDelSalto(antesSalto, { t: lastT, p: lastP }, { t: now, p })) { lastP = antesSalto.p; lastT = antesSalto.t; }
      antesSalto = null;
    }
    const visible = !document.hidden;
    if (visible && !noShow) showAt(p, mode === 'gps' && !isTeleport);
    if (visible && haloOn && Date.now() - fxT > 5000) fxSync();   // pintando: ondas en los conquistados que tienes cerca
    // rumbo que da el propio GPS (fiable al caminar): manda sobre el calculado
    // (un 0 exacto es «sin rumbo» en muchos móviles; y se alinea con la calle por la que vas)
    if (fixBearing != null && !isNaN(fixBearing) && fixBearing !== 0 && (fixSpeed || 0) > 0.9) { const h = alongStreet(p, fixBearing); if (confirmTurn(h)) { setHeadingTarget(h); lastCourseT = Date.now(); } }
    const painting = session && !session.paused;

    if (!painting) {
      // fuera de sesión te mueves por el mapa pero no se pinta nada
    } else if (lastP && !isTeleport) {
      const d = PM.geo.dist(lastP, p);
      const dt = (now - lastT) / 1000;
      // Velocidad: distancia / tiempo entre lecturas (hora real del GPS). Algunos móviles (y el emulador)
      // dicen siempre "velocidad 0", así que ese dato solo se usa si no hay otra forma de calcularla.
      const pso = PM.pintado.paso(d, dt), implied = pso.v;   // (salto, deriva y paso: el seguidor del motor de pintado, el mismo que al reintentar huecos y al revisar el paseo)
      // Salto del GPS (túnel, edificio, primera lectura mala): imposible a pie → se ignora sin pintar
      const jump = mode === 'gps' && pso.salto;
      // Quieto (en casa, en un bar), el GPS «se pasea» unos metros cada pocos minutos: eso no es andar. Una lectura cercana que
      // llega a menos de 0,2 m/s no pinta, no suma metros ni entra en el recorrido (un paseo del 3-nov sumó 240 m así, sentado)
      const deriva = mode === 'gps' && pso.deriva;
      if (mode === 'gps' && dt > 0 && dt < 3600) { const g = gpsSt(); g.t += dt; if (dt > 60 && d > 40) { g.cortes++; g.corte += dt; } if (jump) g.saltos++; }
      if (jump) {
        antesSalto = { t: lastT, p: lastP.slice() };
        if (visible) toast('📡 Salto del GPS ignorado (no se pinta)', 'warn', 2500);
      } else if (implied != null) speed = PM.pintado.velocidadMedia(speed, implied, dt);
      else if (fixSpeed != null && fixSpeed > 0) speed = speed * 0.5 + fixSpeed * 0.5;
      const eraRapido = tooFast;
      tooFast = mode === 'gps' && speed > MAX_SPEED;
      // (el indicador de velocidad se quitó de la pantalla: al pasar del tope, un aviso, como mucho uno por minuto)
      if (tooFast && !eraRapido && Date.now() - avisoRapidoT > 60000) { avisoRapidoT = Date.now(); toast('🚲 ' + PM.t('Vas a más de 20 km/h: así no se pinta (solo andando o corriendo)'), 'warn', 4500); }
      // (en vehículo no se pinta ni se guarda el recorrido: queda un corte, y el repaso del final no une lo de antes con lo de después.
      // Pero solo si el tramo rápido dura más de 20 s o pasa de 120 m —PM.pintado.vehiculo, lo mismo que en las pruebas—: un pico corto
      // de velocidad es ruido del GPS, y antes cerraba el emparejador y se perdía el trozo de calle de alrededor —forense 13-dic-2026—)
      // (se mira también en la primera lectura otra vez a pie: con lecturas cada 15 s, el tramo rápido puede pasar de 20 s justo ahí.
      // Las pruebas ya lo hacían y la app no: unía por las calles lo de antes y lo de después del viaje —repaso del 23-dic-2026—)
      if (tooFast && !eraRapido && mode === 'gps') rapidoDesde = { t: lastT, p: lastP.slice() };
      const enVehiculo = mode === 'gps' && (tooFast || eraRapido) && !jump && PM.pintado.vehiculo(rapidoDesde, { t: now, p });
      if (!tooFast) rapidoDesde = null;
      if (enVehiculo) { if (session.track && session.track.length && session.track[session.track.length - 1] !== null) session.track.push(null); cerrarEmparejado(); }
      // (lo recorrido en el vehículo no es andado: la distancia vuelve a contar desde la primera lectura a pie. Antes, al bajar del
      // autobús, esa lectura sumaba de golpe todo el viaje a los metros andados)
      if (enVehiculo) walkAnchor = null;
      // tu paso andando (para saber qué hueco largo no pudo ser a pie: rapidoParaTi)
      if (mode === 'gps' && !jump && PM.pintado.muestraDePaso(dt, implied)) notaPaso(implied);
      // un hueco de más de 2 min a más velocidad que tu paso (autobús, metro de 1-2 paradas con su espera: 12-20 km/h y bajo
      // tierra sin lecturas) no es andado: corte, sin pintar ni sumar (auditoría v0.9.29, FOR-02)
      const enBus = mode === 'gps' && !jump && !tooFast && rapidoParaTi(d, dt);
      if (enBus && session.track && session.track.length && session.track[session.track.length - 1] !== null) { session.track.push(null); cerrarEmparejado(); }
      if (enBus) walkAnchor = null;
      // Hueco entre lecturas (GPS en el bolsillo): se pinta el camino más corto POR LAS CALLES
      let routed = false;
      const via = softFixes.filter((f) => f.t > lastT && f.t < now).map((f) => f.p); softFixes = [];
      if (!jump && !deriva && !tooFast && !enBus && mode === 'gps' && d > (PM.debug.umbralHueco || 20) && d < 3000) {
        const maxLen = PM.pintado.maxRuta(d);
        const vale = (x) => PM.pintado.rutaValida(x, d, dt, lastP, p);
        // (por las lecturas flojas, si se puede; si ese camino sale imposible a pie —con 100 m de error cada una zigzaguea—, el
        // directo. Antes, si fallaba el de las flojas, el hueco se daba por perdido sin probar el directo ni dejarlo pendiente: el
        // 22-nov se perdieron así 1,4 km tras 14 min sin satélites)
        // (y solo con las calles de todo el trayecto cargadas: con las de los dos extremos y sin las de en medio salía el camino más corto
        // de los que había, por calles que no pisaste, y se pintaba para siempre. Ahora queda pendiente hasta que lleguen —23-dic-2026—)
        const hayCalles = callesEntre([lastP, p]);
        let r = (hayCalles && via.length && routeVia(lastP, p, via)) || null;
        if (hayCalles && !vale(r)) r = W.route(lastP, p, maxLen) || r;
        // (la misma regla que en las pruebas —PM.pintado.decidirHueco—: ruta, emparejar, pendiente o cortar)
        const que = PM.pintado.decidirHueco ? PM.pintado.decidirHueco(r, d, dt, lastP, p, usarEmparejador()) : vale(r) ? 'ruta' : 'pendiente';
        const seguirDesde = () => { if (usarEmparejador()) { cerrarEmparejado(); pintarEmparejado(empar().leer(p, [p[0] - lastP[0], (p[1] - lastP[1]) * Math.cos(p[0] * Math.PI / 180)])); } };
        if (que === 'ruta') {
          routed = true;
          if (usarEmparejador()) cerrarEmparejado();
          fillGap(r, lastP, p, lastT, now); paintPrev = null; recentP = [];
          if (usarEmparejador()) empar().leer(p, [p[0] - lastP[0], (p[1] - lastP[1]) * Math.cos(p[0] * Math.PI / 180)]);
          else paintAround(p, [p[0] - lastP[0], (p[1] - lastP[1]) * Math.cos(p[0] * Math.PI / 180)]);
          walkAnchor = p.slice();
        } else if (que === 'cortar') {
          // (más rápido que a pie en línea recta, sin llegar a salto: no se pinta ni suma, y el emparejador no une los dos lados —antes
          // los unía por las calles sin mirar la hora—; se sigue desde aquí)
          seguirDesde(); walkAnchor = p.slice(); paintPrev = null; recentP = [];
          routed = true;
        } else if (que === 'pendiente') {
          // (un hueco corto, o que las calles solo unen dando la vuelta —una plaza, una mediana—, no llega aquí: sigue el emparejador.
          // Y lo de antes del hueco se cierra: si no, la lectura siguiente lo unía por el mismo camino que se acaba de rechazar)
          // (y si hay camino pero no vale —más largo de la cuenta, o la ruta da un rodeo imposible a pie—, también queda pendiente:
          // con más calles cargadas puede salir otro, y al final retryGaps decide. Solo un salto a velocidad de vehículo se descarta)
          // sin camino ahora: casi siempre porque aún no están cargadas las calles de la zona (p. ej. al reabrir la app
          // que Android cerró en el bolsillo). El hueco queda pendiente, se piden las calles que faltan y se rellena en
          // cuanto llegan (antes se pintaba en línea recta, atravesando manzanas: ese tramo se perdía)
          pendingGaps.push({ a: lastP.slice(), b: p.slice(), ta: lastT, tb: now, via, d, since: Date.now() }); walkAnchor = p.slice();   // (lo andado lo suma fillGap)
          seguirDesde();
          loadAlong(lastP, p);
          routed = true;
        }
      }
      // Calles de la zona aún sin llegar (zona nueva, caché renovada, red lenta): lo andado no se pierde. Se guarda
      // como un hueco pendiente (con puntos intermedios para seguir tu camino) y se pinta por las calles al llegar.
      if (!routed && !jump && !deriva && !tooFast && !enBus && d > 0.01 && d < 400 && !(streetsReady(p) && streetsReady(lastP))) {
        const g = pendingGaps[pendingGaps.length - 1];
        if (g && g.noStreets && PM.geo.dist(g.b, lastP) < 1) {
          if (PM.geo.dist(g.via.length ? g.via[g.via.length - 1] : g.a, g.b) > 30) g.via.push(g.b.slice());
          g.b = p.slice(); g.tb = now; g.d = PM.geo.dist(g.a, p); g.since = Date.now();
          if ((g.n = (g.n || 0) + 1) % 12 === 0) loadAlong(lastP, p);
        } else {
          pendingGaps.push({ a: lastP.slice(), b: p.slice(), ta: lastT, tb: now, via: [], d, since: Date.now(), noStreets: true });
          loadAlong(lastP, p);
        }
        walkAnchor = p.slice(); paintPrev = null; recentP = [];
        routed = true;
      }
      if (!routed && !jump && !deriva && !enBus && d > 0.01 && d < 400) {
        if (!tooFast) {
          const steps = Math.ceil(d / 4);
          const heading = [p[0] - lastP[0], (p[1] - lastP[1]) * Math.cos(p[0] * Math.PI / 180)];
          // se pinta con la posición «suavizada» de lado (media de las 3 últimas lecturas): con el ruido del GPS
          // (5-10 m en ciudad) una lectura suelta caía más cerca de la calle paralela y se pintaba la que no era
          if (usarEmparejador()) {
            const sinCalleAntes = empar().est.sinCalle;
            pintarEmparejado(empar().leer(p, heading));   // (la lectura tal cual: el emparejador ya cuenta con el ruido del GPS)
            if (empar().est.sinCalle > sinCalleAntes) session.st.sinCalle = (session.st.sinCalle || 0) + d;
            if (!walkedPts.length || PM.geo.dist(walkedPts[walkedPts.length - 1], p) > 3) { walkedPts.push(p); if (walkedPts.length > 40) walkedPts.shift(); }
          } else {
            const a = paintPrev || lastP, b = PM.debug.sinSuavizado ? p : lateralSmooth(p);
            if (steps > 2) candLectura = W.piecesNear(PM.geo.lerp(a, b, 0.5), WIDE_RADIUS + PM.geo.dist(a, b) / 2 + 2);
            try { for (let i = 1; i <= steps; i++) paintAround(PM.geo.lerp(a, b, i / steps), heading); } finally { candLectura = null; }
            paintPrev = b;
          }
          // distancia caminada: se cuenta de "ancla" en "ancla" (cada >= 10 m) para no sumar el zigzag del ruido GPS
          if (!walkAnchor) walkAnchor = lastP.slice();
          const wa = PM.geo.dist(walkAnchor, p);
          if (wa >= 10 || mode === 'sim') { G.addWalk(wa); session.st.walked += wa; walkAnchor = p.slice(); }
          const tr = session.track || (session.track = []), lt = tr[tr.length - 1];
          if (!lt || PM.geo.dist(lt, p) >= 8) tr.push(trackPt(p, now));
        }
      }
    } else {
      if (usarEmparejador()) { if (painting) { cerrarEmparejado(); empar().leer(p, null); } } else paintAround(p);
      paintPrev = null; recentP = [];   // primera lectura del tramo: el suavizado empieza de cero
    }
    if (lastP && !isTeleport) updateHeading(lastP, p);
    if (isTeleport || !painting || (lastP && PM.geo.dist(lastP, p) > 40)) { recentP = []; paintPrev = null; }
    lastP = p.slice(); lastT = now;
    S().lastPos = p.slice();
    if (painting && !isTeleport) { session.lastSeen = Date.now(); session.gaps = pendingGaps; }   // si Android cierra la app, se sabe desde cuándo falta el recorrido
    PM.state.save();

    if (painting) { checkLandmarks(p, visible, fixTime ? fixTime + relojDesfase : Date.now()); if (!visible) checkNearCard(p); }   // (la captura, en el reloj del móvil)
    const tk = W.tileKeyOf(p[0], p[1]);
    if (tk !== curTile) { curTile = tk; W.ensureAround(p[0], p[1]); }
    if (visible) updateSpeedBadge();
  }

  // Rellena un hueco con el camino por las calles: pinta sus tramos, suma lo andado y lo guarda en el recorrido
  // (con la hora repartida a lo largo del hueco y en su sitio, aunque se rellene más tarde)
  function fillGap(r, a, b, ta, tb) {
    const aura = nearestLandmark(b).d <= AURA_RADIUS;
    for (const id of r.pieces) { const pc = W.pieces[id]; if (pc) { if (S().painted[pc.id]) G.repass(pc); else G.paintPiece(pc, aura); if (S().painted[pc.id]) pintarGemelas(pc); } }   // (y la otra calzada, como en el resto del paseo)
    G.addWalk(r.len); session.st.walked += r.len;
    const tr = session.track || (session.track = []);
    const way = (r.path || []).concat([b]), pts = [];
    let acc = 0;
    for (let i = 0; i < way.length; i++) {
      if (i) acc += PM.geo.dist(way[i - 1], way[i]);
      const lt = pts[pts.length - 1] || tr[tr.length - 1];
      if (i < way.length - 1 && lt && PM.geo.dist(lt, way[i]) < 8) continue;
      pts.push(trackPt(way[i], ta + (tb - ta) * Math.min(1, acc / Math.max(1, r.len))));
    }
    const t0 = pts.length ? pts[0][2] : 0;
    let k = tr.length;
    while (k > 0) {
      let p = k - 1;
      while (p >= 0 && !tr[p]) p--;
      if (p < 0 || !(tr[p][2] > t0)) break;
      k = p;
    }
    tr.splice(k, 0, ...pts);
  }
  const streetsReady = (q) => { const t = W.tiles[W.tileKeyOf(q[0], q[1])]; return !!(t && t.loaded); };
  // ¿están cargadas las calles de todo el trayecto que pasa por estos puntos? (cada 200 m)
  function callesEntre(pts) {
    for (let i = 0; i < pts.length; i++) {
      if (!streetsReady(pts[i])) return false;
      const a = pts[i - 1], n = a ? Math.ceil(PM.geo.dist(a, pts[i]) / 200) : 0;
      for (let k = 1; k < n; k++) if (!streetsReady(PM.geo.lerp(a, pts[i], k / n))) return false;
    }
    return true;
  }
  // carga las celdas de calles entre dos puntos (y las vecinas): el camino de un hueco puede pasar por ellas
  function loadAlong(a, b) {
    const keys = new Set(), n = Math.ceil(PM.geo.dist(a, b) / 300) + 1;
    for (let i = 0; i <= n; i++) {
      const q = PM.geo.lerp(a, b, i / n);
      for (const dy of [-0.006, 0, 0.006]) for (const dx of [-0.006, 0, 0.006]) keys.add(W.tileKeyOf(q[0] + dy, q[1] + dx));
    }
    const miss = [...keys].filter((k) => !(W.tiles[k] && W.tiles[k].loaded));
    if (miss.length && miss.length <= 40) W.ensureKeys(miss).then(() => retryGaps()).catch(() => {});
    else setTimeout(() => retryGaps(), 1500);
  }
  // (los huecos por rellenar se guardan con el paseo: si Android cierra la app antes de tener las calles, al volver
  // se recuperan; antes vivían solo en memoria y ese trozo del recorrido se perdía)
  const okGap = (g) => g && Array.isArray(g.a) && Array.isArray(g.b) && Array.isArray(g.via) && isFinite(g.d) && isFinite(g.ta) && isFinite(g.tb);
  let pendingGaps = (S().session && Array.isArray(S().session.gaps) ? S().session.gaps.filter(okGap) : []).map((g) => Object.assign(g, { since: Date.now() }));
  setInterval(() => { if (pendingGaps.length) retryGaps(); }, 20000);
  // Tu paso andando en ESTE paseo (las velocidades de los tramos de 3-30 s): un hueco de más de 2 min más rápido que 1,6 veces tu
  // paso (como mínimo 9 km/h; como mucho, el tope de 20) no fue a pie. Lo mismo que forense.js (vPersona)
  var pasoDe = null, pasoVels = [];   // (var: onMove puede llegar antes que esta línea al arrancar)
  function notaPaso(v) {
    const id = session && session.start;
    if (pasoDe !== id) { pasoDe = id; pasoVels = []; }
    pasoVels.push(v); if (pasoVels.length > 300) pasoVels.shift();
  }
  function vPersonaPaseo() { return session && pasoDe === session.start ? PM.pintado.velocidadPersona(pasoVels) : MAX_SPEED; }
  function rapidoParaTi(d, dt) { return PM.pintado.esVehiculo(d, dt, vPersonaPaseo()); }
  // final: al terminar el paseo, lo que siga sin camino ya no espera más
  function retryGaps(final) {
    if (!pendingGaps.length) return;
    if (!session) { pendingGaps = []; return; }
    const keep = [];
    for (const g of pendingGaps) {
      const maxLen = PM.pintado.maxRuta(g.d), dt = (g.tb - g.ta) / 1000;
      if (!(dt > 0)) continue;   // (hueco sin un tiempo válido —guardado por una versión anterior—: no se rellena)
      // (con calles del trayecto aún por llegar, se espera: con las de los extremos solas salía un camino que no hiciste)
      if (!final && Date.now() - g.since < (g.noStreets ? 30 : 3) * 60000 && !callesEntre(g.noStreets ? [g.a, ...g.via, g.b] : [g.a, g.b])) { keep.push(g); continue; }
      const vale = (x) => PM.pintado.rutaValida(x, g.d, dt, g.a, g.b);
      // (por las lecturas flojas si sale un camino posible a pie; si no, el directo: el de las flojas zigzaguea con su error)
      const bus = rapidoParaTi(g.d, dt);   // (más rápido que tu paso durante más de 2 min: FOR-02)
      let r = bus ? null : (g.via.length && routeVia(g.a, g.b, g.via)) || null;
      if (!bus && !vale(r)) r = W.route(g.a, g.b, maxLen) || r;
      if (!bus && vale(r)) { fillGap(r, g.a, g.b, g.ta, g.tb); continue; }
      if (!bus && !final && Date.now() - g.since < (g.noStreets ? 30 : 3) * 60000) { keep.push(g); continue; }   // (sin calles aún: sin cobertura, hasta media hora)
      // en vehículo (metro, autobús): si el camino por las calles —o tus propios puntos— piden más velocidad que la de una
      // persona, no es andado: ni se pinta ni suma metros, y el recorrido queda cortado en su sitio. Antes se sumaban, p. ej.,
      // 2,9 km «andados» al salir del metro (auditoría v0.9.25, GPS-03)
      // (en línea recta: las lecturas flojas, con 100-700 m de error, alargaban el «camino» y un paseo sin satélites pasaba por
      // viaje en vehículo —22-nov-2026—)
      const wayV = [g.a, ...g.via, g.b];
      let lenV = 0; for (let i = 1; i < wayV.length; i++) lenV += PM.geo.dist(wayV[i - 1], wayV[i]);
      if (bus || PM.pintado.demasiadoRapido(g.d, dt)) {
        const tr = session.track;
        if (tr && tr.length) {
          const taS = Number.isFinite(session.start) ? Math.round((g.ta - session.start) / 1000) : g.ta;
          let k = tr.length;
          while (k > 0) {
            let p = k - 1;
            while (p >= 0 && !tr[p]) p--;
            if (p < 0 || !(tr[p][2] > taS)) break;
            k = p;
          }
          if (k > 0 && tr[k - 1] !== null && tr[k] !== null) tr.splice(k, 0, null);
        }
        continue;
      }
      // sin camino posible (de verdad no lo hay): como antes, lo que haya justo en línea recta (si es corto)
      if (g.d < 400) {
        const st = Math.ceil(g.d / 4), h = [g.b[0] - g.a[0], (g.b[1] - g.a[1]) * Math.cos(g.b[0] * Math.PI / 180)];
        // (con el emparejador: lo que encaje de verdad con la recta, por las calles; nunca medio barrio en diagonal)
        if (usarEmparejador()) { const ep = nuevoEmparejador(); for (let i = 0; i <= Math.ceil(g.d / 8); i++) pintarEmparejado(ep.leer(PM.geo.lerp(g.a, g.b, i / Math.ceil(g.d / 8)), h)); pintarEmparejado(ep.vaciar()); }
        else for (let i = 1; i <= st; i++) paintAround(PM.geo.lerp(g.a, g.b, i / st), h);
      }
      // y lo andado cuenta igual: metros y recorrido por tus puntos (antes ese trozo desaparecía del paseo)
      // (por tus puntos si dan un camino posible a pie; si no —lecturas flojas que saltan—, en línea recta)
      const way = lenV / dt <= MAX_SPEED * 1.5 ? wayV : [g.a, g.b];
      const len = way === wayV ? lenV : g.d;
      fillGap({ len, pieces: [], path: way.slice(0, -1) }, g.a, g.b, g.ta, g.tb);
    }
    pendingGaps = keep;
    if (session) session.gaps = pendingGaps;
    paintedDirty = true; PM.state.save();
  }

  // ---------------- Memoria: las zonas lejanas salen; lo pintado de antes se recoge poco a poco ----------------
  // Con más de 36 zonas en memoria se quitan las más lejanas hasta dejar 25. Nunca: las que tienes a menos de 2
  // celdas (~2 km), las de lo que estás mirando, las de tu barrio ni las de un hueco del GPS por rellenar.
  // Lo pintado y lo conquistado se siguen viendo (salen del almacén de formas) y las calles vuelven al acercarte.
  const KEEP_MAX = 36, KEEP_TO = 25;
  const repZonas = new Set();   // (las zonas del trozo de un paseo que se está repasando —repasoPendiente—: no se quitan)
  function keepSet() {
    const keep = new Set(), T = W.TILE;
    const around = (p, r) => { const i = Math.floor(p[0] / T), j = Math.floor(p[1] / T); for (let a = -r; a <= r; a++) for (let b = -r; b <= r; b++) keep.add((i + a) + '_' + (j + b)); };
    around(pos, 2);
    const c = map.getCenter(); around([c.lat, c.lng], 2);
    const B = curBarrio && W.barrios[curBarrio];
    if (B && B.bbox) {
      for (const k of W.zonasDeBarrio(curBarrio) || []) keep.add(k);
    }
    for (const g of pendingGaps) { around(g.a, 1); around(g.b, 1); g.via.forEach((q) => around(q, 0)); }
    repZonas.forEach((k) => keep.add(k));
    return keep;
  }
  function trimMemory() {
    if (PM.debug.sinLimpieza) return;
    const loaded = Object.keys(W.tiles).filter((k) => W.tiles[k].loaded);
    if (loaded.length <= KEEP_MAX) return;
    const keep = keepSet(), ip = Math.floor(pos[0] / W.TILE), jp = Math.floor(pos[1] / W.TILE);
    const far = (k) => { const [i, j] = k.split('_').map(Number); return Math.max(Math.abs(i - ip), Math.abs(j - jp)); };
    const cand = loaded.filter((k) => !keep.has(k)).sort((x, y) => far(y) - far(x));
    geoHarvest(cand);   // (por si acaso: su pintado queda guardado antes de quitarlas)
    W.unloadTiles(cand.slice(0, loaded.length - KEEP_TO));
  }
  setInterval(trimMemory, 30000);
  // Lo pintado antes de esta versión: sus formas se recogen en segundo plano, zona a zona, desde la copia del móvil
  // (sin pintar, con la app a la vista y de una en una). Al acabar, cada zona lejana vuelve a salir de la memoria.
  let harvestBusy = false;
  const harvestTry = {};
  async function harvestOld() {
    if (harvestBusy || !mapReady || document.hidden || (session && !session.paused) || !geoReady) return;
    const pb = S().paintedByTile;
    const k = Object.keys(pb).find((x) => pb[x] > 0 && !harvested[x] && !(Date.now() - (harvestTry[x] || 0) < 30 * 60000));
    if (!k) return;
    harvestBusy = true;
    try {
      if (W.tiles[k] && W.tiles[k].loaded) { geoHarvest([k]); return; }
      await W.ensureKeys([k]);
      if (W.tiles[k] && W.tiles[k].loaded) geoHarvest([k]); else harvestTry[k] = Date.now();   // no llegó (¿sin conexión?): en media hora
      if (!keepSet().has(k)) W.unloadTiles([k]);
      paintedDirty = true;
    } catch (e) { /* sin conexión: se probará más tarde */ } finally { harvestBusy = false; }
  }
  setInterval(harvestOld, 5000);
  // Revisión de las cartas: cada carta se pone al día con las reglas de ahora aunque no vuelvas a pasar por su zona. Se carga
  // en segundo plano la zona de cada carta (sin paseo, con la app a la vista y de una en una), se corrige su tipo y su estrella y
  // se quita lo que el juego ya no da por bueno (un hotel, un metro…). Sube REV_CARTAS para repasarlas todas otra vez.
  const REV_CARTAS = 2;
  let revBusy = false;
  const revTry = {};
  async function revisarCartas() {
    if (!begun || revBusy || !mapReady || document.hidden || (session && !session.paused) || !geoReady) return;
    const s = S();
    if (!s.cartasRev || s.cartasRev.v !== REV_CARTAS) s.cartasRev = { v: REV_CARTAS, k: {} };
    const hechas = s.cartasRev.k;
    let k = null, r0 = null;
    for (const r of Object.values(s.landmarks)) {
      if (!r.pos) continue;
      const z = W.tileKeyOf(r.pos[0], r.pos[1]);
      if (!hechas[z] && !(Date.now() - (revTry[z] || 0) < 30 * 60000)) { k = z; r0 = r; break; }
    }
    if (!k) return;
    revBusy = true;
    try {
      await W.precargaCerca(r0.pos[0], r0.pos[1]);
      await W.ensureKeys([k]);
      if (!(W.tiles[k] && W.tiles[k].loaded)) { revTry[k] = Date.now(); return; }   // (sin conexión: en media hora)
      // (si no termina en 20 s, la zona NO se da por revisada: se reintenta en media hora. Antes se revisaba igual, con los datos
      // a medias, y podían quitarse cartas válidas —informe de Gemini (2), 20-nov-2026—)
      const listo = await Promise.race([W.completado().then(() => true, () => false), new Promise((ok) => setTimeout(() => ok(false), 20000))]);
      if (!listo) { revTry[k] = Date.now(); if (!keepSet().has(k)) W.unloadTiles([k]); return; }
      S().cartasRev.k[k] = 1;
      if (PM.fillLandmarkCities(S()) + W.fixRecords(S(), k)) { lmDirty = true; flushLandmarks(true); }
      PM.state.save();
      if (!keepSet().has(k)) W.unloadTiles([k]);
    } catch (e) { revTry[k] = Date.now(); } finally { revBusy = false; }
  }
  setInterval(revisarCartas, 7000);

  // Suavizado lateral: la media de las 3 últimas lecturas solo corrige el desvío A LOS LADOS de la marcha (no
  // retrasa el pintado hacia delante). Se reinicia tras un salto o un hueco.
  let recentP = [], paintPrev = null;
  function lateralSmooth(p) {
    if (recentP.length && PM.geo.dist(recentP[recentP.length - 1], p) > 40) recentP = [];
    recentP.push(p.slice()); if (recentP.length > 3) recentP.shift();
    if (recentP.length < 3) return p;
    const kx = PM.geo.mPerDegLon(p[0]), ky = PM.geo.mPerDegLat, f = recentP[0];
    const ux0 = (p[1] - f[1]) * kx, uy0 = (p[0] - f[0]) * ky, ul = Math.hypot(ux0, uy0);
    if (ul < 6) return p;
    const ux = ux0 / ul, uy = uy0 / ul;
    const mx = (recentP.reduce((s0, q) => s0 + q[1], 0) / 3 - p[1]) * kx, my = (recentP.reduce((s0, q) => s0 + q[0], 0) / 3 - p[0]) * ky;
    const along = mx * ux + my * uy, px = mx - along * ux, py = my - along * uy;   // solo lo perpendicular
    return [p[0] + py / ky, p[1] + px / kx];
  }

  // punto del recorrido: [lat, lon, segundos desde el inicio del paseo, altitud del GPS] (para las estadísticas tipo Strava)
  let lastAlt = null;
  const trackPt = (p, t) => { const q = [+p[0].toFixed(6), +p[1].toFixed(6), Math.round(((t || Date.now()) - session.start) / 1000)]; if (lastAlt != null) q.push(Math.round(lastAlt * 10) / 10); return q; };
  // lecturas con poca precisión (bolsillo, poca cobertura): no pintan solas, pero guían la ruta del hueco
  let softFixes = [], lastFixT = 0, lastBuenaT = 0;   // (lastBuenaT: la última lectura precisa —≤ 35 m—, la que pinta)
  function routeVia(a, b, via) {
    const pts = [a];
    for (const q of via) if (PM.geo.dist(pts[pts.length - 1], q) > 35 && PM.geo.dist(q, b) > 35) pts.push(q);
    if (pts.length < 2) return null;
    pts.push(b);
    let len = 0; const pieces = [], path = [];
    for (let i = 0; i < pts.length - 1; i++) {
      const dl = PM.geo.dist(pts[i], pts[i + 1]);
      const r = W.route(pts[i], pts[i + 1], Math.max(dl * 2.2, dl + 200));
      if (!r) return null;
      len += r.len; pieces.push(...r.pieces); path.push(...(r.path || []));
    }
    return { len, pieces, path, via: true };
  }

  function nearestLandmark(p) {
    let best = null, bd = Infinity;
    for (const id in W.landmarks) {
      const d = PM.geo.dist(p, W.landmarks[id].pos);
      if (d < bd) { bd = d; best = W.landmarks[id]; }
    }
    return { lm: best, d: bd };
  }

  let nearCache = { t: 0, v: { lm: null, d: Infinity } };
  // Solo se pinta la geometría real de la calle (tramos de OSM), nunca el rastro del GPS.
  // Para no "manchar" calles perpendiculares al cruzarlas, un tramo se pinta si:
  //  - estás casi encima (<= PAINT_CORE m), o
  //  - estás dentro del radio y caminas en la dirección de esa calle.
  function paintAround(p, heading) {
    const now = performance.now();
    if (now - nearCache.t > 500) nearCache = { t: now, v: nearestLandmark(p) };
    const aura = nearCache.v.d <= AURA_RADIUS;
    const { lista, nearest } = tramosEn(p, heading);
    for (const piece of lista) { if (S().painted[piece.id]) G.repass(piece); else G.paintPiece(piece, aura); }
    for (const piece of lista) if (S().painted[piece.id]) pintarGemelas(piece);   // (y la otra calzada / la acera de enfrente)
    if (!walkedPts.length || PM.geo.dist(walkedPts[walkedPts.length - 1], p) > 3) { walkedPts.push(p); if (walkedPts.length > 40) walkedPts.shift(); }
    if (nearest && S().painted[nearest[0].id]) bridgeTo(nearest[0], p, aura);
  }
  // La otra mitad de la calle (la otra calzada de una avenida, la acera de enfrente de una calle con mediana): world.gemelasDe.
  // Devuelve los metros añadidos
  function pintarGemelas(piece) {
    let m = 0;
    for (const g of W.gemelasDe(piece)) if (!S().painted[g.id] && G.pintarGemela(g, piece)) m += g.len;
    return m;
  }
  // Lo que ya tenías pintado de antes: al cargar una zona, la otra mitad de cada calle pintada (las 6,5 km que faltaban en el
  // móvil del usuario el 17-nov-2026). Una vez por zona y sesión
  const gemelasHechas = new Set();
  // Lo pintado que ya no es un tramo del mapa (sobre todo aceras que antes entraban como caminos: Carrer de l'Acer, 1-dic-2026) y va
  // pegado o paralelo a una calle: la calle se pinta y esa línea suelta se quita. Así se arregla también lo pintado en paseos de antes
  function rellenarAceras(keys) {
    let m = 0, quitados = 0;
    for (const k of keys || []) {
      const ids = pgeoTile.get(k);
      if (!ids) continue;
      for (const id of [...ids]) {
        if (W.pieces[id] || !S().painted[id]) continue;
        const g = pgeo.get(id);
        if (!g || !g.p || g.p.length < 2) continue;
        const de = PM.pintado.esAceraTramo({ pts: g.p }, W.callesCerca);
        if (!de) continue;
        for (const c of de) if (!S().painted[c.id] && G.pintarGemela(c)) m += c.len;
        // (¿era una copia vieja de la calle —pegada a ella— y no una acera? Entonces contaba en el progreso de su zona: se descuenta)
        let dm = 0; for (const q of g.p) dm += Math.min(...de.map((c) => PM.geo.distToPolyline(q, c.pts)));
        if (dm / g.p.length < 4) { let L = 0; for (let i = 1; i < g.p.length; i++) L += PM.geo.dist(g.p[i - 1], g.p[i]); const pt = S().paintedByTile; if (pt && pt[g.k]) pt[g.k] = Math.max(0, pt[g.k] - L); }
        delete S().painted[id]; if (S().pendingGeo) delete S().pendingGeo[id]; geoQuitar(id); quitados++;
      }
    }
    if (m || quitados) { PM.state.save(); paintedDirty = true; streetsDirty = true; wakeLoop(); }
    return m;
  }
  function rellenarGemelas(keys) {
    let m = 0;
    for (const k of keys || []) {
      const t = W.tiles[k];
      if (!t || !t.pieces || gemelasHechas.has(k)) continue;
      gemelasHechas.add(k);
      // (en los dos sentidos: lo pintado de esta zona pinta su gemela, y un tramo de esta zona cuya gemela ya estaba pintada en la
      // zona de al lado —cargada antes— también se pinta)
      for (const pc of t.pieces.slice()) {
        if (S().painted[pc.id]) m += pintarGemelas(pc);
        else if (!pc.trail && W.gemelasDe(pc).some((g) => S().painted[g.id]) && G.pintarGemela(pc)) m += pc.len;
      }
    }
    if (m) PM.state.save();
    return m;
  }
  // Los tramos de calle que corresponden a una posición y un rumbo (lo usan el pintado en marcha y el repaso del final): lo decide el
  // motor de pintado (www/js/pintado.js), con sus reglas y su colección de referencia (tests/pintado.mjs)
  // (rendimiento: dentro de una misma lectura se pinta cada 4 m; los tramos candidatos se buscan UNA vez para todo el trozo —candLectura—
  // y en cada paso solo se mide la distancia, una vez por tramo. Antes cada paso recorría el índice y medía dos veces)
  function tramosEn(p, heading) {
    const cerca = candLectura
      ? candLectura.map((pc) => [pc, PM.geo.distToPolyline(p, pc.pts)]).filter((x) => x[1] <= WIDE_RADIUS)
      : W.piecesNear(p, WIDE_RADIUS).map((pc) => [pc, PM.geo.distToPolyline(p, pc.pts)]);
    return PM.pintado.tramosEn(p, heading, cerca, { radio: PM.debug.radio, sinAcera: PM.debug.sinAcera, margen: PM.debug.margen });
  }
  var candLectura = null;   // (var: la usa tramosEn, que puede ir antes en el archivo)
  // Emparejar con las calles (motor de pintado, mejora 5): en directo cada lectura entra en el emparejador, que decide con una de retraso
  // qué calles has andado y las une por la red de calles. PM.debug.sinEmparejar vuelve al pintado de antes (la calle más cercana en
  // cada paso, en línea recta)
  var emparejo = null;
  let emparejadorRoto = false;
  const usarEmparejador = () => !!(PM.pintado && PM.pintado.emparejador) && !PM.debug.sinEmparejar && !emparejadorRoto;
  function fallaEmparejador(e) {
    emparejadorRoto = true; emparejo = null;
    console.warn('Emparejador del pintado', e);
    try { if (PM.errores && PM.errores.add) PM.errores.add('pintado', 'Emparejador: ' + ((e && e.message) || e), (e && e.stack) || ''); } catch (e2) { /* sin registro */ }
  }
  const nuevoEmparejador = () => PM.pintado.emparejador({ piecesNear: W.piecesNear, route: W.route, tramo: (id) => W.pieces[id] });
  // (cada llamada al emparejador del paseo, protegida: si falla, se apunta y se sigue con el método de antes)
  function empar() {
    const e = emparejo || (emparejo = nuevoEmparejador());
    return { est: e.est, leer: (p, h) => { try { return e.leer(p, h); } catch (err) { fallaEmparejador(err); return []; } }, vaciar: () => { try { return e.vaciar(); } catch (err) { fallaEmparejador(err); return []; } } };
  }
  function pintarEmparejado(lista) {
    if (!lista || !lista.length) return;
    const now = performance.now();
    if (now - nearCache.t > 500 && lastP) nearCache = { t: now, v: nearestLandmark(lastP) };
    const aura = nearCache.v.d <= AURA_RADIUS;
    for (const piece of lista) { if (!W.pieces[piece.id]) continue; if (S().painted[piece.id]) G.repass(piece); else G.paintPiece(piece, aura); }
    for (const piece of lista) if (S().painted[piece.id]) pintarGemelas(piece);   // (y la otra calzada de una avenida o calle con mediana)
  }
  // (cuando el recorrido se corta —salto, autobús, pausa, fin—: lo que quedaba por decidir se pinta ya)
  function cerrarEmparejado() { if (emparejo) { let L = []; try { L = emparejo.vaciar(); } catch (e) { fallaEmparejador(e); } pintarEmparejado(L); } }
  // Sin cortes en lo pintado: si la calle que pintas ahora no enlaza con la anterior (cruzando una plaza en diagonal,
  // dos calles que en el mapa no llegan a tocarse…), se pinta también lo que las une POR LAS CALLES, solo si el
  // camino es casi recto y va por donde has andado: nada de rodeos ni de calles que no has pisado.
  // En plazas y calles peatonales (sus líneas del mapa no siguen tu paso) se permite más hueco y más separación.
  let bridgePc = null, bridgeP = null, bridgeT = 0, fixNow = 0;
  const walkedPts = [];   // tus últimas posiciones (para saber si la unión va por donde has andado)
  // al empezar o reanudar un paseo (o tras un salto) no se une con lo de antes: antes un paseo nuevo podía «unirse» con el
  // final del anterior si estaba cerca
  // (y la velocidad media se pone a cero: la del final del paseo anterior, o de antes de la pausa —en el autobús—, hacía
  // creer que ibas demasiado rápido y las primeras lecturas no pintaban)
  function cortarUnion() { if (typeof cerrarEmparejado === 'function' && session) cerrarEmparejado(); bridgePc = null; bridgeP = null; bridgeT = 0; walkedPts.length = 0; speed = 0; tooFast = false; }
  function bridgeTo(pc, p, aura) {
    // (la hora de la lectura, no la del reloj: con la pantalla apagada las lecturas llegan en tanda)
    const prev = bridgePc, pp = bridgeP, now = fixNow || Date.now(), fresh = now - bridgeT < 60000;
    bridgePc = pc; bridgeP = p; bridgeT = now;
    if (!prev || !fresh || prev === pc || !W.pieces[prev.id] || PM.debug.sinPuentes || PM.geo.dist(pp, p) > 70) return;
    const ends = (x) => [x.pts[0], x.pts[x.pts.length - 1]];
    let gap = Infinity, a = null, b = null;
    for (const u of ends(prev)) for (const v of ends(pc)) { const d = PM.geo.dist(u, v); if (d < gap) { gap = d; a = u; b = v; } }
    if (gap < 1 || gap > 50) return;   // ya se tocan, o demasiado lejos para ser la misma marcha
    const r = W.route(a, b, gap * 1.5 + 12);
    if (!r || !r.pieces.length) return;
    const pcs = r.pieces.map((id) => W.pieces[id]).filter(Boolean);
    const ped = pcs.every((q) => q.ped);
    if (!ped && gap > 25) return;
    const track = walkedPts.filter((q) => PM.geo.dist(q, p) < 120);
    if (track.length > 1 && Math.max(...(r.path || []).map((q) => PM.geo.distToPolyline(q, track))) > (ped ? 25 : 12)) return;
    for (const q of pcs) { if (S().painted[q.id]) G.repass(q); else G.paintPiece(q, aura); }
  }

  // Radar: el monumento sin capturar más cercano (o el objetivo fijado «Ir a por él»), con distancia y flecha
  let huntTarget = null;   // { id, name, emoji, pos, rarity }
  function bearingTo(a, b) {
    const dx = (b[1] - a[1]) * PM.geo.mPerDegLon(a[0]), dy = (b[0] - a[0]) * PM.geo.mPerDegLat;
    return (Math.atan2(dx, dy) * 180 / Math.PI + 360) % 360;
  }
  function updateRadar() {
    const rad = $('#radar');
    if (document.hidden) { rad.classList.remove('show'); return; }
    if (huntTarget && huntTarget.id && S().landmarks[huntTarget.id]) huntTarget = null;
    const arrow = (t) => `<i class="rarrow" style="transform:rotate(${bearingTo(pos, t) - map.getBearing()}deg)">➤</i>`;
    if (huntTarget && huntTarget.pos) {
      const d = PM.geo.dist(pos, huntTarget.pos);
      rad.classList.add('show', 'hunt');
      rad.classList.toggle('hot', d <= 80);
      if (!rad.querySelector('.rad-x')) {
        rad.innerHTML = '<span class="rad-txt"></span><button class="rad-x" aria-label="Quitar objetivo">✕</button>';
        rad.querySelector('.rad-x').addEventListener('click', (e) => { e.stopPropagation(); huntTarget = null; updateRadar(); });
      }
      const txt = rad.querySelector('.rad-txt');
      if (txt) txt.innerHTML = `🎯 ${esc(huntTarget.emoji || '📍')} ${PM.fmtDist(d)} ${arrow(huntTarget.pos)}`;
      return;
    }
    rad.classList.remove('hunt', 'hot');
    if (!session) { rad.classList.remove('show'); return; }
    let lm = null, lmD = Infinity;
    for (const id in W.landmarks) {
      if (S().landmarks[id]) continue;
      const d = PM.geo.dist(pos, W.landmarks[id].pos);
      if (d < lmD) { lmD = d; lm = W.landmarks[id]; }
    }
    const parts = [];
    if (lm && lmD < 1500) parts.push(`${lm.emoji} ${PM.fmtDist(lmD)} ${arrow(lm.pos)}`);
    rad.innerHTML = parts.length ? parts.join(' · ') : '';
    rad.classList.toggle('show', parts.length > 0);
  }
  setInterval(updateRadar, 1000);
  // parado, el GPS deja de dar lecturas (una cada 8 m): sin esto el indicador se quedaba con la última velocidad (5 km/h
  // quieto, o «¡muy rápido!» al bajar del autobús). Sin lecturas en 15 s, velocidad 0
  setInterval(() => {
    if (mode !== 'gps' || document.hidden || !lastFixT || Date.now() - lastFixT < 15000 || (speed === 0 && !tooFast)) return;
    speed = 0; tooFast = false; updateSpeedBadge();
  }, 3000);
  setInterval(() => { if (session && !session.paused) { checkNearMust(pos); revisarTesoros(pos); } verBoost(); revisarTemporada(); }, 5000);
  // temporada (temporada.js): cada escalón nuevo se avisa; los que traen premio, con fiesta
  function revisarTemporada() {
    if (!PM.temporada) return;
    const nuevos = PM.temporada.revisar(S());
    if (!nuevos.length) return;
    PM.state.save();
    const E = PM.temporada.estado(S());
    for (const x of nuevos) {
      if (x.premio) {
        const p = x.premio, txt = p.tipo === 'color' ? PM.t('Nuevo color de pintura: {c}', { c: PM.t(p.txt) }) : p.tipo === 'icono' ? PM.t('Nuevo icono del mapa: {i}', { i: p.ic }) : PM.t(p.txt);
        celebrate(`🎟️ ${PM.t('Temporada de {m}: escalón {n}', { m: PM.t(E.mes), n: x.n })}`, `${p.ic} ${txt}`, p.ic);
        if (!document.hidden) confetti();
      } else toast(`🎟️ ${PM.t('Temporada de {m}: escalón {n}/{t}', { m: PM.t(E.mes), n: x.n, t: E.total })}`, 'gold', 3000);
    }
  }
  // la temporada en una tarjeta (Misiones y Perfil): escalón, barra, próximo premio y días que quedan
  function temporadaHTML() {
    if (!PM.temporada) return '';
    const E = PM.temporada.estado(S());
    const pista = Array.from({ length: E.total }, (_, i) => { const n = i + 1, p = E.premio(n); return p ? `<i class="tp-p ${n <= E.esc ? 'ok' : ''}" title="${esc(PM.t(p.txt))}">${p.ic}</i>` : `<i class="${n <= E.esc ? 'ok' : ''}"></i>`; }).join('');
    return `<div class="mission temporada"><div class="mt">🎟️ ${PM.t('Temporada de {m}', { m: PM.t(E.mes) })}<span>${E.esc}/${E.total}</span></div>
      <div class="tp-pista">${pista}</div>
      <div class="bar"><i style="width:${E.esc >= E.total ? 100 : (E.enEscalon / E.porEscalon * 100).toFixed(1)}%"></i></div>
      <small>${E.esc >= E.total ? PM.t('¡Temporada completada! Eres campeón del mes.') : PM.t('{p} puntos para el siguiente escalón', { p: PM.fmtNum(E.porEscalon - E.enEscalon) })}${E.sig ? ' · ' + PM.t('Próximo premio en el {n}: {x}', { n: E.sig.n, x: E.sig.ic + ' ' + PM.t(E.sig.txt) }) : ''} · ${E.diasQuedan === 1 ? PM.t('acaba hoy') : PM.t('quedan {d} días', { d: E.diasQuedan })}</small></div>`;
  }
  // la pintura ×2 de un tesoro, a la vista mientras dure (con los minutos que quedan)
  function verBoost() {
    const el = $('#boost'); if (!el) return;
    const q = (S().boostHasta || 0) - Date.now(), on = q > 0 && !!session;
    el.classList.toggle('show', on);
    if (on) el.textContent = '🎁 ' + PM.t('Pintura ×2 · {m} min', { m: Math.max(1, Math.ceil(q / 60000)) });
  }

  // Captura por permanencia: CAPTURE_SECONDS seguidos a menos de CAPTURE_RADIUS del monumento.
  // t = hora real de la lectura GPS (con la pantalla bloqueada las lecturas llegan luego, en lote).
  // Captura de VARIOS a la vez: cada lugar en cuyo radio estás cuenta su propio tiempo; si hay varios juntos
  // (castillo + palacio + museo en la misma plaza…), a los 10 s se conquistan todos.
  let dwells = {};   // id -> { lm, since, rec }
  var relojDesfase = 0, fixDeDiario = false;   // (var: onMove y onFix están antes) reloj del móvil − reloj del GPS · lectura del diario en curso
  // al empezar, pausar, reanudar o terminar, las capturas a medias se cancelan: antes, una empezada antes de la pausa seguía
  // contando su tiempo y al reanudar se conquistaba sin haber estado los 10 s (informe de Codex, 17-nov-2026)
  function cortarCapturas() { dwells = {}; showDwell(); }
  const canCapture = (lm, t) => { const r = S().landmarks[lm.id]; return !r || (Number.isFinite(t) ? t : Date.now()) - r.last > G.REVISIT_MS; };
  // t: SIEMPRE en el reloj del móvil (onMove convierte la hora del GPS con relojDesfase). Antes se mezclaban los dos relojes:
  // con el móvil atrasado la captura no terminaba nunca; adelantado, era al instante (auditoría v0.9.25, GPS-05).
  // deReloj: la llamada de cada segundo. Una captura abierta con filas recuperadas del diario (horas de hace minutos) se
  // completa si esas filas cubren los 10 s; si no, cualquier lectura en directo (reloj o soltarCola) la vuelve a empezar desde ahora
  function checkDwell(p, t, visible, deReloj) {
    if (!session || session.paused) { dwells = {}; showDwell(); return; }
    // los que ya estaban en marcha: ¿sigues cerca?, ¿ha pasado el tiempo?
    for (const [id, dw] of Object.entries(dwells)) {
      if ((deReloj || !fixDeDiario) && dw.rec) { dw.rec = false; dw.since = t; }
      const lmAct = W.landmarks[id] || dw.lm;
      if (PM.geo.dist(p, lmAct.pos) > (lmAct.capR || CAPTURE_RADIUS) + (CAPTURE_EXIT - CAPTURE_RADIUS) || !canCapture(lmAct, t)) {
        if (visible && canCapture(lmAct, t)) toast(`📸 Te has alejado de ${lmAct.emoji} ${PM.esc(lmAct.name)}: captura cancelada`, 'warn', 2500);
        delete dwells[id];
      } else if (t - dw.since >= CAPTURE_SECONDS * 1000) {
        delete dwells[id];
        G.visitLandmark(lmAct, t);
      }
    }
    // los nuevos dentro de su radio de captura (da igual lo cerca que estén unos de otros)
    const nuevos = [];
    for (const id in W.landmarks) {
      const lm = W.landmarks[id];
      if (dwells[id] || !canCapture(lm, t) || PM.geo.dist(p, lm.pos) > (lm.capR || CAPTURE_RADIUS)) continue;
      dwells[id] = { lm, since: t, rec: fixDeDiario }; nuevos.push(lm);
    }
    if (nuevos.length && visible) PM.vibrate(30);
    if (visible) showDwell(t);
  }
  let lastDwellTick = '', prepSobre = null;
  function showDwell(t) {
    const el = $('#capture');
    const list = Object.values(dwells).sort((x, y) => x.since - y.since);
    if (!list.length) { el.classList.remove('show', 'urgente'); el.dataset.capKey = ''; lastDwellTick = ''; return; }
    const dw = list[0], now = t || Date.now();
    const frac = Math.max(0, Math.min(1, (now - dw.since) / (CAPTURE_SECONDS * 1000)));
    const left = Math.max(0, CAPTURE_SECONDS - Math.floor((now - dw.since) / 1000));
    const rar = W.RARITY[dw.lm.rarity] || W.RARITY.comun;
    const col = dw.lm.must ? '#f59e0b' : (rar.color || '#f59e0b');
    const key = list.map((x) => x.lm.id).join('|');
    const names = list.length === 1 ? PM.esc(dw.lm.name) : `${list.length} lugares a la vez`;
    const sub = list.length === 1 ? `${dw.lm.must ? '⭐ Imprescindible · ' : ''}${PM.esc(rar.label)} · quédate cerca` : list.map((x) => esc(x.lm.emoji || '📍')).join(' ');
    if (el.dataset.capKey !== key) {
      el.dataset.capKey = key;
      el.style.setProperty('--cap-c', col);
      el.innerHTML = `<div class="cap-ring"><svg viewBox="0 0 44 44" aria-hidden="true"><circle class="cr-bg" cx="22" cy="22" r="20"/><circle class="cr-fg" cx="22" cy="22" r="20"/></svg><span>${esc(dw.lm.emoji || '📍')}</span></div>
        <div class="cap-info"><div class="cap-top"><b class="cap-name">${names}</b><b class="cap-sec">${left} s</b></div><small class="cap-sub">${sub}</small><span class="cap-bar"><i></i></span></div>`;
    }
    const ring = el.querySelector('.cr-fg'), bar = el.querySelector('.cap-bar i'), sec = el.querySelector('.cap-sec');
    if (ring) ring.style.strokeDashoffset = (125.66 * (1 - frac)).toFixed(2);
    if (bar) bar.style.width = (frac * 100).toFixed(1) + '%';
    if (sec) sec.textContent = left > 0 ? `${left} s` : PM.t('¡Ya!');
    el.classList.add('show');
    el.classList.toggle('urgente', left <= 3 && left > 0);
    if (left <= 7 && left > 0 && prepSobre !== dw.lm.id && !document.hidden) { prepSobre = dw.lm.id; PM.cards.preparaSobre(); }   // (el sobre se prepara mientras cuenta)
    // Tensión auditiva y háptica en los últimos 3-2-1 segundos antes del sobre
    const tickKey = dw.lm.id + ':' + left;
    if (left >= 1 && left <= 3 && lastDwellTick !== tickKey && !document.hidden) {
      lastDwellTick = tickKey;
      if (PM.sound && PM.sound.tick) PM.sound.tick(left);
      PM.vibrate(left === 1 ? 26 : 12);
    }
  }
  // quieto junto al monumento no llegan lecturas nuevas del GPS: se comprueba cada segundo con la última posición
  // (pero solo si esa posición es reciente: al volver del bolsillo —la web congelada—, recuperando el diario o con lecturas en
  // cola, `pos` es la de hace minutos y la captura se daba sin haber estado los 10 s; entonces vuelve a contar desde ahora:
  // auditoría v0.9.43, GPS-02)
  setInterval(() => {
    if (!session || session.paused) return;
    if (mode === 'gps' && (recuperando || recPromesa || vivasEnCola.length || !lastFixT || Date.now() - lastFixT > 30000)) {
      const ahora = Date.now(); for (const dw of Object.values(dwells)) if (!dw.rec) dw.since = ahora;
      return;
    }
    checkDwell(pos, Date.now(), !document.hidden, true);
  }, 1000);
  if (W.proteger) W.proteger((id) => !!dwells[id]);   // (lo que estás capturando no desaparece del mapa a mitad, aunque cambie la selección)   // también en el bolsillo: quieto junto a un lugar, el GPS no manda nada nuevo

  function checkLandmarks(p, visible = true, t = Date.now()) {
    const n = nearestLandmark(p);
    nearCache = { t: performance.now(), v: n };
    auraEl.classList.toggle('on', n.d <= AURA_RADIUS);
    $('#aura').classList.toggle('show', n.d <= AURA_RADIUS);
    if (n.lm && n.d <= AURA_RADIUS) $('#aura').textContent = `✨ Aura de ${PM.t(n.lm.kind).toLowerCase()} · pintura x2`;
    checkDwell(p, t, visible);
  }

  // Ritmos: todos pintan igual (de paseo lento a correr rápido). Solo por encima de MAX_SPEED (vehículo) no se pinta.
  const PACES = [
    { key: '1', v: 0.85, max: 3.5, icon: '🐢', name: 'paseo lento' },
    { key: '2', v: 1.4, max: 5.8, icon: '🚶', name: 'andando' },
    { key: '3', v: 1.9, max: 7.5, icon: '🚶‍♂️💨', name: 'andando rápido' },
    { key: '4', v: 2.8, max: 12, icon: '🏃', name: 'trotando' },
    { key: '5', v: 4.4, max: MAX_SPEED * 3.6, icon: '🏃💨', name: 'corriendo rápido' },
  ];
  let pace = 1;

  // --- Simulación: teclado, joystick, click para caminar ---
  const keys = {};
  let joy = { x: 0, y: 0 };
  let target = null;
  window.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
    keys[e.key.toLowerCase()] = true;
    if (e.key.toLowerCase() === 'g') { turbo = !turbo; toast(turbo ? '🚀 TURBO DEV activado (25 m/s)' : '🚶 Turbo desactivado', 'info'); }
    if (e.key.toLowerCase() === 'c') recenter();
    const pi = PACES.findIndex((p) => p.key === e.key);
    if (pi >= 0) { pace = pi; turbo = false; toast(`${PACES[pi].icon} Ritmo: ${PACES[pi].name} (${(PACES[pi].v * 3.6).toFixed(1)} km/h)`, 'info', 1800); }
    if (['arrowup', 'arrowdown', 'arrowleft', 'arrowright', ' '].includes(e.key.toLowerCase())) e.preventDefault();
    if (mode === 'sim') target = null;
  });
  window.addEventListener('keyup', (e) => { keys[e.key.toLowerCase()] = false; });
  window.addEventListener('blur', () => { for (const k in keys) keys[k] = false; });   // (la ventana pierde el foco con una tecla pulsada: no se queda andando)

  map.on('click', (e) => {
    if (mapReady && map.getLayer('pm-lms') && map.queryRenderedFeatures(e.point, { layers: ['pm-lms'] }).length) return;   // tocó un lugar
    const p = [e.lngLat.lat, e.lngLat.lng];
    if (mode !== 'sim') return;
    if (e.originalEvent.ctrlKey || e.originalEvent.metaKey) { teleport(p); return; }
    target = p;
    follow = true; zoomAround();
  });
  // ---------------- Pintar a mano (corregir lo que el GPS dejó sin pintar) ----------------
  // Mantén pulsada una calle: se pinta ese tramo (la misma calle, a los dos lados, hasta 150 m) si pasa junto a un
  // recorrido tuyo (a menos de 30 m). El GPS nunca será perfecto (una acera rara, un túnel): así no hace falta volver.
  // Solo junto a tus recorridos: no se puede pintar lo que no has andado.
  const MANO_PASILLO = 30, MANO_MAX = 150;   // (30 m: el GPS desviado más una acera ancha; una calle paralela suele quedar más lejos)
  function junto(p) {
    const tracks = (S().walks || []).map((w) => w.track || []).concat(session && session.track ? [session.track] : []);
    const dLat = MANO_PASILLO / 111320 * 3;
    for (const tr of tracks) for (let i = 1; i < tr.length; i++) {
      const a = tr[i - 1], b = tr[i];
      if (!a || !b || (Math.abs(a[0] - p[0]) > dLat && Math.abs(b[0] - p[0]) > dLat) || PM.geo.dist(a, b) > 400) continue;
      if (PM.geo.distToPolyline(p, [a, b]) <= MANO_PASILLO) return true;
    }
    return false;
  }
  function tramoAMano(p) {
    const c = W.piecesNear(p, 15).filter((pc) => !pc.trail).map((pc) => [pc, PM.geo.distToPolyline(p, pc.pts)]).sort((a, b) => a[1] - b[1])[0];
    if (!c) return { motivo: 'Ahí no hay ninguna calle del mapa.' };
    const pc0 = c[0];
    if (S().painted[pc0.id]) return { motivo: 'Esa calle ya está pintada.' };
    if (!junto(pc0.mid)) return { motivo: 'Solo puedes pintar a mano calles junto a un recorrido tuyo (a menos de 30 m).' };
    // la misma calle a los dos lados (en línea: menos de 25°), sin pintar y junto a tus recorridos
    const kx = Math.cos(p[0] * Math.PI / 180), vec = (a, b) => { const v = [b[0] - a[0], (b[1] - a[1]) * kx], l = Math.hypot(v[0], v[1]); return l ? [v[0] / l, v[1] / l] : null; };
    const pegados = (q) => W.piecesNear(q, 3).filter((o) => !o.trail && (PM.geo.dist(o.pts[0], q) < 1.5 || PM.geo.dist(o.pts[o.pts.length - 1], q) < 1.5));
    const out = [pc0], vistos = new Set([pc0.id]);
    let largo = pc0.len;
    for (const [desde, hacia] of [[pc0.pts[0], pc0.pts[pc0.pts.length - 1]], [pc0.pts[pc0.pts.length - 1], pc0.pts[0]]]) {
      let cur = hacia, dir = vec(desde, hacia);
      while (dir && largo < MANO_MAX) {
        let mejor = null, bc = 0.9;
        for (const o of pegados(cur)) {
          if (vistos.has(o.id)) continue;
          const lejos = PM.geo.dist(o.pts[0], cur) < PM.geo.dist(o.pts[o.pts.length - 1], cur) ? o.pts[o.pts.length - 1] : o.pts[0];
          const v = vec(cur, lejos), cs = v ? v[0] * dir[0] + v[1] * dir[1] : 0;
          if (cs > bc) { bc = cs; mejor = [o, lejos, v]; }
        }
        if (!mejor || S().painted[mejor[0].id] || !junto(mejor[0].mid)) break;
        vistos.add(mejor[0].id); out.push(mejor[0]); largo += mejor[0].len; cur = mejor[1]; dir = mejor[2];
      }
    }
    return { tramos: out, largo };
  }
  let manoT = 0;
  function pintarAMano(p) {
    if (Date.now() - manoT < 1200 || !mapReady) return;   // (en algunos móviles llegan la pulsación larga y el menú a la vez)
    manoT = Date.now();
    const r = tramoAMano(p);
    if (!r.tramos) { toast(r.motivo, 'info', 3500); return; }
    PM.vibrate(30);
    setSrc('pm-mano', FC(r.tramos.map((q) => lineF(q.pts))));   // lo que se pintaría, resaltado
    openSheet('🖌️ Pintar a mano', `<p>¿Pinto este tramo de calle (${PM.fmtDist(r.largo)})? Pasa junto a un recorrido tuyo: si el GPS lo dejó sin pintar, así queda como andado.</p>
      <button class="btn on" id="mano-si" style="width:100%;margin:6px 0">🖌️ Pintar ${PM.fmtDist(r.largo)}</button>`);
    const limpiar = () => setSrc('pm-mano', FC([]));
    const sh = $('#sheet'), obs = new MutationObserver(() => { if (!sh.classList.contains('show')) { limpiar(); obs.disconnect(); } });
    obs.observe(sh, { attributes: true, attributeFilter: ['class'] });
    $('#mano-si').addEventListener('click', () => {
      let n = 0; for (const q of r.tramos) if (!S().painted[q.id]) { G.paintPiece(q, false); n++; }
      const s = S(); s.stats.aMano = (s.stats.aMano || 0) + 1; PM.state.save();
      closeSheet(); limpiar(); flushPaint();
      toast(`🖌️ Pintado a mano: ${PM.fmtDist(r.largo)}`, 'ok', 2500);
    });
  }
  // pulsación larga en el móvil (650 ms sin moverse) y botón derecho en el ordenador
  let lp = null;
  const lpFin = () => { if (lp) { clearTimeout(lp.t); lp = null; } };
  map.on('touchstart', (e) => {
    lpFin();
    if (!e.originalEvent.touches || e.originalEvent.touches.length !== 1) return;
    const ll0 = e.lngLat; lp = { pt: e.point, t: setTimeout(() => { lp = null; pintarAMano([ll0.lat, ll0.lng]); }, 650) };
  });
  map.on('touchmove', (e) => { if (lp && Math.hypot(e.point.x - lp.pt.x, e.point.y - lp.pt.y) > 10) lpFin(); });
  map.on('touchend', lpFin); map.on('touchcancel', lpFin); map.on('movestart', (e) => { if (e.originalEvent) lpFin(); });
  map.on('contextmenu', (e) => { lpFin(); pintarAMano([e.lngLat.lat, e.lngLat.lng]); });
  map.on('dragstart', () => { if (touching >= 2 && follow) return;   // pinza siguiéndote: es zoom, no te dejo de seguir
    follow = false; zoomAround(); $('#btn-center').classList.add('show'); clearTimeout(recenterTimer); });
  map.on('dragend', () => { clearTimeout(recenterTimer); recenterTimer = setTimeout(recenter, 8000); });
  map.on('zoomend', () => camera());
  window.addEventListener('resize', () => { padCache.t = 0; camera(); });

  // Joystick táctil (modo simulación en el móvil)
  (function joystick() {
    const base = $('#joy'), knob = $('#joy .knob');
    let active = false, cx = 0, cy = 0;
    const R = 45;
    const startJ = (x, y) => { active = true; const r = base.getBoundingClientRect(); cx = r.left + r.width / 2; cy = r.top + r.height / 2; moveJ(x, y); };
    const moveJ = (x, y) => {
      if (!active) return;
      let dx = x - cx, dy = y - cy;
      const l = Math.hypot(dx, dy);
      if (l > R) { dx *= R / l; dy *= R / l; }
      knob.style.transform = `translate(${dx}px, ${dy}px)`;
      joy = { x: dx / R, y: -dy / R };
      target = null;
    };
    const endJ = () => { active = false; joy = { x: 0, y: 0 }; knob.style.transform = ''; };
    base.addEventListener('touchstart', (e) => { e.preventDefault(); startJ(e.touches[0].clientX, e.touches[0].clientY); }, { passive: false });
    base.addEventListener('touchmove', (e) => { e.preventDefault(); moveJ(e.touches[0].clientX, e.touches[0].clientY); }, { passive: false });
    base.addEventListener('touchend', endJ);
    base.addEventListener('touchcancel', endJ);   // (un aviso del sistema o un gesto cancela el toque: el muñeco se para)
    base.addEventListener('mousedown', (e) => { startJ(e.clientX, e.clientY); });
    window.addEventListener('mousemove', (e) => moveJ(e.clientX, e.clientY));
    window.addEventListener('mouseup', endJ);
  })();

  // ---------------- Orientación del mapa: norte fijo o girar hacia donde andas ----------------
  let orient = 'north';
  try { orient = localStorage.getItem('pintamapa_orient') || 'north'; } catch (e) {}
  let heading = 0;            // grados, 0 = norte, sentido horario (lo que se muestra, suavizado)
  let headingTarget = 0;      // hacia donde hay que girar
  let simTurned = false;      // en el simulador, el giro con A/D manda sobre el rumbo calculado
  let lastBearingT = 0, lastCourseT = 0;
  let compass = null;         // brújula del móvil (para cuando estás parado)
  const angDiff = (a, b) => ((b - a + 540) % 360) - 180;
  function setHeadingTarget(h) { headingTarget = (h + 360) % 360; wakeLoop(); }
  function onCompass(e) {
    if (orient !== 'heading' || document.hidden) return;
    let h = null;
    if (e.webkitCompassHeading != null) h = e.webkitCompassHeading;
    else if (e.absolute && e.alpha != null) h = (360 - e.alpha) % 360;
    if (h == null) return;
    compass = compass == null ? h : (compass + angDiff(compass, h) * 0.15 + 360) % 360;
    compassT = Date.now(); wakeLoop();
  }
  window.addEventListener('deviceorientationabsolute', onCompass);
  // En Android la web no recibe el norte: brújula nativa (sensor de rotación), solo en modo rumbo y con la app a la vista
  // Plugins nativos: en la app van en Capacitor.Plugins (la web cargada desde el móvil NO trae registerPlugin;
  // antes se buscaba ahí y por eso el GPS de segundo plano, la brújula y el aviso de batería nunca se activaban)
  function nativePlugin(name) { const C = window.Capacitor; return (PM.isNative && C && ((C.Plugins && C.Plugins[name]) || (C.registerPlugin && C.registerPlugin(name)))) || null; }
  const CompassN = nativePlugin('Compass');
  let compassT = 0, compassOn = false, compassListen = false;
  let compassWoke = null;
  function compassSync() {
    if (!CompassN) return;
    const want = orient === 'heading' && !document.hidden;
    if (want && !compassOn) {
      compassOn = true;
      if (!compassListen) {
        compassListen = true;
        CompassN.addListener('heading', (d) => {
          const h = d.heading;
          compass = compass == null ? h : (compass + angDiff(compass, h) * 0.35 + 360) % 360;
          compassT = Date.now();
          // (16 avisos por segundo: solo se despierta el dibujo si el rumbo ha cambiado 1° desde la última vez, no por
          // el temblor del sensor con el móvil quieto)
          if (compassWoke == null || Math.abs(angDiff(compassWoke, compass)) >= 1) { compassWoke = compass; wakeLoop(); }
        });
      }
      CompassN.start().catch(() => { compassOn = false; });
    } else if (!want && compassOn) { compassOn = false; CompassN.stop().catch(() => {}); }
  }
  document.addEventListener('visibilitychange', compassSync);
  window.addEventListener('deviceorientation', (e) => { if (e.webkitCompassHeading != null) onCompass(e); });
  // cada fotograma: girar poco a poco hacia el rumbo (sin saltos)
  let pitchTarget = 0;
  function stepPitch(dt) {
    const p = map.getPitch(), d = pitchTarget - p;
    if (Math.abs(d) > 0.3 && !gestureBusy()) map.setPitch(p + d * Math.min(1, dt * 5));
  }
  function stepHeading(dt) {
    // brújula (hacia donde apunta el móvil) si la hay; si no, el rumbo del GPS / de la marcha
    const walkingNow = mode === 'gps' && speed > 0.6 && Date.now() - Math.max(lastMoveT, lastCourseT) < 6000;
    if (orient === 'heading' && compass != null && Date.now() - compassT < 1500 && !walkingNow && !(mode === 'sim' && (simTurned || target)) && Math.abs(angDiff(headingTarget, compass)) >= 2) setHeadingTarget(compass);   // (el temblor de la brújula, < 2°, no gira el mapa: menos batería)
    const d = angDiff(heading, headingTarget);
    if (Math.abs(d) < 0.3) return;
    heading = (heading + d * Math.min(1, dt * (mode === 'gps' ? 2.2 : 4)) + 360) % 360;
    applyBearing();
  }

  let lastMoveT = 0, headAnchor = null;
  // El rumbo se mide desde un punto de referencia que queda unos metros atrás (entre fotogramas o
  // lecturas seguidas apenas te mueves y el ángulo saldría con ruido o no se actualizaría nunca).
  function updateHeading(_a, b) {
    if (!headAnchor) { headAnchor = b.slice(); return; }
    const a = headAnchor;
    const d = PM.geo.dist(a, b);
    if (d > 60) { headAnchor = b.slice(); return; }       // salto (teletransporte, hueco): se reinicia
    if (d < (mode === 'gps' ? 12 : 4)) return;            // aún poco recorrido: se espera (con GPS, 12 m: menos tumbos)
    headAnchor = b.slice();
    if (simTurned && mode === 'sim' && orient === 'heading' && !target) return;
    const dx = (b[1] - a[1]) * PM.geo.mPerDegLon(a[0]), dy = (b[0] - a[0]) * PM.geo.mPerDegLat;
    const h = (Math.atan2(dx, dy) * 180 / Math.PI + 360) % 360;
    lastMoveT = Date.now();
    if (mode === 'gps' && Date.now() - lastCourseT < 3000) return;   // ya hay rumbo del GPS, más fiable
    const hs = alongStreet(b, h);
    if (mode === 'gps' && !confirmTurn(hs)) return;
    setHeadingTarget(hs);
  }
  // Si vas por una calle, el mapa se alinea con ELLA (no con el rumbo del GPS, que baila unos grados de lado a lado):
  // la calle más cercana (< 15 m) cuyo sentido se parece al de la marcha (± 35°); en un cruce o en una plaza, el rumbo tal cual.
  function alongStreet(p, h) {
    let best = null, bd = 15;
    const kx = PM.geo.mPerDegLon(p[0]), ky = PM.geo.mPerDegLat;
    for (const pc of W.piecesNear(p, 15)) {
      const pts = pc.pts;
      for (let i = 1; i < pts.length; i++) {
        const ax = (pts[i - 1][1] - p[1]) * kx, ay = (pts[i - 1][0] - p[0]) * ky, bx = (pts[i][1] - p[1]) * kx, by = (pts[i][0] - p[0]) * ky;
        const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy;
        if (L < 1) continue;
        const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L)), d = Math.hypot(ax + t * dx, ay + t * dy);
        if (d >= bd) continue;
        let sb = (Math.atan2(dx, dy) * 180 / Math.PI + 360) % 360;
        if (Math.abs(angDiff(h, sb)) > 90) sb = (sb + 180) % 360;   // la calle en el sentido en que vas
        if (Math.abs(angDiff(h, sb)) > 35) continue;
        bd = d; best = sb;
      }
    }
    return best == null ? h : best;
  }

  // un giro brusco (> 120°, "media vuelta") solo se acepta si la siguiente medida lo confirma: fuera tumbos por ruido
  let flipCand = null;
  function confirmTurn(h) {
    if (Math.abs(angDiff(headingTarget, h)) <= 120) { flipCand = null; return true; }
    if (flipCand != null && Math.abs(angDiff(flipCand, h)) < 45) { flipCand = null; return true; }
    flipCand = h; return false;
  }

  function applyBearing(force) {
    const now = performance.now();
    const want = orient === 'heading' ? heading : 0;
    const cur = map.getBearing();
    const diff = Math.abs((((want - cur) % 360) + 540) % 360 - 180);
    if (force || (diff > 0.4 && now - lastBearingT > 33 && !gestureBusy())) { map.setBearing(want); lastBearingT = now; }
    const el = playerEl.querySelector('.arrow');
    if (el) el.style.transform = `rotate(${heading - map.getBearing()}deg)`;
    if (aguja) aguja.style.transform = `rotate(${-map.getBearing()}deg)`;   // (la aguja del botón señala siempre el norte de verdad)
  }
  const aguja = document.querySelector('#btn-orient .aguja');

  function setOrient(o) {
    orient = o;
    try { localStorage.setItem('pintamapa_orient', o); } catch (e) {}
    simTurned = false;
    headingTarget = heading;
    compassSync();
    applyBearing(true);
    pitchTarget = 0;   // siempre en 2D desde arriba (más claro y más fluido)
    set3D(false);
    camera();
    botonEstado('#btn-orient', 'on', o === 'heading', o === 'heading' ? '🧭 El mapa gira hacia donde andas' : '🧭 Norte arriba (mapa fijo)');
  }
  // estado de un botón del mapa: su color y lo que dice quien lo lee en voz alta
  function botonEstado(sel, cls, on, txt) { const b = $(sel), t = PM.t(txt).replace(/^[^\p{L}]+/u, ''); b.classList.toggle(cls, on); b.title = t; b.setAttribute('aria-label', t); }
  // Ver solo tus calles pintadas: oculta los lugares para conquistar (al empezar a pintar vuelven a salir)
  let placesOff = false;
  try { placesOff = localStorage.getItem('pintamapa_places_off') === '1'; } catch (e) {}
  function setPlaces(off, quiet) {
    placesOff = off;
    try { localStorage.setItem('pintamapa_places_off', off ? '1' : '0'); } catch (e) {}
    if (map.getLayer('pm-lms')) map.setLayoutProperty('pm-lms', 'visibility', off ? 'none' : 'visible');   // los halos los decide stepHalos
    fxSync();
    lugaresEstado();
    if (!quiet) toast(off ? '🖌️ Solo tus calles pintadas (los lugares, ocultos)' : '📍 Lugares para conquistar visibles', 'info');
  }
  function lugaresEstado() { botonEstado('#btn-places', 'off', placesOff, placesOff ? '🖌️ Solo tus calles pintadas (los lugares, ocultos)' : '📍 Lugares para conquistar visibles'); }
  lugaresEstado();
  $('#btn-places').addEventListener('click', () => setPlaces(!placesOff));
  $('#gps').addEventListener('click', () => toast('📡 ' + PM.esc($('#gps').title), 'info'));
  $('#btn-orient').addEventListener('click', () => {
    setOrient(orient === 'heading' ? 'north' : 'heading');
    toast(orient === 'heading' ? '🧭 El mapa gira hacia donde andas' + (mode === 'sim' ? ' (A/D giran, W/S avanzan)' : '') : '🧭 Norte arriba (mapa fijo)', 'info');
  });

  // ---------------- Foto de perfil ----------------
  gpsIcon('search');
  if (S().mystery || S().pet || S().bones) { delete S().mystery; delete S().pet; delete S().bones; PM.state.save(); }   // restos de funciones retiradas
  FUN = PM.fun.create({ map, S, W, G, toast, openSheet, celebrate, setSrc, FC, ll, circlePoly, $,
    getPos: () => pos, inSession: () => !!(session && !session.paused), sessionWalked: () => (session ? session.st.walked : 0),
    lookAt: (c, z) => { follow = false; zoomAround(); $('#btn-center').classList.add('show'); clearTimeout(recenterTimer); recenterTimer = setTimeout(recenter, 20000); map.easeTo({ center: ll(c), zoom: z, duration: 900 }); } });
  // «Tu semana pintando»: el domingo y el lunes, una vez por semana, aviso para ver el resumen en vídeo
  // todo lo pintado con su forma (de la memoria o, si su zona no está cargada, del almacén) y los barrios guardados
  function paintedAll() {
    const out = [], s = S();
    for (const id in s.painted) {
      const pc = W.pieces[id];
      if (pc) { out.push(pc); continue; }
      const g = pgeo.get(id);
      if (!g) continue;
      let len = 0; for (let i = 1; i < g.p.length; i++) len += PM.geo.dist(g.p[i - 1], g.p[i]);
      out.push({ id, pts: g.p, len, mid: g.p[Math.floor(g.p.length / 2)], trail: false });
    }
    return out;
  }
  const artCtx = () => ({ S, W, paintedAll, barrioShapes: () => bgeo });
  const openWeek = () => PM.need('lib/mp4-muxer.js', 'js/replay.js', 'js/wrapped.js').then(() => PM.wrapped.open(artCtx())).catch(() => toast('Sin conexión para abrir el vídeo', 'warn'));
  setTimeout(() => {
    // la última semana TERMINADA (lunes a domingo), la primera vez que se abre la app después: antes salía el domingo por la
    // mañana con «los últimos 7 días» (con un día de la semana anterior y sin el domingo) y ya no volvía a salir
    const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
    const hasta = d.getTime(); d.setDate(d.getDate() - 7);
    const desde = d.getTime(), wk = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    // (con la clave vieja, «año-nº de semana desde el 1 de enero», esa semana ya se avisó: no se vuelve a avisar de una anterior)
    const vieja = /^(\d{4})-(\d{1,2})$/.exec(S().wrappedWeek || ''), yaAvisada = !!vieja && hasta <= new Date(+vieja[1], 0, 1 + 7 * +vieja[2]).getTime();
    if (S().wrappedWeek !== wk && !yaAvisada && (S().walks || []).some((w) => w.start >= desde && w.start < hasta)) {
      S().wrappedWeek = wk; PM.state.save();
      const el = toast('📽️ <b>¡Tu semana pintando está lista!</b> Toca para verla', 'gold', 8000);
      el.style.pointerEvents = 'auto'; el.style.cursor = 'pointer'; el.addEventListener('click', openWeek);
    }
  }, 5000);

  // Gancho de pruebas (consola del navegador): PM.debug.walkTo([lat, lon]), PM.debug.setPace(0..4)
  PM.debug = { map, fiesta: (nivel, desde) => { const h = PM.hitoNivel(desde != null ? desde : nivel - 1, nivel); if (h) fiesta(h, []); return h; }, repasar: (x) => repasarPaseo(x), repintar: (t, a, b) => repintarRecorrido(t, a, b), repasoPendiente: () => repasoPendiente(), walkTo(p) { target = p; follow = true; }, setPace(i) { pace = i; turbo = false; }, get pos() { return pos.slice(); },
    get bearing() { return map.getBearing(); }, get heading() { return heading; }, get gap() { return { lastP, lastT, pending: pendingGaps.length, autoResumed, lastSeen: session && session.lastSeen }; }, trim: () => trimMemory(), revisar: () => revisarCartas(), backup: () => buildBackup(), importData: (d) => importData(d), fix(lat, lon, t, acc = 5, spd, brg) { const m = mode; mode = 'gps'; try { onFix({ latitude: lat, longitude: lon, accuracy: acc, speed: spd, bearing: brg }, t); } finally { mode = m; } }, newSession() { if (session) endSession(); startSession(); closeSheet(); }, endSession: () => endSession(), get sessionTrack() { return session && session.track; }, harvest: () => harvestOld(), flushGeo: () => geoFlush(), get geo() { return { pgeo: pgeo.size, zonas: pgeoTile.size, barrios: Object.keys(bgeo).length, recogidas: Object.keys(harvested).length, ready: geoReady }; }, get painted() { return paintedF; },
    // avanza el juego n fotogramas a mano (pruebas con la pestaña oculta, donde el navegador congela la animación)
 };
  PM.debug.fx = (id) => conquestFX(id || curBarrio);   // pruebas: animación de conquista
  PM.debug.conquista = (id) => { const k = id || curBarrio, B = W.barrios[k]; conquestFX(k); setTimeout(() => celebrate(B && B.name || PM.t('Este barrio'), 'Has pintado el 60 % de sus calles. Rango Bronce. +2000 · Plata al 80 %, Oro al 90 %', '🥉', { conq: { kick: '¡Barrio conquistado!', col: PM.RANKS[0].color } }), 1900); };   // pruebas: el gran momento entero

  let lastFrame = performance.now();
  function loop(now) {
    const dt = Math.min(0.1, (now - lastFrame) / 1000);
    lastFrame = now;
    if (mode === 'sim') {
      let dx = 0, dy = 0;
      const fwd = (keys['arrowup'] || keys['w'] ? 1 : 0) - (keys['arrowdown'] || keys['s'] ? 1 : 0);
      const side = (keys['arrowright'] || keys['d'] ? 1 : 0) - (keys['arrowleft'] || keys['a'] ? 1 : 0);
      if (orient === 'heading') {
        if (side) { heading = (heading + side * 90 * dt + 360) % 360; headingTarget = heading; simTurned = true; applyBearing(); }
        const hr = heading * Math.PI / 180;
        dx = Math.sin(hr) * fwd; dy = Math.cos(hr) * fwd;
        // joystick: relativo a la pantalla (arriba = hacia delante)
        const br = -map.getBearing() * Math.PI / 180;
        const jx = joy.x * Math.cos(br) + joy.y * Math.sin(br), jy = -joy.x * Math.sin(br) + joy.y * Math.cos(br);
        dx = Math.sin(hr) * fwd + jx; dy = Math.cos(hr) * fwd + jy;
      } else {
        dx = side + joy.x; dy = fwd + joy.y;
      }
      if (target && !dx && !dy) {
        const d = PM.geo.dist(pos, target);
        if (d < 1) target = null;
        else {
          dx = (target[1] - pos[1]) * PM.geo.mPerDegLon(pos[0]) / d;
          dy = (target[0] - pos[0]) * PM.geo.mPerDegLat / d;
        }
      }
      const l = Math.hypot(dx, dy);
      if (l > 0.05) {
        if (l > 1) { dx /= l; dy /= l; }
        const v = turbo ? 25 : (keys['shift'] ? PACES[4].v : PACES[pace].v); // ritmo elegido / Shift = correr rápido / turbo dev
        pos = PM.geo.offset(pos, dx * v * dt, dy * v * dt);
        speed = v * Math.min(1, l);   // en simulación la velocidad es exacta
        onMove(pos);
      } else if (speed > 0) { speed = 0; updateSpeedBadge(); }
    }
    stepDisplay(now);
    stepHeading(dt);
    stepPitch(dt);
    stepHalos();
    G.tickCombo(Date.now());
    flushPaint();
    // sin nada que mover (quieto, sin girar, sin pintar pendiente): el bucle descansa 1/4 s en vez de ir a 60 por
    // segundo. Cualquier novedad (GPS, giro, simulador) lo despierta al momento con wakeLoop().
    const busy = mode === 'sim' || anim || Math.abs(angDiff(heading, headingTarget)) >= 0.3 || Math.abs(map.getPitch() - pitchTarget) > 0.3
      || streetsDirty || paintedDirty || paintedAdd;
    if (busy) requestAnimationFrame(loop);
    else loopSleep = setTimeout(() => { loopSleep = null; requestAnimationFrame(loop); }, 250);
  }
  let loopSleep = null;
  function wakeLoop() { if (loopSleep) { clearTimeout(loopSleep); loopSleep = null; lastFrame = performance.now(); requestAnimationFrame(loop); } }

  // icono del GPS junto a la velocidad: buscando = antena animada; con señal = fijo (verde, o ámbar si es impreciso)
  function gpsIcon(st, acc) {
    const el = $('#gps'), key = st + (st === 'weak' ? Math.round(acc / 10) : '');
    if (el.dataset.k === key) return;
    el.dataset.k = key;
    el.className = 'fab mapa gps-' + st + (el.classList.contains('show') ? ' show' : '');
    el.title = PM.t({ search: 'Buscando GPS…', ok: `GPS con señal (±${Math.round(acc || 0)} m)`, weak: `GPS impreciso (±${Math.round(acc || 0)} m)`, off: 'GPS apagado (ahorrando batería)' }[st]);
    el.setAttribute('aria-label', el.title);
    el.innerHTML = `<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><circle class="g-dot" cx="12" cy="12" r="3.2"/><circle class="g-r1" cx="12" cy="12" r="6.5"/><circle class="g-r2" cx="12" cy="12" r="10"/></svg>${st === 'weak' ? `<small>±${Math.round(acc)}</small>` : ''}`;
  }
  // --- GPS real (con servicio en segundo plano en Android) ---
  // Ahorro de batería: el GPS solo está encendido durante una sesión activa (no en pausa),
  // el servicio nativo solo despierta cada DISTANCE_FILTER metros y con la app oculta no se redibuja nada.
  const DISTANCE_FILTER = 8;
  const BG = nativePlugin('BackgroundGeolocation');
  let gpsWatch = null;

  // rec: lectura recuperada del diario GPS nativo (con la app congelada en el bolsillo no llegó en su momento). Su hora es la
  // del GPS, no «ahora»; y una lectura en directo que ya se recuperó del diario (llega tarde, en tromba) no se repite
  function onFix(c, t, rec, deCola) {
    if (mode !== 'gps' || !c) return;
    if (!rec && t && t <= recHasta) return;
    // La app vuelve de estar congelada (más de 20 s sin lecturas en directo) o se está recuperando el diario: esta lectura
    // ESPERA a que entre antes lo que el servicio apuntó mientras tanto. Antes se usaba en el acto, la «última hora» saltaba a
    // ahora y lo apuntado en el bolsillo ya no valía (paseo del 14-nov-2026: de ~600 posiciones apuntadas se recuperaron 10)
    if (!rec && !deCola && session && !session.paused && (recuperando || (lastFixT && Date.now() - lastFixT > 20000 && hayDiarioGps()))) {
      if (vivasEnCola.length < 500) vivasEnCola.push([c, t, tramoGps]);
      // (mientras espera —hasta 2 min—, tu punto y el icono del GPS sí se mueven: mostrar no pinta; el pintado sigue en la cola.
      // Antes el punto se quedaba quieto aunque anduvieras con la app a la vista —auditoría v0.9.29, UX-01—)
      const ac = c.accuracy || 0;
      gpsIcon(ac > 35 ? 'weak' : 'ok', ac);
      if (ac <= 35 && isFinite(c.latitude) && isFinite(c.longitude)) showAt([c.latitude, c.longitude], true);
      recuperarDiarioGps();
      return;
    }
    // (diferencia entre el reloj del móvil y el del GPS, de las lecturas en directo: para medir la captura con un solo reloj)
    if (!rec && !deCola && t && Math.abs(Date.now() - t) < 86400000) relojDesfase = Date.now() - t;
    const acc = c.accuracy || 0;
    if (session && !session.paused) anotarCrudo(c, t || c.time || Date.now(), acc, rec);
    gpsIcon(acc > 35 ? 'weak' : 'ok', acc);
    lastFixT = rec ? Math.max(lastFixT || 0, t) : Date.now();
    if (acc <= 35) lastBuenaT = rec ? Math.max(lastBuenaT || 0, t) : lastFixT;
    if (session && !session.paused && !rec) anotarDiario(acc);
    if (c.altitude != null && isFinite(c.altitude) && (c.altitudeAccuracy == null || c.altitudeAccuracy < 30)) lastAlt = c.altitude;
    if (acc > 35 && session && !session.paused) gpsSt().flojas++;
    if (acc > 35) {   // con mucho error podríamos pintar la calle de al lado: no pinta, pero sirve de guía para rellenar el hueco
      if (acc <= 120 && session && !session.paused) softFixes.push({ p: [c.latitude, c.longitude], t: t || c.time || Date.now() });
      if (softFixes.length > 60) softFixes.shift();
      return;
    }
    pos = [c.latitude, c.longitude];
    const f = { p: pos.slice(), t: t || c.time || Date.now(), acc, spd: c.speed, brg: c.bearing != null ? c.bearing : c.heading, rec: !!rec };
    if (!(session && !session.paused) || PM.debug.sinFiltro) { onMove(f.p, false, f.t, f.spd, f.brg); return; }
    // Pintando: cada lectura se confirma con la siguiente. Un rebote del GPS entre edificios (una lectura suelta
    // desviada 30-60 m) hacía que se trazara un camino hasta ella y de vuelta, pintando calles que no pisaste.
    if (!document.hidden && !rec) showAt(f.p, true);   // tu punto se mueve ya; lo que se pinta espera a la siguiente lectura
    holdFix(f);
  }
  let heldFix = null, heldTimer = null;
  function holdFix(f) {
    const h = heldFix; heldFix = null;
    if (h) {
      const base = lastP;
      fixDeDiario = !!h.rec;
      if (base && f) {
        const dev = PM.geo.distToPolyline(h.p, [base, f.p]);
        const vuelta = PM.geo.dist(base, h.p) + PM.geo.dist(h.p, f.p), recta = PM.geo.dist(base, f.p);
        // muy fuera del camino entre la anterior y la siguiente, y un «pico» (ida y vuelta): rebote, se descarta
        if (!(dev > Math.max(20, h.acc * 1.5) && vuelta > recta * 1.6 + 20)) onMove(h.p, false, h.t, h.spd, h.brg, true);
        else if (session) gpsSt().rebotes++;
      } else onMove(h.p, false, h.t, h.spd, h.brg, true);
      fixDeDiario = false;
    }
    heldFix = f || null;
    clearTimeout(heldTimer);
    if (heldFix) heldTimer = setTimeout(() => holdFix(null), 12000);   // parado (no llega otra lectura): se acepta
  }
  const flushHeldFix = () => { if (heldFix) holdFix(null); };

  // ahorro de batería: parado más de 90 s → el GPS solo avisa si te mueves 25 m; en cuanto andas, vuelve a 8 m
  let gpsSaver = false, gpsSaverT = 0;
  function gpsSaverCheck() {
    if (!gpsWatch || !gpsWatch.bg || !session || session.paused || document.hidden) return;   // con la pantalla apagada no se toca el GPS
    // (quieto no llegan lecturas y la velocidad se queda en la última: sin lecturas hace un minuto, también es estar parado)
    const still = Date.now() - Math.max(lastMoveT || 0, session.resumedAt || 0) > 90000 && (speed < 0.4 || Date.now() - lastFixT > 60000);
    if (still !== gpsSaver && Date.now() - gpsSaverT > 60000) { gpsSaver = still; gpsSaverT = Date.now(); startGPS(); }
  }
  setInterval(gpsSaverCheck, 30000);
  // Al guardar el móvil vuelve la precisión normal: con la pantalla apagada ya no se toca el GPS, y si estaba en ahorro
  // (parado con la app abierta), todo el paseo en el bolsillo iría con lecturas cada 25 m
  document.addEventListener('visibilitychange', () => { if (document.hidden && gpsSaver && gpsWatch && gpsWatch.bg) { gpsSaver = false; gpsSaverT = Date.now(); startGPS(); } });
  // Diario del paseo, minuto a minuto: [minuto, lecturas buenas, imprecisas, mejor precisión (m), pantalla apagada 0/1] y avisos
  // [minuto, 'qué']. Ocupa poco (unos 2 KB por hora) y se guarda con el paseo: así se sabe qué hizo el GPS en el bolsillo
  // (antes solo quedaba el recorrido, y un tramo rellenado por las calles no decía si el GPS se había callado o daba lecturas
  // imprecisas)
  function anotarDiario(acc) {
    const d = session.diario || (session.diario = []), m = Math.floor((Date.now() - session.start) / 60000);
    let e = d[d.length - 1];
    if (!e || e[0] !== m) { if (d.length >= 600) return; e = [m, 0, 0, 999, 0]; d.push(e); }
    if (acc <= 35) e[1]++; else e[2]++;
    e[3] = Math.min(e[3], Math.round(acc || 0)); if (document.hidden) e[4] = 1;
  }
  function avisoDiario(que) {
    if (!session) return;
    const a = session.avisos || (session.avisos = []);
    // (600: con 150, el paseo del 22-nov —3 h 51 min— se quedó sin avisos a partir del minuto 163, justo antes del corte de 1,4 km)
    if (a.length < 600) a.push([Math.floor((Date.now() - session.start) / 60000), String(que).slice(0, 24)]);
  }
  // El paseo NUNCA se pausa solo (orden del usuario, 8-nov-2026): solo con ⏸ o al finalizar. La pausa automática por «15 min
  // sin moverte» se equivocaba (GPS flojo o dormido en el bolsillo, un rato parado en un semáforo largo o un bar) y, como
  // apagaba el GPS, el resto del recorrido ya no se pintaba. Parado no se pinta ni se suma nada de todos modos (deriva).
  // ¿Quieto, o el GPS dormido? Sin lecturas no se sabe: el GPS no manda nada si no te mueves (filtro de 8-25 m), pero en el
  // bolsillo Android también puede dejar de darlas aunque andes. Antes, 15 min sin lecturas = «quieto»: se pausaba el paseo
  // y se APAGABA el GPS, y el resto del paseo ya no se pintaba. Ahora se pide una posición nueva: si te has movido (o el GPS
  // no contesta) era el GPS dormido, y se reinicia; si sigues en el mismo sitio, estabas quieto de verdad.
  let vigilando = false, vigilaT = 0;
  async function posicionAhora() {
    try {
      const Geo = isNative && window.Capacitor.Plugins.Geolocation;
      if (Geo) { const r = await Geo.getCurrentPosition({ enableHighAccuracy: true, timeout: 20000, maximumAge: 0 }); return r && r.coords ? { p: [r.coords.latitude, r.coords.longitude], acc: r.coords.accuracy || 0, t: r.timestamp || Date.now() } : null; }
      if (navigator.geolocation) return await new Promise((ok) => navigator.geolocation.getCurrentPosition((r) => ok({ p: [r.coords.latitude, r.coords.longitude], acc: r.coords.accuracy || 0, t: r.timestamp || Date.now() }), () => ok(null), { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 }));
    } catch (e) { /* sin respuesta */ }
    return null;
  }
  // Qué dice una posición pedida a propósito: 'movido' (el GPS estaba dormido: se reinicia), 'quieto' (precisa y en el
  // mismo sitio: solo esto permite pausar), 'incierto' (imprecisa, rara o sin respuesta: nunca justifica pausar) o
  // 'cancelado' (mientras se esperaba, el paseo terminó, se pausó o empezó otro: la respuesta ya no vale para nada)
  const coordOk = (p) => Array.isArray(p) && isFinite(p[0]) && isFinite(p[1]) && Math.abs(p[0]) <= 90 && Math.abs(p[1]) <= 180 && !(p[0] === 0 && p[1] === 0);
  async function gpsDespierto() {
    const ses = session;   // (la respuesta es para ESTE paseo)
    vigilando = true; vigilaT = Date.now();
    try {
      const q = await posicionAhora();
      if (session !== ses || !ses || ses.paused || mode !== 'gps') return 'cancelado';
      const ref = lastP || pos, g = gpsSt();
      const valida = q && coordOk(q.p), acc = valida ? +q.acc || 999 : 999;
      if (!valida) { if (g) g.reinicios = (g.reinicios || 0) + 1; avisoDiario('vig:sin respuesta'); PM.errores && PM.errores.add('aviso', 'GPS sin respuesta durante el paseo: se reinicia'); startGPS(); return 'incierto'; }
      const d = ref ? PM.geo.dist(q.p, ref) : 0;
      if (d > Math.max(60, acc)) {   // movido de verdad (más que su propio error): el GPS se había dormido
        if (g) g.reinicios = (g.reinicios || 0) + 1;
        avisoDiario('vig:movido ' + Math.round(d) + 'm');
        PM.errores && PM.errores.add('aviso', 'GPS dormido durante el paseo (te habías movido): se reinicia');
        startGPS();
        onFix({ latitude: q.p[0], longitude: q.p[1], accuracy: acc }, q.t || Date.now());   // (el tramo sin lecturas se rellena por las calles; con la hora del GPS, como las demás)
        return 'movido';
      }
      avisoDiario((acc <= 50 ? 'vig:quieto ' : 'vig:incierto ') + Math.round(acc) + 'm');
      // (solo lecturas flojas desde hace más de 2 min: el GPS puede estar atascado —22-nov, 15 min con lecturas de antena—. Con el
      // motor nativo —PmMotorGps— lo vigila él, y mejor: hasta apaga y enciende la ubicación. Sin él, al menos se vuelve a pedir)
      const Pm = isNative && nativePlugin('PmSystem');
      if (acc > 50 && !(Pm && Pm.estadoGps) && Date.now() - (lastBuenaT || 0) > 2 * 60000) {
        if (g) g.reinicios = (g.reinicios || 0) + 1;
        avisoDiario('vig:flojo, se reinicia');
        startGPS();
      }
      return acc <= 50 ? 'quieto' : 'incierto';   // (en el mismo sitio: el GPS sigue vivo y no hay nada que rellenar)
    } finally { vigilando = false; }
  }
  // Diario GPS nativo (APK native 9+): con la pantalla apagada en el bolsillo Android congela la parte web aunque el servicio
  // de GPS siga vivo (paseos del 13-nov-2026: ni una lectura en 7 min con el servicio en marcha). El servicio apunta cada
  // posición en un archivo; al despertar se recuperan las que no llegaron, en orden y con su hora, como si hubieran llegado
  // en su momento (pintan las calles por donde pasaste de verdad, no un relleno adivinado)
  var recHasta = 0, recuperando = false, recPromesa = null, vivasEnCola = [], tramoGps = 0;   // (var: onFix las mira y está antes)
  // Cada empezar, pausar, reanudar o terminar abre un tramo nuevo (tramoGps). Lo que estaba esperando del tramo anterior —las
  // lecturas en cola y la recuperación del diario que aún no ha contestado— ya no vale: antes, si pausabas y reanudabas (o
  // terminabas y empezabas otro paseo) en esos segundos, se pintaba en el tramo nuevo con posiciones del viejo y se unía el
  // salto de la pausa (informe de Codex, 17-nov-2026)
  function cortarTramoGps() { tramoGps++; vivasEnCola = []; }
  // (una sola recuperación a la vez: quien llegue mientras tanto espera a la que está en marcha)
  function recuperarDiarioGps() {
    if (!recPromesa) recPromesa = recuperarYa().finally(() => { recPromesa = null; });
    return recPromesa;
  }
  async function recuperarYa() {
    const P = isNative && nativePlugin('PmSystem');
    if (!P || !P.diarioGps || !gpsWanted()) { soltarCola(); return 0; }   // (APK anterior sin diario: como antes)
    const ses = session, tramo = tramoGps;
    recuperando = true;
    // La lectura en espera (se confirma con la siguiente) se aparta ya: su temporizador de 12 s se congela con la app, así
    // que casi siempre es la ÚLTIMA de antes de guardarse el móvil, más vieja que todo lo apuntado en el bolsillo. Antes,
    // al ver una fila más nueva que ella se dejaba de recuperar: se perdía todo
    const h = heldFix; heldFix = null; clearTimeout(heldTimer);
    let n = 0, hPuesta = !h;
    try {
      const desde = Math.max(lastT || 0, recHasta, ses.recDesde || ses.resumedAt || ses.start || 0);
      // (si el móvil no contesta, no se queda todo esperando para siempre: las lecturas en cola siguen a los 30 s como mucho)
      // Si tarda más de 8 s —el móvil está ocupado arrancando: mapa, calles, cartas— se sigue esperando a la MISMA lectura,
      // con las de en directo en cola: si se soltaran, su hora dejaría fuera todo lo apuntado con la app cerrada. Y «recDesde»
      // solo se borra si el diario contestó (antes se borraba sin haber recuperado nada: auditoría v0.9.25, GPS-02)
      // (hasta 2 min: si se soltaran antes, el hueco se rellenaba por el camino más corto con lo de en directo y lo apuntado con la
      // app cerrada ya no podía entrar —llega con horas anteriores— —auditoría v0.9.27, REV-01—. Y se vuelve a pedir a los 36 s y
      // a los 92 s, por si la primera petición se perdió)
      const espera = (ms) => new Promise((ok) => setTimeout(() => ok(null), ms));
      const pedirDiario = () => new Promise((ok) => { Promise.resolve(P.diarioGps({ desde })).then((v) => { if (v) ok(v); }, () => {}); });
      const pide = [pedirDiario()];
      let r = await Promise.race([...pide, espera(8000)]);
      for (let i = 0; !r && i < 4 && session === ses && tramo === tramoGps; i++) {
        if (i === 1 || i === 3) pide.push(pedirDiario());
        r = await Promise.race([...pide, espera(28000)]);
      }
      if (session !== ses || tramo !== tramoGps || !gpsWanted()) return 0;
      if (r) delete ses.recDesde; else { const g = gpsSt(); if (g) g.diarioTarde = (g.diarioTarde || 0) + 1; }
      const filas = PM.filasDiarioGps(r && r.datos, Math.max(desde, lastT || 0));
      // todo en orden de hora: las recuperadas, y la que estaba en espera en su sitio (si es la misma lectura, una vez)
      for (const f of filas) {
        if (!hPuesta && f.t >= h.t) { holdFix(h); hPuesta = true; if (f.t === h.t) continue; }   // (la misma lectura llega con la misma hora en directo y en el diario)
        recHasta = Math.max(recHasta, f.t);
        onFix({ latitude: f.la, longitude: f.lo, accuracy: f.a, speed: f.s, bearing: f.b }, f.t, true);
        n++;
      }
      if (n) { const g = gpsSt(); if (g) g.recuperadas = (g.recuperadas || 0) + n; avisoDiario('nativo:' + n); }
      // tras una vuelta larga ese rato no contaba como tiempo de paseo, pero sus metros sí: el ritmo salía de récord (3 km en
      // 0 min). Suma el tiempo que cubren las filas recuperadas, sin los parones de más de 5 min (auditoría v0.9.25, GPS-04)
      if (r && ses.recSumaTiempo) {
        delete ses.recSumaTiempo;
        // (solo lo anterior a reabrir la app: lo de después ya cuenta por resumedAt —auditoría v0.9.27, REV-04—)
        let cub = 0, prev = desde;
        for (const f of filas) { if (ses.resumedAt && f.t > ses.resumedAt) break; const dd = f.t - prev; if (dd > 0 && dd <= 5 * 60000) cub += dd; prev = f.t; }
        ses.elapsed = (ses.elapsed || 0) + cub;
      }
      return n;
    } catch (e) { return 0; } finally {
      if (!hPuesta && session === ses && tramo === tramoGps) holdFix(h);
      recuperando = false;
      soltarCola();
    }
  }
  // las lecturas en directo que esperaban, en su orden (las ya recuperadas del diario se saltan solas; las de otro tramo, fuera)
  function soltarCola() {
    const q = vivasEnCola; vivasEnCola = [];
    for (const [c, t, tr] of q) if (tr === tramoGps) onFix(c, t, false, true);
  }
  function hayDiarioGps() { const P = isNative && nativePlugin('PmSystem'); return !!(P && P.diarioGps); }
  function vaciarDiarioGps() { const P = isNative && nativePlugin('PmSystem'); if (P && P.vaciarDiarioGps) P.vaciarDiarioGps().catch(() => {}); recHasta = 0; }
  // vigilante: 2 min sin ninguna lectura con el paseo en marcha → se mira si el GPS sigue vivo (andando llega una cada pocos
  // segundos; en el emulador, tras 5 min sin GPS con la pantalla bloqueada, el GPS ya no volvió solo hasta reiniciarlo).
  // También si el GPS se pidió y aún no ha dado NINGUNA lectura (antes ese caso quedaba fuera)
  var gpsPedidoT = 0;   // (var: startGPS puede llamarse antes de llegar aquí al arrancar)
  setInterval(() => {
    if (!gpsWanted() || vigilando) return;
    const ultimo = Math.max(lastBuenaT || 0, gpsPedidoT || 0, session.resumedAt || session.start || 0);
    if (!ultimo || Date.now() - ultimo < 2 * 60000 || Date.now() - vigilaT < 2 * 60000) return;
    // (primero lo que el servicio apuntó mientras la app estaba congelada: si el GPS seguía vivo, no hay nada que despertar)
    if (!hayDiarioGps()) { gpsDespierto(); return; }
    recuperarDiarioGps().then(() => { if (gpsWanted() && !vigilando && Date.now() - Math.max(lastBuenaT || 0, gpsPedidoT || 0) >= 2 * 60000) gpsDespierto(); });
  }, 30000);
  setInterval(() => { if (!document.hidden) mirarMotorGps(false); }, 30000);
  // Motor de reconexión del GPS (APK con PmMotorGps, dentro del servicio de GPS: vigila aunque la app esté congelada en el
  // bolsillo; si el chip se atasca, lo reinicia —hasta apagar y encender la ubicación— o avisa con una notificación). Con la app
  // a la vista se mira cómo está: si la ubicación está apagada, o el GPS lleva atascado más de 75 s y la app no puede reiniciarlo
  // sola, se dice aquí también, con un botón a los ajustes de ubicación (como mucho cada 2 min, o al volver a la app)
  var motorAvisoT = 0;
  async function mirarMotorGps(alVolver) {
    const P = isNative && nativePlugin('PmSystem');
    if (!P || !P.estadoGps || !gpsWanted()) return;
    if (!alVolver && Date.now() - motorAvisoT < 2 * 60000) return;
    let e = null;
    try { e = await P.estadoGps(); } catch (er) { return; }
    if (!e || !gpsWanted() || document.hidden) return;
    let msg = null, app = false;
    // (ubicación «aproximada» —Android 12+—: el GPS da 1-3 km y no se pinta nada; antes pasaba en silencio —auditoría v0.9.29,
    // MOT-02—. Se avisa al empezar el paseo y al volver a la app, con un botón a los ajustes de PintaMapa)
    if (e.preciso === false) { msg = PM.t('PintaMapa tiene la ubicación aproximada: así no puede pintar calles. Activa «Usar ubicación precisa».'); app = true; }
    else if (e.ubicacion === false) msg = PM.t('La ubicación del móvil está apagada: enciéndela para seguir pintando.');
    // (sin afirmar que el chip esté roto: puede que estés bajo techo. Y si ya lo reinició sin éxito, se dice —UX-02—)
    else if (e.paso >= 4 && e.sinGps >= 90) { const nr = e.epReinicios != null ? e.epReinicios : e.reinicios; msg = nr > 0 && e.puedeReiniciar
      ? PM.t('Sin GPS: ya he reiniciado la ubicación {n} veces. Si estás al aire libre y sigue igual, apágala y enciéndela tú.', { n: nr })
      : PM.t('Sin GPS desde hace un rato: si estás al aire libre, apaga y enciende la ubicación.'); }
    if (!msg) return;
    motorAvisoT = Date.now();
    avisoDiario(e.preciso === false ? 'motor:aproximada' : e.ubicacion === false ? 'motor:apagada' : 'motor:atascado ' + e.sinGps + 's');
    const el = toast(`📡 ${PM.esc(msg)} <button class="btn">${PM.esc(PM.t(app ? 'Abrir ajustes de PintaMapa' : 'Abrir ajustes de ubicación'))}</button>`, 'warn', 9000);
    el.style.pointerEvents = 'auto';   // (los avisos no se tocan; este sí: lleva botón)
    const b = el.querySelector('button');
    if (b) b.addEventListener('click', () => { Promise.resolve(app ? P.abrirAjustesApp && P.abrirAjustesApp() : P.abrirUbicacion && P.abrirUbicacion()).catch(() => {}); });
  }
  // los textos de la notificación del motor, en el idioma de la app (una vez por arranque, al pedir el GPS)
  var textosGpsOk = false;   // (var: startGPS puede llamarse antes de llegar aquí al arrancar)
  function textosMotorGps() {
    const P = isNative && nativePlugin('PmSystem');
    if (textosGpsOk || !P || !P.textosGps) return;
    textosGpsOk = true;
    P.textosGps({ titulo: PM.t('Sin GPS desde hace un rato'), texto: PM.t('Si estás al aire libre, apaga y enciende la ubicación del móvil (desliza desde arriba de la pantalla). El paseo sigue.'),
      tituloApagada: PM.t('La ubicación está apagada'), textoApagada: PM.t('Enciéndela para seguir pintando tus calles.') }).catch(() => { textosGpsOk = false; });
  }
  // Al sacar el móvil del bolsillo (la app vuelve a verse) se mira en el acto: si hace más de 20 s que no llega ninguna
  // lectura, se pregunta ya la posición en vez de esperar a los 2 min del vigilante. Con la pantalla apagada Android puede
  // frenar los temporizadores de la app (el vigilante de arriba tarda más en saltar), pero este momento siempre llega.
  // Si te habías movido, el tramo se rellena por las calles; si no, no pasa nada.
  document.addEventListener('visibilitychange', async () => {
    if (session && !session.paused) avisoDiario(document.hidden ? 'oculta' : 'visible');
    if (document.hidden || !gpsWanted() || vigilando) return;
    await recuperarDiarioGps();   // (lo que el GPS apuntó mientras la app estaba congelada en el bolsillo)
    mirarMotorGps(true);
    if (document.hidden || !gpsWanted() || vigilando) return;
    const ultimo = Math.max(lastBuenaT || 0, gpsPedidoT || 0, session.resumedAt || session.start || 0);
    if (Date.now() - ultimo < 20000 || Date.now() - vigilaT < 20000) return;
    gpsDespierto();
  });
  // Cada alta del GPS lleva un número: si mientras Android la prepara se finaliza o pausa el paseo (o se pide otra),
  // al llegar ya no vale y su vigilante se quita en el acto (antes quedaba un GPS encendido sin paseo).
  let gpsGen = 0, gpsPending = false;
  async function startGPS() {
    gpsPedidoT = Date.now();   // (el vigilante cuenta desde aquí si aún no llega ninguna lectura)
    // con el GPS nativo, el vigilante nuevo se crea ANTES de quitar el viejo: si el servicio se quedara un instante
    // sin vigilantes, Android le quita el «primer plano» y con la pantalla apagada ya no recibiría posiciones
    const old = gpsWatch && gpsWatch.bg ? gpsWatch : null;
    if (!old) stopGPS();
    const gen = ++gpsGen;
    gpsPending = true;
    try {
      if (BG) {
        // (una lectura solo vale de un vigilante en uso: el actual, o el que se está dando de alta y aún se quiere. Las que
        // llegan tarde de uno ya quitado o sustituido no mueven nada; el viejo sigue valiendo hasta que el nuevo esté listo)
        let mio = null;
        const vale = () => (mio != null && gpsWatch && gpsWatch.bg === mio) || (gen === gpsGen && gpsWanted());
        const id = await BG.addWatcher({
          backgroundTitle: PM.t('PintaMapa está pintando tus calles'),
          backgroundMessage: PM.t('Toca para volver al juego. Finaliza el paseo para apagar el GPS.'),
          requestPermissions: true, stale: false, distanceFilter: gpsSaver ? 25 : DISTANCE_FILTER,
        }, (loc, err) => {
          if (!vale()) return;
          if (err) {
            if (err.code === 'NOT_AUTHORIZED') toast('Necesito permiso de ubicación para pintar 📍', 'warn', 5000);
            return;
          }
          onFix(loc, loc.time);
        });
        if (gen !== gpsGen || !gpsWanted()) {   // ya no se quiere (o hay otra alta más nueva)
          Promise.resolve(BG.removeWatcher({ id })).catch(() => {});
          if (gen === gpsGen) gpsPending = false;
          if (gen === gpsGen && old) stopGPS();
          if (gpsWanted() && !gpsWatch && !gpsPending) startGPS();
          return;
        }
        mio = id;
        gpsWatch = { bg: id };
        if (old) Promise.resolve(BG.removeWatcher({ id: old.bg })).catch(() => {});
        quitarHuerfanos(id);
        textosMotorGps();
        setTimeout(() => mirarMotorGps(true), 3000);   // (al empezar: ubicación aproximada o apagada, se dice ya —MOT-02—)
      } else if (navigator.geolocation) {
        const w = { web: null }, vale = () => gpsWatch === w;
        w.web = navigator.geolocation.watchPosition((p) => { if (vale()) onFix(p.coords, p.timestamp); },
          (e) => { if (vale()) toast('No se pudo obtener el GPS: ' + e.message, 'warn'); },
          { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 });
        gpsWatch = w;
      } else throw new Error('Este dispositivo no tiene GPS');
      gpsIcon('search');
    } catch (e) {
      // (en el móvil no hay simulación: el paseo sigue y el GPS se vuelve a pedir al volver a la app)
      if (PM.isNative) toast('GPS: ' + PM.esc(e.message || String(e)), 'warn', 5000);
      else { toast('GPS: ' + PM.esc(e.message || String(e)) + ' — paso a modo simulación', 'warn'); setMode('sim'); }
    } finally { if (gen === gpsGen) gpsPending = false; }
  }
  function stopGPS() {
    gpsGen++;   // (un alta a medio hacer ya no vale)
    gpsPending = false;
    gpsIcon('off');   // (también si no estaba en marcha: sin paseo el botón decía «Buscando GPS…»)
    // (sin paseo, tampoco puede quedar ninguno de antes de una recarga gastando GPS; con paseo se quitan DESPUÉS de dar de
    // alta el nuevo, en startGPS: el servicio sin vigilantes pierde el primer plano y en el bolsillo ya no volvería)
    try { if (BG && !gpsWanted()) quitarHuerfanos(null); } catch (e) { /* (al arrancar, antes de existir el paseo) */ }
    if (!gpsWatch) return;
    if (gpsWatch.bg) { Promise.resolve(BG.removeWatcher({ id: gpsWatch.bg })).catch(() => {}); quitarHuerfanos(null); }
    if (gpsWatch.web != null) navigator.geolocation.clearWatch(gpsWatch.web);
    gpsWatch = null;
  }
  // Vigilantes huérfanos: si la parte web se recarga (Android la cierra o la renueva) el servicio de GPS sigue vivo con el
  // vigilante de antes, que ya no avisa a nadie, y al volver se da de alta otro: dos GPS a la vez, doble batería y cada
  // posición apuntada dos veces en el diario (paseo del 14-nov-2026). Se apunta cuál está en uso y los demás se quitan
  function quitarHuerfanos(actual) {
    const VIG_KEY = 'pintamapa_vigilantes';   // (aquí dentro: stopGPS puede llamarse al arrancar, antes de llegar a esta línea)
    try {
      for (const v of JSON.parse(localStorage.getItem(VIG_KEY) || '[]')) if (v && v !== actual) Promise.resolve(BG.removeWatcher({ id: v })).catch(() => {});
      localStorage.setItem(VIG_KEY, JSON.stringify(actual ? [actual] : []));
    } catch (e) { /* sin almacenamiento: como antes */ }
  }
  // Una sola lectura para situarte en el mapa sin dejar el GPS encendido
  // (la lectura tarda: si mientras tanto empieza un paseo, o se pide otra, o se cambia de modo, ya no vale: no se salta a ella)
  let locateN = 0;
  function locateOnce() {
    const n = ++locateN;
    const ok = (c) => { if (n !== locateN || session || mode !== 'gps') return; pos = [c.latitude, c.longitude]; teleport(pos); };
    if (isNative && window.Capacitor.Plugins.Geolocation) {
      const Geo = window.Capacitor.Plugins.Geolocation;
      Geo.requestPermissions().then(() => Geo.getCurrentPosition({ enableHighAccuracy: true, timeout: 20000 }))
        .then((p) => ok(p.coords)).catch(() => toast('No pude localizarte. ¿Tienes el GPS activado?', 'warn'));
    } else if (navigator.geolocation) {
      navigator.geolocation.getCurrentPosition((p) => ok(p.coords), () => {}, { enableHighAccuracy: true, timeout: 20000 });
    }
  }
  const gpsWanted = () => mode === 'gps' && session && !session.paused;
  PM.walking = () => !!session && !session.paused;
  // con un paseo en marcha, el procesador del móvil no se suspende (la pantalla sí se apaga): si se suspendía, en el
  // bolsillo la app dejaba de recibir el GPS y de vigilarlo hasta que algo la despertaba (PmSystemPlugin.despierto)
  let despiertoOn = null;
  function despierto(on) {
    if (!isNative || despiertoOn === on) return;
    const P = nativePlugin('PmSystem');
    if (!P || !P.despierto) return;   // (APK anterior sin esta función: como antes)
    despiertoOn = on;
    P.despierto({ on }).catch(() => { despiertoOn = null; });
  }
  // (el bloqueo caduca solo a las 6 h, por seguridad: en un paseo más largo se renueva cada media hora; antes, pasadas 6 h, el
  // móvil volvía a poder dormirse en el bolsillo)
  setInterval(() => { if (gpsWanted() && despiertoOn === true) { despiertoOn = null; despierto(true); } }, 30 * 60000);
  function syncGPS() { despierto(!!gpsWanted()); if (gpsWanted()) { if (!gpsWatch && !gpsPending) startGPS(); } else stopGPS(); }

  function setMode(m) {
    const changed = m !== mode;
    mode = m;
    document.body.classList.toggle('sim', m === 'sim');
    $('#gps').classList.toggle('show', m === 'gps');
    // solo al cambiar de modo se olvida la última posición (al abrir la app con un paseo en marcha se conserva:
    // es el punto de partida para rellenar el tramo hecho mientras Android la tuvo cerrada)
    if (changed) { lastP = null; speed = 0; }
    if (m === 'gps') { if (!gpsWanted()) locateOnce(); syncGPS(); } else stopGPS();
    renderSimPanel();
  }

  // ---------------- Sesiones de paseo: empezar / pausar / reanudar / finalizar ----------------
  let session = S().session || null;   // sobrevive a cerrar la app
  // Android cerró la app con el paseo en marcha (en el bolsillo, o sin batería): el paseo SIGUE al volver, nunca queda en
  // pausa (antes, si habían pasado más de 20 min, se pausaba y lo que anduvieras después no se pintaba hasta pulsar ▶).
  // Si fue hace poco, el hueco desde tu última posición se rellena por las calles; si fue hace más de 20 min no se adivina
  // por dónde fuiste: empieza un tramo nuevo y ese rato sin la app no cuenta como tiempo de paseo
  // vistaAntes: la hora en que la app dejó de ver el paseo, guardada YA. Durante el arranque se puede pintar (teleport) y el
  // aviso de puntos renueva session.lastSeen; antes se usaba esa hora renovada como «última lectura», y la recuperación del
  // diario GPS pedía desde AHORA: se perdía todo lo apuntado con la app cerrada (informe de Gemini, 20-nov-2026)
  let autoResumed = false, vueltaLarga = false, cerradaMin = 0, vistaAntes = 0;
  if (session && !session.paused) {
    autoResumed = true; vistaAntes = session.lastSeen || 0;
    cerradaMin = Math.round((Date.now() - (session.lastSeen || Date.now())) / 60000);   // (se mide ya: luego lastSeen se renueva)
    if (Date.now() - (session.lastSeen || 0) >= 20 * 60000) {
      vueltaLarga = true;
      // (si el servicio de GPS siguió vivo y apuntando mientras tanto, eso sí se recupera: son posiciones de verdad)
      session.recDesde = session.lastSeen || 0;
      session.recSumaTiempo = true;   // (lo que se recupere de ese rato suma su tiempo: recuperarYa)
      session.elapsed += Math.max(0, (session.lastSeen || session.resumedAt) - session.resumedAt);
      session.resumedAt = Date.now();
      if (session.track && session.track.length) session.track.push(null);   // corte del recorrido
    }
  }
  const newSessionStats = () => ({ walked: 0, painted: 0, pts: 0, pieces: 0, captures: 0, bestCombo: 0, conquests: 0 });
  // calidad del GPS del paseo (informe del resumen): t = segundos entre lecturas; corte = segundos de los cortes (más de 60 s sin
  // lecturas habiendo avanzado más de 40 m: parado no llegan lecturas y eso no es un corte); flojas, saltos y rebotes descartados
  function gpsSt() { return session && (session.st.gps || (session.st.gps = { t: 0, corte: 0, cortes: 0, flojas: 0, saltos: 0, rebotes: 0 })); }

  function sessionElapsed() {
    if (!session) return 0;
    return session.elapsed + (session.paused ? 0 : Date.now() - session.resumedAt);
  }
  function persistSession() { if (session) { session.lastSeen = Date.now(); session.gaps = pendingGaps; } S().session = session; PM.state.save(); }

  // empezar, pausar, reanudar y terminar cortan el tramo: nada a medias del tramo anterior pasa al siguiente
  function nuevoTramo() { cortarTramoGps(); cortarCapturas(); }
  function startSession() {
    if (placesOff) setPlaces(false, true);   // pintando, los lugares se ven siempre (si no, pasarías de largo)
    nuevoTramo();
    // (xp0 y bPint: el «antes» del resumen —nivel al empezar y metros pintados en cada barrio—, revisión de interfaz, mejora 10)
    session = { start: Date.now(), resumedAt: Date.now(), elapsed: 0, paused: false, st: newSessionStats(), track: [], xp0: S().xp || 0, bPint: {} };
    avisosPaseo = [];   // (lo menor que llegue andando, para el resumen)
    lastP = null; walkAnchor = null; cortarUnion();
    // (el diario GPS se vacía solo si el paseo anterior ya está revisado: si empiezas otro justo al terminar, antes se borraba lo
    // que la revisión aún no había leído y el paseo quedaba «revisado» sin datos —auditoría v0.9.29, FOR-03—. Sin vaciar no se
    // mezcla nada: cada lectura del diario va por horas, y lleno pasa a pm_gps.old.csv)
    { const ws = S().walks || [], ult = ws[ws.length - 1]; if (!ult || ult.forense || ult.imported) vaciarDiarioGps(); }
    persistSession(); syncGPS(); renderSession();
    PM.update.hold();
    PM.sound.pickup(); PM.vibrate(60);
    askNotifyPermission();
    // ¿Android puede frenar el GPS con la pantalla apagada? Se mira de verdad (ahorro de batería del sistema) y, si
    // la app sigue «optimizada», se ofrece el diálogo del propio Android para permitirlo (como mucho cada 3 días)
    if (isNative && mode === 'gps') checkBattery();
    toast(mode === 'gps' ? '🖌️ ¡A pintar! Puedes bloquear el móvil: sigo pintando en segundo plano' : '🖌️ ¡A pintar! Muévete con WASD o haz clic en el mapa', 'info', 4500);
  }
  const PmSys = nativePlugin('PmSystem');
  async function checkBattery() {
    let st = null;
    try { st = PmSys && await PmSys.batteryStatus(); } catch (e) { st = null; }   // APK antiguo sin el ajuste: nada
    if (!st || st.ignoring) return;
    // En la app de Google Play no existe el «Permitir» de un toque (la tienda no lo deja a juegos): hay que entrar en los ajustes.
    // Con el aviso fijo del paseo, Android normal no frena el GPS, así que ahí no se molesta: solo en las marcas que cierran apps
    // por su cuenta. En las demás, si un paseo sale con cortes, lo ofrece el resumen (2-ene-2027)
    if (PM.esPlay && !MARCAS_DURAS.test(st.maker || '')) return;
    let last = 0; try { last = +localStorage.getItem('pintamapa_bathint2') || 0; } catch (e) {}
    if (Date.now() - last < (PM.esPlay ? 30 : 3) * 86400000) return;
    try { localStorage.setItem('pintamapa_bathint2', String(Date.now())); } catch (e) {}
    avisoBateria();
  }
  const MARCAS_DURAS = /xiaomi|redmi|poco|huawei|honor|oppo|realme|vivo|oneplus|samsung|meizu|tecno|infinix|itel/i;
  const pasoLista = (n, t, d) => `<li><span>${n}</span><div><b>${t}</b>${d ? `<small>${d}</small>` : ''}</div></li>`;
  function avisoBateria() {
    openSheet(PM.t('Para pintar con el móvil en el bolsillo'), PM.esPlay ? `<div class="pc">
      <p>${PM.t('Tu móvil puede parar PintaMapa para ahorrar batería y dejar calles sin pintar. Se arregla una vez y ya está:')}</p>
      <ol class="pc-pasos">${pasoLista(1, PM.t('Toca el botón de abajo'), PM.t('Se abre la ficha de PintaMapa en los ajustes del móvil.'))}${pasoLista(2, PM.t('Entra en «Batería»'), PM.t('En algunos móviles se llama «Uso de batería».'))}${pasoLista(3, PM.t('Elige «Sin restricciones» y vuelve'))}</ol>
      <button class="btn on pc-ir" id="bat-ok">${PM.t('Abrir los ajustes')}</button>
      <p class="muted">${PM.t('PintaMapa solo usa el GPS mientras hay un paseo en marcha.')}</p></div>` : `
      <p>Tu móvil tiene PintaMapa en <b>ahorro de batería</b>: con la pantalla apagada puede frenar el GPS o cerrar la app, y quedarían tramos sin pintar.</p>
      <button class="btn on" id="bat-ok" style="width:100%;margin:6px 0 10px">🔋 Permitir que pinte en segundo plano</button>
      <p class="muted">Se abre el aviso de Android: elige <b>Permitir</b>. Si no sale, en <b>Ajustes → Aplicaciones → PintaMapa → Batería</b> pon <b>Sin restricciones</b>.
      PintaMapa solo usa el GPS mientras hay un paseo activo: en pausa o al finalizar se apaga del todo.</p>`);
    const btn = $('#bat-ok');
    if (btn) btn.addEventListener('click', () => { closeSheet(); abrirBateria(); });
  }
  // abre el ajuste y, al volver, dice si ha quedado bien (sin esto no se sabía si se había tocado lo que era)
  async function abrirBateria() {
    try { await PmSys.requestBattery(); } catch (e) { toast('Ábrelo en Ajustes → Aplicaciones → PintaMapa → Batería', 'warn', 5000); return; }
    const t0 = Date.now(), vuelve = async () => {
      if (document.hidden) return;
      document.removeEventListener('visibilitychange', vuelve);
      if (Date.now() - t0 > 10 * 60000) return;
      let st = null; try { st = await PmSys.batteryStatus(); } catch (e) {}
      if (st && st.ignoring) toast('✅ ' + PM.t('Perfecto: ya puedes guardar el móvil en el bolsillo.'), 'ok', 4500);
    };
    document.addEventListener('visibilitychange', vuelve);
  }
  function pauseSession() {
    if (!session || session.paused) return;
    flushHeldFix();
    nuevoTramo();
    session.elapsed += Date.now() - session.resumedAt;
    session.paused = true;
    // (cuándo: la revisión del final no pinta lo que anduvieras en pausa —forense.js—)
    (session.pausas || (session.pausas = [])).push([Date.now(), 0]);
    persistSession(); syncGPS(); renderSession();
    toast('⏸ En pausa: GPS apagado, no gasta batería', 'info');
  }
  // ⏸ como ⏹: antes de cortar, lo que el GPS apuntó con la app congelada. Antes, si sacabas el móvil del bolsillo y pausabas
  // enseguida, la pausa cortaba el tramo y la recuperación en marcha se tiraba: se perdía todo lo andado en el bolsillo, y al
  // reanudar ya no se pedía (auditoría v0.9.25, GPS-01). Mientras espera, el botón queda en «⏳» (dos toques, una pausa)
  let pausando = false, terminando = false;
  function pausarConDiario() {
    if (pausando || terminando || !session || session.paused) return;
    pausando = true;
    const b = $('#s-pause'); if (b) { b.disabled = true; b.textContent = '⏳'; }
    avisoEsperaDiario();
    recuperarDiarioGps().catch(() => 0).then(() => { pausando = false; if (!terminando && session && !session.paused) pauseSession(); });
  }
  // (si ⏸ o ⏹ tienen que esperar al diario —hasta 2 min con el móvil ocupado—, se dice; antes ⏹ no hacía nada visible y se volvía
  // a tocar —auditoría v0.9.29, UX-01—)
  function avisoEsperaDiario() { if (recuperando || recPromesa) toast('⏳ ' + PM.t('Recuperando las posiciones del bolsillo…'), 'info', 4000); }
  // ⏹ pregunta antes de terminar (petición del usuario, 1-ene-2027: antes se terminaba manteniéndolo pulsado 0,8 s, y el paseo de
  // Vallvidrera acabó a mitad sin que se diera cuenta). El mensaje va en el centro: un segundo toque en ⏹ no cae en «Terminar». Mientras
  // está a la vista el paseo sigue; tocar fuera, Atrás o Escape es «Seguir paseando»
  function quitarPreguntaFin() { const d = $('#fin-paseo'); if (d) d.remove(); }
  function preguntarFin() {
    if (terminando || !session || $('#fin-paseo')) return;
    const d = document.createElement('div'); d.id = 'fin-paseo';
    d.innerHTML = `<div class="fp-caja" role="alertdialog" aria-modal="true" aria-labelledby="fp-t" aria-describedby="fp-d">
        <h3 id="fp-t">${PM.t('¿Terminar el paseo?')}</h3>
        <p class="fp-cifras"><b>${PM.fmtDist(session.st.walked)}</b> ${PM.t('andados')} · <b>${PM.fmtDist(session.st.painted || 0)}</b> ${PM.t('pintados')} · <b>${fmtTime(sessionElapsed())}</b></p>
        <p id="fp-d">${PM.t('Se guarda el recorrido y se apaga el GPS.')}</p>
        <div class="fp-acts"><button class="btn" id="fp-no">${PM.t('Seguir paseando')}</button><button class="btn fp-si" id="fp-si">${PM.t('Terminar')}</button></div>
      </div>`;
    d.addEventListener('click', (e) => { if (e.target === d) quitarPreguntaFin(); });
    d.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); quitarPreguntaFin(); const b = $('#s-end'); if (b) b.focus(); }
      else if (e.key === 'Tab') { e.preventDefault(); (document.activeElement === $('#fp-no') ? $('#fp-si') : $('#fp-no')).focus(); }
    });
    document.body.appendChild(d);
    $('#fp-no').addEventListener('click', quitarPreguntaFin);
    $('#fp-si').addEventListener('click', () => { quitarPreguntaFin(); PM.tacto.media(); terminarConDiario(); });
    $('#fp-no').focus({ preventScroll: true });
    PM.vibrate(15);
  }
  function terminarConDiario() {
    if (terminando || !session) return;
    terminando = true;
    const b = $('#s-end'); if (b) b.disabled = true;
    avisoEsperaDiario();
    recuperarDiarioGps().catch(() => 0).then(() => { terminando = false; if (b) b.disabled = false; if (session) endSession(); });   // (antes, lo que el GPS apuntó con la app congelada)
  }
  function resumeSession() {
    if (!session || !session.paused) return;
    nuevoTramo();
    session.paused = false; session.resumedAt = Date.now();
    { const ps = session.pausas || []; if (ps.length && !ps[ps.length - 1][1]) ps[ps.length - 1][1] = Date.now(); }
    if (session.track && session.track.length && session.track[session.track.length - 1] !== null) session.track.push(null);   // corte del recorrido (pausa)
    lastP = null; walkAnchor = null; paintPrev = null; recentP = []; cortarUnion();   // no se pinta el "salto" desde donde pausaste
    persistSession(); syncGPS(); renderSession();
    PM.update.hold();
    toast('▶ ¡Seguimos pintando!', 'info');
  }
  // «Seguir con este paseo» (1-ene-2027): terminaste sin querer y te das cuenta dentro del cuarto de hora. El paseo se saca de la lista
  // y vuelve a estar en marcha; el rato entre terminar y seguir cuenta como una pausa (el GPS estaba apagado: no se sabe por dónde
  // fuiste y no se inventa). Se parte siempre del paseo GUARDADO, no de la memoria: así vale también si Android cerró la app entre medias
  const SEGUIR_MS = 15 * 60000;
  let seguirTimer = null, siguiendo = false;
  function paseoSeguible() {
    if (session) return null;
    const w = (S().walks || []).slice(-1)[0], hace = w && w.end ? Date.now() - w.end : -1;
    return w && !w.imported && !w.slim && w.st && Array.isArray(w.track) && hace >= 0 && hace < SEGUIR_MS && !sinMoverse(w.st) ? w : null;
  }
  async function seguirPaseo() {
    if (siguiendo || session) return;
    siguiendo = true;
    try {
      const w0 = paseoSeguible();
      if (!w0) { toast(PM.t('Ya ha pasado más de un cuarto de hora: empieza un paseo nuevo'), 'info', 4000); renderSession(); return; }
      const k = await leerCrudo(w0.start);   // (las lecturas en bruto del informe: se sigue apuntando en las mismas)
      const w = paseoSeguible();
      if (!w || w.id !== w0.id) { renderSession(); return; }   // (mientras se leían, la nube cambió la partida o empezó otro paseo)
      if (placesOff) setPlaces(false, true);
      S().walks.splice(S().walks.indexOf(w), 1);
      crudo = k; avisosPaseo = [];
      session = { start: w.start, resumedAt: Date.now(), elapsed: w.elapsed || 0, paused: true, st: w.st, track: w.track, diario: w.diario || [], avisos: w.avisos || [], pausas: (w.pausas || []).concat([[w.end, 0]]) };
      if (w.xp0 != null) session.xp0 = w.xp0;
      session.bPint = w.bPint || {};
      avisoDiario('seguido');
      closeSheet();
      resumeSession();   // (cierra esa pausa, corta el recorrido y enciende el GPS)
    } finally { siguiendo = false; }
  }
  // Repaso del recorrido al terminar el paseo (petición del usuario, 11-nov-2026): se vuelven a recorrer las posiciones GPS
  // guardadas y se pinta lo que se quedó sin pintar «por lo que sea»: calles que aún no habían llegado al móvil, un salto del
  // GPS en el bolsillo, un hueco que no se pudo rellenar a tiempo… Con las MISMAS reglas que al andar (tramosEn: la calle por
  // la que vas, en tu dirección; los huecos, por el camino más corto por las calles y solo si se pudo hacer a pie), así que no
  // pinta nada que no se hubiera pintado en marcha con todo a favor. Solo pinta lo nuevo: no cuenta pasadas otra vez.
  // Nunca cruza un corte del recorrido (una pausa, un trayecto en vehículo, la app cerrada mucho rato): ahí no se sabe por
  // dónde fuiste. Devuelve { n: tramos, m: metros pintados, falta: trozos cuyas calles no están cargadas (se repasan luego) }.
  let enRepaso = false;
  function repintarRecorrido(track, i0 = 1, i1 = track.length) {
    const painted = S().painted, res = { n: 0, m: 0, falta: 0 };
    const pinta = (pc) => { if (pc && !painted[pc.id]) { G.paintPiece(pc, false); res.n++; res.m += pc.len; } if (pc && painted[pc.id]) res.m += pintarGemelas(pc); };
    // (paso a paso, un tramo solo se da por pisado si le toca en 2 pasos o más —van cada 4 m y un tramo mide unos 11—: una
    // lectura suelta desviada no pinta la calle de al lado. PM.debug.repasoMin lo cambia en las pruebas)
    const toques = new Map(), toca = (pc) => { if (!painted[pc.id]) toques.set(pc, (toques.get(pc) || 0) + 1); }, MIN = PM.debug.repasoMin || 2;
    const gR = recentP, gP = paintPrev, era = enRepaso;
    // (con el emparejador: el mismo que en directo; cada trozo seguido del recorrido es una cadena)
    const ep = PM.pintado && PM.pintado.emparejador && !PM.debug.sinEmparejar ? PM.pintado.emparejador({ piecesNear: W.piecesNear, route: W.route, tramo: (id) => W.pieces[id] }) : null;
    const epPinta = (L) => { for (const pc of L) if (W.pieces[pc.id]) pinta(pc); };
    const epSeguro = (f2) => { try { return f2(); } catch (e) { fallaEmparejador(e); return []; } };
    let prev = null; recentP = []; enRepaso = true;
    try {
      for (let i = Math.max(1, i0); i < i1; i++) {
        const a = track[i - 1], b = track[i];
        if (!a || !b) { prev = null; recentP = []; if (ep) epPinta(epSeguro(() => ep.vaciar())); continue; }
        const d = PM.geo.dist(a, b);
        if (d < 0.5) continue;
        // (sin sus calles, este trozo queda para luego; y la cadena del emparejador se cierra: si no, unía lo de antes con lo de después)
        if (!streetsReady(a) || !streetsReady(b) || (d > 300 && d < 3000 && !callesEntre([a, b]))) { res.falta++; prev = null; recentP = []; if (ep) epPinta(epSeguro(() => ep.vaciar())); continue; }
        const rumbo = [b[0] - a[0], (b[1] - a[1]) * Math.cos(b[0] * Math.PI / 180)];
        const dt = (b[2] || 0) - (a[2] || 0);
        if (d <= 20 && ep && !emparejadorRoto) {
          if (!prev) epSeguro(() => ep.leer(a, null));
          epPinta(epSeguro(() => ep.leer(b, rumbo)));
          prev = b;
          continue;
        }
        if (d <= 20) {
          // lecturas seguidas: como en marcha, con la posición suavizada de lado (media de las 3 últimas)
          if (!prev) for (const pc of tramosEn(a, null).lista) toca(pc);
          const bs = lateralSmooth(b), de = prev || a, st = Math.ceil(d / 4);
          for (let k = 1; k <= st; k++) for (const pc of tramosEn(PM.geo.lerp(de, bs, k / st), rumbo).lista) toca(pc);
          prev = bs;
          continue;
        }
        // hueco entre dos puntos del recorrido: el camino más corto por las calles, si se pudo hacer a pie. Con la MISMA regla que en
        // directo (PM.pintado.decidirHueco): antes el repaso no miraba si el camino era un rodeo y, al terminar el paseo, volvía a pintar
        // la vuelta por Benviure y la Ronda de Sant Ramon que en directo ya no se pintaba (v0.9.71; forense 13-dic-2026)
        if (d >= 3000 || (dt > 0 && d / dt > MAX_SPEED)) { prev = null; recentP = []; if (ep) epPinta(epSeguro(() => ep.vaciar())); continue; }
        const maxLen = PM.pintado.maxRuta(d), r = W.route(a, b, maxLen);
        const corto = !!(PM.pintado.rodeoCorto && PM.pintado.rodeoCorto(r, a, b));
        const que = dt > 0 && PM.pintado.decidirHueco ? PM.pintado.decidirHueco(r, d, dt, a, b, !!ep && !emparejadorRoto) : r && r.len <= maxLen && !corto ? 'ruta' : corto ? 'emparejar' : 'pendiente';
        // (cruzado recto, o corto sin camino que valga: como en directo, un paso más del emparejador)
        if (que === 'emparejar' && ep && !emparejadorRoto) {
          if (!prev) epSeguro(() => ep.leer(a, null));
          epPinta(epSeguro(() => ep.leer(b, rumbo)));
          prev = b;
          continue;
        }
        prev = null; recentP = [];
        if (ep) epPinta(epSeguro(() => ep.vaciar()));
        if (que === 'ruta') { for (const id of r.pieces) pinta(W.pieces[id]); }
        // (sin camino, o con uno imposible a pie —el mapa no tiene el sendero junto al río por el que fuiste y el único camino da un
        // rodeo de 1 km—: lo que haya justo en línea recta, como en marcha. Antes, con un camino imposible, no se pintaba nada)
        else if (d < 400) { const st = Math.ceil(d / 4); for (let k = 0; k <= st; k++) for (const pc of tramosEn(PM.geo.lerp(a, b, k / st), rumbo).lista) toca(pc); }
      }
      if (ep) epPinta(epSeguro(() => ep.vaciar()));
      for (const [pc, n] of toques) if (n >= MIN || pc.len < 8) pinta(pc);
    } finally { recentP = gR; paintPrev = gP; enRepaso = era; }
    return res;
  }
  // las zonas de calles que hacen falta para repasar un trozo del recorrido (con las vecinas si pasa junto al borde, y las
  // de en medio en los huecos largos)
  function zonasDe(pts) {
    const ks = new Set(), pon = (q, m) => { for (const dy of [-m, m]) for (const dx of [-m, m]) ks.add(W.tileKeyOf(q[0] + dy, q[1] + dx)); };
    for (let i = 0; i < pts.length; i++) {
      const q = pts[i]; if (!q) continue;
      pon(q, 0.0007);
      const a = pts[i - 1], d = a ? PM.geo.dist(a, q) : 0;
      if (a && d > 300 && d < 3000) { const n = Math.ceil(d / 300); for (let k = 1; k < n; k++) pon(PM.geo.lerp(a, q, k / n), 0.004); }
    }
    return ks;
  }
  // Repaso pendiente: al terminar solo se puede repasar lo que sigue cargado (unos 2 km alrededor; en un paseo largo las
  // calles del principio ya salieron de la memoria) y, sin cobertura, puede que ni eso. Lo que falta se repasa después, en
  // segundo plano: sin paseo en marcha, con la app a la vista y a trozos (las calles de cada trozo se cargan, se repasa y
  // se sigue). Si no hay red, se vuelve a intentar cada media hora.
  let repBusy = false;
  const repTry = {};
  async function repasoPendiente() {
    if (!begun || repBusy || !mapReady || document.hidden || session || !geoReady || PM.debug.sinRepaso) return;
    const w = (S().walks || []).slice().reverse().find((x) => x && x.rev === 0 && Array.isArray(x.track) && Date.now() - (repTry[x.id] || 0) > 30 * 60000);
    if (!w) return;
    repBusy = true; repTry[w.id] = Date.now();
    try {
      const tr = w.track;
      let m = 0, unidos = 0, falta = 0, i = 1;
      while (i < tr.length) {
        // un trozo del recorrido cuyas zonas quepan de sobra en memoria (unas 12)
        const ks = new Set();
        let j = i;
        for (; j < tr.length; j++) {
          const mas = [...zonasDe(tr.slice(j - 1, j + 1))].filter((k) => !ks.has(k));
          if (ks.size + mas.length > 12 && j > i) break;
          mas.forEach((k) => ks.add(k));
        }
        repZonas.clear(); ks.forEach((k) => repZonas.add(k));
        const miss = [...ks].filter((k) => !(W.tiles[k] && W.tiles[k].loaded));
        if (miss.length) { try { await W.ensureKeys(miss); } catch (e) { /* sin red: lo que haya */ } }
        if (session || document.hidden || !(S().walks || []).includes(w)) { delete repTry[w.id]; return; }   // (empezó un paseo, se guardó el móvil o cambió la partida: en otro momento)
        const otroDia = new Date(w.start).toDateString() !== new Date().toDateString();
        const correrRep = () => {
          const r = repintarRecorrido(tr, i, j);
          let u = [0, 0]; try { enRepaso = true; u = repasarPaseo({ track: tr.slice(i - 1, j) }); } finally { enRepaso = false; }
          return [r, u];
        };
        const [r, u] = otroDia && G.enCalma ? G.enCalma(correrRep) : correrRep();
        m += r.m + u[1]; falta += r.falta; unidos += u[0];
        i = j;
      }
      if (!falta) w.rev = 1;
      if (m > 0 || unidos) {
        const st = w.st || (w.st = {});
        st.repaso = (st.repaso || 0) + Math.round(m); if (unidos) st.unidos = (st.unidos || 0) + unidos;
        flushPaint();
        toast(`🧩 ${PM.t('Repaso de tu paseo')}: ${PM.fmtDist(m)} ${PM.t('más pintados')}`, 'ok', 6000);
        PM.sync.auto();
      }
      PM.state.save();
    } catch (e) { console.warn('Repaso pendiente', e); } finally { repBusy = false; enRepaso = false; repZonas.clear(); }
  }
  setInterval(repasoPendiente, 20000);
  // Revisión forense del paseo (forense.js): con TODO lo que apuntó el GPS —el diario nativo, también lo que no llegó a la app y
  // las lecturas flojas— se rehace el recorrido: entran las posiciones que faltaban, los huecos andados sin satélites dejan de
  // ser cortes y el repaso pendiente lo pinta todo por las calles. Al terminar cada paseo y, una vez, con el último al abrir la
  // app (el diario dura hasta que empiezas el siguiente). Lo pidió el usuario el 22-nov-2026 tras perder 1,4 km sin satélites
  const forenseEnCurso = new Set();
  async function revisarForense(w, filas) {
    if (!w || !Array.isArray(w.track) || w.imported || !PM.forense || forenseEnCurso.has(w.id)) return null;
    forenseEnCurso.add(w.id);
    try {
      if (!filas) {
        const P = isNative && nativePlugin('PmSystem');
        if (!P || !P.diarioGps) return null;   // (sin diario —web, APK antigua—: nada que añadir)
        let r = null; try { r = await Promise.race([P.diarioGps({ desde: w.start - 1 }), new Promise((ok) => setTimeout(() => ok(null), 30000))]); } catch (e) { r = null; }
        if (!r || !(S().walks || []).includes(w)) return null;   // (no contestó o cambió la partida: se intentará en otro momento)
        filas = PM.filasDiarioGps(r.datos, w.start - 1);
        // (diario vacío y el paseo tiene cortes: puede que se vaciara antes de tiempo o que aún no esté escrito. No se da por revisado
        // —se volvería a mirar nunca—: hasta 3 intentos —auditoría v0.9.29, FOR-03—)
        if (!filas.length && w.track.includes(null) && (w.forenseIntentos = (w.forenseIntentos || 0) + 1) < 3) { PM.state.save(); return null; }
      }
      if (session && String(session.start) === w.id) return null;   // (no debería: el paseo aún en marcha)
      let ultPtT = 0;
      for (const q of w.track || []) if (q && Number.isFinite(q[2])) ultPtT = Math.max(ultPtT, w.start + q[2] * 1000);
      let ultPausaT = 0;
      for (const ps of w.pausas || []) if (Array.isArray(ps) && Number.isFinite(ps[1])) ultPausaT = Math.max(ultPausaT, ps[1]);
      const wEnd = w.end || Math.max(w.start + Math.max(w.elapsed || 0, 60000), ultPtT, ultPausaT);
      const { track, informe } = PM.forense.reconstruir({ filas, track: w.track, start: w.start, end: wEnd, pausas: w.pausas, maxSpeed: MAX_SPEED, dist: (a, b) => PM.geo.dist(a, b) });
      // cada hueco andado sin satélites: el camino por las calles que mejor encaja con lo que apuntó el GPS (rutaDeHueco), metido en
      // el recorrido con sus horas. Las calles de esos huecos se cargan antes (pueden estar lejos de donde abres la app)
      let extra = 0, estimado = 0, sinRedHuecos = false;
      const huecos = informe.huecos;
      if (huecos.length) {
        const ks = new Set(); for (const h of huecos) zonasDe([h.a, ...h.guias.filter((g) => g[2] <= 300).map((g) => [g[0], g[1]]), h.b]).forEach((k) => ks.add(k));
        const miss = [...ks].filter((k) => !(W.tiles[k] && W.tiles[k].loaded));
        if (miss.length && miss.length <= 60) { try { await W.ensureKeys(miss); } catch (e) { /* sin red: con lo que haya; el repaso pendiente lo intentará luego */ } }
        if (!(S().walks || []).includes(w)) return null;
        if (miss.length && miss.length <= 60 && miss.every((k) => !(W.tiles[k] && W.tiles[k].loaded))) sinRedHuecos = true;
        for (const h of huecos) {
          const m = rutaDeHueco(h);
          h.ruta = m ? m.nombre : 'ninguna'; h.encaje = m ? +m.enc.toFixed(2) : null;
          if (!m) continue;
          meterRuta(track, w.start, h, m.r);
          extra += m.r.len - h.m; estimado += m.r.len;
        }
      }
      if (sinRedHuecos && estimado === 0 && (w.forenseRedIntentos = (w.forenseRedIntentos || 0) + 1) < 3) { PM.state.save(); return null; }
      // lo que hizo el motor de reconexión del GPS (APK con PmMotorGps): cuántas veces se atascó el GPS, si lo reinició o avisó, y la
      // causa de cada hueco (acotado al fin real de ESTE paseo para no mezclar eventos del siguiente)
      let mot = null;
      const PS = isNative && nativePlugin('PmSystem');
      if (PS && PS.eventosGps && PM.forense.motor) {
        try {
          const r = await Promise.race([PS.eventosGps({ desde: w.start - 1 }), new Promise((ok) => setTimeout(() => ok(null), 15000))]);
          if (r) mot = PM.forense.motor(r.datos, w.start, huecos, wEnd);
        } catch (e) { mot = null; }
      }
      if (!(S().walks || []).includes(w)) return null;
      // la evaluación del paseo: qué parte del tiempo hubo buena señal (en marcha, posiciones precisas a menos de 1 min;
      // estar parado en el mismo sitio —d <= 40 m— no es falta de señal, ya que distanceFilter=8 m no emite puntos quieto)
      let bien = 0, total = 0, prevQ = null;
      for (const q of track) {
        if (!q) { prevQ = null; continue; }
        if (prevQ) {
          const dt = q[2] - prevQ[2];
          if (dt > 0) {
            total += dt;
            if (dt <= 60 || PM.geo.dist(prevQ, q) <= 40) bien += dt;
          }
        }
        prevQ = q;
      }
      const metros = Math.max(0, Math.round(informe.metros + extra));
      w.forense = { t: Date.now(), recuperadas: informe.recuperadas, rebotes: informe.rebotes, pausas: informe.pausas, vehiculo: informe.vehiculo, parado: informe.parado, sinDatos: informe.sinDatos,
        metros, estimado: Math.round(estimado), senal: total ? Math.round(100 * bien / total) : 100,
        huecos: huecos.map((h) => ({ desde: h.desde, hasta: h.hasta, m: h.m, tipo: h.tipo, ruta: h.ruta, encaje: h.encaje, causa: h.causa || null })) };
      if (mot) w.forense.motor = mot;
      const cambia = informe.recuperadas > 0 || informe.rebotes > 0 || huecos.length > 0 || metros > 0;
      // (qué hizo el motor con el GPS atascado, también si no hubo nada que repintar)
      const reini = mot ? mot.reinicios + mot.pausasGps : 0;   // (apagar y encender la ubicación, o soltar el GPS 4 s)
      const motTxt = !mot ? ''
        : reini ? (reini === 1 ? PM.t('el GPS se atascó y lo reinicié') : PM.t('el GPS se atascó y lo reinicié {n} veces', { n: reini }))
        : mot.avisos ? PM.t('el GPS se atascó (te avisé para apagar y encender la ubicación)') : '';
      if (cambia) {
        w.track = track; w.rev = 0;   // (el repaso pendiente lo repinta entero, con sus calles cargadas, a trozos)
        // (si la revisión llega otro día —al abrir la app días después—, los metros van al total, no a las misiones ni a la racha de
        // hoy —auditoría v0.9.29, FOR-04—)
        if (metros > 0) {
          w.st = w.st || {}; w.st.walked = (w.st.walked || 0) + metros;
          if (new Date(w.start).toDateString() === new Date().toDateString()) G.addWalk(metros); else S().stats.walkedM += metros;
        }
        const partes = [];
        if (informe.recuperadas) partes.push(PM.t('{n} posiciones del GPS que no habían llegado', { n: informe.recuperadas }));
        if (estimado) partes.push(PM.t('{d} sin satélites reconstruidos por las calles', { d: PM.fmtDist(estimado) }));
        if (informe.rebotes) partes.push(PM.t('{n} rebotes quitados', { n: informe.rebotes }));
        if (motTxt) partes.push(motTxt);
        toast('🔎 ' + PM.t('Revisión del paseo') + ': ' + (partes.join(' · ') || PM.t('recorrido completado')) + '. ' + PM.t('Pintando lo que faltaba…'), 'ok', 8000);
      } else if (motTxt) toast('🔎 ' + PM.t('Revisión del paseo') + ': ' + motTxt + '.', 'info', 6000);
      PM.state.save();
      if (cambia) setTimeout(repasoPendiente, 1500);
      return w.forense;
    } finally { forenseEnCurso.delete(w.id); }
  }
  // El mejor camino por las calles para un hueco andado sin satélites. Se prueban varios —el directo y los que pasan por las
  // lecturas flojas, suavizadas (la mediana de cada minuto)— y se elige el que mejor encaja: lo lejos que queda de cada lectura
  // más allá de su propio error (una de 300 m de error cerca vale poco; una de 60 m, mucho), que se pueda hacer a pie en ese
  // tiempo (a más de 8 km/h, penaliza; a más de 30, imposible) y sin rodeos raros. Devuelve { nombre, r, enc, score } o null
  function rutaDeHueco(h) {
    const d = PM.geo.dist(h.a, h.b), dt = (h.tb - h.ta) / 1000;
    if (!(dt > 0)) return null;
    const g = (h.guias || []).filter((x) => x[2] <= 300);
    const porMin = new Map();
    for (const x of g) { const k = Math.floor(x[3] / 60000); if (!porMin.has(k)) porMin.set(k, []); porMin.get(k).push(x); }
    const med = [...porMin.values()].map((l) => { const md = (i) => l.map((x) => x[i]).sort((p, q) => p - q)[l.length >> 1]; return [md(0), md(1), Math.min(...l.map((x) => x[2]))]; });
    const cand = [];
    const directa = W.route(h.a, h.b, Math.max(d * 2.5, d + 400));
    if (directa) cand.push(['directo', directa]);
    const finas = med.filter((x) => x[2] <= 150).map((x) => [x[0], x[1]]);
    if (finas.length) { const v = routeVia(h.a, h.b, finas); if (v) cand.push(['por las lecturas más precisas', v]); }
    if (med.length > finas.length) { const v = routeVia(h.a, h.b, med.map((x) => [x[0], x[1]])); if (v) cand.push(['por todas las lecturas', v]); }
    let mejor = null;
    // (la ruta por las calles es más larga que la recta: hasta 1,5 veces el paso de esta persona —forense.js, vPersona—; antes, 30 km/h
    // para todos: un hueco en autobús se rellenaba como andado —auditoría v0.9.29, FOR-02—)
    const vTope = (h.vMax || MAX_SPEED) * 1.5;
    for (const [nombre, r] of cand) {
      const v = r.len / dt;
      if (v > vTope) continue;
      const poli = [h.a, ...(r.path || []), h.b];
      const enc = g.length ? g.reduce((s, x) => s + Math.max(0, PM.geo.distToPolyline([x[0], x[1]], poli) - x[2]) / Math.max(x[2], 50), 0) / g.length : 0;
      const score = enc + Math.max(0, r.len / Math.max(d, 1) - 1.3) * 0.5 + Math.max(0, v - 2.2) * 0.5;
      if (!mejor || score < mejor.score) mejor = { nombre, r, enc, score };
    }
    return mejor;
  }
  // mete en el recorrido el camino de un hueco, un punto cada ~10 m con su hora repartida por la distancia (entre sus dos extremos)
  function meterRuta(track, start, h, r) {
    const way = [h.a, ...(r.path || []), h.b], pts = [];
    let tot = 0; for (let i = 1; i < way.length; i++) tot += PM.geo.dist(way[i - 1], way[i]);
    let acc = 0;
    for (let i = 1; i < way.length; i++) {
      const seg = PM.geo.dist(way[i - 1], way[i]), n = Math.max(1, Math.ceil(seg / 10));
      for (let k = 1; k <= n; k++) {
        if (i === way.length - 1 && k === n) break;   // (el extremo b ya está en el recorrido)
        const q = PM.geo.lerp(way[i - 1], way[i], k / n), t = h.ta + (h.tb - h.ta) * Math.min(1, (acc + seg * k / n) / Math.max(1, tot));
        pts.push([+q[0].toFixed(6), +q[1].toFixed(6), Math.round((t - start) / 1000)]);
      }
      acc += seg;
    }
    const tb = Math.round((h.tb - start) / 1000);
    let k = track.findIndex((q) => q && q[2] >= tb && PM.geo.dist(q, h.b) < 1);
    if (k < 0) k = track.findIndex((q) => q && q[2] >= tb);
    if (k < 0) k = track.length;
    track.splice(k, 0, ...pts);
  }
  PM.debug.forense = (w, filas) => revisarForense(w, filas);   // (pruebas: un paseo y sus filas del diario)
  // (una vez, el último paseo al abrir la app: lo que terminó con una versión anterior, sin esta revisión)
  setTimeout(() => { const ws = S().walks || [], w = ws[ws.length - 1]; if (w && !w.forense && !w.imported && !session && hayDiarioGps()) revisarForense(w).catch(() => {}); }, 12000);
  // Repaso al acabar el paseo («postproducción», idea del usuario): con todo el recorrido delante se unen los cortes que
  // quedaron en lo pintado. Con el GPS cortando las esquinas (y algo desviado de la calle), la unión en el momento no
  // siempre se atreve: quedaban esquinas sin unir y trozos sueltos de 5-15 m. Aquí, cada dos extremos sueltos de lo pintado
  // junto a tu recorrido, a menos de 40 m, se unen por las calles si el camino es corto (sin rodeos) y va pegado a por
  // donde pasaste. Nada de calles que no has pisado. Devuelve [cortes unidos, metros pintados].
  function repasarPaseo(s) {
    const track = (s.track || []), tramos = [];
    for (let i = 1; i < track.length; i++) if (track[i] && track[i - 1] && PM.geo.dist(track[i - 1], track[i]) < 80) tramos.push([track[i - 1], track[i]]);
    if (!tramos.length) return [0, 0];
    const painted = S().painted;
    // pasillo de tu recorrido (rejilla de ~110 m para medir rápido)
    const GR = 0.001, rej = new Map(), kG = (p) => Math.floor(p[0] / GR) + '_' + Math.floor(p[1] / GR);
    for (const t of tramos) for (const q of [t[0], t[1], PM.geo.lerp(t[0], t[1], 0.5)]) { const k = kG(q); if (!rej.has(k)) rej.set(k, []); if (!rej.get(k).includes(t)) rej.get(k).push(t); }
    const aRecorrido = (p) => { const i = Math.floor(p[0] / GR), j = Math.floor(p[1] / GR); let d = Infinity; for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (const t of rej.get((i + a) + '_' + (j + b)) || []) d = Math.min(d, PM.geo.distToPolyline(p, t)); return d; };
    // lo pintado junto a tu recorrido y sus extremos sueltos (que no tocan otro tramo pintado)
    const cerca = new Map();
    for (const t of tramos) for (const q of [t[0], PM.geo.lerp(t[0], t[1], 0.5)]) for (const pc of W.piecesNear(q, 20)) if (painted[pc.id] && !pc.trail) cerca.set(pc.id, pc);
    const toca = (e, yo) => W.piecesNear(e, 3).some((o) => o.id !== yo && painted[o.id] && (PM.geo.dist(o.pts[0], e) < 2 || PM.geo.dist(o.pts[o.pts.length - 1], e) < 2 || PM.geo.distToPolyline(e, o.pts) < 1));
    const sueltos = [];
    for (const pc of [...cerca.values()].sort((a, b) => (a.id < b.id ? -1 : 1))) for (const e of [pc.pts[0], pc.pts[pc.pts.length - 1]]) if (aRecorrido(e) < 25 && !toca(e, pc.id)) sueltos.push({ e, id: pc.id });
    // trazos: lo pintado que ya está unido entre sí (solo se juntan extremos de trazos DISTINTOS: dos extremos del mismo
    // trazo ya están unidos, y cerrarlos pintaba el otro lado de una rotonda o de una lágrima por donde no pasaste)
    const padre = new Map([...cerca.keys()].map((id) => [id, id]));
    const raiz = (x) => { while (padre.get(x) !== x) { padre.set(x, padre.get(padre.get(x))); x = padre.get(x); } return x; };
    const unir = (a, b) => { if (padre.has(a) && padre.has(b)) padre.set(raiz(a), raiz(b)); };
    for (const pc of cerca.values()) for (const e of [pc.pts[0], pc.pts[pc.pts.length - 1]]) for (const o of W.piecesNear(e, 3)) if (o.id !== pc.id && padre.has(o.id) && (PM.geo.dist(o.pts[0], e) < 2 || PM.geo.dist(o.pts[o.pts.length - 1], e) < 2 || PM.geo.distToPolyline(e, o.pts) < 1)) unir(pc.id, o.id);
    // pares de extremos sueltos, de más cerca a más lejos
    const pares = [];
    for (let i = 0; i < sueltos.length; i++) for (let j = i + 1; j < sueltos.length; j++) {
      if (sueltos[i].id === sueltos[j].id || raiz(sueltos[i].id) === raiz(sueltos[j].id)) continue;
      const d = PM.geo.dist(sueltos[i].e, sueltos[j].e);
      if (d >= 2 && d <= 40) pares.push([d, sueltos[i], sueltos[j]]);
    }
    pares.sort((x, y) => x[0] - y[0] || (x[1].id + x[2].id < y[1].id + y[2].id ? -1 : 1));
    // Esquinas: se prolonga cada calle pintada (la misma calle, en línea: < 25°) hasta 25 m. Si las prolongaciones de dos
    // extremos sueltos se encuentran en el mismo cruce, se pinta hasta ahí. Solo alarga lo que ya pintabas hasta donde se
    // junta (el GPS corta la esquina y, algo desviado, deja el cruce a 20 m de tus lecturas: el pasillo no lo alcanzaba)
    const pegados = (q) => W.piecesNear(q, 3).filter((o) => !o.trail && (PM.geo.dist(o.pts[0], q) < 1.5 || PM.geo.dist(o.pts[o.pts.length - 1], q) < 1.5));
    function prolongar(su) {
      const pc = W.pieces[su.id]; if (!pc) return null;
      const otro = PM.geo.dist(pc.pts[0], su.e) < PM.geo.dist(pc.pts[pc.pts.length - 1], su.e) ? pc.pts[pc.pts.length - 1] : pc.pts[0];
      const kx = Math.cos(su.e[0] * Math.PI / 180), vec = (a, b) => { const v = [b[0] - a[0], (b[1] - a[1]) * kx], l = Math.hypot(v[0], v[1]); return l ? [v[0] / l, v[1] / l] : null; };
      let dir = vec(otro, su.e), cur = su.e, largo = 0; const cadena = [], vistos = new Set([pc.id]), puntos = [su.e];
      while (dir && largo <= 25) {
        let mejor = null, bc = 0.9;
        for (const o of pegados(cur)) {
          if (vistos.has(o.id)) continue;
          const lejos = PM.geo.dist(o.pts[0], cur) < PM.geo.dist(o.pts[o.pts.length - 1], cur) ? o.pts[o.pts.length - 1] : o.pts[0];
          const v = vec(cur, lejos), c = v ? v[0] * dir[0] + v[1] * dir[1] : 0;
          if (c > bc) { bc = c; mejor = [o, lejos, v]; }
        }
        if (!mejor) break;
        const [o, lejos, v] = mejor;
        if (painted[o.id]) break;   // (sigue en algo ya pintado: hasta aquí)
        vistos.add(o.id); cadena.push(o); largo += o.len; cur = lejos; dir = v;
        puntos.push(cur);
      }
      return { cadena, puntos };   // (puntos[i]: hasta dónde llega con los i primeros tramos de la cadena)
    }
    // el primer sitio donde se encuentran las dos prolongaciones (o una llega al extremo de la otra): lo que hay que pintar
    function cierre(A, B) {
      const pa = prolongar(A), pb = prolongar(B);
      if (!pa || !pb) return null;
      let mejor = null;
      const toma = (i, j) => { if ((i || j) && (!mejor || i + j < mejor[0] + mejor[1])) mejor = [i, j]; };
      for (let i = 0; i < pa.puntos.length; i++) for (let j = 0; j < pb.puntos.length; j++) {
        if (PM.geo.dist(pa.puntos[i], pb.puntos[j]) < 2) toma(i, j);
        // (los tramos van por casillas de ~11 m y una calle desemboca en mitad de un tramo de la otra: también vale)
        if (i && PM.geo.distToPolyline(pb.puntos[j], pa.cadena[i - 1].pts) < 2) toma(i, j);
        if (j && PM.geo.distToPolyline(pa.puntos[i], pb.cadena[j - 1].pts) < 2) toma(i, j);
      }
      return mejor ? pa.cadena.slice(0, mejor[0]).concat(pb.cadena.slice(0, mejor[1])) : null;
    }
    let n = 0, m = 0;
    for (const [d, A, B] of pares) {
      if (raiz(A.id) === raiz(B.id) || (toca(A.e, A.id) && toca(B.e, B.id))) continue;   // (ya unidos por un par anterior)
      if (d <= 25) {
        const esquina = cierre(A, B);
        if (esquina && esquina.length && esquina.reduce((a, q) => a + q.len, 0) <= 40 &&esquina.every((q) => aRecorrido(q.mid) < 25)) {
          const nuevos = esquina.filter((q) => !painted[q.id]);
          for (const q of nuevos) G.paintPiece(q, false);
          n++; m += nuevos.reduce((a, q) => a + q.len, 0); unir(A.id, B.id);
          continue;
        }
      }
      const r = W.route(A.e, B.e, d * 1.6 + 15);
      if (!r || !r.pieces.length || r.len > d * 1.6 + 15) continue;
      const pcs = r.pieces.map((id) => W.pieces[id]).filter(Boolean);
      const nuevos = pcs.filter((q) => !painted[q.id]);
      if (!nuevos.length) continue;
      const largo = nuevos.reduce((a, q) => a + q.len, 0);
      if (largo > 45 || nuevos.some((q) => q.trail)) continue;
      // pegado a tu recorrido: el GPS se desvía de la calle y en las esquinas corta, así que el margen crece con el hueco
      const margen = (pcs.every((q) => q.ped) ? 25 : 15) + d * 0.3;
      const muestras = (r.path || []).concat(nuevos.map((q) => q.mid));
      if (muestras.some((q) => aRecorrido(q) > margen)) continue;
      for (const q of nuevos) G.paintPiece(q, false);
      n++; m += largo; unir(A.id, B.id);
    }
    return [n, m];
  }
  function endSession() {
    cerrarEmparejado();   // (la última lectura del paseo, que esperaba a la siguiente)
    limpiarCasi();   // (fuera las calles marcadas de «casi lo tienes»)
    guardarCrudo(true);
    if (!session) return;
    flushHeldFix();
    nuevoTramo();
    // huecos pendientes (GPS en el bolsillo justo al final, calles aún sin llegar): se pintan si ya se puede; si no, al
    // menos cuentan los metros y el recorrido (antes se tiraban al cerrar el paseo)
    retryGaps(true);
    // repaso: se pinta lo que faltaba a lo largo del recorrido y se unen los cortes que quedaron en lo pintado
    let repaso = [0, 0], rp = { n: 0, m: 0, falta: 0 };
    if (!PM.debug.sinRepaso) {
      try { rp = repintarRecorrido(session.track || []); } catch (e) { console.warn('Repaso del recorrido', e); }
      try { enRepaso = true; repaso = repasarPaseo(session); } catch (e) { console.warn('Repaso del paseo', e); } finally { enRepaso = false; }
    }
    if (rp.m > 0) session.st.repaso = Math.round(rp.m);
    if (repaso[0]) session.st.unidos = repaso[0];
    if (rp.n || rp.m > 0 || repaso[0]) flushPaint();   // (también si el repaso solo pintó gemelas: rp.m)
    if (!session.paused) session.elapsed += Date.now() - session.resumedAt;
    const s = session; session = null;
    quitarPreguntaFin();
    if (s.elapsed >= 120000) {   // los paseos de menos de 2 minutos no se guardan en el historial (lo pintado sí cuenta)
      // (rev: 0 = quedan trozos por repasar cuando sus calles estén cargadas —repasoPendiente—; 1 = repasado entero)
      const ps = (s.pausas || []).map(([a, b]) => [a, b || Date.now()]);   // (terminar en pausa: la pausa acaba aquí)
      const w = { id: String(s.start), start: s.start, end: Date.now(), elapsed: s.elapsed, st: s.st, track: s.track || [], rev: rp.falta && !PM.debug.sinRepaso ? 0 : 1, diario: s.diario || [], avisos: s.avisos || [], pausas: ps };
      if (s.xp0 != null) { w.xp0 = s.xp0; w.bPint = s.bPint || {}; }   // (el «antes» del resumen, por si lo sigues)
      // (un paseo seguido puede haber vuelto a la lista desde la nube, que ya tenía su primera parte: se sustituye, no se repite)
      S().walks = S().walks.filter((x) => x.id !== w.id);
      S().walks.push(w);
      // y la revisión forense con todo lo que apuntó el GPS (el diario sigue entero hasta el próximo paseo): ver forense.js
      // (y el anterior, si quedó sin revisar —empezaste este justo al terminar aquel—: su parte del diario sigue ahí, FOR-03)
      const prev = S().walks[S().walks.length - 2];
      if (!PM.debug.sinRepaso) setTimeout(async () => {
        try { if (prev && !prev.forense && !prev.imported && prev.start > Date.now() - 2 * 86400000) await revisarForense(prev); } catch (e) { /* el de ahora va igual */ }
        await revisarForense(w).catch((e) => console.warn('Revisión forense', e));
        // (empezar y terminar sin moverse: se avisa de que no se guarda, y quedaba en la lista con 0 m —UI-02—. Se quita aquí, después
        // de la revisión, por si el diario del GPS demuestra que sí hubo paseo. Y SOLO si la revisión acabó —w.forense— o no hay diario que
        // revisar: si no contestó o faltó la red, el paseo se queda y se vuelve a revisar; en la v0.9.83 se borraba)
        if (sinMoverse(w.st) && (w.forense || !hayDiarioGps())) { const i = S().walks.indexOf(w); if (i >= 0) { S().walks.splice(i, 1); PM.state.save(); } }
        PM.sync.auto(toast);
      }, 2500);
      else PM.sync.auto(toast);
    } else PM.sync.auto(toast);
    persistSession(); syncGPS(); renderSession();
    showSummary(s);
    setTimeout(backupReminder, 8000);
    setTimeout(() => PM.update.check(false), 5000);
  }

  function fmtTime(ms) {
    const t = Math.floor(ms / 1000), h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), sec = t % 60;
    return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(sec).padStart(2, '0');
  }

  // (flecha que da la vuelta: retomar lo de antes)
  const IC_SEGUIR = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9h10a5.5 5.5 0 0 1 0 11H9"/><path d="M8 5 4 9l4 4"/></svg>';
  function renderSession() {
    const el = $('#session');
    document.body.classList.toggle('in-session', !!session);
    document.body.classList.toggle('en-pausa', !!(session && session.paused));   // (modo paseo: en pausa vuelven la barra de abajo y los botones)
    if (!session) {
      el.className = 'idle';
      const w = paseoSeguible();
      clearTimeout(seguirTimer); if (w) seguirTimer = setTimeout(() => { if (!session) renderSession(); }, Math.max(1000, w.end + SEGUIR_MS - Date.now() + 500));
      el.innerHTML = (w ? `<button class="s-seguir" id="s-seguir">${IC_SEGUIR}<span>${PM.t('Seguir con el paseo de las {h}', { h: new Date(w.start).toLocaleTimeString(PM.LOCALE, { hour: '2-digit', minute: '2-digit' }) })}</span></button>` : '') +
        '<button class="btn primary" id="s-start"><svg class="s-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.6v12.8a1 1 0 0 0 1.5.86l10.4-6.4a1 1 0 0 0 0-1.72L9.5 4.74A1 1 0 0 0 8 5.6z"/></svg><span>Empezar a pintar</span></button>';
      $('#s-start').addEventListener('click', startSession);
      if (w) $('#s-seguir').addEventListener('click', seguirPaseo);
      return;
    }
    el.className = session.paused ? 'paused' : 'active';
    // (rediseño 7-dic-2026: el protagonista es lo que has pintado, en grande y rodando como un cuentakilómetros; el tiempo, debajo)
    odoV = session.st.painted || 0; odoObj = odoV;
    el.innerHTML = `<div class="sinfo"><b id="s-pint" class="s-pint"><span>${PM.fmtDist(odoV)}</span><em>${PM.t('pintados')}</em></b><small id="s-time"></small></div>
      ${session.paused ? '<button class="btn sbtn go" id="s-resume" title="Reanudar" aria-label="Reanudar"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.6v12.8a1 1 0 0 0 1.5.86l10.4-6.4a1 1 0 0 0 0-1.72L9.5 4.74A1 1 0 0 0 8 5.6z"/></svg></button>' : '<button class="btn sbtn" id="s-pause" title="Pausar" aria-label="Pausar"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6.5" y="5" width="3.6" height="14" rx="1.4"/><rect x="13.9" y="5" width="3.6" height="14" rx="1.4"/></svg></button>'}
      <button class="btn sbtn stop" id="s-end" title="Terminar el paseo" aria-label="Terminar el paseo" aria-haspopup="dialog"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2.6"/></svg></button>`;
    if (session.paused) $('#s-resume').addEventListener('click', resumeSession);
    else $('#s-pause').addEventListener('click', pausarConDiario);
    $('#s-end').addEventListener('click', preguntarFin);
    updateSessionInfo();
  }
  function updateSessionInfo() {
    if (!session || document.hidden) return;
    const t = $('#s-time');
    if (!t) return;
    t.innerHTML = `${session.paused ? PM.t('En pausa') + ' ·' : '<i class="rec"></i>'} <span class="s-t">${fmtTime(sessionElapsed())}</span> · ${PM.fmtDist(session.st.walked)} ${PM.t('andados')} · +${PM.fmtNum(session.st.pts)}`;
    odometro(session.st.painted || 0);
  }
  // el contador de metros pintados rueda hasta la cifra nueva (0,65 s, frenando al final), y da un saltito
  let odoV = 0, odoObj = 0, odoRaf = 0;
  function odometro(obj) {
    if (obj === odoObj) return;
    odoObj = obj;
    const b = $('#s-pint'), x = b && b.querySelector('span');
    if (!x) { odoV = obj; return; }
    if (reduceMotion || document.hidden) { odoV = obj; x.textContent = PM.fmtDist(Math.round(obj)); return; }
    b.classList.remove('bump'); void b.offsetWidth; b.classList.add('bump');
    const de = odoV, t0 = performance.now(), D = 650;
    cancelAnimationFrame(odoRaf);
    odoRaf = requestAnimationFrame(function paso(now) {
      const k = Math.min(1, (now - t0) / D), e = 1 - Math.pow(1 - k, 3);
      odoV = de + (obj - de) * e;
      const y = $('#s-pint span'); if (y) y.textContent = PM.fmtDist(Math.round(odoV));
      if (k < 1) odoRaf = requestAnimationFrame(paso); else odoRaf = 0;
    });
  }
  setInterval(updateSessionInfo, 1000);
  // copia en la nube cada 30 min mientras paseas (si Android cierra la app, no se pierde lo pintado); al terminar, siempre
  // (cuando el móvil esté desocupado: la copia convierte la partida entera a texto, y en mitad de un pintado se nota —PERF-01—)
  setInterval(() => { if (session && !session.paused) (window.requestIdleCallback || ((f) => setTimeout(f, 0)))(() => PM.sync.auto(), { timeout: 60000 }); }, 30 * 60000);

  // Informe de calidad del GPS del paseo: cuánto rato hubo lecturas y cuántas veces se cortó (para saber si un tramo sin
  // pintar es del GPS, de Android frenando la app con la pantalla apagada, o de una zona sin calles en el mapa)
  function informeGPS(st) {
    const g = st && st.gps;
    if (!g || g.t < 120) return '';
    const pct = Math.max(0, Math.min(100, Math.round(100 * (1 - g.corte / g.t))));
    const min = Math.max(1, Math.round(g.corte / 60));
    // (solo si hubo algo que contar: con el GPS bien todo el paseo, el resumen no lo menciona)
    if (!g.cortes && !g.reinicios && (g.flojas || 0) < 10 && (g.rebotes || 0) < 3 && pct >= 95) return '';
    const partes = [`<span>GPS con señal el ${pct} % del paseo.</span>`];
    partes.push(g.cortes ? `<span>${g.cortes === 1 ? `1 corte (${min} min sin lecturas).` : `${g.cortes} cortes (${min} min sin lecturas).`}</span>` : '<span>Sin cortes.</span>');
    if (g.flojas >= 10) partes.push(`<span>${g.flojas} lecturas imprecisas (en el bolsillo el GPS pierde precisión): ese tramo se ha pintado siguiendo las calles.</span>`);
    if (g.rebotes) partes.push(`<span>${g.rebotes === 1 ? '1 rebote del GPS descartado.' : `${g.rebotes} rebotes del GPS descartados.`}</span>`);
    if (g.reinicios) partes.push(`<span>${g.reinicios === 1 ? 'El GPS se durmió 1 vez y lo desperté.' : `El GPS se durmió ${g.reinicios} veces y lo desperté.`}</span>`);
    // muchos cortes: casi siempre es el ahorro de batería de Android frenando el GPS con la pantalla apagada
    const malo = g.cortes >= 2 || g.corte > 180 || g.reinicios >= 2;
    return `<p class="muted gps-inf">📡 ${partes.join(' ')}</p>` + (malo ? `<p class="muted">Los cortes suelen ser el ahorro de batería del móvil frenando el GPS con la pantalla apagada.${
      isNative && PmSys ? ' <button class="btn" id="gps-bat">🔋 Quitar el ahorro de batería</button>' : ''} Si alguna calle quedó sin pintar, mantenla pulsada en el mapa.</p>` : '');
  }
  function miniTrackSVG(track, color) {
    const segs = []; let cur = [];
    for (const q of track || []) { if (!q) { if (cur.length > 1) segs.push(cur); cur = []; } else cur.push(q); }
    if (cur.length > 1) segs.push(cur);
    const all = segs.flat();
    if (all.length < 2) return '';
    let a = 90, b = -90, l = 180, r = -180;
    all.forEach((q) => { a = Math.min(a, q[0]); b = Math.max(b, q[0]); l = Math.min(l, q[1]); r = Math.max(r, q[1]); });
    const k = Math.cos((a + b) / 2 * Math.PI / 180), sx = Math.max(1e-5, (r - l) * k), sy = Math.max(1e-5, b - a);
    const W0 = 320, H0 = 124, pad = 16, sc = Math.min((W0 - pad * 2) / sx, (H0 - pad * 2) / sy);
    const ox = (W0 - sx * sc) / 2, oy = (H0 - sy * sc) / 2;
    const pt = (q) => `${(ox + (q[1] - l) * k * sc).toFixed(1)},${(oy + (b - q[0]) * sc).toFixed(1)}`;
    const first = all[0], last = all[all.length - 1];
    const [fx, fy] = pt(first).split(','), [lx, ly] = pt(last).split(',');
    return `<div class="sum-hero"><svg class="sum-svg" viewBox="0 0 ${W0} ${H0}" preserveAspectRatio="xMidYMid meet">
      ${segs.map((sg) => `<polyline fill="none" stroke="${esc(color)}" stroke-opacity=".22" stroke-width="10" stroke-linecap="round" stroke-linejoin="round" points="${sg.map(pt).join(' ')}"/>`).join('')}
      ${segs.map((sg) => `<polyline class="tr" pathLength="100" fill="none" stroke="${esc(color)}" stroke-width="4" stroke-linecap="round" stroke-linejoin="round" points="${sg.map(pt).join(' ')}"/>`).join('')}
      <circle cx="${fx}" cy="${fy}" r="5" fill="#22c55e" stroke="#fff" stroke-width="2"/>
      <circle class="fin" cx="${lx}" cy="${ly}" r="5.5" fill="${esc(color)}" stroke="#fff" stroke-width="2"/>
    </svg></div>`;
  }
  const sinMoverse = (st) => (st.walked || 0) < 20 && !(st.painted > 0) && !st.captures;
  function showSummary(s) {
    const st = s.st, movMs = PM.movingMs(s), min = movMs / 60000;   // velocidad con el tiempo en movimiento (como Strava)
    const kmh = min > 0 ? (st.walked / 1000) / (min / 60) : 0;
    // (empezar y terminar sin moverse: antes salía «¡Paseo completado!» a pantalla completa, con confeti, para 0 m)
    if (sinMoverse(st)) { toast('🏁 Paseo terminado: no te has movido, así que no se guarda', 'info', 3500); return; }
    const fin = Date.now() + 60000;
    const avisos = avisosPaseo.splice(0);   // (lo que llegó mientras andabas y no interrumpió)
    const caps = Object.entries(S().landmarks || {}).filter(([, r]) => r && r.t >= s.start && r.t <= fin);
    const lp = G.levelProgress();
    const B = curBarrio && W.barrios[curBarrio], bPct = B && B.total && W.barrioComplete(curBarrio) ? G.barrioProgress(curBarrio) * 100 : null;
    // «antes → después» (revisión de interfaz, mejora 10): las barras suben desde donde estaban al empezar, una sola vez
    const lp0 = s.xp0 != null ? PM.levelInfo(s.xp0) : lp, subeNivel = lp0.label !== lp.label;
    const pctNivel0 = subeNivel ? 0 : lp0.pct * 100;
    const bPct0 = bPct != null && s.bPint && B.total ? Math.max(0, bPct - (s.bPint[curBarrio] || 0) / B.total * 100) : bPct;
    // récord: mejor que todos los paseos anteriores (y había alguno con el que compararse)
    const antes = (S().walks || []).filter((w) => w && w.st && w.id !== String(s.start));
    const maxDe = (k) => antes.reduce((m, w) => Math.max(m, w.st[k] || 0), 0);
    const record = antes.length >= 2 && st.painted > 50 && st.painted > maxDe('painted') ? PM.t('Récord: más calles nuevas')
      : antes.length >= 2 && st.walked > 200 && st.walked > maxDe('walked') ? PM.t('Récord: tu paseo más largo') : '';
    const extra = [st.captures ? `🏛️ ${st.captures} ${st.captures === 1 ? 'lugar' : 'lugares'}` : '', st.conquests ? `🚩 ${st.conquests} ${st.conquests === 1 ? 'barrio conquistado' : 'barrios conquistados'}` : '',
      st.repassed ? `🔥 ${PM.fmtDist(st.repassed)} repasados` : '', st.bestCombo > 1 ? `✖️ combo x${st.bestCombo}` : '', kmh > 0.5 && kmh < 25 ? `⚡ ${PM.dec(kmh, 1)} km/h` : ''].filter(Boolean);
    // (rediseño 7-dic-2026: una sola coreografía. Tu recorrido se dibuja en 2 s, UNA cifra grande —los metros de calles nuevas, que
    // cuentan desde cero— y el resto en una línea discreta. Antes, cuatro tarjetas iguales)
    openSheet('Paseo completado', `
      ${record ? `<div class="sum-record">🏅 ${esc(record)}</div>` : ''}
      ${miniTrackSVG(s.track, paintColor()).replace('class="sum-hero"', 'class="sum-hero dibuja"')}
      <div class="sum-big"><b id="sum-n" data-n="${Math.round(st.painted || 0)}">${PM.fmtDist(st.painted > 0 ? 0 : 0)}</b><span>calles nuevas</span></div>
      <p class="sum-linea"><span><b>${PM.fmtDist(st.walked)}</b> <small>caminados</small></span><span><b>${fmtTime(movMs)}</b> <small>en movimiento</small></span><span><b>+${PM.fmtNum(st.pts)}</b> <small>puntos</small></span></p>
      <p class="muted sum-fecha">${new Date(s.start).toLocaleString(PM.LOCALE, { dateStyle: 'medium', timeStyle: 'short' })}${movMs < s.elapsed - 60000 ? ` · total ${fmtTime(s.elapsed)}` : ''}</p>
      ${extra.length ? `<p class="sum-extra">${extra.map((x) => `<span>${x}</span>`).join(' · ')}</p>` : ''}
      ${caps.length ? `<div class="sum-caps">${caps.map(([id, r]) => { const rc = (W.RARITY[r.rarity] || W.RARITY.comun).color; return `<button class="sum-cap" data-cid="${esc(id)}" style="--sc-c:${rc}"><span>${esc(r.emoji || '📍')}</span><b>${esc(r.name)}</b></button>`; }).join('')}</div>` : ''}
      <div class="sum-barrio">
        <div class="mt"><span>${lp.tier ? lp.tier.icon : '⭐'} ${subeNivel ? `${PM.t('Nivel {n}', { n: lp0.label })} → <b>${lp.label}</b>` : `Nivel ${lp.label}`}</span><span>${lp.max ? 'Máx.' : Math.round(lp.pct * 100) + ' %'}</span></div>
        <div class="bar"><i class="sube" data-a="${Math.min(100, lp.pct * 100).toFixed(1)}" style="width:${pctNivel0.toFixed(1)}%"></i></div>
        ${bPct != null ? `<div class="mt" style="margin-top:8px"><span>📍 ${esc(B.name || 'Tu barrio')}</span><span>${PM.dec(bPct, 1)} %${bPct - bPct0 >= 0.05 ? ` <em class="sum-mas">+${PM.dec(bPct - bPct0, 1)}</em>` : ''}</span></div><div class="bar"><i class="sube" data-a="${Math.min(100, bPct).toFixed(1)}" style="width:${Math.min(100, bPct0).toFixed(1)}%"></i></div>` : ''}
      </div>
      ${avisos.length ? `<details class="sum-avisos"><summary>🔔 ${PM.t('Mientras paseabas')} <em>${avisos.length}</em></summary><ul>${avisos.map((h) => `<li>${h}</li>`).join('')}</ul></details>` : ''}
      ${informeGPS(st)}
      ${(st.sinCalle || 0) >= 50 ? `<p class="muted">🗺️ ${PM.t('{d} por donde el mapa no tiene calle ni camino: ahí no se pinta.', { d: PM.fmtDist(st.sinCalle) })}</p>` : ''}
      ${st.repaso ? `<p class="muted">🧩 Repaso: he pintado ${PM.fmtDist(st.repaso)} que se habían quedado sin pintar en tu recorrido.</p>` : ''}
      ${st.unidos ? `<p class="muted">🧩 Repaso: he unido ${st.unidos} ${st.unidos === 1 ? 'corte' : 'cortes'} de lo pintado (esquinas y trozos sueltos).</p>` : ''}
      ${st.painted > 0 ? '' : '<p class="muted">Hoy no pintaste calles nuevas: prueba por calles que aún estén grises.</p>'}
      <div class="sum-acts">
        ${(s.track || []).filter(Boolean).length > 1 ? '<button class="btn primary" id="sum-share">Compartir</button>' : ''}
        ${s.elapsed >= 120000 ? '<button class="btn" id="sum-detail">Vídeo y estadísticas</button>' : ''}
        <button class="btn" id="sum-close">Al mapa</button>
      </div>
      ${paseoSeguible() ? `<button class="sum-seguir" id="sum-seguir">${IC_SEGUIR}<span>${PM.t('Seguir con este paseo')}</span></button>` : ''}`);
    // (las barras suben desde el «antes» una sola vez, 0,9 s)
    requestAnimationFrame(() => requestAnimationFrame(() => document.querySelectorAll('#sheet .bar i.sube[data-a]').forEach((i) => { i.style.transition = 'width .9s 1.2s cubic-bezier(.2,.8,.2,1)'; i.style.width = i.dataset.a + '%'; })));
    // la cifra grande cuenta desde cero mientras se dibuja el recorrido (1,4 s, frenando al final)
    { const nEl = $('#sum-n'), obj = +(nEl && nEl.dataset.n) || 0;
      if (nEl && obj > 0 && !reduceMotion) { const t0 = performance.now() + 350; requestAnimationFrame(function paso(now) { const k = Math.max(0, Math.min(1, (now - t0) / 1400)), e = 1 - Math.pow(1 - k, 4); if (nEl.isConnected) nEl.textContent = PM.fmtDist(Math.round(obj * e)); if (k < 1 && nEl.isConnected) requestAnimationFrame(paso); }); }
      else if (nEl) nEl.textContent = PM.fmtDist(obj); }
    if ($('#sum-share')) $('#sum-share').addEventListener('click', () => compartirPaseo(s, record));
    if ($('#sum-detail')) $('#sum-detail').addEventListener('click', () => openWalk(S().walks.find((w) => w.id === String(s.start))));
    if ($('#sum-close')) $('#sum-close').addEventListener('click', closeSheet);
    if ($('#sum-seguir')) $('#sum-seguir').addEventListener('click', seguirPaseo);
    document.querySelectorAll('.sum-cap[data-cid]').forEach((b) => b.addEventListener('click', () => PM.cards.open(b.dataset.cid)));
    if ($('#gps-bat')) $('#gps-bat').addEventListener('click', () => { if (PM.esPlay) avisoBateria(); else abrirBateria(); });
    if (st.painted > 0 || st.captures > 0) { confetti({ n: 100 }); PM.sound.capture(); PM.tacto.media(); }
  }

  // Imagen del paseo para compartir (revisión de interfaz, mejora 10): tu trazo grande, las cifras y el sello de récord. Es la versión
  // rápida del vídeo: una imagen fija, al momento
  async function compartirPaseo(s, record) {
    const st = s.st, color = paintColor(), W0 = 1080, H0 = 1350;
    const cv = document.createElement('canvas'); cv.width = W0; cv.height = H0;
    const x = cv.getContext('2d'), font = PM.fuente;
    const g = x.createLinearGradient(0, 0, 0, H0); g.addColorStop(0, '#0f172a'); g.addColorStop(1, '#1e293b');
    x.fillStyle = g; x.fillRect(0, 0, W0, H0);
    // el trazo
    const segs = []; let cur = [];
    for (const q of s.track || []) { if (!q) { if (cur.length > 1) segs.push(cur); cur = []; } else cur.push(q); }
    if (cur.length > 1) segs.push(cur);
    const all = segs.flat();
    if (all.length > 1) {
      let a = 90, b = -90, l = 180, r = -180;
      all.forEach((q) => { a = Math.min(a, q[0]); b = Math.max(b, q[0]); l = Math.min(l, q[1]); r = Math.max(r, q[1]); });
      const k = Math.cos((a + b) / 2 * Math.PI / 180), sx = Math.max(1e-5, (r - l) * k), sy = Math.max(1e-5, b - a);
      const bx = 90, by = 210, bw = W0 - 180, bh = 720, sc = Math.min(bw / sx, bh / sy);
      const ox = bx + (bw - sx * sc) / 2, oy = by + (bh - sy * sc) / 2;
      const P = (q) => [ox + (q[1] - l) * k * sc, oy + (b - q[0]) * sc];
      x.lineCap = 'round'; x.lineJoin = 'round';
      for (const [w, al] of [[34, 0.18], [12, 1]]) {
        x.strokeStyle = color; x.globalAlpha = al; x.lineWidth = w;
        for (const sg of segs) { x.beginPath(); sg.forEach((q, i) => { const [px, py] = P(q); if (i) x.lineTo(px, py); else x.moveTo(px, py); }); x.stroke(); }
      }
      x.globalAlpha = 1;
      const [fx, fy] = P(all[0]), [lx, ly] = P(all[all.length - 1]);
      x.fillStyle = '#22c55e'; x.beginPath(); x.arc(fx, fy, 16, 0, 7); x.fill();
      x.fillStyle = '#fff'; x.beginPath(); x.arc(lx, ly, 18, 0, 7); x.fill(); x.fillStyle = color; x.beginPath(); x.arc(lx, ly, 11, 0, 7); x.fill();
    }
    x.textAlign = 'center'; x.fillStyle = '#fff';
    x.font = font(900, 72); x.fillText('PintaMapa', W0 / 2, 110);
    x.font = font(500, 34); x.globalAlpha = 0.75;
    x.fillText(new Date(s.start).toLocaleDateString(PM.LOCALE, { weekday: 'long', day: 'numeric', month: 'long' }), W0 / 2, 160); x.globalAlpha = 1;
    if (record) { x.font = font(800, 40); x.fillStyle = '#facc15'; x.fillText('🏅 ' + record, W0 / 2, 985); x.fillStyle = '#fff'; }
    const cifras = [[PM.fmtDist(st.walked), PM.t('caminados')], [PM.fmtDist(st.painted), PM.t('calles nuevas')], [fmtTime(PM.movingMs(s)), PM.t('en movimiento')]];
    cifras.forEach(([v, l], i) => {
      const cx = W0 / 6 + i * W0 / 3;
      x.font = font(900, 64); x.fillText(v, cx, 1110);
      x.font = font(500, 30); x.globalAlpha = 0.7; x.fillText(l, cx, 1156); x.globalAlpha = 1;
    });
    x.fillStyle = color; x.fillRect(0, H0 - 120, W0, 120);
    x.fillStyle = '#fff'; x.font = font(700, 38); x.fillText(PM.t('Pinta tu ciudad andando'), W0 / 2, H0 - 48);
    const dia = new Date(s.start), p2 = (n) => String(n).padStart(2, '0');
    const ok = await PM.compartirImagen(cv.toDataURL('image/png'), `PintaMapa-paseo-${dia.getFullYear()}-${p2(dia.getMonth() + 1)}-${p2(dia.getDate())}`,
      PM.t('He pintado {d} de calles en PintaMapa 🖌️', { d: PM.fmtDist(st.painted || st.walked) }));
    if (!ok) toast('No se pudo compartir la imagen', 'warn');
  }

  // Detalle de un paseo (estadísticas tipo Strava, vídeo y exportar GPX/KML/KMZ…)
  async function openWalk(w) {
    if (!w) return;
    const keys = [...new Set((w.track || []).filter(Boolean).map((q) => W.tileKeyOf(q[0], q[1])))].filter((k) => !(W.tiles[k] && W.tiles[k].loaded));
    if (keys.length && keys.length <= 40) { toast('🗺️ Cargando las calles del recorrido…', 'info', 2000); await W.ensureKeys(keys); }
    const geo = {};
    for (const id in S().painted) { const pc = W.pieces[id]; if (pc) geo[id] = pc.pts; else if (pgeo.has(id)) geo[id] = pgeo.get(id).p; }   // (también lo de zonas no cargadas)
    await PM.need('lib/mp4-muxer.js', 'js/replay.js');
    // lugares conquistados (o vueltos a visitar) durante ESTE paseo: salen en el vídeo con su círculo y confeti
    const fin = w.start + (w.track || []).reduce((m, q) => (q ? Math.max(m, (q[2] || 0) * 1000) : m), w.elapsed || 0) + 60000;   // (sin «...»: con muchísimos puntos rebosaba la pila)
    const caps = Object.values(S().landmarks).filter((r) => r && r.pos && ((r.t >= w.start && r.t <= fin) || (r.last >= w.start && r.last <= fin)))
      .map((r) => ({ pos: r.pos, name: r.name, emoji: r.emoji || '📍', nuevo: r.t >= w.start, must: !!r.must }));
    PM.replay.open(w, { geo, color: paintColor(), player: PM.player && PM.player.name, caps, informe: () => informePaseo(w), guardar: () => PM.state.save() });
  }
  // Tus mejores marcas (arriba de «Mis paseos»): cinco, las que más dicen; cada una abre su paseo
  function marcasHTML() {
    const D = profileData(), st = D.st;
    if (!D.walks.length) return '';
    const pace = (ms, m) => { if (!m || m < 50) return '—'; const sec = Math.round(ms / 1000 / (m / 1000)); return Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0') + ' /km'; };
    const when = (w) => w ? new Date(w.start).toLocaleDateString(PM.LOCALE, { day: 'numeric', month: 'short', year: '2-digit' }) : '';
    const rec = (ic, l, v, w) => `<div class="pf-rec" ${w ? `data-walk="${esc(w.id)}"` : ''}><span>${ic}</span><div><small>${l}</small><b>${v}</b></div><em>${w ? when(w) + ' ›' : ''}</em></div>`;
    const L = D.best((w) => w.st.walked || 0), P = D.best((w) => w.st.painted || 0);
    return `<div class="pf-card"><h5>🥇 Tus mejores marcas</h5>
      ${rec('🥾', 'Paseo más largo', PM.fmtDist(L.st.walked), L)}
      ${rec('🖌️', 'Más calles nuevas en un paseo', PM.fmtDist(P.st.painted), P)}
      ${D.fastest ? rec('⚡', 'Ritmo más rápido', pace(PM.movingMs(D.fastest), D.fastest.st.walked), D.fastest) : ''}
      ${D.bestDay ? rec('📅', 'Mejor día', PM.fmtDist(D.bestDay[1].painted) + ' pintados · ' + new Date(D.bestDay[0] + 'T12:00').toLocaleDateString(PM.LOCALE, { day: 'numeric', month: 'short' })) : ''}
      ${rec('🔥', 'Racha más larga', PM.t(D.maxStreak === 1 ? '1 día' : '{n} días', { n: D.maxStreak }))}</div><h4>📋 Todos tus paseos</h4>`;
  }
  function panelWalks() {
    const ws = (S().walks || []).slice().reverse();
    openSheet('🥾 Mis paseos', marcasHTML() + (ws.length ? ws.map((w, i) => `<div class="mission walk-row" data-i="${i}"><div class="mt">${new Date(w.start).toLocaleString(PM.LOCALE, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}<span>${PM.fmtDist(w.st.walked || 0)} ›</span></div>
      <small>⏱ ${fmtTime(PM.movingMs(w))} · 🖌️ ${PM.t('{n} nuevas', { n: PM.fmtDist(w.st.painted || 0) })} · +${PM.fmtNum(w.st.pts || 0)} pts${w.imported ? ' · ⌚ importado' : ''}</small></div>`).join('')
      : '<p class="muted">Aún no hay paseos de más de 2 minutos.</p>') +
      `<h4>⌚ Paseo grabado con un reloj</h4><p class="muted">¿Saliste solo con el reloj (Garmin, Apple Watch, Wear OS, Polar, Suunto…)? Exporta la actividad como <b>GPX</b> o <b>TCX</b> desde su app y súbela aquí: se pintan sus calles igual que andando con el móvil.</p>
      <button class="btn" id="imp-gpx">📂 Importar GPX / TCX</button><p class="muted" id="imp-msg"></p>`, 'nav-walks');
    document.querySelectorAll('.walk-row').forEach((el) => el.addEventListener('click', () => openWalk(ws[+el.dataset.i])));
    document.querySelectorAll('.pf-rec[data-walk]').forEach((r) => r.addEventListener('click', () => openWalk(S().walks.find((w) => w.id === r.dataset.walk))));
    $('#imp-gpx').addEventListener('click', () => {
      const inp = document.createElement('input'); inp.type = 'file'; inp.accept = '.gpx,.tcx,application/gpx+xml,application/xml,text/xml';
      inp.onchange = () => inp.files[0] && importTrack(inp.files[0]);
      inp.click();
    });
  }
  // Importar un recorrido de reloj: lee los puntos (con hora y altitud), carga sus calles y las pinta siguiendo el trazado
  let importando = false;
  async function importTrack(file) {
    const msg = (t) => { const el = $('#imp-msg'); if (el) el.textContent = t; };
    // con un paseo en marcha (o en pausa) no: lo pintado se sumaba a ESE paseo (metros, tramos, puntos) —informe de Gemini—
    if (session) { msg('⏸ ' + PM.t('Termina el paseo antes de importar un recorrido.')); return; }
    if (importando) return;   // (dos a la vez no: se pintaría todo dos veces)
    importando = true;
    try {
      const xml = new DOMParser().parseFromString(await file.text(), 'application/xml');
      if (xml.getElementsByTagName('parsererror').length) { msg('❌ ' + PM.t('El archivo está dañado o no es un GPX/TCX.')); return; }
      const segs = PM.tramosGPX(xml);
      const pts = [].concat(...segs);
      if (pts.length < 2) { msg('❌ No encuentro puntos de recorrido en el archivo.'); return; }
      // la duración es la del archivo (antes, uno corto se guardaba como de 2 min). Sin horas no es un recorrido hecho, es una
      // ruta planificada: no se pinta. Y de menos de 2 min no se importa, como los paseos cortos
      const horas = pts.map((q) => q.t).filter(isFinite), t0 = horas[0], t1 = horas[horas.length - 1];
      if (!isFinite(t0) || !isFinite(t1) || t1 <= t0) { msg('❌ ' + PM.t('El archivo no trae la hora de cada punto: parece una ruta planificada, no un recorrido hecho. No se importa.')); return; }
      if (t1 - t0 < 120000) { msg('❌ ' + PM.t('El recorrido dura menos de 2 minutos: no se importa (los paseos cortos no se guardan).')); return; }
      if ((S().walks || []).some((w) => w.id === 'gpx' + t0)) { msg('Este recorrido ya estaba importado.'); return; }
      // (el mismo paseo, hecho con el móvil y con el reloj: los kilómetros contaban dos veces —GPS-02—)
      const aLaVez = (S().walks || []).some((w) => { const a = w.start, b = w.end || a + (w.elapsed || 0), m = Math.min(b, t1) - Math.max(a, t0); return m > 0 && m >= 0.5 * Math.min(b - a, t1 - t0); });
      if (aLaVez && !confirm(PM.t('A esa hora ya tienes un paseo guardado. Si importas también este recorrido, los kilómetros contarán dos veces. ¿Importarlo de todas formas?'))) { msg(PM.t('No se ha importado.')); return; }
      msg('⏳ Cargando las calles del recorrido…');
      const keys = [...new Set(pts.map((q) => W.tileKeyOf(q.lat, q.lon)))];
      msg(`⏳ Cargando calles (${keys.length} zona${keys.length > 1 ? 's' : ''})…`);
      await W.ensureKeys(keys);
      // (y otra vez tras cargar las calles: si mientras tanto empezaste un paseo, no se mezcla con él —Gemini (2)—)
      if (session) { msg('⏸ ' + PM.t('Termina el paseo antes de importar un recorrido.')); return; }
      msg('🖌️ Pintando…');
      const st = { walked: 0, painted: 0, pts: 0, pieces: 0, captures: 0, bestCombo: 0, conquests: 0, repassed: 0 };
      const before = { m: S().stats.paintedM, xp: S().xp };
      const track = [];
      // cada tramo del archivo por separado: entre uno y otro no se pinta ni se suma nada, y el recorrido guarda el corte.
      // Con las mismas reglas que al andar (informe de Gemini, 20-nov-2026): lo hecho a más de 20 km/h (coche, tren, bici
      // rápida) no pinta ni suma, y queda como corte; la velocidad se mide en ventanas de 20 s, como mínimo, para que el
      // temblor del GPS de una lectura a otra no cuente como ir rápido. Y en calma: sin salpicaduras ni combo
      let enVehiculo = 0;
      enRepaso = true;
      cortarUnion();
      let epImp = null;
      const cerrarImp = () => { if (epImp) { pintarEmparejado(epImp.vaciar()); epImp = null; } };
      try { G.enCalma(() => segs.forEach((seg, si) => {
        cerrarImp();
        cortarUnion();
        if (si && track.length && track[track.length - 1] !== null) track.push(null);
        let last = null, j = 0;
        const cum = [0];
        for (let i = 1; i < seg.length; i++) cum.push(cum[i - 1] + PM.geo.dist([seg[i - 1].lat, seg[i - 1].lon], [seg[i].lat, seg[i].lon]));
        for (let i = 0; i < seg.length; i++) {
          const q = [seg[i].lat, seg[i].lon];
          let rapido = false;
          if (i && isFinite(seg[i].t)) {
            while (j < i - 1 && isFinite(seg[j + 1].t) && seg[i].t - seg[j + 1].t >= 20000) j++;
            const dt = isFinite(seg[j].t) ? (seg[i].t - seg[j].t) / 1000 : 0;
            if (dt >= 10) rapido = (cum[i] - cum[j]) / dt > MAX_SPEED;
            else rapido = cum[i] - cum[j] > 60;   // (en los primeros segundos: solo un salto claro, más de 60 m)
            // y el propio tramo, si sus dos lecturas están separadas lo bastante para que el temblor no cuente: al subir al coche, la
            // media de 20 s aún incluye lo andado y se pintaban los primeros cientos de metros
            const dti = isFinite(seg[i - 1].t) ? (seg[i].t - seg[i - 1].t) / 1000 : 0;
            if (dti >= 3 && (cum[i] - cum[i - 1]) / dti > MAX_SPEED * 1.5) rapido = true;
          }
          if (i) {
            const a = [seg[i - 1].lat, seg[i - 1].lon], d = PM.geo.dist(a, q);
            if (rapido) { cerrarImp(); enVehiculo += d; cortarUnion(); if (track.length && track[track.length - 1] !== null) track.push(null); last = null; continue; }
            if (d >= 400) cerrarImp();
            if (d >= 400 && track.length && track[track.length - 1] !== null) { cortarUnion(); track.push(null); last = null; }   // (salto sin puntos: corte, no una línea recta)
            if (d < 400) {
              const n = Math.ceil(d / 4), hd = [q[0] - a[0], (q[1] - a[1]) * Math.cos(q[0] * Math.PI / 180)];
              if (usarEmparejador()) { if (!epImp) { epImp = nuevoEmparejador(); epImp.leer(a, null); } pintarEmparejado(epImp.leer(q, hd)); }
              else for (let k = 1; k <= n; k++) paintAround(PM.geo.lerp(a, q, k / n), hd);
              st.walked += d;
            }
          }
          if (!last || PM.geo.dist(last, q) >= 8 || i === seg.length - 1) {
            const p = [+q[0].toFixed(6), +q[1].toFixed(6), Math.round(((isFinite(seg[i].t) ? seg[i].t : t0) - t0) / 1000)];
            if (isFinite(seg[i].e)) p.push(Math.round(seg[i].e * 10) / 10);
            track.push(p); last = q;
          }
        }
      }), cerrarImp()); } finally { cortarUnion(); enRepaso = false; }
      if (track.length && track[track.length - 1] === null) track.pop();
      st.painted = S().stats.paintedM - before.m; st.pts = S().xp - before.xp;
      // Solo un recorrido grabado HOY cuenta para las misiones diarias de caminar; uno antiguo suma a tu total de km sin tocar hoy
      if (new Date(t0).toDateString() === new Date().toDateString()) G.addWalk(st.walked);
      else S().stats.walkedM = (S().stats.walkedM || 0) + st.walked;
      S().walks.push({ id: 'gpx' + t0, start: t0, elapsed: t1 - t0, st, track, imported: true });
      S().walks.sort((x, y) => x.start - y.start);
      PM.state.save(); flushPaint();
      msg(`✅ Importado: ${PM.fmtDist(st.walked)} recorridos · ${PM.fmtDist(st.painted)} de calles nuevas pintadas.` +
        (enVehiculo > 100 ? ' ' + PM.t('{d} a más de 20 km/h (en vehículo): no se pintan.', { d: PM.fmtDist(enVehiculo) }) : ''));
      PM.sync.auto();
    } catch (e) { msg('❌ No se pudo leer el archivo: ' + (e.message || e)); } finally { importando = false; }
  }

  // Al volver de segundo plano: recolocar cámara y redibujar lo pintado mientras estaba oculta
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      showAt(pos, false);
      flushPaint(); updateSessionInfo(); wakeLoop();
      if (mode === 'gps') {
        // el servicio pudo morir en el bolsillo. Con diario GPS no se reinicia aquí a ciegas: el otro aviso de «vuelve a verse»
        // recupera primero lo apuntado y SOLO si sigue sin haber lecturas recientes pregunta la posición (gpsDespierto). Antes
        // este reinicio llegaba primero: el GPS sano se reiniciaba cada vez que sacabas el móvil y gpsDespierto no llegaba nunca
        // a mirar (informe de Gemini, 20-nov-2026)
        if (gpsWanted()) { if (!gpsWatch || (Date.now() - lastFixT > 20000 && !(session && !session.paused && hayDiarioGps()))) startGPS(); }
        else locateOnce();                                                               // sin paseo: una lectura para recolocarte
      }
      // (la zona de donde estás, no null: quieto no llega otra lectura y el rótulo se quedaba en «Cargando calles…»)
      curTile = W.tileKeyOf(pos[0], pos[1]); W.ensureAround(pos[0], pos[1]);
    }
  });

  function paceOf(kmh) {
    if (kmh < 0.8) return { icon: '🧍', name: 'parado' };
    for (const p of PACES) if (kmh <= p.max) return p;
    return PACES[PACES.length - 1];
  }
  function updateSpeedBadge() {
    const kmh = speed * 3.6;
    const el = $('#speed');
    const pc = paceOf(kmh);
    el.textContent = tooFast ? `🚗 ${kmh.toFixed(0)} km/h ¡muy rápido!`
      : (turbo && mode === 'sim' ? `🚀 ${kmh.toFixed(0)} km/h` : `${pc.icon} ${PM.dec(kmh, 1)} km/h`);
    el.title = tooFast ? 'Demasiado rápido: la pintura no se pega' : pc.name;
    el.classList.toggle('bad', tooFast);
  }

  // ---------------- HUD ----------------
  let hudB = { p: null, b: null, dirty: true };
  // el marcador solo toca la pantalla si algo cambió (reescribirlo 4 veces por segundo obliga al móvil a recolocar
  // toda la interfaz y el mapa da tirones al arrastrarlo)
  const hudCache = new Map();
  const hudSet = (key, el, fn, v) => { if (hudCache.get(key) === v) return; hudCache.set(key, v); fn(typeof el === 'string' ? $(el) : el, v); };
  const setT = (sel, v) => hudSet('t' + sel, sel, (e, x) => { e.textContent = x; }, String(v));
  const setW = (sel, v) => hudSet('w' + sel, sel, (e, x) => { e.style.width = x; }, String(v));
  // los porcentajes recorren todos los tramos del barrio y todas las zonas: solo si has pintado algo, cambias de sitio o pasa 1 s
  let hudV = null;
  let hudCiu = {};
  function hudPct(id, B, city) {
    const m = S().stats.paintedM, now = Date.now();
    if (!hudV || hudV.id !== id || hudV.city !== city || hudV.m !== m || now - hudV.t > 1000) hudV = { id, city, m, t: now, pr: B ? G.barrioProgress(id) : 0, cp: city ? G.cityProgress(city) : null };
    return hudV;
  }
  // Botón redondo con la medalla del barrio donde estás (junto al GPS, los lugares y la brújula): el metal de tu rango y un
  // anillo con lo que falta para el siguiente; sin conquistar, la medalla apagada y el anillo hacia el 60 %. Toca: su ficha
  function medallaBtn(id, pr) {
    const el = $('#btn-medalla'); if (!el) return;
    const conq = !!(id && S().conqueredB[id]), rk = conq ? rankOf(id) : -1;
    const meta = conq ? (RANKS[rk + 1] ? RANKS[rk + 1].min : 1) : PM.CONQ.barrio, base = conq ? RANKS[rk].min : 0;
    const k = pr == null ? 0 : Math.max(0, Math.min(1, (pr - (conq ? base : 0)) / Math.max(0.001, meta - (conq ? base : 0))));
    const key = (id || '-') + '|' + rk + '|' + Math.round(k * 50);
    if (el.dataset.k === key) return;
    el.dataset.k = key;
    el.classList.toggle('show', !!id);
    el.className = el.className.replace(/\brk-?\d\b/g, '').trim() + ' rk' + (conq ? rk : '-1');
    // (sin conquistar —2-dic-2026—: el % del barrio en tu color, no una medalla gris que parecía un botón apagado)
    const pct = pr == null ? '' : Math.floor(pr * 100) + '%';
    el.querySelector('.md-ic').textContent = conq ? RANKS[rk].ic : pct || '…';
    el.querySelector('.md-pr').style.strokeDashoffset = String(122.5 * (1 - (conq && rk === 3 ? 1 : k)));
    el.setAttribute('aria-label', conq ? PM.t('Tu medalla en este barrio') + ': ' + RANKS[rk].name : PM.t('Barrio sin conquistar') + (pct ? ': ' + pct : ''));
  }
  // el nombre de la ciudad en corto para la cabecera: «Cornellà de Llobregat» → «Cornellà», «L'Hospitalet de Llobregat» →
  // «L'Hospitalet» (el nombre entero, en el título). Solo se corta un nombre largo y por un «de / del / d'»
  function ciudadCorta(c) {
    c = String(c || '');
    if (c.length <= 14) return c;
    const m = /^(.{3,}?)\s+(?:(?:de|del|de la|de los|de las)\s|d['’])\S/i.exec(c);   // (no corta «Sant Joan Despí»)
    return m ? m[1] : c;
  }
  function updateHUD() {
    if (document.hidden) return;   // pantalla apagada: nada que pintar (antes, 4 veces por segundo en el bolsillo)
    const lp = G.levelProgress();
    setT('#lvl', lp.short); hudSet('lvlc', '#lvl', (e, x) => { e.title = 'Nivel ' + lp.label; e.style.color = x; }, lp.tier ? lp.tier.color : '');
    // (el nivel con su anillo de avance —2-dic-2026—, del color de su estrato; y las medallas bajo la barra del barrio, solo en
    // los 5 primeros paseos, para que se entienda qué son las tres rayitas)
    hudSet('lvlr', '#hud .lvl', (e, x) => { const [p, c] = x.split('|'); e.style.setProperty('--lp', p); if (c) e.style.setProperty('--lc', c); else e.style.removeProperty('--lc'); },
      (lp.max ? 100 : Math.round(lp.pct * 100)) + '|' + (lp.tier ? lp.tier.color : ''));
    hudSet('novato', '#hud', (e, x) => e.classList.toggle('novato', x), (S().walks || []).length < 5);
    setW('#xpbar i', (lp.pct * 100).toFixed(1) + '%');
    setT('#xptext', `${PM.fmtNum(S().xp)} pts · v${PM.VERSION.app}`);
    const t = W.tiles[curTile];
    if (t && (t.loaded || t.partial) && (!hudB.p || hudB.dirty || PM.geo.dist(hudB.p, pos) > 8)) hudB = { p: pos.slice(), b: W.barrioAt(pos), dirty: false };
    const bq = t && (t.loaded || t.partial) ? hudB.b : null;
    const B = bq && W.barrios[bq.id];
    if (t && (t.loaded || t.partial)) {
      if (bq && bq.id !== curBarrio) { curBarrio = bq.id; ensureBT = 0; renderBarrios(); }
      const done = B && W.barrioComplete(bq.id);
      // sus zonas se piden al entrar y, mientras falte alguna, cada 15 s: si al entrar aún no había llegado el contorno del
      // barrio, la petición no hacía nada y el % se quedaba en «calculando…» hasta cambiar de barrio
      if (bq && !done && Date.now() - ensureBT > 15000) { ensureBT = Date.now(); W.ensureBarrio(bq.id); }
      const grande = B && !done && W.barrioGrande && W.barrioGrande(bq.id);
      // la ciudad del punto donde estás (con su contorno), como en la carta y en el álbum: por la celda de 1 km, junto a un límite salía la
      // vecina —barrio Montesa, de Esplugues, con «Cornellà» debajo (23-dic-2026)—. Cada 8 m o cada 5 s (el contorno puede llegar después)
      if (!hudCiu.p || hudCiu.k !== t.city || Date.now() - hudCiu.t > 5000 || PM.geo.dist(hudCiu.p, pos) > 8) hudCiu = { p: pos.slice(), k: t.city, t: Date.now(), c: W.cityAt(pos) || t.city };
      const ciudad = hudCiu.c;
      const { pr, cp } = hudPct(bq && bq.id, B, ciudad);
      if (bq && B && S().conqueredB[bq.id]) checkRank(bq.id, pr, B);
      if (bq && B && done) checkBarrioNear(bq.id, pr, B);
      setT('#barrio-name', (bq && S().conqueredB[bq.id] ? RANKS[rankOf(bq.id)].ic + ' ' : '') + ((B && B.name) || (bq && bq.name) || t.name || 'Barrio sin explorar'));
      setT('#barrio-pct', !B ? '' : grande ? 'barrio enorme' : !done ? 'calculando…' : B.total ? PM.dec(pr * 100, 1) + ' %' : 'sin calles');
      medallaBtn(bq && B ? bq.id : null, done && B && B.total ? pr : null);
      setW('#barrio-bar i', (pr * 100).toFixed(1) + '%');
      // (rediseño 7-dic-2026, «a X m»: pintando, si la siguiente medalla del barrio está a menos de 2 km de calles, la línea de la ciudad
      // dice cuánto falta. La meta a la vista es lo que más engancha)
      const meta = session && !session.paused && done && B && B.total && bq ? metaBarrio(bq.id, pr) : null;
      const falta = meta ? Math.max(0, (meta.min - pr) * B.total) : 0;
      if (meta && falta > 0 && falta <= 2000) {
        setT('#city', PM.t('Te faltan {m} para {r}', { m: PM.fmtDist(Math.ceil(falta / 10) * 10), r: meta.ic }));
        hudSet('cityT', '#city', (e, x) => { e.title = x; }, PM.t('Te faltan {m} para {r}', { m: PM.fmtDist(Math.ceil(falta / 10) * 10), r: PM.t(meta.name) }));
        document.getElementById('city').classList.add('meta');
      } else if (ciudad) {
        document.getElementById('city').classList.remove('meta');
        if (begun) albumPisado(t);
        // (en corto, con el dato a la vista: «🏙️ Cornellà · 0,4 %»; antes «Cornellà de Llobregat · 0,…» se cortaba justo en el
        // número. El nombre entero y los km de calles, en el título)
        // (de una ciudad que solo asoma en esta celda aún no hay medida: solo su nombre)
        setT('#city', `${S().citiesWon[ciudad] ? '👑 ' : '🏙️ '}${ciudadCorta(ciudad)}` + (cp.real ? ` · ${PM.dec(cp.pct * 100, cp.pct < 0.01 ? 2 : 1)} %` : ciudad === t.city ? ' · ' + PM.t('midiendo…') : ''));
        hudSet('cityT', '#city', (e, x) => { e.title = x; }, `${ciudad}${cp.real ? ` · ${PM.dec(cp.pct * 100, 2)} % de ${PM.fmtDist(cp.total)} de calles` : ''}`);
      } else { document.getElementById('city').classList.remove('meta'); setT('#city', '🏙️ Localizando ciudad…'); }
    } else {
      setT('#barrio-name', 'Cargando calles…');
      setT('#barrio-pct', '');
      setW('#barrio-bar i', '0%');
    }
    // combo (rediseño 7-dic-2026): ya no es una caja aparte con «COMBO 5» en mayúsculas, sino un anillo de color alrededor de ti que
    // se vacía como una mecha (si se acaba, se pierde el combo) y el multiplicador en una chapita. Más vivo cuanto más alto
    const c = G.combo;
    const pl = playerEl.querySelector('.player');
    const enCombo = c >= 3 && !!session;
    if (pl.classList.contains('combo') !== enCombo) pl.classList.toggle('combo', enCombo);
    if (enCombo) {
      const mult = G.comboMult(), tier = mult >= 2.75 ? 'cb-5' : mult >= 2 ? 'cb-4' : mult >= 1.5 ? 'cb-3' : 'cb-2';
      if (!pl.classList.contains(tier)) { pl.classList.remove('cb-2', 'cb-3', 'cb-4', 'cb-5'); pl.classList.add(tier); }
      const mTxt = '×' + mult.toFixed(2).replace(/\.?0+$/, '');
      const bEl = pl.querySelector('.cmult');
      if (bEl.textContent !== mTxt) { bEl.textContent = mTxt; pl.classList.remove('cpop'); void pl.offsetWidth; pl.classList.add('cpop'); }
      bEl.title = PM.t('Combo {n}', { n: c });
      pl.classList.toggle('cmx', mult > 1);   // (la chapita, solo cuando ya multiplica: «×1» no dice nada)
      const left = G.comboLeftMs ? Math.max(0, Math.min(1, G.comboLeftMs() / 12000)) : 1;
      const fz = pl.querySelector('.cring .cf'); if (fz) fz.style.strokeDashoffset = (100 - left * 100).toFixed(1);
    }
    if (Object.keys(dwells).length && session && !session.paused) showDwell(Date.now());
  }
  setInterval(updateHUD, 250);

  // ---------------- Notificaciones y efectos ----------------
  // Un aviso a la vez (v0.9): antes se apilaban hasta tres y tapaban medio mapa. Los demás esperan su turno (como mucho 3 en
  // cola: sobra el más antiguo que no sea importante) y, si hay cola, el que se ve dura menos
  // UNA SOLA VOZ para los avisos (mejora de interfaz 7, 2-dic-2026):
  //  · una cola con prioridades: problemas (4) > tesoros (3) > logros, colecciones y estado del paseo (2) > lo demás (1) > combos (0).
  //    Las celebraciones grandes (capturas, conquistas) ya van aparte y por delante: mientras se ven, la cola espera
  //  · nunca dos a la vez; los de prioridad 2 que se juntan en la cola salen en uno solo («✨ 3 novedades»)
  //  · andando con la pantalla encendida, lo menor (prioridad 0 y 1) no interrumpe: lo de prioridad 1 se guarda para el resumen del
  //    paseo («Mientras paseabas») y los combos ya se ven en su marcador. Lo que responde a un toque tuyo sale siempre
  const colaToasts = [];   // { el, ms, prio, items }
  let toastVivo = null;
  var avisosPaseo = [], ultimoToque = 0;
  document.addEventListener('pointerdown', () => { ultimoToque = Date.now(); }, true);
  const prioAviso = (kind, html) => (kind === 'warn' || kind === 'bad' ? 4 : /^🎁/.test(html) ? 3 : kind === 'gold' || /^(⏳|📡|🔎|🧩|🛡️)/.test(html) ? 2 : kind === 'combo' ? 0 : 1);
  function toast(html, kind = 'ok', ms = 2600) {
    const el = document.createElement('div');
    el.className = 'toast ' + kind;
    el.innerHTML = html;
    const prio = prioAviso(kind, String(html));
    if (session && !session.paused && prio <= 1 && !document.hidden && Date.now() - ultimoToque > 2500) {
      if (prio === 1) { avisosPaseo.push(String(html)); if (avisosPaseo.length > 30) avisosPaseo.shift(); }
      return el;
    }
    // (logros, colecciones, marcos… que coinciden en la cola: uno solo con la lista)
    const junto = prio === 2 && colaToasts.find((x) => x.prio === 2);
    if (junto) {
      junto.items.push(String(html));
      junto.el.className = 'toast gold varios';
      junto.el.innerHTML = `✨ <b>${PM.t('{n} novedades', { n: junto.items.length })}</b><span class="t-lista">${junto.items.map((h) => `<span>${h}</span>`).join('')}</span>`;
      junto.ms = Math.min(8000, 2600 + junto.items.length * 1300);
      return junto.el;
    }
    const item = { el, ms, prio, items: [String(html)] };
    let i = colaToasts.length; while (i > 0 && colaToasts[i - 1].prio < prio) i--;
    colaToasts.splice(i, 0, item);
    if (colaToasts.length > 3) colaToasts.pop();   // (sobra el de menos prioridad)
    if (!toastVivo) siguienteToast();
    return el;
  }
  function siguienteToast() {
    // (mientras se ve una celebración, una carta o el sobre, la cola espera: nunca dos cosas a la vez)
    const ocupado = $('#celebrate').classList.contains('show') || document.getElementById('sobre') || ($('#tcg-view') && $('#tcg-view').classList.contains('show'));
    if (ocupado && colaToasts.length) { toastVivo = 'espera'; setTimeout(siguienteToast, 700); return; }
    const nx = colaToasts.shift();
    if (!nx) { toastVivo = null; return; }
    const { el, ms } = nx, t = colaToasts.length ? Math.min(ms, 1800) : ms;
    toastVivo = el; $('#toasts').appendChild(el);
    setTimeout(() => el.classList.add('out'), t);
    setTimeout(() => { el.remove(); siguienteToast(); }, t + 400);
  }

  // (rediseño 7-dic-2026: los puntos de varias calles seguidas ya no salen en «+10» que se pisan; uno solo, encima de ti, que va
  // sumando mientras sigas pintando y sube cuando paras)
  let flSuma = null;
  function floatText(txt, cls = '') {
    const pt = map.project(ll(pos));
    const n = /^\+\d+$/.test(txt) ? +txt.slice(1) : null;
    if (n != null && flSuma && flSuma.cls === cls && performance.now() - flSuma.t < 700 && flSuma.el.isConnected) {
      flSuma.n += n; flSuma.t = performance.now();
      flSuma.el.textContent = '+' + flSuma.n;
      flSuma.el.style.left = pt.x + 'px'; flSuma.el.style.top = pt.y - 34 + 'px';
      flSuma.el.style.animation = 'none'; void flSuma.el.offsetWidth; flSuma.el.style.animation = '';   // (vuelve a subir desde abajo)
      clearTimeout(flSuma.k); const e0 = flSuma.el; flSuma.k = setTimeout(() => e0.remove(), 1000);
      return;
    }
    const el = document.createElement('div');
    el.className = 'float ' + cls;
    el.textContent = txt;
    el.style.left = pt.x + 'px';
    el.style.top = pt.y - 34 + 'px';
    $('#fx').appendChild(el);
    const k = setTimeout(() => el.remove(), 1000);
    flSuma = n != null ? { el, n, cls, t: performance.now(), k } : null;
  }

  function splat() {
    const pt = map.project(ll(pos));
    for (let i = 0; i < 5; i++) {
      const d = document.createElement('div');
      d.className = 'drop';
      const a = Math.random() * Math.PI * 2, r = 18 + Math.random() * 26;
      d.style.left = pt.x + 'px'; d.style.top = pt.y + 'px';
      d.style.setProperty('--dx', Math.cos(a) * r + 'px');
      d.style.setProperty('--dy', Math.sin(a) * r + 'px');
      $('#fx').appendChild(d);
      setTimeout(() => d.remove(), 600);
    }
  }

  // la partida no se pudo escribir en el móvil (sin espacio…): se avisa (se sigue reintentando sola)
  window.addEventListener('pm-save-error', (e) => toast('⚠️ ' + PM.t(e.detail === 'rota' ? 'Tu partida antigua no se podía leer y no hay sitio para apartarla: no se guarda nada encima hasta que liberes espacio en el móvil.' : 'No se pudo guardar la partida en el móvil (¿sin espacio?). Libera espacio o haz una copia de seguridad.'), 'warn', 8000));
  window.addEventListener('pm-rota-apartada', () => toast('✅ ' + PM.t('Tu partida antigua ya está apartada: se vuelve a guardar con normalidad.'), 'ok'));
  window.addEventListener('pm-save-ok', () => toast('✅ ' + PM.t('Partida guardada de nuevo'), 'ok'));
  // Fiesta de nivel (cada 10 niveles) o de rango (Bronce, Plata…): se carga fiesta.js al momento. Con el móvil guardado
  // espera a que vuelvas a verlo (si no, te la perderías)
  let fiestaPend = null;
  function fiesta(h, colores) {
    if (document.hidden) { if (!fiestaPend || h.tipo === 'rango' || fiestaPend.h.tipo !== 'rango') fiestaPend = { h, colores }; return; }
    const s = S();
    PM.need('js/fiesta.js').then(() => PM.fiesta.mostrar(h, { nombre: PM.player ? PM.player.name : '', km: (s.stats || {}).paintedM || 0, lugares: Object.keys(s.landmarks || {}).length,
      barrios: Object.keys(s.conqueredB || {}).length, colores: colores || [], enPaseo: !!(session && !session.paused) })).catch(() => toast('⭐ ¡' + PM.levelName(h.nivel).label + '!', 'gold'));
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden && fiestaPend) { const p = fiestaPend; fiestaPend = null; setTimeout(() => fiesta(p.h, p.colores), 600); } });
  const celebrateQ = [];
  let celebrateT = null;
  function showCelebrateNow(item) {
    const o = $('#celebrate');
    o.querySelector('.emoji').textContent = item.emoji;
    o.querySelector('h2').textContent = item.title;
    o.querySelector('p').textContent = item.sub;
    // (conquista y rango de barrio: el gran momento. Sello con la medalla que cae, el nombre del barrio en grande y el mapa a la vista
    // por arriba, con tu barrio encuadrado y lleno de tu color —conquestFX—. Rediseño del 7-dic-2026)
    o.classList.toggle('conq', !!item.conq);
    o.querySelector('.kick').textContent = item.conq ? item.conq.kick : '';
    if (item.conq) o.style.setProperty('--cq', item.conq.col || paintColor());
    o.classList.add('show');
    confetti(item.conq ? { n: 220 } : {});
    if (item.sound && PM.sound && PM.sound[item.sound]) PM.sound[item.sound]();
    else PM.sound.fanfare();
    PM.tacto.fuerte();
  }
  function closeCelebrate() {
    const o = $('#celebrate');
    if (o.classList.contains('conq') && fxVuelta) { fxVuelta = false; setTimeout(recenter, 300); }
    o.classList.remove('show');
    clearTimeout(celebrateT); celebrateT = null;
    if (celebrateQ.length) celebrateT = setTimeout(() => { celebrateT = null; const nx = celebrateQ.shift(); if (nx) showCelebrateNow(nx); }, 220);
  }
  // colección temática completa: la fiesta espera a que se cierre la carta (y el sobre) para no taparla
  function celebrarTema(x, intentos = 0) {
    const ocupado = document.getElementById('sobre') || ($('#tcg-view') && $('#tcg-view').classList.contains('show')) || cardQueue.length;
    if (ocupado && intentos < 120) { setTimeout(() => celebrarTema(x, intentos + 1), 1000); return; }
    celebrate(`${x.icon} ${PM.t('¡Colección completa!')}`, `${x.nombre}: ${x.total}/${x.total} · +${PM.fmtNum(x.pts)}`, x.icon);
    if (!document.hidden) { confetti(); PM.sound.fanfare(); }
    PM.tacto.fuerte();
  }
  function celebrate(title, sub, emoji, opts) {
    const o = $('#celebrate');
    const item = { title, sub, emoji, sound: opts && opts.sound, conq: opts && opts.conq };
    if (o.classList.contains('show') || celebrateT) { celebrateQ.push(item); return; }
    showCelebrateNow(item);
  }
  $('#celebrate').addEventListener('click', closeCelebrate);

  // confeti: estallido desde el centro (logros) o lluvia por toda la pantalla desde arriba (combos)
  let confettiRun = 0;
  function confetti(o = {}) {
    if (fwRaf) { cancelAnimationFrame(fwRaf); fwRaf = 0; }   // (evita solaparse con los fuegos de conquestFX)
    const run = ++confettiRun;
    if (reduceMotion) return;
    const cv = $('#confetti'), ctx = cv.getContext('2d'), dpr = Math.min(2, devicePixelRatio || 1);
    const W0 = innerWidth, H0 = innerHeight;
    cv.width = W0 * dpr; cv.height = H0 * dpr; cv.style.width = W0 + 'px'; cv.style.height = H0 + 'px';
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const cols = [paintColor(), '#22d3ee', '#facc15', '#a3e635', '#ffffff', '#a855f7'];
    const parts = Array.from({ length: o.n || 160 }, () => (o.lluvia
      ? { x: Math.random() * W0, y: -20 - Math.random() * H0 * 0.5, vx: (Math.random() - 0.5) * 3, vy: 2 + Math.random() * 4,
        s: 5 + Math.random() * 6, c: cols[Math.floor(Math.random() * cols.length)], r: Math.random() * 6, g: 0.12 }
      : { x: W0 / 2, y: H0 / 2, vx: (Math.random() - 0.5) * 14, vy: -Math.random() * 14 - 4,
        s: 4 + Math.random() * 6, c: cols[Math.floor(Math.random() * cols.length)], r: Math.random() * 6, g: 0.35 }));
    // (en tiempo real: igual de rápido en una pantalla de 60 Hz que en una de 120 Hz)
    const t0 = performance.now(), dur = o.lluvia ? 2600 : 2200;
    let last = t0, f = 0;
    (function frame(now = performance.now()) {
      if (run !== confettiRun) return;   // (otro confeti más nuevo toma el relevo)
      const k = Math.min(3, (now - last) / 16.7); last = now; f += k;
      ctx.clearRect(0, 0, W0, H0);
      parts.forEach((p) => {
        p.vy += p.g * k; p.x += (p.vx + (o.lluvia ? Math.sin((f + p.r * 10) / 12) * 0.8 : 0)) * k; p.y += p.vy * k; p.r += 0.1 * k;
        ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.r); ctx.fillStyle = p.c;
        ctx.fillRect(-p.s / 2, -p.s / 2, p.s, p.s * 0.6); ctx.restore();
      });
      if (now - t0 < dur) requestAnimationFrame(frame); else ctx.clearRect(0, 0, W0, H0);
    })();
  }

  // ---------------- Eventos del juego ----------------
  let splatThrottle = 0, achQueue = [], achTimer = null;
  const cardQueue = [];
  function showNextCard() {
    if (document.hidden) return;
    const v = document.getElementById('tcg-view');
    if (!cardQueue.length || (v && v.classList.contains('show')) || document.getElementById('sobre')) return;   // (ni con un sobre abriéndose)
    const [id, pts] = cardQueue.shift();
    PM.cards.open(id, { isNew: true, pts });
  }
  setInterval(showNextCard, 600);
  let heatToastT = 0;
  G.on((ev, d) => {
    if (ev === 'xp' && session) { session.st.pts += d.n; persistSession(); }
    switch (ev) {
      case 'repass': {
        if ([2, 4, 7].includes(d.n)) {
          paintedDirty = true;   // cambia de intensidad: redibujar
          if (!enRepaso && !document.hidden) {
            const nv = d.n === 2 ? 1 : d.n === 4 ? 2 : 3;
            floatText('🔥 Nv.' + nv, 'gold');
            if (PM.sound && PM.sound.heat) PM.sound.heat();
            if (Date.now() - heatToastT > 45000) { heatToastT = Date.now(); toast(`🔥 Calle habitual subida a nivel ${nv}`, 'combo', 2400); }
          }
        }
        if (session) { session.st.repassed = (session.st.repassed || 0) + d.piece.len; }
        break;
      }
      case 'painted': {
        paintedF.push(lineF(d.piece.pts, { h: 0 })); paintedAdd = true;   // solo el tramo nuevo (y sus uniones con lo ya pintado)
        for (const j of W.joinsOf(d.piece, (id) => !!S().painted[id])) paintedF.push(lineF(j, { h: 0 }));
        geoAdd(d.piece);
        if (session) anotarPintado(d.piece, d.gemela);
        barriosPorVer = true;   // (verBarrios)
        if (session && session.bPint && d.piece.barrio && !d.piece.trail) session.bPint[d.piece.barrio] = (session.bPint[d.piece.barrio] || 0) + d.piece.len;
        if (session) { session.st.painted += d.piece.len; session.st.pieces++; session.st.bestCombo = Math.max(session.st.bestCombo, d.combo); }
        const now = performance.now();
        if (enRepaso || d.gemela) break;   // (el repaso del final y la otra mitad de la calle pintan en silencio: ni salpicaduras ni avisos de combo)
        if (!document.hidden) trazoFresco(d.piece.pts);
        if (!document.hidden && now - splatThrottle > 120) {
          splatThrottle = now;
          floatText('+' + Math.round(d.pts), d.aura ? 'aura' : '');
          splat();
          PM.sound.splat(d.combo);
        }
        PM.tacto.ligera();   // (una calle nueva: un clic en la mano)
        // combo: cada vez que sube el multiplicador (cada 10 calles nuevas seguidas, hasta ×3) y luego cada 50,
        // lluvia de confeti, sonido y vibración (solo con la pantalla encendida: en el bolsillo, nada que gastar)
        if (d.combo % 10 === 0 && (d.combo <= 80 || d.combo % 50 === 0)) {
          toast(`🔥 ¡Combo ${d.combo}! Pintura ×${d.mult.toFixed(2).replace(/\.?0+$/, '')} · sigue pintando calles nuevas`, 'combo');
          PM.tacto.media();
          if (!document.hidden) { confetti({ lluvia: true, n: Math.min(220, 70 + d.combo * 2) }); PM.sound.combo(d.combo); }
        }
        break;
      }
      case 'captured': {
        const lm = d.lm;
        if (session && d.first) session.st.captures++;
        if (huntTarget && ((huntTarget.id && huntTarget.id === lm.id) || (huntTarget.pos && lm.pos && PM.geo.dist(lm.pos, huntTarget.pos) < 35))) { huntTarget = null; updateRadar(); }
        placeLandmark(lm); flushLandmarks();
        if (d.first) {
          cardQueue.push([lm.id, d.pts]); showNextCard();   // varias capturas a la vez: una carta detrás de otra
          PM.sound.capture(); PM.tacto.media();
          if (d.shiny) { setTimeout(() => { confetti(); PM.sound.fanfare(); PM.tacto.fuerte(); }, 400); }
          // colecciones temáticas de la ciudad (temas.js): se recalculan ya —la carta nueva dice cómo va la suya— y, si se completa
          // alguna, premio y fiesta cuando acabe de enseñarse la carta
          if (PM.temas) PM.temas.trasCaptura(S().landmarks[lm.id]).then((nuevos) => { for (const x of nuevos) { G.addXP(x.pts, 'set'); celebrarTema(x); } if (nuevos.length) PM.state.save(); }).catch(() => {});
        } else toast(`${lm.emoji} Has vuelto a <b>${PM.esc(lm.name)}</b> · +${d.pts}`, 'ok');
        break;
      }
      case 'conquered':
        if (session) session.st.conquests++;
        refreshFlag(d.key);
        (S().barrioRank = S().barrioRank || {})[d.key] = 0; PM.state.save();
        conquestFX(d.key);
        setTimeout(() => celebrate(d.name || PM.t('Este barrio'), 'Has pintado el 60 % de sus calles. Rango Bronce. +2000 · Plata al 80 %, Oro al 90 %', '🥉', { conq: { kick: '¡Barrio conquistado!', col: PM.RANKS[0].color } }), 1900);
        break;
      case 'perfect':
        toast(`💯 ¡${PM.esc(d.name)} pintado al 100 %! +1000`, 'gold', 4000);
        break;
      case 'cityWon':
        celebrate('¡CIUDAD CONQUISTADA! 🥉', `Has pintado el 70 % de las calles de ${d.city}. Rango Bronce. +25000 · Plata al 80 %, Oro al 90 %`, '👑');
        break;
      case 'cityRank':
        celebrate(`¡${d.city}: ciudad de ${PM.RANKS[d.rank].name}! ${PM.RANKS[d.rank].ic}`, `Has pintado el ${d.rank === 1 ? 80 : 90} % de sus calles. +${d.pts || (d.rank === 1 ? 10000 : 15000)}`, PM.RANKS[d.rank].ic);
        break;
      case 'levelup': {
        // cada 10 niveles y al cambiar de rango: fiesta a pantalla completa (fiesta.js); el resto, el aviso de siempre
        const h = PM.hitoNivel(d.from != null ? d.from : d.level - 1, d.level);
        if (h) { fiesta(h, d.colors); break; }
        PM.sound.levelUp(); PM.tacto.media();
        toast(`${PM.levelName(d.level).tier ? PM.levelName(d.level).tier.icon : '⭐'} ¡Nivel ${PM.levelName(d.level).label}!` + (d.colors.length ? ` Nuevo color: <b style="color:${d.colors[0].c}">${d.colors[0].name}</b>` : ''), 'gold', 4000);
        break;
      }
      case 'mission':
        toast(`🎯 Misión completada: ${d.m.text} · +${d.m.reward}`, 'gold', 3500);
        PM.sound.capture();
        updateNavBadges();
        break;
      case 'chestReady':
        toast('🎁 ¡Cofre diario listo! Ábrelo en Misiones para reclamar tu premio', 'gold', 5000);
        PM.sound.capture();
        updateNavBadges();
        break;
      case 'chest':
        celebrate('¡Cofre diario abierto!', d && d.shield ? 'Has completado las 3 misiones de hoy. +1.000 pts y +1 🛡️ Escudo de racha.' : 'Has completado las 3 misiones de hoy. +1.000 pts. Mañana, más.', '🎁', { sound: 'chest' });
        updateNavBadges();
        break;
      case 'shieldUsed':
        toast(`🛡️ ¡Tu escudo salvó tu racha de ${d.streak} días!`, 'gold', 5000);
        break;
      case 'shieldGain':
        toast(`🛡️ ¡Escudo de racha ganado por ${d.streak} días seguidos!`, 'gold', 4500);
        break;
      case 'marco': {   // la carta mejora al volver (fase 3)
        const M = PM.MARCOS[d.marco - 1];
        toast(`${M.ic} ${PM.t('¡{l}: {m} de visitas!', { l: PM.esc(d.lm.name), m: PM.t(M.name) })} ${PM.t('Visita nº {n}', { n: d.visits })} · +${d.extra}`, 'gold', 5000);
        if (!document.hidden) { confetti({ n: 60 + d.marco * 40 }); PM.sound.capture(); }
        PM.tacto.media();
        break;
      }
      case 'noche':
        toast(`🌙 ${PM.t('{l} de noche: tu carta gana el sello nocturno', { l: PM.esc(d.lm.name) })}`, 'gold', 4000);
        break;
      case 'set':
        toast(`${d.set.icon} ¡Colección «${d.set.name}» ${['', '★', '★★', '★★★'][d.tier]}!`, 'gold', 4500);
        PM.sound.capture();
        break;
      case 'photo':
        toast(`📸 ¡Cromo con foto propia! +${d.bonus} pts`, 'gold', 3500);
        if (lmIndex[d.id]) { placeLandmark(W.landmarks[d.id] || Object.assign({ id: d.id }, S().landmarks[d.id])); flushLandmarks(); }
        break;
      case 'achievement':   // los que llegan juntos se agrupan en un solo aviso
        achQueue.push(d.a);
        clearTimeout(achTimer);
        achTimer = setTimeout(() => {
          const q = achQueue.splice(0);
          toast(q.length === 1 ? `🏆 Logro: <b>${q[0].name}</b> — ${q[0].desc}`
            : `🏆 <b>${q.length} logros nuevos</b>: ${q.slice(0, 3).map((a) => a.name).join(', ')}${q.length > 3 ? '…' : ''}`, 'gold', 4500);
        }, 700);
        break;
    }
  });

  let fixT = null;
  let mustNombresT = null, repartoT = null;   // (BUG-11)
  const programarFix = () => {
    clearTimeout(fixT);
    fixT = setTimeout(() => { const f = W.fixRecords(S()); if (PM.fillLandmarkCities(S()) + f) PM.state.save(); if (f) renderLandmarks(); }, 1500);
  };
  W.onChange((ev, d) => {
    if (ev === 'barrios') {
      hudB.dirty = true; barriosPorVer = true; renderBarrios(); wakeLoop();
      programarFix();
      return;
    }
    if (ev === 'migrated') { paintedDirty = true; return; }
    if (ev === 'reclasificado') {   // (motor de pintado: aceras que habían entrado como caminos; lo pintado en ellas ya pasó a la calle)
      let cambio = false;
      for (const id of d.quitados || []) { if (S().painted[id]) { delete S().painted[id]; cambio = true; } if (S().pendingGeo) delete S().pendingGeo[id]; geoQuitar(id); }
      if (cambio) PM.state.save();
      (d.tiles || []).forEach((k) => renderTile(k, true));
      streetsDirty = true; paintedDirty = true; hudB.dirty = true; wakeLoop();
      return;
    }
    if (ev === 'unloaded') {   // zonas lejanas quitadas de la memoria: sus calles grises dejan de dibujarse (lo pintado sigue)
      for (const k of [...rendered]) { const t = W.tiles[k]; if (!t || !(t.loaded || t.partial)) { rendered.delete(k); delete tileFeat[k]; } }
      streetsDirty = true; paintedDirty = true; hudB.dirty = true; wakeLoop();
      return;
    }
    if (ev === 'named') {
      // (agrupado: recalcular todos los imprescindibles con cada nombre —uno por segundo— daba tirones en ciudades grandes, BUG-11)
      if (d && d.mun) { clearTimeout(repartoT); repartoT = setTimeout(() => { if (G.repartirCargadas()) hudB.dirty = true; }, 900); }
      clearTimeout(mustNombresT); mustNombresT = setTimeout(() => { if (W.updateMustSee()) { lmDirty = true; flushLandmarks(); } }, 800);
      hudB.dirty = true;
      // (los nombres llegan de uno en uno, cada segundo, y repasar todas tus cartas por cada nombre pesa: una vez, al llegar el último)
      programarFix();
      return;
    }
    if (ev === 'lmMigrated') { renderLandmarks(); flushLandmarks(true); return; }   // (cartas pasadas al lugar vigente: limpia fantasma y redibuja)
    // (varios de golpe, como al llegar la precarga de una ciudad: un solo redibujado, no uno de miles de iconos por cada lugar)
    if (ev === 'lmRemoved') {
      if (lmHalos[d.id]) { delete lmHalos[d.id]; setSrc('pm-halos', FC(Object.values(lmHalos))); }
      if (lmIndex[d.id]) { delete lmIndex[d.id]; clearTimeout(lmFlushT); lmFlushT = setTimeout(() => flushLandmarks(true), 60); }
      return;
    }
    if (ev === 'loaded' || ev === 'partial') {
      if (ev === 'loaded') { retryGaps(); geoHarvest(d.tiles); rellenarGemelas(d.tiles); rellenarAceras(d.tiles); let mas = 0; for (const k of d.tiles) mas += G.recontarZona(k); if (mas) PM.state.save(); barriosPorVer = true; }
      d.tiles.forEach((k) => renderTile(k, true));
      renderLandmarks();
      if (ev === 'loaded') $('#loading').classList.remove('show');
      else $('#loading').textContent = '🗺️ Ya puedes pintar · completando el barrio…';
      if (lastP && session && !session.paused && !usarEmparejador()) paintAround(lastP);
    } else if (ev === 'loading') {
      $('#loading').textContent = d.quick ? '🗺️ Descargando las calles de tu alrededor…' : '🗺️ Descargando calles del barrio…';
      $('#loading').classList.add('show');
    } else if (ev === 'retry') {
      $('#loading').textContent = `📴 Sin respuesta de OpenStreetMap, reintento en ${d.inSec} s…`;
      $('#loading').classList.add('show');
    }
  });

  // ---------------- Paneles ----------------
  function closeSheet() {
    const sh = $('#sheet'), bd = $('#sheet-backdrop');
    sh.classList.remove('show', 'dragging');
    sh.style.transform = '';
    if (bd) bd.classList.remove('show');
    document.querySelectorAll('#nav button.active').forEach((b) => b.classList.remove('active'));
  }
  function openSheet(title, html, navId) {
    const bk = document.getElementById('bk-banner'); if (bk) bk.remove();   // (no debe tapar la hoja)
    const sh = $('#sheet'), body = $('#sheet .body'), bd = $('#sheet-backdrop');
    sh.classList.remove('en-ciudad', 'dragging');
    sh.style.transform = '';
    $('#sheet h3').textContent = String(title).replace(/^[^\p{L}\p{N}¡¿]+\s+/u, '');   // (sin el emoji delante: la barra de abajo ya lleva el icono)
    body.innerHTML = html;
    body.scrollTop = 0;
    sh.classList.add('show');
    if (bd) bd.classList.add('show');
    document.querySelectorAll('#nav button').forEach((b) => b.classList.toggle('active', !!navId && b.id === navId));
  }
  $('#sheet .close').addEventListener('click', closeSheet);
  if ($('#sheet-backdrop')) $('#sheet-backdrop').addEventListener('click', closeSheet);
  // Gesto de deslizar hacia abajo en el tirador o la cabecera de la hoja para cerrarla con naturalidad
  {
    const sh = $('#sheet');
    let sy0 = 0, sdy = 0, dragging = false;
    const onStart = (e) => {
      if (!sh.classList.contains('show') || sh.classList.contains('en-ciudad') || !e.touches || e.touches.length !== 1) return;
      if (e.target.closest('button, a, input, select')) return;
      sy0 = e.touches[0].clientY; sdy = 0; dragging = true;
      sh.classList.add('dragging');
    };
    const onMove = (e) => {
      if (!dragging || !e.touches || !e.touches.length) return;
      sdy = Math.max(0, e.touches[0].clientY - sy0);
      if (sdy > 0) sh.style.transform = `translateY(${sdy}px)`;
    };
    const onEnd = () => {
      if (!dragging) return;
      dragging = false;
      sh.classList.remove('dragging');
      if (sdy > 90) closeSheet();
      else sh.style.transform = '';
    };
    ['.sheet-grip', '#sheet .head'].forEach((sel) => {
      const el = $(sel);
      if (!el) return;
      el.addEventListener('touchstart', onStart, { passive: true });
      el.addEventListener('touchmove', onMove, { passive: true });
      el.addEventListener('touchend', onEnd, { passive: true });
      el.addEventListener('touchcancel', onEnd, { passive: true });
    });
  }

  $('#card').addEventListener('click', () => $('#card').classList.remove('show'));
  // Botón «Atrás» de Android: cierra lo que haya abierto encima (lo más alto en pantalla) y dice si cerró algo; si no había nada,
  // la parte nativa deja la app en segundo plano, como hasta ahora (auditoría v0.9.25, NAT-01: antes «Atrás» siempre mandaba la
  // app a segundo plano aunque hubiera una carta, un álbum o una hoja abiertos). Necesita la APK que lo pregunta (MainActivity)
  PM.atras = () => {
    const vis = (el) => !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
    const capa = (el) => { let z = 0; for (let e = el; e && e !== document.body; e = e.parentElement) { const v = parseInt(getComputedStyle(e).zIndex, 10); if (v > z) z = v; } return z; };
    const abiertos = [];
    // (abierta = con su clase «show», aunque aún se esté animando: mientras la hoja sube, su botón está en «visibility: hidden»
    // y un «Atrás» rápido no la cerraba)
    const poner = (el, accion, porClase) => { if (el && (porClase || vis(el))) abiertos.push({ el, accion, z: capa(el) }); };
    poner(document.querySelector('#celebrate.show'), () => closeCelebrate(), true);
    poner(document.querySelector('#card.show'), (el) => el.classList.remove('show'), true);
    poner(document.querySelector('#tcg-view.show'), () => PM.tcg && PM.tcg.close(), true);
    // (dentro del álbum de una ciudad, Atrás vuelve a la lista de ciudades; en la lista, cierra la ventana)
    poner(document.querySelector('#sheet.show #city-stacks[data-vista="ciudad"] .ab-atras') || document.querySelector('#sheet.show .close'), (el) => el.click(), true);
    // (y las capas que se crean y se quitan: «¡Nuevo álbum!», la fiesta de nivel o de rango y el sobre de cartas —auditoría
    // v0.9.27, REV-03—)
    poner(document.querySelector('#ab-nuevo #ab-luego'), (el) => el.click(), true);
    poner(document.querySelector('#ab-portada .pt-x'), (el) => el.click(), true);
    poner(document.querySelector('#foto-editor #fe-cancel'), (el) => el.click(), true);
    poner(document.querySelector('#bv .bv-salta'), (el) => el.click(), true);
    poner(document.querySelector('#fiesta .fz-go'), (el) => el.click(), true);
    poner(document.querySelector('#sobre .sb-saltar'), (el) => el.click(), true);
    poner(document.querySelector('#fin-paseo #fp-no'), (el) => el.click(), true);
    // (el ✕ del aviso «PintaMapa x.y lista · Actualizar» no: Atrás no debe descartar el aviso de actualización)
    document.querySelectorAll('.wr-close, .rp-x, .po-x, .x').forEach((b) => { if (!b.closest('#apk-banner')) poner(b, (el) => el.click()); });
    if (!abiertos.length) return false;
    abiertos.sort((a, b) => b.z - a.z || (a.el.compareDocumentPosition(b.el) & Node.DOCUMENT_POSITION_FOLLOWING ? 1 : -1));
    try { abiertos[0].accion(abiertos[0].el); } catch (e) { return false; }
    return true;
  };

  function showLandmarkInfo(lm) {
    const got = S().landmarks[lm.id];
    if (got) { PM.cards.open(lm.id); return; }   // conquistado: se abre su carta directamente
    const r = W.RARITY[lm.rarity] || W.RARITY.comun;   // (un lugar con una rareza rara o sin ella no rompe la ficha)
    const d = PM.geo.dist(pos, lm.pos);
    const esObj = !!(huntTarget && huntTarget.id === lm.id);
    openSheet(esc(lm.emoji || '📍') + ' Lugar por descubrir', `<div class="lm-myst">
      <div class="lm-myst-ic" style="--lm-c:${r.color}">${esc(lm.emoji || '📍')}</div>
      ${lm.must ? `<p class="must-pill">⭐ <b>Imprescindible</b> de ${PM.esc(W.cityAt(lm.pos) || 'esta ciudad')} · vale el doble</p>` : ''}
      <p><span class="pill" style="background:${r.color}">${r.label}${lm.nivel ? ' · ' + PM.t('Nivel {n}', { n: +lm.nivel }) : ''}</span> ${PM.esc(lm.kind)} · <b>${lm.points * (lm.must ? 2 : 1)} pts</b></p>
      <p class="lm-myst-hint">${PM.esc(lm.name.replace(/[^\s]/g, (ch, i) => (i % 3 === 0 ? ch : '•')))}</p>
      <p class="muted">Está a <b>${PM.fmtDist(d)}</b>. Acércate a menos de ${lm.capR || CAPTURE_RADIUS} m y quédate ${CAPTURE_SECONDS} s para capturarlo.</p>
      <button class="btn ${esObj ? '' : 'primary'}" id="lm-hunt" style="width:100%;margin-top:8px">${esObj ? '✕ Quitar objetivo del radar' : '🎯 Ir a por él (activar radar)'}</button>
    </div>`);
    if ($('#lm-hunt')) $('#lm-hunt').addEventListener('click', () => {
      if (huntTarget && huntTarget.id === lm.id) {
        huntTarget = null; updateRadar(); closeSheet();
      } else {
        huntTarget = { id: lm.id, name: lm.name, emoji: lm.emoji, pos: lm.pos, rarity: lm.rarity };
        updateRadar(); closeSheet();
        toast('🎯 Objetivo fijado: sigue la flecha del radar', 'gold', 3500);
      }
    });
  }

  function panelAlbum(ciudad) {
    openSheet('📖 Mis álbumes', '<div id="album-box"></div>', 'nav-album');
    // (pos: tu posición, para «📍 Cerca de ti» —lo que te falta, del más cercano al más lejano—; sin GPS ni posición, no sale)
    const aqui = () => (pos ? W.cityAt(pos) : null);
    PM.cards.album($('#album-box'), { goTo: goToPlace, ciudad: typeof ciudad === 'string' ? ciudad : null,
      pos: () => (pos && (mode === 'sim' || lastFixT) ? pos : null), ciudadActual: aqui, cerrar: closeSheet });
  }
  // El álbum de una ciudad aparece la primera vez que la pisas. Las ciudades donde ya habías estado lo tienen desde el principio, sin aviso.
  function albumPisado(t) {
    const s = S();
    if (!s.albumes) {
      s.albumes = {};
      for (const r of Object.values(s.landmarks)) if (r.city && !PM.album.NO_ES_CIUDAD.test(r.city)) s.albumes[r.city] = r.t || Date.now();
      for (const [k, n] of Object.entries(s.tileNames || {})) if (n.city && (s.paintedByTile || {})[k] > 0 && !PM.album.NO_ES_CIUDAD.test(n.city) && !s.albumes[n.city]) s.albumes[n.city] = Date.now();
      PM.state.save();
    }
    const city = W.cityAt(pos) || t.city;
    if (!city || PM.album.NO_ES_CIUDAD.test(city) || s.albumes[city] || !t.loaded) return;
    s.albumes[city] = Date.now(); PM.state.save();
    if (s.guia) return;   // (en el primer paseo no se interrumpe: la bienvenida ya ha hablado del álbum)
    PM.album.nuevo(city, (c) => panelAlbum(c)).catch(() => {});
  }
  // centra el mapa en un lugar y abre su carta (o su ficha si aún no es tuyo)
  function goToPlace(id) {
    if (id && Array.isArray(id.pos) && id.pos.length >= 2) {   // hueco del álbum (o barrio en progreso): centra el mapa; si es lugar, fija en radar
      closeSheet();
      if (!id.barrio) {
        huntTarget = { id: id.id || null, name: id.name || '', emoji: id.emoji || '📍', pos: id.pos };
        updateRadar();
      }
      follow = false; zoomAround(); $('#btn-center').classList.add('show'); clearTimeout(recenterTimer); recenterTimer = setTimeout(recenter, 25000);
      map.easeTo({ center: ll(id.pos), zoom: Math.max(16.2, map.getZoom()), duration: 900 });
      W.ensureAround(id.pos[0], id.pos[1]);
      toast(id.barrio ? `📍 ${esc(id.name)}` : `🎯 ${esc(id.name)}: fijado en el radar`, 'info');
      return;
    }
    let lm = W.landmarks[id] || (S().landmarks[id] && Object.assign({ id }, S().landmarks[id]));
    if (!lm && /^q:/.test(id)) {   // imprescindible de la lista de su ciudad que aún no se ha cargado: se va allí y aparece al cargar
      const e = [].concat(...Object.values(W.mustLists())).find((x) => x.q === id.slice(2));
      if (!e) return;
      closeSheet();
      huntTarget = { id: null, name: e.name || '', emoji: '⭐', pos: e.pos };
      updateRadar();
      follow = false; zoomAround(); $('#btn-center').classList.add('show'); clearTimeout(recenterTimer); recenterTimer = setTimeout(recenter, 25000);
      map.easeTo({ center: ll(e.pos), zoom: Math.max(16.2, map.getZoom()), duration: 900 });
      W.ensureAround(e.pos[0], e.pos[1]);
      toast(`⭐ ${esc(e.name)}: imprescindible fijado en el radar`, 'info');
      return;
    }
    if (!lm || !lm.pos) return;
    closeSheet();
    follow = false; zoomAround(); $('#btn-center').classList.add('show'); clearTimeout(recenterTimer); recenterTimer = setTimeout(recenter, 25000);
    map.easeTo({ center: ll(lm.pos), zoom: Math.max(16.2, map.getZoom()), duration: 900 });
    setTimeout(() => showLandmarkInfo(lm), 950);
  }
  // ---------------- Avisos útiles (pocos) ----------------
  // Con la app abierta, un aviso en pantalla; con el móvil en el bolsillo, una notificación del sistema.
  const LN = () => (isNative && window.Capacitor.Plugins && window.Capacitor.Plugins.LocalNotifications) || null;
  let lnAsked = false;
  // (ningún aviso necesita el minuto exacto; si no se dice, Android abre sus ajustes de «Alarmas y recordatorios» en plena partida)
  const NO_EXACTA = { isExactNotification: false };
  async function askNotifyPermission() {
    const L = LN(); if (!L || lnAsked) return; lnAsked = true;
    try { const p = await L.checkPermissions(); if (p.display !== 'granted') await L.requestPermissions(); } catch (e) {}
  }
  // (vibrar: por el canal «Cartas cerca», que vibra; el canal por defecto de Android viene sin vibración)
  let nearChannel = false;
  async function nearChannelReady(L) {
    if (nearChannel) return;
    nearChannel = true;
    try { await L.createChannel({ id: 'cerca', name: 'Cartas cerca', description: 'Vibra cuando pasas cerca de una carta que aún no tienes', importance: 4, vibration: true, visibility: 1 }); } catch (e) {}
  }
  function notify(title, body, kind = 'gold', vibrar = false) {
    title = PM.t(title); body = PM.t(body);   // (los avisos de Android, en el idioma elegido)
    const L = LN();
    if (L && document.hidden) (async () => {
      if (vibrar) await nearChannelReady(L);
      L.schedule({ notifications: [{ id: Math.floor(Date.now() % 2e9), title, body, ...NO_EXACTA, ...(vibrar ? { channelId: 'cerca' } : {}), schedule: { at: new Date(Date.now() + 500) } }] }).catch(() => {});
    })();
    else toast(`<b>${PM.esc(title)}</b> ${PM.esc(body)}`, kind, 5000);   // (llevan nombres de lugares y barrios: como texto)
  }
  const once = (key) => { const s = S(), d = PM.today(); s.notified = s.notified || {}; if (s.notified[key] === d) return false; s.notified[key] = d; PM.state.save(); return true; };
  // racha: si llevas días seguidos y hoy aún no has salido, aviso a las 20:30
  async function scheduleStreakReminder() {
    const L = LN(); if (!L) return;
    try { await L.cancel({ notifications: [{ id: 7001 }] }); } catch (e) {}
    const st = S().stats || {}, streak = PM.rachaViva(st);
    if (!streak || st.lastDay === PM.today()) return;
    const at = new Date(); at.setHours(20, 30, 0, 0);
    if (at <= new Date()) return;
    try { await L.schedule({ notifications: [{ id: 7001, ...NO_EXACTA, title: PM.t(`🔥 Tu racha de ${streak} día${streak > 1 ? 's' : ''} termina hoy`), body: PM.t('Sal a pintar un ratito para no perderla.'), schedule: { at } }] }); } catch (e) {}
  }
  // Carta por conquistar a menos de 100 m con el móvil en el bolsillo (pantalla apagada): vibra y avisa.
  // (navigator.vibrate no funciona con la pantalla apagada: se usa una notificación del sistema con vibración, en su
  // propio canal «Cartas cerca»). Una vez al día por carta, la más cercana y como mucho un aviso cada 45 s.
  const NEAR_CARD_M = 100;
  let nearCardT = 0;
  function checkNearCard(p) {
    if (!session || session.paused || Date.now() - nearCardT < 45000) return;
    let best = null, bd = NEAR_CARD_M + 0.01;
    for (const id in W.landmarks) {
      if (S().landmarks[id]) continue;   // ya la tienes
      // (distancia hasta donde ya se captura: un aeropuerto se captura a 1,5-2,5 km de su punto)
      const lmc = W.landmarks[id], d = Math.max(0, PM.geo.dist(p, lmc.pos) - Math.max(0, (lmc.capR || CAPTURE_RADIUS) - CAPTURE_RADIUS));
      if (d < bd && !(S().notified && S().notified['cerca:' + id] === PM.today())) { bd = d; best = W.landmarks[id]; }
    }
    if (!best || !once('cerca:' + best.id)) return;
    nearCardT = Date.now();
    const L = LN(), title = `${best.emoji} ${best.name}`, body = `Carta por conquistar a ${Math.max(10, Math.round(bd / 10) * 10)} m. ¡Saca el móvil y quédate 10 s a su lado!`;
    if (!L) { PM.vibrate([200, 100, 200]); return; }
    (async () => {
      await nearChannelReady(L);
      try { await L.schedule({ notifications: [{ id: 7100, channelId: 'cerca', ...NO_EXACTA, title: PM.t(title), body: PM.t(body), schedule: { at: new Date(Date.now() + 300) } }] }); } catch (e) {}
    })();
  }
  // ---------------- Tesoros del día (mejoras de enganche, 30-nov-2026) ----------------
  // Cada día, en tu primer paseo, se esconden 3 tesoros en calles a 250-900 m de donde empiezas (separados entre sí). Están en el
  // mapa; lo que hay dentro no se sabe hasta llegar (a 25 m, paseando): puntos, un cofre grande, pintura ×2 durante 15 min o un
  // escudo de racha. Recompensa variable, que es lo que más engancha, pero siempre andando: sin paseo no se recogen
  const TESORO_R = 25;
  var tesoroMk = [];   // (var: style.load lo puede pedir antes de llegar aquí)
  function tesorosHoy() { const t = S().tesoros; return t && t.date === PM.today() && Array.isArray(t.items) ? t : null; }
  function pintarTesoros() {
    tesoroMk.forEach((m) => m.remove()); tesoroMk = [];
    const T = tesorosHoy();
    if (!T || !mapReady || !window.maplibregl) return;
    for (const it of T.items) {
      if (!it || it.ok || !PM.puntoOk(it.pos)) continue;
      const el = document.createElement('button');
      el.className = 'tesoro'; el.type = 'button'; el.innerHTML = '<span class="ts-in">🎁</span>';   /* (la animación, en el interior: en el propio marcador pisaba su posición y el regalo salía en la esquina) */ el.setAttribute('aria-label', PM.t('Tesoro escondido'));
      el.addEventListener('click', (e) => { e.stopPropagation(); huntTarget = { id: null, name: PM.t('Tesoro escondido'), emoji: '🎁', pos: it.pos }; updateRadar(); toast('🎁 ' + PM.t('Tesoro escondido: el radar te lleva hasta él'), 'info', 2500); });
      tesoroMk.push(new maplibregl.Marker({ element: el, anchor: 'bottom' }).setLngLat(ll(it.pos)).addTo(map));
    }
  }
  function crearTesoros(p) {
    if (tesorosHoy() || !p) return;
    const cand = [];
    for (const id in W.pieces) {
      const pc = W.pieces[id];
      if (pc.trail || !pc.pts || pc.pts.length < 2 || pc.len < 15) continue;
      const m = pc.pts[pc.pts.length >> 1], d = PM.geo.dist(p, m);
      if (d >= 250 && d <= 900) cand.push(m);
    }
    if (cand.length < 12) return;   // (aún no hay calles cargadas alrededor: se intenta en la siguiente vuelta)
    const items = [];
    for (let k = 0; k < 60 && items.length < 3; k++) {
      const m = cand[Math.floor(Math.random() * cand.length)];
      if (items.every((t) => PM.geo.dist(t.pos, m) > 300)) items.push({ pos: [+m[0].toFixed(6), +m[1].toFixed(6)], ok: 0 });
    }
    if (!items.length) return;
    S().tesoros = { date: PM.today(), items }; PM.state.save();
    pintarTesoros();
    toast('🎁 ' + (items.length === 1 ? PM.t('Hoy hay un tesoro escondido cerca: está en el mapa.') : PM.t('Hoy hay {n} tesoros escondidos cerca: están en el mapa.', { n: items.length })), 'gold', 6000);
  }
  function abrirTesoro(it) {
    const s = S(), r = Math.random();
    it.ok = 1;
    let txt;
    if (r < 0.06 && (s.stats.shields || 0) < 2) { s.stats.shields = (s.stats.shields || 0) + 1; txt = '🛡️ ' + PM.t('¡Un escudo de racha!'); }
    else if (r < 0.18) { s.boostHasta = Math.max(Date.now(), s.boostHasta || 0) + 15 * 60000; txt = '🖌️ ' + PM.t('¡Pintura ×2 durante 15 minutos!'); }
    else if (r < 0.42) { const n = 500 + Math.round(Math.random() * 8) * 50; G.addXP(n, 'tesoro'); txt = '💰 ' + PM.t('¡Cofre grande! +{n} puntos', { n: PM.fmtNum(n) }); }
    else { const n = 150 + Math.round(Math.random() * 5) * 50; G.addXP(n, 'tesoro'); txt = '🪙 ' + PM.t('¡Monedas! +{n} puntos', { n: PM.fmtNum(n) }); }
    PM.state.save();
    pintarTesoros();
    const quedan = tesorosHoy().items.filter((x) => !x.ok).length;
    toast(`🎁 ${PM.t('¡Tesoro!')} ${txt}${quedan ? ' · ' + PM.t('Quedan {n} hoy', { n: quedan }) : ' · ' + PM.t('¡Los has encontrado todos!')}`, 'gold', 6000);
    if (huntTarget && !huntTarget.id && huntTarget.emoji === '🎁') { huntTarget = null; updateRadar(); }
    if (!document.hidden) { confetti({ n: 120 }); PM.sound.capture(); }
    PM.tacto.media();
    notify('🎁 ' + PM.t('¡Tesoro!'), txt);
  }
  function revisarTesoros(p) {
    if (!p) return;
    if (!tesorosHoy()) { crearTesoros(p); return; }
    if (!tesoroMk.length && tesorosHoy().items.some((x) => !x.ok)) pintarTesoros();
    for (const it of tesorosHoy().items) if (it && !it.ok && PM.puntoOk(it.pos) && PM.geo.dist(p, it.pos) <= TESORO_R) abrirTesoro(it);
  }

  // imprescindible cerca (≤ 200 m, una vez al día cada uno)
  function checkNearMust(p) {
    if (!session || session.paused) return;
    for (const id in W.landmarks) {
      const lm = W.landmarks[id];
      if (!lm.must || S().landmarks[id]) continue;
      const d = PM.geo.dist(p, lm.pos);
      // (con una captura en marcha el aviso espera: se apilaba con la tarjeta de captura —UI-01—)
      if (d > 40 && d <= 200 && !Object.keys(dwells).length && once('must:' + id)) notify('⭐ Imprescindible cerca', `${lm.name} está a ${Math.round(d / 10) * 10} m. ¡Vale el doble!`, 'gold', true);
    }
  }
  // barrio a punto de conquistarse o de subir de rango (a menos de un 3 %)
  // «Casi lo tienes» (mejoras de enganche, 30-nov-2026): a menos de 15 puntos —y de 1,5 km— de la siguiente meta del barrio, el mapa
  // marca las calles sin pintar más cercanas que suman justo lo que falta, y un aviso lo dice una vez. Se recalcula como mucho
  // cada 15 s (o al cambiar de barrio o avanzar medio punto)
  // la siguiente medalla del barrio: bronce (conquistarlo, 60 %) si aún no es tuyo; si no, la del rango siguiente (hasta oro)
  function metaBarrio(id, pr) {
    if (!S().conqueredB[id]) return pr < RANKS[0].min ? RANKS[0] : null;
    const r = rankOf(id);
    return r < 2 && pr < RANKS[r + 1].min ? RANKS[r + 1] : null;
  }
  let casi = { id: null, t: 0, pr: -1, m: 0 };
  function limpiarCasi() { if (casi.id) { casi = { id: null, t: 0, pr: -1, m: 0 }; setSrc('pm-casi', FC([])); } }
  function marcarCasi(id, pr, B, left, goal) {
    const m = left * B.total;
    if (left > 0.15 || m > 1500 || !pos) { if (casi.id === id) limpiarCasi(); return; }
    if (casi.id === id && Date.now() - casi.t < 15000 && Math.abs(pr - casi.pr) < 0.005) return;
    const pintado = S().painted, cerca = [];
    for (const pc of B.pieces || []) if (!pc.trail && !pintado[pc.id] && pc.pts && pc.pts.length > 1) cerca.push([PM.geo.dist(pos, pc.pts[pc.pts.length >> 1]), pc]);
    cerca.sort((a, b) => a[0] - b[0]);
    const feats = []; let suma = 0;
    for (const [, pc] of cerca) { if (suma >= m) break; feats.push(lineF(pc.pts)); suma += pc.len; }
    casi = { id, t: Date.now(), pr, m };
    setSrc('pm-casi', FC(feats));
    if (feats.length && once('casi:' + id + ':' + goal)) toast(`🎯 ${PM.t('Casi lo tienes: te faltan {m} para {g} {b}', { m: PM.fmtDist(Math.ceil(m / 10) * 10), g: PM.t(goal), b: PM.esc(B.name) })}. ${PM.t('Te marco en el mapa las calles más cercanas.')}`, 'gold', 6000);
  }
  function checkBarrioNear(id, pr, B) {
    if (!session || session.paused || !B || !B.name) { limpiarCasi(); return; }
    if (casi.id && casi.id !== id) limpiarCasi();
    const conq = !!S().conqueredB[id], rk = conq ? rankOf(id) : -1;
    const next = conq ? PM.RANK_MIN.barrio[rk + 1] : PM.CONQ.barrio;
    if (!next || pr >= next) { limpiarCasi(); return; }
    const left = next - pr;
    marcarCasi(id, pr, B, left, conq ? 'subir a ' + PM.RANKS[rk + 1].name.toLowerCase() : 'conquistar');
    if (left <= 0.03 && once('bar:' + id + ':' + next)) {
      const goal = conq ? `la ${PM.RANKS[rk + 1].name.toLowerCase()} ${PM.RANKS[rk + 1].ic}` : 'conquistarlo 🚩';
      notify(`🎯 ${B.name}`, `Te falta un ${Math.max(1, Math.round(left * 100))} % para ${goal}.`);
    }
  }

  // ---------------- Historial del barrio ----------------
  // Cuándo lo empezaste, cuándo lo conquistaste y cada rango, cuánto tardaste, sus lugares y tu mejor paseo allí.
  function barrioInfo(id) {
    const s = S(), B = W.barrios[id], card = (s.barrioCards || {})[id];
    const name = (B && B.name) || (card && card.name) || (s.barrioNames || {})[id] || 'Barrio';
    // caja del barrio: la de sus calles cargadas o la de su cromo
    let box = B && B.bbox ? B.bbox.slice() : null;
    if (!box && card && card.lines) { let a = 90, b = -90, l = 180, r = -180; card.lines.forEach((ln) => ln.forEach((q) => { a = Math.min(a, q[0]); b = Math.max(b, q[0]); l = Math.min(l, q[1]); r = Math.max(r, q[1]); })); box = [a, l, b, r]; }
    const inBarrio = (q) => {
      if (!box || q[0] < box[0] || q[0] > box[2] || q[1] < box[1] || q[1] > box[3]) return false;
      if (B) { const bb = W.barrioAt(q); return !!bb && bb.id === id; }
      return true;
    };
    // paseos que pasaron por él (con cuántos puntos dentro)
    const walks = [];
    for (const w of s.walks || []) {
      let n = 0; const tr = w.track || [];
      for (let i = 0; i < tr.length; i += 3) if (tr[i] && inBarrio(tr[i])) n++;
      if (n >= 2) walks.push([w, n]);
    }
    walks.sort((x, y) => x[0].start - y[0].start);
    const best = walks.slice().sort((x, y) => y[1] - x[1])[0];
    const first = walks[0] ? walks[0][0].start : null;
    const conq = (s.conqueredB || {})[id] || null;
    const rk = conq ? rankOf(id) : -1, rt = (s.barrioRankT || {})[id] || {};
    const pr = B && W.barrioComplete(id) ? G.barrioProgress(id) : null;
    let paintedM = 0, totalM = B ? B.total : 0;
    if (B) for (const pc of B.pieces) if (!pc.trail && s.painted[pc.id]) paintedM += pc.len;
    // (por su posición si se sabe: por el nombre se juntaban los de barrios homónimos de otras ciudades —«Centro»—)
    const places = Object.entries(s.landmarks || {}).filter(([, v]) => (v.pos && box ? inBarrio(v.pos) : v.barrio === name)).map(([lid, v]) => Object.assign({ id: lid }, v)).sort((a, b) => a.t - b.t);
    const totalPlaces = Object.values(W.landmarks).filter((l) => { const bb = B && W.barrioAt(l.pos); return bb && bb.id === id; }).length;
    return { id, name, B, card, box, walks, best, first, conq, rk, rt, pr, paintedM, totalM, places, totalPlaces, perfect: (s.perfectB || {})[id] };
  }
  function showBarrioHistory(id) {
    if (!id) return;
    const I = barrioInfo(id);
    const fmtD = (t) => new Date(t).toLocaleDateString(PM.LOCALE, { day: 'numeric', month: 'short', year: 'numeric' });
    const span = (a, b) => { const d = Math.max(0, Math.round((b - a) / 86400000)); return d === 0 ? 'el mismo día' : d === 1 ? 'en 1 día' : `en ${d} días`; };
    // línea de tiempo
    const ev = [];
    if (I.first) ev.push([I.first, '🎨', 'Primer paseo por el barrio', I.walks[0] ? PM.fmtDist(I.walks[0][0].st.walked || 0) + ' andados ese día' : '']);
    I.places.slice(0, 6).forEach((p) => ev.push([p.t, p.emoji || '📍', `Capturaste ${esc(p.name)}`, p.must ? '⭐ imprescindible' : (W.RARITY[p.rarity] || {}).label || '']));
    if (I.conq) ev.push([I.conq, '🥉', 'Conquistado · Bronce', I.first && I.first <= I.conq ? 'Lo conseguiste ' + span(I.first, I.conq) + ' después de empezar' : '60 % de sus calles']);
    [[1, '🥈', 'Rango Plata', '80 % de sus calles'], [2, '🥇', 'Rango Oro', '90 % de sus calles'], [3, '🏆', 'Rango Leyenda', '100 % y todos sus lugares']].forEach(([r, ic, t, d]) => { if (I.rt[r]) ev.push([I.rt[r], ic, t, d]); else if (I.rk >= r && r < 3 && !I.rt[r]) ev.push([null, ic, t, d + ' (antes de guardar fechas)']); });
    if (I.perfect) ev.push([I.perfect, '💯', 'Pintado al 100 %', 'Todas sus calles']);
    ev.sort((a, b) => (a[0] || 9e15) - (b[0] || 9e15));
    const pctTxt = I.pr != null ? PM.dec(I.pr * 100, 1) + ' %' : '—';
    const next = I.pr == null ? null : I.conq ? PM.RANK_MIN.barrio[I.rk + 1] : PM.CONQ.barrio;
    const R = I.rk >= 0 ? PM.RANKS[I.rk] : null;
    let html = `<div class="bh-head" style="--rk:${R ? R.color : 'var(--accent)'}">
        <div class="bh-sil">${barrioSilhouette(I)}</div>
        <div class="bh-t"><small>${R ? R.ic + ' ' + R.name : I.pr != null ? 'En conquista' : 'Barrio'}</small><b>${esc(I.name)}</b>
          <div class="bh-pct"><i style="width:${I.pr != null ? Math.min(100, I.pr * 100).toFixed(1) : 0}%"></i><em style="left:60%"></em><em style="left:80%"></em><em style="left:90%"></em></div>
          <small>${pctTxt} pintado${next && I.pr != null && I.pr < next ? ` · ${Math.round((next - I.pr) * 100)} % para ${I.conq ? PM.RANKS[I.rk + 1].name.toLowerCase() : 'conquistarlo'}` : ''}</small></div></div>
      <div class="pf-grid bh-stats">
        <div class="pf-tile"><span>🖌️</span><b>${I.B ? PM.fmtDist(I.paintedM) : '—'}</b><small>de ${I.B ? PM.fmtDist(I.totalM) : '?'}</small></div>
        <div class="pf-tile"><span>🥾</span><b>${I.walks.length}</b><small>paseos por él</small></div>
        <div class="pf-tile"><span>🏛️</span><b>${I.places.length}${I.totalPlaces ? '/' + I.totalPlaces : ''}</b><small>lugares</small></div>
      </div>`;
    html += `<h4>Su historia</h4><div class="bh-tl">${ev.length ? ev.map(([t, ic, tt, d]) => `<div class="bh-ev"><span>${ic}</span><div><b>${tt}</b><small>${t ? fmtD(t) : ''}${d ? (t ? ' · ' : '') + d : ''}</small></div></div>`).join('') : '<p class="muted">Aún no has pasado por aquí. ¡Empieza su historia!</p>'}</div>`;
    if (I.best) { const w = I.best[0]; html += `<h4>Tu mejor paseo aquí</h4><button class="pf-rec bh-best" data-walk="${esc(w.id)}"><span>🥇</span><div><small>${fmtD(w.start)} · ${PM.fmtDist(w.st.walked || 0)} · +${PM.fmtNum(w.st.pts || 0)} pts</small><b>Ver estadísticas y vídeo</b></div><em>›</em></button>`; }
    openSheet('🏘️ ' + I.name, html);
    const bb = document.querySelector('.bh-best'); if (bb) bb.addEventListener('click', () => openWalk(S().walks.find((w) => w.id === bb.dataset.walk)));
  }
  // dibujo del barrio: sus calles (gris) y lo que has pintado (tu color); sin calles cargadas, la silueta del cromo
  function barrioSilhouette(I) {
    const S0 = 120, pad = 8, lines = [], s = S();
    if (I.B) for (const pc of I.B.pieces) lines.push([pc.pts, !!s.painted[pc.id], pc.trail]);
    else if (I.card && I.card.lines) I.card.lines.forEach((l) => lines.push([l, true]));
    if (!lines.length) return '<div class="bh-empty">🏘️</div>';
    let a = 90, b = -90, l = 180, r = -180;
    lines.forEach(([pts]) => pts.forEach((q) => { a = Math.min(a, q[0]); b = Math.max(b, q[0]); l = Math.min(l, q[1]); r = Math.max(r, q[1]); }));
    const k = Math.cos((a + b) / 2 * Math.PI / 180), sx = Math.max(1e-6, (r - l) * k), sy = Math.max(1e-6, b - a), sc = (S0 - pad * 2) / Math.max(sx, sy);
    const ox = (S0 - sx * sc) / 2, oy = (S0 - sy * sc) / 2;
    const P = (q) => (ox + (q[1] - l) * k * sc).toFixed(1) + ',' + (oy + (b - q[0]) * sc).toFixed(1);
    const grey = lines.filter((x) => !x[1]).map(([pts, , tr]) => `<polyline points="${pts.map(P).join(' ')}" stroke="${tr ? '#c8b98f' : '#cbd2dc'}" stroke-width="${tr ? 0.8 : 1.2}" fill="none" stroke-linecap="round"/>`).join('');
    const col = lines.filter((x) => x[1]).map(([pts]) => `<polyline points="${pts.map(P).join(' ')}" stroke="${s.color}" stroke-width="2.2" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`).join('');
    return `<svg viewBox="0 0 ${S0} ${S0}" width="${S0}" height="${S0}">${grey}${col}</svg>`;
  }
  $('#hud .barrio').addEventListener('click', () => showBarrioHistory(curBarrio));
  $('#btn-medalla').addEventListener('click', () => curBarrio && showBarrioHistory(curBarrio));

  // ---------------- Copia de seguridad en archivo ----------------
  // Copia de seguridad en archivo, en el propio móvil (Documentos/PintaMapa) y, si quieres, enviada a donde elijas.
  // Lleva TODA la partida, tus fotos de cromos, la forma de lo pintado, los contornos de tus barrios y los
  // imprescindibles de cada ciudad: en el móvil nuevo se ve todo al momento, sin nube.
  async function buildBackup() {
    // Una foto fija del momento en que empieza: la partida, las formas y los contornos se copian YA, antes de esperar a leer
    // las fotos. Antes se copiaban después, y una foto hecha mientras tanto entraba apuntada pero sin su imagen y sin avisar
    const s = S(), photos = {}, sinFoto = [], fallidas = [];
    const save = JSON.parse(JSON.stringify(s)); delete save.session; delete save.pendingGeo;
    const geo = {};
    for (const [k, ids] of pgeoTile) { const o = {}; for (const id of ids) if (s.painted[id] && pgeo.get(id)) o[id] = pgeo.get(id).p; if (Object.keys(o).length) geo[k] = o; }
    let cityinfo = null; try { cityinfo = JSON.parse(localStorage.getItem('pintamapa_cityinfo') || 'null'); } catch (e) {}
    // (una foto que no se puede leer se reintenta; las que faltan se cuentan y se avisa: la copia no se da por completa sin decirlo)
    // Imagen y datos tienen que ser de la MISMA foto. Si mientras se leía se hizo otra (cambia su hora o se escribió una
    // imagen —fotoRev—), no se sabe de cuál es lo leído: se vuelve a leer. Antes se daba por hecho que lo leído era la nueva
    // y la copia podía llevar la hora nueva con la imagen vieja (informe de Codex, 17-nov-2026). Si no cuadra ni a la
    // tercera, cuenta como no leída y se avisa (la copia no se da por completa)
    const rev = (id) => (PM.cards.fotoRev ? PM.cards.fotoRev(id) : 0), hora = (id) => (PM.apuntesFoto(S())[id] || {}).t;
    const apuntes = PM.apuntesFoto(save);   // (las de los cromos y las de las portadas de los álbumes)
    for (const id of Object.keys(apuntes)) {
      let p = null, err = false, cuadra = false;
      for (let i = 0; i < 3 && !(p && cuadra); i++) {
        const r0 = rev(id), t0 = hora(id);
        try { p = await PM.cards.getPhoto(id, true); err = false; } catch (e) { p = null; err = true; continue; }
        if (!p) break;   // (no hay imagen en este móvil)
        cuadra = rev(id) === r0 && hora(id) === t0;
        const ahora = PM.apuntesFoto(S())[id];
        if (cuadra && ahora && ahora.t !== apuntes[id].t) Object.assign(apuntes[id], JSON.parse(JSON.stringify(ahora)));
      }
      if (p && cuadra) photos[id] = p; else if (p || err) fallidas.push(id); else sinFoto.push(id);
    }
    // fotosFaltan: apuntadas pero sin la imagen en este móvil (p. ej. llegaron de la nube); fotosFallidas: no se pudieron leer
    return { app: 'PintaMapa', version: PM.VERSION.app, player: PM.player ? PM.player.name : '', t: Date.now(), save, photos, geo, bgeo, cityinfo, fotosFaltan: sinFoto.length, fotosFallidas: fallidas.length };
  }
  // lo que le falta a una copia, para decirlo junto a «copia guardada»
  const copiaIncompleta = (d) => [d.fotosFallidas ? PM.t('{n} foto(s) no se pudieron leer y no van en la copia: vuelve a intentarlo.', { n: d.fotosFallidas }) : '',
    d.fotosFaltan ? PM.t('{n} foto(s) apuntadas no están en este móvil y no van en la copia.', { n: d.fotosFaltan }) : ''].filter(Boolean).join(' ');
  // Partidas apartadas (una partida ilegible se aparta en «…_rota» para no pisarla): antes se quedaban para siempre en la
  // memoria de la app, sin forma de sacarlas, y se comían casi todo el sitio (unos 5 MB): la partida nueva acababa sin
  // poder guardarse (auditoría v0.9.25, DATA-01). En el móvil se guardan solas como archivo en Documentos/PintaMapa y solo
  // entonces se quitan; en el navegador, con el botón de Ajustes (se descarga y se quita)
  const clavesRotas = () => { const k = []; try { for (let i = 0; i < localStorage.length; i++) { const x = localStorage.key(i); if (x && /_rota(_\d+)?$/.test(x)) k.push(x); } } catch (e) {} return k; };
  async function sacarRotas(manual) {
    const FS = isNative && window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Filesystem;
    let n = 0;
    for (const k of clavesRotas()) {
      let txt = null; try { txt = localStorage.getItem(k); } catch (e) {}
      if (txt == null) continue;
      const m = k.match(/_rota_(\d+)$/), name = `partida-apartada-${new Date(m ? +m[1] : Date.now()).toISOString().slice(0, 19).replace(/[:T]/g, '-')}${m ? '' : '-' + n}.json`;
      try {
        if (FS) await FS.writeFile({ path: 'PintaMapa/' + name, data: txt, directory: 'DOCUMENTS', encoding: 'utf8', recursive: true });
        else if (manual) { await PM.need('lib/mp4-muxer.js', 'js/replay.js'); if ((await PM.replay.save(new Blob([txt], { type: 'application/json' }), name, 'Partida apartada de PintaMapa')) === false) break; }
        else break;
        localStorage.removeItem(k); n++;
      } catch (e) { break; }   // (no se pudo guardar el archivo: se queda donde estaba, no se pierde)
    }
    if (n) toast('📦 ' + PM.t('Tu partida apartada (la que no se podía leer) está guardada en Documentos/PintaMapa y ya no ocupa sitio en la app.'), 'ok', 7000);
    return n;
  }
  async function exportBackup() {
    const msg = $('#bk-msg');
    if (msg) msg.textContent = '⏳ Preparando la copia…';
    // (la fecha de «última copia» se apunta solo cuando la copia queda guardada de verdad)
    // (y con fotos que no se pudieron leer no es una copia completa: no se apunta)
    const hecha = () => { if (!data.fotosFallidas) { S().backupT = Date.now(); PM.state.save(); } };
    let data;
    try { data = await buildBackup(); } catch (e) { if (msg) msg.textContent = '❌ ' + PM.t('No se pudo preparar la copia') + ': ' + ((e && e.message) || e); return; }
    const falta = copiaIncompleta(data);
    const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
    const name = nombreCopia();
    const mb = (blob.size / 1048576).toFixed(1);
    const FS = isNative && window.Capacitor.Plugins && window.Capacitor.Plugins.Filesystem;
    if (FS) {
      try {
        const b64 = await new Promise((ok, ko) => { const fr = new FileReader(); fr.onload = () => ok(String(fr.result).split(',')[1]); fr.onerror = ko; fr.readAsDataURL(blob); });
        await FS.writeFile({ path: 'PintaMapa/' + name, data: b64, directory: 'DOCUMENTS', recursive: true });
        hecha();
        if (msg) msg.innerHTML = `✅ Copia guardada en el móvil: <b>Documentos/PintaMapa/${name}</b> (${mb} MB). Si cambias de móvil, pásala al nuevo e impórtala.${falta ? '<br>⚠️ ' + PM.esc(falta) : ''}
          <button class="btn" id="bk-share" style="margin-top:6px;width:100%">📤 Guardarla también en otro sitio (Drive, correo…)</button>`;
        const sh = $('#bk-share');
        if (sh) sh.addEventListener('click', async () => { await PM.need('lib/mp4-muxer.js', 'js/replay.js'); if (await PM.replay.save(blob, name, 'Copia de PintaMapa') !== false && !data.fotosFallidas) { S().fueraT = Date.now(); PM.state.save(); } });
        return;
      } catch (e) { /* sin acceso a Documentos: se comparte como antes */ }
    }
    try {
      await PM.need('lib/mp4-muxer.js', 'js/replay.js');
      const r = await PM.replay.save(blob, name, 'Copia de PintaMapa');
      if (r === false) { if (msg) msg.textContent = PM.t('Copia cancelada: no se ha guardado.'); return; }
      hecha();
      if (msg) msg.textContent = `✅ Copia lista (${mb} MB). Guárdala donde quieras: en el móvil nuevo, impórtala.` + (falta ? ' ⚠️ ' + falta : '');
    } catch (e) { if (msg) msg.textContent = '❌ ' + PM.t('No se pudo guardar') + ': ' + ((e && e.message) || e); }
  }
  // Copia fuera del móvil (2-ene-2027): la de Documentos/PintaMapa se pierde con el móvil. Va por el menú de compartir de Android,
  // donde sale el Drive de cada uno: sin cuentas nuestras ni permisos sobre su Drive
  function copiaDrive() {
    openSheet(PM.t('Tu mapa, a salvo'), `<div class="pc">
      <svg class="pc-dib" viewBox="0 0 220 96" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <rect x="18" y="24" width="32" height="58" rx="6"/><path d="M31 75h6"/><path d="M62 53h32m-9-9 9 9-9 9" opacity=".55"/>
        <path d="M128 78h56a20 20 0 0 0 3-39.8a29 29 0 0 0-56-5.2a23 23 0 0 0-3 45z"/><path class="pc-pinta" stroke-width="3.4" d="M25 62l8-10 1-9 9-5"/><path class="pc-pinta" stroke-width="3.4" d="M143 55l10 10 19-21"/></svg>
      <p>${PM.t('Si pierdes el móvil o se rompe, con una copia en tu Drive recuperas tus calles, tus cartas y tus fotos.')}</p>
      <ol class="pc-pasos">${pasoLista(1, PM.t('Toca el botón y elige Drive'), PM.t('Si no usas Drive, vale cualquier otro sitio: el correo, Telegram…'))}${pasoLista(2, PM.t('Pulsa «Guardar»'), PM.t('Para recuperarla en otro móvil: Perfil → Ajustes → Importar copia.'))}</ol>
      <button class="btn on pc-ir" id="dr-ir">${PM.t('Guardar en Drive')}</button>
      <p class="muted" id="dr-msg" role="status">${S().fueraT ? PM.t('Última copia fuera del móvil:') + ' ' + new Date(S().fueraT).toLocaleString(PM.LOCALE) : PM.t('La copia lleva tus recorridos y tus fotos: guárdala solo en un sitio tuyo.')}</p></div>`, 'nav-profile');
    $('#dr-ir').addEventListener('click', async () => {
      const b = $('#dr-ir'), di = (t) => { if ($('#dr-msg')) $('#dr-msg').textContent = t; };
      if (b.disabled) return;
      b.disabled = true; di(PM.t('Preparando la copia…'));
      try {
        await PM.need('lib/mp4-muxer.js', 'js/replay.js');
        const d = await buildBackup(), falta = copiaIncompleta(d);
        const ok = await PM.replay.save(new Blob([JSON.stringify(d)], { type: 'application/json' }), nombreCopia(), PM.t('Copia de PintaMapa'));
        // (con fotos que no se pudieron leer no es una copia completa: no se apunta y se volverá a ofrecer)
        if (ok !== false && !d.fotosFallidas) { S().fueraT = Date.now(); PM.state.save(); }
        di(ok === false ? PM.t('No se ha guardado. Puedes volver a probar cuando quieras.') : PM.t('Listo. Te lo recordaré dentro de un mes, para que esté al día.') + (falta ? ' ' + falta : ''));
      } catch (e) { di(PM.t('No se pudo preparar la copia') + ': ' + ((e && e.message) || e)); }
      b.disabled = false;
    });
  }
  // (fecha local con hora y minuto: dos copias del mismo día ya no se pisan, y de madrugada no lleva la fecha de ayer —UTC—: DATA-03)
  function nombreCopia() { const d = new Date(); return `PintaMapa-${(PM.player ? PM.player.slug : 'partida')}-${PM.today()}-${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}.json`; }
  // ¿es una copia de PintaMapa sana? Se mira TODO antes de tocar la partida (una copia rota o manipulada se
  // rechaza entera, con un mensaje claro). Devuelve el motivo del rechazo o null.
  function copiaRota(d) {
    const obj = (o) => o && typeof o === 'object' && !Array.isArray(o);
    if (!obj(d) || d.app !== 'PintaMapa' || !obj(d.save)) return 'Este archivo no es una copia de PintaMapa';
    const s = d.save;
    for (const k of ['painted', 'landmarks', 'heat', 'paintedByTile', 'zonaCiudades', 'conqueredB', 'perfectB', 'barrioNames', 'citiesWon', 'cities', 'tileNames', 'achievements', 'cardInfo', 'cardPhotos', 'barrioCards', 'cityCards', 'setsDone', 'countries', 'cityRank', 'barrioRank', 'ciudadId', 'portadas'])
      if (s[k] != null && !obj(s[k])) return 'La copia está dañada (' + k + ')';
    if (s.walks != null && !Array.isArray(s.walks)) return 'La copia está dañada (walks)';
    if (s.stats != null && !obj(s.stats)) return 'La copia está dañada (stats)';
    if (s.xp != null && !(typeof s.xp === 'number' && isFinite(s.xp) && s.xp >= 0)) return 'La copia está dañada (xp)';
    for (const [id, r] of Object.entries(s.landmarks || {})) if (!obj(r) || typeof r.name !== 'string') return 'La copia está dañada (lugar ' + String(id).slice(0, 20) + ')';
    for (const w of s.walks || []) if (!obj(w) || !isFinite(w.start) || (w.track != null && !Array.isArray(w.track))) return 'La copia está dañada (paseos)';
    if (d.photos != null && !obj(d.photos)) return 'La copia está dañada (fotos)';
    for (const v of Object.values(d.photos || {})) if (typeof v !== 'string' || !v.startsWith('data:image/')) return 'La copia está dañada (fotos)';
    if (d.geo != null && !obj(d.geo)) return 'La copia está dañada (geo)';
    for (const o of Object.values(d.geo || {})) if (!obj(o)) return 'La copia está dañada (geo)';
    if (d.bgeo != null && !obj(d.bgeo)) return 'La copia está dañada (barrios)';
    // y la fusión se prueba aparte, sobre copias, antes de cambiar nada
    try {
      const prueba = PM.merge(PM.limpiarPartida(JSON.parse(JSON.stringify(s))), JSON.parse(JSON.stringify(S())));
      PM.levelInfo(prueba.xp || 0);
      for (const r of Object.values(prueba.landmarks || {})) if (!obj(r)) throw new Error('lugar');
    } catch (e) { return 'La copia no se puede combinar con tu partida (' + ((e && e.message) || e) + ')'; }
    return null;
  }
  // formas de lo pintado de una copia ({ zona: { tramo: [punto…] } }): solo las que se pueden dibujar
  function geoSano(g) {
    const out = {};
    for (const [k, o] of Object.entries(g || {})) {
      if (!o || typeof o !== 'object' || Array.isArray(o)) continue;
      const t = {};
      for (const [id, pts] of Object.entries(o)) if (Array.isArray(pts)) { const q = pts.filter(PM.puntoOk); if (q.length >= 2) t[id] = q; }
      if (Object.keys(t).length) out[k] = t;
    }
    return out;
  }
  // mete una copia de seguridad en la partida actual (se suma: no se borra nada). Devuelve lo que no se pudo poner:
  // { fotos, formas } (si la partida no se puede guardar, error y la partida sigue como estaba)
  async function importData(d) {
    const bad = copiaRota(d);
    if (bad) throw new Error(bad);
    const cur = S(), fotosAntes = PM.apuntesFoto(cur), merged = PM.merge(PM.limpiarPartida(d.save), cur);
    PM.state.replace(Object.assign({}, merged, { session: cur.session, pendingGeo: Object.assign({}, d.save.pendingGeo || {}, cur.pendingGeo || {}) }));
    if (!PM.state.flush()) {
      // (sin esto, la importación «fallida» se quedaba en la partida abierta y el siguiente guardado la escribía igualmente)
      PM.state.replace(cur);
      throw new Error(PM.t('No se pudo guardar la partida en el móvil (¿sin espacio?)'));
    }
    const res = { fotos: 0, formas: 0 };
    // fotos: solo la imagen de la versión que ha ganado (una copia vieja no pisa una foto más reciente de este móvil)
    const suya = PM.apuntesFoto(d.save);
    for (const [id, img] of Object.entries(d.photos || {})) {
      const mia = fotosAntes[id];
      if (mia && ((suya[id] && suya[id].t) || 0) < (mia.t || 0)) continue;
      try { await PM.cards.putPhoto(id, img); } catch (e) { res.fotos++; }
    }
    // formas de lo pintado y contornos de barrios: lo tuyo se ve al momento, también lo de zonas lejanas
    const geo = geoSano(d.geo), bg = PM.bgeoSano(d.bgeo);
    if (Object.keys(geo).length || Object.keys(bg).length) {
      try {
        const db = await geoDb(), entries = Object.entries(geo), prevMap = {};
        if (entries.length) {
          const txR = db.transaction('geo', 'readonly'), stR = txR.objectStore('geo');
          const vals = await Promise.all(entries.map(([k]) => idbReq(stR.get(k))));
          entries.forEach(([k], idx) => { prevMap[k] = vals[idx] || {}; });
        }
        const tx = db.transaction(['geo', 'meta'], 'readwrite'), st = tx.objectStore('geo');
        for (const [k, o] of entries) st.put(Object.assign({}, prevMap[k], o), k);
        if (Object.keys(bg).length) tx.objectStore('meta').put(Object.assign({}, bg, bgeo), 'barrios');
        await idbDone(tx);
      } catch (e) { res.formas = Object.keys(geo).length + Object.keys(bg).length; }   // (se recogerán solas, zona a zona, al volver a pasar: se avisa)
    }
    // (esto estaba después del return: los imprescindibles de la copia nunca llegaban al móvil nuevo)
    // contornos de ciudad de la copia: solo los que están bien (uno roto rompía después las consultas del mapa)
    if (d.cityinfo && typeof d.cityinfo === 'object') { try { const ci = JSON.parse(localStorage.getItem('pintamapa_cityinfo') || '{}'), buenos = {}; for (const [k, v] of Object.entries(d.cityinfo)) { const ok = PM.ciudadValida(v); if (ok) buenos[k] = ok; } localStorage.setItem('pintamapa_cityinfo', JSON.stringify(Object.assign({}, buenos, ci))); } catch (e) {} }
    return res;
  }
  function importBackup() {
    const inp = document.createElement('input'); inp.type = 'file'; inp.accept = '.json,application/json,.html,text/html';   // (también vale el archivo de «Ver en el ordenador»)
    inp.onchange = async () => {
      const f = inp.files[0]; if (!f) return;
      try {
        let d;
        await PM.need('js/archivo.js');
        try { d = PM.archivo.leer(await f.text()); } catch (e) { throw new Error('Este archivo no es una copia de PintaMapa'); }
        const bad = copiaRota(d);
        if (bad) throw new Error(bad);
        if (!confirm(`¿Importar la copia de «${PM.limpio(String(d.player || '?')).slice(0, 40)}» del ${new Date(+d.t || 0).toLocaleString(PM.LOCALE)}? Se sumará a tu partida actual (no se borra nada).`)) return;
        const r = await importData(d), parcial = [r.fotos ? PM.t('{n} foto(s) no se pudieron guardar', { n: r.fotos }) : '', r.formas ? PM.t('las formas de {n} zona(s) no se pudieron guardar (se recuperan al volver a pasar)', { n: r.formas }) : ''].filter(Boolean).join('; ');
        toast(parcial ? '⚠️ ' + PM.t('Copia importada, pero') + ' ' + parcial + '. ' + PM.t('Guarda el archivo para reintentarlo.') + ' ' + PM.t('Recargando…') : '✅ Copia importada. Recargando…', parcial ? 'warn' : 'ok', parcial ? 6000 : 2500);
        setTimeout(() => location.reload(), parcial ? 6000 : 1200);
      } catch (e) { toast('❌ ' + PM.esc(PM.t(e.message || String(e))), 'warn', 5000); }   // (el mensaje puede citar texto del archivo: nunca como HTML)
    };
    inp.click();
  }
  // «Ver en el ordenador» (2-ene-2027): cualquiera puede ver su mapa en grande sin cuentas ni contraseñas. Se manda a sí mismo
  // un archivo (correo, Drive, Telegram…) que se abre con doble clic; la partida va dentro y no pasa por ningún servidor nuestro
  function verEnPC() {
    const paso = (n, t, d) => `<li><span>${n}</span><div><b>${t}</b><small>${d}</small></div></li>`;
    openSheet(PM.t('Ver en el ordenador'), `<div class="pc">
      <svg class="pc-dib" viewBox="0 0 220 96" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <rect x="14" y="24" width="32" height="58" rx="6"/><path d="M27 75h6"/><rect x="104" y="8" width="102" height="66" rx="6"/><path d="M143 74l-4 12m28-12l4 12m-42 0h52"/>
        <path d="M58 53h32m-9-9 9 9-9 9" stroke-dasharray="none" opacity=".55"/>
        <g class="pc-pinta" stroke-width="3.4"><path d="M21 62l8-10 1-9 9-5"/><path d="M116 60l22-20 4-16m-4 16 26 6 12-24m-12 24 6 16 22-6"/></g></svg>
      <ol class="pc-pasos">${paso(1, PM.t('Envíate el archivo'), PM.t('Por correo, Drive, Telegram… como prefieras.'))}${paso(2, PM.t('En el ordenador, descárgalo y haz doble clic'), PM.t('Sale tu mapa en grande, con tus paseos y tus cartas.'))}</ol>
      <button class="btn on pc-ir" id="pc-ir">${PM.t('Enviarme mi mapa')}</button>
      <p class="muted" id="pc-msg" role="status">${PM.t('El archivo lleva tus recorridos y tus fotos: envíatelo solo a ti.')}</p>
      <p class="muted pc-web">${PM.t('O entra siempre en la misma web y abre allí el archivo. Se queda guardado en ese navegador:')} <b translate="no">luzferlux77.github.io/<wbr>pintamapa-app/<wbr>progreso.html</b></p></div>`, 'nav-profile');
    $('#pc-ir').addEventListener('click', async () => {
      const b = $('#pc-ir'), di = (t) => { if ($('#pc-msg')) $('#pc-msg').textContent = t; };
      if (b.disabled) return;
      b.disabled = true; di(PM.t('Preparando tu mapa…'));
      try {
        await PM.need('js/archivo.js', 'lib/mp4-muxer.js', 'js/replay.js');
        const d = await buildBackup(), falta = copiaIncompleta(d);
        const blob = new Blob([PM.archivo.hacer(d, { lang: PM.i18n.lang })], { type: 'text/html' });
        const ok = await PM.replay.save(blob, `PintaMapa-${PM.player ? PM.player.slug : 'partida'}-${PM.today()}.html`, PM.t('Mi mapa de PintaMapa'));
        di(ok === false ? PM.t('No se ha enviado. Puedes volver a probar cuando quieras.')
          : PM.t('Listo. Ahora ábrelo en el ordenador con doble clic. Cuando quieras verlo al día, envíatelo otra vez.') + (falta ? ' ' + falta : ''));
      } catch (e) { di(PM.t('No se pudo preparar el archivo') + ': ' + ((e && e.message) || e)); }
      b.disabled = false;
    });
  }
  // Sin nube: recordatorio suave para guardar una copia fuera del móvil (como mucho uno por semana, si la última tiene más de un mes)
  function backupReminder() {
    const s = S();
    if (PM.cloud.ready() || (s.stats.paintedM || 0) < 500 || !PM.isNative || Date.now() - (s.fueraT || 0) < 30 * 86400000) return;
    let last = 0; try { last = +localStorage.getItem('pintamapa_bkrem') || 0; } catch (e) {}
    if (Date.now() - last < 7 * 86400000 || document.getElementById('bk-banner')) return;
    // solo con el mapa libre: tapaba el resumen del paseo y las celebraciones (23-dic-2026). Si no lo está, se prueba más tarde
    if (session || document.hidden || document.querySelector('#sheet.show, #celebrate.show, #sobre, #fiesta')) { setTimeout(backupReminder, 60000); return; }
    try { localStorage.setItem('pintamapa_bkrem', String(Date.now())); } catch (e) {}
    const el = document.createElement('div');
    el.id = 'bk-banner'; el.className = 'cloud-banner-like';
    el.innerHTML = `<span><b>${PM.t('¿Y si pierdes el móvil?')}</b> ${PM.t('Guarda una copia de tu mapa en Drive.')}</span><button class="btn on">${PM.t('Guardar')}</button><button class="x" aria-label="${PM.t('Ahora no')}">✕</button>`;
    el.querySelector('.btn').addEventListener('click', () => { el.remove(); copiaDrive(); });
    el.querySelector('.x').addEventListener('click', () => el.remove());
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 20000);
  }

  // Tira visual de la semana actual (L M X J V S D): qué días has salido a pintar
  function weekStripHTML() {
    const s = S(), st = s.stats || {}, DAY = 86400000;
    const dk = (t) => { const d = new Date(t); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
    const activos = new Set((s.walks || []).map((w) => dk(w.start)));
    const hoy = PM.today();
    if (st.lastDay === hoy) activos.add(hoy);
    const t0 = new Date(); t0.setHours(12, 0, 0, 0);
    const dow = (t0.getDay() + 6) % 7;
    const mon = t0.getTime() - dow * DAY;
    const L = PM.inicialesSemana();
    return '<div class="hm-week" aria-label="Días pintados esta semana">' + L.map((lbl, i) => {
      const k = dk(mon + i * DAY), on = activos.has(k), esHoy = i === dow;
      return `<div class="hm-day${on ? ' on' : ''}${esHoy ? ' hoy' : ''}"><span>${lbl}</span><i>${on ? '✓' : (esHoy ? '•' : '')}</i></div>`;
    }).join('') + '</div>';
  }
  let seenMissionsDay = null;
  function updateNavBadges() {
    document.querySelectorAll('#nav button').forEach((b) => {
      if (!b.querySelector('.nav-dot')) { const i = document.createElement('i'); i.className = 'nav-dot'; i.setAttribute('aria-hidden', 'true'); b.appendChild(i); }
    });
    const bm = $('#nav-missions');
    if (bm && PM.player) {
      const d = G.ensureDaily();
      const casi = !d.chest && d.missions.some((m) => !m.done && m.goal > 0 && m.progress / m.goal >= 0.7);
      const nuevoDia = !d.chest && seenMissionsDay !== PM.today() && d.missions.some((m) => !m.done);
      bm.classList.toggle('dot-gold', !!d.chestReady);
      bm.classList.toggle('has-dot', !!(d.chestReady || casi || nuevoDia));
    }
  }

  // «Hoy» (mejora de interfaz 3, 2-dic-2026; antes «Misiones»): SOLO lo del día. Las tres misiones con su icono y un «Ir» cuando
  // hay adónde ir, el cofre como premio de las tres, los tesoros, y la temporada en una sola línea que abre su página. La semana
  // (L M X…) ya no sale aquí ni en el inicio: solo en Perfil → Esta semana, junto a sus cifras
  // iconos de línea de «Hoy» (rediseño del 7-dic-2026): a juego con los de la barra de abajo
  const HOY_IC = {
    tesoro: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.5 4h11l3.5 5-9 11L3 9z"/><path d="M3 9h18M9.5 4L8 9l4 11 4-11-1.5-5"/></svg>',
    temporada: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 7.5a1 1 0 0 1 1-1h15a1 1 0 0 1 1 1V10a2 2 0 0 0 0 4v2.5a1 1 0 0 1-1 1h-15a1 1 0 0 1-1-1V14a2 2 0 0 0 0-4z"/><path d="M14.5 7v2M14.5 11v2M14.5 15v2"/></svg>',
    paint: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14.5 4.5l5 5L11 18l-5-5z"/><path d="M6 13c-2 0-3 1.5-3 3.5V20h3.5c2 0 3.5-1 3.5-3"/></svg>',
    landmark: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 21s-6.5-6.1-6.5-11a6.5 6.5 0 0 1 13 0c0 4.9-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.4"/></svg>',
    combo: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13 2.5L5 13.5h6l-1 8 8-11h-6z"/></svg>',
    walk: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="6" cy="18.5" r="2.2"/><circle cx="18" cy="5.5" r="2.2"/><path d="M8.2 18.5h6.3a3.5 3.5 0 0 0 0-7h-5a3.5 3.5 0 0 1 0-7h6.3"/></svg>',
    repass: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12a8 8 0 0 1 13.7-5.6L20 8.5"/><path d="M20 4v4.5h-4.5"/><path d="M20 12a8 8 0 0 1-13.7 5.6L4 15.5"/><path d="M4 20v-4.5h4.5"/></svg>',
    photo: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 8h3l1.8-2.5h6.4L17 8h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z"/><circle cx="12" cy="13" r="3.6"/></svg>',
    ok: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
    cofre: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="8" width="17" height="4" rx="1"/><path d="M5 12v8h14v-8M12 8v12"/><path d="M12 8c-1.5-3.5-5.5-4-5.5-1.5S10 8 12 8zm0 0c1.5-3.5 5.5-4 5.5-1.5S14 8 12 8z"/></svg>',
    racha: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 21c-3.9 0-6.5-2.6-6.5-6.2 0-3.4 2.4-5.4 3.6-8.3.5 2 1.6 3 2.6 3.6.3-2.6 1.6-5 3.6-6.6-.3 2.9.9 4.6 2.2 6.4 1 1.4 1 2.6 1 4.9 0 3.6-2.6 6.2-6.5 6.2z"/></svg>',
  };
  function lugarMasCercano() {
    let lm = null, lmD = Infinity;
    for (const id in W.landmarks) {
      if (S().landmarks[id]) continue;
      const d = PM.geo.dist(pos, W.landmarks[id].pos);
      if (d < lmD) { lmD = d; lm = W.landmarks[id]; }
    }
    return lm;
  }
  function panelMissions() {
    seenMissionsDay = PM.today();
    const d = G.ensureDaily(), st = S().stats || {};
    const fmt = (m, v) => (m.type === 'paint' || m.type === 'walk' ? PM.fmtDist(v) : Math.round(v));
    const ahora = new Date(), med = new Date(ahora); med.setHours(24, 0, 0, 0);
    const minLeft = Math.max(1, Math.floor((med - ahora) / 60000));
    const hLeft = Math.floor(minLeft / 60), mLeft = minLeft % 60;
    const racha = PM.rachaViva(st);
    // HOY EN UN VISTAZO (rediseño del 7-dic-2026): tres anillos, uno por misión, y el cofre debajo que se llena con ellos; un solo
    // botón, el que toca ahora; debajo, en filas finas, el detalle. La racha y el reloj, en una línea
    const txt = (m) => (G.textoMision ? G.textoMision(m) : m.text);
    const pct = (m) => (m.done ? 100 : Math.min(100, m.progress / Math.max(1, m.goal) * 100));
    const hechas = d.missions.filter((m) => m.done).length;
    let html = `<div class="mis-head"><span class="mh-racha">${HOY_IC.racha}<b>${PM.t(racha === 1 ? '{n} día de racha' : '{n} días de racha', { n: racha })}</b>${st.shields ? `<span class="hm-shields" title="Escudos de racha (salvan 1 día sin salir)">🛡️ ${st.shields}</span>` : ''}</span>
      <span class="mis-timer">${PM.t('{h} h {m} min para mañana', { h: hLeft, m: String(mLeft).padStart(2, '0') })}</span></div>`;
    html += `<div class="hoy-anillos">${d.missions.map((m) => `<div class="hoy-an ${m.done ? 'ok' : ''}">
        <svg class="an" viewBox="0 0 44 44" aria-hidden="true"><circle class="an-t" cx="22" cy="22" r="19"/><circle class="an-p${pct(m) < 1 ? ' cero' : ''}" cx="22" cy="22" r="19" pathLength="100" style="stroke-dashoffset:${(100 - pct(m)).toFixed(1)}"/></svg>
        <span class="an-ic">${m.done ? HOY_IC.ok : HOY_IC[m.type] || HOY_IC.landmark}</span>
        <small>${esc(txt(m))}</small></div>`).join('')}</div>`;
    // el botón que toca: abrir el cofre si está listo; si no, la primera misión pendiente que tenga adónde ir
    const pend = d.missions.find((m) => !m.done && (m.type === 'landmark' ? lugarMasCercano() : m.type === 'photo' || !session));
    let cta = '';
    if (!d.chest && d.chestReady) cta = `<button class="btn primary hoy-cta" id="open-chest">${HOY_IC.cofre}<span>${PM.t('Abrir el cofre del día')}</span></button>`;
    else if (pend && pend.type === 'landmark') cta = `<button class="btn primary hoy-cta" data-ir="lugar">${HOY_IC.landmark}<span>${PM.t('Ir al lugar más cercano')}</span></button>`;
    else if (pend && pend.type === 'photo') cta = `<button class="btn primary hoy-cta" data-ir="album">${HOY_IC.photo}<span>${PM.t('Abrir el álbum')}</span></button>`;
    else if (pend) cta = `<button class="btn primary hoy-cta" data-ir="pintar"><svg class="s-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.6v12.8a1 1 0 0 0 1.5.86l10.4-6.4a1 1 0 0 0 0-1.72L9.5 4.74A1 1 0 0 0 8 5.6z"/></svg><span>${PM.t('Empezar a pintar')}</span></button>`;
    const pips = `<span class="cofre-pips" aria-label="${hechas} de ${d.missions.length}">${d.missions.map((m) => `<i class="${m.done ? 'ok' : ''}"></i>`).join('')}</span>`;
    html += `<div class="hoy-cofre ${d.chest ? 'abierto' : d.chestReady ? 'listo' : ''}">${HOY_IC.cofre}<div><b>${d.chest ? PM.t('Cofre del día abierto') : d.chestReady ? PM.t('¡Cofre del día listo!') : PM.t('Cofre del día')}</b>
      <small>${d.chest ? '+1.000' : d.chestReady ? '+1.000 + 🛡️' : PM.t('Se abre con las 3 misiones: +1.000 y un escudo de racha')}</small></div>${d.chest || d.chestReady ? '' : pips}</div>`;
    html += cta;
    // el detalle: qué pide cada una, cuánto llevas y lo que da
    html += `<div class="hoy-lista">${d.missions.map((m) => `<div class="hoy-fila ${m.done ? 'ok' : ''}"><span>${esc(txt(m))}</span><small>${m.done ? PM.t('hecha') : `${fmt(m, m.progress)} / ${fmt(m, m.goal)}`}</small><em>+${m.reward}</em></div>`).join('')}</div>`;
    // tesoros del día: cuántos llevas y un botón que fija el más cercano en el radar
    const TH = tesorosHoy();
    if (TH && TH.items.length) {
      const cog = TH.items.filter((x) => x && x.ok).length, quedan = TH.items.filter((x) => x && !x.ok && PM.puntoOk(x.pos));
      // (una línea como la de la temporada: toda ella lleva al más cercano)
      html += `<${quedan.length ? 'button id="ir-tesoro"' : 'div'} class="hoy-temp hoy-tes ${quedan.length ? '' : 'ok'}">${quedan.length ? HOY_IC.tesoro : HOY_IC.ok}<div><b>${PM.t('Tesoros de hoy')}</b>
        <small>${quedan.length ? PM.t('Lo que hay dentro no se sabe hasta llegar.') : PM.t('Todos encontrados')}</small></div><small>${cog}/${TH.items.length}</small>${quedan.length ? '<em>›</em></button>' : '</div>'}`;
    }
    // la temporada, en una línea fina que abre su página
    if (PM.temporada) {
      const E = PM.temporada.estado(S());
      html += `<button class="hoy-temp" id="hoy-temp">${HOY_IC.temporada}<div><b>${PM.t('Temporada de {m}', { m: PM.t(E.mes) })}</b>
        <i class="hoy-temp-bar"><em style="width:${(Math.min(E.esc, E.total) / E.total * 100).toFixed(1)}%"></em></i></div><small>${E.esc}/${E.total}</small><em>›</em></button>`;
    }
    openSheet('Hoy', html, 'nav-missions');
    updateNavBadges();
    document.querySelectorAll('#sheet [data-ir]').forEach((b) => b.addEventListener('click', () => {
      const ir = b.dataset.ir;
      if (ir === 'album') { panelAlbum(); return; }
      if (ir === 'pintar') { closeSheet(); if (!session) startSession(); return; }
      const lm = lugarMasCercano(); if (!lm) return;
      huntTarget = { id: lm.id, name: lm.name, emoji: lm.emoji, pos: lm.pos, rarity: lm.rarity };
      closeSheet(); updateRadar(); map.easeTo({ center: ll(lm.pos), duration: 700 });
      toast('🎯 Objetivo fijado: sigue la flecha del radar', 'gold', 3500);
    }));
    if ($('#hoy-temp')) $('#hoy-temp').addEventListener('click', panelTemporada);
    if ($('#ir-tesoro')) $('#ir-tesoro').addEventListener('click', () => {
      const q = tesorosHoy().items.filter((x) => x && !x.ok && PM.puntoOk(x.pos)).sort((a, b) => PM.geo.dist(pos, a.pos) - PM.geo.dist(pos, b.pos))[0];
      if (!q) return;
      huntTarget = { id: null, name: PM.t('Tesoro escondido'), emoji: '🎁', pos: q.pos }; closeSheet(); updateRadar();
      map.easeTo({ center: ll(q.pos), duration: 700 });
    });
    if ($('#open-chest')) $('#open-chest').addEventListener('click', () => {
      if (G.openChest()) { updateHUD(); updateNavBadges(); panelMissions(); }
    });
  }
  // la temporada en su propia página (se abre desde «Hoy»): la pista de escalones, el próximo premio y cómo se sube
  function panelTemporada() {
    if (!PM.temporada) return;
    const E = PM.temporada.estado(S());
    openSheet('🎟️ ' + PM.t('Temporada de {m}', { m: PM.t(E.mes) }), `<button class="sheet-back" id="temp-atras">‹ Hoy</button>${temporadaHTML()}
      <p class="muted">${PM.t('Cada temporada dura un mes: 30 escalones que se suben con los puntos que ganas ese mes. Por el camino hay escudos de racha, un color de pintura, un icono para el mapa y la insignia de campeón. Los colores, los iconos y las insignias se quedan para siempre.')}</p>`, 'nav-missions');
    $('#temp-atras').addEventListener('click', panelMissions);
  }

  // Tocar el nivel: por qué tienes ese nivel, cuánto falta, de dónde vienen tus puntos y la escalera de rangos
  function panelLevel() {
    const s = S(), lp = G.levelProgress();
    const nf = PM.fmtNum;
    const from = PM.xpForLevel(lp.level), to = PM.xpForLevel(lp.level + 1);
    const LBL = { paint: '🖌️ Pintar calles nuevas', landmark: '📸 Capturar lugares', revisit: '🔁 Volver a lugares', conquest: '🚩 Conquistar barrios',
      perfect: '💯 Barrios al 100 %', city: '👑 Conquistar ciudades', mission: '🎯 Misiones diarias', chest: '🎁 Cofre diario', set: '🗂️ Colecciones',
      photo: '📷 Fotos de cromos', rank: '🏅 Rangos de barrio', shiny: '✨ Cartas brillantes', tesoro: '🎁 Tesoros del día', can: '🪣 Botes (antiguos)', bones: '🦴 Huesos (antiguos)', mystery: '🕵️ Calles misteriosas (antiguas)', otros: '✨ Otros' };
    const by = Object.assign({}, s.xpBy || {});
    const known = Object.values(by).reduce((a, b) => a + b, 0);
    if (s.xp - known > 0) by.antes = s.xp - known;   // puntos de antes de que se registrara el desglose
    LBL.antes = '🕰️ Antes de esta versión';
    const rows = Object.entries(by).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
    const ladder = [{ name: 'Niveles 1–99', icon: '⭐', from: 1 }, ...PM.LEVEL_TIERS.map((t, i) => ({ name: t.name + ' 1–100', icon: t.icon, from: 100 + i * 100, color: t.color }))];
    openSheet(`${lp.tier ? lp.tier.icon : '⭐'} Nivel ${lp.label}`, `
      <div class="lvl-big"><b style="${lp.tier ? 'color:' + lp.tier.color : ''}">${lp.short}</b><div><h2>Nivel ${lp.label}</h2><p class="muted">${nf(s.xp)} puntos en total</p></div></div>
      <div class="bar big"><i style="width:${(lp.pct * 100).toFixed(1)}%"></i></div>
      <p>${lp.max ? '🏆 ¡Has llegado al nivel máximo!' : `Te faltan <b>${nf(lp.need - lp.cur)} puntos</b> para el nivel <b>${lp.nextLabel}</b>.`}</p>
      <h4>¿Por qué este nivel?</h4>
      <p class="muted">Tu nivel depende solo de tus <b>puntos totales</b>. El nivel ${lp.label} empieza en ${nf(from)} puntos${lp.max ? '' : ` y el ${lp.nextLabel} en ${nf(to)}`}. Cada nivel pide algo más que el anterior.</p>
      <h4>De dónde vienen tus puntos</h4>
      ${rows.map(([k, v]) => `<div class="xprow"><span>${LBL[k] || esc(k)}</span><b>${nf(v)}</b><div class="bar"><i style="width:${(v / Math.max(1, s.xp) * 100).toFixed(1)}%"></i></div></div>`).join('') || '<p class="muted">Aún no tienes puntos: ¡sal a pintar!</p>'}
      <h4>Cómo ganar más puntos</h4>
      <ul class="xphow">
        <li>🖌️ <b>Pintar calle nueva</b>: 10 pts cada 12 m · el combo multiplica hasta ×3 · junto a un lugar ×2</li>
        <li>📸 <b>Capturar un lugar</b>: 100 (común) · 200 (raro) · 300 (épico) · 500 (legendario)</li>
        <li>⭐ <b>Imprescindibles</b> de cada ciudad: valen el doble · ✨ <b>carta brillante</b> (1 de cada 50): el doble otra vez</li>
        <li>🔁 <b>Volver a un lugar</b> (cada día): +20 % de sus puntos</li>
        <li>🚩 <b>Conquistar un barrio</b> (60 %, bronce): +2.000 · plata (80 %) +1.000 · oro (90 %) +1.500 · al 100 %: +1.000 · 🏆 leyenda (100 % y todos sus lugares): +3.000</li>
        <li>👑 <b>Conquistar una ciudad</b> (70 %, bronce): +25.000 · plata (80 %) +10.000 · oro (90 %) +15.000</li>
        <li>🎯 <b>Misiones del día</b> y 🎁 cofre al completarlas todas: +1.000</li>
        <li>🗂️ <b>Colecciones</b>: 300 · 1.000 · 3.000 · 📷 tu foto en un cromo</li>
      </ul>
      <h4>Escalera de niveles</h4>
      <div class="ladder">${ladder.map((r, i) => {
        const nextFrom = ladder[i + 1] ? ladder[i + 1].from : PM.LEVEL_MAX + 1;
        const here = lp.level >= r.from && lp.level < nextFrom, done = lp.level >= nextFrom;
        return `<div class="${here ? 'here' : done ? 'done' : ''}"><span style="${r.color ? 'color:' + r.color : ''}">${r.icon}</span><b>${r.name}</b><small>${done ? '✓' : here ? 'estás aquí' : 'desde ' + nf(PM.xpForLevel(r.from)) + ' pts'}</small></div>`;
      }).join('')}</div>`);
  }
  $('#hud .lvl').addEventListener('click', panelLevel);
  $('#hud .xp').addEventListener('click', panelLevel);

  // ---------------- Logros: agrupados por categoría, con barra de progreso y «casi lo tienes» ----------------
  const ACH_CATS = [
    { id: 'pin', name: 'Pintar y andar', ic: '🖌️', re: /^(primera_brocha|km\d|pinta|anda|sendero|habitual|largo|paseos|horas|combo)/ },
    { id: 'lug', name: 'Lugares y cartas', ic: '🏛️', re: /^(primer_sello|coleccionista|enciclopedia|peregrino|alcalde|leyenda$|captura|k[a-z]|legend|epico|raro|brillo|imprescindible|fiel|colec|fotografo|reportero|fotos)/ },
    { id: 'bar', name: 'Barrios y ciudades', ic: '🚩', re: /^(conquistador|senor_barrios|perfeccionista|rey_ciudad|barrios|perfecto|reyes|plata|oro|ciudadplata|ciudadoro|leyendab|viajero)/ },
    { id: 'con', name: 'Constancia', ic: '🔥', re: /^(madrugador|noctambulo|racha|dias)/ },
    { id: 'niv', name: 'Nivel y puntos', ic: '⭐', re: /^(nivel|puntos)/ },
  ];
  let achOpen = null;
  function panelAchievements() {
    const s = S(), all = Object.entries(G.ACHIEVEMENTS), got = s.achievements || {};
    const n = all.filter(([id]) => got[id]).length;
    const prog = (a) => { try { return a.prog ? a.prog(s) : 0; } catch (e) { return 0; } };
    const catOf = (id) => (ACH_CATS.find((c) => c.re.test(id)) || { id: 'otr' }).id;
    const groups = {}; all.forEach(([id, a]) => (groups[catOf(id)] = groups[catOf(id)] || []).push([id, a]));
    const cats = ACH_CATS.concat([{ id: 'otr', name: 'Otros', ic: '🎖️' }]).filter((c) => groups[c.id]);
    const near = all.filter(([id, a]) => !got[id] && prog(a) >= 0.4 && prog(a) < 1).sort((x, y) => prog(y[1]) - prog(x[1])).slice(0, 5);
    const stamp = ([id, a]) => { const p = got[id] ? 1 : prog(a); return `<div class="stamp ach ${got[id] ? '' : 'locked'}"><div>${got[id] ? a.icon : '🔒'}</div><b>${a.name}</b><small>${a.desc}</small>${!got[id] && p > 0 ? `<i class="ach-bar"><em style="width:${Math.round(p * 100)}%"></em></i>` : ''}</div>`; };
    let html = `<div class="ach-top"><div class="ach-ring" style="--p:${(n / all.length * 100).toFixed(1)}"><b>${n}</b><small>de ${all.length}</small></div><p>Logros conseguidos. Toca una categoría para verla.</p></div>`;
    if (near.length) html += `<h4>🎯 Casi lo tienes</h4>` + near.map(([id, a]) => `<div class="mission"><div class="mt">${a.icon} ${a.name}<span>${Math.round(prog(a) * 100)} %</span></div><div class="bar"><i style="width:${Math.round(prog(a) * 100)}%"></i></div><small>${a.desc}</small></div>`).join('');
    html += cats.map((c) => { const L = groups[c.id], g = L.filter(([id]) => got[id]).length; return `<details class="ach-cat" data-c="${c.id}" ${achOpen === c.id ? 'open' : ''}><summary><span>${c.ic}</span><b>${c.name}</b><em>${g}/${L.length}</em><i class="ach-bar"><em style="width:${Math.round(g / L.length * 100)}%"></em></i></summary>
      <div class="grid">${L.slice().sort((x, y) => (!!got[y[0]] - !!got[x[0]]) || prog(y[1]) - prog(x[1])).map(stamp).join('')}</div></details>`; }).join('');
    openSheet(`🏆 Logros ${n}/${all.length}`, html);
    document.querySelectorAll('.ach-cat').forEach((d) => d.addEventListener('toggle', () => { if (d.open) { achOpen = d.dataset.c; document.querySelectorAll('.ach-cat').forEach((o) => { if (o !== d) o.open = false; }); } }));
  }

  // ---------------- Perfil: cabecera + accesos rápidos + pestañas (Resumen · Récords · Ciudades · Ajustes) ----------------
  let profTab = 'res';
  // El mapa del perfil: lo pintado en la ciudad donde más has pintado, en tu color, sobre sus calles en gris. Se dibuja de dentro
  // afuera en 0,9 s la primera vez (con «reducir movimiento», de golpe)
  function pintaMapaPerfil(cv) {
    const box = cv.parentElement, Wc = box.clientWidth, Hc = box.clientHeight, dpr = Math.min(2, devicePixelRatio || 1);
    if (!Wc || !Hc) return;
    cv.width = Wc * dpr; cv.height = Hc * dpr;
    const x = cv.getContext('2d'); x.scale(dpr, dpr);
    const all = paintedAll().filter((pc) => pc && pc.pts && pc.pts.length > 1);
    if (!all.length) return;
    const ciudadDe = (pc) => { try { return (W.cityAt && W.cityAt(pc.mid)) || ''; } catch (e) { return ''; } };
    const porC = {}; all.forEach((pc) => { const c = ciudadDe(pc); porC[c] = (porC[c] || 0) + (pc.len || 1); });
    const ciudad = Object.entries(porC).sort((u, v) => v[1] - u[1])[0][0];
    const mios = all.filter((pc) => ciudadDe(pc) === ciudad);
    if ($('#pf-mapa-c') && ciudad) $('#pf-mapa-c').textContent = ciudad;
    let a = 90, b = -90, l = 180, r = -180;
    mios.forEach((pc) => pc.pts.forEach((q) => { a = Math.min(a, q[0]); b = Math.max(b, q[0]); l = Math.min(l, q[1]); r = Math.max(r, q[1]); }));
    const k = Math.cos((a + b) / 2 * Math.PI / 180), padX = 22, padTop = 34, padBot = 70;
    const sx = Math.max(0.0012, (r - l) * k), sy = Math.max(0.0012, b - a);
    const sc = Math.min((Wc - padX * 2) / sx, (Hc - padTop - padBot) / sy);
    const cx = (l + r) / 2, cy = (a + b) / 2, ox = Wc / 2, oy = padTop + (Hc - padTop - padBot) / 2;
    const P = (q) => [ox + (q[1] - cx) * k * sc, oy - (q[0] - cy) * sc];
    const dentro = (q) => { const [px, py] = P(q); return px > -20 && px < Wc + 20 && py > -20 && py < Hc + 20; };
    const calles = []; for (const id in W.pieces) { const pc = W.pieces[id]; if (pc && pc.pts && !pc.trail && dentro(pc.mid)) calles.push(pc); }
    const linea = (pc) => { x.beginPath(); pc.pts.forEach((q, i) => { const [px, py] = P(q); i ? x.lineTo(px, py) : x.moveTo(px, py); }); x.stroke(); };
    const col = S().color || '#2563eb';
    const orden = mios.map((pc) => [pc, Math.hypot(pc.mid[0] - cy, (pc.mid[1] - cx) * k)]).sort((u, v) => u[1] - v[1]).map((u) => u[0]);
    const dibuja = (f) => {
      x.clearRect(0, 0, Wc, Hc); x.lineCap = x.lineJoin = 'round';
      x.strokeStyle = 'rgba(128, 134, 145, .28)'; x.lineWidth = 1.6; calles.forEach(linea);
      const n = Math.ceil(orden.length * f), ya = orden.slice(0, n);
      x.strokeStyle = col; x.globalAlpha = 0.22; x.lineWidth = 9; ya.forEach(linea);
      x.globalAlpha = 1; x.lineWidth = 3.2; ya.forEach(linea);
    };
    if (reduceMotion || pintaMapaPerfil.visto) { dibuja(1); return; }
    pintaMapaPerfil.visto = true;
    const t0 = performance.now();
    requestAnimationFrame(function paso(now) {
      if (!cv.isConnected) return;
      const f = Math.min(1, (now - t0) / 900); dibuja(1 - Math.pow(1 - f, 3));
      if (f < 1) requestAnimationFrame(paso);
    });
  }
  function profileData() {
    const s = S(), st = s.stats, walks = (s.walks || []).slice();
    const DAY = 86400000, dk = (t) => { const d = new Date(t); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
    const days = {};
    walks.forEach((w) => { const k = dk(w.start), d = days[k] || (days[k] = { walked: 0, painted: 0 }); d.walked += w.st.walked || 0; d.painted += w.st.painted || 0; });
    let maxStreak = 0, cur = 0, prev = null;
    Object.keys(days).sort().forEach((k) => { const t = new Date(k + 'T12:00').getTime(); cur = prev != null && Math.round((t - prev) / DAY) === 1 ? cur + 1 : 1; maxStreak = Math.max(maxStreak, cur); prev = t; });
    const t0 = new Date(); t0.setHours(0, 0, 0, 0);
    const mon = t0.getTime() - ((t0.getDay() + 6) % 7) * DAY;
    const wk = walks.filter((w) => w.start >= mon);
    const sum = (ws, f) => ws.reduce((x, w) => x + (f(w) || 0), 0);
    const best = (f) => walks.slice().sort((x, y) => f(y) - f(x))[0];
    // Solo paseos a pie/corriendo reales (≥ 500 m, ≥ 1 min en movimiento y ritmo humano ≥ 2:30 /km; excluye saltos GPS/vehículo)
    const timed = walks.filter((w) => { const m = w.st.walked || 0, ms = PM.movingMs(w); return m > 500 && ms >= 60000 && ms / (m / 1000) >= 150000; });
    const fastest = timed.slice().sort((x, y) => PM.movingMs(x) / x.st.walked - PM.movingMs(y) / y.st.walked)[0];
    const bestDay = Object.entries(days).sort((x, y) => y[1].painted - x[1].painted)[0];
    const lms = Object.values(s.landmarks || {});
    const byR = ['legendario', 'epico', 'raro', 'comun'].map((r) => ({ r, n: lms.filter((l) => l.rarity === r).length }));
    const nAch = Object.keys(s.achievements || {}).filter((k) => G.ACHIEVEMENTS[k]).length;
    const first = walks.length ? walks.reduce((m, w) => (w.start < m ? w.start : m), Infinity) : null;
    return { s, st, walks, days, mon, maxStreak: Math.max(maxStreak, st.streak || 0), wk, sum, best, fastest, bestDay, lms, byR, nAch, first,
      movAll: sum(walks, (w) => PM.movingMs(w)), movWk: sum(wk, (w) => PM.movingMs(w)) };
  }
  function panelProfile() {
    if (!['res', 'est', 'cit', 'aj'].includes(profTab)) profTab = 'res';   // («Récords» pasó a Paseos)
    const D = profileData(), s = D.s, st = D.st, lp = G.levelProgress();
    const pace = (ms, m) => { if (!m || m < 50) return '—'; const sec = Math.round(ms / 1000 / (m / 1000)); return Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0') + ' /km'; };
    const dur = (ms) => { const m = Math.round(ms / 60000); return m >= 60 ? Math.floor(m / 60) + ' h ' + (m % 60) + ' min' : m + ' min'; };
    const card = (title, inner, extra) => `<div class="pf-card"><h5>${title}${extra ? `<span>${extra}</span>` : ''}</h5>${inner}</div>`;
    const RC = { comun: '#9aa4b2', raro: '#3fa9ff', epico: '#b65cff', legendario: '#ffb700' };
    // cabecera
    let html = `<div class="pf-head">
      <div class="av-wrap">${FUN ? FUN.avatarHTML('avatar') : `<div class="avatar" style="background:${s.color}">🖌️</div>`}<button id="av-edit" class="av-edit" aria-label="Cambiar foto de perfil"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 8.6A2.4 2.4 0 0 1 6.4 6.2h1.7l1.2-1.7a1.5 1.5 0 0 1 1.2-.6h3a1.5 1.5 0 0 1 1.2.6l1.2 1.7h1.7A2.4 2.4 0 0 1 20 8.6v7.8a2.4 2.4 0 0 1-2.4 2.4H6.4A2.4 2.4 0 0 1 4 16.4z"/><circle cx="12" cy="12.4" r="3.3"/></svg></button></div>
      <div class="pf-who"><h2>${PM.player ? esc(PM.player.name) : 'Pintor'}</h2>
        <button class="pf-lvl" id="pf-lvl">${lp.tier ? lp.tier.icon + ' ' : '⭐ '}Nivel ${lp.label} ›</button>
        <div class="pf-xp"><i style="width:${(lp.pct * 100).toFixed(1)}%"></i></div>
        <small>${PM.fmtNum(s.xp)} pts · ${lp.max ? '¡nivel máximo!' : `faltan ${PM.fmtNum(lp.need - lp.cur)} para el ${lp.nextLabel}`}</small>
        ${D.first ? `<small class="pf-since">Pintando desde ${new Date(D.first).toLocaleDateString(PM.LOCALE, { month: 'long', year: 'numeric' })} · 🔥 ${PM.rachaViva(st)} día${PM.rachaViva(st) === 1 ? '' : 's'} de racha${st.shields ? ` · 🛡️ ${st.shields}` : ''}</small>` : ''}</div></div>
      <div class="pf-tabs">${[['res', 'Tú'], ['est', 'Tu estilo'], ['cit', 'Ciudades'], ['aj', 'Ajustes']].map(([k, l]) => `<button data-tab="${k}" class="${profTab === k ? 'on' : ''}">${l}</button>`).join('')}</div>`;

    // (v0.9: tres pestañas y sin accesos rápidos. Paseos, Álbum y Misiones están en la barra de abajo; Logros y el vídeo de la
    // semana, en el Resumen; el póster, en Ciudades —uno por ciudad—; los récords, en Paseos)
    if (profTab === 'res') {
      // TU MAPA DE PROTAGONISTA (rediseño del 7-dic-2026): lo que has pintado, dibujado; una cifra grande y lo demás en una línea.
      // La semana cuenta también el paseo en marcha (antes «Esta semana 0 m» con «En total 104 m» a mitad de un paseo)
      const enCurso = session && session.start >= D.mon ? session.st : null;
      const semP = D.sum(D.wk, (w) => w.st.painted) + (enCurso ? enCurso.painted || 0 : 0), semA = D.sum(D.wk, (w) => w.st.walked) + (enCurso ? enCurso.walked || 0 : 0);
      const semN = D.wk.length + (enCurso ? 1 : 0), semT = D.movWk + (enCurso ? sessionElapsed() : 0);
      html += `<div class="pf-mapa ${st.paintedM > 0 ? '' : 'vacio'}"><canvas id="pf-mapa" aria-hidden="true"></canvas><span class="pf-mapa-c" id="pf-mapa-c"></span>
        <div class="pf-mapa-t"><b>${PM.fmtDist(st.paintedM || 0)}</b><small>${st.paintedM > 0 ? PM.t('de calles pintadas') : PM.t('Tu mapa empieza con tu primer paseo')}</small></div></div>`;
      const cifra = (v, l, act) => `<button class="pf-cifra" ${act ? `data-act="${act}"` : 'disabled'}><b>${v}</b><small>${l}</small></button>`;
      html += `<div class="pf-cifras">${cifra(PM.fmtNum(D.walks.length), D.walks.length === 1 ? PM.t('paseo') : PM.t('paseos'), 'walks')}${cifra(PM.fmtNum(D.lms.length), D.lms.length === 1 ? PM.t('lugar') : PM.t('lugares'), 'album')}${cifra(PM.fmtNum(Object.keys(s.conqueredB || {}).length), PM.t('barrios'), 'cit')}${cifra(dur(D.movAll), PM.t('andando'))}</div>`;
      html += `<div class="pf-semana"><div class="pf-semana-h"><b>${PM.t('Esta semana')}</b><small>${semN ? `${PM.fmtDist(semP)} ${PM.t('pintados')} · ${PM.fmtDist(semA)} ${PM.t('andados')} · ${dur(semT)}` : PM.t('Aún sin paseos')}</small></div>${weekStripHTML()}</div>`;
      html += `<button class="pf-fila" id="pf-ach"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 4h8v5a4 4 0 0 1-8 0z"/><path d="M8 6H5a3 3 0 0 0 3 4M16 6h3a3 3 0 0 1-3 4M12 13v4M8.5 20.5h7M10 17h4l.5 3.5h-5z"/></svg><div><b>${PM.t('Logros')}</b><small>${PM.t('{a} de {b} conseguidos', { a: D.nAch, b: Object.keys(G.ACHIEVEMENTS).length })}</small></div><em>›</em></button>`;
      html += `<button class="pf-fila" id="pf-week"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="M10 9.2v5.6l4.6-2.8z"/></svg><div><b>${PM.t('Tu semana en vídeo')}</b><small>${PM.t('La semana pasada, de lunes a domingo, animada para compartir')}</small></div><em>›</em></button>`;
      if (PM.isNative) html += `<button class="pf-fila" id="pf-pc"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8.5 20h7M12 16v4"/></svg><div><b>${PM.t('Ver en el ordenador')}</b><small>${PM.t('Tu mapa en pantalla grande, sin cuentas ni contraseñas')}</small></div><em>›</em></button>`;
      if ((s.insignias || []).length) html += card('🏅 ' + PM.t('Insignias'), `<div class="insignias">${s.insignias.map((x) => `<span class="insignia">${esc(x.ic)} ${esc(PM.t(x.txt))}</span>`).join('')}</div>`, '');
    }
    // «Tu estilo» (mejora de interfaz 5, 2-dic-2026): colores e iconos como una taquilla. Arriba, cómo te ves en el mapa; debajo lo
    // que tienes, y lo bloqueado plegado («🔒 +12 por desbloquear»). Antes, en el Resumen, los candados ocupaban media pantalla
    if (profTab === 'est') {
      const curPtr = G.currentPointer();
      html += `<div class="est-prev" aria-hidden="true"><svg viewBox="0 0 300 70" preserveAspectRatio="none"><path d="M10 52 C 70 52, 90 18, 150 22 S 230 50, 262 30" fill="none" stroke="${esc(s.color)}" stroke-width="12" stroke-linecap="round"/></svg><span class="est-ptr">${esc(curPtr)}</span></div>`;
      const taquilla = (items, locked, boton, quien) => {
        const L = items.filter((x) => lp.level < x.lvl);
        const sig = L.slice().sort((x, y) => x.lvl - y.lvl)[0];
        return boton(items.filter((x) => lp.level >= x.lvl), false) + (L.length ? `<details class="est-lock"><summary>🔒 ${PM.t('+{n} por desbloquear', { n: L.length })}<small>${PM.t('el siguiente, en el nivel {l}', { l: sig.lvl })}</small></summary><div class="${quien}">${boton(L, true)}</div></details>` : '');
      };
      const bColor = (L, locked) => L.map((c) => `<button class="color ${s.color === c.c ? 'sel' : ''}" ${locked ? 'disabled' : ''} data-c="${c.c}" style="background:${c.c}" title="${c.name}" aria-label="${c.name}${locked ? ' (nivel ' + c.lvl + ')' : ''}">${locked ? '🔒' + c.lvl : ''}</button>`).join('');
      const bPtr = (L, locked) => L.map((p) => `<button class="ptr-btn ${curPtr === p.ic ? 'sel' : ''}" ${locked ? 'disabled' : ''} data-p="${p.ic}" title="${p.name}" aria-label="${p.name}${locked ? ' (nivel ' + p.lvl + ')' : ''}">${locked ? '🔒' + p.lvl : p.ic}</button>`).join('');
      const temp = (s.coloresTemporada || []).filter((c) => /^#[0-9a-f]{6}$/i.test(c.c)).map((c) => `<button class="color temp ${s.color === c.c ? 'sel' : ''}" data-c="${c.c}" style="background:${c.c}" title="${esc(c.name)}" aria-label="${esc(c.name)}">🎟️</button>`).join('');
      const tempP = (s.punterosTemporada || []).map((p) => `<button class="ptr-btn temp ${curPtr === p ? 'sel' : ''}" data-p="${esc(p)}" title="${esc(PM.t('Icono de temporada'))}">${esc(p)}</button>`).join('');
      const abiertos = (L) => L.filter((x) => lp.level >= x.lvl).length;
      const tuyos = (n) => (n === 1 ? PM.t('1 tuyo') : PM.t('{n} tuyos', { n }));
      html += card('🎨 Color de tu pintura', `<div class="colors">${bColor(G.COLORS.filter((c) => lp.level >= c.lvl), false)}${temp}</div>` + taquilla(G.COLORS, true, (L, lk) => (lk ? bColor(L, true) : ''), 'colors'), tuyos(abiertos(G.COLORS) + (s.coloresTemporada || []).length));
      html += card('🧭 Icono en el mapa', `<div class="pointers">${bPtr(G.POINTERS.filter((p) => lp.level >= p.lvl), false)}${tempP}</div>` + taquilla(G.POINTERS, true, (L, lk) => (lk ? bPtr(L, true) : ''), 'pointers'), tuyos(abiertos(G.POINTERS) + (s.punterosTemporada || []).length));
      html += `<p class="muted est-nota">${PM.t('Se desbloquean subiendo de nivel. Los de temporada 🎟️ se ganan en la temporada de cada mes.')}</p>`;
    }
    if (profTab === 'cit') {
      const cities = {};
      for (const k in s.tileNames) { const c = s.tileNames[k].city; if (c) cities[c] = true; }
      for (const z of Object.values(s.zonaCiudades || {})) for (const c in z || {}) cities[c] = true;
      const todas = Object.keys(cities).map((c) => [c, G.cityProgress(c)]).sort((x, y) => y[1].painted - x[1].painted);
      // (solo las ciudades donde has pintado algo: las que solo has cruzado salían a 0,00 % y llenaban la lista)
      const cl = todas.filter(([, cp]) => cp.painted > 0), sinPintar = todas.length - cl.length;
      if (cl.length) html += `<button class="pf-week pf-poster" id="pf-poster"><span>🖼️</span><div><b>Póster de tu mapa</b><small>Cada ciudad con sus calles pintadas, en alta resolución, para imprimir o compartir</small></div><em>▶</em></button>`;
      html += card('🏙️ Tus ciudades', (cl.length ? cl.map(([c, cp]) => `<div class="mission"><div class="mt">${s.citiesWon[c] ? PM.RANKS[(s.cityRank || {})[c] || 0].ic : '🏙️'} ${esc(c)}<span>${PM.dec(cp.pct * 100, 2)} % <button class="ci-poster" data-poster="${esc(c)}" aria-label="Póster de ${esc(c)}" title="Póster de ${esc(c)}">🖼️</button></span></div>
          <div class="bar"><i style="width:${Math.min(100, cp.pct / PM.CONQ.city * 100)}%"></i></div>
          <small>${PM.fmtDist(cp.painted)} de ${cp.total ? PM.fmtDist(cp.total) : '?'} · ${(() => { const rk = PM.rankFor('city', cp.pct), nx = PM.RANK_MIN.city[rk + 1]; return (rk >= 0 ? `${PM.RANKS[rk].ic} ${PM.RANKS[rk].name} · ` : '') + (nx ? 'faltan ' + (cp.total ? PM.fmtDist(Math.max(0, cp.total * nx - cp.painted)) : '?') + ` para ${Math.round(nx * 100)} %` : '¡oro conseguido!'); })()}</small></div>`).join('') : '<p class="muted">Sal a pintar y aquí verás tus ciudades.</p>')
        + (sinPintar ? `<p class="muted">${sinPintar === 1 ? 'Y 1 ciudad más por la que has pasado sin pintar.' : PM.t('Y {n} ciudades más por las que has pasado sin pintar.', { n: sinPintar })}</p>` : ''), 'conquista 70 % · plata 80 · oro 90');
      const bc = Object.entries(s.barrioCards || {}).map(([id, v]) => Object.assign({ id }, v)).sort((x, y) => y.t - x.t);
      html += card('🏅 Barrios conquistados', bc.length ? bc.map((b) => { const rk = b.id != null ? rankOf(b.id) : 0; return `<div class="row bh-row" data-bid="${esc(b.id)}"><span>${RANKS[rk].ic} ${esc(b.name)} <small class="muted">· ${RANKS[rk].name}</small></span><small class="muted">${new Date(b.t).toLocaleDateString(PM.LOCALE)} ›</small></div>`; }).join('') : '<p class="muted">Pinta el 60 % de las calles de un barrio para conquistarlo (80 % plata, 90 % oro).</p>', bc.length || '');
    }
    if (profTab === 'aj') {
      // tres grupos: el juego, tus datos y ayuda (antes, once tarjetas seguidas sin orden)
      html += '<h4 class="pf-grupo">🎮 Juego</h4>';
      html += card('⚙️ Preferencias', `
        <label class="row"><span>🔊 Sonido</span><input type="checkbox" class="sw" id="opt-sound" ${PM.sound.enabled ? 'checked' : ''}></label>
        <label class="row"><span>📳 ${PM.t('Vibración')}</span><input type="checkbox" class="sw" id="opt-vibra" ${PM.tacto.enabled ? 'checked' : ''}></label>
        <label class="row"><span>🌙 Tema oscuro</span><input type="checkbox" class="sw" id="opt-dark" ${s.theme === 'dark' ? 'checked' : ''}></label>
        ${Object.keys(PM.i18n.LANGS).length > 1 ? `<label class="row"><span style="white-space:nowrap">🌐 Idioma</span><select id="opt-lang" translate="no">${Object.entries(PM.i18n.LANGS).map(([k, v]) => `<option value="${k}" ${k === PM.i18n.lang ? 'selected' : ''}>${v}</option>`).join('')}</select></label>` : ''}`);
      html += '<h4 class="pf-grupo">💾 Tus datos</h4>';
      if (PM.isNative && PM.profile === 'real' && PM.cloud.allowed()) {
        const has = !!PM.cloud.password();
        html += card('☁️ Mi cuenta en la nube', `
          <p class="muted">Tu progreso se guarda <b>cifrado con tu contraseña</b>. Con tu pintor (<b>${PM.player ? esc(PM.player.name) : ''}</b>) y la contraseña lo ves en <b>luzferlux77.github.io/pintamapa-app/progreso.html</b></p>
          ${PM.cloud.hasKey() ? '' : '<p class="err">Esta versión no trae la clave de la nube: actualiza la app.</p>'}
          <input id="cl-pass" type="password" placeholder="${has ? 'Contraseña guardada ✓ (escribe otra para cambiarla)' : 'Inventa una contraseña de pintor (mín. 8)'}" autocomplete="new-password">
          <button class="btn on" id="cl-go">☁️ ${has ? 'Guardar en la nube ahora' : 'Activar y guardar'}</button>
          <p class="muted" id="cl-msg">${s.syncedAt ? 'Último guardado: ' + new Date(s.syncedAt).toLocaleString(PM.LOCALE) : 'Aún no guardado en la nube.'}${Object.keys(s.pendingGeo || {}).length ? ' · ' + Object.keys(s.pendingGeo).length + ' tramos pendientes' : ''}</p>
          <p class="muted">⚠️ Apúntala: si la olvidas no se puede recuperar.</p>`);
      } else if (!PM.isNative) {
        html += card('📊 Tu progreso real', `<p class="muted">Lo que pintas con el móvil por la calle (separado de esta partida de prueba).</p>
          <a class="btn on" href="progreso.html" target="_blank" style="display:inline-block;text-decoration:none">📊 Abrir «Mi progreso»</a>`);
      }
      html += card('💾 Copia de seguridad', `<p class="muted">Toda tu partida en un archivo, en Documentos/PintaMapa. En otro móvil, impórtala: se juntan las calles, las cartas y los paseos de los dos. Los puntos y los kilómetros no se suman: se queda la cifra más alta.</p>
        ${PM.isNative ? `<button class="btn on" id="bk-drive" style="width:100%;margin-bottom:8px">${PM.t('Guardar en Drive')}</button>` : ''}
        <div class="seg"><button class="btn${PM.isNative ? '' : ' on'}" id="bk-exp">💾 Exportar copia</button><button class="btn" id="bk-imp">📂 Importar copia</button></div><p class="muted" id="bk-msg">${s.backupT ? 'Última copia: ' + new Date(s.backupT).toLocaleString(PM.LOCALE) : 'Aún no has hecho ninguna copia.'}</p>
        ${clavesRotas().length ? `<p class="muted">📦 ${PM.t('Hay una partida apartada (no se podía leer) ocupando sitio en la app.')}</p><button class="btn" id="bk-rota" style="width:100%">📦 ${PM.t('Guardar la partida apartada y liberar sitio')}</button>` : ''}`);
      html += card('📴 Mapa sin conexión', `<p class="muted">Para ver el mapa y pintar sin cobertura (metro, montaña, viajes).</p>
        <div class="seg"><button class="btn on" id="off-dl" data-km="3">⬇️ Mi zona (3 km)</button><button class="btn" id="off-dl2" data-km="6">⬇️ Mi ciudad (6 km)</button></div><p class="muted" id="off-msg">Calculando lo guardado…</p>`);
      html += '<h4 class="pf-grupo">❓ Ayuda</h4>';
      { const E = PM.errores ? PM.errores.lista() : [], ult = E.slice(-4).reverse();
        html += `<details class="pf-diag"${E.length ? ' open' : ''}><summary><span>🔧 Diagnóstico y soporte</span>${E.length ? ` (${E.length})` : ''}</summary>`
          + card('🐞 Informe de errores', `<p class="muted">${E.length ? `La app ha apuntado ${E.length} ${E.length === 1 ? 'fallo' : 'fallos'}. Envíalo para que se pueda arreglar: se le quitan las coordenadas, las zonas del mapa y los nombres de tus sitios. Puedes leerlo antes de enviarlo.` : '👍 No hay ningún fallo apuntado.'}</p>
          ${ult.map((x) => `<p class="muted err-it"><b>${new Date(x.t).toLocaleString(PM.LOCALE, { dateStyle: 'short', timeStyle: 'short' })}</b> · ${esc(x.m.slice(0, 120))}${x.n > 1 ? ` <b>×${x.n}</b>` : ''}</p>`).join('')}
          ${E.length ? '<div class="seg"><button class="btn on" id="err-send">📤 Enviar informe</button><button class="btn" id="err-del">🗑️ Borrar</button></div>' : ''}`)
          + card('🔎 ' + PM.t('Comparar lugares con otro móvil'), `<p class="muted">${PM.t('Poned el mapa en el mismo sitio en los dos móviles y pulsad el botón en cada uno: si sale el mismo código, veis los mismos lugares.')}</p>
          <button class="btn on" id="dg-go" style="width:100%">🔎 ${PM.t('Calcular')}</button><pre class="muted" id="dg-out" style="white-space:pre-wrap;font-size:12px;margin:8px 0 0"></pre>`)
          + '</details>'; }
      // versión, bienvenida y créditos juntos (las licencias piden tenerlos siempre a mano, con su enlace)
      const lic = (t, url, l) => `<li>${t}: <a href="${url}" target="_blank" rel="noopener">${l}</a></li>`;
      html += card('ℹ️ Acerca de PintaMapa', `<p class="muted">PintaMapa <b>v${PM.VERSION.app}</b> · <span>${(PM.update.status() || {}).msg || 'Se busca actualización al abrir la app.'}</span></p><p class="muted">Perfil: <b>${PM.profile === 'real' ? '📡 Real' : '🕹️ Prueba'}</b></p>
        <div class="seg">${PM.isNative ? '<button class="btn" id="opt-upd">🔄 Buscar actualización</button>' : ''}<button class="btn" id="opt-bv">👋 Ver la bienvenida</button></div>
        <p class="muted"><a href="https://luzferlux77.github.io/pintamapa-app/privacidad.html" target="_blank" rel="noopener">${PM.t('Política de privacidad')}</a></p>
        <details class="pf-cred"><summary>📜 Créditos y licencias</summary><ul class="creditos" translate="no">
        ${lic(PM.t('Mapas y calles'), 'https://www.openstreetmap.org/copyright', '© OpenStreetMap (ODbL)')}
        <li>${PM.t('Barrios')}: <a href="https://www.gobiernodecanarias.org/istac/aviso_legal.html" target="_blank" rel="noopener">ISTAC</a> · <a href="https://www.amb.cat/ca/web/amb/avis-legal" target="_blank" rel="noopener">Àrea Metropolitana de Barcelona (CC BY 4.0)</a> · <a href="https://www.toledo.es/aviso-legal/" target="_blank" rel="noopener">Ayuntamiento de Toledo</a> · <a href="https://creativecommons.org/licenses/by/4.0/deed.es" target="_blank" rel="noopener">Ajuntament de Manlleu (CC BY 4.0)</a> · <a href="https://geoportal.palma.es/datos-y-servicios" target="_blank" rel="noopener">Ajuntament de Palma</a> · <a href="https://www.coruna.gal/opendata/avisolegal" target="_blank" rel="noopener">Concello da Coruña</a> · <a href="https://creativecommons.org/licenses/by/4.0/deed.es" target="_blank" rel="noopener">Ayuntamiento de Vitoria-Gasteiz (CC BY 4.0)</a> · <a href="https://ide.ayto-albacete.es/gvsigonline/" target="_blank" rel="noopener">Ayuntamiento de Albacete</a> · <a href="https://www.paeria.cat/opendata/" target="_blank" rel="noopener">Paeria de Lleida</a> · <a href="https://data.amsterdam.nl/" target="_blank" rel="noopener">Gemeente Amsterdam (CC0)</a> · <a href="https://data.boston.gov/dataset/bpda-neighborhood-boundaries" target="_blank" rel="noopener">City of Boston (PDDL)</a> · <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener">City of Miami (CC BY 4.0)</a> · <a href="https://data.nola.gov/" target="_blank" rel="noopener">City of New Orleans</a> · <a href="https://observatorio-santiago-munistgo.hub.arcgis.com" target="_blank" rel="noopener">Municipalidad de Santiago</a> · <a href="https://www.ons.gov.uk/methodology/geography/licences" target="_blank" rel="noopener">ONS, Crown copyright (OGL v3.0)</a> · <a href="https://data.linz.govt.nz/layer/113764-nz-suburbs-and-localities/" target="_blank" rel="noopener">LINZ (CC BY 4.0)</a> · <a href="https://honolulu-cchnl.opendata.arcgis.com/" target="_blank" rel="noopener">City and County of Honolulu</a></li>
        ${lic(PM.t('Altitud (solo si la pides)'), 'https://open-meteo.com', 'Open-Meteo (CC BY 4.0)')}
        ${lic(PM.t('Mapa base'), 'https://openfreemap.org', 'OpenFreeMap © OpenMapTiles')}
        ${lic(PM.t('Lugares'), 'https://www.wikidata.org/wiki/Wikidata:Licensing', 'Wikidata (CC0)')}
        ${lic(PM.t('Textos y fotos de las cartas'), 'https://creativecommons.org/licenses/by-sa/4.0/deed.es', 'Wikipedia · Wikimedia Commons (CC BY-SA)')}
        ${lic(PM.t('Iconos'), 'https://creativecommons.org/licenses/by/4.0/deed.es', 'Twemoji (CC BY 4.0)')}
        ${lic(PM.t('Motor del mapa'), 'https://maplibre.org', 'MapLibre GL JS (BSD)')}</ul></details>`);
      html += `<div class="pf-danger"><button class="btn danger" id="opt-reset">🗑️ Borrar partida de este móvil</button></div>`;
    }
    openSheet('👤 Perfil', html, 'nav-profile');
    // cabecera y navegación
    const avEdit = () => FUN && FUN.changeAvatar().then((ok) => { if (ok) panelProfile(); });
    $('#av-edit') && $('#av-edit').addEventListener('click', avEdit);
    $('.av-wrap .avatar') && $('.av-wrap .avatar').addEventListener('click', avEdit);
    if (S().avatar) { const d = document.createElement('button'); d.className = 'av-del'; d.textContent = 'Quitar foto'; d.addEventListener('click', () => { FUN.removeAvatar(); panelProfile(); }); $('.av-wrap').appendChild(d); }
    $('#pf-lvl').addEventListener('click', panelLevel);
    $('#pf-week') && $('#pf-week').addEventListener('click', openWeek);
    $('#pf-pc') && $('#pf-pc').addEventListener('click', verEnPC);
    $('#pf-ach') && $('#pf-ach').addEventListener('click', panelAchievements);
    // póster de tu mapa: en Ciudades, el general y uno por ciudad (abre con esa ciudad)
    const poster = (ciudad) => PM.need('lib/mp4-muxer.js', 'js/replay.js', 'js/poster.js').then(() => PM.poster.open(artCtx(), ciudad));
    $('#pf-poster') && $('#pf-poster').addEventListener('click', () => poster());
    document.querySelectorAll('[data-poster]').forEach((b) => b.addEventListener('click', (e) => { e.stopPropagation(); poster(b.dataset.poster); }));
    const go = { walks: panelWalks, album: panelAlbum, ach: panelAchievements, cit: () => { profTab = 'cit'; panelProfile(); } };
    document.querySelectorAll('.pf-tile[data-act], .pf-cifra[data-act]').forEach((b) => b.addEventListener('click', () => go[b.dataset.act]()));
    if ($('#pf-mapa')) requestAnimationFrame(() => pintaMapaPerfil($('#pf-mapa')));
    document.querySelectorAll('.pf-tabs [data-tab]').forEach((b) => b.addEventListener('click', () => { profTab = b.dataset.tab; panelProfile(); }));
    document.querySelectorAll('.bh-row[data-bid]').forEach((r) => r.addEventListener('click', () => showBarrioHistory(r.dataset.bid)));
    // pestañas
    document.querySelectorAll('.color:not([disabled])').forEach((b) => b.addEventListener('click', () => {
      S().color = b.dataset.c; PM.state.save(); recolorAll(); panelProfile();   // (S(): si la nube guardó con el panel abierto, la partida ya es otro objeto y el cambio se perdía)
    }));
    document.querySelectorAll('.ptr-btn:not([disabled])').forEach((b) => b.addEventListener('click', () => {
      S().pointer = b.dataset.p; PM.state.save(); recolorAll(); panelProfile();
    }));
    if ($('#cl-go')) $('#cl-go').addEventListener('click', async () => {
      const pw = $('#cl-pass').value;
      // (contraseña nueva: mínimo 8 caracteres; el repositorio de la nube es público y una corta se adivina probando)
      if (pw) { if (pw.length < 8) { $('#cl-msg').textContent = '❌ Mínimo 8 caracteres (mejor una frase)'; return; } PM.cloud.setPassword(pw); }
      if (!PM.cloud.password()) { $('#cl-pass').focus(); return; }
      $('#cl-msg').textContent = '⏳ Guardando en la nube…';
      try {
        const r = await PM.cloud.now(true);
        $('#cl-msg').textContent = r === 'ocupado' ? '⏳ Ya se está guardando: inténtalo en un momento.'
          : r === 'fotos pendientes' ? '✅ ' + PM.t('Guardado, pero alguna foto no se pudo subir: se reintentará en la próxima copia.')
          : '✅ ¡Guardado! Ya lo puedes ver en «Mi progreso» con tu pintor y contraseña.';
        recolorAll();
      }
      catch (e) { $('#cl-msg').textContent = '❌ ' + PM.t(e.message || String(e)); }
    });
    if ($('#opt-upd')) $('#opt-upd').addEventListener('click', async () => {
      $('#opt-upd').textContent = '⏳ Buscando…';
      await PM.update.check(true);
      panelProfile();
    });
    $('#opt-sound') && $('#opt-sound').addEventListener('change', (e) => PM.sound.poner(e.target.checked));
    $('#opt-vibra') && $('#opt-vibra').addEventListener('change', (e) => { PM.tacto.poner(e.target.checked); if (e.target.checked) PM.tacto.media(); });
    $('#opt-lang') && $('#opt-lang').addEventListener('change', (e) => PM.i18n.set(e.target.value));
    $('#opt-dark') && $('#opt-dark').addEventListener('change', (e) => { S().theme = e.target.checked ? 'dark' : 'light'; PM.state.save(); applyTheme(); });
    // informe de errores: por compartir (correo, WhatsApp, Telegram…) o, en la web, copiado al portapapeles
    if ($('#err-send')) $('#err-send').addEventListener('click', async () => {
      const txt = PM.errores.informe();
      try {
        const Sh = isNative && window.Capacitor.Plugins.Share;
        if (Sh) { await Sh.share({ title: 'Informe de errores de PintaMapa', text: txt }); return; }
        if (navigator.share) { await navigator.share({ title: 'Informe de errores de PintaMapa', text: txt }); return; }
      } catch (e) { if (e && /cancel/i.test(e.message || '')) return; }
      try { await navigator.clipboard.writeText(txt); toast('📋 Informe copiado: pégalo en un mensaje', 'ok', 3500); } catch (e) { toast('No se pudo compartir el informe', 'warn'); }
    });
    if ($('#err-del')) $('#err-del').addEventListener('click', () => { if (!confirm(PM.t('¿Borrar los fallos apuntados?'))) return; PM.errores.borrar(); toast('🗑️ Informe borrado', 'ok'); profTab = 'aj'; panelProfile(); });
    $('#opt-bv') && $('#opt-bv').addEventListener('click', () => PM.need('js/bienvenida.js').then(() => PM.bienvenida.abrir(() => {})));
    if ($('#bk-drive')) $('#bk-drive').addEventListener('click', copiaDrive);
    if ($('#bk-exp')) $('#bk-exp').addEventListener('click', exportBackup);
    if ($('#bk-imp')) $('#bk-imp').addEventListener('click', importBackup);
    if ($('#dg-go')) $('#dg-go').addEventListener('click', () => {
      const c = map.getCenter(), d = W.diagnostico([c.lat, c.lng]), z = d.zonas;
      $('#dg-out').textContent = [
        `Código de lugares: ${d.huella}  (${d.comunes} lugares en esta zona y las de alrededor)`,
        `Lista fija: ${d.catalogo ? 'la de ' + d.catalogo + ' (la misma para todos)' : 'no (fuera de las ciudades precargadas, o aún cargando)'}`,
        `Solo tuyos (conquistados, fuera de la lista común): ${d.tuyos}`,
        `Barrio aquí: ${d.barrio.nombre}${d.barrio.oficial ? ' (oficial)' : ' (aproximado: aún sin los límites oficiales)'}`,
        `Zonas: ${z.total} · sin calles ${z.sinCalles} · sin Wikidata ${z.sinWikidata} · sin lugares del mapa ${z.sinMapa}`,
        `Datos de ciudades: ${d.ciudades.map((x) => x.nombre + (x.alDia ? ' ✓' : ' ⚠️ antiguos')).join(', ') || 'ninguna cargada'}`,
        `Versión ${PM.VERSION.app} · APK ${PM.VERSION.native} · caché ${d.cacheV} · zona ${d.zona}`,
      ].join('\n');
    });
    if ($('#bk-rota')) $('#bk-rota').addEventListener('click', async () => { const b = $('#bk-rota'); b.disabled = true; if ((await sacarRotas(true)) && !clavesRotas().length) b.remove(); else b.disabled = false; });
    if ($('#off-msg')) {
      PM.mapStyle.cacheInfo().then((i) => { const m = $('#off-msg'); if (m) m.textContent = i.n ? `Guardado en el móvil: ${PM.fmtNum(i.n)} piezas de mapa${i.mb ? ' · ' + i.mb.toFixed(0) + ' MB' : ''}` : 'Aún no hay mapa guardado.'; });
      ['#off-dl', '#off-dl2'].forEach((sel) => $(sel).addEventListener('click', async (e) => {
        const km = +e.currentTarget.dataset.km, msg = $('#off-msg');
        document.querySelectorAll('#off-dl, #off-dl2').forEach((b) => { b.disabled = true; });
        try {
          msg.textContent = '⬇️ Descargando calles del juego…';
          const keys = []; const ti = Math.floor(pos[0] / W.TILE), tj = Math.floor(pos[1] / W.TILE), n = km <= 3 ? 2 : 3;   // calles del juego: 25 o 49 zonas (más dejaría el móvil sin memoria)
          for (let i = -n; i <= n; i++) for (let j = -n; j <= n; j++) keys.push((ti + i) + '_' + (tj + j));
          await W.ensureKeys(keys).catch(() => {});
          const callesMal = keys.filter((k) => !(W.tiles[k] && W.tiles[k].loaded)).length;
          const r = await PM.mapStyle.prefetch(pos, km, curStyle, (d, t) => { msg.textContent = `⬇️ Descargando mapa… ${Math.round(d / t * 100)} % (${d}/${t})`; });
          // (solo se da por lista si TODO ha quedado guardado; si no, se dice qué falta y se puede volver a pulsar: lo guardado no se baja otra vez)
          if (!r.fallidas && !callesMal) {
            msg.textContent = `✅ Listo: tu zona (${km} km) está guardada en el móvil (${PM.fmtNum(r.ok)} piezas). Ya puedes usarla sin cobertura.`;
            toast('📴 Mapa guardado para usar sin conexión', 'ok');
          } else {
            msg.textContent = `⚠️ Guardado a medias: ${PM.fmtNum(r.ok)} de ${PM.fmtNum(r.total)} piezas de mapa` + (callesMal ? ` y faltan las calles del juego de ${callesMal} de ${keys.length} zonas` : '') + '. Vuelve a pulsar con cobertura para completar lo que falta.';
          }
        } catch (er) { msg.textContent = '❌ No se pudo descargar: ' + (er.message || er); }
        finally { document.querySelectorAll('#off-dl, #off-dl2').forEach((b) => { b.disabled = false; }); }
      }));
    }
    // Borra la partida de ESTE móvil. La copia de la nube (si la hay) no se borra: por eso también se olvida aquí la
    // contraseña de la nube; si no, al volver a entrar la nube devolvía la partida «borrada».
    $('#opt-reset') && $('#opt-reset').addEventListener('click', () => {
      if (!confirm(PM.t('¿Borrar la partida de este móvil? Se perderá todo el progreso guardado aquí. La copia de la nube, si la tienes, no se borra (podrás recuperarla poniendo otra vez tu contraseña).'))) return;
      try { PM.cloud.setPassword(''); } catch (e) { /* sin nube */ }
      // (y lo que se quedaba: tus fotos, las lecturas del GPS con su hora y la forma de lo pintado —PRIV-03—; sin esperar más de 4 s)
      Promise.race([borrarRastro(), new Promise((r) => setTimeout(r, 4000))]).catch(() => {}).then(() => PM.state.reset());
    });
  }

  function renderSimPanel() {
    if (PM.isNative) { $('#modebtn').style.display = 'none'; return; }   // móvil: solo real, sin selector de modo
    $('#modebtn').textContent = mode === 'sim' ? '🕹️ Prueba' : '📡 GPS (prueba)';
    $('#modebtn').classList.add('test');
  }
  function panelSim() {
    const html = `
      <div class="seg"><button class="btn ${mode === 'gps' ? 'on' : ''}" id="m-gps">📡 GPS del PC</button>
      <button class="btn ${mode === 'sim' ? 'on' : ''}" id="m-sim">🕹️ Prueba</button></div>
      <p class="muted">En el PC siempre juegas en el perfil de <b>prueba</b>. Tu progreso real (el del móvil) lo ves en <a href="progreso.html" target="_blank">📊 Mi progreso</a>.</p>
      <h4>Teletransporte</h4>
      <select id="preset"><option value="">Elige una ciudad…</option>${PRESETS.map((p, i) => `<option value="${i}">${p.name}</option>`).join('')}</select>
      <div class="row"><input id="coords" placeholder="lat, lon (ej. 40.4168, -3.7038)"><button class="btn" id="go">Ir</button></div>
      <h4>Controles de simulación</h4>
      <ul class="keys">
        <li><kbd>W A S D</kbd> / <kbd>←↑↓→</kbd> caminar</li>
        <li><kbd>1</kbd>…<kbd>5</kbd> ritmo: 🐢 lento 3 · 🚶 andando 5 · 🚶‍♂️💨 rápido 6,8 · 🏃 trotando 10 · 🏃💨 corriendo 16 km/h</li>
        <li><kbd>Shift</kbd> mantener para correr rápido</li>
        <li><kbd>G</kbd> turbo dev (90 km/h, para probar)</li>
        <li><kbd>Clic</kbd> en el mapa: caminar hasta allí</li>
        <li><kbd>Ctrl + clic</kbd>: teletransporte</li>
        <li><kbd>C</kbd> centrar cámara</li>
        <li>Botón <b>N / ➤</b>: mapa con norte fijo o girando hacia donde andas (en modo giro: <kbd>A</kbd>/<kbd>D</kbd> giran)</li>
        <li>En el móvil: joystick abajo a la izquierda</li>
      </ul>
      <p class="muted">En modo GPS, si vas a más de 20 km/h la pintura no se pega: ¡hay que ir andando o corriendo!</p>`;
    openSheet('🕹️ Modo de juego', html);
    $('#m-gps').addEventListener('click', () => { setMode('gps'); panelSim(); });
    $('#m-sim').addEventListener('click', () => { setMode('sim'); panelSim(); });
    $('#preset').addEventListener('change', (e) => {
      const p = PRESETS[+e.target.value]; if (!p) return;
      W.setDemo(!!p.demo);
      if (mode !== 'sim') setMode('sim');
      teleport(p.p); closeSheet();
    });
    $('#go').addEventListener('click', () => {
      const m = $('#coords').value.split(',').map((x) => parseFloat(x));
      if (m.length === 2 && m.every(isFinite)) {
        W.setDemo(false);
        if (mode !== 'sim') setMode('sim');
        teleport(m); closeSheet();
      } else toast('Formato: lat, lon', 'warn');
    });
  }

  // (la barra queda por encima de la hoja —2-dic-2026—: se cambia de pestaña de un toque, y tocar la que está abierta la cierra)
  const pestana = (id, abrir) => $(id).addEventListener('click', () => { if ($('#sheet').classList.contains('show') && $(id).classList.contains('active')) closeSheet(); else abrir(); });
  pestana('#nav-album', panelAlbum);
  pestana('#nav-missions', panelMissions);
  pestana('#nav-walks', panelWalks);   // (v0.9: Paseos en la barra; Logros, en el Resumen del perfil)
  pestana('#nav-profile', panelProfile);
  $('#modebtn').addEventListener('click', panelSim);
  $('#btn-center').addEventListener('click', () => { if (map.getZoom() < 16) map.setZoom(16); recenter(); });

  // ---------------- Inicio ----------------
  // ---------------- ¿Quién pinta hoy? Botones de pintores + crear otro ----------------
  // Cada pintor tiene su partida; tocar su botón entra a jugar con ella.
  function playerCard(p) {
    let sv = {};
    try { sv = JSON.parse(localStorage.getItem('pintamapa_save_' + p.slug + '_' + PM.profile) || '{}'); } catch (e) {}
    const lvl = PM.levelInfo(sv.xp || 0).label;
    const km = sv.stats ? PM.fmtDist(sv.stats.paintedM || 0) : '0 m';
    return `<button class="pcard ${PM.player && PM.player.slug === p.slug ? 'cur' : ''}" data-slug="${PM.esc(p.slug)}">
      <span class="pav" style="background:${/^#[0-9a-f]{3,8}$/i.test(sv.color || '') ? sv.color : '#ff2e88'}">${PM.esc(p.name.slice(0, 1).toUpperCase())}</span>
      <span class="pinfo" translate="no"><b>${PM.esc(p.name)}</b><small>nivel ${lvl} · ${km} pintados</small></span><span class="pgo">▶</span></button>`;
  }
  const players = PM.players();
  function nameValid() { return PM.slug($('#player-name').value).length >= 2; }
  function refreshStart() {
    $('#start').disabled = !nameValid();
    const typed = PM.slug($('#player-name').value);
    const exists = players.find((x) => x.slug === typed);
    $('#player-hint').textContent = exists ? `«${exists.name}» ya existe: entrarás con su partida.`
      : 'Tu nombre identifica tu partida (y tu cuenta al sincronizar con el PC).';
  }
  function showNewBox(open) {
    $('#new-box').hidden = !open;
    $('#new-player').hidden = open || !players.length;
    if (open) setTimeout(() => $('#player-name').focus(), 50);
  }
  $('#players').innerHTML = players.map(playerCard).join('');
  $('#who-title').textContent = players.length ? '¿Quién pinta hoy?' : '¿Cómo te llamas, pintor/a?';
  document.querySelectorAll('.pcard').forEach((b) => b.addEventListener('click', () => {
    const p = players.find((x) => x.slug === b.dataset.slug);
    if (PM.player && PM.player.slug === p.slug) begin(); else PM.setPlayer(p.name);
  }));
  $('#new-player').addEventListener('click', () => showNewBox(true));
  $('#player-name').addEventListener('input', refreshStart);
  $('#player-name').addEventListener('keydown', (e) => { if (e.key === 'Enter' && nameValid()) $('#start').click(); });
  showNewBox(!players.length);
  refreshStart();

  // ---------------- Pantalla de inicio: tú, tu nivel, tu racha y tus paseos dibujados de fondo ----------------
  function renderHome() {
    const el = $('#hm-hero'); if (!el) return;
    drawHomeArt();
    if (!PM.player || !players.length) { el.innerHTML = ''; return; }
    const s = S(), lp = G.levelProgress(), st = s.stats || {};
    const nB = Object.keys(s.conqueredB || {}).length, nL = Object.keys(s.landmarks || {}).length;
    const today = PM.today(), streak = PM.rachaViva(st), yest = PM.ayer();
    const d = s.daily && s.daily.date === today ? s.daily : null;
    // Píldora motivadora «Casi lo tienes»: la señal más cercana a recompensa
    let nudge = '';
    if (d && d.chestReady) nudge = '🎁 ¡Tienes el <b>cofre diario</b> listo para abrir (+1.000 pts + 🛡️)!';
    else if (streak && st.lastDay === yest) nudge = `🔥 Sal hoy para no perder tu racha de <b>${streak} día${streak > 1 ? 's' : ''}</b>${st.shields ? ` (tienes ${st.shields} 🛡️)` : ''}.`;
    else {
      let bestAch = null, bestP = 0.65;
      for (const [id, a] of Object.entries(G.ACHIEVEMENTS || {})) {
        if ((s.achievements || {})[id] || !a.prog) continue;
        try { const p = a.prog(s); if (p > bestP && p < 1) { bestP = p; bestAch = a; } } catch (e) {}
      }
      if (bestAch) nudge = `🏆 ${PM.t('Casi lo tienes:')} <b>${esc(PM.t(bestAch.name))}</b> · ${Math.round(bestP * 100)} %`;
      else if (lp.pct >= 0.7 && !lp.max) nudge = `⭐ Te faltan solo <b>${PM.fmtNum(lp.need - lp.cur)} pts</b> para el nivel ${lp.nextLabel}.`;
      else if (st.lastDay === today) nudge = '✅ Hoy ya has salido a pintar. ¡Sigue así!';
      else nudge = '✨ Cada calle nueva cuenta. ¡A por ellas!';
    }
    el.innerHTML = `<div class="hm-card">
      <div class="hm-me">${FUN ? FUN.avatarHTML('hm-av') : ''}<div class="hm-who"><b>${esc(PM.player.name)}</b><span class="hm-lvl">${lp.tier ? lp.tier.icon + ' ' : '⭐ '}Nivel ${lp.label}${st.shields ? `<span class="hm-shields">🛡️ ${st.shields}</span>` : ''}</span>
        <div class="pf-xp"><i style="width:${(lp.pct * 100).toFixed(1)}%"></i></div></div></div>
      <div class="hm-stats"><div><b>🔥 ${streak}</b><small>racha</small></div><div><b>${PM.fmtDist(st.paintedM || 0)}</b><small>pintados</small></div><div><b>${nL}</b><small>${nL === 1 ? 'lugar' : 'lugares'}</small></div><div><b>${nB}</b><small>${nB === 1 ? 'barrio' : 'barrios'}</small></div></div>
      <div class="hm-nudge"><span>${nudge}</span></div>
      <button class="btn primary hm-go" id="hm-go"><svg class="s-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.6v12.8a1 1 0 0 0 1.5.86l10.4-6.4a1 1 0 0 0 0-1.72L9.5 4.74A1 1 0 0 0 8 5.6z"/></svg><span>${s.session ? 'Seguir con tu paseo' : 'Empezar a pintar'}</span></button>
      ${s.session ? '' : '<button class="hm-sec" id="hm-map">Solo ver el mapa</button>'}</div>`;
    $('#hm-go').addEventListener('click', () => begin(false, !s.session));
    if ($('#hm-map')) $('#hm-map').addEventListener('click', () => begin(false, false));
    // (tu pintor ya está en la tarjeta grande: en la lista solo los demás, y el título solo si hay otros)
    document.querySelectorAll('#players .pcard.cur').forEach((b) => { b.hidden = true; });
    const otros = document.querySelectorAll('#players .pcard:not(.cur)').length;
    $('#who-title').textContent = 'Cambiar de pintor'; $('#who-title').hidden = !otros;
    document.querySelector('#intro .who').classList.add('small');
  }
  // Portada de quien aún no ha paseado (primeros 10 segundos, rediseño del 7-dic-2026): un trozo de ciudad en gris y un recorrido que
  // se pinta solo, una vez, en tu color. Es el juego entero en una imagen. Con «reducir movimiento», ya pintado
  let arteRun = 0;
  function artePortada(x, W0, H0) {
    const run = ++arteRun, col = (PM.player && S().color) || '#2563eb';
    const cx = W0 / 2, cy = H0 / 2, ang = -0.21, paso = 74, pasoY = 62;
    const rot = (px, py) => { const dx = px - cx, dy = py - cy; return [cx + dx * Math.cos(ang) - dy * Math.sin(ang), cy + dx * Math.sin(ang) + dy * Math.cos(ang)]; };
    const D = Math.hypot(W0, H0), cols = Math.ceil(D / paso) + 2, filas = Math.ceil(D / pasoY) + 2;
    const gx = (i) => cx - D / 2 + i * paso + ((i * 37) % 11) - 5, gy = (j) => cy - D / 2 + j * pasoY + ((j * 53) % 9) - 4;
    const calles = (w, c) => {
      x.strokeStyle = c; x.lineWidth = w; x.lineCap = 'round';
      for (let i = 0; i < cols; i++) { x.beginPath(); x.moveTo(...rot(gx(i), cy - D / 2)); x.lineTo(...rot(gx(i), cy + D / 2)); x.stroke(); }
      for (let j = 0; j < filas; j++) { x.beginPath(); x.moveTo(...rot(cx - D / 2, gy(j))); x.lineTo(...rot(cx + D / 2, gy(j))); x.stroke(); }
    };
    // el recorrido: sube y gira por la cuadrícula, de abajo a la izquierda hacia arriba a la derecha
    const i0 = Math.round(cols / 2) - 2, j0 = Math.round(filas / 2) + 3;
    const nodos = [[i0, j0], [i0, j0 - 2], [i0 + 1, j0 - 2], [i0 + 1, j0 - 4], [i0 + 3, j0 - 4], [i0 + 3, j0 - 6], [i0 + 4, j0 - 6]].map(([i, j]) => rot(gx(i), gy(j)));
    let largo = 0; for (let k = 1; k < nodos.length; k++) largo += Math.hypot(nodos[k][0] - nodos[k - 1][0], nodos[k][1] - nodos[k - 1][1]);
    const dibuja = (f) => {
      x.clearRect(0, 0, W0, H0);
      x.globalAlpha = 1; x.shadowBlur = 0;
      calles(11, 'rgba(120, 125, 135, .10)'); calles(7, 'rgba(255, 255, 255, .75)');
      x.save(); x.lineJoin = x.lineCap = 'round'; x.setLineDash([largo, largo]); x.lineDashOffset = largo * (1 - f);
      const ruta = () => { x.beginPath(); nodos.forEach((q, k) => (k ? x.lineTo(...q) : x.moveTo(...q))); x.stroke(); };
      x.globalAlpha = 0.25; x.strokeStyle = col; x.lineWidth = 22; ruta();
      x.globalAlpha = 0.9; x.lineWidth = 8; ruta();
      x.restore();
      if (f > 0) {   // la punta: tú, pintando
        let r = largo * f, p = nodos[0];
        for (let k = 1; k < nodos.length; k++) { const sg = Math.hypot(nodos[k][0] - nodos[k - 1][0], nodos[k][1] - nodos[k - 1][1]); if (r <= sg) { const t = r / sg; p = [nodos[k - 1][0] + (nodos[k][0] - nodos[k - 1][0]) * t, nodos[k - 1][1] + (nodos[k][1] - nodos[k - 1][1]) * t]; break; } r -= sg; p = nodos[k]; }
        x.globalAlpha = 1; x.fillStyle = '#fff'; x.beginPath(); x.arc(p[0], p[1], 9, 0, 7); x.fill();
        x.fillStyle = col; x.beginPath(); x.arc(p[0], p[1], 6, 0, 7); x.fill();
      }
    };
    if (reduceMotion) { dibuja(1); return; }
    const t0 = performance.now() + 400;
    requestAnimationFrame(function paso(now) {
      if (run !== arteRun) return;
      const k = Math.max(0, Math.min(1, (now - t0) / 2600));
      dibuja(k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2);
      if (k < 1) requestAnimationFrame(paso);
    });
  }
  function drawHomeArt() {
    const cv = $('#hm-art'); if (!cv) return;
    const W0 = innerWidth, H0 = innerHeight, dpr = Math.min(2, devicePixelRatio || 1);
    cv.width = W0 * dpr; cv.height = H0 * dpr; cv.style.width = W0 + 'px'; cv.style.height = H0 + 'px';
    const x = cv.getContext('2d'); x.scale(dpr, dpr);
    const tracks = PM.player ? (S().walks || []).map((w) => (w.track || []).filter(Boolean)).filter((t) => t.length > 1) : [];
    if (!tracks.length) { artePortada(x, W0, H0); return; }
    let a = 90, b = -90, l = 180, r = -180;
    tracks.forEach((t) => t.forEach((q) => { a = Math.min(a, q[0]); b = Math.max(b, q[0]); l = Math.min(l, q[1]); r = Math.max(r, q[1]); }));
    const k = Math.cos((a + b) / 2 * Math.PI / 180), sx = Math.max(1e-6, (r - l) * k), sy = Math.max(1e-6, b - a);
    const sc = Math.min(W0 * 0.9 / sx, H0 * 0.9 / sy), ox = (W0 - sx * sc) / 2, oy = (H0 - sy * sc) / 2;
    x.strokeStyle = S().color || '#2563eb'; x.lineWidth = 3; x.lineJoin = x.lineCap = 'round'; x.globalAlpha = 0.22;
    x.shadowColor = S().color || '#2563eb'; x.shadowBlur = 8;
    tracks.forEach((t) => { x.beginPath(); t.forEach((q, i) => { const px = ox + (q[1] - l) * k * sc, py = oy + (b - q[0]) * sc; i ? x.lineTo(px, py) : x.moveTo(px, py); }); x.stroke(); });
  }
  renderHome();

  // Los paseos de hace más de 30 días se guardan simplificados (mismo dibujo con muchos menos puntos):
  // la partida no crece sin control y el guardado y la nube siguen rápidos.
  function compressOldWalks() {
    const s = S();
    if (s.compressT && Date.now() - s.compressT < 86400000) return;
    const old = Date.now() - 30 * 86400000;
    let before = 0, after = 0;
    for (const w of s.walks || []) {
      if (w.start > old) continue;
      PM.sinDiagnostico(w);   // (avisos, diario y eventos del motor de hace más de 30 días: fuera —DATA-03—)
      if (w.slim || !w.track || w.track.length < 40) continue;
      // antes de quitar puntos se guarda lo que depende de ellos (tiempo en movimiento y distancia exacta)
      w.mov = PM.movingMs(w); w.dist = w.dist || (w.st && w.st.walked) || 0;
      before += w.track.length; w.track = PM.simplifyTrack(w.track, 3); after += w.track.length; w.slim = 1;
    }
    s.compressT = Date.now();
    PM.state.save();
    if (before) console.log(`Paseos antiguos simplificados: ${before} → ${after} puntos`);
  }
  let begun = false;
  function begin(fromNew, autoStart) {
    if (fromNew === true) {
      const name = $('#player-name').value.trim();
      if (!nameValid()) { $('#player-name').focus(); return; }
      if (!PM.player || PM.slug(name) !== PM.player.slug) { PM.setPlayer(name); return; }   // recarga con su partida
    }
    if (!PM.player) { showNewBox(true); return; }
    if (begun) return;   // (dos entradas a la vez —paseo que sigue y pintor recién elegido— eran dos bucles de dibujo para siempre)
    // pintor nuevo: primero la bienvenida (y en el móvil, el aviso de la ubicación ANTES de que Android pida el permiso, que se pide más abajo)
    if (!S().bienvenida && !S().xp && !(S().walks || []).length && !session) {
      const sigue = (guiar) => { S().bienvenida = Date.now(); if (guiar) S().guia = 1; PM.state.save(); begin(false, autoStart); };
      PM.need('js/bienvenida.js').then(() => PM.bienvenida.abrir(() => sigue(true))).catch(() => sigue(false));
      return;
    }
    begun = true;
    $('#intro').classList.remove('show');
    setTimeout(() => map.resize(), 50);
    // la pantalla de inicio pudo dejar la página desplazada (móviles bajos): el juego siempre pegado arriba
    const unscroll = () => { if (document.body.scrollTop) document.body.scrollTop = 0; if (document.documentElement.scrollTop) document.documentElement.scrollTop = 0; };
    unscroll(); document.body.addEventListener('scroll', unscroll, { passive: true }); window.addEventListener('scroll', unscroll, { passive: true });
    PM.sound._ctx(); PM.sound._sleepSoon(Date.now());   // (se desbloquea el audio con el toque y se suspende enseguida)
    G.ensureDaily();
    { const nt = S().notified; if (nt) { const hoy = PM.today(); for (const k of Object.keys(nt)) if (nt[k] !== hoy) delete nt[k]; } }   // (avisos de otros días: ya no sirven y crecían sin parar en la partida)
    W.migrarCiudades();   // (cada ciudad, ligada a su Q; lo de una homónima guardado con su nombre se separa)
    if (PM.fillLandmarkCities(S()) + W.fixRecords(S())) PM.state.save();   // lugares conquistados sin ciudad (o con la de la celda vecina): se corrige
    if (!PM.cloud.allowed() && Object.keys(S().pendingGeo || {}).length) { S().pendingGeo = {}; PM.state.save(); }   // sin nube: no hay nada que subir
    setTimeout(() => { W.cartasAlDia().then((n) => { if (n) renderLandmarks(); }).catch(() => {}); }, 15000);   // (tus cartas, con el nivel y la rareza del catálogo de cada ciudad)
    recolorAll();
    teleport(pos);
    // la app se cerró a mitad de paseo (Android, en el bolsillo): el hueco desde tu última posición se rellena
    // por las calles con la primera lectura buena (como si el GPS hubiera tardado en contestar)
    if (autoResumed && session && !session.paused) avisoDiario('reabierta ' + cerradaMin + 'min');
    if (autoResumed && !vueltaLarga && session && !session.paused && vistaAntes && S().lastPos) { lastT = vistaAntes; session.recDesde = vistaAntes; }
    else if (vueltaLarga) { lastP = null; cortarUnion(); }   // (hace mucho: tramo nuevo, sin rellenar)
    // (en los DOS casos, la «última lectura» es la de antes de cerrarse, no la de ahora que puso teleport: en la vuelta larga se
    // quedaba en «ahora» y la recuperación pedía el diario desde ahora → 0 posiciones de lo andado con la app cerrada. Y
    // lastFixT también: con 0, una lectura en directo en el primer segundo y medio no esperaba al diario y lo anulaba
    // —informe de Gemini (2), 20-nov-2026—)
    if (autoResumed && session && !session.paused && vistaAntes) { lastT = vistaAntes; lastFixT = vistaAntes; }
    setMode(mode);
    setOrient(orient);
    if (autoResumed) setTimeout(() => recuperarDiarioGps(), 1500);   // (si el GPS siguió apuntando mientras tanto; tras mucho rato, desde que se cerró)
    renderSession();
    updateNavBadges();
    const arrancado = autoStart === true && !session && !S().guia;
    if (arrancado) startSession();
    requestAnimationFrame(loop);
    PM.sync.auto(null, true);   // al abrir: se mira la nube aunque aquí no haya cambios
    PM.update.watch(toast);
    compressOldWalks();
    setTimeout(() => PM.mapStyle.podar().catch(() => {}), 60000);
    setTimeout(() => W.purgarCache().catch(() => {}), 90000);
    if (isNative) setTimeout(() => { if (clavesRotas().length) sacarRotas(false); }, 6000);   // (partidas apartadas: a Documentos/PintaMapa)
    if (PM.state.rota && !PM.state.bloqueada) setTimeout(() => toast('⚠️ ' + PM.t('Tu partida guardada no se podía leer: se ha apartado y empiezas de cero. Si tienes una copia de seguridad, impórtala en Perfil → Ajustes.'), 'warn', 10000), 1500);
    scheduleStreakReminder();
    document.addEventListener('visibilitychange', () => { if (document.hidden) scheduleStreakReminder(); });
    // tramos pintados con versiones anteriores: su geometría (pendiente de subir y la de tu nube) para reconocerlos con la nueva fuente de mapas
    W.addLegacyGeo(S().pendingGeo);
    if (PM.profile === 'real' && PM.player && PM.cloud.allowed() && PM.cloud.password() && Date.now() - (S().legacyCloudT || 0) > 7 * 86400000) {
      PM.cloud.load(PM.player.name, PM.cloud.password()).then((r) => {
        if (r && r.geo) { W.addLegacyGeo(r.geo); S().legacyCloudT = Date.now(); PM.state.save(); }
      }).catch((e) => console.warn('Geometría de la nube para la migración: pendiente', e));
    }
    // perfil real sin nube conectada: aviso claro (sin el token en el móvil, el PC no puede ver tu progreso)
    if (PM.isNative && PM.profile === 'real' && PM.cloud.allowed() && !PM.cloud.token()) {
      setTimeout(() => {
        const el = document.createElement('div');
        el.id = 'cloud-banner';
        el.innerHTML = `<span>☁️ <b>Conecta tu nube</b> para guardar tu progreso y verlo en el PC</span><button class="btn on">Conectar ahora</button><button class="x">✕</button>`;
        el.querySelector('.btn').addEventListener('click', () => { el.remove(); profTab = 'aj'; panelProfile(); setTimeout(() => { const t = $('#cl-pass'); if (t) { t.scrollIntoView({ block: 'center' }); t.focus(); } }, 350); });
        el.querySelector('.x').addEventListener('click', () => el.remove());
        document.body.appendChild(el);
      }, 2500);
    }
    if (autoResumed && session && !session.paused) PM.update.hold();
    if (S().guia) PM.need('js/bienvenida.js').then(() => PM.bienvenida.guia({ S, G, W, toast, pos: () => pos, enPaseo: () => !!(session && !session.paused),
      marcar: (id) => { guiaObj = id; fxSync(); }, irA: goToPlace })).catch(() => {});
    else if (!arrancado) setTimeout(() => toast(autoResumed && session && !session.paused ? '▶ Tu paseo sigue: la app se había cerrado, seguimos pintando' : session ? '⏸ Tienes un paseo en pausa: pulsa ▶ para reanudar' :
      isNative ? '📡 Pulsa «Empezar a pintar» y sal a la calle' : '🕹️ Pulsa «Empezar a pintar» y muévete con WASD o clic', 'info', 4500), 600);
  }
  $('#start').addEventListener('click', () => begin(true));
  // paseo en marcha que Android cerró: se vuelve directo al mapa y sigue pintando (sin pasar por la pantalla de inicio)
  if (autoResumed && PM.player && session && !session.paused) setTimeout(() => begin(), 200);
  // idioma: se elige al principio (la primera vez, a pantalla completa) y se cambia aquí o en Perfil → Preferencias
  const langBtns = () => Object.entries(PM.i18n.LANGS).map(([k, v]) => `<button data-l="${k}" class="${k === PM.i18n.lang ? 'on' : ''}">${v}</button>`).join('');
  $('#lang-pick').innerHTML = Object.keys(PM.i18n.LANGS).length > 1 ? langBtns() : '';
  $('#lang-pick').addEventListener('click', (e) => { const b = e.target.closest('[data-l]'); if (b) PM.i18n.set(b.dataset.l); });
  // (primeros 10 segundos, rediseño del 7-dic-2026: si el móvil ya está en uno de los idiomas del juego, se usa ese y no se pregunta;
  // se cambia cuando quieras en Perfil → Ajustes. La pantalla de idiomas solo sale con el móvil en otro idioma)
  { const disp = String((navigator.languages && navigator.languages[0]) || navigator.language || '').slice(0, 2).toLowerCase();
    if (!PM.i18n.chosen() && PM.i18n.LANGS[disp] && disp === PM.i18n.lang) PM.i18n.set(disp); }
  if (!PM.i18n.chosen() && !(autoResumed && session && !session.paused)) {
    const el = document.createElement('div');
    el.id = 'lang-first'; el.setAttribute('translate', 'no');
    el.innerHTML = `<div class="lf-in"><div class="logo" translate="no"><span class="p">Pinta</span><span class="m">Mapa</span></div>
      <h2>🌐 Idioma · Idioma · Language · Langue</h2><div class="langs big">${langBtns()}</div></div>`;
    el.addEventListener('click', (e) => { const b = e.target.closest('[data-l]'); if (!b) return; PM.i18n.set(b.dataset.l); el.remove(); });
    document.body.appendChild(el);
  }
  $('#intro-ver').textContent = 'datos © OpenStreetMap · mapa OpenFreeMap © OpenMapTiles';
  // versión bien visible (inicio y esquina del juego) para saber qué versión tienes instalada
  $('#intro-badge').innerHTML = `Versión <b>${PM.VERSION.app}</b> · ${new Date(PM.VERSION.date).toLocaleDateString(PM.LOCALE, { day: 'numeric', month: 'short', year: 'numeric' })}` +
    (PM.isNative ? '' : ' · <i>web</i>');
  // (pulido, mejora de interfaz 10: con el idioma ya elegido, las cuatro píldoras no se repiten en el inicio —se cambia en Perfil → Ajustes—
  // y la versión baja al pie, discreta, en vez de estar en lugar destacado)
  if (PM.i18n.chosen()) { $('#lang-pick').style.display = 'none'; $('#intro-ver').before($('#intro-badge')); $('#intro-badge').classList.add('al-pie'); }
  document.documentElement.style.setProperty('--paint', paintColor());
  $('#start').textContent = 'Crear y jugar';
  // recién elegido el nombre: se entra directamente sin volver a pulsar
  try { if (PM.player && sessionStorage.getItem('pintamapa_autostart')) { sessionStorage.removeItem('pintamapa_autostart'); begin(); } } catch (e) {}
  PM.update.listo();   // el juego arrancó bien: esta versión se queda
})();
