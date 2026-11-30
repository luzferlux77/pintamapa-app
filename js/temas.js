// PintaMapa — colecciones temáticas de cada ciudad (mejoras de enganche, fase 3, 30-nov-2026)
// «⛪ Iglesias de Cornellà 4/6», «🌉 Puentes de Sevilla 2/5»… Salen de la lista FIJA del álbum de la ciudad (los mismos lugares
// para todos) y solo cuando el tema tiene entre 2 y 25 lugares: con uno no es una colección y con más no se acaba nunca.
// Completar una da premio y celebración (main.js); la carta nueva dice cómo va la suya; el álbum las enseña en «Colecciones».
PM.temas = (function () {
  const TEMAS = [
    { id: 'iglesias', icon: '⛪', nombre: 'Iglesias de {c}', kinds: ['Iglesia', 'Iglesia principal', 'Basílica', 'Catedral', 'Ermita / Monasterio'] },
    { id: 'templos', icon: '🕌', nombre: 'Templos de {c}', kinds: ['Templo'] },
    { id: 'museos', icon: '🖼️', nombre: 'Museos de {c}', kinds: ['Museo'] },
    { id: 'castillos', icon: '🏰', nombre: 'Castillos y palacios de {c}', kinds: ['Castillo', 'Palacio'] },
    { id: 'torres', icon: '🗼', nombre: 'Torres y puertas de {c}', kinds: ['Torre / Puerta'] },
    { id: 'historia', icon: '🗿', nombre: 'Historia de {c}', kinds: ['Monumento', 'Ruinas', 'Lugar histórico', 'Memorial'] },
    { id: 'patrimonio', icon: '🏠', nombre: 'Patrimonio de {c}', kinds: ['Patrimonio', 'Molino'] },
    { id: 'puentes', icon: '🌉', nombre: 'Puentes de {c}', kinds: ['Puente'] },
    { id: 'plazas', icon: '🏙️', nombre: 'Plazas y calles de {c}', kinds: ['Plaza', 'Calle emblemática'] },
    { id: 'fuentes', icon: '⛲', nombre: 'Fuentes de {c}', kinds: ['Fuente'] },
    { id: 'verde', icon: '🌳', nombre: 'Parques y miradores de {c}', kinds: ['Parque', 'Mirador', 'Zoo / Acuario'] },
    { id: 'escena', icon: '🎭', nombre: 'Teatros y cultura de {c}', kinds: ['Teatro', 'Biblioteca', 'Plaza de toros'] },
    { id: 'mercados', icon: '🛒', nombre: 'Mercados y comercios de {c}', kinds: ['Mercado', 'Comercio emblemático'] },
    { id: 'arte', icon: '🎨', nombre: 'Arte urbano de {c}', kinds: ['Arte urbano'] },
    { id: 'deporte', icon: '🏟️', nombre: 'Estadios de {c}', kinds: ['Estadio', 'Campo de fútbol'] },
  ];
  const MIN = 2, MAX = 25;   // (Cornellà: casi todos sus temas tienen 2; su patrimonio, 21)
  const cache = new Map();   // ciudad -> { t, temas: [{ id, icon, nombre, got, total, tengo: [ids], faltan: [{name, emoji, pos}] }] }
  const temaDe = (kind) => TEMAS.find((t) => t.kinds.includes(kind)) || null;
  // premio al completar: más cuanto más grande es la colección
  const premio = (total) => 300 + total * 100;

  async function calcular(city) {
    if (!city || !PM.world || !PM.world.albumDe || !PM.album || !PM.state) return null;
    const A = await PM.world.albumDe(city);
    if (!A || !A.l || !A.l.length || A.parcial) return null;   // (sin la lista fija de la ciudad no hay colecciones: nada inventado)
    const E = PM.album.enlazar(A, PM.state.data.landmarks || {}, city);
    const temas = [];
    for (const t of TEMAS) {
      const L = E.principal.filter((e) => t.kinds.includes(e.kind));
      if (L.length < MIN || L.length > MAX) continue;
      // (corto: el tema sin la ciudad —«Iglesias»—, para la lista del álbum, que ya va agrupada por ciudad)
      const corto = PM.t(t.nombre, { c: '' }).replace(/\s+(de|of|d’|d')\s*$/i, '').trim();
      temas.push({ id: t.id, icon: t.icon, nombre: PM.t(t.nombre, { c: city }), corto, got: L.filter((e) => e.id).length, total: L.length,
        tengo: L.filter((e) => e.id).map((e) => e.id), faltan: L.filter((e) => !e.id).map((e) => ({ name: e.name, emoji: e.emoji, pos: e.pos, must: !!e.must })) });
    }
    const r = { t: Date.now(), temas };
    cache.set(city, r);
    return r;
  }
  // la línea de la carta nueva (síncrona: usa lo calculado al capturar)
  function linea(rec) {
    const t = rec && temaDe(rec.kind), c = rec && cache.get(rec.city);
    const x = t && c && c.temas.find((y) => y.id === t.id);
    if (!x) return '';
    return x.got >= x.total ? `${x.icon} ${PM.t('¡Colección completa: {n}!', { n: x.nombre })}`
      : `${x.icon} ${x.nombre}: ${x.got}/${x.total}` + (x.total - x.got <= 2 ? ' · ' + (x.total - x.got === 1 ? PM.t('¡te falta 1!') : PM.t('¡te faltan {n}!', { n: x.total - x.got })) : '');
  }
  // tras conseguir una carta: se recalcula su ciudad y se devuelven las colecciones que se acaban de completar (una vez cada una)
  async function trasCaptura(rec) {
    if (!rec || !rec.city) return [];
    const r = await calcular(rec.city).catch(() => null);
    if (!r) return [];
    const s = PM.state.data, hechos = s.temasHechos || (s.temasHechos = {}), nuevos = [];
    for (const x of r.temas) {
      const k = rec.city + '|' + x.id;
      if (x.got >= x.total && !hechos[k]) { hechos[k] = Date.now(); nuevos.push(Object.assign({ pts: premio(x.total) }, x)); }
    }
    return nuevos;
  }
  return { TEMAS, MIN, MAX, calcular, linea, trasCaptura, cache, temaDe, premio };
})();
