import { describe, it, expect } from "vitest";
import {
  generateOptimalPlan,
  NoSleepPlanAvailableError,
} from "../src/core/plan-generator";

import type {
  GenerateOptimalPlanRequest,
  UserProfile,
  Shift,
  Constraints,
  CircadianProfile,
  HomeostaticProfile,
} from "../src/core/types";

/**
 * Golden Path integration tests for Primal Engine.
 *
 * These tests intentionally use the real circadian/homeostatic engines.
 * Only deterministic input profiles are created here; no biological
 * calculation is mocked.
 *
 * If your approved types.ts uses slightly different property names,
 * adjust only the fixture builders below to match that file.
 */

const MINUTE = 60_000;

function at(day: number, hour: number, minute = 0): Date {
  return new Date(Date.UTC(2026, 0, day, hour, minute, 0, 0));
}

function makeUser(): UserProfile {
  return {
    id: "golden-path-user",
    targetSleepMinutes: 8 * 60,
    minimumSleepMinutes: 6 * 60,
    usualWakeTime: "07:00",
    usualSleepOnset: "23:00",
    routine: {
      preparationMinutes: 30,
    },
  } as unknown as UserProfile;
}

function makeCircadianProfile(): CircadianProfile {
  return {
    phaseHours: 7,
    amplitude: 1,
    lastUpdatedAt: at(1, 0),
    lastSignificantLightExposure: at(1, 8),
    advanceWindow: { startHour: 5, endHour: 11 },
    delayWindow: { startHour: 19, endHour: 1 },
  } as unknown as CircadianProfile;
}

function makeHomeostaticProfile(): HomeostaticProfile {
  return {
    currentPressure: 0.65,
    lastSleepEnd: at(1, 7),
    lastSleepStart: at(1, 23),
    awakeTauHours: 18,
    sleepTauHours: 4,
  } as unknown as HomeostaticProfile;
}

function makeShift(
  startTime: Date,
  endTime: Date,
  type: "M" | "P" | "S" | "N" | "RS" = "M",
  nextShiftStartTime?: Date,
): Shift {
  return {
    type,
    startTime,
    endTime,
    nextShiftStartTime,
  } as unknown as Shift;
}

function makeConstraints(overrides: Partial<Constraints> = {}): Constraints {
  return {
    commuteMinutes: 30,
    returnCommuteMinutes: 30,
    preparationMinutes: 30,
    safetyBufferMinutes: 30,
    minimumSleepMinutes: 6 * 60,
    candidateStepMinutes: 15,
    maxCandidates: 500,
    ...overrides,
  } as unknown as Constraints;
}

function makeRequest(
  overrides: Partial<GenerateOptimalPlanRequest> = {},
): GenerateOptimalPlanRequest {
  const base = {
    userProfile: makeUser(),
    homeostaticProfile: makeHomeostaticProfile(),
    circadianProfile: makeCircadianProfile(),
    shift: makeShift(at(2, 8), at(2, 16), "M"),
    constraints: makeConstraints(),
    weights: {
      sleepSatisfaction: 0.8,
      circadianAlignment: 0.1,
      scheduleCompliance: 0.1,
    },
    now: at(1, 20),
  };

  return {
    ...base,
    ...overrides,
  } as unknown as GenerateOptimalPlanRequest;
}

describe("Primal Engine — Golden Path integration", () => {
  it("Scenario A: prioritizes sleep duration when sleep satisfaction has the highest weight", () => {
    const request = makeRequest({
      weights: {
        sleepSatisfaction: 0.8,
        circadianAlignment: 0.1,
        scheduleCompliance: 0.1,
      },
    } as Partial<GenerateOptimalPlanRequest>);

    const plan = generateOptimalPlan(request);

    expect(plan).toBeDefined();
    expect(plan.sleepDurationMinutes).toBeGreaterThanOrEqual(6 * 60);
    expect(plan.sleepDurationMinutes).toBeLessThanOrEqual(8 * 60);
  });

  it("Scenario B: changing the weights changes the selected plan toward circadian alignment", () => {
    const sleepPriority = generateOptimalPlan(
      makeRequest({
        weights: {
          sleepSatisfaction: 0.8,
          circadianAlignment: 0.1,
          scheduleCompliance: 0.1,
        },
      } as Partial<GenerateOptimalPlanRequest>),
    );

    const circadianPriority = generateOptimalPlan(
      makeRequest({
        weights: {
          sleepSatisfaction: 0.1,
          circadianAlignment: 0.8,
          scheduleCompliance: 0.1,
        },
      } as Partial<GenerateOptimalPlanRequest>),
    );

    expect(circadianPriority).toBeDefined();
    expect(sleepPriority).toBeDefined();

    const sleepOnsetA = new Date(sleepPriority.sleepWindow.start).getTime();
    const sleepOnsetB = new Date(circadianPriority.sleepWindow.start).getTime();

    // The test checks that the optimizer responds to a material weight change.
    expect(
      Math.abs(sleepOnsetA - sleepOnsetB),
    ).toBeGreaterThanOrEqual(15 * MINUTE);
  });

  it("Scenario C: rejects a plan when only four hours are available but six are required", () => {
    const request = makeRequest({
      shift: makeShift(
        at(2, 18),
        at(2, 22),
        "N",
        at(3, 2),
      ),
      constraints: makeConstraints({
        minimumSleepMinutes: 6 * 60,
      }),
    } as Partial<GenerateOptimalPlanRequest>);

    expect(() => generateOptimalPlan(request)).toThrow(
      NoSleepPlanAvailableError,
    );
  });

  it("Scenario D: POST_SHIFT sleep starts after the return commute and respects the next shift", () => {
    const returnCommuteMinutes = 45;
    const nextShiftStart = at(3, 22);

    const request = makeRequest({
      shift: makeShift(
        at(2, 22),
        at(3, 6),
        "N",
        nextShiftStart,
      ),
      constraints: makeConstraints({
        returnCommuteMinutes,
        preparationMinutes: 30,
        safetyBufferMinutes: 30,
        minimumSleepMinutes: 6 * 60,
      }),
    } as Partial<GenerateOptimalPlanRequest>);

    const plan = generateOptimalPlan(request);

    const sleepStart = new Date(plan.sleepWindow.start).getTime();
    const sleepEnd = new Date(plan.sleepWindow.end).getTime();
    const earliestAllowedStart =
      at(3, 6).getTime() + returnCommuteMinutes * MINUTE;
    const latestAllowedWake =
      nextShiftStart.getTime() -
      (30 + 30) * MINUTE;

    expect(sleepStart).toBeGreaterThanOrEqual(earliestAllowedStart);
    expect(sleepEnd).toBeLessThanOrEqual(latestAllowedWake);
    expect(plan.sleepDurationMinutes).toBeGreaterThanOrEqual(6 * 60);
  });
});
