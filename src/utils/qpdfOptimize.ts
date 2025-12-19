/**
 * QPDF Optimize - Main thread wrapper
 * Communicates with the qpdf.worker.ts web worker
 */

export interface QpdfOptimizeSettings {
  jpegQuality: number;        // 0..100 (will be clamped to 35-85 internally)
  optimizeImages: boolean;
  recompressFlate: boolean;
  objectStreams: boolean;
  linearize: boolean;
  // Image size thresholds - only optimize images larger than these
  minImageWidth?: number;     // default: 400 (skip small icons)
  minImageHeight?: number;    // default: 400
  minImageArea?: number;      // default: 250000 (~500x500)
}

export interface QpdfOptimizeResult {
  bytes: Uint8Array;
  originalSize: number;
  compressedSize: number;
  reduction: number;
  warning?: string;           // Any warnings from qpdf
  usedFallback?: boolean;     // True if returned original due to size increase
  actualQuality?: number;     // The clamped quality that was actually used
}

// Default settings - safe values that work well for most documents
export const DEFAULT_QPDF_SETTINGS: QpdfOptimizeSettings = {
  jpegQuality: 65,            // Will be clamped to 35-85
  optimizeImages: true,
  recompressFlate: true,
  objectStreams: true,
  linearize: false,
  minImageWidth: 400,         // Skip small images
  minImageHeight: 400,
  minImageArea: 250000,       // ~500x500
};

// Worker instance (singleton)
let worker: Worker | null = null;

/**
 * Get or create the QPDF worker
 */
function getWorker(): Worker {
  if (!worker) {
    worker = new Worker(
      new URL('../workers/qpdf.worker.ts', import.meta.url),
      { type: 'module' }
    );
  }
  return worker;
}

/**
 * Terminate the worker (for cleanup)
 */
export function terminateQpdfWorker(): void {
  if (worker) {
    worker.terminate();
    worker = null;
  }
}

/**
 * Run QPDF optimization on a PDF
 * @param pdfBytes - Input PDF as Uint8Array
 * @param settings - QPDF optimization settings
 * @param onProgress - Optional progress callback
 * @returns Promise with optimized PDF bytes and stats
 */
export async function runQpdfOptimize(
  pdfBytes: Uint8Array,
  settings: Partial<QpdfOptimizeSettings> = {},
  onProgress?: (status: string) => void
): Promise<QpdfOptimizeResult> {
  const fullSettings: QpdfOptimizeSettings = {
    ...DEFAULT_QPDF_SETTINGS,
    ...settings,
  };

  console.log('[QPDF] Starting optimization...');
  console.log('[QPDF] Settings:', fullSettings);
  console.log('[QPDF] Input size:', pdfBytes.length, 'bytes');
  
  // DEBUG: Check if buffer is detached
  console.log('[QPDF] Buffer check - length:', pdfBytes?.length, 'buffer.byteLength:', pdfBytes?.buffer?.byteLength);
  
  // IMPORTANT: Create a defensive copy to avoid detached buffer issues
  // This ensures we always have a valid buffer even if the original was transferred elsewhere
  let safePdfBytes: Uint8Array;
  try {
    if (!pdfBytes || pdfBytes.length === 0) {
      throw new Error('Input PDF bytes are empty');
    }
    if (pdfBytes.buffer.byteLength === 0) {
      throw new Error('Input PDF buffer is detached');
    }
    // Create a fresh copy with a new ArrayBuffer
    safePdfBytes = new Uint8Array(pdfBytes.length);
    safePdfBytes.set(pdfBytes);
  } catch (copyError) {
    console.error('[QPDF] Failed to copy input bytes:', copyError);
    throw new Error(`QPDF input buffer error: ${copyError}`);
  }

  onProgress?.('Loading QPDF WASM...');

  const w = getWorker();

  return new Promise((resolve, reject) => {
    const handleMessage = (event: MessageEvent) => {
      const response = event.data;

      if (response.ok) {
        const result: QpdfOptimizeResult = {
          bytes: response.bytes,
          originalSize: response.originalSize,
          compressedSize: response.compressedSize,
          reduction: Math.round((1 - response.compressedSize / response.originalSize) * 100),
          warning: response.warning,
          usedFallback: response.usedFallback,
          actualQuality: response.actualQuality,
        };

        console.log('[QPDF] Optimization complete');
        console.log('[QPDF] Original:', result.originalSize, 'bytes');
        console.log('[QPDF] Compressed:', result.compressedSize, 'bytes');
        console.log('[QPDF] Reduction:', result.reduction, '%');
        
        if (result.warning) {
          console.warn('[QPDF] Warning:', result.warning);
        }
        if (result.usedFallback) {
          console.log('[QPDF] Returned original (fallback)');
        }
        if (result.actualQuality !== undefined) {
          console.log('[QPDF] Actual quality used:', result.actualQuality);
        }

        onProgress?.(result.usedFallback ? 'Kept original (no improvement)' : 'Done');
        w.removeEventListener('message', handleMessage);
        w.removeEventListener('error', handleError);
        resolve(result);
      } else {
        console.error('[QPDF] Worker error:', response.error);
        w.removeEventListener('message', handleMessage);
        w.removeEventListener('error', handleError);
        reject(new Error(response.error || 'QPDF optimization failed'));
      }
    };

    const handleError = (error: ErrorEvent) => {
      console.error('[QPDF] Worker error event:', error);
      w.removeEventListener('message', handleMessage);
      w.removeEventListener('error', handleError);
      reject(new Error(error.message || 'QPDF worker error'));
    };

    w.addEventListener('message', handleMessage);
    w.addEventListener('error', handleError);

    onProgress?.('Optimizing PDF...');

    // Send message to worker (using the safe copy)
    w.postMessage({
      type: 'optimize',
      pdfBytes: safePdfBytes,
      settings: fullSettings,
    });
  });
}

/**
 * Check if QPDF worker is available
 */
export function isQpdfAvailable(): boolean {
  try {
    // Try to create a worker to check if it's available
    const testWorker = new Worker(
      new URL('../workers/qpdf.worker.ts', import.meta.url),
      { type: 'module' }
    );
    testWorker.terminate();
    return true;
  } catch {
    return false;
  }
}
