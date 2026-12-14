import * as THREE from 'https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.js';

const CONFIG = {
  arena: { size: 34, wallHeight: 2, wallThickness: .4, floorHeight: .25, limit: 15.2 },
  camera: { fov: 72, near: .1, far: 100, start: { x: 0, y: 1.65, z: 12 } },
  player: { health: 100, speed: 7, height: 1.65, jumpSpeed: 7.5, gravity: 18 },
  tower: { health: 500, keepOutRadius: 2.4, projectileHitY: 1.5, projectileHitRadius: 1.6 },
  weapon: { cooldown: 220, projectileColor: 0xfff0a0, projectileSpeed: 28, damage: 25, spawnOffset: .6 },
  enemyProjectiles: { color: 0xd71932, speed: 10, lifetime: 4, playerRange: 9, towerRange: 11, playerCooldown: 1.1, towerCooldown: 1.35 },
  projectile: { radius: .12, segments: 8 },
  waves: { total: 3, spawnDelay: 500, spawnInterval: 420, nextWaveDelay: 1800, messageDuration: 2200 },
  graphics: { background: 0x9ca5a5, fogNear: 28, fogFar: 62, pixelRatio: 2, lightIntensity: 2.2, sunIntensity: 2.5 },
  ui: { healthBarWidth: 128, healthBarHeight: 18, healthBarScale: { x: 1.7, y: .24 }, enemyBarY: .42, towerBarY: 4.35 }
};

class EventBus {
  constructor() { this.listeners = new Map(); }
  on(event, listener) { if (!this.listeners.has(event)) this.listeners.set(event, new Set()); this.listeners.get(event).add(listener); return () => this.listeners.get(event)?.delete(listener); }
  emit(event, payload) { this.listeners.get(event)?.forEach(listener => listener(payload)); }
}

class GameStateMachine {
  constructor(initialState) { this.current = initialState; }
  transition(nextState, payload = {}) { if (this.current === nextState) return; const previous = this.current; this.current = nextState; events.emit('stateChanged', { previous, current: nextState, payload }); }
  is(state) { return this.current === state; }
}

const GAME_STATES = { READY: 'ready', WAVE: 'wave', BETWEEN_WAVES: 'between-waves', VICTORY: 'victory', DEFEAT: 'defeat' };
const events = new EventBus();
const stateMachine = new GameStateMachine(GAME_STATES.READY);

const gameRoot = document.querySelector('#game');
const overlay = document.querySelector('#overlay');
const startButton = document.querySelector('#start-button');
const hud = document.querySelector('#hud');
const playerHealthBar = document.querySelector('#player-health');
const towerHealthBar = document.querySelector('#tower-health');
const waveCounter = document.querySelector('#wave-counter');
const waveMessage = document.querySelector('#wave-message');

const scene = new THREE.Scene();
scene.background = new THREE.Color(CONFIG.graphics.background);
scene.fog = new THREE.Fog(CONFIG.graphics.background, CONFIG.graphics.fogNear, CONFIG.graphics.fogFar);
const camera = new THREE.PerspectiveCamera(CONFIG.camera.fov, innerWidth / innerHeight, CONFIG.camera.near, CONFIG.camera.far);
camera.position.set(CONFIG.camera.start.x, CONFIG.camera.start.y, CONFIG.camera.start.z);
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, CONFIG.graphics.pixelRatio));
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
gameRoot.appendChild(renderer.domElement);

scene.add(new THREE.HemisphereLight(0xe9f0f0, 0x465052, CONFIG.graphics.lightIntensity));
const sun = new THREE.DirectionalLight(0xffffff, CONFIG.graphics.sunIntensity);
sun.position.set(-12, 22, 10); sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048); scene.add(sun);

const clock = new THREE.Clock();
const raycaster = new THREE.Raycaster();
const keys = new Set();
const enemies = [];
const projectiles = [];
const obstacles = [];
const projectileBlockers = [];
let tower;
let running = false;
let gameEnded = false;
let wave = 0;
let spawning = false;
let pointerLocked = false;
let lastShot = 0;
let player = { health: 100, maxHealth: 100, speed: 7, verticalVelocity: 0, grounded: true };
let towerState = { health: 100, maxHealth: 100 };
let yaw = 0;
let pitch = 0;

const enemyTypes = {
  fast: { name: 'БЫСТРЫЙ', color: 0xff613d, hp: 24, speed: 3.8, damage: 5, attackRange: 1.25, size: [0.55, 0.8, 0.55] },
  medium: { name: 'СРЕДНИЙ', color: 0xd93636, hp: 55, speed: 1.8, damage: 8, attackRange: 1.45, size: [0.9, 1.35, 0.9] },
  heavy: { name: 'ТЯЖЁЛЫЙ', color: 0x741d32, hp: 180, speed: 0.7, damage: 18, attackRange: 1.8, size: [1.65, 2.2, 1.65] }
};

function material(color) { return new THREE.MeshStandardMaterial({ color, roughness: .8 }); }
function box(w, h, d, color, x, y, z) {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material(color));
  mesh.position.set(x, y, z); mesh.castShadow = true; mesh.receiveShadow = true; scene.add(mesh); return mesh;
}
function makeBar() {
  const canvas = document.createElement('canvas'); canvas.width = 128; canvas.height = 18;
  const ctx = canvas.getContext('2d'); ctx.fillStyle = '#17191b'; ctx.fillRect(0, 0, 128, 18);
  ctx.strokeStyle = '#f2f2f2'; ctx.lineWidth = 2; ctx.strokeRect(1, 1, 126, 16);
  const texture = new THREE.CanvasTexture(canvas); texture.needsUpdate = true;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, transparent: true, depthTest: false }));
  sprite.scale.set(1.7, .24, 1); sprite.userData.canvas = canvas; sprite.userData.ctx = ctx; sprite.userData.texture = texture;
  return sprite;
}
function updateBar(sprite, ratio) {
  const ctx = sprite.userData.ctx, canvas = sprite.userData.canvas;
  ctx.clearRect(0, 0, canvas.width, canvas.height); ctx.fillStyle = '#17191b'; ctx.fillRect(0, 0, 128, 18);
  ctx.fillStyle = '#e33b3b'; ctx.fillRect(3, 3, 122 * Math.max(0, Math.min(1, ratio)), 12);
  ctx.strokeStyle = '#f2f2f2'; ctx.lineWidth = 2; ctx.strokeRect(1, 1, 126, 16); sprite.userData.texture.needsUpdate = true;
}
function addHealthBar(parent, y = 1.5) { const bar = makeBar(); bar.position.y = y; parent.add(bar); updateBar(bar, 1); return bar; }

function buildArena() {
  const { size, wallHeight, wallThickness, floorHeight } = CONFIG.arena;
  const half = size / 2;
  const floor = new THREE.Mesh(new THREE.BoxGeometry(size, floorHeight, size), material(0x777e7e));
  floor.position.y = -floorHeight / 2; floor.receiveShadow = true; scene.add(floor);
  const northWall = box(size, wallHeight, wallThickness, 0x626969, 0, wallHeight / 2, -half);
  const southWall = box(size, wallHeight, wallThickness, 0x626969, 0, wallHeight / 2, half);
  const westWall = box(wallThickness, wallHeight, size, 0x626969, -half, wallHeight / 2, 0);
  const eastWall = box(wallThickness, wallHeight, size, 0x626969, half, wallHeight / 2, 0);
  projectileBlockers.push(northWall, southWall, westWall, eastWall);
  tower = new THREE.Group(); tower.position.set(0, 0, 0); scene.add(tower);
  const base = new THREE.Mesh(new THREE.CylinderGeometry(2.15, 2.4, .55, 8), material(0x648a6b)); base.position.y = .3; base.castShadow = true; tower.add(base);
  const core = new THREE.Mesh(new THREE.CylinderGeometry(1.2, 1.45, 3.2, 8), material(0x83a987)); core.position.y = 1.85; core.castShadow = true; tower.add(core);
  const cap = new THREE.Mesh(new THREE.CylinderGeometry(.7, 1.05, .35, 8), material(0xa6c79e)); cap.position.y = 3.62; cap.castShadow = true; tower.add(cap);
  tower.userData.healthBar = addHealthBar(tower, CONFIG.ui.towerBarY);
  [[-6, 1.3, -5], [6, 1.3, -4], [-5.5, 1.3, 6]].forEach(([x, y, z]) => {
    const cover = box(3.2, 2.6, 1.2, 0x687171, x, y, z); obstacles.push(cover); projectileBlockers.push(cover);
  });
}

function resetScene() {
  enemies.splice(0).forEach(removeEnemy);
  projectiles.slice().forEach(removeProjectile);
  player.health = CONFIG.player.health; player.maxHealth = CONFIG.player.health; player.verticalVelocity = 0; player.grounded = true; towerState.health = CONFIG.tower.health; towerState.maxHealth = CONFIG.tower.health; wave = 0; spawning = false; gameEnded = false; stateMachine.transition(GAME_STATES.READY);
  camera.position.set(CONFIG.camera.start.x, CONFIG.camera.start.y, CONFIG.camera.start.z); yaw = 0; pitch = 0; camera.rotation.set(0, 0, 0);
  updateHud();
}
function spawnEnemy(typeName, position) {
  const type = enemyTypes[typeName];
  const target = enemies.length % 2 === 0 ? 'player' : 'tower';
  const group = new THREE.Group(); group.position.copy(position); group.userData = { typeName, type, target, health: type.hp, maxHealth: type.hp, attackTimer: 0 };
  const body = new THREE.Mesh(new THREE.BoxGeometry(...type.size), material(type.color)); body.position.y = type.size[1] / 2; body.castShadow = true; group.add(body);
  const eye = new THREE.Mesh(new THREE.BoxGeometry(type.size[0] * .32, type.size[1] * .18, .05), material(0xffc7a8)); eye.position.set(0, type.size[1] * .7, type.size[2] / 2 + .03); group.add(eye);
  group.userData.healthBar = addHealthBar(group, type.size[1] + .42); scene.add(group); enemies.push(group); return group;
}
function removeEnemy(enemy) { const index = enemies.indexOf(enemy); if (index >= 0) enemies.splice(index, 1); scene.remove(enemy); }

class ProjectilePool {
  constructor() { this.available = []; }
  create() {
    const mesh = new THREE.Mesh(new THREE.SphereGeometry(CONFIG.projectile.radius, CONFIG.projectile.segments, CONFIG.projectile.segments), material(CONFIG.weapon.projectileColor));
    mesh.castShadow = true;
    return { mesh, velocity: new THREE.Vector3(), damage: 0, target: null, life: 0 };
  }
  acquire(position, direction, color, speed, damage, target) {
    const projectile = this.available.pop() || this.create();
    projectile.mesh.material.color.setHex(color);
    projectile.mesh.position.copy(position);
    projectile.mesh.visible = true;
    projectile.velocity.copy(direction).normalize().multiplyScalar(speed);
    projectile.damage = damage; projectile.target = target; projectile.life = CONFIG.enemyProjectiles.lifetime;
    scene.add(projectile.mesh); projectiles.push(projectile);
    return projectile;
  }
  release(projectile) {
    const index = projectiles.indexOf(projectile); if (index >= 0) projectiles.splice(index, 1);
    projectile.mesh.visible = false; scene.remove(projectile.mesh); this.available.push(projectile);
  }
}
const projectilePool = new ProjectilePool();
function removeProjectile(projectile) { projectilePool.release(projectile); }
function createProjectile(position, direction, color, speed, damage, target) { return projectilePool.acquire(position, direction, color, speed, damage, target); }
function randomSpawn() { const side = Math.floor(Math.random() * 4), p = 14.2, spread = THREE.MathUtils.randFloat(-10, 10); return side === 0 ? new THREE.Vector3(-p, 0, spread) : side === 1 ? new THREE.Vector3(p, 0, spread) : side === 2 ? new THREE.Vector3(spread, 0, -p) : new THREE.Vector3(spread, 0, p); }
function waveComposition(number) { return number === 1 ? ['fast', 'fast', 'fast', 'medium', 'medium'] : number === 2 ? ['fast', 'fast', 'fast', 'fast', 'medium', 'medium', 'medium', 'heavy'] : ['fast', 'fast', 'fast', 'fast', 'fast', 'medium', 'medium', 'medium', 'medium', 'heavy', 'heavy']; }
function showWave(number) { events.emit('waveStarted', number); }
function startWave(number) {
  stateMachine.transition(GAME_STATES.WAVE, { wave: number });
  wave = number; spawning = true; showWave(number);
  const list = waveComposition(number);
  list.forEach((type, i) => setTimeout(() => { if (running && !gameEnded) spawnEnemy(type, randomSpawn()); if (i === list.length - 1) spawning = false; }, CONFIG.waves.spawnDelay + i * CONFIG.waves.spawnInterval));
}
function damageEnemy(enemy, amount) { if (!enemy.parent) return; enemy.userData.health -= amount; updateBar(enemy.userData.healthBar, enemy.userData.health / enemy.userData.maxHealth); if (enemy.userData.health <= 0) removeEnemy(enemy); }
function shoot() {
  const now = performance.now(); if (now - lastShot < CONFIG.weapon.cooldown || !running || gameEnded) return; lastShot = now;
  const direction = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
  createProjectile(camera.position.clone().addScaledVector(direction, CONFIG.weapon.spawnOffset), direction, CONFIG.weapon.projectileColor, CONFIG.weapon.projectileSpeed, CONFIG.weapon.damage, 'enemy');
}
function segmentHitsSphere(start, end, center, radius) {
  const movement = end.clone().sub(start);
  const lengthSquared = movement.lengthSq();
  const progress = lengthSquared === 0 ? 0 : THREE.MathUtils.clamp(center.clone().sub(start).dot(movement) / lengthSquared, 0, 1);
  return start.clone().addScaledVector(movement, progress).distanceTo(center) <= radius;
}
function projectileHitsBlocker(start, end) {
  return projectileBlockers.some(blocker => {
    const localStart = blocker.worldToLocal(start.clone());
    const localEnd = blocker.worldToLocal(end.clone());
    const movement = localEnd.sub(localStart);
    const length = movement.length();
    if (length === 0) return false;

    const bounds = blocker.geometry.boundingBox
      ? blocker.geometry.boundingBox.clone()
      : new THREE.Box3().setFromBufferAttribute(blocker.geometry.attributes.position);
    bounds.expandByScalar(CONFIG.projectile.radius);

    const hitPoint = new THREE.Vector3();
    const ray = new THREE.Ray(localStart, movement.normalize());
    const intersection = ray.intersectBox(bounds, hitPoint);
    return intersection !== null && intersection.distanceTo(localStart) <= length;
  });
}
function updateProjectiles(delta) {
  projectiles.slice().forEach(projectile => {
    const start = projectile.mesh.position.clone();
    const end = start.clone().addScaledVector(projectile.velocity, delta);
    projectile.mesh.position.copy(end); projectile.life -= delta;
    if (projectile.life <= 0) return removeProjectile(projectile);
    if (projectileHitsBlocker(start, end)) return removeProjectile(projectile);
    if (projectile.target === 'enemy') {
      const hit = enemies.find(enemy => enemy.parent && segmentHitsSphere(start, end, enemy.position.clone().setY(enemy.position.y + enemy.userData.type.size[1] / 2), enemy.userData.type.size[0] * .7 + CONFIG.projectile.radius));
      if (hit) { damageEnemy(hit, projectile.damage); removeProjectile(projectile); }
    } else {
      const playerHit = segmentHitsSphere(start, end, camera.position, .75 + CONFIG.projectile.radius);
      const towerCenter = tower.position.clone().setY(CONFIG.tower.projectileHitY);
      const towerHit = segmentHitsSphere(start, end, towerCenter, CONFIG.tower.projectileHitRadius + CONFIG.projectile.radius);
      if (playerHit) { hurtPlayer(projectile.damage); removeProjectile(projectile); }
      else if (towerHit) { hurtTower(projectile.damage); removeProjectile(projectile); }
    }
  });
}
function updateEnemies(delta) {
  enemies.slice().forEach(enemy => {
    const data = enemy.userData; const targetPosition = data.target === 'player' ? camera.position : tower.position;
    const toTarget = new THREE.Vector3().subVectors(targetPosition, enemy.position); const distance = toTarget.length(); const direction = toTarget.normalize();
    enemy.lookAt(enemy.position.x + direction.x, enemy.position.y, enemy.position.z + direction.z);
    const range = data.target === 'player' ? CONFIG.enemyProjectiles.playerRange : CONFIG.enemyProjectiles.towerRange;
    if (distance > range) enemy.position.addScaledVector(direction, data.type.speed * delta);
    else { data.attackTimer -= delta; if (data.attackTimer <= 0) { data.attackTimer = data.target === 'player' ? CONFIG.enemyProjectiles.playerCooldown : CONFIG.enemyProjectiles.towerCooldown; const origin = enemy.position.clone().setY(enemy.position.y + data.type.size[1] * .65); createProjectile(origin, targetPosition.clone().sub(origin), CONFIG.enemyProjectiles.color, CONFIG.enemyProjectiles.speed, data.type.damage, data.target); } }
  });
}
function hurtPlayer(amount) { player.health = Math.max(0, player.health - amount); events.emit('healthChanged'); if (player.health <= 0) endGame(false, 'Вы погибли.'); }
function hurtTower(amount) { towerState.health = Math.max(0, towerState.health - amount); events.emit('healthChanged'); if (towerState.health <= 0) endGame(false, 'Башня уничтожена.'); }
function healthPercent(current, maximum) { return `${THREE.MathUtils.clamp((current / maximum) * 100, 0, 100)}%`; }
function updateHud() {
  playerHealthBar.style.width = healthPercent(player.health, player.maxHealth);
  towerHealthBar.style.width = healthPercent(towerState.health, towerState.maxHealth);
  updateBar(tower.userData.healthBar, towerState.health / towerState.maxHealth);
}
function endGame(win, reason) {
  gameEnded = true; stateMachine.transition(win ? GAME_STATES.VICTORY : GAME_STATES.DEFEAT, { reason });
  events.emit('gameEnded', { win, reason }); document.exitPointerLock?.();
}
function beginGame() { resetScene(); running = true; overlay.classList.add('hidden'); hud.classList.remove('hidden'); renderer.domElement.requestPointerLock?.(); startWave(1); }

function updatePlayer(delta) {
  const direction = new THREE.Vector3(); if (keys.has('KeyW')) direction.z -= 1; if (keys.has('KeyS')) direction.z += 1; if (keys.has('KeyA')) direction.x -= 1; if (keys.has('KeyD')) direction.x += 1;
  if (direction.lengthSq()) { direction.normalize(); direction.applyAxisAngle(new THREE.Vector3(0, 1, 0), yaw); const next = camera.position.clone().addScaledVector(direction, player.speed * delta); next.x = THREE.MathUtils.clamp(next.x, -CONFIG.arena.limit, CONFIG.arena.limit); next.z = THREE.MathUtils.clamp(next.z, -CONFIG.arena.limit, CONFIG.arena.limit); if (next.distanceTo(tower.position) > CONFIG.tower.keepOutRadius) { camera.position.x = next.x; camera.position.z = next.z; } }
  player.verticalVelocity -= CONFIG.player.gravity * delta; camera.position.y += player.verticalVelocity * delta;
  if (camera.position.y <= CONFIG.player.height) { camera.position.y = CONFIG.player.height; player.verticalVelocity = 0; player.grounded = true; }
}
function jump() { if (running && !gameEnded && player.grounded) { player.verticalVelocity = CONFIG.player.jumpSpeed; player.grounded = false; } }
function animate() {
  requestAnimationFrame(animate); const delta = Math.min(clock.getDelta(), .05);
  if (running && !gameEnded) {
    updatePlayer(delta); updateEnemies(delta); updateProjectiles(delta);
    if (!spawning && wave > 0 && enemies.length === 0) {
      if (wave < CONFIG.waves.total) {
        if (!stateMachine.is(GAME_STATES.BETWEEN_WAVES)) stateMachine.transition(GAME_STATES.BETWEEN_WAVES);
        spawning = true; setTimeout(() => startWave(wave + 1), CONFIG.waves.nextWaveDelay);
      } else if (!stateMachine.is(GAME_STATES.VICTORY)) endGame(true, '');
    }
  }
  renderer.render(scene, camera);
}

startButton.addEventListener('click', beginGame);
events.on('waveStarted', number => { waveCounter.textContent = `ВОЛНА ${number}/${CONFIG.waves.total}`; waveMessage.textContent = `ВОЛНА ${number}/${CONFIG.waves.total}`; waveMessage.classList.add('show'); setTimeout(() => waveMessage.classList.remove('show'), CONFIG.waves.messageDuration); });
events.on('healthChanged', updateHud);
events.on('gameEnded', ({ win, reason }) => { document.querySelector('.panel h1').textContent = win ? 'ПОБЕДА!' : 'ПОРАЖЕНИЕ'; document.querySelector('.panel p').textContent = win ? 'Пост защищён. Все три волны уничтожены.' : reason; startButton.textContent = 'ИГРАТЬ СНОВА'; overlay.classList.remove('hidden'); });
renderer.domElement.addEventListener('click', () => { if (running && !gameEnded) renderer.domElement.requestPointerLock?.(); });
document.addEventListener('pointerlockchange', () => { pointerLocked = document.pointerLockElement === renderer.domElement; });
document.addEventListener('mousemove', e => { if (!pointerLocked || !running || gameEnded) return; yaw -= e.movementX * .0024; pitch -= e.movementY * .0024; pitch = THREE.MathUtils.clamp(pitch, -1.35, 1.35); camera.rotation.set(pitch, yaw, 0, 'YXZ'); });
document.addEventListener('keydown', e => { keys.add(e.code); if (e.code === 'Space') jump(); if (e.code === 'KeyR' && gameEnded) beginGame(); });
document.addEventListener('keyup', e => keys.delete(e.code));
document.addEventListener('mousedown', e => { if (e.button === 0) shoot(); });
addEventListener('resize', () => { camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); renderer.setSize(innerWidth, innerHeight); });

buildArena(); updateHud(); animate();
