// PintaMapa — abrir un sobre al conquistar una carta (peticiones del usuario, 12/13-nov-2026: «que salga de un sobre como
// cuando abres cartas de Pokémon»; «quiero rasgarlo y el sobre cerrado más realista: es algo principal del juego y muy cuidado»;
// 22-dic-2026: «haz el sobre más realista y visualmente mejor»).
// 1) El sobre llega girando y flota. Es una lámina metalizada en 3D (sobre3d.js): los reflejos siguen al dedo y a la inclinación
//    del móvil. Impreso: una rosa de los vientos con un pincel mojado en tu color por aguja, sobre las calles del sitio que has
//    conquistado (las que ya has pintado, en oro holográfico).
// 2) Lo RASGAS deslizando el dedo por arriba, hacia el lado que quieras: la tira se enrolla con el dedo y por la raja sale la luz
//    del color de la rareza. Si sueltas a medias se queda rasgado hasta ahí, como uno de verdad, y puedes seguir.
// 3) Rasgado: la tira sale volando, la boca se abre, la carta asoma y sale; el sobre vacío cae.
// 4) La carta queda boca abajo flotando, con un aura de su rareza (épica: rayos; legendaria: además una columna de luz).
// 5) Se da la vuelta sola con su explosión. 6) Viaja a la vista normal de la carta.
// Fluidez (23-dic-2026, «los sobres se atascan un poco en el móvil»): se prepara durante la cuenta atrás de la captura
// (PM.cards.preparaSobre) y por pasos; no llega volando hasta que está todo listo, así que nada pesado coincide con la animación.
// Las luces de la carta son sombras fijas (no filtros, que se recalculaban en cada fotograma) y debajo el mapa descansa.
// Se carga solo al conquistar (cards.js). Al terminar no queda nada en pantalla (ni animaciones, ni WebGL gastando).
PM.sobre = (function () {
  const reduce = (() => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { return false; } })();
  // luz de cada rareza: [principal, claro, oscuro]
  const COL = { comun: ['#9aa4b2', '#f1f5f9', '#475569'], raro: ['#3fa9ff', '#d6efff', '#1d4ed8'], epico: ['#b65cff', '#efdcff', '#6d28d9'], legendario: ['#ffb700', '#fff3c4', '#b45309'] };
  const NIVEL = { comun: 0, raro: 1, epico: 2, legendario: 3 };
  const rgb = (h) => { const m = /^#([0-9a-f]{6})$/i.exec(h || ''); const n = m ? parseInt(m[1], 16) : 0xe11d48; return [n >> 16 & 255, n >> 8 & 255, n & 255]; };
  const lineal = (h, k) => rgb(h).map((c) => Math.pow(c / 255, 2.2) * k);

  // ---------- sonidos (con el sintetizador de la app; los soplidos son ruido filtrado) ----------
  function ruido(dur, vol, desde, hasta) {
    const S = PM.sound; if (!S || !S.enabled) return;
    const ctx = S._ctx(); if (!ctx) return;
    const n = Math.floor(ctx.sampleRate * dur), buf = ctx.createBuffer(1, n, ctx.sampleRate), ch = buf.getChannelData(0);
    for (let i = 0; i < n; i++) ch[i] = (Math.random() * 2 - 1) * (1 - i / n);
    const src = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain(), t0 = ctx.currentTime;
    src.buffer = buf; f.type = 'bandpass'; f.Q.value = 1.4;
    f.frequency.setValueAtTime(desde, t0); f.frequency.exponentialRampToValueAtTime(hasta, t0 + dur);
    g.gain.setValueAtTime(vol, t0); g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    src.connect(f).connect(g).connect(ctx.destination); src.start(t0); src.stop(t0 + dur + 0.02);
    S._sleepSoon(Date.now() + dur * 1000 + 100);
  }
  // la carga antes de estallar: un zumbido que sube
  function sonidoCarga() {
    const S = PM.sound; if (!S || !S.enabled) return;
    ruido(0.75, 0.16, 250, 2600);
    [196, 247, 294, 392].forEach((f, i) => S.tone(f, 0.25, 'triangle', 0.035, i * 0.16, f * 1.5));
  }
  // el estallido: golpe grave, soplido y un brillo
  function sonidoEstallido() {
    const S = PM.sound; if (!S || !S.enabled) return;
    S.tone(90, 0.5, 'sine', 0.2, 0, 38);
    ruido(0.6, 0.55, 2200, 140);
    [1318, 1760, 2349].forEach((f, i) => S.tone(f, 0.18, 'sine', 0.03, 0.08 + i * 0.05));
  }
  function sonidoCarta(r, shiny) {
    const S = PM.sound; if (!S || !S.enabled) return;
    const t = (f, d, w, v, at, sl) => S.tone(f, d, w, v, at, sl);
    const k = NIVEL[r] || 0;
    if (k >= 3) t(110, 0.6, 'sine', 0.16, 0, 45);   // golpe grave de las legendarias
    const notas = [[659, 988], [523, 659, 988], [523, 659, 784, 1046], [392, 523, 659, 784, 1046, 1318]][k];
    notas.forEach((f, i) => t(f, 0.22 + k * 0.05, k >= 2 ? 'triangle' : 'sine', 0.06, 0.05 + i * 0.08));
    if (k >= 2) [1568, 2093, 2637].forEach((f, i) => t(f, 0.2, 'sine', 0.025, 0.4 + i * 0.07));   // brillo
    if (shiny) [2349, 2794, 3136, 3729].forEach((f, i) => t(f, 0.15, 'sine', 0.02, 0.7 + i * 0.06));
  }
  // el crujido de la lámina: chasquidos sueltos y agudos, no un soplido
  function crujido(dur, vol, densidad) {
    const S = PM.sound; if (!S || !S.enabled) return;
    const ctx = S._ctx(); if (!ctx) return;
    const n = Math.floor(ctx.sampleRate * dur), buf = ctx.createBuffer(1, n, ctx.sampleRate), ch = buf.getChannelData(0);
    let e = 0;
    for (let i = 0; i < n; i++) { if (Math.random() < densidad / ctx.sampleRate) e = 0.4 + Math.random() * 0.6; ch[i] = (Math.random() * 2 - 1) * e * (1 - i / n * 0.6); e *= 0.985; }
    const src = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain();
    src.buffer = buf; f.type = 'highpass'; f.frequency.value = 2400; g.gain.value = vol;
    src.connect(f).connect(g).connect(ctx.destination); src.start();
    S._sleepSoon(Date.now() + dur * 1000 + 100);
  }

  // ---------- chispas (lienzo, solo mientras se ven) ----------
  function chispas(cv) {
    const dpr = Math.min(1.5, devicePixelRatio || 1), W = innerWidth, H = innerHeight;
    cv.width = W * dpr; cv.height = H * dpr;
    const x = cv.getContext('2d'); x.scale(dpr, dpr);
    const P = []; let vivo = true, pide = 0, last = 0;
    const frame = (now) => {
      pide = 0; if (!vivo) return;
      const k = Math.min(3, (now - last) / 16.7); last = now;
      x.clearRect(0, 0, W, H);
      for (let i = P.length - 1; i >= 0; i--) {
        const p = P[i]; p.vy += p.g * k; p.vx *= Math.pow(0.982, k); p.vy *= Math.pow(0.99, k); p.x += p.vx * k; p.y += p.vy * k; p.life -= p.dec * k;
        if (p.life <= 0 || p.y > H + 40) { P.splice(i, 1); continue; }
        x.globalAlpha = Math.min(1, p.life * 1.6) * (0.55 + 0.45 * Math.sin(now / 60 + p.f)); x.fillStyle = p.c;
        if (p.estrella) { x.save(); x.translate(p.x, p.y); x.rotate(p.f + now / 900); x.beginPath(); for (let j = 0; j < 8; j++) { const r = j % 2 ? p.s * 0.32 : p.s * 2, a = j * Math.PI / 4; x.lineTo(Math.cos(a) * r, Math.sin(a) * r); } x.fill(); x.restore(); }
        else { x.beginPath(); x.arc(p.x, p.y, p.s, 0, Math.PI * 2); x.fill(); }
      }
      x.globalAlpha = 1;
      if (P.length) pide = requestAnimationFrame(frame); else x.clearRect(0, 0, W, H);
    };
    // o = { x, y, n, cols, v (fuerza), g (peso), arriba, s (tamaño), dec (lo deprisa que se apagan) }
    const lanza = (o) => {
      if (!vivo || reduce) return;
      for (let i = 0; i < o.n; i++) {
        const a = Math.random() * Math.PI * 2, v = o.v * (0.35 + Math.random() * 0.85);
        P.push({ x: o.x + (Math.random() - 0.5) * (o.ancho || 0), y: o.y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - (o.arriba || 0), g: o.g == null ? 0.07 : o.g, life: 1, dec: (o.dec || 0.012) * (0.7 + Math.random() * 0.8),
          s: (o.s || 2.4) * (0.5 + Math.random()), c: o.cols[Math.floor(Math.random() * o.cols.length)], estrella: Math.random() < 0.4, f: Math.random() * 6 });
      }
      if (!pide) { last = performance.now(); pide = requestAnimationFrame(frame); }
    };
    return { lanza, parar: () => { vivo = false; } };
  }

  // ---------- lo que va impreso ----------
  // Dos lienzos del tamaño del sobre: «tinta» (los colores) y «capa» (rojo: oro; verde: oro holográfico; azul: relieve)
  const DISP = '"PM Display", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
  const respira = () => new Promise((ok) => setTimeout(ok, 0));   // (suelta el hilo entre paso y paso)
  const lienzo = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };
  // letras que caben: baja el tamaño hasta que entren en «ancho»
  const cabe = (x, txt, peso, px, ancho) => { let t = px; do { x.font = `${peso} ${t}px ${DISP}`; if (x.measureText(txt).width <= ancho) break; t -= 2; } while (t > 18); return t; };

  // las calles alrededor del sitio conquistado, unos 600 × 900 m. Devuelve false si aún no están cargadas
  function plano(x, m, W, H, cy, pos) {
    const pcs = [];
    if (pos && PM.world && PM.world.pieces) { const dLat = 0.0052, dLon = 0.0045 / Math.cos(pos[0] * Math.PI / 180); for (const pc of Object.values(PM.world.pieces)) { const q = pc.mid; if (q && Math.abs(q[0] - pos[0]) < dLat && Math.abs(q[1] - pos[1]) < dLon) pcs.push(pc); } }
    if (!pcs.length) return false;
    const k = Math.cos(pos[0] * Math.PI / 180), esc = W / 0.0066;
    const px = (q) => [W / 2 + (q[1] - pos[1]) * k * esc, cy - (q[0] - pos[0]) * esc];
    const pintado = (PM.state && PM.state.data && PM.state.data.painted) || {};
    const traza = (c, pc, w) => { c.beginPath(); pc.pts.forEach((q, i) => { const [a, b] = px(q); if (i) c.lineTo(a, b); else c.moveTo(a, b); }); c.lineWidth = w; c.stroke(); };
    for (const c of [x, m]) { c.lineCap = 'round'; c.lineJoin = 'round'; }
    x.strokeStyle = 'rgba(168,205,255,.42)'; m.strokeStyle = 'rgba(0,0,255,.35)';
    for (const pc of pcs) if (!pintado[pc.id]) { const w = pc.wide ? 7 : pc.trail ? 2.2 : 3.6; traza(x, pc, w); traza(m, pc, w + 2); }
    // las que ya has pintado, en oro holográfico y con más relieve
    x.strokeStyle = '#f0c866'; m.strokeStyle = '#0f0';
    m.globalCompositeOperation = 'lighter';
    const tuyas = pcs.filter((pc) => pintado[pc.id]);
    for (const pc of tuyas) { traza(x, pc, pc.wide ? 14 : 11); traza(m, pc, pc.wide ? 14 : 11); }
    m.strokeStyle = 'rgba(0,0,255,.8)'; for (const pc of tuyas) traza(m, pc, pc.wide ? 12 : 9);
    m.globalCompositeOperation = 'source-over';
    return true;
  }
  // líneas de rumbo, como en las cartas de navegar antiguas: el fondo del sobre, haya calles o no
  function rumbos(x, W, H, cx, cy, fuerte) {
    x.save(); x.strokeStyle = `rgba(150,190,255,${fuerte ? 0.26 : 0.12})`; x.lineWidth = 1.6;
    const R = W * 0.62, nodos = [];
    for (let i = 0; i < 16; i++) { const a = i * Math.PI / 8; nodos.push([cx + Math.cos(a) * R, cy + Math.sin(a) * R]); }
    const recta = (px, py, a) => { x.beginPath(); x.moveTo(px - Math.cos(a) * 2200, py - Math.sin(a) * 2200); x.lineTo(px + Math.cos(a) * 2200, py + Math.sin(a) * 2200); x.stroke(); };
    for (let i = 0; i < 16; i++) recta(cx, cy, i * Math.PI / 16);
    for (let i = 0; i < 16; i++) for (const s of [3, 5]) { const a = nodos[i], b = nodos[(i + s) % 16]; recta(a[0], a[1], Math.atan2(b[1] - a[1], b[0] - a[0])); }
    x.restore();
  }
  // la rosa de los vientos. x: tinta; m: capa (o null, para el dorso de la carta, que no es metálico)
  function rosa(x, m, cx, cy, R, color) {
    const T = Math.PI * 2, oro = x.createLinearGradient(cx - R, cy - R, cx + R, cy + R);
    oro.addColorStop(0, '#fff0bd'); oro.addColorStop(0.35, '#e2b955'); oro.addColorStop(0.6, '#a87a23'); oro.addColorStop(0.8, '#edcb74'); oro.addColorStop(1, '#8c6419');
    const met = (f, k) => { if (!m) return; m.save(); m.globalCompositeOperation = 'lighter'; m.fillStyle = m.strokeStyle = `rgb(${Math.round(255 * k)},0,150)`; f(m); m.restore(); };
    const quita = (f) => { if (!m) return; m.save(); m.fillStyle = m.strokeStyle = '#000'; f(m); m.restore(); };
    // el fondo del disco apaga el plano para que la rosa se lea
    const g = x.createRadialGradient(cx, cy, R * 0.2, cx, cy, R * 1.02); g.addColorStop(0, 'rgba(7,19,48,.97)'); g.addColorStop(0.86, 'rgba(7,19,48,.92)'); g.addColorStop(1, 'rgba(7,19,48,.8)');
    x.fillStyle = g; x.beginPath(); x.arc(cx, cy, R, 0, T); x.fill();
    if (m) { m.save(); m.fillStyle = 'rgba(0,0,0,.96)'; m.beginPath(); m.arc(cx, cy, R, 0, T); m.fill(); m.restore(); }
    // aros y graduación
    x.strokeStyle = oro;
    const aro = (r, w) => { const f = (c) => { c.lineWidth = w; c.beginPath(); c.arc(cx, cy, r, 0, T); c.stroke(); }; f(x); met(f, 1); };
    aro(R, R * 0.028); aro(R * 0.865, R * 0.009); aro(R * 0.40, R * 0.009);
    for (let i = 0; i < 72; i++) { const a = i * T / 72, l = i % 6 ? (i % 2 ? 0.035 : 0.055) : 0.095, f = (c) => { c.lineWidth = i % 6 ? R * 0.009 : R * 0.018; c.beginPath(); c.moveTo(cx + Math.cos(a) * R * 0.97, cy + Math.sin(a) * R * 0.97); c.lineTo(cx + Math.cos(a) * R * (0.97 - l), cy + Math.sin(a) * R * (0.97 - l)); c.stroke(); }; f(x); met(f, 1); }
    // puntas: media cara de oro claro, media en sombra (como grabadas)
    const punta = (a, r, ancho) => {
      const p = [cx + Math.cos(a) * r, cy + Math.sin(a) * r];
      for (const s of [-1, 1]) {
        const b = a + s * ancho, q = [cx + Math.cos(b) * R * 0.155, cy + Math.sin(b) * R * 0.155];
        const f = (c) => { c.beginPath(); c.moveTo(cx, cy); c.lineTo(q[0], q[1]); c.lineTo(p[0], p[1]); c.closePath(); c.fill(); };
        quita(f);
        if (s > 0) { x.fillStyle = '#6d4c12'; f(x); met(f, 0.42); } else { x.fillStyle = oro; f(x); met(f, 1); }
      }
    };
    for (let i = 0; i < 8; i++) punta(i * T / 8 + T / 16, R * 0.36, T / 16);
    for (let i = 0; i < 4; i++) punta(i * T / 4 + T / 8, R * 0.62, T / 12);
    for (const i of [0, 2]) punta(i * T / 4, R * 0.84, T / 9);
    // la pincelada en tu color: sale del norte y recorre el aro
    const [r0, g0, b0] = rgb(color), pel = 26, w = R * 0.15;
    let s = 7; const az = () => (s = (s * 16807) % 2147483647) / 2147483647;
    for (let i = 0; i < pel; i++) {
      const t = i / (pel - 1) - 0.5, rr = R * 1.005 + t * w, fin = -T / 4 + T * (0.30 + (az() - 0.5) * 0.085 - Math.abs(t) * 0.05), ini = -T / 4 - 0.015 + Math.abs(t) * 0.02;
      const luz = 1 + (az() - 0.5) * 0.34 + (t < -0.1 && t > -0.3 ? 0.18 : 0), col = [r0, g0, b0].map((c) => Math.max(0, Math.min(255, Math.round(c * luz))));
      const f = (c) => { c.lineCap = 'round'; c.lineWidth = w / pel * 2.1; c.beginPath(); c.arc(cx, cy, rr, ini, fin); c.stroke(); };
      quita(f); x.strokeStyle = `rgb(${col})`; f(x);
      if (m) { m.save(); m.globalCompositeOperation = 'lighter'; m.strokeStyle = `rgba(0,0,255,${0.32 + az() * 0.14})`; f(m); m.restore(); }
    }
    // la aguja es un pincel: el mango hacia el sur, el pelo mojado hacia el norte
    const Y = (k) => cy - R * k, X = (k) => cx + R * k;
    const forma = (pts) => (c) => { c.beginPath(); pts(c); c.closePath(); c.fill(); };
    const sombra = (f) => { x.save(); x.shadowColor = 'rgba(0,0,0,.65)'; x.shadowBlur = R * 0.06; x.shadowOffsetY = R * 0.025; f(x); x.restore(); };
    const mango = forma((c) => { c.moveTo(X(-0.036), Y(0.34)); c.bezierCurveTo(X(-0.085), Y(0.05), X(-0.05), Y(-0.45), X(-0.012), Y(-0.80)); c.quadraticCurveTo(X(0), Y(-0.84), X(0.012), Y(-0.80)); c.bezierCurveTo(X(0.05), Y(-0.45), X(0.085), Y(0.05), X(0.036), Y(0.34)); });
    const lg = x.createLinearGradient(X(-0.07), 0, X(0.07), 0); lg.addColorStop(0, '#b9ad97'); lg.addColorStop(0.3, '#fffaf0'); lg.addColorStop(0.55, '#ece2cd'); lg.addColorStop(1, '#8b7d64');
    quita(mango); x.fillStyle = lg; sombra(mango);
    if (m) { m.save(); m.globalCompositeOperation = 'lighter'; m.fillStyle = '#0000c0'; mango(m); m.restore(); }
    const virola = forma((c) => { c.moveTo(X(-0.036), Y(0.33)); c.lineTo(X(-0.062), Y(0.56)); c.lineTo(X(0.062), Y(0.56)); c.lineTo(X(0.036), Y(0.33)); });
    quita(virola); x.fillStyle = oro; virola(x); met(virola, 1);
    x.strokeStyle = 'rgba(90,60,10,.7)'; x.lineWidth = R * 0.008; for (const k of [0.37, 0.52]) { x.beginPath(); x.moveTo(X(-0.056), Y(k)); x.lineTo(X(0.056), Y(k)); x.stroke(); }
    const pelo = forma((c) => { c.moveTo(X(-0.060), Y(0.555)); c.bezierCurveTo(X(-0.135), Y(0.76), X(-0.085), Y(0.92), X(0.012), Y(1.085)); c.bezierCurveTo(X(0.075), Y(0.95), X(0.135), Y(0.76), X(0.060), Y(0.555)); });
    const hum = [r0, g0, b0], cl = (k) => `rgb(${hum.map((c) => Math.round(Math.max(0, Math.min(255, k > 1 ? c + (255 - c) * (k - 1) : c * k))))})`;
    const pg = x.createLinearGradient(X(-0.11), 0, X(0.12), 0); pg.addColorStop(0, cl(0.62)); pg.addColorStop(0.32, cl(1.32)); pg.addColorStop(0.55, cl(1)); pg.addColorStop(1, cl(0.5));
    quita(pelo); x.fillStyle = pg; sombra(pelo);
    if (m) { m.save(); m.globalCompositeOperation = 'lighter'; m.fillStyle = '#0000d0'; pelo(m); m.restore(); }
    // (la raíz del pelo, aún seca)
    const seco = x.createLinearGradient(0, Y(0.555), 0, Y(0.70)); seco.addColorStop(0, 'rgba(38,24,12,.85)'); seco.addColorStop(1, 'rgba(38,24,12,0)');
    x.save(); x.beginPath(); x.rect(X(-0.2), Y(0.70), R * 0.4, R * 0.146); x.clip(); x.fillStyle = seco; pelo(x); x.restore();
  }
  // un texto en oro con relieve
  function dorado(x, m, txt, px, py, borde) {
    const h = parseFloat(x.font.match(/([\d.]+)px/)[1]), g = x.createLinearGradient(0, py - h * 0.75, 0, py + h * 0.1);
    g.addColorStop(0, '#fff3c9'); g.addColorStop(0.45, '#e6bd5a'); g.addColorStop(0.55, '#b4852a'); g.addColorStop(1, '#f1d385');
    x.save(); x.lineJoin = 'round'; x.strokeStyle = 'rgba(5,13,34,.9)'; x.lineWidth = borde; x.strokeText(txt, px, py); x.fillStyle = g; x.fillText(txt, px, py); x.restore();
    if (!m) return;
    m.save(); m.font = x.font; m.textAlign = x.textAlign; m.lineJoin = 'round';
    m.strokeStyle = '#000'; m.lineWidth = borde; m.strokeText(txt, px, py);
    m.globalCompositeOperation = 'lighter'; m.fillStyle = '#f00'; m.fillText(txt, px, py);
    m.filter = 'blur(2.5px)'; m.fillStyle = '#00f'; m.fillText(txt, px, py); m.restore();
  }
  function fondoAzul(x, W, H, cx, cy) {
    const g = x.createRadialGradient(cx, cy, W * 0.05, cx, cy, H * 0.62);
    g.addColorStop(0, '#2f7fd6'); g.addColorStop(0.45, '#1d55a6'); g.addColorStop(1, '#0f2a5e');
    x.fillStyle = g; x.fillRect(0, 0, W, H);
  }
  // Devuelve { tinta, capa, dorso, calles } (calles: si ya estaban cargadas)
  async function arte(d) {
    const E = PM.sobre3d, W = E.TW, H = E.TH, tinta = lienzo(W, H), capa = lienzo(W, H), x = tinta.getContext('2d'), m = capa.getContext('2d');
    const cx = W / 2, cy = H * 0.505, R = W * 0.315;
    fondoAzul(x, W, H, cx, cy); m.fillStyle = '#000'; m.fillRect(0, 0, W, H);
    rumbos(x, W, H, cx, cy, true);
    await respira();
    const calles = plano(x, m, W, H, cy, d.pos);
    await respira();
    // (arriba y abajo el plano se apaga: ahí van las letras)
    const v = x.createLinearGradient(0, 0, 0, H); v.addColorStop(0, 'rgba(8,22,56,1)'); v.addColorStop(0.17, 'rgba(8,22,56,.88)'); v.addColorStop(0.30, 'rgba(8,22,56,0)'); v.addColorStop(0.70, 'rgba(8,22,56,0)'); v.addColorStop(0.80, 'rgba(8,22,56,.85)'); v.addColorStop(1, 'rgba(8,22,56,1)');
    x.fillStyle = v; x.fillRect(0, 0, W, H);
    const vm = m.createLinearGradient(0, 0, 0, H); for (const [s, a] of [[0, 1], [0.19, 1], [0.29, 0], [0.70, 0], [0.79, 1], [1, 1]]) vm.addColorStop(s, `rgba(0,0,0,${a})`);
    m.fillStyle = vm; m.fillRect(0, 0, W, H);
    rosa(x, m, cx, cy, R, d.color);
    await respira();
    // la marca
    x.textAlign = 'center'; x.textBaseline = 'alphabetic';
    cabe(x, 'PintaMapa', 800, 184, W * 0.80); dorado(x, m, 'PintaMapa', cx, H * 0.232, 14);
    await respira();
    // abajo, la ciudad y lo que lleva dentro
    if (d.city) { cabe(x, d.city, 700, 92, W * 0.78); x.save(); x.shadowColor = 'rgba(3,9,26,.8)'; x.shadowBlur = 10; x.shadowOffsetY = 4; x.fillStyle = '#f7f2e6'; x.fillText(d.city, cx, H * 0.852); x.restore(); m.save(); m.globalCompositeOperation = 'lighter'; m.font = x.font; m.textAlign = 'center'; m.filter = 'blur(2px)'; m.fillStyle = 'rgba(0,0,255,.6)'; m.fillText(d.city, cx, H * 0.852); m.restore(); }
    const pie = PM.t('Contiene 1 carta') + (d.number ? '  ·  Nº ' + d.number : '');
    cabe(x, pie, 500, 36, W * 0.78); x.fillStyle = 'rgba(214,228,255,.88)'; x.fillText(pie, cx, H * (d.city ? 0.894 : 0.86));
    // los cierres: lámina casi sin tinta; y la línea por la que se rasga
    for (const [a, b] of [[0, E.V.cierre], [E.V.pie, 1]]) { x.fillStyle = '#29426f'; x.fillRect(0, a * H, W, (b - a) * H); m.fillStyle = '#000'; m.fillRect(0, a * H, W, (b - a) * H); }
    x.fillStyle = 'rgba(240,205,120,.85)'; for (let i = 14; i < W; i += 26) x.fillRect(i, E.V.rasga * H - 1.5, 13, 3);
    return { tinta, capa, calles };
  }
  // el dorso de la carta: el mismo dibujo, sin el nombre del sitio (no se ve qué te ha tocado hasta que se da la vuelta)
  async function dorso(d) {
    const W = 860, H = 1338, c = lienzo(W, H), x = c.getContext('2d'), cx = W / 2, cy = H * 0.46;
    fondoAzul(x, W, H, cx, cy); rumbos(x, W, H, cx, cy, true);
    x.fillStyle = 'rgba(7,18,46,.42)'; x.fillRect(0, 0, W, H);
    await respira();
    rosa(x, null, cx, cy, W * 0.33, d.color);
    await respira();
    x.textAlign = 'center'; cabe(x, 'PintaMapa', 800, 118, W * 0.62); dorado(x, null, 'PintaMapa', cx, H * 0.835, 8);
    // marco: borde azul noche, filete de oro
    x.strokeStyle = '#0a1a3c'; x.lineWidth = 56; x.strokeRect(0, 0, W, H);
    const g = x.createLinearGradient(0, 0, W, H); g.addColorStop(0, '#fff0bd'); g.addColorStop(0.3, '#d9ad48'); g.addColorStop(0.55, '#94691c'); g.addColorStop(0.78, '#f0cf7c'); g.addColorStop(1, '#a3761f');
    const marco = (i, w, r) => { x.strokeStyle = g; x.lineWidth = w; x.beginPath(); if (x.roundRect) x.roundRect(i, i, W - 2 * i, H - 2 * i, r); else x.rect(i, i, W - 2 * i, H - 2 * i); x.stroke(); };
    marco(30, 6, 26); marco(44, 2, 16);
    return c;
  }

  // los rayos de detrás: un lienzo pequeño que se estira (el degradado de antes ocupaba el doble de la pantalla y pesaba lo suyo)
  function rayos(cv, color) {
    const N = cv.width = cv.height = 640, x = cv.getContext('2d'), c = N / 2, [r, g, b] = rgb(color), G = x.createRadialGradient(c, c, 0, c, c, c * Math.SQRT2 * 0.55);
    G.addColorStop(0, `rgb(${r},${g},${b})`); G.addColorStop(0.09, `rgb(${r},${g},${b})`); G.addColorStop(1, `rgba(${r},${g},${b},0)`);
    x.fillStyle = G; x.beginPath();
    for (let i = 0; i < 18; i++) { const a = i * Math.PI / 9 - Math.PI / 2, a2 = a + Math.PI / 30; x.moveTo(c, c); x.lineTo(c + Math.cos(a) * N, c + Math.sin(a) * N); x.lineTo(c + Math.cos(a2) * N, c + Math.sin(a2) * N); x.closePath(); }
    x.fill();
  }

  // ---------- el sobre ----------
  const cl = (v, a, b) => Math.max(a, Math.min(b, v)), sua = (v) => { v = cl(v, 0, 1); return v * v * (3 - 2 * v); }, tramo = (t, a, d) => cl((t - a) / d, 0, 1), mezcla = (a, b, k) => a + (b - a) * k;
  // (devuelve una promesa: falla si no hay WebGL2, y entonces cards.js enseña la carta directamente)
  async function abrir(d, alFinal) {
    const viejo = document.getElementById('sobre'); if (viejo) { if (viejo._cancelar) viejo._cancelar(); viejo.remove(); }
    const r = COL[d.rarity] ? d.rarity : 'comun', k = NIVEL[r], [c1, c2, c3] = COL[r];
    const ov = document.createElement('div');
    ov.id = 'sobre'; ov.className = 'r-' + r + (d.shiny ? ' shiny' : '');
    ov.style.setProperty('--l1', c1); ov.style.setProperty('--l2', c2); ov.style.setProperty('--l3', c3);
    ov.innerHTML = `<canvas class="sb-rayos"></canvas><div class="sb-haz"></div><div class="sb-chorro"></div><canvas class="sb-cv"></canvas>
      <div class="sb-onda"></div><div class="sb-flash"></div><div class="sb-destello"></div>
      <button class="sb-saltar">${PM.t('Saltar')}</button>
      <div class="sb-escena">
        <div class="sb-aura"></div>
        <div class="sb-carta" style="--w: calc(var(--cw) * .86)"><div class="sb-flota2"><div class="sb-halo"></div><div class="sb-recorte">${PM.tcg.html(d)}</div><div class="sb-dorso"></div></div></div>
        <div class="sb-pack"></div>
        <div class="sb-mano"><i></i><svg viewBox="0 0 48 48" width="46" height="46" fill="rgba(10,22,48,.55)" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 27V9.5a3.5 3.5 0 0 1 7 0V21l10.6 2.2a5 5 0 0 1 4 5.6l-1.1 8.2a7 7 0 0 1-6.9 6h-6.4a8 8 0 0 1-6.2-3l-7.6-9.4a3.3 3.3 0 0 1 4.9-4.4z"/></svg></div>
      </div>
      <div class="sb-guia"><p class="g1">${PM.t('Desliza el dedo por arriba para rasgarlo')}</p></div>`;
    document.body.appendChild(ov);
    const $ = (s) => ov.querySelector(s), pack = $('.sb-pack'), chorro = $('.sb-chorro');
    let motor = null, cv = null;

    // fase: 0 sobre cerrado · 1 abriéndose · 2 carta boca abajo · 3 carta vuelta
    let fase = 0, terminado = false, autoGiro = 0, pide = 0;
    const T = (ms) => (reduce ? Math.min(ms, 60) : ms);
    const brillos = chispas($('.sb-cv'));
    // (los pasos del sobre, con su temporizador apuntado: «Saltar» los cancela todos. Antes seguían sonando, vibrando y
    // lanzando chispas sobre un sobre ya quitado —informe de Gemini, 20-nov-2026—)
    const timers = [];
    const tras = (f, ms) => { timers.push(setTimeout(() => { if (!terminado) f(); }, ms)); };
    const apagar3d = () => { cancelAnimationFrame(pide); pide = 0; if (motor) { const mo = motor; motor = null; mo.soltar(); } window.removeEventListener('deviceorientation', inclinaMovil); window.removeEventListener('resize', alCambiar); };
    const cancelar = () => {
      if (terminado) return; terminado = true;
      clearTimeout(autoGiro); timers.forEach(clearTimeout); brillos.parar(); apagar3d();
      document.documentElement.classList.remove('pm-desde-sobre', 'pm-sobre');
    };
    ov._cancelar = cancelar;
    const fin = () => {   // (Saltar: fuera el sobre y la carta directamente)
      if (terminado) return;
      cancelar();
      ov.classList.add('out'); setTimeout(() => ov.remove(), 300);
      alFinal();
    };
    $('.sb-saltar').addEventListener('click', (e) => { e.stopPropagation(); fin(); });

    // --- la imprenta: todo lo pesado, por pasos y ANTES de que el sobre asome ---
    requestAnimationFrame(() => ov.classList.add('on'));
    setTimeout(() => { if (!terminado && document.body.contains(ov)) document.documentElement.classList.add('pm-sobre'); }, 300);   // (tapado del todo: el mapa descansa)
    try {
      const base = PM.sobre3d.preparar(); base.catch(() => {});
      // las letras y las calles de alrededor, si aún no están (la app recién abierta, una carta de otra ciudad): se esperan un poco
      const falta = [];
      if (document.fonts && document.fonts.check && !document.fonts.check('800 40px "PM Display"')) falta.push(document.fonts.load('800 40px "PM Display"'), document.fonts.load('700 40px "PM Display"'));
      let calles = null;
      if (d.pos && PM.world && PM.world.ensureKeys && PM.world.tileKeyOf) {
        const ks = new Set(); for (const dy of [-0.004, 0, 0.004]) for (const dx of [-0.005, 0, 0.005]) ks.add(PM.world.tileKeyOf(d.pos[0] + dy, d.pos[1] + dx));
        calles = PM.world.ensureKeys([...ks]); falta.push(calles);
      }
      const plazo = (ps, ms) => Promise.race([Promise.allSettled(ps), new Promise((ok) => setTimeout(ok, ms))]);
      if (falta.length) await plazo(falta, 700);
      rayos($('.sb-rayos'), c1); await respira();
      if (PM.sound && PM.sound.enabled) { PM.sound._ctx(); PM.sound._sleepSoon(Date.now() + 1500); await respira(); }   // (abrir el sonido la primera vez también para la app un momento)
      const hoja = await arte(d), dor = await dorso(d);
      await plazo([...ov.querySelectorAll('.sb-carta img')].map((i) => (i.decode ? i.decode() : 0)), 400);   // (la foto, ya descomprimida)
      if (terminado) return;
      const b = pack.getBoundingClientRect();
      const mo = await PM.sobre3d.crear({ tinta: hoja.tinta, capa: hoja.capa, dorso: dor }, b.width, b.height);
      if (terminado) { mo.soltar(); return; }
      motor = mo; cv = mo.cv; cv.className = 'sb-gl'; ov.insertBefore(cv, $('.sb-cv'));
      $('.sb-dorso').appendChild(dor); await respira();
      if (terminado) return;
      // (las calles que lleguen tarde: se vuelve a imprimir, también por pasos, si el sobre sigue cerrado)
      if (!hoja.calles && calles) calles.then(async () => { const h = await arte(d); if (h.calles && !terminado && !fase && motor) await motor.renovar(h); }).catch(() => {});
    } catch (e) { if (terminado) return; cancelar(); ov.remove(); throw e; }
    // (Android puede quitarle la tarjeta gráfica a la app al pasar a segundo plano: entonces, la carta sin más)
    cv.addEventListener('webglcontextlost', () => { if (motor) fin(); });

    // --- la escena, fotograma a fotograma (con su propio reloj: si la app se tapa, espera) ---
    let reloj = 0, antes = 0, tA = null;                       // tA: cuándo empezó a abrirse
    let p = 0, pv = 0, dir = 1, alza = 0.32, alzaV = 0.32;      // lo rasgado (de verdad y lo que se ve), hacia qué lado y cuánto se levanta la tira
    const quiere = { x: 0, y: 0 }, gira = { x: 0, y: 0 };       // inclinación (la pide el dedo o el sensor)
    let golpe = 0, golpeT = -9;                                 // sacudida (al tocarlo, y el presentimiento)
    const D1 = 0.85 + k * 0.17, D2 = 0.62, T1 = 0.42, TFIN = T1 + D1 + D2;
    const E3 = PM.sobre3d, luzR = lineal(k ? c1 : '#dfe9ff', 1);
    let medidas = null, tiempos = [];
    const medir = () => {
      const b = pack.getBoundingClientRect(), c = $('.sb-carta'), e = $('.sb-escena').getBoundingClientRect();
      const cw = c.offsetWidth, ch = cw * 98 / 63, cyE = e.top + c.offsetTop + ch / 2;   // (offset: sin las animaciones de la carta)
      medidas = { caja: b, W: b.width, H: b.height, y: innerHeight / 2 - (b.top + b.height / 2), cw, cy: innerHeight / 2 - cyE, alto: innerHeight };
    };
    medir();
    function escena(dt) {
      const { W, H, y: y0, cw, cy, alto } = medidas, t = reloj;
      const sig = (a, b, v) => a + (b - a) * (1 - Math.exp(-dt * v));
      pv = p >= 1 ? Math.min(1.02, sig(pv, 1.15, 14)) : sig(pv, p, 24); alzaV = sig(alzaV, alza, 9);
      gira.x = sig(gira.x, quiere.x, 7); gira.y = sig(gira.y, quiere.y, 7);
      // llegada: sube girando desde abajo y se asienta
      const l = tramo(t, 0.05, 1.05), e = 1 - Math.pow(1 - l, 3.2), reb = Math.sin(l * Math.PI) * (1 - l) * 0.16;
      const vaiven = sua(tramo(t, 0.9, 0.8)) * (tA == null ? 1 : 1 - sua(tramo(t - tA, 0, 0.4)));
      const g = Math.exp(-(t - golpeT) * 7) * golpe * Math.sin((t - golpeT) * 46);
      const pos = { x: g * 16, y: y0 - (1 - e) * alto * 0.95 + reb * H * 0.25 + Math.sin(t * 1.35) * 5 * vaiven, z: 0,
        rx: gira.x + (1 - e) * 0.7 + Math.sin(t * 0.83) * 0.045 * vaiven, ry: gira.y + (1 - e) * -2.0 + Math.sin(t * 0.62 + 0.6) * 0.13 * vaiven, rz: (1 - e) * 0.32 + g * 0.06 + Math.sin(t * 0.9) * 0.012 * vaiven, s: 0.72 + 0.28 * e };
      const o = { p: Math.max(0, pv), dir, abre: 0, alza: alzaV, luz: [gira.y * 0.35, -gira.x * 0.35], t, resplandor: luzR.map((c) => c * (0.5 + 0.7 * pv)), sobre: pos, tira: true, carta: null, cartaTam: [W * 0.86, W * 0.86 * 98 / 63], sal: 0, liso: 0 };
      // la carta, dentro del sobre: pegada a su plano
      const dentroDe = (q, sube) => { const M = E3.mul(E3.girarX(q.rx), E3.mul(E3.girarY(q.ry), E3.girarZ(q.rz))), yy = (sube - 0.03 * H) * q.s; return { x: q.x + M[4] * yy, y: q.y + M[5] * yy, z: q.z + M[6] * yy, rx: q.rx, ry: q.ry, rz: q.rz, s: q.s }; };
      let sube = 0;
      if (tA != null) {
        const tt = t - tA, c1_ = sua(tramo(tt, T1, D1)), c2_ = tramo(tt, T1 + D1, D2), cae = c2_ * c2_;
        o.abre = 1 - Math.pow(1 - tramo(tt, 0.05, 0.45), 3);
        pos.rx += 0.36 * sua(tramo(tt, 0.05, 0.6));
        const tiembla = c1_ * (1 - c2_) * k * 0.9; pos.x += Math.sin(t * 71) * tiembla; pos.y += Math.sin(t * 87) * tiembla;
        pos.y -= H * 0.15 * c1_; sube = H * 0.40 * c1_;
        const arriba = dentroDe(pos, sube); o.boca = pos.y + H * (0.5 - E3.V.rasga);
        pos.y -= alto * 1.25 * cae; pos.rz += 0.5 * cae * dir; pos.rx += 0.5 * cae; pos.z -= 60 * cae;
        // libre: deja el sobre, se endereza y va a su sitio
        const s = sua(c2_), re = sua(tramo(c2_, 0.35, 0.65));
        o.carta = { x: mezcla(arriba.x, 0, s), y: mezcla(arriba.y, cy, sua(tramo(c2_, 0.25, 0.75))) + Math.sin(s * Math.PI) * H * 0.10, z: mezcla(arriba.z, 0, re), rx: mezcla(arriba.rx, 0, re), ry: mezcla(arriba.ry, 0, re), rz: mezcla(arriba.rz, 0, re), s: mezcla(arriba.s, cw / (W * 0.86), re) };
        o.sal = Math.max(c1_ * 0.45, s); o.liso = sua(tramo(c2_, 0.6, 0.4)); o.sombra = 1 - cae;
        const F = (0.8 + 0.7 * c1_ * (1 + k * 0.35)) * (1 - c2_); o.resplandor = luzR.map((c) => c * F * 1.35);
        const luz = sua(tramo(tt, 0.1, 0.5)) * (0.45 + 0.55 * c1_) * (1 - sua(tramo(c2_, 0.3, 0.7)));
        chorro.style.opacity = (luz * 0.8).toFixed(3); chorro.style.transform = `scale(${(0.6 + luz * 0.4).toFixed(3)})`;   // (directo a su capa, sin repasar los estilos de todo el sobre)
        // la tira, arrancada, sale volando y cae
        const f = tt / 0.85;
        if (f < 1) { const px = pos.x + dir * W * 0.42, py = y0 + H * 0.44, vu = E3.mover(px - dir * W * 0.62 * f, py + H * (0.62 * f - 0.80 * f * f), 150 * f); o.tira = E3.mul(vu, E3.mul(E3.girarZ(-dir * 1.7 * f), E3.mul(E3.girarY(dir * 1.9 * f), E3.mover(-px, -py, 0)))); o.tiraBrillo = 1 - sua(tramo(f, 0.6, 0.4)); } else o.tira = null;
        if (tt >= TFIN) return null;
      } else if (pv > 0.02) { o.carta = dentroDe(pos, 0); o.boca = pos.y + H * (0.5 - E3.V.rasga); }
      return o;
    }
    const cuadro = (ahora) => {
      pide = 0; if (terminado || !motor) return;
      let dt = Math.max(0, (ahora - antes) / 1000); if (dt > 0.4) dt = 0.016; antes = ahora;   // (en un móvil lento va a menos fotogramas, no a cámara lenta; tras un parón —app tapada—, sigue donde estaba)
      reloj += dt;
      let e; try { if (p >= 1 && pv >= 1 && tA == null && fase === 1) { tA = reloj; alAbrir(); } e = escena(dt); if (e) motor.pinta(e); } catch (er) { console.warn('sobre:', er); fin(); return; }
      if (!e) { cv.style.display = 'none'; fuera(); return; }
      // (si el móvil no llega a unos 45 fotogramas por segundo, se dibuja con algo menos de resolución. La mediana: un parón suelto
      // de la app no cuenta, que eso no lo arregla dibujar peor)
      tiempos.push(dt); if (tiempos.length >= 14) { tiempos.sort((q, w) => q - w); if (tiempos[7] > 0.022) motor.aligera(); tiempos = []; }
      pide = requestAnimationFrame(cuadro);
    };
    // el reflejo y la inclinación siguen al dedo; y sin dedo, al móvil (como la carta: la postura con la que lo miras es el centro)
    let base = null, dedo = null;
    function inclinaMovil(ev) {
      if (terminado || dedo || fase || ev.beta == null || ev.gamma == null) return;
      if (!base) base = { g: ev.gamma, b: ev.beta };
      base.g += (ev.gamma - base.g) * 0.006; base.b += (ev.beta - base.b) * 0.006;
      quiere.y = cl((ev.gamma - base.g) * 0.022, -0.5, 0.5); quiere.x = cl((ev.beta - base.b) * 0.018, -0.36, 0.36);
    }
    window.addEventListener('deviceorientation', inclinaMovil);
    function alCambiar() { if (motor) medir(); }
    window.addEventListener('resize', alCambiar);

    const pon = (v) => { p = cl(v, p, 1); };   // (lo rasgado no se vuelve a pegar)
    const sacude = (f) => { golpe = f; golpeT = reloj; };
    // rasgado entero: la tira sale volando, la boca se abre, la carta asoma con su luz, sale, el sobre cae; luego se da la vuelta
    // sola y viaja a su tamaño, justo donde queda en la vista normal. Sin más toques (petición del usuario, 13-nov-2026: «al
    // rasgar, que la carta salga y recupere su tamaño original sin toques extras»)
    function abrirYa() {
      if (fase) return; fase = 1; dedo = null; p = 1; quiere.x = quiere.y = 0;
      ov.classList.remove('rasgando'); ov.classList.add('abierto');
      crujido(0.32, 0.55, 900); ruido(0.35, 0.3, 3200, 900); PM.vibrate([30, 30, 60]);
      if (reduce) { apagar3d(); cv.style.display = 'none'; tras(fuera, 60); }
    }
    function alAbrir() {
      tras(() => { sonidoCarga(); PM.vibrate([12, 60, 14, 50, 18, 40, 24]); ruido(D1, 0.10, 900, 1700); }, T1 * 1000);
      tras(() => { crujido(0.3, 0.3, 500); ruido(0.45, 0.32, 2600, 300); }, (T1 + D1 + 0.05) * 1000);
    }
    // (soltar el WebGL tiene su coste: se deja para cuando ya no se mueve nada importante)
    function fuera() {   // la carta ya está fuera, boca abajo, con el aura de su rareza (un instante de suspense)
      if (terminado || fase !== 1) return; fase = 2;
      ov.classList.add('estalla', 'carta');
      sonidoEstallido(); PM.vibrate([90]);
      brillos.lanza({ x: innerWidth / 2, y: innerHeight * 0.45, n: 34 + k * 22, cols: ['#ffffff', '#fff3c4', c2, c1], v: 7 + k, ancho: 160 });
      if (k >= 1) ruido(0.9, 0.08 + k * 0.04, 400, 1200 + k * 600);
      if (k >= 3) PM.sound && PM.sound.enabled && PM.sound.tone(55, 1.2, 'sine', 0.12, 0, 70);   // (la legendaria retumba)
      tras(apagar3d, 420);
      autoGiro = setTimeout(girar, T(850 + k * 150));
    }
    function girar() {
      if (terminado || fase !== 2) return; fase = 3; clearTimeout(autoGiro);
      ov.classList.add('gira');
      sonidoCarta(r, d.shiny);
      PM.vibrate(k >= 3 ? [80, 40, 80, 40, 260] : k >= 2 ? [60, 40, 140] : [50]);
      brillos.lanza({ x: innerWidth / 2, y: innerHeight * 0.45, n: [24, 60, 120, 200][k] + (d.shiny ? 80 : 0), cols: [c1, c2, '#ffffff'].concat(d.shiny ? ['#ff2e88', '#22d3ee', '#a3e635'] : []), v: 5 + k * 2.4, arriba: 2, dec: 0.010 });
      autoGiro = setTimeout(aSuSitio, T(1500 + k * 250));
    }
    // la carta del sobre viaja hasta la carta de la vista normal (que se abre debajo, quieta y oculta) y se quita el sobre:
    // la misma carta, a su tamaño de siempre, sin saltos
    async function aSuSitio() {
      if (terminado) return; terminado = true;
      const yo = $('.sb-carta'), vista = () => document.getElementById('tcg-view');
      document.documentElement.classList.add('pm-desde-sobre');
      Promise.resolve(alFinal()).catch(() => {});
      let dest = null;
      for (let i = 0; i < 40 && !dest; i++) { await new Promise((ok) => setTimeout(ok, 40)); const v = vista(); dest = v && v.classList.contains('show') ? v.querySelector('.tcg') : null; }
      const quitar = () => { brillos.parar(); apagar3d(); ov.remove(); document.documentElement.classList.remove('pm-desde-sobre', 'pm-sobre'); if (dest) dest.style.visibility = ''; };
      if (!dest || reduce) { ov.classList.add('out'); setTimeout(quitar, 300); return; }
      dest.style.visibility = 'hidden';
      // (se parte de donde está ahora: sin la animación del giro, con la misma escala, y se lleva al hueco exacto)
      const escala = 1.1;
      yo.style.animation = 'none'; yo.style.transform = 'none'; yo.style.transformOrigin = '0 0';
      const a = yo.getBoundingClientRect(), b = dest.getBoundingClientRect();
      yo.style.transform = `translate(${(a.width * (1 - escala)) / 2}px, ${(a.height * (1 - escala)) / 2}px) scale(${escala})`;
      void yo.offsetWidth;
      ov.classList.add('paso'); document.documentElement.classList.remove('pm-sobre');
      yo.style.transition = 'transform .55s cubic-bezier(.3,1.05,.4,1)';
      yo.style.transform = `translate(${b.left - a.left}px, ${b.top - a.top}px) scale(${b.width / a.width})`;
      setTimeout(quitar, 580);
    }
    // tocar después de rasgar solo adelanta (nunca hace falta)
    ov.addEventListener('click', () => { if (fase === 2) girar(); });
    const inclina = (e) => {
      if (fase || (dedo && dedo.rasga)) return;
      const b = medidas.caja;
      quiere.y = cl((e.clientX - (b.left + b.width / 2)) / b.width, -1, 1) * 0.55; quiere.x = cl((e.clientY - (b.top + b.height / 2)) / b.height, -1, 1) * 0.5;
    };
    ov.addEventListener('pointermove', inclina);
    // rasgar: el dedo se arrastra de lado a lado por la parte de arriba del sobre; la tira se levanta con él
    let ultimoTick = 0, toques = 0;
    pack.addEventListener('pointerdown', (e) => {
      if (fase) return;
      const b = medidas.caja, arriba = e.clientY <= b.top + b.height * 0.42;
      dedo = { x: e.clientX, y: e.clientY, p0: p, rasga: arriba, movido: false };
      if (arriba) { quiere.x = quiere.y = 0; ov.classList.add('rasgando'); }
      try { pack.setPointerCapture(e.pointerId); } catch (er) { /* (sin captura: el dedo sigue funcionando sobre el sobre) */ }
    });
    pack.addEventListener('pointermove', (e) => {
      if (!dedo || fase) return;
      const dx = e.clientX - dedo.x, w = medidas.W;
      if (!dedo.movido && Math.hypot(dx, e.clientY - dedo.y) > 8) { dedo.movido = true; if (p === 0 && dx) dir = Math.sign(dx); }
      if (!dedo.rasga || !dedo.movido) return;
      alza = cl(0.32 + (dedo.y - e.clientY) / 260, 0.05, 0.8);
      pon(dedo.p0 + (dx * dir) / (w * 0.75));
      if (p - ultimoTick >= 0.07) { ultimoTick = p; crujido(0.09, 0.4, 1300); ruido(0.08, 0.16, 2600 + p * 1500, 1400); PM.vibrate(8);
        const b = medidas.caja; brillos.lanza({ x: b.left + b.width * (dir > 0 ? p : 1 - p), y: b.top + b.height * E3.V.rasga, n: 3, cols: ['#ffffff', '#dbe8ff', '#f6e3a1'], v: 1.6, g: 0.09, s: 1.3, dec: 0.022 }); }
      if (p >= 1) abrirYa();
    });
    const suelta = () => {
      if (!dedo || fase) return; const q = dedo; dedo = null; ov.classList.remove('rasgando'); quiere.x = quiere.y = 0; alza = 0.32;
      if (!q.movido) { toques++; sacude(0.7); crujido(0.12, 0.25, 700); PM.vibrate(15); if (toques >= 3) abrirYa(); return; }   // (a los 3 toques se abre solo)
      if (p >= 0.6) abrirYa();   // (casi entero: se acaba solo; a medias se queda rasgado hasta ahí)
    };
    pack.addEventListener('pointerup', suelta); pack.addEventListener('pointercancel', suelta);

    // --- en marcha ---
    // (un primer dibujo invisible, con todas las piezas: el primero de verdad es el que más cuesta, y así no pilla al sobre llegando)
    ov.classList.add('listo', 'previo');
    try { const e = escena(0); e.brillo = e.tiraBrillo = 0.001; e.sombra = 0; e.carta = e.carta || Object.assign({}, e.sobre); motor.pinta(e); await motor.alDia(); } catch (er) { if (!terminado) { cancelar(); ov.remove(); throw er; } return; }
    // (y a que la pantalla vaya suelta: la carta, los rayos y las luces se están dibujando ahora por primera vez en sus capas)
    await new Promise((ok) => { let a = 0, bien = 0, n0 = 0; const mira = (n) => { if (!n0) n0 = n; if (a && n - a < 34) bien++; else bien = 0; a = n; if ((bien >= 4 && n - n0 > 220) || n - n0 > 900 || terminado) ok(); else requestAnimationFrame(mira); }; requestAnimationFrame(mira); setTimeout(ok, 1200); });
    ov.classList.remove('previo');
    if (terminado) return;
    requestAnimationFrame((n) => { antes = n; if (reduce) reloj = 3; cuadro(n); });
    PM.vibrate(20); ruido(0.5, 0.14, 500, 1600); crujido(0.25, 0.12, 300);   // (llega volando)
    // presentimiento (mejoras de enganche, 30-nov-2026): una épica o una legendaria tiembla UNA vez antes de poder rasgarla, sin
    // decir cuál es; la sorpresa sigue en la carta. Las comunes y raras, quietas
    if (k >= 2 && !reduce) tras(() => { if (fase) return; sacude(k >= 3 ? 1.5 : 1); PM.vibrate(k >= 3 ? [20, 40, 20, 40, 30] : [15, 40, 15]); }, 1350);
    if (reduce) tras(abrirYa, 600);
  }

  // ---------- estilos ----------
  const css = document.createElement('style');
  css.textContent = `
  #sobre { --cw: min(94vw, 460px, calc((100vh - 150px) * .63)); position: fixed; inset: 0; padding-bottom: calc(92px + env(safe-area-inset-bottom)); box-sizing: border-box; z-index: 3200; overflow: hidden; display: grid; place-items: center; opacity: 0; transition: opacity .25s;
    background: #060d1c; background: radial-gradient(90% 60% at 50% 40%, #24385c 0%, #101d38 45%, #060d1c 100%); font-family: Inter, system-ui, sans-serif; color: #fff; touch-action: none; user-select: none; -webkit-user-select: none; }
  #sobre.on { opacity: 1; } #sobre.out { opacity: 0; }
  #sobre .sb-gl, #sobre .sb-cv { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; }
  #sobre .sb-gl { z-index: 3; } #sobre .sb-cv { z-index: 6; }
  #sobre .sb-saltar { position: absolute; top: calc(12px + env(safe-area-inset-top)); right: 12px; z-index: 8; border: 0; background: rgba(255,255,255,.09); color: rgba(255,255,255,.85); border-radius: 99px; padding: 0 18px; font: 600 14px Inter, system-ui, sans-serif; min-height: 40px; }
  #sobre .sb-escena { position: relative; will-change: transform; width: var(--cw); height: calc(var(--cw) * 98 / 63); perspective: 1200px; }
  /* (el sobre se dibuja en .sb-gl; esto es solo la zona donde se toca, de su mismo tamaño) */
  #sobre .sb-pack { position: absolute; inset: 5%; z-index: 7; cursor: grab; touch-action: none; }
  #sobre.rasgando .sb-pack { cursor: grabbing; } #sobre.abierto .sb-pack { pointer-events: none; }
  /* cómo se rasga: una estela que recorre la línea y un dedo de trazo */
  #sobre .sb-mano { position: absolute; z-index: 9; left: 50%; top: 14.5%; width: 0; height: 0; pointer-events: none; animation: sbMano 2.4s cubic-bezier(.45,.05,.4,1) 1.5s infinite both; transition: opacity .25s; }
  #sobre:not(.listo) .sb-mano, #sobre.previo .sb-mano { opacity: 0; animation: none; }
  #sobre .sb-mano svg { position: absolute; left: -20px; top: -4px; filter: drop-shadow(0 3px 8px rgba(0,0,0,.55)); }
  #sobre .sb-mano i { position: absolute; right: 0; top: -2px; width: calc(var(--cw) * .3); height: 4px; border-radius: 4px; background: linear-gradient(90deg, transparent, rgba(255,255,255,.95)); box-shadow: 0 0 14px rgba(255,255,255,.5); }
  #sobre.rasgando .sb-mano, #sobre.abierto .sb-mano { opacity: 0; animation: none; }
  /* abierto: la luz de la rareza sale a chorro por la boca (detrás del sobre) */
  #sobre .sb-chorro { position: absolute; left: 50%; top: 30%; width: calc(var(--cw) * 2.1); height: calc(var(--cw) * 1.9); margin: calc(var(--cw) * -.95) 0 0 calc(var(--cw) * -1.05); z-index: 2; pointer-events: none; opacity: 0; will-change: transform, opacity;
    background: radial-gradient(closest-side, var(--l2), var(--l1) 30%, transparent); }
  /* la carta fuera: destello y onda */
  #sobre .sb-flash { position: absolute; inset: 0; z-index: 7; background: radial-gradient(circle at 50% 45%, #fff 0%, var(--l2) 35%, transparent 78%); opacity: 0; pointer-events: none; }
  #sobre.estalla .sb-flash { animation: sbFlash .6s ease-out forwards; }
  #sobre .sb-onda { position: absolute; left: 50%; top: 45%; width: 40vmin; height: 40vmin; margin: -20vmin 0 0 -20vmin; z-index: 2; border-radius: 50%; opacity: 0; pointer-events: none;
    border: 2px solid var(--l2); box-shadow: 0 0 24px 4px var(--l1), inset 0 0 24px 4px var(--l1); }
  #sobre.estalla .sb-onda { animation: sbOnda .9s cubic-bezier(.1,.6,.3,1) forwards; }
  /* la carta boca abajo, flotando, con el aura de su rareza */
  #sobre .sb-carta { position: absolute; left: 7%; right: 7%; top: 12%; z-index: 4; opacity: 0; pointer-events: none; will-change: transform, opacity; }
  #sobre.listo .sb-carta { opacity: .004; }   /* (invisible, pero ya dibujada: así no hay que pintarla entera justo al salir) */
  #sobre .sb-flota2 { position: relative; will-change: transform; }
  #sobre .sb-halo { position: absolute; inset: 0; border-radius: 4.5% / 2.9%; opacity: 0; transition: opacity .35s; pointer-events: none; }
  #sobre .sb-carta .tcg { width: 100%; aspect-ratio: 63 / 98; }   /* (el mismo formato que en la vista de la carta: al llegar a su sitio encaja exacta) */
  #sobre.carta .sb-carta { opacity: 1; pointer-events: auto; cursor: pointer; animation: sbSale .5s cubic-bezier(.3,.9,.4,1) both; }
  #sobre.carta .sb-flota2 { animation: sbFlota2 2.6s ease-in-out .5s infinite alternate; }
  #sobre .sb-aura { position: absolute; left: -30%; right: -30%; top: 2%; bottom: 0; z-index: 1; opacity: 0; pointer-events: none; border-radius: 50%;
    background: radial-gradient(closest-side, var(--l1), transparent); }
  #sobre.carta:not(.r-comun) .sb-aura { animation: sbAura 1.6s ease-in-out .2s infinite alternate both; }
  #sobre .sb-halo { box-shadow: 0 0 28px 2px var(--l1); }
  #sobre.r-epico .sb-halo, #sobre.r-legendario .sb-halo { box-shadow: 0 0 30px 5px var(--l1), 0 0 84px 8px var(--l1); }
  #sobre.carta:not(.r-comun) .sb-halo, #sobre.gira .sb-halo { opacity: 1; }
  #sobre .sb-rayos { position: absolute; left: 50%; top: 42%; width: 200vmax; height: 200vmax; margin: -100vmax 0 0 -100vmax; opacity: 0; transition: opacity .6s; pointer-events: none; }
  #sobre.r-epico.carta .sb-rayos, #sobre.r-legendario.carta .sb-rayos, #sobre.gira .sb-rayos { opacity: .3; animation: sbGira 14s linear infinite; }
  /* la legendaria: una columna de luz dorada cae sobre la carta */
  #sobre .sb-haz { position: absolute; left: 50%; top: -10%; bottom: -10%; width: calc(var(--cw) * .9); margin-left: calc(var(--cw) * -.45); opacity: 0; pointer-events: none;
    background: linear-gradient(90deg, transparent, rgba(255,243,196,.35) 30%, rgba(255,255,255,.7) 50%, rgba(255,243,196,.35) 70%, transparent); transform-origin: 50% 0; }
  #sobre.r-legendario.carta .sb-haz { animation: sbHaz .9s cubic-bezier(.2,.8,.3,1) .15s both; }
  /* dorso genérico: el lugar no se ve hasta que la carta se da la vuelta */
  #sobre .sb-dorso { position: absolute; inset: 0; border-radius: 4.5% / 2.9%; overflow: hidden; background: #0a1a3c; will-change: opacity; }
  #sobre .sb-carta .sb-recorte { border-radius: 4.5% / 2.9%; } #sobre:not(.gira) .sb-carta .sb-recorte { overflow: hidden; overflow: clip; }   /* (ni el filete de imprescindible ni el de brillante asoman antes de tiempo) */
  #sobre .sb-carta .tcg-face { will-change: transform; }   /* (sin esto, las dos caras se redibujaban seis veces mientras giraba) */
  #sobre .sb-flash, #sobre .sb-destello, #sobre .sb-onda, #sobre .sb-aura, #sobre .sb-haz, #sobre .sb-rayos { will-change: transform, opacity; }
  #sobre.previo .sb-flash, #sobre.previo .sb-destello, #sobre.previo .sb-onda, #sobre.previo .sb-aura, #sobre.previo .sb-haz, #sobre.previo .sb-rayos { opacity: .004; }
  #sobre.previo .sb-dorso { opacity: 0; }   /* (mientras se prepara, destapa la cara: tapada, el navegador no la dibujaba hasta media vuelta) */
  #sobre .sb-dorso canvas { display: block; width: 100%; height: 100%; }
  /* la vuelta: destello del color de la rareza y la carta gira */
  #sobre .sb-destello { position: absolute; inset: 0; z-index: 5; pointer-events: none; opacity: 0; background: radial-gradient(circle at 50% 45%, var(--l2) 0%, var(--l1) 30%, transparent 70%); }
  #sobre.gira .sb-destello { animation: sbDestello .9s ease-out forwards; }
  #sobre.gira .sb-carta { animation: sbVuelta .9s cubic-bezier(.3,1.2,.5,1) both; }
  #sobre.gira .sb-flota2 { animation: none; }
  #sobre.gira .sb-dorso { animation: sbDorso .9s both; }
  #sobre.r-legendario.gira .sb-escena { animation: sbTiembla .5s .1s; }
  #sobre.shiny.gira .sb-halo { box-shadow: 0 0 40px 4px #ff2e88, 0 0 70px 8px #22d3ee; }
  /* guía: una frase en cada momento */
  #sobre .sb-guia { position: absolute; left: 0; right: 0; bottom: calc(34px + env(safe-area-inset-bottom)); text-align: center; z-index: 4; height: 1.6em; }
  #sobre .sb-guia p { position: absolute; left: 0; right: 0; margin: 0 24px; font: 500 16px Inter, system-ui, sans-serif; color: rgba(226,235,255,.85); opacity: 0; transition: opacity .35s; }
  #sobre.listo .sb-guia .g1 { opacity: 1; transition-delay: 1s; }
  #sobre.rasgando .sb-guia .g1, #sobre.abierto .sb-guia .g1 { opacity: 0; transition-delay: 0s; }
  #sobre.paso { background: transparent; transition: background .45s; }
  #sobre.paso .sb-rayos, #sobre.paso .sb-haz, #sobre.paso .sb-aura, #sobre.paso .sb-halo, #sobre.paso .sb-destello, #sobre.paso .sb-saltar, #sobre.paso .sb-guia { opacity: 0 !important; transition: opacity .35s; }
  html.pm-sobre #map { visibility: hidden; }
  html.pm-desde-sobre #tcg-view.show, html.pm-desde-sobre #tcg-view.show .tcg-stage-wrap { animation: none !important; }
  @keyframes sbMano { 0% { transform: translateX(calc(var(--cw) * -.38)); opacity: 0; } 14% { opacity: 1; } 62% { transform: translateX(calc(var(--cw) * .38)); opacity: 1; } 76%, 100% { transform: translateX(calc(var(--cw) * .38)); opacity: 0; } }
  @keyframes sbFlota2 { from { transform: translateY(0); } to { transform: translateY(-8px); } }
  @keyframes sbFlash { 0% { opacity: 0; } 14% { opacity: .8; } 100% { opacity: 0; } }
  @keyframes sbOnda { 0% { transform: scale(.6); opacity: 1; } 100% { transform: scale(4.5); opacity: 0; } }
  @keyframes sbSale { 0% { transform: none; } 40% { transform: scale(1.05); } 100% { transform: none; } }
  @keyframes sbAura { from { opacity: .45; transform: scale(.92); } to { opacity: .85; transform: scale(1.05); } }
  @keyframes sbHaz { 0% { opacity: 0; transform: scaleY(0); } 40% { opacity: 1; } 100% { opacity: .55; transform: scaleY(1); } }
  @keyframes sbDestello { 0% { opacity: 0; } 15% { opacity: .85; } 100% { opacity: 0; } }
  @keyframes sbGira { to { transform: rotate(360deg); } }
  @keyframes sbVuelta { 0% { transform: scale(1) rotateY(0); } 45% { transform: scale(1.16) rotateY(90deg); } 45.01% { transform: scale(1.16) rotateY(-90deg); } 100% { transform: scale(1.1) rotateY(0); } }
  @keyframes sbDorso { 0%, 45% { opacity: 1; } 45.01%, 100% { opacity: 0; } }
  @keyframes sbTiembla { 20% { transform: translate(-6px, 3px); } 40% { transform: translate(5px, -4px); } 60% { transform: translate(-4px, 2px); } 80% { transform: translate(3px, -1px); } }
  @media (prefers-reduced-motion: reduce) { #sobre *, #sobre.carta .sb-rayos { animation: none !important; } #sobre.gira .sb-dorso { opacity: 0; } }`;
  document.head.appendChild(css);

  // por adelantado, mientras corre la cuenta atrás de la captura (se suelta solo si al final no hay sobre)
  const preparar = () => { if (!reduce) PM.sobre3d.preparar().catch(() => {}); };
  return { abrir, preparar };
})();
