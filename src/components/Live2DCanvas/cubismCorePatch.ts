// Live2D Cubism Core 4.2+ dropped `Live2DCubismCore.Memory.initializeAmountOfMemory`
// (it was a 4.0-era "reserve N bytes" hint; the WASM heap grows on its own now).
//
// pixi-live2d-display 0.5.x still calls it from `CubismFramework.initialize()`:
//
//   static initialize(memorySize = 0) {
//     ...
//     Live2DCubismCore.Memory.initializeAmountOfMemory(memorySize);  // ← TypeError
//     s_isInitialized = true;
//   }
//
// With Core 4.2.2 that throws
//   `TypeError: Cannot read properties of undefined (reading 'initializeAmountOfMemory')`
// `initialize()` never sets `s_isInitialized`, `cubism4Ready()` retries 20 times
// (10 ms apart) and then rejects with
//   `Error: Failed to start up Cubism 4 framework.`
// → `mountLive2DScene()` returns null → no avatar, no error in the Rust log.
//
// Installing a no-op shim makes `initialize()` complete normally. It is safe:
// nothing else in the Core exposes or consumes `Memory`, and the allocator it
// used to configure is now internal to the WASM module.
//
// Verified against Core 4.2.2 (`csmGetVersion()` = 04.02.0002).

type CubismCoreLike = {
  Memory?: { initializeAmountOfMemory?: (size?: number) => void };
};

/**
 * Installs the no-op `Memory.initializeAmountOfMemory` shim when the loaded
 * Cubism Core lacks it. Safe to call repeatedly.
 *
 * @returns `true` when the shim was just installed, `false` when it was
 *          unnecessary (core absent, or the real API is present).
 */
export function patchCubismCoreMemory(): boolean {
  const core = (window as unknown as { Live2DCubismCore?: CubismCoreLike })
    .Live2DCubismCore;
  if (!core) return false;

  const existing = core.Memory?.initializeAmountOfMemory;
  if (typeof existing === "function") return false;

  if (!core.Memory) core.Memory = {};
  core.Memory.initializeAmountOfMemory = () => {};
  return true;
}
