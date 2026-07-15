import { describe, expect, it } from "vitest";
import { toDot, toMermaid } from "../src/lib/exportGenerators";

// Regression coverage for the DOT/Mermaid diagram-source exports on the
// architecture map. Both generators must render the same grounded
// node/edge data the JSON/CSV/MD exports already use — no invented
// relationships, no silently dropped nodes — and must not break diagram
// syntax when a component name contains characters diagram formats treat
// specially (quotes, brackets, pipes, backslashes).

describe("toDot", () => {
  it("renders every node and edge with escaped labels", () => {
    const dot = toDot({
      title: 'My "Project"',
      nodes: [
        { id: "a", label: 'Auth "Service"', group: "backend" },
        { id: "b", label: "Frontend UI", group: "frontend" },
      ],
      edges: [{ from: "a", to: "b", label: "shared.ts" }],
    });

    expect(dot).toContain("digraph");
    expect(dot).toContain('Auth \\"Service\\"');
    expect(dot).toContain('"a" -> "b"');
    expect(dot).toContain('label="shared.ts"');
  });

  it("renders nodes with no edges without throwing", () => {
    const dot = toDot({ title: "Empty", nodes: [{ id: "x", label: "Solo" }], edges: [] });
    expect(dot).toContain('"x" [label="Solo"]');
  });
});

describe("toMermaid", () => {
  it("renders every node and edge, sanitizing characters that would break flowchart syntax", () => {
    const mermaid = toMermaid({
      title: "My Project",
      nodes: [
        { id: "a-1", label: 'Queue [Events]|"weird"', group: "backend" },
        { id: "b_2", label: "Frontend UI", group: "frontend" },
      ],
      edges: [{ from: "a-1", to: "b_2", label: "shared.ts" }],
    });

    expect(mermaid).toContain("flowchart LR");
    expect(mermaid).not.toMatch(/\["[^"]*[[\]|"][^"]*"\]/); // no unescaped bracket/pipe/quote inside a node label
    expect(mermaid).toContain("n_a_1");
    expect(mermaid).toContain("n_b_2");
    expect(mermaid).toContain("shared.ts");
  });

  it("renders an edge with no shared-file label using a plain connector", () => {
    const mermaid = toMermaid({
      title: "t",
      nodes: [
        { id: "a", label: "A" },
        { id: "b", label: "B" },
      ],
      edges: [{ from: "a", to: "b" }],
    });
    expect(mermaid).toContain("n_a --- n_b");
  });
});
