// PintaMapa — cartas coleccionables: anverso con la foto a sangre, el nombre, el tipo con su color, los puntos, por qué merece
// la pena y su historia; reverso con el sello de conquista; holograma por capas (más cuanto más rara) que sigue al ratón o a la
// inclinación del móvil; se voltea al tocarla. Se usa en la app y en «Mi progreso».
PM.tcg = (function () {
  const esc = (t) => String(t == null ? '' : t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  // (peticiones a Wikidata/Wikipedia con tiempo máximo, como el resto de la app: sin red, el texto de la carta se quedaba
  // esperando para siempre —auditoría v0.9.43—)
  const conTope = () => (typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? { signal: AbortSignal.timeout(15000) } : {});
  // El nombre de la carta NUNCA se corta (petición del usuario, 13-nov-2026: salía «Torre de telecomunicaciones de…»). Se
  // calcula el tamaño de letra por su longitud, simulando el salto de línea palabra a palabra: en 2 líneas si cabe sin
  // bajar mucho la letra; si no, en 3. Como depende solo del texto, sale igual en la carta grande, en las miniaturas del
  // álbum y en la imagen para compartir. porLinea = letras que caben en una línea con la letra a tamaño normal.
  function lineasDe(txt, cabe) {
    let n = 1, ancho = 0;
    for (const w of String(txt).split(/\s+/).filter(Boolean)) {
      if (w.length > cabe) return 99;   // (una palabra que no cabe ni sola: hay que bajar la letra)
      if (!ancho) ancho = w.length; else if (ancho + 1 + w.length <= cabe) ancho += 1 + w.length; else { n++; ancho = w.length; }
    }
    return n;
  }
  function tamTitulo(txt, porLinea) {
    for (const [lineas, desde, hasta] of [[2, 1, 0.74], [3, 0.9, 0.5]]) {
      for (let k = desde; k >= hasta - 1e-9; k -= 0.02) if (lineasDe(txt, porLinea / k) <= lineas) return +k.toFixed(2);
    }
    return 0.5;
  }
  // (una foto de Commons con apóstrofo —«Sant Pere d'Or.jpg»— rompía el url('…') y la carta salía sin foto)
  const cssUrl = (u) => String(u).replace(/'/g, '%27').replace(/\\/g, '%5C');

  // "Tipos" según la clase de sitio: color de la carta y orbe
  // (t1/t2 = degradado vivo del tipo; p1/p2 = el panel oscuro del mismo tono donde se funde la foto —22-dic-2026—; ic = su símbolo; tr = su icono de línea)
  const TYPES = {
    ayto:     { name: 'Gobierno',  ic: '🏛️', t1: '#ffb300', t2: '#ff5e00', p1: '#5a3206', p2: '#2b1703', tr: 'M4 9.5 12 4l8 5.5M5 20h14M6.5 17v-6M10.2 17v-6M13.8 17v-6M17.5 17v-6', orb: '#e0a400', kinds: ['Ayuntamiento'] },
    templo:   { name: 'Espíritu',  ic: '🕊️', t1: '#a855f7', t2: '#ec4899', p1: '#47186f', p2: '#210a38', tr: 'M12 2.5v4M10.2 4.2h3.600M6 20.500V12.500a6 6 0 0 1 12 0v8zM12 20.500v-5', orb: '#8b5cf6', kinds: ['Iglesia', 'Iglesia principal', 'Basílica', 'Catedral', 'Templo', 'Ermita / Monasterio'] },
    historia: { name: 'Historia',  ic: '🏰', t1: '#f97316', t2: '#b45309', p1: '#642a0d', p2: '#2e1205', tr: 'M5 20.500V5h3v2.500h2.500V5h3v2.500H16V5h3v15.500zM10 20.500v-4a2 2 0 0 1 4 0v4', orb: '#a16207', kinds: ['Castillo', 'Palacio', 'Patrimonio', 'Molino', 'Monumento', 'Torre / Puerta', 'Puente', 'Ruinas', 'Lugar histórico', 'Memorial'] },
    cultura:  { name: 'Cultura',   ic: '🎭', t1: '#06b6d4', t2: '#3b5bf6', p1: '#0b3f74', p2: '#061d3b', tr: 'M4 5h16v14H4zM7.500 15.500l3-4 2.500 3 1.700-2 2.300 3zM15.500 8.800h.010', orb: '#2563eb', kinds: ['Museo', 'Teatro', 'Plaza de toros', 'Biblioteca', 'Universidad', 'Estudio de televisión'] },
    deporte:  { name: 'Deporte',   ic: '⚽', t1: '#ff3d3d', t2: '#ff9a1f', p1: '#6e1a12', p2: '#330a06', tr: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 8.200l3.600 2.600-1.400 4.200H9.800l-1.400-4.200zM12 3v5.200M20.500 9.500l-4.900 1.300M17.300 19.200 14.200 15M6.700 19.200 9.800 15M3.500 9.500l4.900 1.300', orb: '#e53e1f', kinds: ['Estadio', 'Campo de fútbol'] },
    verde:    { name: 'Naturaleza', ic: '🌿', t1: '#22c55e', t2: '#0d9488', p1: '#0b5238', p2: '#04281b', tr: 'M5 19c0-9 5-14 15-14 0 10-5 15-14 14M5 20.500c1.500-5 4.500-8 9-10', orb: '#16a34a', kinds: ['Parque', 'Mirador', 'Zoo / Acuario'] },
    ciudad:   { name: 'Ciudad',    ic: '🏙️', t1: '#6366f1', t2: '#0ea5e9', p1: '#232f86', p2: '#0f1545', tr: 'M3.500 20.500h17M5.500 20.500V9.500l5-2v13M10.500 20.500V4l7 2.500v14M8 12h.010M8 15.500h.010M14 9h.010M14 12.500h.010M14 16h.010', orb: '#64748b', kinds: ['Parque temático', 'Rascacielos', 'Aeropuerto', 'Estación', 'Plaza', 'Mercado', 'Calle emblemática'] },
  };
  const typeOf = (kind) => Object.entries(TYPES).find(([, t]) => t.kinds.includes(kind)) || ['ciudad', TYPES.ciudad];
  const RAR = { comun: { sym: '●', name: 'Común', holo: 0.15 }, raro: { sym: '◆', name: 'Rara', holo: 0.45 }, epico: { sym: '★', name: 'Épica', holo: 0.8 }, legendario: { sym: '★★', name: 'Legendaria', holo: 1 } };
  const trazo = (d) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;
  // la rareza, como rosa de los vientos: cuanto más rara, más puntas (4, 8, 16 y 16 con su aro graduado)
  const rosas = {};
  function rosa(r) {
    if (rosas[r]) return rosas[r];
    const pts = (n, R, q, giro) => { let p = ''; for (let i = 0; i < n * 2; i++) { const a = (i / (n * 2)) * 2 * Math.PI - Math.PI / 2 + (giro || 0), k = i % 2 ? q : R; p += (i ? 'L' : 'M') + (20 + Math.cos(a) * k).toFixed(2) + ' ' + (20 + Math.sin(a) * k).toFixed(2); } return p + 'Z'; };
    const capas = { comun: [[4, 12.5, 3.4, 0]], raro: [[4, 9.5, 3.6, Math.PI / 4], [4, 13.5, 3.4, 0]], epico: [[8, 9, 4.4, Math.PI / 8], [4, 11.5, 3.6, Math.PI / 4], [4, 14.5, 3.4, 0]], legendario: [[8, 9.5, 4.6, Math.PI / 8], [4, 12, 3.8, Math.PI / 4], [4, 15, 3.4, 0]] }[r] || [[4, 12.5, 3.4, 0]];
    const rayas = r === 'legendario' ? `<circle cx="20" cy="20" r="16.6" fill="none" stroke="currentColor" stroke-width="1.6" stroke-dasharray="1 1.608" opacity=".75"/>` : '';
    return (rosas[r] = `<svg viewBox="3 3 34 34" aria-hidden="true">${rayas}${capas.map((c, i) => `<path d="${pts(...c)}" fill="currentColor" opacity="${i === capas.length - 1 ? 1 : 0.55}"/>`).join('')}</svg>`);
  }
  const hash = (s) => { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) | 0; return Math.abs(h); };

  // Descripción del sitio: IGUAL PARA TODOS (sin datos personales) y SIEMPRE de ese lugar en concreto: el texto de
  // Wikipedia y, si no hay, frases con sus datos reales (descripción de Wikidata, barrio y ciudad, siglo, patrimonio,
  // visitantes). Nunca frases de plantilla iguales para todas las cartas. Entera, sin cortar: el tamaño de la letra se
  // ajusta al cuadro (fitClass).
  const ROM = ['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII', 'XIII', 'XIV', 'XV', 'XVI', 'XVII', 'XVIII', 'XIX', 'XX', 'XXI'];
  const cap1 = (t) => t.charAt(0).toUpperCase() + t.slice(1);
  const T = (s, v) => (PM.t ? PM.t(s, v) : s);   // (todo en el idioma elegido)
  const num = (x, dec) => x.toLocaleString(PM.LOCALE || 'es-ES', { maximumFractionDigits: dec || 0 });
  function datos(d) {
    const out = [], her = +d.her || 0, y = +d.anio || 0, vis = +d.vis || 0;   // (lo que se sabe del SITIO; lo del motor de lugares, como en cuántas Wikipedias está, no va en la carta)
    if (her === 3) out.push(T('Es Patrimonio de la Humanidad por la UNESCO.'));
    else if (her === 2) out.push(T('Está protegido como patrimonio nacional.'));
    else if (her === 1) out.push(T('Está catalogado como patrimonio protegido.'));
    if (y > 0 && y < 1800) { const sg = Math.floor((y - 1) / 100) + 1; out.push(T('Data del siglo {s}.', { s: ROM[sg] || sg })); }
    else if (y >= 1800) out.push(T('Es de {y}.', { y }));
    if (vis >= 1e6) out.push(T('Recibe unos {n} millones de visitantes al año.', { n: num(vis / 1e6, 1) }));
    else if (vis >= 20000) out.push(T('Recibe unos {n} mil visitantes al año.', { n: num(Math.round(vis / 1000)) }));
    return out;
  }
  // para no repetir lo que el texto ya dice (en cualquiera de los cuatro idiomas)
  const YA = {
    her: /patrimoni|unesco|bien de inter[eé]s|b[eé] cultural|monumento nacional|monument historique|heritage|protegi|prot[eé]g|listed/i,
    vis: /visitantes|visitas|visitants|visites|visitors|visiteurs/i,
    any: /siglo|segle|si[eè]cle|century|\b1\d{3}\b|\b20\d{2}\b/i,
  };
  function descText(d) {
    let t = String(d.text || '').replace(/\s*\([^)]*\)/g, '').replace(/\s*\[[^\]]*\]/g, '').replace(/\s+/g, ' ').trim();
    // (un texto guardado recortado a media frase —«…de Josep Llimona, Antoni…»— se deja en su última frase completa)
    // (con sus barras: sin ellas, «s*» y «...» casaban con cualquier cosa y se comían las 3 últimas letras de textos como
    // «…del siglo I a. C.» —informe de Gemini, 20-nov-2026—)
    t = t.replace(/([.!?])\s*(…|\.\.\.)$/, '$1');   // («…Provincial.…»: la frase ya estaba completa)
    if (/(…|\.\.\.)$/.test(t)) { const k = Math.max(t.lastIndexOf('. '), t.lastIndexOf('! '), t.lastIndexOf('? ')); if (k > 80) t = t.slice(0, k + 1); }
    const lugar = d.barrio && d.city ? `${d.barrio}, ${d.city}` : d.city || d.barrio || '';
    const where = lugar ? T('en {lugar}', { lugar }) : '';
    if (t.length < 90) {
      // sin texto de Wikipedia: lo que se sabe de ESTE lugar
      const desc = String(d.desc || '').trim();
      const first = desc ? `${d.name}: ${desc}${where && !new RegExp((d.city || '###').replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i').test(desc) ? ', ' + where : ''}.`
        : `${cap1(T(d.kind || 'Lugar').toLowerCase())}${where ? ' ' + where : ''}.`;
      const dir = d.addr ? T('Dirección: {addr}.', { addr: d.addr }) : '';   // su dirección exacta
      t = [t, first, dir, ...datos(d), d.ctx || ''].filter(Boolean).join(' ').replace(/\.\./g, '.');   // y una frase de su barrio
    } else {
      // con Wikipedia: se añade lo que la haga especial y el texto no diga ya (patrimonio, visitantes)
      const ya = (re) => re.test(t);
      for (const f of datos(d)) {
        if ((t + ' ' + f).length > DESC_MAX) break;
        if (YA.her.test(f) && ya(YA.her)) continue;
        if (YA.vis.test(f) && ya(YA.vis)) continue;
        if ((YA.any.test(f) || /\d{4}\.$/.test(f)) && ya(YA.any)) continue;
        t += ' ' + f;
      }
    }
    return clip(t);
  }
  // Frases completas hasta DESC_MAX letras (nunca un texto cortado a media frase)
  const DESC_MAX = 540;
  function clip(t) {
    if (t.length <= DESC_MAX) return t;
    const sentences = t.match(/[^.!?]+[.!?]+(\s|$)/g) || [t];
    let out = '';
    for (const x of sentences) { if ((out + ' ' + x.trim()).trim().length > DESC_MAX) break; out = (out + ' ' + x.trim()).trim(); }
    if (!out) { const c = t.slice(0, DESC_MAX - 1); out = c.slice(0, c.lastIndexOf(' ')).replace(/[,;:\s]+$/, '') + '.'; }
    return out;
  }
  // tamaño de letra según lo largo del texto: siempre cabe entero en el cuadro
  const fitClass = (t) => { const n = t.length; return n <= 110 ? 'fx' : n <= 160 ? 'f0' : n <= 300 ? 'f1' : n <= 390 ? 'f2' : n <= 470 ? 'f3' : 'f4'; };
  // ya en pantalla: la letra más grande con la que el texto cabe ENTERO (medido de verdad, no por número de letras)
  function autofit(el) {
    if (!el || !el.clientHeight) return;
    for (const c of ['fx', 'f0', 'f1', 'f2', 'f3', 'f4']) { el.className = 'tcg-flavor ' + c; if (el.scrollHeight <= el.clientHeight + 1) return; }
  }
  const code = (d) => ((d.city || 'PM').normalize('NFD').replace(/[^A-Za-z]/g, '').slice(0, 4).toUpperCase() || 'PM') + '·' + String(hash(d.id) % 10000).padStart(4, '0');

  // historia más larga desde Wikipedia (introducción completa del artículo)
  async function longText(d) {
    let lang = null, title = null;
    const L = (PM.i18n && PM.i18n.lang) || 'es';
    if (d.wiki && /^[a-z]{2,3}:/.test(d.wiki)) { [lang, title] = [d.wiki.split(':')[0], d.wiki.split(':').slice(1).join(':')]; }
    if (d.wd) {
      try {
        const j = await (await fetch(`https://www.wikidata.org/wiki/Special:EntityData/${d.wd}.json`, conTope())).json();
        const sl = (Object.values(j.entities)[0] || {}).sitelinks || {};
        const site = sl[L + 'wiki'] ? L + 'wiki' : null;   // (siempre en el idioma elegido)
        if (site) { lang = L; title = sl[site].title; }
      } catch (e) {}
    }
    if (!title || lang !== L) return null;
    const j = await (await fetch(`https://${lang}.wikipedia.org/w/api.php?action=query&prop=extracts&exintro=1&explaintext=1&redirects=1&format=json&origin=*&titles=${encodeURIComponent(title)}`, conTope())).json();
    let t = (Object.values((j.query && j.query.pages) || {})[0] || {}).extract || '';
    t = t.replace(/\s+/g, ' ').trim();
    if (t.length > 700) { const c = t.slice(0, 700); t = c.slice(0, Math.max(c.lastIndexOf('. ') + 1, 400)) || c; if (!/[.!?]$/.test(t)) t += '…'; }
    return t || null;
  }

  // ---------------- Reverso: plano de ciudad con calles pintadas, chincheta, anillo con lema ----------------
  // Reverso: "sello de conquista" sobrio y elegante, como un visado de pasaporte. Fondo con grabado tipo billete
  // (guilloché) distinto en cada carta, sello circular con el nombre del lugar, y los datos de TU conquista.
  function guilloche(seed) {
    let r = seed || 7;
    const rand = () => { r = (r * 1103515245 + 12345) % 2147483648; return r / 2147483648; };
    let paths = '';
    for (let c = 0; c < 4; c++) {
      const R1 = 30 + c * 9 + rand() * 4, r1 = 3 + Math.floor(rand() * 5) + c, d1 = 10 + rand() * 12;
      let path = '';
      for (let i = 0; i <= 720; i++) {
        const t = i / 720 * Math.PI * 2 * r1;
        const x = 50 + ((R1 - r1) * Math.cos(t) + d1 * Math.cos((R1 - r1) / r1 * t)) * 0.62;
        const y = 42 + ((R1 - r1) * Math.sin(t) - d1 * Math.sin((R1 - r1) / r1 * t)) * 0.62;
        path += (i ? 'L' : 'M') + x.toFixed(2) + ',' + y.toFixed(2);
      }
      paths += `<path d="${path}"/>`;
    }
    return paths;
  }
  // Fondo del reverso: las calles REALES alrededor del lugar (de los mapas vectoriales), con el sello justo encima
  // de su ubicación. Mientras llegan (o sin conexión) se ve el grabado tipo billete.
  const STREETS = new Map();
  const posKey = (p) => (+p[0]).toFixed(5) + ',' + (+p[1]).toFixed(5);
  const SEAL_Y = 33;      // altura del centro del sello en el reverso (unidades 0..140)
  const M_PER_U = 4.2;    // metros por unidad de dibujo: ~420 m de ancho de carta
  async function streetsFor(pos) {
    const k = posKey(pos);
    if (STREETS.has(k)) return STREETS.get(k);
    if (!PM.vtiles) return null;
    const lat = pos[0], lon = pos[1], mLat = 111320, mLon = 111320 * Math.cos(lat * Math.PI / 180);
    const n = lat + (SEAL_Y * M_PER_U) / mLat, s = lat - ((140 - SEAL_Y) * M_PER_U) / mLat;
    const w = lon - (50 * M_PER_U) / mLon, e = lon + (50 * M_PER_U) / mLon;
    const { els } = await PM.vtiles.fetchBox(s, w, n, e);
    const X = (q) => (50 + (q.lon - lon) * mLon / M_PER_U).toFixed(1), Y = (q) => (SEAL_Y - (q.lat - lat) * mLat / M_PER_U).toFixed(1);
    const big = /^(primary|secondary|tertiary)/;
    let minor = '', major = '', trail = '';
    for (const el of els) {
      if (el.type !== 'way' || !el.geometry || !el.tags || !el.tags.highway) continue;
      const g = el.geometry;
      if (!g.some((q) => q.lat > s && q.lat < n && q.lon > w && q.lon < e)) continue;
      const d = 'M' + g.map((q) => X(q) + ' ' + Y(q)).join('L');
      if (big.test(el.tags.highway)) major += d; else if (/^(path|track|bridleway)$/.test(el.tags.highway)) trail += d; else minor += d;
    }
    const svg = `<path class="sm" d="${minor}"/><path class="sb" d="${major}"/><path class="st2" d="${trail}"/><circle class="sp" cx="50" cy="${SEAL_Y}" r="2.2"/>`;
    STREETS.set(k, svg);
    return svg;
  }
  // rellena los reversos que haya dentro de `root` (vista grande de la carta)
  function fillStreets(root) {
    root.querySelectorAll('.bk-map[data-pos]').forEach(async (el) => {
      const pos = el.dataset.pos.split(',').map(Number);
      try { const svg = await streetsFor(pos); if (svg) { el.innerHTML = svg; el.classList.add('real'); } } catch (e) { /* sin conexión: se queda el grabado */ }
    });
  }
  let svgUid = 0;
  const cifra = (x, def) => (Number.isFinite(+x) && +x > 0 ? Math.round(+x) : def);   // (una cifra de verdad: va al HTML)
  function backHTML(d, R, mini) {
    const seed = hash(d.id), uid = 'bk' + (++svgUid) + '_' + seed;
    // la foto del lugar dentro del sello, recortada en círculo por el centro y derecha aunque el sello vaya inclinado; debajo
    // queda el icono por si la foto tarda o no llega (las cartas pequeñas del álbum no enseñan el reverso: ahí no se carga)
    const foto = d.img && !mini ? `<image class="sf" href="${esc(d.img)}" x="33" y="33" width="134" height="134" preserveAspectRatio="xMidYMid slice"/>` : '';
    const date = d.t ? new Date(d.t).toLocaleDateString(PM.LOCALE, { day: 'numeric', month: 'short', year: 'numeric' }) : '—';   // (con el mes entero, la fecha salía cortada)
    const year = d.t ? new Date(d.t).getFullYear() : new Date().getFullYear();
    const visitas = cifra(d.visits, 1), base = cifra(d.points, 100), earned = base + (visitas - 1) * Math.round(base * 0.2);
    const color = d.color || '#2563eb';
    const ring = `${String(d.name || '').toUpperCase()} · ${String(d.city || 'PINTAMAPA').toUpperCase()} · ${year} · `;
    const ringTxt = ring.length > 58 ? ring.slice(0, 55) + '… · ' : ring;
    const coord = (v, pos, neg) => Math.abs(v).toFixed(4) + '° ' + (v >= 0 ? pos : neg);
    const where = d.pos ? `${coord(d.pos[0], 'N', 'S')} · ${coord(d.pos[1], 'E', PM.i18n && PM.i18n.lang === 'en' ? 'W' : 'O')}` : '';
    return `<div class="tcg-face tcg-back">
      <div class="bk">
        <svg class="bk-guil${d.pos ? ' bk-map' : ''}" ${d.pos ? `data-pos="${d.pos[0]},${d.pos[1]}"` : ''} viewBox="0 0 100 140" preserveAspectRatio="xMidYMid slice">${d.pos && STREETS.has(posKey(d.pos)) ? STREETS.get(posKey(d.pos)) : guilloche(seed)}</svg>
        <div class="bk-top"><span>PintaMapa</span><i></i><span>Carta de conquista</span></div>
        <svg class="bk-seal" viewBox="0 0 200 200" style="--pc:${color}">
          <defs>
            <path id="${uid}" d="M100,100 m-76,0 a76,76 0 1,1 152,0 a76,76 0 1,1 -152,0"/>
            <radialGradient id="${uid}g" cx="40%" cy="35%" r="75%"><stop offset="0" stop-color="#fff" stop-opacity=".28"/><stop offset=".55" stop-color="#fff" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".35"/></radialGradient>
          </defs>
          <circle cx="100" cy="100" r="95" class="s1"/><circle cx="100" cy="100" r="89" class="s2"/>
          <text class="st"><textPath href="#${uid}" textLength="472" lengthAdjust="spacing">${esc(ringTxt)}</textPath></text>
          <circle cx="100" cy="100" r="${foto ? 67 : 60}" fill="${color}"/><circle cx="100" cy="100" r="${foto ? 67 : 60}" fill="url(#${uid}g)"/>
          <text x="100" y="114" class="se">${esc(d.emoji || '📍')}</text>
          ${foto || `<circle cx="100" cy="100" r="54" class="s4"/><text x="100" y="146" class="sr">${esc(R.sym)}</text>`}
          <circle cx="100" cy="100" r="${foto ? 67 : 60}" class="s3"/>
        </svg>
        <div class="bk-name" translate="no" style="--k: ${tamTitulo(d.name, 24)}">${esc(d.name)}</div>
        <div class="bk-sub" translate="no">${esc([d.barrio, d.city].filter(Boolean).join(' · ') || d.kind || '')}</div>
        <div class="bk-motto"><i></i><span>Sal a la calle · Pinta tu ciudad · Conquístala</span><i></i></div>
        <div class="bk-grid">
          <div><small>Conquistado por</small><b>${esc(d.player || '—')}</b></div>
          <div><small>Fecha</small><b>${esc(date)}</b></div>
          <div><small>Visitas</small><b>${visitas}</b></div>
          <div><small>Puntos</small><b>${earned.toLocaleString(PM.LOCALE)}</b></div>
          <div><small>Colección</small><b>Nº ${cifra(d.number, 1)} / ${cifra(d.total, 1)}</b></div>
          <div><small>Rareza</small><b>${esc(PM.t(R.name))}</b></div>
        </div>
        <div class="bk-foot"><span>${esc(where)}</span><span>${esc(code(d))}</span></div>
      </div>
      <div class="bk-holo"></div><div class="tcg-glare"></div>
    </div>`;
  }


  // ---------------- HTML de la carta ----------------
  // d = { id, name, kind, emoji, rarity, city, barrio, t, visits, img, own, text, points, number, total, player, credit }
  // Rediseño v0.9.15 (petición del usuario, 15-nov-2026: «más visuales, estilo dopamina, brillo holográfico supremo»; fuera
  // la «REGLA», la debilidad/resistencia/retirada y la rejilla de captura, que eran relleno). La foto, a sangre arriba; el nombre
  // grande encima (nunca cortado); el tipo con su color vivo; y debajo, en un panel de cristal, por qué merece la pena y su historia.
  // El holograma crece con la rareza: común, solo reflejo; rara, marco holográfico; épica, además la foto con lámina arcoíris y
  // polvo de estrellas; legendaria, marco de oro que gira con la luz, holograma en toda la carta y estrellas que titilan.
  function html(d, opts = {}) {
    const [tk, T] = typeOf(d.kind);
    const R = RAR[d.rarity] || RAR.comun;
    const pts = cifra(d.points, 100);
    const sitio = [d.barrio, d.city].filter(Boolean).join(', ');
    const marco = PM.marcoDe ? PM.marcoDe(d.visits) : 0, M = marco ? PM.MARCOS[marco - 1] : null;   // (aro por visitas: fase 3)
    return `<div class="tcg r-${d.rarity || 'comun'} t-${tk} ${opts.mini ? 'mini' : ''} ${d.shiny ? 'shiny' : ''} ${d.must ? 'must' : ''} ${marco ? 'marco marco-' + marco : ''}" style="--orb:${T.orb};--t1:${T.t1};--t2:${T.t2};--p1:${T.p1};--p2:${T.p2};--holo:${R.holo}${M ? ';--marco:' + M.color : ''}" data-id="${esc(d.id)}">
      <div class="tcg-rot">
        <div class="tcg-face tcg-front">
          <div class="tcg-inner">
            <div class="tcg-art">
              <div class="tcg-photo${d.img ? '' : ' sin'}" ${d.img ? `style="background-image:url('${esc(cssUrl(d.img))}')"` : ''}>${d.img ? '' : `<span>${esc(d.emoji || '📍')}</span>`}</div>
              <div class="tcg-holo"></div><div class="tcg-veil"></div>
              <div class="tcg-head">
                <span class="tcg-gem" title="${esc(PM.t(R.name))}">${rosa(d.rarity || 'comun')}</span>
                <span class="tcg-tipo">${trazo(T.tr)}<span>${esc(PM.t(T.name))}${d.nivel ? `<small>${esc(PM.t('Nivel {n}', { n: +d.nivel }))}</small>` : ''}</span></span>
                <span class="tcg-hp">${pts}<small>pts</small></span>
              </div>
              <div class="tcg-name">
                <div class="tcg-title"><b translate="no" style="--k: ${tamTitulo(d.name, 19)}">${esc(d.name)}</b></div>
                <div class="tcg-sub" translate="no"><span>${esc(PM.t(d.kind || ''))}${sitio ? ' · ' + esc(sitio) : ''}</span></div>
              </div>
            </div>
            <div class="tcg-panel">
              ${d.must || d.shiny || M || d.noche ? `<div class="tcg-etiquetas">${M ? `<span class="tcg-shinytag marcotag">${M.ic} ${esc(PM.t('{n} visitas', { n: d.visits }))}</span>` : ''}${d.noche ? `<span class="tcg-shinytag nochetag">🌙 ${esc(PM.t('DE NOCHE'))}</span>` : ''}${d.must ? `<span class="tcg-shinytag musttag">★ ${esc(PM.t('IMPRESCINDIBLE'))}</span>` : ''}${d.shiny ? `<span class="tcg-shinytag brillo">✨ ${esc(PM.t('BRILLANTE'))}</span>` : ''}</div>` : ''}
              ${(() => { const tx = descText(d); return `<div class="tcg-flavor ${fitClass(tx)}" translate="no">${esc(tx)}</div>`; })()}
              <div class="tcg-foot"><span class="tcg-num">Nº ${cifra(d.number, 1)}<small>/${cifra(d.total, 1)}</small></span>
                <span class="tcg-credit">${esc(d.own ? PM.t('Foto propia') : (d.img ? d.credit || 'Foto: Wikimedia Commons' : ''))}</span>
                <span class="tcg-set" translate="no">PintaMapa</span></div>
            </div>
            <div class="tcg-escala"></div>
          </div>
          <div class="tcg-foil"></div><div class="tcg-glitter"></div><div class="tcg-glare"></div>
        </div>
        ${backHTML(d, R, opts.mini)}
      </div>
    </div>`;
  }

  // ---------------- Interacción: inclinación 3D + brillo que sigue al puntero; tocar = voltear ----------------
  const CON_RATON = !!(window.matchMedia && matchMedia("(hover: hover)").matches);   // (en el móvil el marco no gira: parpadeaba)
  function interactive(el) {
    const rot = el.querySelector('.tcg-rot');
    let flipped = false, raf = null, target = { x: 50, y: 50 }, cur = { x: 50, y: 50 }, active = false, dedo = null, movido = false;
    // (igual en el móvil que en el PC: ±14° y ±18°. Antes en el móvil era la mitad y el usuario notaba que giraba poco)
    const GIRO = 1;
    const apply = () => {
      const k = el._soft ? 0.1 : 0.18; cur.x += (target.x - cur.x) * k; cur.y += (target.y - cur.y) * k;
      const rx = (cur.y - 50) / 50 * -14 * GIRO, ry = (cur.x - 50) / 50 * 18 * GIRO;
      el.style.setProperty('--mx', cur.x + '%'); el.style.setProperty('--my', cur.y + '%');
      el.style.setProperty('--rx', rx + 'deg'); el.style.setProperty('--ry', (flipped ? 180 : 0) + ry + 'deg');
      el.style.setProperty('--hyp', Math.min(1, Math.hypot(cur.x - 50, cur.y - 50) / 50).toFixed(3));
      if (CON_RATON) el.style.setProperty('--ang', (cur.x * 3.6 + cur.y * 1.2).toFixed(1) + 'deg');   // (el marco de oro y el arcoíris del marco giran con la luz)
      if (Math.abs(target.x - cur.x) > 0.1 || Math.abs(target.y - cur.y) > 0.1) raf = requestAnimationFrame(apply); else raf = null;
    };
    const go = () => { if (!raf) raf = requestAnimationFrame(apply); };
    const point = (cx, cy) => { const b = el.getBoundingClientRect(); target = { x: Math.max(0, Math.min(100, (cx - b.left) / b.width * 100)), y: Math.max(0, Math.min(100, (cy - b.top) / b.height * 100)) }; active = true; el.classList.add('active'); go(); };
    const soltar = () => { target = { x: 50, y: 50 }; active = false; dedo = null; el.classList.remove('active'); go(); };
    // en el móvil también se inclina con el dedo: arrastrarlo sobre la carta la mueve; un toque sin arrastrar le da la vuelta
    el.addEventListener('pointerdown', (e) => { if (e.pointerType === 'mouse') return; dedo = [e.clientX, e.clientY]; movido = false; });
    el.addEventListener('pointermove', (e) => {
      if (e.pointerType === 'mouse') { el._soft = false; point(e.clientX, e.clientY); return; }
      if (!dedo) return;
      if (Math.hypot(e.clientX - dedo[0], e.clientY - dedo[1]) > 10) movido = true;
      if (movido) { el._soft = false; point(e.clientX, e.clientY); }
    });
    el.addEventListener('pointerup', (e) => { if (e.pointerType !== 'mouse') soltar(); });
    el.addEventListener('pointercancel', soltar);
    el.addEventListener('pointerleave', soltar);
    el.addEventListener('click', () => {
      if (movido) { movido = false; return; }   // (venía de arrastrar: no se voltea)
      flipped = !flipped; el.classList.toggle('flipped', flipped); rot.style.transition = 'transform .8s cubic-bezier(.3,1.5,.5,1)'; go(); setTimeout(() => { rot.style.transition = ''; }, 800);
    });
    // móvil: al inclinarlo, el holograma se desliza por la carta (como un cromo de verdad bajo la luz).
    // La postura con la que la miras es el "centro" y se recalibra despacio si cambias de postura.
    let base = null;
    const clamp = (v) => Math.max(-48, Math.min(48, v));
    // (cerrar la carta solo la oculta: su vista sigue en la página. Antes el sensor seguía activo con la carta cerrada y,
    // andando, movía y repintaba una carta que nadie veía —gasto de batería, informe de Gemini, 20-nov-2026—)
    const vista = () => document.body.contains(el) && !el.closest('#tcg-view:not(.show)');
    const tilt = (e) => {
      if (!vista()) { window.removeEventListener('deviceorientation', tilt); return; }
      if (active || e.beta == null || e.gamma == null) return;
      if (!base) base = { g: e.gamma, b: e.beta };
      base.g += (e.gamma - base.g) * 0.004; base.b += (e.beta - base.b) * 0.004;
      el._soft = true;
      // (2,6: inclinar el móvil unos 18° lleva la carta al tope; antes hacían falta 27°)
      const nx = 50 + clamp((e.gamma - base.g) * 2.6), ny = 50 + clamp((e.beta - base.b) * 2.6);
      if (Math.abs(nx - target.x) < 0.6 && Math.abs(ny - target.y) < 0.6) return;   // (el temblor del sensor no mueve la carta: así no parpadea ni gasta)
      target = { x: nx, y: ny };
      el.classList.add('active'); go();
    };
    window.addEventListener('deviceorientation', tilt);
    el._soltar = () => window.removeEventListener('deviceorientation', tilt);
    // vaivén suave al aparecer (para que se vea el brillo sin tocar)
    let t0 = performance.now();
    const idle = (now) => { if (active || !vista()) return; const k = (now - t0) / 1000; if (k > 3.2) return; target = { x: 50 + Math.sin(k * 2.2) * 30, y: 50 + Math.cos(k * 1.7) * 18 }; el.classList.add('active'); go(); requestAnimationFrame(idle); };
    requestAnimationFrame(idle);
    return { flip: () => el.click() };
  }

  // ---------------- Vista grande ----------------
  // ⓘ artículo de Wikipedia del lugar (en el idioma que tenga; si solo hay Wikidata, su página en español)
  const INFO_ICON = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="9.5"/><path d="M12 11v6"/><circle cx="12" cy="7.6" r="0.6" fill="currentColor"/></svg>';
  // iconos de línea blanca, como Info y Compartir (antes «Tu foto» era el emoji 📸, de colores y con destello)
  const ICONOS = {
    camara: '<svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 8.5a2 2 0 0 1 2-2h2.2l1.6-2.2h5.4l1.6 2.2h2.2a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/><circle cx="12" cy="12.8" r="3.6"/></svg>',
    mapa: '<svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.4"/></svg>',
  };
  function wikiUrl(d) {
    if (d.wiki) {
      const m = String(d.wiki).match(/^([a-z-]{2,12}):(.+)$/);
      const lang = m ? m[1] : 'es', title = m ? m[2] : d.wiki;
      return `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, '_'))}`;
    }
    if (d.wd && /^Q\d+$/.test(d.wd)) return `https://www.wikidata.org/wiki/Special:GoToLinkedPage?site=${(PM.i18n && PM.i18n.lang) || 'es'}wiki&itemid=${d.wd}`;
    return null;
  }
  // abre fuera de la app (en el navegador del móvil)
  function openExternal(url) {
    const Br = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Browser;
    if (Br && Br.open) { Br.open({ url }).catch(() => window.open(url, '_blank')); return; }
    const a = document.createElement('a'); a.href = url; a.target = '_blank'; a.rel = 'noopener'; document.body.appendChild(a); a.click(); a.remove();
  }
  function open(d, opts = {}) {
    let ov = document.getElementById('tcg-view');
    if (!ov) { ov = document.createElement('div'); ov.id = 'tcg-view'; document.body.appendChild(ov); }
    const prevCard = ov.querySelector('.tcg');
    if (prevCard && prevCard._soltar) prevCard._soltar();
    ov.innerHTML = `<div class="tcg-stage-wrap">
      ${opts.badge ? `<div class="tcg-badge">${opts.badge}</div>` : ''}
      ${html(d)}
      <p class="tcg-hint">Toca la carta para darle la vuelta</p>
    </div>
    <div class="tcg-actions">
      ${btn('flip', '↻', 'Girar')}
      ${(opts.actions || []).map((a, i) => { if (a.ico) return btn('', ICONOS[a.ico] || a.ico, a.label, a.primary, i); const m = String(a.label).match(/^(\S+)\s+(.*)$/); return btn('', m ? m[1] : '★', m ? m[2] : a.label, a.primary, i); }).join('')}
      ${wikiUrl(d) ? btn('wiki', INFO_ICON, 'Info') : ''}
      ${btn('png', SHARE_ICON, 'Compartir')}
      ${btn('close', '✕', 'Cerrar')}
    </div>`;
    ov.classList.add('show');
    const card = ov.querySelector('.tcg');
    const ctl = interactive(card);
    fillStreets(ov);
    ov.querySelector('[data-a=flip]').addEventListener('click', () => ctl.flip());
    ov.querySelector('[data-a=close]').addEventListener('click', close);
    ov.querySelector('[data-a=png]').addEventListener('click', () => download(d));
    const wb = ov.querySelector('[data-a=wiki]');
    if (wb) {
      // solo Wikidata: se busca en qué idioma hay artículo (español, catalán, inglés… el primero que exista)
      if (!d.wiki && d.wd && !d._wikiUrl) fetch(`https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${d.wd}&props=sitelinks/urls&format=json&origin=*`, conTope())
        .then((r) => r.json()).then((j) => {
          const sl = ((j.entities || {})[d.wd] || {}).sitelinks || {};
          const pick = [((PM.i18n && PM.i18n.lang) || 'es') + 'wiki', 'eswiki', 'cawiki', 'glwiki', 'euwiki', 'enwiki', 'frwiki', 'itwiki', 'ptwiki', 'dewiki'].find((k) => sl[k]) || Object.keys(sl).find((k) => /wiki$/.test(k) && !/commons|species/.test(k));
          d._wikiUrl = pick ? sl[pick].url : `https://www.wikidata.org/wiki/${d.wd}`;
        }).catch(() => {});
      wb.addEventListener('click', () => openExternal(d._wikiUrl || wikiUrl(d)));
    }
    const cssEsc = (s) => (typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(String(s)) : String(s).replace(/["\\]/g, '\\$&'));
    const qId = cssEsc(d.id);
    (opts.actions || []).forEach((a, i) => ov.querySelector(`[data-x="${i}"]`).addEventListener('click', a.on));
    requestAnimationFrame(() => autofit(ov.querySelector(`.tcg[data-id="${qId}"] .tcg-flavor`)));
    ov.onclick = (e) => { if (e.target === ov) close(); };
    if ((d.wiki || d.wd) && (!d.text || d.text.length < 350)) {
      longText(d).then((t) => {
        if (!t || t.length <= (d.text || '').length) return;
        d.text = t;
        const f = ov.querySelector(`.tcg[data-id="${qId}"] .tcg-flavor`);
        if (f) { f.textContent = descText(d); autofit(f); }
        if (opts.onText) opts.onText(t);
      }).catch(() => {});
    }
    document.addEventListener('keydown', esc1);
  }
  function btn(a, ico, txt, pri, x) {
    return `<button ${a ? `data-a="${a}"` : `data-x="${x}"`} class="${pri ? 'pri' : ''}"><i>${ico}</i><span>${txt}</span></button>`;
  }
  function esc1(e) { if (e.key === 'Escape') close(); }
  function close() {
    const ov = document.getElementById('tcg-view'); if (ov) ov.classList.remove('show'); document.removeEventListener('keydown', esc1);
    // (el sensor de inclinación se suelta en el acto, sin esperar a que el móvil se mueva otra vez)
    if (ov) ov.querySelectorAll('.tcg').forEach((c) => c._soltar && c._soltar());
  }

  // ---------------- Exportar como imagen (para compartir) ----------------
  async function toPng(d) {
    const box = document.createElement('div');
    box.style.cssText = 'position:fixed;left:-9999px;top:0;width:630px;padding:24px;background:transparent;--w:630px';
    box.innerHTML = html(d, { flat: true });
    const card = box.firstElementChild; card.classList.add('flat', 'active'); card.style.setProperty('--mx', '35%'); card.style.setProperty('--my', '30%'); card.style.setProperty('--hyp', '.6');
    document.body.appendChild(box);
    try {
      await new Promise((r) => setTimeout(r, 300));
      if (!window.htmlToImage && PM.lazy) await PM.lazy('lib/html-to-image.js');
      return await window.htmlToImage.toPng(card, { pixelRatio: 2, cacheBust: true, filter: (n) => !(n.classList && n.classList.contains('tcg-back')) });
    } finally { box.remove(); }
  }
  // símbolo de compartir (tres puntos unidos)
  const SHARE_ICON = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="M8.6 13.5l6.8 4M15.4 6.5l-6.8 4"/></svg>';
  async function download(d) {
    try {
      const url = await toPng(d);
      // navegador del móvil o PC compatible: el menú de compartir del sistema (WhatsApp, Instagram…)
      if (!PM.isNative && navigator.canShare) {
        const blob = await (await fetch(url)).blob();
        const file = new File([blob], `PintaMapa - ${d.name}.png`, { type: 'image/png' });
        if (navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], title: d.name, text: PM.t('He conquistado «{n}» en PintaMapa 🖌️🚩', { n: d.name }) }).catch(() => {}); return; }
      }
      if (PM.isNative && window.Capacitor.Plugins.Filesystem && window.Capacitor.Plugins.Share) {
        const f = await window.Capacitor.Plugins.Filesystem.writeFile({ path: `carta-${d.id}.png`, data: url.split(',')[1], directory: 'CACHE' });
        await window.Capacitor.Plugins.Share.share({ title: d.name, text: PM.t('He conquistado «{n}» en PintaMapa 🖌️🚩', { n: d.name }), files: [f.uri] }).catch(() => {});
        return;
      }
      const a = document.createElement('a'); a.href = url; a.download = `PintaMapa - ${d.name}.png`; a.click();
    } catch (e) { alert('No se pudo crear la imagen: ' + (e.message || e)); }
  }

  // ---------------- Estilos ----------------
  const css = `
  .tcg { --mx: 50%; --my: 50%; --rx: 0deg; --ry: 0deg; --hyp: 0; --y: #f6d44c; position: relative; width: 100%; aspect-ratio: 63 / 88; perspective: 1200px; font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; font-size: calc(var(--w, 360px) / 26); user-select: none; cursor: pointer; }
  .tcg.mini { font-size: 6.4px; cursor: pointer; }
  .tcg-rot { position: absolute; inset: 0; transform-style: preserve-3d; transform: rotateX(var(--rx)) rotateY(var(--ry)); will-change: transform; }
  .tcg-face { position: absolute; inset: 0; border-radius: 4.5% / 3.3%; overflow: hidden; backface-visibility: hidden; -webkit-backface-visibility: hidden; box-shadow: 0 1.4em 3em rgba(0,0,0,.35), 0 0 0 1px rgba(0,0,0,.15); }
  /* marco según la rareza (los mismos colores que en el mapa): gris, azul, violeta y dorado */
  /* (b1…b4: el metal del marco; e1/e2: los tramos claros y oscuros de la escala, como la de un mapa antiguo) */
  .tcg { --b1: #fbfcfe; --b2: #a9b3c1; --b3: #5f6b7c; --b4: #dfe5ec; --e1: #eef2f7; --e2: #263145; --bl: rgba(178,187,200,.75); --bl2: rgba(178,187,200,.35); }
  .tcg.r-raro { --b1: #e6f5ff; --b2: #4aa6ee; --b3: #12579f; --b4: #bfe2ff; --e1: #cfeaff; --e2: #0b3566; --bl: rgba(99,183,246,.75); --bl2: rgba(99,183,246,.35); }
  .tcg.r-epico { --b1: #f7ebff; --b2: #b06cf0; --b3: #5a1aa6; --b4: #e3ccff; --e1: #ecd8ff; --e2: #37106b; --bl: rgba(185,124,241,.75); --bl2: rgba(185,124,241,.35); }
  /* aro por visitas (fase 3): por fuera del marco de rareza, del metal ganado */
  .tcg.marco .tcg-face { box-shadow: 0 1.4em 3em rgba(0,0,0,.35), 0 0 0 .32em var(--marco), 0 0 0 .5em rgba(255,255,255,.55); }
  .tcg.marco-3 .tcg-face { box-shadow: 0 1.4em 3em rgba(0,0,0,.35), 0 0 0 .32em var(--marco), 0 0 0 .5em rgba(255,255,255,.6), 0 0 1.6em rgba(232,121,249,.55); }
  
  
  .tcg.r-legendario { --b1: #fff6cf; --b2: #ecc65a; --b3: #96691a; --b4: #ffeeb0; --e1: #ffe9a8; --e2: #3d2905; --bl: rgba(212,175,106,.75); --bl2: rgba(212,175,106,.35); }
  /* ===== Anverso (22-dic-2026, petición del usuario: «las cartas también con nuevo diseño y mejor acabado»): la foto llena la
     carta y se funde con el tono del tipo; el marco es metal de la rareza con una escala graduada, como los mapas antiguos ===== */
  .tcg { --ang: 0deg; --disp: 'PM Display', system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
  .tcg-front { padding: 2.5%; background: linear-gradient(135deg, var(--b1), var(--b2) 22%, var(--b3) 48%, var(--b4) 66%, var(--b2) 82%, var(--b3)); }
  /* marco holográfico (rara y épica): arcoíris de metal que cambia de color al mover la carta */
  .r-raro .tcg-front, .r-epico .tcg-front { background: conic-gradient(from var(--ang) at 50% 50%, var(--b2), #7dd3fc, #c4b5fd, #f9a8d4, #fde68a, #86efac, var(--b2)); }
  .r-raro .tcg-front { background: conic-gradient(from var(--ang) at 50% 50%, #1e7fd6, #7dd3fc, #e0f2fe, #38bdf8, #a5b4fc, #1e7fd6); }
  .r-epico .tcg-front { background: conic-gradient(from var(--ang) at 50% 50%, #7c3aed, #f0abfc, #fde68a, #c084fc, #67e8f9, #a855f7, #7c3aed); }
  /* legendaria: oro de verdad, con una veta de luz que gira con la carta */
  .r-legendario .tcg-front { background: conic-gradient(from var(--ang) at 50% 50%, #b8860b, #ffe680, #fff8d6, #e6b422, #8a6100, #ffd84d, #fffbe6, #c99a24, #b8860b); }
  .tcg-inner { position: relative; height: 100%; border-radius: 3% / 2%; overflow: hidden; display: flex; flex-direction: column; background: linear-gradient(180deg, var(--p1), var(--p2)); box-shadow: 0 0 0 .1em rgba(6,12,28,.85), 0 0 0 .17em rgba(255,255,255,.35); }
  /* la escala graduada: tramos claros y oscuros alrededor de toda la carta */
  .tcg-escala { position: absolute; inset: 0; z-index: 4; pointer-events: none; border-radius: inherit; box-shadow: inset 0 0 0 .06em rgba(6,12,28,.9), inset 0 0 0 .34em transparent;
    background: repeating-linear-gradient(90deg, var(--e1) 0 6.25%, var(--e2) 6.25% 12.5%) 0 0 / 100% .3em no-repeat, repeating-linear-gradient(90deg, var(--e2) 0 6.25%, var(--e1) 6.25% 12.5%) 0 100% / 100% .3em no-repeat,
      repeating-linear-gradient(180deg, var(--e1) 0 4.1667%, var(--e2) 4.1667% 8.3333%) 0 0 / .3em 100% no-repeat, repeating-linear-gradient(180deg, var(--e2) 0 4.1667%, var(--e1) 4.1667% 8.3333%) 100% 0 / .3em 100% no-repeat; }
  .tcg-escala::after { content: ''; position: absolute; inset: .3em; border: .055em solid rgba(6,12,28,.85); box-shadow: inset 0 0 0 .05em var(--e1); opacity: .8; border-radius: .35em; }
  /* --- la foto, a sangre; sin foto, el emoji sobre una rosa de rumbos del color del tipo --- */
  .tcg-art { position: relative; flex: 1 1 auto; min-height: 44%; }
  .tcg-photo { position: absolute; inset: 0; background: center / cover no-repeat; display: grid; place-items: center; }
  .tcg-photo.sin { background: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='-100 -100 200 200'%3E%3Cg fill='none' stroke='%23fff' stroke-width='.7' opacity='.32'%3E%3Ccircle r='34'/%3E%3Ccircle r='38' stroke-width='3' stroke-dasharray='.8 4.17'/%3E%3Ccircle r='74'/%3E%3Cpath d='M-150 0H150M0-150V150M-106-106 106 106M-106 106 106-106M-139-57 139 57M-57-139 57 139M-139 57 139-57M-57 139 57-139'/%3E%3C/g%3E%3C/svg%3E") 50% calc(50% - 1.4em) / 135% auto no-repeat, radial-gradient(70% 55% at 50% 40%, rgba(255,255,255,.3), transparent), linear-gradient(160deg, var(--t1), var(--t2) 60%, var(--p1)); }
  .tcg-photo span { font-size: 6.4em; line-height: 1; filter: drop-shadow(0 .1em .18em rgba(0,0,0,.4)); transform: translateY(-.22em); }
  .tcg-veil { position: absolute; z-index: 2; inset: 0 0 -1px; pointer-events: none; background: linear-gradient(0deg, var(--p1) 0%, var(--p1) 6%, transparent 62%), linear-gradient(0deg, var(--p1) 0%, transparent 34%), linear-gradient(180deg, rgba(4,9,22,.62) 0%, rgba(4,9,22,0) 20%); }
  /* arriba: la rosa de la rareza · tipo · puntos */
  .tcg-head { position: absolute; z-index: 3; left: 5%; right: 5.5%; top: 4.2%; display: flex; align-items: center; gap: .45em; color: #fff; }
  .tcg-gem { display: grid; place-items: center; width: 2.05em; height: 2.05em; flex: none; border-radius: 50%; color: var(--e2);
    background: radial-gradient(circle at 34% 28%, var(--b1), var(--b2) 48%, var(--b3) 100%); box-shadow: 0 0 0 .09em rgba(6,12,28,.75), 0 0 0 .17em var(--e1), 0 .12em .5em rgba(0,0,0,.5); }
  .tcg-gem svg { width: 88%; height: 88%; display: block; }
  .tcg-tipo { display: flex; align-items: center; gap: .32em; font: 700 .76em/1 var(--disp); white-space: nowrap; text-shadow: 0 .08em .35em rgba(0,0,0,.65); }
  .tcg-tipo svg { width: 1.45em; height: 1.45em; filter: drop-shadow(0 .08em .2em rgba(0,0,0,.55)); }
  .tcg-tipo small { display: block; margin-top: .28em; font-size: .86em; font-weight: 600; opacity: .92; }
  .tcg-hp { margin-left: auto; font: 800 1.62em/1 var(--disp); letter-spacing: -.02em; white-space: nowrap; text-shadow: 0 .05em .3em rgba(0,0,0,.6); }
  .tcg-hp small { font-size: .42em; font-weight: 600; letter-spacing: 0; margin-left: .18em; opacity: .9; }
  /* el nombre, grande y blanco (nunca cortado: ver tamTitulo), y qué es y dónde */
  .tcg-name { position: absolute; z-index: 3; left: 6.5%; right: 6.5%; bottom: .1em; }
  .tcg-title b { display: block; font: 800 calc(1.62em * var(--k, 1))/1.02 var(--disp); letter-spacing: -.022em; color: #fff; min-width: 0; overflow-wrap: break-word; text-wrap: balance;
    text-shadow: 0 .04em .02em rgba(0,0,0,.35), 0 .1em .5em rgba(0,0,0,.5); }   /* (nunca cortado: ver tamTitulo) */
  .tcg-sub { margin-top: .42em; font-size: .68em; line-height: 1.25; font-weight: 600; color: rgba(255,255,255,.86); text-shadow: 0 1px 3px rgba(0,0,0,.55); }
  .tcg-sub span { overflow-wrap: anywhere; }
  /* --- abajo: el tono del tipo, donde se funde la foto. Ocupa lo que pida el texto (la foto se queda el resto) --- */
  .tcg-panel { position: relative; z-index: 2; flex: 0 1 auto; max-height: 56%; min-height: 0; display: flex; flex-direction: column; gap: .5em; padding: .55em 6.5% .85em; background: linear-gradient(180deg, var(--p1), var(--p2)); }
  /* descripción: letra que se ajusta para que quepa ENTERA (fx corto … f4 largo; autofit la mide de verdad) */
  .tcg-flavor { flex: 0 1 auto; min-height: 0; box-sizing: border-box; font-size: .74em; line-height: 1.36; color: #f4efe3; overflow: hidden; hyphens: auto; font-weight: 450; }
  .tcg-flavor.fx { font-size: .92em; line-height: 1.4; } .tcg-flavor.f0 { font-size: .86em; line-height: 1.38; } .tcg-flavor.f1 { font-size: .76em; } .tcg-flavor.f2 { font-size: .68em; } .tcg-flavor.f3 { font-size: .61em; } .tcg-flavor.f4 { font-size: .54em; }
  .tcg-foot { flex: none; display: flex; align-items: baseline; gap: .7em; padding-top: .7em; border-top: 1px solid rgba(255,255,255,.16); font-size: .52em; color: rgba(255,255,255,.62); font-weight: 500; }
  .tcg-num { font: 700 1.2em/1 var(--disp); color: #fff; white-space: nowrap; } .tcg-num small { font-weight: 500; font-size: .85em; opacity: .65; }
  .tcg-credit { flex: 1; min-width: 0; overflow-wrap: anywhere; }
  .tcg-set { font: 800 1.2em/1 var(--disp); letter-spacing: -.01em; color: var(--e1); white-space: nowrap; }
  /* --- miniaturas (álbum, mazos): la foto y el nombre mandan; la historia se lee al abrirla --- */
  .tcg.mini .tcg-flavor, .tcg.mini .tcg-credit, .tcg.mini .tcg-tipo { display: none; }
  .tcg.mini .tcg-panel { padding-top: .5em; } .tcg.mini .tcg-title b { font-size: calc(1.5em * var(--k, 1)); } .tcg.mini .tcg-foot { font-size: .68em; justify-content: space-between; border-top: 0; padding-top: 0; }
  /* ===== Holograma (por capas; cuanto más rara, más) ===== */
  .tcg-holo, .tcg-foil, .tcg-glitter, .tcg-glare { position: absolute; inset: 0; pointer-events: none; }
  .tcg-holo { z-index: 1; }
  .tcg-foil, .tcg-glitter { z-index: 5; border-radius: inherit; } .tcg-glare { z-index: 6; border-radius: inherit; }
  /* 1) lámina arcoíris de la foto (épica y legendaria): bandas finas que se deslizan al mover la carta */
  .tcg-holo { opacity: 0; mix-blend-mode: color-dodge; background-size: 300% 300%; background-position: var(--mx) var(--my);
    background-image: repeating-linear-gradient(115deg, transparent 0%, rgba(255,0,140,.55) 2.2%, rgba(255,210,0,.5) 3.6%, rgba(0,255,170,.5) 5%, rgba(0,170,255,.55) 6.4%, rgba(190,0,255,.5) 7.8%, transparent 10%, transparent 16%); }
  .r-epico .tcg-holo { opacity: calc(.08 + var(--hyp) * .38); }
  .r-legendario .tcg-holo { opacity: calc(.12 + var(--hyp) * .45); }
  /* 3) lámina holográfica de TODA la carta: arcoíris + raya de luz; muy suave en común, a tope en legendaria y brillante */
  .tcg-foil { mix-blend-mode: color-dodge; opacity: calc(var(--holo) * (.04 + var(--hyp) * .32));
    background-image: linear-gradient(115deg, transparent 22%, rgba(255,90,180,.55) 34%, rgba(255,226,120,.5) 42%, rgba(110,255,210,.5) 50%, rgba(110,190,255,.55) 58%, rgba(200,140,255,.5) 66%, transparent 78%),
      repeating-linear-gradient(45deg, rgba(255,255,255,0) 0 .6em, rgba(255,255,255,.12) .6em .7em);
    background-size: 300% 300%, 100% 100%; background-position: var(--mx) var(--my), 0 0; }
  .r-legendario .tcg-foil { opacity: calc(.14 + var(--hyp) * .5); }
  /* 4) destellos finos (textura de ruido, como el foil real) alrededor del punto de luz */
  .tcg-glitter { opacity: calc(var(--holo) * var(--hyp)); mix-blend-mode: color-dodge;
    background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='220' height='220'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='1.25' numOctaves='1' seed='7' stitchTiles='stitch'/%3E%3CfeColorMatrix values='0 0 0 0 1 0 0 0 0 1 0 0 0 0 1 0 0 0 16 -12.4'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)'/%3E%3C/svg%3E");
    background-size: 11em 11em; background-position: calc(var(--mx) * -.15) calc(var(--my) * -.15);
    -webkit-mask-image: radial-gradient(circle at var(--mx) var(--my), #000 0%, rgba(0,0,0,.55) 18%, transparent 42%); mask-image: radial-gradient(circle at var(--mx) var(--my), #000 0%, rgba(0,0,0,.55) 18%, transparent 42%); }
  /* 5) reflejo de la luz */
  .tcg-glare { mix-blend-mode: soft-light; opacity: calc(.15 + var(--hyp) * .55); background: radial-gradient(circle at var(--mx) var(--my), rgba(255,255,255,.8) 0%, rgba(255,255,255,.42) 14%, rgba(255,255,255,.12) 32%, rgba(255,255,255,0) 52%, rgba(0,0,0,.18) 100%); }
  .tcg:not(.active) .tcg-glare { opacity: .15; }
  .tcg.flat .tcg-foil { opacity: .18; }
  /* BRILLANTE: lámina dorada siempre visible que recorre la carta y destellos a tope */
  .tcg.shiny .tcg-rot, .tcg.must .tcg-rot { border-radius: 4.5% / 3.3%; }   /* (el halo va en lo que gira: si no, era un rectángulo quieto detrás de la carta) */
  .tcg.shiny .tcg-rot { box-shadow: 0 0 0 .12em #fff2c0, 0 0 1.7em rgba(250,204,21,.65); }
  .tcg.shiny .tcg-foil { opacity: calc(.3 + var(--hyp) * .5);
    background-image: linear-gradient(115deg, rgba(255,215,0,0) 37%, rgba(255,223,90,.55) 44.5%, rgba(255,255,255,.65) 49.5%, rgba(255,190,60,.55) 54.5%, rgba(255,215,0,0) 63%); background-size: 500% 500%;
    animation: shinysweep 4s linear infinite; }
  /* (siempre entre 0 y 100 %: fuera de ahí la lámina se repetía y se veía la junta, una raya vertical; en los dos extremos la franja queda fuera de la carta) */
  @keyframes shinysweep { from { background-position: 100% 50%; } to { background-position: 0% 50%; } }
  .tcg.shiny .tcg-glitter { opacity: .9 !important; }
  /* IMPRESCINDIBLE: filete de oro por fuera con resplandor, y su etiqueta */
  .tcg.must .tcg-rot { box-shadow: 0 0 0 .12em #08122a, 0 0 0 .3em #edc65c, 0 0 1.8em rgba(240,185,70,.55); }
  /* etiquetas (imprescindible, brillante): en una fila justo antes de la descripción, nunca encima de la foto */
  .tcg-etiquetas { display: flex; flex-wrap: wrap; gap: .35em; }
  .tcg-shinytag { display: inline-flex; align-items: center; background: #f4d47c; color: #2a1c02; font: 700 .6em/1 var(--disp); letter-spacing: .02em; padding: .42em .8em; border-radius: 99px; white-space: nowrap; }
  .tcg-shinytag.musttag { background: linear-gradient(100deg, #ffe9ae, #ecc45a 55%, #d2a038); }
  .tcg-shinytag.brillo { background: linear-gradient(100deg, #fff, #dff3ff 40%, #ffe6f4 70%, #fff6d6); color: #1b2440; }
  .tcg-shinytag.marcotag { background: var(--marco); color: #fff; } .tcg-shinytag.nochetag { background: #c7d2fe; color: #1e1b4b; }
  .tcg.mini .tcg-shinytag { font-size: .7em; }
  /* sin animaciones en las miniaturas (en el álbum hay decenas a la vez) ni si el sistema pide reducir el movimiento */
  .tcg.mini.shiny .tcg-foil { animation: none; }
  @media (prefers-reduced-motion: reduce) { .tcg.shiny .tcg-foil { animation: none !important; } }
  /* holograma del reverso: arcoíris muy suave que se desliza al mover la carta */
  .bk-holo { position: absolute; inset: 0; pointer-events: none; z-index: 3; border-radius: inherit; mix-blend-mode: overlay; opacity: calc(.04 + var(--hyp) * .2);
    background: linear-gradient(120deg, transparent 20%, rgba(255,80,170,.55) 32%, rgba(255,220,90,.5) 40%, rgba(80,255,190,.45) 48%, rgba(90,190,255,.55) 56%, rgba(190,110,255,.5) 64%, transparent 76%);
    background-size: 280% 280%; background-position: var(--mx) var(--my); }
  #tcg-view .tcg { touch-action: none; }   /* (el dedo inclina la carta: no desplaza la pantalla) */
  @media (hover: none) {
    /* MÓVIL (v0.9.20, petición del usuario: «hacen un arcoíris raro, no un efecto holográfico; hazlo seguro o lo mínimo para que
       brille»). La carta gira en 3D y ahí Android dibuja mal las mezclas de color, y las franjas de arcoíris en movimiento se ven
       raras en una pantalla de móvil. Aquí: NADA de arcoíris, ni mezclas, ni animaciones. El marco, de metal pulido (plata, azul,
       violeta u oro según la rareza) y el brillo, una franja de luz blanca —dorada en las legendarias— que cruza la carta al
       inclinarla, como el reflejo de un cromo plastificado, más el resplandor suave del punto de luz */
    .tcg-glitter, .tcg-holo { display: none; }
    .r-raro .tcg-front, .r-epico .tcg-front { background: linear-gradient(135deg, var(--b1), var(--b2) 30%, var(--b3) 60%, var(--b4)); }
    .r-legendario .tcg-front { background: linear-gradient(135deg, #fff6cf, #e6c25a 22%, #fffbe8 42%, #d4a52c 62%, #fff2b8 80%, #c99a24); }
    .tcg-foil, .tcg.shiny .tcg-foil { mix-blend-mode: normal; animation: none; background-image: linear-gradient(115deg, transparent 32%, rgba(255,255,255,0) 40%, rgba(255,255,255,.55) 50%, rgba(255,255,255,0) 60%, transparent 68%);
      background-size: 260% 260%; background-position: var(--mx) var(--my); opacity: calc(var(--hyp) * .45); }
    .r-raro .tcg-foil { opacity: calc(var(--hyp) * .6); } .r-epico .tcg-foil { opacity: calc(var(--hyp) * .7); }
    .r-legendario .tcg-foil, .tcg.shiny .tcg-foil { opacity: calc(var(--hyp) * .8); background-image: linear-gradient(115deg, transparent 32%, rgba(255,240,190,0) 40%, rgba(255,236,170,.6) 50%, rgba(255,240,190,0) 60%, transparent 68%); }
    .tcg.shiny .tcg-glitter { display: none; }
    .tcg-glare { mix-blend-mode: normal; opacity: calc(var(--hyp) * .22); background: radial-gradient(circle at var(--mx) var(--my), rgba(255,255,255,.75) 0%, rgba(255,255,255,0) 45%); }
    .tcg:not(.active) .tcg-glare { opacity: 0; }
    .bk-holo { mix-blend-mode: normal; opacity: calc(var(--hyp) * .35); background-image: linear-gradient(115deg, transparent 32%, rgba(255,255,255,0) 40%, rgba(255,255,255,.35) 50%, rgba(255,255,255,0) 60%, transparent 68%); background-size: 260% 260%; background-position: var(--mx) var(--my); }
    .tcg-back .tcg-glare { opacity: calc(var(--hyp) * .12) !important; }
  }
  /* --- reverso: sello de conquista --- */
  .tcg-back { transform: rotateY(180deg); padding: 2.5%; background: linear-gradient(135deg, var(--b1), var(--b2) 22%, var(--b3) 48%, var(--b4) 66%, var(--b2) 82%, var(--b3)); }
  .bk { position: relative; height: 100%; border-radius: 2.4% / 1.7%; overflow: hidden; color: #eaf0fb; font-family: Inter, system-ui, sans-serif;
    background: radial-gradient(110% 62% at 50% 27%, #245aa8 0%, #14336d 48%, #0a1a3c 100%);
    box-shadow: 0 0 0 .1em rgba(6,12,28,.85), 0 0 0 .17em rgba(255,255,255,.35), inset 0 0 0 .3em #0a1a3c, inset 0 0 0 .38em #d9ad48, inset 0 0 0 .55em #0a1a3c, inset 0 0 0 .6em rgba(217,173,72,.5);
    display: flex; flex-direction: column; align-items: center; padding: 7% 8% 5.5%; }
  .bk-guil { position: absolute; inset: 0; width: 100%; height: 100%; -webkit-mask-image: radial-gradient(ellipse 75% 42% at 50% 30%, #000 35%, transparent 78%); mask-image: radial-gradient(ellipse 75% 42% at 50% 30%, #000 35%, transparent 78%); }
  .bk-guil path { fill: none; stroke: #d4af6a; stroke-width: .16; opacity: .26; }
  /* calles reales del lugar */
  .bk-map.real { -webkit-mask-image: radial-gradient(ellipse 85% 55% at 50% 26%, #000 40%, transparent 85%); mask-image: radial-gradient(ellipse 85% 55% at 50% 26%, #000 40%, transparent 85%); }
  .bk-map.real path { opacity: 1; stroke-linecap: round; stroke-linejoin: round; }
  .bk-map.real .sm { stroke: rgba(212,175,106,.42); stroke-width: .55; }
  .bk-map.real .sb { stroke: rgba(230,200,140,.7); stroke-width: 1.15; }
  .bk-map.real .st2 { stroke: rgba(212,175,106,.3); stroke-width: .4; stroke-dasharray: 1 1.4; }
  .bk-map.real .sp { fill: #f1dfb2; }
  .bk > *:not(.bk-guil) { position: relative; }
  .bk-top { width: 100%; display: flex; align-items: center; gap: .6em; font: 700 .7em/1 var(--disp); color: #f1d385; }
  .bk-top i { flex: 1; height: 1px; background: linear-gradient(90deg, rgba(212,175,106,.6), rgba(212,175,106,.1)); }
  .bk-seal { width: 62%; margin: 5% 0 2%; transform: rotate(-7deg); filter: drop-shadow(0 .4em .8em rgba(0,0,0,.45)); }
  .bk-seal .s1 { fill: rgba(7,19,48,.82); stroke: #e2b955; stroke-width: 2.4; }
  .bk-seal .s2 { fill: none; stroke: #e2b955; stroke-width: 5; stroke-dasharray: 1.2 6.567; opacity: .9; }
  .bk-seal .sf { clip-path: circle(50%); transform-box: fill-box; transform-origin: center; transform: rotate(7deg); }   /* (el sello va girado -7°: la foto, derecha) */
  .bk-seal .s3 { fill: none; stroke: #f1dfb2; stroke-width: 1.4; }
  .bk-seal .s4 { fill: none; stroke: rgba(255,255,255,.35); stroke-width: .6; stroke-dasharray: 2 2.5; }
  .bk-seal .st { fill: #f6e3a1; font: 700 11px var(--disp); letter-spacing: 1.2px; }
  .bk-seal .se { text-anchor: middle; font-size: 46px; }
  .bk-seal .sr { text-anchor: middle; fill: #fff4d6; font: 700 11px var(--disp); letter-spacing: 3px; }
  .bk-name { font: 800 calc(1.36em * var(--k, 1))/1.06 var(--disp); text-align: center; color: #fff; letter-spacing: -.02em; text-wrap: balance;
    max-width: 100%; overflow-wrap: break-word; }
  .bk-sub { font-size: .68em; color: #b9c9e8; margin-top: .45em; text-align: center; }
  .bk-motto { margin-top: auto; margin-bottom: .9em; width: 100%; display: flex; align-items: center; gap: .6em; font: 500 .58em/1.2 var(--disp); color: #e6cb8a; white-space: nowrap; }
  .bk-motto i { flex: 1; height: 1px; background: rgba(212,175,106,.35); }
  .bk-grid { width: 100%; display: grid; grid-template-columns: 1fr 1fr; border-top: 1px solid rgba(212,175,106,.35); }
  .bk-grid div { padding: .5em .2em .45em; border-bottom: 1px solid rgba(212,175,106,.18); min-width: 0; }
  .bk-grid div:nth-child(odd) { border-right: 1px solid rgba(212,175,106,.18); padding-right: .6em; }
  .bk-grid div:nth-child(even) { padding-left: .7em; }
  .bk-grid small { display: block; font-size: .56em; color: #9fb2d8; font-weight: 500; }
  .bk-grid b { display: block; font: 700 .84em/1.2 var(--disp); color: #fff; margin-top: .15em; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .bk-foot { width: 100%; display: flex; justify-content: space-between; margin-top: .7em; font-size: .5em; color: #9fb2d8; font-variant-numeric: tabular-nums; }
  @media (hover: hover) { .tcg-back .tcg-glare { opacity: .1 !important; } }
  .tcg.flat .tcg-rot { transform: none; } .tcg.flat .tcg-face { box-shadow: none; }
  /* --- mazos por ciudad --- */
  .cstack { margin: 10px 0; }
  .cs-country { margin: 18px 2px 4px; font-size: 18px; font-weight: 800; } .cs-country span { opacity: .55; font-weight: 600; font-size: 14px; margin-left: 4px; }
  .cs-head { width: 100%; display: flex; align-items: center; gap: 16px; padding: 12px 14px; border-radius: 16px; border: 1px solid rgba(127,127,127,.22); background: rgba(127,127,127,.06); cursor: pointer; text-align: left; font: inherit; color: inherit; }
  .cstack.open .cs-head { background: rgba(127,127,127,.12); }
  .cs-deck { position: relative; width: 86px; height: 120px; flex: none; }
  .cs-c { position: absolute; left: 6px; top: 4px; width: 72px; --w: 72px; transform: rotate(calc((var(--k) - 1) * 7deg)) translateX(calc((var(--k) - 1) * 6px)); transform-origin: 50% 90%; filter: drop-shadow(0 3px 5px rgba(0,0,0,.25)); pointer-events: none; }
  .cs-c .tcg.mini { font-size: calc(72px / 26); }
  .cs-info { flex: 1; display: flex; flex-direction: column; gap: 3px; min-width: 0; }
  .cs-info b { font-size: 17px; } .cs-info small { opacity: .7; font-size: 13.5px; }
  .cs-rar { font-size: 12.5px; opacity: .85; } .cs-rar i { display: inline-block; width: 9px; height: 9px; border-radius: 50%; margin: 0 3px 0 6px; }
  .cs-rar i.r-legendario { background: #f5b301; } .cs-rar i.r-epico { background: #a855f7; } .cs-rar i.r-raro { background: #3b82f6; } .cs-rar i.r-comun { background: #9aa4b2; }
  .cs-chev { font-size: 26px; opacity: .5; transition: transform .2s; } .cstack.open .cs-chev { transform: rotate(90deg); }
  .cs-grid { padding: 12px 2px 4px; }
  .cs-grid[hidden] { display: none !important; }   /* la rejilla de cartas no debe ganar al "cerrado" */
  /* --- vista grande --- */
  #tcg-view { position: fixed; inset: 0; z-index: 3000; display: none; place-items: center; padding-bottom: calc(92px + env(safe-area-inset-bottom)); background: radial-gradient(circle at 50% 40%, rgba(40,20,80,.75), rgba(5,5,20,.92)); backdrop-filter: blur(6px); }
  #tcg-view.show { display: grid; animation: tcgfade .25s ease-out; }
  @keyframes tcgfade { from { opacity: 0; } }
  .tcg-stage-wrap { --w: min(94vw, 460px, calc((100vh - 150px) * .63)); width: var(--w); display: flex; flex-direction: column; align-items: center; gap: 10px; animation: tcgpop .6s cubic-bezier(.2,1.5,.4,1); }
  .tcg-stage-wrap .tcg { aspect-ratio: 63 / 98; }
  @keyframes tcgpop { from { transform: scale(.4) rotate(-12deg); opacity: 0; } }
  .tcg-badge { background: linear-gradient(90deg, #ffd166, #ffb700); color: #3a2500; font-weight: 900; padding: 6px 16px; border-radius: 99px; box-shadow: 0 0 30px #ffb700aa; font-size: 15px; }
  .tcg-actions { position: fixed; left: 50%; bottom: calc(14px + env(safe-area-inset-bottom)); transform: translateX(-50%); display: flex; gap: 4px; padding: 6px;
    border-radius: 22px; background: rgba(20,18,40,.72); border: 1px solid rgba(255,255,255,.12); backdrop-filter: blur(14px); box-shadow: 0 10px 30px rgba(0,0,0,.45); max-width: calc(100vw - 20px); }
  .tcg-actions button { border: 0; background: transparent; color: #fff; min-width: 64px; padding: 8px 10px 6px; border-radius: 16px; cursor: pointer;
    display: flex; flex-direction: column; align-items: center; gap: 3px; font: 600 11.5px Inter, system-ui, sans-serif; letter-spacing: .01em; -webkit-tap-highlight-color: transparent; transition: background .15s, transform .15s; }
  .tcg-actions button i { font-style: normal; font-size: 20px; line-height: 1; display: grid; place-items: center; width: 38px; height: 38px; border-radius: 50%; background: rgba(255,255,255,.1); }
  .tcg-actions button span { opacity: .85; white-space: nowrap; }
  .tcg-actions button:hover { background: rgba(255,255,255,.08); } .tcg-actions button:active { transform: scale(.94); }
  .tcg-actions button.pri i { background: linear-gradient(135deg, #ff2e88, #ff7a3d); box-shadow: 0 0 16px rgba(255,46,136,.6); }
  .tcg-actions button.pri span { opacity: 1; color: #ffb3d1; }
  .tcg-hint { color: rgba(255,255,255,.6); font: 12.5px Inter, system-ui, sans-serif; margin: 0; text-align: center; }
  `;
  const st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);

  // ---------------- Mazos por ciudad: cada ciudad es un mazo cerrado; al tocarlo se despliegan sus cartas ----------------
  // groups: [{ city, ids:[...] }] · getData(id) → datos de la carta (puede ser async) · onCell(el, id) al dibujar cada carta
  const RANKR = { legendario: 3, epico: 2, raro: 1, comun: 0 };
  // agrupa ciudades por país (con bandera) y ordena ambos alfabéticamente; "Otros" al final
  // nombre del país en el idioma elegido (por su código: el guardado viene de OpenStreetMap en castellano)
  let regiones = null;
  try { regiones = new Intl.DisplayNames([PM.LOCALE || 'es-ES'], { type: 'region' }); } catch (e) { /* navegador antiguo */ }
  const paisNombre = (c) => { try { if (regiones && c.cc && c.cc.length === 2) return regiones.of(c.cc.toUpperCase()); } catch (e) { /* código raro */ } return c.name; };
  function byCountry(groups, countries, mantenerOrden) {
    const col = (a, b) => a.localeCompare(b, PM.LOCALE || 'es', { sensitivity: 'base' });
    groups.forEach((g, idx) => { const c = (countries || {})[g.city]; g.country = c ? paisNombre(c) : 'Otros países'; g.flag = c ? PM.flag(c.cc) : '🌍'; g._ord = idx; });
    return groups.sort((a, b) => ((a.country === 'Otros países') - (b.country === 'Otros países')) || col(a.country, b.country)
      || ((a.city === 'Otros lugares') - (b.city === 'Otros lugares')) || (mantenerOrden ? a._ord - b._ord : col(a.city, b.city)));
  }
  async function stacks(container, groups, getData, onCell, gridClass) {
    container.innerHTML = groups.map((g, i) => (g.country && (i === 0 || groups[i - 1].country !== g.country)
      ? `<h4 class="cs-country">${g.flag || ''} ${esc(g.country)} <span>${groups.filter((x) => x.country === g.country).reduce((n, x) => n + x.ids.length, 0)}</span></h4>` : '') +
      `<div class="cstack" data-i="${i}">
      <button class="cs-head"><div class="cs-deck"></div>
        <div class="cs-info"><b>🏙️ ${esc(g.city)}</b><small>${g.ids.length} carta${g.ids.length > 1 ? 's' : ''}</small><span class="cs-rar"></span></div>
        <span class="cs-chev">›</span></button>
      <div class="cs-grid ${gridClass || ''}" hidden></div></div>`).join('');
    container.querySelectorAll('.cstack').forEach(async (el) => {
      const g = groups[+el.dataset.i];
      const datas = await Promise.all(g.ids.map(async (id) => [id, await getData(id)]));
      // las 3 más valiosas (y recientes) arriba del mazo
      datas.sort((a, b) => (RANKR[b[1].rarity] || 0) - (RANKR[a[1].rarity] || 0) || (b[1].t || 0) - (a[1].t || 0));
      el.querySelector('.cs-deck').innerHTML = datas.slice(0, 3).reverse().map(([, d], k, arr) =>
        `<div class="cs-c" style="--k:${arr.length - 1 - k}">${html(d, { mini: true })}</div>`).join('');
      const cnt = {}; datas.forEach(([, d]) => (cnt[d.rarity] = (cnt[d.rarity] || 0) + 1));
      el.querySelector('.cs-rar').innerHTML = ['legendario', 'epico', 'raro', 'comun'].filter((r) => cnt[r]).map((r) => `<i class="r-${r}"></i>${cnt[r]}`).join(' ');
      const grid = el.querySelector('.cs-grid');
      el.querySelector('.cs-head').addEventListener('click', () => {
        const open = grid.hidden;
        grid.hidden = !open; el.classList.toggle('open', open);
        if (open && !grid.childElementCount) {   // las cartas se dibujan solo al abrir el mazo
          datas.sort((a, b) => (b[1].t || 0) - (a[1].t || 0));
          grid.innerHTML = datas.map(([id, d]) => `<div class="tcg-cell" data-lm="${esc(id)}">${html(d, { mini: true })}</div>`).join('');
          grid.querySelectorAll('.tcg-cell').forEach((c) => onCell && onCell(c, c.dataset.lm));
        }
        if (open) setTimeout(() => el.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
      });
    });
  }

  return { _tamTitulo: tamTitulo, html, open, close, interactive, toPng, download, typeOf, stacks, byCountry };
})();
