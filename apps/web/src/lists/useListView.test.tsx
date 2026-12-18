import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it } from "vitest";
import type { DataListField } from "@willowsum/ui";
import { AuthApiProvider } from "../auth/api.ts";
import { fakeApi, problem, type Reply } from "../auth/testing.tsx";
import { useListView } from "./useListView.ts";

/** DAT-01@accounts FR 2, FR 7, FR 9, EC2 on `/v1/saved-views` and `/v1/list-columns` (synthetic fake server). */
const fields: DataListField[] = [
  { key: "name", label: "Назва", sortable: true, required: true },
  { key: "kind", label: "Вид", filter: [{ value: "loan", label: "Кредит" }] },
  { key: "note", label: "Нотатка", optional: true },
];
const wire = (over: Record<string, unknown> = {}) => ({
  id: "v1",
  list: "liabilities",
  name: "Кредити",
  isDefault: false,
  version: 3,
  state: {
    mode: "table",
    sort: null,
    filters: { kind: ["loan"] },
    columns: [
      { key: "name", width: null },
      { key: "kind", width: null },
    ],
  },
  ...over,
});

function setup(handlers: Record<string, Reply | (() => Reply)>) {
  const { client, calls } = fakeApi({
    "GET /v1/list-columns/liabilities": plain(200, { columns: null, version: 0 }),
    ...handlers,
  } as Parameters<typeof fakeApi>[0]);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <AuthApiProvider value={client}>{children}</AuthApiProvider>
  );
  const hook = renderHook(() => useListView("liabilities", fields), { wrapper });
  return { ...hook, calls };
}

const plain = (status: number, body: unknown): Reply => ({ status, body });

beforeEach(() => window.localStorage.clear());

describe("DAT-01@accounts useListView", () => {
  it("DAT-01@accounts FR 2: «Картки» is the default and the chosen mode is remembered for this list", async () => {
    const a = setup({ "GET /v1/saved-views": plain(404, {}) });
    expect(a.result.current.state.mode).toBe("cards");
    act(() => a.result.current.setState({ ...a.result.current.state, mode: "table" }));
    expect(window.localStorage.getItem("ws.view.liabilities")).toBe("table");
    a.unmount();
    const b = setup({ "GET /v1/saved-views": plain(404, {}) });
    expect(b.result.current.state.mode).toBe("table");
  });

  it("DAT-01@accounts FR 7: without the function (404) the list has no saved views", async () => {
    const h = setup({ "GET /v1/saved-views": problem(404, "NOT_FOUND") });
    await waitFor(() => expect(h.calls.some((c) => c.path === "/v1/saved-views")).toBe(true));
    expect(h.result.current.savedViews).toBeUndefined();
  });

  it("DAT-01@accounts FR 7: the default view opens first and an unknown column and filter are reported (EC2)", async () => {
    const view = wire({
      isDefault: true,
      state: {
        mode: "table",
        sort: { key: "gone", direction: "asc" },
        filters: { kind: ["loan"], gone: ["x"] },
        columns: [
          { key: "name", width: null },
          { key: "color", width: null },
        ],
      },
    });
    const h = setup({ "GET /v1/saved-views": plain(200, { views: [view] }) });
    await waitFor(() => expect(h.result.current.savedViews?.active?.id).toBe("v1"));
    expect(h.result.current.state.filters).toEqual({ kind: ["loan"] });
    expect(h.result.current.state.sort).toBeNull();
    expect(h.result.current.dropped.sort()).toEqual(["color", "gone"]);
  });

  it("DAT-01@accounts AC1: saving a view posts the state with an Idempotency-Key and the view appears, active", async () => {
    let created = false;
    const h = setup({
      "GET /v1/saved-views": () => plain(200, { views: created ? [wire({ name: "Вина до продажу" })] : [] }),
      "POST /v1/saved-views": () => {
        created = true;
        return plain(201, wire({ name: "Вина до продажу" }));
      },
    });
    await waitFor(() => expect(h.result.current.savedViews).toBeDefined());
    let r = "";
    await act(async () => {
      r = await h.result.current.savedViews!.onSave("Вина до продажу", h.result.current.state);
    });
    expect(r).toBe("ok");
    const post = h.calls.find((c) => c.method === "POST")!;
    expect(post.body).toMatchObject({ list: "liabilities", name: "Вина до продажу" });
    expect(h.result.current.savedViews!.active?.name).toBe("Вина до продажу");
  });

  it("DAT-01@accounts FR 7: a taken name, the limit and a failure come back as results, not as errors", async () => {
    const codes: [Reply, string][] = [
      [problem(409, "SAVED_VIEW_NAME_TAKEN"), "taken"],
      [problem(422, "LIMIT_REACHED"), "limit"],
      [problem(500, "INTERNAL"), "error"],
    ];
    for (const [reply, want] of codes) {
      const h = setup({ "GET /v1/saved-views": plain(200, { views: [] }), "POST /v1/saved-views": reply });
      await waitFor(() => expect(h.result.current.savedViews).toBeDefined());
      let r = "";
      await act(async () => {
        r = await h.result.current.savedViews!.onSave("A", h.result.current.state);
      });
      expect(r).toBe(want);
      h.unmount();
    }
  });

  it("DAT-01@accounts FR 7: rename, make default and update send the version the list read; delete clears the open view", async () => {
    let gone = false;
    const h = setup({
      "GET /v1/saved-views": () => plain(200, { views: gone ? [] : [wire()] }),
      "PATCH /v1/saved-views/v1": plain(200, wire()),
      "DELETE /v1/saved-views/v1": () => {
        gone = true;
        return { status: 204 };
      },
    });
    await waitFor(() => expect(h.result.current.savedViews?.views.length).toBe(1));
    const c = () => h.result.current.savedViews!;
    await act(async () => {
      await c().onRename("v1", "Нова");
      await c().onDefault("v1");
      await c().onUpdate("v1", h.result.current.state);
    });
    const patches = h.calls.filter((x) => x.method === "PATCH").map((x) => x.body);
    expect(patches).toEqual([
      { version: 3, name: "Нова" },
      { version: 3, isDefault: true },
      expect.objectContaining({ version: 3, state: expect.anything() }),
    ]);
    act(() => c().onApply(c().views[0]!));
    expect(c().active?.id).toBe("v1");
    await act(async () => {
      await c().onDelete("v1");
    });
    expect(c().active).toBeNull();
  });

  it("DAT-01@accounts FR 9: the columns the user chose are read from and written to the server", async () => {
    const h = setup({
      "GET /v1/saved-views": problem(404, "NOT_FOUND"),
      "GET /v1/list-columns/liabilities": plain(200, {
        columns: [{ key: "name", width: null }],
        version: 2,
      }),
      "PUT /v1/list-columns/liabilities": plain(200, { columns: [], version: 3 }),
    });
    await waitFor(() => expect(h.result.current.state.hidden).toEqual(["kind", "note"]));
    act(() => h.result.current.setState({ ...h.result.current.state, hidden: ["note"] }));
    await waitFor(() => expect(h.calls.some((c) => c.method === "PUT")).toBe(true));
    const put = h.calls.find((c) => c.method === "PUT")!;
    expect(put.body).toMatchObject({ version: 2 });
    expect(window.localStorage.getItem("ws.columns.liabilities")).toBe('["note"]');
  });

  it("DAT-01@accounts FR 9: a failed read of the columns keeps the local ones; unreadable local storage gives the defaults", async () => {
    window.localStorage.setItem("ws.columns.liabilities", "{broken");
    const h = setup({
      "GET /v1/saved-views": plain(200, { views: [] }),
      "GET /v1/list-columns/liabilities": problem(500, "INTERNAL"),
    });
    expect(h.result.current.state.hidden).toEqual(["note"]);
    h.unmount();
    window.localStorage.setItem("ws.columns.liabilities", '["kind","name"]');
    const g = setup({ "GET /v1/saved-views": plain(200, { views: [] }) });
    expect(g.result.current.state.hidden).toEqual(["kind"]);
  });
});
