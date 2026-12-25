// PintaMapa — cromos: cada monumento conquistado es un cromo con foto real (Wikipedia/Wikimedia) o TU foto
// con filtros de carta, marco según rareza (holográfico en legendarios), historia por detrás y para compartir.
PM.cards = (function () {
  const S = () => PM.state.data;
  const $ = (s) => document.querySelector(s);
  const isNative = PM.isNative;
  const esc = (t) => String(t == null ? '' : t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  // ---------------- Información: Wikipedia → Wikidata → artículo cercano → foto cercana de Commons ----------------
  async function getJSON(url) {
    const ctl = new AbortController(); const to = setTimeout(() => ctl.abort(), 9000);
    try { const r = await fetch(url, { signal: ctl.signal }); if (!r.ok) throw new Error('HTTP ' + r.status); return await r.json(); }
    finally { clearTimeout(to); }
  }
  const short = (t) => { t = String(t || '').replace(/\s+/g, ' ').trim(); if (t.length <= 280) return t; const c = t.slice(0, 280); return c.slice(0, c.lastIndexOf('. ') > 120 ? c.lastIndexOf('. ') + 1 : c.lastIndexOf(' ')) + '…'; };
  async function summary(lang, title) {
    const j = await getJSON(`https://${lang}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title.replace(/ /g, '_'))}`);
    // miniatura a 960 px (la original puede pesar varios MB)
    const th = j.thumbnail && j.thumbnail.source;
    const ow = j.originalimage && j.originalimage.width;   // Wikimedia solo sirve tamaños estándar (960 sí, 800 no)
    const img = th && /\/\d+px-/.test(th) && ow > 960 ? th.replace(/\/\d+px-/, '/960px-') : (j.originalimage && j.originalimage.source) || th || null;
    return { text: short(j.extract), img: libre(img),
      thumb: j.thumbnail && j.thumbnail.source, url: j.content_urls && j.content_urls.desktop && j.content_urls.desktop.page, lang };
  }
  // Solo fotos con licencia libre: las de Wikimedia Commons lo son todas; algunas Wikipedias guardan además fotos «con derechos,
  // solo para su artículo» (/wikipedia/en/…), y esas no son para las cartas
  function libre(u) { return u && /\/wikipedia\/commons\//.test(u) ? u : null; }
  // las cartas se cuentan en el idioma elegido: su Wikipedia, su descripción de Wikidata, su barrio…
  const LANG = () => (PM.i18n && PM.i18n.lang) || 'es';
  const commonsFile = (f) => `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(f)}?width=960`;
  async function fromWikidata(qid) {
    const j = await getJSON(`https://www.wikidata.org/wiki/Special:EntityData/${qid}.json`);
    const e = j.entities[qid] || Object.values(j.entities)[0];
    const sl = e.sitelinks || {};
    const L = LANG(), site = sl[L + 'wiki'] ? L + 'wiki' : null;   // (el artículo solo si está en el idioma elegido)
    const p18 = e.claims && e.claims.P18 && e.claims.P18[0].mainsnak.datavalue && e.claims.P18[0].mainsnak.datavalue.value;
    const ds = e.descriptions || {}, desc = (ds[L] || {}).value || null;   // «biblioteca pública de Barcelona»…
    // (sin artículo en el idioma: el de otro sirve para la FOTO)
    const otro = ['eswiki', 'cawiki', 'enwiki', 'frwiki', 'itwiki', 'dewiki'].find((x) => sl[x]) || Object.keys(sl).find((x) => /^[a-z]{2,3}wiki$/.test(x));
    const p373 = e.claims && e.claims.P373 && e.claims.P373[0].mainsnak.datavalue && e.claims.P373[0].mainsnak.datavalue.value;
    const cat = p373 || (sl.commonswiki && /^Category:/.test(sl.commonswiki.title) ? sl.commonswiki.title.slice(9) : null);
    return { cat, archivo: p18 || null, lang: site ? L : null, title: site ? sl[site].title : null, img: p18 ? commonsFile(p18) : null, desc,
      otro: otro ? [otro.replace('wiki', ''), sl[otro].title] : null };
  }
  // (con las letras de cualquier alfabeto: un nombre en japonés o árabe se quedaba sin palabras y nunca encontraba su foto ni
  // su artículo —informe de Gemini (2)—; en chino, japonés o coreano, 2 signos ya son una palabra)
  const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
  const words = (t) => String(t).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 3 || (w.length >= 2 && CJK.test(w)));
  // palabras que no identifican un sitio (tipos de lugar, ciudades, países…): no bastan para decir que una foto o un
  // artículo de los alrededores es de ESTE lugar (con «catedral», el «Hotel Catalonia Catedral» cogía la foto del mural
  // del beso y podía coger el artículo de la catedral)
  const GENERICAS = new Set(('catedral cathedral iglesia esglesia eglise church chiesa basilica capilla capella chapel ermita convento convent monasterio monestir ' +
    'hotel hostal hostel apartamentos restaurante restaurant cafe cafeteria plaza placa piazza place square carrer calle avenida avinguda passeig paseo street ' +
    'museo museu museum musee palacio palau palace castillo castell castle torre tower puerta porta gate parque park jardin jardi garden fuente font fountain ' +
    'mercado mercat market teatro teatre theatre theater biblioteca library escuela escola school casa house edificio edifici building monumento monument estatua statue ' +
    'barcelona madrid valencia sevilla catalonia catalunya cataluna spain espana espanya europe paris london londres roma rome mexico city ciudad ciutat ' +
    'santa santo sant saint nuestra senora mare deu').split(' '));
  const propias = (t) => words(t).filter((w) => !GENERICAS.has(w));
  // ¿el título (de un artículo o una foto) es de este lugar? Hace falta compartir sus palabras PROPIAS (todas si son 1-2)
  function esDeEste(title, name) {
    const mine = propias(name), his = new Set(propias(title));
    if (!mine.length) return false;   // nombre sin nada propio («Catedral», «Hotel Plaza»): mejor sin foto que con la de otro
    const hits = mine.filter((w) => his.has(w)).length;
    return hits >= Math.min(2, mine.length);
  }
  // el título de este artículo en el idioma elegido (por los enlaces entre Wikipedias)
  async function enIdioma(lang, title) {
    const L = LANG();
    if (lang === L) return title;
    const j = await getJSON(`https://${lang}.wikipedia.org/w/api.php?action=query&prop=langlinks&lllang=${L}&titles=${encodeURIComponent(title)}&format=json&origin=*`);
    const pg = Object.values((j.query && j.query.pages) || {})[0];
    return (pg && pg.langlinks && pg.langlinks[0] && pg.langlinks[0]['*']) || null;
  }
  async function nearbyArticle(lm) {
    for (const lang of [LANG()]) {
      const j = await getJSON(`https://${lang}.wikipedia.org/w/api.php?action=query&list=geosearch&gscoord=${lm.pos[0]}|${lm.pos[1]}&gsradius=120&gslimit=8&format=json&origin=*`);
      const hit = (j.query && j.query.geosearch || []).find((g) => esDeEste(g.title, lm.name));
      if (hit) return summary(lang, hit.title);
    }
    return null;
  }
  // ---------- Fotos de Wikimedia Commons (todas con licencia libre), con su autor ----------
  const COMMONS = 'https://commons.wikimedia.org/w/api.php?action=query&format=json&origin=*&prop=imageinfo&iiprop=url%7Csize%7Cmime%7Cextmetadata&iiextmetadatafilter=Artist%7CLicenseShortName&iiurlwidth=960';
  // lo que no sirve de foto de un sitio: planos, escudos, carteles, detalles, interiores…
  const FOTO_NO = /(logo|escudo|escut|coat[ _-]?of[ _-]?arms|flag|bandera|\bmap|\bmapa|\bplan[oas]?\b|sign\b|placa|plaque|plaqueta|cartel|locator|blas[oó]n|\bseal\b|emblem|diagram|dibujo|dibuix|drawing|scan|\bpdf\b|portrait|retrat|sello|stamp|\bqr\b|document|audio)/i;
  const FOTO_PEOR = /(interior|inside|detail|detall|innen|dins|int[eé]rieur|sostre|techo|ceiling|altar|retaul|retablo|organ|orgue|vitral|vidriera|window|finestra|ventana|clau|key|gargol|capitel|capitell|night|noche|\bnit\b|obras|obres)/i;
  const FOTO_MEJOR = /(fa[cç]ade|fa[cç]ana|fachada|exterior|frontal|general|vista|panor|view)/i;
  const quitaHTML = (h) => { try { return (new DOMParser().parseFromString(String(h || ''), 'text/html').body.textContent || '').replace(/\s+/g, ' ').trim(); } catch (e) { return String(h || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim(); } };
  // «Foto: Autora · CC BY-SA 4.0 · Wikimedia Commons» (la licencia pide decir de quién es)
  function creditoFoto(ii) {
    const m = (ii && ii.extmetadata) || {}, a = quitaHTML(m.Artist && m.Artist.value).slice(0, 48), l = quitaHTML(m.LicenseShortName && m.LicenseShortName.value).slice(0, 24);
    return 'Foto: ' + [a, l, 'Wikimedia Commons'].filter(Boolean).join(' · ');
  }
  // La mejor de unas cuantas fotos: una vista del sitio, de tamaño decente y ni muy alargada ni muy alta. (Puro: tests/robustez.mjs)
  function mejorFoto(pages, name) {
    const mias = new Set(propias(name || ''));
    let mejor = null, mp = -1e9;
    for (const p of pages || []) {
      const ii = p && p.imageinfo && p.imageinfo[0], t = String((p && p.title) || '').replace(/^[^:]+:|\.[a-z]+$/gi, '');
      if (!ii || !/^image\/(jpeg|png|webp)$/.test(ii.mime || 'image/jpeg') || !(ii.thumburl || ii.url) || FOTO_NO.test(t)) continue;
      const w = +ii.width || 0, h = +ii.height || 0, prop = w && h ? w / h : 1;
      if (w < 500 || h < 400 || prop > 2.6 || prop < 0.45) continue;
      const pt = (FOTO_MEJOR.test(t) ? 3 : 0) - (FOTO_PEOR.test(t) ? 6 : 0) + Math.min(2, propias(t).filter((x) => mias.has(x)).length)
        + (w * h > 2e6 ? 1 : 0) + (prop >= 0.65 && prop <= 1.8 ? 1 : 0) - (/png/.test(ii.mime || '') ? 2 : 0) - (+p.index || 0) * 0.001;
      if (pt > mp) { mp = pt; mejor = ii; }
    }
    return mejor ? { img: mejor.thumburl || mejor.url, credit: creditoFoto(mejor) } : null;
  }
  const paginas = (j) => Object.values((j && j.query && j.query.pages) || {});
  // la carpeta del sitio en Commons: es la SUYA (la enlaza su ficha de Wikidata), así que cualquier foto es de este lugar
  async function categoryPhoto(cat, lm) {
    return mejorFoto(paginas(await getJSON(COMMONS + '&generator=categorymembers&gcmtype=file&gcmlimit=40&gcmtitle=' + encodeURIComponent('Category:' + cat))), lm.name);
  }
  // (sin carpeta propia: las de alrededor, solo si el nombre del archivo es de ESTE sitio; antes valía cualquiera a menos de 60 m)
  async function nearbyPhoto(lm) {
    const pages = paginas(await getJSON(COMMONS + `&generator=geosearch&ggscoord=${lm.pos[0]}|${lm.pos[1]}&ggsradius=100&ggsnamespace=6&ggslimit=40`));
    return mejorFoto(pages.filter((p) => esDeEste(String(p.title).replace(/^[^:]+:|\.[a-z]+$/gi, ''), lm.name)), lm.name);
  }
  // el autor de una foto ya elegida (si no se puede saber ahora, se queda el crédito general)
  async function autorDe(archivo) {
    try { const p = paginas(await getJSON(COMMONS + '&titles=' + encodeURIComponent('File:' + archivo)))[0]; return p && p.imageinfo ? creditoFoto(p.imageinfo[0]) : null; }
    catch (e) { return null; }
  }
  // el nombre del archivo que va en la dirección de una foto de Commons (…/commons/thumb/a/ab/Foto.jpg/960px-Foto.jpg → Foto.jpg)
  function archivoDe(u) {
    const m = /\/wikipedia\/commons\/(?:thumb\/)?[0-9a-f]\/[0-9a-f]{2}\/([^/?#]+)/.exec(String(u || ''));
    try { return m ? decodeURIComponent(m[1]) : null; } catch (e) { return null; }
  }
  // las fotos que llegan con el artículo de Wikipedia decían solo «Wikipedia (CC BY-SA)»: ni de quién eran ni, a veces, su licencia
  // de verdad (auditoría de la 0.9.82, CRED-01). Las ya guardadas se completan al volver a abrir la carta
  const CREDITO_ART = 'Texto y foto: Wikipedia (CC BY-SA)', CREDITO_FOTO = 'Foto: Wikipedia (CC BY-SA)';
  async function completaCredito(c) {
    if (!c || !c.img || (c.credit !== CREDITO_ART && c.credit !== CREDITO_FOTO)) return;
    const a = archivoDe(c.img), autor = a && await autorDe(a);
    if (autor) { c.credit = [c.text && c.url ? PM.t('Texto: Wikipedia') : '', autor].filter(Boolean).join(' · '); PM.state.save(); }
  }
  // dirección (OpenStreetMap) y primera frase del artículo de su barrio en Wikipedia
  async function contexto(lm) {
    const out = {};
    try {
      const rn = await PM.nominatim(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=18&accept-language=${LANG()}&lat=${lm.pos[0]}&lon=${lm.pos[1]}`, 9000);   // (por la cola: 1 por segundo)
      if (!rn.ok) throw new Error('HTTP ' + rn.status);
      const j = await rn.json();
      const a = (j && j.address) || {};
      if (a.road) out.addr = a.road + (a.house_number ? ', ' + a.house_number : '');
      const barrio = a.neighbourhood || a.quarter || a.suburb, city = a.city || a.town || a.village;
      if (barrio) {
        for (const t of [barrio + ' (' + city + ')', barrio]) {
          try {
            const s = await getJSON(`https://${LANG()}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(t.replace(/ /g, '_'))}`);
            if (s && s.type === 'standard' && s.extract && (!city || s.extract.includes(city) || t !== barrio)) { out.ctx = (s.extract.match(/^[^.!?]+[.!?]/) || [s.extract])[0]; break; }
          } catch (e) { /* sin artículo con ese título */ }
        }
      }
    } catch (e) { /* sin conexión */ }
    return out;
  }
  // (lo guardado con reglas antiguas se vuelve a buscar: un hotel enseñaba el texto del museo de al lado y no se corregía nunca)
  const vieja = (c) => !c.none && (c.v || 0) < 3;
  const otraLengua = (c) => (c.lang || 'es') !== LANG();
  // ¿hay que volver a buscar la información de esta carta?
  // (parcial: la búsqueda se cortó a medias —red floja—; se reintenta a la hora. Antes se guardaba como completa y la carta se
  // quedaba sin foto para siempre: caza de bugs v0.9.44, BUG-02)
  // (sin foto: una ficha de cuando aún no se miraba en todos los sitios —FOTOS_V— se repasa ya, y las demás una vez al mes: la gente
  // sube fotos nuevas a Commons y el catálogo le pone a la carta su ficha de Wikidata más tarde. Antes, sin foto se quedaba para
  // siempre: la iglesia de Santa María y el Mercat Centre de Cornellà, 24-dic-2026)
  const FOTOS_V = 1;
  const sinFoto = (c) => !c.none && !c.img && ((c.fv || 0) < FOTOS_V || Date.now() - c.t > 30 * 86400000);
  const caduca = (c) => !c || vieja(c) || otraLengua(c) || sinFoto(c) || (c.none && (c.fv || 0) < FOTOS_V) || (c.none && Date.now() - c.t > 7 * 86400000) || (c.parcial && Date.now() - c.t > 3600000);
  async function fetchInfo(id, lm) {
    const cache = S().cardInfo[id], L = LANG();
    // (las fotos de los alrededores elegidas con la regla antigua —cualquier foto a menos de 60 m— se revisan; y al
    // cambiar de idioma, el texto se vuelve a buscar en el nuevo)
    if (cache && !caduca(cache)) { completaCredito(cache).catch(() => {}); return cache; }
    // (un lugar añadido a mano no tiene artículo: su texto viene con él)
    let info = lm.texto ? { text: lm.texto, credit: lm.fuente } : null, foto = null, incompleto = false, cat = null;
    const qid = lm.wd || (/^n?(Q\d+)$/.exec(String(id)) || [])[1] || null;   // (su ficha de Wikidata también está en su identificador)
    const pon = (f) => { info = Object.assign(info || { text: '' }, { img: f.img, creditoImg: f.credit }); };
    try {
      // su artículo de Wikipedia EN EL IDIOMA ELEGIDO (de un artículo en otro idioma solo se aprovecha la foto)
      if (lm.wiki && /^[a-z]{2,3}:/.test(lm.wiki)) {
        const [lang, ...t] = lm.wiki.split(':');
        const tl = await enIdioma(lang, t.join(':')).catch(() => null);
        if (tl) info = await summary(L, tl);
        else foto = (await summary(lang, t.join(':')).catch(() => ({}))).img || null;
      }
      if (qid && (!info || !info.img || !info.text)) {
        const wd = await fromWikidata(qid);
        cat = wd.cat;
        if (wd.title && (!info || !info.text)) info = await summary(L, wd.title);
        if (!foto && !wd.img && wd.otro && !(info && info.img)) foto = (await summary(wd.otro[0], wd.otro[1]).catch(() => ({}))).img || null;
        if (wd.img && !(info && info.img)) pon({ img: wd.img, credit: (await autorDe(wd.archivo)) || 'Foto: Wikimedia Commons' });
        if (!info && wd.desc) info = { img: null, text: '' };
        if (info && wd.desc) info.desc = wd.desc;
      }
      if (foto && !(info && info.img)) pon({ img: foto, credit: CREDITO_FOTO });
      if (cat && !(info && info.img)) { const f = await categoryPhoto(cat, lm); if (f) pon(f); }
      if (!info || (!info.text && !info.img)) info = (await nearbyArticle(lm)) || info;
      if (!info || !info.img) { const f = await nearbyPhoto(lm); if (f) pon(f); }
      // sin artículo propio: datos reales de ESE sitio para la descripción (su dirección y una frase de su barrio)
      // (si la ficha ya las tenía en este idioma, no se vuelven a pedir: van de una en una por segundo y retrasaban las fotos)
      const sabida = cache && !cache.none && cache.addr && !otraLengua(cache) && !vieja(cache);
      if (!info || !info.text) Object.assign(info || (info = { text: '' }), sabida ? { addr: cache.addr, ctx: cache.ctx } : await contexto(lm));
    } catch (e) { if (!info) return cache || null; incompleto = true; }   // sin conexión: se reintentará
    // (al repasar una ficha que ya tenía texto o dirección no se pierde nada de lo que hubiera)
    if (info && cache && !cache.none && !otraLengua(cache)) for (const k of ['img', 'text', 'desc', 'addr', 'ctx', 'url']) if (!info[k] && cache[k]) { info[k] = cache[k]; if (k === 'img') info.creditoImg = cache.credit; }
    if (info && info.creditoImg) info.credit = [info.text && info.url ? PM.t('Texto: Wikipedia') : info.text && lm.texto ? lm.fuente : '', info.creditoImg].filter(Boolean).join(' · ');
    const rec = info && (info.img || info.text || info.desc || info.addr || info.ctx)
      ? { v: 3, fv: FOTOS_V, lang: L, img: info.img || null, text: info.text || '', desc: info.desc || null, addr: info.addr || null, ctx: info.ctx || null, url: info.url || null, credit: info.credit || (info.url ? CREDITO_ART : 'Foto: Wikimedia Commons'), t: Date.now(), ...(incompleto ? { parcial: 1 } : {}) }
      : { none: true, fv: FOTOS_V, lang: L, t: Date.now() };
    if (rec.img) await completaCredito(rec).catch(() => {});
    S().cardInfo[id] = rec; PM.state.save();
    return rec;
  }

  // ---------------- Fotos propias (en el móvil, IndexedDB) ----------------
  let dbp = null;
  function db() {
    // (si la apertura falla, no se queda memorizado el fallo: la siguiente vez se vuelve a intentar; y si el sistema cierra
    // la base —poca memoria, otra versión—, también se abre de nuevo)
    if (!dbp) dbp = new Promise((res, rej) => {
      const r = indexedDB.open('pintamapa_fotos', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('fotos');
      r.onsuccess = () => { const d = r.result; d.onclose = () => { dbp = null; }; d.onversionchange = () => { d.close(); dbp = null; }; res(d); };
      r.onerror = () => { dbp = null; rej(r.error || new Error('No se pudo abrir el almacén de fotos')); };
    });
    return dbp;
  }
  // Cada pintor tiene sus fotos («pintor:lugar»): antes la clave era solo el lugar y otro pintor del mismo móvil veía
  // (y firmaba) la foto ajena. Una foto antigua, guardada solo con el lugar, es de este pintor solo si ningún otro pintor
  // de este móvil tiene apuntada una foto de ese lugar: entonces pasa a su clave (la antigua se conserva). Si la tienen
  // apuntada varios, no se sabe de quién es y no se enseña a ninguno.
  const fotoKey = (id) => (PM.player ? PM.player.slug + ':' : '') + id;
  let ajenas = null;   // lugares con foto apuntada por OTRO pintor de este móvil (se mira una vez)
  function fotosAjenas() {
    if (ajenas) return ajenas;
    ajenas = new Set();
    for (const p of PM.players()) {
      if (PM.player && p.slug === PM.player.slug) continue;
      try { const o = JSON.parse(localStorage.getItem('pintamapa_save_' + p.slug + '_' + PM.profile) || 'null'); for (const id of Object.keys((o && o.cardPhotos) || {})) ajenas.add(id); }
      catch (e) { /* partida ilegible de otro pintor: no reclama nada */ }
    }
    return ajenas;
  }
  // estricto: si no se puede leer el almacén, error (para la copia de seguridad: no es lo mismo que «no hay foto»)
  async function getPhoto(id, estricto) {
    if (!(/^portada:/.test(id) ? PM.apuntesFoto(S()) : S().cardPhotos || {})[id]) return null;   // (este pintor no le hizo foto)
    try {
      const d = await db();
      const get = (k) => new Promise((res, ko) => { const q = d.transaction('fotos').objectStore('fotos').get(k); q.onsuccess = () => res(q.result || null); q.onerror = () => (estricto ? ko(q.error || new Error('foto')) : res(null)); });
      const mia = await get(fotoKey(id));
      // (la carta pasó a este identificador al juntar dos partidas y su imagen sigue guardada con el viejo: se busca allí y se
      // pasa a su nombre nuevo)
      if (!mia) { const G = S().lmGone || {};
        for (const old of Object.keys(G)) {
          if (old === id) continue;
          let cur = old, n = 0; while (G[cur] && G[cur] !== 1 && n++ < 50) cur = G[cur];
          if (cur !== id) continue;
          const x = await get(fotoKey(old));
          if (x) { putPhoto(id, x).catch(() => {}); return x; }
        } }
      if (mia || !PM.player) return mia || (await get(id));
      const vieja = fotosAjenas().has(id) ? null : await get(id);
      if (vieja) putPhoto(id, vieja).catch(() => {});   // (queda a su nombre)
      return vieja;
    } catch (e) { if (estricto) throw e; return null; }
  }
  // la foto de una carta que pasa a otro identificador (mismo sitio, identificador nuevo)
  async function moverFoto(oldId, newId) {
    try {
      const d = await db();
      const get = (k) => new Promise((res) => { const q = d.transaction('fotos').objectStore('fotos').get(k); q.onsuccess = () => res(q.result || null); q.onerror = () => res(null); });
      const img = (await get(fotoKey(oldId))) || (!PM.player || !fotosAjenas().has(oldId) ? await get(oldId) : null);
      if (img && !(await get(fotoKey(newId)))) await putPhoto(newId, img);
    } catch (e) { /* sin fotos */ }
  }
  // (se espera a que la escritura quede confirmada: si falla, el que llama se entera)
  // Escritura condicional (informe de Codex, 17-nov-2026): la nube pide una foto, tarda unos segundos, y si mientras tanto
  // hacías una foto nueva de esa carta, la vieja de la nube la pisaba (y luego se subía la vieja como si fuera la nueva).
  // Cada escritura cuenta (fotoRev); quien baja de la nube apunta el número al pedirla y pasa { siRev }: si alguien ha
  // escrito esa foto desde entonces, no escribe y devuelve false. (Las escrituras del almacén van en el orden en que se
  // abren: la comprobación y la apertura van juntas, sin esperas en medio)
  const fotoRevs = {};
  const fotoRev = (id) => fotoRevs[id] || 0;
  // al borrar la partida, también las fotos propias de este pintor (las de los demás se quedan)
  async function borrarFotos() {
    if (!PM.player) return;
    const d = await db(), tx = d.transaction('fotos', 'readwrite'), st = tx.objectStore('fotos'), q = st.getAllKeys(), mias = fotoKey('');
    q.onsuccess = () => (q.result || []).forEach((k) => { if (String(k).startsWith(mias)) st.delete(k); });
    await new Promise((ok, ko) => { tx.oncomplete = ok; tx.onerror = tx.onabort = () => ko(tx.error); });
  }
  async function putPhoto(id, dataUrl, op) {
    const siRev = op && op.siRev != null ? op.siRev : null;
    if (siRev == null) fotoRevs[id] = fotoRev(id) + 1;
    const d = await db();
    if (siRev != null) { if (fotoRev(id) !== siRev) return false; fotoRevs[id] = siRev + 1; }
    await new Promise((ok, ko) => {
      const tx = d.transaction('fotos', 'readwrite');
      tx.objectStore('fotos').put(dataUrl, fotoKey(id));
      tx.oncomplete = () => ok();
      tx.onerror = () => ko(tx.error || new Error('No se pudo guardar la foto'));
      tx.onabort = () => ko(tx.error || new Error('No se pudo guardar la foto'));
    });
    return true;
  }

  // ---------------- Filtros de cromo ----------------
  const FILTERS = [
    { id: 'holo', name: '✨ Holo' }, { id: 'neon', name: '💗 Neón' }, { id: 'retro', name: '📼 Retro' },
    { id: 'comic', name: '💥 Cómic' }, { id: 'orig', name: '📷 Original' },
  ];
  function loadImg(src) {
    return new Promise((res, rej) => { const i = new Image(); i.crossOrigin = 'anonymous'; i.onload = () => res(i); i.onerror = rej; i.src = src; });
  }
  // recorte "formato carta" (3:4), centrado
  function cropCard(img, w = 900) {
    const h = Math.round(w * 4 / 3);
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const ctx = c.getContext('2d');
    const r = Math.max(w / img.width, h / img.height);
    const dw = img.width * r, dh = img.height * r;
    ctx.drawImage(img, (w - dw) / 2, (h - dh) / 2, dw, dh);
    return c;
  }
  function applyFilter(src, id) {
    const c = document.createElement('canvas'); c.width = src.width; c.height = src.height;
    const ctx = c.getContext('2d'), W = c.width, H = c.height;
    const base = { holo: 'saturate(1.45) contrast(1.15) brightness(1.05)', neon: 'contrast(1.2)', retro: 'sepia(0.55) saturate(0.85) contrast(0.95) brightness(1.05)',
      comic: 'saturate(1.6) contrast(1.35)', orig: 'saturate(1.12) contrast(1.06)' }[id] || 'none';
    ctx.filter = base; ctx.drawImage(src, 0, 0); ctx.filter = 'none';
    const px = () => ctx.getImageData(0, 0, W, H);
    if (id === 'neon') {   // duotono PintaMapa: sombras moradas → rosa → cian
      const d = px(), a = d.data;
      const stops = [[26, 16, 51], [255, 46, 136], [34, 211, 238]];
      for (let i = 0; i < a.length; i += 4) {
        const l = (a[i] * 0.3 + a[i + 1] * 0.59 + a[i + 2] * 0.11) / 255;
        const [s0, s1, t] = l < 0.55 ? [stops[0], stops[1], l / 0.55] : [stops[1], stops[2], (l - 0.55) / 0.45];
        a[i] = s0[0] + (s1[0] - s0[0]) * t; a[i + 1] = s0[1] + (s1[1] - s0[1]) * t; a[i + 2] = s0[2] + (s1[2] - s0[2]) * t;
      }
      ctx.putImageData(d, 0, 0);
    }
    if (id === 'comic') {  // colores planos + tramado de puntos
      const d = px(), a = d.data, q = 64;
      for (let i = 0; i < a.length; i += 4) { a[i] = Math.round(a[i] / q) * q; a[i + 1] = Math.round(a[i + 1] / q) * q; a[i + 2] = Math.round(a[i + 2] / q) * q; }
      ctx.putImageData(d, 0, 0);
      ctx.globalCompositeOperation = 'multiply';
      // (la luz de cada punto, de los píxeles que ya están en memoria: antes se leía el lienzo punto a punto —7.500 lecturas que
      // congelaban el móvil unos segundos—. Da lo mismo: los puntos de la trama no se tocan entre sí —informe de Gemini—)
      for (let y = 0; y < H; y += 12) for (let x = (y / 12) % 2 ? 6 : 0; x < W; x += 12) {
        const k = (y * W + x) * 4, l = (a[k] + a[k + 1] + a[k + 2]) / 765;
        ctx.fillStyle = 'rgba(20,10,40,0.55)'; ctx.beginPath(); ctx.arc(x, y, (1 - l) * 4.5, 0, 6.29); ctx.fill();
      }
      ctx.globalCompositeOperation = 'source-over';
    }
    if (id === 'retro') {  // grano
      const d = px(), a = d.data;
      for (let i = 0; i < a.length; i += 4) { const n = (Math.random() - 0.5) * 34; a[i] += n; a[i + 1] += n; a[i + 2] += n; }
      ctx.putImageData(d, 0, 0);
    }
    if (id === 'holo') {   // reflejo arcoíris
      const g = ctx.createLinearGradient(0, 0, W, H);
      ['#ff2e88', '#ffd166', '#22d3ee', '#a855f7', '#ff2e88'].forEach((col, i, arr) => g.addColorStop(i / (arr.length - 1), col));
      ctx.globalCompositeOperation = 'overlay'; ctx.globalAlpha = 0.35; ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
      ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
    }
    // viñeta suave para todos
    const v = ctx.createRadialGradient(W / 2, H / 2, W * 0.35, W / 2, H / 2, W * 0.85);
    v.addColorStop(0, 'rgba(0,0,0,0)'); v.addColorStop(1, id === 'retro' ? 'rgba(40,20,0,0.55)' : 'rgba(0,0,0,0.35)');
    ctx.fillStyle = v; ctx.fillRect(0, 0, W, H);
    return c;
  }

  // ---------------- Cámara ----------------
  async function takePhoto(header) {
    const Cam = isNative && window.Capacitor.Plugins && window.Capacitor.Plugins.Camera;
    if (Cam) {
      const p = await Cam.getPhoto({ quality: 85, width: 1400, allowEditing: false, resultType: 'dataUrl', source: 'PROMPT', correctOrientation: true,
        promptLabelHeader: header || 'Foto para el cromo', promptLabelPhoto: 'Elegir de la galería', promptLabelPicture: 'Hacer una foto', promptLabelCancel: 'Cancelar' });
      return p.dataUrl;
    }
    return new Promise((res, rej) => {   // web: selector de archivo / cámara del navegador
      const inp = document.createElement('input'); inp.type = 'file'; inp.accept = 'image/*'; inp.capture = 'environment';
      inp.onchange = () => { const f = inp.files[0]; if (!f) return rej(new Error('cancelado')); const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = () => rej(fr.error || new Error('foto')); fr.readAsDataURL(f); };
      inp.click();
    });
  }

  // ---------------- Vista del cromo ----------------
  function recOf(id) { return S().landmarks[id]; }
  // El identificador vigente de una carta: al llegar el catálogo de la ciudad, el motor puede pasarla a otro (lmGone). Si pasaba con
  // su sobre abierto o esperando turno, el sobre se rasgaba y la carta no salía nunca (auditoría forense, 22-dic-2026)
  function vigente(id) {
    const G = S().lmGone || {}, visto = new Set();
    while (!recOf(id) && typeof G[id] === 'string' && !visto.has(id)) { visto.add(id); id = G[id]; }
    return id;
  }
  function number(id) { return Object.keys(S().landmarks).sort((a, b) => S().landmarks[a].t - S().landmarks[b].t).indexOf(id) + 1; }
  async function imageFor(id) {
    const mine = await getPhoto(id);
    if (mine) return { src: mine, own: true };
    const info = S().cardInfo[id];
    return info && info.img ? { src: info.img, own: false } : null;
  }


  // datos de la carta (anverso estilo TCG) para un monumento conquistado
  async function dataFor(id) {
    const rec = recOf(id), ci = S().cardInfo[id] || {};
    // (un texto guardado en otro idioma no se enseña: mientras llega el del idioma elegido, la carta se cuenta sola)
    const info = otraLengua(ci) ? { img: ci.img, credit: ci.credit, addr: ci.addr } : ci;
    const img = await imageFor(id);
    const all = Object.keys(S().landmarks);
    const lm = PM.world.landmarks[id] || {};
    const pos = rec.pos || lm.pos;
    let barrio = rec.barrio;
    if (pos && PM.world && PM.world.barrioAt) {
      const bw = PM.world.barrioAt(pos);
      if (bw && bw.name && bw.fiable && (!barrio || /^Zona \d|^Sector /.test(barrio) || barrio !== bw.name)) {
        barrio = bw.name;
        if (rec.barrio !== barrio) { rec.barrio = barrio; PM.state.save(); }
      }
    }
    return { id, capR: lm.capR, shiny: !!rec.shiny, must: !!rec.must, noche: !!rec.noche, name: rec.name, kind: rec.kind, emoji: rec.emoji, rarity: rec.rarity, nivel: rec.nivel || lm.nivel || 0, city: rec.city, barrio, t: rec.t, visits: rec.visits, pos, color: S().color,
      wiki: rec.wiki || lm.wiki, wd: rec.wd || lm.wd, desc: info.desc, addr: info.addr, ctx: info.ctx,
      her: rec.her != null ? rec.her : lm.her, anio: rec.anio || lm.anio, vis: rec.vis || lm.vis, wp: rec.wp || lm.wp,
      img: img && img.src, own: !!(img && img.own), text: info.text || rec.texto || '', credit: img && img.own ? 'Foto: ' + (PM.player ? PM.player.name : 'tuya') : (info.credit || rec.fuente),
      points: 100 * ((PM.world.RARITY[rec.rarity] || {}).mult || 1) * (rec.must ? 2 : 1) * (rec.shiny ? 2 : 1), number: number(id), total: all.length, player: PM.player && PM.player.name };
  }

  // «Momento de colección» al conseguir una carta (mejoras de enganche, 30-nov-2026): cuántos imprescindibles de la ciudad llevas y,
  // si te faltan pocos, cuántos; y si la brillante garantizada está cerca. Es el «casi lo tengo» de los juegos de colección
  function coleccion(id) {
    const rec = recOf(id), out = [];
    try {
      const tema = PM.temas && PM.temas.linea(rec);   // (su colección temática de la ciudad: «🌉 Puentes de Sevilla 2/5»)
      if (tema) out.push(tema);
      const L = rec && rec.city && PM.world.mustLists ? PM.world.mustLists()[rec.city] : null;
      if (L && L.length) {
        const got = L.filter((e) => e.id && S().landmarks[e.id]).length, falta = L.length - got;
        out.push(falta === 0 ? '🏆 ' + PM.t('¡Tienes todos los imprescindibles de {c}!', { c: rec.city })
          : '⭐ ' + PM.t('Imprescindibles de {c}: {g}/{n}', { c: rec.city, g: got, n: L.length }) + (falta <= 3 ? ' · ' + (falta === 1 ? PM.t('¡te falta 1!') : PM.t('¡te faltan {n}!', { n: falta })) : ''));
      }
      const sin = (S().stats || {}).sinBrillo || 0;
      if (rec && !rec.shiny && sin >= 30) out.push('✨ ' + PM.t('Brillante garantizada en {n} cartas como mucho', { n: Math.max(1, 40 - sin) }));
    } catch (e) { /* sin datos: sin línea */ }
    return out.length ? out.map((x) => `<small class="tcg-col">${PM.esc(x)}</small>`).join('') : '';
  }
  async function open(id, opts = {}) {
    id = vigente(id);
    if (!recOf(id)) return;
    let primera = !!opts.isNew;   // (carta recién conquistada: antes de verla, se abre su sobre —sobre.js—)
    const show = async () => {
      id = vigente(id);
      const rec = recOf(id); if (!rec) return;
      const d = await dataFor(id);
      if (primera) { primera = false; try { await PM.need('js/sobre3d.js', 'js/sobre.js'); return await PM.sobre.abrir(d, show); } catch (e) { /* sin el sobre: la carta directamente */ } }
      PM.tcg.open(d, {
        badge: opts.isNew ? `${PM.t(rec.shiny ? '✨ ¡CARTA BRILLANTE! ✨' : rec.must ? '⭐ ¡IMPRESCINDIBLE! ⭐' : '¡Nueva carta!')} ${opts.pts ? '+' + opts.pts + ' pts' : ''}${coleccion(id)}` : '',   // (traducido antes de juntarlo: BUG-07)
        actions: [{ ico: 'camara', label: d.own ? PM.t('Cambiar foto') : d.img ? PM.t('Tu foto') : PM.t('Hazle la foto'), primary: !d.img, on: () => editPhoto(vigente(id), show) }],
        onText: (t) => { const ci = S().cardInfo[id] || (S().cardInfo[id] = { v: 3, t: Date.now(), lang: LANG() }); ci.text = t; ci.lang = LANG(); ci.v = 3; ci.t = Date.now(); delete ci.none; PM.state.save(); },
      });
    };
    await show();
    if (caduca(S().cardInfo[id])) {
      const rec = recOf(id);
      if (rec) fetchInfo(id, PM.world.landmarks[id] || Object.assign({ id, pos: rec.pos }, rec)).then((inf) => {
        const ov = document.getElementById('tcg-view');
        const qId = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(String(id)) : String(id).replace(/["\\]/g, '\\$&');
        if (inf && !inf.none && ov && ov.classList.contains('show') && ov.querySelector(`.tcg[data-id="${qId}"]`)) show();
      });
    }
  }
  // el sobre, listo antes de tiempo: lo llama la cuenta atrás de la captura (así sale sin tirones)
  function preparaSobre() { PM.need('js/sobre3d.js', 'js/sobre.js').then(() => PM.sobre.preparar()).catch(() => {}); }
  function close() { PM.tcg.close(); }

  // ---------------- Editor de foto con filtros ----------------
  async function editPhoto(id, after) {
    let data;
    try { data = await takePhoto(); } catch (e) { return; }
    let img;
    try { img = await loadImg(data); } catch (e) { alert(PM.t('No se pudo leer esa foto. Prueba con otra.')); return; }   // (un formato que el móvil no abre: antes no pasaba nada al elegirla)
    const crop = cropCard(img);
    let cur = 'holo';
    const ov = document.createElement('div');
    ov.id = 'foto-editor';
    // se abre ENCIMA de la carta, con el filtro ya puesto: un toque en «Usar foto» y listo (cambiar el filtro es opcional)
    ov.innerHTML = `<div class="fe-in"><h3>Tu foto para el cromo</h3><div class="fe-prev"><canvas></canvas><div class="holo"></div></div>
      <div class="fe-filters">${FILTERS.map((f) => `<button class="btn ${f.id === cur ? 'on' : ''}" data-f="${f.id}">${f.name}</button>`).join('')}</div>
      <div class="cv-actions"><button class="btn" id="fe-cancel">Cancelar</button><button class="btn" id="fe-again">📸 Otra</button><button class="btn on" id="fe-save">✓ Usar foto</button></div></div>`;
    document.body.appendChild(ov);
    const cv = ov.querySelector('canvas');
    const draw = () => { const out = applyFilter(crop, cur); cv.width = out.width; cv.height = out.height; cv.getContext('2d').drawImage(out, 0, 0); };
    draw();
    ov.querySelectorAll('[data-f]').forEach((b) => b.addEventListener('click', () => {
      cur = b.dataset.f; ov.querySelectorAll('[data-f]').forEach((x) => x.classList.toggle('on', x === b)); draw();
    }));
    $('#fe-cancel').addEventListener('click', () => ov.remove());
    $('#fe-again').addEventListener('click', () => { ov.remove(); editPhoto(id, after); });
    $('#fe-save').addEventListener('click', async () => {
      try { await putPhoto(id, cv.toDataURL('image/jpeg', 0.82)); }
      catch (e) { alert(PM.t('No se pudo guardar la foto') + ': ' + ((e && e.message) || e)); return; }
      const first = !S().cardPhotos[id];
      S().cardPhotos[id] = { filter: cur, t: Date.now() };
      PM.state.save();
      ov.remove();
      if (PM.game.photoTaken) PM.game.photoTaken(id, first);
      if (PM.cloud && PM.cloud.auto) PM.cloud.auto();   // sube la foto (cifrada) para verla también en «Mi progreso»
      if (after) after();
    });
  }

  // ---------------- Portada del álbum ----------------
  // la imagen de una portada elegida: tu foto de portada o la de una de tus cartas
  async function imagenPortada(id) {
    if (/^portada:/.test(id)) return getPhoto(id);
    const im = await imageFor(vigente(id));
    return im ? im.src : null;
  }
  function guardaPortada(city, cambio) {
    const P = S().portadas || (S().portadas = {}), antes = P[city] || {};
    P[city] = Object.assign({ t: Date.now(), uso: 'auto' }, antes.foto ? { foto: antes.foto } : {}, cambio);
    PM.state.save();
    if (PM.cloud && PM.cloud.auto) PM.cloud.auto();
  }
  // Elegir portada: la recomendada, la foto de cualquiera de tus cartas de esa ciudad o una tuya
  async function cambiarPortada(city, A, listo) {
    const vieja = document.getElementById('ab-portada'); if (vieja) vieja.remove();
    const p = (S().portadas || {})[city] || { uso: 'auto' }, L = S().landmarks, propia = p.foto ? await getPhoto(p.foto.id) : null;
    const orden = (id) => ((S().cardPhotos || {})[id] ? 1e6 : 0) + (L[id].must ? 1e4 : 0) + ((PM.world.RARITY[L[id].rarity] || { mult: 1 }).mult) * 100 + (L[id].nivel || 0);
    const cartas = Object.keys(L).filter((id) => L[id].city === city && ((S().cardPhotos || {})[id] || (S().cardInfo[id] || {}).img)).sort((a, b) => orden(b) - orden(a));
    const actual = p.uso === 'lm' ? vigente(p.lm) : p.uso === 'foto' && propia ? 'foto' : 'auto';
    const celda = (k, txt) => `<button type="button" class="pt-c${k === actual ? ' on' : ''}" data-k="${esc(k)}" aria-pressed="${k === actual}"><span class="pt-f"></span><span class="pt-n">${txt}</span></button>`;
    const ov = document.createElement('div');
    ov.id = 'ab-portada'; ov.setAttribute('role', 'dialog'); ov.setAttribute('aria-modal', 'true'); ov.setAttribute('aria-label', PM.t('Portada del álbum'));
    ov.innerHTML = `<div class="pt-in"><div class="pt-h"><b>${PM.t('Portada del álbum')}</b><button type="button" class="pt-x" aria-label="${esc(PM.t('Cerrar'))}">✕</button></div>
      <div class="pt-g">${celda('auto', PM.t('Recomendada'))}${propia ? celda('foto', PM.t('Tu foto')) : ''}${cartas.map((id) => celda(id, `<span translate="no">${esc(L[id].name)}</span>`)).join('')}</div>
      ${A.pa ? `<p class="pt-cred">${PM.t('Recomendada')}: ${esc(A.pa)}</p>` : ''}
      <button type="button" class="btn on pt-mia">${PM.t('Poner una foto mía')}</button></div>`;
    document.body.appendChild(ov);
    const cerrar = () => { if (obs) obs.disconnect(); ov.remove(); };
    const pinta = async (c) => {
      const k = c.dataset.k, u = k === 'auto' ? A.portada : k === 'foto' ? propia : await imagenPortada(k).catch(() => null);
      if (u && c.isConnected) c.querySelector('.pt-f').style.backgroundImage = `url('${String(u).replace(/'/g, '%27')}')`;
    };
    // (las fotos, según se ven: una ciudad puede tener cientos de cartas)
    const obs = 'IntersectionObserver' in window ? new IntersectionObserver((es) => es.forEach((x) => { if (x.isIntersecting) { obs.unobserve(x.target); pinta(x.target); } }), { rootMargin: '200px 0px' }) : null;
    ov.querySelectorAll('.pt-c').forEach((c) => {
      if (obs) obs.observe(c); else pinta(c);
      c.addEventListener('click', () => { const k = c.dataset.k; guardaPortada(city, k === 'auto' ? { uso: 'auto' } : k === 'foto' ? { uso: 'foto' } : { uso: 'lm', lm: k }); cerrar(); listo(); });
    });
    ov.addEventListener('click', (e) => { if (e.target === ov) cerrar(); });
    ov.querySelector('.pt-x').addEventListener('click', cerrar);
    ov.querySelector('.pt-mia').addEventListener('click', async () => {
      let img;
      try { img = await loadImg(await takePhoto(PM.t('Foto para la portada'))); }
      catch (e) { if (e && e.type === 'error') alert(PM.t('No se pudo leer esa foto. Prueba con otra.')); return; }
      if (ov.isConnected) encuadrar(img);
    });
    // tu foto, apaisada: se mueve con el dedo hasta que se vea lo que quieres
    function encuadrar(img) {
      const W = 1280, H = 720, r = Math.max(W / img.width, H / img.height), dw = img.width * r, dh = img.height * r;
      let x = (W - dw) / 2, y = (H - dh) / 2, pd = null;
      const inn = ov.querySelector('.pt-in');
      inn.innerHTML = `<div class="pt-h"><b>${PM.t('Encuadra tu foto')}</b><button type="button" class="pt-x" aria-label="${esc(PM.t('Cerrar'))}">✕</button></div>
        <canvas class="pt-cv" width="${W}" height="${H}"></canvas><p class="pt-cred">${PM.t('Arrástrala para moverla. En el álbum se ve sobre todo la franja del centro.')}</p>
        <button type="button" class="btn on pt-ok">${PM.t('Usar de portada')}</button>`;
      const cv = inn.querySelector('canvas'), g = cv.getContext('2d');
      const dib = () => { x = Math.min(0, Math.max(W - dw, x)); y = Math.min(0, Math.max(H - dh, y)); g.drawImage(img, x, y, dw, dh); };
      dib();
      cv.addEventListener('pointerdown', (e) => { pd = [e.clientX, e.clientY, x, y]; try { cv.setPointerCapture(e.pointerId); } catch (er) { /* sin captura */ } });
      cv.addEventListener('pointermove', (e) => { if (!pd) return; const k = W / cv.getBoundingClientRect().width; x = pd[2] + (e.clientX - pd[0]) * k; y = pd[3] + (e.clientY - pd[1]) * k; dib(); });
      ['pointerup', 'pointercancel'].forEach((t) => cv.addEventListener(t, () => { pd = null; }));
      inn.querySelector('.pt-x').addEventListener('click', cerrar);
      inn.querySelector('.pt-ok').addEventListener('click', async () => {
        const id = (p.foto && p.foto.id) || 'portada:' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
        try { await putPhoto(id, cv.toDataURL('image/jpeg', 0.82)); }
        catch (e) { alert(PM.t('No se pudo guardar la foto') + ': ' + ((e && e.message) || e)); return; }
        guardaPortada(city, { uso: 'foto', foto: { id, t: Date.now() } });
        cerrar(); listo();
      });
    }
  }

  // ---------------- Compartir (imagen del cromo) ----------------

  // ---------------- Colecciones ----------------
  const SETS = [
    { id: 'ayto', name: 'Ayuntamientos', icon: '🏛️', kinds: ['Ayuntamiento'], goals: [1, 3, 10] },
    // (las ermitas, los palacios, el patrimonio, los puentes, las calles… no contaban para ninguna colección)
    { id: 'templos', name: 'Iglesias y catedrales', icon: '⛪', kinds: ['Iglesia', 'Iglesia principal', 'Basílica', 'Catedral', 'Templo', 'Ermita / Monasterio'], goals: [3, 10, 25] },
    { id: 'historia', name: 'Historia', icon: '🏰', kinds: ['Castillo', 'Palacio', 'Monumento', 'Torre / Puerta', 'Ruinas', 'Lugar histórico', 'Memorial', 'Patrimonio', 'Molino'], goals: [3, 10, 25] },
    { id: 'cultura', name: 'Cultura', icon: '🎭', kinds: ['Museo', 'Teatro', 'Plaza de toros', 'Biblioteca', 'Universidad'], goals: [3, 10, 25] },
    { id: 'deporte', name: 'Deporte', icon: '🏟️', kinds: ['Estadio', 'Campo de fútbol'], goals: [2, 5, 15] },
    { id: 'verde', name: 'Parques y miradores', icon: '🌳', kinds: ['Parque', 'Mirador', 'Zoo / Acuario'], goals: [3, 10, 30] },
    { id: 'ciudad', name: 'Vida de ciudad', icon: '🏙️', kinds: ['Plaza', 'Fuente', 'Mercado', 'Estación', 'Arte urbano', 'Faro', 'Atracción', 'Parque temático', 'Rascacielos', 'Puente', 'Calle emblemática', 'Comercio emblemático', 'Aeropuerto', 'Estudio de televisión'], goals: [5, 15, 40] },
    { id: 'fotos', name: 'Fotógrafo', icon: '📸', photos: true, goals: [1, 10, 30] },
  ];
  const TIER = ['★', '★★', '★★★'];   // (estrellas: bronce, plata y oro son las medallas de los barrios —2-dic-2026—)
  function setCount(set) {
    if (set.photos) return Object.keys(S().cardPhotos || {}).length;
    return Object.values(S().landmarks).filter((r) => set.kinds.includes(r.kind)).length;
  }

  function album(container, opts = {}) {
    const s = S();
    const ids = Object.keys(s.landmarks).sort((a, b) => s.landmarks[b].t - s.landmarks[a].t);
    let tab = 'cromos', vista = null;
    const urge = new Set();   // (cartas en pantalla sin foto: album.js avisa)
    const draw = async () => {
      let html = `<div class="seg tabs"><button class="btn ${tab === 'cromos' ? 'on' : ''}" data-t="cromos">Ciudades</button>
        <button class="btn ${tab === 'col' ? 'on' : ''}" data-t="col">Colecciones</button>
        <button class="btn ${tab === 'bar' ? 'on' : ''}" data-t="bar">Barrios</button></div>`;
      // (v0.9: sin la sección «Imprescindibles»: cada álbum de ciudad ya tiene su pestaña ★, y tocar un hueco lleva al mapa)
      if (tab === 'cromos') {
        html += '<div id="city-stacks"></div>';
      } else if (tab === 'col') {
        // colecciones temáticas: cada una es desplegable para ver tus cartas de esa categoría, con contraste AA en medallas
        const tierCls = ['', 'tr-bronce', 'tr-plata', 'tr-oro'];
        // (primero las temáticas de tus ciudades —temas.js, con la lista fija de cada álbum—; se rellenan al llegar los álbumes)
        if (PM.temas) html += `<h4 class="ab-sec-h">🏙️ ${PM.t('Colecciones de tus ciudades')}</h4><div id="temas-ciudades"><p class="muted">${PM.t('Calculando…')}</p></div><h4 class="ab-sec-h">🗂️ ${PM.t('Colecciones generales')}</h4>`;
        html += SETS.map((set) => {
          const n = setCount(set), tier = s.setsDone[set.id] || 0, next = set.goals[tier];
          const lista = set.photos
            ? ids.filter((id) => (s.cardPhotos || {})[id])
            : ids.filter((id) => set.kinds.includes(s.landmarks[id].kind));
          const items = lista.length
            ? `<div class="col-chips">${lista.map((id) => { const r = s.landmarks[id]; return `<button class="col-item" data-go="${esc(id)}"><span>${esc(r.emoji || '📍')}</span><b translate="no">${esc(r.name)}</b></button>`; }).join('')}</div>`
            : '';
          return `<details class="mission col-card ${tier >= 3 ? 'done' : ''}"><summary><div class="mt">${set.icon} ${set.name}<span class="col-tier ${tierCls[tier] || ''}">${tier ? TIER[tier - 1] : ''}</span></div>
            <div class="bar"><i style="width:${next ? Math.min(100, n / next * 100) : 100}%"></i></div>
            <small>${n} ${next ? '/ ' + next + ' para ' + TIER[tier] : '· ¡colección completa!'}</small></summary>${items}</details>`;
        }).join('');
      } else {
        const bc = Object.entries(s.barrioCards || {}).sort((a, b) => b[1].t - a[1].t);
        html += bc.length ? `<h4 class="ab-sec-h">${PM.t('Conquistados')} (${bc.length})</h4><div class="cromos">` + bc.map(([bid, b]) => barrioCardHTML(b, bid)).join('') + '</div>'
          : '<p class="muted">Conquista un barrio (pinta el 60 % de sus calles) y aquí aparecerá su cromo con la silueta pintada de tu color.</p>';
        // Barrios en progreso (cargados en el mundo actual con calles pintadas, ordenados por % descendente)
        const enProg = [];
        if (PM.world && PM.world.barrios) {
          for (const B of Object.values(PM.world.barrios)) {
            // (el mismo % que el HUD: sin senderos y solo con el barrio entero cargado; antes sumaba los caminos de parque y
            // con medio barrio cargado salía muy alto —caza de bugs v0.9.44, BUG-03—)
            if (!B || !(B.total > 0) || !B.name || (s.barrioCards || {})[B.id] || !PM.world.barrioComplete(B.id)) continue;
            const pct = PM.game.barrioProgress(B.id) * 100;
            if (pct >= 3 && pct < 100) enProg.push({ id: B.id, name: B.name, pct, pos: B.pos });
          }
          enProg.sort((a, b) => b.pct - a.pct);
        }
        if (enProg.length) {
          html += `<h4 class="ab-sec-h">${PM.t('En progreso')}</h4>` + enProg.slice(0, 12).map((b) =>
            `<button class="mission bar-prog" data-bpos="${b.pos ? b.pos.join(',') : ''}" data-bname="${esc(b.name)}"><div class="mt"><span translate="no">${esc(b.name)}</span><span>${PM.dec(b.pct, 1)} %</span></div>
            <div class="bar"><i style="width:${Math.min(100, b.pct)}%"></i></div></button>`).join('');
        }
        const cities = Object.entries(s.cityCards || {});
        if (cities.length) html += '<h4>👑 Ciudades</h4><div class="cromos">' + cities.map(([c, v]) => `<div class="cromo r-legendario city"><div class="cromo-in"><div class="cara front">
          <div class="foto vacia"><span>👑</span></div><div class="holo"></div><div class="cinta" style="background:#ffb700">Ciudad</div>
          <div class="pie"><b>${esc(c)}</b><small>Conquistada el ${new Date(v.t).toLocaleDateString(PM.LOCALE, { day: 'numeric', month: 'short', year: '2-digit' })}</small></div></div></div></div>`).join('') + '</div>';
      }
      if (vista && vista.destruir) { vista.destruir(); vista = null; }
      container.innerHTML = html;
      if (tab === 'cromos') {
        const sueltas = ids.filter((id) => !s.landmarks[id].city || PM.album.NO_ES_CIUDAD.test(s.landmarks[id].city));
        vista = PM.album.montar(container.querySelector('#city-stacks'), { datos: dataFor, abrir: open, irA: opts.goTo, pos: opts.pos, ciudadActual: opts.ciudadActual, cerrar: opts.cerrar, imagen: imagenPortada, cambiarPortada, falta: (id) => urge.add(id) });
        if (opts.ciudad) vista.ciudad(opts.ciudad);
        if (sueltas.length) { const box = document.createElement('div'); box.className = 'ab-sueltas'; container.appendChild(box); PM.tcg.stacks(box, [{ city: 'Otros lugares', ids: sueltas }], dataFor, (el, id) => el.addEventListener('click', () => open(id)), 'cromos'); }
      }
      if (tab === 'col' && PM.temas) temasCiudades(container.querySelector('#temas-ciudades'));
      container.querySelectorAll('[data-t]').forEach((b) => b.addEventListener('click', () => { tab = b.dataset.t; draw(); }));
      container.querySelectorAll('[data-go]').forEach((b) => b.addEventListener('click', () => { const id = b.dataset.go; if (s.landmarks[id]) open(id); else if (opts.goTo) opts.goTo(id); }));
      container.querySelectorAll('[data-bpos]').forEach((b) => b.addEventListener('click', () => {
        const p = (b.dataset.bpos || '').split(',').map(Number);
        if (p.length === 2 && isFinite(p[0]) && isFinite(p[1]) && opts.goTo) opts.goTo({ pos: p, name: b.dataset.bname || '', barrio: true });
      }));
      container.querySelectorAll('.cromo[data-id], .tcg[data-id]').forEach((el) => el.addEventListener('click', () => open(el.dataset.id)));
    };
    // colecciones temáticas de tus 4 ciudades con más cartas: cada una desplegable, con lo que tienes (abre la carta) y lo que te
    // falta (te lleva al mapa)
    async function temasCiudades(box) {
      if (!box) return;
      const porCiudad = {};
      for (const id of ids) { const c = s.landmarks[id].city; if (c && !PM.album.NO_ES_CIUDAD.test(c)) porCiudad[c] = (porCiudad[c] || 0) + 1; }
      const top = Object.entries(porCiudad).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([c]) => c);
      let h = '';
      for (const c of top) {
        const r = await PM.temas.calcular(c).catch(() => null);
        if (!box.isConnected) return;
        if (!r || !r.temas.length) continue;
        const L = r.temas.slice().sort((a, b) => b.got / b.total - a.got / a.total || a.total - b.total).slice(0, 8);
        h += `<h5 class="tm-ciudad" translate="no">📍 ${esc(c)}</h5>` + L.map((x) => {
          const hecho = x.got >= x.total;
          const chips = x.tengo.map((id) => { const rr = s.landmarks[id]; return rr ? `<button class="col-item" data-go="${esc(id)}"><span>${esc(rr.emoji || '📍')}</span><b translate="no">${esc(rr.name)}</b></button>` : ''; }).join('')
            + x.faltan.map((e) => `<button class="col-item falta" data-tpos="${e.pos ? e.pos.join(',') : ''}" data-tname="${esc(e.name)}"><span>${esc(e.emoji || '📍')}</span><b translate="no">${esc(e.name)}</b><small>${PM.t('ir')}</small></button>`).join('');
          return `<details class="mission col-card ${hecho ? 'done' : ''}"><summary><div class="mt">${x.icon} ${esc(x.corto)}<span class="col-tier ${hecho ? 'tr-oro' : ''}">${hecho ? '✅' : x.got + '/' + x.total}</span></div>
            <div class="bar"><i style="width:${Math.min(100, x.got / x.total * 100)}%"></i></div>
            <small>${hecho ? PM.t('¡colección completa!') : (x.total - x.got === 1 ? PM.t('¡te falta 1!') : PM.t('Te faltan {n}', { n: x.total - x.got }))} · +${PM.fmtNum(PM.temas.premio(x.total))}</small></summary><div class="col-chips">${chips}</div></details>`;
        }).join('');
      }
      box.innerHTML = h || `<p class="muted">${PM.t('Consigue cartas en una ciudad y aquí verás sus colecciones: iglesias, puentes, museos…')}</p>`;
      box.querySelectorAll('[data-go]').forEach((b) => b.addEventListener('click', () => open(b.dataset.go)));
      box.querySelectorAll('[data-tpos]').forEach((b) => b.addEventListener('click', () => {
        const p = (b.dataset.tpos || '').split(',').map(Number);
        if (p.length === 2 && isFinite(p[0]) && isFinite(p[1]) && opts.goTo) opts.goTo({ pos: p, name: b.dataset.tname || '' });
      }));
    }
    draw();
    // completar info de los cromos que aún no la tienen (poco a poco; se detiene si se cierra el panel o la hoja)
    const sh = container.closest && container.closest('#sheet');
    const visible = () => container.isConnected && (!sh || sh.classList.contains('show'));
    (async () => {
      let ult = Date.now(), nuevas = 0;
      const pend = new Set(ids.filter((id) => caduca(S().cardInfo[id])));
      const ver = () => { if (!nuevas) return; nuevas = 0; ult = Date.now(); if (tab === 'cromos' && vista && visible()) vista.refrescar(); };
      // de tres en tres, y antes las que tienes en pantalla sin foto
      const sig = () => { for (const id of urge) { urge.delete(id); if (pend.has(id)) return id; } return pend.values().next().value; };
      const uno = async () => { for (let id = sig(); id; id = sig()) {
        pend.delete(id);
        if (!visible()) return;
        const r = S().landmarks[id]; if (!r) continue;
        const inf = await fetchInfo(id, PM.world.landmarks[id] || Object.assign({ id, pos: r.pos }, r));
        if (inf && inf.img) nuevas++;
        if (Date.now() - ult > 2500) ver();   // (las fotos van apareciendo, sin esperar a repasarlas todas)
      } };
      await Promise.all([uno(), uno(), uno()]);
      ver();
    })();
  }

  function barrioCardHTML(b, bid) {
    // silueta: las calles pintadas del barrio, en tu color
    let svg = '', pos = null;
    if (b.lines && b.lines.length) {
      let s = 90, w = 180, n = -90, e = -180;
      b.lines.forEach((l) => l.forEach((p) => { s = Math.min(s, p[0]); n = Math.max(n, p[0]); w = Math.min(w, p[1]); e = Math.max(e, p[1]); }));
      pos = [(s + n) / 2, (w + e) / 2];
      const k = Math.cos(((s + n) / 2) * Math.PI / 180), sx = (e - w) * k || 1e-6, sy = (n - s) || 1e-6, sc = 90 / Math.max(sx, sy);
      const P = (p) => `${(5 + (p[1] - w) * k * sc).toFixed(1)},${(5 + (n - p[0]) * sc).toFixed(1)}`;
      svg = `<svg viewBox="0 0 100 100" preserveAspectRatio="xMidYMid meet">${b.lines.map((l) => `<polyline points="${l.map(P).join(' ')}"/>`).join('')}</svg>`;
    }
    const fecha = new Date(b.t).toLocaleDateString(PM.LOCALE, { day: 'numeric', month: 'short', year: '2-digit' });
    return `<div class="cromo r-epico barrio" ${pos ? `data-bpos="${pos[0].toFixed(5)},${pos[1].toFixed(5)}" data-bname="${esc(b.name)}" style="cursor:pointer"` : ''}><div class="cromo-in"><div class="cara front">
      <div class="foto vacia sil" style="--paint:${b.color || S().color}">${svg || '<span>🏘️</span>'}</div><div class="holo"></div>
      <div class="cinta" style="background:#b65cff">Barrio</div>
      <div class="pie"><b translate="no">${esc(b.name)}</b><small>${b.city ? esc(b.city) + ' · ' : ''}${fecha}</small></div></div></div></div>`;
  }

  return { open, close, preparaSobre, album, fetchInfo, dataFor, SETS, setCount, getPhoto, putPhoto, fotoRev, moverFoto, borrarFotos, takePhoto, FILTERS, mejorFoto, archivoDe, _img: { loadImg, cropCard, applyFilter } };
})();
