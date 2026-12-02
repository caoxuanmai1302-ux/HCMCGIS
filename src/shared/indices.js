export const INDEX_METADATA = {
  lst: {
    key: 'lst',
    code: 'LST',
    nameVi: 'Nhiệt độ bề mặt đất',
    nameEn: 'Land Surface Temperature',
    unit: '°C',
    min: 24,
    max: 42,
    visMin: 26,
    visMax: 40,
    decimals: 2,
    description:
      'Nhiệt độ bức xạ bề mặt đất quy đổi sang độ Celsius từ kênh hồng ngoại nhiệt Landsat (B10 Collection 2 Level 2).',
    formulaText: 'LST (°C) = (0.00341802 × DN_ST_B10 + 149.0) − 273.15',
    geePalette: [
      '#0000FF',
      '#0066FF',
      '#00FFFF',
      '#00FF00',
      '#FFFF00',
      '#FFCC00',
      '#FF6600',
      '#FF0000',
    ],
    palette: [
      { stop: 27, color: '#0066FF', label: '< 27°C (Mát)' },
      { stop: 30, color: '#00FFFF', label: '27–30°C (Ôn hòa)' },
      { stop: 33, color: '#00FF00', label: '30–33°C (Ấm / Trung bình)' },
      { stop: 36, color: '#FFCC00', label: '33–36°C (Nóng)' },
      { stop: 40, color: '#FF0000', label: '> 36°C (Đảo nhiệt rất nóng)' },
    ],
  },
  ndvi: {
    key: 'ndvi',
    code: 'NDVI',
    nameVi: 'Chỉ số thực vật khác biệt chuẩn hóa',
    nameEn: 'Normalized Difference Vegetation Index',
    unit: '',
    min: -0.1,
    max: 0.85,
    visMin: 0.05,
    visMax: 0.52,
    decimals: 3,
    description:
      'Đo lường mật độ và sức sống thảm thực vật dựa trên tương phản phổ cận hồng ngoại (NIR) và đỏ (Red).',
    formulaText: 'NDVI = (NIR − Red) / (NIR + Red)',
    geePalette: [
      '#FF0000',
      '#FF7F00',
      '#FFFF00',
      '#ADFF2F',
      '#00FF00',
      '#00FFFF',
      '#007FFF',
      '#0000FF',
    ],
    palette: [
      { stop: 0.1, color: '#FF0000', label: '< 0.10 (Đất trống / Đô thị / Nước)' },
      { stop: 0.25, color: '#FF7F00', label: '0.10–0.25 (Thực vật rất thưa)' },
      { stop: 0.45, color: '#ADFF2F', label: '0.25–0.45 (Thực vật trung bình)' },
      { stop: 0.65, color: '#00FFFF', label: '0.45–0.65 (Thực vật tốt)' },
      { stop: 0.85, color: '#0000FF', label: '> 0.65 (Thảm thực vật rất dày)' },
    ],
  },
  tvdi: {
    key: 'tvdi',
    code: 'TVDI',
    nameVi: 'Chỉ số khô hạn nhiệt độ - thực vật',
    nameEn: 'Temperature Vegetation Dryness Index',
    unit: '',
    min: 0,
    max: 1,
    visMin: 0,
    visMax: 1,
    decimals: 3,
    description:
      'Đánh giá độ ẩm bề mặt và nguy cơ khô hạn dựa trên không gian tam giác/hình thang LST–NDVI (Sandholt et al., 2002).',
    formulaText: 'TVDI = (LST − LST_min(NDVI)) / (LST_max(NDVI) − LST_min(NDVI))',
    geePalette: [
      '#066b00',
      '#0bc400',
      '#0ce100',
      '#00ff00',
      '#ffff00',
      '#ffcc00',
      '#ff6600',
      '#ff0000',
    ],
    palette: [
      { stop: 0.2, color: '#066b00', label: '0.00–0.20 (Rất ẩm)' },
      { stop: 0.4, color: '#00ff00', label: '0.20–0.40 (Ẩm / Bình thường)' },
      { stop: 0.6, color: '#ffff00', label: '0.40–0.60 (Khô nhẹ)' },
      { stop: 0.8, color: '#ff6600', label: '0.60–0.80 (Khô hạn)' },
      { stop: 1.0, color: '#ff0000', label: '0.80–1.00 (Khô hạn gay gắt)' },
    ],
  },
  vci: {
    key: 'vci',
    code: 'VCI',
    nameVi: 'Chỉ số điều kiện thực vật',
    nameEn: 'Vegetation Condition Index',
    unit: '%',
    min: 0,
    max: 100,
    visMin: 0,
    visMax: 100,
    decimals: 1,
    description:
      'Chuẩn hóa biến động NDVI tại từng điểm ảnh/khu vực so với biên độ lịch sử 2017–2026 (Kogan, 1995).',
    formulaText: 'VCI = 100 × (NDVI − NDVI_min) / (NDVI_max − NDVI_min)',
    geePalette: [
      '#FF0000',
      '#FF7F00',
      '#FFFF00',
      '#ADFF2F',
      '#00FF00',
      '#00FFFF',
      '#007FFF',
      '#0000FF',
    ],
    palette: [
      { stop: 20, color: '#FF0000', label: '0–20% (Suy giảm nặng)' },
      { stop: 40, color: '#FF7F00', label: '20–40% (Dưới trung bình)' },
      { stop: 60, color: '#ADFF2F', label: '40–60% (Bình thường)' },
      { stop: 80, color: '#00FFFF', label: '60–80% (Tốt)' },
      { stop: 100, color: '#0000FF', label: '80–100% (Rất tốt)' },
    ],
  },
  tci: {
    key: 'tci',
    code: 'TCI',
    nameVi: 'Chỉ số điều kiện nhiệt độ',
    nameEn: 'Temperature Condition Index',
    unit: '%',
    min: 0,
    max: 100,
    visMin: 0,
    visMax: 100,
    decimals: 1,
    description:
      'Phản ánh áp lực nhiệt độ bề mặt so với cực trị lịch sử; TCI càng thấp cho thấy stress nhiệt càng cao (Kogan, 1995).',
    formulaText: 'TCI = 100 × (LST_max − LST) / (LST_max − LST_min)',
    geePalette: [
      '#FF0000',
      '#FF6600',
      '#FFCC00',
      '#FFFF00',
      '#00FF00',
      '#00FFFF',
      '#0066FF',
      '#0000FF',
    ],
    palette: [
      { stop: 20, color: '#FF0000', label: '0–20% (Stress nhiệt cực đoan)' },
      { stop: 40, color: '#FF6600', label: '20–40% (Nóng / Bất lợi)' },
      { stop: 60, color: '#FFFF00', label: '40–60% (Trung bình)' },
      { stop: 80, color: '#00FFFF', label: '60–80% (Thuận lợi)' },
      { stop: 100, color: '#0000FF', label: '80–100% (Rất mát / Thuận lợi)' },
    ],
  },
  vhi: {
    key: 'vhi',
    code: 'VHI',
    nameVi: 'Chỉ số sức khỏe thực vật',
    nameEn: 'Vegetation Health Index',
    unit: '%',
    min: 0,
    max: 100,
    visMin: 0,
    visMax: 100,
    decimals: 1,
    description:
      'Chỉ số tổng hợp đánh giá sức khỏe thực vật và hạn hán nông nghiệp từ VCI và TCI với trọng số α = 0.5.',
    formulaText: 'VHI = 0.5 × VCI + 0.5 × TCI',
    geePalette: [
      '#ff0000',
      '#ff6600',
      '#ffcc00',
      '#ffff00',
      '#00ff00',
      '#0ce100',
      '#0bc400',
      '#066b00',
    ],
    palette: [
      { stop: 10, color: '#ff0000', label: '< 10% (Hạn cực đoan)' },
      { stop: 20, color: '#ff6600', label: '10–20% (Hạn nghiêm trọng)' },
      { stop: 30, color: '#ffcc00', label: '20–30% (Hạn vừa)' },
      { stop: 40, color: '#ffff00', label: '30–40% (Hạn nhẹ)' },
      { stop: 100, color: '#066b00', label: '> 40% (Không hạn / Khỏe mạnh)' },
    ],
  },
};

export function classifyIndexValue(key, value) {
  switch (key) {
    case 'lst':
      if (value < 27) return 'Mát (< 27°C)';
      if (value < 30) return 'Ôn hòa (27–30°C)';
      if (value < 33) return 'Trung bình ấm (30–33°C)';
      if (value < 36) return 'Nóng (33–36°C)';
      return 'Đảo nhiệt rất nóng (> 36°C)';
    case 'ndvi':
      if (value < 0.1) return 'Đất trống / Đô thị hóa cao';
      if (value < 0.25) return 'Thực vật rất thưa';
      if (value < 0.45) return 'Thực vật trung bình';
      if (value < 0.65) return 'Thực vật tốt';
      return 'Thảm thực vật dày đặc';
    case 'tvdi':
      if (value < 0.2) return 'Rất ẩm (Không hạn)';
      if (value < 0.4) return 'Ẩm / Bình thường';
      if (value < 0.6) return 'Khô nhẹ';
      if (value < 0.8) return 'Khô hạn';
      return 'Khô hạn gay gắt';
    case 'vci':
      if (value < 20) return 'Thực vật suy giảm nặng';
      if (value < 40) return 'Thực vật dưới trung bình';
      if (value < 60) return 'Điều kiện thực vật bình thường';
      if (value < 80) return 'Điều kiện thực vật tốt';
      return 'Điều kiện thực vật rất tốt';
    case 'tci':
      if (value < 20) return 'Stress nhiệt cực đoan';
      if (value < 40) return 'Áp lực nhiệt cao';
      if (value < 60) return 'Điều kiện nhiệt bình thường';
      if (value < 80) return 'Điều kiện nhiệt thuận lợi';
      return 'Điều kiện nhiệt rất mát';
    case 'vhi':
      if (value < 10) return 'Hạn cực đoan (< 10%)';
      if (value < 20) return 'Hạn nghiêm trọng (10–20%)';
      if (value < 30) return 'Hạn vừa (20–30%)';
      if (value < 40) return 'Hạn nhẹ (30–40%)';
      return 'Khỏe mạnh / Không hạn (> 40%)';
    default:
      return '—';
  }
}

function parseHexRgb(hex) {
  const clean = hex.replace('#', '');
  const n = parseInt(clean, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

const PARSED_GEE_PALETTES = {
  lst: INDEX_METADATA.lst.geePalette.map(parseHexRgb),
  ndvi: INDEX_METADATA.ndvi.geePalette.map(parseHexRgb),
  tvdi: INDEX_METADATA.tvdi.geePalette.map(parseHexRgb),
  vci: INDEX_METADATA.vci.geePalette.map(parseHexRgb),
  tci: INDEX_METADATA.tci.geePalette.map(parseHexRgb),
  vhi: INDEX_METADATA.vhi.geePalette.map(parseHexRgb),
};

export function getRgbForIndex(key, value, customMin, customMax) {
  const meta = INDEX_METADATA[key];
  const stops = PARSED_GEE_PALETTES[key];
  const lo =
    customMin !== undefined && Number.isFinite(customMin) ? customMin : meta.visMin;
  const hi =
    customMax !== undefined && Number.isFinite(customMax) ? customMax : meta.visMax;
  const span = Math.max(hi - lo, 1e-6);
  const t = Math.min(1, Math.max(0, (value - lo) / span));
  const scaled = t * (stops.length - 1);
  const idx0 = Math.floor(scaled);
  const idx1 = Math.min(stops.length - 1, idx0 + 1);
  const frac = scaled - idx0;

  const [r0, g0, b0] = stops[idx0];
  const [r1, g1, b1] = stops[idx1];
  return [
    Math.round(r0 + (r1 - r0) * frac),
    Math.round(g0 + (g1 - g0) * frac),
    Math.round(b0 + (b1 - b0) * frac),
  ];
}

export function getColorForIndex(key, value) {
  const [r, g, b] = getRgbForIndex(key, value);
  return `#${((1 << 24) + (r << 16) + (g << 8) + b).toString(16).slice(1)}`;
}

export function fitLinearRegression(xs, ys) {
  const n = Math.min(xs.length, ys.length);
  if (n < 2) {
    return { slope: 0, intercept: ys[0] ?? 0, pearsonR: 0, rSquared: 0 };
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
  let denY = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - meanX;
    const dy = ys[i] - meanY;
    num += dx * dy;
    denX += dx * dx;
    denY += dy * dy;
  }

  const slope = denX === 0 ? 0 : num / denX;
  const intercept = meanY - slope * meanX;
  const pearsonR = denX === 0 || denY === 0 ? 0 : num / Math.sqrt(denX * denY);
  const rSquared = pearsonR * pearsonR;

  return { slope, intercept, pearsonR, rSquared };
}

export function fitTvdiEdges(points) {
  if (points.length < 6) {
    return {
      dryEdge: { slope: -12.5, intercept: 40.5 },
      wetEdge: { slope: -1.8, intercept: 25.2 },
    };
  }

  const binCount = 8;
  const minNdvi = Math.min(...points.map((p) => p.ndvi));
  const maxNdvi = Math.max(...points.map((p) => p.ndvi));
  const step = Math.max((maxNdvi - minNdvi) / binCount, 0.02);

  const dryX = [];
  const dryY = [];
  const wetX = [];
  const wetY = [];

  for (let b = 0; b < binCount; b++) {
    const lo = minNdvi + b * step;
    const hi = lo + step + (b === binCount - 1 ? 0.001 : 0);
    const inBin = points.filter((p) => p.ndvi >= lo && p.ndvi < hi);
    if (inBin.length >= 2) {
      inBin.sort((a, b) => a.lst - b.lst);
      const lowIdx = Math.max(0, Math.floor(inBin.length * 0.05));
      const highIdx = Math.min(inBin.length - 1, Math.ceil(inBin.length * 0.95) - 1);
      wetX.push(inBin[lowIdx].ndvi);
      wetY.push(inBin[lowIdx].lst);
      dryX.push(inBin[highIdx].ndvi);
      dryY.push(inBin[highIdx].lst);
    }
  }

  if (dryX.length < 3 || wetX.length < 3) {
    return {
      dryEdge: { slope: -12.5, intercept: 40.5 },
      wetEdge: { slope: -1.8, intercept: 25.2 },
    };
  }

  const dryReg = fitLinearRegression(dryX, dryY);
  const wetReg = fitLinearRegression(wetX, wetY);

  return {
    dryEdge: { slope: Number(dryReg.slope.toFixed(4)), intercept: Number(dryReg.intercept.toFixed(4)) },
    wetEdge: { slope: Number(wetReg.slope.toFixed(4)), intercept: Number(wetReg.intercept.toFixed(4)) },
  };
}

export function computeDerivedEnvironmentalIndices(rawRecords) {
  if (rawRecords.length === 0) return [];

  const { dryEdge, wetEdge } = fitTvdiEdges(
    rawRecords.map((r) => ({ ndvi: r.ndvi, lst: r.lst }))
  );

  const districtExtremes = new Map();

  for (const r of rawRecords) {
    const cur = districtExtremes.get(r.districtId);
    if (!cur) {
      districtExtremes.set(r.districtId, {
        ndviMin: r.ndvi,
        ndviMax: r.ndvi,
        lstMin: r.lst,
        lstMax: r.lst,
      });
    } else {
      cur.ndviMin = Math.min(cur.ndviMin, r.ndvi);
      cur.ndviMax = Math.max(cur.ndviMax, r.ndvi);
      cur.lstMin = Math.min(cur.lstMin, r.lst);
      cur.lstMax = Math.max(cur.lstMax, r.lst);
    }
  }

  return rawRecords.map((r) => {
    const ext = districtExtremes.get(r.districtId);
    const lstMaxEdge = dryEdge.intercept + dryEdge.slope * r.ndvi;
    const lstMinEdge = wetEdge.intercept + wetEdge.slope * r.ndvi;
    const edgeSpan = Math.max(lstMaxEdge - lstMinEdge, 0.5);

    const computedTvdi = Math.min(1, Math.max(0, (r.lst - lstMinEdge) / edgeSpan));
    const ndviSpan = Math.max(ext.ndviMax - ext.ndviMin, 0.02);
    const lstSpan = Math.max(ext.lstMax - ext.lstMin, 0.5);

    const computedVci = Math.min(100, Math.max(0, (100 * (r.ndvi - ext.ndviMin)) / ndviSpan));
    const computedTci = Math.min(100, Math.max(0, (100 * (ext.lstMax - r.lst)) / lstSpan));
    const computedVhi = 0.5 * computedVci + 0.5 * computedTci;

    return {
      ...r,
      lst: Number(r.lst.toFixed(2)),
      ndvi: Number(r.ndvi.toFixed(4)),
      tvdi: Number((r.tvdi ?? computedTvdi).toFixed(4)),
      vci: Number((r.vci ?? computedVci).toFixed(2)),
      tci: Number((r.tci ?? computedTci).toFixed(2)),
      vhi: Number((r.vhi ?? computedVhi).toFixed(2)),
    };
  });
}
