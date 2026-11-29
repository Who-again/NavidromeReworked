import { useEffect, useRef, useState } from 'react';
import { cn } from '@/lib/utils';
import { useSettingsStore } from '@/stores/settingsStore';

const VERTEX_SHADER = `#version 300 es
in vec2 a_position;
out vec2 v_uv;
void main() {
  v_uv = a_position * 0.5 + 0.5;
  gl_Position = vec4(a_position, 0.0, 1.0);
}`;

// Flowing OKLab angled bands with slow noise folds & subtle film grain (shadcn.io Gradient style)
const FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec2 v_uv;
out vec4 outColor;

uniform float u_time;
uniform vec2 u_resolution;
uniform vec2 u_pointer;
uniform vec3 u_c0;
uniform vec3 u_c1;
uniform vec3 u_c2;
uniform vec3 u_c3;

float hash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash(i + vec2(0.0, 0.0)), hash(i + vec2(1.0, 0.0)), u.x),
    mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

vec3 srgbToLinear(vec3 c) {
  return pow(max(c, vec3(0.0)), vec3(2.2));
}

vec3 linearToSrgb(vec3 c) {
  return pow(max(c, vec3(0.0)), vec3(1.0 / 2.2));
}

vec3 rgbToOklab(vec3 c) {
  float l = 0.4122214708 * c.r + 0.5363325363 * c.g + 0.0514459929 * c.b;
  float m = 0.2119034982 * c.r + 0.6806995451 * c.g + 0.1073969566 * c.b;
  float s = 0.0883024619 * c.r + 0.2817188376 * c.g + 0.6299787005 * c.b;
  l = pow(max(l, 0.0), 1.0 / 3.0);
  m = pow(max(m, 0.0), 1.0 / 3.0);
  s = pow(max(s, 0.0), 1.0 / 3.0);
  return vec3(
    0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s
  );
}

vec3 oklabToRgb(vec3 c) {
  float l_ = c.x + 0.3963377774 * c.y + 0.2158037573 * c.z;
  float m_ = c.x - 0.1055613458 * c.y - 0.0638541728 * c.z;
  float s_ = c.x - 0.0894841775 * c.y - 1.2914855480 * c.z;
  float l = l_ * l_ * l_;
  float m = m_ * m_ * m_;
  float s = s_ * s_ * s_;
  return vec3(
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s
  );
}

void main() {
  vec2 aspect = vec2(u_resolution.x / max(1.0, u_resolution.y), 1.0);
  vec2 uv = (v_uv - 0.5) * aspect;
  vec2 pointer = (u_pointer - 0.5) * aspect * 0.22;

  float t = u_time * 0.18;
  float n1 = noise(uv * 1.6 + vec2(t, -t * 0.7));
  float n2 = noise(uv * 3.1 - vec2(t * 0.6, t * 0.9) + n1 * 0.8);

  float bandCoord = (uv.x - pointer.x) * 0.78 + (uv.y - pointer.y) * 0.62;
  float fold = bandCoord + (n1 - 0.5) * 0.55 + (n2 - 0.5) * 0.28 + sin(t + uv.x * 1.4) * 0.15;

  float w0 = smoothstep(-0.75, 0.2, fold);
  float w1 = smoothstep(-0.2, 0.55, fold);
  float w2 = smoothstep(0.25, 0.95, fold);

  vec3 lab0 = rgbToOklab(srgbToLinear(u_c0));
  vec3 lab1 = rgbToOklab(srgbToLinear(u_c1));
  vec3 lab2 = rgbToOklab(srgbToLinear(u_c2));
  vec3 lab3 = rgbToOklab(srgbToLinear(u_c3));

  vec3 mixedLab = mix(lab0, lab1, w0);
  mixedLab = mix(mixedLab, lab2, w1);
  mixedLab = mix(mixedLab, lab3, w2 * 0.72);

  vec3 col = linearToSrgb(clamp(oklabToRgb(mixedLab), 0.0, 1.0));
  float grain = (hash(gl_FragCoord.xy + fract(u_time) * 100.0) - 0.5) * 0.025;
  col = clamp(col + grain, 0.0, 1.0);

  outColor = vec4(col, 1.0);
}`;

function compileShader(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

export function GradientBackground({
  className,
  children,
}: {
  className?: string;
  children?: React.ReactNode;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const pointerRef = useRef({ x: 0.72, y: 0.35, targetX: 0.72, targetY: 0.35 });
  const gradient = useSettingsStore((s) => s.resolvedTheme.gradient);
  const gradientRef = useRef(gradient);
  const redrawRef = useRef<(() => void) | null>(null);
  const [webglSupported, setWebglSupported] = useState(true);

  useEffect(() => {
    gradientRef.current = gradient;
    redrawRef.current?.();
  }, [gradient]);

  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;

    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      powerPreference: 'low-power',
    });

    if (!gl) {
      setWebglSupported(false);
      return;
    }

    const vs = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER);
    if (!vs || !fs) {
      setWebglSupported(false);
      return;
    }

    const program = gl.createProgram();
    if (!program) {
      setWebglSupported(false);
      return;
    }
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);

    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      gl.deleteProgram(program);
      setWebglSupported(false);
      return;
    }

    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);

    const posLoc = gl.getAttribLocation(program, 'a_position');
    gl.enableVertexAttribArray(posLoc);
    gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);

    const uTime = gl.getUniformLocation(program, 'u_time');
    const uRes = gl.getUniformLocation(program, 'u_resolution');
    const uPointer = gl.getUniformLocation(program, 'u_pointer');
    const uC0 = gl.getUniformLocation(program, 'u_c0');
    const uC1 = gl.getUniformLocation(program, 'u_c1');
    const uC2 = gl.getUniformLocation(program, 'u_c2');
    const uC3 = gl.getUniformLocation(program, 'u_c3');

    const resize = () => {
      const rect = container.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      const w = Math.max(1, Math.floor(rect.width * dpr));
      const h = Math.max(1, Math.floor(rect.height * dpr));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      gl.viewport(0, 0, canvas.width, canvas.height);
    };

    const resizeObserver = new ResizeObserver(resize);
    resizeObserver.observe(container);
    resize();

    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let isVisible = true;
    let rafId = 0;
    const startMs = performance.now();

    const drawFrame = (nowMs: number) => {
      const p = pointerRef.current;
      p.x += (p.targetX - p.x) * 0.06;
      p.y += (p.targetY - p.y) * 0.06;
      const g = gradientRef.current;

      gl.useProgram(program);
      gl.uniform1f(uTime, (nowMs - startMs) / 1000);
      gl.uniform2f(uRes, canvas.width, canvas.height);
      gl.uniform2f(uPointer, p.x, p.y);
      gl.uniform3f(uC0, g.c0[0], g.c0[1], g.c0[2]);
      gl.uniform3f(uC1, g.c1[0], g.c1[1], g.c1[2]);
      gl.uniform3f(uC2, g.c2[0], g.c2[1], g.c2[2]);
      gl.uniform3f(uC3, g.c3[0], g.c3[1], g.c3[2]);

      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    };

    redrawRef.current = () => {
      if (reducedMotion || !rafId) {
        drawFrame(performance.now());
      }
    };

    const loop = (nowMs: number) => {
      if (!isVisible || document.hidden) {
        rafId = 0;
        return;
      }
      drawFrame(nowMs);
      if (!reducedMotion) {
        rafId = requestAnimationFrame(loop);
      }
    };

    const intersectionObserver = new IntersectionObserver(([entry]) => {
      isVisible = Boolean(entry?.isIntersecting);
      if (isVisible && !document.hidden && !rafId && !reducedMotion) {
        rafId = requestAnimationFrame(loop);
      }
    });
    intersectionObserver.observe(container);

    const onVisibility = () => {
      if (!document.hidden && isVisible && !rafId && !reducedMotion) {
        rafId = requestAnimationFrame(loop);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);

    drawFrame(startMs);
    if (!reducedMotion) {
      rafId = requestAnimationFrame(loop);
    }

    return () => {
      redrawRef.current = null;
      resizeObserver.disconnect();
      intersectionObserver.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
      if (rafId) cancelAnimationFrame(rafId);
      gl.deleteBuffer(buffer);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      gl.deleteProgram(program);
    };
  }, []);

  return (
    <div
      ref={containerRef}
      onMouseMove={(e) => {
        const rect = e.currentTarget.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          pointerRef.current.targetX = (e.clientX - rect.left) / rect.width;
          pointerRef.current.targetY = 1 - (e.clientY - rect.top) / rect.height;
        }
      }}
      className={cn(
        'relative overflow-hidden',
        !webglSupported &&
          'bg-[radial-gradient(circle_at_85%_20%,color-mix(in_oklab,var(--nr-brand)_22%,transparent),color-mix(in_oklab,var(--nr-background)_96%,transparent)_60%)]',
        className,
      )}
    >
      {webglSupported && (
        <canvas
          ref={canvasRef}
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 h-full w-full"
        />
      )}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-gradient-to-r from-zinc-950/80 via-zinc-950/45 to-zinc-950/60"
      />
      <div className="relative z-10">{children}</div>
    </div>
  );
}
