import type {
  CircadianAlignmentResult,
  CircadianProfile,
  CircadianDirection,
  HomeostaticProfile,
  LightExposure,
  LightPhaseResponse,
} from "./types";

const MINUTES_PER_HOUR = 60;
const HOURS_PER_DAY = 24;
const MINUTES_PER_DAY = 1440;
const MAX_LIGHT_PHASE_SHIFT_MINUTES = 120;
const SIGNIFICANT_LIGHT_LUX = 10;

function assertFinite(value: number, name: string): void {
  if (!Number.isFinite(value)) {
    throw new RangeError(`${name} must be a finite number.`);
  }
}

function assertDate(value: Date, name: string): void {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) {
    throw new RangeError(`${name} must be a valid Date.`);
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function normalizeHours(hours: number): number {
  return ((hours % HOURS_PER_DAY) + HOURS_PER_DAY) % HOURS_PER_DAY;
}

function normalizeMinutes(minutes: number): number {
  return ((minutes % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
}

function isWithinWindow(
  hour: number,
  startHour: number,
  endHour: number
): boolean {
  const current = normalizeHours(hour);
  const start = normalizeHours(startHour);
  const end = normalizeHours(endHour);

  if (start === end) return true;
  if (start < end) return current >= start && current < end;
  return current >= start || current < end;
}

function validateHomeostaticProfile(profile: HomeostaticProfile): void {
  assertFinite(profile.currentPressure, "currentPressure");
  assertFinite(profile.tauWakeHours, "tauWakeHours");
  assertFinite(profile.tauSleepHours, "tauSleepHours");
  assertFinite(profile.pressureAtSleepStart, "pressureAtSleepStart");
  assertDate(profile.lastUpdatedAt, "lastUpdatedAt");

  if (profile.tauWakeHours <= 0 || profile.tauSleepHours <= 0) {
    throw new RangeError("Homeostatic time constants must be greater than zero.");
  }

  if (
    profile.currentPressure < 0 ||
    profile.currentPressure > 1 ||
    profile.pressureAtSleepStart < 0 ||
    profile.pressureAtSleepStart > 1
  ) {
    throw new RangeError("Homeostatic pressure values must be between 0 and 1.");
  }

  if (profile.sleepState !== "AWAKE" && profile.sleepState !== "ASLEEP") {
    throw new RangeError("sleepState must be AWAKE or ASLEEP.");
  }
}

function validateCircadianProfile(profile: CircadianProfile): void {
  assertFinite(profile.phaseHours, "phaseHours");
  assertFinite(profile.amplitude, "amplitude");
  assertFinite(profile.intrinsicPeriodHours, "intrinsicPeriodHours");
  assertDate(profile.lastUpdatedAt, "lastUpdatedAt");

  if (profile.amplitude < 0 || profile.amplitude > 1) {
    throw new RangeError("Circadian amplitude must be between 0 and 1.");
  }
  if (profile.intrinsicPeriodHours <= 0) {
    throw new RangeError("intrinsicPeriodHours must be greater than zero.");
  }

  for (const [name, window] of [
    ["advanceWindow", profile.advanceWindow],
    ["delayWindow", profile.delayWindow],
  ] as const) {
    assertFinite(window.startHour, `${name}.startHour`);
    assertFinite(window.endHour, `${name}.endHour`);
  }
}

// =====================================================
// PROCESS S — HOMEOSTATIC SLEEP PRESSURE
// =====================================================

/**
 * Estimates Process S at a requested instant.
 * While awake, pressure rises exponentially toward 1.
 * While asleep, pressure decays exponentially toward 0.
 *
 * currentPressure is the measured/modelled pressure at lastUpdatedAt.
 */
export function calculateHomeostaticPressure(
  profile: HomeostaticProfile,
  at: Date
): number {
  validateHomeostaticProfile(profile);
  assertDate(at, "at");

  const elapsedHours = (at.getTime() - profile.lastUpdatedAt.getTime()) / 3_600_000;

  if (elapsedHours < 0) {
    throw new RangeError("The evaluation time cannot precede lastUpdatedAt.");
  }

  const tau =
    profile.sleepState === "AWAKE"
      ? profile.tauWakeHours
      : profile.tauSleepHours;

  const pressure =
    profile.sleepState === "AWAKE"
      ? 1 - (1 - profile.currentPressure) * Math.exp(-elapsedHours / tau)
      : profile.currentPressure * Math.exp(-elapsedHours / tau);

  return clamp(pressure, 0, 1);
}

// =====================================================
// PROCESS C — CIRCADIAN SIGNAL
// phaseHours represents the peak of biological wake drive.
// =====================================================

/**
 * Returns the circadian wake-drive signal in [-1, 1].
 * The signal reaches +1 at phaseHours and -1 approximately 12 hours later.
 * intrinsicPeriodHours allows a small free-running drift from 24 hours.
 */
export function calculateCircadianSignal(
  profile: CircadianProfile,
  at: Date
): number {
  validateCircadianProfile(profile);
  assertDate(at, "at");

  const elapsedHours =
    (at.getTime() - profile.lastUpdatedAt.getTime()) / 3_600_000;

  const driftedPhase = normalizeHours(
    profile.phaseHours +
      (elapsedHours / profile.intrinsicPeriodHours) *
        (profile.intrinsicPeriodHours - HOURS_PER_DAY)
  );

  const clockHour =
    at.getHours() +
    at.getMinutes() / 60 +
    at.getSeconds() / 3600 +
    at.getMilliseconds() / 3_600_000;

  const angle =
    (2 * Math.PI * (clockHour - driftedPhase)) / HOURS_PER_DAY;

  return clamp(profile.amplitude * Math.cos(angle), -1, 1);
}

/** Converts wake-drive signal into normalized sleep propensity [0, 1]. */
export function calculateSleepPropensity(signal: number): number {
  assertFinite(signal, "signal");
  return clamp((1 - clamp(signal, -1, 1)) / 2, 0, 1);
}

// =====================================================
// LIGHT PHASE RESPONSE
// =====================================================

/**
 * Estimates a phase shift from a light exposure.
 * The normalized dose saturates with both illuminance and duration.
 * Delay-window exposure delays the rhythm; advance-window exposure advances it.
 * A shift is returned as a signed magnitude in minutes:
 * positive = delay, negative = advance.
 */
export function calculateLightPhaseResponse(
  profile: CircadianProfile,
  exposure: LightExposure
): LightPhaseResponse {
  validateCircadianProfile(profile);
  assertFinite(exposure.intensityLux, "intensityLux");
  assertFinite(exposure.durationMinutes, "durationMinutes");
  assertDate(exposure.timestamp, "exposure.timestamp");

  if (exposure.intensityLux < 0 || exposure.durationMinutes < 0) {
    throw new RangeError("Light intensity and duration cannot be negative.");
  }

  const clockHour =
    exposure.timestamp.getHours() +
    exposure.timestamp.getMinutes() / 60;

  const luxDose = 1 - Math.exp(-exposure.intensityLux / 10_000);
  const durationDose = 1 - Math.exp(-exposure.durationMinutes / 30);
  const normalizedDose = clamp(luxDose * durationDose, 0, 1);

  let direction: CircadianDirection = "NONE";

  if (exposure.intensityLux >= SIGNIFICANT_LIGHT_LUX && normalizedDose > 0) {
    const inDelayWindow = isWithinWindow(
      clockHour,
      profile.delayWindow.startHour,
      profile.delayWindow.endHour
    );
    const inAdvanceWindow = isWithinWindow(
      clockHour,
      profile.advanceWindow.startHour,
      profile.advanceWindow.endHour
    );

    if (inDelayWindow && !inAdvanceWindow) {
      direction = "DELAY";
    } else if (inAdvanceWindow && !inDelayWindow) {
      direction = "ADVANCE";
    } else if (inDelayWindow && inAdvanceWindow) {
      // If configured windows overlap, choose the narrower interpretation:
      // delay takes precedence to keep the result deterministic.
      direction = "DELAY";
    }
  }

  const magnitude = normalizedDose * MAX_LIGHT_PHASE_SHIFT_MINUTES;
  const phaseShiftMinutes =
    direction === "DELAY"
      ? magnitude
      : direction === "ADVANCE"
        ? -magnitude
        : 0;

  return {
    direction,
    phaseShiftMinutes,
    normalizedDose,
  };
}

/**
 * Applies a light-induced phase shift immutably.
 * phaseHours tracks the peak of wake drive, so an advance moves it earlier.
 */
export function updateCircadianProfile(
  profile: CircadianProfile,
  response: LightPhaseResponse,
  timestamp: Date
): CircadianProfile {
  validateCircadianProfile(profile);
  assertDate(timestamp, "timestamp");
  assertFinite(response.phaseShiftMinutes, "phaseShiftMinutes");
  assertFinite(response.normalizedDose, "normalizedDose");

  if (response.normalizedDose < 0 || response.normalizedDose > 1) {
    throw new RangeError("normalizedDose must be between 0 and 1.");
  }
  if (
    response.direction !== "ADVANCE" &&
    response.direction !== "DELAY" &&
    response.direction !== "NONE"
  ) {
    throw new RangeError("Invalid circadian response direction.");
  }

  const nextPhase = normalizeHours(
    profile.phaseHours + response.phaseShiftMinutes / MINUTES_PER_HOUR
  );

  return {
    ...profile,
    phaseHours: nextPhase,
    lastUpdatedAt: new Date(timestamp.getTime()),
    lastSignificantLightExposure:
      response.normalizedDose > 0
        ? new Date(timestamp.getTime())
        : profile.lastSignificantLightExposure,
  };
}

// =====================================================
// CIRCADIAN ALIGNMENT
// =====================================================

/**
 * Scores alignment of planned sleep onset with biological sleep propensity.
 * Score 1 corresponds to the minimum wake-drive signal; score 0 to its peak.
 */
export function calculateCircadianAlignment(
  profile: CircadianProfile,
  plannedSleepOnset: Date
): CircadianAlignmentResult {
  validateCircadianProfile(profile);
  assertDate(plannedSleepOnset, "plannedSleepOnset");

  const warnings: string[] = [];
  const signal = calculateCircadianSignal(profile, plannedSleepOnset);
  const score = calculateSleepPropensity(signal);

  if (profile.confidence === "LOW") {
    warnings.push("Circadian profile confidence is low; alignment is approximate.");
  }

  const ageHours =
    (plannedSleepOnset.getTime() - profile.lastUpdatedAt.getTime()) / 3_600_000;

  if (ageHours < 0) {
    warnings.push("Planned sleep onset precedes the last circadian profile update.");
  } else if (ageHours > 7 * HOURS_PER_DAY) {
    warnings.push("Circadian profile is older than seven days and may be stale.");
  }

  if (profile.lastSignificantLightExposure === null) {
    warnings.push("No significant light exposure has been recorded.");
  }

  return {
    score: clamp(score, 0, 1),
    warnings,
    confidence:
      warnings.length > 0 && profile.confidence === "HIGH"
        ? "MEDIUM"
        : profile.confidence,
  };
}
