// PintaMapa — actualizaciones automáticas desde GitHub (como BusMet)
// - Cambios del juego (casi todos): se descarga el código nuevo en segundo plano y se aplica al volver
//   a abrir la app («actualización en caliente», @capgo/capacitor-updater). No hay que reinstalar.
// - Cambios internos de Android (permisos, plugins nativos): aviso para descargar e instalar la APK nueva.
// - La app de Google Play hace lo mismo con el código del juego (Google lo permite para el código web de una app), pero lo
//   interno de Android le llega solo por la tienda: nunca se le ofrece la APK (2-ene-2027, como BusMet).
PM.update = (function () {
  const REPO = 'luzferlux77/pintamapa-app';
  const APP_JSON = `https://raw.githubusercontent.com/${REPO}/main/app.json`;
  const ST_KEY = 'pintamapa_upd';
  const U = () => (PM.isNative && window.Capacitor.Plugins && window.Capacitor.Plugins.CapacitorUpdater) || null;
  let busy = false, lastCheck = 0;

  // Hay que confirmar cada arranque o el actualizador vuelve a la versión anterior (protección ante fallos). Se confirma
  // cuando el juego ha arrancado de verdad (al final de main.js), no al cargar este archivo: si una versión nueva
  // fallara al arrancar, a los 15 s se vuelve sola a la anterior.
  let listoHecho = false;
  function listo() { if (listoHecho || !U()) return; listoHecho = true; U().notifyAppReady().catch(() => {}); }
  // (red de seguridad: si el juego está en marcha —partida, mapa, cartas y paseos cargados— aunque algo del final de
  // main.js fallara, la versión vale; solo vuelve atrás una versión que de verdad no arranca)
  setTimeout(() => { if (PM.state && PM.world && PM.game && PM.cards && PM.walking) listo(); }, 6000);

  function newer(a, b) {
    const pa = String(a).split('.').map(Number), pb = String(b).split('.').map(Number);
    for (let i = 0; i < 3; i++) { if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0); }
    return false;
  }
  const INT_KEY = 'pintamapa_upd_fallos';
  const fallos = () => { try { return JSON.parse(localStorage.getItem(INT_KEY) || '{}') || {}; } catch (e) { return {}; } };
  const intentos = (v) => fallos()[v] || 0;
  function anotarIntento(v) { try { localStorage.setItem(INT_KEY, JSON.stringify({ [v]: intentos(v) + 1 })); } catch (e) {} }
  function setStatus(msg) { try { localStorage.setItem(ST_KEY, JSON.stringify({ at: Date.now(), msg })); } catch (e) {} }
  function status() { try { return JSON.parse(localStorage.getItem(ST_KEY) || 'null'); } catch (e) { return null; } }

  async function fetchRemote() {
    const r = await fetch(APP_JSON + '?t=' + Date.now(), Object.assign({ cache: 'no-store' }, window.AbortSignal && AbortSignal.timeout ? { signal: AbortSignal.timeout(15000) } : {}));
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.json();
  }

  async function prepared(version) {
    try {
      const cur = await U().current();
      if (cur.bundle && cur.bundle.version === version) return true;
      const next = await U().getNextBundle().catch(() => null);
      if (next && next.version === version && next.status !== 'error') return true;
    } catch (e) {}
    return false;
  }

  // Nunca durante un paseo: el actualizador recarga la app al pasar a segundo plano (pantalla bloqueada)
  // y cortaría el seguimiento GPS. Se aplaza hasta finalizar el paseo.
  async function hold() {
    if (!U()) return;
    try {
      const cur = await U().current();
      const nx = await U().getNextBundle().catch(() => null);
      if (nx && cur.bundle && nx.id !== cur.bundle.id) await U().next({ id: cur.bundle.id });
    } catch (e) {}
  }

  async function check(manual) {
    lastCheck = Date.now();
    if (PM.walking && PM.walking()) { setStatus('Actualización en espera: se buscará al terminar el paseo'); return; }
    let remote;
    try { remote = await fetchRemote(); }
    catch (e) { setStatus('No se pudo consultar la última versión (¿sin conexión?)'); return; }
    const mine = PM.VERSION.app;
    if (!newer(remote.version, mine)) { setStatus(`Al día: tienes la última versión (${mine})`); return; }
    if (!U()) { setStatus(`Hay una versión nueva (${remote.version})`); return; }
    // app.json lleva "native": 1 para que las APK viejas se bajen el código que las bloquea (caducada.js); la parte nativa
    // que de verdad necesita la versión nueva va en nativeApk. Antes aquí solo se miraba native y el aviso de «instala la APK
    // nueva» ya no salía nunca: se bajaba un código que luego dejaba el juego bloqueado (informe de Gemini, 20-nov-2026)
    const nativoNuevo = remote.nativeApk != null ? +remote.nativeApk : +remote.native || 0;
    if (nativoNuevo > PM.VERSION.native || !remote.bundle) {
      if (PM.esPlay) { setStatus('Hay una versión nueva en Google Play'); showPlayBanner(); return; }
      setStatus(`La ${remote.version} necesita instalar la APK nueva`);
      showApkBanner(remote);
      return;
    }
    if (busy) return;
    busy = true;
    try {
      const cur = await U().current().catch(() => null);
      if (cur && cur.bundle && cur.bundle.version === remote.version) { setStatus(`Al día: tienes la última versión (${remote.version})`); return; }
      const paseando = () => PM.walking && PM.walking();
      if (await prepared(remote.version)) {
        if (paseando()) { await hold(); setStatus('Actualización en espera: se buscará al terminar el paseo'); return; }
        setStatus(`La ${remote.version} está descargada: se aplica al volver a abrir la app`);
        if (manual) await applyVersion(remote.version); else showReadyBanner(remote);
        return;
      }
      // ¿ya estaba descargada? (p. ej. se apartó durante un paseo): se reutiliza; si quedó rota, se borra y se baja otra vez.
      // Antes se intentaba descargar de nuevo, el actualizador decía "esa versión ya existe" y la app se quedaba atascada.
      const list = await U().list().catch(() => ({ bundles: [] }));
      let b = (list.bundles || []).find((x) => x.version === remote.version);
      if (b && b.status === 'error') { await U().delete({ id: b.id }).catch(() => {}); b = null; }
      if (!b) {
        // (una versión que no arranca vuelve atrás sola y desaparece de la lista; si se bajara otra vez en cada apertura, el fallo se
        // repetiría para siempre: dos intentos por versión. Solo cuentan las descargas buenas: sin cobertura se puede reintentar)
        if (intentos(remote.version) >= 2) { setStatus(`La ${remote.version} no ha funcionado en este móvil: se espera a la siguiente`); return; }
        if (!/^https:\/\/github\.com\/luzferlux77\/pintamapa-app\//.test(String(remote.bundle || ''))) { setStatus('Origen de actualización no reconocido'); return; }
        setStatus(`Descargando la ${remote.version}…`);
        b = await U().download({ url: remote.bundle, version: remote.version, checksum: remote.checksum });
      }
      // (la descarga tarda: si mientras tanto empezó un paseo, se queda apartada y no se programa hasta terminarlo)
      if (paseando()) { setStatus('Actualización en espera: se buscará al terminar el paseo'); return; }
      await U().next({ id: b.id });
      anotarIntento(remote.version);
      // (y si el paseo empezó mientras se programaba, se aparta otra vez: su hold() pudo ir antes que este next())
      if (paseando()) { await hold(); setStatus('Actualización en espera: se buscará al terminar el paseo'); return; }
      setStatus(`La ${remote.version} está descargada: se aplica al volver a abrir la app`);
      if (manual) await aplicar(b.id);                 // «Actualizar ahora»: se recarga ya
      else showReadyBanner(remote);
    } catch (e) {
      setStatus(`No se pudo descargar la ${remote.version}: ${(e && e.message) || e}. Se reintentará.`);
    } finally { busy = false; }
  }

  // aplicar ya (la app se recarga): nunca con un paseo en marcha, mirado justo antes; cada espera al actualizador da tiempo a empezar uno
  async function aplicar(id) {
    if (PM.walking && PM.walking()) { await hold(); setStatus('Actualización en espera: se buscará al terminar el paseo'); return false; }
    await U().set({ id });
    return true;
  }
  async function applyVersion(version) {
    const list = await U().list().catch(() => ({ bundles: [] }));
    const b = (list.bundles || []).find((x) => x.version === version && x.status !== 'error');
    return b ? aplicar(b.id) : false;
  }

  // Versión nueva ya descargada: aviso visible (también encima de la pantalla de inicio) para aplicarla al momento
  function showReadyBanner(remote) {
    if (document.getElementById('apk-banner')) return;
    const el = document.createElement('div');
    el.id = 'apk-banner';
    el.innerHTML = `<span>🆕 <b>PintaMapa ${PM.esc(String(remote.version))}</b> lista${remote.notes ? '<br><small>' + PM.esc(remote.notes) + '</small>' : ''}</span>
      <button class="btn on">Actualizar ahora</button><button class="x">✕</button>`;
    el.querySelector('.btn').addEventListener('click', async () => {
      if (PM.walking && PM.walking()) { el.querySelector('span').innerHTML = 'Termina el paseo y la aplico 😉'; return; }
      el.querySelector('.btn').textContent = '⏳';
      if (!(await applyVersion(remote.version))) { el.querySelector('.btn').textContent = 'Actualizar ahora'; if (PM.walking && PM.walking()) el.querySelector('span').innerHTML = 'Termina el paseo y la aplico 😉'; }
    });
    el.querySelector('.x').addEventListener('click', () => el.remove());   // si no, se aplica sola al volver a abrir
    document.body.appendChild(el);
  }

  // Lo que trae cambios de Android, en la app de Google Play: a la tienda
  function showPlayBanner() {
    if (document.getElementById('apk-banner')) return;
    const el = document.createElement('div');
    el.id = 'apk-banner';
    el.innerHTML = `<span>${PM.esc(PM.t('Hay una versión nueva en Google Play'))}</span><button class="btn on">${PM.esc(PM.t('Actualizar'))}</button><button class="x">✕</button>`;
    el.querySelector('.btn').addEventListener('click', () => { location.href = 'https://play.google.com/store/apps/details?id=com.luzfer.pintamapa'; });
    el.querySelector('.x').addEventListener('click', () => el.remove());
    document.body.appendChild(el);
  }

  function showApkBanner(remote) {
    const apk = String((remote && remote.apk) || '');
    if (!/^https:\/\/github\.com\/luzferlux77\/pintamapa-app\//.test(apk) || document.getElementById('apk-banner')) return;
    const el = document.createElement('div');
    el.id = 'apk-banner';
    el.innerHTML = `<span>🆕 PintaMapa ${PM.esc(String(remote.version))}: instala la versión nueva</span><button class="btn on">Instalar</button><button class="x">✕</button>`;
    el.querySelector('.btn').addEventListener('click', () => { location.href = apk; });   // Android abre el navegador y descarga la APK
    el.querySelector('.x').addEventListener('click', () => el.remove());
    document.body.appendChild(el);
  }

  // Comprobaciones: al abrir, al volver a la app y cada cierto tiempo (Android puede tenerla días abierta)
  let watching = false;
  function watch(toast) {
    if (watching) return;
    watching = true;
    setTimeout(() => check(false), 1500);
    const maybe = () => { if (!document.hidden && Date.now() - lastCheck > 30 * 60000) check(false); };
    document.addEventListener('visibilitychange', maybe);
    setInterval(maybe, 15 * 60000);
  }

  return { check, watch, status, newer, hold, listo };
})();
// se comprueba nada más abrir la app (también en la pantalla de inicio, antes de elegir pintor)
PM.update.watch();
