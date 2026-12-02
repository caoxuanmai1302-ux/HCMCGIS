/**
 * ============================================================================
 * SCRIPT GOOGLE EARTH ENGINE XUẤT ẢNH GEOTIFF (.TIF) THEO TỪNG NĂM (2017–2026)
 * Khu vực: Thành phố Hồ Chí Minh (EPSG:4326 hoặc UTM 48N EPSG:32648)
 * Mỗi file .tif gồm 6 band theo thứ tự: [LST, NDVI, TVDI, VCI, TCI, VHI]
 * ============================================================================
 */

var hcmc = ee.FeatureCollection('FAO/GAUL/2015/level2')
  .filter(ee.Filter.eq('ADM0_NAME', 'Viet Nam'))
  .filter(ee.Filter.eq('ADM1_NAME', 'Ho Chi Minh City'))
  .geometry();

function prepLandsat(image) {
  var qa = image.select('QA_PIXEL');
  var mask = qa.bitwiseAnd(1 << 3).eq(0).and(qa.bitwiseAnd(1 << 4).eq(0));
  var optical = image.select('SR_B.').multiply(0.0000275).add(-0.2);
  var ndvi = optical.normalizedDifference(['SR_B5', 'SR_B4']).rename('NDVI').clamp(-1, 1);
  var lst = image.select('ST_B10').multiply(0.00341802).add(149.0).subtract(273.15).rename('LST');
  var validLst = lst.updateMask(lst.gte(15).and(lst.lte(55)));
  return image.addBands([ndvi, validLst]).updateMask(mask).select(['LST', 'NDVI']);
}

var col = ee.ImageCollection('LANDSAT/LC08/C02/T1_L2')
  .filterBounds(hcmc)
  .filter(ee.Filter.lt('CLOUD_COVER', 35))
  .merge(
    ee.ImageCollection('LANDSAT/LC09/C02/T1_L2')
      .filterBounds(hcmc)
      .filter(ee.Filter.lt('CLOUD_COVER', 35))
  )
  .filterDate('2017-01-01', '2026-12-31')
  .map(prepLandsat);

var ndviMin = col.select('NDVI').min().clip(hcmc);
var ndviMax = col.select('NDVI').max().clip(hcmc);
var lstMin = col.select('LST').min().clip(hcmc);
var lstMax = col.select('LST').max().clip(hcmc);

for (var year = 2017; year <= 2026; year++) {
  var annual = col
    .filterDate(year + '-01-01', year + '-12-31')
    .median()
    .clip(hcmc);

  var vci = annual.select('NDVI').subtract(ndviMin)
    .divide(ndviMax.subtract(ndviMin).max(0.001)).multiply(100).clamp(0, 100).rename('VCI');

  var tci = lstMax.subtract(annual.select('LST'))
    .divide(lstMax.subtract(lstMin).max(0.1)).multiply(100).clamp(0, 100).rename('TCI');

  var vhi = vci.multiply(0.5).add(tci.multiply(0.5)).rename('VHI');

  // TVDI xấp xỉ theo cực trị không gian toàn vùng trong năm
  var tvdi = annual.select('LST').subtract(lstMin)
    .divide(lstMax.subtract(lstMin).max(0.1)).clamp(0, 1).rename('TVDI');

  var outImg = annual.select(['LST', 'NDVI']).addBands([tvdi, vci, tci, vhi]).toFloat();

  if (year === 2024) {
    Map.centerObject(hcmc, 10);
    Map.addLayer(outImg.select('NDVI'), {
      min: -0.05,
      max: 0.75,
      palette: ['#FF0000', '#FF7F00', '#FFFF00', '#ADFF2F', '#00FF00', '#00FFFF', '#007FFF', '#0000FF']
    }, 'NDVI ' + year);
    Map.addLayer(outImg.select('LST'), {
      min: 26,
      max: 40,
      palette: ['#0000FF', '#0066FF', '#00FFFF', '#00FF00', '#FFFF00', '#FFCC00', '#FF6600', '#FF0000']
    }, 'LST ' + year);
    Map.addLayer(outImg.select('TVDI'), {
      min: 0,
      max: 1,
      palette: ['#066b00', '#0bc400', '#0ce100', '#00ff00', '#ffff00', '#ffcc00', '#ff6600', '#ff0000']
    }, 'TVDI ' + year);
  }

  Export.image.toDrive({
    image: outImg,
    description: 'HCMC_Env_6Bands_' + year,
    fileNamePrefix: 'HCMC_' + year,
    region: hcmc,
    scale: 90,
    crs: 'EPSG:4326',
    maxPixels: 1e13
  });
}
