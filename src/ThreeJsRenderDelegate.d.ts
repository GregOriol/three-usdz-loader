import { USDModule } from './USDModule';
import * as THREE from 'three';

export interface SkippedPrimsReport {
  total: number;
  rprimCount: number;
  bprimCount: number;
  sprimCount: number;
  byType: {
    [key: string]: {
      count: number;
      reason: string;
    };
  };
}

export class RenderDelegateInterface {
  constructor(inputFile: string, usdRoot: THREE.Group);
  setDriver(driver: USDModule.HdWebSyncDriver): void;
  getSkippedPrimsReport(): SkippedPrimsReport | null;
}
