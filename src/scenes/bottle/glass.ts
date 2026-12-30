import type { Vec3, ViewerHandle } from '@gelatin/engine';
import type { CustomRenderPassDesc } from '@gelatin/engine/gpu';
import { compileAhead } from '../../core/viewer-util';
import { BODY_RADIUS, BOTTLE_BASE_Y, BOTTLE_TOP_Y, createGlassSection } from './bottle-geom';

/**
 * The glass of the bottle, traced by one WGSL pass over the finished picture of sea, card, cork and
 * scroll.
 *
 * The bottle is a solid of revolution, so its distance field is a flat one: the cut through its axis,
 * drawn once into a small texture. Each pixel follows one ray by it through outer wall, inner wall,
 * cavity and out again, bending at every surface and losing light to the length of glass it crosses.
 * The thick edges, the lens in the base and the ring of the lip all come from that path, none is
 * painted. What the ray meets is looked up in the picture behind the glass by way of its depth.
 */

/**
 * Everything that sets the look, for tuning by eye: change a value, rebuild, shoot.
 *
 * Lengths are in metres (the body is 0.34 across, its wall 0.018 thick). Colours are linear light as
 * (red, green, blue): 0.2 is the open water, 0.6 a light grey, 1.5 and over is white on screen.
 * Places near the outline are given as the cosine between glass and eye: 0 is the very edge, 0.3 is 5 %
 * of the radius further in, 0.6 is 20 %, 1 is the middle.
 */
const LOOK = {
  // ---- The glass itself ----
  /** Refractive index. Higher bends more and reflects more. Bottle glass is 1.52, water 1.33. */
  IOR: 1.5,
  /** Light lost per metre of glass. The gap between red and the rest is the teal; all three, the depth. */
  ABSORB: [15.0, 4.6, 5.6],
  /** Paths through the glass much shorter than this stay clear: the higher, the clearer the middle. */
  CLEAR: 0.1,
  /** The most glass a path counts for, however long it is: the lower, the lighter the heel. */
  DEEPEST: 0.12,
  /** Tilt, in radians, of the slow ripples that hand-blown glass has, outside and inside. */
  RIPPLE_OUTER: 0.008,
  RIPPLE_INNER: 0.012,
  /** Share of the light all round that a trapped ray still brings: fills heel, shoulder and lip. */
  TRAPPED: [0.3, 0.43, 0.39],
  /** How often light may bounce inside a wall before it counts as trapped. More is livelier, then noisy. */
  BOUNCES: 3,
  /** What old glass leaves of the scroll inside it. */
  INSIDE: [1.07, 0.98, 0.85],
  /** And of what is within 15 mm of the inner wall, as the cork is: all its light comes through the glass. */
  TIGHT: [0.8, 0.78, 0.77],
  /**
   * What is left of things behind the bottle across the 0.3 m of its body; the narrow neck is clearer.
   * This sets the tone of the bright card through the glass, MIST that of the dark water.
   */
  BEHIND: [0.64, 0.76, 0.7],
  /**
   * Bright things behind the bottle lose more than dark ones, as old glass scatters glare: at 1 a white
   * card comes through at well under half and the water all but whole. 0 treats all alike.
   */
  GLARE_LOSS: 1.4,
  /**
   * How many times over the glass bends the view of what lies behind it. 1 is an empty bottle, which
   * hardly shifts anything; more draws edges behind it along its sides, as thick uneven glass does.
   */
  BEND: 4.0,
  /** And only this many times in the heel, whose lens would otherwise pull a patch of the card down into it. */
  BEND_HEEL: 0.8,
  /** Half width over which things behind the bottle are smeared across it. */
  SMEAR: 0.016,
  /**
   * Pale light that the damp air in the bottle adds per metre of it, up to 0.3 m. DRIFT is how much it
   * comes and goes from place to place: 0 is an even haze, 1 has dark gaps.
   */
  MIST: [0.42, 0.66, 0.68],
  MIST_DRIFT: 0.55,

  // ---- What it reflects ----
  /** Sky at the horizon, at the horizon under the sun, a third of the way up, and overhead. */
  SKY_LOW: [1.14, 1.19, 1.17],
  SKY_SUNWARD: [1.84, 1.5, 1.1],
  SKY_MID: [0.86, 1.0, 1.1],
  SKY_TOP: [0.3, 0.46, 0.53],
  /** Water seen in the glass, close by and toward the horizon. */
  WATER_NEAR: [0.04, 0.14, 0.15],
  WATER_FAR: [0.22, 0.38, 0.4],
  /** Broad soft light from behind the eye: the pale veil over the middle of the glass. */
  FILL: [0.3, 0.36, 0.38],
  /** Two tall soft windows. AT is where the streak lies on the body: -1 left edge, 0 middle, 1 right. */
  WINDOW_A: [9.5, 9.5, 9.0],
  WINDOW_A_AT: -0.74,
  WINDOW_A_WIDTH: 0.05,
  WINDOW_B: [7.0, 5.6, 3.6],
  WINDOW_B_AT: 0.8,
  WINDOW_B_WIDTH: 0.03,
  /** Their edge toward the middle of the bottle: 1 as crisp as the outer one, 0.3 a long soft fade. */
  WINDOW_FEATHER: 0.8,
  /** How much they wax and wane along the bottle, 0 for an even bar of light. */
  WINDOW_BREAK: 0.6,
  /** Light from behind that only grazes the glass: the bright line along its outline, and its width. */
  RIM: [3.4, 3.4, 3.1],
  RIM_WIDTH: 0.3,
  /**
   * The bright sky behind the bottle in the glass just inside its outline: a broad white band along the
   * sides that face SHEEN_FROM (right, up on the screen). COVER is how much it hides of what is behind,
   * so it is lighter than the water but darker than the card. AT and WIDTH: its middle and half width.
   * CRISP: how much sharper it ends toward the middle of the bottle than toward the outline.
   */
  SHEEN: [1.35, 1.42, 1.38],
  SHEEN_COVER: 0.68,
  SHEEN_FROM: [-0.75, 0.66],
  SHEEN_AT: 0.36,
  SHEEN_WIDTH: 0.16,
  SHEEN_CRISP: 2.5,
  /**
   * Fine streaks along the bottle, left in the glass when it was drawn out: how far they break the sheen
   * up into brush strokes, 0 for none, and how much of a veil of it they carry in toward the middle.
   */
  STREAKS: 0.4,
  STREAK_VEIL: 0.2,
  /** Light that the wall leads up and lets out at the top edge of the lip. */
  LIP: [0.65, 0.68, 0.62],
  /** The sun: light of its disc and of the glow round it, and the disc's radius in radians. */
  SUN: [14.0, 11.5, 8.0],
  SUN_GLOW: [1.0, 0.78, 0.5],
  SUN_RADIUS: 0.05,
  /**
   * The sun on the turn of the shoulder: a white spot in a soft glow, and its radius in radians. FACING is
   * how the glass is turned where it sits: (across to the right, along to the mouth, toward the eye).
   */
  SPARK: [60.0, 50.0, 36.0],
  SPARK_FACING: [-0.76, 0.36, 0.54],
  SPARK_RADIUS: 0.09,
  /**
   * Sunlight that the thick base gathers into a net of bright lines, on the side away from the sun: its
   * light, the size of its meshes, how thin the lines are (higher is thinner) and how far up it reaches.
   */
  CAUSTIC: [1.6, 1.4, 0.9],
  CAUSTIC_MESH: 0.17,
  CAUSTIC_THIN: 7,
  CAUSTIC_REACH: 0.09,
  /** No highlight is brighter than this. The bloom starts at 1.18 and gets wide above 4. */
  HIGHLIGHT_CAP: 5.0,

  // ---- Water outside and on it ----
  /**
   * How far behind the submerged part the water lies that shows through it. The further, the more its
   * waves are bent and squeezed together; past 0.4 they turn into scratches.
   */
  WATER_BEHIND: 0.2,
  /** Cell size of the water beads, share of the cells that hold one, and how domed they are. */
  BEAD_CELL: 0.02,
  BEAD_SHARE: 0.05,
  BEAD_DOME: 0.7,
} as const satisfies Record<string, number | readonly number[]>;

/** The section texture: metres per texel, its lower left corner and its size. */
const TEXEL = 0.0007;
const LOW = [0, BOTTLE_BASE_Y - 0.006] as const;
const SIZE = [256, 1368] as const;
// WebGPU flag values. The DOM typings in this project do not declare the GPU globals.
const VERTEX = 1;
const FRAGMENT = 2;
const UNIFORM = 64 | 8; // written from here
const TARGET = 4 | 16; // sampled and drawn to
/** The scene's alpha is its share of ambient occlusion, which was measured without the glass. */
const COVER = {
  color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
  alpha: { srcFactor: 'zero', dstFactor: 'one-minus-src-alpha', operation: 'add' },
} as const;

export interface GlassState {
  readonly time: number;
  /** The bottle's origin and its own axes in the world. */
  readonly pos: Readonly<Vec3>;
  readonly right: Readonly<Vec3>;
  readonly axis: Readonly<Vec3>;
  readonly fwd: Readonly<Vec3>;
  /**
   * Whether scroll or cork may be inside. While the bottle is empty, whatever shows within its outline
   * lies behind it, even the card whose plane passes through the cavity, and is bent and dimmed as such.
   */
  readonly holds: boolean;
  /** Direction to the sun the water shows, and how much of it. */
  readonly sunDir: Readonly<Vec3>;
  readonly sunStrength: number;
}

export interface Glass {
  update(state: GlassState): void;
}

const vec = (v: readonly number[]): string => `vec${v.length}f(${v.join(',')})`;

const GLASS_WGSL = /* wgsl */ `
${Object.entries(LOOK)
  .map(([name, v]) => (typeof v === 'number' ? `const ${name}:f32=${v};` : `const ${name}=${vec(v)};`))
  .join('\n')}
const RADIUS:f32=${BODY_RADIUS + 0.002};const BOTTOM:f32=${BOTTLE_BASE_Y - 0.002};const TOP:f32=${BOTTLE_TOP_Y + 0.002};

struct Frame{viewProj:mat4x4f,invViewProj:mat4x4f,shadowViewProj:mat4x4f,cam:vec4f,right:vec4f,up:vec4f,fwd:vec4f,viewport:vec4f,sunDir:vec4f,sunCol:vec4f};
struct Bottle{
  pos:vec4f,          // origin, time
  x:vec4f,y:vec4f,z:vec4f, // its axes in the world; x.w is 1 when something may be inside
  sun:vec4f,          // direction, strength
};
@group(0)@binding(0)var<uniform>f:Frame;
@group(1)@binding(0)var<uniform>b:Bottle;
@group(1)@binding(1)var smp:sampler;
@group(1)@binding(2)var sectionTex:texture_2d<f32>;
@group(1)@binding(3)var sceneTex:texture_2d<f32>;
@group(1)@binding(4)var depthTex:texture_depth_2d;

fn toWorld(v:vec3f)->vec3f{return b.x.xyz*v.x+b.y.xyz*v.y+b.z.xyz*v.z;}
fn toLocal(v:vec3f)->vec3f{return vec3f(dot(v,b.x.xyz),dot(v,b.y.xyz),dot(v,b.z.xyz));}
// From "Hash without Sine" by David Hoskins, https://www.shadertoy.com/view/4djSRW. Copyright (c) 2014 David Hoskins, MIT License (same terms as LICENSE).
fn hash(p:vec3f)->vec4f{
  var q=fract(vec4f(p.xyzx)*vec4f(0.1031,0.1030,0.0973,0.1099));
  q+=dot(q,q.wzxy+33.33);
  return fract((q.xxyz+q.yzzw)*q.zywx);
}

// ---- Shape -----------------------------------------------------------------------------
// x: distance to the glass, negative inside it. yz: which way its nearest surface faces, as radius
// and height. w: 1 on the outer wall, 0 on the inner.
fn section(p:vec3f)->vec4f{
  return textureSampleLevel(sectionTex,smp,(vec2f(length(p.xz),p.y)-${vec(LOW)})/${vec([SIZE[0] * TEXEL, SIZE[1] * TEXEL])},0.0);
}
fn facing(p:vec3f,s:vec4f)->vec3f{
  return normalize(vec3f(p.xz/max(length(p.xz),1e-5)*s.y,s.z).xzy);
}
// Distance to the next surface, or -1 past reach. side is 1 in the air and -1 in the glass.
fn march(o:vec3f,d:vec3f,side:f32,reach:f32)->f32{
  var t=0.0;
  for(var i=0;i<56;i++){
    let p=o+d*t;let s=section(p);let h=s.x*side;
    if(h<0.00012){return t+h/max(-side*dot(facing(p,s),d),0.15);}
    t+=max(h,0.0003);
    if(t>reach){return -1.0;}
  }
  return t;
}
// Where a ray enters and leaves the cylinder that just holds the bottle.
fn bounds(o:vec3f,d:vec3f)->vec2f{
  let a=max(dot(d.xz,d.xz),1e-8);let h=dot(o.xz,d.xz);let q=h*h-a*(dot(o.xz,o.xz)-RADIUS*RADIUS);
  if(q<=0.0){return vec2f(1.0,-1.0);}
  let y=(vec2f(BOTTOM,TOP)-o.y)/select(d.y,1e-6,abs(d.y)<1e-6);
  return vec2f(max((-h-sqrt(q))/a,min(y.x,y.y)),min((-h+sqrt(q))/a,max(y.x,y.y)));
}
// Slow ripples, longer along the axis, the way the glass was drawn out.
fn uneven(p:vec3f,seed:f32)->vec3f{
  let q=p*vec3f(29.0,13.0,29.0)+seed;
  return vec3f(sin(q.y+1.8*sin(q.z)),0.5*sin(q.x+q.z*0.7+q.y*0.5),sin(q.y*0.9+1.9*sin(q.x+1.0)));
}
// Tilt that the water beads give the outer wall: one dome in some of the cells of a grid.
fn beads(p:vec3f)->vec3f{
  let base=floor(p/BEAD_CELL-0.5);var tilt=vec3f(0.0);
  for(var i=0u;i<8u;i++){
    let id=base+vec3f(f32(i&1u),f32((i>>1u)&1u),f32(i>>2u));let h=hash(id+7.0);
    if(h.w>BEAD_SHARE){continue;}
    let c=(id+0.25+0.5*h.xyz)*BEAD_CELL;let s=section(c);
    let o=p-(c-facing(c,s)*s.x);let r=BEAD_CELL*mix(0.10,0.34,h.y*h.y);let q=dot(o,o)/(r*r);
    if(q<1.0&&s.w>0.5){tilt+=o/r*BEAD_DOME*(0.4+q);}
  }
  return tilt;
}

// ---- Light -----------------------------------------------------------------------------
var<private>across:vec3f; // square to the axis, to the right as the eye sees the bottle standing
var<private>toward:vec3f; // square to the axis, toward the eye
var<private>nearest:f32;  // distance of the front of the glass along the view
var<private>straight:vec3f; // the view ray in the world, before the glass bends it
var<private>entered:vec3f;  // where it first came into the cavity, in the world

// Crisp toward the edge of the bottle, feathered toward its middle.
fn window(x:f32,at:f32,width:f32)->f32{
  let q=(x-at)/width*select(WINDOW_FEATHER,1.0,(x-at)*at>0.0);return exp(-q*q);
}
// What a mirror shows in a direction: the sky the sea has, dark water under it, and the windows,
// which stand beside the bottle and turn with it.
fn surroundings(d:vec3f,y:f32)->vec3f{
  let sun=b.sun.xyz;let s=max(dot(d,sun),0.0)*b.sun.w;
  let side=max(dot(normalize(d.xz+vec2f(1e-5)),normalize(sun.xz)),0.0)*b.sun.w;
  var c=mix(mix(SKY_LOW,SKY_SUNWARD,pow(side,7.0)),SKY_MID,1.0-exp(-max(d.y,0.0)*5.0));
  c=mix(c,SKY_TOP,smoothstep(0.12,0.75,d.y));
  c=mix(c,mix(WATER_FAR,WATER_NEAR,smoothstep(0.0,-0.45,d.y)),smoothstep(0.02,-0.03,d.y));
  c+=SUN_GLOW*(0.25*pow(s,14.0)+0.75*pow(s,90.0))+SUN*smoothstep(cos(SUN_RADIUS),cos(SUN_RADIUS*0.5),s);
  let a=dot(d,b.y.xyz);let x=dot(d,across);let z=dot(d,toward);
  // A wall facing x mirrors light from twice that angle, so the half angle is the place on the glass.
  let at=sin(0.5*atan2(x,z));let tall=smoothstep(0.92,0.60,abs(a))*smoothstep(0.03,0.13,y-BOTTOM);
  // Over a cork or a roll in the neck they would lie as bars of metal.
  let bare=1.0-0.8*b.x.w*smoothstep(TOP-0.14,TOP-0.10,y);
  let waver=0.5+0.28*sin(y*17.0+1.0)+0.22*sin(y*41.0+2.6);
  c+=(WINDOW_A*window(at,WINDOW_A_AT,WINDOW_A_WIDTH)+WINDOW_B*window(at,WINDOW_B_AT,WINDOW_B_WIDTH))*tall*bare*mix(1.0,waver*1.6,WINDOW_BREAK);
  return c+FILL*smoothstep(-0.2,0.9,z);
}
// What the first surface mirrors on top of that: the line of light on the outline, and the spark of sun,
// which the root of the neck faces too but does not get.
fn glints(p:vec3f,mirrored:vec3f,c:f32)->vec3f{
  let at=normalize(across*SPARK_FACING.x+b.y.xyz*SPARK_FACING.y+toward*SPARK_FACING.z);
  let off=acos(clamp(dot(mirrored,reflect(normalize(b.pos.xyz-f.cam.xyz),at)),-1.0,1.0))/SPARK_RADIUS;
  return SPARK*(exp(-off*off)+0.12/(1.0+off*off))*smoothstep(0.5,0.8,length(p.xz)/RADIUS)+RIM*smoothstep(RIM_WIDTH,0.0,c);
}
// Fine lines that wander along the outer wall, 0 to 1.
fn streaks(p:vec3f)->f32{
  let a=atan2(p.z,p.x);let y=p.y*6.0;
  let s=sin(a*19.0+1.7*sin(y+a*2.0))+sin(a*43.0+1.3*sin(y*1.7+a*5.0)+2.0)+0.7*sin(a*89.0+1.5*sin(y*2.3));
  return clamp(0.5+0.28*s,0.0,1.0);
}
// How much of the sheen a place on the outer wall has. The heel stays clear of it, dark as it is, and
// so does the lip: a veil there greys the cork behind it into a metal band.
fn sheen(p:vec3f,n:vec3f,c:f32)->f32{
  let band=(c-SHEEN_AT)/SHEEN_WIDTH*select(1.0,SHEEN_CRISP,c>SHEEN_AT);let line=streaks(p);
  let light=normalize(f.right.xyz)*SHEEN_FROM.x+normalize(f.up.xyz)*SHEEN_FROM.y;
  return (SHEEN_COVER*exp(-band*band)*(1.0+STREAKS*(2.0*line-1.0))+STREAK_VEIL*line*line*smoothstep(1.0,0.3,c))
    *smoothstep(0.1,0.8,dot(toWorld(n),light))*smoothstep(0.02,0.1,p.y-BOTTOM)*smoothstep(TOP-0.09,TOP-0.14,p.y);
}
// The net of light in the base: bright where two winding waves all but cancel out. Where they do so
// exactly, lines cross in a hard X.
fn caustic(p:vec3f)->f32{
  let r=max(length(p.xz),1e-4);let low=1.0-(p.y-BOTTOM)/CAUSTIC_REACH;
  let lit=smoothstep(0.0,0.5,low)*smoothstep(0.05,0.13,r)*smoothstep(-0.2,0.8,-dot(p.xz/r,normalize(toLocal(b.sun.xyz).xz)));
  if(lit<=0.0){return 0.0;}
  let q=p*6.2832/CAUSTIC_MESH+vec3f(0.0,b.pos.w*0.35,0.0);
  let wave=sin(q.x+1.7*sin(q.y*0.8+q.z*0.6))+sin(q.z*0.9+1.9*sin(q.x*0.7-q.y*0.5)+1.0);
  // Lines swell and thin out along their way.
  let flow=0.55+0.45*sin(q.x*0.9-q.z*1.3+q.y*0.7);
  return lit*b.sun.w*flow*pow(max(1.0-abs(wave+0.35),0.0),CAUSTIC_THIN);
}
// What the damp air leaves of the scene behind. Solid glass counts as the width of the body.
fn behind(air:f32)->vec3f{return pow(BEHIND,vec3f(mix(1.0,air/0.3,smoothstep(0.0,0.06,air))));}
fn tint(run:f32)->vec3f{
  let k=run*run/(CLEAR*CLEAR);let deep=run*k/(k+1.0);
  return exp(-ABSORB*deep*DEEPEST/(deep+DEEPEST));
}
fn fresnel(c:f32,eta:f32)->f32{
  let k=1.0-eta*eta*(1.0-c*c);if(k<=0.0){return 1.0;}
  let g=sqrt(k);let s=(eta*c-g)/(eta*c+g);let p=(eta*g-c)/(eta*g+c);
  return 0.5*(s*s+p*p);
}

// ---- The scene behind and inside -------------------------------------------------------
fn onScreen(c:vec4f)->vec2f{return clamp(c.xy/c.w*vec2f(0.5,-0.5)+0.5,vec2f(0.0005),vec2f(0.9995));}
// What the picture has at a place on the screen: where to take its colour (xy) and how far off it is (z).
// Even along a surface; across an edge it is one side or the other, so nothing bleeds over.
fn sceneAt(uv:vec2f)->vec3f{
  let at=uv*f.viewport.xy-0.5;let i=vec2i(at);
  let z=vec4f(textureLoad(depthTex,i,0),textureLoad(depthTex,i+vec2i(1,0),0),textureLoad(depthTex,i+vec2i(0,1),0),textureLoad(depthTex,i+vec2i(1,1),0));
  let w=f.right.w*f.up.w/(f.right.w+z*(f.up.w-f.right.w));
  let edge=max(max(w.x,w.y),max(w.z,w.w))>1.03*min(min(w.x,w.y),min(w.z,w.w));
  let r=select(fract(at),round(fract(at)),edge);
  return vec3f((vec2f(i)+r+0.5)*f.viewport.zw,mix(mix(w.x,w.y,r.x),mix(w.z,w.w,r.x),r.y));
}
// The picture where a point of the scene lies, unless something in front of the bottle hides it.
fn seen(p:vec3f,own:vec2f)->vec3f{
  let at=sceneAt(onScreen(f.viewProj*vec4f(p,1.0)));
  return textureSampleLevel(sceneTex,smp,select(at.xy,own,at.z<nearest-0.004),0.0).rgb;
}
// Things behind the bottle come through its uneven glass spread over a few centimetres across it, and a
// little along it, so that an edge there is soft. What is inside it stays sharp.
fn shown(p:vec3f,own:vec2f,soft:bool)->vec3f{
  if(!soft){return seen(p,own);}
  var sum=vec3f(0.0);
  for(var i=-4;i<=4;i++){
    let k=f32(i);
    sum+=seen(p+across*(k*SMEAR/4.0)+b.y.xyz*(SMEAR*0.6*sin(k*2.4)),own)*exp(-k*k/8.0);
  }
  return sum/4.9;
}
// Follows a ray through the picture until it meets what the depth there holds. Returns what it sees
// there and how far off, or alpha -1 where nothing is met within reach. Things in front of the bottle
// do not stop it. Where it slips behind the edge of anything else the picture cannot say what it meets,
// so it shows what it last saw in the clear.
// Limit: the glass shows only what the picture holds. If a scroll must ever show through it that is
// out of frame or hidden behind the card, draw the scene once more from the bottle's side and look there.
fn look(o:vec3f,d:vec3f,reach:f32,own:vec2f,soft:bool)->vec4f{
  let c0=f.viewProj*vec4f(o,1.0);let c1=f.viewProj*vec4f(d,0.0);
  // The last points short of the surface and past it, how far off it they are, and the last one tried.
  var free=0.0;var over=0.0;var stop=reach;var under=0.0;var last=vec2f(0.0,1e9);
  var t=0.0;var clear=0.0;
  for(var i=0;i<10;i++){
    let c=c0+c1*t;let there=sceneAt(onScreen(c)).z;let gap=select(there-c.w,1e3,there<nearest-0.004);
    if(abs(gap)<0.0015*c.w){
      // Close enough to go the rest of the way in one straight step; stopping short draws contour lines.
      let hit=clamp(t-gap*(t-last.x)/(gap-last.y),free,stop);
      return vec4f(shown(o+d*hit,own,soft),hit);
    }
    last=vec2f(t,gap);
    if(gap<0.0){stop=t;under=gap;}
    else if(t>=reach){return vec4f(-1.0);}
    else{free=t;over=gap;}
    if(under==0.0){clear=t;t=min(t+gap/max(c1.w,0.1),reach);}
    else{t=mix(free,stop,select(over/(over-under),0.5,(i&1)==1));}
  }
  if(under==0.0){return vec4f(-1.0);}
  // An edge leaves a jump in depth however close the two points get.
  let edge=over-under>4.0*(stop-free)+0.01;
  return vec4f(shown(o+d*select(t,clear,edge),own,soft),t);
}
fn dimmed(c:vec3f)->vec3f{return c/(1.0+GLARE_LOSS*c);}
fn outside(p:vec3f,out:vec3f,own:vec2f)->vec3f{
  let heel=smoothstep(BOTTOM+0.13,BOTTOM+0.06,dot(p-b.pos.xyz,b.y.xyz));
  let d=normalize(straight+(out-straight)*mix(BEND,BEND_HEEL,heel));
  // The picture has the top of the sea, not what lies under it, so the one stands in for the other.
  if(p.y<0.0){return dimmed(seen(p+d*WATER_BEHIND,own));}
  if(d.y>=0.0){return surroundings(d,0.0);}
  // Rays that skim the sea dip a little deeper: the waves far out are too fine to sample and only make
  // grain.
  let v=normalize(vec3f(d.x,-length(vec2f(d.y,0.15)),d.z));
  // While the bottle is empty the card may stand nearer than the far wall, so the look starts where
  // the line of sight came into the cavity.
  let origin=select(p,entered,b.x.w<0.5&&entered.y>0.0);
  let reach=origin.y/-v.y+0.4;let c=look(origin,v,reach,own,true);
  if(c.a>=0.0){return dimmed(c.rgb);}
  return dimmed(seen(origin+v*reach,own));
}

struct GlassV{@builtin(position)clip:vec4f,@location(0)local:vec3f};
@vertex fn vs_glass(@builtin(vertex_index)i:u32)->GlassV{
  // A box as one strip.
  let q=vec3f(f32((0x287au>>i)&1u),f32((0x02afu>>i)&1u),f32((0x31e3u>>i)&1u));
  let p=mix(vec3f(-RADIUS,BOTTOM,-RADIUS),vec3f(RADIUS,TOP,RADIUS),q);
  return GlassV(f.viewProj*vec4f(b.pos.xyz+toWorld(p),1.0),p);
}
struct GlassOut{@location(0)light:vec4f,@builtin(frag_depth)depth:f32};
@fragment fn fs_glass(i:GlassV)->GlassOut{
  let eye=toLocal(f.cam.xyz-b.pos.xyz);var d=normalize(i.local-eye);
  straight=toWorld(d);entered=vec3f(0.0);
  let span=bounds(eye,d);if(span.y<span.x){discard;}
  var p=eye+d*span.x;var t=march(p,d,1.0,span.y-span.x);
  if(t<0.0){discard;}
  p+=d*t;
  let first=f.viewProj*vec4f(b.pos.xyz+toWorld(p),1.0);let own=i.clip.xy*f.viewport.zw;
  nearest=first.w;
  if(sceneAt(own).z<nearest){discard;}
  // Softens the outline over its last pixel, by how deep in the glass the straight line gets there. It is
  // deepest where it runs along the surface, found from how fast the surface turns away under it.
  var cover=1.0;let steep=-dot(d,facing(p,section(p)));
  if(steep<0.3){
    let q=p+d*0.002;let near=section(q);let turn=(dot(d,facing(q,near))+steep)/0.002;
    let deep=max(-near.x,-section(p+d*steep/max(turn,10.0)).x);
    cover=clamp(deep/(2.0*first.w*length(f.up.xyz)*f.viewport.w),0.0,1.0);
  }
  let view=normalize(f.cam.xyz-b.pos.xyz);
  across=normalize(cross(b.y.xyz,view));toward=cross(across,b.y.xyz);

  var light=vec3f(0.0);var kept=vec3f(1.0);var run=0.0;var air=0.0;var bounces=0.0;var inGlass=false;
  for(var k=0;k<9;k++){
    let s=section(p);let outer=s.w>0.5;
    var n=facing(p,s);
    if(k==0){n=normalize(n+beads(p));}
    n=normalize(n+select(RIPPLE_INNER,RIPPLE_OUTER,outer)*uneven(p,select(4.0,0.0,outer)));
    if(inGlass){n=-n;}
    let world=b.pos.xyz+toWorld(p);
    let beyond=select(1.0,1.333,outer&&world.y<0.0);
    let eta=select(beyond/IOR,IOR/beyond,inGlass);
    let c=clamp(-dot(d,n),0.0,1.0);let F=fresnel(c,eta);let bent=refract(d,n,eta);
    light+=kept*tint(run)*CAUSTIC*caustic(p);
    if(F>=1.0||dot(bent,bent)<0.5){
      bounces+=1.0;if(bounces>BOUNCES){break;}
      d=reflect(d,n);p+=n*0.0004;
    }
    else{
      // Light mirrored inside a wall leaves it again nearly parallel to that mirrored in the air.
      let mirrored=toWorld(reflect(select(d,bent,inGlass),n));var glint=surroundings(mirrored,p.y);var veil=0.0;
      if(k==0){
        glint+=glints(p,mirrored,c);veil=sheen(p,n,c);
        let top=smoothstep(TOP-0.012,TOP-0.004,p.y)*smoothstep(0.5,1.0,n.y);
        light+=SHEEN*veil+LIP*top*(0.75-0.25*dot(normalize(p.xz),toLocal(across).xz));
      }
      light+=kept*F*tint(2.0*run)*min(glint,vec3f(HIGHLIGHT_CAP/max(F,0.04)));
      kept*=(1.0-F)*(1.0-veil);d=bent;p-=n*0.0004;
      if(inGlass&&outer){light+=kept*tint(run)*behind(air)*outside(world,toWorld(d),own);kept=vec3f(0.0);break;}
      inGlass=!inGlass;
    }
    if(inGlass){
      t=march(p,d,-1.0,1.0);run+=t;
    }else{
      // Across the cavity, unless the scroll or the cork is in the way, or out of the open mouth.
      let leave=bounds(p,d).y;t=march(p,d,1.0,leave);
      let start=b.pos.xyz+toWorld(p);let v=toWorld(d);
      if(air==0.0){entered=start;}
      let far=select(t,leave,t<0.0);var met=vec4f(-1.0);
      if(b.x.w>0.5){met=look(start,v,far,own,false);}
      let through=select(far,met.a,met.a>=0.0);air+=through;let drift=uneven((p+d*through)*1.3,2.0);
      light+=kept*tint(run)*MIST*(1.0+MIST_DRIFT*drift.x*drift.z)*min(through,0.3);
      if(met.a>=0.0){light+=kept*tint(run)*mix(TIGHT,INSIDE,smoothstep(0.0,0.015,met.a))*met.rgb;kept=vec3f(0.0);break;}
      if(t<0.0){light+=kept*tint(run)*behind(air)*outside(start,v,own);kept=vec3f(0.0);break;}
    }
    p+=d*t;
  }
  // A trapped ray has the whole wall to leave by, so it brings the light from all round: not the dark
  // below, and no single bright thing.
  let last=toWorld(d);
  light+=kept*tint(run)*TRAPPED*min(surroundings(normalize(vec3f(last.x,0.4*abs(last.y),last.z)),p.y),vec3f(1.5));
  return GlassOut(vec4f(light*cover,cover),first.z/first.w);
}
`;

/** Draws the cut through the glass: how far each point is from the outline, and which way that faces. */
const sectionWgsl = (count: number, outerCount: number): string => /* wgsl */ `
@group(0)@binding(0)var<uniform>wall:array<vec4f,${count}>; // radius, height, and the way it faces
@vertex fn vs(@builtin(vertex_index)i:u32)->@builtin(position)vec4f{
  return vec4f(f32((i<<1u)&2u)*2.0-1.0,f32(i&2u)*2.0-1.0,0.0,1.0);
}
@fragment fn fs(@builtin(position)at:vec4f)->@location(0)vec4f{
  let p=${vec(LOW)}+at.xy*${TEXEL};
  var best=1e9;var found=vec3f(0.0);var inside=1.0;
  for(var i=0u;i<${count - 1}u;i++){
    let a=wall[i];let e=wall[i+1u];let ab=e.xy-a.xy;
    if((a.y>p.y)!=(e.y>p.y)&&p.x<a.x+(p.y-a.y)/ab.y*ab.x){inside=-inside;}
    let t=clamp(dot(p-a.xy,ab)/dot(ab,ab),0.0,1.0);let q=p-a.xy-ab*t;
    if(dot(q,q)<best){best=dot(q,q);found=vec3f(normalize(mix(a.zw,e.zw,t)),select(0.0,1.0,i+1u<${outerCount}u));}
  }
  return vec4f(sqrt(best)*inside,found);
}
`;

/** The outline as (radius, height, facing radius, facing height). */
function sectionData(): { data: Float32Array; count: number; outerCount: number } {
  const { points, outerCount } = createGlassSection();
  const data = new Float32Array(points.length * 4);
  points.forEach(([r, y], i) => {
    // Along the chord between the neighbours. Both ends lie on the axis, where the glass faces along it.
    const [r0, y0] = points[i - 1] ?? [-1, y];
    const [r1, y1] = points[i + 1] ?? [-1, y];
    const length = Math.hypot(r1 - r0, y1 - y0);
    data.set([r, y, (y1 - y0) / length, (r0 - r1) / length], i * 4);
  });
  return { data, count: points.length, outerCount };
}

const GLASS_LAYOUT = [
  { binding: 0, visibility: VERTEX | FRAGMENT, buffer: { type: 'uniform' } },
  { binding: 1, visibility: FRAGMENT, sampler: { type: 'filtering' } },
  { binding: 2, visibility: FRAGMENT, texture: { sampleType: 'float' } },
  { binding: 3, visibility: FRAGMENT, texture: { sampleType: 'float' } },
  { binding: 4, visibility: FRAGMENT, texture: { sampleType: 'depth' } },
] satisfies NonNullable<CustomRenderPassDesc['bindGroupLayoutEntries']>;

/** Compiles the glass shader in the background. Call it before `createGlass`, which needs it on the spot. */
export const compileGlass = (viewer: ViewerHandle): Promise<void> =>
  compileAhead(viewer, GLASS_WGSL, [{ vertex: 'vs_glass', fragment: 'fs_glass', layout: GLASS_LAYOUT }]);

/**
 * Registers the glass pass. Returns null when the backend cannot run it; the caller then shows the
 * bottle as a mesh in the engine's own glass. Call before `createSea`, whose splash lands in front.
 */
export function createGlass(viewer: ViewerHandle): Glass | null {
  if (viewer.backend !== 'webgpu') return null;

  const state = new Float32Array(20);
  viewer.addRenderPass({
    id: 'glass',
    wgsl: GLASS_WGSL,
    vertexEntry: 'vs_glass',
    fragmentEntry: 'fs_glass',
    stage: 'transparent',
    needsOpaqueColor: true,
    needsDepth: true,
    includeFrameBindGroup: true,
    bindGroupLayoutEntries: GLASS_LAYOUT,
    blend: COVER,
    depthWrite: true,
    topology: 'triangle-strip',
    cullMode: 'back',
    createResources({ device, queue }) {
      const { data, count, outerCount } = sectionData();
      const outline = device.createBuffer({ size: data.byteLength, usage: UNIFORM });
      queue.writeBuffer(outline, 0, data);
      const section = device.createTexture({ size: [...SIZE], format: 'rgba16float', usage: TARGET });
      const module = device.createShaderModule({ code: sectionWgsl(count, outerCount) });
      const pipeline = device.createRenderPipeline({
        layout: 'auto',
        vertex: { module, entryPoint: 'vs' },
        fragment: { module, entryPoint: 'fs', targets: [{ format: 'rgba16float' }] },
      });
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginRenderPass({
        colorAttachments: [{ view: section.createView(), loadOp: 'clear', storeOp: 'store' }],
      });
      pass.setPipeline(pipeline);
      pass.setBindGroup(
        0,
        device.createBindGroup({
          layout: pipeline.getBindGroupLayout(0),
          entries: [{ binding: 0, resource: { buffer: outline } }],
        }),
      );
      pass.draw(3);
      pass.end();
      queue.submit([encoder.finish()]);

      const uniforms = device.createBuffer({ size: state.byteLength, usage: UNIFORM });
      const sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
      const groupLayout = device.createBindGroupLayout({ entries: GLASS_LAYOUT });
      return {
        uniforms,
        bind: (color: unknown, depth: unknown) =>
          device.createBindGroup({
            layout: groupLayout,
            entries: [
              { binding: 0, resource: { buffer: uniforms } },
              { binding: 1, resource: sampler },
              { binding: 2, resource: section.createView() },
              { binding: 3, resource: color },
              { binding: 4, resource: depth },
            ],
          }),
        destroy(): void {
          for (const r of [outline, section, uniforms]) r.destroy();
        },
      };
    },
    draw(pass, { queue, resources, opaqueColorView, resolvedDepthView }) {
      if (!opaqueColorView || !resolvedDepthView) return;
      // The engine makes new views when the frame changes size.
      if (resources.color !== opaqueColorView || resources.depth !== resolvedDepthView) {
        resources.color = opaqueColorView;
        resources.depth = resolvedDepthView;
        resources.group = resources.bind(opaqueColorView, resolvedDepthView);
      }
      queue.writeBuffer(resources.uniforms, 0, state);
      pass.setBindGroup(1, resources.group);
      pass.draw(14);
    },
  });

  return {
    update(s: GlassState): void {
      state.set([...s.pos, s.time, ...s.right, s.holds ? 1 : 0, ...s.axis, 0, ...s.fwd, 0, ...s.sunDir, s.sunStrength]);
    },
  };
}
