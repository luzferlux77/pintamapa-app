// PintaMapa — temporada mensual con pase gratuito (mejoras de enganche, fase 3, 30-nov-2026)
// Cada mes es una temporada de 30 escalones que se suben con los puntos que ganas ese mes (andando: no hay otra forma). Premios:
// escudos de racha (5, 15, 25), un color de pintura del mes (10), un icono del mapa del mes (20) y la insignia de campeón (30).
// Los colores, iconos e insignias se quedan para siempre. Sin dinero, sin nada de pago: todo se gana paseando.
PM.temporada = (function () {
  const ESCALONES = 30, POR_ESCALON = 800;
  const MESES = {
    1: { mes: 'enero', color: '#38bdf8', cn: 'Hielo de enero', ptr: '⛄' },
    2: { mes: 'febrero', color: '#f472b6', cn: 'Rosa de febrero', ptr: '💘' },
    3: { mes: 'marzo', color: '#4ade80', cn: 'Brote de marzo', ptr: '🌱' },
    4: { mes: 'abril', color: '#c084fc', cn: 'Lila de abril', ptr: '🌷' },
    5: { mes: 'mayo', color: '#fb923c', cn: 'Mandarina de mayo', ptr: '🌼' },
    6: { mes: 'junio', color: '#eab308', cn: 'Sol de junio', ptr: '☀️' },
    7: { mes: 'julio', color: '#14b8a6', cn: 'Mar de julio', ptr: '🏖️' },
    8: { mes: 'agosto', color: '#f97316', cn: 'Fuego de agosto', ptr: '🔥' },
    9: { mes: 'septiembre', color: '#7c3aed', cn: 'Uva de septiembre', ptr: '🍇' },
    10: { mes: 'octubre', color: '#ea580c', cn: 'Calabaza de octubre', ptr: '🎃' },
    11: { mes: 'noviembre', color: '#92400e', cn: 'Castaña de noviembre', ptr: '🌰' },
    12: { mes: 'diciembre', color: '#dc2626', cn: 'Rojo de diciembre', ptr: '❄️' },
  };
  const idDe = (d = new Date()) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
  const infoMes = (id) => MESES[+id.slice(5)] || MESES[1];
  // el premio de cada escalón (solo algunos tienen; los demás son camino)
  function premio(n, id) {
    const M = infoMes(id);
    if (n === 5 || n === 15 || n === 25) return { tipo: 'escudo', ic: '🛡️', txt: 'Escudo de racha' };
    if (n === 10) return { tipo: 'color', ic: '🎨', txt: M.cn, color: M.color };
    if (n === 20) return { tipo: 'icono', ic: M.ptr, txt: 'Icono del mapa' };
    if (n === 30) return { tipo: 'insignia', ic: '🏅', txt: 'Campeón de ' + M.mes };
    return null;
  }
  // el estado de la temporada (la crea al empezar el mes: se cuentan los puntos desde ese momento)
  function estado(s) {
    const id = idDe();
    if (!s.temporada || s.temporada.id !== id) s.temporada = { id, xp0: s.xp || 0, esc: 0 };
    const T = s.temporada, pts = Math.max(0, (s.xp || 0) - (T.xp0 || 0));
    const esc = Math.min(ESCALONES, Math.floor(pts / POR_ESCALON));
    const hoy = new Date(), fin = new Date(hoy.getFullYear(), hoy.getMonth() + 1, 1);
    let sig = null;
    for (let n = esc + 1; n <= ESCALONES; n++) { const p = premio(n, id); if (p) { sig = Object.assign({ n }, p); break; } }
    return { id, mes: infoMes(id).mes, pts, esc, total: ESCALONES, porEscalon: POR_ESCALON, enEscalon: esc >= ESCALONES ? POR_ESCALON : pts % POR_ESCALON,
      sig, diasQuedan: Math.max(1, Math.ceil((fin - hoy) / 86400000)), premio: (n) => premio(n, id) };
  }
  // ¿escalones nuevos? Aplica sus premios (una vez) y los devuelve para celebrarlos
  function revisar(s) {
    const E = estado(s), T = s.temporada, nuevos = [];
    while ((T.esc || 0) < E.esc) {
      T.esc = (T.esc || 0) + 1;
      const p = premio(T.esc, T.id);
      if (p) {
        if (p.tipo === 'escudo') s.stats.shields = Math.min(2, (s.stats.shields || 0) + 1);
        if (p.tipo === 'color') { const L = s.coloresTemporada || (s.coloresTemporada = []); if (!L.some((x) => x.c === p.color)) L.push({ c: p.color, name: p.txt }); }
        if (p.tipo === 'icono') { const L = s.punterosTemporada || (s.punterosTemporada = []); if (!L.includes(p.ic)) L.push(p.ic); }
        if (p.tipo === 'insignia') { const L = s.insignias || (s.insignias = []); if (!L.some((x) => x.id === T.id)) L.push({ id: T.id, ic: p.ic, txt: p.txt }); }
      }
      nuevos.push({ n: T.esc, premio: p });
    }
    return nuevos;
  }
  return { ESCALONES, POR_ESCALON, MESES, idDe, estado, revisar, premio };
})();
