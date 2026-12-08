/* =====================================================================================
   LÓGICA DE LA APP. Todo es automático: al abrirse con el enlace del QR de un cartel,
   calcula la salida más cercana y la va diciendo en voz alta, con el monito caminando.
   Los únicos botones son los de llamar al 911.
   (El mapa está en plantel.js y las rutas se calculan en motor.js.)
   ===================================================================================== */
(function () {
  'use strict';
  var P = PLANTEL, G = Motor.construir(P);
  var $ = function (id) { return document.getElementById(id); };
  var nativo = !!window.AndroidVoz;          // dentro de la app Android: voz y vibración del propio teléfono

  /* Ajustes fijos (sin botones). Letra grande, modo oscuro y animaciones se toman del propio teléfono. */
  var aj = { voz: true, lenta: false, vibrar: true };
  var VEL = 1.1;                             // metros por segundo que se suponen al caminar (solo si el teléfono no cuenta pasos)

  var S = { buscando: false, porGps: false, plan: null, idx: 0, d: 0, sim: false, detector: null, wake: null, ver: null, px: null, cam: null,
            sensorVivo: false, t0: 0, tAviso: 0, tUlt: 0, demo: false,
            rumbo: null, tRumbo: 0, votos: [], buenos: 0, mal: false, deuda: 0, tMal: 0 };
  var reducir = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* ---------- Voz ---------- */
  function elegirVoz() {
    if (!window.speechSynthesis) return null;
    var v = speechSynthesis.getVoices() || [];
    return v.filter(function (x) { return /^es[-_]MX/i.test(x.lang); })[0] || v.filter(function (x) { return /^es/i.test(x.lang); })[0] || null;
  }
  function hablar(texto) {
    if (!aj.voz) return;
    S.ultTexto = texto; S.tAviso = Date.now();
    try {
      if (nativo) { window.AndroidVoz.hablar(texto, !!aj.lenta); return; }
      if (!window.speechSynthesis || !window.SpeechSynthesisUtterance) return;
      speechSynthesis.cancel();
      var u = new SpeechSynthesisUtterance(texto);
      u.lang = 'es-MX'; u.rate = aj.lenta ? 0.75 : 1; u.pitch = 1; u.volume = 1;
      var v = elegirVoz(); if (v) u.voice = v;
      speechSynthesis.speak(u);
    } catch (e) {}
  }
  /* ---------- Vibración (cada indicación tiene su patrón) ---------- */
  var PATRON = { izq: [0, 110, 90, 110], der: [0, 450], recto: [0, 150], vuelta: [0, 110, 70, 110, 70, 110, 70, 110], escalera: [0, 500, 120, 120], llegada: [0, 200, 100, 200, 100, 200] };
  function vibrar(tipo) {
    if (!aj.vibrar) return;
    var pat = PATRON[tipo] || [0, 150];
    try {
      if (nativo) window.AndroidVoz.vibrar(JSON.stringify(pat));
      else if (navigator.vibrate) navigator.vibrate(pat.slice(1));
    } catch (e) {}
  }

  /* ---------- Iconos grandes (flechas) para quien no oye ---------- */
  var ICONOS = {
    recto: '<path d="M50 88V18M24 44L50 18L76 44"/>',
    der: '<path d="M28 88V56Q28 34 50 34H76M58 14L78 34L58 54"/>',
    izq: '<path d="M72 88V56Q72 34 50 34H24M42 14L22 34L42 54"/>',
    vuelta: '<path d="M72 88V36A22 22 0 0 0 28 36V66M13 52L28 70L43 52"/>',
    escalera: '<path d="M12 84H34V62H56V40H78V18H92"/>',
    rampa: '<path d="M10 84L90 30V84Z"/>',
    llegada: '<path d="M18 54L42 78L84 24"/>'
  };
  function icono(paso) {
    var t = paso.tipo === 'rampa' ? 'rampa' : (paso.tipo === 'escalera' ? 'escalera' : (paso.haptica === 'recto' || !ICONOS[paso.haptica] ? 'recto' : paso.haptica));
    $('icono').innerHTML = ICONOS[t];
  }

  /* ---------- Vistas ---------- */
  function ver(v) { $('inicio').hidden = v !== 'inicio'; $('nav').hidden = v !== 'nav'; S.ver = v; }

  /* ---------- Anunciar una indicación (voz + pantalla + vibración) ---------- */
  function mostrarPaso(i) {
    var p = S.plan.pasos[i];
    $('titulo').textContent = p.titulo; $('detalle').textContent = p.detalle; icono(p);
    return p;
  }
  function anunciar(i, prefijo) {
    var p = mostrarPaso(i);
    hablar(((prefijo ? prefijo.trim() + ' ' : '') + p.texto).replace(/\s+/g, ' '));
    vibrar(p.haptica);
  }
  function introduccion() {
    var pl = S.plan, dst = pl.destino;
    var t = P.precaucion + ' ';
    if (S.porGps) t += 'Su ubicación se detectó con el GPS. ';
    if (dst.tipo === 'refugio') t += 'No hay una salida sin escaleras cerca. Vaya al área de resguardo. ';
    else t += 'La salida más cercana es ' + dst.nombre + ', a ' + Math.round(pl.total) + ' metros. ';
    return t;
  }

  /* ---------- Iniciar o corregir la ruta desde un cartel ---------- */
  function iniciar(id, opc) {
    var o2 = { sinEscaleras: false }; if (opc) for (var k0 in opc) o2[k0] = opc[k0];
    var plan = Motor.planear(G, id, o2);
    if (plan.error) {
      var t = plan.error + ' Llame al ' + P.telefono + ' o pida ayuda a una persona cercana.';
      $('msgInicio').textContent = t; ver('inicio'); hablar(t); return;
    }
    S.plan = plan; S.idx = 0; S.d = 0; S.dMax = 0; S.fuera = 0; S.atras = 0; S.px = null; S.cam = null; S.t0 = Date.now(); S.tUlt = Date.now(); reiniciarRumbo();
    ver('nav');
    S.detector = Motor.detectorPasos();
    activarSensor(); pedirPantalla();
    anunciar(0, introduccion());
    actualizar(true);
  }
  function alEscanear(id) {
    if (!S.plan || S.ver !== 'nav') { iniciar(id); return; }
    var r = Motor.reencaminar(G, S.plan, id, S.d, { sinEscaleras: false });
    if (r.tipo === 'misma') {
      S.d = r.d; S.idx = Motor.pasoEn(S.plan, S.d); reiniciarRumbo();
      anunciar(S.idx, 'Cartel confirmado. Va por buen camino.');
      actualizar();
    } else if (r.plan && !r.plan.error) {
      S.plan = r.plan; S.idx = 0; S.d = 0; S.dMax = 0; S.fuera = 0; S.atras = 0; S.px = null; S.cam = null; S.t0 = Date.now(); reiniciarRumbo();
      anunciar(0, 'Cartel nuevo. Recalculando la ruta. ' + introduccion());
      actualizar(true);
    } else { iniciar(id); }
  }


  /* ---------- Cámara para escanear el QR (solo en la pantalla de inicio, sin ruta) ---------- */
  var esc = { stream: null, timer: null, vivo: false };
  function cerrarCamara() {
    esc.vivo = false; clearTimeout(esc.timer);
    if (esc.stream) { esc.stream.getTracks().forEach(function (t) { t.stop(); }); esc.stream = null; }
    $('escaner').hidden = true;
  }
  function abrirCamara() {
    var md = navigator.mediaDevices;
    if (!md || !md.getUserMedia || typeof jsQR !== 'function') { $('msgInicio').textContent = 'Este teléfono no deja abrir la cámara aquí. Use la cámara normal del celular para escanear el cartel.'; return; }
    $('escMsg').textContent = 'Apunte la cámara al código QR del cartel.';
    $('escaner').hidden = false; esc.vivo = true;
    md.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false }).then(function (st) {
      if (!esc.vivo) { st.getTracks().forEach(function (t) { t.stop(); }); return; }
      esc.stream = st; var v = $('video'); v.srcObject = st; v.play();
      hablar('Cámara abierta. Apunte al código QR del cartel.');
      var cv = document.createElement('canvas'), cx = cv.getContext('2d', { willReadFrequently: true });
      (function leer() {
        if (!esc.vivo) return;
        if (v.videoWidth > 0) {
          var w = Math.min(560, v.videoWidth), hh = Math.round(w * v.videoHeight / v.videoWidth);
          cv.width = w; cv.height = hh; cx.drawImage(v, 0, 0, w, hh);
          var r = null; try { r = jsQR(cx.getImageData(0, 0, w, hh).data, w, hh, { inversionAttempts: 'attemptBoth' }); } catch (e) {}
          if (r && r.data) {
            var id = idDeCodigo(r.data);
            if (id) { cerrarCamara(); S.buscando = false; S.porGps = false; iniciar(id); return; }
            $('escMsg').textContent = 'Ese código no es de un cartel de evacuación. Pruebe con otro.';
          }
        }
        esc.timer = setTimeout(leer, 120);
      })();
    }, function () {
      cerrarCamara();
      var t = 'No se pudo abrir la cámara. Revise que la app tenga permiso de cámara, o use la cámara normal del celular.';
      $('msgInicio').textContent = t; hablar(t);
    });
  }
  $('btnCam').addEventListener('click', abrirCamara);
  $('escCerrar').addEventListener('click', cerrarCamara);


  /* ---------- QR universal: sin cartel, la app busca dónde está la persona con el GPS ---------- */
  function distASegmento(x, y, A, B) {
    var vx = B.x - A.x, vy = B.y - A.y, L2 = vx * vx + vy * vy, t = L2 > 0 ? Math.max(0, Math.min(1, ((x - A.x) * vx + (y - A.y) * vy) / L2)) : 0;
    return Math.hypot(x - (A.x + t * vx), y - (A.y + t * vy));
  }
  function buscarUbicacion() {
    S.buscando = true; S.tBusca = Date.now();
    var t = P.gps ? 'Buscando su ubicación con el GPS. Quédese donde hay cielo abierto, sin moverse, unos segundos.' : 'Escanee el código QR de un cartel de evacuación. La app le dirá en voz alta cómo llegar a la salida más cercana.';
    $('msgInicio').textContent = t; ver('inicio'); hablar(t);
    clearTimeout(S.tEspera);
    if (P.gps) S.tEspera = setTimeout(function () {
      if (!S.buscando) return;
      var u = 'No se pudo encontrar su ubicación. Salga a un lugar abierto o toque el botón de la cámara y escanee un cartel.';
      $('msgInicio').textContent = u; hablar(u);
    }, 25000);
  }
  function ubicarPorGps(m) {
    var mejor = null, md = 1e9;
    P.aristas.forEach(function (e) {
      var d = distASegmento(m.x, m.y, P.nodos[e.a], P.nodos[e.b]);
      if (d < md) { md = d; mejor = e; }
    });
    if (!mejor || md > 45) {
      var u = 'Parece que no está dentro del plantel. Acérquese a un pasillo o escanee un cartel.';
      if ($('msgInicio').textContent !== u) { $('msgInicio').textContent = u; hablar(u); }
      return;
    }
    var opc = { sinEscaleras: false, previo: 'Con el teléfono apuntando al frente' };
    if (S.rumbo !== null && Date.now() - S.tRumbo < 5000) opc.mira = (S.rumbo - (P.norte_foto || 0) + 360) % 360;
    var mejorPlan = null, mejorCosto = 1e9;
    [mejor.a, mejor.b].forEach(function (id) {
      var n = P.nodos[id], pl = Motor.planear(G, id, opc);
      if (pl.error) return;
      var costo = pl.total + Math.hypot(m.x - n.x, m.y - n.y);
      if (costo < mejorCosto) { mejorCosto = costo; mejorPlan = id; }
    });
    if (!mejorPlan) return;
    S.buscando = false; clearTimeout(S.tEspera); S.porGps = true;
    iniciar(mejorPlan, opc);
  }

  /* ---------- Avance automático ---------- */
  function irA(d) {
    if (!S.plan) return;
    var antes = S.d;
    S.d = Math.max(0, Math.min(S.plan.total, d));
    if (S.d > antes + 1e-6) S.tUlt = Date.now();
    S.dMax = Math.max(S.dMax, S.d);
    var i = Motor.pasoEn(S.plan, S.d);
    if (i > S.idx) { S.idx = i; anunciar(i); }
    actualizar();
  }
  /* Cada medio segundo: repite la indicación si la persona lleva rato sin avanzar.
     Solo en modo demostración (?demo=1) el monito camina solo por reloj; en uso real SOLO avanza con los pasos de la persona. */
  var tAnt = Date.now();
  setInterval(function () {
    var ahora = Date.now(), dt = (ahora - tAnt) / 1000; tAnt = ahora;
    if (!S.plan || S.ver !== 'nav') return;
    var llego = S.d >= S.plan.total - 1e-6;
    S.sim = S.demo && !llego;
    if (S.demo && !llego) irA(S.d + VEL * dt);
    else if (!llego && ahora - S.tAviso > 25000 && ahora - S.tUlt > 25000) anunciar(S.idx);
  }, 500);


  /* ---------- ¿Va en el camino correcto? (brújula del teléfono) ----------
     El teléfono manda hacia dónde apunta (grados desde el norte). Se compara con hacia dónde debería caminar en ese tramo.
     Si en 4 de los últimos 5 pasos va en dirección casi contraria, avisa y deja de avanzar al monito
     (esos pasos se apuntan como "deuda" y se descuentan cuando la persona regresa). */
  function reiniciarRumbo() { S.votos = []; S.buenos = 0; S.mal = false; S.deuda = 0; }
  window.__brujula = function (grados) { S.rumbo = grados; S.tRumbo = Date.now(); };
  function darPaso() {
    var ahora = Date.now();
    if (S.rumbo !== null && ahora - S.tRumbo < 3000 && S.plan) {
      var pos = Motor.posEn(S.plan, S.d), cerca = false;
      S.plan.puntos.forEach(function (q) { if (Math.abs(q.d - S.d) < 1.5) cerca = true; });   // a menos de 1.5 m de una esquina no se juzga
      if (pos.tipo === 'pasillo' && !cerca) {
        var rf = (S.rumbo - (P.norte_foto || 0) + 360) % 360, err = Math.abs(Motor.dif(rf, pos.ang));
        S.votos.push(err > 110 ? 1 : 0); if (S.votos.length > 5) S.votos.shift();
        S.buenos = err < 60 ? S.buenos + 1 : 0;
        if (!S.mal && S.votos.length >= 5 && S.votos.reduce(function (a, b) { return a + b; }, 0) >= 4) {
          S.mal = true; S.tMal = 0;
        }
        if (S.mal && S.buenos >= 3) {
          S.mal = false; S.votos = [];
          hablar('Muy bien. Va en la dirección correcta. Siga adelante.'); vibrar('recto');
        }
      }
    }
    if (S.mal) {
      S.deuda++;
      if (ahora - S.tMal > 8000) { S.tMal = ahora; hablar('Va en dirección contraria. Dé media vuelta.'); vibrar('vuelta'); mostrarAlerta(true); }
      return;
    }
    if (S.deuda > 0) { S.deuda--; return; }
    mostrarAlerta(false);
    irA(S.d + P.paso_m);
  }
  function mostrarAlerta(si) {
    var b = $('banner'); b.classList.toggle('alerta', si);
    if (si) { $('titulo').textContent = 'Dé media vuelta'; $('detalle').textContent = 'Va en dirección contraria a la salida'; $('icono').innerHTML = ICONOS.vuelta; }
    else if (S.plan) mostrarPaso(S.idx);
  }

  /* ---------- Contar pasos con el sensor de movimiento ---------- */
  var sensorOk = false;
  function nuevoDato(x, y, z, t) {
    S.sensorVivo = true;
    if (!S.plan || S.ver !== 'nav' || S.demo || !S.detector) return;
    if (S.detector(x || 0, y || 0, z || 0, t || Date.now())) darPaso();
  }
  /* Dentro de la app Android, el propio teléfono manda el acelerómetro (el navegador interno no lo deja pasar) */
  window.__acc = function (x, y, z, t) { nuevoDato(x, y, z, t); };
  function activarSensor() {
    if (nativo || sensorOk || !window.DeviceMotionEvent) return;
    function poner() { sensorOk = true; window.addEventListener('devicemotion', alMover); }
    try {
      if (typeof DeviceMotionEvent.requestPermission === 'function') {
        DeviceMotionEvent.requestPermission().then(function (r) { if (r !== 'denied') poner(); }, function () { poner(); });
      } else poner();
    } catch (e) {}
  }
  function alMover(e) {
    var a = e.accelerationIncludingGravity; if (!a || (a.x == null && a.y == null && a.z == null)) return;
    nuevoDato(a.x, a.y, a.z, e.timeStamp);
  }

  /* ---------- Ubicación en tiempo real (GPS) ---------- */
  function gpsActivo() { return !!P.gps && (Date.now() - S.gpsT) < 6000 && S.gpsAcc <= 25; }
  /* punto de la ruta más cercano a (x, y): devuelve a cuántos metros está de la ruta y cuánto lleva recorrido ahí */
  function proyectar(x, y) {
    var pts = S.plan.puntos, mejor = { dist: 1e9, d: 0 };
    for (var i = 1; i < pts.length; i++) {
      var A = pts[i - 1], B = pts[i], vx = B.x - A.x, vy = B.y - A.y, L2 = vx * vx + vy * vy;
      var t = L2 > 0 ? Math.max(0, Math.min(1, ((x - A.x) * vx + (y - A.y) * vy) / L2)) : 0;
      var qx = A.x + t * vx, qy = A.y + t * vy, dist = Math.hypot(x - qx, y - qy);
      if (dist < mejor.dist) mejor = { dist: dist, d: A.d + t * (B.d - A.d) };
    }
    return mejor;
  }
  function nodoMasCercano(x, y) {
    var mejor = null, md = 1e9;
    Object.keys(P.nodos).forEach(function (id) { var n = P.nodos[id], d = Math.hypot(n.x - x, n.y - y); if (d < md) { md = d; mejor = id; } });
    return mejor;
  }
  function avisoContrario() {
    var ahora = Date.now(); if (ahora - S.tDir < 15000) return;
    S.tDir = ahora;
    $('titulo').textContent = 'Dé media vuelta'; $('detalle').textContent = 'Va en dirección contraria a la salida'; icono({ tipo: 'avanzar', haptica: 'vuelta' });
    hablar('Va en dirección contraria. Dé media vuelta.'); vibrar('vuelta');
  }
  function recalcular(m) {
    var ahora = Date.now(); if (ahora - S.tRec < 10000) return;
    S.tRec = ahora;
    var id = nodoMasCercano(m.x, m.y), plan = id && Motor.planear(G, id, { sinEscaleras: false });
    if (!plan || plan.error) return;
    S.plan = plan; S.idx = 0; S.d = 0; S.dMax = 0; S.fuera = 0; S.atras = 0; S.px = null;
    anunciar(0, 'Se salió de la ruta. Calculando una nueva. ' + introduccion());
    actualizar(true);
  }
  /* Llega una lectura del GPS (la manda la app Android, o el navegador). */
  window.__gps = function (lat, lon, acc) {
    if (P.gps && S.buscando && !S.plan && acc <= 20) { var m0 = P.gps.aMetros(lat, lon); S.gpsT = Date.now(); S.gpsAcc = acc; S.gpsXY = m0; ubicarPorGps(m0); return; }
    if (!P.gps || !S.plan || S.ver !== 'nav' || S.demo || !(acc <= 15)) return;      // dentro de un edificio el GPS falla: se ignora y se usan los pasos
    var m = P.gps.aMetros(lat, lon);
    S.gpsT = Date.now(); S.gpsAcc = acc;
    S.gpsXY = S.gpsXY ? { x: S.gpsXY.x * 0.3 + m.x * 0.7, y: S.gpsXY.y * 0.3 + m.y * 0.7 } : m;     // suaviza los saltos del GPS
    var q = S.gpsXY, dest = P.nodos[S.plan.destino.id];
    if (Math.hypot(q.x - dest.x, q.y - dest.y) <= Math.max(6, acc)) { S.fuera = 0; irA(S.plan.total); return; }
    var pr = proyectar(q.x, q.y), tol = Math.max(14, 1.5 * acc);
    if (pr.dist <= tol) {
      S.fuera = 0;
      /* Los pasos mueven al monito entre lecturas del GPS; el GPS lo corrige: si va atrasado lo alcanza y si se adelantó o la persona se regresó, lo jala de vuelta */
      if (pr.d > S.d + 0.8) irA(pr.d);
      else if (pr.d < S.d - 2) irA(S.d + (pr.d - S.d) * 0.6);
      if (pr.d >= S.dMax - 3) S.atras = 0;
      else if (pr.d < S.dMax - 12 && ++S.atras >= 3) avisoContrario();
    } else if (++S.fuera >= 5) recalcular(q);
  };
  if (!nativo && navigator.geolocation && P.gps) {
    try { navigator.geolocation.watchPosition(function (p) { window.__gps(p.coords.latitude, p.coords.longitude, p.coords.accuracy); }, function () {}, { enableHighAccuracy: true, maximumAge: 0 }); } catch (e) {}
  }
  function pedirPantalla() {
    try { if (navigator.wakeLock && !S.wake) navigator.wakeLock.request('screen').then(function (w) { S.wake = w; w.addEventListener('release', function () { S.wake = null; }); }).catch(function () {}); } catch (e) {}
  }

  /* ---------- Qué cartel dice el enlace ---------- */
  function idDeCodigo(texto) {
    var t = String(texto || '').trim(), id = null, m;
    function dec(x) { try { return decodeURIComponent(x); } catch (e) { return x; } }
    if ((m = t.match(/^cbtis188:(?:\/\/cartel\/|\/\/)?([^?#\s]+)/i))) id = dec(m[1]);
    else if ((m = t.match(/[?&](?:c|p)=([^&#]+)/))) id = dec(m[1]);
    else if ((m = t.match(/#([^#]+)$/))) id = dec(m[1]);
    else id = t;
    id = (id || '').trim();
    return (P.nodos[id] && P.nodos[id].tipo === 'cartel') ? id : null;
  }

  /* ---------- Croquis: foto aérea + ruta + monito caminando ---------- */
  var E = P.escala || 0.1;                       // metros por pixel de la foto
  var _col = null, _colT = 0;
  function colores() {
    var ahora = Date.now(); if (_col && ahora - _colT < 1000) return _col; _colT = ahora; return (_col = coloresLeer());
  }
  function coloresLeer() {
    var cs = getComputedStyle(document.documentElement), f = function (n) { return cs.getPropertyValue(n).trim(); };
    return { texto: f('--texto'), ruta: f('--ruta'), salida: f('--salida'), persona: f('--persona'), fondo: f('--tarjeta'), acento: f('--acento'), sobre: f('--sobre-acento'), foco: f('--foco'), mapa: f('--mapa'), pasillo: f('--pasillo'), pborde: f('--pasillo-borde'), edif: f('--edif'), eborde: f('--edif-borde'), techada: f('--techada'), verde: f('--verde-z'), calle: f('--calle-z'), est: f('--est-z'), alterna: f('--alterna') };
  }
  /* texto con borde para que se lea sobre la foto */
  function rotulo(c, t, x, y, K, fuente) {
    c.font = fuente; c.lineWidth = 5; c.strokeStyle = K.fondo; c.strokeText(t, x, y); c.fillStyle = K.texto; c.fillText(t, x, y);
  }
  /* El monito visto desde arriba: hombros, cabeza y dos pies que se turnan al caminar. Mira hacia "arriba" (se gira antes). */
  function monito(c, K, fase, caminando) {
    var sw = caminando ? Math.sin(fase) : 0;
    c.fillStyle = K.fondo; c.beginPath(); c.arc(0, 0, 24, 0, 7); c.fill();                  // halo para que destaque sobre la foto
    c.fillStyle = K.persona;
    c.beginPath(); c.ellipse(-6, 10 - sw * 6, 4.5, 7, 0, 0, 7); c.fill();                      // pie izquierdo
    c.beginPath(); c.ellipse(6, 10 + sw * 6, 4.5, 7, 0, 0, 7); c.fill();                       // pie derecho
    c.beginPath(); c.ellipse(0, 0, 14, 7, 0, 0, 7); c.fill();                                  // hombros
    c.fillStyle = K.fondo; c.beginPath(); c.arc(0, -1, 8, 0, 7); c.fill();
    c.fillStyle = K.persona; c.beginPath(); c.arc(0, -1, 6.5, 0, 7); c.fill();                 // cabeza
    c.beginPath(); c.moveTo(0, -36); c.lineTo(8, -26); c.lineTo(-8, -26); c.closePath(); c.fill(); // flecha: hacia dónde va
  }

  /* ---------- Croquis amigable: fondo con zonas, edificios con nombre y pasillos ---------- */
  function rrect(c, x, y, w, h, r) {
    c.beginPath(); c.moveTo(x + r, y); c.arcTo(x + w, y, x + w, y + h, r); c.arcTo(x + w, y + h, x, y + h, r); c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r); c.closePath();
  }
  function fondoCroquis(c, X, Y, s, K, W, H) {
    c.fillStyle = K.mapa; c.fillRect(0, 0, W, H);
    var fs = Math.max(10, Math.min(15, 30 * s)), k;
    c.textAlign = 'center'; c.textBaseline = 'middle';
    (P.zonas || []).forEach(function (z) {
      var col = z.tipo === 'verde' ? K.verde : z.tipo === 'calle' ? K.calle : K.est;
      c.fillStyle = col; rrect(c, X(z.x), Y(z.y), z.w * s, z.h * s, 6); c.fill();
      if (z.tipo === 'estacionamiento') { c.setLineDash([6, 5]); c.strokeStyle = K.eborde; c.lineWidth = 1.5; c.stroke(); c.setLineDash([]); }
      c.fillStyle = K.texto; c.globalAlpha = .75; c.font = '700 ' + fs + 'px system-ui,sans-serif';
      var cx = X(z.x + z.w / 2), cy = Y(z.y + z.h / 2);
      c.fillText((z.tipo === 'estacionamiento' ? '🅿 ' : '') + z.nombre, cx, cy); c.globalAlpha = 1;
    });
    /* pasillos (todos los que se pueden caminar) */
    c.lineCap = 'round'; c.lineJoin = 'round';
    var ar = P.aristas, ancho = Math.max(7, 30 * s);
    [[ancho + 4, K.pborde], [ancho, K.pasillo]].forEach(function (cfg) {
      c.lineWidth = cfg[0]; c.strokeStyle = cfg[1]; c.beginPath();
      ar.forEach(function (e) { var A = P.nodos[e.a], B = P.nodos[e.b]; c.moveTo(X(A.px), Y(A.py)); c.lineTo(X(B.px), Y(B.py)); });
      c.stroke();
    });
    /* edificios */
    (P.edificios || []).forEach(function (b) {
      var x = X(b.x), y = Y(b.y), w = b.w * s, h = b.h * s;
      c.fillStyle = b.tipo === 'techada' ? K.techada : K.edif; c.strokeStyle = K.eborde; c.lineWidth = 2.5;
      rrect(c, x, y, w, h, 5); c.fill(); c.stroke();
      if (b.tipo === 'techada') { c.save(); rrect(c, x, y, w, h, 5); c.clip(); c.strokeStyle = K.eborde; c.globalAlpha = .35; c.lineWidth = 1; for (k = -h; k < w; k += 12) { c.beginPath(); c.moveTo(x + k, y + h); c.lineTo(x + k + h, y); c.stroke(); } c.restore(); }
      var txt = b.nombre, vertical = h > w * 1.4 && h > 90 * (fs / 12);
      c.save(); c.translate(x + w / 2, y + h / 2); if (vertical) c.rotate(-Math.PI / 2);
      var lim = (vertical ? h : w) - 8; c.font = '800 ' + fs + 'px system-ui,sans-serif';
      if (c.measureText(txt).width > lim && b.corto) txt = b.corto;
      if (c.measureText(txt).width > lim) { c.font = '800 ' + Math.max(8, fs - 3) + 'px system-ui,sans-serif'; }
      c.lineWidth = 4; c.strokeStyle = b.tipo === 'techada' ? K.techada : K.edif; c.strokeText(txt, 0, 0); c.fillStyle = K.texto; c.fillText(txt, 0, 0);
      c.restore();
    });
  }
  /* rutas hacia las otras salidas (se calculan una vez por ruta) */
  function otrasRutas() {
    if (S.altPlan === S.plan) return S.alt;
    var res = [];
    Object.keys(P.nodos).forEach(function (id) {
      var n = P.nodos[id]; if (n.tipo !== 'salida' || id === S.plan.destino.id) return;
      var cam = Motor.caminoMasCorto(G, S.plan.origen, function (u) { return u === id; }, false);
      if (!cam || !cam.length) return;
      var pts = [cam[0].de]; cam.forEach(function (e) { pts.push(e.hacia); });
      res.push({ id: id, pts: pts });
    });
    S.altPlan = S.plan; S.alt = res; return res;
  }
  var fondoC = { cv: null, llave: '' };
  function dibujar() {
    var t = performance.now(); if (S.tDib && t - S.tDib < 33) { requestAnimationFrame(dibujar); return; } S.tDib = t;     // máximo ~30 cuadros por segundo
    var cv = $('croquis'); if (!S.plan || cv.offsetParent === null) return;
    var dpr = window.devicePixelRatio || 1, W = cv.clientWidth, H = cv.clientHeight;
    if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
    var c = cv.getContext('2d'); c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, W, H);
    var K = colores(), pos = Motor.posEn(S.plan, S.d), fw = P.pisos[0].w, fh = P.pisos[0].h;
    var px = pos.x / E, py = pos.y / E, dst = P.nodos[S.plan.destino.id], ex = dst.px, ey = dst.py;

    /* cámara: encuadra al monito y a la salida (y lo que queda de la ruta) */
    var x0 = Math.min(px, ex), x1 = Math.max(px, ex), y0 = Math.min(py, ey), y1 = Math.max(py, ey);
    S.plan.puntos.forEach(function (q) { if (q.d >= S.d) { x0 = Math.min(x0, q.x / E); x1 = Math.max(x1, q.x / E); y0 = Math.min(y0, q.y / E); y1 = Math.max(y1, q.y / E); } });
    var mg = 170, bw = Math.max(x1 - x0 + 2 * mg, 420), bh = Math.max(y1 - y0 + 2 * mg, 420);
    var tesc = Math.max(0.2, Math.min(W / bw, H / bh, 0.6)), tcx = (x0 + x1) / 2, tcy = (y0 + y1) / 2;
    var cam = S.cam;
    if (!cam || reducir) cam = S.cam = { s: tesc, x: tcx, y: tcy };
    cam.s += (tesc - cam.s) * 0.15; cam.x += (tcx - cam.x) * 0.15; cam.y += (tcy - cam.y) * 0.15;
    var X = function (u) { return W / 2 + (u - cam.x) * cam.s; }, Y = function (v) { return H / 2 + (v - cam.y) * cam.s; };
    var cambia = Math.abs(tesc - cam.s) > 0.002 || Math.abs(tcx - cam.x) > 0.6 || Math.abs(tcy - cam.y) > 0.6;

    /* croquis */
    var sq = Math.max(0.2, Math.round(cam.s * 25) / 25), llave = sq + '|' + dpr + '|' + K.mapa + K.edif + K.pasillo + K.texto;
    if (!fondoC.cv || fondoC.llave !== llave) {          // el fondo se dibuja una sola vez y se reutiliza (así la app no se traba)
      var px2 = Math.min(dpr, 2), cc = document.createElement('canvas'); cc.width = Math.ceil(fw * sq * px2); cc.height = Math.ceil(fh * sq * px2);
      var cx2 = cc.getContext('2d'); cx2.scale(px2, px2);
      fondoCroquis(cx2, function (u) { return u * sq; }, function (v) { return v * sq; }, sq, K, fw * sq, fh * sq);
      fondoC.cv = cc; fondoC.llave = llave;
    }
    c.fillStyle = K.mapa; c.fillRect(0, 0, W, H);
    c.drawImage(fondoC.cv, X(0), Y(0), fw * cam.s, fh * cam.s);
    /* rutas hacia las demás salidas: naranja, rayitas cortas y más delgadas que la ruta principal */
    c.lineCap = 'round'; c.lineJoin = 'round';
    otrasRutas().forEach(function (r) {
      c.beginPath(); r.pts.forEach(function (id, k) { var n = P.nodos[id]; if (k) c.lineTo(X(n.px), Y(n.py)); else c.moveTo(X(n.px), Y(n.py)); });
      c.setLineDash([]); c.lineWidth = 8; c.strokeStyle = K.fondo; c.stroke();
      c.setLineDash([5, 8]); c.lineWidth = 4; c.strokeStyle = K.alterna; c.stroke(); c.setLineDash([]);
    });

    /* ruta: lo que ya caminó (delgado, gris) y lo que falta (grueso, punteado, con flechitas) */
    var pts = S.plan.puntos, falta = [[px, py]], hecha = [pts[0]], i;
    for (i = 0; i < pts.length; i++) { if (pts[i].d > S.d + 1e-6) falta.push([pts[i].x / E, pts[i].y / E]); else hecha.push(pts[i]); }
    c.lineCap = 'round'; c.lineJoin = 'round';
    if (S.d > 0.5) {
      c.beginPath(); c.moveTo(X(pts[0].x / E), Y(pts[0].y / E));
      for (i = 1; i < pts.length && pts[i].d <= S.d; i++) c.lineTo(X(pts[i].x / E), Y(pts[i].y / E));
      c.lineTo(X(px), Y(py)); c.lineWidth = 4; c.strokeStyle = K.fondo; c.globalAlpha = .7; c.stroke(); c.globalAlpha = 1;
    }
    c.beginPath(); falta.forEach(function (q, k) { if (k) c.lineTo(X(q[0]), Y(q[1])); else c.moveTo(X(q[0]), Y(q[1])); });
    c.setLineDash([]); c.lineWidth = 11; c.strokeStyle = K.fondo; c.stroke();
    c.setLineDash([14, 10]); c.lineWidth = 6; c.strokeStyle = K.ruta; c.lineDashOffset = -(S.d / E * cam.s); c.stroke(); c.setLineDash([]);

    /* salidas: la destino grande y con nombre; las otras chicas */
    c.textAlign = 'center'; c.textBaseline = 'middle';
    Object.keys(P.nodos).forEach(function (id) {
      var n = P.nodos[id]; if (n.tipo !== 'salida') return;
      var sx = X(n.px), sy = Y(n.py), es = (id === S.plan.destino.id);
      c.fillStyle = es ? K.salida : K.fondo; c.strokeStyle = es ? K.fondo : K.salida; c.lineWidth = es ? 4 : 3;
      var r = es ? 17 : 8; c.beginPath(); c.arc(sx, sy, r, 0, 7); c.fill(); c.stroke();
      if (!es) rotulo(c, (function (t) { t = t.replace(/^(la|el) /, '').replace(/^salida (por |del |de )?(la |el )?/, ''); return 'Salida: ' + t; })(n.nombre), Math.max(60, Math.min(W - 60, sx)), sy + (sy > H - 30 ? -16 : 16), K, '700 11px system-ui,sans-serif');
      if (es) {
        if (!reducir) { var t = (Date.now() % 1400) / 1400; c.globalAlpha = 1 - t; c.strokeStyle = K.salida; c.lineWidth = 4; c.beginPath(); c.arc(sx, sy, 17 + t * 22, 0, 7); c.stroke(); c.globalAlpha = 1; }
        c.fillStyle = K.sobre; c.font = '800 20px system-ui,sans-serif'; c.fillText('➜', sx, sy + 1);
        var nom = 'SALIDA: ' + n.nombre.replace(/^(la|el) /, '');
        rotulo(c, nom.toUpperCase(), Math.max(70, Math.min(W - 70, sx)), sy - 32 < 16 ? sy + 34 : sy - 32, K, '800 12px system-ui,sans-serif');
      }
    });
    /* el cartel donde empezó */
    var o = P.nodos[S.plan.origen];
    if (o && o.tipo === 'cartel') { c.fillStyle = K.texto; c.strokeStyle = K.fondo; c.lineWidth = 3; c.beginPath(); c.rect(X(o.px) - 7, Y(o.py) - 7, 14, 14); c.fill(); c.stroke(); }

    /* monito: se mueve suave hacia su lugar y camina (pies y brazos) mientras avanza */
    var tx = X(px), ty = Y(py);
    if (!S.px || reducir) S.px = { x: tx, y: ty, a: pos.ang, f: 0 };
    var mx = tx - S.px.x, my = ty - S.px.y, mov = Math.hypot(mx, my);
    S.px.x += mx * 0.3; S.px.y += my * 0.3;
    var da = Motor.dif(S.px.a, pos.ang); S.px.a += da * 0.3;
    var caminando = (mov > 0.4) || (S.sim && S.d < S.plan.total);
    if (caminando) S.px.f += Math.max(mov * 0.5, 0.18);
    c.save(); c.translate(S.px.x, S.px.y); c.rotate(S.px.a * Math.PI / 180); monito(c, K, S.px.f, caminando); c.restore();

    /* leyenda */
    c.font = '700 11px system-ui,sans-serif'; c.textAlign = 'left'; c.textBaseline = 'middle';
    var ly = 14; c.fillStyle = K.fondo; c.globalAlpha = .85; c.fillRect(6, 6, 150, 40); c.globalAlpha = 1;
    c.lineCap = 'round'; c.setLineDash([]); c.lineWidth = 5; c.strokeStyle = K.ruta; c.beginPath(); c.moveTo(12, ly); c.lineTo(36, ly); c.stroke();
    c.fillStyle = K.texto; c.fillText('Ruta más cercana', 42, ly);
    c.setLineDash([5, 8]); c.lineWidth = 4; c.strokeStyle = K.alterna; c.beginPath(); c.moveTo(12, ly + 18); c.lineTo(36, ly + 18); c.stroke(); c.setLineDash([]);
    c.fillStyle = K.texto; c.fillText('Otras salidas', 42, ly + 18);
    /* etiqueta de piso: solo si hay varios pisos */
    if (Object.keys(P.pisos).length > 1) {
      c.font = '800 13px system-ui,sans-serif'; c.textAlign = 'left'; c.textBaseline = 'top';
      var tp = P.pisos[pos.piso].nombre, tw = c.measureText(tp).width + 16;
      c.fillStyle = K.acento; c.fillRect(8, 8, tw, 26); c.fillStyle = K.sobre; c.fillText(tp, 16, 14);
    }
    if (mov > 0.4 || cambia || (!reducir && S.d < S.plan.total) || Math.abs(da) > 1) requestAnimationFrame(dibujar);
  }
  function actualizar(forzar) {
    if (!S.plan) return;
    var falta = Math.max(0, S.plan.total - S.d), pos = Motor.posEn(S.plan, S.d);
    $('falta').textContent = falta < 0.5 ? 'Llegó' : 'Faltan ' + Math.round(falta) + ' m · unos ' + Math.round(falta / P.paso_m) + ' pasos';
    $('piso').textContent = Object.keys(P.pisos).length > 1 ? P.pisos[pos.piso].nombre : 'Salida: ' + S.plan.destino.nombre.replace(/^(la|el) /, '');
    $('croquis').setAttribute('aria-label', 'Croquis del plantel. Va hacia ' + S.plan.destino.nombre + '. ' + (falta < 0.5 ? 'Ya llegó.' : 'Faltan ' + Math.round(falta) + ' metros.'));
    dibujar();
  }

  /* ---------- Arranque ---------- */
  $('aviso').textContent = P.aviso;
  window.addEventListener('resize', function () { dibujar(); });
  if (window.matchMedia) { var mq = matchMedia('(prefers-color-scheme: dark)'); if (mq.addEventListener) mq.addEventListener('change', function () { dibujar(); }); }

  /* Si la app ya estaba abierta y escanean otro cartel (con la cámara del celular), llega un nuevo #cartel */
  window.addEventListener('hashchange', function () {
    var id = idDeCodigo(location.hash.replace(/^#/, ''));
    if (id) { S.porGps = false; S.buscando = false; alEscanear(id); }
    else if (!S.plan) buscarUbicacion();
  });

  /* En el navegador (no en la app) el teléfono exige un toque antes de dejar hablar: con tocar la pantalla una vez, empieza la voz */
  if (!nativo) {
    $('toque').hidden = false;
    document.addEventListener('pointerdown', function once() {
      document.removeEventListener('pointerdown', once);
      $('toque').hidden = true;
      if (S.plan) { anunciar(S.idx, S.d < 0.5 ? introduccion() : ''); } else hablar($('msgInicio').textContent);
    });
  }

  S.demo = /[?&]demo=1/.test(location.search + location.hash);
  var inicial = idDeCodigo(location.search) || idDeCodigo(location.hash) || idDeCodigo(location.hash.replace(/^#/, ''));
  ver('inicio');
  if (inicial) iniciar(inicial);
  else buscarUbicacion();

  /* Para pruebas */
  window.__app = { fondo: fondoCroquis, colores: colores, iniciar: iniciar, S: S, idDeCodigo: idDeCodigo, aj: aj };
})();
