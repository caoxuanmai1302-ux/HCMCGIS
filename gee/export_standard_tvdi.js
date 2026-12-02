// ============================================================
// HCMC - EXPORT STANDARD SANDHOLT (2002) TVDI (1 BAND)
// Cong thuc chuan: TVDI = (LST - LST_min(NDVI)) / (LST_max(NDVI) - LST_min(NDVI))
//   Dry Edge (Bien kho): LST_max = a1 + b1 * NDVI (phan vi 95% theo dai NDVI)
//   Wet Edge (Bien am) : LST_min = a2 + b2 * NDVI (phan vi 5%  theo dai NDVI)
// Lightweight version: NO reduceRegion, NO map preview
// File xuat ra dat ten HCMC_TVDI_<YEAR>.tif -> khi nap vao WebGIS se tu dong
// thay the rieng lop TVDI cua nam do va giu nguyen 5 band con lai.
// ============================================================

var START_YEAR = 2022;
var END_YEAR = 2022; // Co the dat 2017..2025 hoac chay tung nam
var SCALE = 90;

var ASSET = 'projects/tidy-centaur-477505-s2/assets/tpHCM';

var table = ee.FeatureCollection(ASSET);
var roi = table.geometry();
var exportRegion = roi.bounds();

// ------------------------------------------------------------
// 1. PREPROCESS LANDSAT 8 & 9
// ------------------------------------------------------------
function prepLandsat(image) {
  var qa = image.select('QA_PIXEL');
  var mask = qa.bitwiseAnd(63).eq(0)
    .and(image.select('QA_RADSAT').eq(0));

  var optical = image.select(['SR_B4', 'SR_B5'])
    .multiply(0.0000275)
    .add(-0.2);

  var ndvi = optical.normalizedDifference(['SR_B5', 'SR_B4'])
    .rename('NDVI')
    .clamp(-1, 1);

  var lstRaw = image.select('ST_B10')
    .multiply(0.00341802)
    .add(149.0)
    .subtract(273.15)
    .rename('LST');

  var lst = lstRaw.updateMask(lstRaw.gte(15).and(lstRaw.lte(55)));

  return ee.Image.cat([lst, ndvi])
    .updateMask(mask)
    .copyProperties(image, ['system:time_start']);
}

// ------------------------------------------------------------
// 2. SANDHOLT (2002) TVDI HELPER (KHONG DUNG reduceRegion)
// ------------------------------------------------------------
function computeStandardTVDI(annualImg, region) {
  var lst = annualImg.select('LST');
  var ndvi = annualImg.select('NDVI');

  // Chi lay mau vung dat/thuc vat (0.05 <= NDVI <= 0.85) de tranh nhieu mat nuoc
  var validForTriangle = annualImg
    .select(['NDVI', 'LST'])
    .updateMask(
      ndvi.gte(0.05)
        .and(ndvi.lte(0.85))
        .and(lst.gte(15))
        .and(lst.lte(55))
    );

  var samples = validForTriangle.sample({
    region: region,
    scale: 300,
    numPixels: 3500,
    seed: 42,
    tileScale: 4,
    geometries: false
  });

  // Chia 12 phan doan NDVI tu 0.05 den 0.77 (buoc 0.06)
  var bins = ee.List.sequence(0.05, 0.71, 0.06);
  var edgePoints = bins.map(function (low) {
    var lo = ee.Number(low);
    var hi = lo.add(0.06);
    var subset = samples.filter(
      ee.Filter.and(ee.Filter.gte('NDVI', lo), ee.Filter.lt('NDVI', hi))
    );
    var cnt = subset.size();
    var stats = ee.Dictionary(
      ee.Algorithms.If(
        cnt.gte(8),
        subset.reduceColumns({
          reducer: ee.Reducer.percentile([5, 95]),
          selectors: ['LST']
        }),
        ee.Dictionary({})
      )
    );
    return ee.Feature(null, {
      ndvi_mid: lo.add(0.03),
      count: cnt,
      lst_wet: stats.get('p5'),
      lst_dry: stats.get('p95')
    });
  });

  var edgeFC = ee.FeatureCollection(edgePoints)
    .filter(ee.Filter.gte('count', 8))
    .filter(ee.Filter.notNull(['lst_wet', 'lst_dry']));

  var dryFit = edgeFC.reduceColumns({
    reducer: ee.Reducer.linearFit(),
    selectors: ['ndvi_mid', 'lst_dry']
  });
  var wetFit = edgeFC.reduceColumns({
    reducer: ee.Reducer.linearFit(),
    selectors: ['ndvi_mid', 'lst_wet']
  });

  var b1 = ee.Number(ee.Algorithms.If(dryFit.get('scale'), dryFit.get('scale'), -12.5));
  var a1 = ee.Number(ee.Algorithms.If(dryFit.get('offset'), dryFit.get('offset'), 40.5));
  var b2 = ee.Number(ee.Algorithms.If(wetFit.get('scale'), wetFit.get('scale'), -1.8));
  var a2 = ee.Number(ee.Algorithms.If(wetFit.get('offset'), wetFit.get('offset'), 25.2));

  var lstMax = ndvi.multiply(b1).add(a1);
  var lstMin = ndvi.multiply(b2).add(a2);
  var edgeSpan = lstMax.subtract(lstMin).max(0.5);

  var tvdi = lst.subtract(lstMin)
    .divide(edgeSpan)
    .clamp(0, 1)
    .updateMask(lst.mask().and(ndvi.mask()))
    .rename('TVDI');

  return {
    tvdi: tvdi,
    edgeBins: edgeFC.size(),
    dryFit: dryFit,
    wetFit: wetFit
  };
}

// ------------------------------------------------------------
// 3. LOOP & EXPORT STANDARD TVDI PER YEAR
// ------------------------------------------------------------
for (var year = START_YEAR; year <= END_YEAR; year++) {
  var l8 = ee.ImageCollection('LANDSAT/LC08/C02/T1_L2')
    .filterBounds(roi)
    .filterDate(year + '-01-01', (year + 1) + '-01-01')
    .filter(ee.Filter.lt('CLOUD_COVER', 50))
    .map(prepLandsat);

  var l9 = ee.ImageCollection('LANDSAT/LC09/C02/T1_L2')
    .filterBounds(roi)
    .filterDate(year + '-01-01', (year + 1) + '-01-01')
    .filter(ee.Filter.lt('CLOUD_COVER', 50))
    .map(prepLandsat);

  var collection = l8.merge(l9);
  var annual = collection.median().clip(roi);
  var res = computeStandardTVDI(annual, roi);
  var outTvdi = res.tvdi.toFloat().clip(roi);

  print('Year:', year, '| Images:', collection.size(), '| Edge bins:', res.edgeBins);
  print('  Dry Edge (LST_max = offset + scale*NDVI):', res.dryFit);
  print('  Wet Edge (LST_min = offset + scale*NDVI):', res.wetFit);

  Export.image.toDrive({
    image: outTvdi,
    description: 'HCMC_TVDI_' + year,
    fileNamePrefix: 'HCMC_TVDI_' + year,
    folder: 'HCMC_RASTER_TVDI',
    region: exportRegion,
    scale: SCALE,
    crs: 'EPSG:4326',
    maxPixels: 1e13,
    fileFormat: 'GeoTIFF'
  });
}
