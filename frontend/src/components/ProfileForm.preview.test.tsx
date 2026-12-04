import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Profile } from "../lib/api";
import { ProfileForm } from "./ProfileForm";

function makeProfile(id: string): Profile {
  return {
    id,
    name: `Profile ${id}`,
    fingerprint_seed: 1,
    proxy: null,
    timezone: null,
    locale: null,
    screen_width: 1920,
    screen_height: 1080,
    gpu_family: "auto",
    humanize: false,
    human_preset: "default",
    geoip: true,
    clipboard_sync: true,
    auto_launch: false,
    color_scheme: null,
    launch_args: [],
    extension_paths: [],
    allow_3p_cookies: true,
    search_engine: "google",
    capture_preview: true,
    restore_session: true,
    transparent_proxy: false,
    portable_cookies: false,
    notes: null,
    tags: [],
    user_data_dir: `/data/profiles/${id}`,
    created_at: "",
    updated_at: "",
    status: "stopped",
  } as unknown as Profile;
}

function renderEditForm(id: string) {
  return render(
    <ProfileForm
      profile={makeProfile(id)}
      hostOs="linux"
      viewerMode="vnc"
      onSave={vi.fn()}
      onCancel={vi.fn()}
    />,
  );
}

function previewImage(): HTMLImageElement {
  return screen.getByAltText("Last browser preview") as HTMLImageElement;
}

describe("ProfileForm last preview", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("loads the screenshot of the selected profile with a cache-buster", () => {
    renderEditForm("p1");
    const img = previewImage();
    expect(img.src).toMatch(/\/api\/profiles\/p1\/screenshot\?t=\d+$/);
  });

  it("ignores a stale preview error that fires after switching to another profile", () => {
    const view = renderEditForm("p1");
    const firstImg = previewImage();
    expect(firstImg.src).toContain("/api/profiles/p1/screenshot");

    // Switch while p1's screenshot request is still in flight.
    act(() => {
      view.rerender(
        <ProfileForm
          profile={makeProfile("p2")}
          hostOs="linux"
          viewerMode="vnc"
          onSave={vi.fn()}
          onCancel={vi.fn()}
        />,
      );
    });

    // The new profile gets its own request and no error state.
    const secondImg = previewImage();
    expect(secondImg).not.toBe(firstImg);
    expect(secondImg.src).toContain("/api/profiles/p2/screenshot");

    // The old profile's request now fails — it must not hide p2's preview.
    act(() => {
      firstImg.dispatchEvent(new Event("error"));
    });
    expect(screen.queryByAltText("Last browser preview")).toBe(secondImg);
    expect(screen.queryByText("Last preview")).toBeTruthy();

    // And a late success event from the stale request must not touch state either.
    act(() => {
      firstImg.dispatchEvent(new Event("load"));
    });
    expect(screen.queryByAltText("Last browser preview")).toBe(secondImg);
  });

  it("keeps the current preview when switching rapidly between three profiles", () => {
    const view = renderEditForm("p1");
    const p1Img = previewImage();

    act(() => {
      view.rerender(
        <ProfileForm
          profile={makeProfile("p2")}
          hostOs="linux"
          viewerMode="vnc"
          onSave={vi.fn()}
          onCancel={vi.fn()}
        />,
      );
    });
    const p2Img = previewImage();
    expect(p2Img.src).toContain("/api/profiles/p2/screenshot");

    act(() => {
      view.rerender(
        <ProfileForm
          profile={makeProfile("p3")}
          hostOs="linux"
          viewerMode="vnc"
          onSave={vi.fn()}
          onCancel={vi.fn()}
        />,
      );
    });
    const p3Img = previewImage();
    expect(p3Img.src).toContain("/api/profiles/p3/screenshot");

    // Both superseded requests settle late, in either order.
    act(() => {
      p1Img.dispatchEvent(new Event("error"));
      p2Img.dispatchEvent(new Event("load"));
    });

    const stillP3 = screen.queryByAltText("Last browser preview");
    expect(stillP3).toBe(p3Img);
    expect((stillP3 as HTMLImageElement).src).toContain("/api/profiles/p3/screenshot");
  });

  it("resets the failed state and retries the preview after switching profiles", () => {
    const view = renderEditForm("p1");

    // p1 has no screenshot yet: the section collapses entirely.
    act(() => {
      previewImage().dispatchEvent(new Event("error"));
    });
    expect(screen.queryByAltText("Last browser preview")).toBeNull();

    // Switching away must attempt p2's preview instead of staying broken.
    act(() => {
      view.rerender(
        <ProfileForm
          profile={makeProfile("p2")}
          hostOs="linux"
          viewerMode="vnc"
          onSave={vi.fn()}
          onCancel={vi.fn()}
        />,
      );
    });
    const retried = previewImage();
    expect(retried.src).toContain("/api/profiles/p2/screenshot");
    expect(screen.getByText("Last preview")).toBeTruthy();

    // Only an error belonging to the CURRENT request hides the preview.
    act(() => {
      retried.dispatchEvent(new Event("error"));
    });
    expect(screen.queryByAltText("Last browser preview")).toBeNull();
  });
});
