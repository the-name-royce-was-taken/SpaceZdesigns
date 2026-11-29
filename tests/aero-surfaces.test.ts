import { describe, expect, it } from "vitest";
import { FlightSimulator, EARTH_SPIN_AXIS, EARTH_ROTATION_RATE, type VehiclePhysics } from "../src/flight-physics";
import { compileAeroSurfaces } from "../src/orbitlab/flight-preflight";

const baseVehicle: VehiclePhysics = {
  dryMassTonnes: 2, fuelTonnes: 0, thrustKN: 0, ispSeconds: 300,
  referenceArea: 0, dragCoefficient: 0, liftSlope: 0, inertia: 1,
  aeroTable: {
    mach: [0, 10], axial: [0, 0], baseAxial: [0, 0],
    normalSlope: [0, 0], cpX: [0, 0], baseNormalSlope: 0,
    baseCpX: 0, planformArea: 0, planformX: 0, crossflowEta: 0
  }
};
const rotate = (q: {x:number;y:number;z:number;w:number}, v: {x:number;y:number;z:number}) => {
  const p = {x:q.y*v.z-q.z*v.y,y:q.z*v.x-q.x*v.z,z:q.x*v.y-q.y*v.x};
  const c = {x:q.y*p.z-q.z*p.y,y:q.z*p.x-q.x*p.z,z:q.x*p.y-q.y*p.x};
  return {x:v.x+2*(q.w*p.x+c.x),y:v.y+2*(q.w*p.y+c.y),z:v.z+2*(q.w*p.z+c.z)};
};
function simulateWithSurfaces(surfaces: NonNullable<VehiclePhysics["aeroSurfaces"]>) {
  const sim = new FlightSimulator({...baseVehicle, aeroSurfaces: surfaces});
  sim.launch();
  const position = {x:6_371_000+1000,y:0,z:0};
  const atmosphere = {
    x:0,
    y:EARTH_SPIN_AXIS.z*position.x*EARTH_ROTATION_RATE,
    z:-EARTH_SPIN_AXIS.y*position.x*EARTH_ROTATION_RATE
  };
  const forward = rotate(sim.state.orientation,{x:0,y:1,z:0});
  const side = rotate(sim.state.orientation,{x:0,y:0,z:1});
  const relative = {x:forward.x*100+side.x*10,y:forward.y*100+side.y*10,z:forward.z*100+side.z*10};
  sim.restoreState({
    ...sim.state, position,
    velocity:{x:atmosphere.x+relative.x,y:atmosphere.y+relative.y,z:atmosphere.z+relative.z},
    landed:false, crashed:false
  });
  sim.step(1/120,{throttle:0,pitch:0});
  return {omega:sim.state.angularVelocity,forward};
}

describe("individual aerodynamic surface forces", () => {
  it("compiles a fin's mount, planform area and rotated normal", () => {
    const [surface] = compileAeroSurfaces([{kind:"fin",x:-1.2,y:-2,z:.4,ry:Math.PI/2}]);
    expect(surface!.positionM).toEqual({x:-1.2,y:-2,z:.4});
    expect(surface!.areaM2).toBeCloseTo(.9*.7);
    expect(surface!.normalLocal.x).toBeCloseTo(1);
    expect(surface!.normalLocal.y).toBeCloseTo(0);
    expect(surface!.normalLocal.z).toBeCloseTo(0);
  });

  it("cancels unwanted moments from a mirrored pair", () => {
    const {omega} = simulateWithSurfaces([
      {positionM:{x:-1,y:0,z:0},normalLocal:{x:0,y:0,z:1},areaM2:.63},
      {positionM:{x:1,y:0,z:0},normalLocal:{x:0,y:0,z:1},areaM2:.63}
    ]);
    expect(Math.abs(omega.y)).toBeLessThan(1e-10);
    expect(Math.abs(omega.x)).toBeLessThan(1e-10);
    expect(Math.abs(omega.z)).toBeLessThan(1e-10);
  });

  it("produces an off-centre moment for a single asymmetric fin", () => {
    const {omega,forward} = simulateWithSurfaces([
      {positionM:{x:-1,y:0,z:0},normalLocal:{x:0,y:0,z:1},areaM2:.63}
    ]);
    expect(omega.x*forward.x+omega.y*forward.y+omega.z*forward.z).toBeGreaterThan(0);
  });
});
