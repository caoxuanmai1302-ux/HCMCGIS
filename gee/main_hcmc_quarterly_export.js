/**
 * ============================================================================
 * SCRIPT GEE XUAT CSV THEO QUY (40 MOC: 2017-Q1 -> 2026-Q4) CHO 168 DON VI TP.HCM
 * Ranh gioi: projects/tidy-centaur-477505-s2/assets/tpHCM
 * Gom day du 6 chi so: LST, NDVI, TVDI, VCI, TCI, VHI (~6.720 dong cho LSTM/GRU)
 * ============================================================================
 */

var START_YEAR = 2017;
var END_YEAR = 2026;

var table = ee.FeatureCollection("projects/tidy-centaur-477505-s2/assets/tpHCM");
var cleanRegions = table.map(function (f) {
  return f.simplify(25);
});
var hcmcUnion = cleanRegions.geometry();

// Doi ten cot phu hop voi Shapefile tpHCM cua ban neu can (VD: Ten_Xa, NAME_3)
var NAME_FIELD = 'Ten_Xa';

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
  .filterBounds(hcmcUnion)
  .filter(ee.Filter.lt('CLOUD_COVER', 40))
  .merge(
    ee.ImageCollection('LANDSAT/LC09/C02/T1_L2')
      .filterBounds(hcmcUnion)
      .filter(ee.Filter.lt('CLOUD_COVER', 40))
  )
  .filterDate(START_YEAR + '-01-01', END_YEAR + '-12-31')
  .map(prepLandsat);

var ndviPct = col.select('NDVI').reduce(ee.Reducer.percentile([2, 98])).clip(hcmcUnion);
var lstPct = col.select('LST').reduce(ee.Reducer.percentile([2, 98])).clip(hcmcUnion);
var ndviMin = ndviPct.select('NDVI_p2');
var ndviMax = ndviPct.select('NDVI_p98');
var lstMin = lstPct.select('LST_p2');
var lstMax = lstPct.select('LST_p98');

var years = ee.List.sequence(START_YEAR, END_YEAR);
var quarters = ee.List.sequence(1, 4);

var quarterlyTables = years.map(function (y) {
  var yearNum = ee.Number(y);
  return quarters.map(function (q) {
    var qNum = ee.Number(q);
    var startMonth = qNum.subtract(1).multiply(3).add(1);
    var startDate = ee.Date.fromYMD(yearNum, startMonth, 1);
    var endDate = startDate.advance(3, 'month');

    var qCol = col.filterDate(startDate, endDate);
    var composite = ee.Image(ee.Algorithms.If(
      qCol.size().gt(0),
      qCol.median().clip(hcmcUnion),
      col.filterDate(ee.Date.fromYMD(yearNum, 1, 1), ee.Date.fromYMD(yearNum.add(1), 1, 1)).median().clip(hcmcUnion)
    ));

    var vci = composite.select('NDVI').subtract(ndviMin)
      .divide(ndviMax.subtract(ndviMin).max(0.001)).multiply(100).clamp(0, 100).rename('VCI');
    var tci = lstMax.subtract(composite.select('LST'))
      .divide(lstMax.subtract(lstMin).max(0.1)).multiply(100).clamp(0, 100).rename('TCI');
    var vhi = vci.multiply(0.5).add(tci.multiply(0.5)).rename('VHI');
    var tvdi = composite.select('LST').subtract(lstMin)
      .divide(lstMax.subtract(lstMin).max(0.1)).clamp(0, 1).rename('TVDI');

    var fullBands = composite.select(['LST', 'NDVI']).addBands([tvdi, vci, tci, vhi]);

    return fullBands.reduceRegions({
      collection: cleanRegions,
      reducer: ee.Reducer.mean(),
      scale: 120,
      tileScale: 4
    }).map(function (feat) {
      return feat.set({
        districtName: feat.get(NAME_FIELD),
        year: yearNum,
        quarter: qNum,
        lst: feat.get('LST'),
        ndvi: feat.get('NDVI'),
        tvdi: feat.get('TVDI'),
        vci: feat.get('VCI'),
        tci: feat.get('TCI'),
        vhi: feat.get('VHI')
      });
    });
  });
}).flatten();

var merged = ee.FeatureCollection(quarterlyTables).flatten()
  .filter(ee.Filter.notNull(['lst', 'ndvi']));

Export.table.toDrive({
  collection: merged,
  description: 'HCMC_Landsat_Quarterly_2017_2026',
  fileFormat: 'CSV',
  selectors: ['districtName', 'year', 'quarter', 'lst', 'ndvi', 'tvdi', 'vci', 'tci', 'vhi']
});
