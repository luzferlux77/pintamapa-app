// Qué edición es: 'github' (la APK de siempre y la web) o 'play' (la instalada desde Google Play): sin nube, sin enlaces a la APK.
// Lo dice la parte de Android (PmSystemPlugin → window.PMEdicion), que no cambia nunca: este archivo también llega a la app de
// Google Play con cada actualización desde GitHub, y si aquí pusiera 'github' a secas pasaría a creerse la otra edición.
window.PM = window.PM || {};
PM.EDICION = (function () { try { return String(window.PMEdicion.nombre()) === 'play' ? 'play' : 'github'; } catch (e) { return 'github'; } })();
PM.esPlay = PM.EDICION === 'play';
