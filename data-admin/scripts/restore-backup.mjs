// Restore a weekly backup into Firestore. For emergencies only, run by an officer with the
// server credentials (the same FIREBASE_* variables as Vercel).
//
// 1. Download the artifact from GitHub → Actions → Weekly backup → the run → Artifacts.
// 2. Decrypt it (asks for BACKUP_PASSPHRASE), then unzip:
//      openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -in minerva-backup-DATE.json.gz.enc -out backup.json.gz
//      gunzip backup.json.gz
// 3. Preview what would be written (changes nothing):
//      node scripts/restore-backup.mjs backup.json
//    Then write it, all collections or just some:
//      node scripts/restore-backup.mjs backup.json --write
//      node scripts/restore-backup.mjs backup.json --write --only=members,attendance,points
// It overwrites documents with their backed-up version and never deletes anything.
// Delete backup.json afterwards: it holds member contact details.
import fs from 'node:fs';
import { adminDb } from '../../api/_lib/admin.mjs';
import { decode } from '../../api/_lib/backup.mjs';
import { markDirty } from '../../api/_lib/snapshot.mjs';

const [file, ...flags] = process.argv.slice(2);
if (!file) { console.error('Usage: node scripts/restore-backup.mjs backup.json [--write] [--only=a,b]'); process.exit(1); }
const write = flags.includes('--write');
const only = (flags.find(f => f.startsWith('--only=')) || '').slice(7).split(',').filter(Boolean);

const backup = JSON.parse(fs.readFileSync(file, 'utf8'));
if (backup.app !== 'minerva' || !backup.collections) throw new Error('Not a Minerva backup file.');
console.log(`Backup taken ${backup.at}${write ? '' : ' (preview: nothing will be written)'}`);

const db = write ? adminDb() : null;
for (const [name, docs] of Object.entries(backup.collections)) {
  if (only.length && !only.includes(name)) continue;
  console.log(`${name}: ${docs.length} documents`);
  if (!write) continue;
  for (let i = 0; i < docs.length; i += 400) {
    const batch = db.batch();
    docs.slice(i, i + 400).forEach(d => batch.set(db.collection(name).doc(d.id), decode(d.data)));
    await batch.commit();
  }
}
if (write) {
  await markDirty(db, 'restore');   // dashboards rebuild from the restored data
  console.log('Done. Dashboards will rebuild on next load.');
}
