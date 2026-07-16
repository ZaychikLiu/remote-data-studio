import { useEffect, useRef, useState } from "react";
import { Focus, RotateCcw, RotateCw, ZoomIn, ZoomOut } from "lucide-react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { extensionOf } from "../lib/format";

interface Props {
  name: string;
  url?: string;
  points?: number[][];
  boxes3d?: Array<{ label?: string; corners?: number[][] }>;
}

function disposeObject(object: THREE.Object3D) {
  object.traverse((child) => {
    const mesh = child as THREE.Mesh;
    mesh.geometry?.dispose();
    const materials = Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : [];
    for (const material of materials) material.dispose();
  });
}

function pointCloud(points: number[][]): THREE.Points {
  const positions = new Float32Array(points.length * 3);
  const colors = new Float32Array(points.length * 3);
  let maximumIntensity = 1;
  for (const point of points) {
    if (point.length === 4 && Number.isFinite(point[3])) maximumIntensity = Math.max(maximumIntensity, Math.abs(point[3]));
  }
  points.forEach((point, index) => {
    positions.set(point.slice(0, 3), index * 3);
    if (point.length >= 7) {
      colors.set(point.slice(3, 6).map((channel) => Math.min(Math.max(channel / 255, 0), 1)), index * 3);
    } else {
      const intensity = point.length >= 4 ? Math.min(Math.max(point[3] / maximumIntensity, 0), 1) : 0.65;
      const color = new THREE.Color().setHSL(0.56 - intensity * 0.5, 0.68, 0.42 + intensity * 0.24);
      colors.set([color.r, color.g, color.b], index * 3);
    }
  });
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  geometry.computeBoundingSphere();
  const pointSize = Math.max((geometry.boundingSphere?.radius || 1) / 260, 0.004);
  return new THREE.Points(geometry, new THREE.PointsMaterial({ size: pointSize, sizeAttenuation: true, vertexColors: true }));
}

function boxOverlays(boxes: Array<{ label?: string; corners?: number[][] }>): THREE.Group {
  const group = new THREE.Group();
  const edges = [[0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4], [0, 4], [1, 5], [2, 6], [3, 7]];
  boxes.forEach((box, boxIndex) => {
    if (!box.corners || box.corners.length < 8) return;
    const positions = new Float32Array(edges.length * 2 * 3);
    let offset = 0;
    for (const [start, end] of edges) {
      for (const pointIndex of [start, end]) {
        const point = box.corners[pointIndex];
        positions[offset++] = point[0];
        positions[offset++] = point[1];
        positions[offset++] = point[2];
      }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    const color = new THREE.Color().setHSL((boxIndex * 0.19 + 0.02) % 1, 0.78, 0.54);
    group.add(new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({ color })));
  });
  return group;
}

async function loadModel(name: string, url?: string, points?: number[][], boxes3d: Array<{ label?: string; corners?: number[][] }> = []): Promise<THREE.Object3D> {
  if (points?.length) {
    const group = new THREE.Group();
    group.add(pointCloud(points));
    group.add(boxOverlays(boxes3d));
    return group;
  }
  if (!url) throw new Error("没有可用的 3D 预览资源");
  const extension = extensionOf(name);
  if (extension === "glb" || extension === "gltf") {
    const { GLTFLoader } = await import("three/examples/jsm/loaders/GLTFLoader.js");
    const loaded = await new GLTFLoader().loadAsync(url);
    loaded.scene.animations = loaded.animations;
    return loaded.scene;
  }
  if (extension === "obj") {
    const { OBJLoader } = await import("three/examples/jsm/loaders/OBJLoader.js");
    const object = await new OBJLoader().loadAsync(url);
    object.traverse((child) => {
      const mesh = child as THREE.Mesh;
      if (!mesh.isMesh) return;
      const materials = Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : [];
      for (const material of materials) material.dispose();
      mesh.material = new THREE.MeshStandardMaterial({ color: 0x6f98aa, roughness: 0.7, metalness: 0.04 });
      mesh.castShadow = true;
      mesh.receiveShadow = true;
    });
    return object;
  }
  if (extension === "pcd") {
    const { PCDLoader } = await import("three/examples/jsm/loaders/PCDLoader.js");
    return new PCDLoader().loadAsync(url);
  }
  if (extension === "ply") {
    const { PLYLoader } = await import("three/examples/jsm/loaders/PLYLoader.js");
    const geometry = await new PLYLoader().loadAsync(url);
    const hasColor = Boolean(geometry.getAttribute("color"));
    if (!geometry.index) {
      return new THREE.Points(geometry, new THREE.PointsMaterial({ color: hasColor ? 0xffffff : 0x74a7bb, vertexColors: hasColor, size: 0.018, sizeAttenuation: true }));
    }
    geometry.computeVertexNormals();
    return new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color: hasColor ? 0xffffff : 0x93a5b1, vertexColors: hasColor, roughness: 0.72, metalness: 0.05 }));
  }
  if (extension === "stl") {
    const { STLLoader } = await import("three/examples/jsm/loaders/STLLoader.js");
    const geometry = await new STLLoader().loadAsync(url);
    geometry.computeVertexNormals();
    return new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color: 0x85a6b8, roughness: 0.68, metalness: 0.08 }));
  }
  if (extension === "fbx") {
    const { FBXLoader } = await import("three/examples/jsm/loaders/FBXLoader.js");
    return new FBXLoader().loadAsync(url);
  }
  if (extension === "dae") {
    const { ColladaLoader } = await import("three/examples/jsm/loaders/ColladaLoader.js");
    const loaded = await new ColladaLoader().loadAsync(url);
    if (!loaded) throw new Error("DAE 场景为空");
    return loaded.scene;
  }
  if (extension === "3ds") {
    const { TDSLoader } = await import("three/examples/jsm/loaders/TDSLoader.js");
    return new TDSLoader().loadAsync(url);
  }
  if (extension === "usdz") {
    const { USDZLoader } = await import("three/examples/jsm/loaders/USDZLoader.js");
    return new USDZLoader().loadAsync(url);
  }
  if (extension === "bvh") {
    const { BVHLoader } = await import("three/examples/jsm/loaders/BVHLoader.js");
    const loaded = await new BVHLoader().loadAsync(url);
    const root = loaded.skeleton.bones[0];
    const group = new THREE.Group();
    group.add(root);
    group.add(new THREE.SkeletonHelper(root));
    group.animations = [loaded.clip];
    return group;
  }
  throw new Error(`暂不支持 ${extension.toUpperCase()} 模型`);
}

export default function ModelPreview({ name, url, points, boxes3d }: Props) {
  const canvasHostRef = useRef<HTMLDivElement>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const homeViewRef = useRef<{ position: THREE.Vector3; target: THREE.Vector3 } | null>(null);
  const [status, setStatus] = useState("正在加载 3D 资产");
  const [viewRevision, setViewRevision] = useState(0);

  useEffect(() => {
    const host = canvasHostRef.current;
    if (!host) return undefined;
    const container = host;
    let disposed = false;
    let frameId = 0;
    let model: THREE.Object3D | null = null;
    let mixer: THREE.AnimationMixer | null = null;
    let previousFrame = 0;

    const theme = getComputedStyle(document.body);
    const themeColor = (name: string, fallback: string) => theme.getPropertyValue(name).trim() || fallback;
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(themeColor("--vscode-editor-background", "#f5f7f8"));
    const camera = new THREE.PerspectiveCamera(42, 1, 0.01, 5000);
    camera.position.set(2.4, 1.8, 2.4);
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.shadowMap.enabled = true;
    container.appendChild(renderer.domElement);

    const controls = new OrbitControls(camera, renderer.domElement);
    cameraRef.current = camera;
    controlsRef.current = controls;
    controls.enableDamping = true;
    controls.dampingFactor = 0.07;
    const grid = new THREE.GridHelper(
      10,
      20,
      new THREE.Color(themeColor("--vscode-descriptionForeground", "#9aa7af")),
      new THREE.Color(themeColor("--vscode-panel-border", "#d6dde1")),
    );
    scene.add(grid);
    scene.add(new THREE.HemisphereLight(0xffffff, 0x74808a, 2.1));
    const keyLight = new THREE.DirectionalLight(0xffffff, 2.8);
    keyLight.position.set(4, 6, 3);
    scene.add(keyLight);

    function resize() {
      const width = Math.max(container.clientWidth, 1);
      const height = Math.max(container.clientHeight, 1);
      const nextAspect = width / height;
      const previousScale = camera.aspect < 1 ? 1 / camera.aspect : 1;
      const nextScale = nextAspect < 1 ? 1 / nextAspect : 1;
      const home = homeViewRef.current;
      if (home && Math.abs(previousScale - nextScale) > 0.001) {
        const scale = nextScale / previousScale;
        camera.position.copy(controls.target).add(camera.position.clone().sub(controls.target).multiplyScalar(scale));
        home.position.copy(home.target).add(home.position.clone().sub(home.target).multiplyScalar(scale));
      }
      camera.aspect = nextAspect;
      camera.updateProjectionMatrix();
      renderer.setSize(width, height, false);
    }
    const observer = new ResizeObserver(resize);
    observer.observe(container);
    resize();

    function render(timestamp = 0) {
      if (disposed) return;
      const delta = previousFrame ? Math.min((timestamp - previousFrame) / 1000, 0.1) : 0;
      previousFrame = timestamp;
      if (mixer) mixer.update(delta);
      controls.update();
      renderer.render(scene, camera);
      frameId = requestAnimationFrame(render);
    }
    render();

    loadModel(name, url, points, boxes3d).then((loaded) => {
      if (disposed) {
        disposeObject(loaded);
        return;
      }
      model = loaded;
      scene.add(loaded);
      if (loaded.animations.length) {
        mixer = new THREE.AnimationMixer(loaded);
        mixer.clipAction(loaded.animations[0]).play();
      }
      loaded.traverse((child) => {
        const mesh = child as THREE.Mesh;
        if (!mesh.isMesh) return;
        mesh.castShadow = true;
        mesh.receiveShadow = true;
      });
      const box = new THREE.Box3().setFromObject(loaded);
      if (box.isEmpty()) {
        setStatus("模型没有可见几何体");
        return;
      }
      const center = box.getCenter(new THREE.Vector3());
      const size = box.getSize(new THREE.Vector3());
      loaded.position.sub(center);
      const radius = Math.max(size.x, size.y, size.z, 0.01);
      const framingScale = camera.aspect < 1 ? 1 / camera.aspect : 1;
      camera.near = Math.max(radius / 1000, 0.001);
      camera.far = radius * 100;
      camera.position.set(radius * 1.6 * framingScale, radius * 1.15 * framingScale, radius * 1.6 * framingScale);
      camera.updateProjectionMatrix();
      controls.target.set(0, 0, 0);
      controls.update();
      homeViewRef.current = {
        position: camera.position.clone(),
        target: controls.target.clone(),
      };
      grid.scale.setScalar(Math.max(radius / 5, 0.1));
      setStatus("");
    }).catch((error) => {
      if (!disposed) setStatus(error instanceof Error ? error.message : String(error));
    });

    return () => {
      disposed = true;
      cancelAnimationFrame(frameId);
      observer.disconnect();
      controls.dispose();
      cameraRef.current = null;
      controlsRef.current = null;
      homeViewRef.current = null;
      if (model) disposeObject(model);
      mixer?.stopAllAction();
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, [boxes3d, name, points, url]);

  function rotateView(radians: number) {
    const camera = cameraRef.current;
    const controls = controlsRef.current;
    if (!camera || !controls) return;
    const offset = camera.position.clone().sub(controls.target);
    offset.applyAxisAngle(new THREE.Vector3(0, 1, 0), radians);
    camera.position.copy(controls.target).add(offset);
    controls.update();
    setViewRevision((revision) => revision + 1);
  }

  function zoomView(factor: number) {
    const camera = cameraRef.current;
    const controls = controlsRef.current;
    if (!camera || !controls) return;
    const offset = camera.position.clone().sub(controls.target).multiplyScalar(factor);
    camera.position.copy(controls.target).add(offset);
    controls.update();
    setViewRevision((revision) => revision + 1);
  }

  function resetView() {
    const camera = cameraRef.current;
    const controls = controlsRef.current;
    const home = homeViewRef.current;
    if (!camera || !controls || !home) return;
    camera.position.copy(home.position);
    controls.target.copy(home.target);
    controls.update();
    setViewRevision((revision) => revision + 1);
  }

  return (
    <div className="model-preview" data-view-revision={viewRevision}>
      <div className="model-canvas-host" ref={canvasHostRef} />
      <div className="model-toolbar" role="toolbar" aria-label="3D 视图控制">
        <button aria-label="向左旋转" disabled={Boolean(status)} onClick={() => rotateView(-Math.PI / 10)} title="向左旋转" type="button"><RotateCcw size={15} /></button>
        <button aria-label="向右旋转" disabled={Boolean(status)} onClick={() => rotateView(Math.PI / 10)} title="向右旋转" type="button"><RotateCw size={15} /></button>
        <button aria-label="放大" disabled={Boolean(status)} onClick={() => zoomView(0.78)} title="放大" type="button"><ZoomIn size={15} /></button>
        <button aria-label="缩小" disabled={Boolean(status)} onClick={() => zoomView(1.28)} title="缩小" type="button"><ZoomOut size={15} /></button>
        <button aria-label="重置视图" disabled={Boolean(status)} onClick={resetView} title="重置视图" type="button"><Focus size={15} /></button>
      </div>
      {status && <div className="model-status">{status}</div>}
    </div>
  );
}
