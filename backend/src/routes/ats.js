const express = require('express');
const fs = require('fs');
const path = require('path');
const router = express.Router();
const ThermalData = require('../models/ThermalData');

// Carpeta donde residen los archivos RC1.ats, RC2.ats, RC3.ats, RC4.ats y salidas de YOLO
const DATASET_DIR = path.join(__dirname, '../../dataset');

const FLIR_PIXELS = 640 * 512;
const FLIR_FRAME_BYTES = FLIR_PIXELS * 2;
const STRIDE_ESTIMADO = 656638;
const VENTANA_LECTURA = FLIR_FRAME_BYTES * 2 + 16384;

// 1. Obtener información de la secuencia .ATS alojada en el Backend (total de frames y estado YOLO)
router.get('/info/:secuencia', async (req, res) => {
  try {
    const { secuencia } = req.params;
    const rutaAts = path.join(DATASET_DIR, secuencia);

    if (!fs.existsSync(rutaAts)) {
      return res.status(200).json({
        disponibleEnServidor: false,
        mensaje: `Coloque el archivo ${secuencia} en la carpeta backend/dataset/`
      });
    }

    const stats = fs.statSync(rutaAts);
    const totalFrames = Math.max(1, Math.floor(stats.size / STRIDE_ESTIMADO));

    // Verificar si existe archivo de predicciones de YOLO de Carlos en backend/dataset/
    const nombreBase = secuencia.replace(/\.[^/.]+$/, '');
    const rutaYoloJson = path.join(DATASET_DIR, `yolo_${nombreBase}.json`);
    const yoloDisponible = fs.existsSync(rutaYoloJson);

    res.status(200).json({
      disponibleEnServidor: true,
      secuencia,
      sizeGB: Number((stats.size / (1024 ** 3)).toFixed(2)),
      totalFrames,
      yoloDisponible
    });
  } catch (error) {
    console.error('Error al leer info de .ATS:', error);
    res.status(500).json({ error: 'Error al inspeccionar el archivo .ATS en el servidor' });
  }
});

// 2. Servir el bloque binario de 14-bits de un fotograma específico directamente desde el disco del servidor
router.get('/frame-binary', async (req, res) => {
  try {
    const { secuencia = 'RC1.ats', frame = 1 } = req.query;
    const numeroFrame = Math.max(1, Number(frame));
    const rutaAts = path.join(DATASET_DIR, secuencia);

    if (!fs.existsSync(rutaAts)) {
      return res.status(404).json({ error: `Archivo ${secuencia} no encontrado en backend/dataset/` });
    }

    const stats = fs.statSync(rutaAts);
    const posAprox = Math.max(0, (numeroFrame - 1) * STRIDE_ESTIMADO);
    const inicioSlice = Math.max(0, Math.min(stats.size - VENTANA_LECTURA, posAprox));
    const bytesALeer = Math.min(VENTANA_LECTURA, stats.size - inicioSlice);

    const buffer = Buffer.alloc(bytesALeer);
    const fd = fs.openSync(rutaAts, 'r');
    fs.readSync(fd, buffer, 0, bytesALeer, inicioSlice);
    fs.closeSync(fd);

    res.setHeader('Content-Type', 'application/octet-stream');
    res.send(buffer);
  } catch (error) {
    console.error('Error leyendo bloque binario .ATS:', error);
    res.status(500).json({ error: 'Error al extraer fotograma desde el archivo .ATS' });
  }
});

// 3. Sincronizar automáticamente las predicciones YOLO de Carlos desde el Backend hacia MongoDB Atlas
router.post('/sync-yolo/:secuencia', async (req, res) => {
  try {
    const { secuencia } = req.params;
    const nombreBase = secuencia.replace(/\.[^/.]+$/, '');
    const rutaYoloJson = path.join(DATASET_DIR, `yolo_${nombreBase}.json`);

    if (!fs.existsSync(rutaYoloJson)) {
      return res.status(404).json({
        error: `No se encontró backend/dataset/yolo_${nombreBase}.json`
      });
    }

    const contenido = JSON.parse(fs.readFileSync(rutaYoloJson, 'utf-8'));
    const lista = Array.isArray(contenido) ? contenido : (contenido.predictions || []);

    const operaciones = lista
      .filter((item) => Array.isArray(item.polygon) && item.polygon.length >= 3)
      .map((item) => {
        const numF = Number(item.frame_number ?? item.frameNumber);
        const frameId = `${secuencia}_frame_${numF}`;
        const pts = item.polygon.map((p) => ({
          x: Math.round(Number(p.x ?? p[0])),
          y: Math.round(Number(p.y ?? p[1]))
        }));
        const conf = Number(item.confidence ?? 0.88);

        return {
          updateOne: {
            filter: { frameId, estado: { $ne: 'Revisado' } },
            update: {
              $set: {
                frameId,
                imageUrl: `/dataset/${secuencia}/${frameId}.png`,
                poligonoPreEtiquetado: pts,
                poligono: pts,
                 'metadatos.incertidumbreAlgoritmo': Number(((1 - conf) * 100).toFixed(1)),
                'metadatos.tempMaxima': item.max_ad || 7082,
                'metadatos.tempPromedio': item.mean_ad || 6250
              },
              $setOnInsert: {
                estado: 'Pendiente',
                tipoValidacion: 'Ninguna',
                validadorId: 'yolo_carlos_backend'
              }
            },
            upsert: true
          }
        };
      });

    if (operaciones.length > 0) {
      await ThermalData.bulkWrite(operaciones, { ordered: false });
    }

    res.status(200).json({
      mensaje: `Sincronizadas ${operaciones.length} pre-segmentaciones YOLO en MongoDB Atlas`,
      totalSincronizados: operaciones.length
    });
  } catch (error) {
    console.error('Error sincronizando YOLO en backend:', error);
    res.status(500).json({ error: 'Error al sincronizar predicciones YOLO en el backend' });
  }
});

module.exports = router;