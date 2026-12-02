/**
 * ============================================================================
 * MÔ-ĐUN TÍNH TOÁN CHỈ SỐ KHÔ HẠN NHIỆT ĐỘ - THỰC VẬT (TVDI)
 * Tài liệu tham khảo: Sandholt, I., Rasmussen, K., & Andersen, J. (2002)
 * Công thức: TVDI = (LST - LST_min(NDVI)) / (LST_max(NDVI) - LST_min(NDVI))
 *   Trong đó:
 *     Dry Edge (Biên khô): LST_max = a1 + b1 * NDVI
 *     Wet Edge (Biên ẩm): LST_min = a2 + b2 * NDVI
 * ============================================================================
 */

exports.computeTVDI = function (image, region, scale) {
  var ndvi = image.select('NDVI');
  var lst = image.select('LST');

  // Chi lay mau pixel dat/thuc vat (0.05 <= NDVI <= 0.85) de tranh nhieu mat nuoc
  var validTriangle = image.select(['NDVI', 'LST']).updateMask(
    ndvi.gte(0.05).and(ndvi.lte(0.85)).and(lst.gte(15)).and(lst.lte(55))
  );

  // Lay mau cap (NDVI, LST) trong ranh gioi TP.HCM de uoc luong bien kho va bien am
  var samples = validTriangle.sample({
    region: region,
    scale: scale || 300,
    numPixels: 3500,
    seed: 42,
    tileScale: 4,
    geometries: false
  });

  // Chia khoang NDVI tu 0.05 den 0.77 thanh 12 phan doan de tim LST max/min tung phan doan
  var bins = ee.List.sequence(0.05, 0.71, 0.06);
  var edgePoints = bins.map(function (low) {
    var lo = ee.Number(low);
    var hi = lo.add(0.06);
    var subset = samples.filter(ee.Filter.and(
      ee.Filter.gte('NDVI', lo),
      ee.Filter.lt('NDVI', hi)
    ));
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

  // Hoi quy tuyen tinh tim he so (intercept, slope) cho bien kho va bien am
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

  var tvdi = lst.subtract(lstMin)
    .divide(lstMax.subtract(lstMin).max(0.5))
    .clamp(0, 1)
    .rename('TVDI');

  return image.addBands(tvdi);
};
