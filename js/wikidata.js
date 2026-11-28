// PintaMapa — lugares emblemáticos desde Wikidata (en cualquier ciudad del mundo).
// OpenStreetMap a veces no etiqueta bien un palacio o una torre que conoce todo el mundo; Wikidata sí los tiene
// (con su artículo de Wikipedia y si están protegidos como patrimonio). Se piden los de una caja y se devuelven
// como elementos tipo OSM, con etiquetas equivalentes para que el juego los clasifique igual.
// Lo usan la app (www/js/world.js) y el generador de calles (tools/generar-calles.mjs).
(function (root) {
  // subclase → clase de la tabla (www/js/clases-auto.js, generada por scripts/pois/clases-auto.mjs). Si no está cargada, nada
  const auto = (c) => { const A = (root.PM && root.PM.CLS_AUTO) || root.CLS_AUTO; return A ? A[c] : undefined; };
  const herAuto = (c) => { const A = (root.PM && root.PM.HER_AUTO) || root.HER_AUTO; return A ? A[c] : undefined; };   // (clase que es una figura de protección)
  // clase de Wikidata (P31) -> etiquetas equivalentes de OSM
  const CLS = {
    Q33506: { tourism: 'museum' }, Q207694: { tourism: 'museum' }, Q17431399: { tourism: 'museum' },
    Q22698: { leisure: 'park' }, Q1107656: { leisure: 'park' },
    Q23413: { historic: 'castle' }, Q751876: { historic: 'castle' }, Q57821: { historic: 'fort' }, Q1785071: { historic: 'fort' }, Q16748868: { historic: 'city_gate' },
    Q16560: { building: 'palace' }, Q1802963: { building: 'palace' }, Q879050: { building: 'palace' },
    Q12518: { man_made: 'tower' }, Q1440300: { man_made: 'tower' }, Q200334: { man_made: 'tower' }, Q11303: { building: 'skyscraper' }, Q170980: { man_made: 'tower' },
    Q16970: { amenity: 'place_of_worship', religion: 'christian' }, Q108325: { amenity: 'place_of_worship', religion: 'christian' },
    Q44613: { amenity: 'place_of_worship', religion: 'christian' }, Q1128397: { amenity: 'place_of_worship', religion: 'christian' }, Q56750657: { amenity: 'place_of_worship', religion: 'christian' },
    Q5393308: { amenity: 'place_of_worship', religion: 'buddhist' }, Q199451: { amenity: 'place_of_worship', religion: 'buddhist' },   // templo budista, pagoda
    Q845945: { amenity: 'place_of_worship', religion: 'shinto' }, Q842402: { amenity: 'place_of_worship', religion: 'hindu' }, Q337986: { amenity: 'place_of_worship', religion: 'sikh' },   // (Q622425 es «club nocturno» y Q1456832 «delito», no gurdwara: Studio 54 salía como templo)
    Q32815: { amenity: 'place_of_worship', religion: 'muslim' }, Q34627: { amenity: 'place_of_worship', religion: 'jewish' }, Q44539: { amenity: 'place_of_worship', religion: 'other' },
    Q2977: { building: 'cathedral' }, Q163687: { building: 'basilica' },
    Q56242215: { building: 'cathedral' }, Q56242250: { building: 'cathedral' }, Q56242225: { building: 'cathedral' },   // catedral católica, anglicana, ortodoxa
    Q1088552: { amenity: 'place_of_worship', religion: 'christian' }, Q2031836: { amenity: 'place_of_worship', religion: 'christian' }, Q1129743: { amenity: 'place_of_worship', religion: 'christian' },
    Q160742: { amenity: 'place_of_worship', religion: 'christian', building: 'monastery' }, Q24398318: { amenity: 'place_of_worship', religion: 'other' },
    Q181368: { place: 'square' }, Q167346: { leisure: 'garden' },
    Q1279431: { tourism: 'artwork' }, Q219423: { tourism: 'artwork' },   // fotomosaico (el mural del beso de Barcelona), mural
    Q4989906: { historic: 'monument' }, Q5003624: { historic: 'monument' }, Q179700: { historic: 'monument' }, Q860861: { historic: 'monument' }, Q557141: { historic: 'monument' },
    Q12277: { historic: 'city_gate' }, Q82117: { historic: 'city_gate' }, Q53060: { historic: 'city_gate' },
    Q483453: { amenity: 'fountain' }, Q174782: { place: 'square' },
    Q6634155: { leisure: 'stadium' },   // estadio nacional (al quitar las subclases de «recinto deportivo» se perdía)
    Q622425: { amenity: 'theatre' }, Q1684522: { amenity: 'theatre' }, Q51167626: { amenity: 'theatre' },   // discoteca, club de jazz y discoteca LGBT (el Berghain): solo los protegidos o famosos (NOCTURNOS)
    Q24354: { amenity: 'theatre' },Q153562: { amenity: 'theatre' }, Q1060829: { amenity: 'theatre' },
    Q483110: { leisure: 'stadium' }, Q641226: { leisure: 'stadium' },
    Q39715: { man_made: 'lighthouse' }, Q839954: { historic: 'ruins' }, Q109607: { historic: 'ruins' }, Q474: { historic: 'monument' }, Q12280: { man_made: 'bridge' },
    Q2080521: { amenity: 'marketplace' }, Q330284: { amenity: 'marketplace' }, Q219760: { amenity: 'marketplace' }, Q7075: { amenity: 'library' }, Q28564: { amenity: 'library' }, Q3918: { amenity: 'university' },
    Q511355: { amenity: 'studio', studio: 'television' }, Q1474414: { amenity: 'studio', studio: 'television' },   // estudios de televisión y sedes de emisión
    Q543654: { amenity: 'townhall' }, Q25550691: { amenity: 'townhall' }, Q112793351: { amenity: 'townhall' },
    Q43501: { tourism: 'zoo' }, Q2281788: { tourism: 'aquarium' }, Q2416723: { tourism: 'theme_park' }, Q148319: { tourism: 'museum' }, Q194195: { tourism: 'theme_park' }, Q6017969: { tourism: 'viewpoint' },
    Q38720: { man_made: 'windmill' }, Q39614: { historic: 'monument' },
    Q1154710: { leisure: 'stadium' }, Q1193438: { leisure: 'stadium', sport: 'bullfighting' },   // plaza de toros: su propio tipo (lugares.js)
Q120560: { building: 'basilica' }, Q22746: { leisure: 'park' }, Q143912: { historic: 'city_gate' }, Q2293362: { historic: 'monument' },
    // museos que Wikidata da con una clase más concreta (historia natural, arte, arqueología, ciencia, casa museo…):
    // antes se perdían (el Art Institute de Chicago, el Royal Ontario Museum, la Casa de Ana Frank)
    Q1970365: { tourism: 'museum' }, Q16735822: { tourism: 'museum' }, Q3329412: { tourism: 'museum' }, Q2772772: { tourism: 'museum' }, Q1007870: { tourism: 'museum' },
    Q28737012: { tourism: 'museum' }, Q3196771: { tourism: 'museum' }, Q10624527: { tourism: 'museum' }, Q1595639: { tourism: 'museum' }, Q24699794: { tourism: 'museum' },
    Q588140: { tourism: 'museum' }, Q2087181: { tourism: 'museum' }, Q756102: { tourism: 'museum' }, Q1475403: { tourism: 'museum' }, Q3499307: { tourism: 'museum' },
    Q2398990: { tourism: 'museum' }, Q866133: { tourism: 'museum' }, Q3844310: { tourism: 'museum' },
    // puentes (el de Brooklyn, el de Carlos, el de la Torre…), torres de reloj y campanarios civiles (el Big Ben),
    // torres fortificadas (Belém) y «punto de referencia» (el Atomium)
    Q12570: { man_made: 'bridge' }, Q158555: { man_made: 'bridge' }, Q537127: { man_made: 'bridge' }, Q158438: { man_made: 'bridge' }, Q1068842: { man_made: 'bridge' },
    Q3397526: { man_made: 'bridge' }, Q12042110: { man_made: 'bridge' }, Q1210334: { man_made: 'bridge' }, Q158218: { man_made: 'bridge' }, Q1825472: { man_made: 'bridge' },
    Q853854: { man_made: 'tower' }, Q81917: { man_made: 'tower' }, Q815448: { man_made: 'tower' }, Q2319498: { tourism: 'attraction' }, Q57660343: { amenity: 'theatre' },   // («punto de referencia», débil: no tapa «parque» ni «monasterio»)
    Q11784935: { amenity: 'place_of_worship', religion: 'christian', building: 'monastery' }, Q53536964: { building: 'palace' },   // monasterio ortodoxo, residencia real (Palacio Imperial de Tokio)
    Q263274: { historic: 'fort' },   // kremlin
    Q1248784: { aeroway: 'aerodrome' }, Q644371: { aeroway: 'aerodrome' }, Q94993988: { aeroway: 'aerodrome' },   // aeropuertos (internacionales, comerciales)
    // comercios históricos (tiendas, bares, cafés, restaurantes, pastelerías, farmacias, librerías, heladerías)
    Q213441: { shop: 'yes' }, Q19471285: { shop: 'pastry' }, Q274393: { shop: 'bakery' }, Q200764: { shop: 'books' }, Q1311064: { shop: 'ice_cream' },
    Q187456: { amenity: 'bar' }, Q30022: { amenity: 'cafe' }, Q11707: { amenity: 'restaurant' }, Q13107184: { amenity: 'pharmacy' },
    // estaciones de tren (solo entran las históricas: patrimonio protegido)
    Q55488: { railway: 'station', _tren: 1 }, Q1339195: { railway: 'station', _tren: 1 }, Q18543139: { railway: 'station', _tren: 1 },
    Q55490: { railway: 'station', _tren: 1 }, Q55491: { railway: 'station', _tren: 1 }, Q7886778: { railway: 'station', _tren: 1 },   // pasante, subterránea de tren y «union station» (Penn Station)
    // lo que recomiendan las guías y Wikidata da con una clase más concreta (comprobadas una a una contra Wikidata: scripts/pois/revisar-clases.mjs)
    Q57831: { historic: 'fort' }, Q11166728: { man_made: 'tower' }, Q911663: { man_made: 'bridge' },   // fortaleza (Yedikule), torre de televisión (Torre del Cairo), puente basculante
    Q1930585: { historic: 'monument' }, Q28662786: { historic: 'monument' }, Q162875: { historic: 'monument' }, Q838159: { historic: 'monument' },   // columna conmemorativa, escalinata monumental (Plaza de España de Roma), mausoleo, türbe
    Q13218676: { historic: 'monument' }, Q184949: { historic: 'ruins' }, Q93429857: { historic: 'ruins' }, Q14752696: { historic: 'ruins' },   // acueducto romano, hipódromo antiguo, cisterna romana, construcción romana
    Q2651004: { building: 'palace' }, Q15848826: { building: 'palace' }, Q3469910: { amenity: 'theatre' },   // palazzo, palacio urbano, centro de artes escénicas (Lincoln Center, Ópera de El Cairo)
    Q1049757: { leisure: 'stadium' }, Q682943: { leisure: 'stadium' }, Q291177: { leisure: 'garden' }, Q22806: { amenity: 'library' }, Q261335: { amenity: 'cafe' },   // estadio polideportivo, de críquet, rosaleda, biblioteca nacional, café vienés
    Q667018: { tourism: 'museum' }, Q842478: { tourism: 'museum' }, Q3867745: { tourism: 'museum' }, Q26945165: { tourism: 'museum' }, Q2650083: { tourism: 'museum' },   // de cera, infantil, de empresa, de arquitectura, granja museo
    Q14276458: { man_made: 'bridge' }, Q56242063: { amenity: 'place_of_worship', religion: 'christian' }, Q2972684: { historic: 'monument' }, Q2026833: { leisure: 'garden' }, Q1967454: { historic: 'monument' },   // puente de arco, iglesia protestante, cementerio de París, plaza ajardinada, memorial nacional de EE. UU.
    Q97662266: { tourism: 'museum' }, Q17000324: { tourism: 'museum' }, Q18704634: { tourism: 'museum' }, Q614316: { tourism: 'museum' }, Q575727: { tourism: 'museum' },   // arte moderno, deporte, ferroviario, privado, barco museo
    // lo que salía como «Patrimonio» sin más (el Partenón, la Torre de Pisa, Wat Arun…): clases comprobadas contra Wikidata con los lugares reales de la precarga
    Q1863818: { tourism: 'museum' }, Q12104174: { tourism: 'museum' }, Q2516357: { tourism: 'museum' }, Q92755865: { tourism: 'museum' }, Q17455058: { tourism: 'museum' }, Q1662089: { tourism: 'museum' },   // marítimo, etnográfico, de transporte, religioso, de música, industrial
    Q108860927: { tourism: 'museum' }, Q2327632: { tourism: 'museum' }, Q1865249: { tourism: 'museum' }, Q1415133: { tourism: 'museum' }, Q11341528: { tourism: 'museum' }, Q787934: { tourism: 'museum' },   // arte contemporáneo, de la ciudad, literatura, cine, historietas, automóvil
    Q26959059: { tourism: 'museum' }, Q26944969: { tourism: 'museum' }, Q1307560: { tourism: 'museum' }, Q3868199: { tourism: 'museum' }, Q5436782: { tourism: 'museum' }, Q25183395: { tourism: 'museum' },   // zoológico, fotografía, judaísmo, arte sacro, moda, textil
    Q2310465: { tourism: 'museum' }, Q1747681: { tourism: 'museum' }, Q10500763: { tourism: 'museum' }, Q130326199: { tourism: 'museum' },   // juguetes, de artista, de la prisión, barco conservado (la fragata Constitution)
    Q317557: { amenity: 'place_of_worship', religion: 'christian' }, Q55876909: { amenity: 'place_of_worship', religion: 'christian' }, Q1370598: { amenity: 'place_of_worship', religion: 'other' },   // iglesia parroquial, parroquia católica, lugar de culto
    Q427287: { amenity: 'place_of_worship', religion: 'buddhist' }, Q180987: { amenity: 'place_of_worship', religion: 'buddhist' },   // wat, estupa
    Q2750108: { amenity: 'place_of_worship', religion: 'christian', building: 'monastery' }, Q20672229: { amenity: 'place_of_worship', religion: 'christian', building: 'monastery' },   // priorato, convento de frailes
    Q267596: { historic: 'ruins' }, Q93342462: { historic: 'ruins' }, Q96352513: { historic: 'ruins' }, Q1701174: { historic: 'ruins' }, Q19757: { historic: 'ruins' }, Q7362268: { historic: 'ruins' }, Q194029: { historic: 'ruins' }, Q200141: { historic: 'ruins' },   // templo griego, sitio griego, ruinas religiosas, monasterio en ruinas, teatro y anfiteatro romanos, calzada romana, necrópolis
    Q92026: { historic: 'castle' }, Q88291: { historic: 'fort' }, Q11659483: { building: 'palace' }, Q53541099: { building: 'palace' },   // castillo japonés, ciudadela, palacio de recreo, villa real
    Q797765: { man_made: 'tower' }, Q72926449: { man_made: 'tower' }, Q48356: { man_made: 'tower' }, Q18142: { building: 'skyscraper' },   // torre inclinada, torre de iglesia, alminar, edificio en altura
    Q381885: { historic: 'monument' }, Q575759: { historic: 'monument' }, Q3476533: { historic: 'monument' }, Q57346: { historic: 'monument' }, Q9306132: { historic: 'monument' },   // tumba, monumento de guerra, escultura monumental, murallas
    Q510177: { amenity: 'marketplace' }, Q3257518: { amenity: 'marketplace' }, Q216107: { shop: 'yes' }, Q212198: { amenity: 'bar' },   // zoco, lonja, grandes almacenes, pub
    Q8719053: { amenity: 'theatre' }, Q230752: { amenity: 'theatre' }, Q1698619: { amenity: 'theatre' }, Q856584: { amenity: 'library' }, Q11834910: { amenity: 'library' }, Q856234: { amenity: 'library' }, Q12317349: { amenity: 'library' }, Q2326815: { amenity: 'library' }, Q1438040: { amenity: 'library' },   // sala de conciertos, auditorio, teatro; bibliotecas (edificio, estatal, universitaria, central, municipal, de investigación)
    Q22808404: { railway: 'station', _tren: 1 }, Q110977521: { railway: 'station', _tren: 1 },   // estación en superficie, de cercanías de Berlín
    Q589481: { leisure: 'stadium' }, Q27951514: { leisure: 'stadium' }, Q131668: { historic: 'ruins' }, Q133444874: { historic: 'ruins' }, Q91717: { historic: 'fort' },   // estadio olímpico (Lluís Companys), cubierto, acrópolis, ruinas romanas, alcazaba
    Q138313683: { amenity: 'place_of_worship', religion: 'christian', building: 'monastery' },   // abadía real
    // edificios: solo entran si además son patrimonio protegido
    Q41176: { building: 'yes' }, Q3947: { building: 'yes' }, Q585956: { building: 'yes' }, Q3950: { building: 'yes' }, Q83405: { building: 'yes' }, Q1662011: { building: 'yes' }, Q627236: { building: 'yes' }, Q132834: { building: 'yes' }, Q28077: { building: 'yes' },   // (madrasa, hammam)
  };
  // descripciones de viviendas/conjuntos de catálogo: protegidos, pero no los conoce nadie
  // metro, tranvía y estaciones subterráneas: nunca (no son lugares que visitar)
  // y barrios (Gion, el Born…) y obras de arte guardadas en un museo (cuadros, retratos, biombos): no son lugares que visitar
  // y conjuntos y cascos antiguos (la ficha UNESCO «Catedral, Alcázar y Archivo de Indias», «Centro histórico de…»)
  // y clubes de fútbol e instituciones religiosas (el Botafogo o la Iglesia ortodoxa de Jerusalén tienen protección, pero no son un sitio)
  const NO_CLS = new Set(['Q26883973', 'Q928830', 'Q2175765', 'Q22808403', 'Q123705', 'Q1574228', 'Q10564515', 'Q2983893', 'Q188509', 'Q3305213', 'Q134307', 'Q1144689', 'Q676050', 'Q3317612',
    'Q15243209', 'Q110977120', 'Q476028', 'Q847017', 'Q44301618']);
  // discotecas y clubes nocturnos (Q622425): fuera, salvo los protegidos o famosos de verdad. En la v0.9.35 iban a NO_CLS y se
  // perdían el Teatro Apollo de Harlem —1,3 millones de visitas al año—, Studio 54, el Village Vanguard o el Cotton Club
  const NOCTURNOS = new Set(['Q622425', 'Q1684522', 'Q51167626', 'Q6586445']), NOCTURNO_WP = 10;
  // metro y tranvía de cada red (subclases de Q928830 «estación de metro» y Q2175765 «parada de tranvía», sacadas de Wikidata el
  // 27-nov-2026): NO_CLS solo miraba la clase general y la estación de metro de Leicester Square salía de carta por la regla
  // de las estaciones antiguas (1906). Si además es estación de tren de verdad (Sants), lo deciden las reglas de estación.
  const METRO = new Set(['Q4185040', 'Q7451689', 'Q12055881', 'Q14562709', 'Q14641099', 'Q14646407', 'Q18516630', 'Q23305149', 'Q45315673',
    'Q63979268', 'Q65560501', 'Q76940628', 'Q85641138', 'Q109287227', 'Q115792670', 'Q124416148', 'Q133240803', 'Q134620500', 'Q135932354',
    'Q135932509', 'Q124358096', 'Q597668', 'Q2630690', 'Q2630536', 'Q3510579', 'Q3201814', 'Q11830229', 'Q11989986', 'Q27020748', 'Q27030992',
    'Q42929138', 'Q99302707', 'Q115801870', 'Q131357466', 'Q141523920']);
  const TREN_SUBTERRANEO = new Set(['Q55491', 'Q22808403']);
  // recintos deportivos: «recinto deportivo» y las subclases que la v0.9.35 sacó de los estadios (piscina, gimnasio, golf, hipódromo,
  // trampolín de esquí, escuela de equitación…). No son estadio por sí solos; ver parse
  const DEPORTE = new Set(['Q1076486', 'Q1501', 'Q8524', 'Q14092', 'Q130003', 'Q182886', 'Q200023', 'Q203609', 'Q357380', 'Q741118', 'Q805248',
    'Q909906', 'Q926439', 'Q1004435', 'Q1048525', 'Q1109069', 'Q1137210', 'Q1202618', 'Q1282870', 'Q1759559', 'Q1777138', 'Q2064236',
    'Q2073106', 'Q2084454', 'Q2137251', 'Q2338524', 'Q3034650', 'Q11822917', 'Q12019965', 'Q13380226', 'Q13586493', 'Q15882255',
    'Q17157259', 'Q18692717', 'Q19601972', 'Q24091478', 'Q27106886', 'Q27650858', 'Q27970155', 'Q53585538', 'Q105957588', 'Q107640409',
    'Q121072018', 'Q121422790', 'Q124017602', 'Q128654790']);   // (subterránea: lo es tanto el metro como Sants)
  // nivel de protección (P1435): 3 Patrimonio de la Humanidad · 2 nacional (BIC, BCIN, monumento histórico clasificado,
  // Grado I, monumento nacional…) · 1 el resto · 0 catálogos que no protegen (arte público de Barcelona)
  const HER3 = new Set(['Q9259']);
  // (la lista se amplió con los niveles nacionales de todo el mundo: antes solo contaban los europeos y el Kremlin o la Ciudad
  // Prohibida puntuaban como un catálogo local. No van las listas generales de cada país —Rijksmonument, el registro general
  // de EE. UU., Austria, Italia—: tienen decenas de miles de edificios. Parte de un sitio UNESCO: nacional, no legendario)
  const HER2 = new Set(['Q23712', 'Q1019352', 'Q10387684', 'Q15700818', 'Q15700831', 'Q10729054', 'Q908411', 'Q1967454', 'Q624232', 'Q43113623',
    'Q23668083', 'Q1188574', 'Q17047513', 'Q45823285', 'Q483275', 'Q486245', 'Q1139795', 'Q26764449', 'Q1188622', 'Q30834580', 'Q649434', 'Q30118401',
    'Q15981101', 'Q5958900', 'Q55784185', 'Q1847467', 'Q20747146', 'Q16438244', 'Q64623497']);
  const HER0 = new Set(['Q15945449']);
  // uso que no es para visitar (un hotel, una escuela, un polideportivo…): el motor lo puntúa a la baja y nunca es imprescindible
  const USO = { Q27686: 'hotel', Q455403: 'hotel', Q63099748: 'hotel', Q1021645: 'oficinas', Q3914: 'escuela', Q9842: 'escuela', Q1076486: 'deporte', Q11315: 'comercial', Q4287745: 'salud', Q1059324: 'salud', Q16917: 'salud',
    Q210999: 'salud', Q1774898: 'salud' };   // (psiquiátrico y clínica: el Hospital Aita Menni de Mondragón, en uso, salía imprescindible)
  // preferencia entre clases (menor = más específica): catedral > basílica > castillo > palacio > ruinas > museo > …
  // (lo que el edificio ES va antes que el museo que tenga dentro: un monasterio, una torre o un jardín botánico)
  const PREF = ['cathedral', 'basilica', 'castle', 'fort', 'palace', 'ruins', 'monastery', 'place_of_worship', 'city_gate', 'tower', 'bridge', 'skyscraper',
    'lighthouse', 'windmill', 'garden', 'museum', 'zoo', 'aquarium', 'theme_park', 'stadium', 'theatre', 'monument', 'station', 'aerodrome', 'townhall',
    'marketplace', 'library', 'university', 'studio', 'park', 'square', 'fountain', 'viewpoint', 'attraction', 'shop', 'cafe', 'bar', 'restaurant', 'pharmacy', 'yes'];
  const rango = (tg) => { const v = tg.building === 'yes' ? 'yes' : tg.building || (tg.amenity === 'place_of_worship' ? 'place_of_worship' : '') || tg.historic || tg.tourism || tg.man_made || tg.leisure || tg.railway || tg.aeroway || tg.place || tg.amenity || (tg.shop ? 'shop' : ''); const i = PREF.indexOf(v); return i < 0 ? PREF.length - 1 : i; };
  // estrechos, ríos, lagos, bahías, calles, avenidas, líneas de tren y aeropuertos: no son un sitio que visitar (aunque
  // estén protegidos: el Bósforo, el ferrocarril Transiraní, el aeropuerto de Congonhas). Solo si no tienen además una
  // clase reconocible (el Puente de Carlos también es «calle», y es un puente)
  const AREA = new Set(['Q37901', 'Q4022', 'Q23397', 'Q39594', 'Q79007', 'Q34442', 'Q7543083', 'Q54114', 'Q728937', 'Q22667', 'Q1311958', 'Q47521', 'Q39816', 'Q93352']);   // (…y arroyos, valles y costas)
  const CALLE = new Set(['Q79007', 'Q54114', 'Q7543083', 'Q907698', 'Q1251403', 'Q83620', 'Q369730']);   // calle, bulevar, avenida, prospekt, callejón, vía urbana, zona peatonal
  const herLevel = (list) => list.reduce((m, h) => Math.max(m, HER3.has(h) ? 3 : HER2.has(h) ? 2 : HER0.has(h) ? 0 : 1), 0);
  const DULL = /^(habitatges?|edificis?|edifici d'habitatges|casa al |cases al |casa a la |conjunt|carrer|farmàcia|porteria|masoveria|viviendas?|edificio de viviendas|bloque)/i;

  function query(s, w, n, e) {
    return `SELECT ?item ?itemLabel ?coord (COUNT(DISTINCT ?art) AS ?wp) (GROUP_CONCAT(DISTINCT STRAFTER(STR(?h), "entity/"); separator=",") AS ?her) (MIN(YEAR(?inc)) AS ?y) (SAMPLE(?col) AS ?coll) (MAX(?vis) AS ?visit) (SAMPLE(?arq) AS ?arqs) (GROUP_CONCAT(DISTINCT STRAFTER(STR(?c), "entity/"); separator=",") AS ?cls) WHERE {
 SERVICE wikibase:box { ?item wdt:P625 ?coord. bd:serviceParam wikibase:cornerSouthWest "Point(${w} ${s})"^^geo:wktLiteral. bd:serviceParam wikibase:cornerNorthEast "Point(${e} ${n})"^^geo:wktLiteral. }
 ?art schema:about ?item; schema:isPartOf/wikibase:wikiGroup "wikipedia".
 FILTER NOT EXISTS { ?item wdt:P1082 [] } 
 FILTER (!EXISTS { ?item wdt:P576 [] } || EXISTS { ?item wdt:P1435 [] }) FILTER NOT EXISTS { ?item wdt:P5817 wd:Q56556915 }
 OPTIONAL { ?item wdt:P1435 ?h } OPTIONAL { ?item wdt:P31 ?c } OPTIONAL { ?item wdt:P571|wdt:P1619 ?inc } OPTIONAL { ?item wdt:P195 ?col } OPTIONAL { ?item wdt:P1174 ?vis } OPTIONAL { ?item wdt:P84 ?arq }
 SERVICE wikibase:label { bd:serviceParam wikibase:language "es,en,fr,ca,de,it,pt,nl,mul". }
} GROUP BY ?item ?itemLabel ?coord`;   // (P576 / derribado: lo que ya cerró o no existe no sale; las estaciones las decide parse: el metro y los tranvías, nunca)
  }

  // (año: el más antiguo entre «fundación» P571 e «inauguración» P1619: las estaciones —la de Cornellà, de 1855— y
  // muchos puentes, teatros o mercados solo tienen la segunda)
  // Los lugares más conocidos de una zona grande (una ciudad entera): por número de artículos en wikis (sitelinks), de más a menos
  // (limit: cuántos como mucho; con 400 en Londres se quedaba fuera todo lo que tuviera menos de 19 Wikipedias)
  function topQuery(s, w, n, e, minSl, limit) {
    return `SELECT ?item ?itemLabel ?coord (?sl AS ?wp) (GROUP_CONCAT(DISTINCT STRAFTER(STR(?h), "entity/"); separator=",") AS ?her) (MIN(YEAR(?inc)) AS ?y) (SAMPLE(?col) AS ?coll) (MAX(?vis) AS ?visit) (SAMPLE(?arq) AS ?arqs) (GROUP_CONCAT(DISTINCT STRAFTER(STR(?c), "entity/"); separator=",") AS ?cls) WHERE {
 { SELECT ?item ?coord ?sl WHERE {
   SERVICE wikibase:box { ?item wdt:P625 ?coord. bd:serviceParam wikibase:cornerSouthWest "Point(${w} ${s})"^^geo:wktLiteral. bd:serviceParam wikibase:cornerNorthEast "Point(${e} ${n})"^^geo:wktLiteral. }
   ?item wikibase:sitelinks ?sl. FILTER(?sl >= ${minSl})
   FILTER NOT EXISTS { ?item wdt:P1082 [] } 
   FILTER (!EXISTS { ?item wdt:P576 [] } || EXISTS { ?item wdt:P1435 [] }) FILTER NOT EXISTS { ?item wdt:P5817 wd:Q56556915 }
 } ORDER BY DESC(?sl) LIMIT ${limit || 400} }
 OPTIONAL { ?item wdt:P1435 ?h } OPTIONAL { ?item wdt:P31 ?c } OPTIONAL { ?item wdt:P571|wdt:P1619 ?inc } OPTIONAL { ?item wdt:P195 ?col } OPTIONAL { ?item wdt:P1174 ?vis } OPTIONAL { ?item wdt:P84 ?arq }
 SERVICE wikibase:label { bd:serviceParam wikibase:language "es,en,fr,ca,de,it,pt,nl,mul". }
} GROUP BY ?item ?itemLabel ?coord ?sl`;
  }

  // Patrimonio de una zona grande, por conocido que sea: toda la UNESCO y lo nacional con algo de fama (sin los datos: van con idsQuery)
  function patrimonioQuery(s, w, n, e, minSl) {
    return `SELECT DISTINCT ?item WHERE {
 SERVICE wikibase:box { ?item wdt:P625 ?coord. bd:serviceParam wikibase:cornerSouthWest "Point(${w} ${s})"^^geo:wktLiteral. bd:serviceParam wikibase:cornerNorthEast "Point(${e} ${n})"^^geo:wktLiteral. }
 ?item wdt:P1435 ?h; wikibase:sitelinks ?sl. FILTER(?h = wd:Q9259 || (?sl >= ${minSl} && ?h IN (${[...HER2].map((q) => 'wd:' + q).join(', ')})))
}`;
  }

  // Unos lugares concretos (los que recomiendan las guías y la consulta por fama no ha traído), con los mismos datos
  function idsQuery(ids) {
    return `SELECT ?item ?itemLabel ?coord (?sl AS ?wp) (GROUP_CONCAT(DISTINCT STRAFTER(STR(?h), "entity/"); separator=",") AS ?her) (MIN(YEAR(?inc)) AS ?y) (SAMPLE(?col) AS ?coll) (MAX(?vis) AS ?visit) (SAMPLE(?arq) AS ?arqs) (GROUP_CONCAT(DISTINCT STRAFTER(STR(?c), "entity/"); separator=",") AS ?cls) WHERE {
 VALUES ?item { ${ids.map((q) => 'wd:' + q).join(' ')} }
 ?item wdt:P625 ?coord; wikibase:sitelinks ?sl.
 FILTER NOT EXISTS { ?item wdt:P1082 [] }
 FILTER (!EXISTS { ?item wdt:P576 [] } || EXISTS { ?item wdt:P1435 [] }) FILTER NOT EXISTS { ?item wdt:P5817 wd:Q56556915 }
 OPTIONAL { ?item wdt:P1435 ?h } OPTIONAL { ?item wdt:P31 ?c } OPTIONAL { ?item wdt:P571|wdt:P1619 ?inc } OPTIONAL { ?item wdt:P195 ?col } OPTIONAL { ?item wdt:P1174 ?vis } OPTIONAL { ?item wdt:P84 ?arq }
 SERVICE wikibase:label { bd:serviceParam wikibase:language "es,en,fr,ca,de,it,pt,nl,mul". }
} GROUP BY ?item ?itemLabel ?coord ?sl`;
  }

  // Convierte la respuesta en elementos tipo OSM: { type:'node', id:'Q123', lat, lon, tags }
  // (las etiquetas en español van en minúscula —«iglesia de Santa María»—; en una carta, el nombre empieza en mayúscula. «iPhone», no)
  const capital = (s) => (/^\p{Ll}/u.test(s) && !/^\p{Ll}\p{Lu}/u.test(s) ? s[0].toUpperCase() + s.slice(1) : s);
  // <decididas> (generado por scripts/pois/clases-decididas.mjs desde scripts/pois/clases-decididas.json: no editar a mano)
  const DEC = {"Q358":0,"Q515":0,"Q532":0,"Q3914":{"building":"yes"},"Q4539":0,"Q4817":0,"Q7892":0,"Q8072":-1,"Q8432":-1,"Q8502":0,"Q9259":0,"Q10145":-1,"Q11315":{"building":"yes"},"Q12284":-1,"Q12323":0,"Q12511":{"historic":"monument"},"Q12516":{"historic":"monument"},"Q14659":-1,"Q16917":{"building":"yes"},"Q18127":-1,"Q22995":{"building":"yes"},"Q23442":-1,"Q23712":0,"Q23790":0,"Q25391":-1,"Q27686":{"building":"yes"},"Q27919":-1,"Q29553":0,"Q33837":-1,"Q34763":-1,"Q35473":-1,"Q35509":0,"Q36539":0,"Q36794":{"man_made":"tower"},"Q37654":{"amenity":"marketplace"},"Q38723":{"building":"yes"},"Q40080":-1,"Q40357":{"building":"yes"},"Q41176":0,"Q41207":-1,"Q41253":{"building":"yes"},"Q42195":{"historic":"site"},"Q42948":0,"Q43229":0,"Q43483":0,"Q44377":-1,"Q44494":{"man_made":"windmill"},"Q44613":{"amenity":"place_of_worship","religion":"christian","building":"monastery"},"Q44782":-1,"Q46831":-1,"Q48204":0,"Q54050":-1,"Q54114":{"_calle":1},"Q55678":{"railway":"station","_tren":1},"Q59772":0,"Q62447":{"aeroway":"aerodrome"},"Q77115":{"building":"yes"},"Q79007":{"_calle":1},"Q81851":{"building":"yes"},"Q83620":0,"Q88205":{"historic":"ruins"},"Q88480":{"building":"yes"},"Q88647":{"historic":"monument"},"Q89521":{"historic":"site"},"Q89778":{"historic":"monument"},"Q90695":{"building":"yes"},"Q91122":0,"Q91312":{"building":"yes"},"Q92069":{"historic":"castle"},"Q101401":-1,"Q102496":{"amenity":"place_of_worship","religion":"christian"},"Q105190":0,"Q108696":{"building":"yes"},"Q124282":0,"Q124714":0,"Q131263":{"building":"yes"},"Q131681":0,"Q131734":{"building":"yes"},"Q132510":{"amenity":"marketplace"},"Q133067":0,"Q133215":{"building":"yes"},"Q133346":-1,"Q136689":{"building":"yes"},"Q137655":{"building":"yes"},"Q142031":{"tourism":"attraction"},"Q143912":{"historic":"monument"},"Q143970":-1,"Q148571":0,"Q148837":{"historic":"ruins"},"Q150139":-1,"Q152081":{"historic":"site"},"Q155511":0,"Q156362":{"building":"yes"},"Q157031":0,"Q157963":{"building":"yes"},"Q158454":0,"Q159595":-1,"Q159719":0,"Q162633":{"building":"yes"},"Q163740":0,"Q164099":-1,"Q166118":{"building":"yes"},"Q166735":-1,"Q170321":0,"Q170463":-1,"Q170477":{"building":"yes"},"Q170980":{"historic":"monument"},"Q173387":0,"Q177380":0,"Q178706":0,"Q179049":-1,"Q180370":{"building":"yes"},"Q180958":{"building":"yes"},"Q181623":{"building":"yes"},"Q181916":-1,"Q182060":{"building":"yes"},"Q183061":-1,"Q185113":-1,"Q185187":{"man_made":"windmill"},"Q185600":-1,"Q187223":-1,"Q188040":0,"Q190928":{"building":"yes"},"Q191360":0,"Q191992":-1,"Q192601":{"historic":"ruins"},"Q192619":{"building":"yes"},"Q198632":0,"Q200297":0,"Q205495":{"building":"yes"},"Q207524":-1,"Q207934":{"_calle":1},"Q209465":{"building":"yes"},"Q210272":0,"Q210999":{"building":"yes"},"Q212805":-1,"Q213468":0,"Q213643":{"building":"yes"},"Q214334":0,"Q215635":-1,"Q218653":{"building":"yes"},"Q231685":{"historic":"monument"},"Q233324":{"building":"yes"},"Q235779":0,"Q240854":0,"Q244326":0,"Q245016":{"building":"yes"},"Q245117":-1,"Q253893":{"building":"yes"},"Q256020":{"building":"yes"},"Q267734":0,"Q274153":{"building":"yes"},"Q276173":0,"Q288142":0,"Q294422":0,"Q294440":0,"Q335404":-1,"Q337912":-1,"Q350895":{"historic":"ruins"},"Q355304":-1,"Q369730":{"_calle":1},"Q371752":{"historic":"monument"},"Q383092":{"building":"yes"},"Q384213":{"leisure":"park"},"Q385557":{"building":"yes"},"Q385994":{"building":"yes"},"Q387572":{"building":"yes"},"Q389959":{"historic":"site"},"Q391414":0,"Q402092":-1,"Q414147":-1,"Q423208":{"building":"yes"},"Q446013":0,"Q453909":0,"Q464780":{"building":"yes"},"Q465299":-1,"Q473972":0,"Q477396":{"historic":"ruins"},"Q478679":{"shop":"yes"},"Q478986":{"building":"yes"},"Q481289":0,"Q486972":0,"Q489357":{"building":"yes"},"Q493694":{"man_made":"windmill"},"Q494230":{"building":"yes"},"Q494829":{"building":"yes"},"Q502074":-1,"Q510255":0,"Q511425":{"amenity":"place_of_worship","religion":"christian"},"Q513550":{"amenity":"place_of_worship","religion":"christian","building":"monastery"},"Q556186":{"building":"yes"},"Q580499":{"amenity":"place_of_worship","religion":"christian"},"Q583593":{"historic":"monument"},"Q597052":{"building":"yes"},"Q604177":{"building":"yes"},"Q607241":{"building":"yes"},"Q608152":{"building":"yes"},"Q621985":-1,"Q628179":-1,"Q635719":{"building":"yes"},"Q638716":{"historic":"monument"},"Q653208":0,"Q654772":{"building":"yes"},"Q655686":0,"Q656720":{"building":"yes"},"Q660398":{"historic":"ruins"},"Q665247":{"historic":"ruins"},"Q667276":0,"Q677371":-1,"Q677678":0,"Q693369":0,"Q695850":-1,"Q695992":-1,"Q697196":0,"Q697295":0,"Q721747":{"historic":"memorial"},"Q721931":{"building":"yes"},"Q726929":{"building":"yes"},"Q728904":{"leisure":"park"},"Q734271":{"historic":"site"},"Q737988":{"building":"yes"},"Q742421":0,"Q744099":{"historic":"ruins"},"Q754501":0,"Q756780":0,"Q756952":{"man_made":"windmill"},"Q782970":{"historic":"ruins"},"Q785456":-1,"Q785952":{"building":"yes"},"Q787113":{"_calle":1},"Q796174":0,"Q811165":0,"Q811177":{"building":"yes"},"Q811430":0,"Q811534":-1,"Q811979":0,"Q816741":0,"Q820477":0,"Q828310":{"building":"yes"},"Q828909":-1,"Q830528":{"building":"yes"},"Q837999":{"building":"yes"},"Q838858":0,"Q838948":0,"Q840482":{"amenity":"place_of_worship","religion":"christian"},"Q854429":0,"Q859247":{"building":"yes"},"Q859551":{"historic":"site"},"Q861651":{"shop":"yes"},"Q862454":-1,"Q863404":0,"Q863454":0,"Q879050":{"building":"yes"},"Q897399":{"building":"yes"},"Q897403":{"building":"yes"},"Q907116":0,"Q917182":{"building":"yes"},"Q917730":{"building":"yes"},"Q918088":{"building":"yes"},"Q918324":0,"Q935277":-1,"Q947103":{"man_made":"tower"},"Q959782":{"historic":"ruins"},"Q974968":{"tourism":"theme_park"},"Q988108":0,"Q989946":0,"Q1011110":{"historic":"monument"},"Q1021290":{"building":"yes"},"Q1021645":{"building":"yes"},"Q1045481":0,"Q1047832":{"building":"yes"},"Q1056661":{"building":"yes"},"Q1059324":{"building":"yes"},"Q1062780":{"historic":"ruins"},"Q1068623":{"building":"yes"},"Q1081138":0,"Q1128397":0,"Q1129474":0,"Q1137809":{"building":"yes"},"Q1143635":{"building":"yes"},"Q1144661":{"tourism":"attraction"},"Q1149405":0,"Q1174791":-1,"Q1191622":0,"Q1200957":0,"Q1206714":{"building":"yes"},"Q1211146":{"historic":"site"},"Q1220959":0,"Q1223230":{"man_made":"bridge"},"Q1228895":{"building":"yes"},"Q1229006":0,"Q1233637":-1,"Q1234523":{"historic":"monument"},"Q1234547":{"historic":"ruins"},"Q1244442":{"building":"yes"},"Q1250323":{"man_made":"bridge"},"Q1250464":-1,"Q1251750":{"building":"yes"},"Q1254933":{"building":"yes"},"Q1263068":0,"Q1286517":-1,"Q1291195":0,"Q1293150":{"man_made":"tower"},"Q1298668":0,"Q1303167":0,"Q1307276":{"building":"yes"},"Q1311670":0,"Q1314535":-1,"Q1317251":-1,"Q1324228":0,"Q1324355":-1,"Q1328068":-1,"Q1329623":{"building":"yes"},"Q1330974":-1,"Q1333989":{"building":"yes"},"Q1341387":{"building":"yes"},"Q1350230":0,"Q1352795":{"building":"yes"},"Q1355334":0,"Q1361400":-1,"Q1362225":{"building":"yes"},"Q1363009":-1,"Q1363025":{"tourism":"zoo"},"Q1365179":{"building":"yes"},"Q1370517":-1,"Q1370598":0,"Q1378975":{"building":"yes"},"Q1385463":-1,"Q1399576":{"historic":"ruins"},"Q1404150":-1,"Q1408475":{"building":"yes"},"Q1416696":0,"Q1430154":{"building":"yes"},"Q1433032":{"amenity":"place_of_worship","religion":"christian"},"Q1434544":0,"Q1454583":{"building":"yes"},"Q1456110":{"historic":"monument"},"Q1484611":-1,"Q1497364":0,"Q1497375":0,"Q1498804":{"building":"yes"},"Q1509831":-1,"Q1510380":{"leisure":"park"},"Q1517445":{"building":"yes"},"Q1569871":{"building":"yes"},"Q1571674":{"amenity":"place_of_worship","religion":"christian"},"Q1574516":0,"Q1621967":0,"Q1623285":0,"Q1630387":{"historic":"monument"},"Q1640824":-1,"Q1645474":0,"Q1663017":{"building":"yes"},"Q1664720":0,"Q1690211":0,"Q1712253":-1,"Q1724341":0,"Q1745026":{"building":"yes"},"Q1757063":{"building":"yes"},"Q1759852":{"leisure":"park"},"Q1761572":-1,"Q1763828":{"building":"yes"},"Q1774898":{"building":"yes"},"Q1775946":0,"Q1777138":{"leisure":"stadium"},"Q1792630":0,"Q1798450":{"tourism":"museum"},"Q1798641":0,"Q1802963":{"building":"yes"},"Q1874098":{"building":"yes"},"Q1896346":0,"Q1922209":0,"Q1929784":{"building":"yes"},"Q1930418":{"man_made":"lighthouse"},"Q1966910":0,"Q1974804":{"building":"yes"},"Q1975533":{"historic":"site"},"Q2065736":0,"Q2085381":0,"Q2093358":-1,"Q2094954":{"building":"yes"},"Q2110788":{"building":"yes"},"Q2128165":{"amenity":"marketplace"},"Q2190251":0,"Q2202509":0,"Q2221906":0,"Q2230431":{"building":"yes"},"Q2232001":{"tourism":"attraction"},"Q2240172":0,"Q2264924":-1,"Q2298412":{"building":"yes"},"Q2298537":0,"Q2352616":-1,"Q2385804":{"building":"yes"},"Q2387974":{"building":"yes"},"Q2388635":{"building":"yes"},"Q2389789":{"tourism":"attraction"},"Q2402896":{"historic":"monument"},"Q2424154":{"building":"yes"},"Q2463705":0,"Q2466889":0,"Q2519340":{"building":"yes"},"Q2538929":{"place":"square"},"Q2624046":-1,"Q2659904":-1,"Q2668072":0,"Q2680291":{"building":"yes"},"Q2720855":{"amenity":"theatre"},"Q2735243":{"historic":"memorial"},"Q2735929":{"building":"yes"},"Q2823342":{"building":"yes"},"Q2881199":0,"Q2887441":{"amenity":"fountain"},"Q2916962":{"historic":"monument"},"Q2918795":{"building":"yes"},"Q2932238":{"building":"yes"},"Q2935978":-1,"Q2945282":{"building":"yes"},"Q2948561":{"building":"yes"},"Q2973801":0,"Q2996615":{"building":"yes"},"Q3044930":-1,"Q3079723":{"building":"yes"},"Q3095365":0,"Q3152824":0,"Q3253281":-1,"Q3257518":{"building":"yes"},"Q3257686":-1,"Q3321844":-1,"Q3325635":{"building":"yes"},"Q3328296":{"building":"yes"},"Q3352369":-1,"Q3378136":{"man_made":"lighthouse"},"Q3398414":{"historic":"site"},"Q3399487":{"building":"yes"},"Q3400170":{"building":"yes"},"Q3571153":{"building":"yes"},"Q3649129":0,"Q3664270":{"man_made":"tower"},"Q3705882":-1,"Q3751865":{"shop":"yes"},"Q3807410":{"building":"yes"},"Q3816953":0,"Q3819630":0,"Q3821409":{"man_made":"bridge"},"Q3822604":{"historic":"monument"},"Q3875186":0,"Q4530848":-1,"Q4698330":{"building":"yes"},"Q4818021":0,"Q4830453":0,"Q4835091":-1,"Q4885086":{"historic":"ruins"},"Q4895508":{"historic":"site"},"Q4946461":{"building":"yes"},"Q5004679":-1,"Q5119518":{"building":"yes"},"Q5135744":0,"Q5341295":{"building":"yes"},"Q5670577":0,"Q5755772":{"building":"palace"},"Q5761513":{"building":"yes"},"Q5769220":{"building":"yes"},"Q5773747":{"building":"yes"},"Q5792403":{"historic":"monument"},"Q5810820":-1,"Q5847637":{"building":"yes"},"Q5926864":-1,"Q6021560":{"amenity":"place_of_worship","religion":"christian","building":"monastery"},"Q6164226":{"building":"yes"},"Q6764288":-1,"Q7096323":-1,"Q7100972":{"building":"yes"},"Q7138926":0,"Q7246201":0,"Q7265965":{"historic":"castle"},"Q7315155":-1,"Q7321258":0,"Q7328910":-1,"Q7432476":{"building":"yes"},"Q7543083":{"_calle":1},"Q7558985":0,"Q7579839":{"building":"yes"},"Q7725634":-1,"Q7777570":-1,"Q7973769":0,"Q8196150":{"building":"yes"},"Q8256049":0,"Q8341886":{"building":"yes"},"Q8536775":{"building":"yes"},"Q8570536":{"building":"yes"},"Q9019918":-1,"Q9028293":{"building":"yes"},"Q9034517":{"amenity":"place_of_worship","religion":"christian","building":"monastery"},"Q9049015":{"building":"yes"},"Q9065054":{"building":"yes"},"Q9096832":0,"Q9134984":{"amenity":"place_of_worship","religion":"christian","building":"monastery"},"Q9158768":{"building":"yes"},"Q9294168":{"building":"yes"},"Q9332842":0,"Q10273077":{"building":"yes"},"Q10480682":0,"Q10549978":0,"Q10922451":{"building":"yes"},"Q11111030":{"_calle":1},"Q11170170":0,"Q11396180":{"building":"yes"},"Q11396960":0,"Q11755880":{"building":"yes"},"Q11913502":{"building":"yes"},"Q11939023":-1,"Q11944166":0,"Q11954567":-1,"Q12156440":{"building":"yes"},"Q12161100":{"building":"yes"},"Q12305612":{"amenity":"library"},"Q12327290":{"historic":"memorial"},"Q12413618":-1,"Q12622609":{"building":"yes"},"Q13032118":{"building":"yes"},"Q13065566":{"historic":"site"},"Q13164546":{"shop":"yes"},"Q13402009":{"building":"yes"},"Q13405588":-1,"Q13634881":0,"Q13883136":{"building":"yes"},"Q14723701":{"building":"yes"},"Q14911880":{"building":"yes"},"Q15069452":0,"Q15090615":0,"Q15104814":-1,"Q15206795":0,"Q15275719":-1,"Q15501937":{"building":"yes"},"Q15661340":0,"Q15823129":{"amenity":"place_of_worship","religion":"christian","building":"monastery"},"Q15911314":0,"Q15911738":{"building":"yes"},"Q15915771":-1,"Q16149276":0,"Q16157549":-1,"Q16517620":{"building":"yes"},"Q16620760":{"building":"yes"},"Q16634966":{"_calle":1},"Q16659620":0,"Q16748868":{"historic":"monument"},"Q16859021":0,"Q16887380":0,"Q17143723":0,"Q17297633":0,"Q17350442":0,"Q17377474":-1,"Q17455727":{"building":"yes"},"Q17485079":{"historic":"ruins"},"Q18247357":0,"Q18272436":{"historic":"monument"},"Q18330146":0,"Q18418989":{"historic":"ruins"},"Q18587891":0,"Q18663765":{"building":"yes"},"Q18674739":0,"Q18691599":{"building":"yes"},"Q18696289":0,"Q18761864":{"building":"yes"},"Q18870689":{"man_made":"bridge"},"Q19479037":0,"Q19683138":0,"Q19844914":{"building":"yes"},"Q19850578":{"man_made":"tower"},"Q19860854":-1,"Q19979289":{"building":"yes"},"Q20013897":0,"Q20034791":{"man_made":"tower"},"Q20108601":-1,"Q20437094":{"tourism":"artwork"},"Q20819922":-1,"Q20918933":{"historic":"ruins"},"Q20972910":-1,"Q21092604":{"building":"yes"},"Q21547831":-1,"Q21550989":{"man_made":"tower"},"Q21751045":0,"Q22683680":0,"Q22713629":{"building":"yes"},"Q22996476":{"amenity":"townhall"},"Q23002042":{"building":"yes"},"Q23002054":{"building":"yes"},"Q24398318":0,"Q25429352":-1,"Q26198154":0,"Q26205080":0,"Q26271642":0,"Q26939879":0,"Q27096235":0,"Q27537324":-1,"Q27902847":{"historic":"ruins"},"Q28777651":-1,"Q29469577":0,"Q29518746":{"_calle":1},"Q29555171":0,"Q29628876":{"building":"yes"},"Q30160572":{"man_made":"windmill"},"Q30559999":{"building":"yes"},"Q30904656":{"tourism":"museum"},"Q30909892":0,"Q31074770":0,"Q33316032":0,"Q35112127":0,"Q37002670":-1,"Q39364723":{"building":"yes"},"Q40887650":{"building":"yes"},"Q42412840":0,"Q42908058":{"building":"yes"},"Q45400320":0,"Q46614560":{"building":"yes"},"Q47775614":{"building":"yes"},"Q48694540":0,"Q48772482":{"historic":"monument"},"Q48794661":{"historic":"ruins"},"Q48812846":{"aeroway":"aerodrome"},"Q48892005":{"historic":"site"},"Q53336805":{"historic":"ruins"},"Q53444003":-1,"Q55635949":{"building":"yes"},"Q56344492":{"building":"yes"},"Q56478984":{"leisure":"park"},"Q56713714":{"building":"yes"},"Q56750657":{"amenity":"place_of_worship","religion":"christian","building":"monastery"},"Q56827005":0,"Q59913255":0,"Q61484457":-1,"Q61760621":0,"Q63099748":{"building":"yes"},"Q63969188":{"building":"yes"},"Q64578911":{"building":"yes"},"Q65096167":{"historic":"memorial"},"Q66467322":-1,"Q66626342":0,"Q66757997":0,"Q68773434":0,"Q68982447":-1,"Q72030539":{"building":"yes"},"Q74539696":-1,"Q85893376":{"tourism":"museum"},"Q87487749":0,"Q90104386":0,"Q94483283":{"amenity":"place_of_worship","religion":"christian","building":"monastery"},"Q95463156":{"building":"yes"},"Q96019931":{"amenity":"place_of_worship","religion":"christian","building":"monastery"},"Q96086399":{"building":"yes"},"Q96353874":-1,"Q96354572":-1,"Q96371565":{"amenity":"place_of_worship","religion":"christian","building":"monastery"},"Q96376715":{"building":"yes"},"Q96888669":0,"Q97072190":-1,"Q97442470":{"man_made":"windmill"},"Q97457858":{"building":"yes"},"Q97459036":{"building":"yes"},"Q97466153":{"historic":"monument"},"Q97579590":{"amenity":"place_of_worship","religion":"christian","building":"monastery"},"Q98116669":0,"Q98280550":0,"Q98795663":{"building":"palace"},"Q98929991":-1,"Q102202066":0,"Q106713297":{"building":"yes"},"Q107175707":{"amenity":"place_of_worship","religion":"christian"},"Q107463945":{"building":"yes"},"Q107690284":-1,"Q107690900":0,"Q107691554":0,"Q107928374":{"amenity":"place_of_worship","religion":"christian","building":"monastery"},"Q107990777":0,"Q107990794":0,"Q107992622":0,"Q108532108":{"amenity":"place_of_worship","religion":"christian"},"Q109106151":{"tourism":"zoo"},"Q110142962":{"building":"yes"},"Q110227148":{"building":"yes"},"Q111236457":{"building":"yes"},"Q111594067":{"building":"yes"},"Q112971684":{"historic":"castle"},"Q113150763":{"building":"yes"},"Q113377182":{"building":"yes"},"Q113542480":{"building":"yes"},"Q113672898":{"building":"yes"},"Q114782406":{"railway":"station","_tren":1},"Q116214645":{"amenity":"place_of_worship","religion":"christian","building":"monastery"},"Q116281018":{"man_made":"bridge"},"Q116445901":-1,"Q116612464":{"building":"yes"},"Q116651321":0,"Q116798230":{"historic":"ruins"},"Q117025897":-1,"Q117466514":{"historic":"castle"},"Q117531692":0,"Q118496241":{"building":"yes"},"Q118496730":{"building":"yes"},"Q118896406":{"building":"skyscraper"},"Q118945868":{"building":"yes"},"Q126195053":{"tourism":"museum"},"Q130261443":0,"Q130314369":{"leisure":"stadium","sport":"bullfighting"},"Q130314383":{"leisure":"stadium","sport":"bullfighting"},"Q130483146":{"building":"yes"},"Q130485378":{"building":"yes"},"Q131322997":{"historic":"castle"},"Q131415018":-1,"Q132296770":{"amenity":"place_of_worship","religion":"christian","building":"monastery"},"Q132775036":{"man_made":"bridge"},"Q132775038":{"man_made":"bridge"},"Q132795106":{"man_made":"bridge"},"Q132796871":{"man_made":"bridge"},"Q133699310":-1,"Q133747929":{"amenity":"place_of_worship","religion":"christian"},"Q133842279":0,"Q133884822":{"amenity":"place_of_worship","religion":"christian"},"Q134082452":-1,"Q135645306":{"historic":"memorial"},"Q136703445":{"historic":"memorial"},"Q136707034":{"historic":"ruins"},"Q138841901":{"leisure":"stadium"},"Q141215109":{"man_made":"windmill"},"Q141478191":{"historic":"site"},"Q751876":{"building":"palace"}};
  const DEC_USO = new Set(["Q3914","Q11315","Q16917","Q22995","Q27686","Q38723","Q40357","Q41253","Q77115","Q108696","Q131263","Q131734","Q133215","Q136689","Q137655","Q156362","Q157963","Q162633","Q166118","Q180370","Q180958","Q181623","Q182060","Q190928","Q205495","Q209465","Q210999","Q218653","Q233324","Q245016","Q256020","Q383092","Q385557","Q385994","Q423208","Q478986","Q494230","Q494829","Q597052","Q604177","Q607241","Q608152","Q635719","Q654772","Q656720","Q721931","Q726929","Q811177","Q828310","Q830528","Q837999","Q859247","Q897399","Q897403","Q917182","Q918088","Q1021290","Q1021645","Q1047832","Q1059324","Q1068623","Q1137809","Q1143635","Q1206714","Q1228895","Q1244442","Q1251750","Q1254933","Q1307276","Q1329623","Q1341387","Q1352795","Q1362225","Q1378975","Q1498804","Q1663017","Q1745026","Q1757063","Q1763828","Q1774898","Q1874098","Q1929784","Q1974804","Q2094954","Q2230431","Q2298412","Q2385804","Q2387974","Q2388635","Q2424154","Q2519340","Q2680291","Q2918795","Q2945282","Q2948561","Q2996615","Q3325635","Q3328296","Q3571153","Q3807410","Q4698330","Q4946461","Q5119518","Q5341295","Q5761513","Q5847637","Q6164226","Q7432476","Q7579839","Q8341886","Q8536775","Q8570536","Q9049015","Q9158768","Q9294168","Q10273077","Q10922451","Q11396180","Q11755880","Q11913502","Q12156440","Q12622609","Q13032118","Q13402009","Q13883136","Q14911880","Q15911738","Q16517620","Q16620760","Q18663765","Q18691599","Q18761864","Q19844914","Q22713629","Q23002042","Q23002054","Q29628876","Q39364723","Q40887650","Q42908058","Q47775614","Q56713714","Q63099748","Q64578911","Q96086399","Q97459036","Q110142962","Q111236457","Q111594067","Q113542480","Q116612464","Q118496241","Q118496730","Q118945868","Q130483146","Q130485378"]);
  // </decididas>
  // <correcciones> (generado por scripts/pois/correcciones.mjs desde scripts/pois/correcciones.json: no editar a mano)
  const CORR = {"Q32823":{"f":1},"Q171406":{"f":1,"m":0},"Q239935":{"t":"Atracción"},"Q308963":{"f":1,"m":0},"Q383568":{"f":1,"m":0},"Q422192":{"f":1},"Q429192":{"m":1},"Q546824":{"f":1,"m":0},"Q670077":{"f":1},"Q858907":{"t":"Patrimonio","m":1},"Q934927":{"f":1},"Q978306":{"m":1},"Q1108897":{"m":1},"Q1138274":{"f":1},"Q1229996":{"f":1,"m":0},"Q1232180":{"f":1,"m":0},"Q1423431":{"f":1},"Q1526659":{"t":"Ruinas"},"Q1747710":{"f":1},"Q1779244":{"m":1},"Q1862973":{"m":1},"Q2033759":{"m":1},"Q2376668":{"t":"Iglesia"},"Q2397861":{"t":"Lugar histórico"},"Q2403860":{"t":"Palacio"},"Q2452989":{"t":"Torre / Puerta"},"Q2634180":{"t":"Museo"},"Q2727884":{"f":1,"m":0},"Q2742602":{"m":0},"Q2877169":{"f":1},"Q2943850":{"t":"Lugar histórico"},"Q3045538":{"f":1},"Q3062297":{"f":1},"Q3087671":{"t":"Mirador"},"Q3088107":{"f":1},"Q3094251":{"f":1},"Q3150769":{"m":0},"Q3297837":{"f":1},"Q3305605":{"m":1},"Q3328024":{"m":1},"Q3393246":{"t":"Mercado"},"Q3394058":{"f":1},"Q3582357":{"m":1},"Q3732872":{"t":"Patrimonio"},"Q3752643":{"f":1},"Q3754535":{"m":0},"Q3756728":{"m":1},"Q3813753":{"m":0},"Q3823939":{"f":1},"Q3995409":{"t":"Torre / Puerta"},"Q4155961":{"f":1},"Q4502340":{"f":1},"Q4725678":{"m":1},"Q4782598":{"f":1},"Q4893249":{"m":0},"Q4894734":{"m":0},"Q4895634":{"f":1},"Q5016588":{"t":"Torre / Puerta"},"Q5061364":{"f":1},"Q5173302":{"t":"Patrimonio"},"Q5400548":{"f":1},"Q5400839":{"f":1},"Q5555028":{"f":1},"Q5560713":{"t":"Patrimonio"},"Q5561955":{"m":1},"Q5573377":{"m":1},"Q5573747":{"t":"Palacio"},"Q5652553":{"f":1},"Q5669119":{"m":1},"Q5669769":{"t":"Torre / Puerta"},"Q5697221":{"t":"Patrimonio"},"Q5702943":{"f":1},"Q5702966":{"f":1},"Q5703166":{"m":1},"Q5703178":{"t":"Torre / Puerta"},"Q5710444":{"t":"Patrimonio"},"Q5711427":{"t":"Teatro"},"Q5714892":{"f":1},"Q5723507":{"m":1},"Q5728090":{"t":"Biblioteca"},"Q5745842":{"f":1},"Q5747793":{"t":"Ruinas"},"Q5748395":{"t":"Iglesia"},"Q5754464":{"t":"Patrimonio"},"Q5754725":{"t":"Patrimonio"},"Q5755024":{"t":"Patrimonio"},"Q5756286":{"t":"Patrimonio"},"Q5757565":{"m":0},"Q5769475":{"t":"Teatro"},"Q5772212":{"f":1},"Q5812510":{"t":"Ruinas"},"Q5839387":{"t":"Patrimonio"},"Q5871254":{"f":1},"Q5911549":{"t":"Iglesia"},"Q5912788":{"m":1},"Q5912858":{"m":1},"Q5982532":{"t":"Memorial"},"Q6011555":{"t":"Museo"},"Q6012246":{"m":0},"Q6013424":{"f":1},"Q6032863":{"t":"Torre / Puerta"},"Q6032873":{"t":"Ruinas"},"Q6033993":{"f":1},"Q6051891":{"m":1},"Q6057834":{"m":1},"Q6058175":{"t":"Palacio"},"Q6058361":{"m":1},"Q6065696":{"m":1},"Q6083476":{"t":"Torre / Puerta"},"Q6091582":{"f":1},"Q6091748":{"t":"Torre / Puerta"},"Q6107459":{"f":1},"Q6120633":{"f":1},"Q6153784":{"f":1},"Q6163625":{"f":1},"Q6406204":{"m":0},"Q6407112":{"m":0},"Q7121536":{"f":1},"Q7126863":{"m":0},"Q7458071":{"f":1},"Q8210808":{"f":1},"Q8228909":{"m":1},"Q8247492":{"f":1},"Q8342473":{"m":0},"Q8342539":{"m":0},"Q8343569":{"f":1},"Q8486503":{"t":"Monumento"},"Q8560231":{"f":1},"Q8962947":{"t":"Fuente"},"Q8964135":{"f":1},"Q8964298":{"f":1},"Q8964302":{"f":1},"Q8964308":{"t":"Monumento"},"Q9034981":{"t":"Monumento"},"Q9046882":{"m":1},"Q9046960":{"f":1},"Q9046999":{"t":"Ermita / Monasterio"},"Q9054601":{"t":"Teatro"},"Q9092331":{"f":1},"Q11692328":{"m":0},"Q11911031":{"f":1},"Q11916088":{"t":"Ruinas"},"Q11939847":{"f":1},"Q12184921":{"m":0},"Q12255239":{"t":"Patrimonio"},"Q12264649":{"t":"Patrimonio"},"Q14629139":{"f":1},"Q16489307":{"f":1},"Q16518701":{"m":0},"Q16552501":{"m":0},"Q16552534":{"m":0},"Q16624499":{"t":"Patrimonio"},"Q16638090":{"t":"Patrimonio"},"Q17560539":{"m":1},"Q17624410":{"t":"Patrimonio"},"Q18004765":{"t":"Mercado"},"Q18170768":{"f":1},"Q18176780":{"m":0},"Q19367875":{"f":1},"Q19368177":{"m":1},"Q19594049":{"f":1},"Q20015161":{"m":0},"Q20056503":{"t":"Patrimonio"},"Q20105161":{"t":"Ruinas"},"Q22970040":{"m":0},"Q24262958":{"t":"Patrimonio"},"Q24938493":{"f":1},"Q25475190":{"f":1},"Q25475755":{"t":"Patrimonio"},"Q26251945":{"f":1},"Q26874366":{"m":1},"Q28196383":{"f":1},"Q28710825":{"f":1},"Q28710829":{"f":1},"Q28710831":{"f":1},"Q28710833":{"f":1},"Q28710837":{"f":1},"Q28712244":{"f":1},"Q28858541":{"f":1},"Q28976433":{"f":1},"Q29458694":{"m":0},"Q43080083":{"t":"Torre / Puerta"},"Q43150915":{"t":"Torre / Puerta"},"Q43150932":{"t":"Torre / Puerta"},"Q43162212":{"t":"Palacio"},"Q54631347":{"t":"Comercio emblemático"},"Q56223821":{"f":1},"Q56723622":{"t":"Fuente"},"Q66439068":{"f":1},"Q97616611":{"m":1},"Q97632428":{"m":1},"Q97633214":{"t":"Fuente"},"Q97633218":{"t":"Patrimonio"},"Q97639944":{"t":"Patrimonio"},"Q97641885":{"t":"Patrimonio"},"Q97642016":{"f":1},"Q97688631":{"t":"Torre / Puerta"},"Q97688641":{"t":"Torre / Puerta"},"Q98435209":{"f":1},"Q98502495":{"m":1},"Q106989774":{"m":1},"Q115095166":{"t":"Memorial"},"Q117035513":{"t":"Patrimonio"},"Q125174556":{"f":1},"Q140451042":{"f":1},"Q141566464":{"t":"Patrimonio"}};
  // </correcciones>
  // Trato de una clase: primero la decisión explícita (motor definitivo, 28-nov-2026: cada clase decidida, nunca adivinada);
  // si no la hay, la tabla y, por último, la superclase conocida. Devuelve etiquetas, o null si la clase no dice qué es el sitio
  // (una clase «neutra» —«lugar de culto», «sitio histórico», «edificio religioso»— no decide si hay otras; si es la única, se queda
  // el trato de la tabla: con ella sola se perdían la Cúpula de la Cadena o el Po-i-Kalyan. Va en la pasada FLOJA)
  const tratoClase = (c) => (Object.prototype.hasOwnProperty.call(DEC, c) && DEC[c] !== 0 ? (DEC[c] && typeof DEC[c] === 'object' ? DEC[c] : null) : CLS[c] || CLS[auto(c)] || null);
  const esFuera = (c) => DEC[c] === -1;
  const FLOJAS = new Set(['Q4989906']);   // monumento (categoría legal del Bien de Interés Cultural, no lo que es el sitio)
  const floja = (c) => FLOJAS.has(c) || DEC[c] === 0;
  const TREN = new Set([...Object.keys(CLS).filter((c) => CLS[c]._tren && !Object.prototype.hasOwnProperty.call(DEC, c)),
    ...Object.keys(DEC).filter((c) => DEC[c] && DEC[c]._tren)]);
  // opts.guias: { Q: nº de guías de viaje que lo recomiendan } (solo en los generadores de datos: scripts/pois/guias.json). Lo que
  // recomiendan 2+ guías no se descarta por tener pocas Wikipedias ni por estar en la colección de un museo (Manneken Pis, el
  // Monumento a Sibelius: esculturas de la calle inventariadas por un museo) —informe de Gemini (2), ML-C01—
  function parse(json, opts) {
    const out = [], GU = (opts && opts.guias) || {};
    for (const b of (json && json.results && json.results.bindings) || []) {
      if (!b || !b.item || !b.coord) continue;   // (una fila incompleta se salta: no tira la zona entera)
      const q = b.item.value.split('/').pop(), label = b.itemLabel && (PM.limpio ? PM.limpio(b.itemLabel.value) : b.itemLabel.value);
      if (!label || label === q) continue;
      // (fichas sin etiqueta propia que Wikidata nombra con su página de Commons o una lista: «Category:Café Eigel» → «Café
      // Eigel»; «List of buildings on Al-Aqsa» no es un lugar)
      if (/^(list of|lista de|liste des?|liste der|elenco d)\s/i.test(label)) continue;
      const name = capital(label.replace(/^(category|categoría|categoria|catégorie|kategorie|kategoria):\s*/i, ''));
      if (!name) continue;
      // corrección a mano de ESTE lugar (scripts/pois/correcciones.json): «no es un lugar del juego» gana a todo
      const corr = Object.prototype.hasOwnProperty.call(CORR, q) ? CORR[q] : null;
      if (corr && corr.f) continue;
      const m = /Point\(([-\d.]+) ([-\d.]+)\)/.exec(b.coord.value);
      if (!m) continue;
      const hers = (b.her && b.her.value || '').split(',').filter(Boolean), cls = (b.cls && b.cls.value || '').split(',').filter(Boolean);
      // (la protección también puede venir en la propia clase: La Giralda es «Monumento (España)», subclase de Bien de Interés
      // Cultural, sin el dato de protección aparte —clases-auto.js, HER_AUTO—)
      for (const c of cls) { const h = HER3.has(c) || HER2.has(c) ? c : herAuto(c); if (h && !hers.includes(h)) hers.push(h); }
      const her = hers.length > 0;
      const wp = +(b.wp && b.wp.value) || 0;
      // metro, tranvía, barrios, cuadros, cascos antiguos (una plaza que Wikidata da también como barrio —Times Square— sí)
      // (y una estación subterránea que también es de ferrocarril —Sants— la deciden las reglas de estación; el metro, nunca)
      const tren = cls.some((c) => TREN.has(c));
      if (cls.some((c) => NO_CLS.has(c) && !(c === 'Q123705' && (cls.includes('Q174782') || cls.includes('Q181368'))) && !(c === 'Q22808403' && tren))) continue;
      if (cls.some((c) => METRO.has(c)) && !cls.some((c) => TREN.has(c) && !TREN_SUBTERRANEO.has(c))) continue;
      if (cls.some((c) => NOCTURNOS.has(c)) && !hers.length && wp < NOCTURNO_WP) continue;
      if (/^((obras|obres|works|œuvres) (de|of|d['’])|zonas? hist[oó]ricas?)/i.test(name)) continue;   // (fichas UNESCO: «Obras de Antoni Gaudí», «Zonas históricas de Estambul»: cada lugar sale por su cuenta)
      if (cls.includes('Q1497375') && /,| y | e | and | et | i /.test(name)) continue;   // conjunto de varios monumentos (cada uno sale por su cuenta)
      // varias clases: gana la más específica por un orden FIJO (antes, la primera que llegara: Wikidata no garantiza
      // el orden y el Foro Romano salía como «iglesia»; y dos móviles podían clasificar distinto el mismo sitio)
      let tags = null, best = 1e9;
      // (una clase que la tabla no conoce, por la que conoce de la que es subclase en Wikidata: «torre campanario de iglesia» →
      // campanario → torre. La tabla sale de scripts/pois/clases-auto.mjs —www/js/clases-auto.js—. Sin ella se perdían La
      // Giralda, Manneken Pis, el Redentore… —informe de Gemini (2), ML-C01—)
      // (las clases FLOJAS —«monumento» de la categoría legal del BIC— solo cuentan si ninguna otra dice qué es el sitio: una
      // casona o una casa fortificada protegidas son eso, no un «Monumento» —Casa Morell, Torre Gorgot—)
      for (const flojas of [false, true]) {
        if (tags) break;
        for (const c of cls) { if (floja(c) !== flojas) continue; const tg = tratoClase(c); if (!tg) continue; const r = rango(tg); if (r < best || (r === best && tags && c < tags.__c)) { best = r; tags = Object.assign({ __c: c }, tg); } }
      }
      if (tags) delete tags.__c;
      // (con un tipo corregido a mano, el lugar entra aunque sus clases no digan nada: el tipo lo pone _tipo)
      if (corr && corr.t && (!tags || tags.building === 'yes')) tags = { historic: 'monument' };
      // (un antiguo monasterio que hoy es mezquita —Zeyrek, Koca Mustafa Paşa— es la mezquita: lo que el sitio es hoy)
      if (tags && tags.building === 'monastery') {
        const otro = cls.map(tratoClase).find((tg) => tg && tg.amenity === 'place_of_worship' && tg.religion && tg.religion !== 'christian');
        if (otro) tags = Object.assign({}, otro);
      }
      // «recinto deportivo» (Q1076486) ya no es estadio por sí solo (piscinas, golf y circuitos salían «Estadio» —v0.9.35—), pero
      // hay estadios de verdad que Wikidata solo da así (el Montilivi del Girona, la plaza de toros de Tánger): lo dice el nombre
      if (!tags && cls.some((c) => DEPORTE.has(c))) {
        const estadioN = /(^|[\s'’-])(estadi|estadio|est[aá]dio|stadium|stade|stadion|stadio|stadionul|stadyumu?|campo de f[uú]tbol|camp de futbol|camp nou|coliseo|coliseum|ballpark)([\s'’-]|$)/i.test(name);
        if (/^(plaza de toros|pla[çc]a de (toros|braus)|pra[çc]a de touros|bullring)\b/i.test(name)) tags = { leisure: 'stadium', sport: 'bullfighting' };
        else if (estadioN && cls.includes('Q1076486')) tags = { leisure: 'stadium' };
        // (lo que recomiendan las guías o es famoso de verdad se queda: la Escuela Española de Equitación de Viena, el trampolín
        // de Holmenkollen o el Cubo de Agua de Pekín se perdían —tests/guia-oro.mjs—)
        else if ((GU[q] || 0) >= 2 || wp >= 15 || her) tags = estadioN ? { leisure: 'stadium' } : { tourism: 'attraction' };
      }
      // un museo alojado en un palacio, convento/iglesia o fortaleza que se llama museo o galería es un museo
      // (Galeria Uffizi, Museo de Bellas Artes de Sevilla, Museo San Telmo, Museo de San Marcos, Hospital de la Roca)
      if (tags && (tags.building === 'palace' || tags.amenity === 'place_of_worship' || tags.historic === 'monastery' || tags.historic === 'castle' || tags.historic === 'fort')
        && /^(galer[ií]a|galerie|gallery|museo|museu|museum|mus[eé]e|pinacoteca)\b/i.test(name)
        && cls.some((c) => { const tg = tratoClase(c); return tg && tg.tourism === 'museum'; })) tags = { tourism: 'museum' };
      // estaciones de tren: las protegidas, las antiguas y conocidas (Atocha, 1851), las monumentales de autor
      // (Liège-Guillemins, de Calatrava) y las principales de cada gran ciudad; no los apeaderos ni las de barrio
      const anio = b.y && +b.y.value, arq = !!(b.arqs && b.arqs.value);
      // (y las principales de las grandes ciudades, muy conocidas: Sants, Chamartín, Shinjuku)
      if (tags && tags._tren && !her && !((anio && anio < 1930 && wp >= 10) || (arq && wp >= 10) || wp >= 15)) continue;
      // calles emblemáticas (Campos Elíseos, Broadway, La Rambla, Gran Vía, Nevski): las muy conocidas o protegidas; las
      // carreteras, solo las famosísimas. El resto de calles, estrechos, ríos o líneas de tren: no son un sitio que visitar
      // (va antes del descarte siguiente: si no, solo entraban las protegidas y se perdían Broadway o Wall Street)
      const calle = !tags && (cls.some((c) => CALLE.has(c)) ? (wp >= 15 || (her && wp >= 5)) : cls.includes('Q34442') && wp >= 25);
      if (calle) tags = { _calle: 1 };
      // (una clase decidida como calle emblemática pasa por la misma fama que las demás calles)
      else if (tags && tags._calle && !(wp >= 15 || (her && wp >= 5) || (GU[q] || 0) >= 1)) continue;   // (o que recomiende una guía: el Malecón de Murcia)
      // decidida «fuera» y ninguna otra clase le da un tipo: no es un lugar del juego (la valla de Ceuta, un puerto, una sierra),
      // salvo lo protegido y conocido o de guía (el Drago de Icod, el cabo Trafalgar): «lo importante siempre sale»
      if (!tags && cls.some(esFuera) && !(her && (wp >= 8 || (GU[q] || 0) >= 1))) continue;
      if (!tags && !her) continue;                    // ni lugar reconocible ni patrimonio: barrio, empresa, colegio, evento…
      if (!tags && cls.some((c) => AREA.has(c))) continue;   // un estrecho, una calle, un aeropuerto… (aunque sean patrimonio)
      const enGuias = (GU[q] || 0) >= 2;
      // pieza de la colección de un museo (la Venus de Milo, los Mármoles de Elgin); lo que está en la calle y cita una guía, no
      // (el obelisco de Bernini de la Piazza della Minerva)
      if (b.coll && (!tags || tags.historic === 'monument' || tags.tourism === 'artwork') && !((GU[q] || 0) >= 1)) continue;
      // (un edificio de uso —sala multiusos, filmoteca— que recomienda una guía o es famoso de verdad: atracción —el Ágora de Valencia—)
      // (nunca un centro de enseñanza o militar: las academias militares de Moscú o París no son atracciones)
      if (tags && tags.building === 'yes' && !her && cls.some((c) => DEC_USO.has(c)) && ((GU[q] || 0) >= 1 || wp >= 15)
        && !/acad[eé]m|colegio|col[·.]?legi|escuela|escola|instituto?|institut|school|college|universi|lyc[eé]e|gymnasium|seminar|militar|military|defen[cs]e/i.test(name)) tags = { tourism: 'attraction' };
      // (y un edificio sin protección que recomiendan 2+ guías tampoco se pierde: la mansión Cheong Fatt Tze de Penang, la
      // cripta arqueológica de San Vicente Mártir de Valencia —tests/guia-oro.mjs—)
      else if (tags && tags.building === 'yes' && !her && (GU[q] || 0) >= 2) tags = { tourism: 'attraction' };
      if (tags && tags.building === 'yes' && !her) continue;
      if (!her && wp < 2 && !enGuias) continue;                   // sin protección y casi sin artículos: poco conocido (cines cerrados, etc.)
      if (DULL.test(name) && wp < 2) continue;
      const t = Object.assign({ historic: 'building' }, tags && tags.building !== 'yes' ? tags : {}, { name, wikidata: q, _wp: wp });
      delete t._tren;
      // (un estadio no se resta puntos por ser instalación deportiva —Q1076486 está en las dos tablas—; y si hay varios usos,
      // siempre el mismo, no el que llegue primero de Wikidata —informe de Gemini (2)—)
      // (ni un parque o una atracción que además son recinto deportivo: Parker's Piece de Cambridge, la Escuela Española de Equitación)
      const usos = cls.map((c) => USO[c] || (DEC_USO.has(c) ? 'otro' : null)).filter((u) => u && !(u === 'deporte' && (t.leisure === 'stadium' || t.leisure === 'park' || t.tourism === 'attraction'))).sort();
      if (usos.length) t._uso = usos[0];
      if (b.visit && +b.visit.value) t._vis = Math.round(+b.visit.value);   // visitantes al año (museos, monumentos…)
      if (cls.includes('Q570116')) t._atr = 1;                            // catalogado como atracción turística
      if (tags && tags.building === 'yes') t.building = 'yes';
      if (her) { t.heritage = 'yes'; t._her = herLevel(hers); }
      if (b.y && +b.y.value) t.start_date = String(+b.y.value);
      if (arq) t._arq = 1;                                        // obra de un arquitecto conocido (P84)   // año de fundación (comercios centenarios)
      if (corr) { if (corr.t) t._tipo = corr.t; if (corr.m === 1 || corr.m === 0) t._must = corr.m; }
      out.push({ type: 'node', id: q, lat: +(+m[2]).toFixed(6), lon: +(+m[1]).toFixed(6), tags: t });
    }
    return out;
  }

  async function fetchBox(s, w, n, e, fetchFn) {
    const url = 'https://query.wikidata.org/sparql?format=json&query=' + encodeURIComponent(query(s, w, n, e));
    const r = await (fetchFn || fetch)(url, { headers: { Accept: 'application/sparql-results+json' } });
    if (!r.ok) throw new Error('Wikidata HTTP ' + r.status);
    return parse(await r.json());
  }

  async function fetchTop(s, w, n, e, minSl, fetchFn) {
    const url = 'https://query.wikidata.org/sparql?format=json&query=' + encodeURIComponent(topQuery(s, w, n, e, minSl));
    const r = await (fetchFn || fetch)(url, { headers: { Accept: 'application/sparql-results+json' } });
    if (!r.ok) throw new Error('Wikidata HTTP ' + r.status);
    return parse(await r.json()).sort((a, b) => b.tags._wp - a.tags._wp);   // de más a menos conocido
  }

  const api = { fetchBox, fetchTop, parse, query, topQuery, idsQuery, patrimonioQuery, CLS, NO_CLS, AREA, CALLE, HER2, HER3 };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else { root.PM = root.PM || {}; root.PM.wikidata = api; }
})(typeof window !== 'undefined' ? window : globalThis);
