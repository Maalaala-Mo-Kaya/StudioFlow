// Today's school(s): studio_settings.kiosk_schools = { ids, at }. While ids are set, the registration
// catalog offers only those schools and a guest can register for no other.
// An archived or deleted school stays in the list on purpose: a list with no usable school means no
// school at the kiosk, never silently every school again.

function read(record) {
  let value = null;
  try { value = JSON.parse(record.getString("kiosk_schools") || "null"); } catch (_) { value = null; }
  const ids = value && Array.isArray(value.ids) ? value.ids.filter((id) => typeof id === "string" && id) : [];
  return { ids: [...new Set(ids)].slice(0, 20), at: String((value && value.at) || "") };
}

/** The ids the kiosk is limited to, or null when it takes every school. */
function limit(app) {
  const settings = app.findRecordsByFilter("studio_settings", "key = 'main'", "", 1, 0)[0];
  const ids = settings ? read(settings).ids : [];
  return ids.length ? new Set(ids) : null;
}

module.exports = { limit, read };
