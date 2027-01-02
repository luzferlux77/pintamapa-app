// PintaMapa — el mundo: barrios (celdas), calles troceadas en tramos, monumentos
// (qué es cada sitio, cuánto vale y cuáles salen: el motor de lugares, www/js/lugares.js)

PM.world = (function () {
  const TILE = 0.01;          // tamaño de barrio en grados (~1.1 km x 0.8 km en España)
  const CELL = 0.0005;        // celda del índice espacial (~50 m)

  // calles "de verdad": se excluyen autopistas, aceras sueltas, caminos de servicio, etc.
  const HIGHWAYS = 'primary|primary_link|secondary|secondary_link|tertiary|tertiary_link|residential|unclassified|living_street|pedestrian|road';
  // senderos y caminos: se pintan (para el que sale al monte o al parque) pero NO cuentan para el % de barrio y ciudad
  const TRAILS = 'path|track|bridleway';   // (sin aceras ni pasos peatonales urbanos: pesan mucho y no son "senderos")
  const isTrailTags = (t) => !!t && new RegExp('^(' + TRAILS + ')$').test(t.highway || '') && !/^(sidewalk|crossing|traffic_island|access_aisle)$/.test(t.footway || '');

  // En el navegador solo sirven los servidores que permiten CORS; en Android se usa HTTP nativo (sin CORS)
  // y se puede tirar de todos, identificándonos con un User-Agent (algunos lo exigen).
  // (en Google Play, solo los de la comunidad de OpenStreetMap: la política de privacidad dice a quién se le pregunta)
  const OVERPASS_WEB = [
    'https://overpass-api.de/api/interpreter',
    ...(PM.esPlay ? [] : ['https://maps.mail.ru/osm/tools/overpass/api/interpreter']),
  ];
  const OVERPASS_NATIVE = OVERPASS_WEB.concat([
    'https://overpass.private.coffee/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter',
  ]);

  const tiles = {};           // key -> {key, i, j, pieces:[], total, loaded, name, city, demo}
  const pieces = {};          // id -> {id, tile, pts, len, mid}
  const index = {};           // celda -> [ids]
  const landmarks = {};       // id -> {id, name, kind, pos, rarity, points, emoji}
  const loading = new Set();
  let retries = 0;
  let demoMode = false;
  let listeners = [];

  const tileKeyOf = (lat, lon) => Math.floor(lat / TILE) + '_' + Math.floor(lon / TILE);
  const tileIJ = (key) => key.split('_').map(Number);
  const tileBounds = (key) => {
    const [i, j] = tileIJ(key);
    return [[i * TILE, j * TILE], [(i + 1) * TILE, (j + 1) * TILE]];
  };
  const cellKey = (lat, lon) => Math.floor(lat / CELL) + ':' + Math.floor(lon / CELL);
  const plazo = (ms) => (typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? { signal: AbortSignal.timeout(ms) } : {});   // (sin él, una descarga colgada con poca cobertura para su cola)

  function onChange(fn) { listeners.push(fn); }
  function emit(ev, data) { listeners.forEach((fn) => fn(ev, data)); }

  // ---------------- Lugares: el motor (www/js/lugares.js) decide qué es cada sitio, cuánto vale y cuáles salen ----------------
  const L = PM.lugares, RARITY = L.RARITY, classify = L.clasificar;
  let lmBatch = null;                  // candidatos de la carga actual

  function addLandmark(el) {
    const tags = el.tags || {};
    // los lugares salen SOLO de las fuentes que funcionan igual para todos: mapas vectoriales (src 'vt') y Wikidata
    // (_wp). Lo de Overpass (caído a menudo) daba a unos móviles lugares de más que otros no tenían.
    if (!demoMode && el.src !== 'vt' && !tags._wp) return;
    // una iglesia evangélica que ya estaba (llegó con otros datos): fuera
    if (L.evangelica(tags) && (landmarks[el.type[0] + el.id] || pool[el.type[0] + el.id])) { delete pool[el.type[0] + el.id]; removeLandmark(el.type[0] + el.id); return; }
    const { lm } = L.candidato(el);
    if (!lm) return;
    // (el id es SIEMPRE el de la fuente, igual para todos: antes se cambiaba por el de una carta tuya con el mismo nombre
    // cerca, y dos jugadores llamaban distinto al mismo sitio. Tu carta con otro id pasa a este: migrarConquistas)
    if (lmBatch) lmBatch.push(lm); else commitLandmarks([lm]);
  }

  // (lo que tienes a medio capturar no se quita: si cambia la selección en ese momento, sigue hasta que acabes —CAT-04—)
  let protegido = null;
  function removeLandmark(id) {
    const lm = landmarks[id];
    if (!lm || (PM.state && PM.state.data.landmarks[id])) return;   // lo ya conquistado se respeta
    if (protegido && protegido(id)) return;
    delete landmarks[id];
    emit('lmRemoved', { id });
  }
  function accept(lm) { landmarks[lm.id] = lm; }
  // ---------- Ciudades: su contorno oficial y sus imprescindibles FIJOS ----------
  // La ciudad de un lugar sale de su contorno real (antes, del centro de su celda de ~1 km: en los límites
  // una iglesia de Barcelona podía salir «Sant Boi»). Y cada ciudad tiene sus imprescindibles fijos (las cartas doradas):
  // los lugares más conocidos de TODO el municipio según Wikidata (en cuántas wikis salen), no los que
  // haya cargados a tu alrededor (por eso antes iban cambiando). Se piden una vez y se guardan.
  // Cuántos, según su tamaño: un pueblo, unos pocos; una gran ciudad, muchos más.
  const CITY_V = 9;   // sube cuando cambia lo que se guarda de cada ciudad: lo guardado de otra versión se vuelve a pedir
  let mustCache = null;   // imprescindibles con su lugar del mapa (mustLists)
  function mustCount(ci, els) {
    const pop = ci.pop || 0;
    if (pop) return pop >= 3000000 ? 30 : pop >= 1000000 ? 20 : pop >= 400000 ? 15 : pop >= 100000 ? 10 : pop >= 20000 ? 6 : 4;
    const famous = els.filter((el) => (el.tags._wp || 0) >= 10).length;   // sin población: por cuántos lugares muy conocidos tiene
    return Math.max(4, Math.min(20, famous));
  }
  let cityInfo = {};
  try { cityInfo = JSON.parse(localStorage.getItem('pintamapa_cityinfo') || '{}'); } catch (e) {}
  // (de otra versión, o con un contorno roto —una copia dañada—: fuera; se vuelve a pedir)
  for (const k in cityInfo) { const ok = cityInfo[k] && cityInfo[k].v === CITY_V && PM.ciudadValida && PM.ciudadValida(cityInfo[k]); if (ok) cityInfo[k] = ok; else delete cityInfo[k]; }
  // (comparte espacio con tu partida en el almacén del móvil: las ciudades más antiguas no se guardan si ocupan demasiado; se pueden volver a pedir)
  const CITY_MAX = 1000000;
  let ciudadesPrestadas = false;   // (viendo un archivo en el ordenador: sus ciudades no se quedan guardadas en ese navegador)
  const saveCityInfo = () => {
    if (ciudadesPrestadas) return;
    try {
      let txt = JSON.stringify(cityInfo);
      if (txt.length > CITY_MAX) {
        const copia = Object.assign({}, cityInfo), viejas = Object.keys(copia).sort((a, b) => (copia[a].t || 0) - (copia[b].t || 0));
        while (txt.length > CITY_MAX && viejas.length > 1) { delete copia[viejas.shift()]; txt = JSON.stringify(copia); }
      }
      localStorage.setItem('pintamapa_cityinfo', txt);
    } catch (e) {}
  };
  function inRing(p, ring) {   // ring: [[lon, lat], …]
    let inside = false; const x = p[1], y = p[0];
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1];
      if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }
  function inCity(p, ci) {
    const b = ci && ci.bbox;
    if (!b || !Array.isArray(p) || !Array.isArray(ci.polys) || p[0] < b[0] || p[0] > b[2] || p[1] < b[1] || p[1] > b[3]) return false;
    return ci.polys.some((poly) => inRing(p, poly[0]) && !poly.slice(1).some((h) => inRing(p, h)));
  }
  // (los contornos exactos de los municipios preparados mandan sobre los aproximados de Nominatim, que se pisan con los vecinos)
  function shapeCity(p) {
    let otra = null;
    for (const name in cityInfo) { const ci = cityInfo[name]; if (ci.polys && (ci.mun || !otra) && inCity(p, ci)) { if (ci.mun) return name; otra = name; } }
    return otra;
  }

  // ---------- Identidad de cada ciudad ----------
  // Cada ciudad es su elemento de Wikidata (Q…), apuntado en la partida: s.ciudadId = { clave: { q, n: nombre, r: región } }.
  // La clave es el nombre que se ve; si dos municipios se llaman igual (San Fernando de Cádiz y el de Bahamas), el que llega
  // después lleva su provincia o su país: «San Fernando (Bahamas)». Antes iban los dos a la misma clave: el segundo pisaba el
  // contorno, los imprescindibles y el porcentaje del primero, y lo pintado en uno contaba para el otro.
  let regLocal = {};   // (sin partida —«Mi progreso» en la web—: el de la partida de la nube, con usarCiudades)
  const regCiudad = () => (PM.state && PM.state.data ? (PM.state.data.ciudadId || (PM.state.data.ciudadId = {})) : regLocal);
  const baseDe = (k) => { const r = regCiudad()[k]; return (r && r.n) || (cityInfo[k] && cityInfo[k].nombre) || k; };
  // (las regiones que pueden distinguir a dos homónimas, de la preferida a la última: provincia, comunidad o estado, país y
  // comarca; nunca el propio nombre —Córdoba, provincia de Córdoba—. «Córdoba (Argentina)», no «Córdoba (Pedanía Capital)»)
  const regionDe = (a, name) => [...new Set([a.province, a.state, a.country, a.county].map((x) => PM.limpio(x || '')).filter((x) => x && x !== name))];
  const regiones = (r) => [].concat(r || []).filter((x) => typeof x === 'string' && x);
  // ¿está p a más de m metros del recuadro bb [s, w, n, e]?
  const lejos = (p, bb, m) => PM.geo.dist(p, [Math.min(Math.max(p[0], bb[0]), bb[2]), Math.min(Math.max(p[1], bb[1]), bb[3])]) > m;
  const centroZona = (tk) => { const [[s, w], [n, e]] = tileBounds(tk); return [(s + n) / 2, (w + e) / 2]; };
  // ¿lo guardado con esta clave está sobre todo lejos de bb? Entonces la clave es de otra ciudad con el mismo nombre. En una
  // partida de antes, con lo de dos homónimas mezclado, el nombre a secas se lo queda la que tiene más (metros pintados y
  // cartas), que es donde estarán los logros; la otra lleva su región
  function datosFuera(k, bb) {
    const s = PM.state && PM.state.data;
    if (!s) return false;
    let dentro = 0, fuera = 0;
    for (const [tk, v] of Object.entries(s.tileNames || {})) if (v && v.city === k) { const w = 1 + ((s.paintedByTile || {})[tk] || 0); if (lejos(centroZona(tk), bb, 15000)) fuera += w; else dentro += w; }
    for (const r of Object.values(s.landmarks || {})) if (r && r.city === k && r.pos) { if (lejos(r.pos, bb, 15000)) fuera += 100; else dentro += 100; }
    return fuera > dentro;
  }
  // La clave de una ciudad: la que ya tenga su Q; si no, su nombre si está libre; si no, «nombre (región)»
  function claveCiudad(name, q, region, bb) {
    const reg = regCiudad(), rs = regiones(region);
    if (q) for (const k in reg) if (reg[k] && reg[k].q === q) { if (!reg[k].r && rs[0]) reg[k].r = rs[0]; return k; }   // (ya conocida; si no se sabía su región, ahora sí)
    // (una que ya se distinguió por su región antes de saber su Q)
    if (rs.length) for (const k in reg) if (reg[k] && !reg[k].q && reg[k].n === name && rs.includes(reg[k].r)) { reg[k].q = q || null; return k; }
    // (o apuntada sin Q ni región —su contorno no traía el Q, o se quitó para hacer sitio— y lo guardado con ella está aquí:
    // es esta misma. Antes se le abría una segunda clave «nombre (región)» a la misma ciudad)
    for (const k in reg) {
      const r = reg[k];
      if (!r || r.q || r.r || r.n !== name || !bb) continue;
      if ((cityInfo[k] && L.otraCiudad(cityInfo[k], q, bb)) || datosFuera(k, bb)) continue;
      r.q = q || null; r.r = rs[0] || '';
      return k;
    }
    const libre = (k) => {
      if (reg[k]) return false;
      const ci = cityInfo[k];
      if (ci && bb && L.otraCiudad(ci, q, bb)) return false;
      return !bb || !datosFuera(k, bb);
    };
    let k = libre(name) ? name : null, r = rs[0] || '';
    for (const x of rs) if (!k && libre(`${name} (${x})`)) { k = `${name} (${x})`; r = x; }
    if (!k && q && libre(`${name} (${q})`)) k = `${name} (${q})`;
    for (let i = 2; !k; i++) if (libre(`${name} (${i})`)) k = `${name} (${i})`;
    reg[k] = { q: q || null, n: name, r };
    if (PM.state && PM.state.save) PM.state.save();
    return k;
  }
  // La ciudad de una zona recién nombrada (Nominatim solo da el nombre): la del contorno si es ella; si no, la homónima
  // que caiga cerca; y si todas las conocidas con ese nombre están lejos, es otra ciudad: clave nueva con su región
  function ciudadDeZona(name, p, region) {
    if (/^(Zona sin nombre|Ciudad desconocida)$/.test(name)) return name;
    const sc = shapeCity(p);
    if (sc && baseDe(sc) === name) return sc;
    const reg = regCiudad(), cands = Object.keys(reg).filter((k) => reg[k] && reg[k].n === name);
    if (!reg[name] && cityInfo[name] && baseDe(name) === name) cands.push(name);
    if (!cands.length) return name;
    const rs = regiones(region), rDe = (k) => (reg[k] && reg[k].r) || (cityInfo[k] && cityInfo[k].r) || '';
    for (const k of cands) { const ci = cityInfo[k]; if (ci && !lejos(p, ci.bbox, 5000)) return k; }
    // de otra región (sabiendo las dos): otra ciudad con el mismo nombre, con su propia clave
    if (rs.length && cands.every((k) => rDe(k) && !rs.includes(rDe(k)))) return claveCiudad(name, null, region, [p[0], p[1], p[0], p[1]]);
    // de la misma región, o sin saberla: la que ya conocíamos aunque caiga lejos de su contorno (un enclave, o Nominatim que
    // nombra mal una zona: una del puerto de Barcelona salió como «Sant Boi de Llobregat» y se le abría «Sant Boi de Llobregat
    // (Barcelona)»). Si de verdad es otra, al llegar su contorno (ensureCity) se le abre su clave y fixRecords le pasa la zona
    return cands.find((k) => rDe(k) && rs.includes(rDe(k))) || (cands.includes(name) ? name : cands[0]);
  }
  // ---------- Municipios de España (2-ene-2027) ----------
  // El nombre, el contorno exacto (3 m) y los metros de calle de los 8.130 municipios van preparados (scripts/pois/municipios.mjs →
  // data/municipios.json y GitHub Pages), iguales para todos. Antes se preguntaba a Nominatim celda a celda: si no respondía salía
  // «Ciudad desconocida», la celda era entera del municipio de su centro, el contorno venía con 30 m de error (en un límite por el
  // medio de la calle, una acera caía en cada ciudad) y los metros para el % se pedían a Overpass, que pasa días caído.
  // Fuera de España, lo mismo con las ciudades del catálogo que tienen límite oficial y los municipios de alrededor, más Portugal y
  // Andorra enteros (municipios-mundo.mjs): su índice va por cuadrículas de 2° y se baja la de donde estás. En el resto, Nominatim.
  const MUN_CDN = 'https://luzferlux77.github.io/pintamapa-app/municipios/', MUN_PASO = 250;   // (rejilla del índice, en milésimas de grado)
  let munP = null, munFallo = 0;
  function municipios() {
    if (munP && munFallo && Date.now() - munFallo > 30000) { munP = null; munFallo = 0; }
    if (!munP) munP = (typeof fetch === 'undefined' ? Promise.resolve(null) : fetch('data/municipios.json').then((r) => (r.ok ? r.json() : null)).catch(() => null)).then((j) => {
      if (!j || !Array.isArray(j.m)) { munFallo = Date.now(); return null; }
      const I = { t: j.t, p: j.p || {}, rej: new Map(), porQ: new Map() };
      for (const m of j.m) munPoner(I, m);
      cuadP.clear();
      return I;
    });
    return munP;
  }
  function munPoner({ rej, porQ }, m) {
    if (m[1]) porQ.set(m[1], m);
    for (let a = Math.floor(m[3] / MUN_PASO); a <= Math.floor(m[5] / MUN_PASO); a++) for (let b = Math.floor(m[4] / MUN_PASO); b <= Math.floor(m[6] / MUN_PASO); b++) { const k = a + '_' + b; if (!rej.has(k)) rej.set(k, []); rej.get(k).push(m); }
  }
  let mundoP = null, mundoFallo = 0;
  const cuadP = new Map();   // cuadrícula → promesa de tenerla puesta en el índice
  function munMundo() {
    if (mundoP && mundoFallo && Date.now() - mundoFallo > 30000) { mundoP = null; mundoFallo = 0; }
    if (!mundoP) mundoP = fetch('data/municipios-mundo.json').then((r) => (r.ok ? r.json() : null)).catch(() => null).then((j) => { if (!j || !Array.isArray(j.c)) { mundoFallo = Date.now(); return null; } return { t: j.t, c: new Set(j.c) }; });
    return mundoP;
  }
  function munCuad(I, M, k) {
    if (!cuadP.has(k)) {
      const p = (async () => {
        let d = await cache.get('muni:' + k);
        if (!d || d.t !== M.t) {
          try { const r = await fetch(MUN_CDN + 'i/' + k + '.json?v=' + M.t, plazo(15000)); if (r.ok) { const j = await r.json(); if (Array.isArray(j.m)) { d = { t: M.t, p: j.p || {}, m: j.m }; cache.put('muni:' + k, d); } } } catch (e) { /* sin conexión: lo guardado, si había */ }
        }
        if (!d) return false;
        Object.assign(I.p, d.p);
        for (const m of d.m) if (!I.porQ.has(m[1])) { m.t = d.t; munPoner(I, m); }
        return true;
      })();
      cuadP.set(k, p);
      p.then((ok) => { if (!ok) cuadP.delete(k); }, () => cuadP.delete(k));   // (se volverá a pedir)
    }
    return cuadP.get(k);
  }
  // el índice, con lo que haya fuera de España en esta caja (en grados) ya puesto
  async function munZona(s, w, n, e) {
    const I = await municipios(), M = I ? await munMundo() : null;
    if (M) {
      const ks = [];
      for (let a = Math.floor(s / 2); a <= Math.floor(n / 2); a++) for (let b = Math.floor(w / 2); b <= Math.floor(e / 2); b++) if (M.c.has(a + '_' + b)) ks.push(a + '_' + b);
      if (ks.length) await Promise.all(ks.map((k) => munCuad(I, M, k).catch(() => false)));
    }
    return I;
  }
  const munEsp = (m) => /^\d/.test(m[0]), munT = (I, m) => m.t || I.t;
  // los municipios cuya caja toca esta (en grados): uno en el interior, hasta media docena en un límite
  function munEnCaja(I, s, w, n, e) {
    const out = new Set();
    for (let a = Math.floor(s * 1000 / MUN_PASO); a <= Math.floor(n * 1000 / MUN_PASO); a++) for (let b = Math.floor(w * 1000 / MUN_PASO); b <= Math.floor(e * 1000 / MUN_PASO); b++)
      for (const m of I.rej.get(a + '_' + b) || []) if (m[3] <= n * 1000 && m[5] >= s * 1000 && m[4] <= e * 1000 && m[6] >= w * 1000) out.add(m);
    return [...out];
  }
  const munFormas = new Map();   // código → promesa de su contorno (polys en [lon, lat], como cityInfo), o null si no ha llegado
  function munForma(I, m) {
    if (!munFormas.has(m[0])) {
      const p = (async () => {
        let d = await cache.get('mun:' + m[0]);
        if (!d || d.t !== munT(I, m)) {
          try { const r = await fetch(MUN_CDN + m[0] + '.json?v=' + munT(I, m), plazo(15000)); if (r.ok) { d = { t: munT(I, m), g: (await r.json()).g }; cache.put('mun:' + m[0], d); } } catch (e) { /* sin conexión: lo guardado, si había */ }
        }
        if (!d || !Array.isArray(d.g)) return null;
        const polys = d.g.map((pol) => pol.map((a) => { const o = []; let x = 0, y = 0; for (let i = 0; i + 1 < a.length; i += 2) { x += a[i]; y += a[i + 1]; o.push([x / 1e5, y / 1e5]); } return o; }));
        return polys.length ? { polys, bbox: [m[3] / 1000, m[4] / 1000, m[5] / 1000, m[6] / 1000] } : null;
      })();
      munFormas.set(m[0], p);
      p.then((f) => { if (!f) munFormas.delete(m[0]); }, () => munFormas.delete(m[0]));   // (se volverá a pedir)
    }
    return munFormas.get(m[0]);
  }
  // apunta un municipio como ciudad de la partida: su contorno exacto en el sitio del aproximado, su país y sus metros
  function munRegistrar(I, m, f) {
    // (si la partida ya la tiene, sin Q, con otra mayúscula o acento —«el Prat de Llobregat»—, sigue con su nombre: es la misma)
    const suya = Object.values(regCiudad()).find((x) => x && !x.q && x.n && x.n !== m[2] && nomBarrio(x.n) === nomBarrio(m[2]));
    const pais = munEsp(m) ? 'España' : I.p[m[0].slice(0, 2)] || '', reg = (munEsp(m) ? [I.p[m[0].slice(0, 2)], pais] : [pais]).filter((x) => x && x !== m[2]), key = claveCiudad((suya && suya.n) || m[2], m[1] || null, reg, f.bbox), prev = cityInfo[key];
    if (m[1]) barriosFijos(m[1]).catch(() => {});   // (sus barrios oficiales, aunque no sea una de las ciudades con álbum)
    const s = PM.state && PM.state.data;
    if (s) {
      const cs = s.countries || (s.countries = {});
      if (!cs[key]) cs[key] = { name: pais, cc: munEsp(m) ? 'es' : m[0].slice(0, 2).toLowerCase() };
      munMetros(key, m);
    }
    if (prev && prev.mun === munT(I, m)) return key;
    const otra = L.otraCiudad(prev, m[1] || null, f.bbox);
    cityInfo[key] = { v: CITY_V, q: m[1] || null, nombre: (!otra && prev && prev.nombre) || m[2], r: (regCiudad()[key] || {}).r || reg[0] || '', pop: m[8] || 0, polys: f.polys, bbox: f.bbox, t: Date.now(), mun: munT(I, m),
      must: otra ? null : (prev || {}).must || null, mustT: otra ? null : (prev || {}).mustT || null };
    if (!otra && prev && prev.foto !== undefined) cityInfo[key].foto = prev.foto;
    mustCache = null; albMem.delete(key);
    saveCityInfo();
    scheduleReassign();
    emit('named', { city: key, mun: 1 });
    return key;
  }
  // los metros de calle del municipio, para su %: los del índice, cortados por el límite (con ellos ya no hace falta medirlo)
  function munMetros(key, m) {
    const c = PM.state.data.cities || (PM.state.data.cities = {}), a = c[key];
    if (!(m[7] > 0) || (a && a.total === m[7] && a.area)) return;
    c[key] = Object.assign({}, a, { total: m[7], area: 1 }); delete c[key].src;
    PM.state.save(); emit('city', { city: key });
  }
  // La ciudad de una celda: la de la mayoría de sus calles. Deja listos TODOS los municipios que pisan sus calles, para que en un límite
  // cada calle cuente para el suyo. null: no es España (o no ha llegado el contorno: provisional, el único que puede ser)
  async function munDeZona(key) {
    const t = tiles[key], [[s, w], [n, e]] = tileBounds(key), I = !demoMode && t ? await munZona(s, w, n, e) : null;
    if (!I) return null;
    const cands = munEnCaja(I, s, w, n, e);
    if (!cands.length) return null;
    const formas = await Promise.all(cands.map((m) => munForma(I, m).catch(() => null))), pcs = t.pieces.filter((pc) => pc.mid), metros = cands.map(() => 0);
    let fuera = 0;
    for (const pc of pcs) { const i = formas.findIndex((f) => f && inCity(pc.mid, f)); if (i >= 0) metros[i] += pc.len || 1; else fuera += pc.len || 1; }
    let mejor = -1;
    metros.forEach((x, i) => { if (x > 0 && (mejor < 0 || x > metros[mejor])) mejor = i; });
    const claves = metros.map((x, i) => (x > 0 ? munRegistrar(I, cands[i], formas[i]) : null));
    if (mejor >= 0 && metros[mejor] >= fuera) return { city: claves[mejor] };
    if (formas.some((f) => !f) && cands.length === 1 && munEsp(cands[0]) && pcs.length) return { city: claveDeQ(cands[0][1]) || cands[0][2], provisional: true };
    return null;
  }
  const claveDeQ = (q) => { const reg = regCiudad(); return (q && Object.keys(reg).find((k) => reg[k] && reg[k].q === q)) || null; };
  // el municipio de un punto suelto (una ciudad de la partida en la que hoy no estás): su clave, o null si no es España
  async function munDePunto(p) {
    const I = demoMode ? null : await munZona(p[0], p[1], p[0], p[1]);
    if (!I) return null;
    for (const m of munEnCaja(I, p[0], p[1], p[0], p[1])) { const f = await munForma(I, m); if (f && inCity(p, f)) return munRegistrar(I, m, f); }
    return null;
  }

  // contorno de la ciudad que hay en ese punto (Nominatim, en la misma cola que los nombres de barrio: 1 por segundo)
  const cityAsked = new Set();
  function ensureCity(lat, lon) {
    if (demoMode || !PM.state || typeof fetch === 'undefined') return;
    const c = shapeCity([lat, lon]);
    if (c) { if (!cityInfo[c].must) cityMust(c); else mustAlDia(c); return; }
    const k = lat.toFixed(3) + ',' + lon.toFixed(3);
    if (cityAsked.has(k)) return;
    cityAsked.add(k);
    nameQueue.push({ city: [lat, lon] });
    if (!naming) drainNames();
  }
  async function fetchCityShape(lat, lon) {
    if (shapeCity([lat, lon])) return;
    { const k = await munDePunto([lat, lon]).catch(() => null); if (k) { cityMust(k); return k; } }   // (en España, el nuestro)
    try {
      const r = await PM.nominatim(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=10&accept-language=es&extratags=1&polygon_geojson=1&polygon_threshold=0.0003&lat=${(+lat).toFixed(3)}&lon=${(+lon).toFixed(3)}`, 20000);   // (por la cola común: 1 por segundo)
      const j = await r.json(), a = j.address || {}, g = j.geojson;
      const name = PM.limpio(a.city || a.town || a.village || a.municipality);
      if (!name || !g || !/Polygon$/.test(g.type) || (j.name && j.name !== name)) return;   // sin contorno de municipio: se sigue por celdas
      const rnd = (ring) => ring.map((q) => [+q[0].toFixed(5), +q[1].toFixed(5)]);
      const polys = (g.type === 'Polygon' ? [g.coordinates] : g.coordinates).map((poly) => poly.map(rnd));
      let bb = [90, 180, -90, -180];
      polys.forEach((poly) => poly[0].forEach(([x, y]) => { bb = [Math.min(bb[0], y), Math.min(bb[1], x), Math.max(bb[2], y), Math.max(bb[3], x)]; }));
      const ex = j.extratags || {}, q = /^Q\d+$/.test(ex.wikidata || '') ? ex.wikidata : null, region = regionDe(a, name);
      // (otra ciudad con el mismo nombre —Córdoba, Valencia, San Fernando—: va con su propia clave, sin tocar la que ya conocíamos)
      const key = claveCiudad(name, q, region, bb), prev = cityInfo[key];
      const otra = L.otraCiudad(prev, q, bb);
      if (otra) mustCache = null;
      cityInfo[key] = { v: CITY_V, q, nombre: name, r: (regCiudad()[key] || {}).r || region[0] || '', pop: parseInt(String(ex.population || '').replace(/\D/g, ''), 10) || 0, polys, bbox: bb, t: Date.now(), must: otra ? null : (prev || {}).must || null, mustT: otra ? null : (prev || {}).mustT || null };
      albMem.delete(key);
      saveCityInfo();
      scheduleReassign();
      emit('named', { city: key });
      cityMust(key);
      return key;
    } catch (e) { /* sin conexión: se volverá a pedir en otra sesión */ }
  }
  // los lugares más conocidos del municipio (una sola vez por ciudad)
  const mustBusy = new Set();
  async function cityMust(name) {
    const ci = cityInfo[name];
    if (!ci || ci.must || mustBusy.has(name) || !PM.wikidata || !PM.wikidata.fetchTop) return;
    mustBusy.add(name);
    try {
      // gran ciudad con precarga: sus imprescindibles ya vienen elegidos (interés turístico + visitas reales en Wikipedia)
      const pc = ci.q && (await preIdx()).find((c) => c.q === ci.q), pd = pc && await precarga(pc.q, pc.t);
      const pm = pd && (pd.must || []).filter((m) => m && m.q && inCity(m.pos, ci));
      if (pm && pm.length >= 3) { cityInfo[name].must = pm; cityInfo[name].mustT = pc.t; mustCache = null; albMem.delete(name); saveCityInfo(); emit('named', { city: name }); return; }
      const [s0, w0, n0, e0] = ci.bbox;
      const big = ci.pop ? ci.pop >= 400000 : (n0 - s0) * (e0 - w0) > 0.02;   // ciudad grande: solo lo bastante conocido (la consulta es más ligera)
      const ctl = new AbortController(), to = setTimeout(() => ctl.abort(), 60000);
      const els = await PM.wikidata.fetchTop(s0, w0, n0, e0, big ? 6 : 2, (u, o) => fetch(u, { ...o, signal: ctl.signal }));
      clearTimeout(to);
      // los de más interés turístico del término municipal (motor de lugares: fama, protección, tipo, antigüedad; nunca
      // hoteles, residencias, escuelas, polideportivos, hospitales, estaciones ni cementerios)
      const inside = (els || []).filter((el) => el && inCity([el.lat, el.lon], ci)), list = L.elegirImprescindibles(inside, mustCount(ci, inside));
      if (!list.length) throw new Error('sin lugares conocidos');   // no se guarda vacía: se vuelve a pedir en otra sesión
      cityInfo[name].must = list;
      mustCache = null;
      albMem.delete(name);
      saveCityInfo();
      emit('named', { city: name });
    } catch (e) { console.warn('Imprescindibles pendientes', e); }   // (sin el nombre de la ciudad: el aviso va al informe de errores)
    // (si falló, no se reintenta en esta sesión: nada de pedírselo a Wikidata en bucle)
  }
  // La lista fija cambia solo cuando se renueva la precarga (cada ciudad lleva su versión en el índice): si no, se quedaba la
  // que el móvil guardó la primera vez, para siempre. Se mira una vez por sesión y ciudad; sin datos nuevos, sigue la que había.
  const mustRevisada = new Set();
  async function mustAlDia(name) {
    const ci = cityInfo[name];
    if (!ci || !ci.q || mustRevisada.has(name)) return;
    mustRevisada.add(name);
    const pc = (await preIdx()).find((c) => c.q === ci.q);
    if (!pc || pc.t === ci.mustT) return;
    const pd = await precarga(pc.q, pc.t), pm = pd && (pd.must || []).filter((m) => m && m.q && inCity(m.pos, ci));
    if (pm && pm.length >= 3) { ci.must = pm; ci.mustT = pc.t; mustCache = null; albMem.delete(name); saveCityInfo(); emit('named', { city: name }); }
  }
  const matchMust = L.matchMust;

  // ---------- Imprescindibles: en cada ciudad, los lugares que no te puedes perder ----------
  // SOLO los de la lista fija de su ciudad (arriba): da igual por qué barrio andes o qué hay cargado.
  // Nunca estaciones, paradas, hospitales ni cementerios. Sin lista todavía (sin conexión), ninguno: llegará luego.
  function updateMustSee() {
    const allBy = {};
    for (const id in landmarks) {
      const lm = landmarks[id], city = api.cityAt(lm.pos);
      if (city && cityInfo[city] && cityInfo[city].must) (allBy[city] = allBy[city] || []).push(lm);
    }
    // (id → su puesto en la lista: el primero de la ciudad es una carta épica como poco, y los demás, raras —L.realzar—)
    const must = new Map();
    for (const city in allBy) cityInfo[city].must.forEach((e, i) => { const lm = matchMust(e, allBy[city]); if (lm && !(must.get(lm.id) <= i + 1)) must.set(lm.id, i + 1); });
    let changed = false;
    for (const id in landmarks) {
      const lm = landmarks[id], f = fijo(id);
      if (f) { if (lm.must !== f.must) { L.fijar(lm, f); changed = true; } continue; }   // (en una ciudad con catálogo, lo dice el catálogo)
      const m = must.has(id), antes = lm.rarity;
      if (!!lm.must !== m) { lm.must = m; changed = true; }
      L.realzar(lm, must.get(id));
      if (lm.rarity !== antes) changed = true;
    }
    return changed;
  }
  // Selección de lugares DETERMINISTA: se guardan todos los candidatos que llegan (aceptados o no) y en cada carga se
  // recalcula la selección completa con un orden fijo (conquistados, principales, importancia y, a igualdad, el id).
  // Así el resultado depende solo de los datos y no del orden en que llegan (antes, en un móvil llegaba antes lo de
  // OpenStreetMap y en otro lo de Wikidata, y a cada uno le salían lugares distintos: la Font dels Nens de la Ciutadella).
  const pool = {};   // id -> candidato
  // Lo que VALE para la app: en una ciudad con catálogo, la ficha del catálogo (posición corregida con el catastro, nombre, tipo, nivel,
  // rareza y estrella) sobre los datos en directo. Antes el catálogo solo decía QUÉ lugares salen y todo lo demás era del
  // candidato sin corregir: 3.584 lugares estaban en el mapa fuera de su sitio (el Ángel Caído, a 1.199 m) y 5.221 con otra
  // rareza que en su álbum (auditoría v0.9.74, MAP-01 y MAP-02). El candidato (pool) nunca se toca: se hace una copia
  const catLm = new Map();
  const fijo = (id) => { const q = enCatalogo && enCatalogo.get(id); return q ? catalogos.get(q).lugares.get(id) : null; };
  function lugar(id) {
    const f = fijo(id), base = pool[id];
    if (!f) return base;
    let c = catLm.get(id);
    if (!c || c.base !== base || c.f !== f) { c = { base, f, lm: L.deCatalogo(f, base) }; catLm.set(id, c); }
    return c.lm;
  }
  // todos los que hay: los candidatos y los del catálogo aunque su zona no haya cargado
  function lugares() {
    const ids = new Set(Object.keys(pool));
    if (enCatalogo) for (const id of enCatalogo.keys()) ids.add(id);
    return [...ids].map(lugar);
  }
  // Un edificio grande sale en varias teselas del mapa con posiciones distintas (cada una mide su trozo): de todas las
  // copias con el mismo id se queda SIEMPRE la misma (la más al sur y al oeste), lleguen en el orden que lleguen.
  // Antes se quedaba la primera que llegaba: según el orden de carga caía en una zona u otra y cambiaba la selección.
  // Y si son el mismo sitio con datos de días distintos (la precarga y la consulta por zona), gana el que tiene más
  // artículos (y luego más protección): tampoco depende de cuál llegue antes.
  // (la copia de la precarga va por delante: solo ella sabe lo que recomiendan las guías, qué objetos del mapa es y cuánto se lee)
  // Orden COMPLETO: a igualdad de lo anterior decide lo siguiente, hasta el nombre y el tipo. Antes dos versiones que
  // empataban en «tiene guía» (una citada por 1 guía y otra por 3) dependían de cuál llegara primero.
  const extra = (x) => (x.guia ? 2 : 0) + (x.osm ? 1 : 0) + (x.pv ? 1 : 0);
  const CLAVES = [(x) => extra(x), (x) => +x.guia || 0, (x) => (x.osm || []).length, (x) => +x.pv || 0,
    (x) => -x.pos[0], (x) => -x.pos[1], (x) => +x.wp || 0, (x) => +x.her || 0, (x) => +x.prio || 0];
  function before(a, b) {
    for (const f of CLAVES) { const u = f(a), v = f(b); if (u !== v) return u > v; }
    // (hasta el contenido: con qué objetos del mapa está enlazado, su ficha y su artículo; dos copias con el mismo número de
    // enlaces pero distintos —n111 y n222— dependían del orden, y esos enlaces deciden qué otros lugares son duplicados)
    const t = (x) => [x.name, x.kind, x.emoji, x.texto, (x.osm || []).slice().sort().join(','), x.wd, x.wiki, x.rarity, x.her, x.anio].map((v) => (v == null ? '' : String(v))).join('\u0000');
    return t(a) < t(b);
  }
  function commitLandmarks(list) {
    for (const lm of list) {
      const o = pool[lm.id];
      if (!o) pool[lm.id] = lm;
      // (una versión mejor del mismo sitio sustituye también a la que está en el mapa, conquistada o no: antes la
      // conquistada se quedaba con los datos viejos porque no se puede quitar)
      else if (o !== lm && before(lm, o)) { pool[lm.id] = lm; if (landmarks[lm.id]) landmarks[lm.id] = lugar(lm.id); }
    }
    selectLandmarks();
  }
  let lastWhy = new Map();   // por qué entra o se queda fuera cada candidato (para depurar: W.porque)
  // Tu carta conquistada pasa al lugar VIGENTE cuando es el mismo sitio con otro identificador (de otra fuente o de una
  // versión anterior): así no sale dos veces (la conquistada y otra «sin conquistar» al lado) y cuenta como el
  // imprescindible que es. Se conservan fecha, visitas, foto y puntos; la posición y los datos pasan a ser los de ahora.
  // Registra la retirada/traslado oldId → newId rompiendo cualquier ciclo inverso (newId → oldId) y acortando cadenas
  function apuntarGone(s, oldId, newId) {
    if (!oldId || oldId === newId) return;
    const g = s.lmGone || (s.lmGone = {});
    if (typeof newId === 'string') {
      delete g[newId];
      for (const k of Object.keys(g)) if (g[k] === oldId) { if (k === newId) delete g[k]; else g[k] = newId; }
    }
    g[oldId] = newId;
  }
  function trasladar(s, oldId, newId, lm) {
    const r = s.landmarks[oldId];
    if (!r || oldId === newId) return;
    s.landmarks[newId] = Object.assign({}, r, lm ? { name: lm.name, kind: lm.kind, emoji: lm.emoji, rarity: lm.rarity, nivel: lm.nivel || 1,
      pos: [+lm.pos[0].toFixed(6), +lm.pos[1].toFixed(6)], wiki: lm.wiki || r.wiki || null, wd: lm.wd || r.wd || null,
      // (y lo que se sabe del sitio: patrimonio, año, visitantes, idiomas y el texto propio de un lugar añadido a mano. Antes
      // se quedaban atrás y la carta trasladada seguía «dudosa» y sin su descripción —informe de Gemini (2)—)
      her: lm.her != null ? lm.her : r.her, anio: lm.anio || r.anio || 0, vis: lm.vis || r.vis || 0, wp: lm.wp || r.wp || 0 } : {},
    lm && lm.arq ? { arq: 1 } : {}, lm && lm.cat ? { cat: 1 } : {},
    lm && lm.texto ? { texto: lm.texto, fuente: lm.fuente } : {});
    delete s.landmarks[oldId];
    for (const k of ['cardInfo', 'cardPhotos']) if (s[k] && s[k][oldId]) { if (!s[k][newId]) s[k][newId] = s[k][oldId]; delete s[k][oldId]; }
    // (en la nube la foto se guarda con el identificador del lugar: con el nuevo hay que volver a subirla)
    if (s.cardPhotos && s.cardPhotos[newId]) s.cardPhotos[newId] = Object.assign({}, s.cardPhotos[newId], { up: 0 });
    if (PM.cards && PM.cards.moverFoto) PM.cards.moverFoto(oldId, newId);
    apuntarGone(s, oldId, newId);   // (para que la copia de la nube no la devuelva con el identificador viejo, sin crear ciclos)
  }
  // ¿están ya todos los datos de la zona de este punto? (sus calles cargadas y, si el lugar venía de Wikidata, también
  // los lugares de Wikidata de esa zona: se nota en que ya hay alguno)
  // (lo dicen las marcas de la zona: llegó la respuesta entera de Wikidata, o los lugares de la fuente de los lugares. Antes
  // bastaba con que hubiera UN lugar de Wikidata en la zona, y con eso se podía quitar o trasladar una carta)
  const zonaWd = new Set(), zonaVt = new Set();
  function marcarZona(k, c) { if (c && !c.wdMiss) zonaWd.add(k); if (c && c.vtPois) zonaVt.add(k); }
  function zonaCompleta(pos, id) {
    if (!pos) return false;
    const k = tileKeyOf(pos[0], pos[1]), t = tiles[k];
    if (!t || !t.loaded) return false;
    return /^n?Q\d+$/.test(id) ? zonaWd.has(k) : zonaVt.has(k);
  }
  function migrarConquistas() {
    const s = PM.state && PM.state.data;
    if (!s || !s.landmarks) return 0;
    const sueltas = Object.entries(s.landmarks).filter(([id, r]) => r.pos && !lugar(id));
    if (!sueltas.length) return 0;
    const cel = (p) => Math.floor(p[0] / 0.005) + '_' + Math.floor(p[1] / 0.005), grid = new Map();
    for (const lm of lugares()) if (lm.pos && !s.landmarks[lm.id]) { const k = cel(lm.pos); (grid.get(k) || grid.set(k, []).get(k)).push(lm); }
    let n = 0;
    for (const [id, r] of sueltas) {
      // de los lugares de ahora que son el mismo sitio, el mejor: el del mismo nombre y, si no, el más cercano
      const i = Math.floor(r.pos[0] / 0.005), j = Math.floor(r.pos[1] / 0.005);
      let best = null, bs = Infinity;
      for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) {
        for (const lm of grid.get((i + a) + '_' + (j + b)) || []) {
          if (s.landmarks[lm.id] || !L.mismaCarta(r, lm)) continue;
          // (que estén cerca y sean del mismo tipo no basta si su zona aún no ha cargado: su lugar puede estar por llegar, y
          // la carta se iría a la casa de al lado)
          if (!L.sameName(r.name, lm.name) && !(r.wd && r.wd === lm.wd) && !zonaCompleta(r.pos, id)) continue;
          const sc = PM.geo.dist(r.pos, lm.pos) - (L.sameName(r.name, lm.name) ? 1000 : 0);
          if (sc < bs) { bs = sc; best = lm; }
        }
      }
      if (best) { trasladar(s, id, best.id, best); n++; }
    }
    if (n) { PM.state.save(); emit('lmMigrated', { n }); }
    return n;
  }
  function selectLandmarks() {
    migrarConquistas();
    // La selección es COMÚN: no sabe qué has conquistado (antes lo conquistado iba primero y ocupaba cupo: a quien tenía
    // la Biblioteca Sofia Barat le desaparecía el Taller Masriera, y a quien no, no)
    const { keep, why, dup } = L.seleccionar(lugares(), { zona: (p) => tileKeyOf(p[0], p[1]) });
    // dentro de una ciudad con catálogo fijo, sus lugares de Wikidata y los añadidos a mano son los de su álbum y solo esos (ver
    // cargarCatalogo). Los de OpenStreetMap sin Wikidata no están en los álbumes: siguen con el motor de siempre —parroquias,
    // mercados, bibliotecas, campos de fútbol, comercios—, que ya salen de una sola fuente igual para todos (auditoría v0.9.27,
    // CAT-01). Y solo se quita un lugar si cae DENTRO del contorno oficial de una ciudad con su catálogo ya cargado: lo que queda
    // fuera de todos —la Cripta de la Colonia Güell, en un pueblo sin álbum— no se toca (CAT-02)
    if (catalogos && catalogos.size) {
      // (la selección retoca lo que recibe —iglesia principal, tipo heredado del mapa—: en lo del catálogo manda el catálogo)
      for (const [id, q] of enCatalogo) { keep.add(id); why.set(id, 'del catálogo de ' + catalogos.get(q).nombre); L.fijar(lugar(id), fijo(id)); }
      for (const id in pool) {
        if (enCatalogo.has(id)) continue;
        const lm = pool[id];
        if (!(lm.wd || /^nM/.test(id)) || !lm.pos) continue;
        // (una zona de la que aún no hay datos preparados no está en el catálogo: ahí sigue el motor en directo. Puebla se quedaba con
        // 9 lugares porque el catálogo, hecho sin sus zonas, quitaba todo lo demás —auditoría v0.9.74, DAT-01—)
        if (zonasHechas && zonasHechas.size && PM.precargaFormato && !zonasHechas.has(PM.precargaFormato.celda(tileKeyOf(lm.pos[0], lm.pos[1])))) continue;
        const cat = catalogoDe(lm.pos);
        if (cat) { keep.delete(id); why.set(id, 'fuera del catálogo de ' + cat.nombre + ' (la lista fija de la ciudad, igual para todos)'); }
      }
      // (si la selección en directo había dejado un lugar del catálogo como duplicado de uno del mapa, el del catálogo gana: si no,
      // saldrían los dos en el mismo sitio; y se invierte el enlace dup para migrar tu carta del mapa al catálogo aunque cambie de idioma)
      if (dup) {
        const inv = [];
        for (const [a, b] of dup) if (enCatalogo.has(a) && !enCatalogo.has(b) && keep.has(b)) { keep.delete(b); why.set(b, 'duplicado de ' + (lugar(a) ? lugar(a).name : a) + ' (del catálogo de la ciudad)'); inv.push([b, a]); }
        for (const [b, a] of inv) dup.set(b, a);
      }
    }
    const s = PM.state && PM.state.data;
    // tu carta de una versión que la selección deja fuera (duplicada, o demasiado cerca de la que se queda) pasa al sitio
    // que se queda si de verdad es el mismo (L.mismaCarta, la regla estricta); fecha, visitas y foto se conservan. Si no es
    // el mismo, se queda como está. Preferencia: el que la selección da por su duplicado, el del mismo nombre, el más cerca
    if (s) {
      const G = 0.003, gk = (p) => Math.floor(p[0] / G) + '_' + Math.floor(p[1] / G), grid = new Map();
      for (const id of keep) { const lm = lugar(id); if (lm.pos && !s.landmarks[id]) { const k = gk(lm.pos); (grid.get(k) || grid.set(k, []).get(k)).push(lm); } }
      let n = 0;
      for (const id of Object.keys(s.landmarks)) {
        const yo = lugar(id);
        if (!yo || !yo.pos || keep.has(id)) continue;
        const pref = dup && dup.get(id), i = Math.floor(yo.pos[0] / G), j = Math.floor(yo.pos[1] / G);
        let best = null, bs = Infinity;
        for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (const lm of grid.get((i + a) + '_' + (j + b)) || []) {
          // (el que la selección da por su duplicado ya es el mismo sitio en el mapa de todos: la carta va con él, aunque
          // el nombre esté en otro idioma, «Mercat de Sant Antoni» / «Mercado de San Antonio»)
          if (s.landmarks[lm.id] || (lm.id !== pref && !L.mismaCarta(yo, lm))) continue;
          const sc = PM.geo.dist(yo.pos, lm.pos) - (lm.id === pref ? 1e6 : 0) - (L.sameName(yo.name, lm.name) ? 1000 : 0);
          if (sc < bs) { bs = sc; best = lm; }
        }
        if (best) { trasladar(s, id, best.id, best); n++; }
      }
      if (n) { PM.state.save(); emit('lmMigrated', { n }); }
    }
    lastWhy = why; lastKeep = keep;
    // se aplica: fuera los que ya no tocan (nunca lo conquistado) y dentro los nuevos
    for (const id of Object.keys(landmarks)) if (!keep.has(id) && pool[id]) removeLandmark(id);
    for (const id of keep) if (!landmarks[id] || (enCatalogo && enCatalogo.has(id) && landmarks[id] !== lugar(id))) accept(lugar(id));
    // lo tuyo, aparte: lo conquistado sigue en el mapa aunque no esté en la selección común, sin quitarle sitio a nada
    if (s) for (const id in s.landmarks) if (pool[id] && !keep.has(id)) { if (!landmarks[id]) accept(lugar(id)); why.set(id, 'conquistado (fuera de la selección común: ' + (why.get(id) || '—') + ')'); }
  }
  // Diagnóstico de lugares (Perfil → Ayuda): para comparar dos móviles en el mismo sitio. b = [s, w, n, e] de lo que se ve.
  // «huella»: un código de la lista COMÚN de lugares en pantalla (sin lo tuyo conquistado): si dos móviles dan la misma, ven
  // los mismos lugares; si no, las demás cifras dicen por qué (datos de la ciudad sin cargar, zonas a medias, otra versión…)
  // (a petición del usuario, 21-nov-2026: «a Clelia no le aparecen los mismos lugares que a mí»)
  let lastKeep = new Set();
  // (p: un punto; se mira su zona de ~1 km y las 8 de alrededor —un área fija, igual en cualquier móvil, sea cual sea su
  // pantalla o su zoom—)
  function diagnostico(p) {
    const [i, j] = tileIJ(tileKeyOf(p[0], p[1])), b = [(i - 1) * TILE, (j - 1) * TILE, (i + 2) * TILE, (j + 2) * TILE];
    const en = (p) => !!p && p[0] >= b[0] && p[0] <= b[2] && p[1] >= b[1] && p[1] <= b[3];
    const comunes = [], tuyos = [], origen = { precarga: 0, mapa: 0, mano: 0 };
    for (const id in landmarks) {
      if (!en(landmarks[id].pos)) continue;
      if (!lastKeep.has(id)) { tuyos.push(id); continue; }
      comunes.push(id);
      origen[/^nM/.test(id) ? 'mano' : /^n?Q\d+$/.test(id) ? 'precarga' : 'mapa']++;
    }
    comunes.sort();
    let h = 2166136261; for (const c of comunes.join(',')) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619) >>> 0; }
    const zonas = { total: 0, sinCalles: 0, sinWikidata: 0, sinMapa: 0 };
    for (const k in tiles) {
      const [[s, w], [n, e]] = tileBounds(k);
      if (n < b[0] || s > b[2] || e < b[1] || w > b[3]) continue;
      zonas.total++;
      if (!tiles[k].loaded) zonas.sinCalles++;
      if (!zonaWd.has(k)) zonas.sinWikidata++;
      if (!zonaVt.has(k)) zonas.sinMapa++;
    }
    const idx = {}; for (const c of preIndex || []) idx[c.q] = c.t;
    const ciudades = Object.entries(preData).map(([q, d]) => ({ q, nombre: d.name, t: d.t, alDia: !idx[q] || idx[q] === d.t, n: d.els.length }));
    const bar = barrioOf(p);
    return { huella: h.toString(36).toUpperCase().padStart(7, '0').slice(-7), zona: tileKeyOf(p[0], p[1]), comunes: comunes.length, tuyos: tuyos.length, origen, zonas, ciudades,
      barrio: { id: bar.id, nombre: bar.name, oficial: !!(bar.rel && bar.rel.fijo) }, catalogo: (catalogoDe(p) || {}).nombre || null, candidatos: Object.keys(pool).length, cacheV: CACHE_V };
  }
  // por qué un lugar está (o no) en el mapa y cómo se calcula su puntuación
  function porque(id) {
    const lm = lugar(id) || landmarks[id];
    if (!lm) return null;
    return { nombre: lm.name, tipo: lm.kind, nivel: lm.nivel, rareza: lm.rarity, imprescindible: !!lm.must, importancia: lm.valor, puntos: lm.prio, desglose: lm.desglose, idiomas: lm.wp, proteccion: lm.her, iconico: !!lm.principal, enMapa: !!landmarks[id], motivo: lastWhy.get(id) || (landmarks[id] ? 'conquistado' : '—') };
  }

  // ---------------- Trocear calles ----------------
  // Avenida ancha: se pinta entera (ambas calzadas) aunque la recorras por una sola acera
  function isWide(tags) {
    if (!tags) return false;
    const h = tags.highway || '';
    if (/^(primary|secondary)$/.test(h)) return true;
    if (tags.dual_carriageway === 'yes') return true;
    if (tags.oneway === 'yes' && /^(primary|secondary|tertiary)(_link)?$/.test(h)) return true;
    if (parseInt(tags.lanes, 10) >= 3) return true;
    if (parseFloat(tags.width) >= 12) return true;
    return false;
  }

  // Tramos de calle "anclados al mapa": cada calle se corta donde cruza una cuadrícula fija de ~11 m, y el id del
  // tramo es la casilla + su dirección. Así el mismo trozo de calle tiene SIEMPRE el mismo id, venga de donde venga
  // (OpenFreeMap, OpenStreetMap oficial, VersaTiles u Overpass), y lo pintado se reconoce con cualquier fuente.
  const GLAT = 0.0001, GLON = 0.00013;
  function gridCut(geom) {
    const out = []; let cur = [geom[0]], curLen = 0;
    for (let i = 1; i < geom.length; i++) {
      const a = geom[i - 1], b = geom[i], ts = [];
      if (a[0] !== b[0]) for (let k = Math.floor(Math.min(a[0], b[0]) / GLAT) + 1; k * GLAT < Math.max(a[0], b[0]); k++) ts.push((k * GLAT - a[0]) / (b[0] - a[0]));
      if (a[1] !== b[1]) for (let k = Math.floor(Math.min(a[1], b[1]) / GLON) + 1; k * GLON < Math.max(a[1], b[1]); k++) ts.push((k * GLON - a[1]) / (b[1] - a[1]));
      ts.sort((x, y) => x - y);
      let last = a;
      for (const t of ts) {
        if (t <= 1e-9 || t >= 1 - 1e-9) continue;
        const q = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
        curLen += PM.geo.dist(last, q); last = q;
        cur.push(q);
        if (curLen >= 1) { out.push(cur); cur = [q]; curLen = 0; }   // trozos de menos de 1 m: se quedan pegados al siguiente
      }
      curLen += PM.geo.dist(last, b);
      cur.push(b);
    }
    if (cur.length > 1) { if (curLen < 1 && out.length) out[out.length - 1].push(...cur.slice(1)); else out.push(cur); }
    return out;
  }
  function pieceId(pts, mid) {
    const a = pts[0], b = pts[pts.length - 1];
    const brg = (Math.atan2((b[1] - a[1]) * Math.cos(a[0] * Math.PI / 180), b[0] - a[0]) * 180 / Math.PI + 360) % 180;
    const sec = Math.floor(brg / 22.5) % 8;
    return { base: 'c' + Math.floor(mid[0] / GLAT) + '_' + Math.floor(mid[1] / GLON) + '.', sec };
  }

  // ¿la línea a contiene entera a la b? (a menos de 1,2 m en todos sus puntos)
  function contiene(a, b) {
    for (let i = 0; i < b.length; i++) {
      if (PM.geo.distToPolyline(b[i], a) > 1.2) return false;
      if (i && PM.geo.distToPolyline(PM.geo.lerp(b[i - 1], b[i], 0.5), a) > 1.2) return false;
    }
    return true;
  }
  // el tramo pasa a tener la geometría completa (lo pintado de ese tramo se ve entero sin volver a andarlo)
  function ampliar(p, pts, len, mid) {
    if (!p.trail && tiles[p.tile]) tiles[p.tile].total += len - p.len;
    (p.alt = p.alt || []).push(p.pts);   // (su geometría de antes sigue en la red: al descargar la zona hay que quitarla también)
    p.pts = pts; p.len = len; p.mid = mid;
    const cells = new Set(pts.map((q) => cellKey(q[0], q[1])));
    cells.add(cellKey(mid[0], mid[1]));
    cells.forEach((c) => { const l = index[c] || (index[c] = []); if (!l.includes(p.id)) l.push(p.id); (p.cells || (p.cells = new Set())).add(c); });
  }
  function addWay(wayId, geom, acceptTiles, wide, trail, ped, ow, nombre) {
    const nom = typeof nombre === 'string' ? nombre.trim().toLowerCase() : '';   // (para reconocer las dos calzadas de una misma calle)
    const added = [], crecidos = [];
    for (const pts of gridCut(geom)) {
      let len = 0;
      for (let i = 0; i < pts.length - 1; i++) len += PM.geo.dist(pts[i], pts[i + 1]);
      if (len < 0.3) continue;
      const mid = PM.geo.lerp(pts[0], pts[pts.length - 1], 0.5);
      const tk = tileKeyOf(mid[0], mid[1]);
      if (!acceptTiles.has(tk)) continue;
      const { base, sec } = pieceId(pts, mid);
      let id = base + sec, gemelo = null;
      // el mismo tramo llegado por otra tesela o fuente. Los cuadrados del mapa recortan las calles en su borde: de dos
      // copias, una puede estar cortada. Antes se quedaba la primera que llegara, y si era la recortada faltaban metros
      // y el pintado salía con huecos en cada borde. Ahora, la más completa; si ninguna contiene a la otra, las dos.
      if (pieces[id] && PM.geo.dist(pieces[id].mid, mid) < 4) {
        const e = pieces[id];
        graphAdd({ id, pts }); (e.alt = e.alt || []).push(pts);
        if (contiene(e.pts, pts)) continue;
        if (contiene(pts, e.pts)) { ampliar(e, pts, len, mid); crecidos.push(e); continue; }
        let cubierto = false;
        for (let n = 2; pieces[id + '~' + n] && !cubierto; n++) cubierto = contiene(pieces[id + '~' + n].pts, pts);
        if (cubierto) continue;
        gemelo = id;
      }   // (pero su geometría sí une la red: si no, quedaba un hueco de un tramo)
      // si la dirección cae justo en el borde entre dos sectores, se reconoce lo ya pintado con el sector vecino
      const painted = PM.state ? PM.state.data.painted : {};
      if (!painted[id]) for (const alt of [base + (sec + 1) % 8, base + (sec + 7) % 8]) if (painted[alt] && !pieces[alt]) { id = alt; break; }
      if (pieces[id]) { let n = 2; while (pieces[id + '~' + n]) n++; id = id + '~' + n; }   // dos calles en la misma casilla
      // (via: la vía del mapa de la que sale el tramo: el emparejador del motor de pintado agrupa por calle, no por trocito de 8 m)
      const p = { id, tile: tk, pts, len, mid, wide: !!wide, trail: !!trail, ped: !!ped, ow: !!ow, nom, via: wayId };   // ped: plaza o calle peatonal · ow: de sentido único · nom: nombre en minúsculas
      if (gemelo && painted[gemelo]) painted[id] = 1;   // (la otra mitad del mismo tramo: si estaba pintado, ella también)
      graphAdd(p);
      pieces[id] = p;
      tiles[tk].pieces.push(p);
      if (!trail) tiles[tk].total += len;
      const cells = new Set(pts.map((q) => cellKey(q[0], q[1])));
      cells.add(cellKey(mid[0], mid[1]));
      cells.forEach((c) => (index[c] = index[c] || []).push(id));
      p.cells = cells;   // (todas las casillas donde está apuntado: al descargar la zona se quita de todas)
      added.push(p);
    }
    for (const p of added) linkJunctions(p);
    for (const p of crecidos) linkJunctions(p);
    return added;
  }
  // Cruces: en los mapas vectoriales las calles que se cruzan no siempre comparten el punto exacto del cruce
  // (geometría simplificada). Sin unirlas, la red queda partida y los huecos del GPS no se pueden rellenar
  // por las calles. Cada extremo de tramo se une al vértice más cercano de las otras calles (< 6 m).
  function linkJunctions(p) {
    for (const q of [p.pts[0], p.pts[p.pts.length - 1]]) {
      const a = gnodes.get(gkey(q));
      if (!a) continue;
      // (rápido: solo vértices de las casillas vecinas y distancia aproximada en metros; sin medir contra cada segmento)
      const kx = PM.geo.mPerDegLon(q[0]), ky = PM.geo.mPerDegLat;
      const ci = Math.floor(q[0] / CELL), cj = Math.floor(q[1] / CELL), seen = new Set();
      for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) {
        for (const id of index[(ci + di) + ':' + (cj + dj)] || []) {
          if (id === p.id || seen.has(id)) continue;
          seen.add(id);
          const pc = pieces[id];
          if (!pc) continue;
          let best = null, bd = 36;   // 6 m al cuadrado
          for (const v of pc.pts) { const dx = (v[1] - q[1]) * kx, dy = (v[0] - q[0]) * ky, d2 = dx * dx + dy * dy; if (d2 < bd) { bd = d2; best = v; } }
          const b = best && gnodes.get(gkey(best));
          if (!b || b === a || a.e.some((ed) => ed.to === b)) continue;
          const len = Math.sqrt(bd);
          a.e.push({ to: b, len, piece: null }); b.e.push({ to: a, len, piece: null });
        }
      }
    }
  }

  // ---------------- Migración: lo pintado con los tramos antiguos (id "w<vía>:<n>") pasa a los tramos nuevos ----------------
  // Nada se pierde: los ids antiguos se quedan guardados; los tramos nuevos que caen encima de una calle que ya
  // pintaste se marcan como pintados (sin dar puntos otra vez). La geometría antigua sale de las calles guardadas
  // en el móvil (Overpass), de lo pendiente de subir y de tu nube.
  const LEGACY_RE = /^w\d+:\d+$/;
  let legacyOn = null;
  const legacyIdx = {};   // celda (~50 m) -> [{ pts, heat }]
  let legacyCount = 0;
  function legacyActive() {
    if (legacyOn === null && PM.state) legacyOn = Object.keys(PM.state.data.painted).some((k) => LEGACY_RE.test(k));
    return !!legacyOn;
  }
  function addLegacy(pts, heat) {
    const rec = { pts, heat: heat || 1 };
    const cells = new Set(pts.map((q) => cellKey(q[0], q[1])));
    cells.forEach((c) => (legacyIdx[c] = legacyIdx[c] || []).push(rec));
    legacyCount++;
  }
  // corte antiguo (cada 12 m desde el inicio de la vía), idéntico al de versiones anteriores, para saber qué geometría tenía cada id
  function legacyPieces(wayId, geom, cb) {
    let k = 0, cur = [geom[0]], acc = 0;
    const flush = () => { if (cur.length < 2) return; cb(wayId + ':' + k++, cur); };
    for (let i = 1; i < geom.length; i++) {
      let a = cur[cur.length - 1];
      const b = geom[i];
      let seg = PM.geo.dist(a, b);
      while (acc + seg >= 12) {
        const t = (12 - acc) / seg, cut = PM.geo.lerp(a, b, t);
        cur.push(cut); flush();
        cur = [cut]; a = cut; seg = PM.geo.dist(a, b); acc = 0;
      }
      acc += seg; cur.push(b);
    }
    if (acc > 3 || k === 0) flush();
  }
  function legacyFrom(el, geom) {
    if (!legacyActive() || el.src === 'vt' || typeof el.id !== 'number') return;
    const s = PM.state.data;
    legacyPieces('w' + el.id, geom, (id, pts) => { if (s.painted[id]) addLegacy(pts.slice(), (s.heat || {})[id]); });
  }
  function legacyCovers(p) {
    let heat = 0;
    for (const f of [0.2, 0.5, 0.8]) {
      const q = PM.geo.lerp(p.pts[0], p.pts[p.pts.length - 1], f);
      let hit = null;
      const ci = Math.floor(q[0] / CELL), cj = Math.floor(q[1] / CELL);
      for (let di = -1; di <= 1 && !hit; di++) for (let dj = -1; dj <= 1 && !hit; dj++)
        for (const rec of legacyIdx[(ci + di) + ':' + (cj + dj)] || []) if (PM.geo.distToPolyline(q, rec.pts) <= 5) { hit = rec; break; }
      if (!hit) return null;
      heat = Math.max(heat, hit.heat);
    }
    return { heat };
  }
  function migrate(list) {
    if (!legacyCount || !PM.state) return 0;
    const s = PM.state.data;
    let n = 0;
    for (const p of list) {
      if (s.painted[p.id]) continue;
      const c = legacyCovers(p);
      if (!c) continue;
      s.painted[p.id] = 1; n++;
      if (c.heat > 1) { s.heat = s.heat || {}; s.heat[p.id] = Math.max(s.heat[p.id] || 0, c.heat); }
    }
    if (n) PM.state.save();
    return n;
  }
  // geometría antigua conocida (id → puntos): pendientes de subir, nube…
  function addLegacyGeo(geo) {
    if (!legacyActive() || !geo) return 0;
    const s = PM.state.data;
    for (const [id, pts] of Object.entries(geo)) if (LEGACY_RE.test(id) && s.painted[id] && pts && pts.length > 1) addLegacy(pts, (s.heat || {})[id]);
    const n = migrate(Object.values(pieces));
    if (n) emit('migrated', { n });
    return n;
  }


  // ---------------- Carga desde Overpass ----------------
  // Peticiones "en carrera": se pregunta a un servidor y, si en HEDGE_MS no ha contestado, también al siguiente
  // (y así); gana el primero que responde. Los servidores públicos de OSM a veces tardan mucho: así no se espera al lento.
  const HEDGE_MS = 3000;
  function overpass(query, timeoutMs = 45000) {
    const Http = PM.isNative && window.Capacitor.Plugins && window.Capacitor.Plugins.CapacitorHttp;
    const urls = Http ? OVERPASS_NATIVE : OVERPASS_WEB;
    const ctls = [];
    return new Promise((resolve, reject) => {
      let done = false, failed = 0, started = 0, lastErr = null, timer = null;
      const launch = () => {
        if (done || started >= urls.length) return;
        const url = urls[started++];
        const ctl = new AbortController(); ctls.push(ctl);
        overpassOne(url, query, timeoutMs, ctl, Http).then((r) => {
          if (done) return;
          done = true; clearTimeout(timer); ctls.forEach((c) => c !== ctl && c.abort());
          resolve(r);
        }, (e) => {
          lastErr = e; failed++;
          if (done) return;
          if (failed >= urls.length) { done = true; clearTimeout(timer); reject(lastErr); } else { clearTimeout(timer); launch(); schedule(); }
        });
      };
      const schedule = () => { if (!done && started < urls.length) timer = setTimeout(() => { launch(); schedule(); }, HEDGE_MS); };   // (lanzados todos, no hace falta seguir)
      launch(); schedule();
    });
  }
  async function overpassOne(url, query, timeoutMs, ctl, Http) {
    if (Http) {
      const r = await Http.request({ url, method: 'POST', data: 'data=' + encodeURIComponent(query),
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'PintaMapa/' + PM.VERSION.app + ' (Android; juego de exploración urbana)' },
        connectTimeout: 10000, readTimeout: timeoutMs });
      if (r.status !== 200) throw new Error('HTTP ' + r.status);
      return typeof r.data === 'string' ? JSON.parse(r.data) : r.data;
    }
    const to = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const r = await fetch(url, { method: 'POST', body: 'data=' + encodeURIComponent(query), signal: ctl.signal,
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r.json();
    } finally { clearTimeout(to); }
  }

  function ensureTile(key) {
    if (!tiles[key]) tiles[key] = { key, pieces: [], total: 0, loaded: false, name: null, city: null, demo: false };
    return tiles[key];
  }

  // ---------------- Caché local de barrios (IndexedDB) ----------------
  // Cada barrio se descarga una vez y se guarda 90 días: menos datos móviles, menos batería y arranque instantáneo.
  const CACHE_DAYS = 90;
  const CACHE_V = 25;   // 25: extrasDeZona ya no machaca los nodos de barrio (src:'vt') en caché con los de Overpass sin src; 24: nombres de barrio solo de la fuente de los lugares (y todos los móviles con las zonas del mismo día, 21-nov-2026); 23: los lugares del mapa solo de la fuente de los lugares (antes, de la que contestara antes); 22: las zonas guardadas por la versión previa, sin las preparadas; 21: guías, enlaces, tamaño de los sitios grandes y clases nuevas (y las zonas preparadas); 20: clases corregidas, calles famosas, protección nacional de todo el mundo y nombres en mayúscula; 19: año también de la inauguración (P1619: estaciones antiguas como la de Cornellà); 18: clases por orden fijo (lo que el edificio ES), catedrales católicas/anglicanas/ortodoxas, sin conjuntos ni esculturas de museo; 17: visitantes al año y atracción turística (puntuación de guía); 16: uso de cada edificio (hotel, escuela…) para la puntuación; 15: templos budistas y sintoístas, rascacielos, sin barrios ni cuadros de museo; 14: nivel de patrimonio, zoos, acuarios, puertas de muralla (puntuación igual para todos); 13: estaciones de tren históricas de Wikidata (antes se perdían); 12: lugares solo de mapas vectoriales + Wikidata   // súbelo si cambia lo que se descarga (p. ej. nuevos tipos de puntos): fuerza a renovar la caché
  const cache = (function () {
    let dbp = null;
    function db() {
      if (!dbp) dbp = new Promise((res, rej) => {
        const r = indexedDB.open('pintamapa', 1);
        r.onupgradeneeded = () => r.result.createObjectStore('tiles');
        r.onsuccess = () => {
          const d = r.result;
          d.onclose = () => { dbp = null; };
          d.onversionchange = () => { d.close(); dbp = null; };
          res(d);
        };
        r.onerror = () => { dbp = null; rej(r.error); };
      });
      return dbp;
    }
    return {
      async get(k) {
        try {
          const d = await db();
          return await new Promise((res) => { const q = d.transaction('tiles').objectStore('tiles').get(k); q.onsuccess = () => res(q.result || null); q.onerror = () => res(null); });
        } catch (e) { return null; }
      },
      async put(k, v) {
        try { const d = await db(); d.transaction('tiles', 'readwrite').objectStore('tiles').put(v, k); } catch (e) { /* sin caché */ }
      },
      // quita las zonas que ya no se van a usar (caducadas o de otra versión): sin esto se quedaban para siempre en el móvil.
      // Va por tandas pequeñas, con pausas, para no parar el mapa
      async purgar() {
        const d = await db();
        let ultima = null, quitadas = 0;
        for (;;) {
          const sigue = await new Promise((res) => {
            const st = d.transaction('tiles', 'readwrite').objectStore('tiles'), q = st.openCursor(ultima == null ? null : IDBKeyRange.lowerBound(ultima, true));
            let n = 0;
            q.onerror = () => res(false);
            q.onsuccess = () => {
              const c = q.result;
              if (!c) { res(false); return; }
              ultima = c.key;
              const v = c.value;
              if (/^-?\d+_-?\d+$/.test(c.key) && (!v || v.v !== CACHE_V || Date.now() - v.t > CACHE_DAYS * 86400000)) { c.delete(); quitadas++; }
              if (++n < 20) c.continue(); else res(true);
            };
          });
          if (!sigue) return quitadas;
          await new Promise((res) => setTimeout(res, 150));
        }
      },
    };
  })();
  // una vez por semana
  async function purgarCache() {
    let last = 0; try { last = +localStorage.getItem('pintamapa_poda_zonas') || 0; } catch (e) {}
    if (Date.now() - last < 7 * 86400000) return 0;
    try { localStorage.setItem('pintamapa_poda_zonas', String(Date.now())); } catch (e) {}
    return cache.purgar();
  }

  // Solo guardamos lo que el juego usa de cada elemento (ocupa mucho menos)
  const KEEP_TAGS = ['highway', 'oneway', 'lanes', 'width', 'dual_carriageway', 'name', 'amenity', 'historic', 'tourism', 'building', 'memorial',
    'wikipedia', 'wikidata', 'leisure', 'sport', 'place', 'man_made', 'railway', 'religion', 'admin_level', 'boundary', 'heritage', 'footway', 'denomination', 'emergency', 'station', 'shop', 'studio'];
  function slim(el) {
    const tags = {};
    for (const k of KEEP_TAGS) if (el.tags && el.tags[k] != null) tags[k] = el.tags[k];
    const o = { type: el.type, id: el.id, tags };
    if (el.geometry) o.geometry = el.geometry.map((g) => ({ lat: +g.lat.toFixed(7), lon: +g.lon.toFixed(7) }));
    if (el.lat != null) { o.lat = el.lat; o.lon = el.lon; }
    if (el.center) o.center = el.center;
    if (el.bounds) o.bounds = el.bounds;
    return o;
  }
  // Barrios que toca un elemento (muestreando la calle cada ~10 m)
  function tilesOf(el) {
    const out = new Set();
    if (el.geometry) {
      const g = el.geometry;
      for (let i = 0; i < g.length; i++) {
        out.add(tileKeyOf(g[i].lat, g[i].lon));
        if (i < g.length - 1) {
          const a = [g[i].lat, g[i].lon], b = [g[i + 1].lat, g[i + 1].lon];
          const n = Math.ceil(PM.geo.dist(a, b) / 10);
          for (let k = 1; k < n; k++) { const q = PM.geo.lerp(a, b, k / n); out.add(tileKeyOf(q[0], q[1])); }
        }
      }
    } else if (el.bounds) {   // contorno de barrio: todas las celdas que abarca
      const b = el.bounds;
      const [i0, j0] = tileIJ(tileKeyOf(b.minlat, b.minlon)), [i1, j1] = tileIJ(tileKeyOf(b.maxlat, b.maxlon));
      if ((i1 - i0 + 1) * (j1 - j0 + 1) <= 400) for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) out.add(i + '_' + j);
    } else {
      const c = el.center || el;
      if (c.lat != null) out.add(tileKeyOf(c.lat, c.lon));
    }
    return out;
  }

  // ---------------- Red de calles para rellenar huecos del GPS ----------------
  // Con la pantalla apagada (móvil en el bolsillo) el GPS a veces se salta lecturas. Entre dos lecturas
  // separadas se busca el camino más corto POR LAS CALLES y se pinta ese recorrido (no una línea recta).
  const gnodes = new Map();   // "lat,lon" -> { p:[lat,lon], e:[{ to, len, piece }] }
  const gkey = (q) => Math.round(q[0] * 1e5) + ',' + Math.round(q[1] * 1e5);
  function gnode(q) {
    const k = gkey(q);
    let n = gnodes.get(k);
    if (!n) {   // ¿hay un vértice a menos de 1 m en una casilla vecina? (la misma esquina llegada de dos teselas)
      const la = Math.round(q[0] * 1e5), lo = Math.round(q[1] * 1e5);
      for (let i = -1; i <= 1 && !n; i++) for (let j = -1; j <= 1 && !n; j++) {
        const o = gnodes.get((la + i) + ',' + (lo + j));
        if (o && PM.geo.dist(o.p, q) < 1) n = o;
      }
    }
    if (!n) n = { k, p: q, e: [], keys: [] };
    if (!n.keys.includes(k)) n.keys.push(k);
    gnodes.set(k, n);   // también con su propia clave si se unió a un vértice vecino (si no, «el más cercano» no lo encontraba y la ruta del hueco fallaba)
    return n;
  }
  function graphAdd(piece) {
    for (let i = 0; i < piece.pts.length - 1; i++) {
      const a = gnode(piece.pts[i]), b = gnode(piece.pts[i + 1]);
      if (a === b) continue;
      const len = PM.geo.dist(a.p, b.p);
      a.e.push({ to: b, len, piece: piece.id });
      b.e.push({ to: a, len, piece: piece.id });
    }
  }
  // quita de la red las conexiones de un tramo (al descargar su zona); el vértice que se queda sin calles, fuera
  function graphRemove(p) {
    for (const q of [].concat(p.pts, ...(p.alt || []))) {   // (también la geometría repetida que llegó de otra zona)
      const n = gnodes.get(gkey(q));
      if (!n) continue;
      n.e = n.e.filter((ed) => ed.piece !== p.id);
      if (n.e.some((ed) => ed.piece)) continue;   // sigue teniendo calles de otras zonas
      for (const ed of n.e) ed.to.e = ed.to.e.filter((x) => x.to !== n);   // uniones de cruce que llegaban a él
      n.e = [];
      for (const kk of n.keys || [gkey(q)]) if (gnodes.get(kk) === n) gnodes.delete(kk);
    }
  }

  // Uniones de cruce (< 6 m, sin tramo propio) que salen de los extremos de un tramo hacia otro tramo pintado: se
  // dibujan con lo pintado para que no se vea un corte donde dos calles del mapa no llegan a tocarse
  function joinsOf(piece, isPainted) {
    const out = [];
    for (const q of [piece.pts[0], piece.pts[piece.pts.length - 1]]) {
      const n = gnodes.get(gkey(q));
      // solo donde la calle se acaba de verdad (no en cada corte de ~11 m: entre dos calzadas muy juntas salía una escalera)
      if (!n || n.e.filter((ed) => ed.piece).length !== 1) continue;
      for (const ed of n.e) if (!ed.piece && ed.to.e.some((x) => x.piece && x.piece !== piece.id && isPainted(x.piece))) out.push([n.p, ed.to.p]);
    }
    return out;
  }
  // vértice de la red más cercano a un punto (a menos de maxM)
  function nearestNode(p, maxM) {
    let best = null, bd = maxM;
    for (const pc of piecesNear(p, maxM)) for (const q of pc.pts) {
      const d = PM.geo.dist(p, q);
      if (d < bd) { bd = d; best = gnodes.get(gkey(q)); }
    }
    return best;
  }
  // Dijkstra acotado: devuelve { len, pieces:[ids] } o null si no hay camino razonable
  function route(a, b, maxLen) {
    if (!a || !b) return null;
    const s = nearestNode(a, 35), t = nearestNode(b, 35);
    if (!s || !t) return null;
    if (s === t) return { len: 0, pieces: [] };
    const dist = new Map([[s, 0]]), prev = new Map(), done = new Set();
    const heap = [[0, s]];
    const push = (x) => { heap.push(x); let i = heap.length - 1; while (i > 0) { const j = (i - 1) >> 1; if (heap[j][0] <= heap[i][0]) break; [heap[i], heap[j]] = [heap[j], heap[i]]; i = j; } };
    const pop = () => { const top = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === i) break; [heap[i], heap[m]] = [heap[m], heap[i]]; i = m; } } return top; };
    let iter = 0;
    while (heap.length && iter++ < 60000) {
      const [d, n] = pop();
      if (done.has(n)) continue;
      done.add(n);
      if (n === t) break;
      if (d > maxLen) return null;
      for (const ed of n.e) {
        const nd = d + ed.len;
        if (nd < (dist.has(ed.to) ? dist.get(ed.to) : Infinity)) { dist.set(ed.to, nd); prev.set(ed.to, [n, ed.piece]); push([nd, ed.to]); }
      }
    }
    if (!done.has(t)) return null;
    const ids = new Set(), path = [t.p];
    for (let n = t; prev.has(n); n = prev.get(n)[0]) { if (prev.get(n)[1]) ids.add(prev.get(n)[1]); path.push(prev.get(n)[0].p); }
    return { len: dist.get(t), pieces: [...ids], path: path.reverse() };   // path: el camino por las calles, de a a b
  }

  // (las «zonas a evitar» se quitaron del todo el 21-nov-2026, a petición del usuario: desde la v0.9.0 no tenían pantalla)

  // ---------------- Barrios reales ----------------
  // Cada calle pertenece a un barrio de verdad, según lo que tenga OpenStreetMap en esa ciudad:
  //  1) contorno oficial (admin_level 10 = barrio; 9 = distrito): la calle es del barrio que la contiene;
  //  2) solo el punto con el nombre del barrio (place=neighbourhood/quarter/suburb): del punto más cercano
  //     (dentro de su distrito, si se conoce);
  //  3) nada: la cuadrícula de siempre.
  const NODE_LVL = { suburb: 1, quarter: 2, neighbourhood: 3 };
  const barrioNodes = {};     // id -> { id, name, pos, lvl }
  const barrioRels = {};      // id -> { id, name, lvl, bounds:[s,w,n,e], segs, loading, failed }
  const barrios = {};         // 'r123' | 'n456' | 't4135_207' -> { id, name, kind, pos, pieces:[], total, bbox }
  const REL_CDN = 'https://luzferlux77.github.io/pintamapa-app/calles/barrios/';

  // Barrios y distritos oficiales de las ciudades precargadas, preparados (scripts/pois/barrios.mjs → GitHub Pages): los
  // mismos para todos. Antes la lista salía solo de Overpass, que pasa días saturado; el móvil que no recibía respuesta usaba
  // los nombres sueltos del mapa y en la misma calle le salía otro barrio, con otro % de conquista (a Clelia y al usuario,
  // 21-nov-2026). Estos mandan: lo que llegue después de Overpass con el mismo id ya no los cambia
  const BARRIOS_CDN = 'https://luzferlux77.github.io/pintamapa-app/barrios/';
  let barriosIdx = null, barriosFallo = 0, barriosQ = null;   // (barriosQ: las ciudades con barrios oficiales, ya leídas)
  const barriosHechos = new Set();
  function barriosIndice() {
    if (barriosIdx && barriosFallo && Date.now() - barriosFallo > 30000) { barriosIdx = null; barriosFallo = 0; }
    if (!barriosIdx) barriosIdx = (typeof fetch === 'undefined' ? Promise.resolve(null) : fetch('data/barrios.json').then((r) => (r.ok ? r.json() : null)).catch(() => null))
      .then((j) => { if (j && j.q) return { t: j.t, q: (barriosQ = new Set(j.q)) }; barriosFallo = Date.now(); return { q: new Set() }; });
    return barriosIdx;
  }
  async function barriosFijos(q) {
    if (demoMode || barriosHechos.has(q)) return;
    const idx = await barriosIndice();
    if (!idx.q.has(q)) return;
    let d = await cache.get('barrios:' + q);
    if (!d || d.t !== idx.t) {
      // (?v=: sin él, una copia vieja de la caché de GitHub —10 min— se guardaba con la marca nueva y ya no se renovaba)
      try { const r = await fetch(BARRIOS_CDN + q + '.json' + (idx.t ? '?v=' + idx.t : ''), Object.assign({ cache: 'no-cache' }, plazo(20000))); if (r.ok) { d = { t: idx.t, d: await r.json() }; cache.put('barrios:' + q, d); } } catch (e) { /* sin conexión: lo guardado, si había */ }
    }
    if (!d || !d.d || !Array.isArray(d.d.r)) return;   // (se volverá a intentar con la siguiente carga de la ciudad)
    barriosHechos.add(q);
    for (const r of d.d.r) {
      if (!(r.id > 0) || !r.n || !Array.isArray(r.s) || !Array.isArray(r.b)) continue;
      // r.dist === 1 indica macro-distrito (p. ej. Municipio/Quartiere en Italia): actúa como contenedor (lvl 9)
      // para que los nodos de barrio reales (Trastevere, Brera, Oltrarno...) no queden bloqueados
      barrioRels[r.id] = { id: r.id, name: r.n, lvl: r.dist ? 9 : r.l, bounds: r.b, segs: r.s, fijo: true, area: (r.b[2] - r.b[0]) * (r.b[3] - r.b[1]) };
    }
    scheduleReassign();
  }

  function noteBarrio(el) {
    const t = el.tags || {};
    // (los puntos con nombre de barrio, solo de la fuente de los lugares —OpenFreeMap—, como los lugares: los de Overpass, o
    // los de otro mapa vectorial que contestara antes, daban a cada móvil otra lista y en la misma calle otro barrio)
    if (el.type === 'node' && NODE_LVL[t.place] && t.name && !demoMode && el.src !== 'vt') return true;
    if (el.type === 'node' && NODE_LVL[t.place] && t.name) {
      // el mismo barrio llegado de otra fuente (con otro id): se queda el primero
      if (!barrioNodes[el.id] && Object.values(barrioNodes).some((b) => b.name === t.name && PM.geo.dist(b.pos, [el.lat, el.lon]) < 600)) return true;
      if (!barrioNodes[el.id]) { barrioNodes[el.id] = { id: el.id, name: t.name, pos: [el.lat, el.lon], lvl: NODE_LVL[t.place] }; scheduleReassign(); }
      return true;
    }
    if (el.type === 'relation' && t.boundary === 'administrative' && /^(9|10)$/.test(t.admin_level || '') && t.name && !/community (board|district)|^categor[ií]a:/i.test(t.name) && el.bounds) {
      if (!barrioRels[el.id]) {   // (uno oficial preparado ya está: no se toca)
        const b = el.bounds;
        barrioRels[el.id] = { id: el.id, name: t.name, lvl: +t.admin_level, bounds: [b.minlat, b.minlon, b.maxlat, b.maxlon], segs: null };
        loadRel(barrioRels[el.id]);
      }
      return true;
    }
    return false;
  }

  // Contorno del barrio: caché del móvil → GitHub → OpenStreetMap
  async function loadRel(r) {
    if (r.segs || r.loading || demoMode) return;
    r.loading = true;
    try {
      const key = 'rel' + r.id;
      let segs = null;
      const c = await cache.get(key);
      if (c && c.segs) segs = c.segs;
      if (!segs) {
        try {
          const res = await fetch(REL_CDN + 'r' + r.id + '.json', plazo(15000));
          if (res.ok) segs = (await res.json()).segs;
        } catch (e) { /* sin GitHub: se pide a OpenStreetMap */ }
      }
      if (!segs) {
        const data = await overpass(`[out:json][timeout:60];rel(${r.id});out geom;`, 60000);
        const rel = data.elements.find((e) => e.type === 'relation');
        segs = relSegs(rel);
      }
      if (segs && segs.length) {
        r.segs = segs;
        cache.put(key, { t: Date.now(), segs });
        scheduleReassign();
      }
    } catch (e) {
      r.failed = (r.failed || 0) + 1;
      if (r.failed < 4) setTimeout(() => loadRel(r), 30000 * r.failed);   // servidor saturado: se reintenta
    } finally { r.loading = false; }
  }
  function relSegs(rel) {
    if (!rel || !rel.members) return null;
    return rel.members.filter((m) => m.type === 'way' && m.geometry && /^(outer|inner|)$/.test(m.role || ''))
      .map((m) => m.geometry.map((g) => [+g.lat.toFixed(6), +g.lon.toFixed(6)]));
  }
  const inBox = (p, b) => p[0] >= b[0] && p[0] <= b[2] && p[1] >= b[1] && p[1] <= b[3];
  // punto dentro del contorno (par-impar sobre todos los tramos: sirve aunque no estén ordenados)
  function pip(p, segs) {
    let inside = false;
    const y = p[0], x = p[1];
    for (const s of segs) for (let i = 0; i < s.length - 1; i++) {
      const a = s[i], b = s[i + 1];
      if ((a[0] > y) !== (b[0] > y) && x < ((b[1] - a[1]) * (y - a[0])) / (b[0] - a[0]) + a[1]) inside = !inside;
    }
    return inside;
  }

  // ¿Están cargados los nodos OpenFreeMap de p y de sus bordes inmediatos (< 350 m)? Evita asignar un nodo lejano cuando falta la celda contigua
  function zonaBarrioFiable(p) {
    const k = tileKeyOf(p[0], p[1]);
    if (!zonaVt.has(k)) return false;
    const [[s, w], [n, e]] = tileBounds(k), dLat = 350 / PM.geo.mPerDegLat, dLon = 350 / PM.geo.mPerDegLon(p[0]);
    const [i, j] = tileIJ(k);
    if (p[0] - s < dLat && !zonaVt.has((i - 1) + '_' + j)) return false;
    if (n - p[0] < dLat && !zonaVt.has((i + 1) + '_' + j)) return false;
    if (p[1] - w < dLon && !zonaVt.has(i + '_' + (j - 1))) return false;
    if (e - p[1] < dLon && !zonaVt.has(i + '_' + (j + 1))) return false;
    return true;
  }
  function filtrarNodosBarrio(nodos) {
    const mayores = nodos.filter((n) => n.lvl <= 2);
    if (!mayores.length) return nodos;
    return nodos.filter((n) => n.lvl !== 3 || !mayores.some((q) => PM.geo.dist(n.pos, q.pos) < 350));
  }
  // nombre de barrio comparable: sin mayúsculas, acentos, artículo delante ni guiones/espacios («la Gavarra» = «Gavarra»)
  const nomBarrio = (x) => String(x || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/^(l['’]|el |la |els |les |los |las )/, '').replace(/[^a-z0-9]+/g, '');
  // el contorno oficial (nivel 10) con ese nombre, a menos de 3 km de p (para no mezclar barrios homónimos de otras ciudades)
  // suya(q): ¿q es de la misma ciudad? «les Planes» de Sant Joan Despí y «les Planes» de L'Hospitalet están a 3 km: las calles del primero
  // se apuntaban al segundo, que así no podía llegar al 60 % (22-dic-2026)
  function contornoDeNombre(name, p, cache, suya) {
    const k = 'nm:' + nomBarrio(name);
    let L = cache && cache.get(k);
    if (!L) { L = Object.values(barrioRels).filter((r) => r.lvl === 10 && r.segs && r.bounds && nomBarrio(r.name) === k.slice(3)); if (cache) cache.set(k, L); }
    let mejor = null, md = 3000;
    for (const r of L) { const q = [(r.bounds[0] + r.bounds[2]) / 2, (r.bounds[1] + r.bounds[3]) / 2], d = PM.geo.dist(p, q); if (d < md && (!suya || suya(q))) { md = d; mejor = r; } }
    return mejor;
  }
  // Barrios conquistados dos veces con distinto identificador (el de antes, por punto de barrio, y el del contorno oficial): uno
  // solo. Se queda el vigente (el que está en el mapa o el del contorno), con la fecha de la PRIMERA conquista, el mejor rango y su
  // cromo. Antes salían dos cromos de «la Gavarra» y contaba como dos barrios (2-dic-2026)
  // (22-dic-2026: ojo con los que se llaman igual y NO son el mismo —el distrito y el barrio «Batununggal», dos «Centro» de pueblos sin
  // ciudad guardada; hay 1.632 casos en las ciudades con barrios oficiales—: se borraba la conquista de uno y, al pintar otra vez en él,
  // volvía a conquistarse y a dar los 2.000 puntos. Ver mismoBarrio)
  const relDe = (id) => (id[0] === 'r' ? barrioRels[id.slice(1)] : null), nodoDe = (id) => (id[0] === 'n' && typeof barrioNodes !== 'undefined' ? barrioNodes[id.slice(1)] : null);
  function sitioBarrio(s, id) {
    const r = relDe(id), n = nodoDe(id), B = barrios[id];
    if (r && r.bounds) return [(r.bounds[0] + r.bounds[2]) / 2, (r.bounds[1] + r.bounds[3]) / 2];
    if (n && n.pos) return n.pos;
    if (B && B.pos) return B.pos;
    const L = ((s.barrioCards || {})[id] || {}).lines;   // (el centro de las calles de su cromo)
    let a = 90, b = -90, c = 180, d = -180;
    for (const l of Array.isArray(L) ? L : []) for (const q of l || []) { if (!q || !Number.isFinite(q[0]) || !Number.isFinite(q[1])) continue; a = Math.min(a, q[0]); b = Math.max(b, q[0]); c = Math.min(c, q[1]); d = Math.max(d, q[1]); }
    return b >= a ? [(a + b) / 2, (c + d) / 2] : null;
  }
  // dos identificadores con el mismo nombre, ¿son el mismo barrio? No si los dos existen ahora en el mapa (son dos), ni si están lejos,
  // ni si son de ciudades distintas, ni si no se sabe ni la ciudad ni el sitio
  function mismoBarrio(s, x, y) {
    const rx = relDe(x), ry = relDe(y), nx = nodoDe(x), ny = nodoDe(y);
    if ((barrios[x] && barrios[y]) || (rx && ry) || (nx && ny)) return false;
    // (un distrito y el punto de un barrio que se llama como él: dos. Con el contorno del barrio, el punto y el contorno son el mismo)
    if ((rx && rx.lvl === 9 && y[0] === 'n') || (ry && ry.lvl === 9 && x[0] === 'n')) return false;
    const cx = ((s.barrioCards || {})[x] || {}).city || '', cy = ((s.barrioCards || {})[y] || {}).city || '';
    if (cx && cy && cx !== cy) return false;
    const px = sitioBarrio(s, x), py = sitioBarrio(s, y);
    return px && py ? PM.geo.dist(px, py) < 3000 : !!cx && cx === cy;
  }
  // al llegar al 60 % de un barrio que ya era tuyo con otro identificador: pasa a este. true si lo era
  function barrioYaTuyo(s, id) {
    const B = barrios[id];
    if (!B || !B.name) return false;
    const nom = nomBarrio(B.name), otros = Object.keys(s.conqueredB || {}).filter((x) => x !== id && nomBarrio(((s.barrioCards || {})[x] || {}).name || (s.barrioNames || {})[x]) === nom);
    if (!otros.some((x) => mismoBarrio(s, x, id))) return false;
    s.conqueredB[id] = Date.now(); (s.barrioNames = s.barrioNames || {})[id] = B.name;
    fusionarBarriosRepetidos(s);
    return true;
  }
  function fusionarBarriosRepetidos(s) {
    const cards = s.barrioCards || {}, conq = s.conqueredB || {};
    const grupos = {}, porNombre = {};
    for (const id of new Set([...Object.keys(conq), ...Object.keys(cards)])) {
      const c = cards[id], name = (c && c.name) || (s.barrioNames || {})[id], nom = name && nomBarrio(name);
      if (!nom) continue;   // (sin nombre, o en otro alfabeto: no se comparan)
      const L = porNombre[nom] = porNombre[nom] || [], g = L.find((ids) => ids.every((x) => mismoBarrio(s, x, id)));
      if (g) g.push(id); else L.push([id]);
    }
    for (const [nom, L] of Object.entries(porNombre)) L.forEach((ids, i) => { grupos[nom + '|' + i] = ids; });
    let n = 0;
    for (const ids of Object.values(grupos)) {
      if (ids.length < 2) continue;
      const peso = (id) => (barrios[id] ? 4 : 0) + (id[0] === 'r' ? 2 : 0) + ((cards[id] || {}).t || conq[id] || 0) / 1e14;
      const keep = ids.slice().sort((a, b) => peso(b) - peso(a))[0];
      const min = (obj) => { const v = ids.map((id) => obj && obj[id]).filter((x) => typeof x === 'number'); return v.length ? Math.min(...v) : undefined; };
      const t0 = min(conq), p0 = min(s.perfectB);
      const rk = ids.map((id) => (s.barrioRank || {})[id]).filter((x) => x != null);
      const carta = cards[keep] || ids.map((id) => cards[id]).find(Boolean);
      const RT = s.barrioRankT || {}, rt = {};   // (y las fechas de cada rango, la primera de cada uno)
      for (const id of ids) for (const [k, t] of Object.entries(RT[id] || {})) if (typeof t === 'number') rt[k] = rt[k] ? Math.min(rt[k], t) : t;
      if (Object.keys(rt).length) RT[keep] = rt;
      const tCarta = Math.min(...ids.map((id) => (cards[id] || {}).t).filter((x) => typeof x === 'number'));
      for (const id of ids) if (id !== keep) {
        for (const k of ['conqueredB', 'perfectB', 'barrioRank', 'barrioRankT', 'barrioCards', 'barrioNames']) if (s[k]) delete s[k][id];
        n++;
      }
      if (t0 != null) conq[keep] = t0;
      if (p0 != null) (s.perfectB = s.perfectB || {})[keep] = p0;
      if (rk.length) (s.barrioRank = s.barrioRank || {})[keep] = Math.max(...rk);
      if (carta) { cards[keep] = carta; if (Number.isFinite(tCarta)) carta.t = tCarta; }
      if (carta && carta.name) (s.barrioNames = s.barrioNames || {})[keep] = (s.barrioNames || {})[keep] || carta.name;
    }
    return n;
  }
  function barrioOf(p, cacheNodos) {
    let poly10 = null, poly10A = Infinity, poly9 = null, poly9A = Infinity;
    for (const r of Object.values(barrioRels)) {
      if (!r.segs || !inBox(p, r.bounds) || !pip(p, r.segs)) continue;
      const a = r.area || ((r.bounds[2] - r.bounds[0]) * (r.bounds[3] - r.bounds[1])) || Infinity;
      if (r.lvl === 10) { if (a < poly10A) { poly10 = r; poly10A = a; } }
      else if (r.lvl === 9) { if (a < poly9A) { poly9 = r; poly9A = a; } }
    }
    if (poly10) return { id: 'r' + poly10.id, name: poly10.name, kind: 'poly', rel: poly10, fiable: true };
    // Aislamiento municipal inmediato: primero contorno Nominatim (shapeCity), y si aún no llegó, contorno oficial del catálogo (catalogoDe)
    const miCiudad = shapeCity(p), ci = miCiudad && cityInfo[miCiudad], usarCi = !!(ci && ci.polys);
    const cat = !usarCi ? catalogoDe(p) : null, usarCat = !!(cat && cat.ct);
    const ck = (usarCi ? 'ci:' + miCiudad : usarCat ? 'ct:' + cat.q : '') + '|' + (poly9 ? poly9.id : '');
    let nodosValidos = cacheNodos && cacheNodos.get(ck);
    if (!nodosValidos) {
      const crudos = [];
      for (const n of Object.values(barrioNodes)) {
        if (poly9 && !pip(n.pos, poly9.segs)) continue;
        if (usarCi && !inCity(n.pos, ci)) continue;
        if (usarCat && !(inBox(n.pos, cat.bbox) && pip(n.pos, cat.ct))) continue;
        crudos.push(n);
      }
      nodosValidos = filtrarNodosBarrio(crudos);
      if (cacheNodos) cacheNodos.set(ck, nodosValidos);
    }
    // punto de barrio más cercano (con contorno municipal ampliamos el radio a 2,5 km para evitar esquinas huérfanas)
    const maxD = (usarCi || usarCat) ? 2500 : 1500;
    let best = null, bd = maxD, bestSub = null, bdSub = maxD;
    for (const n of nodosValidos) {
      const d = PM.geo.dist(p, n.pos);
      if (d > maxD) continue;
      if (n.lvl >= 2) { if (d < bd) { bd = d; best = n; } }
      else if (d < bdSub) { bdSub = d; bestSub = n; }
    }
    if (!best && bestSub) best = bestSub;
    const k = tileKeyOf(p[0], p[1]);
    if (best) {
      const mismo = contornoDeNombre(best.name, p, cacheNodos, usarCi ? (q) => inCity(q, ci) : usarCat ? (q) => inBox(q, cat.bbox) && pip(q, cat.ct) : null);
      if (mismo) return { id: 'r' + mismo.id, name: mismo.name, kind: 'poly', rel: mismo, fiable: true };
      return { id: 'n' + best.id, name: best.name, kind: 'node', node: best, fiable: zonaBarrioFiable(p) };
    }
    if (poly9) return { id: 'r' + poly9.id, name: poly9.name, kind: 'poly', rel: poly9, fiable: true };
    return { id: 't' + k, name: (tiles[k] && tiles[k].name) || 'Zona ' + k.replace('_', '·'), kind: 'tile', tile: k, fiable: false };
  }

  // Reparte todas las calles cargadas entre sus barrios (tras cada carga o cuando llega un contorno)
  let reassignTimer = null;
  function scheduleReassign() { clearTimeout(reassignTimer); reassignTimer = setTimeout(reassignAll, 250); }
  function reassignAll() {
    for (const k in barrios) delete barrios[k];
    const cacheNodos = new Map();
    for (const id in pieces) {
      const pc = pieces[id];
      const b = barrioOf(pc.mid, cacheNodos);
      pc.barrio = b.id;
      let B = barrios[b.id];
      if (!B) {
        B = barrios[b.id] = { id: b.id, name: b.name, kind: b.kind, pieces: [], total: 0,
          pos: b.node ? b.node.pos : b.rel ? [(b.rel.bounds[0] + b.rel.bounds[2]) / 2, (b.rel.bounds[1] + b.rel.bounds[3]) / 2] : null,
          bbox: b.rel ? b.rel.bounds.slice() : null, segs: b.rel ? b.rel.segs : null, tile: b.tile };
      }
      B.pieces.push(pc);
      if (pc.trail) continue;
      B.total += pc.len;
    }
    for (const B of Object.values(barrios)) {
      if (!B.bbox) {   // sin contorno: caja de sus calles + 300 m de margen
        let s = 90, w = 180, n = -90, e = -180;
        for (const pc of B.pieces) { s = Math.min(s, pc.mid[0]); n = Math.max(n, pc.mid[0]); w = Math.min(w, pc.mid[1]); e = Math.max(e, pc.mid[1]); }
        const m = 300 / PM.geo.mPerDegLat, mw = 300 / PM.geo.mPerDegLon(s);
        B.bbox = [s - m, w - mw, n + m, e + mw];
      }
      if (!B.pos) B.pos = B.pieces.length ? B.pieces[Math.floor(B.pieces.length / 2)].mid : [(B.bbox[0] + B.bbox[2]) / 2, (B.bbox[1] + B.bbox[3]) / 2];
      if (PM.state) PM.state.data.barrioNames[B.id] = B.name;
    }
    emit('barrios', {});
  }
  // Las zonas del mapa que hacen falta para tener entero un barrio: con contorno, solo las que toca (22-dic-2026: antes, todas las de su
  // caja; en 761 barrios alargados o en diagonal —San Sebastián, Hamburgo…— eso pasaba de 30 y salían como «enormes», imposibles de
  // conquistar, y en los demás se bajaba un 33 % de zonas de otros barrios). Sin contorno, las de su caja. null: demasiado grande
  const ZONAS_MAX = 30;
  const zonasDeSegs = new WeakMap();   // (contorno → sus zonas: los barrios se rehacen con cada carga, los contornos no)
  function zonasDeBarrio(id) {
    const B = barrios[id];
    if (!B || !B.bbox) return null;
    const [i0, j0] = tileIJ(tileKeyOf(B.bbox[0], B.bbox[1])), [i1, j1] = tileIJ(tileKeyOf(B.bbox[2], B.bbox[3]));
    const caja = (i1 - i0 + 1) * (j1 - j0 + 1), out = [];
    if (!B.segs) {
      if (caja > ZONAS_MAX) return null;
      for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) out.push(i + '_' + j);
      return out;
    }
    if (zonasDeSegs.has(B.segs)) return zonasDeSegs.get(B.segs);
    let r = null;
    if (caja <= 600) {
      const toca = new Set();
      for (const s of B.segs) for (let i = 0; i < s.length - 1; i++) {
        const a = s[i], b = s[i + 1], n = Math.max(1, Math.ceil(Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1])) / (TILE / 40)));
        for (let k = 0; k <= n; k++) toca.add(tileKeyOf(a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n));
      }
      for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) { const k = i + '_' + j; if (toca.has(k) || pip(centroZona(k), B.segs)) out.push(k); }
      if (out.length <= ZONAS_MAX) r = out;
    }
    zonasDeSegs.set(B.segs, r);
    return r;
  }
  const barrioGrande = (id) => !!barrios[id] && !zonasDeBarrio(id);     // (un distrito entero: demasiado para cargarlo)
  // ¿Están cargadas todas las calles del barrio? (para dar por bueno su %)
  function barrioComplete(id) {
    const B = barrios[id];
    if (!B) return false;
    const zonas = zonasDeBarrio(id);
    if (!zonas) return false;     // barrio enorme (distrito): demasiado para cargarlo entero
    // (sin contorno, el barrio es provisional hasta que llegan los oficiales de la ciudad y los nombres de barrio de sus zonas: antes se
    // podía conquistar un «Zona 4135·207» de los primeros segundos, que luego no existía)
    if (B.kind !== 'poly' && !demoMode) {
      const cat = B.pos && catalogoDe(B.pos), q = cat ? cat.q : ((cityInfo[B.pos && shapeCity(B.pos)] || {}).q || '');
      if (q && barriosQ && barriosQ.has(q) && !barriosHechos.has(q)) return false;
    }
    for (const k of zonas) {
      const t = tiles[k];
      if (!t || !t.loaded) return false;
      if (B.kind !== 'poly' && !demoMode && !zonaVt.has(k)) return false;
    }
    return true;
  }

  // ---------------- Carga progresiva ----------------
  // 1) Entorno inmediato (~600 m alrededor del GPS): consulta pequeña → se pinta en segundos.
  // 2) Tu barrio completo (para el % de conquista). 3) Los 8 barrios de alrededor, en segundo plano.
  // Funciona igual en cualquier ciudad del mundo: abres la app allí y se carga lo que tienes alrededor.
  // Todo lo descargado queda en la caché del móvil (90 días).
  // Dos consultas: CALLES (ligera: se pinta en cuanto llega) y EXTRAS (lugares, parques, barrios; llega después)
  const STREETS = (bb) => `[out:json][timeout:40];
      (
        way["highway"~"^(${HIGHWAYS})$"](${bb});
        way["highway"~"^(${TRAILS})$"]["footway"!~"^(sidewalk|crossing|traffic_island|access_aisle)$"]["access"!~"^(private|no)$"](${bb});
      );
      out geom qt;`;
  const QUERY = (bb) => `[out:json][timeout:60];
      nwr["leisure"~"^(park|garden)$"]["name"](${bb});
      out tags bb;
      (
        nwr["amenity"~"^(townhall|place_of_worship|fountain|theatre|library|marketplace)$"]["name"](${bb});
        nwr["amenity"="studio"]["studio"~"television|tv"]["name"](${bb});
        nwr["historic"]["name"](${bb});
        nwr["tourism"~"^(museum|attraction|viewpoint|artwork)$"]["name"](${bb});
        nwr["leisure"="stadium"]["name"](${bb});
        nwr["building"="stadium"]["name"](${bb});
        nwr["leisure"="pitch"]["sport"="soccer"]["name"](${bb});
        nwr["place"="square"]["name"](${bb});
        nwr["man_made"="lighthouse"]["name"](${bb});
        nwr["railway"~"^(station|halt|tram_stop)$"]["name"](${bb});
        nwr["shop"]["heritage"]["name"](${bb});
        nwr["man_made"~"^(tower|windmill|watermill|obelisk)$"]["name"]["wikidata"](${bb});
        nwr["building"~"^(palace|castle|cathedral|basilica|tower)$"]["name"](${bb});
        nwr["heritage"]["name"]["highway"!~"."](${bb});
      );
      out center tags;
      rel["boundary"="administrative"]["admin_level"~"^(9|10)$"](${bb});
      out tags bb;`;
  const bboxOf = (keys) => {
    const ij = keys.map(tileIJ);
    const s = Math.min(...ij.map((x) => x[0])) * TILE, w = Math.min(...ij.map((x) => x[1])) * TILE;
    const n = (Math.max(...ij.map((x) => x[0])) + 1) * TILE, e = (Math.max(...ij.map((x) => x[1])) + 1) * TILE;
    return [s, w, n, e].map((v) => v.toFixed(5)).join(',');
  };
  const HW_RE = new RegExp('^(' + HIGHWAYS + ')$');

  // Atajo rápido: barrios pregenerados en GitHub Pages (tu zona). No es imprescindible: si un barrio no está
  // o GitHub no responde, se descarga de OpenStreetMap por datos como siempre.
  const CDN = 'https://luzferlux77.github.io/pintamapa-app/calles/';
  const cdnMissing = new Set();
  async function cdnTile(k) {
    if (demoMode || cdnMissing.has(k)) return null;
    try {
      const ctl = new AbortController();
      const to = setTimeout(() => ctl.abort(), 8000);
      const r = await fetch(CDN + k + '.json', { signal: ctl.signal });
      clearTimeout(to);
      if (!r.ok) { if (r.status === 404) cdnMissing.add(k); return null; }   // (solo el 404 es «no existe»; un 5xx se reintentará: BUG-06)
      const j = await r.json();
      if (!(j.v >= 3)) { cdnMissing.add(k); return null; }   // formato muy antiguo (sin barrios): mejor de OpenStreetMap
      const entry = { v: CACHE_V, t: Date.now(), els: j.els, wdMiss: !!j.wdMiss || j.v < 4, extrasMiss: j.v < 6 };   // v<6: sin estudios de TV ni bomberos nuevos
      cache.put(k, entry); marcarZona(k, entry);
      setTimeout(() => completeTile(k, entry), 4000);   // (siempre: sus lugares del mapa se piden a la fuente de los lugares)
      if (j.name || j.city) {
        const t = ensureTile(k);
        t.name = t.name || j.name; t.city = t.city || j.city;
        if (PM.state) PM.state.data.tileNames[k] = { name: t.name, city: t.city };
      }
      return j.els;
    } catch (e) { return null; }   // (sin red o tiempo agotado: se volverá a intentar; antes vetaba GitHub toda la sesión —BUG-06—)
  }

  async function cachedTile(k) {
    if (demoMode) return null;
    const c = await cache.get(k);
    // (guardado con otra versión de los datos: se vuelve a pedir, igual en todos los móviles)
    if (!(c && c.v === CACHE_V && Date.now() - c.t < CACHE_DAYS * 86400000)) return null;
    marcarZona(k, c);
    if (c.wdMiss || c.extrasMiss || !c.vtPois) setTimeout(() => completeTile(k, c), 3000);
    return c.els;
  }
  // Completa un barrio guardado sin los lugares de Wikidata (y los añade al mapa en cuanto llegan)
  // (de uno en uno, en segundo plano, para no saturar a los servidores mientras se cargan calles)
  const completing = new Set();
  const wdRetries = {};
  let extrasFailT = 0;
  let completeChain = Promise.resolve();
  function completeTile(k, c) {
    if (completing.has(k)) return;
    completing.add(k);
    completeChain = completeChain.then(async () => {
      try {
        const [[s, w], [n, e]] = tileBounds(k);
        const bb = [s, w, n, e].map((v) => v.toFixed(5)).join(',');
        let add = [], extrasMiss = !!c.extrasMiss, wdMiss = !!c.wdMiss;
        // (lo de Overpass —nombres y límites de barrio, nada de lugares— va DESPUÉS, en su propio turno de la cola: antes iba
        // primero y, con Overpass saturado, cada zona esperaba hasta 45 s sin los lugares de Wikidata ni del mapa; en ese rato
        // cada móvil veía otra cosa —21-nov-2026—)
        // zona sin los lugares de la fuente de los lugares (bajada por Overpass, o contestó otro mapa vectorial): se piden
        // solo a ella, una vez por zona. Hace falta SIEMPRE: los lugares salen solo de ahí y de Wikidata, iguales para todos
        // (si no contesta, la zona sigue pendiente y se reintenta; nunca se rellena con lo de otra fuente)
        let vtPois = !!c.vtPois;
        if (!vtPois && PM.vtiles && PM.vtiles.fetchPois) {
          try {
            const got = await PM.vtiles.fetchPois(s + 1e-6, w + 1e-6, n - 1e-6, e - 1e-6);
            add = add.concat(got.filter((el) => el.tags.name && tilesOf(el).has(k)));
            vtPois = true;
          } catch (err) { /* pendiente */ }
        }
        if (wdMiss) {
          const got = (await zonaPreparada(k)) || await wikidataBox(bb);
          if (got !== null) { add = add.concat(got.filter((el) => tilesOf(el).has(k))); wdMiss = false; }
        }
        const cur = (await cache.get(k)) || c;
        // lo que llega sustituye a lo guardado con el mismo id (puede traer más: guías, enlaces, lecturas), sin duplicados;
        // antes se tiraba la versión nueva y la zona se daba por completa con la ficha vieja
        const llave = (el) => el.type + el.id, nuevos = new Map(add.map((el) => [llave(el), el]));
        add = [...nuevos.values()];
        cache.put(k, Object.assign({}, cur, { els: cur.els.filter((el) => !nuevos.has(llave(el))).concat(add), wdMiss, extrasMiss, vtPois }));
        // Wikidata falló (red floja, servidor ocupado): se reintenta en 2 minutos, hasta 5 veces en esta sesión.
        // Si no, ese móvil se quedaba sin los lugares de Wikidata de la zona hasta volver a abrir la app.
        const pending = (x) => x.wdMiss || !x.vtPois;   // (lo mismo si faltan los lugares del mapa vectorial)
        if (pending({ wdMiss, vtPois }) && (wdRetries[k] = (wdRetries[k] || 0) + 1) <= 5) setTimeout(async () => { const c2 = await cache.get(k); if (c2 && pending(c2)) completeTile(k, c2); }, 120000);
        while (loading.has(k)) await new Promise((res) => setTimeout(res, 200));   // (sus calles aún están entrando: lo de aquí, al acabar)
        marcarZona(k, { wdMiss, vtPois });   // (antes de meterlos: la selección que sigue ya sabe que la zona está entera)
        if (add.length && tiles[k] && (tiles[k].loaded || tiles[k].partial)) { ingest(add, new Set([k])); emit('loaded', { tiles: [k] }); }
        if (extrasMiss) extrasDeZona(k);
      } catch (err) { console.warn('Zona sin completar', k, err);   // (sin esto, un solo error paraba la cola: ninguna zona más se completaba en toda la sesión)
      } finally { completing.delete(k); }
    });
  }
  // Lo de Overpass de una zona (nombres y límites de barrio): al final de la misma cola, para no escribir la zona a la vez que otro
  const extrasEnCola = new Set(), extrasPend = new Set();
  let extrasRetryT = null;
  function programarExtrasRetry() {
    if (extrasRetryT || !extrasPend.size) return;
    const wait = Math.max(5000, 600000 - (Date.now() - extrasFailT) + 1000);
    extrasRetryT = setTimeout(() => {
      extrasRetryT = null;
      const ks = [...extrasPend]; extrasPend.clear();
      for (const k of ks) if (tiles[k] && (tiles[k].loaded || tiles[k].partial)) extrasDeZona(k);
    }, wait);
  }
  function extrasDeZona(k) {
    if (extrasEnCola.has(k)) return;
    if (Date.now() - extrasFailT < 600000) { extrasPend.add(k); programarExtrasRetry(); return; }   // (Overpass caído hace poco: se reintenta al pasar el enfriamiento)
    extrasEnCola.add(k);
    completeChain = completeChain.then(async () => {
      try {
        if (Date.now() - extrasFailT < 600000) { extrasPend.add(k); programarExtrasRetry(); return; }
        const [[s, w], [n, e]] = tileBounds(k);
        const d = await overpass(QUERY([s, w, n, e].map((v) => v.toFixed(5)).join(',')), 45000);
        // (nunca sobrescribir nodos place de OpenFreeMap —src:'vt'— con nodos sin src de Overpass: al recargar caché desaparecían los barrios)
        const add = d.elements.map(slim).filter((el) => !(el.type === 'node' && el.tags && NODE_LVL[el.tags.place]) && tilesOf(el).has(k));
        const cur = await cache.get(k);
        if (cur) { const llave = (el) => el.type + el.id, nuevos = new Set(add.map(llave)); cache.put(k, Object.assign({}, cur, { els: cur.els.filter((el) => !nuevos.has(llave(el))).concat(add), extrasMiss: false })); }
        if (add.length && tiles[k] && (tiles[k].loaded || tiles[k].partial)) { ingest(add, new Set([k])); emit('loaded', { tiles: [k] }); }
      } catch (err) { extrasFailT = Date.now(); extrasPend.add(k); programarExtrasRetry(); console.warn('Extras del barrio pendientes (Overpass no responde)', k, err);
      } finally { extrasEnCola.delete(k); }
    });
  }

  // Zonas ya preparadas (scripts/pois/zonas.mjs → GitHub Pages): en las ciudades precargadas, lo mismo que daría la consulta
  // por zona a Wikidata, sin depender de que responda. Si no hay, o no se puede bajar, se le pregunta a Wikidata como siempre.
  const ZONAS_CDN = 'https://luzferlux77.github.io/pintamapa-app/zonas/';
  let zonasIdx = null;
  var zonasHechas = null;   // (var: la mira selectLandmarks) celdas con datos preparados
  const zonasData = new Map();   // (las últimas, ya leídas: un paseo pide muchas celdas de la misma)
  // (si no se puede leer, vacío por ahora y se vuelve a intentar al cabo de 30 s: antes un corte al abrir dejaba la sesión
  // entera sin las zonas preparadas)
  let zonasFallo = 0;
  function zonasIndice() {
    if (zonasIdx && zonasFallo && Date.now() - zonasFallo > 30000) { zonasIdx = null; zonasFallo = 0; }
    if (!zonasIdx) zonasIdx = (typeof fetch === 'undefined' ? Promise.resolve(null) : fetch('data/zonas.json').then((r) => (r.ok ? r.json() : null)).catch(() => null))
      .then((j) => { if (j && j.k) return { t: j.t, k: (zonasHechas = new Set(j.k)) }; zonasFallo = Date.now(); return { k: new Set() }; });
    return zonasIdx;
  }
  async function zonaPreparada(k) {
    if (demoMode) return null;
    const idx = await zonasIndice(), c = PM.precargaFormato && PM.precargaFormato.celda(k);
    if (!c || !idx.k.has(c)) return null;
    if (!zonasData.has(c)) {
      let d = await cache.get('zona:' + c);
      if (!d || d.t !== idx.t) {
        // (?v=: sin él, una copia vieja de la caché de GitHub se guardaba con la marca nueva y ya no se renovaba)
        try { const r = await fetch(ZONAS_CDN + c + '.json' + (idx.t ? '?v=' + idx.t : ''), Object.assign({ cache: 'no-cache' }, plazo(20000))); if (r.ok) { const j = await r.json(); d = { t: idx.t, d: j }; cache.put('zona:' + c, d); } } catch (e) { /* sin conexión: lo guardado, si había */ }
      }
      if (!d) return null;
      if (zonasData.size >= 4) zonasData.delete(zonasData.keys().next().value);
      zonasData.set(c, PM.precargaFormato.decode(d.d).els);
    }
    return zonasData.get(c);
  }
  // Lugares emblemáticos de Wikidata (palacios, torres, patrimonio…). Si falla, se sigue solo con OpenStreetMap.
  async function wikidataBox(bb) {
    if (!PM.wikidata) return [];
    const [s, w, n, e] = bb.split(',').map(Number);
    try {
      const ctl = new AbortController(), to = setTimeout(() => ctl.abort(), 40000);
      const r = await PM.wikidata.fetchBox(s, w, n, e, (u, o) => fetch(u, { ...o, signal: ctl.signal }));
      clearTimeout(to); return r;
    } catch (err) { console.warn('Wikidata no disponible', err); return null; }   // null = falló (se reintentará)
  }
  // Calles y lugares desde los mapas vectoriales (en paralelo y en menos de un segundo normalmente)
  let vtFailT = 0;
  const vtDown = () => !PM.vtiles || Date.now() - vtFailT < 5 * 60000;   // si fallaron hace poco, 5 min por Overpass
  async function vectorTiles(keys) {
    try {
      const [s, w, n, e] = bboxOf(keys).split(',').map(Number);
      const { els, src, poisOk } = await PM.vtiles.fetchBox(s + 1e-6, w + 1e-6, n - 1e-6, e - 1e-6);
      const per = {}; keys.forEach((k) => (per[k] = []));
      for (const el of els) for (const k of tilesOf(el)) if (per[k]) per[k].push(el);
      for (const k of keys) {
        // (vtPois: sus lugares son los de la fuente de los lugares; si contestó otra, se piden luego a esa: completeTile)
        const entry = { v: CACHE_V, t: Date.now(), els: per[k], wdMiss: true, extrasMiss: true, src, vtPois: !!poisOk };
        marcarZona(k, entry);
        cache.put(k, entry);
        setTimeout(() => completeTile(k, entry), 1500);   // patrimonio, contornos de barrio y Wikidata: después, sin prisa
      }
      return per;
    } catch (err) { console.warn('Mapas vectoriales no disponibles; uso Overpass', err); vtFailT = Date.now(); return null; }
  }

  // Descarga barrios de Overpass (una consulta) y los guarda en caché; devuelve {barrio: elementos}
  async function fetchTiles(keys) {
    // solo calles (rápido); lugares, barrios y Wikidata se completan justo después en segundo plano
    const bb = bboxOf(keys);
    const data = await overpass(STREETS(bb), 30000);
    const per = {}; keys.forEach((k) => (per[k] = []));
    for (const raw of data.elements) {
      const el = slim(raw);
      for (const k of tilesOf(el)) if (per[k]) per[k].push(el);
    }
    for (const k of keys) {
      const entry = { v: CACHE_V, t: Date.now(), els: per[k], wdMiss: true, extrasMiss: true };
      cache.put(k, entry);
      setTimeout(() => completeTile(k, entry), 0);
    }
    return per;
  }

  // Las calles (no senderos) de las 9 casillas alrededor de q (~40-55 m): lo que mira el motor de pintado para decidir si una línea
  // peatonal es una acera (www/js/pintado.js)
  function callesCerca(q) {
    const ci = Math.floor(q[0] / CELL), cj = Math.floor(q[1] / CELL), out = [], vistos = new Set();
    for (const [di, dj] of VECINAS) for (const id of index[(ci + di) + ':' + (cj + dj)] || []) {
      if (vistos.has(id)) continue; vistos.add(id);
      const pc = pieces[id]; if (pc && !pc.trail) out.push(pc);
    }
    return out;
  }
  // Una acera que entró como camino porque su calle aún no había llegado (la calle estaba en otra zona del mapa, o llegó en otra
  // tanda): al llegar la calle se quita, y si estaba pintada, lo pintado pasa a la calle (motor de pintado, 1-dic-2026)
  function quitarTramo(p) {
    if (pieces[p.id] !== p) return;
    delete pieces[p.id];
    const cells = new Set(p.cells || []);
    for (const g of [p.pts].concat(p.alt || [])) for (const q of g) cells.add(cellKey(q[0], q[1]));
    cells.add(cellKey(p.mid[0], p.mid[1]));
    for (const c of cells) { const L = index[c]; if (!L) continue; const i = L.indexOf(p.id); if (i >= 0) L.splice(i, 1); if (!L.length) delete index[c]; }
    graphRemove(p);
    const t = tiles[p.tile]; if (t) t.pieces = t.pieces.filter((x) => x !== p);
  }
  function reclasificarCaminos(calles) {
    if (!calles || !calles.length) return 0;
    const revisar = new Set();
    for (const c of calles) for (const q of [c.pts[0], c.mid, c.pts[c.pts.length - 1]]) {
      const ci = Math.floor(q[0] / CELL), cj = Math.floor(q[1] / CELL);
      for (const [di, dj] of VECINAS) for (const id of index[(ci + di) + ':' + (cj + dj)] || []) { const pc = pieces[id]; if (pc && pc.fw) revisar.add(pc); }
    }
    const painted = PM.state ? PM.state.data.painted : {}, zonas = new Set(), quitados = [];
    for (const pc of revisar) {
      const de = PM.pintado.esAceraTramo(pc, callesCerca);
      if (!de) continue;
      const estaba = !!painted[pc.id];
      quitarTramo(pc); zonas.add(pc.tile); quitados.push(pc.id);
      if (estaba && PM.game && PM.game.pintarGemela) for (const c of de) if (!painted[c.id]) PM.game.pintarGemela(c);
    }
    if (quitados.length) { scheduleReassign(); emit('reclasificado', { tiles: [...zonas], quitados }); }
    return quitados.length;
  }
  // (antes: tramos de un camino peatonal a más de 11 m de cualquier calle, 20 m en avenidas. Sustituido por el motor de pintado:
  // las aceras anchas de Barcelona van a 12-19 m del eje y entraban como caminos —Carrer de l'Acer, 1-dic-2026—)
  function offStreetRuns(geom) {
    const dense = [];
    for (let i = 0; i < geom.length - 1; i++) {
      const n = Math.max(1, Math.ceil(PM.geo.dist(geom[i], geom[i + 1]) / 5));
      for (let k = 0; k < n; k++) dense.push(PM.geo.lerp(geom[i], geom[i + 1], k / n));
    }
    dense.push(geom[geom.length - 1]);
    const runs = [];
    let cur = [];
    const close = () => {
      let len = 0;
      for (let i = 1; i < cur.length; i++) len += PM.geo.dist(cur[i - 1], cur[i]);
      if (len >= 15) runs.push(cur);
      cur = [];
    };
    for (const q of dense) {
      if (cercaDeCalle(q)) { if (cur.length) close(); } else cur.push(q);
    }
    if (cur.length) close();
    return runs;
  }
  // ¿hay una calle a menos de 11 m, o una avenida a menos de 20 (sus aceras van más lejos)? Mira primero su casilla y para en
  // la primera: es la pregunta que más se repite al cargar una zona (cada 5 m de cada camino peatonal)
  const VECINAS = [[0, 0], [0, 1], [0, -1], [1, 0], [-1, 0], [1, 1], [1, -1], [-1, 1], [-1, -1]];
  function cercaDeCalle(q) {
    const ci = Math.floor(q[0] / CELL), cj = Math.floor(q[1] / CELL);
    for (const [di, dj] of VECINAS) {
      const ids = index[(ci + di) + ':' + (cj + dj)];
      if (!ids) continue;
      for (const id of ids) {
        const pc = pieces[id];
        if (!pc || pc.trail) continue;
        const d = PM.geo.distToPolyline(q, pc.pts);
        if (d <= 11 || (pc.wide && d <= 20)) return true;
      }
    }
    return false;
  }

  // Mete elementos en el mundo (calles troceadas en los barrios aceptados + monumentos). Va por pasos, uno por elemento, para
  // poder repartirlo en turnos (ingestPorTurnos); lote: los candidatos de esta carga
  // (un punto de una geometría: dos números de verdad y dentro del globo; un elemento sin forma de objeto o con la geometría rota no
  // entra —antes un solo «null» en los datos de una zona rompía la carga entera y la zona se quedaba sin lugares ni calles—)
  const ptOk = (g) => !!g && Number.isFinite(g.lat) && Number.isFinite(g.lon) && Math.abs(g.lat) <= 90 && Math.abs(g.lon) <= 180;
  function elSano(el) {
    if (!el || typeof el !== 'object' || (el.tags != null && typeof el.tags !== 'object')) return false;
    if (Array.isArray(el.geometry)) { el.geometry = el.geometry.filter(ptOk); if (el.type === 'way' && el.geometry.length < 2) delete el.geometry; }
    else if (el.geometry != null) delete el.geometry;
    return true;
  }
  function* ingestPasos(elements, accept, lote) {
    const newPieces = [], footways = [];
    const seen = new Set();
    for (const el of Array.isArray(elements) ? elements : []) {
      yield;
      if (!elSano(el)) continue;
      // (las copias repetidas de una calle sobran; las de un lugar no: puede traer otra posición, y entre todas decide
      // commitLandmarks con una regla fija, no «la primera que llega»)
      if (seen.has(el.type + el.id) && el.tags && el.tags.highway) continue;
      seen.add(el.type + el.id);
      // (un nombre nunca entra como HTML, venga de donde venga: mapas, Overpass, Wikidata, precarga)
      if (el.tags && typeof el.tags.name === 'string' && /[<>"]/.test(el.tags.name)) el.tags.name = PM.limpio(el.tags.name);
      if (el.type === 'way' && el.tags && el.tags.highway === 'footway' && el.geometry) { footways.push(el); continue; }
      if (el.type === 'way' && el.geometry && el.tags && el.tags.highway && (HW_RE.test(el.tags.highway) || isTrailTags(el.tags))) {
        const trail = !HW_RE.test(el.tags.highway);
        const geom = el.geometry.map((g) => [g.lat, g.lon]);
        legacyFrom(el, geom);
        newPieces.push(...addWay('w' + el.id, geom, accept, !trail && isWide(el.tags), trail, /^(pedestrian|living_street)$/.test(el.tags.highway), el.tags.oneway === 'yes', el.tags.name));
      } else if (el.tags && !noteBarrio(el)) addLandmark(el);
    }
    for (const el of footways) {
      yield;
      const geom = el.geometry.map((g) => [g.lat, g.lon]);
      // (fw: viene de una línea peatonal; si su calle llega después, se puede descubrir que era una acera —reclasificarCaminos—)
      const nomFw = typeof el.tags.name === 'string' ? el.tags.name.trim().toLowerCase() : '';
      PM.pintado.trozosDeCamino(geom, callesCerca, nomFw).forEach((run, n) => { const nuevos = addWay('w' + el.id + 'f' + n, run, accept, false, true); nuevos.forEach((p) => { p.fw = 1; if (nomFw) p.nom = nomFw; }); newPieces.push(...nuevos); });
    }
    yield;
    reclasificarCaminos(newPieces.filter((p) => !p.trail));
    yield;
    commitLandmarks(lote);
    migrate(newPieces);
    scheduleReassign();
  }
  function ingest(elements, accept) {
    const lote = [];
    lmBatch = lote;
    try { for (const paso of ingestPasos(elements, accept, lote)) void paso; } finally { lmBatch = null; }
  }
  // Una zona densa son miles de elementos: de una vez, el mapa se quedaba congelado casi un segundo en el PC y varios en el
  // móvil. Por turnos cortos sigue moviéndose. Con la pantalla apagada no se reparte: el móvil frena los temporizadores y
  // las calles tardarían minutos en llegar, y el paseo en el bolsillo las necesita ya.
  const TURNO_MS = 24;
  async function ingestPorTurnos(elements, accept) {
    if (elements.length < 300) { ingest(elements, accept); return; }
    const lote = [], pasos = ingestPasos(elements, accept, lote);
    const oculta = () => typeof document === 'undefined' || document.hidden;
    for (;;) {
      const fin = Date.now() + TURNO_MS;
      let r;
      lmBatch = lote;
      try { do r = pasos.next(); while (!r.done && (Date.now() < fin || oculta())); } finally { lmBatch = null; }
      if (r.done) return;
      await new Promise((res) => setTimeout(res));
    }
  }

  // Carga completa de unos barrios (caché o red). Lanza error si no hay red.
  async function loadTiles(keys) {
    keys = keys.filter((k) => !ensureTile(k).loaded && !loading.has(k));
    if (!keys.length) return;
    keys.forEach((k) => loading.add(k));
    let listo = null;   // (las que sí entraron cuando falla la red: se avisan igual)
    try {
      const els = [];
      const fetchKeys = [];
      for (const k of keys) { const c = await cachedTile(k); if (c) els.push(...c); else fetchKeys.push(k); }
      // los que no están en el móvil: mapas vectoriales (OpenFreeMap → OSM oficial → VersaTiles), luego GitHub y, al final, Overpass
      if (fetchKeys.length && !demoMode && !vtDown()) {
        const per = await vectorTiles(fetchKeys);
        if (per) { for (const k of fetchKeys) els.push(...per[k]); fetchKeys.length = 0; }
      }
      if (fetchKeys.length && !demoMode) {
        const got = await Promise.all(fetchKeys.map((k) => cdnTile(k)));
        for (let i = fetchKeys.length - 1; i >= 0; i--) if (got[i]) { els.push(...got[i]); fetchKeys.splice(i, 1); }
      }
      if (demoMode) {
        lmBatch = []; keys.forEach((k) => buildDemoTile(k)); commitLandmarks(lmBatch); lmBatch = null;
      } else {
        // (sin red, Overpass falla: lo que ya estaba en el móvil o llegó de otra fuente entra igual, y solo falla lo que falta.
        // Antes la excepción tiraba el lote entero y las zonas guardadas no se cargaban: caza de bugs v0.9.44, BUG-01)
        let errRed = null;
        if (fetchKeys.length) {
          emit('loading', { count: fetchKeys.length });
          try { const per = await fetchTiles(fetchKeys); for (const k of fetchKeys) els.push(...per[k]); fetchKeys.length = 0; } catch (e) { errRed = e; }
        }
        const listas = keys.filter((k) => !fetchKeys.includes(k));
        if (listas.length) {
          await ingestPorTurnos(els, new Set(listas));
          listas.forEach((k) => { tiles[k].loaded = true; tiles[k].partial = false; });
        }
        if (errRed) { listo = listas; throw errRed; }
      }
    } finally {
      keys.forEach((k) => loading.delete(k));
      if (listo && listo.length) { emit('loaded', { tiles: listo }); listo.forEach((k) => nameTile(k)); }
    }
    emit('loaded', { tiles: keys });
    keys.forEach((k) => nameTile(k));
  }

  // ---------------- Descarga de zonas lejanas (memoria) ----------------
  // Las calles de cada zona ocupan memoria (~2,5 MB en una zona densa). En un paseo o un viaje muy largo se iban
  // acumulando hasta que Android podía cerrar la app. Las zonas lejanas se quitan de la memoria (tramos, índice y
  // red de calles); siguen en la caché del móvil y se recargan solas al volver o al mirarlas en el mapa.
  // Los lugares y los nombres de barrio se quedan (ocupan poco y los usan el álbum y los imprescindibles).
  function unloadTiles(keys) {
    let n = 0;
    for (const k of keys) {
      const t = tiles[k];
      if (!t || !t.loaded || loading.has(k) || t.demo) continue;
      for (const p of t.pieces) {
        if (pieces[p.id] !== p) continue;
        delete pieces[p.id];
        // (de TODAS las casillas donde se apuntó: un tramo ampliado tenía otra geometría y otro centro, y se quedaba apuntado
        // en casillas viejas; la siguiente búsqueda de calles cercanas fallaba con un tramo que ya no existe)
        const cells = new Set(p.cells || []);
        for (const g of [p.pts].concat(p.alt || [])) for (const q of g) cells.add(cellKey(q[0], q[1]));
        cells.add(cellKey(p.mid[0], p.mid[1]));
        for (const c of cells) { const L = index[c]; if (!L) continue; const i = L.indexOf(p.id); if (i >= 0) L.splice(i, 1); if (!L.length) delete index[c]; }
        graphRemove(p);
      }
      t.pieces = []; t.total = 0; t.loaded = false; t.partial = false;
      n++;
    }
    if (n) { scheduleReassign(); emit('unloaded', { count: n }); }
    return n;
  }

  // Carga estas celdas y espera a que estén listas (aunque otra carga las tuviera ya en marcha)
  async function ensureKeys(keys) {
    for (let i = 0; i < keys.length; i += 8) {
      try { await loadTiles(keys.slice(i, i + 8)); } catch (e) { /* sin red: se intenta lo que se pueda */ }
    }
    const t0 = Date.now();
    while (keys.some((k) => loading.has(k)) && Date.now() - t0 < 30000) await new Promise((r) => setTimeout(r, 400));
  }

  // Fase 1: solo el entorno inmediato, para empezar a pintar ya (no se guarda en caché: es parcial)
  async function quickLoad(lat, lon) {
    const dLat = 150 / PM.geo.mPerDegLat, dLon = 150 / PM.geo.mPerDegLon(lat);
    const bb = [lat - dLat, lon - dLon, lat + dLat, lon + dLon].map((v) => v.toFixed(5)).join(',');
    emit('loading', { count: 0, quick: true });
    const data = await overpass(STREETS(bb), 15000);   // solo calles: llega en un par de segundos
    const els = data.elements.map(slim);
    const touched = new Set();
    for (const el of els) for (const k of tilesOf(el)) touched.add(k);
    const accept = new Set([...touched].filter((k) => !ensureTile(k).loaded));
    ingest(els, accept);
    accept.forEach((k) => { tiles[k].partial = true; });
    emit('partial', { tiles: [...accept] });
  }

  let around = null, pending = null;   // carga en curso y la última petición llegada mientras tanto
  // ---------- Precarga de las grandes ciudades del mundo (capital y principales ciudades de cada país) ----------
  // Sus lugares más conocidos ya vienen preparados (scripts/pois/precarga.mjs → GitHub Pages): al acercarte se
  // descargan una vez (unos 40-100 KB) y salen al momento, sin esperar a Wikidata. Son los mismos datos que la
  // consulta por zona: la selección es igual para todos, tengan o no la precarga.
  const PRE_CDN = 'https://luzferlux77.github.io/pintamapa-app/lugares/', PRE_DIAS = 60;
  let preIndex = null, preIndexP = null;
  const preDone = new Set(), preData = {};
  // (si no se puede leer, vacío por ahora y se vuelve a intentar al cabo de 30 s: antes se quedaba vacío toda la sesión)
  let preIndexFallo = 0;
  function preIdx() {
    if (preIndex) return Promise.resolve(preIndex);
    if (preIndexP && preIndexFallo && Date.now() - preIndexFallo > 30000) { preIndexP = null; preIndexFallo = 0; }
    if (!preIndexP) preIndexP = (typeof fetch === 'undefined' ? Promise.resolve(null) : fetch('data/ciudades.json').then((r) => (r.ok ? r.json() : null)).catch(() => null))
      .then((j) => { if (Array.isArray(j)) return (preIndex = j); preIndexFallo = Date.now(); return []; });
    return preIndexP;
  }
  // ver: versión que da el índice (si la guardada es de otra, se vuelve a descargar: precarga regenerada)
  async function precarga(q, ver) {
    if (preData[q]) return preData[q];
    let d = await cache.get('pre:' + q);
    if (!d || Date.now() - (d.tt || 0) > PRE_DIAS * 86400000 || (ver && d.t !== ver)) {
      try { const r = await fetch(PRE_CDN + q + '.json' + (ver ? '?v=' + encodeURIComponent(ver) : ''), Object.assign({ cache: 'no-cache' }, plazo(20000))); if (r.ok) { d = await r.json(); d.tt = Date.now(); cache.put('pre:' + q, d); } } catch (e) { /* sin conexión: lo de la caché, si había */ }
    }
    if (d && PM.precargaFormato) d = PM.precargaFormato.decode(d);   // (formato compacto v2 → elementos como la consulta por zona)
    if (d && Array.isArray(d.els)) preData[q] = d;
    return preData[q] || null;
  }
  const catTry = new Map();
  async function precargaCerca(lat, lon) {
    if (demoMode || typeof fetch === 'undefined') return;
    for (const c of await preIdx()) {
      // (cerca: a menos de su radio + 3 km, o DENTRO de la caja de su municipio, que en las grandes llega más lejos —el norte de
      // Madrid está a 25 km del centro y su radio es de 10—: si no, en el borde un móvil la tenía cargada y otro no)
      const enCaja = Array.isArray(c.b) && lat >= c.b[0] - 0.01 && lat <= c.b[2] + 0.01 && lon >= c.b[1] - 0.01 && lon <= c.b[3] + 0.01;
      if (!enCaja && PM.geo.dist([lat, lon], c.c) > c.r * 1000 + 3000) continue;
      if (preDone.has(c.q)) {
        // Si la precarga salió de caché pero el catálogo fijo falló por red, reintentarlo (cada 30 s máx.)
        if (!catalogos.has(c.q) && Date.now() - (catTry.get(c.q) || 0) > 30000) {
          catTry.set(c.q, Date.now());
          cargarCatalogo(c, false).catch(() => {});
        }
        continue;
      }
      preDone.add(c.q);
      catTry.set(c.q, Date.now());
      barriosFijos(c.q).catch(() => {});   // (sus barrios oficiales, los mismos para todos)
      // (y su catálogo fijo —los lugares del mapa, los de su álbum—, ANTES de pintar sus lugares: si llegaba después, el mapa
      // cambiaba de lugares mientras lo mirabas —auditoría v0.9.27, CAT-04—)
      const [d] = await Promise.all([precarga(c.q, c.t), cargarCatalogo(c, true).catch(() => {})]);
      if (!d) { preDone.delete(c.q); continue; }   // (se reintentará al moverte)
      lmBatch = [];
      let b = null;
      try { for (const el of d.els) addLandmark(el); b = lmBatch; }
      finally { lmBatch = null; if (b) commitLandmarks(b); }
      emit('loaded', { tiles: [] });
    }
  }
  // ---------- Álbum de cada ciudad (scripts/pois/albumes.mjs → GitHub Pages) ----------
  // La lista fija de sus lugares por barrios, recortada con su contorno real. Sin archivo propio, una ciudad pequeña sale del de
  // la grande que la rodea; sin ninguno: sus imprescindibles y lo que hayas descubierto (y crece al explorar).
  const ALB_CDN = 'https://luzferlux77.github.io/pintamapa-app/albumes/', albMem = new Map();
  // Cada vez que se regeneran los álbumes cambia su tanda (data/albumes.json, lo escribe albumes.mjs): sin eso, un móvil o un
  // navegador que ya tuviera el álbum se quedaba con su copia vieja aunque hubiera otra publicada
  let albTanda = null;
  // (si falla, no se queda «sin tanda» toda la sesión: se vuelve a pedir la próxima vez —informe de Gemini—)
  const tandaAlbumes = () => (albTanda = albTanda || fetch('data/albumes.json', plazo(8000)).then((r) => (r.ok ? r.json() : Promise.reject(new Error(r.status)))).then((j) => j.t || 0).catch(() => { albTanda = null; return 0; }));
  // ---------- Catálogo fijo del mapa (21-nov-2026) ----------
  // «Los mismos lugares para cualquiera que tenga la app» (el usuario). Antes cada móvil pasaba la selección sobre lo que tuviera
  // cargado en ese momento (qué zonas, qué servidores contestaron, de qué semana era lo guardado), y los cupos por zona miraban solo
  // eso: dos móviles en el mismo sitio podían ver lugares distintos, y el mapa no coincidía del todo con el álbum. Ahora, dentro
  // de una ciudad precargada, los lugares del mapa son EXACTAMENTE los de su álbum (calculado una vez en el PC con todos los datos
  // y publicado igual para todos), más lo que tú hayas conquistado. Fuera de ellas, el motor en directo, como antes.
  //   territorio: su contorno oficial (ct del álbum); sin él, la caja de su precarga
  var catalogos = new Map(), enCatalogo = new Map();   // (var: selectLandmarks está antes) q → { q, nombre, ids, ct, bbox } · id del lugar → q
  async function cargarCatalogo(c, diferir) {
    if (demoMode || catalogos.has(c.q)) return;
    const d = await albumArchivo(c.q, c.t);
    if (!d || !Array.isArray(d.l) || catalogos.has(c.q)) return;   // (sin álbum: se intentará con la próxima carga de la ciudad)
    await zonasIndice().catch(() => null);   // (qué zonas tienen datos: ver selectLandmarks)
    if (catalogos.has(c.q)) return;
    const ids = new Map();
    for (const x of d.l) { if (d.contorno && x[10]) continue; const f = L.deAlbum(x); ids.set(f.id, f); }
    // (sin contorno oficial, sin catálogo: la caja de su radio se pisaba con las de las vecinas —13 en el Baix Llobregat— y
    // quitaba monumentos de otros pueblos. Mejor el motor de siempre que quitar lugares —auditoría v0.9.27, CAT-02—)
    const ct = Array.isArray(d.ct) && d.ct.length ? d.ct : null;
    if (!ct) return;
    let s = 90, w = 180, n = -90, e = -180;
    for (const seg of ct) for (const p of seg) { if (p[0] < s) s = p[0]; if (p[0] > n) n = p[0]; if (p[1] < w) w = p[1]; if (p[1] > e) e = p[1]; }
    const bbox = [s, w, n, e];
    catalogos.set(c.q, { q: c.q, nombre: d.name || c.name, lugares: ids, ct, bbox, area: (n - s) * (e - w) });
    // (un lugar en dos catálogos —en la frontera, o con un contorno que contiene al otro, como Mascate, que es la gobernación entera,
    // y Sib—: manda el más pequeño, no el que se cargó antes; si no, dependía del orden de carga y dos móviles veían cosas distintas)
    for (const id of ids.keys()) { const ya = enCatalogo.get(id); if (!ya || masConcreto(catalogos.get(c.q), catalogos.get(ya))) enCatalogo.set(id, c.q); }
    if (cartasDeAlbum(d) && PM.state) PM.state.save();
    if (!diferir) { selectLandmarks(); emit('loaded', { tiles: [] }); }
  }
  // Tus cartas de esta ciudad, como las tiene su álbum: nivel, rareza, tipo, nombre, estrella y posición. Los puntos que ganaste con
  // ellas no se tocan. Devuelve cuántas ha cambiado
  function cartasDeAlbum(d) {
    const s = PM.state && PM.state.data;
    if (!s || !s.landmarks || !d || !Array.isArray(d.l)) return 0;
    let n = 0;
    for (const x of d.l) {
      if (d.contorno && x[10]) continue;   // (de la ciudad de al lado: lo dice su álbum)
      const f = L.deAlbum(x), r = s.landmarks[f.id];
      if (!r || !f.name) continue;
      const nuevo = { name: f.name, kind: f.kind, emoji: f.emoji, rarity: f.rarity, nivel: f.nivel, must: f.must ? 1 : 0, cat: 1 };
      let cambia = false;
      for (const k in nuevo) if ((r[k] || 0) !== (nuevo[k] || 0)) { r[k] = nuevo[k]; cambia = true; }
      if (!r.pos || PM.geo.dist(r.pos, f.pos) > 3) { r.pos = f.pos.slice(); cambia = true; }
      if (cambia) { delete r.porque; n++; }
    }
    return n;
  }
  // …y las de las ciudades por las que hoy no pasas: una vez por cada tanda de álbumes, con los álbumes de donde tienes cartas
  async function cartasAlDia() {
    const s = PM.state && PM.state.data;
    if (demoMode || !s || !s.landmarks) return 0;
    const tanda = String(await tandaAlbumes() || '');
    let hecho = {}; try { hecho = JSON.parse(localStorage.getItem('pintamapa_cartas_tanda') || '{}'); } catch (e) { hecho = {}; }
    if (!hecho || hecho.t !== tanda) hecho = { t: tanda, q: [] };
    const ps = Object.values(s.landmarks).map((r) => r && r.pos).filter(Boolean);
    let n = 0, vistas = 0;
    for (const c of await preIdx()) {
      if (hecho.q.includes(c.q) || !ps.some((p) => (Array.isArray(c.b) ? p[0] >= c.b[0] && p[0] <= c.b[2] && p[1] >= c.b[1] && p[1] <= c.b[3] : PM.geo.dist(p, c.c) <= c.r * 1000))) continue;
      const d = await albumArchivo(c.q, c.t);
      if (!d || String(d.tanda || '') !== tanda) continue;   // (sin conexión: otro día)
      n += cartasDeAlbum(d); hecho.q.push(c.q);
      if (++vistas >= 40) break;   // (de 40 en 40 ciudades por sesión)
    }
    if (vistas) try { localStorage.setItem('pintamapa_cartas_tanda', JSON.stringify(hecho)); } catch (e) { /* sin sitio: se repetirá */ }
    if (n) { PM.state.save(); emit('lmMigrated', { n }); }
    return n;
  }
  // el catálogo cuyo contorno oficial contiene este punto (los contornos de dos municipios no se pisan: no depende del orden)
  // (si dos contornos se pisan —Mascate contiene Sib—, el más pequeño; con el mismo tamaño, el de identificador menor: nunca el orden de carga)
  function masConcreto(a, b) { return !b || !!(a && (a.area < b.area || (a.area === b.area && a.q < b.q))); }
  function catalogoDe(p) {
    let mejor = null;
    for (const c of catalogos.values()) {
      if (p[0] < c.bbox[0] || p[0] > c.bbox[2] || p[1] < c.bbox[1] || p[1] > c.bbox[3]) continue;
      if (pip(p, c.ct) && masConcreto(c, mejor)) mejor = c;
    }
    return mejor;
  }
  async function albumArchivo(q, t) {
    const tanda = await tandaAlbumes();
    let d = await cache.get('alb:' + q);
    if (!d || d.t !== t || d.tanda !== tanda) {
      try { const r = await fetch(ALB_CDN + q + '.json?v=' + tanda, plazo(15000)); if (r.ok) { d = await r.json(); d.tanda = tanda; cache.put('alb:' + q, d); } } catch (e) { /* sin conexión: lo guardado, si había */ }
    }
    return d || null;
  }
  // (si la foto de portada falla, no se reintenta en esta sesión y se espera como mucho 6 s: con poca cobertura el álbum se quedaba
  // hasta 15 s en «Abriendo el álbum…» cada vez; plazo() comprueba que el WebView tenga AbortSignal.timeout —BUG-10—)
  const fotoFallo = new Set();
  async function fotoCiudad(ci) {
    if (ci.foto !== undefined || !ci.q || fotoFallo.has(ci.q)) return ci.foto || null;
    try {
      const j = await (await fetch(`https://www.wikidata.org/wiki/Special:EntityData/${ci.q}.json`, plazo(6000))).json();
      const c = ((j.entities[ci.q] || {}).claims || {}).P18, f = c && c[0].mainsnak.datavalue && c[0].mainsnak.datavalue.value;
      ci.foto = f ? `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(f)}?width=900` : null;
      saveCityInfo();
      return ci.foto;
    } catch (e) { fotoFallo.add(ci.q); return null; }
  }
  // el barrio de un lugar para el álbum: solo un barrio de verdad (una celda del mapa sin nombre, «Zona 4138·217», no es una carpeta)
  const barrioSoloNombre = (p) => { const b = barrioOf(p); return b && (b.kind !== 'tile' || (tiles[b.tile] && tiles[b.tile].name)) ? b.name : ''; };
  async function albumDe(city) {
    const ci = cityInfo[city], forma = !!(ci && ci.polys), memo = albMem.get(city), nL = Object.keys(landmarks).length;
    if (memo && (!memo.parcial || (memo.nL === nL && memo.forma === forma))) return memo;   // (si el contorno llega después, se rehace)
    const out = { portada: null, b: [], d: [], l: [], parcial: true, nL, forma }, vistos = new Set(), nb = new Map();
    const barrio = (n, dist) => { const k = (dist || '') + '|' + n; if (!nb.has(k)) { nb.set(k, out.b.length); out.b.push(n); out.d.push(dist || ''); } return nb.get(k); };
    const poner = (e) => { if (!vistos.has(e.q)) { vistos.add(e.q); out.l.push(e); } };
    if (ci && ci.polys) {
      const [s, w, n, e] = ci.bbox;
      // con archivo propio, solo ese: tiene todos sus lugares y sus barrios oficiales, y un lugar que saliera del archivo de la
      // vecina se iría a un distrito de la vecina. Sin él, lo de las ciudades que la alcanzan
      const idx = await preIdx(), propia = idx.find((c) => c.q === ci.q);
      for (const c of propia ? [propia] : idx) {
        const dLat = c.r / 110.54, dLon = c.r / (111.32 * Math.cos(c.c[0] * Math.PI / 180));
        if (c.c[0] + dLat < s || c.c[0] - dLat > n || c.c[1] + dLon < w || c.c[1] - dLon > e) continue;
        const d = await albumArchivo(c.q, c.t);
        if (!d) continue;
        if (c.q === ci.q) { out.portada = d.portada; out.pa = d.pa || null; }
        out.parcial = false; if (d.oficial) out.oficial = true;
        for (const x of d.l) if (c.q === ci.q && d.contorno ? !x[10] : inCity([x[4], x[5]], ci)) poner({ q: x[0], name: x[1], emoji: x[2], kind: x[3], pos: [x[4], x[5]], bi: barrio(d.b[x[6]], (d.d || [])[x[6]]), rarity: x[7], must: !!x[8], extra: !!x[9], nivel: L.deAlbum(x).nivel });
      }
      // (con álbum propio, las estrellas son las suyas: las mismas del mapa y de las cartas. La lista guardada en el móvil, que podía
      // ser de otra semana, solo cuenta donde no hay álbum)
      const fijos = new Set((ci.must || []).map((m) => m.q)), suyo = !out.parcial && !!propia;
      for (const e2 of out.l) { e2.must = !suyo && fijos.size ? fijos.has(e2.q) : e2.must; if (e2.must) e2.extra = false; }
      if (!suyo) for (const m of ci.must || []) poner({ q: m.q, name: m.name, emoji: m.emoji, kind: m.kind, pos: m.pos, bi: barrio(''), must: true });
    } else {
      // sin el contorno guardado (aún no pedido en este móvil, o se quitó para hacer sitio): el archivo de la ciudad por su nombre,
      // si alguna carta tuya de esa ciudad cae dentro de su radio (dos ciudades con el mismo nombre no se confunden)
      const mias = Object.values((PM.state && PM.state.data.landmarks) || {}).filter((r) => r.pos && r.city === city)
        .concat(Object.values(landmarks).filter((lm) => lm.pos && api.cityAt(lm.pos) === city));
      // (con su Q apuntado, ese archivo y no otro; si no, por el nombre normalizado —Cornellá = Cornellà, L'Hospitalet = Hospitalet—)
      const normNom = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/^(l['’]|el |la |els |les )/, '').trim();
      const rq = (regCiudad()[city] || {}).q, nom = normNom(baseDe(city));
      const c = (await preIdx()).find((x) => rq ? x.q === rq : normNom(x.name) === nom && mias.some((lm) => PM.geo.dist(lm.pos, x.c) <= x.r * 1000));
      const d = c && await albumArchivo(c.q, c.t);
      if (d) {
        out.portada = d.portada; out.pa = d.pa || null; out.parcial = false; if (d.oficial) out.oficial = true;
        for (const x of d.l) if (!d.contorno || !x[10]) poner({ q: x[0], name: x[1], emoji: x[2], kind: x[3], pos: [x[4], x[5]], bi: barrio(d.b[x[6]], (d.d || [])[x[6]]), rarity: x[7], must: !!x[8], extra: !!x[9], nivel: L.deAlbum(x).nivel });
      }
      if (mias.length) ensureCity(mias[0].pos[0], mias[0].pos[1]);   // (y se pide el contorno: el álbum se rehace al llegar)
    }
    // sin archivo, o con uno que casi no trae nada (un pueblo con un solo lugar con artículo: Pozuelo de Calatrava): también lo que
    // ya se conoce de la ciudad, por los nombres de barrio del mapa
    if (out.l.length < 12) out.parcial = true;
    if (out.parcial) for (const lm of Object.values(landmarks)) if (api.cityAt(lm.pos) === city) poner({ q: lm.wd || lm.id.replace(/^n(?=M\d)/, ''), name: lm.name, emoji: lm.emoji, kind: lm.kind, pos: lm.pos, bi: barrio(barrioSoloNombre(lm.pos)), rarity: lm.rarity, nivel: lm.nivel, must: !!lm.must });
    // cuadernos de 1 solo lugar que el recorte ha dejado sueltos: juntos (nunca se tocan barrios con ≥2 lugares ni barrios oficiales)
    const cuenta = {}; out.l.forEach((e2) => (cuenta[e2.bi] = (cuenta[e2.bi] || 0) + 1));
    if (!out.oficial) for (const e2 of out.l) if (cuenta[e2.bi] < 2) { const dist = out.d[e2.bi]; e2.bi = barrio(dist, dist); }   // (un barrio oficial nunca se junta con otro)
    if (!out.portada && ci) out.portada = await fotoCiudad(ci);
    albMem.set(city, out);
    return out;
  }
  async function ensureAround(lat, lon) {
    precargaCerca(lat, lon);
    if (around) { pending = [lat, lon]; return around; }
    around = (async () => {
      const cur = tileKeyOf(lat, lon);
      const [ci, cj] = tileIJ(cur);
      const ring = [];
      for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) if (di || dj) ring.push((ci + di) + '_' + (cj + dj));
      try {
        // los mapas vectoriales ya son rápidos; la carga "de urgencia" por Overpass solo si esas fuentes están caídas
        if (vtDown() && !ensureTile(cur).loaded && !ensureTile(cur).partial && !demoMode && !(await cachedTile(cur)) && !(await cdnTile(cur))) await quickLoad(lat, lon);
        await loadTiles([cur]);
        // el anillo de alrededor en tandas de 2 (consultas pequeñas = rápidas, y si una falla no se pierde todo)
        const step = vtDown() ? 2 : 8;   // con mapas vectoriales, todo el anillo de una vez (en paralelo)
        // (todo el anillo aunque falle un lote: antes el primero que fallaba cortaba el bucle —BUG-01—)
        let errAnillo = null;
        for (let i = 0; i < ring.length; i += step) { try { await loadTiles(ring.slice(i, i + step)); } catch (e) { errAnillo = errAnillo || e; } }
        if (errAnillo) throw errAnillo;
        retries = 0;
      } catch (err) {
        // Nunca inventamos calles sobre una ciudad real: reintentamos más tarde
        console.warn('Overpass no disponible, reintento', err);
        retries++;
        const wait = Math.min(60, 5 * retries);
        emit('retry', { inSec: wait });
        setTimeout(() => ensureAround(lat, lon), wait * 1000);
      }
    })();
    try { await around; } finally { around = null; }
    if (pending) { const p = pending; pending = null; ensureAround(p[0], p[1]); }
  }

  // ---------------- Ciudad demo (sin internet) ----------------
  function buildDemoTile(key) {
    const t = ensureTile(key);
    const [[s, w], [n, e]] = tileBounds(key);
    const rnd = PM.rng('demo' + key);
    const accept = new Set([key]);
    const stepLat = TILE / 9, stepLon = TILE / 7;
    // cuadrícula de calles (tipo ensanche) con alguna calle cortada
    for (let r = 0; r <= 9; r++) {
      const lat = s + r * stepLat + (rnd() - 0.5) * stepLat * 0.2;
      if (rnd() < 0.1) continue;
      addWay('d' + key + 'h' + r, [[lat, w], [lat, e]], accept);
    }
    for (let c = 0; c <= 7; c++) {
      const lon = w + c * stepLon + (rnd() - 0.5) * stepLon * 0.2;
      if (rnd() < 0.1) continue;
      addWay('d' + key + 'v' + c, [[s, lon], [n, lon]], accept);
    }
    addWay('d' + key + 'diag', [[s, w], [n, e]], accept, true); // una gran avenida diagonal
    const kinds = [
      { tags: { amenity: 'townhall', name: 'Ayuntamiento Demo' } },
      { tags: { amenity: 'place_of_worship', name: 'Iglesia de San Pincel' } },
      { tags: { tourism: 'museum', name: 'Museo del Rodillo' } },
      { tags: { historic: 'monument', name: 'Monumento al Bote Perdido' } },
      { tags: { tourism: 'viewpoint', name: 'Mirador del Grafitero' } },
      { tags: { amenity: 'fountain', name: 'Fuente de los Colores' } },
    ];
    const nl = 2 + Math.floor(rnd() * 3);
    for (let i = 0; i < nl; i++) {
      const k = kinds[Math.floor(rnd() * kinds.length)];
      const r = 1 + Math.floor(rnd() * 8), c = 1 + Math.floor(rnd() * 6);
      addLandmark({ type: 'node', id: key + '_' + i, lat: s + r * stepLat + stepLat * 0.15, lon: w + c * stepLon,
        tags: { ...k.tags, name: k.tags.name + ' ' + (i + 1) } });
    }
    t.loaded = true; t.demo = true;
  }

  // ---------------- Nombres de barrio y ciudad (Nominatim) ----------------
  const nameQueue = [];
  let naming = false;
  function nameTile(key) {
    const t = tiles[key];
    if (!t || !t.pieces.length) return;
    if (t.name) { if (!t.prov) munAlDia(key); return; }   // (ya venía con su nombre: una zona pregenerada)
    let saved = PM.state && PM.state.data.tileNames[key];
    if (saved && saved.city === 'Ciudad desconocida') saved = null;   // guardado sin conexión en versiones antiguas: se vuelve a preguntar
    // (también aquí se mide la ciudad: si la primera vez falló, en las zonas ya conocidas nadie volvía a intentarlo y su porcentaje no llegaba nunca)
    if (saved) { t.name = saved.name; t.city = saved.city; emit('named', { key }); munAlDia(key); const [[s, w], [n, e]] = tileBounds(key); ensureCityStats(t.city, (s + n) / 2, (w + e) / 2); ensureCity((s + n) / 2, (w + e) / 2); return; }
    if (t.demo) { t.name = 'Sector ' + key.replace('_', '·'); t.city = 'Ciudad Demo'; emit('named', { key }); return; }
    if (nombrando.has(key)) return;
    nombrando.add(key);
    munDeZona(key).catch(() => null).then((r) => {
      nombrando.delete(key);
      if (tiles[key] !== t || t.name) return;
      if (!r) { nameQueue.push(key); if (!naming) drainNames(); return; }   // (fuera de España)
      const b = t.pieces.length ? barrioOf(t.pieces[t.pieces.length >> 1].mid) : null, lugar = b && b.kind !== 'tile' ? b.name : baseDe(r.city);
      if (r.provisional) { provisional(key, lugar, r.city); return; }
      t.city = r.city; t.name = lugar;
      if (PM.state) PM.state.data.tileNames[key] = { name: t.name, city: t.city };
      emit('named', { key });
      if (cityInfo[t.city]) { if (!cityInfo[t.city].must) cityMust(t.city); else mustAlDia(t.city); }
    });
  }
  const nombrando = new Set();
  // (una celda ya nombrada en otra sesión: se ponen al día sus municipios, y si la ciudad guardada no pisa la celda —Nominatim a veces
  // nombraba mal—, se corrige)
  async function munAlDia(key) {
    const t = tiles[key], r = await munDeZona(key).catch(() => null);
    if (!r || r.provisional || tiles[key] !== t || t.city === r.city) return;
    const ci = cityInfo[t.city];
    if (ci && ci.mun && t.pieces.some((pc) => pc.mid && inCity(pc.mid, ci))) return;   // (en un límite, las dos valen: cada calle ya cuenta para la suya)
    t.city = r.city;
    if (PM.state) { const n = PM.state.data.tileNames[key]; if (n) n.city = r.city; PM.state.save(); }
    emit('named', { key });
  }
  // nombre que NO se guarda (sin conexión): se vuelve a preguntar en un par de minutos
  function provisional(key, name, city) {
    const t = tiles[key];
    t.name = name; t.city = city; t.prov = true;
    emit('named', { key });
    setTimeout(() => { const x = tiles[key]; if (x && x.prov) { x.name = null; x.city = null; x.prov = false; nameTile(key); } }, 120000);
  }
  async function drainNames() {
    naming = true;
    while (nameQueue.length) {
      const key = nameQueue.shift();
      if (typeof key !== 'string') { await fetchCityShape(key.city[0], key.city[1]); await new Promise((res) => setTimeout(res, 1100)); continue; }
      const [[s, w], [n, e]] = tileBounds(key);
      const t = tiles[key];
      try {
        const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=14&accept-language=es&lat=${(s + n) / 2}&lon=${(w + e) / 2}`;
        const r = await PM.nominatim(url);   // (por la cola común: 1 por segundo)
        const j = await r.json();
        const a = j.address || {};
        for (const k of Object.keys(a)) a[k] = PM.limpio(a[k]);
        const nombre = a.city || a.town || a.village || a.municipality || 'Zona sin nombre';
        t.city = ciudadDeZona(nombre, [(s + n) / 2, (w + e) / 2], regionDe(a, nombre));   // (la clave: con su región si hay otra con ese nombre)
        t.name = a.suburb || a.neighbourhood || a.quarter || a.city_district || a.hamlet || nombre;
        if (PM.state && a.country && t.city) { const cs = PM.state.data.countries || (PM.state.data.countries = {}); if (!cs[t.city]) cs[t.city] = { name: a.country, cc: a.country_code || '' }; }
      } catch (e) {
        // sin conexión: nombre provisional que NO se guarda (antes quedaba «Ciudad desconocida» para siempre);
        // se vuelve a preguntar en un par de minutos
        // (en una de las ciudades preparadas, la del contorno de su catálogo: no hace falta que responda nadie)
        const cat = catalogoDe([(s + n) / 2, (w + e) / 2]);
        provisional(key, 'Sector ' + key.replace('_', '·'), t.city || (cat && (claveDeQ(cat.q) || cat.nombre)) || 'Ciudad desconocida');
        await new Promise((res) => setTimeout(res, 1100));
        continue;
      }
      if (PM.state) PM.state.data.tileNames[key] = { name: t.name, city: t.city };
      emit('named', { key });
      ensureCityStats(t.city, (s + n) / 2, (w + e) / 2);
      ensureCity((s + n) / 2, (w + e) / 2);
      await new Promise((res) => setTimeout(res, 1100)); // respeta 1 petición/seg
    }
    naming = false;
  }

  // Longitud total REAL de calles del municipio (para conquistarla: 70 %)
  const cityPending = new Set(), cityRetried = new Set();
  async function ensureCityStats(city, lat, lon) {
    if (!city || !PM.state || /^(Zona sin nombre|Ciudad desconocida)$/.test(city)) return;   // (no son un municipio: no hay nada que medir)
    { const I = (cityInfo[city] || {}).q || (regCiudad()[city] || {}).q ? await munZona(lat, lon, lat, lon) : null, m = I && I.porQ.get((cityInfo[city] || {}).q || (regCiudad()[city] || {}).q); if (m && m[7] > 0) { munMetros(city, m); return; } }   // (un municipio preparado: ya medido)
    const cs = PM.state.data.cities;
    let shared = {};
    try { shared = JSON.parse(localStorage.getItem('pintamapa_cities') || '{}'); } catch (e) {}
    // (lo medido se comparte entre perfiles por el Q de la ciudad: en cada perfil, la misma clave puede ser otra homónima)
    const cq = (cityInfo[city] && cityInfo[city].q) || (regCiudad()[city] || {}).q, sk = cq || city;
    // Fuera de España, lo medido antes de la 0.9.83 pudo ser el de un distrito (CIU-01): se vuelve a medir con el contorno de la
    // ciudad (area: 1), y lo compartido entre perfiles va con otra clave
    const cc = ((PM.state.data.countries || {})[city] || {}).cc || '', esp = cc === 'es', dudosa = !!cc && !esp && !!(cs[city] && cs[city].total && !cs[city].area);
    const compartida = () => ((cityInfo[city] && cityInfo[city].q) || sk) + (esp ? '' : ':area');
    const yaMedida = esp ? shared[sk] || (cq && baseDe(city) === city ? shared[city] : 0) : shared[sk + ':area'];
    if (yaMedida && (dudosa || !(cs[city] && cs[city].total))) { cs[city] = Object.assign({ total: yaMedida }, esp ? {} : { area: 1 }); PM.state.save(); emit('city', { city }); return; }
    // ya medida (con Overpass), midiéndose o medida a ojo con los mapas vectoriales y ya reintentada en esta sesión
    if ((cs[city] && cs[city].total && ((cs[city].src !== 'vt' && !dudosa) || cityRetried.has(city))) || cityPending.has(city)) return;
    cityPending.add(city); cityRetried.add(city);
    try {   // (pase lo que pase, la ciudad deja de estar «midiéndose»: si no, no se volvía a medir en toda la sesión —Gemini—)
    // consulta pesada (todo el municipio): espera a que terminen de cargarse las calles para no frenarlas
    while (loading.size || around) await new Promise((r) => setTimeout(r, 3000));
    const mide = (zona) => `[out:json][timeout:90];
      ${zona}->.c;
      way(area.c)["highway"~"^(${HIGHWAYS})$"];
      make stat len=sum(length());
      out;`;
    let sinArea = false;
    try {
      let zona = `is_in(${(+lat).toFixed(3)},${(+lon).toFixed(3)})->.a;area.a["boundary"="administrative"]["admin_level"="8"]`;   // (en España, el municipio)
      if (!esp) {   // en otro país: primero, cuál de los contornos de encima es la ciudad
        const r = await overpass(`[out:json][timeout:25];is_in(${(+lat).toFixed(3)},${(+lon).toFixed(3)})->.a;area.a["boundary"="administrative"]["admin_level"];out tags;`, 40000);
        const A = PM.areaDeCiudad(r.elements, cq || (cityInfo[city] || {}).q, baseDe(city));
        if (!A) { sinArea = (r.elements || []).length > 0; throw new Error('sin contorno de ciudad'); }
        zona = `area(${+A.id})`;
      }
      const data = await overpass(mide(zona), 100000);
      const st = data.elements.find((e) => e.type === 'stat');
      const len = st ? parseFloat(st.tags.len) : 0;
      if (len > 0) {
        // (la partida pudo cambiar de objeto mientras se medía: una copia en la nube la sustituye al terminar)
        const c2 = PM.state.data.cities;
        c2[city] = Object.assign(c2[city] || {}, { total: len }, esp ? {} : { area: 1 }); delete c2[city].src;
        try { shared[compartida()] = len; localStorage.setItem('pintamapa_cities', JSON.stringify(shared)); } catch (e) {}
        PM.state.save();
        emit('city', { city });
      }
    } catch (e) { console.warn('No se pudo medir la ciudad', e); }   // (sin su nombre: va al informe de errores)
    // plan B (Overpass caído, cosa frecuente): se mide con los mapas vectoriales dentro del contorno del municipio
    const pend = () => { const c = PM.state.data.cities[city]; return !(c && c.total) || (dudosa && !c.area); };
    if (pend()) {
      const len = Math.round(await measureCityVT(city) * 1.09);   // (los mapas vectoriales se dejan túneles y algunas vías: ~9 % menos)
      if (len > 0) {
        const c2 = PM.state.data.cities;
        c2[city] = Object.assign(c2[city] || {}, { total: len, src: 'vt' }, esp ? {} : { area: 1 });
        // (aproximada: no se comparte con los otros perfiles, que la tomaban por exacta y ya no la volvían a medir —CIU-02—)
        PM.state.save();
        emit('city', { city });
      } else if (sinArea && dudosa) { delete PM.state.data.cities[city].total; PM.state.save(); emit('city', { city }); }   // (no se sabe qué contorno es: mejor sin porcentaje que con el de un distrito)
    }
    } finally { cityPending.delete(city); }
  }
  // Longitud de calles de un municipio con los mapas vectoriales: cada tesela z14 que toca su contorno, y de cada
  // calle solo los trozos cuyo centro cae dentro de la tesela (sin repetir el margen) y dentro del municipio.
  // Se hace una vez por ciudad, poco a poco (de 4 en 4 teselas) y sin prisa.
  async function measureCityVT(city) {
    const ci = cityInfo[city], V = PM.vtiles;
    if (!ci || !ci.polys || !V || !V.fetchXY) return 0;
    const [s0, w0, n0, e0] = ci.bbox, list = [];
    for (let X = V.tx(w0); X <= V.tx(e0); X++) for (let Y = V.ty(n0); Y <= V.ty(s0); Y++) {
      const [s, w, n, e] = V.tileBox(X, Y);
      const corners = [[s, w], [s, e], [n, w], [n, e], [(s + n) / 2, (w + e) / 2]];
      // fuera del todo (ninguna esquina dentro y el municipio no cae dentro de la tesela): se salta
      if (!corners.some((q) => inCity(q, ci)) && !(s0 >= s && n0 <= n && w0 >= w && e0 <= e) && !ci.polys.some((poly) => poly[0].some(([x, y]) => y >= s && y <= n && x >= w && x <= e))) continue;
      list.push([X, Y, s, w, n, e]);
    }
    if (!list.length || list.length > 200) return 0;   // ciudades enormes: mejor esperar a Overpass
    let total = 0;
    for (let i = 0; i < list.length; i += 4) {
      const part = await Promise.all(list.slice(i, i + 4).map(([X, Y, s, w, n, e]) => V.fetchXY(X, Y).then((r) => {
        let m = 0;
        for (const el of r.els) {
          if (!el.tags || !HW_RE.test(el.tags.highway || '') || !el.geometry) continue;
          const g = el.geometry;
          for (let k = 1; k < g.length; k++) {
            const a = [g[k - 1].lat, g[k - 1].lon], b = [g[k].lat, g[k].lon], mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
            if (mid[0] < s || mid[0] >= n || mid[1] < w || mid[1] >= e || !inCity(mid, ci)) continue;
            m += PM.geo.dist(a, b);
          }
        }
        return m;
      }, () => null)));
      if (part.some((x) => x == null)) return 0;   // una tesela no llegó: se mide otro día (mejor que un total falso)
      total += part.reduce((x, y) => x + y, 0);
      await new Promise((r) => setTimeout(r, 300));
    }
    return Math.round(total);
  }

  // ---------------- Consultas ----------------
  // Tramos a menos de radiusM de p. Se miran todas las casillas del índice a menos de (radio + medio tramo) de p: un tramo
  // está apuntado en las casillas de sus puntos, y gridCut no deja dos puntos seguidos a más de ~18 m (la diagonal de su
  // rejilla), así que si la calle pasa a menos del radio, alguno de sus puntos está a menos de radio + 10 m. Antes se miraban
  // siempre 3×3 casillas: las casillas miden 0,0005° y de este a oeste encogen con la latitud (42 m en Barcelona, 28 m en
  // Oslo, 10 m a 80°), y con radios de 40 m (avenidas, gemelas) se escapaban calles (informe de Codex, 17-nov-2026)
  const MARGEN_TRAMO = 12;
  function piecesNear(p, radiusM) {
    const out = [];
    // (una posición no finita hacía el bucle de casillas infinito y colgaba la app; un radio desmedido, millones de casillas)
    if (!p || !Number.isFinite(p[0]) || !Number.isFinite(p[1]) || !(radiusM >= 0) || radiusM > 20000) return out;
    const alcance = (radiusM || 0) + MARGEN_TRAMO;
    const dLat = alcance / 111320, dLon = alcance / (111320 * Math.max(0.01, Math.cos(p[0] * Math.PI / 180)));
    const i0 = Math.floor((p[0] - dLat) / CELL), i1 = Math.floor((p[0] + dLat) / CELL);
    const j0 = Math.floor((p[1] - dLon) / CELL), j1 = Math.floor((p[1] + dLon) / CELL);
    const seen = new Set();
    for (let ci = i0; ci <= i1; ci++) for (let cj = j0; cj <= j1; cj++) {
      const ids = index[ci + ':' + cj];
      if (!ids) continue;
      for (const id of ids) {
        if (seen.has(id)) continue; seen.add(id);
        const pc = pieces[id];
        if (pc && PM.geo.distToPolyline(p, pc.pts) <= radiusM) out.push(pc);
      }
    }
    return out;
  }

  // La «gemela» de un tramo: la otra mitad de la MISMA calle cuando el mapa la dibuja con dos líneas (petición del usuario, 17-nov-2026:
  // «si voy por una acera, la calle se debería pintar toda, incluso la acera de enfrente»). Medido en su móvil: junto a lo pintado
  // quedaban 673 tramos paralelos sin pintar (6,5 km), casi todos la otra calzada de una avenida. Para no pintar calles que no has
  // pisado (en los cascos antiguos dos calles distintas pueden ir en paralelo a 25-30 m), solo cuenta como gemela:
  //  · en una avenida (las dos líneas «anchas»): la paralela que va a su lado, a menos de 40 m;
  //  · en una calle normal: la paralela a menos de 20 m, si las dos son de sentido único y van en sentidos CONTRARIOS
  //    (una calle con mediana: un carril de ida y otro de vuelta).
  // «A su lado» de verdad: separada de lado y solapada a lo largo (nunca el tramo siguiente de la misma línea, que va delante)
  // Y el nombre (informe de Codex, 17-nov-2026: dos avenidas distintas o dos calles de sentido único contrarias pueden ir en
  // paralelo y no ser la misma calle): si las dos tienen nombre y no coincide, nunca son gemelas; en una calle normal, además,
  // hace falta que las dos tengan el MISMO nombre (sin nombre no hay pruebas de que sea la misma calle).
  function gemelasDe(A) {
    if (!A || A.trail || A.ped || !A.pts || A.pts.length < 2) return [];
    if (PM.pintado) return PM.pintado.gemelas(A, piecesNear(A.mid, 42));
    const cosL = Math.cos(A.mid[0] * Math.PI / 180), M = 111320;
    const xy = (q) => [(q[1] - A.mid[1]) * cosL * M, (q[0] - A.mid[0]) * M];   // metros respecto al centro de A (x este, y norte)
    const dirDe = (pc) => { const a = xy(pc.pts[0]), b = xy(pc.pts[pc.pts.length - 1]), l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; return [(b[0] - a[0]) / l, (b[1] - a[1]) / l]; };
    const da = dirDe(A), out = [];
    for (const B of piecesNear(A.mid, 42)) {
      if (B === A || B.trail || B.ped || !B.pts || B.pts.length < 2) continue;
      if (A.nom && B.nom && A.nom !== B.nom) continue;    // dos calles distintas
      const avenida = A.wide && B.wide, mediana = A.ow && B.ow && !!A.nom && A.nom === B.nom;
      if (!avenida && !mediana) continue;
      const db = dirDe(B), cos = da[0] * db[0] + da[1] * db[1];
      if (Math.abs(cos) < 0.96) continue;                 // paralelas (menos de ~16°)
      if (!avenida && cos > -0.9) continue;               // calle con mediana: sentidos contrarios
      const c = xy(B.mid), lado = Math.abs(c[0] * da[1] - c[1] * da[0]), largo = Math.abs(c[0] * da[0] + c[1] * da[1]);
      if (lado < 4 || lado > (avenida ? 40 : 20)) continue;   // a su lado (ni encima ni lejos)
      if (largo > Math.max(A.len, B.len) / 2 + 4) continue;  // solapadas a lo largo (no delante ni detrás)
      out.push(B);
    }
    return out;
  }

  const api = {
    TILE, RARITY, tiles, pieces, landmarks, updateMustSee, cartasAlDia,
    tileKeyOf, tileBounds, ensureAround, piecesNear, gemelasDe, callesCerca, reclasificarCaminos, onChange,
    barrios, barrioAt: barrioOf, barrioComplete, route, joinsOf, addLegacyGeo, diagnostico, ensureKeys, unloadTiles,
    formaEn: shapeCity,   // (la ciudad de un punto, solo si se tiene su contorno)
    cityAt(p) { const c = shapeCity(p); if (c) return c; const t = tiles[tileKeyOf(p[0], p[1])]; return (t && t.city) || (PM.state && (PM.state.data.tileNames[tileKeyOf(p[0], p[1])] || {}).city) || null; },
    // los imprescindibles fijos de cada ciudad, con el lugar del mapa que les corresponde (id) si ya está cargado
    mustLists() {
      // (caché de 5 s: lo consultan el álbum y los logros, y en una ciudad grande son miles de lugares)
      const nL = Object.keys(landmarks).length;
      if (mustCache && Date.now() - mustCache.t < 5000 && mustCache.n === nL) return mustCache.v;
      const out = {};
      for (const [city, ci] of Object.entries(cityInfo)) {
        if (!ci.must) continue;
        const lms = Object.values(landmarks).filter((lm) => inCity(lm.pos, ci));
        out[city] = ci.must.map((e) => { const lm = matchMust(e, lms); return Object.assign({}, e, { id: lm ? lm.id : null }); });
      }
      mustCache = { t: Date.now(), n: nL, v: out };
      return out;
    },
    // tus lugares y cromos de barrio ya conseguidos: ciudad según el contorno real y si son imprescindibles de la lista fija
    // zonaVista: zona recién revisada a propósito (revisión de cartas de main.js): sus datos ya son todos los que hay
    fixRecords(s, zonaVista) {
      // (primero se pasan al lugar vigente las que solo han cambiado de identificador: así no se quita ninguna por error)
      let n = migrarConquistas();
      // sanear lmGone: una carta viva en s.landmarks nunca debe figurar como retirada (rompe ciclos históricos A <-> B)
      if (s.lmGone && s.landmarks) {
        for (const id of Object.keys(s.lmGone)) {
          if (s.landmarks[id]) { delete s.lmGone[id]; n++; }
        }
      }
      // purgar fichas de Wikipedia huérfanas que ya no pertenecen a ninguna carta conquistada
      if (s.cardInfo && s.landmarks) {
        for (const id of Object.keys(s.cardInfo)) {
          if (!s.landmarks[id]) { delete s.cardInfo[id]; n++; }
        }
      }
      // cartas de lo que el motor ya no pone (universidades, hospitales, bomberos que no son patrimonio, iglesias
      // evangélicas, hoteles, metro…): fuera del álbum (los puntos ganados se quedan)
      for (const [id, r] of Object.entries(s.landmarks || {})) {
        const L0 = lugar(id);
        if (L0 && (r.rarity !== L0.rarity || (r.nivel || 0) !== L0.nivel)) { r.rarity = L0.rarity; r.nivel = L0.nivel; n++; }
        if (r.cat && !L0 && r.pos && catalogoDe(r.pos)) { delete r.cat; n++; }   // (su catálogo ya no lo tiene: vuelve a las reglas de siempre)
        let v = L.vigencia(r);
        if (v === 'dudosa') {
          // carta antigua sin el dato de patrimonio: si el lugar sigue en el motor, se toman de ahí su tipo y protección;
          // si los datos de su zona están completos y ya no aparece, ya no existe; si no, se espera
          const lm = lugar(id);
          if (lm) { r.her = lm.her || 0; r.wp = lm.wp || r.wp || 0; r.anio = lm.anio || r.anio || 0; if (lm.arq) r.arq = 1; if (r.kind !== lm.kind) { r.kind = lm.kind; r.emoji = lm.emoji; r.rarity = lm.rarity; } n++; v = null; }
          // (una carta de Wikidata solo se quita si la respuesta de Wikidata de su zona llegó entera —zonaCompleta—, nunca solo
          // porque la zona se revisara: si Wikidata falló o tardó, se quitaban cartas buenas —informe de Gemini (2)—)
          else v = zonaCompleta(r.pos, id) || (zonaVista && !/^n?Q\d+$/.test(id) && r.pos && tileKeyOf(r.pos[0], r.pos[1]) === zonaVista) ? 'quitar' : null;
        }
        if (v === 'quitar' && lugar(id)) {   // nunca borrar una carta que sigue viva en el motor o catálogo; además sanea sus metadatos para que sobreviva fuera de su ciudad
          const lm = lugar(id);
          if (lm) {
            if (lm.arq && !r.arq) { r.arq = 1; n++; }
            if (lm.her != null && (r.her == null || lm.her > r.her)) { r.her = lm.her; n++; }
            if (lm.wp && lm.wp > (r.wp || 0)) { r.wp = lm.wp; n++; }
            if (lm.anio && !r.anio) { r.anio = lm.anio; n++; }
          }
          v = null;
        }
        // (una carta con TU foto no se quita: al borrarla se iba también la entrada de la foto y la imagen quedaba huérfana en el
        // móvil, fuera de la copia y de la nube —auditoría v0.9.43, DATA-02—)
        if (v === 'quitar' && s.cardPhotos && s.cardPhotos[id]) v = null;
        if (v === 'quitar') {
          delete s.landmarks[id];
          for (const k of ['cardInfo', 'cardPhotos']) if (s[k]) delete s[k][id];
          (s.lmGone || (s.lmGone = {}))[id] = 1; n++;
        } else if (v) { Object.assign(r, v); delete r.porque; n++; }
      }
      // la misma carta dos veces (conquistada con dos identificadores): se juntan en la más antigua
      // (solo se comparan cartas vecinas: mismoSitio no pasa de 250 m. Antes, todas con todas, y con mil cartas eran medio millón de comparaciones cada vez)
      const ids = Object.keys(s.landmarks || {}).sort((a, b) => (s.landmarks[a].t || 0) - (s.landmarks[b].t || 0));
      const orden = new Map(ids.map((id, i) => [id, i])), cel = (p) => [Math.floor(p[0] / 0.005), Math.floor(p[1] / 0.01)], rejilla = new Map();
      for (const id of ids) { const p = s.landmarks[id].pos; if (!p) continue; const [a, b] = cel(p), k = a + '_' + b; (rejilla.get(k) || rejilla.set(k, []).get(k)).push(id); }
      for (let i = 0; i < ids.length; i++) {
        const A = s.landmarks[ids[i]];
        if (!A || !A.pos) continue;
        const [ca, cb] = cel(A.pos), vecinas = [];
        for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) for (const id of rejilla.get((ca + x) + '_' + (cb + y)) || []) if (orden.get(id) > i) vecinas.push(id);
        vecinas.sort((x, y) => orden.get(x) - orden.get(y));
        for (const idB of vecinas) {
          const B = s.landmarks[idB];
          if (!B || !L.mismaCarta(A, B)) continue;
          // (se queda el identificador que esté en el mapa ahora; si ninguno, el de la más antigua)
          const keep = landmarks[idB] && !landmarks[ids[i]] ? idB : ids[i], drop = keep === ids[i] ? idB : ids[i];
          const K = s.landmarks[keep], D = s.landmarks[drop];
          K.t = Math.min(K.t || Infinity, D.t || Infinity); K.visits = Math.max(K.visits || 1, D.visits || 1); K.last = Math.max(K.last || 0, D.last || 0);
          if (D.shiny) K.shiny = 1;
          if (s.cardPhotos && s.cardPhotos[drop] && !s.cardPhotos[keep]) { s.cardPhotos[keep] = Object.assign({}, s.cardPhotos[drop], { up: 0 }); if (PM.cards && PM.cards.moverFoto) PM.cards.moverFoto(drop, keep); }   // (up: 0 → se sube con su identificador nuevo)
          for (const k of ['cardInfo', 'cardPhotos']) if (s[k]) delete s[k][drop];
          delete s.landmarks[drop];
          apuntarGone(s, drop, keep); n++;
          if (drop === ids[i]) break;
        }
      }
      for (const [id, r] of Object.entries(s.landmarks || {})) {
        // (cartas de antes de corregir la tabla de tipos: el nombre con su mayúscula y los puentes que salían como monumento)
        const vivo = lugar(id) || landmarks[id];   // (también si aún no se ha colocado en el mapa)
        // tipo que el nombre contradice (conquistas antiguas: el «Hotel Catalonia Catedral» era una catedral legendaria).
        // Si el lugar sigue vivo en el motor actual, manda el tipo del motor (evita bucle infinito revisarRegistro <-> vivo.kind)
        if (!vivo) {
          const fix = L.revisarRegistro(r);
          if (fix) { Object.assign(r, fix); delete r.porque; n++; }
        }
        if (vivo && r.name !== vivo.name && r.name && (vivo.cat || r.name.toLowerCase() === vivo.name.toLowerCase())) { r.name = vivo.name; n++; }
        // (y el tipo: la carta del Partenón ganada cuando salía como «Patrimonio» pasa a «Ruinas»; los puntos no se tocan)
        if (vivo && r.kind && r.kind.replace(' principal', '') !== vivo.kind.replace(' principal', '')) { r.kind = vivo.kind; r.emoji = vivo.emoji; n++; }
        if (!r.pos) continue;
        const c = shapeCity(r.pos);
        if (c && r.city !== c) { r.city = c; n++; }
        // Recalcular el barrio real de la carta cuando los polígonos oficiales o los nodos de barrio de su zona ya están cargados
        // (corrige cromos conquistados antes de cargar los límites o con un nombre provisional/erróneo de versiones anteriores)
        const b = barrioOf(r.pos);
        if (b && b.name && b.fiable && r.barrio !== b.name) {
          r.barrio = b.name; n++;
        }
        const ci = c && cityInfo[c];
        if (!ci || !ci.must) continue;
        const lm = landmarks[id];
        // (si el lugar acaba de entrar y aún no se ha decidido si es imprescindible —must sin poner—, se mira la lista: antes
        // contaba como «no» y se le quitaba la marca a la carta —informe de Gemini (2)—)
        const m = lm && lm.must !== undefined ? !!lm.must : ci.must.some((e) => L.esMust(e, id, r));
        if (!!r.must !== m) { r.must = m ? 1 : 0; n++; }
      }
      for (const b of Object.values(s.barrioCards || {})) {
        const q = b.lines && b.lines[0] && b.lines[0][0];
        const c = q && shapeCity(q);
        if (c && b.city !== c) { b.city = c; n++; }
      }
      // zonas guardadas con una homónima (San Fernando) que en realidad caen en el contorno de la otra («San Fernando
      // (Bahamas)»): pasan a la suya, con lo pintado. Solo entre ciudades del mismo nombre: en el borde entre dos municipios
      // distintos manda el nombre que dio Nominatim, como siempre
      for (const [tk, v] of Object.entries(s.tileNames || {})) {
        if (!v || !v.city) continue;
        const c = shapeCity(centroZona(tk));
        if (c && c !== v.city && baseDe(c) === baseDe(v.city)) { v.city = c; if (tiles[tk]) tiles[tk].city = c; n++; }
      }
      // (al final, con las ciudades de los cromos ya corregidas: un mismo barrio conquistado con dos identificadores queda en uno)
      n += fusionarBarriosRepetidos(s);
      return n;
    },
    // Al arrancar (una vez): las ciudades guardadas de antes quedan ligadas a su Q, y lo que se guardó con su nombre pero cae
    // muy lejos de su contorno (de otra ciudad que se llama igual: antes se juntaban) se separa. Se pide el contorno de esa otra;
    // al llegar, fixRecords le pasa sus zonas y sus cartas. Devuelve cuántas ciudades ha tocado.
    migrarCiudades() {
      const s = PM.state && PM.state.data;
      if (!s) return 0;
      const reg = regCiudad();
      let n = 0;
      for (const [k, ci] of Object.entries(cityInfo)) {
        const r = reg[k], otraK = ci.q && Object.keys(reg).find((x) => x !== k && reg[x] && reg[x].q === ci.q);
        // (contorno guardado con una clave que la partida tiene para otra ciudad, o repetido: fuera, se vuelve a pedir)
        if ((r && r.q && ci.q && r.q !== ci.q) || otraK) { delete cityInfo[k]; albMem.delete(k); n++; continue; }
        if (!r) { reg[k] = { q: ci.q || null, n: ci.nombre || k, r: ci.r || '' }; n++; } else if (!r.q && ci.q) { r.q = ci.q; n++; }
        if (reg[k] && !reg[k].r && ci.r) { reg[k].r = ci.r; n++; }
      }
      // claves repetidas (v0.8.2-0.8.4): una zona mal nombrada por Nominatim abría «Sant Boi de Llobregat (Barcelona)», sin Q ni
      // contorno, con el mismo nombre y la misma región que «Sant Boi de Llobregat». Se juntan con la de verdad (zonas, cartas…)
      const rDe = (k) => (reg[k] && reg[k].r) || (cityInfo[k] && cityInfo[k].r) || '';
      for (const k of Object.keys(reg)) {
        const r = reg[k];
        if (!r || r.q || cityInfo[k] || !r.r || k === r.n) continue;
        const igual = Object.keys(reg).find((x) => x !== k && reg[x] && reg[x].n === r.n && rDe(x) === r.r && (reg[x].q || cityInfo[x]));
        if (!igual || !PM.merge || !PM.merge.renombrarCiudad) continue;
        PM.merge.renombrarCiudad(s, k, igual);
        delete reg[k];
        for (const t of Object.values(tiles)) if (t.city === k) t.city = igual;
        albMem.delete(k); albMem.delete(igual); n++;
      }
      const pedidos = [];
      const fuera = (p, k) => { const ci = cityInfo[k]; if (!ci || !lejos(p, ci.bbox, 15000) || pedidos.some((q) => PM.geo.dist(q, p) < 20000)) return; pedidos.push(p); ensureCity(p[0], p[1]); };
      for (const [tk, v] of Object.entries(s.tileNames || {})) if (v && v.city) fuera(centroZona(tk), v.city);
      for (const r of Object.values(s.landmarks || {})) if (r && r.city && r.pos) fuera(r.pos, r.city);
      if (n) { saveCityInfo(); PM.state.save(); }
      return n;
    },
    // la clave de ciudad que corresponde a un nombre y su Q (pruebas y migraciones)
    claveCiudad: (name, q, region) => claveCiudad(name, q || null, region || ''), nombreCiudad: baseDe, usarCiudades: (reg) => { regLocal = reg && typeof reg === 'object' ? reg : {}; },
    // carga las celdas que faltan para tener entero el barrio: de 12 en 12, las más cercanas a su centro primero (se vuelve
    // a llamar hasta completarlo). Antes, con más de 12 no cargaba ninguna y el % se quedaba en «calculando…» para siempre
    ensureBarrio(id) {
      const B = barrios[id];
      if (!B || barrioComplete(id) || barrioGrande(id)) return;
      const zonas = zonasDeBarrio(id), ij = zonas.map(tileIJ), need = [];
      const ci = ij.reduce((x, z) => x + z[0], 0) / ij.length, cj = ij.reduce((x, z) => x + z[1], 0) / ij.length;
      for (const k of zonas) { const t = ensureTile(k); if (!t.loaded && !loading.has(k)) need.push(k); }
      need.sort((a, b) => { const [ai, aj] = tileIJ(a), [bi, bj] = tileIJ(b); return Math.hypot(ai - ci, aj - cj) - Math.hypot(bi - ci, bj - cj) || (a < b ? -1 : 1); });
      if (need.length) loadTiles(need.slice(0, 12)).catch(() => {});
    },
    // barrio enorme (un distrito entero): no se carga entero ni se puede conquistar
    barrioGrande, zonasDeBarrio, barrioYaTuyo, _fusionarBarrios: fusionarBarriosRepetidos,
    albumDe, purgarCache, completado: () => completeChain,   // (cuando acabe la cola: Wikidata de las zonas pedidas ya ha llegado)
    // (los contornos que trae el archivo de «Ver en el ordenador»: así el álbum no tiene que pedirlos)
    prestarCiudades: (o) => { ciudadesPrestadas = true; for (const [k, v] of Object.entries(o || {})) { const ok = v && v.v === CITY_V && PM.ciudadValida(v); if (ok) cityInfo[PM.limpio(k)] = ok; } },
    _munDeZona: munDeZona, _munDePunto: munDePunto, _nameTile: nameTile,   // (pruebas)
    formaDe: fetchCityShape, conForma: (city) => !!(cityInfo[city] && cityInfo[city].polys),   // («Mi progreso»: el contorno de una ciudad sin pasear por ella)
    _graph: () => gnodes, _pool: () => pool, _lugar: lugar, _cartasDeAlbum: cartasDeAlbum, _classify: classify, _usoNoTuristico: L.usoNoTuristico, _revisar: (r) => { const f = L.revisarRegistro(r); if (f) Object.assign(r, f); return f; }, _conf: L.CONF, porque, _why: () => lastWhy, precargaCerca, _precarga: () => preData, _zonaPreparada: zonaPreparada, _reselect: () => selectLandmarks(), _barriosFijos: barriosFijos, _cargarCatalogo: cargarCatalogo, proteger: (fn) => { protegido = fn; }, _ingest: (els, keys) => { keys.forEach((k) => ensureTile(k)); ingest(els, new Set(keys)); }, _ingestTurnos: (els, keys) => { keys.forEach((k) => ensureTile(k)); return ingestPorTurnos(els, new Set(keys)); }, _measureCity: (c) => measureCityVT(c),   // (pruebas)
    isDemo: () => demoMode,
    setDemo: (v) => { demoMode = v; },
  };
  return api;
})();
