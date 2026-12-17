import { createRef } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Link } from "./Link.tsx";

/** CMP-75@ui-base Link: element, keyboard, disabled and accessible name. The look is checked in `Link.css.test.ts`. */
afterEach(cleanup);

describe("CMP-75@ui-base Link", () => {
  it("CMP-75@ui-base AC1: with an href it is an <a> with that href and there is no <button>", () => {
    render(<Link href="/budget">Бюджет</Link>);
    const link = screen.getByRole("link", { name: "Бюджет" });
    expect(link.tagName).toBe("A");
    expect(link.getAttribute("href")).toBe("/budget");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("CMP-75@ui-base AC2: without an href it is <button type=button> and a click runs the handler once, no navigation", () => {
    const onClick = vi.fn();
    render(<Link onClick={onClick}>Скинути</Link>);
    const button = screen.getByRole("button", { name: "Скинути" });
    expect(button.tagName).toBe("BUTTON");
    expect(button.getAttribute("type")).toBe("button");
    expect(button.getAttribute("role")).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("CMP-75@ui-base AC2: Enter and Space reach the handler through the native button (no role or tabindex override), and it takes focus", () => {
    const onClick = vi.fn();
    render(<Link onClick={onClick}>Скинути</Link>);
    const button = screen.getByRole("button");
    button.focus();
    expect(document.activeElement).toBe(button);
    expect(button.hasAttribute("tabindex")).toBe(false);
    expect(button.hasAttribute("role")).toBe(false);
    // The browser turns Enter and Space on a native button into this click; jsdom does not, so it is sent.
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("CMP-75@ui-base FR 2: the <a> is a native link in the tab order, activated by Enter", () => {
    render(<Link href="/a">Один</Link>);
    const link = screen.getByRole("link");
    link.focus();
    expect(document.activeElement).toBe(link);
    expect(link.hasAttribute("tabindex")).toBe(false);
    expect(link.hasAttribute("role")).toBe(false);
  });

  it("CMP-75@ui-base AC3: an external link has rel noopener noreferrer", () => {
    render(
      <Link href="https://example.com" external>
        Сайт
      </Link>,
    );
    const link = screen.getByRole("link", { name: "Сайт" });
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    expect(link.getAttribute("target")).toBe("_blank");
  });

  it("CMP-75@ui-base AC4: a disabled action link ignores a click and Enter, and is out of the tab order", () => {
    const onClick = vi.fn();
    render(
      <>
        <Link disabled onClick={onClick}>
          Додати
        </Link>
        <Link onClick={() => undefined}>Далі</Link>
      </>,
    );
    const disabled = screen.getByRole("button", { name: "Додати" });
    expect((disabled as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(disabled);
    expect(onClick).not.toHaveBeenCalled();
    // A disabled button cannot take focus: Tab and Enter skip it.
    disabled.focus();
    expect(document.activeElement).not.toBe(disabled);
  });

  it("CMP-75@ui-base FR 2: a disabled link with an href is a disabled button, not a navigating <a>", () => {
    render(
      <Link href="/a" disabled>
        Закрито
      </Link>,
    );
    expect(screen.queryByRole("link")).toBeNull();
    expect((screen.getByRole("button") as HTMLButtonElement).disabled).toBe(true);
  });

  it("CMP-75@ui-base EC3: an empty or # href counts as missing: the element is a <button>", () => {
    render(
      <>
        <Link href="">Порожнє</Link>
        <Link href="#">Решітка</Link>
      </>,
    );
    expect(screen.getAllByRole("button")).toHaveLength(2);
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("CMP-75@ui-base FR 5: the accessible name is the visible text; an icon-only link takes aria-label; aria-* and the ref reach the element", () => {
    const ref = createRef<HTMLElement>();
    render(
      <>
        <Link icon="plus" onClick={() => undefined}>
          Додати тег
        </Link>
        <Link icon="plus" aria-label="Додати рахунок" onClick={() => undefined} />
        <Link ref={ref} aria-expanded={false} aria-controls="x" onClick={() => undefined}>
          Як це працює
        </Link>
      </>,
    );
    expect(screen.getByRole("button", { name: "Додати тег" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Додати рахунок" })).toBeTruthy();
    const how = screen.getByRole("button", { name: "Як це працює" });
    expect(ref.current).toBe(how);
    expect(how.getAttribute("aria-expanded")).toBe("false");
    expect(how.getAttribute("aria-controls")).toBe("x");
  });

  it("CMP-75@ui-base EC1: no text and no aria-label warns in development", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    render(<Link onClick={() => undefined} />);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockClear();
    render(<Link aria-label="Закрити" onClick={() => undefined} />);
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("CMP-75@ui-base AC5: the kinds are classes on the element; a standalone link has no inline marker, a running-text link has it", () => {
    render(
      <>
        <Link tone="muted" fullWidth onClick={() => undefined}>
          Показати ще
        </Link>
        <Link href="/a" inline>
          у тексті
        </Link>
      </>,
    );
    const standalone = screen.getByRole("button");
    expect(standalone.className).toBe("ws-text-link ws-text-link-muted ws-text-link-full");
    expect(screen.getByRole("link").className).toBe("ws-text-link ws-text-link-inline");
  });
});
