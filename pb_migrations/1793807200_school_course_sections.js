/// <reference path="../pb_data/types.d.ts" />

// school_courses.sections: the sections of a course at a school and level (["4A", "4B"]), set by the
// admin in Schools & Courses (POST /api/studioflow/school-courses/:id/sections, pb_hooks/studio_sections.js).
// The kiosk then asks the client to pick one, so every client of a section is filed the same way:
// FOR EDITS/<date>/<LEVEL>/<COURSE>/<SECTION>/<client>. Empty = none set yet (the client types it).
migrate((app) => {
  const schoolCourses = app.findCollectionByNameOrId("school_courses");
  if (!schoolCourses.fields.getByName("sections")) schoolCourses.fields.add(new JSONField({ name: "sections", maxSize: 16384 }));
  app.save(schoolCourses);
}, (app) => {
  const schoolCourses = app.findCollectionByNameOrId("school_courses");
  schoolCourses.fields.removeByName("sections");
  app.save(schoolCourses);
});
