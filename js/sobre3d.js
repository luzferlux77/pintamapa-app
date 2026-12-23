// PintaMapa — el sobre de cartas en 3D (22-dic-2026, petición del usuario: «haz el sobre de los cromos más realista»).
// Un sobre de lámina metalizada de verdad, dibujado con WebGL2 (el mismo motor gráfico que usa el mapa):
//  · la malla del sobre está abombada, se estrecha por los lados y su boca se abre al rasgarlo;
//  · los pliegues (que nacen en los cierres), las abolladuras, la carta que se marca por dentro y las letras en relieve son un
//    mapa de normales que se calcula UNA vez, al empezar;
//  · la luz es la de un estudio: focos alargados que se reflejan en la lámina y se mueven al inclinarla;
//  · la tira se despega y se enrolla desde donde va el dedo.
// Aquí solo se dibuja: qué pasa y cuándo lo decide sobre.js, que en cada fotograma pasa la postura de cada pieza.
// PM.sobre3d.crear(...) falla si el móvil no puede con WebGL2 (sobre.js enseña entonces la carta directamente).
// Fluidez (23-dic-2026, «los sobres se atascan un poco en el móvil»): nada se prepara de golpe. preparar() se llama durante la
// cuenta atrás de la captura y deja los sombreadores compilándose aparte; las texturas y el relieve se hacen por trozos, soltando
// el hilo entre uno y otro; y la nitidez que aguanta el móvil se recuerda de un sobre a otro.
PM.sobre3d = (function () {
  // proporciones del sobre (de arriba, 0, a abajo, 1)
  const V = { cierre: 0.062, rasga: 0.118, pie: 0.945 };
  const TW = 1024, TH = 1593;   // tamaño de las texturas (63 × 98)
  const DIST = 1300;            // distancia de la cámara, en píxeles CSS (en z = 0, un píxel del mundo es un píxel de pantalla)

  // ---------- matrices 4×4 (por columnas) ----------
  const mul = (a, b) => { const o = new Float32Array(16); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) { let s = 0; for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k]; o[c * 4 + r] = s; } return o; };
  const mover = (x, y, z) => new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1]);
  const girarX = (a) => { const c = Math.cos(a), s = Math.sin(a); return new Float32Array([1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1]); };
  const girarY = (a) => { const c = Math.cos(a), s = Math.sin(a); return new Float32Array([c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1]); };
  const girarZ = (a) => { const c = Math.cos(a), s = Math.sin(a); return new Float32Array([c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]); };
  const escalar = (k) => new Float32Array([k, 0, 0, 0, 0, k, 0, 0, 0, 0, k, 0, 0, 0, 0, 1]);
  // postura: { x, y, z, rx, ry, rz, s } (giros en radianes; y hacia arriba)
  const postura = (q) => mul(mul(mul(mover(q.x || 0, q.y || 0, q.z || 0), mul(girarX(q.rx || 0), girarY(q.ry || 0))), girarZ(q.rz || 0)), escalar(q.s == null ? 1 : q.s));

  // ---------- sombreadores ----------
  const RUIDO = `
  float hash(vec2 p){ vec3 q = fract(vec3(p.xyx) * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
  float ruido(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*f*(f*(f*6.-15.)+10.);
    return mix(mix(hash(i), hash(i+vec2(1,0)), f.x), mix(hash(i+vec2(0,1)), hash(i+vec2(1,1)), f.x), f.y); }
  float fbm(vec2 p){ float s = 0., a = .5; for (int i = 0; i < 4; i++) { s += a*ruido(p); p = mat2(1.6,1.2,-1.2,1.6)*p + 3.7; a *= .5; } return s; }`;

  const VS = `#version 300 es
  precision highp float; precision highp int;
  layout(location=0) in vec2 aUV;
  uniform mat4 uM; uniform vec2 uPant, uTam; uniform float uP, uDir, uAbre, uAlza; uniform int uPieza;
  out vec2 vUV; out vec3 vPos, vN, vT, vB; out float vRizo;
  const float CIERRE = ${V.cierre}, RASGA = ${V.rasga}, PIE = ${V.pie};
  float rizo;
  vec3 forma(vec2 uv){
    float c = uv.x - .5, v = uv.y;
    if (uPieza == 3) return vec3(c * uTam.x, (.5 - v) * uTam.y, 0.);
    if (uPieza == 4) return vec3(c * uTam.x * 1.5, (.5 - v) * uTam.y * 1.35, 0.);
    float W = uTam.x, H = uTam.y;
    float ancho = pow(max(0., 1. - pow(abs(2.*c), 2.8)), .85);
    float alto = smoothstep(CIERRE, CIERRE + .2, v) * (1. - smoothstep(PIE - .2, PIE, v));
    float lado = uPieza == 2 ? -.6 : 1.;
    // (la boca: al abrirse, las dos caras se separan cerca del corte y el sobre se estrecha un poco)
    float boca = uAbre * exp(-max(0., v - RASGA) / .13);
    vec3 p = vec3(c * W * (1. - .026 * alto - .05 * boca), (.5 - v) * H, 0.);
    p.z = lado * W * (.047 * ancho * alto + .085 * boca * (1. - pow(abs(2.*c), 2.)));
    if (uPieza == 0) p.y -= boca * H * .016 * (1. - 4.*c*c);
    if (uPieza == 2) p.z -= 1.5;
    rizo = 0.;
    if (uPieza == 1 && uP > 0.) {   // la tira: lo ya rasgado se despega hacia ti y se enrolla
      float a = uDir > 0. ? uv.x : 1. - uv.x;
      float b = max(0., (uP - a) * W - (RASGA - v) * H * .55);
      float R = W * .075, tope = 2.25 + .25 * uAlza, th = min(b / R, tope), resto = max(0., b - R * tope);
      // (primero un doblez cerrado y luego una espiral abierta: la lámina se riza sobre sí misma)
      float R2 = W * .20, t2 = min(resto / R2, 2.6), rec = max(0., resto - R2 * t2), fi = tope + t2;
      float atras = R * sin(th) + (resto > 0. ? R2 * (sin(fi) - sin(tope)) + rec * cos(fi) : 0.), fuera = R * (1. - cos(th)) + (resto > 0. ? R2 * (cos(tope) - cos(fi)) + rec * sin(fi) : 0.);
      p.x += uDir * (b - atras); p.z += fuera; p.y += b * (.10 + uAlza * .62);
      rizo = th / tope;
    }
    return p;
  }
  void main(){
    vUV = aUV; vec3 p = forma(aUV); vRizo = rizo;
    const float e = .004;
    vec3 tx = forma(aUV + vec2(e, 0.)) - forma(aUV - vec2(e, 0.)), ty = forma(aUV - vec2(0., e)) - forma(aUV + vec2(0., e));
    mat3 R = mat3(uM);
    vT = normalize(R * tx); vB = normalize(R * ty); vN = normalize(cross(vT, vB));
    vec4 w = uM * vec4(p, 1.); vPos = w.xyz;
    float k = (${DIST}. - w.z) / ${DIST}.;
    gl_Position = vec4(w.x * 2. / uPant.x, w.y * 2. / uPant.y, (-w.z / 2000. - (uPieza == 1 ? .0308 : uPieza == 0 ? .03 : 0.)) * k, k);   // (la cara de delante siempre tapa a la carta, y la tira, un pelo por delante: en la costura no pelea con el cuerpo)
  }`;

  const FS = `#version 300 es
  precision highp float; precision highp int;
  in vec2 vUV; in vec3 vPos, vN, vT, vB; in float vRizo; out vec4 oC;
  uniform sampler2D uTinta, uCapa, uRelieve, uDorso;
  uniform int uPieza; uniform float uP, uDir, uAbre, uT, uSal, uBrillo, uLiso; uniform vec2 uLuz, uTam; uniform vec3 uResplandor; uniform float uBoca;
  const float CIERRE = ${V.cierre}, RASGA = ${V.rasga}, PIE = ${V.pie};
  ${RUIDO}
  float caja(vec2 q, vec2 c, vec2 m, float b){ vec2 d = abs(q - c) - m; return (1. - smoothstep(-b, b, d.x)) * (1. - smoothstep(-b, b, d.y)); }
  // el estudio: dos focos altos a los lados, uno ancho arriba y un relleno cálido abajo. «b»: lo borroso que lo ve cada material
  vec3 estudio(vec3 r, float b){
    vec2 q = r.xy / (1.15 + r.z) + uLuz;
    vec3 c = mix(vec3(.05,.06,.10), vec3(.17,.23,.34), smoothstep(-.8, .7, q.y));
    c += vec3(2.9,3.0,3.2) * caja(q, vec2(-.30,.10), vec2(.055,.50), .035 + b);
    c += vec3(1.5,1.8,2.3) * caja(q, vec2(.37,.0), vec2(.028,.55), .03 + b);
    c += vec3(2.4,2.1,1.7) * caja(q, vec2(.03,.50), vec2(.30,.05), .05 + b);
    c += vec3(.50,.36,.24) * caja(q, vec2(.08,-.58), vec2(.36,.08), .16 + b);
    return c;
  }
  vec3 espectro(float t){ return .5 + .5 * cos(6.2832 * (t + vec3(0., .33, .67))); }
  vec3 tono(vec3 c){ c = (c * (2.51*c + .03)) / (c * (2.43*c + .59) + .14); return pow(clamp(c, 0., 1.), vec3(1./2.2)); }
  // el borde del rasgón: irregular, igual para la tira y para el cuerpo
  float mella(float x){ return (ruido(vec2(x * 26., 3.)) - .5) * .009 + (ruido(vec2(x * 120., 9.)) - .5) * .0035; }
  float redondo(vec2 p, vec2 m, float r){ vec2 d = abs(p) - m + r; return length(max(d, 0.)) + min(max(d.x, d.y), 0.) - r; }
  void sale(vec3 c, float a){ if (a <= .004) discard; a *= uBrillo; oC = vec4(c * a, a); }
  void main(){
    if (uPieza == 4) {   // sombra en el suelo del sobre
      vec2 p = (vUV - .5) * uTam * vec2(1.5, 1.35);
      float d = redondo(p, uTam * .48, 14.); sale(vec3(0.), .62 * (1. - smoothstep(-uTam.x * .10, uTam.x * .15, d))); return;
    }
    vec3 N0 = normalize(vN), Vw = normalize(vec3(0., 0., ${DIST}.) - vPos);
    if (uPieza == 3) {   // la carta, boca abajo
      vec2 p = (vUV - .5) * uTam; float d = redondo(p, uTam * .5, uTam.x * .045), aa = fwidth(d);
      vec3 c = pow(texture(uDorso, vUV).rgb, vec3(2.2)), R = reflect(-Vw, N0);
      vec3 luz = c * .92 + estudio(R, .10) * .10 + uResplandor * .40 * exp(-abs(vPos.y - uBoca) / (uTam.y * .17)) * (1. - uSal);
      luz *= mix(.62 + .38 * smoothstep(.0, .5, uSal), 1., uLiso);
      vec3 s = mix(tono(luz), texture(uDorso, vUV).rgb, uLiso);   // (al llegar a su sitio queda idéntica a la carta de la página)
      sale(s, 1. - smoothstep(-aa, 0., d)); return;
    }
    float u = vUV.x, v = vUV.y, a = uDir > 0. ? u : 1. - u, corte = RASGA + (v < RASGA + .16 ? mella(u) : 0.);   // (la mella solo se nota junto al corte)
    float rasgado = smoothstep(.0, .006, uP - a), px = fwidth(v) + 1e-5, alfa = 1.;
    bool dentro = uPieza == 2 || (uPieza == 1 && !gl_FrontFacing);
    // bordes dentados de los cierres y borde del rasgón
    float zig = abs(fract(u * 46.) - .5) * 2. * .0075;
    if (uPieza == 1) { alfa *= smoothstep(zig - px, zig + px, v); alfa *= 1. - smoothstep(corte - px, corte + px, v - .010 * (1. - rasgado)); }
    if (uPieza == 0) { alfa *= smoothstep(corte - px, corte + px, v + .008 * (1. - rasgado)); alfa *= 1. - smoothstep(1. - zig - px, 1. - zig + px, v); }
    if (uPieza == 2) { alfa *= smoothstep(-px, px, v - RASGA - .004 - mella(1. - u)); alfa *= 1. - smoothstep(PIE, PIE + .01, v); }
    if (alfa <= .004) discard;
    vec3 rel = texture(uRelieve, vUV).xyz; vec2 n = (rel.xy - .5) * 2.;
    vec3 T = normalize(vT), B = normalize(vB), N = normalize(N0 + (T * n.x + B * n.y) * (dentro ? .7 : 1.));
    if (dentro) N = uPieza == 2 ? N : -N;
    vec3 R = reflect(-Vw, N); float fr = pow(1. - max(0., dot(N, Vw)), 5.);
    vec3 c;
    if (dentro) {   // el interior: aluminio sin imprimir, con la luz de la carta dentro
      c = estudio(R, .09) * vec3(.62,.64,.68) + .03;
      if (uPieza == 2) { float hondo = max(0., v - RASGA); c *= exp(-hondo * 16.) * .75; c += uResplandor * (1.5 * exp(-hondo * 7.)); }
    } else {
      vec3 tinta = pow(texture(uTinta, vUV).rgb, vec3(2.2)), capa = texture(uCapa, vUV).rgb;
      float oro = capa.r, holo = capa.g;
      vec3 e1 = estudio(R, .10), e0 = estudio(R, .015);
      // la lámina: el color de la tinta tiñe el reflejo del metal
      vec3 metal = tinta * (.30 + 1.55 * e1) + e1 * .035;
      float lg = dot(e1, vec3(.4,.4,.2));   // (el oro ve la luz cálida, venga de donde venga)
      vec3 dorado = mix(vec3(.42,.20,.035), vec3(1.,.60,.13), smoothstep(.0, .35, lg)) * (.30 + 1.15 * lg) + vec3(1.,.86,.55) * max(0., lg - 1.1) * .45;
      dorado *= .55 + .75 * dot(tinta, vec3(.4,.5,.1));   // (el degradado impreso: cada cara del grabado, con su tono)
      c = mix(metal, dorado, oro);
      // el oro holográfico de tus calles: el color cambia con el ángulo, como una rejilla de difracción
      if (holo > .004) {
      float fase = dot(R.xy, vec2(1.6, 1.1)) + u * 1.3 + v * .9 + uT * .05;
      vec3 arco = mix(vec3(1.,.74,.30), espectro(fase), .62) * (.55 + .8 * e1.g) + vec3(.10,.07,.02);
      float destello = pow(ruido(vUV * vec2(260., 400.) + R.xy * 5.), 9.) * 2.5;
      c = mix(c, arco + destello * holo, holo); }
      c += e0 * (.05 + .5 * fr) * (1. - .6 * oro);   // (el barniz de encima)
      c *= .58 + .42 * rel.z;                        // (fondo de los pliegues, en sombra)
      if (uPieza == 0) {
        c *= mix(1., .55 + .45 * smoothstep(0., .035, v - corte), rasgado * (1. - uAbre));   // sombra de la tira enrollada
        c += uResplandor * uAbre * .9 * exp(-max(0., v - corte) * 26.) * (1. - .6 * abs(2.*u - 1.));
      }
    }
    // el plástico estirado, blanquecino, justo en el rasgón
    float hebra = rasgado > 0. && abs(v - corte) < .009 ? rasgado * (1. - smoothstep(.0, .0045 + .004 * ruido(vec2(u * 70., 5.)), abs(v - corte))) : 0.;
    if (uPieza != 2 && hebra > 0.) c = mix(c, vec3(.80,.84,.90) * (.35 + .5 * estudio(R, .2)), hebra * .85);
    // la luz que se escapa por la raja mientras rasgas
    if (uPieza == 0) c += uResplandor * smoothstep(0., .16, uP - a) * (1. - uAbre) * exp(-max(0., v - corte) * 75.) * 1.1;
    if (uPieza == 1) c += uResplandor * rasgado * vRizo * .10;
    sale(tono(c), alfa);
  }`;

  // el relieve: altura de cada punto (en milésimas del ancho del sobre) y su normal, calculado una sola vez en la tarjeta gráfica
  const VS2 = `#version 300 es
  layout(location=0) in vec2 aUV; out vec2 vUV; void main(){ vUV = aUV; gl_Position = vec4(aUV * 2. - 1., 0., 1.); }`;
  const FS2 = `#version 300 es
  precision highp float; precision highp int; in vec2 vUV; out vec4 oC; uniform sampler2D uCapa; uniform float uSemilla;
  const float CIERRE = ${V.cierre}, PIE = ${V.pie}; ${RUIDO}
  float cresta(float n, float k){ return pow(1. - abs(n * 2. - 1.), k); }
  float redondo(vec2 p, vec2 m, float r){ vec2 d = abs(p) - m + r; return length(max(d, 0.)) + min(max(d.x, d.y), 0.) - r; }
  float altura(vec2 uv){
    vec2 p = vec2(uv.x, uv.y * 1.5556);
    float emb = texture(uCapa, uv).b * 6.;
    float enCierre = max(1. - smoothstep(CIERRE - .003, CIERRE + .003, uv.y), smoothstep(PIE - .003, PIE + .003, uv.y));
    float estrias = sin(uv.x * 6.2832 * 62.) * 1.15 + fbm(p * vec2(5., 9.) + uSemilla) * 5.;
    float da = max(0., uv.y - CIERRE), db = max(0., PIE - uv.y);
    // pliegues que nacen en cada cierre y se abren en abanico
    float fa = exp(-da * 8.), fb = exp(-db * 8.), des = (fbm(p * vec2(2.5, 2.) + uSemilla) - .5) * .5;
    float xa = (uv.x - .5) * (1. - da * .9) + des * da * 1.6, xb = (uv.x - .5) * (1. - db * .9) + des * db * 1.6;
    float pl = cresta(ruido(vec2(xa * 15. + 9., uv.y * 2.2 + uSemilla)), 2.2) * fa + cresta(ruido(vec2(xb * 13. + 31., uv.y * 2.2 + uSemilla)), 2.2) * fb;
    // abolladuras suaves y algún doblez fino en diagonal
    float suave = fbm(p * vec2(2.1, 1.35) + uSemilla * 1.7) * 30.;
    vec2 d1 = mat2(.82,-.57,.57,.82) * p, d2 = mat2(.6,.8,-.8,.6) * p;
    float doblez = cresta(ruido(d1 * vec2(5.5, .9) + 4. + uSemilla), 14.) * smoothstep(.45, .7, ruido(p * 2.6 + 8.)) * 5.
                 + cresta(ruido(d2 * vec2(4.5, .8) + 21. + uSemilla), 16.) * smoothstep(.5, .72, ruido(p * 2.2 + 40.)) * 4.;
    // la carta, que se marca por dentro
    float marca = (1. - smoothstep(-.012, .010, redondo(p - vec2(.5, .8), vec2(.435, .665), .04))) * 5.;
    float cuerpo = pl * 11. + suave + doblez + marca + emb;
    return mix(cuerpo, estrias + 6., enCierre);
  }
  // (la altura, en 16 bits repartidos en dos canales: de −10 a 90)
  void main(){ float h = clamp((altura(vUV) + 10.) / 100., 0., .99999) * 255.; oC = vec4(floor(h) / 255., fract(h), 0., 1.); }`;
  // y de la altura, la normal y lo hundido que está cada punto
  const FS3 = `#version 300 es
  precision highp float; precision highp int; in vec2 vUV; out vec4 oC; uniform sampler2D uAlto;
  float h(ivec2 p){ vec2 q = texelFetch(uAlto, clamp(p, ivec2(0), ivec2(${TW - 1}, ${TH - 1})), 0).rg; return (q.x * 255. + q.y) / 255. * 100.; }
  void main(){
    ivec2 p = ivec2(gl_FragCoord.xy);
    vec2 n = -vec2(h(p + ivec2(1, 0)) - h(p - ivec2(1, 0)), h(p - ivec2(0, 1)) - h(p + ivec2(0, 1))) / (2000. / ${TW}.);
    float lejos = (h(p + ivec2(12, 0)) + h(p - ivec2(12, 0)) + h(p + ivec2(0, 12)) + h(p - ivec2(0, 12))) * .25;
    oC = vec4(clamp(n, -1., 1.) * .5 + .5, clamp(.8 + (h(p) - lejos) * .11, 0., 1.), 1.);
  }`;

  const respira = () => new Promise((ok) => setTimeout(ok, 0));   // (suelta el hilo: que se dibuje lo que esté esperando)
  function lanza(gl, vs, fs) {   // (se pide todo sin preguntar nada: preguntar obliga a esperar a que acabe de compilar)
    const p = gl.createProgram();
    for (const [t, s] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) { const sh = gl.createShader(t); gl.shaderSource(sh, s.trim()); gl.compileShader(sh); gl.attachShader(p, sh); p['s' + t] = sh; }
    gl.linkProgram(p);
    return p;
  }
  function recoge(gl, p) {
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('sobre3d: ' + (gl.getProgramInfoLog(p) || '') + ' ' + (gl.getShaderInfoLog(p['s' + gl.VERTEX_SHADER]) || '') + ' ' + (gl.getShaderInfoLog(p['s' + gl.FRAGMENT_SHADER]) || ''));
    const u = {}, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) { const a = gl.getActiveUniform(p, i); u[a.name] = gl.getUniformLocation(p, a.name); }
    return { p, u };
  }

  // La base: el lienzo, su WebGL y los sombreadores. Se puede pedir por adelantado; si en un minuto nadie la usa, se suelta sola
  // (los contextos son limitados: no se deja ninguno vivo)
  let base = null, caduca = 0;
  const soltarGL = (gl) => { if (gl._suelta) gl._suelta.loseContext(); };
  function preparar() {
    clearTimeout(caduca); caduca = setTimeout(() => { const b = base; base = null; if (b) b.then((q) => soltarGL(q.gl), () => {}); }, 60000);
    if (base) return base;
    const b = (async () => {
      const cv = document.createElement('canvas');
      const gl = cv.getContext('webgl2', { alpha: true, antialias: true, premultipliedAlpha: true, depth: true, powerPreference: 'high-performance' });
      if (!gl) throw new Error('sobre3d: sin WebGL2');
      gl._suelta = gl.getExtension('WEBGL_lose_context');   // (ya pedida: hacerlo al acabar costaba un tirón justo cuando sale la carta)
      try {
        const par = gl.getExtension('KHR_parallel_shader_compile'), ps = [];
        for (const [v, f] of [[VS, FS], [VS2, FS2], [VS2, FS3]]) { ps.push(lanza(gl, v, f)); await respira(); }
        if (par) for (let i = 0; i < 400 && !gl.isContextLost() && ps.some((p) => !gl.getProgramParameter(p, par.COMPLETION_STATUS_KHR)); i++) await new Promise((ok) => setTimeout(ok, 16));
        const r = []; for (const p of ps) { r.push(recoge(gl, p)); await respira(); }
        return { cv, gl, P: r[0], Q: r[1], Q3: r[2] };
      } catch (e) { soltarGL(gl); throw e; }
    })();
    base = b; b.catch(() => { if (base === b) base = null; });
    return b;
  }

  // la nitidez que aguanta este móvil: se aprende con el primer sobre y se recuerda (y en cada uno se le da otra oportunidad)
  const NIT = 'pintamapa_sobre_nitidez';
  let nitidez = (() => { try { return Math.max(0.5, Math.min(1, (parseFloat(localStorage.getItem(NIT)) || 1) * 1.08)); } catch (e) { return 1; } })();

  // arte: { tinta, capa, dorso } (lienzos 2D) · W, H: tamaño del sobre en píxeles CSS. Devuelve el motor, con su lienzo en «cv»
  async function crear(arte, W, H) {
    const { cv, gl, P, Q, Q3 } = await preparar();
    base = null; clearTimeout(caduca);   // (ya es de este sobre)
    const soltar = () => soltarGL(gl);
    try {
      const malla = (nx, ny, v0, v1) => {
        const pts = [], idx = [];
        for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) pts.push(i / nx, v0 + (v1 - v0) * j / ny);
        for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { const a = j * (nx + 1) + i, b = a + nx + 1; idx.push(a, b, a + 1, a + 1, b, b + 1); }
        const vao = gl.createVertexArray(); gl.bindVertexArray(vao);
        gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(pts), gl.STATIC_DRAW);
        gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(idx), gl.STATIC_DRAW);
        return { vao, n: idx.length };
      };
      const M = { cuerpo: malla(48, 72, V.rasga - 0.01, 1), tira: malla(96, 12, 0, V.rasga + 0.01), fondo: malla(32, 48, V.rasga - 0.01, V.pie + 0.01), plano: malla(1, 1, 0, 1) };
      const aniso = gl.getExtension('EXT_texture_filter_anisotropic');
      const textura = (uni, src, w, h) => {
        const t = gl.createTexture(); gl.activeTexture(gl.TEXTURE0 + uni); gl.bindTexture(gl.TEXTURE_2D, t);
        if (src) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, src); else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        if (aniso) gl.texParameterf(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT, 4);
        gl.generateMipmap(gl.TEXTURE_2D);
        return t;
      };
      const tTinta = textura(0, arte.tinta); await respira();
      const tCapa = textura(1, arte.capa); await respira();
      textura(3, arte.dorso); await respira();
      let tRel = textura(2, null, TW, TH), tOtro = null;
      const tAlto = textura(4, null, TW, TH), fb = gl.createFramebuffer(), semilla = Math.random() * 40;   // (cada sobre, arrugado a su manera)
      // el relieve, por franjas (8 y 2): de una vez, un móvil lento se quedaba parado. Se hace en una textura aparte y se cambia al final
      const franja = (Q_, dest, y0, y1) => {
        gl.bindFramebuffer(gl.FRAMEBUFFER, fb); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, dest, 0);
        gl.viewport(0, 0, TW, TH); gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND); gl.enable(gl.SCISSOR_TEST); gl.scissor(0, y0, TW, y1 - y0);
        gl.useProgram(Q_.p); if (Q_ === Q) { gl.uniform1i(Q.u.uCapa, 1); gl.uniform1f(Q.u.uSemilla, semilla); } else gl.uniform1i(Q3.u.uAlto, 4);
        gl.bindVertexArray(M.plano.vao); gl.drawElements(gl.TRIANGLES, M.plano.n, gl.UNSIGNED_SHORT, 0);
        gl.disable(gl.SCISSOR_TEST); gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.flush();
      };
      const relieve = async () => {
        for (const [q, d, n] of [[Q, tAlto, 8], [Q3, tOtro || tRel, 2]]) for (let i = 0; i < n; i++) { if (gl.isContextLost()) return; franja(q, d, Math.round(TH * i / n), Math.round(TH * (i + 1) / n)); await respira(); }
        gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, tOtro || tRel); gl.generateMipmap(gl.TEXTURE_2D);
        if (tOtro) { gl.deleteTexture(tRel); tRel = tOtro; tOtro = null; }
      };
      await relieve();
      let pw = 0, ph = 0;
      const u = P.u;
      // un fotograma. e = { p, dir, abre, alza, luz:[x,y], t, resplandor:[r,g,b], brillo, sobre, tira, carta, cartaTam:[w,h], sal, liso } (posturas con «postura»)
      function pinta(e) {
        const cw = cv.clientWidth || innerWidth, ch = cv.clientHeight || innerHeight, dpr = Math.max(1, Math.min(2, window.devicePixelRatio || 1) * nitidez);
        const w = Math.round(cw * dpr), h = Math.round(ch * dpr);
        if (w !== pw || h !== ph) { cv.width = pw = w; cv.height = ph = h; }
        gl.viewport(0, 0, w, h); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        gl.useProgram(P.p);
        gl.uniform1i(u.uTinta, 0); gl.uniform1i(u.uCapa, 1); gl.uniform1i(u.uRelieve, 2); gl.uniform1i(u.uDorso, 3);
        gl.uniform2f(u.uPant, cw, ch); gl.uniform1f(u.uP, e.p * 1.02); gl.uniform1f(u.uDir, e.dir || 1); gl.uniform1f(u.uAbre, e.abre || 0); gl.uniform1f(u.uAlza, e.alza == null ? 0.32 : e.alza);
        gl.uniform2f(u.uLuz, e.luz[0], e.luz[1]); gl.uniform1f(u.uT, e.t || 0); gl.uniform3fv(u.uResplandor, e.resplandor); gl.uniform1f(u.uSal, e.sal || 0); gl.uniform1f(u.uLiso, e.liso || 0); gl.uniform1f(u.uBoca, e.boca || 0);
        const pieza = (n, m, mat, tw, th, brillo) => {
          gl.uniform1i(u.uPieza, n); gl.uniformMatrix4fv(u.uM, false, mat); gl.uniform2f(u.uTam, tw, th); gl.uniform1f(u.uBrillo, brillo);
          gl.bindVertexArray(m.vao); gl.drawElements(gl.TRIANGLES, m.n, gl.UNSIGNED_SHORT, 0);
        };
        const b = e.brillo == null ? 1 : e.brillo;
        if (e.sobre) {
          const s = e.sobre;
          gl.depthMask(false);
          pieza(4, M.plano, mul(mover(8, -20, -70), postura(s)), W, H, b * (e.sombra == null ? 1 : e.sombra));
          gl.depthMask(true);
          const mat = postura(s);
          pieza(2, M.fondo, mat, W, H, b);
          if (e.carta) pieza(3, M.plano, postura(e.carta), e.cartaTam[0], e.cartaTam[1], 1);
          pieza(0, M.cuerpo, mat, W, H, b);
          if (e.tira) pieza(1, M.tira, e.tira === true ? mat : mul(e.tira, mat), W, H, e.tiraBrillo == null ? 1 : e.tiraBrillo);
        } else if (e.carta) pieza(3, M.plano, postura(e.carta), e.cartaTam[0], e.cartaTam[1], 1);
      }
      const otraVez = (t, uni, src) => { gl.activeTexture(gl.TEXTURE0 + uni); gl.bindTexture(gl.TEXTURE_2D, t); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, src); gl.generateMipmap(gl.TEXTURE_2D); };
      // espera (sin parar la app) a que la tarjeta gráfica acabe lo que tiene pedido
      const alDia = async () => { const f = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0); gl.flush(); for (let i = 0; i < 60 && f && !gl.isContextLost(); i++) { await new Promise((ok) => setTimeout(ok, 16)); if (gl.getSyncParameter(f, gl.SYNC_STATUS) === gl.SIGNALED) break; } if (f) gl.deleteSync(f); };
      return { cv, pinta, soltar, alDia,
        aligera: () => { nitidez = Math.max(0.5, nitidez * 0.82); try { localStorage.setItem(NIT, nitidez.toFixed(2)); } catch (e) { /* sin memoria: se aprende en cada sobre */ } },
        renovar: async (h) => { otraVez(tTinta, 0, h.tinta); await respira(); otraVez(tCapa, 1, h.capa); await respira(); tOtro = textura(2, null, TW, TH); gl.bindTexture(gl.TEXTURE_2D, tRel); await relieve(); } };
    } catch (e) { soltar(); throw e; }
  }
  return { crear, preparar, V, TW, TH, mul, mover, girarX, girarY, girarZ };
})();
