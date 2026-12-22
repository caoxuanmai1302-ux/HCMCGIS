import { classifyIndexValue } from '../shared/indices';

export const INDEX_DESCRIPTIONS_EN = {
  lst: 'Radiative land surface temperature converted to Celsius from Landsat thermal infrared band (B10 Collection 2 Level 2).',
  ndvi: 'Measures vegetation density and vigor using the spectral contrast between near-infrared (NIR) and red reflectance.',
  tvdi: 'Assesses surface dryness based on the LST–NDVI triangle space (Sandholt et al., 2002). Standard Sandholt requires pixel-level edges from GeoTIFF; unit-mean CSV values are empirical zonal indicators.',
  vci: 'Normalizes NDVI variation for the same seasonal period across years (≥ 2 years) per administrative unit or GeoTIFF pixel (Kogan, 1995).',
  tci: 'Reflects thermal stress normalized for the same seasonal period across years (≥ 2 years); lower TCI indicates higher heat stress (Kogan, 1995).',
  vhi: 'Composite drought and vegetation health index combining VCI and TCI with equal weighting (α = 0.5).',
};

export function getIndexName(meta, isEn) {
  if (!meta) return '';
  return isEn ? meta.nameEn : meta.nameVi;
}

export function getIndexDescription(meta, isEn) {
  if (!meta) return '';
  return isEn ? INDEX_DESCRIPTIONS_EN[meta.key] || meta.description : meta.description;
}

export function classifyIndexValueLang(key, value, isEn) {
  if (!isEn) return classifyIndexValue(key, value);
  if (!Number.isFinite(value)) return 'No data';
  switch (key) {
    case 'lst':
      if (value < 27) return 'Cool (< 27°C)';
      if (value < 30) return 'Mild (27–30°C)';
      if (value < 33) return 'Moderate warm (30–33°C)';
      if (value < 36) return 'Hot (33–36°C)';
      return 'Extreme heat island (> 36°C)';
    case 'ndvi':
      if (value < 0.1) return 'Bare soil / High urban';
      if (value < 0.25) return 'Very sparse vegetation';
      if (value < 0.45) return 'Moderate vegetation';
      if (value < 0.65) return 'Good vegetation';
      return 'Dense vegetation';
    case 'tvdi':
      if (value < 0.2) return 'Very wet (No drought)';
      if (value < 0.4) return 'Moist / Normal';
      if (value < 0.6) return 'Slightly dry';
      if (value < 0.8) return 'Dry / Drought';
      return 'Severe drought';
    case 'vci':
      if (value < 20) return 'Severe vegetation stress';
      if (value < 40) return 'Below average';
      if (value < 60) return 'Normal condition';
      if (value < 80) return 'Good condition';
      return 'Very good condition';
    case 'tci':
      if (value < 20) return 'Extreme heat stress';
      if (value < 40) return 'High heat stress';
      if (value < 60) return 'Normal thermal condition';
      if (value < 80) return 'Favorable thermal condition';
      return 'Very cool / Favorable';
    case 'vhi':
      if (value < 10) return 'Extreme drought (< 10%)';
      if (value < 20) return 'Severe drought (10–20%)';
      if (value < 30) return 'Moderate drought (20–30%)';
      if (value < 40) return 'Mild drought (30–40%)';
      return 'Healthy / No drought (> 40%)';
    default:
      return '—';
  }
}
