import { describe, expect, it } from "vitest";
import { draftFromLimits, emptyDraft, limitsFromDraft } from "@/components/super-admin/limits-form";

describe("limits form conversion", () => {
  it("an empty form means unlimited everywhere (null)", () => {
    expect(limitsFromDraft(emptyDraft())).toEqual({
      payload: { maxEmployees: null, monthlyAudioMinutes: null, storageLimitBytes: null, monthlyAiAnalyses: null, monthlyReports: null, retentionDays: null },
    });
  });

  it("converts whole numbers and gigabytes to bytes", () => {
    const result = limitsFromDraft({ ...emptyDraft(), maxEmployees: "50", monthlyAiAnalyses: "1000", storageLimitGb: "1.5", retentionDays: "90" });
    expect(result).toEqual({ payload: { maxEmployees: 50, monthlyAudioMinutes: null, storageLimitBytes: 1610612736, monthlyAiAnalyses: 1000, monthlyReports: null, retentionDays: 90 } });
  });

  it.each([["maxEmployees", "-1"], ["maxEmployees", "1.5"], ["maxEmployees", "abc"], ["maxEmployees", "3000000000"], ["retentionDays", "0"], ["monthlyReports", "1e3"], ["storageLimitGb", "-2"], ["storageLimitGb", "1.2345"], ["storageLimitGb", "x"]])(
    "rejects %s = %s with a field error",
    (field, value) => {
      const result = limitsFromDraft({ ...emptyDraft(), [field]: value });
      expect("errors" in result).toBe(true);
      expect("errors" in result && Object.keys(result.errors)).toEqual([field]);
    },
  );

  it("reports every invalid field at once", () => {
    const result = limitsFromDraft({ ...emptyDraft(), maxEmployees: "x", retentionDays: "0" });
    expect("errors" in result && Object.keys(result.errors).sort()).toEqual(["maxEmployees", "retentionDays"]);
  });

  it("round-trips the limits the server returns", () => {
    const draft = draftFromLimits({ maxEmployees: 5, monthlyAudioMinutes: null, storageLimitBytes: "2147483648", monthlyAiAnalyses: 7, monthlyReports: null, retentionDays: 30 });
    expect(draft).toMatchObject({ maxEmployees: "5", monthlyAudioMinutes: "", storageLimitGb: "2", monthlyAiAnalyses: "7", retentionDays: "30" });
    expect(limitsFromDraft(draft)).toEqual({ payload: { maxEmployees: 5, monthlyAudioMinutes: null, storageLimitBytes: 2147483648, monthlyAiAnalyses: 7, monthlyReports: null, retentionDays: 30 } });
  });
});
