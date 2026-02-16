import { USDModule } from './USDModule';

export {};

declare global {
  interface Window {
    // Emscripten 4.x API: single moduleArg config object with locateFile
    getUsdModule: (moduleArg?: any) => Promise<USDModule>;
  }
}
