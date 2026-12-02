/**
 * ============================================================================
 * MÔ-ĐUN TÍNH TOÁN CHỈ SỐ ĐIỀU KIỆN NHIỆT ĐỘ (TCI - Temperature Condition Index)
 * Tài liệu tham khảo: Kogan, F. N. (1995)
 * Công thức: TCI = 100 * (LST_max - LST) / (LST_max - LST_min)
 * ============================================================================
 */

exports.computeTCI = function (currentLstImage, lstMinImage, lstMaxImage) {
  var lst = currentLstImage.select('LST');
  var denominator = lstMaxImage.subtract(lstMinImage).max(0.1);
  var tci = lstMaxImage.subtract(lst)
    .divide(denominator)
    .multiply(100)
    .clamp(0, 100)
    .rename('TCI');

  return currentLstImage.addBands(tci);
};
