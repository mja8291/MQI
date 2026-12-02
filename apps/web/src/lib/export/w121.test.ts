import { beforeEach, describe, expect, it, vi } from "vitest";

/** W121: a report's photos come from the server ten per call, three calls at a time, with a fallback. */
const calls: { action: string; ids: string[] }[] = [];
let failBatches = false;
vi.mock("@/lib/api", () => ({
  api: vi.fn(async (action: string, payload: { attachmentIds: string[] }) => {
    calls.push({ action, ids: payload.attachmentIds });
    if (failBatches) throw new Error("Unknown action");
    return {
      photos: payload.attachmentIds.map((id) => (id === "bad" ? { attachmentId: id, error: "NOT_FOUND" } : { attachmentId: id, mimeType: "image/jpeg", data: btoa(`jpeg:${id}`) })),
    };
  }),
}));
vi.mock("@/lib/offline/db", () => ({ getPhoto: vi.fn() }));

const { serverPhotoBatcher, SERVER_PHOTO_FETCHES } = await import("./report");

describe("W121 batched report photos", () => {
  beforeEach(() => {
    calls.length = 0;
    failBatches = false;
  });

  it("asks for 25 photos in three calls (10, 10, 5) and gives each its own bytes", async () => {
    const fallback = vi.fn(async () => null);
    const load = serverPhotoBatcher(fallback);
    const ids = Array.from({ length: 25 }, (_, i) => `p${i}`);
    const got = await Promise.all(ids.map(load));
    expect(calls.map((c) => c.ids.length)).toEqual([10, 10, 5]);
    expect(new TextDecoder().decode(got[7]!.bytes)).toBe("jpeg:p7");
    expect(fallback).not.toHaveBeenCalled();
    expect(SERVER_PHOTO_FETCHES).toBe(30);
  });

  it("a photo the batch could not give, and every photo after a failed batch, go one by one", async () => {
    const fallback = vi.fn(async (id: string) => ({ bytes: new TextEncoder().encode(`one:${id}`), mimeType: "image/jpeg" }));
    const load = serverPhotoBatcher(fallback);
    const [ok, bad] = await Promise.all([load("good"), load("bad")]);
    expect(new TextDecoder().decode(ok!.bytes)).toBe("jpeg:good");
    expect(new TextDecoder().decode(bad!.bytes)).toBe("one:bad");
    failBatches = true;
    const after = serverPhotoBatcher(fallback);
    await Promise.all(["x", "y"].map(after));
    expect(fallback).toHaveBeenCalledWith("x");
    expect(fallback).toHaveBeenCalledWith("y");
  });
});
