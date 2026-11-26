// The role → permission matrix the committee agreed on, checked cell by cell.
// If a role's access changes, change data-admin/js/permissions.js AND this table
// (and firestore.rules), so the change is deliberate and reviewed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const P = require('../js/permissions.js');

const E = 'executive', A = 'analytics', IR = 'internal_relations', F = 'finance', C = 'committee_chair';
const MATRIX = {
  viewDashboards:    [E, A, IR, F, C],
  viewContacts:      [E, A, IR],
  dataOps:           [IR],
  manageEvents:      [E, A, IR],
  decideCorrections: [E, A, IR],
  viewFinance:       [E, F],
  manageRoles:       [E],
  eventInsights:     [E],
  dockPoints:        [E, IR],
  memberProfiles:    [E, IR],
  viewReports:       [E, A, IR],
};

test('every role has exactly the agreed permissions', () => {
  assert.deepEqual(Object.keys(P.PERMISSIONS).sort(), Object.keys(MATRIX).sort());
  for (const [perm, allowed] of Object.entries(MATRIX)) {
    for (const role of P.ROLE_IDS) {
      assert.equal(P.can([role], perm), allowed.includes(role), `${role} · ${perm}`);
    }
  }
});

test('a general member (no roles) has no officer permission', () => {
  for (const perm of Object.keys(MATRIX)) assert.equal(P.can([], perm), false, perm);
  assert.equal(P.isStaff({ roles: [] }), false);
  assert.equal(P.describe([]), 'Member');
});

test('several roles add up', () => {
  const chairAndFinance = [C, F];
  assert.equal(P.can(chairAndFinance, 'viewFinance'), true);
  assert.equal(P.can(chairAndFinance, 'viewContacts'), false);
  assert.equal(P.can([F, IR], 'dataOps'), true);
  assert.equal(P.describe([IR, E]), 'Executive · Internal Relations', 'fixed order, readable labels');
});

test('Executive alone cannot run imports; Executive + Internal Relations can', () => {
  assert.equal(P.can([E], 'dataOps'), false);
  assert.equal(P.can([E, IR], 'dataOps'), true);
});

test('accounts from before roles existed keep everything they had', () => {
  assert.deepEqual(P.rolesFromClaims({ role: 'officer' }), [E, IR]);
  for (const perm of ['dataOps', 'manageEvents', 'decideCorrections', 'viewContacts', 'manageRoles', 'viewDashboards']) {
    assert.equal(P.can({ role: 'officer' }, perm), true, perm);
  }
  assert.deepEqual(P.rolesFromClaims({ role: 'member' }), []);
  assert.deepEqual(P.rolesFromClaims({}), []);
  assert.deepEqual(P.rolesFromClaims(null), []);
  assert.deepEqual(P.rolesFromClaims({ role: 'officer', roles: [F] }), [F], 'a roles list always wins over the old field');
});

test('unknown or repeated role names are ignored, never granted', () => {
  assert.deepEqual(P.normalizeRoles(['admin', 'superuser', F, F, 'EXECUTIVE']), [F]);
  assert.deepEqual(P.normalizeRoles('executive'), [], 'a string is not a list');
  assert.equal(P.can(['admin'], 'manageRoles'), false);
  assert.throws(() => P.can([E], 'deleteEverything'), /Unknown permission/);
});
