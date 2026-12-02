import proj4 from 'proj4';
import shp from 'shpjs';

if (!proj4.defs('EPSG:32648')) {
  proj4.defs(
    'EPSG:32648',
    '+proj=utm +zone=48 +datum=WGS84 +units=m +no_defs +type=crs'
  );
}

function reprojectRingIfNeeded(ring) {
  return ring.map((pt) => {
    const x = Number(pt[0]);
    const y = Number(pt[1]);
    if (Math.abs(x) > 180 || Math.abs(y) > 90) {
      const [lng, lat] = proj4('EPSG:32648', 'EPSG:4326', [x, y]);
      return [Number(lng.toFixed(6)), Number(lat.toFixed(6))];
    }
    return [Number(x.toFixed(6)), Number(y.toFixed(6))];
  });
}

function normalizeFeatures(rawFeatures) {
  const out = [];

  for (const item of rawFeatures) {
    if (!item || typeof item !== 'object') continue;
    const f = item;
    if (!f.geometry || !f.geometry.coordinates) continue;

    const cleanProps = {};
    if (f.properties && typeof f.properties === 'object') {
      for (const [k, v] of Object.entries(f.properties)) {
        if (
          v === null ||
          v === undefined ||
          typeof v === 'string' ||
          typeof v === 'number' ||
          typeof v === 'boolean'
        ) {
          cleanProps[k] = v;
        } else {
          cleanProps[k] = String(v);
        }
      }
    }

    if (f.geometry.type === 'Polygon') {
      const rings = f.geometry.coordinates.map(reprojectRingIfNeeded);
      out.push({
        type: 'Feature',
        properties: cleanProps,
        geometry: {
          type: 'Polygon',
          coordinates: rings,
        },
      });
    } else if (f.geometry.type === 'MultiPolygon') {
      const polys = f.geometry.coordinates.map((poly) =>
        poly.map(reprojectRingIfNeeded)
      );
      out.push({
        type: 'Feature',
        properties: cleanProps,
        geometry: {
          type: 'MultiPolygon',
          coordinates: polys,
        },
      });
    }
  }

  return out;
}

export async function parseBoundaryArchiveFile(file) {
  const lower = file.name.toLowerCase();
  let rawFeatures = [];

  if (lower.endsWith('.geojson') || lower.endsWith('.json')) {
    const text = await file.text();
    const parsed = JSON.parse(text);
    if (!Array.isArray(parsed.features)) {
      throw new Error('File GeoJSON không có mảng features hợp lệ.');
    }
    rawFeatures = parsed.features;
  } else {
    const buffer = await file.arrayBuffer();
    const parsed = await shp(buffer);
    const collections = Array.isArray(parsed) ? parsed : [parsed];
    for (const col of collections) {
      if (col && Array.isArray(col.features)) {
        rawFeatures.push(...col.features);
      }
    }
  }

  const features = normalizeFeatures(rawFeatures);
  if (features.length === 0) {
    throw new Error(
      'Không tìm thấy đối tượng Polygon/MultiPolygon nào trong file Shapefile (.zip).'
    );
  }

  const keySet = new Set();
  for (const feat of features) {
    for (const k of Object.keys(feat.properties)) {
      keySet.add(k);
    }
  }

  return {
    fileName: file.name,
    uploadedAt: new Date().toISOString(),
    featureCount: features.length,
    propertyKeys: Array.from(keySet),
    geojson: {
      type: 'FeatureCollection',
      features,
    },
  };
}
