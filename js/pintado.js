// PintaMapa — MOTOR DE PINTADO (1-dic-2026). Tan importante como el de lugares: decide qué calles pintas al andar.
// Todas sus reglas viven aquí, puras (sin pantalla ni mapa ni partida: reciben tramos y posiciones y devuelven decisiones),
// para que se puedan probar con calles reales (tests/pintado.mjs y su colección de referencia) y nada las cambie por accidente.
// Lo usan world.js (qué camino peatonal es una acera y de qué calle; la otra mitad de una calle) y main.js (qué tramos pinta cada
// lectura del GPS). Un tramo es { id, pts: [[lat, lon]…], len, mid, wide, trail, ped, ow, nom }.
//
// Lo que pidió el usuario y de dónde sale cada regla:
//  · «Andar por la acera pinta la calle» (1-dic-2026, Carrer de l'Acer, Barcelona: «pintaba la acera pero no la calle»). Allí las
//    aceras están dibujadas aparte y van a 9,5-19 m del eje de la calzada; con la regla de antes (acera = a menos de 11 m) entraban
//    como caminos propios y, al ir por ellas, el camino ganaba a la calle. Ahora una línea peatonal que va PARALELA a una calle a
//    menos de 25 m (32 en avenidas) es su acera, aunque esté lejos del eje; y si la calle llega después que la acera (otra zona del
//    mapa), la acera se reclasifica entonces (world.js) y lo pintado en ella pasa a la calle.
//  · «Si voy por una acera, la calle se debería pintar toda, incluso la acera de enfrente» (17-nov-2026): la otra mitad de una
//    avenida o de una calle con mediana (gemelas).
//  · No pintar calles que no pisas: solo la más cercana (y las casi igual de cercanas), en tu dirección.
(function (raiz) {
const PM = raiz.PM = raiz.PM || {};
const motor = (function () {
  // ---------------- Radios (m) ----------------
  const R = {
    CALLE: 12,          // margen del GPS en la calle por la que vas
    SENDERO: 20,        // en senderos (GPS peor entre árboles)
    ACERA: 25,          // por la acera de una calle ancha (aparcamiento, aceras de 6-10 m): si es la calle más cercana y vas en paralelo
    NUCLEO: 5,          // parado o sin dirección: solo lo que pisas
    AVENIDA: 40,        // en avenidas, una acera pinta las dos calzadas
    ACERA_PEGADA: 11,   // una línea peatonal a menos de esto de una calle es su acera, vaya como vaya
    ACERA_PEGADA_AV: 20,
    ACERA_PARALELA: 25, // …y a menos de esto, si va paralela a la calle (aceras anchas, bulevares, aparcamiento en batería)
    ACERA_PARALELA_AV: 32,
    ACERA_NOMBRE: 35,   // …y si la línea peatonal lleva el MISMO nombre que la calle (Barcelona: «Carrer de l'Acer» en las dos), hasta aquí
    PARALELO: 0.9,      // coseno mínimo para «paralela» (~25°)
    ESQUINA: 20,        // a menos de esto de un cruce, la acera dobla la esquina (no hace falta que vaya paralela)
    CAMINO_MIN: 15,     // un trozo de camino peatonal fuera de las calles cuenta si mide al menos esto
  };
  const M = 111320, RAD = Math.PI / 180;
  // una posición de verdad: dos números finitos dentro del globo (una coordenada infinita colgaba la búsqueda de tramos, 7-dic-2026)
  const posOk = (p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]) && Math.abs(p[0]) <= 90 && Math.abs(p[1]) <= 180;

  // ---------------- Geometría local (metros) ----------------
  // el punto más cercano de una polilínea a q: distancia y dirección (unitaria, x este / y norte) del segmento donde cae
  function cercano(q, pts) {
    // (un tramo degenerado: sin puntos, lejísimos; de un solo punto, ese punto)
    if (!pts || !pts.length) return { d: Infinity, dx: 0, dy: 0, p: q };
    if (pts.length === 1) return { d: PM.geo.dist(q, pts[0]), dx: 0, dy: 0, p: pts[0] };
    const c = Math.cos(q[0] * RAD);
    let best = Infinity, dx = 0, dy = 0, qi = 0, qt = 0;
    for (let i = 0; i < pts.length - 1; i++) {
      const ax = (pts[i][1] - q[1]) * c * M, ay = (pts[i][0] - q[0]) * M;
      const bx = (pts[i + 1][1] - q[1]) * c * M, by = (pts[i + 1][0] - q[0]) * M;
      const vx = bx - ax, vy = by - ay, l2 = vx * vx + vy * vy;
      let t = l2 ? -(ax * vx + ay * vy) / l2 : 0; t = Math.max(0, Math.min(1, t));
      const d = Math.hypot(ax + vx * t, ay + vy * t);
      if (d < best) { best = d; const l = Math.sqrt(l2) || 1; dx = vx / l; dy = vy / l; qi = i; qt = t; }
    }
    // (p: el punto de la polilínea más cercano, en [lat, lon])
    const a = pts[qi], b = pts[Math.min(qi + 1, pts.length - 1)];
    return { d: best, dx, dy, p: [a[0] + (b[0] - a[0]) * qt, a[1] + (b[1] - a[1]) * qt] };
  }
  // dirección (unitaria) de a hacia b
  function dir(a, b) {
    const c = Math.cos(a[0] * RAD), x = (b[1] - a[1]) * c * M, y = (b[0] - a[0]) * M, l = Math.hypot(x, y) || 1;
    return [x / l, y / l];
  }

  // ---------------- Aceras ----------------
  // ¿El punto q de una línea peatonal (que va en la dirección d) es la acera de alguna calle? Devuelve esa calle o null.
  // calles: los tramos de calle de alrededor (no senderos)
  // (primera: basta la primera que encaje —al cargar una zona se pregunta por cada 5 m de cada camino peatonal—)
  // nom: el nombre de la línea peatonal (en minúsculas), si lo trae
  function aceraDe(q, d, calles, primera, nom) {
    let mejor = null, dm = Infinity;
    const lista = [];
    for (const pc of calles) {
      if (!pc || pc.trail || !pc.pts || pc.pts.length < 2) continue;
      lista.push(pc);
      const k = cercano(q, pc.pts);
      const pegada = k.d <= (pc.wide ? R.ACERA_PEGADA_AV : R.ACERA_PEGADA);
      const paralela = d && k.d <= (pc.wide ? R.ACERA_PARALELA_AV : R.ACERA_PARALELA) && Math.abs(d[0] * k.dx + d[1] * k.dy) >= R.PARALELO;
      const mismoNombre = !!nom && pc.nom === nom && k.d <= R.ACERA_NOMBRE;
      if ((pegada || paralela || mismoNombre) && k.d < dm) { dm = k.d; mejor = pc; if (primera) return pc; }
    }
    return mejor || esquinaDe(q, lista);
  }
  // Esquinas: donde la acera dobla de una calle a la otra deja de ir paralela a ninguna (Carrer de l'Acer: el 83 % de su tercera
  // acera). Un punto a menos de R.ESQUINA de un cruce —dos calles que se tocan y no van paralelas— es esa acera: la de la calle más cercana
  function esquinaDe(q, calles) {
    let mejor = null, dm = Infinity;
    for (const A of calles) {
      for (const E of [A.pts[0], A.pts[A.pts.length - 1]]) {
        if (PM.geo.dist(q, E) > R.ESQUINA) continue;
        const da = A.pts[0] === E ? dir(A.pts[0], A.pts[1]) : dir(A.pts[A.pts.length - 2], A.pts[A.pts.length - 1]);
        const cruce = calles.some((B) => B !== A && [B.pts[0], B.pts[B.pts.length - 1]].some((F) => PM.geo.dist(E, F) < 3) &&
          Math.abs(da[0] * dir(B.pts[0], B.pts[B.pts.length - 1])[0] + da[1] * dir(B.pts[0], B.pts[B.pts.length - 1])[1]) < 0.7);
        if (!cruce) continue;
        const d = cercano(q, A.pts).d;
        if (d < dm) { dm = d; mejor = A; }
      }
    }
    return mejor;
  }
  // Una línea peatonal, cada 5 m: ¿acera o camino? Devuelve los trozos que son CAMINO de verdad (fuera de las calles, de 15 m o más).
  // callesEn(q): los tramos de calle de alrededor de q
  function trozosDeCamino(geom, callesEn, nom) {
    const puntos = [];
    for (let i = 0; i < geom.length - 1; i++) {
      const d = dir(geom[i], geom[i + 1]);
      const n = Math.max(1, Math.ceil(PM.geo.dist(geom[i], geom[i + 1]) / 5));
      for (let k = 0; k < n; k++) puntos.push([PM.geo.lerp(geom[i], geom[i + 1], k / n), d]);
    }
    if (geom.length > 1) puntos.push([geom[geom.length - 1], dir(geom[geom.length - 2], geom[geom.length - 1])]);
    const trozos = [];
    let cur = [];
    const cerrar = () => {
      let len = 0;
      for (let i = 1; i < cur.length; i++) len += PM.geo.dist(cur[i - 1], cur[i]);
      if (len >= R.CAMINO_MIN) trozos.push(cur);
      cur = [];
    };
    for (const [q, d] of puntos) {
      if (aceraDe(q, d, callesEn(q), true, nom)) { if (cur.length) cerrar(); } else cur.push(q);
    }
    if (cur.length) cerrar();
    return trozos;
  }
  // ¿Un tramo de camino (ya en el mundo) es en realidad una acera? (la calle llegó después): sí si al menos el 60 % de sus puntos lo
  // son. Devuelve las calles de las que es acera (para pasarles lo pintado) o null
  function esAceraTramo(pc, callesEn) {
    if (!pc || !pc.pts || pc.pts.length < 2) return null;
    let n = 0, si = 0, largo = 0, todoCerca = true;
    const de = new Set(), cerca = new Set();
    for (let i = 0; i < pc.pts.length - 1; i++) {
      const d = dir(pc.pts[i], pc.pts[i + 1]);
      const L = PM.geo.dist(pc.pts[i], pc.pts[i + 1]);
      largo += L;
      const pasos = Math.max(1, Math.ceil(L / 5));
      for (let k = 0; k < pasos; k++) {
        const q = PM.geo.lerp(pc.pts[i], pc.pts[i + 1], (k + 0.5) / pasos);
        n++;
        const cs = callesEn(q), calle = aceraDe(q, d, cs, false, pc.nom);
        if (calle) { si++; de.add(calle); }
        // (la más cercana a menos de 25 m, para los trocitos de esquina)
        let mc = null, md = Infinity;
        for (const c of cs) { if (!c || c.trail || !c.pts) continue; const dd = cercano(q, c.pts).d; if (dd < md) { md = dd; mc = c; } }
        if (mc && md <= (mc.wide ? R.ACERA_PARALELA_AV : R.ACERA_PARALELA)) cerca.add(mc); else todoCerca = false;
      }
    }
    if (n && si / n >= 0.6) return [...de];
    // un trocito (menos de 15 m) con todo a menos de 25 m de una calle es el resto de una acera en una esquina, donde dobla y deja de ir
    // paralela: al cargarlo todo junto ya no entraría (los caminos de menos de 15 m no cuentan)
    if (largo < R.CAMINO_MIN && todoCerca && cerca.size) return [...cerca];
    return null;
  }

  // ---------------- La otra mitad de una calle (gemelas) ----------------
  // (ver world.js: avenidas de dos calzadas y calles con mediana). vecinos: los tramos a menos de 42 m de A.mid
  function gemelas(A, vecinos) {
    if (!A || A.trail || A.ped || !A.pts || A.pts.length < 2) return [];
    const cosL = Math.cos(A.mid[0] * RAD);
    const xy = (q) => [(q[1] - A.mid[1]) * cosL * M, (q[0] - A.mid[0]) * M];
    const dirDe = (pc) => { const a = xy(pc.pts[0]), b = xy(pc.pts[pc.pts.length - 1]), l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; return [(b[0] - a[0]) / l, (b[1] - a[1]) / l]; };
    const da = dirDe(A), out = [];
    for (const B of vecinos) {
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

  // ---------------- Qué tramos pinta una lectura ----------------
  // p: posición; heading: dirección de la marcha (vector [norte, este·cos], o null parado); cerca: [[tramo, distancia]…] a menos
  // de R.AVENIDA; op: { radio, sinAcera, margen } (ajustes de depuración). Devuelve { lista, nearest }
  function tramosEn(p, heading, cerca, op = {}) {
    const hl = heading ? Math.hypot(heading[0], heading[1]) : 0;
    const radio = op.radio || R.CALLE;
    // la calle o camino más cercano de todos (cualquier dirección, senderos incluidos: si vas por un camino del mapa que va junto a
    // la calle, vas por el camino y no por la acera). Las aceras ya no son caminos (aceraDe), así que no le quitan la calle a nadie
    let masCerca = Infinity; for (const [, d] of cerca) if (d < masCerca) masCerca = d;
    const cand = [];
    for (const [piece, dist] of cerca) {
      if (!piece || !piece.pts || piece.pts.length < 2) continue;
      const lim = piece.wide ? R.AVENIDA : piece.trail ? R.SENDERO : radio;
      // acera: en una calle con aceras anchas (o aparcamiento, o un bulevar) andas a 12-25 m de la línea de la calle, que el mapa
      // dibuja por el centro. Si es la calle más cercana de todas y vas en paralelo, es la tuya
      const acera = !op.sinAcera && !piece.wide && !piece.trail && hl && dist > lim && dist <= R.ACERA && dist <= masCerca + 0.01;
      if (dist > lim && !acera) continue;
      // sin dirección (parado, primera lectura): solo lo que pisas; con dirección, solo tramos en tu dirección (al pasar por un cruce
      // no se pinta el arranque de la calle lateral). Lejos (otra calzada de una avenida) casi paralelo: < ~30°; cerca, < ~53°
      let ok = !hl && dist <= R.NUCLEO;
      if (hl) {
        const a = piece.pts[0], b = piece.pts[piece.pts.length - 1];
        const v = [b[0] - a[0], (b[1] - a[1]) * Math.cos(a[0] * RAD)];
        const vl = Math.hypot(v[0], v[1]);
        ok = vl > 0 && Math.abs((v[0] * heading[0] + v[1] * heading[1]) / (vl * hl)) >= (piece.trail ? 0.4 : acera ? 0.9 : dist > R.CALLE ? 0.85 : 0.6);
      }
      if (!ok && hl && piece.len < 8 && dist <= 5) ok = true;   // cruces: el arranque de la lateral justo en la esquina, si lo pisas
      if (ok) cand.push([piece, dist]);
    }
    // solo la calle por la que vas: la más cercana y las casi igual de cercanas (3 m de margen); las avenidas pintan sus dos
    // calzadas solo si vas por la avenida
    let best = Infinity, nearest = null;
    for (const [pc, d] of cand) { if (!pc.wide && d < best) best = d; if (!nearest || d < nearest[1]) nearest = [pc, d]; }
    const onAvenue = nearest && nearest[0].wide, lista = [], margen = op.margen != null ? op.margen : 3;
    for (const [piece, dist] of cand) {
      if (piece.wide && !onAvenue && dist > R.CALLE) continue;
      if (!piece.wide && dist > best + margen && !(piece.len < 8 && dist <= 5)) continue;
      lista.push(piece);
    }
    return { lista, nearest };
  }

  // ---------------- El seguidor: cada paso entre dos lecturas ----------------
  // Las mismas decisiones en directo (main.js onMove), al reintentar un hueco (retryGaps) y al revisar el paseo al terminar
  // (forense.js). Antes cada uno tenía su copia y, si se cambiaba una, en directo se decidía una cosa y al terminar otra
  const SEG = {
    VMAX: 5.6,          // m/s (~20 km/h, lo más rápido que corre una persona): más rápido no pinta
    SALTO_D: 40,        // un salto de más de 40 m a más del doble de VMAX es un rebote del GPS
    DERIVA_V: 0.2,      // parado, el GPS «deriva» unos metros: menos de 0,2 m/s y menos de 40 m no es andar
    DERIVA_D: 40,
    HUECO_MIN: 20,      // a partir de 20 m sin lecturas entre medias se busca el camino por las calles
    HUECO_MAX: 3000,
    RUTA_HOLGURA: 1.5,  // el camino por las calles puede pedir hasta 1,5 veces VMAX (es más largo que la recta)
    VEHICULO_DT: 120,   // más de 2 min…
    VEHICULO_D: 100,    // …y 100 m o más, más rápido que tu paso: autobús o metro
    PERSONA_MIN: 2.5,   // tu paso: 1,6 veces tu mediana andando, entre 2,5 m/s y VMAX
    PERSONA_F: 1.6,
    MUESTRAS: 10,       // con menos de 10 muestras no se sabe tu paso (se usa VMAX)
    RODEO_F: 1.5,       // un camino por las calles de más de 1,5 veces la recta + 20 m es un RODEO: no es por donde fuiste (ver rodeo)
    RODEO_M: 20,
    RODEO_LADO: 25,     // …y que se aparta más de esto a un lado de la recta (no hacia delante: ver rodeo)
    RODEO_D: 80,        // (en los huecos, solo los cortos: en uno largo, sin satélites, no se sabe por dónde fuiste)
    RODEO_CRUCE: 0.5,   // al emparejar: solo si para pasar de una calle a la otra CRUZAS alguna de las dos (de través, a más de ~60°)…
    RODEO_RECTO: 0.85,  // …o SIGUES RECTO de una a la otra (las dos en tu dirección, a menos de ~30°)
    RAPIDO_T: 20,       // un tramo más rápido que a pie de más de 20 s o de más de 120 m es un vehículo; más corto, un pico del GPS
    RAPIDO_D: 120,
    CORTO_EMP: 15,      // un hueco corto (≤ SALTO_D) entre lecturas seguidas (≤ 15 s) lo resuelve el emparejador, no el camino por las calles
  };
  // ¿Un camino por las calles de len metros entre dos puntos a «recta» metros es un rodeo? (7-dic-2026, Sant Boi de Llobregat:
  // «¿por qué se corta si yo seguí recto?»). Del final del Carrer dels Canons al Carrer de l'Abat Escarré se cruzan el Carrer de
  // Benviure y las dos calzadas de la Ronda de Sant Ramon por pasos de peatones y una mediana: 50 m en línea recta sin ninguna calle
  // entre medias (los pasos y la acera de la mediana son aceras de su calle). Para pasar de Benviure a la Ronda, el camino por las
  // calles bajaba hasta el cruce de 55 m más al sur y volvía a subir, y se pintaban ~110 m de Benviure y de la Ronda que no se
  // pisaron. Andando se cruza recto (plazas, pasos de peatones, medianas): si las calles solo llegan dando la vuelta, no se pinta la
  // vuelta. (Doblar una esquina pide como mucho 1,41 veces la recta.) Y solo si la vuelta se aparta a un LADO de la recta: en la Rambla
  // de Catalunya el paseo central y las calzadas no se unen a media manzana y el camino de una a otro sube hasta el cruce siguiente y
  // vuelve; pero va hacia delante, por la misma calle que estás recorriendo (a ~10 m de la recta), y ahí sí se pinta.
  // r: { len, path }; a, b: los dos puntos
  function rodeo(r, a, b) {
    const recta = PM.geo.dist(a, b);
    if (!r || !r.path || !(r.len > recta * SEG.RODEO_F + SEG.RODEO_M)) return false;
    const u = dir(a, b), c = Math.cos(a[0] * RAD);
    let lado = 0;
    for (const q of r.path) { const x = (q[1] - a[1]) * c * M, y = (q[0] - a[0]) * M; lado = Math.max(lado, Math.abs(x * u[1] - y * u[0])); }
    return lado > SEG.RODEO_LADO;
  }
  // un paso de d metros en dt segundos: ¿rebote del GPS (salto), deriva en parado, o paso normal?
  function paso(d, dt) {
    const v = dt > 0.3 ? d / dt : null;
    // (también con dos lecturas casi a la vez, a menos de 0,3 s: ahí v no se mide, pero 40 m tampoco se andan —23-dic-2026—)
    const salto = d > SEG.SALTO_D && dt > 0 && d / dt > SEG.VMAX * 2;
    const deriva = !salto && v != null && v < SEG.DERIVA_V && d < SEG.DERIVA_D;
    return { v, salto, deriva };
  }
  // Tu velocidad, promediada con las lecturas de antes para que un pico de ruido no cuente. El peso es por TIEMPO: contando por lecturas,
  // con una cada 14 s hacían falta cuatro (casi un minuto) para notar un autobús a 24 km/h, y se pintaban 380 m de calle
  // (23-dic-2026). Hasta 5 s entre lecturas, como siempre: 60 % lo de antes, 40 % lo nuevo
  const velocidadMedia = (antes, v, dt) => { if (v == null) return antes; const k = Math.pow(0.6, Math.max(1, dt / 5)); return antes * k + v * (1 - k); };
  // Tras un salto del GPS (la lectura «salto», imposible a pie desde «antes»), ¿la lectura l vuelve al sitio de antes? Entonces la mala
  // era la del salto y se sigue desde «antes». Al seguir desde la mala, si la buena tardaba ~10 s en llegar, el camino entre las dos
  // parecía andado: se pintaba una calle que no pisaste y se cortaba la tuya (22-dic-2026: de más 1,4 → 10 %, cobertura 99,8 → 91 %).
  // Todas: { t: ms, p }
  function vuelveDelSalto(antes, salto, l) {
    if (!antes || !salto || !l) return false;
    const dt = (l.t - antes.t) / 1000, d = PM.geo.dist(antes.p, l.p);
    return dt > 0 && d / dt <= SEG.VMAX && d < PM.geo.dist(salto.p, l.p);
  }
  // ¿este paso sirve para medir tu paso andando? (tramos de 3-30 s a velocidad de persona)
  const muestraDePaso = (dt, v) => dt >= 3 && dt <= 30 && v >= 0.5 && v <= SEG.VMAX;
  // tu paso: con tus muestras del paseo (velocidades), el tope a partir del cual un hueco largo no fue a pie
  function velocidadPersona(vels) {
    if (!vels || vels.length < SEG.MUESTRAS) return SEG.VMAX;
    const s = vels.slice().sort((x, y) => x - y);
    return Math.max(SEG.PERSONA_MIN, Math.min(SEG.VMAX, SEG.PERSONA_F * s[s.length >> 1]));
  }
  // más de 2 min, 100 m o más y más rápido que tu paso: vehículo (el metro, el autobús)
  const esVehiculo = (d, dt, vPersona) => dt > SEG.VEHICULO_DT && d >= SEG.VEHICULO_D && d / dt > (vPersona || SEG.VMAX);
  // ¿hay que buscar el camino por las calles entre dos lecturas a d metros?
  const esHueco = (d) => d > SEG.HUECO_MIN && d < SEG.HUECO_MAX;
  // lo más largo que puede ser ese camino, y si un camino encontrado vale (no es un rodeo ni pide ir más rápido que a pie)
  const maxRuta = (d) => Math.max(d * 2, d + 250);
  // (un hueco corto que las calles solo unen dando la vuelta: lo cruzaste recto. No se rellena por las calles ni queda pendiente:
  // sigue como un paso más del emparejador, que une los dos lados sin pintar la vuelta)
  const rodeoCorto = (r, a, b) => !!r && !r.via && !!a && !!b && PM.geo.dist(a, b) <= SEG.RODEO_D && rodeo(r, a, b);
  // (a, b: los dos lados del hueco; sin ellos no se mira el rodeo)
  const rutaValida = (r, d, dt, a, b) => !!r && dt > 0 && r.len <= Math.max(maxRuta(d), r.via ? r.len : 0) && r.len / dt <= SEG.VMAX * SEG.RUTA_HOLGURA && !rodeoCorto(r, a, b);
  const demasiadoRapido = (d, dt) => dt > 0 && d / dt > SEG.VMAX * SEG.RUTA_HOLGURA;
  // Qué se hace con un hueco de d metros entre dos lecturas (a, b), con el camino r que dan las calles. LA MISMA regla en directo
  // (main.js onMove) y en simular (13-dic-2026: antes cada uno tenía la suya y las pruebas no medían lo que hacía la app):
  //  'emparejar' primero, con el emparejador en marcha, si es corto (≤ 40 m) entre lecturas seguidas (≤ 15 s): un salto del GPS de 25 m
  //              hacia otra calle se rellenaba por las calles hasta la lectura mala, sin pasar por el control de rebotes (Gòtic: 96 → 100 %);
  //  'ruta'      el camino vale: se pinta y el emparejador sigue desde b;
  //  'emparejar' corto (≤ 40 m) o cruzado recto (rodeoCorto): sigue como un paso más del emparejador;
  //  'pendiente' sin camino posible ahora: lo de antes se cierra, el hueco espera más calles (en directo) y se sigue desde b;
  //  'cortar'    más rápido que a pie en línea recta: lo de antes se cierra y se sigue desde b, sin pintar el hueco.
  // (en 'pendiente' y 'cortar' el emparejador se cierra: antes, en directo, seguía y unía los dos lados por el mismo camino que se
  // acababa de rechazar —sin mirar la hora: el que pedía ir más rápido que a pie—, y luego el hueco se rellenaba otra vez)
  // Un tramo más rápido que a pie (la velocidad suavizada pasa de VMAX) desde «desde» ({ t, p }, la última lectura a pie) hasta la
  // lectura l, ya a pie otra vez: ¿fue un vehículo? Solo si duró más de RAPIDO_T s o recorrió más de RAPIDO_D m. Un pico corto es el
  // ruido del GPS y lo de antes y lo de después siguen unidos (antes, en directo, cualquier pico cerraba el emparejador y se perdía
  // el trozo: con el GPS realista, 1,4 puntos de cobertura). En vehículo, lo de antes se cierra y no se pinta el viaje
  const vehiculo = (desde, l) => !!desde && !!l && ((l.t - desde.t) / 1000 > SEG.RAPIDO_T || PM.geo.dist(desde.p, l.p) > SEG.RAPIDO_D);
  function decidirHueco(r, d, dt, a, b, conEmparejador) {
    if (conEmparejador && d <= SEG.SALTO_D && dt > 0 && dt <= SEG.CORTO_EMP) return 'emparejar';
    if (rutaValida(r, d, dt, a, b)) return 'ruta';
    if (d <= SEG.SALTO_D || rodeoCorto(r, a, b)) return 'emparejar';
    return demasiadoRapido(d, dt) ? 'cortar' : 'pendiente';
  }

  // ---------------- Emparejar las lecturas con las calles (map matching, 1-dic-2026) ----------------
  // En vez de pintar, lectura a lectura, la calle más cercana y lo que hay en línea recta hasta la siguiente (que en una esquina corta
  // en diagonal y pinta el arranque de la otra calle, y con el GPS rebotando en las fachadas se cuela la calle de al lado), se elige la
  // secuencia de calles más coherente con las lecturas Y con la red de calles (Viterbi, como los navegadores): cada lectura tiene sus
  // candidatos (la calle o camino de alrededor, en tu dirección) y pasar de uno a otro cuesta lo que se aparte el camino por las calles
  // de la distancia entre las dos lecturas. Se pinta el camino por las calles entre los elegidos. Lo pintado es para siempre: mejor acertar.
  // Versión 4 (tanda 4, 1-dic-2026):
  //  · MARGEN: cada lectura se decide cuando llegan las DOS siguientes (antes, una): ver por dónde sigues evita el «espolón» de los
  //    cruces (una lectura que cae en la calle lateral y la vuelta) y los fallos en las esquinas;
  //  · GIRO_U: un camino entre dos lecturas que da media vuelta (sale hacia atrás o llega dando la vuelta) cuesta más: es el espolón;
  //  · rutas más baratas (de ~50 búsquedas por lectura a ~12; 10 ms → 3 ms en el PC): entre tramos que se tocan, sin buscar; y una
  //    pareja que no puede ganar ni con el mejor camino posible, ni se busca. (AGRUPAR —un candidato por vía del mapa— se probó y se
  //    descartó: en un camino de montaña en zigzag, o con el GPS rebotando, se perdía el tramo bueno; queda como interruptor)
  // (SIGMA_SENDERO: bajo los árboles el GPS va peor y los caminos de un parque van a pocos metros unos de otros: ahí se fía menos de la
  // distancia y más de seguir por el mismo camino)
  // (RADIO 25 → 20, 7-dic-2026: medido en los 60 paseos del banco, lo pintado de más baja de 4,75 % a 4,59 % con la misma cobertura; con
  // un GPS que salta 30 m de lado cada 8 lecturas, de 8,8 % a 8,2 %, y la cobertura se sostiene porque una lectura suelta sin calle a
  // menos de 20 m ya no corta la cadena: SIN_CALLE_SUELTA)
  // (PUENTE: tras un corte de verdad —de la calle de antes a la nueva no hay camino por el mapa, como de la calzada de la Ronda de Sant
  // Ramon al Abat Escarré, que en el mapa no se tocan—, si lo último elegido está a PUENTE m o menos de la calle nueva, se pinta esa
  // calle desde donde entraste hasta la lectura, solo por ella. Antes la calle nueva empezaba en el tramo de la lectura)
  const EMP = { RADIO: 20, RADIO_AV: 40, SIGMA: 9, SIGMA_SENDERO: 14, BETA: 8, MAX_CAND: 8, PERP: 0.45, MARGEN: 2, GIRO_U: 2.5, AGRUPAR: false, QUIETO: 3, REBOTE: 20, SIN_CALLE_SUELTA: true, SUELTA_FINAL: 8, PUENTE: 30 };
  // mundo: { piecesNear(p, r), route(a, b, maxLen), tramo(id) }
  function emparejador(mundo) {
    let hist = [], fijo = null;   // hist: las lecturas aún sin decidir (las últimas MARGEN + 1), cada una con sus candidatos
    const est = { lecturas: 0, sinCalle: 0, rutas: 0, ms: 0, msMax: 0 };
    function candidatos(p, heading) {
      const hl = heading ? Math.hypot(heading[0], heading[1]) : 0, porVia = new Map();
      for (const pc of mundo.piecesNear(p, EMP.RADIO_AV)) {
        if (!pc.pts || pc.pts.length < 2) continue;
        const k = cercano(p, pc.pts);
        if (k.d > (pc.wide ? EMP.RADIO_AV : EMP.RADIO)) continue;
        const sg = pc.trail ? EMP.SIGMA_SENDERO : EMP.SIGMA;
        let e = -(k.d * k.d) / (2 * sg * sg);
        // (heading: [norte, este]; un tramo atravesado a tu marcha es poco probable, salvo en un cruce —ahí lo decide la red—)
        if (hl) { const c = Math.abs((k.dx * heading[1] + k.dy * heading[0]) / hl); if (c < EMP.PERP) e -= 2 * (EMP.PERP - c) / EMP.PERP; }
        const c = { pc, q: k.p, d: k.d, e, s: 0, from: null };
        // (de una misma vía, uno por cada sitio: un camino en zigzag que pasa dos veces cerca son dos candidatos, a más de 12 m)
        const clave = (EMP.AGRUPAR && pc.via) || pc.id, L = porVia.get(clave) || porVia.set(clave, []).get(clave);
        const ya = L.find((x) => PM.geo.dist(x.q, c.q) < 12);
        if (!ya) L.push(c); else if (c.e > ya.e) L[L.indexOf(ya)] = c;
      }
      return [...porVia.values()].flat().sort((a, b) => b.e - a.e).slice(0, EMP.MAX_CAND);
    }
    // el camino por las calles entre dos candidatos: entre tramos que se tocan, directo (sin buscar); si no, la red de calles
    function ruta(a, b) {
      const A = a.pc.pts, B = b.pc.pts;
      for (const u of [A[0], A[A.length - 1]]) for (const v of [B[0], B[B.length - 1]]) {
        if (PM.geo.dist(u, v) < 1) return { len: PM.geo.dist(a.q, u) + PM.geo.dist(u, b.q), pieces: [], path: [u], directa: true };
      }
      est.rutas++;
      const d = PM.geo.dist(a.q, b.q);
      return mundo.route(a.q, b.q, d * 2 + 60);
    }
    // ¿da media vuelta? (sale hacia atrás o llega dando la vuelta respecto a ir de a a b)
    function giroU(a, b, r) {
      if (!r || !r.path || !r.path.length) return false;
      const ab = dir(a.q, b.q), ini = r.path[Math.min(1, r.path.length - 1)], fin = r.path[Math.max(0, r.path.length - 2)];
      const d1 = PM.geo.dist(a.q, ini) > 2 ? dir(a.q, ini) : null, d2 = PM.geo.dist(fin, b.q) > 2 ? dir(fin, b.q) : null;
      return (d1 && d1[0] * ab[0] + d1[1] * ab[1] < -0.3) || (d2 && d2[0] * ab[0] + d2[1] * ab[1] < -0.3);
    }
    function transicion(a, b, d, cota) {
      if (a.pc === b.pc) return -Math.abs(PM.geo.dist(a.q, b.q) - d) / EMP.BETA;
      // (cota: lo que tendría que valer para ganar; el camino nunca es más corto que la recta: si ni así gana, no se busca)
      // (se probó un «salto a pie» entre dos calles a menos de 25-50 m sin camino por la red —cruzar una mediana—: con el GPS rebotando
      // saltaba a la calle paralela y pintaba de más; descartado el 7-dic-2026)
      const recta = PM.geo.dist(a.q, b.q);
      if (recta > d && -(recta - d) / EMP.BETA <= cota) return -Infinity;
      const r = ruta(a, b);
      if (!r) return -Infinity;
      return -Math.abs((r.len || 0) - d) / EMP.BETA - (giroU(a, b, r) ? EMP.GIRO_U : 0);
    }
    // los tramos entre el último elegido y el nuevo (el camino por las calles) y el nuevo
    function unir(a, b) {
      if (!b) return [];
      if (!a || a.pc === b.pc) return [b.pc];
      const r = ruta(a, b), out = [];
      // (sin pintar la vuelta si es un rodeo para el que cruzas una calle de través: Sant Boi, Benviure y la Ronda. Si pasas de una a otra
      // en oblicuo —dos calles que se juntan en una plaza del Gòtic, con el GPS rebotando—, la vuelta por la plaza sí es tu camino. Y en
      // los senderos tampoco: uno de montaña sube en zigzag y da esas vueltas)
      if (r && !r.directa && r.len <= PM.geo.dist(a.q, b.q) * 2 + 60 && !(cruzadas(a, b) && rodeo(r, a.q, b.q))) for (const id of r.pieces) { const pc = mundo.tramo(id); if (pc) out.push(pc); }
      out.push(b.pc);
      return out;
    }
    // ¿de la calle de a a la de b se pasa cruzando? Sí si se cruza alguna de las dos de través (de Benviure a la Ronda) o si se sigue
    // recto de una a otra cruzando las de en medio (del Carrer dels Canons al de l'Abat Escarré). No si se salta en oblicuo entre dos
    // calles que se juntan (en el Gòtic, de Bisbe a Paradís con el GPS rebotando: ahí la vuelta por la plaza sí es tu camino). Ni senderos
    function cruzadas(a, b) {
      if (a.pc.trail || b.pc.trail || PM.geo.dist(a.q, b.q) < 1) return false;
      const u = dir(a.q, b.q);
      const cos = [a, b].map((c) => { const k = cercano(c.q, c.pc.pts); return Math.abs(k.dx * u[0] + k.dy * u[1]); });
      return cos.some((x) => x < SEG.RODEO_CRUCE) || cos.every((x) => x > SEG.RODEO_RECTO);
    }
    // el puente tras un corte: de la calle nueva (b, con nombre), lo que va desde el punto más cercano a lo último elegido (a) hasta b,
    // por la propia calle y casi en línea recta. Nada si a queda a más de PUENTE m de ella
    function puente(a, b) {
      const nom = b.pc.nom;
      if (!EMP.PUENTE || !a || !nom || a.pc.nom === nom || a.pc.trail || b.pc.trail) return [];
      let e = null;
      for (const pc of mundo.piecesNear(a.q, EMP.PUENTE)) {
        if (pc.nom !== nom || !pc.pts || pc.pts.length < 2) continue;
        const k = cercano(a.q, pc.pts);
        if (k.d <= EMP.PUENTE && (!e || k.d < e.d)) e = { pc, q: k.p, d: k.d };
      }
      if (!e || e.pc === b.pc) return [];
      const recta = PM.geo.dist(e.q, b.q);
      if (recta > SEG.RODEO_D) return [];
      const r = mundo.route(e.q, b.q, recta * 1.3 + 10);
      if (!r || !r.pieces) return [];
      const L = r.pieces.map((id) => mundo.tramo(id)).filter(Boolean);
      return L.every((pc) => pc.nom === nom) ? [e.pc, ...L] : [];
    }
    let trasCorte = null, ultimoFijo = null;   // (lo último elegido antes de un corte de verdad, para el puente)
    const mejorDe = (cs) => cs.reduce((x, y) => (y.s > x.s ? y : x), cs[0]);
    // decide las lecturas más antiguas del historial siguiendo hacia atrás el mejor camino hasta la última; deja MARGEN sin decidir
    function decidir(dejar) {
      const ult = hist[hist.length - 1], vivos = ult.cs.filter((c) => isFinite(c.s));
      if (!vivos.length) return [];
      const camino = new Array(hist.length);
      for (let c = mejorDe(vivos), i = hist.length - 1; c && i >= 0; c = c.from, i--) camino[i] = c;
      const out = [];
      while (hist.length > dejar) {
        const elegido = camino.shift();
        hist.shift();
        if (elegido) {
          if (!fijo && trasCorte) { for (const pc of puente(trasCorte, elegido)) out.push(pc); trasCorte = null; }
          for (const pc of unir(fijo, elegido)) out.push(pc); fijo = elegido;
        }
      }
      return out;
    }
    let suelta = null;   // (una lectura sin camino desde la cadena, esperando a ver si es un rebote)
    let sinCalleSeguidas = 0;   // (lecturas seguidas sin ninguna calle cerca)
    // puntúa los candidatos de una lectura nueva desde la última de la cadena; ¿hay algún camino posible?
    function enlazar(ant, cs, p) {
      const d = PM.geo.dist(ant.p, p);
      const previos = ant.cs.filter((a) => isFinite(a.s)).sort((x, y) => y.s - x.s);
      for (const b of cs) {
        let best = -Infinity, from = null;
        for (const a of previos) {
          if (a.s + 0 <= best) break;   // (ordenados: ninguno de los que quedan puede ganar)
          const v = a.s + transicion(a, b, d, best - a.s);
          if (v > best) { best = v; from = a; }
        }
        b.s = best + b.e; b.from = from;
      }
      return cs.some((b) => isFinite(b.s));
    }
    // la lectura entra en la cadena; se deciden las que ya tienen MARGEN lecturas detrás
    function empujar(p, cs) {
      const tope = mejorDe(cs.filter((b) => isFinite(b.s))).s;
      for (const c of cs) c.s = isFinite(c.s) ? c.s - tope : -Infinity;   // (sin que los números crezcan sin fin)
      hist.push({ p, cs });
      return hist.length > EMP.MARGEN + 1 ? decidir(EMP.MARGEN + 1) : [];
    }
    return {
      est,
      // una lectura (p, rumbo): devuelve los tramos a pintar ya decididos
      leer(p, heading) {
        const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
        try {
          est.lecturas++;
          if (!posOk(p)) return [];   // (una lectura imposible no cuenta)
          // (parado —un semáforo—, el GPS tiembla y cada lectura «apunta» a un sitio distinto: hasta moverte QUIETO m de la última usada,
          // no se le hace caso; antes el temblor podía llevar el emparejado a la calle lateral del cruce)
          if (hist.length && PM.geo.dist(hist[hist.length - 1].p, p) < EMP.QUIETO) return [];
          // (rebote: la lectura anterior se fue REBOTE m o más y esta vuelve cerca de la de antes —aunque el móvil la diera por precisa—:
          // la anterior se descarta y se sigue desde la de antes. Se puede porque aún no estaba decidida)
          if (hist.length >= 2) {
            const a = hist[hist.length - 2].p, b = hist[hist.length - 1].p, ab = PM.geo.dist(a, b), bp = PM.geo.dist(b, p);
            if (ab >= EMP.REBOTE && bp >= EMP.REBOTE && PM.geo.dist(a, p) < Math.min(ab, bp) * 0.5) { hist.pop(); est.rebotes = (est.rebotes || 0) + 1; }
          }
          const cs = candidatos(p, heading);
          // sin calles cerca: UNA lectura suelta así es un rebote del GPS en las fachadas (se ignora y la cadena sigue: antes se cerraba
          // y lo de antes y lo de después ya no se unían por las calles); dos seguidas, ya no hay calle: se cierra lo que había
          if (!cs.length) { est.sinCalle++; if (++sinCalleSeguidas === 1 && hist.length && !suelta && EMP.SIN_CALLE_SUELTA) return []; suelta = null; return this.vaciar(); }
          sinCalleSeguidas = 0;
          if (!hist.length) { for (const c of cs) c.s = c.e; hist.push({ p, cs }); return []; }
          if (enlazar(hist[hist.length - 1], cs, p)) { suelta = null; return empujar(p, cs); }
          // ningún camino posible desde lo anterior. Puede ser un rebote del GPS (una lectura suelta en la calle de al lado, que no
          // conecta): se espera a la siguiente. Si la siguiente vuelve a la cadena, ésta se descarta; si tampoco conecta, el corte es de
          // verdad: se cierra lo de antes y se sigue desde la lectura suelta
          if (!suelta) { for (const c of cs) { c.s = c.e; c.from = null; } suelta = { p, cs }; est.rebotes = (est.rebotes || 0) + 1; return []; }
          const s0 = suelta, out = this.vaciar(), antes = ultimoFijo;   // (vaciar también la borra: se guarda antes)
          trasCorte = antes;
          for (const c of s0.cs) { c.s = c.e; c.from = null; }
          hist.push(s0);
          if (enlazar(s0, cs, p)) return out.concat(empujar(p, cs));
          hist = []; for (const c of cs) { c.s = c.e; c.from = null; } hist.push({ p, cs });
          return out;
        } finally {
          const ms = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
          est.ms += ms; if (ms > est.msMax) est.msMax = ms;
        }
      },
      // al terminar (o al cortarse el recorrido): lo que quedaba se decide con lo que hay
      vaciar() {
        const out = hist.length ? decidir(0) : [];
        // una lectura suelta que nadie llegó a confirmar (el paseo se acabó o se cortó): si está pegada a una calle (a menos de
        // SUELTA_FINAL m) no es un rebote —esos caen lejos de las calles—: se pinta esa calle, sin unirla por ningún camino.
        // (Sant Boi con el GPS en el bolsillo: la última lectura, a 4 m del Carrer de l'Abat Escarré, no se pintaba)
        if (suelta && EMP.SUELTA_FINAL) { const c = suelta.cs.reduce((x, y) => (!x || y.d < x.d ? y : x), null); if (c && c.d <= EMP.SUELTA_FINAL) { for (const pc of puente(fijo, c)) out.push(pc); out.push(c.pc); } }
        ultimoFijo = fijo; hist = []; fijo = null; suelta = null; sinCalleSeguidas = 0; trasCorte = null;   // (una lectura suelta sin confirmar al final no se pinta: no se sabe si era un rebote)
        return out;
      },
      cortar() { hist = []; fijo = null; suelta = null; sinCalleSeguidas = 0; trasCorte = null; ultimoFijo = null; },
    };
  }

  // ---------------- Simular un paseo entero ----------------
  // Lo mismo que hace main.js en directo con cada lectura (seguidor + tramosEn + caminos por las calles en los huecos + la otra mitad
  // de la calle), sin pantalla: lo usan la colección de referencia (tests/pintado.mjs), el informe de cambios del motor
  // (scripts/pintado/informe-cambios.mjs) y los informes de paseos reales. mundo: { piecesNear(p, r), route(a, b, maxLen), gemelasDe(pc) }.
  // lecturas: [{ p: [lat, lon], t: ms, acc? }]. Devuelve el Set de los tramos pintados
  // op.emparejar: false = el pintado de antes (la calle más cercana en cada paso, en línea recta); por defecto, emparejando
  function simular(lecturas, mundo, op = {}) {
    const pintados = new Set(), emp = op.emparejar !== false && mundo.tramo ? emparejador(mundo) : null;
    const marcar = (pc) => {
      if (!pc || pintados.has(pc.id)) return;
      pintados.add(pc.id);
      if (mundo.gemelasDe && !pc.trail) for (const g of mundo.gemelasDe(pc)) pintados.add(g.id);
    };
    const pintar = (q, heading) => {
      const cerca = mundo.piecesNear(q, R.AVENIDA).map((pc) => [pc, PM.geo.distToPolyline(q, pc.pts)]);
      for (const pc of tramosEn(q, heading, cerca).lista) marcar(pc);
    };
    let prev = null, vel = 0, vels = [], rapido = null, antesSalto = null;   // (antesSalto: la última lectura antes de un salto del GPS)
    const cerrar = () => { if (emp) emp.vaciar().forEach(marcar); };
    for (const l of lecturas) {
      if (!l || !posOk(l.p) || (l.acc != null && l.acc > 35)) continue;   // (imposibles y flojas: no pintan, como en directo)
      if (!prev) { if (emp) emp.leer(l.p, null).forEach(marcar); else pintar(l.p, null); prev = l; continue; }
      if (antesSalto && vuelveDelSalto(antesSalto, prev, l)) prev = antesSalto;
      antesSalto = null;
      const d = PM.geo.dist(prev.p, l.p), dt = (l.t - prev.t) / 1000, ps = paso(d, dt);
      const a = prev; prev = l;
      if (dt > 0 && ps.salto) antesSalto = a;
      if (!(dt > 0) || ps.salto || ps.deriva) continue;
      vel = velocidadMedia(vel, ps.v, dt);
      // (más rápido que a pie, o un hueco largo más rápido que tu paso —el autobús—: como en directo, lo de antes se cierra y no se pinta)
      if (muestraDePaso(dt, ps.v)) { vels.push(ps.v); if (vels.length > 300) vels.shift(); }
      if (esVehiculo(d, dt, velocidadPersona(vels))) { cerrar(); rapido = null; continue; }
      if (vel > SEG.VMAX) { if (!rapido) rapido = { t: a.t, p: a.p }; continue; }
      if (rapido) { if (vehiculo(rapido, l)) cerrar(); rapido = null; }
      const heading = [l.p[0] - a.p[0], (l.p[1] - a.p[1]) * Math.cos(l.p[0] * RAD)];
      if (esHueco(d) && mundo.route) {
        const r = mundo.route(a.p, l.p, maxRuta(d)), que = decidirHueco(r, d, dt, a.p, l.p, !!emp);
        if (que === 'ruta') {
          cerrar();   // (lo de antes del hueco se cierra; el hueco va por su camino)
          for (const id of r.pieces) marcar(mundo.tramo ? mundo.tramo(id) : { id });
          if (emp) emp.leer(l.p, heading).forEach(marcar); else pintar(l.p, heading);
          continue;
        }
        // (pendiente: en directo espera más calles y, al final, lo que encaje con la recta; aquí ya están todas: no se pinta)
        if (que === 'pendiente' || que === 'cortar') { cerrar(); if (emp) emp.leer(l.p, heading).forEach(marcar); continue; }
      }
      if (emp) { emp.leer(l.p, heading).forEach(marcar); continue; }
      const pasos = Math.ceil(d / 4);
      for (let i = 1; i <= pasos; i++) pintar(PM.geo.lerp(a.p, l.p, i / pasos), heading);
    }
    if (emp) emp.vaciar().forEach(marcar);
    return pintados;
  }

  return { R, SEG, posOk, cercano, dir, aceraDe, esquinaDe, trozosDeCamino, esAceraTramo, gemelas, tramosEn,
    paso, velocidadMedia, vuelveDelSalto, muestraDePaso, velocidadPersona, esVehiculo, esHueco, maxRuta, rutaValida, rodeo, rodeoCorto, demasiadoRapido, decidirHueco, vehiculo, simular, emparejador, EMP, VERSION: 9 };
})();
PM.pintado = motor;
if (typeof module !== 'undefined' && module.exports) module.exports = motor;
})(typeof window !== 'undefined' ? window : globalThis);
