import "@testing-library/jest-dom/vitest";

import type { PumpChangesView } from "@naensom/shared/schemas/pump";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "@/lib/i18n/Provider";
import { getMessages } from "@/lib/i18n/messages";
import type { AppLocale } from "@/lib/i18n/routing";

import { PumpChangesCard } from "./PumpChangesCard";

const NOW = new Date("2026-11-14T12:00:00.000Z");
const VIEW: PumpChangesView = {
  cartridge: {
    lastAt: "2026-11-12T13:00:00.000Z",
    dueAt: "2026-11-15T13:00:00.000Z",
    days: 3,
  },
  cannula: {
    lastAt: "2026-11-11T09:00:00.000Z",
    dueAt: "2026-11-14T09:00:00.000Z",
    days: 3,
  },
  sensor: {
    lastAt: "2026-11-08T10:00:00.000Z",
    dueAt: "2026-11-18T10:00:00.000Z",
    days: 10,
    graceHours: 12,
    endsAt: "2026-11-18T22:00:00.000Z",
  },
  configured: true,
};
/** The sensor as it is `hours` after its ten days were over, with the grace period given. */
const sensorPast = (hours: number, graceHours: number): PumpChangesView => {
  const dueAt = new Date(NOW.getTime() - hours * 3_600_000);
  return {
    ...VIEW,
    sensor: {
      lastAt: new Date(dueAt.getTime() - 10 * 86_400_000).toISOString(),
      dueAt: dueAt.toISOString(),
      days: 10,
      graceHours,
      ...(graceHours > 0
        ? { endsAt: new Date(dueAt.getTime() + graceHours * 3_600_000).toISOString() }
        : {}),
    },
  };
};

afterEach(() => {
  cleanup();
});

function mount(
  props: { view?: PumpChangesView; locale?: AppLocale; save?: () => Promise<PumpChangesView> } = {},
) {
  const onSaved = vi.fn();
  const save = vi.fn(props.save ?? (() => Promise.resolve(VIEW)));
  const locale = props.locale ?? "da";
  render(
    <I18nProvider locale={locale} messages={getMessages(locale)}>
      <PumpChangesCard
        spaceId="s1"
        view={props.view ?? VIEW}
        now={NOW}
        timeZone="Europe/Copenhagen"
        locale={locale}
        onSaved={onSaved}
        save={save}
      />
    </I18nProvider>,
  );
  return { onSaved, save };
}

describe("PumpChangesCard", () => {
  it("says when each part is due in plain words", () => {
    mount();
    expect(screen.getByTestId("pump-change-cartridge")).toHaveTextContent(
      "ReservoirSkiftes om 1 dag",
    );
    expect(screen.getByTestId("pump-change-cannula")).toHaveTextContent(
      "IndstikSkulle skiftes for 3 timer siden",
    );
    expect(screen.getByTestId("pump-change-sensor")).toHaveTextContent("SensorSkiftes om 4 dage");
  });

  it("reads in English too", () => {
    mount({ locale: "en" });
    expect(screen.getByTestId("pump-change-cartridge")).toHaveTextContent(
      "ReservoirChange in 1 day",
    );
    expect(screen.getByTestId("pump-change-cannula")).toHaveTextContent("SiteWas due 3 hours ago");
  });

  it("says an expired sensor still works while its grace period runs, and when it stopped after", () => {
    mount({ view: sensorPast(1, 12) });
    const row = screen.getByTestId("pump-change-sensor");
    expect(row).toHaveTextContent("SensorUdløbet, stopper om 11 timer");
    cleanup();
    mount({ view: sensorPast(1, 12), locale: "en" });
    expect(screen.getByTestId("pump-change-sensor")).toHaveTextContent(
      "SensorExpired, stops in 11 hours",
    );
    cleanup();
    mount({ view: sensorPast(14, 12) });
    expect(screen.getByTestId("pump-change-sensor")).toHaveTextContent(
      "SensorStoppede for 2 timer siden",
    );
    cleanup();
    mount({ view: sensorPast(14, 12), locale: "en" });
    expect(screen.getByTestId("pump-change-sensor")).toHaveTextContent("SensorStopped 2 hours ago");
  });

  it("reads a sensor without a grace period as past due, like the other parts", () => {
    mount({ view: sensorPast(1, 0) });
    expect(screen.getByTestId("pump-change-sensor")).toHaveTextContent(
      "SensorSkulle skiftes for 1 time siden",
    );
  });

  it("shows how long the sensor works and lets the grace period be changed", async () => {
    const { save } = mount();
    fireEvent.click(within(screen.getByTestId("pump-change-sensor")).getByRole("button"));
    expect(screen.getByText(/^Næste gang .*18\. nov.* 11:00$/)).toBeInTheDocument();
    expect(screen.getByText(/^Virker til .*18\. nov.* 23:00$/)).toBeInTheDocument();
    const grace = screen.getByRole("combobox", { name: "Ekstra tid efter udløb" });
    expect(
      within(grace)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["Ingen", "12 timer"]);
    fireEvent.change(grace, { target: { value: "0" } });
    await waitFor(() => {
      expect(save).toHaveBeenCalledWith("s1", { sensorGraceHours: 0 });
    });
  });

  it("offers no grace period for the reservoir and the site", () => {
    mount();
    fireEvent.click(within(screen.getByTestId("pump-change-cannula")).getByRole("button"));
    expect(screen.queryByText("Ekstra tid efter udløb")).toBeNull();
  });

  it("shows the last change time when a part is tapped, and hides it again", () => {
    mount();
    const row = within(screen.getByTestId("pump-change-cartridge")).getByRole("button");
    expect(row).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(row);
    expect(row).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText(/^Sidst skiftet .*12\. nov.* 14:00$/)).toBeInTheDocument();
    expect(screen.getByText(/^Næste gang .*15\. nov.* 14:00$/)).toBeInTheDocument();
    fireEvent.click(row);
    expect(screen.queryByText(/^Sidst skiftet/)).toBeNull();
  });

  it("says so when the pump has not sent a change yet", () => {
    mount({ view: { ...VIEW, cannula: { days: 3 } } });
    expect(screen.getByTestId("pump-change-cannula")).toHaveTextContent(
      "Intet skift fra pumpen endnu",
    );
  });

  it("saves a new interval and hands back the fresh countdown", async () => {
    const { save, onSaved } = mount();
    fireEvent.click(within(screen.getByTestId("pump-change-cannula")).getByRole("button"));
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "2" } });
    await waitFor(() => {
      expect(onSaved).toHaveBeenCalledWith(VIEW);
    });
    expect(save).toHaveBeenCalledWith("s1", { cannulaDays: 2 });
  });

  it("says when a save did not go through", async () => {
    mount({ save: () => Promise.reject(new Error("x")) });
    fireEvent.click(within(screen.getByTestId("pump-change-cartridge")).getByRole("button"));
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "4" } });
    expect(await screen.findByRole("alert")).toHaveTextContent("Det blev ikke gemt. Prøv igen.");
  });
});
