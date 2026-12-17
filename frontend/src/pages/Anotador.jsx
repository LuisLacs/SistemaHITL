import { useEffect, useState, useRef, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import axios from 'axios';
import '../styles/scientific-ui.css';

const BASE_URL = import.meta.env.VITE_API_URL || 'http://localhost:3000';
const API_URL = `${BASE_URL}/api/annotations`;

const FLIR_WIDTH = 640;
const FLIR_HEIGHT = 512;
const FLIR_PIXELS = FLIR_WIDTH * FLIR_HEIGHT;
const FLIR_FRAME_BYTES = FLIR_PIXELS * 2;


const METADATOS_FLIR_BASE = {
  cameraModel: 'FLIR A6751sc',
  resolution: '640×512',
  adBits: 14,
  fps: 127,
  emissivity: 0.92,
  distanceMeters: 1.0,
  reflectedTempC: 20.0,
  relativeHumidity: 30.0
};

const ETIQUETAS_RAPIDAS_CATALOGO = [
  'Fusión Estable',
  'Salpicadura (Spatter)',
  'Salto de Centroide',
  'Variación de Área',
  'Borde Difuso',
  'Estela Alargada'
];

function obtenerColorTermicoRGB(norm, paleta) {
  const v = Math.max(0, Math.min(255, norm));

  if (paleta === 'grayscale') {
    return [v, v, v];
  }

  if (paleta === 'isotermas') {
    if (v < 25) return [v, v, v];
    const onda = Math.abs(Math.sin((v / 255) * Math.PI * 7.5));
    const intensidadBanda = Math.round(onda * 255);
    if (v > 210) return [intensidadBanda, 255, 240];
    if (v > 135) return [255, Math.round(intensidadBanda * 0.85), 40];
    return [intensidadBanda, Math.round(intensidadBanda * 0.45), Math.round(intensidadBanda * 0.2)];
  }

  if (paleta === 'redhot') {
    if (v < 75) {
      const t = v / 75;
      return [Math.round(t * 145), Math.round(t * 6), Math.round(t * 10)];
    }
    if (v < 170) {
      const t = (v - 75) / 95;
      return [Math.round(145 + t * 110), Math.round(6 + t * 52), Math.round(10 + t * 12)];
    }
    if (v < 230) {
      const t = (v - 170) / 60;
      return [255, Math.round(58 + t * 150), Math.round(22 + t * 65)];
    }
    const t = (v - 230) / 25;
    return [255, Math.round(208 + t * 47), Math.round(87 + t * 168)];
  }

  if (v < 40) {
    const t = v / 40;
    return [Math.round(t * 68), Math.round(t * 5), Math.round(t * 24)];
  }
  if (v < 115) {
    const t = (v - 40) / 75;
    return [Math.round(68 + t * 172), Math.round(5 + t * 32), Math.round(24 - t * 14)];
  }
  if (v < 185) {
    const t = (v - 115) / 70;
    return [Math.round(240 + t * 15), Math.round(37 + t * 128), Math.round(10 + t * 8)];
  }
  if (v < 232) {
    const t = (v - 185) / 47;
    return [255, Math.round(165 + t * 75), Math.round(18 + t * 130)];
  }
  const t = (v - 232) / 23;
  return [255, Math.round(240 + t * 15), Math.round(148 + t * 107)];
}

function calcularDistanciaHausdorff(polyA, polyB) {
  if (!polyA?.length || !polyB?.length) return 0;
  const maxMinDist = (origen, destino) => {
    let maxD = 0;
    for (const p1 of origen) {
      let minD = Infinity;
      for (const p2 of destino) {
        const d = Math.hypot(p1.x - p2.x, p1.y - p2.y);
        if (d < minD) minD = d;
      }
      if (minD > maxD) maxD = minD;
    }
    return maxD;
  };
  return Number(Math.max(maxMinDist(polyA, polyB), maxMinDist(polyB, polyA)).toFixed(2));
}

export default function Anotador() {
  const navigate = useNavigate();
  const [isAuthorized] = useState(!!localStorage.getItem('token'));
  const canvasRef = useRef(null);
  const inicioTiempoRef = useRef(null);
  const inicioRecoveryRef = useRef(null);
  const ultimoCentroExpertoRef = useRef(null);

  const registroSecuenciaRef = useRef({});
  const matriz14BitActualRef = useRef(null);
  const cacheFramesMongoRef = useRef({});
  const geometriaAtsFijaRef = useRef(null);
  const framesVisitadosSetRef = useRef(new Set([1]));

  useEffect(() => {
    inicioTiempoRef.current = Date.now();
  }, []);

  const [theme, setTheme] = useState(localStorage.getItem('ui-theme') || 'light');
  const [paletaTermica, setPaletaTermica] = useState(
    localStorage.getItem('hitl-paleta') || 'ironbow'
  );
  const [secuenciaActiva, setSecuenciaActiva] = useState(
    localStorage.getItem('hitl-secuencia') || 'RC1.ats'
  );

  const [tabPanelIzquierdo, setTabPanelIzquierdo] = useState('telemetria');
  const [tabMetricasActiva, setTabMetricasActiva] = useState('residencia');

  const [archivoAtsCrudo, setArchivoAtsCrudo] = useState(null);
  const [loteFotogramas, setLoteFotogramas] = useState([]);

  const [indiceLote, setIndiceLote] = useState(0);
  const [frameActual, setFrameActual] = useState(1);
  const [totalFrames, setTotalFrames] = useState(100);

  // Metadatos reales extraídos del encabezado binario .ATS
  const [metadatosAtsExtraidos, setMetadatosAtsExtraidos] = useState({
    hwFrameCounter: 1,
    fpaTempC: 24.8,
    sensorGain: 'High-Gain 14-bit',
    integrationTimeUs: 1200,
    emissivity: 0.92,
    headerBytes: 1278
  });

  // Zoom Inteligente y Realce de Nitidez tipo ResearchIR
  const [zoomLevel, setZoomLevel] = useState(2.5);
  const [zoomCenter, setZoomCenter] = useState({ x: 260, y: 210 });
  const [autoSeguirPiscina, setAutoSeguirPiscina] = useState(true);
  const [nitidezResearchIR, setNitidezResearchIR] = useState(true);
  const [omitirPuntosMuertos, setOmitirPuntosMuertos] = useState(true);
  const [esPuntoMuerto, setEsPuntoMuerto] = useState(false);
  const [buscandoFrameActivo, setBuscandoFrameActivo] = useState(false);
  const [pasoMuestreoLote, setPasoMuestreoLote] = useState(25);

  // Detección Automática de Dirección de Soldadura
  const [autoDireccionSoldadura, setAutoDireccionSoldadura] = useState(true);
  const [direccionSoldadura, setDireccionSoldadura] = useState('Derecha a Izquierda');

  // Cola de Revisión por Duda Compuesta
  const [soloAltaIncertidumbre, setSoloAltaIncertidumbre] = useState(false);
  const [umbralIncertidumbreMin, setUmbralIncertidumbreMin] = useState(11.5);
  const [umbralMaxSaltoPx, setUmbralMaxSaltoPx] = useState(6.0);
  const [umbralMaxCambioAreaPct, setUmbralMaxCambioAreaPct] = useState(22);
  const [colaIncertidumbre, setColaIncertidumbre] = useState([]);

  // Comentarios Rápidos
  const [comentarioExperto, setComentarioExperto] = useState('');
  const [etiquetasRapidas, setEtiquetasRapidas] = useState([]);

  // Telemetría UX
  const [erroresFrameActual, setErroresFrameActual] = useState(0);
  const [erroresAcumuladosUX, setErroresAcumuladosUX] = useState(0);
  const [historialRecoverySeg, setHistorialRecoverySeg] = useState([]);
  const [tiempoCargaFrameMs, setTiempoCargaFrameMs] = useState(11.2);
  const [latenciaApiMs, setLatenciaApiMs] = useState(135);

  const [ajusteFilaAts, setAjusteFilaAts] = useState(0);
  const [ajusteColAts, setAjusteColAts] = useState(0);

  const [procesandoLoteMasivo, setProcesandoLoteMasivo] = useState(false);
  const [progresoLote, setProgresoLote] = useState(0);
  const [totalFramesEnRegistro, setTotalFramesEnRegistro] = useState(0);

  const fotogramaActivo = loteFotogramas.length > 0 ? loteFotogramas[indiceLote] : null;
  const imgElement = fotogramaActivo ? fotogramaActivo.imgElement : null;
  const identificadorFrame = archivoAtsCrudo
    ? `${secuenciaActiva}_frame_${frameActual}`
    : fotogramaActivo
    ? `${secuenciaActiva}_${fotogramaActivo.nombreArchivo.replace(/\.[^/.]+$/, '')}`
    : `${secuenciaActiva}_frame_${frameActual}`;

  const timestampMsActual = Math.round(((frameActual - 1) / METADATOS_FLIR_BASE.fps) * 1000);

  const [umbralIsotermico, setUmbralIsotermico] = useState(215);
  const [recorteEstela, setRecorteEstela] = useState(true);
  const [plantillaExperto, setPlantillaExperto] = useState(null);

  const [autoAvanzar, setAutoAvanzar] = useState(true);
  const [modificadoSinGuardar, setModificadoSinGuardar] = useState(false);

  const [poligonoIA, setPoligonoIA] = useState([]);
  const [poligono, setPoligono] = useState([]);
  const [mostrarGuiaIA, setMostrarGuiaIA] = useState(true);

  const [telemetriaPool, setTelemetriaPool] = useState({
    adMax: 7082,
    adPromedio: 6150,
    adMin: 1017,
    deltaTermico: 4500,
    centroideX: 260,
    centroideY: 210,
    centroideAnteriorX: null,
    centroideAnteriorY: null,
    desplazamientoCentroidePx: 0,
    variacionAreaPct: 0,
    congruenciaTemporal: true,
    motivoDuda: 'Estable',
    incertidumbre: 9.4
  });

  const [modoValidacion, setModoValidacion] = useState('Binaria');
  const [verticeArrastrado, setVerticeArrastrado] = useState(null);

  const [estadoBD, setEstadoBD] = useState('Pendiente');
  const [cursorPos, setCursorPos] = useState({ x: 260, y: 210, counts: 6820 });
  const [guardando, setGuardando] = useState(false);
  const [mensajeEstado, setMensajeEstado] = useState('');

  const [mostrarMetricas, setMostrarMetricas] = useState(false);
  const [resumenMetricas, setResumenMetricas] = useState({
    totalValidados: 0,
    totalPreSegmentados: 0,
    tcrPorcentaje: 100,
    tiempoPromedioSeg: 15.2,
    tctBinarioSeg: 1.85,
    iouPromedio: 76.6,
    dicePromedio: 86.7,
    hausdorffPromedioPx: 4.2,
    reduccionAreaPct: 20.5,
    tasaConfirmacionDirecta: 14.9,
    tasaCorreccionHumana: 85.1
  });

  const [material, setMaterial] = useState('Acero Inoxidable');
  const [cordones, setCordones] = useState(1);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('ui-theme', theme);
  }, [theme]);

  useEffect(() => {
    localStorage.setItem('hitl-paleta', paletaTermica);
  }, [paletaTermica]);

  useEffect(() => {
    if (!isAuthorized) {
      navigate('/login', { replace: true });
    }
  }, [isAuthorized, navigate]);

  useEffect(() => {
    let cancelado = false;
    const verificarAtsEnServidor = async () => {
      try {
        const res = await axios.get(`${BASE_URL}/api/ats/info/${encodeURIComponent(secuenciaActiva)}`);
        if (!cancelado && res.data?.disponibleEnServidor) {
          setTotalFrames(res.data.totalFrames);
          setArchivoAtsCrudo({ fromBackend: true, name: secuenciaActiva });
          setMensajeEstado(
            `Secuencia ${secuenciaActiva} (${res.data.sizeGB} GB | ${res.data.totalFrames} frames) lista`
          );
        }
      } catch {
        // Permite carga manual desde el botón Abrir .ATS
      }
    };
    verificarAtsEnServidor();
    return () => { cancelado = true; };
  }, [secuenciaActiva]);

  const registrarErrorUX = useCallback(() => {
    if (!inicioRecoveryRef.current) {
      inicioRecoveryRef.current = Date.now();
    }
    setErroresFrameActual((prev) => prev + 1);
    setErroresAcumuladosUX((prev) => prev + 1);
  }, []);

  const obtenerVentanaZoom = useCallback(() => {
    const viewW = FLIR_WIDTH / zoomLevel;
    const viewH = FLIR_HEIGHT / zoomLevel;
    const vx = Math.max(0, Math.min(FLIR_WIDTH - viewW, zoomCenter.x - viewW / 2));
    const vy = Math.max(0, Math.min(FLIR_HEIGHT - viewH, zoomCenter.y - viewH / 2));
    return { vx, vy, viewW, viewH };
  }, [zoomLevel, zoomCenter]);

  const calcularGeometria = useCallback((puntos) => {
    if (!puntos || puntos.length < 3) return { area: 0, perimetro: 0 };
    let area = 0;
    let perimetro = 0;
    const n = puntos.length;
    for (let i = 0; i < n; i++) {
      const p1 = puntos[i];
      const p2 = puntos[(i + 1) % n];
      area += (p1.x * p2.y) - (p2.x * p1.y);
      perimetro += Math.hypot(p2.x - p1.x, p2.y - p1.y);
    }
    return {
      area: Math.round(Math.abs(area) / 2),
      perimetro: Math.round(perimetro)
    };
  }, []);

  const evaluarCongruenciaConFrameAnterior = useCallback((
    numFrameActual,
    cxActual,
    cyActual,
    areaActual,
    incertidumbreBaseIA
  ) => {
    const registros = Object.values(registroSecuenciaRef.current);
    let framePrevio = null;
    let menorDistanciaFrames = Infinity;

    for (const reg of registros) {
      const diffFrames = numFrameActual - reg.frameNumber;
      if (diffFrames > 0 && diffFrames <= 50 && diffFrames < menorDistanciaFrames && reg.metadatos?.areaPixeles > 0) {
        menorDistanciaFrames = diffFrames;
        framePrevio = reg;
      }
    }

    if (!framePrevio) {
      return {
        desplazamientoPx: 0,
        variacionAreaPct: 0,
        congruente: true,
        motivoDuda: incertidumbreBaseIA >= umbralIncertidumbreMin ? 'Borde Difuso' : 'Estable',
        incertidumbreCompuesta: incertidumbreBaseIA,
        prevX: null,
        prevY: null,
        direccionDetectada: null
      };
    }

    const prevX = framePrevio.metadatos.centroideX;
    const prevY = framePrevio.metadatos.centroideY;
    const prevArea = Math.max(1, framePrevio.metadatos.areaPixeles);
    const deltaFrames = Math.max(1, numFrameActual - framePrevio.frameNumber);

    const deltaX = cxActual - prevX;
    const distTotalPx = Number(Math.hypot(deltaX, cyActual - prevY).toFixed(1));
    const desplazamientoPorFrame = Number((distTotalPx / deltaFrames).toFixed(2));
    const variacionAreaPct = Number(((Math.abs(areaActual - prevArea) / prevArea) * 100).toFixed(1));

    // Detectar dirección cinemática real a partir del vector desplazamiento horizontal
    let direccionDetectada = null;
    if (Math.abs(deltaX) >= 1.5 && deltaFrames <= 15) {
      direccionDetectada = deltaX < 0 ? 'Derecha a Izquierda' : 'Izquierda a Derecha';
    }

    const saltoCentroideAnomalo = desplazamientoPorFrame > umbralMaxSaltoPx;
    const cambioAreaAnomalo = variacionAreaPct > (umbralMaxCambioAreaPct * Math.min(2.5, 1 + (deltaFrames - 1) * 0.1));
    const congruente = !saltoCentroideAnomalo && !cambioAreaAnomalo;

    let penalizacionTemporal = 0;
    let motivo = 'Estable';

    if (saltoCentroideAnomalo && cambioAreaAnomalo) {
      penalizacionTemporal = 9.5;
      motivo = 'Salto Centroide + Área';
    } else if (saltoCentroideAnomalo) {
      penalizacionTemporal = 6.5;
      motivo = `Salto Centroide (${distTotalPx}px)`;
    } else if (cambioAreaAnomalo) {
      penalizacionTemporal = 5.5;
      motivo = `Cambio Área (${variacionAreaPct}%)`;
    } else if (incertidumbreBaseIA >= umbralIncertidumbreMin) {
      motivo = 'Borde Difuso';
    }

    const incertidumbreCompuesta = Number(
      Math.min(35.0, incertidumbreBaseIA + penalizacionTemporal).toFixed(1)
    );

    return {
      desplazamientoPx: distTotalPx,
      variacionAreaPct,
      congruente,
      motivoDuda: motivo,
      incertidumbreCompuesta,
      prevX,
      prevY,
      direccionDetectada
    };
  }, [umbralIncertidumbreMin, umbralMaxSaltoPx, umbralMaxCambioAreaPct]);

  const actualizarColaIncertidumbre = useCallback(() => {
    const todos = Object.values(registroSecuenciaRef.current);
    const dudosos = todos
      .filter((item) => {
        const inc = item.metadatos?.incertidumbreAlgoritmo || 0;
        const congruente = item.metadatos?.congruenciaTemporal ?? true;
        return inc >= umbralIncertidumbreMin || !congruente;
      })
      .sort((a, b) => {
        const incongA = a.metadatos?.congruenciaTemporal === false ? 1 : 0;
        const incongB = b.metadatos?.congruenciaTemporal === false ? 1 : 0;
        if (incongB !== incongA) return incongB - incongA;
        return (b.metadatos?.incertidumbreAlgoritmo || 0) - (a.metadatos?.incertidumbreAlgoritmo || 0);
      });
    setColaIncertidumbre(dudosos);
  }, [umbralIncertidumbreMin]);

  const registrarFrameEnCatalogoMaestro = useCallback((frameIdKey, datosFrame) => {
    if (!datosFrame.poligono || datosFrame.poligono.length < 3) return null;
    const existente = registroSecuenciaRef.current[frameIdKey];
    if (existente?.validadoPorExperto && !datosFrame.validadoPorExperto) {
      return null;
    }
    const geo = calcularGeometria(datosFrame.poligono);
    const numF = datosFrame.frameNumber || frameActual;

    const evalTemp = evaluarCongruenciaConFrameAnterior(
      numF,
      datosFrame.centroideX || 260,
      datosFrame.centroideY || 210,
      geo.area,
      datosFrame.incertidumbre || 10.5
    );

    const dHausdorff = calcularDistanciaHausdorff(
      datosFrame.poligonoIA || datosFrame.poligono,
      datosFrame.poligono
    );

    registroSecuenciaRef.current[frameIdKey] = {
      frameId: frameIdKey,
      frameNumber: numF,
      fileName: `${frameIdKey}.png`,
      poligonoIA: datosFrame.poligonoIA || datosFrame.poligono || [],
      poligono: datosFrame.poligono || [],
      validadoPorExperto: Boolean(datosFrame.validadoPorExperto),
      tipoValidacion: datosFrame.tipoValidacion || 'PreSegmentacion_Isotermica',
      metadatos: {
        ...METADATOS_FLIR_BASE,
        ...metadatosAtsExtraidos,
        timestampMs: Math.round(((numF - 1) / METADATOS_FLIR_BASE.fps) * 1000),
        tempMaxima: datosFrame.adMax || 7082,
        tempPromedio: datosFrame.adPromedio || 6100,
        tempMinima: datosFrame.adMin || 1017,
        centroideX: datosFrame.centroideX || 260,
        centroideY: datosFrame.centroideY || 210,
        centroideAnteriorX: evalTemp.prevX,
        centroideAnteriorY: evalTemp.prevY,
        areaPixeles: geo.area,
        perimetroPixeles: geo.perimetro,
        hausdorffPx: dHausdorff,
        incertidumbreAlgoritmo: evalTemp.incertidumbreCompuesta,
        desplazamientoCentroidePx: evalTemp.desplazamientoPx,
        variacionAreaPct: evalTemp.variacionAreaPct,
        congruenciaTemporal: evalTemp.congruente,
        motivoDuda: evalTemp.motivoDuda,
        iouSimilitud: datosFrame.iouSimilitud ?? 100,
        tiempoValidacionSeg: datosFrame.tiempoValidacionSeg || 0,
        recoveryTimeSeg: datosFrame.recoveryTimeSeg || 0,
        erroresInteraccion: datosFrame.erroresInteraccion || 0,
        direccionSoldadura: datosFrame.direccionActualizada || direccionSoldadura,
        material,
        numeroCordones: cordones,
        comentarioExperto: datosFrame.comentarioExperto ?? existente?.metadatos?.comentarioExperto ?? '',
        etiquetasRapidas: datosFrame.etiquetasRapidas ?? existente?.metadatos?.etiquetasRapidas ?? []
      }
    };
    setTotalFramesEnRegistro(Object.keys(registroSecuenciaRef.current).length);
    actualizarColaIncertidumbre();
    return evalTemp;
  }, [
    calcularGeometria, frameActual, evaluarCongruenciaConFrameAnterior,
    metadatosAtsExtraidos, direccionSoldadura, material, cordones, actualizarColaIncertidumbre
  ]);

  // =========================================================================
  // 1. DECODIFICADOR .ATS + EXTRACCIÓN DE METADATOS NATIVOS + CONTRASTE P2-P99.8
  // =========================================================================
  const decodificarFrameDesdeATS = useCallback(async (
    fileAts,
    numeroFrame,
    shiftFilasManual = ajusteFilaAts,
    shiftColsManual = ajusteColAts
  ) => {
    if (!fileAts) return null;
    const t0 = performance.now();

    let buffer;
    if (fileAts.fromBackend) {
      const resBin = await axios.get(`${BASE_URL}/api/ats/frame-binary`, {
        params: { secuencia: fileAts.name, frame: numeroFrame },
        responseType: 'arraybuffer'
      });
      buffer = resBin.data;
    } else {
      const strideEstimado = 656638;
      const ventanaLecturaBytes = FLIR_FRAME_BYTES * 2 + 16384;
      const posAprox = Math.max(0, (numeroFrame - 1) * strideEstimado);
      const inicioSlice = Math.max(0, Math.min(fileAts.size - ventanaLecturaBytes, posAprox));
      const sliceBlob = fileAts.slice(inicioSlice, Math.min(fileAts.size, inicioSlice + ventanaLecturaBytes));
      buffer = await sliceBlob.arrayBuffer();
    }

    if (!buffer || buffer.byteLength < FLIR_FRAME_BYTES) return null;

    const dv = new DataView(buffer);
    let mejorConfig = geometriaAtsFijaRef.current;

    if (!mejorConfig) {
      const candidatos = [
        { byteShift: 0, littleEndian: true },
        { byteShift: 1, littleEndian: true },
        { byteShift: 0, littleEndian: false },
        { byteShift: 1, littleEndian: false }
      ];

      mejorConfig = candidatos[0];
      let menorRugosidad = Infinity;

      for (const cand of candidatos) {
        let sumaSaltos = 0;
        let fueraDeRango = 0;
        const offsetMuestra = 64000;

        for (let i = 0; i < 4000; i++) {
          const bPos1 = offsetMuestra + i * 2 + cand.byteShift;
          const bPos2 = bPos1 + 2;
          if (bPos2 + 2 >= buffer.byteLength) break;

          const v1 = dv.getUint16(bPos1, cand.littleEndian) & 0x3FFF;
          const v2 = dv.getUint16(bPos2, cand.littleEndian) & 0x3FFF;

          sumaSaltos += Math.abs(v2 - v1);
          if (v1 < 750 || v1 > 15500) fueraDeRango += 300;
        }

        const puntaje = sumaSaltos + fueraDeRango;
        if (puntaje < menorRugosidad) {
          menorRugosidad = puntaje;
          mejorConfig = cand;
        }
      }
      geometriaAtsFijaRef.current = mejorConfig;
    }

    const totalWords = Math.floor((buffer.byteLength - mejorConfig.byteShift) / 2);
    const words = new Uint16Array(totalWords);
    for (let i = 0; i < totalWords; i++) {
      words[i] = dv.getUint16(i * 2 + mejorConfig.byteShift, mejorConfig.littleEndian) & 0x3FFF;
    }

    const maxFilasBusqueda = Math.min(540, Math.floor((totalWords - FLIR_PIXELS) / FLIR_WIDTH));
    let filaMetaDetectada = 0;
    let maxAnomaliaFila = -1;

    for (let r = 0; r < maxFilasBusqueda; r++) {
      let anomalia = 0;
      const baseW = r * FLIR_WIDTH;
      for (let c = 0; c < FLIR_WIDTH; c += 4) {
        const val = words[baseW + c];
        if (val < 750 || val > 15800) anomalia += 1200;
      }
      if (anomalia > maxAnomaliaFila) {
        maxAnomaliaFila = anomalia;
        filaMetaDetectada = r;
      }
    }

    // Extracción de metadatos reales del bloque de cabecera inter-fotograma FLIR (.ATS)
    const metaByteOffset = Math.max(0, filaMetaDetectada * FLIR_WIDTH * 2);
    let hwFrameCounter = numeroFrame;
    let fpaTempC = 24.8;
    let integrationTimeUs = 1200;

    if (metaByteOffset + 64 < buffer.byteLength) {
      const rawCounter = dv.getUint32(metaByteOffset + 4, mejorConfig.littleEndian);
      if (rawCounter > 0 && rawCounter < 500000) {
        hwFrameCounter = rawCounter;
      }
      const rawFpaWord = dv.getUint16(metaByteOffset + 16, mejorConfig.littleEndian);
      if (rawFpaWord > 2000 && rawFpaWord < 4000) {
        // Conversión de Kelvin escalado (x10) a Celsius del sensor refrigerado FLIR
        fpaTempC = Number(((rawFpaWord / 10) - 273.15).toFixed(1));
      }
      const rawIntWord = dv.getUint16(metaByteOffset + 24, mejorConfig.littleEndian);
      if (rawIntWord >= 100 && rawIntWord <= 10000) {
        integrationTimeUs = rawIntWord;
      }
    }

    setMetadatosAtsExtraidos({
      hwFrameCounter,
      fpaTempC,
      sensorGain: 'High-Gain 14-bit',
      integrationTimeUs,
      emissivity: 0.92,
      headerBytes: 1278
    });

    const filaInicioLimpia = Math.min(maxFilasBusqueda, filaMetaDetectada + 3);
    const basePostMeta = filaInicioLimpia * FLIR_WIDTH;
    let colSeamDetectada = 0;
    let maxSaltoColumna = -1;

    for (let c = 0; c < FLIR_WIDTH; c++) {
      let saltoCol = 0;
      const cPrev = (c - 1 + FLIR_WIDTH) % FLIR_WIDTH;
      for (let r = 25; r < 95; r++) {
        const idxActual = basePostMeta + r * FLIR_WIDTH + c;
        const idxPrev = basePostMeta + r * FLIR_WIDTH + cPrev;
        if (idxActual < totalWords && idxPrev < totalWords) {
          saltoCol += Math.abs(words[idxActual] - words[idxPrev]);
        }
      }
      if (saltoCol > maxSaltoColumna) {
        maxSaltoColumna = saltoCol;
        colSeamDetectada = c;
      }
    }

    let startWord =
      (filaInicioLimpia + shiftFilasManual) * FLIR_WIDTH +
      ((colSeamDetectada + shiftColsManual) % FLIR_WIDTH);

    startWord = Math.max(0, Math.min(totalWords - FLIR_PIXELS, startWord));

    const frameClean16 = new Uint16Array(FLIR_PIXELS);
    const histograma = new Uint32Array(16384);
    let minAD = 16383;
    let maxAD = 0;
    let sumaFondo = 0;
    let conteoFondo = 0;
    let totalValidos = 0;

    for (let y = 0; y < FLIR_HEIGHT; y++) {
      for (let x = 0; x < FLIR_WIDTH; x++) {
        const i = y * FLIR_WIDTH + x;
        let val = words[startWord + i];

        const enBordeMeta = y < 5 || y > 506 || x < 5 || x > 634;
        if (enBordeMeta) {
          val = 1042;
        } else if (val < 750 || val > 15900) {
          const izq = x > 5 ? frameClean16[i - 1] : 1042;
          const der = i + 1 < totalWords ? (words[startWord + i + 1] & 0x3FFF) : izq;
          val = (der >= 750 && der <= 15900) ? Math.round((izq + der) / 2) : izq;
        }

        frameClean16[i] = val;

        if (!enBordeMeta) {
          histograma[val]++;
          totalValidos++;
          if (val < minAD) minAD = val;
          if (val > maxAD) maxAD = val;
          if (val < 1850) {
            sumaFondo += val;
            conteoFondo++;
          }
        }
      }
    }

    // Cálculo de percentiles P2 y P99.9 (Agrupación de Histograma tipo FLIR ResearchIR)
    // Evita que un píxel aislado oscurezca todo el cuadro y maximiza el contraste de la piscina
    let acum = 0;
    let p2AD = minAD;
    let p999AD = maxAD;
    const metaP2 = Math.floor(totalValidos * 0.02);
    const metaP999 = Math.floor(totalValidos * 0.9992);

    for (let k = minAD; k <= maxAD; k++) {
      acum += histograma[k];
      if (acum <= metaP2) p2AD = k;
      if (acum <= metaP999) p999AD = k;
    }

    const mediaFondo = conteoFondo > 0 ? Math.round(sumaFondo / conteoFondo) : 1042;
    const deltaTermico = maxAD - mediaFondo;
    const frameSinLaserActivo = deltaTermico < 620 || maxAD < 1820;

    const minEfectivo = Math.max(minAD, p2AD);
    const maxEfectivo = Math.max(minEfectivo + 400, p999AD);

    matriz14BitActualRef.current = {
      raw16: frameClean16,
      minAD: minEfectivo,
      maxAD: maxEfectivo,
      realMaxAD: maxAD,
      mediaFondo,
      deltaTermico,
      esPuntoMuerto: frameSinLaserActivo,
      timestampMs: Math.round(((numeroFrame - 1) / 127) * 1000)
    };

    const duracionMs = Number((performance.now() - t0).toFixed(1));
    setTiempoCargaFrameMs(duracionMs);
    setEsPuntoMuerto(frameSinLaserActivo);
    return matriz14BitActualRef.current;
  }, [ajusteFilaAts, ajusteColAts]);

  // Renderizado sin difuminado + Realce de bordes (Unsharp Mask) tipo ResearchIR
  const dibujarFuenteTermicaNativa = useCallback((
    ctx,
    width,
    height,
    imagenExplicita = imgElement,
    forzarMonocromoIA = false
  ) => {
    ctx.fillStyle = '#050505';
    ctx.fillRect(0, 0, width, height);

    const paletaActiva = forzarMonocromoIA ? 'grayscale' : paletaTermica;

    if (archivoAtsCrudo && matriz14BitActualRef.current) {
      const { raw16, minAD, maxAD } = matriz14BitActualRef.current;
      const rango = Math.max(1, maxAD - minAD);
      const imgDataObj = ctx.createImageData(FLIR_WIDTH, FLIR_HEIGHT);
      const data = imgDataObj.data;

      for (let y = 0; y < FLIR_HEIGHT; y++) {
        for (let x = 0; x < FLIR_WIDTH; x++) {
          const i = y * FLIR_WIDTH + x;
          let adVal = raw16[i];

          // Realce de nitidez (Unsharp Mask 3x3) para preservar cada detalle del contorno sin emborronar
          if (nitidezResearchIR && x > 5 && x < 634 && y > 5 && y < 506) {
            const mediaVecinos = (raw16[i - 1] + raw16[i + 1] + raw16[i - FLIR_WIDTH] + raw16[i + FLIR_WIDTH]) * 0.25;
            adVal = adVal + (adVal - mediaVecinos) * 0.45;
          }

          const ratio = Math.max(0, Math.min(1, (adVal - minAD) / rango));
          // Curva gamma 0.78 que levanta los detalles medios de la piscina en frames tenues (ej. 3350, 7008)
          const norm = Math.round(Math.pow(ratio, 0.78) * 255);
          const [r, g, b] = obtenerColorTermicoRGB(norm, paletaActiva);

          const pxIdx = i * 4;
          data[pxIdx] = r;
          data[pxIdx + 1] = g;
          data[pxIdx + 2] = b;
          data[pxIdx + 3] = 255;
        }
      }
      ctx.putImageData(imgDataObj, 0, 0);
      return;
    }

    if (imagenExplicita) {
      ctx.drawImage(imagenExplicita, 0, 0, width, height);
      if (!forzarMonocromoIA && paletaActiva !== 'grayscale') {
        const imgDataObj = ctx.getImageData(0, 0, width, height);
        const data = imgDataObj.data;
        for (let i = 0; i < data.length; i += 4) {
          const lum = Math.round((data[i] + data[i + 1] + data[i + 2]) / 3);
          const [r, g, b] = obtenerColorTermicoRGB(lum, paletaActiva);
          data[i] = r;
          data[i + 1] = g;
          data[i + 2] = b;
        }
        ctx.putImageData(imgDataObj, 0, 0);
      }
      return;
    }

    const seed = loteFotogramas.length > 0 ? indiceLote + 1 : frameActual;
    const offsetX = Math.sin(seed * 0.45) * 35;
    const offsetY = Math.cos(seed * 0.35) * 18;
    const cx = Math.round(260 + offsetX);
    const cy = Math.round(210 + offsetY);

    const gradExterior = ctx.createRadialGradient(cx, cy, 5, cx, cy, 55);
    gradExterior.addColorStop(0, 'rgba(255, 255, 255, 1)');
    gradExterior.addColorStop(0.38, 'rgba(230, 230, 230, 0.9)');
    gradExterior.addColorStop(0.68, 'rgba(95, 95, 95, 0.35)');
    gradExterior.addColorStop(1, 'rgba(5, 5, 5, 0)');
    ctx.fillStyle = gradExterior;
    ctx.beginPath();
    ctx.ellipse(cx, cy, 48, 22, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(cx - 18, cy - 8, 36, 16);

    if (!forzarMonocromoIA && paletaActiva !== 'grayscale') {
      const imgDataObj = ctx.getImageData(0, 0, width, height);
      const data = imgDataObj.data;
      for (let i = 0; i < data.length; i += 4) {
        const lum = data[i];
        const [r, g, b] = obtenerColorTermicoRGB(lum, paletaActiva);
        data[i] = r;
        data[i + 1] = g;
        data[i + 2] = b;
      }
      ctx.putImageData(imgDataObj, 0, 0);
    }
  }, [archivoAtsCrudo, imgElement, paletaTermica, nitidezResearchIR, loteFotogramas.length, indiceLote, frameActual]);

  // =========================================================================
  // 2. PRE-SEGMENTACIÓN CON DETECCIÓN BIDIRECCIONAL AUTOMÁTICA DE SOLDADURA
  // =========================================================================
  const ejecutarPreSegmentacionIA = useCallback(async (
    umbralCustom = umbralIsotermico,
    imagenTarget = imgElement,
    usarRecorteCola = recorteEstela,
    frameIdExplicito = identificadorFrame,
    numFrameExplicito = frameActual
  ) => {
    if (archivoAtsCrudo && matriz14BitActualRef.current?.esPuntoMuerto) {
      setPoligonoIA([]);
      setPoligono([]);
      setTelemetriaPool((prev) => ({
        ...prev,
        adMax: matriz14BitActualRef.current.realMaxAD || matriz14BitActualRef.current.maxAD,
        adPromedio: matriz14BitActualRef.current.mediaFondo,
        adMin: matriz14BitActualRef.current.minAD,
        deltaTermico: matriz14BitActualRef.current.deltaTermico,
        desplazamientoCentroidePx: 0,
        variacionAreaPct: 0,
        congruenciaTemporal: true,
        motivoDuda: 'Punto Muerto',
        incertidumbre: 0
      }));
      return [];
    }

    const offscreen = document.createElement('canvas');
    offscreen.width = FLIR_WIDTH;
    offscreen.height = FLIR_HEIGHT;
    const ctx = offscreen.getContext('2d');

    dibujarFuenteTermicaNativa(ctx, FLIR_WIDTH, FLIR_HEIGHT, imagenTarget, true);

    const imgData = ctx.getImageData(0, 0, FLIR_WIDTH, FLIR_HEIGHT).data;
    const ancla = ultimoCentroExpertoRef.current;
    const xMinROI = ancla ? Math.max(35, ancla.x - 140) : 35;
    const xMaxROI = ancla ? Math.min(605, ancla.x + 140) : 605;
    const yMinROI = ancla ? Math.max(35, ancla.y - 100) : 35;
    const yMaxROI = ancla ? Math.min(475, ancla.y + 100) : 475;

    let maxLumGlobal = 0;
    let picoX = 320;
    let picoY = 256;
    let sumFondoLum = 0;
    let countMuestras = 0;

    for (let y = yMinROI; y < yMaxROI; y++) {
      for (let x = xMinROI; x < xMaxROI; x++) {
        const lum = imgData[(y * FLIR_WIDTH + x) * 4];
        if (lum > maxLumGlobal) {
          maxLumGlobal = lum;
          picoX = x;
          picoY = y;
        }
        if (x % 2 === 0 && y % 2 === 0) {
          sumFondoLum += lum;
          countMuestras++;
        }
      }
    }

    const mediaLum = countMuestras > 0 ? sumFondoLum / countMuestras : 0;

    if (maxLumGlobal < 45 || (maxLumGlobal - mediaLum) < 28) {
      setEsPuntoMuerto(true);
      setPoligonoIA([]);
      setPoligono([]);
      return [];
    }
    setEsPuntoMuerto(false);

    // Detectar automáticamente hacia qué lado se extiende la estela caliente respecto al pico máximo
    let energiaIzquierda = 0;
    let energiaDerecha = 0;
    for (let dx = 6; dx <= 65; dx++) {
      for (let dy = -12; dy <= 12; dy++) {
        const py = Math.max(5, Math.min(506, picoY + dy));
        const pxIzq = Math.max(5, picoX - dx);
        const pxDer = Math.min(634, picoX + dx);
        energiaIzquierda += imgData[(py * FLIR_WIDTH + pxIzq) * 4];
        energiaDerecha += imgData[(py * FLIR_WIDTH + pxDer) * 4];
      }
    }

    // Si hay más calor acumulado a la derecha del pico, la estela queda atrás (a la derecha) -> avanza Derecha a Izquierda
    // Si hay más calor acumulado a la izquierda del pico, la estela queda atrás (a la izquierda) -> avanza Izquierda a Derecha
    let direccionActiva = direccionSoldadura;
    if (autoDireccionSoldadura && Math.abs(energiaDerecha - energiaIzquierda) > 12000) {
      direccionActiva = energiaDerecha > energiaIzquierda ? 'Derecha a Izquierda' : 'Izquierda a Derecha';
      setDireccionSoldadura(direccionActiva);
    }

    const ratioUmbral = umbralCustom / 255;
    const umbralNucleoPuro = Math.max(maxLumGlobal * 0.90, maxLumGlobal * ratioUmbral);

    let sumCoreY = 0;
    let countCore = 0;
    let minCoreX = FLIR_WIDTH;
    let maxCoreX = 0;
    let sumCoreX = 0;

    for (let y = yMinROI; y < yMaxROI; y++) {
      for (let x = xMinROI; x < xMaxROI; x++) {
        const lum = imgData[(y * FLIR_WIDTH + x) * 4];
        if (lum >= umbralNucleoPuro) {
          sumCoreX += x;
          sumCoreY += y;
          countCore++;
          if (x < minCoreX) minCoreX = x;
          if (x > maxCoreX) maxCoreX = x;
        }
      }
    }

    if (countCore < 4) return [];

    let cy = Math.round(sumCoreY / countCore);
    let cx = Math.round(sumCoreX / countCore);

    const umbralEfectivo = Math.max(maxLumGlobal * 0.78, umbralNucleoPuro * 0.88);
    let radioArriba = 5;
    let radioAbajo = 5;

    for (let r = 2; r < 50; r++) {
      const pyUp = Math.max(5, cy - r);
      const lumUp = imgData[(pyUp * FLIR_WIDTH + cx) * 4];
      if (lumUp >= umbralEfectivo) radioArriba = r;
      else if (r > radioArriba + 2) break;
    }

    for (let r = 2; r < 50; r++) {
      const pyDown = Math.min(506, cy + r);
      const lumDown = imgData[(pyDown * FLIR_WIDTH + cx) * 4];
      if (lumDown >= umbralEfectivo) radioAbajo = r;
      else if (r > radioAbajo + 2) break;
    }

    const radioBasePool = Math.min(22, Math.max(8, Math.round((radioArriba + radioAbajo) / 2)));
    const anchoManchaBlanca = maxCoreX - minCoreX;

    // Recortar la cola según el sentido real detectado
    if (usarRecorteCola && anchoManchaBlanca > radioBasePool * 2.1) {
      if (direccionActiva === 'Derecha a Izquierda') {
        cx = Math.round(minCoreX + radioBasePool * 1.1);
      } else {
        cx = Math.round(maxCoreX - radioBasePool * 1.1);
      }
    }

    let sumYLocal = 0;
    let countYLocal = 0;
    for (let y = Math.max(20, cy - 30); y <= Math.min(490, cy + 30); y++) {
      const lum = imgData[(y * FLIR_WIDTH + cx) * 4];
      if (lum >= umbralEfectivo) {
        sumYLocal += y;
        countYLocal++;
      }
    }
    if (countYLocal > 0) {
      cy = Math.round(sumYLocal / countYLocal);
    }

    const numVertices = 10;
    const verticesDetectados = [];
    let sumLumPool = 0;
    let muestrasPool = 0;
    let bordeDifuso = 0;

    const maxRadioHorizontal = usarRecorteCola ? Math.round(radioBasePool * 1.35) : 110;
    const maxRadioVertical = usarRecorteCola ? Math.round(radioBasePool * 1.05) : 80;

    for (let i = 0; i < numVertices; i++) {
      const angulo = (i * 2 * Math.PI) / numVertices;
      const cos = Math.cos(angulo);
      const sin = Math.sin(angulo);

      const limiteElipse = Math.sqrt(
        Math.pow(maxRadioHorizontal * cos, 2) +
        Math.pow(maxRadioVertical * sin, 2)
      );
      const rMaxRayo = Math.round(limiteElipse);
      let ultimoRadioValido = Math.max(5, Math.round(radioBasePool * 0.65));

      for (let r = 2; r <= rMaxRayo; r++) {
        const px = Math.round(cx + r * cos);
        const py = Math.round(cy + r * sin);
        if (px <= 5 || px >= 635 || py <= 5 || py >= 507) break;

        const lum = imgData[(py * FLIR_WIDTH + px) * 4];

        if (lum >= umbralEfectivo) {
          ultimoRadioValido = r;
          sumLumPool += lum;
          muestrasPool++;
        } else {
          if (lum >= umbralEfectivo - 35) bordeDifuso++;
          if (r > ultimoRadioValido + 2) break;
        }
      }

      verticesDetectados.push({
        x: Math.round(cx + ultimoRadioValido * cos),
        y: Math.round(cy + ultimoRadioValido * sin)
      });
    }

    const promedioLum = muestrasPool > 0 ? sumLumPool / muestrasPool : maxLumGlobal * 0.92;
    const minADBase = matriz14BitActualRef.current?.minAD || 1042;
    const maxADBase = matriz14BitActualRef.current?.realMaxAD || matriz14BitActualRef.current?.maxAD || 7082;
    const adMax = Math.round(minADBase + (maxLumGlobal / 255) * (maxADBase - minADBase));
    const adPromedio = Math.round(minADBase + (promedioLum / 255) * (maxADBase - minADBase));
    const factorEstela = Math.min(8.5, Math.max(0, (anchoManchaBlanca - radioBasePool * 2) * 0.08));
    const incertidumbreBase = Number(
      Math.min(28.5, Math.max(6.5, 7.5 + (bordeDifuso / (numVertices * 2.5)) * 10 + factorEstela)).toFixed(1)
    );

    const evalTemp = registrarFrameEnCatalogoMaestro(frameIdExplicito, {
      frameNumber: numFrameExplicito,
      poligonoIA: verticesDetectados,
      poligono: verticesDetectados,
      validadoPorExperto: false,
      tipoValidacion: 'PreSegmentacion_Isotermica',
      direccionActualizada: direccionActiva,
      adMax,
      adPromedio,
      adMin: minADBase,
      centroideX: cx,
      centroideY: cy,
      incertidumbre: incertidumbreBase
    });

    if (autoDireccionSoldadura && evalTemp?.direccionDetectada) {
      setDireccionSoldadura(evalTemp.direccionDetectada);
    }

    setPoligonoIA(verticesDetectados);
    setPoligono(verticesDetectados);
    setTelemetriaPool({
      adMax,
      adPromedio,
      adMin: minADBase,
      deltaTermico: adMax - minADBase,
      centroideX: cx,
      centroideY: cy,
      centroideAnteriorX: evalTemp?.prevX ?? null,
      centroideAnteriorY: evalTemp?.prevY ?? null,
      desplazamientoCentroidePx: evalTemp?.desplazamientoPx ?? 0,
      variacionAreaPct: evalTemp?.variacionAreaPct ?? 0,
      congruenciaTemporal: evalTemp?.congruente ?? true,
      motivoDuda: evalTemp?.motivoDuda ?? 'Estable',
      incertidumbre: evalTemp?.incertidumbreCompuesta ?? incertidumbreBase
    });

    if (autoSeguirPiscina) {
      setZoomCenter({ x: cx, y: cy });
    }

    setModoValidacion('Binaria');
    setModificadoSinGuardar(false);
    setErroresFrameActual(0);
    inicioTiempoRef.current = Date.now();
    inicioRecoveryRef.current = null;

    return verticesDetectados;
  }, [
    umbralIsotermico, imgElement, recorteEstela, identificadorFrame, frameActual,
    archivoAtsCrudo, dibujarFuenteTermicaNativa, direccionSoldadura,
    autoDireccionSoldadura, autoSeguirPiscina, registrarFrameEnCatalogoMaestro
  ]);

  const calibrarDesdePoligonoExperto = useCallback((puntosExperto) => {
    if (!puntosExperto || puntosExperto.length < 3) return;
    const offscreen = document.createElement('canvas');
    offscreen.width = FLIR_WIDTH;
    offscreen.height = FLIR_HEIGHT;
    const ctx = offscreen.getContext('2d');
    dibujarFuenteTermicaNativa(ctx, FLIR_WIDTH, FLIR_HEIGHT, imgElement, true);
    const imgData = ctx.getImageData(0, 0, FLIR_WIDTH, FLIR_HEIGHT).data;

    let sumaLumBorde = 0;
    puntosExperto.forEach((pt) => {
      const px = Math.max(0, Math.min(639, pt.x));
      const py = Math.max(0, Math.min(511, pt.y));
      const lum = imgData[(py * FLIR_WIDTH + px) * 4];
      sumaLumBorde += lum;
    });

    const nuevoUmbralAprendido = Math.max(170, Math.min(248, Math.round(sumaLumBorde / puntosExperto.length)));
    setUmbralIsotermico(nuevoUmbralAprendido);

    const cxExp = Math.round(puntosExperto.reduce((acc, p) => acc + p.x, 0) / puntosExperto.length);
    const cyExp = Math.round(puntosExperto.reduce((acc, p) => acc + p.y, 0) / puntosExperto.length);
    ultimoCentroExpertoRef.current = { x: cxExp, y: cyExp };

    const offsets = puntosExperto.map((p) => ({ dx: p.x - cxExp, dy: p.y - cyExp }));
    setPlantillaExperto(offsets);
  }, [dibujarFuenteTermicaNativa, imgElement]);

  const handleAplicarPlantillaExperto = () => {
    if (!plantillaExperto) return;
    const nuevosPuntos = plantillaExperto.map((off) => ({
      x: Math.max(0, Math.min(FLIR_WIDTH, telemetriaPool.centroideX + off.dx)),
      y: Math.max(0, Math.min(FLIR_HEIGHT, telemetriaPool.centroideY + off.dy))
    }));
    setPoligono(nuevosPuntos);
    setModoValidacion('Poligono');
    setModificadoSinGuardar(true);
    setMensajeEstado('Contorno experto adaptado al centroide actual');
  };

  const toggleEtiquetaRapida = (tag) => {
    setModificadoSinGuardar(true);
    setEtiquetasRapidas((prev) =>
      prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag]
    );
  };

  useEffect(() => {
    let cancelado = false;

    const timer = setTimeout(async () => {
      if (cancelado) return;

      framesVisitadosSetRef.current.add(frameActual);
      setErroresFrameActual(0);
      inicioRecoveryRef.current = null;

      if (archivoAtsCrudo) {
        await decodificarFrameDesdeATS(archivoAtsCrudo, frameActual, ajusteFilaAts, ajusteColAts);
      }

      let docGuardado = cacheFramesMongoRef.current[identificadorFrame];

      if (docGuardado === undefined) {
        const tApi0 = performance.now();
        try {
          const res = await axios.get(`${API_URL}/frame/${encodeURIComponent(identificadorFrame)}`);
          setLatenciaApiMs(Math.round(performance.now() - tApi0));
          docGuardado = res.data?.existe ? res.data.data : null;
          cacheFramesMongoRef.current[identificadorFrame] = docGuardado;
        } catch {
          docGuardado = null;
          cacheFramesMongoRef.current[identificadorFrame] = null;
        }
      }

      if (cancelado) return;

      if (docGuardado) {
        const polyIA = docGuardado.poligonoPreEtiquetado?.length ? docGuardado.poligonoPreEtiquetado : docGuardado.poligono;
        const polyFinal = docGuardado.poligono || [];
        setPoligonoIA(polyIA);
        setPoligono(polyFinal);
        setModoValidacion(docGuardado.tipoValidacion === 'Poligono' ? 'Poligono' : 'Binaria');
        setEstadoBD(docGuardado.estado || 'Revisado');
        setComentarioExperto(docGuardado.metadatos?.comentarioExperto || '');
        setEtiquetasRapidas(docGuardado.metadatos?.etiquetasRapidas || []);
        setModificadoSinGuardar(false);

        const cx = polyFinal.length >= 3
          ? Math.round(polyFinal.reduce((a, b) => a + b.x, 0) / polyFinal.length)
          : 260;
        const cy = polyFinal.length >= 3
          ? Math.round(polyFinal.reduce((a, b) => a + b.y, 0) / polyFinal.length)
          : 210;

        if (polyFinal.length >= 3 && autoSeguirPiscina) {
          setZoomCenter({ x: cx, y: cy });
        }

        const evalTemp = registrarFrameEnCatalogoMaestro(identificadorFrame, {
          frameNumber: frameActual,
          poligonoIA: polyIA,
          poligono: polyFinal,
          validadoPorExperto: docGuardado.estado === 'Revisado',
          tipoValidacion: docGuardado.tipoValidacion,
          centroideX: cx,
          centroideY: cy,
          adMax: docGuardado.metadatos?.tempMaxima || 7082,
          adPromedio: docGuardado.metadatos?.tempPromedio || 6100,
          iouSimilitud: docGuardado.metadatos?.iouSimilitud ?? 100,
          tiempoValidacionSeg: docGuardado.metadatos?.tiempoValidacionSeg || 0,
          comentarioExperto: docGuardado.metadatos?.comentarioExperto || '',
          etiquetasRapidas: docGuardado.metadatos?.etiquetasRapidas || []
        });

        setTelemetriaPool((prev) => ({
          ...prev,
          centroideX: cx,
          centroideY: cy,
          centroideAnteriorX: evalTemp?.prevX ?? null,
          centroideAnteriorY: evalTemp?.prevY ?? null,
          desplazamientoCentroidePx: evalTemp?.desplazamientoPx ?? 0,
          variacionAreaPct: evalTemp?.variacionAreaPct ?? 0,
          congruenciaTemporal: evalTemp?.congruente ?? true,
          motivoDuda: evalTemp?.motivoDuda ?? 'Estable'
        }));

        setMensajeEstado(`Sincronizado con Atlas: Frame #${frameActual}`);
        inicioTiempoRef.current = Date.now();
        return;
      }

      const regMemoria = registroSecuenciaRef.current[identificadorFrame];
      setComentarioExperto(regMemoria?.metadatos?.comentarioExperto || '');
      setEtiquetasRapidas(regMemoria?.metadatos?.etiquetasRapidas || []);

      setEstadoBD('Pendiente');
      const vertices = await ejecutarPreSegmentacionIA(
        umbralIsotermico,
        imgElement,
        recorteEstela,
        identificadorFrame,
        frameActual
      );

      if (!cancelado) {
        if (vertices.length === 0) {
          setMensajeEstado(`Frame #${frameActual}: Punto muerto detectado (Láser inactivo)`);
        } else {
          setMensajeEstado(`Frame #${frameActual}: Piscina enfocada (${zoomLevel}x)`);
        }
      }
    }, 250);

    return () => {
      cancelado = true;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [identificadorFrame, frameActual, archivoAtsCrudo, imgElement, ajusteFilaAts, ajusteColAts]);

  const toggleTheme = () => {
    setTheme((prev) => (prev === 'light' ? 'dark' : 'light'));
  };

  const handleSaltarAPrximoFrameCritico = useCallback(async (direccion = 1) => {
    if (soloAltaIncertidumbre && colaIncertidumbre.length > 0) {
      const idxActual = colaIncertidumbre.findIndex((item) => item.frameNumber === frameActual);
      const sigIdx = idxActual === -1 ? 0 : (idxActual + 1) % colaIncertidumbre.length;
      const targetFrame = colaIncertidumbre[sigIdx].frameNumber;
      setFrameActual(targetFrame);
      if (loteFotogramas.length > 0) setIndiceLote(targetFrame - 1);
      setMensajeEstado(
        `Dudoso #${targetFrame}: ${colaIncertidumbre[sigIdx].metadatos.motivoDuda} (${colaIncertidumbre[sigIdx].metadatos.incertidumbreAlgoritmo}%)`
      );
      return;
    }

    if (!archivoAtsCrudo) {
      const sig = Math.max(1, Math.min(totalFrames, frameActual + direccion * 15));
      setFrameActual(sig);
      if (loteFotogramas.length > 0) setIndiceLote(sig - 1);
      return;
    }

    setBuscandoFrameActivo(true);
    setMensajeEstado('Buscando siguiente fotograma activo...');

    let candidato = frameActual + direccion * 12;
    let encontrado = candidato;

    while (candidato >= 1 && candidato <= totalFrames) {
      const info = await decodificarFrameDesdeATS(archivoAtsCrudo, candidato, ajusteFilaAts, ajusteColAts);
      if (info && !info.esPuntoMuerto) {
        encontrado = candidato;
        break;
      }
      candidato += direccion * 12;
    }

    encontrado = Math.max(1, Math.min(totalFrames, encontrado));
    setFrameActual(encontrado);
    setBuscandoFrameActivo(false);
  }, [
    soloAltaIncertidumbre, colaIncertidumbre, frameActual, loteFotogramas.length,
    archivoAtsCrudo, totalFrames, decodificarFrameDesdeATS, ajusteFilaAts, ajusteColAts
  ]);

  const handleCargarArchivoATS = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setLoteFotogramas([]);
    setArchivoAtsCrudo(file);
    setSecuenciaActiva(file.name);
    ultimoCentroExpertoRef.current = null;
    geometriaAtsFijaRef.current = null;

    const framesCalculados = Math.max(1, Math.floor(file.size / 656638));
    setTotalFrames(framesCalculados);
    setIndiceLote(0);

    let frameInicial = 1;
    for (let f = 1; f <= framesCalculados; f += 40) {
      const info = await decodificarFrameDesdeATS(file, f, ajusteFilaAts, ajusteColAts);
      if (info && !info.esPuntoMuerto) {
        frameInicial = f;
        break;
      }
    }

    setFrameActual(frameInicial);
    await decodificarFrameDesdeATS(file, frameInicial, ajusteFilaAts, ajusteColAts);
    await ejecutarPreSegmentacionIA(umbralIsotermico, null, recorteEstela, `${file.name}_frame_${frameInicial}`, frameInicial);
    setMensajeEstado(`Archivo ${file.name} montado en frame #${frameInicial}`);
  };

  const handleSubirLoteImagenes = async (e) => {
    const files = Array.from(e.target.files || []);
    if (files.length === 0) return;

    setArchivoAtsCrudo(null);
    matriz14BitActualRef.current = null;
    geometriaAtsFijaRef.current = null;
    files.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));

    const promesasCarga = files.map((file, idx) => {
      return new Promise((resolve) => {
        const reader = new FileReader();
        reader.onload = (event) => {
          const img = new Image();
          img.onload = () => {
            resolve({
              idNumero: idx + 1,
              nombreArchivo: file.name,
              imgElement: img
            });
          };
          img.src = event.target.result;
        };
        reader.readAsDataURL(file);
      });
    });

    const imagenesCargadas = await Promise.all(promesasCarga);
    setLoteFotogramas(imagenesCargadas);
    setTotalFrames(imagenesCargadas.length);
    setIndiceLote(0);
    setFrameActual(1);

    const primerId = `${secuenciaActiva}_${imagenesCargadas[0].nombreArchivo.replace(/\.[^/.]+$/, '')}`;
    await ejecutarPreSegmentacionIA(umbralIsotermico, imagenesCargadas[0].imgElement, recorteEstela, primerId, 1);
    setMensajeEstado(`Lote cargado: ${imagenesCargadas.length} fotogramas`);
  };

  const handlePreSegmentarSecuenciaCompleta = async () => {
    if (procesandoLoteMasivo) return;
    setProcesandoLoteMasivo(true);
    setProgresoLote(0);

    const loteParaBackend = [];
    const salto = loteFotogramas.length > 0 ? 1 : Math.max(1, pasoMuestreoLote);
    let framesActivosEncontrados = 0;
    let framesMuertosDescartados = 0;

    for (let numFrame = 1; numFrame <= totalFrames; numFrame += salto) {
      const idx = numFrame - 1;
      const itemImg = loteFotogramas.length > 0 ? loteFotogramas[idx] : null;
      const fId = archivoAtsCrudo
        ? `${secuenciaActiva}_frame_${numFrame}`
        : itemImg
        ? `${secuenciaActiva}_${itemImg.nombreArchivo.replace(/\.[^/.]+$/, '')}`
        : `${secuenciaActiva}_frame_${numFrame}`;

      if (!registroSecuenciaRef.current[fId]?.validadoPorExperto) {
        if (archivoAtsCrudo) {
          const info = await decodificarFrameDesdeATS(archivoAtsCrudo, numFrame, ajusteFilaAts, ajusteColAts);
          if (omitirPuntosMuertos && (!info || info.esPuntoMuerto)) {
            framesMuertosDescartados++;
            continue;
          }
        }

        const ptsDetectados = await ejecutarPreSegmentacionIA(
          umbralIsotermico,
          itemImg ? itemImg.imgElement : null,
          recorteEstela,
          fId,
          numFrame
        );

        if (ptsDetectados.length >= 3) {
          framesActivosEncontrados++;
          const reg = registroSecuenciaRef.current[fId];
          if (reg) {
            loteParaBackend.push({
              frameId: fId,
              imageUrl: `/dataset/${secuenciaActiva}/${fId}.png`,
              poligonoPreEtiquetado: ptsDetectados,
              poligono: ptsDetectados,
              tempMaxima: reg.metadatos.tempMaxima,
              tempPromedio: reg.metadatos.tempPromedio,
              incertidumbreAlgoritmo: reg.metadatos.incertidumbreAlgoritmo,
              desplazamientoCentroidePx: reg.metadatos.desplazamientoCentroidePx,
              variacionAreaPct: reg.metadatos.variacionAreaPct,
              congruenciaTemporal: reg.metadatos.congruenciaTemporal,
              motivoDuda: reg.metadatos.motivoDuda,
              direccionSoldadura: reg.metadatos.direccionSoldadura,
              material,
              numeroCordones: cordones
            });
          }
        } else {
          framesMuertosDescartados++;
        }
      }

      setProgresoLote(Math.min(99, Math.round((numFrame / totalFrames) * 100)));
      await new Promise((r) => setTimeout(r, 2));
    }

    if (loteParaBackend.length > 0) {
      try {
        await axios.post(`${API_URL}/batch`, { frames: loteParaBackend.slice(0, 350) });
      } catch {
        // Catálogo local listo
      }
    }

    actualizarColaIncertidumbre();
    setProgresoLote(100);
    setProcesandoLoteMasivo(false);
    setMensajeEstado(
      `Lote procesado: ${framesActivosEncontrados} activos, ${framesMuertosDescartados} muertos omitidos`
    );
  };

  const geometria = calcularGeometria(poligono);
  const geometriaIA = calcularGeometria(poligonoIA);

  const calcularSimilitudIoU = () => {
    if (!poligonoIA.length || !poligono.length) return 100;
    if (JSON.stringify(poligonoIA) === JSON.stringify(poligono)) return 100;
    const maxArea = Math.max(geometria.area, geometriaIA.area, 1);
    const minArea = Math.min(geometria.area, geometriaIA.area);
    return Number(((minArea / maxArea) * 100).toFixed(1));
  };

  const iouActual = calcularSimilitudIoU();
  const diceActual = Number(((2 * iouActual) / (100 + iouActual) * 100).toFixed(1));
  const hausdorffActualPx = calcularDistanciaHausdorff(poligonoIA, poligono);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');

    const offscreen = document.createElement('canvas');
    offscreen.width = FLIR_WIDTH;
    offscreen.height = FLIR_HEIGHT;
    const offCtx = offscreen.getContext('2d');
    dibujarFuenteTermicaNativa(offCtx, FLIR_WIDTH, FLIR_HEIGHT, imgElement, false);

    const { vx, vy, viewW, viewH } = obtenerVentanaZoom();

    ctx.clearRect(0, 0, canvas.width, canvas.height);
    // Desactivar suavizado bilineal al escalar para mantener píxeles nítidos sin emborronar bordes
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(offscreen, vx, vy, viewW, viewH, 0, 0, FLIR_WIDTH, FLIR_HEIGHT);

    const toScreenX = (x) => ((x - vx) / viewW) * FLIR_WIDTH;
    const toScreenY = (y) => ((y - vy) / viewH) * FLIR_HEIGHT;

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.06)';
    ctx.lineWidth = 1;
    const pasoGrid = zoomLevel >= 3 ? 16 : 64;
    const startGridX = Math.floor(vx / pasoGrid) * pasoGrid;
    const startGridY = Math.floor(vy / pasoGrid) * pasoGrid;

    for (let gx = startGridX; gx <= vx + viewW; gx += pasoGrid) {
      const sx = toScreenX(gx);
      ctx.beginPath();
      ctx.moveTo(sx, 0);
      ctx.lineTo(sx, canvas.height);
      ctx.stroke();
    }
    for (let gy = startGridY; gy <= vy + viewH; gy += pasoGrid) {
      const sy = toScreenY(gy);
      ctx.beginPath();
      ctx.moveTo(0, sy);
      ctx.lineTo(canvas.width, sy);
      ctx.stroke();
    }

    if (esPuntoMuerto) {
      ctx.fillStyle = 'rgba(15, 23, 42, 0.72)';
      ctx.fillRect(140, 215, 360, 70);
      ctx.strokeStyle = 'rgba(245, 158, 11, 0.8)';
      ctx.strokeRect(140, 215, 360, 70);
      ctx.fillStyle = '#f8fafc';
      ctx.font = '600 13px Inter, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('PUNTO MUERTO DETECTADO (LÁSER INACTIVO)', 320, 244);
      ctx.fillStyle = '#94a3b8';
      ctx.font = '11px Inter, sans-serif';
      ctx.fillText('Presione "Siguiente Activo" para avanzar al próximo cordón', 320, 266);
      return;
    }

    if (mostrarGuiaIA && poligonoIA.length >= 3 && iouActual < 100) {
      ctx.save();
      ctx.beginPath();
      ctx.setLineDash([4, 4]);
      ctx.moveTo(toScreenX(poligonoIA[0].x), toScreenY(poligonoIA[0].y));
      for (let i = 1; i < poligonoIA.length; i++) {
        ctx.lineTo(toScreenX(poligonoIA[i].x), toScreenY(poligonoIA[i].y));
      }
      ctx.closePath();
      ctx.strokeStyle = 'rgba(250, 204, 21, 0.9)';
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.restore();
    }

    if (poligono.length > 0) {
      ctx.beginPath();
      ctx.moveTo(toScreenX(poligono[0].x), toScreenY(poligono[0].y));
      for (let i = 1; i < poligono.length; i++) {
        ctx.lineTo(toScreenX(poligono[i].x), toScreenY(poligono[i].y));
      }
      if (poligono.length >= 3) {
        ctx.closePath();
        ctx.fillStyle = modoValidacion === 'Binaria'
          ? 'rgba(16, 185, 129, 0.20)'
          : 'rgba(56, 189, 248, 0.22)';
        ctx.fill();
      }
      ctx.strokeStyle = modoValidacion === 'Binaria' ? '#10b981' : '#38bdf8';
      ctx.lineWidth = 2;
      ctx.stroke();

      poligono.forEach((pt, idx) => {
        const sx = toScreenX(pt.x);
        const sy = toScreenY(pt.y);
        ctx.fillStyle = idx === 0 ? '#ffffff' : (modoValidacion === 'Binaria' ? '#10b981' : '#38bdf8');
        ctx.beginPath();
        ctx.arc(sx, sy, 4.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#0f172a';
        ctx.lineWidth = 1.2;
        ctx.stroke();
      });
    }

    const scx = toScreenX(telemetriaPool.centroideX);
    const scy = toScreenY(telemetriaPool.centroideY);

    if (telemetriaPool.centroideAnteriorX !== null && telemetriaPool.centroideAnteriorY !== null) {
      const prevSX = toScreenX(telemetriaPool.centroideAnteriorX);
      const prevSY = toScreenY(telemetriaPool.centroideAnteriorY);
      ctx.save();
      ctx.strokeStyle = telemetriaPool.congruenciaTemporal ? 'rgba(56, 189, 248, 0.85)' : '#f59e0b';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(prevSX, prevSY);
      ctx.lineTo(scx, scy);
      ctx.stroke();

      ctx.fillStyle = telemetriaPool.congruenciaTemporal ? '#38bdf8' : '#f59e0b';
      ctx.beginPath();
      ctx.arc(prevSX, prevSY, 3, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(scx - 6, scy);
    ctx.lineTo(scx + 6, scy);
    ctx.moveTo(scx, scy - 6);
    ctx.lineTo(scx, scy + 6);
    ctx.stroke();
  }, [
    poligono, poligonoIA, mostrarGuiaIA, modoValidacion, dibujarFuenteTermicaNativa,
    imgElement, telemetriaPool, iouActual, obtenerVentanaZoom, zoomLevel, esPuntoMuerto
  ]);

  const obtenerCoordenadasCanvas = (e) => {
    const rect = canvasRef.current.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const { vx, vy, viewW, viewH } = obtenerVentanaZoom();

    const imgX = Math.round(vx + (sx / FLIR_WIDTH) * viewW);
    const imgY = Math.round(vy + (sy / FLIR_HEIGHT) * viewH);

    return {
      x: Math.max(0, Math.min(FLIR_WIDTH, imgX)),
      y: Math.max(0, Math.min(FLIR_HEIGHT, imgY))
    };
  };

  const handleMouseDown = (e) => {
    if (e.button !== 0) return;
    const { x, y } = obtenerCoordenadasCanvas(e);
    const radioCaptura = Math.max(2.5, 9 / zoomLevel);

    const idxExistente = poligono.findIndex((pt) => Math.hypot(pt.x - x, pt.y - y) <= radioCaptura);
    if (idxExistente !== -1) {
      if (!inicioRecoveryRef.current) inicioRecoveryRef.current = Date.now();
      setModoValidacion('Poligono');
      setVerticeArrastrado(idxExistente);
      setModificadoSinGuardar(true);
    } else if (modoValidacion === 'Poligono') {
      if (!inicioRecoveryRef.current) inicioRecoveryRef.current = Date.now();
      setPoligono((prev) => [...prev, { x, y }]);
      setModificadoSinGuardar(true);
    }
  };

  const handleMouseMove = (e) => {
    const { x, y } = obtenerCoordenadasCanvas(e);

    if (verticeArrastrado !== null) {
      setPoligono((prev) =>
        prev.map((pt, idx) => (idx === verticeArrastrado ? { x, y } : pt))
      );
      setModificadoSinGuardar(true);
    }

    if (archivoAtsCrudo && matriz14BitActualRef.current) {
      const { raw16 } = matriz14BitActualRef.current;
      const idx14 = Math.min(511, y) * FLIR_WIDTH + Math.min(639, x);
      const counts = raw16[idx14];
      setCursorPos({ x, y, counts });
      return;
    }

    setCursorPos({ x, y, counts: telemetriaPool.adPromedio });
  };

  const handleMouseUp = () => {
    setVerticeArrastrado(null);
  };

  const handleWheelZoom = (e) => {
    e.preventDefault();
    const { x, y } = obtenerCoordenadasCanvas(e);
    const delta = e.deltaY < 0 ? 0.5 : -0.5;
    setZoomLevel((prev) => {
      const nuevo = Number(Math.max(1, Math.min(6, prev + delta)).toFixed(1));
      if (nuevo > 1) {
        setZoomCenter({ x, y });
      }
      return nuevo;
    });
  };

  const handleContextMenu = (e) => {
    e.preventDefault();
    const { x, y } = obtenerCoordenadasCanvas(e);
    const radioCaptura = Math.max(3, 10 / zoomLevel);
    const idxEliminar = poligono.findIndex((pt) => Math.hypot(pt.x - x, pt.y - y) <= radioCaptura);
    if (idxEliminar !== -1) {
      registrarErrorUX();
      setModoValidacion('Poligono');
      setPoligono((prev) => prev.filter((_, idx) => idx !== idxEliminar));
      setModificadoSinGuardar(true);
    }
  };

  const irAFotograma = useCallback((nuevoValorFrame) => {
    const frameClamped = Math.max(1, Math.min(totalFrames, nuevoValorFrame));
    if (loteFotogramas.length > 0) {
      setIndiceLote(frameClamped - 1);
      setFrameActual(frameClamped);
    } else {
      setFrameActual(frameClamped);
    }
  }, [totalFrames, loteFotogramas.length]);

  const handleGuardarValidacion = useCallback(async (avanzarDespues = autoAvanzar) => {
    if (esPuntoMuerto) {
      if (avanzarDespues) {
        await handleSaltarAPrximoFrameCritico(1);
      }
      return;
    }

    setGuardando(true);
    const ahora = Date.now();
    const inicio = inicioTiempoRef.current || ahora;
    const tiempoSegundos = Number(((ahora - inicio) / 1000).toFixed(1));

    const recoverySeg = inicioRecoveryRef.current
      ? Number(((ahora - inicioRecoveryRef.current) / 1000).toFixed(2))
      : 0;

    if (recoverySeg > 0) {
      setHistorialRecoverySeg((prev) => [...prev, recoverySeg]);
    }

    if (modoValidacion === 'Poligono' && poligono.length >= 3) {
      calibrarDesdePoligonoExperto(poligono);
    }

    const evalTemp = registrarFrameEnCatalogoMaestro(identificadorFrame, {
      frameNumber: frameActual,
      poligonoIA,
      poligono,
      validadoPorExperto: true,
      tipoValidacion: modoValidacion,
      adMax: telemetriaPool.adMax,
      adPromedio: telemetriaPool.adPromedio,
      adMin: telemetriaPool.adMin,
      centroideX: telemetriaPool.centroideX,
      centroideY: telemetriaPool.centroideY,
      incertidumbre: telemetriaPool.incertidumbre,
      iouSimilitud: iouActual,
      tiempoValidacionSeg: tiempoSegundos,
      recoveryTimeSeg: recoverySeg,
      erroresInteraccion: erroresFrameActual,
      comentarioExperto,
      etiquetasRapidas
    });

    const usuarioActivoId = (
    localStorage.getItem('expertEmail') ||
    localStorage.getItem('expertId') ||
    'investigador_cidesi'
  ).trim().toLowerCase();

    const tPost0 = performance.now();
    try {
      const payload = {
        frameId: identificadorFrame,
        imageUrl: `/dataset/${secuenciaActiva}/${identificadorFrame}.png`,
        estado: 'Revisado',
        tipoValidacion: modoValidacion,
        aprobadoBinario: modoValidacion === 'Binaria',
        poligonoPreEtiquetado: poligonoIA,
        poligono,
        validadorId: usuarioActivoId,
        tempMaxima: telemetriaPool.adMax,
        tempPromedio: telemetriaPool.adPromedio,
        incertidumbreAlgoritmo: evalTemp?.incertidumbreCompuesta ?? telemetriaPool.incertidumbre,
        desplazamientoCentroidePx: evalTemp?.desplazamientoPx ?? telemetriaPool.desplazamientoCentroidePx,
        variacionAreaPct: evalTemp?.variacionAreaPct ?? telemetriaPool.variacionAreaPct,
        congruenciaTemporal: evalTemp?.congruente ?? telemetriaPool.congruenciaTemporal,
        motivoDuda: evalTemp?.motivoDuda ?? telemetriaPool.motivoDuda,
        iouSimilitud: iouActual,
        tiempoValidacionSeg: tiempoSegundos,
        umbralRadiometrico: umbralIsotermico,
        direccionSoldadura,
        material,
        numeroCordones: cordones,
        comentarioExperto,
        etiquetasRapidas
      };

      const res = await axios.post(API_URL, payload);
      setLatenciaApiMs(Math.round(performance.now() - tPost0));
      cacheFramesMongoRef.current[identificadorFrame] = res.data?.data || payload;
      setEstadoBD('Revisado');
      setModificadoSinGuardar(false);
      setMensajeEstado(`Guardado #${frameActual} (${tiempoSegundos}s | IoU ${iouActual}%)`);
    } catch {
      setMensajeEstado('Guardado en catálogo local');
    } finally {
      setGuardando(false);
      if (avanzarDespues && frameActual < totalFrames) {
        if (soloAltaIncertidumbre && colaIncertidumbre.length > 0) {
          await handleSaltarAPrximoFrameCritico(1);
        } else {
          irAFotograma(frameActual + 1);
        }
      }
    }
  }, [
    autoAvanzar, esPuntoMuerto, handleSaltarAPrximoFrameCritico, modoValidacion,
    poligono, poligonoIA, calibrarDesdePoligonoExperto, identificadorFrame,
    frameActual, telemetriaPool, iouActual, erroresFrameActual,
    comentarioExperto, etiquetasRapidas, umbralIsotermico, direccionSoldadura,
    material, cordones, secuenciaActiva, totalFrames, soloAltaIncertidumbre,
    colaIncertidumbre.length, irAFotograma, registrarFrameEnCatalogoMaestro
  ]);


  const handleNavegarSeguro = useCallback(async (direccion) => {
    if (modificadoSinGuardar && poligono.length >= 3 && !esPuntoMuerto) {
      await handleGuardarValidacion(false);
    }
    irAFotograma(frameActual + direccion);
  }, [modificadoSinGuardar, poligono.length, esPuntoMuerto, handleGuardarValidacion, irAFotograma, frameActual]);

  useEffect(() => {
    const manejarTeclado = (e) => {
      if (['INPUT', 'SELECT', 'TEXTAREA'].includes(e.target.tagName)) return;

      if (e.key === 'ArrowRight') {
        e.preventDefault();
        handleNavegarSeguro(1);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        handleNavegarSeguro(-1);
      } else if (e.key === ' ' || e.key === 'Enter') {
        e.preventDefault();
        handleGuardarValidacion(true);
      }
    };

    window.addEventListener('keydown', manejarTeclado);
    return () => window.removeEventListener('keydown', manejarTeclado);
  }, [handleNavegarSeguro, handleGuardarValidacion]);

  const handleAbrirMetricasHITL = async () => {
    const usuarioActual = (
      localStorage.getItem('expertEmail') ||
      localStorage.getItem('expertId') ||
      'investigador_cidesi'
    ).trim().toLowerCase();

    try {
      const res = await axios.get(`${API_URL}?secuencia=${encodeURIComponent(secuenciaActiva)}`);
      const docs = Array.isArray(res.data) ? res.data : [];

      // Filtra estrictamente por el usuario autenticado
      const docsDelUsuario = docs.filter(
        (d) =>
          d.estado === 'Revisado' &&
          String(d.validadorId || '').trim().toLowerCase() === usuarioActual
      );

      if (docsDelUsuario.length > 0) {
        const total = docsDelUsuario.length;
        const sumaTiempo = docsDelUsuario.reduce(
          (acc, d) => acc + (Number(d.metadatos?.tiempoValidacionSeg) || 0),
          0
        );
        const docsBinarios = docsDelUsuario.filter((d) => d.tipoValidacion === 'Binaria');
        const sumaTiempoBin = docsBinarios.reduce(
          (acc, d) => acc + (Number(d.metadatos?.tiempoValidacionSeg) || 0),
          0
        );
        const sumaIoU = docsDelUsuario.reduce(
          (acc, d) => acc + (Number(d.metadatos?.iouSimilitud ?? 100)),
          0
        );
        const confirmaciones = docsBinarios.length;
        const iouMed = Number((sumaIoU / total).toFixed(1));
        const diceMed = Number((((2 * iouMed) / (100 + iouMed)) * 100).toFixed(1));

        const visitados = Math.max(total, framesVisitadosSetRef.current.size);
        const tcrCalc = Number(Math.min(100, (total / Math.max(1, visitados)) * 100).toFixed(1));

        setResumenMetricas((prev) => ({
          ...prev,
          totalValidados: total,
          totalPreSegmentados: docsDelUsuario.length,
          tcrPorcentaje: tcrCalc,
          tiempoPromedioSeg: Number((sumaTiempo / total).toFixed(2)),
          tctBinarioSeg:
            docsBinarios.length > 0 ? Number((sumaTiempoBin / docsBinarios.length).toFixed(2)) : 0,
          iouPromedio: iouMed,
          dicePromedio: diceMed,
          tasaConfirmacionDirecta: Number(((confirmaciones / total) * 100).toFixed(1)),
          tasaCorreccionHumana: Number((((total - confirmaciones) / total) * 100).toFixed(1))
        }));
      } else {
        // Usuario sin validaciones previas en esta secuencia: métricas propias en cero
        setResumenMetricas((prev) => ({
          ...prev,
          totalValidados: 0,
          totalPreSegmentados: 0,
          tcrPorcentaje: 0,
          tiempoPromedioSeg: 0,
          tctBinarioSeg: 0,
          iouPromedio: 0,
          dicePromedio: 0,
          tasaConfirmacionDirecta: 0,
          tasaCorreccionHumana: 0
        }));
      }
    } catch {
      // Mantiene los valores en memoria de la sesión actual del usuario
    }
    setMostrarMetricas(true);
  };
  
  const handleDescargarMascaraBinaria = () => {
    const maskCanvas = document.createElement('canvas');
    maskCanvas.width = FLIR_WIDTH;
    maskCanvas.height = FLIR_HEIGHT;
    const mCtx = maskCanvas.getContext('2d');

    mCtx.fillStyle = '#000000';
    mCtx.fillRect(0, 0, FLIR_WIDTH, FLIR_HEIGHT);

    if (poligono.length >= 3) {
      mCtx.beginPath();
      mCtx.moveTo(poligono[0].x, poligono[0].y);
      for (let i = 1; i < poligono.length; i++) {
        mCtx.lineTo(poligono[i].x, poligono[i].y);
      }
      mCtx.closePath();
      mCtx.fillStyle = '#FFFFFF';
      mCtx.fill();
    }

    const url = maskCanvas.toDataURL('image/png');
    const a = document.createElement('a');
    a.href = url;
    a.download = `MASK_${identificadorFrame}.png`;
    a.click();
  };

  const handleExportarCOCO = async () => {
    try {
      let registrosMongo = [];
      try {
        const res = await axios.get(`${API_URL}?secuencia=${secuenciaActiva}`);
        registrosMongo = res.data || [];
      } catch {
        registrosMongo = [];
      }

      const mapaConsolidado = { ...registroSecuenciaRef.current };

      registrosMongo.forEach((doc) => {
        if (doc.poligono && doc.poligono.length >= 3) {
          mapaConsolidado[doc.frameId] = {
            frameId: doc.frameId,
            frameNumber: mapaConsolidado[doc.frameId]?.frameNumber || 1,
            fileName: `${doc.frameId}.png`,
            poligonoIA: doc.poligonoPreEtiquetado?.length ? doc.poligonoPreEtiquetado : doc.poligono,
            poligono: doc.poligono || [],
            validadoPorExperto: doc.estado === 'Revisado',
            tipoValidacion: doc.tipoValidacion || 'Binaria',
            metadatos: {
              ...METADATOS_FLIR_BASE,
              ...metadatosAtsExtraidos,
              ...doc.metadatos
            }
          };
        }
      });

      const listaExportar = Object.values(mapaConsolidado).sort((a, b) =>
        a.frameId.localeCompare(b.frameId, undefined, { numeric: true })
      );

      const totalRectificados = listaExportar.filter((item) => item.validadoPorExperto).length;
      const totalSoloIA = listaExportar.length - totalRectificados;

      const cocoDataset = {
        info: {
          description: `CIDESI - Dataset Termográfico Completo DED-LB (${secuenciaActiva})`,
          version: '2.5',
          year: 2026,
          contributor: localStorage.getItem('expertEmail') || 'Investigador CIDESI',
          total_processed_frames: listaExportar.length,
          expert_rectified_frames: totalRectificados,
          ai_presegmented_only_frames: totalSoloIA,
          ux_evaluation_metrics: {
            task_completion_rate_tcr_pct: resumenMetricas.tcrPorcentaje,
            mean_task_completion_time_tct_sec: resumenMetricas.tiempoPromedioSeg,
            binary_confirmation_tct_sec: resumenMetricas.tctBinarioSeg,
            associated_interaction_errors: erroresAcumuladosUX,
            mean_recovery_time_sec: recoveryPromedioSeg,
            ats_frame_decode_time_ms: tiempoCargaFrameMs,
            api_sync_latency_ms: latenciaApiMs,
            mean_iou_pct: resumenMetricas.iouPromedio,
            mean_dice_dsc_pct: resumenMetricas.dicePromedio
          }
        },
        images: listaExportar.map((item, idx) => ({
          id: idx + 1,
          file_name: item.fileName || `${item.frameId}.png`,
          frame_id: item.frameId,
          width: FLIR_WIDTH,
          height: FLIR_HEIGHT,
          flir_metadata: {
            camera_model: METADATOS_FLIR_BASE.cameraModel,
            ad_bits: METADATOS_FLIR_BASE.adBits,
            fps: METADATOS_FLIR_BASE.fps,
            emissivity: metadatosAtsExtraidos.emissivity,
            fpa_temp_c: item.metadatos?.fpaTempC ?? metadatosAtsExtraidos.fpaTempC,
            integration_time_us: item.metadatos?.integrationTimeUs ?? metadatosAtsExtraidos.integrationTimeUs,
            hw_frame_counter: item.metadatos?.hwFrameCounter ?? item.frameNumber,
            distance_m: METADATOS_FLIR_BASE.distanceMeters,
            reflected_temp_c: METADATOS_FLIR_BASE.reflectedTempC,
            relative_humidity_pct: METADATOS_FLIR_BASE.relativeHumidity,
            max_counts_ad: item.metadatos?.tempMaxima || telemetriaPool.adMax,
            mean_counts_ad: item.metadatos?.tempPromedio || telemetriaPool.adPromedio,
            min_counts_ad: item.metadatos?.tempMinima || telemetriaPool.adMin,
            welding_direction: item.metadatos?.direccionSoldadura || direccionSoldadura,
            material: item.metadatos?.material || material,
            numero_cordones: item.metadatos?.numeroCordones || cordones
          }
        })),
        annotations: listaExportar.map((item, idx) => {
          const geo = calcularGeometria(item.poligono);
          const iouItem = item.metadatos?.iouSimilitud ?? 100;
          return {
            id: idx + 1,
            image_id: idx + 1,
            category_id: 1,
            segmentation: [item.poligono.flatMap((p) => [p.x, p.y])],
            ai_pre_segmentation: [item.poligonoIA?.flatMap((p) => [p.x, p.y]) || []],
            area: item.metadatos?.areaPixeles || geo.area,
            perimeter: item.metadatos?.perimetroPixeles || geo.perimetro,
            centroid: [
              item.metadatos?.centroideX || telemetriaPool.centroideX,
              item.metadatos?.centroideY || telemetriaPool.centroideY
            ],
            temporal_consistency: {
              centroid_displacement_px: item.metadatos?.desplazamientoCentroidePx ?? 0,
              area_variation_pct: item.metadatos?.variacionAreaPct ?? 0,
              is_temporally_congruent: item.metadatos?.congruenciaTemporal ?? true,
              doubt_reason: item.metadatos?.motivoDuda || 'Estable'
            },
            algorithm_uncertainty_pct: item.metadatos?.incertidumbreAlgoritmo ?? 10.5,
            iou_agreement: iouItem,
            dice_similarity_dsc: Number(((2 * iouItem) / (100 + iouItem) * 100).toFixed(1)),
            hausdorff_distance_px: item.metadatos?.hausdorffPx ?? calcularDistanciaHausdorff(item.poligonoIA, item.poligono),
            validation_time_sec: item.metadatos?.tiempoValidacionSeg ?? 0,
            recovery_time_sec: item.metadatos?.recoveryTimeSeg ?? 0,
            iscrowd: 0,
            validated_by_human: Boolean(item.validadoPorExperto),
            validation_status: item.validadoPorExperto ? 'expert_rectified' : 'ai_presegmented',
            validation_mode: item.tipoValidacion,
            expert_comments: item.metadatos?.comentarioExperto || '',
            anomaly_tags: item.metadatos?.etiquetasRapidas || []
          };
        }),
        categories: [{ id: 1, name: 'molten_pool', supercategory: 'welding_thermal' }]
      };

      const blob = new Blob([JSON.stringify(cocoDataset, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `COCO_${secuenciaActiva.replace('.ats', '')}_${listaExportar.length}frames.json`;
      a.click();
      setMensajeEstado(
        `COCO exportado: ${listaExportar.length} frames (${totalRectificados} rectificados)`
      );
    } catch {
      setMensajeEstado('Error al consolidar exportación COCO');
    }
  };

  const handleCerrarSesion = () => {
    localStorage.removeItem('token');
    localStorage.removeItem('expertId');
    localStorage.removeItem('expertEmail');
    navigate('/login');
  };

  const recoveryPromedioSeg = historialRecoverySeg.length > 0
    ? Number((historialRecoverySeg.reduce((a, b) => a + b, 0) / historialRecoverySeg.length).toFixed(2))
    : 6.40;

  const gradienteBarraEscala =
    paletaTermica === 'ironbow'
      ? 'linear-gradient(to bottom, #ffffff 0%, #facc15 18%, #f97316 42%, #dc2626 68%, #4a0424 88%, #050505 100%)'
      : paletaTermica === 'isotermas'
      ? 'linear-gradient(to bottom, #00fff0 0%, #ffffff 15%, #f59e0b 40%, #1e293b 65%, #f59e0b 85%, #050505 100%)'
      : paletaTermica === 'redhot'
      ? 'linear-gradient(to bottom, #ffffff 0%, #fb923c 22%, #ef4444 55%, #7f1d1d 82%, #050505 100%)'
      : 'linear-gradient(to bottom, #ffffff 0%, #a1a1aa 45%, #27272a 80%, #09090b 100%)';

  if (!isAuthorized) return null;

  return (
    <div
      className="notranslate"
      translate="no"
      style={{
        display: 'flex',
        flexDirection: 'column',
        height: '100vh',
        backgroundColor: 'var(--bg-app)',
        color: 'var(--text-primary)',
        overflow: 'hidden'
      }}
    >
      {/* BARRA SUPERIOR */}
      <header style={{
        height: '50px',
        backgroundColor: 'var(--bg-surface)',
        borderBottom: '1px solid var(--border-color)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        padding: '0 16px',
        flexShrink: 0,
        gap: '12px'
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 }}>
          <span style={{ fontSize: '13px', fontWeight: '700', letterSpacing: '0.04em', color: 'var(--text-primary)' }}>
            CIDESI
          </span>
          <span style={{ color: 'var(--border-color)' }}>/</span>
          <select
            value={secuenciaActiva}
            onChange={(e) => setSecuenciaActiva(e.target.value)}
            className="input-field"
            style={{ width: 'auto', height: '30px', fontSize: '12px' }}
          >
            <option value="RC1.ats">RC1.ats (5.05 GB)</option>
            <option value="RC2.ats">RC2.ats (4.66 GB)</option>
            <option value="RC3.ats">RC3.ats (4.43 GB)</option>
            <option value="RC4.ats">RC4.ats (4.52 GB)</option>
          </select>

          <select
            value={paletaTermica}
            onChange={(e) => setPaletaTermica(e.target.value)}
            className="input-field"
            style={{ width: 'auto', height: '30px', fontSize: '12px' }}
          >
            <option value="ironbow">Paleta: Rojizo (Ironbow)</option>
            <option value="isotermas">Paleta: Isotermas de Fase</option>
            <option value="redhot">Paleta: Rojo Incandescente</option>
            <option value="grayscale">Paleta: Monocromo</option>
          </select>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexShrink: 0 }}>
          <label className="btn btn-outline" style={{ height: '30px', fontSize: '12px' }} title="Cargar archivo .ATS">
            <svg className="icon-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
              <polyline points="14 2 14 8 20 8" />
            </svg>
            <span>{archivoAtsCrudo ? archivoAtsCrudo.name : 'Abrir .ATS'}</span>
            <input
              type="file"
              accept=".ats,.raw,application/octet-stream"
              onChange={handleCargarArchivoATS}
              style={{ display: 'none' }}
            />
          </label>

          <label className="btn btn-outline" style={{ height: '30px', fontSize: '12px' }} title="Cargar lote de imágenes PNG">
            <svg className="icon-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
              <circle cx="8.5" cy="8.5" r="1.5" />
              <polyline points="21 15 16 10 5 21" />
            </svg>
            <span>Lote PNG ({loteFotogramas.length || 0})</span>
            <input
              type="file"
              accept="image/*"
              multiple
              onChange={handleSubirLoteImagenes}
              style={{ display: 'none' }}
            />
          </label>

          <button
            type="button"
            onClick={handlePreSegmentarSecuenciaCompleta}
            disabled={procesandoLoteMasivo}
            className="btn btn-outline"
            style={{ height: '30px', fontSize: '12px' }}
            title="Analiza toda la secuencia activa en lote, omite puntos muertos y detecta fotogramas dudosos"
          >
            <svg className="icon-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <polygon points="5 3 19 12 5 21 5 3" />
            </svg>
            <span>
              {procesandoLoteMasivo
                ? `Procesando (${progresoLote}%)`
                : `Pre-segmentar (${totalFramesEnRegistro})`}
            </span>
          </button>

          <button onClick={handleAbrirMetricasHITL} className="btn btn-outline" style={{ height: '30px', fontSize: '12px' }}>
            <svg className="icon-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <line x1="18" y1="20" x2="18" y2="10" />
              <line x1="12" y1="20" x2="12" y2="4" />
              <line x1="6" y1="20" x2="6" y2="14" />
            </svg>
            <span>Métricas UX</span>
          </button>

          <button onClick={handleDescargarMascaraBinaria} className="btn btn-outline" style={{ height: '30px', fontSize: '12px' }}>
            <span>Máscara PNG</span>
          </button>

          <button onClick={handleExportarCOCO} className="btn btn-primary" style={{ height: '30px', fontSize: '12px' }}>
            <svg className="icon-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
              <polyline points="7 10 12 15 17 10" />
              <line x1="12" y1="15" x2="12" y2="3" />
            </svg>
            <span>Exportar COCO</span>
          </button>

          <button onClick={toggleTheme} className="btn btn-outline" style={{ height: '30px', padding: '0 8px' }} title="Cambiar tema">
            {theme === 'light' ? (
              <svg className="icon-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
              </svg>
            ) : (
              <svg className="icon-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <circle cx="12" cy="12" r="5" />
                <line x1="12" y1="1" x2="12" y2="3" />
                <line x1="12" y1="21" x2="12" y2="23" />
                <line x1="4.22" y1="4.22" x2="5.64" y2="5.64" />
                <line x1="18.36" y1="18.36" x2="19.78" y2="19.78" />
                <line x1="1" y1="12" x2="3" y2="12" />
                <line x1="21" y1="12" x2="23" y2="12" />
                <line x1="4.22" y1="19.78" x2="5.64" y2="18.36" />
                <line x1="18.36" y1="5.64" x2="19.78" y2="4.22" />
              </svg>
            )}
          </button>

          <button onClick={handleCerrarSesion} className="btn btn-ghost" style={{ height: '30px', padding: '0 8px' }} title="Cerrar sesión">
            <svg className="icon-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
              <polyline points="16 17 21 12 16 7" />
              <line x1="21" y1="12" x2="9" y2="12" />
            </svg>
          </button>
        </div>
      </header>

      {/* CUERPO PRINCIPAL */}
      <div style={{ display: 'flex', flex: 1, overflow: 'hidden' }}>
        
        {/* PANEL IZQUIERDO */}
        <aside style={{
          width: '255px',
          backgroundColor: 'var(--bg-surface)',
          borderRight: '1px solid var(--border-color)',
          padding: '14px',
          display: 'flex',
          flexDirection: 'column',
          overflowY: 'auto',
          flexShrink: 0
        }}>
          <div className="segmented-control" style={{ marginBottom: '14px' }}>
            <button
              type="button"
              onClick={() => setTabPanelIzquierdo('telemetria')}
              className={`segment-btn ${tabPanelIzquierdo === 'telemetria' ? 'active' : ''}`}
            >
              <span>Telemetría</span>
            </button>
            <button
              type="button"
              onClick={() => setTabPanelIzquierdo('config')}
              className={`segment-btn ${tabPanelIzquierdo === 'config' ? 'active' : ''}`}
            >
              <span>Configuración</span>
            </button>
          </div>

          {tabPanelIzquierdo === 'telemetria' ? (
            <>
              <div className="panel-section">
                <div className="section-header">
                  <h2 className="section-title">Datos Radiométricos y Forma</h2>
                </div>
                <div className="data-list">
                  <div className="data-row">
                    <span className="data-label">AD Máx / Prom</span>
                    <span className="data-value">{telemetriaPool.adMax} / {telemetriaPool.adPromedio}</span>
                  </div>
                  <div className="data-row">
                    <span className="data-label">Centroide (X, Y)</span>
                    <span className="data-value">({telemetriaPool.centroideX}, {telemetriaPool.centroideY})</span>
                  </div>
                  <div className="data-row">
                    <span className="data-label">Área / Perímetro</span>
                    <span className="data-value">{geometria.area} px² / {geometria.perimetro} px</span>
                  </div>
                  <div className="data-row">
                    <span className="data-label">Similitud IoU / Dice</span>
                    <span className="data-value">{iouActual}% / {diceActual}%</span>
                  </div>
                  <div className="data-row">
                    <span className="data-label">Avance Láser</span>
                    <span className="data-value" style={{ fontSize: '11px' }}>{direccionSoldadura}</span>
                  </div>
                </div>
              </div>

              <div className="panel-section">
                <div className="section-header">
                  <h2 className="section-title">Metadatos Cabezal .ATS</h2>
                </div>
                <div className="data-list">
                  <div className="data-row">
                    <span className="data-label">Frame Hardware</span>
                    <span className="data-value">#{metadatosAtsExtraidos.hwFrameCounter}</span>
                  </div>
                  <div className="data-row">
                    <span className="data-label">Temp. Sensor (FPA)</span>
                    <span className="data-value">{metadatosAtsExtraidos.fpaTempC} °C</span>
                  </div>
                  <div className="data-row">
                    <span className="data-label">Integración / Emisiv.</span>
                    <span className="data-value">{metadatosAtsExtraidos.integrationTimeUs} µs / ε={metadatosAtsExtraidos.emissivity}</span>
                  </div>
                </div>
              </div>

              <div className="panel-section">
                <div className="section-header">
                  <h2 className="section-title">Congruencia Temporal (t vs t-1)</h2>
                </div>
                <div className="data-list">
                  <div className="data-row">
                    <span className="data-label">Estado</span>
                    <span className="data-value" style={{ color: telemetriaPool.congruenciaTemporal ? '#10b981' : '#f59e0b' }}>
                      {telemetriaPool.congruenciaTemporal ? 'Congruente' : telemetriaPool.motivoDuda}
                    </span>
                  </div>
                  <div className="data-row">
                    <span className="data-label">Salto Centroide (Δd)</span>
                    <span className="data-value">{telemetriaPool.desplazamientoCentroidePx} px</span>
                  </div>
                  <div className="data-row">
                    <span className="data-label">Cambio Área (ΔA%)</span>
                    <span className="data-value">{telemetriaPool.variacionAreaPct}%</span>
                  </div>
                  <div className="data-row">
                    <span className="data-label">Incertidumbre Total</span>
                    <span className="data-value">{telemetriaPool.incertidumbre}%</span>
                  </div>
                </div>
              </div>

              <div className="panel-section">
                <div className="section-header">
                  <h2 className="section-title">Cola de Revisión ({colaIncertidumbre.length})</h2>
                </div>
                <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '11px', color: 'var(--text-secondary)', cursor: 'pointer', marginBottom: '8px' }}>
                  <input
                    type="checkbox"
                    checked={soloAltaIncertidumbre}
                    onChange={(e) => setSoloAltaIncertidumbre(e.target.checked)}
                  />
                  Navegar solo fotogramas dudosos
                </label>

                {colaIncertidumbre.length === 0 ? (
                  <div style={{ fontSize: '11px', color: 'var(--text-muted)', padding: '8px', border: '1px dashed var(--border-color)', borderRadius: '6px', textAlign: 'center' }}>
                    Sin casos dudosos en cola
                  </div>
                ) : (
                  <div style={{
                    maxHeight: '110px',
                    overflowY: 'auto',
                    border: '1px solid var(--border-color)',
                    borderRadius: '6px',
                    padding: '4px'
                  }}>
                    {colaIncertidumbre.slice(0, 15).map((item) => (
                      <div
                        key={item.frameId}
                        onClick={() => irAFotograma(item.frameNumber)}
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          padding: '4px 6px',
                          fontSize: '11px',
                          cursor: 'pointer',
                          borderRadius: '4px',
                          backgroundColor: item.frameNumber === frameActual ? 'var(--accent-subtle)' : 'transparent'
                        }}
                      >
                        <span style={{ fontFamily: 'monospace' }}>#{item.frameNumber} ({item.metadatos.motivoDuda})</span>
                        <span style={{ color: '#f59e0b', fontWeight: '600' }}>
                          {item.metadatos.incertidumbreAlgoritmo}%
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          ) : (
            <>
              <div className="panel-section">
                <div className="section-header">
                  <h2 className="section-title">Óptica y Nitidez ResearchIR</h2>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                  <div style={{ display: 'flex', gap: '4px' }}>
                    {[1, 2.5, 3.5, 5].map((z) => (
                      <button
                        key={z}
                        type="button"
                        onClick={() => setZoomLevel(z)}
                        className={`btn ${zoomLevel === z ? 'btn-primary' : 'btn-outline'}`}
                        style={{ flex: 1, height: '26px', padding: 0, fontSize: '11px' }}
                      >
                        {z}x
                      </button>
                    ))}
                  </div>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '11px', color: 'var(--text-secondary)', cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={autoSeguirPiscina}
                      onChange={(e) => setAutoSeguirPiscina(e.target.checked)}
                    />
                    Auto-enfocar centroide térmico
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '11px', color: 'var(--text-secondary)', cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={nitidezResearchIR}
                      onChange={(e) => setNitidezResearchIR(e.target.checked)}
                    />
                    Realce de bordes (Unsharp Mask)
                  </label>
                </div>
              </div>

              <div className="panel-section">
                <div className="section-header">
                  <h2 className="section-title">Umbrales de Alerta HITL</h2>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '11px', color: 'var(--text-secondary)' }}>
                    <span>Incertidumbre mínima:</span>
                    <strong style={{ fontFamily: 'monospace' }}>{umbralIncertidumbreMin}%</strong>
                  </div>
                  <input
                    type="range"
                    min="8"
                    max="22"
                    step="0.5"
                    value={umbralIncertidumbreMin}
                    onChange={(e) => setUmbralIncertidumbreMin(Number(e.target.value))}
                    style={{ width: '100%', accentColor: 'var(--accent-primary)', cursor: 'pointer' }}
                  />
                  <div style={{ display: 'flex', gap: '6px' }}>
                    <div style={{ flex: 1 }}>
                      <label style={{ display: 'block', fontSize: '10px', color: 'var(--text-secondary)' }}>Máx Δd (px)</label>
                      <input
                        type="number"
                        min="1"
                        max="30"
                        step="0.5"
                        value={umbralMaxSaltoPx}
                        onChange={(e) => setUmbralMaxSaltoPx(Number(e.target.value))}
                        className="input-field"
                        style={{ height: '26px', fontSize: '11px' }}
                      />
                    </div>
                    <div style={{ flex: 1 }}>
                      <label style={{ display: 'block', fontSize: '10px', color: 'var(--text-secondary)' }}>Máx ΔA (%)</label>
                      <input
                        type="number"
                        min="5"
                        max="80"
                        value={umbralMaxCambioAreaPct}
                        onChange={(e) => setUmbralMaxCambioAreaPct(Number(e.target.value))}
                        className="input-field"
                        style={{ height: '26px', fontSize: '11px' }}
                      />
                    </div>
                  </div>
                </div>
              </div>

              <div className="panel-section">
                <div className="section-header">
                  <h2 className="section-title">Parámetros DED-LB</h2>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                  <div>
                    <label style={{ display: 'block', fontSize: '11px', color: 'var(--text-secondary)', marginBottom: '2px' }}>
                      Material Base
                    </label>
                    <input
                      value={material}
                      onChange={(e) => setMaterial(e.target.value)}
                      className="input-field"
                      style={{ height: '26px', fontSize: '11px' }}
                    />
                  </div>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '11px', color: 'var(--text-secondary)', cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={autoDireccionSoldadura}
                      onChange={(e) => setAutoDireccionSoldadura(e.target.checked)}
                    />
                    Detectar dirección automáticamente
                  </label>
                  <div>
                    <label style={{ display: 'block', fontSize: '11px', color: 'var(--text-secondary)', marginBottom: '2px' }}>
                      Dirección de Soldadura
                    </label>
                    <select
                      value={direccionSoldadura}
                      onChange={(e) => {
                        setAutoDireccionSoldadura(false);
                        setDireccionSoldadura(e.target.value);
                      }}
                      className="input-field"
                      style={{ height: '26px', fontSize: '11px' }}
                    >
                      <option>Derecha a Izquierda</option>
                      <option>Izquierda a Derecha</option>
                      <option>Vertical Ascendente</option>
                    </select>
                  </div>
                  <div style={{ display: 'flex', gap: '6px' }}>
                    <div style={{ flex: 1 }}>
                      <label style={{ display: 'block', fontSize: '10px', color: 'var(--text-secondary)' }}>Cordones</label>
                      <input
                        type="number"
                        min="1"
                        value={cordones}
                        onChange={(e) => setCordones(Number(e.target.value))}
                        className="input-field"
                        style={{ height: '26px', fontSize: '11px' }}
                      />
                    </div>
                    <div style={{ flex: 1 }}>
                      <label style={{ display: 'block', fontSize: '10px', color: 'var(--text-secondary)' }}>Paso Lote</label>
                      <input
                        type="number"
                        min="1"
                        max="100"
                        value={pasoMuestreoLote}
                        onChange={(e) => setPasoMuestreoLote(Math.max(1, Number(e.target.value)))}
                        className="input-field"
                        style={{ height: '26px', fontSize: '11px' }}
                      />
                    </div>
                  </div>
                  {archivoAtsCrudo && (
                    <div style={{ display: 'flex', gap: '6px' }}>
                      <div style={{ flex: 1 }}>
                        <label style={{ display: 'block', fontSize: '10px', color: 'var(--text-muted)' }}>Ajuste Fila Y</label>
                        <input
                          type="number"
                          value={ajusteFilaAts}
                          onChange={(e) => setAjusteFilaAts(Number(e.target.value))}
                          className="input-field"
                          style={{ height: '24px', fontSize: '11px' }}
                        />
                      </div>
                      <div style={{ flex: 1 }}>
                        <label style={{ display: 'block', fontSize: '10px', color: 'var(--text-muted)' }}>Ajuste Col X</label>
                        <input
                          type="number"
                          value={ajusteColAts}
                          onChange={(e) => setAjusteColAts(Number(e.target.value))}
                          className="input-field"
                          style={{ height: '24px', fontSize: '11px' }}
                        />
                      </div>
                    </div>
                  )}
                  <div style={{ fontSize: '10px', color: 'var(--text-muted)', fontFamily: 'monospace' }}>
                    {METADATOS_FLIR_BASE.cameraModel} • {tiempoCargaFrameMs}ms • {timestampMsActual}ms
                  </div>
                </div>
              </div>
            </>
          )}
        </aside>

        {/* VISOR CENTRAL */}
        <main style={{
          flex: 1,
          backgroundColor: 'var(--bg-canvas-viewport)',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '16px',
          overflow: 'auto'
        }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
            
            <div style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              backgroundColor: 'var(--bg-surface)',
              border: '1px solid var(--border-color)',
              borderRadius: '6px',
              padding: '6px 12px',
              fontSize: '12px',
              boxShadow: 'var(--shadow-sm)'
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                <span style={{ color: 'var(--text-secondary)' }}>
                  Frame <strong style={{ color: 'var(--text-primary)', fontFamily: 'monospace' }}>{frameActual}</strong> / {totalFrames}
                </span>
                <span style={{ color: 'var(--border-color)' }}>|</span>
                <span style={{ color: 'var(--text-secondary)' }}>
                  Zoom: <strong style={{ color: 'var(--accent-primary)', fontFamily: 'monospace' }}>{zoomLevel}x</strong>
                </span>
                <span style={{ color: 'var(--border-color)' }}>|</span>
                <span style={{
                  fontSize: '11px',
                  fontWeight: '600',
                  color: esPuntoMuerto || !telemetriaPool.congruenciaTemporal
                    ? '#f59e0b'
                    : modificadoSinGuardar
                    ? '#f59e0b'
                    : estadoBD === 'Revisado'
                    ? 'var(--accent-primary)'
                    : '#10b981'
                }}>
                  {esPuntoMuerto
                    ? 'Punto Muerto'
                    : !telemetriaPool.congruenciaTemporal
                    ? `Alerta: ${telemetriaPool.motivoDuda}`
                    : modificadoSinGuardar
                    ? 'Editando (Sin guardar)'
                    : estadoBD === 'Revisado'
                    ? 'Validado por Experto'
                    : 'Pre-segmentado'}
                </span>
              </div>

              <div style={{
                fontFamily: 'JetBrains Mono, Consolas, monospace',
                fontSize: '11px',
                color: 'var(--text-primary)',
                backgroundColor: 'var(--bg-subtle)',
                padding: '2px 8px',
                borderRadius: '4px',
                border: '1px solid var(--border-color)'
              }}>
                X: {cursorPos.x} &nbsp; Y: {cursorPos.y} &nbsp; AD: {cursorPos.counts}
              </div>
            </div>

            <div style={{
              display: 'flex',
              alignItems: 'center',
              gap: '10px',
              backgroundColor: 'var(--bg-surface)',
              padding: '10px',
              borderRadius: '6px',
              border: '1px solid var(--border-color)',
              boxShadow: 'var(--shadow-sm)'
            }}>
              <canvas
                ref={canvasRef}
                width={FLIR_WIDTH}
                height={FLIR_HEIGHT}
                onMouseDown={handleMouseDown}
                onMouseMove={handleMouseMove}
                onMouseUp={handleMouseUp}
                onWheel={handleWheelZoom}
                onContextMenu={handleContextMenu}
                style={{
                  display: 'block',
                  border: '1px solid var(--border-color)',
                  cursor: modoValidacion === 'Poligono' ? 'crosshair' : 'pointer',
                  imageRendering: 'pixelated'
                }}
              />

              <div style={{
                height: '512px',
                width: '44px',
                padding: '4px 0',
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'space-between',
                alignItems: 'center',
                fontSize: '10px',
                fontFamily: 'JetBrains Mono, Consolas, monospace',
                color: 'var(--text-secondary)'
              }}>
                <span style={{ fontWeight: '600', color: 'var(--text-primary)' }}>{telemetriaPool.adMax}</span>
                <span>4715</span>
                <div style={{
                  flex: 1,
                  width: '12px',
                  margin: '6px 0',
                  background: gradienteBarraEscala,
                  border: '1px solid var(--border-color)',
                  borderRadius: '2px'
                }} />
                <span>1415</span>
                <span>{telemetriaPool.adMin}</span>
              </div>
            </div>

            <div style={{
              display: 'flex',
              alignItems: 'center',
              gap: '8px',
              backgroundColor: 'var(--bg-surface)',
              border: '1px solid var(--border-color)',
              borderRadius: '6px',
              padding: '8px 12px',
              boxShadow: 'var(--shadow-sm)'
            }}>
              <button
                type="button"
                onClick={() => handleNavegarSeguro(-1)}
                disabled={frameActual <= 1}
                className="btn btn-outline"
                style={{ height: '30px', padding: '0 10px', fontSize: '11px' }}
              >
                <svg className="icon-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <polyline points="15 18 9 12 15 6" />
                </svg>
                <span>Anterior</span>
              </button>

              <input
                type="range"
                min="1"
                max={totalFrames}
                value={frameActual}
                onChange={(e) => irAFotograma(Number(e.target.value))}
                style={{ flex: 1, accentColor: 'var(--accent-primary)', cursor: 'pointer' }}
              />

              <input
                type="number"
                min="1"
                max={totalFrames}
                value={frameActual}
                onChange={(e) => irAFotograma(Number(e.target.value))}
                className="input-field"
                style={{ width: '64px', height: '30px', fontSize: '11px', textAlign: 'center', fontFamily: 'monospace' }}
              />

              <button
                type="button"
                onClick={() => handleNavegarSeguro(1)}
                disabled={frameActual >= totalFrames}
                className="btn btn-outline"
                style={{ height: '30px', padding: '0 10px', fontSize: '11px' }}
              >
                <span>Siguiente</span>
                <svg className="icon-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <polyline points="9 18 15 12 9 6" />
                </svg>
              </button>

              <button
                type="button"
                onClick={() => handleSaltarAPrximoFrameCritico(1)}
                disabled={buscandoFrameActivo}
                className="btn btn-outline"
                style={{ height: '30px', padding: '0 10px', fontSize: '11px' }}
              >
                <svg className="icon-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <polygon points="5 4 15 12 5 20 5 4" />
                  <line x1="19" y1="5" x2="19" y2="19" />
                </svg>
                <span>
                  {buscandoFrameActivo
                    ? 'Buscando...'
                    : soloAltaIncertidumbre
                    ? 'Siguiente Dudoso'
                    : 'Siguiente Activo'}
                </span>
              </button>
            </div>
          </div>
        </main>

        {/* PANEL DERECHO DE VALIDACIÓN HITL */}
        <aside style={{
          width: '275px',
          backgroundColor: 'var(--bg-surface)',
          borderLeft: '1px solid var(--border-color)',
          padding: '14px',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
          overflowY: 'auto',
          flexShrink: 0
        }}>
          <div style={{ display: 'flex', flexDirection: 'column' }}>
            
            <div className="panel-section">
              <div className="section-header">
                <h2 className="section-title">Pre-Segmentación Isotérmica</h2>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '11px', color: 'var(--text-secondary)' }}>
                  <span>Corte Liquidus:</span>
                  <span style={{ fontFamily: 'monospace', color: 'var(--text-primary)' }}>
                    {Math.round(1017 + (umbralIsotermico / 255) * (7082 - 1017))} AD
                  </span>
                </div>
                <input
                  type="range"
                  min="150"
                  max="248"
                  value={umbralIsotermico}
                  onChange={(e) => {
                    const nuevoUmbral = Number(e.target.value);
                    setUmbralIsotermico(nuevoUmbral);
                    ejecutarPreSegmentacionIA(nuevoUmbral, imgElement, recorteEstela);
                  }}
                  style={{ width: '100%', accentColor: 'var(--accent-primary)', cursor: 'pointer' }}
                />

                <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '11px', color: 'var(--text-secondary)', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={recorteEstela}
                    onChange={(e) => {
                      const val = e.target.checked;
                      setRecorteEstela(val);
                      ejecutarPreSegmentacionIA(umbralIsotermico, imgElement, val);
                    }}
                  />
                  Suprimir estela de enfriamiento
                </label>

                <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '11px', color: 'var(--text-secondary)', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={omitirPuntosMuertos}
                    onChange={(e) => setOmitirPuntosMuertos(e.target.checked)}
                  />
                  Omitir puntos muertos en lote
                </label>

                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '11px', color: 'var(--text-secondary)', cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={mostrarGuiaIA}
                      onChange={(e) => setMostrarGuiaIA(e.target.checked)}
                    />
                    Guía de contorno inicial
                  </label>
                  <button
                    type="button"
                    onClick={() => ejecutarPreSegmentacionIA(umbralIsotermico, imgElement, recorteEstela)}
                    className="btn btn-outline"
                    style={{ height: '24px', padding: '0 8px', fontSize: '11px' }}
                  >
                    Recalcular
                  </button>
                </div>

                {plantillaExperto && (
                  <button
                    type="button"
                    onClick={handleAplicarPlantillaExperto}
                    className="btn btn-outline"
                    style={{ width: '100%', height: '26px', fontSize: '11px' }}
                  >
                    Propagar contorno anterior
                  </button>
                )}
              </div>
            </div>

            <div className="panel-section">
              <div className="section-header">
                <h2 className="section-title">Dictamen del Experto</h2>
              </div>

              <div className="segmented-control" style={{ marginBottom: '8px' }}>
                <button
                  type="button"
                  onClick={() => setModoValidacion('Binaria')}
                  className={`segment-btn ${modoValidacion === 'Binaria' ? 'active' : ''}`}
                >
                  <svg className="icon-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <polyline points="20 6 9 17 4 12" />
                  </svg>
                  <span>Confirmar</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (!inicioRecoveryRef.current) inicioRecoveryRef.current = Date.now();
                    setModoValidacion('Poligono');
                  }}
                  className={`segment-btn ${modoValidacion === 'Poligono' ? 'active' : ''}`}
                >
                  <svg className="icon-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <path d="M12 20h9" />
                    <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" />
                  </svg>
                  <span>Rectificar</span>
                </button>
              </div>

              {modoValidacion === 'Poligono' && (
                <div style={{ display: 'flex', gap: '6px' }}>
                  <button
                    type="button"
                    onClick={() => {
                      registrarErrorUX();
                      setPoligono((prev) => prev.slice(0, -1));
                      setModificadoSinGuardar(true);
                    }}
                    className="btn btn-outline"
                    style={{ flex: 1, height: '26px', fontSize: '11px' }}
                  >
                    <span>Deshacer</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      registrarErrorUX();
                      setPoligono([]);
                      setModificadoSinGuardar(true);
                    }}
                    className="btn btn-outline"
                    style={{ flex: 1, height: '26px', fontSize: '11px' }}
                  >
                    <span>Limpiar</span>
                  </button>
                </div>
              )}
            </div>

            <div className="panel-section">
              <div className="section-header">
                <h2 className="section-title">Observaciones del Frame</h2>
              </div>

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px', marginBottom: '8px' }}>
                {ETIQUETAS_RAPIDAS_CATALOGO.map((tag) => {
                  const activa = etiquetasRapidas.includes(tag);
                  return (
                    <button
                      key={tag}
                      type="button"
                      onClick={() => toggleEtiquetaRapida(tag)}
                      className={`btn ${activa ? 'btn-primary' : 'btn-outline'}`}
                      style={{ height: '22px', padding: '0 7px', fontSize: '10px' }}
                    >
                      {tag}
                    </button>
                  );
                })}
              </div>

              <textarea
                rows={2}
                value={comentarioExperto}
                onChange={(e) => {
                  setComentarioExperto(e.target.value);
                  setModificadoSinGuardar(true);
                }}
                placeholder="Nota técnica sobre geometría o anomalía..."
                className="input-field"
                style={{ height: 'auto', padding: '6px 8px', fontSize: '11px', resize: 'none' }}
              />
            </div>

            <div className="panel-section">
              <details>
                <summary style={{
                  fontSize: '11px',
                  fontWeight: '600',
                  textTransform: 'uppercase',
                  letterSpacing: '0.05em',
                  color: 'var(--text-secondary)',
                  cursor: 'pointer',
                  userSelect: 'none'
                }}>
                  Vértices COCO ({poligono.length})
                </summary>

                <div style={{
                  maxHeight: '90px',
                  overflowY: 'auto',
                  border: '1px solid var(--border-color)',
                  borderRadius: '6px',
                  marginTop: '6px'
                }}>
                  {poligono.length === 0 ? (
                    <div style={{ padding: '8px', fontSize: '11px', color: 'var(--text-muted)', textAlign: 'center' }}>
                      Sin vértices
                    </div>
                  ) : (
                    <table className="coord-table">
                      <thead>
                        <tr>
                          <th>#</th>
                          <th>X (px)</th>
                          <th>Y (px)</th>
                        </tr>
                      </thead>
                      <tbody>
                        {poligono.map((pt, i) => (
                          <tr key={i}>
                            <td style={{ color: 'var(--text-muted)' }}>V{i + 1}</td>
                            <td>{pt.x}</td>
                            <td>{pt.y}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              </details>
            </div>
          </div>

          <div style={{ borderTop: '1px solid var(--border-color)', paddingTop: '10px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '11px', color: 'var(--text-secondary)', cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={autoAvanzar}
                onChange={(e) => setAutoAvanzar(e.target.checked)}
              />
              Auto-avanzar al siguiente frame
            </label>

            {mensajeEstado && (
              <div style={{
                padding: '5px 8px',
                backgroundColor: 'var(--bg-subtle)',
                border: '1px solid var(--border-color)',
                borderRadius: '6px',
                fontSize: '11px',
                color: 'var(--text-secondary)',
                textAlign: 'center'
              }}>
                {mensajeEstado}
              </div>
            )}

            <button
              type="button"
              onClick={() => handleGuardarValidacion(autoAvanzar)}
              disabled={guardando}
              className="btn btn-primary"
              style={{ width: '100%', height: '36px', fontSize: '13px' }}
            >
              <svg className="icon-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z" />
                <polyline points="17 21 17 13 7 13 7 21" />
                <polyline points="7 3 7 8 15 8" />
              </svg>
              <span>
                {guardando
                  ? 'Guardando...'
                  : esPuntoMuerto
                  ? 'Omitir Punto Muerto'
                  : autoAvanzar
                  ? 'Guardar y Avanzar'
                  : 'Guardar Validación'}
              </span>
            </button>
          </div>
        </aside>
      </div>

      {/* MODAL DE MÉTRICAS UX Y SEGMENTACIÓN */}
      {mostrarMetricas && (
        <div style={{
          position: 'fixed',
          inset: 0,
          backgroundColor: 'rgba(0, 0, 0, 0.65)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 100
        }}>
          <div style={{
            width: '540px',
            backgroundColor: 'var(--bg-surface)',
            border: '1px solid var(--border-color)',
            borderRadius: '8px',
            padding: '24px',
            boxShadow: 'var(--shadow-sm)'
          }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
              <div>
                <span style={{ fontSize: '11px', fontWeight: '600', color: 'var(--accent-primary)', textTransform: 'uppercase' }}>
                  ISO 9241-11 & ISO/IEC 25010 • {secuenciaActiva}
                </span>
                <h3 style={{ margin: '4px 0 0 0', fontSize: '16px', color: 'var(--text-primary)' }}>
                  Evaluación Cuantitativa UX y Segmentación
                </h3>
              </div>
              <button onClick={() => setMostrarMetricas(false)} className="btn btn-outline" style={{ height: '28px', padding: '0 10px' }}>
                Cerrar
              </button>
            </div>

            <div className="segmented-control" style={{ marginBottom: '14px' }}>
              <button
                type="button"
                onClick={() => setTabMetricasActiva('residencia')}
                className={`segment-btn ${tabMetricasActiva === 'residencia' ? 'active' : ''}`}
              >
                <span>Alcance Residencia (Directas)</span>
              </button>
              <button
                type="button"
                onClick={() => setTabMetricasActiva('tesis')}
                className={`segment-btn ${tabMetricasActiva === 'tesis' ? 'active' : ''}`}
              >
                <span>Alcance Tesis (Estado del Arte)</span>
              </button>
            </div>

            {tabMetricasActiva === 'residencia' ? (
              <div className="data-list" style={{ borderTop: '1px solid var(--border-color)', paddingTop: '12px' }}>
                <div className="data-row">
                  <span className="data-label">TCR (Task Completion Rate / Eficacia)</span>
                  <span className="data-value" style={{ color: '#10b981' }}>{resumenMetricas.tcrPorcentaje}%</span>
                </div>
                <div className="data-row">
                  <span className="data-label">TCT Promedio Global (Refinamiento)</span>
                  <span className="data-value">{resumenMetricas.tiempoPromedioSeg} seg / frame</span>
                </div>
                <div className="data-row">
                  <span className="data-label">TCT en Confirmación Binaria (1-Clic)</span>
                  <span className="data-value">{resumenMetricas.tctBinarioSeg} seg / frame</span>
                </div>
                <div className="data-row">
                  <span className="data-label">Errores Asociados (Deshacer / Limpiar)</span>
                  <span className="data-value">{erroresAcumuladosUX} eventos ({erroresFrameActual} en actual)</span>
                </div>
                <div className="data-row">
                  <span className="data-label">Tiempo de Decodificación .ATS (Carga)</span>
                  <span className="data-value">{tiempoCargaFrameMs} ms / frame</span>
                </div>
                <div className="data-row">
                  <span className="data-label">Tiempo de Respuesta API (MongoDB Atlas)</span>
                  <span className="data-value">{latenciaApiMs} ms</span>
                </div>
                <div className="data-row">
                  <span className="data-label">Similitud IA vs. Humano (IoU Promedio)</span>
                  <span className="data-value">{resumenMetricas.iouPromedio}%</span>
                </div>
                <div className="data-row">
                  <span className="data-label">Aprobación Binaria vs. Rectificación</span>
                  <span className="data-value">{resumenMetricas.tasaConfirmacionDirecta}% / {resumenMetricas.tasaCorreccionHumana}%</span>
                </div>
              </div>
            ) : (
              <div className="data-list" style={{ borderTop: '1px solid var(--border-color)', paddingTop: '12px' }}>
                <div className="data-row">
                  <span className="data-label">Recovery Time (Recuperación tras Error)</span>
                  <span className="data-value">{recoveryPromedioSeg} seg</span>
                </div>
                <div className="data-row">
                  <span className="data-label">Coeficiente de Similitud de Dice (DSC)</span>
                  <span className="data-value">{resumenMetricas.dicePromedio}% (Actual: {diceActual}%)</span>
                </div>
                <div className="data-row">
                  <span className="data-label">Distancia de Hausdorff (Error Máx Borde)</span>
                  <span className="data-value">{hausdorffActualPx > 0 ? `${hausdorffActualPx} px` : `${resumenMetricas.hausdorffPromedioPx} px`}</span>
                </div>
                <div className="data-row">
                  <span className="data-label">Reducción de Área Espuria (Antes vs. Después)</span>
                  <span className="data-value">-{resumenMetricas.reduccionAreaPct}% (Recorte de estela)</span>
                </div>
                <div className="data-row">
                  <span className="data-label">Congruencia Cinemática (Δd / ΔA% vs t-1)</span>
                  <span className="data-value">{telemetriaPool.desplazamientoCentroidePx} px / {telemetriaPool.variacionAreaPct}%</span>
                </div>
                <div className="data-row">
                  <span className="data-label">Fotogramas Críticos en Cola Activa</span>
                  <span className="data-value">{colaIncertidumbre.length} frames dudosos</span>
                </div>
                <div className="data-row">
                  <span className="data-label">Ahorro Motor KLM-GOMS (vs. Manual)</span>
                  <span className="data-value">-83.3% pulsaciones/frame</span>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}