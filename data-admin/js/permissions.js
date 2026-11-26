/* Minerva · roles and permissions
   The one place that says who can do what. The server routes, the pages and
   the tests all read this file; firestore.rules mirrors it (rules can't import
   code), and tests/firebase/rules.test.mjs checks the two agree.

   A person holds any number of roles; they get every permission of each.
   Holding no roles means a general member, who sees only their own records.
   Roles live in the Firebase Auth custom claim `roles` and only the server sets them. */
(function (root) {
  'use strict';

  const ROLES = [
    { id: 'executive',          label: 'Executive' },
    { id: 'analytics',          label: 'Analytics & Reporting' },
    { id: 'internal_relations', label: 'Internal Relations' },
    { id: 'finance',            label: 'Finance' },
    { id: 'committee_chair',    label: 'Committee Chair' },
  ];
  const ROLE_IDS = ROLES.map(r => r.id);

  // permission → roles that have it
  const PERMISSIONS = {
    viewDashboards:    ['executive', 'analytics', 'internal_relations', 'finance', 'committee_chair'], // chapter totals and leaderboards
    viewContacts:      ['executive', 'analytics', 'internal_relations'],   // member emails, phones, EIDs; the full directory
    dataOps:           ['internal_relations'],                             // roster sync and upload, attendance imports, review queue
    manageEvents:      ['executive', 'analytics', 'internal_relations'],   // create events and point categories
    decideCorrections: ['executive', 'analytics', 'internal_relations'],   // approve or reject members' correction requests
    viewFinance:       ['executive', 'finance'],                           // financial records (none stored yet)
    manageRoles:       ['executive'],                                      // give and remove roles; read the audit log
    eventInsights:     ['executive'],                                      // event pages: feedback uploads, turnout notes, attendee lists
    dockPoints:        ['executive', 'internal_relations'],                // dock points from members who signed up but didn't attend
    memberProfiles:    ['executive', 'internal_relations'],                // a member's portfolio: events, adjustments with reasons, performance
    viewReports:       ['executive', 'analytics', 'internal_relations'],   // monthly reports: view, generate, add notes
  };

  // Accounts from before roles existed carry `role: 'officer'`. They keep
  // everything they could do: Executive plus Internal Relations.
  const LEGACY_OFFICER = ['executive', 'internal_relations'];

  function normalizeRoles(list) {
    if (!Array.isArray(list)) return [];
    return ROLE_IDS.filter(id => list.includes(id));            // known roles only, fixed order, no repeats
  }

  // Roles from a decoded ID token or a user's custom claims.
  function rolesFromClaims(claims) {
    claims = claims || {};
    if (Array.isArray(claims.roles)) return normalizeRoles(claims.roles);
    return claims.role === 'officer' ? LEGACY_OFFICER.slice() : [];
  }

  // `who` is an actor ({ roles }), a claims object, or a plain list of role ids.
  function rolesOf(who) {
    if (Array.isArray(who)) return normalizeRoles(who);
    if (who && Array.isArray(who.roles)) return normalizeRoles(who.roles);
    return rolesFromClaims(who);
  }

  function can(who, permission) {
    const allowed = PERMISSIONS[permission];
    if (!allowed) throw new Error('Unknown permission: ' + permission);
    return rolesOf(who).some(r => allowed.includes(r));
  }

  const isStaff = who => rolesOf(who).length > 0;
  const label = id => (ROLES.find(r => r.id === id) || { label: id }).label;
  const describe = who => { const r = rolesOf(who); return r.length ? r.map(label).join(' · ') : 'Member'; };

  const api = { ROLES, ROLE_IDS, PERMISSIONS, LEGACY_OFFICER, normalizeRoles, rolesFromClaims, rolesOf, can, isStaff, label, describe };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.MinervaPermissions = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
