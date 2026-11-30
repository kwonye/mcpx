import { describe, expect, it } from "vitest";
import { buildSpec, draftFromSpec } from "../../src/renderer/lib/serverSpec";

describe("renderer HTTP endpoint validation", () => {
  it.each(["https://?", "http://#", "https://[::1/mcp", "https://example.invalid:99999/mcp"])("rejects malformed endpoint %s", (url) => {
    const built = buildSpec("fixture", draftFromSpec({ transport: "http", url }, []));
    expect(built.errors.url).toBe("Use a full http:// or https:// URL.");
  });

  it.each([
    "http://localhost:8080/mcp",
    "https://example.invalid/mcp",
    "HTTP://[::1]:8080/mcp",
    "https://Example.invalid:443/a%20b?item=A#section"
  ])("keeps accepted endpoint %s as entered apart from outer whitespace", (url) => {
    const built = buildSpec("fixture", draftFromSpec({ transport: "http", url: ` ${url} ` }, []));
    expect(built.errors).toEqual({});
    expect(built.spec).toEqual({ transport: "http", url });
  });
});
