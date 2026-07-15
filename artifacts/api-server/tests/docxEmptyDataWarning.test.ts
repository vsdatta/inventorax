import { describe, expect, it } from "vitest";
import {
  db,
  researchContributionsTable,
  timelineEventsTable,
  sourceConflictsTable,
  publicationCandidatesTable,
  dissertationPlansTable,
  exportsTable,
} from "@workspace/db";
import { eq } from "drizzle-orm";
import { as } from "./helpers";
import app from "../src/app";

// Regression coverage for Task 68 ("Warn founders when a DOCX report type
// has no data yet"). timeline_report, conflict_report, contribution_report,
// publication_plan, and dissertation_plan used to silently produce a DOCX
// containing only a heading and an empty table when their backing table had
// no rows, with no indication to the founder. generateDocxReport now
// returns a `note` warning in that case, and both the generic export route
// (POST /api/exports) and the dedicated DOCX route (POST /api/exports/docx)
// persist it on the export row.
//
// This suite hits the real dev database (no per-test isolation -- see
// vitest.config.ts), so it checks the *actual* current row count for each
// table rather than assuming emptiness, and asserts the note is present iff
// the table is actually empty.

const REPORT_TABLE_MAP = [
  { reportType: "contribution_report", table: researchContributionsTable },
  { reportType: "timeline_report", table: timelineEventsTable },
  { reportType: "conflict_report", table: sourceConflictsTable },
  { reportType: "publication_plan", table: publicationCandidatesTable },
  { reportType: "dissertation_plan", table: dissertationPlansTable },
] as const;

describe("DOCX export: empty-data warning", () => {
  for (const { reportType, table } of REPORT_TABLE_MAP) {
    it(`${reportType} note reflects actual data state via POST /api/exports/docx`, async () => {
      const rows = await db.select().from(table);
      const isEmpty = rows.length === 0;

      const res = await as(app, "test_founder")
        .post("/api/exports/docx")
        .send({ reportType });

      expect(res.status).toBe(201);
      expect(res.body.status).toBe("completed");
      expect(typeof res.body.objectPath).toBe("string");

      if (isEmpty) {
        expect(typeof res.body.note).toBe("string");
        expect(res.body.note.length).toBeGreaterThan(0);
      } else {
        expect(res.body.note ?? null).toBeNull();
      }

      // The persisted row (not just the response) must carry the same note,
      // since founders read it from the exports table later.
      const [persisted] = await db
        .select()
        .from(exportsTable)
        .where(eq(exportsTable.id, res.body.id));
      expect(persisted.note ?? null).toBe(res.body.note ?? null);
    });
  }

  it("generic export route (POST /api/exports, scope=invention_registry) never sets a note for invention_disclosure, which is unaffected by this task", async () => {
    const res = await as(app, "test_founder")
      .post("/api/exports")
      .send({ exportType: "docx", scope: "invention_registry" });

    expect(res.status).toBe(201);
    expect(res.body.status).toBe("completed");
    expect(res.body.note ?? null).toBeNull();
  });
});
