import { fireEvent, render, screen } from "@testing-library/react";
import { ThemeToggle } from "../components/ui/AppShell";
import { ThemeProvider } from "./ThemeProvider";
import { readSavedTheme } from "./theme";

describe("theme", () => {
  afterEach(() => {
    window.localStorage.clear();
    document.documentElement.classList.remove("dark");
  });

  it("defaults to light, switches to dark on <html> and remembers the choice", () => {
    render(
      <ThemeProvider>
        <ThemeToggle />
      </ThemeProvider>,
    );
    expect(document.documentElement).not.toHaveClass("dark");
    fireEvent.click(screen.getByRole("button", { name: "Switch to dark theme" }));
    expect(document.documentElement).toHaveClass("dark");
    expect(readSavedTheme()).toBe("dark");
    fireEvent.click(screen.getByRole("button", { name: "Switch to light theme" }));
    expect(document.documentElement).not.toHaveClass("dark");
    expect(readSavedTheme()).toBe("light");
  });

  it("falls back to light when storage holds something unexpected", () => {
    window.localStorage.setItem("owentech.theme", "purple");
    expect(readSavedTheme()).toBe("light");
  });
});
