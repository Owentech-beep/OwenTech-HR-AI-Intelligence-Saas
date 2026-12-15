import "@testing-library/jest-dom/vitest";
import { afterEach, vi } from "vitest";
import { cleanup, configure } from "@testing-library/react";

// Lazily loaded pages can take over a second to import when the whole suite runs in parallel (the default
// findBy* wait is 1 s, which made "landing page with live pricing" flaky under load). Tests still finish
// as soon as the element appears; this only raises the ceiling.
configure({ asyncUtilTimeout: 5000 });

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/**
 * jsdom has no IntersectionObserver (Motion's whileInView and useInView use it). This stand-in reports every
 * observed element as visible right after it is observed, so scroll-reveal content renders in tests.
 */
class VisibleIntersectionObserver implements IntersectionObserver {
  readonly root = null;
  readonly rootMargin = "0px";
  readonly scrollMargin = "0px";
  readonly thresholds = [0];
  constructor(private readonly callback: IntersectionObserverCallback) {}
  observe(target: Element) {
    // Asynchronously, as browsers do: Motion's useInView({ once }) stops observing from inside the callback
    // and breaks if the callback runs during observe() itself.
    queueMicrotask(() => {
      const rect = target.getBoundingClientRect();
      this.callback(
        [
          {
            target,
            isIntersecting: true,
            intersectionRatio: 1,
            boundingClientRect: rect,
            intersectionRect: rect,
            rootBounds: null,
            time: 0,
          },
        ],
        this,
      );
    });
  }
  unobserve() {}
  disconnect() {}
  takeRecords(): IntersectionObserverEntry[] {
    return [];
  }
}
if (!("IntersectionObserver" in globalThis)) {
  globalThis.IntersectionObserver = VisibleIntersectionObserver;
}

// jsdom doesn't implement scrolling; the assistant thread scrolls to its newest message.
if (typeof Element.prototype.scrollIntoView !== "function") {
  Element.prototype.scrollIntoView = function scrollIntoView() {};
}
