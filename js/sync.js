// PintaMapa — tu progreso REAL en la nube (como BusMet: la clave de GitHub va dentro de la app).
// Cada jugador solo pone su nombre de pintor y una contraseña. Su partida se CIFRA con esa contraseña
// (AES-256-GCM) antes de subirse al repositorio público luzferlux77/pintamapa-progreso: nadie más puede leerla.
//   j/<huella>/partida.json   → progreso, logros, paseos, monumentos (cifrado)
//   j/<huella>/calles-AAAA-MM-DD.json → geometría de las calles pintadas cada día (cifrado; antes, un archivo por mes)
// <huella> = SHA-256(pintor + contraseña): ni siquiera el nombre se ve en el repositorio.
// Funciona por Wi-Fi o datos, sin depender de ningún PC encendido. «Mi progreso» lo lee con pintor + contraseña.
PM.cloud = (function () {
  const REPO = 'luzferlux77/pintamapa-progreso';
  const API = 'https://api.github.com/repos/' + REPO + '/contents/';
  const KEY = 'pintamapa_cloud';
  let cfg = {};
  try { cfg = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch (e) {}
  let busy = false;

  // Clave de escritura: ya NO va en lo que se publica (ni en la APK de GitHub ni en las actualizaciones, que son
  // públicas: cualquiera podía sacarla). Solo la trae la APK PERSONAL que se instala desde el PC
  // (scripts/apk-personal.mjs); al abrirla por primera vez se guarda en este móvil y las actualizaciones (sin clave)
  // siguen usando esa copia.
  const CK = 'pintamapa_clave';
  function clave() {
    if (PM.CLAVE && PM.CLAVE.d && PM.CLAVE.k) {
      try { if (localStorage.getItem(CK) !== JSON.stringify(PM.CLAVE)) localStorage.setItem(CK, JSON.stringify(PM.CLAVE)); } catch (e) { /* sin almacenamiento */ }
      return PM.CLAVE;
    }
    try { const c = JSON.parse(localStorage.getItem(CK) || 'null'); return c && c.d && c.k ? c : null; } catch (e) { return null; }
  }
  clave();   // (al abrir la APK personal: se guarda ya, antes de que llegue una actualización sin clave)
  function writeToken() {
    const C = clave();
    if (!C) return '';
    try {
      const raw = atob(C.d), k = C.k;
      let out = '';
      for (let i = 0; i < raw.length; i++) out += String.fromCharCode(raw.charCodeAt(i) ^ k.charCodeAt(i % k.length));
      return out.split('').reverse().join('');
    } catch (e) { return ''; }
  }

  // contraseña del pintor actual (guardada en este móvil)
  const passKey = () => 'pw_' + (PM.player ? PM.player.slug : '');
  const password = () => cfg[passKey()] || '';
  function setPassword(p) { cfg[passKey()] = String(p || ''); try { localStorage.setItem(KEY, JSON.stringify(cfg)); } catch (e) {} }
  // De momento la nube es solo para el dueño de la app (no se pueden mantener servidores para más gente):
  // el resto de pintores juega igual, con todo guardado en su móvil (y copia de seguridad en archivo).
  const OWNER = 'luzfer';
  const allowed = () => !PM.esPlay && !!(PM.player && PM.player.slug === OWNER);   // (en Google Play no hay nube, se llame como se llame el pintor)
  const ready = () => !!(allowed() && password() && writeToken());

  // ---- cifrado ----
  const enc = new TextEncoder(), dec = new TextDecoder();
  const toB64 = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
  const fromB64 = (b) => { const s = atob(b); const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; };
  async function sha256hex(text) {
    const h = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(text)));
    return [...h].map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  async function deriveKey(slug, pass) {
    const base = await crypto.subtle.importKey('raw', enc.encode(pass), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey({ name: 'PBKDF2', salt: enc.encode('pintamapa:' + slug), iterations: 150000, hash: 'SHA-256' },
      base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }
  async function encrypt(key, obj) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(obj))));
    return { v: 1, iv: toB64(iv), ct: toB64(ct) };
  }
  async function decrypt(key, box) {
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(box.iv) }, key, fromB64(box.ct));
    return JSON.parse(dec.decode(pt));
  }
  // nombre del archivo de una foto: no revela qué lugar es
  async function photoName(id, pass) { return (await sha256hex(id + '|' + pass)).slice(0, 24); }
  async function folderOf(slug, pass) { return 'j/' + (await sha256hex(slug + '\n' + pass)).slice(0, 40) + '/'; }

  // ---- GitHub ----
  // (toda petición tiene un tiempo máximo: una respuesta que no llega nunca dejaba la nube bloqueada para siempre)
  const TIMEOUT = 30000;
  const limite = (ms) => (typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(ms) : undefined);
  async function gh(path, opts = {}, token) {
    const headers = Object.assign({ 'X-GitHub-Api-Version': '2022-11-28', Accept: 'application/vnd.github+json' }, opts.headers || {});
    if (token) headers.Authorization = 'Bearer ' + token;
    const ms = opts.timeout || TIMEOUT;
    const fetchOpts = Object.assign({}, opts); delete fetchOpts.timeout;
    const r = await fetch(API + path + (opts.method ? '' : '?t=' + Date.now()), Object.assign({ signal: limite(ms) }, fetchOpts, { cache: 'no-store', headers }));
    // 404 al LEER = el archivo aún no existe; al ESCRIBIR es un fallo (repositorio o permiso), nunca un «guardado»
    if (r.status === 404 && !opts.method) return null;
    if (r.status === 404) { const e = new Error('GitHub respondió 404 al guardar'); e.status = 404; throw e; }
    // (sin clave, GitHub deja 60 consultas por hora: eso no es una clave mala)
    if (r.status === 403 && r.headers && r.headers.get && r.headers.get('x-ratelimit-remaining') === '0') throw new Error('GitHub ha limitado las consultas por un rato: inténtalo más tarde');
    if (r.status === 401 || r.status === 403) { const e = new Error('La clave de la nube no es válida: instala la APK personal desde el PC'); e.status = r.status; throw e; }
    if (!r.ok) { const e = new Error('GitHub respondió ' + r.status); e.status = r.status; throw e; }
    return r.json();
  }
  // lee un archivo JSON del repositorio (público) → { data, sha } o null
  async function readRaw(path, token) {
    const meta = await gh(path, {}, token);
    if (!meta) return null;
    let text;
    if (meta.content && meta.encoding === 'base64') text = dec.decode(fromB64(meta.content.replace(/\n/g, '')));
    else {   // (archivo de más de 1 MB: GitHub no lo manda dentro y hay que bajarlo aparte)
      const u = meta.download_url + (meta.download_url.includes('?') ? '&' : '?') + 't=' + Date.now();
      const r = await fetch(u, { cache: 'no-store', signal: limite(TIMEOUT * 2) });
      if (!r.ok) { const e = new Error('GitHub respondió ' + r.status); e.status = r.status; throw e; }
      text = await r.text();
    }
    return { data: JSON.parse(text), sha: meta.sha };
  }
  function write(path, data, sha, msg, token) {
    return gh(path, { method: 'PUT', timeout: TIMEOUT * 2, headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: msg, content: toB64(enc.encode(JSON.stringify(data))), sha: sha || undefined }) }, token);
  }

  // Sube tu partida: lee la de la nube, las fusiona (nunca se pierde nada) y guarda la unión, cifrada.
  // huella de la partida local (sin lo que cambia solo): si no ha cambiado desde la última copia, no se sube nada.
  // (antes cada copia descargaba y subía la partida entera aunque fuera igual: en un paseo, ~8 MB de datos móviles)
  // (el texto se toma en el acto, sin esperas: es la foto EXACTA de la partida en ese momento)
  function huellaTexto() {
    const d = Object.assign({}, PM.state.data); delete d.pendingGeo; delete d.session; delete d.syncedAt;
    return JSON.stringify(d);
  }
  async function huella(txt) {
    const buf = await crypto.subtle.digest('SHA-256', enc.encode(txt != null ? txt : huellaTexto()));
    return toB64(new Uint8Array(buf)).slice(0, 24);
  }
  const saveCfg = () => { try { localStorage.setItem(KEY, JSON.stringify(cfg)); } catch (e) {} };
  // force: comprobar la nube aunque aquí no haya cambios (al abrir la app: puede haber novedades de otro dispositivo)
  async function now(force) {
    if (!allowed()) throw new Error('La nube de momento solo está disponible para el dueño de la app');
    if (!writeToken()) throw new Error('Esta versión de la app no trae la clave de la nube');
    if (!PM.player) throw new Error('Elige tu pintor');
    if (!password()) throw new Error('Pon una contraseña de pintor en Perfil → Mi cuenta en la nube');
    if (busy) return 'ocupado';   // (otra copia en marcha: NO es un «guardado»)
    busy = true;
    try {
      const token = writeToken(), slug = PM.player.slug, pass = password();
      let _key = null;
      const getKey = () => _key || (_key = deriveKey(slug, pass));   // (PBKDF2 diferido: no quema CPU cuando no hay cambios)
      const base = await folderOf(slug, pass);
      PM.state.flush();
      const hk = 'h_' + slug;
      // De qué versión es la imagen que hay en ESTE móvil (fr_: id → t). Las fotos de antes se apuntan con la versión que
      // dice la partida AHORA, antes de juntarla con la de la nube: si la nube trae otra más nueva, se nota y se baja
      const fr = cfg['fr_' + slug] || (cfg['fr_' + slug] = {}), fi = cfg['fi_' + slug] || (cfg['fi_' + slug] = {});
      for (const [id, v] of Object.entries(PM.apuntesFoto(PM.state.data))) if (v && fr[id] == null && PM.cards) { try { if (await PM.cards.getPhoto(id, true)) fr[id] = v.t || 0; } catch (e) { /* almacén ilegible: se mira otro día */ } }
      saveCfg();
      const bajarPend = () => Object.entries(PM.apuntesFoto(PM.state.data)).some(([id, v]) => v && v.up && v.up >= (v.t || 0) && fr[id] !== (v.t || 0));
      // Fotos propias de los cromos (cifradas igual), ANTES que la partida: así la marca de «subida» (up) viaja en esta misma
      // copia. Antes se subían después y la nube no se enteraba hasta la copia siguiente: un móvil nuevo no bajaba esas fotos.
      // Y cada foto por su cuenta: una que falla se reintenta en la próxima copia sin tumbar el resto (informe de Gemini, 20-nov-2026)
      let fotosMal = 0;
      for (const [id, v] of Object.entries(PM.apuntesFoto(PM.state.data))) {
        if (!v || (v.up && v.up >= (v.t || 0))) continue;
        // (la versión que se sube es la de ahora: si mientras se sube cambias la foto, la nueva queda pendiente. Antes se
        // apuntaba «subida» con la hora del final y la foto nueva no llegaba nunca a la nube)
        const tSube = v.t || 0;
        try {
          const img = PM.cards && await PM.cards.getPhoto(id);
          if (!img) continue;
          const small = await shrink(img, 800);
          const path = base + 'fotos/' + (await photoName(id, pass)) + '.json';
          const cur = await readRaw(path, token);
          await write(path, await encrypt(await getKey(), { id, img: small }), cur && cur.sha, 'foto', token);
          const ahora = PM.apuntesFoto(PM.state.data)[id] || v;
          ahora.up = Math.max(tSube, 1); fr[id] = tSube; saveCfg(); PM.state.save();
        } catch (e) {
          if (e && (e.status === 401 || e.status === 403)) throw e;   // (la clave no vale: eso sí para la copia)
          fotosMal++;
        }
      }
      // (el texto de la huella es también la foto de la subida: con una partida de 3-4 MB, cada conversión a texto congela el
      // móvil un rato y antes se hacían 4 por copia —auditoría v0.9.25, PERF-01—. Lo que se pinte entre medias lo detecta
      // «cambiadaDurante» y la próxima copia lo sube)
      let texto0 = huellaTexto();
      const sinCambios = !force && cfg[hk] && cfg[hk] === await huella(texto0);
      if (sinCambios && !Object.keys(PM.state.data.pendingGeo || {}).length && !bajarPend()) return fotosMal ? 'fotos pendientes' : 'sin cambios';
      const key = await getKey();
      let subida = sinCambios;
      for (let attempt = 0; attempt < 3 && !subida; attempt++) {
        // foto de la partida que se sube (copia profunda: lo que se pinte mientras tanto no la cambia)
        const snap = texto0 || huellaTexto(); texto0 = null;
        const mine = JSON.parse(snap);
        mine.player = PM.player.name;
        const remote = await readRaw(base + 'partida.json', token);
        let remoteSave = null;
        if (remote) { try { remoteSave = PM.limpiarPartida(await decrypt(key, remote.data)); } catch (e) { throw new Error('No se pudo descifrar la partida de la nube'); } }
        // Si la nube arrastra ciclos históricos A <-> B en lmGone que este móvil ya resolvió a favor de una carta viva, romper el ciclo antes de fusionar
        if (remoteSave && remoteSave.lmGone && mine.landmarks) {
          const mg = mine.lmGone || {}, rg = remoteSave.lmGone;
          for (const id of Object.keys(rg)) {
            if (!mine.landmarks[id] || Object.prototype.hasOwnProperty.call(mg, id)) continue;
            let cur = rg[id]; const visto = new Set([id]);
            while (typeof cur === 'string' && !visto.has(cur)) {
              visto.add(cur);
              cur = Object.prototype.hasOwnProperty.call(mg, cur) ? mg[cur] : rg[cur];
            }
            if (cur === id) delete rg[id];
          }
        }
        const merged = PM.merge(remoteSave, mine);
        merged.syncedAt = Date.now();   // (la hora de esta subida: sin ella, «Mi progreso» enseñaba la de hace semanas)
        try { await write(base + 'partida.json', await encrypt(key, merged), remote && remote.sha, 'progreso', token); }
        catch (e) { if (e.status === 409 || e.status === 422) continue; throw e; }   // otro móvil escribió a la vez
        subida = true;
        const cambiadaDurante = huellaTexto() !== snap;
        const cur = PM.state.data;
        // se vuelve a fusionar con lo actual: lo pintado durante la subida (segundos) no se pierde
        PM.state.replace(Object.assign({}, PM.merge(merged, cur), { session: cur.session, pendingGeo: cur.pendingGeo, syncedAt: Date.now() }));
        const arreglado = !!(PM.world && PM.world.fixRecords && PM.world.fixRecords(PM.state.data));
        if (arreglado) PM.state.save();
        // la huella solo se apunta si la nube tiene TODO lo de aquí; si cambió algo durante la subida o fixRecords saneó algo, la próxima
        // copia vuelve a subir (antes decía «sin cambios» y la nube se quedaba atrás)
        cfg[hk] = (cambiadaDurante || arreglado) ? null : await huella(); saveCfg();
      }
      if (!subida) throw new Error('La nube está ocupada (otro dispositivo guardando a la vez): se reintentará');
      const pend = PM.state.data.pendingGeo || {};
      const ids = Object.keys(pend);
      if (ids.length) {
        // un archivo por día: cada copia sube solo lo de hoy (antes, el del mes entero, cada vez más grande)
        const d = new Date(), day = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
        const path = base + 'calles-' + day + '.json';
        for (let attempt = 0; attempt < 3; attempt++) {
          const cur = await readRaw(path, token);
          const prev = cur ? await decrypt(key, cur.data) : {};
          try { await write(path, await encrypt(key, Object.assign(prev, pend)), cur && cur.sha, 'calles', token); break; }
          catch (e) { if ((e.status === 409 || e.status === 422) && attempt < 2) continue; throw e; }
        }
        const left = Object.assign({}, PM.state.data.pendingGeo);
        ids.forEach((id) => delete left[id]);
        PM.state.data.pendingGeo = left;
        PM.state.save();
      }
      // y al revés: tus fotos que están en la nube pero no en este móvil (móvil nuevo, partida recuperada de la nube). Solo
      // si la de la nube es la versión apuntada (up ≥ t); unas pocas en cada copia, y una que no se pueda bajar se reintenta en la siguiente
      // Cola: las pendientes (sin imagen aquí, o con una versión que no es la de la nube), empezando por las que llevan más
      // tiempo sin intentarse (fi_: id → último intento). Antes se pedían siempre las primeras 15: si fallaban, las demás
      // no llegaban nunca; y una imagen vieja se daba por buena porque «ya había una»
      const cola = Object.entries(PM.apuntesFoto(PM.state.data)).filter(([id, v]) => PM.cards && v && v.up && v.up >= (v.t || 0) && fr[id] !== (v.t || 0))
        .sort((a, b) => (fi[a[0]] || 0) - (fi[b[0]] || 0) || (a[0] < b[0] ? -1 : 1));
      for (const [id, v] of cola.slice(0, 15)) {
        fi[id] = Date.now();
        // (si mientras llega haces una foto nueva de esa carta, la de la nube ya no vale: no se escribe encima —ver putPhoto—)
        const rev = PM.cards.fotoRev ? PM.cards.fotoRev(id) : null, tPide = v.t || 0;
        try {
          const r = await readRaw(base + 'fotos/' + (await photoName(id, pass)) + '.json', token);
          const o = r && await decrypt(key, r.data);
          const sigue = (PM.apuntesFoto(PM.state.data)[id] || {}).t === v.t;
          if (sigue && o && o.id === id && typeof o.img === 'string' && o.img.startsWith('data:image/')) {
            const escrita = await PM.cards.putPhoto(id, o.img, rev != null ? { siRev: rev } : undefined);
            if (escrita !== false) { fr[id] = tPide; delete fi[id]; }
          }
        } catch (e) { /* se reintenta en otra copia, cuando le vuelva el turno */ }
      }
      saveCfg();
      return fotosMal ? 'fotos pendientes' : true;   // (alguna foto no se pudo subir: se reintenta en la próxima copia)
    } finally { busy = false; }
  }

  // reduce la foto (dataURL) a como mucho `max` px de lado, en JPEG
  function shrink(dataUrl, max) {
    return new Promise((res) => {
      const im = new Image();
      im.onload = () => {
        if (!im.width || !im.height) return res(dataUrl);
        const k = Math.min(1, max / Math.max(im.width, im.height));
        const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(im.width * k)); c.height = Math.max(1, Math.round(im.height * k));
        c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
        res(c.toDataURL('image/jpeg', 0.8));
      };
      im.onerror = () => res(dataUrl);
      im.src = dataUrl;
    });
  }

  // Silenciosa: al abrir la app y al terminar un paseo. Sin cobertura no pasa nada: se reintenta más tarde.
  async function auto(toast, force) {
    if (!ready() || PM.profile !== 'real') return;
    try { const r = await now(force); if (toast && r === true) toast('☁️ Progreso guardado en la nube', 'info'); }
    catch (e) { console.warn('Guardado en la nube pendiente', e); }
  }

  // Para «Mi progreso»: carga la partida de un pintor con su contraseña (lectura pública, sin clave)
  async function load(name, pass) {
    const slug = PM.slug(name);
    const key = await deriveKey(slug, pass);
    const base = await folderOf(slug, pass);
    const p = await readRaw(base + 'partida.json');
    if (!p) return null;
    const save = PM.limpiarPartida(await decrypt(key, p.data));
    const geo = {};
    const files = (await gh(base.replace(/\/$/, ''))) || [];
    // (por la descarga directa: hay un archivo por día y la API solo deja 60 consultas por hora sin clave; a los dos meses de
    // pasear, «Mi progreso» ya no habría podido abrirse)
    const uno = async (f) => {
      let box = null;
      if (f.download_url) { try { const r = await fetch(f.download_url, { cache: 'no-store', signal: limite(TIMEOUT * 2) }); if (r.ok) box = await r.json(); } catch (e) { box = null; } }
      if (!box) { try { const c = await readRaw(base + f.name); box = c && c.data; } catch (e) { box = null; } }
      if (!box) return null;
      try { return await decrypt(key, box); } catch (e) { return null; }
    };
    // de 6 en 6 (antes de uno en uno: con 300 días paseados, 300 descargas seguidas —auditoría v0.9.25, PERF-02—), y se juntan
    // en el mismo orden de siempre
    const dias = files.filter((f) => /^calles-.*\.json$/.test(f.name));
    for (let i = 0; i < dias.length; i += 6) for (const g of await Promise.all(dias.slice(i, i + 6).map(uno))) if (g) Object.assign(geo, g);
    // tus fotos de cromo: se descargan al abrir cada carta
    const photo = async (id) => {
      try {
        const f = await readRaw(base + 'fotos/' + (await photoName(id, pass)) + '.json');
        return f ? (await decrypt(key, f.data)).img : null;
      } catch (e) { return null; }
    };
    return { save, geo, photo };
  }

  return { now, auto, ready, allowed, load, password, setPassword, hasKey: () => !!writeToken(), REPO,
    token: () => (password() ? 'ok' : '') };   // compatibilidad: "¿está conectada la nube?"
})();
PM.sync = PM.cloud;
