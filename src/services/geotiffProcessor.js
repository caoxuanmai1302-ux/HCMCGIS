import { fromArrayBuffer } from 'geotiff';
import proj4 from 'proj4';
import { getRgbForIndex } from '../shared/indices';

proj4.defs(
  'EPSG:32648',
  '+proj=utm +zone=48 +datum=WGS84 +units=m +no_defs +type=crs'
);
proj4.defs(
  'EPSG:32649',
  '+proj=utm +zone=49 +datum=WGS84 +units=m +no_defs +type=crs'
);
proj4.defs(
  'EPSG:3857',
  '+proj=merc +a=6378137 +b=6378137 +lat_ts=0 +lon_0=0 +x_0=0 +y_0=0 +k=1 +units=m +nadgrids=@null +wktext +no_defs +type=crs'
);

function resolveEpsgFromGeoKeys(geoKeys) {
  if (!geoKeys) return 4326;
  const projCode = Number(geoKeys['ProjectedCSTypeGeoKey']);
  if (Number.isFinite(projCode) && projCode > 0 && projCode !== 32767) {
    return projCode;
  }
  const geogCode = Number(geoKeys['GeographicTypeGeoKey']);
  if (Number.isFinite(geogCode) && geogCode > 0 && geogCode !== 32767) {
    return geogCode;
  }
  return 4326;
}

function toWgs84(x, y, epsg) {
  if (epsg === 4326) return [x, y];
  const crs = `EPSG:${epsg}`;
  if (proj4.defs(crs)) {
    const [lng, lat] = proj4(crs, 'EPSG:4326', [x, y]);
    return [lng, lat];
  }
  if (Math.abs(x) > 180 || Math.abs(y) > 90) {
    const [lng, lat] = proj4('EPSG:32648', 'EPSG:4326', [x, y]);
    return [lng, lat];
  }
  return [x, y];
}

function fromWgs84(lng, lat, epsg) {
  if (epsg === 4326) return [lng, lat];
  const crs = `EPSG:${epsg}`;
  if (proj4.defs(crs)) {
    const [x, y] = proj4('EPSG:4326', crs, [lng, lat]);
    return [x, y];
  }
  return [lng, lat];
}

function detectYearAndIndexFromFilename(fileName) {
  const yearMatch = fileName.match(/(201[3-9]|202[0-9]|2030)/);
  const year = yearMatch ? Number(yearMatch[1]) : 2024;
  const lower = fileName.toLowerCase();
  if (lower.includes('lst') || lower.includes('nhiet')) return { year, index: 'lst' };
  if (lower.includes('ndvi')) return { year, index: 'ndvi' };
  if (lower.includes('tvdi')) return { year, index: 'tvdi' };
  if (lower.includes('vci')) return { year, index: 'vci' };
  if (lower.includes('tci')) return { year, index: 'tci' };
  if (lower.includes('vhi')) return { year, index: 'vhi' };
  return { year, index: 'multiband' };
}

function guessIndexByRange(min, max, bandIdx, totalBands = 1) {
  if (totalBands === 6) {
    if (bandIdx === 0 && max > 15 && max <= 65 && min >= 5) return 'lst';
    if (bandIdx === 1 && min >= -1 && max <= 1.05) return 'ndvi';
    if (bandIdx === 2 && min >= 0 && max <= 1.05) return 'tvdi';
    if (bandIdx === 3 && min >= 0 && max <= 100.5) return 'vci';
    if (bandIdx === 4 && min >= 0 && max <= 100.5) return 'tci';
    if (bandIdx === 5 && min >= 0 && max <= 100.5) return 'vhi';
  }
  if (max > 18 && max <= 60 && min >= 10) return 'lst';
  if (bandIdx === 2 && min >= 0 && max <= 1.05) return 'tvdi';
  if (min >= -1 && max <= 1 && min < 0.25) return 'ndvi';
  if (min >= 0 && max <= 1.05) return bandIdx === 2 ? 'tvdi' : 'ndvi';
  if (max > 1.5 && max <= 100) {
    if (bandIdx === 3) return 'vci';
    if (bandIdx === 4) return 'tci';
    return 'vhi';
  }
  const order = ['lst', 'ndvi', 'tvdi', 'vci', 'tci', 'vhi'];
  return order[bandIdx % order.length];
}

function isValidPixel(v, noData) {
  if (!Number.isFinite(v)) return false;
  if (noData !== null && Math.abs(v - noData) < 1e-6) return false;
  if (v <= -9990 || v >= 1e20) return false;
  return true;
}

export async function parseGeoTiffFile(file, overrideYear, bandMapping) {
  const buffer = await file.arrayBuffer();
  const tiff = await fromArrayBuffer(buffer);
  const image = await tiff.getImage();

  const rawWidth = image.getWidth();
  const rawHeight = image.getHeight();
  const bbox = image.getBoundingBox();
  const geoKeys = image.getGeoKeys();
  let epsg = resolveEpsgFromGeoKeys(geoKeys);
  if (epsg === 4326 && (Math.abs(bbox[0]) > 180 || Math.abs(bbox[1]) > 90)) {
    epsg = 32648;
  }

  const [westLng, southLat] = toWgs84(bbox[0], bbox[1], epsg);
  const [eastLng, northLat] = toWgs84(bbox[2], bbox[3], epsg);
  const wgs84Bounds = [
    [southLat, westLng],
    [northLat, eastLng],
  ];

  const noDataRaw = image.getGDALNoData();
  const noData = noDataRaw !== null && Number.isFinite(noDataRaw) ? Number(noDataRaw) : null;

  const maxDim = 2200;
  const maxPixels = 2_400_000;
  const dimScale = maxDim / Math.max(rawWidth, rawHeight);
  const areaScale = Math.sqrt(maxPixels / Math.max(1, rawWidth * rawHeight));
  const scale = Math.min(1, dimScale, areaScale);
  const targetWidth = Math.max(1, Math.round(rawWidth * scale));
  const targetHeight = Math.max(1, Math.round(rawHeight * scale));

  const rasters = await image.readRasters({
    width: targetWidth,
    height: targetHeight,
    interleave: false,
  });

  const bandArrays = Array.isArray(rasters) ? rasters : [rasters];
  const detected = detectYearAndIndexFromFilename(file.name);
  const year = overrideYear ?? detected.year;

  const bandPreviews = [];
  const layers = [];

  for (let b = 0; b < bandArrays.length; b++) {
    const src = bandArrays[b];
    const floatData = new Float32Array(src.length);

    let min = Infinity;
    let max = -Infinity;
    let sum = 0;
    let count = 0;

    for (let i = 0; i < src.length; i++) {
      const val = Number(src[i]);
      if (isValidPixel(val, noData)) {
        floatData[i] = val;
        if (val < min) min = val;
        if (val > max) max = val;
        sum += val;
        count++;
      } else {
        floatData[i] = NaN;
      }
    }

    if (count === 0) {
      min = 0;
      max = 0;
    }
    const mean = count > 0 ? sum / count : 0;

    const suggestedIndex =
      bandMapping && bandMapping[b]
        ? bandMapping[b]
        : bandArrays.length === 1 && detected.index !== 'multiband'
        ? detected.index
        : guessIndexByRange(min, max, b, bandArrays.length);

    bandPreviews.push({
      bandIndex: b,
      min: Number(min.toFixed(4)),
      max: Number(max.toFixed(4)),
      mean: Number(mean.toFixed(4)),
      suggestedIndex,
    });

    layers.push({
      id: `tif-${year}-${suggestedIndex}-b${b}-${Date.now()}`,
      fileName: file.name,
      year,
      indexKey: suggestedIndex,
      bandIndex: b,
      totalBands: bandArrays.length,
      width: targetWidth,
      height: targetHeight,
      epsg,
      wgs84Bounds,
      nativeBbox: bbox,
      noData,
      minVal: Number(min.toFixed(4)),
      maxVal: Number(max.toFixed(4)),
      meanVal: Number(mean.toFixed(4)),
      data: floatData,
      uploadedAt: new Date().toISOString(),
    });
  }

  return {
    inspection: {
      fileName: file.name,
      detectedYear: year,
      detectedIndex: detected.index,
      width: targetWidth,
      height: targetHeight,
      bandCount: bandArrays.length,
      epsg,
      wgs84Bounds,
      bandPreviews,
    },
    layers,
  };
}

export function computeRasterStretchRange(layer) {
  const arr = layer.data;
  const step = Math.max(1, Math.floor(arr.length / 40000));
  const samples = [];
  for (let i = 0; i < arr.length; i += step) {
    const v = arr[i];
    if (Number.isFinite(v)) samples.push(v);
  }
  if (samples.length < 16) {
    return { min: layer.minVal, max: layer.maxVal };
  }
  samples.sort((a, b) => a - b);

  const [lowPct, highPct] =
    layer.indexKey === 'ndvi'
      ? [0.04, 0.82]
      : layer.indexKey === 'lst'
      ? [0.03, 0.95]
      : [0.02, 0.96];

  const pLow = samples[Math.floor(samples.length * lowPct)];
  const pHigh = samples[Math.min(samples.length - 1, Math.floor(samples.length * highPct))];
  if (!Number.isFinite(pLow) || !Number.isFinite(pHigh) || pHigh - pLow < 1e-6) {
    return { min: layer.minVal, max: layer.maxVal };
  }
  return { min: pLow, max: pHigh };
}

export function renderRasterToDataUrl(layer, stretchRange = null, autoStretch = true) {
  const canvas = document.createElement('canvas');
  canvas.width = layer.width;
  canvas.height = layer.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  const resolvedRange = stretchRange
    ? stretchRange
    : autoStretch
    ? computeRasterStretchRange(layer)
    : null;

  const imgData = ctx.createImageData(layer.width, layer.height);
  const pixels = imgData.data;
  const arr = layer.data;

  for (let i = 0; i < arr.length; i++) {
    const val = arr[i];
    const offset = i * 4;
    if (!Number.isFinite(val)) {
      pixels[offset + 3] = 0;
      continue;
    }
    const [r, g, b] = resolvedRange
      ? getRgbForIndex(layer.indexKey, val, resolvedRange.min, resolvedRange.max)
      : getRgbForIndex(layer.indexKey, val);
    pixels[offset] = r;
    pixels[offset + 1] = g;
    pixels[offset + 2] = b;
    pixels[offset + 3] = 255;
  }

  ctx.putImageData(imgData, 0, 0);
  return canvas.toDataURL('image/png');
}

export function sampleRasterAtLatLng(layer, lat, lng) {
  const [x, y] = fromWgs84(lng, lat, layer.epsg);
  const [minX, minY, maxX, maxY] = layer.nativeBbox;
  if (x < minX || x > maxX || y < minY || y > maxY) return null;

  const col = Math.min(
    layer.width - 1,
    Math.max(0, Math.floor(((x - minX) / (maxX - minX)) * layer.width))
  );
  const row = Math.min(
    layer.height - 1,
    Math.max(0, Math.floor(((maxY - y) / (maxY - minY)) * layer.height))
  );

  const val = layer.data[row * layer.width + col];
  return Number.isFinite(val) ? val : null;
}

function pointInPolygon(lng, lat, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];
    const intersect =
      yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export function computeZonalMeansFromRaster(layer, features) {
  const results = new Map();
  const [south, west] = layer.wgs84Bounds[0];
  const [north, east] = layer.wgs84Bounds[1];

  for (const feat of features) {
    const outerRings =
      feat.geometry.type === 'MultiPolygon'
        ? feat.geometry.coordinates
            .map((poly) => poly[0])
            .filter((r) => Array.isArray(r) && r.length > 0)
        : [feat.geometry.coordinates[0]].filter((r) => Array.isArray(r) && r.length > 0);

    if (outerRings.length === 0) continue;

    let fMinLng = Infinity;
    let fMaxLng = -Infinity;
    let fMinLat = Infinity;
    let fMaxLat = -Infinity;
    for (const ring of outerRings) {
      for (const [lng, lat] of ring) {
        if (lng < fMinLng) fMinLng = lng;
        if (lng > fMaxLng) fMaxLng = lng;
        if (lat < fMinLat) fMinLat = lat;
        if (lat > fMaxLat) fMaxLat = lat;
      }
    }

    const sLat = Math.max(south, fMinLat);
    const nLat = Math.min(north, fMaxLat);
    const wLng = Math.max(west, fMinLng);
    const eLng = Math.min(east, fMaxLng);

    if (sLat >= nLat || wLng >= eLng) continue;

    const steps = 14;
    let sum = 0;
    let count = 0;
    for (let r = 0; r < steps; r++) {
      const lat = sLat + ((r + 0.5) / steps) * (nLat - sLat);
      for (let c = 0; c < steps; c++) {
        const lng = wLng + ((c + 0.5) / steps) * (eLng - wLng);
        if (outerRings.some((ring) => pointInPolygon(lng, lat, ring))) {
          const val = sampleRasterAtLatLng(layer, lat, lng);
          if (val !== null) {
            sum += val;
            count++;
          }
        }
      }
    }

    if (count > 0) {
      results.set(feat.properties.districtId, Number((sum / count).toFixed(4)));
    }
  }

  return results;
}

function isReadableTextName(val) {
  if (typeof val !== 'string') return false;
  const trimmed = val.trim();
  if (!trimmed) return false;
  if (/^[\d\s.,_-]+$/.test(trimmed)) return false;
  return /\p{L}/u.test(trimmed);
}

function extractShapefileUnitAndParent(props, fallbackIdx) {
  const unitKeys = [
    'districtName',
    'Ten_Xa',
    'TEN_XA',
    'Ten_Phuong',
    'TEN_PHUONG',
    'NAME_3',
    'VARNAME_3',
    'ADM3_VI',
    'ADM3_EN',
    'Xa',
    'XA',
    'Phuong',
    'PHUONG',
    'TenXa',
    'TENXA',
    'TenPhuong',
    'Ten_DVHC',
    'TEN_DVHC',
    'TENDVHC',
    'Ten_Huyen',
    'TEN_HUYEN',
    'NAME_2',
    'ADM2_VI',
    'ADM2_EN',
    'Ten',
    'TEN',
    'Name',
    'NAME',
  ];
  const parentKeys = ['Ten_Huyen', 'TEN_HUYEN', 'NAME_2', 'ADM2_VI', 'QUAN_HUYEN', 'HUYEN', 'District'];

  let unitName = null;
  for (const k of unitKeys) {
    if (isReadableTextName(props[k])) {
      unitName = String(props[k]).trim();
      break;
    }
  }
  if (!unitName) {
    for (const [k, v] of Object.entries(props)) {
      if (/^(id|fid|gid|objectid|ma_|code)/i.test(k)) continue;
      if (isReadableTextName(v)) {
        unitName = v.trim();
        break;
      }
    }
  }

  let parentName = null;
  for (const pk of parentKeys) {
    if (isReadableTextName(props[pk])) {
      const candidate = String(props[pk]).trim();
      if (candidate !== unitName) {
        parentName = candidate;
        break;
      }
    }
  }

  return {
    unitName: unitName || `Khu vực ${fallbackIdx + 1}`,
    parentName,
  };
}

function normalizeUnitsForZonal(features) {
  const rawNames = features.map((f, idx) =>
    extractShapefileUnitAndParent(f.properties, idx)
  );
  const nameCounts = new Map();
  for (const item of rawNames) {
    nameCounts.set(item.unitName, (nameCounts.get(item.unitName) ?? 0) + 1);
  }

  const usedFinalNames = new Map();

  return features.map((f, idx) => {
    const { unitName, parentName } = rawNames[idx];
    let displayName =
      (nameCounts.get(unitName) ?? 0) > 1 && parentName
        ? `${unitName} (${parentName})`
        : unitName;

    const seenCount = usedFinalNames.get(displayName) ?? 0;
    usedFinalNames.set(displayName, seenCount + 1);
    if (seenCount > 0) {
      displayName = `${displayName} #${seenCount + 1}`;
    }

    const polys = [];
    if (f.geometry.type === 'Polygon') {
      const coords = f.geometry.coordinates;
      if (coords.length > 0) {
        polys.push({ outer: coords[0], holes: coords.slice(1) });
      }
    } else if (f.geometry.type === 'MultiPolygon') {
      const mCoords = f.geometry.coordinates;
      for (const poly of mCoords) {
        if (poly.length > 0) {
          polys.push({ outer: poly[0], holes: poly.slice(1) });
        }
      }
    }

    let minLng = Infinity;
    let maxLng = -Infinity;
    let minLat = Infinity;
    let maxLat = -Infinity;
    let sumLng = 0;
    let sumLat = 0;
    let ptCount = 0;

    for (const p of polys) {
      for (const [lng, lat] of p.outer) {
        if (lng < minLng) minLng = lng;
        if (lng > maxLng) maxLng = lng;
        if (lat < minLat) minLat = lat;
        if (lat > maxLat) maxLat = lat;
        sumLng += lng;
        sumLat += lat;
        ptCount++;
      }
    }

    const props = f.properties;
    const centroidLat =
      typeof props.centroidLat === 'number'
        ? props.centroidLat
        : ptCount > 0
        ? sumLat / ptCount
        : (minLat + maxLat) / 2;
    const centroidLng =
      typeof props.centroidLng === 'number'
        ? props.centroidLng
        : ptCount > 0
        ? sumLng / ptCount
        : (minLng + maxLng) / 2;

    return {
      unitName: displayName,
      polys,
      minLng,
      maxLng,
      minLat,
      maxLat,
      centroidLat,
      centroidLng,
      fallbackLst: typeof props.lst === 'number' && Number.isFinite(props.lst) ? props.lst : 32.0,
      fallbackNdvi:
        typeof props.ndvi === 'number' && Number.isFinite(props.ndvi) ? props.ndvi : 0.35,
    };
  });
}

function pointInPolys(lng, lat, polys) {
  for (let i = 0; i < polys.length; i++) {
    const p = polys[i];
    if (!pointInPolygon(lng, lat, p.outer)) continue;
    let inHole = false;
    for (let h = 0; h < p.holes.length; h++) {
      if (pointInPolygon(lng, lat, p.holes[h])) {
        inHole = true;
        break;
      }
    }
    if (!inHole) return true;
  }
  return false;
}

function computeMeanInUnit(layer, unit) {
  const [south, west] = layer.wgs84Bounds[0];
  const [north, east] = layer.wgs84Bounds[1];

  const sLat = Math.max(south, unit.minLat);
  const nLat = Math.min(north, unit.maxLat);
  const wLng = Math.max(west, unit.minLng);
  const eLng = Math.min(east, unit.maxLng);

  if (sLat >= nLat || wLng >= eLng) return null;

  const lngSpan = Math.max(east - west, 1e-6);
  const latSpan = Math.max(north - south, 1e-6);

  const colSpanPx = Math.max(1, Math.round(((eLng - wLng) / lngSpan) * layer.width));
  const rowSpanPx = Math.max(1, Math.round(((nLat - sLat) / latSpan) * layer.height));

  const cols = Math.min(20, Math.max(4, colSpanPx));
  const rows = Math.min(20, Math.max(4, rowSpanPx));

  let sum = 0;
  let count = 0;

  for (let r = 0; r < rows; r++) {
    const lat = sLat + ((r + 0.5) / rows) * (nLat - sLat);
    for (let c = 0; c < cols; c++) {
      const lng = wLng + ((c + 0.5) / cols) * (eLng - wLng);
      if (pointInPolys(lng, lat, unit.polys)) {
        const val = sampleRasterAtLatLng(layer, lat, lng);
        if (val !== null) {
          sum += val;
          count++;
        }
      }
    }
  }

  if (count > 0) {
    return sum / count;
  }

  return sampleRasterAtLatLng(layer, unit.centroidLat, unit.centroidLng);
}

export function computeZonalStatsTableFromRasters(rasters, features) {
  const units = normalizeUnitsForZonal(features);
  const years = Array.from(new Set(rasters.map((r) => r.year))).sort((a, b) => a - b);
  const indicesFromTif = Array.from(new Set(rasters.map((r) => r.indexKey)));

  const rows = [];

  for (const y of years) {
    const yearLayers = rasters.filter((r) => r.year === y);
    const layerByIndex = new Map();
    for (const l of yearLayers) {
      layerByIndex.set(l.indexKey, l);
    }

    const lstLayer = layerByIndex.get('lst');
    const ndviLayer = layerByIndex.get('ndvi');
    const tvdiLayer = layerByIndex.get('tvdi');
    const vciLayer = layerByIndex.get('vci');
    const tciLayer = layerByIndex.get('tci');
    const vhiLayer = layerByIndex.get('vhi');

    for (const unit of units) {
      const lstRaw = lstLayer ? computeMeanInUnit(lstLayer, unit) : null;
      const ndviRaw = ndviLayer ? computeMeanInUnit(ndviLayer, unit) : null;
      const tvdiRaw = tvdiLayer ? computeMeanInUnit(tvdiLayer, unit) : null;
      const vciRaw = vciLayer ? computeMeanInUnit(vciLayer, unit) : null;
      const tciRaw = tciLayer ? computeMeanInUnit(tciLayer, unit) : null;
      const vhiRaw = vhiLayer ? computeMeanInUnit(vhiLayer, unit) : null;

      if (
        lstRaw === null &&
        ndviRaw === null &&
        tvdiRaw === null &&
        vciRaw === null &&
        tciRaw === null &&
        vhiRaw === null
      ) {
        continue;
      }

      rows.push({
        districtName: unit.unitName,
        year: y,
        quarter: 0,
        lst: Number((lstRaw ?? unit.fallbackLst).toFixed(2)),
        ndvi: Number((ndviRaw ?? unit.fallbackNdvi).toFixed(4)),
        tvdi: tvdiRaw !== null ? Number(tvdiRaw.toFixed(4)) : undefined,
        vci: vciRaw !== null ? Number(vciRaw.toFixed(2)) : undefined,
        tci: tciRaw !== null ? Number(tciRaw.toFixed(2)) : undefined,
        vhi: vhiRaw !== null ? Number(vhiRaw.toFixed(2)) : undefined,
      });
    }
  }

  return {
    rows,
    years,
    indicesFromTif,
    unitCount: units.length,
  };
}

function fitLinearRegressionJs(xs, ys) {
  const n = Math.min(xs.length, ys.length);
  if (n < 2) {
    return { slope: 0, intercept: ys[0] ?? 0 };
  }
  let sumX = 0;
  let sumY = 0;
  for (let i = 0; i < n; i++) {
    sumX += xs[i];
    sumY += ys[i];
  }
  const meanX = sumX / n;
  const meanY = sumY / n;
  let num = 0;
  let denX = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - meanX;
    const dy = ys[i] - meanY;
    num += dx * dy;
    denX += dx * dx;
  }
  const slope = denX === 0 ? 0 : num / denX;
  const intercept = meanY - slope * meanX;
  return { slope, intercept };
}

function sampleMatchedNdvi(ndviLayer, r, c, targetW, targetH) {
  if (ndviLayer.width === targetW && ndviLayer.height === targetH) {
    return ndviLayer.data[r * targetW + c];
  }
  const srcR = Math.min(ndviLayer.height - 1, Math.floor((r / targetH) * ndviLayer.height));
  const srcC = Math.min(ndviLayer.width - 1, Math.floor((c / targetW) * ndviLayer.width));
  return ndviLayer.data[srcR * ndviLayer.width + srcC];
}

function computeStandardTvdiRasterLayer(lstLayer, ndviLayer, existingTvdiLayer = null) {
  const w = lstLayer.width;
  const h = lstLayer.height;
  const total = w * h;
  const step = Math.max(1, Math.floor(total / 5000));

  const samples = [];
  for (let idx = 0; idx < total; idx += step) {
    const r = Math.floor(idx / w);
    const c = idx - r * w;
    const lst = lstLayer.data[idx];
    const ndvi = sampleMatchedNdvi(ndviLayer, r, c, w, h);
    if (
      Number.isFinite(lst) &&
      Number.isFinite(ndvi) &&
      lst >= 15 &&
      lst <= 55 &&
      ndvi >= 0.05 &&
      ndvi <= 0.85
    ) {
      samples.push({ ndvi, lst });
    }
  }

  let dryEdge = null;
  let wetEdge = null;

  const buildEdges = (pts, minBinCount, binStart, binStep, binCount) => {
    const dryX = [];
    const dryY = [];
    const wetX = [];
    const wetY = [];
    for (let b = 0; b < binCount; b++) {
      const lo = binStart + b * binStep;
      const hi = lo + binStep + (b === binCount - 1 ? 0.001 : 0);
      const binLst = [];
      for (let i = 0; i < pts.length; i++) {
        if (pts[i].ndvi >= lo && pts[i].ndvi < hi) {
          binLst.push(pts[i].lst);
        }
      }
      if (binLst.length >= minBinCount) {
        binLst.sort((a, bVal) => a - bVal);
        const p5 = binLst[Math.floor(binLst.length * 0.05)];
        const p95 = binLst[Math.min(binLst.length - 1, Math.ceil(binLst.length * 0.95) - 1)];
        const mid = lo + binStep * 0.5;
        wetX.push(mid);
        wetY.push(p5);
        dryX.push(mid);
        dryY.push(p95);
      }
    }
    return { dryX, dryY, wetX, wetY };
  };

  if (samples.length >= 24) {
    let edges = buildEdges(samples, 8, 0.05, 0.06, 12);
    if (edges.dryX.length < 4) {
      let minN = Infinity;
      let maxN = -Infinity;
      for (const s of samples) {
        if (s.ndvi < minN) minN = s.ndvi;
        if (s.ndvi > maxN) maxN = s.ndvi;
      }
      const span = Math.max(maxN - minN, 0.12);
      edges = buildEdges(samples, 3, minN, span / 8, 8);
    }
    if (edges.dryX.length >= 3 && edges.wetX.length >= 3) {
      const dryFit = fitLinearRegressionJs(edges.dryX, edges.dryY);
      const wetFit = fitLinearRegressionJs(edges.wetX, edges.wetY);
      dryEdge = {
        slope: Number(dryFit.slope.toFixed(4)),
        intercept: Number(dryFit.intercept.toFixed(4)),
      };
      wetEdge = {
        slope: Number(wetFit.slope.toFixed(4)),
        intercept: Number(wetFit.intercept.toFixed(4)),
      };
    }
  }

  if (!dryEdge || !wetEdge) {
    throw new Error(
      `Không đủ pixel LST–NDVI hợp lệ (năm ${lstLayer.year}) để ước lượng biên khô – biên ẩm Sandholt.`
    );
  }

  const outData = new Float32Array(total);
  let minVal = Infinity;
  let maxVal = -Infinity;
  let sum = 0;
  let count = 0;

  for (let r = 0; r < h; r++) {
    const rowOff = r * w;
    for (let c = 0; c < w; c++) {
      const idx = rowOff + c;
      const lst = lstLayer.data[idx];
      const ndvi = sampleMatchedNdvi(ndviLayer, r, c, w, h);
      if (!Number.isFinite(lst) || !Number.isFinite(ndvi)) {
        outData[idx] = NaN;
        continue;
      }
      const lstMax = dryEdge.intercept + dryEdge.slope * ndvi;
      const lstMin = wetEdge.intercept + wetEdge.slope * ndvi;
      const denom = Math.max(lstMax - lstMin, 0.5);
      const tvdi = Math.min(1, Math.max(0, (lst - lstMin) / denom));
      outData[idx] = tvdi;
      if (tvdi < minVal) minVal = tvdi;
      if (tvdi > maxVal) maxVal = tvdi;
      sum += tvdi;
      count++;
    }
  }

  if (count === 0) {
    minVal = 0;
    maxVal = 0;
  }
  const meanVal = count > 0 ? sum / count : 0;

  const layer = {
    id: existingTvdiLayer?.id ?? `tif-${lstLayer.year}-tvdi-sandholt-${Date.now()}`,
    fileName: existingTvdiLayer?.fileName ?? lstLayer.fileName,
    year: lstLayer.year,
    indexKey: 'tvdi',
    bandIndex: existingTvdiLayer?.bandIndex ?? 2,
    totalBands: existingTvdiLayer?.totalBands ?? lstLayer.totalBands ?? 1,
    width: w,
    height: h,
    epsg: lstLayer.epsg,
    wgs84Bounds: lstLayer.wgs84Bounds,
    nativeBbox: lstLayer.nativeBbox,
    noData: null,
    minVal: Number(minVal.toFixed(4)),
    maxVal: Number(maxVal.toFixed(4)),
    meanVal: Number(meanVal.toFixed(4)),
    data: outData,
    tvdiMethod: 'sandholt_pixel',
    dryEdge,
    wetEdge,
    uploadedAt: new Date().toISOString(),
  };

  return { layer, dryEdge, wetEdge };
}

export function upgradeAllLayersWithStandardTvdi(layers, { forceAll = false } = {}) {
  const byYear = new Map();
  for (const l of layers) {
    const arr = byYear.get(l.year) ?? [];
    arr.push(l);
    byYear.set(l.year, arr);
  }

  const nextMap = new Map();
  for (const l of layers) {
    nextMap.set(`${l.year}_${l.indexKey}`, l);
  }

  const upgradedLayers = [];
  const upgradedYears = [];
  const skippedYears = [];
  const edgeSummaryByYear = {};

  for (const [year, yearLayers] of Array.from(byYear.entries()).sort((a, b) => a[0] - b[0])) {
    const lstLayer = yearLayers.find((l) => l.indexKey === 'lst');
    const ndviLayer = yearLayers.find((l) => l.indexKey === 'ndvi');
    if (!lstLayer || !ndviLayer) continue;

    const existingTvdi = yearLayers.find((l) => l.indexKey === 'tvdi') ?? null;
    const isDedicatedSingleBandTvdi =
      existingTvdi &&
      existingTvdi.totalBands === 1 &&
      String(existingTvdi.fileName || '').toLowerCase().includes('tvdi') &&
      existingTvdi.tvdiMethod !== 'sandholt_pixel';

    if (!forceAll && isDedicatedSingleBandTvdi) {
      continue;
    }

    try {
      const res = computeStandardTvdiRasterLayer(lstLayer, ndviLayer, existingTvdi);
      nextMap.set(`${year}_tvdi`, res.layer);
      upgradedLayers.push(res.layer);
      upgradedYears.push(year);
      edgeSummaryByYear[year] = { dryEdge: res.dryEdge, wetEdge: res.wetEdge };
    } catch {
      skippedYears.push(year);
    }
  }

  return {
    layers: Array.from(nextMap.values()),
    upgradedLayers,
    upgradedYears,
    skippedYears,
    edgeSummaryByYear,
  };
}

