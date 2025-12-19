// Extended type declarations for @neslinesli93/qpdf-wasm
// Override the default types to include all FS methods

declare module '@neslinesli93/qpdf-wasm' {
  interface EmscriptenFS {
    mkdir: (path: string) => void;
    writeFile: (path: string, data: Uint8Array | string) => void;
    readFile: (path: string) => Uint8Array;
    unlink: (path: string) => void;
    rename: (oldPath: string, newPath: string) => void;
    rmdir: (path: string) => void;
    stat: (path: string) => { size: number; mode: number };
    mount: (
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      type: any,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      opts: any,
      mountPoint: string
    ) => void;
    unmount: (mountPoint: string) => void;
  }

  interface QpdfInstance {
    callMain: (args: string[]) => number;
    FS: EmscriptenFS;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    WORKERFS: any;
  }

  interface QpdfModuleOptions {
    locateFile: () => string;
    noInitialRun?: boolean;
    preRun?: Array<(module: QpdfInstance) => void>;
  }

  interface QpdfModule {
    (options: QpdfModuleOptions): Promise<QpdfInstance>;
  }

  const createModule: QpdfModule;
  export default createModule;
  export type { QpdfInstance, EmscriptenFS, QpdfModuleOptions };
}

// WASM URL import
declare module '@neslinesli93/qpdf-wasm/dist/qpdf.wasm?url' {
  const wasmUrl: string;
  export default wasmUrl;
}
