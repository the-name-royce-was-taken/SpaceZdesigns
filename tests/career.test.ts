import { describe, expect, it } from "vitest";
import { CAREER_STARTING_CREDITS, canAffordCareerPurchase, getCareerBudget, getNewCareerAchievements, getUnclaimedCareerAchievementRewards } from "../src/career";

describe("career achievement progression", () => {
  it("awards the launch and altitude milestones once", () => {
    const launch = getNewCareerAchievements({ altitude: 2, vx: 0, vy: 1, maxQ: 0 }, [], "launch");
    expect(launch.map(item => item.id)).toEqual(["first-launch"]);
    const ascent = getNewCareerAchievements({ altitude: 120_000, vx: 0, vy: 900, maxQ: 31_000 }, ["first-launch"]);
    expect(ascent.map(item => item.id)).toEqual([
      "altitude-1km", "altitude-5km", "altitude-25km", "altitude-10km", "altitude-50km", "space-100km", "speed-250ms", "speed-500ms", "max-q"
    ]);
    expect(getNewCareerAchievements({ altitude: 120_000, vx: 0, vy: 900, maxQ: 31_000 }, ["first-launch", ...ascent.map(item => item.id)])).toEqual([]);
  });

  it("recognizes orbital insertion and escape velocity", () => {
    const earned = getNewCareerAchievements({ altitude: 120_000, vx: 7_600, vy: 100, maxQ: 0 }, []);
    expect(earned.map(item => item.id)).toContain("orbit");
    const escape = getNewCareerAchievements({ altitude: 150_000, vx: 11_300, vy: 0, maxQ: 0 }, []);
    expect(escape.map(item => item.id)).toContain("escape-velocity");
  });

  it("recognizes reentry and a safe return after spaceflight", () => {
    const reentry = getNewCareerAchievements({ altitude: 70_000, vx: 0, vy: -1, maxQ: 0, fuelTonnes: 1, impactSpeedMps: 0, elapsed: 0 }, ["first-launch", "altitude-1km", "altitude-5km", "altitude-25km", "altitude-10km", "altitude-50km", "space-100km"]);
    expect(reentry.map(item => item.id)).toEqual(["reentry"]);
    const landing = getNewCareerAchievements({ altitude: 0, vx: 0, vy: 0, maxQ: 0, fuelTonnes: 1, impactSpeedMps: 1, elapsed: 0 }, ["space-100km", "reentry"], "landing");
    expect(landing.map(item => item.id)).toEqual(["first-landing", "gentle-landing", "fuel-saver", "space-landing"]);
  });

  it("awards simple altitude, speed, and flight-time milestones", () => {
    const earned = getNewCareerAchievements({ altitude: 25_000, vx: 500, vy: 0, maxQ: 0, fuelTonnes: 1, impactSpeedMps: 0, elapsed: 300 }, []);
    expect(earned.map(item => item.id)).toEqual(["first-launch", "altitude-1km", "altitude-5km", "altitude-25km", "altitude-10km", "speed-250ms", "speed-500ms", "flight-60s", "flight-5min"]);
  });

  it("distinguishes rough landings, safe landings, and running out of fuel", () => {
    const rough = getNewCareerAchievements({ altitude: 0, vx: 0, vy: 0, maxQ: 0, fuelTonnes: 0, impactSpeedMps: 7, elapsed: 80 }, [], "landing");
    expect(rough.map(item => item.id)).toEqual(["first-landing", "rough-landing", "empty-tank-landing"]);
  });

  it("awards crash landing achievements based on impact speed", () => {
    const crash = getNewCareerAchievements({ altitude: 0, vx: 0, vy: 0, maxQ: 0, fuelTonnes: 0, impactSpeedMps: 35, elapsed: 20 }, [], "crash");
    expect(crash.map(item => item.id)).toEqual(["crash-landing", "empty-tank-landing"]);
    const highSpeed = getNewCareerAchievements({ altitude: 0, vx: 0, vy: 0, maxQ: 0, fuelTonnes: 0, impactSpeedMps: 150, elapsed: 20 }, [], "crash");
    expect(highSpeed.map(item => item.id)).toEqual(["high-speed-crash", "empty-tank-landing"]);
  });

  it("rewards first stage activation", () => {
    expect(getNewCareerAchievements({ altitude: 1_000, vx: 0, vy: 0, maxQ: 0 }, [], "stage").map(item => item.id)).toContain("first-stage");
  });
});

describe("career achievement reward reconciliation", () => {
  it("finds completed achievements that have not been paid", () => {
    const unpaid = getUnclaimedCareerAchievementRewards(["first-launch", "space-100km", "max-q"], ["first-launch"]);
    expect(unpaid.map(item => item.id)).toEqual(["space-100km", "max-q"]);
    expect(unpaid.reduce((sum, item) => sum + item.reward, 0)).toBe(35_000);
  });
  it("does not pay an achievement twice", () => {
    expect(getUnclaimedCareerAchievementRewards(["first-launch"], ["first-launch"])).toEqual([]);
  });
  it("ignores unknown or incomplete achievement IDs", () => {
    expect(getUnclaimedCareerAchievementRewards(["not-a-real-achievement"], [])).toEqual([]);
  });
});

describe("career budget and part affordability", () => {
  it("starts new career saves with 500,000 credits", () => {
    expect(CAREER_STARTING_CREDITS).toBe(500_000);
  });
  it("sets the career budget to starting credits plus each credited achievement once", () => {
    expect(getCareerBudget([])).toBe(500_000);
    expect(getCareerBudget(["first-launch", "space-100km"])).toBe(530_000);
    expect(getCareerBudget(["first-launch", "first-launch"])).toBe(505_000);
  });
  it("allows a part only when the budget covers the full craft cost", () => {
    expect(canAffordCareerPurchase(500_000, 230_000)).toBe(true);
    expect(canAffordCareerPurchase(230_000, 230_000)).toBe(true);
    expect(canAffordCareerPurchase(229_999, 230_000)).toBe(false);
    expect(canAffordCareerPurchase(500_000, 175_000)).toBe(true);
    expect(canAffordCareerPurchase(500_000, 550_000)).toBe(false);
  });
  it("rejects a combined multi-part purchase above the available budget", () => {
    const threeLiquidEngines = 175_000 + 175_000 + 175_000;
    expect(canAffordCareerPurchase(500_000, threeLiquidEngines)).toBe(false);
  });
  it("rejects invalid balances and costs", () => {
    expect(canAffordCareerPurchase(Number.NaN, 1)).toBe(false);
    expect(canAffordCareerPurchase(100, Number.POSITIVE_INFINITY)).toBe(false);
    expect(canAffordCareerPurchase(-1, 1)).toBe(false);
    expect(canAffordCareerPurchase(100, -1)).toBe(false);
  });
});
