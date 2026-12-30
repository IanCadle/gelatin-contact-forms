import { oceanClipmapGrid } from '@gelatin/engine';
import type { MeshData, Vec3, ViewerHandle } from '@gelatin/engine';
import type { CustomPassUpdateContext, CustomRenderPassDesc } from '@gelatin/engine/gpu';
import { compileAhead } from '../../core/viewer-util';

/**
 * The visible sea and sky, drawn by small WGSL passes over the engine's iFFT waves.
 *
 * The engine simulates the waves; this file only shades them. Its own water material was
 * dropped for three reasons: its sun highlight is one GGX lobe whose long tail clips whole
 * wave faces to white, it has no way to add local ripples, and it draws after the opaque pass,
 * so the glass bottle could never refract it. These run at the end of the opaque pass, except
 * the splash, which has to land in front of the glass.
 *
 * Close-ups are shot with a shallow depth of field. Sea and sky are then drawn to a texture of
 * their own before the opaque pass, blurred by distance, and laid in behind the objects: there is
 * nothing else in that texture, so no object can smear into the blur or lose its edge to it.
 */

const CASCADES = 3;
/** The splash draws its crown first and its drops after, all in one instanced call. */
const CROWN_SEGMENTS = 160;
const CROWN_ROWS = 8;
const CROWN_QUADS = CROWN_SEGMENTS * CROWN_ROWS;
const SPLASH_DROPS = 2600;
const SPLASH_SECONDS = 0.8;
/** Sun glints sit on a polar grid round the camera, opened toward the sun. */
const GLINT_RINGS = 260;
const GLINT_SPOKES = 340;
/** Side of the caustic map in metres and texels, and cells in the sheet of light folded into it. */
const CAUSTIC_SPAN = 2.7;
const CAUSTIC_SIZE = 1024;
const CAUSTIC_MIPS = 6;
const CAUSTIC_CELLS = 640;
/** Meshes of the net across the map. */
const CAUSTIC_MESHES = 24;
/** Along a fold the triangles are slivers that would hit or miss whole texels. */
const CAUSTIC_SAMPLES = 4;
/** Cells along a side of the patch of sea drawn inside the bottle. */
const WITHIN_CELLS = 48;
// WebGPU flag values. The DOM typings in this project do not declare the GPU globals.
const VERTEX = 1;
const FRAGMENT = 2;
const USAGE = { COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64 } as const;
const TARGET = 4 | 16; // sampled and drawn to
const ADD = { srcFactor: 'one', dstFactor: 'one', operation: 'add' } as const;
/** Radius samples along the bottle axis that describe the hull to the shader. */
const PROFILE_SAMPLES = 32;

export interface SeaState {
  readonly time: number;
  readonly hullPos: Readonly<Vec3>;
  /** Unit axis of the bottle, base to mouth. */
  readonly hullAxis: Readonly<Vec3>;
  readonly corkPos: Readonly<Vec3>;
  readonly corkAxis: Readonly<Vec3>;
  /** Strength of the wavelets that ring the hull. */
  readonly rings: number;
  /** Foam flecks around the hull. */
  readonly foam: number;
  /** Where the bottle hit the water, and seconds since; negative before the splash. */
  readonly splashXZ: readonly [number, number];
  readonly splashAge: number;
  /** 0..1 as the last view settles: calmer behind the confirmation text, deeper underneath. */
  readonly cast: number;
  /** Direction to the sun the water shows, and how much of it: 0 hides the change of direction. */
  readonly sunDir: Readonly<Vec3>;
  readonly sunStrength: number;
  /** Distance in focus, in metres. */
  readonly focus: number;
  /** Blur radius, in pixels of a 1440 line frame, of the far distance when focused at 1 m. */
  readonly aperture: number;
}

export interface Sea {
  update(state: SeaState): void;
}

type LayoutEntries = NonNullable<CustomRenderPassDesc['bindGroupLayoutEntries']>;
type Gpu = Pick<CustomPassUpdateContext, 'device' | 'queue' | 'frameUniformBuffer'>;
type Encoder = CustomPassUpdateContext['encoder'];
type Pass = Parameters<NonNullable<CustomRenderPassDesc['draw']>>[0];

const SEA_WGSL = /* wgsl */ `
struct Frame{viewProj:mat4x4f,invViewProj:mat4x4f,shadowViewProj:mat4x4f,cam:vec4f,right:vec4f,up:vec4f,fwd:vec4f,viewport:vec4f,sunDir:vec4f,sunCol:vec4f};
struct SeaU{
  lengths:vec4f,   // cascade lengths, time
  hull:vec4f,      // position, lowest y of the profile
  axis:vec4f,      // axis, highest y of the profile
  wet:vec4f,       // ends of the axis under water, xz and xz
  cork:vec4f,      // position, ring strength
  corkAxis:vec4f,  // axis, foam
  splash:vec4f,    // xz, age, cast
  sun:vec4f,       // direction, strength
  lens:vec4f,      // distance in focus, aperture, offset of the sheet of light in cells
  radii:array<vec4f,${PROFILE_SAMPLES / 4}>,
};
@group(0)@binding(0)var<uniform>f:Frame;
@group(1)@binding(0)var<uniform>u:SeaU;
@group(1)@binding(1)var smp:sampler;
@group(1)@binding(2)var dispTex:texture_2d_array<f32>;
@group(1)@binding(3)var slopeTex:texture_2d_array<f32>;
@group(1)@binding(4)var causticTex:texture_2d<f32>;
@group(1)@binding(5)var src:texture_2d<f32>;
@group(1)@binding(6)var sharpTex:texture_2d<f32>;
@group(1)@binding(7)var depthTex:texture_depth_2d;
@group(1)@binding(8)var clampSmp:sampler;

// From "Hash without Sine" by David Hoskins, https://www.shadertoy.com/view/4djSRW. Copyright (c) 2014 David Hoskins, MIT License (same terms as LICENSE).
fn hash4(p:vec2f)->vec4f{
  var q=fract(vec4f(p.xyxy)*vec4f(0.1031,0.1030,0.0973,0.1099));
  q+=dot(q,q.wzxy+33.33);
  return fract((q.xxyz+q.yzzw)*q.zywx);
}
fn vn(p:vec2f)->f32{
  let i=floor(p);let q=p-i;let s=q*q*(3.0-2.0*q);
  return mix(mix(hash4(i).x,hash4(i+vec2f(1,0)).x,s.x),mix(hash4(i+vec2f(0,1)).x,hash4(i+vec2f(1,1)).x,s.x),s.y);
}

// Peach at the horizon under the sun, a pale grey-blue away from it, blue-grey higher up. The
// water reflects this same sky, so the upper part also sets how grey-blue the wave faces are.
fn sky(d:vec3f)->vec3f{
  let y=max(d.y,0.0);let sun=u.sun.xyz;
  let side=max(dot(normalize(d.xz+vec2f(1e-5)),normalize(sun.xz)),0.0)*u.sun.w;
  let low=mix(vec3f(1.14,1.19,1.17),vec3f(1.84,1.50,1.10),pow(side,7.0));
  var c=mix(low,vec3f(0.86,1.00,1.10),1.0-exp(-y*5.0));
  c=mix(c,vec3f(0.34,0.56,0.64),smoothstep(0.12,0.75,y));
  let s=max(dot(d,sun),0.0)*u.sun.w;
  return c+f.sunCol.rgb*(0.22*pow(s,14.0)+0.45*pow(s,90.0));
}
// Blur radius in pixels at a distance along the view axis.
fn blurAt(d:f32)->f32{
  return min(u.lens.y*abs(1.0/u.lens.x-1.0/d),40.0)*f.viewport.y/1440.0;
}

// ---- Hull ------------------------------------------------------------------------------
fn hullRadius(y:f32)->f32{
  let t=clamp((y-u.hull.w)/(u.axis.w-u.hull.w),0.0,1.0)*${PROFILE_SAMPLES - 1}.0;
  let i=u32(t);let j=min(i+1u,${PROFILE_SAMPLES - 1}u);
  return mix(u.radii[i/4u][i%4u],u.radii[j/4u][j%4u],fract(t));
}
fn hullSdf(p:vec3f)->f32{
  let q=p-u.hull.xyz;let y=dot(q,u.axis.xyz);let rho=length(q-u.axis.xyz*y);
  let dr=rho-hullRadius(y);let dy=max(u.hull.w-y,y-u.axis.w);
  if(dy>0.0){return length(vec2f(dy,max(dr,0.0)));}
  return max(dr*0.92,dy);
}
fn corkSdf(p:vec3f)->f32{
  let q=p-u.cork.xyz;let y=dot(q,u.corkAxis.xyz);
  let d=vec2f(length(q-u.corkAxis.xyz*y)-0.058,abs(y)-0.078);
  return length(max(d,vec2f(0.0)))+min(max(d.x,d.y),0.0)-0.004;
}
fn segDist(p:vec2f,a:vec2f,b:vec2f)->vec3f{
  let ab=b-a;let q=p-(a+ab*clamp(dot(p-a,ab)/max(dot(ab,ab),1e-5),0.0,1.0));
  let l=max(length(q),1e-4);return vec3f(l,q/l);
}

// ---- Ripples ---------------------------------------------------------------------------
// A ring is a few fine crests that walk outward and die away; calmer water lies between one and
// the next. x is the slope across the ring, y how much its crest gathers light onto the sand.
fn ringGroup(d:f32,centre:f32,width:f32,lambda:f32)->vec2f{
  let x=(d-centre)/width;let a=(d-centre)*6.2832/lambda;
  return exp(-x*x)*vec2f(cos(a),sin(a));
}
fn ringTrain(p:vec2f,d:f32,reach:f32,t:f32,lambda:f32)->vec2f{
  var s=vec2f(0.0);
  for(var i=0;i<2;i++){
    let k=fract(t*0.07+f32(i)*0.5);
    // Fainter along some stretches, each ring in other places.
    let part=smoothstep(0.20,0.65,vn(p*1.7+f32(i)*7.3));
    s+=ringGroup(d,0.02+k*reach,lambda*(1.5+0.8*k),lambda*(1.0+0.3*k))*smoothstep(0.0,0.12,k)*(1.0-k*k)*(0.7+0.45*part);
  }
  return s;
}
// Distance from the wetted line of the hull and the way outward. Rounded off toward the middle, so
// that a ring is an oval and not a pair of straight lines. w is 0 amidships and 1 at both ends.
fn hullRange(p:vec2f)->vec4f{
  let ab=(u.wet.zw-u.wet.xy)*0.5;let h=max(length(ab),1e-3);let e=select(vec2f(1.0,0.0),ab/h,h>2e-3);
  let q=p-(u.wet.xy+u.wet.zw)*0.5;let a=dot(q,e);let b=q-e*a;
  let o=b+e*(a-h*tanh(a/h));let l=max(length(o),1e-4);
  return vec4f(l,o/l,smoothstep(0.35,0.95,abs(a)/h));
}
// Slope xy, how broken the water is, 0 to 1, and the light the rings gather.
fn ripples(p:vec2f)->vec4f{
  let t=u.lengths.w;var s=vec2f(0.0);var foam=0.0;var lens=0.0;
  // Distances are wobbled so that no ring is machined.
  let wob=0.035*(vn(p*1.4+vec2f(0.0,t*0.12))-0.5)+0.012*(vn(p*6.1-vec2f(t*0.2,0.0))-0.5);
  if(u.cork.w>0.001){
    let h=hullRange(p);let d=h.x-0.15;
    if(d<1.2){
      let r=ringTrain(p,d+wob,0.66,t,0.032)*(u.cork.w*smoothstep(1.2,0.5,d));
      s+=h.yz*(r.x*(0.27+0.11*u.splash.w));lens+=r.y*0.8;
      foam=exp(-max(d,0.0)*6.0)*(0.45+0.55*h.w);
    }
    let c=p-u.cork.xz;let cl=max(length(c),1e-4);let cd=cl-0.06;
    if(cd<0.5&&u.cork.y<0.3){
      let r=ringTrain(p+3.1,cd+wob*0.45,0.36,t*1.3+0.4,0.034)*(smoothstep(0.5,0.15,cd)*smoothstep(0.3,0.16,u.cork.y));
      s+=c/cl*(r.x*0.26);lens+=r.y*0.8;
    }
  }
  let age=u.splash.z;
  if(age>0.0&&age<4.0){
    let c=p-u.splash.xy;let r=max(length(c),1e-4);
    let front=0.16+0.62*age*(1.0-0.07*age);let fall=exp(-age*0.75);
    let g=(ringGroup(r+wob*0.5,front,0.055+0.030*age,0.034+0.010*age)*0.42+ringGroup(r+wob*0.5,front*0.62,0.040+0.020*age,0.030)*0.20)*fall;
    s+=c/r*g.x;lens+=g.y;
    s+=c*dip(r,age)/-0.022;
    foam=max(foam,exp(-pow((r-front)/(0.05+0.05*age),2.0))*exp(-age*3.0));
  }
  return vec4f(s,foam,lens);
}
// The hull shelters the water around it, so its rings read against a calmer surface. So does the
// cork while it floats: it rides a rest height, and a wave of full size would swallow it.
fn lull(p:vec2f)->f32{
  let d=min(segDist(p,u.wet.xy,u.wet.zw).x,length(p-u.cork.xz)+2.0*smoothstep(0.16,0.3,u.cork.y));
  return mix(1.0,mix(0.28,1.0,smoothstep(0.12,1.1+0.4*u.splash.w,d)),min(u.cork.w*1.5,1.0));
}
// Height of the hollow the hull punches, which rebounds once and is gone in half a second.
fn dip(r:f32,age:f32)->f32{return -0.11*exp(-age*5.0)*cos(age*9.0)*exp(-r*r/0.044);}

// ---- Seabed ----------------------------------------------------------------------------
// Shallow at the eye's feet and shelving away fast, so that only the foreground shows the sand.
// Further down once the bottle has been cast out.
fn depthAt(z:f32)->f32{let o=max(0.6-z,0.0);return min(0.62+0.72*o+0.12*o*o+0.75*u.splash.w,14.0);}

// Sunlight on the sand, 1 on average: x sharp, y the glow round it. The map is warped so that its
// tiles do not show, and laid down again smaller and fainter.
fn web(p:vec2f,dx:vec2f,dy:vec2f)->vec2f{
  let L=${CAUSTIC_SPAN};let q=p+(vec2f(vn(p*0.8),vn(p*0.8+5.2))-0.5)*0.45;
  let r=mat2x2f(0.36,0.93,-0.93,0.36);let M=L*0.61;
  let k=max(1.0,2.0*L/${CAUSTIC_SIZE}.0/max(length(dx),length(dy)));let a=dx*k;let b=dy*k;
  let glow=textureSampleGrad(causticTex,smp,q/L,a*7.0/L,b*7.0/L).x;
  return vec2f(0.86*textureSampleGrad(causticTex,smp,q/L,a*2.4/L,b*2.4/L).x+0.14*textureSampleGrad(causticTex,smp,r*q/M+0.3,r*a/M,r*b/M).x,glow);
}
// dx and dy are the steps of p from one pixel to the next.
fn bed(p:vec2f,dx:vec2f,dy:vec2f,depth:f32,path:f32,fine:f32)->vec3f{
  let patchN=vn(p*0.9)*0.6+vn(p*2.3+7.0)*0.4;
  // Two of the coarse layers, turned against each other: one alone shows its lattice in a blur.
  let grain=(vn(p*vec2f(19.0,27.0))+vn(mat2x2f(0.80,0.60,-0.60,0.80)*p*22.0)-1.0)*0.6+(vn(p*71.0)-0.5)*0.9+(vn(p*150.0)-0.5)*0.7;
  let ridge=sin(p.x*4.2+p.y*9.0+patchN*7.0)*0.5+0.5;
  let fade=exp(-(depth-0.6)*1.25);
  let sand=mix(vec3f(0.27,0.35,0.36),vec3f(0.82,0.76,0.60),clamp(patchN*0.9+ridge*0.14+grain*0.20*fine*fade-0.05,0.0,1.0));
  var sun=vec2f(1.0);
  if(fade>0.02){
    // Lines soften as the light travels, and some stretches of the net are nearly gone.
    let soft=1.0+4.0*(1.0-fade);let e=vn(p*0.8+u.lengths.w*0.05);
    sun=mix(sun,web(p,dx*soft,dy*soft),mix(0.50,1.15,smoothstep(0.20,0.75,e))*fade);
  }
  let trans=exp(-vec3f(0.76,0.24,0.15)*path);
  let line=max(sun.x-1.05,0.0);let gold=1.3*line/(1.0+0.30*line)+2.2*max(sun.y-1.0,0.0);
  // The net keeps its warmth: tinted like the sand, gold seen through teal turns green.
  return sand*(0.30+0.60*min(sun.x,1.4))*trans+vec3f(0.88,0.62,0.30)*gold*exp(-0.22*path)+vec3f(0.032,0.106,0.128)*(1.0-trans);
}

// ---- Caustic map -----------------------------------------------------------------------
// A sheet of light laid on the water and bent down onto the sand. Where it folds, its triangles
// are small and overlap, and each carries the light of the area it came from. The sheet is cut
// afresh every frame, so that the anti-aliasing smooths its facets away.
//
// The waves that bend it are a set of their own: shallow bowls packed like the cells of a foam, with
// rounded ridges between them. A ridge is a lens, and its strength is set so that it brings the light
// to a focus just at the sand. Past the focus a line opens into a wide band, short of it the line
// fades. As every ridge runs on into others, the lines close into a net.
const RIDGE=0.070;
const LENS=1.0/(1.42*1.42/(4.0*RIDGE)-1.0);
struct CausticV{@builtin(position)clip:vec4f,@location(0)origin:vec2f};
@vertex fn vs_caustic(@builtin(vertex_index)v:u32,@builtin(instance_index)row:u32)->CausticV{
  const N=${CAUSTIC_MESHES}.0;let t=u.lengths.w;
  let p=((vec2f(f32(v>>1u),f32(row+(v&1u)))+u.lens.zw)*${(1.04 / CAUSTIC_CELLS).toFixed(6)}-0.02)*N;
  // The bowls are pushed out of shape by waves that fit the tile, which bends the ridges.
  let w=6.2832*p/N;
  let q=p+0.13*vec2f(sin(w.x*2.0+w.y*3.0+t*0.50)+sin(w.y*7.0-w.x*2.0-t*0.70),sin(w.x*3.0-w.y*2.0-t*0.45)+sin(w.x*7.0+w.y*3.0+t*0.65));
  let i=floor(q);var sum=0.0;var mid=vec2f(0.0);
  for(var y=-1;y<=1;y++){for(var x=-1;x<=1;x++){
    let g=i+vec2f(f32(x),f32(y));let h=hash4(g-N*floor(g/N)+17.0);
    let c=g+0.5+0.42*sin(t*(0.30+0.35*h.z)+6.2832*h.xy)-q;
    let k=exp(-(dot(c,c)+0.34*(h.w-0.5))/(2.0*RIDGE));sum+=k;mid+=k*c;
  }}
  // The ridges are not all of one strength: stretches of the net fall short of their focus and
  // spread into a faint band, others pass it and open, so the net is never complete.
  let focus=0.5+0.4*sin(w.x*2.0-w.y+t*0.13)*sin(w.x+w.y*3.0-t*0.09+2.0)+0.25*sin(w.x*5.0+w.y*4.0+t*0.11)*sin(w.x*3.0-w.y*6.0+1.0);
  let to=(p-LENS*mix(0.30,1.30,smoothstep(0.15,0.85,focus))*mid/sum)/N;
  return CausticV(vec4f(to*2.0-1.0,0.0,1.0),p*${(CAUSTIC_SIZE / CAUSTIC_MESHES).toFixed(1)});
}
@fragment fn fs_caustic(i:CausticV)->@location(0)vec4f{
  let a=dpdx(i.origin);let b=dpdy(i.origin);return vec4f(min(abs(a.x*b.y-a.y*b.x),16.0));
}

// ---- Water surface ---------------------------------------------------------------------
// Wave slopes. Up close a texel covers many pixels and plain bilinear filtering shows it as a
// weave in the reflections, so magnified samples use a cubic B-spline (four bilinear taps).
fn cubicSlope(uv:vec2f,k:i32,lod:f32)->vec4f{
  let n=f32(textureDimensions(slopeTex).x)*exp2(-lod);
  let p=uv*n-0.5;let i=floor(p);let a=p-i;let a2=a*a;let a3=a2*a;
  let w1=(4.0-6.0*a2+3.0*a3)/6.0;let w3=a3/6.0;let g1=(1.0+3.0*a+3.0*a2-3.0*a3)/6.0+w3;let g0=1.0-g1;
  let lo=(i-0.5+w1/g0)/n;let hi=(i+1.5+w3/g1)/n;
  return (textureSampleLevel(slopeTex,smp,lo,k,lod)*g0.x+textureSampleLevel(slopeTex,smp,vec2f(hi.x,lo.y),k,lod)*g1.x)*g0.y
    +(textureSampleLevel(slopeTex,smp,vec2f(lo.x,hi.y),k,lod)*g0.x+textureSampleLevel(slopeTex,smp,hi,k,lod)*g1.x)*g1.y;
}
fn slopeAt(uv:vec2f,k:i32,dx:vec2f,dy:vec2f)->vec4f{
  let n=f32(textureDimensions(slopeTex).x);
  if(max(dot(dx,dx),dot(dy,dy))*n*n>1.0){return textureSampleGrad(slopeTex,smp,uv,k,dx,dy);}
  return cubicSlope(uv,k,0.0);
}
// Where on the simulated tiles a point of the sea lies. Far out the tiles are bent sideways: laid
// straight, their rows line up toward the horizon and draw a fan of rays on it.
fn sheet(xz:vec2f)->vec2f{
  let bend=smoothstep(10.0,70.0,length(xz));
  return xz+bend*vec2f(7.0*sin(xz.y*0.043)+2.6*sin(xz.y*0.117+1.0),5.0*sin(xz.x*0.051+2.0)+2.2*sin(xz.x*0.131));
}
// Out where the bottle is thrown the long waves are lower, and the short ones show.
fn swell(k:i32)->f32{return 1.0-select(0.20,0.65,k<2)*u.splash.w;}
struct SeaV{@builtin(position)clip:vec4f,@location(0)xz:vec2f,@location(1)wp:vec3f};
// Offset of the surface from its rest point.
fn displace(xz:vec2f)->vec3f{
  let cell=max(length(xz-f.cam.xz)*0.025,0.06)*256.0;
  var d=vec3f(0.0);let at=sheet(xz);
  for(var i=0;i<${CASCADES};i++){
    let L=u.lengths[i];
    d+=textureSampleLevel(dispTex,smp,at/L,i,max(log2(cell/L)+0.5,0.0)).xyz*swell(i);
  }
  d*=lull(xz+d.xz);
  if(u.splash.z>0.0){d.y+=dip(length(xz-u.splash.xy),u.splash.z);}
  return d;
}
@vertex fn vs_sea(@location(0)base:vec3f)->SeaV{
  let xz=f.cam.xz+base.xz;let d=displace(xz);
  let wp=vec3f(xz.x+d.x,d.y,xz.y+d.z);
  return SeaV(f.viewProj*vec4f(wp,1.0),xz,wp);
}

// away is the distance to the glass, negative inside the bottle.
fn shadeSea(i:SeaV,away:f32)->vec3f{
  let at=sheet(i.xz);let ddx=dpdx(at);let ddy=dpdy(at);
  let toP=i.wp-f.cam.xyz;let dist=length(toP);let v=toP/dist;let sun=u.sun.xyz;
  let uv=i.clip.xy*f.viewport.zw;
  let t=u.lengths.w;

  // Behind the confirmation text: lower waves and a darker sky in them.
  let cx=(uv.x-0.5)/0.21;let cy=(uv.y-0.275)/0.085;
  let calm=u.splash.w*exp(-(cx*cx*cx*cx+cy*cy*cy*cy));

  var slope=vec2f(0.0);var va=0.0;var soft=vec2f(0.0);
  for(var k=0;k<${CASCADES};k++){
    let L=u.lengths[k];
    let g=swell(k);let s=slopeAt(at/L,k,ddx/L,ddy/L);
    slope+=s.xy*g;soft+=cubicSlope(at/L,k,f32(k)*2.0).xy*g;
    va+=(max(s.z-s.x*s.x,0.0)+max(s.w-s.y*s.y,0.0))*g*g;
  }
  // The finest cascade twice again, smaller and turned against each other: wavelets below its texel
  // size, close up only. Crossing, they cut the long crests into short ones.
  let R=mat2x2f(0.80,0.60,-0.60,0.80);let fL=u.lengths.z*0.31;
  let fd=slopeAt(R*at/fL+0.37,2,R*ddx/fL,R*ddy/fL);
  // They go where a pixel covers more than they can show, behind the brow of a wave above all.
  let step2=max(dot(ddx,ddx),dot(ddy,ddy));
  let nearby=smoothstep(14.0,4.0,dist);
  let Q=mat2x2f(0.64,-0.77,0.77,0.64);let gL=u.lengths.z*0.55;
  let gd=slopeAt(Q*at/gL+0.71,2,Q*ddx/gL,Q*ddy/gL);
  slope+=((fd.xy*R)*mix(0.12+0.18*u.splash.w,0.70,nearby)+(gd.xy*Q)*(0.80*nearby))*smoothstep(0.0064,0.0004,step2);
  var tiny=slope-soft;
  let still=(1.0-0.45*calm)*select(1.0,lull(i.wp.xz),away>0.0);slope*=still;tiny*=still;
  let rp=ripples(i.wp.xz);
  // Millimetre ripple, too fine to see as shape. It breaks sunlit crests into separate sparks, and
  // is worked up into chop where the hull stirs the water.
  let sL=u.lengths.z*0.15;let sd=textureSampleGrad(slopeTex,smp,R*at/sL+t*vec2f(0.03,-0.024),2,R*ddx*2.5/sL,R*ddy*2.5/sL);
  let chop=sd.xy*(1.5*rp.z*u.corkAxis.w);tiny+=chop;
  slope+=rp.xy+chop;

  // Water climbs the glass: a steep lip a centimetre wide, bright where it catches the sky.
  var lip=0.0;
  if(away>0.0&&away<0.06){
    let e=0.004;
    let g=vec2f(hullSdf(i.wp+vec3f(e,0.0,0.0))-away,hullSdf(i.wp+vec3f(0.0,0.0,e))-away)/e;
    lip=exp(-away/0.012);slope-=g*lip*0.85;
  }
  let N=normalize(vec3f(-slope.x,1.0,-slope.y));
  let nv=max(dot(N,-v),0.03);
  let rough=sqrt(va+0.0004);

  // Refracted ray down to the sand. It follows the broad waves and the rings only; every small
  // wavelet as well would tear the caustic net to shreds.
  let broad=slope-tiny*0.9-rp.xy*0.7;
  let T=refract(v,normalize(vec3f(-broad.x*0.7,1.0,-broad.y*0.7)),0.7502);
  let surfDepth=depthAt(i.wp.z);let run=(surfDepth+i.wp.y)/max(-T.y,0.35);
  let hit=i.wp+T*run;
  let fine=smoothstep(7.0,2.5,dist);
  var body=bed(hit.xz,dpdx(hit.xz),dpdy(hit.xz),depthAt(hit.z),run,fine);
  // Light through the thin top of a wave.
  body*=clamp(1.0+0.42*rp.w,0.5,1.8);
  // A ripple's face toward the eye is its dark side: it shows the deep water and no sky.
  body*=1.0-0.22*smoothstep(9.0,5.0,dist)*smoothstep(2.4,3.6,dist)*smoothstep(0.0,0.25,dot(tiny,normalize(v.xz)));
  body+=vec3f(0.012,0.110,0.106)*smoothstep(-0.05,0.11,i.wp.y)*(0.5+0.5*max(dot(v,sun),0.0));

  // Sky in the surface. Unresolved wavelets tilt the average facet up, away from the horizon.
  var rd=reflect(v,N);rd.y=abs(rd.y)+rough*0.9+0.02;rd=normalize(rd);
  let H=normalize(sun-v);let want=-H.xz/H.y;let miss=slope-want;
  // Facets steep enough to mirror the sun up from close by are rare, which keeps the glitter
  // in a patch under the sun.
  let share=exp(-dot(want,want)/0.011);
  var refl=sky(rd)*mix(vec3f(0.74,0.93,0.98),vec3f(1.0),share)*(1.0-0.35*calm);

  // Submerged glass, and the bottle and cork standing in their own reflection.
  if(away>0.0&&segDist(i.wp.xz,u.wet.xy,u.wet.zw).x<1.1){
    var s=0.02;var h=1.0;var close=vec2f(1.0);var reach=0.0;
    for(var k=0;k<14;k++){
      let p=i.wp+rd*s;let d=vec2f(hullSdf(p),corkSdf(p));h=min(d.x,d.y);
      if(h<min(close.x,close.y)){reach=s;}
      close=min(close,d);
      if(h<0.004||s>1.2){break;}s+=h;
    }
    // They also keep the sky's light off the water under them.
    let wood=smoothstep(-0.03,0.03,close.x-close.y);
    // A wave face well away from them that happens to mirror them shows a dark patch on its own, so
    // the reflection thins out with the way the mirrored ray has to go.
    let cover=smoothstep(mix(0.090,0.050,wood),0.0,min(close.x,close.y))*smoothstep(1.0,0.3,reach);
    refl*=mix(vec3f(1.0),mix(vec3f(0.30,0.42,0.42),vec3f(0.46,0.45,0.37),wood),cover);
    body*=mix(vec3f(1.0),mix(vec3f(0.62,0.66,0.66),vec3f(0.60,0.56,0.46),wood),cover);
    s=0.0;h=1.0;var graze=1.0;
    for(var k=0;k<10;k++){h=hullSdf(i.wp+T*s);graze=min(graze,h);if(h<0.003||s>0.7){break;}s+=max(h,0.004);}
    if(h<0.01){
      let p=i.wp+T*s;let e=0.004;
      let n=normalize(vec3f(hullSdf(p+vec3f(e,0.0,0.0)),hullSdf(p+vec3f(0.0,e,0.0)),hullSdf(p+vec3f(0.0,0.0,e)))-h);
      let edge=pow(1.0-abs(dot(n,T)),2.0);
      body=mix(body*vec3f(0.80,0.98,0.95),vec3f(0.05,0.30,0.31),edge*0.75)+vec3f(0.55,0.62,0.55)*pow(edge,5.0);
    }
  }
  // A softer curve than water's own far out, which gives the broad sheets of sky their reach. Close
  // up it is water's own and capped, so the sky shows on the far edge of a ripple and not as a film.
  let F=0.02+0.98*pow(1.0-nv,mix(5.5-1.7*u.splash.w,3.1,smoothstep(3.0,12.0,dist)))/(1.0+4.0*rough);
  var c=mix(body,refl,F/(1.0+0.25*nearby*F));
  c+=vec3f(0.98,0.92,0.78)*lip*lip*0.80;

  // Sun: a hazy warm sheen under it, spread sideways well past what the waves alone would give,
  // as a lens does. The glints on top are drawn by their own pass.
  let along=normalize(sun.xz);let off=vec2f(dot(miss,along),dot(miss,vec2f(-along.y,along.x))*0.42);
  let spread=0.0045+va;
  let sheen=exp(-dot(off,off)/(2.0*spread));
  let bearing=1.0-dot(normalize(v.xz),along);
  let glare=exp(-bearing/0.012)*exp(-max(-v.y-0.13,0.0)/0.13)*u.sun.w;
  c+=vec3f(1.0,0.91,0.76)*(sheen*(0.03+0.95*share)*u.sun.w);
  c=mix(c,vec3f(1.80,1.58,1.28),glare*(0.25+0.60*sheen));
  // Close up the wave itself resolves the sun: thin slivers along the crests.
  let near=miss+sd.xy*0.30*still;let bend=dpdx(near);let bend2=dpdy(near);
  let tight=0.00030+0.3*(dot(bend,bend)+dot(bend2,bend2))+va+0.05*(max(sd.z-sd.x*sd.x,0.0)+max(sd.w-sd.y*sd.y,0.0));
  let sliver=exp(-dot(near,near)/(2.0*tight))*0.00030/tight;
  c+=vec3f(1.0,0.87,0.66)*(share*sliver*20.0*u.sun.w/(1.0+u.lens.y));

  // Foam flecks where the water is worked, each a small irregular dot.
  let foam=select(0.0,max(rp.z*rp.z*u.corkAxis.w-0.08,0.0),away>0.0);
  if(foam>0.0){
    let clump=smoothstep(0.55-0.5*foam,0.85-0.5*foam,vn(i.xz*13.0+t*0.1));
    let q=i.xz*85.0+(vec2f(vn(i.xz*30.0),vn(i.xz*30.0+9.0))-0.5)*1.5+vec2f(t*0.25,-t*0.18);
    let id=floor(q);let h=hash4(id);
    let dd=length(q-id-0.5-(h.xy-0.5)*0.5);
    c+=vec3f(0.80,0.86,0.80)*clump*(smoothstep(0.40*h.z*h.z*h.z+0.07,0.02,dd)*step(1.0-0.9*foam,h.w)+0.22*foam*foam);
    let lace=vn(i.xz*27.0+vec2f(t*0.2,0.0))*0.6+vn(i.xz*63.0-vec2f(0.0,t*0.3))*0.4;
    c+=vec3f(0.80,0.84,0.76)*min(1.4*foam,1.0)*smoothstep(0.15,0.45,foam)*smoothstep(0.60-0.22*foam,0.80-0.18*foam,lace);
  }

  // Haze into the horizon.
  let hz=normalize(vec3f(v.x,0.004,v.z));
  let haze=1.0-(1.0-0.55*smoothstep(25.0,420.0,dist))*exp(-dist*0.0045);
  c=mix(c,sky(hz)*vec3f(0.70,0.79,0.86),haze*(1.0-0.4*calm));
  return max(c,vec3f(0.0));
}
@fragment fn fs_sea(i:SeaV)->@location(0)vec4f{
  let away=hullSdf(i.wp);if(away<0.0){discard;}
  return vec4f(shadeSea(i,away),1.0);
}
// For the blurred version, alpha carries the blur radius.
@fragment fn fs_sea_far(i:SeaV)->@location(0)vec4f{
  let away=hullSdf(i.wp);if(away<0.0){discard;}
  return vec4f(shadeSea(i,away),blurAt(dot(i.wp-f.cam.xyz,normalize(f.fwd.xyz))));
}

// ---- Inside the bottle --------------------------------------------------------------------
// Through the glass the sea is seen to carry on behind the hull. Drawn from a patch of the same
// surface where the bottle cuts it, and set back in depth, or it would hide the roll that lies low
// in the bottle.
struct WithinOut{@location(0)color:vec4f,@builtin(frag_depth)depth:f32};
@vertex fn vs_within(@builtin(vertex_index)v:u32,@builtin(instance_index)row:u32)->SeaV{
  let g=vec2f(f32(v>>1u),f32(row+(v&1u)))/${WITHIN_CELLS}.0-0.5;
  let xz=(u.wet.xy+u.wet.zw)*0.5+g*1.7;let d=displace(xz);let wp=vec3f(xz.x+d.x,d.y,xz.y+d.z);
  return SeaV(f.viewProj*vec4f(wp,1.0),xz,wp);
}
@fragment fn fs_within(i:SeaV)->WithinOut{
  let away=hullSdf(i.wp);if(away>0.0){discard;}
  let back=f.viewProj*vec4f(i.wp+normalize(i.wp-f.cam.xyz)*0.6,1.0);
  return WithinOut(vec4f(shadeSea(i,away),1.0),back.z/back.w);
}

// ---- Sun glints ------------------------------------------------------------------------
// Facets of the water that mirror the sun straight at the eye. Each has a fixed place on the
// sea, and the waves carry it through the mirror angle, which makes it twinkle. Out of focus it
// opens into a disc of its blur radius, dimmer and with fewer of them, as on film.
struct GlintV{@builtin(position)clip:vec4f,@location(0)uv:vec2f,@location(1)@interpolate(flat)look:vec2f};
@vertex fn vs_glint(@builtin(vertex_index)vi:u32,@builtin(instance_index)ii:u32)->GlintV{
  let q=vec2f(f32(vi&1u),f32(vi>>1u))*2.0-1.0;
  let ring=f32(ii/${GLINT_SPOKES}u);let spoke=f32(ii%${GLINT_SPOKES}u);let h=hash4(vec2f(ring,spoke)+0.5);let g=hash4(vec2f(spoke,ring)+91.5);
  let dist=0.9*pow(1.0175,ring+h.x);let az=((spoke+h.y)/${GLINT_SPOKES}.0-0.5)*0.80;
  let s=normalize(u.sun.xz);let xz=f.cam.xz+dist*vec2f(s.x*cos(az)-s.y*sin(az),s.x*sin(az)+s.y*cos(az));
  let d=displace(xz);let wp=vec3f(xz.x+d.x,d.y,xz.y+d.z);
  let v=normalize(wp-f.cam.xyz);let H=normalize(u.sun.xyz-v);
  var slope=vec2f(0.0);var lost=0.0;let px=dist*0.0016;let tile=sheet(xz);
  for(var k=0;k<${CASCADES};k++){let L=u.lengths[k];let c=textureSampleLevel(slopeTex,smp,tile/L,k,max(log2(px*256.0/L),0.0));slope+=c.xy;lost+=max(c.z+c.w-dot(c.xy,c.xy),0.0);}
  let miss=slope+(h.zw+g.xy-1.0)*(0.03+1.6*sqrt(lost))+H.xz/H.y;let off=vec2f(dot(miss,s),dot(miss,vec2f(-s.y,s.x))*0.45);
  let blur=select(0.0,blurAt(dist),u.lens.y>0.0);let open=smoothstep(5.0,18.0,blur);
  let steep=dot(H.xz,H.xz)/(H.y*H.y);
  let lit=smoothstep(0.25,1.0,exp(-dot(off,off)/(0.0050+0.0040*u.splash.w)))*u.sun.w*step(g.z,mix(0.35+0.65*smoothstep(1.5,4.5,dist),0.55*smoothstep(0.50,0.85,vn(xz*1.3)),open)*exp(-steep*mix(12.0,16.0,open)));
  let big=g.w*g.w*g.w;let core=mix(5.5,17.0,big)*mix(0.75,1.15,smoothstep(2.0,8.0,dist))*(1.0+0.2*u.splash.w)*f.viewport.y/1440.0;let rad=select(0.0,sqrt(core*core+blur*blur*(0.7+0.5*g.w)),lit>0.06);
  // Drawn a little nearer than it is, so the wave it lies on does not cut it in half.
  let at=f.viewProj*vec4f(wp,1.0);let near=f.viewProj*vec4f(mix(wp,f.cam.xyz,0.05+0.35*open),1.0);
  let shape=mix(vec2f(1.0+0.5*g.w,0.80),vec2f(1.0),open);
  var o:GlintV;
  o.clip=vec4f((at.xy/at.w+q*shape*rad*2.0*f.viewport.zw)*near.w,near.zw);
  o.uv=q;o.look=vec2f(lit*mix(5.0+8.0*big,1.5+3.5*g.x*g.x,open),open);
  return o;
}
@fragment fn fs_glint(i:GlintV)->@location(0)vec4f{
  let r=length(i.uv);if(r>1.0){discard;}
  // In focus a bright point with a soft skirt; out of focus a flat disc with a brighter rim.
  let point=exp(-r*r*11.0)+0.12*(1.0-r)*(1.0-r);let disc=smoothstep(1.0,0.78,r)*(0.80+0.20*smoothstep(0.40,0.85,r));
  return vec4f(mix(vec3f(1.0,0.89,0.71),vec3f(1.0,0.80,0.50),i.look.y)*(i.look.x*mix(point,disc,i.look.y)),0.0);
}

// ---- Depth of field --------------------------------------------------------------------
struct ScreenV{@builtin(position)clip:vec4f,@location(0)uv:vec2f};
@vertex fn vs_screen(@builtin(vertex_index)i:u32)->ScreenV{
  let p=vec2f(f32((i<<1u)&2u),f32(i&2u));return ScreenV(vec4f(p.x*2.0-1.0,1.0-p.y*2.0,0.0,1.0),p);
}
@fragment fn fs_copy(i:ScreenV)->@location(0)vec4f{return textureSampleLevel(src,clampSmp,i.uv,0.0);}
// Round blur at half size. Each tap reads the mip that covers the gap to its neighbours.
@fragment fn fs_gather(i:ScreenV)->@location(0)vec4f{
  let here=textureSampleLevel(src,clampSmp,i.uv,0.0);let R=here.a*0.5;
  if(R<0.5){return here;}
  let texel=1.0/vec2f(textureDimensions(src));let lod=max(log2(R*0.30),0.0);
  var sum=vec4f(0.0);
  for(var k=0;k<36;k++){
    let r=sqrt((f32(k)+0.5)/36.0)*R;let a=f32(k)*2.39996;
    let c=textureSampleLevel(src,clampSmp,i.uv+vec2f(cos(a),sin(a))*r*texel,lod);
    sum+=vec4f(c.rgb,1.0)*smoothstep(r-1.5,r+0.5,c.a*0.5+0.5);
  }
  return vec4f(sum.rgb/max(sum.a,1e-3),here.a);
}
struct SoftOut{@location(0)color:vec4f,@builtin(frag_depth)depth:f32};
@fragment fn fs_soft(i:ScreenV)->SoftOut{
  let p=vec2i(i.clip.xy);let sharp=textureLoad(sharpTex,p,0);let e=f.viewport.zw*0.75;
  let soft=(textureSampleLevel(src,clampSmp,i.uv+e*vec2f(-1.0,-1.0),0.0)+textureSampleLevel(src,clampSmp,i.uv+e*vec2f(1.0,-1.0),0.0)
    +textureSampleLevel(src,clampSmp,i.uv+e*vec2f(-1.0,1.0),0.0)+textureSampleLevel(src,clampSmp,i.uv+e,0.0)).rgb*0.25;
  // Ambient occlusion reads this depth and darkens the creases between the triangles of the sea,
  // which out of focus is a grid of lines. There the depth of still water stands in for the waves.
  var z=textureLoad(depthTex,p,0);
  let far=f.invViewProj*vec4f(i.uv.x*2.0-1.0,1.0-i.uv.y*2.0,0.5,1.0);let v=normalize(far.xyz/far.w-f.cam.xyz);
  let flat=smoothstep(3.0,8.0,sharp.a)*smoothstep(0.02,0.12,-v.y)*step(1e-7,z);
  if(flat>0.0){let q=f.viewProj*vec4f(f.cam.xyz-v*(f.cam.y/v.y),1.0);z=mix(z,q.z/q.w,flat);}
  // Just in front of the far plane, or the engine's own sky would be drawn over this one.
  return SoftOut(vec4f(mix(sharp.rgb,soft,smoothstep(0.4,2.2,sharp.a)),step(1e-7,z)),max(z,1e-7));
}

// ---- Splash: a thin crown of water round the hull, and the spray thrown off its points --------
const POINTS=26.0;
struct DropV{@builtin(position)clip:vec4f,@location(0)uv:vec2f,@location(1)sun:f32,@location(2)@interpolate(flat)kind:f32,@location(3)fade:f32};
// Place on the oval the hull punches, xz, and its outward direction.
fn rim(a:f32)->vec4f{
  let along=normalize(u.axis.xz+vec2f(1e-5,0.0));let across=vec2f(-along.y,along.x);
  let c=cos(a);let s=sin(a);
  return vec4f(u.splash.xy+along*(c*0.33+0.12)+across*(s*0.19),normalize(along*(c*0.19)+across*(s*0.33)));
}
// Reach of the crown round the oval, 0 to 1: a few broad swells.
fn reach(a:f32)->f32{let p=vec2f(cos(a),sin(a));return 0.30+0.70*smoothstep(0.15,0.85,vn(p*2.7+5.0)*0.7+vn(p*6.0+1.3)*0.3);}
// Water lit from behind glows toward the sun and is pale elsewhere.
fn backlit(wp:vec3f)->f32{return pow(max(dot(normalize((wp-f.cam.xyz).xz),normalize(u.sun.xz)),0.0),6.0)*u.sun.w;}
@vertex fn vs_splash(@builtin(vertex_index)vi:u32,@builtin(instance_index)ii:u32)->DropV{
  var quad=array<vec2f,6>(vec2f(0,0),vec2f(1,0),vec2f(0,1),vec2f(0,1),vec2f(1,0),vec2f(1,1));let q=quad[vi];
  let age=u.splash.z;var o:DropV;
  if(ii<${CROWN_QUADS}u){
    let v=(f32(ii/${CROWN_SEGMENTS}u)+q.y)/${CROWN_ROWS}.0;
    let a=(f32(ii%${CROWN_SEGMENTS}u)+q.x)*${((Math.PI * 2) / CROWN_SEGMENTS).toFixed(5)};let r=rim(a);
    let tall=0.17*reach(a)*sin(pow(clamp(age/0.46,0.0,1.0),0.62)*3.1416);
    // The foot rides on the waves, a little under them, and the sheet opens outward like a bowl.
    let foot=r.xy+r.zw*(0.01+0.30*age);let out=foot+r.zw*tall*(0.10*v+0.62*v*v);
    let wp=vec3f(out.x,displace(foot).y+tall*(v*(1.35-0.35*v)-0.08),out.y);
    o.clip=f.viewProj*vec4f(wp,1.0);o.uv=vec2f(a,v);o.sun=backlit(wp);o.kind=0.0;o.fade=1.0-age/0.46;
    return o;
  }
  let h=hash4(vec2f(f32(ii),3.7));let g=hash4(vec2f(f32(ii),91.3));
  // Most of the spray leaves the points of the crown in strings; the rest is mist round the hull.
  let mist=step(0.72,g.w);let id=floor(h.x*POINTS);let own=hash4(vec2f(id,7.9));
  let a=mix((id+0.5+(own.x-0.5)*0.7+(h.y-0.5)*0.30)/POINTS,h.x,mist)*6.2832;let r=rim(a);
  let t=age-mix(0.16*h.z*h.z,0.10*h.z,mist);let big=pow(g.y,4.0);
  let lift=mix(mix(0.9,2.35,reach(a))*(0.62+0.38*h.w)*(0.85+0.3*own.y),mix(0.5,1.5,h.w),mist);
  let out=mix(mix(0.35,0.75,own.z)+(g.z-0.5)*0.16,mix(0.1,0.9,g.z),mist);
  let v=vec3f(r.z*out,lift-6.5*t,r.w*out);
  let level=displace(r.xy).y;let wp=vec3f(r.x+r.z*out*t,level+lift*t-3.25*t*t,r.y+r.w*out*t);
  // Barely longer than round: a fast shutter. Long streaks read as needles of glass.
  let view=normalize(wp-f.cam.xyz);let across2=v-view*dot(v,view);let speed=length(across2);
  let along=normalize(across2+vec3f(0.0,1e-4,0.0));let side=cross(along,view);
  // Shrinks into the surface, which would otherwise cut the drop in half.
  let rad=select(0.0,mix(0.0011,0.0042,big)*smoothstep(0.0,0.022,wp.y-level),t>0.0);let c=q*2.0-1.0;let half=rad+0.0006*speed;
  o.clip=f.viewProj*vec4f(wp+along*c.y*half+side*c.x*rad,1.0);
  o.uv=c;o.sun=backlit(wp);o.kind=1.0;o.fade=mix(1.0,sqrt(rad/max(half,1e-5)),0.7);
  return o;
}
@fragment fn fs_splash(i:DropV)->@location(0)vec4f{
  let px=max(fwidth(i.uv.y),1e-4);let lit=mix(vec3f(0.98,1.08,1.08),vec3f(2.10,1.86,1.46),i.sun);
  if(i.kind<0.5){
    // A film too thin to hide what is behind it. It shows by its threads and by the froth where it
    // tears and breaks up. A film that shows as a pane with a bright outline is a shard of glass.
    let v=i.uv.y;let p=vec2f(cos(i.uv.x),sin(i.uv.x));
    let top=0.50+0.30*vn(p*5.0+2.0)+0.20*(vn(p*11.0+v*1.5)-0.5)+0.05*(vn(p*41.0-v*3.0)-0.5);
    let left=(top-v)/px;if(left<0.0){discard;}
    let hole=vn(p*13.0+vec2f(v*3.0,-v*2.0))*0.6+vn(p*33.0-v*5.0)*0.4+0.30*(1.0-v)+0.60*(i.fade-0.55)-0.05;
    let film=smoothstep(0.46,0.58,hole);let tear=film*(1.0-smoothstep(0.56,0.68,hole));
    let thread=pow(vn(p*22.0+vec2f(v*9.0,v*7.0)),4.0)+0.5*pow(vn(p*47.0-vec2f(v*13.0,v*8.0)),4.0);
    let bead=smoothstep(4.5,1.5,left)*smoothstep(0.0,1.0,left);
    let froth=pow(vn(p*260.0+vec2f(v*70.0,-v*55.0)),5.0)*smoothstep(0.25,0.9,v/top);
    let a=(0.05+0.35*thread+0.45*tear+0.9*froth)*film*smoothstep(0.06,0.42,v)*smoothstep(0.0,0.35,(top-v)/top+0.12)*(0.45+1.1*vn(p*150.0+vec2f(v*38.0,-v*31.0)))+0.02*bead*film;
    return vec4f(mix(vec3f(0.46,0.76,0.77),lit,clamp(0.20+1.6*thread+0.3*bead+0.5*tear+2.0*froth,0.0,1.0)),clamp(a,0.0,0.8)*smoothstep(0.0,0.35,i.fade));
  }
  let r2=dot(i.uv,i.uv);if(r2>1.0){discard;}
  return vec4f(lit*(0.70+0.70*(1.0-r2)),(1.0-r2)*(1.0-0.3*r2)*i.fade);
}

// ---- Sky -------------------------------------------------------------------------------
struct SkyV{@builtin(position)clip:vec4f,@location(0)ndc:vec2f};
@vertex fn vs_sky(@builtin(vertex_index)i:u32)->SkyV{
  let p=vec2f(f32((i<<1u)&2u),f32(i&2u))*2.0-1.0;return SkyV(vec4f(p,0.0,1.0),p);
}
@fragment fn fs_sky(i:SkyV)->@location(0)vec4f{
  let d=normalize(f.fwd.xyz+i.ndc.x*f.right.xyz+i.ndc.y*f.up.xyz);
  var c=sky(d);
  // The haze over the horizon is warm all the way round and dims the sky away from the sun.
  let toSun=max(dot(normalize(d.xz),normalize(u.sun.xz)),0.0);
  c*=mix(vec3f(1.0),mix(vec3f(0.80,0.75,0.68),vec3f(1.06,1.03,1.0),pow(toSun,5.0)*u.sun.w),exp(-max(d.y,0.0)*13.0));
  // High, thin cloud: long soft bands, a few percent brighter and warmer than the sky.
  let q=vec2f(d.x/(d.y+0.16),1.0/(d.y+0.16))*vec2f(1.1,1.7)+vec2f(u.lengths.w*0.004,0.0);
  let n=vn(q)*0.5+vn(q*2.1+3.7)*0.3+vn(q*4.6+9.1)*0.2;
  c=mix(c,vec3f(1.36,1.20,1.04),0.30*smoothstep(0.42,0.78,n)*smoothstep(0.015,0.09,d.y));
  return vec4f(c,select(0.0,blurAt(1e4),u.lens.y>0.0));
}
`;

const array2d = { sampleType: 'float', viewDimension: '2d-array' } as const;
const seaLayout = [
  { binding: 0, visibility: VERTEX | FRAGMENT, buffer: { type: 'uniform' } },
  { binding: 1, visibility: VERTEX | FRAGMENT, sampler: { type: 'filtering' } },
  { binding: 2, visibility: VERTEX, texture: array2d },
  { binding: 3, visibility: VERTEX | FRAGMENT, texture: array2d },
] satisfies LayoutEntries;
const litLayout = [
  ...seaLayout,
  { binding: 4, visibility: FRAGMENT, texture: { sampleType: 'float' } },
] satisfies LayoutEntries;
const copyLayout = [
  { binding: 5, visibility: FRAGMENT, texture: { sampleType: 'float' } },
  { binding: 8, visibility: FRAGMENT, sampler: { type: 'filtering' } },
] satisfies LayoutEntries;
const softLayout = [
  ...copyLayout,
  { binding: 6, visibility: FRAGMENT, texture: { sampleType: 'float' } },
  { binding: 7, visibility: FRAGMENT, texture: { sampleType: 'depth' } },
] satisfies LayoutEntries;
const gridBuffers = [
  { arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] },
] satisfies CustomRenderPassDesc['vertexBuffers'];

/** Compiles every shader of the sea in the background. Call it before `createSea`, which needs them on the spot. */
export const compileSea = (viewer: ViewerHandle): Promise<void> =>
  compileAhead(viewer, SEA_WGSL, [
    { vertex: 'vs_caustic', fragment: 'fs_caustic', layout: seaLayout, format: 'r16float', samples: CAUSTIC_SAMPLES },
    { vertex: 'vs_sea', fragment: 'fs_sea', layout: litLayout, buffers: gridBuffers },
    { vertex: 'vs_sea', fragment: 'fs_sea_far', layout: litLayout, buffers: gridBuffers },
    { vertex: 'vs_within', fragment: 'fs_within', layout: litLayout },
    { vertex: 'vs_sky', fragment: 'fs_sky', layout: litLayout },
    { vertex: 'vs_glint', fragment: 'fs_glint', layout: seaLayout },
    { vertex: 'vs_splash', fragment: 'fs_splash', layout: seaLayout },
    { vertex: 'vs_screen', fragment: 'fs_soft', layout: softLayout },
    { vertex: 'vs_screen', fragment: 'fs_gather', layout: copyLayout },
  ]);

/** Radius of the outer wall at evenly spaced heights, base to mouth. */
function hullProfile(mesh: MeshData): { yMin: number; yMax: number; radii: Float32Array } {
  const p = mesh.positions;
  let yMin = Infinity;
  let yMax = -Infinity;
  for (let i = 1; i < p.length; i += 3) {
    yMin = Math.min(yMin, p[i]!);
    yMax = Math.max(yMax, p[i]!);
  }
  const step = (yMax - yMin) / (PROFILE_SAMPLES - 1);
  const radii = new Float32Array(PROFILE_SAMPLES);
  // The mesh is a hollow lathe, so the widest point where an edge crosses a height is the outer wall.
  for (let e = 0; e < mesh.indices.length; e++) {
    const a = mesh.indices[e]! * 3;
    const b = mesh.indices[e % 3 === 2 ? e - 2 : e + 1]! * 3;
    const ya = p[a + 1]!;
    const yb = p[b + 1]!;
    const ra = Math.hypot(p[a]!, p[a + 2]!);
    const rb = Math.hypot(p[b]!, p[b + 2]!);
    const last = Math.floor((Math.max(ya, yb) - yMin) / step + 1e-4);
    for (let s = Math.ceil((Math.min(ya, yb) - yMin) / step - 1e-4); s <= last; s++) {
      const t = yb === ya ? 0 : Math.min(1, Math.max(0, (yMin + s * step - ya) / (yb - ya)));
      radii[s] = Math.max(radii[s]!, ra + (rb - ra) * t);
    }
  }
  return { yMin, yMax, radii };
}

/**
 * Registers the sea passes. Returns null when the backend cannot run them; the caller then
 * keeps the engine's own water and seabed meshes. Call after `setOceanIfft` has resolved.
 */
export function createSea(viewer: ViewerHandle, bottle: MeshData): Sea | null {
  const waves = viewer.getOceanDebugViews();
  if (viewer.backend !== 'webgpu' || !waves) return null;

  const { yMin, yMax, radii } = hullProfile(bottle);
  const data = new Float32Array(36 + PROFILE_SAMPLES);
  data.set(waves.cascadeLengths, 0);
  data.set(radii, 36);
  const blurred = (): boolean => data[33]! > 0;

  const grid = oceanClipmapGrid({ innerRadius: 3.2, maxRadius: 450, innerRings: 50, rings: 170 });
  /** Everything the passes share on the graphics card, and what is drawn ahead of the opaque pass. */
  const createShared = ({ device, queue, frameUniformBuffer }: Gpu) => {
    const upload = (src: Float32Array | Uint32Array, usage: number) => {
      const buffer = device.createBuffer({ size: src.byteLength, usage: usage | USAGE.COPY_DST });
      queue.writeBuffer(buffer, 0, src);
      return buffer;
    };
    const uniforms = upload(data, USAGE.UNIFORM);
    const vertices = upload(grid.positions as Float32Array, USAGE.VERTEX);
    const indices = upload(grid.indices as Uint32Array, USAGE.INDEX);
    const linear = { magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear' };
    const repeat = device.createSampler({
      ...linear,
      addressModeU: 'repeat',
      addressModeV: 'repeat',
      maxAnisotropy: 8,
    });
    const clamp = device.createSampler(linear);
    const views = viewer.getOceanDebugViews() ?? waves;

    const caustics = device.createTexture({
      size: [CAUSTIC_SIZE, CAUSTIC_SIZE],
      format: 'r16float',
      mipLevelCount: CAUSTIC_MIPS,
      usage: TARGET,
    });
    const causticSamples = device.createTexture({
      size: [CAUSTIC_SIZE, CAUSTIC_SIZE],
      format: 'r16float',
      sampleCount: CAUSTIC_SAMPLES,
      usage: TARGET,
    });

    const frameLayout = device.createBindGroupLayout({
      entries: [{ binding: 0, visibility: VERTEX | FRAGMENT, buffer: { type: 'uniform' } }],
    });
    const layouts = {
      sea: device.createBindGroupLayout({ entries: seaLayout }),
      lit: device.createBindGroupLayout({ entries: litLayout }),
      copy: device.createBindGroupLayout({ entries: copyLayout }),
      soft: device.createBindGroupLayout({ entries: softLayout }),
    };
    const frameGroup = device.createBindGroup({
      layout: frameLayout,
      entries: [{ binding: 0, resource: { buffer: frameUniformBuffer } }],
    });
    const seaEntries = [
      { binding: 0, resource: { buffer: uniforms } },
      { binding: 1, resource: repeat },
      { binding: 2, resource: views.displacementView },
      { binding: 3, resource: views.slopeView },
    ];
    const seaGroup = device.createBindGroup({ layout: layouts.sea, entries: seaEntries });
    const litGroup = device.createBindGroup({
      layout: layouts.lit,
      entries: [...seaEntries, { binding: 4, resource: caustics.createView() }],
    });
    const copyFrom = (view: unknown) =>
      device.createBindGroup({
        layout: layouts.copy,
        entries: [
          { binding: 5, resource: view },
          { binding: 8, resource: clamp },
        ],
      });

    const module = device.createShaderModule({ code: SEA_WGSL });
    const pipeline = (
      vertex: string,
      fragment: string,
      layout: keyof typeof layouts,
      format: string,
      options: {
        topology?: string;
        buffers?: unknown[];
        blend?: object;
        depthWrite?: boolean;
        samples?: number;
      } = {},
    ) =>
      device.createRenderPipeline({
        layout: device.createPipelineLayout({ bindGroupLayouts: [frameLayout, layouts[layout]] }),
        vertex: { module, entryPoint: vertex, buffers: options.buffers ?? [] },
        fragment: { module, entryPoint: fragment, targets: [{ format, blend: options.blend }] },
        primitive: { topology: options.topology ?? 'triangle-list' },
        multisample: { count: options.samples ?? 1 },
        ...(options.depthWrite !== undefined && {
          depthStencil: {
            format: 'depth32float',
            depthWriteEnabled: options.depthWrite,
            depthCompare: 'greater-equal',
          },
        }),
      });
    const HDR = 'rgba16float';
    const pipelines = {
      caustic: pipeline('vs_caustic', 'fs_caustic', 'sea', 'r16float', {
        topology: 'triangle-strip',
        blend: { color: ADD, alpha: ADD },
        samples: CAUSTIC_SAMPLES,
      }),
      causticMip: pipeline('vs_screen', 'fs_copy', 'copy', 'r16float'),
      sea: pipeline('vs_sea', 'fs_sea_far', 'lit', HDR, { buffers: gridBuffers, depthWrite: true }),
      sky: pipeline('vs_sky', 'fs_sky', 'lit', HDR, { depthWrite: false }),
      copy: pipeline('vs_screen', 'fs_copy', 'copy', HDR),
      gather: pipeline('vs_screen', 'fs_gather', 'copy', HDR),
    };

    const mipViews = (texture: { createView(d: object): unknown }, count: number): unknown[] =>
      Array.from({ length: count }, (_, m) => texture.createView({ baseMipLevel: m, mipLevelCount: 1 }));
    const causticViews = mipViews(caustics, CAUSTIC_MIPS);
    const causticMipGroups = causticViews.slice(0, -1).map(copyFrom);
    const causticSampleView = causticSamples.createView();

    /** Textures the size of the frame, for the blurred sea. */
    const createScreen = (width: number, height: number) => {
      const half = [Math.ceil(width / 2), Math.ceil(height / 2)];
      const sharp = device.createTexture({ size: [width, height], format: HDR, usage: TARGET });
      const depth = device.createTexture({ size: [width, height], format: 'depth32float', usage: TARGET });
      const small = device.createTexture({ size: half, format: HDR, mipLevelCount: 4, usage: TARGET });
      const soft = device.createTexture({ size: half, format: HDR, usage: TARGET });
      const smallViews = mipViews(small, 4);
      return {
        width,
        height,
        textures: [sharp, depth, small, soft],
        sharpView: sharp.createView(),
        depthView: depth.createView(),
        softView: soft.createView(),
        // Full size to half size, then down the mips; and all of those into the blur.
        steps: [sharp.createView(), ...smallViews.slice(0, -1)].map((from, k) => ({
          from: copyFrom(from),
          to: smallViews[k],
        })),
        gatherGroup: copyFrom(small.createView()),
        softGroup: device.createBindGroup({
          layout: layouts.soft,
          entries: [
            { binding: 5, resource: soft.createView() },
            { binding: 6, resource: sharp.createView() },
            { binding: 7, resource: depth.createView() },
            { binding: 8, resource: clamp },
          ],
        }),
      };
    };
    let screen: ReturnType<typeof createScreen> | null = null;

    const drawGrid = (pass: Pass): void => {
      pass.setVertexBuffer(0, vertices);
      pass.setIndexBuffer(indices, 'uint32');
      pass.drawIndexed(grid.indices.length);
    };
    const drawInto = (
      encoder: Encoder,
      view: unknown,
      pipe: unknown,
      group: unknown,
      vertexCount: number,
      instanceCount = 1,
      resolveTarget?: unknown,
    ): void => {
      const pass = encoder.beginRenderPass({
        colorAttachments: [
          { view, resolveTarget, loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0] },
        ],
      });
      pass.setPipeline(pipe);
      pass.setBindGroup(0, frameGroup);
      pass.setBindGroup(1, group);
      pass.draw(vertexCount, instanceCount);
      pass.end();
    };

    return {
      seaGroup,
      litGroup,
      softGroup: () => screen?.softGroup ?? null,
      drawGrid,
      prepare(encoder: Encoder, width: number, height: number): void {
        data[34] = (data[34]! + 0.7549) % 1;
        data[35] = (data[35]! + 0.5698) % 1;
        queue.writeBuffer(uniforms, 0, data);
        const { caustic } = pipelines;
        const strip = (CAUSTIC_CELLS + 1) * 2;
        drawInto(encoder, causticSampleView, caustic, seaGroup, strip, CAUSTIC_CELLS, causticViews[0]);
        causticMipGroups.forEach((group, m) =>
          drawInto(encoder, causticViews[m + 1], pipelines.causticMip, group, 3),
        );
        if (!blurred()) return;
        if (screen?.width !== width || screen.height !== height) {
          screen?.textures.forEach((t) => t.destroy());
          screen = createScreen(width, height);
        }
        const pass = encoder.beginRenderPass({
          colorAttachments: [
            { view: screen.sharpView, loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0] },
          ],
          depthStencilAttachment: {
            view: screen.depthView,
            depthClearValue: 0,
            depthLoadOp: 'clear',
            depthStoreOp: 'store',
          },
        });
        pass.setBindGroup(0, frameGroup);
        pass.setBindGroup(1, litGroup);
        pass.setPipeline(pipelines.sea);
        drawGrid(pass);
        pass.setPipeline(pipelines.sky);
        pass.draw(3);
        pass.end();
        for (const { from, to } of screen.steps) drawInto(encoder, to, pipelines.copy, from, 3);
        drawInto(encoder, screen.softView, pipelines.gather, screen.gatherGroup, 3);
      },
      destroy(): void {
        const own = [uniforms, vertices, indices, caustics, causticSamples];
        for (const r of [...own, ...(screen?.textures ?? [])]) r.destroy();
      },
    };
  };
  // Lives and dies with the first pass, so the engine can rebuild the passes on a new device.
  let shared: ReturnType<typeof createShared> | null = null;
  viewer.addComputePass({
    id: 'sea-prepare',
    stage: 'preOpaque',
    createResources(ctx) {
      const own = createShared(ctx);
      shared = own;
      return { destroy: own.destroy };
    },
    execute: (encoder, ctx) => shared?.prepare(encoder, ctx.width, ctx.height),
  });

  const addPass = (
    id: string,
    entry: string,
    options: Partial<CustomRenderPassDesc> & {
      layout: LayoutEntries;
      active?: () => boolean;
      render: (pass: Pass, gpu: ReturnType<typeof createShared>) => void;
    },
  ): void => {
    const { layout, active, render, ...desc } = options;
    viewer.addRenderPass({
      id,
      wgsl: SEA_WGSL,
      vertexEntry: `vs_${entry}`,
      fragmentEntry: `fs_${entry}`,
      stage: 'postOpaque',
      includeFrameBindGroup: true,
      bindGroupLayoutEntries: layout,
      ...desc,
      draw(pass) {
        if (shared && (!active || active())) render(pass, shared);
      },
    });
  };
  const sharp = (): boolean => !blurred();
  addPass('sea-surface', 'sea', {
    layout: litLayout,
    depthWrite: true,
    vertexBuffers: gridBuffers,
    active: sharp,
    render(pass, gpu) {
      pass.setBindGroup(1, gpu.litGroup);
      gpu.drawGrid(pass);
    },
  });
  addPass('sea-within-hull', 'within', {
    layout: litLayout,
    depthWrite: true,
    topology: 'triangle-strip',
    render(pass, gpu) {
      pass.setBindGroup(1, gpu.litGroup);
      pass.draw((WITHIN_CELLS + 1) * 2, WITHIN_CELLS);
    },
  });
  addPass('sea-soft', 'soft', {
    vertexEntry: 'vs_screen',
    layout: softLayout,
    depthWrite: true,
    active: blurred,
    render(pass, gpu) {
      pass.setBindGroup(1, gpu.softGroup());
      pass.draw(3);
    },
  });
  // Passes that do not write depth run after the engine's own sky, so this one replaces it.
  addPass('sea-sky', 'sky', {
    layout: litLayout,
    active: sharp,
    render(pass, gpu) {
      pass.setBindGroup(1, gpu.litGroup);
      pass.draw(3);
    },
  });
  addPass('sea-glints', 'glint', {
    layout: seaLayout,
    blend: { color: ADD, alpha: { ...ADD, srcFactor: 'zero' } },
    topology: 'triangle-strip',
    render(pass, gpu) {
      pass.setBindGroup(1, gpu.seaGroup);
      pass.draw(4, GLINT_RINGS * GLINT_SPOKES);
    },
  });
  // After the glass, so the drops in front of the bottle are not refracted by it.
  addPass('sea-splash', 'splash', {
    layout: seaLayout,
    stage: 'transparent',
    blend: 'alpha',
    active: () => data[26]! > 0 && data[26]! < SPLASH_SECONDS,
    render(pass, gpu) {
      pass.setBindGroup(1, gpu.seaGroup);
      pass.draw(6, CROWN_QUADS + SPLASH_DROPS);
    },
  });

  return {
    update(s: SeaState): void {
      const [px, py, pz] = s.hullPos;
      const [ax, ay, az] = s.hullAxis;
      data[3] = s.time;
      data.set([px, py, pz, yMin, ax, ay, az, yMax], 4);
      // The base is always the low end. A bottle lying down also wets the axis toward the neck.
      const from = yMin + 0.1;
      let to = from;
      if (ay < 0.8) while (to < yMax && py + ay * to < 0.12) to += 0.05;
      data.set([px + ax * from, pz + az * from, px + ax * to, pz + az * to], 12);
      data.set([...s.corkPos, s.rings, ...s.corkAxis, s.foam], 16);
      data.set([...s.splashXZ, s.splashAge, s.cast], 24);
      data.set([...s.sunDir, s.sunStrength, s.focus, s.aperture], 28);
    },
  };
}
