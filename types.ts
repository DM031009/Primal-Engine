/**
 * PRIMAL ENGINE
 * Shared Data Model & Core Interfaces
 * src/core/types.ts
 */

// =====================================================
// 1. SHIFT TYPES
// =====================================================

export type ShiftType = "M" | "P" | "S" | "N" | "RS";

export type SleepMode = "PRE_SHIFT" | "POST_SHIFT";

export type CircadianDirection = "ADVANCE" | "DELAY" | "NONE";

export interface Shift {
  type: ShiftType;
  startTime: Date;
  endTime: Date;
  nextShiftStartTime?: Date;
  scheduleId?: string;
}

// =====================================================
// 2. USER PROFILE
// =====================================================

export interface UserProfile {
  userId: string;
  targetSleepMinutes: number;
  minimumSleepMinutes?: number;
  latencyMinutes: number;
  windDownMinutes: number;
  preferredSleepWindowMinutes?: number;
  habitualWakeTime?: string;
  chronotype?: "EARLY" | "INTERMEDIATE" | "LATE";
}

// =====================================================
// 3. CONSTRAINTS
// =====================================================

export interface PlanConstraints {
  commuteMinutes: number;
  returnCommuteMinutes: number;
  preparationMinutes: number;
  safetyBufferMinutes: number;
  minimumSleepMinutes: number;
  maxCandidates: number;
  candidateStepMinutes: number;
  fragmentationCount: number;
  fragmentationPenaltyPerEpisode: number;
  earliestSleepOnset?: Date;
  maxWakeTime?: Date;
}

// =====================================================
// 4. OPTIMIZATION WEIGHTS
// =====================================================

export interface OptimizationWeights {
  sleepSatisfaction: number;
  circadianAlignment: number;
  scheduleCompliance: number;
}

// =====================================================
// 5. SLEEP EPISODES
// =====================================================

export interface SleepEpisode {
  id: string;
  startTime: Date;
  endTime: Date;
  plannedSleepOnset: Date;
  plannedWakeTime: Date;
  sleepDurationMinutes: number;
  latencyMinutes: number;
  sleepMode: SleepMode;
  shiftType: ShiftType;
}

// =====================================================
// 6. HOMEOSTATIC PROCESS S
// =====================================================

export type SleepState = "AWAKE" | "ASLEEP";

export interface HomeostaticProfile {
  currentPressure: number;
  lastSleepStartAt: Date;
  lastSleepEndAt: Date;
  tauWakeHours: number;
  tauSleepHours: number;
  pressureAtSleepStart: number;
  sleepState: SleepState;
  lastUpdatedAt: Date;
}

// =====================================================
// 7. CIRCADIAN PROCESS C
// =====================================================

export interface CircadianWindow {
  startHour: number;
  endHour: number;
}

export type ProfileConfidence = "LOW" | "MEDIUM" | "HIGH";

export interface CircadianProfile {
  phaseHours: number;
  amplitude: number;
  intrinsicPeriodHours: number;
  advanceWindow: CircadianWindow;
  delayWindow: CircadianWindow;
  lastSignificantLightExposure: Date | null;
  lastUpdatedAt: Date;
  confidence: ProfileConfidence;
}

// =====================================================
// 8. LIGHT EXPOSURE
// =====================================================

export interface LightExposure {
  intensityLux: number;
  durationMinutes: number;
  timestamp: Date;
}

export interface LightPhaseResponse {
  direction: CircadianDirection;
  phaseShiftMinutes: number;
  normalizedDose: number;
}

// =====================================================
// 9. PLAN CANDIDATE
// =====================================================

export interface PlanCandidate {
  plannedSleepOnset: Date;
  plannedWakeTime: Date;
  sleepDurationMinutes: number;
  latencyMinutes: number;
  sleepSatisfaction: number;
  circadianAlignment: number;
  scheduleCompliance: number;
  objectiveScore: number;
  warnings: string[];
  confidence: ProfileConfidence;
}

// =====================================================
// 10. PLAN SCORES
// =====================================================

export interface PlanScores {
  sleepSatisfaction: number;
  circadianAlignment: number;
  scheduleCompliance: number;
  objectiveScore: number;
}

// =====================================================
// 11. FINAL SLEEP PLAN
// =====================================================

export interface SleepPlan {
  plannedSleepOnset: Date;
  plannedWakeTime: Date;
  sleepDurationMinutes: number;
  routineStartTime: Date;
  totalDarknessTime: Date;
  maxWakeTime: Date;
  earliestSleepOnset: Date;
  sleepMode: SleepMode;
  shiftType: ShiftType;
  isConflict: boolean;
  warnings: string[];
  scores: PlanScores;
  confidence: ProfileConfidence;
  episodes: SleepEpisode[];
}

// =====================================================
// 12. GENERATOR REQUEST
// =====================================================

export interface GenerateOptimalPlanRequest {
  userProfile: UserProfile;
  homeostaticProfile: HomeostaticProfile;
  circadianProfile: CircadianProfile;
  shift: Shift;
  constraints: PlanConstraints;
  weights: OptimizationWeights;
  sleepMode: SleepMode;
}

// =====================================================
// 13. CANDIDATE GENERATOR
// =====================================================

export type CandidateGenerator = (
  request: GenerateOptimalPlanRequest
) => PlanCandidate[];

// =====================================================
// 14. ADAPTIVE LATENCY PROFILE
// =====================================================

export interface AdaptiveLatencyProfile {
  estimates: Record<ShiftType, number>;
  alpha: number;
  observations: Record<ShiftType, number>;
  lastUpdatedAt: Date | null;
}

// =====================================================
// 15. CIRCADIAN ALIGNMENT RESULT
// =====================================================

export interface CircadianAlignmentResult {
  score: number;
  warnings: string[];
  confidence: ProfileConfidence;
}
