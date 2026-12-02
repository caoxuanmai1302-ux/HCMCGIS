export function slugifyUnitName(name) {
  const ascii = name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return ascii || 'don-vi';
}

function fnv1aHex4(str) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0').slice(0, 4);
}

export function makeUnitId(name) {
  const clean = name.trim().normalize('NFC');
  const slug = slugifyUnitName(clean);
  const hash = fnv1aHex4(clean.toLowerCase());
  return `unit-${slug}-${hash}`;
}
