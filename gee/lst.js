/**
 * ============================================================================
 * MÔ-ĐUN TÍNH TOÁN NHIỆT ĐỘ BỀ MẶT ĐẤT (LST - Land Surface Temperature)
 * Nền tảng: Google Earth Engine (JavaScript API)
 * Dữ liệu: Landsat 8/9 Collection 2 Level 2 (LANDSAT/LC08/C02/T1_L2, LC09/C02/T1_L2)
 * ============================================================================
 */

exports.maskLandsatClouds = function (image) {
  // Bit 3: Cloud, Bit 4: Cloud Shadow trong QA_PIXEL
  var qa = image.select('QA_PIXEL');
  var cloudBitMask = 1 << 3;
  var shadowBitMask = 1 << 4;
  var mask = qa.bitwiseAnd(cloudBitMask).eq(0)
    .and(qa.bitwiseAnd(shadowBitMask).eq(0));
  return image.updateMask(mask);
};

exports.computeLST = function (image) {
  // Hệ số quy đổi chính thức USGS Landsat Collection 2 Level 2 cho kênh ST_B10
  // Temperature (Kelvin) = DN * 0.00341802 + 149.0
  // LST (°C) = Kelvin - 273.15
  var lstKelvin = image.select('ST_B10').multiply(0.00341802).add(149.0);
  var lstCelsius = lstKelvin.subtract(273.15).rename('LST');

  // Lọc nhiễu vật lý hợp lý cho khu vực nhiệt đới TP.HCM (15°C - 55°C)
  var validMask = lstCelsius.gte(15).and(lstCelsius.lte(55));
  return image.addBands(lstCelsius.updateMask(validMask));
};
