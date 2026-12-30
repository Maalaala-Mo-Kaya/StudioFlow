/// <reference path="../pb_data/types.d.ts" />

onRecordCreateRequest((e) => {
  const record = e.record;
  const errors = {};
  const invalid = (field, message) => {
    errors[field] = new ValidationError("validation_registration_" + field, message);
  };

  for (const field of ["family_name", "given_name", "middle_name", "gender", "section", "department", "email", "mobile_number"]) {
    record.set(field, record.getString(field).trim());
  }
  // Client names are saved in CAPITALS (review, receipts, lists, Excel, folders all alike).
  for (const field of ["family_name", "given_name", "middle_name"]) record.set(field, record.getString(field).toUpperCase());

  if (!record.getString("family_name")) invalid("family_name", "Enter your family name.");
  if (!record.getString("given_name")) invalid("given_name", "Enter your given name.");
  // Keep the new registration limits in sync with registrationValidation.ts.
  const { registrationNameLimit } = require(__hooks + "/studio_photo_names.cjs");
  // No digits or symbols in a name (keep in sync with registrationValidation.ts); a suffix is JR., SR., III, IV.
  const nameBadCharacters = /[0-9_@#$%^&*()+=<>/\\|?!:;"{}[\]~`,]/;
  const nameLettersMessage = (label) => label + " can only have letters. Write a suffix as JR., SR., III or IV (not 2ND or 4TH).";
  const names = { family_name: "Family name", given_name: "Given name", middle_name: "Middle name" };
  for (const field of Object.keys(names)) {
    if (Array.from(record.getString(field)).length > registrationNameLimit) {
      invalid(field, `${names[field]} must be ${registrationNameLimit} characters or fewer.`);
    } else if (nameBadCharacters.test(record.getString(field))) {
      invalid(field, nameLettersMessage(names[field]));
    }
  }
  if (!["male", "female"].includes(record.getString("gender"))) invalid("gender", "Please select the client's gender.");

  // Keep the contact formats in sync with src/features/registration/registrationValidation.ts.
  const email = record.getString("email");
  const emailPattern = /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i;
  if (email && (email.length > 254 || !emailPattern.test(email))) invalid("email", "Enter a valid email address.");
  // Free-text fields the kiosk limits: refused here too, so the raw API can't store pages of text.
  if (record.getString("student_id").trim().length > 80) invalid("student_id", "Keep the student ID under 80 characters.");
  if (record.getString("event_venue").trim().length > 200) invalid("event_venue", "Keep the venue under 200 characters.");

  const mobile = record.getString("mobile_number");
  const mobilePattern = /^(?:0|\+?63)9\d{9}$/;
  if (!mobile) invalid("mobile_number", "Mobile number is required.");
  else if (!mobilePattern.test(mobile.replace(/[ -]/g, ""))) {
    invalid("mobile_number", "Enter a valid Philippine mobile number, such as 0917-000-0000.");
  }

  // Client type: school/graduation (default) or walk-in. Each must be switched on in Admin.
  const kind = record.getString("client_kind") || "school";
  if (!["school", "walkin"].includes(kind)) throw new BadRequestError("Invalid client type.");
  record.set("client_kind", kind);
  const settings = e.app.findRecordsByFilter("studio_settings", "key = 'main'", "", 1, 0)[0];
  // School mode hides Walk-in from guests unless the admin kept it on (staff at the counter are exempt).
  const staffAuth = ["admin", "cashier"].includes(e.auth?.getString("role") || "");
  const enabled = kind === "school" ? (settings ? settings.getBool("school_enabled") : true)
    : !!settings?.getBool("walkin_enabled") && (staffAuth || require(__hooks + "/studio_kiosk_schools.js").walkinShown(e.app));
  if (!enabled) {
    throw new BadRequestError(kind === "school"
      ? "School registrations are closed right now. Please ask the staff."
      : "Walk-in registrations are closed right now. Please ask the staff.");
  }

  if (kind === "school") {
    for (const field of ["session_type", "event_date", "event_venue", "client_org"]) record.set(field, "");
    const school = record.getString("organization");
    const level = record.getString("level");
    const course = record.getString("course");
    if (!school) {
      invalid("organization", "Select your school, campus, or organization.");
    } else if (!e.app.findRecordsByFilter("organizations", "id = {:school} && is_active = true", "", 1, 0, { school }).length) {
      invalid("organization", "The selected school is no longer available.");
    } else if (!["admin", "cashier"].includes(e.auth?.getString("role") || "")
      && require(__hooks + "/studio_kiosk_schools.js").limit(e.app)?.has(school) === false) {
      invalid("organization", "The studio is taking another school's registrations right now. Please ask the staff.");
    }
    const levelRecord = level ? e.app.findRecordsByFilter("levels", "id = {:level} && organization = {:school}", "", 1, 0, { level, school })[0] : null;
    if (!level) {
      invalid("level", "Select your academic level.");
    } else if (!levelRecord) {
      invalid("level", "The selected academic level does not belong to this school.");
    } else if (!["admin", "cashier"].includes(e.auth?.getString("role") || "")) {
      // The kiosk takes only the levels switched on (Admin → Client Types & Sessions); staff at the
      // counter may still register any level.
      // School mode may set the levels per school (studio_kiosk_schools.js); otherwise the global switches apply.
      const levels = require(__hooks + "/studio_levels.js");
      if (!require(__hooks + "/studio_kiosk_schools.js").levelAllowed(e.app, school, levels.levelKey(levelRecord.getString("name")))) {
        invalid("level", `${levelRecord.getString("name")} registrations are closed at the kiosk right now. Please ask the staff.`);
      }
    }
    // A level with no courses (Elementary…) takes none.
    if (require(__hooks + "/studio_sections.js").courseFree(e.app, level)) {
      record.set("course", "");
    } else if (!course || !e.app.findRecordsByFilter(
      "school_courses", "school_id = {:school} && level = {:level} && course_id = {:course}",
      "", 1, 0, { school, level, course },
    ).length) {
      invalid("course", "Select a course, strand or grade offered at this school and academic level.");
    }
    // The section: one of the course's sections when the admin set any (studio_sections.js).
    const sectionProblem = require(__hooks + "/studio_sections.js").check(e.app, record);
    if (sectionProblem) invalid("section", sectionProblem);
  } else {
    // Walk-in: no school details; a session type, plus date and venue for events outside the studio.
    for (const field of ["organization", "level", "course", "student_id", "section", "department"]) record.set(field, "");
    for (const field of ["event_venue", "client_org", "notes"]) record.set(field, record.getString(field).trim());
    if (record.getString("client_org").length > 120) invalid("client_org", "Keep the organization or company name under 120 characters.");
    if (record.getString("notes").length > 500) invalid("notes", "Keep the notes under 500 characters.");
    const sessionId = record.getString("session_type");
    const session = sessionId
      ? e.app.findRecordsByFilter("session_types", "id = {:id} && is_active = true", "", 1, 0, { id: sessionId })[0]
      : null;
    if (!session) {
      invalid("session_type", sessionId ? "The selected session type is no longer available." : "Select the type of session.");
    } else if (session.getBool("on_location")) {
      const today = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10); // studio day (Manila)
      if (!record.getString("event_date")) invalid("event_date", "Enter the event date.");
      else if (!staffAuth && record.getString("event_date").slice(0, 10) < today) invalid("event_date", "The event date has passed. Choose today or a later date.");
      if (!record.getString("event_venue")) invalid("event_venue", "Enter the event venue.");
    } else {
      record.set("event_date", "");
      record.set("event_venue", "");
    }
  }

  const packageId = record.getString("package");
  const pkg = packageId
    ? e.app.findRecordsByFilter("packages", "id = {:id} && is_active = true", "", 1, 0, { id: packageId })[0]
    : null;
  if (!packageId) {
    invalid("package", "Please select a Job Order Package to continue.");
  } else if (!pkg) {
    invalid("package", "The selected Job Order Package is no longer available. Choose another package.");
  } else if (![kind, "both"].includes(pkg.getString("client_kind") || "school")) {
    invalid("package", "This package is not offered for this type of client. Choose another package.");
  } else if (kind === "school" && record.getString("level") && !require(__hooks + "/studio_levels.js").offeredToLevel(e.app, pkg, record.getString("level"))) {
    const levels = require(__hooks + "/studio_levels.js");
    invalid("package", `This package is for ${levels.levelNames(e.app, levels.packageLevels(pkg))} clients only. Choose a package for your level.`);
  }

  // Packages and add-ons for some schools only (studio_school_offer.js). On All schools the kiosk
  // offers none of them: the school is not known when the package is picked.
  const schoolOffer = require(__hooks + "/studio_school_offer.js");
  const guest = !["admin", "cashier"].includes(e.auth?.getString("role") || "");
  const anySchool = guest && !require(__hooks + "/studio_kiosk_schools.js").limit(e.app);
  const notOffered = (item, options) => (anySchool && schoolOffer.schoolsOf(item).length > 0)
    || !schoolOffer.offered(e.app, item, kind, record.getString("organization"), options);
  if (pkg && !errors.package && notOffered(pkg, { anyGeneral: anySchool })) {
    invalid("package", "This package is not offered for your school right now. Choose another package.");
  }
  for (const sold of require(__hooks + "/studio_pricing.js").savedAddOns(record)) {
    if (!sold?.id) continue;
    const [addOn] = e.app.findRecordsByFilter("add_ons", "id = {:id}", "", 1, 0, { id: sold.id });
    if (addOn && notOffered(addOn, { anyGeneral: true })) throw new BadRequestError(`"${addOn.getString("name")}" is not offered for this school right now.`);
  }

  // The client's picks from the package's option groups, checked against the package and saved
  // with their labels (studio_package_options.js).
  const options = pkg
    ? require(__hooks + "/studio_package_options.js").check(pkg, record.getString("gender"), record.getString("package_options"))
    : { value: [] };
  if (options.problem) invalid("package_options", options.problem);
  else record.set("package_options", options.value);

  // The preferred-look UI is retired. Keep historical values, but validate only the
  // optional artist note for new MUA orders. Orders without MUA services are cleared.
  const lookRules = require(__hooks + "/studio_makeup_look.js");
  const workflow = require(__hooks + "/studio_workflow.js");
  if (pkg && workflow.purchasedServices(e.app, record).length) {
    lookRules.clearLook(record);
    const problem = lookRules.check(record, false);
    if (problem) invalid(problem.field, problem.message);
  } else {
    lookRules.clear(record);
  }

  if (!record.getBool("terms_accepted")) invalid("terms_accepted", "Agree to the Terms & Conditions to proceed.");
  if (!record.getUnsavedFiles("signature").length) {
    invalid("signature", "Provide your digital signature on the signature pad.");
  }

  if (Object.keys(errors).length) throw new BadRequestError("Check the registration fields and try again.", errors);
  return e.next();
}, "registrations");

onRecordUpdateRequest((e) => {
  const before = e.record.original();
  const changed = (field) => e.record.getString(field) !== before.getString(field);
  const gender = e.record.getString("gender");
  const cashierEdit = Object.hasOwn(e.requestInfo().body || {}, "cashier_edit_version");
  if (changed("gender") && (gender || cashierEdit) && !["male", "female"].includes(gender)) {
    throw new BadRequestError("Gender must be Male or Female.");
  }
  if (changed("mobile_number")) {
    const mobile = e.record.getString("mobile_number").trim();
    if (!mobile) throw new BadRequestError("Mobile number is required for updated client records.");
    if (!/^(?:0|\+?63)9\d{9}$/.test(mobile.replace(/[ -]/g, ""))) {
      throw new BadRequestError("Enter a valid Philippine mobile number, such as 0917-000-0000.");
    }
    e.record.set("mobile_number", mobile);
  }
  if (changed("email")) {
    const email = e.record.getString("email").trim();
    if (email && !/^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(email)) {
      throw new BadRequestError("Enter a valid email address.");
    }
    e.record.set("email", email);
  }
  // An admin changing a school client's school, level or course (Students → Edit): the course must be
  // offered by that school at that level, as at the kiosk. The cashier's edits are checked in
  // studio_cashier_edits.js. A new level's add-on rules are applied in registration_billing.pb.js.
  const school = (e.record.getString("client_kind") || "school") === "school";
  if (!cashierEdit && school && ["organization", "level", "course"].some(changed)) {
    const school = e.record.getString("organization");
    const level = e.record.getString("level");
    const course = e.record.getString("course");
    if (!level || !e.app.findRecordsByFilter("levels", "id = {:level} && organization = {:school}", "", 1, 0, { level, school }).length) {
      throw new BadRequestError("Choose an academic level of the selected school.", {
        level: new ValidationError("validation_registration_level", "Choose an academic level of the selected school."),
      });
    }
    if (require(__hooks + "/studio_sections.js").courseFree(e.app, level)) {
      e.record.set("course", "");
    } else if (!course || !e.app.findRecordsByFilter("school_courses", "school_id = {:school} && level = {:level} && course_id = {:course}",
      "", 1, 0, { school, level, course }).length) {
      throw new BadRequestError("Choose a course offered by the selected school and academic level.", {
        course: new ValidationError("validation_registration_course", "Choose a course offered by the selected school and academic level."),
      });
    }
  }
  // A walk-in's session, date and venue, only when changed (older records stay editable).
  if (!cashierEdit && e.record.getString("client_kind") === "walkin" && ["session_type", "event_date", "event_venue"].some(changed)) {
    require(__hooks + "/studio_cashier_edits.js").checkSession(e.app, e.record, before);
  }
  // The section follows the course (admin and cashier edits alike): one of its sections when set.
  if (school && ["organization", "level", "course", "section"].some(changed)) {
    const problem = require(__hooks + "/studio_sections.js").check(e.app, e.record);
    if (problem) {
      throw new BadRequestError(problem, { section: new ValidationError("validation_registration_section", problem) });
    }
  }
  return e.next();
}, "registrations");

// Admin edits of the package or of the client's package options: the picks are checked against
// the order's package. A new package starts with no picks, so its options must be chosen with it.
// Picks made at sale stay as saved when the package's options are edited later.
onRecordUpdateRequest((e) => {
  const before = e.record.original();
  const changed = (field) => e.record.getString(field) !== before.getString(field);
  const packageChanged = changed("package");
  const body = e.requestInfo().body || {};
  // A released order keeps the options it was sold with: correcting its gender does not re-check them.
  const cashierGenderChanged = Object.hasOwn(body, "cashier_edit_version") && changed("gender")
    && before.getString("status") !== "released";
  if (!packageChanged && !changed("package_options") && !cashierGenderChanged) return e.next();
  const status = before.getString("status");
  if (["released", "cancelled"].includes(status)) {
    throw new BadRequestError(status === "released"
      ? "This order was already released, so its package options can't change."
      : "This order is cancelled. Restore it before changing its package options.");
  }
  const packageId = e.record.getString("package");
  const pkg = packageId ? e.app.findFirstRecordByFilter("packages", "id = {:id}", { id: packageId }) : null;
  let sent = "[]";
  if (changed("package_options") || (cashierGenderChanged && Object.hasOwn(body, "package_options"))) {
    sent = e.record.getString("package_options");
  } else if (cashierGenderChanged && !packageChanged) {
    const saved = require(__hooks + "/studio_workflow.js").json(before, "package_options");
    if (Array.isArray(saved)) sent = saved.map((group) => ({ group: group.group_id, choices: group.choices }));
  }
  const result = pkg
    ? require(__hooks + "/studio_package_options.js").check(pkg, e.record.getString("gender"), sent)
    : { value: [] };
  if (result.problem) {
    throw new BadRequestError(result.problem, {
      package_options: new ValidationError("validation_registration_package_options", result.problem),
    });
  }
  e.record.set("package_options", result.value);
  return e.next();
}, "registrations");

// Admin edits of the preferred makeup look (Edit Client): a known look or none, and a short note.
onRecordUpdateRequest((e) => {
  const before = e.record.original();
  if (e.record.getString("makeup_look") === before.getString("makeup_look")
    && e.record.getString("makeup_look_note") === before.getString("makeup_look_note")) return e.next();
  const problem = require(__hooks + "/studio_makeup_look.js").check(e.record, false);
  if (problem) {
    throw new BadRequestError(problem.message, {
      [problem.field]: new ValidationError("validation_registration_" + problem.field, problem.message),
    });
  }
  return e.next();
}, "registrations");

// Client names are saved in CAPITALS on every edit too (admin Edit, the cashier's corrections).
onRecordUpdateRequest((e) => {
  const before = e.record.original();
  for (const field of ["family_name", "given_name", "middle_name"]) {
    const value = e.record.getString(field);
    if (value !== before.getString(field)) {
      e.record.set(field, value.trim().toUpperCase());
      // Older records may hold test names with digits: only a name being changed is checked.
      if (/[0-9_@#$%^&*()+=<>/\\|?!:;"{}[\]~`,]/.test(value)) {
        throw new BadRequestError("Names can only have letters. Write a suffix as JR., SR., III or IV (not 2ND or 4TH).");
      }
    }
  }
  return e.next();
}, "registrations");
