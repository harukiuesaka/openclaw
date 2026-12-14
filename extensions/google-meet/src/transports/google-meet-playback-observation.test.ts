import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";
import { meetStatusScript } from "./google-meet-page-scripts.js";
import { GOOGLE_MEET_PLATFORM_ADAPTER } from "./google-meet-platform-adapter.js";

it("reloads an unobserved pre-join document at most once", async () => {
  const source = meetStatusScript({
    allowMicrophone: true,
    autoJoin: true,
    captionSessionId: "session-1",
    captureCaptions: false,
    guestName: "OpenClaw Agent",
  });
  const stored = new Map<string, string>();
  const reload = vi.fn();
  const timers: (() => void)[] = [];
  const scope = {
    window: {},
    document: { querySelectorAll: () => [{ getAttribute: () => "Join now" }] },
    location: { href: "https://meet.google.com/abc-defg-hij", hostname: "meet.google.com", reload },
    sessionStorage: {
      getItem: (key: string) => stored.get(key),
      setItem: (key: string, value: string) => stored.set(key, value),
    },
    setTimeout: (callback: () => void) => timers.push(callback),
  };
  const first = JSON.parse(String(await runInNewContext(`(${source})()`, scope)));
  expect(first.inCall).toBe(false);
  expect(first.manualAction).toBeUndefined();
  expect(timers).toHaveLength(1);
  for (const callback of timers) {
    callback();
  }
  expect(reload).toHaveBeenCalledOnce();
  const second = JSON.parse(String(await runInNewContext(`(${source})()`, scope)));
  expect(second.manualAction.reason).toBe("meet-playback-observer-required");
  expect(timers).toHaveLength(1);
});

it.each([
  ["accounts.google.com", "Choose an account", true],
  ["accounts.google.com", "Choose an account", false],
  ["meet.google.com", "Sign in to join", true],
  ["meet.google.com", "Sign in to join", false],
] as const)("preserves Google login on %s (%s, autoJoin=%s)", async (host, pageText, autoJoin) => {
  const source = meetStatusScript({
    allowMicrophone: true,
    autoJoin,
    captionSessionId: "session-1",
    captureCaptions: false,
    guestName: "OpenClaw Agent",
  });
  const setTimeout = vi.fn();
  const setItem = vi.fn();
  const result = JSON.parse(
    String(
      await runInNewContext(`(${source})()`, {
        window: {},
        document: {
          body: { textContent: pageText },
          querySelector: () => null,
          querySelectorAll: () => [],
        },
        location: { href: `https://${host}/`, hostname: host },
        sessionStorage: { getItem: () => null, setItem },
        setTimeout,
      }),
    ),
  );
  expect(result).toMatchObject({
    inCall: false,
    clickedJoin: false,
    manualAction: { reason: "google-login-required" },
  });
  expect(setTimeout).not.toHaveBeenCalled();
  expect(setItem).not.toHaveBeenCalled();
});

it.each([
  ["https://workspace.google.com/products/meet?hl=en", "browser-control-unavailable"],
  ["https://workspace.google.com/products/meet/?hl=en", "browser-control-unavailable"],
  ["https://accounts.google.com/signin", "google-login-required"],
  ["https://workspace.google.com/products/drive", undefined],
  ["https://meet.google.com/meet/abc-defg-hij?hl=en", undefined],
] as const)("classifies the page URL for status: %s", async (href, expectedReason) => {
  const source = meetStatusScript({
    allowMicrophone: true,
    autoJoin: false,
    captureCaptions: false,
    guestName: "OpenClaw Agent",
    readOnly: true,
  });
  const location = new URL(href);
  const result = JSON.parse(
    String(
      await runInNewContext(`(${source})()`, {
        window: {},
        document: {
          body: { textContent: "" },
          title: "Google Meet",
          querySelector: () => null,
          querySelectorAll: () => [],
        },
        location,
        sessionStorage: { getItem: () => null, setItem: () => {} },
        setTimeout: () => {},
      }),
    ),
  );

  const browser = GOOGLE_MEET_PLATFORM_ADAPTER.browser;
  const parsed = browser.parseStatus({ result: JSON.stringify(result) });
  if (!parsed) {
    throw new Error("Expected the Google Meet status to parse.");
  }
  expect(parsed.manualAction?.reason).toBe(expectedReason);
  expect(browser.classifyManualAction(parsed)?.reason).toBe(expectedReason);
});
