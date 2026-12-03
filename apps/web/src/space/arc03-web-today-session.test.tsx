import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { AuthApiProvider } from "../auth/api.ts";
import { fakeApi, problem, resetAuthState } from "../auth/testing.tsx";
import { forgetSpace, useSpaceZone } from "./api.ts";

beforeEach(() => resetAuthState());

describe("ARC-03@PoC FR 7: the space's zone across sessions", () => {
  it("ARC-03@PoC FR 7: a failed `GET /v1/space` of the previous session is not shown after a new sign-in", async () => {
    const { client } = fakeApi({ "GET /v1/space": problem(500, "internal") });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <AuthApiProvider value={client}>{children}</AuthApiProvider>
    );
    const asking = renderHook(() => useSpaceZone(), { wrapper });
    await waitFor(() => expect(asking.result.current.kind).toBe("error"));
    asking.unmount();
    act(() => forgetSpace(client)); // what a sign-in does
    const reading = renderHook(() => useSpaceZone(false), { wrapper });
    expect(reading.result.current.kind).toBe("loading");
  });
});
