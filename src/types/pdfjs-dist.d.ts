declare module 'pdfjs-dist/build/pdf.worker.min.mjs?url' {
  const workerUrl: string;
  export default workerUrl;
}

declare module 'pdfjs-dist/build/pdf.worker.min.mjs' {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const WorkerMessageHandler: any;
  export { WorkerMessageHandler };
}

// WASM file imports
declare module '@jsquash/jpeg/codec/enc/mozjpeg_enc.wasm?url' {
  const wasmUrl: string;
  export default wasmUrl;
}

declare module '*.wasm?url' {
  const wasmUrl: string;
  export default wasmUrl;
}
