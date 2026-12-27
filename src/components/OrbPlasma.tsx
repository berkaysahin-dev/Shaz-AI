import { useMemo, useRef, type MutableRefObject } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import type { ShazStatus } from '../hooks/useShaz';
import type { OrbMotion } from './Orb';

interface OrbPlasmaProps {
  status: ShazStatus;
  audioLevel: number;
  motionRef?: MutableRefObject<OrbMotion>;
}

const VERTEX_SHADER = /* glsl */ `
  uniform float uTime;
  uniform float uEnergy;
  uniform float uPulse;
  varying vec3 vNormal;
  varying vec3 vPos;
  varying vec3 vViewDir;
  varying float vDisp;

  // Compact 3D gyroid energy field for fluid organic surface displacement
  float gyroid(vec3 p) {
    return dot(sin(p), cos(p.yzx));
  }

  float fbm(vec3 p) {
    float v = 0.0;
    float a = 0.5;
    for (int i = 0; i < 4; i++) {
      v += a * gyroid(p);
      p = p * 2.04 + vec3(1.7, 9.2, 4.3);
      a *= 0.48;
    }
    return v;
  }

  void main() {
    vec3 p = position * 1.45 + vec3(uTime * 0.35, -uTime * 0.28, uTime * 0.22);
    float n = fbm(p);
    float disp = n * (0.08 + uEnergy * 0.26) + sin(position.y * 5.0 + uTime * 3.0) * uPulse * 0.03;
    vec3 displaced = position + normal * disp;

    vec4 worldPos = modelMatrix * vec4(displaced, 1.0);
    vPos = displaced;
    vDisp = n;
    vNormal = normalize(normalMatrix * normal);
    vViewDir = normalize(cameraPosition - worldPos.xyz);

    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

const FRAGMENT_SHADER = /* glsl */ `
  uniform float uTime;
  uniform float uEnergy;
  uniform vec3 uColorA;
  uniform vec3 uColorB;
  uniform vec3 uColorCore;
  varying vec3 vNormal;
  varying vec3 vPos;
  varying vec3 vViewDir;
  varying float vDisp;

  void main() {
    vec3 n = normalize(vNormal);
    vec3 v = normalize(vViewDir);
    float ndv = clamp(dot(n, v), 0.0, 1.0);
    float fresnel = pow(1.0 - ndv, 2.6);

    float wave = 0.5 + 0.5 * sin(vDisp * 5.2 + uTime * 1.9 + vPos.y * 2.4);
    float bands = smoothstep(0.25, 0.85, wave);

    vec3 body = mix(uColorA, uColorB, bands);
    body = mix(body, uColorCore, pow(ndv, 2.2) * (0.45 + uEnergy * 0.4));

    // Iridescent plasma rim
    vec3 rim = mix(uColorB, vec3(1.0), 0.45) * fresnel * (1.25 + uEnergy * 1.1);
    vec3 finalColor = body * (0.55 + uEnergy * 0.55) + rim;

    float alpha = clamp(0.76 + fresnel * 0.24, 0.0, 1.0);
    gl_FragColor = vec4(finalColor, alpha);
  }
`;

const PALETTES: Record<ShazStatus, { a: THREE.Color; b: THREE.Color; core: THREE.Color }> = {
  idle: {
    a: new THREE.Color('#13224a'),
    b: new THREE.Color('#6b8cff'),
    core: new THREE.Color('#dbe6ff'),
  },
  listening: {
    a: new THREE.Color('#0a3b4f'),
    b: new THREE.Color('#2ef2d6'),
    core: new THREE.Color('#e0fff9'),
  },
  processing: {
    a: new THREE.Color('#0c3b28'),
    b: new THREE.Color('#30d158'),
    core: new THREE.Color('#d2ffdf'),
  },
  speaking: {
    a: new THREE.Color('#421a5e'),
    b: new THREE.Color('#ff9f0a'),
    core: new THREE.Color('#fff2d6'),
  },
  error: {
    a: new THREE.Color('#4d1016'),
    b: new THREE.Color('#ff453a'),
    core: new THREE.Color('#ffd0cd'),
  },
};

export function OrbPlasma({ status, audioLevel, motionRef }: OrbPlasmaProps) {
  const groupRef = useRef<THREE.Group>(null);
  const ringRef = useRef<THREE.Mesh>(null);
  const smoothEnergy = useRef(0.15);

  const uniforms = useMemo(() => ({
    uTime: { value: 0 },
    uEnergy: { value: 0.15 },
    uPulse: { value: 0.0 },
    uColorA: { value: PALETTES.idle.a.clone() },
    uColorB: { value: PALETTES.idle.b.clone() },
    uColorCore: { value: PALETTES.idle.core.clone() },
  }), []);

  useFrame((state, delta) => {
    const dt = Math.min(delta, 0.05);
    const t = state.clock.elapsedTime;
    const pal = PALETTES[status] || PALETTES.idle;

    const targetEnergy =
      status === 'speaking' ? Math.max(0.32, audioLevel * 1.15) :
      status === 'listening' ? Math.max(0.24, audioLevel * 1.25) :
      status === 'processing' ? 0.45 + 0.12 * Math.sin(t * 4.2) :
      0.14;

    smoothEnergy.current += (targetEnergy - smoothEnergy.current) * Math.min(1, dt * 8);

    uniforms.uTime.value = t * (status === 'processing' ? 1.55 : status === 'speaking' ? 1.35 : 1.0);
    uniforms.uEnergy.value = smoothEnergy.current;
    uniforms.uPulse.value = status === 'listening' || status === 'speaking' ? smoothEnergy.current : 0.08;

    uniforms.uColorA.value.lerp(pal.a, Math.min(1, dt * 4));
    uniforms.uColorB.value.lerp(pal.b, Math.min(1, dt * 4));
    uniforms.uColorCore.value.lerp(pal.core, Math.min(1, dt * 4));

    if (groupRef.current) {
      const userScale = motionRef?.current?.scale ?? 1;
      const targetScale = (1 + smoothEnergy.current * 0.16) * userScale;
      const cur = groupRef.current.scale.x;
      const next = cur + (targetScale - cur) * Math.min(1, dt * 7);
      groupRef.current.scale.setScalar(next);
      groupRef.current.rotation.y += dt * (0.28 + smoothEnergy.current * 0.55) + (motionRef?.current?.rotY || 0) * dt * 0.6;
      groupRef.current.rotation.x = Math.sin(t * 0.4) * 0.14 + (motionRef?.current?.rotX || 0) * 0.35;
    }

    if (ringRef.current) {
      ringRef.current.rotation.z = t * 0.42;
      ringRef.current.rotation.x = Math.PI * 0.42 + Math.sin(t * 0.6) * 0.18;
    }
  });

  return (
    <group ref={groupRef}>
      {/* Volumetric GLSL Neural Plasma Sphere */}
      <mesh>
        <icosahedronGeometry args={[1.65, 56]} />
        <shaderMaterial
          vertexShader={VERTEX_SHADER}
          fragmentShader={FRAGMENT_SHADER}
          uniforms={uniforms}
          transparent
          depthWrite={false}
        />
      </mesh>

      {/* Subtle Luminous Inner Core */}
      <mesh>
        <sphereGeometry args={[0.92, 32, 32]} />
        <meshBasicMaterial color={PALETTES[status]?.core || '#dbe6ff'} transparent opacity={0.14} />
      </mesh>

      {/* Delicate Orbiting Telemetry Ring */}
      <mesh ref={ringRef}>
        <torusGeometry args={[2.28, 0.014, 16, 128]} />
        <meshBasicMaterial
          color={PALETTES[status]?.b || '#6b8cff'}
          transparent
          opacity={0.32}
        />
      </mesh>
    </group>
  );
}

export default OrbPlasma;
