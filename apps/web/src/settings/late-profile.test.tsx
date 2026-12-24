import { StrictMode, useContext } from "react";
import { render, screen } from "@testing-library/react";
import { AuthApiProvider } from "../auth/api.ts";
import { fakeApi, type Reply } from "../auth/testing.tsx";
import { ProfileContext } from "./api.ts";
import { ProfileProvider } from "./ProfileProvider.tsx";

const PROFILE: Reply = {
  status: 200,
  body: { name: "Олена", email: "a@example.com", format: "uk-UA", timeZone: "Europe/Kyiv" },
};

function Name() {
  const load = useContext(ProfileContext)!.load;
  return <p>{load.state === "ready" ? load.profile.name : load.state}</p>;
}

/** `GET /v1/profile` answers only when the test releases it. */
function heldProfile() {
  const held: ((r: Reply) => void)[] = [];
  const { client } = fakeApi({
    "GET /v1/profile": () => new Promise<Reply>((resolve) => held.push(resolve)),
  });
  const tree = (
    <AuthApiProvider value={client}>
      <ProfileProvider>
        <Name />
      </ProfileProvider>
    </AuthApiProvider>
  );
  return { held, tree };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 20));

describe("a late answer of GET /v1/profile", () => {
  it("ACC-04@poc AC3: after the provider is gone it reaches nothing", async () => {
    const { held, tree } = heldProfile();
    const view = render(tree);
    await vi.waitFor(() => expect(held).toHaveLength(1));
    view.unmount();

    // React reads `window.event` on every state update; after jsdom's teardown that read throws.
    const original = Object.getOwnPropertyDescriptor(window, "event");
    const touched = vi.fn(() => undefined);
    Object.defineProperty(window, "event", { configurable: true, get: touched });
    try {
      held[0]!(PROFILE);
      await flush();
      expect(touched).not.toHaveBeenCalled();
    } finally {
      if (original) Object.defineProperty(window, "event", original);
      else Reflect.deleteProperty(window, "event");
    }
  });

  it("ACC-04@poc AC3: a remount during a held read shares that one read and shows its answer", async () => {
    const { held, tree } = heldProfile();
    // StrictMode mounts, cleans up and mounts again with the same refs.
    render(<StrictMode>{tree}</StrictMode>);
    await vi.waitFor(() => expect(held).toHaveLength(1));
    held[0]!(PROFILE);
    expect(await screen.findByText("Олена")).toBeTruthy();
    expect(held).toHaveLength(1);
  });
});
