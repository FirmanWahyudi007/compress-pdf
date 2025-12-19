/**
 * QPDF Web Worker
 * Runs qpdf-wasm in a separate thread to avoid blocking the UI
 */

import createModule from '@neslinesli93/qpdf-wasm';

// Import WASM as URL for Vite
import qpdfWasmUrl from '@neslinesli93/qpdf-wasm/dist/qpdf.wasm?url';

// Extended FS interface with all methods we need
interface ExtendedEmscriptenFS {
  mkdir: (path: string) => void;
  writeFile: (path: string, data: Uint8Array | string) => void;
  readFile: (path: string) => Uint8Array;
  unlink: (path: string) => void;
}

interface ExtendedQpdfInstance {
  callMain: (args: string[]) => number;
  FS: ExtendedEmscriptenFS;
}

export interface QpdfOptimizeSettings {
  jpegQuality: number;        // 0..100 (will be clamped to 35-85)
  optimizeImages: boolean;
  recompressFlate: boolean;
  objectStreams: boolean;
  linearize: boolean;
  // Image size thresholds - only optimize images larger than these
  minImageWidth?: number;     // default: 400 (skip small icons)
  minImageHeight?: number;    // default: 400
  minImageArea?: number;      // default: 250000 (~500x500)
}

export interface QpdfWorkerMessage {
  type: 'optimize';
  pdfBytes: Uint8Array;
  settings: QpdfOptimizeSettings;
}

export interface QpdfWorkerResponse {
  ok: boolean;
  bytes?: Uint8Array;
  error?: string;
  originalSize?: number;
  compressedSize?: number;
  warning?: string;           // e.g., "Output larger than input, returned original"
  usedFallback?: boolean;     // true if returned original due to size increase
  actualQuality?: number;     // the clamped quality that was actually used
}

let qpdfInstance: ExtendedQpdfInstance | null = null;

/**
 * Initialize qpdf WASM module
 */
async function initQpdf(): Promise<ExtendedQpdfInstance> {
  if (qpdfInstance) {
    return qpdfInstance;
  }

  console.log('[QPDF Worker] Initializing WASM module...');
  console.log('[QPDF Worker] WASM URL:', qpdfWasmUrl);

  try {
    const instance = await createModule({
      locateFile: () => qpdfWasmUrl,
    });

    // Cast to our extended type
    qpdfInstance = instance as unknown as ExtendedQpdfInstance;

    // Create work directory
    try {
      qpdfInstance.FS.mkdir('/work');
    } catch {
      // Directory might already exist
    }

    console.log('[QPDF Worker] WASM module initialized successfully');
    return qpdfInstance;
  } catch (error) {
    console.error('[QPDF Worker] Failed to initialize WASM:', error);
    throw error;
  }
}

/**
 * Clamp JPEG quality to safe range for qpdf
 * Too low: causes "quantization tables too coarse" warning and may increase size
 * Too high: minimal compression benefit
 */
function clampQuality(quality: number): number {
  const MIN_SAFE_QUALITY = 35;
  const MAX_SAFE_QUALITY = 85;
  const clamped = Math.max(MIN_SAFE_QUALITY, Math.min(MAX_SAFE_QUALITY, quality));
  
  if (clamped !== quality) {
    console.log(`[QPDF Worker] Quality clamped: ${quality} → ${clamped} (safe range: ${MIN_SAFE_QUALITY}-${MAX_SAFE_QUALITY})`);
  }
  
  return clamped;
}

/**
 * Build qpdf command arguments from settings
 * @param settings - Optimization settings
 * @param clampedQuality - The clamped quality value to use
 * @param includeJpegQuality - Set false to exclude --jpeg-quality (for fallback)
 */
function buildQpdfArgs(
  settings: QpdfOptimizeSettings,
  clampedQuality: number,
  includeJpegQuality: boolean = true
): string[] {
  const args: string[] = [];

  // Object streams optimization
  if (settings.objectStreams) {
    args.push('--object-streams=generate');
  }

  // Recompress flate streams
  if (settings.recompressFlate) {
    args.push('--recompress-flate');
  }

  // Optimize images
  if (settings.optimizeImages) {
    args.push('--optimize-images');
    
    // Use thresholds to avoid touching small images (icons, logos)
    // This prevents qpdf from making small optimized images worse
    const minWidth = settings.minImageWidth ?? 400;
    const minHeight = settings.minImageHeight ?? 400;
    const minArea = settings.minImageArea ?? 250000; // ~500x500
    
    args.push(`--oi-min-width=${minWidth}`);
    args.push(`--oi-min-height=${minHeight}`);
    args.push(`--oi-min-area=${minArea}`);
    
    // CRITICAL: Set JPEG quality (requires qpdf >= 12.1)
    if (includeJpegQuality) {
      args.push(`--jpeg-quality=${clampedQuality}`);
    }
  }

  // Linearize (web optimization)
  if (settings.linearize) {
    args.push('--linearize');
  }

  // Input and output files
  args.push('/work/input.pdf');
  args.push('/work/output.pdf');

  return args;
}

interface OptimizeResult {
  bytes: Uint8Array;
  usedFallback: boolean;
  warning?: string;
  actualQuality: number;
}

/**
 * Run qpdf optimization with safety checks
 * - Clamps quality to safe range (35-85)
 * - Falls back to original if output is larger
 * - Falls back if --jpeg-quality not supported (qpdf < 12.1)
 */
async function optimizePdf(
  pdfBytes: Uint8Array,
  settings: QpdfOptimizeSettings
): Promise<OptimizeResult> {
  const qpdf = await initQpdf();
  const originalSize = pdfBytes.length;
  
  // Clamp quality to safe range
  const clampedQuality = clampQuality(settings.jpegQuality);

  console.log('[QPDF Worker] Starting optimization...');
  console.log('[QPDF Worker] Original size:', originalSize, 'bytes');
  console.log('[QPDF Worker] Settings:', JSON.stringify(settings, null, 2));
  console.log('[QPDF Worker] Actual quality (clamped):', clampedQuality);

  // Write input file to virtual filesystem
  qpdf.FS.writeFile('/work/input.pdf', pdfBytes);

  // Build and execute qpdf command
  let args = buildQpdfArgs(settings, clampedQuality, true);
  console.log('[QPDF Worker] Running qpdf with args:', args);

  let exitCode = qpdf.callMain(args);
  let usedJpegQualityFallback = false;
  
  // If failed, try without --jpeg-quality (might be qpdf < 12.1)
  if (exitCode !== 0) {
    console.warn('[QPDF Worker] First attempt failed (exit code:', exitCode, ')');
    console.warn('[QPDF Worker] Retrying without --jpeg-quality (qpdf < 12.1 fallback)...');
    
    // Re-write input file (it may have been partially processed)
    qpdf.FS.writeFile('/work/input.pdf', pdfBytes);
    
    // Try without jpeg-quality
    args = buildQpdfArgs(settings, clampedQuality, false);
    console.log('[QPDF Worker] Fallback args:', args);
    
    exitCode = qpdf.callMain(args);
    usedJpegQualityFallback = true;
    
    if (exitCode !== 0) {
      // Still failed, clean up and throw
      try {
        qpdf.FS.unlink('/work/input.pdf');
      } catch { /* ignore */ }
      throw new Error(`qpdf exited with code ${exitCode}. The PDF may be corrupted or encrypted.`);
    }
    
    console.warn('[QPDF Worker] ⚠️ Fallback succeeded. --jpeg-quality not supported (qpdf < 12.1).');
    console.warn('[QPDF Worker] Image quality setting was ignored.');
  }

  // Read output file
  const outputBytes = qpdf.FS.readFile('/work/output.pdf');
  const outputSize = outputBytes.length;
  const reductionPercent = Math.round((1 - outputSize / originalSize) * 100);
  
  console.log('[QPDF Worker] Output size:', outputSize, 'bytes');
  console.log('[QPDF Worker] Reduction:', reductionPercent, '%');

  // Clean up virtual filesystem
  try {
    qpdf.FS.unlink('/work/input.pdf');
    qpdf.FS.unlink('/work/output.pdf');
  } catch (e) {
    console.warn('[QPDF Worker] Cleanup warning:', e);
  }

  // SAFETY CHECK: If output is larger than input (with 2% tolerance), return original
  const SIZE_TOLERANCE = 1.02; // 2% tolerance
  if (outputSize > originalSize * SIZE_TOLERANCE) {
    console.warn(`[QPDF Worker] ⚠️ Output (${outputSize}) is larger than input (${originalSize})`);
    console.warn('[QPDF Worker] Returning original PDF to avoid size increase');
    
    return {
      bytes: pdfBytes,
      usedFallback: true,
      warning: `QPDF optimization increased file size (${reductionPercent}%). Returning original.`,
      actualQuality: clampedQuality,
    };
  }

  // Return result with info
  let warning: string | undefined;
  if (usedJpegQualityFallback) {
    warning = 'JPEG quality setting was ignored (qpdf < 12.1)';
  }

  return {
    bytes: outputBytes,
    usedFallback: false,
    warning,
    actualQuality: clampedQuality,
  };
}

// Handle messages from main thread
self.onmessage = async (event: MessageEvent<QpdfWorkerMessage>) => {
  const { type, pdfBytes, settings } = event.data;

  if (type !== 'optimize') {
    self.postMessage({
      ok: false,
      error: `Unknown message type: ${type}`,
    } as QpdfWorkerResponse);
    return;
  }

  try {
    const originalSize = pdfBytes.length;
    const result = await optimizePdf(pdfBytes, settings);
    
    self.postMessage({
      ok: true,
      bytes: result.bytes,
      originalSize,
      compressedSize: result.bytes.length,
      warning: result.warning,
      usedFallback: result.usedFallback,
      actualQuality: result.actualQuality,
    } as QpdfWorkerResponse);
  } catch (error) {
    console.error('[QPDF Worker] Error:', error);
    self.postMessage({
      ok: false,
      error: error instanceof Error ? error.message : 'Unknown error',
    } as QpdfWorkerResponse);
  }
};

// Signal that worker is ready
console.log('[QPDF Worker] Worker loaded and ready');
