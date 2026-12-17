import { render, screen } from "@testing-library/react";
import { LoadingState, LumaSpin } from "./LumaSpin";

describe("LoadingState", () => {
  it("announces its label as a status, with the spinner hidden from screen readers", () => {
    render(<LoadingState label="Loading documents…" />);
    const status = screen.getByRole("status");
    expect(status).toHaveTextContent("Loading documents…");
    expect(status.querySelector(".luma-spin")).toHaveAttribute("aria-hidden", "true");
  });

  it("uses a smaller spinner in compact panels", () => {
    render(<LoadingState label="Loading incidents…" size="compact" />);
    const spinner = screen.getByRole("status").querySelector<HTMLElement>(".luma-spin");
    expect(spinner?.style.width).toBe("30px");
  });
});

describe("LumaSpin", () => {
  it("draws two outlines and no text", () => {
    const { container } = render(<LumaSpin />);
    const spinner = container.querySelector(".luma-spin");
    expect(spinner?.children).toHaveLength(2);
    expect(spinner).toHaveTextContent("");
  });
});
