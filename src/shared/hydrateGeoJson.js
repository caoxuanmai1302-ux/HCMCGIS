function normalizeUnitName(val) {
  return String(val ?? '')
    .trim()
    .toLowerCase();
}

export function hydrateBoundaryGeoJson(geojson, customBoundary) {
  if (!geojson || !Array.isArray(geojson.features) || geojson.features.length === 0) {
    return geojson;
  }
  const boundaryFeatures = customBoundary?.geojson?.features;
  if (!Array.isArray(boundaryFeatures) || boundaryFeatures.length === 0) {
    return geojson;
  }
  if (geojson.features.every((f) => Boolean(f?.geometry))) {
    return geojson;
  }

  const byId = new Map();
  const byName = new Map();
  for (const bf of boundaryFeatures) {
    if (!bf?.geometry) continue;
    const p = bf.properties || {};
    if (p.districtId) {
      byId.set(p.districtId, bf.geometry);
    }
    const candidates = [
      p.districtName,
      p.Ten_Xa,
      p.TEN_XA,
      p.Ten_Phuong,
      p.TEN_PHUONG,
      p.NAME_3,
      p.ADM3_VI,
      p.Ten_Huyen,
      p.TEN_HUYEN,
      p.NAME_2,
    ];
    for (const c of candidates) {
      const norm = normalizeUnitName(c);
      if (norm && !byName.has(norm)) {
        byName.set(norm, bf.geometry);
      }
    }
  }

  const sameLength = geojson.features.length === boundaryFeatures.length;
  const hydratedFeatures = geojson.features.map((f, idx) => {
    if (f?.geometry) return f;
    const p = f?.properties || {};
    const indexedFeature = sameLength ? boundaryFeatures[idx] : null;
    const geom =
      (p.districtId && byId.get(p.districtId)) ||
      indexedFeature?.geometry ||
      byName.get(normalizeUnitName(p.districtName)) ||
      null;
    return geom ? { ...f, geometry: geom } : f;
  });

  return {
    ...geojson,
    features: hydratedFeatures,
  };
}
