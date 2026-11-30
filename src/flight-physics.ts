import { atMach, type AeroTable } from "./orbitlab/aero-tables";
import { differentialGravityAt, ephemerisAt } from "./celestial";
export interface Vector3 { x:number; y:number; z:number; }
export interface Quaternion { x:number; y:number; z:number; w:number; }
export interface FlightInputs { throttle:number; pitch:number; yaw?:number; roll?:number; translateX?:number; translateY?:number; translateZ?:number; }
export interface FlightState {
 position:Vector3; velocity:Vector3; orientation:Quaternion; angularVelocity:Vector3;
 /** Compatibility telemetry projections; the solver itself integrates position and velocity in 3D. */
 x:number; altitude:number; vx:number; vy:number; angle:number; angularVelocityScalar:number;
 fuelTonnes:number; fuelPoolsTonnes?:Record<string,number>; rcsFuelTonnes:number; elapsed:number; crashed:boolean; landed:boolean; impactSpeedMps?:number; maxQ:number; currentStage:number;
}
export interface FlightEngine { stage:number; thrustKN:number; ispSeconds:number; fuelGroup?:string; mountM?:Vector3; thrustDirection?:Vector3; }
export interface FlightFuelPool { id:string; fuelTonnes:number; }
export interface FlightAeroSurface { positionM:Vector3; normalLocal:Vector3; areaM2:number; }
export interface LandingSupportPart { kind:string; min:Vector3; max:Vector3; }
export const landingImpactCapacityForPart=(kind:string):number=>({
  "landing-leg":400_000,wheel:60_000,"rover-wheel":35_000,"heat-shield":100_000,
  capsule:15_000,engine:8_000,tank:3_000,separator:5_000,"side-decoupler":3_000,
  "structural-beam":20_000,"structural-angle":8_000,"structural-hub":12_000,
  "nose-cone":2_500,fairing:1_500,"conical-fairing":1_500,"interstage-fairing":2_000,"clam-shell-fairing":1_500,
  fin:2_000,wing:3_000,control:1_500,airbrake:1_000,strake:2_000,dock:5_000,battery:2_000,"remote-control":5_000,"reaction-wheel":3_000,rcs:2_000,strut:4_000
} as Record<string,number>)[kind]??1_500;
export interface VehiclePhysics { epochSeconds?:number; landingContactKind?:string; landingGearCount?:number; landingImpactCapacityJ?:number; landingSupportParts?:LandingSupportPart[]; aeroSurfaces?:FlightAeroSurface[]; spawnClearanceM?:number; launchRailLengthM?:number; centerOfMassM?:Vector3; engineMountM?:Vector3; engineThrustDirection?:Vector3; aeroDatumY?:number; dryMassTonnes:number; fuelTonnes:number; thrustKN:number; ispSeconds:number; referenceArea:number; aeroTable?:AeroTable; dragCoefficient:number; liftSlope:number; inertia:number; reactionWheelTorque?:number; rcsTorque?:number; rcsThrustKN?:number; rcsFuelTonnes?:number; controlSurfaceAuthority?:number; rcsStages?:number[]; reactionWheelStages?:number[]; controlSurfaceStages?:number[]; engines?:FlightEngine[]; fuelPools?:FlightFuelPool[]; activationGroups?:number[]; }
const G0=9.80665,EARTH_MU=3.986004418e14,EARTH_RADIUS=6_371_000,SEA_LEVEL_DENSITY=1.225,SCALE_HEIGHT=8500,FIXED_DT=1/120,MAX_SUBSTEPS=24,RCS_ISP=220;
export const EARTH_ROTATION_RATE=7.2921159e-5;
export const EARTH_OBLIQUITY=23.43928*Math.PI/180;
export const EARTH_SPIN_AXIS:Vector3={x:0,y:Math.cos(EARTH_OBLIQUITY),z:Math.sin(EARTH_OBLIQUITY)};
export const earthRotationAt=(elapsedSeconds:number):Quaternion=>{const half=EARTH_ROTATION_RATE*elapsedSeconds/2,sine=Math.sin(half);return{x:EARTH_SPIN_AXIS.x*sine,y:EARTH_SPIN_AXIS.y*sine,z:EARTH_SPIN_AXIS.z*sine,w:Math.cos(half)};};
export const EARTH_LAUNCH_ORIENTATION:Quaternion={x:-0.38801515,y:-0.38801515,z:-0.59113809,w:0.59113809};
/** Converts radial attitude error and body pitch rate into a bounded engine-gimbal command. */
/** Aero-table CP stations are already absolute craft-local Y coordinates. */
export const aerodynamicCenterOfPressureLever=(cpStationM:number,centerOfMassY:number):Vector3=>({x:0,y:cpStationM-centerOfMassY,z:0});
export const stabilityAssistCommand=(angle:number,angularVelocityScalar:number,trim=0):number=>Math.max(-1,Math.min(1,angle*.9-angularVelocityScalar*.6+trim));
const cross=(a:Vector3,b:Vector3):Vector3=>({x:a.y*b.z-a.z*b.y,y:a.z*b.x-a.x*b.z,z:a.x*b.y-a.y*b.x});
const add=(a:Vector3,b:Vector3):Vector3=>({x:a.x+b.x,y:a.y+b.y,z:a.z+b.z});
const sub=(a:Vector3,b:Vector3):Vector3=>({x:a.x-b.x,y:a.y-b.y,z:a.z-b.z});
const scale=(a:Vector3,k:number):Vector3=>({x:a.x*k,y:a.y*k,z:a.z*k});
/** Reduce free weathercocking torque so released steering returns progressively rather than overpowering the craft. */
export const aerodynamicRestoringMoment=(moment:Vector3,authority=.32):Vector3=>scale(moment,Math.max(0,Math.min(1,authority)));
const dot=(a:Vector3,b:Vector3)=>a.x*b.x+a.y*b.y+a.z*b.z;
const length=(a:Vector3)=>Math.hypot(a.x,a.y,a.z);
const limitMagnitude=(a:Vector3,max:number):Vector3=>{const magnitude=length(a);return magnitude>max?scale(a,max/magnitude):a;};
const unit=(a:Vector3):Vector3=>scale(a,1/Math.max(1e-12,length(a)));
/** Aerodynamic normal force opposes the body-axis component transverse to the airflow. */
export const aerodynamicNormalForceDirection=(forward:Vector3,flightDirection:Vector3):Vector3=>{const projected=sub(forward,scale(flightDirection,dot(forward,flightDirection)));return length(projected)>1e-8?scale(unit(projected),-1):{x:0,y:0,z:0};};
/** Keep a minimum share of commanded attitude torque when aerodynamic stability opposes steering. */
export const preserveSteeringAuthority=(pilotTorque:Vector3,aeroMoment:Vector3):Vector3=>{
  const magnitude=length(pilotTorque);
  if(magnitude<1e-8)return aeroMoment;
  const axis=scale(pilotTorque,1/magnitude),opposing=-dot(aeroMoment,axis);
  if(opposing<=0)return aeroMoment;
  return add(aeroMoment,scale(axis,Math.max(0,opposing-magnitude*.75)));
};
const qmul=(a:Quaternion,b:Quaternion):Quaternion=>({x:a.w*b.x+a.x*b.w+a.y*b.z-a.z*b.y,y:a.w*b.y-a.x*b.z+a.y*b.w+a.z*b.x,z:a.w*b.z+a.x*b.y-a.y*b.x+a.z*b.w,w:a.w*b.w-a.x*b.x-a.y*b.y-a.z*b.z});
const rotate=(q:Quaternion,v:Vector3):Vector3=>{const p=qmul(qmul(q,{x:v.x,y:v.y,z:v.z,w:0}),{x:-q.x,y:-q.y,z:-q.z,w:q.w});return{x:p.x,y:p.y,z:p.z};};
const normalizeQ=(q:Quaternion):Quaternion=>{const n=Math.hypot(q.x,q.y,q.z,q.w)||1;return{x:q.x/n,y:q.y/n,z:q.z/n,w:q.w/n};};
const integrateOrientation=(q:Quaternion,omega:Vector3,dt:number):Quaternion=>{const angle=length(omega)*dt;if(angle<1e-12)return q;const axis=unit(omega),half=angle/2,dq={x:axis.x*Math.sin(half),y:axis.y*Math.sin(half),z:axis.z*Math.sin(half),w:Math.cos(half)};return normalizeQ(qmul(dq,q));};
const gravityEarth=(p:Vector3):Vector3=>{const r=Math.max(length(p),EARTH_RADIUS),factor=-EARTH_MU/(r*r*r);return scale(p,factor);};
export class FlightSimulator {
 readonly state:FlightState; private accumulator=0; private hasClearedPad=false; private launchReleaseElapsed:number|null=null;
 constructor(readonly vehicle:VehiclePhysics){this.state={position:{x:EARTH_RADIUS+(vehicle.spawnClearanceM??.5),y:0,z:0},velocity:scale(cross(EARTH_SPIN_AXIS,{x:EARTH_RADIUS,y:0,z:0}),EARTH_ROTATION_RATE),orientation:{...EARTH_LAUNCH_ORIENTATION},angularVelocity:{x:0,y:0,z:0},x:0,altitude:0,vx:0,vy:0,angle:0,angularVelocityScalar:0,fuelTonnes:vehicle.fuelTonnes,rcsFuelTonnes:vehicle.rcsFuelTonnes??0,elapsed:0,crashed:false,landed:true,impactSpeedMps:0,maxQ:0,currentStage:0,fuelPoolsTonnes:vehicle.fuelPools?.length?Object.fromEntries(vehicle.fuelPools.map(pool=>[pool.id,pool.fuelTonnes])):undefined};}
 launch(){this.state.landed=false;this.state.crashed=false;this.state.impactSpeedMps=0;this.state.elapsed=0;this.state.maxQ=0;this.state.currentStage=0;this.hasClearedPad=false;this.launchReleaseElapsed=null;}
 restoreState(state:FlightState){Object.assign(this.state,state);if(this.vehicle.fuelPools?.length&&state.fuelPoolsTonnes===undefined){const initial=this.vehicle.fuelPools.reduce((sum,pool)=>sum+pool.fuelTonnes,0),remaining=Math.max(0,state.fuelTonnes),ratio=initial>0?Math.min(1,remaining/initial):0;this.state.fuelPoolsTonnes=Object.fromEntries(this.vehicle.fuelPools.map(pool=>[pool.id,pool.fuelTonnes*ratio]));}this.syncFuelTelemetry();this.hasClearedPad=length(this.state.position)>EARTH_RADIUS+(this.vehicle.spawnClearanceM??.5)+(this.vehicle.launchRailLengthM??20);this.accumulator=0;this.syncTelemetry();}
 reset(){Object.assign(this.state,{position:{x:EARTH_RADIUS+(this.vehicle.spawnClearanceM??.5),y:0,z:0},velocity:scale(cross(EARTH_SPIN_AXIS,{x:EARTH_RADIUS,y:0,z:0}),EARTH_ROTATION_RATE),orientation:{...EARTH_LAUNCH_ORIENTATION},angularVelocity:{x:0,y:0,z:0},x:0,altitude:0,vx:0,vy:0,angle:0,angularVelocityScalar:0,fuelTonnes:this.vehicle.fuelTonnes,rcsFuelTonnes:this.vehicle.rcsFuelTonnes??0,elapsed:0,crashed:false,landed:true,impactSpeedMps:0,maxQ:0,currentStage:0,fuelPoolsTonnes:this.vehicle.fuelPools?.length?Object.fromEntries(this.vehicle.fuelPools.map(pool=>[pool.id,pool.fuelTonnes])):undefined});this.accumulator=0;this.hasClearedPad=false;this.launchReleaseElapsed=null;}
 activateNextStage(){const stages=this.vehicle.activationGroups??(this.vehicle.engines??[]).map(e=>e.stage),next=stages.filter(n=>n>this.state.currentStage).sort((a,b)=>a-b)[0];if(next===undefined)return false;this.state.currentStage=next;return true;}
 activateStage(stage:number){if(!Number.isInteger(stage)||stage<=this.state.currentStage)return false;const stages=this.vehicle.activationGroups??(this.vehicle.engines??[]).map(e=>e.stage),next=stages.filter(n=>n>this.state.currentStage).sort((a,b)=>a-b)[0];if(next!==stage)return false;this.state.currentStage=stage;return true;}
 applyImpulse(dx:number,dy:number,dz=0){if(this.state.landed||this.state.crashed||![dx,dy,dz].every(Number.isFinite))return;this.state.velocity=add(this.state.velocity,{x:dx,y:dy,z:dz});this.syncTelemetry();}
 step(frameDt:number,input:FlightInputs){if(this.state.landed||this.state.crashed)return;this.accumulator+=Math.min(Math.max(frameDt,0),.1);let n=0;while(this.accumulator>=FIXED_DT&&n<MAX_SUBSTEPS){this.integrate(FIXED_DT,input);this.accumulator-=FIXED_DT;n++;}if(n===MAX_SUBSTEPS)this.accumulator=0;}
 private syncFuelTelemetry(){if(!this.vehicle.fuelPools?.length)return;const pools=this.state.fuelPoolsTonnes??{};this.state.fuelTonnes=this.vehicle.fuelPools.reduce((sum,pool)=>sum+Math.max(0,pools[pool.id]??0),0);}
 private syncTelemetry(){const s=this.state,r=length(s.position),radial=unit(s.position);s.altitude=r-EARTH_RADIUS;s.x=s.position.x;s.vx=Math.sqrt(Math.max(0,dot(s.velocity,s.velocity)-dot(s.velocity,radial)**2));s.vy=dot(s.velocity,radial);const forward=rotate(s.orientation,{x:0,y:1,z:0}),east={x:radial.z,y:0,z:-radial.x};s.angle=Math.atan2(dot(forward,east),dot(forward,radial));s.angularVelocityScalar=dot(s.angularVelocity,rotate(s.orientation,{x:1,y:0,z:0}));}
 private integrate(dt:number,input:FlightInputs){
  const s=this.state,v=this.vehicle,r=length(s.position),altitude=r-EARTH_RADIUS,epoch=(v.epochSeconds??0)+s.elapsed,earth=ephemerisAt(epoch).find(b=>b.id==="earth")!;
  const padAltitude=v.spawnClearanceM??.5,railLength=Math.max(0,v.launchRailLengthM??20);
  const onLaunchRail=!this.hasClearedPad&&altitude<=padAltitude+railLength;
  // The launch pad is Earth-fixed, not inertially fixed. Keep the vehicle's
  // body axis aligned with the rotating launch site while it is rail-constrained.
  if(onLaunchRail)s.orientation=normalizeQ(qmul(earthRotationAt(s.elapsed),EARTH_LAUNCH_ORIENTATION));
  const heliocentricCraft=add(earth.position,s.position),third=differentialGravityAt(heliocentricCraft,earth.position,epoch),gravity=add(gravityEarth(s.position),third);
  const rho=altitude>0?SEA_LEVEL_DENSITY*Math.exp(-altitude/SCALE_HEIGHT):SEA_LEVEL_DENSITY,atmosphereVelocity=scale(cross(EARTH_SPIN_AXIS,s.position),EARTH_ROTATION_RATE),airVelocity=sub(s.velocity,atmosphereVelocity),speed=length(airVelocity),q=.5*rho*speed*speed;s.maxQ=Math.max(s.maxQ,q);
  const forward=unit(rotate(s.orientation,{x:0,y:1,z:0})),flightDirection=speed>1?unit(airVelocity):forward,cosAoA=Math.max(-1,Math.min(1,dot(forward,flightDirection))),aoa=Math.acos(cosAoA);
  const throttle=Math.max(0,Math.min(1,input.throttle)),active=v.engines?.filter(e=>e.stage>0&&e.stage<=s.currentStage)??[],hasManifest=Array.isArray(v.engines),hasFuelPools=hasManifest&&!!v.fuelPools?.length;
  let thrustKN=v.thrustKN,mdot=v.thrustKN*1000/(v.ispSeconds*G0),engineMount=v.engineMountM??{x:0,y:-.55,z:0};
  if(hasManifest&&hasFuelPools){
   const pools=s.fuelPoolsTonnes??{},flowByPool=new Map<string,number>();
   for(const engine of active)if(engine.fuelGroup)flowByPool.set(engine.fuelGroup,(flowByPool.get(engine.fuelGroup)??0)+engine.thrustKN*1000/(engine.ispSeconds*G0));
   const fractions=new Map<FlightEngine,number>();
   for(const engine of active)fractions.set(engine,engine.fuelGroup?(pools[engine.fuelGroup]??0)>0?1:0:0);
   for(const [id,flow] of flowByPool){const required=flow*throttle*dt/1000,available=Math.max(0,pools[id]??0),fraction=required>0?Math.min(1,available/required):1;for(const engine of active)if(engine.fuelGroup===id)fractions.set(engine,fraction);pools[id]=Math.max(0,available-required*fraction);}
   thrustKN=active.reduce((sum,engine)=>sum+engine.thrustKN*(fractions.get(engine)??0),0);
   mdot=active.reduce((sum,engine)=>sum+engine.thrustKN*1000/(engine.ispSeconds*G0)*(fractions.get(engine)??0),0);
   const weightedMount=active.reduce((sum,engine)=>{const weight=engine.thrustKN*(fractions.get(engine)??0);return{x:sum.x+(engine.mountM?.x??0)*weight,y:sum.y+(engine.mountM?.y??0)*weight,z:sum.z+(engine.mountM?.z??0)*weight};},{x:0,y:0,z:0}),weight=active.reduce((sum,engine)=>sum+engine.thrustKN*(fractions.get(engine)??0),0);
   if(weight>0)engineMount={x:weightedMount.x/weight,y:weightedMount.y/weight,z:weightedMount.z/weight};
   s.fuelPoolsTonnes=pools;this.syncFuelTelemetry();
  }else if(hasManifest){thrustKN=active.reduce((sum,e)=>sum+e.thrustKN,0);mdot=active.reduce((sum,e)=>sum+e.thrustKN*1000/(e.ispSeconds*G0),0);if(s.fuelTonnes>0)s.fuelTonnes-=Math.min(s.fuelTonnes,mdot*throttle*dt/1000);}
  else if(s.fuelTonnes>0)s.fuelTonnes-=Math.min(s.fuelTonnes,mdot*throttle*dt/1000);
  const thrust=thrustKN>0&&(hasFuelPools||s.fuelTonnes>0)?thrustKN*1000*throttle:0;
  const gimbalAngle=6*Math.PI/180,gimbalPitch=Math.max(-1,Math.min(1,input.pitch))*gimbalAngle,gimbalYaw=Math.max(-1,Math.min(1,input.yaw??0))*gimbalAngle,localThrustDirection=unit({x:Math.sin(gimbalYaw)*Math.cos(gimbalPitch),y:Math.cos(gimbalYaw)*Math.cos(gimbalPitch),z:-Math.sin(gimbalPitch)}),thrustForce=scale(rotate(s.orientation,localThrustDirection),thrust),cg=v.centerOfMassM??{x:0,y:0,z:0},engineLever=sub(engineMount,cg),engineGimbalTorque=rotate(s.orientation,cross(engineLever,scale(localThrustDirection,thrust)));
  const temperature=altitude<11000?288.15-.0065*Math.max(0,altitude):216.65,soundSpeed=Math.sqrt(1.4*287.05287*Math.max(150,temperature)),mach=speed/Math.max(1,soundSpeed),baseFirst=dot(forward,flightDirection)<0,dragCurve=v.aeroTable?(baseFirst?v.aeroTable.baseAxial:v.aeroTable.axial):undefined,dragCoefficient=dragCurve?atMach(v.aeroTable!,dragCurve,mach):v.dragCoefficient,liftSlope=v.aeroTable?(baseFirst?v.aeroTable.baseNormalSlope:atMach(v.aeroTable,v.aeroTable.normalSlope,mach)):v.liftSlope;
  const sideDrag=v.aeroTable?v.aeroTable.planformArea*v.aeroTable.crossflowEta*1.2*Math.sin(aoa)**2:0,dragMagnitude=q*(v.referenceArea*dragCoefficient+sideDrag),drag= speed>1?scale(flightDirection,-dragMagnitude):{x:0,y:0,z:0};
  const liftDirection=aerodynamicNormalForceDirection(forward,flightDirection),liftMagnitude=q*v.referenceArea*liftSlope*Math.min(.7,aoa);
  const aero=add(drag,scale(liftDirection,liftMagnitude));
  const stages=(list:number[]|undefined,total:number)=>list?list.filter(n=>n>0&&n<=s.currentStage).length:total;
  const rcsTotal=v.rcsStages?.length??((v.rcsThrustKN??0)>0?1:0),rcsActive=stages(v.rcsStages,rcsTotal),rcsScale=rcsTotal?rcsActive/rcsTotal:0,rx=Math.max(-1,Math.min(1,input.translateX??0)),ry=Math.max(-1,Math.min(1,input.translateY??0)),rz=Math.max(-1,Math.min(1,input.translateZ??0)),rcsEnabled=(v.rcsThrustKN??0)>0&&s.rcsFuelTonnes>0&&rcsActive>0;
  const rcsLocal={x:rx,y:ry,z:rz},rcsDirection=length(rcsLocal)>0?unit(rotate(s.orientation,rcsLocal)):{x:0,y:0,z:0},rcsForce=rcsEnabled?scale(rcsDirection,(v.rcsThrustKN??0)*1000*rcsScale):{x:0,y:0,z:0};
  const mass=Math.max(1,(v.dryMassTonnes+s.fuelTonnes+s.rcsFuelTonnes)*1000),acceleration=add(gravity,scale(add(add(thrustForce,rcsForce),aero),1/mass));
  const radial=unit(s.position),radialAcceleration=dot(acceleration,radial);
  if(onLaunchRail){
   // Integrate launch-rail motion in the pad's rotating radial frame. Rebuilding
   // position from the exact Earth-rotated pad direction prevents tiny lateral
   // errors from accumulating while the vehicle is held or riding the rail.
   const padDirection=unit(rotate(earthRotationAt(s.elapsed),{x:1,y:0,z:0}));
   const radialSpeed=dot(sub(s.velocity,atmosphereVelocity),padDirection);
   const nextRadialSpeed=radialSpeed+radialAcceleration*dt;
   const heldOnPad=nextRadialSpeed<=1e-8&&altitude<=padAltitude+.05;
   const nextAltitude=heldOnPad?padAltitude:Math.max(padAltitude,altitude+nextRadialSpeed*dt);
   const nextDirection=unit(rotate(earthRotationAt(s.elapsed+dt),{x:1,y:0,z:0}));
   s.position=scale(nextDirection,EARTH_RADIUS+nextAltitude);
   const nextAtmosphereVelocity=scale(cross(EARTH_SPIN_AXIS,s.position),EARTH_ROTATION_RATE);
   s.velocity=add(nextAtmosphereVelocity,heldOnPad?{x:0,y:0,z:0}:scale(nextDirection,nextRadialSpeed));
   if(nextAltitude-padAltitude>=railLength){this.hasClearedPad=true;this.launchReleaseElapsed=s.elapsed+dt;}
  }else{s.velocity=add(s.velocity,scale(acceleration,dt));s.position=add(s.position,scale(s.velocity,dt));}
  const pitch=Math.max(-1,Math.min(1,input.pitch)),yaw=Math.max(-1,Math.min(1,input.yaw??0)),roll=Math.max(-1,Math.min(1,input.roll??0));
  const wheelCount=v.reactionWheelStages?.length??((v.reactionWheelTorque??0)>0?1:0),wheelScale=wheelCount?stages(v.reactionWheelStages,wheelCount)/wheelCount:0,surfaceCount=v.controlSurfaceStages?.length??((v.controlSurfaceAuthority??0)>0?1:0),surfaceScale=surfaceCount?stages(v.controlSurfaceStages,surfaceCount)/surfaceCount:0;
  const rcsUse=rcsEnabled?Math.min(1,Math.hypot(rx,ry,rz)+Math.hypot(pitch,yaw,roll)*.35):0,rcsTorque=(v.rcsTorque??0)*rcsScale,torque=(v.reactionWheelTorque??0)*wheelScale,airTorque=(v.controlSurfaceAuthority??0)*surfaceScale*q*.00002;
  const cpStation=v.aeroTable?atMach(v.aeroTable,v.aeroTable.cpX,mach):0,aeroLever=rotate(s.orientation,aerodynamicCenterOfPressureLever(cpStation,cg.y)),aeroLiftForce=scale(liftDirection,liftMagnitude),aeroMoment=aerodynamicRestoringMoment(cross(aeroLever,aeroLiftForce));
  const localTorque={x:pitch*(torque+rcsTorque+airTorque),y:roll*(torque+rcsTorque+airTorque),z:yaw*(torque+rcsTorque+airTorque)},pilotTorque=add(rotate(s.orientation,localTorque),engineGimbalTorque),steeredAeroMoment=preserveSteeringAuthority(pilotTorque,aeroMoment),worldTorque=add(pilotTorque,steeredAeroMoment),inertia=Math.max(.01,v.inertia*mass);
  if(onLaunchRail){s.angularVelocity={x:0,y:0,z:0};s.orientation=normalizeQ(qmul(earthRotationAt(s.elapsed+dt),EARTH_LAUNCH_ORIENTATION));}
  else{const releaseBlend=this.launchReleaseElapsed===null?1:Math.max(0,Math.min(1,(s.elapsed-this.launchReleaseElapsed+.5*dt)/.6));s.angularVelocity=add(s.angularVelocity,scale(worldTorque,dt*releaseBlend/inertia));s.angularVelocity=scale(s.angularVelocity,Math.exp(-1.25*dt));s.angularVelocity=limitMagnitude(s.angularVelocity,1.5);s.orientation=integrateOrientation(s.orientation,s.angularVelocity,dt);}
  if(rcsUse>0){const force=(v.rcsThrustKN??0)*1000*rcsScale,used=Math.min(s.rcsFuelTonnes,force/(RCS_ISP*G0)*rcsUse*dt/1000);s.rcsFuelTonnes-=used;}
  s.elapsed+=dt;this.syncTelemetry();
  const contactRadius=EARTH_RADIUS+(v.spawnClearanceM??.5);if(!onLaunchRail&&length(s.position)<=contactRadius){const radial=unit(s.position),surfaceVelocity=scale(cross(EARTH_SPIN_AXIS,s.position),EARTH_ROTATION_RATE),relativeVelocity=sub(s.velocity,surfaceVelocity),normalSpeed=dot(relativeVelocity,radial),tangent=sub(relativeVelocity,scale(radial,normalSpeed));if(normalSpeed< -18||length(tangent)>24||aoa>.9){s.crashed=true;s.impactSpeedMps=length(relativeVelocity);}else{s.landed=true;s.impactSpeedMps=0;}s.position=scale(radial,contactRadius);s.velocity=sub(s.velocity,scale(radial,normalSpeed));this.syncTelemetry();}
 }
}
