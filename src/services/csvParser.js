function splitCsvLine(line) {
  const result = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      result.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  result.push(current.trim());
  return result;
}

export function parseGeeCsv(csvText) {
  const cleanText = csvText.replace(/^\uFEFF/, '').trim();
  const lines = cleanText.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2) {
    throw new Error('File CSV không có dữ liệu hoặc thiếu dòng tiêu đề.');
  }

  const headers = splitCsvLine(lines[0]).map((h) => h.toLowerCase().trim());

  const findCol = (aliases) => headers.findIndex((h) => aliases.includes(h));

  const idxDistrict = findCol([
    'districtname',
    'district_name',
    'district',
    'ten_xa',
    'ten_phuong',
    'name_3',
    'adm2_name',
    'quan_huyen',
  ]);
  const idxYear = findCol(['year', 'nam']);
  const idxQuarter = findCol(['quarter', 'quy']);
  const idxMonth = findCol(['month', 'thang']);
  const idxPeriod = findCol(['period', 'ky']);
  const idxLst = findCol(['lst', 'lst_c', 'lst_celsius']);
  const idxNdvi = findCol(['ndvi', 'ndvi_mean']);
  const idxTvdi = findCol(['tvdi']);
  const idxVci = findCol(['vci']);
  const idxTci = findCol(['tci']);
  const idxVhi = findCol(['vhi']);
  const idxCloud = findCol(['cloudcoverpct', 'cloud_cover', 'cloud']);

  if (idxDistrict === -1 || idxLst === -1 || idxNdvi === -1 || (idxYear === -1 && idxPeriod === -1)) {
    throw new Error(
      'CSV thiếu cột bắt buộc. Cần có: districtName (hoặc ten_xa/district), year (hoặc period), lst (hoặc lst_c), ndvi.'
    );
  }

  const rows = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = splitCsvLine(lines[i]);
    if (cols.length < 3) continue;

    const districtName = cols[idxDistrict] ?? '';
    let year = idxYear !== -1 ? Number(cols[idxYear]) : NaN;
    let quarter = idxQuarter !== -1 && cols[idxQuarter] !== '' ? Number(cols[idxQuarter]) : 0;
    let month = idxMonth !== -1 && cols[idxMonth] !== '' ? Number(cols[idxMonth]) : null;
    let periodStr = idxPeriod !== -1 ? (cols[idxPeriod] ?? '').trim() : '';

    if (periodStr) {
      const mQ = periodStr.match(/^(\d{4})-Q([1-4])$/i);
      const mM = periodStr.match(/^(\d{4})-(\d{2})$/);
      const mY = periodStr.match(/^(\d{4})$/);
      if (mQ) {
        year = Number(mQ[1]);
        quarter = Number(mQ[2]);
      } else if (mM) {
        year = Number(mM[1]);
        month = Number(mM[2]);
        quarter = 0;
      } else if (mY && (!Number.isFinite(year) || year === 0)) {
        year = Number(mY[1]);
      }
    }

    if (!periodStr && Number.isFinite(year)) {
      if (Number.isInteger(month) && month >= 1 && month <= 12) {
        periodStr = `${year}-${String(month).padStart(2, '0')}`;
        quarter = 0;
      } else if (Number.isInteger(quarter) && quarter >= 1 && quarter <= 4) {
        periodStr = `${year}-Q${quarter}`;
      } else {
        quarter = 0;
        periodStr = `${year}`;
      }
    }

    const lst = Number(cols[idxLst]);
    const ndvi = Number(cols[idxNdvi]);
    if (!districtName || !Number.isFinite(year) || !Number.isFinite(lst) || !Number.isFinite(ndvi)) {
      continue;
    }

    const optNum = (idx) => {
      if (idx === -1 || cols[idx] === undefined || cols[idx] === '') return undefined;
      const val = Number(cols[idx]);
      return Number.isFinite(val) ? val : undefined;
    };

    rows.push({
      districtName,
      year,
      quarter: Number.isInteger(quarter) && quarter >= 0 && quarter <= 4 ? quarter : 0,
      ...(Number.isInteger(month) && month >= 1 && month <= 12 ? { month } : {}),
      ...(periodStr ? { period: periodStr } : {}),
      lst,
      ndvi,
      tvdi: optNum(idxTvdi),
      vci: optNum(idxVci),
      tci: optNum(idxTci),
      vhi: optNum(idxVhi),
      cloudCoverPct: optNum(idxCloud),
    });
  }

  if (rows.length === 0) {
    throw new Error('Không đọc được bản ghi hợp lệ nào từ file CSV.');
  }

  return rows;
}
