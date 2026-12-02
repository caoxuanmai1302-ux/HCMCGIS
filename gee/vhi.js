/**
 * ============================================================================
 * MÔ-ĐUN TÍNH TOÁN CHỈ SỐ SỨC KHỎE THỰC VẬT (VHI - Vegetation Health Index)
 * Tài liệu tham khảo: Kogan, F. N. (1995)
 * Công thức: VHI = alpha * VCI + (1 - alpha) * TCI (mặc định alpha = 0.5)
 * ============================================================================
 */

exports.computeVHI = function (imageWithVciTci, alpha) {
  var a = (alpha !== undefined) ? alpha : 0.5;
  var vci = imageWithVciTci.select('VCI');
  var tci = imageWithVciTci.select('TCI');

  var vhi = vci.multiply(a)
    .add(tci.multiply(1 - a))
    .clamp(0, 100)
    .rename('VHI');

  return imageWithVciTci.addBands(vhi);
};
