// PintaMapa — estado del jugador, puntuación, niveles, misiones y logros
// Dos perfiles separados: 'real' (GPS del móvil, tu cuenta, se sincroniza con el PC)
// y 'prueba' (simulación con teclado/joystick, nunca se mezcla con el real).
PM.isNative = !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
PM.profile = PM.isNative ? 'real' : 'prueba';   // en el móvil solo existe la partida real; en el PC se juega siempre en prueba

// Pintor (jugador) de este dispositivo: se pide el nombre al empezar. Cada nombre tiene su propia partida,
// así queda preparada la separación de perfiles (varias personas en el mismo móvil o PC).
// identificador del pintor (claves de su partida y de su nube). Con letras latinas, el de siempre (no puede cambiar: es
// donde est\u00e1 tu partida). Un nombre en otro alfabeto (\u0418\u0432\u0430\u043d, \u0645\u062d\u0645\u062f, \u674e\u660e) se quedaba vac\u00edo y no dejaba entrar: entonces se
// hace con los c\u00f3digos de sus letras (\u00abu\u00bb + base 36), siempre igual para el mismo nombre
PM.slug = (n) => {
  const s = String(n || '').trim().toLowerCase();
  const lat = s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9_-]/g, '').slice(0, 30);
  if (lat.length >= 2) return lat;
  const otras = [...s.normalize('NFC')].filter((c) => /[\p{L}\p{N}]/u.test(c));
  return otras.length >= 2 ? ('u' + otras.map((c) => c.codePointAt(0).toString(36)).join('')).slice(0, 30) : lat;
};
PM.player = (function () {
  try { const p = JSON.parse(localStorage.getItem('pintamapa_player') || 'null'); return p && p.slug ? Object.assign(p, { name: PM.limpio(p.name || p.slug) }) : null; } catch (e) { return null; }
})();
// Lista de pintores de este dispositivo (botones de la pantalla de inicio)
PM.players = function () {
  let list = [];
  try { list = JSON.parse(localStorage.getItem('pintamapa_players') || '[]'); } catch (e) {}
  list = (Array.isArray(list) ? list : []).filter((x) => x && x.slug).map((x) => Object.assign({}, x, { name: PM.limpio(x.name || x.slug) }));
  if (PM.player && !list.some((x) => x.slug === PM.player.slug)) list.push({ name: PM.player.name, slug: PM.player.slug, last: Date.now() });
  return list.sort((a, b) => (b.last || 0) - (a.last || 0));
};
PM.setPlayer = function (name) {
  const p = { name: PM.limpio(String(name)).trim().slice(0, 24), slug: PM.slug(name) };
  const list = PM.players().filter((x) => x.slug !== p.slug);
  list.push({ name: p.name, slug: p.slug, last: Date.now() });
  try {
    localStorage.setItem('pintamapa_players', JSON.stringify(list));
    localStorage.setItem('pintamapa_player', JSON.stringify(p));
    sessionStorage.setItem('pintamapa_autostart', '1');
  } catch (e) {}
  location.reload();
};

// El diagnóstico de un paseo —avisos, diario del GPS por minutos, eventos del motor GPS— solo sirve los primeros días (para
// analizar un paseo con problemas): en los paseos antiguos se quita, y sus contadores —w.forense, w.forense.motor.sinGps…— se
// quedan. Un paseo largo con problemas de GPS llevaba unos 50 KB de diagnóstico que nunca se recortaba, en una partida que vive
// en localStorage y se sube entera a la nube (auditoría v0.9.29, DATA-03)
PM.sinDiagnostico = function (w) {
  let q = false;
  if (!w) return q;
  for (const k of ['diario', 'avisos', 'bPint', 'xp0']) if (w[k]) { delete w[k]; q = true; }
  if (w.forense && w.forense.motor && w.forense.motor.eventos) { delete w.forense.motor.eventos; q = true; }
  return q;
};

PM.state = (function () {
  const LEGACY_KEY = 'pintamapa_save_' + PM.profile;
  const KEY = PM.player ? 'pintamapa_save_' + PM.player.slug + '_' + PM.profile : LEGACY_KEY;
  // la partida guardada antes de existir los nombres pasa al primer pintor que se registre
  try {
    if (KEY !== LEGACY_KEY && !localStorage.getItem(KEY) && localStorage.getItem(LEGACY_KEY)) {
      localStorage.setItem(KEY, localStorage.getItem(LEGACY_KEY));
      localStorage.removeItem(LEGACY_KEY);
    }
  } catch (e) {}
  const fresh = () => ({
    version: 1,
    xp: 0,
    color: '#2563eb',
    painted: {},        // pieceId -> 1
    heat: {},           // pieceId -> veces que has vuelto a pasar (el trazo se intensifica: "tu ruta habitual")
    paintedByTile: {},  // tileKey -> metros pintados
    zonaCiudades: {},   // tileKey -> { ciudad: metros } solo en las celdas que cruzan un límite municipal
    landmarks: {},      // id -> {t, name, kind, emoji, rarity, visits, last}
    conquered: {},      // (antiguo, por cuadrícula)
    conqueredB: {},     // barrio real -> fecha de conquista
    perfectB: {},       // barrio real -> fecha (100 %)
    barrioNames: {},    // barrio real -> nombre
    perfect: {},        // tileKey -> fecha (100 %)
    citiesWon: {},      // ciudad -> fecha
    cities: {},         // ciudad -> {total}
    ciudadId: {},       // ciudad -> {q: Wikidata, n: nombre, r: región} (dos ciudades con el mismo nombre no se mezclan)
    tileNames: {},
    achievements: {},
    cardInfo: {},       // cromos: foto/texto de Wikipedia por monumento
    cardPhotos: {},     // cromos con foto propia (la imagen está en el móvil)
    portadas: {},       // portada elegida de cada álbum: ciudad -> {t, uso: 'auto'|'lm'|'foto', lm, foto: {id, t, up}} (la imagen, con las de los cromos)
    barrioCards: {},    // cromos de barrio: silueta de sus calles pintadas
    cityCards: {},      // cromos de ciudad (70 %)
    setsDone: {},       // colecciones temáticas: nivel conseguido (1 bronce, 2 plata, 3 oro)
    stats: { paintedM: 0, walkedM: 0, bestCombo: 0, captures: 0, days: 0, streak: 0, lastDay: null, churches: 0 },
    daily: null,
    lastPos: null,
    walks: [],          // historial de paseos: {id, start, elapsed, st, track:[[lat,lon],...]}
    pendingGeo: {},     // geometría de tramos pintados aún no enviada al PC (perfil real)
    syncedAt: 0,
    session: null,
  });

  // un apartado que no sea lo que debe (null, un número…, de una copia dañada) rompería el juego al primer paso: vuelve a estar vacío
  function sana(d) {
    const f = fresh();
    for (const k of Object.keys(f)) {
      const v = f[k];
      if (!v || typeof v !== 'object') continue;
      const ok = Array.isArray(v) ? Array.isArray(d[k]) : d[k] && typeof d[k] === 'object' && !Array.isArray(d[k]);
      if (!ok) d[k] = v;
    }
    if (!(typeof d.xp === 'number' && isFinite(d.xp))) d.xp = 0;
    return d;
  }
  let data, rota = false, crudo = null, bloqueada = false;
  try { crudo = localStorage.getItem(KEY); } catch (e) {}
  // partida ilegible: se aparta ANTES de que el guardado automático la pise con una vacía (y se avisa al entrar). Con su
  // propia copia: si ya había otra apartada, no se pisa. Si no cabe, primero se hace sitio con lo que se puede volver a pedir;
  // y si aun así no se puede apartar, la partida queda bloqueada: no se escribe NADA encima hasta conseguirlo
  function apartar() {
    const k = KEY + '_rota', poner = () => { const prev = localStorage.getItem(k); if (prev !== crudo) localStorage.setItem(prev == null ? k : k + '_' + Date.now(), crudo); };
    try { poner(); return true; } catch (e) {
      try { localStorage.removeItem('pintamapa_cityinfo'); poner(); return true; } catch (e2) { return false; }
    }
  }
  try {
    const leido = JSON.parse(crudo || '{}');
    if (!leido || typeof leido !== 'object' || Array.isArray(leido)) throw new Error('no es una partida');
    data = sana(Object.assign(fresh(), leido));
    data.stats = Object.assign(fresh().stats, data.stats);
    delete data.cansTaken; delete data.stats.cans;   // (los botes de pintura ya no existen; los puntos que dieron se quedan)
    PM.limpiarPartida(data);   // (antes que nada que mire dentro: un paseo null bloqueaba la app al abrir)
    data.walks = data.walks.filter((w) => (w.elapsed || 0) >= 120000);   // paseos de < 2 min: fuera del historial
  } catch (e) {
    data = fresh(); rota = true;
    bloqueada = !apartar();
  }

  // Guardado: convertir la partida entera a texto y escribirla en disco cuesta (con muchas calles y paseos, varios MB).
  // Con la pantalla encendida se guarda a los 2 s (o a los 8 s si la partida es grande y tarda); con la pantalla apagada,
  // cada 20 s. Al apagar la pantalla o cerrar la app se guarda en el acto: no se pierde nada.
  let dirty = false, lastSave = 0, saveCost = 0, failing = false, failT = 0, sitioHecho = false;
  function save() { dirty = true; }
  // Red de seguridad: la partida cabe en unos 5 MB y, aunque los paseos de más de un mes ya se simplifican (compressOldWalks),
  // tras años de paseos no se podría guardar NADA. Al acercarse al límite, los más antiguos se simplifican más (a 8 m). Los 20 últimos no
  const CASI_LLENO = 4000000;
  function aligerar() {
    const viejos = (data.walks || []).slice(0, -20).filter((w) => !w.fino && w.track && w.track.length > 40).slice(0, 20);
    for (const w of viejos) { w.mov = PM.movingMs(w); w.dist = w.dist || (w.st && w.st.walked) || 0; w.track = PM.simplifyTrack(w.track, 8); w.slim = w.fino = 1; }
    let diag = false;
    for (const w of (data.walks || []).slice(0, -20)) diag = PM.sinDiagnostico(w) || diag;
    return viejos.length > 0 || diag;
  }
  const aviso = (n, d) => { try { window.dispatchEvent(new CustomEvent(n, { detail: d })); } catch (e) { /* sin pantalla */ } };
  // Escribe la partida. Solo se da por guardada si la escritura sale bien: si falla (móvil sin espacio…), sigue
  // pendiente, se reintenta y se avisa en pantalla (evento 'pm-save-error', como mucho una vez por minuto).
  function write() {
    lastSave = Date.now();
    if (bloqueada && !(bloqueada = !apartar())) aviso('pm-rota-apartada');
    if (bloqueada) {   // (la partida ilegible no se ha podido apartar: no se pisa)
      dirty = true;
      if (!failing || Date.now() - failT > 60000) { failT = Date.now(); aviso('pm-save-error', 'rota'); }
      failing = true;
      return false;
    }
    try {
      let txt = JSON.stringify(data);
      if (txt.length > CASI_LLENO && aligerar()) txt = JSON.stringify(data);
      localStorage.setItem(KEY, txt);
      dirty = false;
      if (failing) { failing = false; aviso('pm-save-ok'); }
      return true;
    } catch (e) {
      console.warn('No se pudo guardar', e);
      // sin sitio: tu partida va antes que lo que se puede volver a pedir (contornos de ciudades) y que el detalle de paseos antiguos
      if (!sitioHecho) { sitioHecho = true; try { localStorage.removeItem('pintamapa_cityinfo'); } catch (e2) {} aligerar(); return write(); }
      // (y si no bastó, se siguen simplificando paseos antiguos de 20 en 20 mientras quede alguno: antes solo se intentaba
      // una vez por sesión y, si no cabía, ya no se guardaba nada hasta reabrir la app —informe de Gemini, 20-nov-2026—)
      if (aligerar()) return write();
      dirty = true;
      if (!failing || Date.now() - failT > 60000) { failT = Date.now(); aviso('pm-save-error', String(e && e.name || e)); }
      failing = true;
      return false;
    }
  }
  function writeNow() {
    const t0 = performance.now();
    write();
    saveCost = saveCost * 0.7 + (performance.now() - t0) * 0.3;
  }
  setInterval(() => {
    if (!dirty || wiping) return;
    const wait = document.hidden ? 20000 : saveCost > 25 ? 8000 : 2000;
    if (Date.now() - lastSave >= wait) writeNow();
  }, 2000);
  let wiping = false;
  const flush = () => (wiping ? true : write());
  window.addEventListener('beforeunload', flush);
  window.addEventListener('pagehide', flush);
  document.addEventListener('visibilitychange', () => { if (document.hidden) flush(); }); // Android puede matar la app oculta

  function reset() { wiping = true; localStorage.removeItem(KEY); location.reload(); }

  function replace(d) { data = sana(Object.assign(fresh(), d)); data.stats = Object.assign(fresh().stats, data.stats); PM.limpiarPartida(data); save(); }

  return { get data() { return data; }, rota, get bloqueada() { return bloqueada; }, save, reset, replace, flush, _aligerar: aligerar };
})();

PM.game = (function () {
  const S = () => PM.state.data;
  const listeners = [];
  const emit = (ev, d) => listeners.forEach((fn) => fn(ev, d));

  // ---------------- Niveles ----------------
  // del 1 al 99 y luego 100 de cada estrato: Aprendiz, Oficial, Experto, Maestro, Gran maestro y Virtuoso (ver PM.levelInfo en util.js)
  function level() { return PM.levelInfo(S().xp).level; }
  function levelProgress() { return PM.levelInfo(S().xp); }

  const COLORS = [
    { c: '#2563eb', name: 'Azul', lvl: 1 },
    { c: '#16a34a', name: 'Verde', lvl: 1 },
    { c: '#e4572e', name: 'Teja', lvl: 1 },
    { c: '#334155', name: 'Grafito', lvl: 1 },
    { c: '#ff2e88', name: 'Rosa neón', lvl: 1 },
    { c: '#22d3ee', name: 'Cian eléctrico', lvl: 1 },
    { c: '#a3e635', name: 'Lima ácida', lvl: 2 },
    { c: '#ff8a00', name: 'Naranja fuego', lvl: 3 },
    { c: '#a855f7', name: 'Violeta galaxia', lvl: 5 },
    { c: '#ef4444', name: 'Rojo tomate', lvl: 7 },
    { c: '#facc15', name: 'Oro puro', lvl: 10 },
    { c: '#f5f5f5', name: 'Blanco fantasma', lvl: 15 },
    { c: '#06b6d4', name: 'Turquesa océano', lvl: 20 },
    { c: '#fb7185', name: 'Coral atardecer', lvl: 30 },
    { c: '#10b981', name: 'Esmeralda neón', lvl: 45 },
    { c: '#6366f1', name: 'Índigo real', lvl: 60 },
    { c: '#f59e0b', name: 'Ámbar solar', lvl: 80 },
    { c: '#e11d48', name: 'Rubí Master', lvl: 100 },
  ];
  const POINTERS = [
    { ic: '🖌️', name: 'Pincel clásico', lvl: 1 },
    { ic: '🧭', name: 'Brújula', lvl: 10 },
    { ic: '⚡', name: 'Rayo', lvl: 25 },
    { ic: '🚀', name: 'Cohete', lvl: 40 },
    { ic: '🌟', name: 'Estrella', lvl: 60 },
    { ic: '👑', name: 'Corona', lvl: 100 },
  ];
  function currentPointer() {
    const p = S().pointer, ok = POINTERS.find((x) => x.ic === p && level() >= x.lvl);
    if (!ok && p && (S().punterosTemporada || []).includes(p)) return p;   // (icono ganado en una temporada)
    return ok ? ok.ic : '🖌️';
  }

  function addXP(n, reason) {
    const before = level();
    S().xp += Math.round(n);
    const by = S().xpBy || (S().xpBy = {});   // de dónde vienen tus puntos (para explicar tu nivel)
    by[reason || 'otros'] = (by[reason || 'otros'] || 0) + Math.round(n);
    const after = level();
    PM.state.save();
    emit('xp', { n, reason });
    if (after > before) {
      emit('levelup', { level: after, from: before, colors: COLORS.filter((c) => c.lvl > before && c.lvl <= after) });
    }
  }

  // ---------------- Combo y potenciadores ----------------
  let combo = 0, lastPaintT = 0;
  // en calma: lo que se pinta de golpe sin andarlo en ese momento (un recorrido importado) no hace combo ni bate el récord de
  // combo: cientos de calles seguidas daban ×3 y un récord imposible (informe de Gemini, 20-nov-2026)
  let calma = false;
  function enCalma(fn) { const antes = calma; calma = true; try { return fn(); } finally { calma = antes; } }
  function comboMult() { return Math.min(3, 1 + Math.floor(combo / 10) * 0.25); }
  function tickCombo(now) {
    if (combo && now - lastPaintT > 12000) { combo = 0; emit('combo', { combo }); }
  }
  function comboLeftMs(now = Date.now()) {
    return combo && lastPaintT ? Math.max(0, 12000 - (now - lastPaintT)) : 0;
  }

  // ---------------- Pintar ----------------
  function paintPiece(piece, nearLandmark) {
    const s = S();
    if (s.painted[piece.id]) return 0;
    s.painted[piece.id] = 1;
    lastPass[piece.id] = Date.now();
    if (!calma) markActiveDay();
    if (PM.profile === 'real' && PM.cloud && PM.cloud.allowed()) s.pendingGeo[piece.id] = piece.pts.map((q) => [+q[0].toFixed(6), +q[1].toFixed(6)]);   // (solo para subirlo a la nube)
    if (piece.trail) s.stats.trailM = (s.stats.trailM || 0) + piece.len;
    if (!piece.trail) { apuntaCiudad(piece); s.paintedByTile[piece.tile] = (s.paintedByTile[piece.tile] || 0) + piece.len; }   // senderos: no cuentan para el %
    s.stats.paintedM += piece.len;
    const now = Date.now();
    if (!calma) { combo++; lastPaintT = now; if (combo > s.stats.bestCombo) s.stats.bestCombo = combo; }
    let pts = 10 * (calma ? 1 : comboMult());
    if (nearLandmark) pts *= 2;           // aura de monumento
    if (!calma && s.boostHasta && now < s.boostHasta) pts *= 2;   // premio de un tesoro: pintura ×2 un rato (main.js, tesoros del día)
    addXP(pts, 'paint');
    if (!calma) {
      progressMission('paint', piece.len);
      progressMission('combo', combo, true);
      const hour = new Date().getHours();
      if (hour < 8) unlock('madrugador');
      if (hour >= 22) unlock('noctambulo');
    }
    emit('painted', { piece, pts, combo, mult: comboMult(), aura: !!nearLandmark });
    checkTile(piece.tile);
    if (piece.barrio) checkBarrio(piece.barrio);
    checkPaintAchievements();
    return pts;
  }

  // La otra mitad de la calle que pintas (la otra calzada, la acera de enfrente: world.gemelasDe). Cuenta como pintada —metros, % del
  // barrio y de la ciudad, la nube— pero sin puntos ni combo: has andado la calle una vez, no dos
  // (de: el tramo por el que vas. Si acabas de pasar por él, también por su otra mitad: si no, al tocarla la lectura siguiente contaba
  // como «otra pasada» —y para la misión de repasar— segundos después de pintarla)
  function pintarGemela(piece, de) {
    const s = S();
    if (!piece || s.painted[piece.id] || piece.trail) return false;
    s.painted[piece.id] = 1;
    if (de && lastPass[de.id]) lastPass[piece.id] = lastPass[de.id];
    if (PM.profile === 'real' && PM.cloud && PM.cloud.allowed()) s.pendingGeo[piece.id] = piece.pts.map((q) => [+q[0].toFixed(6), +q[1].toFixed(6)]);
    apuntaCiudad(piece); s.paintedByTile[piece.tile] = (s.paintedByTile[piece.tile] || 0) + piece.len;
    s.stats.paintedM += piece.len;
    emit('painted', { piece, pts: 0, combo, mult: comboMult(), aura: false, gemela: true });
    checkTile(piece.tile);
    if (piece.barrio) checkBarrio(piece.barrio);
    // (se guarda y cuenta para los logros de km como cualquier calle pintada: al completar zonas que acaban de cargar no
    // hay otra cosa que lo guarde —informe de Gemini, 20-nov-2026—)
    PM.state.save(); checkPaintAchievements();
    return true;
  }

  // Volver a pasar por una calle ya pintada: cuenta como "otra pasada" si hace más de 30 min de la anterior
  const lastPass = {};
  function repass(piece) {
    const s = S(), now = Date.now();
    if (!s.painted[piece.id] || now - (lastPass[piece.id] || 0) < 1800000) return;
    lastPass[piece.id] = now;
    if (!s.heat) s.heat = {};
    const n = Math.min(20, (s.heat[piece.id] || 1) + 1);
    s.heat[piece.id] = n;
    if (!calma) progressMission('repass', 1);
    PM.state.save();
    emit('repass', { piece, n });
  }

  function tileProgress(key) {
    const t = PM.world.tiles[key];
    if (!t || !t.total) return 0;
    return Math.min(1, (S().paintedByTile[key] || 0) / t.total);
  }

  // la cuadrícula ya solo sirve para la ciudad; las conquistas son por barrio real
  function checkTile(key) {
    const t = PM.world.tiles[key];
    if (t && t.city) checkCity(t.city);
    for (const c in (S().zonaCiudades || {})[key] || {}) if (!t || c !== t.city) checkCity(c);
  }

  // Los metros de una celda de 1 km son de la ciudad que le da nombre… salvo si la cruza un límite municipal: ahí, cada calle cuenta para
  // la suya (el contorno). Antes, lo pintado en el borde de Esplugues sumaba en el % de Cornellà y Esplugues salía con 0,00 % (23-dic-2026)
  const ciudadDe = (pc) => (PM.world.cityAt && pc.pts && pc.pts.length ? PM.world.cityAt(pc.pts[pc.pts.length >> 1]) : null);
  const ciudadCelda = (k) => { const t = PM.world.tiles[k], n = (S().tileNames || {})[k]; return (t && t.city) || (n && n.city) || null; };
  function apuntaCiudad(pc) {   // (antes de sumar la calle a su celda)
    const s = S(), zc = s.zonaCiudades || (s.zonaCiudades = {}), k = pc.tile, tc = ciudadCelda(k), c = ciudadDe(pc) || tc, antes = s.paintedByTile[k] || 0;
    if (!c || !tc || (!zc[k] && c === tc)) return;
    const z = zc[k] || (zc[k] = antes > 0 ? { [tc]: antes } : {});
    z[c] = (z[c] || 0) + pc.len;
  }
  function repartirZona(key) {   // (con sus calles delante; si aún no han llegado los contornos y todo sale de la misma, se deja lo que hubiera)
    const s = S(), t = PM.world.tiles[key], tc = ciudadCelda(key), z = {};
    if (!t || !t.pieces || !tc) return;
    for (const pc of t.pieces) if (!pc.trail && s.painted[pc.id]) { const c = ciudadDe(pc) || tc; z[c] = (z[c] || 0) + pc.len; }
    if (Object.keys(z).some((c) => c !== tc)) (s.zonaCiudades || (s.zonaCiudades = {}))[key] = z;
    // (todas caen en contornos conocidos y son de la misma: el reparto de antes, hecho con contornos aproximados, sobra)
    else if (s.zonaCiudades && s.zonaCiudades[key] && PM.world.formaEn && Object.keys(z).length && t.loaded && t.pieces.every((pc) => pc.trail || !s.painted[pc.id] || PM.world.formaEn(pc.pts[pc.pts.length >> 1]))) delete s.zonaCiudades[key];
  }
  // al llegar el contorno exacto de un municipio: lo pintado en las celdas cargadas se reparte otra vez
  function repartirCargadas() {
    const s = S();
    let n = 0;
    for (const k in PM.world.tiles) { const t = PM.world.tiles[k]; if (!t.loaded || !(s.paintedByTile[k] > 0)) continue; const a = JSON.stringify((s.zonaCiudades || {})[k]); repartirZona(k); if (JSON.stringify((s.zonaCiudades || {})[k]) !== a) { n++; checkTile(k); } }
    if (n) PM.state.save();
    return n;
  }
  // los metros pintados en una celda que son de esa ciudad (el reparto es una proporción: el total manda)
  function metrosDe(k, city) {
    const s = S(), m = s.paintedByTile[k] || 0, z = (s.zonaCiudades || {})[k];
    if (!z) return ciudadCelda(k) === city ? m : 0;
    let suma = 0; for (const c in z) suma += z[c];
    return suma > 0 ? m * (z[city] || 0) / suma : 0;
  }

  // ---------------- Barrios reales ----------------
  function barrioProgress(id) {
    const B = PM.world.barrios[id];
    if (!B || !B.total) return 0;
    const s = S();
    let m = 0;
    for (const pc of B.pieces) if (!pc.trail && s.painted[pc.id]) m += pc.len;
    return Math.min(1, m / B.total);
  }
  // Todos los barrios cargados con algo pintado (22-dic-2026): un barrio solo se miraba al pintar una calle suya. Si llegabas al 60 % con
  // alguna de sus zonas sin cargar (o su contorno sin llegar), no se conquistaba al completarse: salía «63 %» sin conquistar hasta
  // pintar otra calle allí. Devuelve los ids de los que están enteros y son tuyos (para mirar su rango)
  function revisarBarrios() {
    const s = S(), tuyos = [];
    for (const [id, B] of Object.entries(PM.world.barrios)) {
      if (!B.pieces.some((pc) => !pc.trail && s.painted[pc.id]) || !PM.world.barrioComplete(id)) continue;
      checkBarrio(id);
      if (s.conqueredB[id]) tuyos.push(id);
    }
    return tuyos;
  }
  // Los metros pintados de una zona, contados otra vez con sus calles delante: solo suben. Al juntar dos móviles se quedaba el mayor de
  // los dos números aunque cada uno hubiera pintado calles distintas, y el % de la ciudad salía corto (22-dic-2026)
  function recontarZona(key) {
    const s = S(), t = PM.world.tiles[key];
    if (!t || !t.loaded || !t.pieces) return 0;
    repartirZona(key);
    let m = 0;
    for (const pc of t.pieces) if (!pc.trail && s.painted[pc.id]) m += pc.len;
    const antes = s.paintedByTile[key] || 0;
    if (m <= antes + 1) return 0;
    s.paintedByTile[key] = m;
    checkTile(key);
    return m - antes;
  }
  function checkBarrio(id) {
    const B = PM.world.barrios[id];
    if (!B || B.total < 150 || !PM.world.barrioComplete(id)) return;   // incompleto o sin apenas calles: no cuenta
    const p = barrioProgress(id);
    const s = S();
    // (¿lo tenías ya con otro identificador —por su punto en el mapa, antes de llegar su contorno—? Pasa a este, con su fecha y su
    // rango, sin volver a dar los puntos)
    if (p >= PM.CONQ.barrio && !s.conqueredB[id] && PM.world.barrioYaTuyo && PM.world.barrioYaTuyo(s, id)) PM.state.save();
    if (p >= PM.CONQ.barrio && !s.conqueredB[id]) {
      s.conqueredB[id] = Date.now();
      s.barrioNames[id] = B.name;
      // cromo del barrio: silueta de las calles pintadas (muestra de hasta 500 tramos)
      const painted = B.pieces.filter((pc) => s.painted[pc.id]);
      const step = Math.max(1, Math.ceil(painted.length / 500));
      s.barrioCards[id] = { name: B.name, city: PM.world.cityAt(B.pos), t: Date.now(), color: s.color,
        lines: painted.filter((_, i) => i % step === 0).map((pc) => pc.pts.map((q) => [+q[0].toFixed(5), +q[1].toFixed(5)])) };
      addXP(2000, 'conquest');
      progressMission('conquer', 1);
      unlock('conquistador');
      if (Object.keys(s.conqueredB).length >= 5) unlock('senor_barrios');
      emit('conquered', { key: id, name: B.name });
    }
    if (p >= 0.995 && !s.perfectB[id]) {
      s.perfectB[id] = Date.now();
      addXP(1000, 'perfect');
      unlock('perfeccionista');
      emit('perfect', { key: id, name: B.name });
    }
  }

  // ---------------- Ciudad ----------------
  function cityProgress(city) {
    const s = S();
    let painted = 0, loadedTotal = 0;
    // lo pintado: TODAS las zonas de esta ciudad, estén o no en memoria (antes, con alguna cargada solo contaban esas
    // y el porcentaje subía o bajaba según lo que hubiera cargado)
    const keys = new Set();
    for (const k in PM.world.tiles) {
      const t = PM.world.tiles[k];
      if (t.city !== city) continue;
      keys.add(k);
      loadedTotal += t.total;
    }
    for (const k in s.tileNames) if (s.tileNames[k] && s.tileNames[k].city === city) keys.add(k);
    for (const k in s.zonaCiudades || {}) if (s.zonaCiudades[k] && s.zonaCiudades[k][city]) keys.add(k);
    for (const k of keys) painted += metrosDe(k, city);
    // (las «zonas a evitar» se retiraron: antes, si quedaba alguna guardada, aquí se recorrían TODOS los tramos
    // cargados por cada calle pintada)
    const real = s.cities[city] && s.cities[city].total;
    const total = real || loadedTotal;
    return { painted, total, real: !!real, pct: total ? Math.min(1, painted / total) : 0 };
  }

  function checkCity(city) {
    const s = S();
    const cp = cityProgress(city);
    if (cp.real && cp.pct >= PM.CONQ.city && !s.citiesWon[city]) {
      s.citiesWon[city] = Date.now();
      s.cityCards[city] = { t: Date.now() };
      (s.cityRank = s.cityRank || {})[city] = 0;
      addXP(25000, 'city');
      unlock('rey_ciudad');
      emit('cityWon', { city });
    }
    // rangos de ciudad: plata al 80 %, oro al 90 %
    if (cp.real && s.citiesWon[city]) {
      const want = PM.rankFor('city', cp.pct), cur = (s.cityRank || {})[city] == null ? 0 : s.cityRank[city];
      if (want > cur) {
        (s.cityRank = s.cityRank || {})[city] = want;
        for (let i = cur + 1; i <= want; i++) addXP(i === 1 ? 10000 : 15000, 'rank');   // (si se salta la plata, sus puntos también)
        emit('cityRank', { city, rank: want, pts: (cur < 1 ? 10000 : 0) + (want === 2 ? 15000 : 0) });
      }
    }
  }

  // ---------------- Monumentos ----------------
  const REVISIT_MS = 20 * 60 * 60 * 1000;   // "vuelve cada día": a partir de 20 h de la última visita
  const BRILLO_MAX = 40;
  function visitLandmark(lm, at) {
    const s = S();
    const rec = s.landmarks[lm.id];
    const now = Number.isFinite(at) ? at : Date.now();
    if (!rec) {
      // se guarda la posición: el monumento conquistado se dibuja para siempre, aunque esa zona no esté cargada
      s.landmarks[lm.id] = { t: now, last: now, visits: 1, name: lm.name, kind: lm.kind, emoji: lm.emoji, rarity: lm.rarity, nivel: lm.nivel || 1, ...(lm.cat ? { cat: 1 } : {}),
        pos: [+lm.pos[0].toFixed(6), +lm.pos[1].toFixed(6)], wiki: lm.wiki || null, wd: lm.wd || null,
        ...(lm.texto ? { texto: lm.texto, fuente: lm.fuente } : {}),   // (lugar añadido a mano: su texto va con la carta, sin artículo donde buscarlo)
        her: lm.her || 0, anio: lm.anio || 0, vis: lm.vis || 0, wp: lm.wp || 0, ...(lm.arq ? { arq: 1 } : {}),      // (para la descripción y vigencia de la carta)
        city: PM.world.cityAt(lm.pos), barrio: (PM.world.barrioAt(lm.pos) || {}).name || null };
      if (lm.must) s.landmarks[lm.id].must = 1;   // imprescindible de su ciudad: vale el doble
      if (PM.esDeNoche(now)) s.landmarks[lm.id].noche = 1;   // (sello 🌙: conseguida de noche)
      // carta BRILLANTE: 1 de cada 50 capturas sale dorada (vale el doble). Garantizada como mucho cada BRILLO_MAX cartas nuevas
      // (mejoras de enganche, 30-nov-2026: la suerte emociona, la garantía evita la racha mala; la carta nueva avisa de cuánto falta)
      s.stats.sinBrillo = (s.stats.sinBrillo || 0) + 1;
      if (Math.random() < 1 / 50 || s.stats.sinBrillo >= BRILLO_MAX) { s.landmarks[lm.id].shiny = 1; s.stats.shiny = (s.stats.shiny || 0) + 1; s.stats.sinBrillo = 0; }
      setTimeout(checkSets, 100);
      s.stats.captures++;
      if (/^(Iglesia|Iglesia principal|Basílica|Catedral|Templo|Ermita \/ Monasterio)$/.test(lm.kind)) s.stats.churches++;
      addXP(lm.points * (lm.must ? 2 : 1), 'landmark');
      progressMission('landmark', 1);
      unlock('primer_sello');
      if (s.stats.captures >= 10) unlock('coleccionista');
      if (s.stats.captures >= 50) unlock('enciclopedia');
      if (s.stats.churches >= 3) unlock('peregrino');
      if (lm.kind === 'Ayuntamiento') unlock('alcalde');
      if (lm.rarity === 'legendario') unlock('leyenda');
      if (s.landmarks[lm.id].shiny) addXP(lm.points * (lm.must ? 2 : 1), 'shiny');   // (brillante = el doble de lo que vale: también si es imprescindible)
      emit('captured', { lm, first: true, pts: lm.points * (lm.must ? 2 : 1) * (s.landmarks[lm.id].shiny ? 2 : 1), shiny: !!s.landmarks[lm.id].shiny, must: !!lm.must });
      return true;
    }
    if (now - rec.last > REVISIT_MS) {
      rec.last = now; rec.visits++;
      const pts = Math.round(lm.points * (rec.must ? 2 : 1) * (rec.shiny ? 2 : 1) * 0.2);   // lo mismo que dice su carta
      addXP(pts, 'revisit');
      emit('captured', { lm, first: false, pts });
      // la carta mejora: aro de bronce, plata u oro (3, 5 y 10 visitas), con premio; y sello 🌙 la primera vez de noche
      const marco = PM.marcoDe(rec.visits);
      if (marco > PM.marcoDe(rec.visits - 1)) { const extra = [0, 200, 500, 1000][marco]; addXP(extra, 'revisit'); emit('marco', { lm, marco, visits: rec.visits, extra }); }
      if (!rec.noche && PM.esDeNoche(now)) { rec.noche = 1; emit('noche', { lm }); }
      return true;
    }
    return false;
  }

  // ---------------- Colecciones temáticas y fotos propias (cromos) ----------------
  const SET_XP = [300, 1000, 3000];
  function checkSets() {
    const s = S();
    if (!PM.cards) return;
    for (const set of PM.cards.SETS) {
      const n = PM.cards.setCount(set);
      let tier = s.setsDone[set.id] || 0;
      while (tier < 3 && n >= set.goals[tier]) {
        tier++;
        s.setsDone[set.id] = tier;
        addXP(SET_XP[tier - 1], 'set');
        emit('set', { set, tier });
      }
    }
    PM.state.save();
  }
  function photoTaken(id, isFirst = true) {
    progressMission('photo', 1);
    if (!isFirst) return;
    const s = S(), r = s.landmarks[id];
    const bonus = r ? Math.round(100 * (PM.world.RARITY[r.rarity] || { mult: 1 }).mult * 0.5) : 50;
    addXP(bonus, 'photo');
    const n = Object.keys(s.cardPhotos).length;
    unlock('fotografo');
    if (n >= 10) unlock('reportero');
    emit('photo', { id, bonus });
    checkSets();
  }

  // ---------------- Misiones diarias ----------------
  const MISSION_TEMPLATES = [
    { type: 'paint', goals: [300, 600, 1000, 2000], rewards: [300, 400, 500, 700], text: (g) => `Pinta ${PM.fmtDist(g)} de calles nuevas` },
    { type: 'landmark', goals: [1, 2, 3], rewards: [300, 450, 600], text: (g) => `Captura ${g} lugar${g > 1 ? 'es' : ''}` },
    { type: 'combo', goals: [15, 25, 40], rewards: [300, 450, 600], text: (g) => `Consigue un combo x${g}` },
    { type: 'walk', goals: [1000, 2000, 4000], rewards: [300, 450, 650], text: (g) => `Camina ${PM.fmtDist(g)}` },
    { type: 'repass', goals: [3, 6], rewards: [300, 450], text: (g) => `Repasa ${g} calles habituales` },
    { type: 'photo', goals: [1], rewards: [350], text: () => 'Hazle tu foto a un cromo' },
  ];

  function ensureDaily() {
    const s = S();
    const today = PM.today();
    if (s.daily && s.daily.date === today) return s.daily;
    const rnd = PM.rng('missions' + today);
    const pool = MISSION_TEMPLATES.slice();
    const missions = [];
    for (let i = 0; i < 3; i++) {
      const tpl = pool.splice(Math.floor(rnd() * pool.length), 1)[0];
      const gi = Math.floor(rnd() * tpl.goals.length), goal = tpl.goals[gi];
      const reward = (tpl.rewards && tpl.rewards[gi]) || 300;
      missions.push({ type: tpl.type, goal, text: tpl.text(goal), progress: 0, done: false, reward });
    }
    s.daily = { date: today, missions, chest: false, chestReady: false };
    PM.state.save();
    return s.daily;
  }
  // día "jugado" = día en que has pintado o andado de verdad (abrir la app no cuenta)
  function markActiveDay() {
    const s = S(), today = PM.today();
    if (s.stats.lastDay === today) return;
    const ayer = PM.ayer();
    // Si falló exactamente 1 día (hace 2 días) y tiene un Escudo de racha, se consume automáticamente y salva la racha
    const d2 = new Date(); d2.setDate(d2.getDate() - 2);
    const anteayer = d2.getFullYear() + '-' + String(d2.getMonth() + 1).padStart(2, '0') + '-' + String(d2.getDate()).padStart(2, '0');
    if (s.stats.lastDay === ayer) {
      s.stats.streak = (s.stats.streak || 0) + 1;
    } else if (s.stats.lastDay === anteayer && (s.stats.streak || 0) > 0 && (s.stats.shields || 0) > 0) {
      s.stats.shields--;
      s.stats.streak = (s.stats.streak || 0) + 1;
      emit('shieldUsed', { streak: s.stats.streak, left: s.stats.shields });
    } else {
      s.stats.streak = 1;
    }
    s.stats.lastDay = today;
    s.stats.days++;
    if (s.stats.streak > 0 && s.stats.streak % 7 === 0 && (s.stats.shields || 0) < 2) {
      s.stats.shields = Math.min(2, (s.stats.shields || 0) + 1);
      emit('shieldGain', { shields: s.stats.shields, streak: s.stats.streak });
    }
    if (s.stats.streak >= 3) unlock('racha3');
    if (s.stats.streak >= 7) unlock('racha7');
    PM.state.save();
  }

  function progressMission(type, amount, isMax) {
    const d = ensureDaily();
    for (const m of d.missions) {
      if (m.type !== type || m.done) continue;
      m.progress = isMax ? Math.max(m.progress, amount) : m.progress + amount;
      if (m.progress >= m.goal) {
        m.progress = m.goal; m.done = true;
        addXP(m.reward, 'mission');
        emit('mission', { m });
      }
    }
    if (!d.chest && !d.chestReady && d.missions.length && d.missions.every((m) => m.done)) {
      d.chestReady = true;
      emit('chestReady', {});
    }
    PM.state.save();
  }
  function openChest() {
    const d = ensureDaily();
    if (d.chest || !(d.chestReady || (d.missions.length && d.missions.every((m) => m.done)))) return null;
    d.chest = true; d.chestReady = false;
    addXP(1000, 'chest');
    let shield = false;
    const s = S();
    if ((s.stats.shields || 0) < 2) { s.stats.shields = (s.stats.shields || 0) + 1; shield = true; }
    PM.state.save();
    emit('chest', { xp: 1000, shield });
    return { xp: 1000, shield };
  }

  function addWalk(m) {
    markActiveDay();
    S().stats.walkedM += m;
    progressMission('walk', m);
  }

  // ---------------- Logros ----------------
  const ACHIEVEMENTS = {
    primera_brocha: { name: 'Primera brocha', desc: 'Pinta tu primer tramo de calle', icon: '🖌️' },
    km1: { name: 'Kilómetro de color', desc: 'Pinta 1 km de calles', icon: '🛣️' },
    km10: { name: 'Maratón de pintura', desc: 'Pinta 10 km de calles', icon: '🏃' },
    km42: { name: 'Fidias urbano', desc: 'Pinta 42 km de calles', icon: '🏅' },
    combo50: { name: 'Imparable', desc: 'Combo x50', icon: '🔥' },
    primer_sello: { name: 'Turista', desc: 'Captura tu primer lugar', icon: '📸' },
    coleccionista: { name: 'Coleccionista', desc: 'Captura 10 lugares', icon: '📚' },
    enciclopedia: { name: 'Enciclopedia andante', desc: 'Captura 50 lugares', icon: '🧠' },
    peregrino: { name: 'Peregrino', desc: 'Visita 3 templos', icon: '⛪' },
    alcalde: { name: 'Señor alcalde', desc: 'Captura un ayuntamiento', icon: '🏛️' },
    leyenda: { name: 'Cazador de leyendas', desc: 'Captura un lugar legendario', icon: '👑' },
    conquistador: { name: 'Conquistador', desc: 'Conquista tu primer barrio (60 %)', icon: '🚩' },
    senor_barrios: { name: 'Señor de los barrios', desc: 'Conquista 5 barrios', icon: '🗺️' },
    perfeccionista: { name: 'Perfeccionista', desc: 'Pinta un barrio al 100 %', icon: '💯' },
    rey_ciudad: { name: 'Rey de la ciudad', desc: 'Conquista una ciudad (70 %)', icon: '🏙️' },
    fotografo: { name: 'Fotógrafo', desc: 'Pon tu propia foto en un cromo', icon: '📸' },
    reportero: { name: 'Reportero', desc: '10 cromos con foto propia', icon: '🎞️' },
    madrugador: { name: 'Madrugador', desc: 'Pinta antes de las 8:00', icon: '🌅' },
    noctambulo: { name: 'Noctámbulo', desc: 'Pinta después de las 22:00', icon: '🌙' },
    racha3: { name: 'Constante', desc: 'Juega 3 días seguidos', icon: '📅' },
    racha7: { name: 'Hábito de hierro', desc: 'Juega 7 días seguidos', icon: '💪' },
  };

  // ---------- Logros en series (más de 200): se comprueban solos con el estado de la partida ----------
  const km = (m) => m / 1000;
  const fmtN = (n) => n >= 1000 ? (n / 1000) + ' mil' : String(n);
  function serie(prefix, icon, tiers, name, desc, value) {
    tiers.forEach((t, i) => {
      const id = prefix + '_' + t;
      if (ACHIEVEMENTS[id]) return;
      ACHIEVEMENTS[id] = { name: typeof name === 'function' ? name(t, i) : name + ' ' + ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII', 'XIII', 'XIV', 'XV'][i],
        desc: desc(t), icon, check: (s) => value(s) >= t,
        prog: (s) => { try { return Math.max(0, Math.min(1, (value(s) || 0) / t)); } catch (e) { return 0; } }, goal: t, value };   // progreso (panel «Mi progreso»)
    });
  }
  const lmList = (s) => Object.values(s.landmarks || {});
  const byKind = (s, k) => lmList(s).filter((v) => (v.kind || '').replace(' principal', '') === k).length;
  const byRarity = (s, r) => lmList(s).filter((v) => v.rarity === r).length;
  const walksOf = (s) => s.walks || [];
  serie('pinta', '🛣️', [5, 21, 50, 75, 100, 150, 200, 300, 500, 750, 1000], 'Rodillo incansable', (t) => `Pinta ${t} km de calles`, (s) => km(s.stats.paintedM));
  serie('anda', '👟', [1, 5, 10, 25, 50, 100, 200, 300, 500, 1000, 2000], 'Caminante', (t) => `Camina ${t} km en total`, (s) => km(s.stats.walkedM));
  serie('captura', '📸', [5, 25, 75, 100, 150, 200, 300, 500, 750, 1000], 'Cazador de lugares', (t) => `Captura ${t} lugares`, (s) => lmList(s).length);
  const KINDS = [['Ayuntamiento', '🏛️'], ['Catedral', '⛪'], ['Basílica', '⛪'], ['Castillo', '🏰'], ['Palacio', '🏰'], ['Estadio', '🏟️'], ['Plaza de toros', '🏟️'], ['Iglesia', '⛪'],
    ['Templo', '🛕'], ['Museo', '🖼️'], ['Monumento', '🗽'], ['Torre / Puerta', '🗼'], ['Puente', '🌉'], ['Aeropuerto', '✈️'], ['Calle emblemática', '🛣️'], ['Teatro', '🎭'], ['Estudio de televisión', '📺'], ['Plaza', '🏙️'], ['Faro', '🗼'],
    ['Estación', '🚉'], ['Ermita / Monasterio', '⛪'], ['Comercio emblemático', '☕'], ['Parque', '🌳'], ['Ruinas', '🏺'], ['Mirador', '🔭'], ['Campo de fútbol', '⚽'], ['Mercado', '🛒'], ['Biblioteca', '📚'],
    ['Atracción', '⭐'], ['Memorial', '🗿'], ['Fuente', '⛲'], ['Arte urbano', '🎨'], ['Patrimonio', '🏛️'], ['Molino', '🌬️'], ['Lugar histórico', '📜'], ['Zoo / Acuario', '🦁'], ['Parque temático', '🎢'], ['Rascacielos', '🏙️']];
  // (de estos hay poquísimos: 3 campos de fútbol y 24 estudios de televisión en las 1.049 ciudades del catálogo —JUE-02—)
  const POCOS = { 'Campo de fútbol': [1], 'Estudio de televisión': [1] };
  for (const [k, ic] of KINDS) {
    const slug = k.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z]+/g, '');
    serie('k' + slug, ic, POCOS[k] || [1, 5, 15], (t, i) => `${k}: ${['primera', 'coleccionista', 'experto'][i]}`, (t) => `Captura ${t} ${t > 1 ? 'lugares' : 'lugar'} de tipo «${k}»`, (s) => byKind(s, k));
  }
  serie('legend', '👑', [5, 10, 25, 50], 'Cazador de leyendas', (t) => `Captura ${t} lugares legendarios`, (s) => byRarity(s, 'legendario'));
  serie('epico', '💜', [1, 10, 25, 50, 100], 'Épico', (t) => `Captura ${t} lugares épicos`, (s) => byRarity(s, 'epico'));
  serie('raro', '💙', [10, 50, 100, 200], 'Rarezas', (t) => `Captura ${t} lugares raros`, (s) => byRarity(s, 'raro'));
  serie('barrios', '🚩', [10, 15, 25, 50, 75, 100, 150, 200], 'Señor de los barrios', (t) => `Conquista ${t} barrios`, (s) => Object.keys(s.conqueredB || {}).length);
  serie('perfecto', '💯', [3, 5, 10, 25], 'Perfeccionista', (t) => `Pinta ${t} barrios al 100 %`, (s) => Object.keys(s.perfectB || {}).length);
  serie('reyes', '🏙️', [2, 3, 5, 10], 'Rey de ciudades', (t) => `Conquista ${t} ciudades (70 %)`, (s) => Object.keys(s.citiesWon || {}).length);
  serie('viajero', '🧳', [2, 3, 5, 10, 20, 50], 'Viajero', (t) => `Pinta calles en ${t} ciudades distintas`,
    (s) => new Set(Object.entries(s.tileNames || {}).filter(([k, v]) => v.city && (s.paintedByTile || {})[k] > 0).map(([, v]) => v.city)).size);
  serie('racha', '📅', [14, 30, 60, 100, 365], 'Racha', (t) => `Juega ${t} días seguidos`, (s) => s.stats.streak || 0);
  serie('dias', '🗓️', [5, 10, 25, 50, 100, 200, 365], 'Veterano', (t) => `Juega ${t} días distintos`, (s) => s.stats.days || 0);
  serie('combo', '🔥', [10, 25, 100, 150, 200], 'Combo', (t) => `Consigue un combo x${t}`, (s) => s.stats.bestCombo || 0);
  const LV = [5, 10, 20, 30, 40, 50, 60, 70, 80, 90, 99, 100, 150, 200, 300, 400, 500, 600, 699];
  serie('nivel', '⭐', LV, (t) => `Nivel ${PM.levelName(t).label}`, (t) => `Llega al nivel ${PM.levelName(t).label}`, (s) => PM.levelInfo(s.xp).level);
  serie('paseos', '🚶', [1, 5, 10, 25, 50, 100, 200, 365, 500], 'Paseante', (t) => `Completa ${t} paseo${t > 1 ? 's' : ''}`, (s) => walksOf(s).length);
  serie('largo', '🥾', [3, 5, 10, 15, 21, 30], 'Gran paseo', (t) => `Un paseo de ${t} km o más`, (s) => km(Math.max(0, ...walksOf(s).map((w) => (w.st && w.st.walked) || 0))));
  serie('horas', '⏱️', [30, 60, 120, 180], (t) => t < 60 ? 'Media hora' : `${t / 60} hora${t > 60 ? 's' : ''} sin parar`, (t) => `Un paseo de ${t} minutos o más`, (s) => Math.max(0, ...walksOf(s).map((w) => (w.elapsed || 0) / 60000)));
  serie('habitual', '♻️', [10, 50, 100, 500, 1000, 5000], 'Ruta habitual', (t) => `Repite ${fmtN(t)} tramos de calle ya pintados`, (s) => Object.keys(s.heat || {}).length);
  serie('fotos', '📷', [5, 25, 50, 100], 'Fotógrafo', (t) => `${t} cromos con foto propia`, (s) => Object.keys(s.cardPhotos || {}).length);
  serie('fiel', '🔁', [5, 10, 25], 'Fiel', (t) => `Visita ${t} veces el mismo lugar`, (s) => Math.max(0, ...lmList(s).map((v) => v.visits || 1)));
  serie('colec', '🗂️', [1, 3, 5, 10], 'Colecciones', (t) => `Completa ${t} colecci${t > 1 ? 'ones' : 'ón'}`, (s) => Object.keys(s.setsDone || {}).length);
  serie('brillo', '✨', [1, 3, 5, 10, 25], 'Cazador de brillos', (t) => t === 1 ? 'Consigue una carta brillante' : `Consigue ${t} cartas brillantes`, (s) => s.stats.shiny || 0);
  serie('imprescindible', '⭐', [1, 5, 10, 25, 50, 100], 'De visita obligada', (t) => t === 1 ? 'Captura un lugar imprescindible' : `Captura ${t} lugares imprescindibles`, (s) => lmList(s).filter((v) => v.must).length);
  serie('imprescindible_ciudad', '🗺️', [1, 3, 5, 10], 'Turista experto', (t) => `Consigue todos los imprescindibles de ${t} ciudad${t > 1 ? 'es' : ''}`, (s) => {
    const by = {}; lmList(s).forEach((v) => { if (v.must && v.city) by[v.city] = (by[v.city] || 0) + 1; });
    const need = {}; try { for (const [c, L] of Object.entries(PM.world.mustLists())) need[c] = L.length; } catch (e) {}
    // (solo ciudades cuya lista de imprescindibles se conoce: antes, sin ella, bastaban 10 —en una ciudad de 30— para el logro)
    return Object.entries(by).filter(([c, n]) => need[c] > 0 && n >= need[c]).length; });
  const rankN = (s, r) => Object.values(s.barrioRank || {}).filter((v) => v >= r).length;
  serie('plata', '🥈', [1, 3, 5, 10, 25], 'Barrio de plata', (t) => `${t} barrio${t > 1 ? 's' : ''} en rango Plata (80 %)`, (s) => rankN(s, 1));
  serie('oro', '🥇', [1, 3, 5, 10], 'Barrio de oro', (t) => `${t} barrio${t > 1 ? 's' : ''} en rango Oro (90 %)`, (s) => rankN(s, 2));
  serie('ciudadplata', '🥈', [1, 3], 'Ciudad de plata', (t) => `${t} ciudad${t > 1 ? 'es' : ''} en rango Plata (80 %)`, (s) => Object.values(s.cityRank || {}).filter((v) => v >= 1).length);
  serie('ciudadoro', '🥇', [1, 3], 'Ciudad de oro', (t) => `${t} ciudad${t > 1 ? 'es' : ''} en rango Oro (90 %)`, (s) => Object.values(s.cityRank || {}).filter((v) => v >= 2).length);
  serie('leyendab', '🏆', [1, 3, 5], 'Leyenda del barrio', (t) => `${t} barrio${t > 1 ? 's' : ''} en rango Leyenda`, (s) => rankN(s, 3));
  serie('sendero', '🌲', [1, 5, 10, 25], 'Senderista', (t) => `Pinta ${t} km de senderos y caminos`, (s) => km(s.stats.trailM || 0));
  serie('puntos', '🏆', [10000, 50000, 100000, 250000, 500000, 1000000, 2000000, 5000000], 'Puntos', (t) => `Consigue ${PM.fmtNum ? PM.fmtNum(t) : t} puntos`, (s) => s.xp || 0);

  let achT = 0;
  function checkAll() {
    if (!document.getElementById('hud') || !PM.state) return;   // solo en el juego (no en la web de progreso)
    if (document.hidden && Date.now() - achT < 120000) return;   // en el bolsillo, cada 2 min (más de 200 logros que mirar)
    achT = Date.now();
    const s = S();
    const first = !s.achInit;   // la primera vez (partidas antiguas): se apuntan sin avisar de golpe
    for (const id in ACHIEVEMENTS) {
      const a = ACHIEVEMENTS[id];
      if (!a.check || s.achievements[id]) continue;
      try { if (a.check(s)) unlock(id, first); } catch (e) { /* dato que aún no existe */ }
    }
    if (first) { s.achInit = Date.now(); PM.state.save(); }
  }
  setInterval(checkAll, 8000);
  setTimeout(checkAll, 1500);

  function unlock(id, silent) {
    const s = S();
    if (s.achievements[id] || !ACHIEVEMENTS[id]) return;
    s.achievements[id] = Date.now();
    PM.state.save();
    if (!silent) emit('achievement', { id, a: ACHIEVEMENTS[id] });
  }

  function checkPaintAchievements() {
    const st = S().stats;
    unlock('primera_brocha');
    if (st.paintedM >= 1000) unlock('km1');
    if (st.paintedM >= 10000) unlock('km10');
    if (st.paintedM >= 42195) unlock('km42');
    if (combo >= 50) unlock('combo50');
  }

  return {
    on: (fn) => { listeners.push(fn); return () => { const i = listeners.indexOf(fn); if (i >= 0) listeners.splice(i, 1); }; },
    level, levelProgress, COLORS, POINTERS, currentPointer, ACHIEVEMENTS, checkAchievements: checkAll, REVISIT_MS, addXP,
    paintPiece, pintarGemela, enCalma, repass, tileProgress, cityProgress, barrioProgress, checkBarrio, revisarBarrios, recontarZona, repartirCargadas, checkSets, photoTaken, visitLandmark, ensureDaily, openChest, addWalk, tickCombo, comboLeftMs,
    get combo() { return combo; },
    comboMult,
    // el texto de una misión escrito ahora (las guardadas llevan el de su día: «Camina 4,00 km» antes del 7-dic-2026)
    textoMision: (m) => { const t = MISSION_TEMPLATES.find((x) => x.type === m.type); return t ? t.text(m.goal) : m.text; },
  };
})();
