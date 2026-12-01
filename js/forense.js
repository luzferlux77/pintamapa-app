// PintaMapa — revisión forense del paseo (al terminar, y una vez con el último paseo al abrir la app).
// Lo pidió el usuario (22-nov-2026, paseo de 3 h 51 min y 18 km): «un motor post paseo que revise todo el trazado a nivel forense,
// que pinte lo que falte y que resuelva el GPS». Aquel paseo perdió 1,4 km: 14 minutos sin satélites (posiciones de antena,
// de 200 a 758 m de error) y, al volver la señal, el hueco se dio por perdido.
//
// Durante el paseo la app decide sobre la marcha con lo que le llega. Al terminar se sabe TODO: el diario GPS nativo tiene cada
// posición que dio el móvil (también las que no llegaron a la app, congelada en el bolsillo, y las flojas), y las pausas están
// apuntadas. Aquí se rehace el recorrido con todo eso:
//   1. las posiciones precisas (≤ 35 m) del diario que no entraron en el recorrido, se meten en su sitio por la hora;
//   2. cada corte se mira de nuevo: pausa (no se toca), vehículo (no se toca), parado (nada que pintar) o andando sin señal
//      (lecturas flojas o ninguna, a paso de persona): se quita el corte y el repaso lo rellena por las calles (estimado);
//   3. el recorrido nuevo se repasa entero (repasoPendiente en main.js): se pinta lo que falte, con sus calles cargadas.
// Lógica pura (sin mapa ni pantalla): devuelve el recorrido nuevo y el informe. La usa main.js; las pruebas, en robustez.
(function () {
  const raiz = typeof window !== 'undefined' ? window : globalThis;
  const PM = raiz.PM = raiz.PM || {};
  // (el paso de la persona y el vehículo: los del seguidor del motor de pintado, los mismos que en directo)
  const MP = PM.pintado || (typeof require === 'function' ? require('./pintado.js') : null);

  // filas: las del diario (PM.filasDiarioGps: { t, la, lo, a, s }) · track: el del paseo ([lat, lon, segundos desde start, alt?] o
  // null de corte) · start: hora de inicio (ms) · pausas: [[desde, hasta]] (ms; las de paseos de antes no las traen)
  // dist(a, b): metros · maxSpeed: m/s (lo más rápido a pie, 20 km/h)
  function reconstruir({ filas, track, start, end, pausas, maxSpeed = 5.6, dist }) {
    const abs = (p) => start + p[2] * 1000;
    const orig = (track || []).filter(Boolean).map((p) => ({ p: [p[0], p[1]], t: abs(p), alt: p[3], de: 't' })).sort((x, y) => x.t - y.t);
    const finTrack = orig.length ? orig[orig.length - 1].t + 120000 : Infinity;
    const fin = end && isFinite(end) ? Math.max(finTrack, end + 120000) : finTrack;
    const rows = (filas || []).filter((f) => f.t >= start && f.t <= fin && isFinite(f.la) && isFinite(f.lo)).sort((x, y) => x.t - y.t);
    const conPausas = Array.isArray(pausas);
    const P = (pausas || []).map(([a, b]) => [a, b || Infinity]);
    const pausado = (t0, t1) => P.some(([a, b]) => a < t1 && b > t0 && Math.min(t1, b) - Math.max(t0, a) >= 0.5 * (t1 - t0));

    // 1) posiciones precisas del diario en vehículo (más de 20 km/h, medido en ventanas de 10 s o más, o por su velocidad): fuera
    // (si solo hay un salto puntual al salir de metro/bus y la siguiente lectura ya va andando, no descartamos el punto de llegada)
    const buenas = rows.filter((f) => f.a <= 35), flojas = rows.filter((f) => f.a > 35 && f.a <= 800);
    const enCoche = new Set();
    for (let i = 0, j = 0; i < buenas.length; i++) {
      while (j < i && buenas[i].t - buenas[j + 1].t >= 10000) j++;
      const dt = (buenas[i].t - buenas[j].t) / 1000;
      const rapidoPrev = dt >= 10 && dist([buenas[j].la, buenas[j].lo], [buenas[i].la, buenas[i].lo]) / dt > maxSpeed;
      let sigueAndando = false;
      if (rapidoPrev && i + 1 < buenas.length) {
        const dtNext = (buenas[i + 1].t - buenas[i].t) / 1000;
        if (dtNext >= 2 && dtNext <= 30 && dist([buenas[i].la, buenas[i].lo], [buenas[i + 1].la, buenas[i + 1].lo]) / dtNext <= maxSpeed) sigueAndando = true;
      }
      if ((buenas[i].s != null && buenas[i].s > maxSpeed) || (rapidoPrev && !sigueAndando)) enCoche.add(buenas[i]);
    }
    // 2) recorrido + lo que faltaba del diario (si no hay un punto del recorrido a menos de 3 s), en orden de hora
    const ts = orig.map((q) => q.t);
    const cerca = (t) => { let lo = 0, hi = ts.length; while (lo < hi) { const m = (lo + hi) >> 1; if (ts[m] < t) lo = m + 1; else hi = m; } return (lo < ts.length && ts[lo] - t <= 3000) || (lo > 0 && t - ts[lo - 1] <= 3000); };
    const todos = orig.slice();
    for (const f of buenas) if (!enCoche.has(f) && !(conPausas && pausado(f.t, f.t + 1)) && !cerca(f.t)) todos.push({ p: [f.la, f.lo], t: f.t, de: 'd' });
    todos.sort((x, y) => x.t - y.t);
    // 2b) rebotes: una posición del DIARIO que se va lejos y vuelve en poco tiempo (las de antes y después, juntas): fuera, o se
    // pintaría la calle de al lado. Solo las del diario: las del recorrido ya pasaron el filtro de rebotes en directo, y una ida y
    // vuelta de verdad —45 m hasta un lugar o una calle sin salida, con un punto cada 30 s— no es un rebote (auditoría v0.9.29, FOR-01)
    let rebotes = 0;
    for (let i = 1; i < todos.length - 1; i++) {
      const a = todos[i - 1], m = todos[i], b = todos[i + 1];
      if (m.de !== 'd' || b.t - a.t > 60000) continue;
      const am = dist(a.p, m.p), mb = dist(m.p, b.p), ab = dist(a.p, b.p);
      if (am > 40 && mb > 40 && ab < 0.5 * Math.min(am, mb)) { todos.splice(i, 1); i--; rebotes++; }
    }
    // 2b2) deriva en parado: el mismo filtro que onMove aplica en directo (< 0,2 m/s y < 40 m) sobre las filas del diario
    // (sin esto, las lecturas que onMove descartó adrede en parado se reinyectaban al acabar, inflando metros y «recuperadas»;
    // si justo después el usuario reanuda la marcha —siguiente lectura en <= 30 s a >= 0,4 m/s—, se conserva el punto de salida)
    const limpios = [];
    for (let i = 0; i < todos.length; i++) {
      const m = todos[i], prev = limpios[limpios.length - 1];
      if (m.de === 'd' && prev) {
        const dt = (m.t - prev.t) / 1000, d = dist(prev.p, m.p);
        if (dt > 0 && d < 40 && d / dt < 0.2) {
          const next = todos[i + 1];
          const dtNext = next ? (next.t - m.t) / 1000 : 0;
          const sigueAndando = dtNext > 0 && dtNext <= 30 && dist(m.p, next.p) / dtNext >= 0.4;
          if (!sigueAndando) continue;
        }
      }
      limpios.push(m);
    }

    // 2c) el paso de ESTA persona: la mediana de su velocidad andando (tramos de 3-30 s del recorrido). Un hueco largo a más de 1,6
    // veces su paso (como mínimo 9 km/h, como mucho maxSpeed) no es andando: el autobús o el metro de 1-2 paradas, con la espera,
    // van a 12-20 km/h y bajo tierra no dan ninguna lectura. Antes se rellenaba por las calles y sumaba sus km al paseo; un corredor
    // sigue cubierto, porque su propio paso es alto (auditoría v0.9.29, FOR-02)
    const vels = [];
    for (let i = 1; i < orig.length; i++) {
      const dt = (orig[i].t - orig[i - 1].t) / 1000;
      const v = dist(orig[i - 1].p, orig[i].p) / dt;
      if (MP.muestraDePaso(dt, v) && v <= maxSpeed) vels.push(v);
    }
    const vPersona = Math.min(maxSpeed, MP.velocidadPersona(vels));

    // 3) cada paso entre dos posiciones seguidas: ¿se sigue, o es un corte de verdad?
    const informe = { recuperadas: 0, rebotes, huecos: [], pausas: 0, vehiculo: 0, parado: 0, sinDatos: 0, metros: 0, vPersona: +vPersona.toFixed(2) };
    const out = [], minDe = (t) => Math.round((t - start) / 60000);
    let ult = null;   // (el último punto guardado: de 8 en 8 m, como al andar; los del recorrido, siempre)
    const largo = (tr) => { let m = 0, a = null; for (const q of tr) { if (!q) { a = null; continue; } if (a) { const d = dist(a, q); if (d < 3000) m += d; } a = q; } return m; };
    const punto = (q) => { const x = [+q.p[0].toFixed(6), +q.p[1].toFixed(6), Math.round((q.t - start) / 1000)]; if (q.alt != null) x.push(q.alt); return x; };
    for (let i = 0; i < limpios.length; i++) {
      const b = limpios[i], a = limpios[i - 1];
      if (a) {
        const d = dist(a.p, b.p), dt = (b.t - a.t) / 1000;
        let corte = false;
        if (conPausas && dt > 30 && pausado(a.t, b.t)) { corte = true; informe.pausas++; }
        else if ((dt >= 10 || d > 60) && dt > 0 && d / dt > maxSpeed) { corte = true; informe.vehiculo++; }
        else if (MP.esVehiculo(d, dt, vPersona)) { corte = true; informe.vehiculo++; }   // (más rápido que tu paso: FOR-02)
        else if ((dt > 60 && d > 40) || dt > 300) {
          // hueco: ¿hubo lecturas del GPS entre medias? (flojas: el GPS seguía, sin satélites; ninguna: apagado o sin datos)
          const entre = flojas.filter((f) => f.t > a.t && f.t < b.t);
          // (parado: nada que pintar; si fue un rato largo —una pausa de un paseo de antes, un bar—, el recorrido queda cortado)
          // (cada hueco lleva sus dos extremos, sus horas y las lecturas flojas de entre medias: con ellas main.js elige el camino
          // por las calles que mejor encaja —rutaDeHueco—)
          const h = (tipo) => ({ desde: minDe(a.t), hasta: minDe(b.t), m: Math.round(d), tipo, a: a.p, b: b.p, ta: a.t, tb: b.t, vMax: vPersona, guias: entre.map((f) => [f.la, f.lo, Math.round(f.a), f.t]) });
          if (d < 100) { informe.parado++; if (dt > 300) corte = true; }
          else if (entre.length) informe.huecos.push(h('sin satélites'));
          // (sin ninguna lectura, como en directo —main.js, vuelta larga—: más de 20 min sin la app no se adivina por dónde
          // fuiste; antes se rellenaba cualquier hueco por la ruta más corta y sumaba km no andados: auditoría v0.9.43, GPS-01)
          else if (conPausas && dt <= 20 * 60) informe.huecos.push(h('sin datos'));
          // (un paseo de antes no tiene sus pausas apuntadas: un hueco sin ninguna lectura puede ser una pausa, y en pausa no se
          // pinta nada. Se deja como estaba)
          else { corte = true; informe.sinDatos++; }
        }
        if (corte && out.length && out[out.length - 1] !== null) { out.push(null); ult = null; }
      }
      if (b.de === 't' || !ult || dist(ult.p, b.p) >= 8 || i === limpios.length - 1) { out.push(punto(b)); ult = b; if (b.de === 'd') informe.recuperadas++; }
    }
    if (out.length && out[out.length - 1] === null) out.pop();
    informe.metros = Math.max(0, Math.round(largo(out) - largo(track || [])));
    return { track: out, informe };
  }

  // Lo que hizo el motor de reconexión del GPS (scripts/nativo/PmMotorGps.java) durante el paseo, de su diario (PmSystem.eventosGps:
  // filas «hora,qué,detalle»): cuántas veces se quedó sin GPS, cuántas lo reinició (apagar y encender la ubicación) o avisó, y la
  // causa de cada hueco (los huecos llevan ta/tb: se mira lo que pasó entre medias, con medio minuto de margen)
  function motor(texto, start, huecos, end) {
    const ev = [], tope = end && isFinite(end) ? end + 60000 : Infinity;
    for (const l of String(texto || '').split('\n')) {
      const i = l.indexOf(','), j = l.indexOf(',', i + 1);
      if (i <= 0 || j < 0) continue;
      const t = +l.slice(0, i);
      if (isFinite(t) && t >= start && t <= tope) ev.push([t, l.slice(i + 1, j), l.slice(j + 1).trim()]);
    }
    const n = (q) => ev.filter((e) => e[1] === q).length;
    const arr = ev.filter((e) => e[1] === 'arranca').pop();
    const r = { sinGps: n('sin-gps'), pausasGps: n('pausa-gps'), reinicios: n('reinicia-ubicacion'), avisos: n('aviso'), recuperado: n('recuperado'), apagada: n('ubicacion-apagada'),
      fallos: n('reinicio-falla') + n('chip-falla'), puedeReiniciar: arr ? /reinicio sí/.test(arr[2]) : null,
      eventos: ev.slice(-300).map(([t, q, d]) => [Math.round((t - start) / 1000), q, d.slice(0, 80)]) };
    for (const h of huecos || []) {
      const dentro = [...new Set(ev.filter((e) => e[0] >= h.ta - 30000 && e[0] <= h.tb + 30000).map((e) => e[1]))];
      if (!dentro.length) continue;
      h.motor = dentro;
      h.causa = dentro.includes('ubicacion-apagada') ? 'ubicación apagada'
        : dentro.includes('reinicia-ubicacion') ? 'GPS atascado: reiniciado'
        : dentro.includes('pausa-gps') && dentro.includes('recuperado') ? 'GPS atascado: reiniciado (soltándolo)'
        : dentro.includes('aviso') ? 'GPS atascado: avisado'
        : dentro.includes('sin-gps') ? 'sin GPS' : null;
    }
    return r;
  }

  PM.forense = { reconstruir, motor };
  if (typeof module !== 'undefined') module.exports = PM.forense;
})();
