// Packages and add-ons for some schools only (packages.schools, add_ons.schools: school ids; empty =
// every school), mirrored in src/utils/schoolOffer.ts. A school-only item is for school clients of
// those schools, never walk-in clients. A school with organizations.own_packages_only gets no general
// package. A removed school's id stays on the item, so it never opens up to everyone by itself.

function schoolsOf(item) {
  let value = [];
  try { value = JSON.parse(item.getString("schools") || "[]"); } catch (_) { value = []; }
  return Array.isArray(value) ? value.filter((id) => typeof id === "string" && id) : [];
}

function ownOnly(app, school) {
  if (!school) return false;
  try { return app.findRecordById("organizations", school).getBool("own_packages_only"); } catch (_) { return false; }
}

/**
 * Whether a client of this type and school may get `item`. `anyGeneral` skips the own-packages-only
 * rule (add-ons, and the kiosk on All schools, which offers general packages to everyone).
 */
function offered(app, item, clientKind, school, { anyGeneral = false } = {}) {
  const ids = schoolsOf(item);
  if ((clientKind || "school") !== "school") return !ids.length;
  if (ids.length) return ids.includes(school);
  return anyGeneral || !ownOnly(app, school);
}

/** Cleans what an admin saves: unique ids; none on walk-in-only items; never on the automatic add-on. */
function cleanRecord(record) {
  const ids = record.getString("client_kind") === "walkin" ? [] : [...new Set(schoolsOf(record))].slice(0, 50);
  if (ids.length && record.collection().name === "add_ons" && record.getBool("default_when_no_mua")) {
    throw new BadRequestError("The automatic add-on is for every school. Turn that off before limiting it to a school.");
  }
  record.set("schools", ids);
}

module.exports = { cleanRecord, offered, schoolsOf };
