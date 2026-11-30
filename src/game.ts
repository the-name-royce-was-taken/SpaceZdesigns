import * as THREE from "three";
import type { WorldRecord } from "./worlds";
import { mountVehicleBuilder, partCatalog, partCost, engineVariants, isFairingKind, defaultFairingHeight, createEngineModel, createLandingLegModel, landingLegDeploymentAngle, engineGimbalRotation, partMassTonnes, setLandingLegDeployment, animateLandingLegModels, type BuildPart } from "./vehicle-builder-3d";
import { tankFuelCapacity } from "./vehicle-assembly";
import { prepareSpaceZFlight, landingLegBounds } from "./orbitlab/flight-preflight";
import { deleteBlueprint, exportBuildz, listBlueprints, renameBlueprint, saveBlueprint } from "./blueprints";
import { selectActiveCraft } from "./craft-selection";
import { EARTH_LAUNCH_ORIENTATION, EARTH_ROTATION_RATE, EARTH_SPIN_AXIS, earthRotationAt, FlightSimulator, type FlightState, type VehiclePhysics } from "./flight-physics";
import { FLIGHT_CAMERA_INITIAL_DISTANCE_METRES, FLIGHT_CAMERA_MAX_DISTANCE_METRES, FLIGHT_CAMERA_MIN_DISTANCE_METRES, flightCameraDistance } from "./flight-camera";
import { listActivationGroups, normalizeActivationAssignments, partActivationGroup } from "./activation";
import { CAREER_ACHIEVEMENTS, getNewCareerAchievements, type CareerEvent } from "./career";
import { formatDuration } from "./orbital";
import { removeCrashedFlightSaves } from "./flight-history";
import { connectedPartComponents } from "./assembly-components";
import { AU, G, SOLAR_SYSTEM, ephemerisAt, hohmannTransferWindow, secondsUntilPhase } from "./celestial";
import { rocketTrackingCameraDistance, rocketTrackingMarkerSize } from "./tracking-camera";
const bodies=[["Mercury","TERRESTRIAL",2439.7,3.7,"#aaa59c",57900000,"The innermost rocky planet."],["Venus","TERRESTRIAL",6051.8,8.87,"#d6b58b",108200000,"A dense, hot atmosphere above a rocky surface."],["Earth","HOME WORLD",6371,9.81,"#4e9bd0",149597871,"Blue oceans, familiar atmosphere, and the launch site."],["Luna","MOON",1737.4,1.62,"#b8b9c2",384400,"Earth’s natural satellite."],["Mars","TERRESTRIAL",3389.5,3.71,"#c87855",227900000,"A cold desert world with a thin atmosphere."],["Phobos","MARTIAN MOON",11.267,.0057,"#9a806d",9376,"A small, irregular moon orbiting close to Mars."],["Jupiter","GAS GIANT",69911,24.79,"#d5ae83",778600000,"A giant world with immense storms."],["Europa","ICY MOON",1560.8,1.31,"#d9d4c2",671100,"An ice-covered moon orbiting Jupiter."],["Saturn","GAS GIANT",58232,10.44,"#d8bd86",1433500000,"A ringed giant surrounded by an extraordinary moon system."],["Titan","ICY MOON",2574.7,1.35,"#c58d53",1221870,"A hazy moon orbiting Saturn."],["Uranus","ICE GIANT",25362,8.69,"#8dcbd0",2871000000,"A distant ice giant with an extreme axial tilt."],["Neptune","ICE GIANT",24622,11.15,"#557fd5",4495000000,"A deep-blue ice giant at the edge of the planetary system."]] as const;
type Craft={name:string;parts:BuildPart[]};
type SavedFlight={kind:"spacez-flight-record";id:string;craftName:string;state:FlightState;vehicle:VehiclePhysics;throttle:number;pitch:number;savedAt:string;status:"in-flight"|"landed"};
type LegacySavedFlight={kind:"spacez-flight-save";craftName:string;state:FlightState;vehicle:VehiclePhysics;throttle:number;pitch:number;savedAt:string};
type FlightMission=SavedFlight|LegacySavedFlight;
interface Host{getWorld:()=>WorldRecord|null;setWorld:(w:WorldRecord)=>Promise<void>;toast:(m:string,k?:"success"|"error")=>void;navigate:(action:string)=>void}
const starterParts=():BuildPart[]=>[{kind:"capsule",x:0,y:1.885,z:0},{kind:"tank",x:0,y:.96,z:0,topRadius:.44,bottomRadius:.44,height:.96},{kind:"engine",x:0,y:0,z:0}];
let host:Host,craft:Craft={name:"Pioneer I",parts:starterParts()};
let builder:{dispose:()=>void;replaceParts:(parts:BuildPart[])=>boolean}|null=null,sim:FlightSimulator|null=null,simWorldId:string|null=null,activeFlightId:string|null=null,flightFrame=0,flightRenderer:THREE.WebGLRenderer|null=null,trackingFrame=0,trackingRenderer:THREE.WebGLRenderer|null=null,flightResizeObserver:ResizeObserver|null=null,trackingResizeObserver:ResizeObserver|null=null,flightInputCleanup:(()=>void)|null=null,lastFrame=0,currentThrottle=0,currentPitch=0;
const $=<T extends HTMLElement>(s:string,r:ParentNode=document)=>{const e=r.querySelector<T>(s);if(!e)throw Error("Missing game element "+s);return e};
const esc=(s:string)=>s.replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]!));
const world=()=>host.getWorld();
function createFlightEarthTexture(){
 const canvas=document.createElement("canvas");canvas.width=2048;canvas.height=1024;
 const ctx=canvas.getContext("2d");if(!ctx)throw new Error("Could not create the flight Earth texture.");
 const ocean=ctx.createLinearGradient(0,0,0,1024);ocean.addColorStop(0,"#174c70");ocean.addColorStop(.48,"#267fa2");ocean.addColorStop(1,"#0d4568");ctx.fillStyle=ocean;ctx.fillRect(0,0,2048,1024);
 ctx.strokeStyle="rgba(180,220,225,.12)";ctx.lineWidth=1;
 for(let x=0;x<=2048;x+=128){ctx.beginPath();ctx.moveTo(x,0);ctx.lineTo(x,1024);ctx.stroke();}
 for(let y=0;y<=1024;y+=128){ctx.beginPath();ctx.moveTo(0,y);ctx.lineTo(2048,y);ctx.stroke();}
 const land=(points:number[][],fill="#78945d")=>{ctx.beginPath();points.forEach(([x,y],i)=>i?ctx.lineTo(x!,y!):ctx.moveTo(x!,y!));ctx.closePath();ctx.fillStyle=fill;ctx.fill();ctx.strokeStyle="#c0b27f";ctx.lineWidth=5;ctx.stroke();};
 // Broad African landmass is deliberately centered beneath the launch longitude (u=.5).
 land([[1000,350],[1050,360],[1090,405],[1110,455],[1090,500],[1075,555],[1040,615],[1010,680],[980,650],[965,595],[945,555],[950,505],[930,465],[955,420]],"#8d9c62");
 land([[965,345],[990,315],[1035,300],[1070,320],[1090,350],[1060,375],[1010,365]],"#a0a77a");
 land([[1095,445],[1145,455],[1180,490],[1160,530],[1120,520],[1090,490]],"#b19b69");
 land([[890,390],[925,355],[955,365],[970,410],[955,445],[925,450],[895,430]],"#819b68");
 land([[790,285],[835,245],[900,250],[940,285],[935,330],[900,350],[855,330],[815,345],[780,320]],"#8e9c6b");
 land([[840,470],[875,490],[890,540],[875,610],[850,690],[820,755],[795,720],[800,650],[785,590],[800,530]],"#8c9b68");
 land([[1190,280],[1240,245],[1320,255],[1390,285],[1450,315],[1490,365],[1455,410],[1395,420],[1350,390],[1300,415],[1250,385],[1200,340]],"#8c9b69");
 land([[1440,500],[1480,480],[1520,500],[1535,540],[1500,565],[1460,550]],"#a79a6b");
 land([[1510,650],[1570,625],[1630,640],[1660,685],[1620,725],[1560,720]],"#899b69");
 land([[180,700],[360,680],[520,700],[690,750],[760,810],[710,860],[560,875],[410,850],[280,820]],"#829765");
 ctx.strokeStyle="rgba(224,207,151,.22)";ctx.lineWidth=3;
 for(let i=0;i<24;i++){const x=950+(i%6)*22,y=410+Math.floor(i/6)*48;ctx.beginPath();ctx.moveTo(x,y);ctx.quadraticCurveTo(x+18,y+10,x+10,y+27);ctx.stroke();}
 // Add low-amplitude bathymetry and terrain variation without relying on remote image assets.
 const pixels=ctx.getImageData(0,0,2048,1024),data=pixels.data;
 for(let y=0;y<1024;y++)for(let x=0;x<2048;x++){const i=(y*2048+x)*4,r=data[i]??0,g=data[i+1]??0,b=data[i+2]??0,n=(Math.sin(x*.071+Math.sin(y*.031)*2.1)+Math.cos(y*.093+x*.017)+Math.sin((x+y)*.041))*.5,land=g>r*.98&&g>b*.92,amount=land?n*8:n*4;data[i]=Math.max(0,Math.min(255,r+amount*.72));data[i+1]=Math.max(0,Math.min(255,g+amount));data[i+2]=Math.max(0,Math.min(255,b+amount*.62));}
 ctx.putImageData(pixels,0,0);
 // Mountain chains and broad terrain relief.
 ctx.save();ctx.globalAlpha=.24;ctx.lineCap="round";
 for(let i=0;i<44;i++){const x=820+(i%11)*29,y=360+Math.floor(i/11)*65;ctx.beginPath();ctx.moveTo(x,y);ctx.bezierCurveTo(x+18,y-24,x+22,y+31,x+44,y+7);ctx.strokeStyle=i%3===0?"#e5d7a4":"#344f39";ctx.lineWidth=i%3===0?5:3;ctx.stroke();}
 ctx.restore();
 const texture=new THREE.CanvasTexture(canvas);texture.colorSpace=THREE.SRGBColorSpace;texture.anisotropy=8;texture.needsUpdate=true;return texture;
}
function createFlightCloudTexture(){
 const canvas=document.createElement("canvas");canvas.width=2048;canvas.height=1024;const ctx=canvas.getContext("2d");if(!ctx)throw new Error("Could not create the flight cloud texture.");
 ctx.clearRect(0,0,2048,1024);
 // Build broad, soft cloud decks from overlapping radial puffs rather than thin line strokes.
 for(let i=0;i<230;i++){
  const x=(i*137.5+Math.sin(i*1.7)*85)%2048,y=(i*83.7+Math.sin(i*.73)*120+1024)%1024,rx=24+(i%9)*15,ry=9+(i%6)*8;
  const gradient=ctx.createRadialGradient(x,y,1,x,y,rx);
  gradient.addColorStop(0,"rgba(250,253,255,"+(0.12+(i%5)*.025)+")");
  gradient.addColorStop(.55,"rgba(235,245,250,"+(0.075+(i%4)*.018)+")");
  gradient.addColorStop(1,"rgba(225,239,247,0)");
  ctx.fillStyle=gradient;ctx.beginPath();ctx.ellipse(x,y,rx,ry,(i%7)*.12,0,Math.PI*2);ctx.fill();
  for(let j=0;j<3;j++){const ox=x+(j-1)*rx*.42,oy=y+Math.sin(i+j)*ry*.25;ctx.fillStyle="rgba(245,250,253,"+(0.035+(i%3)*.012)+")";ctx.beginPath();ctx.ellipse(ox,oy,rx*.42,ry*.72,(i%5)*.1,0,Math.PI*2);ctx.fill();}
 }
 const texture=new THREE.CanvasTexture(canvas);texture.colorSpace=THREE.SRGBColorSpace;texture.anisotropy=8;return texture;
}
function createFlightGroundTexture(){
 const canvas=document.createElement("canvas");canvas.width=1024;canvas.height=1024;const ctx=canvas.getContext("2d");if(!ctx)throw new Error("Could not create the ground texture.");
 const image=ctx.createImageData(1024,1024),data=image.data;
 for(let y=0;y<1024;y++)for(let x=0;x<1024;x++){
  const i=(y*1024+x)*4,coarse=Math.sin(x*.014+Math.sin(y*.009)*2.4)+Math.cos(y*.019-x*.006),fine=Math.sin(x*.19+y*.13)*.5+Math.cos(y*.23-x*.17)*.5,grain=Math.sin((x*127.1+y*311.7)*.017);
  const ridge=Math.max(0,Math.sin((x+y*.28)*.012+Math.sin(y*.018)*2)),n=coarse*9+fine*5+grain*4+ridge*7;
  data[i]=Math.max(0,Math.min(255,94+n));data[i+1]=Math.max(0,Math.min(255,91+n*.9));data[i+2]=Math.max(0,Math.min(255,67+n*.62));data[i+3]=255;
 }
 ctx.putImageData(image,0,0);
 // Scrub patches, dry drainage channels and a visible launch-site service road.
 for(let i=0;i<340;i++){const x=(i*197.3)%1024,y=(i*317.9+Math.sin(i)*45)%1024,r=3+(i%11)*1.8;ctx.fillStyle=i%4===0?"rgba(52,78,49,.22)":"rgba(190,166,111,.13)";ctx.beginPath();ctx.ellipse(x,y,r*1.8,r,(i%9)*.2,0,Math.PI*2);ctx.fill();}
 ctx.strokeStyle="rgba(190,177,139,.42)";ctx.lineWidth=20;ctx.beginPath();ctx.moveTo(0,690);ctx.bezierCurveTo(280,640,430,820,640,690);ctx.bezierCurveTo(790,610,900,590,1024,510);ctx.stroke();
 ctx.strokeStyle="rgba(54,61,54,.48)";ctx.lineWidth=8;ctx.beginPath();ctx.moveTo(0,690);ctx.bezierCurveTo(280,640,430,820,640,690);ctx.bezierCurveTo(790,610,900,590,1024,510);ctx.stroke();
 ctx.fillStyle="rgba(198,185,145,.58)";ctx.beginPath();ctx.arc(512,512,88,0,Math.PI*2);ctx.fill();ctx.strokeStyle="rgba(75,81,67,.8)";ctx.lineWidth=12;ctx.stroke();
 ctx.strokeStyle="rgba(218,210,178,.65)";ctx.lineWidth=5;for(let i=0;i<8;i++){const a=i*Math.PI/4;ctx.beginPath();ctx.moveTo(512+Math.cos(a)*105,512+Math.sin(a)*105);ctx.lineTo(512+Math.cos(a)*230,512+Math.sin(a)*230);ctx.stroke();}
 const texture=new THREE.CanvasTexture(canvas);texture.colorSpace=THREE.SRGBColorSpace;texture.anisotropy=8;return texture;
}
function createLaunchPadTexture(){
 const canvas=document.createElement("canvas");canvas.width=1024;canvas.height=1024;
 const ctx=canvas.getContext("2d");if(!ctx)throw new Error("Could not create the launch pad texture.");
 const image=ctx.createImageData(1024,1024),data=image.data;
 for(let y=0;y<1024;y++)for(let x=0;x<1024;x++){
  const i=(y*1024+x)*4;
  const noise=Math.sin(x*.071+Math.sin(y*.037)*2.1)*1.15+Math.cos(y*.083-x*.029)*.85+Math.sin((x*73.1+y*151.7)*.013)*.65;
  data[i]=Math.max(0,Math.min(255,112+noise));
  data[i+1]=Math.max(0,Math.min(255,119+noise));
  data[i+2]=Math.max(0,Math.min(255,123+noise));
  data[i+3]=255;
 }
 ctx.putImageData(image,0,0);
 // Subtle expansion joints and a restrained central touchdown target are baked
 // into the same texture, avoiding overlapping meshes and z-fighting.
 ctx.strokeStyle="rgba(42,55,62,.16)";ctx.lineWidth=3;
 for(const offset of [160,320,704,864]){
  ctx.beginPath();ctx.moveTo(offset,0);ctx.lineTo(offset,1024);ctx.stroke();
  ctx.beginPath();ctx.moveTo(0,offset);ctx.lineTo(1024,offset);ctx.stroke();
 }
 ctx.strokeStyle="rgba(226,231,228,.48)";ctx.lineWidth=7;
 ctx.beginPath();ctx.arc(512,512,190,0,Math.PI*2);ctx.stroke();
 ctx.beginPath();ctx.arc(512,512,214,0,Math.PI*2);ctx.stroke();
 ctx.strokeStyle="rgba(226,231,228,.36)";ctx.lineWidth=6;
 for(let i=0;i<4;i++){const a=i*Math.PI/2;ctx.beginPath();ctx.moveTo(512+Math.cos(a)*235,512+Math.sin(a)*235);ctx.lineTo(512+Math.cos(a)*390,512+Math.sin(a)*390);ctx.stroke();}
 const texture=new THREE.CanvasTexture(canvas);texture.colorSpace=THREE.SRGBColorSpace;texture.anisotropy=8;return texture;
}
function metricsForParts(parts:readonly BuildPart[]){const entries=parts.map(part=>({part,spec:partCatalog.find(item=>item.kind===part.kind)!}));const mass=entries.reduce((n,e)=>n+partMassTonnes(e.part),0),fuel=entries.reduce((n,e)=>n+(e.part.kind==="tank"?tankFuelCapacity(e.part):e.spec.fuel),0),thrust=entries.reduce((n,e)=>n+(e.part.kind==="engine"?(engineVariants.find(engine=>engine.id===(e.part.engineType??"liquid"))?.thrustKN??0):e.spec.thrust),0),cost=entries.reduce((n,e)=>n+partCost(e.part.kind,e.part.engineType),0);return{mass,fuel,thrust,cost}}
function metrics(){return metricsForParts(craft.parts)}
async function save(){const w=world();if(!w)throw new Error("Select a world before saving a vehicle.");const list=((w.state.craft??[]) as Craft[]).filter(c=>c.name!==craft.name);const savedCraft=structuredClone(craft);savedCraft.parts=normalizeActivationAssignments(savedCraft.parts);list.unshift(savedCraft);w.state.craft=list;(w.state as typeof w.state & {activeCraftName?:string}).activeCraftName=savedCraft.name;w.updatedAt=new Date().toISOString();await host.setWorld(w)}
function makeFlightId(){return globalThis.crypto?.randomUUID?.()??("flight-"+Date.now().toString(36)+"-"+Math.random().toString(36).slice(2,10))}
function isFlightMission(entry:unknown):entry is FlightMission{if(!entry||typeof entry!=="object")return false;const item=entry as {kind?:string;craftName?:string;state?:FlightState;vehicle?:VehiclePhysics;savedAt?:string};return(item.kind==="spacez-flight-record"||item.kind==="spacez-flight-save")&&typeof item.craftName==="string"&&!!item.state&&!!item.vehicle&&typeof item.savedAt==="string"}
function missionKey(mission:FlightMission,index:number){return "id" in mission?mission.id:mission.craftName+":"+mission.savedAt+":"+index}
function persistFlight(throttle:number,pitch:number,status:"in-flight"|"landed"="in-flight"){const w=world();if(!w||!sim||simWorldId!==w.id)return;activeFlightId??=makeFlightId();const id=activeFlightId,record:SavedFlight={kind:"spacez-flight-record",id,craftName:craft.name,state:structuredClone(sim.state),vehicle:structuredClone(sim.vehicle),throttle,pitch,savedAt:new Date().toISOString(),status};w.state.missions=[...(w.state.missions??[]).filter(entry=>!(entry&&typeof entry==="object"&&(entry as {kind?:string;id?:string}).kind==="spacez-flight-record"&&(entry as {id?:string}).id===id)),record];w.updatedAt=new Date().toISOString();void host.setWorld(w).catch(error=>host.toast(error instanceof Error?error.message:"Could not save flight progress.","error"))}
function clearFlightSave(){const w=world();if(!w)return;const previous=w.state.missions??[],next=removeCrashedFlightSaves(previous,activeFlightId);activeFlightId=null;if(next.length===previous.length)return;w.state.missions=next;w.updatedAt=new Date().toISOString();void host.setWorld(w).catch(error=>host.toast(error instanceof Error?error.message:"Could not update the flight save.","error"))}
function load(){const w=world(),a=(w?.state.craft??[]) as Craft[],activeName=(w?.state as {activeCraftName?:string}|undefined)?.activeCraftName,selected=selectActiveCraft(a,activeName);craft=selected?structuredClone(selected):{name:"Pioneer I",parts:starterParts()};if(craft.parts.every(p=>p.y===undefined)){if(craft.parts.length===3&&craft.parts[0]?.kind==="capsule"&&craft.parts[1]?.kind==="tank"&&craft.parts[2]?.kind==="engine"){craft.parts[0]!.y=1.885;craft.parts[1]!.y=.96;craft.parts[2]!.y=0;}else craft.parts.forEach((p,i)=>p.y=(craft.parts.length-1-i)*.96);}const activeWorld=world();if(activeWorld?.mode==="career"){const owned=new Set(activeWorld.state.purchasedParts??[]);for(const part of craft.parts){if(!part.id)part.id=globalThis.crypto?.randomUUID?.()??("legacy-"+Math.random().toString(36).slice(2));owned.add(part.id);}activeWorld.state.purchasedParts=[...owned];}}
function careerAchievementMarkup(){const w=world();if(!w||w.mode!=="career")return "";const unlocked=new Set(w.state.achievements??[]);const earned=CAREER_ACHIEVEMENTS.filter(item=>unlocked.has(item.id)).length;return `<section class="career-achievements"><div class="career-achievements-head"><b>CAREER ACHIEVEMENTS</b><span>${earned} / ${CAREER_ACHIEVEMENTS.length} COMPLETE</span></div><div class="career-achievement-list">${CAREER_ACHIEVEMENTS.map(item=>`<div class="career-achievement ${unlocked.has(item.id)?"unlocked":"locked"}"><span><b>${esc(item.name)}</b><small>${esc(item.description)}</small></span><strong>${item.reward.toLocaleString()} cr</strong></div>`).join("")}</div></section>`;}
function refreshCareerPanel(root:ParentNode){const panel=root.querySelector<HTMLElement>(".career-achievements");if(!panel)return;const w=world();if(!w||w.mode!=="career")return;const unlocked=new Set(w.state.achievements??[]);const earned=CAREER_ACHIEVEMENTS.filter(item=>unlocked.has(item.id)).length;const count=panel.querySelector(".career-achievements-head span");if(count)count.textContent=earned+" / "+CAREER_ACHIEVEMENTS.length+" COMPLETE";panel.querySelector(".career-achievement-list")!.innerHTML=CAREER_ACHIEVEMENTS.map(item=>`<div class="career-achievement ${unlocked.has(item.id)?"unlocked":"locked"}"><span><b>${esc(item.name)}</b><small>${esc(item.description)}</small></span><strong>${item.reward.toLocaleString()} cr</strong></div>`).join("");}
function awardCareerAchievements(state:FlightState,event?:CareerEvent,root?:ParentNode){const w=world();if(!w||w.mode!=="career")return;const unlocked=w.state.achievements??[];const earned=getNewCareerAchievements(state,unlocked,event);if(!earned.length)return;w.state.achievements=[...unlocked,...earned.map(item=>item.id)];const reward=earned.reduce((sum,item)=>sum+item.reward,0);w.state.credits+=reward;w.updatedAt=new Date().toISOString();const balance=root?.querySelector<HTMLElement>("#career-credits");if(balance)balance.textContent=w.state.credits.toLocaleString()+" cr";void host.setWorld(w).catch(error=>host.toast(error instanceof Error?error.message:"Could not save career rewards.","error"));refreshCareerPanel(root??document);host.toast(earned.length===1?`Achievement unlocked: ${earned[0]!.name} (+${reward.toLocaleString()} cr)`:`${earned.length} achievements unlocked (+${reward.toLocaleString()} cr)`);}
function purchaseCareerParts(parts:BuildPart[],root:ParentNode){const w=world();if(!w||w.mode!=="career")return true;const owned=new Set(w.state.purchasedParts??[]);const newParts=parts.filter(part=>!!part.id&&!owned.has(part.id));const cost=newParts.reduce((sum,part)=>sum+partCost(part.kind,part.engineType),0);if(w.state.credits<cost){host.toast(`Insufficient funds. Need ${cost.toLocaleString()} cr; balance is ${w.state.credits.toLocaleString()} cr.`,"error");return false;}if(!newParts.length)return true;for(const part of newParts)owned.add(part.id!);w.state.purchasedParts=[...owned];w.state.credits-=cost;w.updatedAt=new Date().toISOString();const balance=root.querySelector<HTMLElement>("#career-credits");if(balance)balance.textContent=w.state.credits.toLocaleString()+" cr";void host.setWorld(w).catch(error=>host.toast(error instanceof Error?error.message:"Could not save part purchase.","error"));host.toast(`Purchased ${newParts.length} part${newParts.length===1?"":"s"} for ${cost.toLocaleString()} cr.`);return true;}
function nav(v:string){host.navigate(v)}
export function renderGameScreen(name:string){if(name!=="hangar"){builder?.dispose();builder=null}if(name!=="flight"){if(name!=="tracking"){if(simWorldId===world()?.id&&sim&&!sim.state.crashed){if(!sim.state.landed)persistFlight(currentThrottle,currentPitch);sim=null;simWorldId=null;activeFlightId=null;}else if(simWorldId!==world()?.id){sim=null;simWorldId=null;activeFlightId=null;}}else if(sim&&simWorldId===world()?.id&&!sim.state.landed&&!sim.state.crashed){persistFlight(currentThrottle,currentPitch);}disposeFlightScene();}if(name!=="tracking")disposeTrackingScene();if(name==="home"||name==="worlds"||name==="settings")return;if(!world()){host.toast("Create or load a world first.","error");return}if(name==="hangar"){load();hangar()}if(name==="flight"){load();launchpad()}if(name==="tracking")tracking()}
function hangar(){
 builder?.dispose();const root=$("#hangar-content"),m=metrics();
 root.innerHTML=`<div class="immersive-toolbar"><button class="text-button" data-action="return-world">← WORLD SPACE CENTER</button><span class="panel-kicker">VEHICLE ASSEMBLY BUILDING / VAB-01</span><span class="live-tag">EDITOR READY</span></div>
 <section class="game-panel builder-panel vab-full-panel"><div class="game-panel-head"><div><span class="panel-kicker">CONSTRUCTION BAY / FULL-SCREEN EDITOR</span><h3>VEHICLE ASSEMBLY</h3></div><span class="live-tag">SNAP BUILD ACTIVE</span></div>
 <div class="vab-design-row"><label class="game-label">VEHICLE DESIGNATION<input id="craft-name" maxlength="32" value="${esc(craft.name)}"></label><div class="vehicle-readout vab-metrics"><div><small>WET MASS</small><b id="build-mass">${(m.mass+m.fuel*.001).toFixed(2)} t</b></div><div><small>PROPELLANT</small><b id="build-fuel">${m.fuel} u</b></div><div><small>MAX THRUST</small><b id="build-thrust">${m.thrust} kN</b></div><div><small>BUILD COST</small><b id="build-cost">${m.cost.toLocaleString()} cr</b></div>${world()?.mode==="career"?`<div><small>CAREER FUNDS</small><b id="career-credits">${world()!.state.credits.toLocaleString()} cr</b></div>`:""}</div></div>
 <div id="craft-3d-host"></div><div class="game-actions vab-save-row"><div class="game-actions vab-launch-actions"><button class="secondary-button compact" id="save-design">SAVE VEHICLE</button><button class="primary-button compact" id="save-launch">SAVE &amp; LAUNCH ↗</button></div><span class="game-hint">Save your design or save and head straight to the launch pad.</span></div></section>`;
 builder=mountVehicleBuilder($("#craft-3d-host",root),craft.parts,parts=>{craft.parts=parts;const v=metrics();$("#build-mass",root).textContent=(v.mass+v.fuel*.001).toFixed(2)+" t";$("#build-fuel",root).textContent=v.fuel+" u";$("#build-thrust",root).textContent=v.thrust+" kN";$("#build-cost",root).textContent=v.cost.toLocaleString()+" cr";},{purchase:parts=>purchaseCareerParts(parts,root)});
 $("#craft-name",root).onchange=e=>{craft.name=(e.currentTarget as HTMLInputElement).value.trim().slice(0,32)||"Untitled Vehicle"};
 const saveCurrentDesign=async()=>{craft.name=($("#craft-name",root) as HTMLInputElement).value.trim().slice(0,32)||"Untitled Vehicle";await save();};
 $("#save-design",root).onclick=async()=>{try{await saveCurrentDesign();host.toast("Vehicle saved to this world.");}catch(error){host.toast(error instanceof Error?error.message:"Vehicle save failed.","error");}};
 $("#save-launch",root).onclick=async()=>{try{await saveCurrentDesign();host.toast("Vehicle saved. Preparing launch.");nav("continue");}catch(error){host.toast(error instanceof Error?error.message:"Vehicle save failed.","error");}};

 const blueprintPanel=$("#vab-blueprints-panel",root),blueprintList=$("#vab-blueprints-list",root),blueprintToggle=$("#vab-blueprints-toggle",root) as HTMLButtonElement;
 const refreshBlueprints=async()=>{
  const records=await listBlueprints();
  blueprintList.innerHTML=records.length?records.map(record=>`<article class="vab-blueprint-row" data-blueprint-id="${esc(record.id)}"><div class="vab-blueprint-name" data-blueprint-name title="Double-click to rename">${esc(record.name)}</div><div class="vab-blueprint-actions"><button type="button" data-blueprint-action="download">DOWNLOAD</button><button type="button" data-blueprint-action="load">LOAD</button><button type="button" data-blueprint-action="overwrite">OVERWRITE</button><button type="button" data-blueprint-action="delete" class="danger">DELETE</button></div></article>`).join(""):`<div class="vab-blueprints-empty"><b>NO BLUEPRINTS SAVED</b><span>Use “New blueprint” to save this craft in this browser.</span></div>`;
  blueprintList.querySelectorAll<HTMLElement>("[data-blueprint-name]").forEach(label=>label.addEventListener("dblclick",()=>{
   const row=label.closest<HTMLElement>("[data-blueprint-id]");const id=row?.dataset.blueprintId;if(!id)return;
   const input=document.createElement("input");input.className="vab-blueprint-rename";input.maxLength=48;input.value=label.textContent??"";label.replaceWith(input);input.focus();input.select();
   let finished=false;const finish=async(save:boolean)=>{if(finished)return;finished=true;try{if(save&&input.value.trim())await renameBlueprint(id,input.value);await refreshBlueprints();}catch(error){host.toast(error instanceof Error?error.message:"Could not rename blueprint.","error");await refreshBlueprints();}};
   input.addEventListener("keydown",event=>{if(event.key==="Enter"){event.preventDefault();void finish(true);}if(event.key==="Escape")void finish(false);});
   input.addEventListener("blur",()=>void finish(true));
  }));
  blueprintList.querySelectorAll<HTMLButtonElement>("[data-blueprint-action]").forEach(button=>button.addEventListener("click",async()=>{
   const row=button.closest<HTMLElement>("[data-blueprint-id]");const id=row?.dataset.blueprintId;if(!id)return;
   const record=records.find(item=>item.id===id);if(!record)return;
   const action=button.dataset.blueprintAction;
   try{
    if(action==="download"){
     const bytes=exportBuildz(record.name,record.parts),blob=new Blob([bytes.slice().buffer as ArrayBuffer],{type:"application/zip"}),url=URL.createObjectURL(blob),anchor=document.createElement("a");
     anchor.href=url;anchor.download=`${record.name.replace(/[^a-z0-9-_ ]/gi,"").trim().replace(/\\s+/g,"-")||"SpaceZ-Blueprint"}.buildz`;document.body.append(anchor);anchor.click();anchor.remove();window.setTimeout(()=>URL.revokeObjectURL(url),1000);host.toast(`Downloaded ${record.name}.buildz`);
    }else if(action==="load"){
     const loadedCraft:Craft={name:record.name,parts:structuredClone(record.parts)};if(builder&&!builder.replaceParts(loadedCraft.parts))return;craft=loadedCraft;($("#craft-name",root) as HTMLInputElement).value=craft.name;
     const v=metrics();$("#build-mass",root).textContent=(v.mass+v.fuel*.001).toFixed(2)+" t";$("#build-fuel",root).textContent=v.fuel+" u";$("#build-thrust",root).textContent=v.thrust+" kN";$("#build-cost",root).textContent=v.cost.toLocaleString()+" cr";
     blueprintPanel.hidden=true;blueprintToggle.setAttribute("aria-expanded","false");host.toast(`Loaded blueprint: ${record.name}`);
    }else if(action==="overwrite"){
     await saveBlueprint(record.name,craft.parts,record.id);await refreshBlueprints();host.toast(`Overwrote ${record.name}`);
    }else if(action==="delete"){
     if(!window.confirm(`Delete blueprint “${record.name}”? This cannot be undone.`))return;
     await deleteBlueprint(record.id);await refreshBlueprints();host.toast(`Deleted ${record.name}`);
    }
   }catch(error){host.toast(error instanceof Error?error.message:"Blueprint action failed.","error");}
  }));
 };
 blueprintToggle.onclick=()=>{blueprintPanel.hidden=!blueprintPanel.hidden;blueprintToggle.setAttribute("aria-expanded",String(!blueprintPanel.hidden));if(!blueprintPanel.hidden)void refreshBlueprints().catch(error=>host.toast(error instanceof Error?error.message:"Could not read blueprints.","error"));};
 $("#vab-blueprints-close",root).onclick=()=>{blueprintPanel.hidden=true;blueprintToggle.setAttribute("aria-expanded","false");};
 $("#vab-blueprint-add",root).onclick=async()=>{
  const name=window.prompt("Name this blueprint:",craft.name);if(name===null)return;
  try{const record=await saveBlueprint(name,craft.parts);await refreshBlueprints();host.toast(`Saved blueprint: ${record.name}`);}
  catch(error){host.toast(error instanceof Error?error.message:"Could not save blueprint.","error");}
 };
}
function disposeFlightScene(){if(flightFrame)cancelAnimationFrame(flightFrame);flightFrame=0;flightInputCleanup?.();flightInputCleanup=null;flightResizeObserver?.disconnect();flightResizeObserver=null;flightRenderer?.dispose();flightRenderer=null;}
function disposeTrackingScene(){document.body.classList.remove("tracking-map-open");if(trackingFrame)cancelAnimationFrame(trackingFrame);trackingFrame=0;trackingResizeObserver?.disconnect();trackingResizeObserver=null;trackingRenderer?.dispose();trackingRenderer=null;}
function makeRocket(parts:BuildPart[]=craft.parts):THREE.Group{
 const g=new THREE.Group();
 const enginePlumes:THREE.Group[]=[];
 const engineGimbals:THREE.Group[]=[];
 const rcsPlumes:THREE.Mesh[]=[];
 const solarAssemblies:{group:number;partId:string;hinge:THREE.Group;deployed:boolean}[]=[];
 const activationParts:{group:number;kind:BuildPart["kind"];object:THREE.Group;plume?:THREE.Mesh;hinge?:THREE.Group}[]=[];
 const mat=(color:number,metalness=.25)=>new THREE.MeshStandardMaterial({color,roughness:.48,metalness,side:THREE.FrontSide});
 const add=(geometry:THREE.BufferGeometry,material:THREE.Material,x=0,y=0,z=0)=>{const mesh=new THREE.Mesh(geometry,material);mesh.position.set(x,y,z);mesh.castShadow=true;mesh.receiveShadow=true;g.add(mesh);return mesh};
 parts.forEach((p,i)=>{
  const y=p.y??(parts.length===3&&parts[0]?.kind==="capsule"&&parts[1]?.kind==="tank"&&parts[2]?.kind==="engine"?([1.885,.96,0][i]??0):(parts.length-1-i)*.96);
  const partChildStart=g.children.length;
  if(p.kind==="capsule"){
   add(new THREE.CylinderGeometry(.43,.49,.62,32,3,false),mat(0xe1e9ef,.4),p.x??0,y-.08,p.z??0);
   add(new THREE.ConeGeometry(.43,.52,32,3,false),mat(0xc7d4de,.36),p.x??0,y+.49,p.z??0);
   add(new THREE.SphereGeometry(.13,24,16),mat(0x45b6d5,.62),p.x??0,y+.02,(p.z??0)+.425);
  }else if(p.kind==="tank"){
   const top=p.topRadius??.44,bottom=p.bottomRadius??.44,height=p.height??.96;
   add(new THREE.CylinderGeometry(top,bottom,height,40,8,false),mat(0xc5d0d8,.4),p.x??0,y,p.z??0);
  }else if(p.kind==="nose-cone"||isFairingKind(p.kind)){
    const base=p.bottomRadius??.44,height=p.height??defaultFairingHeight(p.kind),color=partCatalog.find(item=>item.kind===p.kind)?.color??0x9bb6c9;
    const shell=mat(color,.35);
    if(p.kind==="nose-cone")add(new THREE.ConeGeometry(base,height,40,10),shell,p.x??0,y,p.z??0);
    else if(p.kind==="conical-fairing")add(new THREE.CylinderGeometry(.018,base,height,40,10),shell,p.x??0,y,p.z??0);
    else if(p.kind==="interstage-fairing")add(new THREE.CylinderGeometry(base*.78,base,height,40,2,true),shell,p.x??0,y,p.z??0);
    else {const points=Array.from({length:25},(_,i)=>{const t=i/24;return new THREE.Vector2(base*Math.sqrt(Math.max(0,1-t*t)),-height/2+t*height);});add(new THREE.LatheGeometry(points,40),shell,p.x??0,y,p.z??0);}
   }else if(p.kind==="airbrake"){
   add(new THREE.BoxGeometry(.7,.08,.5),mat(0xb78b68,.55),p.x??0,y,p.z??0);
  }else if(p.kind==="strake"){
   add(new THREE.BoxGeometry(.12,.8,.42),mat(0x7898ad,.45),p.x??0,y,p.z??0);
  }else if(p.kind==="side-decoupler"){
   add(new THREE.BoxGeometry(.72,.24,.3),mat(0xe0bd70,.55),p.x??0,y,p.z??0);
   add(new THREE.BoxGeometry(.12,.34,.38),mat(0x5d7483,.65),(p.x??0)+.28,y,p.z??0);
   add(new THREE.BoxGeometry(.12,.34,.38),mat(0xe0bd70,.55),(p.x??0)-.28,y,p.z??0);
  }else if(p.kind==="separator-thruster"){
   add(new THREE.BoxGeometry(.32,.22,.3),mat(0xb6c3cb,.65),p.x??0,y,p.z??0);
   for(const side of [-1,1])add(new THREE.CylinderGeometry(.07,.11,.22,16),mat(0xd88b62,.55),(p.x??0)+side*.2,y,p.z??0);
  }else if(p.kind==="fuel-line"){
   const endpoint=(id:string|undefined)=>{if(!id)return null;const index=parts.findIndex(part=>part.id===id&&part.kind==="tank");if(index<0)return null;const tank=parts[index]!;return new THREE.Vector3(tank.x??0,tank.y??(parts.length-1-index)*1.05,tank.z??0);};
   const start=endpoint(p.fuelLineStartId),end=endpoint(p.fuelLineEndId);
   if(start&&end){const delta=end.clone().sub(start),direction=delta.clone().normalize();const a=start.clone().add(direction.clone().multiplyScalar(.46)),b=end.clone().sub(direction.clone().multiplyScalar(.46));const mid=a.clone().add(b).multiplyScalar(.5);mid.y-=Math.min(.65,Math.max(.22,delta.length()*.18));const curve=new THREE.CatmullRomCurve3([a,a.clone().lerp(mid,.55),mid,b.clone().lerp(mid,.55),b]);add(new THREE.TubeGeometry(curve,32,.045,8,false),mat(0x65aeb4,.7));}
  }else if(p.kind==="engine"){const engine=engineVariants.find(e=>e.id===(p.engineType??"liquid"))??engineVariants[0]!;const engineModel=createEngineModel(engine.id);engineModel.position.set(p.x??0,y,p.z??0);g.add(engineModel);
    const nozzle=engineModel.userData.gimbalPivot as THREE.Group;const engineScale=engineModel.scale.x;
    const flame=new THREE.Group();flame.position.set(0,-.68/engineScale-nozzle.position.y,0);flame.scale.setScalar(1/engineScale);flame.userData.engineScale=engineScale;flame.rotation.x=Math.PI;flame.visible=false;flame.userData.stage=partActivationGroup(p)??Math.max(1,Math.floor(p.engineStage??1));flame.userData.engineExhaust=true;flame.userData.engineType=engine.id;
   const flameMaterial=(color:number,opacity:number)=>new THREE.MeshBasicMaterial({color,transparent:true,opacity,blending:THREE.AdditiveBlending,depthWrite:false,side:THREE.DoubleSide});
   const flameProfiles:Record<string,[number,number,number,number][] >={
    liquid:[[.30,1.45,0xff4b19,.28],[.20,1.12,0xff9a32,.56],[.105,.82,0xfff2cf,.88]],
    solid:[[.39,1.18,0xff3d12,.36],[.29,.98,0xff8a22,.62],[.16,.72,0xffe5a0,.9]],
    methalox:[[.25,1.55,0x287fff,.28],[.17,1.25,0x65caff,.52],[.085,.92,0xd8f5ff,.88]],
    hydrolox:[[.22,2.05,0x3d9cff,.2],[.14,1.72,0x8bdcff,.42],[.065,1.3,0xe5fbff,.8]],
    ion:[[.105,3.2,0x536bff,.16],[.065,2.65,0x55c9ff,.3],[.032,2.1,0xc7eaff,.56]]
   };
   const layers=flameProfiles[engine.id]??flameProfiles.liquid;
   layers.forEach(([radius,length,color,opacity],index)=>{const cone=new THREE.Mesh(new THREE.ConeGeometry(radius,length,32,3,false),flameMaterial(color,opacity));cone.position.y=length/2;cone.renderOrder=10+index;cone.userData.baseOpacity=opacity;flame.add(cone);});
   flame.userData.baseLength=engine.id==="hydrolox"?1.25:engine.id==="ion"?1.8:engine.id==="solid"?.9:1;
   nozzle.add(flame);enginePlumes.push(flame);engineGimbals.push(nozzle);
  }else if(p.kind==="separator"){
   add(new THREE.CylinderGeometry(.5,.5,.2,40,2,false),mat(0xd6b66d,.45),p.x??0,y,p.z??0);
   const sepRing=add(new THREE.TorusGeometry(.5,.032,10,40),mat(0xffd77c,.55),p.x??0,y+.09,p.z??0);sepRing.rotation.x=Math.PI/2;
  }else if(p.kind==="fin"||p.kind==="wing"||p.kind==="control"){
   const size=p.kind==="wing"?[1.7,.12,1.1]:p.kind==="fin"?[.9,.7,.18]:[1,.1,.42];
   add(new THREE.BoxGeometry(size[0],size[1],size[2]),mat(p.kind==="control"?0xd1a66b:0x759bb7,.32),p.x??0,y,p.z??0);
  }else if(p.kind==="solar"){
   const length=Math.max(.8,Math.min(8,p.solarLength??2.4)),deployed=p.solarDeployed===true;
   add(new THREE.BoxGeometry(.2,.12,.22),mat(0x8799a7,.65),p.x??0,y,p.z??0);
   
   const hinge=new THREE.Group();hinge.position.set((p.x??0)+.1,y,p.z??0);hinge.rotation.z=deployed?0:-Math.PI/2;
   const panel=new THREE.Mesh(new THREE.BoxGeometry(length,.035,.72),mat(0x2678a5,.62));panel.position.x=length/2;panel.castShadow=true;panel.receiveShadow=true;hinge.add(panel);
   const gridMaterial=mat(0x9be4f4,.35);for(let i=1;i<8;i++){const x=length*i/8,z=-.36+.72*i/8;const vertical=new THREE.Mesh(new THREE.BoxGeometry(.012,.004,.72),gridMaterial);vertical.position.set(x,.0195,0);hinge.add(vertical);const horizontal=new THREE.Mesh(new THREE.BoxGeometry(length,.004,.012),gridMaterial);horizontal.position.set(length/2,.0195,z);hinge.add(horizontal);}g.add(hinge);solarAssemblies.push({group:p.activationGroup??1,partId:p.id??"",hinge,deployed});
  }else if(p.kind==="dock"){
   add(new THREE.CylinderGeometry(.22,.28,.22,32,2,false),mat(0xb9c7d0,.78),p.x??0,y,p.z??0);
   const dockRing=add(new THREE.TorusGeometry(.22,.04,10,32),mat(0x5b768b,.72),p.x??0,y+.13,p.z??0);dockRing.rotation.x=Math.PI/2;
  }else if(p.kind==="landing-leg"){const landingLeg=createLandingLegModel(p.retracted!==false,landingLegDeploymentAngle(p));landingLeg.position.set(p.x??0,y,p.z??0);g.add(landingLeg);
   }else if(p.kind==="heat-shield"){
   const radius=p.radius??.62,thickness=p.thickness??.16,ablative=mat(0x9a6548,.08),rim=mat(0xc2a18a,.35);
   add(new THREE.CylinderGeometry(radius*.96,radius,thickness,32,2,false),ablative,p.x??0,y-thickness/2,p.z??0);
   const edge=add(new THREE.TorusGeometry(radius*.97,.025,6,32),rim,p.x??0,y-thickness-.002,p.z??0);edge.rotation.x=Math.PI/2;
   add(new THREE.CylinderGeometry(radius*.58,radius*.7,.012,32),mat(0x493d38,.05),p.x??0,y+.006,p.z??0);
  }else if(p.kind==="rover-wheel"){
   const radius=p.radius??.24,rubber=mat(0x26343d,.02),hub=mat(0x9aa8ad,.7);
   const tire=add(new THREE.CylinderGeometry(radius,radius,.18,16,1),rubber,(p.x??0),y-.12,p.z??0);tire.rotation.z=Math.PI/2;
   const rim=add(new THREE.CylinderGeometry(radius*.58,radius*.58,.19,12),hub,(p.x??0),y-.12,p.z??0);rim.rotation.z=Math.PI/2;
   for(let i=0;i<16;i++){const a=i*Math.PI/8;const lug=add(new THREE.BoxGeometry(.2,.045,.045),rubber,p.x??0,y-.12+Math.cos(a)*(radius+.006),(p.z??0)+Math.sin(a)*(radius+.006));lug.rotation.x=a;}
  }else if(p.kind==="rcs"){
   add(new THREE.BoxGeometry(.34,.22,.34),mat(0x899ba8,.72),p.x??0,y,p.z??0);
   for(let i=0;i<4;i++){const a=i*Math.PI/2,dx=Math.cos(a),dz=Math.sin(a),nozzle=add(new THREE.CylinderGeometry(.055,.075,.13,10),mat(0xb5c3ca,.78),(p.x??0)+dx*.18,y,(p.z??0)+dz*.18);nozzle.rotation.z=dz*.55;nozzle.rotation.x=dx*.55;
    const plume=new THREE.Mesh(new THREE.ConeGeometry(.055,.3,8),new THREE.MeshBasicMaterial({color:0x7ed7e9,transparent:true,opacity:.72,blending:THREE.AdditiveBlending,depthWrite:false}));plume.userData.rcsExhaust=true;plume.position.set((p.x??0)+dx*.27,y,(p.z??0)+dz*.27);plume.quaternion.setFromUnitVectors(new THREE.Vector3(0,1,0),new THREE.Vector3(dx,0,dz));plume.visible=false;plume.userData.stage=partActivationGroup(p)??Number.MAX_SAFE_INTEGER;g.add(plume);rcsPlumes.push(plume);
   }
  }else if(p.kind==="remote-control"||p.kind==="reaction-wheel"){
   const top=p.topRadius??.28,bottom=p.bottomRadius??.28,height=.28,half=height/2;
   const shell=mat(p.kind==="remote-control"?0x718fa0:0x9baab4,.68),trim=mat(p.kind==="remote-control"?0x29495b:0x344d5e,.8),detail=mat(p.kind==="remote-control"?0x4bb6d4:0xcbd5db,.55);
   add(new THREE.CylinderGeometry(top,bottom,height,32,4,false),shell,p.x??0,y,p.z??0);
   for(const [offset,radius] of [[-half,bottom],[half,top]] as const){const rim=add(new THREE.TorusGeometry(radius,.014,8,32),trim,p.x??0,y+offset,p.z??0);rim.rotation.x=Math.PI/2;}
   if(p.kind==="remote-control"){add(new THREE.CylinderGeometry(top*.22,top*.22,.018,16),detail,p.x??0,y+half+.009,p.z??0);for(let i=0;i<3;i++)add(new THREE.SphereGeometry(.018,8,6),mat([0x58d6ad,0xe7bd62,0x70aee0][i],.7),(p.x??0)+(i-1)*top*.32,y,(p.z??0)+bottom+.008);}
   else{add(new THREE.CylinderGeometry(Math.min(top,bottom)*.34,Math.min(top,bottom)*.34,.035,20),detail,p.x??0,y+half+.018,p.z??0);const ring=add(new THREE.TorusGeometry(Math.min(top,bottom)*.58,.018,8,32),trim,p.x??0,y+half+.02,p.z??0);ring.rotation.x=Math.PI/2;}
  }else if(p.kind==="wheel"){
   const leg=add(new THREE.CylinderGeometry(.055,.07,.72,16),mat(0x8999a5,.55),(p.x??0)+.12,y,(p.z??0));
   leg.rotation.z=-.22;
   const wheel=add(new THREE.CylinderGeometry(.2,.2,.12,24),mat(0x273542,.12),(p.x??0)+.3,y-.28,p.z??0);
   wheel.rotation.z=Math.PI/2;
  }else if(p.kind==="strut"){
   add(new THREE.BoxGeometry(.1,1,.1),mat(0xb7a88d,.62),p.x??0,y,p.z??0);
  }else if(p.kind==="structural-beam"){
   const bays=Math.max(1,Math.min(12,Math.round(p.structuralLength??3))),bayLength=.4,half=bays*bayLength/2,rail=.105,tube=.022;
   const steel=mat(0xaab8c2,.72),brace=mat(0x687d8d,.68);
   const bar=(start:THREE.Vector3,end:THREE.Vector3,radius:number,material:THREE.Material)=>{const delta=end.clone().sub(start),center=start.clone().add(end).multiplyScalar(.5),mesh=add(new THREE.CylinderGeometry(radius,radius,delta.length(),8),material,(p.x??0)+center.x,y+center.y,(p.z??0)+center.z);mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0,1,0),delta.normalize());};
   for(const x of [-rail,rail])for(const z of [-rail,rail])bar(new THREE.Vector3(x,-half,z),new THREE.Vector3(x,half,z),tube,steel);
   for(let bay=0;bay<=bays;bay++){const level=-half+bay*bayLength;for(const x of [-rail,rail])bar(new THREE.Vector3(x,level,-rail),new THREE.Vector3(x,level,rail),tube,steel);for(const z of [-rail,rail])bar(new THREE.Vector3(-rail,level,z),new THREE.Vector3(rail,level,z),tube,steel);}
   for(let bay=0;bay<bays;bay++){const y0=-half+bay*bayLength,y1=y0+bayLength;for(const z of [-rail,rail]){bar(new THREE.Vector3(-rail,y0,z),new THREE.Vector3(rail,y1,z),tube,brace);bar(new THREE.Vector3(rail,y0,z),new THREE.Vector3(-rail,y1,z),tube,brace);}for(const x of [-rail,rail]){bar(new THREE.Vector3(x,y0,-rail),new THREE.Vector3(x,y1,rail),tube,brace);bar(new THREE.Vector3(x,y0,rail),new THREE.Vector3(x,y1,-rail),tube,brace);}}
   for(const level of [-half,half])add(new THREE.BoxGeometry(.25,.035,.25),steel,p.x??0,y+level,p.z??0);
  }else if(p.kind==="structural-angle"){
   const steel=mat(0xd0a66d,.7);
   add(new THREE.BoxGeometry(.2,.2,.2),steel,p.x??0,y,p.z??0);
   add(new THREE.BoxGeometry(.16,.32,.16),steel,p.x??0,y+.22,p.z??0);
   add(new THREE.BoxGeometry(.32,.16,.16),steel,(p.x??0)+.22,y,p.z??0);
  }else if(p.kind==="structural-hub"){
   const steel=mat(0xc0ccd4,.72),dark=mat(0x607789,.68);
   add(new THREE.BoxGeometry(.22,.22,.22),steel,p.x??0,y,p.z??0);
   for(const [x,yOffset,z,axis] of [[0,.16,0,"y"],[0,-.16,0,"y"],[.16,0,0,"x"],[-.16,0,0,"x"],[0,0,.16,"z"],[0,0,-.16,"z"]] as [number,number,number,string][]){const socket=add(new THREE.CylinderGeometry(.09,.09,.12,8),dark,(p.x??0)+x,y+yOffset,(p.z??0)+z);if(axis==="x")socket.rotation.z=Math.PI/2;else if(axis==="z")socket.rotation.x=Math.PI/2;}
  }else{
   add(new THREE.BoxGeometry(.5,.3,.5),mat(p.kind==="battery"?0x879b78:0x9caeba,.45),p.x??0,y,p.z??0);
  }
  const partGroup=new THREE.Group();partGroup.userData.partId=p.id;partGroup.userData.partKind=p.kind;
  const meshes=g.children.slice(partChildStart);meshes.forEach(mesh=>partGroup.add(mesh));
  // Rebase craft-space meshes around the part origin before applying saved XYZ rotation.
  // Fuel lines are endpoint-routed and are not rigid part geometry.
  if(p.kind!=="fuel-line"){
   const pivot=new THREE.Vector3(p.x??0,y,p.z??0);
   for(const child of partGroup.children)child.position.sub(pivot);
   partGroup.position.copy(pivot);
   partGroup.rotation.set(p.rx??0,p.ry??0,p.rz??0);
  }
  g.add(partGroup);
  const assignedGroup=partActivationGroup(p);
  if(assignedGroup!==undefined){
   const action:{group:number;kind:BuildPart["kind"];object:THREE.Group;plume?:THREE.Mesh;hinge?:THREE.Group}={group:assignedGroup,kind:p.kind,object:partGroup};
   if(p.kind==="solar")action.hinge=solarAssemblies.find(panel=>panel.partId===p.id)?.hinge;
   if(p.kind==="separator-thruster"){
    const plume=new THREE.Mesh(new THREE.ConeGeometry(.13,.48,10),new THREE.MeshBasicMaterial({color:0xffa34d,transparent:true,opacity:.86}));
    plume.position.set(p.x??0,y-.36,p.z??0);plume.rotation.x=Math.PI;plume.visible=false;partGroup.add(plume);action.plume=plume;
   }
   activationParts.push(action);
  }
 });
 g.userData.enginePlumes=enginePlumes;
 g.userData.engineGimbals=engineGimbals;
 g.userData.rcsPlumes=rcsPlumes;
 g.userData.solarAssemblies=solarAssemblies;
 g.userData.activationParts=activationParts;
 return g;
}
function launchpad(){
 disposeFlightScene();const resumeExistingFlight=!!sim&&simWorldId===world()?.id&&!sim.state.landed&&!sim.state.crashed;if(!resumeExistingFlight){sim=null;simWorldId=null;activeFlightId=null;currentThrottle=0;currentPitch=0;}const activeWorld=world();if(activeWorld){const missions=activeWorld.state.missions??[],cleaned=removeCrashedFlightSaves(missions,null);if(cleaned.length!==missions.length){activeWorld.state.missions=cleaned;activeWorld.updatedAt=new Date().toISOString();void host.setWorld(activeWorld).catch(error=>host.toast(error instanceof Error?error.message:"Could not clean old crash records.","error"));}}const root=$("#flight-content");const components=connectedPartComponents(craft.parts);const activeComponent=components.find(component=>component.commandable&&component.parts.some(part=>part.kind==="engine"))??components.find(component=>component.commandable)??components.find(component=>component.parts.some(part=>part.kind==="engine"));const launchParts=activeComponent?.parts??craft.parts;let preflight:ReturnType<typeof prepareSpaceZFlight>;try{preflight=prepareSpaceZFlight(launchParts,craft.name);}catch(error){const message=error instanceof Error?error.message:"Vehicle preflight failed.";sim=null;simWorldId=null;root.innerHTML=`<section class="game-panel" style="max-width:760px;margin:12vh auto;padding:32px"><span class="panel-kicker">FLIGHT COMPUTER / PREFLIGHT ABORT</span><h2>VEHICLE NOT READY</h2><p>${esc(message)}</p><p>The flight scene was not loaded. Return to the VAB, correct the craft, and try again.</p><button class="primary-button" data-action="return-world">RETURN TO SPACE CENTER</button></section>`;host.toast(message,"error");return;}const preparedVehicle=preflight.vehicle,m=metricsForParts(launchParts);let spawnClearanceM=preparedVehicle.spawnClearanceM??.5,vehicleBottomClearanceM=.08;sim=null;simWorldId=null;
 const engineManifest=preparedVehicle.engines??[],activationGroups=preparedVehicle.activationGroups??listActivationGroups(launchParts);
 root.innerHTML=`<div class="flight-sim-shell">
 <canvas id="flight-3d-canvas" aria-label="Live 3D vehicle flight view"></canvas>
 <section id="flight-crash-menu" hidden style="position:absolute;inset:0;z-index:30;display:none;place-items:center;padding:24px;background:rgba(2,7,14,.78);backdrop-filter:blur(8px)"><div style="width:min(460px,100%);padding:30px;border:1px solid rgba(255,125,75,.55);border-radius:16px;background:rgba(12,20,31,.97);box-shadow:0 24px 90px rgba(0,0,0,.55);text-align:center"><span class="panel-kicker">FLIGHT TERMINATED / VEHICLE DESTROYED</span><h2 style="margin:12px 0;color:#fff">MISSION FAILED</h2><p style="color:#c5d0dc;line-height:1.6">The vehicle was destroyed on impact. Choose what to do next.</p><div style="display:grid;gap:10px;margin-top:22px"><button class="primary-button" id="crash-build">BUILD</button><button class="secondary-button" id="crash-relaunch">GO BACK TO LAUNCH</button><button class="secondary-button" id="crash-station">EXIT TO SPACE STATION</button></div></div></section>
 <div class="flight-topbar"><button class="flight-exit" data-action="return-world">← SPACE CENTER</button><span class="flight-title">FLIGHT OPERATIONS / ${esc(craft.name)}</span><span class="live-tag" id="flight-status">PAD READY</span></div>
 <div class="flight-hud-left"><div class="flight-hud-kicker">LIVE TELEMETRY</div><div class="flight-telemetry-grid">
 <div><small>ALTITUDE</small><b id="altitude">0.00 km</b></div><div><small>VERTICAL SPEED</small><b id="velocity">0.0 m/s</b></div>
 <div><small>HORIZONTAL SPEED</small><b id="horizontal-speed">0.0 m/s</b></div><div><small>PROPELLANT</small><b id="fuel">${m.fuel.toFixed(0)} u</b></div>
 <div><small>RCS PROPELLANT</small><b id="rcs-fuel">0.0 kg</b></div><div><small>DYNAMIC PRESSURE</small><b id="dynamic-pressure">0.0 kPa</b></div>
 <div><small>MAX-Q</small><b id="max-q">0.0 kPa</b></div><div><small>ATTITUDE</small><b id="angle">0.0°</b></div>
 </div><div class="flight-hud-note"><span>MISSION TIME</span><b id="mission-time">T+ 00:00</b><span>ENGINE GROUP</span><b id="engine-stage-readout">STAGE 0</b></div></div>
 <div class="flight-hud-right"><div class="flight-hud-kicker">VEHICLE SYSTEMS</div><div class="flight-system-line"><span>REACTION WHEELS</span><b>${craft.parts.some(p=>p.kind==="reaction-wheel")?"ONLINE":"NOT FITTED"}</b></div><div class="flight-system-line"><span>RCS THRUSTERS</span><b>${craft.parts.some(p=>p.kind==="rcs")?"ONLINE":"NOT FITTED"}</b></div><div class="flight-system-line"><span>CONTROL SURFACES</span><b>${craft.parts.some(p=>["wing","fin","control"].includes(p.kind))?"ONLINE":"NOT FITTED"}</b></div><div class="flight-system-line"><span>ATTITUDE CONTROL</span><b id="flight-mode">MANUAL INPUT ONLY</b></div>
 <div class="flight-hud-kicker flight-stage-heading">ACTIVATION GROUPS / E TO ACTIVATE NEXT</div><div class="flight-activation-list" id="flight-activation-list">${activationGroups.length?activationGroups.map(group=>`<div class="flight-activation-row"><span><b>GROUP ${group}</b><small>${launchParts.filter(part=>(partActivationGroup(part)??(part.kind==="engine"?1:undefined))===group).map(part=>part.kind==="engine"?"ENGINE":partCatalog.find(spec=>spec.kind===part.kind)?.name??part.kind).join(" · ")}</small></span><button class="secondary-button compact" data-flight-activation="${group}">ACTIVATE GROUP</button></div>`).join(""):"<small>NO GROUPS ASSIGNED — ASSIGN ENGINES IN THE VAB</small>"}</div>${careerAchievementMarkup()}</div>
 <div class="flight-bottom-controls"><div class="flight-control-row"><label>MAIN ENGINE THROTTLE <b id="throttle-value">0%</b><input id="throttle" type="range" min="0" max="100" value="${Math.round(currentThrottle*100)}"></label><label>ATTITUDE TRIM <b id="pitch-value">0°</b><input id="pitch" type="range" min="-30" max="30" value="${currentPitch}"></label>
 <button class="secondary-button compact" id="recover">RECOVER</button><button class="secondary-button compact" id="open-map">TRACKING MAP</button></div>
 <div class="flight-key-hints"><span><b>↑ / ↓</b> THROTTLE / IGNITION</span><span><b>← / →</b> RCS TRANSLATION</span><span><b>W / S</b> PITCH</span><span><b>A / D</b> YAW</span><span><b>Q / C</b> ROLL</span><span><b>E</b> ACTIVATE NEXT GROUP</span><span><b>DRAG</b> CAMERA ORBIT</span></div>
 <p id="flight-note">PREFLIGHT COMPLETE / build-specific mass, inertia, propulsion and aerodynamic model loaded.</p>
 </div></div>`;

 const canvas=$("#flight-3d-canvas",root) as HTMLCanvasElement,renderer=new THREE.WebGLRenderer({canvas,antialias:true,powerPreference:"low-power",logarithmicDepthBuffer:true});flightRenderer=renderer;renderer.setPixelRatio(Math.min(devicePixelRatio,1.5));renderer.setSize(canvas.clientWidth,canvas.clientHeight,false);
 const scene=new THREE.Scene();scene.background=new THREE.Color(0x050d18);
 const impactEffects:{mesh:THREE.Mesh;velocity:THREE.Vector3;life:number;duration:number;kind:"fire"|"smoke"|"spark"}[]=[];let explosionTriggered=false;
 const spawnImpactExplosion=(position:THREE.Vector3,impactSpeed:number)=>{
  const severity=Math.max(1,Math.min(3.5,impactSpeed/22));
  const core=new THREE.Mesh(new THREE.SphereGeometry(1,24,16),new THREE.MeshBasicMaterial({color:0xff8a32,transparent:true,opacity:.95,blending:THREE.AdditiveBlending,depthWrite:false}));
  core.position.copy(position);core.scale.setScalar(4.5e-6*severity);scene.add(core);impactEffects.push({mesh:core,velocity:new THREE.Vector3(),life:.65,duration:.65,kind:"fire"});
  const shock=new THREE.Mesh(new THREE.SphereGeometry(1,20,12),new THREE.MeshBasicMaterial({color:0xffd18a,transparent:true,opacity:.55,wireframe:true,depthWrite:false}));
  shock.position.copy(position);shock.scale.setScalar(2e-6);scene.add(shock);impactEffects.push({mesh:shock,velocity:new THREE.Vector3(),life:.5,duration:.5,kind:"fire"});
  for(let i=0;i<34;i++){
   const spark=i<22,angle=Math.random()*Math.PI*2,z=Math.random()*2-1,radius=Math.sqrt(1-z*z),direction=new THREE.Vector3(Math.cos(angle)*radius,z,Math.sin(angle)*radius);
   const material=new THREE.MeshBasicMaterial({color:spark?(i%3===0?0xffe9a6:0xff6828):0x514b48,transparent:true,opacity:spark?.95:.32,depthWrite:false,blending:spark?THREE.AdditiveBlending:THREE.NormalBlending});
   const mesh=new THREE.Mesh(new THREE.SphereGeometry(spark?.12:.5,8,6),material);mesh.position.copy(position);
   const speed=(spark?35+impactSpeed*.35:5+impactSpeed*.035)*1e-6*severity,velocity=direction.multiplyScalar(speed);velocity.y+=spark?12e-6*severity:5e-6*severity;
   scene.add(mesh);impactEffects.push({mesh,velocity,life:spark?.65:1.8,duration:spark?.65:1.8,kind:spark?"spark":"smoke"});
  }
 };

 const camera=new THREE.PerspectiveCamera(48,canvas.clientWidth/canvas.clientHeight,1e-10,80);camera.position.set(10,13,24);
 scene.add(new THREE.HemisphereLight(0xd9efff,0x26313b,1.5));const sun=new THREE.DirectionalLight(0xffefcf,2.6);sun.position.set(-18,28,22);scene.add(sun);
 const group=makeRocket(launchParts);group.scale.setScalar(1e-6);group.updateMatrixWorld(true);
 const launchBounds=new THREE.Box3();group.traverse(object=>{if((object as THREE.Mesh).isMesh&&!object.userData.engineExhaust&&!object.userData.rcsExhaust&&!object.parent?.userData.engineExhaust)launchBounds.expandByObject(object);});
 const actualMinY=Number.isFinite(launchBounds.min.y)?launchBounds.min.y*1e6:-.5;
 spawnClearanceM=Math.max(.08,-actualMinY+.08);vehicleBottomClearanceM=spawnClearanceM+actualMinY;preparedVehicle.spawnClearanceM=spawnClearanceM;
 const earthRadius=6.371,earthFrame=new THREE.Group();earthFrame.position.set(-earthRadius,0,0);scene.add(earthFrame);const earthSpin=new THREE.Group();earthFrame.add(earthSpin);const earthTexture=createFlightEarthTexture(),earth=new THREE.Mesh(new THREE.SphereGeometry(earthRadius,128,80),new THREE.MeshStandardMaterial({color:0xffffff,map:earthTexture,roughness:.96}));earthSpin.add(earth);
 const cloudTexture=createFlightCloudTexture(),clouds=new THREE.Mesh(new THREE.SphereGeometry(earthRadius*1.006,128,80),new THREE.MeshBasicMaterial({map:cloudTexture,transparent:true,opacity:.62,depthWrite:false,side:THREE.FrontSide}));earthSpin.add(clouds);
 const highCloudTexture=createFlightCloudTexture(),highClouds=new THREE.Mesh(new THREE.SphereGeometry(earthRadius*1.012,96,64),new THREE.MeshBasicMaterial({map:highCloudTexture,transparent:true,opacity:.2,depthWrite:false,side:THREE.FrontSide}));highClouds.rotation.y=1.4;earthSpin.add(highClouds);
 const atmosphere=new THREE.Mesh(new THREE.SphereGeometry(earthRadius*1.025,64,40),new THREE.MeshBasicMaterial({color:0x4aa8e8,transparent:true,opacity:.075,side:THREE.BackSide,depthWrite:false}));earthSpin.add(atmosphere);
 const lowHaze=new THREE.Mesh(new THREE.SphereGeometry(earthRadius*1.0012,96,64),new THREE.MeshBasicMaterial({color:0xa9d7e8,transparent:true,opacity:.055,side:THREE.BackSide,depthWrite:false}));earthSpin.add(lowHaze);
 // High-resolution local terrain follows the globe's curvature around the launch site.
 const groundTexture=createFlightGroundTexture(),terrainPatch=new THREE.Mesh(new THREE.SphereGeometry(earthRadius+.00000002,96,64,Math.PI-.0016,.0032,Math.PI/2-.0016,.0032),new THREE.MeshStandardMaterial({map:groundTexture,roughness:1,metalness:0,side:THREE.DoubleSide}));earthFrame.add(terrainPatch);
 // One continuous, flat, high-segment concrete disk with a single baked texture.
 // A single coplanar surface replaces the stacked cylinders that caused visible
 // seams, z-fighting and a stepped launch deck.
 const padTexture=createLaunchPadTexture();
 const padMaterial=new THREE.MeshStandardMaterial({map:padTexture,roughness:.94,metalness:.035,side:THREE.DoubleSide});
 const pad=new THREE.Mesh(new THREE.CircleGeometry(12,128),padMaterial);
 pad.scale.setScalar(1e-6);pad.rotation.y=Math.PI/2;
 pad.position.set(earthRadius+vehicleBottomClearanceM/1e6,0,0);pad.receiveShadow=true;
 earthFrame.add(pad);
 // Soft low mist around the ground gives a visible scale cue without covering the launch vehicle.
 const groundMist=new THREE.Group();earthFrame.add(groundMist);const mistMaterial=new THREE.MeshBasicMaterial({color:0xd8e9ee,transparent:true,opacity:.075,depthWrite:false,side:THREE.DoubleSide});
 for(let i=0;i<14;i++){const angle=i*Math.PI*2/14,radius=55+(i%4)*38,height=18+(i%5)*9,puff=new THREE.Mesh(new THREE.SphereGeometry(1,16,12),mistMaterial);puff.scale.set((35+(i%4)*12)/1e6,height/1e6,(45+(i%3)*14)/1e6);puff.position.set(earthRadius+(vehicleBottomClearanceM+height*.55)/1e6,Math.cos(angle)*radius/1e6,Math.sin(angle)*radius/1e6);groundMist.add(puff);}
 for(let i=0;i<4;i++){const tower=new THREE.Mesh(new THREE.BoxGeometry(2,30,2),new THREE.MeshStandardMaterial({color:0xa6b5bd,metalness:.65,roughness:.48}));tower.scale.setScalar(1e-6);tower.rotation.z=-Math.PI/2;tower.position.set(earthRadius+.000015,Math.cos(i*Math.PI/2)*.000012,Math.sin(i*Math.PI/2)*.000012);earthFrame.add(tower);}
 scene.add(group);let debrisReleased=false;const looseGroups=components.filter(component=>component!==activeComponent).map(component=>{const object=makeRocket(component.parts);scene.add(object);const minY=Math.min(...component.parts.map(part=>{const spec=partCatalog.find(item=>item.kind===part.kind)!;const height=part.kind==="tank"?(part.height??.96):part.kind==="structural-beam"?Math.max(1,Math.min(12,Math.round(part.structuralLength??3)))*.4:spec.size.y;const offset=part.kind==="capsule"?.1525:part.kind==="engine"?-.1:0;return(part.y??0)+offset-height/2;}));object.scale.setScalar(1e-6);object.quaternion.set(EARTH_LAUNCH_ORIENTATION.x,EARTH_LAUNCH_ORIENTATION.y,EARTH_LAUNCH_ORIENTATION.z,EARTH_LAUNCH_ORIENTATION.w);object.position.x=Math.max(.2,-minY+.05)/1e6;return{object,velocity:0,landed:false,groundX:.00000005-minY*1e-6,initialX:Math.max(.2,-minY+.05)/1e6};});group.position.set(spawnClearanceM/1e6,0,0);const launchOrientation=new THREE.Quaternion(EARTH_LAUNCH_ORIENTATION.x,EARTH_LAUNCH_ORIENTATION.y,EARTH_LAUNCH_ORIENTATION.z,EARTH_LAUNCH_ORIENTATION.w);group.quaternion.copy(launchOrientation);let cameraDistanceMetres=FLIGHT_CAMERA_INITIAL_DISTANCE_METRES,cameraYaw=0,cameraPitch=.08,cameraDragging=false,cameraPointerX=0,cameraPointerY=0;const updateFlightCamera=()=>{const cameraDistance=flightCameraDistance(cameraDistanceMetres),localOffset=new THREE.Vector3(Math.sin(cameraYaw)*Math.cos(cameraPitch)*cameraDistance,Math.sin(cameraPitch)*cameraDistance,Math.cos(cameraYaw)*Math.cos(cameraPitch)*cameraDistance);camera.position.copy(group.position).add(localOffset.applyQuaternion(group.quaternion));camera.up.set(0,1,0).applyQuaternion(group.quaternion);camera.lookAt(group.position);};updateFlightCamera();canvas.style.cursor="grab";canvas.addEventListener("pointerdown",event=>{cameraDragging=true;cameraPointerX=event.clientX;cameraPointerY=event.clientY;canvas.setPointerCapture(event.pointerId);canvas.style.cursor="grabbing";});canvas.addEventListener("pointermove",event=>{if(!cameraDragging)return;cameraYaw-=(event.clientX-cameraPointerX)*.006;cameraPitch=Math.max(-1.35,Math.min(1.35,cameraPitch+(event.clientY-cameraPointerY)*.006));cameraPointerX=event.clientX;cameraPointerY=event.clientY;updateFlightCamera();});const stopCameraDrag=()=>{cameraDragging=false;canvas.style.cursor="grab";};canvas.addEventListener("pointerup",stopCameraDrag);canvas.addEventListener("pointercancel",stopCameraDrag);canvas.addEventListener("wheel",event=>{event.preventDefault();cameraDistanceMetres=Math.max(FLIGHT_CAMERA_MIN_DISTANCE_METRES,Math.min(FLIGHT_CAMERA_MAX_DISTANCE_METRES,cameraDistanceMetres*Math.exp(event.deltaY*.001)));updateFlightCamera();},{passive:false});
 const resize=()=>{const w=canvas.clientWidth,h=canvas.clientHeight;if(!w||!h)return;renderer.setSize(w,h,false);camera.aspect=w/h;camera.updateProjectionMatrix();};flightResizeObserver=new ResizeObserver(resize);flightResizeObserver.observe(canvas);
 const vehicle=preparedVehicle;
 const range=$("#throttle",root) as HTMLInputElement,pitch=$("#pitch",root) as HTMLInputElement;
 if(!resumeExistingFlight){currentThrottle=0;currentPitch=0;}
 const updateLabels=()=>{$("#throttle-value",root).textContent=range.value+"%";$("#pitch-value",root).textContent=pitch.value+"°";currentThrottle=Number(range.value)/100;currentPitch=Number(pitch.value);};range.oninput=updateLabels;pitch.oninput=updateLabels;
 const heldKeys=new Set<string>(),flightKeys=new Set(["KeyW","KeyS","KeyA","KeyD","KeyQ","KeyC","KeyE","ArrowUp","ArrowDown","ArrowLeft","ArrowRight","Space"]);
 const onFlightKeyDown=(event:KeyboardEvent)=>{if(!flightKeys.has(event.code))return;const target=event.target as HTMLElement|null;if(target&&(/INPUT|TEXTAREA|SELECT/.test(target.tagName)||target.isContentEditable))return;event.preventDefault();heldKeys.add(event.code);if((event.code==="KeyE"||event.code==="Space")&&!event.repeat)activateNextFlightGroup();};
 const onFlightKeyUp=(event:KeyboardEvent)=>{heldKeys.delete(event.code);};
 const onFlightBlur=()=>heldKeys.clear();window.addEventListener("keydown",onFlightKeyDown);window.addEventListener("keyup",onFlightKeyUp);window.addEventListener("blur",onFlightBlur);flightInputCleanup=()=>{window.removeEventListener("keydown",onFlightKeyDown);window.removeEventListener("keyup",onFlightKeyUp);window.removeEventListener("blur",onFlightBlur);};
 let lastPersist=performance.now();
 const beginFlight=()=>{
  if(sim)return true;
  if((!launchParts.some(p=>p.kind==="capsule")&&!launchParts.some(p=>p.kind==="remote-control"))||!launchParts.some(p=>p.kind==="engine")){host.toast("Add a command pod or remote control module, plus an engine, before flight.","error");return false;}
  debrisReleased=true;activeFlightId=makeFlightId();const activeWorld=world();if(activeWorld){(activeWorld.state as {activeCraftName?:string}).activeCraftName=craft.name;void host.setWorld(activeWorld);}
  sim=new FlightSimulator(vehicle);simWorldId=world()?.id??null;sim.launch();persistFlight(0,0);awardCareerAchievements(sim.state,"launch",root);lastFrame=performance.now();$("#flight-status",root).textContent="FLIGHT ARMED";$("#flight-note",root).textContent="Throttle is manual. Activate an assigned group to enable its engines and systems.";return true;
 };
 const activationParts=group.userData.activationParts as {group:number;kind:BuildPart["kind"];object:THREE.Group;plume?:THREE.Mesh;hinge?:THREE.Group}[];
 const solarAssemblies=group.userData.solarAssemblies as {group:number;partId:string;hinge:THREE.Group;deployed:boolean}[];
 const performGroupActions=(groupId:number)=>{
  const separationParts=launchParts.filter(part=>part.kind==="separator-thruster"&&partActivationGroup(part)===groupId);
  if(separationParts.length){const impulse=separationParts.reduce((sum,part)=>sum+Math.sign(part.x??1)*.65,0);sim?.applyImpulse(impulse||separationParts.length*.65,0);}
  activationParts.filter(part=>part.group===groupId).forEach(part=>{
   if(part.kind==="engine")return;
   if(part.kind==="solar"&&part.hinge){const deploy=Math.abs(part.hinge.rotation.z)>.1;part.hinge.rotation.z=deploy?0:-Math.PI/2;const panel=solarAssemblies.find(item=>item.partId===part.object.userData.partId);if(panel)panel.deployed=deploy;return;}
   if(part.kind==="separator-thruster"&&part.plume){part.plume.visible=true;window.setTimeout(()=>{part.plume!.visible=false;},450);return;}
   if(part.kind==="separator"||part.kind==="side-decoupler"||part.kind==="fairing"||part.kind==="conical-fairing"||part.kind==="interstage-fairing"||part.kind==="clam-shell-fairing"||part.kind==="heat-shield"){part.object.visible=false;return;}
   if(part.kind==="landing-leg"){part.object.visible=true;setLandingLegDeployment(part.object,true);const sourceIndex=launchParts.findIndex(source=>source.id===part.object.userData.partId),sourcePart=launchParts[sourceIndex],support=vehicle.landingSupportParts?.[sourceIndex];if(sourcePart&&support){const x=sourcePart.x??0,y=sourcePart.y??0,z=sourcePart.z??0;const bounds=landingLegBounds({...sourcePart,retracted:false},true);support.min={x:x+bounds.min.x,y:y+bounds.min.y,z:z+bounds.min.z};support.max={x:x+bounds.max.x,y:y+bounds.max.y,z:z+bounds.max.z};}return;}
    if(part.kind==="wheel"||part.kind==="rover-wheel"||part.kind==="airbrake"||part.kind==="control"||part.kind==="rcs"||part.kind==="reaction-wheel"||part.kind==="dock"){part.object.visible=true;return;}
   part.object.visible=true;
  });
  $("#engine-stage-readout",root).textContent="GROUP "+groupId;
  host.toast("Activation group "+groupId+" activated.");
 };
 const updateActivationControls=()=>{
  const current=sim?.state.currentStage??0,next=activationGroups.find(groupId=>groupId>current);
  root.querySelectorAll<HTMLButtonElement>("[data-flight-activation]").forEach(button=>{const groupId=Number(button.dataset.flightActivation),activated=groupId<=current;button.disabled=activated||groupId!==next;button.textContent=activated?"ACTIVATED":groupId===next?"ACTIVATE GROUP":"LOCKED";button.closest(".flight-activation-row")?.classList.toggle("activated",activated);button.closest(".flight-activation-row")?.classList.toggle("next",groupId===next);});
 };
 const activateFlightGroup=(groupId:number)=>{
  if(!sim&&!beginFlight())return;
  if(!sim||!sim.activateStage(groupId)){host.toast("Activate groups in their listed order.","error");return;}
  awardCareerAchievements(sim.state,"stage",root);performGroupActions(groupId);updateActivationControls();persistFlight(Number(range.value)/100,Number(pitch.value));
 };
 const activateNextFlightGroup=()=>{
  const next=activationGroups.find(groupId=>groupId>(sim?.state.currentStage??0));
  if(next===undefined){host.toast("No later activation groups are assigned.");return;}
  activateFlightGroup(next);
 };
 root.querySelectorAll<HTMLButtonElement>("[data-flight-activation]").forEach(button=>button.onclick=()=>activateFlightGroup(Number(button.dataset.flightActivation)));
 updateActivationControls();
 range.oninput=()=>{updateLabels();if(currentThrottle<=0)return;if(!sim)beginFlight();if(sim?.state.currentStage===0){const first=activationGroups[0];if(first!==undefined&&engineManifest.some(engine=>engine.stage===first))activateFlightGroup(first);}};
 const recoverToLaunch=()=>nav("flight");
 $("#recover",root).onclick=recoverToLaunch;
 $("#crash-build",root).onclick=()=>nav("build");
 $("#crash-relaunch",root).onclick=recoverToLaunch;
 $("#crash-station",root).onclick=()=>nav("return-world");
 $("#open-map",root).onclick=()=>openTrackingTablet(root);
 lastFrame=performance.now();let alive=true;const animate=(now:number)=>{if(!alive)return;const dt=lastFrame?Math.min((now-lastFrame)/1000,.1):0;lastFrame=now;clouds.rotation.y+=(dt*.0007);highClouds.rotation.y-=dt*.00035;
  const throttleDelta=(heldKeys.has("ArrowUp")?1:0)-(heldKeys.has("ArrowDown")?1:0);if(throttleDelta)range.value=String(Math.max(0,Math.min(100,Number(range.value)+throttleDelta*45*dt)));updateLabels();
  if(debrisReleased)for(const debris of looseGroups){if(debris.landed)continue;debris.velocity-=9.81*dt;debris.object.position.x+=debris.velocity*dt/1e6;if(debris.object.position.x<=debris.groundX){debris.object.position.x=debris.groundX;debris.velocity=0;debris.landed=true;}}
  for(let i=impactEffects.length-1;i>=0;i--){
   const effect=impactEffects[i]!;effect.life-=dt;const age=1-Math.max(0,effect.life)/effect.duration;
   effect.mesh.position.addScaledVector(effect.velocity,dt);if(effect.kind==="smoke")effect.velocity.y+=2e-6*dt;
   const material=effect.mesh.material as THREE.MeshBasicMaterial;material.opacity=Math.max(0,1-age)*(effect.kind==="smoke"?.32:effect.kind==="spark"?.95:.7);
   if(effect.kind==="fire")effect.mesh.scale.multiplyScalar(1+dt*2.2);if(effect.kind==="smoke")effect.mesh.scale.multiplyScalar(1+dt*.8);
   if(effect.life<=0){scene.remove(effect.mesh);effect.mesh.geometry.dispose();material.dispose();impactEffects.splice(i,1);}
  }
  if(sim){const s=sim.state,keyboardPitch=(heldKeys.has("KeyW")?1:0)-(heldKeys.has("KeyS")?1:0),keyboardYaw=(heldKeys.has("KeyA")?1:0)-(heldKeys.has("KeyD")?1:0),desiredPitch=Math.max(-1,Math.min(1,Number(pitch.value)/30+keyboardPitch));sim.step(dt,{throttle:Number(range.value)/100,pitch:desiredPitch,yaw:keyboardYaw,roll:(heldKeys.has("KeyC")?1:0)-(heldKeys.has("KeyQ")?1:0),translateZ:(heldKeys.has("ArrowRight")?1:0)-(heldKeys.has("ArrowLeft")?1:0)});awardCareerAchievements(s,undefined,root);
   // The scene is already expressed in the rotating launch-site frame. Earth must stay fixed in that frame.
   const earthRotation=earthRotationAt(s.elapsed);
   const renderRotation=new THREE.Quaternion(-earthRotation.x,-earthRotation.y,-earthRotation.z,earthRotation.w);const renderPosition=new THREE.Vector3(s.position.x,s.position.y,s.position.z).applyQuaternion(renderRotation);group.position.copy(renderPosition).multiplyScalar(1e-6).sub(new THREE.Vector3(earthRadius,0,0));group.quaternion.copy(renderRotation).multiply(new THREE.Quaternion(s.orientation.x,s.orientation.y,s.orientation.z,s.orientation.w));updateFlightCamera();
   const rho=1.225*Math.exp(-Math.max(0,s.altitude)/8500),position=new THREE.Vector3(s.position.x,s.position.y,s.position.z),omega=new THREE.Vector3(EARTH_SPIN_AXIS.x,EARTH_SPIN_AXIS.y,EARTH_SPIN_AXIS.z),atmosphereVelocity=omega.cross(position).multiplyScalar(EARTH_ROTATION_RATE),airVelocity=new THREE.Vector3(s.velocity.x,s.velocity.y,s.velocity.z).sub(atmosphereVelocity),q=.5*rho*airVelocity.lengthSq();
   $("#altitude",root).textContent=(s.altitude/1000).toFixed(2)+" km";$("#velocity",root).textContent=s.vy.toFixed(1)+" m/s";$("#horizontal-speed",root).textContent=Math.abs(s.vx).toFixed(1)+" m/s";$("#fuel",root).textContent=(s.fuelTonnes*1000).toFixed(1)+" u";$("#rcs-fuel",root).textContent=(s.rcsFuelTonnes*1000).toFixed(1)+" kg";$("#dynamic-pressure",root).textContent=(q/1000).toFixed(1)+" kPa";$("#max-q",root).textContent=(s.maxQ/1000).toFixed(1)+" kPa";$("#angle",root).textContent=(s.angle*180/Math.PI).toFixed(1)+"°";$("#mission-time",root).textContent="T+ "+Math.floor(s.elapsed/60).toString().padStart(2,"0")+":"+Math.floor(s.elapsed%60).toString().padStart(2,"0");
   $("#engine-stage-readout",root).textContent="STAGE "+s.currentStage;
   animateLandingLegModels(group,dt);const gimbal=engineGimbalRotation(desiredPitch,keyboardYaw);(group.userData.engineGimbals as THREE.Group[]).forEach(nozzle=>{nozzle.rotation.set(gimbal.x,0,gimbal.z);});const plumes=group.userData.enginePlumes as THREE.Group[],flameThrottle=Math.max(0,Math.min(1,Number(range.value)/100));plumes.forEach((plume,index)=>{const active=!s.landed&&!s.crashed&&Number(plume.userData.stage??Number.MAX_SAFE_INTEGER)>0&&Number(plume.userData.stage??Number.MAX_SAFE_INTEGER)<=s.currentStage&&flameThrottle>.005&&s.fuelTonnes>0;plume.visible=active;const flicker=.94+.06*Math.sin(s.elapsed*(plume.userData.engineType==="solid"?58:plume.userData.engineType==="ion"?12:38)+index*2.7),power=Math.pow(flameThrottle,.72);const inverseEngineScale=1/Number(plume.userData.engineScale??1);plume.scale.set(inverseEngineScale,Number(plume.userData.baseLength??1)*power*flicker*inverseEngineScale,inverseEngineScale);plume.children.forEach(layer=>{const mesh=layer as THREE.Mesh,material=mesh.material as THREE.MeshBasicMaterial;material.opacity=Number(mesh.userData.baseOpacity??.5)*Math.pow(flameThrottle,.8);});});
   const rcsJets=group.userData.rcsPlumes as THREE.Mesh[];const rcsCommand=heldKeys.has("KeyA")||heldKeys.has("KeyD")||heldKeys.has("ArrowLeft")||heldKeys.has("ArrowRight");rcsJets.forEach(jet=>{jet.visible=!s.landed&&!s.crashed&&rcsCommand&&Number(jet.userData.stage??Number.MAX_SAFE_INTEGER)>0&&Number(jet.userData.stage??Number.MAX_SAFE_INTEGER)<=s.currentStage&&s.rcsFuelTonnes>0;});
   updateActivationControls();
   if(s.crashed&&!explosionTriggered){explosionTriggered=true;group.visible=false;const crashMenu=$("#flight-crash-menu",root);crashMenu.hidden=false;crashMenu.style.display="grid";const impactPosition=new THREE.Vector3(s.position.x,s.position.y,s.position.z).applyQuaternion(renderRotation).normalize().multiplyScalar(earthRadius+3e-6).sub(new THREE.Vector3(earthRadius,0,0));spawnImpactExplosion(impactPosition,s.impactSpeedMps??s.vy);}
   $("#flight-status",root).textContent=s.crashed?"VEHICLE LOST":s.landed?"LANDED":"IN FLIGHT";$("#flight-note",root).textContent=s.crashed?"Impact detected. Recover and redesign the vehicle.":s.landed?"Vehicle landed. Recover to reset the launchpad.":q>30000?"MAX-Q REGION: monitor dynamic pressure and throttle.":"Gravity turn and aerodynamic forces are active.";
   if(s.crashed||s.landed){range.value="0";updateLabels();if(s.crashed){clearFlightSave();host.toast("Vehicle impacted the surface.","error");}else{persistFlight(0,0,"landed");activeFlightId=null;if(s.elapsed>1){awardCareerAchievements(s,"landing",root);host.toast("Vehicle returned to the surface.");}}sim=null;simWorldId=null;}
   if(sim&&now-lastPersist>2500){persistFlight(Number(range.value)/100,Number(pitch.value));lastPersist=now;}
  }
  renderer.render(scene,camera);flightFrame=requestAnimationFrame(animate);
 };flightFrame=requestAnimationFrame(animate);
 root.addEventListener("DOMNodeRemoved",()=>{alive=false;flightResizeObserver?.disconnect();disposeFlightScene();},{once:true});
}
function openTrackingTablet(flightRoot:HTMLElement){
 const existing=flightRoot.querySelector<HTMLElement>("#tracking-tablet-overlay");
 if(existing){existing.remove();disposeTrackingScene();return;}
 const overlay=document.createElement("div");overlay.id="tracking-tablet-overlay";overlay.className="tracking-tablet-overlay";flightRoot.append(overlay);tracking(overlay);
}
function tracking(rootOverride?:HTMLElement){
 disposeTrackingScene();const root=rootOverride??$("#tracking-content"),w=world();document.body.classList.add("tracking-map-open");
 const missions=(w?.state.missions??[]).filter(isFlightMission);if(sim&&simWorldId===w?.id&&!sim.state.landed&&!sim.state.crashed)persistFlight(currentThrottle,currentPitch);
 const activeName=(w?.state as {activeCraftName?:string}|undefined)?.activeCraftName??craft.name;
 const epochSeconds=Date.now()/1000-946728000,trackingStart=performance.now(),ephemeris=ephemerisAt(epochSeconds),byId=new Map(ephemeris.map(body=>[body.id,body]));
 const SCALE=1e-9,LOCAL_SCALE=SCALE,bodyIds:Record<string,string>={Mercury:"mercury",Venus:"venus",Earth:"earth",Luna:"moon",Mars:"mars",Phobos:"phobos",Jupiter:"jupiter",Europa:"europa",Saturn:"saturn",Titan:"titan",Uranus:"uranus",Neptune:"neptune"};
 const textureLoader=new THREE.TextureLoader();textureLoader.setCrossOrigin("anonymous");
 root.innerHTML=`<div class="tracking-3d-shell"><div class="tracking-3d-top">${rootOverride?'<button class="text-button" id="close-tracking-tablet" aria-label="Close navigation map">CLOSE MAP ×</button>':'<button class="text-button" data-action="return-world">← WORLD SPACE CENTER</button>'}<span class="panel-kicker">NAVIGATION TABLET / TRUE-SCALE SOLAR SYSTEM</span><button class="primary-button compact" data-action="flight" id="continue-live-flight" ${!rootOverride&&sim&&simWorldId===w?.id&&!sim.state.landed&&!sim.state.crashed?"":"hidden"}>CONTINUE LIVE FLIGHT ↗</button></div><div class="tracking-3d-stage"><canvas id="system-canvas" aria-label="Schematic interactive three dimensional solar system map"></canvas><div class="tracking-map-label">TRUE-SCALE PLANET SIZES &amp; ORBITAL DISTANCES · SELECT A HIGHLIGHT TO TRACK</div><div class="tracking-map-help">DRAG TO ROTATE · SCROLL TO ZOOM TOWARD YOUR CURSOR · CLICK A PLANET OR ITS HIGHLIGHT</div></div><aside class="tracking-3d-sidebar"><div class="tracking-sidebar-head"><span class="panel-kicker">CELESTIAL BODIES</span><b>12 OBJECTS</b></div><div class="body-grid">${bodies.map(b=>`<button class="body-card" data-body="${b[0]}"><i class="body-dot" style="--body-color:${b[4]}"></i><span><b>${b[0]}</b><small>${b[1]}</small></span><i>↗</i></button>`).join("")}</div><div id="rocket-list" class="rocket-list"><span class="panel-kicker">FLIGHT HISTORY</span>${missions.length?missions.map((m,index)=>`<button class="body-card rocket-card" data-rocket="${esc(missionKey(m,index))}"><i class="body-dot"></i><span><b>${esc(m.craftName)}</b><small>${m.state.landed||("status" in m&&m.status==="landed")?"LANDED":m.state.crashed?"LOST":"IN FLIGHT"}</small></span><i>•</i></button>`).join(""):'<p>No saved flight vehicles in this world. Launch a vehicle to add its marker.</p>'}</div><div id="body-detail" class="body-detail"></div><div class="orbit-prediction" id="orbit-prediction"></div>${sim&&simWorldId===w?.id&&!sim.state.landed&&!sim.state.crashed?`<div class="tracking-live-controls"><span class="panel-kicker">LIVE FLIGHT CONTROLS</span><label>THROTTLE <b id="map-throttle-value">${Math.round(currentThrottle*100)}%</b><input id="map-throttle" type="range" min="0" max="100" value="${Math.round(currentThrottle*100)}"></label><label>ATTITUDE TRIM <b id="map-pitch-value">${currentPitch}°</b><input id="map-pitch" type="range" min="-30" max="30" value="${currentPitch}"></label></div>`:""}</aside></div>`;
 const canvas=$("#system-canvas",root) as HTMLCanvasElement,renderer=new THREE.WebGLRenderer({canvas,antialias:true,alpha:false,logarithmicDepthBuffer:true});trackingRenderer=renderer;renderer.setPixelRatio(Math.min(devicePixelRatio,1.5));renderer.setSize(canvas.clientWidth,canvas.clientHeight,false);
 const scene=new THREE.Scene();scene.background=new THREE.Color(0x030a13);
 const camera=new THREE.PerspectiveCamera(48,canvas.clientWidth/canvas.clientHeight,1e-12,100000);let distance=12000,rotX=.42,rotY=.32,targetPoint=new THREE.Vector3(),trackedTargetOffset=new THREE.Vector3(),trackedBodyId:string|null=null;
 scene.add(new THREE.AmbientLight(0xffffff,.85));const sunLight=new THREE.DirectionalLight(0xffe0a2,2.5);sunLight.position.set(1,.6,1);scene.add(sunLight);
 const sunMesh=new THREE.Mesh(new THREE.SphereGeometry(SOLAR_SYSTEM.find(body=>body.id==="sun")!.radiusM*SCALE,64,32),new THREE.MeshBasicMaterial({color:0xffc56e}));scene.add(sunMesh);
 const system=new THREE.Group();scene.add(system);const planetMeshes=new Map<string,THREE.Mesh>(),markerObjects=new Map<string,THREE.Sprite>();
 const planetTextures:Record<string,string>={Mercury:"https://spaceengine.solarsystemscope.com/textures/download/2k_mercury.jpg",Venus:"https://spaceengine.solarsystemscope.com/textures/download/2k_venus_surface.jpg",Earth:"https://spaceengine.solarsystemscope.com/textures/download/2k_earth_daymap.jpg",Luna:"https://spaceengine.solarsystemscope.com/textures/download/2k_moon.jpg",Mars:"https://spaceengine.solarsystemscope.com/textures/download/2k_mars.jpg",Phobos:"https://spaceengine.solarsystemscope.com/textures/download/2k_phobos.jpg",Jupiter:"https://spaceengine.solarsystemscope.com/textures/download/2k_jupiter.jpg",Europa:"https://spaceengine.solarsystemscope.com/textures/download/2k_europa.jpg",Saturn:"https://spaceengine.solarsystemscope.com/textures/download/2k_saturn.jpg",Titan:"https://spaceengine.solarsystemscope.com/textures/download/2k_titan.jpg",Uranus:"https://spaceengine.solarsystemscope.com/textures/download/2k_uranus.jpg",Neptune:"https://spaceengine.solarsystemscope.com/textures/download/2k_neptune.jpg"};
 const positions=new Map<string,THREE.Vector3>(),planetRings=new Map<string,THREE.Mesh>();
 const schematicPosition=(body:typeof ephemeris[number],_sample:typeof ephemeris):THREE.Vector3=>new THREE.Vector3(body.position.x*SCALE,body.position.y*SCALE,body.position.z*SCALE);
 for(const body of ephemeris){const pos=schematicPosition(body,ephemeris);positions.set(body.id,pos);if(body.id==="sun")continue;
  const meta=bodies.find(b=>bodyIds[b[0]]===body.id)!;const displayRadius=body.radiusM*SCALE;const mesh=new THREE.Mesh(new THREE.SphereGeometry(displayRadius,48,32),new THREE.MeshStandardMaterial({color:new THREE.Color(meta[4]),roughness:.9,metalness:.02}));mesh.position.copy(pos);mesh.userData.bodyName=body.name;system.add(mesh);planetMeshes.set(body.id,mesh);const ring=new THREE.Mesh(new THREE.TorusGeometry(1,.09,8,64),new THREE.MeshBasicMaterial({color:new THREE.Color(meta[4]),transparent:true,opacity:.9,depthTest:false,depthWrite:false}));ring.rotation.x=Math.PI/2;ring.position.copy(pos);ring.userData.bodyName=body.name;ring.userData.isPlanetRing=true;ring.userData.bodyRadius=displayRadius;ring.renderOrder=5;system.add(ring);planetRings.set(body.id,ring);
  const texture=planetTextures[body.name];if(texture)textureLoader.load(texture,map=>{map.colorSpace=THREE.SRGBColorSpace;(mesh.material as THREE.MeshStandardMaterial).map=map;(mesh.material as THREE.MeshStandardMaterial).color.set(0xffffff);(mesh.material as THREE.MeshStandardMaterial).needsUpdate=true;},undefined,()=>{});
  if(body.parentId){const points=Array.from({length:240},(_,i)=>{const sample=ephemerisAt(body.periodSeconds*i/240),moving=sample.find(item=>item.id===body.id)!;return schematicPosition(moving,sample);});system.add(new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(points),new THREE.LineBasicMaterial({color:0x29445b,transparent:true,opacity:.35})));}
 }
 
 const markerTexture=(triangle:boolean,color:string)=>{const c=document.createElement("canvas");c.width=64;c.height=64;const ctx=c.getContext("2d")!;ctx.fillStyle=color;ctx.strokeStyle="#e7f7ff";ctx.lineWidth=4;ctx.beginPath();if(triangle){ctx.moveTo(32,5);ctx.lineTo(59,57);ctx.lineTo(5,57);}else ctx.arc(32,32,22,0,Math.PI*2);ctx.closePath();ctx.fill();ctx.stroke();return new THREE.CanvasTexture(c);};
 const markerSize=(position:THREE.Vector3)=>{const viewDistance=Math.max(1e-12,camera.position.distanceTo(position));return 2*viewDistance*Math.tan(THREE.MathUtils.degToRad(camera.fov/2))*11/Math.max(1,canvas.clientHeight);},rockets=new Map<string,{sprite:THREE.Sprite;mission:FlightMission}>(),vehicleMeshes=new Map<string,THREE.Group>(),vehicleBounds=new Map<string,number>(),bodyMarkers=new Map<string,THREE.Sprite>();
 for(const [id,mesh] of planetMeshes){const bodyName=mesh.userData.bodyName as string,meta=bodies.find(item=>item[0]===bodyName);if(!meta)continue;const sprite=new THREE.Sprite(new THREE.SpriteMaterial({map:markerTexture(false,meta[4]),transparent:true,depthTest:false,depthWrite:false}));sprite.position.copy(mesh.position);sprite.scale.setScalar(markerSize(mesh.position));sprite.userData.bodyName=bodyName;system.add(sprite);bodyMarkers.set(id,sprite);markerObjects.set("body:"+bodyName,sprite);}
 const earthPosition=positions.get("earth")!;
 const rocketPosition=(state:FlightState)=>{const p=(state as FlightState&{position?:{x:number;y:number;z:number}}).position;if(p)return earthPosition.clone().add(new THREE.Vector3(p.x,p.y,p.z).multiplyScalar(LOCAL_SCALE));const radial=new THREE.Vector3(earthPosition.x,0,earthPosition.z).normalize(),tangent=new THREE.Vector3(-radial.z,0,radial.x);return earthPosition.clone().add(radial.multiplyScalar((6_371_000+Math.max(0,state.altitude))*LOCAL_SCALE)).add(tangent.multiplyScalar(state.x*LOCAL_SCALE));};
 const savedCrafts=(w?.state.craft??[]) as Craft[];
 for(const [index,mission] of missions.entries()){const key=missionKey(mission,index),current=mission.craftName===activeName,sprite=new THREE.Sprite(new THREE.SpriteMaterial({map:markerTexture(true,"#"+(current?"65e2ff":"e5ad63")),transparent:true,depthTest:false,depthWrite:false}));sprite.position.copy(rocketPosition(mission.state));sprite.scale.setScalar(markerSize(sprite.position));sprite.userData.rocketId=key;system.add(sprite);rockets.set(key,{sprite,mission});markerObjects.set("rocket:"+key,sprite);const savedCraft=savedCrafts.find(item=>item.name===mission.craftName),parts=savedCraft?.parts??(current?craft.parts:undefined);if(parts?.length){const vehicle=makeRocket(parts);vehicle.scale.setScalar(.04);vehicle.position.copy(sprite.position);const q=mission.state.orientation;if(q)vehicle.quaternion.set(q.x,q.y,q.z,q.w);vehicle.traverse(object=>{object.frustumCulled=false;object.renderOrder=2;});system.add(vehicle);const bounds=new THREE.Box3().setFromObject(vehicle).getBoundingSphere(new THREE.Sphere());vehicleMeshes.set(key,vehicle);vehicleBounds.set(key,bounds.radius);}}
 const raycaster=new THREE.Raycaster(),pointer=new THREE.Vector2();let dragging=false,lastX=0,lastY=0;
 const mapThrottle=root.querySelector<HTMLInputElement>("#map-throttle"),mapPitch=root.querySelector<HTMLInputElement>("#map-pitch");
 if(mapThrottle)mapThrottle.oninput=()=>{const flightThrottle=document.querySelector<HTMLInputElement>("#throttle");if(flightThrottle){flightThrottle.value=mapThrottle.value;flightThrottle.dispatchEvent(new Event("input"));}else currentThrottle=Number(mapThrottle.value)/100;root.querySelector<HTMLElement>("#map-throttle-value")!.textContent=mapThrottle.value+"%";};
 if(mapPitch)mapPitch.oninput=()=>{const flightPitch=document.querySelector<HTMLInputElement>("#pitch");if(flightPitch){flightPitch.value=mapPitch.value;flightPitch.dispatchEvent(new Event("input"));}else currentPitch=Number(mapPitch.value);root.querySelector<HTMLElement>("#map-pitch-value")!.textContent=mapPitch.value+"°";};
 const activeRocket=()=>[...rockets.entries()].find(([,entry])=>"id" in entry.mission&&entry.mission.id===activeFlightId)??[...rockets.entries()].find(([,entry])=>entry.mission.craftName===activeName&&!entry.mission.state.landed&&!entry.mission.state.crashed);
 const trajectoryLine=new THREE.Line(new THREE.BufferGeometry(),new THREE.LineBasicMaterial({color:0xffcf78,transparent:true,opacity:.9}));trajectoryLine.frustumCulled=false;system.add(trajectoryLine);
 let lastTrajectoryUpdate=0;
 const predictRocketPath=()=>{
  if(!sim||simWorldId!==w?.id||sim.state.landed||sim.state.crashed){trajectoryLine.visible=false;return;}
  const state=sim.state,position=new THREE.Vector3(state.position.x,state.position.y,state.position.z),velocity=new THREE.Vector3(state.velocity.x,state.velocity.y,state.velocity.z),orientation=new THREE.Quaternion(state.orientation.x,state.orientation.y,state.orientation.z,state.orientation.w);
  const activeThrust=(sim.vehicle.engines??[]).filter(engine=>engine.stage<=state.currentStage).reduce((sum,engine)=>sum+engine.thrustKN,0)*1000*currentThrottle;
  const thrustDirection=new THREE.Vector3(0,1,0).applyQuaternion(orientation).normalize(),massKg=Math.max(1,(sim.vehicle.dryMassTonnes+state.fuelTonnes+(state.rcsFuelTonnes??0))*1000),points:THREE.Vector3[]=[];
  for(let t=0;t<=180;t+=2){points.push(earthPosition.clone().add(position.clone().multiplyScalar(LOCAL_SCALE)));const radius=Math.max(1,position.length()),gravity=position.clone().multiplyScalar(-3.986004418e14/(radius*radius*radius)),acceleration=gravity.addScaledVector(thrustDirection,activeThrust/massKg);velocity.addScaledVector(acceleration,2);position.addScaledVector(velocity,2);}
  trajectoryLine.geometry.dispose();trajectoryLine.geometry=new THREE.BufferGeometry().setFromPoints(points);trajectoryLine.visible=true;
 };

 const updateCamera=()=>{camera.position.set(targetPoint.x+Math.sin(rotY)*Math.cos(rotX)*distance,targetPoint.y+Math.sin(rotX)*distance,targetPoint.z+Math.cos(rotY)*Math.cos(rotX)*distance);camera.lookAt(targetPoint);};updateCamera();
 const showTransfer=(bodyName:string)=>{const id=bodyIds[bodyName],dest=id?byId.get(id):undefined,sun=byId.get("sun")!;if(!dest)return "No transfer model is available for this body.";if(id==="earth")return '<span class="panel-kicker">MISSION TARGET</span><p>Earth is the current launch body. Select another celestial body to calculate a transfer window.</p>';
  const parent=dest.parentId?byId.get(dest.parentId):undefined,isMoon=!!parent&&dest.parentId!=="sun";const originRadius=isMoon?parent.radiusM+400_000:AU,targetRadius=dest.orbitRadiusM,mu=G*(isMoon?parent.massKg:sun.massKg),targetMotion=2*Math.PI/dest.periodSeconds;
  const transfer=hohmannTransferWindow(originRadius,targetRadius,mu,targetMotion),origin=byId.get(isMoon?parent.id:"earth")!,center=isMoon?parent.position:sun.position,originAngle=isMoon?0:Math.atan2(origin.position.z-center.z,origin.position.x-center.x),targetAngle=Math.atan2(dest.position.z-center.z,dest.position.x-center.x),originMotion=Math.sqrt(mu/(originRadius**3)),nextWindow=secondsUntilPhase(targetAngle-originAngle,transfer.departurePhaseRadians,targetMotion-originMotion);
  return `<span class="panel-kicker">HOHMANN TRANSFER WINDOW</span><div class="orbit-facts"><span>NEXT WINDOW IN<b>${formatDuration(nextWindow)}</b></span><span>TRANSFER TIME<b>${formatDuration(transfer.transferSeconds)}</b></span><span>DEPARTURE PHASE<b>${(transfer.departurePhaseRadians*180/Math.PI).toFixed(1)}°</b></span><span>DEPARTURE ΔV<b>${transfer.deltaVDepartureMps.toFixed(0)} m/s</b></span><span>ARRIVAL ΔV<b>${transfer.deltaVArrivalMps.toFixed(0)} m/s</b></span><span>WINDOW RECURRENCE<b>${formatDuration(transfer.departureWindowSeconds)}</b></span></div><small>Ideal coplanar, circular-orbit estimate. Launch vehicle limits, inclination, and planetary perturbations are not included.</small>`;
 };
 const selectBody=(name:string)=>{trackedBodyId=bodyIds[name]??null;system.position.set(0,0,0);sunMesh.position.set(0,0,0);camera.up.set(0,1,0);const body=bodies.find(item=>item[0]===name)!;const id=bodyIds[name],mesh=id?planetMeshes.get(id):undefined;if(mesh){const radius=SOLAR_SYSTEM.find(item=>item.id===id)!.radiusM*SCALE;targetPoint.copy(mesh.position);trackedTargetOffset.set(0,0,0);distance=Math.max(radius*7,1e-8);updateCamera();}
  root.querySelectorAll<HTMLButtonElement>("[data-body]").forEach(button=>button.classList.toggle("selected",button.dataset.body===name));const physical=SOLAR_SYSTEM.find(b=>b.id===id)!;
  $("#body-detail",root).innerHTML=`<div><span class="panel-kicker">${body[1]} / CELESTIAL BODY</span><h3>${body[0]}</h3><p>${body[6]}</p></div><div class="body-facts"><span>ORBIT PERIOD<b>${formatDuration(physical.periodSeconds)}</b></span><span>SURFACE GRAVITY<b>${body[3]} m/s²</b></span></div><button class="secondary-button compact" id="set-target">SET AS MISSION TARGET</button>`;
  $("#set-target",root).onclick=()=>{const active=world();if(active){active.state.currentBody=body[0];active.updatedAt=new Date().toISOString();void host.setWorld(active);host.toast(body[0]+" selected as navigation target.");}};
  $("#orbit-prediction",root).innerHTML=showTransfer(name);
 };
 const selectRocket=(key:string)=>{const entry=rockets.get(key);if(!entry)return;trackedBodyId=null;const name=entry.mission.craftName;system.position.copy(entry.sprite.position).negate();sunMesh.position.copy(system.position);targetPoint.set(0,0,0);const q=entry.mission.state.orientation;if(q){const orientation=new THREE.Quaternion(q.x,q.y,q.z,q.w),forward=new THREE.Vector3(0,1,0).applyQuaternion(orientation).normalize(),cameraOffset=new THREE.Vector3(0,0,1).applyQuaternion(orientation).normalize();camera.up.copy(forward);rotX=Math.asin(Math.max(-1,Math.min(1,cameraOffset.y)));rotY=Math.atan2(cameraOffset.x,cameraOffset.z);}else{camera.up.set(0,1,0);rotX=.08;rotY=.35;}distance=rocketTrackingCameraDistance(vehicleBounds.get(key)??0);updateCamera();root.querySelectorAll<HTMLButtonElement>("[data-rocket]").forEach(button=>button.classList.toggle("selected",button.dataset.rocket===key));
  const state=entry.mission.state,active=name===activeName;$("#body-detail",root).innerHTML=`<div><span class="panel-kicker">FLIGHT VEHICLE / ${active?"CURRENTLY CONTROLLED":"OTHER VEHICLE"}</span><h3>${esc(name)}</h3><p>${state.landed?"Landed":state.crashed?"Vehicle lost":"Vehicle in flight"} · Mission time ${formatDuration(state.elapsed)}</p></div><div class="body-facts"><span>ALTITUDE<b>${(state.altitude/1000).toFixed(2)} km</b></span><span>SPEED<b>${Math.hypot(state.vx,state.vy).toFixed(1)} m/s</b></span></div>${active?"":'<button class="primary-button compact" id="switch-rocket">SWITCH TO THIS ROCKET</button>'}`;
  if(!active)$("#switch-rocket",root).onclick=()=>{const activeWorld=world();if(!activeWorld)return;(activeWorld.state as {activeCraftName?:string}).activeCraftName=name;void host.setWorld(activeWorld).then(()=>{host.toast("Control switched to "+name+".");nav("flight");}).catch(error=>host.toast(error instanceof Error?error.message:"Could not switch vehicles.","error"));};
  const controlled=[...rockets.values()].find(item=>item.mission.craftName===activeName);if(controlled){const r1=6_371_000+Math.max(0,controlled.mission.state.altitude),r2=6_371_000+Math.max(0,state.altitude),mu=G*byId.get("earth")!.massKg,targetMotion=Math.sqrt(mu/(r2*r2*r2)),originMotion=Math.sqrt(mu/(r1*r1*r1)),transfer=hohmannTransferWindow(r1,r2,mu,targetMotion),phase=state.x/r2-controlled.mission.state.x/r1,nextWindow=secondsUntilPhase(phase,transfer.departurePhaseRadians,targetMotion-originMotion);$("#orbit-prediction",root).innerHTML=`<span class="panel-kicker">RENDEZVOUS / TRANSFER ESTIMATE</span><div class="orbit-facts"><span>RANGE<b>${(controlled.sprite.position.distanceTo(entry.sprite.position)/SCALE/1000).toFixed(1)} km</b></span><span>NEXT WINDOW IN<b>${formatDuration(nextWindow)}</b></span><span>TRANSFER TIME<b>${formatDuration(transfer.transferSeconds)}</b></span><span>DEPARTURE ΔV<b>${transfer.deltaVDepartureMps.toFixed(1)} m/s</b></span><span>ARRIVAL ΔV<b>${transfer.deltaVArrivalMps.toFixed(1)} m/s</b></span></div><small>Coplanar Hohmann estimate between current Earth-centred orbital radii; this is not a collision-avoidance solution.</small><small>Yellow path: 180-second prediction with current throttle and attitude held constant; future steering and atmospheric drag are simplified.</small>`;}
 };
 root.querySelectorAll<HTMLButtonElement>("[data-body]").forEach(button=>button.onclick=()=>host.toast("Click the "+button.dataset.body+" model in the 3D view to track it."));root.querySelectorAll<HTMLButtonElement>("[data-rocket]").forEach(button=>button.onclick=()=>selectRocket(button.dataset.rocket!));
 const resize=()=>{const width=canvas.clientWidth,height=canvas.clientHeight;if(!width||!height)return;renderer.setSize(width,height,false);camera.aspect=width/height;camera.updateProjectionMatrix();};trackingResizeObserver=new ResizeObserver(resize);trackingResizeObserver.observe(canvas);
 canvas.addEventListener("pointerdown",event=>{dragging=true;lastX=event.clientX;lastY=event.clientY;canvas.setPointerCapture(event.pointerId);});
 canvas.addEventListener("pointermove",event=>{if(!dragging)return;rotY-=(event.clientX-lastX)*.006;rotX=Math.max(-1.4,Math.min(1.4,rotX+(event.clientY-lastY)*.006));lastX=event.clientX;lastY=event.clientY;updateCamera();});
 canvas.addEventListener("pointerup",event=>{if(!dragging)return;dragging=false;const rect=canvas.getBoundingClientRect();pointer.x=((event.clientX-rect.left)/rect.width)*2-1;pointer.y=-((event.clientY-rect.top)/rect.height)*2+1;raycaster.setFromCamera(pointer,camera);const hits=raycaster.intersectObjects([...planetMeshes.values(),...planetRings.values(),...markerObjects.values()]);const hit=hits[0]?.object;if(hit){const bodyName=hit.userData.bodyName as string|undefined,rocketId=hit.userData.rocketId as string|undefined;if(bodyName)selectBody(bodyName);else if(rocketId)selectRocket(rocketId);}});
 canvas.addEventListener("pointercancel",()=>{dragging=false;});canvas.addEventListener("wheel",event=>{event.preventDefault();const rect=canvas.getBoundingClientRect();pointer.set(((event.clientX-rect.left)/rect.width)*2-1,-((event.clientY-rect.top)/rect.height)*2+1);const viewNormal=camera.getWorldDirection(new THREE.Vector3()),anchorPlane=new THREE.Plane().setFromNormalAndCoplanarPoint(viewNormal,targetPoint),before=new THREE.Vector3();raycaster.setFromCamera(pointer,camera);const anchor=raycaster.ray.intersectPlane(anchorPlane,before)?.clone();distance=Math.max(1e-10,Math.min(50000,distance*Math.exp(event.deltaY*.001)));updateCamera();if(anchor){raycaster.setFromCamera(pointer,camera);const after=raycaster.ray.intersectPlane(anchorPlane,new THREE.Vector3());if(after){targetPoint.add(anchor.sub(after));if(trackedBodyId){const trackedPosition=positions.get(trackedBodyId);if(trackedPosition)trackedTargetOffset.copy(targetPoint).sub(trackedPosition);}updateCamera();}}},{passive:false});
 const mapStage=canvas.closest(".tracking-3d-stage");mapStage?.addEventListener("wheel",event=>event.preventDefault(),{passive:false});
 $("#body-detail",root).innerHTML='<div><span class="panel-kicker">TRACKING STANDBY</span><h3>No body tracked</h3><p>Click a planet or moon model in the 3D view to move the camera and inspect it. The system remains in overview until you choose one.</p></div>';
 $("#orbit-prediction",root).innerHTML='<span class="panel-kicker">LIVE PREDICTION</span><p>Planetary orbital paths are shown in 3D. The active vehicle prediction updates continuously while in flight.</p>';
 const closeTablet=$("#close-tracking-tablet",root);let alive=true;const escapeClose=(event:KeyboardEvent)=>{if(event.key==="Escape")closeMap();};const closeMap=()=>{alive=false;document.removeEventListener("keydown",escapeClose);root.remove();document.body.classList.remove("tracking-map-open");disposeTrackingScene();};if(closeTablet)closeTablet.onclick=closeMap;if(rootOverride)document.addEventListener("keydown",escapeClose);
 const animate=(now:number)=>{if(!alive)return;
  const liveEphemeris=ephemerisAt(epochSeconds+(now-trackingStart)/1000);
  for(const body of liveEphemeris){const position=positions.get(body.id);if(!position)continue;position.copy(schematicPosition(body,liveEphemeris));const mesh=planetMeshes.get(body.id);if(mesh)mesh.position.copy(position);const ring=planetRings.get(body.id);if(ring)ring.position.copy(position);const marker=bodyMarkers.get(body.id);if(marker)marker.position.copy(position);}
  if(trackedBodyId){const tracked=planetMeshes.get(trackedBodyId);if(tracked){targetPoint.copy(tracked.position).add(trackedTargetOffset);updateCamera();}}
  for(const [id,ring] of planetRings){const body=liveEphemeris.find(item=>item.id===id);const position=positions.get(id);if(body&&position){const radius=body.radiusM*SCALE,zoomDistance=Math.max(1e-12,camera.position.distanceTo(position));ring.scale.setScalar(Math.max(radius*1.65,zoomDistance*.00045));}}
  for(const [id,sprite] of bodyMarkers){const position=positions.get(id);if(position)sprite.scale.setScalar(markerSize(position));}
  if(sim&&simWorldId===w?.id&&!sim.state.landed&&!sim.state.crashed){
    const state=sim.state,active=activeRocket();
   const liveThrottle=document.querySelector<HTMLInputElement>("#throttle"),livePitch=document.querySelector<HTMLInputElement>("#pitch");if(mapThrottle&&liveThrottle)mapThrottle.value=liveThrottle.value;if(mapPitch&&livePitch)mapPitch.value=livePitch.value;
   if(active){active[1].mission.state=structuredClone(state);if("status" in active[1].mission)active[1].mission.status=state.landed?"landed":"in-flight";active[1].sprite.position.copy(rocketPosition(state));const vehicle=vehicleMeshes.get(active[0]);if(vehicle){vehicle.position.copy(active[1].sprite.position);vehicle.quaternion.set(state.orientation.x,state.orientation.y,state.orientation.z,state.orientation.w);}}
   if(now-lastTrajectoryUpdate>100){predictRocketPath();lastTrajectoryUpdate=now;}
  }else trajectoryLine.visible=false;
  for(const {sprite} of rockets.values())sprite.scale.setScalar(markerSize(sprite.position));for(const [id,sprite] of bodyMarkers){const position=positions.get(id);if(position)sprite.scale.setScalar(markerSize(position));}renderer.render(scene,camera);trackingFrame=requestAnimationFrame(animate);};trackingFrame=requestAnimationFrame(animate);
 root.addEventListener("DOMNodeRemoved",()=>{alive=false;document.removeEventListener("keydown",escapeClose);document.body.classList.remove("tracking-map-open");trackingResizeObserver?.disconnect();disposeTrackingScene();},{once:true});
}
export function mountGame(h:Host){host=h;load();}
