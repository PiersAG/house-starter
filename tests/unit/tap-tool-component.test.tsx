// Tap to change (app-business-core issue 418): the tool on a page — choosing parts,
// editing their text in place, putting everything back, and handing the words
// to the factory's "Type a change" box (or copying them).

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import TapTool from "@/components/tap-tool/TapTool";
import { RETURN_STORE } from "@/lib/tap-tool";

const FACTORY = "https://factory.example.com/iterate?app=k9coach";

function page() {
  const host = document.createElement("main");
  host.innerHTML = `<h1>Welcome</h1><button id="book">Book a session</button><p id="para">Hello <strong>there</strong></p>`;
  document.body.appendChild(host);
  return host;
}

beforeEach(() => {
  window.sessionStorage.clear();
  window.history.replaceState(null, "", "/dashboard");
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("the tap tool on a page", () => {
  it("starts closed, and a tap on the page then does what it always does", () => {
    const host = page();
    const used = vi.fn();
    host.querySelector("#book")!.addEventListener("click", used);
    render(<TapTool />);
    expect(screen.getByRole("button", { name: "Tap to change" })).toBeTruthy();
    fireEvent.click(host.querySelector("#book")!);
    expect(used).toHaveBeenCalledTimes(1);
    expect(host.querySelector("[data-tap-picked]")).toBeNull();
  });

  it("while open, a tap chooses a part instead of using it, and a second tap drops it", () => {
    const host = page();
    const used = vi.fn();
    const button = host.querySelector("#book")!;
    button.addEventListener("click", used);
    render(<TapTool />);
    fireEvent.click(screen.getByRole("button", { name: "Tap to change" }));
    fireEvent.click(button);
    expect(used).not.toHaveBeenCalled();
    expect(button.hasAttribute("data-tap-picked")).toBe(true);
    expect(screen.getByRole("list", { name: "Parts chosen" }).textContent).toContain("the button “Book a session”");
    fireEvent.click(button);
    expect(button.hasAttribute("data-tap-picked")).toBe(false);
    expect(screen.getByText("Nothing chosen yet.")).toBeTruthy();
  });

  it("offers a text edit only for a part made of words alone", () => {
    const host = page();
    render(<TapTool />);
    fireEvent.click(screen.getByRole("button", { name: "Tap to change" }));
    fireEvent.click(host.querySelector("#para")!);
    expect(screen.queryByRole("button", { name: "Edit text" })).toBeNull();
    fireEvent.click(host.querySelector("h1")!);
    expect(screen.getAllByRole("button", { name: "Edit text" })).toHaveLength(1);
  });

  it("edits text in place, describes the edit, and puts the words back on close", () => {
    const host = page();
    const heading = host.querySelector("h1")!;
    render(<TapTool />);
    fireEvent.click(screen.getByRole("button", { name: "Tap to change" }));
    fireEvent.click(heading);
    fireEvent.click(screen.getByRole("button", { name: "Edit text" }));
    expect(heading.getAttribute("contenteditable")).toBe("true");
    // A tap inside the part being edited is left alone (placing the cursor).
    fireEvent.click(heading);
    expect(heading.hasAttribute("data-tap-picked")).toBe(true);
    (heading.firstChild as Text).data = "Welcome back";
    fireEvent.click(screen.getByRole("button", { name: "Done editing" }));
    expect(heading.hasAttribute("contenteditable")).toBe(false);
    expect(screen.getByText("New text: “Welcome back”")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Close the tap tool" }));
    expect(heading.textContent).toBe("Welcome");
    expect(heading.hasAttribute("data-tap-picked")).toBe(false);
  });

  it("opens the factory's change box with the words filled in, from the address the link carried", async () => {
    window.history.replaceState(null, "", `/dashboard#iterate=${encodeURIComponent(FACTORY)}`);
    const host = page();
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    render(<TapTool />);
    // Remembered for the tab, so moving to another page in the app keeps it.
    expect(window.sessionStorage.getItem(RETURN_STORE)).toBe(FACTORY);
    window.history.replaceState(null, "", "/dashboard/settings");
    fireEvent.click(screen.getByRole("button", { name: "Tap to change" }));
    const send = screen.getByRole("button", { name: "Send to the factory" }) as HTMLButtonElement;
    fireEvent.click(host.querySelector("#book")!);
    expect(send.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("What should change?"), { target: { value: "make it stand out" } });
    await act(async () => {
      fireEvent.click(send);
    });
    expect(open).toHaveBeenCalledTimes(1);
    const [address, target, features] = open.mock.calls[0];
    const url = new URL(String(address));
    expect(url.origin + url.pathname).toBe("https://factory.example.com/iterate");
    expect(url.searchParams.get("app")).toBe("k9coach");
    expect(url.searchParams.get("change")).toBe(
      "On the page /dashboard/settings:\n- the button “Book a session”\nmake it stand out",
    );
    expect(target).toBe("_blank");
    expect(features).toContain("noopener");
  });

  it("never opens an address that is not a factory Iterate page", async () => {
    window.history.replaceState(null, "", `/#iterate=${encodeURIComponent("https://evil.example.com/collect?app=x")}`);
    const host = page();
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    render(<TapTool />);
    fireEvent.click(screen.getByRole("button", { name: "Tap to change" }));
    fireEvent.click(host.querySelector("#book")!);
    fireEvent.change(screen.getByLabelText("What should change?"), { target: { value: "bigger please" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Send to the factory" }));
    });
    expect(open).not.toHaveBeenCalled();
    expect(writeText).toHaveBeenCalledWith("On the page /:\n- the button “Book a session”\nbigger please");
    expect(screen.getByRole("status").textContent).toContain("Copied");
  });

  it("shows the words to copy by hand when copying is refused", async () => {
    const host = page();
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: vi.fn().mockRejectedValue(new Error("denied")) },
      configurable: true,
    });
    render(<TapTool />);
    fireEvent.click(screen.getByRole("button", { name: "Tap to change" }));
    fireEvent.click(host.querySelector("#book")!);
    fireEvent.change(screen.getByLabelText("What should change?"), { target: { value: "bigger please" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Send to the factory" }));
    });
    expect((screen.getByLabelText("Your change, to copy") as HTMLTextAreaElement).value).toContain("bigger please");
  });
});
