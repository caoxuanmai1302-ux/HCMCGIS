/**
 * ============================================================================
 * MÔ-ĐUN TÍNH TOÁN CHỈ SỐ THỰC VẬT (NDVI - Normalized Difference Vegetation Index)
 * Nền tảng: Google Earth Engine (JavaScript API)
 * Công thức: NDVI = (NIR - Red) / (NIR + Red)
 * Landsat 8/9 C2 L2: SR_B5 (NIR), SR_B4 (Red)
 * ============================================================================
 */

exports.applyOpticalScaleFactors = function (image) {
  // Hệ số quy đổi phản xạ bề mặt USGS Collection 2 Level 2
  var opticalBands = image.select('SR_B.').multiply(0.0000275).add(-0.2);
  return image.addBands(opticalBands, null, true);
};

exports.computeNDVI = function (image) {
  var scaled = exports.applyOpticalScaleFactors(image);
  var ndvi = scaled.normalizedDifference(['SR_B5', 'SR_B4']).rename('NDVI');
  return image.addBands(ndvi.clamp(-1, 1));
};
