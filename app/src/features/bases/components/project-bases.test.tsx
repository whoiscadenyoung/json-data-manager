// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("#/env", () => ({
  env: { VITE_SUPABASE_ANON_KEY: "test-anon-key", VITE_SUPABASE_URL: "http://127.0.0.1:54321" },
}));

vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-router")>();
  return {
    ...actual,
    Link: (props: { children?: ReactNode; className?: string; to?: string }) =>
      createElement("a", { className: props.className, "data-to": props.to }, props.children),
    useNavigate: () => vi.fn<() => Promise<void>>(),
  };
});

vi.mock("@/lib/store/bases", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/store/bases")>();
  return {
    ...actual,
    listForProjectQueryOptions: () => ({
      queryFn: () => [
        { description: "Vehicles", icon: null, id: "b1", name: "CAV", projectId: "p1" },
      ],
      queryKey: ["bases", "list"],
    }),
  };
});

import { ProjectBases } from "./project-bases";

afterEach(() => {
  cleanup();
});

function renderBases(canCreate: boolean, startNew = false) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    createElement(
      QueryClientProvider,
      { client },
      createElement(ProjectBases, {
        canCreate,
        onStartNewHandled: () => {},
        projectId: "p1",
        startNew,
      }),
    ),
  );
}

describe("ProjectBases — creating a base is a project manager/owner action", () => {
  it("lists the project's bases for everyone", async () => {
    renderBases(false);
    expect(await screen.findByText("CAV")).toBeTruthy();
    expect(screen.getByText("Vehicles")).toBeTruthy();
  });

  it("disables New base without project content rights", () => {
    renderBases(false);
    const button = screen.getByRole("button", { name: /New base/ });
    expect(button.hasAttribute("disabled")).toBe(true);
    expect(button.getAttribute("title")).toMatch(/managers and owners/);
  });

  it("opens the New base dialog on arrival (?new) only for managers and owners", () => {
    renderBases(true, true);
    expect(screen.getByRole("dialog", { name: "New base" })).toBeTruthy();
    cleanup();
    renderBases(false, true);
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
