// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ProjectRole } from "@/lib/store/project-members";

const mocks = vi.hoisted(() => ({
  activeTableId: "t-makers" as string | undefined,
  base: {
    createdAt: "2026-12-01T00:00:00Z",
    createdBy: "u-owner",
    description: "Connected vehicles",
    icon: "🚗",
    id: "b1",
    lifecycle: "draft",
    name: "CAV",
    projectId: "p1",
    updatedAt: "2026-12-01T00:00:00Z",
  } as Record<string, unknown> | null,
  baseMembers: [] as unknown[],
  projectMembers: [] as unknown[],
  role: "viewer" as string | null,
  tables: [] as unknown[],
}));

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
    useParams: () => ({ tableId: mocks.activeTableId }),
  };
});

vi.mock("sonner", () => ({
  toast: {
    error: vi.fn<(...args: unknown[]) => void>(),
    success: vi.fn<(...args: unknown[]) => void>(),
  },
}));

vi.mock("@/integrations/supabase/provider", () => ({
  useSession: () => ({ isLoading: false, session: { user: { id: "u-me" } } }),
}));

vi.mock("@/lib/store/bases", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/store/bases")>();
  return {
    ...actual,
    getQueryOptions: () => ({ queryFn: () => mocks.base, queryKey: ["bases", "get"] }),
    listMembersQueryOptions: () => ({
      queryFn: () => mocks.baseMembers,
      queryKey: ["bases", "members"],
    }),
    listTablesQueryOptions: () => ({ queryFn: () => mocks.tables, queryKey: ["bases", "tables"] }),
    myRoleQueryOptions: () => ({ queryFn: () => mocks.role, queryKey: ["bases", "myRole"] }),
  };
});

vi.mock("@/lib/store/project-members", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/store/project-members")>();
  return {
    ...actual,
    listMembersQueryOptions: () => ({
      queryFn: () => mocks.projectMembers,
      queryKey: ["project-members"],
    }),
  };
});

import { BaseShell } from "./base-shell";

function table(id: string, title: string, isJunction = false) {
  return {
    baseId: "b1",
    createdAt: "2026-12-01T00:00:00Z",
    description: null,
    entryCount: 0,
    id,
    isJunction,
    primaryFieldId: null,
    title,
  };
}

function member(userId: string, name: string, role: ProjectRole) {
  return { profile: { id: userId, image: null, name }, role, userId };
}

function renderShell() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <BaseShell baseId="b1" projectId="p1">
        <p>table body</p>
      </BaseShell>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  mocks.activeTableId = "t-makers";
  mocks.base = {
    createdAt: "2026-12-01T00:00:00Z",
    createdBy: "u-owner",
    description: "Connected vehicles",
    icon: "🚗",
    id: "b1",
    lifecycle: "draft",
    name: "CAV",
    projectId: "p1",
    updatedAt: "2026-12-01T00:00:00Z",
  };
  mocks.tables = [
    table("t-makers", "Manufacturers"),
    table("t-models", "Models"),
    table("t-fitments", "Fitments", true),
  ];
  mocks.projectMembers = [member("u-owner", "Olive", "owner"), member("u-me", "Me", "viewer")];
  mocks.baseMembers = [];
});

afterEach(() => {
  cleanup();
});

describe("BaseShell — schema actions follow the effective base role (§9)", () => {
  it.each<[ProjectRole, boolean]>([
    ["viewer", false],
    ["contributor", false],
    ["manager", true],
    ["owner", true],
  ])("%s: table menu and Add table shown = %s", async (role, schema) => {
    mocks.role = role;
    renderShell();
    expect(await screen.findByRole("heading", { name: "CAV" })).toBeTruthy();
    expect(screen.getByText("table body")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add table" }) !== null).toBe(schema);
    expect(screen.queryByRole("button", { name: "Table options for Manufacturers" }) !== null).toBe(
      schema,
    );
  });

  it("hides junction tables until 'Show hidden tables' is on", async () => {
    mocks.role = "viewer";
    renderShell();
    const tabs = await screen.findByRole("navigation", { name: "Tables" });
    expect(tabs.textContent).toContain("Manufacturers");
    expect(tabs.textContent).not.toContain("Fitments");
    fireEvent.click(screen.getByRole("button", { name: "Show hidden tables (1)" }));
    expect(tabs.textContent).toContain("Fitments");
    fireEvent.click(screen.getByRole("button", { name: "Hide junction tables" }));
    expect(tabs.textContent).not.toContain("Fitments");
  });

  it("keeps the tab of a junction table that is open", async () => {
    mocks.role = "viewer";
    mocks.activeTableId = "t-fitments";
    renderShell();
    const tabs = await screen.findByRole("navigation", { name: "Tables" });
    expect(tabs.textContent).toContain("Fitments");
  });

  it("answers 'Base not found' for a base of another project, or none", async () => {
    mocks.role = "owner";
    mocks.base = { ...mocks.base, projectId: "p-other" };
    renderShell();
    expect(await screen.findByText("Base not found")).toBeTruthy();
    cleanup();
    mocks.base = null;
    renderShell();
    expect(await screen.findByText("Base not found")).toBeTruthy();
  });
});

describe("Base settings — details for managers, members and deletion for owners", () => {
  async function openSettings(role: ProjectRole): Promise<void> {
    mocks.role = role;
    renderShell();
    fireEvent.click(await screen.findByRole("button", { name: /Base settings/ }));
    await screen.findByRole("dialog");
  }

  it("contributor: details read-only, no delete", async () => {
    await openSettings("contributor");
    expect(screen.getByLabelText(/^Name/).hasAttribute("disabled")).toBe(true);
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Delete base/ })).toBeNull();
  });

  it("manager: details editable, no delete", async () => {
    await openSettings("manager");
    expect(screen.getByLabelText(/^Name/).hasAttribute("disabled")).toBe(false);
    expect(screen.getByRole("button", { name: "Save" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Delete base/ })).toBeNull();
  });

  it("owner: details editable and the base can be deleted", async () => {
    await openSettings("owner");
    expect(screen.getByRole("button", { name: "Save" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Delete base/ })).toBeTruthy();
  });

  it.each<[ProjectRole, boolean]>([
    ["manager", false],
    ["owner", true],
  ])("members tab, %s: add form and base-role selects shown = %s", async (role, manage) => {
    mocks.baseMembers = [
      { ...member("u-carol", "Carol", "contributor"), addedBy: null, baseId: "b1", createdAt: "" },
    ];
    await openSettings(role);
    fireEvent.click(screen.getByRole("tab", { name: "Members" }));
    await waitFor(() => {
      expect(screen.getAllByTestId("base-access-row")).toHaveLength(3);
    });
    expect(screen.queryByLabelText("Add by email") !== null).toBe(manage);
    expect(screen.queryByRole("combobox", { name: "Base role for Carol" }) !== null).toBe(manage);
    // Carol has no project seat: her access is the base grant alone.
    expect(screen.getByText("Not a project member")).toBeTruthy();
  });
});
