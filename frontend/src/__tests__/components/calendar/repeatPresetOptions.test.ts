import { repeatPresetOptions } from "@/components/calendar/recurrenceUtils";

const frequency = (key: string, default_label: string, overrides = {}) => ({
  key, default_label, label: null, enabled: true, order: 0, ...overrides,
});

describe("repeatPresetOptions", () => {
  it("lists every preset with default labels when there is no config", () => {
    expect(repeatPresetOptions(undefined, "none")).toEqual([
      { value: "daily", label: "Daily" },
      { value: "weekly", label: "Weekly" },
    ]);
  });

  it("applies labels, order and enabled from the config", () => {
    const config = [
      frequency("DAILY", "Daily", { enabled: false, order: 0 }),
      frequency("WEEKLY", "Weekly", { label: "Every week", order: 1 }),
    ];

    expect(repeatPresetOptions(config, "none")).toEqual([{ value: "weekly", label: "Every week" }]);
  });

  it("keeps the saved preset listed when it is disabled", () => {
    const config = [frequency("WEEKLY", "Weekly", { enabled: false })];

    expect(repeatPresetOptions(config, "weekly").map((option) => option.value)).toEqual(["daily", "weekly"]);
  });
});
