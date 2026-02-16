import { RenderDelegateInterface } from './ThreeJsRenderDelegate';
import { USDModule } from './USDModule';
import { USDZInstance } from './USDZInstance';
import { USDZLoaderUtils } from './Utils/utils';
import * as THREE from 'three';

export class USDZLoader {
  // The USD module from AutoDesk. Only one should be there at a the time.
  private usdModule: USDModule | null = null;

  // Tells if a model is currently loading
  private modelIsLoading = false;

  // Tells if the module loading completed (with success or not)
  private moduleLoadingCompleted = false;

  // Captures console warnings during loading for diagnostics
  private capturedWarnings: string[] = [];

  // Enable verbose error reporting
  private verboseErrors: boolean;

  /**
   * dependenciesDirectory is the directory where emHdBindings.js, emHdBindings.data, emHdBindings.wasm and emHdBindings.worker.js are located
   * Give the path without the end slash (/). Ex: http://localhost:8080/myWasmBinaries
   * @param dependenciesDirectory
   * @param verboseErrors - Enable detailed error reporting and diagnostics (default: true)
   */
  constructor(dependenciesDirectory = '', verboseErrors = true) {
    this.verboseErrors = verboseErrors;
    this.initialize(dependenciesDirectory);
  }

  /**
   * Intercepts console warnings to capture USD module errors
   */
  private captureConsoleWarnings(callback: () => void): void {
    const originalWarn = console.warn;
    const originalError = console.error;

    console.warn = (...args: any[]) => {
      const message = args.join(' ');
      // Capture USD-related warnings
      if (message.includes('Failed to find plugin') ||
          message.includes('UsdVol') ||
          message.includes('schema type')) {
        this.capturedWarnings.push(message);
      }
      originalWarn.apply(console, args);
    };

    console.error = (...args: any[]) => {
      const message = args.join(' ');
      if (message.includes('USD') || message.includes('Usd')) {
        this.capturedWarnings.push(message);
      }
      originalError.apply(console, args);
    };

    try {
      callback();
    } finally {
      // Restore original console methods
      console.warn = originalWarn;
      console.error = originalError;
    }
  }

  /**
   * Initializes the WASM module
   */
  private async initialize(depDirectory: string): Promise<void> {
    // Create script tag on the page and gathers the module
    const usdBindingsTag = document.createElement('script');
    usdBindingsTag.onload = async () => {
      // On iOS we limit the maximum memory to avoid out of range error
      const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent);
      let maxMemory = undefined;
      if (isIOS) {
        maxMemory = 838860800;
        console.log('iOS device detected, reducing maximum memory to ' + maxMemory);
      }

      // Get the module with custom print/printErr to capture WASM output
      try {
        // Emscripten 4.x API: single config object with locateFile for resolving .wasm/.data paths
        const moduleConfig: any = {
          locateFile: (path: string) => {
            return depDirectory + '/' + path;
          },
          print: (text: string) => {
            // Capture print output (stdout)
            if (text && (text.includes('Coding Error') || text.includes('Failed to find plugin') ||
                text.includes('UsdVol') || text.includes('schema type'))) {
              if (!this.capturedWarnings.includes(text)) {
                this.capturedWarnings.push(text);
              }
            }
            // Only log important messages, filter out debug spam
            if (text && (text.includes('[WASM BUILD') || text.includes('Error') || text.includes('Warning'))) {
              console.log(text);
            }
          },
          printErr: (text: string) => {
            // Capture error output (stderr) - this is where "Coding Error" messages go
            if (text && (text.includes('Coding Error') || text.includes('Failed to find plugin') ||
                text.includes('UsdVol') || text.includes('schema type') || text.includes('USD'))) {
              if (!this.capturedWarnings.includes(text)) {
                this.capturedWarnings.push(text);
              }
            }
            console.warn(text);
          }
        };

        // Emscripten 4.x: getUsdModule takes single config object and returns module directly
        const module = await window.getUsdModule(moduleConfig);

        // Handle both old API (module.ready promise) and new API (direct module)
        if (module.ready) {
          const moduleReady = await module.ready;
          if (moduleReady) {
            this.usdModule = module;
          }
        } else {
          this.usdModule = module;
        }
      } catch (e) {
        console.error('USDZ module could not initialize, error: ' + e);
      } finally {
        this.moduleLoadingCompleted = true;
      }
    };
    document.head.appendChild(usdBindingsTag);
    usdBindingsTag.setAttribute('src', depDirectory + '/emHdBindings.js');
  }

  /**
   * Gathers the module while ensuring it's ready to be used
   * Returns null if the loading was completed with error
   */
  public async waitForModuleLoadingCompleted(): Promise<USDModule | null> {
    while (!this.moduleLoadingCompleted) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    return this.usdModule;
  }

  /**
   * Loads a USDZ file into the target ThreeJS Group
   * @param file
   * @param targetGroup
   */
  async loadFile(file: File, targetGroup: THREE.Group): Promise<USDZInstance> {
    if (this.modelIsLoading) {
      this.modelIsLoading = false;
      throw 'A model is already loading. Please wait.';
    }

    // Wait for module to be ready
    await this.waitForModuleLoadingCompleted();

    // Make sure module is ready
    if (this.usdModule == null) {
      this.modelIsLoading = false;
      throw 'Cannot load file. The module could not be loaded properly.';
    }

    // Notice start of loading
    this.modelIsLoading = true;

    // Clear previous warnings
    this.capturedWarnings = [];

    // Read the file as a byte array
    const result = await USDZLoaderUtils.readFileAsync(file);

    // Load the raw data with the module
    try {
      const instance = this.loadUsdFileFromArrayBuffer(this.usdModule, file.name, result as ArrayBuffer, targetGroup);

      // Validate that the model loaded successfully
      this.validateLoadedModel(instance, file.name);

      // Notice end of loading
      this.modelIsLoading = false;
      return instance;
    } catch (e) {
      this.modelIsLoading = false;
      throw e;
    }
  }

  /**
   * Validates that a model loaded successfully and provides helpful error messages
   * @param instance
   * @param filename
   */
  private validateLoadedModel(instance: USDZInstance, filename: string): void {
    // Check if any meshes were created
    const hasChildren = instance.getGroup().children.length > 0;
    const skippedReport = instance.getSkippedPrimsReport();

    // Always log skipped primitives info (even if some geometry loaded)
    if (skippedReport && skippedReport.total > 0 && this.verboseErrors) {
      let skippedMessage = `⚠️ ${skippedReport.total} primitive(s) skipped during load:\n`;

      Object.entries(skippedReport.byType).forEach(([type, info]: [string, any]) => {
        skippedMessage += `  • ${type}: ${info.count} skipped (${info.reason})\n`;
      });

      if (hasChildren) {
        skippedMessage += '\n✅ Some geometry loaded successfully despite skipped primitives.';
        skippedMessage += '\n   Your file contains both supported and unsupported primitive types.';
      }

      console.warn(skippedMessage);
    }

    // If nothing loaded at all, provide detailed error message
    if (!hasChildren && this.verboseErrors) {
      let errorMessage = `USDZ file "${filename}" loaded but no geometry was rendered.\n`;

      if (this.capturedWarnings.length > 0) {
        // Extract unique schema types that are missing
        const missingSchemas = new Set<string>();
        this.capturedWarnings.forEach(warning => {
          const match = warning.match(/schema type '([^']+)'/);
          if (match) {
            missingSchemas.add(match[1]);
          }
        });

        if (missingSchemas.size > 0) {
          errorMessage += '\n❌ Missing USD Schema Support:\n';
          missingSchemas.forEach(schema => {
            errorMessage += `  • ${schema}\n`;
          });
        }

        // Add skipped prims info
        if (skippedReport && skippedReport.total > 0) {
          errorMessage += `\n⚠️ All ${skippedReport.total} primitives in this file were skipped:\n`;
          Object.entries(skippedReport.byType).forEach(([type, info]: [string, any]) => {
            errorMessage += `  • ${type}: ${info.count} primitive(s)\n`;
          });
          errorMessage += '\n🔍 This file appears to contain ONLY unsupported primitive types.';
        }

        // Provide helpful suggestions based on warnings
        if (this.capturedWarnings.some(w => w.includes('UsdVol') || w.includes('OpenVDB'))) {
          errorMessage += '\n\n💡 This file contains volume data (OpenVDB/Field3D) which is not supported by the current WebAssembly build.';
          errorMessage += '\n   Volume rendering requires additional USD plugins that are not compiled into the WASM module.';
        } else if (this.capturedWarnings.some(w => w.includes('plugin') || w.includes('schema'))) {
          errorMessage += '\n\n💡 The WASM module is missing plugins for certain USD schema types used in this file.';
        }

        errorMessage += '\n\n✅ Possible Solutions:';
        errorMessage += '\n  • Export your model with standard geometry (meshes, not volumes)';
        errorMessage += '\n  • Use only basic USD geometry and materials';
        errorMessage += '\n  • Remove volume/OpenVDB data from the file';
        errorMessage += '\n  • Test the file in Apple Quick Look to verify it contains visible geometry';

        errorMessage += '\n\n📋 Full error log (' + this.capturedWarnings.length + ' warnings):';
        this.capturedWarnings.slice(0, 3).forEach(warning => {
          errorMessage += '\n  ' + warning.substring(0, 150);
        });
        if (this.capturedWarnings.length > 3) {
          errorMessage += '\n  ... and ' + (this.capturedWarnings.length - 3) + ' more (check console)';
        }
      } else {
        errorMessage += '\nThis may be due to:\n';
        errorMessage += '  - Unsupported USD features in the file\n';
        errorMessage += '  - Missing WASM plugins for certain schema types\n';
        errorMessage += '  - Animated content that requires special handling\n';
        errorMessage += '  - Corrupted or invalid USDZ data\n';
      }

      console.warn(errorMessage);
    } else if (hasChildren && skippedReport && skippedReport.total > 0) {
      // Partial success - some loaded, some skipped
      console.info(`✅ Successfully loaded ${instance.getGroup().children.length} object(s) from "${filename}" (${skippedReport.total} primitives skipped)`);
    }
  }

  /**
   * Returns any warnings captured during the last load operation
   */
  public getLoadWarnings(): string[] {
    return [...this.capturedWarnings];
  }

  /**
   * Raw methods that loads the USDZ file array buffer into the target ThreeJS Group
   * @param filename
   * @param usdFile
   * @param targetGroup
   */
  private loadUsdFileFromArrayBuffer(
    usdModule: USDModule,
    filename: string,
    usdFile: ArrayBuffer,
    targetGroup: THREE.Group,
  ): USDZInstance {
    // Generate random filename to avoid conflict when opening a file multiple times
    const extension = USDZLoaderUtils.getFileExtension(filename);
    const randomFileName = USDZLoaderUtils.getRandomGuid();
    const inputFileName = randomFileName + '.' + extension;

    // Give the RAW data to the USD module
    usdModule.FS.createDataFile('/', inputFileName, new Uint8Array(usdFile), true, true, true);

    // Set up console interceptors BEFORE creating the driver (errors happen during construction)
    const originalWarn = console.warn;
    const originalError = console.error;
    const originalLog = console.log;

    const captureMessage = (message: string) => {
      // Capture USD-related warnings and errors
      if (message.includes('Failed to find plugin') ||
          message.includes('UsdVol') ||
          message.includes('schema type') ||
          message.includes('Coding Error') ||
          message.includes('USD') ||
          message.includes('Usd')) {
        // Avoid duplicate warnings
        if (!this.capturedWarnings.includes(message)) {
          this.capturedWarnings.push(message);
        }
      }
    };

    console.warn = (...args: any[]) => {
      const message = args.join(' ');
      captureMessage(message);
      originalWarn.apply(console, args);
    };

    console.error = (...args: any[]) => {
      const message = args.join(' ');
      captureMessage(message);
      originalError.apply(console, args);
    };

    console.log = (...args: any[]) => {
      const message = args.join(' ');
      captureMessage(message);
      originalLog.apply(console, args);
    };

    try {
      // Create Render Interface / Driver (errors can happen during construction)
      const renderInterface = new RenderDelegateInterface(inputFileName, targetGroup);
      const driver = new (usdModule as any).HdWebSyncDriver(renderInterface, inputFileName);
      renderInterface.setDriver(driver);

      // Draw the scene
      driver.Draw();

      // Returns an object of with all of this that can be manipulated later
      const instance = new USDZInstance(inputFileName, usdModule, driver, renderInterface, targetGroup);
      return instance;
    } finally {
      // Restore original console methods
      console.warn = originalWarn;
      console.error = originalError;
      console.log = originalLog;
    }
  }
}
