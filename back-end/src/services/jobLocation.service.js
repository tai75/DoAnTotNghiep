// Resolution 202/2025/QH15. Each row starts with the current province or city.
const provinceGroups = [
  ['An Giang', 'Kiên Giang'], ['Bắc Ninh', 'Bắc Giang'], ['Cà Mau', 'Bạc Liêu'],
  ['Cần Thơ', 'Hậu Giang', 'Sóc Trăng'], ['Cao Bằng'], ['Đà Nẵng', 'Quảng Nam'],
  ['Đắk Lắk', 'Phú Yên'], ['Điện Biên'], ['Đồng Nai', 'Bình Phước'], ['Đồng Tháp', 'Tiền Giang'],
  ['Gia Lai', 'Bình Định'], ['Hà Nội', 'Hanoi'], ['Hà Tĩnh'], ['Hải Phòng', 'Hải Dương'],
  ['Huế', 'Thừa Thiên Huế', 'Thừa Thiên-Huế'], ['Hưng Yên', 'Thái Bình'], ['Khánh Hòa', 'Ninh Thuận'],
  ['Lai Châu'], ['Lâm Đồng', 'Đắk Nông', 'Bình Thuận'], ['Lạng Sơn'], ['Lào Cai', 'Yên Bái'],
  ['Nghệ An'], ['Ninh Bình', 'Hà Nam', 'Nam Định'], ['Phú Thọ', 'Vĩnh Phúc', 'Hòa Bình'],
  ['Quảng Ngãi', 'Kon Tum'], ['Quảng Ninh'], ['Quảng Trị', 'Quảng Bình'], ['Sơn La'],
  ['Tây Ninh', 'Long An'], ['Thái Nguyên', 'Bắc Kạn'], ['Thanh Hóa'],
  ['TP. Hồ Chí Minh', 'Hồ Chí Minh', 'HCM', 'TPHCM', 'TP HCM', 'HCMC', 'Ho Chi Minh City', 'Sài Gòn', 'Bình Dương', 'Bà Rịa - Vũng Tàu'],
  ['Tuyên Quang', 'Hà Giang'], ['Vĩnh Long', 'Bến Tre', 'Trà Vinh']
]

function normalizeProvince(value) {
  return value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replaceAll('đ', 'd')
    .replace(/[^a-z0-9]+/g, ' ').trim().replace(/^(tinh|thanh pho|tp) /, '')
}

const provinceByAlias = new Map(provinceGroups.flatMap(([name, ...aliases]) =>
  [name, ...aliases].map((alias) => [normalizeProvince(alias), name])))

function canonicalProvince(value) {
  return value ? provinceByAlias.get(normalizeProvince(value)) : undefined;
}

function includesProvince(location, province) {
  return Boolean(location?.split(/[,;/|·\n]+/).some(part => canonicalProvince(part) === province));
}

module.exports = { canonicalProvince, includesProvince };

