/**
 * Preflight compiler: validates a SpaceZ assembly and compiles it into the
 * per-build Orbitlab aerodynamic model plus the live flight solver manifest.
 * This runs before the flight scene is created, so invalid builds never enter
 * a partially initialized simulation.
 */
import { buildOrbitlabAeroModel } from "./vehicle-adapter";
import { engineVariants, partCatalog, partMassTonnes, landingLegDeploymentAngle, type BuildPart } from "../vehicle-builder-3d";
import { tankFuelCapacity } from "../vehicle-assembly";
import { fuelSupplyGroups } from "../assembly-components";
import { listActivationGroups, partActivationGroup } from "../activation";
import { landingImpactCapacityForPart, type LandingSupportPart, type VehiclePhysics, type FlightEngine, type FlightAeroSurface, type Vector3 } from "../flight-physics";

const G0 = 9.80665;
const surfaceKinds = new Set(["fin", "wing", "control", "strake"]);

export interface FlightPreflight {
  vehicle: VehiclePhysics;
  dryMassTonnes: number;
  propellantTonnes: number;
  wetMassTonnes: number;
  centerOfMassM: Vector3;
  inertiaRadiusSquared: number;
  referenceAreaM2: number;
  surfaceAreaM2: number;
  engineCount: number;
  stageNumbers: number[];
}

function finitePart(part: BuildPart): boolean {
  return [part.x ?? 0, part.y ?? 0, part.z ?? 0, part.radius ?? 0,
    part.height ?? 0, part.topRadius ?? 0, part.bottomRadius ?? 0]
    .every(Number.isFinite);
}

function dimensions(part: BuildPart) {
  const spec = partCatalog.find(item => item.kind === part.kind);
  if (!spec) throw new Error("Unsupported part type: " + part.kind);
  const height = part.kind === "tank" ? (part.height ?? spec.size.y)
    : part.kind === "structural-beam" ? Math.max(1, Math.min(12, Math.round(part.structuralLength ?? 3))) * .4
    : spec.size.y;
  const radius = Math.max(spec.size.x, spec.size.z, (part.radius ?? 0) * 2,
    (part.topRadius ?? 0) * 2, (part.bottomRadius ?? 0) * 2) / 2;
  return { height: Math.max(.05, height), radius: Math.max(.025, radius) };
}

function rotateLegPoint(point: Vector3, part: BuildPart): Vector3 {
  const x=part.rx??0,y=part.ry??0,z=part.rz??0,cx=Math.cos(x),sx=Math.sin(x),cy=Math.cos(y),sy=Math.sin(y),cz=Math.cos(z),sz=Math.sin(z);
  return {x:cy*cz*point.x-cy*sz*point.y+sy*point.z,
    y:(sx*sy*cz+cx*sz)*point.x+(cx*cz-sx*sy*sz)*point.y-sx*cy*point.z,
    z:(sx*sz-cx*sy*cz)*point.x+(sx*cz+cx*sy*sz)*point.y+cx*cy*point.z};
}

/** Thrust axis in craft-local coordinates, weighted by each engine's rated thrust. */
export function engineThrustDirection(parts: readonly BuildPart[]): Vector3 {
  const engines = parts.filter(part => part.kind === "engine");
  let direction: Vector3 = { x: 0, y: 0, z: 0 };
  let totalThrust = 0;
  for (const part of engines) {
    const variant = engineVariants.find(item => item.id === (part.engineType ?? "liquid")) ?? engineVariants[0]!;
    const axis = rotateLegPoint({ x: 0, y: 1, z: 0 }, part);
    direction = { x: direction.x + axis.x * variant.thrustKN, y: direction.y + axis.y * variant.thrustKN, z: direction.z + axis.z * variant.thrustKN };
    totalThrust += variant.thrustKN;
  }
  const magnitude = Math.hypot(direction.x, direction.y, direction.z);
  return magnitude > 1e-9 && totalThrust > 0
    ? { x: direction.x / magnitude, y: direction.y / magnitude, z: direction.z / magnitude }
    : { x: 0, y: 1, z: 0 };
}

export function landingLegBounds(part: BuildPart, extended: boolean) {
  const points:Vector3[]=[];
  const addBox=(center:Vector3,half:Vector3)=>{for(const x of [-1,1])for(const y of [-1,1])for(const z of [-1,1])points.push(rotateLegPoint({x:center.x+x*half.x,y:center.y+y*half.y,z:center.z+z*half.z},part));};
  addBox({x:-.035,y:.08,z:0},{x:.07,y:.19,z:.17});
  addBox({x:0,y:.43,z:0},{x:.08,y:.31,z:.08});
  const footY=extended?1.36:.82,pistonEndY=footY+.01,pistonLength=pistonEndY-.58;
  addBox({x:0,y:.58+pistonLength/2,z:0},{x:.04,y:pistonLength/2,z:.04});
  if(extended){
    const angle=landingLegDeploymentAngle(part),footCenter={x:.045-Math.sin(angle)*1.36,y:.12+Math.cos(angle)*1.36,z:0};
    addBox(footCenter,{x:.19,y:.09,z:.19});
  }else{
    addBox({x:.045,y:.94,z:0},{x:.19,y:.09,z:.19});
  }
  return {
    min:{x:Math.min(...points.map(point=>point.x)),y:Math.min(...points.map(point=>point.y)),z:Math.min(...points.map(point=>point.z))},
    max:{x:Math.max(...points.map(point=>point.x)),y:Math.max(...points.map(point=>point.y)),z:Math.max(...points.map(point=>point.z))}
  };
}

/**
 * Compile builder surfaces into individual force application points.
 * The thinnest catalog dimension defines the normal; the other dimensions
 * define planform area. Rotation uses the builder's XYZ Euler convention.
 */
export function compileAeroSurfaces(parts: readonly BuildPart[]): FlightAeroSurface[] {
  return parts.filter(part => surfaceKinds.has(part.kind)).map(part => {
    const spec = partCatalog.find(item => item.kind === part.kind)!;
    const dimensions = [spec.size.x, spec.size.y, spec.size.z];
    const normalAxis = dimensions.indexOf(Math.min(...dimensions));
    const axes = [0, 1, 2].filter(axis => axis !== normalAxis);
    const factor = part.kind === "strake" ? .45 : part.kind === "control" ? .85 : 1;
    const normal: Vector3 = { x: 0, y: 0, z: 0 };
    if (normalAxis === 0) normal.x = 1;
    else if (normalAxis === 1) normal.y = 1;
    else normal.z = 1;
    return {
      positionM: { x: part.x ?? 0, y: part.y ?? 0, z: part.z ?? 0 },
      normalLocal: rotateLegPoint(normal, part),
      areaM2: dimensions[axes[0]!]! * dimensions[axes[1]!]! * factor
    };
  });
}

function partStage(part: BuildPart): number {
  return Math.max(1, Math.floor(part.engineStage ?? partActivationGroup(part) ?? 1));
}

/**
 * Computes a first-order mass distribution using catalog dry masses, tank
 * propellant at each tank's centre, and cylindrical component inertias.
 * Inertia is stored as radius-of-gyration squared because FlightSimulator
 * multiplies this value by current vehicle mass on each integration step.
 */
function massProperties(parts: readonly BuildPart[], accessibleTankIds:ReadonlySet<string>) {
  const bodies = parts.map(part => {
    const spec = partCatalog.find(item => item.kind === part.kind);
    if (!spec) throw new Error("Unsupported part type: " + part.kind);
    const d = dimensions(part);
    const dryKg = partMassTonnes(part) * 1000;
    const fuelKg = part.kind === "tank" ? tankFuelCapacity(part) : 0;
    const massKg = dryKg + fuelKg;
    const x = part.x ?? 0, y = part.y ?? 0, z = part.z ?? 0;
    const transverse = massKg * (3 * d.radius * d.radius + d.height * d.height) / 12;
      return { massKg, x, y, z, transverse };
  });
  const totalKg = bodies.reduce((sum, body) => sum + body.massKg, 0);
  if (!(totalKg > 0) || !Number.isFinite(totalKg)) throw new Error("Vehicle mass must be greater than zero.");
  const centerOfMassM = {
    x: bodies.reduce((sum, body) => sum + body.massKg * body.x, 0) / totalKg,
    y: bodies.reduce((sum, body) => sum + body.massKg * body.y, 0) / totalKg,
    z: bodies.reduce((sum, body) => sum + body.massKg * body.z, 0) / totalKg
  };
  const ixx = bodies.reduce((sum, b) => sum + b.transverse + b.massKg * ((b.y-centerOfMassM.y)**2 + (b.z-centerOfMassM.z)**2), 0);
  const izz = bodies.reduce((sum, b) => sum + b.transverse + b.massKg * ((b.x-centerOfMassM.x)**2 + (b.y-centerOfMassM.y)**2), 0);
  const inertiaRadiusSquared = Math.max(.01, (ixx + izz) / (2 * totalKg));
  const accessibleFuelKg=parts.reduce((sum,part)=>sum+(part.kind==="tank"&&part.id&&accessibleTankIds.has(part.id)?tankFuelCapacity(part):0),0);
  return { dryMassTonnes: (totalKg-accessibleFuelKg)/1000,
    propellantTonnes: accessibleFuelKg/1000,
    centerOfMassM, inertiaRadiusSquared };
}

export function prepareSpaceZFlight(parts: readonly BuildPart[], craftName: string, epochSeconds = Date.now() / 1000 - 946728000): FlightPreflight {
  if (!parts.length) throw new Error("The vehicle is empty.");
  if (parts.some(part => !finitePart(part))) throw new Error("A part has invalid or non-finite dimensions or placement.");
  if (!parts.some(part => part.kind === "capsule" || part.kind === "remote-control"))
    throw new Error("Add a command pod or remote-control module before flight.");
  const engines = parts.filter(part => part.kind === "engine");
  if (!engines.length) throw new Error("Add at least one engine before flight.");
  for (const part of parts) {
    if (!partCatalog.some(item => item.kind === part.kind))
      throw new Error("Unsupported part type: " + part.kind);
    if (part.kind === "tank" && !(tankFuelCapacity(part) >= 0))
      throw new Error("A fuel tank has an invalid capacity.");
  }

  const fuelGroups=fuelSupplyGroups(parts).filter(group=>group.engineIds.length>0);
  const accessibleTankIds=new Set(fuelGroups.flatMap(group=>group.tankIds));
  const fuelGroupByEngine=new Map(fuelGroups.flatMap(group=>group.engineIds.map(id=>[id,group.id] as const)));
  const aero = buildOrbitlabAeroModel(parts, craftName);
  const mass = massProperties(parts,accessibleTankIds);
  const contactCandidates = parts.map(part => {
    const d = dimensions(part);
    const y = part.y ?? 0;
    const lowestY = part.kind === "landing-leg" ? y + landingLegBounds(part, part.retracted === false).min.y
      : part.kind === "wheel" ? y - (part.retracted ? .22 : .92)
      : y + (part.kind === "capsule" ? .1525 : part.kind === "engine" ? -.1 : 0) - d.height / 2;
    return { part, lowestY };
  }).sort((a, b) => a.lowestY - b.lowestY);
  const minY = contactCandidates[0]!.lowestY;
  const supportingParts = contactCandidates.filter(candidate => candidate.lowestY <= minY + .08);
  const landingContactKind = supportingParts[0]!.part.kind;
  const landingGearCount = supportingParts.filter(candidate => candidate.part.kind === "landing-leg" || candidate.part.kind === "wheel" || candidate.part.kind === "rover-wheel").length;
  const landingImpactCapacityJ = supportingParts.reduce((sum, candidate) => sum + landingImpactCapacityForPart(candidate.part.kind), 0);
  const landingSupportParts: LandingSupportPart[] = parts.map(part => {
    const d = dimensions(part), x = part.x ?? 0, y = part.y ?? 0, z = part.z ?? 0;
    const retractedLeg = part.kind === "landing-leg" && part.retracted !== false;
    const radius = part.kind === "landing-leg" ? .18 : part.kind === "wheel" ? .32 : part.kind === "rover-wheel" ? (part.radius ?? .24) + .12 : d.radius;
    const bottom = part.kind === "landing-leg" ? (retractedLeg ? -.12 : -1.05)
      : part.kind === "rover-wheel" ? -.12 - (part.radius ?? .24)
      : part.kind === "heat-shield" ? -(part.thickness ?? .16)
      : part.kind === "engine" ? -.72
      : -d.height / 2;
    const top = part.kind === "landing-leg" ? (retractedLeg ? .98 : .31) : d.height/2;
    if(part.kind==="landing-leg"){
      const bounds=landingLegBounds(part,!retractedLeg);
      return {kind:part.kind,min:{x:x+bounds.min.x,y:y+bounds.min.y,z:z+bounds.min.z},max:{x:x+bounds.max.x,y:y+bounds.max.y,z:z+bounds.max.z}};
    }
    return { kind: part.kind, min: { x: x-radius, y: y+bottom, z: z-radius }, max: { x: x+radius, y: y+top, z: z+radius } };
  });
  const spawnClearanceM = Math.max(.08, -minY + .08);
  const engineManifest: FlightEngine[] = engines.map(part => {
    const variant = engineVariants.find(item => item.id === (part.engineType ?? "liquid")) ?? engineVariants[0]!;
    return {
      stage: partStage(part), thrustKN: variant.thrustKN, ispSeconds: variant.ispSeconds,
      fuelGroup: part.id?fuelGroupByEngine.get(part.id):undefined,
      mountM: { x: part.x ?? 0, y: part.y ?? 0, z: part.z ?? 0 },
      thrustDirection: rotateLegPoint({ x: 0, y: 1, z: 0 }, part)
    };
  });
  const stageNumbers = [...new Set(engineManifest.map(engine => engine.stage))].sort((a,b) => a-b);
  const totalThrust = engineManifest.reduce((sum, engine) => sum + engine.thrustKN, 0);
  const engineMountM = engines.reduce((sum, part) => {
    const variant = engineVariants.find(item => item.id === (part.engineType ?? "liquid")) ?? engineVariants[0]!;
    const thrust = variant.thrustKN;
    return { x: sum.x + (part.x ?? 0) * thrust, y: sum.y + (part.y ?? 0) * thrust, z: sum.z + (part.z ?? 0) * thrust };
  }, { x: 0, y: 0, z: 0 });
  engineMountM.x /= Math.max(totalThrust, 1e-9); engineMountM.y /= Math.max(totalThrust, 1e-9); engineMountM.z /= Math.max(totalThrust, 1e-9);
  const totalFlow = engineManifest.reduce((sum, engine) => sum + engine.thrustKN * 1000 / (engine.ispSeconds * G0), 0);
  const ispSeconds = totalFlow > 0 ? totalThrust * 1000 / (totalFlow * G0) : 285;
  const rcs = parts.filter(part => part.kind === "rcs");
  const wheels = parts.filter(part => part.kind === "reaction-wheel");
  const surfaces = parts.filter(part => surfaceKinds.has(part.kind));
  const rcsFuelTonnes = rcs.length * .012;
  const vehicle: VehiclePhysics = {
    epochSeconds, spawnClearanceM, launchRailLengthM: 20,
    landingContactKind, landingGearCount, landingImpactCapacityJ, landingSupportParts,
    dryMassTonnes: mass.dryMassTonnes,
    fuelTonnes: mass.propellantTonnes,
    thrustKN: totalThrust, ispSeconds, engineThrustDirection: engineThrustDirection(parts),
    referenceArea: aero.referenceArea, aeroTable: aero.table,
    dragCoefficient: aero.dragCoefficient, liftSlope: aero.liftSlope,
    inertia: mass.inertiaRadiusSquared,
    centerOfMassM: mass.centerOfMassM, engineMountM, aeroDatumY: minY,
    reactionWheelTorque: wheels.length * 3.8,
    rcsTorque: rcs.length * 1.5, rcsThrustKN: rcs.length * .35,
    rcsFuelTonnes,
    controlSurfaceAuthority: surfaces.reduce((sum, part) => sum + (part.kind === "control" ? 1 : part.kind === "wing" ? .45 : part.kind === "strake" ? .2 : .3), 0),
    rcsStages: rcs.map(partStage),
    reactionWheelStages: wheels.map(partStage),
    controlSurfaceStages: surfaces.map(partStage),
    aeroSurfaces: compileAeroSurfaces(parts),
    engines: engineManifest,
    fuelPools: fuelGroups.map(group=>({id:group.id,fuelTonnes:group.fuelTonnes})),
    activationGroups: [...new Set([...listActivationGroups(parts), ...engineManifest.map(engine => engine.stage)])].sort((a,b) => a-b)
  };
  const wetMassTonnes = vehicle.dryMassTonnes + vehicle.fuelTonnes + rcsFuelTonnes;
  if (![wetMassTonnes, vehicle.thrustKN, vehicle.ispSeconds, vehicle.referenceArea, vehicle.inertia].every(Number.isFinite)
    || wetMassTonnes <= 0 || vehicle.referenceArea <= 0 || vehicle.ispSeconds <= 0)
    throw new Error("The compiled vehicle has invalid mass, propulsion, or aerodynamic properties.");
  return { vehicle, dryMassTonnes: vehicle.dryMassTonnes, propellantTonnes: vehicle.fuelTonnes,
    wetMassTonnes, centerOfMassM: mass.centerOfMassM, inertiaRadiusSquared: mass.inertiaRadiusSquared,
    referenceAreaM2: aero.referenceArea, surfaceAreaM2: aero.surfaceArea, engineCount: engines.length, stageNumbers };
}
