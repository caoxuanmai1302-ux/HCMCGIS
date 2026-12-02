/**
 * ============================================================================
 * MÔ-ĐUN TÍNH TOÁN CHỈ SỐ ĐIỀU KIỆN THỰC VẬT (VCI - Vegetation Condition Index)
 * Tài liệu tham khảo: Kogan, F. N. (1995)
 * Công thức: VCI = 100 * (NDVI - NDVI_min) / (NDVI_max - NDVI_min)
 * ============================================================================
 */

exports.computeVCI = function (currentNdviImage, ndviMinImage, ndviMaxImage) {
  var ndvi = currentNdviImage.select('NDVI');
  var denominator = ndviMaxImage.subtract(ndviMinImage).max(0.001);
  var vci = ndvi.subtract(ndviMinImage)
    .divide(denominator)
    .multiply(100)
    .clamp(0, 100)
    .rename('VCI');

  return currentNdviImage.addBands(vci);
};
