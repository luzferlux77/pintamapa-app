// PintaMapa — fusión de dos partidas sin perder nada (móvil ↔ nube, o dos móviles del mismo pintor).
// Lo pintado/capturado se une; los contadores se quedan con el máximo; los paseos se juntan por id.
(function (root) {
  // Ciudades: la clave es el nombre visible y s.ciudadId la liga a su Q de Wikidata. Cambiar la clave de una ciudad en toda
  // la partida (zonas, cartas, cromos y lo que va por ciudad)
  const POR_CIUDAD = ['cities', 'citiesWon', 'cityRank', 'albumes', 'countries', 'cityCards', 'ciudadId', 'portadas'];
  function renombrarCiudad(s, de, a) {
    for (const k of ['tileNames', 'landmarks', 'barrioCards']) for (const r of Object.values(s[k] || {})) if (r && r.city === de) r.city = a;
    for (const z of Object.values(s.zonaCiudades || {})) if (z && z[de]) { z[a] = (z[a] || 0) + z[de]; delete z[de]; }
    for (const k of POR_CIUDAD) { const o = s[k]; if (o && typeof o === 'object' && de in o) { if (!(a in o)) o[a] = o[de]; delete o[de]; } }
  }
  // La otra partida (b) con las claves de esta (a): la misma ciudad (mismo Q) con otra clave pasa a la de a; y una clave que en
  // cada partida es una ciudad distinta (San Fernando de Cádiz en un móvil, el de Bahamas en otro) se distingue con su región.
  // Antes se juntaban: lo de las dos ciudades acababa en una
  function igualarCiudades(a, b) {
    const ia = a.ciudadId || {}, ib = b.ciudadId || {}, porQ = {}, cambios = [], usadas = new Set(Object.keys(ia));
    for (const [k, v] of Object.entries(ia)) if (v && v.q) porQ[v.q] = k;
    for (const [k, v] of Object.entries(ib)) {
      if (!v) continue;
      if (v.q && porQ[v.q]) { if (porQ[v.q] !== k) cambios.push([k, porQ[v.q]]); continue; }
      const o = ia[k];
      if (o && (o.q && v.q ? o.q !== v.q : !!(o.r && v.r && o.r !== v.r))) {
        const base = v.n || k;
        let nk = `${base} (${v.r || v.q})`;
        for (let i = 2; usadas.has(nk) || (ib[nk] && nk !== k); i++) nk = `${base} (${i})`;
        usadas.add(nk); cambios.push([k, nk]);
      }
    }
    if (!cambios.length) return b;
    b = JSON.parse(JSON.stringify(b));   // (no se toca la partida que llegó)
    // (en dos pasos: una clave nueva puede ser la vieja de otra)
    cambios.forEach(([de], i) => renombrarCiudad(b, de, '\u0000' + i));
    cambios.forEach(([, nk], i) => renombrarCiudad(b, '\u0000' + i, nk));
    return b;
  }
  function merge(a, b) {
    if (!a && !b) return a;
    a = a || {}; b = b || {};   // también con una sola partida: así se aplican los filtros (p. ej. paseos < 2 min)
    b = igualarCiudades(a, b);
    const out = Object.assign({}, a, b);
    // (cada ciudad con su Q: si una partida lo sabe y la otra no, se queda el que lo sabe)
    out.ciudadId = Object.assign({}, a.ciudadId || {});
    for (const [k, v] of Object.entries(b.ciudadId || {})) { const o = out.ciudadId[k]; if (!o || (v && v.q && !o.q)) out.ciudadId[k] = v; }
    const union = (k) => { out[k] = Object.assign({}, a[k] || {}, b[k] || {}); };
    const unionMin = (k) => {
      out[k] = Object.assign({}, a[k] || {});
      for (const [id, v] of Object.entries(b[k] || {})) out[k][id] = out[k][id] ? Math.min(out[k][id], v) : v;
    };
    ['painted', 'tileNames', 'barrioNames', 'cardInfo', 'barrioCards', 'cityCards'].forEach(union);
    // fichas de carta: una vacía («no se encontró nada», p. ej. sin conexión) no pisa una buena; entre dos buenas, la de formato
    // más nuevo y luego la más reciente (informe de Gemini (2), 20-nov-2026)
    for (const [id, o] of Object.entries(a.cardInfo || {})) {
      const v = (b.cardInfo || {})[id];
      if (!o || !v || o === v) continue;
      const buena = (x) => x && typeof x === 'object' && !x.none;
      if (buena(o) && !buena(v)) out.cardInfo[id] = o;
      else if (buena(o) && buena(v)) out.cardInfo[id] = (o.v || 0) > (v.v || 0) || ((o.v || 0) === (v.v || 0) && (o.t || 0) > (v.t || 0)) ? o : v;
    }
    // fotos propias: por cada carta gana la foto MÁS RECIENTE (antes, siempre la del segundo: una copia vieja tapaba una nueva)
    out.cardPhotos = Object.assign({}, a.cardPhotos || {});
    // (una entrada vacía no borra una foto; y con la MISMA versión en las dos, se conserva la marca de «ya subida» de la que la
    // tenga: antes ganaba la segunda y, si era la local sin marca, la foto se volvía a subir o la nube perdía la marca —Gemini—)
    for (const [id, v] of Object.entries(b.cardPhotos || {})) {
      if (!v || typeof v !== 'object') continue;
      const o = out.cardPhotos[id];
      if (!o || typeof o !== 'object' || (v.t || 0) > (o.t || 0)) out.cardPhotos[id] = v;
      else if ((v.t || 0) === (o.t || 0)) { const up = Math.max(o.up || 0, v.up || 0); out.cardPhotos[id] = up ? Object.assign({}, v, { up }) : v; }
    }
    // portadas elegidas: la última elección de cada ciudad; y tu foto de portada, la más reciente (con su marca de «ya subida»)
    out.portadas = Object.assign({}, a.portadas || {});
    for (const [c, v] of Object.entries(b.portadas || {})) {
      const o = out.portadas[c];
      if (!v || typeof v !== 'object') continue;
      if (!o || typeof o !== 'object') { out.portadas[c] = v; continue; }
      const g = (v.t || 0) >= (o.t || 0) ? v : o, fo = o.foto, fv = v.foto;
      const f = !fo ? fv : !fv ? fo : (fv.t || 0) > (fo.t || 0) ? fv : (fv.t || 0) < (fo.t || 0) || fv.id !== fo.id ? fo : Object.assign({}, fv, Math.max(fo.up || 0, fv.up || 0) ? { up: Math.max(fo.up || 0, fv.up || 0) } : {});
      out.portadas[c] = Object.assign({}, g, f ? { foto: f } : {});
    }
    // país de cada ciudad: se juntan (antes se perdían los de una de las dos partidas)
    out.countries = Object.assign({}, a.countries || {});
    for (const [k, v] of Object.entries(b.countries || {})) { const o = out.countries[k]; if (!o || (v && v.cc && !o.cc)) out.countries[k] = v; }
    // longitud de calles de cada ciudad: gana la medida exacta (Overpass) a la aproximada (mapas vectoriales, src 'vt')
    out.cities = Object.assign({}, a.cities);
    for (const [k, v] of Object.entries(b.cities || {})) { const o = out.cities[k]; out.cities[k] = o && o.total && v && ((!o.src && v.src) || (o.area && !v.area)) ? o : v; }   // (area: medida con el contorno de la ciudad)
    out.setsDone = Object.assign({}, a.setsDone);
    for (const [k, v] of Object.entries(b.setsDone || {})) out.setsDone[k] = Math.max(out.setsDone[k] || 0, v);
    // (temporada: lo ganado se suma; la temporada en curso, la más reciente de las dos, abajo, cuando ya se sabe el total de puntos)
    for (const k of ['coloresTemporada', 'insignias']) if (a[k] || b[k]) { const m = new Map(); for (const x of [...(a[k] || []), ...(b[k] || [])]) if (x) m.set(x.c || x.id, x); out[k] = [...m.values()]; }
    if (a.punterosTemporada || b.punterosTemporada) out.punterosTemporada = [...new Set([...(a.punterosTemporada || []), ...(b.punterosTemporada || [])])];
    // (colecciones temáticas completadas: la primera vez que se completó, en cualquiera de los dos móviles)
    if (a.temasHechos || b.temasHechos) { out.temasHechos = Object.assign({}, a.temasHechos); for (const [k, v] of Object.entries(b.temasHechos || {})) if (typeof v === 'number') out.temasHechos[k] = out.temasHechos[k] ? Math.min(out.temasHechos[k], v) : v; }
    ['conquered', 'perfect', 'conqueredB', 'perfectB', 'citiesWon', 'achievements', 'albumes'].forEach(unionMin);
    out.xpBy = Object.assign({}, a.xpBy);
    for (const [k, v] of Object.entries(b.xpBy || {})) out.xpBy[k] = Math.max(out.xpBy[k] || 0, v);
    out.heat = Object.assign({}, a.heat);
    for (const [k, v] of Object.entries(b.heat || {})) out.heat[k] = Math.max(out.heat[k] || 0, v);
    // (el reparto de una celda entre ciudades: el de la partida que más tenga pintado en ella; es una proporción, y se rehace al cargarla)
    out.zonaCiudades = Object.assign({}, a.zonaCiudades);
    for (const [k, z] of Object.entries(b.zonaCiudades || {})) if (!out.zonaCiudades[k] || ((b.paintedByTile || {})[k] || 0) > ((a.paintedByTile || {})[k] || 0)) out.zonaCiudades[k] = z;
    out.paintedByTile = Object.assign({}, a.paintedByTile);
    for (const [k, v] of Object.entries(b.paintedByTile || {})) out.paintedByTile[k] = Math.max(out.paintedByTile[k] || 0, v);
    out.landmarks = Object.assign({}, a.landmarks);
    for (const [id, v] of Object.entries(b.landmarks || {})) {
      const o = out.landmarks[id];
      if (!v || typeof v !== 'object') continue;
      // (una carta brillante lo es para siempre: antes la otra partida, sin brillo, se lo quitaba; y sin fecha en una de las
      // dos, la fecha salía NaN —informe de Gemini (2), 20-nov-2026—)
      const tt = [o && o.t, v.t].filter((x) => Number.isFinite(x));
      out.landmarks[id] = o ? Object.assign({}, o, v, { t: tt.length ? Math.min(...tt) : o.t || v.t || 0, visits: Math.max(o.visits || 1, v.visits || 1),
        last: Math.max(o.last || 0, v.last || 0), pos: v.pos || o.pos }, o.shiny || v.shiny ? { shiny: 1 } : {}, o.must || v.must ? { must: 1 } : {}) : v;
    }
    // cartas quitadas o trasladadas a otro identificador (duplicados, lugares que ya no están): la copia de la otra partida
    // no las devuelve; si allí solo está la vieja, pasa al identificador nuevo
    // Informe de Codex (17-nov-2026): (1) con A→B y B→C, según el orden en que salieran, la carta acababa en B (que también
    // está retirado); ahora se sigue la cadena hasta el final, en cualquier orden, y si da la vuelta (A→B, B→A) no se mueve
    // nada (mejor una carta de más que perderla). (2) La ficha y la foto de la carta vieja volvían con la copia de la otra
    // partida: ahora pasan con ella al identificador nuevo (o se van, si la carta se quitó)
    out.lmGone = Object.assign({}, a.lmGone || {}, b.lmGone || {});
    const G = out.lmGone, tiene = (o, k) => Object.prototype.hasOwnProperty.call(o, k), finales = {};
    const destino = (id) => {   // identificador vigente, 1 si la carta se quitó, null si la cadena da la vuelta
      if (tiene(finales, id)) return finales[id];
      const visto = new Set([id]); let cur = id;
      while (tiene(G, cur) && G[cur] !== 1) { cur = G[cur]; if (visto.has(cur)) return (finales[id] = null); visto.add(cur); }
      return (finales[id] = tiene(G, cur) ? 1 : cur);
    };
    for (const old of Object.keys(G)) {
      const fin = destino(old);
      if (fin === null || fin === old) continue;
      const r = out.landmarks[old];
      if (r) {
        const k = fin !== 1 && out.landmarks[fin];
        const kt = k ? [k.t, r.t].filter((x) => Number.isFinite(x)) : [];
        if (fin !== 1) out.landmarks[fin] = k ? Object.assign({}, k, { t: kt.length ? Math.min(...kt) : 0, visits: Math.max(k.visits || 1, r.visits || 1), last: Math.max(k.last || 0, r.last || 0) }, k.shiny || r.shiny ? { shiny: 1 } : {}, k.must || r.must ? { must: 1 } : {}) : r;   // (y el brillo/must de cualquiera de las dos)
        delete out.landmarks[old];
      }
      for (const c of ['cardInfo', 'cardPhotos']) {
        if (!out[c] || !out[c][old]) continue;
        // (la foto, con up: 0: en la nube va con el identificador de la carta y hay que subirla con el nuevo, como en world.trasladar)
        if (fin !== 1 && !out[c][fin]) out[c][fin] = c === 'cardPhotos' ? Object.assign({}, out[c][old], { up: 0 }) : out[c][old];
        delete out[c][old];
      }
    }
    out.xp = Math.max(a.xp || 0, b.xp || 0);
    // Temporada en curso: cuenta lo GANADO en ella (lo máximo de los dos móviles), no el punto de partida más bajo. Un móvil recién
    // instalado empieza la suya con 0 puntos: al juntarse con la nube, «desde 0» convertía toda la partida en puntos de este mes y se
    // llevaba los 30 escalones de golpe (auditoría forense, 22-dic-2026)
    const temps = [a, b].filter((s) => s.temporada && s.temporada.id);
    if (temps.length) {
      const id = temps.map((s) => s.temporada.id).sort().pop(), suyas = temps.filter((s) => s.temporada.id === id);
      const ganado = Math.max(...suyas.map((s) => Math.max(0, (s.xp || 0) - (s.temporada.xp0 || 0))));
      out.temporada = { id, xp0: Math.max(0, out.xp - ganado), esc: Math.max(...suyas.map((s) => s.temporada.esc || 0)) };
    }
    out.stats = Object.assign({}, a.stats);
    for (const [k, v] of Object.entries(b.stats || {})) out.stats[k] = typeof v === 'number' ? Math.max(out.stats[k] || 0, v) : v;
    // (el último día jugado es el más reciente de los dos, no el de la segunda partida: si no, ese día contaba dos veces)
    if (a.stats && b.stats && a.stats.lastDay && (!b.stats.lastDay || a.stats.lastDay > b.stats.lastDay)) out.stats.lastDay = a.stats.lastDay;
    // (la racha y los escudos son los del último día jugado, no el máximo: si no, una racha rota o un escudo gastado resucitan al sincronizar)
    if (a.stats && b.stats) {
      const da = a.stats.lastDay || '', db = b.stats.lastDay || '';
      if (da !== db) {
        const win = da > db ? a : b;
        out.stats.streak = win.stats.streak || 0;
        if (win.stats.shields != null) out.stats.shields = win.stats.shields;
        else delete out.stats.shields;
      } else if (a.stats.shields != null && b.stats.shields != null) {
        const ca = !!(a.daily && a.daily.date === da && a.daily.chest), cb = !!(b.daily && b.daily.date === db && b.daily.chest);
        out.stats.shields = ca !== cb ? (ca ? a.stats.shields : b.stats.shields) : Math.min(a.stats.shields, b.stats.shields);
      }
    }
    // (capturas desde la última brillante: las del móvil que más ha capturado. Con el máximo, el contador que la brillante acababa de
    // poner a 0 resucitaba y la siguiente carta volvía a salir brillante segura —auditoría forense, 22-dic-2026—)
    if (a.stats && b.stats) {
      const ca = a.stats.captures || 0, cb = b.stats.captures || 0, sa = a.stats.sinBrillo || 0, sb = b.stats.sinBrillo || 0;
      out.stats.sinBrillo = ca === cb ? Math.min(sa, sb) : ca > cb ? sa : sb;
    }
    if (out.stats && out.stats.shields != null) out.stats.shields = Math.max(0, Math.min(2, Math.floor(out.stats.shields)));
    const walks = {};
    // el mismo paseo en dos versiones: la más completa (más tiempo; a igualdad, la más reciente)
    // (con el mismo tiempo: el de recorrido detallado antes que el simplificado, y repasado si lo está en cualquiera —Gemini—)
    const detalle = (w) => (w.slim ? 0 : 1e9) + ((w.track && w.track.length) || 0);
    [...(a.walks || []), ...(b.walks || [])].forEach((w) => {
      if (!w || typeof w !== 'object' || w.id == null) return;
      const o = walks[w.id], ew = w.elapsed || 0, eo = o ? o.elapsed || 0 : -1;
      if (!o || ew > eo) walks[w.id] = w;
      else if (ew === eo) {
        const g = (w.forense && !o.forense) ? w : (o.forense && !w.forense) ? o : (detalle(w) >= detalle(o) ? w : o);
        const extra = {};
        if ((o.rev || w.rev) && !g.rev) extra.rev = 1;
        if (!g.forense && (o.forense || w.forense)) extra.forense = o.forense || w.forense;
        if (!g.pausas && (o.pausas || w.pausas)) extra.pausas = o.pausas || w.pausas;
        walks[w.id] = Object.keys(extra).length ? Object.assign({}, g, extra) : g;
      }
    });
    out.walks = Object.values(walks).filter((w) => (w.elapsed || 0) >= 120000).sort((x, y) => x.start - y.start);   // < 2 min: no cuentan
    if (a.daily && (!b.daily || a.daily.date > b.daily.date)) out.daily = a.daily;   // (una partida sin misiones aún no borra las de la otra: se cobrarían dos veces)
    else if (a.daily && b.daily && a.daily.date === b.daily.date) {
      // el mismo día (las misiones del día son las mismas en todos los dispositivos): misión a misión, el mayor
      // progreso y hecha si lo está en cualquiera; el cofre, abierto si se abrió en alguno (sin premios dobles)
      const ma = a.daily.missions || [], mb = b.daily.missions || [];
      const chest = !!(a.daily.chest || b.daily.chest);
      const missions = mb.map((m, i) => { const o = ma[i]; return o && o.type === m.type && o.goal === m.goal ? Object.assign({}, m, { progress: Math.max(o.progress || 0, m.progress || 0), done: !!(o.done || m.done) }) : m; });
      out.daily = Object.assign({}, b.daily, { chest, chestReady: !chest && !!(a.daily.chestReady || b.daily.chestReady || (missions.length && missions.every((m) => m.done))), missions });
    }
    // tesoros del día: los del día más reciente; del mismo día, los de quien más haya abierto (y abiertos si lo están en cualquiera):
    // antes ganaba siempre la segunda partida y se podían volver a cobrar
    if (a.tesoros && b.tesoros && Array.isArray(a.tesoros.items) && Array.isArray(b.tesoros.items)) {
      const abre = (t) => t.items.filter((x) => x && x.ok).length;
      if (a.tesoros.date !== b.tesoros.date) out.tesoros = a.tesoros.date > b.tesoros.date ? a.tesoros : b.tesoros;
      else {
        const g = abre(a.tesoros) > abre(b.tesoros) ? a.tesoros : b.tesoros, o = g === a.tesoros ? b.tesoros : a.tesoros;
        const igual = (x, y) => x && y && Array.isArray(x.pos) && Array.isArray(y.pos) && x.pos[0] === y.pos[0] && x.pos[1] === y.pos[1];
        out.tesoros = Object.assign({}, g, { items: g.items.map((x) => (x && !x.ok && o.items.some((y) => y && y.ok && igual(x, y)) ? Object.assign({}, x, { ok: 1 }) : x)) });
      }
    } else if (a.tesoros && !b.tesoros) out.tesoros = a.tesoros;
    if (a.boostHasta || b.boostHasta) out.boostHasta = Math.max(a.boostHasta || 0, b.boostHasta || 0);   // (la pintura ×2 ganada en un móvil no la borra el otro)
    // la guía del primer paseo, una vez cerrada, no vuelve desde la otra partida (la nube guardaba el paso en el que ibas)
    if (out.guia && [a, b].some((s) => !s.guia && (s.xp || s.bienvenida))) delete out.guia;
    // foto de perfil: la más reciente (también si la quitaste)
    const newer = (a.avatarT || 0) > (b.avatarT || 0) ? a : b;
    if (newer.avatarT) { out.avatarT = newer.avatarT; if (newer.avatar) out.avatar = newer.avatar; else delete out.avatar; }
    out.barrioRank = Object.assign({}, a.barrioRank);
    for (const [k, v] of Object.entries(b.barrioRank || {})) out.barrioRank[k] = Math.max(out.barrioRank[k] ?? -1, v);
    out.cityRank = Object.assign({}, a.cityRank);
    for (const [k, v] of Object.entries(b.cityRank || {})) out.cityRank[k] = Math.max(out.cityRank[k] ?? -1, v);
    delete out.pet; delete out.bones; delete out.mystery; delete out.cansTaken; if (out.stats) delete out.stats.cans;   // funciones retiradas: no se guardan ni vuelven de la nube
    out.barrioRankT = {};
    for (const src of [a.barrioRankT, b.barrioRankT]) {
      if (!src || typeof src !== 'object') continue;
      for (const [k, v] of Object.entries(src)) {
        if (!v || typeof v !== 'object') continue;
        const dst = out.barrioRankT[k] || (out.barrioRankT[k] = {});
        for (const [rk, t] of Object.entries(v)) {
          if (typeof t === 'number' && isFinite(t) && t > 0) dst[rk] = dst[rk] ? Math.min(dst[rk], t) : t;
        }
      }
    }
    delete out.avoid; delete out.avoidRemoved;   // (las «zonas a evitar» ya no existen: ni se guardan ni vuelven de la nube)
    return out;
  }
  merge.renombrarCiudad = renombrarCiudad;
  if (typeof module !== 'undefined' && module.exports) module.exports = merge;
  else { root.PM = root.PM || {}; root.PM.merge = merge; }
})(typeof window !== 'undefined' ? window : globalThis);
