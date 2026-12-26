// This file imports nothing, so the browser can use it as `@aios/core/renamed-zones`.

// Names that Node and browsers still list and PostgreSQL's image does not have,
// and four that it has but whose `at time zone` reads as an abbreviation, always
// at winter time.
const RENAMED = new Map([
  ["Africa/Asmera", "Africa/Asmara"],
  ["America/Buenos_Aires", "America/Argentina/Buenos_Aires"],
  ["America/Catamarca", "America/Argentina/Catamarca"],
  ["America/Cordoba", "America/Argentina/Cordoba"],
  ["America/Godthab", "America/Nuuk"],
  ["America/Indianapolis", "America/Indiana/Indianapolis"],
  ["America/Jujuy", "America/Argentina/Jujuy"],
  ["America/Louisville", "America/Kentucky/Louisville"],
  ["America/Mendoza", "America/Argentina/Mendoza"],
  ["Asia/Calcutta", "Asia/Kolkata"],
  ["Asia/Katmandu", "Asia/Kathmandu"],
  ["Asia/Rangoon", "Asia/Yangon"],
  ["Asia/Saigon", "Asia/Ho_Chi_Minh"],
  ["Atlantic/Faeroe", "Atlantic/Faroe"],
  ["CET", "Europe/Brussels"],
  ["EET", "Europe/Athens"],
  ["Europe/Kiev", "Europe/Kyiv"],
  ["MET", "Europe/Brussels"],
  ["Pacific/Enderbury", "Pacific/Kanton"],
  ["Pacific/Ponape", "Pacific/Pohnpei"],
  ["Pacific/Truk", "Pacific/Chuuk"],
  ["WET", "Europe/Lisbon"],
]);

/** The name the server stores for `zone`: the modern one for an old one, else as given. */
export const modernZone = (zone: string) => RENAMED.get(zone) ?? zone;
