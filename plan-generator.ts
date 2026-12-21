import type {
  CandidateGenerator,
  CircadianAlignmentResult,
  GenerateOptimalPlanRequest,
  OptimizationWeights,
  PlanCandidate,
  PlanConstraints,
  ProfileConfidence,
  Shift,
  SleepEpisode,
  SleepMode,
  SleepPlan,
  UserProfile,
} from "./types";
import {
  calculateCircadianAlignment,
  calculateHomeostaticPressure,
} from "./circadian-engine";

const MINUTES_PER_HOUR = 60;
const MINUTES_PER_DAY = 24 * MINUTES_PER_HOUR;
const DEFAULT_STEP_MINUTES = 15;
const DEFAULT_MAX_CANDIDATES = 500;

export class NoSleepPlanAvailableError extends Error {
  public readonly code = "NO_SLEEP_PLAN_AVAILABLE";

  constructor(message = "No sleep plan satisfies the hard safety constraints.") {
    super(message);
    this.name = "NoSleepPlanAvailableError";
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

function assertDate(value: Date, name: string): void {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) {
    throw new RangeError(`${name} must be a valid Date.`);
  }
}

function assertFinite(value: number, name: string): void {
  if (!Number.isFinite(value)) {
    throw new RangeError(`${name} must be a finite number.`);
  }
}

function clamp(value: number, min = 0, max = 1): number {
  return Math.min(max, Math.max(min, value));
}

function addMinutes(date: Date, minutes: number): Date {
  return new Date(date.getTime() + minutes * 60_000);
}

function minutesBetween(start: Date, end: Date): number {
  return (end.getTime() - start.getTime()) / 60_000;
}

function validateRequest(request: GenerateOptimalPlanRequest): void {
  if (!request || typeof request !== "object") {
    throw new TypeError("GenerateOptimalPlanRequest is required.");
  }

  const { userProfile, homeostaticProfile, circadianProfile, shift, constraints, weights } =
    request;

  if (!userProfile || !homeostaticProfile || !circadianProfile || !shift || !constraints || !weights) {
    throw new TypeError("The request is missing one or more required profiles.");
  }

  assertDate(shift.startTime, "shift.startTime");
  assertDate(shift.endTime, "shift.endTime");
  if (shift.endTime.getTime() <= shift.startTime.getTime()) {
    throw new RangeError("shift.endTime must be later than shift.startTime.");
  }
  if (shift.nextShiftStartTime) {
    assertDate(shift.nextShiftStartTime, "shift.nextShiftStartTime");
  }

  assertFinite(userProfile.targetSleepMinutes, "targetSleepMinutes");
  assertFinite(userProfile.latencyMinutes, "latencyMinutes");
  assertFinite(userProfile.windDownMinutes, "windDownMinutes");
  if (userProfile.targetSleepMinutes <= 0 || userProfile.latencyMinutes < 0 || userProfile.windDownMinutes < 0) {
    throw new RangeError("Sleep target must be positive; latency and wind-down cannot be negative.");
  }

  const numericConstraints: Array<[keyof PlanConstraints, number]> = [
    ["commuteMinutes", constraints.commuteMinutes],
    ["returnCommuteMinutes", constraints.returnCommuteMinutes],
    ["preparationMinutes", constraints.preparationMinutes],
    ["safetyBufferMinutes", constraints.safetyBufferMinutes],
    ["minimumSleepMinutes", constraints.minimumSleepMinutes],
    ["maxCandidates", constraints.maxCandidates],
    ["candidateStepMinutes", constraints.candidateStepMinutes],
    ["fragmentationCount", constraints.fragmentationCount],
    ["fragmentationPenaltyPerEpisode", constraints.fragmentationPenaltyPerEpisode],
  ];
  for (const [name, value] of numericConstraints) assertFinite(value, String(name));

  if (
    constraints.commuteMinutes < 0 ||
    constraints.returnCommuteMinutes < 0 ||
    constraints.preparationMinutes < 0 ||
    constraints.safetyBufferMinutes < 0 ||
    constraints.minimumSleepMinutes <= 0 ||
    constraints.maxCandidates <= 0 ||
    constraints.candidateStepMinutes <= 0 ||
    constraints.fragmentationCount < 0 ||
    constraints.fragmentationPenaltyPerEpisode < 0
  ) {
    throw new RangeError("Plan constraints contain invalid negative or zero values.");
  }

  for (const [name, value] of Object.entries(weights)) {
    assertFinite(value, `weights.${name}`);
    if (value < 0) throw new RangeError(`weights.${name} cannot be negative.`);
  }
  if (weights.sleepSatisfaction + weights.circadianAlignment + weights.scheduleCompliance <= 0) {
    throw new RangeError("At least one optimization weight must be greater than zero.");
  }

  if (constraints.earliestSleepOnset) assertDate(constraints.earliestSleepOnset, "earliestSleepOnset");
  if (constraints.maxWakeTime) assertDate(constraints.maxWakeTime, "maxWakeTime");

  if (request.sleepMode !== "PRE_SHIFT" && request.sleepMode !== "POST_SHIFT") {
    throw new RangeError("sleepMode must be PRE_SHIFT or POST_SHIFT.");
  }
}

function deriveTimeBounds(
  shift: Shift,
  constraints: PlanConstraints,
  sleepMode: SleepMode,
  latencyMinutes: number
): { earliestSleepOnset: Date; maxWakeTime: Date } | null {
  let earliest = constraints.earliestSleepOnset
    ? new Date(constraints.earliestSleepOnset)
    : sleepMode === "POST_SHIFT"
      ? new Date(shift.endTime.getTime() + constraints.returnCommuteMinutes * 60_000 + latencyMinutes * 60_000)
      : new Date(shift.startTime.getTime() - MINUTES_PER_DAY * 60_000);

  let latestWake: Date;

  if (sleepMode === "PRE_SHIFT") {
    latestWake = addMinutes(
      shift.startTime,
      -(constraints.commuteMinutes + constraints.preparationMinutes + constraints.safetyBufferMinutes)
    );
  } else {
    if (!shift.nextShiftStartTime) return null;
    latestWake = addMinutes(
      shift.nextShiftStartTime,
      -(constraints.commuteMinutes + constraints.preparationMinutes + constraints.safetyBufferMinutes)
    );
    const postShiftEarliest = addMinutes(
      shift.endTime,
      constraints.returnCommuteMinutes + latencyMinutes
    );
    if (postShiftEarliest.getTime() > earliest.getTime()) earliest = postShiftEarliest;
  }

  if (constraints.maxWakeTime && constraints.maxWakeTime.getTime() < latestWake.getTime()) {
    latestWake = new Date(constraints.maxWakeTime);
  }

  return { earliestSleepOnset: earliest, maxWakeTime: latestWake };
}

function getConfidence(
  circadian: CircadianAlignmentResult,
  homeostaticPressure: number
): ProfileConfidence {
  if (circadian.confidence === "LOW" || homeostaticPressure < 0.15) return "LOW";
  if (circadian.confidence === "MEDIUM" || homeostaticPressure < 0.3) return "MEDIUM";
  return "HIGH";
}

function circularClockDifferenceMinutes(a: string, date: Date): number | null {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(a);
  if (!match) return null;
  const preferred = Number(match[1]) * 60 + Number(match[2]);
  const actual = date.getHours() * 60 + date.getMinutes();
  const raw = Math.abs(preferred - actual);
  return Math.min(raw, MINUTES_PER_DAY - raw);
}

export function calculateSleepSatisfaction(
  sleepDurationMinutes: number,
  targetSleepMinutes: number
): number {
  assertFinite(sleepDurationMinutes, "sleepDurationMinutes");
  assertFinite(targetSleepMinutes, "targetSleepMinutes");
  if (sleepDurationMinutes < 0 || targetSleepMinutes <= 0) {
    throw new RangeError("Sleep duration must be non-negative and target must be positive.");
  }
  return clamp(sleepDurationMinutes / targetSleepMinutes);
}

export function calculateScheduleCompliance(
  plannedWakeTime: Date,
  userProfile: UserProfile,
  constraints: PlanConstraints
): number {
  assertDate(plannedWakeTime, "plannedWakeTime");

  const difference = userProfile.habitualWakeTime
    ? circularClockDifferenceMinutes(userProfile.habitualWakeTime, plannedWakeTime)
    : null;

  const regularity = difference === null ? 0.75 : Math.exp(-difference / 180);
  const fragmentationPenalty =
    constraints.fragmentationCount * constraints.fragmentationPenaltyPerEpisode;

  return clamp(regularity - fragmentationPenalty);
}

export function calculateObjectiveScore(
  scores: Pick<PlanCandidate, "sleepSatisfaction" | "circadianAlignment" | "scheduleCompliance">,
  weights: OptimizationWeights
): number {
  const totalWeight =
    weights.sleepSatisfaction + weights.circadianAlignment + weights.scheduleCompliance;
  if (!Number.isFinite(totalWeight) || totalWeight <= 0) {
    throw new RangeError("Optimization weights must have a positive finite sum.");
  }

  const weighted =
    scores.sleepSatisfaction * weights.sleepSatisfaction +
    scores.circadianAlignment * weights.circadianAlignment +
    scores.scheduleCompliance * weights.scheduleCompliance;

  return clamp(weighted / totalWeight);
}

function candidateWarnings(
  request: GenerateOptimalPlanRequest,
  circadian: CircadianAlignmentResult,
  homeostaticPressure: number,
  duration: number
): string[] {
  const warnings = [...circadian.warnings];

  if (duration < request.userProfile.targetSleepMinutes) {
    warnings.push(
      `The available sleep window is ${Math.round(duration)} minutes, below the ${request.userProfile.targetSleepMinutes}-minute target.`
    );
  }
  if (homeostaticPressure < 0.2) {
    warnings.push("Estimated homeostatic sleep pressure is low at the planned sleep onset.");
  }
  if (request.constraints.fragmentationCount > 0) {
    warnings.push("The plan includes fragmented sleep episodes; continuity may be reduced.");
  }

  return [...new Set(warnings)];
}

export function generateSleepCandidates(
  request: GenerateOptimalPlanRequest
): PlanCandidate[] {
  validateRequest(request);

  const bounds = deriveTimeBounds(
    request.shift,
    request.constraints,
    request.sleepMode,
    request.userProfile.latencyMinutes
  );
  if (!bounds || bounds.maxWakeTime.getTime() <= bounds.earliestSleepOnset.getTime()) {
    return [];
  }

  const step = Math.max(1, Math.floor(request.constraints.candidateStepMinutes || DEFAULT_STEP_MINUTES));
  const maxCandidates = Math.min(
    Math.floor(request.constraints.maxCandidates || DEFAULT_MAX_CANDIDATES),
    DEFAULT_MAX_CANDIDATES
  );
  const minimum = Math.max(
    request.constraints.minimumSleepMinutes,
    request.userProfile.minimumSleepMinutes ?? request.constraints.minimumSleepMinutes
  );
  const target = request.userProfile.targetSleepMinutes;

  if (minimum > target) return [];

  const candidates: PlanCandidate[] = [];
  const durationValues: number[] = [];
  for (let duration = target; duration >= minimum; duration -= step) {
    durationValues.push(duration);
  }
  if (durationValues[durationValues.length - 1] !== minimum) durationValues.push(minimum);

  const maxWakeMs = bounds.maxWakeTime.getTime();
  const earliestOnsetMs = bounds.earliestSleepOnset.getTime();

  // Search backward from the latest safe wake time. The actual sleep onset is
  // distinct from the lights-out time; latency is included in the earliest bound.
  for (let wakeMs = maxWakeMs; wakeMs > earliestOnsetMs && candidates.length < maxCandidates; wakeMs -= step * 60_000) {
    const wake = new Date(wakeMs);

    for (const duration of durationValues) {
      if (candidates.length >= maxCandidates) break;

      const onset = new Date(wakeMs - duration * 60_000);
      if (onset.getTime() < earliestOnsetMs) continue;
      if (wake.getTime() > maxWakeMs) continue;
      if (minutesBetween(onset, wake) < minimum) continue;

      const circadian = calculateCircadianAlignment(
        request.circadianProfile,
        onset
      );
      const homeostaticPressure = calculateHomeostaticPressure(
        request.homeostaticProfile,
        onset
      );
      const sleepSatisfaction = calculateSleepSatisfaction(duration, target);
      const scheduleCompliance = calculateScheduleCompliance(
        wake,
        request.userProfile,
        request.constraints
      );
      const objectiveScore = calculateObjectiveScore(
        {
          sleepSatisfaction,
          circadianAlignment: circadian.score,
          scheduleCompliance,
        },
        request.weights
      );

      candidates.push({
        plannedSleepOnset: onset,
        plannedWakeTime: wake,
        sleepDurationMinutes: duration,
        latencyMinutes: request.userProfile.latencyMinutes,
        sleepSatisfaction,
        circadianAlignment: circadian.score,
        scheduleCompliance,
        objectiveScore,
        warnings: candidateWarnings(request, circadian, homeostaticPressure, duration),
        confidence: getConfidence(circadian, homeostaticPressure),
      });
    }
  }

  return candidates;
}

function isHardConstraintSafe(
  candidate: PlanCandidate,
  bounds: { earliestSleepOnset: Date; maxWakeTime: Date },
  minimumSleepMinutes: number
): boolean {
  return (
    candidate.plannedSleepOnset.getTime() >= bounds.earliestSleepOnset.getTime() &&
    candidate.plannedWakeTime.getTime() <= bounds.maxWakeTime.getTime() &&
    candidate.sleepDurationMinutes >= minimumSleepMinutes &&
    candidate.plannedWakeTime.getTime() > candidate.plannedSleepOnset.getTime()
  );
}

export function toSleepPlan(
  candidate: PlanCandidate,
  request: GenerateOptimalPlanRequest,
  bounds?: { earliestSleepOnset: Date; maxWakeTime: Date }
): SleepPlan {
  const derivedBounds =
    bounds ??
    deriveTimeBounds(
      request.shift,
      request.constraints,
      request.sleepMode,
      request.userProfile.latencyMinutes
    );

  if (!derivedBounds) {
    throw new NoSleepPlanAvailableError("A next shift start time is required for POST_SHIFT planning.");
  }

  const lightsOut = addMinutes(candidate.plannedSleepOnset, -candidate.latencyMinutes);
  const routineStartTime = addMinutes(
    lightsOut,
    -request.userProfile.windDownMinutes
  );

  const episode: SleepEpisode = {
    id: `sleep-${candidate.plannedSleepOnset.getTime()}`,
    startTime: new Date(candidate.plannedSleepOnset),
    endTime: new Date(candidate.plannedWakeTime),
    plannedSleepOnset: new Date(candidate.plannedSleepOnset),
    plannedWakeTime: new Date(candidate.plannedWakeTime),
    sleepDurationMinutes: candidate.sleepDurationMinutes,
    latencyMinutes: candidate.latencyMinutes,
    sleepMode: request.sleepMode,
    shiftType: request.shift.type,
  };

  return {
    plannedSleepOnset: new Date(candidate.plannedSleepOnset),
    plannedWakeTime: new Date(candidate.plannedWakeTime),
    sleepDurationMinutes: candidate.sleepDurationMinutes,
    routineStartTime,
    totalDarknessTime: lightsOut,
    maxWakeTime: new Date(derivedBounds.maxWakeTime),
    earliestSleepOnset: new Date(derivedBounds.earliestSleepOnset),
    sleepMode: request.sleepMode,
    shiftType: request.shift.type,
    isConflict: false,
    warnings: [...candidate.warnings],
    scores: {
      sleepSatisfaction: candidate.sleepSatisfaction,
      circadianAlignment: candidate.circadianAlignment,
      scheduleCompliance: candidate.scheduleCompliance,
      objectiveScore: candidate.objectiveScore,
    },
    confidence: candidate.confidence,
    episodes: [episode],
  };
}

export function generateOptimalPlan(
  request: GenerateOptimalPlanRequest,
  candidateGenerator: CandidateGenerator = generateSleepCandidates
): SleepPlan {
  validateRequest(request);

  const bounds = deriveTimeBounds(
    request.shift,
    request.constraints,
    request.sleepMode,
    request.userProfile.latencyMinutes
  );

  if (!bounds) {
    throw new NoSleepPlanAvailableError(
      "POST_SHIFT planning requires nextShiftStartTime to enforce the next work constraint."
    );
  }

  const minimumSleepMinutes = Math.max(
    request.constraints.minimumSleepMinutes,
    request.userProfile.minimumSleepMinutes ?? request.constraints.minimumSleepMinutes
  );

  const generated = candidateGenerator(request);
  const safeCandidates = generated.filter((candidate) =>
    isHardConstraintSafe(candidate, bounds, minimumSleepMinutes)
  );

  if (safeCandidates.length === 0) {
    throw new NoSleepPlanAvailableError(
      "No candidate meets the minimum sleep duration and work-schedule safety limits."
    );
  }

  const winner = safeCandidates.reduce((best, candidate) =>
    candidate.objectiveScore > best.objectiveScore ? candidate : best
  );

  return toSleepPlan(winner, request, bounds);
}
