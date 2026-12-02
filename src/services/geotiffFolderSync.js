import {
  computeZonalMeansFromRaster,
  parseGeoTiffFile,
  upgradeAllLayersWithStandardTvdi,
} from './geotiffProcessor';
import { saveRasterLayersToDb } from './rasterStore';

export function downsampleRasterForServerCache(layer) {
  const maxPixels = 220000;
  const totalPixels = Math.max(1, layer.width * layer.height);
  const scale = totalPixels > maxPixels ? Math.sqrt(maxPixels / totalPixels) : 1;
  const w = Math.max(1, Math.round(layer.width * scale));
  const h = Math.max(1, Math.round(layer.height * scale));
  const out = new Array(w * h);

  for (let r = 0; r < h; r++) {
    const srcR = Math.min(layer.height - 1, Math.floor((r / h) * layer.height));
    for (let c = 0; c < w; c++) {
      const srcC = Math.min(layer.width - 1, Math.floor((c / w) * layer.width));
      const v = layer.data[srcR * layer.width + srcC];
      out[r * w + c] = Number.isFinite(v) ? Number(v.toFixed(4)) : null;
    }
  }

  return {
    fileName: layer.fileName,
    year: layer.year,
    indexKey: layer.indexKey,
    width: w,
    height: h,
    epsg: layer.epsg,
    wgs84Bounds: layer.wgs84Bounds,
    nativeBbox: layer.nativeBbox,
    minVal: layer.minVal,
    maxVal: layer.maxVal,
    meanVal: layer.meanVal,
    data: out,
  };
}

export async function uploadRawGeoTiffToFolder(file) {
  if (!file) return null;
  const res = await fetch(
    `/api/geotiff-files?name=${encodeURIComponent(file.name)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: file,
    }
  );
  if (!res.ok) return null;
  return res.json().catch(() => null);
}

export async function ingestParsedLayersToServerCache(layers, districtFeatures = []) {
  for (const nl of layers) {
    const districtValues = {};
    if (districtFeatures.length > 0) {
      computeZonalMeansFromRaster(nl, districtFeatures).forEach((v, k) => {
        districtValues[k] = v;
      });
    }
    const compactGrid = downsampleRasterForServerCache(nl);
    await fetch('/api/cache/ingest-tif', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        year: nl.year,
        index: nl.indexKey,
        rasterGrid: compactGrid,
        districtValues,
      }),
    }).catch(() => {});
  }
}

export async function syncGeoTiffFolderFiles({
  existingRasters = [],
  serverCacheEntries = [],
  districtFeatures = [],
  forceAll = false,
  recomputeStandardTvdi = true,
} = {}) {
  const listRes = await fetch('/api/geotiff-files');
  if (!listRes.ok) {
    return { syncedCount: 0, folderFiles: [], allLayers: existingRasters };
  }
  const listJson = await listRes.json();
  const folderFiles = listJson.files ?? [];
  if (folderFiles.length === 0) {
    return { syncedCount: 0, folderFiles, allLayers: existingRasters };
  }

  let effectiveServerEntries = serverCacheEntries;
  if (!forceAll && (!effectiveServerEntries || effectiveServerEntries.length === 0)) {
    try {
      const stRes = await fetch('/api/cache/status');
      if (stRes.ok) {
        const stJson = await stRes.json();
        effectiveServerEntries = stJson.entries ?? [];
      }
    } catch {
      // ignore
    }
  }

  const loadedFileNames = new Set(existingRasters.map((r) => r.fileName));
  const cachedServerFileNames = new Set(
    (effectiveServerEntries || [])
      .filter((e) => e?.source === 'tif_uploaded' && e?.fileName)
      .map((e) => e.fileName)
  );
  const toFetch = forceAll
    ? folderFiles
    : folderFiles.filter(
        (f) => !loadedFileNames.has(f.fileName) && !cachedServerFileNames.has(f.fileName)
      );

  const parsedLayers = [];
  for (const entry of toFetch) {
    const fileRes = await fetch(
      `/api/geotiff-files/${encodeURIComponent(entry.fileName)}`
    );
    if (!fileRes.ok) continue;
    const blob = await fileRes.blob();
    const file = new File([blob], entry.fileName, { type: 'image/tiff' });
    const parsed = await parseGeoTiffFile(file);
    parsedLayers.push(...parsed.layers);
  }

  if (parsedLayers.length === 0) {
    if (recomputeStandardTvdi && existingRasters.length > 0) {
      const needUpgrade = existingRasters.some(
        (l) => l.indexKey === 'tvdi' && l.tvdiMethod !== 'sandholt_pixel' && l.totalBands > 1
      );
      if (needUpgrade) {
        const upgraded = upgradeAllLayersWithStandardTvdi(existingRasters);
        if (upgraded.upgradedLayers.length > 0) {
          await saveRasterLayersToDb(upgraded.layers);
          await ingestParsedLayersToServerCache(upgraded.upgradedLayers, districtFeatures);
          return {
            syncedCount: upgraded.upgradedLayers.length,
            folderFiles,
            allLayers: upgraded.layers,
          };
        }
      }
    }
    return { syncedCount: 0, folderFiles, allLayers: existingRasters };
  }

  const orderedParsed = [...parsedLayers].sort(
    (a, b) => (a.totalBands > 1 ? 0 : 1) - (b.totalBands > 1 ? 0 : 1)
  );

  const mergedMap = new Map();
  for (const ex of existingRasters) {
    mergedMap.set(`${ex.year}_${ex.indexKey}`, ex);
  }
  for (const nl of orderedParsed) {
    mergedMap.set(`${nl.year}_${nl.indexKey}`, nl);
  }
  let allLayers = Array.from(mergedMap.values());

  const cacheMap = new Map();
  for (const nl of orderedParsed) {
    cacheMap.set(`${nl.year}_${nl.indexKey}`, nl);
  }

  if (recomputeStandardTvdi) {
    const upgraded = upgradeAllLayersWithStandardTvdi(allLayers);
    allLayers = upgraded.layers;
    for (const ul of upgraded.upgradedLayers) {
      cacheMap.set(`${ul.year}_${ul.indexKey}`, ul);
    }
  }

  const layersToIngest = Array.from(cacheMap.values());
  await saveRasterLayersToDb(allLayers);
  await ingestParsedLayersToServerCache(layersToIngest, districtFeatures);

  return {
    syncedCount: layersToIngest.length,
    folderFiles,
    allLayers,
  };
}
