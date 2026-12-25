import { afterEach, describe, expect, it, vi } from "vitest";
import { s3ObjectStorage } from "./s3.ts";

/**
 * #2257: the key of the application may be refused a deletion, and a store may answer that with 404 (not verified on
 * OCI), the status `delete` reads as «already gone». So a 404 is believed only when a listing does not show the key.
 */
const KEY = "spaces/a1/files/f1";

function store(answer: { delete: number; list?: number; keys?: readonly string[]; truncated?: boolean }) {
  const calls: { method: string; prefix: string | null }[] = [];
  vi.stubGlobal("fetch", async (request: Request) => {
    calls.push({ method: request.method, prefix: new URL(request.url).searchParams.get("prefix") });
    if (request.method === "DELETE") return new Response(null, { status: answer.delete });
    const keys = (answer.keys ?? []).map((k) => `<Contents><Key>${k}</Key></Contents>`).join("");
    const xml = `<ListBucketResult><IsTruncated>${answer.truncated ?? false}</IsTruncated>${keys}</ListBucketResult>`;
    return new Response(xml, { status: answer.list ?? 200 });
  });
  const objects = s3ObjectStorage({
    endpoint: "http://127.0.0.1:8333",
    region: "eu-madrid-3",
    bucket: "files",
    accessKeyId: "synthetic-access",
    secretAccessKey: "synthetic-secret",
  });
  return { objects, calls };
}

const refused = { kind: "rejected", operation: "delete" };

afterEach(() => vi.unstubAllGlobals());

describe("s3 delete", () => {
  it("fails on a 404 while the object is still listed", async () => {
    const { objects, calls } = store({ delete: 404, keys: [KEY] });
    await expect(objects.delete(KEY)).rejects.toMatchObject(refused);
    expect(calls).toEqual([
      { method: "DELETE", prefix: null },
      { method: "GET", prefix: KEY },
    ]);
  });

  it("finds the exact key on the first page of a longer listing", async () => {
    // A listing is in key order, so the key itself comes before every key that starts with it.
    const { objects } = store({ delete: 404, keys: [KEY, `${KEY}0`], truncated: true });
    await expect(objects.delete(KEY)).rejects.toMatchObject(refused);
  });

  it("succeeds on a 404 when the object is not there, also a second time", async () => {
    const { objects } = store({ delete: 404 });
    await expect(objects.delete(KEY)).resolves.toBeUndefined();
    await expect(objects.delete(KEY)).resolves.toBeUndefined();
  });

  it("does not take a neighbouring key with the same start for the object", async () => {
    const { objects } = store({ delete: 404, keys: [`${KEY}0`, `${KEY}/part`], truncated: true });
    await expect(objects.delete(KEY)).resolves.toBeUndefined();
  });

  it.each([403, 404, 500])("fails on a 404 when the listing answers %i", async (list) => {
    const { objects } = store({ delete: 404, list });
    await expect(objects.delete(KEY)).rejects.toMatchObject({ operation: "list" });
  });

  it.each([200, 204])("sends one request when the deletion answers %i", async (status) => {
    const { objects, calls } = store({ delete: status });
    await objects.delete(KEY);
    expect(calls).toHaveLength(1);
  });

  it("fails on another refusal without a listing", async () => {
    const { objects, calls } = store({ delete: 403 });
    await expect(objects.delete(KEY)).rejects.toMatchObject(refused);
    expect(calls).toHaveLength(1);
  });
});
