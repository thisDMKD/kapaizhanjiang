import * as THREE from 'three'

export type EdgeFlowUniforms = {
  uTime: { value: number }
  uIntensity: { value: number }
  uBaseColor: { value: THREE.Color }
  uFlowColor: { value: THREE.Color }
  uBaseAlpha: { value: number }
  uSpeed: { value: number }
  uBand: { value: number }
}

/** 回合结束专用：棱边流光材质（平时不可见） */
export function createEdgeFlowMaterial(opts: {
  baseColor: number
  flowColor: number
  baseAlpha?: number
  speed?: number
  band?: number
}): THREE.ShaderMaterial {
  const uniforms: EdgeFlowUniforms = {
    uTime: { value: 0 },
    uIntensity: { value: 0 },
    uBaseColor: { value: new THREE.Color(opts.baseColor) },
    uFlowColor: { value: new THREE.Color(opts.flowColor) },
    uBaseAlpha: { value: opts.baseAlpha ?? 0.2 },
    uSpeed: { value: opts.speed ?? 0.55 },
    uBand: { value: opts.band ?? 0.1 },
  }

  return new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */ `
      varying float vProg;
      void main() {
        vProg = position.x * 0.37 + position.y * 0.71 + position.z * 0.53;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uIntensity;
      uniform vec3 uBaseColor;
      uniform vec3 uFlowColor;
      uniform float uBaseAlpha;
      uniform float uSpeed;
      uniform float uBand;
      varying float vProg;

      void main() {
        if (uIntensity < 0.01) {
          discard;
        }

        float t = fract(vProg * 0.55 - uTime * uSpeed);
        float d = abs(t - 0.5);
        float band = 1.0 - smoothstep(0.0, uBand, d);
        band = pow(band, 1.55);

        float glow = band * uIntensity;
        vec3 col = mix(uBaseColor, uFlowColor, glow);
        float alpha = mix(uBaseAlpha * uIntensity, 1.0, glow) * uIntensity;
        gl_FragColor = vec4(col, alpha);
      }
    `,
  })
}

export function setEdgeFlowTime(mats: THREE.ShaderMaterial[], time: number) {
  for (const m of mats) {
    ;(m.uniforms as EdgeFlowUniforms).uTime.value = time
  }
}

export function setEdgeFlowIntensity(mats: THREE.ShaderMaterial[], intensity: number) {
  for (const m of mats) {
    ;(m.uniforms as EdgeFlowUniforms).uIntensity.value = intensity
  }
}

export function createFlowEdges(
  size: { x: number; y: number; z: number },
  material: THREE.ShaderMaterial,
): THREE.LineSegments {
  const geo = new THREE.EdgesGeometry(new THREE.BoxGeometry(size.x, size.y, size.z))
  const lines = new THREE.LineSegments(geo, material)
  lines.renderOrder = 5
  lines.visible = false
  return lines
}
