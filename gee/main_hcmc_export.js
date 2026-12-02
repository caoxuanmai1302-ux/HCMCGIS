/**
 * ============================================================================
 * SCRIPT TỐI ƯU THU THẬP & XUẤT BẢNG CSV TP. HỒ CHÍ MINH (2017–2026)
 * Đã tối ưu để tránh lỗi quá tải bộ nhớ / timeout trên Google Earth Engine:
 * - Không dùng .getInfo() trong vòng lặp
 * - Dùng tileScale: 4, scale: 120 và xuất gọn theo từng năm (10 năm)
 *   hoặc tách task theo từng năm nếu chạy theo Quý / cấp Xã-Phường
 * ============================================================================
 */

// 1. Ranh giới hành chính (có thể thay bằng Asset Shapefile cấp xã/phường của bạn)
var hcmcDistricts = ee.FeatureCollection('FAO/GAUL/2015/level2')
  .filter(ee.Filter.eq('ADM0_NAME', 'Viet Nam'))
  .filter(ee.Filter.eq('ADM1_NAME', 'Ho Chi Minh City'));

// Nếu bạn dùng Shapefile cấp xã có quá nhiều đỉnh chi tiết, bật simplify(20) để giảm tải RAM GEE:
var cleanRegions = hcmcDistricts.map(function (f) {
  return f.simplify(20);
});
var NAME_FIELD = 'ADM2_NAME'; // Đổi thành 'Ten_Xa' hoặc 'NAME_3' nếu dùng Shapefile xã

var hcmcUnion = cleanRegions.geometry();
Map.centerObject(hcmcUnion, 10);

// 2. Hàm lọc mây & tính LST, NDVI cho Landsat 8 & 9 Collection 2 Level 2
function prepLandsat(image) {
  var qa = image.select('QA_PIXEL');
  var mask = qa.bitwiseAnd(1 << 3).eq(0)
    .and(qa.bitwiseAnd(1 << 4).eq(0));

  var optical = image.select('SR_B.').multiply(0.0000275).add(-0.2);
  var ndvi = optical.normalizedDifference(['SR_B5', 'SR_B4']).rename('NDVI').clamp(-1, 1);

  var lst = image.select('ST_B10').multiply(0.00341802).add(149.0).subtract(273.15).rename('LST');
  var validLst = lst.updateMask(lst.gte(15).and(lst.lte(55)));

  return image.addBands([ndvi, validLst]).updateMask(mask).select(['NDVI', 'LST']);
}

// 3. Hợp nhất Landsat 8 + Landsat 9 giai đoạn 2017-2026
var l8 = ee.ImageCollection('LANDSAT/LC08/C02/T1_L2')
  .filterBounds(hcmcUnion)
  .filterDate('2017-01-01', '2026-12-31')
  .filter(ee.Filter.lt('CLOUD_COVER', 35))
  .map(prepLandsat);

var l9 = ee.ImageCollection('LANDSAT/LC09/C02/T1_L2')
  .filterBounds(hcmcUnion)
  .filterDate('2021-11-01', '2026-12-31')
  .filter(ee.Filter.lt('CLOUD_COVER', 35))
  .map(prepLandsat);

var collection = l8.merge(l9);

// 4. Tính ảnh cực trị bằng percentile (nhẹ hơn min/max toàn chuỗi và loại bỏ nhiễu ngoại lai)
var ndviPct = collection.select('NDVI').reduce(ee.Reducer.percentile([2, 98])).clip(hcmcUnion);
var lstPct = collection.select('LST').reduce(ee.Reducer.percentile([2, 98])).clip(hcmcUnion);

var ndviMin = ndviPct.select('NDVI_p2');
var ndviMax = ndviPct.select('NDVI_p98');
var lstMin = lstPct.select('LST_p2');
var lstMax = lstPct.select('LST_p98');

// 5. Tổng hợp theo từng năm (server-side hoàn toàn, không dùng getInfo())
var years = ee.List.sequence(2017, 2026);

var annualCollections = years.map(function (y) {
  var yearNum = ee.Number(y);
  var startDate = ee.Date.fromYMD(yearNum, 1, 1);
  var endDate = startDate.advance(1, 'year');

  var composite = collection.filterDate(startDate, endDate).median().clip(hcmcUnion);

  var vci = composite.select('NDVI').subtract(ndviMin)
    .divide(ndviMax.subtract(ndviMin).max(0.001)).multiply(100).clamp(0, 100).rename('VCI');

  var tci = lstMax.subtract(composite.select('LST'))
    .divide(lstMax.subtract(lstMin).max(0.1)).multiply(100).clamp(0, 100).rename('TCI');

  var vhi = vci.multiply(0.5).add(tci.multiply(0.5)).rename('VHI');
  var fullBands = composite.addBands([vci, tci, vhi]);

  return fullBands.reduceRegions({
    collection: cleanRegions,
    reducer: ee.Reducer.mean(),
    scale: 120,
    tileScale: 4
  }).map(function (feat) {
    return feat.set({
      districtName: feat.get(NAME_FIELD),
      year: yearNum,
      quarter: 0,
      lst: feat.get('LST'),
      ndvi: feat.get('NDVI'),
      vci: feat.get('VCI'),
      tci: feat.get('TCI'),
      vhi: feat.get('VHI')
    });
  });
});

var mergedTable = ee.FeatureCollection(annualCollections).flatten();

// 6. Xuất 1 file CSV gọn nhẹ về Google Drive
Export.table.toDrive({
  collection: mergedTable,
  description: 'HCMC_Landsat_Annual_2017_2026',
  fileFormat: 'CSV',
  selectors: ['districtName', 'year', 'quarter', 'lst', 'ndvi', 'vci', 'tci', 'vhi']
});
