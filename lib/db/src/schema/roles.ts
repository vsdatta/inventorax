// Full InventoraX role taxonomy. FOUNDER retains final authority over the
// irreversible/high-stakes actions listed in ROLE_ONLY_FOUNDER_ACTIONS —
// every route that performs one of those actions must call
// requireRole(["FOUNDER"]) (see middlewares/requireRole.ts), never trust the
// client, and never allow ADMIN to silently stand in for FOUNDER.
export const ROLES = [
  "FOUNDER",
  "ADMIN",
  "RESEARCH_REVIEWER",
  "PATENT_REVIEWER",
  "ACADEMIC_REVIEWER",
  "CONTRIBUTOR",
  "VIEWER",
] as const;

export type Role = (typeof ROLES)[number];

// Actions that only FOUNDER may perform, regardless of ADMIN status. This is
// the authorization matrix referenced in the Phase 3 final report.
export const FOUNDER_ONLY_ACTIONS = [
  "invention.approve",
  "invention.merge",
  "source.canonical_override",
  "evidence.override",
  "conflict.resolve",
  "invention.locked_record_change",
  "invention.patent_label_change",
  "publication.approve",
  "dissertation.approve",
  "reconciliation.declare_corpus_count",
] as const;

// Coarse read/write tiers used by requireRole() for everything else.
// VIEWER: read-only. CONTRIBUTOR: can create candidates/evidence/sources but
// not review/approve. REVIEWER roles (RESEARCH/PATENT/ACADEMIC) can review
// within their domain (contributions, patent labels+prior-art notes,
// publication/dissertation plans respectively) but not perform
// FOUNDER_ONLY_ACTIONS. ADMIN can manage roles/users but still cannot
// perform FOUNDER_ONLY_ACTIONS.
export const WRITE_ROLES: Role[] = [
  "FOUNDER",
  "ADMIN",
  "RESEARCH_REVIEWER",
  "PATENT_REVIEWER",
  "ACADEMIC_REVIEWER",
  "CONTRIBUTOR",
];
