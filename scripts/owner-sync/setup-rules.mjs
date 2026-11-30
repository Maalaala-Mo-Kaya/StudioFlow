// Writes owner/firestore.rules.deploy from owner/firestore.rules with the account ids filled in.
// Usage: node scripts/owner-sync/setup-rules.mjs <studio sync UID> <owner UID> [<another owner UID> …]
// (the UIDs are in the Firebase console → Authentication → Users). Then deploy (README step 5).
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const owner = join(resolve(dirname(fileURLToPath(import.meta.url)), '..', '..'), 'owner');
const [studio, ...owners] = process.argv.slice(2);
const uid = /^[A-Za-z0-9]{20,128}$/;
if (!studio || !owners.length || ![studio, ...owners].every((id) => uid.test(id))) {
  console.error('Usage: node scripts/owner-sync/setup-rules.mjs <studio sync UID> <owner UID> [<another owner UID> …]');
  process.exit(1);
}
const rules = readFileSync(join(owner, 'firestore.rules'), 'utf8')
  .replaceAll('__STUDIO_UID__', studio)
  .replaceAll('__OWNER_UIDS__', owners.map((id) => `'${id}'`).join(', '));
writeFileSync(join(owner, 'firestore.rules.deploy'), rules);
console.log(`Wrote owner/firestore.rules.deploy: studio ${studio}, ${owners.length} owner account${owners.length === 1 ? '' : 's'}.`);
